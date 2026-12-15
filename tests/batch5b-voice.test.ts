import { describe, it, expect } from 'vitest';
import {
  parseHinglishWorkoutVoice,
  applyVoiceResultToExercises,
  VoiceSessionGuard,
  type VoiceWorkoutResult,
} from '@/lib/voice-logger';
import type { WorkoutExercise, WorkoutSet } from '@/lib/types';

// Batch 5b: FUNC-15 (voice unit capture + safe apply) and
// FUNC-16 (stale-generation / duplicate-transcript guards).

const set = (partial: Partial<WorkoutSet> = {}): WorkoutSet => ({
  weight: 60,
  reps: 8,
  unit: 'kg',
  completed: false,
  ...partial,
});
const done = (partial: Partial<WorkoutSet> = {}): WorkoutSet =>
  set({ completed: true, status: 'completed', ...partial });

const session = (): WorkoutExercise[] => [
  { name: 'Bench Press', sets: [set(), set(), set()] },
  { name: 'Incline Bench', sets: [set(), set()] },
];

const result = (partial: Partial<VoiceWorkoutResult> = {}): VoiceWorkoutResult => ({
  exerciseName: 'Bench Press',
  weight: 80,
  unit: 'kg',
  reps: 5,
  confidence: 'high',
  rawTranscript: 'bench 80 pe 5',
  summary: 'Bench Press: 80kg × 5 reps',
  ...partial,
});

describe('FUNC-15 parser captures the spoken unit', () => {
  it('spoken lbs in a kg profile parses unit=lbs and converts on apply (225 lbs -> ~102 kg)', () => {
    const parsed = parseHinglishWorkoutVoice('bench 225 lbs pe 5', 'Bench Press', 'kg');
    expect(parsed).not.toBeNull();
    expect(parsed!.weight).toBe(225);
    expect(parsed!.unit).toBe('lbs');
    expect(parsed!.reps).toBe(5);
    expect(parsed!.summary).toContain('225lbs');

    const applied = applyVoiceResultToExercises(session(), parsed!, {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      const s = applied.exercises[0].sets[0];
      expect(s.unit).toBe('kg');
      expect(s.weight).toBeCloseTo(102.1, 1); // 225 * 0.453592 = 102.06, clamped/rounded 0.1
      expect(s.weight).not.toBe(225);
      expect(s.reps).toBe(5);
      expect(s.status).toBe('completed');
    }
  });

  it('spoken kg in a lbs profile parses unit=kg and converts on apply', () => {
    const parsed = parseHinglishWorkoutVoice('bench 100 kg pe 3', 'Bench Press', 'lbs');
    expect(parsed!.unit).toBe('kg');
    expect(parsed!.summary).toContain('100kg');

    const lbsSession: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [set({ unit: 'lbs', weight: 135 })] },
    ];
    const applied = applyVoiceResultToExercises(lbsSession, parsed!, {
      activeExerciseIdx: 0,
      userUnit: 'lbs',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.exercises[0].sets[0].weight).toBeCloseTo(220.5, 1);
      expect(applied.exercises[0].sets[0].unit).toBe('lbs');
    }
  });

  it('no spoken unit falls back to defaultUnit', () => {
    expect(parseHinglishWorkoutVoice('80 pe 5', 'Bench Press', 'kg')!.unit).toBe('kg');
    expect(parseHinglishWorkoutVoice('80 pe 5', 'Bench Press', 'lbs')!.unit).toBe('lbs');
    expect(parseHinglishWorkoutVoice('80 pe 5', 'Bench Press', 'lbs')!.summary).toContain('80lbs');
  });

  it('reps-first and explicit-unit patterns capture the unit', () => {
    expect(parseHinglishWorkoutVoice('5 rep 225 lbs', 'Bench Press', 'kg')!.unit).toBe('lbs');
    expect(parseHinglishWorkoutVoice('squat 140 kilo 3 rep', 'Squat', 'lbs')!.unit).toBe('kg');
    expect(parseHinglishWorkoutVoice('bench 225 pounds for 5', 'Bench Press', 'kg')!.unit).toBe('lbs');
  });

  it('Hindi spoken units already supported by normalization are captured', () => {
    // किलो -> kg, पाउंड -> lbs in normalizeVoiceTranscript
    expect(parseHinglishWorkoutVoice('bench 80 किलो 5 rep', 'Bench Press', 'lbs')!.unit).toBe('kg');
    expect(parseHinglishWorkoutVoice('bench 225 पाउंड 5 rep', 'Bench Press', 'kg')!.unit).toBe('lbs');
  });
});

