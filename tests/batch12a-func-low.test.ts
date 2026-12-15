import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { calculatePlates } from '../src/lib/plate-calculator';
import { calculateDOTS, getBigThreeStats } from '../src/lib/dots';
import {
  calculateOneRepMax,
  suggestLoad,
  getNextLevelInfo,
} from '../src/lib/strength-standards';
import { calculateExerciseVolumeKg } from '../src/lib/volume';
import { percentSetWeights, buildPercentSuggestions } from '../src/lib/percent-1rm';
import { progressToNext, awardXp, getLevel } from '../src/lib/xp-system';
import { calculateStreak } from '../src/lib/streak-freeze';
import {
  estimateMacros,
  getFoodSuggestions,
  calculateMaintenanceCalories,
  scaleMacroGoalsToCalories,
} from '../src/lib/macros';
import { createFriendChallengeDef } from '../src/lib/friend-challenges';
import { getLocalTodayStr } from '../src/lib/formatters';
import {
  findDuplicateProgram,
  programMetaText,
  type DecodedProgram,
} from '../src/lib/program-sharing';
import { generateLifterTwinProfile } from '../src/lib/lifter-twin';
import { detectSessionPRs } from '../src/lib/session-pr-detection';
import {
  computeSessionBest,
  gateSessionOutcome,
  derivedPRId,
  planDerivedPRsAfterHistoryChange,
  planPRChangesAfterSetEdit,
} from '../src/lib/pr-reevaluation';
import {
  readSyncConflicts,
  recordSyncConflicts,
  resolveSessionUser,
  SYNC_CONFLICTS_KEY,
} from '../src/lib/supabase/sync';
import { CANONICAL_SITE_ORIGIN } from '../src/lib/site-origin';
import { useStore } from '../src/lib/store';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';
import type { PersonalRecord, PlannedWorkout, WorkoutEntry } from '../src/lib/types';

/**
 * Batch 12a — LOW functionality (FUNC-82..107 scope).
 * Pure logic exercised directly; component-only behavior pinned by
 * source assertions, matching prior batches.
 */

const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const pr = (exercise: string, oneRepMax: number, extra: Partial<PersonalRecord> = {}): PersonalRecord => ({
  id: `${exercise}-${oneRepMax}`,
  exercise,
  weightKg: oneRepMax,
  weightLbs: oneRepMax * 2.20462,
  reps: 1,
  oneRepMax,
  date: '2026-10-01',
  ...extra,
});

describe('FUNC-87/107 plate calculator exact change-making', () => {
  it('23 kg on a 20 kg bar loads exactly per side', () => {
    // P3-A4: 0.25 kg micro-plates make 1.25+0.25 the fewest-plate
    // exact load (was 3x0.5 before micro-plates existed).
    const r = calculatePlates(23, 20, 'kg');
    expect(r.plates.map((p) => [p.weight, p.count])).toEqual([[1.25, 1], [0.25, 1]]);
    expect(r.totalLoadedWeight).toBe(23);
    expect(r.remainder).toBe(0);
  });
  it('conventional loading preserved (25+15, not 20+20)', () => {
    expect(calculatePlates(100, 20, 'kg').plates.map((p) => [p.weight, p.count]))
      .toEqual([[25, 1], [15, 1]]);
  });
  it('below-bar remainder is negative, NaN target is finite', () => {
    expect(calculatePlates(15, 20, 'kg').remainder).toBe(-5);
    const nan = calculatePlates(NaN, 20, 'kg');
    expect(Number.isFinite(nan.remainder)).toBe(true);
    expect(nan.totalLoadedWeight).toBe(20);
  });
  it('invalid bar defaults to the unit standard (45 lbs)', () => {
    expect(calculatePlates(225, 0, 'lbs').barWeight).toBe(45);
    expect(calculatePlates(225, NaN, 'lbs').remainder).toBe(0);
  });
  it('summary + modal surface remainder; warm-up pct is actual', () => {
    expect(src('src/components/ActiveWorkoutScreen.tsx')).toContain('short)`');
    const modal = src('src/components/PlateCalculatorModal.tsx');
    expect(modal).toContain('plates.belowBar');
    expect(modal).toContain('weight / targetWeight');
  });
});

