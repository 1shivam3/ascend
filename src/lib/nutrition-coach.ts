import { FOOD_DB, dietForProteinTarget, type ActivityLevel } from './macros';
import { formatCalories, formatNumber } from './formatters';
import type { DietPreference, MacroGoals, MealDayKind } from './types';
import type { LocalizedSentence } from './coach-i18n';
import {
  minorMaintenanceFor,
  unknownAgeMaintenanceFor,
  type MinorTargetProfile,
} from './minor-targets';

/**
 * Nutrition coach — vegetarian protein guidance, whole-day adaptation,
 * and fast/festival day patterns.
 *
 * Design rules (user's customization philosophy):
 *  - Suggestions only. Nothing here ever mutates the user's saved goals.
 *  - One concrete suggestion, computed from real logged data, with real
 *    DB protein values — cooked dal in a katori is ~10 g protein, not
 *    the 24 g a dry-weight chart would claim.
 *  - Dismissible per day, behind the coachEnabled toggle in the UI.
 */

// ── Dismissal (per date + kind, localStorage) ─────────────────────────

const DISMISS_KEY = 'ascend_nutrition_hints_dismissed_v1';

function readDismissals(): Record<string, string[]> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(DISMISS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function isHintDismissed(date: string, kind: string): boolean {
  return (readDismissals()[date] || []).includes(kind);
}

export function dismissHint(date: string, kind: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const all = readDismissals();
    const kinds = new Set(all[date] || []);
    kinds.add(kind);
    all[date] = [...kinds];
    localStorage.setItem(DISMISS_KEY, JSON.stringify(all));
  } catch {
    /* storage full/blocked — dismissal just won't persist */
  }
}

// ── Vegetarian protein coach ──────────────────────────────────────────

export interface ProteinAnchor {
  /** Display name, e.g. "100 g paneer" */
  detail: string;
  proteinG: number;
}

interface AnchorDef {
  foodKey: string;
  grams: number;
  detail: string;
  diets: DietPreference[];
}

const VEG: DietPreference[] = ['vegetarian', 'eggitarian', 'vegan'];
const VEG_EGG: DietPreference[] = ['vegetarian', 'eggitarian'];
const EGG_ONLY: DietPreference[] = ['eggitarian'];
const NON_VEG: DietPreference[] = ['non_vegetarian'];

// Portions a person would actually eat, with protein taken from the
// food DB at that portion (never dry-chart numbers for cooked food).
const ANCHORS: AnchorDef[] = [
  { foodKey: 'paneer', grams: 100, detail: '100 g paneer', diets: VEG_EGG },
  { foodKey: 'soya chunks', grams: 30, detail: '30 g soya chunks (dry) tossed into a sabzi or curry', diets: VEG },
  { foodKey: 'greek yogurt', grams: 150, detail: '150 g Greek yogurt or hung curd', diets: VEG_EGG },
  { foodKey: 'milk', grams: 500, detail: '500 ml milk across the evening', diets: VEG_EGG },
  { foodKey: 'eggs', grams: 120, detail: '2 eggs', diets: [...EGG_ONLY, ...NON_VEG] },
  { foodKey: 'chicken breast', grams: 150, detail: '150 g chicken breast', diets: NON_VEG },
  { foodKey: 'fish curry', grams: 150, detail: '1 katori fish curry', diets: NON_VEG },
  { foodKey: 'sattu', grams: 50, detail: 'a 50 g sattu drink', diets: VEG },
  { foodKey: 'boiled chana', grams: 150, detail: '1 katori (150 g) boiled chana', diets: VEG },
  { foodKey: 'whey protein', grams: 30, detail: '1 scoop whey', diets: VEG_EGG },
  { foodKey: 'tofu', grams: 150, detail: '150 g tofu', diets: VEG },
  { foodKey: 'dal tadka', grams: 150, detail: '1 katori dal tadka', diets: VEG },
];

