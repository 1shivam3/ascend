'use client';

import { useState, useEffect, useRef } from 'react';
import { useModalA11y } from '@/lib/use-modal-a11y';
import { Home, TrendingUp, UtensilsCrossed, User } from 'lucide-react';
import TrainIcon from '@/components/icons/TrainIcon';
import dynamic from 'next/dynamic';
import { useStore } from '@/lib/store';
import { useShallow } from 'zustand/react/shallow';
import { applyTextScale } from '@/lib/text-scale';
import { resolveAccentVariant, accentVariantToCssVars, applyAccentVars, cacheAccentVarsForBoot } from '@/lib/accent-themes';
import { useSupabaseSync } from '@/lib/supabase/useSupabaseSync';
import SheetSkeleton from '@/components/SheetSkeleton';
import { calculateAgeFromDob, isValidDob } from '@/lib/age';
import { hasRetainedHistory, retainedHistoryCounts } from '@/lib/history-fork';
import { requestPersistentStorage } from '@/lib/backup-nudge';
import AppShell from '@/components/AppShell';
import SegmentedControl from '@/components/ui/SegmentedControl';

import LoadingState from '@/components/LoadingState';
import ErrorState from '@/components/ErrorState';
import OfflineState from '@/components/OfflineState';

import HomePage from '@/components/HomePage';
import TabSkeleton from '@/components/TabSkeleton';
import TabGuardBanner from '@/components/ui/TabGuardBanner';
import PersistHealthBanner from '@/components/ui/PersistHealthBanner';
import SyncErrorBanner from '@/components/SyncErrorBanner';

// Non-home tabs are code-split: on a 2 GB phone the old single chunk
// (~1.1 MB) paid the full parse cost for screens the user may never
// open. Home stays static for first paint; the rest load on first tap
// with the tab skeleton as fallback.
const ProgressPage = dynamic(() => import('@/components/ProgressPage'), {
  ssr: false,
  loading: () => <TabSkeleton />,
});
const WorkoutPage = dynamic(() => import('@/components/WorkoutPage'), {
  ssr: false,
  loading: () => <TabSkeleton />,
});
const MealsPage = dynamic(() => import('@/components/MealsPage'), {
  ssr: false,
  loading: () => <TabSkeleton />,
});
const ProfileView = dynamic(() => import('@/components/ProfileView'), {
  ssr: false,
  loading: () => <TabSkeleton />,
});
const SettingsView = dynamic(() => import('@/components/SettingsView'), {
  ssr: false,
  loading: () => <TabSkeleton />,
});

