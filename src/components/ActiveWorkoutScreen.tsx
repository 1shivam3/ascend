'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import {
  X,
  Camera,
  Plus,
  Trash2,
  Timer,
  Play,
  Pause,
  RotateCcw,
  Check,
  ChevronLeft,
  ChevronRight,
  Flame,
  Dumbbell,
  Trophy,
  ArrowRight,
  AlertTriangle,
  Sparkles,
  Bot,
  Layers,
  ArrowRightLeft,
  Edit2,
  Mic,
  Zap,
  MoreHorizontal,
  Search,
} from 'lucide-react';
import { useStore, shouldAutosaveDraft, draftExercisesHaveMeaningfulContent } from '@/lib/store';
import { useShallow } from 'zustand/react/shallow';
import { useRestTimer, useRestTimerSnapshot, type RestTimer } from '@/lib/use-rest-timer';
import { computeSessionBest, gateSessionOutcome, outcomeNote, priorPRBests } from '@/lib/pr-reevaluation';
import { getDemoForExercise } from '@/lib/exercise-media';
import FormCuesSheet from '@/components/FormCuesSheet';
import dynamic from 'next/dynamic';
import SheetSkeleton from '@/components/SheetSkeleton';
// PERF-8: Form Coach (MediaPipe pose stack) loads on first open,
// matching HomePage — never in the workout screen's initial chunk.
// P2-U5: skeleton while the chunk loads (already mount-on-open).
const FormCoachModal = dynamic(() => import('@/features/form-coach/components/FormCoachModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
import type { FormExerciseId } from '@/features/form-coach/analyzers/ExerciseAnalyzer';
import { WorkoutExercise, WorkoutSet, WorkoutEntry, PersonalRecord, AthleteGoal, ATHLETE_GOAL_CONFIGS, SetExecutionStatus, isSetCompleted, DEFAULT_GOALS, resolvePrimaryGoal, Unit } from '@/lib/types';
import { isMainCompoundLift, calculateOneRepMax, getEquipmentType, getExerciseList, isBodyweightExercise, isDumbbellExercise, getEffectiveExerciseLoad } from '@/lib/strength-standards';
import {
  EXERCISE_LIBRARY,
  ExerciseItem,
  searchExercises,
  getExerciseMuscle,
  getExerciseFormCues,
} from '@/lib/exercise-library';
import {
  getLastExercisePerformance,
  getProgressionRecommendation,
  getFilteredSubstitutes,
  getPainSwapFallbacks,
  getExercisePrescription,
  isActiveSetCompleted,
  finalizeWorkoutExercises,
  getExecutedExercises,
  getNextSessionTarget,
  setNeedsWeightPrompt,
  prefillUnsetSetsFromHistory,
  getWorkingSetWeight,
  applyExerciseEffortRating,
  clampWorkoutWeight,
  clampWorkoutReps,
  sanitizeActiveWorkoutExercises,
  renameActiveExercise,
  MAX_WORKOUT_WEIGHT_KG,
} from '@/lib/workout-engine';
import { calculatePlates, PlateInfo, BARBELL_PRESETS } from '@/lib/plate-calculator';
import { calculateExerciseVolumeKg } from '@/lib/volume';
import { getElapsedSeconds, getSessionDuration } from '@/lib/workout-elapsed';
import { compareSetAdherence } from '@/lib/workout-adherence';
import { useToast } from '@/components/ui/Toast';
import { CollapsibleDetails } from '@/components/ui/CollapsibleDetails';
import { resolveWorkoutMode } from '@/lib/workout-mode';
import { getPackedGymSwapsForNames } from '@/lib/crowded-gym';
import { useTranslation, type StringKey } from '@/lib/i18n';
import VoiceWorkoutLoggerModal from '@/components/VoiceWorkoutLoggerModal';
import ConstraintAdapterModal from '@/components/ConstraintAdapterModal';
import ExerciseSelectorModal from '@/components/ExerciseSelectorModal';
import { VoiceWorkoutResult, applyVoiceResultToExercises } from '@/lib/voice-logger';
import { useAppNavigation } from '@/lib/navigation';
import { playRestDoneChime, unlockRestAudio } from '@/lib/rest-chime';
import {
  cancelRestDoneNotification,
  scheduleRestDoneNotification,
} from '@/lib/local-notifications';
import { safeRandomId, getLocalTodayStr, getLocalDateOfTimestamp, formatDuration } from '@/lib/formatters';
import ConfirmationModal from '@/components/ConfirmationModal';
import { DEFAULT_BODYWEIGHT_KG } from '@/lib/defaults';
import { kgToLbs, lbsToKg, convertWeight } from '@/lib/units';

interface ActiveWorkoutScreenProps {
  initialExercises: WorkoutExercise[];
  workoutName?: string;
  planId?: string;
  /** Epoch ms when the session originally started (restored on resume so the timer doesn't reset). */
  initialSessionStartTime?: number;
  onFinish: (workout: WorkoutEntry, newPRsCount: number) => void;
  onCancel: () => void;
  onPause?: () => void;
}

function getPlateSummary(targetWeight: number, unit: 'kg' | 'lbs' = 'kg'): string | null {
  const barWeight = unit === 'lbs' ? 45 : 20;
  if (!targetWeight || !Number.isFinite(targetWeight) || targetWeight <= barWeight) return null;
  const res = calculatePlates(targetWeight, barWeight, unit);
  if (!res.plates || res.plates.length === 0) return null;
  const parts = res.plates.map((p) => (p.count > 1 ? `${p.count}×${p.weight}` : `${p.weight}`));
  // FUNC-87: surface the unloadable remainder instead of hiding it.
  const remainderNote = res.remainder > 0 ? ` (${res.remainder} ${unit} short)` : '';
  return `${parts.join(' + ')} /side${remainderNote}`;
}

/**
 * P0-1 priority (a): once a set is completed with a real weight, the
 * remaining untouched sets of the same exercise inherit its weight
 * and reps — the athlete should never face a second blank set.
 */
function propagateCompletedSetValues(sets: WorkoutSet[], completedIdx: number): WorkoutSet[] {
  const done = sets[completedIdx];
  if (!done || !isActiveSetCompleted(done)) return sets;
  const w = done.weight;
  if (typeof w !== 'number' || isNaN(w) || w <= 0) return sets;
  let changed = false;
  const next = sets.map((s, j) => {
    if (j > completedIdx && !isActiveSetCompleted(s) && s.status !== 'skipped' && s.weight === undefined && !s.weightCleared) {
      changed = true;
      // FUNC-45: convert into the receiving set's unit.
      const weight = Math.round(convertWeight(w, done.unit ?? 'kg', s.unit ?? done.unit ?? 'kg') * 10) / 10;
      return { ...s, weight, reps: done.reps };
    }
    return s;
  });
  return changed ? next : sets;
}

function triggerHaptic(type: 'set_complete' | 'rest_done' | 'pr_hit') {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return;
  try {
    if (type === 'set_complete') {
      navigator.vibrate([45, 35, 45]);
    } else if (type === 'rest_done') {
      navigator.vibrate([120, 80, 120, 80, 240]);
    } else if (type === 'pr_hit') {
      navigator.vibrate([60, 40, 80, 40, 120]);
    }
  } catch {
    // Ignore unsupported vibration
  }
}

/** Compact crowded-gym swap banner: one line, Swap / Keep. */
function PackedSwapBanner({
  text,
  swapLabel,
  keepLabel,
  onSwap,
  onKeep,
  compact = false,
}: {
  text: string;
  swapLabel: string;
  keepLabel: string;
  onSwap: () => void;
  onKeep: () => void;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-accent/10 border border-accent/30 animate-fade-in ${
        compact ? '' : 'mb-4'
      }`}
    >
      <span className="text-xs font-semibold text-text-primary leading-snug">{text}</span>
      <span className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onSwap}
          className="px-2.5 py-1.5 min-h-[44px] rounded-lg bg-accent text-accent-on text-xs font-bold active:scale-95 transition-all cursor-pointer"
        >
          {swapLabel}
        </button>
        <button
          type="button"
          onClick={onKeep}
          className="px-2.5 py-1.5 min-h-[44px] rounded-lg bg-bg-secondary border border-border text-xs font-semibold text-text-secondary active:scale-95 transition-all cursor-pointer"
        >
          {keepLabel}
        </button>
      </span>
    </div>
  );
}

/**
 * Form Coach's analyzers and the library exercises each one grades.
 * The in-workout entry is offered only during exercises an analyzer
 * grades, and presets that exercise so the analyzer is chosen by the
 * workout context (detection still runs and can flag a mismatch).
 * Matching is by library exercise NAME and stays deliberately narrow:
 * only movements whose filmed pattern the analyzer actually measures
 * are mapped. Notably NOT mapped: seated / chest-supported / inverted
 * rows (not a held hinge), upright rows, leg curls and wrist curls
 * (not bicep curls), incline/decline/smith/machine bench presses
 * (not the flat supine pattern), front raises (indistinguishable
 * from lateral raises in 2D — they auto-detect as raises instead),
 * push press and Arnold press, side plank (a different hold), and
 * single-leg split squats route to the LUNGE analyzer (the split
 * stance is its pattern), never to the bilateral squat analyzer.
 * Goblet and front squats preset 'squat'; the grip classifier stamps
 * the variant identity when it is confident. Standalone entries
 * (Train tools, Home) always open the modal in auto-detect mode.
 */
function formCoachPresetForExercise(name?: string | null): FormExerciseId | null {
  if (!name) return null;
  const n = name.toLowerCase();
  if (n.includes('deadlift')) return 'deadlift';
  if (
    n.includes('bench press') &&
    !n.includes('incline') &&
    !n.includes('decline') &&
    !n.includes('smith') &&
    !n.includes('machine')
  ) {
    return 'bench-press';
  }
  if (
    n.includes('bent-over row') ||
    n.includes('pendlay') ||
    n.includes('t-bar') ||
    n.includes('single-arm dumbbell row')
  ) {
    return 'bent-over-row';
  }
  if (n.includes('curl') && !n.includes('leg') && !n.includes('wrist')) return 'bicep-curl';
  if (n.includes('overhead press') || n.includes('shoulder press')) return 'overhead-press';
  if (n.includes('lateral raise')) return 'lateral-raise';
  if (n.includes('lunge') || n.includes('split squat')) return 'lunge';
  if (n.includes('push-up') || n.includes('push up')) return 'push-up';
  if (n.includes('front plank')) return 'plank';
  if (n.includes('squat')) return 'squat';
  return null;
}


/**
 * PERF-6 leaf: owns the 1 s elapsed tick so only this span
 * re-renders each second. Elapsed is DERIVED from the persisted
 * start timestamp on every tick (J2.3), so a throttled interval or
 * remount can never leave a stale/reset value behind.
 */
function ElapsedTimer({ sessionStartTime }: { sessionStartTime: number }) {
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(() =>
    getElapsedSeconds(sessionStartTime, Date.now()),
  );
  useEffect(() => {
    setElapsedSeconds(getElapsedSeconds(sessionStartTime, Date.now()));
    const timer = setInterval(() => {
      setElapsedSeconds(getElapsedSeconds(sessionStartTime, Date.now()));
    }, 1000);
    return () => clearInterval(timer);
  }, [sessionStartTime]);
  const mins = Math.floor(elapsedSeconds / 60);
  const secs = elapsedSeconds % 60;
  return <span>{`${mins}:${secs.toString().padStart(2, '0')}`}</span>;
}

/**
 * P2-P2 leaf (Batch 13c): the floating rest pill + popover. This
 * component — not the screen root — subscribes to the rest timer,
 * so the 1 s tick re-renders only this pill (PERF-6 ElapsedTimer
 * pattern). Commands go through the stable timer controls.
 */
function RestTimerPill({
  timer,
  defaultRestDuration,
  isRestPopoverOpen,
  setIsRestPopoverOpen,
  hasCompletedSetSummary,
  bottomClass,
}: {
  timer: RestTimer;
  defaultRestDuration: number;
  isRestPopoverOpen: boolean;
  setIsRestPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  hasCompletedSetSummary: boolean;
  bottomClass: string;
}) {
  const { t } = useTranslation();
  const snapshot = useRestTimerSnapshot(timer);
  const restSecondsLeft = snapshot.secondsLeft;
  const isRestRunning = snapshot.status === 'running';
  const isRestFinished = snapshot.status === 'finished';
  const formatTime = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };
  return (
    <>
      {/* ── Single Small Floating Rest Timer Button ───────────────────────── */}
      {/* Open-items J2.1: render only while a rest timer is genuinely
          active (running, paused with time left, or just finished) —
          before the first completed set this pill showed a "1:30"
          countdown the user never started. */}
      {(isRestRunning || isRestFinished || restSecondsLeft > 0) && (
      <div className={`fixed right-4 z-40 flex flex-col items-end gap-1.5 select-none pointer-events-auto ${bottomClass}`}>
        {/* A11Y-06 (final certification): screen-reader rest-end
            announcement. The countdown readouts carry role="timer"
            (implicit aria-live="off", so no per-second spam); this
            polite region speaks exactly once, when rest completes —
            the chime/notification alone carried that signal before. */}
        <span aria-live="polite" className="sr-only">
          {isRestFinished ? `${t('workout.restTimer')}: ${t('workout.ready')}` : ''}
        </span>
        {isRestPopoverOpen && (
          <div className="bg-bg-card/95 backdrop-blur-md border border-border shadow-2xl rounded-2xl p-2 flex items-center gap-1.5 animate-scale-in">
            {/* Micro-fix L4 (round 2): the popover carries the countdown
                itself, so hiding the pill while it is open loses nothing. */}
            <span role="timer" className="px-1 font-mono text-xs font-bold text-text-primary tabular-nums">
              {isRestFinished
                ? t('workout.ready')
                : formatTime(restSecondsLeft > 0 ? restSecondsLeft : defaultRestDuration)}
            </span>
            <button
              type="button"
              onClick={() => timer.adjust(-30)}
              className="px-2 py-2 min-h-[44px] rounded-lg bg-bg-secondary text-text-muted hover:text-text-primary text-xs font-mono font-bold active:scale-95 transition-all cursor-pointer"
              title={t('active.subtract30')}
            >
              -30s
            </button>
            <button
              type="button"
              onClick={() => timer.adjust(30)}
              className="px-2 py-2 min-h-[44px] rounded-lg bg-bg-secondary text-accent-text hover:bg-accent/15 text-xs font-mono font-bold active:scale-95 transition-all cursor-pointer"
              title={t('active.add30')}
            >
              +30s
            </button>
            <button
              type="button"
              onClick={() => timer.togglePause()}
              className="px-2 py-2 min-h-[44px] rounded-lg bg-bg-secondary text-text-secondary hover:text-text-primary text-xs font-semibold active:scale-95 transition-all cursor-pointer"
            >
              {isRestRunning ? t('workout.pause') : t('workout.resume')}
            </button>
            <button
              type="button"
              onClick={() => {
                timer.skip();
                setIsRestPopoverOpen(false);
              }}
              className="px-2.5 py-2 min-h-[44px] rounded-lg bg-accent text-accent-on text-xs font-bold active:scale-95 transition-all cursor-pointer"
            >
              {t('workout.skip')}
            </button>
            {/* Micro-fix L4 (round 2): collapse-only close. The pill hides
                while the popover is open, so without this the only
                non-destructive close on mobile would be Escape (which
                has no mobile equivalent); Skip kills the timer. */}
            <button
              type="button"
              onClick={() => setIsRestPopoverOpen(false)}
              aria-label={t('common.close')}
              className="px-2 py-2 min-h-[44px] rounded-lg bg-bg-secondary text-text-muted hover:text-text-primary text-xs font-bold active:scale-95 transition-all cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Micro-fix L4 (round 2): one timer UI at a time — while the Set
            Complete overlay is open it IS the timer, so the pill hides and
            the two never count side by side. After Next Set the pill
            returns, showing the still-running timer (rest deliberately
            spans into next-set setup; that is one timer, not a second
            one). Same rule for the popover: while it is open IT is the
            timer (it now carries the countdown readout), so the pill
            hides until it closes. */}
        {!hasCompletedSetSummary && !isRestPopoverOpen && (
        <button
          type="button"
          onClick={() => {
            if (isRestFinished) {
              timer.skip();
            } else if (!isRestRunning && restSecondsLeft === 0) {
              timer.start();
            } else {
              setIsRestPopoverOpen((prev) => !prev);
            }
          }}
          className={`flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-full shadow-xl backdrop-blur-md font-mono text-xs font-bold transition-all active:scale-95 cursor-pointer border ${
            isRestFinished
              ? 'bg-emerald-500/20 border-emerald-500 text-emerald-800 dark:text-emerald-400'
              : isRestRunning
              ? 'bg-bg-card/95 border-accent text-accent-text shadow-accent/20'
              : 'bg-bg-card/90 border-border text-text-secondary hover:text-text-primary hover:border-accent/40'
          }`}
          title={isRestRunning ? t('workout.timerControls') : t('workout.restTimer')}
        >
          <Timer className={`w-3.5 h-3.5 ${isRestRunning ? 'text-accent' : 'text-text-muted'}`} />
          {/* Live-fix L4: idle shows the preset that WILL start
              (defaultRestDuration, per current lift/reps) — not the stale
              goal rest total — so pill and overlay always agree. */}
          <span role="timer">
            {isRestFinished
              ? t('workout.ready')
              : formatTime(restSecondsLeft > 0 ? restSecondsLeft : defaultRestDuration)}
          </span>
        </button>
        )}
      </div>
      )}
    </>
  );
}

/**
 * P2-P2 leaf (Batch 13c): Set Complete overlay countdown +
 * controls — subscribes to the rest timer so the overlay's big
 * readout ticks without re-rendering the workout screen root.
 */
function RestTimerCountdown({
  timer,
  defaultRestDuration,
}: {
  timer: RestTimer;
  defaultRestDuration: number;
}) {
  const { t } = useTranslation();
  const snapshot = useRestTimerSnapshot(timer);
  const restSecondsLeft = snapshot.secondsLeft;
  const isRestRunning = snapshot.status === 'running';
  const isRestFinished = snapshot.status === 'finished';
  const formatTime = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };
  return (
    <>
        {/* Live Rest Timer Countdown */}
        <div className="pt-6 pb-2 space-y-2 w-full max-w-xs">
          <span className="text-2xs font-bold uppercase tracking-wider text-[#A5A096] font-mono block">
            {t('workout.restTimer')}
          </span>
          <div role="timer" aria-label={t('workout.restTimer')} className="text-5xl sm:text-6xl font-black font-mono text-[#F3F0E7] tabular-nums tracking-tight">
            {isRestFinished
              ? t('workout.ready')
              : formatTime(restSecondsLeft > 0 ? restSecondsLeft : defaultRestDuration)}
          </div>

          {/* Timer Controls */}
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => timer.adjust(-30)}
              className="px-3 py-1.5 min-h-[44px] rounded-lg bg-[#212420] border border-[#2C302B] text-xs font-mono text-[#A5A096] hover:text-[#F3F0E7] transition-colors cursor-pointer"
            >
              -30s
            </button>
            <button
              type="button"
              onClick={() => timer.togglePause()}
              className="px-4 py-1.5 min-h-[44px] rounded-lg bg-[#212420] border border-[#2C302B] text-xs font-bold text-[#F3F0E7] flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {isRestRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isRestRunning ? t('workout.pause') : t('workout.resume')}</span>
            </button>
            <button
              type="button"
              onClick={() => timer.adjust(30)}
              className="px-3 py-1.5 min-h-[44px] rounded-lg bg-[#212420] border border-[#2C302B] text-xs font-mono text-[#A5A096] hover:text-[#F3F0E7] transition-colors cursor-pointer"
            >
              +30s
            </button>
          </div>
        </div>
    </>
  );
}

export default function ActiveWorkoutScreen({
  initialExercises,
  workoutName = 'Workout Session',
  planId,
  initialSessionStartTime,
  onFinish,
  onCancel,
  onPause,
}: ActiveWorkoutScreenProps) {
  const { profile, workouts, addPR, prs, saveWorkoutDraft, trainingDecisions, uiPreferences } = useStore(
    useShallow((s) => ({
      profile: s.profile,
      workouts: s.workouts,
      addPR: s.addPR,
      prs: s.prs,
      saveWorkoutDraft: s.saveWorkoutDraft,
      trainingDecisions: s.trainingDecisions,
      uiPreferences: s.uiPreferences,
    })),
  );
  const clearWorkoutDraft = useStore((state) => state.clearWorkoutDraft);
  // UX redesign Stage 4 — perform view follows app density unless pinned.
  const workoutMode = resolveWorkoutMode(uiPreferences.density, uiPreferences.workoutModeOverride);
  const density = uiPreferences.density === 'detailed' ? 'detailed' : 'simple';
  const toggleUserMode = useStore((state) => state.toggleUserMode);
  const toast = useToast();
  const userUnit = profile?.unit || 'kg';

  // Athlete goal personalization — single source of truth via resolvePrimaryGoal
  const primaryGoal: AthleteGoal = resolvePrimaryGoal(profile?.goals);
  const goalConfig = ATHLETE_GOAL_CONFIGS[primaryGoal] || ATHLETE_GOAL_CONFIGS.build_muscle;

  // Beginner mode: one set at a time & exercise effort prompt
  const [activeSetIdx, setActiveSetIdx] = useState<number>(0);
  const [showEffortPrompt, setShowEffortPrompt] = useState<boolean>(false);
  const [exerciseToRemove, setExerciseToRemove] = useState<number | null>(null);
  const [effortChosen, setEffortChosen] = useState<'easy' | 'good' | 'hard' | null>(null);
  // FUNC-49: effort-answered state lives on the exercise itself
  // (effortRating), not an index set that shifts on remove/rename.
  const [showFirstTimeTips, setShowFirstTimeTips] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      try {
        return !localStorage.getItem('ascend_workout_tips_seen') && workouts.length === 0;
      } catch {
        return false;
      }
    }
    return false;
  });

  const dismissFirstTimeTips = () => {
    setShowFirstTimeTips(false);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('ascend_workout_tips_seen', 'true');
      } catch {}
    }
  };

  const defaultTargetReps = useMemo(() => {
    const { min, max } = goalConfig.defaultRepRange;
    return Math.round((min + max) / 2);
  }, [goalConfig.defaultRepRange]);

  const availableExercises = useMemo(() => getExerciseList(), []);

  // Session state
  const [exercises, setExercises] = useState<WorkoutExercise[]>(() => {
    // FUNC-49: no fabricated Bench Press for an empty session — the
    // screen renders its empty state and the athlete adds exercise 1.
    if (!initialExercises || initialExercises.length === 0) return [];
    // FUNC-49: sanitize resumed values (Infinity/negative/invalid).
    return sanitizeActiveWorkoutExercises(initialExercises, userUnit).map((e) => {
      const isBW = isBodyweightExercise(e.name);
      const rawSets = e.sets.length > 0 ? e.sets : [
        { weight: isBW ? 0 : undefined, reps: defaultTargetReps, unit: userUnit, completed: false, status: 'pending' as const },
      ];
      // Heal old fabricated 0 placeholders on pending loaded sets.
      const healedSets = isBW
        ? rawSets
        : rawSets.map((set) =>
            !isActiveSetCompleted(set) &&
            set.weight === 0 &&
            !(typeof set.prescribedWeight === 'number' && set.prescribedWeight > 0)
              ? { ...set, weight: undefined }
              : set
          );
      const lastPerfForExercise = isBW || !e.name
        ? null
        : getLastExercisePerformance(e.name, workouts, userUnit);
      const finalSets = isBW
        ? healedSets
        : prefillUnsetSetsFromHistory(healedSets, lastPerfForExercise?.sets);
      return { ...e, sets: finalSets };
    });
  });

  const [activeExerciseIdx, setActiveExerciseIdx] = useState<number>(0);
  // Restored from the draft on resume so the timer keeps counting instead of resetting to 0:00.
  const [sessionStartTime] = useState<number>(() => initialSessionStartTime || Date.now());
  // PERF-6: elapsed ticking lives in the ElapsedTimer leaf below —
  // a 1 s setState at this root re-rendered the whole 4.4k-line
  // screen every second of every workout.

  // Modals & Panels
  const [isPlateModalOpen, setIsPlateModalOpen] = useState(false);
  const plateModalRef = useRef<HTMLDivElement>(null); const { dialogProps: plateDialogProps } = useModalA11y(plateModalRef, isPlateModalOpen, () => setIsPlateModalOpen(false));
  // FUNC-88: unit-aware default (60 kg / 135 lbs).
  const [plateTargetWeight, setPlateTargetWeight] = useState<number>(() =>
    userUnit === 'lbs' ? 135 : 60,
  );
  const [isFinishModalOpen, setIsFinishModalOpen] = useState(false);
  const finishModalRef = useRef<HTMLDivElement>(null); const { dialogProps: finishDialogProps } = useModalA11y(finishModalRef, isFinishModalOpen, () => setIsFinishModalOpen(false));
  // QA4-028: double-submit guard for workout finish — the workout id is
  // minted inside handleConfirmFinish, so a fast double-tap would save
  // two distinct workouts. Ref blocks re-entry synchronously; state
  // disables the button.
  const [isFinishing, setIsFinishing] = useState(false);
  const isFinishingRef = useRef(false);
  const [isWarmupModalOpen, setIsWarmupModalOpen] = useState(false);
  const warmupModalRef = useRef<HTMLDivElement>(null); const { dialogProps: warmupDialogProps } = useModalA11y(warmupModalRef, isWarmupModalOpen, () => setIsWarmupModalOpen(false));
  const [isDiscardConfirmOpen, setIsDiscardConfirmOpen] = useState(false);
  const discardConfirmRef = useRef<HTMLDivElement>(null); const { dialogProps: discardDialogProps } = useModalA11y(discardConfirmRef, isDiscardConfirmOpen, () => setIsDiscardConfirmOpen(false));
  const [isAddExerciseModalOpen, setIsAddExerciseModalOpen] = useState(false);
  const [isSwapModalOpen, setIsSwapModalOpen] = useState(false);
  const swapModalRef = useRef<HTMLDivElement>(null); const { dialogProps: swapDialogProps } = useModalA11y(swapModalRef, isSwapModalOpen, () => setIsSwapModalOpen(false));
  const [swapReason, setSwapReason] = useState<'equipment' | 'hurts' | 'too_hard' | 'prefer_other'>('equipment');
  const trainingProfile = useStore((state) => state.trainingProfile);
  const setTrainingProfile = useStore((state) => state.setTrainingProfile);
  const [isVoiceModalOpen, setIsVoiceModalOpen] = useState(false);
  const [isAdaptModalOpen, setIsAdaptModalOpen] = useState(false);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const [isExerciseJumpOpen, setIsExerciseJumpOpen] = useState(false);
  const exerciseJumpRef = useRef<HTMLDivElement>(null); const { dialogProps: exerciseJumpDialogProps } = useModalA11y(exerciseJumpRef, isExerciseJumpOpen, () => setIsExerciseJumpOpen(false));
  // Crowded-gym mode — per session, never persisted. When ON, every
  // remaining exercise gets a one-tap dumbbell/bodyweight swap banner;
  // accepted swaps are real session changes and stay when it's OFF.
  const [gymPacked, setGymPacked] = useState(false);
  const [packedDismissed, setPackedDismissed] = useState<Set<string>>(new Set());
  const { t, language } = useTranslation();
  const [isEditingName, setIsEditingName] = useState(false);
  const [localExerciseName, setLocalExerciseName] = useState('');
  const renameContainerRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [selectedSuggestionIdx, setSelectedSuggestionIdx] = useState<number>(-1);
  const [isChangeExerciseModalOpen, setIsChangeExerciseModalOpen] = useState<boolean>(false);
  const [weightInputStr, setWeightInputStr] = useState<string | null>(null);

  const { registerBackHandler } = useAppNavigation();

  // Sub-sheet back handlers
  useEffect(() => {
    if (isDiscardConfirmOpen) {
      return registerBackHandler(() => { setIsDiscardConfirmOpen(false); return true; }, 120);
    }
  }, [isDiscardConfirmOpen, registerBackHandler]);

  useEffect(() => {
    if (isFinishModalOpen) {
      return registerBackHandler(() => { setIsFinishModalOpen(false); return true; }, 110);
    }
  }, [isFinishModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isPlateModalOpen) {
      return registerBackHandler(() => { setIsPlateModalOpen(false); return true; }, 110);
    }
  }, [isPlateModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isWarmupModalOpen) {
      return registerBackHandler(() => { setIsWarmupModalOpen(false); return true; }, 110);
    }
  }, [isWarmupModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isAddExerciseModalOpen) {
      return registerBackHandler(() => { setIsAddExerciseModalOpen(false); return true; }, 110);
    }
  }, [isAddExerciseModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isVoiceModalOpen) {
      return registerBackHandler(() => { setIsVoiceModalOpen(false); return true; }, 110);
    }
  }, [isVoiceModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isAdaptModalOpen) {
      return registerBackHandler(() => { setIsAdaptModalOpen(false); return true; }, 110);
    }
  }, [isAdaptModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isMoreMenuOpen) {
      return registerBackHandler(() => { setIsMoreMenuOpen(false); return true; }, 110);
    }
  }, [isMoreMenuOpen, registerBackHandler]);

  useEffect(() => {
    if (isExerciseJumpOpen) {
      return registerBackHandler(() => { setIsExerciseJumpOpen(false); return true; }, 110);
    }
  }, [isExerciseJumpOpen, registerBackHandler]);

  useEffect(() => {
    if (isChangeExerciseModalOpen) {
      return registerBackHandler(() => { setIsChangeExerciseModalOpen(false); return true; }, 110);
    }
  }, [isChangeExerciseModalOpen, registerBackHandler]);

  // Main Active Workout back interceptor (prevents accidental screen dismissal)
  useEffect(() => {
    return registerBackHandler(() => {
      setIsDiscardConfirmOpen(true);
      return true;
    }, 95);
  }, [registerBackHandler]);

  // Rest Timer (§21, Phase 3.2): the timer is one state machine —
  // see useRestTimer below (declared after defaultRestDuration,
  // which it reads at start time). No flags or refs live here.
  const [isRestPopoverOpen, setIsRestPopoverOpen] = useState<boolean>(false);

  // Rest-timer sound fix — alert plumbing. The finish chime lives in
  // lib/rest-chime on a shared, gesture-unlocked AudioContext; a
  // one-shot local notification (lib/local-notifications) covers the
  // locked/background case where web audio cannot sound at all. Both
  // helpers are fire-and-forget: neither may ever break the workout
  // flow. Copy reuses the existing set-ready toast keys (EN + HI).
  const scheduleRestAlert = useCallback(
    (endTimeMs: number) => {
      void scheduleRestDoneNotification(
        new Date(endTimeMs),
        t('toast.titleSetReady'),
        t('toast.restReady')
      );
    },
    [t]
  );

  const cancelRestAlert = useCallback(() => {
    void cancelRestDoneNotification();
  }, []);

  // ── Screen 13: Dedicated Set Complete Transition state ────────────────────
  const [completedSetSummary, setCompletedSetSummary] = useState<{
    exerciseName: string;
    setIndex: number;
    totalSets: number;
    weight: number;
    reps: number;
    unit: string;
    isPR?: boolean;
    /** Open-items J2.2: the RPE chosen for the set, echoed on the
        Set Complete screen when one was selected. */
    rpe?: number;
  } | null>(null);
  const [isCompletingSet, setIsCompletingSet] = useState(false);
  // FUNC-46: synchronous double-tap guard (state lags a same-tick tap).
  const completingSetRef = useRef(false);
  const [setToRemove, setSetToRemove] = useState<number | null>(null);
  // P0-1: one-time-per-exercise "Log without weight?" confirm. The ref
  // remembers which exercises already asked this session; the state
  // carries the pending completion so "Log anyway" can replay it.
  const [weightPrompt, setWeightPrompt] = useState<{ setIdx: number; mode: 'beginner' | 'toggle' } | null>(null);
  const weightPromptShownRef = useRef<Set<string>>(new Set());

  // (The Set Complete / popover dismiss callbacks and their Escape
  // + back-handler effects live below the rest-timer hook they
  // pause — §21.)

  // Micro-fix L4 (round 2): single timer UI across transitions — when
  // the Set Complete overlay opens, the popover closes so pill + popover
  // + overlay can never stack.
  useEffect(() => {
    if (completedSetSummary) setIsRestPopoverOpen(false);
  }, [completedSetSummary]);

  // Current active exercise
  const currentExercise = exercises[activeExerciseIdx] || exercises[0];
  // QA-hardening R8: exactly ONE Finish entry is ever on screen —
  // the header Finish. It is visually secondary while sets remain
  // and is promoted (emerald primary) only when every set is done.
  // The in-flow Next/Finish slots never render a Finish button:
  // at 320x568 an in-flow Finish can sit below the fold, which is
  // how the old layout could show two entries (or, with the header
  // hidden, a promoted Finish the user could not see).
  const allSetsDone =
    exercises.length > 0 &&
    exercises.every(
      (ex) =>
        ex.sets.length > 0 &&
        ex.sets.every((set) => isActiveSetCompleted(set) || set.status === 'skipped')
    );

  const completedSetsThisEx = useMemo(() => {
    return currentExercise?.sets.filter(isActiveSetCompleted).length || 0;
  }, [currentExercise?.sets]);

  const totalSetsThisEx = currentExercise?.sets.length || 0;

  // Adaptive weight stepper step based on exercise type and unit
  const currentWeightStep = useMemo(() => {
    const isDB = isDumbbellExercise(currentExercise?.name || '');
    if (userUnit === 'lbs') {
      return isDB ? 2.5 : 5;
    }
    return isDB ? 1 : 2.5;
  }, [currentExercise?.name, userUnit]);

  const isCurrentBodyweight = useMemo(() => {
    return isBodyweightExercise(currentExercise?.name || '');
  }, [currentExercise?.name]);

  const isCurrentBarbell = useMemo(() => {
    return getEquipmentType(currentExercise?.name || '') === 'barbell';
  }, [currentExercise?.name]);

  const isCurrentDumbbell = useMemo(() => {
    return isDumbbellExercise(currentExercise?.name || '');
  }, [currentExercise?.name]);

  const [activeRpePickerSetIdx, setActiveRpePickerSetIdx] = useState<number | null>(null);
  const rpePickerRef = useRef<HTMLDivElement>(null); const { dialogProps: rpeDialogProps } = useModalA11y(rpePickerRef, activeRpePickerSetIdx !== null, () => setActiveRpePickerSetIdx(null));

  // When the Set Complete overlay is dismissed and all sets are done, surface
  // the effort prompt (it was deferred while the overlay was up).
  useEffect(() => {
    if (!completedSetSummary && !showEffortPrompt && !effortChosen && !exercises[activeExerciseIdx]?.effortRating) {
      const currentSets = exercises[activeExerciseIdx]?.sets || [];
      if (currentSets.length > 0 && currentSets.every(isActiveSetCompleted)) {
        setShowEffortPrompt(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completedSetSummary]);

  useEffect(() => {
    setIsEditingName(false);
    setLocalExerciseName(exercises[activeExerciseIdx]?.name || '');
    setSelectedSuggestionIdx(-1);
    const currentSets = exercises[activeExerciseIdx]?.sets || [];
    const firstIncomplete = currentSets.findIndex((s) => !isActiveSetCompleted(s));
    setActiveSetIdx(firstIncomplete !== -1 ? firstIncomplete : 0);
    // Never re-show the prompt for an exercise that was already answered —
    // removing another exercise shifts indices and must not resurrect it.
    const alreadyAnswered = !!exercises[activeExerciseIdx]?.effortRating;
    setShowEffortPrompt(
      !alreadyAnswered && currentSets.length > 0 && currentSets.every(isActiveSetCompleted)
    );
    setEffortChosen(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeExerciseIdx]);

  // ── Auto-save In-Progress Session to Local Storage ────────────────────────
  // FUNC-13: snapshot meaningful state — logged work OR a
  // pre-first-set edit deviating from the prescription — so edits
  // survive a refresh. A pristine template is not saved (phantom
  // "IN-PROGRESS" banners), and emptying all work clears our draft
  // instead of resurrecting it on the next visit. Date/plan identity
  // come from the session, never rewritten to today/nothing.
  useEffect(() => {
    const current = useStore.getState().activeWorkoutDraft;
    if (!shouldAutosaveDraft(current, sessionStartTime)) return;
    if (!draftExercisesHaveMeaningfulContent(exercises)) {
      if (current?.sessionStartTime === sessionStartTime) clearWorkoutDraft();
      return;
    }
    saveWorkoutDraft({
      date: getLocalDateOfTimestamp(sessionStartTime),
      name: workoutName,
      planId,
      exercises,
      startedFromPlan: workoutName,
      startedFromPlanId: planId ?? null,
      sessionStartTime,
      savedAt: new Date().toISOString(),
    });
  }, [exercises, workoutName, planId, sessionStartTime, saveWorkoutDraft, clearWorkoutDraft]);

  const handleRemoveExercise = (idxToRemove: number) => {
    if (exercises.length <= 1) {
      toast.error(t('workout.toastCannotRemove'), t('workout.toastCannotRemoveTitle'));
      return;
    }
    const target = exercises[idxToRemove];
    const completedSets = target?.sets.filter(isActiveSetCompleted).length || 0;
    if (completedSets > 0) {
      // Confirm when logged work would be destroyed.
      setExerciseToRemove(idxToRemove);
      return;
    }
    confirmRemoveExercise(idxToRemove);
  };

  const confirmRemoveExercise = (idxToRemove: number) => {
    const removedName = exercises[idxToRemove]?.name || 'Exercise';
    setExercises((prev) => prev.filter((_, i) => i !== idxToRemove));
    setActiveExerciseIdx((prev) => (prev >= idxToRemove ? Math.max(0, prev - 1) : prev));
    toast.info(t('workout.toastRemoved', { name: removedName }), t('workout.toastExerciseRemovedTitle'));
    setExerciseToRemove(null);
  };

  // ── Change / Rename Exercise Autocomplete & Selection ─────────────────────
  const handleSelectNewExerciseName = useCallback(
    (newName: string, isBW?: boolean, opts?: { preservePainAttribution?: boolean }) => {
      const trimmed = newName.trim();
      if (!trimmed) {
        setIsEditingName(false);
        return;
      }
      const isBodyweight = isBW !== undefined ? isBW : isBodyweightExercise(trimmed);
      // FUNC-47: logged sets stay under the old name; pending sets
      // move stripped of plan/decision IDs + prescription.
      const cur = exercises[activeExerciseIdx];
      const willSplit = !!cur &&
        cur.sets.some((set) => isActiveSetCompleted(set) || set.status === 'skipped') &&
        cur.sets.some((set) => !isActiveSetCompleted(set) && set.status !== 'skipped');
      setExercises((prev) =>
        renameActiveExercise(prev, activeExerciseIdx, trimmed, {
          isBodyweight,
          preservePainAttribution: opts?.preservePainAttribution,
        })
      );
      if (willSplit) setActiveExerciseIdx(activeExerciseIdx + 1);
      setIsEditingName(false);
      setLocalExerciseName(trimmed);
      setSelectedSuggestionIdx(-1);
      toast.success(t('workout.toastChanged', { name: trimmed }), t('workout.toastExerciseUpdatedTitle'));
    },
    [activeExerciseIdx, exercises, toast]
  );

  // Guided swap: replaces the current exercise with a same-pattern substitute.
  // "Hurts" swaps additionally (a) flag pain on the session entry so the
  // SAFETY-01 policy locks progression, and (b) persist the exercise in
  // dislikedExercises so future generated plans never prescribe it again.
  const handleApplySwap = useCallback(
    (subName: string) => {
      const original = currentExercise?.name;
      if (swapReason === 'hurts' && original) {
        setExercises((prev) =>
          prev.map((ex, i) =>
            i === activeExerciseIdx
              ? {
                  ...ex,
                  reportsPain: true,
                  // The rename below changes this entry into the substitute —
                  // painfulExerciseName keeps the pain attributed to the
                  // ORIGINAL exercise so SAFETY-01 locks the right lift.
                  painfulExerciseName: original,
                  athleteFlags: { ...(ex.athleteFlags || {}), reportsPain: true },
                }
              : ex
          )
        );
        const existing = trainingProfile?.dislikedExercises || [];
        if (!existing.includes(original)) {
          setTrainingProfile({ dislikedExercises: [...existing, original] });
        }
        toast.info(t('workout.toastPainNoted', { name: original }), t('workout.toastPainTitle'));
      }
      handleSelectNewExerciseName(subName, undefined, { preservePainAttribution: swapReason === 'hurts' });
      setIsSwapModalOpen(false);
    },
    [activeExerciseIdx, currentExercise?.name, swapReason, trainingProfile?.dislikedExercises, setTrainingProfile, handleSelectNewExerciseName, toast]
  );

  // ── Crowded-gym suggestions (aligned by exercise index) ──────────────
  const packedSwaps = useMemo(
    () =>
      gymPacked
        ? getPackedGymSwapsForNames(
            exercises.map((e) => e.name),
            { exclusions: trainingProfile?.dislikedExercises || [] }
          )
        : [],
    [gymPacked, exercises, trainingProfile?.dislikedExercises]
  );

  const dismissPackedFor = useCallback((name: string) => {
    setPackedDismissed((prev) => new Set(prev).add(name));
  }, []);

  // Accept a packed swap at any index. The ACTIVE exercise goes through
  // the existing swap path (handleSelectNewExerciseName); other indices
  // get the same rename semantics — bodyweight <-> weighted set-weight
  // adaptation on uncompleted sets only.
  const applyPackedSwapAt = useCallback(
    (idx: number) => {
      const swap = packedSwaps[idx];
      if (!swap) return;
      if (idx === activeExerciseIdx) {
        handleSelectNewExerciseName(swap.name);
        return;
      }
      const target = exercises[idx];
      if (!target) return;
      setExercises((prev) =>
        renameActiveExercise(prev, idx, swap.name, { isBodyweight: isBodyweightExercise(swap.name) })
      );
      toast.success(t('workout.toastChanged', { name: swap.name }), t('workout.toastExerciseUpdatedTitle'));
    },
    [packedSwaps, activeExerciseIdx, exercises, handleSelectNewExerciseName, userUnit, toast]
  );

  // Autocomplete suggestions when renaming / changing current exercise
  const renameSuggestions = useMemo(() => {
    if (!isEditingName) return [];
    const query = localExerciseName.trim().toLowerCase();
    const currentNameLower = (currentExercise?.name || '').toLowerCase();

    // If query is empty or unchanged, show smart recommendations from the same muscle group
    if (!query || query === currentNameLower) {
      const currentMuscle = getExerciseMuscle(currentExercise?.name || '');
      const sameMuscle = EXERCISE_LIBRARY.filter(
        (ex) => ex.muscle === currentMuscle && ex.name.toLowerCase() !== currentNameLower
      );
      if (sameMuscle.length >= 6) {
        return sameMuscle.slice(0, 8);
      }
      const others = EXERCISE_LIBRARY.filter(
        (ex) => ex.muscle !== currentMuscle && ex.name.toLowerCase() !== currentNameLower
      );
      return [...sameMuscle, ...others].slice(0, 8);
    }

    // When typing query, filter and rank matches:
    const allMatches = searchExercises(query);
    const sorted = [...allMatches].sort((a, b) => {
      const aLower = a.name.toLowerCase();
      const bLower = b.name.toLowerCase();
      const aStarts = aLower.startsWith(query);
      const bStarts = bLower.startsWith(query);
      if (aStarts && !bStarts) return -1;
      if (!aStarts && bStarts) return 1;
      const aIdx = aLower.indexOf(query);
      const bIdx = bLower.indexOf(query);
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      return 0;
    });

    return sorted.slice(0, 8);
  }, [isEditingName, localExerciseName, currentExercise?.name]);

  // Close rename dropdown on outside click or save if valid edit
  useEffect(() => {
    if (!isEditingName) return;

    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (renameContainerRef.current && !renameContainerRef.current.contains(e.target as Node)) {
        const trimmed = localExerciseName.trim();
        if (trimmed && trimmed !== currentExercise?.name) {
          handleSelectNewExerciseName(trimmed);
        } else {
          setIsEditingName(false);
        }
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [isEditingName, localExerciseName, currentExercise?.name, handleSelectNewExerciseName]);

  const handleRenameKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedSuggestionIdx((prev) => (prev < renameSuggestions.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedSuggestionIdx((prev) => (prev > 0 ? prev - 1 : renameSuggestions.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedSuggestionIdx >= 0 && selectedSuggestionIdx < renameSuggestions.length) {
        const chosen = renameSuggestions[selectedSuggestionIdx];
        handleSelectNewExerciseName(chosen.name, chosen.isBodyweight);
      } else {
        const trimmed = localExerciseName.trim();
        if (trimmed) {
          handleSelectNewExerciseName(trimmed);
        } else {
          setIsEditingName(false);
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setLocalExerciseName(currentExercise?.name || '');
      setIsEditingName(false);
      setSelectedSuggestionIdx(-1);
    }
  };

  // Check if current exercise is a main compound lift (Bench, Squat, Deadlift, OHP)
  const isCurrentMainLift = useMemo(() => {
    if (!currentExercise) return false;
    return isMainCompoundLift(currentExercise.name);
  }, [currentExercise]);

  // Dynamic rest duration adapting to athlete goal, movement demands, and set reps
  const defaultRestDuration = useMemo(() => {
    const targetReps = parseInt(String(currentExercise?.sets?.[0]?.reps), 10) || defaultTargetReps;
    // Heavy compounds at 6 reps or fewer need ~3 minutes (180s) regardless of goal
    if (isCurrentMainLift) {
      if (targetReps <= 6) return 180;
      if (targetReps <= 8) return 120;
      return 90;
    }
    // Accessories and isolations
    if (targetReps <= 8) return 90;
    return 60;
  }, [currentExercise?.sets, defaultTargetReps, isCurrentMainLift]);

  // Screen Wake Lock API: Keep mobile screen on while in active workout
  useEffect(() => {
    let wakeLock: any = null;
    let isMounted = true;

    const requestWakeLock = async () => {
      try {
        if (typeof navigator !== 'undefined' && 'wakeLock' in navigator && isMounted) {
          wakeLock = await (navigator as any).wakeLock.request('screen');
        }
      } catch {
        // Battery/power-saving may reject wake lock request
      }
    };

    requestWakeLock();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isMounted) {
        requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (wakeLock) {
        wakeLock.release().catch(() => {});
        wakeLock = null;
      }
    };
  }, []);

  // Rest-done chime: lib/rest-chime (shared, gesture-unlocked
  // AudioContext) — the inline copy that lived here built a NEW
  // AudioContext at finish time, which Android starts suspended, so
  // the chime never sounded on real phones.

  // §21 (Phase 3.2): the rest timer is ONE machine — useRestTimer
  // (lib/use-rest-timer + lib/rest-timer). The countdown tick, the
  // finish effects and the OS-alert scheduling all live in the
  // hook; startTimer below is the single start path (the two
  // hand-copied starts — set-toggle and voice-log — call it too;
  // their copies never set the end time the countdown read, which
  // froze the pill mid-"run"). Finish effects: chime + haptic in
  // the foreground, and the scheduled locked-screen alert is
  // cancelled so it cannot fire a second time.
  const restTimer = useRestTimer({
    defaultSeconds: defaultRestDuration,
    onFinish: () => {
      playRestDoneChime();
      triggerHaptic('rest_done');
      cancelRestAlert();
    },
    scheduleAlert: scheduleRestAlert,
    cancelAlert: cancelRestAlert,
    unlockAudio: unlockRestAudio,
  });
  // P2-P2: no tick-derived locals at the root — reading
  // secondsLeft/status here is what re-rendered the whole screen
  // every second. Leaves subscribe via useRestTimerSnapshot;
  // imperative readers use restTimer.getSnapshot().
  const startTimer = restTimer.start;

  // Rest-timer sound fix: leaving the workout (finish/discard/unmount)
  // must never leave a rest alert pending behind it.
  useEffect(() => {
    return () => {
      void cancelRestDoneNotification();
    };
  }, []);

  // Live-fix L4: dismissing the Set Complete overlay pauses the rest
  // timer (remaining time stays resumable from the pill) — it must never
  // keep running invisibly after its UI is gone. Shared by the X button,
  // the Escape handler, and the Android-back handler so every close path
  // behaves identically.
  const dismissSetComplete = useCallback(() => {
    setCompletedSetSummary(null);
    if (restTimer.getSnapshot().status === 'running') restTimer.pause();
  }, [restTimer]);

  // Micro-fix L4 (round 2): the live path is the pill + popover, NOT the
  // Set Complete overlay — the first round hid the pill only while the
  // overlay was open, so pill + popover counted side by side and Escape
  // did nothing on the popover. Dismissing the popover pauses the rest
  // timer (remaining time stays resumable from the pill); collapsing the
  // popover via its X button does NOT pause — Escape is the pause path.
  const dismissRestPopover = useCallback(() => {
    setIsRestPopoverOpen(false);
    if (restTimer.getSnapshot().status === 'running') restTimer.pause();
  }, [restTimer]);

  useEffect(() => {
    if (completedSetSummary) {
      return registerBackHandler(() => {
        dismissSetComplete();
        return true;
      }, 105);
    }
  }, [completedSetSummary, registerBackHandler, dismissSetComplete]);

  // Escape closes the Set Complete overlay (it previously did nothing —
  // the overlay is not a useModalA11y modal, so nothing handled the key).
  useEffect(() => {
    if (!completedSetSummary) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissSetComplete();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [completedSetSummary, dismissSetComplete]);

  // Micro-fix L4 (round 2): Escape closes the rest popover AND pauses
  // (same dismiss+pause semantics as the overlay). Without this, Escape
  // did nothing on the popover — the only close paths were Skip (which
  // kills the timer) and re-tapping the pill (hidden once open).
  useEffect(() => {
    if (!isRestPopoverOpen || completedSetSummary) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismissRestPopover();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isRestPopoverOpen, completedSetSummary, dismissRestPopover]);

  const formatTime = (totalSec: number) => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // Performance history & Smart Progression for current exercise
  const lastPerf = useMemo(() => {
    if (!currentExercise?.name) return null;
    return getLastExercisePerformance(currentExercise.name, workouts, userUnit);
  }, [currentExercise?.name, workouts, userUnit]);

  // UX redesign Stage 4 — last 3 sessions for the current lift, shown
  // in a Detailed-only expander below the target card. Matching mirrors
  // getLastExercisePerformance (trim + lowercase, exact or contains).
  const previousSessions = useMemo(() => {
    if (!currentExercise?.name) return [];
    const target = currentExercise.name.trim().toLowerCase();
    return [...workouts]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .map((w) => ({
        date: w.date,
        sets: (w.exercises.find((e) => e.name.trim().toLowerCase() === target)?.sets ?? [])
          .filter((set) => set.reps > 0 && !set.isWarmup),
      }))
      .filter((entry) => entry.sets.length > 0)
      .slice(0, 3);
  }, [currentExercise?.name, workouts]);

  const fallbackPR = useMemo(() => {
    if (!currentExercise?.name) return null;
    return prs.find((p) => p.exercise.toLowerCase() === currentExercise.name.toLowerCase()) || null;
  }, [currentExercise?.name, prs]);

  const progRec = useMemo(() => {
    if (!currentExercise?.name) return null;
    return getProgressionRecommendation(currentExercise.name, workouts, userUnit, primaryGoal);
  }, [currentExercise?.name, workouts, userUnit, primaryGoal]);

  const prescription = useMemo(() => {
    if (!currentExercise?.name) return null;
    return getExercisePrescription(
      currentExercise.name,
      workouts,
      prs,
      userUnit,
      primaryGoal,
      trainingDecisions
    );
  }, [currentExercise?.name, workouts, prs, userUnit, primaryGoal, trainingDecisions]);

  const targetDisplay = useMemo(() => {
    if (!currentExercise || !currentExercise.sets || currentExercise.sets.length === 0) {
      return { text: '—', isUnconfigured: true, targetRpe: undefined };
    }
    const firstSet = currentExercise.sets[0];
    const isBW = isBodyweightExercise(currentExercise.name);
    const targetReps = firstSet?.prescribedReps ?? firstSet?.reps ?? 8;
    const targetRpe = firstSet?.prescribedRpe;

    // 1. Explicit numeric prescribed weight
    if (typeof firstSet?.prescribedWeight === 'number' && Number.isFinite(firstSet.prescribedWeight)) {
      if (isBW) {
        if (firstSet.prescribedWeight === 0) {
          return { text: `BW × ${targetReps} reps`, isUnconfigured: false, targetRpe };
        } else {
          return { text: `+${firstSet.prescribedWeight} ${firstSet.prescribedUnit || userUnit} × ${targetReps} reps`, isUnconfigured: false, targetRpe };
        }
      }
      if (firstSet.prescribedWeight > 0) {
        return {
          text: `${firstSet.prescribedWeight} ${firstSet.prescribedUnit || userUnit} × ${targetReps} reps`,
          isUnconfigured: false,
          targetRpe,
        };
      }
      // P0-1: a prescribed 0 on a loaded exercise is the old
      // placeholder, not a target — fall through to "unconfigured".
    }

    // 2. Bodyweight exercise without explicit extra load:
    if (isBW) {
      return { text: `BW × ${targetReps} reps`, isUnconfigured: false, targetRpe };
    }

    // 3. Unconfigured non-bodyweight exercise:
    return {
      text: t('workout.logWeightedForTarget'),
      isUnconfigured: true,
      targetRpe: undefined,
    };
  }, [currentExercise, userUnit, language]);

  const formCues = useMemo(() => {
    if (!currentExercise?.name) return [];
    return getExerciseFormCues(currentExercise.name, language);
  }, [currentExercise?.name, language]);

  // Animated demo (original SVG artwork — see lib/exercise-media). Most
  // exercises have none; the Form affordance then stays exactly as it was,
  // driven by cues alone. No demo → no extra UI, never a placeholder.
  const currentDemo = useMemo(() => {
    if (!currentExercise?.name) return null;
    return getDemoForExercise(currentExercise.name);
  }, [currentExercise?.name]);
  const hasFormSurface = formCues.length > 0 || currentDemo !== null;
  const formCoachPreset = formCoachPresetForExercise(currentExercise?.name);
  const isFormCoachSupported = formCoachPreset !== null;

  const [showFormCoach, setShowFormCoach] = useState(false);
  const [showFormCues, setShowFormCues] = useState(false);
  const [showWhyTarget, setShowWhyTarget] = useState(false);
  const whyTargetRef = useRef<HTMLDivElement>(null); const { dialogProps: whyTargetDialogProps } = useModalA11y(whyTargetRef, showWhyTarget, () => setShowWhyTarget(false));

  // Close the form-cues / why-target sheets when the exercise changes, so
  // they never show stale content for the wrong exercise.
  useEffect(() => {
    setShowFormCues(false);
    setShowWhyTarget(false);
  }, [activeExerciseIdx]);
  useEffect(() => {
    if (showWhyTarget) {
      return registerBackHandler(() => { setShowWhyTarget(false); return true; }, 110);
    }
  }, [showWhyTarget, registerBackHandler]);

  // Training Adaptation Summary. Next-session targets come from the single
  // canonical getNextSessionTarget() — the same function the Coach's Take
  // reads — so the two surfaces can never contradict each other.
  const postWorkoutLedger = useMemo(() => {
    const improved: string[] = [];
    const steady: string[] = [];
    const nextRules: Array<{ summary: string; rationale?: string }> = [];

    for (const ex of exercises) {
      if (!ex.name.trim()) continue;
      const validSets = ex.sets.filter(isActiveSetCompleted);
      if (validSets.length === 0) continue;
      const target = getNextSessionTarget(
        ex.name,
        validSets.map((s) => ({
          // P0-1: pass the weight through untouched — coercing an
          // unset weight to 0 here is what fed the old "0 kg"
          // adaptations. getNextSessionTarget now excludes weightless
          // sets on loaded exercises and returns null when nothing
          // weighted was logged.
          weight: s.weight,
          reps: s.reps,
          rpe: s.rpe,
          unit: (s.unit as Unit) || userUnit,
          isWarmup: !!s.isWarmup,
        })),
        userUnit,
        {
          // Pain flagged on THIS movement holds its progression. When the
          // entry is a pain-swap substitute, the pain belongs to the
          // original (painfulExerciseName) — the substitute progresses.
          hadPain:
            (ex.reportsPain === true || ex.athleteFlags?.reportsPain === true) &&
            (!ex.painfulExerciseName || ex.painfulExerciseName === ex.name),
        }
      );
      if (!target) continue;

      if (target.directive === 'progress_load') {
        improved.push(`${ex.name}: moved with reserve — ready for more load`);
      } else if (target.directive === 'hold') {
        steady.push(`${ex.name}: hard session — consolidating at ${target.weight} ${userUnit}`);
      } else if (isBodyweightExercise(ex.name)) {
        steady.push(`${ex.name}: building reps at bodyweight`);
      } else {
        steady.push(`${ex.name}: building reps at ${target.weight} ${userUnit}`);
      }
      nextRules.push({ summary: target.summaryText, rationale: target.rationale });
    }

    // P0-1 / P1-10: NO fabricated fallbacks. A session with no valid
    // weighted data gets no invented "improved"/"stays"/"next" lines —
    // hasData=false and the finish sheet shows "Not enough data yet".
    const hasData = improved.length > 0 || steady.length > 0 || nextRules.length > 0;
    return {
      improved: improved.slice(0, 2),
      steady: steady.slice(0, 2),
      nextRules: nextRules.slice(0, 2),
      hasData,
    };
  }, [exercises, userUnit]);

  // Weight & Reps handlers (direct typing + steppers)
  // A manual correction to one set carries forward to the remaining untouched
  // sets of the same exercise: later sets that are not completed and still
  // carry the edited set's previous value follow the correction. Sets the
  // athlete already customized (or completed) are never overwritten.
  // FUNC-45: clamp/convert in the SET's unit, reject non-finite, and
  // propagate to later untouched sets CONVERTED into their unit
  // (equivalence checked in the source unit, never raw equality).
  const propagateWeight = (
    sets: WorkoutSet[], setIdx: number, newWeight: number | undefined
  ): WorkoutSet[] => {
    const source = sets[setIdx];
    const sourceUnit = source?.unit ?? userUnit;
    const oldWeight = source?.weight;
    const sourceCompleted = source ? isActiveSetCompleted(source) : false;
    return sets.map((set, j) => {
      if (j === setIdx) {
        return { ...set, weight: newWeight, weightCleared: newWeight === undefined ? true : undefined };
      }
      if (j > setIdx && !sourceCompleted && !isActiveSetCompleted(set) && set.status !== 'skipped') {
        const setUnit = set.unit ?? userUnit;
        const equivalent = oldWeight === undefined
          ? set.weight === undefined && !set.weightCleared
          : typeof set.weight === 'number' &&
            Math.abs(convertWeight(set.weight, setUnit, sourceUnit) - oldWeight) < 0.06;
        if (equivalent) {
          return {
            ...set,
            weight: newWeight === undefined
              ? undefined
              : Math.round(convertWeight(newWeight, sourceUnit, setUnit) * 10) / 10,
            weightCleared: newWeight === undefined ? true : undefined,
          };
        }
      }
      return set;
    });
  };

  const handleSetWeightChange = (setIdx: number, val: string | number | undefined) => {
    let numericWeight: number | undefined = undefined;
    if (typeof val === 'number') {
      numericWeight = Number.isFinite(val) ? val : undefined;
    } else if (typeof val === 'string' && val.trim() !== '') {
      const parsed = parseFloat(val.trim());
      numericWeight = Number.isFinite(parsed) ? parsed : undefined;
    }
    const setUnit = currentExercise?.sets[setIdx]?.unit ?? userUnit;
    if (numericWeight !== undefined) {
      numericWeight = clampWorkoutWeight(numericWeight, setUnit);
    }
    setExercises((prev) =>
      prev.map((ex, i) => (i === activeExerciseIdx ? { ...ex, sets: propagateWeight(ex.sets, setIdx, numericWeight) } : ex))
    );
  };

  const handleWeightStep = (setIdx: number, step: number) => {
    setWeightInputStr(null);
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        const editedSet = ex.sets[setIdx];
        const setUnit = editedSet?.unit ?? userUnit;
        // Step arrives in userUnit; convert into the set's unit.
        const stepInSetUnit = convertWeight(step, userUnit, setUnit);
        const currentW = typeof editedSet?.weight === 'number' && Number.isFinite(editedSet.weight)
          ? editedSet.weight
          : undefined;
        const prescribedRaw = typeof editedSet?.prescribedWeight === 'number' && Number.isFinite(editedSet.prescribedWeight) && editedSet.prescribedWeight > 0
          ? editedSet.prescribedWeight
          : undefined;
        const prescribedW = prescribedRaw === undefined
          ? undefined
          : Math.round(convertWeight(prescribedRaw, editedSet.prescribedUnit ?? setUnit, setUnit) * 10) / 10;
        const wasUnset = currentW === undefined;
        const baseW = currentW !== undefined
          ? currentW
          : prescribedW !== undefined
          ? prescribedW
          : isCurrentBodyweight
          ? 0
          : isCurrentBarbell
          ? (setUnit === 'lbs' ? 45 : 20)
          : 0;
        const newW = wasUnset && prescribedW === undefined && baseW > 0
          ? baseW
          : clampWorkoutWeight(Math.round((baseW + stepInSetUnit) * 10) / 10, setUnit);
        return { ...ex, sets: propagateWeight(ex.sets, setIdx, newW) };
      })
    );
  };

  const handleSetRepsChange = (setIdx: number, val: string | number) => {
    // FUNC-45: reps never stored raw — '' while typing, else a
    // clamped non-negative integer; garbage becomes ''.
    let cleanReps: string | number = '';
    if (typeof val === 'number') {
      cleanReps = Number.isFinite(val) ? clampWorkoutReps(val) : '';
    } else if (typeof val === 'string' && val.trim() !== '') {
      const parsed = parseInt(val, 10);
      cleanReps = Number.isNaN(parsed) ? '' : clampWorkoutReps(parsed);
    }
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        const oldReps = ex.sets[setIdx]?.reps;
        const sourceCompleted = isActiveSetCompleted(ex.sets[setIdx]);
        return {
          ...ex,
          sets: ex.sets.map((set, j) => {
            if (j === setIdx) return { ...set, reps: cleanReps as any };
            if (j > setIdx && !sourceCompleted && !isActiveSetCompleted(set) && set.status !== 'skipped' && set.reps === oldReps) {
              return { ...set, reps: cleanReps as any };
            }
            return set;
          }),
        };
      })
    );
  };

  const handleRepsStep = (setIdx: number, step: number) => {
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        const editedSet = ex.sets[setIdx];
        const currentR = parseInt(String(editedSet?.reps), 10) || 0;
        const newR = Math.max(1, clampWorkoutReps(currentR + step));
        const oldReps = editedSet?.reps;
        const sourceCompleted = editedSet ? isActiveSetCompleted(editedSet) : false;
        return {
          ...ex,
          sets: ex.sets.map((set, j) => {
            if (j === setIdx) return { ...set, reps: newR };
            if (j > setIdx && !sourceCompleted && !isActiveSetCompleted(set) && set.status !== 'skipped' && set.reps === oldReps) {
              return { ...set, reps: newR };
            }
            return set;
          }),
        };
      })
    );
  };

  const handleRPESelect = (setIdx: number, rpe: number) => {
    const clean = Number.isFinite(rpe) ? Math.min(10, Math.max(0, rpe)) : undefined;
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return {
          ...ex,
          sets: ex.sets.map((set, j) => (j === setIdx ? { ...set, rpe: clean } : set)),
        };
      })
    );
  };

  // P0-1: "Log anyway" marks the exercise as asked and replays the
  // pending completion through the same handler that raised the
  // prompt; "Add weight" just dismisses (the set stays pending and
  // the weight field is right there).
  const handleWeightPromptAnyway = () => {
    if (!weightPrompt) return;
    weightPromptShownRef.current.add(currentExercise.name);
    const { setIdx, mode } = weightPrompt;
    setWeightPrompt(null);
    if (mode === 'beginner') handleCompleteActiveSet(setIdx);
    else handleToggleSetComplete(setIdx);
  };
  const handleWeightPromptCancel = () => setWeightPrompt(null);

  const handleToggleSetComplete = (setIdx: number) => {
    if (completingSetRef.current) return;
    completingSetRef.current = true;
    setTimeout(() => { completingSetRef.current = false; }, 300);
    setWeightInputStr(null);
    const wasCompleted = isActiveSetCompleted(currentExercise.sets[setIdx]);
    const isNowCompleted = !wasCompleted;
    // FUNC-45: zero-rep sets cannot complete (they finalize to
    // not_attempted, contradicting the live "logged" state).
    if (isNowCompleted && !(parseInt(String(currentExercise.sets[setIdx]?.reps), 10) > 0)) {
      completingSetRef.current = false;
      toast.error(t('workout.toastZeroReps'), t('workout.toastZeroRepsTitle'));
      return;
    }

    // P0-1: completing a loaded exercise with no weight asks once per
    // exercise per session; "Log anyway" replays through this handler.
    if (
      isNowCompleted &&
      setNeedsWeightPrompt(currentExercise.name, currentExercise.sets[setIdx]) &&
      !weightPromptShownRef.current.has(currentExercise.name)
    ) {
      // FUNC-46: reset BEFORE the prompt so "Log anyway" replay runs.
      completingSetRef.current = false;
      setWeightPrompt({ setIdx, mode: 'toggle' });
      return;
    }

    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return {
          ...ex,
          sets: propagateCompletedSetValues(ex.sets.map((s, j) => {
            if (j !== setIdx) return s;
            const finalW = (s.weight === undefined && isCurrentBodyweight) ? 0 : s.weight;
            return {
              ...s,
              weight: finalW,
              completed: isNowCompleted,
              status: isNowCompleted ? 'completed' : 'pending',
            };
          }), setIdx),
        };
      })
    );

    if (isNowCompleted) {
      triggerHaptic('set_complete');
      // Auto start rest timer immediately based on athlete goal & lift type
      // (§21: through the single start path — this tap is the gesture
      // that unlocks the chime audio, and the hook schedules the
      // locked-screen alert for the same endsAt the countdown reads.)
      const restDuration = defaultRestDuration;
      startTimer(restDuration);
      toast.info(
        t('workout.toastSetLogged', {
          n: setIdx + 1,
          duration: restDuration >= 60 ? `${restDuration / 60}m` : `${restDuration}s`,
        }),
        t('workout.toastSetCompleteTitle')
      );
    }
  };

  const handleSkipSet = (setIdx: number) => {
    setWeightInputStr(null);
    const isCurrentlySkipped = currentExercise?.sets[setIdx]?.status === 'skipped';
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return {
          ...ex,
          sets: ex.sets.map((s, j) => {
            if (j !== setIdx) return s;
            return {
              ...s,
              completed: false,
              status: isCurrentlySkipped ? 'pending' : 'skipped',
            };
          }),
        };
      })
    );

    if (!isCurrentlySkipped) {
      toast.info(t('workout.toastSetSkipped', { n: setIdx + 1 }), t('workout.toastSetSkippedTitle'));
      // Advance to next incomplete set if available
      const nextIncomplete = currentExercise.sets.findIndex(
        (s, j) => j > setIdx && !isActiveSetCompleted(s) && s.status !== 'skipped'
      );
      if (nextIncomplete !== -1) {
        setActiveSetIdx(nextIncomplete);
      }
    } else {
      toast.info(t('workout.toastSetPending', { n: setIdx + 1 }), t('workout.toastSetPendingTitle'));
    }
  };

  const handleApplyCoachTarget = () => {
    if (!progRec) return;
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return {
          ...ex,
          sets: ex.sets.map((s) => {
            // FUNC-48: never overwrite completed OR skipped sets;
            // convert the coach target (userUnit) into the set unit.
            if (!isActiveSetCompleted(s) && s.status !== 'skipped') {
              const setUnit = s.unit ?? userUnit;
              return {
                ...s,
                weight: clampWorkoutWeight(
                  Math.round(convertWeight(progRec.targetWeight, userUnit, setUnit) * 10) / 10,
                  setUnit
                ),
                reps: clampWorkoutReps(progRec.targetReps),
                weightCleared: undefined,
              };
            }
            return s;
          }),
        };
      })
    );
    toast.success(
      t('workout.toastTargetApplied', {
        weight: progRec.targetWeight,
        unit: userUnit,
        reps: progRec.targetReps,
      }),
      t('workout.toastTargetAppliedTitle')
    );
  };

  const handleAddSet = () => {
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        const lastSet = ex.sets[ex.sets.length - 1];
        const lastValidWeight = (lastSet && typeof lastSet.weight === 'number' && Number.isFinite(lastSet.weight))
          ? lastSet.weight
          : (isCurrentBodyweight ? 0 : undefined);
        const newReps = lastSet ? (parseInt(String(lastSet.reps), 10) || 8) : defaultTargetReps;
        return {
          ...ex,
          sets: [
            ...ex.sets,
            {
              // FUNC-48: copy the last set's unit; no fabricated RPE,
              // prescription, or decision lineage on a manual set.
              weight: lastValidWeight,
              reps: clampWorkoutReps(newReps),
              unit: lastSet?.unit ?? userUnit,
              completed: false,
              status: 'pending',
              rpe: lastSet?.rpe,
            },
          ],
        };
      })
    );
  };

  const handleRemoveSet = (setIdx: number) => {
    const sets = currentExercise?.sets ?? [];
    if (sets.length <= 1) {
      toast.error(t('workout.toastLastSet'), t('workout.toastCannotRemoveTitle'));
      return;
    }
    // FUNC-48: removing logged work needs confirmation.
    if (sets[setIdx] && isActiveSetCompleted(sets[setIdx])) {
      setSetToRemove(setIdx);
      return;
    }
    confirmRemoveSet(setIdx);
  };

  const confirmRemoveSet = (setIdx: number) => {
    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return { ...ex, sets: ex.sets.filter((_, j) => j !== setIdx) };
      })
    );
    // FUNC-48: active index must not point past the new end.
    setActiveSetIdx((prev) => {
      const newLen = (currentExercise?.sets.length ?? 1) - 1;
      return Math.min(prev, Math.max(0, newLen - 1));
    });
    setSetToRemove(null);
  };

  const handleCompleteActiveSet = (setIdx: number) => {
    // FUNC-46: ref guard — state alone lets two same-tick taps through.
    if (completingSetRef.current) return;
    completingSetRef.current = true;
    setIsCompletingSet(true);
    setTimeout(() => { completingSetRef.current = false; setIsCompletingSet(false); }, 300);

    setWeightInputStr(null);
    const targetSet = currentExercise.sets[setIdx];
    const wasCompleted = isActiveSetCompleted(targetSet);
    const isNowCompleted = !wasCompleted;
    if (isNowCompleted && !(parseInt(String(targetSet?.reps), 10) > 0)) {
      completingSetRef.current = false;
      setIsCompletingSet(false);
      toast.error(t('workout.toastZeroReps'), t('workout.toastZeroRepsTitle'));
      return;
    }

    // P0-1: same one-time no-weight confirm as the advanced toggle.
    if (
      isNowCompleted &&
      setNeedsWeightPrompt(currentExercise.name, targetSet) &&
      !weightPromptShownRef.current.has(currentExercise.name)
    ) {
      // FUNC-46: reset BEFORE the prompt so "Log anyway" replay runs.
      completingSetRef.current = false;
      setIsCompletingSet(false);
      setWeightPrompt({ setIdx, mode: 'beginner' });
      return;
    }

    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        return {
          ...ex,
          sets: propagateCompletedSetValues(ex.sets.map((s, j) => {
            if (j !== setIdx) return s;
            const finalW = (s.weight === undefined && isCurrentBodyweight) ? 0 : s.weight;
            return {
              ...s,
              weight: finalW,
              completed: isNowCompleted,
              status: isNowCompleted ? 'completed' : 'pending',
            };
          }), setIdx),
        };
      })
    );

    if (isNowCompleted) {
      triggerHaptic('set_complete');
      // Auto start rest timer
      const restDuration = defaultRestDuration;
      startTimer(restDuration);

      const completedW = (targetSet.weight === undefined && isCurrentBodyweight) ? 0 : (targetSet.weight ?? 0);
      // §23 (Phase 3.1): the summary's PR flag is the LIVE session
      // outcome — the same computeSessionBest/gate the finish path
      // and the history replay use — checked against the stored
      // best. (The old read, `targetSet.isPR`, was a flag no code
      // path ever wrote, so the badge never appeared.)
      const setsSoFar = currentExercise.sets.map((s, j) =>
        j === setIdx
          ? { ...s, weight: completedW, completed: true, status: 'completed' as const }
          : s,
      );
      const storedBests = priorPRBests(
        prs.filter((p) => p.exercise.toLowerCase() === currentExercise.name.toLowerCase()),
      );
      const liveOutcome = gateSessionOutcome(
        computeSessionBest(
          currentExercise.name,
          setsSoFar,
          workouts,
          profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG,
          getLocalDateOfTimestamp(sessionStartTime),
        ),
        storedBests.comparisonKg,
        storedBests.testedKg,
      );
      const completedWKg = targetSet.unit === 'lbs' ? lbsToKg(completedW) : completedW;
      const liveIsPR =
        !!liveOutcome &&
        Math.abs(liveOutcome.weightKg - completedWKg) <= 0.051 &&
        liveOutcome.reps === targetSet.reps;
      setCompletedSetSummary({
        exerciseName: currentExercise.name || 'Exercise',
        setIndex: setIdx,
        totalSets: currentExercise.sets.length,
        weight: completedW,
        reps: targetSet.reps,
        unit: userUnit,
        isPR: liveIsPR,
        rpe: targetSet.rpe,
      });

      // Check if there is another set to perform in this exercise
      const remainingSets = currentExercise.sets.filter((s, j) => j !== setIdx && !isActiveSetCompleted(s));
      if (remainingSets.length > 0) {
        const nextIncomplete = currentExercise.sets.findIndex((s, j) => j > setIdx && !isActiveSetCompleted(s));
        if (nextIncomplete !== -1) {
          setActiveSetIdx(nextIncomplete);
        } else {
          const anyIncomplete = currentExercise.sets.findIndex((s, j) => j !== setIdx && !isActiveSetCompleted(s));
          if (anyIncomplete !== -1) setActiveSetIdx(anyIncomplete);
        }
      } else {
        // Defer the effort prompt until the Set Complete overlay is dismissed
        // (it stacks above otherwise).
        if (!completedSetSummary && !currentExercise.effortRating) setShowEffortPrompt(true);
      }
    }
  };

  const handleProceedNextSet = () => {
    setCompletedSetSummary(null);
    const remainingSets = currentExercise.sets.filter((s) => !isActiveSetCompleted(s));
    if (remainingSets.length > 0) {
      const nextIncomplete = currentExercise.sets.findIndex((s) => !isActiveSetCompleted(s));
      if (nextIncomplete !== -1) {
        setActiveSetIdx(nextIncomplete);
      }
    } else if (activeExerciseIdx < exercises.length - 1) {
      setActiveExerciseIdx((prev) => prev + 1);
      setActiveSetIdx(0);
    } else {
      setIsFinishModalOpen(true);
    }
  };

  const handleLogExerciseEffort = (rpe: number, label: 'easy' | 'good' | 'hard') => {
    setEffortChosen(label);
    // Store the exercise-level rating SEPARATELY. applyExerciseEffortRating
    // backfills only sets with no logged per-set RPE — never overwrites a
    // logged value (that corrupted History averages).
    setExercises((prev) =>
      prev.map((ex, i) => (i === activeExerciseIdx ? applyExerciseEffortRating(ex, rpe, label) : ex))
    );
    toast.success(
      t('workout.toastEffortLogged', {
        label: t(
          label === 'easy'
            ? 'workout.easy'
            : label === 'hard'
            ? 'workout.hard'
            : 'workout.target'
        ).toUpperCase(),
        rpe,
      }),
      t('workout.toastExerciseCompleteTitle')
    );
  };

  // FUNC-15: all matching/validation/conversion rules live in the
  // pure applyVoiceResultToExercises (voice-logger.ts) so they are
  // unit-tested; this handler only toasts rejections and commits.
  // Returns false when nothing was written so the modal stays open
  // and does not toast a false "logged".
  const handleApplyVoiceSet = (result: VoiceWorkoutResult): boolean => {
    const applied = applyVoiceResultToExercises(exercises, result, {
      activeExerciseIdx,
      userUnit,
    });
    if (!applied.ok) {
      const message =
        applied.error === 'exercise-not-found'
          ? t('voice.exerciseNotFound', { name: result.exerciseName ?? '' })
          : applied.error === 'set-completed'
            ? t('voice.setAlreadyCompleted', { n: result.setIndex ?? '' })
            : applied.error === 'set-out-of-range'
              ? t('voice.setOutOfRange', { n: result.setIndex ?? '' })
              : t('voice.invalidSetValues');
      toast.error(message, t('voice.title'));
      return false;
    }
    setExercises(applied.exercises);
    if (applied.exerciseIdx !== activeExerciseIdx) {
      setActiveExerciseIdx(applied.exerciseIdx);
    }
    // Auto-trigger rest interval timer (§21: the single start path)
    startTimer(defaultRestDuration);
    return true;
  };

  // Warm-up sets generator preview
  const generatedWarmupPreview = useMemo(() => {
    // P0-1: the working weight must be REAL. The old code invented
    // 60 kg / 135 lbs when no set carried a weight and built a ramp
    // to a load the athlete never chose. Null = no ramp; the modal
    // disables Insert and asks for a working weight first.
    const workingWeight = getWorkingSetWeight(currentExercise?.sets ?? [], userUnit);
    if (workingWeight === null) {
      return { workingWeight: null as number | null, warmups: [] as (WorkoutSet & { label: string })[] };
    }
    const barWeight = userUnit === 'lbs' ? 45 : 20;

    const roundStep = (w: number) => {
      const step = userUnit === 'lbs' ? 5 : 2.5;
      return Math.round(w / step) * step;
    };

    const warmups: (WorkoutSet & { label: string })[] = [];
    const targetReps = currentExercise?.sets.find((set) => !set.isWarmup)?.reps || defaultTargetReps;

    // Set 1: Empty Bar / Motor Pattern Prep — FUNC-50: barbell only.
    // A dumbbell/machine/bodyweight lift has no empty bar to prep with.
    if (isCurrentBarbell && workingWeight > barWeight) {
      warmups.push({
        weight: barWeight,
        reps: targetReps >= 8 ? 10 : 8,
        unit: userUnit,
        completed: false,
        rpe: 5,
        isWarmup: true,
        label: 'Barbell Prep / Motor Groove',
      });
    }

    // Case 1: Light load (<= 45kg / 95lbs) - 1 ramp set avoids pre-fatigue
    if (workingWeight <= barWeight * 2.2) {
      const mid = isCurrentBarbell
        ? roundStep(barWeight + (workingWeight - barWeight) * 0.55)
        : roundStep(workingWeight * 0.55);
      if (mid > 0 && mid < workingWeight && (!isCurrentBarbell || mid > barWeight)) {
        warmups.push({
          weight: mid,
          reps: 5,
          unit: userUnit,
          completed: false,
          rpe: 6.5,
          isWarmup: true,
          label: 'Light Ramp (~55%)',
        });
      }
    }
    // Case 2: Moderate load (45-85kg) - 2 ramp sets (50%, 75%)
    else if (workingWeight <= barWeight * 4.2) {
      const s1 = roundStep(workingWeight * 0.50);
      const s2 = roundStep(workingWeight * 0.75);

      if (s1 > 0 && (!isCurrentBarbell || s1 > barWeight)) {
        warmups.push({ weight: s1, reps: 5, unit: userUnit, completed: false, rpe: 6, isWarmup: true, label: 'Blood Flow (~50%)' });
      }
      if (s2 > s1 && s2 < workingWeight) {
        warmups.push({ weight: s2, reps: 3, unit: userUnit, completed: false, rpe: 7, isWarmup: true, label: 'Potentiation (~75%)' });
      }
      if (targetReps <= 4) {
        const s3 = roundStep(workingWeight * 0.88);
        if (s3 > s2 && s3 < workingWeight) {
          warmups.push({ weight: s3, reps: 1, unit: userUnit, completed: false, rpe: 7.5, isWarmup: true, label: 'Neural Primer (~88%)' });
        }
      }
    }
    // Case 3: Heavy load (> 85kg) - 3-4 progressive sets
    else {
      const s1 = roundStep(workingWeight * 0.45);
      const s2 = roundStep(workingWeight * 0.65);
      const s3 = roundStep(workingWeight * 0.82);

      if (s1 > 0 && (!isCurrentBarbell || s1 > barWeight)) {
        warmups.push({ weight: s1, reps: 5, unit: userUnit, completed: false, rpe: 6, isWarmup: true, label: 'Blood Flow (~45%)' });
      }
      if (s2 > s1) {
        warmups.push({ weight: s2, reps: 3, unit: userUnit, completed: false, rpe: 6.5, isWarmup: true, label: 'Groove Velocity (~65%)' });
      }
      if (s3 > s2) {
        warmups.push({ weight: s3, reps: 2, unit: userUnit, completed: false, rpe: 7, isWarmup: true, label: 'Ramp Weight (~82%)' });
      }
      const single = roundStep(workingWeight * 0.91);
      if (single > s3 && single < workingWeight) {
        warmups.push({ weight: single, reps: 1, unit: userUnit, completed: false, rpe: 7.5, isWarmup: true, label: 'CNS Activation (~91%)' });
      }
    }

    return {
      workingWeight,
      warmups,
    };
  }, [currentExercise?.sets, defaultTargetReps, userUnit, isCurrentBarbell]);

  // Warm-up sets generator
  const handleGenerateWarmupSets = () => {
    // P0-1: no working weight → no ramp to insert (button is disabled too).
    if (generatedWarmupPreview.workingWeight === null) return;
    const warmupsToInsert: WorkoutSet[] = generatedWarmupPreview.warmups.map((w) => ({
      weight: w.weight,
      reps: w.reps,
      unit: w.unit,
      completed: false,
      status: 'pending',
      rpe: w.rpe,
      isWarmup: true,
      prescribedWeight: w.weight,
      prescribedReps: w.reps,
      prescribedRpe: w.rpe,
      prescribedUnit: w.unit,
    }));

    setExercises((prev) =>
      prev.map((ex, i) => {
        if (i !== activeExerciseIdx) return ex;
        // FUNC-50: re-applying replaces the previous generated ramp
        // instead of stacking duplicates.
        return {
          ...ex,
          sets: [...warmupsToInsert, ...ex.sets.filter((set) => !set.isWarmup)],
        };
      })
    );

    setIsWarmupModalOpen(false);
    toast.success(t('workout.toastWarmupAdded', { count: warmupsToInsert.length }), t('workout.toastWarmupAddedTitle'));
  };

  const [plateBarWeight, setPlateBarWeight] = useState<number>(() => (userUnit === 'lbs' ? 45 : 20));

  // FUNC-88: bar/target follow a profile-unit change (convert the
  // selected preset to the new unit instead of stranding a kg bar
  // weight in an lbs calculator).
  const prevPlateUnitRef = useRef(userUnit);
  useEffect(() => {
    if (prevPlateUnitRef.current === userUnit) return;
    const prevUnit = prevPlateUnitRef.current;
    prevPlateUnitRef.current = userUnit;
    setPlateBarWeight((bar) => {
      const preset = BARBELL_PRESETS.find(
        (p) => (prevUnit === 'kg' ? p.weightKg : p.weightLbs) === bar,
      );
      if (preset) return userUnit === 'kg' ? preset.weightKg : preset.weightLbs;
      return userUnit === 'lbs' ? 45 : 20;
    });
    setPlateTargetWeight((w) =>
      w > 0
        ? Math.round((userUnit === 'lbs' ? kgToLbs(w) : lbsToKg(w)) * 10) / 10
        : w,
    );
  }, [userUnit]);

  // Live Plate Calculator trigger
  const openPlateCalculatorForWeight = (weight: number) => {
    setPlateTargetWeight(weight);
    setIsPlateModalOpen(true);
  };

  // Plate calculation result
  const plateResult = useMemo(() => {
    return calculatePlates(plateTargetWeight, plateBarWeight, userUnit);
  }, [plateTargetWeight, plateBarWeight, userUnit]);

  // Total volume and completed metrics
  const sessionStats = useMemo(() => {
    // Final-cert D-3: volume is the canonical DI-05 definition
    // (lib/volume) — the old loop converted lbs but omitted bodyweight
    // load, so bodyweight sets contributed 0 to the live counter.
    // Set COUNTS keep the live counter's own semantics (a completed
    // 0-rep set still counts as a completed set here).
    let completedSetsCount = 0;
    let totalSetsCount = 0;

    for (const ex of exercises) {
      for (const s of ex.sets) {
        if (s.isWarmup) continue; // FUNC-50: warm-ups aren't working sets
        totalSetsCount++;
        if (isActiveSetCompleted(s)) {
          completedSetsCount++;
        }
      }
    }
    const totalVolumeKg = exercises.reduce(
      (acc, ex) => acc + calculateExerciseVolumeKg(ex, profile?.bodyweightKg),
      0,
    );

    // PERF-6: duration derived from the persisted start timestamp
    // at memo time; isFinishModalOpen in deps refreshes it the
    // moment the finish sheet (its only display) opens. Finish
    // itself recomputes via getSessionDuration (J2.3).
    const elapsedSeconds = getElapsedSeconds(sessionStartTime, Date.now());
    return {
      totalVolumeKg: Math.round(totalVolumeKg),
      completedSetsCount,
      totalSetsCount,
      durationMinutes: Math.round(elapsedSeconds / 60),
      durationSeconds: elapsedSeconds,
      durationFormatted: formatDuration(elapsedSeconds),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exercises, profile?.bodyweightKg, sessionStartTime, isFinishModalOpen]);

  // Pause Workout & Save Draft to resume later
  const handlePauseWorkout = () => {
    // §15: pausing is this session's own save — the ownership rule
    // applies, but leaving must never be blocked by it: if a newer
    // session owns the slot, this one exits unsaved (and no "paused"
    // toast lies about it).
    const ownsSlot = shouldAutosaveDraft(useStore.getState().activeWorkoutDraft, sessionStartTime);
    if (ownsSlot) {
      // FUNC-13: keep session date/plan identity; no autoStart flag,
      // so a paused session stays paused until Resume is tapped.
      saveWorkoutDraft({
        date: getLocalDateOfTimestamp(sessionStartTime),
        name: workoutName,
        planId,
        exercises,
        startedFromPlan: workoutName,
        startedFromPlanId: planId ?? null,
        sessionStartTime,
        savedAt: new Date().toISOString(),
      });
      toast.info(t('workout.toastPaused'), t('workout.toastPausedTitle'));
    }
    if (onPause) {
      onPause();
    } else {
      onCancel();
    }
  };

  // Finish Workout & detect PRs
  const handleConfirmFinish = () => {
    // QA4-028: in-flight guard — a second tap while finishing must not
    // mint and save a duplicate workout (the id is created below).
    if (isFinishingRef.current) return;
    // W4 (audit): date the session by when it STARTED, not when Finish
    // was tapped — a 23:40 → 00:20 session belongs to the start day for
    // streaks, adherence, and weekly totals. sessionStartTime is always
    // defined (defaults to Date.now(), restored from the draft), and
    // this one `today` feeds the entry AND its PRs, so all three stay
    // on the same day. Pause-draft dates are untouched: the draft date
    // is not the record date.
    const today = getLocalDateOfTimestamp(sessionStartTime);
    const { validExercises, hasCompletedSets, hasMeaningfulData } = finalizeWorkoutExercises(exercises);

    if (!hasMeaningfulData) {
      toast.error(t('workout.toastCannotFinish'), t('workout.toastCannotFinishTitle'));
      return;
    }

    // W6 (audit): a throw anywhere below used to leave the Save
    // button disabled for the modal's life — the ref (and the
    // state flag) were never reset. try/finally restores both.
    try {
      isFinishingRef.current = true;
      setIsFinishing(true);

      // PR detection (only evaluates completed sets). FUNC-24:
      // outcomes are COMPUTED here but minted only after onFinish
      // saves the workout — a throw/abandon below must not orphan
      // PR records, and duplicate blocks of one exercise aggregate
      // into a single evaluation instead of minting against stale
      // props twice.
      const pendingPRs: PersonalRecord[] = [];
      // FUNC-89: session id minted up front so PRs carry it.
      const workoutId = safeRandomId('wk');
      let newPRsCount = 0;
      if (hasCompletedSets) {
        const userBW = profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG;
        const byExercise = new Map<string, { name: string; sets: WorkoutSet[] }>();
        for (const ex of validExercises) {
          const key = ex.name.trim().toLowerCase();
          const agg = byExercise.get(key) || { name: ex.name, sets: [] };
          agg.sets.push(...ex.sets);
          byExercise.set(key, agg);
        }
        for (const { name, sets } of byExercise.values()) {
          const existingPRs = prs.filter((p) => p.exercise.toLowerCase() === name.toLowerCase());
          const currentBests = priorPRBests(existingPRs);

          // §23 (Phase 3.1): finish detection IS the shared session
          // computation — computeSessionBest + gateSessionOutcome are
          // exactly what the derived-PR replay re-runs over history,
          // so the banner count, the stored record and every later
          // recompute agree by construction. (This block used to be a
          // private third copy of the same logic, free to drift.)
          // One deliberate unification: a first-exposure outcome of
          // either kind is a baseline and is not counted as a new PR
          // (the old copy counted first-exposure rep PRs).
          const best = computeSessionBest(name, sets, workouts, userBW, today);
          const outcome = gateSessionOutcome(best, currentBests.comparisonKg, currentBests.testedKg);
          if (outcome) {
            const isFirstExposure = existingPRs.length === 0;
            pendingPRs.push({
              id: safeRandomId(outcome.kind === '1rm' ? 'pr' : 'pr_rep'),
              exercise: name,
              weightKg: outcome.weightKg,
              weightLbs: outcome.weightLbs,
              reps: outcome.reps,
              oneRepMax: outcome.oneRepMax,
              date: today,
              workoutId,
              notes: outcomeNote(outcome, isFirstExposure, userUnit),
              prType: outcome.kind,
              // §23: the baseline fact is the field, not only the note.
              isBaseline: isFirstExposure ? true : undefined,
            });
            if (!isFirstExposure) {
              newPRsCount++;
            }
          }
        }
      }

      // Record only what was actually performed or explicitly skipped.
      // Never fall back to the full plan: an interrupted session with zero
      // completed sets is saved with zero sets, not 17 phantom ones.
      const exercisesToSave = getExecutedExercises(validExercises);

      // Honest denominator for adherence: count prescribed sets in the FULL
      // session (before filtering to executed), so finishing 1 of 17 sets
      // reports 1/17 — not a re-baselined 1/1 = 100%.
      let plannedTotalSets: number | undefined;
      {
        let prescribed = 0;
        for (const ex of validExercises) {
          for (let idx = 0; idx < (ex.sets || []).length; idx++) {
            try {
              if (!ex.sets[idx].isWarmup && compareSetAdherence(ex.sets[idx], ex.name || '', idx).isPrescribed) prescribed++;
            } catch { /* treat unparseable sets as unprescribed */ }
          }
        }
        if (prescribed > 0) plannedTotalSets = prescribed;
      }

      // J2.3: the saved duration is recomputed from the persisted
      // start timestamp at the finish instant — the same source the
      // finish summary and the completion screen read — never the
      // last interval tick of local elapsed state.
      const finishDuration = getSessionDuration(sessionStartTime, Date.now());
      const workoutEntry: WorkoutEntry = {
        id: workoutId,
        date: today,
        name: workoutName,
        planId,
        plannedTotalSets,
        durationMinutes: finishDuration.durationMinutes,
        durationSeconds: finishDuration.durationSeconds,
        exercises: exercisesToSave,
      };

      setIsFinishModalOpen(false);
      if (!hasCompletedSets) {
        toast.info(t('workout.toastInterrupted'), t('workout.toastInterruptedTitle'));
      }
      // FUNC-24: workout first, PRs after — never orphan records.
      onFinish(workoutEntry, newPRsCount);
      pendingPRs.forEach((pr) => addPR(pr));
    } finally {
      isFinishingRef.current = false;
      setIsFinishing(false);
    }
  };

  // FUNC-49: adding an exercise fabricates nothing — weight prefills
  // from this lift's history or stays unset; no invented RPE/prescription.
  const handleAddExerciseSelected = (selected: { name: string; isBodyweight?: boolean }) => {
    const isBW = selected.isBodyweight || isBodyweightExercise(selected.name);
    const last = isBW ? null : getLastExercisePerformance(selected.name, workouts, userUnit);
    const baseSets: WorkoutSet[] = [0, 1, 2].map(() => ({
      weight: isBW ? 0 : undefined,
      reps: defaultTargetReps,
      unit: userUnit,
      completed: false,
      status: 'pending' as const,
    }));
    const sets = isBW ? baseSets : prefillUnsetSetsFromHistory(baseSets, last?.sets);
    setExercises((prev) => [...prev, { name: selected.name, sets }]);
    setActiveExerciseIdx(exercises.length);
    setIsAddExerciseModalOpen(false);
    toast.success(t('workout.toastExerciseAdded', { name: selected.name }), t('workout.toastExerciseAddedTitle'));
  };

  // FUNC-49: true empty state instead of a fabricated Bench Press.
  if (exercises.length === 0) {
    return (
      <div className="fixed inset-0 z-50 bg-bg-primary text-text-primary flex flex-col items-center justify-center gap-3 p-6 text-center">
        <Dumbbell className="w-10 h-10 text-text-muted" />
        <h1 className="text-lg font-black">{t('workout.emptyTitle')}</h1>
        <p className="text-sm text-text-secondary">{t('workout.emptyHint')}</p>
        <button
          type="button"
          onClick={() => setIsAddExerciseModalOpen(true)}
          className="btn-primary py-2.5 px-4 text-sm font-bold flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>{t('workout.addExercise')}</span>
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-text-muted px-3 py-2">
          {t('common.cancel')}
        </button>
        <ExerciseSelectorModal
          isOpen={isAddExerciseModalOpen}
          onClose={() => setIsAddExerciseModalOpen(false)}
          onSelectExercise={handleAddExerciseSelected}
        />
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-bg-primary text-text-primary flex flex-col overflow-hidden select-none animate-fade-in font-sans">
      {/* ── Top Bar (Minimal, focused gym header) ───────────── */}
      <header
        // AND-11: full-screen shell header clears the status bar.
        style={{ paddingTop: 'calc(0.625rem + env(safe-area-inset-top, 0px))' }}
        className="px-4 py-2.5 bg-bg-card border-b border-border/80 flex items-center justify-between shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setIsDiscardConfirmOpen(true)}
            className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-lg bg-bg-secondary text-text-muted hover:text-danger flex items-center justify-center transition-colors active:scale-95 cursor-pointer shrink-0"
            aria-label={t('workout.discard')}
            title={t('workout.discard')}
          >
            <X className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-xs sm:text-sm font-bold text-text-primary tracking-tight line-clamp-2 leading-snug font-sans">
              {workoutName}
            </h1>
            <div className="flex items-center gap-1.5 text-2xs font-mono text-text-muted">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <ElapsedTimer sessionStartTime={sessionStartTime} />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* P1-3 (UI/UX audit 2026-11-06): Pause moved into the ⋯ menu
              (it was duplicated there anyway) — the header keeps only
              Finish + the menu so the title gets its two lines back. */}
          <button
            type="button"
            onClick={() => setIsFinishModalOpen(true)}
            className={
              allSetsDone
                ? 'px-2.5 py-1.5 min-h-[44px] rounded-lg bg-emerald-500 hover:bg-emerald-600 border border-transparent text-black font-semibold text-xs flex items-center gap-1 transition-all cursor-pointer shadow-md shadow-emerald-500/20'
                : 'px-2.5 py-1.5 min-h-[44px] rounded-lg bg-bg-secondary hover:bg-emerald-500/15 border border-border/80 hover:border-emerald-500/40 text-text-secondary hover:text-emerald-800 dark:hover:text-emerald-400 font-semibold text-xs flex items-center gap-1 transition-all cursor-pointer'
            }
            title={t('workout.finishWorkout')}
            aria-label={t('workout.finishWorkout')}
          >
            <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            <span className="hidden sm:inline">{t('common.finish')}</span>
          </button>

          {/* P1-3: the Form Coach / Form Cues / Warm-up header buttons
              are gone — all three live in the ⋯ menu below (they were
              duplicates, and the Form Coach button's accent fill read
              as a "selected" state it never had). This reverses the
              earlier promote-for-beginners call per the audit brief. */}

          {/* Secondary ⋯ Tools Menu (Available for quick tools & helper sheets) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsMoreMenuOpen((prev) => !prev)}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-lg bg-bg-secondary hover:bg-bg-tertiary border border-border/80 text-text-secondary hover:text-text-primary transition-all flex items-center justify-center active:scale-95 cursor-pointer"
              aria-label={t('workout.tools')}
              title={t('workout.tools')}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>

            {isMoreMenuOpen && (
              <div
                className="absolute right-0 top-full mt-1.5 w-56 rounded-xl bg-bg-card border border-border shadow-xl p-1.5 z-50 animate-fade-in space-y-1"
                onClick={() => setIsMoreMenuOpen(false)}
              >
                <button
                  type="button"
                  onClick={handlePauseWorkout}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5 text-text-muted" />
                  <span>{t('workout.pauseSaveDraft')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsFinishModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-emerald-800 dark:text-emerald-400 hover:bg-emerald-500/10 transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>{t('workout.finishWorkout')}</span>
                </button>
                <div className="border-t border-border/40 my-1" />
                <button
                  type="button"
                  onClick={() => {
                    const firstW = parseFloat(String(currentExercise.sets[activeSetIdx]?.weight || currentExercise.sets[0]?.weight)) || 60;
                    openPlateCalculatorForWeight(firstW);
                  }}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Dumbbell className="w-3.5 h-3.5 text-accent" />
                  <span>{t('workout.plateHelper')}</span>
                </button>
                {isFormCoachSupported && (
                <button
                  type="button"
                  aria-label={t('tools.formCoachTitle')}
                  onClick={() => {
                    setIsMoreMenuOpen(false);
                    setShowFormCoach(true);
                  }}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-accent" />
                  <span>{t('tools.formCoachTitle')}</span>
                </button>
                )}

                {hasFormSurface && (
                  <button
                    type="button"
                    onClick={() => setShowFormCues((prev) => !prev)}
                    className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-accent" />
                    <span>{t('workout.formCuesHeading')}</span>
                  </button>
                )}
                {prescription?.whyThisWeight && (
                  <button
                    type="button"
                    onClick={() => setShowWhyTarget((prev) => !prev)}
                    className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                  >
                    <Bot className="w-3.5 h-3.5 text-accent" />
                    <span>{t('workout.whyTargetWeight')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsWarmupModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Flame className="w-3.5 h-3.5 text-amber-800 dark:text-amber-400" />
                  <span>{t('workout.warmupSets')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAdaptModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-accent/15 hover:text-accent-text transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Zap className="w-3.5 h-3.5 text-accent" />
                  <span>{t('workout.changeRoutine')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsVoiceModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <Mic className="w-3.5 h-3.5 text-text-muted" />
                  <span>{t('workout.voiceDictation')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddExerciseModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 border-t border-border/40 pt-1.5 min-h-[44px] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-text-muted" />
                  <span>{t('workout.addExercise')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsSwapModalOpen(true)}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5 text-accent" />
                  <span>{t('workout.swapExercise')}</span>
                </button>
                {/* P1-3: the crowded-gym toggle moved here from its own
                    bar under the header; the Swap/Keep banner it arms
                    still appears in the workout when relevant. */}
                <button
                  type="button"
                  onClick={() => setGymPacked((v) => !v)}
                  aria-pressed={gymPacked}
                  className="w-full px-3 py-2 rounded-lg text-left text-xs font-semibold text-text-primary hover:bg-bg-secondary transition-colors flex items-center gap-2 min-h-[44px] cursor-pointer"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5 text-text-muted" />
                  <span>{t('workout.swapBusyEquipment')}</span>
                  {gymPacked && <Check className="w-3.5 h-3.5 text-accent ml-auto" />}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* ── Exercise Navigation Bar (Focused 1 of N with hairline progress) ── */}
      <nav className="bg-bg-card border-b border-border/80 px-4 py-2 flex items-center justify-between shrink-0 max-w-[480px] mx-auto w-full">
        <button
          type="button"
          disabled={activeExerciseIdx === 0}
          onClick={() => setActiveExerciseIdx((prev) => Math.max(0, prev - 1))}
          className="p-2 min-h-[44px] min-w-[44px] rounded-lg text-text-muted hover:text-text-primary transition-all flex items-center justify-center gap-1 cursor-pointer"
          aria-label={t('workout.previousExercise')}
        >
          <ChevronLeft className="w-4 h-4" />
          <span className="text-xs font-semibold hidden sm:inline">{t('workout.prev')}</span>
        </button>

        <div
          onClick={() => setIsExerciseJumpOpen(true)}
          className="flex flex-col items-center cursor-pointer hover:opacity-80 transition-opacity"
          title={t('workout.jumpTitle')}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') setIsExerciseJumpOpen(true);
          }}
        >
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-mono font-black text-accent-text">
              {activeExerciseIdx + 1}
            </span>
            <span className="text-xs font-mono text-text-muted">{t('workout.of')}</span>
            <span className="text-xs font-mono font-bold text-text-secondary">
              {exercises.length}
            </span>
            <span className="text-2xs text-accent-text font-sans">▾</span>
          </div>
          {/* Hairline progress track */}
          <div className="w-24 h-1 bg-bg-secondary rounded-full overflow-hidden mt-1">
            <div
              className="h-full bg-accent transition-all duration-300 rounded-full"
              style={{ width: `${((activeExerciseIdx + 1) / exercises.length) * 100}%` }}
            />
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setIsAddExerciseModalOpen(true)}
            className="p-2 min-h-[44px] min-w-[44px] rounded-lg text-text-muted hover:text-accent transition-colors flex items-center justify-center cursor-pointer"
            title={t('workout.addExerciseTitle')}
            aria-label={t('workout.addExerciseTitle')}
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={activeExerciseIdx === exercises.length - 1}
            onClick={() => setActiveExerciseIdx((prev) => Math.min(exercises.length - 1, prev + 1))}
            className="p-2 min-h-[44px] min-w-[44px] rounded-lg text-text-muted hover:text-text-primary transition-all flex items-center justify-center gap-1 cursor-pointer"
            aria-label={t('workout.nextExercise')}
          >
            <span className="text-xs font-semibold hidden sm:inline">{t('workout.next')}</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </nav>

      {/* P1-3: the crowded-gym toggle bar that lived here moved into
          the ⋯ menu as "Swap for busy equipment" (gymPacked state and
          the Swap/Keep banner below are unchanged). */}

      {/* ── Main Exercise Focus Workspace (Radically simplified) ───────── */}
      {/* Audit phase 5, task 5.1(m): bottom padding is mode-aware.
          Beginner mode's action bar is IN FLOW below this main, so a
          fixed pb-16 left a dead 64px gap above it; advanced mode
          keeps pb-16 as clearance for the floating rest-timer pill. */}
      <main className={`flex-1 overflow-y-auto px-4 sm:px-6 py-4 max-w-[480px] mx-auto w-full ${workoutMode === 'beginner' ? 'pb-6' : 'pb-16'}`}>
        {/* Crowded-gym swap banner for the current exercise */}
        {gymPacked &&
          currentExercise &&
          packedSwaps[activeExerciseIdx] &&
          !packedDismissed.has(currentExercise.name) &&
          currentExercise.sets.some((s) => !isActiveSetCompleted(s)) && (
            <PackedSwapBanner
              text={t('packed.tryInstead', { name: packedSwaps[activeExerciseIdx]!.name })}
              swapLabel={t('packed.swap')}
              keepLabel={t('packed.keep')}
              onSwap={() => applyPackedSwapAt(activeExerciseIdx)}
              onKeep={() => dismissPackedFor(currentExercise.name)}
            />
          )}

        {/* First-time guidance tips (Idea 9) */}
        {showFirstTimeTips && (
          <div className="mb-4 p-3.5 rounded-xl bg-accent/10 border border-accent/30 space-y-2 animate-fade-in">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-accent-text flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-accent" />
                <span>{t('workout.quickTips')}</span>
              </span>
              <button
                type="button"
                onClick={dismissFirstTimeTips}
                className="text-2xs text-text-muted hover:text-text-primary px-2 py-0.5 rounded bg-bg-secondary border border-border transition-colors"
              >
                {t('workout.gotIt')}
              </button>
            </div>
            <ul className="text-xs text-text-secondary space-y-1 list-disc list-inside">
              <li>{t('workout.tip1')}</li>
              <li>{t('workout.tip2')}</li>
              <li>{t('workout.tip3')}</li>
            </ul>
          </div>
        )}

        {/* Exercise Header */}
        <section className="mb-5 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-2xs font-semibold text-text-muted uppercase tracking-wider font-sans">
              {t('workout.exerciseOf', { current: activeExerciseIdx + 1, total: exercises.length })}
            </span>
            <span className="text-2xs font-mono text-text-muted uppercase">
              {getEquipmentType(currentExercise.name)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              {isEditingName ? (
                <div ref={renameContainerRef} className="relative w-full z-40">
                  <div className="relative flex items-center">
                    <input
                      ref={renameInputRef}
                      type="text"
                      autoFocus
                      value={localExerciseName}
                      placeholder={t('workout.renamePlaceholder')}
                      aria-label={t('workout.changeAria', { name: currentExercise.name })}
                      onChange={(e) => {
                        setLocalExerciseName(e.target.value);
                        setSelectedSuggestionIdx(-1);
                      }}
                      onKeyDown={handleRenameKeyDown}
                      className="text-lg sm:text-2xl font-black text-text-primary bg-bg-secondary rounded-xl pl-3 pr-9 py-2 border-2 border-accent outline-none w-full tracking-tight font-sans shadow-xl shadow-black/60"
                    />
                    {localExerciseName && (
                      <button
                        type="button"
                        onClick={() => {
                          setLocalExerciseName('');
                          renameInputRef.current?.focus();
                        }}
                        className="absolute right-2.5 p-1 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-md text-text-muted hover:text-text-primary transition-colors"
                        title={t('workout.clearSearch')}
                        aria-label={t('workout.clearSearch')}
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {/* Dropdown Menu for Exercise Suggestions */}
                  <div className="absolute left-0 right-0 top-full mt-1.5 bg-bg-card/95 backdrop-blur-md border border-border/80 rounded-2xl shadow-2xl shadow-black/80 overflow-hidden z-50 animate-scale-in">
                    {/* Suggestions Header */}
                    <div className="px-3 py-2 bg-bg-secondary/80 border-b border-border/50 flex items-center justify-between text-2xs font-semibold text-text-muted uppercase tracking-wider">
                      <span className="truncate">
                        {localExerciseName.trim()
                          ? t('workout.matchesFor', { query: localExerciseName.trim() })
                          : t('workout.similarExercises', { muscle: getExerciseMuscle(currentExercise.name) })}
                      </span>
                      <span className="font-mono text-accent shrink-0">
                        {t('workout.foundCount', { count: renameSuggestions.length })}
                      </span>
                    </div>

                    {/* Suggestions List */}
                    <div className="max-h-60 overflow-y-auto divide-y divide-border/20">
                      {renameSuggestions.map((item, idx) => {
                        const isHighlighted = idx === selectedSuggestionIdx;
                        const isCurrent = item.name.toLowerCase() === (currentExercise.name || '').toLowerCase();
                        return (
                          <button
                            key={item.id || item.name}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleSelectNewExerciseName(item.name, item.isBodyweight)}
                            className={`w-full px-3.5 py-2.5 min-h-[44px] text-left flex items-center justify-between gap-2 transition-colors ${
                              isHighlighted
                                ? 'bg-accent/20 text-accent'
                                : 'hover:bg-bg-secondary text-text-primary'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className={`text-xs font-bold break-words min-w-0 ${isHighlighted ? 'text-accent-text' : 'text-text-primary'}`}>
                                  {item.name}
                                </span>
                                {isCurrent && (
                                  <span className="text-2xs px-1.5 py-0.2 rounded bg-accent/20 text-accent-text font-semibold shrink-0">
                                    {t('workout.current')}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5 text-2xs text-text-muted">
                                <span className="px-1.5 py-0.5 rounded bg-bg-secondary border border-border/40 font-medium">
                                  {item.muscle}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-bg-secondary border border-border/40 font-medium">
                                  {item.equipment}
                                </span>
                                {item.isBodyweight && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-800 dark:text-emerald-400 border border-emerald-500/20 font-medium">
                                    {t('workout.bodyweight')}
                                  </span>
                                )}
                              </div>
                            </div>
                            <ArrowRightLeft className={`w-3.5 h-3.5 shrink-0 ${isHighlighted ? 'text-accent' : 'text-text-muted'}`} />
                          </button>
                        );
                      })}

                      {renameSuggestions.length === 0 && (
                        <div className="px-4 py-4 text-center text-xs text-text-muted">
                          {t('workout.noMatching')}
                        </div>
                      )}

                      {/* Custom name option when typed name is non-empty and not exact match */}
                      {localExerciseName.trim() &&
                        !renameSuggestions.some(
                          (s) => s.name.toLowerCase() === localExerciseName.trim().toLowerCase()
                        ) && (
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => handleSelectNewExerciseName(localExerciseName.trim())}
                            className="w-full px-3.5 py-2.5 min-h-[44px] text-left flex items-center justify-between gap-2 bg-accent/10 hover:bg-accent/20 text-accent transition-colors border-t border-accent/20"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Plus className="w-3.5 h-3.5 shrink-0" />
                              <span className="text-xs font-bold break-words min-w-0">
                                {t('workout.useCustomName', { name: localExerciseName.trim() })}
                              </span>
                            </div>
                            <span className="text-2xs font-mono uppercase text-accent-text/80 shrink-0">{t('workout.custom')}</span>
                          </button>
                        )}
                    </div>

                    {/* Bottom Action: Browse all categories via modal */}
                    <div className="p-2 bg-bg-secondary/90 border-t border-border/60 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setIsEditingName(false);
                          setIsChangeExerciseModalOpen(true);
                        }}
                        className="flex-1 py-1.5 px-3 rounded-xl bg-bg-tertiary hover:bg-bg-card border border-border/70 text-text-secondary hover:text-text-primary text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Dumbbell className="w-3.5 h-3.5 text-accent" />
                        <span>{t('workout.browseCategories')}</span>
                      </button>

                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setLocalExerciseName(currentExercise.name);
                          setIsEditingName(false);
                        }}
                        className="py-1.5 px-3 rounded-xl hover:bg-bg-tertiary text-text-muted hover:text-text-primary text-xs transition-colors"
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setLocalExerciseName(currentExercise.name);
                    setSelectedSuggestionIdx(-1);
                    setIsEditingName(true);
                    setTimeout(() => renameInputRef.current?.select(), 50);
                  }}
                  className="flex items-center gap-2 cursor-pointer group text-left bg-transparent border-0 p-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
                  aria-label={t('workout.changeAria', { name: currentExercise.name || t('workout.untitled') })}
                  title={t('workout.changeTitle')}
                >
                  <h2 className="display-title font-display uppercase tracking-tight text-3xl sm:text-4xl text-text-primary group-hover:text-accent transition-colors min-w-0 break-words">
                    {(currentExercise.name || t('workout.untitled')).toUpperCase()}
                  </h2>
                  <div className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-bg-secondary group-hover:bg-accent/15 border border-border/60 group-hover:border-accent/40 text-text-muted group-hover:text-accent transition-all shrink-0">
                    <Edit2 className="w-3 h-3" />
                    <span className="text-xs font-semibold hidden sm:inline">{t('workout.change')}</span>
                  </div>
                </button>
              )}
            </div>

            {exercises.length > 1 && (
              <button
                type="button"
                onClick={() => handleRemoveExercise(activeExerciseIdx)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-text-muted hover:text-red-800 dark:hover:text-red-300 hover:bg-red-500/10 transition-colors shrink-0"
                aria-label={t('workout.removeExercise')}
                title={t('workout.removeExercise')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Context & Target — P1-3: one line, "Target 60 kg × 8 ·
              Last 60 kg × 10", so the beginner viewport holds name +
              target + set pills + Weight/Reps cards together. */}
          <div className="px-3 py-2 rounded-xl bg-bg-card border border-border/80 mt-2 flex items-center gap-x-2 gap-y-0.5 flex-wrap">
            <span className="text-xs font-bold text-text-primary whitespace-nowrap">
              {targetDisplay.isUnconfigured
                ? targetDisplay.text
                : `${t('workout.targetShort')} ${targetDisplay.text}`}
            </span>
            {workoutMode === 'advanced' && targetDisplay.targetRpe !== undefined && (
              <span className="text-xs font-mono text-text-muted">
                @{targetDisplay.targetRpe}
              </span>
            )}
            <span aria-hidden="true" className="text-text-muted">·</span>
            <span className="text-xs font-semibold text-text-secondary whitespace-nowrap">
              {(() => {
                const lastText = prescription?.lastPerformance
                  ? t('workout.lastPerformance', {
                      weight: prescription.lastPerformance.weight,
                      unit: userUnit,
                      reps: prescription.lastPerformance.reps,
                    })
                  : lastPerf
                  ? lastPerf.summary
                  : fallbackPR
                  ? t('workout.baseline', {
                      weight: userUnit === 'lbs' ? fallbackPR.weightLbs : fallbackPR.weightKg,
                      unit: userUnit,
                      reps: fallbackPR.reps,
                    })
                  : null;
                return lastText
                  ? `${t('workout.lastShort')} ${lastText}`
                  : t('workout.firstExposure');
              })()}
            </span>
          </div>
        </section>

        {density === 'detailed' && previousSessions.length > 0 && (
          <CollapsibleDetails label={t('workout.previousSessions')}>
            <ul className="space-y-2">
              {previousSessions.map((entry, i) => (
                <li key={`${entry.date}-${i}`} className="text-xs">
                  <span className="font-mono text-text-muted">{entry.date.split('T')[0]} · </span>
                  <span className="text-text-secondary">
                    {entry.sets.map((set, j) => (
                      <span key={j}>
                        {j > 0 ? ', ' : ''}
                        {set.weight ? `${set.weight} ${set.unit} × ${set.reps}` : `BW × ${set.reps}`}
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </CollapsibleDetails>
        )}

        {workoutMode === 'beginner' ? (
          /* ── BEGINNER MODE: ONE SET AT A TIME (Idea 4 & 5) ── */
          <section className="space-y-4">
            {/* Set pills navigator */}
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                {t('workout.setOf', { current: activeSetIdx + 1, total: currentExercise.sets.length })}
              </span>
              <div className="flex items-center gap-1.5">
                {currentExercise.sets.map((s, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setActiveSetIdx(idx);
                      setShowEffortPrompt(false);
                    }}
                    className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full text-xs font-bold font-mono transition-all flex items-center justify-center ${
                      idx === activeSetIdx && !showEffortPrompt
                        ? 'bg-accent text-accent-on font-black shadow-xs'
                        : isActiveSetCompleted(s)
                        ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-400 border border-emerald-500/30'
                        : s.status === 'skipped'
                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-400 border border-amber-500/40'
                        : s.isWarmup
                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-400 border border-amber-500/40'
                        : 'bg-bg-secondary text-text-muted border border-border/60 hover:text-text-primary'
                    }`}
                    title={isActiveSetCompleted(s) ? t('workout.loggedSetTitle', { n: idx + 1 }) : s.status === 'skipped' ? t('workout.skippedSet', { n: idx + 1 }) : s.isWarmup ? t('workout.warmupSet', { n: idx + 1 }) : t('workout.setN', { n: idx + 1 })}
                    aria-label={isActiveSetCompleted(s) ? t('workout.loggedSetTitle', { n: idx + 1 }) : undefined}
                  >
                    {isActiveSetCompleted(s) ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : s.status === 'skipped' ? 'S' : s.isWarmup ? 'W' : idx + 1}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleAddSet}
                  className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-bg-secondary text-accent-text border border-accent/30 hover:bg-accent/15 flex items-center justify-center text-xs ml-1 cursor-pointer"
                  title={t('workout.addSetTitle')}
                  aria-label={t('workout.addSetTitle')}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                {currentExercise.sets.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      handleRemoveSet(currentExercise.sets.length - 1);
                      setActiveSetIdx((prev) => Math.min(prev, currentExercise.sets.length - 2));
                    }}
                    className="h-10 min-h-[44px] px-2.5 rounded-full bg-bg-secondary text-text-muted border border-border/60 hover:text-danger hover:border-danger/40 flex items-center justify-center text-xs font-bold font-mono ml-1 cursor-pointer"
                    title={t('workout.removeLastSet')}
                    aria-label={t('workout.removeLastSet')}
                  >
                    {t('workout.removeSetShort')}
                  </button>
                )}
              </div>
            </div>

            {showEffortPrompt ? (
              /* Post-exercise effort prompt (Idea 5: Ask effort once per exercise) */
              <div className="card p-5 bg-gradient-to-br from-bg-card via-bg-card to-accent/10 border border-accent/40 text-center space-y-4 animate-fade-in shadow-md">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 text-emerald-800 dark:text-emerald-400 flex items-center justify-center mx-auto text-xl font-bold">
                  <Check className="w-6 h-6 stroke-[3]" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-text-primary tracking-tight">
                    {t('workout.completedSuffix', { name: currentExercise.name })}
                  </h3>
                  <p className="text-xs text-text-secondary mt-1">
                    {t('workout.howHard')}
                  </p>
                </div>

                {/* P3-I4: auto-fit rem-floor grid — 3 cols on normal phones, collapses at 320px / 250% text instead of crushing */}
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2 pt-1 [&>*]:min-w-0">
                  <button
                    type="button"
                    onClick={() => handleLogExerciseEffort(7, 'easy')}
                    className={`p-3 rounded-xl border active:scale-95 transition-all text-center cursor-pointer ${
                      effortChosen === 'easy'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-800 dark:text-emerald-400'
                        : 'bg-bg-secondary border-border/80 hover:border-emerald-500/60'
                    }`}
                  >
                    <span className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-800 dark:text-emerald-400 flex items-center justify-center mx-auto mb-1.5 font-mono font-bold text-xs">
                      @7
                    </span>
                    <span className="text-xs font-bold text-text-primary block">{t('workout.easy')}</span>
                    <span className="text-xs text-text-muted">{t('workout.easyDesc')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLogExerciseEffort(8, 'good')}
                    className={`p-3 rounded-xl border active:scale-95 transition-all text-center cursor-pointer ${
                      effortChosen === 'good'
                        ? 'bg-accent/20 border-accent text-accent'
                        : 'bg-bg-secondary border-border/80 hover:border-accent/60'
                    }`}
                  >
                    <span className="w-7 h-7 rounded-lg bg-accent/15 text-accent-text flex items-center justify-center mx-auto mb-1.5 font-mono font-bold text-xs">
                      @8
                    </span>
                    <span className="text-xs font-bold text-accent-text block">{t('workout.target')}</span>
                    <span className="text-xs text-text-muted">{t('workout.targetDesc')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLogExerciseEffort(9.5, 'hard')}
                    className={`p-3 rounded-xl border active:scale-95 transition-all text-center cursor-pointer ${
                      effortChosen === 'hard'
                        ? 'bg-warning/20 border-warning text-warning'
                        : 'bg-bg-secondary border-border/80 hover:border-warning/60'
                    }`}
                  >
                    <span className="w-7 h-7 rounded-lg bg-warning/15 text-warning flex items-center justify-center mx-auto mb-1.5 font-mono font-bold text-xs">
                      @9.5
                    </span>
                    <span className="text-xs font-bold text-text-primary block">{t('workout.hard')}</span>
                    <span className="text-xs text-text-muted">{t('workout.hardDesc')}</span>
                  </button>
                </div>

                <div className="pt-2">
                  {activeExerciseIdx < exercises.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowEffortPrompt(false);
                        setActiveExerciseIdx((prev) => prev + 1);
                      }}
                      className="btn-primary w-full py-3 text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>{t('workout.nextWithName', { name: exercises[activeExerciseIdx + 1]?.name })}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowEffortPrompt(false)}
                      className="btn-secondary w-full py-3 text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>{t('common.continue')}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              /* The One Set Focus Card — P1-3: padding tightened (not
                 the numerals) so name + target line + pills + both
                 stepper cards fit one 360×740 viewport. */
              <div className="card p-4 sm:p-5 bg-bg-card border border-border/80 shadow-md space-y-4 animate-fade-in">
                <div className="space-y-4">
                  {/* F3: a completed set selected via its pill is being
                      EDITED, not logged anew — say so, or the athlete
                      cannot tell the values below are the saved record
                      (changes write through to the draft as they type). */}
                  {isActiveSetCompleted(currentExercise.sets[activeSetIdx]) && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-400">
                      <Edit2 className="w-3.5 h-3.5 shrink-0" />
                      <p className="text-xs font-semibold">
                        {t('workout.editingLoggedSet', { n: activeSetIdx + 1 })}
                      </p>
                    </div>
                  )}
                  {/* Weight Stepper Row (Reference: Screen 12 & Screen 6) */}
                  <div className="p-3 sm:p-4 rounded-2xl bg-bg-secondary/40 border border-border/70 flex flex-col items-center gap-2">
                    <span className="text-2xs font-bold uppercase tracking-wider text-text-muted">
                      {isCurrentBodyweight ? t('workout.addedWeight', { unit: userUnit }) : isCurrentDumbbell ? t('workout.weightPerDb', { unit: userUnit }) : t('workout.weight', { unit: userUnit })}
                    </span>
                    <div className="w-full flex items-center justify-between px-2">
                      <button
                        type="button"
                        onClick={() => handleWeightStep(activeSetIdx, -currentWeightStep)}
                        aria-label={t('workout.decreaseWeight')}
                        className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-bg-card hover:bg-bg-tertiary text-text-primary border border-border/80 font-bold text-2xl flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-xs"
                      >
                        -
                      </button>

                      <div className="flex flex-col items-center">
                        <div className="flex items-baseline justify-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            aria-label={isCurrentBodyweight ? t('workout.addedWeightAria', { unit: userUnit }) : t('workout.weightAria', { unit: userUnit })}
                            value={weightInputStr !== null ? weightInputStr : (currentExercise.sets[activeSetIdx]?.weight !== undefined ? String(currentExercise.sets[activeSetIdx].weight) : '')}
                            placeholder={isCurrentBodyweight ? '0' : (currentExercise.sets[activeSetIdx]?.prescribedWeight !== undefined ? String(currentExercise.sets[activeSetIdx].prescribedWeight) : '—')}
                            onFocus={(e) => {
                              setWeightInputStr(currentExercise.sets[activeSetIdx]?.weight !== undefined ? String(currentExercise.sets[activeSetIdx].weight) : '');
                              e.target.select();
                            }}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '' || /^\d*\.?\d*$/.test(val)) {
                                setWeightInputStr(val);
                                handleSetWeightChange(activeSetIdx, val);
                              }
                            }}
                            onBlur={() => {
                              setWeightInputStr(null);
                            }}
                            className="w-32 px-1 text-center font-sans font-black text-4xl sm:text-5xl text-text-primary bg-transparent outline-none border-none tabular-nums tracking-tight"
                          />
                          <span className="text-sm sm:text-base font-bold text-text-muted">
                            {isCurrentBodyweight ? 'BW' : userUnit}
                          </span>
                        </div>
                        {isCurrentBodyweight && (
                          <span className="text-xs text-accent-text font-semibold mt-0.5">
                            {currentExercise.sets[activeSetIdx]?.weight === undefined || currentExercise.sets[activeSetIdx]?.weight === 0 ? t('workout.bodyweight') : `+${currentExercise.sets[activeSetIdx]?.weight} ${userUnit}`}
                          </span>
                        )}
                        {isCurrentDumbbell && (
                          <span className="text-xs font-mono font-medium text-amber-800/90 dark:text-amber-400/90 mt-0.5" title={t('active.weightPerDumbbell')}>
                            {t('workout.perDumbbell')}
                          </span>
                        )}
                        {isCurrentBarbell && (
                          (() => {
                            const w = parseFloat(String(currentExercise.sets[activeSetIdx]?.weight)) || 0;
                            const plates = getPlateSummary(w, userUnit);
                            return plates ? (
                              <span className="text-2xs font-mono font-medium text-accent-text/90 mt-0.5" title={plates}>
                                [{plates}]
                              </span>
                            ) : null;
                          })()
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleWeightStep(activeSetIdx, currentWeightStep)}
                        aria-label={t('workout.increaseWeight')}
                        className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-bg-card hover:bg-bg-tertiary text-text-primary border border-border/80 font-bold text-2xl flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-xs"
                      >
                        +
                      </button>
                    </div>

                    {/* Quick increment chips */}
                    <div className="flex items-center justify-center gap-1.5 pt-1">
                      {[-5, -2.5, 2.5, 5].map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          onClick={() => handleWeightStep(activeSetIdx, delta)}
                          aria-label={t('workout.adjustWeightBy', { delta: delta > 0 ? `+${delta}` : delta, unit: userUnit })}
                          className="px-2.5 py-1 min-h-[44px] rounded-lg bg-bg-card hover:bg-bg-tertiary border border-border/70 text-text-secondary hover:text-text-primary text-xs font-mono font-bold active:scale-95 transition-all cursor-pointer"
                        >
                          {delta > 0 ? `+${delta}` : delta}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Reps Stepper Row (Reference: Screen 12 & Screen 6) */}
                  <div className="p-3 sm:p-4 rounded-2xl bg-bg-secondary/40 border border-border/70 flex flex-col items-center gap-2">
                    <span className="text-2xs font-bold uppercase tracking-wider text-text-muted">
                      {t('workout.reps')}
                    </span>
                    <div className="w-full flex items-center justify-between px-2">
                      <button
                        type="button"
                        onClick={() => handleRepsStep(activeSetIdx, -1)}
                        aria-label={t('workout.decreaseReps')}
                        className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-bg-card hover:bg-bg-tertiary text-text-primary border border-border/80 font-bold text-2xl flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-xs"
                      >
                        -
                      </button>
                      <div className="flex items-baseline justify-center gap-1.5">
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={t('workout.reps')}
                          value={currentExercise.sets[activeSetIdx]?.reps ?? ''}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '' || /^\d*$/.test(val)) {
                              handleSetRepsChange(activeSetIdx, val);
                            }
                          }}
                          className="w-24 px-1 text-center font-sans font-black text-4xl sm:text-5xl text-text-primary bg-transparent outline-none border-none tabular-nums tracking-tight"
                        />
                        <span className="text-sm sm:text-base font-bold text-text-muted">{t('workout.reps').toLowerCase()}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRepsStep(activeSetIdx, 1)}
                        aria-label={t('workout.increaseReps')}
                        className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-bg-card hover:bg-bg-tertiary text-text-primary border border-border/80 font-bold text-2xl flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-xs"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>

                {/* Beginner Mode Effort (RPE) Picker Button — 360px:
                    the pill may wrap its label onto a second line
                    (Hindi label is ~33 chars) instead of forcing the
                    row wider than the screen. */}
                <div className="flex items-center justify-center pt-0.5 pb-1">
                  <button
                    type="button"
                    onClick={() => setActiveRpePickerSetIdx(activeSetIdx)}
                    className="inline-flex flex-wrap justify-center max-w-full items-center gap-2 px-3 py-2 min-h-[44px] rounded-xl bg-bg-secondary hover:bg-bg-tertiary border border-border/70 hover:border-accent/40 text-xs font-mono font-bold text-text-secondary hover:text-text-primary active:scale-95 transition-all cursor-pointer"
                    title={t('active.targetEffortTitle')}
                  >
                    <span className="text-accent-text font-black text-xs sm:text-sm">{currentExercise.sets[activeSetIdx]?.rpe ? `@${currentExercise.sets[activeSetIdx].rpe}` : 'RPE'}</span>
                    <span className="text-text-muted text-xs font-sans whitespace-normal text-center leading-snug">
                      {t('workout.effortRpe')}
                    </span>
                  </button>
                </div>

                {/* P1-3: Skip / Complete Set moved OUT of the scroll
                    flow into the fixed bottom action bar (rendered
                    after </main> below) — always visible, one-handed. */}
              </div>

            )}

            {/* Exercise Switcher Navigation CTA */}
            {!showEffortPrompt && (
              <div className="pt-3 space-y-2">
                {activeExerciseIdx < exercises.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setActiveExerciseIdx((prev) => prev + 1)}
                    className="btn-secondary w-full py-3.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:border-accent text-text-primary transition-all shadow-xs cursor-pointer"
                  >
                    <span>{t('workout.nextExerciseWithName', { name: exercises[activeExerciseIdx + 1]?.name })}</span>
                    <ChevronRight className="w-4 h-4 text-accent" />
                  </button>
                ) : null}

                {activeExerciseIdx > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveExerciseIdx((prev) => prev - 1)}
                    className="w-full py-2 min-h-[44px] text-xs text-text-muted hover:text-text-primary flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>{t('workout.previousWithName', { name: exercises[activeExerciseIdx - 1]?.name })}</span>
                  </button>
                )}
              </div>
            )}
          </section>
        ) : (
          /* ── ADVANCED MODE: FULL MULTI-SET TABLE (Existing rich view) ── */
          <section className="space-y-1">
            <div className="divide-y divide-border/40">
              {currentExercise.sets.map((set, sIdx) => (
                <div
                  key={sIdx}
                  title={isActiveSetCompleted(set) ? t('workout.loggedSetTitle', { n: sIdx + 1 }) : undefined}
                  className="py-3 flex items-center justify-between gap-1.5 sm:gap-2"
                >
                  {/* Set number */}
                  <div className="w-8 sm:w-12 shrink-0 flex items-center gap-1">
                    {set.status === 'skipped' ? (
                      <span className="text-2xs font-mono font-black px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-400 border border-amber-500/30" title={t('workout.skippedSetTitle')}>
                        S{sIdx + 1}
                      </span>
                    ) : set.isWarmup ? (
                      <span className="text-2xs font-mono font-black px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-400 border border-amber-500/30" title={t('workout.warmupRampTitle')}>
                        W{sIdx + 1}
                      </span>
                    ) : (
                      <span className="text-xs font-semibold text-text-muted font-mono">
                        <span className="sm:hidden">{sIdx + 1}</span>
                        <span className="hidden sm:inline">{t('workout.setN', { n: sIdx + 1 })}</span>
                      </span>
                    )}
                  </div>

                  {/* Weight & Reps inputs */}
                  <div className="flex items-center gap-1 sm:gap-2">
                    {/* Weight Input */}
                    <div className="flex flex-col items-center">
                      <div className="flex items-center bg-bg-secondary rounded-xl px-1.5 sm:px-2 py-1.5 min-h-[44px] border border-border/60 focus-within:border-accent w-[78px] sm:w-[92px] shrink-0">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label={isCurrentBodyweight ? t('workout.setAddedWeightAria', { n: sIdx + 1, unit: userUnit }) : t('workout.setWeightAria', { n: sIdx + 1, unit: userUnit })}
                          value={set.weight !== undefined ? String(set.weight) : ''}
                          placeholder={isCurrentBodyweight ? '0 (BW)' : (set.prescribedWeight !== undefined ? String(set.prescribedWeight) : '—')}
                          onFocus={(e) => e.target.select()}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val === '' || /^\d*\.?\d*$/.test(val)) {
                              handleSetWeightChange(sIdx, val);
                            }
                          }}
                          onBlur={() => {
                            const parsed = typeof set.weight === 'number' ? set.weight : parseFloat(String(set.weight));
                            const finalW = isNaN(parsed)
                              ? (isCurrentBodyweight ? 0 : undefined)
                              : Math.max(0, Math.round(parsed * 10) / 10);
                            handleSetWeightChange(sIdx, finalW !== undefined ? finalW : '');
                          }}
                          className="w-full min-w-0 p-0 text-center font-mono font-bold text-base text-text-primary bg-transparent outline-none tabular-nums"
                        />
                        <span className="text-2xs sm:text-2xs text-text-muted font-medium ml-0.5 shrink-0">{userUnit}</span>
                      </div>
                      {isCurrentDumbbell && (
                        <span className="text-xs font-mono text-amber-800/90 dark:text-amber-400/90 mt-0.5 truncate max-w-[80px] sm:max-w-[100px] text-center" title={t('active.weightPerDumbbell')}>
                          / db
                        </span>
                      )}
                      {isCurrentBarbell && (
                        (() => {
                          const w = typeof set.weight === 'number' && !isNaN(set.weight) ? set.weight : 0;
                          const plates = w > 0 ? getPlateSummary(w, userUnit) : null;
                          return plates ? (
                            <span className="text-2xs font-mono text-accent-text/80 mt-0.5 truncate max-w-[80px] sm:max-w-[100px] text-center" title={plates}>
                              {plates}
                            </span>
                          ) : null;
                        })()
                      )}
                    </div>

                    <span className="text-text-muted font-medium text-xs shrink-0">×</span>

                    {/* Reps Input */}
                    <div className="flex items-center bg-bg-secondary rounded-xl px-1.5 sm:px-2 py-1.5 min-h-[44px] border border-border/60 focus-within:border-accent w-[78px] sm:w-[92px] shrink-0">
                      <input
                        type="text"
                        inputMode="numeric"
                        aria-label={t('workout.setRepsAria', { n: sIdx + 1 })}
                        value={set.reps ?? ''}
                        placeholder="1"
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '' || /^\d*$/.test(val)) {
                            handleSetRepsChange(sIdx, val);
                          }
                        }}
                        onBlur={() => {
                          const parsed = parseInt(String(set.reps), 10);
                          handleSetRepsChange(sIdx, isNaN(parsed) ? 1 : Math.max(1, parsed));
                        }}
                        className="w-full min-w-0 p-0 text-center font-mono font-bold text-base text-text-primary bg-transparent outline-none tabular-nums"
                      />
                      <span className="text-2xs sm:text-2xs text-text-muted font-medium ml-0.5 shrink-0">
                        <span className="sm:hidden">r</span>
                        <span className="hidden sm:inline">{t('workout.reps').toLowerCase()}</span>
                      </span>
                    </div>

                    {/* Effort / RPE badge */}
                    <button
                      type="button"
                      onClick={() => setActiveRpePickerSetIdx(sIdx)}
                      className="min-w-[42px] px-2 py-2 min-h-[44px] text-xs sm:text-xs font-mono font-bold rounded-xl bg-bg-secondary border border-border/60 text-text-secondary hover:text-accent-text hover:border-accent/40 active:scale-95 transition-all shrink-0 text-center cursor-pointer"
                      title={t('workout.rpeBadgeTitle')}
                    >
                      {set.rpe ? `@${set.rpe}` : 'RPE'}
                    </button>
                  </div>

                  {/* Actions: Skip & Complete */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSkipSet(sIdx)}
                      className={`px-2.5 sm:px-3 py-2 min-h-[44px] rounded-lg text-xs sm:text-xs font-mono font-semibold transition-all border cursor-pointer ${
                        set.status === 'skipped'
                          ? 'bg-amber-500/20 text-amber-800 dark:text-amber-400 border-amber-500/40'
                          : 'text-text-muted hover:text-text-primary border-transparent hover:border-border/60'
                      }`}
                      title={set.status === 'skipped' ? t('workout.setSkippedTitle') : t('workout.skipThisSet')}
                      aria-label={t('workout.skipSet')}
                    >
                      {set.status === 'skipped' ? 'SKP' : t('workout.skip')}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleSetComplete(sIdx)}
                      className={`w-11 h-11 sm:w-11 sm:h-11 rounded-full flex items-center justify-center shrink-0 transition-all active:scale-95 ${
                        isActiveSetCompleted(set)
                          ? 'bg-emerald-500 text-black shadow-sm'
                          : 'border-2 border-border/80 hover:border-text-secondary text-transparent'
                      }`}
                      aria-label={isActiveSetCompleted(set) ? t('workout.completedSet') : t('workout.markSetComplete')}
                    >
                      <Check className={`w-4 h-4 sm:w-5 sm:h-5 stroke-[3] ${isActiveSetCompleted(set) ? 'opacity-100' : 'opacity-0'}`} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Add Set / Remove Set */}
            <div className="pt-4 flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={handleAddSet}
                className="text-xs font-bold text-accent-text hover:underline flex items-center gap-1.5 py-2 min-h-[44px] px-3 rounded-xl hover:bg-accent/10 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>{t('workout.addSet')}</span>
              </button>
              {currentExercise.sets.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleRemoveSet(currentExercise.sets.length - 1)}
                  className="text-xs font-medium text-text-muted hover:text-danger py-2 min-h-[44px] px-3 rounded-xl hover:bg-danger/10 transition-colors"
                >
                  {t('workout.removeSet')}
                </button>
              )}
            </div>

            {/* Exercise Completion Auto-Advance Prompt (Advanced Mode) */}
            {currentExercise.sets.length > 0 && currentExercise.sets.every(isActiveSetCompleted) && (
              <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/15 via-bg-card to-accent/15 border border-emerald-500/40 flex items-center justify-between gap-3 animate-fade-in my-3 shadow-md">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-800 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Check className="w-4 h-4 stroke-[3]" />
                  </div>
                  <div>
                    <p className="text-xs font-black text-text-primary">
                      {t('workout.exerciseComplete', { name: currentExercise.name })}
                    </p>
                    <p className="text-xs text-text-muted">
                      {t('workout.allSetsLogged', { count: currentExercise.sets.length })}
                    </p>
                  </div>
                </div>
                {activeExerciseIdx < exercises.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setActiveExerciseIdx((prev) => prev + 1)}
                    className="px-3.5 py-2 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim text-accent-on text-xs font-bold flex items-center gap-1.5 shadow-sm active:scale-95 transition-all shrink-0"
                  >
                    <span>{t('workout.nextWithName', { name: exercises[activeExerciseIdx + 1]?.name })}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                ) : null}
              </div>
            )}

            {/* Next Exercise / Finish CTA in Advanced Mode */}
            <div className="pt-4 pb-2 space-y-2">
              {activeExerciseIdx < exercises.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setActiveExerciseIdx((prev) => prev + 1)}
                  className="btn-secondary w-full py-3.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 hover:border-accent text-text-primary transition-all shadow-xs"
                >
                  <span>{t('workout.nextExerciseCaps', { name: exercises[activeExerciseIdx + 1]?.name })}</span>
                  <ChevronRight className="w-4 h-4 text-accent" />
                </button>
              ) : null}

              {activeExerciseIdx > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveExerciseIdx((prev) => prev - 1)}
                  className="w-full py-2 min-h-[44px] text-xs text-text-muted hover:text-text-primary flex items-center justify-center gap-1 transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>{t('workout.previousWithName', { name: exercises[activeExerciseIdx - 1]?.name })}</span>
                </button>
              )}
            </div>
          </section>
        )}
      </main>

      {/* P1-3: beginner bottom action bar — Skip / Complete Set are
          always visible above the safe area instead of living at the
          bottom of the scroll flow. Hidden while the post-exercise
          effort prompt is up (it carries its own Next/Finish CTA). */}
      {workoutMode === 'beginner' && !showEffortPrompt && currentExercise && (
        <div
          className="shrink-0 border-t border-border/80 bg-bg-card px-4 pt-2.5"
          style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="max-w-[480px] mx-auto flex items-center gap-3">
            <button
              type="button"
              onClick={() => handleSkipSet(activeSetIdx)}
              className={`w-[35%] py-3.5 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-all border cursor-pointer active:scale-95 ${
                currentExercise.sets[activeSetIdx]?.status === 'skipped'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-800 dark:text-amber-400 hover:bg-amber-500/25'
                  : 'bg-bg-secondary hover:bg-bg-tertiary border-border/80 text-text-secondary hover:text-text-primary'
              }`}
            >
              <span>{currentExercise.sets[activeSetIdx]?.status === 'skipped' ? t('workout.unskip') : t('workout.skip')}</span>
            </button>

            <button
              type="button"
              disabled={isCompletingSet}
              onClick={() => handleCompleteActiveSet(activeSetIdx)}
              className={`w-[65%] py-3.5 rounded-xl text-sm sm:text-base font-bold tracking-wide flex items-center justify-center gap-2 shadow-lg transition-all active:scale-[0.98] cursor-pointer ${
                isActiveSetCompleted(currentExercise.sets[activeSetIdx])
                  ? 'bg-emerald-500 hover:bg-emerald-600 text-black shadow-emerald-500/25'
                  : 'bg-accent hover:bg-accent-dim hover:text-accent-on-dim text-accent-on shadow-accent/25'
              }`}
            >
              <Check className="w-5 h-5 stroke-[3]" />
              <span>{isActiveSetCompleted(currentExercise.sets[activeSetIdx]) ? t('workout.setDone', { n: activeSetIdx + 1 }) : t('workout.completeSet')}</span>
            </button>
          </div>
        </div>
      )}

      <RestTimerPill
        timer={restTimer}
        defaultRestDuration={defaultRestDuration}
        isRestPopoverOpen={isRestPopoverOpen}
        setIsRestPopoverOpen={setIsRestPopoverOpen}
        hasCompletedSetSummary={Boolean(completedSetSummary)}
        bottomClass={
          workoutMode === 'beginner' && !showEffortPrompt
            ? 'bottom-[calc(env(safe-area-inset-bottom,0px)+96px)]'
            : 'bottom-5'
        }
      />

      {/* ── Quick Exercise Jump Drawer ─────────────────────────────────── */}
      {isExerciseJumpOpen && (
        <div ref={exerciseJumpRef} {...exerciseJumpDialogProps} className="modal-overlay" onClick={() => setIsExerciseJumpOpen(false)}>
          <div
            className="modal-content max-w-sm rounded-t-3xl sm:rounded-3xl p-5 space-y-4 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <div>
                <span className="text-2xs font-mono font-bold uppercase tracking-wider text-accent-text">
                  {t('workout.quickNavigation')}
                </span>
                <h3 className="text-base font-black text-text-primary font-sans mt-0.5">
                  {t('workout.jumpToExercise')}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsExerciseJumpOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors"
                aria-label={t('workout.closeJump')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-[60vh] overflow-y-auto no-scrollbar">
              {exercises.map((ex, idx) => {
                const isCurrent = idx === activeExerciseIdx;
                const completedCount = ex.sets.filter(isActiveSetCompleted).length;
                const totalCount = ex.sets.length;
                const isDone = totalCount > 0 && completedCount === totalCount;
                const packedSwap = gymPacked ? packedSwaps[idx] : null;
                const showPacked =
                  !!packedSwap && !isDone && !packedDismissed.has(ex.name);

                return (
                  <div key={idx} className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveExerciseIdx(idx);
                      setIsExerciseJumpOpen(false);
                    }}
                    className={`w-full p-3 rounded-2xl border text-left flex items-center justify-between transition-all active:scale-[0.98] ${
                      isCurrent
                        ? 'bg-accent/15 border-accent text-text-primary shadow-xs'
                        : isDone
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-text-secondary hover:border-emerald-500/60'
                        : 'bg-bg-secondary/60 border-border/70 text-text-primary hover:border-accent/40'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-7 h-7 rounded-xl flex items-center justify-center font-mono font-black text-xs shrink-0 ${
                          isCurrent
                            ? 'bg-accent text-accent-on'
                            : isDone
                            ? 'bg-emerald-500 text-black'
                            : 'bg-bg-secondary text-text-muted border border-border'
                        }`}
                      >
                        {isDone ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="font-bold text-xs font-sans break-words">
                          {ex.name}
                        </div>
                        <div className="text-2xs font-mono text-text-muted">
                          {t('workout.setsCompleted', { done: completedCount, total: totalCount })}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {isCurrent && (
                        <span className="text-2xs font-mono font-bold px-2 py-0.5 rounded-full bg-accent text-accent-on">
                          {t('workout.active')}
                        </span>
                      )}
                      <ChevronRight className="w-4 h-4 text-text-muted" />
                    </div>
                  </button>
                  {showPacked && packedSwap && (
                    <PackedSwapBanner
                      compact
                      text={t('packed.tryInstead', { name: packedSwap.name })}
                      swapLabel={t('packed.swap')}
                      keepLabel={t('packed.keep')}
                      onSwap={() => applyPackedSwapAt(idx)}
                      onKeep={() => dismissPackedFor(ex.name)}
                    />
                  )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Warm-up Generator Modal ─────────────────────────────────────── */}
      {isWarmupModalOpen && (
        <div ref={warmupModalRef} {...warmupDialogProps} className="modal-overlay" onClick={() => setIsWarmupModalOpen(false)}>
          <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Flame className="w-5 h-5 text-accent" />
                <h3 className="font-bold text-text-primary">{t('workout.warmupGenerator')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsWarmupModalOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary"
                aria-label={t('workout.closeWarmup')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3.5">
              <p className="text-xs text-text-secondary leading-relaxed">
                {t('workout.warmupDesc')}
              </p>

              {generatedWarmupPreview.workingWeight === null ? (
                <p className="text-xs font-semibold text-text-secondary p-3 rounded-xl bg-bg-secondary border border-border/80">
                  {t('workout.addWorkingWeightFirst')}
                </p>
              ) : (
              <div className="p-3 rounded-xl bg-bg-secondary border border-border/80 space-y-2 font-mono text-xs">
                <div className="flex items-center justify-between text-accent font-bold">
                  <span>{t('workout.plannedWarmup')}</span>
                  <span className="text-text-muted font-normal text-xs">
                    {t('workout.targetLabel', { weight: generatedWarmupPreview.workingWeight, unit: userUnit })}
                  </span>
                </div>
                <div className="space-y-1.5 divide-y divide-border/40">
                  {generatedWarmupPreview.warmups.map((w, idx) => (
                    <div key={idx} className="pt-1.5 first:pt-0 flex items-center justify-between text-text-secondary">
                      <div className="flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-800 dark:text-amber-400 font-bold text-2xs border border-amber-500/20">
                          W{idx + 1}
                        </span>
                        <span className="font-semibold text-text-primary">
                          {w.weight} {w.unit} × {t('prs.repsWord', { reps: w.reps })}
                        </span>
                      </div>
                      <span className="text-2xs text-text-muted text-right break-words">{w.label}</span>
                    </div>
                  ))}
                </div>
              </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsWarmupModalOpen(false)}
                  className="btn-secondary flex-1 py-2 text-xs"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleGenerateWarmupSets}
                  disabled={generatedWarmupPreview.workingWeight === null}
                  className="btn-primary flex-1 py-2 text-xs font-bold disabled:cursor-not-allowed"
                >
                  {t('workout.insertSets')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Form Cues Sheet (shared component — plan detail opens the
          same sheet; see components/FormCuesSheet) ─────────────────── */}
      {showFormCues && hasFormSurface && currentExercise?.name && (
        <FormCuesSheet
          exerciseName={currentExercise.name}
          onClose={() => setShowFormCues(false)}
        />
      )}

      {/* P0-1: one-time "Log without weight?" confirm */}
      <ConfirmationModal
        isOpen={weightPrompt !== null}
        onClose={handleWeightPromptCancel}
        onConfirm={handleWeightPromptAnyway}
        title={t('workout.logWithoutWeightTitle')}
        message={t('workout.logWithoutWeightMsg')}
        confirmText={t('workout.logAnyway')}
        cancelText={t('workout.addWeight')}
        variant="warning"
        icon="alert"
      />

      {/* ── ASCEND Form Coach Modal (video-upload analysis, exercise
          preset from the current workout exercise) ─────────────────── */}
      {showFormCoach && (
        <FormCoachModal
          isOpen={showFormCoach}
          onClose={() => setShowFormCoach(false)}
          presetExerciseId={formCoachPreset ?? undefined}
          workoutId={planId}
          setIndex={activeSetIdx}
          workoutName={workoutName}
        />
      )}

      {/* ── Why This Target Weight Sheet ─────────────────────────────────── */}
      {showWhyTarget && prescription?.whyThisWeight && (
        <div ref={whyTargetRef} {...whyTargetDialogProps} className="modal-overlay" onClick={() => setShowWhyTarget(false)}>
          <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bot className="w-5 h-5 text-accent" />
                <div>
                  <h3 className="font-bold text-text-primary">{t('workout.whyThisTarget')}</h3>
                  <p className="text-xs text-text-muted">{currentExercise?.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowWhyTarget(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary"
                aria-label={t('workout.closeWhy')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="p-3 rounded-xl bg-accent/10 border border-accent/25">
                <p className="text-xs font-bold text-accent-text font-mono">{targetDisplay.text}</p>
              </div>
              <p className="text-xs text-text-secondary leading-relaxed whitespace-pre-line">
                {prescription.whyThisWeight}
              </p>
              {prescription.lastPerformance && (
                <div className="p-2.5 rounded-xl bg-bg-secondary border border-border/60 text-xs text-text-muted">
                  {t('workout.lastTimeColon')} <span className="font-bold text-text-primary font-mono">
                    {t('workout.lastPerformance', {
                      weight: prescription.lastPerformance.weight,
                      unit: userUnit,
                      reps: prescription.lastPerformance.reps,
                    })}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Live Plate Calculator Modal ──────────────────────────────────── */}
      {isPlateModalOpen && (
        <div ref={plateModalRef} {...plateDialogProps} className="modal-overlay" onClick={() => setIsPlateModalOpen(false)}>
          <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Dumbbell className="w-5 h-5 text-accent" />
                <h3 className="font-bold text-text-primary">{t('workout.plateCalculator')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsPlateModalOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary"
                aria-label={t('workout.closePlate')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              <div className="text-center p-3 rounded-xl bg-bg-secondary border border-border space-y-2">
                <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.targetBarbellWeight')}</span>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPlateTargetWeight((w) => Math.max(20, Math.round((w - 2.5) * 10) / 10))}
                    className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-lg bg-bg-card hover:bg-accent/20 active:scale-90 text-text-secondary hover:text-accent-text font-mono font-bold text-xs flex items-center justify-center transition-all border border-border/40 cursor-pointer"
                    aria-label={t('workout.decreaseBarbell', { unit: userUnit })}
                    title={`-2.5 ${userUnit}`}
                  >
                    -2.5
                  </button>
                  <div className="flex items-center justify-center">
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={t('workout.targetBarbellAria')}
                      value={plateTargetWeight || ''}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '' || /^\d*\.?\d*$/.test(val)) {
                          setPlateTargetWeight(val === '' ? 0 : parseFloat(val));
                        }
                      }}
                      onBlur={() => {
                        setPlateTargetWeight((w) => Math.max(20, Math.round((w || 20) * 10) / 10));
                      }}
                      className="w-24 text-center text-2xl font-black font-mono text-accent bg-bg-card border border-border focus:border-accent rounded-lg py-1 outline-none"
                    />
                    <span className="text-xs font-mono text-text-muted ml-1.5">{userUnit}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPlateTargetWeight((w) => Math.round((w + 2.5) * 10) / 10)}
                    className="w-11 h-11 min-h-[44px] min-w-[44px] rounded-lg bg-bg-card hover:bg-accent/20 active:scale-90 text-text-secondary hover:text-accent-text font-mono font-bold text-xs flex items-center justify-center transition-all border border-border/40 cursor-pointer"
                    aria-label={t('workout.increaseBarbell', { unit: userUnit })}
                    title={`+2.5 ${userUnit}`}
                  >
                    +2.5
                  </button>
                </div>
                <span className="text-xs font-mono text-text-secondary block">
                  {plateResult.barWeight} {userUnit} {t('workout.barWord')} +{' '}
                  <strong className="text-text-primary">{t('workout.perSide', { weight: plateResult.weightPerSide, unit: userUnit })}</strong>
                </span>
                {plateResult.remainder > 0 && (
                  <span className="text-xs font-mono text-amber-800 dark:text-amber-400 block">
                    {t('plates.remainder', { amount: plateResult.remainder, unit: userUnit })}
                  </span>
                )}
                {plateResult.remainder < 0 && (
                  <span className="text-xs font-mono text-amber-800 dark:text-amber-400 block">
                    {t('plates.belowBar', { weight: plateResult.barWeight, unit: userUnit })}
                  </span>
                )}
              </div>

              {/* Barbell Type Selection */}
              <div className="space-y-1.5">
                <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.barbellType')}</span>
                <div className="flex flex-wrap gap-1.5">
                  {BARBELL_PRESETS.map((preset) => {
                    const presetWeight = userUnit === 'kg' ? preset.weightKg : preset.weightLbs;
                    const isSelected = plateBarWeight === presetWeight;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setPlateBarWeight(presetWeight)}
                        className={`px-2 py-1 rounded-lg text-xs font-mono transition-colors min-h-[44px] cursor-pointer ${
                          isSelected
                            ? 'bg-accent text-accent-on font-bold shadow-xs'
                            : 'bg-bg-secondary hover:bg-bg-card text-text-secondary border border-border/70'
                        }`}
                        title={preset.description}
                      >
                        {preset.shortName} ({presetWeight} {userUnit})
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Plate List Breakdown */}
              <div className="space-y-1.5">
                <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.platesPerSide')}</span>
                {plateResult.plates.length === 0 ? (
                  <p className="text-xs text-text-muted text-center py-2">{t('workout.emptyBarbell', { weight: plateResult.barWeight, unit: userUnit })}</p>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {plateResult.plates.map((p, idx) => (
                      <div
                        key={idx}
                        className="p-2 rounded-xl flex items-center gap-2 border border-border"
                        style={{ backgroundColor: `${p.color}20` }}
                      >
                        <div
                          className="w-4 h-8 rounded-sm shrink-0 border border-white/20"
                          style={{ backgroundColor: p.color }}
                        />
                        <div>
                          <span className="text-xs font-black font-mono text-text-primary block">
                            {p.count}× {p.weight} {userUnit}
                          </span>
                          <span className="text-2xs text-text-muted font-mono">{t('workout.totalSuffix', { total: p.count * p.weight, unit: userUnit })}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setIsPlateModalOpen(false)}
                className="btn-primary w-full py-2.5 text-xs font-bold"
              >
                {t('common.done')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Swap Exercise Modal (guided substitutes, pain reporting) ──────── */}
      {isSwapModalOpen && currentExercise && (
        <div ref={swapModalRef} {...swapDialogProps} aria-label={t('workout.swapExercise')} className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-xs animate-fade-in">
          <div
            className="w-full max-w-sm bg-bg-card border border-border/80 rounded-t-3xl sm:rounded-2xl p-5 shadow-2xl space-y-4 animate-slide-up max-h-[85vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-bold text-text-primary text-sm">{t('workout.swapTitle', { name: currentExercise.name })}</h3>
                <p className="text-xs text-text-muted mt-0.5">{t('workout.swapSubtitle')}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsSwapModalOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary"
                aria-label={t('workout.closeSwap')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <p className="text-2xs font-bold uppercase tracking-wide text-text-muted">{t('workout.whySwapping')}</p>
              <div className="flex flex-wrap gap-1.5">
                {([
                  { id: 'equipment', labelKey: 'workout.swapReasonEquipment' },
                  { id: 'hurts', labelKey: 'workout.swapReasonHurts' },
                  { id: 'too_hard', labelKey: 'workout.swapReasonHard' },
                  { id: 'prefer_other', labelKey: 'workout.swapReasonPrefer' },
                ] as const).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setSwapReason(r.id)}
                    className={`px-2.5 py-1.5 rounded-full text-2xs font-bold min-h-[44px] cursor-pointer transition-all ${swapReason === r.id ? 'bg-accent text-accent-on' : 'bg-bg-secondary text-text-secondary hover:text-text-primary'}`}
                  >
                    {t(r.labelKey)}
                  </button>
                ))}
              </div>
              {swapReason === 'hurts' && (
                <p className="text-xs text-amber-800 dark:text-amber-400 leading-relaxed pt-1">
                  {t('workout.swapHurtsNote', { name: currentExercise.name })}
                </p>
              )}
            </div>

            <div className="space-y-2">
              {(() => {
                const subs = getFilteredSubstitutes(currentExercise.name, {
                  equipment: trainingProfile?.equipment || 'full_gym',
                  exclusions: trainingProfile?.dislikedExercises || [],
                  // "Hurts" swaps must leave the painful movement family
                  // entirely — the raw table offered hinge-for-hinge swaps.
                  avoidSameFamilyAs: swapReason === 'hurts' ? currentExercise.name : undefined,
                  // ...and must not load the same joints either (SIM-P2-08):
                  // 'other'-family isolation work shares no family, but a
                  // lateral raise for shoulder pain must not offer another
                  // raise.
                  avoidJointsOf: swapReason === 'hurts' ? currentExercise.name : undefined,
                });
                if (subs.length > 0) {
                  return subs.map((sub) => (
                    <button
                      key={sub.name}
                      type="button"
                      onClick={() => handleApplySwap(sub.name)}
                      className="w-full text-left p-3 rounded-xl bg-bg-secondary border border-border/70 hover:border-accent/60 transition-all cursor-pointer"
                    >
                      <span className="block text-sm font-bold text-text-primary">{sub.name}</span>
                      <span className="block text-xs text-text-muted mt-0.5">{sub.reason}</span>
                    </button>
                  ));
                }
                if (swapReason !== 'hurts') return null;
                // F4-4: the strict pain filter can empty the list (Squat:
                // every table substitute is a knee-loaded squat). Fall
                // back to the closest alternatives — same muscle,
                // different movement family — with any shared joint
                // labelled, or say plainly that removal is the option.
                const fallbacks = getPainSwapFallbacks(currentExercise.name, {
                  equipment: trainingProfile?.equipment || 'full_gym',
                  exclusions: trainingProfile?.dislikedExercises || [],
                });
                if (fallbacks.length === 0) {
                  return (
                    <div className="space-y-2">
                      <p className="text-xs text-text-secondary leading-relaxed">
                        {t('workout.swapNoneNote', { name: currentExercise.name })}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setIsSwapModalOpen(false);
                          handleRemoveExercise(activeExerciseIdx);
                        }}
                        className="w-full p-3 rounded-xl bg-danger/15 border border-danger/40 text-danger text-sm font-bold hover:bg-danger/25 transition-all cursor-pointer"
                      >
                        {t('workout.removeExercise')}
                      </button>
                    </div>
                  );
                }
                return (
                  <div className="space-y-2">
                    <p className="text-xs font-bold text-text-primary">{t('workout.swapFallbackTitle')}</p>
                    <p className="text-xs text-text-muted leading-relaxed">{t('workout.swapFallbackNote')}</p>
                    {fallbacks.map((f) => (
                      <button
                        key={f.name}
                        type="button"
                        onClick={() => handleApplySwap(f.name)}
                        className="w-full text-left p-3 rounded-xl bg-bg-secondary border border-border/70 hover:border-accent/60 transition-all cursor-pointer"
                      >
                        <span className="block text-sm font-bold text-text-primary">{f.name}</span>
                        <span className="block text-xs text-text-muted mt-0.5">{f.reason}</span>
                        {f.sharedJoints.length > 0 && (
                          <span className="flex items-center gap-1 text-xs font-semibold text-amber-800 dark:text-amber-400 mt-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            {t('workout.swapFallbackCaution', {
                              joints: f.sharedJoints.map((j) => j.replace(/_/g, ' ')).join(', '),
                            })}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })()}
              <p className="text-xs text-text-muted text-center pt-1">
                {t('workout.swapNeedOther')}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* ── Add Exercise Modal (With muscle categories & search) ──────────── */}
      <ExerciseSelectorModal
        isOpen={isAddExerciseModalOpen}
        onClose={() => setIsAddExerciseModalOpen(false)}
        onSelectExercise={handleAddExerciseSelected}
      />

      {/* ── Change Exercise Modal (Full Library Browser) ──────────────────── */}
      <ExerciseSelectorModal
        isOpen={isChangeExerciseModalOpen}
        onClose={() => setIsChangeExerciseModalOpen(false)}
        title={t('workout.changeExerciseTitle')}
        defaultMuscle={getExerciseMuscle(currentExercise?.name || '')}
        onSelectExercise={(selected) => {
          handleSelectNewExerciseName(selected.name, selected.isBodyweight);
          setIsChangeExerciseModalOpen(false);
        }}
      />

      {/* ── Discard Confirmation Modal ───────────────────────────────────── */}
      {/* FUNC-48: removing a completed set needs confirmation */}
      <ConfirmationModal
        isOpen={setToRemove !== null}
        onClose={() => setSetToRemove(null)}
        onConfirm={() => { if (setToRemove !== null) confirmRemoveSet(setToRemove); }}
        title={t('workout.removeSetTitle')}
        message={t('workout.removeSetMsg')}
        confirmText={t('workout.remove')}
        cancelText={t('workout.keep')}
        variant="danger"
      />

      {/* ── Remove Exercise Confirmation (only when completed sets exist) ── */}
      <ConfirmationModal
        isOpen={exerciseToRemove !== null}
        onClose={() => setExerciseToRemove(null)}
        onConfirm={() => { if (exerciseToRemove !== null) confirmRemoveExercise(exerciseToRemove); }}
        title={t('workout.removeExerciseTitle')}
        message={
          exerciseToRemove !== null
            ? t(
                exercises[exerciseToRemove]?.sets.filter(isActiveSetCompleted).length === 1
                  ? 'workout.removeExerciseMsgOne'
                  : 'workout.removeExerciseMsgMany',
                {
                  name: exercises[exerciseToRemove]?.name || 'Exercise',
                  count: exercises[exerciseToRemove]?.sets.filter(isActiveSetCompleted).length || 0,
                }
              )
            : ''
        }
        confirmText={t('workout.remove')}
        cancelText={t('workout.keep')}
        variant="danger"
      />

      {isDiscardConfirmOpen && (
        <div ref={discardConfirmRef} {...discardDialogProps} className="modal-overlay" onClick={() => setIsDiscardConfirmOpen(false)}>
          <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 space-y-3 text-center">
              <div className="w-12 h-12 rounded-2xl bg-danger/15 text-danger flex items-center justify-center mx-auto">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-text-primary">{t('workout.discardTitle')}</h3>
              <p className="text-xs text-text-secondary leading-relaxed">
                {t('workout.discardMsg')}
              </p>
              {/* 360px: the middle button's Hindi label ('रोकें और
                  ड्राफ़्ट सेव करें', 26 chars) cannot fit a ~100px
                  third of this row — stack the three actions. */}
              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsDiscardConfirmOpen(false)}
                  className="btn-secondary flex-1 py-2 text-xs font-semibold"
                >
                  {t('workout.keepTraining')}
                </button>
                {/* SIM-P3-08: back-exit used to be binary — keep or lose
                    the session. A pause-and-save option keeps typed sets
                    via the existing draft instead of forcing a discard. */}
                <button
                  type="button"
                  onClick={() => { setIsDiscardConfirmOpen(false); handlePauseWorkout(); }}
                  className="btn-secondary flex-1 py-2 text-xs font-semibold"
                >
                  {t('workout.pauseSaveDraft')}
                </button>
                <button
                  type="button"
                  onClick={onCancel}
                  className="btn-danger flex-1 py-2 text-xs font-bold"
                >
                  {t('workout.discardShort')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Finish Workout Summary Modal ─────────────────────────────────── */}
      {isFinishModalOpen && (() => {
        const doneRatio = sessionStats.totalSetsCount > 0
          ? sessionStats.completedSetsCount / sessionStats.totalSetsCount
          : 1;
        const isPartial = doneRatio < 0.8;
        return (
        <div ref={finishModalRef} {...finishDialogProps} className="modal-overlay" onClick={() => setIsFinishModalOpen(false)}>
          <div className="modal-content max-w-sm" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-accent" />
                {/* Honest title: a 2-of-17 bail is "SESSION SAVED", not a trophy ceremony. */}
                <h3 className="display-title font-display uppercase tracking-tight text-xl text-text-primary">{isPartial ? t('workout.sessionSaved') : t('workout.workoutComplete')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsFinishModalOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary"
                aria-label={t('workout.closeSummary')}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-4">
              {/* P3-I4: same collapsing grid as the effort prompt */}
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,6rem),1fr))] gap-2 [&>*]:min-w-0">
                <div className="p-3 rounded-xl bg-bg-secondary text-center border border-border">
                  <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.volume')}</span>
                  {/* P1-10: volume is a neutral stat — neutral token,
                      not the accent (which read as emphasis/alert). */}
                  <span className="text-lg font-black font-mono text-text-primary block mt-0.5">
                    {userUnit === 'lbs' ? Math.round(kgToLbs(sessionStats.totalVolumeKg)) : sessionStats.totalVolumeKg} {userUnit}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-bg-secondary text-center border border-border">
                  <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.sets')}</span>
                  <span className="text-lg font-black font-mono text-emerald-800 dark:text-emerald-400 block mt-0.5">
                    {sessionStats.completedSetsCount}/{sessionStats.totalSetsCount}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-bg-secondary text-center border border-border">
                  <span className="text-2xs uppercase font-mono text-text-muted block">{t('workout.time')}</span>
                  <span className="text-lg font-black font-mono text-text-primary block mt-0.5">
                    {sessionStats.durationFormatted}
                  </span>
                </div>
              </div>

              {/* Post-Workout Adaptation Ledger — P0-1/P1-10: each
                  block renders only with real data behind it; with no
                  valid weighted set the whole ledger collapses to the
                  honest "Not enough data yet" line. */}
              <div className="space-y-2 pt-1 text-left">
                <span className="text-2xs font-mono font-bold uppercase tracking-wider text-text-muted block">
                  {t('workout.adaptationSummary')}
                </span>

                {!postWorkoutLedger.hasData ? (
                  <p className="text-xs text-text-muted leading-snug">
                    {t('workout.notEnoughData')}
                  </p>
                ) : (
                  <>
                {/* 1. What improved */}
                {postWorkoutLedger.improved.length > 0 && (
                <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-400">
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                    <span>{t('workout.whatImproved')}</span>
                  </div>
                  <ul className="text-xs text-text-secondary space-y-0.5 list-disc list-inside">
                    {postWorkoutLedger.improved.map((item, idx) => (
                      <li key={idx} className="leading-snug">{item}</li>
                    ))}
                  </ul>
                </div>
                )}

                {/* 2. What stays the same */}
                {postWorkoutLedger.steady.length > 0 && (
                <div className="p-2.5 rounded-xl bg-bg-secondary border border-border/80 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                    <Layers className="w-3.5 h-3.5 text-text-muted" />
                    <span>{t('workout.whatStays')}</span>
                  </div>
                  <ul className="text-xs text-text-muted space-y-0.5 list-disc list-inside">
                    {postWorkoutLedger.steady.map((item, idx) => (
                      <li key={idx} className="leading-snug">{item}</li>
                    ))}
                  </ul>
                </div>
                )}

                {/* 3. What changes next time */}
                {postWorkoutLedger.nextRules.length > 0 && (
                <div className="p-2.5 rounded-xl bg-accent/10 border border-accent/30 space-y-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-accent-text">
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>{t('workout.whatChanges')}</span>
                  </div>
                  <ul className="text-xs text-text-secondary space-y-0.5 list-disc list-inside">
                    {postWorkoutLedger.nextRules.map((item, idx) => (
                      <li key={idx} className="leading-snug">
                        {item.summary}
                        {item.rationale && (
                          <CollapsibleDetails label={t('workout.why')}>
                            <p>{item.rationale}</p>
                          </CollapsibleDetails>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
                )}
                  </>
                )}
              </div>

              {/* 360px: 'Save & finish' in Hindi is 24 chars — let the
                  pair wrap to full-width rows instead of squeezing. */}
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsFinishModalOpen(false)}
                  className="btn-secondary flex-1 min-w-[9rem] py-2.5 text-xs"
                >
                  {t('workout.resume')}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmFinish}
                  disabled={isFinishing}
                  className="btn-primary flex-1 min-w-[9rem] py-2.5 text-xs font-bold shadow-md shadow-accent/25"
                >
                  {isFinishing ? t('workout.saving') : t('workout.saveFinish')}
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* 1-Tap RPE / Effort Picker Modal */}
      {activeRpePickerSetIdx !== null && (
        <div ref={rpePickerRef} {...rpeDialogProps} className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-xs animate-fade-in">
          <div
            className="w-full max-w-sm bg-bg-card border border-border/80 rounded-t-3xl sm:rounded-2xl p-5 shadow-2xl space-y-4 animate-slide-up"
          >
            <div className="flex items-center justify-between pb-2 border-b border-border/60">
              <div>
                <h3 className="font-bold text-text-primary text-sm font-sans">
                  {t('workout.howHardSet')}
                </h3>
                <p className="text-xs text-text-muted">
                  {t('workout.rpeExplainer', { n: activeRpePickerSetIdx + 1 })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveRpePickerSetIdx(null)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-bg-secondary text-text-muted hover:text-text-primary transition-colors"
                aria-label={t('workout.closeEffort')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 max-h-[60vh] overflow-y-auto pr-1">
              {[
                { rpe: 6, labelKey: 'workout.rpe6Label', rirKey: 'workout.rpe6Rir', descKey: 'workout.rpe6Desc' },
                { rpe: 7, labelKey: 'workout.rpe7Label', rirKey: 'workout.rpe7Rir', descKey: 'workout.rpe7Desc' },
                { rpe: 7.5, labelKey: 'workout.rpe75Label', rirKey: 'workout.rpe75Rir', descKey: 'workout.rpe75Desc' },
                { rpe: 8, labelKey: 'workout.rpe8Label', rirKey: 'workout.rpe8Rir', descKey: 'workout.rpe8Desc' },
                { rpe: 8.5, labelKey: 'workout.rpe85Label', rirKey: 'workout.rpe85Rir', descKey: 'workout.rpe85Desc' },
                { rpe: 9, labelKey: 'workout.rpe9Label', rirKey: 'workout.rpe9Rir', descKey: 'workout.rpe9Desc' },
                { rpe: 9.5, labelKey: 'workout.rpe95Label', rirKey: 'workout.rpe95Rir', descKey: 'workout.rpe95Desc' },
                { rpe: 10, labelKey: 'workout.rpe10Label', rirKey: 'workout.rpe10Rir', descKey: 'workout.rpe10Desc' },
              ].map((item) => {
                const currentVal = currentExercise?.sets[activeRpePickerSetIdx]?.rpe ?? -1;
                const isSelected = currentVal === item.rpe;
                return (
                  <button
                    key={item.rpe}
                    type="button"
                    onClick={() => {
                      handleRPESelect(activeRpePickerSetIdx, item.rpe);
                      setActiveRpePickerSetIdx(null);
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all active:scale-95 ${
                      isSelected
                        ? 'bg-accent/15 border-accent text-accent shadow-xs'
                        : 'bg-bg-secondary/70 border-border/70 hover:border-border text-text-primary'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-mono font-black text-sm">@{item.rpe}</span>
                      <span className={`text-2xs font-mono font-bold px-1.5 py-0.5 rounded ${
                        isSelected ? 'bg-accent/20 text-accent-text' : 'bg-bg-tertiary text-text-muted'
                      }`}>
                        {t(item.rirKey as StringKey)}
                      </span>
                    </div>
                    <div className="text-xs font-bold leading-tight">{t(item.labelKey as StringKey)}</div>
                    <div className="text-xs text-text-muted leading-tight mt-0.5">{t(item.descKey as StringKey)}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Voice Workout Logger Modal */}
      <VoiceWorkoutLoggerModal
        isOpen={isVoiceModalOpen}
        onClose={() => setIsVoiceModalOpen(false)}
        currentExerciseName={currentExercise?.name}
        defaultUnit={userUnit}
        onApplySet={handleApplyVoiceSet}
      />

      {/* Real-World Constraint Adapter Modal */}
      <ConstraintAdapterModal
        isOpen={isAdaptModalOpen}
        onClose={() => setIsAdaptModalOpen(false)}
        exercises={exercises}
        userUnit={userUnit}
        onApplyAdaptedWorkout={(adaptedExercises) => {
          setExercises(adaptedExercises);
        }}
      />

      {/* ── Screen 13: Set Complete! Transition View (Reference: Flow Board Screen 13) ── */}
      {completedSetSummary && (
        <div className="fixed inset-0 z-50 bg-[#171916] text-[#F3F0E7] flex flex-col justify-between p-6 animate-fade-in">
          {/* Top Bar with subtle workout info */}
          <div className="flex items-center justify-between pt-2">
            <span className="text-xs font-mono font-bold tracking-wider uppercase text-[#A5A096]">
              {workoutName}
            </span>
            <button
              type="button"
              onClick={dismissSetComplete}
              className="w-11 h-11 min-w-[44px] min-h-[44px] rounded-full bg-[#212420] border border-[#2C302B] flex items-center justify-center text-[#A5A096] hover:text-[#F3F0E7] transition-colors cursor-pointer"
              aria-label={t('workout.dismissSetComplete')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Center Celebratory State */}
          <div className="flex-1 flex flex-col items-center justify-center text-center my-auto py-6 space-y-4">
            {/* Sage Checkmark Circle */}
            <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-[#858076]/20 border-2 border-[#858076] text-[#A5A096] flex items-center justify-center shadow-lg shadow-[#858076]/10 animate-scale-in">
              <Check className="w-10 h-10 sm:w-12 sm:h-12 stroke-[3]" />
            </div>

            <div className="space-y-1">
              <h2 className="text-2xl sm:text-3xl font-black text-[#F3F0E7] tracking-tight font-sans">
                {t('workout.setComplete')}
              </h2>
              <p className="text-sm font-semibold text-[#A5A096]">
                {t('workout.setCompleteLine', {
                  exercise: completedSetSummary.exerciseName,
                  current: completedSetSummary.setIndex + 1,
                  total: completedSetSummary.totalSets,
                })}
              </p>
            </div>

            {/* Performance Summary Pill */}
            <div className="px-4 py-2 rounded-xl bg-[#212420] border border-[#2C302B] inline-flex items-center gap-2 shadow-xs">
              <span className="text-base sm:text-lg font-bold font-mono text-[#F3F0E7]">
                {completedSetSummary.weight > 0 ? `${completedSetSummary.weight} ${completedSetSummary.unit} × ` : ''}
                {t('prs.repsWord', { reps: completedSetSummary.reps })}
              </span>
              {completedSetSummary.isPR && (
                <span className="px-2 py-0.5 rounded-full bg-accent text-accent-on text-xs font-black uppercase tracking-wider">
                  {t('workout.newPr')}
                </span>
              )}
              {/* Open-items J2.2: echo the RPE chosen for this set. */}
              {completedSetSummary.rpe != null && completedSetSummary.rpe > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-white/10 text-[#F3F0E7] text-xs font-bold font-mono">
                  RPE {completedSetSummary.rpe}
                </span>
              )}
            </div>

            <RestTimerCountdown timer={restTimer} defaultRestDuration={defaultRestDuration} />
          </div>

          {/* Bottom Actions: Next Set & End Workout */}
          <div className="w-full max-w-xs mx-auto space-y-2.5 pb-2">
            <button
              type="button"
              onClick={handleProceedNextSet}
              className="btn-primary w-full py-4 text-base font-bold flex items-center justify-center gap-2 shadow-lg shadow-accent/25 cursor-pointer active:scale-[0.98]"
            >
              <span>{t('workout.nextSet')}</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setCompletedSetSummary(null);
                setIsFinishModalOpen(true);
              }}
              className="w-full py-2 text-xs font-semibold text-[#A5A096] hover:text-[#F3F0E7] transition-colors min-h-[44px] cursor-pointer text-center block"
            >
              {t('workout.endWorkout')}
            </button>
          </div>
        </div>
      )}

      {/* Datalist for autocomplete */}
      <datalist id="active-exercises-list">
        {availableExercises.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </div>
  );
}
