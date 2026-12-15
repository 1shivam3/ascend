'use client';

/**
 * PERF-4: the sync engine (~4k lines) + @supabase/supabase-js used
 * to be statically imported here, so every guest cold start paid
 * their download+parse before first content. Now this hook is a
 * thin shell: type-only imports (erased), a lightweight
 * not-initialized default state, and the engine loads via dynamic
 * import ONLY when there is evidence of a session (stored Supabase
 * auth token / OAuth callback in the URL) or when an action
 * (sign-in, sync now, …) explicitly needs it. Guests who never
 * sign in never download the sync stack.
 *
 * Behavior for signed-in users is unchanged: the engine inits on
 * first load, subscribe() immediately replays current status, and
 * every action delegates to the same engine methods. Actions are
 * async wrappers now — callers already awaited or fire-and-forgot
 * the underlying promises.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { SyncStatus, AuthUser, QuarantinedSyncRow } from './sync';
import { initialSyncState, type SyncState } from './sync-state';

type SyncEngine = (typeof import('./sync'))['syncEngine'];

let enginePromise: Promise<SyncEngine> | null = null;
let loadedEngine: SyncEngine | null = null;

/**
 * Load (once) and init the sync engine.
 *
 * P2-P3: a rejected import must not be cached forever — one
 * transient chunk failure (offline first sign-in, stale-hash 404
 * after a deploy) used to poison every later action in the session
 * with the same rejection, leaving sign-in dead until reload. The
 * cached promise is reset on rejection (before rethrowing, so the
 * caller's catch already sees a clean slate) and the next action
 * retries the import.
 */
export function loadSyncEngine(): Promise<SyncEngine> {
  if (!enginePromise) {
    enginePromise = import('./sync')
      .then(({ syncEngine }) => {
        loadedEngine = syncEngine;
        syncEngine.init();
        return syncEngine;
      })
      .catch((err: unknown) => {
        enginePromise = null;
        throw err;
      });
  }
  return enginePromise;
}

export function isSyncEngineLoaded(): boolean {
  return loadedEngine !== null;
}

/**
 * Evidence that this device has (or is completing) a Supabase
 * session, without loading supabase-js: the persisted auth token
 * key (sb-<ref>-auth-token, same probe Onboarding uses) or an
 * OAuth/magic-link callback in the URL. Guests have neither.
 */
export function hasStoredSupabaseSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const hash = window.location.hash;
    const search = window.location.search;
    if (
      hash.includes('access_token=') ||
      hash.includes('refresh_token=') ||
      /[?&]code=/.test(search)
    ) {
      return true;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
        const v = localStorage.getItem(k);
        if (v && v.length > 2) return true;
      }
    }
  } catch {
    // Storage blocked — treat as guest; sign-in actions still load
    // the engine on demand.
  }
  return false;
}

interface SyncHookState {
  status: SyncStatus;
  syncState: SyncState;
  lastSyncedAt: string | null;
  error: string | null;
  user: AuthUser | null;
  pendingMergeChoice: boolean;
  errorKind: 'offline' | 'auth' | 'server' | null;
  quarantined: QuarantinedSyncRow[];
}

const GUEST_STATE: SyncHookState = {
  status: 'unconfigured',
  syncState: initialSyncState,
  lastSyncedAt: null,
  error: null,
  user: null,
  pendingMergeChoice: false,
  errorKind: null,
  quarantined: [],
};

export function useSupabaseSync() {
  const [state, setState] = useState<SyncHookState>(() =>
    loadedEngine
      ? { ...loadedEngine.getStatus(), syncState: loadedEngine.getState() }
      : GUEST_STATE,
  );

  // P2-P3: subscription is established by whichever path loads the
  // engine first — the mount effect (session evidence) or an action
  // (sign-in / sync-now retry after a failed chunk load). Before,
  // a failed mount load left the hook unsubscribed forever, so even
  // a successful retry never updated status in this hook instance.
  const unsubscribeRef = useRef<(() => void) | undefined>(undefined);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unsubscribeRef.current?.();
      unsubscribeRef.current = undefined;
    };
  }, []);

  const ensureSubscribed = useCallback((syncEngine: SyncEngine) => {
    if (unsubscribeRef.current || !mountedRef.current) return;
    unsubscribeRef.current = syncEngine.subscribe((status, lastSyncedAt, error, user) => {
      setState({
        status,
        syncState: syncEngine.getState(),
        lastSyncedAt,
        error,
        user,
        pendingMergeChoice: syncEngine.getStatus().pendingMergeChoice,
        errorKind: syncEngine.getStatus().errorKind,
        quarantined: syncEngine.getStatus().quarantined,
      });
    });
  }, []);

  useEffect(() => {
    // Guests: never load the engine. Signed-in (or returning from
    // OAuth): load + subscribe; subscribe replays current status.
    if (!loadedEngine && !hasStoredSupabaseSession()) return;
    let cancelled = false;
    loadSyncEngine()
      .then((syncEngine) => {
        if (!cancelled) ensureSubscribed(syncEngine);
      })
      .catch((err: unknown) => {
        // P2-P3: surface the chunk-load failure instead of silently
        // staying 'unconfigured'. The promise cache was reset in
        // loadSyncEngine, so the next action retries the import and
        // ensureSubscribed (via withEngine) clears this state.
        if (cancelled) return;
        const message =
          err instanceof Error ? err.message : 'Sync engine failed to load';
        setState((prev) => ({
          ...prev,
          status: 'error',
          syncState: {
            kind: 'error',
            errorKind: 'offline',
            message,
            attempt: 0,
            nextRetryAt: null,
          },
          error: message,
          errorKind: 'offline',
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [ensureSubscribed]);

  const withEngine = useCallback(
    <T,>(fn: (engine: SyncEngine) => T | Promise<T>): Promise<T> =>
      loadSyncEngine().then((engine) => {
        ensureSubscribed(engine);
        return fn(engine);
      }),
    [ensureSubscribed],
  );

  return {
    ...state,
    syncNow: () => withEngine((e) => e.triggerSyncNow()),
    signInWithGoogle: () => withEngine((e) => e.signInWithGoogle()),
    signInWithApple: () => withEngine((e) => e.signInWithApple()),
    signUpWithPassword: (email: string, password: string, fullName?: string) =>
      withEngine((e) => e.signUpWithPassword(email, password, fullName)),
    signInWithPassword: (email: string, password: string, opts?: { deferSync?: boolean }) =>
      withEngine((e) => e.signInWithPassword(email, password, opts)),
    accountHasCloudData: (userId: string) => withEngine((e) => e.accountHasCloudData(userId)),
    resolveMergeChoice: (choice: 'merge' | 'archive') =>
      withEngine((e) => e.resolveMergeChoice(choice)),
    suppressMergeGateFor: (userId: string) => withEngine((e) => e.suppressMergeGateFor(userId)),
    resetPasswordForEmail: (email: string) => withEngine((e) => e.resetPasswordForEmail(email)),
    sendEmailOtp: (email: string) => withEngine((e) => e.sendEmailOtp(email)),
    verifyEmailOtp: (email: string, token: string) => withEngine((e) => e.verifyEmailOtp(email, token)),
    signOut: (options?: { clearLocalData?: boolean }) => withEngine((e) => e.signOut(options)),
    deleteAccount: () => withEngine((e) => e.deleteAccount()),
  };
}
