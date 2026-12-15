/**
 * PR re-evaluation after a completed-set edit (Certification F3).
 *
 * PRs are STORED records (state.prs), minted once at workout-finish
 * time by ActiveWorkoutScreen's detection: per exercise, at most one
 * record — an all-time 1RM PR when the session's top set beats the
 * best recorded e1RM, else a rep PR when a set beats every previous
 * rep count at (about) the same load. Nothing ever revisited those
 * records, so correcting a mis-logged set in History left a stale PR
 * standing on a performance the athlete says never happened — and a
 * set mis-logged LOW never earned the PR it deserved.
 *
 * This module is the pure planner for fixing that. It re-runs the
 * finish detection (same filters, same caps, same rounding) for one
 * exercise of one edited session and decides, conservatively:
 *
 * - WHICH existing record the session itself minted (the
 *   "attributable" record): it must match the exercise, the workout's
 *   date, an auto-generated note, and the exact weight/reps/e1RM the
 *   PRE-edit sets would have produced. A manually added or imported
 *   record never matches all four, so user-owned PRs are never
 *   touched.
 * - WHAT the corrected sets earn against every OTHER record: if they
 *   still earn a PR, the attributable record is updated in place; if
 *   they no longer earn one, the attributable record is deleted (it
 *   described a set that, as corrected, was never performed); if the
 *   session minted nothing but the corrected sets now beat every
 *   record, a new record is created — dated on the workout, not
 *   today, because that is when the performance happened.
 *
 * The caller applies the plan through the ordinary store actions
 * (addPR / updatePR / deletePR), so sanitization, tombstones, XP and
 * sync stamping all follow the established paths.
 */
import { calculateOneRepMax, getEffectiveExerciseLoad, isBodyweightExercise } from './strength-standards';
import { MAX_WORKOUT_WEIGHT_KG } from './workout-engine';
import { DEFAULT_BODYWEIGHT_KG } from './defaults';
import { isSetCompleted } from './types';
import type { PersonalRecord, Unit, WorkoutEntry, WorkoutSet } from './types';
import { kgToLbs, lbsToKg } from './units';
import { normalizeDateToLocalDay } from './formatters';

export interface SessionTopSet {
  weightKg: number;
  reps: number;
  e1RMKg: number;
  /** FUNC-90: unrounded e1RM for gating (rounding first could
   *  mint/deny a PR on a 0.05 kg rounding edge). */
  e1RMRawKg?: number;
}

export interface SessionRepPR {
  weightKg: number;
  weightLbs: number;
  reps: number;
  prevReps: number;
  e1RMKg: number;
}

export interface SessionBest {
  topSet: SessionTopSet | null;
  bestRepPR: SessionRepPR | null;
}

