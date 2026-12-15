/**
 * Batch 5b — FUNC-23 (pre-Play audit): onboarding must not commit
 * goals/mode/training profile/macro goals to the persisted store
 * before the profile is applied.
 *
 * The bug: handleFinishCalibration wrote all four while the profile
 * stayed staged in component state. Abandoning at the plan-offer or
 * summary screen left them persisted with profile === null; on retry
 * the stale macroGoals blocked recalculation, and the plan-offer
 * card displayed a minor's target unclamped (setMacroGoals had run
 * its minor clamp against a null profile) before the store silently
 * clamped it at final apply.
 *
 * Coverage:
 *  - staging a commit calls no store setter and leaves the real
 *    store untouched (abandon = never apply = nothing persisted);
 *  - a retry stages fresh values and only those land (the abandoned
 *    attempt cannot win);
 *  - apply order is training profile → profile → macro goals →
 *    goals → user mode, so setMacroGoals clamps against the applied
 *    minor profile and the staged activity level (and setProfile's
 *    re-evaluation of a preserved target does too);
 *  - the plan-offer display numbers for a minor equal the clamped
 *    (maintenance) numbers, for deficit and surplus, staged or
 *    preserved; an adult's numbers pass through unclamped;
 *  - a null staged macroGoals (skipped stats / preserved target)
 *    writes nothing over the existing target;
 *  - end-to-end against the real store: a minor's staged deficit
 *    lands clamped to maintenance at the STAGED activity level even
 *    when a retained training profile carries a different one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyOnboardingCommit,
  onboardingPlanOfferMacroGoals,
  stageOnboardingCommit,
  type OnboardingCommitSetters,
  type OnboardingStagedCommit,
} from '../src/lib/onboarding-staging';
import { calculateMaintenanceCalories } from '../src/lib/macros';
import {
  enforceMinorMacroGoals,
  MINOR_MAINTENANCE_TOLERANCE_KCAL,
} from '../src/lib/minor-targets';
import { useStore } from '../src/lib/store';
import type { MacroGoals, UserProfile } from '../src/lib/types';

const BW = 60;
const HEIGHT = 175;

function makeProfile(age: number, overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: 'u-func23',
    name: 'Test Athlete',
    gender: 'male',
    bodyweightKg: BW,
    bodyweightLbs: 132.3,
    heightCm: HEIGHT,
    bodyweightSource: 'user',
    heightSource: 'user',
    age,
    unit: 'kg',
    dietPreference: 'non_vegetarian',
    createdAt: '2026-01-01T00:00:00.000Z',
    goals: ['lose_fat'],
    userMode: 'beginner',
    ...overrides,
  };
}

/** A target `delta` kcal off the light-activity maintenance figure. */
function goalsOffMaintenance(age: number, delta: number): MacroGoals {
  const maintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, age, 'light');
  return {
    calories: maintenance + delta,
    proteinG: 132,
    carbsG: 200,
    fatG: 60,
    maintenanceCalories: maintenance,
    calorieDelta: delta,
  };
}

function makeCommit(overrides: Partial<OnboardingStagedCommit> = {}): OnboardingStagedCommit {
  return {
    profile: makeProfile(16),
    goals: ['lose_fat'],
    userMode: 'beginner',
    trainingProfile: {
      goal: 'lose_fat',
      experience: 'beginner',
      daysPerWeek: 4,
      preferredDurationMin: 45,
      equipment: 'full_gym',
      activityLevel: 'light',
      preferredSplit: 'upper_lower',
      dislikedExercises: [],
      injuriesOrLimitations: ['knee'],
      coachingStyle: 'balanced',
    },
    macroGoals: goalsOffMaintenance(16, -450),
    ...overrides,
  };
}

function mockSetters(order: string[]): OnboardingCommitSetters {
  return {
    applyProfile: vi.fn(() => order.push('profile')),
    setTrainingProfile: vi.fn(() => order.push('trainingProfile')),
    setMacroGoals: vi.fn(() => order.push('macroGoals')),
    setGoals: vi.fn(() => order.push('goals')),
    setUserMode: vi.fn(() => order.push('userMode')),
  };
}

