/**
 * Batch 8 — reliability & service worker (REL-1/2/5/6/7/8, PERF-5).
 * Pins: route-served SW rendering + cache naming, shell-asset
 * discovery, consent-gated error reporting (client + server),
 * secret scrubbing, AI stage budgets + 429 skip, chunk-load-error
 * predicate, apiFetch consent header + timeout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  renderServiceWorker,
  extractShellAssets,
  swCacheName,
  SW_STATIC_CACHE,
} from '@/lib/sw-template';
import { reportClientError } from '@/lib/error-report';
import {
  parseSentryDsn,
  hasDiagnosticsConsent,
  reportServerError,
  reportServerWarning,
} from '@/lib/server-error-report';
import { scrubErrorMessage, redactSecrets } from '@/lib/redact';
import {
  aiStageEndMs,
  isProviderQuotaOrServerError,
  AI_STAGE_BUDGET_FRACTIONS,
} from '@/lib/ai-provider';
import { isChunkLoadError } from '@/components/ServiceWorkerRegister';

describe('REL-1: route-served service worker', () => {
  it('stamps the build SHA cache name and leaves no placeholder', () => {
    const sw = renderServiceWorker('abcdef1234567890');
    expect(sw).toContain("const CACHE_NAME = 'ascend-abcdef1-cache'");
    expect(sw).not.toContain('__ASCEND_CACHE_NAME__');
    expect(sw).not.toContain('__APP_SHELL_ASSETS__');
    expect(sw).toContain(`const STATIC_CACHE = '${SW_STATIC_CACHE}'`);
  });

  it('falls back to the dev cache name without a SHA', () => {
    expect(swCacheName(undefined)).toBe('ascend-dev-cache');
    expect(swCacheName('')).toBe('ascend-dev-cache');
    expect(renderServiceWorker(null)).toContain('ascend-dev-cache');
  });

  it('different SHAs produce different bytes (update detection)', () => {
    expect(renderServiceWorker('aaaaaaa111')).not.toBe(
      renderServiceWorker('bbbbbbb222'),
    );
  });

  it('rendered worker is syntactically valid JS', () => {
    expect(() => new Function(renderServiceWorker('abcdef1'))).not.toThrow();
  });

  it('extractShellAssets parses shell chunk URLs, deduped + sorted', () => {
    const html = [
      '<script src="/_next/static/chunks/main-abc.js"></script>',
      '<link href="/_next/static/css/app-def.css">',
      '<script src="/_next/static/chunks/main-abc.js"></script>',
      '<img src="/icon-192.png">',
    ].join('');
    expect(extractShellAssets(html)).toEqual([
      '/_next/static/chunks/main-abc.js',
      '/_next/static/css/app-def.css',
    ]);
    expect(extractShellAssets('<html></html>')).toEqual([]);
  });
});

describe('REL-5: client error reporting is consent-gated + scrubbed', () => {
  const capture = vi.fn();

  beforeEach(() => {
    capture.mockClear();
    vi.stubGlobal('window', {
      Sentry: { captureException: capture },
      localStorage: {
        getItem: (k: string) =>
          k === 'ascend_telemetry_consent' ? consentValue : null,
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  let consentValue: string | null = null;

  it('sends nothing without consent', () => {
    consentValue = null;
    expect(reportClientError(new Error('boom'), 'boundary')).toBe(false);
    consentValue = 'declined';
    expect(reportClientError(new Error('boom'), 'boundary')).toBe(false);
    expect(capture).not.toHaveBeenCalled();
  });

  it('captures scrubbed error with context tag when consented', () => {
    consentValue = 'accepted';
    const err = new Error('failed with key gsk_abc123secret and Bearer xyz.token-1');
    expect(reportClientError(err, 'boundary', 'digest1')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    const [sent, hint] = capture.mock.calls[0];
    expect(sent.message).not.toContain('gsk_abc123secret');
    expect(sent.message).toContain('[REDACTED_API_KEY]');
    expect(hint.tags.ascend_context).toBe('boundary');
    expect(hint.extra.digest).toBe('digest1');
  });
});

describe('REL-5: server error reporting', () => {
  it('parseSentryDsn builds the envelope endpoint, rejects garbage', () => {
    const parsed = parseSentryDsn('https://abc123@o42.ingest.us.sentry.io/12345');
    expect(parsed).toEqual({
      ingestUrl: 'https://o42.ingest.us.sentry.io/api/12345/envelope/',
      publicKey: 'abc123',
      projectId: '12345',
    });
    expect(parseSentryDsn(undefined)).toBeNull();
    expect(parseSentryDsn('not a url')).toBeNull();
    expect(parseSentryDsn('https://o42.ingest.sentry.io/12345')).toBeNull();
  });

  it('consent header gates Sentry; structured log always happens', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const noConsent = new Request('https://x.test/api/ai/coach', { method: 'POST' });
    expect(hasDiagnosticsConsent(noConsent)).toBe(false);
    expect(reportServerError(noConsent, '/api/ai/coach', new Error('gsk_secret1'))).toBe(false);
    // Structured log line is scrubbed JSON.
    const line = String(errSpy.mock.calls[0][0]);
    expect(JSON.parse(line).route).toBe('/api/ai/coach');
    expect(line).not.toContain('gsk_secret1');
    // Cron (null req): log only, never sends.
    expect(reportServerError(null, '/api/notifications/dispatch', new Error('x'))).toBe(false);
    errSpy.mockRestore();
  });

  it('reportServerWarning emits scrubbed structured warn JSON, log-only', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const req = new Request('https://x.test/api/barcode', {
      headers: { 'x-vercel-id': 'iad1::abc' },
    });
    reportServerWarning(req, '/api/barcode', 'upstream failed: gsk_secret2');
    const parsed = JSON.parse(String(warnSpy.mock.calls[0][0]));
    expect(parsed.level).toBe('warn');
    expect(parsed.route).toBe('/api/barcode');
    expect(parsed.requestId).toBe('iad1::abc');
    expect(parsed.message).not.toContain('gsk_secret2');
    // Cron/internal (null req): still logs, no request id.
    reportServerWarning(null, 'lib/deletion-token', 'ledger write failed');
    const parsed2 = JSON.parse(String(warnSpy.mock.calls[1][0]));
    expect(parsed2.route).toBe('lib/deletion-token');
    expect(parsed2.requestId).toBeUndefined();
    warnSpy.mockRestore();
  });

  it('scrubErrorMessage caps length and redacts', () => {
    const msg = scrubErrorMessage(new Error('token=abc123 ' + 'x'.repeat(500)));
    expect(msg.length).toBeLessThanOrEqual(300);
    expect(msg).not.toContain('abc123');
    expect(redactSecrets('')).toBe('');
  });
});

describe('REL-7: AI stage budgets + quota skip', () => {
  it('stage ends are cumulative fractions of the deadline', () => {
    const start = 1_000_000;
    expect(aiStageEndMs(0, start, 15000)).toBe(start + 6750);
    expect(aiStageEndMs(1, start, 15000)).toBe(start + 12000);
    expect(aiStageEndMs(2, start, 15000)).toBe(start + 15000);
    expect(AI_STAGE_BUDGET_FRACTIONS[0]).toBeLessThan(AI_STAGE_BUDGET_FRACTIONS[1]);
  });

  it('429/5xx provider errors are quota/outage class; others are not', () => {
    expect(isProviderQuotaOrServerError('Groq [m]: Groq m error (429): rate limited')).toBe(true);
    expect(isProviderQuotaOrServerError('OpenRouter error (503): unavailable')).toBe(true);
    expect(isProviderQuotaOrServerError('Gemini error (400): bad request')).toBe(false);
    expect(isProviderQuotaOrServerError('network timeout')).toBe(false);
  });
});

describe('REL-8: chunk-load error predicate', () => {
  it('matches chunk failures, not ordinary errors', () => {
    expect(isChunkLoadError(new Error('Loading chunk 42 failed.'))).toBe(true);
    const e = new Error('x');
    e.name = 'ChunkLoadError';
    expect(isChunkLoadError(e)).toBe(true);
    expect(isChunkLoadError('Failed to fetch dynamically imported module')).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
