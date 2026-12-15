import { describe, it, expect } from 'vitest';
import {
  finalizeWorkoutSet,
  finalizeWorkoutExercises,
  createWorkoutExercisesFromPlan,
  getWorkingSetWeight,
  prefillUnsetSetsFromHistory,
  sanitizeActiveWorkoutExercises,
  renameActiveExercise,
  getLastExercisePerformance,
} from '../src/lib/workout-engine';
import {
  calculateSetEffortDrift,
  generateTrainingDecision,
  getExerciseHistorySessions,
  adaptWorkoutForConstraints,
  estimateAdaptedMinutes,
} from '../src/lib/lifter-twin';
import { calculateExerciseAdherence } from '../src/lib/workout-adherence';
import { prunePolicyDecisionRecords } from '../src/lib/training-decision-policy';
import type { WorkoutEntry, WorkoutExercise, WorkoutSet } from '../src/lib/types';

const set = (p: Partial<WorkoutSet>): WorkoutSet =>
  ({ reps: 8, unit: 'kg', status: 'pending', ...p }) as WorkoutSet;
const done = (p: Partial<WorkoutSet>): WorkoutSet =>
  set({ status: 'completed', completed: true, ...p });

describe('FUNC-62 finalize clamps + meaningful', () => {
  it('Infinity weight is unrecorded, not 0; RPE/prescription clamp', () => {
    const f = finalizeWorkoutSet(done({
      weight: Infinity, rpe: 99,
      prescribedWeight: -50, prescribedReps: 9999, prescribedRpe: Infinity, prescribedUnit: 'kg',
    }));
    expect(f.weight).toBeUndefined();
    expect(f.rpe).toBe(10);
    expect(f.prescribedWeight).toBe(0);
    expect(f.prescribedReps).toBe(100);
    expect(f.prescribedRpe).toBeUndefined();
  });
  it('prescribed-unattempted alone is not meaningful; skipped is', () => {
    const planned: WorkoutExercise[] = [{
      name: 'Squat',
      sets: [set({ weight: 100, reps: 5, prescribedWeight: 100, prescribedReps: 5 })],
    }];
    expect(finalizeWorkoutExercises(planned).hasMeaningfulData).toBe(false);
    const skipped: WorkoutExercise[] = [{
      name: 'Squat', sets: [set({ status: 'skipped', prescribedWeight: 100 })],
    }];
    expect(finalizeWorkoutExercises(skipped).hasMeaningfulData).toBe(true);
  });
  it('plan targets sanitize NaN/negative/Infinity', () => {
    const [ex] = createWorkoutExercisesFromPlan({
      id: 'p1', name: 'P',
      exercises: [{ name: 'Bench Press', targetSets: NaN, targetReps: -3, targetWeight: Infinity, targetRpe: 99, targetUnit: 'kg' }],
    } as any);
    expect(ex.sets).toHaveLength(1);
    expect(ex.sets[0].weight).toBeUndefined();
    expect(ex.sets[0].prescribedWeight).toBeUndefined();
    expect(ex.sets[0].reps).toBe(1);
    expect(ex.sets[0].rpe).toBe(10);
  });
});

describe('FUNC-50 warm-up weight + adherence denominator', () => {
  it('max non-warmup set, converted to target unit', () => {
    const sets = [
      done({ weight: 20, isWarmup: true }),
      done({ weight: 60 }),
      done({ weight: 220, unit: 'lbs' }), // ~99.8kg
    ];
    expect(getWorkingSetWeight(sets, 'kg')).toBeCloseTo(99.8, 0);
    expect(getWorkingSetWeight([done({ weight: 20, isWarmup: true })], 'kg')).toBeNull();
  });
  it('warm-ups excluded from adherence counts', () => {
    const summary = calculateExerciseAdherence({
      name: 'Bench Press',
      sets: [
        done({ weight: 20, isWarmup: true, prescribedWeight: 20, prescribedReps: 8, prescribedUnit: 'kg' }),
        done({ weight: 80, prescribedWeight: 80, prescribedReps: 8, prescribedUnit: 'kg' }),
      ],
    });
    expect(summary.totalPrescribedSets).toBe(1);
    expect(summary.completedPrescribedSets).toBe(1);
  });
});

