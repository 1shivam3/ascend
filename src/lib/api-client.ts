/**
 * api-client.ts — single entry point for every /api/* call.
 *
 * Web/PWA: NEXT_PUBLIC_API_BASE_URL is unset, base is '' and calls
 * stay same-origin (Vercel serves pages + API routes together).
 *
 * Native (Capacitor bundled shell): the app origin is
 * https://localhost and there is no server in the bundle, so the
 * native build (scripts/build-native.mjs) bakes
 * NEXT_PUBLIC_API_BASE_URL=https://ascendtonext.vercel.app and every
 * call goes to the production API cross-origin. The API middleware
 * allowlists the native origins for CORS (src/middleware.ts).
 *
 * NEXT_PUBLIC_API_BASE_URL is a public URL, not a secret.
 *
 * Batch 8 (REL-5/REL-6): every call carries a bounded timeout
 * (default 30s — above the 15s AI provider deadline + pre-checks,
 * below "spinner forever") combined with any caller signal, and
 * the diagnostics-consent header is attached ONLY when the user
 * accepted telemetry consent, so server-side error capture
 * (server-error-report.ts) honors the same opt-in.
 */
import { getTelemetryConsent, DIAGNOSTICS_CONSENT_HEADER } from './telemetry';

const RAW_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '';

/** Normalized base: no trailing slash. '' means same-origin. */
export const API_BASE_URL = RAW_BASE.replace(/\/+$/, '');

export const API_FETCH_DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Join an API path onto the configured base.
 * `path` must start with '/api/'. Query strings pass through.
 */
export function apiUrl(path: string): string {
  if (!path.startsWith('/')) {
    throw new Error(`apiUrl path must start with "/": ${path}`);
  }
  return `${API_BASE_URL}${path}`;
}

export interface ApiFetchInit extends RequestInit {
  /** Override the default 30s timeout. 0 disables (streaming). */
  timeoutMs?: number;
}

/** fetch() against the API base, with timeout + consent header. */
export function apiFetch(path: string, init?: ApiFetchInit): Promise<Response> {
  const { timeoutMs = API_FETCH_DEFAULT_TIMEOUT_MS, signal, headers, ...rest } =
    init ?? {};

  const mergedHeaders = new Headers(headers);
  if (getTelemetryConsent() === 'accepted') {
    mergedHeaders.set(DIAGNOSTICS_CONSENT_HEADER, '1');
  }

  if (!timeoutMs || timeoutMs <= 0) {
    return fetch(apiUrl(path), { ...rest, headers: mergedHeaders, signal });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCallerAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  return fetch(apiUrl(path), {
    ...rest,
    headers: mergedHeaders,
    signal: controller.signal,
  }).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
  });
}
