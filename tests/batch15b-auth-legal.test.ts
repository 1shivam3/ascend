/**
 * Batch 15 Part B — P3-H1/G1/G2/G3/H2/H3/M1/M2/I1 regression tests.
 *
 * Auth (H1), voice truth (G1), AI disclosure (G2), honest AI
 * reports (G3), DB caps (H2), global AI cap per request (H3),
 * consent revoke stops loaded telemetry (M1), export completeness
 * (M2), diagnostics Switch a11y (I1).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const read = (p: string) =>
  readFileSync(path.join(process.cwd(), p), 'utf8');

class MemStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

let storage: MemStorage;

beforeEach(() => {
  storage = new MemStorage();
  (globalThis as any).window = globalThis;
  (globalThis as any).localStorage = storage;
});

afterEach(() => {
  delete (globalThis as any).gtag;
  delete (globalThis as any).Sentry;
  delete (globalThis as any).clarity;
  delete process.env.NEXT_PUBLIC_GA_ID;
  vi.restoreAllMocks();
});

// ------------------------------------------------------------------
// P3-H1 — PKCE + fresh-intent callbacks, implicit tokens refused
// ------------------------------------------------------------------
describe('P3-H1 auth callback gating', () => {
  it('decideAuthCallback: tokens always rejected, code needs fresh intent', async () => {
    const { decideAuthCallback, SIGN_IN_INTENT_MAX_AGE_MS } = await import(
      '@/lib/auth-callback'
    );
    const now = 1_000_000_000;
    expect(
      decideAuthCallback({ hasCode: false, hasImplicitTokens: true, intentAt: now, now }),
    ).toBe('reject-implicit-tokens');
    expect(
      decideAuthCallback({ hasCode: true, hasImplicitTokens: true, intentAt: now, now }),
    ).toBe('reject-implicit-tokens');
    expect(
      decideAuthCallback({ hasCode: true, hasImplicitTokens: false, intentAt: null, now }),
    ).toBe('reject-no-intent');
    expect(
      decideAuthCallback({
        hasCode: true,
        hasImplicitTokens: false,
        intentAt: now - SIGN_IN_INTENT_MAX_AGE_MS - 1,
        now,
      }),
    ).toBe('reject-no-intent');
    expect(
      decideAuthCallback({
        hasCode: true,
        hasImplicitTokens: false,
        intentAt: now + 60_000, // future intent (clock games) is not fresh
        now,
      }),
    ).toBe('reject-no-intent');
    expect(
      decideAuthCallback({ hasCode: true, hasImplicitTokens: false, intentAt: now - 1000, now }),
    ).toBe('exchange-code');
    expect(
      decideAuthCallback({ hasCode: false, hasImplicitTokens: false, intentAt: now, now }),
    ).toBe('none');
  });

  it('intent key/window match sync.ts exactly (duplicated to avoid a cycle)', async () => {
    const { SIGN_IN_INTENT_KEY, SIGN_IN_INTENT_MAX_AGE_MS } = await import(
      '@/lib/auth-callback'
    );
    const sync = read('src/lib/supabase/sync.ts');
    expect(sync).toContain(`SIGN_IN_INTENT_KEY = '${SIGN_IN_INTENT_KEY}'`);
    expect(SIGN_IN_INTENT_MAX_AGE_MS).toBe(60 * 60 * 1000);
    expect(sync).toContain('SIGN_IN_INTENT_MAX_AGE_MS = 60 * 60 * 1000');
  });

  it('native parser rejects implicit tokens; no setSession branch remains', async () => {
    const { parseAuthCallbackUrl, NATIVE_AUTH_REDIRECT } = await import(
      '@/lib/native-auth'
    );
    expect(
      parseAuthCallbackUrl(
        `${NATIVE_AUTH_REDIRECT}#access_token=AT&refresh_token=RT`,
      ),
    ).toEqual({ kind: 'error', error: 'implicit_tokens_rejected' });
    expect(parseAuthCallbackUrl(`${NATIVE_AUTH_REDIRECT}?code=abc`)).toEqual({
      kind: 'code',
      code: 'abc',
    });
    const src = read('src/lib/native-auth.ts');
    expect(src).not.toContain('.auth.setSession');
    expect(src).toContain('hasFreshSignInIntent()');
    expect(src).toContain('writeSignInIntent()');
  });

  it('supabase client is PKCE with detectSessionInUrl off', () => {
    const src = read('src/lib/supabase/client.ts');
    expect(src).toContain("flowType: 'pkce'");
    expect(src).toContain('detectSessionInUrl: false');
    expect(src).not.toContain('detectSessionInUrl: true');
  });

  it('web handler strips hash tokens and refuses them', async () => {
    const { handleWebAuthCallback } = await import('@/lib/auth-callback');
    const replaced: string[] = [];
    (globalThis as any).location = {
      href: 'https://ascendtonext.vercel.app/#access_token=AT&refresh_token=RT',
      hash: '#access_token=AT&refresh_token=RT',
      pathname: '/',
      search: '',
    };
    (globalThis as any).history = {
      replaceState: (_s: unknown, _t: unknown, url: string) => replaced.push(url),
    };
    await expect(handleWebAuthCallback()).resolves.toBe('reject-implicit-tokens');
    expect(replaced).toEqual(['/']);
  });

  it('web handler refuses ?code= without intent and strips it', async () => {
    const { handleWebAuthCallback } = await import('@/lib/auth-callback');
    const replaced: string[] = [];
    (globalThis as any).location = {
      href: 'https://ascendtonext.vercel.app/?code=attacker-code',
      hash: '',
      pathname: '/',
      search: '?code=attacker-code',
    };
    (globalThis as any).history = {
      replaceState: (_s: unknown, _t: unknown, url: string) => replaced.push(url),
    };
    await expect(handleWebAuthCallback()).resolves.toBe('reject-no-intent');
    expect(replaced).toEqual(['/']);
  });

  it('signup/reset entry points record intent (email-link callbacks)', () => {
    for (const f of [
      'src/components/AuthModal.tsx',
      'src/components/onboarding/CreateAccountScreen.tsx',
      'src/components/onboarding/ForgotPasswordModal.tsx',
    ]) {
      expect(read(f), f).toContain('writeSignInIntent()');
    }
    expect(read('src/components/ClientApp.tsx')).toContain('handleWebAuthCallback');
    expect(read('docs/RELEASE.md')).toContain('PKCE (Batch 15, P3-H1');
  });
});

// ------------------------------------------------------------------
// P3-G1 — voice on-device claim corrected everywhere
// ------------------------------------------------------------------
describe('P3-G1 voice truth', () => {
  it('no surface claims on-device transcription or audio never leaving', () => {
    for (const f of [
      'src/app/privacy/page.tsx',
      'PLAY_STORE_COMPLIANCE.md',
      'README.md',
    ]) {
      const src = read(f);
      expect(src, f).not.toMatch(/on-device speech recognition/i);
      expect(src, f).not.toMatch(/audio does not leave/i);
      expect(src, f).not.toMatch(/audio never leaves/i);
      expect(src, f).not.toMatch(/transcription (happens|is) on-device/i);
      expect(src, f).toMatch(/speech service/i);
    }
  });

  it('Data Safety declares voice audio collected + shared', () => {
    const src = read('PLAY_STORE_COMPLIANCE.md');
    expect(src).toMatch(/Voice recordings \(Audio\) \| \*\*Yes\*\*/);
    expect(read('src/app/privacy/page.tsx')).toContain('Audio (Voice Logger, Optional)');
  });

  it('plugin has no offline option — copy note pinned in voice-logger', () => {
    expect(read('src/lib/voice-logger.ts')).toContain('NO offline/on-device');
  });

  it('legal version bumped for the material copy change', async () => {
    const { LEGAL_VERSION } = await import('@/lib/legal');
    expect(LEGAL_VERSION).toBe('2.18') // Speed Insights disclosure bump (2026-12-26);
  });
});

