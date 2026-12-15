/**
 * auth-callback.ts — P3-H1 (Batch 15): bind every auth callback to a
 * sign-in flow THIS device started, recently.
 *
 * Before this, the Supabase client ran the implicit flow with
 * detectSessionInUrl, and the native deep-link handler setSession'd
 * whatever tokens arrived over the hijackable custom scheme. Anyone
 * could fire a callback carrying THEIR tokens (native scheme or a
 * web `#access_token=…` link) and silently sign the victim into the
 * attacker's account — health data then synced there (login CSRF /
 * session fixation).
 *
 * The fix is layered:
 *  1. flowType 'pkce' (client.ts): callbacks carry a one-time ?code=
 *     that only exchanges against the code_verifier stored by the
 *     browser/app that STARTED the flow. An intercepted or injected
 *     code is useless without that verifier.
 *  2. Implicit hash tokens are never accepted anywhere (native-auth
 *     deletes its tokens branch; the web handler below strips them).
 *  3. Fresh sign-in intent: a callback is honoured only while a
 *     sign-in intent recorded at flow start is fresh (same key +
 *     60-minute window the sync merge gate uses — sync.ts
 *     SIGN_IN_INTENT_KEY / SIGN_IN_INTENT_MAX_AGE_MS; a test pins the
 *     two definitions equal because sync.ts cannot import this file
 *     without a cycle through native-auth). Batch 17: the intent
 *     IS consumed on a successful exchange (the merge gate is
 *     state-based since P3-N5 and no longer needs it), so a
 *     replayed callback cannot ride the same intent twice.
 *
 * FIXED-NEEDS-DEVICE: the native round trip (Custom Tab → deep link
 * → exchange) and the Supabase redirect allowlist need a real phone.
 */

export const SIGN_IN_INTENT_KEY = 'ascend_signin_intent';
export const SIGN_IN_INTENT_MAX_AGE_MS = 60 * 60 * 1000;

/** Record that the user just started a sign-in flow on this device. */
export function writeSignInIntent(now: number = Date.now()): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(SIGN_IN_INTENT_KEY, JSON.stringify({ at: now }));
  } catch {
    // Best-effort — but note the failure direction flipped with
    // P3-H1: no intent now means the callback is REFUSED (the user
    // retries sign-in), never silently accepted.
  }
}

export function readSignInIntentAt(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(SIGN_IN_INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown };
    return typeof parsed.at === 'number' && Number.isFinite(parsed.at)
      ? parsed.at
      : null;
  } catch {
    return null;
  }
}

/** True only for an intent recorded within the freshness window. */
export function hasFreshSignInIntent(
  intentAt: number | null = readSignInIntentAt(),
  now: number = Date.now(),
): boolean {
  if (intentAt === null) return false;
  return now >= intentAt && now - intentAt <= SIGN_IN_INTENT_MAX_AGE_MS;
}

export type AuthCallbackDecision =
  | 'exchange-code'
  | 'exchange-failed'
  | 'reject-implicit-tokens'
  | 'reject-no-intent'
  | 'none';

/** Consume the intent (single-flow binding; Batch 17). */
export function clearSignInIntent(): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(SIGN_IN_INTENT_KEY);
  } catch {
    // Best-effort.
  }
}

/**
 * Batch 17 P4-H1E: a refused/failed email link must not die
 * silently (cross-device open, >1h old, exchange failure were
 * console.warn only). Record a one-shot notice + broadcast;
 * ClientApp renders it as a toast with an "Open sign-in"
 * resend action. Session-scoped: it describes this landing.
 */
export const AUTH_LINK_REFUSED_KEY = 'ascend_auth_link_refused';
export const AUTH_LINK_REFUSED_EVENT = 'ascend:auth-link-refused';

export function notifyAuthLinkRefused(reason: string): void {
  try {
    if (typeof window === 'undefined') return;
    sessionStorage.setItem(
      AUTH_LINK_REFUSED_KEY,
      JSON.stringify({ reason, at: Date.now() }),
    );
    window.dispatchEvent(
      new CustomEvent(AUTH_LINK_REFUSED_EVENT, { detail: { reason } }),
    );
  } catch {
    // Best-effort — the console warning remains.
  }
}

export function consumeAuthLinkRefusedNotice(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const present = sessionStorage.getItem(AUTH_LINK_REFUSED_KEY) !== null;
    if (present) sessionStorage.removeItem(AUTH_LINK_REFUSED_KEY);
    return present;
  } catch {
    return false;
  }
}

