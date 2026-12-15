import {
  WorkoutEntry,
  WorkoutExercise,
  WorkoutSet,
  TrainingDecision,
  TrainingDecisionReason,
  LifterExerciseProfile,
  LifterTwinProfile,
  RealWorldConstraint,
  LifterConfidenceTier,
  AthleteGoal,
  ATHLETE_GOAL_CONFIGS,
  DEFAULT_GOALS,
  isSetCompleted,
  isActiveSetCompleted,
} from './types';
import { getLocalTodayStr } from './formatters';
import {
  calculateOneRepMax,
  isMainCompoundLift,
  normalizeExerciseName,
  getEquipmentType,
  isBodyweightExercise,
  isDumbbellExercise,
} from './strength-standards';
import { kgToLbs, lbsToKg, convertWeight } from './units';

/**
 * Calculates within-session effort drift and rep drop across comparable working sets.
 */
export function calculateSetEffortDrift(sets: WorkoutSet[]): {
  rpeDriftTotal: number;
  rpeDriftPerSet: number;
  repDrop: number;
  hasEffortSpike: boolean;
  /** Mean of RECORDED RPEs only; 0 when none recorded (see hasRpeData). */
  averageRpe: number;
  /** FUNC-52: missing RPE is unknown — never fabricated as 8. */
  hasRpeData: boolean;
  withinSessionEffortTrend: 'low' | 'moderate' | 'high';
} {
  // FUNC-52: warm-ups are not effort evidence.
  const validSets = (sets || []).filter((s) => s.reps > 0 && !s.isWarmup);
  const recorded = validSets
    .map((s) => s.rpe)
    .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
  const hasRpeData = recorded.length > 0;
  const averageRpe = hasRpeData
    ? Math.round((recorded.reduce((a, b) => a + b, 0) / recorded.length) * 10) / 10
    : 0;
  const repDrop = validSets.length > 1
    ? Math.max(0, validSets[0].reps - validSets[validSets.length - 1].reps)
    : 0;
  if (validSets.length <= 1 || recorded.length <= 1) {
    const singleRpe = recorded[0];
    return {
      rpeDriftTotal: 0,
      rpeDriftPerSet: 0,
      repDrop,
      hasEffortSpike: singleRpe !== undefined && singleRpe >= 9.5,
      averageRpe,
      hasRpeData,
      withinSessionEffortTrend:
        singleRpe === undefined ? 'low' : singleRpe >= 9 ? 'high' : singleRpe >= 8 ? 'moderate' : 'low',
    };
  }
  const firstRpe = recorded[0];
  const lastRpe = recorded[recorded.length - 1];
  const rpeDriftTotal = Math.round((lastRpe - firstRpe) * 10) / 10;
  const rpeDriftPerSet = Math.round((rpeDriftTotal / (recorded.length - 1)) * 10) / 10;
  return {
    rpeDriftTotal,
    rpeDriftPerSet,
    repDrop,
    hasEffortSpike: lastRpe >= 9.5 || rpeDriftTotal >= 1.5,
    averageRpe,
    hasRpeData,
    withinSessionEffortTrend: rpeDriftPerSet > 0.4 ? 'high' : rpeDriftPerSet > 0.15 ? 'moderate' : 'low',
  };
}

/**
 * Normalized exercise-name equality (FE-03, audit-3): trim, case-fold,
 * collapse internal whitespace — and nothing looser. Variant lifts
 * ('Incline Bench Press' vs 'Bench Press') are different exercises
 * with different numbers; substring matching silently merged their
 * histories and inflated the base lift's chart and PR timeline.
 */
export function exerciseNamesEqual(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  return norm(a) === norm(b);
}

/**
 * Extracts and chronologically sorts past sessions for a specific exercise.
 *
 * Matching is exact-name (normalized equality via exerciseNamesEqual)
 * for ALL callers (FUNC-52): the old fuzzy substring default merged
 * variant lifts ('Incline Bench Press' into 'Bench Press') into the
 * previous-session / training-decision / profile lookups too, not
 * just the progress surfaces FE-03 fixed. opts.exact is kept for
 * call-site compatibility and no longer changes matching.
 */
export function getExerciseHistorySessions(
  exerciseName: string,
  workouts: WorkoutEntry[],
  userUnit: 'kg' | 'lbs' = 'kg',
  opts?: { exact?: boolean }
): {
  date: string;
  sets: WorkoutSet[];
  bestWeight: number;
  bestReps: number;
  bestE1RM: number;
  totalVolume: number;
  fatigue: ReturnType<typeof calculateSetEffortDrift>;
}[] {
  if (!exerciseName || !workouts || workouts.length === 0) return [];

  const history: {
    date: string;
    sets: WorkoutSet[];
    bestWeight: number;
    bestReps: number;
    bestE1RM: number;
    totalVolume: number;
    fatigue: ReturnType<typeof calculateSetEffortDrift>;
  }[] = [];

  // Sort workouts oldest first for longitudinal progression analysis
  const sorted = [...workouts].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
  );

  for (const w of sorted) {
    // FUNC-52: exact-name matching for ALL callers (opts.exact kept
    // for compatibility) — fuzzy substring merged variant lifts.
    const match = w.exercises.find((e) => exerciseNamesEqual(e.name, exerciseName));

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

      let bestWeight = 0;
      let bestReps = 0;
      let bestE1RM = 0;
      let totalVolume = 0;

      const weightedSets = validSets.filter(
        (s) => typeof s.weight === 'number' && Number.isFinite(s.weight)
      );

      for (const s of weightedSets) {
        const wNorm = s.weight!;
        const e1rm = calculateOneRepMax(wNorm, s.reps);
        totalVolume += wNorm * s.reps;
        if (e1rm > bestE1RM) {
          bestE1RM = Math.round(e1rm * 10) / 10;
          bestWeight = wNorm;
          bestReps = s.reps;
        }
      }

      if (weightedSets.length === 0) {
        const topRepSet = validSets.reduce(
          (prev, curr) => (curr.reps >= prev.reps ? curr : prev),
          validSets[0]
        );
        bestReps = topRepSet.reps;
      }

      history.push({
        date: w.date,
        sets: validSets,
        bestWeight,
        bestReps,
        bestE1RM,
        totalVolume: Math.round(totalVolume),
        fatigue: calculateSetEffortDrift(validSets),
      });
    }
  }

  return history;
}

