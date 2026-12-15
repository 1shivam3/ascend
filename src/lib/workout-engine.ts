import {
  WorkoutEntry,
  WorkoutExercise,
  WorkoutSet,
  SetExecutionStatus,
  PlannedWorkout,
  PlannedExercise,
  AthleteGoal,
  ATHLETE_GOAL_CONFIGS,
  Unit,
  WeeklySchedule,
  PersonalRecord,
  TrainingDecision,
  PolicyDecisionApplicationAudit,
  ActiveWorkoutDraft,
  getSetExecutionStatus,
  isSetCompleted,
  isActiveSetCompleted,
  UserMode,
} from './types';
import { getEquipmentType, isMainCompoundLift, calculateOneRepMax, suggestLoad, isBodyweightExercise, normalizeExerciseName } from './strength-standards';
import {
  EXERCISE_LIBRARY,
  findLibraryExercise,
  getExerciseMuscle,
  getLibrarySubstitutes,
  type JointArea,
  type MovementFamily,
} from './exercise-library';

export type { MovementFamily } from './exercise-library';
import { getTodayDayOfWeek, getWorkoutBodyParts } from './workout-schedule';
import { resolvePlannedDay, workoutHasCompletedSet } from './scheduled-days';
import { dayPlanRef } from './types';
import { calculateSetEffortDrift } from './lifter-twin';
import { canonicalizeExerciseName } from './workout-outcome-evidence';
import { kgToLbs, lbsToKg, convertWeight } from './units';

export {
  getSetExecutionStatus,
  isSetCompleted,
  isActiveSetCompleted,
};
export type { SetExecutionStatus } from './types';

/**
 * Sanity ceilings for logged training numbers (persona-sim round 5,
 * SIM-P1-06). Floors existed everywhere (Math.max(0, …)); ceilings
 * almost nowhere — so a typo like 9,999 kg minted a world-record PR
 * and poisoned %1RM, levels, and DOTS downstream. 500 kg matches the
 * manual-PR cap (MAX_PR_WEIGHT_KG); 100 reps covers any real set
 * (including high-rep bodyweight work) while stopping absurdity.
 */
export const MAX_WORKOUT_WEIGHT_KG = 500;
export const MAX_SET_REPS = 100;

export function clampWorkoutWeight(weight: number, unit: 'kg' | 'lbs' = 'kg'): number {
  if (!Number.isFinite(weight)) return 0;
  const kg = unit === 'lbs' ? lbsToKg(weight) : weight;
  // P3-C2 integration: a CAP must not round legit loads — 69.75 kg
  // logged became 69.8 and decision baselines went stale against
  // the plan. Below the ceiling the value passes through exact;
  // at/above it, the ceiling itself (1102.3 lbs = persist cap).
  if (kg > MAX_WORKOUT_WEIGHT_KG) return unit === 'lbs' ? 1102.3 : MAX_WORKOUT_WEIGHT_KG;
  return Math.max(0, weight);
}

export function clampWorkoutReps(reps: number): number {
  if (!Number.isFinite(reps)) return 0;
  return Math.min(Math.max(0, Math.floor(reps)), MAX_SET_REPS);
}

/** FUNC-62: RPE is a 0–10 scale; non-finite means unrecorded. */
export function clampWorkoutRpe(rpe: number | undefined): number | undefined {
  if (typeof rpe !== 'number' || !Number.isFinite(rpe)) return undefined;
  return Math.round(Math.min(10, Math.max(0, rpe)) * 10) / 10;
}

const finiteOrUndefined = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
/**
 * Normalizes a set at save time: floors, ceilings, and status derivation.
 *
 * Rules:
 * - If set is active-completed and reps > 0: status is 'completed'.
 * - Else if status was 'skipped': status is 'skipped'.
 * - Else: status is 'not_attempted'.
 * - §17 (Phase 3.4): `status` is the ONLY stored encoding — the
 *   legacy `completed` boolean is stripped here so new history is
 *   born canonical (normalizePersistedWorkoutSet's shape).
 * - Preserves all prescription fields (prescribedWeight, prescribedReps, prescribedRpe, prescribedUnit).
 */
export function finalizeWorkoutSet(set: WorkoutSet): WorkoutSet {
  // FUNC-62: Infinity/NaN weight is UNRECORDED, not 0 — clamping it
  // to 0 fabricated a performed 0-load set.
  let w: number | undefined = finiteOrUndefined(set.weight);
  if (w === undefined && typeof set.weight === 'string' && (set.weight as string).trim() !== '') {
    w = finiteOrUndefined(parseFloat(set.weight as string));
  }
  if (w !== undefined) {
    w = clampWorkoutWeight(w, set.unit === 'lbs' ? 'lbs' : 'kg');
  }
  const r = clampWorkoutReps(
    typeof set.reps === 'number' ? set.reps : parseInt(String(set.reps), 10) || 0
  );
  const isCompleted = isActiveSetCompleted(set) && r > 0;

  let finalStatus: SetExecutionStatus;
  if (isCompleted) {
    finalStatus = 'completed';
  } else if (set.status === 'skipped') {
    finalStatus = 'skipped';
  } else {
    finalStatus = 'not_attempted';
  }

  const { completed: _legacyCompleted, weightCleared: _draftOnly, ...rest } = set;
  // FUNC-62: prescription + RPE fields clamp at the same boundary —
  // an Infinity/negative prescribed weight or RPE 99 must not persist
  // into adherence/evidence math.
  const prescribedUnit = set.prescribedUnit === 'lbs' || set.prescribedUnit === 'kg'
    ? set.prescribedUnit
    : undefined;
  const prescribedWeightRaw = finiteOrUndefined(set.prescribedWeight);
  return {
    ...rest,
    weight: w,
    reps: r,
    rpe: clampWorkoutRpe(set.rpe),
    unit: set.unit === 'lbs' ? 'lbs' : 'kg',
    prescribedWeight:
      prescribedWeightRaw === undefined
        ? undefined
        : clampWorkoutWeight(prescribedWeightRaw, prescribedUnit ?? (set.unit === 'lbs' ? 'lbs' : 'kg')),
    prescribedReps:
      finiteOrUndefined(set.prescribedReps) === undefined
        ? undefined
        : clampWorkoutReps(set.prescribedReps as number),
    prescribedRpe: clampWorkoutRpe(set.prescribedRpe),
    prescribedUnit,
    status: finalStatus,
  };
}

/**
 * Checks whether a set contains meaningful data that should be preserved in workout history.
 * Meaningful data includes:
 * - Completed sets
 * - Explicitly skipped sets
 * - Prescribed sets (even if unattempted, preserving the athlete's target)
 * - Sets with positive reps
 *
 * Blank/empty placeholder rows (no prescription, not skipped, not completed, 0 reps)
 * are discarded to prevent phantom sets.
 */
export function shouldPreserveWorkoutSet(set: WorkoutSet): boolean {
  const hasPrescription = set.prescribedWeight !== undefined || set.prescribedReps !== undefined;
  // §17: read completion through the one resolver, never the raw
  // legacy boolean (canonical sets do not carry it).
  return isSetCompleted(set) || set.status === 'skipped' || hasPrescription || (set.reps > 0);
}

export interface NextSessionTargetInput {
  weight?: number;
  reps: number;
  rpe?: number;
  unit?: Unit;
  /** FUNC-19: warm-up sets never drive the next-session target. */
  isWarmup?: boolean;
}

export interface NextSessionTarget {
  exerciseName: string;
  weight: number;
  reps: number;
  sets: number;
  unit: Unit;
  /** e.g. "Bench Press: 42.5kg × 8 next session" */
  summaryText: string;
  /** Why, including the RPE reasoning behind the directive. */
  rationale: string;
  directive: 'progress_load' | 'add_rep' | 'hold';
}

/**
 * THE single function that computes a next-session target for an exercise.
 * Both the Training Adaptation Summary and the Coach's Take read from this,
 * so the two surfaces can never contradict each other again.
 *
 * RPE-aware rules (conservative):
 * - avg RPE ≥ 9 → HOLD the load and consolidate (never add load after grinding).
 * - avg RPE ≤ 7 across all sets → PROGRESS the load (small overload step).
 * - otherwise (or no RPE logged) → ADD A REP at the same load (double progression).
 */
/** Did this workout record pain for this exercise (directly, or via a
 *  pain swap that renamed the entry — see painfulExerciseName)? */
export function exerciseHadPain(
  workout:
    | Pick<WorkoutEntry, 'exercises'>
    | {
        exercises?: {
          name: string;
          reportsPain?: boolean;
          painfulExerciseName?: string;
          athleteFlags?: { reportsPain?: boolean };
        }[];
      }
    | null
    | undefined,
  exerciseName: string
): boolean {
  if (!workout || !exerciseName) return false;
  const key = normalizeExerciseKey(exerciseName);
  return (workout.exercises || []).some((e) => {
    if (e.painfulExerciseName && normalizeExerciseKey(e.painfulExerciseName) === key) {
      return true;
    }
    // An entry whose pain is attributed elsewhere (pain-swap substitute)
    // does not flag its own name.
    const painIsOwn =
      !e.painfulExerciseName ||
      normalizeExerciseKey(e.painfulExerciseName) === normalizeExerciseKey(e.name);
    return (
      painIsOwn &&
      normalizeExerciseKey(e.name) === key &&
      (e.reportsPain === true || e.athleteFlags?.reportsPain === true)
    );
  });
}

const EXPLOSIVE_EXERCISE_PATTERN = /(clean|snatch|jerk|jump|plyo|sprint|throw|bound|hop)/i;

export function getNextSessionTarget(
  exerciseName: string,
  completedSets: NextSessionTargetInput[],
  userUnit: Unit = 'kg',
  opts?: { hadPain?: boolean }
): NextSessionTarget | null {
  // FUNC-19: warm-ups excluded; every weight normalized into userUnit
  // before any comparison (input sets may mix kg and lbs), and the
  // rep target comes from the SAME set as the top weight — the old
  // code combined max weight from one set with max reps from another
  // and labelled the raw number userUnit (100 lbs x5 + 60 kg x8
  // became "~102.5 kg x 8").
  let done = (completedSets || [])
    .filter((s) => s.reps > 0 && !s.isWarmup)
    .map((s) => ({
      ...s,
      weight:
        typeof s.weight === 'number' && Number.isFinite(s.weight)
          ? Math.round(convertWeight(s.weight, s.unit ?? userUnit, userUnit) * 10) / 10
          : s.weight,
      unit: userUnit,
    }));
  if (done.length === 0) return null;

  // P0-1 (UI/UX audit 2026-11-06): a loaded exercise whose sets were
  // logged with no weight (unset or 0) must never produce a target —
  // the old code fell into the bodyweight branch below and prescribed
  // "0kg × N+1 next session". Weightless sets are excluded; if none
  // remain, there is no target. Two deliberate carve-outs keep their
  // existing behavior: true bodyweight exercises (rep progression IS
  // their progression) and explosive movements (their directive is a
  // quality hold that never names a load).
  if (!isBodyweightExercise(exerciseName) && !EXPLOSIVE_EXERCISE_PATTERN.test(exerciseName)) {
    done = done.filter(
      (s) => typeof s.weight === 'number' && !isNaN(s.weight) && s.weight > 0
    );
    if (done.length === 0) return null;
  }

  const step = userUnit === 'lbs' ? 5 : 2.5;
  const maxW = Math.max(...done.map((s) => (typeof s.weight === 'number' && !isNaN(s.weight) ? s.weight : 0)));
  // FUNC-19: reps paired with the top-weight set; bodyweight work
  // (maxW 0) progresses on best reps instead.
  const topSet = done.reduce(
    (prev, curr) =>
      (typeof curr.weight === 'number' && !isNaN(curr.weight) ? curr.weight : 0) >
      (typeof prev.weight === 'number' && !isNaN(prev.weight) ? prev.weight : 0)
        ? curr
        : prev,
    done[0]
  );
  const topReps = maxW > 0 ? topSet.reps : Math.max(...done.map((s) => s.reps));
  const rpes = done.map((s) => s.rpe).filter((r): r is number => typeof r === 'number' && !isNaN(r));
  const avgRpe = rpes.length > 0 ? rpes.reduce((a, b) => a + b, 0) / rpes.length : undefined;
  const rpeStr = avgRpe !== undefined ? `avg RPE ${Math.round(avgRpe * 10) / 10}` : null;

  const base = {
    exerciseName,
    sets: done.length,
    unit: userUnit,
  };

  // Pain trumps every progression rule: a session that ended in a pain
  // swap must never produce "+2.5 kg next time" for that movement.
  if (opts?.hadPain) {
    return {
      ...base,
      weight: maxW,
      reps: topReps,
      directive: 'hold',
      summaryText: `${exerciseName}: hold ${maxW}${userUnit} × ${topReps} next session`,
      rationale:
        'You flagged pain on this movement last time — progression is paused. Repeat the same load only if it feels completely clean, or swap the movement.',
    };
  }

  // Explosive work (cleans, jumps, throws) progresses by speed and
  // technique. "+2.5 kg" or "grind out +1 rep" is the wrong directive.
  if (EXPLOSIVE_EXERCISE_PATTERN.test(exerciseName)) {
    return {
      ...base,
      weight: maxW,
      reps: topReps,
      directive: 'hold',
      summaryText: `${exerciseName}: repeat ${maxW > 0 ? `${maxW}${userUnit} × ` : ''}${topReps} reps — quality over load`,
      rationale:
        'Explosive movements improve with crisp, fast reps at the same load — not by piling on weight or grinding extra reps.',
    };
  }

  // Bodyweight work has no load to step: rep progression only, and never
  // after a grinding session.
  if (maxW <= 0) {
    if (avgRpe !== undefined && avgRpe >= 9) {
      return {
        ...base,
        weight: 0,
        reps: topReps,
        directive: 'hold',
        summaryText: `${exerciseName}: hold BW × ${topReps} next session`,
        rationale: `${rpeStr} — hard session. Hold and consolidate before adding reps.`,
      };
    }
    return {
      ...base,
      weight: 0,
      reps: topReps + 1,
      directive: 'add_rep',
      summaryText: `${exerciseName}: BW × ${topReps + 1} next session`,
      rationale: rpeStr
        ? `${rpeStr} — solid work. Add a rep before adding load.`
        : 'Solid work. Add a rep — bodyweight progress is rep progress.',
    };
  }

  if (avgRpe !== undefined && avgRpe >= 9) {
    return {
      ...base,
      weight: maxW,
      reps: topReps,
      directive: 'hold',
      summaryText: `${exerciseName}: hold ${maxW}${userUnit} × ${topReps} next session`,
      rationale: `${rpeStr} — hard session. Hold the load and consolidate before progressing.`,
    };
  }

  if (avgRpe !== undefined && avgRpe <= 7) {
    const nextW = Math.round((maxW + step) * 10) / 10;
    return {
      ...base,
      weight: nextW,
      reps: topReps,
      directive: 'progress_load',
      summaryText: `${exerciseName}: ${nextW}${userUnit} × ${topReps} next session`,
      rationale: `${rpeStr} — moved with reserve. Small overload step (+${step}${userUnit}).`,
    };
  }

  return {
    ...base,
    weight: maxW,
    reps: topReps + 1,
    directive: 'add_rep',
    summaryText: `${exerciseName}: ${maxW}${userUnit} × ${topReps + 1} next session`,
    rationale: rpeStr
      ? `${rpeStr} — solid work. Add a rep before adding load.`
      : 'Solid work. Add a rep before adding load.',
  };
}

/**
 * P0-1 (UI/UX audit 2026-11-06): does completing this set need the
 * "Log without weight?" confirm? Only loaded (non-bodyweight)
 * exercises with an unset or 0 weight qualify — bodyweight work is
 * exempt by design, and a weighted set never prompts.
 */
export function setNeedsWeightPrompt(exerciseName: string, set: WorkoutSet): boolean {
  if (isBodyweightExercise(exerciseName)) return false;
  return !(typeof set.weight === 'number' && !isNaN(set.weight) && set.weight > 0);
}

/**
 * P0-1: initial-value priority (b) — an unset set inherits weight AND
 * reps from the matching set of the last session (same index; the
 * last recorded set repeats when the last session had fewer sets).
 * Sets that already carry a value (plan target, coach decision, user
 * entry) are never overwritten. Returns the input array unchanged
 * when there is nothing to prefill.
 */
export function prefillUnsetSetsFromHistory(
  sets: WorkoutSet[],
  lastSets: WorkoutSet[] | null | undefined
): WorkoutSet[] {
  if (!lastSets || lastSets.length === 0) return sets;
  let changed = false;
  const next = sets.map((s, i) => {
    // FUNC-49: never resurrect a deliberately cleared weight, and
    // never rewrite logged/skipped history.
    if (s.weight !== undefined || s.weightCleared || isActiveSetCompleted(s) || s.status === 'skipped') return s;
    const src = lastSets[Math.min(i, lastSets.length - 1)];
    if (!src || typeof src.weight !== 'number' || isNaN(src.weight)) return s;
    changed = true;
    // FUNC-19: convert into the target set's unit (history may be in
    // the other unit — 100 lbs must not prefill as 100 kg). Reps
    // still inherit from the SAME history set (P0-1).
    const targetUnit = s.unit ?? src.unit ?? 'kg';
    return {
      ...s,
      weight: Math.round(convertWeight(src.weight, src.unit ?? targetUnit, targetUnit) * 10) / 10,
      reps: src.reps,
    };
  });
  return changed ? next : sets;
}

/**
 * FUNC-50: the working weight for warm-up generation — the MAX
 * non-warmup load, converted into `targetUnit` (a ramp built off the
 * first/lightest set, or a raw lbs number read as kg, under-ramped).
 * Null when no set carries a real load.
 */
