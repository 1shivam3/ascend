/**
 * weekly-review.ts — the coach's weekly review + debriefs (PR-C,
 * COACH_DESIGN §5). Pure + deterministic (D1).
 *
 * Three surfaces, one module:
 *   1. buildWeeklyReview — Mon–Sun aggregation of the week that just
 *      ended: adherence vs the schedule, tonnage vs the prior week,
 *      per-muscle volume, PRs, recovery vs the athlete's own baselines
 *      (PR-A), what the coach changed and why, ONE focus for next
 *      week (rule priority: safety → adherence → stall → progression
 *      → consistency), and next-week revisions AS PROPOSALS (D3).
 *   2. buildSessionDebrief — "Vs your block" lines for the post-
 *      workout modal: what changed vs plan and why + one cue.
 *   3. buildBlockDebrief — at block end: completion vs plan, per-main-
 *      lift e1RM change (first week vs test week), what the coach
 *      learned, and the hand-off to the next block.
 *
 * Honesty rules: an empty week produces a short, truthful review —
 * never filler; bodyweight tonnage uses the profile's bodyweight and
 * is skipped entirely without one (never a silent default); every
 * number quoted is computed from the inputs. Cold-start eligibility
 * (UI-1b-02): scheduled days are scored only on or after the first
 * date the user demonstrably existed in the app (earliestDataDate) —
 * a week that predates the plan gets a "nothing was due" review,
 * never a 0-of-N verdict over days the user never had.
 */
import type {
  DayOfWeek,
  PersonalRecord,
  PlannedWorkout,
  Unit,
  WeeklySchedule,
  WorkoutEntry,
  WorkoutSet,
} from './types';
import { getMondayOfWeek, parseLocalDate, formatVolume, normalizeDateToLocalDay } from './formatters';
import { getExerciseMuscle, getExerciseSecondaryMuscles } from './exercise-library';
import { calculateOneRepMax } from './strength-standards';
import { canonicalizeExerciseName } from './workout-outcome-evidence';
import { isSetCompleted, dayPlanRef } from './types';
import type { AthleteModel } from './athlete-model';
import type { ManualCheckin, StallFlag } from './coach-engine';
import type { LocalizedSentence } from './coach-i18n';
import type { TrainingDecisionRecord } from './training-decision-policy';
import {
  resolveManagedPolicy,
  weekTypeForDate,
  type ActiveCoachBlock,
  type CoachBlocksState,
} from './block-engine';

// §19: isBlockEnded moved to block-engine (the lifecycle owner);
// re-exported here for the existing import sites.
export { isBlockEnded } from './block-engine';
import { mainCompoundKey } from './percent-1rm';
import { calculateWorkoutVolumeKg } from './volume';
import { earliestDataDate } from './scheduled-days';
import type { FormSessionSummary } from '../features/form-coach/models/form-session.types';
import { getRepStatus } from '../features/form-coach/models/form-session.types';
import { kgToLbs, lbsToKg } from './units';

// ─────────────────────────────────────────────────────────────────────────────
// Shapes
// ─────────────────────────────────────────────────────────────────────────────

export type ReviewFocusKind = 'safety' | 'adherence' | 'stall' | 'progression' | 'consistency';

export type RevisionProposal =
  | { kind: 'next_week_type'; text: string; textI18n?: LocalizedSentence }
  | { kind: 'stall_change'; exerciseKey: string; text: string; textI18n?: LocalizedSentence }
  | {
      kind: 'schedule_move';
      fromDay: DayOfWeek;
      toDay: DayOfWeek;
      planId: string;
      text: string;
      textI18n?: LocalizedSentence;
      applied?: boolean;
    };

export interface WeeklyReview {
  weekMonday: string;
  weekSunday: string;
  sessionsPlanned: number;
  sessionsCompleted: number;
  missedDays: DayOfWeek[];
  tonnageKg: number;
  tonnageDeltaPct: number | null;
  volumeHighlights: { muscle: string; sets: number; deltaSets: number }[];
  prs: { exercise: string; detail: string; detailI18n?: LocalizedSentence }[];
  recoveryLines: string[];
  /** Item-4: index-aligned localizable structs for recoveryLines
   *  (null where a line has no struct). Optional: reviews persisted
   *  before this field existed fall back to the English lines. */
  recoveryLinesI18n?: (LocalizedSentence | null)[];
  coachLines: string[];
  /** Item-4: index-aligned localizable structs for coachLines. */
  coachLinesI18n?: (LocalizedSentence | null)[];
  painEscalation: string | null;
  /** LIVE-P1-03: same escalation as a localizable struct (family ids, not display text). */
  painEscalationI18n?: LocalizedSentence | null;
  focus: {
    kind: ReviewFocusKind;
    headline: string;
    detail: string;
    /** LIVE-P1-03: same focus as localizable structs (rendered via coach-i18n). */
    headlineI18n?: LocalizedSentence;
    detailI18n?: LocalizedSentence;
  };
  revisions: RevisionProposal[];
  seen: boolean;
}

