'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useStore, getLastImportPhotosPersistFailed } from '@/lib/store';
import ConfirmationModal from '@/components/ConfirmationModal';
import { useShallow } from 'zustand/react/shallow';
import { isLoggedOutLatchSet } from '@/lib/logged-out-latch';
import {
  stageOnboardingCommit,
  applyOnboardingCommit,
  onboardingPlanOfferMacroGoals,
  type OnboardingStagedCommit,
} from '@/lib/onboarding-staging';
import type { AuthUser } from '@/lib/supabase/sync';
import { AthleteGoal, Gender, Unit, UserMode, DietPreference, AITrainingProfile, ATHLETE_GOAL_CONFIGS, resolvePrimaryGoal, knownAthleteGoals, MAX_ATHLETE_NAME_LENGTH } from '@/lib/types';
import { useAppNavigation } from '@/lib/navigation';
import { safeRandomId, getLocalTodayStr, sanitizeAthleteName, formatNumber } from '@/lib/formatters';
import { getOrCreateGuestId, summarizeBackupForRestore, MAX_BACKUP_IMPORT_BYTES, type BackupRestoreSummary } from '@/lib/storage';
import { estimateSessionMinutes } from '@/lib/workout-engine';
import { canContinueFromGoalStep } from '@/lib/onboarding';
import { calculateAgeFromDob } from '@/lib/age';
import { resolveDietForSuggestions } from '@/lib/nutrition-coach';
import { useTranslation } from '@/lib/i18n';
import { useToast } from '@/components/ui/Toast';
import { Loader2 } from 'lucide-react';

import SplashScreen from './onboarding/SplashScreen';
import WelcomeScreen from './onboarding/WelcomeScreen';
import CreateAccountScreen from './onboarding/CreateAccountScreen';
import LoginScreen from './onboarding/LoginScreen';
import FitnessGoalsScreen from './onboarding/FitnessGoalsScreen';
import PersonalDetailsScreen from './onboarding/PersonalDetailsScreen';
import SummaryScreen from './onboarding/SummaryScreen';
import StepProgressBar from './onboarding/StepProgressBar';
import { kgToLbs, lbsToKg } from '@/lib/units';

/**
 * §25: the screen union holds only screens that exist.
 * 'experience' and 'schedule' were removed from the flow by the
 * simplified onboarding; they survive ONLY as legacy deep-link
 * values, remapped to 'details' at parse time below (old links
 * keep working, the dead states are unrepresentable here).
 */
type OnboardingScreenId =
  | 'splash'
  | 'welcome'
  | 'create_account'
  | 'login'
  | 'goals'
  | 'details'
  | 'plan_offer'
  | 'summary';

const ONBOARDING_SCREENS: readonly OnboardingScreenId[] = [
  'splash',
  'welcome',
  'create_account',
  'login',
  'goals',
  'details',
  'plan_offer',
  'summary',
];

/**
 * §25 progress persistence — SCOPE (decided, documented): only
 * the furthest pre-input screen is saved (welcome / create_
 * account / login / goals), under a non-sensitive key holding
 * nothing but the screen id. A reload resumes there instead of
 * restarting at splash. Screens past 'goals' stage their inputs
 * in memory by design (the profile commits only at completion),
 * so their resume point is 'goals'. Name/DOB/email/goals answers
 * are NEVER persisted by this mechanism. The key is cleared when
 * onboarding completes.
 */
const ONBOARDING_PROGRESS_KEY = 'ascend_onboarding_screen';
const RESUME_POINTS: readonly OnboardingScreenId[] = [
  'welcome',
  'create_account',
  'login',
  'goals',
];

function resumePointFor(screen: OnboardingScreenId): OnboardingScreenId | null {
  if (RESUME_POINTS.includes(screen)) return screen;
  if (screen === 'details' || screen === 'plan_offer' || screen === 'summary') {
    return 'goals';
  }
  return null; // splash — nothing to resume yet
}