/**
 * Determines feature-specific confidence tier based on verified comparable exposures.
 */
export function getConfidenceTier(evidenceCount: number): LifterConfidenceTier {
  if (evidenceCount >= 20) return 'high_confidence';
  if (evidenceCount >= 10) return 'established';
  if (evidenceCount >= 5) return 'early_signal';
  return 'calibrating';
}

/**
 * Generates an auditable training prescription decision with prediction tracking.
 */
export function generateTrainingDecision(
  exerciseName: string,
  workouts: WorkoutEntry[],
  userUnit: 'kg' | 'lbs' = 'kg',
  targetRpe: number = 8.0,
  goals?: AthleteGoal[]
): TrainingDecision | null {
  const history = getExerciseHistorySessions(exerciseName, workouts, userUnit);
  if (history.length === 0) return null;

  const isBW = isBodyweightExercise(exerciseName);
  const lastSession = history[history.length - 1];
  const hasMeasuredLoad = lastSession.sets.some((s) => typeof s.weight === 'number' && Number.isFinite(s.weight));
  if (!isBW && !hasMeasuredLoad) return null;

  const activeGoals: AthleteGoal[] = goals && goals.length > 0 ? goals : DEFAULT_GOALS;
  const hasStrength = activeGoals.includes('get_stronger');
  const hasMuscle = activeGoals.includes('build_muscle');
  const hasFatLoss = activeGoals.includes('lose_fat');
  const hasStamina = activeGoals.includes('stamina');
  const isPowerbuilding = hasStrength && hasMuscle;
  const goalsLabel = activeGoals.map((g) => ATHLETE_GOAL_CONFIGS[g]?.label || g).join(' + ');

  const evidenceCount = history.length;
  const lastSets = lastSession.sets;
  const lastWeight = lastSession.bestWeight;
  const lastReps = lastSession.bestReps;
  const lastSetsCount = lastSets.length;
  const effort = lastSession.fatigue;

  const todayStr = getLocalTodayStr(); // DI-10: local day key, not UTC
  const increment = userUnit === 'lbs' ? 5 : 2.5;

  const confidenceTier = getConfidenceTier(evidenceCount);
  const confidence =
    confidenceTier === 'high_confidence'
      ? 'high'
      : confidenceTier === 'established'
      ? 'established'
      : confidenceTier === 'early_signal'
      ? 'early_signal'
      : 'calibrating';

  // ── CASE A: Exceeded Target RPE / Elevated Effort Drift ─────────────────────
  if (effort.hasEffortSpike || (effort.hasRpeData && effort.averageRpe >= 9.2)) {
    const reduction = Math.max(increment, Math.round((lastWeight * 0.035) / increment) * increment);
    // FUNC-18: a fatigue REDUCTION must never prescribe more than the
    // last load. The old barbell floor (20kg/45lbs) applied to every
    // exercise: lateral raise 5kg -> 20kg, pull-ups 0 -> +20kg. The
    // empty-bar floor now applies only to barbell work already at or
    // above bar weight; everything else floors at 0.
    const barWeight = userUnit === 'kg' ? 20 : 45;
    const reduced = lastWeight - reduction;
    const safeWeight =
      String(getEquipmentType(exerciseName)).toLowerCase() === 'barbell' && lastWeight >= barWeight
        ? Math.max(barWeight, reduced)
        : Math.min(lastWeight, Math.max(0, reduced));
    const delta = Math.round((safeWeight - lastWeight) * 10) / 10;
    // FUNC-17: deltaKg is true kilograms; delta stays in userUnit for
    // the explanation text.
    const deltaKg = Math.round(convertWeight(delta, userUnit, 'kg') * 10) / 10;
    const deltaPercent = Math.round((delta / Math.max(1, lastWeight)) * 1000) / 10;

    const deficitNote = hasFatLoss
      ? ` Under your active goal of Fat Loss, managing systemic fatigue is vital.`
      : '';

    return {
      id: `decision_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      exerciseName,
      date: todayStr,
      unit: userUnit,
      programIntent: 'readiness_adaptation',
      previousPerformance: {
        weight: lastWeight,
        reps: lastReps,
        rpe: effort.hasRpeData ? effort.averageRpe : undefined,
        sets: lastSetsCount,
      },
      nextPrescription: {
        weight: safeWeight,
        reps: lastReps,
        targetRpe: 8.0,
        sets: Math.min(3, lastSetsCount),
      },
      expectedRpe: 8.0,
      reasonType: 'exceeded_rpe',
      headline: 'Target RPE Exceeded — Load Adjusted',
      explanation: `In your previous session (${lastSession.date}), effort spiked to RPE ${effort.averageRpe} with a within-session drift of +${effort.rpeDriftPerSet} RPE/set.${deficitNote} Load is adjusted by ${delta}${userUnit} (${deltaPercent}%) to restore clean bar velocity at target RPE 8.0 across comparable exposures.`,
      deltaKg,
      deltaPercent,
      confidence,
      evidenceCount,
      status: 'pending',
      timestamp: new Date().toISOString(),
    };
  }

  // ── CASE B: Missed Reps (Rep drop-off) ───────────────────────────────────────
  if (effort.repDrop >= 2 || (lastSets.length >= 2 && lastSets[lastSets.length - 1].reps <= 3 && lastReps >= 6)) {
    const holdWeight = lastWeight;
    const isHypertrophyFocus = hasMuscle && !hasStrength;

    return {
      id: `decision_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      exerciseName,
      date: todayStr,
      unit: userUnit,
      programIntent: isHypertrophyFocus ? 'hypertrophy' : 'technique',
      previousPerformance: {
        weight: lastWeight,
        reps: lastReps,
        rpe: effort.hasRpeData ? effort.averageRpe : undefined,
        sets: lastSetsCount,
      },
      nextPrescription: {
        weight: holdWeight,
        reps: lastReps,
        targetRpe: 8.0,
        sets: lastSetsCount,
      },
      expectedRpe: 8.0,
      reasonType: 'missed_reps',
      headline: isHypertrophyFocus ? 'Volume Consolidation (Hypertrophy)' : 'Rep Drop Detected — Volume Consolidation',
      explanation: `Reps dropped across later sets in your last exposure (${lastSets[0].reps} → ${lastSets[lastSets.length - 1].reps}). Load is held at ${holdWeight}${userUnit} to consolidate repeatable technical execution and quality mechanical tension across all working sets.`,
      deltaKg: 0,
      deltaPercent: 0,
      confidence,
      evidenceCount,
      status: 'pending',
      timestamp: new Date().toISOString(),
    };
  }

  // ── CASE C: Positive Overload (Reserve confirmed) ───────────────────────────
  const allSetsClean = lastSets.every((s) => typeof s.rpe === 'number' && s.rpe <= 8.0 && s.reps >= 4);
  if (allSetsClean || (evidenceCount >= 2 && effort.hasRpeData && effort.averageRpe <= 8.0)) {
    const nextWeight = lastWeight + increment;
    // FUNC-17: deltaKg is true kilograms (increment is in userUnit).
    const deltaKg = Math.round(convertWeight(increment, userUnit, 'kg') * 10) / 10;
    const deltaPercent = Math.round((increment / Math.max(1, lastWeight)) * 1000) / 10;

    // Reps & sets targets tailored to athlete's active goals
    let targetRepPrescription = Math.max(4, lastReps - 1);
    let targetSetsPrescription = lastSetsCount;
    let intent: 'progressive_overload' | 'strength' | 'hypertrophy' = 'progressive_overload';

    if (isPowerbuilding) {
      targetRepPrescription = Math.max(4, Math.min(6, lastReps - 1));
      targetSetsPrescription = Math.min(4, Math.max(3, lastSetsCount));
      intent = 'progressive_overload';
    } else if (hasStrength) {
      targetRepPrescription = Math.max(3, Math.min(5, lastReps - 1));
      targetSetsPrescription = Math.min(4, Math.max(3, lastSetsCount));
      intent = 'strength';
    } else if (hasMuscle) {
      targetRepPrescription = Math.max(8, Math.min(12, lastReps - 1));
      targetSetsPrescription = Math.min(4, Math.max(3, lastSetsCount));
      intent = 'hypertrophy';
    } else if (hasStamina) {
      targetRepPrescription = Math.max(12, Math.min(15, lastReps - 1));
      targetSetsPrescription = lastSetsCount;
      intent = 'progressive_overload';
    } else if (hasFatLoss) {
      targetRepPrescription = Math.max(5, Math.min(8, lastReps - 1));
      targetSetsPrescription = Math.min(3, lastSetsCount); // Capped to avoid excess fatigue in deficit
      intent = 'strength';
    }

    const headline = isPowerbuilding
      ? `Powerbuilding Overload Prescribed (+${increment} ${userUnit})`
      : hasMuscle && !hasStrength
      ? `Hypertrophy Overload Prescribed (+${increment} ${userUnit})`
      : hasStrength
      ? `Strength Overload Prescribed (+${increment} ${userUnit})`
      : hasFatLoss
      ? `Tension-Sparing Overload Prescribed (+${increment} ${userUnit})`
      : hasStamina
      ? `Work Capacity Overload Prescribed (+${increment} ${userUnit})`
      : `Progressive Overload Prescribed (+${increment} ${userUnit})`;

    let goalExplanation = `All working sets on ${lastSession.date} were completed with reserve (average RPE ${effort.averageRpe} ≤ 8.0). Progressive overload of +${increment}${userUnit} (+${deltaPercent}%) is recommended, targeting ${targetRepPrescription} reps tailored to your ${goalsLabel} focus.`;
    if (hasStrength && !isPowerbuilding) {
      goalExplanation = `All working sets on ${lastSession.date} were completed with clean bar velocity (average RPE ${effort.averageRpe} ≤ 8.0). Adding +${increment}${userUnit} (+${deltaPercent}%) targeting ${targetRepPrescription} reps drives high-threshold motor unit recruitment and peak neurological strength adaptation.`;
    } else if (hasMuscle && !hasStrength) {
      goalExplanation = `Working sets on ${lastSession.date} were completed with reserve (average RPE ${effort.averageRpe} ≤ 8.0). Overloading with +${increment}${userUnit} (+${deltaPercent}%) targeting ${targetRepPrescription} reps delivers the progressive mechanical tension needed for sustained myofibrillar hypertrophy.`;
    } else if (hasFatLoss) {
      goalExplanation = `Sets completed with solid technical reserve (average RPE ${effort.averageRpe} ≤ 8.0). Progressive overload of +${increment}${userUnit} (+${deltaPercent}%) targeting ${targetRepPrescription} reps maintains high contractile tension to signal muscle retention while in a caloric deficit.`;
    } else if (hasStamina) {
      goalExplanation = `Endurance threshold was maintained cleanly (average RPE ${effort.averageRpe} ≤ 8.0). Incrementing load by +${increment}${userUnit} (+${deltaPercent}%) for ${targetRepPrescription} reps builds muscular stamina and expands your lactate threshold under load.`;
    }

    return {
      id: `decision_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      exerciseName,
      date: todayStr,
      unit: userUnit,
      programIntent: intent,
      previousPerformance: {
        weight: lastWeight,
        reps: lastReps,
        rpe: effort.hasRpeData ? effort.averageRpe : undefined,
        sets: lastSetsCount,
      },
      nextPrescription: {
        weight: nextWeight,
        reps: targetRepPrescription,
        targetRpe: 8.0,
        sets: targetSetsPrescription,
      },
      expectedRpe: 8.0,
      reasonType: 'progressive_overload',
      headline,
      explanation: goalExplanation,
      deltaKg,
      deltaPercent,
      confidence,
      evidenceCount,
      status: 'pending',
      timestamp: new Date().toISOString(),
    };
  }

  // ── CASE D: Baseline Progression (+1 Rep Target) ───────────────────────────
  const isHyper = hasMuscle && !hasStrength;

  let caseDExplanation = `Your performance on ${lastWeight}${userUnit} is calibrated. Today's target is pushing for +1 rep on your top set (${lastReps} → ${lastReps + 1} reps) while maintaining RPE ≤ 8.5, building work capacity for your ${goalsLabel} goal.`;
  if (hasStrength && !isPowerbuilding) {
    caseDExplanation = `Your previous top set was ${lastWeight}${userUnit} × ${lastReps}. Pushing for +1 rep (${lastReps} → ${lastReps + 1} reps) today demonstrates repeatable bar control before stepping up to the next weight milestone.`;
  } else if (hasMuscle && !hasStrength) {
    caseDExplanation = `Target +1 rep volume overload (${lastReps} → ${lastReps + 1} reps) at ${lastWeight}${userUnit}. Squeezing out one more high-quality rep near failure accumulates effective hypertrophic volume with zero joint penalty.`;
  } else if (hasFatLoss) {
    caseDExplanation = `Hold ${lastWeight}${userUnit} and aim for +1 clean rep (${lastReps} → ${lastReps + 1} reps). Controlled volume progression preserves contractile tissue without generating excessive systemic fatigue.`;
  } else if (hasStamina) {
    caseDExplanation = `Maintain ${lastWeight}${userUnit} and push the set ceiling by +1 rep (${lastReps} → ${lastReps + 1} reps) to condition your muscular endurance and aerobic recovery.`;
  }

  return {
    id: `decision_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    exerciseName,
    date: todayStr,
    unit: userUnit,
    programIntent: isHyper ? 'hypertrophy' : 'strength',
    previousPerformance: {
      weight: lastWeight,
      reps: lastReps,
      rpe: effort.hasRpeData ? effort.averageRpe : undefined,
      sets: lastSetsCount,
    },
    nextPrescription: {
      weight: lastWeight,
      reps: lastReps + 1,
      targetRpe: 8.5,
      sets: lastSetsCount,
    },
    expectedRpe: 8.5,
    reasonType: 'fatigue_hold',
    headline: `Target +1 Rep Overload (${lastReps} → ${lastReps + 1})`,
    explanation: caseDExplanation,
    deltaKg: 0,
    deltaPercent: 0,
    confidence,
    evidenceCount,
    status: 'pending',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Builds the empirical Lifter Training Response Profile grounded in verified gym exposures.
 */
export function generateLifterTwinProfile(
  workouts: WorkoutEntry[],
  userUnit: 'kg' | 'lbs' = 'kg'
): LifterTwinProfile {
  const profile: LifterTwinProfile = {
    totalAnalyzedExposures: 0,
    exercises: {},
    lastUpdated: new Date().toISOString(),
  };

  if (!workouts || workouts.length === 0) return profile;

  // Track all unique exercise names. Rows can arrive partial
  // (imports, archives, sync pulls): a workout without an
  // exercises array — or an exercise without sets — contributes
  // no names instead of throwing. (§26 gate fallout: the refresh
  // subscription now derives its gate from profile presence, so
  // this runs for every profile-holding state, partial rows
  // included.)
  const exerciseNames = new Set<string>();
  for (const w of workouts) {
    for (const e of w.exercises ?? []) {
      if (e.name && (e.sets ?? []).some((s) => s.reps > 0)) {
        exerciseNames.add(e.name.trim());
      }
    }
  }

  let totalExposuresCount = 0;

  for (const name of exerciseNames) {
    const history = getExerciseHistorySessions(name, workouts, userUnit);
    if (history.length === 0) continue;

    totalExposuresCount += history.length;
    const evidenceCount = history.length;
    const confidenceTier = getConfidenceTier(evidenceCount);

    // 1. Best-Supported Rep Range (Evidence statement where top-set performance was most consistent)
    const sortedByE1RM = [...history].sort((a, b) => b.bestE1RM - a.bestE1RM);
    const topSessions = sortedByE1RM.slice(0, Math.min(3, sortedByE1RM.length));
    const avgBestReps = Math.round(
      topSessions.reduce((sum, s) => sum + s.bestReps, 0) / topSessions.length
    );
    const minRepRange = Math.max(3, avgBestReps - 1);
    const maxRepRange = Math.max(minRepRange + 2, avgBestReps + 1);

    // 2. Within-Session Effort Drift
    const avgRpeDrift =
      history.reduce((sum, s) => sum + s.fatigue.rpeDriftPerSet, 0) / history.length;
    const cleanDrift = Math.round(avgRpeDrift * 10) / 10;
    const withinSessionEffortDrift: 'low' | 'moderate' | 'high' =
      cleanDrift > 0.4 ? 'high' : cleanDrift > 0.15 ? 'moderate' : 'low';

    // 3. Observed Successful Recovery Interval (Days between sessions)
    let avgDaysBetween = 3;
    if (history.length >= 2) {
      const dayDiffs: number[] = [];
      for (let i = 1; i < history.length; i++) {
        const d1 = new Date(history[i - 1].date).getTime();
        const d2 = new Date(history[i].date).getTime();
        const diffDays = Math.round(Math.abs(d2 - d1) / (1000 * 60 * 60 * 24));
        if (diffDays >= 1 && diffDays <= 14) {
          dayDiffs.push(diffDays);
        }
      }
      if (dayDiffs.length > 0) {
        avgDaysBetween = Math.round(dayDiffs.reduce((a, b) => a + b, 0) / dayDiffs.length);
      }
    }

    const minRecoveryDays = Math.max(2, avgDaysBetween - 1);
    const maxRecoveryDays = Math.max(minRecoveryDays + 1, avgDaysBetween + 1);

    // 4. Observed Frequency Range (No fake decimals)
    const minWeeklyFreq = Math.max(1, Math.floor(7 / Math.max(3, maxRecoveryDays)));
    const maxWeeklyFreq = Math.max(minWeeklyFreq, Math.min(3, Math.ceil(7 / Math.max(2, minRecoveryDays))));

    // 5. e1RM Trend (FUNC-93: <3 sessions = insufficient data,
    // never a fabricated "rising")
    let e1RMTrend: 'rising' | 'stable' | 'fatigued' | 'insufficient_data' = 'insufficient_data';
    if (history.length >= 3) {
      const recent = history.slice(-3);
      const recentAvg = recent.reduce((sum, s) => sum + s.bestE1RM, 0) / 3;
      const initialAvg = history.slice(0, 3).reduce((sum, s) => sum + s.bestE1RM, 0) / 3;
      if (recentAvg > initialAvg * 1.02) {
        e1RMTrend = 'rising';
      } else if (recentAvg < initialAvg * 0.97) {
        e1RMTrend = 'fatigued';
      } else {
        e1RMTrend = 'stable';
      }
    }

    // 6. Grounded Empirical Observations
    const observations: string[] = [];

    if (evidenceCount >= 5) {
      observations.push(
        `${minRepRange}–${maxRepRange} reps produced your most consistent top-set performance across ${evidenceCount} comparable exposures.`
      );
      observations.push(
        `Within-session effort drift averages ${cleanDrift >= 0 ? `+${cleanDrift}` : cleanDrift} RPE/set across working sets (${withinSessionEffortDrift} effort drift).`
      );
      observations.push(
        `Performance has been most consistent when heavy exposures are separated by ${minRecoveryDays}–${maxRecoveryDays} days.`
      );
      observations.push(
        `Observed training frequency: ${minWeeklyFreq === maxWeeklyFreq ? `${minWeeklyFreq}×` : `${minWeeklyFreq}–${maxWeeklyFreq}×`} / week.`
      );
    } else {
      observations.push(
        `Calibrating baseline: ${evidenceCount} of 5 comparable sessions recorded. Log ${5 - evidenceCount} more session(s) to verify individual response patterns.`
      );
    }

    profile.exercises[name] = {
      exerciseName: name,
      evidenceCount,
      confidenceTier,
      calibrationStatus: evidenceCount >= 10 ? 'calibrated' : evidenceCount >= 5 ? 'early_trend' : 'calibrating',
      bestSupportedRepRange: { min: minRepRange, max: maxRepRange },
      optimalRepRange: { min: minRepRange, max: maxRepRange },
      targetRpeRange: { min: 7.5, max: 8.5 },
      withinSessionEffortDrift,
      fatigueSensitivity: withinSessionEffortDrift,
      rpeDriftPerSet: cleanDrift,
      observedWeeklyFrequencyRange: { min: minWeeklyFreq, max: maxWeeklyFreq },
      recommendedWeeklyFrequency: maxWeeklyFreq,
      // FUNC-93: the field is Kg — a 5 lb step is 2.3 kg, not 5.
      bestProgressionStepKg: userUnit === 'lbs' ? Math.round(lbsToKg(5) * 10) / 10 : 2.5,
      observedRecoveryIntervalDays: { min: minRecoveryDays, max: maxRecoveryDays },
      recoveryDaysNeeded: avgDaysBetween,
      e1RMTrend,
      observations,
    };
  }

  profile.totalAnalyzedExposures = totalExposuresCount;
  return profile;
}

/**
 * Stimulus-Preserving Substitution Dictionary:
 * Matches movement patterns & target effort brackets WITHOUT fake numerical load multipliers.
 */
export interface StimulusPreservingSwap {
  target: string;
  targetSets: number;
  targetReps: number;
  targetRpe: number;
  stimulusReason: string;
}

export const STIMULUS_PRESERVING_SWAPS: Record<string, StimulusPreservingSwap[]> = {
  'Bench Press': [
    { target: 'Dumbbell Press', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Preserves horizontal chest press stimulus; athlete selects dumbbell load to hit target RPE 8' },
    { target: 'Chest Press Machine', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'High stability machine compound press when bench station is occupied' },
    { target: 'Dips', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Bodyweight or weighted compound push preserving pectoral and tricep stimulus' },
    { target: 'Push-ups', targetSets: 3, targetReps: 15, targetRpe: 8, stimulusReason: 'Bodyweight horizontal pressing alternative without requiring equipment' },
  ],
  'Incline Bench': [
    { target: 'Incline Dumbbell Press', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Independent arm movement with deep stretch on clavicular fibers' },
    { target: 'Barbell Bench Press', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Compound bilateral pressing overload' },
    { target: 'Chest Press Machine', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Safe, stable upper chest path' },
  ],
  'Dumbbell Press': [
    { target: 'Barbell Bench Press', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Bilateral heavy compound chest driver' },
    { target: 'Incline Dumbbell Press', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Upper chest emphasis with dumbbell stretch' },
    { target: 'Dips', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Bodyweight compound push builder' },
  ],
  'Squat': [
    { target: 'Leg Press', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Preserves quad mechanical tension without axial spine loading; select machine pin load to match RPE 8' },
    { target: 'Hack Squat', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Deep quad knee flexion with fixed lumbar support' },
    { target: 'Front Squat', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Barbell quad driver with upright torso mechanics' },
    { target: 'Goblet Squat', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Preserves knee flexion and quad stimulus when rack is unavailable' },
  ],
  'Leg Press': [
    { target: 'Hack Squat', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Continuous quad tension with lumbar support' },
    { target: 'Barbell Squat', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Full systemic leg & core driver' },
    { target: 'Bulgarian Split Squat', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Unilateral quad and glute focus' },
  ],
  'Deadlift': [
    { target: 'Romanian Deadlift', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Preserves hip hinge and posterior chain recruitment with reduced systemic fatigue' },
    { target: 'Trap Bar Deadlift', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Lower lumbar shear with great quad and trap drive' },
    { target: 'Barbell Row', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Preserves spinal erector bracing and posterior back tension' },
  ],
  'Romanian Deadlift': [
    { target: 'Dumbbell Romanian Deadlift', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Natural hip hinge with dumbbell positioning' },
    { target: 'Seated Leg Curl', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Isolated knee flexion hamstring work' },
    { target: 'Good Mornings', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Posterior chain hip hinge loading' },
  ],
  'Barbell Row': [
    { target: 'Dumbbell Row', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Preserves lat and upper back stimulus without lower back fatigue' },
    { target: 'Lat Pulldown', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Preserves vertical pulling volume when row station is busy' },
    { target: 'Cable Seated Row', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Smooth cable resistance across full range of motion' },
  ],
  'Pull-ups': [
    { target: 'Lat Pulldown', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Vertical pulling volume with micro-adjustable resistance' },
    { target: 'Underhand Chin-ups', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Higher bicep leverage vertical pull' },
    { target: 'Straight Arm Pulldown', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Pure lat isolation without arm fatigue' },
  ],
  'Lat Pulldown': [
    { target: 'Pull-ups', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Bodyweight vertical pulling gold standard' },
    { target: 'Underhand Cable Pulldown', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Closer grip targeting lower lat fibers' },
    { target: 'Cable Seated Row', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Horizontal pulling volume when pulldown tower is busy' },
  ],
  'Overhead Press': [
    { target: 'Dumbbell Shoulder Press', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Preserves vertical pressing stimulus; athlete selects dumbbell weight to hit target RPE 8' },
    { target: 'Arnold Press', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Full 3D deltoid rotation and hypertrophy stimulus' },
    { target: 'Machine Shoulder Press', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Stable overhead burnout without core stabilization fatigue' },
  ],
  'Dumbbell Shoulder Press': [
    { target: 'Barbell Overhead Press', targetSets: 3, targetReps: 6, targetRpe: 8, stimulusReason: 'Heavy bilateral strength builder' },
    { target: 'Machine Shoulder Press', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Fixed deltoid path' },
    { target: 'Dumbbell Lateral Raise', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Direct side deltoid hypertrophy' },
  ],
  'Dumbbell Curl': [
    { target: 'Incline Dumbbell Curl', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Maximum stretch on long head of biceps' },
    { target: 'Barbell Bicep Curl', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Heavy bilateral overload' },
    { target: 'Hammer Curl', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Brachialis and forearm thickness focus' },
  ],
  'Tricep Pushdown': [
    { target: 'Overhead Cable Tricep Extension', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Long head tricep stretch' },
    { target: 'Skull Crushers', targetSets: 3, targetReps: 10, targetRpe: 8, stimulusReason: 'Heavy compound tricep builder' },
    { target: 'Dips', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Compound tricep press with bodyweight' },
  ],
  'Dips': [
    { target: 'Close Grip Bench', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Heavy tricep compound pressing' },
    { target: 'Tricep Pushdown', targetSets: 3, targetReps: 12, targetRpe: 8, stimulusReason: 'Isolated cable elbow extension' },
    { target: 'Dumbbell Press', targetSets: 3, targetReps: 8, targetRpe: 8, stimulusReason: 'Chest & tricep pressing' },
  ],
};

export function getStimulusPreservingSwaps(exerciseName: string): StimulusPreservingSwap[] {
  if (!exerciseName) return [];
  const norm = normalizeExerciseName(exerciseName);

  if (STIMULUS_PRESERVING_SWAPS[norm]) {
    return STIMULUS_PRESERVING_SWAPS[norm];
  }

  const lower = exerciseName.trim().toLowerCase();
  for (const [key, swaps] of Object.entries(STIMULUS_PRESERVING_SWAPS)) {
    if (key.toLowerCase() === lower || lower.includes(key.toLowerCase()) || key.toLowerCase().includes(lower)) {
      return swaps;
    }
  }

  // No authored entry for this lift: return NO swaps rather than
  // invented placeholder names. The generic fallbacks used to return
  // targets literally named 'Dumbbell alternative' / 'Machine
  // alternative' / 'Barbell equivalent' / 'Cable variation', and
  // detectStalls took swaps[0] as a plateau variation — so a
  // placeholder was written into real plans as an exercise (coach
  // sim, staller Upper B). "No known swap" is honest; a fake exercise
  // name is not. Callers treat [] as "no suggestion available".
  return [];
}

/**
 * FUNC-53: honest session-duration estimate for Adapt — per set ~45s
 * work + rest (heavy compounds 180s, accessories 90s), 60s between
 * exercises. No floor: a 2-set session estimates short.
 */
export function estimateAdaptedMinutes(exercises: WorkoutExercise[]): number {
  const list = (exercises || []).filter((e) => e && (e.sets?.length ?? 0) > 0);
  if (list.length === 0) return 0;
  let seconds = 0;
  for (const ex of list) {
    const restSec = isMainCompoundLift(ex.name) ? 180 : 90;
    seconds += ex.sets.length * (45 + restSec);
  }
  seconds += Math.max(0, list.length - 1) * 60;
  return Math.round(seconds / 60);
}

/**
 * Real-world constraint adaptation engine:
 * Adapts workout session when life happens (time short, equipment busy, low readiness),
 * preserving training intent without fake biomechanical load conversions.
 * FUNC-53: reports the ACTUAL estimate after trimming (never claims a
 * limit it missed), timeSaved is the real estimate delta (no floor),
 * and `changed` lets the UI toast honestly when nothing adapted.
 */
export function adaptWorkoutForConstraints(
  exercises: WorkoutExercise[],
  constraint: RealWorldConstraint,
  userUnit: 'kg' | 'lbs' = 'kg'
): {
  adaptedExercises: WorkoutExercise[];
  changesSummary: string[];
  timeSavedMinutes: number;
  changed: boolean;
  estimatedMinutes: number;
} {
  const beforeMinutes = estimateAdaptedMinutes(exercises || []);
  if (!exercises || exercises.length === 0) {
    return { adaptedExercises: [], changesSummary: [], timeSavedMinutes: 0, changed: false, estimatedMinutes: 0 };
  }

  const adapted: WorkoutExercise[] = JSON.parse(JSON.stringify(exercises));
  const changesSummary: string[] = [];

  const isLogged = (s: WorkoutSet) => isActiveSetCompleted(s) || s.status === 'skipped';
  const finish = () => {
    const estimatedMinutes = estimateAdaptedMinutes(adapted);
    return {
      adaptedExercises: adapted,
      changesSummary,
      timeSavedMinutes: Math.max(0, beforeMinutes - estimatedMinutes),
      changed: JSON.stringify(adapted) !== JSON.stringify(exercises),
      estimatedMinutes,
    };
  };

  // ── 1. TIME CONSTRAINT ─────────────────────────────────────────────────────
  if (constraint.type === 'time') {
    const limit = Math.max(5, Math.floor(constraint.availableMinutes || 45));
    // Trim pending sets from the lowest-priority end (last exercise,
    // last pending set) until the estimate fits or every exercise is
    // at its floor (primary 2 sets total, accessories 1) / only
    // logged work remains. Logged sets never trim. The floor is a
    // TOTAL-set floor for every exercise: the primary's pending sets
    // trim too once logged sets already meet the floor (keeping 2
    // pending regardless left the estimate above the limit while the
    // summary claimed nothing more could be trimmed).
    let guard = 0;
    while (estimateAdaptedMinutes(adapted) > limit && guard++ < 500) {
      let trimmed = false;
      for (let i = adapted.length - 1; i >= 0; i--) {
        const sets = adapted[i].sets;
        const pendingIdx = sets.map((s, idx) => ({ s, idx })).filter(({ s }) => !isLogged(s));
        const minKeep = i === 0 ? 2 : 1;
        if (pendingIdx.length > 0 && sets.length > minKeep) {
          adapted[i].sets = sets.filter((_, idx) => idx !== pendingIdx[pendingIdx.length - 1].idx);
          trimmed = true;
          break;
        }
      }
      if (!trimmed) {
        // Drop a whole trailing accessory with no logged work.
        const last = adapted[adapted.length - 1];
        if (adapted.length > 1 && last && !last.sets.some(isLogged)) {
          adapted.pop();
          changesSummary.push(`Dropped accessory (${last.name}) to protect core compound volume`);
          continue;
        }
        break;
      }
    }
    const est = estimateAdaptedMinutes(adapted);
    if (est <= limit) {
      changesSummary.push(`Session adjusted to fit within ~${limit}m (estimated ~${est}m)`);
    } else {
      changesSummary.push(
        `Trimmed to the minimum session — estimated ~${est}m, still above your ${limit}m limit`
      );
    }
    return finish();
  }

  // ── 2. EQUIPMENT OCCUPIED / UNAVAILABLE ─────────────────────────────────────
  if (constraint.type === 'equipment') {
    const targetExName = constraint.targetExerciseName || adapted[0]?.name;
    const substituteName = constraint.substituteExerciseName;
    const exIndex = adapted.findIndex(
      (e) => e.name.toLowerCase() === (targetExName || '').toLowerCase()
    );
    if (exIndex === -1) {
      // FUNC-53: unknown target — say so, change nothing.
      changesSummary.push(`"${targetExName}" is not in this workout — nothing changed`);
      return finish();
    }
    const currentEx = adapted[exIndex];
    const swapOptions = getStimulusPreservingSwaps(currentEx.name);
    const matched = substituteName
      ? swapOptions.find((o) => o.target.toLowerCase() === substituteName.toLowerCase())
      : undefined;
    if (substituteName && swapOptions.length > 0 && !matched) {
      // FUNC-53: an unknown substitute is not silently swapped for a
      // different authored option.
      changesSummary.push(`"${substituteName}" is not a known substitute for "${currentEx.name}" — nothing changed`);
      return finish();
    }
    const chosen = matched || swapOptions[0];
    if (!chosen && !substituteName) {
      changesSummary.push(`No known substitute for "${currentEx.name}" — nothing changed`);
      return finish();
    }
    const newName = substituteName || chosen.target;
    const targetSets = currentEx.sets.length > 0 ? currentEx.sets.length : (chosen?.targetSets ?? 3);
    // P2-F7: the load basis is the heaviest NON-WARMUP set (pending
    // or logged; skipped sets were never performed and must not set
    // the prescription). sets[0] is usually the warm-up — deriving
    // from it prescribed ~14kg dumbbells off a 40kg warm-up in front
    // of 100kg working sets. Compared in kg so a mixed-unit session
    // cannot crown a lighter lbs set; the weight itself stays in
    // the basis set's unit. All-warmup / weightless sessions keep
    // the old sets[0] fallback — it is the only load information.
    const basisSet = currentEx.sets
      .filter(
        (s) =>
          !s.isWarmup &&
          s.status !== 'skipped' &&
          typeof s.weight === 'number' &&
          Number.isFinite(s.weight) &&
          s.weight > 0,
      )
      .reduce<WorkoutSet | undefined>((best, s) => {
        if (!best) return s;
        const kg = (x: WorkoutSet) =>
          x.unit === 'lbs' ? lbsToKg(x.weight as number) : (x.weight as number);
        return kg(s) > kg(best) ? s : best;
      }, undefined);
    const targetReps = chosen?.targetReps ?? basisSet?.reps ?? currentEx.sets[0]?.reps ?? 8;
    const targetRpe = chosen?.targetRpe ?? 8.0;
    const stimulusReason = chosen?.stimulusReason ?? 'Preserved primary movement stimulus on alternative apparatus';

    const isNewBodyweight = isBodyweightExercise(newName);
    const isNewDumbbell = isDumbbellExercise(newName);
    const isOldDumbbell = isDumbbellExercise(currentEx.name);
    const setUnit = basisSet?.unit || currentEx.sets[0]?.unit || userUnit;
    // Weightless working sets (bodyweight work) have no load to
    // derive from — do not resurrect the warm-up's weight for them.
    const hasWorkingSet = currentEx.sets.some((s) => !s.isWarmup && s.status !== 'skipped');
    let targetWeight: number | undefined =
      basisSet?.weight ?? (hasWorkingSet ? undefined : currentEx.sets[0]?.weight);
    if (isNewBodyweight) {
      targetWeight = 0;
    } else if (typeof targetWeight === 'number' && Number.isFinite(targetWeight) && isNewDumbbell && !isOldDumbbell) {
      // Per-hand calibration ~35% of the barbell total, floored for
      // usability but NEVER above half the original total (FUNC-53:
      // the old floor could exceed a light original load).
      const floor = setUnit === 'kg' ? 12 : 25;
      const cap = Math.floor(targetWeight / 2);
      targetWeight = Math.max(0, Math.min(cap, Math.max(floor, Math.round(targetWeight * 0.35))));
    }

    const loggedSets = currentEx.sets.filter(isLogged);
    const pendingCount = currentEx.sets.length - loggedSets.length;
    if (loggedSets.length > 0 && pendingCount === 0) {
      changesSummary.push(`"${currentEx.name}" is already fully logged — left unchanged`);
      return finish();
    }
    const nextSets: WorkoutSet[] = Array.from(
      { length: loggedSets.length > 0 ? pendingCount : targetSets },
      () => ({
        weight: targetWeight,
        reps: targetReps,
        rpe: targetRpe,
        unit: setUnit,
        completed: false,
        status: 'pending' as const,
      }),
    );
    if (loggedSets.length > 0) {
      adapted[exIndex] = { ...currentEx, sets: loggedSets };
      adapted.splice(exIndex + 1, 0, {
        ...currentEx,
        name: newName,
        planExerciseId: undefined,
        appliedDecisionId: undefined,
        reportsPain: undefined,
        painfulExerciseName: undefined,
        athleteFlags: undefined,
        sets: nextSets,
      });
    } else {
      adapted[exIndex] = {
        ...currentEx,
        name: newName,
        planExerciseId: undefined,
        appliedDecisionId: undefined,
        reportsPain: undefined,
        painfulExerciseName: undefined,
        athleteFlags: undefined,
        sets: nextSets,
      };
    }
    changesSummary.push(`Swapped "${currentEx.name}" → "${newName}" (${stimulusReason})`);
    changesSummary.push(`Prescribed: ${nextSets.length} sets × ${targetReps} reps @ target RPE ${targetRpe}. Select working load by feel on the new apparatus.`);
    return finish();
  }

  // ── 3. LOW READINESS / POOR SLEEP ───────────────────────────────────────────
  if (constraint.type === 'readiness' || constraint.type === 'fatigue') {
    // P3-A3 (Batch 15): autoregulation must move the BAR, not just
    // the RPE label. Every pending weighted set — primary included —
    // drops ~10%, rounded to a loadable plate step (2.5 kg / 5 lbs;
    // half-steps under 40 kg / 90 lbs so light accessory loads still
    // actually reduce instead of rounding back to themselves).
    // Warmups scale with the ramp they lead to. Logged/skipped sets
    // are immutable (Batch 5a FUNC-11); bodyweight sets (no load)
    // keep their weight and only take the RPE cap.
    // P4-A3W (Batch 17): two floors the ~10% rule must respect.
    // (1) BAR FLOOR: a barbell set at/above the empty bar (20 kg /
    // 45 lbs) never scales below it — 20 kg warmup → 17.5 kg is
    // unloadable. A set already below bar weight (technique bar)
    // is left alone, never raised to the floor. Non-barbell sets
    // have no bar floor. (2) LIGHT-LOAD FLOOR: the reduction is
    // capped at 20% (twice the intended ~10%, allowing plate
    // rounding) — at 2.5 kg / 5 lbs the smallest plate step was a
    // −50% cut. When no loadable step fits inside the 20% cap,
    // the load stays and only the RPE cap (plus set trim) adapts:
    // an honest no-reduction beats a halved accessory load.
    const reduceLoad = (exerciseName: string) => (s: WorkoutSet): WorkoutSet => {
      if (isLogged(s)) return s;
      const capped = s.rpe === undefined ? s : { ...s, rpe: Math.min(7.5, s.rpe) };
      const w = s.weight;
      if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) return capped;
      const step = s.unit === 'lbs' ? (w < 90 ? 2.5 : 5) : w < 40 ? 1.25 : 2.5;
      let reduced = Math.round((w * 0.9) / step) * step;
      if (reduced >= w) reduced = w - step;
      // Light-load floor: round the 80% floor UP to a loadable step.
      const lightFloor = Math.ceil((w * 0.8) / step) * step;
      if (reduced < lightFloor) reduced = lightFloor;
      // Bar floor for barbell work at/above the empty bar.
      if (getEquipmentType(exerciseName) === 'barbell') {
        const bar = s.unit === 'lbs' ? 45 : 20;
        if (w >= bar && reduced < bar) reduced = bar;
      }
      if (reduced <= 0 || reduced >= w) return capped;
      return { ...capped, weight: Math.round(reduced * 100) / 100 };
    };
    let trimmedSets = 0;
    for (let i = 0; i < adapted.length; i++) {
      if (i > 0 && adapted[i].sets.length > 2) {
        const sets = adapted[i].sets;
        const lastPending = sets.map((s, idx) => ({ s, idx })).filter(({ s }) => !isLogged(s)).pop();
        if (lastPending) {
          adapted[i].sets = sets.filter((_, idx) => idx !== lastPending.idx);
          trimmedSets++;
        }
      }
      adapted[i].sets = adapted[i].sets.map(reduceLoad(adapted[i].name));
    }
    changesSummary.push('Low Readiness Adaptation applied (poor sleep / elevated stress)');
    changesSummary.push(`Trimmed ${trimmedSets} secondary set${trimmedSets === 1 ? '' : 's'} to manage fatigue accumulation`);
    changesSummary.push('Reduced pending loads by ~10% (plate-rounded), primary lift included — logged sets unchanged');
    changesSummary.push('Capped target RPE at ≤ 7.5 across sets to preserve technique without excessive fatigue');
    return finish();
  }

  changesSummary.push('Workout intact');
  return finish();
}