describe('FUNC-15 apply safety', () => {
  it('exact exercise match required: a substring of another exercise does not match', () => {
    // 'Bench' is a substring of both session exercises; previously the
    // first substring match (or the active exercise) was written.
    const applied = applyVoiceResultToExercises(
      session(),
      result({ exerciseName: 'Bench' }),
      { activeExerciseIdx: 1, userUnit: 'kg' }
    );
    expect(applied).toEqual({ ok: false, error: 'exercise-not-found' });
  });

  it('unknown named exercise is rejected with no write (no fallback to active)', () => {
    const before = session();
    const applied = applyVoiceResultToExercises(
      before,
      result({ exerciseName: 'Deadlift' }),
      { activeExerciseIdx: 0, userUnit: 'kg' }
    );
    expect(applied.ok).toBe(false);
    expect(before[0].sets[0].status).toBeUndefined();
  });

  it('exact match is trimmed and case-insensitive, and can target a non-active exercise', () => {
    const applied = applyVoiceResultToExercises(
      session(),
      result({ exerciseName: '  incline bench ' }),
      { activeExerciseIdx: 0, userUnit: 'kg' }
    );
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.exerciseIdx).toBe(1);
  });

  it('no exercise named targets the active exercise', () => {
    const applied = applyVoiceResultToExercises(
      session(),
      result({ exerciseName: undefined }),
      { activeExerciseIdx: 1, userUnit: 'kg' }
    );
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(applied.exerciseIdx).toBe(1);
  });

  it('a completed set is not silently overwritten (explicit setIndex)', () => {
    const ex: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [done({ weight: 80, reps: 5 }), set()] },
    ];
    const applied = applyVoiceResultToExercises(ex, result({ setIndex: 1, weight: 100 }), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied).toEqual({ ok: false, error: 'set-completed' });
    expect(ex[0].sets[0].weight).toBe(80);
  });

  it('without setIndex the first incomplete non-skipped set is targeted', () => {
    const ex: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [done(), set({ status: 'skipped' }), set({ weight: undefined })],
      },
    ];
    const applied = applyVoiceResultToExercises(ex, result(), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.setIdx).toBe(2);
      expect(applied.exercises[0].sets[1].status).toBe('skipped');
    }
  });

  it('out-of-range set index is rejected, not appended', () => {
    const ex = session();
    for (const setIndex of [4, 99, 0, -1, 1.5]) {
      const applied = applyVoiceResultToExercises(ex, result({ setIndex }), {
        activeExerciseIdx: 0,
        userUnit: 'kg',
      });
      expect(applied).toEqual({ ok: false, error: 'set-out-of-range' });
    }
    expect(ex[0].sets).toHaveLength(3);
  });

  it('invalid weight/reps are rejected', () => {
    const ex = session();
    const bad: Partial<VoiceWorkoutResult>[] = [
      { weight: -5 },
      { weight: NaN },
      { weight: Infinity },
      { reps: 0 },
      { reps: 101 },
      { reps: 2.5 },
      { reps: NaN },
    ];
    for (const patch of bad) {
      const applied = applyVoiceResultToExercises(ex, result(patch), {
        activeExerciseIdx: 0,
        userUnit: 'kg',
      });
      expect(applied).toEqual({ ok: false, error: 'invalid-values' });
    }
  });

  it('conversion targets the set unit, not just the profile unit', () => {
    // Profile is kg but this set is tracked in lbs.
    const ex: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [set({ unit: 'lbs', weight: 135 })] },
    ];
    const applied = applyVoiceResultToExercises(ex, result({ weight: 100, unit: 'kg' }), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.exercises[0].sets[0].unit).toBe('lbs');
      expect(applied.exercises[0].sets[0].weight).toBeCloseTo(220.5, 1);
    }
  });

  it('does not mutate the input exercises', () => {
    const ex = session();
    const applied = applyVoiceResultToExercises(ex, result(), {
      activeExerciseIdx: 0,
      userUnit: 'kg',
    });
    expect(applied.ok).toBe(true);
    expect(ex[0].sets[0].completed).toBe(false);
    expect(ex[0].sets[0].weight).toBe(60);
  });
});

describe('FUNC-16 VoiceSessionGuard', () => {
  it('stale generation result is discarded after close (invalidate)', async () => {
    const guard = new VoiceSessionGuard();
    const gen = guard.begin();
    // Simulate the modal's AI fetch resolving after close.
    const fetchResult = Promise.resolve('parsed');
    guard.invalidate();
    const value = await fetchResult;
    expect(value).toBe('parsed');
    expect(guard.isCurrent(gen)).toBe(false);
  });

  it('stale generation is discarded after a new session begins', () => {
    const guard = new VoiceSessionGuard();
    const first = guard.begin();
    const second = guard.begin();
    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);
    expect(guard.current()).toBe(second);
  });

  it('duplicate transcript is processed once (silence timer + onEnd)', () => {
    const guard = new VoiceSessionGuard();
    guard.begin();
    expect(guard.tryProcess('bench 80 pe 5')).toBe(true);
    expect(guard.tryProcess('bench 80 pe 5')).toBe(false);
    // Cleaned comparison: case/whitespace variants are the same utterance.
    expect(guard.tryProcess('  Bench   80 pe 5 ')).toBe(false);
    // A different utterance still processes.
    expect(guard.tryProcess('bench 85 pe 5')).toBe(true);
  });

  it('dedupe re-arms on reset and on a new session', () => {
    const guard = new VoiceSessionGuard();
    guard.begin();
    expect(guard.tryProcess('80 pe 5')).toBe(true);
    guard.resetProcessed();
    expect(guard.tryProcess('80 pe 5')).toBe(true);
    guard.begin();
    expect(guard.tryProcess('80 pe 5')).toBe(true);
  });

  it('empty transcript never processes', () => {
    const guard = new VoiceSessionGuard();
    guard.begin();
    expect(guard.tryProcess('   ')).toBe(false);
  });
});
