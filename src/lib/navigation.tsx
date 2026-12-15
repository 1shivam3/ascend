'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useToast } from '@/components/ui/Toast';
import { useTranslation } from '@/lib/i18n';
import { useStore } from '@/lib/store';
import { consumeBootSessionFlag, decideBootTab, hasBootSessionFlag } from '@/lib/boot-home';
import { closeTopmostModal, isWithinStormWindow } from '@/lib/use-modal-a11y';
import { Capacitor } from '@capacitor/core';

export type TabId = 'home' | 'workout' | 'progress' | 'meals' | 'prs' | 'profile' | 'settings';
export type ProgressTabId = 'overview' | 'strength' | 'prs' | 'bodyweight' | 'training';


export interface NavigationContextValue {
  activeTab: TabId;
  progressInitialTab: ProgressTabId;
  canGoBack: boolean;
  historyStack: TabId[];
  navigate: (
    tab: TabId,
    options?: {
      replace?: boolean;
      clearHistory?: boolean;
      progressTab?: ProgressTabId;
    }
  ) => void;
  goBack: () => void;
  registerBackHandler: (handler: () => boolean | void, priority?: number) => () => void;
  setProgressInitialTab: React.Dispatch<React.SetStateAction<ProgressTabId>>;
}

const NavigationContext = createContext<NavigationContextValue | undefined>(undefined);

export function buildTabUrl(tab: TabId, progressTab?: ProgressTabId): string {
  if (typeof window === 'undefined') return '/';
  try {
    const url = new URL(window.location.href);
    if (tab === 'home') {
      url.searchParams.delete('tab');
      url.searchParams.delete('sub');
    } else if (tab === 'prs') {
      url.searchParams.set('tab', 'prs');
      url.searchParams.delete('sub');
    } else {
      url.searchParams.set('tab', tab);
      if (tab === 'progress' && progressTab && progressTab !== 'overview') {
        url.searchParams.set('sub', progressTab);
      } else {
        url.searchParams.delete('sub');
      }
    }
    return url.pathname + (url.search ? url.search : '') + url.hash;
  } catch {
    return tab === 'home' ? '/' : `/?tab=${tab}`;
  }
}

/**
 * UX-1: pure back-press routing decision, shared by the popstate
 * handler, in-app goBack(), and the Capacitor hardware-back listener.
 * `handled` = a registered handler or the topmost modal consumed it.
 * At root Home, a second press within 2s exits; the first prompts.
 */
export type BackAction = 'handled' | 'pop-stack' | 'go-home' | 'exit' | 'prompt-exit';
export function decideBackAction(input: {
  handled: boolean;
  stackLength: number;
  activeTab: TabId;
  now: number;
  lastBackPressAt: number;
}): BackAction {
  if (input.handled) return 'handled';
  if (input.stackLength > 1) return 'pop-stack';
  if (input.activeTab !== 'home') return 'go-home';
  return input.now - input.lastBackPressAt < 2000 ? 'exit' : 'prompt-exit';
}

const VALID_TABS: readonly string[] = ['home', 'workout', 'progress', 'meals', 'prs', 'profile', 'settings'];
const VALID_PROGRESS_TABS: readonly string[] = ['overview', 'strength', 'prs', 'bodyweight', 'training'];

function asTabId(value: unknown): TabId | null {
  return typeof value === 'string' && VALID_TABS.includes(value) ? (value as TabId) : null;
}

function asProgressTabId(value: unknown): ProgressTabId | null {
  return typeof value === 'string' && VALID_PROGRESS_TABS.includes(value)
    ? (value as ProgressTabId)
    : null;
}

function toNavigationState(tab: TabId, progressTab: ProgressTabId): { tab: TabId; progressTab: ProgressTabId } {
  // 'prs' is a deep-link alias for the Progress tab's PR section.
  return tab === 'prs' ? { tab: 'progress', progressTab: 'prs' } : { tab, progressTab };
}

