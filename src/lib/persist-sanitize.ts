/**
 * Shape sanitization for persisted / imported state (Batch 3:
 * FUNC-7 + FUNC-27).
 *
 * Two entry points feed untrusted shapes into the store:
 *   1. Rehydration — the ascend_store blob on disk. Valid JSON with
 *      wrong shapes (partial write, older build, hand-edited backup
 *      restored verbatim) used to crash boot: merge validated only
 *      uiPreferences, so `workouts: {}` or a draft whose exercises
 *      is an object threw inside onRehydrateStorage / subscribers,
 *      hasHydrated stayed false, and recovery never ran.
 *   2. Backup import — rows were restored verbatim, so one
 *      shape-corrupt row (meal.foods: "x") persisted and crashed
 *      rendering on every load: a crash loop with no way out.
 *
 * This module is the ONE shape-coercion pass both paths share. It is
 * deliberately conservative:
 *   - Only keys PRESENT in the input are touched (partial backup
 *     payloads stay partial; absent slices keep current/default
 *     values at the call site).
 *   - Valid data passes through by reference where possible.
 *   - A corrupt slice falls back to its empty/default shape; the
 *     rest of the user's data survives.
 *   - Rows that cannot render (non-objects, meals/workouts whose
 *     nested collections are not arrays) are repaired in place
 *     (nested collection → []) rather than dropped when the row
 *     shell itself is sound; non-object rows are dropped and
 *     counted so import can report "skipped Y".
 *   - Object slices that have rich defaults elsewhere (xp, streak,
 *     coach, configs…) are REMOVED when malformed, so the caller's
 *     merge-over-defaults / keep-current rule supplies a sound
 *     value instead of this module inventing one.
 *
 * Pure and dependency-free (no store import) so storage.ts, store.ts
 * and tests can all use it without cycles.
 */

export interface SanitizeReport {
  /** Rows dropped per collection key (non-object rows, bad ids…). */
  dropped: Record<string, number>;
  /** Nested collections repaired (e.g. meal.foods "x" → []). */
  repaired: Record<string, number>;
  /** Slice keys whose whole value was coerced/removed. */
  coercedSlices: string[];
}