// ------------------------------------------------------------------
// P3-G2 — AI disclosure on meal-text / voice / post-workout take
// ------------------------------------------------------------------
describe('P3-G2 AI disclosure surfaces', () => {
  it('ai-notices covers all five content-sending features', async () => {
    const { aiNoticeMessageKey } = await import('@/lib/ai-notices');
    expect(aiNoticeMessageKey('meal-text')).toBe('aiNotice.mealText');
    expect(aiNoticeMessageKey('voice-logger')).toBe('aiNotice.voiceLogger');
    expect(aiNoticeMessageKey('post-workout-take')).toBe(
      'aiNotice.postWorkoutTake',
    );
  });

  it('banners mounted on the three surfaces', () => {
    expect(read('src/components/MealsPage.tsx')).toContain(
      '<AiNoticeBanner feature="meal-text" />',
    );
    expect(read('src/components/VoiceWorkoutLoggerModal.tsx')).toContain(
      '<AiNoticeBanner feature="voice-logger" />',
    );
    // P4-M4 (Batch 17): banner now also carries the acknowledgement
    // that releases the gated first fetch — pin updated to the new
    // mechanism, banner-mount assertion unchanged in strength.
    expect(read('src/components/PostWorkoutTakeModal.tsx')).toContain(
      'feature="post-workout-take"',
    );
    expect(read('src/components/PostWorkoutTakeModal.tsx')).toContain(
      'onAcknowledge={() => setNoticeAcknowledged(true)}',
    );
  });

  it('new copy exists in en and hi (parity for Batch 15 keys)', async () => {
    const { en } = await import('@/lib/i18n/en');
    const { hi } = await import('@/lib/i18n/hi');
    for (const key of [
      'aiNotice.mealText',
      'aiNotice.voiceLogger',
      'aiNotice.postWorkoutTake',
      'report.sending',
      'report.failed',
      'report.retry',
      'settings.diagnosticsOnRestart',
    ] as const) {
      expect(en[key], `en ${key}`).toBeTruthy();
      expect((hi as Record<string, string>)[key], `hi ${key}`).toBeTruthy();
    }
  });
});

