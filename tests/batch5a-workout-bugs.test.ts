import { describe, it, expect, beforeEach } from 'vitest';
import {
  useStore,
  draftHasLoggedWork,
  draftNeedsReplaceConfirm,
  draftExercisesHaveMeaningfulContent,
} from '@/lib/store';
import { adaptWorkoutForConstraints } from '@/lib/lifter-twin';
import { computeSessionBest, replayExerciseOutcomes } from '@/lib/pr-reevaluation';
import type { ActiveWorkoutDraft, PlannedWorkout, WorkoutEntry, WorkoutExercise, WorkoutSet } from '@/lib/types';

// Batch 5a: FUNC-11 Adapt immutability, FUNC-13 pause/autosave,
// FUNC-14 draft replace guard, FUNC-21 rep-PR past-only,
// FUNC-24 aggregate PR evaluation inputs, FUNC-25 addWorkout
// boundary, FUNC-32 shared-plan schedule opt-in.

const set = (partial: Partial<WorkoutSet>): WorkoutSet => ({
  weight: 60,
  reps: 8,
  unit: 'kg',
  completed: false,
  ...partial,
});
const done = (partial: Partial<WorkoutSet> = {}): WorkoutSet =>
  set({ completed: true, status: 'completed', ...partial });

describe('FUNC-11 Adapt never deletes or rewrites logged work', () => {
  it('time mode keeps completed sets beyond the cap and drops only pending', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [done({ weight: 80 }), done({ weight: 80 }), done({ weight: 75 }), done({ weight: 70 }), set({}), set({})],
      },
      { name: 'Curl', sets: [set({}), set({}), set({}), set({})] },
      { name: 'Row', sets: [set({}), set({})] },
      { name: 'Fly', sets: [done({ weight: 20 })] },
    ];
    const { adaptedExercises, estimatedMinutes, changesSummary } = adaptWorkoutForConstraints(exercises, {
      type: 'time',
      availableMinutes: 30,
    });
    // FUNC-53 replaced the fixed caps with estimate-driven trimming
    // from the lowest-priority end: accessories trim to their floor
    // first, then primary pending sets, until the estimate fits.
    // The FUNC-11 invariant is unchanged and asserted exactly: all
    // 4 logged bench sets survive verbatim, only pending sets drop.
    expect(adaptedExercises[0].sets.filter((s) => s.completed).map((s) => s.weight))
      .toEqual([80, 80, 75, 70]);
    expect(adaptedExercises[0].sets).toHaveLength(5); // 4 logged + 1 pending kept
    expect(adaptedExercises.map((e) => [e.name, e.sets.length])).toEqual([
      ['Bench Press', 5],
      ['Curl', 1],
      ['Row', 1],
      ['Fly', 1],
    ]);
    // The estimate now honestly fits the limit it claims.
    expect(estimatedMinutes).toBeLessThanOrEqual(30);
    expect(changesSummary.join(' ')).toMatch(/fit within ~30m/);
    // Last exercise has logged work: not dropped.
    expect(adaptedExercises.map((e) => e.name)).toContain('Fly');
    expect(adaptedExercises[3].sets[0]).toMatchObject({ completed: true, weight: 20 });
  });

  it('readiness mode does not rewrite logged RPE or fabricate absent RPE', () => {
    const exercises: WorkoutExercise[] = [
      { name: 'Squat', sets: [done({ rpe: 9.5 }), set({ rpe: 9 }), set({ rpe: undefined })] },
      { name: 'Leg Press', sets: [done({ rpe: 9 }), done({ rpe: 8.5 }), set({ rpe: 9 })] },
    ];
    const { adaptedExercises } = adaptWorkoutForConstraints(exercises, { type: 'readiness' });
    expect(adaptedExercises[0].sets[0].rpe).toBe(9.5);
    expect(adaptedExercises[0].sets[1].rpe).toBe(7.5);
    expect(adaptedExercises[0].sets[2].rpe).toBeUndefined();
    // Secondary exercise: logged sets kept, pending trimmed.
    expect(adaptedExercises[1].sets).toHaveLength(2);
    expect(adaptedExercises[1].sets.map((s) => s.rpe)).toEqual([9, 8.5]);
  });

  it('equipment swap keeps logged sets under the original movement', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [done({ weight: 80, reps: 5 }), done({ weight: 80, reps: 5 }), set({ weight: 80 }), set({ weight: 80 })],
      },
    ];
    // FUNC-53: only authored substitutes swap ('Dumbbell Press' is
    // the authored Bench Press swap; an unknown name is a no-op —
    // pinned in batch11a-workout). The FUNC-11 split invariant
    // below is unchanged.
    const { adaptedExercises } = adaptWorkoutForConstraints(exercises, {
      type: 'equipment',
      targetExerciseName: 'Bench Press',
      substituteExerciseName: 'Dumbbell Press',
    });
    expect(adaptedExercises[0].name).toBe('Bench Press');
    expect(adaptedExercises[0].sets).toHaveLength(2);
    expect(adaptedExercises[0].sets.every((s) => s.completed && s.weight === 80)).toBe(true);
    expect(adaptedExercises[1].name).toBe('Dumbbell Press');
    expect(adaptedExercises[1].sets).toHaveLength(2);
    expect(adaptedExercises[1].sets.every((s) => !s.completed)).toBe(true);
  });

  it('equipment swap on a fully logged exercise changes nothing', () => {
    const exercises: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [done({}), done({})] },
    ];
    // Authored substitute (FUNC-53) so the fully-logged guard —
    // not the unknown-substitute no-op — is what stops the swap.
    const { adaptedExercises } = adaptWorkoutForConstraints(exercises, {
      type: 'equipment',
      targetExerciseName: 'Bench Press',
      substituteExerciseName: 'Dumbbell Press',
    });
    expect(adaptedExercises).toHaveLength(1);
    expect(adaptedExercises[0].name).toBe('Bench Press');
  });
});