export interface SanitizeResult {
  state: Record<string, unknown>;
  report: SanitizeReport;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Collections of row objects. Non-array → []; non-object rows dropped. */
const ROW_COLLECTIONS = [
  'prs',
  'workouts',
  'meals',
  'bodyMetrics',
  'plannedWorkouts',
  'favoriteFoods',
  'customFoods',
  'weeklyReviews',
  'decisionsLedgerHistory',
  'policyDecisionsLedgerHistory',
  'policyDecisionApplications',
  'goalDiagnostics',
] as const;

/** Collections of plain strings (tombstone id lists, goal ids). */
const STRING_COLLECTIONS = [
  'deletedPlanIds',
  'deletedPrIds',
  'deletedWorkoutIds',
  'deletedMealIds',
  'deletedBodyMetricIds',
  'goals',
] as const;

/** Plain-object map slices; empty object is the sound fallback. */
const MAP_SLICES = [
  'prTargets',
  'tombstoneStamps',
  'mealDayKinds',
  'waterBatches',
  'dayTypeOverrides',
  'gymLogs',
  'creatineLogs',
  'trainingDecisions',
  'dailyCheckins',
  'policyDecisionRecords',
  'customExerciseMuscles',
] as const;

/** Map slices whose values must be finite numbers (date → amount). */
const NUMERIC_MAP_SLICES = ['waterLogs', 'userPortionPreferences'] as const;
// creatineLogs is deliberately NOT numeric-map: its values are
// CreatineLog objects ({ taken, amountG, timestamp? }). It lives in
// MAP_SLICES below — classifying it numeric stripped every entry on
// rehydrate/import (found in Batch 4, regression test included).

/**
 * Object slices with rich defaults owned elsewhere. A malformed
 * value is removed so merge/import keeps the default/current value.
 */
const DEFAULTED_OBJECT_SLICES = [
  'hydrationConfig',
  'creatineConfig',
  'creatineSupply',
  'trainingProfile',
  'lifterProfile',
  'athleteModel',
  'coachBlocks',
  'notificationPreferences',
  // uiPreferences deliberately absent: merge owns its value-level
  // sanitizer (sanitizeUiPreferences), which needs the raw value to
  // resolve density by account age.
  'xp',
  'streak',
  'challenges',
  'friendChallenges',
  'runProgram',
  'coach',
] as const;

const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

/**
 * P2-Z1: set numerics were shape-only here, so a crafted/corrupt
 * backup or synced row carrying weight -50 / NaN / Infinity (or
 * reps -3 / 1e9) survived import, rehydrate and user_state adopt
 * and re-synced. The save/update boundaries already clamp these
 * (workout-engine clampWorkoutWeight/Reps: 500 kg ceiling — the
 * manual-PR cap — and 100 reps; addWorkout in store.ts); this
 * pass applies the same ranges at the untrusted-shape boundary.
 * Caps are mirrored locally because this module is deliberately
 * dependency-free (see header) — keep in step with
 * MAX_WORKOUT_WEIGHT_KG / MAX_SET_REPS in workout-engine.ts.
 * Semantics mirror the boundaries: a present weight/reps clamps
 * into range (non-finite/non-numeric reads as 0, exactly
 * clampWorkoutWeight/Reps); an OPTIONAL prescription/target field
 * that is not a finite number is rejected (removed) rather than
 * fabricated, and a finite one clamps. Valid values pass through
 * untouched (same reference), including absent weight (bodyweight).
 */
const MAX_SET_WEIGHT_KG = 500;
const MAX_SET_WEIGHT_LBS = 1102.3; // 500 kg in lbs, 0.1-rounded like clampWorkoutWeight
const MAX_SET_REPS_SANITIZED = 100;
const MAX_TARGET_SETS = 100;

/** Numeric value of a number / numeric-string field, else null. */
function numericField(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clampWeightField(value: unknown, unit: unknown): number {
  const n = numericField(value);
  if (n === null) return 0;
  const cap = unit === 'lbs' ? MAX_SET_WEIGHT_LBS : MAX_SET_WEIGHT_KG;
  return Math.min(cap, Math.max(0, n));
}

function clampRepsField(value: unknown): number {
  const n = numericField(value);
  if (n === null) return 0;
  return Math.min(MAX_SET_REPS_SANITIZED, Math.max(0, Math.floor(n)));
}

/**
 * Clamp/reject the numeric fields of one set (or, with the target*
 * names, one planned exercise). Mutates only the shallow copy it
 * makes when something actually changes; returns the input
 * reference when already sound.
 */
function sanitizeSetNumerics(
  set: Record<string, unknown>,
): { set: Record<string, unknown>; repaired: boolean } {
  let out: Record<string, unknown> | null = null;
  const ensure = () => (out ??= { ...set });
  // Present weight clamps (absent/undefined = bodyweight, kept).
  // Blank string / null is a missing actual weight, not 0 kg —
  // remove the field so missing-weight integrity is preserved
  // (prescription-to-outcome loop). NaN/Infinity clamp to 0.
  if ('weight' in set && set.weight !== undefined) {
    if (set.weight === null || (typeof set.weight === 'string' && set.weight.trim() === '')) {
      delete ensure().weight;
    } else {
      const clean = clampWeightField(set.weight, set.unit);
      if (clean !== set.weight) ensure().weight = clean;
    }
  }
  // Reps is required on a set: absent/corrupt reads as 0 logged.
  const cleanReps = clampRepsField(set.reps);
  if (cleanReps !== set.reps) ensure().reps = cleanReps;
  if ('unit' in set && set.unit !== undefined && set.unit !== 'kg' && set.unit !== 'lbs') {
    ensure().unit = 'kg';
  }
  // Optional prescription fields: finite clamps, junk is removed.
  if ('prescribedWeight' in set && set.prescribedWeight !== undefined) {
    if (numericField(set.prescribedWeight) === null) delete ensure().prescribedWeight;
    else {
      const clean = clampWeightField(
        set.prescribedWeight,
        set.prescribedUnit ?? set.unit,
      );
      if (clean !== set.prescribedWeight) ensure().prescribedWeight = clean;
    }
  }
  if ('prescribedReps' in set && set.prescribedReps !== undefined) {
    if (numericField(set.prescribedReps) === null) delete ensure().prescribedReps;
    else {
      const clean = clampRepsField(set.prescribedReps);
      if (clean !== set.prescribedReps) ensure().prescribedReps = clean;
    }
  }
  for (const rpeKey of ['rpe', 'prescribedRpe'] as const) {
    if (rpeKey in set && set[rpeKey] !== undefined) {
      const n = numericField(set[rpeKey]);
      if (n === null) delete ensure()[rpeKey];
      else {
        const clean = Math.min(10, Math.max(1, n));
        if (clean !== set[rpeKey]) ensure()[rpeKey] = clean;
      }
    }
  }
  if (
    'prescribedUnit' in set &&
    set.prescribedUnit !== undefined &&
    set.prescribedUnit !== 'kg' &&
    set.prescribedUnit !== 'lbs'
  ) {
    delete ensure().prescribedUnit;
  }
  return out ? { set: out, repaired: true } : { set, repaired: false };
}

/** Planned-exercise target numerics (targetWeight/Reps/Sets/Rpe). */
function sanitizeTargetNumerics(
  ex: Record<string, unknown>,
): { ex: Record<string, unknown>; repaired: boolean } {
  let out: Record<string, unknown> | null = null;
  const ensure = () => (out ??= { ...ex });
  if ('targetWeight' in ex && ex.targetWeight !== undefined) {
    if (numericField(ex.targetWeight) === null) delete ensure().targetWeight;
    else {
      const clean = clampWeightField(ex.targetWeight, ex.targetUnit);
      if (clean !== ex.targetWeight) ensure().targetWeight = clean;
    }
  }
  if ('targetReps' in ex && ex.targetReps !== undefined) {
    if (numericField(ex.targetReps) === null) delete ensure().targetReps;
    else {
      const clean = clampRepsField(ex.targetReps);
      if (clean !== ex.targetReps) ensure().targetReps = clean;
    }
  }
  if ('targetSets' in ex && ex.targetSets !== undefined) {
    const n = numericField(ex.targetSets);
    if (n === null) delete ensure().targetSets;
    else {
      const clean = Math.min(MAX_TARGET_SETS, Math.max(0, Math.floor(n)));
      if (clean !== ex.targetSets) ensure().targetSets = clean;
    }
  }
  if ('targetRpe' in ex && ex.targetRpe !== undefined) {
    const n = numericField(ex.targetRpe);
    if (n === null) delete ensure().targetRpe;
    else {
      const clean = Math.min(10, Math.max(1, n));
      if (clean !== ex.targetRpe) ensure().targetRpe = clean;
    }
  }
  if (
    'targetUnit' in ex &&
    ex.targetUnit !== undefined &&
    ex.targetUnit !== 'kg' &&
    ex.targetUnit !== 'lbs'
  ) {
    delete ensure().targetUnit;
  }
  return out ? { ex: out, repaired: true } : { ex, repaired: false };
}

/**
 * P3-C2: food numerics were shape-only here, so a crafted backup
 * carrying a 1e9-kcal meal (or 1e9 g protein) survived import and
 * rehydrate and poisoned every macro surface + sync. Caps mirror
 * the update boundary (update-sanitize sanitizeFoodItem:
 * 10,000 kcal, 2,000 g per macro, quantity 100,000) — mirrored
 * locally, this module stays dependency-free. Required numerics
 * clamp (junk reads as 0, like the update boundary); optional
 * numerics that are junk are removed rather than fabricated.
 * Valid values pass through by reference.
 */
const MAX_FOOD_CALORIES_SANITIZED = 10000;
const MAX_FOOD_MACRO_G_SANITIZED = 2000;
const MAX_FOOD_QUANTITY_SANITIZED = 100000;

function clampFoodField(value: unknown, max: number): number {
  const n = numericField(value);
  if (n === null) return 0;
  return Math.min(max, Math.max(0, n));
}

function sanitizeFoodNumerics(
  food: Record<string, unknown>,
): { food: Record<string, unknown>; repaired: boolean } {
  let out: Record<string, unknown> | null = null;
  const ensure = () => (out ??= { ...food });
  const required: Array<[string, number]> = [
    ['calories', MAX_FOOD_CALORIES_SANITIZED],
    ['proteinG', MAX_FOOD_MACRO_G_SANITIZED],
    ['carbsG', MAX_FOOD_MACRO_G_SANITIZED],
    ['fatG', MAX_FOOD_MACRO_G_SANITIZED],
  ];
  for (const [key, max] of required) {
    const clean = clampFoodField(food[key], max);
    if (clean !== food[key]) ensure()[key] = clean;
  }
  const optional: Array<[string, number]> = [
    ['quantity', MAX_FOOD_QUANTITY_SANITIZED],
    ['defaultQuantity', MAX_FOOD_QUANTITY_SANITIZED],
    ['sugarG', MAX_FOOD_MACRO_G_SANITIZED],
    ['fiberG', MAX_FOOD_MACRO_G_SANITIZED],
    ['servingGrams', MAX_FOOD_QUANTITY_SANITIZED],
    ['oilAssumedTsp', 100],
  ];
  for (const [key, max] of optional) {
    if (!(key in food) || food[key] === undefined) continue;
    if (numericField(food[key]) === null) delete ensure()[key];
    else {
      const clean = clampFoodField(food[key], max);
      if (clean !== food[key]) ensure()[key] = clean;
    }
  }
  return out ? { food: out, repaired: true } : { food, repaired: false };
}

/**
 * Repair one exercise-list-bearing row (workout / plan / draft):
 * exercises must be an array of objects, each with a sets array of
 * objects whose numerics are in range (P2-Z1). Returns the row
 * (same reference when already sound) and whether anything was
 * repaired.
 */
function repairExerciseRow(
  row: Record<string, unknown>,
): { row: Record<string, unknown>; repaired: boolean } {
  let repaired = false;
  let exercises = row.exercises;
  if (!Array.isArray(exercises)) {
    exercises = [];
    repaired = true;
  }
  const cleanExercises = (exercises as unknown[]).flatMap((ex) => {
    if (!isPlainObject(ex)) {
      repaired = true;
      return [];
    }
    const targeted = sanitizeTargetNumerics(ex);
    if (targeted.repaired) repaired = true;
    const base = targeted.ex;
    if (!Array.isArray(base.sets)) {
      repaired = true;
      return [{ ...base, sets: [] }];
    }
    let setsChanged = false;
    const sets = (base.sets as unknown[]).flatMap((s) => {
      if (!isPlainObject(s)) {
        repaired = true;
        setsChanged = true;
        return [];
      }
      const cleaned = sanitizeSetNumerics(s);
      if (cleaned.repaired) {
        repaired = true;
        setsChanged = true;
      }
      return [cleaned.set];
    });
    return [setsChanged || targeted.repaired ? { ...base, sets } : base];
  });
  if (!repaired && cleanExercises.length === (row.exercises as unknown[]).length) {
    return { row, repaired: false };
  }
  return { row: { ...row, exercises: cleanExercises }, repaired: true };
}

/**
 * Sanitize the slices of a persisted/imported state object.
 * Input is not mutated; a shallow copy is returned.
 */
export function sanitizeStateSlices(input: Record<string, unknown>): SanitizeResult {
  const state: Record<string, unknown> = { ...input };
  const report: SanitizeReport = { dropped: {}, repaired: {}, coercedSlices: [] };
  const drop = (key: string, n: number) => {
    if (n > 0) report.dropped[key] = (report.dropped[key] ?? 0) + n;
  };
  const repair = (key: string, n: number) => {
    if (n > 0) report.repaired[key] = (report.repaired[key] ?? 0) + n;
  };

  // FUNC-61: synced row collections are keyed by id everywhere
  // (merge, tombstones, React keys) — a row without a string id is
  // unrenderable/unmergeable and is dropped, counted, not kept.
  const ID_ROW_COLLECTIONS = new Set([
    'prs',
    'workouts',
    'meals',
    'bodyMetrics',
    'plannedWorkouts',
  ]);

  for (const key of ROW_COLLECTIONS) {
    if (!(key in state)) continue;
    const value = state[key];
    if (!Array.isArray(value)) {
      state[key] = [];
      report.coercedSlices.push(key);
      continue;
    }
    let rows = value.filter((r) => {
      if (!isPlainObject(r)) {
        drop(key, 1);
        return false;
      }
      if (ID_ROW_COLLECTIONS.has(key) && (typeof r.id !== 'string' || !r.id)) {
        drop(key, 1);
        return false;
      }
      return true;
    }) as Record<string, unknown>[];

    if (key === 'meals') {
      rows = rows.map((meal) => {
        if (!Array.isArray(meal.foods)) {
          repair(key, 1);
          return { ...meal, foods: [] };
        }
        let foodsChanged = false;
        const foods = meal.foods.flatMap((f) => {
          if (!isPlainObject(f)) {
            drop(key, 1);
            foodsChanged = true;
            return [];
          }
          // P3-C2: clamp food numerics at the untrusted boundary.
          const cleaned = sanitizeFoodNumerics(f);
          if (cleaned.repaired) {
            repair(key, 1);
            foodsChanged = true;
          }
          return [cleaned.food];
        });
        return foodsChanged ? { ...meal, foods } : meal;
      });
    }
    if (key === 'favoriteFoods' || key === 'customFoods') {
      // P3-C2: pinned/custom foods carry the same numerics and feed
      // one-tap meal logging — same caps, same boundary.
      rows = rows.map((row) => {
        const cleaned = sanitizeFoodNumerics(row);
        if (cleaned.repaired) repair(key, 1);
        return cleaned.food;
      });
    }
    if (key === 'workouts' || key === 'plannedWorkouts') {
      rows = rows.map((row) => {
        const { row: fixed, repaired } = repairExerciseRow(row);
        if (repaired) repair(key, 1);
        return fixed;
      });
    }
    if (key === 'prs') {
      // P4-C2P (Batch 17): PR numerics were shape-only here, so a
      // crafted backup / synced row carrying a 99,999 kg PR (or
      // oneRepMax) survived import, rehydrate and user_state adopt
      // while every set beside it clamped. Same caps as the
      // create/update boundaries: weightKg/oneRepMax 500 kg,
      // weightLbs 1102.3, reps 1–100 (addPR's range; junk reps
      // read as 1, the minimum real record).
      rows = rows.map((row) => {
        let out: Record<string, unknown> | null = null;
        const ensure = () => (out ??= { ...row });
        const weightKg = clampWeightField(row.weightKg, 'kg');
        if (weightKg !== row.weightKg) ensure().weightKg = weightKg;
        if ('weightLbs' in row && row.weightLbs !== undefined) {
          const weightLbs = clampWeightField(row.weightLbs, 'lbs');
          if (weightLbs !== row.weightLbs) ensure().weightLbs = weightLbs;
        }
        if ('oneRepMax' in row && row.oneRepMax !== undefined) {
          const oneRepMax = clampWeightField(row.oneRepMax, 'kg');
          if (oneRepMax !== row.oneRepMax) ensure().oneRepMax = oneRepMax;
        }
        const repsRaw = numericField(row.reps);
        const reps =
          repsRaw === null
            ? 1
            : Math.min(100, Math.max(1, Math.floor(repsRaw)));
        if (reps !== row.reps) ensure().reps = reps;
        if (out) repair(key, 1);
        return out ?? row;
      });
    }
    if (rows.length !== value.length || rows.some((r, i) => r !== value[i])) {
      state[key] = rows;
    }
  }

  for (const key of STRING_COLLECTIONS) {
    if (!(key in state)) continue;
    const value = state[key];
    if (!Array.isArray(value)) {
      state[key] = [];
      report.coercedSlices.push(key);
      continue;
    }
    const clean = value.filter((v) => {
      if (typeof v === 'string') return true;
      drop(key, 1);
      return false;
    });
    if (clean.length !== value.length) state[key] = clean;
  }

  for (const key of MAP_SLICES) {
    if (!(key in state)) continue;
    if (!isPlainObject(state[key])) {
      state[key] = {};
      report.coercedSlices.push(key);
    }
  }

  // P4-C2P: prTargets values are kg loads — cap at 500 like
  // setPRTarget; junk/non-positive entries are dropped.
  if ('prTargets' in state && isPlainObject(state.prTargets)) {
    let changed = false;
    const clean: Record<string, number> = {};
    for (const [exercise, target] of Object.entries(state.prTargets)) {
      const n = numericField(target);
      if (n === null || n <= 0) {
        changed = true;
        drop('prTargets', 1);
        continue;
      }
      const capped = Math.min(MAX_SET_WEIGHT_KG, n);
      if (capped !== target) changed = true;
      clean[exercise] = capped;
    }
    if (changed) state.prTargets = clean;
  }

  for (const key of NUMERIC_MAP_SLICES) {
    if (!(key in state)) continue;
    const value = state[key];
    if (!isPlainObject(value)) {
      state[key] = {};
      report.coercedSlices.push(key);
      continue;
    }
    let changed = false;
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isFiniteNumber(v)) clean[k] = v;
      else {
        changed = true;
        drop(key, 1);
      }
    }
    if (changed) state[key] = clean;
  }

