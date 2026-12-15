/**
 * error-report.ts — client crash reporting (Batch 8, REL-5).
 *
 * Before this, Sentry was the CDN loader only (loaded after
 * consent) and React error boundaries only console.error'd — so
 * boundary-caught render crashes were never captured even for
 * consenting users, and unhandled promise rejections had no
 * handler at all.
 *
 * CONSENT IS PRESERVED: nothing is sent unless telemetry consent
 * is 'accepted' at event time. The Sentry loader itself only loads
 * post-consent (TelemetryProvider), and reportClientError checks
 * consent again before calling captureException, so a consent
 * revocation stops reporting immediately. Messages are scrubbed
 * with redactSecrets and capped; no workout/nutrition/body data,
 * no user identifiers are attached.
 */
import { getTelemetryConsent } from './telemetry';
import { redactSecrets, scrubErrorMessage } from './redact';

export type ClientErrorContext =
  | 'boundary'
  | 'global-boundary'
  | 'unhandledrejection'
  | 'window-error';

interface SentryLike {
  captureException?: (error: unknown, hint?: unknown) => void;
}

function getSentry(): SentryLike | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Sentry?: SentryLike }).Sentry;
}

/**
 * P2-F6: scrub text destined for Sentry beyond redactSecrets —
 * email addresses (PII) and URL query strings (tokens/codes ride
 * there) must not survive in the message OR the stack frames.
 */
function scrubForSentry(text: string): string {
  return redactSecrets(text)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\?[^\s)]*/g, '');
}

const MAX_STACK_LINES = 30;
const MAX_STACK_CHARS = 4000;

/**
 * P2-F6: the scrubbed error used to be a fresh `new Error(...)`, so
 * its stack pointed at reportClientError for every crash — Sentry
 * grouped unrelated errors together and no culprit frame survived.
 * Preserve the ORIGINAL frames, scrubbed: the first line is rebuilt
 * from the scrubbed name+message (the raw first line embeds the raw
 * message), frame lines are secret/PII-scrubbed and capped. A
 * throwable with no stack gets NO fabricated frames — a bare
 * "Name: message" stack groups by message instead of by this file.
 */
function scrubbedStack(
  error: unknown,
  name: string,
  message: string,
): string {
  const header = `${name}: ${message}`;
  const raw = error instanceof Error ? error.stack : undefined;
  if (!raw) return header;
  const frames = raw
    .split('\n')
    .slice(1)
    .filter((line) => /^\s*at\s/.test(line) || line.includes('@'))
    .slice(0, MAX_STACK_LINES)
    .map((line) => scrubForSentry(line));
  if (frames.length === 0) return header;
  return [header, ...frames].join('\n').slice(0, MAX_STACK_CHARS);
}

/**
 * Report a client error to Sentry iff the user consented and the
 * loader is present. Returns true when an event was handed to
 * Sentry. Never throws — reporting must not break recovery UI.
 */
export function reportClientError(
  error: unknown,
  context: ClientErrorContext,
  digest?: string,
): boolean {
  try {
    if (getTelemetryConsent() !== 'accepted') return false;
    const sentry = getSentry();
    if (!sentry?.captureException) return false;
    const rawName = error instanceof Error ? error.name : 'Error';
    const name = scrubForSentry(String(rawName || 'Error')).slice(0, 100) || 'Error';
    const message = scrubForSentry(scrubErrorMessage(error));
    const scrubbed = new Error(message);
    scrubbed.name = name;
    scrubbed.stack = scrubbedStack(error, name, message);
    sentry.captureException(scrubbed, {
      tags: { ascend_context: context },
      extra: digest ? { digest } : undefined,
      // P2-F6: a Next digest identifies one server error — group by
      // it (per context) instead of by whatever frame survived.
      // Without a digest, the preserved stack drives grouping.
      fingerprint: digest ? [context, digest] : undefined,
    });
    return true;
  } catch {
    return false;
  }
}

let handlersInstalled = false;

/**
 * Install unhandledrejection + window error handlers once.
 * Gating happens per-event inside reportClientError, so installing
 * before consent is safe: events are dropped until the user opts in.
 */
export function installGlobalErrorHandlers(): void {
  if (handlersInstalled || typeof window === 'undefined') return;
  handlersInstalled = true;
  window.addEventListener('unhandledrejection', (event) => {
    reportClientError(event.reason, 'unhandledrejection');
  });
  window.addEventListener('error', (event) => {
    // Resource-load errors (img/script) have no error object; they
    // are not app crashes and would flood the project.
    if (!event.error) return;
    reportClientError(event.error, 'window-error');
  });
}
