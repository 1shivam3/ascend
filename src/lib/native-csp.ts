/**
 * Bundled native-shell Content-Security-Policy (Phase-2 P2-S8).
 *
 * The Capacitor WebView holds the localStorage Supabase session but
 * shipped with no CSP at all: next.config.js headers() are
 * server-only and dropped for the static native export. The root
 * layout emits this policy as a <meta http-equiv> ONLY for native
 * export builds (ASCEND_NATIVE_EXPORT=1); web keeps the header CSP.
 *
 * connect-src is pinned to the single Supabase project host derived
 * from NEXT_PUBLIC_SUPABASE_URL plus the API origin derived from
 * NEXT_PUBLIC_API_BASE_URL — an XSS in the shell cannot exfiltrate
 * the session to an attacker-owned Supabase project. When the
 * Supabase URL is absent/unparseable at build time the policy falls
 * back to the *.supabase.co wildcard (documented, same fallback as
 * the web header in next.config.js) rather than breaking sync.
 *
 * P3-G4: Vercel Analytics + Speed Insights are deliberately
 * absent here — their same-origin /_vercel/* script/beacon don't
 * exist in the bundled shell, TelemetryProvider gates them off
 * native, and they are declared web-only (privacy §4,
 * PLAY_STORE_COMPLIANCE). Do not add their hosts without
 * re-declaring them for Android.
 *
 * Directives mirror the web policy where a meta policy can express
 * them. frame-ancestors / report-uri / report-to are ignored in
 * <meta> delivery and are omitted. 'unsafe-inline' script/style and
 * 'wasm-unsafe-eval' stay for the same documented reasons as web
 * (Next flight-data inline scripts, React style props, MediaPipe
 * WASM) — see next.config.js SEC-16/F-06 notes.
 */

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function supabaseHosts(supabaseUrl: string | undefined): { https: string; wss: string } {
  const origin = originOf(supabaseUrl);
  if (origin) {
    const host = new URL(origin).hostname;
    return { https: `https://${host}`, wss: `wss://${host}` };
  }
  // Fallback only when the project URL is absent at build time.
  return { https: 'https://*.supabase.co', wss: 'wss://*.supabase.co' };
}

export function buildNativeCsp(env: {
  supabaseUrl?: string;
  apiBaseUrl?: string;
}): string {
  const supabase = supabaseHosts(env.supabaseUrl);
  const apiOrigin = originOf(env.apiBaseUrl) ?? 'https://ascendtonext.vercel.app';
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://www.googletagmanager.com https://*.google-analytics.com https://js.sentry-cdn.com",
    "script-src-attr 'none'",
    "object-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${supabase.https} https://images.openfoodfacts.org https://*.openfoodfacts.org https://lh3.googleusercontent.com https://*.google-analytics.com https://*.googletagmanager.com`,
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} ${supabase.https} ${supabase.wss} https://world.openfoodfacts.org https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://*.ingest.us.sentry.io https://*.ingest.sentry.io`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "form-action 'self'",
    "base-uri 'self'",
  ].join('; ');
}