const ImportProgramModal = dynamic(() => import('@/components/ImportProgramModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
// PERF-7: onboarding (incl. its auth screens), the history fork and
// the merge-choice modal are first-run / sign-in surfaces — a
// returning athlete's cold start must not parse them. Shell stays
// up while the chunk loads instead of a blank frame.
const OnboardingScreen = dynamic(() => import('@/components/Onboarding'), {
  ssr: false,
  loading: () => <AppShell />,
});
const HistoryForkScreen = dynamic(() => import('@/components/HistoryForkScreen'), {
  ssr: false,
  loading: () => <AppShell />,
});
const MergeChoiceModal = dynamic(() => import('@/components/MergeChoiceModal'), {
  ssr: false,
  loading: () => <SheetSkeleton />,
});
import { decodeProgramFromHash, DecodedProgram } from '@/lib/program-sharing';
import { PlannedWorkout } from '@/lib/types';
import { useAppNavigation, TabId } from '@/lib/navigation';
import { useTranslation, useLanguageReady } from '@/lib/i18n';
import { useToast } from '@/components/ui/Toast';
import type { StringKey } from '@/lib/i18n/en';

const tabs = [
  { id: 'home', labelKey: 'nav.today', icon: Home, target: 'home' },
  // U3 (bug program Phase 5): Train uses the redrawn front-on
  // barbell (components/icons/TrainIcon) — lucide's diagonal
  // Dumbbell collapsed into a blob at tab-bar size.
  { id: 'workout', labelKey: 'nav.train', icon: TrainIcon, target: 'workout' },
  { id: 'progress', labelKey: 'nav.progress', icon: TrendingUp, target: 'progress' },
  { id: 'meals', labelKey: 'nav.fuel', icon: UtensilsCrossed, target: 'meals' },
  // UX redesign Stage 2: "You" is a PRESENTATION grouping over the
  // profile/settings TabIds — routes and TabIds do not change. Tapping
  // You lands on Profile; the segmented bar above the view switches
  // between Profile and Settings.
  { id: 'you', labelKey: 'nav.you', icon: User, target: 'profile' },
] as const;

export default function AppPage() {
  const {
    activeTab,
    progressInitialTab,
    navigate,
    registerBackHandler,
  } = useAppNavigation();

  const { t, language } = useTranslation();
  const toast = useToast();
  // PERF-2: the Hindi dictionary is lazy-loaded. Hold the splash for a
  // stored Hindi preference until that load settles, so a cold start in
  // Hindi paints Hindi — never an English flash that flips afterwards.
  const languageReady = useLanguageReady(language);
  // P2-U5: MergeChoiceModal used to mount unconditionally (its chunk
  // loaded on every cold start) and self-gate. Mounting it only when
  // a choice is actually pending lets its dynamic loading skeleton
  // show without ever painting over a normal cold start. The hook
  // shell is already in the initial bundle via SyncErrorBanner, and
  // guests still never load the sync engine (session-evidence gate
  // inside the hook).
  const { user: syncUser, pendingMergeChoice } = useSupabaseSync();
  const mergeChoiceHost =
    syncUser && pendingMergeChoice ? <MergeChoiceModal /> : null;

  const [sharedProgram, setSharedProgram] = useState<DecodedProgram | null>(null);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [pendingStartPlan, setPendingStartPlan] = useState<PlannedWorkout | null>(null);
  const { profile, theme, themeMode, applySystemTheme, _hasHydrated, activeWorkoutDraft, uiPreferences, workouts, meals, plannedWorkouts, prs, bodyMetrics, prTargets, macroGoals } = useStore(
    useShallow((s) => ({
      profile: s.profile,
      theme: s.theme,
      themeMode: s.themeMode,
      applySystemTheme: s.applySystemTheme,
      _hasHydrated: s._hasHydrated,
      activeWorkoutDraft: s.activeWorkoutDraft,
      uiPreferences: s.uiPreferences,
      workouts: s.workouts,
      meals: s.meals,
      plannedWorkouts: s.plannedWorkouts,
      prs: s.prs,
      bodyMetrics: s.bodyMetrics,
      prTargets: s.prTargets,
      macroGoals: s.macroGoals,
    })),
  );
  // FND-06: the fork decision lives only for this session — closing
  // the app undecided re-shows the fork, which is the safe default.
  const [forkResolved, setForkResolved] = useState(false);
  const [startFreshError, setStartFreshError] = useState<string | null>(null);

  // True zustand-persist hydration (distinct from the _hasHydrated splash
  // fallback, which can fire before the persisted state is merged). Theme
  // effects must wait for this, otherwise a slow rehydration lets the
  // device-theme sync overwrite the athlete's saved theme with the OS theme.
  const [persistHydrated, setPersistHydrated] = useState(
    () => typeof window !== 'undefined' && useStore.persist.hasHydrated()
  );
  useEffect(() => {
    if (useStore.persist.hasHydrated()) {
      setPersistHydrated(true);
      return;
    }
    const unsub = useStore.persist.onFinishHydration(() => setPersistHydrated(true));
    return unsub;
  }, []);

  // Task 2.4: ask the browser to exempt this origin from automatic
  // storage eviction — guest history lives only in local storage.
  // Best-effort: unsupported or denied changes nothing.
  useEffect(() => {
    void requestPersistentStorage();
  }, []);

  // Birthday refresh: a stored date of birth ages the profile once a
  // year, on the birthday itself. Stored `age` goes stale otherwise —
  // every consumer (macros, minor gates, training loads) reads
  // profile.age, so recompute it from DOB after hydration and whenever
  // the stored DOB changes. Runs only when the computed age differs,
  // so it never loops; profiles without a DOB are untouched (their
  // typed age keeps working exactly as before).
  useEffect(() => {
    if (typeof window === 'undefined' || !_hasHydrated || !persistHydrated) return;
    const state = useStore.getState();
    const prof = state.profile;
    const dob = prof?.dateOfBirth;
    if (!prof || !dob || !isValidDob(dob)) return;
    const computed = calculateAgeFromDob(dob);
    if (computed !== null && prof.age !== computed) {
      state.setProfile({ ...prof, age: computed });
    }
  }, [_hasHydrated, persistHydrated, profile?.dateOfBirth]);

  // §35: device-theme following happens ONLY in 'system' mode, and
  // the follow write (applySystemTheme) updates the resolved
  // runtime theme — the stored themeMode is never overwritten.
  useEffect(() => {
    if (typeof window === 'undefined' || !_hasHydrated || !persistHydrated) return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    if (themeMode === 'system') {
      const deviceTheme = mediaQuery.matches ? 'dark' : 'light';
      if (theme !== deviceTheme) {
        applySystemTheme(deviceTheme);
      }
    }

    const handleDeviceChange = (e: MediaQueryListEvent) => {
      const storeState = useStore.getState();
      if (storeState.themeMode === 'system') {
        storeState.applySystemTheme(e.matches ? 'dark' : 'light');
      }
    };

    mediaQuery.addEventListener('change', handleDeviceChange);
    return () => mediaQuery.removeEventListener('change', handleDeviceChange);
  }, [_hasHydrated, persistHydrated, themeMode, theme, applySystemTheme]);

  // Listen for shared program links (#plan=...) in URL
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const checkHash = () => {
      const hash = window.location.hash;
      if (hash && (hash.includes('plan=') || hash.startsWith('#v1_'))) {
        const decoded = decodeProgramFromHash(hash);
        // FUNC-67: strip the hash either way — a corrupt link used
        // to fail silently and leave the dead hash in the URL.
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        if (decoded) {
          setSharedProgram(decoded);
          setIsImportModalOpen(true);
        } else {
          toast.error(t('share.invalidLinkMsg'), t('share.invalidLinkTitle'));
        }
      }
    };

    checkHash();
    // P3-H1: consume/refuse any auth-callback material in the
    // landing URL (?code= exchanged only with a fresh sign-in
    // intent; implicit #access_token stripped and refused) before
    // it can linger in history or analytics. Dynamic import keeps
    // supabase-js out of the guest bundle.
    // Batch 17 P4-H1E: a refused/failed sign-in link surfaces
    // honestly with a resend path (open sign-in on this device),
    // instead of dying as a console warning. The callback module
    // broadcasts + records a one-shot notice; consume it once.
    const showAuthLinkRefused = () => {
      toast.showToast('error', t('auth.linkExpiredMsg'), t('auth.linkExpiredTitle'), 10000, {
        label: t('auth.linkResendAction'),
        onAction: () => navigate('settings'),
      });
    };
    const onAuthLinkRefused = () => {
      void import('@/lib/auth-callback')
        .then((m) => {
          if (m.consumeAuthLinkRefusedNotice()) showAuthLinkRefused();
        })
        .catch(() => {});
    };
    window.addEventListener('ascend:auth-link-refused', onAuthLinkRefused);
    void import('@/lib/auth-callback')
      .then(async (m) => {
        await m.handleWebAuthCallback();
        if (m.consumeAuthLinkRefusedNotice()) showAuthLinkRefused();
      })
      .catch(() => { /* callback handling must never break boot */ });
    // AND-18: native App Links arrive via appUrlOpen, not the URL
    // bar — forward their #plan= hash into the listener above.
    void import('@/lib/native-auth')
      .then((m) => m.registerAppLinkListener())
      .catch(() => { /* web / plugin absent: hash links still work */ });
    window.addEventListener('hashchange', checkHash);
    return () => {
      window.removeEventListener('hashchange', checkHash);
      window.removeEventListener('ascend:auth-link-refused', onAuthLinkRefused);
    };
  }, [toast, t, navigate]);

  // Listen for service worker push notification clicks
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const handleSWMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'NAVIGATE_TAB' && event.data.tab) {
        navigate(event.data.tab as TabId);
      }
    };

    navigator.serviceWorker.addEventListener('message', handleSWMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSWMessage);
  }, [navigate]);

  const handleStartSharedWorkout = (plan: PlannedWorkout) => {
    setPendingStartPlan(plan);
    navigate('workout');
    setTimeout(() => setPendingStartPlan(null), 800);
  };

  useEffect(() => {
    if (typeof document === 'undefined' || !_hasHydrated || !persistHydrated) return;
    const activeTheme = theme || 'dark';
    if (activeTheme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
      document.documentElement.setAttribute('data-theme', 'light');
    }
  }, [theme, _hasHydrated, persistHydrated]);

  // UX redesign Stage 6 — apply the selected accent theme (preset or custom)
  // as CSS vars on <html>. This is NOT a theme-mode pick: it never touches
  // themeMode or the light/dark class above. Re-applied when the accent
  // selection or the mode changes (every preset has light + dark variants).
  useEffect(() => {
    if (typeof document === 'undefined' || !_hasHydrated || !persistHydrated) return;
    const variant = resolveAccentVariant(
      uiPreferences?.accentTheme ?? 'vermilion',
      uiPreferences?.customAccentHex ?? null,
      theme === 'dark' ? 'dark' : 'light',
    );
    applyAccentVars(accentVariantToCssVars(variant));
    // P2-P5: cache both modes' vars for theme-init's pre-paint stamp.
    cacheAccentVarsForBoot(
      uiPreferences?.accentTheme ?? 'vermilion',
      uiPreferences?.customAccentHex ?? null,
    );
  }, [uiPreferences?.accentTheme, uiPreferences?.customAccentHex, theme, _hasHydrated, persistHydrated]);

  // SIM-P1-08: apply the saved text size on load and whenever it
  // changes in Settings. Root font-size scaling covers all rem text.
  useEffect(() => {
    if (!_hasHydrated || !persistHydrated) return;
    applyTextScale(uiPreferences?.textScale);
  }, [uiPreferences?.textScale, _hasHydrated, persistHydrated]);

  // SIM-P2-02: keep <html lang> in sync with the active language so
  // screen readers pronounce Hindi UI as Hindi, not English. (The
  // static layout hardcodes lang="en"; this runtime effect corrects it
  // once the persisted preference hydrates.)
  useEffect(() => {
    if (!_hasHydrated || !persistHydrated) return;
    document.documentElement.lang = uiPreferences?.language === 'hi' ? 'hi' : 'en';
  }, [uiPreferences?.language, _hasHydrated, persistHydrated]);

  // Dismiss root modals when Back is pressed
  useEffect(() => {
    if (!isImportModalOpen) return;
    return registerBackHandler(() => {
      setIsImportModalOpen(false);
      return true;
    }, 100);
  }, [isImportModalOpen, registerBackHandler]);

  const [mounted, setMounted] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [forcedState, setForcedState] = useState<'error' | 'loading' | 'offline' | null>(null);
  const [showOfflineModal, setShowOfflineModal] = useState(false);
  const offlineModalRef = useRef<HTMLDivElement>(null); const { dialogProps: offlineDialogProps } = useModalA11y(offlineModalRef, showOfflineModal, () => setShowOfflineModal(false));

  // Check for test/debug states in URL (?state=error | loading | offline)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const stateParam = params.get('state');
    if (stateParam === 'error' || stateParam === 'loading' || stateParam === 'offline') {
      setForcedState(stateParam);
    }
  }, []);

  useEffect(() => {
    if (!showOfflineModal) return;
    return registerBackHandler(() => {
      setShowOfflineModal(false);
      return true;
    }, 100);
  }, [showOfflineModal, registerBackHandler]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateOnlineStatus = () => {
      setIsOffline(!navigator.onLine);
    };

    updateOnlineStatus();
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);

  useEffect(() => {
    setMounted(true);
    // PERF-4: initialize background Supabase sync only with session
    // evidence (stored token / OAuth callback). Guests never
    // download the sync engine + supabase-js; sign-in actions load
    // it on demand via useSupabaseSync.
    if (typeof window !== 'undefined') {
      // P2-P3: catches on both dynamic imports — a failed chunk load
      // must not surface as an unhandled rejection. Sync retries on
      // the next action (loadSyncEngine resets its cache on failure);
      // reminders simply stay unscheduled this session.
      import('@/lib/supabase/useSupabaseSync')
        .then(({ hasStoredSupabaseSession, loadSyncEngine }) => {
          if (hasStoredSupabaseSession()) {
            loadSyncEngine().catch(() => { /* surfaced via hook error state */ });
          }
        })
        .catch(() => { /* chunk failed; next sign-in action retries */ });
      // Native-only: schedule on-device reminders — web push cannot reach
      // the Android WebView when the app is closed. No-op in browsers.
      import('@/lib/local-notifications')
        .then(({ initLocalNotifications }) => {
          initLocalNotifications();
        })
        .catch(() => { /* reminders unavailable this session */ });
    }
    // Safety fallback: if Zustand storage rehydration takes longer than 600ms, unlock
    const timer = setTimeout(() => {
      if (!useStore.getState()._hasHydrated) {
        useStore.getState().setHasHydrated(true);
      }
    }, 600);
    return () => clearTimeout(timer);
  }, []);

  // Audit phase 5, task 5.1(n): warm the code-split tab chunks during
  // idle time after first paint. The tab screens render LOCAL store
  // data only, so the multi-second skeleton on first tab tap was pure
  // chunk fetch+parse (measured ~1.7 s tap-to-content under a throttled
  // phone profile; worse on real 2 GB devices). Preloading after first
  // paint makes the first tap land on real content; the TabSkeleton
  // remains only for a tap that races the preload.
  //
  // P2-P1 / PERF-4 reopened (Batch 13c): this preload used to run
  // unconditionally — guests and users still in onboarding (!profile)
  // downloaded every tab chunk within ~3 s, and static getSupabase
  // imports in ReportAIModal/FeedbackModal dragged supabase-js
  // (244 KB raw / 63 KB gzip) into three of those tabs, negating
  // PERF-4's "guests never download the sync stack". Both halves are
  // fixed: (1) those modals now dynamic-import getSupabase on submit
  // only, so no tab chunk contains supabase-js; (2) preload is gated
  // on a profile existing — a first-run guest in onboarding downloads
  // no tab chunks at all, and a returning guest preloads only the
  // supabase-free tab chunks they actually use. Settings stays gated
  // on session evidence (its account surfaces need the sync stack).
  const hasProfile = Boolean(profile);
  useEffect(() => {
    if (typeof window === 'undefined' || !hasProfile) return;
    const preloadTabs = () => {
      const swallow = () => {};
      void import('@/components/WorkoutPage').catch(swallow);
      void import('@/components/ProgressPage').catch(swallow);
      void import('@/components/MealsPage').catch(swallow);
      void import('@/components/ProfileView').catch(swallow);
      void import('@/lib/supabase/useSupabaseSync')
        .then(({ hasStoredSupabaseSession }) => {
          if (hasStoredSupabaseSession()) void import('@/components/SettingsView').catch(swallow);
        })
        .catch(swallow);
    };
    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      const id = ric(preloadTabs, { timeout: 3000 });
      return () => {
        (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
      };
    }
    const id = setTimeout(preloadTabs, 1500);
    return () => clearTimeout(id);
  }, [hasProfile]);

  // Forced visual test states for Screen 25 (Error), Screen 26 (Loading), Screen 27 (Offline)
  if (forcedState === 'error') {
    return (
      <main id="main-content" className="w-full min-h-[100dvh]">
        <ErrorState
          onHome={() => {
            window.location.href = '/';
          }}
          reset={() => {
            window.location.href = '/';
          }}
        />
      </main>
    );
  }

  if (forcedState === 'loading') {
    return (
      <main id="main-content" className="w-full min-h-[100dvh]">
        <LoadingState fullScreen />
      </main>
    );
  }

  if (forcedState === 'offline') {
    return (
      <main id="main-content" className="w-full min-h-[100dvh]">
        <OfflineState
          onContinueOffline={() => {
            window.location.href = '/';
          }}
        />
      </main>
    );
  }

  // PERF-2: static shell during SSR & storage hydration — this is
  // what the server prerenders into the initial HTML (brand +
  // skeleton + tab bar), so first paint is meaningful before JS
  // hydrates and never flashes the login screen to athletes.
  if (!mounted || !_hasHydrated || !languageReady) {
    return (
      <main id="main-content" className="w-full min-h-[100dvh]">
        <AppShell />
      </main>
    );
  }

  // If hydrated and no athlete profile exists, render the onboarding & sign-in screen
  if (!profile) {
    // FND-06: retained local history with no profile must never
    // silently attach to the next profile. Offer the explicit fork
    // first; Start fresh archives (never deletes) and only then shows
    // onboarding over empty state.
    const retainedInput = { workouts, meals, plannedWorkouts, prs, bodyMetrics, prTargets, macroGoals };
    if (!forkResolved && hasRetainedHistory(retainedInput)) {
      return (
        <main id="main-content" className="w-full min-h-[100dvh]">
          <TabGuardBanner />
          <PersistHealthBanner />
          {/* S4: an OAuth/OTP sign-in can pause sync for the merge
              choice on any landing surface. */}
          {mergeChoiceHost}
          <HistoryForkScreen
            counts={retainedHistoryCounts(retainedInput)}
            onContinue={() => setForkResolved(true)}
            startFreshError={startFreshError}
            onStartFresh={async () => {
              // F21-B (audit): Start-fresh runs ONLY through the
              // verified sign-out-first gate — never while a session
              // is still active. On failure the fork stays with the
              // error shown, so the user can retry or Continue, and
              // nothing was applied. On success the fresh defaults
              // land on Today; navigate home explicitly because the
              // saved-navigation restore may otherwise reopen the tab
              // the user was last on (e.g. Settings, where logout
              // lives).
              // FUNC-43: dynamic import retried once, then an
              // honest error on the fork screen — never an
              // unhandled rejection with no feedback.
              let syncEngine: typeof import('@/lib/supabase/sync').syncEngine;
              try {
                ({ syncEngine } = await import('@/lib/supabase/sync').catch(() =>
                  import('@/lib/supabase/sync'),
                ));
              } catch {
                setStartFreshError('Start-fresh could not be applied. Please try again.');
                return;
              }
              const result = await syncEngine.startFreshAfterVerifiedSignOut();
              if (result.ok) {
                setStartFreshError(null);
                setForkResolved(true);
                navigate('home', { clearHistory: true });
              } else {
                setStartFreshError(result.error || 'Start-fresh could not be applied. Please try again.');
              }
            }}
          />
        </main>
      );
    }
    return (
      <main id="main-content" className="w-full min-h-[100dvh]">
        <TabGuardBanner />
          <PersistHealthBanner />
        {mergeChoiceHost}
        <OnboardingScreen />
      </main>
    );
  }

  // UX redesign Stage 2 — navigation chrome rules:
  // - 5 destinations: Today / Train / Progress / Fuel / You ("You" is a
  //   presentation grouping over the profile/settings TabIds).
  // - During an active workout the perform surface is fullscreen on the
  //   workout tab (chrome hidden, as before); from any other tab the
  //   chrome stays visible with a persistent Resume affordance, so the
  //   session is never hidden behind navigation.
  // - Desktop ≥1024px: left rail (232px) with the same destinations;
  //   content is offset beside it. The bottom bar is mobile-only.
  const isYouTab = activeTab === 'profile' || activeTab === 'settings';
  const showResumeBar = !!activeWorkoutDraft && activeTab !== 'workout';
  const showChrome = !activeWorkoutDraft || activeTab !== 'workout';
  const isNavActive = (id: string) =>
    id === 'progress'
      ? activeTab === 'progress' || activeTab === 'prs'
      : id === 'you'
        ? isYouTab
        : activeTab === id;
  const goTab = (entry: (typeof tabs)[number]) => {
    // UX #9: do NOT force progressTab 'overview' here. navigate() keeps
    // the last Progress section when no sub-tab is given, so tapping
    // Progress returns the user to where they were (PRs, body, …)
    // instead of yanking them back to overview every time.
    navigate(entry.target as TabId);
  };

  return (
    <div className="min-h-[100dvh] bg-bg-primary text-text-primary relative selection:bg-accent/20">
      <TabGuardBanner />
          <PersistHealthBanner />
      {/* S4: merge-choice host for OAuth/OTP sign-ins. */}
      {mergeChoiceHost}
      {/* Gauntlet R3: persistent sync-failure banner (all tabs). */}
      <SyncErrorBanner />
            {showChrome && (
              <nav
                aria-label={t('common.mainNavigation')}
                className="fixed bottom-0 left-0 top-0 z-40 hidden w-[232px] flex-col border-r border-border bg-bg-primary px-3 py-4 lg:flex"
              >
                <div className="font-display px-2 pb-5 text-[1.75rem] font-semibold leading-none tracking-wide">
                  ASCEND
                </div>
                {tabs.map((entry) => {
                  const Icon = entry.icon;
                  const active = isNavActive(entry.id);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      aria-label={t(entry.labelKey as StringKey)}
                      onClick={() => goTab(entry)}
                      className={`pressable mb-1 flex min-h-[44px] items-center gap-3 rounded-xl px-3 text-sm font-medium ${
                        active ? 'bg-accent-subtle text-accent-text' : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      <Icon size={20} strokeWidth={active ? 2.2 : 1.75} />
                      <span className={active ? 'font-semibold' : ''}>{t(entry.labelKey as StringKey)}</span>
                    </button>
                  );
                })}
                <div className="mt-auto">
                  {showResumeBar && (
                    <button type="button" onClick={() => navigate('workout')} className="btn-primary w-full">
                      {t('home.resumeWorkout')}
                    </button>
                  )}
                </div>
              </nav>
            )}
            <div className="lg:ml-[232px]">
              {isOffline && (
                <aside
                  role="status"
                  aria-live="polite"
                  tabIndex={0}
                  onClick={() => setShowOfflineModal(true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setShowOfflineModal(true);
                    }
                  }}
                  // AND-11: sticky-at-top shell keeps clear of the status bar.
                  style={{ paddingTop: 'calc(0.375rem + env(safe-area-inset-top, 0px))' }}
                  className="sticky top-0 z-50 flex min-h-[44px] cursor-pointer items-center justify-center border-b border-amber-500/30 bg-amber-950/70 px-3 py-1.5 text-center text-xs text-amber-200 backdrop-blur transition-colors hover:bg-amber-950/90"
                >
                  <span className="mr-2 h-1.5 w-1.5 rounded-full bg-amber-400" />
                  <span>{t('app.offlineBanner')}</span>
                </aside>
              )}
              <main id="main-content" className="w-full">
                {isYouTab && (
                  <div
                    // AND-11: sticky header shell — top inset on top of pt-3.
                    style={{ paddingTop: 'calc(0.75rem + env(safe-area-inset-top, 0px))' }}
                    className="sticky top-0 z-30 mx-auto w-full max-w-md bg-bg-primary/95 px-5 pt-3 backdrop-blur"
                  >
                    <SegmentedControl
                      ariaLabel={t('nav.you')}
                      value={activeTab === 'settings' ? 'settings' : 'profile'}
                      options={[
                        { value: 'profile', label: t('profile.title') },
                        { value: 'settings', label: t('settings.title') },
                      ]}
                      onChange={(v) => navigate(v as TabId)}
                    />
                  </div>
                )}
                {/* Keyed by tab: every tab switch replays one consistent enter
                    animation (fade + rise). Pages already mount/unmount per tab,
                    so this adds motion without changing mount behavior. */}
                <div key={activeTab} className="animate-tab-enter">
                {activeTab === 'home' && (
                  <HomePage
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                {activeTab === 'workout' && (
                  <WorkoutPage
                    startPlanOnMount={pendingStartPlan}
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                {(activeTab === 'progress' || activeTab === 'prs') && (
                  <ProgressPage
                    initialTab={progressInitialTab}
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                {activeTab === 'meals' && (
                  <MealsPage
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                {activeTab === 'profile' && (
                  <ProfileView
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                {activeTab === 'settings' && (
                  <SettingsView
                    onNavigate={(tab) => {
                      navigate(tab as TabId);
                    }}
                  />
                )}
                </div>
                {showResumeBar && <div aria-hidden className="h-16 lg:hidden" />}
              </main>

              {/* Mobile bottom chrome: 5 destinations + Resume affordance */}
              {showChrome && (
                <div className="fixed inset-x-0 bottom-0 z-40 lg:hidden">
                  {showResumeBar && (
                    <div className="bg-bg-primary/95 px-3 py-2 backdrop-blur-xl">
                      <button type="button" onClick={() => navigate('workout')} className="btn-primary w-full">
                        {t('home.resumeWorkout')}
                      </button>
                    </div>
                  )}
                  <nav className="native-tab-bar" aria-label={t('common.mainNavigation')}>
                    {tabs.map((tab) => {
                      const Icon = tab.icon;
                      const isActive = isNavActive(tab.id);
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          aria-current={isActive ? 'page' : undefined}
                          aria-label={t(tab.labelKey as StringKey)}
                          onClick={() => goTab(tab)}
                          className={`native-tab-item ${isActive ? 'active' : ''}`}
                        >
                          {isActive && <div className="native-tab-indicator" />}
                          <Icon size={20} strokeWidth={isActive ? 2.2 : 1.75} className={isActive ? 'text-accent' : 'text-text-muted'} />
                          {/* P2-U6: truncate — at xlarge × system
                              fontScale the label outgrows its column
                              and used to wrap, growing the bar. */}
                          <span className={`mt-1 max-w-full truncate text-[0.75rem] ${isActive ? 'font-semibold text-accent-text' : 'font-normal text-text-muted'}`}>
                            {t(tab.labelKey as StringKey)}
                          </span>
                        </button>
                      );
                    })}
                  </nav>
                </div>
              )}
            </div>

      {/* Shared Program Import Modal (Distribution Loop).
          P2-U5: mount-on-open so the loading skeleton only shows
          for an actual shared-program open. */}
      {isImportModalOpen && (
        <ImportProgramModal
          program={sharedProgram}
          isOpen={isImportModalOpen}
          onClose={() => setIsImportModalOpen(false)}
          onStartWorkout={handleStartSharedWorkout}
        />
      )}

      {/* Screen 27: Offline Gym Mode Details Modal */}
      {showOfflineModal && (
        <div ref={offlineModalRef} {...offlineDialogProps} className="fixed inset-0 z-50 bg-bg-primary/95 backdrop-blur-md flex items-center justify-center p-4">
          <OfflineState
            fullScreen={false}
            onContinueOffline={() => setShowOfflineModal(false)}
          />
        </div>
      )}
    </div>
  );
}