export interface WeeklyReviewInput {
  /** Any date inside the week to review (its Mon–Sun is used). */
  anyDateInWeek: string;
  workouts: WorkoutEntry[];
  plannedWorkouts: PlannedWorkout[];
  weeklySchedule: WeeklySchedule;
  athleteModel: AthleteModel | null;
  coachBlocks: CoachBlocksState;
  prs: PersonalRecord[];
  dailyCheckins: Record<string, ManualCheckin>;
  policyRecords: TrainingDecisionRecord[];
  stalls: StallFlag[];
  unit: Unit;
  bodyweightKg?: number;
  todayStr: string;
  /**
   * Coach bridge (B3): form-check sessions on record. Optional — when
   * sessions fall inside the review week, ONE measured line joins the
   * review body. Informational only: form data never feeds the focus,
   * the revisions, or any block decision in this pass.
   */
  formSessions?: FormSessionSummary[];
  /** Profile creation stamp (ISO) — the cold-start anchor's clamp floor. */
  profileCreatedAt?: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Date helpers (Mon–Sun, D8)
// ─────────────────────────────────────────────────────────────────────────────

const WEEKDAYS: DayOfWeek[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

function dateStrOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function addDaysStr(dateStr: string, days: number): string {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return dateStrOf(d);
}

function mondayOfStr(dateStr: string): string {
  return dateStrOf(getMondayOfWeek(parseLocalDate(dateStr)));
}

function weekdayOf(dateStr: string): DayOfWeek {
  const dow = parseLocalDate(dateStr).getDay(); // 0 = Sunday
  return WEEKDAYS[(dow + 6) % 7];
}

function inWeek(dateStr: string, monday: string): boolean {
  // FUNC-60: compare LOCAL days — ISO timestamps normalize first.
  const day = normalizeDateToLocalDay(dateStr || '');
  return day >= monday && day <= addDaysStr(monday, 6);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// ─────────────────────────────────────────────────────────────────────────────
// Aggregation helpers
// ─────────────────────────────────────────────────────────────────────────────

function weekTonnageKg(
  workouts: WorkoutEntry[],
  monday: string,
  bodyweightKg: number | undefined
): number {
  // Gauntlet DI-05: canonical volume from lib/volume — warmups count,
  // bodyweight work counts at full body weight, same as everywhere.
  let total = 0;
  for (const w of workouts) {
    if (!inWeek(w.date, monday)) continue;
    total += calculateWorkoutVolumeKg(w, bodyweightKg);
  }
  return Math.round(total);
}

function weekMuscleSets(
  workouts: WorkoutEntry[],
  monday: string
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const w of workouts) {
    if (!inWeek(w.date, monday)) continue;
    for (const ex of w.exercises ?? []) {
      const completed = (ex.sets ?? []).filter((s) => isSetCompleted(s) && !s.isWarmup).length;
      if (completed === 0) continue;
      const primary = getExerciseMuscle(ex.name);
      counts.set(primary, (counts.get(primary) ?? 0) + completed);
      for (const sec of getExerciseSecondaryMuscles(ex.name)) {
        counts.set(sec, (counts.get(sec) ?? 0) + completed * 0.5);
      }
    }
  }
  return counts;
}

function bestE1rmInWindow(
  workouts: WorkoutEntry[],
  compoundKey: string,
  fromDate: string,
  toDate: string
): number | null {
  let best = 0;
  for (const w of workouts) {
    if (w.date < fromDate || w.date > toDate) continue;
    for (const ex of w.exercises ?? []) {
      if (mainCompoundKey(ex.name) !== compoundKey) continue;
      for (const s of ex.sets ?? []) {
        if (!isSetCompleted(s) || s.isWarmup) continue;
        if (typeof s.weight !== 'number' || !(s.weight > 0) || !(s.reps > 0)) continue;
        const kg = s.unit === 'lbs' ? lbsToKg(s.weight) : s.weight;
        best = Math.max(best, calculateOneRepMax(kg, s.reps));
      }
    }
  }
  return best > 0 ? round1(best) : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// The weekly review
// ─────────────────────────────────────────────────────────────────────────────

export function buildWeeklyReview(input: WeeklyReviewInput): WeeklyReview {
  const monday = mondayOfStr(input.anyDateInWeek);
  const sunday = addDaysStr(monday, 6);
  const priorMonday = addDaysStr(monday, -7);
  const { workouts, weeklySchedule } = input;

  // Adherence: scheduled days vs days actually trained.
  // §18: via the one read (dayPlanRef). The historical predicate is
  // preserved exactly — a configured day that is not a rest day
  // counts (including unassigned days; narrowing that is a separate
  // product decision, not part of the representation change).
  // FUNC-60: a day scheduled with a plan that no longer exists is
  // not a planned session — counting deleted plans manufactured
  // missed days. (Unassigned non-rest days keep the historical
  // predicate; only dangling plan refs are dropped.)
  // Legacy rows carry the plan NAME in the id field — both resolve.
  const livePlanIds = new Set(
    (input.plannedWorkouts ?? []).flatMap((p) => [p.id, p.name])
  );
  const scheduledDays = WEEKDAYS.filter((d) => {
    if (!weeklySchedule[d]) return false;
    const ref = dayPlanRef(weeklySchedule[d]);
    if (ref.kind === 'rest') return false;
    if (ref.kind === 'plan' && !livePlanIds.has(ref.planId)) return false;
    return true;
  });
  // FUNC-60: a zero-set shell row is not a trained day (a logged run
  // counts — it carries no sets).
  const trainedDays = new Set(
    workouts
      .filter(
        (w) =>
          inWeek(normalizeDateToLocalDay(w.date), monday) &&
          (w.kind === 'run' ||
            (w.exercises ?? []).some((ex) =>
              (ex.sets ?? []).some((s) => isSetCompleted(s))
            ))
      )
      .map((w) => weekdayOf(normalizeDateToLocalDay(w.date)))
  );
  // UI-1b-02 (cold-start eligibility): a scheduled day may only be
  // scored — planned, completed, or missed — when it fell on or after
  // the first date the user demonstrably existed in the app
  // (earliestDataDate: plan creation, first workout, or first
  // check-in, whichever is earliest). Before this gate, the CURRENT
  // schedule was projected backwards over any week handed to the
  // builder, so a brand-new user opening the review of the week that
  // ended before they signed up was told "You completed 0 of 4
  // planned sessions" with four named missed days. Days before the
  // data began were never due, so they are never missed.
  const dataStart = earliestDataDate({
    plannedWorkouts: input.plannedWorkouts,
    workouts,
    dailyCheckins: input.dailyCheckins,
    profileCreatedAt: input.profileCreatedAt,
  });
  const dateOfDay = (d: DayOfWeek) => addDaysStr(monday, WEEKDAYS.indexOf(d));
  const eligibleDays = scheduledDays.filter(
    (d) => dataStart !== null && dateOfDay(d) >= dataStart
  );
  const missedDays = eligibleDays.filter((d) => !trainedDays.has(d));
  const sessionsCompleted = eligibleDays.filter((d) => trainedDays.has(d)).length;
  // True when the whole week ended before the user's data began (or
  // there is no data at all): nothing in it was ever due.
  const weekPredatesData = dataStart === null || sunday < dataStart;

  // Tonnage vs prior week.
  const tonnageKg = weekTonnageKg(workouts, monday, input.bodyweightKg);
  const priorTonnage = weekTonnageKg(workouts, priorMonday, input.bodyweightKg);
  const tonnageDeltaPct =
    priorTonnage > 0 ? Math.round(((tonnageKg - priorTonnage) / priorTonnage) * 100) : null;

  // Per-muscle volume highlights (top 3 by sets, with prior-week delta).
  const setsNow = weekMuscleSets(workouts, monday);
  const setsPrior = weekMuscleSets(workouts, priorMonday);
  const volumeHighlights = [...setsNow.entries()]
    .map(([muscle, sets]) => ({
      muscle,
      sets: Math.round(sets * 2) / 2,
      deltaSets: Math.round((sets - (setsPrior.get(muscle) ?? 0)) * 2) / 2,
    }))
    .filter((v) => v.sets > 0)
    .sort((a, b) => b.sets - a.sets || a.muscle.localeCompare(b.muscle))
    .slice(0, 3);

  // PRs set this week.
  const prs = input.prs
    .filter((pr) => inWeek(pr.date, monday))
    .map((pr) => {
      const detailI18n: LocalizedSentence =
        pr.oneRepMax > 0
          ? { key: 'weeklyReview.prEstimated1RM', params: { value: Math.round(pr.oneRepMax) } }
          : { key: 'weeklyReview.prSet', params: { value: Math.round(pr.weightKg), reps: pr.reps } };
      return {
        exercise: pr.exercise,
        detail:
          pr.oneRepMax > 0
            ? `estimated 1RM ${formatVolume(Math.round(pr.oneRepMax), 'kg')}`
            : `${formatVolume(Math.round(pr.weightKg), 'kg')} × ${pr.reps}`,
        detailI18n,
      };
    });

  // Recovery vs the athlete's own baselines (PR-A check-in means, 1–5).
  const recoveryLines: string[] = [];
  const recoveryLinesI18n: (LocalizedSentence | null)[] = [];
  const model = input.athleteModel;
  const weekCheckins = Object.entries(input.dailyCheckins)
    .filter(([date]) => inWeek(date, monday))
    .map(([, c]) => c);
  if (model && weekCheckins.length >= 2) {
    const dims: {
      key: 'sleep' | 'soreness' | 'energy';
      label: string;
      above: LocalizedSentence['key'];
      below: LocalizedSentence['key'];
    }[] = [
      { key: 'sleep', label: 'Sleep', above: 'weeklyReview.recoverySleepAbove', below: 'weeklyReview.recoverySleepBelow' },
      { key: 'soreness', label: 'Soreness score', above: 'weeklyReview.recoverySorenessAbove', below: 'weeklyReview.recoverySorenessBelow' },
      { key: 'energy', label: 'Energy', above: 'weeklyReview.recoveryEnergyAbove', below: 'weeklyReview.recoveryEnergyBelow' },
    ];
    for (const dim of dims) {
      const baseline = model.checkinBaselines[dim.key];
      const values = weekCheckins
        .map((c) => c[dim.key])
        .filter((v): v is number => typeof v === 'number');
      // tier 'prior' = no real check-in history (value is the 3/5
      // stand-in) — never present it as the athlete's baseline (D5).
      if (!baseline || baseline.tier === 'prior' || values.length < 2) continue;
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const delta = mean - baseline.value;
      if (Math.abs(delta) >= 0.4) {
        recoveryLines.push(
          `${dim.label} averaged ${round1(mean)} this week — ${delta > 0 ? 'above' : 'below'} your usual ${round1(baseline.value)} across the last 8 weeks.`
        );
        recoveryLinesI18n.push({
          key: delta > 0 ? dim.above : dim.below,
          params: { mean: round1(mean), baseline: round1(baseline.value) },
        });
      }
    }
  }
  if (recoveryLines.length === 0 && weekCheckins.length > 0) {
    recoveryLines.push('Check-ins this week sat close to your usual baselines — no recovery flags.');
    recoveryLinesI18n.push({ key: 'weeklyReview.recoveryBaselineOk' });
  }

  // What the coach changed this week, and why (from the policy ledger +
  // plateau proposals applied in the window).
  const coachLines: string[] = [];
  const coachLinesI18n: (LocalizedSentence | null)[] = [];
  // FUNC-60: createdAt is an ISO timestamp — slicing its UTC date
  // put early-morning IST decisions in the previous week. Local day.
  const weekDecisions = input.policyRecords.filter((r) =>
    inWeek(normalizeDateToLocalDay(r.createdAt || ''), monday)
  );
  const progressions = weekDecisions.filter(
    (r) => r.ruleId === 'LOAD-PROG-01' || r.ruleId === 'REP-PROG-01'
  );
  for (const d of progressions.slice(0, 3)) {
    coachLines.push(
      d.ruleId === 'LOAD-PROG-01'
        ? `${d.exerciseName}: load progression approved by the policy — the lift hit the top of its rep range with effort to spare.`
        : `${d.exerciseName}: rep progression — the load stays, the target rep goes up by one.`
    );
    coachLinesI18n.push({
      key: d.ruleId === 'LOAD-PROG-01' ? 'weeklyReview.coachLoadProgression' : 'weeklyReview.coachRepProgression',
      params: { exercise: d.exerciseName },
    });
  }
  const safetyHolds = weekDecisions.filter((r) => r.ruleId === 'SAFETY-01');
  if (safetyHolds.length > 0) {
    coachLines.push(
      `Progression was locked on ${safetyHolds[0].exerciseName} after a pain report (SAFETY-01) — safety rules outrank progression, always.`
    );
    coachLinesI18n.push({
      key: 'weeklyReview.coachSafetyHold',
      params: { exercise: safetyHolds[0].exerciseName },
    });
  }
  for (const p of input.coachBlocks.plateauProposals ?? []) {
    if (p.status === 'applied' && inWeek(p.createdOn, monday)) {
      coachLines.push(`Plateau change applied: ${p.changeText}`);
      // The change text itself is a nested generated string and passes
      // through untranslated; the frame around it localizes.
      coachLinesI18n.push({
        key: 'weeklyReview.coachPlateauApplied',
        params: { change: p.changeText },
      });
    }
  }

  // Form-check bridge (B3): one measured line when form checks were
  // recorded inside this week. Body content only — it never becomes the
  // focus headline and never feeds a revision (informational bridge).
  const weekFormSessions = (input.formSessions ?? []).filter((s) =>
    inWeek(dateStrOf(new Date(s.startedAt)), monday)
  );
  if (weekFormSessions.length > 0) {
    const formReps = weekFormSessions.flatMap((s) => s.reps);
    const sessionWord = weekFormSessions.length === 1 ? 'session' : 'sessions';
    const sameExercise = weekFormSessions.every(
      (s) => s.exerciseId === weekFormSessions[0].exerciseId
    );
    const label = sameExercise ? `${weekFormSessions[0].exerciseId} ` : '';
    if (formReps.length > 0) {
      // The metric follows the exercise: squat reps are summarized by
      // depth class, deadlift reps by lockout — a deadlift rep must
      // never land in the "below parallel" denominator (or vice versa).
      const squatReps = weekFormSessions
        .filter((s) => s.exerciseId === 'squat')
        .flatMap((s) => s.reps.filter((r) => getRepStatus(r) !== 'unverified'));
      const deadliftReps = weekFormSessions
        .filter((s) => s.exerciseId === 'deadlift')
        .flatMap((s) => s.reps.filter((r) => getRepStatus(r) !== 'unverified'));
      const below = squatReps.filter((r) => r.estimatedDepth === 'below_parallel').length;
      const lockouts = deadliftReps.filter((r) => r.lockoutAchieved).length;
      const tempoWeight = weekFormSessions.reduce((acc, s) => acc + s.totalValidReps, 0);
      const avgTempo =
        tempoWeight > 0
          ? round1(
              weekFormSessions.reduce(
                (acc, s) => acc + s.averageRepDurationSeconds * s.totalValidReps,
                0
              ) / tempoWeight
            )
          : round1(
              weekFormSessions.reduce((acc, s) => acc + s.averageRepDurationSeconds, 0) /
                weekFormSessions.length
            );
      const scope = `${label}${sessionWord}`;
      // Batch A+B: when the week's sessions reach beyond squat and
      // deadlift, the three fixed compositions above no longer cover
      // the data (a curl rep must not land in the below-parallel
      // denominator either). Those weeks render one segment per
      // exercise instead; pure squat/deadlift weeks keep the pinned
      // three compositions untouched.
      const plankSessions = weekFormSessions.filter((s) => s.exerciseId === 'plank');
      const otherSessions = weekFormSessions.filter(
        (s) => s.exerciseId !== 'squat' && s.exerciseId !== 'deadlift' && s.exerciseId !== 'plank'
      );
      const onlySquatDeadlift = otherSessions.length === 0 && plankSessions.length === 0;
      if (!onlySquatDeadlift) {
        const segments: string[] = [];
        if (squatReps.length > 0) {
          segments.push(`depth below parallel on ${below} of ${squatReps.length} squat reps`);
        }
        if (deadliftReps.length > 0) {
          segments.push(`full lockout on ${lockouts} of ${deadliftReps.length} deadlift reps`);
        }
        const byExerciseId = new Map<string, typeof otherSessions>();
        for (const s of otherSessions) {
          const group = byExerciseId.get(s.exerciseId) ?? [];
          group.push(s);
          byExerciseId.set(s.exerciseId, group);
        }
        for (const [exerciseId, group] of byExerciseId) {
          const groupReps = group.flatMap((s) =>
            s.reps.filter((r) => getRepStatus(r) !== 'unverified')
          );
          const groupValid = group.reduce((acc, s) => acc + s.totalValidReps, 0);
          if (groupReps.length > 0) {
            segments.push(`${exerciseId}: ${groupValid} valid of ${groupReps.length} reps`);
          }
        }
        if (plankSessions.length > 0) {
          const maxHold = Math.max(...plankSessions.map((s) => s.holdDurationSeconds ?? 0));
          segments.push(`longest plank hold ${maxHold}s`);
        }
        coachLines.push(
          `Form checks: ${weekFormSessions.length} ${scope} · ${segments.join(' · ')} · avg tempo ${avgTempo}s/rep`
        );
        coachLinesI18n.push({
          key: 'weeklyReview.coachFormChecksGeneric',
          params: {
            count: weekFormSessions.length,
            scope,
            segments: segments.join(' · '),
            tempo: avgTempo,
          },
        });
      } else if (deadliftReps.length === 0) {
        coachLines.push(
          `Form checks: ${weekFormSessions.length} ${scope} · depth below parallel on ${below} of ${formReps.length} reps · avg tempo ${avgTempo}s/rep`
        );
        coachLinesI18n.push({
          key: 'weeklyReview.coachFormChecksReps',
          params: {
            count: weekFormSessions.length,
            scope,
            below,
            total: formReps.length,
            tempo: avgTempo,
          },
        });
      } else if (squatReps.length === 0) {
        coachLines.push(
          `Form checks: ${weekFormSessions.length} ${scope} · full lockout on ${lockouts} of ${deadliftReps.length} reps · avg tempo ${avgTempo}s/rep`
        );
        coachLinesI18n.push({
          key: 'weeklyReview.coachFormChecksLockouts',
          params: {
            count: weekFormSessions.length,
            scope,
            lockouts,
            total: deadliftReps.length,
            tempo: avgTempo,
          },
        });
      } else {
        coachLines.push(
          `Form checks: ${weekFormSessions.length} ${scope} · depth below parallel on ${below} of ${squatReps.length} squat reps · full lockout on ${lockouts} of ${deadliftReps.length} deadlift reps · avg tempo ${avgTempo}s/rep`
        );
        coachLinesI18n.push({
          key: 'weeklyReview.coachFormChecksMixed',
          params: {
            count: weekFormSessions.length,
            scope,
            below,
            squatTotal: squatReps.length,
            lockouts,
            deadliftTotal: deadliftReps.length,
            tempo: avgTempo,
          },
        });
      }
    } else if (
      weekFormSessions.every((s) => s.exerciseId === 'plank')
    ) {
      // A plank-only week has no reps by construction — its measured
      // content is the holds themselves.
      const maxHold = Math.max(...weekFormSessions.map((s) => s.holdDurationSeconds ?? 0));
      coachLines.push(
        `Form checks: ${weekFormSessions.length} ${label}${sessionWord} · longest hold ${maxHold}s`
      );
      coachLinesI18n.push({
        key: 'weeklyReview.coachFormChecksPlank',
        params: { count: weekFormSessions.length, scope: `${label}${sessionWord}`, hold: maxHold },
      });
    } else {
      coachLines.push(
        `Form checks: ${weekFormSessions.length} ${label}${sessionWord} · no valid reps measured`
      );
      coachLinesI18n.push({
        key: 'weeklyReview.coachFormChecksNoReps',
        params: { count: weekFormSessions.length, scope: `${label}${sessionWord}` },
      });
    }
  }

  // Pain escalation (D6).
  let painEscalation: string | null = null;
  let painEscalationI18n: LocalizedSentence | null = null;
  if (model && model.pain.flaggedFamilies.length > 0) {
    const fams = model.pain.flaggedFamilies.map((f) => f.replace('_', ' ')).join(', ');
    painEscalation = `Pain pattern flagged on ${fams} movements (2+ reports in 28 days). Those patterns stay out of new plans — if it keeps happening, get it checked by a professional.`;
    // Raw family ids — the renderer localizes each one (see coach-i18n).
    painEscalationI18n = { key: 'weeklyReview.painEscalation', params: { fams: model.pain.flaggedFamilies.join(', ') } };
  }

  // Managed lifts (block + adopted plans) — feeds the stall checks in
  // both the revisions and the focus below.
  const managedKeys = new Set<string>();
  const active = input.coachBlocks.activeBlock;
  if (active && active.status === 'active') {
    for (const s of active.schemes) managedKeys.add(s.exerciseKey);
  }
  for (const adopted of Object.values(input.coachBlocks.adoptedPlans ?? {})) {
    for (const s of adopted.schemes) managedKeys.add(s.exerciseKey);
  }
  const managedStall = input.stalls.find((s) =>
    managedKeys.has(canonicalizeExerciseName(s.exercise))
  );

  // Revision proposals for next week (proposals only — D3).
  const revisions: RevisionProposal[] = [];
  const nextMonday = addDaysStr(monday, 7);
  if (active && active.status === 'active') {
    const nextType = weekTypeForDate(active, nextMonday);
    const weekNo = Math.floor(
      (parseLocalDate(nextMonday).getTime() - parseLocalDate(active.startMonday).getTime()) /
        (7 * 86_400_000)
    ) + 1;
    if (weekNo >= 1 && weekNo <= active.weeks.length) {
      revisions.push({
        kind: 'next_week_type',
        text:
          nextType === 'deload'
            ? `Next week is week ${weekNo} of your block — a deload. Loads hold or ease; that is the block working, not a step back.`
            : nextType === 'test'
              ? `Next week is week ${weekNo} — test week. Main lifts get measured; progressions pause so the numbers are honest.`
              : `Next week is week ${weekNo} of your block — a build week. Same plan, progression rules live.`,
        textI18n: {
          key:
            nextType === 'deload'
              ? 'weeklyReview.revisionNextWeekDeload'
              : nextType === 'test'
                ? 'weeklyReview.revisionNextWeekTest'
                : 'weeklyReview.revisionNextWeekBuild',
          params: { week: weekNo },
        },
      });
    }
  }
  if (managedStall) {
    revisions.push({
      kind: 'stall_change',
      exerciseKey: canonicalizeExerciseName(managedStall.exercise),
      text: `A plateau change for ${managedStall.exercise} is waiting in Train → Your Coach.`,
      textI18n: {
        key: 'weeklyReview.revisionStallChange',
        params: { exercise: managedStall.exercise },
      },
    });
  }
  // Schedule realism: the athlete-model's most-skipped day was ALSO
  // missed this week → propose moving that day to the nearest free day.
  const mostSkipped = model?.adherence.mostSkippedDay ?? null;
  if (
    mostSkipped &&
    missedDays.includes(mostSkipped) &&
    (model?.adherence.plannedSessions ?? 0) >= 8
  ) {
    const fromIdx = WEEKDAYS.indexOf(mostSkipped);
    const skippedRef = dayPlanRef(weeklySchedule[mostSkipped]);
    const planId = skippedRef.kind === 'plan' ? skippedRef.planId : undefined;
    const freeDay = WEEKDAYS.find(
      (d, i) =>
        Math.abs(i - fromIdx) === 1 &&
        // Historical predicate, preserved: no entry at all, or a rest day.
        (!weeklySchedule[d] || dayPlanRef(weeklySchedule[d]).kind === 'rest')
    );
    if (planId && freeDay) {
      revisions.push({
        kind: 'schedule_move',
        fromDay: mostSkipped,
        toDay: freeDay,
        planId,
        text: `${mostSkipped} keeps getting skipped — it is your most-missed day across the last 8 weeks too. Move this session to ${freeDay}? The plan itself does not change.`,
        textI18n: {
          key: 'weeklyReview.revisionScheduleMove',
          params: { fromDay: mostSkipped, toDay: freeDay },
        },
      });
    }
  }

  // ONE focus, by rule priority. (Revisions are computed above so the
  // focus copy can see them — see the adherence branch.)
  let focus: WeeklyReview['focus'];
  if (painEscalation) {
    focus = {
      kind: 'safety',
      headline: 'Look after the pain pattern first',
      detail: painEscalation,
      headlineI18n: { key: 'weeklyReview.focusSafetyHeadline' },
      detailI18n: painEscalationI18n ?? undefined,
    };
  } else if (weekPredatesData && scheduledDays.length > 0) {
    // UI-1b-02: the week ended before the user's plan (or any data)
    // existed. Nothing was due, so nothing was missed — say exactly
    // that, in the same spirit as the athlete model's "Still learning
    // you", instead of scoring a 0-of-N the user never had a chance at.
    focus = {
      kind: 'consistency',
      headline: 'This week predates your plan',
      detail:
        'Your plan did not exist yet this week, so there is nothing to score — no sessions were due, and none were missed. Weekly reviews count from the day your plan began.',
      headlineI18n: { key: 'weeklyReview.focusColdStartHeadline' },
      detailI18n: { key: 'weeklyReview.focusColdStartDetail' },
    };
  } else if (eligibleDays.length > 0 && sessionsCompleted / eligibleDays.length < 0.75 && missedDays.length > 0) {
    const day = missedDays[0];
    // UI-1b-03: "the revision below can move it" is a promise — it may
    // only be made when a schedule-move revision actually exists in
    // THIS review. Otherwise the proposals area of the same view says
    // "No changes proposed — the plan is working as it is", and the
    // two sentences contradict each other over a week in which
    // nothing was done.
    const moveProposed = revisions.some((r) => r.kind === 'schedule_move');
    focus = {
      kind: 'adherence',
      headline: `Protect your ${day} session`,
      detail: moveProposed
        ? `You completed ${sessionsCompleted} of ${eligibleDays.length} planned sessions, and ${day} was missed. One protected session beats a perfect plan that keeps slipping — the revision below can move it.`
        : `You completed ${sessionsCompleted} of ${eligibleDays.length} planned sessions, and ${day} was missed. One protected session beats a perfect plan that keeps slipping.`,
      headlineI18n: { key: 'weeklyReview.focusAdherenceHeadline', params: { day } },
      detailI18n: {
        key: moveProposed
          ? 'weeklyReview.focusAdherenceDetail'
          : 'weeklyReview.focusAdherenceDetailNoRevision',
        params: { day, completed: sessionsCompleted, planned: eligibleDays.length },
      },
    };
  } else if (managedStall) {
    focus = {
      kind: 'stall',
      headline: `Break the ${managedStall.exercise} plateau`,
      detail: `${managedStall.exercise} has not moved in ${managedStall.sessionsStalled} of the last ${managedStall.sessionsAnalyzed} sessions. A stimulus change is proposed — approve it in Train when you are ready.`,
      headlineI18n: { key: 'weeklyReview.focusStallHeadline', params: { exercise: managedStall.exercise } },
      detailI18n: {
        key: 'weeklyReview.focusStallDetail',
        params: {
          exercise: managedStall.exercise,
          stalled: managedStall.sessionsStalled,
          analyzed: managedStall.sessionsAnalyzed,
        },
      },
    };
  } else if (progressions.length > 0) {
    focus = {
      kind: 'progression',
      headline: 'Progression is working — keep the rhythm',
      detail: `${progressions[0].exerciseName} earned a progression this week. The block is doing its job; next week, same plan, executed the same way.`,
      headlineI18n: { key: 'weeklyReview.focusProgressHeadline' },
      detailI18n: {
        key: 'weeklyReview.focusProgressDetail',
        params: { exercise: progressions[0].exerciseName },
      },
    };
  } else if (trainedDays.size > 0) {
    // Gauntlet Cycle 2 (B-01, second facet): the consistency fallback
    // used to key on sessionsCompleted, which counts SCHEDULED days
    // only — so a week with real but unscheduled training fell through
    // to the quiet branch and the dialog claimed "No sessions were
    // logged this week" while showing tonnage. "Showed up" must count
    // days actually trained (scheduled + unscheduled). sessionsCompleted
    // itself is unchanged (adherence metric, SESSIONS DONE x/y).
    const trainedCount = trainedDays.size;
    focus = {
      kind: 'consistency',
      headline: 'Consistency is the win this week',
      detail: `You showed up for ${trainedCount} session${trainedCount === 1 ? '' : 's'}. No stalls, no flags — stacking weeks like this is exactly how the numbers move.`,
      headlineI18n: { key: 'weeklyReview.focusConsistencyHeadline' },
      detailI18n: {
        key:
          trainedCount === 1
            ? 'weeklyReview.focusConsistencyDetailOne'
            : 'weeklyReview.focusConsistencyDetailMany',
        params: { count: trainedCount },
      },
    };
  } else {
    focus = {
      kind: 'consistency',
      headline: 'A quiet week — no judgement, just a restart',
      detail: 'No sessions were logged this week, so there is nothing to analyze and nothing to fix. The plan is still there; the next session is the only target.',
      headlineI18n: { key: 'weeklyReview.focusQuietHeadline' },
      detailI18n: { key: 'weeklyReview.focusQuietDetail' },
    };
  }

  return {
    weekMonday: monday,
    weekSunday: sunday,
    // Eligible days only (UI-1b-02): days before the user's data
    // began are not "planned" — the plan did not exist on them.
    sessionsPlanned: eligibleDays.length,
    sessionsCompleted,
    missedDays,
    tonnageKg,
    tonnageDeltaPct,
    volumeHighlights,
    prs,
    recoveryLines,
    recoveryLinesI18n,
    coachLines,
    coachLinesI18n,
    painEscalation,
    painEscalationI18n,
    focus,
    revisions,
    seen: false,
  };
}

/** The Monday of the most recent COMPLETED week, relative to today. */
export function lastCompletedWeekMonday(todayStr: string): string {
  return addDaysStr(mondayOfStr(todayStr), -7);
}

// ─────────────────────────────────────────────────────────────────────────────
// Session debrief — "Vs your block"
// ─────────────────────────────────────────────────────────────────────────────

export interface SessionDebrief {
  lines: string[];
  cue: string;
}

export interface CompletedExerciseShape {
  name: string;
  sets: { reps: number; weight?: number; unit?: string; completed?: boolean; status?: string; rpe?: number }[];
}

export function buildSessionDebrief(input: {
  workoutName: string;
  exercises: CompletedExerciseShape[];
  plannedWorkouts: PlannedWorkout[];
  coachBlocks: CoachBlocksState;
  dateStr: string;
  unit: Unit;
}): SessionDebrief | null {
  const plan =
    input.plannedWorkouts.find(
      (p) => p.name.trim().toLowerCase() === input.workoutName.trim().toLowerCase()
    ) ?? null;
  if (!plan) return null;

  const lines: string[] = [];
  let cue: string | null = null;
  let weekType: string | null = null;
  let anyManaged = false;

  for (const ex of input.exercises) {
    const resolved = resolveManagedPolicy(input.coachBlocks, plan.id, ex.name, input.dateStr);
    if (!resolved) continue;
    anyManaged = true;
    if (!weekType) weekType = resolved.weekType;
    const planEx = plan.exercises.find(
      (pe) => canonicalizeExerciseName(pe.name) === canonicalizeExerciseName(ex.name)
    );
    // §17: the one resolver — the old dual read (raw boolean OR
    // status) disagreed with it on flag-less legacy sets. (The cast:
    // this input shape carries unit as a loose string.)
    const done = ex.sets.filter((s) => isSetCompleted(s as WorkoutSet));
    const working = done.filter((s) => s.reps > 0);
    if (!planEx || working.length === 0) continue;
    const topReps = Math.max(...working.map((s) => s.reps));
    const scheme = resolved.scheme;

    if (scheme.kind !== 'bodyweight' && topReps >= scheme.repMax && working.length >= (planEx.targetSets || 1)) {
      const inc =
        scheme.incrementKg != null
          ? formatVolume(scheme.incrementKg, input.unit)
          : '';
      lines.push(
        `${ex.name} hit the top of its ${scheme.repMin}–${scheme.repMax} range on every set — next session adds ${inc}. That is the scheme working exactly as written.`
      );
      if (!cue) cue = `Next time on ${ex.name}: take the ${inc} jump — you earned it today.`;
    } else if (working.length < (planEx.targetSets || 0) || topReps < (planEx.targetReps || 0)) {
      lines.push(
        `${ex.name}: ${working.length} of ${planEx.targetSets} sets landed, top set ${topReps} reps vs the ${planEx.targetReps}-rep target. The load holds — repeatability comes before weight.`
      );
      if (!cue) cue = `Next time, protect ${ex.name} first — full sets before anything else.`;
    }
  }

  if (!anyManaged) return null;

  if (weekType === 'deload') {
    lines.unshift('Deload week: today was supposed to feel easier. Loads held by design — the fatigue clearing now is what the test week measures.');
  } else if (weekType === 'test') {
    lines.unshift('Test week: today measured what the block built. Whatever the top sets said, that is the new baseline for the next block.');
  }

  if (lines.length === 0) {
    lines.push('Everything landed as planned — no misses, no ceilings hit. Weeks like this are the block working quietly.');
  }
  return { lines: lines.slice(0, 3), cue: cue ?? 'Same plan next session — consistency is the cue this week.' };
}

// ─────────────────────────────────────────────────────────────────────────────
// Block debrief
// ─────────────────────────────────────────────────────────────────────────────

export interface BlockDebrief {
  blockName: string;
  completionLine: string;
  /** LIVE-P1-03: same line as a localizable struct. */
  completionI18n?: LocalizedSentence;
  liftChanges: { name: string; fromKg: number | null; toKg: number | null; line: string }[];
  learned: string[];
  endDate: string;
}

export function buildBlockDebrief(input: {
  block: ActiveCoachBlock;
  workouts: WorkoutEntry[];
  plannedWorkouts: PlannedWorkout[];
  weeklySchedule: WeeklySchedule;
  athleteModel: AthleteModel | null;
}): BlockDebrief {
  const { block, workouts } = input;
  const endDate = addDaysStr(block.startMonday, block.weeks.length * 7 - 1);
  const testMonday = addDaysStr(block.startMonday, (block.weeks.length - 1) * 7);

  // Completion: scheduled block sessions vs days trained in the window.
  const blockPlans = input.plannedWorkouts.filter((p) => block.planIds.includes(p.id));
  const planDays = WEEKDAYS.filter((d) => {
    // §18: via the one read (dayPlanRef).
    const ref = dayPlanRef(input.weeklySchedule[d]);
    return ref.kind === 'plan' && block.planIds.includes(ref.planId);
  });
  const plannedPerWeek = planDays.length || blockPlans.length;
  const plannedTotal = plannedPerWeek * block.weeks.length;
  let completedTotal = 0;
  for (let w = 0; w < block.weeks.length; w++) {
    const wMonday = addDaysStr(block.startMonday, w * 7);
    const trained = new Set(
      workouts.filter((x) => inWeek(x.date, wMonday)).map((x) => weekdayOf(x.date))
    );
    completedTotal += planDays.filter((d) => trained.has(d)).length;
  }
  const pct = plannedTotal > 0 ? Math.round((completedTotal / plannedTotal) * 100) : 0;
  const completionLine =
    plannedTotal > 0
      ? `You completed ${completedTotal} of ${plannedTotal} planned block sessions (${pct}%).`
      : 'The block ran its course.';

  // Per-main-lift e1RM: first week vs test week.
  const liftChanges: BlockDebrief['liftChanges'] = [];
  const seenCompounds = new Set<string>();
  for (const scheme of block.schemes) {
    const compound = mainCompoundKey(scheme.displayName);
    if (!compound || seenCompounds.has(compound)) continue;
    seenCompounds.add(compound);
    const fromKg = bestE1rmInWindow(workouts, compound, block.startMonday, addDaysStr(block.startMonday, 6));
    const toKg = bestE1rmInWindow(workouts, compound, testMonday, endDate);
    if (fromKg === null && toKg === null) continue;
    const line =
      fromKg !== null && toKg !== null
        ? toKg > fromKg
          ? `${scheme.displayName}: estimated 1RM ${formatVolume(fromKg, 'kg')} → ${formatVolume(toKg, 'kg')} (+${formatVolume(round1(toKg - fromKg), 'kg')} across the block).`
          : `${scheme.displayName}: estimated 1RM held at about ${formatVolume(toKg, 'kg')} — no gain this block, which the next block's focus takes into account.`
        : `${scheme.displayName}: estimated 1RM now about ${formatVolume(toKg ?? fromKg ?? 0, 'kg')}`;
    liftChanges.push({ name: scheme.displayName, fromKg, toKg, line });
  }

  const learned = (input.athleteModel?.topFacts ?? [])
    .filter((f) => f && typeof f.text === 'string' && f.text.length > 0)
    .slice(0, 3)
    .map((f) => f.text);

  return {
    blockName: block.name,
    completionLine,
    completionI18n:
      plannedTotal > 0
        ? {
            key: 'weeklyReview.debriefCompletion',
            params: { completed: completedTotal, planned: plannedTotal, pct },
          }
        : { key: 'weeklyReview.debriefNoPlan' },
    liftChanges,
    learned,
    endDate,
  };
}