describe('FUNC-13/14 draft intent + replace guard', () => {
  const draft = (partial: Partial<ActiveWorkoutDraft>): ActiveWorkoutDraft => ({
    date: '2026-12-14',
    exercises: [{ name: 'Bench Press', sets: [done({})] }],
    savedAt: new Date().toISOString(),
    ...partial,
  });

  it('logged work detection uses draft semantics', () => {
    expect(draftHasLoggedWork(draft({}))).toBe(true);
    expect(
      draftHasLoggedWork(
        draft({ exercises: [{ name: 'Bench Press', sets: [set({ reps: 8 })] }] }),
      ),
    ).toBe(false);
    expect(draftHasLoggedWork(null)).toBe(false);
  });

  it('replace confirm only for logged work from a different plan', () => {
    const d = draft({ planId: 'plan-a', startedFromPlanId: 'plan-a' });
    expect(draftNeedsReplaceConfirm(d, 'plan-b')).toBe(true);
    expect(draftNeedsReplaceConfirm(d, 'plan-a')).toBe(false);
    expect(draftNeedsReplaceConfirm(d, null)).toBe(true);
    const empty = draft({
      planId: 'plan-a',
      exercises: [{ name: 'Bench Press', sets: [set({})] }],
    });
    expect(draftNeedsReplaceConfirm(empty, 'plan-b')).toBe(false);
  });

  it('meaningful content: pristine template no, pre-first-set edit yes', () => {
    const template: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [set({ weight: 60, reps: 8, rpe: 8, prescribedWeight: 60, prescribedReps: 8, prescribedRpe: 8 })],
      },
    ];
    expect(draftExercisesHaveMeaningfulContent(template)).toBe(false);
    const edited: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [set({ weight: 65, reps: 8, rpe: 8, prescribedWeight: 60, prescribedReps: 8, prescribedRpe: 8 })],
      },
    ];
    expect(draftExercisesHaveMeaningfulContent(edited)).toBe(true);
    const uncompleted: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [set({ weight: 60, prescribedWeight: 60 })] },
    ];
    expect(draftExercisesHaveMeaningfulContent(uncompleted)).toBe(false);
  });
});

describe('FUNC-21 rep-PR detection is past-only', () => {
  const wk = (id: string, date: string, reps: number): WorkoutEntry => ({
    id,
    date,
    exercises: [{ name: 'Bench Press', sets: [done({ weight: 60, reps })] }],
  });

  it('computeSessionBest ignores future sessions when sessionDate given', () => {
    const history = [wk('past', '2026-12-01', 8), wk('future', '2026-12-20', 12)];
    const best = computeSessionBest(
      'Bench Press',
      [done({ weight: 60, reps: 10 })],
      history,
      80,
      '2026-12-10',
    );
    expect(best.bestRepPR?.prevReps).toBe(8);
    expect(best.bestRepPR?.reps).toBe(10);
  });

  it('replay keeps an earlier rep PR even when a later session beats it', () => {
    const outcomes = replayExerciseOutcomes({
      exerciseName: 'Bench Press',
      prs: [],
      allWorkouts: [wk('a', '2026-12-01', 8), wk('b', '2026-12-08', 10), wk('c', '2026-12-15', 12)],
      bodyweightKg: 80,
    });
    const dates = outcomes.map((o) => o.date);
    expect(dates).toContain('2026-12-08');
  });
});

