/**
 * Minor (13–17) calorie-target enforcement — Phase 3, Task 3.1.
 *
 * Product rule: a user aged 13–17 gets MAINTENANCE-ONLY calorie
 * targets. No deficit (growth comes first — the lose_fat branch of
 * calculateRecommendedMacroGoals already held this line) and no
 * surplus-driven gain target either. The rule lives HERE, in the
 * engine layer next to the code that computes targets, and every
 * write path funnels through it:
 *
 *  - calculateRecommendedMacroGoals (macros.ts) clamps its own
 *    output for under-18 ages, so every derivation (onboarding,
 *    GoalSelector, Fuel prefs, Meals auto-calc, coach executor base,
 *    effective-goals fallback) is maintenance by construction.
 *  - The store's setMacroGoals — the ONE setter every manual and
 *    coach-applied write flows through — clamps stored goals for a
 *    minor profile, so no UI door can save an off-band target.
 *  - The store's setProfile re-evaluates on profile writes: entering
 *    the 13–17 band clamps stored targets to (fresh) maintenance;
 *    leaving the band (an 18th birthday, a DOB correction) recomputes
 *    them under adult rules. DOB edits and the birthday refresh both
 *    travel through setProfile, so re-evaluation is immediate.
 *  - The coach-action executor refuses (blocked) a set_macro_goals
 *    action whose calories would move a minor off maintenance.
 *
 * "At maintenance" uses the app's own Atwater rounding band
 * (CALORIE_DELTA_ROUNDING_BAND_KCAL, ±10 kcal): reconciling a target
 * to integer grams moves the total by up to ~9 kcal, and that noise
 * is maintenance, not a micro-deficit.
 *
 * Under-13 never reaches this module through any entry point:
 * onboarding and Edit Profile reject a DOB (or typed age) under 13,
 * and the DOB picker cannot select one. The computation clamp in
 * macros.ts still treats any age in (0, 18) as maintenance-only, so
 * a legacy or restored record under 13 can never be prescribed a
 * deficit or surplus either.
 */
import {
  calculateMaintenanceCalories,
  scaleMacroGoalsToCalories,
  normalizeCalorieDelta,
  CALORIE_DELTA_ROUNDING_BAND_KCAL,
  type ActivityLevel,
} from './macros';
import { hasRealBodyStats, type BodyStatsProfile } from './body-stats';
import { calculateAgeFromDob } from './age';
import type { Gender, MacroGoals } from './types';

/** The minor band: 13 ≤ age < 18. Age 18 is an adult everywhere. */
export function isMinorAge(age: number | null | undefined): boolean {
  return typeof age === 'number' && Number.isFinite(age) && age >= 13 && age < 18;
}

/**
 * QA-hardening R5: a KNOWN age is a plausible recorded one (13–120).
 * Anything else — no DOB on file, an unparseable/legacy value — is
 * unknown-age, a separate axis from the minor band: the user cannot
 * be shown to be an adult, so no deficit target may be written for
 * them (see enforceUnknownAgeMacroGoals).
 */
export function hasKnownAge(age: number | null | undefined): boolean {
  return typeof age === 'number' && Number.isFinite(age) && age >= 13 && age <= 120;
}

/** How far a minor's target may sit from maintenance and still BE
 * maintenance — the app's Atwater rounding band (±10 kcal). */
export const MINOR_MAINTENANCE_TOLERANCE_KCAL = CALORIE_DELTA_ROUNDING_BAND_KCAL;

export interface MinorTargetProfile extends BodyStatsProfile {
  gender?: Gender | null;
  age?: number | null;
  dateOfBirth?: string | null;
}

/**
 * P4-K1S: the age enforcement judges. `age` is derived from DOB at
 * save time, but arrival paths (backup restore, sync pull) can
 * carry a DOB whose age field is missing or stale — a crafted
 * backup with age 30 and a 16-year-old's DOB must not read as
 * adult. When both are present the YOUNGER reading governs
 * (protective direction); a missing/invalid side falls back to
 * the other.
 */
export function profileAge(
  profile: MinorTargetProfile | null | undefined,
): number | null {
  if (!profile) return null;
  const stated =
    typeof profile.age === 'number' && Number.isFinite(profile.age)
      ? profile.age
      : null;
  const fromDob = profile.dateOfBirth
    ? calculateAgeFromDob(profile.dateOfBirth)
    : null;
  if (stated !== null && fromDob !== null) return Math.min(stated, fromDob);
  return stated ?? fromDob;
}

/**
 * The maintenance figure a minor's targets must sit at, computed
 * from the profile — or null when it cannot be computed honestly
 * (not a minor, or body stats are placeholders: Phase-1 Task 1.1
 * forbids deriving targets from stats the user never entered).
 */
