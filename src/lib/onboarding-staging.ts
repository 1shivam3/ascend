/**
 * FUNC-23 (pre-Play audit) — onboarding commits NOTHING goal-related
 * to the store until the user finishes the flow.
 *
 * Before this module, handleFinishCalibration wrote goals, userMode,
 * the training profile, and the recommended macro goals into the
 * (persisted) store while the profile itself stayed staged in
 * component state, because applying the profile unmounts Onboarding
 * via the page.tsx gate. Abandoning at the plan-offer or summary
 * screen therefore left those writes persisted with profile === null,
 * and on retry the stale macroGoals blocked recalculation
 * (`if (!existingGoals …)`), so the abandoned attempt's target won
 * over the fresh inputs. It also meant setMacroGoals ran its minor
 * clamp against a null profile (no clamp), so the plan-offer card
 * could display a minor's deficit/surplus target that the store
 * would silently clamp when the profile finally landed.
 *
 * The contract now mirrors the acceptedPlans staging that already
 * existed for generated plans: everything the calibration computes
 * is staged in component state as ONE commit object, and
 * applyOnboardingCommit lands it — synchronously, in an order where
 * the profile exists before any goal write that reads it — only when
 * the summary's Continue/Edit runs. Abandoning (unmount, reload,
 * close) before that point persists nothing goal-related, and a
 * retry recomputes from the fresh inputs because no staged value
 * ever reached the store's existingGoals check.
 */
import type { ActivityLevel } from './macros';
import { enforceMinorMacroGoals, type MinorTargetProfile } from './minor-targets';
import type {
  AITrainingProfile,
  AthleteGoal,
  MacroGoalSource,
  MacroGoals,
  UserMode,
  UserProfile,
} from './types';

/**
 * Everything one completed calibration wants to write, held in
 * component state until final apply. `macroGoals: null` means
 * "write nothing": either the user skipped body stats (no honest
 * target can be derived — Task 1.1) or a target already exists and
 * is preserved untouched.
 */
export interface OnboardingStagedCommit {
  profile: UserProfile;
  goals: AthleteGoal[];
  userMode: UserMode;
  trainingProfile: Partial<AITrainingProfile>;
  macroGoals: MacroGoals | null;
}

/** The store writes applyOnboardingCommit is allowed to make. */
export interface OnboardingCommitSetters {
  /** setProfile plus its age guards (minor creatine disable). */
  applyProfile: (profile: UserProfile) => void;
  setTrainingProfile: (profile: Partial<AITrainingProfile>) => void;
  setMacroGoals: (goals: MacroGoals | null, source?: MacroGoalSource) => unknown;
  setGoals: (goals: AthleteGoal[]) => void;
  setUserMode: (mode: UserMode) => void;
}

/**
 * Stage a calibration result. Pure: takes no setters and touches no
 * store, so staging (and abandoning after staging) cannot persist
 * anything. Arrays/objects are copied so later mutation of the
 * caller's inputs (e.g. the selected-goals state array) cannot
 * rewrite the staged commit.
 */
export function stageOnboardingCommit(
  input: OnboardingStagedCommit,
): OnboardingStagedCommit {
  return {
    profile: { ...input.profile, goals: input.profile.goals ? [...input.profile.goals] : input.profile.goals },
    goals: [...input.goals],
    userMode: input.userMode,
    trainingProfile: {
      ...input.trainingProfile,
      ...(input.trainingProfile.dislikedExercises
        ? { dislikedExercises: [...input.trainingProfile.dislikedExercises] }
        : {}),
      ...(input.trainingProfile.injuriesOrLimitations
        ? { injuriesOrLimitations: [...input.trainingProfile.injuriesOrLimitations] }
        : {}),
    },
    macroGoals: input.macroGoals ? { ...input.macroGoals } : null,
  };
}

/**
 * Land a staged commit. Order is load-bearing:
 *
 *  1. Training profile first — both setProfile's re-evaluation of a
 *     preserved target and setMacroGoals' clamp read
 *     trainingProfile.activityLevel. The staged target was
 *     calculated with the staged activity level, so those clamps
 *     must see the staged training profile, not a retained one from
 *     a previous profile (whose activity level could move a minor's
 *     maintenance — and did not, pre-fix, because the training
 *     profile was written early; this order preserves that final
 *     state). Writing it cannot unmount Onboarding (only the
 *     profile gates the page) and cannot trip the history fork
 *     (which counts plannedWorkouts, not the training profile).
 *  2. Profile next, BEFORE macro goals — setMacroGoals enforces
 *     the minor/unknown-age clamp against the stored profile;
 *     writing macro goals before the profile exists clamps against
 *     null (i.e. not at all). That was the pre-fix bug.
 *  3. Macro goals (only when staged; null preserves whatever
 *     target already exists), then goals and user mode — setGoals
 *     mirrors into profile.goals, so it too must follow the profile.
 *
 * All writes are synchronous; the page.tsx gate unmounting
 * Onboarding once the profile exists cannot interrupt the sequence
 * (the same property applyPendingProfile already relied on to land
 * accepted plans after the profile).
 */
export function applyOnboardingCommit(
  commit: OnboardingStagedCommit,
  setters: OnboardingCommitSetters,
): void {
  setters.setTrainingProfile(commit.trainingProfile);
  setters.applyProfile(commit.profile);
  if (commit.macroGoals) {
    setters.setMacroGoals(commit.macroGoals, 'recommended');
  }
  setters.setGoals(commit.goals);
  setters.setUserMode(commit.userMode);
}

/**
 * The macro goals the plan-offer card may display: the staged
 * target when one was calculated, otherwise the pre-existing target
 * being preserved — in both cases run through the SAME minor clamp
 * the store will apply at final apply, against the STAGED profile.
 * A minor therefore sees the maintenance target they will actually
 * get, never an unclamped deficit/surplus that silently changes at
 * the summary. Adults (and profiles without real body stats, where
 * no honest maintenance exists) pass through verbatim.
 *
 * `activityLevel` must be the level the eventual store write will
 * clamp with: the staged training profile's level, for a staged
 * target and a preserved one alike (applyOnboardingCommit lands the
 * training profile before both setProfile's re-evaluation of stored
 * targets and setMacroGoals).
 */
export function onboardingPlanOfferMacroGoals(args: {
  staged: MacroGoals | null | undefined;
  existing: MacroGoals | null | undefined;
  profile: MinorTargetProfile | null | undefined;
  activityLevel?: ActivityLevel;
}): MacroGoals | null {
  return enforceMinorMacroGoals(
    args.staged ?? args.existing ?? null,
    args.profile,
    args.activityLevel,
  );
}