export default function Onboarding() {
  const { t } = useTranslation();
  const toast = useToast();
  // O1 (bug program Phase 1): the session-restore effect below must
  // run ONCE on mount. It previously depended on [toast], and
  // useToast() returns a fresh object whenever the ToastProvider
  // re-renders (its context value is an inline literal) — so EVERY
  // toast re-ran the restore effect, whose sync subscription fires
  // immediately with the current status and reset the screen to
  // 'goals'. That is why the goals screen's Skip (which shows an info
  // toast before advancing) could never leave the goals step. The
  // effect reads toast through this ref instead.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const { navigate, registerBackHandler } = useAppNavigation();
  const [currentScreen, setCurrentScreen] = useState<OnboardingScreenId>('splash');

  // §25: persist the resume point as the flow advances (scope
  // documented at ONBOARDING_PROGRESS_KEY — screen id only).
  useEffect(() => {
    const point = resumePointFor(currentScreen);
    if (!point) return;
    try {
      window.localStorage.setItem(ONBOARDING_PROGRESS_KEY, point);
    } catch {}
  }, [currentScreen]);
  const [authOrigin, setAuthOrigin] = useState<'welcome' | 'create_account'>('welcome');

  // UX-1: hardware/browser back walks the onboarding steps backwards
  // (same targets as each screen's onBack). Splash/welcome return
  // false so the root double-back-exit behaviour applies there.
  useEffect(() => {
    return registerBackHandler(() => {
      switch (currentScreen) {
        case 'create_account':
        case 'login':
          setCurrentScreen('welcome');
          return true;
        case 'goals':
          setCurrentScreen(authOrigin === 'create_account' ? 'create_account' : 'welcome');
          return true;
        case 'details':
          setCurrentScreen('goals');
          return true;
        case 'plan_offer':
          setCurrentScreen('details');
          return true;
        case 'summary':
          // FUNC-56: summary is only reached after the offer was
          // answered (Accept/Decline null it) or skipped (existing
          // plans) — backing into plan_offer showed an empty offer.
          setCurrentScreen('details');
          return true;
        default:
          return false;
      }
    }, 100);
  }, [currentScreen, authOrigin, registerBackHandler]);

  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [isRestoringAccount, setIsRestoringAccount] = useState(false);

  // Calibration Form State
  const [athleteName, setAthleteName] = useState('');
  const [dob, setDob] = useState('');
  const [athleteEmail, setAthleteEmail] = useState('');
  const [selectedGoals, setSelectedGoals] = useState<AthleteGoal[]>([]);
  // Simplified onboarding: these are DEFAULTS, not answers — the user is
  // no longer asked for them upfront. They are asked later, contextually
  // (experience/equipment/days at the first plan build; activity/weight/
  // height/diet on the first Fuel visit), and edited in Settings after that.
  // Kept as plain constants (not state) so nothing can drift them.
  // Object (not bare consts): property access widens literal types, so
  // the branch code below (unit/days variants) still type-checks even
  // though every value here is the fixed onboarding default.
  const ONBOARDING_DEFAULTS = {
    experienceLevel: 'beginner' as UserMode,
    gender: 'male' as Gender,
    unit: 'kg' as Unit,
    weight: 70,
    heightCm: 175,
    daysPerWeek: 4,
    equipment: 'full_gym' as AITrainingProfile['equipment'],
    activity: 'light' as 'sedentary' | 'light' | 'active' | 'very_active',
    diet: 'non_vegetarian' as DietPreference,
  };
  const experienceLevel = ONBOARDING_DEFAULTS.experienceLevel;
  // F1 (certification): gender is STATE seeded from the default, not a
  // render-time read of the constant — the details screen remounts on
  // back-navigation and must re-seed from what the user actually
  // picked (handleFinishCalibration writes it here), or a non-default
  // choice silently reset to 'male'.
  const [detailsGender, setDetailsGender] = useState<Gender>(ONBOARDING_DEFAULTS.gender);
  // Task 1.1: body stats the user actually entered on the details
  // screen (canonical kg/cm + the unit they typed in), 'skipped' when
  // they explicitly tapped "I'll add this later", null before the
  // details step completes. Held in the parent for the same remount
  // reason as name/gender/DOB above.
  const [detailsBodyStats, setDetailsBodyStats] = useState<
    { bodyweightKg: number; heightCm: number; unit: Unit } | 'skipped' | null
  >(null);
  const unit = ONBOARDING_DEFAULTS.unit;
  const weight = ONBOARDING_DEFAULTS.weight;
  const heightCm = ONBOARDING_DEFAULTS.heightCm;
  const daysPerWeek = ONBOARDING_DEFAULTS.daysPerWeek;
  const equipmentChoice = ONBOARDING_DEFAULTS.equipment;
  const activityChoice = ONBOARDING_DEFAULTS.activity;
  const dietPreference = ONBOARDING_DEFAULTS.diet;

  const [isFinishing, setIsFinishing] = useState(false);

  // Pending generated plans — shown on the plan_offer screen for user
  // confirmation BEFORE any plans are added. Never auto-add without asking.
  const [pendingPlans, setPendingPlans] = useState<any[] | null>(null);
  const [pendingSchedule, setPendingSchedule] = useState<any | null>(null);
  // Plans the user ACCEPTED on the plan_offer screen. They stay staged —
  // exactly like the profile — until applyPendingProfile runs on the
  // summary's Continue/Edit. Writing them into the store at Accept time
  // (the old behaviour) tripped the page.tsx history fork mid-onboarding:
  // the fork gate counts plannedWorkouts as retained history while the
  // profile is still null, so the fork replaced Onboarding, destroyed
  // the staged profile, and bounced the user back to the welcome screen
  // (same self-trigger class as TRIAGE-PA-01, via plans not targets;
  // observed live on the c4efbcbb preview, 2026-10-29).
  const [acceptedPlans, setAcceptedPlans] = useState<any[] | null>(null);
  const [acceptedSchedule, setAcceptedSchedule] = useState<any | null>(null);
  // The profile itself is also deferred on the offer path: page.tsx unmounts
  // Onboarding the moment a profile exists, so calling setProfile before the
  // user answers the offer makes the offer screen unreachable. The pending
  // profile (and any accepted plans) are applied by applyPendingProfile,
  // which runs on the summary screen's Continue/Edit.
  //
  // FUNC-23: the profile is not the only staged write. Goals, user
  // mode, the training profile, and the recommended macro goals used
  // to be committed to the persisted store in handleFinishCalibration
  // while the profile stayed staged — abandoning at the plan offer or
  // summary left them persisted with profile === null, and on retry
  // the stale macroGoals blocked recalculation. They now stage with
  // the profile in ONE commit object (lib/onboarding-staging) and
  // land together at final apply, profile before macro goals so
  // the minor clamp sees it. Abandoning before
  // then persists nothing goal-related; a retry recomputes fresh.
  const [pendingCommit, setPendingCommit] = useState<OnboardingStagedCommit | null>(null);
  const pendingProfile = pendingCommit?.profile ?? null;
  const [savedFirstName, setSavedFirstName] = useState('');

  // Local device snapshot detection
  const [backupSnapshot, setBackupSnapshot] = useState<any>(null);
  // REL-11: restore awaiting overwrite confirmation (file or snapshot).
  const [pendingRestore, setPendingRestore] = useState<{
    kind: 'file' | 'snapshot';
    text?: string;
    summary: BackupRestoreSummary;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    setProfile,
    setGoals,
    setUserMode,
    setTrainingProfile,
    addBodyMetric,
    importAllData,
    setPlannedWorkouts,
    setWeeklySchedule,
    setMacroGoals,
    setCreatineConfig,
    macroGoals: currentMacroGoals,
    profile,
    trainingProfile,
  } = useStore(
    // PERF-10: selector + shallow compare — no re-render on
    // unrelated store writes.
    useShallow((s) => ({
      setProfile: s.setProfile,
      setGoals: s.setGoals,
      setUserMode: s.setUserMode,
      setTrainingProfile: s.setTrainingProfile,
      addBodyMetric: s.addBodyMetric,
      importAllData: s.importAllData,
      setPlannedWorkouts: s.setPlannedWorkouts,
      setWeeklySchedule: s.setWeeklySchedule,
      setMacroGoals: s.setMacroGoals,
      setCreatineConfig: s.setCreatineConfig,
      macroGoals: s.macroGoals,
      profile: s.profile,
      trainingProfile: s.trainingProfile,
    })),
  );

  // Detect Google auth session or local snapshots on-demand
  useEffect(() => {
    if (typeof window === 'undefined') return;

    // Check for direct screen navigation or OAuth error in URL hash or search params
    const searchParams = new URLSearchParams(window.location.search);
    const screenParam = searchParams.get('screen');
    if (screenParam) {
      // §25: legacy deep links to the removed experience/schedule
      // steps land on details-lite instead of a dead screen.
      if (screenParam === 'experience' || screenParam === 'schedule') {
        setCurrentScreen('details');
      } else if (screenParam === 'summary' || screenParam === 'plan_offer') {
        // FUNC-56: summary/plan_offer render a STAGED commit that only
        // exists mid-flow. Deep-linking straight there showed default
        // values, Continue applied nothing, and the profile gate
        // bounced back into onboarding at the same URL — a loop.
        // Land on goals, where a real flow can start.
        setCurrentScreen('goals');
      } else if ((ONBOARDING_SCREENS as readonly string[]).includes(screenParam)) {
        setCurrentScreen(screenParam as OnboardingScreenId);
      }
    }
    const hashClean = (window.location.hash || '').replace(/^#/, '');
    const hashParams = new URLSearchParams(hashClean);
    const oauthError =
      searchParams.get('error_description') ||
      searchParams.get('error') ||
      hashParams.get('error_description') ||
      hashParams.get('error');

    if (oauthError) {
      // Provider redirect errors used to render verbatim (provider
      // wordings, URLs) — show neutral copy instead. The raw value is
      // still cleared from the URL below.
      toastRef.current.error(t('auth.googleSignInIncomplete'), t('auth.signInError'));
      window.history.replaceState(null, '', window.location.pathname);
      setIsRestoringAccount(false);
      setCurrentScreen('welcome');
      return;
    }

    const hasAuthCallback =
      hashClean.includes('access_token') || window.location.search.includes('code=');
    const hasExistingSession = Boolean(
      localStorage.getItem('sb-auth-token') ||
        Object.keys(localStorage).some(
          (k) => k.startsWith('sb-') && k.endsWith('-auth-token')
        )
    );

    // §25: resume the saved pre-input screen when nothing else
    // (deep link, OAuth outcome, session restore) steers the flow.
    if (!screenParam && !oauthError && !hasAuthCallback && !hasExistingSession) {
      try {
        const saved = window.localStorage.getItem(ONBOARDING_PROGRESS_KEY);
        if (saved && (RESUME_POINTS as readonly string[]).includes(saved)) {
          setCurrentScreen(saved as OnboardingScreenId);
        }
      } catch {}
    }

    // FUNC-56: the restore subscription's unsubscribe used to be
    // returned from inside the import().then() — the effect itself
    // returned undefined, so it never ran and later sync events could
    // yank the flow back to 'goals'. Track it (plus a cancelled flag
    // for unmount-before-import) and clean up for real below.
    let restoreCancelled = false;
    let restoreUnsub: (() => void) | undefined;

    if (hasAuthCallback || hasExistingSession) {
      setIsRestoringAccount(true);
      // FUNC-43: retry the dynamic import once (chunk-load flakes
      // are transient) before the catch below gives up.
      const loadSyncEngine = () => import('@/lib/supabase/sync');
      loadSyncEngine()
        .catch(() => loadSyncEngine())
        .then(({ syncEngine }) => {
        if (restoreCancelled) return;
        syncEngine.init();
        const currentUser = syncEngine.getCurrentUser();
        if (currentUser && !currentUser.isAnonymous) {
          setAuthUser(currentUser);
          if (currentUser.name) {
            setAthleteName((prev) => prev || currentUser.name || '');
          }
          if (currentUser.email) {
            setAthleteEmail((prev) => prev || currentUser.email || '');
          }
          if (
            useStore.getState().profile
          ) {
            setIsRestoringAccount(false);
            return;
          }
        }

        let terminal = false;
        const unsub = syncEngine.subscribe((status, _l, error, user) => {
          if (terminal) return;
          if (user && !user.isAnonymous) {
            setAuthUser(user);
            if (user.name) {
              setAthleteName((prev) => prev || user.name || '');
            }
            if (user.email) {
              setAthleteEmail((prev) => prev || user.email || '');
            }
          }

          if (
            useStore.getState().profile
          ) {
            terminal = true;
            setIsRestoringAccount(false);
            return;
          }

          if (status === 'synced') {
            terminal = true;
            setIsRestoringAccount(false);
            if (!useStore.getState().profile) {
              setCurrentScreen('goals');
            }
          } else if (status === 'error') {
            terminal = true;
            setIsRestoringAccount(false);
            if (error) {
              toastRef.current.error(error, t('toast.titleSyncError'));
            }
            if (!useStore.getState().profile) {
              setCurrentScreen('welcome');
            }
          }
        });
        // subscribe() fires immediately: a terminal first callback
        // means there is nothing left to listen for.
        if (terminal) {
          unsub();
        } else {
          restoreUnsub = unsub;
        }
      }).catch(() => {
        // FUNC-56: a failed sync-module import used to leave the
        // "restoring" spinner up forever (unhandled rejection).
        if (restoreCancelled) return;
        setIsRestoringAccount(false);
        toastRef.current.error(t('auth.googleSignInIncomplete'), t('auth.signInError'));
        if (!useStore.getState().profile) {
          setCurrentScreen('welcome');
        }
      });
    }
    // Mount-only by design (O1): re-running this restore on any later
    // render resets the flow to 'goals' — see toastRef above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      restoreCancelled = true;
      restoreUnsub?.();
    };
  }, []);

  // Check for previous device snapshot
  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        if (isLoggedOutLatchSet()) {
          return;
        }
        let snap = localStorage.getItem('ascend_emergency_snapshot');
        if (!snap) {
          snap = localStorage.getItem('ascend_store');
        }
        if (!snap && localStorage.getItem('ascend_profile')) {
          const profileStr = localStorage.getItem('ascend_profile');
          if (profileStr) {
            snap = JSON.stringify({ profile: JSON.parse(profileStr) });
          }
        }
        if (snap) {
          const parsed = JSON.parse(snap);
          const stateData = parsed?.state || parsed;
          if (
            stateData?.profile?.name ||
            (Array.isArray(stateData?.prs) && stateData.prs.length > 0) ||
            (Array.isArray(stateData?.workouts) && stateData.workouts.length > 0)
          ) {
            setBackupSnapshot(stateData);
          }
        }
      } catch {}
    }
  }, []);

  const handleToggleGoal = (goal: AthleteGoal) => {
    setSelectedGoals((prev) => {
      if (prev.includes(goal)) {
        if (prev.length <= 1) {
          toast.info(t('toast.keepOneGoal'), t('toast.titleGoalRequired'));
          return prev;
        }
        return prev.filter((g) => g !== goal);
      }
      return [...prev, goal];
    });
  };

  const handleFinishCalibration = async (details: {
    name: string;
    gender: Gender;
    dateOfBirth: string;
    limitations: string[];
    bodyStats: { bodyweightKg: number; heightCm: number; unit: Unit } | null;
  }) => {
    // O3 (audit): hold the typed DOB in the parent FIRST, before any
    // validation return — backing into the details screen remounts it,
    // and without this the date was lost while name/gender survived.
    setDob(details.dateOfBirth);
    // F1 (certification): same hold for the name and gender. The name
    // was never written back to athleteName here, so a guest stepping
    // back from the plan offer remounted the details screen with
    // initialName='' and lost what they typed; gender was read from
    // the ONBOARDING_DEFAULTS constant, so a non-default choice reset
    // the same way.
    setAthleteName(details.name);
    setDetailsGender(details.gender);
    // Task 1.1: same hold for the body stats (entered values or the
    // explicit skip), so backing into details never loses them.
    setDetailsBodyStats(details.bodyStats ?? 'skipped');
    // Never silently fall back to a default goal: the athlete must choose.
    if (selectedGoals.length === 0) {
      toast.error(t('toast.chooseGoal'), t('toast.titleGoalRequired'));
      return;
    }

    // FUNC-56: the async body below (dynamic imports, plan generation)
    // can throw — without try/finally the details screen stayed in its
    // loading state forever with no error shown.
    setIsFinishing(true);
    try {
      await finishCalibration(details);
    } catch {
      toast.error(t('toast.onboardingFinishFailed'), t('toast.titleOnboardingError'));
    } finally {
      setIsFinishing(false);
    }
  };

  const finishCalibration = async (details: {
    name: string;
    gender: Gender;
    dateOfBirth: string;
    limitations: string[];
    bodyStats: { bodyweightKg: number; heightCm: number; unit: Unit } | null;
  }) => {
    // Simplified onboarding: only name/gender/DOB/injury — and, since
    // Task 1.1, weight/height — are asked upfront. Age is calculated
    // from DOB (the details screen already validated 13–120); diet
    // keeps the state default and is asked on the first Fuel visit.
    const age = calculateAgeFromDob(details.dateOfBirth) ?? 25;
    // Audit-3 FE-21: no placeholder name — the details form requires a
    // real name, and quick/guest paths must not invent 'Athlete' either.
    const nameToSave = sanitizeAthleteName(details.name.trim() || athleteName.trim(), MAX_ATHLETE_NAME_LENGTH);
    // Task 1.1: entered stats win and are flagged 'user' on the
    // profile. The seeded placeholders survive ONLY as plan-scaling
    // estimates when the user explicitly skipped, flagged 'default'
    // so no calorie target is ever derived from them (the macro-goal
    // seeding below is skipped entirely in that case).
    const effUnit = details.bodyStats?.unit ?? unit;
    const effHeightCm = details.bodyStats?.heightCm ?? heightCm;
    const bodyweightKg = details.bodyStats
      ? details.bodyStats.bodyweightKg
      : unit === 'lbs'
        ? lbsToKg(weight)
        : weight;
    const bodyweightLbs = details.bodyStats
      ? Math.round(kgToLbs(details.bodyStats.bodyweightKg) * 10) / 10
      : unit === 'kg'
        ? kgToLbs(weight)
        : weight;

    const finalGoals = [...selectedGoals];
    // Diet is deferred to the first Fuel visit (FuelPrefsPrompt asks
    // it there). P3-P1: the seeded default is provenance 'default' —
    // unanswered — so suggestions use the safe pool until the user
    // picks, never chicken-by-default.
    const chosenDiet = dietPreference;
    const profileData = {
      id: authUser?.id || getOrCreateGuestId(),
      name: nameToSave,
      gender: details.gender,
      bodyweightKg: Math.round(bodyweightKg * 10) / 10,
      bodyweightLbs: Math.round(bodyweightLbs * 10) / 10,
      heightCm: effHeightCm,
      // Task 1.1 provenance: 'user' only when the values were typed on
      // the details screen; 'default' marks the seeded placeholders.
      bodyweightSource: details.bodyStats ? ('user' as const) : ('default' as const),
      heightSource: details.bodyStats ? ('user' as const) : ('default' as const),
      age,
      dateOfBirth: details.dateOfBirth,
      unit: effUnit,
      dietPreference: chosenDiet,
      dietPreferenceSource: 'default' as const,
      createdAt: new Date().toISOString(),
      goals: finalGoals,
      userMode: experienceLevel,
    };

    // NOTE: setProfile is intentionally NOT called here yet. On the plan-offer
    // path the profile is staged in pendingCommit and applied on the summary
    // screen's Continue/Edit buttons — calling setProfile now would unmount
    // Onboarding via the page.tsx gate and the offer screen would never render.
    // (Live-fix L1: Accept/Decline used to apply it too, which unmounted
    // Onboarding before the summary could paint — same gate, same fix.)
    // FUNC-23: goals/userMode stage with it (below) instead of being
    // committed here — an abandoned flow must persist nothing.

    const [
      { getGoalAdaptiveSplitTemplates, prepareGeneratedPlans },
      { buildDefaultWeeklySchedule, generateSplitWeeklySchedule, limitPlansToDays },
      { calculateRecommendedMacroGoals },
    ] = await Promise.all([
      import('@/lib/workout-engine'),
      import('@/lib/workout-schedule'),
      import('@/lib/macros'),
    ]);

    const primaryGoal = resolvePrimaryGoal(finalGoals);
    let preferredSplit: 'push_pull_legs' | 'bro_split' | 'upper_lower' | 'full_body' =
      'upper_lower';
    let generatedSplit;

    if (daysPerWeek === 6) {
      preferredSplit = 'push_pull_legs';
      generatedSplit = generateSplitWeeklySchedule('push_pull_legs', effUnit).plans;
    } else if (daysPerWeek === 5) {
      preferredSplit = 'bro_split';
      generatedSplit = generateSplitWeeklySchedule('bro_split', effUnit).plans;
    } else if (daysPerWeek <= 3) {
      preferredSplit = 'full_body';
      generatedSplit = generateSplitWeeklySchedule('full_body', effUnit).plans;
    } else {
      preferredSplit = 'upper_lower';
      generatedSplit = getGoalAdaptiveSplitTemplates(primaryGoal, effUnit, {
        bodyweightKg,
        experience: experienceLevel,
      });
    }

    // Every path gets the same treatment (previously only the 4-day path did):
    //  1. first-exposure loads scaled to bodyweight + experience,
    //  2. exercises the user cannot do with their equipment swapped out,
    //  3. beginners get pull-ups regressed to a learnable variant,
    //  4. exclusion + injury history from BEFORE this onboarding (a
    //     re-onboarding must never silently resurrect a painful lift).
    const priorTrainingProfile = useStore.getState().trainingProfile;
    const priorExclusions = priorTrainingProfile?.dislikedExercises || [];
    const priorLimitations = priorTrainingProfile?.injuriesOrLimitations || [];
    const allLimitations = Array.from(new Set([...priorLimitations, ...details.limitations]));
    if (generatedSplit) {
      generatedSplit = prepareGeneratedPlans(generatedSplit, {
        unit: effUnit,
        bodyweightKg,
        experience: experienceLevel,
        ageYears: age,
        equipment: equipmentChoice,
        exclusions: priorExclusions,
        limitations: allLimitations,
      });
      // Offer exactly the days the user will train (a 2-day user was
      // being offered 3 full-body workouts).
      generatedSplit = limitPlansToDays(generatedSplit, daysPerWeek);
      // UI-1b-02: stamp the real creation instant on every generated
      // plan. The split templates carry a placeholder createdAt
      // ('2026-01-01'); landed verbatim in state it backdates the
      // plan by months, and cold-start scoring (weekly review,
      // adherence, coach check-in) then treats pre-account days as
      // missed sessions.
      const generatedAt = new Date().toISOString();
      generatedSplit = generatedSplit.map((plan) => ({ ...plan, createdAt: generatedAt }));
    }

    // FUNC-23: staged, not committed — see pendingCommit above. The
    // summary and the details back-nav read this staged copy.
    const pendingTrainingProfile = {
      goal: primaryGoal,
      experience: experienceLevel,
      daysPerWeek: daysPerWeek,
      preferredDurationMin: 45,
      equipment: equipmentChoice,
      activityLevel: activityChoice,
      preferredSplit: preferredSplit,
      // PRESERVE prior exclusions/limitations — overwriting them here
      // silently re-prescribed exercises the user had flagged as painful.
      dislikedExercises: priorExclusions,
      injuriesOrLimitations: allLimitations,
      coachingStyle: 'balanced' as const,
    };

    // Preserve the athlete's existing plans/targets when re-onboarding after
    // a logout — only offer generated ones for a truly fresh profile.
    // NEVER auto-add plans: the user must explicitly accept on the plan_offer screen.
    const { plannedWorkouts: existingPlans, macroGoals: existingGoals } = useStore.getState();
    if (!existingPlans || existingPlans.length === 0) {
      setPendingPlans(generatedSplit);
      setPendingSchedule(buildDefaultWeeklySchedule(generatedSplit, daysPerWeek));
    } else {
      // User already has plans — skip the offer, complete directly.
      setPendingPlans(null);
      setPendingSchedule(null);
    }
    // Task 1.1: seed the recommended targets ONLY from stats the user
    // actually entered. On the explicit-skip path macroGoals stay
    // unset — every surface then shows the "set your weight" prompt
    // (and Fuel's first-visit prompt offers the second chance) instead
    // of a number computed from placeholders.
    // FUNC-23: the calculated target is STAGED with the profile, not
    // written here. Writing it now ran setMacroGoals' minor clamp
    // against the still-null stored profile (no clamp — the plan
    // offer displayed a minor's unclamped target) and persisted it
    // even if the flow was abandoned, after which the existingGoals
    // check above blocked recalculation on retry. Staged, an
    // abandoned attempt leaves existingGoals untouched, so a retry
    // recomputes from the fresh inputs. A pre-existing target is
    // still preserved: pendingMacroGoals stays null and apply writes
    // nothing over it.
    const pendingMacroGoals =
      !existingGoals && details.bodyStats
        ? calculateRecommendedMacroGoals(
            bodyweightKg,
            primaryGoal,
            details.gender,
            effHeightCm,
            age,
            activityChoice
          )
        : null;

    // Baseline bodyweight is written exactly once, with the stable id
    // `initial_bw_<profileId>`, by setProfile's backfill at apply time.
    // Do NOT add a second entry here (previously caused duplicate log
    // entries). The logged-out latch likewise clears inside
    // setProfile at apply time — clearing it here (the old code) was
    // one more persisted side effect of a flow the user might abandon.

    // Stage the WHOLE commit — profile, goals, mode, training
    // profile, macro goals — applied together on the
    // summary's Continue/Edit (applyPendingProfile).
    setPendingCommit(
      stageOnboardingCommit({
        profile: profileData,
        goals: finalGoals,
        userMode: experienceLevel,
        trainingProfile: pendingTrainingProfile,
        macroGoals: pendingMacroGoals,
      })
    );

    setSavedFirstName(nameToSave.split(' ')[0] || '');

    // If we generated plans, ask the user BEFORE adding them.
    // If they already had plans, skip the offer and go to the summary —
    // the commit still applies on the summary's Continue, never here,
    // or the summary would never paint (live-fix L1).
    // Note: use generatedSplit directly — setPendingPlans hasn't applied yet.
    const hasNewPlans = !existingPlans || existingPlans.length === 0;
    if (hasNewPlans && generatedSplit && generatedSplit.length > 0) {
      setCurrentScreen('plan_offer');
    } else {
      setCurrentScreen('summary');
    }
  };

  const completeOnboarding = () => {
    // Live-fix L1: the profile was staged, not applied, so the summary
    // could render (applying it earlier unmounts Onboarding via the
    // page.tsx gate). Apply it here, on the summary's Continue.
    applyPendingProfile();
    // §25: the flow is done — the resume point must not greet the
    // next fresh start (e.g. after a logout) mid-flow.
    try {
      window.localStorage.removeItem(ONBOARDING_PROGRESS_KEY);
    } catch {}
    // pendingPlans was nulled at Accept/Decline, so judge the toast by
    // what actually landed in the store: plans added → Training Ready.
    const plansAdded = (useStore.getState().plannedWorkouts?.length ?? 0) > 0;
    toast.success(savedFirstName ? t('toast.welcome', { name: savedFirstName }) : t('toast.welcomeNoName'), plansAdded ? t('toast.titleTrainingReady') : t('toast.titleAllSet'));
    try {
      navigate('home', { clearHistory: true });
    } catch {}
  };

  // Summary edit link (FND-05): apply the staged profile, finish
  // onboarding, and land on You → Settings, scrolled to the Training
  // Preferences section. The button label names that real destination.
  const handleSummaryEdit = () => {
    applyPendingProfile();
    toast.success(savedFirstName ? t('toast.welcome', { name: savedFirstName }) : t('toast.welcomeNoName'), t('toast.titleAllSet'));
    try {
      sessionStorage.setItem('ascend_settings_section', 'training');
    } catch {}
    try {
      navigate('settings', { clearHistory: true });
    } catch {}
  };

  const applyProfileWithAgeGuards = (profileData: any) => {
    setProfile(profileData);
    // Minors: creatine tracking starts disabled (not recommended under
    // 18). The Meals row, habit matrix and daily objectives also gate
    // on age, so this is belt-and-braces at the config level.
    if (typeof profileData?.age === 'number' && profileData.age < 18) {
      setCreatineConfig({ enabled: false });
    }
  };

  const applyPendingProfile = () => {
    // FUNC-23: land the whole staged commit here — training
    // profile, profile (with its age guards), macro goals, goals,
    // and user mode. See applyOnboardingCommit for why the
    // order is load-bearing. Until this runs, none of it is in the
    // store, so abandoning the flow persists nothing goal-related.
    if (pendingCommit) {
      applyOnboardingCommit(pendingCommit, {
        applyProfile: applyProfileWithAgeGuards,
        setTrainingProfile,
        setMacroGoals,
        setGoals,
        setUserMode,
      });
      setPendingCommit(null);
    }
    // Accepted plans land WITH the profile, never before it (see the
    // acceptedPlans state comment): writing them while the profile was
    // still staged tripped the history fork mid-onboarding.
    if (acceptedPlans && acceptedPlans.length > 0) {
      setPlannedWorkouts(acceptedPlans);
      if (acceptedSchedule) {
        setWeeklySchedule(acceptedSchedule);
      }
    }
    setAcceptedPlans(null);
    setAcceptedSchedule(null);
  };

  const handleAcceptPlans = () => {
    // NOTE (live-fix L1): do NOT apply the staged profile here. setProfile
    // unmounts Onboarding via the page.tsx gate (profile presence), so
    // applying it would skip the summary screen entirely — the summary
    // renders only because the profile stays staged until its Continue.
    // The accepted plans stay staged too (acceptedPlans): writing them
    // into the store here tripped the history fork mid-onboarding,
    // because the fork gate counts plannedWorkouts while the profile
    // is still null. applyPendingProfile lands them with the profile.
    if (pendingPlans && pendingPlans.length > 0) {
      setAcceptedPlans(pendingPlans);
      setAcceptedSchedule(pendingSchedule);
    }
    setPendingPlans(null);
    setPendingSchedule(null);
    setCurrentScreen('summary');
  };

  const handleDeclinePlans = () => {
    // Same staging rule as Accept (live-fix L1): profile applies on the
    // summary's Continue/Edit, not here, or the summary never paints.
    setPendingPlans(null);
    setPendingSchedule(null);
    setCurrentScreen('summary');
  };

  const handleRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // F12 (audit): pre-read cap, same rationale as SettingsView's
    // restore — the parser's 50 MB cap only runs after the read.
    if (file.size > MAX_BACKUP_IMPORT_BYTES) {
      toast.error(t('vault.tooLargeMsg'), t('vault.tooLargeTitle'));
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        // REL-11: confirm the overwrite (date + counts) first.
        // importFullBackupJSON restores side data (barcodes/photos)
        // itself and rolls back on quota failure, so no separate
        // side-data call is needed on this path.
        setPendingRestore({
          kind: 'file',
          text,
          summary: summarizeBackupForRestore(JSON.parse(text)),
        });
      } catch {
        toast.error(t('toast.backupParseFailed'), t('toast.titleFileError'));
      } finally {
        // Reset so re-selecting the same file fires onChange again.
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    };
    // FUNC-56: a read failure (revoked permission, vanished file)
    // previously had no handler at all — silent no-op.
    reader.onerror = () => {
      toast.error(t('toast.backupParseFailed'), t('toast.titleFileError'));
      if (fileInputRef.current) fileInputRef.current.value = '';
    };
    reader.readAsText(file);
  };

  // REL-11: the confirmed restore (overwrite dialog accepted).
  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    const pending = pendingRestore;
    setPendingRestore(null);
    try {
      // FUNC-74: follower-tab restore must take over first, or the
      // leader tab overwrites the restored blob.
      const { ensureImportWillPersist } = await import('@/lib/delete-persist-guard');
      if (!(await ensureImportWillPersist())) {
        toast.error(t('vault.importNotSavedMsg'), t('vault.importNotSavedTitle'));
        return;
      }
      if (pending.kind === 'snapshot') {
        // FUNC-56: a rejected restore used to be a silent no-op.
        let ok = false;
        try {
          ok = importAllData(backupSnapshot);
        } catch {
          ok = false;
        }
        if (ok && getLastImportPhotosPersistFailed()) {
          toast.error(t('vault.sideRestoreMsg'), t('vault.sideRestoreTitle'));
        } else if (ok) {
          toast.success(t('toast.profileRestored'), t('toast.titleRestored'));
        } else {
          toast.error(t('toast.invalidBackup'), t('toast.titleRestoreError'));
        }
        return;
      }
      const { importFullBackupJSON } = await import('@/lib/storage');
      const success = importFullBackupJSON(pending.text ?? '');
      if (success) {
        toast.success(t('toast.backupRestored'), t('toast.titleBackupRestored'));
        window.location.reload();
      } else {
        toast.error(t('toast.invalidBackup'), t('toast.titleRestoreError'));
      }
    } catch {
      toast.error(t('toast.backupParseFailed'), t('toast.titleFileError'));
    }
  };

  // If restoring account from OAuth callback
  if (isRestoringAccount) {
    return (
      <div className="min-h-screen w-full bg-bg-primary text-text-primary flex flex-col items-center justify-center p-8 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-bg-card border border-border flex items-center justify-center shadow-xl">
          <Loader2 className="w-7 h-7 text-accent animate-spin" />
        </div>
        <div className="space-y-1">
          {/* FE-07 (audit-3): theme token, not text-white — on the
              light background the hardcoded white heading was
              invisible; copy is localized like the rest of onboarding. */}
          <h2 className="text-xl font-bold text-text-primary tracking-tight">
            {t('onboarding.restoringTitle')}
          </h2>
          <p className="text-xs text-text-muted max-w-xs">
            {t('onboarding.restoringBody')}
          </p>
        </div>
      </div>
    );
  }

  // Hidden file input for local JSON restore
  const hiddenFileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept=".json,application/json"
      aria-label={t('settings.importAria')}
      className="hidden"
      onChange={handleRestoreFile}
    />
  );

  // ── SCREEN 1: SPLASH SCREEN ──────────────────────────────────────────────
  if (currentScreen === 'splash') {
    return (
      <SplashScreen
        onContinue={() => {
          setCurrentScreen('welcome');
        }}
      />
    );
  }

  // ── SCREEN 2: WELCOME SCREEN ─────────────────────────────────────────────
  if (currentScreen === 'welcome') {
    return (
      <>
        {hiddenFileInput}
        <WelcomeScreen
          onGetStarted={() => {
            setAuthOrigin('welcome');
            setCurrentScreen('create_account');
          }}
          onLogin={() => {
            setCurrentScreen('login');
          }}
          onContinueAsGuest={() => {
            // Audit-3 FE-21: guests are no longer pre-named 'Athlete' —
            // the details form asks for their real name like everyone else.
            setAuthOrigin('welcome');
            setCurrentScreen('goals');
          }}
          backupFound={Boolean(backupSnapshot)}
          onRestoreBackup={() => {
            if (backupSnapshot) {
              // REL-11: confirm before replacing current data.
              setPendingRestore({
                kind: 'snapshot',
                summary: summarizeBackupForRestore(backupSnapshot),
              });
            } else {
              fileInputRef.current?.click();
            }
          }}
        />
        {pendingRestore && (
          <ConfirmationModal
            isOpen
            onClose={() => setPendingRestore(null)}
            onConfirm={handleConfirmRestore}
            title={t('vault.restoreConfirmTitle')}
            message={t(
              pendingRestore.summary.exportedDate
                ? 'vault.restoreConfirmMsgOnboarding'
                : 'vault.restoreConfirmMsgOnboardingNoDate',
              {
                date: pendingRestore.summary.exportedDate ?? '',
                workouts: pendingRestore.summary.workouts,
                meals: pendingRestore.summary.meals,
                prs: pendingRestore.summary.prs,
                photos: pendingRestore.summary.progressPhotos,
              },
            )}
            confirmText={t('vault.restoreConfirmAction')}
            cancelText={t('common.cancel')}
            variant="warning"
            icon="alert"
          />
        )}
      </>
    );
  }

  // ── SCREEN 3: CREATE ACCOUNT ─────────────────────────────────────────────
  if (currentScreen === 'create_account') {
    return (
      <CreateAccountScreen
        onBack={() => setCurrentScreen('welcome')}
        onSuccess={(name, email) => {
          setAthleteName(name);
          setAthleteEmail(email);
          setAuthOrigin('create_account');
          setCurrentScreen('goals');
        }}
        onNavigateToLogin={() => setCurrentScreen('login')}
      />
    );
  }

  // ── SCREEN 4: LOGIN ──────────────────────────────────────────────────────
  if (currentScreen === 'login') {
    return (
      <LoginScreen
        onBack={() => setCurrentScreen('welcome')}
        onSuccess={() => {
          // If login succeeds and user has profile, state will auto-route to Home
          if (!useStore.getState().profile) {
            setCurrentScreen('goals');
          }
        }}
        onNavigateToSignup={() => setCurrentScreen('create_account')}
      />
    );
  }

  // ── SCREEN 5: FITNESS GOALS (Step 1 of 3) ─────────────────────────────────
  if (currentScreen === 'goals') {
    return (
      <FitnessGoalsScreen
        selectedGoals={selectedGoals}
        onToggleGoal={handleToggleGoal}
        onContinue={() => {
          if (!canContinueFromGoalStep(selectedGoals)) {
            toast.error(t('toast.chooseGoal'), t('toast.titleGoalRequired'));
            return;
          }
          setCurrentScreen('details');
        }}
        onSkip={() => {
          setSelectedGoals(['general_fitness']);
          toast.info(t('toast.defaultGoalSet'), t('toast.titleGoalSet'));
          setCurrentScreen('details');
        }}
        onBack={() => {
          if (authOrigin === 'create_account') {
            setCurrentScreen('create_account');
          } else {
            setCurrentScreen('welcome');
          }
        }}
      />
    );
  }

  // ── DETAILS-LITE (Step 2 of 2) ───────────────────────────────────────────
  // Simplified onboarding: name, gender, date of birth, weight/height
  // (Task 1.1 — asked here because the food target derives from them;
  // skippable only explicitly), and the optional injury dropdown.
  // Experience, schedule, equipment, activity, and diet are NOT asked
  // here — they keep the state defaults below and are asked later,
  // contextually: experience / equipment / days at the first plan
  // build, activity / diet on the first Fuel visit. The old
  // experience/schedule screens still exist as components but are no
  // longer forward steps.
  if (currentScreen === 'details') {
    const entered = detailsBodyStats && detailsBodyStats !== 'skipped' ? detailsBodyStats : null;
    return (
      <PersonalDetailsScreen
        initialName={athleteName}
        initialGender={detailsGender}
        initialDob={dob}
        // FUNC-23: limitations from a completed-but-unapplied
        // calibration live in the staged commit now, not the store —
        // backing into details from the plan offer must not lose them.
        initialLimitations={
          pendingCommit?.trainingProfile.injuriesOrLimitations ||
          trainingProfile?.injuriesOrLimitations ||
          []
        }
        initialUnit={entered?.unit ?? 'kg'}
        initialWeight={
          entered
            ? String(
                Math.round(
                  (entered.unit === 'lbs' ? kgToLbs(entered.bodyweightKg) : entered.bodyweightKg) * 10
                ) / 10
              )
            : ''
        }
        initialHeight={
          entered
            ? String(Math.round((entered.unit === 'lbs' ? entered.heightCm / 2.54 : entered.heightCm) * 10) / 10)
            : ''
        }
        initialBodyStatsSkipped={detailsBodyStats === 'skipped'}
        onContinue={handleFinishCalibration}
        onBack={() => setCurrentScreen('goals')}
        loading={isFinishing}
      />
    );
  }

  // ── SCREEN 9: PLAN OFFER — ask BEFORE adding any generated plans ──────────
  if (currentScreen === 'plan_offer') {
    const planCount = pendingPlans?.length || 0;
    const planNames = (pendingPlans || []).slice(0, 4).map((p: any) => p.name || 'Workout').join(', ');
    // FUNC-23: the food-target card shows the STAGED target (or the
    // pre-existing one being preserved) run through the same minor
    // clamp the store applies at final apply, against the staged
    // profile and the staged activity level — a minor sees the
    // maintenance target they will actually get, never an unclamped
    // deficit/surplus.
    const planOfferMacroGoals = onboardingPlanOfferMacroGoals({
      staged: pendingCommit?.macroGoals,
      existing: currentMacroGoals,
      profile: pendingProfile,
      activityLevel:
        pendingCommit?.trainingProfile.activityLevel ?? trainingProfile?.activityLevel,
    });
    return (
      <div className="min-h-screen w-full bg-bg-primary text-text-primary flex flex-col justify-between pb-8 animate-fade-in">
        <StepProgressBar currentStep={2} totalSteps={2} onBack={() => setCurrentScreen('details')} />
        <div className="w-full max-w-md mx-auto px-6 py-2 my-auto space-y-6">
          <div className="text-left space-y-1">
            <h1 className="page-title">
              {t('onboarding.planOfferTitle')}
            </h1>
            <p className="text-sm text-text-primary/70">
              {t(planCount === 1 ? 'onboarding.planOfferBodyOne' : 'onboarding.planOfferBodyMany', {
                count: planCount,
                namesPart: planNames ? ` (${planNames}${planCount > 4 ? ', …' : ''})` : '',
              })}
            </p>
          </div>
          {/* Preview what's inside — never ask for blind acceptance. */}
          {(pendingPlans || []).length > 0 && (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {(pendingPlans || []).map((plan: any, i: number) => {
                const exNames = (plan.exercises || []).map((e: any) => e.name);
                const estMin = estimateSessionMinutes(plan);
                return (
                  <div key={plan.id || i} className="bg-bg-card border border-border rounded-2xl px-4 py-3 shadow-2xs">
                    <p className="text-sm font-bold">
                      {plan.name} <span className="text-text-muted font-medium">· ~{estMin} min · {exNames.length} exercises</span>
                    </p>
                    <p className="text-xs text-text-muted mt-1 leading-relaxed">
                      {exNames.slice(0, 6).join(' · ')}{exNames.length > 6 ? ` · +${exNames.length - 6} more` : ''}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
          {/* Your daily food target — explained, never set silently.
              A fat-loss user previously got a lower number with no
              idea why; a diabetic got no safety framing at all.
              Task 1.1: the card renders only when real targets exist
              (seeded from entered stats, or the user's own stored
              goals). When the user skipped weight/height there is NO
              number to show — an honest prompt takes its place. */}
          {planOfferMacroGoals && planOfferMacroGoals.maintenanceCalories ? (
            <div className="bg-bg-card border border-border rounded-2xl px-4 py-3 shadow-2xs space-y-1">
              <p className="text-sm font-bold">{t('onboarding.foodTargetTitle', { calories: formatNumber(planOfferMacroGoals.calories) })}</p>
              <p className="text-xs text-text-primary/70 leading-relaxed">
                {t('onboarding.foodTargetBurn', { maintenance: formatNumber(planOfferMacroGoals.maintenanceCalories) })}
                {typeof planOfferMacroGoals.calorieDelta === 'number' && planOfferMacroGoals.calorieDelta < 0
                  ? ` ${t('onboarding.foodTargetDeficit', { delta: Math.abs(planOfferMacroGoals.calorieDelta) })}`
                  : typeof planOfferMacroGoals.calorieDelta === 'number' && planOfferMacroGoals.calorieDelta > 0
                    ? ` ${t('onboarding.foodTargetSurplus', { delta: planOfferMacroGoals.calorieDelta })}`
                    : ` ${t('onboarding.foodTargetMaintain')}`}{' '}
                {t('onboarding.foodTargetMacros', { protein: planOfferMacroGoals.proteinG, carbs: planOfferMacroGoals.carbsG ?? 0, fat: planOfferMacroGoals.fatG ?? 0 })}{' '}
                {t('onboarding.foodTargetEstimateNote')}{' '}
                {t('onboarding.foodTargetChangeNote')}{' '}
                {t('onboarding.foodTargetDiabetesCaution')}
              </p>
            </div>
          ) : planOfferMacroGoals ? null : (
            <div className="bg-bg-card border border-border rounded-2xl px-4 py-3 shadow-2xs space-y-2">
              <p className="text-sm font-bold">{t('onboarding.foodTargetMissingTitle')}</p>
              <p className="text-xs text-text-primary/70 leading-relaxed">
                {t('onboarding.foodTargetMissingBody')}
              </p>
              <button
                type="button"
                onClick={() => setCurrentScreen('details')}
                className="text-xs font-bold text-accent-text hover:underline min-h-[44px] inline-flex items-center cursor-pointer"
              >
                {t('onboarding.foodTargetMissingCta')}
              </button>
            </div>
          )}
          <div className="space-y-3">
            <button
              type="button"
              onClick={handleAcceptPlans}
              className="w-full py-4 px-6 rounded-2xl bg-text-primary text-bg-primary font-bold text-base active:scale-[0.98] transition-transform"
            >
              {t('onboarding.acceptPlan')}
            </button>
            <button
              type="button"
              onClick={handleDeclinePlans}
              className="w-full py-4 px-6 rounded-2xl bg-bg-card border-2 border-border text-text-primary font-bold text-base active:scale-[0.98] transition-transform"
            >
              {t('onboarding.declinePlan')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── SUMMARY SCREEN (UX redesign Stage 7) ─────────────────────────────────
  // Shown after the plan offer (or directly after details when no plan was
  // generated) and before the tabs. Rows restate stored choices only.
  if (currentScreen === 'summary') {
    // Live-fix L1: the store profile is NOT applied yet at this point
    // (it applies on Continue/Edit), so goal/diet read from the staged
    // pendingProfile first — otherwise the summary would restate stale
    // or default values. FUNC-23: level/days/injuries likewise read
    // the STAGED training profile first; the store copy is still the
    // previous profile's until final apply.
    const summaryTrainingProfile = pendingCommit?.trainingProfile ?? trainingProfile;
    const summaryGoal = resolvePrimaryGoal(pendingProfile?.goals ?? profile?.goals);
    // Final-cert J1.3: the GOAL line must list ALL selected goals —
    // Profile lists every one, but the summary showed only the primary
    // (resolvePrimaryGoal), silently dropping the second goal the user
    // picked. Fall back to the primary label only when no list exists.
    // FUNC-56: filter unknown goal strings — ATHLETE_GOAL_CONFIGS[g]
    // on an unrecognized legacy/imported goal crashed this screen.
    const summaryGoals: AthleteGoal[] = knownAthleteGoals(
      pendingProfile?.goals ?? profile?.goals ?? []
    );
    const summaryGoalLabel =
      summaryGoals.length > 0
        ? summaryGoals.map((g) => ATHLETE_GOAL_CONFIGS[g].label).join(', ')
        : ATHLETE_GOAL_CONFIGS[summaryGoal].label;
    const summaryLevelKey =
      summaryTrainingProfile?.experience === 'advanced'
        ? 'settings.modeAdvanced'
        : summaryTrainingProfile?.experience === 'intermediate'
          ? 'settings.modeIntermediate'
          : 'settings.modeBeginner';
    const summaryDiet = pendingProfile?.dietPreference ?? profile?.dietPreference ?? 'non_vegetarian';
    // P4-P1D (Batch 17): an unanswered diet reads "Not asked yet",
    // never the seeded 'Non-vegetarian (default)' — the summary
    // must not present a diet nobody chose.
    const summaryDietUnknown =
      resolveDietForSuggestions(pendingProfile ?? profile) === 'unknown';
    const summaryDietKey = summaryDietUnknown
      ? 'onboarding.summaryDietNotAsked'
      : summaryDiet === 'vegetarian'
        ? 'settings.dietVegetarian'
        : summaryDiet === 'eggitarian'
          ? 'settings.dietEggetarian'
          : summaryDiet === 'vegan'
            ? 'settings.dietVegan'
            : 'settings.dietNonVegetarian';
    return (
      <SummaryScreen
        goal={summaryGoalLabel}
        level={t(summaryLevelKey)}
        daysPerWeek={summaryTrainingProfile?.daysPerWeek ?? 4}
        diet={t(summaryDietKey)}
        injuries={summaryTrainingProfile?.injuriesOrLimitations ?? []}
        // Open-items UX F-01: in the simplified flow, level / days /
        // diet are seeded defaults (ONBOARDING_DEFAULTS), never asked —
        // the summary must say so instead of restating them as choices.
        defaulted={{ level: true, days: true, diet: !summaryDietUnknown }}
        onContinue={completeOnboarding}
        onEdit={handleSummaryEdit}
      />
    );
  }

  return null;
}