export function getWorkingSetWeight(sets: WorkoutSet[], targetUnit: Unit = 'kg'): number | null {
  let best: number | null = null;
  for (const s of sets || []) {
    if (s.isWarmup) continue;
    if (typeof s.weight === 'number' && Number.isFinite(s.weight) && s.weight > 0) {
      const converted = Math.round(convertWeight(s.weight, s.unit ?? targetUnit, targetUnit) * 10) / 10;
      if (best === null || converted > best) best = converted;
    }
  }
  return best;
}

/**
 * Keeps only sets the athlete actually performed (completed) or explicitly
 * skipped, dropping unattempted planned sets. Every workout save path must
 * use this so History records what was done — never the full plan.
 * Skipped sets are preserved with their status so the record stays honest
 * about what was attempted.
 */
export function getExecutedExercises(exercises: WorkoutExercise[]): WorkoutExercise[] {
  return (exercises || [])
    .map((ex) => ({
      ...ex,
      sets: (ex.sets || []).filter((s) => isSetCompleted(s) || s.status === 'skipped'),
    }))
    .filter((ex) => ex.sets.length > 0);
}

/**
 * Pure finalization engine for an entire workout session.
 * Used by ActiveWorkoutScreen, WorkoutPage, and automated verification.
 *
 * Takes raw exercise entries, sanitizes exercise names, finalizes sets to their execution
 * status ('completed', 'skipped', 'not_attempted'), preserves prescriptions, and filters
 * out empty placeholder sets and empty exercise blocks.
 *
 * Returns:
 * - `validExercises`: array of finalized exercises with preserved sets.
 * - `hasCompletedSets`: boolean indicating whether at least one set was completed.
 * - `hasMeaningfulData`: boolean indicating whether validExercises contains any preserved sets.
 */
export function finalizeWorkoutExercises(exercises: WorkoutExercise[]): {
  validExercises: WorkoutExercise[];
  hasCompletedSets: boolean;
  hasMeaningfulData: boolean;
} {
  const validExercises = (exercises || [])
    .map((e, idx) => {
      const cleanName = e.name && e.name.trim().length > 0 ? e.name.trim() : `Exercise ${idx + 1}`;
      const finalizedSets = (e.sets || [])
        .map(finalizeWorkoutSet)
        .filter(shouldPreserveWorkoutSet);

      return {
        ...e,
        name: cleanName,
        sets: finalizedSets,
        notes: e.notes,
      };
    })
    .filter((e) => e.name.length > 0 && e.sets.length > 0);

  const hasCompletedSets = validExercises.some((e) => e.sets.some(isSetCompleted));
  // FUNC-62: prescribed-but-unattempted sets are preserved for the
  // adherence denominator, but they alone are NOT a workout — saving
  // requires at least one completed or explicitly skipped set.
  const hasMeaningfulData = validExercises.some((e) =>
    e.sets.some((s) => isSetCompleted(s) || s.status === 'skipped')
  );

  return {
    validExercises,
    hasCompletedSets,
    hasMeaningfulData,
  };
}

export interface CreateWorkoutExercisesFromPlanOptions {
  userUnit?: Unit;
  userPrs?: PersonalRecord[];
  applications?: PolicyDecisionApplicationAudit[];
  /**
   * %1RM suggestions (lib/percent-1rm), keyed by plan exercise index:
   * per-set loads in that exercise's target unit. Applied ONLY where
   * the plan exercise has no explicit targetWeight — an explicit plan
   * weight always wins. Callers pass this only for plans that opted
   * into intensityMode 'percent', so the default path is untouched.
   */
  percentWeightsByIndex?: Record<number, number[]>;
}

export interface CreateWorkoutDraftFromPlanOptions extends CreateWorkoutExercisesFromPlanOptions {
  date?: string;
  sessionStartTime?: number;
}

/**
 * Canonical plan-to-workout mapper:
 * Accurately translates a PlannedWorkout template into live workout exercises.
 *
 * Rules:
 * - Preserves targetWeight, targetReps, targetSets, targetRpe, and targetUnit from the template.
 * - Handles bodyweight exercises (targetWeight === 0) cleanly without coercing to heavy barbell loads.
 * - Unconfigured non-bodyweight targets remain strictly unconfigured (prescribedWeight: undefined);
 *   never fabricates an assumed prescription or PR-derived fallback load.
 * - Attaches appliedDecisionId to exercises and sets ONLY when an authentic, unambiguous
 *   PolicyDecisionApplication audit exists for this specific plan and target exercise.
 * - If identity is ambiguous (e.g. duplicate exercise instances without stable IDs), fails closed.
 */
export function createWorkoutExercisesFromPlan(
  plan: PlannedWorkout,
  options?: CreateWorkoutExercisesFromPlanOptions
): WorkoutExercise[] {
  const userUnit = options?.userUnit || 'kg';
  const applications = options?.applications || [];

  return (plan.exercises || []).map((pe, idx) => {
    const isBW = isBodyweightExercise(pe.name);
    // P0-1 (UI/UX audit 2026-11-06): a stored targetWeight of 0 on a
    // LOADED exercise is not a configuration — it is the old suggested-
    // workout placeholder that made every set start at "0 kg". Only a
    // positive weight (or any weight on a bodyweight exercise, where 0
    // means "no added load") counts as configured.
    // FUNC-62: plan targets sanitize at this boundary — NaN/Infinity/
    // negative targets are unconfigured, never passed through.
    const targetUnit: Unit = pe.targetUnit === 'lbs' || pe.targetUnit === 'kg' ? pe.targetUnit : userUnit;
    const rawTargetWeight = finiteOrUndefined(pe.targetWeight);
    const hasConfiguredWeight =
      rawTargetWeight !== undefined && (isBW ? rawTargetWeight >= 0 : rawTargetWeight > 0);
    const sanitizedTargetWeight = hasConfiguredWeight
      ? clampWorkoutWeight(rawTargetWeight as number, targetUnit)
      : undefined;
    const prescribedRpe = clampWorkoutRpe(pe.targetRpe);
    const hasConfiguredRpe = prescribedRpe !== undefined;

    const assignedWeight: number | undefined = hasConfiguredWeight
      ? sanitizedTargetWeight
      : (isBW ? 0 : undefined);

    const prescribedWeight: number | undefined = hasConfiguredWeight
      ? sanitizedTargetWeight
      : (isBW ? 0 : undefined);

    const prescribedReps: number | undefined =
      finiteOrUndefined(pe.targetReps) === undefined
        ? undefined
        : Math.max(1, clampWorkoutReps(pe.targetReps as number));

    const prescribedUnit: Unit | undefined =
      (hasConfiguredWeight || isBW) ? targetUnit : undefined;

    // Lineage verification:
    // Match against authentic application audits for this specific plan and target exercise.
    const candidateAudits = applications.filter(
      (a) =>
        a.targetPlanId === plan.id &&
        a.status === 'applied' &&
        canonicalizeExerciseName(a.targetExerciseName) === canonicalizeExerciseName(pe.name)
    );

    const sameNameExercisesInPlan = (plan.exercises || []).filter(
      (e) => canonicalizeExerciseName(e.name) === canonicalizeExerciseName(pe.name)
    );
    const isNameDuplicateInPlan = sameNameExercisesInPlan.length > 1;

    let matchingAudit: PolicyDecisionApplicationAudit | undefined = undefined;

    for (const a of candidateAudits) {
      if (a.targetExerciseId) {
        // Audit specifically targeted a stable exercise ID
        if (pe.id && pe.id === a.targetExerciseId) {
          matchingAudit = a;
          break;
        }
        // If pe.id does not match or is missing, this audit was for a different exercise instance
      } else {
        // Fallback: audit has no targetExerciseId (index-based)
        if (a.targetExerciseIndex !== undefined) {
          if (a.targetExerciseIndex === idx) {
            matchingAudit = a;
            break;
          }
        } else {
          // Both targetExerciseId and targetExerciseIndex are missing from audit:
          // If the plan has duplicate exercises with this name, identity is ambiguous -> fail closed!
          if (!isNameDuplicateInPlan) {
            matchingAudit = a;
            break;
          }
        }
      }
    }

    // Only attach appliedDecisionId if:
    // 1. A valid matching audit was unambiguously resolved
    // 2. The exercise actually has a configured prescription (configured weight or bodyweight)
    const appliedDecisionId = (matchingAudit && (hasConfiguredWeight || isBW))
      ? matchingAudit.decisionId
      : undefined;

    // %1RM suggestion for this exercise (opt-in plans only; explicit
    // plan weight always wins because hasConfiguredWeight skips it).
    const percentWeights =
      !hasConfiguredWeight && !isBW ? options?.percentWeightsByIndex?.[idx] : undefined;

    return {
      name: pe.name,
      planExerciseId: pe.id,
      appliedDecisionId,
      sets: Array.from(
        { length: Math.min(20, Math.max(1, Math.floor(finiteOrUndefined(pe.targetSets) ?? 1))) },
        (_, setIdx) => {
        const suggestedRaw = finiteOrUndefined(percentWeights?.[setIdx]);
        const suggested = suggestedRaw === undefined ? undefined : clampWorkoutWeight(suggestedRaw, targetUnit);
        return {
          weight: suggested !== undefined ? suggested : assignedWeight,
          reps: prescribedReps ?? 8,
          unit: targetUnit,
          // QA4-022: no configured targetRpe means UNRATED — never invent
          // an RPE 8 the athlete never reported (prescribedRpe below
          // already follows this rule).
          rpe: hasConfiguredRpe ? prescribedRpe : undefined,
          completed: false,
          status: 'pending' as const,
          prescribedWeight: suggested !== undefined ? suggested : prescribedWeight,
          prescribedReps,
          prescribedRpe,
          prescribedUnit: suggested !== undefined ? targetUnit : prescribedUnit,
          appliedDecisionId,
        };
      }),
    };
  });
}

/**
 * Creates an ActiveWorkoutDraft from a PlannedWorkout template.
 */
export function createWorkoutDraftFromPlan(
  plan: PlannedWorkout,
  options?: CreateWorkoutDraftFromPlanOptions
): ActiveWorkoutDraft {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const todayStr = `${year}-${month}-${day}`;

  const exercises = createWorkoutExercisesFromPlan(plan, options);

  return {
    date: options?.date || todayStr,
    name: plan.name,
    planId: plan.id,
    exercises,
    startedFromPlan: plan.name,
    startedFromPlanId: plan.id,
    sessionStartTime: options?.sessionStartTime || Date.now(),
    savedAt: new Date().toISOString(),
    // Explicit Start intent (FUNC-13): Train auto-opens this draft.
    autoStart: true,
  };
}

/**
 * Finds the most recent performance of a given exercise across past workouts.
 */
export function getLastExercisePerformance(
  exerciseName: string,
  workouts: WorkoutEntry[],
  userUnit: Unit = 'kg'
): {
  date: string;
  sets: WorkoutSet[];
  summary: string;
  bestWeight: number;
  bestReps: number;
  bestE1RM: number;
} | null {
  if (!exerciseName || !workouts || workouts.length === 0) return null;

  const targetLower = exerciseName.trim().toLowerCase();

  // Search through workouts sorted newest first by date
  const sortedWorkouts = [...workouts].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  for (const w of sortedWorkouts) {
    // FUNC-52: exact-name history only — a variant lift's numbers are
    // not this lift's evidence; warm-ups are not working sets.
    const match = w.exercises.find(
      (e) => e.name.trim().toLowerCase().replace(/\s+/g, ' ') === targetLower.replace(/\s+/g, ' ')
    );
    if (match && match.sets.length > 0) {
      const validSets = match.sets
        .filter((s) => s.reps > 0 && isSetCompleted(s) && !s.isWarmup)
        .map((s) => {
          let normalizedWeight = s.weight;
          if (typeof s.weight === 'number' && !isNaN(s.weight) && s.unit && s.unit !== userUnit) {
            if (userUnit === 'lbs' && s.unit === 'kg') {
              normalizedWeight = Math.round(kgToLbs(s.weight) * 10) / 10;
            } else if (userUnit === 'kg' && s.unit === 'lbs') {
              normalizedWeight = Math.round(lbsToKg(s.weight) * 10) / 10;
            }
          }
          return {
            ...s,
            weight: normalizedWeight,
            unit: userUnit,
          };
        });

      if (validSets.length === 0) continue;

      const isBW = isBodyweightExercise(exerciseName);
      const summary = validSets.map((s) => {
        if (typeof s.weight === 'number' && Number.isFinite(s.weight)) {
          if (isBW && s.weight === 0) {
            return `BW × ${s.reps}`;
          } else if (isBW && s.weight > 0) {
            return `+${s.weight}${userUnit} × ${s.reps}`;
          }
          return `${s.weight}${userUnit} × ${s.reps}`;
        }
        if (isBW) {
          return `BW × ${s.reps}`;
        }
        return `— × ${s.reps}`;
      }).join(', ');

      let bestWeight = 0;
      let bestReps = 0;
      let bestE1RM = 0;

      for (const s of validSets) {
        if (typeof s.weight === 'number' && Number.isFinite(s.weight)) {
          const wVal = s.weight;
          const e1rm = calculateOneRepMax(wVal, s.reps);
          if (e1rm > bestE1RM || (e1rm === bestE1RM && s.reps > bestReps)) {
            bestE1RM = e1rm;
            bestWeight = wVal;
            bestReps = s.reps;
          }
        } else {
          if (s.reps > bestReps) {
            bestReps = s.reps;
          }
        }
      }

      return {
        date: w.date,
        sets: validSets,
        summary,
        bestWeight,
        bestReps,
        bestE1RM: Math.round(bestE1RM * 10) / 10,
      };
    }
  }

  return null;
}

export interface ExercisePrescription {
  exerciseName: string;
  targetWeight: number;
  targetReps: number;
  targetRpe: number;
  targetSets: number;
  repRange: { min: number; max: number };
  progressionModel: 'double_progression' | 'rpe_autoregulated' | 'conditioning_interval' | 'linear_step';
  whyThisWeight: string;
  nextSessionRule: string;
  lastPerformance?: {
    date: string;
    weight: number;
    reps: number;
    rpe?: number;
    summary: string;
  } | null;
}

/**
 * Deterministic Prescription Engine ("Why this weight?").
 * Single source of truth for target load, rep ranges, progression model,
 * and auditable training rationale across Home, Train, and Active Workout.
 */