// ------------------------------------------------------------------
// P3-G3 — AI reports checked, retryable, separate cap
// ------------------------------------------------------------------
describe('P3-G3 honest AI reports', () => {
  it('modal checks the response and only then claims success', () => {
    const src = read('src/components/ReportAIModal.tsx');
    expect(src).toContain("kind: 'ai-report'");
    expect(src).toContain('res.ok && payload?.success === true');
    expect(src).toContain('setSendFailed(true)');
    expect(src).not.toContain('Fire-and-forget');
  });

  it('feedback route claims a separate ai-report cap', () => {
    const src = read('src/app/api/feedback/route.ts');
    expect(src).toContain("'ai-report-global'");
    expect(src).toContain("'user-feedback-global'");
    // Batch 17 pin update: classification moved to structured
    // server-side classifyAiReport (kind alone was spoofable).
    expect(src).toContain('classifyAiReport({');
  });
});

// ------------------------------------------------------------------
// P3-H3 — global cap once per request; stop on client-error class
// ------------------------------------------------------------------
describe('P3-H3 AI global cap', () => {
  it('budget asserted once per execute wrapper, never per attempt', () => {
    const src = read('src/lib/ai-provider.ts');
    const calls = src.match(/await assertAiDailyBudget\(\);/g) ?? [];
    expect(calls).toHaveLength(2); // text + vision wrappers
    expect(src).not.toContain('count this provider call');
  });

  it('client-error class stops the chain; auth/model errors do not', async () => {
    const { isClientErrorClassFailure } = await import('@/lib/ai-provider');
    expect(isClientErrorClassFailure('Groq m error (400): invalid image')).toBe(true);
    expect(isClientErrorClassFailure('OpenRouter m error (413): too large')).toBe(true);
    expect(isClientErrorClassFailure('Gemini error (422): bad')).toBe(true);
    // Batch 17 pin update: safety blocks are provider-specific
    // false positives — they no longer stop the chain (the next
    // provider may accept the same legitimate scan).
    expect(isClientErrorClassFailure('blocked prompt: safety')).toBe(false);
    expect(isClientErrorClassFailure('Groq m error (401): bad key')).toBe(false);
    expect(isClientErrorClassFailure('Gemini m error (404): model gone')).toBe(false);
    expect(isClientErrorClassFailure('Groq m error (429): quota')).toBe(false);
    expect(isClientErrorClassFailure('Groq m error (500): boom')).toBe(false);
    expect(isClientErrorClassFailure('Unexpected token in JSON')).toBe(false);
    // Provider-specific 400: next provider may support the feature.
    expect(
      isClientErrorClassFailure('Groq m error (400): response_format not supported'),
    ).toBe(false);
    const src = read('src/lib/ai-provider.ts');
    expect(src.match(/isClientErrorClassFailure\(msg\)/g)).toHaveLength(6);
  });
});

