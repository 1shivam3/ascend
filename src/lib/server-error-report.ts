/**
 * server-error-report.ts — API route error capture (Batch 8, REL-5).
 *
 * Two layers:
 * 1. Structured console.error (route, error name, scrubbed capped
 *    message, request id) — always, so Vercel logs are searchable
 *    instead of free-text. No PII, no request bodies, no secrets.
 * 2. Sentry envelope POST — ONLY when the client sent
 *    `x-ascend-diagnostics: 1`, which apiFetch attaches solely when
 *    the user accepted telemetry consent. The privacy promise
 *    ("diagnostics only if you opt in") therefore holds server-side
 *    too: no consent header, no event leaves the platform.
 *    Cron/dispatch (no user request) gets structured logs only.
 *
 * Fire-and-forget with a 3s timeout; reporting never delays or
 * breaks the response. DSN from SENTRY_DSN or NEXT_PUBLIC_SENTRY_DSN
 * (the DSN is a public ingest identifier, not a secret).
 */
import { scrubErrorMessage } from './redact';
import { DIAGNOSTICS_CONSENT_HEADER } from './telemetry';

export { DIAGNOSTICS_CONSENT_HEADER };

export interface ParsedSentryDsn {
  ingestUrl: string;
  publicKey: string;
  projectId: string;
}

/** Parse a Sentry DSN into its envelope ingest endpoint. Pure. */
export function parseSentryDsn(dsn: string | undefined | null): ParsedSentryDsn | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn.trim());
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\//, '');
    if (!publicKey || !/^\d+$/.test(projectId)) return null;
    return {
      ingestUrl: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
      publicKey,
      projectId,
    };
  } catch {
    return null;
  }
}

export function hasDiagnosticsConsent(req: Request): boolean {
  return req.headers.get(DIAGNOSTICS_CONSENT_HEADER) === '1';
}

/**
 * Structured warning log (reel-audit gap 5): the warn-level sibling
 * of reportServerError for expected fallbacks/notices (provider
 * cascade fell back, upstream timeout, CSP violation report).
 * Same scrubbed-JSON shape so Vercel logs stay searchable, but
 * log-only — warnings never become Sentry events, so no consent
 * question arises. Message is scrubbed + capped here; callers pass
 * raw detail and must not pre-redact.
 */
export function reportServerWarning(
  req: Request | null,
  route: string,
  message: string,
  maxLength = 500,
): void {
  const requestId =
    req?.headers.get('x-vercel-id') || req?.headers.get('x-request-id') || undefined;
  console.warn(
    JSON.stringify({
      level: 'warn',
      route,
      message: scrubErrorMessage(message, maxLength),
      ...(requestId ? { requestId } : {}),
    }),
  );
}

/**
 * Report a server error. `req` may be null for cron/internal work
 * (structured log only). Returns whether a Sentry event was sent.
 */
export function reportServerError(
  req: Request | null,
  route: string,
  error: unknown,
): boolean {
  const name = error instanceof Error ? error.name : 'Error';
  const message = scrubErrorMessage(error);
  const requestId =
    req?.headers.get('x-vercel-id') || req?.headers.get('x-request-id') || undefined;
  console.error(
    JSON.stringify({
      level: 'error',
      route,
      name,
      message,
      ...(requestId ? { requestId } : {}),
    }),
  );

  if (!req || !hasDiagnosticsConsent(req)) return false;
  const parsed = parseSentryDsn(
    process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN,
  );
  if (!parsed) return false;

  const eventId = globalThis.crypto?.randomUUID?.().replace(/-/g, '') ?? `${Date.now()}`;
  const envelope = [
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify({
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: 'node',
      level: 'error',
      logger: 'ascend-api',
      tags: { route },
      exception: { values: [{ type: name, value: message }] },
    }),
  ].join('\n');

  // Fire-and-forget: never block the response on telemetry.
  void fetch(parsed.ingestUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=ascend-api/1.0`,
    },
    body: envelope,
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
  return true;
}