export function getExercisePrescription(
  exerciseName: string,
  workouts: WorkoutEntry[],
  prs: PersonalRecord[] = [],
  userUnit: Unit = 'kg',
  goal: AthleteGoal = 'build_muscle',
  trainingDecisions?: Record<string, TrainingDecision>
): ExercisePrescription {
  const goalConfig = ATHLETE_GOAL_CONFIGS[goal] || ATHLETE_GOAL_CONFIGS.build_muscle;
  const isStrength = goal === 'get_stronger';
  const isStamina = goal === 'stamina';
  const isHypertrophy = goal === 'build_muscle';
  const isFatLoss = goal === 'lose_fat';

  const defaultSets = isStrength ? 4 : isHypertrophy ? 4 : 3;
  const repRange = isStrength
    ? { min: 3, max: 6 }
    : isStamina
    ? { min: 12, max: 15 }
    : isFatLoss
    ? { min: 6, max: 10 }
    : { min: 8, max: 12 };

  const targetRpe = isStrength ? 8.5 : isHypertrophy ? 8.0 : isFatLoss ? 7.5 : 7.5;
  const defaultTargetReps = Math.round((repRange.min + repRange.max) / 2);

  const cleanName = exerciseName.trim();
  const lowerName = cleanName.toLowerCase();

  // Check if conditioning
  const isConditioning =
    lowerName.includes('cycle') ||
    lowerName.includes('bike') ||
    lowerName.includes('treadmill') ||
    lowerName.includes('rowing') ||
    lowerName.includes('jump rope') ||
    lowerName.includes('stair') ||
    lowerName.includes('conditioning');

  if (isConditioning) {
    return {
      exerciseName: cleanName,
      targetWeight: 0,
      targetReps: defaultTargetReps,
      targetRpe: 7.0,
      targetSets: 1,
      repRange: { min: 10, max: 30 },
      progressionModel: 'conditioning_interval',
      whyThisWeight: 'Conditioning work capacity prescription for cardiovascular base and stamina.',
      nextSessionRule: 'Progress duration by +2 minutes or increase work intervals as conditioning improves.',
    };
  }

  // 1. Check for committed (accepted or overridden) Decision Ledger entries
  const cleanTarget = cleanName.toLowerCase();
  const decisionKey = Object.keys(trainingDecisions || {}).find(
    (k) => k.trim().toLowerCase() === cleanTarget
  );
  const committedDecision = decisionKey ? trainingDecisions![decisionKey] : undefined;

  const past = getLastExercisePerformance(cleanName, workouts, userUnit);

  if (committedDecision && (committedDecision.status === 'accepted' || committedDecision.status === 'overridden')) {
    const isOverride = committedDecision.status === 'overridden';
    // FUNC-17: decision weights are expressed in decision.unit;
    // convert into the current display unit. Legacy unitless
    // decisions are assumed already in userUnit (old behavior).
    const decisionUnit = committedDecision.unit ?? userUnit;
    const prescribedRaw = isOverride && committedDecision.userOverrideWeight !== undefined
      ? committedDecision.userOverrideWeight
      : committedDecision.nextPrescription.weight;
    const prescribedW = Math.round(convertWeight(prescribedRaw, decisionUnit, userUnit) * 10) / 10;
    const prescribedReps = committedDecision.nextPrescription.reps;
    const prescribedSets = committedDecision.nextPrescription.sets;
    const prescribedRpe = committedDecision.nextPrescription.targetRpe;

    return {
      exerciseName: cleanName,
      targetWeight: prescribedW,
      targetReps: prescribedReps,
      targetRpe: prescribedRpe,
      targetSets: prescribedSets,
      repRange: { min: Math.max(1, prescribedReps - 2), max: prescribedReps + 2 },
      progressionModel: committedDecision.programIntent === 'strength' ? 'rpe_autoregulated' : 'double_progression',
      whyThisWeight: isOverride
        ? `Athlete override active: personalized to ${prescribedW}${userUnit} × ${prescribedReps} reps.`
        : `Accepted Lifter Twin adaptation: ${committedDecision.headline}. ${committedDecision.explanation}`,
      nextSessionRule: committedDecision.reasonType === 'exceeded_rpe'
        ? `Consolidate at ${prescribedW}${userUnit} until RPE stabilizes at ≤ 8.0.`
        : committedDecision.reasonType === 'missed_reps'
        ? `Hold ${prescribedW}${userUnit} and aim for full rep consistency across all sets.`
        : `Advance load next session if all sets land with reserve.`,
      lastPerformance: past ? {
        date: past.date,
        weight: past.bestWeight,
        reps: past.bestReps,
        rpe: past.sets[0]?.rpe,
        summary: past.summary,
      } : null,
    };
  }

  // 2. Closed-Loop Lifter Twin Adaptation from Past Workout Performance
  const matchedPr = prs.find((p) => p.exercise.trim().toLowerCase() === lowerName);

  if (past && past.sets.length > 0) {
    const lastWeight = past.bestWeight;
    const lastReps = past.bestReps;
    const effort = calculateSetEffortDrift(past.sets);
    const step = userUnit === 'lbs' ? 5 : 2.5;

    // A. Severe Effort Spike or Elevated RPE (Fatigue accumulation)
    if (effort.hasEffortSpike || effort.averageRpe >= 9.2) {
      const reduction = Math.max(step, Math.round((lastWeight * 0.035) / step) * step);
      const minBar = userUnit === 'lbs' ? 45 : 20;
      const safeW = Math.max(minBar, lastWeight - reduction);
      return {
        exerciseName: cleanName,
        targetWeight: safeW,
        targetReps: repRange.min,
        targetRpe: 8.0,
        targetSets: Math.min(3, defaultSets),
        repRange,
        progressionModel: isStrength ? 'rpe_autoregulated' : 'double_progression',
        whyThisWeight: `Previous effort spiked to RPE ${effort.averageRpe} (within-session drift +${effort.rpeDriftPerSet} RPE/set). Adjusted -${reduction}${userUnit} to restore velocity at target RPE 8.0.`,
        nextSessionRule: `Consolidate at ${safeW}${userUnit}. When effort stabilizes at ≤ RPE 8, return to progressive overload.`,
        lastPerformance: {
          date: past.date,
          weight: lastWeight,
          reps: lastReps,
          rpe: effort.hasRpeData ? effort.averageRpe : undefined,
          summary: past.summary,
        },
      };
    }

    // B. Rep drop-off across working sets (>= 2 reps drop) -> Volume Consolidation
    if (effort.repDrop >= 2) {
      return {
        exerciseName: cleanName,
        targetWeight: lastWeight,
        targetReps: lastReps,
        targetRpe: 8.0,
        targetSets: defaultSets,
        repRange,
        progressionModel: 'double_progression',
        whyThisWeight: `Rep drop-off of ${effort.repDrop} reps detected across working sets. Volume consolidation: hold load at ${lastWeight}${userUnit} to build stamina across all sets before adding weight.`,
        nextSessionRule: `Hit ${repRange.max} reps across all sets before advancing weight.`,
        lastPerformance: {
          date: past.date,
          weight: lastWeight,
          reps: lastReps,
          rpe: effort.hasRpeData ? effort.averageRpe : undefined,
          summary: past.summary,
        },
      };
    }

    // C. Hypertrophy: Double Progression Model
    if (isHypertrophy) {
      const allSetsHitTop = past.sets.every((s) => s.reps >= repRange.max);

      if (allSetsHitTop) {
        const nextW = lastWeight + step;
        return {
          exerciseName: cleanName,
          targetWeight: nextW,
          targetReps: repRange.min,
          targetRpe: 8.0,
          targetSets: defaultSets,
          repRange,
          progressionModel: 'double_progression',
          whyThisWeight: `Double progression: completed all sets at ${lastWeight}${userUnit} × ${repRange.max} reps with reserve. Overload step +${step}${userUnit} applied.`,
          nextSessionRule: `Build repetitions from ${repRange.min} back up to ${repRange.max} reps before adding further load.`,
          lastPerformance: {
            date: past.date,
            weight: lastWeight,
            reps: lastReps,
            rpe: effort.hasRpeData ? effort.averageRpe : undefined,
            summary: past.summary,
          },
        };
      } else {
        const nextReps = Math.min(repRange.max, lastReps + 1);
        return {
          exerciseName: cleanName,
          targetWeight: lastWeight,
          targetReps: nextReps,
          targetRpe: 8.0,
          targetSets: defaultSets,
          repRange,
          progressionModel: 'double_progression',
          whyThisWeight: `Double progression: hold load at ${lastWeight}${userUnit} and aim for +1 rep (${lastReps} → ${nextReps} reps).`,
          nextSessionRule: `When all sets reach ${repRange.max} reps, advance weight to ${lastWeight + step}${userUnit}.`,
          lastPerformance: {
            date: past.date,
            weight: lastWeight,
            reps: lastReps,
            rpe: effort.hasRpeData ? effort.averageRpe : undefined,
            summary: past.summary,
          },
        };
      }
    }

    // D. Strength: RPE Autoregulated
    if (isStrength) {
      if (effort.hasRpeData && effort.averageRpe <= 8.0 && lastReps >= repRange.min) {
        const nextW = lastWeight + step;
        return {
          exerciseName: cleanName,
          targetWeight: nextW,
          targetReps: repRange.min,
          targetRpe: 8.5,
          targetSets: defaultSets,
          repRange,
          progressionModel: 'rpe_autoregulated',
          whyThisWeight: `Previous session moved with fast bar speed (@${effort.averageRpe} ≤ target). Added +${step}${userUnit}.`,
          nextSessionRule: `If this session lands ≤ RPE 8, continue +${step}${userUnit} step next exposure.`,
          lastPerformance: {
            date: past.date,
            weight: lastWeight,
            reps: lastReps,
            rpe: effort.hasRpeData ? effort.averageRpe : undefined,
            summary: past.summary,
          },
        };
      } else {
        return {
          exerciseName: cleanName,
          targetWeight: lastWeight,
          targetReps: lastReps,
          targetRpe: 8.0,
          targetSets: defaultSets,
          repRange,
          progressionModel: 'rpe_autoregulated',
          whyThisWeight: `Hold ${lastWeight}${userUnit} at target RPE 8 to consolidate strength adaptation.`,
          nextSessionRule: `Target RPE 8. If bar moves effortlessly, advance next week.`,
          lastPerformance: {
            date: past.date,
            weight: lastWeight,
            reps: lastReps,
            rpe: effort.hasRpeData ? effort.averageRpe : undefined,
            summary: past.summary,
          },
        };
      }
    }

    // E. Default / Fat Loss / General Fitness / Stamina
    const allSetsClean = effort.hasRpeData && effort.averageRpe <= 8.0 && past.sets.every((s) => s.reps >= repRange.min);
    if (allSetsClean) {
      const nextW = lastWeight + step;
      return {
        exerciseName: cleanName,
        targetWeight: nextW,
        targetReps: defaultTargetReps,
        targetRpe: 7.5,
        targetSets: defaultSets,
        repRange,
        progressionModel: 'linear_step',
        whyThisWeight: `Clean execution across all sets (avg RPE ${effort.averageRpe} ≤ 8.0). Progressive overload step +${step}${userUnit} applied.`,
        nextSessionRule: `Keep form strict and maintain target rep range.`,
        lastPerformance: {
          date: past.date,
          weight: lastWeight,
          reps: lastReps,
          rpe: effort.hasRpeData ? effort.averageRpe : undefined,
          summary: past.summary,
        },
      };
    }

    return {
      exerciseName: cleanName,
      targetWeight: lastWeight,
      targetReps: defaultTargetReps,
      targetRpe: 7.5,
      targetSets: defaultSets,
      repRange,
      progressionModel: 'linear_step',
      whyThisWeight: `Preserving training stimulus at ${lastWeight}${userUnit} based on your last logged session.`,
      nextSessionRule: `Keep form strict and maintain target rep range.`,
      lastPerformance: {
        date: past.date,
        weight: lastWeight,
        reps: lastReps,
        rpe: effort.hasRpeData ? effort.averageRpe : undefined,
        summary: past.summary,
      },
    };
  }

  // No past workout: check PR / baseline calibration
  if (matchedPr && matchedPr.oneRepMax > 0) {
    const targetW = suggestLoad(matchedPr.oneRepMax, defaultTargetReps, Math.round(targetRpe), userUnit);
    const prW = userUnit === 'lbs' ? (matchedPr.weightLbs || Math.round(kgToLbs(matchedPr.weightKg))) : matchedPr.weightKg;
    const e1rmDisplay = userUnit === 'lbs' ? Math.round(kgToLbs(matchedPr.oneRepMax)) : matchedPr.oneRepMax;

    return {
      exerciseName: cleanName,
      targetWeight: targetW,
      targetReps: defaultTargetReps,
      targetRpe,
      targetSets: defaultSets,
      repRange,
      progressionModel: isHypertrophy ? 'double_progression' : isStrength ? 'rpe_autoregulated' : 'linear_step',
      whyThisWeight: `Calibrated from your ${prW}${userUnit} × ${matchedPr.reps} baseline (${e1rmDisplay}${userUnit} e1RM) at target RPE ${targetRpe}.`,
      nextSessionRule: `Log this first workout to establish your working velocity. If all sets land ≤ RPE 8, progress next session.`,
    };
  }

  // Fallback: estimate from standard baseline
  const isBW = lowerName.includes('pull-up') || lowerName.includes('chin-up') || lowerName.includes('push-up') || lowerName.includes('dip');
  const fallbackW = isBW ? 0 : userUnit === 'lbs' ? 95 : 40;

  return {
    exerciseName: cleanName,
    targetWeight: fallbackW,
    targetReps: defaultTargetReps,
    targetRpe: 7.5,
    targetSets: defaultSets,
    repRange,
    progressionModel: isHypertrophy ? 'double_progression' : 'linear_step',
    whyThisWeight: `Estimated introductory target for ${cleanName}. Adjust freely with stepper buttons.`,
    nextSessionRule: `Complete sets to calibrate your personal baseline response.`,
  };
}

/**
 * Smart progression recommendation & plateau detector based on recent performance history.
 */
export interface ProgressionTarget {
  targetWeight: number;
  targetReps: number;
  targetSetsCount: number;
  targetSummary: string;
  rationale: string;
  isPlateau: boolean;
  plateauSessionsCount?: number;
  plateauSuggestion?: string;
}

/**
 * Estimates how long a planned session actually takes: per set, ~45s of
 * work plus rest that depends on the movement (heavy compounds ~180s,
 * accessories ~90s, core/conditioning ~60s). Replaces the old
 * "exercises × 8 minutes" guess, which called a 4-exercise leg day
 * 32 minutes and a 9-exercise accessory day 72 — wrong in both
 * directions, and it drove the Home hero and plan-offer estimates.
 */
export function estimateSessionMinutes(
  plan: { exercises?: PlannedExercise[] } | null | undefined
): number {
  const exercises = plan?.exercises || [];
  if (exercises.length === 0) return 45;
  let seconds = 0;
  for (const ex of exercises) {
    const sets = Math.max(1, ex.targetSets || 3);
    const name = (ex.name || '').toLowerCase();
    const muscle = getExerciseMuscle(ex.name);
    let restSec: number;
    if (
      muscle === 'Core' ||
      muscle === 'Conditioning' ||
      /plank|carry|farmer|sled|battle rope/.test(name)
    ) {
      restSec = 60;
    } else if (
      /squat|deadlift|bench press|overhead press|barbell row|clean|snatch|hip thrust|leg press/.test(name)
    ) {
      restSec = 180;
    } else {
      restSec = 90;
    }
    seconds += sets * (45 + restSec);
  }
  // Between-exercise transitions.
  seconds += Math.max(0, exercises.length - 1) * 60;
  return Math.max(10, Math.min(180, Math.round(seconds / 60)));
}

