/**
 * native-auth.ts — OAuth return path for the bundled Android shell
 * (Batch 2b, AND-5).
 *
 * Google blocks OAuth inside WebViews (disallowed_useragent), and
 * Capacitor kicks non-app hosts to the external browser — so the
 * old redirectTo=window.location.origin flow could never complete
 * natively. Native flow:
 *   1. signInWithOAuth(skipBrowserRedirect) returns the provider URL
 *      with redirectTo = com.ascend.training://auth-callback.
 *   2. @capacitor/browser opens it in a Custom Tab (system browser).
 *   3. Supabase redirects to the custom scheme; Android delivers it
 *      to MainActivity (intent-filter in AndroidManifest.xml) and
 *      Capacitor surfaces it as appUrlOpen.
 *   4. We close the Custom Tab and complete the session:
 *      PKCE ?code= -> exchangeCodeForSession. The existing
 *      onAuthStateChange handler then drives sync/merge routing.
 *
 * P3-H1 (Batch 15): the implicit #access_token/#refresh_token ->
 * setSession branch is DELETED. The custom scheme is hijackable (any
 * app can register it), so token-bearing callbacks are refused
 * outright, and a ?code= is exchanged only while a fresh sign-in
 * intent (recorded when this device started the flow) exists —
 * see auth-callback.ts. PKCE additionally binds the code to the
 * verifier stored in this WebView, so an intercepted/injected code
 * cannot exchange.
 *
 * Owner step (docs/RELEASE.md): add the exact redirect URL below to
 * Supabase Auth -> URL Configuration -> Redirect URLs.
 *
 * FIXED-NEEDS-DEVICE: unit-tested parsing; the full round trip needs
 * a real phone + the Supabase allowlist entry.
 */

import { Capacitor } from '@capacitor/core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { clearSignInIntent, hasFreshSignInIntent, notifyAuthLinkRefused, writeSignInIntent } from './auth-callback';

export const NATIVE_AUTH_REDIRECT = 'com.ascend.training://auth-callback';

export type AuthCallback =
  | { kind: 'code'; code: string }
  | { kind: 'error'; error: string };

/** Parse a deep-link URL; returns null for non-auth URLs. */
export function parseAuthCallbackUrl(url: string): AuthCallback | null {
  if (!url.startsWith(NATIVE_AUTH_REDIRECT)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'error', error: 'malformed_callback_url' };
  }
  const query = parsed.searchParams;
  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const error =
    query.get('error_description') ?? query.get('error') ??
    fragment.get('error_description') ?? fragment.get('error');
  if (error) return { kind: 'error', error };
  // P3-H1: implicit tokens are never honoured (see header). A
  // token-bearing callback did not come from our PKCE flow.
  if (
    fragment.has('access_token') ||
    fragment.has('refresh_token') ||
    query.has('access_token') ||
    query.has('refresh_token')
  ) {
    return { kind: 'error', error: 'implicit_tokens_rejected' };
  }
  const code = query.get('code');
  if (code) return { kind: 'code', code };
  return { kind: 'error', error: 'empty_callback' };
}

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Start OAuth in the system browser. Returns an error message or
 * null on success (success = browser opened; completion arrives via
 * the appUrlOpen listener).
 */
export async function signInWithOAuthNative(
  supabase: SupabaseClient,
  provider: 'google' | 'apple',
): Promise<string | null> {
  // P3-H1: record the intent at flow start (the sync engine also
  // writes it; writing here keeps the native path self-contained).
  // The callback handler refuses codes without a fresh intent.
  writeSignInIntent();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: NATIVE_AUTH_REDIRECT,
      skipBrowserRedirect: true,
    },
  });
  if (error) return error.message;
  if (!data?.url) return 'oauth_url_missing';
  const { Browser } = await import('@capacitor/browser');
  await Browser.open({ url: data.url });
  return null;
}

/**
 * AND-18: share links are https://ascendtonext.vercel.app/#plan=...
 * The manifest App Link (root path only) delivers them as
 * appUrlOpen; extract the hash so the web app's existing #plan=
 * listener (ClientApp) can import it. Returns null for anything
 * that is not our root share link — /privacy etc. never reach the
 * app (the intent-filter is path="/"), and a bare root link needs
 * no forwarding.
 */
export function parseAppLinkHash(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname !== 'ascendtonext.vercel.app') return null;
  if (parsed.pathname !== '/') return null;
  const hash = parsed.hash;
  if (!hash.includes('plan=') && !hash.startsWith('#v1_')) return null;
  return hash;
}

let appLinkListenerRegistered = false;

/**
 * Register the share-link appUrlOpen handler once. Separate from
 * the auth listener: guests never load the sync engine, but a
 * shared plan link must still import for them. No-op on web.
 */
export async function registerAppLinkListener(): Promise<void> {
  if (appLinkListenerRegistered || !isNativePlatform()) return;
  appLinkListenerRegistered = true;
  const { App } = await import('@capacitor/app');
  await App.addListener('appUrlOpen', ({ url }) => {
    const hash = parseAppLinkHash(url);
    if (!hash) return;
    // Setting location.hash fires ClientApp's hashchange listener,
    // which decodes, strips and opens the import modal (FUNC-67).
    window.location.hash = hash;
  });
}

let listenerRegistered = false;

/** Register the appUrlOpen handler once. No-op on web. */
export async function registerNativeAuthListener(
  supabase: SupabaseClient,
): Promise<void> {
  if (listenerRegistered || !isNativePlatform()) return;
  listenerRegistered = true;
  const { App } = await import('@capacitor/app');
  await App.addListener('appUrlOpen', async ({ url }) => {
    const callback = parseAuthCallbackUrl(url);
    if (!callback) return;
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.close();
    } catch {
      /* Custom Tab may already be gone */
    }
    try {
      if (callback.kind === 'code') {
        // P3-H1: only complete a flow this device started recently.
        // An unsolicited callback (another app firing our scheme
        // with its own code) is ignored — PKCE would fail the
        // exchange anyway, but it must not even reach it.
        if (!hasFreshSignInIntent()) {
          console.warn('[ascend] Native OAuth callback refused: no fresh sign-in intent');
          // Batch 17 P4-H1E: honest surface + resend path.
          notifyAuthLinkRefused('reject-no-intent');
          return;
        }
        const { error } = await supabase.auth.exchangeCodeForSession(callback.code);
        if (error) {
          console.warn('[ascend] Native OAuth code exchange failed:', error.message);
          notifyAuthLinkRefused('exchange-failed');
        } else {
          clearSignInIntent();
        }
      } else {
        console.warn('[ascend] Native OAuth callback error:', callback.error);
        notifyAuthLinkRefused('provider-error');
      }
    } catch (err) {
      console.warn('[ascend] Native OAuth completion threw:', err);
    }
  });
}
