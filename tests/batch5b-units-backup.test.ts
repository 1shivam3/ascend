import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useStore } from '@/lib/store';
import { generateTrainingDecision } from '@/lib/lifter-twin';
import {
  getNextSessionTarget,
  prefillUnsetSetsFromHistory,
  getLastExercisePerformance,
} from '@/lib/workout-engine';
import {
  exportFullBackupJSON,
  isEmptyBackup,
  buildFullBackup,
  restoreBackupSideData,
  getCustomBarcodes,
  saveCustomBarcode,
} from '@/lib/storage';
import { computeSessionBest, gateSessionOutcome } from '@/lib/pr-reevaluation';
import type { WorkoutEntry, WorkoutSet } from '@/lib/types';

// Batch 5b (lead cluster): FUNC-17 decision units, FUNC-18 fatigue
// floor, FUNC-19 next-target/prefill/last-performance units,
// FUNC-26 live-state export + empty guard, FUNC-28 lossless
// backup round trip.

class MockStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] || null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
}
const mockStorage = new MockStorage();

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.clear();
  Object.defineProperty(global, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(global, 'window', {
    value: { localStorage: mockStorage },
    writable: true,
    configurable: true,
  });
  useStore.getState().clearAllData({ convergeOnly: true });
  mockStorage.clear();
});

const done = (partial: Partial<WorkoutSet> = {}): WorkoutSet => ({
  weight: 60,
  reps: 8,
  unit: 'kg',
  completed: true,
  status: 'completed',
  ...partial,
});

const workout = (
  date: string,
  exerciseName: string,
  sets: WorkoutSet[]
): WorkoutEntry =>
  ({
    id: `w-${date}-${exerciseName}`,
    date,
    name: 'Session',
    exercises: [{ name: exerciseName, sets }],
  }) as WorkoutEntry;

describe('FUNC-18 fatigue reduction never prescribes heavier', () => {
  it('lateral raise 5kg at RPE 9.5 reduces, never jumps to 20kg barbell floor', () => {
    const history = [
      workout('2026-12-01', 'Lateral Raise', [
        done({ weight: 5, reps: 12, rpe: 9.5 }),
        done({ weight: 5, reps: 11, rpe: 9.5 }),
      ]),
    ];
    const d = generateTrainingDecision('Lateral Raise', history, 'kg');
    expect(d).not.toBeNull();
    expect(d!.reasonType).toBe('exceeded_rpe');
    expect(d!.nextPrescription.weight).toBeLessThanOrEqual(5);
    expect(d!.nextPrescription.weight).toBeGreaterThanOrEqual(0);
    expect(d!.deltaKg).toBeLessThanOrEqual(0);
  });

  it('pull-ups with 0 added load never get +20kg prescribed', () => {
    const history = [
      workout('2026-12-01', 'Pull-ups', [
        done({ weight: 0, reps: 8, rpe: 9.5 }),
        done({ weight: 0, reps: 7, rpe: 9.5 }),
      ]),
    ];
    const d = generateTrainingDecision('Pull-ups', history, 'kg');
    expect(d).not.toBeNull();
    expect(d!.nextPrescription.weight).toBe(0);
  });

  it('barbell bench above bar weight still floors at the empty bar', () => {
    const history = [
      workout('2026-12-01', 'Bench Press', [
        done({ weight: 22.5, reps: 5, rpe: 9.5 }),
        done({ weight: 22.5, reps: 5, rpe: 9.5 }),
      ]),
    ];
    const d = generateTrainingDecision('Bench Press', history, 'kg');
    expect(d).not.toBeNull();
    expect(d!.nextPrescription.weight).toBe(20);
  });

  it('lbs dumbbell work reduces in lbs, floor 0 not 45', () => {
    const history = [
      workout('2026-12-01', 'Dumbbell Curl', [
        done({ weight: 15, reps: 12, rpe: 9.5, unit: 'lbs' }),
        done({ weight: 15, reps: 11, rpe: 9.5, unit: 'lbs' }),
      ]),
    ];
    const d = generateTrainingDecision('Dumbbell Curl', history, 'lbs');
    expect(d).not.toBeNull();
    expect(d!.nextPrescription.weight).toBeLessThanOrEqual(15);
    expect(d!.unit).toBe('lbs');
  });
});