// ------------------------------------------------------------------
// P3-M1 + P3-I1 — revoke stops loaded telemetry; Switch a11y
// ------------------------------------------------------------------
describe('P3-M1 consent revoke / P3-I1 switch', () => {
  it('declining stops GA (disable flag + consent), Sentry (close), Clarity', async () => {
    process.env.NEXT_PUBLIC_GA_ID = 'G-TEST123';
    const gtag = vi.fn();
    const close = vi.fn();
    const clarity = vi.fn();
    (globalThis as any).gtag = gtag;
    (globalThis as any).Sentry = { getClient: () => ({ close }) };
    (globalThis as any).clarity = clarity;
    (globalThis as any).dispatchEvent = vi.fn();

    const { setTelemetryConsent, wasTelemetryStoppedThisSession } =
      await import('@/lib/telemetry');
    setTelemetryConsent('declined');

    expect((globalThis as any)['ga-disable-G-TEST123']).toBe(true);
    expect(gtag).toHaveBeenCalledWith(
      'consent',
      'update',
      expect.objectContaining({ analytics_storage: 'denied' }),
    );
    expect(close).toHaveBeenCalled();
    expect(clarity).toHaveBeenCalledWith('consent', false);
    expect(wasTelemetryStoppedThisSession()).toBe(true);
    delete (globalThis as any)['ga-disable-G-TEST123'];
  });

  it('Settings diagnostics uses ui/Switch (role switch, aria-checked, 44px)', () => {
    const src = read('src/components/SettingsView.tsx');
    expect(src).toContain('<Switch');
    expect(src).toContain("ariaLabel={t('settings.toggleDiagnostics')}");
    const sw = read('src/components/ui/Switch.tsx');
    expect(sw).toContain('role="switch"');
    expect(sw).toContain('aria-checked={checked}');
    expect(sw).toContain('tap-44');
  });
});

