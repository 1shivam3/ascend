import { fetchWithTimeout, SUPABASE_SERVER_TIMEOUT_MS } from '@/lib/supabase/fetch-timeout';
import { reportServerError } from '@/lib/server-error-report';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { checkRateLimit, checkRateLimitForKey, checkGlobalRateLimit, RateLimitUnavailableError } from '@/lib/rate-limit';
import { rateLimitResponse, readJsonBodyWithLimit, RequestBodyTooLargeError, redactSecrets, rateLimitUnavailableResponse } from '@/lib/server-security';
import {
  createDeletionToken,
  verifyDeletionToken,
  consumeDeletionNonce,
  isDeletionSecretConfigured,
  DeletionTokenPayload,
} from '@/lib/deletion-token';
import { findUserByEmail } from '@/lib/auth-admin-lookup';
import {
  sendDeletionVerificationEmail,
  isEmailDeliveryConfigured,
  SendDeletionEmailResult,
} from '@/lib/deletion-mailer';

export const runtime = 'nodejs';
// REL-2 (Batch 8): explicit function duration (short route;
// valid on Vercel Hobby). Owner: confirm plan limit in dashboard.
export const maxDuration = 15;
export const dynamic = 'force-dynamic';

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
};

/**
 * P2-S1 (Batch 13): deletion verification-email caps, claimed after
 * email-format validation and BEFORE the Auth Admin lookup, for
 * matched and unmatched addresses alike (so cap behavior cannot
 * enumerate accounts):
 *  - per-email-hash 3/day: a victim inbox can receive at most 3
 *    deletion links per day no matter how many IPs ask;
 *  - global 100/day: bounds Resend quota burn and, because the claim
 *    precedes the lookup, bounds the up-to-2,000-account listUsers
 *    scan to at most 100 scans/day fleet-wide. (Auth Admin has no
 *    getUserByEmail and profiles carries no email column, so the
 *    scan itself cannot be replaced with a point lookup; a cached
 *    user list was rejected — a deleted-then-re-registered address
 *    would mint a token for the stale user id.)
 * Both failClosed, consistent with the per-IP limiter above and the
 * SEC-5 feedback caps (Batch 11b): a limiter outage answers 503
 * rather than multiplying caps by instance count. The per-email key
 * is a sha256 of the normalized address — raw emails (PII) never land
 * in the rate-limit table.
 */
const DELETION_EMAIL_PER_EMAIL_DAILY_CAP = 3;
const DELETION_EMAIL_GLOBAL_DAILY_CAP = 100;
const DELETION_EMAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
// Deliberately loose format gate (same spirit as the client's): it
// exists so garbage input never claims a cap slot or triggers a
// lookup scan, not to adjudicate deliverability.
const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlausibleEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_FORMAT_REGEX.test(email);
}

function deletionEmailCapKey(email: string): string {
  const digest = createHash('sha256').update(email).digest('hex');
  return `account-deletion-email:${digest}`;
}

/**
 * Determines whether the request is coming from a Production environment.
 * Used to gate whether missing Supabase config is treated as an error
 * (Production) vs. an offline dev mode (non-Production).
 */
function isProductionEnv(): boolean {
  // F-13 (audit): the old `!!process.env.VERCEL_ENV` clause treated ANY
  // Vercel env — including preview deploys — as production, so preview
  // builds took the production 503 branch when config was missing.
  // Only an explicit production marker counts now.
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production'
  );
}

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

function getSupabaseAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    // REL-3 remainder (Batch 8): bounded Supabase requests.
    global: { fetch: fetchWithTimeout(SUPABASE_SERVER_TIMEOUT_MS) },
  });
}

/** Tables that hold user data and must be purged on account deletion.
 * NOTE: user_feedback is deliberately NOT here — it has no user_id
 * column (P1-3: the old loop "deleted" by a nonexistent column and
 * reported success while feedback PII survived). It is purged
 * separately below, by the server-validated auth email.
 * coach_blocks / weekly_reviews (P2-5) exist live with a user_id
 * column (verified via OpenAPI 2026-10-26) even though no repo SQL
 * defines them — they hold user data and must be purged too. */