describe('FUNC-88 unit-aware plate defaults', () => {
  it('no hard-coded 100/60 defaults remain', () => {
    expect(src('src/components/PRsPage.tsx')).toContain("userUnit === 'lbs' ? 225 : 100");
    expect(src('src/components/ActiveWorkoutScreen.tsx')).toContain("userUnit === 'lbs' ? 135 : 60");
    expect(src('src/components/PlateCalculatorModal.tsx')).toContain("initialUnit === 'kg' ? 100 : 225");
    // bar follows profile-unit change
    expect(src('src/components/ActiveWorkoutScreen.tsx')).toContain('prevPlateUnitRef');
  });
});

describe('FUNC-104/105/107 strength standards', () => {
  it('suggestLoad at 1 rep RPE 10 returns the 1RM', () => {
    expect(suggestLoad(100, 1, 10, 'kg')).toBe(100);
    expect(suggestLoad(NaN, 5, 8, 'kg')).toBe(0);
  });
  it('levelsToNextRank counts to first level of next rank', () => {
    expect(getNextLevelInfo('Bench Press', 28, 80, 'male').levelsToNextRank).toBe(3);
    expect(getNextLevelInfo('Bench Press', 15, 80, 'male').levelsToNextRank).toBe(1);
    expect(getNextLevelInfo('Bench Press', 95, 80, 'male').levelsToNextRank).toBe(1);
    expect(getNextLevelInfo('Bench Press', 96, 80, 'male').levelsToNextRank).toBe(0);
  });
  it('level >=100 has no next requirement below current performance', () => {
    const info = getNextLevelInfo('Bench Press', 100, 80, 'male');
    expect(info.isMaxLevel).toBe(true);
    expect(info.requiredRatioKg).toBe(0);
  });
  it('1RM finite guards; reps=0 is no performance', () => {
    expect(calculateOneRepMax(NaN, 5)).toBe(0);
    expect(calculateOneRepMax(100, Infinity)).toBe(0);
    expect(calculateOneRepMax(100, 0)).toBe(0);
    expect(calculateOneRepMax(100, 1)).toBe(100);
  });
});

describe('FUNC-106/107 DOTS + Big 3', () => {
  it('variants do not inflate the total; maxima match total at 1dp', () => {
    const s = getBigThreeStats([
      pr('Decline Bench Press', 120),
      pr('Trap Bar Deadlift', 220),
      pr('Safety-Bar Squat', 200),
      pr('Zercher Squat', 180),
      pr('Overhead Squat', 150),
    ]);
    expect(s.totalKg).toBe(0);
    expect(s.isComplete).toBe(false);
    const r = getBigThreeStats([
      pr('Bench Press', 100.4), pr('Squat', 140.4), pr('Deadlift', 180.4),
    ]);
    expect([r.benchMax, r.squatMax, r.deadliftMax]).toEqual([100.4, 140.4, 180.4]);
    expect(r.totalKg).toBe(421.2);
    // sumo remains a competition deadlift; best record wins
    expect(getBigThreeStats([pr('Sumo Deadlift', 200), pr('Deadlift', 190)]).deadliftMax).toBe(200);
  });
  it('non-finite DOTS inputs return 0', () => {
    expect(calculateDOTS(80, Infinity, 'male')).toBe(0);
    expect(calculateDOTS(Infinity, 500, 'male')).toBe(0);
    expect(calculateDOTS(NaN, 500, 'male')).toBe(0);
  });
});

describe('FUNC-91/107 volume, percent, XP, streak, macros guards', () => {
  it('volume never Infinity', () => {
    const ex = {
      name: 'Bench Press',
      sets: [{ weight: Infinity, reps: 10, unit: 'kg' as const, completed: true, status: 'completed' as const }],
    };
    expect(calculateExerciseVolumeKg(ex as never, Infinity)).toBe(0);
  });
  it('percent suggestions finite; NaN target does not block', () => {
    expect(percentSetWeights(NaN, Infinity, 'kg')).toEqual([2.5]);
    expect(percentSetWeights(100, 3, 'kg')).toEqual([80, 70, 70]);
    const plan = {
      id: 'p', name: 'P', createdAt: '', intensityMode: 'percent' as const,
      exercises: [{ name: 'Bench Press', targetSets: 3, targetReps: 5, targetWeight: NaN }],
    } as unknown as PlannedWorkout;
    const out = buildPercentSuggestions(plan, [pr('Bench Press', 100)], []);
    expect(out[0]?.weights).toEqual([80, 70, 70]);
  });
  it('XP negative progress/awards clamp', () => {
    expect(progressToNext(-50)).toEqual({ level: 0, current: 0, needed: 100, pct: 0 });
    expect(getLevel(NaN)).toBe(0);
    const r = awardXp([{ id: 'a', type: 'workout', amount: -100 }], 50, []);
    expect(r.awarded).toBe(0);
    expect(r.newTotal).toBe(50);
  });
  it('duplicate activity dates do not break longest streak', () => {
    const r = calculateStreak({
      dailyActivity: ['2026-10-10', '2026-10-11', '2026-10-11', '2026-10-12'],
      freezesAvailable: 0, todayStr: '2026-10-19',
    });
    expect(r.longestStreak).toBe(3);
  });
  it('maintenance/scale finite', () => {
    expect(Number.isFinite(calculateMaintenanceCalories(NaN, 'male', 178, 25, 'light'))).toBe(true);
    const goals = { calories: 2000, proteinG: 150, carbsG: 200, fatG: 60, maintenanceCalories: 2100, calorieDelta: -100 };
    expect(scaleMacroGoalsToCalories(goals, NaN)).toEqual(goals);
  });
});

