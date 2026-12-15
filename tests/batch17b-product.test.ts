/**
 * Batch 17 cluster B — Phase-3 persona round-2 product findings:
 *  P4-K1S stored deficit goals survive becoming minor (MEDIUM + LOWs)
 *  P4-C2P caps residual: addPR / CSV / persist / PR target / share / custom food
 *  P4-P3V vegan feasibility note suggested whey+paneer
 *  P4-A3W Adapt warmups below bar / light loads −50%
 *  LOWs: e1RM 225.1 + All-Time peak, Hindi FuelPrefs title=hint,
 *  diet re-ask + unknown cap, voice slang, plate chip width,
 *  save-toast gaps, Settings theme grid cramp.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  enforceStoredMacroGoals,
  minorMaintenanceFor,
  reconcileGramGoals,
  unknownAgeMaintenanceFor,
  MINOR_MAINTENANCE_TOLERANCE_KCAL,
} from '../src/lib/minor-targets';
import { dayScaledGoals, effectiveMacroGoals } from '../src/lib/effective-goals';
import { applyMacroGoalsAction } from '../src/lib/coach-action-executor';
import { enforcePulledMacroGoals } from '../src/lib/supabase/sync';
import { sanitizeStateSlices } from '../src/lib/persist-sanitize';
import { parseWorkoutCSV } from '../src/lib/workout-import';
import { decodeProgramFromHash } from '../src/lib/program-sharing';
import {
  assessProteinFeasibility,
  calculateRecommendedMacroGoals,
} from '../src/lib/macros';
import { shouldShowFuelPrefsPrompt } from '../src/lib/nutrition-coach';
import { adaptWorkoutForConstraints } from '../src/lib/lifter-twin';
import { allTimePeakPR, prE1RMInUnit } from '../src/lib/progress-analytics';
import { parseHinglishWorkoutVoice } from '../src/lib/voice-logger';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';
import { useStore } from '../src/lib/store';
import type { MacroGoals, UserProfile, WorkoutExercise, WorkoutSet } from '../src/lib/types';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u-batch17b',
    name: 'Test Athlete',
    gender: 'male',
    bodyweightKg: 60,
    bodyweightLbs: 132.3,
    heightCm: 175,
    age: 25,
    unit: 'kg',
    createdAt: '2026-01-01T00:00:00.000Z',
    goals: ['lose_fat'],
    bodyweightSource: 'user',
    heightSource: 'user',
    ...overrides,
  };
}

const placeholder = { bodyweightSource: 'default', heightSource: 'default' } as const;
const deficit: MacroGoals = { calories: 1500, proteinG: 108, carbsG: 150, fatG: 50 };

function seedStore(overrides: Record<string, unknown> = {}) {
  useStore.setState({
    profile: makeProfile(),
    macroGoals: null,
    trainingProfile: { activityLevel: 'light' },
    goals: ['lose_fat'],
    bodyMetrics: [],
    prs: [],
    prTargets: {},
    customFoods: [],
    goalDiagnostics: [],
    ...overrides,
  } as never);
}

beforeEach(() => seedStore());

// ─────────────────────────────────────────────────────────────────────────────
// P4-K1S — stored deficit goals never survive becoming minor/unknown
// ─────────────────────────────────────────────────────────────────────────────

describe('P4-K1S enforceStoredMacroGoals', () => {
  it('known-age adult passes through by reference', () => {
    expect(enforceStoredMacroGoals(deficit, makeProfile(), 'light')).toBe(deficit);
  });

  it('minor with real stats clamps to maintenance', () => {
    const profile = makeProfile({ age: 16 });
    const out = enforceStoredMacroGoals(deficit, profile, 'light')!;
    const maintenance = minorMaintenanceFor(profile, 'light')!;
    expect(Math.abs(out.calories - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(out.calories).toBeGreaterThan(1500);
  });

  it('unknown-age with real stats clamps to maintenance', () => {
    const profile = makeProfile({ age: undefined });
    const out = enforceStoredMacroGoals(deficit, profile, 'light')!;
    const maintenance = unknownAgeMaintenanceFor(profile, 'light')!;
    expect(Math.abs(out.calories - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
  });

  it('minor/unknown with placeholder stats enters blocked state (null)', () => {
    expect(
      enforceStoredMacroGoals(deficit, makeProfile({ age: 16, ...placeholder }), 'light'),
    ).toBeNull();
    expect(
      enforceStoredMacroGoals(deficit, makeProfile({ age: undefined, ...placeholder }), 'light'),
    ).toBeNull();
    expect(enforceStoredMacroGoals(deficit, null, 'light')).toBeNull();
  });

  it('crafted age 30 beside a minor DOB still reads as minor', () => {
    const dob = new Date();
    dob.setFullYear(dob.getFullYear() - 16);
    const profile = makeProfile({
      age: 30,
      dateOfBirth: dob.toISOString().slice(0, 10),
    });
    const out = enforceStoredMacroGoals(deficit, profile, 'light')!;
    expect(out.calories).toBeGreaterThan(1500);
  });

  it('gram-only hidden deficit is reconciled (carbs fill, protein/calories kept)', () => {
    const hidden: MacroGoals = { calories: 2100, proteinG: 120, carbsG: 10, fatG: 10 };
    const out = reconcileGramGoals(hidden);
    expect(out.calories).toBe(2100);
    expect(out.proteinG).toBe(120);
    const sum = out.proteinG * 4 + out.carbsG! * 4 + out.fatG! * 9;
    expect(Math.abs(sum - 2100)).toBeLessThanOrEqual(MINOR_MAINTENANCE_TOLERANCE_KCAL);
  });
});

describe('P4-K1S setProfile age/DOB edit', () => {
  it('placeholder-stat adult deficit is blocked when DOB corrects to 16', () => {
    seedStore({
      profile: makeProfile({ age: 25, ...placeholder }),
      macroGoals: { ...deficit },
    });
    useStore.getState().setProfile(makeProfile({ age: 16, ...placeholder }));
    expect(useStore.getState().macroGoals).toBeNull();
    const diagnostics = useStore.getState().goalDiagnostics;
    expect(diagnostics[diagnostics.length - 1]).toMatchObject({
      kind: 'safety-clamp',
      reason: 'needs-body-stats',
      beforeKcal: 1500,
    });
  });

  it('real-stat adult deficit clamps to maintenance when age becomes 16', () => {
    seedStore({ profile: makeProfile({ age: 25 }), macroGoals: { ...deficit } });
    useStore.getState().setProfile(makeProfile({ age: 16 }));
    const goals = useStore.getState().macroGoals!;
    const maintenance = minorMaintenanceFor(makeProfile({ age: 16 }), 'light')!;
    expect(Math.abs(goals.calories - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
  });

  it('age edit to unknown (DOB removed) with placeholder stats blocks too', () => {
    seedStore({
      profile: makeProfile({ age: 25, ...placeholder }),
      macroGoals: { ...deficit },
    });
    useStore.getState().setProfile(makeProfile({ age: undefined, ...placeholder }));
    expect(useStore.getState().macroGoals).toBeNull();
  });
});

describe('P4-K1S backup restore + sync pull + display', () => {
  it('backup restore enforces minor clamp on macroGoals', () => {
    const ok = useStore.getState().importAllData({
      profile: { ...makeProfile({ age: 16, ...placeholder }) },
      macroGoals: { ...deficit },
      workouts: [],
      meals: [],
    } as never);
    expect(ok).toBe(true);
    expect(useStore.getState().macroGoals).toBeNull();
  });

  it('backup restore with real stats clamps to maintenance, adult untouched', () => {
    useStore.getState().importAllData({
      profile: { ...makeProfile({ age: 16 }) },
      macroGoals: { ...deficit },
      workouts: [],
      meals: [],
    } as never);
    expect(useStore.getState().macroGoals!.calories).toBeGreaterThan(1500);

    seedStore();
    useStore.getState().importAllData({
      profile: { ...makeProfile({ age: 25, ...placeholder }) },
      macroGoals: { ...deficit },
      workouts: [],
      meals: [],
    } as never);
    expect(useStore.getState().macroGoals?.calories).toBe(1500);
  });

  it('sync pull pair enforcement: pulled minor profile blocks local deficit', () => {
    const updates: Record<string, any> = {
      profile: makeProfile({ age: 16, ...placeholder }),
    };
    enforcePulledMacroGoals(updates, {
      profile: makeProfile({ age: 25, ...placeholder }),
      macroGoals: { ...deficit },
      trainingProfile: { activityLevel: 'light' },
    });
    expect(updates.macroGoals).toBeNull();
  });

  it('sync pull pair enforcement: pulled deficit beside minor clamps', () => {
    const updates: Record<string, any> = { macroGoals: { ...deficit } };
    enforcePulledMacroGoals(updates, {
      profile: makeProfile({ age: 16 }),
      macroGoals: null,
      trainingProfile: { activityLevel: 'light' },
    });
    expect(updates.macroGoals.calories).toBeGreaterThan(1500);
  });

  it('display never shows deficit for minor/unknown without real stats', () => {
    expect(
      effectiveMacroGoals(deficit, makeProfile({ age: 16, ...placeholder })),
    ).toBeNull();
    expect(
      effectiveMacroGoals(deficit, makeProfile({ age: undefined, ...placeholder })),
    ).toBeNull();
    // Adult placeholder stored goals still win (their own numbers).
    expect(effectiveMacroGoals(deficit, makeProfile({ age: 25, ...placeholder }))).toBe(
      deficit,
    );
  });

  it('unknown-age fasting display is maintenance, not ×0.7', () => {
    const profile = { ...makeProfile({ age: undefined }), activityLevel: 'light' as const };
    const maintenance = unknownAgeMaintenanceFor(profile, 'light')!;
    const base: MacroGoals = { calories: maintenance, proteinG: 108, carbsG: 300, fatG: 70 };
    const out = dayScaledGoals(base, 'one_meal_fast', profile)!;
    expect(Math.abs(out.calories - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    const festival = dayScaledGoals(base, 'festival_feast', profile)!;
    expect(Math.abs(festival.calories - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
  });
});

describe('P4-K1S AI receipt honesty + gram-only reconciliation', () => {
  it('unknown-age deficit action receipt reports clamped stored numbers', () => {
    const profile = makeProfile({ age: undefined });
    const maintenance = unknownAgeMaintenanceFor(profile, 'light')!;
    const existing: MacroGoals = {
      calories: maintenance,
      proteinG: 108,
      carbsG: 300,
      fatG: 70,
    };
    seedStore({ profile, macroGoals: { ...existing } });
    const result = applyMacroGoalsAction(
      { type: 'set_macro_goals', calories: 1500 },
      { ...existing },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.receipt.applied.calories).toBe(
        useStore.getState().macroGoals?.calories,
      );
      expect(Math.abs(result.receipt.applied.calories - maintenance)).toBeLessThanOrEqual(
        MINOR_MAINTENANCE_TOLERANCE_KCAL,
      );
    }
  });

  it('AI gram-only action cannot hide a deficit for a minor', () => {
    const profile = makeProfile({ age: 16 });
    const maintenance = minorMaintenanceFor(profile, 'light')!;
    const existing: MacroGoals = {
      calories: maintenance,
      proteinG: 108,
      carbsG: 300,
      fatG: 70,
    };
    seedStore({ profile, macroGoals: { ...existing } });
    const result = applyMacroGoalsAction(
      { type: 'set_macro_goals', carbsG: 10, fatG: 10 },
      { ...existing },
    );
    expect(result.ok).toBe(true);
    const stored = useStore.getState().macroGoals!;
    const sum = stored.proteinG * 4 + stored.carbsG! * 4 + stored.fatG! * 9;
    expect(Math.abs(sum - stored.calories)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    if (result.ok) expect(result.receipt.applied.carbsG).toBe(stored.carbsG);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P4-C2P — caps residual
// ─────────────────────────────────────────────────────────────────────────────

describe('P4-C2P caps', () => {
  it('addPR caps weightKg/weightLbs/oneRepMax at 500 / 1102.3 / 500', () => {
    const added = useStore.getState().addPR({
      id: 'pr-huge',
      exercise: 'Squat',
      weightKg: 99999,
      weightLbs: 99999,
      reps: 1,
      oneRepMax: 99999,
      date: '2026-01-01',
    } as never);
    expect(added).toBe(true);
    const pr = useStore.getState().prs[0];
    expect(pr.weightKg).toBe(500);
    expect(pr.weightLbs).toBe(1102.3);
    expect(pr.oneRepMax).toBe(500);
  });

  it('CSV import clamps rows before PR derivation', () => {
    const csv = [
      'Date,Exercise,Weight,Reps',
      '2026-01-01,Squat,99999,500',
      '2026-01-02,Bench Press,100,5',
    ].join('\n');
    const result = parseWorkoutCSV(csv);
    const squatSet = result.workouts
      .flatMap((w) => w.exercises)
      .find((e) => e.name === 'Squat')!.sets[0];
    expect(squatSet.weight).toBe(500);
    expect(squatSet.reps).toBe(100);
    const squatPr = result.newPRs.find((p) => p.exercise === 'Squat')!;
    expect(squatPr.weightKg).toBe(500);
    expect(squatPr.oneRepMax).toBeLessThanOrEqual(500);
    expect(squatPr.reps).toBe(100);
  });

  it('persist-sanitize clamps prs and prTargets', () => {
    const { state } = sanitizeStateSlices({
      prs: [
        {
          id: 'p1',
          exercise: 'Squat',
          weightKg: 99999,
          weightLbs: 99999,
          oneRepMax: 99999,
          reps: 500,
          date: '2026-01-01',
        },
      ],
      prTargets: { Squat: 99999, Bench: -5, Deadlift: 'junk' },
    });
    const pr = (state.prs as any[])[0];
    expect(pr.weightKg).toBe(500);
    expect(pr.weightLbs).toBe(1102.3);
    expect(pr.oneRepMax).toBe(500);
    expect(pr.reps).toBe(100);
    expect(state.prTargets).toEqual({ Squat: 500 });
  });

  it('setPRTarget capped; junk is a no-op', () => {
    useStore.getState().setPRTarget('Squat', 99999);
    expect(useStore.getState().prTargets.Squat).toBe(500);
    useStore.getState().setPRTarget('Bench Press', Number.NaN);
    expect(useStore.getState().prTargets['Bench Press']).toBeUndefined();
  });

  it('share-link plan weights/reps clamp at decode to persist caps', () => {
    const payload = {
      v: 1,
      n: 'Huge Plan',
      ex: [
        { n: 'Squat', s: 3, r: 200, w: 1000, u: 'kg' },
        { n: 'Bench Press', s: 3, r: 5, w: 5000, u: 'lbs' },
      ],
    };
    const b64 = Buffer.from(JSON.stringify(payload), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const decoded = decodeProgramFromHash(`v1_${b64}`)!;
    expect(decoded.exercises[0].targetWeight).toBe(500);
    expect(decoded.exercises[0].targetReps).toBe(100);
    expect(decoded.exercises[1].targetWeight).toBe(1102.3);
  });

  it('custom-food numerics capped at create and update', () => {
    const created = useStore.getState().addCustomFood({
      name: 'Huge Dal',
      calories: 999999,
      proteinG: 99999,
      carbsG: 99999,
      fatG: 99999,
      defaultQuantity: 9999999,
      unit: 'g',
    });
    expect(created.calories).toBe(10000);
    expect(created.proteinG).toBe(2000);
    expect(created.defaultQuantity).toBe(100000);
    useStore.getState().updateCustomFood(created.id, { calories: 888888 });
    expect(useStore.getState().customFoods[0].calories).toBe(10000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P4-P3V + diet lows
// ─────────────────────────────────────────────────────────────────────────────

describe('P4-P3V diet-specific feasibility copy', () => {
  it('vegan copy never suggests whey/paneer/eggs; veg copy may', () => {
    expect(en['meals.proteinFeasibilityNoteVegan']).not.toMatch(/whey|paneer|egg/i);
    expect(en['meals.proteinFeasibilityNoteVegan']).toMatch(/soya|tofu|dal/i);
    expect(hi['meals.proteinFeasibilityNoteVegan']).not.toContain('पनीर');
    expect(hi['meals.proteinFeasibilityNoteVegan']).not.toContain('वे)');
    expect(en['meals.proteinFeasibilityNoteVegetarian']).toMatch(/paneer/);
    expect(en['meals.proteinFeasibilityNoteEggitarian']).toMatch(/eggs/);
    expect(en['meals.proteinFeasibilityNoteUnknown']).not.toMatch(/whey|paneer|egg/i);
    expect(read('src/components/MealsPage.tsx')).toContain(
      'meals.proteinFeasibilityNoteVegan',
    );
  });

  it('unknown diet protein target capped at 1.8 until answered', () => {
    const unknown = calculateRecommendedMacroGoals(
      70, 'lose_fat', 'female', 165, 27, 'light', 'unknown',
    );
    expect(unknown.proteinG).toBe(126); // 70 × 1.8, was 154 (2.2)
    expect(assessProteinFeasibility(2.2, 'unknown')).toMatchObject({
      prescribedPerKg: 1.8,
      capped: true,
      demanding: true,
    });
    const answered = calculateRecommendedMacroGoals(
      70, 'lose_fat', 'female', 165, 27, 'light', 'non_vegetarian',
    );
    expect(answered.proteinG).toBe(154);
  });

  it('FuelPrefs re-asks once when diet unknown, never after re-ask/answer', () => {
    const unknownProfile = {
      dietPreference: 'non_vegetarian' as const,
      dietPreferenceSource: 'default' as const,
    };
    expect(
      shouldShowFuelPrefsPrompt({ asked: false, dietReasked: false, profile: unknownProfile }),
    ).toBe(true);
    // Pre-Batch-15 dismisser: asked forever-flag set, diet unknown → re-ask.
    expect(
      shouldShowFuelPrefsPrompt({ asked: true, dietReasked: false, profile: unknownProfile }),
    ).toBe(true);
    expect(
      shouldShowFuelPrefsPrompt({ asked: true, dietReasked: true, profile: unknownProfile }),
    ).toBe(false);
    expect(
      shouldShowFuelPrefsPrompt({
        asked: true,
        dietReasked: false,
        profile: { dietPreference: 'vegetarian', dietPreferenceSource: 'user' },
      }),
    ).toBe(false);
    const meals = read('src/components/MealsPage.tsx');
    expect(meals).toContain('ascend_fuel_prefs_diet_reasked_v1');
    expect(meals).toContain('shouldShowFuelPrefsPrompt');
  });

  it('summary diet reads Not asked yet, not seeded non-vegetarian', () => {
    expect(en['onboarding.summaryDietNotAsked']).toBe('Not asked yet');
    expect(hi['onboarding.summaryDietNotAsked']).toMatch(/[ऀ-ॿ]/);
    expect(read('src/components/Onboarding.tsx')).toContain(
      'onboarding.summaryDietNotAsked',
    );
  });

  it('Hindi FuelPrefs title and hint are distinct and meaningful', () => {
    expect(hi['fuelPrefs.title']).not.toBe(hi['fuelPrefs.hint']);
    expect(hi['fuelPrefs.title']).toMatch(/[ऀ-ॿ]/);
    expect(hi['fuelPrefs.hint']!.length).toBeGreaterThan(hi['fuelPrefs.title']!.length);
    expect(en['fuelPrefs.title']).not.toBe(en['fuelPrefs.hint']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P4-A3W — Adapt floors
// ─────────────────────────────────────────────────────────────────────────────

describe('P4-A3W Adapt bar/light floors', () => {
  const set = (partial: Partial<WorkoutSet>): WorkoutSet =>
    ({ weight: 60, reps: 8, unit: 'kg', completed: false, ...partial }) as WorkoutSet;
  const adapt = (exercises: WorkoutExercise[]) =>
    adaptWorkoutForConstraints(exercises, { type: 'readiness' }).adaptedExercises;

  it('empty-bar warmup never scales below the bar (20 kg / 45 lbs)', () => {
    const kg = adapt([
      { name: 'Squat', sets: [set({ weight: 20, isWarmup: true }), set({ weight: 100 })] },
    ]);
    expect(kg[0].sets[0].weight).toBe(20);
    const lbs = adapt([
      {
        name: 'Bench Press',
        sets: [
          set({ weight: 45, unit: 'lbs', isWarmup: true }),
          set({ weight: 225, unit: 'lbs' }),
        ],
      },
    ]);
    expect(lbs[0].sets[0].weight).toBe(45);
    expect(lbs[0].sets[1].weight).toBe(205);
  });

  it('barbell warmup just above bar floors at the bar, never below', () => {
    const out = adapt([
      { name: 'Squat', sets: [set({ weight: 22.5, isWarmup: true }), set({ weight: 60 })] },
    ]);
    expect(out[0].sets[0].weight).toBe(20);
  });

  it('light working loads are not halved (2.5 kg / 5 lbs stay, RPE capped)', () => {
    const kg = adapt([{ name: 'Dumbbell Curl', sets: [set({ weight: 2.5, rpe: 9 })] }]);
    expect(kg[0].sets[0].weight).toBe(2.5);
    expect(kg[0].sets[0].rpe).toBe(7.5);
    const lbs = adapt([
      { name: 'Dumbbell Curl', sets: [set({ weight: 5, unit: 'lbs', rpe: 9 })] },
    ]);
    expect(lbs[0].sets[0].weight).toBe(5);
  });

  it('reduction never exceeds 20% on light loads that do reduce', () => {
    const out = adapt([{ name: 'Dumbbell Curl', sets: [set({ weight: 10 })] }]);
    expect(out[0].sets[0].weight).toBeGreaterThanOrEqual(8);
    expect(out[0].sets[0].weight).toBeLessThan(10);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// LOWs — e1RM exactness, peak, voice, chips, toasts, theme grid
// ─────────────────────────────────────────────────────────────────────────────

describe('P4 LOWs', () => {
  it('e1RM line: 225 lbs single reads 225, not 225.1', () => {
    const pr = { weightKg: 102.1, weightLbs: 225, reps: 1, oneRepMax: 102.1 };
    expect(prE1RMInUnit(pr, 'lbs')).toBe(225);
    // Multi-rep derives in display unit without kg roundtrip.
    const dbl = { weightKg: 89.8, weightLbs: 198, reps: 2, oneRepMax: 95.8 };
    expect(prE1RMInUnit(dbl, 'lbs')).toBe(211.2);
    // Bodyweight total basis preserved.
    const pullup = { weightKg: 20, weightLbs: 44.1, reps: 1, oneRepMax: 100 };
    expect(prE1RMInUnit(pullup, 'kg')).toBe(100);
  });

  it('All-Time peak ranks like-for-like: tested 200×1 beats estimated 198×2', () => {
    const tested = { id: 'tested', oneRepMax: 200, reps: 1 };
    const estimated = { id: 'estimated', oneRepMax: 211.2, reps: 2 };
    expect(allTimePeakPR([estimated, tested])?.id).toBe('tested');
    expect(allTimePeakPR([tested, estimated])?.id).toBe('tested');
    // Badge separates tested vs estimated: even a stronger
    // estimate does not dethrone the tested single; with no
    // tested single, the best estimate peaks.
    const stronger = { id: 'stronger', oneRepMax: 220, reps: 2 };
    expect(allTimePeakPR([tested, stronger])?.id).toBe('tested');
    expect(allTimePeakPR([estimated, stronger])?.id).toBe('stronger');
    expect(read('src/components/PRsPage.tsx')).toContain('allTimePeakPR(g.prs)');
  });

  it('voice slang: plate and a half / half plate, unit-aware', () => {
    expect(
      parseHinglishWorkoutVoice('bench plate and a half pe five', 'Bench Press', 'lbs'),
    ).toMatchObject({ weight: 180, unit: 'lbs', reps: 5 });
    expect(
      parseHinglishWorkoutVoice('bench half plate pe five', 'Bench Press', 'lbs'),
    ).toMatchObject({ weight: 90, unit: 'lbs', reps: 5 });
    expect(
      parseHinglishWorkoutVoice('squat plate and a half pe three', 'Squat', 'kg'),
    ).toMatchObject({ weight: 80, unit: 'kg', reps: 3 });
    expect(
      parseHinglishWorkoutVoice('squat half plate pe eight', 'Squat', 'kg'),
    ).toMatchObject({ weight: 40, unit: 'kg', reps: 8 });
  });

  it('plate preset chips are at least 44px wide', () => {
    expect(read('src/components/PlateCalculatorModal.tsx')).toContain(
      'min-h-[44px] min-w-[44px]',
    );
  });

  it('save-toast gaps wired: copy-day/PR/body-metric/plan/custom-food', () => {
    const meals = read('src/components/MealsPage.tsx');
    expect(meals).toContain('P4-C4T copy-day save');
    expect(meals).toContain('P4-C4T custom-food save');
    expect(read('src/components/PRsPage.tsx')).toContain('P4-C4T PR save');
    expect(read('src/components/BodyMetricsModal.tsx')).toContain(
      'P4-C4T body-metric save',
    );
    expect(read('src/components/WorkoutPage.tsx')).toContain('P4-C4T plan save');
    expect(read('src/components/ImportProgramModal.tsx')).toContain('P4-C4T plan save');
    // Helper flushes first so non-flushing actions read reality.
    expect(read('src/lib/save-health-toast.ts')).toContain('flushMainStorePersist()');
  });

  it('Settings theme picker collapses like P3-I4 instead of fixed grid-cols-3', () => {
    const settings = read('src/components/SettingsView.tsx');
    expect(settings).toContain(
      'grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))]',
    );
  });

  it('i18n parity: every en key exists in hi and vice versa', () => {
    const enKeys = Object.keys(en).sort();
    const hiKeys = Object.keys(hi).sort();
    expect(hiKeys).toEqual(enKeys);
  });
});