const TABLES_TO_DELETE: Array<{ table: string; idCol: string }> = [
  { table: 'personal_records', idCol: 'user_id' },
  { table: 'workouts', idCol: 'user_id' },
  { table: 'meals', idCol: 'user_id' },
  { table: 'body_metrics', idCol: 'user_id' },
  { table: 'daily_habits', idCol: 'user_id' },
  { table: 'planned_workouts', idCol: 'user_id' },
  { table: 'custom_barcodes', idCol: 'user_id' },
  { table: 'notification_deliveries', idCol: 'user_id' },
  { table: 'push_subscriptions', idCol: 'user_id' },
  { table: 'notification_preferences', idCol: 'user_id' },
  { table: 'coach_blocks', idCol: 'user_id' },
  { table: 'weekly_reviews', idCol: 'user_id' },
  // Batch 4 user_state singleton (macro goals, schedule, habits,
  // check-ins, coach payload). FK cascade would cover it when the
  // auth user is deleted, but explicit purge keeps the erasure
  // report honest and covers partial-failure retries.
  { table: 'user_state', idCol: 'user_id' },
  { table: 'profiles', idCol: 'id' },
];

/**
 * Gauntlet TRIAGE-PA-02: the route is POST-only. Without an explicit
 * GET handler, the platform answered GET probes with an opaque
 * ERR_INVALID_RESPONSE at the edge instead of a well-formed HTTP
 * response. This returns a clean 405 JSON (and documents the
 * contract). The unauthenticated preferences-GET half of TRIAGE-PA-02
 * is NOT a defect: it returns only the shared
 * DEFAULT_NOTIFICATION_PREFERENCES constant (no per-user data) so the
 * client can render defaults offline, and it is now rate-limited
 * (SEC-18).
 */
export async function GET() {
  return NextResponse.json(
    { error: 'METHOD_NOT_ALLOWED', message: 'Account deletion requires POST.' },
    { status: 405, headers: { Allow: 'POST' } },
  );
}