  for (const key of DEFAULTED_OBJECT_SLICES) {
    if (!(key in state)) continue;
    const value = state[key];
    // null is a legitimate stored value for lifterProfile /
    // athleteModel / runProgram (derived / opt-in slices).
    if (value === null) continue;
    if (!isPlainObject(value)) {
      delete state[key];
      report.coercedSlices.push(key);
    }
  }

  if ('profile' in state) {
    const profile = state.profile;
    if (
      profile !== null &&
      (!isPlainObject(profile) || typeof profile.id !== 'string' || !profile.id)
    ) {
      state.profile = null;
      report.coercedSlices.push('profile');
    }
  }

  if ('macroGoals' in state) {
    const goals = state.macroGoals;
    if (goals !== null) {
      const sound =
        isPlainObject(goals) &&
        isFiniteNumber(goals.calories) &&
        isFiniteNumber(goals.proteinG) &&
        (goals.carbsG === undefined || isFiniteNumber(goals.carbsG)) &&
        (goals.fatG === undefined || isFiniteNumber(goals.fatG));
      if (!sound) {
        // Null goals re-enter the estimation path; NaN goals poison
        // every macro surface (FUNC-107 class).
        state.macroGoals = null;
        report.coercedSlices.push('macroGoals');
      }
    }
  }