/**
 * Where the user left off, from persisted state — used when the launch URL
 * carries no tab (bare '/' open, WebView session restore). Reads, in order:
 *  1. the persisted zustand blob ('ascend_store') — the same source the
 *     store rehydrates from, so it is available before hydration finishes;
 *  2. the legacy standalone keys older builds wrote (one-way migration —
 *     checked before the live store because the store's in-memory default
 *     is 'home', which must not shadow a real saved tab);
 *  3. the live store state, in case storage was unavailable at write time.
 */
function resolveSavedNavigation(): { tab: TabId; progressTab: ProgressTabId } | null {
  try {
    const raw = localStorage.getItem('ascend_store');
    if (raw) {
      const parsed = JSON.parse(raw);
      const saved = parsed?.state ?? parsed;
      const tab = asTabId(saved?.lastActiveTab);
      if (tab) {
        return toNavigationState(tab, asProgressTabId(saved?.lastProgressSubTab) ?? 'overview');
      }
    }
  } catch {}
  try {
    const legacyTab = asTabId(localStorage.getItem('ascend_active_tab'));
    if (legacyTab) {
      return toNavigationState(
        legacyTab,
        asProgressTabId(localStorage.getItem('ascend_progress_subtab')) ?? 'overview'
      );
    }
  } catch {}
  try {
    const state = useStore.getState();
    const tab = asTabId(state.lastActiveTab);
    if (tab && tab !== 'home') {
      return toNavigationState(tab, asProgressTabId(state.lastProgressSubTab) ?? 'overview');
    }
  } catch {}
  return null;
}

/** Persist the active tab into the store (single source of truth). The old
 *  standalone localStorage keys are retired and cleaned up on write. */
function persistActiveTab(tab: TabId, progressTab?: ProgressTabId): void {
  try {
    useStore.getState().setLastActiveTab(tab, progressTab);
  } catch {}
  try {
    localStorage.removeItem('ascend_active_tab');
    localStorage.removeItem('ascend_progress_subtab');
  } catch {}
}

export function getInitialNavigationState(): { tab: TabId; progressTab: ProgressTabId } {
  if (typeof window === 'undefined') {
    return { tab: 'home', progressTab: 'overview' };
  }

  try {
    // A URL tab (?tab=...) always wins when present. navigate() keeps the
    // URL in sync with the active tab, so a refresh — which preserves the
    // URL — lands back on the same tab instead of resetting to Home.
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab');
    // 'today' is a supported deep-link alias for the home (Today) view.
    const urlTab = asTabId(tabParam === 'today' ? 'home' : tabParam);
    if (urlTab) {
      return toNavigationState(
        urlTab,
        urlTab === 'progress' ? (asProgressTabId(params.get('sub')) ?? 'overview') : 'overview'
      );
    }

    // Bare launch URL: a fresh browser/WebView session starts at Home
    // even if a previous session ended on another tab (boot-to-home).
    // The flag is read-only here — it is set exactly once by the
    // NavigationProvider mount effect below, AFTER the initial tab is
    // decided, so every getInitialNavigationState() call during boot
    // agrees. A continuing session restores the saved tab as before.
    // Refresh is untouched: it keeps the URL tab (above) or finds the
    // flag present (below). Back is untouched: no history call here.
    const freshLaunch = !hasBootSessionFlag(
      typeof window !== 'undefined' ? window.sessionStorage : undefined,
    );
    const saved = resolveSavedNavigation();
    const decided = decideBootTab({
      urlTab: null,
      saved: saved ? { tab: saved.tab, progressTab: saved.progressTab } : null,
      freshLaunch,
    });
    return toNavigationState(decided.tab, decided.progressTab);
  } catch {}

  // First-ever launch: nothing in the URL, nothing saved.
  return { tab: 'home', progressTab: 'overview' };
}