/**
 * Pure callback verdict. Implicit tokens are rejected outright —
 * even with a fresh intent — because the PKCE flow never produces
 * them; a token-bearing callback is by definition not ours.
 */
export function decideAuthCallback(args: {
  hasCode: boolean;
  hasImplicitTokens: boolean;
  intentAt: number | null;
  now: number;
}): AuthCallbackDecision {
  if (args.hasImplicitTokens) return 'reject-implicit-tokens';
  if (!args.hasCode) return 'none';
  return hasFreshSignInIntent(args.intentAt, args.now)
    ? 'exchange-code'
    : 'reject-no-intent';
}

const IMPLICIT_TOKEN_PARAMS = ['access_token', 'refresh_token'] as const;

/**
 * Web entry point, called once on app mount (ClientApp). Inspects
 * the landing URL for auth-callback material:
 *  - `#access_token=…` (implicit): stripped from the URL, never
 *    exchanged. Other hash content (#plan= share links,
 *    #reset-password) is preserved.
 *  - `?code=…` (PKCE): exchanged only with a fresh sign-in intent;
 *    the code is stripped either way so it cannot linger in history,
 *    analytics page_location, or a copied link.
 *  - `?error=…` from the provider: stripped, logged, nothing else.
 * Returns the decision for tests/diagnostics. Never throws.
 */
export async function handleWebAuthCallback(): Promise<AuthCallbackDecision> {
  if (typeof window === 'undefined') return 'none';
  try {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
    const hasImplicitTokens = IMPLICIT_TOKEN_PARAMS.some(
      (p) => fragment.has(p) || url.searchParams.has(p),
    );
    const code = url.searchParams.get('code');
    const hasError =
      url.searchParams.has('error') || fragment.has('error');
    if (!hasImplicitTokens && !code && !hasError) return 'none';

    const decision = decideAuthCallback({
      hasCode: Boolean(code),
      hasImplicitTokens,
      intentAt: readSignInIntentAt(),
      now: Date.now(),
    });

    // Strip all auth material from the visible URL BEFORE any await,
    // so it cannot leak into analytics/history while exchange runs.
    for (const p of IMPLICIT_TOKEN_PARAMS) {
      fragment.delete(p);
      url.searchParams.delete(p);
    }
    fragment.delete('error');
    fragment.delete('error_description');
    url.searchParams.delete('code');
    url.searchParams.delete('error');
    url.searchParams.delete('error_description');
    const restHash = fragment.toString();
    // A bare '#reset-password' marker is not key=value shaped; the
    // URLSearchParams round-trip would mangle it to 'reset-password='.
    // Preserve the marker itself (tokens already deleted above);
    // everything else (incl. #plan= share links) round-trips through
    // the cleaned fragment.
    const keepHash =
      window.location.hash === '#reset-password'
        ? '#reset-password'
        : restHash
          ? `#${restHash}`
          : '';
    window.history.replaceState(
      null,
      '',
      `${url.pathname}${url.search}${keepHash}`,
    );

    if (decision === 'exchange-code' && code) {
      // Dynamic import: guests who never sign in must not download
      // supabase-js just because the app mounted (P2-P1).
      const { getSupabase } = await import('./supabase/client');
      const supabase = getSupabase();
      if (!supabase) return decision;
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        console.warn('[ascend] Web OAuth code exchange failed:', error.message);
        notifyAuthLinkRefused('exchange-failed');
        return 'exchange-failed';
      } else {
        clearSignInIntent();
        // The code is already stripped from the URL, so the sync
        // hook's session-evidence probe (?code= / stored token) may
        // have missed this sign-in depending on effect order. Load
        // the engine explicitly; its onAuthStateChange/init drives
        // merge routing, and the intent stays for its gate.
        const { loadSyncEngine } = await import('./supabase/useSupabaseSync');
        await loadSyncEngine().catch(() => {
          /* engine load failure surfaces via sync status on retry */
        });
      }
    } else if (decision !== 'none') {
      console.warn(`[ascend] Auth callback refused: ${decision}`);
      notifyAuthLinkRefused(decision);
    } else if (hasError) {
      // Provider returned ?error= (expired link class): same
      // honest surface, not a silent strip.
      notifyAuthLinkRefused('provider-error');
    }
    return decision;
  } catch (err) {
    console.warn('[ascend] Web auth callback handling threw:', err);
    return 'none';
  }
}