describe('FUNC-17 TrainingDecision carries its unit; deltaKg is true kg', () => {
  it('lbs overload decision: unit=lbs, deltaKg is the kg value of +5 lbs', () => {
    const history = [
      workout('2026-12-01', 'Bench Press', [
        done({ weight: 135, reps: 5, rpe: 7, unit: 'lbs' }),
        done({ weight: 135, reps: 5, rpe: 7, unit: 'lbs' }),
      ]),
      workout('2026-12-03', 'Bench Press', [
        done({ weight: 135, reps: 5, rpe: 7, unit: 'lbs' }),
        done({ weight: 135, reps: 5, rpe: 7, unit: 'lbs' }),
      ]),
    ];
    const d = generateTrainingDecision('Bench Press', history, 'lbs');
    expect(d).not.toBeNull();
    expect(d!.unit).toBe('lbs');
    expect(d!.nextPrescription.weight).toBe(140);
    // +5 lbs = +2.3 kg, NOT +5 "kg".
    expect(d!.deltaKg).toBe(2.3);
  });

  it('kg decision: unit=kg, deltaKg equals the kg step', () => {
    const history = [
      workout('2026-12-01', 'Squat', [done({ weight: 100, reps: 5, rpe: 7 })]),
      workout('2026-12-03', 'Squat', [done({ weight: 100, reps: 5, rpe: 7 })]),
    ];
    const d = generateTrainingDecision('Squat', history, 'kg');
    expect(d!.unit).toBe('kg');
    expect(d!.deltaKg).toBe(2.5);
  });

  it('ledger top set compares in canonical kg (60kg beats 100lbs)', () => {
    // Seed a pending decision, then log a mixed-unit session:
    // 100 lbs (45.4 kg) x 5 and 60 kg x 3. Raw comparison picks
    // 100; canonical picks the 60 kg set.
    const history = [
      workout('2026-12-01', 'Bench Press', [done({ weight: 55, reps: 5, rpe: 7 })]),
      workout('2026-12-03', 'Bench Press', [done({ weight: 55, reps: 5, rpe: 7 })]),
    ];
    // Pin the decision date before the logged session: the FUNC-25
    // guard (Batch 5a) correctly refuses to evaluate a decision
    // against a session that predates it, and generateTrainingDecision
    // stamps the real current date.
    const decision = {
      ...generateTrainingDecision('Bench Press', history, 'kg')!,
      date: '2026-12-04',
    };
    useStore.setState({
      profile: {
        id: 'p1',
        name: 'Test',
        gender: 'male',
        bodyweightKg: 80,
        bodyweightLbs: 176,
        unit: 'kg',
      } as any,
      workouts: history,
      trainingDecisions: { 'Bench Press': decision },
      decisionsLedgerHistory: [decision],
    });
    useStore.getState().addWorkout(
      workout('2026-12-05', 'Bench Press', [
        done({ weight: 100, reps: 5, rpe: 8, unit: 'lbs' }),
        done({ weight: 60, reps: 3, rpe: 8, unit: 'kg' }),
      ])
    );
    const evaluated = useStore
      .getState()
      .decisionsLedgerHistory.find((d) => d.id === decision.id);
    expect(evaluated?.actualExecution?.weight).toBe(60);
    expect(evaluated?.actualExecution?.reps).toBe(3);
  });
});

describe('FUNC-19 next-target / prefill / last-performance units', () => {
  it('mixed-unit sets: 100lbs x5 + 60kg x8 in kg profile targets from the 60kg set', () => {
    const target = getNextSessionTarget(
      'Bench Press',
      [
        { weight: 100, reps: 5, rpe: 8, unit: 'lbs' },
        { weight: 60, reps: 8, rpe: 8, unit: 'kg' },
      ],
      'kg'
    );
    expect(target).not.toBeNull();
    // Top set is 60kg (100lbs = 45.4kg); reps come from that set.
    expect(target!.weight).toBe(60);
    expect(target!.reps).toBe(9); // add_rep at RPE 8
    expect(target!.summaryText).toContain('60kg');
  });

  it('warm-up sets never drive the target', () => {
    const target = getNextSessionTarget(
      'Bench Press',
      [
        { weight: 40, reps: 12, rpe: 5, unit: 'kg', isWarmup: true },
        { weight: 80, reps: 5, rpe: 8, unit: 'kg' },
      ],
      'kg'
    );
    expect(target!.weight).toBe(80);
    expect(target!.sets).toBe(1);
  });

  it('lbs profile: kg history converted, step is 5 lbs', () => {
    const target = getNextSessionTarget(
      'Bench Press',
      [{ weight: 60, reps: 5, rpe: 7, unit: 'kg' }],
      'lbs'
    );
    // 60kg = 132.3 lbs; progress +5 -> 137.3
    expect(target!.weight).toBe(137.3);
    expect(target!.unit).toBe('lbs');
  });

  it('prefill converts history weight into the target set unit, reps from same set', () => {
    const fresh: WorkoutSet[] = [
      { weight: undefined, reps: 6, unit: 'kg', completed: false } as WorkoutSet,
      { weight: undefined, reps: 0, unit: 'kg', completed: false } as WorkoutSet,
    ];
    const last: WorkoutSet[] = [
      done({ weight: 100, reps: 5, unit: 'lbs' }),
      done({ weight: 100, reps: 5, unit: 'lbs' }),
    ];
    const out = prefillUnsetSetsFromHistory(fresh, last);
    expect(out[0].weight).toBe(45.4); // 100 lbs in kg, not raw 100
    // Reps inherit from the SAME history set (P0-1 prefill contract);
    // FUNC-19's same-set rule is about not combining across sets.
    expect(out[0].reps).toBe(5);
    expect(out[1].reps).toBe(5);
  });

  it('last performance honors the requested unit', () => {
    const history = [
      workout('2026-12-01', 'Bench Press', [
        done({ weight: 100, reps: 5, unit: 'lbs' }),
      ]),
    ];
    const kg = getLastExercisePerformance('Bench Press', history, 'kg');
    expect(kg!.bestWeight).toBe(45.4);
    expect(kg!.summary).toContain('45.4kg');
    const lbs = getLastExercisePerformance('Bench Press', history, 'lbs');
    expect(lbs!.bestWeight).toBe(100);
    expect(lbs!.summary).toContain('100lbs');
  });
});