describe('FUNC-25 addWorkout boundary', () => {
  beforeEach(() => {
    useStore.getState().clearAllData({ convergeOnly: true });
  });

  const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  it('duplicate ID is a true no-op (no XP side effect)', () => {
    const entry: WorkoutEntry = {
      id: 'wk-dup',
      date: today(),
      exercises: [{ name: 'Bench Press', sets: [done({})] }],
    };
    useStore.getState().addWorkout(entry);
    const xpAfterFirst = JSON.stringify(useStore.getState().xp);
    const countAfterFirst = useStore.getState().workouts.length;
    useStore.getState().addWorkout(entry);
    expect(useStore.getState().workouts.length).toBe(countAfterFirst);
    expect(JSON.stringify(useStore.getState().xp)).toBe(xpAfterFirst);
  });

  it('sanitizes negative/Infinity weight, fractional reps, RPE range, bad unit, null exercise', () => {
    const entry = {
      id: 'wk-sanitize',
      date: today(),
      exercises: [
        null,
        { name: '  ', sets: [done({})] },
        {
          name: 'Bench Press',
          sets: [
            { weight: -50, reps: 8.7, unit: 'stone', rpe: 99, completed: true, status: 'completed' },
            { weight: Infinity, reps: NaN, unit: 'lbs', rpe: -3, completed: true, status: 'completed' },
          ],
        },
      ],
    } as unknown as WorkoutEntry;
    useStore.getState().addWorkout(entry);
    const saved = useStore.getState().workouts.find((w) => w.id === 'wk-sanitize');
    expect(saved).toBeDefined();
    expect(saved!.exercises).toHaveLength(1);
    const [s1, s2] = saved!.exercises[0].sets;
    expect(s1.weight).toBeUndefined();
    expect(s1.reps).toBe(8);
    expect(s1.unit).toBe('kg');
    expect(s1.rpe).toBe(10);
    expect(s2.weight).toBeUndefined();
    expect(s2.reps).toBe(0);
    expect(s2.unit).toBe('lbs');
    expect(s2.rpe).toBe(1);
  });

  it('invalid date and missing id are rejected without side effects', () => {
    const before = useStore.getState().workouts.length;
    useStore.getState().addWorkout({
      id: 'wk-bad-date',
      date: 'not-a-date',
      exercises: [{ name: 'Bench Press', sets: [done({})] }],
    });
    useStore.getState().addWorkout({
      date: today(),
      exercises: [{ name: 'Bench Press', sets: [done({})] }],
    } as WorkoutEntry);
    expect(useStore.getState().workouts.length).toBe(before);
  });

  it('retrospective log does not overwrite the current training decision', () => {
    const entry: WorkoutEntry = {
      id: 'wk-today',
      date: today(),
      exercises: [{ name: 'Bench Press', sets: [done({ weight: 80, reps: 5, rpe: 8 })] }],
    };
    useStore.getState().addWorkout(entry);
    const decisionAfterToday = useStore.getState().trainingDecisions['Bench Press'];
    const past = new Date();
    past.setDate(past.getDate() - 7);
    const pastStr = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`;
    useStore.getState().addWorkout({
      id: 'wk-past',
      date: pastStr,
      exercises: [{ name: 'Bench Press', sets: [done({ weight: 40, reps: 5, rpe: 6 })] }],
    });
    // Decision object identity preserved: retrospective entry did not
    // regenerate/overwrite it.
    expect(useStore.getState().trainingDecisions['Bench Press']).toBe(decisionAfterToday);
  });
});

describe('FUNC-32 addPlannedWorkout schedule opt-in', () => {
  beforeEach(() => {
    useStore.getState().clearAllData({ convergeOnly: true });
  });

  const plan = (id: string, name: string): PlannedWorkout => ({
    id,
    name,
    createdAt: new Date().toISOString(),
    exercises: [{ name: 'Bench Press', targetSets: 3, targetReps: 8 }],
  });

  it('import-only does not touch the weekly schedule', () => {
    useStore.getState().addPlannedWorkout(plan('plan-mine', 'My Plan'), { scheduleToday: true });
    const scheduleBefore = JSON.stringify(useStore.getState().weeklySchedule);
    useStore.getState().addPlannedWorkout(plan('plan-shared', 'Shared Plan'));
    expect(JSON.stringify(useStore.getState().weeklySchedule)).toBe(scheduleBefore);
    expect(useStore.getState().plannedWorkouts.some((p) => p.id === 'plan-shared')).toBe(true);
  });

  it('scheduleToday explicitly replaces today', () => {
    useStore.getState().addPlannedWorkout(plan('plan-a', 'Plan A'), { scheduleToday: true });
    useStore.getState().addPlannedWorkout(plan('plan-b', 'Plan B'), { scheduleToday: true });
    const sched = useStore.getState().weeklySchedule;
    const todayEntry = Object.values(sched || {}).find(
      (d) => d && (d as { workoutPlanId?: string }).workoutPlanId === 'plan-b',
    );
    expect(todayEntry).toBeDefined();
  });
});