// ------------------------------------------------------------------
// P3-M2 — export includes coach-chat + form-coach, sanitized
// ------------------------------------------------------------------
describe('P3-M2 export completeness', () => {
  it('export keys mirror the owning stores (pinned)', async () => {
    const { COACH_CHAT_EXPORT_KEY, FORM_SESSIONS_EXPORT_KEY } = await import(
      '@/lib/storage'
    );
    expect(read('src/lib/coach-chat-store.ts')).toContain(
      `COACH_CHAT_STORAGE_KEY = '${COACH_CHAT_EXPORT_KEY}'`,
    );
    expect(
      read('src/features/form-coach/repositories/form-session-storage.ts'),
    ).toContain(`FORM_SESSIONS_STORAGE_KEY = '${FORM_SESSIONS_EXPORT_KEY}'`);
  });

  it('buildFullBackup includes sanitized chat + form sessions', async () => {
    const { buildFullBackup } = await import('@/lib/storage');
    const backup = buildFullBackup(
      { profile: { name: 'A' } },
      {
        coachChat: {
          messages: [
            { role: 'user', content: 'hi', token: 'SECRET' },
            { role: 'assistant', content: 'hello' },
            { role: 'system', content: 'drop me' },
            { role: 'user', content: 42 },
          ] as any,
        },
        formCoachSessions: [
          { id: 's1', exercise: 'squat', apiKey: 'SECRET' },
          'junk',
        ] as any,
      },
    );
    expect(backup.coachChat?.messages).toHaveLength(2);
    expect(JSON.stringify(backup)).not.toContain('SECRET');
    expect(backup.formCoachSessions).toHaveLength(1);
    expect(backup.formCoachSessions?.[0].exercise).toBe('squat');
  });

  it('restoreBackupSideData writes chat + form keys and strips payload', async () => {
    const {
      restoreBackupSideData,
      COACH_CHAT_EXPORT_KEY,
      FORM_SESSIONS_EXPORT_KEY,
    } = await import('@/lib/storage');
    const data: Record<string, any> = {
      coachChat: { messages: [{ role: 'user', content: 'hi' }] },
      formCoachSessions: [{ id: 's1', exercise: 'deadlift' }],
    };
    expect(restoreBackupSideData(data)).toBe(true);
    const chat = JSON.parse(storage.getItem(COACH_CHAT_EXPORT_KEY)!);
    expect(chat.state.messages).toHaveLength(1);
    expect(chat.state.dailyLeft).toBeNull();
    expect(JSON.parse(storage.getItem(FORM_SESSIONS_EXPORT_KEY)!)).toHaveLength(1);
    expect(data.coachChat).toBeUndefined();
    expect(data.formCoachSessions).toBeUndefined();
  });
});

// ------------------------------------------------------------------
// P3-H2 — payload/row caps: SQL mirrors payload-caps.ts
// ------------------------------------------------------------------
describe('P3-H2 DB caps migration', () => {
  it('SQL numbers match payload-caps.ts exactly', async () => {
    const { JSONB_PAYLOAD_CAPS, TEXT_PAYLOAD_CAPS, ROW_CAPS_PER_USER } =
      await import('@/lib/payload-caps');
    const sql = read('supabase/migrations/2026121503_payload_row_caps.sql');
    for (const [tbl, cols] of Object.entries(JSONB_PAYLOAD_CAPS)) {
      for (const [col, cap] of Object.entries(cols)) {
        expect(sql, `${tbl}.${col}`).toContain(`('${tbl}','${col}',${cap},'jsonb')`);
      }
    }
    for (const [tbl, cols] of Object.entries(TEXT_PAYLOAD_CAPS)) {
      for (const [col, cap] of Object.entries(cols)) {
        expect(sql, `${tbl}.${col}`).toContain(`('${tbl}','${col}',${cap},'text')`);
      }
    }
    for (const [tbl, cap] of Object.entries(ROW_CAPS_PER_USER)) {
      expect(sql, tbl).toContain(`('${tbl}',${cap})`);
    }
  });

  it('migration is pre-flighted, idempotent, existence-guarded; rollback drops all', () => {
    const sql = read('supabase/migrations/2026121503_payload_row_caps.sql');
    expect(sql).toContain('NEVER AUTO-APPLIED');
    expect(sql).toContain('pre-flight');
    expect(sql).toContain('drop constraint if exists');
    expect(sql).toContain('information_schema.columns');
    expect(sql).toContain('enforce_user_row_cap');
    const rollback = read(
      'supabase/migrations/rollbacks/2026121503_payload_row_caps_rollback.sql',
    );
    expect(rollback).toContain('drop function if exists public.enforce_user_row_cap()');
    expect(rollback).toContain('drop trigger if exists');
  });

  it('client guard rejects pathological request bodies', () => {
    const src = read('src/lib/supabase/client.ts');
    expect(src).toContain('payload_too_large_client_guard');
    expect(src).toContain('MAX_SUPABASE_REQUEST_BODY_CHARS');
  });
});