describe('FUNC-26 export reads live state; empty backup is an error', () => {
  it('live state wins over a stale persisted blob', () => {
    mockStorage.setItem(
      'ascend_store',
      JSON.stringify({
        state: { workouts: [{ id: 'stale', date: '2026-01-01', name: 'Old', exercises: [] }] },
        version: 4,
      })
    );
    const live = {
      profile: { id: 'p1', name: 'Live' },
      workouts: [{ id: 'live-1', date: '2026-12-10', name: 'Live', exercises: [] }],
      meals: [],
      prs: [],
    };
    const json = exportFullBackupJSON(live as any);
    expect(json).not.toBeNull();
    const parsed = JSON.parse(json!);
    expect(parsed.workouts[0].id).toBe('live-1');
    expect(parsed.profile.name).toBe('Live');
  });

  it('empty state returns null instead of a near-empty success file', () => {
    expect(
      exportFullBackupJSON({ profile: null, workouts: [], meals: [], prs: [] } as any)
    ).toBeNull();
    expect(isEmptyBackup(buildFullBackup({}))).toBe(true);
    expect(
      isEmptyBackup(buildFullBackup({ prs: [{ id: 'x' }] } as any))
    ).toBe(false);
  });

  it('corrupt persisted blob with no live state returns null, not {}', () => {
    mockStorage.setItem('ascend_store', 'corrupt{{{');
    expect(exportFullBackupJSON()).toBeNull();
  });
});

