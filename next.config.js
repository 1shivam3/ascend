/**
 * Two build modes (Batch 2b, AND-1/2):
 * - Web (default, Vercel): full Next server — API routes, middleware,
 *   security headers, canonical-domain redirect.
 * - Native export (ASCEND_NATIVE_EXPORT=1, scripts/build-native.mjs):
 *   static export into out/ for the bundled Capacitor shell. API
 *   routes are moved out of the tree by the build script (they stay
 *   on Vercel; the bundle calls them cross-origin via
 *   NEXT_PUBLIC_API_BASE_URL). headers()/redirects() are server-only
 *   and dropped here — static export ignores them with warnings.
 *   trailingSlash gives out/privacy/index.html etc. so the Capacitor
 *   local server resolves extensionless routes.
 */
const isNativeExport = process.env.ASCEND_NATIVE_EXPORT === '1';

/**
 * P2-S8: pin CSP connect-src/img-src to the single Supabase project
 * host derived from NEXT_PUBLIC_SUPABASE_URL at config load. The old
 * https://*.supabase.co wildcard let any XSS exfiltrate to an
 * attacker-owned Supabase project. Fallback: only when the env var
 * is absent/unparseable (local builds without env) the wildcard
 * remains, documented here — production Vercel builds always carry
 * NEXT_PUBLIC_SUPABASE_URL, so the pinned form is what ships. The
 * native shell mirrors this in src/lib/native-csp.ts.
 */
