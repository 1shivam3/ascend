/**
 * Batch 2b (AND-1/2/5/8, PERF-1, SEC-4): bundled-shell plumbing.
 * API base joining, export branching (web download vs native share,
 * cancel/failure never report success), native OAuth callback
 * parsing, and middleware CORS for the native origins.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

describe('api-client URL joining', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('same-origin when NEXT_PUBLIC_API_BASE_URL is unset (web)', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', '');
    const { apiUrl, API_BASE_URL } = await import('../src/lib/api-client');
    expect(API_BASE_URL).toBe('');
    expect(apiUrl('/api/coach')).toBe('/api/coach');
    expect(apiUrl('/api/barcode?code=123')).toBe('/api/barcode?code=123');
  });

  it('absolute base for the native bundle, trailing slash normalized', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', 'https://ascendtonext.vercel.app/');
    const { apiUrl } = await import('../src/lib/api-client');
    expect(apiUrl('/api/ai/coach-chat')).toBe(
      'https://ascendtonext.vercel.app/api/ai/coach-chat',
    );
  });

  it('rejects paths without a leading slash', async () => {
    const { apiUrl } = await import('../src/lib/api-client');
    expect(() => apiUrl('api/coach')).toThrow();
  });
});

describe('exportFile branching (AND-8)', () => {
  it('web: blob download, reports web-download', async () => {
    const { exportFile } = await import('../src/lib/export-file');
    const webDownload = vi.fn();
    const res = await exportFile(
      { filename: 'a.json', data: '{"x":1}', mimeType: 'application/json' },
      {
        isNative: () => false,
        writeCacheFile: vi.fn(),
        shareFile: vi.fn(),
        webDownload,
      },
    );
    expect(res).toEqual({ ok: true, via: 'web-download' });
    expect(webDownload).toHaveBeenCalledOnce();
    expect(webDownload.mock.calls[0][0]).toBe('a.json');
  });

  it('native: writes cache file then shares, reports native-share', async () => {
    const { exportFile } = await import('../src/lib/export-file');
    const writeCacheFile = vi.fn(async () => 'file:///cache/a.json');
    const shareFile = vi.fn(async () => {});
    const res = await exportFile(
      { filename: 'a.json', data: 'hello', mimeType: 'application/json' },
      { isNative: () => true, writeCacheFile, shareFile, webDownload: vi.fn() },
    );
    expect(res).toEqual({ ok: true, via: 'native-share' });
    // base64 of "hello"
    expect(writeCacheFile).toHaveBeenCalledWith('a.json', 'aGVsbG8=');
    expect(shareFile).toHaveBeenCalledWith('file:///cache/a.json', 'a.json');
  });

  it('native: user cancelling the share sheet is NOT success', async () => {
    const { exportFile } = await import('../src/lib/export-file');
    const res = await exportFile(
      { filename: 'a.json', data: 'x', mimeType: 'application/json' },
      {
        isNative: () => true,
        writeCacheFile: vi.fn(async () => 'file:///cache/a.json'),
        shareFile: vi.fn(async () => {
          throw new Error('Share canceled');
        }),
        webDownload: vi.fn(),
      },
    );
    expect(res).toEqual({ ok: false, cancelled: true });
  });

  it('native: write failure is an error, never success', async () => {
    const { exportFile } = await import('../src/lib/export-file');
    const res = await exportFile(
      { filename: 'a.json', data: 'x', mimeType: 'application/json' },
      {
        isNative: () => true,
        writeCacheFile: vi.fn(async () => {
          throw new Error('disk full');
        }),
        shareFile: vi.fn(),
        webDownload: vi.fn(),
      },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.cancelled).toBe(false);
      expect(res.error).toContain('disk full');
    }
  });
});

describe('parseAuthCallbackUrl (AND-5)', () => {
  it('parses PKCE code, rejects implicit tokens (P3-H1), errors; ignores other URLs', async () => {
    const { parseAuthCallbackUrl, NATIVE_AUTH_REDIRECT } = await import(
      '../src/lib/native-auth'
    );
    expect(parseAuthCallbackUrl(`${NATIVE_AUTH_REDIRECT}?code=abc123`)).toEqual({
      kind: 'code',
      code: 'abc123',
    });
    expect(
      parseAuthCallbackUrl(
        `${NATIVE_AUTH_REDIRECT}#access_token=AT&refresh_token=RT&expires_in=3600`,
      ),
    // P3-H1 (Batch 15): implicit tokens are refused, never setSession'd.
    ).toEqual({ kind: 'error', error: 'implicit_tokens_rejected' });
    expect(
      parseAuthCallbackUrl(`${NATIVE_AUTH_REDIRECT}?error=access_denied`),
    ).toEqual({ kind: 'error', error: 'access_denied' });
    expect(parseAuthCallbackUrl('https://ascendtonext.vercel.app/')).toBeNull();
    expect(parseAuthCallbackUrl(`${NATIVE_AUTH_REDIRECT}`)).toEqual({
      kind: 'error',
      error: 'empty_callback',
    });
  });
});

describe('middleware CORS for native origins (AND-2)', () => {
  async function callMiddleware(url: string, init: { method: string; headers: Record<string, string> }) {
    const { NextRequest } = await import('next/server');
    const { middleware } = await import('../src/middleware');
    return middleware(new NextRequest(url, init));
  }

  it('answers preflight for https://localhost on known routes', async () => {
    const res = await callMiddleware('https://ascendtonext.vercel.app/api/coach', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://localhost',
        'access-control-request-method': 'POST',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://localhost');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('does not grant CORS to arbitrary web origins', async () => {
    const res = await callMiddleware('https://ascendtonext.vercel.app/api/coach', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
      },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('attaches ACAO to actual responses for native origins only', async () => {
    const native = await callMiddleware('https://ascendtonext.vercel.app/api/coach', {
      method: 'POST',
      headers: { origin: 'capacitor://localhost' },
    });
    expect(native.headers.get('access-control-allow-origin')).toBe(
      'capacitor://localhost',
    );
    const web = await callMiddleware('https://ascendtonext.vercel.app/api/coach', {
      method: 'POST',
      headers: { origin: 'https://ascendtonext.vercel.app' },
    });
    expect(web.headers.get('access-control-allow-origin')).toBeNull();
  });
});
