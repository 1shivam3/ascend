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
import { scrubErrorMessage } from './redact';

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
    const name = error instanceof Error ? error.name : 'Error';
    const scrubbed = new Error(scrubErrorMessage(error));
    scrubbed.name = name;
    sentry.captureException(scrubbed, {
      tags: { ascend_context: context },
      extra: digest ? { digest } : undefined,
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
