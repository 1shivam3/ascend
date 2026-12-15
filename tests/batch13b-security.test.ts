/**
 * Batch 13 part B — Phase-2 security MEDIUMs.
 * P2-S1 deletion verification-email per-email + global caps (claimed
 * after format validation, before the Auth Admin lookup, matched and
 * unmatched alike; secret-config checked pre-lookup so a misconfigured
 * deploy is not an enumeration oracle).
 * P2-S2 preferences validation must not mutate the shared
 * DEFAULT_NOTIFICATION_PREFERENCES (deep copy).
 * P2-S3 shared caps claimed only after validation: feedback global
 * cap and the AI per-actor daily bucket. Per-IP burst limits still
 * run first everywhere.
 *
 * Only the Supabase client and the rate-limiter RPC backing store are
 * faked (recording every claimed key); route, quota, sanitizer, and
 * validation logic are all real. No network, no production calls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resetRateLimitStoreForTests,
  setRateLimiterSupabaseForTests,
} from '@/lib/rate-limit';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '@/lib/types';

const state = vi.hoisted(() => ({
  users: [] as Array<{ id: string; email: string }>,
  listUsersCalls: 0,
  authValid: true,
  prefsUpserts: [] as any[],
  feedbackInserts: 0,
}));

vi.mock('@supabase/supabase-js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@supabase/supabase-js')>();
  const client = {
    auth: {
      getUser: vi.fn(async () =>
        state.authValid
          ? {
              data: {
                user: { id: 'user-1', email: 'athlete@example.com', user_metadata: {} },
              },
              error: null,
            }
          : { data: { user: null }, error: { message: 'invalid token' } },
      ),
      admin: {
        listUsers: vi.fn(async () => {
          state.listUsersCalls += 1;
          return { data: { users: state.users }, error: null };
        }),
        deleteUser: vi.fn(async () => ({ error: null })),
      },
    },
    from: vi.fn((table: string) => {
      if (table === 'notification_preferences') {
        return {
          upsert: vi.fn(async (record: any) => {
            state.prefsUpserts.push(record);
            return { error: null };
          }),
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              single: vi.fn(async () => ({ data: null, error: { message: 'no row' } })),
            })),
          })),
        };
      }
      if (table === 'user_feedback') {
        return {
          insert: vi.fn(() => {
            state.feedbackInserts += 1;
            return {
              select: vi.fn(() => ({
                single: vi.fn(async () => ({ data: { id: 'fb-1' }, error: null })),
              })),
            };
          }),
          update: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
        };
      }
      if (table === 'consumed_deletion_nonces') {
        const builder: any = {
          select: vi.fn(() => builder),
          eq: vi.fn(() => builder),
          maybeSingle: vi.fn(async () => ({ data: null, error: null })),
        };
        return builder;
      }
      return {
        delete: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) })),
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: null, error: null })) })),
        })),
      };
    }),
  };
  return { ...actual, createClient: vi.fn(() => client) };
});

import { POST as deleteAccountPost } from '../src/app/api/auth/delete-account/route';
import {
  GET as prefsGet,
  POST as prefsPost,
} from '../src/app/api/notifications/preferences/route';
import { POST as feedbackPost } from '../src/app/api/feedback/route';
import { POST as coachPost } from '../src/app/api/ai/coach/route';
import { POST as parseMealPost } from '../src/app/api/ai/parse-meal/route';
import { POST as parseVoicePost } from '../src/app/api/ai/parse-voice/route';
import { POST as scanMealPost } from '../src/app/api/ai/scan-meal/route';

interface ClaimedKey {
  key: string;
  max: number;
  windowMs: number;
}
let claimed: ClaimedKey[] = [];
let denyPrefixes: string[] = [];
let errorPrefixes: string[] = [];

const savedEnv = { ...process.env };

function installLimiterFake() {
  claimed = [];
  setRateLimiterSupabaseForTests({
    rpc: async (_fn: string, args: any) => {
      const key = String(args.p_key);
      claimed.push({ key, max: args.p_max_requests, windowMs: args.p_window_ms });
      if (errorPrefixes.some((p) => key.startsWith(p))) {
        return { data: null, error: { message: 'limiter backend down' } };
      }
      const allowed = !denyPrefixes.some((p) => key.startsWith(p));
      return {
        data: [{ allowed, count: allowed ? 1 : args.p_max_requests + 1, reset_ms: 3600000 }],
        error: null,
      };
    },
  });
}

const claimedWithPrefix = (prefix: string) => claimed.filter((c) => c.key.startsWith(prefix));

function jsonReq(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': '198.51.100.23',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  resetRateLimitStoreForTests();
  denyPrefixes = [];
  errorPrefixes = [];
  installLimiterFake();
  state.users = [{ id: 'user-9', email: 'victim@example.com' }];
  state.listUsersCalls = 0;
  state.authValid = true;
  state.prefsUpserts = [];
  state.feedbackInserts = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake-project.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fake-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-role-key';
  process.env.SUPABASE_DELETION_SECRET = 'test-deletion-secret-0123456789abcdef';
  delete process.env.RESEND_API_KEY;
  delete process.env.FEEDBACK_RECIPIENT_EMAIL;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
  resetRateLimitStoreForTests();
});

// ---------------------------------------------------------------------
// P2-S1 — deletion verification emails
// ---------------------------------------------------------------------
describe('P2-S1: deletion verification-email caps', () => {
  const requestVerification = (email: string) =>
    deleteAccountPost(
      jsonReq('https://example.test/api/auth/delete-account', {
        action: 'request_verification',
        email,
      }),
    );

  it('matched email: claims per-email-hash 3/day + global 100/day before lookup, then 200 generic', async () => {
    const res = await requestVerification('Victim@Example.com');
    expect(res.status).toBe(200);
    const perEmail = claimedWithPrefix('account-deletion-email:');
    expect(perEmail).toHaveLength(1);
    expect(perEmail[0].max).toBe(3);
    expect(perEmail[0].windowMs).toBe(24 * 60 * 60 * 1000);
    // Raw email (PII) never lands in the rate-limit key.
    expect(perEmail[0].key).not.toContain('victim');
    const global = claimedWithPrefix('account-deletion-global:');
    expect(global).toHaveLength(1);
    expect(global[0].max).toBe(100);
    expect(state.listUsersCalls).toBeGreaterThan(0);
  });

  it('unmatched email: same generic 200 and caps still claimed (cap behavior cannot enumerate)', async () => {
    const res = await requestVerification('nobody@example.com');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toContain('If an account is associated');
    expect(claimedWithPrefix('account-deletion-email:')).toHaveLength(1);
    expect(claimedWithPrefix('account-deletion-global:')).toHaveLength(1);
  });

  it('per-email cap exhausted → 429, no lookup scan, no global claim', async () => {
    denyPrefixes = ['account-deletion-email:'];
    const res = await requestVerification('victim@example.com');
    expect(res.status).toBe(429);
    expect(state.listUsersCalls).toBe(0);
    expect(claimedWithPrefix('account-deletion-global:')).toHaveLength(0);
  });

  it('global cap exhausted → 429, no lookup scan (bounds listUsers amplification)', async () => {
    denyPrefixes = ['account-deletion-global:'];
    const res = await requestVerification('victim@example.com');
    expect(res.status).toBe(429);
    expect(state.listUsersCalls).toBe(0);
  });

  it('limiter outage → fail-closed 503, no lookup scan', async () => {
    errorPrefixes = ['account-deletion'];
    const res = await requestVerification('victim@example.com');
    expect(res.status).toBe(503);
    expect(state.listUsersCalls).toBe(0);
  });

  it('malformed email → 400, claims nothing, scans nothing', async () => {
    const res = await requestVerification('not-an-email');
    expect(res.status).toBe(400);
    expect(claimedWithPrefix('account-deletion-email:')).toHaveLength(0);
    expect(claimedWithPrefix('account-deletion-global:')).toHaveLength(0);
    expect(state.listUsersCalls).toBe(0);
  });

  it('missing deletion secret → identical 503 for matched AND unmatched, before lookup/caps', async () => {
    delete process.env.SUPABASE_DELETION_SECRET;
    const matched = await requestVerification('victim@example.com');
    const unmatched = await requestVerification('nobody@example.com');
    expect(matched.status).toBe(503);
    expect(unmatched.status).toBe(503);
    expect(await matched.json()).toEqual(await unmatched.json());
    expect(state.listUsersCalls).toBe(0);
    expect(claimedWithPrefix('account-deletion-email:')).toHaveLength(0);
    expect(claimedWithPrefix('account-deletion-global:')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------
// P2-S2 — preferences defaults mutation
// ---------------------------------------------------------------------
describe('P2-S2: preferences validation does not mutate shared defaults', () => {
  it('one user POSTs nested changes; defaults and later guest GET are untouched', async () => {
    const defaultsBefore = structuredClone(DEFAULT_NOTIFICATION_PREFERENCES);

    const res = await prefsPost(
      jsonReq(
        'https://example.test/api/notifications/preferences',
        {
          enabled: true,
          waterReminders: { enabled: true, intervalHours: 1 },
          mealReminders: { enabled: true, breakfastTime: '05:30' },
          workoutReminders: { enabled: true, preferredTime: '06:00', daysOfWeek: [0] },
          weeklyReport: { enabled: true, reportDay: 'monday', reportTime: '09:00' },
          quietHours: { enabled: false, start: '23:45', end: '04:15' },
        },
        { authorization: 'Bearer test-token' },
      ),
    );
    expect(res.status).toBe(200);
    // The user's own saved prefs DO carry their changes…
    expect(state.prefsUpserts).toHaveLength(1);
    const saved = state.prefsUpserts[0].preferences;
    expect(saved.waterReminders).toEqual({ enabled: true, intervalHours: 1 });
    expect(saved.quietHours.start).toBe('23:45');
    expect(saved.workoutReminders.daysOfWeek).toEqual([0]);

    // …but the shared default object is byte-identical to before.
    expect(DEFAULT_NOTIFICATION_PREFERENCES).toEqual(defaultsBefore);

    // And a later guest GET serves pristine defaults, not the
    // previous user's nested values.
    const guestRes = await prefsGet(
      new Request('https://example.test/api/notifications/preferences', {
        headers: { 'x-forwarded-for': '198.51.100.24' },
      }),
    );
    expect(guestRes.status).toBe(200);
    const guest = await guestRes.json();
    expect(guest.preferences).toEqual(defaultsBefore);
    expect(guest.preferences.waterReminders.enabled).toBe(false);
    expect(guest.preferences.quietHours.start).toBe('22:00');
    expect(guest.preferences.workoutReminders.daysOfWeek).toEqual([1, 2, 4, 5]);
  });
});

// ---------------------------------------------------------------------
// P2-S3 — feedback global cap claimed after validation
// ---------------------------------------------------------------------
describe('P2-S3: feedback global cap claimed only after validation', () => {
  const feedback = (body: unknown) =>
    feedbackPost(jsonReq('https://example.test/api/feedback', body));

  it('too-short message → 400 and the global cap is never claimed', async () => {
    const res = await feedback({ category: 'general', message: 'hi' });
    expect(res.status).toBe(400);
    // Per-IP burst limit still ran first…
    expect(claimedWithPrefix('user-feedback:')).toHaveLength(1);
    // …but the shared 200/day budget is untouched.
    expect(claimedWithPrefix('user-feedback-global:')).toHaveLength(0);
    expect(state.feedbackInserts).toBe(0);
  });

  it('malformed JSON → error response and the global cap is never claimed', async () => {
    const res = await feedback('{not json');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(claimedWithPrefix('user-feedback-global:')).toHaveLength(0);
    expect(state.feedbackInserts).toBe(0);
  });

  it('valid submission → global cap claimed once (200/day) and feedback persists', async () => {
    const res = await feedback({ category: 'general', title: 'Hi', message: 'Love the app.' });
    expect(res.status).toBe(200);
    const global = claimedWithPrefix('user-feedback-global:');
    expect(global).toHaveLength(1);
    expect(global[0].max).toBe(200);
    expect(state.feedbackInserts).toBe(1);
  });

  it('valid submission + global cap exhausted → 429 before any persistence', async () => {
    denyPrefixes = ['user-feedback-global:'];
    const res = await feedback({ category: 'general', message: 'Love the app.' });
    expect(res.status).toBe(429);
    expect(state.feedbackInserts).toBe(0);
  });

  it('valid submission + limiter outage at global claim → fail-closed 503, nothing persists', async () => {
    errorPrefixes = ['user-feedback-global:'];
    const res = await feedback({ category: 'general', message: 'Love the app.' });
    expect(res.status).toBe(503);
    expect(state.feedbackInserts).toBe(0);
  });
});

// ---------------------------------------------------------------------
// P2-S3 — AI daily bucket claimed only after validation
// ---------------------------------------------------------------------
describe('P2-S3: AI daily quota claimed only after validation', () => {
  const aiClaims = () => claimedWithPrefix('ai-daily:');

  it('parse-meal: empty query → 400, no claim; valid query → exactly one claim', async () => {
    const bad = await parseMealPost(
      jsonReq('https://example.test/api/ai/parse-meal', {}),
    );
    expect(bad.status).toBe(400);
    expect(aiClaims()).toHaveLength(0);

    const good = await parseMealPost(
      jsonReq('https://example.test/api/ai/parse-meal', { query: '2 roti and dal' }),
    );
    // No provider keys in test env → offline fallback still succeeds.
    expect(good.status).toBe(200);
    expect(aiClaims()).toHaveLength(1);
  });

  it('parse-voice: missing transcript → 400, no claim; valid + exhausted bucket → 429', async () => {
    const bad = await parseVoicePost(
      jsonReq('https://example.test/api/ai/parse-voice', {}),
    );
    expect(bad.status).toBe(400);
    expect(aiClaims()).toHaveLength(0);

    denyPrefixes = ['ai-daily:'];
    const denied = await parseVoicePost(
      jsonReq('https://example.test/api/ai/parse-voice', { transcript: 'bench 80 pe 5' }),
    );
    expect(denied.status).toBe(429);
    expect((await denied.json()).error).toBe('AI_QUOTA_EXCEEDED');
    expect(aiClaims()).toHaveLength(1);
  });

  it('scan-meal: no image → 400, no claim; valid image + exhausted bucket → 429', async () => {
    const bad = await scanMealPost(
      jsonReq('https://example.test/api/ai/scan-meal', {}),
    );
    expect(bad.status).toBe(400);
    expect(aiClaims()).toHaveLength(0);

    denyPrefixes = ['ai-daily:'];
    const denied = await scanMealPost(
      jsonReq('https://example.test/api/ai/scan-meal', {
        imageBase64: Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,...new Array(14).fill(0),0xff,0xc0,0x00,0x11,0x08,0x01,0xe0,0x02,0x80,...Buffer.from('jpeg-body')]).toString('base64'),
        mimeType: 'image/jpeg',
      }),
    );
    expect(denied.status).toBe(429);
    expect(aiClaims()).toHaveLength(1);
  });

  it('coach: malformed JSON → 400, no claim; safety-stop static reply → 200, no claim', async () => {
    const bad = await coachPost(jsonReq('https://example.test/api/ai/coach', '{nope'));
    expect(bad.status).toBe(400);
    expect(aiClaims()).toHaveLength(0);

    const safety = await coachPost(
      jsonReq('https://example.test/api/ai/coach', {
        task: 'WORKOUT_COMMAND',
        command: { instruction: 'my knee hurts when I squat' },
      }),
    );
    expect(safety.status).toBe(200);
    expect((await safety.json()).source).toBe('safety-stop');
    expect(aiClaims()).toHaveLength(0);
  });

  it('coach: valid request + exhausted bucket → 429 after exactly one claim', async () => {
    denyPrefixes = ['ai-daily:'];
    const res = await coachPost(jsonReq('https://example.test/api/ai/coach', {}));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe('AI_QUOTA_EXCEEDED');
    expect(aiClaims()).toHaveLength(1);
  });

  it('coach: present-but-invalid Bearer still 401s before body handling, no claim', async () => {
    state.authValid = false;
    const res = await coachPost(
      jsonReq('https://example.test/api/ai/coach', '{nope', {
        authorization: 'Bearer dead-token',
      }),
    );
    expect(res.status).toBe(401);
    expect(aiClaims()).toHaveLength(0);
  });
});
