/**
 * Batch 16c — Phase-3 LOWs P3-H4 (scan-meal body cap / magic bytes)
 * and P3-H5 (barcode proxy cache + daily/IP cap).
 *
 * Real route handlers; only the rate limiter, AI quota, and vision
 * provider are mocked (recording calls). No network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  quotaClaims: 0,
  visionCalls: 0,
  rateLimitCalls: [] as Array<{ keyPrefix?: string; maxRequests: number; windowMs: number }>,
  denyPrefixes: new Set<string>(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async (_req: unknown, opts: any) => {
    state.rateLimitCalls.push(opts);
    return { success: !state.denyPrefixes.has(opts.keyPrefix), resetMs: 60_000 };
  }),
  checkRateLimitForKey: vi.fn(async () => ({ success: true, resetMs: 0 })),
  getClientIp: () => '127.0.0.1',
  RateLimitUnavailableError: class RateLimitUnavailableError extends Error {},
}));

vi.mock('@/lib/ai-quota', () => ({
  resolveAiActor: vi.fn(async () => ({ kind: 'guest', guestKey: 'test' })),
  claimAiDailyQuota: vi.fn(async (actor: any) => {
    state.quotaClaims += 1;
    return { allowed: true, actor, limit: 10, remaining: 9, resetMs: 0 };
  }),
  aiQuotaExceededResponse: vi.fn(
    () => new Response(JSON.stringify({ error: 'AI_QUOTA_EXCEEDED' }), { status: 429 }),
  ),
  AiActorAuthError: class AiActorAuthError extends Error {},
}));

vi.mock('@/lib/ai-provider', () => ({
  executeMultiProviderVision: vi.fn(async () => {
    state.visionCalls += 1;
    return {
      provider: 'test',
      data: { mealName: 'Dal', items: [], coachingNote: 'ok' },
    };
  }),
}));

import { POST as scanMealPost } from '../src/app/api/ai/scan-meal/route';
import { GET as barcodeGet } from '../src/app/api/barcode/route';
import { imageMagicMatchesMime } from '../src/lib/scan-meal-image';
import { resetBarcodeCacheForTests, BARCODE_DAILY_UPSTREAM_CAP } from '../src/lib/barcode-cache';

// Batch 17: fixture carries a real APP0 + SOF0 header (640x480) —
// the dimension cap rejects magic-only polyglot headers, and a
// legit JPEG always has a frame header.
const JPEG = Buffer.from([
  0xff, 0xd8,
  0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0),
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80,
  ...Buffer.from('jpeg-body'),
]);

function scanJson(body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://t/api/ai/scan-meal', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.quotaClaims = 0;
  state.visionCalls = 0;
  state.rateLimitCalls = [];
  state.denyPrefixes = new Set();
  resetBarcodeCacheForTests();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('P3-H4 scan-meal caps + magic bytes', () => {
  it('magic matcher accepts each allowlisted family, rejects mismatches', () => {
    expect(imageMagicMatchesMime(JPEG, 'image/jpeg')).toBe(true);
    expect(imageMagicMatchesMime(JPEG, 'image/jpg')).toBe(true);
    expect(
      imageMagicMatchesMime(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
        'image/png',
      ),
    ).toBe(true);
    expect(imageMagicMatchesMime(Buffer.from('RIFFxxxxWEBP'), 'image/webp')).toBe(true);
    expect(
      imageMagicMatchesMime(
        Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic')]),
        'image/heic',
      ),
    ).toBe(true);
    expect(imageMagicMatchesMime(Buffer.from('not an image'), 'image/jpeg')).toBe(false);
    expect(imageMagicMatchesMime(JPEG, 'image/png')).toBe(false);
    expect(imageMagicMatchesMime(Buffer.from('RIFFxxxxWAVE'), 'image/webp')).toBe(false);
    expect(
      imageMagicMatchesMime(
        Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42')]),
        'image/heic',
      ),
    ).toBe(false);
    expect(imageMagicMatchesMime(JPEG, 'image/gif')).toBe(false);
  });

  it('JSON: non-image bytes declared jpeg -> 415, no quota claim, no provider call', async () => {
    const res = await scanMealPost(
      scanJson({
        imageBase64: Buffer.from('definitely not a jpeg').toString('base64'),
        mimeType: 'image/jpeg',
      }),
    );
    expect(res.status).toBe(415);
    expect((await res.json()).error).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(state.quotaClaims).toBe(0);
    expect(state.visionCalls).toBe(0);
  });

  it('JSON: real JPEG header passes to provider (legit photo unbroken)', async () => {
    const res = await scanMealPost(
      scanJson({ imageBase64: JPEG.toString('base64'), mimeType: 'image/jpeg' }),
    );
    expect(res.status).toBe(200);
    expect(state.quotaClaims).toBe(1);
    expect(state.visionCalls).toBe(1);
  });

  it('JSON: declared content-length over ~2.7MB cap -> 413 before read/claim', async () => {
    const res = await scanMealPost(
      scanJson(
        { imageBase64: JPEG.toString('base64'), mimeType: 'image/jpeg' },
        { 'content-length': String(4 * 1024 * 1024) },
      ),
    );
    expect(res.status).toBe(413);
    expect(state.quotaClaims).toBe(0);
    expect(state.visionCalls).toBe(0);
  });

  it('JSON: base64 over 2MB decoded -> 413', async () => {
    const big = Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)]);
    const res = await scanMealPost(
      scanJson({ imageBase64: big.toString('base64'), mimeType: 'image/jpeg' }),
    );
    expect(res.status).toBe(413);
    expect(state.visionCalls).toBe(0);
  });

  it('multipart: >2MB image -> 413; non-image -> 415; legit JPEG -> 200', async () => {
    const bigFd = new FormData();
    bigFd.append(
      'image',
      new Blob([Buffer.concat([JPEG, Buffer.alloc(2 * 1024 * 1024)])], { type: 'image/jpeg' }),
      'meal.jpg',
    );
    const bigRes = await scanMealPost(
      new Request('http://t/api/ai/scan-meal', { method: 'POST', body: bigFd }),
    );
    expect(bigRes.status).toBe(413);

    const fakeFd = new FormData();
    fakeFd.append('image', new Blob(['hello world'], { type: 'image/jpeg' }), 'meal.jpg');
    const fakeRes = await scanMealPost(
      new Request('http://t/api/ai/scan-meal', { method: 'POST', body: fakeFd }),
    );
    expect(fakeRes.status).toBe(415);
    expect(state.quotaClaims).toBe(0);

    const okFd = new FormData();
    okFd.append('image', new Blob([JPEG], { type: 'image/jpeg' }), 'meal.jpg');
    const okRes = await scanMealPost(
      new Request('http://t/api/ai/scan-meal', { method: 'POST', body: okFd }),
    );
    expect(okRes.status).toBe(200);
    expect(state.visionCalls).toBe(1);
  });
});

describe('P3-H5 barcode cache + daily cap', () => {
  const code = '1234567890123';
  const offProduct = {
    status: 1,
    product: {
      product_name: 'Test Whey',
      nutriments: { 'energy-kcal_100g': 400, proteins_100g: 80 },
    },
  };

  it('second lookup of same code is served from cache (one upstream fetch)', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => offProduct }));
    vi.stubGlobal('fetch', fetchMock);
    const r1 = await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect(r1.status).toBe(200);
    expect((await r1.json()).name).toBe('Test Whey');
    expect(r1.headers.get('cache-control')).toContain('public');
    const r2 = await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect((await r2.json()).name).toBe('Test Whey');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Daily cap counted once (upstream miss only), not on cache hit.
    const daily = state.rateLimitCalls.filter((c) => c.keyPrefix === 'barcode-daily');
    expect(daily).toHaveLength(1);
    expect(daily[0].maxRequests).toBe(BARCODE_DAILY_UPSTREAM_CAP);
    expect(daily[0].windowMs).toBe(24 * 60 * 60 * 1000);
  });

  it('daily cap exhausted -> 429 before any upstream fetch; cache still serves', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => offProduct }));
    vi.stubGlobal('fetch', fetchMock);
    await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    state.denyPrefixes = new Set(['barcode-daily']);
    // Cached code: no upstream needed, still 200.
    const cached = await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect(cached.status).toBe(200);
    // Uncached code: daily cap blocks before OFF.
    const blocked = await barcodeGet(new Request('http://t/api/barcode?code=9999999999999'));
    expect(blocked.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('genuine not-found is cached; degraded upstream failure is not', async () => {
    const notFound = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ status: 0 }) }));
    vi.stubGlobal('fetch', notFound);
    const r1 = await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect((await r1.json()).found).toBe(false);
    const callsAfterFirst = notFound.mock.calls.length; // v2 + v0
    await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect(notFound.mock.calls.length).toBe(callsAfterFirst);

    resetBarcodeCacheForTests();
    const failing = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    vi.stubGlobal('fetch', failing);
    const d1 = await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    const d1Body = await d1.json();
    expect(d1Body.degraded).toBe(true);
    expect(d1.headers.get('cache-control')).toBe('no-store');
    const failCalls = failing.mock.calls.length;
    await barcodeGet(new Request(`http://t/api/barcode?code=${code}`));
    expect(failing.mock.calls.length).toBeGreaterThan(failCalls);
  });
});