export interface SessionPROutcome {
  kind: '1rm' | 'reps';
  weightKg: number;
  weightLbs: number;
  reps: number;
  oneRepMax: number;
  prevReps?: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * The session's best performances for one exercise — the raw material
 * of finish-time detection, ungated. Mirrors ActiveWorkoutScreen:
 * completed non-warmup sets only, lbs→kg conversion, the 500 kg
 * sanity cap, bodyweight exercises evaluated at bodyweight + added
 * load, dampened-Epley e1RM. `historyWorkouts` feeds the rep-PR scan
 * and must EXCLUDE the session being evaluated (at finish time the
 * session was not yet in history either).
 */
export function computeSessionBest(
  exerciseName: string,
  sets: WorkoutSet[],
  historyWorkouts: WorkoutEntry[],
  bodyweightKg: number,
  sessionDate?: string,
): SessionBest {
  const isBW = isBodyweightExercise(exerciseName);
  const userBW = bodyweightKg || DEFAULT_BODYWEIGHT_KG;
  // FUNC-21: rep-PR comparison is against PAST sessions only. A
  // later session beating the rep count must not retroactively
  // erase this session's PR. Callers that replay in date order pass
  // strictly-earlier sessions; the date filter here is the guard for
  // every other caller. Same-day sessions are excluded by the strict
  // comparison — replay order is the same-day tie-break.
  const sessionDay = sessionDate ? normalizeDateToLocalDay(sessionDate) : null;
  const pastHistory = sessionDay
    ? (historyWorkouts || []).filter(
        (w) => normalizeDateToLocalDay(w.date) < sessionDay,
      )
    : historyWorkouts || [];
  let topSet: SessionTopSet | null = null;
  let bestRepPR: SessionRepPR | null = null;

  for (const s of sets || []) {
    if (s.isWarmup || !isSetCompleted(s)) continue;
    const sWeight = parseFloat(String(s.weight)) || 0;
    const sReps = parseInt(String(s.reps), 10) || 0;
    // FUNC-90: finite checks — Infinity weight/reps never mint.
    if (!Number.isFinite(sWeight) || !Number.isFinite(sReps)) continue;
    if (!(sReps > 0 && sReps <= 1000 && (sWeight > 0 || isBW))) continue;
    if (sWeight < 0) continue;
    const wKg = s.unit === 'lbs' ? lbsToKg(sWeight) : sWeight;
    // SIM-P1-06: an above-cap load never feeds PR detection.
    // FUNC-90: the cap applies to the EFFECTIVE load too — an absurd
    // added load on a bodyweight lift (bodyweight + 900 kg) used to
    // skip the cap entirely and mint a PR.
    const effectiveKg = getEffectiveExerciseLoad(exerciseName, wKg, userBW);
    if (!Number.isFinite(effectiveKg) || effectiveKg > MAX_WORKOUT_WEIGHT_KG) continue;
    const e1rm = calculateOneRepMax(effectiveKg, sReps);
    if (!Number.isFinite(e1rm)) continue;

    if (!topSet || e1rm > (topSet.e1RMRawKg ?? topSet.e1RMKg)) {
      topSet = { weightKg: round1(wKg), reps: sReps, e1RMKg: round1(e1rm), e1RMRawKg: e1rm };
    }

    let maxPrevRepsAtWeight = 0;
    for (const pastWk of pastHistory) {
      for (const pastEx of pastWk.exercises || []) {
        if (pastEx.name.toLowerCase() !== exerciseName.toLowerCase()) continue;
        for (const pastSet of pastEx.sets || []) {
          if (pastSet.isWarmup || !isSetCompleted(pastSet)) continue;
          const pw = parseFloat(String(pastSet.weight)) || 0;
          const pr = parseInt(String(pastSet.reps), 10) || 0;
          if (!Number.isFinite(pw) || !Number.isFinite(pr)) continue;
          const pwKg = pastSet.unit === 'lbs' ? lbsToKg(pw) : pw;
          if (Math.abs(pwKg - wKg) < 1.0 && pr > maxPrevRepsAtWeight) {
            maxPrevRepsAtWeight = pr;
          }
        }
      }
    }

    if (maxPrevRepsAtWeight > 0 && sReps > maxPrevRepsAtWeight) {
      if (!bestRepPR || sReps - maxPrevRepsAtWeight > bestRepPR.reps - bestRepPR.prevReps) {
        bestRepPR = {
          weightKg: round1(wKg),
          weightLbs: round1(kgToLbs(wKg)),
          reps: sReps,
          prevReps: maxPrevRepsAtWeight,
          e1RMKg: round1(e1rm),
        };
      }
    }
  }

  return { topSet, bestRepPR };
}

/**
 * Applies the finish-time gate to a raw session best: a 1RM PR when
 * the top set's e1RM beats the best previously recorded e1RM,
 * otherwise a rep PR when one was found, otherwise nothing.
 */
export function gateSessionOutcome(best: SessionBest, priorBest1RMKg: number): SessionPROutcome | null {
  // FUNC-90: gate on the unrounded e1RM; finite prior only.
  const prior = Number.isFinite(priorBest1RMKg) ? priorBest1RMKg : 0;
  const topRaw = best.topSet ? (best.topSet.e1RMRawKg ?? best.topSet.e1RMKg) : 0;
  if (best.topSet && Number.isFinite(topRaw) && topRaw > prior && topRaw > 0) {
    return {
      kind: '1rm',
      weightKg: best.topSet.weightKg,
      weightLbs: round1(kgToLbs(best.topSet.weightKg)),
      reps: best.topSet.reps,
      oneRepMax: best.topSet.e1RMKg,
    };
  }
  if (best.bestRepPR) {
    return {
      kind: 'reps',
      weightKg: best.bestRepPR.weightKg,
      weightLbs: best.bestRepPR.weightLbs,
      reps: best.bestRepPR.reps,
      oneRepMax: best.bestRepPR.e1RMKg,
      prevReps: best.bestRepPR.prevReps,
    };
  }
  return null;
}

const BASELINE_NOTE = 'Baseline established from first session';
const ALL_TIME_NOTE = 'All-Time 1RM PR';

/**
 * The note a minted record carries. §23 (Phase 3.1): the note is
 * display text + the derived-provenance marker — the BASELINE fact
 * itself lives in the record's `isBaseline` field (written wherever
 * this note is written), never in the text alone.
 */
export function outcomeNote(outcome: SessionPROutcome, isFirstExposure: boolean, userUnit: Unit): string {
  if (outcome.kind === '1rm') {
    return isFirstExposure ? BASELINE_NOTE : ALL_TIME_NOTE;
  }
  const shown = userUnit === 'lbs' ? outcome.weightLbs : outcome.weightKg;
  return `Rep PR: +${outcome.reps - (outcome.prevReps || 0)} reps at ${shown} ${userUnit}`;
}

function outcomeMatchesRecord(outcome: SessionPROutcome, pr: PersonalRecord): boolean {
  const kindMatches =
    outcome.kind === '1rm'
      ? pr.prType === '1rm' && (pr.notes === ALL_TIME_NOTE || pr.notes === BASELINE_NOTE)
      : pr.prType === 'reps' && typeof pr.notes === 'string' && pr.notes.startsWith('Rep PR:');
  return (
    kindMatches &&
    Math.abs((pr.weightKg || 0) - outcome.weightKg) <= 0.051 &&
    pr.reps === outcome.reps &&
    Math.abs((pr.oneRepMax || 0) - outcome.oneRepMax) <= 0.051
  );
}

/**
 * Finds the record the session itself minted, by re-deriving the
 * outcome the PRE-edit sets produced and matching it exactly
 * (exercise + workout date + auto note + values). Returns undefined
 * when nothing matches — the conservative case: no record is touched.
 */
export function findAttributablePR(
  prs: PersonalRecord[],
  exerciseName: string,
  workoutDate: string,
  oldBest: SessionBest,
): PersonalRecord | undefined {
  // Finish mints the 1RM outcome when it gates, else the rep outcome —
  // but the gate compared against records as they stood THEN. For
  // attribution we only need the values the session performed, so try
  // both performed outcomes (1RM first, as finish prioritizes it).
  const candidates: SessionPROutcome[] = [];
  if (oldBest.topSet) {
    candidates.push({
      kind: '1rm',
      weightKg: oldBest.topSet.weightKg,
      weightLbs: round1(kgToLbs(oldBest.topSet.weightKg)),
      reps: oldBest.topSet.reps,
      oneRepMax: oldBest.topSet.e1RMKg,
    });
  }
  if (oldBest.bestRepPR) {
    candidates.push({
      kind: 'reps',
      weightKg: oldBest.bestRepPR.weightKg,
      weightLbs: oldBest.bestRepPR.weightLbs,
      reps: oldBest.bestRepPR.reps,
      oneRepMax: oldBest.bestRepPR.e1RMKg,
      prevReps: oldBest.bestRepPR.prevReps,
    });
  }
  for (const candidate of candidates) {
    const match = (prs || []).find(
      (pr) =>
        pr.exercise.trim().toLowerCase() === exerciseName.trim().toLowerCase() &&
        pr.date === workoutDate &&
        outcomeMatchesRecord(candidate, pr),
    );
    if (match) return match;
  }
  return undefined;
}

export interface PRChangePlan {
  create?: Omit<PersonalRecord, 'id'>;
  update?: { id: string; fields: Partial<PersonalRecord> };
  deleteId?: string;
}

/**
 * Plans the PR-record changes for one exercise of one edited workout.
 * `oldSets` / `newSets` are the exercise's sets (aggregated across
 * duplicate blocks of the same exercise in the session) before and
 * after the edit. Pure: reads nothing, mutates nothing.
 */
export function planPRChangesAfterSetEdit(args: {
  exerciseName: string;
  workoutDate: string;
  editedWorkoutId: string;
  oldSets: WorkoutSet[];
  newSets: WorkoutSet[];
  prs: PersonalRecord[];
  allWorkouts: WorkoutEntry[];
  bodyweightKg: number;
  userUnit: Unit;
}): PRChangePlan {
  const { exerciseName, workoutDate, editedWorkoutId, oldSets, newSets, prs, allWorkouts, bodyweightKg, userUnit } = args;
  // FUNC-21: strictly-past history only (see computeSessionBest).
  const history = (allWorkouts || []).filter(
    (w) =>
      w.id !== editedWorkoutId &&
      normalizeDateToLocalDay(w.date) < normalizeDateToLocalDay(workoutDate),
  );

  const oldBest = computeSessionBest(exerciseName, oldSets, history, bodyweightKg, workoutDate);
  const attributable = findAttributablePR(prs, exerciseName, workoutDate, oldBest);

  const otherRecords = (prs || []).filter(
    (pr) => pr.exercise.trim().toLowerCase() === exerciseName.trim().toLowerCase() && pr.id !== attributable?.id,
  );
  // FUNC-90: only records strictly BEFORE the session gate it. A
  // manual PR entered later the same day (or a future-dated record)
  // must not retroactively block this session's PR, and baseline
  // means no prior record at all.
  const workoutDay = normalizeDateToLocalDay(workoutDate);
  const priorRecords = otherRecords.filter(
    (pr) => normalizeDateToLocalDay(pr.date) < workoutDay,
  );
  const priorBest1RMKg = priorRecords.reduce((m, p) => (Number.isFinite(p.oneRepMax) ? Math.max(m, p.oneRepMax) : m), 0);

  const newBest = computeSessionBest(exerciseName, newSets, history, bodyweightKg, workoutDate);
  let newOutcome = gateSessionOutcome(newBest, priorBest1RMKg);
  const isFirstExposure = priorRecords.length === 0;
  // FUNC-90 boundary: a same-day manual record does not block a
  // session that beats the strictly-prior best, but it does stop a
  // duplicate BASELINE being minted underneath it when there is no
  // prior record at all (manual record stays untouched either way).
  if (newOutcome && isFirstExposure) {
    const sameDayBest = otherRecords
      .filter((pr) => normalizeDateToLocalDay(pr.date) === workoutDay)
      .reduce((m, p) => (Number.isFinite(p.oneRepMax) ? Math.max(m, p.oneRepMax) : m), 0);
    if (sameDayBest >= newOutcome.oneRepMax) newOutcome = null;
  }

  if (attributable && newOutcome) {
    if (outcomeMatchesRecord(newOutcome, attributable)) return {};
    return {
      update: {
        id: attributable.id,
        fields: {
          weightKg: newOutcome.weightKg,
          weightLbs: newOutcome.weightLbs,
          reps: newOutcome.reps,
          oneRepMax: newOutcome.oneRepMax,
          prType: newOutcome.kind,
          notes: outcomeNote(newOutcome, isFirstExposure, userUnit),
          // §23: the baseline fact is the field, kept in step with the note.
          isBaseline: isFirstExposure,
          // FUNC-89: attribute the record to its session.
          workoutId: editedWorkoutId,
        },
      },
    };
  }
  if (attributable && !newOutcome) {
    return { deleteId: attributable.id };
  }
  if (!attributable && newOutcome) {
    return {
      create: {
        exercise: exerciseName,
        weightKg: newOutcome.weightKg,
        weightLbs: newOutcome.weightLbs,
        reps: newOutcome.reps,
        oneRepMax: newOutcome.oneRepMax,
        date: workoutDate,
        notes: outcomeNote(newOutcome, isFirstExposure, userUnit),
        prType: newOutcome.kind,
        isBaseline: isFirstExposure ? true : undefined,
        workoutId: editedWorkoutId,
      },
    };
  }
  return {};
}

// ─── Whole-history recompute (QA-hardening R1) ──────────────────────────────
//
// The set-edit planner above fixes the records of ONE edited session.
// Workout deletion and its Undo change history itself: the session that
// minted a PR can vanish (or return), and every derived record for the
// affected exercises must be re-based on the history that remains.
// Before this, deleteWorkout never touched state.prs, so the Library
// could show "No history logged" beside a standing "PR: 140 kg" — the
// record outlived the performance that earned it.
//
// Classification: a record is DERIVED (history-owned) iff its note is
// one of the auto-generated forms the finish paths write — the two
// 1RM notes, the Log Past path's auto-detected note, or a "Rep PR: …"
// note. Everything else (Record Personal Best modal entries, CSV
// imports, user-edited notes) is user-owned and is NEVER created,
// updated, or deleted here.
//
// Method: replay finish detection over the remaining sessions of the
// exercise in date order, gating each session against user-owned
// records dated on or before it plus the outcomes the replay itself
// has already produced — the same position finish detection was in.
// Diff the replay against the existing derived records by content
// (date + kind + values): matches keep their ids, missing outcomes are
// created with deterministic ids (so a delete → undo → delete cycle
// converges instead of stacking duplicates or re-awarding XP under a
// fresh id), and derived records the replay no longer produces are
// deleted.

const AUTO_DETECTED_NOTE = 'Auto-detected from workout session';

export function isDerivedPR(pr: PersonalRecord): boolean {
  const notes = pr.notes || '';
  return (
    notes === BASELINE_NOTE ||
    notes === ALL_TIME_NOTE ||
    notes === AUTO_DETECTED_NOTE ||
    notes.startsWith('Rep PR:')
  );
}

function derivedRecordMatchesOutcome(
  pr: PersonalRecord,
  date: string,
  outcome: SessionPROutcome,
): boolean {
  if (pr.date !== date) return false;
  if (Math.abs((pr.weightKg || 0) - outcome.weightKg) > 0.051) return false;
  if (pr.reps !== outcome.reps) return false;
  if (Math.abs((pr.oneRepMax || 0) - outcome.oneRepMax) > 0.051) return false;
  const notes = pr.notes || '';
  if (outcome.kind === 'reps') return notes.startsWith('Rep PR:');
  return notes === BASELINE_NOTE || notes === ALL_TIME_NOTE || notes === AUTO_DETECTED_NOTE;
}

export function derivedPRId(
  exerciseName: string,
  date: string,
  outcome: SessionPROutcome,
  workoutId?: string,
): string {
  const slug =
    exerciseName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') ||
    'exercise';
  // FUNC-90: slug collisions ("Bench Press!" vs "Bench Press?")
  // and two same-day sessions with identical outcomes used to mint
  // the same id. A short hash of the exact name + session id keeps
  // ids deterministic (delete/undo converges) yet distinct.
  let hash = 0x811c9dc5;
  const seed = `${exerciseName.trim().toLowerCase()}|${workoutId || ''}`;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `pr-auto-${slug}-${date}-${outcome.kind}-${outcome.weightKg}-${outcome.reps}-${hash.toString(16).padStart(8, '0')}`;
}

export interface DerivedPRSyncPlan {
  create: PersonalRecord[];
  deleteIds: string[];
  /** FUNC-90/89: matched records whose baseline flag / note /
   *  session attribution went stale after a history change. */
  update: Array<{ id: string; fields: Partial<PersonalRecord> }>;
}

/**
 * Plans the derived-record sync for the given exercises against the
 * history as it stands NOW (`allWorkouts` is the post-change history).
 * Pure: reads nothing, mutates nothing. The caller applies the plan
 * through the store's own bookkeeping (tombstones included).
 */
export function planDerivedPRsAfterHistoryChange(args: {
  exerciseNames: string[];
  prs: PersonalRecord[];
  allWorkouts: WorkoutEntry[];
  bodyweightKg: number;
  userUnit: Unit;
}): DerivedPRSyncPlan {
  const { prs, allWorkouts, bodyweightKg, userUnit } = args;
  const create: PersonalRecord[] = [];
  const deleteIds: string[] = [];
  const update: DerivedPRSyncPlan['update'] = [];

  const exerciseKeys = new Map<string, string>();
  for (const name of args.exerciseNames || []) {
    const key = (name || '').trim().toLowerCase();
    if (key && !exerciseKeys.has(key)) exerciseKeys.set(key, name);
  }

  for (const [key, displayName] of exerciseKeys) {
    const records = (prs || []).filter(
      (pr) => pr.exercise.trim().toLowerCase() === key,
    );
    const derived = records.filter(isDerivedPR);

    const expected = replayExerciseOutcomes({
      exerciseName: displayName,
      prs,
      allWorkouts,
      bodyweightKg,
    });

    const unmatched = [...derived];
    for (const exp of expected) {
      const matchIdx = unmatched.findIndex((pr) =>
        derivedRecordMatchesOutcome(pr, exp.date, exp.outcome),
      );
      if (matchIdx >= 0) {
        const [matched] = unmatched.splice(matchIdx, 1);
        // FUNC-90: reconcile the baseline flag/note (history changes
        // can make a record the first exposure, or stop being one)
        // and FUNC-89 session attribution on the kept record.
        const wantBaseline = exp.isFirstExposure ? true : undefined;
        const wantNote = outcomeNote(exp.outcome, exp.isFirstExposure, userUnit);
        const noteStale =
          exp.outcome.kind === '1rm' &&
          matched.notes !== AUTO_DETECTED_NOTE &&
          matched.notes !== wantNote;
        if (
          matched.isBaseline !== wantBaseline ||
          noteStale ||
          matched.workoutId !== exp.workoutId
        ) {
          update.push({
            id: matched.id,
            fields: {
              isBaseline: wantBaseline,
              ...(noteStale ? { notes: wantNote } : {}),
              workoutId: exp.workoutId,
            },
          });
        }
      } else {
        create.push({
          id: derivedPRId(displayName, exp.date, exp.outcome, exp.workoutId),
          exercise: displayName,
          weightKg: exp.outcome.weightKg,
          weightLbs: exp.outcome.weightLbs,
          reps: exp.outcome.reps,
          oneRepMax: exp.outcome.oneRepMax,
          date: exp.date,
          notes: outcomeNote(exp.outcome, exp.isFirstExposure, userUnit),
          prType: exp.outcome.kind,
          // §23: the baseline fact is the field, not only the note.
          isBaseline: exp.isFirstExposure ? true : undefined,
          workoutId: exp.workoutId,
        });
      }
    }
    for (const stale of unmatched) deleteIds.push(stale.id);
  }

  return { create, deleteIds, update };
}

export interface ReplayOutcome {
  workoutId: string;
  date: string;
  outcome: SessionPROutcome;
  isFirstExposure: boolean;
}

/**
 * THE replay (§23, Phase 3.1): re-run finish detection over the
 * sessions of one exercise in date order, gating each session
 * against user-owned records dated on or before it plus the
 * outcomes the replay itself has already produced — the same
 * position finish detection was in. This is the single source both
 * the record reconciler (above) and the read-time PR marks (below)
 * derive from, so the stored records and every "was that a PR?"
 * answer can never disagree.
 */
export function replayExerciseOutcomes(args: {
  exerciseName: string;
  prs: PersonalRecord[];
  allWorkouts: WorkoutEntry[];
  bodyweightKg: number;
}): ReplayOutcome[] {
  const { exerciseName, prs, allWorkouts, bodyweightKg } = args;
  const key = exerciseName.trim().toLowerCase();
  const owned = (prs || []).filter(
    (pr) => pr.exercise.trim().toLowerCase() === key && !isDerivedPR(pr),
  );

  // Sessions containing the exercise, in the order finish detection
  // met them: by date, ties broken by history order.
  const sessions = (allWorkouts || [])
    .map((w, index) => ({ w, index }))
    .filter(({ w }) =>
      (w.exercises || []).some((e) => e.name.trim().toLowerCase() === key),
    )
    .sort((a, b) =>
      a.w.date === b.w.date ? a.index - b.index : a.w.date < b.w.date ? -1 : 1,
    );

  const outcomes: ReplayOutcome[] = [];
  let runningBestKg = 0;
  let baselineSuppressedByManual = false;
  for (let sessionIdx = 0; sessionIdx < sessions.length; sessionIdx++) {
    const { w } = sessions[sessionIdx];
    // FUNC-90: strictly-before, matching planPRChangesAfterSetEdit —
    // a same-day manual record must not block the session's PR.
    const ownedBestByThen = owned
      .filter((pr) => normalizeDateToLocalDay(pr.date) < normalizeDateToLocalDay(w.date))
      .reduce((m, pr) => (Number.isFinite(pr.oneRepMax) ? Math.max(m, pr.oneRepMax) : m), 0);
    const gateBestKg = Math.max(runningBestKg, ownedBestByThen);
    const sets = (w.exercises || [])
      .filter((e) => e.name.trim().toLowerCase() === key)
      .flatMap((e) => e.sets || []);
    // FUNC-21: strictly-earlier sessions only — a later session
    // beating the rep count must not erase this session's rep PR.
    // Same-day tie-break is replay (history) order.
    const history = sessions.slice(0, sessionIdx).map((s) => s.w);
    const best = computeSessionBest(exerciseName, sets, history, bodyweightKg);
    const outcome = gateSessionOutcome(best, gateBestKg);
    if (outcome) {
      // Same FUNC-90 boundary as the set-edit planner: no duplicate
      // baseline underneath a same-day manual record.
      const noPrior =
        outcomes.length === 0 && ownedBestByThen === 0 && runningBestKg === 0;
      const sameDayOwnedBest = owned
        .filter(
          (pr) => normalizeDateToLocalDay(pr.date) === normalizeDateToLocalDay(w.date),
        )
        .reduce((m, pr) => (Number.isFinite(pr.oneRepMax) ? Math.max(m, pr.oneRepMax) : m), 0);
      if (noPrior && sameDayOwnedBest >= outcome.oneRepMax) {
        baselineSuppressedByManual = true;
        continue;
      }
      outcomes.push({
        workoutId: w.id,
        date: w.date,
        outcome,
        isFirstExposure:
          outcomes.length === 0 &&
          !baselineSuppressedByManual &&
          !owned.some(
            (pr) => normalizeDateToLocalDay(pr.date) < normalizeDateToLocalDay(w.date),
          ),
      });
      runningBestKg = Math.max(runningBestKg, outcome.oneRepMax);
    }
  }
  return outcomes;
}

// ─── Read-time PR marks (§23) ───────────────────────────────────────────────
//
// `WorkoutSet.isPR` was never written by any code path, yet four
// surfaces read it (history badge, set-complete summary, Coach's Take
// x2) — each silently always-false or falling back to a private
// recount. PR-ness is now computed at READ time from the same replay
// that reconciles the stored records: a session has at most one mark
// per exercise, and a set IS a PR set when it is the performance the
// mark records.

export interface SessionPRMark {
  workoutId: string;
  exercise: string;
  exerciseKey: string;
  kind: '1rm' | 'reps';
  weightKg: number;
  reps: number;
  date: string;
}

export function computeSessionPRMarks(
  allWorkouts: WorkoutEntry[],
  prs: PersonalRecord[],
  bodyweightKg: number,
): SessionPRMark[] {
  const names = new Map<string, string>();
  for (const w of allWorkouts || []) {
    for (const e of w.exercises || []) {
      const key = (e.name || '').trim().toLowerCase();
      if (key && !names.has(key)) names.set(key, e.name);
    }
  }
  const marks: SessionPRMark[] = [];
  for (const [key, displayName] of names) {
    for (const r of replayExerciseOutcomes({
      exerciseName: displayName,
      prs,
      allWorkouts,
      bodyweightKg,
    })) {
      marks.push({
        workoutId: r.workoutId,
        exercise: displayName,
        exerciseKey: key,
        kind: r.outcome.kind,
        weightKg: r.outcome.weightKg,
        reps: r.outcome.reps,
        date: r.date,
      });
    }
  }
  return marks;
}

/** Whether a set's performance equals what a mark records. */
function setMatchesMark(mark: SessionPRMark, set: WorkoutSet): boolean {
  if (!set || set.isWarmup || !isSetCompleted(set)) return false;
  const rawWeight = parseFloat(String(set.weight)) || 0;
  const wKg = set.unit === 'lbs' ? lbsToKg(rawWeight) : rawWeight;
  const reps = parseInt(String(set.reps), 10) || 0;
  return Math.abs(mark.weightKg - wKg) <= 0.051 && mark.reps === reps;
}

/** Whether this exact set is the performance a session PR mark records. */
export function isPRSet(
  marks: SessionPRMark[],
  workoutId: string,
  exerciseName: string,
  set: WorkoutSet,
): boolean {
  if (!set || set.isWarmup || !isSetCompleted(set)) return false;
  const key = (exerciseName || '').trim().toLowerCase();
  return marks.some(
    (m) => m.workoutId === workoutId && m.exerciseKey === key && setMatchesMark(m, set),
  );
}

/**
 * T1 (bug program Phase 4): the sets a workout's marks actually FLAG.
 * A mark records ONE performance; when a session repeats it exactly
 * (two identical 60 kg × 10 sets), `isPRSet` matches every copy and
 * the history badged them all — a tie with yourself is not two PRs.
 * The flagged set for each mark is the FIRST set in the session (in
 * exercise-block order, then set order — the same aggregation the
 * replay uses) whose performance matches it. Surfaces that badge or
 * count PR sets read this, so they can never disagree with the mark
 * count.
 */
export function flaggedPRSets(
  marks: SessionPRMark[],
  workout: WorkoutEntry,
): Set<WorkoutSet> {
  const flagged = new Set<WorkoutSet>();
  if (!workout) return flagged;
  const mine = (marks || []).filter((m) => m.workoutId === workout.id);
  if (mine.length === 0) return flagged;
  const setsByKey = new Map<string, WorkoutSet[]>();
  for (const e of workout.exercises || []) {
    const key = (e.name || '').trim().toLowerCase();
    if (!key) continue;
    const arr = setsByKey.get(key) || [];
    arr.push(...(e.sets || []));
    setsByKey.set(key, arr);
  }
  for (const m of mine) {
    const hit = (setsByKey.get(m.exerciseKey) || []).find(
      (s) => !flagged.has(s) && setMatchesMark(m, s),
    );
    if (hit) flagged.add(hit);
  }
  return flagged;
}
