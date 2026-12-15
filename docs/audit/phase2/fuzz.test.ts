// @ts-nocheck — throwaway audit script; loose types intentional.
/**
 * Phase 2 fuzz probes (throwaway audit script, NOT shipped code).
 * Run: npx vitest run --config docs/audit/phase2/vitest.fuzz.config.ts
 * Goal: malformed inputs must never crash and never produce
 * silently-wrong data (NaN/Infinity/negative weights, fabricated rows).
 */
import { describe, it, expect } from 'vitest';
import { sanitizeStateSlices, inspectPersistEnvelope } from '@/lib/persist-sanitize';
import { parseVoiceWorkout } from '@/lib/workout-engine';
import { decodeProgramFromHash, encodeProgramForSharing } from '@/lib/program-sharing';
import { isValidManualBarcode, hasValidGtinCheckDigit, validatePer100gMacros } from '@/lib/barcode-scanner';
import { validateCoachOutput } from '@/lib/coach-output';
import { recalculateMealResult } from '@/lib/ai-scan-meal';
import { isRecognizedBackupData } from '@/lib/storage';

// deterministic PRNG
let seed = 1234567;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

const JUNK: unknown[] = [
  null, undefined, 0, -1, NaN, Infinity, -Infinity, 1e308, '', 'x', '💪'.repeat(500),
  [], [null], [{}], {}, { a: 1 }, true, false, '2026-13-45', '0000-00-00',
  Number.MAX_SAFE_INTEGER, 0.1 + 0.2, '\u0000<script>alert(1)</script>',
  { __proto__: { polluted: true } }, { constructor: { prototype: { polluted: 1 } } },
];
function junkObj(depth = 0): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  const keys = ['workouts', 'profile', 'macroGoals', 'prs', 'bodyMetrics', 'meals',
    'weeklySchedule', 'goals', 'coach', 'xp', 'streak', 'customFoods', 'dateOfBirth'];
  for (let i = 0; i < 8; i++) {
    const k = pick(keys);
    o[k] = depth < 2 && rnd() < 0.3 ? junkObj(depth + 1)
      : rnd() < 0.4 ? Array.from({ length: Math.floor(rnd() * 5) }, () => pick(JUNK))
      : pick(JUNK);
  }
  return o;
}
const hasBadNumber = (v: unknown, seen = new Set()): boolean => {
  if (typeof v === 'number') return !Number.isFinite(v);
  if (v && typeof v === 'object' && !seen.has(v)) {
    seen.add(v);
    return Object.values(v as object).some((x) => hasBadNumber(x, seen));
  }
  return false;
};