export async function POST(req: Request) {
  // 1. Rate limiting: 5 requests per 15 minutes per IP
  let rateLimit;
  try {
    rateLimit = await checkRateLimit(req, {
    windowMs: 15 * 60 * 1000,
    maxRequests: 5,
    keyPrefix: 'account-deletion',
    // SEC-16: limiter down must not multiply the cap
    // across instances (deletion-link email bombing class).
    failClosed: true,
  });
  } catch (err) {
    if (err instanceof RateLimitUnavailableError) {
      return rateLimitUnavailableResponse();
    }
    throw err;
  }

  if (!rateLimit.success) {
    const res = rateLimitResponse(rateLimit.resetMs);
    Object.entries(SECURITY_HEADERS).forEach(([k, v]) => res.headers.set(k, v));
    return res;
  }

  try {
    // B2 (audit, F-04 extension): capped body read — action/email/token
    // are tiny, so 64 KB is generous; malformed bodies still fall back
    // to {} exactly as the old req.json().catch() did. The 413 keeps
    // this route's SECURITY_HEADERS, matching its other responses.
    let body: any = {};
    try {
      body = await readJsonBodyWithLimit(req, 64 * 1024);
    } catch (err) {
      if (err instanceof RequestBodyTooLargeError) {
        return NextResponse.json(
          { error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' },
          { status: 413, headers: SECURITY_HEADERS }
        );
      }
      body = {};
    }
    // P2-S7: JSON null/array/scalar body — body.action threw -> 500.
    // Normalize to {} so it takes the ordinary unauthenticated path.
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
    const action = body.action || (body.requestVerification ? 'request_verification' : 'delete');
    const requestEmail =
      typeof body.email === 'string' ? body.email.trim().toLowerCase() : null;

    // ------------------------------------------------------------------
    // FLOW A: Request Deletion Verification Token (External / App Uninstalled)
    // ------------------------------------------------------------------
    if (action === 'request_verification' || action === 'request-token') {
      if (!requestEmail || !isPlausibleEmail(requestEmail)) {
        // Format-only refusal (reveals nothing about account
        // existence); garbage input claims no cap slot and triggers
        // no lookup scan (P2-S1/P2-S3 ordering).
        return NextResponse.json(
          {
            error: 'INVALID_REQUEST',
            message: 'A valid email address is required to request a deletion verification link.',
          },
          { status: 400, headers: SECURITY_HEADERS }
        );
      }

      const adminClient = getSupabaseAdminClient();

      // P2-S1: configuration is checked BEFORE the lookup so a
      // misconfigured deploy answers identically for matched and
      // unmatched addresses. Previously a missing deletion secret
      // threw only on the matched path (503) while unmatched
      // returned the generic 200 — an enumeration oracle — and a
      // missing admin client silently sent nothing in production.
      // Non-production without an admin client keeps the old
      // offline-dev behavior (generic 200 below, nothing sent).
      if (!isDeletionSecretConfigured() || (!adminClient && isProductionEnv())) {
        return NextResponse.json(
          {
            error: 'CONFIGURATION_ERROR',
            message:
              'Account deletion cannot be processed: server configuration is incomplete. Please contact support.',
          },
          { status: 503, headers: SECURITY_HEADERS }
        );
      }

      // P2-S1: per-email + global daily caps, claimed before the
      // lookup for matched and unmatched addresses alike. A 429 here
      // reveals only that this address was already requested today
      // (the claim does not depend on an account existing).
      try {
        const perEmailCap = await checkRateLimitForKey(deletionEmailCapKey(requestEmail), {
          windowMs: DELETION_EMAIL_WINDOW_MS,
          maxRequests: DELETION_EMAIL_PER_EMAIL_DAILY_CAP,
          keyPrefix: 'account-deletion-email',
          failClosed: true,
        });
        if (!perEmailCap.success) {
          const res = rateLimitResponse(perEmailCap.resetMs);
          Object.entries(SECURITY_HEADERS).forEach(([k, v]) => res.headers.set(k, v));
          return res;
        }
        const globalCap = await checkGlobalRateLimit({
          windowMs: DELETION_EMAIL_WINDOW_MS,
          maxRequests: DELETION_EMAIL_GLOBAL_DAILY_CAP,
          keyPrefix: 'account-deletion-global',
          failClosed: true,
        });
        if (!globalCap.success) {
          const res = rateLimitResponse(globalCap.resetMs);
          Object.entries(SECURITY_HEADERS).forEach(([k, v]) => res.headers.set(k, v));
          return res;
        }
      } catch (err) {
        if (err instanceof RateLimitUnavailableError) {
          const res = rateLimitUnavailableResponse();
          Object.entries(SECURITY_HEADERS).forEach(([k, v]) => res.headers.set(k, v));
          return res;
        }
        throw err;
      }

      let matchedUserId: string | null = null;
      let matchedUserEmail: string | null = null;

      // Gauntlet SEC-07 / QA4-007: email→user lookup lives in
      // auth-admin-lookup.ts (capped at 20 pages × 100, ledger
      // fallback for partial deletions). The old inline loop walked
      // up to 100 pages (10,000 accounts) per unauthenticated
      // request; the cap bounds that amplification. P2-S1: the
      // global cap claimed above additionally bounds how OFTEN this
      // scan can run at all (≤100/day fleet-wide).
      if (adminClient) {
        const found = await findUserByEmail(adminClient, requestEmail);
        if (found) {
          matchedUserId = found.id;
          matchedUserEmail = found.email;
        }
      }

      let generatedToken: string | null = null;
      let emailResult: SendDeletionEmailResult | null = null;

      if (matchedUserId && matchedUserEmail) {
        // Generate single-use, 15-minute time-limited cryptographic token
        generatedToken = createDeletionToken(matchedUserId, matchedUserEmail, 15 * 60 * 1000);

        // Dispatches email using server-side credentials
        emailResult = await sendDeletionVerificationEmail({
          recipientEmail: matchedUserEmail,
          token: generatedToken,
          appOrigin: req.headers.get('origin') || undefined,
        });
      } else {
        // Gauntlet SEC-07 timing normalization: the matched path
        // generates a token and sends an email (slow); without this
        // delay the unmatched path returns visibly faster, a weak
        // enumeration oracle despite the identical response body.
        // This narrows, not eliminates, the oracle; the 5/15 min
        // per-IP limit and the P2-S1 per-email/global caps are the
        // primary controls.
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      // Requirement 4: Prevent account enumeration — always return 200 with identical copy
      const responsePayload: Record<string, any> = {
        success: true,
        action: 'verification_requested',
        message:
          'If an account is associated with this email address, a single-use verification link has been sent.',
      };

      // In test/dev environment, expose debugToken and delivery status.
      // Gauntlet SEC-04: NODE_ENV alone is not a sufficient gate — a
      // test-env deployment would return a LIVE single-use deletion
      // token to unauthenticated callers. The debug payload additionally
      // requires an explicit opt-in env var, off by default everywhere.
      if (process.env.NODE_ENV === 'test' && process.env.ALLOW_DELETION_DEBUG_TOKEN === 'true') {
        if (generatedToken) {
          responsePayload.debugToken = generatedToken;
        }
        responsePayload.deliveryConfigured = isEmailDeliveryConfigured();
        if (emailResult) {
          responsePayload.emailDelivered = emailResult.success;
          if (emailResult.error) {
            responsePayload.emailError = emailResult.error;
          }
        }
      }

      return NextResponse.json(responsePayload, { status: 200, headers: SECURITY_HEADERS });
    }

    // ------------------------------------------------------------------
    // FLOW B: Execute Account Deletion
    // ------------------------------------------------------------------

    // 1a. Validate Supabase configuration
    const supabase = getSupabaseServerClient();
    const adminClient = getSupabaseAdminClient();

    // P2-2: deletion with only the anon key is not a degraded deletion
    // — it is a failed one (RLS blocks the table purges, the auth purge
    // is skipped) reported as partial 207s. In production, refuse
    // outright when the service key is missing instead of running a
    // doomed purge under the anon fallback.
    if (!adminClient && isProductionEnv()) {
      return NextResponse.json(
        {
          error: 'CONFIGURATION_ERROR',
          message:
            'Account deletion cannot be processed: server configuration is incomplete. Please contact support.',
        },
        { status: 503, headers: SECURITY_HEADERS }
      );
    }

    if (!supabase) {
      if (isProductionEnv()) {
        return NextResponse.json(
          {
            error: 'CONFIGURATION_ERROR',
            message:
              'Account deletion cannot be processed: server configuration is incomplete. Please contact support.',
          },
          { status: 503, headers: SECURITY_HEADERS }
        );
      }

      // Non-Production: offline mode
      return NextResponse.json(
        {
          cloudDeleted: false,
          message:
            'Cloud deletion skipped: Supabase is not configured in this environment. ' +
            'Local device data will be purged by the client.',
          timestamp: new Date().toISOString(),
        },
        { status: 200, headers: SECURITY_HEADERS }
      );
    }

    // 1b. Authenticate the request via:
    // Option 1: Supabase Bearer access token (signed-in user)
    // Option 2: Single-use cryptographic verification token (external / recovery)
    let authUser: { id: string; email?: string } | null = null;
    let authMethod: 'bearer_token' | 'verification_token' | null = null;
    let validatedTokenPayload: DeletionTokenPayload | null = null;

    const authHeader = req.headers.get('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.substring(7).trim();
      const { data: { user }, error } = await supabase.auth.getUser(token);
      if (!error && user) {
        authUser = { id: user.id, email: user.email };
        authMethod = 'bearer_token';
      }
    }

    // If no valid Bearer token, check for verification token in body or header
    const candidateVerificationToken =
      typeof body.token === 'string'
        ? body.token.trim()
        : typeof body.verificationToken === 'string'
          ? body.verificationToken.trim()
          : req.headers.get('x-deletion-token')?.trim();

    if (!authUser && candidateVerificationToken) {
      const verificationResult = await verifyDeletionToken(
        candidateVerificationToken,
        requestEmail,
        adminClient || supabase
      );

      if (!verificationResult.valid) {
        if (verificationResult.error === 'EMAIL_MISMATCH') {
          return NextResponse.json(
            {
              error: 'FORBIDDEN',
              message: verificationResult.message,
            },
            { status: 403, headers: SECURITY_HEADERS }
          );
        }

        return NextResponse.json(
          {
            error: verificationResult.error,
            message: verificationResult.message,
          },
          { status: 401, headers: SECURITY_HEADERS }
        );
      }

      // Token verified successfully
      authUser = {
        id: verificationResult.payload.sub,
        email: verificationResult.payload.email,
      };
      authMethod = 'verification_token';
      validatedTokenPayload = verificationResult.payload;
    }

    // Requirement 1 & 4: Never allow an email alone to authorize account deletion
    if (!authUser) {
      return NextResponse.json(
        {
          error: 'UNAUTHORIZED',
          message:
            'A valid authentication token or single-use verification token is required to delete an account.',
        },
        { status: 401, headers: SECURITY_HEADERS }
      );
    }

    // Defense in depth: if an email was provided in the body, it must match the authenticated identity
    if (requestEmail && authUser.email) {
      const normalizedAuthEmail = authUser.email.trim().toLowerCase();
      if (requestEmail !== normalizedAuthEmail) {
        return NextResponse.json(
          {
            error: 'FORBIDDEN',
            message: 'The provided email does not match the authenticated user.',
          },
          { status: 403, headers: SECURITY_HEADERS }
        );
      }
    }

    const userId = authUser.id;

    // ------------------------------------------------------------------
    // 2. Cascade delete records from all user-linked tables
    // ------------------------------------------------------------------
    const deleteResults: Record<string, { deleted: boolean; error: string | null }> = {};
    let allTablesDeleted = true;

    for (const { table, idCol } of TABLES_TO_DELETE) {
      try {
        const { error } = await supabase.from(table).delete().eq(idCol, userId);
        if (error) {
          // A table that does not exist yet (migration not applied,
          // e.g. user_state pre-Batch-4-migration) holds no user
          // data — that is erasure-complete, not a partial failure.
          const msg = error.message?.toLowerCase() || '';
          const missingTable =
            (error as any).code === '42P01' ||
            (error as any).code === 'PGRST205' ||
            msg.includes('does not exist') ||
            msg.includes('schema cache');
          if (missingTable) {
            deleteResults[table] = { deleted: true, error: null };
          } else {
            deleteResults[table] = { deleted: false, error: error.message };
            allTablesDeleted = false;
          }
        } else {
          deleteResults[table] = { deleted: true, error: null };
        }
      } catch (err: any) {
        deleteResults[table] = { deleted: false, error: err?.message || 'skipped' };
        allTablesDeleted = false;
      }
    }

    // P1-3: feedback purge, by the SERVER-VALIDATED email only.
    // authUser.email comes from Supabase getUser or the signed
    // verification-token payload — never from the request body (the
    // body email is already forced to match it above when provided).
    // The column is user_email, not user_id. Without a validated email
    // this is reported as failed, not silently "deleted".
    const validatedEmail = authUser.email?.trim().toLowerCase() || null;
    if (validatedEmail) {
      try {
        const { error } = await supabase
          .from('user_feedback')
          .delete()
          .eq('user_email', validatedEmail);
        if (error) {
          deleteResults['user_feedback'] = { deleted: false, error: error.message };
          allTablesDeleted = false;
        } else {
          deleteResults['user_feedback'] = { deleted: true, error: null };
        }
      } catch (err: any) {
        deleteResults['user_feedback'] = { deleted: false, error: err?.message || 'skipped' };
        allTablesDeleted = false;
      }
    } else {
      deleteResults['user_feedback'] = {
        deleted: false,
        error: 'no validated email; feedback retained',
      };
      allTablesDeleted = false;
    }

    // ------------------------------------------------------------------
    // 3. Purge user from Supabase Auth (requires service-role key)
    // ------------------------------------------------------------------
    let authUserDeleted = false;
    let authPurgeError: string | null = null;

    if (adminClient) {
      try {
        const { error: deleteUserErr } = await adminClient.auth.admin.deleteUser(
          userId
        );
        if (deleteUserErr) {
          // If the auth user was already removed on a previous run (retry scenario), treat as purged
          const errMsg = deleteUserErr.message?.toLowerCase() || '';
          if (errMsg.includes('not found') || (deleteUserErr as any).status === 404) {
            authUserDeleted = true;
          } else {
            authPurgeError = deleteUserErr.message;
          }
        } else {
          authUserDeleted = true;
        }
      } catch (err: any) {
        authPurgeError = err?.message || 'auth purge failed';
      }
    } else {
      authPurgeError = 'Service-role key not configured; auth purge skipped.';
      allTablesDeleted = false;
    }

    // ------------------------------------------------------------------
    // 4. Token Consumption & Partial Deletion Recovery (Requirement 4)
    // ------------------------------------------------------------------
    let fullyDeleted =
      allTablesDeleted && (authPurgeError === null || authUserDeleted);

    if (validatedTokenPayload) {
      if (fullyDeleted) {
        try {
          // Complete erasure: Mark nonce permanently consumed in durable ledger & cache
          await consumeDeletionNonce(
            validatedTokenPayload.jti,
            validatedTokenPayload,
            'consumed',
            adminClient || supabase
          );

          // Clean up any lingering partial recovery records for this email (anonymizing PII)
          if (adminClient || supabase) {
            try {
              await (adminClient || supabase)
                .from('consumed_deletion_nonces')
                .update({ status: 'consumed', email: null, user_id: null })
                .eq('email', validatedTokenPayload.email)
                .eq('status', 'partial');
            } catch {}
          }
        } catch (nonceErr) {
          // If durable ledger write fails (e.g. unexpected/missing DB columns),
          // do NOT claim deletion fully succeeded without durable replay protection!
          fullyDeleted = false;
        }
      } else {
        try {
          // Partial deletion: Mark as partial recovery in durable ledger so retry can resume
          await consumeDeletionNonce(
            validatedTokenPayload.jti,
            validatedTokenPayload,
            'partial',
            adminClient || supabase
          );
        } catch {}
      }
    }

    // ------------------------------------------------------------------
    // 5. Build response with accurate success semantics (Requirement 5)
    // ------------------------------------------------------------------
    // SEC-6: failure detail to server logs only (redacted).
    if (authPurgeError) {
      reportServerError(req, '/api/auth/delete-account', new Error(`Account deletion auth purge: ${authPurgeError}`));
    }
    for (const [table, result] of Object.entries(deleteResults)) {
      if (!result.deleted) {
        reportServerError(req, '/api/auth/delete-account', new Error(`Account deletion table ${table}: ${result.error || 'unknown error'}`));
      }
    }
    return NextResponse.json(
      {
        cloudDeleted: fullyDeleted,
        authPurged: authUserDeleted,
        // SEC-6 (supersedes QA4-032's redacted echo): per-table and
        // auth-purge DB detail stays in server logs; the client gets
        // only deleted/failed status per table.
        authPurgeError: authPurgeError ? 'failed' : null,
        tableResults: Object.fromEntries(
          Object.entries(deleteResults).map(([table, result]) => [
            table,
            result.deleted ? 'deleted' : 'failed',
          ])
        ),
        userId,
        audit: {
          method: authMethod === 'bearer_token' ? 'Bearer token validated' : 'Verification token validated',
          emailMatched:
            requestEmail === null ||
            (authUser.email && requestEmail === authUser.email.trim().toLowerCase()),
          tablesProcessed: Object.keys(deleteResults).length,
          tablesSucceeded: Object.values(deleteResults).filter((r) => r.deleted).length,
          authPurged: authUserDeleted,
          timestamp: new Date().toISOString(),
        },
        message: fullyDeleted
          ? 'Your ASCEND account and all associated cloud data have been permanently deleted.'
          : authUserDeleted
            ? 'Some cloud tables could not be fully deleted. Please retry or contact support.'
            : 'Account deletion encountered errors. See details.',
      },
      { status: fullyDeleted ? 200 : 207, headers: SECURITY_HEADERS }
    );
  } catch (err: any) {
    reportServerError(req, '/api/auth/delete-account', err); // REL-5
    const safeError = redactSecrets(err?.message || 'Internal deletion failure');
    // Re-audit SEC-R4: a missing deletion secret is a configuration
    // problem, not a deletion failure — answer with the same 503
    // CONFIGURATION_ERROR shape this route uses for its other
    // configuration refusals instead of a generic 500.
    if (safeError.includes('SUPABASE_DELETION_SECRET')) {
      return NextResponse.json(
        {
          cloudDeleted: false,
          error: 'CONFIGURATION_ERROR',
          message:
            'Account deletion cannot be processed: server configuration is incomplete. Please contact support.',
        },
        { status: 503, headers: SECURITY_HEADERS }
      );
    }
    // SEC-6: generic client message; safeError detail was already
    // logged via reportServerError above.
    return NextResponse.json(
      {
        cloudDeleted: false,
        error: 'DELETION_FAILED',
        message: 'Account deletion failed. Please try again or contact support.',
      },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
