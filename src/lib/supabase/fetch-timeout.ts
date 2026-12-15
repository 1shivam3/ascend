/**
 * REL-3 (pre-Play audit): bounded Supabase requests.
 *
 * No Supabase request anywhere had a timeout. On the client, one
 * hung fetch (captive portal, stalled TCP — common on mobile
 * networks) wedged sync for the whole session: the in-flight sync
 * promise never settled, every later trigger returned the same dead
 * promise, and backoff retry never scheduled. On the server, the
 * rate-limit / quota RPCs run BEFORE the AI provider deadline
 * starts, so a hung Supabase hung every AI route unboundedly.
 *
 * `fetchWithTimeout` is the ONE wrapper both sides use: it aborts
 * after `timeoutMs` unless the caller already supplied a signal
 * (an explicit caller signal always wins — it carries the caller's
 * own deadline semantics). Implemented with AbortController +
 * setTimeout rather than AbortSignal.timeout so older Android
 * WebViews (the bundled shell's floor) are covered.
 *
 * A timeout surfaces as an AbortError/TimeoutError rejection.
 * Callers must classify it as retryable-transient, never as
 * offline/auth (see classifySyncError in sync.ts).
 */

export const SUPABASE_CLIENT_TIMEOUT_MS = 15_000;
export const SUPABASE_SERVER_TIMEOUT_MS = 8_000;

export function fetchWithTimeout(
  timeoutMs: number,
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return (input, init) => {
    if (init?.signal) {
      return baseFetch(input, init);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const err = new Error(`Supabase request timed out after ${timeoutMs}ms`);
      err.name = 'TimeoutError';
      controller.abort(err);
    }, timeoutMs);
    // Never keep a Node process alive just for this timer.
    (timer as { unref?: () => void }).unref?.();
    return baseFetch(input, { ...init, signal: controller.signal }).finally(() => {
      clearTimeout(timer);
    });
  };
}

/** True when an error is one of our timeout aborts (retryable). */
export function isFetchTimeoutError(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.name === 'TimeoutError') return true;
  return (
    e.name === 'AbortError' &&
    typeof e.message === 'string' &&
    /timed out/i.test(e.message)
  );
}