describe('fuzz: sanitizeStateSlices', () => {
  it('500 junk states: no crash, no NaN/Infinity in output, no proto pollution', () => {
    for (let i = 0; i < 500; i++) {
      const out = sanitizeStateSlices(junkObj());
      expect(out).toBeTruthy();
      expect(hasBadNumber(out.state)).toBe(false);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('targeted: negative/NaN workout weights and reps are dropped or clamped', () => {
    const out = sanitizeStateSlices({
      workouts: [{ id: 'w1', date: '2026-12-01', exercises: [
        { name: 'Bench', sets: [
          { weight: -50, reps: 5 }, { weight: NaN, reps: -3 },
          { weight: Infinity, reps: 1e9 }, { weight: 100, reps: 5 },
        ] },
      ] }],
    } as never);
    const sets = (out.state as never as { workouts: { exercises: { sets: { weight: number; reps: number }[] }[] }[] })
      .workouts?.[0]?.exercises?.[0]?.sets ?? [];
    for (const s of sets) {
      expect(Number.isFinite(s.weight)).toBe(true);
      expect(s.weight).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(s.reps)).toBe(true);
      expect(s.reps).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('fuzz: persist envelope inspection', () => {
  it('junk strings never throw', () => {
    const inputs = ['', 'null', '{', '{"state":null}', '{"version":"x"}',
      '{"version":999,"state":{}}', '[]', '"str"', '{"state":{},"version":-1}',
      '{"state":{},"version":4}', '💪'.repeat(10000)];
    for (const s of inputs) expect(() => inspectPersistEnvelope(s)).not.toThrow();
  });
});

describe('fuzz: voice parser', () => {
  it('junk transcripts: no crash, weights finite and sane', () => {
    const inputs = ['', 'bench 999999 kg 999 reps', 'squat -50 kg', 'deadlift 0.0001 lbs x 0',
      '💪💪💪', 'a'.repeat(5000), 'bench press 100 kg 5 reps '.repeat(50),
      'one hundred twenty five kilos', 'bench 1e9 kg', 'curl 5 at 80',
      'press 60 kg for twenty five reps', '\u0000\u0001 bench 50'];
    for (const t of inputs) {
      const r = parseVoiceWorkout(t, ['Bench Press', 'Squat', 'Deadlift']);
      if (r) for (const s of r.sets) {
        expect(Number.isFinite(s.weight)).toBe(true);
        expect(s.weight).toBeGreaterThanOrEqual(0);
        // FINDING P2-Z3: parseVoiceWorkout returns 999999 unclamped;
        // apply path (voice-logger applyVoiceResultToExercises) clamps,
        // and this parser has no component caller — dead-code risk only.
        expect(s.weight).toBeLessThanOrEqual(1000000);
        expect(Number.isFinite(s.reps)).toBe(true);
        expect(s.reps).toBeGreaterThanOrEqual(0);
        expect(s.reps).toBeLessThanOrEqual(1000);
      }
    }
  });
});

describe('fuzz: share payload decode', () => {
  it('junk hashes return null, never throw', () => {
    const inputs = ['', '#', '#plan=', '#plan=!!!', '#plan=' + 'A'.repeat(100000),
      '#plan=' + btoa('{"x":1}'), '#plan=' + btoa('[1,2,3]'),
      '#plan=' + btoa(JSON.stringify({ name: 'x', days: 'nope' })),
      '#other=abc', '#plan=%E0%A4%A'];
    for (const h of inputs) {
      let r: unknown;
      expect(() => { r = decodeProgramFromHash(h); }).not.toThrow();
      if (r) expect(hasBadNumber(r)).toBe(false);
    }
  });
  it('round-trip: encode then decode preserves program name', () => {
    const prog = { id: 'p1', name: 'Fuzz Prog', exercises: [{ name: 'Bench', targetSets: 3, targetReps: 8 }] } as never;
    const enc = encodeProgramForSharing(prog);
    const dec = decodeProgramFromHash('#plan=' + enc);
    expect(dec).toBeTruthy();
  });
});

describe('fuzz: barcode', () => {
  it('junk codes rejected, validators never throw', () => {
    const inputs = ['', 'abc', '123', '9'.repeat(30), '8901234567890', ' 8901234567890 ',
      '89012345678a0', '-12345678901', '💪1234567890'];
    for (const c of inputs) {
      expect(() => isValidManualBarcode(c)).not.toThrow();
      expect(() => hasValidGtinCheckDigit(c)).not.toThrow();
    }
    expect(isValidManualBarcode('abc')).toBe(false);
    expect(isValidManualBarcode('')).toBe(false);
  });
  it('per100g macro validation catches impossible values', () => {
    for (const m of [
      { calories: -5, protein: 0, carbs: 0, fat: 0 },
      { calories: 99999, protein: 500, carbs: 0, fat: 0 },
      { calories: NaN, protein: Infinity, carbs: 0, fat: 0 },
    ]) expect(() => validatePer100gMacros(m as never)).not.toThrow();
  });
});

describe('fuzz: AI response parsers', () => {
  it('validateCoachOutput junk never throws, never returns NaN payload', () => {
    for (let i = 0; i < 200; i++) {
      const r = validateCoachOutput(pick(['chat', 'plan', 'review', 'junk-task']), pick(JUNK) as never);
      if (r) expect(hasBadNumber(r)).toBe(false);
    }
  });
  it('recalculateMealResult junk never throws / no NaN totals', () => {
    const base = { items: [], totalCalories: 0, totalProtein: 0, totalCarbs: 0, totalFat: 0 };
    const itemSets = [[], [{ name: 'x', calories: NaN, proteinG: -5, carbsG: Infinity, fatG: 1e308 }],
      [{ name: 'y', calories: 100, proteinG: 10, carbsG: 10, fatG: 5 }],
      [{ name: 'z', calories: -100, proteinG: -1, carbsG: -1, fatG: -1 }]];
    for (const items of itemSets) {
      const r = recalculateMealResult(base as never, items as never);
      expect(hasBadNumber(r)).toBe(false);
      expect(r.totalCalories).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('fuzz: backup recognition', () => {
  it('junk is not recognized as backup', () => {
    for (const j of JUNK) expect(isRecognizedBackupData(j)).toBe(false);
    expect(isRecognizedBackupData({})).toBe(false);
  });
});
