import { fetchWithTimeout, SUPABASE_SERVER_TIMEOUT_MS } from '@/lib/supabase/fetch-timeout';
import { reportServerError } from '@/lib/server-error-report';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { checkRateLimit } from '@/lib/rate-limit';
import { rateLimitResponse, readJsonBodyWithLimit, RequestBodyTooLargeError, requestBodyTooLargeResponse, MalformedJsonBodyError, malformedJsonBodyResponse } from '@/lib/server-security';
import {
  generateSubscriptionDeleteToken,
  hashSubscriptionDeleteToken,
  isValidPushEndpoint,
  verifySubscriptionDeleteToken,
} from '@/lib/push-subscription-security';

export const runtime = 'nodejs';
// REL-2 (Batch 8): explicit function duration (short route;
// valid on Vercel Hobby). Owner: confirm plan limit in dashboard.
export const maxDuration = 15;
export const dynamic = 'force-dynamic';

function getSupabaseServerClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  const key = serviceKey || anonKey;

  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    // REL-3 remainder (Batch 8): bounded Supabase requests.
    global: { fetch: fetchWithTimeout(SUPABASE_SERVER_TIMEOUT_MS) },
  });
}

// P2-2: subscription writes must never run under the anon fallback.
// Anonymous subscriptions need the service role to bypass RLS, and a
// half-applied write reported as success is worse than a 503. The
// no-client-at-all offline path below is untouched — this fires only
// when a URL + anon key exist but the service key is missing.
function isServiceKeyConfigured(): boolean {
  return Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

function serviceKeyMissingResponse() {
  return NextResponse.json(
    { error: 'CONFIGURATION_ERROR', message: 'Push subscription service is not configured on the server.' },
    { status: 503 }
  );
}

/**
 * P2-S6: a PRESENT but invalid Bearer token is a 401, not a silent
 * downgrade to guest (the AI routes' rule). Silent downgrade let a
 * caller probe with garbage credentials and still write guest rows,
 * and masked expired-session bugs as anonymous subscriptions. No
 * Authorization header at all remains a legitimate guest.
 */
async function resolveAuth(
  supabase: any,
  req: Request,
): Promise<{ userId: string | null; invalidBearer: boolean }> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
    return { userId: null, invalidBearer: false };
  }
  const token = authHeader.substring(7).trim();
  if (!token) return { userId: null, invalidBearer: true };
  try {
    const { data: { user } } = await supabase.auth.getUser(token);
    if (user) return { userId: user.id, invalidBearer: false };
  } catch {
    // fall through to invalid
  }
  return { userId: null, invalidBearer: true };
}

function invalidBearerResponse() {
  return NextResponse.json(
    { error: 'UNAUTHORIZED', message: 'Invalid or expired session token. Sign in again to continue.' },
    { status: 401 }
  );
}

// The delete_token_hash column is added by
// supabase/migrations/2026101806_add_push_subscription_delete_token.sql,
// which may not have run yet when this code deploys (PRs merge before SQL).
// Treat the column as opportunistic: detect its absence and fall back to
// pre-migration behaviour instead of breaking subscribe entirely.
function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  if (err.code === 'PGRST204' || err.code === '42703') return true;
  const text = [err.message, err.details, err.hint].filter(Boolean).join(' ');
  return text.includes('delete_token_hash');
}

async function findSubscription(supabase: any, endpoint: string) {
  const { data, error } = await supabase
    .from('push_subscriptions')
    .select('endpoint, user_id, delete_token_hash')
    .eq('endpoint', endpoint)
    .maybeSingle();
  if (!error) return data ?? null;
  if (!isMissingColumnError(error)) throw error;
  // Pre-migration: retry without the column; token is treated as absent.
  const retry = await supabase
    .from('push_subscriptions')
    .select('endpoint, user_id')
    .eq('endpoint', endpoint)
    .maybeSingle();
  if (retry.error) throw retry.error;
  return retry.data ? { ...retry.data, delete_token_hash: null } : null;
}

