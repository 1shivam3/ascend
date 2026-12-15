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
 * Repair one exercise-list-bearing row (workout / plan / draft):
 * exercises must be an array of objects, each with a sets array of
 * objects. Returns the row (same reference when already sound) and
 * whether anything was repaired.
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
    if (!Array.isArray(ex.sets)) {
      repaired = true;
      return [{ ...ex, sets: [] }];
    }
    const sets = ex.sets.filter((s) => {
      if (isPlainObject(s)) return true;
      repaired = true;
      return false;
    });
    return [sets.length === ex.sets.length ? ex : { ...ex, sets }];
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
        const foods = meal.foods.filter((f) => {
          if (isPlainObject(f)) return true;
          drop(key, 1);
          return false;
        });
        return foods.length === meal.foods.length ? meal : { ...meal, foods };
      });
    }
    if (key === 'workouts' || key === 'plannedWorkouts') {
      rows = rows.map((row) => {
        const { row: fixed, repaired } = repairExerciseRow(row);
        if (repaired) repair(key, 1);
        return fixed;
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
      return storage.removeItem(name);
    },
  };
}