export function getProgressionRecommendation(
  exerciseName: string,
  workouts: WorkoutEntry[],
  userUnit: 'kg' | 'lbs' = 'kg',
  goal: AthleteGoal = 'build_muscle'
): ProgressionTarget | null {
  if (!exerciseName || !workouts || workouts.length === 0) return null;

  const targetLower = exerciseName.trim().toLowerCase();
  const sessions: { date: string; sets: WorkoutSet[]; bestE1RM: number }[] = [];
  let firstSessionPain = false;

  const sortedWorkouts = [...workouts].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  for (const w of sortedWorkouts) {
    // FUNC-52: exact-name history; warm-ups excluded from evidence.
    const match = w.exercises.find(
      (e) => e.name.trim().toLowerCase().replace(/\s+/g, ' ') === targetLower.replace(/\s+/g, ' ')
    );
    if (match && match.sets.length > 0) {
      const validSets = match.sets
        .filter((s) => s.reps > 0 && isSetCompleted(s) && !s.isWarmup)
        .map((s) => {
          let normalizedWeight = s.weight;
          if (typeof s.weight === 'number' && !isNaN(s.weight) && s.unit && s.unit !== userUnit) {
            if (userUnit === 'lbs' && s.unit === 'kg') {
              normalizedWeight = Math.round(kgToLbs(s.weight) * 10) / 10;
            } else if (userUnit === 'kg' && s.unit === 'lbs') {
              normalizedWeight = Math.round(lbsToKg(s.weight) * 10) / 10;
            }
          }
          return {
            ...s,
            weight: normalizedWeight,
            unit: userUnit,
          };
        });
      if (validSets.length > 0) {
        if (sessions.length === 0) firstSessionPain = exerciseHadPain(w, exerciseName);
        const bestE1RM = Math.max(...validSets.map((s) => calculateOneRepMax(typeof s.weight === 'number' ? s.weight : 0, s.reps)));
        sessions.push({ date: w.date, sets: validSets, bestE1RM });
        if (sessions.length >= 5) break;
      }
    }
  }

  if (sessions.length === 0) return null;

  const lastSession = sessions[0];
  // Filter out explicit warmups and unperformed sets
  const explicitWorkSets = lastSession.sets.filter((s) => !s.isWarmup && s.reps > 0 && isSetCompleted(s));
  const candidateSets = explicitWorkSets.length > 0 ? explicitWorkSets : lastSession.sets.filter((s) => s.reps > 0);

  const isBW = isBodyweightExercise(exerciseName);
  const setsWithMeasuredLoad = candidateSets.filter((s) => typeof s.weight === 'number' && Number.isFinite(s.weight));

  // If this is a non-bodyweight movement and no working sets have a measured load, progression cannot be safely determined.
  if (!isBW && setsWithMeasuredLoad.length === 0) {
    return null;
  }

  // Isolate true working sets from unflagged preparatory warmups (e.g. empty bar 20kg before 100kg work sets)
  const loadSets = isBW ? candidateSets : setsWithMeasuredLoad;
  const maxLoad = Math.max(...loadSets.map((s) => typeof s.weight === 'number' ? s.weight : 0));
  const thresholdLoad = maxLoad > 30 ? maxLoad * 0.70 : maxLoad;
  const trueWorkSets = loadSets.filter((s) => (typeof s.weight === 'number' ? s.weight : 0) >= thresholdLoad);
  const lastSets = trueWorkSets.length > 0 ? trueWorkSets : loadSets;

  // Working load: peak working set load
  const rawLastWeight = lastSets.reduce((prev, curr) => {
    const prevW = typeof prev.weight === 'number' && Number.isFinite(prev.weight) ? prev.weight : (isBW ? 0 : -1);
    const currW = typeof curr.weight === 'number' && Number.isFinite(curr.weight) ? curr.weight : (isBW ? 0 : -1);
    return currW >= prevW ? curr : prev;
  }, lastSets[0])?.weight;

  const lastWeight = typeof rawLastWeight === 'number' && Number.isFinite(rawLastWeight)
    ? rawLastWeight
    : (isBW ? 0 : null);

  if (lastWeight === null) {
    return null;
  }
  const lastReps = Math.round(lastSets.reduce((sum, s) => sum + s.reps, 0) / lastSets.length) || 8;
  const lastSetsCount = lastSets.length;

  const isStrength = goal === 'get_stronger';
  const isStamina = goal === 'stamina';
  const isFatLoss = goal === 'lose_fat';
  const isMuscle = goal === 'build_muscle';
  const isFitness = goal === 'general_fitness';

  const minTargetReps = isStrength ? 4 : isStamina ? 12 : isFatLoss ? 6 : 8;
  const step = userUnit === 'lbs' ? 5 : 2.5;
  const minBar = userUnit === 'lbs' ? 45 : 20;

  // 0. Pain on the most recent session pauses progression outright —
  // this check must beat every deload/progress rule below.
  if (firstSessionPain) {
    return {
      targetWeight: lastWeight,
      targetReps: lastReps,
      targetSetsCount: lastSetsCount,
      targetSummary: `${lastWeight}${userUnit} × ${lastReps} reps (held — pain reported)`,
      rationale:
        'You reported pain on this movement in your last session. Progression is paused: repeat the same load only if it feels completely clean. If the pain returns, swap the movement — and persistent pain deserves a professional assessment.',
      isPlateau: false,
    };
  }

  // 1. Two consecutive misses in a row -> Suggest a 10% deload
  if (sessions.length >= 2) {
    const s0 = sessions[0];
    const s1 = sessions[1];
    const s0TotalReps = s0.sets.reduce((sum, s) => sum + s.reps, 0);
    const s1TotalReps = s1.sets.reduce((sum, s) => sum + s.reps, 0);

    // Miss criteria: high strain failure (RPE >= 10) or reps dropping below goal baseline
    const missThreshold = isStrength ? 3 : isStamina ? 10 : 5;
    const s0Missed = s0.sets.some((s) => (s.rpe && s.rpe >= 10 && s.reps < minTargetReps) || s.reps < missThreshold);
    const s1Missed = s1.sets.some((s) => (s.rpe && s.rpe >= 10 && s.reps < minTargetReps) || s.reps < missThreshold) || s0TotalReps < s1TotalReps;

    if (s0Missed && s1Missed) {
      const deloadWeight = Math.max(minBar, Math.round((lastWeight * 0.90) / step) * step);
      const deloadReps = isStrength ? 5 : isStamina ? 12 : Math.min(10, lastReps + 2);
      const dropAmount = Math.round(lastWeight - deloadWeight);

      let deloadRationale = `Two consecutive misses detected. 10% deload recommended (-${dropAmount}${userUnit}) to dissipate systemic fatigue and reset adaptation.`;
      if (isFatLoss) {
        deloadRationale = `Two consecutive sessions hit high strain. In a fat-loss phase, systemic recovery is reduced; a 10% deload (-${dropAmount}${userUnit}) prevents burnout, protects lean tissue, and restores clean bar speed.`;
      } else if (isStrength) {
        deloadRationale = `Two consecutive misses detected under heavy load. A planned 10% deload (-${dropAmount}${userUnit}) dissipates accumulated neural fatigue so you can rebuild towards heavier targets with crisp velocity.`;
      } else if (isStamina) {
        deloadRationale = `Two consecutive sessions missed the high-rep endurance threshold. Reducing load by 10% (-${dropAmount}${userUnit}) lets you hit the 12–15 rep bracket with full range of motion.`;
      } else if (isFitness) {
        deloadRationale = `Two consecutive sessions approached muscular failure. A 10% deload (-${dropAmount}${userUnit}) protects joint longevity and resets clean movement quality.`;
      }

      return {
        targetWeight: deloadWeight,
        targetReps: deloadReps,
        targetSetsCount: lastSetsCount,
        targetSummary: `${deloadWeight}${userUnit} × ${deloadReps} reps (-10% deload)`,
        rationale: deloadRationale,
        isPlateau: true,
        plateauSessionsCount: 2,
        plateauSuggestion: `Deload to ${deloadWeight}${userUnit} for 1 session to flush fatigue, then step back up with clean form.`,
      };
    }
  }

  // 2. Check 4+ session plateau stall
  if (sessions.length >= 4) {
    const e1rms = sessions.map((s) => s.bestE1RM);
    const maxE1RM = Math.max(...e1rms);
    const minE1RM = Math.min(...e1rms);
    const variation = maxE1RM > 0 ? (maxE1RM - minE1RM) / maxE1RM : 0;

    if (variation < 0.02) {
      const deloadWeight = Math.max(minBar, Math.round((lastWeight * 0.90) / step) * step);
      const targetPlateauReps = isStrength ? 5 : isStamina ? 15 : Math.min(12, lastReps + 2);

      let plateauRationale = `Plateau detected: your performance has stalled at ~${Math.round(lastSession.bestE1RM)}${userUnit} across ${sessions.length} sessions.`;
      if (isStrength) {
        plateauRationale = `Strength plateau detected: estimated 1RM has plateaued at ~${Math.round(lastSession.bestE1RM)}${userUnit} across ${sessions.length} sessions. Deload to ${deloadWeight}${userUnit} or introduce a close variation to break through.`;
      } else if (isMuscle) {
        plateauRationale = `Hypertrophy stimulus plateaued at ~${Math.round(lastSession.bestE1RM)}${userUnit}. A brief 10% reset to ${deloadWeight}${userUnit} targeting ${targetPlateauReps} reps stimulates fresh motor unit recruitment.`;
      } else if (isFatLoss) {
        plateauRationale = `Performance has held steady at ~${Math.round(lastSession.bestE1RM)}${userUnit} across ${sessions.length} sessions. Holding strength in a deficit is excellent; a light deload to ${deloadWeight}${userUnit} keeps movement sharp.`;
      }

      return {
        targetWeight: deloadWeight,
        targetReps: targetPlateauReps,
        targetSetsCount: lastSetsCount,
        targetSummary: `${deloadWeight}${userUnit} × ${targetPlateauReps} reps`,
        rationale: plateauRationale,
        isPlateau: true,
        plateauSessionsCount: sessions.length,
        plateauSuggestion: isStrength
          ? `Deload 10% to ${deloadWeight}${userUnit} for 1 week, or switch to a paused/deficit variation.`
          : `Deload 10% to ${deloadWeight}${userUnit} for higher reps, or switch variation for 2 weeks.`,
      };
    }
  }

  // 3. Smart Progression Rule:
  // If all reps were hit at RPE 8 or below (or hit target reps cleanly) -> Suggest +2.5 kg (or +5 lbs)
  // FUNC-52: missing RPE is unknown, not 8 — reserve is only proven
  // when every set recorded an RPE at or below 8.
  const allRpeAtOrBelow8 =
    lastSets.length > 0 && lastSets.every((s) => typeof s.rpe === 'number' && s.rpe <= 8);
  const allSetsCompletedTargetReps = lastSets.every(
    (s) => s.reps >= minTargetReps && typeof s.weight === 'number' && s.weight >= lastWeight
  );

  if (allRpeAtOrBelow8 || (allSetsCompletedTargetReps && lastSets.length >= 2)) {
    const increment = userUnit === 'lbs' ? 5 : 2.5;
    const nextWeight = lastWeight + increment;

    // Reps target tailored to goal
    let targetReps = Math.max(minTargetReps, lastReps - 1);
    if (isStrength) {
      targetReps = Math.max(4, Math.min(5, lastReps));
    } else if (isStamina) {
      targetReps = Math.max(12, Math.min(15, lastReps));
    } else if (isMuscle) {
      targetReps = Math.max(8, Math.min(10, lastReps));
    } else if (isFatLoss) {
      targetReps = Math.max(5, Math.min(6, lastReps));
    }

    let rationale = allRpeAtOrBelow8
      ? `All reps hit at RPE ≤ 8 (solid reserve left in the tank). Overload recommendation: +${increment}${userUnit}!`
      : `Target reps hit across all sets. Progressive overload recommendation: +${increment}${userUnit}!`;

    if (isStrength) {
      rationale = `All sets completed with reserve (RPE ≤ 8.0). Progressive overload of +${increment}${userUnit} recommended, targeting ${targetReps} reps for maximal neural strength adaptation.`;
    } else if (isMuscle) {
      rationale = `Hypertrophy volume completed cleanly with reserve. Adding +${increment}${userUnit} targeting ${targetReps} reps to progressively overload mechanical tension.`;
    } else if (isFatLoss) {
      rationale = `Clean reps completed with reserve. Adding +${increment}${userUnit} maintains heavy mechanical tension to signal muscle retention in a caloric deficit.`;
    } else if (isStamina) {
      rationale = `All ${lastReps} reps completed with good endurance reserve. Progressive overload of +${increment}${userUnit} prescribed to drive stamina and work capacity.`;
    } else if (isFitness) {
      rationale = `Consistent form and clean effort across all sets. Adding +${increment}${userUnit} builds functional strength while maintaining balanced joint health.`;
    }

    return {
      targetWeight: nextWeight,
      targetReps,
      targetSetsCount: lastSetsCount,
      targetSummary: `${nextWeight}${userUnit} × ${targetReps} reps (+${increment}${userUnit})`,
      rationale,
      isPlateau: false,
    };
  }

  // 4. Default: Aim to add +1 rep on current weight
  const repList = lastSets.map((s) => s.reps);
  const nextTargetReps = [...repList];
  const minRepIndex = nextTargetReps.lastIndexOf(Math.min(...nextTargetReps));
  nextTargetReps[minRepIndex] = (nextTargetReps[minRepIndex] || minTargetReps) + 1;

  const repChangeDesc = repList.length > 1
    ? `${repList.join(', ')} → ${nextTargetReps.join(', ')}`
    : `${repList[0]} → ${nextTargetReps[0]}`;

  let repRationale = `Target +1 rep compared to last session (${repChangeDesc} reps).`;
  if (isStrength) {
    repRationale = `Weight was challenging on final set. Hold load steady at ${lastWeight}${userUnit} and aim for +1 rep (${repChangeDesc} reps) to consolidate technical bar speed before increasing weight.`;
  } else if (isMuscle) {
    repRationale = `Solid effort at ${lastWeight}${userUnit}. Accumulate volume by adding +1 rep (${repChangeDesc} reps) to maximize muscle fiber stimulation before increasing the load.`;
  } else if (isFatLoss) {
    repRationale = `Maintain ${lastWeight}${userUnit} today and focus on hitting +1 clean rep (${repChangeDesc} reps). Controlled volume progression preserves contractile tissue without generating excess systemic fatigue.`;
  } else if (isStamina) {
    repRationale = `Hold ${lastWeight}${userUnit} and aim for +1 extra rep (${repChangeDesc} reps) to build local muscular endurance and lactate tolerance.`;
  } else if (isFitness) {
    repRationale = `Keep load at ${lastWeight}${userUnit} and target +1 rep (${repChangeDesc} reps) with smooth control and full range of motion.`;
  }

  return {
    targetWeight: lastWeight,
    targetReps: nextTargetReps[0] || lastReps,
    targetSetsCount: lastSetsCount,
    targetSummary: `${lastWeight}${userUnit} × ${nextTargetReps.join(', ')}`,
    rationale: repRationale,
    isPlateau: false,
  };
}

/**
 * Instant 1-tap exercise substitutes based on movement pattern and gym availability.
 */
export interface ExerciseSubstitute {
  name: string;
  equipment: string;
  reason: string;
  rationale?: string;
}

/**
 * Substitutes for an exercise, backed by the library's id-keyed data
 * (PR-A2: EXERCISE_SUBSTITUTIONS + pattern derivation in
 * exercise-library.ts). Every returned name is a REAL library exercise —
 * the old name-string table (27/41 targets dangling) and its placeholder
 * fallbacks ("Dumbbell alternative") are gone. An exercise the library
 * doesn't know gets NO substitutes here; callers fall back to their
 * movement-pattern / muscle paths instead of inventing names.
 */
export function getQuickSubstitutes(exerciseName: string): ExerciseSubstitute[] {
  if (!exerciseName) return [];
  const item = findLibraryExercise(exerciseName);
  if (!item) return [];
  return getLibrarySubstitutes(item).map(({ target, reason }) => ({
    name: target.name,
    equipment: target.equipment.toLowerCase(),
    reason,
  }));
}

/**
 * Equipment-aware plan adaptation.
 *
 * Generated templates assume a full gym. For users who train at home we swap
 * every exercise they cannot do for the closest movement they CAN do, using
 * the substitution table first and a movement-pattern fallback second.
 * Beginners additionally get pull-ups regressed to a lat/machine variant —
 * an unscaled bodyweight-max exercise (3×8 pull-ups) in a first-week plan is
 * a trust-destroying prescription for someone who cannot do one rep.
 */
export type EquipmentAccess = import('./types').AITrainingProfile['equipment'];

const ALLOWED_EQUIPMENT: Record<EquipmentAccess, Set<string>> = {
  full_gym: new Set(['barbell', 'dumbbell', 'cable', 'machine', 'bodyweight', 'smith machine', 'cardio']),
  home_dumbbells: new Set(['dumbbell', 'bodyweight', 'cardio']),
  bodyweight_only: new Set(['bodyweight', 'cardio']),
  barbell_only: new Set(['barbell', 'bodyweight', 'cardio']),
};

/** Fallbacks by movement pattern when the substitution table has no fit. */
const EQUIPMENT_FALLBACKS: { match: string[]; dumbbell: string; bodyweight: string }[] = [
  { match: ['front squat', 'hack squat', 'leg press', 'squat'], dumbbell: 'Goblet Squat', bodyweight: 'Bodyweight Squats' },
  { match: ['deadlift', 'romanian'], dumbbell: 'Dumbbell Romanian Deadlift', bodyweight: 'Back Hyperextension' },
  { match: ['leg curl', 'hamstring curl'], dumbbell: 'Dumbbell Romanian Deadlift', bodyweight: 'Back Hyperextension' },
  { match: ['leg extension'], dumbbell: 'Bulgarian Split Squat', bodyweight: 'Bodyweight Squats' },
  { match: ['incline bench', 'incline press'], dumbbell: 'Incline Dumbbell Press', bodyweight: 'Push-ups' },
  { match: ['bench press', 'chest press'], dumbbell: 'Dumbbell Bench Press', bodyweight: 'Push-ups' },
  { match: ['fly', 'pec deck'], dumbbell: 'Dumbbell Chest Fly', bodyweight: 'Push-ups' },
  { match: ['overhead press', 'shoulder press', 'ohp'], dumbbell: 'Seated Dumbbell Shoulder Press', bodyweight: 'Push-ups' },
  { match: ['lat pulldown', 'pulldown'], dumbbell: 'Single-Arm Dumbbell Row', bodyweight: 'Inverted Bodyweight Row' },
  // Cardio BEFORE the generic 'row' entry: "rowing" (the -ing form) is
  // the machine, not a back exercise. There was NO cardio entry at all —
  // machine-cardio names fell through to a Chest-default muscle swap.
  { match: ['rowing', 'bike', 'cycling', 'cycle', 'treadmill', 'elliptical', 'stair', 'stepper', 'cardio', 'hiit', 'conditioning'], dumbbell: 'Jumping Jacks', bodyweight: 'Jumping Jacks' },
  { match: ['row'], dumbbell: 'Single-Arm Dumbbell Row', bodyweight: 'Inverted Bodyweight Row' },
  { match: ['face pull'], dumbbell: 'Dumbbell Rear Delt Fly', bodyweight: 'Inverted Bodyweight Row' },
  { match: ['pushdown', 'tricep'], dumbbell: 'Overhead Dumbbell Tricep Extension', bodyweight: 'Diamond Push-ups' },
  { match: ['skull crusher'], dumbbell: 'Overhead Dumbbell Tricep Extension', bodyweight: 'Diamond Push-ups' },
  { match: ['preacher curl'], dumbbell: 'Concentration Curl', bodyweight: 'Chin-ups' },
  { match: ['curl'], dumbbell: 'Dumbbell Bicep Curl', bodyweight: 'Chin-ups' },
  { match: ['shrug'], dumbbell: 'Dumbbell Shrug', bodyweight: 'Back Hyperextension' },
  { match: ['hip thrust'], dumbbell: 'Bulgarian Split Squat', bodyweight: 'Back Hyperextension' },
  { match: ['lateral raise'], dumbbell: 'Dumbbell Lateral Raise', bodyweight: 'Push-ups' },
  { match: ['upright row'], dumbbell: 'Dumbbell Lateral Raise', bodyweight: 'Push-ups' },
];

function findEquipmentFallback(name: string, access: EquipmentAccess): string | null {
  const clean = name.toLowerCase();
  for (const fb of EQUIPMENT_FALLBACKS) {
    if (fb.match.some((m) => clean.includes(m))) {
      if (access === 'barbell_only') return fb.bodyweight; // barbell fallback stays original; bodyweight is the safe substitute
      return access === 'home_dumbbells' ? fb.dumbbell : fb.bodyweight;
    }
  }
  return null;
}

/* ── Normalized exercise identity + movement families ──────────────────────
 * Exclusions and pain records must match MOVEMENTS, not raw strings.
 * Verified failure: a user excluded "Romanian Deadlift" and the adapter
 * prescribed "Dumbbell Romanian Deadlift" — the same movement wearing an
 * equipment prefix — while the UI promised "won't be prescribed again".
 * Normalization strips equipment prefixes and expands abbreviations so
 * variants share one key.
 */
const EQUIPMENT_NAME_PREFIXES = [
  'smith machine',
  'ez bar',
  'trap bar',
  'dumbbell',
  'barbell',
  'kettlebell',
  'machine',
  'cable',
  'seated',
  'standing',
];

export function normalizeExerciseKey(name: string): string {
  let k = (name || '')
    .trim()
    .toLowerCase()
    .replace(/[-_/]/g, ' ')
    .replace(/\s+/g, ' ');
  k = k.replace(/\brdl\b/g, 'romanian deadlift');
  for (const p of EQUIPMENT_NAME_PREFIXES) {
    if (k.startsWith(p + ' ')) {
      k = k.slice(p.length + 1);
      break;
    }
  }
  return k.trim();
}

export function exerciseMatchesExclusion(name: string, exclusions: string[] = []): boolean {
  if (!exclusions || exclusions.length === 0) return false;
  const key = normalizeExerciseKey(name);
  return exclusions.some((e) => normalizeExerciseKey(e) === key);
}

const MOVEMENT_FAMILY_PATTERNS: [MovementFamily, RegExp][] = [
  ['hinge', /(deadlift|romanian|good morning|hip thrust|glute bridge|kettlebell swing|hyperextension|back extension)/],
  ['squat', /(squat|lunge|leg press|hack|step[- ]?up|leg extension)/],
  ['vertical_pull', /(pull[- ]?up|chin[- ]?up|pulldown|lat pull)/],
  ['horizontal_pull', /(row|face pull)/],
  ['vertical_push', /(overhead press|shoulder press|arnold|pike push|handstand|military press|\bdips?\b)/],
  ['horizontal_push', /(bench|push[- ]?up|chest press|fly|pec deck)/],
  ['carry', /(farmer|carry|shrug)/],
  ['core', /(plank|crunch|knee raise|leg raise|ab wheel|russian twist|dead bug|sit[- ]?up|woodchopper)/],
];

