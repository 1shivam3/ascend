/**
 * Phase 6 verification: the set-weight prefill cascade.
 *
 * The brief's order is previous set → last session → plan target →
 * unset, never a fabricated number. The audit found one violation:
 * swapping a bodyweight exercise for a weighted one mid-session
 * (rename path and crowded-gym swap path) stamped a made-up
 * 50 kg / 115 lb onto every uncompleted set. Both sites are fixed;
 * this pin keeps the fabrication from coming back, and the P0-1
 * zero-weight suite (audit-phase1-zero-weight) covers the target
 * layer of the cascade.
 *
 * FUNC-47 moved both swap sites onto the shared renameActiveExercise
 * (workout-engine.ts), so the BW→weighted invariant is now asserted
 * behaviorally on that function plus a pin that both screen sites
 * route through it — stronger than counting comment mentions.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renameActiveExercise } from '../src/lib/workout-engine';
import type { WorkoutExercise } from '../src/lib/types';

const screen = readFileSync(
  join(process.cwd(), 'src/components/ActiveWorkoutScreen.tsx'),
  'utf8'
);
const engine = readFileSync(
  join(process.cwd(), 'src/lib/workout-engine.ts'),
  'utf8'
);

describe('Phase 6: no fabricated set-weight prefill', () => {
  it('ActiveWorkoutScreen contains no defaultWeight substitution', () => {
    // The fabrication was `const defaultWeight = userUnit === 'lbs'
    // ? 115 : 50` feeding a set-weight rewrite. (Other legitimate
    // defaultWeight uses — plate math — are untouched by this pin.)
    expect(screen).not.toMatch(/const defaultWeight = userUnit/);
    expect(screen).not.toMatch(/weight:\s*\(parseFloat\(String\(s\.weight\)\)/);
    expect(engine).not.toMatch(/const defaultWeight = userUnit/);
  });

  it('both swap sites route through renameActiveExercise', () => {
    // Rename/guided-swap path and crowded-gym packed-swap path.
    const calls = screen.match(/renameActiveExercise\(prev,/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });

  it('BW→weighted pending sets become unset, never fabricated', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Push-ups',
        sets: [
          { weight: 0, reps: 12, unit: 'kg', completed: true, status: 'completed' },
          { weight: 0, reps: 12, unit: 'kg', completed: false, status: 'pending' },
          { weight: 10, reps: 10, unit: 'kg', completed: false, status: 'pending' },
        ],
      },
    ];
    const out = renameActiveExercise(exercises, 0, 'Bench Press', { isBodyweight: false });
    // Logged set stays under the old name, untouched.
    expect(out[0].name).toBe('Push-ups');
    expect(out[0].sets).toHaveLength(1);
    expect(out[0].sets[0].weight).toBe(0);
    // Pending sets move unset: neither the BW 0 / +10 added load
    // carried over, nor an invented 50/115 default.
    expect(out[1].name).toBe('Bench Press');
    expect(out[1].sets.map((s) => s.weight)).toEqual([undefined, undefined]);
  });

  it('weighted→BW pending sets zero; weighted→weighted keeps typed load', () => {
    const bench: WorkoutExercise[] = [
      {
        name: 'Bench Press',
        sets: [{ weight: 80, reps: 5, unit: 'kg', completed: false, status: 'pending' }],
      },
    ];
    expect(
      renameActiveExercise(bench, 0, 'Push-ups', { isBodyweight: true })[0].sets[0].weight
    ).toBe(0);
    expect(
      renameActiveExercise(bench, 0, 'Squat', { isBodyweight: false })[0].sets[0].weight
    ).toBe(80);
  });
});