export function minorMaintenanceFor(
  profile: MinorTargetProfile | null | undefined,
  activityLevel?: ActivityLevel,
): number | null {
  if (!profile || !isMinorAge(profileAge(profile))) return null;
  if (!hasRealBodyStats(profile)) return null;
  if (!profile.bodyweightKg || profile.bodyweightKg <= 0) return null;
  return calculateMaintenanceCalories(
    profile.bodyweightKg,
    profile.gender ?? 'male',
    profile.heightCm ?? undefined,
    profileAge(profile) ?? undefined,
    activityLevel,
  );
}

/** True when goals sit outside the maintenance band for `maintenance`. */
export function isOffMinorMaintenanceBand(
  goals: MacroGoals | null | undefined,
  maintenance: number,
): boolean {
  if (!goals) return false;
  return Math.abs(goals.calories - maintenance) > MINOR_MAINTENANCE_TOLERANCE_KCAL;
}

/**
 * Bring goals onto maintenance: protein grams are preserved (they
 * are bodyweight-driven, not calorie-driven), fat/carbs rescale via
 * the app's own scaleMacroGoalsToCalories, and the derivation
 * fields are rewritten truthfully (maintenance = the given figure,
 * delta = the reconciled remainder, which normalizes to 0 inside
 * the rounding band). Goals already inside the band are returned
 * untouched — same reference — so repeated enforcement is a no-op
 * and can never drift the numbers.
 */
export function clampGoalsToMinorMaintenance(
  goals: MacroGoals,
  maintenance: number,
): MacroGoals {
  if (!isOffMinorMaintenanceBand(goals, maintenance)) return goals;
  const scaled = scaleMacroGoalsToCalories(goals, maintenance);
  return {
    ...scaled,
    // N1 (bug program Phase 2): scaleMacroGoalsToCalories rebuilds
    // the object from numeric fields only — without this, clamping
    // would strip the target's provenance (source / updatedAt /
    // inputsSnapshot) and a stamped manual target would come out of
    // the safety envelope looking like a legacy one.
    ...(goals.source !== undefined ? { source: goals.source } : {}),
    ...(goals.updatedAt !== undefined ? { updatedAt: goals.updatedAt } : {}),
    ...(goals.inputsSnapshot !== undefined ? { inputsSnapshot: goals.inputsSnapshot } : {}),
    maintenanceCalories: maintenance,
    calorieDelta: normalizeCalorieDelta(scaled.calories - maintenance),
  };
}

/**
 * P3-K1 (Batch 15): may a NEW calorie target be written for this
 * profile at all? A minor (13–17) or unknown-age profile whose body
 * stats are placeholders has no honest maintenance figure to clamp
 * to — minorMaintenanceFor / unknownAgeMaintenanceFor both return
 * null — so the clamp below passes goals through verbatim and the
 * skip-stats onboarding path became a bypass: skip weight/height,
 * then save a 1,500 kcal deficit target unclamped. The fix invents
 * no numbers: calorie-target writes are BLOCKED until real stats
 * exist (the store setter, the coach-action executor, and the
 * manual/coach UI surfaces all consult this one predicate).
 * Known-age adults are unaffected — a placeholder-stat adult may
 * still type their own target. A missing profile counts as
 * unknown-age with no stats: it cannot be shown to be an adult.
 * Gram-only edits that keep the stored calorie target are not
 * calorie-target writes and stay allowed (callers compare calories).
 */
export function calorieTargetWriteBlocked(
  profile: MinorTargetProfile | null | undefined,
): boolean {
  if (hasRealBodyStats(profile)) return false;
  const age = profileAge(profile);
  return isMinorAge(age) || !hasKnownAge(age);
}

/**
 * The store-facing guard: clamp `goals` iff the profile is a minor
 * with real body stats; otherwise return them verbatim (null stays
 * null — clearing targets is always allowed). NOTE (P3-K1): this
 * clamp alone is NOT the minor guarantee for placeholder-stat
 * profiles — it has no maintenance figure to clamp to. The write
 * paths block those writes outright via calorieTargetWriteBlocked.
 */
export function enforceMinorMacroGoals(
  goals: MacroGoals | null,
  profile: MinorTargetProfile | null | undefined,
  activityLevel?: ActivityLevel,
): MacroGoals | null {
  if (!goals) return goals;
  const maintenance = minorMaintenanceFor(profile, activityLevel);
  if (maintenance === null) return goals;
  return clampGoalsToMinorMaintenance(goals, maintenance);
}

