import type { PersonalRecord } from './types';

/**
 * QA-hardening R2 — the ONE PR-detection source for the post-workout
 * take. Before this, the take sheet's banner counted every record
 * dated today (including PRs from an earlier session the same day)
 * while the coach context's trend lines cited the FIRST record whose
 * name loosely matched an exercise — so the banner and the headline
 * could celebrate different "PRs", or a held PR could be announced
 * beside a bogus percentage. Both surfaces now read from here:
 * the banner from detectSessionPRs (records attributable to the
 * session just finished) and the context from getBestPRForExercise
 * (the standing best for an exercise).
 */

const keyOf = (name: string) => (name || '').trim().toLowerCase();
const dayOf = (date: string) => (date || '').split('T')[0];

/** The standing best record for an exercise: highest estimated 1RM,
 *  ties broken toward the most recent date. Null when none exists. */
export function getBestPRForExercise(
  prs: PersonalRecord[] | null | undefined,
  exerciseName: string,
): PersonalRecord | null {
  const key = keyOf(exerciseName);
  if (!key) return null;
  let best: PersonalRecord | null = null;
  for (const pr of prs || []) {
    if (keyOf(pr.exercise) !== key) continue;
    if (
      !best ||
      (pr.oneRepMax || 0) > (best.oneRepMax || 0) ||
      ((pr.oneRepMax || 0) === (best.oneRepMax || 0) && dayOf(pr.date) > dayOf(best.date))
    ) {
      best = pr;
    }
  }
  return best;
}

/**
 * Records minted by THIS session. FUNC-89: when the workout id is
 * known, attribution is exact — only records stamped with that
 * session id count, so an earlier same-day session's PR is never
 * re-announced. Legacy callers without an id keep the day+exercise
 * heuristic.
 */
export function detectSessionPRs(
  prs: PersonalRecord[] | null | undefined,
  workout:
    | { id?: string; date: string; exercises: { name: string }[] }
    | null
    | undefined,
): PersonalRecord[] {
  if (!workout) return [];
  const names = new Set((workout.exercises || []).map((e) => keyOf(e.name)));
  if (workout.id) {
    const day = dayOf(workout.date);
    return (prs || []).filter((pr) => {
      if (!names.has(keyOf(pr.exercise))) return false;
      if (pr.workoutId) return pr.workoutId === workout.id;
      // Legacy unstamped record: attributable only when same day and
      // no stamped record proves another session owned that lift
      // that day (otherwise it may be the earlier session's PR).
      if (!day || dayOf(pr.date) !== day) return false;
      return !(prs || []).some(
        (other) =>
          other.workoutId &&
          other.workoutId !== workout.id &&
          keyOf(other.exercise) === keyOf(pr.exercise) &&
          dayOf(other.date) === day,
      );
    });
  }
  const day = dayOf(workout.date);
  if (!day) return [];
  return (prs || []).filter(
    (pr) => dayOf(pr.date) === day && names.has(keyOf(pr.exercise)),
  );
}