describe('FUNC-49 sanitize resume + prefill cleared', () => {
  it('sanitizes Infinity/negative/invalid unit/status, keeps blank name', () => {
    const [ex] = sanitizeActiveWorkoutExercises([{
      name: '  ',
      sets: [set({ weight: Infinity, reps: -5, rpe: 42, unit: 'stone' as any, status: 'bogus' as any })],
    }], 'lbs');
    expect(ex.name).toBe('');
    expect(ex.sets[0].weight).toBeUndefined();
    expect(ex.sets[0].reps).toBe(0);
    expect(ex.sets[0].rpe).toBe(10);
    expect(ex.sets[0].unit).toBe('lbs');
    expect(ex.sets[0].status).toBe('pending');
  });
  it('prefill does not resurrect a cleared weight', () => {
    const out = prefillUnsetSetsFromHistory(
      [set({ weight: undefined, weightCleared: true }), set({ weight: undefined })],
      [done({ weight: 80 }), done({ weight: 80 })]
    );
    expect(out[0].weight).toBeUndefined();
    expect(out[1].weight).toBe(80);
  });
});

describe('FUNC-47 rename split', () => {
  it('completed sets stay under old name; pending move stripped', () => {
    const exercises: WorkoutExercise[] = [{
      name: 'Bench Press', planExerciseId: 'pe1', appliedDecisionId: 'd1', reportsPain: true,
      sets: [
        done({ weight: 80, prescribedWeight: 80, appliedDecisionId: 'd1' }),
        set({ weight: 80, prescribedWeight: 80, appliedDecisionId: 'd1' }),
      ],
    }];
    const out = renameActiveExercise(exercises, 0, 'Squat');
    expect(out).toHaveLength(2);
    expect(out[0].name).toBe('Bench Press');
    expect(out[0].sets).toHaveLength(1);
    expect(out[0].planExerciseId).toBe('pe1');
    expect(out[1].name).toBe('Squat');
    expect(out[1].planExerciseId).toBeUndefined();
    expect(out[1].appliedDecisionId).toBeUndefined();
    expect(out[1].reportsPain).toBeUndefined();
    expect(out[1].sets[0].prescribedWeight).toBeUndefined();
    expect(out[1].sets[0].appliedDecisionId).toBeUndefined();
  });
  it('pain swap preserves attribution to the original', () => {
    const out = renameActiveExercise([{
      name: 'Bench Press', reportsPain: true, painfulExerciseName: 'Bench Press',
      sets: [set({ weight: 80 })],
    }], 0, 'Dumbbell Press', { preservePainAttribution: true });
    expect(out[0].name).toBe('Dumbbell Press');
    expect(out[0].painfulExerciseName).toBe('Bench Press');
    expect(out[0].reportsPain).toBe(true);
  });
});

