import { fetchWithTimeout, SUPABASE_SERVER_TIMEOUT_MS } from '@/lib/supabase/fetch-timeout';
import { reportServerError } from '@/lib/server-error-report';
import { NextResponse } from 'next/server';
import crypto from 'crypto';
import webpush from 'web-push';
import { Receiver } from '@upstash/qstash';
import { createClient } from '@supabase/supabase-js';
import { redactSecrets, readTextBodyWithLimit, rateLimitResponse, rateLimitUnavailableResponse } from '@/lib/server-security';
import { checkRateLimit, RateLimitUnavailableError } from '@/lib/rate-limit';
import { dispatchUrlForQStashVerify } from '@/lib/qstash-verify-url';
import { NotificationPreferences } from '@/lib/types';
import {
  getZonedTime,
  evaluateDueReminders,
  generateIdempotencyKey,
  formatNotificationPayload,
} from '@/lib/notifications';
import {
  claimNotificationDelivery,
  fetchAllSubscriptions,
  markDeliverySuccess,
  markDeliveryFailed,
} from '@/lib/notification-dispatch';

export const runtime = 'nodejs';
// REL-2 (Batch 8): explicit function duration. AI provider chain
// deadline is 15s + bounded pre-checks; 30s fits with margin and is
// valid on Vercel Hobby. Owner: confirm plan limit in dashboard.
export const maxDuration = 30;
export const dynamic = 'force-dynamic';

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