describe('FUNC-97 substring match is approximate; single-char suggestions', () => {
  it('apple pie priced as apple is flagged approximate', () => {
    const est = estimateMacros('apple pie', 100, 'g');
    if (!est.isUnmatched) {
      expect(est.isApproximateMatch).toBe(true);
      expect(est.matchedEntry).toBeTruthy();
    }
    const exact = estimateMacros('apple', 100, 'g');
    expect(exact.isApproximateMatch).toBeFalsy();
  });
  it('single character returns no suggestions', () => {
    expect(getFoodSuggestions('a')).toEqual([]);
    expect(getFoodSuggestions('ap').length).toBeGreaterThan(0);
  });
});

describe('FUNC-89 session PR attribution', () => {
  const earlier = pr('Bench Press', 110, { id: 'earlier', date: '2026-12-15', workoutId: 'wk-1' });
  const mine = pr('Bench Press', 112, { id: 'mine', date: '2026-12-15', workoutId: 'wk-2' });
  it('earlier same-day session PR is not re-announced', () => {
    const out = detectSessionPRs([earlier, mine], {
      id: 'wk-2', date: '2026-12-15', exercises: [{ name: 'Bench Press' }],
    });
    expect(out.map((p) => p.id)).toEqual(['mine']);
  });
  it('mint sites stamp workoutId; summary carries id', () => {
    expect(src('src/components/ActiveWorkoutScreen.tsx')).toContain('workoutId,');
    expect(src('src/components/LogPastWorkoutModal.tsx')).toContain('workoutId,');
    expect(src('src/components/WorkoutPage.tsx')).toContain('id: workoutEntry.id');
  });
});

describe('FUNC-90 PR re-evaluation', () => {
  it('absurd added load on bodyweight lift does not mint', () => {
    const best = computeSessionBest('Pull-ups', [
      { weight: 900, reps: 1, unit: 'kg', completed: true, status: 'completed' },
    ] as never, [], 80);
    expect(best.topSet).toBeNull();
    const inf = computeSessionBest('Bench Press', [
      { weight: Infinity, reps: 1, unit: 'kg', completed: true, status: 'completed' },
    ] as never, [], 80);
    expect(inf.topSet).toBeNull();
  });
  it('gating uses unrounded e1RM', () => {
    // raw 100.04 rounds to 100.0 but still beats prior 100
    const outcome = gateSessionOutcome(
      { topSet: { weightKg: 100, reps: 1, e1RMKg: 100, e1RMRawKg: 100.04 }, bestRepPR: null },
      100,
    );
    expect(outcome?.kind).toBe('1rm');
  });
  it('slug collisions and same-day sessions get distinct ids', () => {
    const outcome = { kind: '1rm' as const, weightKg: 100, weightLbs: 220.5, reps: 1, oneRepMax: 100 };
    expect(derivedPRId('Bench Press!', '2026-12-15', outcome, 'wk-1'))
      .not.toBe(derivedPRId('Bench Press?', '2026-12-15', outcome, 'wk-1'));
    expect(derivedPRId('Bench Press', '2026-12-15', outcome, 'wk-1'))
      .not.toBe(derivedPRId('Bench Press', '2026-12-15', outcome, 'wk-2'));
    expect(derivedPRId('Bench Press', '2026-12-15', outcome, 'wk-1'))
      .toBe(derivedPRId('Bench Press', '2026-12-15', outcome, 'wk-1'));
  });
  it('same-day manual PR does not block the session PR', () => {
    const manual = pr('Bench Press', 200, { id: 'manual', date: '2026-12-15', notes: 'manual' });
    const prior = pr('Bench Press', 90, { id: 'prior', date: '2026-12-01' });
    const plan = planPRChangesAfterSetEdit({
      exerciseName: 'Bench Press',
      workoutDate: '2026-12-15',
      editedWorkoutId: 'wk-9',
      oldSets: [{ weight: 90, reps: 1, unit: 'kg', completed: true, status: 'completed' }] as never,
      newSets: [{ weight: 100, reps: 1, unit: 'kg', completed: true, status: 'completed' }] as never,
      prs: [prior, manual],
      allWorkouts: [],
      bodyweightKg: 80,
      userUnit: 'kg',
    });
    expect(plan.create?.oneRepMax).toBe(100);
    expect(plan.create?.workoutId).toBe('wk-9');
  });
  it('baseline flag reconciles on kept derived records', () => {
    const workout: WorkoutEntry = {
      id: 'wk-1', date: '2026-12-10', exercises: [{
        name: 'Bench Press',
        sets: [{ weight: 100, reps: 1, unit: 'kg', completed: true, status: 'completed' }],
      }],
    } as never;
    const stale = pr('Bench Press', 100, {
      id: 'derived-1', date: '2026-12-10', notes: 'All-Time 1RM PR', prType: '1rm',
    });
    const plan = planDerivedPRsAfterHistoryChange({
      exerciseNames: ['Bench Press'], prs: [stale], allWorkouts: [workout],
      bodyweightKg: 80, userUnit: 'kg',
    });
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([{
      id: 'derived-1',
      fields: { isBaseline: true, notes: 'Baseline established from first session', workoutId: 'wk-1' },
    }]);
  });
});