  if ('weeklySchedule' in state) {
    const schedule = state.weeklySchedule;
    if (!isPlainObject(schedule)) {
      delete state.weeklySchedule;
      report.coercedSlices.push('weeklySchedule');
    } else {
      let changed = false;
      const clean: Record<string, unknown> = { ...schedule };
      for (const day of WEEKDAYS) {
        if (day in clean && !isPlainObject(clean[day])) {
          clean[day] = { kind: 'rest' };
          changed = true;
          repair('weeklySchedule', 1);
        }
      }
      if (changed) state.weeklySchedule = clean;
    }
  }

  if ('activeWorkoutDraft' in state) {
    const draft = state.activeWorkoutDraft;
    if (draft !== null) {
      if (!isPlainObject(draft) || !Array.isArray(draft.exercises)) {
        state.activeWorkoutDraft = null;
        report.coercedSlices.push('activeWorkoutDraft');
      } else {
        const { row, repaired } = repairExerciseRow(draft);
        let nextDraft = row;
        let draftRepaired = repaired;
        // FUNC-61: an invalid savedAt defeats stale detection
        // (isStaleDraft reads NaN as fresh forever) and a FUTURE
        // savedAt blocks autosave (shouldAutosaveDraft requires a
        // session newer than the slot). Repair both to now — the
        // draft content is the user's work; only its clock was
        // broken. A small skew allowance keeps a just-saved draft
        // from a fast clock untouched. sessionStartTime gets the
        // same treatment, clamped to the repaired savedAt.
        const nowMs = Date.now();
        const SKEW_MS = 5 * 60 * 1000;
        const savedAtMs =
          typeof nextDraft.savedAt === 'string' ? Date.parse(nextDraft.savedAt) : NaN;
        if (!Number.isFinite(savedAtMs) || savedAtMs > nowMs + SKEW_MS) {
          nextDraft = { ...nextDraft, savedAt: new Date(nowMs).toISOString() };
          draftRepaired = true;
        }
        const startMs = nextDraft.sessionStartTime;
        if (
          startMs !== undefined &&
          (typeof startMs !== 'number' ||
            !Number.isFinite(startMs) ||
            startMs > nowMs + SKEW_MS)
        ) {
          nextDraft = {
            ...nextDraft,
            sessionStartTime: Date.parse(nextDraft.savedAt as string),
          };
          draftRepaired = true;
        }
        if (draftRepaired) {
          state.activeWorkoutDraft = nextDraft;
          repair('activeWorkoutDraft', 1);
        }
      }
    }
  }

