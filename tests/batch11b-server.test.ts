/**
 * Batch 11b — server/API/lib security + reliability remainder.
 * SEC-2 sink scan, SEC-3 AI budget counting (P3-H3: per request, superseding per-attempt) + cap alert,
 * SEC-5 feedback global cap / fail-closed, SEC-6 generic client
 * error messages, REL-11 backup summary + photo-persist failure flag.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  executeMultiProviderText,
  AiGlobalCapExceededError,
  resetAiCapAlertForTests,
} from '@/lib/ai-provider';
import {
  resetRateLimitStoreForTests,
  setRateLimiterSupabaseForTests,
} from '@/lib/rate-limit';
import { summarizeBackupForRestore } from '@/lib/storage';
import { useStore, getLastImportPhotosPersistFailed } from '@/lib/store';

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

describe('SEC-2: zero XSS sinks in src (CI pin)', () => {
  it('no dangerouslySetInnerHTML / eval / new Function / .innerHTML= in code', () => {
    for (const file of walk(path.join(repoRoot, 'src'))) {
      const code = fs
        .readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(code, file).not.toMatch(/dangerouslySetInnerHTML/);
      expect(code, file).not.toMatch(/\beval\s*\(/);
      expect(code, file).not.toMatch(/new Function/);
      expect(code, file).not.toMatch(/\.innerHTML\s*=/);
    }
  });

  it('package.json carries the check:sinks grep scan', () => {
    const pkg = JSON.parse(readSrc('package.json'));
    expect(pkg.scripts['check:sinks']).toContain('dangerouslySetInnerHTML');
    expect(pkg.scripts['check:sinks']).toContain('new Function');
    expect(pkg.scripts['check:sinks']).toContain('innerHTML');
  });
});

describe('SEC-3/P3-H3: daily AI cap counts requests, not provider attempts', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetRateLimitStoreForTests();
    // P2-S9: cap check is failClosed — install a counting limiter RPC
    // fake so per-attempt counting runs against the distributed
    // contract instead of the old in-memory degradation.
    const counts = new Map<string, number>();
    setRateLimiterSupabaseForTests({
      rpc: async (_fn: string, args: any) => {
        const key = String(args.p_key);
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return {
          data: [{ allowed: count <= args.p_max_requests, count, reset_ms: 3600000 }],
          error: null,
        };
      },
    });
    resetAiCapAlertForTests();
    process.env.GROQ_API_KEY = 'test-groq-key';
    process.env.OPENROUTER_API_KEY = 'test-openrouter-key';
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
    resetRateLimitStoreForTests();
  });

  it('cap counts once per request; the chain still tries every provider', async () => {
    // P3-H3 supersedes SEC-3 per-attempt counting (failure-engineered
    // requests burned 5-7 global slots each). Cap 1: the request
    // consumes the single unit, both providers are attempted, and the
    // NEXT request trips the cap before any fetch.
    process.env.AI_DAILY_GLOBAL_CAP = '1';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('provider down', { status: 500 }));

    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.not.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('two requests consume two cap units regardless of attempts', async () => {
    process.env.AI_DAILY_GLOBAL_CAP = '2';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('provider down', { status: 500 }));

    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.not.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.not.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    // Third request trips before any fetch.
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });

  it('cap exhaustion alerts via structured log, throttled to once', async () => {
    process.env.AI_DAILY_GLOBAL_CAP = '1';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('provider down', { status: 500 }),
    );
    const errorSpy = vi.spyOn(console, 'error');

    // First request consumes the cap unit; next two trip it.
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.not.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    await expect(executeMultiProviderText({ prompt: 'hi' })).rejects.toBeInstanceOf(
      AiGlobalCapExceededError,
    );
    const alerts = errorSpy.mock.calls.filter((c) =>
      String(c[0]).includes('ai-global-cap'),
    );
    expect(alerts).toHaveLength(1);
    expect(String(alerts[0][0])).toContain('AiGlobalCapExceededError');
  });
});

describe('SEC-5: feedback global cap + fail-closed limiter', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetRateLimitStoreForTests();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    delete process.env.RESEND_API_KEY;
    delete process.env.FEEDBACK_RECIPIENT_EMAIL;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
    resetRateLimitStoreForTests();
  });

  const feedbackReq = () =>
    new Request('https://example.test/api/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
      body: JSON.stringify({ category: 'general', title: 'Hi', message: 'Love the app.' }),
    });

  it('global 200/day cap rejects with 429 when exhausted', async () => {
    const seen: Array<{ key: string; max: number }> = [];
    setRateLimiterSupabaseForTests({
      rpc: async (_fn: string, args: any) => {
        seen.push({ key: args.p_key, max: args.p_max_requests });
        const allowed = !String(args.p_key).startsWith('user-feedback-global');
        return {
          data: [{ allowed, count: allowed ? 1 : 201, reset_ms: 3600000 }],
          error: null,
        };
      },
    });
    const { POST } = await import('../src/app/api/feedback/route');
    const res = await POST(feedbackReq());
    expect(res.status).toBe(429);
    // Both checks ran, global with the 200/day budget.
    expect(seen.some((s) => s.key.startsWith('user-feedback:'))).toBe(true);
    expect(seen).toContainEqual(
      expect.objectContaining({ key: 'user-feedback-global:global', max: 200 }),
    );
  });

  it('limiter outage fails closed with 503 SERVICE_UNAVAILABLE', async () => {
    setRateLimiterSupabaseForTests({
      rpc: async () => ({ data: null, error: { message: 'limiter backend down' } }),
    });
    const { POST } = await import('../src/app/api/feedback/route');
    const res = await POST(feedbackReq());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe('SERVICE_UNAVAILABLE');
  });
});

describe('SEC-6: no raw internal messages in API responses', () => {
  it('no route returns redactSecrets(...) or raw err.message as message', () => {
    for (const file of walk(path.join(repoRoot, 'src/app/api'))) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(/message:\s*redactSecrets\(/);
      expect(src, file).not.toMatch(/message:\s*safeError/);
      expect(src, file).not.toMatch(/message:\s*(err|error)\?\.message/);
    }
  });

  it('touched routes keep stable error codes with generic messages', () => {
    expect(readSrc('src/app/api/ai/scan-meal/route.ts')).toContain(
      "error: 'SCAN_FAILED'",
    );
    expect(readSrc('src/app/api/ai/coach/route.ts')).toContain("error: 'GEMINI_ERROR'");
    expect(readSrc('src/app/api/ai/parse-meal/route.ts')).toContain(
      "error: 'SERVER_ERROR'",
    );
    expect(readSrc('src/app/api/ai/parse-voice/route.ts')).toContain(
      "error: 'AI_PARSE_FAILED'",
    );
    expect(readSrc('src/app/api/notifications/dispatch/route.ts')).toContain(
      "error: 'DISPATCH_ERROR'",
    );
  });
});

describe('REL-11: backup summary + photo-persist failure surfacing', () => {
  it('summarizeBackupForRestore reads date + counts defensively', () => {
    expect(
      summarizeBackupForRestore({
        exportedAt: '2026-12-01T10:00:00.000Z',
        workouts: [{}, {}],
        meals: [{}],
        prs: [],
        progressPhotos: [{}, {}, {}],
      }),
    ).toEqual({
      exportedDate: '2026-12-01',
      workouts: 2,
      meals: 1,
      prs: 0,
      progressPhotos: 3,
    });
    expect(summarizeBackupForRestore(null)).toEqual({
      exportedDate: null,
      workouts: 0,
      meals: 0,
      prs: 0,
      progressPhotos: 0,
    });
    expect(summarizeBackupForRestore({ exportedAt: 'not-a-date', workouts: 'x' })).toEqual({
      exportedDate: null,
      workouts: 0,
      meals: 0,
      prs: 0,
      progressPhotos: 0,
    });
  });

  it('importAllData flags photo quota failure; removeProgressPhoto reports it', () => {
    const backing = new Map<string, string>();
    let failSets = false;
    const mockStorage = {
      get length() {
        return backing.size;
      },
      clear: () => backing.clear(),
      getItem: (k: string) => backing.get(k) ?? null,
      key: (i: number) => Array.from(backing.keys())[i] ?? null,
      removeItem: (k: string) => backing.delete(k),
      setItem: (k: string, v: string) => {
        if (failSets) throw new Error('Storage quota exceeded');
        backing.set(k, String(v));
      },
    };
    Object.defineProperty(global, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true,
    });
    // importAllData archives first when history exists — that write
    // is allowed to fail soft; the photo write is what we pin.
    failSets = true;
    const ok = useStore.getState().importAllData({
      version: '2.0.0',
      workouts: [],
      progressPhotos: [
        { id: 'p1', dataUrl: 'data:image/jpeg;base64,x', date: '2026-12-01' },
      ],
    } as any);
    expect(ok).toBe(true);
    expect(getLastImportPhotosPersistFailed()).toBe(true);

    // Removal under quota reports false instead of claiming success.
    expect(useStore.getState().removeProgressPhoto('p1')).toBe(false);
    failSets = false;
    expect(useStore.getState().removeProgressPhoto('p1')).toBe(true);
  });

  it('single backup cap constant on every import path', () => {
    for (const rel of [
      'src/components/DataVaultModal.tsx',
      'src/components/SettingsView.tsx',
      'src/components/Onboarding.tsx',
      'src/lib/storage.ts',
    ]) {
      expect(readSrc(rel), rel).toContain('MAX_BACKUP_IMPORT_BYTES');
    }
    // No competing literal caps in the restore surfaces.
    for (const rel of [
      'src/components/DataVaultModal.tsx',
      'src/components/SettingsView.tsx',
      'src/components/Onboarding.tsx',
    ]) {
      expect(readSrc(rel), rel).not.toMatch(/file\.size > \d/);
    }
  });
});