describe('FUNC-52 evidence honesty', () => {
  it('missing RPE is unknown, not 8; warm-ups excluded', () => {
    const drift = calculateSetEffortDrift([
      done({ weight: 20, rpe: 10, isWarmup: true }),
      done({ weight: 80 }), done({ weight: 80 }),
    ]);
    expect(drift.hasRpeData).toBe(false);
    expect(drift.averageRpe).toBe(0);
    expect(drift.hasEffortSpike).toBe(false);
  });
  it('no overload decision from unrecorded RPE', () => {
    const workouts: WorkoutEntry[] = [1, 2].map((i) => ({
      id: `w${i}`, date: `2026-12-0${i}`,
      exercises: [{ name: 'Bench Press', sets: [done({ weight: 80, reps: 8 }), done({ weight: 80, reps: 8 })] }],
    }));
    const decision = generateTrainingDecision('Bench Press', workouts, 'kg');
    expect(decision?.reasonType).not.toBe('progressive_overload');
    expect(decision?.previousPerformance.rpe).toBeUndefined();
  });
  it('exact-name history only; warm-ups out of evidence', () => {
    const workouts: WorkoutEntry[] = [{
      id: 'w1', date: '2026-12-01',
      exercises: [
        { name: 'Incline Bench Press', sets: [done({ weight: 60 })] },
        { name: 'Bench Press', sets: [done({ weight: 20, isWarmup: true }), done({ weight: 80 })] },
      ],
    }];
    expect(getLastExercisePerformance('Bench Press', workouts, 'kg')?.bestWeight).toBe(80);
    expect(getLastExercisePerformance('Bench', workouts, 'kg')).toBeNull();
    const sessions = getExerciseHistorySessions('Bench Press', workouts, 'kg');
    expect(sessions[0].sets).toHaveLength(1);
  });
  it('policy records prune to cap, pending kept', () => {
    const records: Record<string, any> = {};
    for (let i = 0; i < 250; i++) {
      records[`d${i}`] = { id: `d${i}`, status: i === 0 ? 'pending' : 'accepted', createdAt: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:${String(i % 60).padStart(2, '0')}Z` };
    }
    const pruned = prunePolicyDecisionRecords(records, 200);
    expect(Object.keys(pruned)).toHaveLength(200);
    expect(pruned['d0']).toBeDefined();
  });
});

describe('FUNC-53 adapt honesty', () => {
  const session: WorkoutExercise[] = [
    { name: 'Bench Press', sets: [set({ weight: 80 }), set({ weight: 80 }), set({ weight: 80 }), set({ weight: 80 })] },
    { name: 'Lateral Raise', sets: [set({ weight: 10 }), set({ weight: 10 }), set({ weight: 10 })] },
    { name: 'Tricep Pushdown', sets: [set({ weight: 30 }), set({ weight: 30 }), set({ weight: 30 })] },
  ];
  it('time trim fits the estimate or says it cannot; no floored saving', () => {
    const out = adaptWorkoutForConstraints(session, { type: 'time', availableMinutes: 20 } as any, 'kg');
    expect(out.estimatedMinutes).toBe(estimateAdaptedMinutes(out.adaptedExercises));
    expect(out.timeSavedMinutes).toBe(Math.max(0, estimateAdaptedMinutes(session) - out.estimatedMinutes));
    if (out.estimatedMinutes > 20) {
      expect(out.changesSummary.join(' ')).toMatch(/still above/);
    }
  });
  it('already-short session: nothing saved, no fake floor', () => {
    const short: WorkoutExercise[] = [{ name: 'Lateral Raise', sets: [set({ weight: 10 })] }];
    const out = adaptWorkoutForConstraints(short, { type: 'time', availableMinutes: 45 } as any, 'kg');
    expect(out.timeSavedMinutes).toBe(0);
    expect(out.changed).toBe(false);
  });
  it('unknown substitute / unknown target change nothing', () => {
    const unknownSub = adaptWorkoutForConstraints(session,
      { type: 'equipment', targetExerciseName: 'Bench Press', substituteExerciseName: 'Zercher Squat' } as any, 'kg');
    expect(unknownSub.changed).toBe(false);
    const unknownTarget = adaptWorkoutForConstraints(session,
      { type: 'equipment', targetExerciseName: 'Deadlift' } as any, 'kg');
    expect(unknownTarget.changed).toBe(false);
  });
  it('dumbbell floor never exceeds half the original total', () => {
    const light: WorkoutExercise[] = [{ name: 'Bench Press', sets: [set({ weight: 20 }), set({ weight: 20 })] }];
    const out = adaptWorkoutForConstraints(light,
      { type: 'equipment', targetExerciseName: 'Bench Press', substituteExerciseName: 'Dumbbell Press' } as any, 'kg');
    expect(out.changed).toBe(true);
    expect(out.adaptedExercises[0].sets[0].weight).toBeLessThanOrEqual(10);
  });
});