  // FUNC-61: remaining scalar slices partialize writes — a wrong
  // shape here (object tab, string photos) reached navigation /
  // photo rendering unchecked.
  for (const key of ['lastActiveTab', 'lastProgressSubTab', 'lastTrainSubTab'] as const) {
    if (key in state && typeof state[key] !== 'string') {
      delete state[key];
      report.coercedSlices.push(key);
    }
  }
  if ('progressPhotos' in state && !Array.isArray(state.progressPhotos)) {
    delete state.progressPhotos;
    report.coercedSlices.push('progressPhotos');
  }

  if ('userMode' in state && state.userMode !== 'beginner' && state.userMode !== 'advanced') {
    delete state.userMode;
    report.coercedSlices.push('userMode');
  }
  if (
    'themeMode' in state &&
    state.themeMode !== 'light' &&
    state.themeMode !== 'dark' &&
    state.themeMode !== 'system'
  ) {
    delete state.themeMode;
    report.coercedSlices.push('themeMode');
  }
  for (const key of ['autoRecalculateGoals', 'goalRecalcPromptSeen'] as const) {
    if (key in state && typeof state[key] !== 'boolean') {
      delete state[key];
      report.coercedSlices.push(key);
    }
  }

  return { state, report };
}

/** Total rows dropped + repaired across a report (import messaging). */
export function sanitizeReportTotal(report: SanitizeReport): number {
  const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
  return sum(report.dropped) + sum(report.repaired);
}

