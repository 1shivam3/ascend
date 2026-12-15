/**
 * Progress analytics helpers (FUNC-59).
 *
 * The Progress page used to merge PR + session points inline with
 * last-wins semantics, recompute PR e1RM from the added load only
 * (an unweighted pull-up charted at 0), cut ranges off at a UTC
 * timestamp, and include future-dated points. These pure helpers are
 * the single implementation the page now calls, so the rules are
 * unit-testable:
 *
 * - One point per LOCAL day, the day's BEST value (max), never
 *   whichever row happened to be processed last.
 * - PR e1RM comes from the stored oneRepMax (total basis for
 *   bodyweight lifts) when present; the added-load recompute is only
 *   a fallback for legacy rows without one.
 * - Range cutoffs are local calendar days, and future days are
 *   excluded — a point dated tomorrow is not progress yet.
 * - Legacy PRs missing weightLbs (or weightKg) derive the other unit
 *   instead of displaying 0.
 */
import { calculateOneRepMax } from './strength-standards';
import { kgToLbs, lbsToKg } from './units';
import { normalizeDateToLocalDay, isRealCalendarDay } from './formatters';
import type { PersonalRecord, Unit } from './types';

export interface ProgressPoint {
  date: string; // YYYY-MM-DD local day
  value: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** A PR's set weight in the display unit, deriving a missing side. */
export function prWeightInUnit(
  pr: Pick<PersonalRecord, 'weightKg' | 'weightLbs'>,
  unit: Unit
): number {
  const kg = typeof pr.weightKg === 'number' && Number.isFinite(pr.weightKg) ? pr.weightKg : 0;
  const lbs =
    typeof pr.weightLbs === 'number' && Number.isFinite(pr.weightLbs) ? pr.weightLbs : 0;
  if (unit === 'lbs') return lbs > 0 ? lbs : kgToLbs(kg);
  return kg > 0 ? kg : lbsToKg(lbs);
}

/**
 * A PR's e1RM in the display unit. Stored oneRepMax is kg and, for
 * bodyweight lifts, already includes bodyweight — recomputing from
 * weightKg (added load only) charted unweighted pull-ups at 0.
 */
export function prE1RMInUnit(
  pr: Pick<PersonalRecord, 'weightKg' | 'weightLbs' | 'reps' | 'oneRepMax'>,
  unit: Unit
): number {
  if (typeof pr.oneRepMax === 'number' && Number.isFinite(pr.oneRepMax) && pr.oneRepMax > 0) {
    return round1(unit === 'lbs' ? kgToLbs(pr.oneRepMax) : pr.oneRepMax);
  }
  return round1(calculateOneRepMax(prWeightInUnit(pr, unit), pr.reps));
}

/**
 * Merge point sources into one best-per-day series. Invalid dates,
 * non-finite/non-positive values, and future days (after todayStr)
 * are dropped. Dates are normalized to their local day first, so an
 * ISO timestamp and its YYYY-MM-DD twin land on the same point.
 */
export function mergeDailyBestPoints(
  sources: readonly (readonly ProgressPoint[])[],
  todayStr: string
): ProgressPoint[] {
  const byDay = new Map<string, number>();
  for (const source of sources) {
    for (const point of source) {
      if (!point || typeof point.date !== 'string') continue;
      const day = normalizeDateToLocalDay(point.date);
      if (!isRealCalendarDay(day) || day > todayStr) continue;
      if (!Number.isFinite(point.value) || point.value <= 0) continue;
      const value = round1(point.value);
      const prev = byDay.get(day);
      if (prev === undefined || value > prev) byDay.set(day, value);
    }
  }
  return Array.from(byDay.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([date, value]) => ({ date, value }));
}

/** Shift a YYYY-MM-DD day by whole days (local calendar math). */
export function shiftLocalDay(dayStr: string, days: number): string {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${dt.getFullYear()}-${mm}-${dd}`;
}

/**
 * Keep points inside the trailing `rangeDays` LOCAL days ending
 * today (inclusive). Replaces the old `Date.now() - N*86400000`
 * cutoff compared against UTC-midnight-parsed date strings, which
 * dropped/kept the boundary day depending on timezone and hour.
 */
export function filterPointsToLocalRange(
  points: readonly ProgressPoint[],
  rangeDays: number,
  todayStr: string
): ProgressPoint[] {
  const cutoff = shiftLocalDay(todayStr, -(Math.max(1, rangeDays) - 1));
  return points.filter((p) => p.date >= cutoff && p.date <= todayStr);
}

/**
 * The current week's effective session target, prorated by elapsed
 * days (today included, 1..7). Monday of a 5-day week is not
 * "0 of 5" — only one day has had a chance to happen.
 */
export function proratedWeekTarget(weeklyTarget: number, elapsedDays: number): number {
  if (!Number.isFinite(weeklyTarget) || weeklyTarget <= 0) return 0;
  const elapsed = Math.min(7, Math.max(1, Math.floor(elapsedDays) || 1));
  return Math.min(weeklyTarget, Math.max(1, Math.ceil((weeklyTarget * elapsed) / 7)));
}
