import { describe, it, expect, vi, beforeEach } from 'vitest';
import { POST } from '../src/app/api/ai/parse-voice/route';

/**
 * Gauntlet SEC-15 regression, strengthened by SEC-6 (Batch 11b):
 * the parse-voice PARSE_FAILED path returned the raw provider error
 * verbatim; SEC-15 redacted it, SEC-6 removes provider text from
 * the response entirely (generic message + stable code, detail in
 * server logs). A provider error carrying a key must never reach
 * the client. Only the limiter, quota and provider layers are
 * mocked; the route itself runs for real.
 */
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ success: true, resetMs: 0 })),
  RateLimitUnavailableError: class RateLimitUnavailableError extends Error {},
}));

vi.mock('@/lib/ai-quota', () => ({
  checkAiDailyQuota: vi.fn(async () => ({
    allowed: true,
    actor: { kind: 'guest', guestKey: 'test' },
    limit: 10,
    remaining: 9,
    resetMs: 0,
  })),
  // P2-S3: routes resolve the actor early and claim after validation.
  resolveAiActor: vi.fn(async () => ({ kind: 'guest', guestKey: 'test' })),
  claimAiDailyQuota: vi.fn(async (actor: any) => ({ allowed: true, actor, limit: 10, remaining: 9, resetMs: 0 })),
  AiActorAuthError: class AiActorAuthError extends Error {},
  aiQuotaExceededResponse: vi.fn(() => new Response('quota', { status: 429 })),
}));

vi.mock('@/lib/ai-provider', () => ({
  // Task 2.3: the route also imports AiGlobalCapExceededError from
  // this module — the mock must mirror the real export or the
  // route's instanceof check throws.
  AiGlobalCapExceededError: class AiGlobalCapExceededError extends Error {},
  AiGlobalCapUnavailableError: class AiGlobalCapUnavailableError extends Error {},
  executeMultiProviderText: vi.fn(async () => {
    throw new Error('provider failed with key sk-or-fake-test-key-1234567890abcdef');
  }),
}));

function voiceReq(body: unknown) {
  return new Request('http://test.local/api/ai/parse-voice', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('gauntlet SEC-15 / SEC-6: parse-voice PARSE_FAILED hides provider errors', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('returns 422 PARSE_FAILED with a generic message, no provider text', async () => {
    const res = await POST(voiceReq({ transcript: 'bench 80 pe 5', currentExercise: 'Bench Press' }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe('PARSE_FAILED');
    expect(body.message).not.toContain('sk-or-fake-test-key');
    expect(body.message).not.toContain('[REDACTED_API_KEY]');
    expect(body.message).not.toContain('provider failed');
    expect(body.message).toContain('Could not extract valid weight and reps');
  });
});