export function getMovementFamily(name: string): MovementFamily {
  // Data first (PR-A2): a library exercise's declared movementPattern is
  // the answer — the regexes below survive only for custom/imported names
  // the library doesn't know. (Regex-only classification misfiled
  // rear-delt fly as a push and shrugs as a carry.)
  const item = findLibraryExercise(name);
  if (item) return item.movementPattern;
  const clean = (name || '').trim().toLowerCase();
  for (const [family, pattern] of MOVEMENT_FAMILY_PATTERNS) {
    if (pattern.test(clean)) return family;
  }
  return 'other';
}

/**
 * Declared injuries/limitations → movement families that must never be
 * prescribed. Deliberately conservative: a bad back bans loaded hinges,
 * a bad knee bans squat patterns, a bad shoulder bans overhead pressing.
 * (Wrist/elbow are recorded and surfaced to coaching, but have no safe
 * generic ban — load choice there is individual.)
 */
const INJURY_FAMILY_BANS: [RegExp, MovementFamily[]][] = [
  [/back|spine|disc|lumbar|sciatica/i, ['hinge']],
  [/knee|meniscus|acl|patella/i, ['squat']],
  [/shoulder|rotator|impingement/i, ['vertical_push']],
  [/hip|groin/i, ['hinge']],
  [/neck/i, ['vertical_push']],
  [/ankle|achilles/i, ['squat']],
];

export function getInjuryBannedFamilies(limitations: string[] = []): Set<MovementFamily> {
  const banned = new Set<MovementFamily>();
  for (const lim of limitations || []) {
    for (const [pattern, families] of INJURY_FAMILY_BANS) {
      if (pattern.test(lim)) families.forEach((f) => banned.add(f));
    }
  }
  return banned;
}

/**
 * Joint-aware limitation bans (persona-sim round 5, SIM-P1-01).
 * Family bans alone miss most joint loading: a shoulder limitation bans
 * only vertical_push, but bench/fly variants, pull-ups, raises, and
 * planks all load the shoulder too. EXERCISE_META.jointCautions is the
 * per-exercise data that closes that gap — it previously had zero
 * consumers outside exercise-library.ts. Same regex vocabulary as
 * INJURY_FAMILY_BANS, so a declared limitation string bans both its
 * families AND every exercise flagging that joint. Caution data only —
 * never a diagnosis; a banned exercise is swapped or dropped, never
 * relabelled as "safe".
 */
const LIMITATION_JOINT_MAP: [RegExp, JointArea[]][] = [
  [/shoulder|rotator|impingement/i, ['shoulder']],
  [/elbow/i, ['elbow']],
  [/wrist/i, ['wrist']],
  [/knee|meniscus|acl|patella/i, ['knee']],
  [/back|spine|disc|lumbar|sciatica/i, ['lower_back']],
  [/hip|groin/i, ['hip']],
  [/ankle|achilles/i, ['ankle']],
  [/neck/i, ['neck']],
];

export function getInjuryBannedJoints(limitations: string[] = []): Set<JointArea> {
  const banned = new Set<JointArea>();
  for (const lim of limitations || []) {
    for (const [pattern, joints] of LIMITATION_JOINT_MAP) {
      if (pattern.test(lim)) joints.forEach((j) => banned.add(j));
    }
  }
  return banned;
}

/** Joint cautions of a library exercise (empty when unknown — never assumed safe). */
export function getExerciseJointCautions(name: string): JointArea[] {
  const item = findLibraryExercise(name);
  return item?.jointCautions ?? [];
}

/** True when the exercise flags any joint the user has limited. */
export function isExerciseJointBanned(name: string, bannedJoints: Set<JointArea>): boolean {
  if (bannedJoints.size === 0) return false;
  return getExerciseJointCautions(name).some((j) => bannedJoints.has(j));
}

/**
 * Joint bans for PLAN adaptation (templates + coach blocks), as opposed
 * to per-exercise pain swaps. Identical to getInjuryBannedJoints EXCEPT
 * 'lower_back' is excluded — deliberately, not an oversight. Lower-back
 * cautions in EXERCISE_META are near-universal across compounds (squat,
 * leg press, every row, overhead press, core work), so a hard ban would
 * gut a program for any back limitation; spinal loading is graded by
 * movement pattern instead, and the family ban already removes the
 * highest-risk pattern (hinge) — that is the ARJUN-1 decision
 * (r2-plan-pipeline: a bad back keeps Squat, drops hinges). Peripheral
 * joints (shoulder/elbow/wrist/knee/hip/ankle/neck) have narrow,
 * specific cautions where a hard ban stays proportionate.
 */
export function getPlanBannedJoints(limitations: string[] = []): Set<JointArea> {
  const banned = getInjuryBannedJoints(limitations);
  banned.delete('lower_back');
  return banned;
}

/** Last-resort swaps by muscle group when no table/pattern match exists. */
const MUSCLE_HOME_FALLBACKS: Record<string, { dumbbell: string; bodyweight: string }> = {
  Chest: { dumbbell: 'Dumbbell Bench Press', bodyweight: 'Push-ups' },
  Back: { dumbbell: 'Single-Arm Dumbbell Row', bodyweight: 'Inverted Bodyweight Row' },
  Legs: { dumbbell: 'Goblet Squat', bodyweight: 'Bodyweight Squats' },
  Shoulders: { dumbbell: 'Seated Dumbbell Shoulder Press', bodyweight: 'Pike Push-ups' },
  Arms: { dumbbell: 'Dumbbell Bicep Curl', bodyweight: 'Chin-ups' },
  Core: { dumbbell: 'Dead Bug', bodyweight: 'Dead Bug' },
};

/** Machine cardio wearing a "cardio is allowed at home" costume. */
const MACHINE_CARDIO_PATTERN =
  /(stationary|exercise bike|cycling|treadmill|elliptical|stair|stepper|rowing machine|ergometer|air bike|assault bike)/i;

/** ~30 kg per hand — the top of typical home adjustable dumbbell sets. */
const MAX_HOME_DUMBBELL_TOTAL_KG = 60;
const MAX_HOME_DUMBBELL_TOTAL_LBS = 130;

export const isPlaceholderSubstitute = (name: string) =>
  /alternative|equivalent|variation/i.test(name);

export function adaptedLoadFor(
  ex: PlannedExercise,
  replacementName: string,
  isLbs: boolean
): number | undefined {
  const increment = isLbs ? 5 : 2.5;
  const replacementEq = String(getEquipmentType(replacementName)).toLowerCase();
  if (replacementEq === 'bodyweight') return 0;
  if (replacementEq === 'dumbbell' && ex.targetWeight) {
    const converted = Math.max(increment, Math.round((ex.targetWeight * 0.35) / increment) * increment);
    return Math.min(converted, isLbs ? MAX_HOME_DUMBBELL_TOTAL_LBS : MAX_HOME_DUMBBELL_TOTAL_KG);
  }
  return ex.targetWeight;
}

/**
 * Adapt one exercise to the user's equipment + exclusions.
 * Returns null when the exercise is excluded and NO safe replacement
 * exists — dropping it is honest; prescribing the excluded movement
 * (or its equipment-prefixed twin) is not.
 */
export function adaptExerciseForEquipment(
  ex: PlannedExercise,
  access: EquipmentAccess,
  isLbs: boolean,
  exclusions: string[] = []
): PlannedExercise | null {
  const isExcluded = exerciseMatchesExclusion(ex.name, exclusions);
  if (access === 'full_gym' && !isExcluded) return ex;
  const allowed = ALLOWED_EQUIPMENT[access];
  const eq = String(getEquipmentType(ex.name)).toLowerCase();

  // Machine cardio is not home cardio. (These names type as 'barbell' by
  // default in getEquipmentType, so keying this on eq==='cardio' would
  // never fire — the NAME is the reliable signal.)
  if (access !== 'full_gym' && MACHINE_CARDIO_PATTERN.test(ex.name)) {
    // Low-impact default (SIM-P2-16): Burpees were the automatic HIIT
    // fallback for home users — high-impact and high-skill. Jumping
    // Jacks serve the same conditioning slot without the impact.
    const replacement = 'Jumping Jacks';
    return {
      ...ex,
      name: replacement,
      targetWeight: 0,
      notes: `${ex.notes ? ex.notes + ' · ' : ''}Swapped from ${ex.name} — no machine available`,
    };
  }

  if (allowed.has(eq) && !isExcluded) return ex;

  const isSafe = (name: string) => !exerciseMatchesExclusion(name, exclusions);

  // 1) Substitution table: first entry the user can actually do that is
  //    not itself an excluded movement (excluded "Romanian Deadlift" must
  //    never come back as "Dumbbell Romanian Deadlift").
  const subs = getQuickSubstitutes(ex.name).filter(
    (s) => allowed.has(s.equipment.toLowerCase()) && !isPlaceholderSubstitute(s.name) && isSafe(s.name)
  );
  let replacement = subs.length > 0 ? subs[0].name : null;

  // 2) Movement-pattern fallback (exclusion-checked too).
  if (!replacement) {
    const fb = findEquipmentFallback(ex.name, access);
    if (fb && isSafe(fb)) replacement = fb;
  }

  // 3) Muscle-group fallback — an unmatched name ("Close Grip Bench")
  //    must not sail through unchanged carrying a barbell load at home.
  if (!replacement) {
    const mf = MUSCLE_HOME_FALLBACKS[getExerciseMuscle(ex.name)];
    if (mf) {
      const candidate = access === 'home_dumbbells' ? mf.dumbbell : mf.bodyweight;
      if (isSafe(candidate)) replacement = candidate;
    }
  }

  if (!replacement) {
    // Excluded with nothing safe to offer → drop. Not excluded → keep
    // (an unfamiliar exercise the user CAN do beats a guessed swap).
    return isExcluded ? null : ex;
  }

  return {
    ...ex,
    name: replacement,
    targetWeight: adaptedLoadFor(ex, replacement, isLbs),
    notes: `${ex.notes ? ex.notes + ' · ' : ''}Swapped from ${ex.name}${access === 'full_gym' ? ' — excluded' : ` — no ${eq} available`}`,
  };
}

/**
 * Filtered substitute list for the in-workout swap UI. The raw table is
 * pattern- and equipment-blind (verified: "Hurts" on Deadlift offered
 * Romanian Deadlift and Good Mornings; home users were offered machines).
 * Pain swaps must leave the painful movement family entirely; every swap
 * must respect the user's equipment and their exclusion list.
 */
export interface SubstituteFilterOptions {
  equipment?: EquipmentAccess;
  exclusions?: string[];
  /** Pain swaps: drop substitutes from this exercise's movement family. */
  avoidSameFamilyAs?: string;
  /**
   * Pain swaps: drop substitutes that load any joint the named exercise
   * loads. This is what makes 'other'-family pain swaps safe — lateral
   * raises, front raises and similar isolation work share no family, but
   * they share the shoulder, so family filtering alone offered another
   * raise (SIM-P2-08).
   */
  avoidJointsOf?: string;
}

export function getFilteredSubstitutes(
  exerciseName: string,
  opts: SubstituteFilterOptions = {}
): ExerciseSubstitute[] {
  let list = getQuickSubstitutes(exerciseName).filter((s) => !isPlaceholderSubstitute(s.name));
  if (opts.equipment) {
    const allowed = ALLOWED_EQUIPMENT[opts.equipment];
    list = list.filter((s) => allowed.has(s.equipment.toLowerCase()));
    // Pull-ups/chin-ups are tagged "bodyweight" but need a bar, which is
    // in neither home equipment profile.
    if (opts.equipment === 'home_dumbbells' || opts.equipment === 'bodyweight_only') {
      list = list.filter((s) => !/pull[- ]?up|chin[- ]?up/i.test(s.name));
    }
  }
  if (opts.exclusions && opts.exclusions.length > 0) {
    list = list.filter((s) => !exerciseMatchesExclusion(s.name, opts.exclusions));
  }
  if (opts.avoidSameFamilyAs) {
    const fam = getMovementFamily(opts.avoidSameFamilyAs);
    if (fam !== 'other') {
      list = list.filter((s) => getMovementFamily(s.name) !== fam);
    }
  }
  if (opts.avoidJointsOf) {
    const joints = new Set(getExerciseJointCautions(opts.avoidJointsOf));
    if (joints.size > 0) {
      list = list.filter((s) => !getExerciseJointCautions(s.name).some((j) => joints.has(j)));
    }
  }
  const selfKey = normalizeExerciseKey(exerciseName);
  return list.filter((s) => normalizeExerciseKey(s.name) !== selfKey);
}

export interface PainSwapFallback extends ExerciseSubstitute {
  /**
   * Joints this candidate shares with the painful exercise's caution
   * list. The swap UI must show a visible caution for any candidate
   * where this is non-empty — it is never presented as joint-free.
   */
  sharedJoints: JointArea[];
}

/**
 * F4-4: last-resort 'hurts' fallbacks. getFilteredSubstitutes is
 * deliberately strict (different movement family AND none of the
 * painful exercise's joints), and for some exercises it returns
 * NOTHING — Squat's only table substitutes are all knee-loaded squat
 * family, so the pain swap dead-ended at "remove the exercise".
 * When the strict list is empty the swap panel calls this instead:
 * same primary muscle, DIFFERENT movement family, equipment-allowed,
 * not excluded — safest first (candidates avoiding the painful
 * exercise's joints entirely lead), each carrying its sharedJoints so
 * the panel labels the caution honestly.
 * Trade-off: a candidate that still loads a flagged joint may be
 * offered — but only ever with that caution visible, and the strict
 * list remains the default whenever it has anything.
 */
export function getPainSwapFallbacks(
  exerciseName: string,
  opts: SubstituteFilterOptions = {}
): PainSwapFallback[] {
  if (!exerciseName) return [];
  const normalized = normalizeExerciseName(exerciseName);
  const selfKey = normalizeExerciseKey(normalized);
  const muscle = getExerciseMuscle(normalized);
  const family = getMovementFamily(normalized);
  const origJoints = new Set(getExerciseJointCautions(normalized));
  const allowed = opts.equipment ? ALLOWED_EQUIPMENT[opts.equipment] : null;
  const out: PainSwapFallback[] = [];
  for (const item of EXERCISE_LIBRARY) {
    const name = item.name;
    if (normalizeExerciseKey(name) === selfKey) continue;
    // Same primary muscle — a replacement must train the same thing.
    if (getExerciseMuscle(name) !== muscle) continue;
    // Different movement family — the point is different joint loading.
    // (An 'other'-family original has no family to avoid.)
    if (family !== 'other' && getMovementFamily(name) === family) continue;
    if (isPlaceholderSubstitute(name)) continue;
    if (exerciseMatchesExclusion(name, opts.exclusions)) continue;
    // Home profiles cannot use a pull-up bar they may not have — the
    // same rule getFilteredSubstitutes applies to both home profiles.
    if (
      (opts.equipment === 'home_dumbbells' || opts.equipment === 'bodyweight_only') &&
      /pull[- ]?up|chin[- ]?up/i.test(name)
    ) {
      continue;
    }
    if (allowed && !allowed.has(String(item.equipment).toLowerCase())) continue;
    const sharedJoints = getExerciseJointCautions(name).filter((j) => origJoints.has(j));
    out.push({
      name,
      equipment: item.equipment,
      reason: 'Same muscle, different movement',
      sharedJoints,
    });
  }
  // Safest first: no shared joints, then fewest shared joints.
  out.sort((a, b) => a.sharedJoints.length - b.sharedJoints.length);
  return out.slice(0, 3);
}
export function regressPullUpsForBeginner(ex: PlannedExercise, access: EquipmentAccess): PlannedExercise {
  if (!/^pull-?ups?$/i.test(ex.name.trim())) return ex;
  const regression =
    access === 'full_gym' ? 'Lat Pulldown' : access === 'home_dumbbells' ? 'Single-Arm Dumbbell Row' : 'Inverted Bodyweight Row';
  return {
    ...ex,
    name: regression,
    notes: `${ex.notes ? ex.notes + ' · ' : ''}Pull-up regression — build toward pull-ups over time`,
  };
}

export interface AdaptSplitOptions {
  /** Under-18s always get the pull-up regression, whatever they declared. */
  isMinor?: boolean;
  /** Declared injuries/limitations — banned movement families (ARJUN-1). */
  limitations?: string[];
}

/** Find a replacement outside the banned families, or null to drop. */
function findFamilySafeAlternative(
  ex: PlannedExercise,
  access: EquipmentAccess,
  banned: Set<MovementFamily>,
  exclusions: string[],
  isLbs: boolean,
  bannedJoints: Set<JointArea> = new Set()
): PlannedExercise | null {
  const allowed = ALLOWED_EQUIPMENT[access];
  const subs = getQuickSubstitutes(ex.name).filter(
    (s) =>
      allowed.has(s.equipment.toLowerCase()) &&
      !isPlaceholderSubstitute(s.name) &&
      !banned.has(getMovementFamily(s.name)) &&
      !isExerciseJointBanned(s.name, bannedJoints) &&
      !exerciseMatchesExclusion(s.name, exclusions)
  );
  const pick = (name: string): PlannedExercise => ({
    ...ex,
    name,
    targetWeight: adaptedLoadFor(ex, name, isLbs),
    notes: `${ex.notes ? ex.notes + ' · ' : ''}Swapped from ${ex.name} — gentler on your declared limitation`,
  });
  if (subs.length > 0) return pick(subs[0].name);
  const mf = MUSCLE_HOME_FALLBACKS[getExerciseMuscle(ex.name)];
  if (mf) {
    const candidate = access === 'home_dumbbells' ? mf.dumbbell : mf.bodyweight;
    if (
      !banned.has(getMovementFamily(candidate)) &&
      !isExerciseJointBanned(candidate, bannedJoints) &&
      !exerciseMatchesExclusion(candidate, exclusions)
    ) {
      return pick(candidate);
    }
  }
  return null;
}