describe('FUNC-93 lifter twin honesty', () => {
  const workout = (date: string): WorkoutEntry => ({
    id: date, date, exercises: [{
      name: 'Bench Press',
      sets: [{ weight: 100, reps: 5, unit: 'kg', completed: true, status: 'completed' }],
    }],
  } as never);
  it('<3 sessions is insufficient_data, not rising; lbs step is kg', () => {
    const profile = generateLifterTwinProfile([workout('2026-12-01')], 'lbs');
    const ex = profile.exercises['Bench Press'];
    expect(ex.e1RMTrend).toBe('insufficient_data');
    expect(ex.bestProgressionStepKg).toBe(2.3);
  });
});

describe('FUNC-84/85/86 sync', () => {
  class MockStorage {
    private store = new Map<string, string>();
    getItem(k: string) { return this.store.has(k) ? this.store.get(k)! : null; }
    setItem(k: string, v: string) { this.store.set(k, String(v)); }
    removeItem(k: string) { this.store.delete(k); }
    clear() { this.store.clear(); }
  }
  const storage = new MockStorage();
  (globalThis as never as { localStorage: MockStorage }).localStorage = storage;
  (globalThis as never as { window: unknown }).window = globalThis;
  beforeEach(() => storage.clear());

  it('conflict log is scoped per account', () => {
    recordSyncConflicts(
      [{ slice: 'workouts', id: 'w1', loser: 'local', loserStamp: null, winnerStamp: null }],
      'user-a',
    );
    expect(readSyncConflicts('user-a').map((c) => c.id)).toEqual(['w1']);
    expect(readSyncConflicts('user-b')).toEqual([]);
    // legacy global array is unattributable
    storage.setItem(SYNC_CONFLICTS_KEY, JSON.stringify([
      { slice: 'workouts', id: 'old', loser: 'local', loserStamp: null, winnerStamp: null, at: 'x' },
    ]));
    expect(readSyncConflicts('user-a')).toEqual([]);
  });
  it('lastSyncedAt stored as ISO', () => {
    expect(src('src/lib/supabase/sync.ts')).toContain('this.lastSyncedAt = new Date().toISOString()');
  });
  it('tombstone insert omits deleted_at (server stamps)', () => {
    const sync = src('src/lib/supabase/sync.ts');
    expect(sync).not.toContain('deleted_at: t.deletedAt');
    expect(sync).toContain('FUNC-85: deleted_at is OMITTED');
  });
  it('getUser error-shaped response is a failed check, session-missing is signed out', async () => {
    const failed = await resolveSessionUser({
      auth: { getUser: async () => ({ data: { user: null }, error: { message: 'network down' } }) },
    });
    expect(failed.checkFailed).toBe(true);
    const missing = await resolveSessionUser({
      auth: {
        getUser: async () => ({
          data: { user: null },
          error: { name: 'AuthSessionMissingError', message: 'Auth session missing!' },
        }),
      },
    });
    expect(missing).toEqual({ user: null, checkFailed: false });
  });
});

