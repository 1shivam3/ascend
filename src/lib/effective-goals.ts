/**
 * Audit F16/N2/N3 — ONE canonical derivation for "today's targets".
 *
 * Before this module, every screen invented its own fallback when the
 * stored macroGoals were absent, and they disagreed:
 * - Home Today: calories 2400, protein bw x 2.0 (bw fallback 72)
 * - Fuel header: protein bw x 1.8 (or 140), calories 2400, carbs 220, fat 70
 * - Fuel pacing: raw stored macroGoals, ignoring the day-kind scaling
 *   the header next to it applied (one-meal fast -30% kcal, festival
 *   +400 kcal)
 * - Home hydration: a stale `dailyTargetMl || 2700` snapshot instead of
 *   the formula every other screen already used (bw x 35, round-50,
 *   floor 1500)
 *
 * The canonical derivation already existed and is reused, never
 * reinvented: calculateRecommendedMacroGoals (the same function
 * Onboarding writes into macroGoals for new users) + getDayKindTargets
 * for today's fast/festival scaling. No stored data changes; this is
 * display-only. When stored macroGoals exist, they still win exactly.
 */

import { calculateRecommendedMacroGoals, dietForProteinTarget, type ActivityLevel } from './macros';
import { getDayKindTargets } from './nutrition-coach';
import { hasRealBodyStats } from './body-stats';
import { enforceStoredMacroGoals, hasKnownAge } from './minor-targets';
import {
  resolvePrimaryGoal,
  type AthleteGoal,
  type DietPreference,
  type Gender,
  type MacroGoals,
  type MealDayKind,
} from './types';

export interface EffectiveGoalsProfile {
  bodyweightKg?: number | null;
  goals?: AthleteGoal[] | null;
  gender?: Gender | null;
  heightCm?: number | null;
  age?: number | null;
  dateOfBirth?: string | null;
  activityLevel?: ActivityLevel;
  /** Task 1.1 provenance (see lib/body-stats.ts): 'default' stats
   * block derivation; absent counts as real (legacy profiles). */
  bodyweightSource?: 'user' | 'default';
  heightSource?: 'user' | 'default';
  /** P3-P3: diet provenance for the protein feasibility cap. */
  dietPreference?: DietPreference | null;
  dietPreferenceSource?: 'user' | 'default' | null;
}

/**
 * The goals to display: stored macroGoals when present, otherwise the
 * canonical derivation from the profile. Null only when BOTH are
 * missing — callers keep their existing minimal fallbacks for that
 * rarest case (no profile at all).
 */
export function effectiveMacroGoals(
  macroGoals: MacroGoals | null | undefined,
  profile: EffectiveGoalsProfile | null | undefined,
): MacroGoals | null {
  if (macroGoals) {
    // P4-K1S (Batch 17): stored goals win for a known-age adult,
    // but a minor/unknown-age profile never DISPLAYS a deficit —
    // stored goals that arrived via age edit / restore / pull are
    // clamped to maintenance here (blocked/null without real
    // stats) even if a write path let them through. The store
    // enforces the same rule on arrival; this is the display
    // backstop so the guarantee holds on every surface.
    return enforceStoredMacroGoals(macroGoals, profile, profile?.activityLevel);
  }
  if (!profile || !profile.bodyweightKg) return null;
  // Phase-1 Task 1.1: never DERIVE a target from placeholder body
  // stats. When weight/height are onboarding defaults the user never
  // entered, there is no honest target to show — callers render the
  // "set your weight" prompt instead. Stored goals (above) are the
  // user's own numbers and always win, provenance or not.
  if (!hasRealBodyStats(profile)) return null;
  return calculateRecommendedMacroGoals(
    profile.bodyweightKg,
    resolvePrimaryGoal(profile.goals),
    profile.gender ?? 'male',
    profile.heightCm ?? undefined,
    profile.age ?? undefined,
    profile.activityLevel,
    dietForProteinTarget(profile),
  );
}

/**
 * Gauntlet DI-11: the ONE no-goals fallback set. Home used bw x 2.0,
 * Meals used bw x 1.8 (or a flat 140), and the macro split used
 * hardcoded 220 g carbs / 70 g fat — three different answers on the
 * same empty state. Everything now derives from the canonical
 * recommendation: protein at the same 1.8 g/kg the recommended-goals
 * derivation uses for the default goal, flat 140 g when no bodyweight
 * is known at all.
 */
export const FALLBACK_BODYWEIGHT_KG = 72;

/**
 * QA-hardening R5 — which engine inputs are missing or defaulted for
 * this profile. The calorie/macro engine reads five inputs and
 * silently substitutes a default for each missing one: a gendered
 * default height, age 25, male BMR offset, and the default activity
 * multiplier (weight itself is guarded separately by the
 * placeholder-stats rule). A target derived while any input is
 * missing is an ESTIMATE; the UI labels it as one and names what is
 * missing instead of presenting a precise-looking number.
 */
