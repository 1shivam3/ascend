/**
 * Batch 14a — Phase 2 LOWs (functionality/fuzz):
 * P2-F6 Sentry stack, P2-F7 Adapt swap basis, P2-F8 voice warm-up
 * targeting, P2-F9 debounced-persist leader-loss/purge clock,
 * P2-Z2 meal recalc macro clamp, P2-Z3 voice parser clamp.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reportClientError } from '@/lib/error-report';
import { adaptWorkoutForConstraints } from '@/lib/lifter-twin';
import { applyVoiceResultToExercises, type VoiceWorkoutResult } from '@/lib/voice-logger';
import { createDebouncedPersistStorage } from '@/lib/debounced-persist';
import { recalculateMealResult } from '@/lib/ai-scan-meal';
import { parseVoiceWorkout } from '@/lib/workout-engine';
import type { MealAnalysisResult, ScannedFoodItem, WorkoutExercise, WorkoutSet } from '@/lib/types';

const set = (partial: Partial<WorkoutSet> = {}): WorkoutSet => ({
  weight: 60,
  reps: 8,
  unit: 'kg',
  completed: false,
  status: 'pending',
  ...partial,
});

describe('P2-F6: scrubbed Sentry error keeps a scrubbed original stack', () => {
  const capture = vi.fn();
  beforeEach(() => {
    capture.mockClear();
    vi.stubGlobal('window', {
      Sentry: { captureException: capture },
      localStorage: {
        getItem: (k: string) => (k === 'ascend_telemetry_consent' ? 'accepted' : null),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('preserves culprit frames, redacts secrets/PII in message and stack, fingerprints by digest+context', () => {
    const err = new Error('boom for user@example.com with gsk_abc123secret');
    err.stack = [
      'Error: boom for user@example.com with gsk_abc123secret',
      '    at explodeWidget (https://app.example.com/_next/static/chunks/page.js?token=supersecretvalue:10:5)',
      '    at renderScreen (https://app.example.com/_next/static/chunks/main.js:20:3)',
    ].join('\n');
    expect(reportClientError(err, 'boundary', 'digest-42')).toBe(true);
    const [sent, hint] = capture.mock.calls[0];
    expect(sent.message).not.toContain('gsk_abc123secret');
    expect(sent.message).not.toContain('user@example.com');
    expect(sent.stack).toContain('explodeWidget');
    expect(sent.stack).toContain('renderScreen');
    expect(sent.stack).not.toContain('gsk_abc123secret');
    expect(sent.stack).not.toContain('user@example.com');
    expect(sent.stack).not.toContain('supersecretvalue');
    expect(sent.stack).not.toContain('reportClientError');
    expect(hint.fingerprint).toEqual(['boundary', 'digest-42']);
    expect(hint.tags.ascend_context).toBe('boundary');
  });

  it('non-Error throwables get no fabricated reportClientError stack', () => {
    expect(reportClientError('plain failure token=abc123', 'unhandledrejection')).toBe(true);
    const [sent, hint] = capture.mock.calls[0];
    expect(sent.message).not.toContain('abc123');
    expect(sent.stack ?? '').not.toContain('reportClientError');
    expect(hint.fingerprint).toBeUndefined();
  });
});

describe('P2-F7: Adapt equipment swap derives load from max non-warmup set', () => {
  it('40kg warm-up before 100kg working sets prescribes dumbbell load from 100kg', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [
          set({ weight: 40, reps: 12, isWarmup: true }),
          set({ weight: 100, reps: 5 }),
          set({ weight: 90, reps: 6 }),
        ],
      },
    ];
    const out = adaptWorkoutForConstraints(
      exercises,
      { type: 'equipment', targetExerciseName: 'Bench Press', substituteExerciseName: 'Dumbbell Press' } as never,
      'kg',
    );
    expect(out.changed).toBe(true);
    // 35% of 100 = 35 per hand (not 35% of the 40kg warm-up = 14).
    expect(out.adaptedExercises[0].sets[0].weight).toBe(35);
  });

  it('skipped heavy set does not set the basis; logged working set does', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [
          set({ weight: 40, reps: 12, isWarmup: true, completed: true, status: 'completed' }),
          set({ weight: 100, reps: 5, completed: true, status: 'completed' }),
          set({ weight: 140, reps: 3, status: 'skipped' }),
          set({ weight: 100, reps: 5 }),
        ],
      },
    ];
    const out = adaptWorkoutForConstraints(
      exercises,
      { type: 'equipment', targetExerciseName: 'Bench Press', substituteExerciseName: 'Dumbbell Press' } as never,
      'kg',
    );
    const substitute = out.adaptedExercises.find((e) => e.name === 'Dumbbell Press');
    expect(substitute?.sets[0].weight).toBe(35);
  });
});

describe('P2-F8: voice log prefers first incomplete non-warmup set', () => {
  const result = (partial: Partial<VoiceWorkoutResult> = {}): VoiceWorkoutResult => ({
    exerciseName: 'Bench Press',
    weight: 100,
    unit: 'kg',
    reps: 5,
    confidence: 'high',
    rawTranscript: 'bench 100 pe 5',
    summary: 'Bench Press: 100kg × 5 reps',
    ...partial,
  });
  const session = (): WorkoutExercise[] => [
    {
      name: 'Bench Press',
      sets: [
        set({ weight: 40, reps: 12, isWarmup: true }),
        set({ weight: 100, reps: 5 }),
        set({ weight: 100, reps: 5 }),
      ],
    },
  ];

  it('implicit targeting skips the pending warm-up', () => {
    const applied = applyVoiceResultToExercises(session(), result(), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.setIdx).toBe(1);
      expect(applied.exercises[0].sets[0].status).toBe('pending');
      expect(applied.exercises[0].sets[0].weight).toBe(40);
      expect(applied.exercises[0].sets[1].status).toBe('completed');
    }
  });

  it('falls back to the warm-up when no working set is incomplete', () => {
    const ex = session();
    ex[0].sets[1] = set({ weight: 100, reps: 5, completed: true, status: 'completed' });
    ex[0].sets[2] = set({ weight: 100, reps: 5, status: 'skipped' });
    const applied = applyVoiceResultToExercises(ex, result({ weight: 40, reps: 12 }), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.setIdx).toBe(0);
  });

  it('explicit setIndex still targets the warm-up when spoken', () => {
    const applied = applyVoiceResultToExercises(session(), result({ setIndex: 1, weight: 40, reps: 12 }), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.setIdx).toBe(0);
  });
});

describe('P2-F9: debounced persist leader-loss + purge clock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function fakeUnderlying() {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (name: string) => map.get(name) ?? null,
      setItem: vi.fn((name: string, value: string) => {
        map.set(name, value);
      }),
      removeItem: vi.fn((name: string) => {
        map.delete(name);
      }),
    };
  }

  it('suppressed flush keeps pending (no timer retry); explicit flush after regaining leadership writes it', () => {
    const under = fakeUnderlying();
    let suppressed = false;
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under, {
      isWriteSuppressed: () => suppressed,
    });
    storage.setItem('ascend_store', { state: { n: 1 } });
    suppressed = true; // leadership lost inside the debounce window
    vi.advanceTimersByTime(5000);
    expect(under.setItem).not.toHaveBeenCalled();
    expect(storage.hasPending()).toBe(true);
    // No retry timer: time alone must not write stale follower state
    // even if leadership silently returns (takeover decision point).
    suppressed = false;
    vi.advanceTimersByTime(10000);
    expect(under.setItem).not.toHaveBeenCalled();
    expect(storage.hasPending()).toBe(true);
    // Explicit flush (pagehide / critical action) lands it.
    storage.flush();
    expect(JSON.parse(under.map.get('ascend_store')!)).toEqual({ state: { n: 1 } });
    expect(storage.hasPending()).toBe(false);
  });

  it('kept pending is superseded by a rehydrate getItem (takeover decision)', () => {
    const under = fakeUnderlying();
    under.map.set('ascend_store', JSON.stringify({ state: { n: 99 } }));
    let suppressed = true;
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under, {
      isWriteSuppressed: () => suppressed,
    });
    storage.setItem('ascend_store', { state: { n: 1 } });
    vi.advanceTimersByTime(5000);
    expect(storage.hasPending()).toBe(true);
    expect(storage.getItem('ascend_store')).toEqual({ state: { n: 99 } });
    expect(storage.hasPending()).toBe(false);
    suppressed = false;
    storage.flush();
    expect(JSON.parse(under.map.get('ascend_store')!)).toEqual({ state: { n: 99 } });
  });

  it('purge abort is judged from firstPendingAt, not the last edit', () => {
    const under = fakeUnderlying();
    let marker = 0;
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under, {
      shouldAbortWrite: (scheduledAt) => marker > 0 && marker >= scheduledAt,
    });
    vi.setSystemTime(1_000_000);
    storage.setItem('ascend_store', { state: { n: 1 } }); // first pending, pre-purge state
    marker = 1_000_100; // purge lands
    vi.setSystemTime(1_000_200);
    storage.setItem('ascend_store', { state: { n: 2 } }); // edit refreshes scheduledAt only
    vi.advanceTimersByTime(5000);
    expect(under.setItem).not.toHaveBeenCalled();
    expect(storage.hasPending()).toBe(false);
  });

  it('a fresh pending after a landed flush is judged from its own firstPendingAt', () => {
    const under = fakeUnderlying();
    let marker = 0;
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under, {
      shouldAbortWrite: (scheduledAt) => marker > 0 && marker >= scheduledAt,
    });
    vi.setSystemTime(2_000_000);
    marker = 1_999_000; // old purge, before this pending existed
    storage.setItem('ascend_store', { state: { n: 1 } });
    vi.advanceTimersByTime(5000);
    expect(JSON.parse(under.map.get('ascend_store')!)).toEqual({ state: { n: 1 } });
  });
});

describe('P2-Z2: recalculateMealResult clamps item macros', () => {
  const base: MealAnalysisResult = {
    mealName: 'Test',
    items: [],
    totalCalories: 0,
    totalProtein: 0,
    totalCarbs: 0,
    totalFat: 0,
    confidence: 'low',
  };
  const item = (partial: Partial<ScannedFoodItem>): ScannedFoodItem => ({
    // Unknown name + user source: numbers pass through verification
    // untouched, so the clamp itself is what is under test.
    name: 'Zqx Unknown Dish',
    quantity: '100g',
    estimatedGrams: 100,
    calories: 100,
    proteinG: 10,
    carbsG: 10,
    fatG: 5,
    confidence: 'low',
    macroSource: 'user',
    ...partial,
  });

  it('NaN/Infinity/negative macros become finite >= 0 and totals stay finite', () => {
    const out = recalculateMealResult(base, [
      item({ calories: Number.NaN, proteinG: -20, carbsG: Number.POSITIVE_INFINITY, fatG: 1e308 }),
    ]);
    const it0 = out.items[0];
    for (const v of [it0.calories, it0.proteinG, it0.carbsG, it0.fatG]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(it0.calories).toBe(0);
    expect(it0.proteinG).toBe(0);
    expect(it0.carbsG).toBe(0);
    expect(it0.fatG).toBeLessThanOrEqual(1000);
    for (const v of [out.totalCalories, out.totalProtein, out.totalCarbs, out.totalFat]) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(out.totalFat).toBe(it0.fatG);
  });

  it('absurd grams cannot blow up database-priced macros', () => {
    const out = recalculateMealResult(base, [
      item({ name: 'Raita', macroSource: undefined, estimatedGrams: 1e308 }),
    ]);
    expect(Number.isFinite(out.items[0].estimatedGrams)).toBe(true);
    expect(out.items[0].estimatedGrams).toBeLessThanOrEqual(10000);
    expect(Number.isFinite(out.totalCalories)).toBe(true);
    expect(out.items[0].calories).toBeLessThanOrEqual(5000);
  });

  it('sane user numbers pass through unchanged', () => {
    const out = recalculateMealResult(base, [item({ calories: 450, proteinG: 25.5, carbsG: 55, fatG: 12 })]);
    expect(out.items[0].calories).toBe(450);
    expect(out.totalCalories).toBe(450);
    expect(out.totalProtein).toBe(25.5);
  });
});

describe('P2-Z3: parseVoiceWorkout clamps like the apply path', () => {
  it('999999 weight clamps to the 500kg ceiling', () => {
    const parsed = parseVoiceWorkout('Bench 999999 for 8', ['Bench Press']);
    expect(parsed).not.toBeNull();
    expect(parsed!.sets[0].weight).toBe(500);
    expect(parsed!.sets[0].reps).toBe(8);
  });

  it('"999999 sets of 999999" cannot mint an unbounded set list or reps', () => {
    const parsed = parseVoiceWorkout('Bench 70 999999 sets of 999999', ['Bench Press']);
    expect(parsed).not.toBeNull();
    expect(parsed!.sets.length).toBeLessThanOrEqual(20);
    expect(parsed!.sets[0].reps).toBeLessThanOrEqual(100);
    expect(parsed!.sets[0].weight).toBe(70);
  });

  it('normal parse is unchanged', () => {
    const parsed = parseVoiceWorkout('Bench 70 for 8 8 7', ['Bench Press', 'Squat']);
    expect(parsed?.exerciseName).toBe('Bench Press');
    expect(parsed?.sets.map((s) => s.reps)).toEqual([8, 8, 7]);
    expect(parsed?.sets[0].weight).toBe(70);
  });
});
