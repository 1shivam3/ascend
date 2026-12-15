/**
 * Batch 11a group C regressions:
 * FUNC-54 voice parser false positives, FUNC-55 parse-voice route
 * validation, FUNC-56 onboarding async edges (pure parts), FUNC-58
 * manual PR validation, FUNC-59 progress analytics, FUNC-60 invalid
 * dates / weekly review / streak freeze, FUNC-78 bodyweight basis.
 * (FUNC-79/80/81 live in tests/calc-audit-gaps.test.ts.)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

import { parseHinglishWorkoutVoice } from '@/lib/voice-logger';
import { resolvePrimaryGoal, knownAthleteGoals } from '@/lib/types';
import { getLiftLevel } from '@/lib/strength-standards';
import {
  mergeDailyBestPoints,
  filterPointsToLocalRange,
  prE1RMInUnit,
  prWeightInUnit,
  proratedWeekTarget,
} from '@/lib/progress-analytics';
import {
  parseLocalDate,
  formatDate,
  formatDateShort,
  formatLocalDate,
  isRealCalendarDay,
  daysSinceDate,
} from '@/lib/formatters';
import { buildWeeklyReview, type WeeklyReviewInput } from '@/lib/weekly-review';
import { getInitialCoachBlocksState } from '@/lib/block-engine';
import {
  calculateStreak,
  refreshFreezeWeek,
  applyStreakResult,
  getInitialStreakState,
} from '@/lib/streak-freeze';
import { useStore } from '@/lib/store';
import type { PersonalRecord, WeeklySchedule, WorkoutEntry } from '@/lib/types';

// ── FUNC-54: voice parser ────────────────────────────────────────────

describe('FUNC-54 voice parser false positives', () => {
  it('longest alias wins: variants are not their parent lift', () => {
    expect(parseHinglishWorkoutVoice('incline bench 60 pe 8')?.exerciseName).toBe('Incline Bench');
    expect(parseHinglishWorkoutVoice('close grip bench 70 pe 5')?.exerciseName).toBe('Close Grip Bench');
    expect(parseHinglishWorkoutVoice('front squat 90 pe 3')?.exerciseName).toBe('Front Squat');
    expect(parseHinglishWorkoutVoice('romanian deadlift 110 pe 6')?.exerciseName).toBe('Romanian Deadlift');
    expect(parseHinglishWorkoutVoice('sumo deadlift 150 pe 2')?.exerciseName).toBe('Sumo Deadlift');
    expect(parseHinglishWorkoutVoice('hammer curl 18 pe 10')?.exerciseName).toBe('Hammer Curl');
    expect(parseHinglishWorkoutVoice('leg curl 40 pe 12')?.exerciseName).toBe('Leg Curl');
    expect(parseHinglishWorkoutVoice('tricep dip 20 pe 8')?.exerciseName).toBe('Dips');
    expect(parseHinglishWorkoutVoice('bench press 80 pe 5')?.exerciseName).toBe('Bench Press');
    expect(parseHinglishWorkoutVoice('squat 100 pe 5')?.exerciseName).toBe('Squat');
  });

  it('compound numbers fold before their parts', () => {
    const r = parseHinglishWorkoutVoice('bench twenty five pe five');
    expect(r?.weight).toBe(25);
    expect(r?.reps).toBe(5);
    expect(parseHinglishWorkoutVoice('bench twenty-one pe 5')?.weight).toBe(21);
    expect(parseHinglishWorkoutVoice('deadlift one hundred eighty pe 3')?.weight).toBe(180);
    expect(parseHinglishWorkoutVoice('deadlift two hundred twenty five pe 1')?.weight).toBe(225);
    expect(parseHinglishWorkoutVoice('squat ninety nine pe 2')?.weight).toBe(99);
  });

  it('a lone decimal is a weight without reps, not weight × fraction', () => {
    expect(parseHinglishWorkoutVoice('bench 82.5')).toBeNull();
    expect(parseHinglishWorkoutVoice('82.5')).toBeNull();
    // …but with reps spoken it still parses, decimal intact.
    const r = parseHinglishWorkoutVoice('bench 82.5 pe 5');
    expect(r?.weight).toBe(82.5);
    expect(r?.reps).toBe(5);
    // Spaced-dot STT artifact still reads as weight × reps.
    expect(parseHinglishWorkoutVoice('bench 80 . 5')?.reps).toBe(5);
  });

  it('fractional reps are not truncated into a set', () => {
    expect(parseHinglishWorkoutVoice('bench 80 pe 5.5')).toBeNull();
    expect(parseHinglishWorkoutVoice('bench 80 5.5')).toBeNull();
  });

  it('upper bounds clamp in the spoken unit', () => {
    const kg = parseHinglishWorkoutVoice('bench 9999 pe 999');
    expect(kg?.weight).toBe(500);
    expect(kg?.reps).toBe(100);
    const lbs = parseHinglishWorkoutVoice('bench 9999 lbs pe 5', 'Bench Press', 'kg');
    expect(lbs?.unit).toBe('lbs');
    expect(lbs?.weight).toBeLessThanOrEqual(1102.4);
    expect(lbs?.weight).toBeGreaterThan(1000);
  });

  it('set 0 (and absurd set numbers) reject the utterance', () => {
    expect(parseHinglishWorkoutVoice('bench set 0 80 pe 5')).toBeNull();
    expect(parseHinglishWorkoutVoice('bench set 99 80 pe 5')).toBeNull();
    expect(parseHinglishWorkoutVoice('bench set 2 80 pe 5')?.setIndex).toBe(2);
  });
});

// ── FUNC-55: parse-voice route ───────────────────────────────────────

const providerResult: { current: any } = { current: null };
vi.mock('@/lib/ai-provider', () => ({
  executeMultiProviderText: vi.fn(async () => providerResult.current),
  AiGlobalCapExceededError: class AiGlobalCapExceededError extends Error {},
  AiGlobalCapUnavailableError: class AiGlobalCapUnavailableError extends Error {},
}));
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
  aiQuotaExceededResponse: vi.fn(() => new Response('quota', { status: 429 })),
  AiActorAuthError: class AiActorAuthError extends Error {},
}));

import { POST as parseVoicePOST } from '../src/app/api/ai/parse-voice/route';

function voiceReq(body: unknown) {
  return new Request('https://ascend.app/api/ai/parse-voice', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('FUNC-55 parse-voice route validation', () => {
  beforeEach(() => {
    providerResult.current = {
      data: { exerciseName: 'Bench Press', weight: 80, unit: 'kg', reps: 5, rpe: 8, setIndex: 1 },
    };
  });

  it('non-string transcript is a 400, not a 500', async () => {
    for (const transcript of [42, { text: 'bench' }, ['bench'], null]) {
      const res = await parseVoicePOST(voiceReq({ transcript, currentExercise: 'Bench Press' }));
      expect(res.status).toBe(400);
    }
  });

  it('fractional reps are a parse failure, not a rounded set', async () => {
    providerResult.current = { data: { exerciseName: 'Bench Press', weight: 80, reps: 0.4 } };
    expect((await parseVoicePOST(voiceReq({ transcript: 'bench', currentExercise: 'Bench Press' }))).status).toBe(422);
    providerResult.current = { data: { exerciseName: 'Bench Press', weight: 80, reps: 5.6 } };
    expect((await parseVoicePOST(voiceReq({ transcript: 'bench', currentExercise: 'Bench Press' }))).status).toBe(422);
  });

  it('missing weight for a loaded lift is a parse failure, not 0 kg', async () => {
    providerResult.current = { data: { exerciseName: 'Bench Press', reps: 5 } };
    expect((await parseVoicePOST(voiceReq({ transcript: 'bench 5 rep', currentExercise: 'Bench Press' }))).status).toBe(422);
    providerResult.current = { data: { exerciseName: 'Bench Press', weight: 0, reps: 5 } };
    expect((await parseVoicePOST(voiceReq({ transcript: 'bench 5 rep', currentExercise: 'Bench Press' }))).status).toBe(422);
  });

  it('explicit bodyweight 0 still parses', async () => {
    providerResult.current = { data: { exerciseName: 'Pull-ups', weight: 0, reps: 12 } };
    const res = await parseVoicePOST(voiceReq({ transcript: 'pullups 12 rep', currentExercise: 'Pull-ups' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.weight).toBe(0);
    expect(body.result.reps).toBe(12);
  });

  it('exerciseName is validated; junk falls back to the current exercise', async () => {
    providerResult.current = { data: { exerciseName: { evil: true }, weight: 80, reps: 5 } };
    const res = await parseVoicePOST(voiceReq({ transcript: 'bench 80 pe 5', currentExercise: 'Bench Press' }));
    const body = await res.json();
    expect(body.result.exerciseName).toBe('Bench Press');
    providerResult.current = { data: { exerciseName: 'x'.repeat(500), weight: 80, reps: 5 } };
    const res2 = await parseVoicePOST(voiceReq({ transcript: 'bench 80 pe 5', currentExercise: 'Bench Press' }));
    expect((await res2.json()).result.exerciseName).toHaveLength(100);
  });

  it('reps cap is 100 and spoken unit survives (FUNC-15 verified)', async () => {
    providerResult.current = {
      data: { exerciseName: 'Bench Press', weight: 225, unit: 'lbs', reps: 500, setIndex: 2.5 },
    };
    const res = await parseVoicePOST(voiceReq({ transcript: 'bench 225 lbs pe 5', currentExercise: 'Bench Press', userUnit: 'kg' }));
    const body = await res.json();
    expect(body.result.unit).toBe('lbs');
    expect(body.result.weight).toBe(225);
    expect(body.result.reps).toBe(100);
    expect(body.result.setIndex).toBeUndefined();
  });
});

// ── FUNC-56: onboarding async edges (pure + wiring) ──────────────────

describe('FUNC-56 onboarding edges', () => {
  it('unknown goals never resolve through to a config lookup', () => {
    expect(resolvePrimaryGoal(['martian_goal' as never])).toBe('build_muscle');
    expect(resolvePrimaryGoal(['martian_goal' as never, 'lose_fat'])).toBe('lose_fat');
    expect(knownAthleteGoals(['lose_fat', 'martian_goal', 'stamina'])).toEqual(['lose_fat', 'stamina']);
    expect(knownAthleteGoals(null)).toEqual([]);
  });

  it('wiring: try/finally finish, restore catch+unsubscribe, deep-link guard, restore toast', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/components/Onboarding.tsx'),
      'utf8'
    );
    expect(src).toContain('await finishCalibration(details)');
    expect(src).toContain('} finally {');
    expect(src).toContain('restoreUnsub?.()');
    expect(src).toContain("screenParam === 'summary' || screenParam === 'plan_offer'");
    expect(src).toContain("toast.error(t('toast.invalidBackup'), t('toast.titleRestoreError'))");
    expect(src).toContain('reader.onerror');
  });
});

// ── FUNC-58: manual PR validation ────────────────────────────────────

describe('FUNC-58 addPR boundary', () => {
  const base: PersonalRecord = {
    id: 'pr-x',
    exercise: 'Bench Press',
    weightKg: 100,
    weightLbs: 220.5,
    reps: 5,
    oneRepMax: 116.7,
    date: '2026-10-01',
  };

  beforeEach(() => {
    useStore.getState().clearAllData();
  });

  it('addPR(null) neither crashes nor inserts', () => {
    const s = useStore.getState();
    expect(s.addPR(null as never)).toBe(false);
    expect(s.addPR(undefined as never)).toBe(false);
    expect(useStore.getState().prs).toEqual([]);
  });

  it('invalid reps/date/weight are rejected and reported', () => {
    const s = useStore.getState();
    expect(s.addPR({ ...base, id: 'a', reps: 0 })).toBe(false);
    expect(s.addPR({ ...base, id: 'b', reps: 101 })).toBe(false);
    expect(s.addPR({ ...base, id: 'c', reps: 2.5 })).toBe(false);
    expect(s.addPR({ ...base, id: 'd', date: '2999-01-01' })).toBe(false);
    expect(s.addPR({ ...base, id: 'e', date: '2026-02-30' })).toBe(false);
    expect(s.addPR({ ...base, id: 'f', weightKg: NaN })).toBe(false);
    expect(useStore.getState().prs).toEqual([]);
  });

  it('duplicate returns false (the dedup toast can surface it)', () => {
    const s = useStore.getState();
    expect(s.addPR(base)).toBe(true);
    expect(s.addPR({ ...base, id: 'pr-y' })).toBe(false);
    expect(useStore.getState().prs).toHaveLength(1);
  });

  it('missing legacy weightLbs is derived, not stored as 0', () => {
    const s = useStore.getState();
    expect(s.addPR({ ...base, weightLbs: undefined as never })).toBe(true);
    expect(useStore.getState().prs[0].weightLbs).toBeCloseTo(220.5, 0);
  });
});

// ── FUNC-59: progress analytics ──────────────────────────────────────

describe('FUNC-59 progress analytics helpers', () => {
  it('same-day points keep the best, not the last processed', () => {
    const points = mergeDailyBestPoints(
      [
        [{ date: '2026-10-10', value: 120 }],
        [
          { date: '2026-10-10', value: 100 },
          { date: '2026-10-09', value: 110 },
        ],
      ],
      '2026-10-15'
    );
    expect(points).toEqual([
      { date: '2026-10-09', value: 110 },
      { date: '2026-10-10', value: 120 },
    ]);
  });

  it('future and invalid points are excluded', () => {
    const points = mergeDailyBestPoints(
      [[
        { date: '2026-10-20', value: 200 },
        { date: '2026-02-30', value: 200 },
        { date: '2026-10-10', value: 0 },
        { date: '2026-10-10', value: 90 },
      ]],
      '2026-10-15'
    );
    expect(points).toEqual([{ date: '2026-10-10', value: 90 }]);
  });

  it('PR e1RM uses stored oneRepMax (unweighted pull-up is not 0)', () => {
    const pullup = { weightKg: 0, weightLbs: 0, reps: 10, oneRepMax: 106.7 };
    expect(prE1RMInUnit(pullup, 'kg')).toBe(106.7);
    expect(prE1RMInUnit(pullup, 'lbs')).toBeCloseTo(235.2, 0);
    // Legacy row without oneRepMax falls back to the recompute.
    expect(prE1RMInUnit({ weightKg: 100, weightLbs: 220.5, reps: 5, oneRepMax: 0 }, 'kg'))
      .toBeCloseTo(116.7, 0);
  });

  it('missing weightLbs derives from kg (and vice versa)', () => {
    expect(prWeightInUnit({ weightKg: 100, weightLbs: 0 }, 'lbs')).toBeCloseTo(220.5, 0);
    expect(prWeightInUnit({ weightKg: 0, weightLbs: 220.5 }, 'kg')).toBeCloseTo(100, 0);
  });

  it('range cutoff is local days, inclusive of both ends', () => {
    const points = [
      { date: '2026-09-15', value: 1 },
      { date: '2026-09-16', value: 2 },
      { date: '2026-10-15', value: 3 },
    ];
    // 30 local days ending Oct 15 starts Sep 16.
    expect(filterPointsToLocalRange(points, 30, '2026-10-15').map((p) => p.date))
      .toEqual(['2026-09-16', '2026-10-15']);
  });

  it('current-week target prorates by elapsed days', () => {
    expect(proratedWeekTarget(5, 1)).toBe(1); // Monday
    expect(proratedWeekTarget(5, 4)).toBe(3); // Thursday
    expect(proratedWeekTarget(5, 7)).toBe(5); // Sunday
    expect(proratedWeekTarget(3, 1)).toBe(1);
    expect(proratedWeekTarget(0, 3)).toBe(0);
  });
});

// ── FUNC-60: invalid dates, weekly review, streak ────────────────────

describe('FUNC-60 invalid dates', () => {
  it('parseLocalDate never rolls forward or fabricates today', () => {
    expect(Number.isNaN(parseLocalDate('2026-02-30').getTime())).toBe(true);
    expect(Number.isNaN(parseLocalDate('2026-13-01').getTime())).toBe(true);
    expect(Number.isNaN(parseLocalDate('').getTime())).toBe(true);
    expect(Number.isNaN(parseLocalDate('garbage').getTime())).toBe(true);
    const ok = parseLocalDate('2026-10-15');
    expect([ok.getFullYear(), ok.getMonth(), ok.getDate()]).toEqual([2026, 9, 15]);
  });

  it('formatters pass invalid input through instead of throwing', () => {
    expect(formatDate('2026-02-30')).toBe('2026-02-30');
    expect(formatDateShort('garbage')).toBe('garbage');
    expect(formatLocalDate('')).toBe('');
    expect(formatDate('2026-10-15')).toContain('2026');
  });

  it('isRealCalendarDay / daysSinceDate reject non-days', () => {
    expect(isRealCalendarDay('2026-02-29')).toBe(false); // 2026 not leap
    expect(isRealCalendarDay('2028-02-29')).toBe(true);
    expect(daysSinceDate('2026-02-30', '2026-10-15')).toBeNull();
    expect(daysSinceDate('2026-10-10', '2026-10-15')).toBe(5);
  });
});

describe('FUNC-60 weekly review', () => {
  const SCHEDULE: WeeklySchedule = {
    monday: { workoutPlanId: 'p1' },
    tuesday: { workoutPlanId: 'rest' },
    wednesday: { workoutPlanId: 'p1' },
    thursday: { workoutPlanId: 'rest' },
    friday: { workoutPlanId: 'p1' },
    saturday: { workoutPlanId: 'rest' },
    sunday: { workoutPlanId: 'rest' },
  };
  const input = (over: Partial<WeeklyReviewInput> = {}): WeeklyReviewInput => ({
    anyDateInWeek: '2026-10-14',
    workouts: [],
    plannedWorkouts: [
      { id: 'p1', name: 'Upper', createdAt: '2026-10-05T12:00:00', exercises: [] },
    ] as never,
    weeklySchedule: SCHEDULE,
    athleteModel: null,
    coachBlocks: getInitialCoachBlocksState(),
    prs: [],
    dailyCheckins: {},
    policyRecords: [],
    stalls: [],
    unit: 'kg',
    bodyweightKg: 80,
    todayStr: '2026-10-22',
    ...over,
  });
  const went = (date: string, sets: unknown[]): WorkoutEntry =>
    ({
      id: date,
      name: 'Session',
      date,
      exercises: [{ name: 'Bench Press', sets }],
    }) as unknown as WorkoutEntry;
  const doneSet = { weight: 100, reps: 5, unit: 'kg', status: 'completed' };

  it('zero-set rows are not trained days', () => {
    const review = buildWeeklyReview(
      input({
        workouts: [
          went('2026-10-12', []),
          went('2026-10-14', [{ weight: 100, reps: 5, unit: 'kg', status: 'not_attempted' }]),
          went('2026-10-16', [doneSet]),
        ],
      })
    );
    expect(review.sessionsPlanned).toBe(3);
    expect(review.sessionsCompleted).toBe(1);
    expect(review.missedDays).toEqual(['monday', 'wednesday']);
  });

  it('deleted-plan schedule days are not planned sessions', () => {
    const review = buildWeeklyReview(input({ plannedWorkouts: [] }));
    expect(review.sessionsPlanned).toBe(0);
    expect(review.missedDays).toEqual([]);
  });

  it('policy createdAt is bucketed by local day, not UTC slice', () => {
    // 2026-10-11T20:00Z is Oct 12 in IST (UTC+5:30) — Monday of the
    // review week. The UTC slice read Oct 11 (prior week). In zones
    // behind UTC the local day is Oct 11, so assert via the local
    // conversion the code performs: build the timestamp from a local
    // Monday 00:30 and confirm it lands in-week everywhere.
    const localMonday0030 = new Date(2026, 9, 12, 0, 30).toISOString();
    const review = buildWeeklyReview(
      input({
        policyRecords: [
          {
            id: 'r1',
            ruleId: 'LOAD-PROG-01',
            exerciseName: 'Bench Press',
            createdAt: localMonday0030,
          },
        ] as never,
      })
    );
    expect(review.coachLines.some((l) => l.includes('Bench Press'))).toBe(true);
  });
});

describe('FUNC-60/79 streak freeze', () => {
  it('bridged day counts toward the streak', () => {
    const r = calculateStreak({
      dailyActivity: ['2026-10-14', '2026-10-15', '2026-10-17', '2026-10-18'],
      freezesAvailable: 1,
      todayStr: '2026-10-18',
    });
    expect(r.currentStreak).toBe(5);
    expect(r.freezeAppliedTo).toBe('2026-10-16');
  });

  it('NaN freezes never propagate', () => {
    const r = calculateStreak({
      dailyActivity: ['2026-10-17', '2026-10-18'],
      freezesAvailable: NaN,
      todayStr: '2026-10-18',
    });
    expect(r.freezesAvailable).toBe(0);
    expect(r.currentStreak).toBe(2);
    const state = { ...getInitialStreakState(), freezesAvailable: NaN, freezesUsedThisWeek: NaN, longestStreak: NaN };
    const applied = applyStreakResult(state, r);
    expect(Number.isFinite(applied.freezesAvailable)).toBe(true);
    expect(Number.isFinite(applied.freezesUsedThisWeek)).toBe(true);
    expect(Number.isFinite(applied.longestStreak)).toBe(true);
  });

  it('refill only when a later Monday arrives (no clock farm)', () => {
    const state = { ...getInitialStreakState(), freezesAvailable: 0, freezesUsedThisWeek: 1, weekStart: '2026-10-19' };
    // Same week (Wed Oct 21): no refill.
    expect(refreshFreezeWeek(state, new Date(2026, 9, 21)).freezesAvailable).toBe(0);
    // Clock moved BACK a week: no refill, weekStart not rewound.
    const back = refreshFreezeWeek(state, new Date(2026, 9, 14));
    expect(back.freezesAvailable).toBe(0);
    expect(back.weekStart).toBe('2026-10-19');
    // Next Monday (Oct 26): refill.
    const next = refreshFreezeWeek(state, new Date(2026, 9, 26));
    expect(next.freezesAvailable).toBe(1);
    expect(next.weekStart).toBe('2026-10-26');
  });
});

// ── FUNC-78: bodyweight basis ────────────────────────────────────────

describe('FUNC-78 bodyweight level basis', () => {
  it('added load equal to bodyweight is elite, not Level 1', () => {
    // 80 kg lifter, +80 kg dip: ratio 1.0 on the Dips table.
    const added = getLiftLevel('Dips', 80, 80, 'male', { basis: 'added' });
    expect(added.ratio).toBe(1);
    expect(added.level).toBeGreaterThan(70);
    // Same numbers as TOTAL mass = unweighted: ratio 0, Level 1.
    const total = getLiftLevel('Dips', 80, 80, 'male', { basis: 'total' });
    expect(total.ratio).toBe(0);
    expect(total.level).toBe(1);
    // Total 160 (BW + 80 added) equals added 80.
    expect(getLiftLevel('Dips', 160, 80, 'male', { basis: 'total' }).ratio).toBe(1);
    // Added beyond bodyweight no longer understates.
    expect(getLiftLevel('Pull-ups', 100, 80, 'male', { basis: 'added' }).ratio).toBe(1.25);
  });

  it('non-bodyweight lifts ignore basis', () => {
    expect(getLiftLevel('Bench Press', 80, 80, 'male', { basis: 'added' }).level)
      .toBe(getLiftLevel('Bench Press', 80, 80, 'male', { basis: 'total' }).level);
  });
});