function supabaseCspHosts() {
  try {
    const host = new URL((process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()).hostname;
    if (host) return { https: `https://${host}`, wss: `wss://${host}` };
  } catch {
    // fall through to wildcard fallback
  }
  return { https: 'https://*.supabase.co', wss: 'wss://*.supabase.co' };
}
const supabaseHosts = supabaseCspHosts();

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  compress: true,
  // Build SHA baked in at build time (Batch 8, REL-1): stamps the
  // service-worker cache name served by src/app/sw.js/route.ts so
  // every deploy changes sw.js bytes. Empty locally -> 'dev' cache.
  env: {
    NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA || '',
  },
  ...(isNativeExport
    ? {
        output: 'export',
        trailingSlash: true,
        images: { unoptimized: true },
        // src/app/api is moved out of the tree for this build, so
        // Next's whole-project type check would fail on tests that
        // import route handlers. Types are gated separately by
        // `npx tsc --noEmit` on the full tree (web build also
        // type-checks); this only skips the duplicate check here.
        typescript: { ignoreBuildErrors: true },
      }
    : {
        // One canonical domain: the old Vercel alias redirects to
        // production. Exact-host match only, so preview deployments
        // (*.vercel.app preview URLs) are untouched. The dashboard
        // half of this (domain settings) is in docs/RELEASE.md.
        redirects: async () => [
          {
            source: '/:path*',
            has: [{ type: 'host', value: 'ascend-ten-lovat.vercel.app' }],
            destination: 'https://ascendtonext.vercel.app/:path*',
            permanent: true,
          },
        ],
      }),
  // Security headers are web-server-only; dropped for native export.
  ...(isNativeExport
    ? {}
    : {
        headers: async () => [
    {
      source: '/:path*',
      headers: [
        {
          key: 'X-Frame-Options',
          value: 'DENY',
        },
        {
          key: 'X-Content-Type-Options',
          value: 'nosniff',
        },
        {
          key: 'Referrer-Policy',
          value: 'strict-origin-when-cross-origin',
        },
        {
          key: 'Permissions-Policy',
          value: 'camera=(self), microphone=(self), geolocation=(), interest-cohort=()',
        },
        {
          key: 'Strict-Transport-Security',
          value: 'max-age=63072000; includeSubDomains; preload',
        },
        {
          key: 'X-XSS-Protection',
          value: '1; mode=block',
        },
        {
          key: 'Reporting-Endpoints',
          value: 'csp="/api/csp-report"',
        },
        {
          key: 'Content-Security-Policy',
          value: [
            "default-src 'self'",
            // SECURITY REVIEW 2026-10-26 (P2-4, deviation — read before
            // "fixing"): script-src 'unsafe-inline' is KEPT on purpose.
            // The app's own theme script already lives in
            // public/theme-init.js and is loaded via next/script, so no
            // app-authored inline script remains — but Next 14 App Router
            // itself emits inline <script> flight-data payloads
            // (self.__next_f.push) on every page. Verified 2026-10-26 by
            // serving the production build and counting: the home page
            // carries 8 inline <script> tags, 7 of them framework flight
            // data. Dropping 'unsafe-inline' without a nonce mechanism
            // would block those payloads and break hydration (SSR HTML
            // renders, client interactivity dies).
            //
            // GAUNTLET SEC-16 UPDATE (2026-10-29): the middleware nonce
            // mechanism WAS built and live-tested — and it does not
            // work for this app. The pages are statically generated
            // (build output: / and /delete-account are ○ static), so
            // their HTML is prerendered at build time and Next never
            // tags the inline scripts with the per-request nonce:
            // served home page carried the nonce in the CSP header but
            // on 0 of its 8 inline scripts, which the browser would
            // have blocked. Nonce CSP only works with per-request
            // dynamic rendering. Removing 'unsafe-inline' therefore
            // still waits on an explicit decision to force dynamic
            // rendering app-wide (SSR cost on every page) — until
            // then this token stays, compensated by the SEC-17 sink
            // scan (no dangerouslySetInnerHTML/eval anywhere in src)
            // and the violation reporting wired below.
            // FORM COACH RUNTIME (2026-11-03): 'wasm-unsafe-eval' is
            // required for WebAssembly.instantiateStreaming / compileStreaming
            // used by MediaPipe Pose Landmarker in workers and main thread.
            // Narrowly scoped to WebAssembly only — does NOT allow JS eval().
            "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://www.googletagmanager.com https://*.google-analytics.com https://js.sentry-cdn.com https://va.vercel-scripts.com",
            // OPEN-ITEMS SEC F-06 (2026-11-01): the nonce/hash routes
            // were re-attempted for this batch and remain impossible
            // for the same reason — the prerendered pages carry 4–6
            // inline flight-data scripts whose bytes are page-specific
            // JSON (no stable hash) and which never receive a nonce
            // (0/8 in the SEC-16 live test). What CAN be tightened
            // safely was: object-src 'none' (no plugin content is ever
            // legitimate here) and script-src-attr 'none' (the whole
            // production build contains zero inline on* handler
            // attributes; React never emits them). script-src
            // 'unsafe-inline' therefore stays, still compensated by
            // the SEC-17 sink scan + violation reporting below.
            // style-src 'unsafe-inline' also stays: React style props
            // render as style attributes at runtime across the app.
            "script-src-attr 'none'",
            "object-src 'none'",
            "style-src 'self' 'unsafe-inline'",
            `img-src 'self' data: blob: ${supabaseHosts.https} https://images.openfoodfacts.org https://*.openfoodfacts.org https://lh3.googleusercontent.com https://*.google-analytics.com https://*.googletagmanager.com`,
            "font-src 'self' data:",
            `connect-src 'self' ${supabaseHosts.https} ${supabaseHosts.wss} https://world.openfoodfacts.org https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://*.ingest.us.sentry.io https://*.ingest.sentry.io`,
            "media-src 'self' blob:",
            "worker-src 'self' blob:",
            "frame-ancestors 'none'",
            "form-action 'self'",
            "base-uri 'self'",
            // Gauntlet SEC-17 (short-term): violation reporting.
            'report-uri /api/csp-report',
            'report-to csp',
          ].join('; '),
        },
      ],
    },
    {
      source: '/delete-account',
      headers: [
        {
          key: 'Referrer-Policy',
          value: 'no-referrer',
        },
        {
          key: 'Cache-Control',
          value: 'no-store, no-cache, must-revalidate, private',
        },
      ],
    },
    {
      source: '/api/auth/delete-account',
      headers: [
        {
          key: 'Referrer-Policy',
          value: 'no-referrer',
        },
        {
          key: 'Cache-Control',
          value: 'no-store, no-cache, must-revalidate, private',
        },
      ],
    },
    {
      source: '/sw.js',
      headers: [
        {
          key: 'Cache-Control',
          value: 'no-cache, no-store, must-revalidate',
        },
        {
          key: 'Content-Type',
          value: 'application/javascript; charset=utf-8',
        },
        {
          key: 'Service-Worker-Allowed',
          value: '/',
        },
      ],
    },
    {
      source: '/manifest.json',
      headers: [
        {
          key: 'Cache-Control',
          value: 'public, max-age=3600',
        },
        {
          key: 'Content-Type',
          value: 'application/manifest+json; charset=utf-8',
        },
      ],
    },
    // Form Coach assets for the bundled native shell (PERF-1):
    // wasm+model are not in the AAB; the app (origin
    // https://localhost) fetches them from here on first use.
    // Public static files, no credentials — echo only the two
    // native origins.
    {
      source: '/mediapipe/:path*',
      has: [{ type: 'header', key: 'origin', value: 'https://localhost' }],
      headers: [
        { key: 'Access-Control-Allow-Origin', value: 'https://localhost' },
        { key: 'Vary', value: 'Origin' },
      ],
    },
    {
      source: '/mediapipe/:path*',
      has: [{ type: 'header', key: 'origin', value: 'capacitor://localhost' }],
      headers: [
        { key: 'Access-Control-Allow-Origin', value: 'capacitor://localhost' },
        { key: 'Vary', value: 'Origin' },
      ],
    },
        ],
      }),
  experimental: {
    cpus: 1,
    workerThreads: false,
  },
};

module.exports = nextConfig;