/**
 * Seeds the browser session history for the app's first mount so the
 * in-app stack and the browser entries agree.
 *
 * Fresh-tab deep-link bug: the mount effect used to replaceState() the
 * single fresh-tab entry to the deep-linked tab while the in-app stack
 * was ['home', tab] (length 2). With only one browser entry, Back —
 * the browser button, or the app's Back control, which calls
 * window.history.back() whenever the stack has length > 1 — had no
 * previous entry and exited the app instead of landing on home.
 *
 * Fix: for a non-home initial tab, replace the fresh entry with home
 * and push the deep-linked tab on top, so the browser holds
 * [home, tab] exactly like the in-app stack. Back then pops to the
 * home entry and the popstate handler lands in-app on Today.
 * For a home initial tab nothing changes: a single replaceState, so
 * the double-back exit path on home is untouched. goBack() and the
 * popstate handler are unchanged — they already do the right thing
 * once a previous entry exists.
 */
export function seedInitialBrowserHistory(
  initialTab: TabId,
  initialProgressTab: ProgressTabId
): void {
  if (typeof window === 'undefined') return;
  const homeUrl = buildTabUrl('home');
  if (initialTab === 'home') {
    window.history.replaceState({ tab: 'home', root: true, stackDepth: 1 }, '', homeUrl);
    return;
  }
  const initialUrl = buildTabUrl(initialTab, initialProgressTab);
  window.history.replaceState({ tab: 'home', root: true, stackDepth: 1 }, '', homeUrl);
  window.history.pushState(
    { tab: initialTab, root: false, stackDepth: 2 },
    '',
    initialUrl
  );
}