/**
 * P3-P1 (Batch 15): the diet a suggestion surface may assume.
 * Onboarding seeds dietPreference 'non_vegetarian' without asking;
 * treating that seed as an answer made the first protein suggestion
 * to a vegetarian chicken. Provenance decides: source 'user' = the
 * picked diet; source 'default' = unanswered. Legacy profiles carry
 * no source — a restrictive diet there could only have been picked
 * (the seed is non_vegetarian), while a legacy 'non_vegetarian' is
 * indistinguishable from the seed and stays unanswered until the
 * user confirms it in the picker. Unanswered gets the safe pool
 * (vegan anchors only: no meat, egg, fish, or dairy) — never a
 * food the user may not eat.
 */
export type SuggestionDiet = DietPreference | 'unknown';

export function resolveDietForSuggestions(
  profile:
    | { dietPreference?: DietPreference | null; dietPreferenceSource?: 'user' | 'default' | null }
    | null
    | undefined,
): SuggestionDiet {
  // One provenance implementation (macros.dietForProteinTarget,
  // P3-P3) — suggestion pool and protein target must never disagree
  // about whether the user answered the diet question.
  return dietForProteinTarget(profile);
}

/**
 * P4-P1D (Batch 17): should the FuelPrefs card show? First visit:
 * yes until asked. But users who dismissed it BEFORE the diet
 * question existed (Batch 15) were never re-asked, so their diet
 * stayed unknown forever behind a forever-flag. Re-ask exactly
 * once when the diet is still unanswered (source default/unknown)
 * and the one-time re-ask has not happened; answering or
 * dismissing that re-ask settles it for good.
 */
export function shouldShowFuelPrefsPrompt(args: {
  asked: boolean;
  dietReasked: boolean;
  profile:
    | { dietPreference?: DietPreference | null; dietPreferenceSource?: 'user' | 'default' | null }
    | null
    | undefined;
}): boolean {
  if (!args.asked) return true;
  if (args.dietReasked) return false;
  return resolveDietForSuggestions(args.profile) === 'unknown';
}

function anchorProtein(def: AnchorDef): number {
  const entry = FOOD_DB[def.foodKey];
  if (!entry) return 0;
  return Number(((entry.proteinG * def.grams) / 100).toFixed(1));
}

export interface ProteinGapSuggestion {
  gapG: number;
  anchor: ProteinAnchor;
  message: string;
  /** LIVE-P1-03: same message as a localizable key + params. */
  messageI18n?: LocalizedSentence;
}

/**
 * One concrete protein anchor when a user's logged protein is tracking
 * below target into the afternoon/evening. Previously veg-only by code
 * (SIM-P2-04): non-vegetarians got a silent null — the exact users who
 * most need "eat more, specifically this." Anchors are diet-scoped via
 * their diets arrays, so every diet now gets a useful answer or an
 * honest null when nothing fits. Returns null when there's nothing
 * useful to say.
 */