export type TargetInput = 'weight' | 'height' | 'age' | 'gender' | 'activity';

export function missingTargetInputs(
  profile: EffectiveGoalsProfile | null | undefined,
): TargetInput[] {
  if (!profile) return ['weight', 'height', 'age', 'gender', 'activity'];
  const missing: TargetInput[] = [];
  if (!profile.bodyweightKg || profile.bodyweightKg <= 0 || profile.bodyweightSource === 'default') {
    missing.push('weight');
  }
  if (!profile.heightCm || profile.heightCm <= 0 || profile.heightSource === 'default') {
    missing.push('height');
  }
  if (!hasKnownAge(profile.age)) missing.push('age');
  if (!profile.gender) missing.push('gender');
  if (!profile.activityLevel) missing.push('activity');
  return missing;
}

export function fallbackProteinTargetG(bodyweightKg?: number | null): number {
  return bodyweightKg && bodyweightKg > 0 ? Math.round(bodyweightKg * 1.8) : 140;
}

/** Full fallback goals (canonical recommendation at the fallback bw). */
export function fallbackMacroGoals(
  profile: EffectiveGoalsProfile | null | undefined,
): MacroGoals & { carbsG: number; fatG: number } {
  const goals = calculateRecommendedMacroGoals(
    profile?.bodyweightKg && profile.bodyweightKg > 0
      ? profile.bodyweightKg
      : FALLBACK_BODYWEIGHT_KG,
    resolvePrimaryGoal(profile?.goals),
    profile?.gender ?? 'male',
    profile?.heightCm ?? undefined,
    profile?.age ?? undefined,
    profile?.activityLevel,
    dietForProteinTarget(profile),
  );
  // The canonical derivation always computes carbs/fat; the type
  // marks them optional (stored goals may omit them), so narrow here
  // once — display callers divide by these and need real numbers.
  // The ?? values are the historical split defaults, unreachable in
  // practice, kept only as a type-level guarantee.
  return { ...goals, carbsG: goals.carbsG ?? 220, fatG: goals.fatG ?? 70 };
}

/**
 * Macro-split percentages for the Fuel Macros display.
 *
 * Preview-fix F16: the display used to divide macro calories by the
 * DISPLAYED (day-kind-scaled) calorie total while the grams stay
 * unscaled — on a one-meal fast (calories ×0.7, grams unchanged) the
 * percentages summed to 143% (P28 + C79 + F36). Percentages must
 * describe the macro split, so the denominator is the macro-calorie
 * sum itself (4P + 4C + 9F), which always sums to ~100% (independent
 * rounding may give 99–101). On a normal day the displayed total
 * equals the macro sum, so values are unchanged. Inputs are the
 * grams actually displayed, so callers pass the same numbers they
 * render — never a scaled total against unscaled grams.
 */
export function macroSplitPercentages(
  proteinG: number,
  carbsG: number,
  fatG: number,
): { proteinPct: number; carbsPct: number; fatPct: number } {
  const p = Math.max(0, proteinG || 0);
  const c = Math.max(0, carbsG || 0);
  const f = Math.max(0, fatG || 0);
  const macroCal = p * 4 + c * 4 + f * 9;
  if (macroCal <= 0) return { proteinPct: 0, carbsPct: 0, fatPct: 0 };
  return {
    proteinPct: Math.round(((p * 4) / macroCal) * 100),
    carbsPct: Math.round(((c * 4) / macroCal) * 100),
    fatPct: Math.round(((f * 9) / macroCal) * 100),
  };
}
export function dayScaledGoals(
  baseGoals: MacroGoals | null | undefined,
  dayKind: MealDayKind | null | undefined,
  profile?: EffectiveGoalsProfile | null,
): MacroGoals | null {
  if (!baseGoals) return null;
  const scaled = getDayKindTargets(dayKind, baseGoals);
  if (!scaled) return baseGoals;
  const merged: MacroGoals = {
    ...baseGoals,
    calories: scaled.calories,
    proteinG: scaled.proteinG ?? baseGoals.proteinG,
  };
  // Owner decision (2026-11-08): PR #108 clamped minors at target
  // computation and on every write path, but deliberately left this
  // display scaling unclamped — a minor who declared a one-meal fast
  // still SAW a ×0.7 target (festival: +400). That gap is now closed:
  // when a profile is supplied, the scaled result goes through the
  // SAME minor enforcement (same maintenance figure, same ±10 kcal
  // band, protein preserved) as the store write path. P4-K1S
  // (Batch 17): unknown-age profiles get the same treatment — no
  // DOB means the app cannot show the user is an adult, so a ×0.7
  // fasting display is a deficit display; without real stats the
  // scaled goals enter the blocked state (null). Known-age adults
  // and callers without a profile pass through untouched.
  if (!profile) return merged;
  return enforceStoredMacroGoals(merged, profile, profile.activityLevel);
}