export function NavigationProvider({ children }: { children: React.ReactNode }) {
  const toast = useToast();
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<TabId>(() => getInitialNavigationState().tab);
  const [progressInitialTab, setProgressInitialTab] = useState<ProgressTabId>(() => getInitialNavigationState().progressTab);
  const [historyStack, setHistoryStack] = useState<TabId[]>(() => {
    const initial = getInitialNavigationState();
    const stack: TabId[] = initial.tab === 'home' ? ['home'] : ['home', initial.tab];
    return stack;
  });
  const handlersRef = useRef<Map<string, { fn: () => boolean | void; priority: number }>>(new Map());
  // P3-C5: last time each handler CONSUMED a back press, for the
  // storm guard in runBackHandlers (see BACK_PRESS_STORM_MS).
  const handlerHandledAtRef = useRef<Map<string, number>>(new Map());
  const lastBackPressRef = useRef<number>(0);
  const isHandlingPopStateRef = useRef<boolean>(false);

  // Keep refs in sync for event listeners
  const activeTabRef = useRef<TabId>(activeTab);
  activeTabRef.current = activeTab;

  const historyStackRef = useRef<TabId[]>(historyStack);
  historyStackRef.current = historyStack;

  // P2-U7: latest t for the popstate handler. Adding t to that
  // effect's deps would re-run its boot seeding (stack reset +
  // history replace/push) on every language switch; a ref gives
  // the handler current-language strings with no re-seed.
  const tRef = useRef(t);
  tRef.current = t;

  // Register custom back handler (modals, sheets, sub-views)
  const registerBackHandler = useCallback((fn: () => boolean | void, priority = 10) => {
    const id = Math.random().toString(36).substring(2, 9);
    handlersRef.current.set(id, { fn, priority });
    return () => {
      handlersRef.current.delete(id);
      handlerHandledAtRef.current.delete(id);
    };
  }, []);

  // Re-entrancy guard: a back handler must never re-trigger the handler chain
  // (e.g. SettingsView/ProfileView register `handleBack` -> `goBack`, which
  // would infinitely recurse and collapse via try/catch into a raw
  // window.history.back(), escaping the app). While handlers are running,
  // nested goBack() calls skip the chain and use the default stack behavior.
  const isRunningHandlersRef = useRef(false);

  // Run back handlers from highest priority to lowest
  const runBackHandlers = useCallback((): boolean => {
    if (isRunningHandlersRef.current) return false;
    isRunningHandlersRef.current = true;
    try {
      const sorted = Array.from(handlersRef.current.entries()).sort(
        (a, b) => b[1].priority - a[1].priority,
      );
      for (const [id, item] of sorted) {
        // P3-C5: a handler stays registered until its effect cleanup
        // runs after the close commits. A storm press landing before
        // that must not invoke the same handler twice — consume it.
        // Per-handler and time-boxed, so a handler that legitimately
        // stays mounted (Settings sub-view, RunSession exit prompt)
        // works again on the next deliberate press.
        if (isWithinStormWindow(handlerHandledAtRef.current.get(id), Date.now())) {
          return true;
        }
        try {
          const handled = item.fn();
          if (handled !== false) {
            handlerHandledAtRef.current.set(id, Date.now());
            return true; // Caught and handled (e.g. modal dismissed)
          }
        } catch (err) {
          console.error('Error executing back handler:', err);
        }
      }
      return false;
    } finally {
      isRunningHandlersRef.current = false;
    }
  }, []);

  // Navigate between tabs
  const navigate = useCallback(
    (
      tab: TabId,
      options?: {
        replace?: boolean;
        clearHistory?: boolean;
        progressTab?: ProgressTabId;
      }
    ) => {
      const targetTab = tab === 'prs' ? 'progress' : tab;
      const targetProgressTab = options?.progressTab || (tab === 'prs' ? 'prs' : undefined);

      if (targetProgressTab) {
        setProgressInitialTab(targetProgressTab);
      }

      const currentTab = activeTabRef.current;
      const currentStack = historyStackRef.current;

      // Avoid redundant navigations to exact same tab unless progressTab was specified
      if (targetTab === currentTab && !targetProgressTab && tab !== 'prs') {
        return;
      }

      const targetUrl = buildTabUrl(targetTab, targetProgressTab);

      // Persist into the store so a refresh/relaunch restores this tab
      // (see getInitialNavigationState). When no progress sub-tab is
      // specified, the saved one is kept — returning to Progress restores
      // the section the user was last in.
      if (typeof window !== 'undefined') {
        persistActiveTab(targetTab, targetProgressTab);
      }

      if (options?.clearHistory) {
        setHistoryStack([targetTab]);
        if (typeof window !== 'undefined') {
          try {
            window.history.replaceState({ tab: targetTab, stackDepth: 1 }, '', targetUrl);
          } catch {}
        }
        setActiveTab(targetTab);
        return;
      }

      // If navigating to 'home', reset stack to root ['home']
      if (targetTab === 'home') {
        setHistoryStack(['home']);
        if (typeof window !== 'undefined') {
          try {
            window.history.pushState({ tab: 'home', stackDepth: 1 }, '', targetUrl);
          } catch {}
        }
        setActiveTab('home');
        return;
      }

      if (typeof window !== 'undefined') {
        try {
          if (options?.replace) {
            window.history.replaceState({ tab: targetTab, stackDepth: currentStack.length }, '', targetUrl);
          } else {
            window.history.pushState({ tab: targetTab, stackDepth: currentStack.length + 1 }, '', targetUrl);
          }
        } catch {}
      }

      if (options?.replace) {
        setHistoryStack((prev) => {
          const next = [...prev];
          next[next.length - 1] = targetTab;
          return next;
        });
      } else {
        setHistoryStack((prev) => {
          // If the targetTab is already the previous item in the stack, trim to it
          const existingIndex = prev.lastIndexOf(targetTab);
          if (existingIndex !== -1 && existingIndex === prev.length - 2) {
            return prev.slice(0, existingIndex + 1);
          }
          const next = [...prev, targetTab];
          // Cap stack at 30 entries to prevent memory overflow
          return next.length > 30 ? next.slice(-30) : next;
        });
      }

      setActiveTab(targetTab);
    },
    []
  );

  // In-app Go Back action
  const goBack = useCallback(() => {
    // 1. Run custom registered handlers (modals, sub-views, drawers),
    // then the topmost modal/sheet (UX-1 central coverage).
    if (runBackHandlers() || closeTopmostModal()) {
      return;
    }

    // 2. Check if there is prior history in stack
    const currentStack = historyStackRef.current;
    if (currentStack.length > 1) {
      if (typeof window !== 'undefined') {
        window.history.back();
      } else {
        const nextStack = [...currentStack];
        nextStack.pop();
        const prevTab = nextStack[nextStack.length - 1] || 'home';
        setHistoryStack(nextStack);
        setActiveTab(prevTab);
      }
      return;
    }

    // 3. If stack has only 1 entry but we are not on home, return to home
    if (activeTabRef.current !== 'home') {
      navigate('home');
      return;
    }

    // 4. On root home with no history: Double-back exit check
    const now = Date.now();
    if (now - lastBackPressRef.current < 2000) {
      if (typeof window !== 'undefined') {
        window.history.back();
      }
    } else {
      lastBackPressRef.current = now;
      toast.info(t('toast.pressBackAgain'), t('toast.titleApp'));
    }
    // P2-U7: t in deps — the double-back toast must follow a
    // language switch, not the closure from first render.
  }, [runBackHandlers, navigate, toast, t]);

  // Synchronize with browser popstate events (Android back button, gesture, browser back)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const initial = getInitialNavigationState();
    setActiveTab(initial.tab);
    setProgressInitialTab(initial.progressTab);
    const initialStack: TabId[] = initial.tab === 'home' ? ['home'] : ['home', initial.tab];
    setHistoryStack(initialStack);
    historyStackRef.current = initialStack;
    activeTabRef.current = initial.tab;

    try {
      seedInitialBrowserHistory(initial.tab, initial.progressTab);
      persistActiveTab(initial.tab, initial.progressTab);
    } catch {}

    // Boot-to-home: mark this browser/WebView session started, AFTER
    // the initial tab was decided above. Every getInitialNavigationState()
    // call during this boot read the flag absent and agreed on Home for
    // a fresh launch; a later refresh in the same session finds the
    // flag present and restores the last tab. Idempotent, so a
    // StrictMode double-effect is harmless.
    try {
      consumeBootSessionFlag(window.sessionStorage);
    } catch {}

    const handlePopState = (event: PopStateEvent) => {
      if (isHandlingPopStateRef.current) return;
      isHandlingPopStateRef.current = true;

      try {
        // 1. Check if an active modal / sheet / subview consumes the back action
        if (runBackHandlers() || closeTopmostModal()) {
          // Re-push current state to compensate for the browser pop
          try {
            const currentUrl = buildTabUrl(activeTabRef.current);
            window.history.pushState(
              { tab: activeTabRef.current, stackDepth: historyStackRef.current.length },
              '',
              currentUrl
            );
          } catch {}
          return;
        }

        // 2. Check navigation stack
        const currentStack = historyStackRef.current;
        if (currentStack.length > 1) {
          const nextStack = [...currentStack];
          nextStack.pop();
          const prevTab = nextStack[nextStack.length - 1] || 'home';
          setHistoryStack(nextStack);
          setActiveTab(prevTab);

          const prevUrl = buildTabUrl(prevTab);
          try {
            window.history.replaceState({ tab: prevTab, stackDepth: nextStack.length }, '', prevUrl);
            persistActiveTab(prevTab);
          } catch {}
          return;
        }

        // 3. Stack length is 1: If not on home, go to home
        if (activeTabRef.current !== 'home') {
          setHistoryStack(['home']);
          setActiveTab('home');
          const homeUrl = buildTabUrl('home');
          try {
            window.history.replaceState({ tab: 'home', root: true, stackDepth: 1 }, '', homeUrl);
            persistActiveTab('home');
          } catch {}
          return;
        }

        // 4. At root Home with no history: Double-back to exit prompt
        const now = Date.now();
        if (now - lastBackPressRef.current < 2000) {
          // Second press within 2000ms: ALLOW OS / BROWSER EXIT
          // Do not re-push state, allowing exit naturally
        } else {
          // First press: Intercept and prompt user
          lastBackPressRef.current = now;
          toast.info(tRef.current('toast.pressBackAgain'), tRef.current('toast.titleApp'));
          try {
            window.history.pushState({ tab: 'home', root: true, stackDepth: 1 }, '', buildTabUrl('home'));
          } catch {}
        }
      } finally {
        isHandlingPopStateRef.current = false;
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
    // P2-U7: deliberately NOT t in deps — this effect seeds boot
    // navigation state, so re-running it on a language switch would
    // reset the back stack and push a browser history entry. The
    // handler reads tRef.current instead (see tRef above).
  }, [runBackHandlers, toast]);

  // UX-1: Android hardware back. Capacitor intercepts the button when
  // a backButton listener exists; without one, a fresh launch to Home
  // (single history entry) exited the app even with a modal open, and
  // the double-back prompt was unreachable. Route through the same
  // chain as popstate: registered handlers -> topmost modal -> tab
  // stack -> home -> double-back exit. FIXED-NEEDS-DEVICE.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let removed = false;
    let handle: { remove: () => Promise<void> } | undefined;
    void import('@capacitor/app').then(({ App }) => {
      if (removed) return;
      void App.addListener('backButton', () => {
        const action = decideBackAction({
          handled: runBackHandlers() || closeTopmostModal(),
          stackLength: historyStackRef.current.length,
          activeTab: activeTabRef.current,
          now: Date.now(),
          lastBackPressAt: lastBackPressRef.current,
        });
        if (action === 'handled') return;
        if (action === 'pop-stack') {
          const nextStack = historyStackRef.current.slice(0, -1);
          const prevTab = nextStack[nextStack.length - 1] || 'home';
          setHistoryStack(nextStack);
          setActiveTab(prevTab);
          try {
            window.history.replaceState(
              { tab: prevTab, stackDepth: nextStack.length },
              '',
              buildTabUrl(prevTab),
            );
            persistActiveTab(prevTab);
          } catch {}
          return;
        }
        if (action === 'go-home') {
          setHistoryStack(['home']);
          setActiveTab('home');
          try {
            window.history.replaceState(
              { tab: 'home', root: true, stackDepth: 1 },
              '',
              buildTabUrl('home'),
            );
            persistActiveTab('home');
          } catch {}
          return;
        }
        if (action === 'exit') {
          void App.exitApp();
          return;
        }
        lastBackPressRef.current = Date.now();
        toast.info(t('toast.pressBackAgain'), t('toast.titleApp'));
      }).then((h) => {
        handle = h;
        if (removed) void h.remove();
      });
    });
    return () => {
      removed = true;
      void handle?.remove();
    };
  }, [runBackHandlers, toast, t]);

  // Returning from the background (app switcher / screen off) never moves
  // the user: they resume exactly on the tab they left, however long they
  // were away. An in-progress workout has its own draft persistence.

  const canGoBack = activeTab !== 'home' || historyStack.length > 1;

  // PERF-11: memoized so provider re-renders don't re-render every
  // navigation consumer in the tree.
  const value = useMemo<NavigationContextValue>(
    () => ({
      activeTab,
      progressInitialTab,
      canGoBack,
      historyStack,
      navigate,
      goBack,
      registerBackHandler,
      setProgressInitialTab,
    }),
    [activeTab, progressInitialTab, canGoBack, historyStack, navigate, goBack, registerBackHandler],
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useAppNavigation(): NavigationContextValue {
  const ctx = useContext(NavigationContext);
  if (!ctx) {
    throw new Error('useAppNavigation must be used within a NavigationProvider');
  }
  return ctx;
}
