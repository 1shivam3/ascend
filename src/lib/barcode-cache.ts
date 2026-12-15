/**
 * P3-H5 (Batch 16c): this route is an unauthenticated proxy to
 * Open Food Facts. Previously every lookup — including repeats of
 * the same product — cost up to 2 upstream fetches, bounded only
 * by 60/min/IP, so one IP could drive ~86k upstream requests/day
 * through ASCEND's egress identity.
 *
 * Two bounds now:
 * 1. In-process response cache (per serverless instance — honest
 *    scope: instances don't share it, but repeat scans of popular
 *    products on a warm instance cost zero upstream fetches).
 *    Found products cache 6h (OFF data changes slowly; a stale
 *    macro for a few hours is the accepted trade), genuine
 *    not-founds 1h (a product added to OFF appears within the
 *    hour). Degraded/upstream-failure responses are NEVER cached.
 *    Responses also carry public Cache-Control so a CDN/browser
 *    may reuse them — payloads contain no user data.
 *    Batch 17 (cache-thrash LOW): found and not-found entries
 *    live in SEPARATE bounded maps (500 / 200). Previously one
 *    500-entry LRU meant a flood of junk not-found codes evicted
 *    every popular found product, forcing upstream refetches
 *    (and burning the shared-NAT daily cap) for real scans.
 *    Cache keys are canonicalized: a 13-digit code with a
 *    leading zero is the EAN-13 spelling of the 12-digit UPC-A
 *    — same GTIN, one cache entry, one upstream lookup.
 * 2. A daily per-IP cap on UPSTREAM lookups (500/day): local
 *    catalog and cache hits don't count against it, so the cap
 *    bounds exactly the resource being protected (OFF fetches)
 *    without punishing repeat scans. 500 distinct products/day/IP
 *    is far above legitimate scanning. Honest residual: the cap
 *    is per-IP on an unauthenticated route, so a shared NAT
 *    (gym wifi) shares it — cache hits not counting is the
 *    mitigation; per-user caps would need auth on this route.
 */
const BARCODE_FOUND_CACHE_MAX_ENTRIES = 500;
const BARCODE_NOT_FOUND_CACHE_MAX_ENTRIES = 200;
export const BARCODE_FOUND_TTL_MS = 6 * 60 * 60 * 1000;
export const BARCODE_NOT_FOUND_TTL_MS = 60 * 60 * 1000;
export const BARCODE_DAILY_UPSTREAM_CAP = 500;

interface BarcodeCacheEntry {
  payload: Record<string, unknown>;
  expiresAt: number;
}
const foundCache = new Map<string, BarcodeCacheEntry>();
const notFoundCache = new Map<string, BarcodeCacheEntry>();

/** Canonical cache key: EAN-13 leading-zero spelling -> UPC-A. */
export function canonicalBarcodeKey(code: string): string {
  return code.length === 13 && code.startsWith('0') ? code.slice(1) : code;
}

/** Exported for tests: cache state must not leak between cases. */
export function resetBarcodeCacheForTests(): void {
  foundCache.clear();
  notFoundCache.clear();
}

function cacheGetFrom(
  cache: Map<string, BarcodeCacheEntry>,
  key: string,
): Record<string, unknown> | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU position.
  cache.delete(key);
  cache.set(key, entry);
  return entry.payload;
}

export function barcodeCacheGet(code: string): Record<string, unknown> | null {
  const key = canonicalBarcodeKey(code);
  return cacheGetFrom(foundCache, key) ?? cacheGetFrom(notFoundCache, key);
}

export function barcodeCacheSet(
  code: string,
  payload: Record<string, unknown>,
  ttlMs: number,
): void {
  if (ttlMs <= 0) return;
  const key = canonicalBarcodeKey(code);
  const isFound = payload.found === true;
  const cache = isFound ? foundCache : notFoundCache;
  const max = isFound
    ? BARCODE_FOUND_CACHE_MAX_ENTRIES
    : BARCODE_NOT_FOUND_CACHE_MAX_ENTRIES;
  if (!cache.has(key) && cache.size >= max) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { payload, expiresAt: Date.now() + ttlMs });
}
