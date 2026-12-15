/**
 * Forgiving streaks — the "life happens" system.
 *
 * Research basis (Duolingo): a streak freeze produces ~4.5x longer streaks,
 * because the streak survives the missed day instead of resetting to zero.
 * Binary resets and streak shaming are the mechanics that make people quit.
 *
 * Rules:
 * - A day counts as active if: a workout with >= 1 completed set was logged,
 *   OR a run session was logged (runs carry no sets — a finished run is a
 *   training day in its own right), OR 3+ meals were logged.
 *   (Simple, checkable, no steps/hardware needed.)
 * - The streak is consecutive active days ending today or yesterday — so
 *   opening the app in the morning doesn't show a broken streak for a day
 *   that hasn't happened yet.
 * - ONE missed day inside the run auto-consumes a freeze. Two missed days in
 *   a row still break the streak (a freeze saves one bad day, not a bad week).
 * - Max 1 freeze per week; freezes refill every Monday (weeks start Monday).
 * - A freeze NEVER triggers a modal or fanfare. It saves silently — rewarding
 *   forgiveness with a popup would punish the miss by drawing attention to it.
 */
import { getLocalTodayStr, getMondayOfWeek } from './formatters';
import type { WorkoutEntry, MealEntry } from './types';
// Gauntlet DI-14: the activity predicates live in day-activity.ts —
// the single definition shared with home-matrix. Re-exported here so
// existing imports keep working.
import { dayIsActive } from './day-activity';
export { dayIsActive, dayHasWorkoutEffort, MEALS_FOR_ACTIVE_DAY } from './day-activity';

export const FREEZES_PER_WEEK = 1;

function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return getLocalTodayStr(dt);
}

/** Collapse workout + meal history into the sorted set of active day strings. */
export function buildActiveDays(
  workouts: WorkoutEntry[],
  meals: MealEntry[],
): string[] {
  const dates = new Set<string>();
  for (const w of workouts) {
    if (dayIsActive(w.date, workouts, meals)) dates.add(w.date);
  }
  const byDate = new Map<string, MealEntry[]>();
  for (const m of meals) {
    if (!byDate.has(m.date)) byDate.set(m.date, []);
    byDate.get(m.date)!.push(m);
  }
  for (const date of byDate.keys()) {
    if (dayIsActive(date, workouts, meals)) dates.add(date);
  }
  return Array.from(dates).sort();
}

export interface StreakCalcInput {
  /** YYYY-MM-DD strings with activity. */
  dailyActivity: string[];
  /** Freezes available to auto-consume. */
  freezesAvailable: number;
  /** Override "today" (YYYY-MM-DD) — for tests. Defaults to local today. */
  todayStr?: string;
}

export interface StreakResult {
  currentStreak: number;
  longestStreak: number;
  /** Freezes left after auto-consumption during this calculation. */
  freezesAvailable: number;
  /** True when a freeze was silently consumed to bridge a missed day. */
  freezeConsumed: boolean;
  /** The missed day the freeze covered (YYYY-MM-DD), if any. */
  freezeAppliedTo?: string;
}

/**
 * Calculate the current streak. Walks back from today: active days extend the
 * run; the FIRST missed day inside the run auto-consumes a freeze (if one is
 * available) and the run continues; a second consecutive miss ends the run.
 * Days after today are ignored; today may be inactive (day not over) as long
 * as yesterday was active — the streak doesn't break at 9am.
 */
