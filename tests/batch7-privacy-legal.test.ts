/**
 * Batch 7 (privacy/legal/Play compliance) regression tests.
 *
 * LEG-1: the user's name and exact age must never reach AI
 * providers. LEG-3: every generative surface carries a report
 * affordance. LEG-10: reports are transmitted to the developer.
 * Plus legal-ack re-prompt logic, SEC-9 malformed-JSON typing,
 * and SEC-10 spend-breaker clamp.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { useAppStore } from '@/lib/store';
import { buildCompactUserContext } from '@/lib/ai-context';
import { buildCoachChatContext, type CoachChatUserData } from '@/lib/coach-chat';
import { shouldShowLegalUpdate } from '@/lib/legal-ack';
import { LEGAL_VERSION } from '@/lib/legal';
import { readJsonBodyWithLimit, MalformedJsonBodyError } from '@/lib/server-security';
import { getAiDailyGlobalCap, DEFAULT_AI_DAILY_GLOBAL_CAP } from '@/lib/ai-provider';

const SECRET_NAME = 'Zztestname Qqunique';

function emptyCoachData(overrides: Partial<CoachChatUserData> = {}): CoachChatUserData {
  return {
    bodyweightKg: 70,
    unit: 'kg',
    goal: null,
    experience: null,
    daysPerWeek: null,
    athleteFacts: [],
    lifts: [],
    painEpisodes: [],
    flaggedFamilies: [],
    activeBlock: null,
    adoptedPlanNames: [],
    todaySession: null,
    recentWorkouts: [],
    prs: [],
    readiness: null,
    perMuscle: [],
    weeklyReviews: [],
    mealsToday: null,
    macroGoals: null,
    bodyMetricsLatest: null,
    checkinToday: null,
    ...overrides,
  } as CoachChatUserData;
}

describe('LEG-1: name/exact-age never sent to AI providers', () => {
  beforeEach(() => {
    useAppStore.getState().clearAllData();
    useAppStore.setState({
      profile: {
        ...(useAppStore.getState().profile as object),
        name: SECRET_NAME,
        gender: 'female',
        bodyweightKg: 62,
        unit: 'kg',
      } as never,
    });
  });

  it('compact coach context contains no profile name', () => {
    const ctx = buildCompactUserContext(useAppStore.getState());
    expect(ctx).not.toContain(SECRET_NAME);
    expect(ctx).not.toContain('Name=');
    // Functionally-needed, disclosed fields remain.
    expect(ctx).toContain('Gender=female');
  });

  it('coach-chat context: minor flag only, no exact age', () => {
    const minor = buildCoachChatContext(emptyCoachData({ ageYears: 16 })).contextText;
    expect(minor).toContain('Minor athlete: yes');
    expect(minor).not.toContain('Age:');
    const adult = buildCoachChatContext(emptyCoachData({ ageYears: 30 })).contextText;
    expect(adult).not.toContain('Minor athlete');
    expect(adult).not.toContain('Age:');
    expect(adult).not.toContain('Name:');
  });

  it('CoachChatUserData has no name field in source', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/coach-chat.ts'), 'utf8');
    expect(src).not.toContain('userName');
  });
});

describe('LEG-3/LEG-10: AI report affordance on every generative surface', () => {
  const surfaces: Array<[string, string]> = [
    ['coach chat', 'src/components/CoachChatSection.tsx'],
    ['meal scan', 'src/components/ScanMealModal.tsx'],
    ['barcode', 'src/components/BarcodeScannerModal.tsx'],
    ['voice logging', 'src/components/VoiceWorkoutLoggerModal.tsx'],
    ['post-workout take', 'src/components/PostWorkoutTakeModal.tsx'],
    ['meal parse (MealsPage)', 'src/components/MealsPage.tsx'],
  ];
  for (const [label, path] of surfaces) {
    it(`${label} mounts ReportAIModal`, () => {
      const src = readFileSync(join(process.cwd(), path), 'utf8');
      expect(src).toContain('ReportAIModal');
    });
  }

  it('reports are transmitted to the developer via the feedback pipeline', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/ReportAIModal.tsx'), 'utf8');
    expect(src).toContain("apiFetch('/api/feedback'");
    expect(src).toContain('[AI-REPORT]');
  });
});

describe('legal re-consent banner logic', () => {
  it('shows once per version to returning users only', () => {
    expect(shouldShowLegalUpdate(null, true)).toBe(true);
    expect(shouldShowLegalUpdate('2.13', true)).toBe(true);
    expect(shouldShowLegalUpdate(LEGAL_VERSION, true)).toBe(false);
    expect(shouldShowLegalUpdate(null, false)).toBe(false);
  });
});

describe('SEC-9: malformed JSON is a typed client error', () => {
  it('throws MalformedJsonBodyError instead of SyntaxError', async () => {
    const req = new Request('http://localhost/api/x', {
      method: 'POST',
      body: '{not json',
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(readJsonBodyWithLimit(req, 1024)).rejects.toBeInstanceOf(
      MalformedJsonBodyError
    );
  });

  it('valid JSON still parses', async () => {
    const req = new Request('http://localhost/api/x', {
      method: 'POST',
      body: JSON.stringify({ a: 1 }),
      headers: { 'Content-Type': 'application/json' },
    });
    await expect(readJsonBodyWithLimit(req, 1024)).resolves.toEqual({ a: 1 });
  });
});

describe('SEC-10: spend breaker cannot be silently disabled', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('cap of 0 or negative falls back to the default breaker', () => {
    delete process.env.AI_DAILY_CAP_DISABLED;
    process.env.AI_DAILY_GLOBAL_CAP = '0';
    expect(getAiDailyGlobalCap()).toBe(DEFAULT_AI_DAILY_GLOBAL_CAP);
    process.env.AI_DAILY_GLOBAL_CAP = '-5';
    expect(getAiDailyGlobalCap()).toBe(DEFAULT_AI_DAILY_GLOBAL_CAP);
  });

  it('explicit opt-out flag disables; positive cap honored', () => {
    process.env.AI_DAILY_CAP_DISABLED = '1';
    expect(getAiDailyGlobalCap()).toBe(0);
    delete process.env.AI_DAILY_CAP_DISABLED;
    process.env.AI_DAILY_GLOBAL_CAP = '42';
    expect(getAiDailyGlobalCap()).toBe(42);
  });
});