/**
 * P3-C1: persist-health notices. The future-version write block and
 * the corrupt-blob quarantine used to be console.warn-only: a
 * downgraded user edited all session behind success toasts and lost
 * everything on restart, never told. These adapters (and store.ts
 * disaster recovery) now record a notice here; PersistHealthBanner
 * renders it honestly with the remedy. Session-scoped by design —
 * the underlying condition re-detects on every boot, so a notice
 * that matters comes back until it is actually fixed. Write-block
 * notices are not dismissible in the UI while the block stands.
 */
export type PersistHealthNoticeKind =
  | 'write-blocked'
  | 'corrupt-quarantine'
  | 'disaster-recovery';

export interface PersistHealthNotice {
  kind: PersistHealthNoticeKind;
  /** Storage key the notice is about ('' for disaster recovery). */
  name: string;
}

const persistHealthNotices = new Map<string, PersistHealthNotice>();
const persistHealthListeners = new Set<() => void>();

function emitPersistHealth() {
  persistHealthListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // A listener must never break persistence.
    }
  });
}

export function recordPersistHealthNotice(
  kind: PersistHealthNoticeKind,
  name = '',
): void {
  const id = `${kind}:${name}`;
  if (persistHealthNotices.has(id)) return;
  persistHealthNotices.set(id, { kind, name });
  emitPersistHealth();
}

