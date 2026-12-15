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
 *    Bounded at 500 entries, oldest evicted first. Responses also
 *    carry public Cache-Control so a CDN/browser may reuse them —
 *    payloads contain no user data.
 * 2. A daily per-IP cap on UPSTREAM lookups (500/day): local
 *    catalog and cache hits don't count against it, so the cap
 *    bounds exactly the resource being protected (OFF fetches)
 *    without punishing repeat scans. 500 distinct products/day/IP
 *    is far above legitimate scanning.
 */
const BARCODE_CACHE_MAX_ENTRIES = 500;
export const BARCODE_FOUND_TTL_MS = 6 * 60 * 60 * 1000;
export const BARCODE_NOT_FOUND_TTL_MS = 60 * 60 * 1000;
export const BARCODE_DAILY_UPSTREAM_CAP = 500;

interface BarcodeCacheEntry {
  payload: Record<string, unknown>;
  expiresAt: number;
}
const barcodeCache = new Map<string, BarcodeCacheEntry>();

/** Exported for tests: cache state must not leak between cases. */
export function resetBarcodeCacheForTests(): void {
  barcodeCache.clear();
}

export function barcodeCacheGet(code: string): Record<string, unknown> | null {
  const entry = barcodeCache.get(code);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    barcodeCache.delete(code);
    return null;
  }
  // Refresh LRU position.
  barcodeCache.delete(code);
  barcodeCache.set(code, entry);
  return entry.payload;
}

export function barcodeCacheSet(
  code: string,
  payload: Record<string, unknown>,
  ttlMs: number,
): void {
  if (ttlMs <= 0) return;
  if (!barcodeCache.has(code) && barcodeCache.size >= BARCODE_CACHE_MAX_ENTRIES) {
    const oldest = barcodeCache.keys().next().value;
    if (oldest !== undefined) barcodeCache.delete(oldest);
  }
  barcodeCache.set(code, { payload, expiresAt: Date.now() + ttlMs });
}