export function adaptSplitForEquipment(
  plans: PlannedWorkout[],
  access: EquipmentAccess,
  unit: Unit = 'kg',
  experience?: UserMode,
  exclusions: string[] = [],
  options: AdaptSplitOptions = {}
): PlannedWorkout[] {
  const isLbs = unit === 'lbs';
  const bannedFamilies = getInjuryBannedFamilies(options.limitations || []);
  // Joint-aware bans (SIM-P1-01): family bans alone miss most joint
  // loading (bench loads the shoulder without being vertical_push).
  // Plan-scoped: lower_back excluded per ARJUN-1 (see getPlanBannedJoints).
  const bannedJoints = getPlanBannedJoints(options.limitations || []);
  // Pull-ups regress for beginners, for minors, and for anyone without a
  // bar (home/bodyweight) — the substitution table used to CREATE pull-up
  // prescriptions for intermediate home users (round-1 bug, reintroduced
  // via 'lat pulldown' → Pull-ups).
  const regressPullUps = experience === 'beginner' || options.isMinor === true || access !== 'full_gym';

  return plans.map((plan) => {
    const seen = new Set<string>();
    const out: PlannedExercise[] = [];
    for (const ex of plan.exercises || []) {
      let next = adaptExerciseForEquipment(ex, access, isLbs, exclusions);
      if (!next) continue; // excluded, no safe replacement — dropped honestly

      if (bannedFamilies.size > 0 && bannedFamilies.has(getMovementFamily(next.name))) {
        const alt = findFamilySafeAlternative(next, access, bannedFamilies, exclusions, isLbs, bannedJoints);
        if (!alt) continue; // nothing safe for this limitation — drop
        next = alt;
      }

      // Joint ban (SIM-P1-01): an exercise can pass the family ban while
      // still loading a limited joint (e.g. bench press on a bad
      // shoulder). Swap it joint-safe or drop it — never prescribe it.
      if (bannedJoints.size > 0 && isExerciseJointBanned(next.name, bannedJoints)) {
        const alt = findFamilySafeAlternative(next, access, bannedFamilies, exclusions, isLbs, bannedJoints);
        if (!alt) continue; // nothing joint-safe for this limitation — drop
        next = alt;
      }

      if (regressPullUps) next = regressPullUpsForBeginner(next, access);

      // Adaptation converges: two template exercises can land on the same
      // movement (verified: Bench → Push-ups and OHP → Push-ups at home).
      // Dropping the second silently gutted days, so first try a DISTINCT
      // substitute for it — same movement family, equipment the user has,
      // not excluded, not already in the day. Only when no distinct
      // substitute exists is the exercise dropped (the block fill pass
      // then refills the day or warns honestly about the shortfall).
      let key = normalizeExerciseKey(next.name);
      if (seen.has(key)) {
        const allowed = ALLOWED_EQUIPMENT[access];
        const distinct = getQuickSubstitutes(next.name).find(
          (s) =>
            allowed.has(s.equipment.toLowerCase()) &&
            !isPlaceholderSubstitute(s.name) &&
            !seen.has(normalizeExerciseKey(s.name)) &&
            !exerciseMatchesExclusion(s.name, exclusions) &&
            !bannedFamilies.has(getMovementFamily(s.name)) &&
            !isExerciseJointBanned(s.name, bannedJoints)
        );
        if (!distinct) continue;
        next = {
          ...next,
          name: distinct.name,
          targetWeight: adaptedLoadFor(next, distinct.name, isLbs),
          notes: `${next.notes ? next.notes + ' · ' : ''}Swapped from ${next.name} — ${next.name} was already in this session`,
        };
        if (regressPullUps) next = regressPullUpsForBeginner(next, access);
        key = normalizeExerciseKey(next.name);
        if (seen.has(key)) continue;
      }
      seen.add(key);
      out.push(next);
    }
    return { ...plan, exercises: out };
  });
}

export interface GeneratedPlanContext {
  unit: Unit;
  bodyweightKg?: number;
  experience?: UserMode;
  ageYears?: number;
  equipment: EquipmentAccess;
  exclusions?: string[];
  limitations?: string[];
}

/**
 * THE pipeline every generated plan must pass through — first-exposure
 * load scaling, then equipment/exclusion/injury adaptation. Round 1
 * wired this into Onboarding and the schedule modal but the Suggested
 * Workout modal installed raw templates (unscaled 110 kg deadlifts and
 * 3×8 pull-ups for a 62 kg beginner). One helper, every door.
 */
export function prepareGeneratedPlans(
  plans: PlannedWorkout[],
  ctx: GeneratedPlanContext
): PlannedWorkout[] {
  const scaled = scaleSplitTemplatesForAthlete(plans, ctx.unit === 'lbs', {
    bodyweightKg: ctx.bodyweightKg,
    experience: ctx.experience,
    ageYears: ctx.ageYears,
  });
  return adaptSplitForEquipment(scaled, ctx.equipment, ctx.unit, ctx.experience, ctx.exclusions || [], {
    isMinor: typeof ctx.ageYears === 'number' && ctx.ageYears > 0 && ctx.ageYears < 18,
    limitations: ctx.limitations || [],
  });
}

/**
 * "Make Today's Workout Shorter":
 * Compresses a workout routine into 30m, 45m, or 60m:
 * - 30 min: Keep only top 2-3 compound exercises, reduce sets to 2-3 heavy work sets.
 * - 45 min: Keep 4 exercises, reduce accessory volume by 1 set.
 * - 60 min: Standard full plan.
 */
export function compressWorkout(
  exercises: WorkoutExercise[],
  targetMinutes: 30 | 45 | 60
): WorkoutExercise[] {
  if (!exercises || exercises.length === 0) return exercises;

  // Score exercises: compound movements first, then accessories
  const scored = exercises.map((ex, idx) => {
    const isCompound = isMainCompoundLift(ex.name);
    const score = (isCompound ? 100 : 50) - idx;
    return { ex, score };
  });

  // Sort compounds first
  scored.sort((a, b) => b.score - a.score);

  if (targetMinutes === 30) {
    // Keep max 3 exercises, clamp sets to max 3
    const selected = scored.slice(0, 3).map((item) => item.ex);
    return selected.map((ex) => ({
      ...ex,
      sets: ex.sets.slice(0, Math.min(3, Math.max(2, ex.sets.length))),
    }));
  }

  if (targetMinutes === 45) {
    // Keep max 4-5 exercises, clamp sets to max 3
    const selected = scored.slice(0, 4).map((item) => item.ex);
    return selected.map((ex) => ({
      ...ex,
      sets: ex.sets.slice(0, Math.min(3, ex.sets.length)),
    }));
  }

  // 60 minutes: full plan
  return exercises;
}

/**
 * Voice quick logging parser:
 * e.g. "Bench 70 for 8 8 7" -> { exerciseName: "Bench Press", sets: [{ weight: 70, reps: 8 }, ...] }
 * e.g. "Squat 100 for 5 reps 3 sets" -> 3 sets of 100kg x 5 reps
 *
 * P2-Z3: no component caller today (the live voice path is
 * voice-logger's parser + applyVoiceResultToExercises, which
 * clamps). Kept rather than deleted — it is test-referenced and a
 * plausible future quick-log entry — but it now clamps with the
 * SAME ceilings as the apply path (clampWorkoutWeight 500 kg,
 * clampWorkoutReps 100) instead of returning e.g. 999999 verbatim,
 * and the set count is capped so "999999 sets of 999999" cannot
 * mint an unbounded array.
 */
const MAX_PARSED_VOICE_SETS = 20;