export function clearPersistHealthNotice(
  kind: PersistHealthNoticeKind,
  name = '',
): void {
  if (persistHealthNotices.delete(`${kind}:${name}`)) emitPersistHealth();
}

export function getPersistHealthNotices(): PersistHealthNotice[] {
  return [...persistHealthNotices.values()];
}

export function subscribePersistHealthNotices(fn: () => void): () => void {
  persistHealthListeners.add(fn);
  return () => {
    persistHealthListeners.delete(fn);
  };
}

/** Test-only reset so notice state never leaks between cases. */
export function resetPersistHealthNoticesForTests(): void {
  persistHealthNotices.clear();
  emitPersistHealth();
}

/**
 * Corrupt-blob quarantine (FUNC-3). A persisted blob that is not
 * parseable JSON — or parses to something that is not a zustand
 * persist envelope ({ state, version }) — used to take the whole
 * boot down with it: JSON.parse threw inside zustand's hydrate,
 * onRehydrateStorage got (undefined, error), hasHydrated stayed
 * false all session, disaster recovery (which lives inside the
 * success callback) never ran, and the first set() persist-wrote
 * defaults over the corrupt blob — guest data permanently lost.
 *
 * The adapter validates on read. A corrupt blob is copied verbatim
 * to `<name>_corrupt_<timestamp>` (never silently destroyed — it is
 * the only copy of whatever the user had, and support/a future
 * repair tool can read it), and getItem returns null so zustand
 * rehydrates defaults, fires the success callback, and disaster
 * recovery runs against the emergency snapshot / legacy keys.
 *
 * Quarantine keys sit in the ascend_ namespace, so Delete WebApp
 * Data & Reset sweeps them with everything else.
 */
export function quarantineCorruptBlob(name: string, raw: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  const key = `${name}_corrupt_${Date.now()}`;
  try {
    localStorage.setItem(key, raw);
    return key;
  } catch {
    // Quota: an older quarantine may be holding the space. Drop
    // previous quarantines for this blob and retry once — the
    // newest corrupt copy is the one worth keeping.
    try {
      const stale: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`${name}_corrupt_`)) stale.push(k);
      }
      stale.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {}
      });
      localStorage.setItem(key, raw);
      return key;
    } catch {
      return null;
    }
  }
}

/** True when `raw` is a parseable zustand persist envelope. */
export function isValidPersistEnvelope(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) && isPlainObject(parsed.state);
  } catch {
    return false;
  }
}

/**
 * Wrap a StateStorage so reads validate the persist envelope and
 * quarantine corrupt blobs instead of handing them to zustand.
 * Writes/removes pass through untouched.
 */
