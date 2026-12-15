import { AppState } from './store';
import { AITrainingProfile, isSetCompleted } from './types';
import { toLocalDateString, calculateHydrationTarget, getCreatineStats } from './habits';
import { getVolumeComparison, formatVolumeShift, getConsecutiveWorkoutDays, getDaysSinceLastWorkout } from './ai-coach';
import { getBestPRForExercise } from './session-pr-detection';
import { formatDate } from './formatters';
import { isBodyweightExercise } from './strength-standards';
import { DEFAULT_BODYWEIGHT_KG } from './defaults';

export const DEFAULT_AI_TRAINING_PROFILE: AITrainingProfile = {
  goal: 'build_muscle',
  experience: 'intermediate',
  daysPerWeek: 4,
  preferredDurationMin: 55,
  equipment: 'full_gym',
  preferredSplit: 'upper_lower',
  dislikedExercises: [],
  injuriesOrLimitations: [],
  coachingStyle: 'concise',
};

/**
 * Builds a compact, high-signal, token-efficient user context string.
 * Keeps payloads tiny, deterministic, and tightly grounded in actual workout/habit history.
 */
export function buildCompactUserContext(state: AppState): string {
  const profile = state.profile;
  const trainingProfile = state.trainingProfile || DEFAULT_AI_TRAINING_PROFILE;
  const bw = profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG;
  const unit = profile?.unit || 'kg';
  const todayStr = toLocalDateString(new Date());

  // 1. User & Goals Summary. LEG-1 (pre-Play audit): the user's name
  // is NEVER sent to AI providers — the privacy policy promises no
  // names/contact details/device identifiers leave for AI, and the
  // model does not need a name to coach. Gender/bodyweight/injuries
  // stay: functionally needed and disclosed precisely in §2.
  const userLines: string[] = [
    `USER: Gender=${profile?.gender || 'male'} BW=${bw}${unit}`,
    `TRAINING PROFILE: Goal=${trainingProfile.goal} Experience=${trainingProfile.experience} Days/Week=${trainingProfile.daysPerWeek} SessionDuration=${trainingProfile.preferredDurationMin}m Split=${trainingProfile.preferredSplit} Equipment=${trainingProfile.equipment}`,
  ];

  if (trainingProfile.dislikedExercises.length > 0) {
    userLines.push(`DISLIKED/EXCLUDED EXERCISES: ${trainingProfile.dislikedExercises.join(', ')}`);
  }
  if (trainingProfile.injuriesOrLimitations.length > 0) {
    userLines.push(`LIMITATIONS/INJURIES: ${trainingProfile.injuriesOrLimitations.join(', ')}`);
  }

  // 2. Recent Workout History (Last 5 sessions)
  const recentWorkouts = (state.workouts || []).slice(0, 5);
  const workoutLines: string[] = [];
  if (recentWorkouts.length === 0) {
    workoutLines.push('RECENT WORKOUTS: None logged yet. Brand new training cycle.');
  } else {
    workoutLines.push('RECENT WORKOUTS:');
    for (const w of recentWorkouts) {
      const exSummaries = w.exercises.map((e) => {
        const completedSets = e.sets.filter(isSetCompleted);
        if (completedSets.length === 0) {
          return `${e.name}: 0 sets completed`;
        }
        const isBW = isBodyweightExercise(e.name);
        const weightedSets = completedSets.filter(
          (s) => typeof s.weight === 'number' && Number.isFinite(s.weight)
        );

        if (weightedSets.length > 0) {
          const topSet = weightedSets.reduce(
            (max, s) => (s.weight! > max.weight! ? s : max),
            weightedSets[0]
          );
          if (isBW && topSet.weight === 0) {
            return `${e.name}: ${completedSets.length} sets (top BW×${topSet.reps})`;
          }
          const loadPrefix = isBW ? '+' : '';
          return `${e.name}: ${completedSets.length} sets (top ${loadPrefix}${topSet.weight}${topSet.unit || unit}×${topSet.reps})`;
        }

        const topRepSet = completedSets.reduce(
          (max, s) => (s.reps > max.reps ? s : max),
          completedSets[0]
        );
        if (isBW) {
          return `${e.name}: ${completedSets.length} sets (top BW×${topRepSet.reps})`;
        }
        return `${e.name}: ${completedSets.length} sets (${topRepSet.reps} reps, unmeasured load)`;
      });
      workoutLines.push(`- [${formatDate(w.date)}] ${exSummaries.slice(0, 4).join('; ')}`);
    }
  }

  // 3. Lift Trends (Key Benchmarks: Bench, Squat, Deadlift, OHP, Row, Pull-up)
  const keyExercises = [
    'Bench Press',
    'Squat',
    'Deadlift',
    'Overhead Press',
    'Barbell Row',
    'Pull-ups',
    'Incline Dumbbell Press',
    'Romanian Deadlift'
  ];

  const trendLines: string[] = ['PERFORMANCE TRENDS:'];
  for (const exName of keyExercises) {
    // Find all sessions containing this exercise
    const entries: { date: string; weight?: number; reps: number; isBW: boolean }[] = [];
    for (const w of state.workouts || []) {
      const match = w.exercises.find((e) => e.name.toLowerCase().includes(exName.toLowerCase()));
      if (match && match.sets.length > 0) {
        const completedSets = match.sets.filter(isSetCompleted);
        if (completedSets.length > 0) {
          const isBW = isBodyweightExercise(match.name);
          const weightedSets = completedSets.filter(
            (s) => typeof s.weight === 'number' && Number.isFinite(s.weight)
          );
          if (weightedSets.length > 0) {
            const top = weightedSets.reduce((m, s) => (s.weight! > m.weight! ? s : m), weightedSets[0]);
            entries.push({ date: w.date, weight: top.weight, reps: top.reps, isBW });
          } else if (isBW) {
            const top = completedSets.reduce((m, s) => (s.reps > m.reps ? s : m), completedSets[0]);
            entries.push({ date: w.date, weight: 0, reps: top.reps, isBW: true });
          }
          // Intentionally exclude non-bodyweight unmeasured sessions from load trends
        }
      }
    }

    if (entries.length > 0) {
      const recent = entries.slice(0, 3);
      const recentHistory = recent.map((r) => {
        if (r.isBW && (r.weight === 0 || r.weight === undefined)) {
          return `BW×${r.reps}`;
        }
        const loadPrefix = r.isBW ? '+' : '';
        return `${loadPrefix}${r.weight}${unit}×${r.reps}`;
      }).join(' -> ');
      const pr = getBestPRForExercise(state.prs, exName);
      const prText = pr ? ` (PR: ${pr.weightKg}${unit}×${pr.reps})` : '';
      trendLines.push(`- ${exName}: ${recentHistory}${prText}`);
    }
  }

  // 4. Volume & Recovery State
  const volume = getVolumeComparison(state.workouts, bw);
  const consecutiveDays = getConsecutiveWorkoutDays(state.workouts);
  const daysSinceLast = getDaysSinceLastWorkout(state.workouts);

  const recoveryLines = [
    `VOLUME & FATIGUE: ThisWeek=${volume.thisWeekKg}kg LastWeek=${volume.lastWeekKg}kg Shift=${formatVolumeShift(volume.diffPercent)} ConsecutiveDays=${consecutiveDays} DaysSinceLast=${daysSinceLast}`,
  ];

  // 5. Daily Essentials & Habit Context
  const waterToday = state.waterLogs[todayStr] || 0;
  const waterTarget = calculateHydrationTarget({
    bodyweightKg: bw,
    isTrainingDay: state.workouts.some((w) => w.date && w.date.startsWith(todayStr)),
    customTargetMl: state.hydrationConfig?.dailyTargetMl,
    isCustomTarget: state.hydrationConfig?.isCustomTarget,
  });

  // Calculate 7-day water average
  let totalWater7 = 0;
  let loggedDaysWater7 = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dStr = toLocalDateString(d);
    if (state.waterLogs[dStr] !== undefined) {
      totalWater7 += state.waterLogs[dStr];
      loggedDaysWater7++;
    }
  }
  const avgWaterL = loggedDaysWater7 > 0 ? (totalWater7 / loggedDaysWater7 / 1000).toFixed(1) : '0';

  const creatineStats = getCreatineStats(state.creatineLogs, new Date(), state.creatineConfig?.dailyTargetG || 5);

  const habitLines = [
    `HABITS: WaterToday=${(waterToday / 1000).toFixed(1)}L/${(waterTarget / 1000).toFixed(1)}L 7dAvg=${avgWaterL}L/day; CreatineToday=${creatineStats.takenToday ? 'YES' : 'NO'} 30dConsistency=${creatineStats.consistencyPct}% Streak=${creatineStats.currentStreak}d Saturation=${creatineStats.saturationLevel}`,
  ];

  return [
    ...userLines,
    ...workoutLines,
    ...trendLines,
    ...recoveryLines,
    ...habitLines,
  ].join('\n');
}
