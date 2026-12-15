'use client';

import React, { Fragment, useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { useAppNavigation } from '@/lib/navigation';
import {
  Bell,
  ChevronRight,
  Play,
  X,
  Calendar,
  Dumbbell,
  Sparkles,
  Camera,
  Barcode,
  Scale,
  Trophy,
  Flame,
  Droplets,
  Snowflake,
  MessageCircleHeart,
  TrendingUp,
  Leaf,
  Video,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import SheetSkeleton from '@/components/SheetSkeleton';
import { useStore, homeStartDraftAction } from '@/lib/store';
import { warnIfSaveNotPersisted } from '@/lib/save-health-toast';
import { useShallow } from 'zustand/react/shallow';
import ConfirmationModal from '@/components/ConfirmationModal';
import { useToday } from '@/lib/use-today';
import { useTranslation } from '@/lib/i18n';

import { getLevel, getLevelName, getLevelNameKey, progressToNext, summarizeXpInRange, XP_CHALLENGE_COMPLETE } from '@/lib/xp-system';
import { getExerciseHindiName } from '@/lib/exercise-library';
import { renderLocalizedSentence, formatCheckInList } from '@/lib/coach-i18n';
import type { StringKey } from '@/lib/i18n/en';
import { buildActiveDays, calculateStreak } from '@/lib/streak-freeze';
import { calculateReadiness, recentCheckinsBefore } from '@/lib/coach-engine';
import { buildPercentSuggestions } from '@/lib/percent-1rm';
import { useCoachDigest } from '@/lib/use-coach-digest';
import {
  monthlyChallenges,
  evaluateChallenge,
  evaluateChallengeReward,
  shouldShowChallengeCard,
  challengeInstanceKey,
  challengeXpEventId,
  getChallengeMonth,
} from '@/lib/challenges';
import ReadinessSheet from '@/components/ReadinessSheet';
import AthleteModelCard from '@/components/AthleteModelCard';
import CoachWeeklyReviewCard from '@/components/CoachWeeklyReviewCard';
import CoachNotesSection from '@/components/CoachNotesSection';
import LevelSheet from '@/components/LevelSheet';
import ChallengesSheet from '@/components/ChallengesSheet';
import HomeMatrix from '@/components/HomeMatrix';
import CustomizeSheet from '@/components/CustomizeSheet';
import { resolveTodayLayout, sanitizeTodayLayout, DEFAULT_TODAY_LAYOUT, type TodaySectionId } from '@/lib/today-layout';
import { useSupabaseSync } from '@/lib/supabase/useSupabaseSync';
import { selectSyncLabel } from '@/lib/supabase/sync-state';

const READINESS_LABEL_KEY: Record<string, StringKey> = {
  primed: 'home.readinessPrimed',
  ready: 'home.readinessReady',
  caution: 'home.readinessEasy',
  rest: 'home.readinessRest',
};

// LIVE-P1-03: getWorkoutBodyParts values → i18n keys (unknown values fall back to themselves).
const BODY_PART_KEY: Record<string, StringKey> = {
  Chest: 'home.bodyPartChest',
  Back: 'home.bodyPartBack',
  Legs: 'home.bodyPartLegs',
  Shoulders: 'home.bodyPartShoulders',
  Arms: 'home.bodyPartArms',
  Core: 'home.bodyPartCore',
  'Full Body': 'home.bodyPartFullBody',
  Conditioning: 'home.bodyPartConditioning',
};

const LogPastWorkoutModal = dynamic(() => import('@/components/LogPastWorkoutModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
const ScanMealModal = dynamic(() => import('@/components/ScanMealModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
const PostWorkoutTakeModal = dynamic(() => import('@/components/PostWorkoutTakeModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
const BarcodeScannerModal = dynamic(() => import('@/components/BarcodeScannerModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
const BodyMetricsModal = dynamic(() => import('@/components/BodyMetricsModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
const FormCoachModal = dynamic(() => import('@/features/form-coach/components/FormCoachModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});

import ThemeToggle from '@/components/ui/ThemeToggle';
import BackupNudge from '@/components/BackupNudge';
import { calculateMealMacros, scaleMacroGoalsToCalories, getAbsurdQuantityWarning } from '@/lib/macros';
import { effectiveMacroGoals, dayScaledGoals, fallbackMacroGoals, fallbackProteinTargetG, missingTargetInputs } from '@/lib/effective-goals';
import TargetEstimateNote from '@/components/TargetEstimateNote';
import { hasRealBodyStats } from '@/lib/body-stats';
import { toLocalDateString, calculateHydrationTarget } from '@/lib/habits';
import { getTimeGreeting, getWeekRange, formatNumber, formatWater } from '@/lib/formatters';
import { DEFAULT_BODYWEIGHT_KG } from '@/lib/defaults';
import { useToast } from '@/components/ui/Toast';
import { CollapsibleDetails } from '@/components/ui/CollapsibleDetails';
import { PlannedWorkout, PlannedExercise, DayOfWeek, FoodItem, MealEntry } from '@/lib/types';
import { CalorieAdjustmentRecord } from '@/lib/coach-engine';
import { getDailyQuote } from '@/lib/quotes';
import { getProteinGapSuggestion, isHintDismissed, resolveDietForSuggestions } from '@/lib/nutrition-coach';
import { calorieTargetWriteBlocked } from '@/lib/minor-targets';
import { getTodaySessionState, createWorkoutDraftFromPlan, estimateSessionMinutes } from '@/lib/workout-engine';
import { getScheduledWorkoutForDay, getTodayDayOfWeek, getWorkoutBodyParts } from '@/lib/workout-schedule';
import ReminderCenterModal from '@/components/ReminderCenterModal';

interface HomePageProps {
  onNavigate: (tab: 'home' | 'prs' | 'workout' | 'meals' | 'progress' | 'profile' | 'settings') => void;
}

export default function HomePage({ onNavigate }: HomePageProps) {
  const {
    profile,
    prs,
    workouts,
    meals,
    macroGoals,
    mealDayKinds,
    trainingProfile,
    plannedWorkouts,
    addPlannedWorkout,
    activeWorkoutDraft,
    saveWorkoutDraft,
    weeklySchedule,
    setDaySchedule,
    theme,
    waterLogs,
    hydrationConfig,
    logWater,
    addMeal,
    bodyMetrics,
    creatineLogs,
    creatineConfig,
    dailyCheckins,
    setDailyCheckin,
    xp,
    streak,
    challenges: challengesState,
    optInChallenge,
    dismissChallenge,
    grantChallengeReward,
    awardXpEvents,
    uiPreferences,
    setUiPreferences,
  } = useStore(
    // PERF-10: selector + shallow compare — Home no longer
    // re-renders on every unrelated store write.
    useShallow((s) => ({
      profile: s.profile,
      prs: s.prs,
      workouts: s.workouts,
      meals: s.meals,
      macroGoals: s.macroGoals,
      mealDayKinds: s.mealDayKinds,
      trainingProfile: s.trainingProfile,
      plannedWorkouts: s.plannedWorkouts,
      addPlannedWorkout: s.addPlannedWorkout,
      activeWorkoutDraft: s.activeWorkoutDraft,
      saveWorkoutDraft: s.saveWorkoutDraft,
      weeklySchedule: s.weeklySchedule,
      setDaySchedule: s.setDaySchedule,
      theme: s.theme,
      waterLogs: s.waterLogs,
      hydrationConfig: s.hydrationConfig,
      logWater: s.logWater,
      addMeal: s.addMeal,
      bodyMetrics: s.bodyMetrics,
      creatineLogs: s.creatineLogs,
      creatineConfig: s.creatineConfig,
      dailyCheckins: s.dailyCheckins,
      setDailyCheckin: s.setDailyCheckin,
      xp: s.xp,
      streak: s.streak,
      challenges: s.challenges,
      optInChallenge: s.optInChallenge,
      dismissChallenge: s.dismissChallenge,
      grantChallengeReward: s.grantChallengeReward,
      awardXpEvents: s.awardXpEvents,
      uiPreferences: s.uiPreferences,
      setUiPreferences: s.setUiPreferences,
    })),
  );

  const toast = useToast();
  const { t, language } = useTranslation();
  // Live today: rolls over at midnight / on resume instead of freezing
  // at mount (an app left open overnight kept showing yesterday).
  const todayStr = useToday();
  const today = useMemo(() => new Date(), [todayStr]);
  const todayDayOfWeek = useMemo(() => getTodayDayOfWeek(todayStr), [todayStr]);

  // Sentence-case personalized greeting matching Screen 8 & 9.
  // Hindi greetings follow the same hour buckets as getTimeGreeting.
  const greeting = useMemo(() => {
    if (language === 'hi') {
      const h = today.getHours();
      if (h >= 5 && h < 12) return t('home.greetingMorning');
      if (h >= 12 && h < 17) return t('home.greetingAfternoon');
      if (h >= 17 && h < 22) return t('home.greetingEvening');
      return t('home.greetingNight');
    }
    return getTimeGreeting(today);
  }, [today, language, t]);

  const athleteDisplayName = useMemo(() => {
    // Audit-3 FE-21: never invent a name — no stored name means no name
    // in the greeting (was: fallback 'Alex'), and a stored name renders
    // with its original casing (the old forced title-case mangled
    // names like "McDonald" into "Mcdonald").
    if (!profile?.name || !profile.name.trim()) return '';
    return profile.name.trim().split(' ')[0];
  }, [profile?.name]);

  const userUnit = profile?.unit || 'kg';

  // Today's workout session state (single source of truth matching weekly schedule)
  const sessionInfo = useMemo(() => {
    return getTodaySessionState(
      todayStr,
      workouts,
      plannedWorkouts,
      activeWorkoutDraft,
      userUnit,
      weeklySchedule
    );
  }, [todayStr, workouts, plannedWorkouts, activeWorkoutDraft, userUnit, weeklySchedule]);

  // The session this card titles: the resolver returns it directly
  // (§16, Phase 3.3 — B5 closed). This page used to re-derive it
  // inline (audit-3 FE-22's first-of-today rule), a second derivation
  // that could be null while the resolver's label said "completed" —
  // the label/handler split. sessionInfo.completedWorkout is the
  // one source now, for the button AND the modal below.
  const completedWorkoutForToday = sessionInfo.completedWorkout ?? null;

  // Forgiving streak (streak-freeze system): active days = real workouts or
  // 3+ logged meals; one missed day auto-consumes a freeze, silently.
  const normalizedWorkouts = useMemo(
    () => workouts.map((w) => ({ ...w, date: w.date.split('T')[0] })),
    [workouts]
  );
  const streakInfo = useMemo(() => {
    const activeDays = buildActiveDays(normalizedWorkouts, meals);
    return calculateStreak({
      dailyActivity: activeDays,
      freezesAvailable: streak.freezesAvailable,
      todayStr,
    });
  }, [normalizedWorkouts, meals, streak.freezesAvailable, todayStr]);

  // Readiness, computed on render from the coach engine — including
  // today's feel check-in when the user has given one.
  const todayCheckin = dailyCheckins?.[todayStr];
  const readiness = useMemo(
    () =>
      calculateReadiness(
        normalizedWorkouts,
        bodyMetrics || [],
        todayCheckin,
        recentCheckinsBefore(dailyCheckins, todayStr)
      ),
    [normalizedWorkouts, bodyMetrics, todayCheckin, dailyCheckins, todayStr]
  );

  // FND-02: recompute the coach model on Today mount, so Coach notes
  // and completed counts reflect the latest saves without a reload.
  // The store subscription already refreshes on save; this covers a
  // mount after an overnight/day-boundary gap. Zustand actions are
  // stable, so this runs once in practice, and the model slice is
  // excluded from the refresh signature, so it cannot loop.
  const refreshAthleteModel = useStore((state) => state.refreshAthleteModel);
  useEffect(() => {
    refreshAthleteModel();
  }, [refreshAthleteModel]);

  // Coach digest: missed-session check-in + weight-trend nutrition advice.
  const coachDigest = useCoachDigest();
  const dismissCheckIn = useStore((state) => state.dismissCheckIn);
  const recordCalorieAdjustment = useStore((state) => state.recordCalorieAdjustment);
  const setMacroGoals = useStore((state) => state.setMacroGoals);
  const nutritionSuggestion = coachDigest.nutrition.suggestion;
  const checkIn = coachDigest.checkIn;

  // XP / level.
  const levelInfo = useMemo(() => {
    const total = xp?.totalXp || 0;
    const level = getLevel(total);
    return { total, level, name: getLevelName(level), nameKey: getLevelNameKey(level), progress: progressToNext(total) };
  }, [xp]);

  // XP attributable to this week's (Mon–Sun) logged activity — shown in the
  // Level sheet. Derived from the ledger's own award rules, not a fake feed.
  const weekXp = useMemo(() => {
    const { start, end } = getWeekRange(today);
    return summarizeXpInRange(
      { workouts: normalizedWorkouts, meals, prs: prs || [], waterLogs: waterLogs || {} },
      start,
      end,
    );
  }, [today, normalizedWorkouts, meals, prs, waterLogs]);

  // Monthly challenge: first challenge of the month that is opted-in or
  // still showable (not dismissed). Logic lives in lib/challenges.
  const homeChallenge = useMemo(() => {
    const month = getChallengeMonth(todayStr);
    const defs = monthlyChallenges(month);
    const data = {
      workouts: normalizedWorkouts,
      meals,
      prs: (prs || []).map((p) => ({ date: (p.date || '').split('T')[0] })),
      currentStreak: streakInfo.currentStreak,
      waterDays: Object.keys(waterLogs || {}).filter((d) => (waterLogs?.[d] || 0) > 0),
    };
    for (const def of defs) {
      const key = challengeInstanceKey(def);
      const inst = challengesState?.instances?.[key];
      if (inst?.optedIn) {
        return { def, key, optedIn: true, evaluation: evaluateChallenge(def, data) };
      }
    }
    for (const def of defs) {
      if (shouldShowChallengeCard(challengesState, def)) {
        return { def, key: challengeInstanceKey(def), optedIn: false, evaluation: evaluateChallenge(def, data) };
      }
    }
    return null;
  }, [todayStr, normalizedWorkouts, meals, prs, streakInfo.currentStreak, waterLogs, challengesState]);

  // Challenge completion payout. The XP ledger + grant action existed but
  // nothing ever called them, while the card claimed "200 XP earned" — this
  // effect closes that loop. Idempotent twice over: the ledger dedupes by
  // event id, and rewardGranted stops re-evaluation.
  useEffect(() => {
    if (!challengesState) return;
    const month = getChallengeMonth(todayStr);
    const data = {
      workouts: normalizedWorkouts,
      meals,
      prs: (prs || []).map((p) => ({ date: (p.date || '').split('T')[0] })),
      currentStreak: streakInfo.currentStreak,
      waterDays: Object.keys(waterLogs || {}).filter((d) => (waterLogs?.[d] || 0) > 0),
    };
    for (const def of monthlyChallenges(month)) {
      const { rewardDue } = evaluateChallengeReward(def, data, challengesState);
      if (rewardDue) {
        awardXpEvents([{ id: challengeXpEventId(def), type: 'challenge' }]);
        grantChallengeReward(challengeInstanceKey(def));
        toast.success(t('toast.challengeComplete', { title: def.title }), t('toast.titleChallengeComplete'));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challengesState, normalizedWorkouts, meals, prs, streakInfo.currentStreak, waterLogs, todayStr]);

  // Rotating motivational quote, personalized by gender when known.
  // Rendered at the very bottom of the page.
  const dailyQuote = useMemo(() => getDailyQuote(profile?.gender ?? null), [profile?.gender]);

  // Hydration quick-add state for today.
  const todayWaterMl = waterLogs?.[todayStr] || 0;
  // F16 (audit): use the same formula every other screen uses
  // (bw x 35, round-50, floor 1500; custom target wins) instead of the
  // stale `dailyTargetMl || 2700` snapshot, which disagreed with Fuel
  // for every bodyweight except ~77 kg.
  const hydrationTargetMl = calculateHydrationTarget({
    bodyweightKg: profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG,
    customTargetMl: hydrationConfig?.dailyTargetMl,
    isCustomTarget: hydrationConfig?.isCustomTarget,
  });
  const hydrationPct = Math.min(100, Math.round((todayWaterMl / hydrationTargetMl) * 100));

  // Scanned barcode food → logged straight to today's meals.
  const handleAddScannedFoodFromHome = (scannedItem: FoodItem): boolean => {
    // FUNC-64: same absurd-quantity guard as the Meals path — this
    // quick-action path had none, and rejection must not toast success.
    const absurd = getAbsurdQuantityWarning(scannedItem);
    if (absurd) {
      toast.error(t(absurd.key, absurd.params), t('toast.titleUnlikelyQty'));
      return false;
    }
    const newMeal: MealEntry = {
      id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `meal_${Date.now()}`,
      date: todayStr,
      name: scannedItem.name,
      foods: [scannedItem],
    };
    addMeal(newMeal);
    toast.success(t('toast.scannedLoggedShort', { name: scannedItem.name, kcal: scannedItem.calories }), t('toast.titleScannedLogged'));
    warnIfSaveNotPersisted(toast, t); // P3-C4
    return true;
  };

  // Modal triggers
  // UX #4: the header bell used to open a "Notifications" modal that
  // showed no notifications at all — just today's training + weekly
  // target (both already on Today) and a second button to reach the
  // actual reminder settings. The bell now opens the Reminder Center
  // directly; the summary modal and its state are deleted, not kept
  // as a dead detour.
  const [isReminderCenterOpen, setIsReminderCenterOpen] = useState(false);
  const [isLogPastModalOpen, setIsLogPastModalOpen] = useState(false);
  const [isScanMealModalOpen, setIsScanMealModalOpen] = useState(false);
  const [isBarcodeModalOpen, setIsBarcodeModalOpen] = useState(false);
  const [isWeightModalOpen, setIsWeightModalOpen] = useState(false);
  const [isFormCoachOpen, setIsFormCoachOpen] = useState(false);
  const [isChangeWorkoutOpen, setIsChangeWorkoutOpen] = useState(false);
  const changeWorkoutRef = useRef<HTMLDivElement>(null); const { dialogProps: changeWorkoutDialogProps } = useModalA11y(changeWorkoutRef, isChangeWorkoutOpen, () => setIsChangeWorkoutOpen(false));
  const [isCompletedWorkoutModalOpen, setIsCompletedWorkoutModalOpen] = useState(false);
  const [isReadinessSheetOpen, setIsReadinessSheetOpen] = useState(false);
  const [isLevelSheetOpen, setIsLevelSheetOpen] = useState(false);
  const [isChallengesSheetOpen, setIsChallengesSheetOpen] = useState(false);

  const { registerBackHandler } = useAppNavigation();

  // Register Modal Back Handlers (Interconnected Navigation)
  useEffect(() => {
    if (isChangeWorkoutOpen) {
      return registerBackHandler(() => { setIsChangeWorkoutOpen(false); return true; }, 100);
    }
  }, [isChangeWorkoutOpen, registerBackHandler]);

  useEffect(() => {
    if (isCompletedWorkoutModalOpen) {
      return registerBackHandler(() => { setIsCompletedWorkoutModalOpen(false); return true; }, 100);
    }
  }, [isCompletedWorkoutModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isBarcodeModalOpen) {
      return registerBackHandler(() => { setIsBarcodeModalOpen(false); return true; }, 100);
    }
  }, [isBarcodeModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isWeightModalOpen) {
      return registerBackHandler(() => { setIsWeightModalOpen(false); return true; }, 100);
    }
  }, [isWeightModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isFormCoachOpen) {
      return registerBackHandler(() => { setIsFormCoachOpen(false); return true; }, 100);
    }
  }, [isFormCoachOpen, registerBackHandler]);

  useEffect(() => {
    if (isScanMealModalOpen) {
      return registerBackHandler(() => { setIsScanMealModalOpen(false); return true; }, 100);
    }
  }, [isScanMealModalOpen, registerBackHandler]);

  useEffect(() => {
    if (isReadinessSheetOpen) {
      return registerBackHandler(() => { setIsReadinessSheetOpen(false); return true; }, 100);
    }
  }, [isReadinessSheetOpen, registerBackHandler]);

  useEffect(() => {
    if (isLevelSheetOpen) {
      return registerBackHandler(() => { setIsLevelSheetOpen(false); return true; }, 100);
    }
  }, [isLevelSheetOpen, registerBackHandler]);

  useEffect(() => {
    if (isChallengesSheetOpen) {
      return registerBackHandler(() => { setIsChallengesSheetOpen(false); return true; }, 100);
    }
  }, [isChallengesSheetOpen, registerBackHandler]);

  // Routine selection handler (satisfies plan-sync test contract)
  const handleSelectWorkoutForToday = (plan: PlannedWorkout) => {
    setDaySchedule(todayDayOfWeek, {
      kind: 'plan',
      workoutPlanId: plan.id,
      customTitle: plan.name,
      bodyParts: getWorkoutBodyParts(plan.exercises),
    });
    setIsChangeWorkoutOpen(false);
    toast.success(t('toast.todayWorkoutSet', { name: plan.name }), t('toast.titleRoutineUpdated'));
  };

  // Launch or resume workout session
  const [pendingReplacePlan, setPendingReplacePlan] = useState<PlannedWorkout | null>(null);
  // P2-F5: same-plan but stale / not today's draft — explicit
  // stale-resume confirm before it may open (see homeStartDraftAction).
  const [isStaleResumeConfirmOpen, setIsStaleResumeConfirmOpen] = useState(false);
  const handleStartWorkoutFromHome = (targetPlan?: PlannedWorkout | null) => {
    if (sessionInfo.status === 'completed' && !targetPlan) {
      onNavigate('workout');
      return;
    }

    const planToStart = targetPlan || (sessionInfo.plannedWorkoutId
      ? plannedWorkouts.find((p) => p.id === sessionInfo.plannedWorkoutId)
      : null) || plannedWorkouts[0];

    // FUNC-14 + P2-F5: never silently overwrite a draft holding
    // logged work, and never silently resume a stale same-plan
    // draft either (plan IDs recur weekly). Resume intent does NOT
    // refresh savedAt — that defeated the 12h stale prompt; only
    // the explicit stale-confirm below records a fresh decision.
    const existingDraft = useStore.getState().activeWorkoutDraft;
    const action = homeStartDraftAction(
      existingDraft,
      planToStart?.id ?? null,
      Date.now(),
      todayStr,
    );
    if (action === 'resume' && existingDraft) {
      saveWorkoutDraft({ ...existingDraft, autoStart: true });
      onNavigate('workout');
      return;
    }
    if (action === 'stale-confirm') {
      setIsStaleResumeConfirmOpen(true);
      return;
    }
    if (action === 'replace-confirm' && planToStart) {
      setPendingReplacePlan(planToStart);
      return;
    }
    startWorkoutFromHomeNow(planToStart);
  };

  const startWorkoutFromHomeNow = (planToStart: PlannedWorkout | null | undefined) => {
    if (planToStart && planToStart.exercises && planToStart.exercises.length > 0) {
      const applications = useStore.getState().policyDecisionApplications || [];
      // %1RM mode (opt-in per plan): suggested loads for main compounds.
      const percentWeightsByIndex: Record<number, number[]> = {};
      if (planToStart.intensityMode === 'percent') {
        const suggestions = buildPercentSuggestions(planToStart, prs, workouts, userUnit);
        for (const [idx, s] of Object.entries(suggestions)) {
          percentWeightsByIndex[Number(idx)] = s.weights;
        }
      }
      const draft = createWorkoutDraftFromPlan(planToStart, {
        userUnit,
        userPrs: prs,
        applications,
        date: todayStr,
        percentWeightsByIndex,
      });

      saveWorkoutDraft(draft);
      toast.success(t('toast.sessionStarted', { name: planToStart.name }), t('toast.titleSessionStarted'));
    }
    onNavigate('workout');
  };

  // Display routine name and stats
  const routineRawName = activeWorkoutDraft?.startedFromPlan || activeWorkoutDraft?.name || sessionInfo.title || 'Upper Body Strength';
  const routineDisplayName = routineRawName.replace(/^Builtin\s+/i, '');

  const scheduledPlan = useMemo(() => {
    if (sessionInfo.plannedWorkoutId) {
      return plannedWorkouts.find((p) => p.id === sessionInfo.plannedWorkoutId);
    }
    return plannedWorkouts.find((p) => p.name.toLowerCase() === routineRawName.toLowerCase()) || plannedWorkouts[0];
  }, [sessionInfo.plannedWorkoutId, plannedWorkouts, routineRawName]);

  // Audit-3 FE-08: null when NO real source exists — the card must not
  // invent stats for a session that does not exist (was: hardcoded 6).
  const exerciseCount = useMemo(() => {
    if (activeWorkoutDraft?.exercises && activeWorkoutDraft.exercises.length > 0) {
      return activeWorkoutDraft.exercises.length;
    }
    if (scheduledPlan?.exercises && scheduledPlan.exercises.length > 0) {
      return scheduledPlan.exercises.length;
    }
    if (sessionInfo.exercises && sessionInfo.exercises.length > 0) {
      return sessionInfo.exercises.length;
    }
    return null;
  }, [activeWorkoutDraft, scheduledPlan, sessionInfo.exercises]);

  // Null alongside exerciseCount (was: a duration derived from the
  // invented count — "48 min • 6 exercises" over "No Session Scheduled").
  const durationMinutes = useMemo(() => {
    if (sessionInfo.durationMin && sessionInfo.durationMin > 0) {
      return sessionInfo.durationMin;
    }
    if (scheduledPlan) return estimateSessionMinutes(scheduledPlan);
    return null;
  }, [sessionInfo.durationMin, scheduledPlan]);

  // Weekly consistency: accurately calculated from logged sessions in current week
  // Task 1.1: with no stored goals and placeholder body stats, there
  // is no honest target — the strip shows the "set your weight"
  // prompt instead of a fallback number derived from defaults.
  // P4-K1S: stored goals suppressed by minor/unknown-age
  // enforcement count as no target — prompt for stats.
  const targetsNeedBodyStats =
    !effectiveMacroGoals(macroGoals, profile) && !hasRealBodyStats(profile);
  // QA-hardening R5: on the derived-target path, name the engine
  // inputs that are missing/defaulted — the target is an estimate.
  const estimateMissing = !macroGoals ? missingTargetInputs(profile) : [];
  // Today's Fuel summary: real calories and protein vs target
  const fuelStats = useMemo(() => {
    const todayMeals = meals.filter((m) => m.date === todayStr);
    const macros = calculateMealMacros(todayMeals.flatMap((m) => m.foods));

    // N2/N3 (audit): one canonical derivation — stored goals, else the
    // profile-derived recommendation — then today's day-kind scaling,
    // so Today and Fuel can no longer disagree about today's targets.
    // Zero change when stored goals exist and there is no day kind.
    // Gauntlet DI-11: the last-resort fallbacks come from the shared
    // fallback derivation too (was: calories 2400 / protein bw x 2.0
    // here vs bw x 1.8 on the Fuel screen).
    const effectiveGoals = effectiveMacroGoals(macroGoals, profile);
    const todayScaled = dayScaledGoals(effectiveGoals, mealDayKinds?.[todayStr], profile);
    const calTarget = targetsNeedBodyStats
      ? null
      : (todayScaled?.calories ?? effectiveGoals?.calories ?? fallbackMacroGoals(profile).calories);
    const protTarget = targetsNeedBodyStats
      ? null
      : (todayScaled?.proteinG ?? effectiveGoals?.proteinG ?? fallbackProteinTargetG(profile?.bodyweightKg));

    return {
      calories: Math.round(macros.calories),
      targetCalories: calTarget,
      protein: Math.round(macros.proteinG),
      // Final-cert J3.3: the UNROUNDED protein for gap computations —
      // the protein-gap helper rounds the gap itself, and feeding it
      // the display-rounded value made Today disagree with Fuel by
      // 1 g (126 − 47 = 79 here vs 126 − 46.5 → 80 on Fuel).
      proteinExact: macros.proteinG,
      targetProtein: protTarget,
      carbs: Math.round(macros.carbsG),
      fat: Math.round(macros.fatG),
    };
  }, [meals, profile, macroGoals, mealDayKinds, todayStr, targetsNeedBodyStats]);

  // Quiet protein-coach line for veg/eggitarian users tracking low —
  // one line under the nutrition cards, dismissible from the Meals tab.
  const homeProteinHint =
    uiPreferences.coachEnabled && !isHintDismissed(todayStr, 'protein') && fuelStats.targetProtein !== null
      ? getProteinGapSuggestion({
          diet: resolveDietForSuggestions(profile),
          proteinLoggedG: fuelStats.proteinExact,
          proteinTargetG: fuelStats.targetProtein,
          hour: new Date().getHours(),
        })
      : null;

  // ── UX redesign Stage 3 — density + Today layout ─────────────────────
  const density = uiPreferences.density === 'detailed' ? 'detailed' : 'simple';
  const resolvedToday = useMemo(
    () => resolveTodayLayout(uiPreferences.todayLayout, density),
    [uiPreferences.todayLayout, density],
  );
  const rawTodayLayout = useMemo(
    () => sanitizeTodayLayout(uiPreferences.todayLayout),
    [uiPreferences.todayLayout],
  );
  // Visual order = DOM order: header, the pinned workout card, then
  // the sections in resolvedToday order (sectionNodes below), and the
  // Customize button last. No flex `order` indirection (UI-1b-06).
  const shown = (id: string) => resolvedToday.find((s) => s.id === id)?.shown ?? true;
  const [isCustomizeOpen, setIsCustomizeOpen] = useState(false);

  const handleToggleSection = (id: string, next: boolean) => {
    setUiPreferences({
      todayLayout: { ...rawTodayLayout, visible: { ...rawTodayLayout.visible, [id]: next } },
    });
  };
  const handleMoveSection = (id: string, dir: -1 | 1) => {
    // Move in RESOLVED order (what the sheet displays), not raw stored
    // order: for a never-reordered layout the resolved order is the
    // density default, which differs from the stored canonical order.
    // Moving in raw order would first "un-pristine" the layout and jump
    // the whole list to the stored order. Materializing the resolved
    // order on first move keeps the displayed list stable.
    // Typed string[] to match TodayLayout.order (raw stored order is string[]).
    const order: string[] = resolvedToday.map((s) => s.id);
    const idx = order.indexOf(id);
    const next = idx + dir;
    if (idx < 0 || next < 0 || next >= order.length) return;
    [order[idx], order[next]] = [order[next], order[idx]];
    setUiPreferences({ todayLayout: { ...rawTodayLayout, order } });
  };
  // Audit phase 5, task 5.1(k): drag reorder commits the full movable
  // order in one write (the stored order IS the resolved movable list).
  const handleReorderSections = (orderedIds: string[]) => {
    setUiPreferences({ todayLayout: { ...rawTodayLayout, order: [...orderedIds] } });
  };
  const handleRestoreLayout = () => {
    setUiPreferences({ todayLayout: { ...DEFAULT_TODAY_LAYOUT, order: [...DEFAULT_TODAY_LAYOUT.order] } });
    toast.success(t('customize.layoutRestored'));
  };

  // Sheet labels must match the visible section titles exactly.
  const sectionTitles: Record<string, string> = {
    'nutrition-strip': t('home.nutrition'),
    coach: t('home.coachSection'),
    'habit-matrix': t('homeMatrix.title'),
    'quick-actions': t('home.quickActions'),
    hydration: t('home.hydration'),
    readiness: t('home.readiness'),
    level: t('home.level'),
    challenge: t('home.monthlyChallenge'),
    'weekly-review-detail': t('weeklyReview.cardTitle'),
    quote: t('home.quote'),
  };

  // Sync caption: honest status for cloud-synced data only. The new
  // personalization keys are local-only and are never described as synced.
  // §2 (Phase 2.1): the caption reads the ONE sync state through the
  // shared selector — the same derivation the banner and Settings
  // use, so the three surfaces cannot disagree (B3).
  const { syncState, user: syncUser } = useSupabaseSync();
  const syncText = t(selectSyncLabel(syncState, !!syncUser).key);

  // UI-1b-06 (final certification): Today section blocks, keyed by
  // section id and rendered below in resolvedToday order — DOM order
  // now IS the visual order for the default AND user-customized
  // layouts (previously a fixed DOM order was reshuffled with flex
  // `order`, so keyboard/screen-reader traversal met the quote before
  // Quick actions while sighted users saw it last). Every block keeps
  // its own markup and visibility logic verbatim; only its position
  // among siblings comes from the resolved layout.
  const sectionNodes: Record<TodaySectionId, React.ReactNode> = {
    /* ── 3. NUTRITION SUMMARY (Screen 8 & Screen 9: 2-Column Grid) ──────── */
    'nutrition-strip': (
      <div className={shown('nutrition-strip') ? undefined : 'hidden'}>
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        {/* Nutrition (Calories) Card */}
        <div
          onClick={() => onNavigate('meals')}
          className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs flex flex-col justify-between cursor-pointer hover:border-accent/40 transition-colors pressable"
          role="button"
          tabIndex={0}
          aria-label={t('home.viewNutritionDetails')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onNavigate('meals');
            }
          }}
        >
          <span className="text-xs font-medium text-text-muted">{t('home.nutrition')}</span>
          <div className="mt-3">
            <span className="text-xl sm:text-2xl font-bold text-text-primary tabular-nums block leading-tight">
              {formatNumber(fuelStats.calories)} cal
            </span>
            {fuelStats.targetCalories !== null ? (
              <span className="text-xs text-text-muted tabular-nums block mt-1">
                / {formatNumber(fuelStats.targetCalories)}
              </span>
            ) : (
              <span className="text-xs text-accent-text font-semibold block mt-1">
                {t('targets.setWeightPrompt')}
              </span>
            )}
          </div>
        </div>

        {/* Protein Card */}
        <div
          onClick={() => onNavigate('meals')}
          className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs flex flex-col justify-between cursor-pointer hover:border-accent/40 transition-colors pressable"
          role="button"
          tabIndex={0}
          aria-label={t('home.viewProteinDetails')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onNavigate('meals');
            }
          }}
        >
          <span className="text-xs font-medium text-text-muted">{t('home.protein')}</span>
          <div className="mt-3">
            <span className="text-xl sm:text-2xl font-bold text-text-primary tabular-nums block leading-tight">
              {fuelStats.protein} g
            </span>
            {fuelStats.targetProtein !== null ? (
              <span className="text-xs text-text-muted tabular-nums block mt-1">
                / {fuelStats.targetProtein} g
              </span>
            ) : (
              <span className="text-xs text-accent-text font-semibold block mt-1">
                {t('targets.setWeightPrompt')}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* QA-hardening R5: derived targets with missing inputs are
          labelled estimates, with a one-tap route to fix the inputs. */}
      {!targetsNeedBodyStats && estimateMissing.length > 0 && (
        <div className="mt-3">
          {/* Label-only on Today: Today never routes to Profile (owner's rule, ux-discoverability pin); the fix-it jump lives on Meals. */}
          <TargetEstimateNote missing={estimateMissing} />
        </div>
      )}

      {homeProteinHint && (
        <button
          type="button"
          onClick={() => onNavigate('meals')}
          className="w-full flex items-center gap-2 px-3.5 py-2.5 min-h-[44px] rounded-xl bg-bg-card border border-border/60 text-left cursor-pointer hover:border-accent/40 transition-colors pressable"
        >
          <Leaf className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
          <span className="text-xs text-text-secondary leading-relaxed">
            {renderLocalizedSentence(t, language, homeProteinHint.messageI18n, homeProteinHint.message)}
          </span>
        </button>
      )}

        {density === 'detailed' && (
          <button
            type="button"
            onClick={() => onNavigate('meals')}
            className="text-xs text-text-muted hover:text-text-primary transition-colors min-h-[44px] inline-flex items-center cursor-pointer"
          >
            {t('home.carbsFat', { carbs: fuelStats.carbs, fat: fuelStats.fat })}
          </button>
        )}
      </div>
    ),
    /* ── COACH — one section: today's note + athlete facts (UX redesign Stage 3) ── */
    coach: uiPreferences.coachEnabled && shown('coach') && (
      <div className="space-y-4">
        <h2 className="section-heading px-1">{t('home.coachSection')}</h2>
<CoachNotesSection
        checkIn={uiPreferences.coachEnabled && checkIn && (
        <div className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
                <MessageCircleHeart className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-text-primary leading-relaxed">
                  {checkIn.sessions.length === 1
                    ? t('home.missedOne', { name: checkIn.sessions[0].name })
                    : t('home.missedMany', { count: checkIn.sessions.length })}
                </p>
                <CollapsibleDetails label={t('home.details')}>
                  <p className="whitespace-pre-line">{checkIn.details ? t(checkIn.details.key, { list: formatCheckInList(checkIn.details.sessions, language) }) : checkIn.message}</p>
                </CollapsibleDetails>
                {(() => {
                  // "Do it today": actually start the most recent missed
                  // session's plan — the check-in copy promises a moved
                  // session, so the button has to exist and work.
                  const latest = checkIn.sessions[checkIn.sessions.length - 1];
                  const plan =
                    (latest.planId && plannedWorkouts.find((p) => p.id === latest.planId)) ||
                    plannedWorkouts.find(
                      (p) => p.name.trim().toLowerCase() === latest.name.trim().toLowerCase()
                    );
                  if (!plan) return null;
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        for (const s of checkIn.sessions) dismissCheckIn(`missed:${s.date}:${s.name}`);
                        handleStartWorkoutFromHome(plan);
                      }}
                      className="mt-2 px-3 py-1.5 rounded-lg bg-accent text-accent-on text-xs font-bold hover:bg-accent-dim hover:text-accent-on-dim active:scale-[0.99] transition-all min-h-[44px] cursor-pointer"
                    >
                      {t('home.doItToday', { name: plan.name })}
                    </button>
                  );
                })()}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                for (const s of checkIn.sessions) dismissCheckIn(`missed:${s.date}:${s.name}`);
                toast.info(t('toast.checkinSnoozed'), t('toast.titleSnoozed'));
              }}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer shrink-0"
              aria-label={t('home.dismissCheckin')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
        nutrition={uiPreferences.coachEnabled && nutritionSuggestion && nutritionSuggestion.action !== 'hold' && (
        <div className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-text-primary leading-relaxed">
                  {t('home.coachSuggestsKcal', {
                    delta: `${nutritionSuggestion.deltaKcal > 0 ? '+' : ''}${nutritionSuggestion.deltaKcal}`,
                    new: formatNumber(nutritionSuggestion.newCalories),
                  })}
                </p>
                <CollapsibleDetails label={t('home.why')}>
                  <p>{renderLocalizedSentence(t, language, nutritionSuggestion.reasonI18n, nutritionSuggestion.reason)}</p>
                  <p className="mt-1">{t('home.medicalDisclaimer')}</p>
                </CollapsibleDetails>
                <button
                  type="button"
                  onClick={() => {
                    const current = useStore.getState().macroGoals;
                    // P3-K1: minor / unknown-age + placeholder stats —
                    // the store would refuse this calorie write; say
                    // so honestly and record nothing as applied.
                    if (calorieTargetWriteBlocked(profile)) {
                      toast.error(t('goals.blockedNeedsBodyStats'), t('toast.titleUnsafeTarget'));
                      return;
                    }
                    const record: CalorieAdjustmentRecord = {
                      appliedAt: todayStr,
                      appliedTargetKcal: nutritionSuggestion.newCalories,
                      basedOnWeightLogCount: coachDigest.nutrition.weightLogCount,
                      basedOnLatestWeightDate: coachDigest.nutrition.latestWeightDate,
                    };
                    // Rescale the WHOLE goal set — calories only left protein/
                    // carbs/fat, maintenance and the delta stale, breaking the
                    // zero-Atwater-drift guarantee the Meals page relies on.
                    if (current) {
                      setMacroGoals(scaleMacroGoalsToCalories(current, nutritionSuggestion.newCalories), 'coach');
                    }
                    recordCalorieAdjustment(record);
                    toast.success(t('toast.targetUpdated', { kcal: formatNumber(nutritionSuggestion.newCalories) }), t('toast.titleCaloriesAdjusted'));
                  }}
                  className="mt-2 py-2 px-4 rounded-xl bg-accent text-accent-on text-xs font-bold active:scale-95 transition-all min-h-[44px] cursor-pointer"
                >
                  {t('home.applyKcal', { kcal: formatNumber(nutritionSuggestion.newCalories) })}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const current = useStore.getState().macroGoals;
                recordCalorieAdjustment({
                  appliedAt: todayStr,
                  appliedTargetKcal: Math.round(current?.calories ?? 0),
                  basedOnWeightLogCount: coachDigest.nutrition.weightLogCount,
                  basedOnLatestWeightDate: coachDigest.nutrition.latestWeightDate,
                  dismissed: true,
                });
                toast.info(t('toast.suggestionDismissed'), t('toast.titleDismissed'));
              }}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer shrink-0"
              aria-label={t('home.dismissSuggestion')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
        adjustments={uiPreferences.coachEnabled && coachDigest.nextAdjustments.length > 0 && (
        <div className="bg-bg-card border border-border/80 rounded-2xl p-3.5 shadow-xs">
          <span className="text-xs font-medium text-text-muted">{t('home.nextSessionCalls')}</span>
          <div className="mt-2 space-y-2">
            {coachDigest.nextAdjustments.map((adj) => (
              <div key={adj.exercise}>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-xs font-bold text-text-primary flex-1 min-w-0 break-words">{language === 'hi' ? (getExerciseHindiName(adj.exercise) ?? adj.exercise) : adj.exercise}</p>
                  <span className="text-xs font-bold text-text-primary tabular-nums shrink-0">
                    {adj.oldTarget.weight} → {adj.newTarget.weight}
                    {adj.newTarget.unit}
                  </span>
                </div>
                {/* The reasoning is one tap away, never auto-shown. */}
                <CollapsibleDetails label={t('home.why')}>
                  <p>{renderLocalizedSentence(t, language, adj.reasonI18n, adj.reason)}</p>
                </CollapsibleDetails>
              </div>
            ))}
          </div>
        </div>
      )}
      />
        {density === 'detailed' ? (
          <AthleteModelCard />
        ) : (
          <CollapsibleDetails label={t('customize.athleteFacts')}>
            <AthleteModelCard />
          </CollapsibleDetails>
        )}
      </div>
      ),
    /* ── 8b. HABIT + WORKOUT MATRIX (weekly/monthly, tap a date for
    that day's workouts, meals, and habits) ──────────────────────── */
    'habit-matrix': (
      <div className={(uiPreferences.showHabitMatrix || uiPreferences.gamificationEnabled) && shown('habit-matrix') ? undefined : 'hidden'}>
      {uiPreferences.showHabitMatrix && (
      <div className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs">
        {uiPreferences.gamificationEnabled && (
          <div className="flex items-center gap-2 mb-3">
            <Flame className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
            <p className="text-xs font-bold text-text-primary">
              {streakInfo.currentStreak > 0
                ? t(streakInfo.currentStreak === 1 ? 'home.streakOne' : 'home.streakMany', { count: streakInfo.currentStreak })
                : t('home.streakStart')}
            </p>
            {streakInfo.currentStreak > 0 && streak.freezesAvailable > 0 && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-muted ml-auto shrink-0">
                <Snowflake className="w-3.5 h-3.5" aria-hidden="true" />
                {t(streak.freezesAvailable === 1 ? 'home.freezesOne' : 'home.freezesMany', { count: streak.freezesAvailable })}
              </span>
            )}
          </div>
        )}
        {uiPreferences.gamificationEnabled && streakInfo.freezeConsumed && (
          <p className="text-xs text-text-muted -mt-1 mb-3">
            {t('home.freezeCovered')}
          </p>
        )}
        <HomeMatrix
          workouts={workouts}
          waterLogs={waterLogs}
          creatineLogs={creatineLogs}
          showCreatine={
            creatineConfig?.enabled !== false &&
            !(typeof profile?.age === 'number' && profile.age < 18)
          }
          meals={meals}
          waterTargetMl={calculateHydrationTarget({
            bodyweightKg: profile?.bodyweightKg || DEFAULT_BODYWEIGHT_KG,
            customTargetMl: hydrationConfig?.dailyTargetMl,
            isCustomTarget: hydrationConfig?.isCustomTarget,
          })}
          proteinTargetG={targetsNeedBodyStats ? null : (effectiveMacroGoals(macroGoals, profile)?.proteinG || (profile?.bodyweightKg ? Math.round(profile.bodyweightKg * 1.8) : 140))}
          defaultView={uiPreferences.defaultMatrixView ?? 'weekly'}
          weeklySchedule={weeklySchedule}
          plannedWorkouts={plannedWorkouts}
        />
      </div>
      )}

      {/* Streak fallback: when the habit matrix is hidden, the streak
          still gets its slim one-line row instead of vanishing. */}
      {!uiPreferences.showHabitMatrix && uiPreferences.gamificationEnabled && (
      <div className="bg-bg-card border border-border/80 rounded-2xl px-4 py-3 shadow-xs flex items-center gap-2.5">
        <Flame className="w-4 h-4 text-accent shrink-0" aria-hidden="true" />
        <p className="text-xs font-bold text-text-primary">
          {streakInfo.currentStreak > 0
            ? t(streakInfo.currentStreak === 1 ? 'home.streakOne' : 'home.streakMany', { count: streakInfo.currentStreak })
            : t('home.streakStart')}
        </p>
        {streakInfo.currentStreak > 0 && streak.freezesAvailable > 0 && (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-muted ml-auto shrink-0">
            <Snowflake className="w-3.5 h-3.5" aria-hidden="true" />
            {t(streak.freezesAvailable === 1 ? 'home.freezesOne' : 'home.freezesMany', { count: streak.freezesAvailable })}
          </span>
        )}
      </div>
      )}

      </div>
    ),
    /* ── 5. QUICK ACTIONS ─────────────────────────────────────────────── */
    'quick-actions': (
      <div className={shown('quick-actions') ? 'space-y-3' : 'hidden'}>
        <h2 className="section-heading px-1">{t('home.quickActions')}</h2>
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          onClick={() => setIsScanMealModalOpen(true)}
          className="bg-bg-card border border-border/80 rounded-2xl p-2.5 sm:p-3 shadow-xs flex flex-col items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
        >
          <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            <Camera className="w-4 h-4" />
          </span>
          <span className="text-xs font-semibold text-text-secondary w-full text-center leading-tight break-words">{t('home.mealScan')}</span>
        </button>
        <button
          type="button"
          onClick={() => setIsBarcodeModalOpen(true)}
          className="bg-bg-card border border-border/80 rounded-2xl p-2.5 sm:p-3 shadow-xs flex flex-col items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
        >
          <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            <Barcode className="w-4 h-4" />
          </span>
          <span className="text-xs font-semibold text-text-secondary w-full text-center leading-tight break-words">{t('home.scan')}</span>
        </button>
        <button
          type="button"
          onClick={() => setIsWeightModalOpen(true)}
          className="bg-bg-card border border-border/80 rounded-2xl p-2.5 sm:p-3 shadow-xs flex flex-col items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
        >
          <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            <Scale className="w-4 h-4" />
          </span>
          <span className="text-xs font-semibold text-text-secondary w-full text-center leading-tight break-words">{t('home.weight')}</span>
        </button>
        <button
          type="button"
          onClick={() => setIsFormCoachOpen(true)}
          className="bg-bg-card border border-border/80 rounded-2xl p-2.5 sm:p-3 shadow-xs flex flex-col items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
        >
          <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center">
            <Video className="w-4 h-4" />
          </span>
          <span className="text-xs font-semibold text-text-secondary w-full text-center leading-tight break-words">{t('home.formCheck')}</span>
        </button>
      </div>

      </div>
    ),
    /* ── 6. HYDRATION QUICK-ADD ───────────────────────────────────────── */
    'hydration': (
      <div className={shown('hydration') ? undefined : 'hidden'}>
      <div className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-800 dark:text-sky-400 flex items-center justify-center">
              <Droplets className="w-4 h-4" />
            </span>
            <div>
              <p className="text-xs font-bold text-text-primary">{t('home.hydration')}</p>
              <p className="text-xs text-text-muted tabular-nums">
                {t('home.hydrationToday', { drank: formatWater(todayWaterMl), target: formatWater(hydrationTargetMl) })}
              </p>
            </div>
          </div>
          <div className="flex gap-2 ml-auto">
            <button
              type="button"
              onClick={() => {
                logWater(250);
                toast.success(t('toast.water250'), t('toast.titleHydration'));
              }}
              className="px-3 py-1.5 min-h-[44px] rounded-xl bg-bg-secondary border border-border text-xs font-mono font-bold text-text-primary active:scale-95 transition-all cursor-pointer"
            >
              +250
            </button>
            <button
              type="button"
              onClick={() => {
                logWater(500);
                toast.success(t('toast.water500'), t('toast.titleHydration'));
              }}
              className="px-3 py-1.5 min-h-[44px] rounded-xl bg-bg-secondary border border-border text-xs font-mono font-bold text-text-primary active:scale-95 transition-all cursor-pointer"
            >
              +500
            </button>
          </div>
        </div>
        <div className="w-full h-1.5 rounded-full bg-border/60 overflow-hidden mt-3">
          <div
            className="h-full rounded-full bg-sky-500 transition-all duration-500"
            style={{ width: `${hydrationPct}%` }}
          />
        </div>
      </div>

      </div>
    ),
    /* ── 4. READINESS + LEVEL (each hideable in Settings) ────────────── */
    'readiness': (
      <div className={uiPreferences.coachEnabled && shown('readiness') ? undefined : 'hidden'}>
        {uiPreferences.coachEnabled && (
        <button
          type="button"
          onClick={() => setIsReadinessSheetOpen(true)}
          aria-label={t('home.viewReadinessDetails')}
          className={`bg-bg-card border border-border/80 rounded-2xl p-3.5 shadow-xs text-left cursor-pointer hover:border-accent/40 transition-colors pressable`}
        >
          <span className="text-xs font-medium text-text-muted">{t('home.readiness')}</span>
          <span className="mt-1.5 block">
            <span className="text-xl sm:text-2xl font-bold text-text-primary tabular-nums leading-tight">
              {readiness.score} <span className="text-sm font-semibold text-text-muted">{t(READINESS_LABEL_KEY[readiness.band] ?? 'home.readinessReady')}</span>
            </span>
            <span className="flex items-center gap-0.5 text-xs font-semibold text-text-muted mt-1">
              {t('home.details')}
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          </span>
        </button>
        )}
      </div>
    ),
    'level': (
      <div className={uiPreferences.gamificationEnabled && shown('level') ? undefined : 'hidden'}>
        {uiPreferences.gamificationEnabled && (
        <button
          type="button"
          onClick={() => setIsLevelSheetOpen(true)}
          aria-label={t('home.viewLevelDetails')}
          className={`bg-bg-card border border-border/80 rounded-2xl p-3.5 shadow-xs text-left cursor-pointer hover:border-accent/40 transition-colors pressable`}
        >
          <span className="text-xs font-medium text-text-muted">{t('home.level')} {levelInfo.level}</span>
          <span className="mt-1.5 block">
            <span className="text-xl sm:text-2xl font-bold text-text-primary tabular-nums leading-tight">
              {formatNumber(levelInfo.total)} XP
            </span>
            <span className="w-full h-1.5 rounded-full bg-border/60 overflow-hidden mt-2 block">
              <span
                className="h-full rounded-full bg-accent transition-all duration-500 block"
                style={{ width: `${levelInfo.progress.pct}%` }}
              />
            </span>
            <span className="text-xs text-text-muted tabular-nums block mt-1">
              {formatNumber(levelInfo.progress.needed - levelInfo.progress.current)} {t('home.toLevel', { level: levelInfo.level + 1 })}
            </span>
          </span>
        </button>
        )}
      </div>
    ),
    /* Streak now lives in the habit-matrix header below (or the slim
    fallback after it when the matrix is hidden) — no standalone
    streak section anymore. */
    
    /* ── 8c. MONTHLY CHALLENGE (opt-in, dismissible) ────────────────────── */
    'challenge': (
      <div className={uiPreferences.gamificationEnabled && homeChallenge && shown('challenge') ? undefined : 'hidden'}>
      {uiPreferences.gamificationEnabled && homeChallenge && (
        <div
          className="bg-bg-card border border-border/80 rounded-2xl p-4 shadow-xs cursor-pointer hover:border-amber-500/40 transition-colors pressable"
          onClick={() => setIsChallengesSheetOpen(true)}
          role="button"
          tabIndex={0}
          aria-label={t('home.viewChallenges')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setIsChallengesSheetOpen(true);
            }
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-800 dark:text-amber-400 flex items-center justify-center shrink-0">
                <Trophy className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-bold text-text-primary">{homeChallenge.def.titleKey ? t(homeChallenge.def.titleKey) : homeChallenge.def.title}</p>
                <p className="text-xs text-text-muted mt-0.5 leading-relaxed">{homeChallenge.def.descriptionKey ? t(homeChallenge.def.descriptionKey) : homeChallenge.def.description}</p>
              </div>
            </div>
            {!homeChallenge.optedIn && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  dismissChallenge(homeChallenge.key);
                }}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer shrink-0"
                aria-label={t('home.dismissChallenge')}
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          {homeChallenge.optedIn ? (
            <div className="mt-3">
              <div className="w-full h-2 rounded-full bg-border/60 overflow-hidden">
                <div
                  className="h-full rounded-full bg-amber-500 transition-all duration-500"
                  style={{ width: `${homeChallenge.evaluation.pct}%` }}
                />
              </div>
              <p className="text-xs text-text-muted tabular-nums mt-1.5">
                {homeChallenge.evaluation.progress} of {homeChallenge.evaluation.target} · {homeChallenge.evaluation.pct}%
                {homeChallenge.evaluation.completed ? ` · ${t('chal.complete', { xp: XP_CHALLENGE_COMPLETE })}` : ''}
              </p>
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                optInChallenge(homeChallenge.key);
                toast.success(t('toast.challengeJoined'), t('toast.titleChallengeAccepted'));
              }}
              className="mt-3 py-2 px-4 rounded-xl bg-accent text-accent-on text-xs font-bold active:scale-95 transition-all min-h-[44px] cursor-pointer"
            >
              {t('home.joinChallenge')}
            </button>
          )}
        </div>
      )}

      </div>
    ),
    /* ── 4c. WEEKLY REVIEW (PR-C) ─────────────────────────────────────── */
    'weekly-review-detail': (
      <div className={uiPreferences.coachEnabled && shown('weekly-review-detail') ? undefined : 'hidden'}>
      {uiPreferences.coachEnabled && <CoachWeeklyReviewCard />}

      </div>
    ),
    /* ── QUOTE — its own section, last in the Simple default order ── */
    'quote': (
      <div className={shown('quote') ? undefined : 'hidden'}>
      {/* Audit phase 5, task 5.1(g): quote sits in a proper card like
          every other Today section (surface, radius, padding) —
          previously bare text floating on the page background. Card
          chrome comes from theme tokens, per the Do-Not-Change rule
          on the Chalk/Graphite palette. */}
      <div className="bg-bg-card border border-border/80 rounded-2xl p-5 shadow-xs text-center">
        <p className="text-xs text-text-muted italic leading-relaxed">&ldquo;{dailyQuote.text}&rdquo;</p>
        <p className="text-xs text-text-muted mt-1 font-mono">— {dailyQuote.author}</p>
      </div>
      </div>
    ),
  };

  // AND-11: no pt-* utility on the root — it would override .page's
  // safe-area-inset-top padding (utilities layer beats components).
  return (
    <div className="page animate-fade-in flex flex-col gap-6 page-bottom-safe max-w-md mx-auto px-5">
      {/* ── 1. HEADER (Screen 8 & Screen 9) ─────────────────────────────────── */}
      <header className="flex items-center justify-between pt-1">
        <div>
          <p className="text-sm font-medium text-text-muted">
            {greeting}
          </p>
          {athleteDisplayName && (
            <h1 className="text-3xl font-bold text-text-primary tracking-tight mt-0.5">
              {athleteDisplayName}
            </h1>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setIsReminderCenterOpen(true)}
            className="w-11 h-11 rounded-full flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg-secondary/60 transition-colors cursor-pointer select-none"
            title={t('home.notifications')}
            aria-label={t('home.notifications')}
          >
            <Bell className="w-5 h-5" />
          </button>
        </div>
      </header>
      <p className="-mt-4 text-right text-xs text-text-muted">{syncText}</p>

      {/* Task 2.4: guest backup nudge — renders nothing unless a
          milestone is due (see src/lib/backup-nudge.ts). */}
      <BackupNudge />

      {/* ── 2. TODAY'S WORKOUT CARD (Screen 8 & Screen 9) ──────────────────── */}
      <div>
      <div className="bg-bg-card border border-border/80 rounded-2xl p-5 shadow-xs transition-all">
        <div className="flex items-center justify-between text-xs text-text-muted mb-2">
          <span className="font-medium text-text-muted">{t('home.todaysWorkout')}</span>
          <button
            type="button"
            onClick={() => setIsChangeWorkoutOpen(true)}
            className="text-xs font-semibold text-text-muted hover:text-text-primary flex items-center gap-0.5 transition-colors cursor-pointer"
          >
            {/* UX #11: the old label "Adaptive Split" meant nothing to a
                normal user — the button changes today's workout, so it
                says exactly that (the title tooltip duplicated it). */}
            <span>{t('home.changeWorkoutTitle')}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <h2 className="text-xl font-bold text-text-primary leading-tight">
          {routineDisplayName}
        </h2>

        <p className="text-xs sm:text-sm text-text-muted mt-1 font-normal">
          {/* FE-05 (audit-3): rest detection uses the engine's
              isRestDay flag, never a title regex — the engine's own
              rest title is 'Rest & Recovery' (or the user's custom
              title), which /^rest day/i never matched, so genuine
              rest days rendered a fake '0 min · N exercises' line. */}
          {/* Open-items J6: a completed session's real duration reads
              as done-in time; the same number on an upcoming session
              is the plan estimate (plain keys). */}
          {sessionInfo.isRestDay
            ? t('home.restDayLine')
            : exerciseCount !== null && durationMinutes !== null
              ? sessionInfo.status === 'completed'
                ? t(exerciseCount === 1 ? 'home.durationDoneExercisesOne' : 'home.durationDoneExercises', { min: durationMinutes, count: exerciseCount })
                : t(exerciseCount === 1 ? 'home.durationExercisesOne' : 'home.durationExercises', { min: durationMinutes, count: exerciseCount })
              : durationMinutes !== null
                ? t(sessionInfo.status === 'completed' ? 'home.durationDoneOnly' : 'home.durationOnly', { min: durationMinutes })
                : exerciseCount !== null
                  ? t(exerciseCount === 1 ? 'home.exercisesOnlyOne' : 'home.exercisesOnly', { count: exerciseCount })
                  : null}
        </p>

        {/* §16 (Phase 3.3): a zero-set save today is labelled as the
            empty log it is — it never poses as a completed workout. */}
        {sessionInfo.emptyLogToday && sessionInfo.status !== 'completed' && (
          <p className="text-xs text-text-muted mt-1 font-normal">
            {t('home.emptyLogToday')}
          </p>
        )}

        {!(sessionInfo.isRestDay && sessionInfo.status !== 'completed' && !activeWorkoutDraft) && (
        <button
          type="button"
          onClick={() => {
            if (activeWorkoutDraft) {
              onNavigate('workout');
            } else if (sessionInfo.status === 'completed') {
              // Audit phase 5, task 5.1(j): completed day → always
              // open the completed-workout view. The old branch made
              // both the label and the destination depend on
              // coachEnabled AND a second derivation
              // (completedWorkoutForToday), so a completed day with
              // the coach off read "View in Train" and navigated away
              // — the P2-8 label bug. The take modal renders the
              // summary without coach content when coach is off (its
              // coachEnabled prop), so the modal is always the right
              // destination when today's workout exists.
              if (completedWorkoutForToday) {
                setIsCompletedWorkoutModalOpen(true);
              } else {
                onNavigate('workout');
              }
            } else {
              handleStartWorkoutFromHome();
            }
          }}
          className="w-full mt-5 py-3.5 px-4 rounded-xl bg-accent hover:bg-accent-dim hover:text-accent-on-dim active:scale-[0.99] text-accent-on font-bold text-sm tracking-wide shadow-sm shadow-accent/25 transition-all cursor-pointer text-center"
        >
          {activeWorkoutDraft
            ? t('home.resumeWorkout')
            : sessionInfo.status === 'completed'
            ? t('home.viewCompletedWorkout')
            : t('train.startWorkout')}
        </button>
        )}
        {/* Owner decision 2026-11-08 (reverses the audit phase 5
            5.1(j) rest-day arrangement): on a rest day the primary
            "Start Workout" is NOT rendered at all — under that label
            it started the next planned session, contradicting the
            card's own "no workout scheduled" line. Train anyway is
            the single rest-day action; it opens the plan picker so a
            rest day can still become a training day by choice. */}
        {sessionInfo.isRestDay && sessionInfo.status !== 'completed' && !activeWorkoutDraft && (
          <button
            type="button"
            onClick={() => setIsChangeWorkoutOpen(true)}
            className="btn-secondary w-full mt-5 py-3 px-4 rounded-xl text-sm font-bold active:scale-[0.99] transition-all cursor-pointer"
          >
            {t('home.trainAnyway')}
          </button>
        )}
        {/* Quick Log — one tap to log a session that already happened. */}
        <div className="text-center mt-3">
          <button
            type="button"
            onClick={() => setIsLogPastModalOpen(true)}
            className="text-xs font-semibold text-text-muted hover:text-text-primary transition-colors cursor-pointer min-h-[44px] inline-flex items-center px-2"
          >
            {t('home.quickLogPast')}
          </button>
        </div>
      </div>

      </div>

      {/* Today sections in resolved (visual) order — UI-1b-06. */}
      {resolvedToday.map((section) => (
        <Fragment key={section.id}>{sectionNodes[section.id]}</Fragment>
      ))}

      {/* ── CUSTOMIZE TODAY (UX redesign Stage 3) ── */}
      <div>
        <button
          type="button"
          onClick={() => setIsCustomizeOpen(true)}
          className="btn-secondary w-full"
        >
          {t('customize.today')}
        </button>
      </div>
      <CustomizeSheet
        isOpen={isCustomizeOpen}
        onClose={() => setIsCustomizeOpen(false)}
        sections={[
          { id: 'workout-card', title: t('home.todaysWorkout'), locked: true },
          ...resolvedToday.map((s) => ({ id: s.id, title: sectionTitles[s.id] ?? s.id })),
        ]}
        shown={{ 'workout-card': true, ...Object.fromEntries(resolvedToday.map((s) => [s.id, s.shown])) }}
        onToggle={handleToggleSection}
        onMove={handleMoveSection}
        onReorder={handleReorderSections}
        onRestore={handleRestoreLayout}
      />

      {/* ── CHANGE TODAY'S WORKOUT MODAL (Plan Sync Contract) ─────────────── */}
      {isChangeWorkoutOpen && (
        <div ref={changeWorkoutRef} {...changeWorkoutDialogProps} className="modal-overlay" onClick={() => setIsChangeWorkoutOpen(false)}>
          <div
            className="modal-content max-w-md max-h-[85vh] flex flex-col p-0 overflow-hidden rounded-t-2xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 border-b border-border flex items-center justify-between shrink-0 bg-bg-card">
              <div>
                <h2 className="text-base font-bold text-text-primary">{t('home.changeWorkoutTitle')}</h2>
                <p className="text-xs text-text-muted">{t('home.changeWorkoutHint')}</p>
              </div>
              <button
                type="button"
                onClick={() => setIsChangeWorkoutOpen(false)}
                className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-secondary transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content */}
            <div className="p-4 overflow-y-auto space-y-4 flex-1">
              {/* Available Routines */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-2xs font-mono font-bold uppercase tracking-wider text-accent-text">
                    {t('home.availableRoutines')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setIsChangeWorkoutOpen(false);
                      onNavigate('workout');
                    }}
                    className="text-xs font-semibold text-accent-text hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span>{t('home.managePlans')}</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {plannedWorkouts.length > 0 ? (
                  <div className="grid grid-cols-1 gap-2">
                    {plannedWorkouts.map((plan) => {
                      const isSelected = sessionInfo.plannedWorkoutId === plan.id || sessionInfo.title === plan.name;
                      const bodyParts = getWorkoutBodyParts(plan.exercises);

                      return (
                        <div
                          key={plan.id}
                          className={`p-3 rounded-xl border transition-all text-left flex flex-col gap-2 ${
                            isSelected
                              ? 'bg-accent/10 border-accent shadow-xs'
                              : 'bg-bg-secondary border-border/80 hover:border-accent/50'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-sm text-text-primary">
                                  {plan.name}
                                </span>
                                {isSelected && (
                                  <span className="px-1.5 py-0.5 rounded bg-accent text-accent-on text-2xs font-mono font-bold">
                                    {t('home.todaysPlan')}
                                  </span>
                                )}
                              </div>
                              {bodyParts.length > 0 && (
                                <span className="text-xs text-accent-text font-medium block mt-0.5">
                                  {bodyParts.map((b) => (BODY_PART_KEY[b] ? t(BODY_PART_KEY[b]) : b)).join(' • ')}
                                </span>
                              )}
                              <span className="text-xs text-text-muted line-clamp-1 mt-0.5">
                                {plan.exercises.map((e) => (language === 'hi' ? (getExerciseHindiName(e.name) ?? e.name) : e.name)).join(', ')}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => handleSelectWorkoutForToday(plan)}
                              className={`py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex-1 text-center min-h-[44px] cursor-pointer ${
                                isSelected
                                  ? 'bg-accent/20 text-accent-text border border-accent/40'
                                  : 'bg-bg-elevated hover:bg-bg-secondary text-text-primary border border-border'
                              }`}
                            >
                              {isSelected ? t('home.selectedForToday') : t('home.setAsToday')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIsChangeWorkoutOpen(false);
                                handleStartWorkoutFromHome(plan);
                              }}
                              className="btn-primary py-1.5 px-3 text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                            >
                              <Play className="w-3 h-3 fill-white" />
                              <span>{t('home.start')}</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-text-muted italic py-1">{t('home.noPlans')}</p>
                    {/* P7-1: without this, a plan-less user opening
                        this sheet from a rest day had no way to start
                        training — only "Set today as Rest Day" below.
                        Train's Suggested Workout generates a session
                        immediately; send them there. */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsChangeWorkoutOpen(false);
                        onNavigate('workout');
                      }}
                      className="btn-primary w-full py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3 h-3 fill-white" />
                      <span>{t('home.startSuggested')}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Rest Day Option */}
              <button
                type="button"
                onClick={() => {
                  setDaySchedule(todayDayOfWeek, {
                    kind: 'rest',
                    customTitle: 'Rest & Recovery',
                    bodyParts: [],
                  });
                  setIsChangeWorkoutOpen(false);
                  toast.info(t('toast.restDaySet'), t('toast.titleRestDay'));
                }}
                className="w-full p-3 rounded-xl bg-bg-secondary/60 border border-border/80 hover:border-accent/40 flex items-center justify-between text-left text-xs font-semibold text-text-secondary hover:text-text-primary transition-colors cursor-pointer"
              >
                <span>{t('home.setRestDay')}</span>
                <ChevronRight className="w-4 h-4 text-text-muted" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── NOTIFICATION SETTINGS (Reminder Center) ────────────────────────── */}
      <ReminderCenterModal
        isOpen={isReminderCenterOpen}
        onClose={() => setIsReminderCenterOpen(false)}
      />

      {/* ── LOG PAST WORKOUT MODAL ─────────────────────────────────────────── */}
      {/* P2-U5: mount-on-open so the dynamic loading skeleton only
          shows after a tap, never over the page on load. */}
      {isLogPastModalOpen && (
        <LogPastWorkoutModal
          isOpen={isLogPastModalOpen}
          onClose={() => setIsLogPastModalOpen(false)}
        />
      )}

      {/* ── SCAN MEAL MODAL ────────────────────────────────────────────────── */}
      {isScanMealModalOpen && (
        <ScanMealModal
          isOpen={isScanMealModalOpen}
          onClose={() => setIsScanMealModalOpen(false)}
        />
      )}

      {/* ── BARCODE SCANNER MODAL (Quick Action) ───────────────────────────── */}
      {isBarcodeModalOpen && (
        <BarcodeScannerModal
          isOpen={isBarcodeModalOpen}
          onClose={() => setIsBarcodeModalOpen(false)}
          onAddFood={handleAddScannedFoodFromHome}
        />
      )}

      {/* ── LOG WEIGHT MODAL (Quick Action) ────────────────────────────────── */}
      {isWeightModalOpen && (
        <BodyMetricsModal
          isOpen={isWeightModalOpen}
          onClose={() => setIsWeightModalOpen(false)}
        />
      )}

      {/* ── FORM COACH MODAL (Quick Action) ─────────────────────────────────── */}
      {isFormCoachOpen && (
        <FormCoachModal
          isOpen={isFormCoachOpen}
          onClose={() => setIsFormCoachOpen(false)}
        />
      )}

      {/* ── COMPLETED WORKOUT DETAIL MODAL (Coach's Take surface) ────────── */}
      {/* Audit phase 5, task 5.1(j): no longer gated on coachEnabled —
          with the coach off the modal renders the workout summary
          without any take (its coachEnabled prop), which is what makes
          "View Completed Workout" the always-correct completed-day
          CTA label. */}
      {isCompletedWorkoutModalOpen && completedWorkoutForToday && (
        <PostWorkoutTakeModal
          isOpen={isCompletedWorkoutModalOpen}
          onClose={() => setIsCompletedWorkoutModalOpen(false)}
          coachEnabled={uiPreferences.coachEnabled}
          completedWorkout={{
            id: completedWorkoutForToday.id,
            date: completedWorkoutForToday.date,
            name: completedWorkoutForToday.name || routineDisplayName || 'Completed Session',
            durationMinutes: completedWorkoutForToday.durationMinutes ?? 0,
            durationSeconds: completedWorkoutForToday.durationSeconds,
            exercises: completedWorkoutForToday.exercises,
          }}
        />
      )}

      {/* ── READINESS DETAIL SHEET ─────────────────────────────────────────── */}
      <ReadinessSheet
        isOpen={isReadinessSheetOpen}
        onClose={() => setIsReadinessSheetOpen(false)}
        readiness={readiness}
        todayCheckin={todayCheckin}
        todayStr={todayStr}
        onCheckin={setDailyCheckin}
      />

      {/* ── LEVEL DETAIL SHEET ─────────────────────────────────────────────── */}
      <LevelSheet
        isOpen={isLevelSheetOpen}
        onClose={() => setIsLevelSheetOpen(false)}
        total={levelInfo.total}
        level={levelInfo.level}
        name={t(levelInfo.nameKey)}
        progress={levelInfo.progress}
        weekXp={weekXp}
      />

      {/* ── CHALLENGES SHEET ───────────────────────────────────────────────── */}
      <ChallengesSheet
        isOpen={isChallengesSheetOpen}
        onClose={() => setIsChallengesSheetOpen(false)}
      />

      {/* ── Stale Same-Plan Draft Confirmation (P2-F5) ─────────────── */}
      <ConfirmationModal
        isOpen={isStaleResumeConfirmOpen}
        onClose={() => setIsStaleResumeConfirmOpen(false)}
        onConfirm={() => {
          setIsStaleResumeConfirmOpen(false);
          const draft = useStore.getState().activeWorkoutDraft;
          if (!draft) return;
          // The user explicitly chose to resume the older session:
          // only now does savedAt refresh, recording that decision
          // so WorkoutPage does not prompt a second time.
          saveWorkoutDraft({
            ...draft,
            autoStart: true,
            savedAt: new Date().toISOString(),
          });
          onNavigate('workout');
        }}
        title={t('train.staleDraftTitle')}
        message={t('train.staleDraftMsg')}
        confirmText={t('train.staleDraftConfirm')}
        cancelText={t('train.keepDraft')}
        icon="alert"
      />

      {/* ── Replace In-Progress Draft Confirmation (FUNC-14) ─────────── */}
      <ConfirmationModal
        isOpen={!!pendingReplacePlan}
        onClose={() => setPendingReplacePlan(null)}
        onConfirm={() => {
          const plan = pendingReplacePlan;
          setPendingReplacePlan(null);
          useStore.getState().clearWorkoutDraft();
          if (plan) startWorkoutFromHomeNow(plan);
        }}
        title={t('train.replaceDraftTitle')}
        message={t('train.replaceDraftMsg')}
        confirmText={t('train.replaceDraftConfirm')}
        cancelText={t('train.keepDraft')}
        variant="danger"
        icon="alert"
      />

    </div>
  );
}