describe('FUNC-23 staging persists nothing', () => {
  it('staging calls no store setter', () => {
    const order: string[] = [];
    const setters = mockSetters(order);
    const staged = stageOnboardingCommit(makeCommit());
    expect(staged.macroGoals?.calories).toBeGreaterThan(0);
    expect(order).toEqual([]);
    for (const setter of Object.values(setters)) {
      expect(setter).not.toHaveBeenCalled();
    }
  });

  it('staged commit is isolated from later mutation of the inputs', () => {
    const input = makeCommit();
    const staged = stageOnboardingCommit(input);
    input.goals.push('build_muscle');
    input.trainingProfile.injuriesOrLimitations?.push('shoulder');
    if (input.macroGoals) input.macroGoals.calories = 9999;
    expect(staged.goals).toEqual(['lose_fat']);
    expect(staged.trainingProfile.injuriesOrLimitations).toEqual(['knee']);
    expect(staged.macroGoals?.calories).not.toBe(9999);
  });

  it('abandoned attempt never lands; retry applies only the fresh values', () => {
    const order: string[] = [];
    const setters = mockSetters(order);

    // First attempt: staged, then abandoned (never applied).
    stageOnboardingCommit(makeCommit());

    // Retry with different answers: fresh goal and fresh target.
    const retry = stageOnboardingCommit(
      makeCommit({
        profile: makeProfile(16, { goals: ['build_muscle'] }),
        goals: ['build_muscle'],
        macroGoals: goalsOffMaintenance(16, 300),
      }),
    );
    applyOnboardingCommit(retry, setters);

    expect(setters.setGoals).toHaveBeenCalledTimes(1);
    expect(setters.setGoals).toHaveBeenCalledWith(['build_muscle']);
    expect(setters.setMacroGoals).toHaveBeenCalledTimes(1);
    expect(setters.setMacroGoals).toHaveBeenCalledWith(retry.macroGoals, 'recommended');
  });
});

describe('FUNC-23 apply order', () => {
  it('profile lands before macro goals (and before every goal write)', () => {
    const order: string[] = [];
    const setters = mockSetters(order);
    const commit = stageOnboardingCommit(makeCommit());
    applyOnboardingCommit(commit, setters);

    // Training profile lands first because setProfile's preserved-
    // target re-evaluation and setMacroGoals both read
    // trainingProfile.activityLevel — the clamps must use the staged
    // activity, not a retained one. Profile still precedes macro
    // goals, which is the clamp-against-null fix.
    expect(order).toEqual([
      'trainingProfile',
      'profile',
      'macroGoals',
      'goals',
      'userMode',
    ]);
    expect(order.indexOf('profile')).toBeLessThan(order.indexOf('macroGoals'));
    expect(setters.applyProfile).toHaveBeenCalledWith(commit.profile);
    expect(setters.setTrainingProfile).toHaveBeenCalledWith(commit.trainingProfile);
    expect(setters.setMacroGoals).toHaveBeenCalledWith(commit.macroGoals, 'recommended');
    expect(setters.setGoals).toHaveBeenCalledWith(commit.goals);
    expect(setters.setUserMode).toHaveBeenCalledWith(commit.userMode);
  });

  it('null staged macroGoals writes nothing over a preserved target', () => {
    const order: string[] = [];
    const setters = mockSetters(order);
    applyOnboardingCommit(stageOnboardingCommit(makeCommit({ macroGoals: null })), setters);
    expect(setters.setMacroGoals).not.toHaveBeenCalled();
    expect(order).toEqual(['trainingProfile', 'profile', 'goals', 'userMode']);
  });
});