describe('FUNC-28 backup round trip is lossless', () => {
  it('export -> wipe -> import restores coach, barcodes, DOB, avatar, draft, stamps', () => {
    const profile = {
      id: 'p1',
      name: 'Round Trip',
      gender: 'female',
      bodyweightKg: 62,
      bodyweightLbs: 136.7,
      heightCm: 165,
      age: 29,
      dateOfBirth: '1997-04-12',
      bodyweightSource: 'user',
      heightSource: 'default',
      avatar: 'data:image/png;base64,iVBORw0KGgo=',
      unit: 'kg',
      dietPreference: 'vegetarian',
      goals: ['build_muscle'],
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const coach = {
      readinessHistory: [{ date: '2026-12-01', score: 82 }],
      dismissedCheckIns: ['ci-1'],
      stallFlags: { 'bench press': { exerciseName: 'Bench Press', since: '2026-11-01' } },
      lastWeeklyReviewDate: '2026-12-07',
    };
    const draft = {
      date: '2026-12-14',
      name: 'Push',
      exercises: [{ name: 'Bench Press', sets: [done({ weight: 60 })] }],
      savedAt: '2026-12-14T10:00:00.000Z',
    };
    useStore.setState({
      profile: profile as any,
      workouts: [workout('2026-12-10', 'Bench Press', [done({ weight: 60, reps: 5 })])],
      meals: [
        {
          id: 'm1',
          date: '2026-12-10',
          name: 'Lunch',
          foods: [{ name: 'Dal', calories: 300, proteinG: 18, carbsG: 40, fatG: 8 }],
        } as any,
      ],
      coach: coach as any,
      activeWorkoutDraft: draft as any,
      tombstoneStamps: { 'workouts:w-old': '2026-12-01T00:00:00.000Z' },
      autoRecalculateGoals: false,
      goalRecalcPromptSeen: true,
      goalDiagnostics: [{ at: '2026-12-01', note: 'seeded' }] as any,
      macroGoals: { calories: 2400, proteinG: 150, carbsG: 280, fatG: 70 } as any,
    });
    saveCustomBarcode({
      barcode: '8901234567890',
      name: 'Whey Scoop',
      per100g: { calories: 400, proteinG: 80, carbsG: 8, fatG: 5 },
      servingQuantity: 36,
      updatedAt: 1,
    } as any);

    const json = exportFullBackupJSON(
      useStore.getState() as unknown as Record<string, any>
    );
    expect(json).not.toBeNull();
    const parsed = JSON.parse(json!);
    expect(parsed.coach).toEqual(coach);
    expect(parsed.customBarcodes['8901234567890'].name).toBe('Whey Scoop');
    expect(parsed.profile.dateOfBirth).toBe('1997-04-12');
    expect(parsed.activeWorkoutDraft.name).toBe('Push');
    expect(parsed.tombstoneStamps).toEqual({
      'workouts:w-old': '2026-12-01T00:00:00.000Z',
    });

    // Wipe everything, including side keys.
    useStore.getState().clearAllData({ convergeOnly: true });
    mockStorage.clear();
    expect(useStore.getState().workouts).toEqual([]);
    expect(getCustomBarcodes()).toEqual({});

    const ok = useStore.getState().importAllData(parsed);
    expect(ok).toBe(true);
    restoreBackupSideData(parsed);

    const s = useStore.getState();
    expect(s.profile?.dateOfBirth).toBe('1997-04-12');
    expect(s.profile?.bodyweightSource).toBe('user');
    expect(s.profile?.heightSource).toBe('default');
    expect(s.profile?.avatar).toBe(profile.avatar);
    expect(s.profile?.dietPreference).toBe('vegetarian');
    expect(s.coach).toEqual(coach);
    expect(s.activeWorkoutDraft?.name).toBe('Push');
    expect(s.tombstoneStamps).toEqual({
      'workouts:w-old': '2026-12-01T00:00:00.000Z',
    });
    expect(s.autoRecalculateGoals).toBe(false);
    expect(s.goalRecalcPromptSeen).toBe(true);
    expect(s.goalDiagnostics).toEqual([{ at: '2026-12-01', note: 'seeded' }]);
    expect(s.workouts).toHaveLength(1);
    expect(s.workouts[0].exercises[0].sets[0].weight).toBe(60);
    expect(s.meals).toHaveLength(1);
    expect(s.macroGoals?.calories).toBe(2400);
    expect(getCustomBarcodes()['8901234567890'].name).toBe('Whey Scoop');
  });

  it('invalid DOB/avatar in a backup are dropped, not restored', () => {
    const ok = useStore.getState().importAllData({
      version: '2.0.0',
      profile: {
        id: 'p2',
        name: 'Bad',
        gender: 'male',
        bodyweightKg: 80,
        bodyweightLbs: 176,
        unit: 'kg',
        dateOfBirth: 'not-a-date',
        avatar: 'https://evil.example/x.png',
        bodyweightSource: 'hacked',
      },
      workouts: [],
    });
    expect(ok).toBe(true);
    const p = useStore.getState().profile;
    expect(p?.dateOfBirth).toBeUndefined();
    expect(p?.avatar).toBeUndefined();
    expect(p?.bodyweightSource).toBeUndefined();
  });
});

describe('units sweep — PR detection canonical kg', () => {
  it('225 lbs top set is stored as ~102.1 kg and can mint a PR', () => {
    const prior = computeSessionBest(
      'Bench Press',
      [done({ weight: 90, reps: 5, unit: 'kg' })],
      [],
      80,
    );
    const best = computeSessionBest(
      'Bench Press',
      [done({ weight: 225, reps: 5, unit: 'lbs' })],
      [],
      80,
    );
    expect(best.topSet?.weightKg).toBeCloseTo(102.1, 1);
    const outcome = gateSessionOutcome(best, prior.topSet!.e1RMKg);
    expect(outcome?.kind).toBe('1rm');
    expect(outcome?.weightKg).toBeCloseTo(102.1, 1);
    expect(outcome?.weightLbs).toBeCloseTo(225, 0);
  });

  it('100 lbs does not beat a 60 kg PR (raw-number comparison would)', () => {
    const prior = computeSessionBest(
      'Bench Press',
      [done({ weight: 60, reps: 5, unit: 'kg' })],
      [],
      80,
    );
    const best = computeSessionBest(
      'Bench Press',
      [done({ weight: 100, reps: 5, unit: 'lbs' })],
      [],
      80,
    );
    expect(best.topSet?.weightKg).toBeCloseTo(45.4, 1);
    expect(gateSessionOutcome(best, prior.topSet!.e1RMKg)).toBeNull();
  });
});