export async function POST(req: Request) {
  const rateLimit = await checkRateLimit(req, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    keyPrefix: 'push-sub',
  });

  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit.resetMs);
  }

  try {
    // B2 (audit, F-04 extension): capped body read — a PushSubscription
    // is a few KB, so 64 KB is generous; malformed bodies still fall
    // back to {} exactly as the old req.json().catch() did.
    let body: any = {};
    try {
      body = await readJsonBodyWithLimit(req, 64 * 1024);
    } catch (err) {
      if (err instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse();
      if (err instanceof MalformedJsonBodyError) return malformedJsonBodyResponse();
      body = {};
    }
    // P2-S7 class: JSON null/array/scalar body must not throw here.
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    const { subscription, userAgent, timezone, deleteToken: presentedDeleteToken } = body;

    if (!subscription || typeof subscription !== 'object' || !subscription.endpoint) {
      return NextResponse.json(
        { error: 'INVALID_SUBSCRIPTION', message: 'Missing subscription endpoint' },
        { status: 400 }
      );
    }

    // Reject anything a real web-push service would never issue (QA4-009):
    // previously ANY string (e.g. "not-a-url") was stored with a 200.
    if (!isValidPushEndpoint(subscription.endpoint)) {
      return NextResponse.json(
        { error: 'INVALID_ENDPOINT', message: 'Subscription endpoint is not a recognized web-push service URL' },
        { status: 400 }
      );
    }

    const endpoint = subscription.endpoint;
    const p256dh = subscription.keys?.p256dh;
    const auth = subscription.keys?.auth;
    if (typeof p256dh !== 'string' || !p256dh || typeof auth !== 'string' || !auth) {
      return NextResponse.json(
        { error: 'INVALID_SUBSCRIPTION', message: 'Missing subscription encryption keys' },
        { status: 400 }
      );
    }
    // P2-S6: cap field lengths. Real values are tiny (p256dh ~87
    // chars base64url, auth ~22); anything near these caps is junk
    // being parked in the row. userAgent/timezone are truncated /
    // normalized below rather than rejected (best-effort metadata).
    if (p256dh.length > 512 || auth.length > 256) {
      return NextResponse.json(
        { error: 'INVALID_SUBSCRIPTION', message: 'Subscription encryption keys are too long' },
        { status: 400 }
      );
    }
    const safeUserAgent =
      typeof userAgent === 'string' && userAgent ? userAgent.slice(0, 512) : null;
    let safeTimezone = 'UTC';
    if (typeof timezone === 'string' && timezone.length <= 64) {
      try {
        // Reject non-IANA strings: dispatch's zoned-time math would
        // throw on them every run.
        new Intl.DateTimeFormat('en-US', { timeZone: timezone });
        safeTimezone = timezone;
      } catch {
        safeTimezone = 'UTC';
      }
    }

    const supabase = getSupabaseServerClient();
    if (!supabase) {
      // Offline-first: return success
      return NextResponse.json({
        success: true,
        offlineMode: true,
        message: 'Push subscription registered in local mode',
      });
    }

    if (!isServiceKeyConfigured()) return serviceKeyMissingResponse();

    // Optional user authentication via Bearer token (present-but-
    // invalid is a 401 — P2-S6, see resolveAuth).
    const { userId, invalidBearer } = await resolveAuth(supabase, req);
    if (invalidBearer) return invalidBearerResponse();

    let existing: any = null;
    try {
      existing = await findSubscription(supabase, endpoint);
    } catch {
      // Gauntlet SEC-08: fail CLOSED on lookup error. The old code set
      // existing = null and let the upsert below re-own a victim's
      // endpoint row (user_id from the caller), bypassing the 403
      // ownership guard that only fires when existing.user_id is known.
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not look up subscription' },
        { status: 500 }
      );
    }

    // Ownership guard (QA4A-003 + P2-S6): modifying an EXISTING row —
    // guest rows included — requires proof: the per-subscription
    // delete token issued at creation, or a session for the owning
    // user. Previously the guard only fired when the row had a
    // user_id, so anyone who learned a guest endpoint could overwrite
    // its keys/timezone or claim it into their account (reminders to
    // the victim's device), and legacy no-hash rows issued a fresh
    // delete token to the claimer. Legacy rows with neither hash nor
    // owner therefore cannot be modified through this route; they are
    // reaped by dispatch on 410 like stale DELETE-proof rows.
    const tokenOk = existing
      ? verifySubscriptionDeleteToken(presentedDeleteToken, existing.delete_token_hash)
      : false;
    const ownerOk = Boolean(
      existing && userId && existing.user_id && userId === existing.user_id,
    );
    if (existing && !tokenOk && !ownerOk) {
      return NextResponse.json(
        { error: 'ENDPOINT_OWNED', message: 'This subscription belongs to another account' },
        { status: 403 }
      );
    }

    // P2-S6: per-IP daily cap on NEW row creation (distributed row
    // bloat; the 30/min burst limit alone allows ~43k rows/day/IP).
    // Re-registers of an existing endpoint don't consume it. Same
    // non-failClosed posture as this route's other limiters (SEC-16).
    if (!existing) {
      const createLimit = await checkRateLimit(req, {
        windowMs: 24 * 60 * 60 * 1000,
        maxRequests: 20,
        keyPrefix: 'push-sub-create',
      });
      if (!createLimit.success) {
        return rateLimitResponse(createLimit.resetMs);
      }
    }

    // Per-subscription delete token: issued when the row is first
    // created, rotated when the owning signed-in user re-subscribes
    // or a token-proven device links/transfers the row to a signed-in
    // account. Only its SHA-256 hash is stored; the client persists
    // the raw token and presents it on re-register and DELETE. An
    // anonymous token-proven re-register of a guest row keeps the
    // same token (the client already holds it).
    let deleteToken: string | undefined;
    let deleteTokenHash: string | null = existing?.delete_token_hash ?? null;
    if (!existing || ownerOk || (tokenOk && userId && existing.user_id !== userId)) {
      deleteToken = generateSubscriptionDeleteToken();
      deleteTokenHash = hashSubscriptionDeleteToken(deleteToken);
    }

    // Upsert into push_subscriptions table. user_id is only ever set from a
    // verified session or preserved from the existing row — never nulled by
    // an unauthenticated request.
    const record: Record<string, unknown> = {
      endpoint,
      p256dh,
      auth,
      user_id: userId ?? existing?.user_id ?? null,
      user_agent: safeUserAgent,
      timezone: safeTimezone,
      delete_token_hash: deleteTokenHash,
      updated_at: new Date().toISOString(),
    };
    let { error } = await supabase
      .from('push_subscriptions')
      .upsert(record, { onConflict: 'endpoint' });

    if (error && isMissingColumnError(error)) {
      // Pre-migration: store the subscription exactly as before this PR
      // (without the token column) and don't hand out a token that
      // cannot be verified later.
      const { delete_token_hash: _omit, ...withoutToken } = record;
      ({ error } = await supabase
        .from('push_subscriptions')
        .upsert(withoutToken, { onConflict: 'endpoint' }));
      if (!error) deleteToken = undefined;
    }

    if (error) {
      // SEC-6: detail in server logs only, generic client message.
      reportServerError(req, '/api/notifications/subscribe', new Error(`Push subscription save: ${error.message}`));
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not save the push subscription.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      endpoint,
      registeredAt: new Date().toISOString(),
      ...(deleteToken ? { deleteToken } : {}),
    });
  } catch (err: any) {
    reportServerError(req, '/api/notifications/subscribe', err instanceof Error ? err : new Error('Push subscription failed'));
    return NextResponse.json(
      { error: 'SUBSCRIPTION_ERROR', message: 'Could not save the push subscription.' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: Request) {
  // Rate limiting (QA4-009): DELETE previously had none at all.
  const rateLimit = await checkRateLimit(req, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    keyPrefix: 'push-sub-delete',
  });

  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit.resetMs);
  }

  try {
    // B2 (audit, F-04 extension): capped body read, same as the POST path.
    let body: any = {};
    try {
      body = await readJsonBodyWithLimit(req, 64 * 1024);
    } catch (err) {
      if (err instanceof RequestBodyTooLargeError) return requestBodyTooLargeResponse();
      if (err instanceof MalformedJsonBodyError) return malformedJsonBodyResponse();
      body = {};
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    const { endpoint, deleteToken } = body;

    if (!endpoint) {
      return NextResponse.json({ error: 'MISSING_ENDPOINT' }, { status: 400 });
    }

    if (!isValidPushEndpoint(endpoint)) {
      return NextResponse.json({ error: 'INVALID_ENDPOINT' }, { status: 400 });
    }

    const supabase = getSupabaseServerClient();
    if (!supabase) {
      // No server-side store configured: nothing to delete.
      return NextResponse.json({ success: true, offlineMode: true, message: 'Unsubscribed from push' });
    }

    if (!isServiceKeyConfigured()) return serviceKeyMissingResponse();

    let existing: any = null;
    try {
      existing = await findSubscription(supabase, endpoint);
    } catch {
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not look up subscription' },
        { status: 500 }
      );
    }

    if (!existing) {
      // Idempotent: the subscription is already gone.
      return NextResponse.json({ success: true, message: 'Unsubscribed from push' });
    }

    // Proof of ownership (QA4-009): the caller must either present the
    // per-subscription delete token issued at subscribe time, or be
    // signed in as the user the subscription belongs to. Legacy rows with
    // no token and no owner cannot be deleted through this route by
    // strangers — the browser-side unsubscribe still works, and stale
    // rows are reaped by the dispatcher when the push service returns 410.
    const { userId, invalidBearer } = await resolveAuth(supabase, req);
    if (invalidBearer) return invalidBearerResponse();
    const tokenOk = verifySubscriptionDeleteToken(deleteToken, existing.delete_token_hash);
    const ownerOk = Boolean(userId && existing.user_id && userId === existing.user_id);

    if (!tokenOk && !ownerOk) {
      return NextResponse.json(
        { error: 'UNAUTHORIZED', message: 'Proof of subscription ownership is required to unsubscribe' },
        { status: 401 }
      );
    }

    const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
    if (error) {
      // SEC-6: detail in server logs only, generic client message.
      reportServerError(req, '/api/notifications/subscribe', new Error(`Push subscription delete: ${error.message}`));
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not remove the push subscription.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true, message: 'Unsubscribed from push' });
  } catch (err: any) {
    reportServerError(req, '/api/notifications/subscribe', err instanceof Error ? err : new Error('Push subscription delete failed'));
    return NextResponse.json(
      { error: 'DELETE_ERROR', message: 'Could not remove the push subscription.' },
      { status: 500 }
    );
  }
}
