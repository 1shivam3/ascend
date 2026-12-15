import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { clientIpFromHeaders } from './lib/client-ip';

/**
 * Central API floor (gauntlet SEC-20).
 *
 * This file stays on the middleware convention (src/middleware.ts,
 * Edge runtime) under Next 16. The proxy.ts rename was tried in the
 * Next 16 upgrade and REVERTED the same day (2026-10-29): with the
 * Node-runtime proxy, every POST API route hung on the Vercel
 * preview (GETs and proxy-generated 404s answered normally; the
 * identical build served POSTs fine locally and the Next 14
 * production was unaffected). Next 16 deprecates middleware.ts but
 * still supports it; revisit the rename once the platform-level
 * POST deadlock is resolved upstream. Behavior below is unchanged.
 *
 * /api/* used to rely on every route opting into rate limiting
 * individually. This proxy adds the floor for ALL API traffic:
 * unknown API paths are denied outright (the route set below is the
 * inventory from src/app/api), and every known route gets a default
 * per-IP ceiling on top of its own stricter limits. The limiter is
 * an in-memory anchored fixed window (same semantics as
 * lib/rate-limit.ts) implemented inline: the proxy must not import
 * the Node-oriented limiter module.
 * Per-instance, like the in-memory fallback everywhere else.
 *
 * SEC-16 NOTE: a nonce-CSP branch for pages was built here and
 * live-tested on 2026-10-29, then REMOVED: the app's pages are
 * statically generated, so their prerendered inline scripts never
 * receive the per-request nonce (verified: nonce present in the CSP
 * header, on 0 of 8 inline scripts in the served home page) and a
 * nonce policy would have broken hydration. The CSP therefore stays
 * in next.config.js; see the SEC-16 comment there for the decision
 * this waits on (force dynamic rendering app-wide, or keep
 * 'unsafe-inline' with the compensating controls).
 */

const KNOWN_API_ROUTES = new Set([
  '/api/ai/coach',
  '/api/ai/coach-chat',
  '/api/ai/parse-meal',
  '/api/ai/parse-voice',
  '/api/ai/scan-meal',
  '/api/auth/delete-account',
  '/api/barcode',
  '/api/coach',
  '/api/csp-report',
  '/api/feedback',
  '/api/notifications/dispatch',
  '/api/notifications/preferences',
  '/api/notifications/subscribe',
]);

const API_WINDOW_MS = 60 * 1000;
const API_MAX_PER_WINDOW = 300;

/**
 * CORS for the bundled native shell (Batch 2b, AND-2). The Android
 * app origin is https://localhost (androidScheme 'https'); iOS would
 * be capacitor://localhost. API calls from the bundle are
 * cross-origin to ascendtonext.vercel.app and JSON POSTs trigger
 * preflight. Allowlist ONLY those two native origins, echo the
 * origin (never '*'), and send no Allow-Credentials: the API is
 * authenticated with Authorization headers / delete tokens, never
 * cookies, so credentialed CORS is neither needed nor offered.
 */
const NATIVE_CORS_ORIGINS = new Set(['https://localhost', 'capacitor://localhost']);

function corsHeaders(req: NextRequest): Record<string, string> | null {
  const origin = req.headers.get('origin');
  if (!origin || !NATIVE_CORS_ORIGINS.has(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const apiHits = new Map<string, { windowStart: number; count: number }>();

/**
 * P2-S10: hard cap on floor buckets. The old code only pruned expired
 * entries once size passed 5000, so 5000+ live-window IPs (trivially
 * minted behind a proxy) grew the map without bound. Now: at the cap,
 * expired windows go first, then least-recently-used buckets (Map
 * order; hits refresh position). Evicting a live bucket resets that
 * one ceiling — accepted cost of a bounded map.
 */
const API_HITS_MAX_ENTRIES = 5000;

function apiRateLimited(ip: string, now: number): boolean {
  const rec = apiHits.get(ip);
  if (!rec || now >= rec.windowStart + API_WINDOW_MS) {
    if (!rec && apiHits.size >= API_HITS_MAX_ENTRIES) {
      for (const [key, value] of apiHits) {
        if (now >= value.windowStart + API_WINDOW_MS) apiHits.delete(key);
      }
      while (apiHits.size >= API_HITS_MAX_ENTRIES) {
        const oldest = apiHits.keys().next().value;
        if (oldest === undefined) break;
        apiHits.delete(oldest);
      }
    }
    // delete+set: an expired record re-inserts at the LRU tail.
    apiHits.delete(ip);
    apiHits.set(ip, { windowStart: now, count: 1 });
    return false;
  }
  apiHits.delete(ip);
  apiHits.set(ip, rec);
  rec.count += 1;
  return rec.count > API_MAX_PER_WINDOW;
}

function clientIp(req: NextRequest): string {
  // P2-S5: strict IP parse + canonicalization, shared with the main
  // limiter (lib/client-ip.ts, Edge-safe). x-vercel-forwarded-for is
  // preferred, then the first x-forwarded-for entry. Audit-3 SEC2-5:
  // NO x-real-ip fallback — Vercel's edge does not set it, so any
  // client could rotate buckets at will. No trustworthy header → one
  // shared 'unknown' bucket.
  return clientIpFromHeaders(req.headers, 'unknown');
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const normalized =
    pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const cors = corsHeaders(req);
  // CORS preflight from the native shell: answer here (the route
  // handlers export no OPTIONS). Only for known routes and only for
  // allowlisted native origins; anything else falls through to the
  // normal floor below.
  if (req.method === 'OPTIONS' && cors && KNOWN_API_ROUTES.has(normalized)) {
    return new NextResponse(null, { status: 204, headers: cors });
  }
  // Re-audit SEC-R3: the per-IP ceiling runs BEFORE the allowlist 404,
  // so probing unknown routes is throttled by the floor too — an
  // enumerator now burns the same 300/min budget as legitimate
  // traffic. Both response shapes are unchanged (429 RATE_LIMITED with
  // Retry-After once over the ceiling; 404 NOT_FOUND otherwise).
  if (apiRateLimited(clientIp(req), Date.now())) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' },
      { status: 429, headers: { 'Retry-After': '60', ...(cors ?? {}) } },
    );
  }
  if (!KNOWN_API_ROUTES.has(normalized)) {
    return NextResponse.json(
      { error: 'NOT_FOUND', message: 'Unknown API route.' },
      { status: 404, headers: cors ?? undefined },
    );
  }
  const res = NextResponse.next();
  if (cors) {
    for (const [key, value] of Object.entries(cors)) res.headers.set(key, value);
  }
  return res;
}

export const config = {
  matcher: ['/api/:path*'],
};