export function getProteinGapSuggestion(input: {
  diet: SuggestionDiet;
  proteinLoggedG: number;
  proteinTargetG: number;
  hour: number;
}): ProteinGapSuggestion | null {
  const { diet, proteinLoggedG, proteinTargetG, hour } = input;
  if (!(proteinTargetG > 0)) return null;
  if (hour < 14) return null; // too early in the day to call it

  const gapG = Math.round(proteinTargetG - proteinLoggedG);
  if (gapG < 15) return null;

  // P3-P1: unanswered diet → vegan-safe pool only (anchors whose
  // diets include 'vegan' carry no meat/egg/fish/dairy).
  const eligible = ANCHORS.filter((a) =>
    diet === 'unknown' ? a.diets.includes('vegan') : a.diets.includes(diet),
  )
    .map((a) => ({ detail: a.detail, proteinG: anchorProtein(a) }))
    .filter((a) => a.proteinG > 0);
  if (eligible.length === 0) return null;

  // Smallest anchor that still covers the gap; if none covers it, the
  // biggest one (it gets the user closest).
  const covering = eligible
    .filter((a) => a.proteinG >= gapG)
    .sort((a, b) => a.proteinG - b.proteinG);
  const anchor =
    covering[0] ??
    eligible.slice().sort((a, b) => b.proteinG - a.proteinG)[0];

  // Honest coverage wording (R3 finding): the old copy claimed any
  // anchor "would close most of the gap" — a 24 g scoop against a 50 g
  // gap covers less than half, and the user deserves the real picture.
  const remainingAfter = Math.max(0, gapG - Math.round(anchor.proteinG));
  const closing =
    remainingAfter <= 2
      ? 'would close the gap'
      : anchor.proteinG >= gapG / 2
        ? 'would close most of the gap'
        : `is a strong start — about ${remainingAfter} g would still be left, so pair it with another protein food at your next meal`;
  // LIVE-P1-03: same sentence as a localizable struct. `detail` is a
  // food portion description and passes through untranslated by design
  // (food names are never machine-translated).
  const messageI18n: LocalizedSentence =
    remainingAfter <= 2
      ? {
          key: 'nutritionCoach.proteinGapFull',
          params: { gap: gapG, detail: anchor.detail, protein: anchor.proteinG },
        }
      : anchor.proteinG >= gapG / 2
        ? {
            key: 'nutritionCoach.proteinGapMost',
            params: { gap: gapG, detail: anchor.detail, protein: anchor.proteinG },
          }
        : {
            key: 'nutritionCoach.proteinGapPartial',
            params: { gap: gapG, detail: anchor.detail, protein: anchor.proteinG, remaining: remainingAfter },
          };
  return {
    gapG,
    anchor,
    message: `Protein is tracking low today — about ${gapG} g to go. Adding ${anchor.detail} (~${anchor.proteinG} g protein) ${closing}.`,
    messageI18n,
  };
}

// ── Whole-day adaptation ──────────────────────────────────────────────

export interface WholeDayAdaptation {
  consumedPct: number;
  remainingKcal: number;
  suggestedDinnerKcal: number;
  reason: string;
  /** Item-4: same reason as a localizable struct (LIVE-P1-03 pattern). */
  reasonI18n?: LocalizedSentence;
}

/**
 * When most of the day's calories are already logged by mid-afternoon,
 * suggest a lighter dinner budget. A suggestion only — saved goals are
 * never touched.
 */
export function getWholeDayAdaptation(input: {
  caloriesLogged: number;
  calorieTarget: number;
  hour: number;
}): WholeDayAdaptation | null {
  const { caloriesLogged, calorieTarget, hour } = input;
  if (!(calorieTarget > 0)) return null;
  if (hour < 14) return null;

  const pct = caloriesLogged / calorieTarget;
  if (pct < 0.65) return null;

  const remainingKcal = Math.round(calorieTarget - caloriesLogged);
  if (remainingKcal <= 0) return null;
  // R3 finding: at 95% logged this cheerfully suggested "a dinner near
  // 120 kcal" — not a meal anyone can or should plan. Below ~250 kcal
  // of remaining budget there is no lighter dinner to suggest; the
  // day-status cards already cover near/over-target states.
  if (remainingKcal < 250) return null;

  const consumedPct = Math.round(pct * 100);
  return {
    consumedPct,
    remainingKcal,
    suggestedDinnerKcal: remainingKcal,
    reason: `You've logged about ${consumedPct}% of today's ${formatCalories(calorieTarget)} target by this afternoon. A dinner near ${formatCalories(remainingKcal)} lands the day right on target — this is just for today; your saved goals don't change.`,
    // Numbers are pre-formatted (locale grouping) so the key-based
    // render shows exactly what the English string shows.
    reasonI18n: {
      key: 'nutritionCoach.wholeDayReason',
      params: {
        pct: consumedPct,
        target: formatNumber(calorieTarget),
        remaining: formatNumber(remainingKcal),
      },
    },
  };
}