/**
 * QA-hardening R5 — the unknown-age guard, sibling to the minor
 * guard above. When the profile has real body stats but NO known
 * age (no DOB), a stored/written target may not sit off maintenance
 * in either direction: without an age the app cannot show the user
 * is an adult, and the engine's silent "cost them as 25" default is
 * not consent to a deficit. The maintenance figure itself is
 * computed with the engine's existing age default (the target is an
 * estimate — the display layer labels it as such); the guarantee
 * this guard makes is narrower and absolute: delta = 0.
 */
export function unknownAgeMaintenanceFor(
  profile: MinorTargetProfile | null | undefined,
  activityLevel?: ActivityLevel,
): number | null {
  if (!profile || hasKnownAge(profileAge(profile))) return null;
  if (!hasRealBodyStats(profile)) return null;
  if (!profile.bodyweightKg || profile.bodyweightKg <= 0) return null;
  return calculateMaintenanceCalories(
    profile.bodyweightKg,
    profile.gender ?? 'male',
    profile.heightCm ?? undefined,
    undefined,
    activityLevel,
  );
}

export function enforceUnknownAgeMacroGoals(
  goals: MacroGoals | null,
  profile: MinorTargetProfile | null | undefined,
  activityLevel?: ActivityLevel,
): MacroGoals | null {
  if (!goals) return goals;
  const maintenance = unknownAgeMaintenanceFor(profile, activityLevel);
  if (maintenance === null) return goals;
  return clampGoalsToMinorMaintenance(goals, maintenance);
}

/** Minor (13–17) or age not known to be adult (incl. under-13 legacy). */
export function isMinorOrUnknownAge(
  profile: MinorTargetProfile | null | undefined,
): boolean {
  const age = profileAge(profile);
  return isMinorAge(age) || !hasKnownAge(age);
}

/**
 * P4-K1S (Batch 17): gram-only edits must not hide a deficit. A
 * target whose calories sit at maintenance but whose grams sum
 * (4P + 4C + 9F) far below those calories prescribes the deficit
 * through the gram cards instead. Reconcile by moving carbs (the
 * flexible energy macro; protein is bodyweight-driven and the
 * calorie target itself never moves) until the gram sum sits
 * inside the same ±10 kcal rounding band. Only applies when both
 * carbs and fat are present — with a partial gram set there is no
 * gram-sum prescription to reconcile. Surplus grams are trimmed
 * carbs-first, then fat, never below zero.
 */
export function reconcileGramGoals(goals: MacroGoals): MacroGoals {
  if (goals.carbsG === undefined || goals.fatG === undefined) return goals;
  const sum = goals.proteinG * 4 + goals.carbsG * 4 + goals.fatG * 9;
  const gap = goals.calories - sum;
  if (Math.abs(gap) <= MINOR_MAINTENANCE_TOLERANCE_KCAL) return goals;
  let carbsG = goals.carbsG;
  let fatG = goals.fatG;
  if (gap > 0) {
    carbsG += Math.round(gap / 4);
  } else {
    let excess = -gap;
    const carbCut = Math.min(carbsG, Math.round(excess / 4));
    carbsG -= carbCut;
    excess -= carbCut * 4;
    if (excess > MINOR_MAINTENANCE_TOLERANCE_KCAL) {
      fatG = Math.max(0, fatG - Math.round(excess / 9));
    }
  }
  return { ...goals, carbsG, fatG };
}

/**
 * P4-K1S (Batch 17): enforce the minor/unknown-age rule on goals
 * that ARRIVE already stored — a DOB/age edit that makes the user
 * a minor (or unknown-age), a backup restore, a sync pull, a
 * persisted blob. The direct write paths already clamp/block;
 * these arrival paths used to keep a pre-existing deficit target
 * verbatim, so "a minor never sees a deficit target" was not
 * absolute. Known-age adults pass through untouched (same
 * reference). Minor/unknown with real stats clamp to maintenance;
 * minor/unknown with placeholder stats (or no profile) have no
 * honest maintenance figure, so the goals enter the blocked state
 * (null — the surfaces render the set-your-stats prompt) instead
 * of displaying a deficit nobody may be prescribed. Gram sums are
 * reconciled so no hidden deficit survives either.
 */
export function enforceStoredMacroGoals(
  goals: MacroGoals | null | undefined,
  profile: MinorTargetProfile | null | undefined,
  activityLevel?: ActivityLevel,
): MacroGoals | null {
  if (!goals) return null;
  if (!isMinorOrUnknownAge(profile)) return goals;
  if (calorieTargetWriteBlocked(profile)) return null;
  const clamped = enforceUnknownAgeMacroGoals(
    enforceMinorMacroGoals(goals, profile, activityLevel),
    profile,
    activityLevel,
  );
  return clamped ? reconcileGramGoals(clamped) : null;
}