describe('FUNC-92 dead code removed', () => {
  it('no callers or definitions remain', () => {
    const page = src('src/components/WorkoutPage.tsx');
    expect(page).not.toContain('openBlankLogger');
    expect(page).not.toContain('closeLogger');
    expect(page).not.toContain('handleSaveWorkout');
    expect(src('src/lib/store.ts')).not.toContain('addMultiplePRs');
  });
});

describe('FUNC-94/96/101 meals', () => {
  it('natural-log date captured at save with explicit timeout', () => {
    const meals = src('src/components/MealsPage.tsx');
    expect(meals).toContain('timeoutMs: 20_000');
    expect(meals).not.toContain('const today = getLocalTodayStr();\n    try {');
  });
  it('pinned foods sanitize at store boundaries', () => {
    useStore.setState({ favoriteFoods: [] });
    useStore.getState().addFavoriteFood({
      name: 'Bad', defaultQuantity: -5, unit: 'g',
      calories: -100, proteinG: NaN, carbsG: -1, fatG: 10,
    });
    const fav = useStore.getState().favoriteFoods[0];
    expect(fav.defaultQuantity).toBeUndefined();
    expect([fav.calories, fav.proteinG, fav.carbsG, fav.fatG]).toEqual([0, 0, 0, 10]);
    useStore.getState().updateFavoriteFood(fav.id, { calories: -50 });
    expect(useStore.getState().favoriteFoods[0].calories).toBe(0);
  });
  it('history window compares local days', () => {
    expect(src('src/components/MealsPage.tsx')).toContain('mealDay >= cutoff');
  });
});

describe('FUNC-98/99 share', () => {
  it('recap uses best Big-3, local filename, cancel-safe share', () => {
    const recap = src('src/components/WeeklyRecapModal.tsx');
    expect(recap).toContain('getBigThreeStats(prs)');
    expect(recap).toContain('getLocalTodayStr()}.png');
    expect(recap).toContain("'noopener,noreferrer'");
    expect(recap).toContain("err as { name?: string })?.name === 'AbortError'");
  });
  it('share origin pinned canonical, never window origin', () => {
    expect(CANONICAL_SITE_ORIGIN).toMatch(/^https:\/\//);
    expect(CANONICAL_SITE_ORIGIN).not.toContain('localhost');
    expect(src('src/components/ShareProgramModal.tsx')).not.toContain('window.location.origin');
  });
});

describe('FUNC-100/102 dates + duplicate signature', () => {
  it('invalid start date falls back to local today', () => {
    const def = createFriendChallengeDef({
      id: 'x', title: 'T', metric: 'workouts', target: 5,
      startDate: 'not-a-date', durationDays: 7,
      creatorName: 'A', createdByMe: true,
    });
    expect(def.startDate).toBe(getLocalTodayStr());
  });
  it('new coach note / goal / intensity is not a duplicate', () => {
    const exercises = [{ name: 'Bench Press', targetSets: 3, targetReps: 5 }];
    const existing: PlannedWorkout = {
      id: 'p1', name: 'Plan', exercises, createdAt: '',
      description: programMetaText('old note', undefined), goalTag: 'strength',
    } as PlannedWorkout;
    const base: DecodedProgram = {
      name: 'Plan', exercises, notes: 'old note', goalTag: 'strength',
    };
    expect(findDuplicateProgram([existing], base)?.id).toBe('p1');
    expect(findDuplicateProgram([existing], { ...base, notes: 'new note' })).toBeUndefined();
    expect(findDuplicateProgram([existing], { ...base, goalTag: 'size' })).toBeUndefined();
    expect(findDuplicateProgram([existing], { ...base, intensityMode: 'percent' })).toBeUndefined();
    expect(src('src/components/ImportProgramModal.tsx')).toContain('programMetaText(program.notes');
  });
});

describe('i18n parity for new keys', () => {
  it('en/hi both carry batch12a keys', () => {
    for (const key of [
      'settings.lastSyncedAt', 'plates.belowBar', 'prs.requiredAdded',
      'prs.maxLevel', 'recap.shareFailed',
    ] as const) {
      expect(en[key]).toBeTruthy();
      expect(hi[key]).toBeTruthy();
    }
  });
});