export function parseVoiceWorkout(
  speechText: string,
  availableExercises: string[] = []
): { exerciseName: string; sets: WorkoutSet[] } | null {
  if (!speechText || !speechText.trim()) return null;
  const raw = speechText.trim().toLowerCase();

  // 1. Identify exercise name
  let matchedExercise = '';
  let bestScore = 0;

  for (const ex of availableExercises) {
    const exLower = ex.toLowerCase();
    if (raw.includes(exLower)) {
      if (exLower.length > bestScore) {
        matchedExercise = ex;
        bestScore = exLower.length;
      }
    }
  }

  // Fallback common name aliases
  if (!matchedExercise) {
    if (raw.includes('bench')) matchedExercise = 'Bench Press';
    else if (raw.includes('squat')) matchedExercise = 'Squat';
    else if (raw.includes('deadlift')) matchedExercise = 'Deadlift';
    else if (raw.includes('ohp') || raw.includes('overhead')) matchedExercise = 'Overhead Press';
    else if (raw.includes('curl')) matchedExercise = 'Dumbbell Curl';
    else if (raw.includes('pullup') || raw.includes('pull up')) matchedExercise = 'Pull-ups';
    else if (raw.includes('row')) matchedExercise = 'Barbell Row';
    else if (raw.includes('press')) matchedExercise = 'Leg Press';
  }

  if (!matchedExercise) {
    // Extract first word or words before number as exercise name
    const wordsBeforeNum = raw.match(/^([a-zA-Z\s]+?)(?=\s+\d)/);
    matchedExercise = wordsBeforeNum ? wordsBeforeNum[1].trim() : 'Custom Exercise';
    // Capitalize words
    matchedExercise = matchedExercise
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  // 2. Extract weight & reps
  // Pattern A: "Bench 70 for 8 8 7" or "70kg 8 8 8"
  const weightMatch = raw.match(/(\d+(?:\.\d+)?)\s*(?:kg|kilos|lbs|pound)?/);
  // P2-Z3: same 500 kg ceiling the apply path enforces.
  const weight = clampWorkoutWeight(weightMatch ? parseFloat(weightMatch[1]) : 0, 'kg');

  // Find remaining numbers for reps
  const afterWeight = raw.replace(weightMatch ? weightMatch[0] : '', '');
  const repNumbers = afterWeight.match(/\b\d+\b/g);

  const sets: WorkoutSet[] = [];

  if (repNumbers && repNumbers.length > 0) {
    // Check if user said "X sets of Y"
    const setsOfMatch = raw.match(/(\d+)\s*(?:sets?)\s*(?:of)?\s*(\d+)/);
    if (setsOfMatch) {
      const setCount = Math.min(
        MAX_PARSED_VOICE_SETS,
        Math.max(0, parseInt(setsOfMatch[1], 10) || 0),
      );
      const repCount = clampWorkoutReps(parseInt(setsOfMatch[2], 10));
      if (repCount >= 1) {
        for (let i = 0; i < setCount; i++) {
          sets.push({ weight, reps: repCount, unit: 'kg' });
        }
      }
    } else {
      for (const r of repNumbers) {
        if (sets.length >= MAX_PARSED_VOICE_SETS) break;
        const parsedReps = parseInt(r, 10);
        if (parsedReps > 0 && parsedReps <= MAX_SET_REPS) {
          sets.push({ weight, reps: parsedReps, unit: 'kg' });
        }
      }
    }
  }

  // Fallback: If no reps found, default to 3 sets of 8
  if (sets.length === 0) {
    sets.push({ weight, reps: 8, unit: 'kg' });
    sets.push({ weight, reps: 8, unit: 'kg' });
    sets.push({ weight, reps: 8, unit: 'kg' });
  }

  return {
    exerciseName: matchedExercise,
    sets,
  };
}

/**
 * §16 (Phase 3.3): the Today state is ONE discriminated result —
 * rest is its own status (it used to be 'planned' + an isRestDay
 * side flag, two encodings free to disagree), and 'completed'
 * requires a workout that performed ≥1 completed set.
 */
export type TodaySessionStatus = 'in_progress' | 'completed' | 'planned' | 'rest' | 'none';

export interface TodaySessionInfo {
  status: TodaySessionStatus;
  title: string;
  subtitle: string;
  exercises: string[];
  firstExerciseLoadHint?: string;
  primaryActionLabel: string;
  isDraft: boolean;
  isDone: boolean;
  totalSets?: number;
  volumeKg?: number;
  durationMin?: number;
  prCount?: number;
  /** True exactly when status === 'rest' (kept for existing readers). */
  isRestDay?: boolean;
  scheduledDay?: string;
  bodyParts?: string[];
  plannedWorkoutId?: string;
  /**
   * The workout the completed state describes — returned by the
   * resolver itself so a surface never re-derives it (B5: Home's
   * label came from here while its click handler used a second,
   * inline derivation that could be null).
   */
  completedWorkout?: WorkoutEntry;
  /**
   * A workout entry exists for today but performed zero completed
   * sets (the zero-set save). It stays in history; it is labelled
   * as an empty log, never as a completion.
   */
  emptyLogToday?: boolean;
}

/**
 * Single source of truth for today's workout state across Home, Workouts, and Consistency.
 */
export function getTodaySessionState(
  todayStr: string,
  workouts: WorkoutEntry[],
  plannedWorkouts: { id: string; name: string; exercises: { name: string }[] }[],
  activeDraft: { exercises: { name: string }[]; startedFromPlan?: string | null; name?: string } | null,
  userUnit: 'kg' | 'lbs' = 'kg',
  weeklySchedule?: WeeklySchedule
): TodaySessionInfo {
  // 1. In-progress draft takes highest priority
  if (activeDraft && activeDraft.exercises && activeDraft.exercises.length > 0) {
    const validEx = activeDraft.exercises.filter((e) => e.name && e.name.trim());
    return {
      status: 'in_progress',
      title: activeDraft.startedFromPlan || activeDraft.name || 'Workout in Progress',
      subtitle: `${validEx.length} exercise${validEx.length === 1 ? '' : 's'} active • Tap to resume`,
      exercises: validEx.map((e) => e.name),
      primaryActionLabel: 'Resume Session',
      isDraft: true,
      isDone: false,
    };
  }

  // 2. Completed workout for today — §16: only when a workout
  // actually performed ≥1 completed set. A zero-set entry (the
  // finish flow can save one) stays in history but completes
  // nothing; the day resolves as scheduled below, flagged
  // emptyLogToday so the surface can label the empty log.
  const todayWorkouts = workouts.filter((w) => w.date && w.date.startsWith(todayStr));
  const completedToday = todayWorkouts.filter((w) => workoutHasCompletedSet(w));
  const emptyLogToday = todayWorkouts.length > 0 && completedToday.length === 0;
  if (completedToday.length > 0) {
    const w = completedToday[0];
    let vol = 0;
    let sets = 0;
    for (const tw of completedToday) {
      for (const ex of tw.exercises) {
        for (const s of ex.sets) {
          if (typeof s.weight === 'number' && s.weight > 0 && s.reps > 0) {
            const wKg = s.unit === 'lbs' ? lbsToKg(s.weight) : s.weight;
            vol += wKg * s.reps;
          }
          if (s.reps > 0) sets++;
        }
      }
    }

    const exList = w.exercises.map((e) => e.name);
    return {
      status: 'completed',
      title: w.name || 'Gym Session Completed',
      subtitle: exList.slice(0, 4).join(', ') || 'Workout logged',
      exercises: exList,
      primaryActionLabel: 'Log Additional Session',
      isDraft: false,
      isDone: true,
      totalSets: sets,
      volumeKg: Math.round(vol),
      durationMin: w.durationMinutes || 0,
      completedWorkout: w,
    };
  }

  // 3. User has a weekly schedule or planned routine.
  // QA-hardening R3: rest/planned classification comes from the one
  // resolver (lib/scheduled-days) — the same definition the habit
  // matrix, Train's week strip and the reminders now read. Today's
  // presentation policies stay layered on top: a brand-new athlete is
  // never put on a rest day, a builtin template yields to a custom
  // plan, and an unresolvable day falls through to the first-plan
  // fallback below rather than claiming "rest".
  if (weeklySchedule) {
    const todayDay = getTodayDayOfWeek(todayStr);
    const dayConfig = weeklySchedule[todayDay];
    const resolution = resolvePlannedDay(todayStr, {
      weeklySchedule,
      plannedWorkouts,
      workouts: [],
    });

    if (resolution.kind === 'rest') {
        const userCustomPlans = plannedWorkouts.filter((p) => !p.id.startsWith('builtin_'));
        const nextPlan = userCustomPlans[0] || plannedWorkouts[0] || null;

        // Brand-new athlete on Day 1 is never put on a rest day
        if (workouts.length === 0 && nextPlan) {
          const exNames = nextPlan.exercises.map((e) => e.name);
          const firstEx = nextPlan.exercises[0];
          let loadHint: string | undefined = undefined;
          if (firstEx) {
            const pastPerf = getLastExercisePerformance(firstEx.name, workouts, userUnit);
            if (pastPerf && pastPerf.bestWeight > 0) {
              loadHint = `Last: ${pastPerf.bestWeight}${userUnit} × ${pastPerf.bestReps}`;
            }
          }
          const bodyParts = getWorkoutBodyParts(nextPlan.exercises);

          return {
            status: 'planned',
            title: nextPlan.name,
            subtitle: bodyParts.length > 0 ? bodyParts.join(' • ') : exNames.slice(0, 4).join(', '),
            exercises: exNames,
            firstExerciseLoadHint: loadHint,
            primaryActionLabel: `Start Day 1: ${nextPlan.name}`,
            isDraft: false,
            isDone: false,
            isRestDay: false,
            emptyLogToday: emptyLogToday || undefined,
            scheduledDay: todayDay,
            bodyParts,
            plannedWorkoutId: nextPlan.id,
          };
        }

        return {
          // §16: rest is its own status now, not 'planned' + a flag.
          status: 'rest',
          title: dayConfig?.customTitle || 'Rest & Recovery',
          subtitle: nextPlan ? `Scheduled Rest Day • Next up: ${nextPlan.name}` : 'Scheduled Rest Day • Hydrate, sleep, and hit your protein target',
          exercises: nextPlan ? nextPlan.exercises.map((e) => e.name) : [],
          firstExerciseLoadHint: nextPlan ? `Next: ${nextPlan.name}` : undefined,
          primaryActionLabel: nextPlan ? `Train Today Anyway (${nextPlan.name})` : 'Start Workout Anyway',
          isDraft: false,
          isDone: false,
          isRestDay: true,
          scheduledDay: todayDay,
          bodyParts: [],
          plannedWorkoutId: nextPlan?.id,
          emptyLogToday: emptyLogToday || undefined,
        };
    } else if (resolution.kind === 'planned' && resolution.plan) {
      let matchedPlan = resolution.plan;

      // If schedule references a builtin template but the user has created custom plans, prioritize user's plan
      const userCustomPlans = plannedWorkouts.filter((p) => !p.id.startsWith('builtin_'));
      const scheduledRef = dayPlanRef(dayConfig);
      if (scheduledRef.kind === 'plan' && scheduledRef.planId.startsWith('builtin_') && userCustomPlans.length > 0) {
        matchedPlan = userCustomPlans[0];
      }

      {
        const exNames = matchedPlan.exercises.map((e) => e.name);
        const firstEx = matchedPlan.exercises[0];
        let loadHint: string | undefined = undefined;
        if (firstEx) {
          const pastPerf = getLastExercisePerformance(firstEx.name, workouts, userUnit);
          if (pastPerf && pastPerf.bestWeight > 0) {
            loadHint = `Last: ${pastPerf.bestWeight}${userUnit} × ${pastPerf.bestReps}`;
          }
        }

        const bodyParts =
          dayConfig?.bodyParts && dayConfig.bodyParts.length > 0
            ? dayConfig.bodyParts
            : getWorkoutBodyParts(matchedPlan.exercises);

        return {
          status: 'planned',
          title: matchedPlan.name,
          subtitle: bodyParts.length > 0 ? bodyParts.join(' • ') : exNames.slice(0, 4).join(', '),
          exercises: exNames,
          firstExerciseLoadHint: loadHint,
          primaryActionLabel: `Start: ${matchedPlan.name}`,
          isDraft: false,
          isDone: false,
          isRestDay: false,
          scheduledDay: todayDay,
          bodyParts,
          plannedWorkoutId: matchedPlan.id,
          emptyLogToday: emptyLogToday || undefined,
        };
      }
    }
  }

  // Fallback to first plan if schedule didn't match (prefer user-created plan)
  if (plannedWorkouts && plannedWorkouts.length > 0) {
    const userCustomPlans = plannedWorkouts.filter((p) => !p.id.startsWith('builtin_'));
    const plan = userCustomPlans[0] || plannedWorkouts[0];
    const exNames = plan.exercises.map((e) => e.name);
    const firstEx = plan.exercises[0];
    let loadHint: string | undefined = undefined;
    if (firstEx) {
      const pastPerf = getLastExercisePerformance(firstEx.name, workouts, userUnit);
      if (pastPerf && pastPerf.bestWeight > 0) {
        loadHint = `Last: ${pastPerf.bestWeight}${userUnit} × ${pastPerf.bestReps}`;
      }
    }

    const bodyParts = getWorkoutBodyParts(plan.exercises);

    return {
      status: 'planned',
      title: plan.name,
      subtitle: bodyParts.length > 0 ? bodyParts.join(' • ') : exNames.slice(0, 4).join(', '),
      exercises: exNames,
      firstExerciseLoadHint: loadHint,
      primaryActionLabel: `Start: ${plan.name}`,
      isDraft: false,
      isDone: false,
      isRestDay: false,
      bodyParts,
      plannedWorkoutId: plan.id,
      emptyLogToday: emptyLogToday || undefined,
    };
  }

  // 4. No planned routine
  return {
    status: 'none',
    title: 'No Session Scheduled',
    subtitle: 'Start an empty workout or select a training routine',
    exercises: [],
    primaryActionLabel: 'Start Workout',
    isDraft: false,
    isDone: false,
    emptyLogToday: emptyLogToday || undefined,
  };
}

/**
 * Generates goal-adapted split templates (Upper A, Lower A, Upper B, Lower B)
 * calibrated to the athlete's specific training goal, rep brackets, and unit system.
 */
export interface TemplateAthleteContext {
  bodyweightKg?: number;
  experience?: UserMode;
  /** Under-18s are scaled as beginners whatever they self-declare. */
  ageYears?: number;
}

/** Minors get beginner-grade first exposures — a confident checkbox must
 *  not hand a 55 kg 16-year-old an intermediate's 70 kg deadlift. */
function effectiveTemplateExperience(ctx: TemplateAthleteContext): UserMode | undefined {
  if (typeof ctx.ageYears === 'number' && ctx.ageYears > 0 && ctx.ageYears < 18) {
    return 'beginner';
  }
  return ctx.experience;
}

/**
 * Reference athlete the built-in template loads were authored for
 * (an ~85 kg intermediate lifter). Template loads scale with bodyweight
 * relative to this reference; beginners additionally get a conservative
 * factor so first exposures are safe rather than intimidating.
 */
const TEMPLATE_REFERENCE_BW_KG = 85;
const BEGINNER_FIRST_EXPOSURE_FACTOR = 0.6;

function scaleTemplateWeightForAthlete(
  templateWeight: number | undefined,
  isLbs: boolean,
  ctx: TemplateAthleteContext
): number | undefined {
  if (templateWeight === undefined || templateWeight <= 0) return templateWeight;
  const bw = ctx.bodyweightKg;
  const experience = effectiveTemplateExperience(ctx);
  const increment = isLbs ? 5 : 2.5;
  // SIM-P3-06: without a bodyweight the old code returned the template
  // weight unchanged even for beginners — the first-exposure scaling
  // silently vanished. Keep the beginner factor (0.6×, capped at the
  // template) and only skip the bodyweight ratio.
  if (!bw || bw <= 0) {
    if (experience === 'beginner') {
      return Math.max(increment, Math.round((templateWeight * BEGINNER_FIRST_EXPOSURE_FACTOR) / increment) * increment);
    }
    return templateWeight;
  }
  const experienceFactor = experience === 'beginner' ? BEGINNER_FIRST_EXPOSURE_FACTOR : 1;
  const scaled = templateWeight * (bw / TEMPLATE_REFERENCE_BW_KG) * experienceFactor;
  const rounded = Math.max(increment, Math.round(scaled / increment) * increment);
  // Beginners never get more than the template default on first exposure.
  if (experience === 'beginner') return Math.min(rounded, templateWeight);
  return rounded;
}

/**
 * Rough session-length estimate for a plan (persona-sim round 5,
 * SIM-P2-17): plans used to start with no idea how long they take.
 * Assumes ~40s work + ~90s rest per set (the goal default rest) and
 * ~2 min setup per exercise, returned as a ±25% range and ALWAYS
 * labelled an estimate — it is a planning aid, not a promise.
 */
export function estimatePlanDurationMin(plan: {
  exercises: { targetSets?: number }[];
}): { min: number; max: number } {
  const totalSets = plan.exercises.reduce((s, e) => s + (e.targetSets || 3), 0);
  const minutes = totalSets * 2.2 + plan.exercises.length * 2;
  return {
    min: Math.max(5, Math.round(minutes * 0.75)),
    max: Math.max(5, Math.round(minutes * 1.25)),
  };
}

/**
 * Scales built-in template loads to the athlete's bodyweight and experience.
 * Pure function — unit-testable. Without a bodyweight the templates are
 * returned unchanged (previous behavior).
 */
export function scaleSplitTemplatesForAthlete(
  plans: PlannedWorkout[],
  isLbs: boolean,
  ctx: TemplateAthleteContext
): PlannedWorkout[] {
  const isBeginnerGrade = effectiveTemplateExperience(ctx) === 'beginner';
  // Identity fast-path: nothing to scale and no set cap to apply.
  if ((!ctx.bodyweightKg || ctx.bodyweightKg <= 0) && !isBeginnerGrade) return plans;
  return plans.map((plan) => ({
    ...plan,
    exercises: (plan.exercises || []).map((ex) => ({
      ...ex,
      targetWeight: scaleTemplateWeightForAthlete(ex.targetWeight, isLbs, ctx),
      // Return-to-training ramp: first exposures cap at 3 sets per
      // exercise. Full template volume (4-set compounds, ~17 sets) on
      // day one is how deconditioned returners — postpartum, post-layoff —
      // get buried in soreness and quit in week 1.
      ...(isBeginnerGrade && typeof ex.targetSets === 'number'
        ? { targetSets: Math.min(ex.targetSets, 3) }
        : {}),
    })),
  }));
}

/**
 * Goal-adaptive built-in split templates, optionally scaled to the athlete.
 * Pass bodyweightKg + experience at onboarding/first-exposure so a 62 kg
 * beginner is never prescribed an 85 kg lifter's loads.
 *
 * QA4-021: scaling alone is not enough — the raw templates contain
 * Pull-ups 3×8, which load-scaling leaves untouched (bodyweight load 0).
 * The generation pipeline (prepareGeneratedPlans → adaptSplitForEquipment)
 * regresses pull-ups for beginners/minors; this door must apply the same
 * regression or a beginner can start raw 3×8 pull-ups from a template.
 * Equipment-specific adaptation still happens in prepareGeneratedPlans —
 * a Lat Pulldown regression is itself equipment-swapped there for home
 * users, exactly as a raw Pull-ups entry would have been.
 */
export function getGoalAdaptiveSplitTemplates(
  goal: AthleteGoal = 'build_muscle',
  unit: Unit = 'kg',
  athlete?: TemplateAthleteContext
): PlannedWorkout[] {
  const plans = buildGoalAdaptiveSplitTemplates(goal, unit);
  if (!athlete) return plans;
  const scaled = scaleSplitTemplatesForAthlete(plans, unit === 'lbs', athlete);
  if (effectiveTemplateExperience(athlete) !== 'beginner') return scaled;
  return scaled.map((plan) => ({
    ...plan,
    exercises: (plan.exercises || []).map((ex) => regressPullUpsForBeginner(ex, 'full_gym')),
  }));
}

function buildGoalAdaptiveSplitTemplates(
  goal: AthleteGoal = 'build_muscle',
  unit: Unit = 'kg'
): PlannedWorkout[] {
  const isLbs = unit === 'lbs';

  if (goal === 'get_stronger') {
    return [
      {
        id: 'builtin_upper_a',
        name: 'Upper A',
        createdAt: '2026-01-01',
        description: 'Heavy compound strength focus (4–5 reps)',
        goalTag: 'Strength (4–5 reps)',
        exercises: [
          { name: 'Bench Press', targetSets: 4, targetReps: 5, targetWeight: isLbs ? 165 : 75, targetUnit: unit },
          { name: 'Barbell Row', targetSets: 4, targetReps: 5, targetWeight: isLbs ? 145 : 65, targetUnit: unit },
          { name: 'Overhead Press', targetSets: 3, targetReps: 5, targetWeight: isLbs ? 100 : 45, targetUnit: unit },
          { name: 'Lat Pulldown', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 135 : 60, targetUnit: unit },
          { name: 'Dumbbell Curl', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 30 : 14, targetUnit: unit },
        ],
      },
      {
        id: 'builtin_lower_a',
        name: 'Lower A',
        createdAt: '2026-01-01',
        description: 'Main squat strength day plus posterior-chain work',
        goalTag: 'Strength (4–5 reps)',
        exercises: [
          { name: 'Squat', targetSets: 4, targetReps: 5, targetWeight: isLbs ? 245 : 110, targetUnit: unit },
          { name: 'Romanian Deadlift', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 200 : 90, targetUnit: unit },
          { name: 'Leg Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 400 : 180, targetUnit: unit },
          { name: 'Calf Raise', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 135 : 60, targetUnit: unit },
          // Strength without core bracing is a gap the old roster shared
          // with every other goal; heavy squats need a braced trunk.
          { name: 'Front Plank (Seconds)', targetSets: 3, targetReps: 45, targetWeight: 0, targetUnit: unit, notes: '3 × 45s isometric core bracing' },
        ],
      },
      {
        id: 'builtin_upper_b',
        name: 'Upper B',
        createdAt: '2026-01-01',
        description: 'Upper body power & shoulder stability with vertical pull progression',
        goalTag: 'Strength (4–5 reps)',
        exercises: [
          { name: 'Incline Bench', targetSets: 4, targetReps: 5, targetWeight: isLbs ? 145 : 65, targetUnit: unit },
          { name: 'Pull-ups', targetSets: 3, targetReps: 5, targetWeight: 0, targetUnit: unit },
          { name: 'Dumbbell Shoulder Press', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 50 : 24, targetUnit: unit },
          { name: 'Lateral Raise', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 22 : 10, targetUnit: unit },
          { name: 'Tricep Extension', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 60 : 28, targetUnit: unit },
        ],
      },
      {
        id: 'builtin_lower_b',
        name: 'Lower B',
        createdAt: '2026-01-01',
        description: 'Heavy deadlift day with quad work',
        goalTag: 'Strength (3–5 reps)',
        exercises: [
          { name: 'Deadlift', targetSets: 4, targetReps: 4, targetWeight: isLbs ? 285 : 130, targetUnit: unit },
          { name: 'Front Squat', targetSets: 3, targetReps: 5, targetWeight: isLbs ? 165 : 75, targetUnit: unit },
          { name: 'Bulgarian Split Squat', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 40 : 18, targetUnit: unit },
          { name: 'Hamstring Curl', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 110 : 50, targetUnit: unit },
        ],
      },
    ];
  }

  if (goal === 'lose_fat') {
    return [
      {
        id: 'builtin_upper_a',
        name: 'Upper A',
        createdAt: '2026-01-01',
        description: 'Compound lifts at higher density, to keep muscle in a deficit',
        goalTag: 'Fat Loss (6–8 reps)',
        exercises: [
          { name: 'Bench Press', targetSets: 4, targetReps: 6, targetWeight: isLbs ? 160 : 72.5, targetUnit: unit },
          { name: 'Barbell Row', targetSets: 4, targetReps: 8, targetWeight: isLbs ? 135 : 60, targetUnit: unit },
          { name: 'Overhead Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 95 : 42.5, targetUnit: unit },
          { name: 'Lat Pulldown', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 120 : 55, targetUnit: unit },
          { name: 'Dumbbell Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 30 : 14, targetUnit: unit },
        ],
      },
      {
        id: 'builtin_lower_a',
        name: 'Lower A',
        createdAt: '2026-01-01',
        description: 'Quad and hip-hinge work with controlled rest intervals',
        goalTag: 'Fat Loss (6–8 reps)',
        exercises: [
          { name: 'Squat', targetSets: 4, targetReps: 6, targetWeight: isLbs ? 225 : 100, targetUnit: unit },
          { name: 'Romanian Deadlift', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 175 : 80, targetUnit: unit },
          { name: 'Leg Press', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 350 : 160, targetUnit: unit },
          { name: 'Calf Raise', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 110 : 50, targetUnit: unit },
        ],
      },
      {
        id: 'builtin_upper_b',
        name: 'Upper B',
        createdAt: '2026-01-01',
        description: 'Upper-body work to keep muscle, at a steady pace',
        goalTag: 'Fat Loss (6–8 reps)',
        exercises: [
          { name: 'Incline Bench', targetSets: 4, targetReps: 6, targetWeight: isLbs ? 140 : 62.5, targetUnit: unit },
          { name: 'Pull-ups', targetSets: 3, targetReps: 8, targetWeight: 0, targetUnit: unit },
          { name: 'Dumbbell Shoulder Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 50 : 22, targetUnit: unit },
          { name: 'Lateral Raise', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 20 : 10, targetUnit: unit },
          { name: 'Tricep Extension', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 55 : 25, targetUnit: unit },
        ],
      },
      {
        id: 'builtin_lower_b',
        name: 'Lower B',
        createdAt: '2026-01-01',
        description: 'Heavy deadlifts plus hamstring work',
        goalTag: 'Fat Loss (5–8 reps)',
        exercises: [
          { name: 'Deadlift', targetSets: 4, targetReps: 5, targetWeight: isLbs ? 265 : 120, targetUnit: unit },
          { name: 'Front Squat', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 155 : 70, targetUnit: unit },
          { name: 'Bulgarian Split Squat', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 35 : 16, targetUnit: unit },
          { name: 'Hamstring Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 100 : 45, targetUnit: unit },
          // Fat loss keeps muscle via the heavy lifts above; the deficit
          // is served by conditioning density, not by more grinding sets.
          { name: 'Kettlebell Swings', targetSets: 4, targetReps: 20, targetWeight: isLbs ? 35 : 16, targetUnit: unit, notes: 'Explosive hip hinge endurance' },
        ],
      },
    ];
  }

  if (goal === 'stamina') {
    return [
      {
        id: 'builtin_upper_a',
        name: 'Conditioning & Upper Stamina',
        createdAt: '2026-01-01',
        description: 'Aerobic base work plus upper-body endurance sets',
        goalTag: 'Conditioning (Aerobic Base + 12–15 reps)',
        exercises: [
          { name: 'Bench Press', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 95 : 40, targetUnit: unit, notes: 'Continuous muscular endurance, 12–15 reps' },
          { name: 'Zone 2 Stationary Cycling', targetSets: 1, targetReps: 20, targetWeight: 0, targetUnit: unit, notes: '20 min steady cadence @ 120–135 bpm aerobic zone' },
          { name: 'Incline Dumbbell Press', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 35 : 16, targetUnit: unit, notes: 'Short 60s rest periods to train lactate clearing' },
          { name: 'Lat Pulldown', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 100 : 45, targetUnit: unit, notes: 'Continuous muscular tension throughout stroke' },
          { name: 'Dumbbell Lateral Raise', targetSets: 3, targetReps: 15, targetWeight: isLbs ? 18 : 8, targetUnit: unit, notes: 'Full range of motion, strict deltoid burn' },
          { name: 'Front Plank (Seconds)', targetSets: 3, targetReps: 45, targetWeight: 0, targetUnit: unit, notes: '3 × 45s isometric core bracing' },
        ],
      },
      {
        id: 'builtin_lower_a',
        name: 'Conditioning & Lower Stamina',
        createdAt: '2026-01-01',
        description: 'Incline aerobic work plus posterior-chain and hamstring endurance',
        goalTag: 'Conditioning (Incline Walk + 12–15 reps)',
        exercises: [
          { name: 'Incline Treadmill Walk', targetSets: 1, targetReps: 15, targetWeight: 0, targetUnit: unit, notes: '15 min @ 10–12% incline, 4.5–5.0 km/h walking speed' },
          { name: 'Goblet Squat', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 45 : 20, targetUnit: unit, notes: 'Deep upright hip mobility and quad pump' },
          { name: 'Romanian Deadlift (RDL)', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 115 : 50, targetUnit: unit, notes: 'Posterior chain stretch and muscular endurance' },
          { name: 'Dumbbell Walking Lunge', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 25 : 12, targetUnit: unit, notes: '12 steps per leg with short 60s rest' },
          { name: 'Hanging Knee Raise', targetSets: 3, targetReps: 15, targetWeight: 0, targetUnit: unit, notes: 'Controlled pelvic tuck without swinging' },
        ],
      },
      {
        id: 'builtin_upper_b',
        name: 'Work Capacity & Intervals',
        createdAt: '2026-01-01',
        description: 'High-intensity interval conditioning',
        goalTag: 'Intervals & Circuits',
        exercises: [
          { name: 'Rowing Machine Intervals', targetSets: 8, targetReps: 1, targetWeight: 0, targetUnit: unit, notes: '8 rounds: 1 min hard sprint / 1 min easy paddle' },
          { name: 'Push-ups', targetSets: 3, targetReps: 15, targetWeight: 0, targetUnit: unit, notes: 'Chest-to-floor functional upper push capacity' },
          { name: 'Kettlebell Swings', targetSets: 4, targetReps: 20, targetWeight: isLbs ? 35 : 16, targetUnit: unit, notes: 'Explosive hip hinge endurance' },
          { name: 'Jump Rope Intervals', targetSets: 5, targetReps: 2, targetWeight: 0, targetUnit: unit, notes: '5 rounds of 2 min active work / 1 min rest' },
        ],
      },
      {
        id: 'builtin_lower_b',
        name: 'Total Body Flush & Carries',
        createdAt: '2026-01-01',
        description: 'Low-impact aerobic work plus grip and loaded carries',
        goalTag: 'Aerobic Flush & Carries',
        exercises: [
          { name: 'Zone 2 Stationary Cycling', targetSets: 1, targetReps: 15, targetWeight: 0, targetUnit: unit, notes: '15 min warm-up flush cadence' },
          { name: 'Dumbbell Bench Press', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 40 : 18, targetUnit: unit, notes: 'Moderate load, controlled eccentric' },
          { name: 'Single-Arm Dumbbell Row', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 45 : 20, targetUnit: unit, notes: 'Full lat stretch and upper back density' },
          { name: 'Bodyweight Squats', targetSets: 3, targetReps: 20, targetWeight: 0, targetUnit: unit, notes: 'Continuous tempo quad flushing' },
          { name: "Farmer's Walk", targetSets: 4, targetReps: 4, targetWeight: isLbs ? 50 : 24, targetUnit: unit, notes: '4 × 40m heavy carry for work capacity & grip' },
        ],
      },
    ];
  }

  if (goal === 'general_fitness') {
    return [
      {
        id: 'builtin_upper_a',
        name: 'Upper A',
        createdAt: '2026-01-01',
        description: 'Balanced athletic upper body routine for strength, mobility, and joint health',
        goalTag: 'Fitness (8–10 reps)',
        exercises: [
          { name: 'Bench Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 145 : 65, targetUnit: unit, notes: 'Compound upper push foundation' },
          { name: 'Barbell Row', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 120 : 55, targetUnit: unit, notes: 'Back posture and scapular control' },
          { name: 'Overhead Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 75 : 35, targetUnit: unit, notes: 'Vertical pressing and core stability' },
          { name: 'Lat Pulldown', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 110 : 50, targetUnit: unit, notes: 'Vertical pulling lat sweep' },
          { name: 'Dumbbell Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 25 : 12, targetUnit: unit, notes: 'Elbow flexion and joint longevity' },
        ],
      },
      {
        id: 'builtin_lower_a',
        name: 'Lower A',
        createdAt: '2026-01-01',
        description: 'Functional lower body strength and hinge fundamentals',
        goalTag: 'Fitness (8–10 reps)',
        exercises: [
          { name: 'Squat', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 185 : 85, targetUnit: unit, notes: 'Lower body foundation' },
          { name: 'Romanian Deadlift', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 155 : 70, targetUnit: unit, notes: 'Hamstring & glute hinge' },
          { name: 'Leg Press', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 310 : 140, targetUnit: unit, notes: 'Quad overload with back support' },
          { name: 'Calf Raise', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 100 : 45, targetUnit: unit, notes: 'Ankle stability and calf strength' },
          // General fitness without any core work was the old roster's
          // blind spot; a plank fits the "joint health" brief directly.
          { name: 'Front Plank (Seconds)', targetSets: 3, targetReps: 45, targetWeight: 0, targetUnit: unit, notes: '3 × 45s isometric core bracing' },
        ],
      },
      {
        id: 'builtin_upper_b',
        name: 'Upper B',
        createdAt: '2026-01-01',
        description: 'Balanced pressing, pulling, and deltoid stability',
        goalTag: 'Fitness (8–10 reps)',
        exercises: [
          { name: 'Incline Bench', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 120 : 55, targetUnit: unit, notes: 'Upper chest pressing angle' },
          { name: 'Pull-ups', targetSets: 3, targetReps: 8, targetWeight: 0, targetUnit: unit, notes: 'Bodyweight vertical pulling' },
          { name: 'Dumbbell Shoulder Press', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 40 : 18, targetUnit: unit, notes: 'Deltoid symmetry' },
          { name: 'Lateral Raise', targetSets: 3, targetReps: 12, targetWeight: isLbs ? 18 : 8, targetUnit: unit, notes: 'Side delt shoulder caps' },
          { name: 'Tricep Extension', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 50 : 22, targetUnit: unit, notes: 'Triceps lockout strength' },
        ],
      },
      {
        id: 'builtin_lower_b',
        name: 'Lower B',
        createdAt: '2026-01-01',
        description: 'Core posterior strength and unilateral stability',
        goalTag: 'Fitness (6–10 reps)',
        exercises: [
          { name: 'Deadlift', targetSets: 3, targetReps: 6, targetWeight: isLbs ? 230 : 105, targetUnit: unit, notes: 'Full body pull power' },
          { name: 'Front Squat', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 130 : 60, targetUnit: unit, notes: 'Quad and core integration' },
          { name: 'Bulgarian Split Squat', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 30 : 14, targetUnit: unit, notes: 'Unilateral leg balance' },
          { name: 'Hamstring Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 90 : 40, targetUnit: unit, notes: 'Isolated knee flexion' },
        ],
      },
    ];
  }

  // Default: 'build_muscle' (Hypertrophy with Double Progression model)
  return [
    {
      id: 'builtin_upper_a',
      name: 'Upper A',
      createdAt: '2026-01-01',
      description: 'Hypertrophy volume targeting chest, upper back, and arms with double progression',
      goalTag: 'Hypertrophy (8–12 reps)',
      exercises: [
        { name: 'Bench Press', targetSets: 4, targetReps: 8, targetWeight: isLbs ? 155 : 70, targetUnit: unit, notes: 'Double progression: 8–12 reps. Hit 12 reps on all sets before increasing load.' },
        { name: 'Barbell Row', targetSets: 4, targetReps: 8, targetWeight: isLbs ? 135 : 60, targetUnit: unit, notes: 'Double progression: 8–12 reps. Strict form, no body heave.' },
        { name: 'Overhead Press', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 90 : 40, targetUnit: unit, notes: 'Double progression: 8–12 reps. Tight core and glutes.' },
        { name: 'Lat Pulldown', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 120 : 55, targetUnit: unit, notes: 'Double progression: 10–14 reps. Deep lat stretch at top.' },
        { name: 'Dumbbell Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 30 : 14, targetUnit: unit, notes: 'Double progression: 10–14 reps. Supinate wrists at peak.' },
      ],
    },
    {
      id: 'builtin_lower_a',
      name: 'Lower A',
      createdAt: '2026-01-01',
      description: 'Quad and hamstring mass development with progressive double-progression volume',
      goalTag: 'Hypertrophy (8–12 reps)',
      exercises: [
        { name: 'Squat', targetSets: 4, targetReps: 8, targetWeight: isLbs ? 210 : 95, targetUnit: unit, notes: 'Double progression: 8–12 reps. Hit depth before adding weight.' },
        { name: 'Romanian Deadlift', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 175 : 80, targetUnit: unit, notes: 'Double progression: 8–12 reps. Deep hamstring stretch.' },
        { name: 'Leg Press', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 350 : 160, targetUnit: unit, notes: 'Double progression: 10–15 reps. High quad mechanical tension.' },
        { name: 'Calf Raise', targetSets: 4, targetReps: 12, targetWeight: isLbs ? 110 : 50, targetUnit: unit, notes: 'Double progression: 12–16 reps. Pause at bottom stretch.' },
      ],
    },
    {
      id: 'builtin_upper_b',
      name: 'Upper B',
      createdAt: '2026-01-01',
      description: 'Incline chest and lateral deltoid emphasis with vertical pulling',
      goalTag: 'Hypertrophy (8–12 reps)',
      exercises: [
        { name: 'Incline Bench', targetSets: 4, targetReps: 8, targetWeight: isLbs ? 135 : 60, targetUnit: unit, notes: 'Double progression: 8–12 reps. Upper chest focus.' },
        { name: 'Pull-ups', targetSets: 3, targetReps: 8, targetWeight: 0, targetUnit: unit, notes: 'Double progression: aim for 3×10 clean bodyweight reps.' },
        { name: 'Dumbbell Shoulder Press', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 45 : 22, targetUnit: unit, notes: 'Double progression: 8–12 reps. Smooth vertical drive.' },
        { name: 'Lateral Raise', targetSets: 4, targetReps: 12, targetWeight: isLbs ? 20 : 10, targetUnit: unit, notes: 'Double progression: 12–15 reps. Slight forward lean.' },
        { name: 'Tricep Extension', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 55 : 25, targetUnit: unit, notes: 'Double progression: 10–14 reps. Lock out long head.' },
      ],
    },
    {
      id: 'builtin_lower_b',
      name: 'Lower B',
      createdAt: '2026-01-01',
      description: 'Posterior chain density with unilateral quad hypertrophy',
      goalTag: 'Hypertrophy (8–12 reps)',
      exercises: [
        { name: 'Deadlift', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 255 : 115, targetUnit: unit, notes: 'Double progression: 6–10 reps. Crisp bar speed.' },
        { name: 'Front Squat', targetSets: 3, targetReps: 8, targetWeight: isLbs ? 145 : 65, targetUnit: unit, notes: 'Double progression: 8–12 reps. Upright torso.' },
        { name: 'Bulgarian Split Squat', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 35 : 16, targetUnit: unit, notes: 'Double progression: 8–12 reps per leg.' },
        { name: 'Hamstring Curl', targetSets: 3, targetReps: 10, targetWeight: isLbs ? 100 : 45, targetUnit: unit, notes: 'Double progression: 10–14 reps. Control eccentric.' },
        // The old hypertrophy roster trained no core at all; a hanging
        // knee raise closes that gap without another loaded hinge.
        { name: 'Hanging Knee Raise', targetSets: 3, targetReps: 15, targetWeight: 0, targetUnit: unit, notes: 'Controlled pelvic tuck without swinging' },
      ],
    },
  ];
}


/**
 * Apply an exercise-level difficulty rating to a workout exercise WITHOUT
 * overwriting per-set RPEs that were explicitly logged. Sets with no logged
 * RPE are backfilled with the rating; sets with a logged RPE keep it.
 * (Regression guard for the History "Avg RPE" corruption bug.)
 */
export function applyExerciseEffortRating(
  exercise: WorkoutExercise,
  rpe: number,
  label: 'easy' | 'good' | 'hard'
): WorkoutExercise {
  return {
    ...exercise,
    effortRating: { rpe, label },
    sets: exercise.sets.map((s) => (s.rpe === undefined ? { ...s, rpe } : s)),
  };
}

/**
 * FUNC-49: sanitize exercises entering the live screen (draft resume,
 * plan start). Infinity/negative/oversized values, invalid units and
 * bogus statuses never reach the UI; a blank name stays blank (the
 * screen shows its empty/untitled state — never a fabricated lift).
 */
export function sanitizeActiveWorkoutExercises(
  exercises: WorkoutExercise[] | null | undefined,
  userUnit: Unit = 'kg'
): WorkoutExercise[] {
  if (!Array.isArray(exercises)) return [];
  return exercises
    .filter((e) => e && typeof e === 'object')
    .map((e) => ({
      ...e,
      name: typeof e.name === 'string' ? e.name.trim() : '',
      sets: (Array.isArray(e.sets) ? e.sets : []).map((s) => {
        const unit: Unit = s.unit === 'lbs' || s.unit === 'kg' ? s.unit : userUnit;
        const rawWeight = finiteOrUndefined(s.weight);
        const done = isActiveSetCompleted(s);
        const prescribedUnit =
          s.prescribedUnit === 'lbs' || s.prescribedUnit === 'kg' ? s.prescribedUnit : undefined;
        const rawPrescribed = finiteOrUndefined(s.prescribedWeight);
        return {
          ...s,
          unit,
          weight: rawWeight === undefined ? undefined : clampWorkoutWeight(rawWeight, unit),
          reps: clampWorkoutReps(typeof s.reps === 'number' ? s.reps : parseInt(String(s.reps), 10) || 0),
          rpe: clampWorkoutRpe(s.rpe),
          completed: done,
          status: done
            ? ('completed' as const)
            : s.status === 'skipped'
              ? ('skipped' as const)
              : ('pending' as const),
          prescribedWeight:
            rawPrescribed === undefined
              ? undefined
              : clampWorkoutWeight(rawPrescribed, prescribedUnit ?? unit),
          prescribedReps:
            finiteOrUndefined(s.prescribedReps) === undefined
              ? undefined
              : clampWorkoutReps(s.prescribedReps as number),
          prescribedRpe: clampWorkoutRpe(s.prescribedRpe),
          prescribedUnit,
        };
      }),
    }));
}

/**
 * FUNC-47: rename/swap an exercise entry without falsifying history.
 * Completed/skipped sets stay under the OLD name (with plan/decision
 * IDs and pain attribution); pending sets move to the new name with
 * prescription + lineage IDs stripped. With no logged sets the entry
 * renames in place, still stripping IDs/prescription. Pain metadata
 * is dropped on a plain rename; a pain swap passes
 * `preservePainAttribution` so SAFETY-01 keeps locking the original.
 */
export function renameActiveExercise(
  exercises: WorkoutExercise[],
  idx: number,
  newName: string,
  opts?: { isBodyweight?: boolean; preservePainAttribution?: boolean }
): WorkoutExercise[] {
  const target = exercises[idx];
  const trimmed = newName.trim();
  if (!target || !trimmed || trimmed === target.name) return exercises;
  const isLogged = (s: WorkoutSet) => isActiveSetCompleted(s) || s.status === 'skipped';
  const logged = target.sets.filter(isLogged);
  const pending = target.sets.filter((s) => !isLogged(s));
  const targetIsBodyweight = opts?.isBodyweight ?? isBodyweightExercise(trimmed);
  const sourceIsBodyweight = isBodyweightExercise(target.name);
  const stripSet = (s: WorkoutSet): WorkoutSet => ({
    ...s,
    // BW→weighted: pending weight becomes UNSET, never a fabricated
    // default and never the bodyweight 0 / added load carried over
    // as if it were the weighted exercise's load (Phase 6 prefill
    // rule: previous set → last session → plan target → unset).
    // Weighted→BW zeroes; weighted→weighted keeps the typed load.
    weight: targetIsBodyweight ? 0 : sourceIsBodyweight ? undefined : s.weight,
    prescribedWeight: undefined,
    prescribedReps: undefined,
    prescribedRpe: undefined,
    prescribedUnit: undefined,
    appliedDecisionId: undefined,
  });
  const moved: WorkoutExercise = {
    ...target,
    name: trimmed,
    planExerciseId: undefined,
    appliedDecisionId: undefined,
    effortRating: undefined,
    reportsPain: opts?.preservePainAttribution ? target.reportsPain : undefined,
    painfulExerciseName: opts?.preservePainAttribution
      ? target.painfulExerciseName ?? target.name
      : undefined,
    athleteFlags: opts?.preservePainAttribution ? target.athleteFlags : undefined,
    sets: (pending.length > 0 ? pending : target.sets).map(stripSet),
  };
  if (logged.length === 0) {
    return exercises.map((ex, i) => (i === idx ? moved : ex));
  }
  const kept: WorkoutExercise = { ...target, sets: logged };
  return [
    ...exercises.slice(0, idx),
    kept,
    ...(pending.length > 0 ? [moved] : []),
    ...exercises.slice(idx + 1),
  ];
}