export function calculateStreak(input: StreakCalcInput): StreakResult {
  const today = input.todayStr ?? getLocalTodayStr();
  // FUNC-107: duplicates dedupe via Set (a repeated date used to
  // break the longest run); malformed entries never count.
  const active = new Set(
    (input.dailyActivity || []).filter(
      (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d),
    ),
  );
  // FUNC-60: NaN freezes propagated (Math.max(0, NaN) is NaN, and
  // NaN > 0 is false so the freeze silently never applied while the
  // persisted count stayed NaN). Non-finite means none available.
  let freezesAvailable = Number.isFinite(input.freezesAvailable)
    ? Math.max(0, Math.floor(input.freezesAvailable))
    : 0;

  // Longest run over the whole history (freezes only apply to the live run).
  const sorted = Array.from(active).sort();
  let longestStreak = 0;
  let run = 0;
  let prev: string | null = null;
  for (const day of sorted) {
    if (day > today) break;
    run = prev !== null && shiftDate(prev, 1) === day ? run + 1 : 1;
    prev = day;
    longestStreak = Math.max(longestStreak, run);
  }

  // Current run: walk back from today.
  let currentStreak = 0;
  let freezeConsumed = false;
  let freezeAppliedTo: string | undefined;
  let cursor = today;

  // Today may be inactive (day in progress) — start the run from yesterday
  // without breaking or consuming anything.
  const todayIsGrace = !active.has(cursor);
  if (todayIsGrace) {
    cursor = shiftDate(cursor, -1);
  }

  while (active.has(cursor)) {
    currentStreak++;
    cursor = shiftDate(cursor, -1);
  }

  // The first miss inside the run: auto-consume a freeze — but ONLY if it
  // actually bridges to more active days behind the miss. Burning a freeze
  // that saves nothing would punish the user for a streak that's already gone.
  // FUNC-79: when today is still grace and YESTERDAY was the miss,
  // currentStreak is 0 here — the freeze must bridge yesterday now,
  // or by tomorrow there are two misses and the streak is
  // unrecoverable. (Active 16+17, missed 18, today 19 inactive,
  // 1 freeze -> streak survives instead of reading 0.)
  if (
    (currentStreak > 0 || todayIsGrace) &&
    !active.has(cursor) &&
    freezesAvailable > 0
  ) {
    const behind = shiftDate(cursor, -1);
    if (active.has(behind)) {
      freezesAvailable--;
      freezeConsumed = true;
      freezeAppliedTo = cursor;
      // FUNC-60: the bridged day counts toward the streak length —
      // the freeze kept the streak alive that day.
      currentStreak++;
      cursor = behind;
      while (active.has(cursor)) {
        currentStreak++;
        cursor = shiftDate(cursor, -1);
      }
      // A second miss ends the run — one freeze saves one bad day, not a bad week.
    }
  }

  longestStreak = Math.max(longestStreak, currentStreak);

  return {
    currentStreak,
    longestStreak,
    freezesAvailable,
    freezeConsumed,
    ...(freezeAppliedTo ? { freezeAppliedTo } : {}),
  };
}

export interface StreakState {
  freezesAvailable: number;
  freezesUsedThisWeek: number;
  /** YYYY-MM-DD of the Monday that started the current freeze week. */
  weekStart: string;
  longestStreak: number;
  /**
   * The missed day (YYYY-MM-DD) the most recent freeze covered.
   * Persisted so a weekly refill can never re-consume a fresh freeze
   * for the SAME already-bridged miss (QA4-011): a freeze covers a
   * given calendar day at most once, ever.
   */
  freezeAppliedTo?: string;
}

export function getInitialStreakState(): StreakState {
  return {
    freezesAvailable: FREEZES_PER_WEEK,
    freezesUsedThisWeek: 0,
    weekStart: getLocalTodayStr(getMondayOfWeek()),
    longestStreak: 0,
  };
}

/**
 * Refresh freeze inventory at week boundaries. Every Monday: a fresh freeze,
 * used-this-week counter reset. Unused freezes do NOT roll over — the cap is
 * the forgiveness, never a resource to hoard or buy.
 */
export function refreshFreezeWeek(
  state: StreakState,
  today: Date = new Date(),
): StreakState {
  const weekStart = getLocalTodayStr(getMondayOfWeek(today));
  // FUNC-60: refill ONLY when a later Monday has actually arrived.
  // Any-difference refilled on a future weekStart too, so moving the
  // device clock forward/back farmed a fresh freeze each toggle.
  if (/^\d{4}-\d{2}-\d{2}$/.test(state.weekStart || '') && weekStart <= state.weekStart) {
    // Sanitize NaN inventory even when no refill is due.
    if (
      Number.isFinite(state.freezesAvailable) &&
      Number.isFinite(state.freezesUsedThisWeek) &&
      Number.isFinite(state.longestStreak)
    ) {
      return state;
    }
    return {
      ...state,
      freezesAvailable: Number.isFinite(state.freezesAvailable)
        ? Math.max(0, Math.floor(state.freezesAvailable))
        : 0,
      freezesUsedThisWeek: Number.isFinite(state.freezesUsedThisWeek)
        ? Math.max(0, Math.floor(state.freezesUsedThisWeek))
        : 0,
      longestStreak: Number.isFinite(state.longestStreak)
        ? Math.max(0, Math.floor(state.longestStreak))
        : 0,
    };
  }
  return {
    ...state,
    weekStart,
    freezesAvailable: FREEZES_PER_WEEK,
    freezesUsedThisWeek: 0,
  };
}

/**
 * Apply a streak calculation to persisted state: consume the freeze if the
 * calculation used one, and record the longest streak. Pure.
 */
export function applyStreakResult(
  state: StreakState,
  result: StreakResult,
): StreakState {
  // FUNC-60: NaN never persists through here.
  const sane = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
  return {
    ...state,
    freezesAvailable: sane(result.freezesAvailable),
    freezesUsedThisWeek:
      sane(state.freezesUsedThisWeek) + (result.freezeConsumed ? 1 : 0),
    longestStreak: Math.max(sane(state.longestStreak), sane(result.longestStreak)),
    ...(result.freezeConsumed && result.freezeAppliedTo
      ? { freezeAppliedTo: result.freezeAppliedTo }
      : {}),
  };
}

/** Initial persisted shape for the streak slice of the store. */
export function getInitialXState(): StreakState {
  return getInitialStreakState();
}
