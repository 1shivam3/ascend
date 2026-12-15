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

import { useState, useEffect, useCallback } from 'react';
import type { SyncStatus, AuthUser, QuarantinedSyncRow } from './sync';
import { initialSyncState, type SyncState } from './sync-state';

type SyncEngine = (typeof import('./sync'))['syncEngine'];

let enginePromise: Promise<SyncEngine> | null = null;
let loadedEngine: SyncEngine | null = null;

/** Load (once) and init the sync engine. */
export function loadSyncEngine(): Promise<SyncEngine> {
  if (!enginePromise) {
    enginePromise = import('./sync').then(({ syncEngine }) => {
      loadedEngine = syncEngine;
      syncEngine.init();
      return syncEngine;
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

  useEffect(() => {
    // Guests: never load the engine. Signed-in (or returning from
    // OAuth): load + subscribe; subscribe replays current status.
    if (!loadedEngine && !hasStoredSupabaseSession()) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void loadSyncEngine().then((syncEngine) => {
      if (cancelled) return;
      unsubscribe = syncEngine.subscribe((status, lastSyncedAt, error, user) => {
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
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const withEngine = useCallback(
    <T,>(fn: (engine: SyncEngine) => T | Promise<T>): Promise<T> =>
      loadSyncEngine().then(fn),
    [],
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