describe('FUNC-23 plan-offer display numbers', () => {
  it('minor sees the clamped maintenance target, not the staged deficit', () => {
    const profile = makeProfile(16);
    const staged = goalsOffMaintenance(16, -450);
    const shown = onboardingPlanOfferMacroGoals({
      staged,
      existing: null,
      profile,
      activityLevel: 'light',
    });
    const maintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, 16, 'light');
    expect(shown).toEqual(enforceMinorMacroGoals(staged, profile, 'light'));
    expect(Math.abs((shown?.calories ?? 0) - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(shown?.calorieDelta).toBe(0);
    expect(shown?.calories).not.toBe(staged.calories);
  });

  it('minor sees the clamped maintenance target, not a staged surplus', () => {
    const profile = makeProfile(15);
    const staged = goalsOffMaintenance(15, 300);
    const shown = onboardingPlanOfferMacroGoals({
      staged,
      existing: null,
      profile,
      activityLevel: 'light',
    });
    const maintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, 15, 'light');
    expect(Math.abs((shown?.calories ?? 0) - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(shown?.calorieDelta).toBe(0);
  });

  it('preserved target is clamped for display when the new profile is a minor', () => {
    const profile = makeProfile(17);
    const existing = goalsOffMaintenance(17, -450);
    const shown = onboardingPlanOfferMacroGoals({
      staged: null,
      existing,
      profile,
      activityLevel: 'light',
    });
    const maintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, 17, 'light');
    expect(Math.abs((shown?.calories ?? 0) - maintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(shown?.calorieDelta).toBe(0);
  });

  it('adult numbers pass through unclamped, staged or preserved', () => {
    const profile = makeProfile(30);
    const staged = goalsOffMaintenance(30, -450);
    expect(
      onboardingPlanOfferMacroGoals({ staged, existing: null, profile, activityLevel: 'light' }),
    ).toBe(staged);
    expect(
      onboardingPlanOfferMacroGoals({ staged: null, existing: staged, profile, activityLevel: 'light' }),
    ).toBe(staged);
  });

  it('no staged and no existing target shows nothing (missing-stats prompt)', () => {
    expect(
      onboardingPlanOfferMacroGoals({
        staged: null,
        existing: null,
        profile: makeProfile(16),
        activityLevel: 'light',
      }),
    ).toBeNull();
  });
});

describe('FUNC-23 against the real store', () => {
  beforeEach(() => {
    // Profile-null onboarding state with a RETAINED training profile
    // at a different activity level — the clamp must not use it.
    useStore.setState({
      profile: null,
      macroGoals: null,
      goals: [],
      userMode: 'advanced',
      trainingProfile: { activityLevel: 'very_active' },
      bodyMetrics: [],
    } as never);
  });

  it('staging alone leaves the store untouched (abandon persists nothing)', () => {
    stageOnboardingCommit(makeCommit());
    const state = useStore.getState();
    expect(state.profile).toBeNull();
    expect(state.macroGoals).toBeNull();
    expect(state.goals).toEqual([]);
    expect(state.userMode).toBe('advanced');
    expect(state.trainingProfile.activityLevel).toBe('very_active');
  });

  it('apply lands profile, clamped minor target, goals, mode, training profile', () => {
    const commit = stageOnboardingCommit(makeCommit());
    const state = useStore.getState();
    applyOnboardingCommit(commit, {
      applyProfile: state.setProfile,
      setTrainingProfile: state.setTrainingProfile,
      setMacroGoals: state.setMacroGoals,
      setGoals: state.setGoals,
      setUserMode: state.setUserMode,
    });

    const after = useStore.getState();
    expect(after.profile?.age).toBe(16);
    expect(after.goals).toEqual(['lose_fat']);
    expect(after.userMode).toBe('beginner');
    expect(after.trainingProfile.activityLevel).toBe('light');
    expect(after.trainingProfile.injuriesOrLimitations).toEqual(['knee']);

    // The staged deficit was clamped to maintenance at the STAGED
    // (light) activity level — not the retained very_active one,
    // and not left unclamped as the pre-fix null-profile write did.
    const lightMaintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, 16, 'light');
    const veryActiveMaintenance = calculateMaintenanceCalories(
      BW,
      'male',
      HEIGHT,
      16,
      'very_active',
    );
    expect(after.macroGoals).not.toBeNull();
    expect(Math.abs((after.macroGoals?.calories ?? 0) - lightMaintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(Math.abs((after.macroGoals?.calories ?? 0) - veryActiveMaintenance)).toBeGreaterThan(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(after.macroGoals?.calorieDelta).toBe(0);

    // What the plan offer displayed is what landed (within the
    // store's rounding band).
    const shown = onboardingPlanOfferMacroGoals({
      staged: commit.macroGoals,
      existing: null,
      profile: commit.profile,
      activityLevel: commit.trainingProfile.activityLevel,
    });
    expect(Math.abs((shown?.calories ?? 0) - (after.macroGoals?.calories ?? 0))).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
  });

  it('preserved target clamps at the staged activity when the new profile is a minor', () => {
    // Pre-existing (preserved) deficit target + retained very_active
    // training profile. Staged macroGoals is null, so the clamp
    // happens inside setProfile — it must use the staged (light)
    // activity, matching both the plan-offer display and the
    // pre-fix final state (training profile was written early).
    useStore.setState({ macroGoals: goalsOffMaintenance(16, -450) } as never);
    const commit = stageOnboardingCommit(makeCommit({ macroGoals: null }));
    const state = useStore.getState();
    applyOnboardingCommit(commit, {
      applyProfile: state.setProfile,
      setTrainingProfile: state.setTrainingProfile,
      setMacroGoals: state.setMacroGoals,
      setGoals: state.setGoals,
      setUserMode: state.setUserMode,
    });

    const after = useStore.getState();
    const lightMaintenance = calculateMaintenanceCalories(BW, 'male', HEIGHT, 16, 'light');
    expect(after.profile?.age).toBe(16);
    expect(Math.abs((after.macroGoals?.calories ?? 0) - lightMaintenance)).toBeLessThanOrEqual(
      MINOR_MAINTENANCE_TOLERANCE_KCAL,
    );
    expect(after.macroGoals?.calorieDelta).toBe(0);
  });
});