// ── Fast / festival day patterns ──────────────────────────────────────

export interface DayKindTargets {
  calories: number;
  proteinG: number;
  note: string;
  /** Item-4: same note as a localizable struct (LIVE-P1-03 pattern). */
  noteI18n?: LocalizedSentence;
}

/**
 * Target adjustments for a fasting/festival day. Deliberately small and
 * honest: the numbers are guidance, and the copy says so.
 */
export function getDayKindTargets(
  kind: MealDayKind | null | undefined,
  goals: MacroGoals,
  profile?: (MinorTargetProfile & { activityLevel?: ActivityLevel }) | null
): DayKindTargets | null {
  if (!kind) return null;
  // Owner decision (2026-11-08), PR #125 commit 3: when the profile is
  // one the minor clamp actually holds at maintenance — the exact
  // condition enforceMinorMacroGoals uses (minorMaintenanceFor
  // non-null: age 13–17 with real body stats) — dayScaledGoals keeps
  // the DISPLAYED target at maintenance, so the note rendered beside
  // it must not claim the ×0.7 cut or the +400 buffer either. The
  // numbers returned here stay as computed: the displayed number comes
  // from dayScaledGoals, which applies the clamp; this note is what
  // MealsPage renders. P4-K1S (Batch 17): unknown-age profiles with
  // real stats are held at maintenance by dayScaledGoals too, so
  // their note must not claim the ×0.7 cut either. Profiles the clamp
  // cannot hold (known-age adults, placeholder stats — where no
  // target displays at all) keep the original notes byte-identical.
  const minorAtMaintenance =
    minorMaintenanceFor(profile, profile?.activityLevel) !== null ||
    unknownAgeMaintenanceFor(profile, profile?.activityLevel) !== null;
  switch (kind) {
    case 'no_grain_fast':
      return {
        calories: goals.calories,
        proteinG: goals.proteinG,
        note: 'Fasting day (no grains): protein can still come from paneer, curd, milk, nuts and sabudana/fruit meals. Targets stay the same — treat them as guidance, not rules. If you have diabetes or take glucose-lowering medication, check with your doctor before fasting days.',
        noteI18n: { key: 'nutritionCoach.dayKindNoGrainFast' },
      };
    case 'one_meal_fast':
      if (minorAtMaintenance) {
        return {
          calories: Math.round(goals.calories * 0.7),
          proteinG: goals.proteinG,
          note: 'One-meal day noted — your target stays at your maintenance level, and protein stays at target too. If you have diabetes or take glucose-lowering medication, check with your doctor before one-meal days — long gaps between meals can be risky on that medication.',
          noteI18n: { key: 'nutritionCoach.dayKindOneMealFastMinor' },
        };
      }
      return {
        calories: Math.round(goals.calories * 0.7),
        proteinG: goals.proteinG,
        note: 'One-meal day: calories are guided ~30% lower and protein stays at target — try to get most of it into that one meal. If you have diabetes or take glucose-lowering medication, check with your doctor before one-meal days — long gaps between meals can be risky on that medication.',
        noteI18n: { key: 'nutritionCoach.dayKindOneMealFast' },
      };
    case 'festival_feast':
      if (minorAtMaintenance) {
        return {
          calories: goals.calories + 400,
          proteinG: goals.proteinG,
          note: 'Festival day noted — your target stays at your maintenance level. Enjoy the food — one day never decides anything.',
          noteI18n: { key: 'nutritionCoach.dayKindFestivalFeastMinor' },
        };
      }
      return {
        calories: goals.calories + 400,
        proteinG: goals.proteinG,
        note: 'Festival day: a +400 kcal buffer is built into today. Enjoy the food — one day never decides anything.',
        noteI18n: { key: 'nutritionCoach.dayKindFestivalFeast' },
      };
  }
}