function timingSafeTokenCompare(givenToken: string, expectedSecret: string): boolean {
  if (!givenToken || !expectedSecret) return false;
  const bufA = Buffer.from(givenToken);
  const bufB = Buffer.from(expectedSecret);
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison to mitigate timing side channels
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/** P2-S11: minimum CRON_SECRET length (see deletion-token.ts). */
const MIN_CRON_SECRET_LENGTH = 32;

export async function POST(req: Request) {
  // 1. Cron / QStash Authentication (Fail Closed)
  const rawCronSecret = process.env.CRON_SECRET?.trim();
  const qstashCurrentKey = process.env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const qstashNextKey = process.env.QSTASH_NEXT_SIGNING_KEY?.trim();

  // P2-S11: a present-but-short CRON_SECRET is a configuration error,
  // never an accepted credential — at the middleware floor rate
  // (300/min/IP) a short human-chosen secret is online-brute-forceable
  // across IPs. QStash-only deployments (no CRON_SECRET) are unaffected.
  if (rawCronSecret && rawCronSecret.length < MIN_CRON_SECRET_LENGTH) {
    return NextResponse.json(
      {
        error: 'CONFIGURATION_ERROR',
        message: 'Cron authentication secret is too short (minimum 32 characters)',
      },
      { status: 500 }
    );
  }
  const cronSecret = rawCronSecret;

  if (!cronSecret && !qstashCurrentKey) {
    return NextResponse.json(
      {
        error: 'CONFIGURATION_ERROR',
        message: 'Cron authentication secret or QStash signing key is not configured',
      },
      { status: 500 }
    );
  }

  let isAuthorized = false;

  // Method A: Native Upstash QStash cryptographic signature
  const upstashSignature = req.headers.get('upstash-signature');
  if (upstashSignature && (qstashCurrentKey || qstashNextKey)) {
    try {
      const receiver = new Receiver({
        currentSigningKey: qstashCurrentKey,
        nextSigningKey: qstashNextKey,
      });
      // Audit-3 SEC2-6: cap the body read BEFORE signature verification.
      // Legitimate QStash payloads here are empty/tiny; an unbounded
      // text() let an unauthenticated caller stream an arbitrarily large
      // (or slow) body into memory behind a bogus signature header.
      // Over-cap reads throw and are treated as a failed verification.
      // (Nothing downstream reads the request body — the handler works
      // from headers + the database — so no clone is needed.)
      const rawBody = await readTextBodyWithLimit(req, 64 * 1024);
      const isValid = await receiver.verify({
        signature: upstashSignature,
        body: rawBody,
        // SEC-11: pin the url claim to this endpoint.
        url: dispatchUrlForQStashVerify(),
      });
      if (isValid) {
        isAuthorized = true;
      }
    } catch {
      // Signature verification failed
    }
  }

  // Method B: Bearer token (Authorization or Upstash-Forward-Authorization)
  if (!isAuthorized && cronSecret) {
    const authHeader =
      req.headers.get('authorization') || req.headers.get('upstash-forward-authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const token = authHeader.substring(7).trim();
      if (timingSafeTokenCompare(token, cronSecret)) {
        isAuthorized = true;
      }
    }
  }

  if (!isAuthorized) {
    // P2-S11: throttle auth FAILURES per IP (failClosed). Successful
    // cron/QStash runs never claim this limiter, so QStash's rotating
    // egress IPs cannot lock out legitimate dispatch; only guessing
    // is budgeted (10 failures / 15 min / IP, then 429). Limiter
    // outage on a failed-auth request answers 503 rather than
    // degrading to per-instance counting.
    try {
      const failureLimit = await checkRateLimit(req, {
        windowMs: 15 * 60 * 1000,
        maxRequests: 10,
        keyPrefix: 'dispatch-auth-failure',
        failClosed: true,
      });
      if (!failureLimit.success) {
        return rateLimitResponse(failureLimit.resetMs);
      }
    } catch (err) {
      if (err instanceof RateLimitUnavailableError) {
        return rateLimitUnavailableResponse();
      }
      throw err;
    }
    return NextResponse.json(
      { error: 'UNAUTHORIZED', message: 'Valid QStash signature or Bearer token required' },
      { status: 401 }
    );
  }

  // 2. Validate VAPID Configuration
  const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const vapidSubject = process.env.VAPID_SUBJECT?.trim();

  if (!vapidPublicKey || !vapidPrivateKey || !vapidSubject) {
    return NextResponse.json(
      { error: 'CONFIGURATION_ERROR', message: 'Web Push VAPID keys are not configured' },
      { status: 500 }
    );
  }

  try {
    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
  } catch (vapidErr: any) {
    // SEC-6: detail in server logs only, generic client message.
    reportServerError(null, '/api/notifications/dispatch', vapidErr instanceof Error ? vapidErr : new Error('Invalid VAPID credentials'));
    return NextResponse.json(
      {
        error: 'CONFIGURATION_ERROR',
        message: 'Notification service is not configured correctly.',
      },
      { status: 500 }
    );
  }

  // 3. Supabase Admin Client
  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'CONFIGURATION_ERROR', message: 'Supabase admin client is not configured' },
      { status: 500 }
    );
  }

  try {
    // 4. Fetch subscriptions, paginated (gauntlet SEC-09 helper —
    // see notification-dispatch.ts for the cap/truncation contract).
    // No per-IP rate limit on AUTHORIZED runs on purpose: this
    // endpoint is secret-authenticated (QStash signature or cron
    // Bearer), and a limiter keyed on QStash's rotating egress IPs
    // could break legitimate cron runs. Auth failures are throttled
    // separately above (P2-S11).
    let subscriptions: any[];
    let truncated = false;
    try {
      const fetched = await fetchAllSubscriptions(supabase);
      subscriptions = fetched.subscriptions;
      truncated = fetched.truncated;
    } catch (pageErr: any) {
      // SEC-6: detail in server logs only, generic client message.
      reportServerError(null, '/api/notifications/dispatch', pageErr instanceof Error ? pageErr : new Error('Subscription fetch failed'));
      return NextResponse.json(
        { error: 'DATABASE_ERROR', message: 'Could not load notification subscriptions.' },
        { status: 500 }
      );
    }

    if (subscriptions.length === 0) {
      return NextResponse.json({
        success: true,
        stats: {
          examined: 0,
          due: 0,
          sent: 0,
          failed: 0,
          expired: 0,
          skipped: 0,
        },
        message: 'No active push subscriptions found',
      });
    }

    // 5. Batch-fetch preferences for active registered users (avoid N+1 queries)
    const userIds = Array.from(
      new Set(subscriptions.map((s) => s.user_id).filter((id): id is string => Boolean(id)))
    );
    const prefMap = new Map<string, NotificationPreferences>();

    if (userIds.length > 0) {
      const { data: prefRows, error: prefErr } = await supabase
        .from('notification_preferences')
        .select('user_id, preferences')
        .in('user_id', userIds);

      if (!prefErr && prefRows) {
        for (const row of prefRows) {
          if (row.user_id && row.preferences) {
            prefMap.set(row.user_id, row.preferences as NotificationPreferences);
          }
        }
      }
    }

    // 6. Evaluate due reminders, then dispatch with bounded
    // concurrency (REL-10: the old fully-serial loop over up to
    // 20k subscriptions timed out mid-run at any real scale, and
    // tail subscriptions starved on every QStash retry).
    let examined = 0;
    let due = 0;
    let sent = 0;
    let failed = 0;
    let expired = 0;
    let skipped = 0;
    const now = new Date();

    type DispatchJob = {
      endpoint: string;
      p256dh: string;
      auth: string;
      userId: string;
      reminder: ReturnType<typeof evaluateDueReminders>[number];
    };
    const jobs: DispatchJob[] = [];

    for (const sub of subscriptions) {
      examined++;
      if (!sub.endpoint || !sub.p256dh || !sub.auth) {
        skipped++;
        continue;
      }
      // Guest subscriptions without persisted user preferences are never notified with fabricated defaults
      if (!sub.user_id) {
        skipped++;
        continue;
      }
      const prefs = prefMap.get(sub.user_id);
      if (!prefs || !prefs.enabled) {
        skipped++;
        continue;
      }
      const zoned = getZonedTime(now, sub.timezone);
      const dueReminders = evaluateDueReminders(zoned, prefs, { windowMinutes: 60 });
      if (dueReminders.length === 0) {
        skipped++;
        continue;
      }
      for (const reminder of dueReminders) {
        due++;
        jobs.push({
          endpoint: sub.endpoint,
          p256dh: sub.p256dh,
          auth: sub.auth,
          userId: sub.user_id,
          reminder,
        });
      }
    }

    const runJob = async (job: DispatchJob): Promise<void> => {
      const idempotencyKey = generateIdempotencyKey(job.endpoint, job.reminder.occurrenceId);
      // Atomic delivery claim (idempotency unchanged by concurrency)
      const claimed = await claimNotificationDelivery(supabase, {
        idempotencyKey,
        endpoint: job.endpoint,
        userId: job.userId,
        notificationType: job.reminder.type,
      });
      if (!claimed) {
        skipped++;
        return;
      }
      const payload = formatNotificationPayload(job.reminder.type, job.reminder.mealType);
      const targetUrl = payload.tab === 'home' ? '/' : `/?tab=${payload.tab}`;
      const pushData = JSON.stringify({
        title: payload.title,
        body: payload.body,
        tag: payload.tag,
        tab: payload.tab,
        url: targetUrl,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        data: { url: targetUrl, tab: payload.tab, timestamp: Date.now() },
      });
      try {
        await webpush.sendNotification(
          { endpoint: job.endpoint, keys: { p256dh: job.p256dh, auth: job.auth } },
          pushData,
          {
            vapidDetails: {
              subject: vapidSubject,
              publicKey: vapidPublicKey,
              privateKey: vapidPrivateKey,
            },
            // REL-10: per-send socket timeout; one hung push
            // endpoint must not stall the whole run.
            timeout: 10_000,
          },
        );
        await markDeliverySuccess(supabase, idempotencyKey);
        sent++;
      } catch (sendErr: any) {
        const statusCode = sendErr?.statusCode;
        const safeMsg = redactSecrets(sendErr?.message || 'Send failure');
        if (statusCode === 404 || statusCode === 410) {
          expired++;
          await markDeliveryFailed(supabase, idempotencyKey, 'Subscription expired (HTTP 410/404)');
          await supabase.from('push_subscriptions').delete().eq('endpoint', job.endpoint);
        } else {
          failed++;
          await markDeliveryFailed(supabase, idempotencyKey, safeMsg);
        }
      }
    };

    const CONCURRENCY = 10;
    let jobIndex = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
        while (jobIndex < jobs.length) {
          const job = jobs[jobIndex++];
          await runJob(job);
        }
      }),
    );

    // 7. Return sanitized response with aggregate counters (no sensitive data)
    const totalFailure = due > 0 && sent === 0 && failed > 0;
    return NextResponse.json({
      success: !totalFailure,
      stats: {
        examined,
        due,
        sent,
        failed,
        expired,
        skipped,
      },
      ...(truncated ? { truncated: true } : {}),
      message: `Examined ${examined} subscriptions: ${sent} sent, ${skipped} skipped, ${failed} failed, ${expired} expired${truncated ? ' (subscription list truncated at safety cap)' : ''}`,
    }, { status: totalFailure ? 502 : 200 });
  } catch (err: any) {
    // SEC-6: generic client message; detail in server logs only.
    reportServerError(null, '/api/notifications/dispatch', err); // REL-5 structured log (cron: no consent header)
    return NextResponse.json(
      { error: 'DISPATCH_ERROR', message: 'Notification dispatch failed.' },
      { status: 500 }
    );
  }
}
