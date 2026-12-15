/**
 * Batch 15 Part C — persona product findings:
 *  P3-K1 minor/unknown-age skip-stats calorie-write bypass (HIGH)
 *  P3-P1 diet never asked → safe pool until answered
 *  P3-P2 AI coach diet-aware (context + system-prompt rule)
 *  P3-R1 Hindi English leaks (Welcome / FuelPrefs / AI-report buttons)
 *  P3-A1 lbs PR exactness (225 stays 225.0)
 *  P3-A2 e1RM discontinuity — like-for-like minting + estimated label
 *  P3-A3 Adapt readiness reduces load, primary included, logged immutable
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { calorieTargetWriteBlocked } from '../src/lib/minor-targets';
import { applyMacroGoalsAction, undoMacroGoals } from '../src/lib/coach-action-executor';
import {
  getProteinGapSuggestion,
  resolveDietForSuggestions,
} from '../src/lib/nutrition-coach';
import {
  buildCoachChatContext,
  buildCoachChatSystemPrompt,
  type CoachChatUserData,
} from '../src/lib/coach-chat';
import {
  computeSessionBest,
  gateSessionOutcome,
  outcomeNote,
  prComparisonE1RMKg,
  priorPRBests,
} from '../src/lib/pr-reevaluation';
import { adaptWorkoutForConstraints } from '../src/lib/lifter-twin';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';
import { useStore } from '../src/lib/store';
import type { MacroGoals, UserProfile, WorkoutExercise, WorkoutSet } from '../src/lib/types';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

function makeProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u-batch15c',
    name: 'Test Athlete',
    gender: 'male',
    bodyweightKg: 60,
    bodyweightLbs: 132.3,
    heightCm: 175,
    age: 25,
    unit: 'kg',
    createdAt: '2026-01-01T00:00:00.000Z',
    goals: ['build_muscle'],
    bodyweightSource: 'user',
    heightSource: 'user',
    ...overrides,
  };
}

const placeholder = { bodyweightSource: 'default', heightSource: 'default' } as const;

function seedStore(overrides: Record<string, unknown> = {}) {
  useStore.setState({
    profile: makeProfile(),
    macroGoals: null,
    trainingProfile: { activityLevel: 'light' },
    goals: ['build_muscle'],
    bodyMetrics: [],
    ...overrides,
  } as never);
}

beforeEach(() => seedStore());

// ─────────────────────────────────────────────────────────────────────────────
// P3-K1 — skip-stats bypass closed at every write path
// ─────────────────────────────────────────────────────────────────────────────

describe('P3-K1 calorieTargetWriteBlocked predicate', () => {
  it('blocks minor + unknown-age placeholder-stat profiles only', () => {
    expect(calorieTargetWriteBlocked(makeProfile({ age: 16, ...placeholder }))).toBe(true);
    expect(calorieTargetWriteBlocked(makeProfile({ age: undefined, ...placeholder }))).toBe(true);
    expect(calorieTargetWriteBlocked(makeProfile({ age: 12, ...placeholder }))).toBe(true);
    expect(calorieTargetWriteBlocked(null)).toBe(true);
    // Real stats → the maintenance clamp has a figure; not blocked.
    expect(calorieTargetWriteBlocked(makeProfile({ age: 16 }))).toBe(false);
    expect(calorieTargetWriteBlocked(makeProfile({ age: undefined }))).toBe(false);
    // Known-age adult may type their own target with placeholder stats.
    expect(calorieTargetWriteBlocked(makeProfile({ age: 25, ...placeholder }))).toBe(false);
    expect(calorieTargetWriteBlocked(makeProfile({ age: 18, ...placeholder }))).toBe(false);
  });
});

describe('P3-K1 store setter is the backstop', () => {
  const deficit: MacroGoals = { calories: 1500, proteinG: 108, carbsG: 150, fatG: 50 };

  it('minor who skipped stats cannot save a deficit target manually', () => {
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: null });
    expect(useStore.getState().setMacroGoals(deficit, 'manual')).toBeNull();
    expect(useStore.getState().macroGoals).toBeNull();
  });

  it('unknown-age placeholder profile is blocked the same way', () => {
    seedStore({ profile: makeProfile({ age: undefined, ...placeholder }), macroGoals: null });
    expect(useStore.getState().setMacroGoals(deficit, 'manual')).toBeNull();
    expect(useStore.getState().macroGoals).toBeNull();
  });

  it('a blocked write leaves existing goals untouched and returns them', () => {
    const existing: MacroGoals = { calories: 2100, proteinG: 120, carbsG: 220, fatG: 65 };
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: existing });
    expect(useStore.getState().setMacroGoals(deficit, 'coach')).toEqual(existing);
    expect(useStore.getState().macroGoals).toEqual(existing);
  });

  it('gram-only write keeping the stored calories still lands', () => {
    const existing: MacroGoals = { calories: 2100, proteinG: 120, carbsG: 220, fatG: 65 };
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: existing });
    const stored = useStore.getState().setMacroGoals({ ...existing, proteinG: 140 }, 'coach');
    expect(stored?.calories).toBe(2100);
    expect(stored?.proteinG).toBe(140);
  });

  it('clearing targets stays allowed; adult placeholder manual save still works', () => {
    seedStore({
      profile: makeProfile({ age: 16, ...placeholder }),
      macroGoals: { calories: 2100, proteinG: 120 },
    });
    useStore.getState().setMacroGoals(null);
    expect(useStore.getState().macroGoals).toBeNull();

    seedStore({ profile: makeProfile({ age: 25, ...placeholder }), macroGoals: null });
    expect(useStore.getState().setMacroGoals(deficit, 'manual')?.calories).toBe(1500);
  });

  it('once real stats exist the minor clamp (not the block) governs', () => {
    seedStore({ profile: makeProfile({ age: 16 }), macroGoals: null });
    const stored = useStore.getState().setMacroGoals(deficit, 'manual');
    expect(stored).not.toBeNull();
    expect(stored!.calories).toBeGreaterThan(1500 + 100); // clamped up to maintenance
  });
});

describe('P3-K1 coach-action executor', () => {
  it('calorie action for a skip-stats minor is blocked needs-body-stats, writes nothing', () => {
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: null });
    const result = applyMacroGoalsAction(
      { type: 'set_macro_goals', calories: 1500, proteinG: 108 },
      null,
    );
    expect(result).toEqual({ ok: false, stale: false, blocked: 'needs-body-stats' });
    expect(useStore.getState().macroGoals).toBeNull();
  });

  it('calorie-changing action over existing goals is blocked; gram-only applies', () => {
    const existing: MacroGoals = { calories: 2100, proteinG: 120, carbsG: 220, fatG: 65 };
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: { ...existing } });
    expect(
      applyMacroGoalsAction({ type: 'set_macro_goals', calories: 1500 }, { ...existing }),
    ).toEqual({ ok: false, stale: false, blocked: 'needs-body-stats' });
    const gramOnly = applyMacroGoalsAction(
      { type: 'set_macro_goals', proteinG: 140 },
      { ...existing },
    );
    expect(gramOnly.ok).toBe(true);
    expect(useStore.getState().macroGoals?.calories).toBe(2100);
    expect(useStore.getState().macroGoals?.proteinG).toBe(140);
  });

  it('unknown-age placeholder calorie action is blocked too', () => {
    seedStore({ profile: makeProfile({ age: undefined, ...placeholder }), macroGoals: null });
    expect(
      applyMacroGoalsAction({ type: 'set_macro_goals', calories: 1500, proteinG: 108 }, null),
    ).toEqual({ ok: false, stale: false, blocked: 'needs-body-stats' });
  });

  it('undo cannot reinstate a different calorie target for a blocked profile', () => {
    const applied: MacroGoals = { calories: 2100, proteinG: 120 };
    seedStore({ profile: makeProfile({ age: 16, ...placeholder }), macroGoals: { ...applied } });
    expect(
      undoMacroGoals({ previous: { calories: 1500, proteinG: 108 }, applied }),
    ).toEqual({ ok: false, stale: true });
    expect(useStore.getState().macroGoals?.calories).toBe(2100);
  });

  it('honest UI message exists en/hi and the manual/coach surfaces use it', () => {
    expect(en['goals.blockedNeedsBodyStats']).toContain('not saved');
    expect(hi['goals.blockedNeedsBodyStats']).toMatch(/[ऀ-ॿ]/);
    expect(read('src/components/MealsPage.tsx')).toContain("t('goals.blockedNeedsBodyStats')");
    expect(read('src/components/HomePage.tsx')).toContain("t('goals.blockedNeedsBodyStats')");
    expect(read('src/components/CoachActionCard.tsx')).toContain('calorieTargetWriteBlocked');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P3-P1 — diet asked / safe pool until answered
// ─────────────────────────────────────────────────────────────────────────────

describe('P3-P1 resolveDietForSuggestions', () => {
  it('seeded default is unanswered; a picked diet is the answer', () => {
    expect(
      resolveDietForSuggestions({ dietPreference: 'non_vegetarian', dietPreferenceSource: 'default' }),
    ).toBe('unknown');
    expect(
      resolveDietForSuggestions({ dietPreference: 'non_vegetarian', dietPreferenceSource: 'user' }),
    ).toBe('non_vegetarian');
    expect(
      resolveDietForSuggestions({ dietPreference: 'vegetarian', dietPreferenceSource: 'user' }),
    ).toBe('vegetarian');
  });

  it('legacy profiles: restrictive diet counts as chosen, non-veg stays unanswered', () => {
    expect(resolveDietForSuggestions({ dietPreference: 'vegetarian' })).toBe('vegetarian');
    expect(resolveDietForSuggestions({ dietPreference: 'vegan' })).toBe('vegan');
    expect(resolveDietForSuggestions({ dietPreference: 'non_vegetarian' })).toBe('unknown');
    expect(resolveDietForSuggestions(null)).toBe('unknown');
    expect(resolveDietForSuggestions({})).toBe('unknown');
  });

  it('unknown diet never suggests chicken/eggs/fish/dairy', () => {
    for (const gap of [20, 40, 80]) {
      const s = getProteinGapSuggestion({
        diet: 'unknown',
        proteinLoggedG: 120 - gap,
        proteinTargetG: 120,
        hour: 19,
      });
      expect(s).not.toBeNull();
      expect(s!.anchor.detail.toLowerCase()).not.toMatch(
        /chicken|egg|fish|paneer|milk|whey|yogurt|curd/,
      );
    }
  });

  it('answered diets keep their pools (vegetarian: no meat/egg; non-veg may get meat)', () => {
    const veg = getProteinGapSuggestion({
      diet: 'vegetarian', proteinLoggedG: 80, proteinTargetG: 120, hour: 19,
    });
    expect(veg!.anchor.detail.toLowerCase()).not.toMatch(/chicken|egg|fish/);
    const nonVeg = getProteinGapSuggestion({
      diet: 'non_vegetarian', proteinLoggedG: 80, proteinTargetG: 120, hour: 19,
    });
    expect(nonVeg).not.toBeNull();
  });

  it('FuelPrefsPrompt asks diet; onboarding seeds it unanswered', () => {
    const prompt = read('src/components/FuelPrefsPrompt.tsx');
    expect(prompt).toContain('DIET_OPTIONS');
    expect(prompt).toContain("dietPreferenceSource: 'user'");
    expect(prompt).toContain('resolveDietForSuggestions');
    expect(read('src/components/Onboarding.tsx')).toContain("dietPreferenceSource: 'default'");
    expect(read('src/components/DietPreferencePicker.tsx')).toContain(
      "dietPreferenceSource: 'user'",
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P3-P2 — AI coach diet-aware
// ─────────────────────────────────────────────────────────────────────────────

const coachData = (overrides: Partial<CoachChatUserData> = {}): CoachChatUserData => ({
  bodyweightKg: 60,
  unit: 'kg',
  goal: null,
  experience: null,
  daysPerWeek: null,
  athleteFacts: [],
  lifts: [],
  painEpisodes: [],
  flaggedFamilies: [],
  activeBlock: null,
  adoptedPlanNames: [],
  todaySession: null,
  recentWorkouts: [],
  prs: [],
  readiness: null,
  perMuscle: [],
  weeklyReviews: [],
  mealsToday: null,
  macroGoals: null,
  bodyMetricsLatest: null,
  checkinToday: null,
  ...overrides,
});

describe('P3-P2 coach chat diet', () => {
  it('context carries the diet; unknown renders as not set', () => {
    expect(
      buildCoachChatContext(coachData({ dietPreference: 'vegetarian' })).contextText,
    ).toContain('Diet: vegetarian');
    expect(
      buildCoachChatContext(coachData({ dietPreference: 'unknown' })).contextText,
    ).toContain('Diet: not set');
  });

  it('system prompt bans diet-violating foods per diet', () => {
    const veg = buildCoachChatSystemPrompt({ language: 'en', hasData: true, dietPreference: 'vegetarian' });
    expect(veg).toContain('vegetarian');
    expect(veg).toMatch(/NEVER suggest meat, chicken, fish, seafood, or eggs/);
    const vegan = buildCoachChatSystemPrompt({ language: 'en', hasData: true, dietPreference: 'vegan' });
    expect(vegan).toMatch(/NEVER suggest meat.*dairy, whey, or honey/);
    const unknown = buildCoachChatSystemPrompt({ language: 'en', hasData: true });
    expect(unknown).toMatch(/not set a diet preference/);
    expect(unknown).toMatch(/NEVER suggest meat, chicken, fish, seafood, eggs, or dairy/);
  });

  it('client sends resolved diet and the route enum-validates it', () => {
    expect(read('src/components/CoachChatSection.tsx')).toContain(
      'dietPreference: resolveDietForSuggestions(profile)',
    );
    const route = read('src/app/api/ai/coach-chat/route.ts');
    expect(route).toContain("rawContext.dietPreference === 'vegetarian'");
    expect(route).toContain('dietPreference });');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P3-R1 — Hindi English leaks
// ─────────────────────────────────────────────────────────────────────────────

describe('P3-R1 first-run surfaces go through i18n', () => {
  it('Welcome restore banner, FuelPrefs labels/errors, AI-report buttons', () => {
    const welcome = read('src/components/onboarding/WelcomeScreen.tsx');
    expect(welcome).toContain("t('onboarding.restoreTitle')");
    expect(welcome).not.toContain('Previous training history found');
    expect(welcome).not.toContain('Restore Saved Data');

    const prompt = read('src/components/FuelPrefsPrompt.tsx');
    expect(prompt).toContain("t('fuelPrefs.activity')");
    expect(prompt).not.toContain('Desk job');
    expect(prompt).not.toContain('Weight must be between');
    expect(prompt).not.toContain('>Activity<');

    expect(read('src/components/BarcodeScannerModal.tsx')).toContain(
      "t('common.reportAiExtraction')",
    );
    expect(read('src/components/BarcodeScannerModal.tsx')).not.toContain(
      'Report this AI extraction',
    );
    expect(read('src/components/ScanMealModal.tsx')).toContain("t('common.reportAiResult')");
    expect(read('src/components/ScanMealModal.tsx')).not.toContain('Report this AI result');
  });

  it('new keys exist en/hi with real Hindi', () => {
    const keys = [
      'common.reportAiExtraction',
      'common.reportAiResult',
      'onboarding.restoreTitle',
      'onboarding.restoreBody',
      'onboarding.restoreAction',
      'fuelPrefs.activity',
      'fuelPrefs.activitySedentary',
      'fuelPrefs.activityLight',
      'fuelPrefs.activityActive',
      'fuelPrefs.activityVeryActive',
      'fuelPrefs.weight',
      'fuelPrefs.height',
      'fuelPrefs.weightRangeKg',
      'fuelPrefs.weightRangeLbs',
      'fuelPrefs.heightRangeCm',
      'fuelPrefs.heightRangeIn',
      'fuelPrefs.dietHint',
      'settings.dietNotSet',
      'prs.estimatedOneRmPr',
      'goals.blockedNeedsBodyStats',
    ] as const;
    for (const key of keys) {
      expect(en[key], key).toBeTruthy();
      expect(hi[key], key).toBeTruthy();
      expect(hi[key], key).toMatch(/[ऀ-ॿ]/);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P3-A1 / P3-A2 — PR exactness and like-for-like minting
// ─────────────────────────────────────────────────────────────────────────────

const doneSet = (partial: Partial<WorkoutSet>): WorkoutSet =>
  ({ weight: 100, reps: 1, unit: 'kg', completed: true, status: 'completed', ...partial }) as WorkoutSet;

describe('P3-A1 lbs PRs keep exact lbs', () => {
  it('225 lbs single mints weightLbs 225.0, not 225.1', () => {
    const best = computeSessionBest(
      'Bench Press',
      [doneSet({ weight: 225, reps: 1, unit: 'lbs' })],
      [],
      80,
    );
    const outcome = gateSessionOutcome(best, 0);
    expect(outcome?.weightLbs).toBe(225);
    expect(outcome?.weightKg).toBe(102.1);
  });

  it('rep PR at a lbs load keeps exact lbs too', () => {
    const history = [
      {
        id: 'h1',
        date: '2026-12-01',
        exercises: [{ name: 'Bench Press', sets: [doneSet({ weight: 225, reps: 5, unit: 'lbs' })] }],
      },
    ] as never;
    const best = computeSessionBest(
      'Bench Press',
      [doneSet({ weight: 225, reps: 8, unit: 'lbs' })],
      history,
      80,
      '2026-12-10',
    );
    expect(best.bestRepPR?.weightLbs).toBe(225);
  });
});

describe('P3-A2 e1RM discontinuity / tested-vs-estimated', () => {
  it('comparison value removes the reps=1→2 jump', () => {
    expect(prComparisonE1RMKg(200, 1)).toBe(200);
    // 190×2 raw e1RM 202.7 compares as ~196.3 — below a tested 200.
    expect(prComparisonE1RMKg(190 * (1 + 2 / 30), 2)).toBeCloseTo(196.3, 1);
    expect(prComparisonE1RMKg(190 * (1 + 2 / 30), 2)).toBeLessThan(200);
  });

  it('190×2 does not dethrone a tested 200×1', () => {
    const priors = priorPRBests([{ oneRepMax: 200, reps: 1 }]);
    const best = computeSessionBest('Bench Press', [doneSet({ weight: 190, reps: 2 })], [], 80);
    expect(gateSessionOutcome(best, priors.comparisonKg, priors.testedKg)).toBeNull();
  });

  it('a double that genuinely estimates past the single mints, labeled estimated', () => {
    const priors = priorPRBests([{ oneRepMax: 200, reps: 1 }]);
    const best = computeSessionBest('Bench Press', [doneSet({ weight: 198, reps: 2 })], [], 80);
    const outcome = gateSessionOutcome(best, priors.comparisonKg, priors.testedKg);
    expect(outcome?.kind).toBe('1rm');
    expect(outcome?.estimated).toBe(true);
    expect(outcomeNote(outcome!, false, 'kg')).toBe('Estimated 1RM PR');
  });

  it('a tested single is judged against tested singles, not an old estimate', () => {
    // Standing estimated record from 190×2 (stored e1RM 202.7).
    const priors = priorPRBests([{ oneRepMax: 202.7, reps: 2 }]);
    expect(priors.testedKg).toBe(0);
    const best = computeSessionBest('Bench Press', [doneSet({ weight: 200, reps: 1 })], [], 80);
    const outcome = gateSessionOutcome(best, priors.comparisonKg, priors.testedKg);
    expect(outcome?.kind).toBe('1rm');
    expect(outcome?.estimated).toBe(false);
    expect(outcomeNote(outcome!, false, 'kg')).toBe('All-Time 1RM PR');
    // But matching the tested best exactly is not a new PR.
    const tied = priorPRBests([{ oneRepMax: 200, reps: 1 }]);
    expect(gateSessionOutcome(best, tied.comparisonKg, tied.testedKg)).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// P3-A3 — Adapt readiness reduces load
// ─────────────────────────────────────────────────────────────────────────────

describe('P3-A3 readiness adapt', () => {
  const set = (partial: Partial<WorkoutSet>): WorkoutSet =>
    ({ weight: 60, reps: 8, unit: 'kg', completed: false, ...partial }) as WorkoutSet;
  const done = (partial: Partial<WorkoutSet> = {}): WorkoutSet =>
    set({ completed: true, status: 'completed', ...partial });

  it('primary pending load drops ~10% plate-rounded; logged sets immutable', () => {
    const exercises: WorkoutExercise[] = [
      {
        name: 'Squat',
        sets: [done({ weight: 100, rpe: 9.5 }), set({ weight: 100, rpe: 9 }), set({ weight: 100 })],
      },
      { name: 'Leg Press', sets: [set({ weight: 80 }), set({ weight: 80 }), set({ weight: 80 })] },
    ];
    const { adaptedExercises, changesSummary } = adaptWorkoutForConstraints(exercises, {
      type: 'readiness',
    });
    // Logged set verbatim; primary pending 100 → 90 (not just RPE label).
    expect(adaptedExercises[0].sets[0]).toMatchObject({ weight: 100, rpe: 9.5, completed: true });
    expect(adaptedExercises[0].sets[1].weight).toBe(90);
    expect(adaptedExercises[0].sets[1].rpe).toBe(7.5);
    expect(adaptedExercises[0].sets[2].weight).toBe(90);
    // Secondary still trims one pending set, remainder reduced 80 → 72.5.
    expect(adaptedExercises[1].sets).toHaveLength(2);
    expect(adaptedExercises[1].sets.every((s) => s.weight === 72.5)).toBe(true);
    expect(changesSummary.join(' ')).toMatch(/Reduced pending loads by ~10%/);
  });

  it('lbs and light loads reduce to loadable steps; bodyweight untouched', () => {
    const exercises: WorkoutExercise[] = [
      { name: 'Bench Press', sets: [set({ weight: 225, unit: 'lbs' })] },
      { name: 'Curl', sets: [set({ weight: 10 }), set({ weight: 0, rpe: 9 })] },
    ];
    const { adaptedExercises } = adaptWorkoutForConstraints(exercises, { type: 'fatigue' });
    expect(adaptedExercises[0].sets[0].weight).toBe(205); // 225×0.9=202.5 → nearest 5
    expect(adaptedExercises[1].sets[0].weight).toBe(8.75); // light load still reduces
    expect(adaptedExercises[1].sets[1].weight).toBe(0);
    expect(adaptedExercises[1].sets[1].rpe).toBe(7.5);
  });
});