export function withCorruptBlobQuarantine<T extends {
  getItem: (name: string) => string | null | Promise<string | null>;
  setItem: (name: string, value: string) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}>(storage: T): T {
  return {
    ...storage,
    getItem: (name: string) => {
      const raw = storage.getItem(name);
      const validate = (value: string | null): string | null => {
        if (value === null || value === undefined) return null;
        if (isValidPersistEnvelope(value)) return value;
        const quarantinedTo = quarantineCorruptBlob(name, value);
        // P3-C1: surface it — recovery from defaults/subset must
        // never be silent.
        recordPersistHealthNotice('corrupt-quarantine', name);
        if (typeof console !== 'undefined') {
          console.warn(
            `[ascend] Corrupt persisted blob for "${name}" quarantined` +
              (quarantinedTo ? ` to "${quarantinedTo}"` : ' (quarantine write failed)') +
              '; booting from defaults + disaster recovery.',
          );
        }
        return null;
      };
      return raw instanceof Promise ? raw.then(validate) : validate(raw);
    },
  };
}

/**
 * FUNC-38: persist-version guard.
 *
 * Two envelope defects silently destroyed data:
 *  1. MISSING version — zustand only calls migrate when
 *     `typeof version === 'number' && version !== options.version`,
 *     so a version-less blob (hand-restored, older tooling) skipped
 *     every migration and rehydrated raw.
 *  2. FUTURE version — a blob written by a NEWER build (downgrade,
 *     sideload rollback) rehydrated through this build's
 *     partialize, which rewrote it at the current version and
 *     destroyed every field this build does not know.
 *
 * The guard normalizes a missing/non-numeric version to 0 (so
 * migrate runs), and for a future version: backs the blob up
 * verbatim to `<name>_future_v<N>` and REFUSES writes to the main
 * key for the session — the newer build's blob stays byte-identical
 * on disk, this build runs on the fields it understands, and
 * upgrading again picks the original blob back up. removeItem
 * (purge / delete-data) clears the block: an explicit wipe is the
 * user's word and later writes are fresh state.
 */
export type PersistEnvelopeVerdict =
  | { kind: 'ok'; version: number }
  | { kind: 'missing-version'; normalizedRaw: string }
  | { kind: 'future'; version: number }
  | { kind: 'invalid' };

export function inspectPersistEnvelope(
  raw: string,
  currentVersion: number,
): PersistEnvelopeVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'invalid' };
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.state)) {
    return { kind: 'invalid' };
  }
  const version = parsed.version;
  if (typeof version !== 'number' || !Number.isFinite(version)) {
    return {
      kind: 'missing-version',
      normalizedRaw: JSON.stringify({ ...parsed, version: 0 }),
    };
  }
  if (version > currentVersion) return { kind: 'future', version };
  return { kind: 'ok', version };
}

export function withPersistVersionGuard<T extends {
  getItem: (name: string) => string | null | Promise<string | null>;
  setItem: (name: string, value: string) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}>(storage: T, currentVersion: number): T & { isWriteBlocked: (name: string) => boolean } {
  const blocked = new Set<string>();
  const warned = new Set<string>();
  const guardRead = (name: string, value: string | null): string | null => {
    if (value === null || value === undefined) return null;
    const verdict = inspectPersistEnvelope(value, currentVersion);
    if (verdict.kind === 'missing-version') return verdict.normalizedRaw;
    if (verdict.kind === 'future') {
      blocked.add(name);
      // P3-C1: the write block must be visible in the UI, not just
      // the console — edits this session will not be saved.
      recordPersistHealthNotice('write-blocked', name);
      // Verbatim backup, refreshed only when the blob changed —
      // the main key itself is already preserved by the write
      // block, this copy survives even a later purge of the key.
      try {
        if (typeof localStorage !== 'undefined') {
          const backupKey = `${name}_future_v${verdict.version}`;
          if (localStorage.getItem(backupKey) !== value) {
            localStorage.setItem(backupKey, value);
          }
        }
      } catch {
        // Quota: the write block still preserves the main blob.
      }
      if (!warned.has(name) && typeof console !== 'undefined') {
        warned.add(name);
        console.warn(
          `[ascend] Persisted blob "${name}" is version ${verdict.version}, newer than this build (${currentVersion}). ` +
            'Writes to it are refused this session so the newer data is not downgraded away.',
        );
      }
    }
    return value;
  };
  return {
    ...storage,
    isWriteBlocked: (name: string) => blocked.has(name),
    getItem: (name: string) => {
      const raw = storage.getItem(name);
      return raw instanceof Promise ? raw.then((v) => guardRead(name, v)) : guardRead(name, raw);
    },
    setItem: (name: string, value: string) => {
      if (blocked.has(name)) return;
      return storage.setItem(name, value);
    },
    removeItem: (name: string) => {
      blocked.delete(name);
      clearPersistHealthNotice('write-blocked', name);
      return storage.removeItem(name);
    },
  };
}
