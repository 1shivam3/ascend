/**
 * PERF-3: debounced zustand-persist storage.
 *
 * The main store blob is 0.5–3 MB for a mature account. Persist used
 * to JSON.stringify + localStorage.setItem that whole blob
 * synchronously on EVERY store set() — every keystroke in a
 * weight/reps field, every set toggle. On a 2 GB phone that is a
 * main-thread long task per interaction, exactly during workout
 * logging (INP killer).
 *
 * This storage defers BOTH the stringify and the write: zustand
 * hands us the value OBJECT ({ state, version }) because we do not
 * wrap it in createJSONStorage, we keep only the newest pending
 * value, and a trailing timer (400 ms, capped by a 2 s max-wait so
 * continuous typing cannot starve the write) serializes + writes
 * once. Flush triggers that must never lose the last write:
 *   - pagehide / visibilitychange→hidden / beforeunload (wired by
 *     installPersistFlushTriggers, called once from store.ts)
 *   - explicit flushMainStorePersist() on critical actions
 *     (workout finish via addWorkout, backup import)
 * Cancel triggers that must never resurrect purged/imported data:
 *   - removeItem cancels the pending write for that name first
 *   - cancelMainStorePersist() from purge + direct-blob import
 *     paths (storage.ts), which write/remove ascend_store themselves
 *
 * The underlying string storage (mainStoreStorage in store.ts) still
 * owns the tab-leader guard, quota health flag and corrupt-blob
 * quarantine; this layer only decides WHEN it is called. The leader
 * guard is therefore evaluated at flush time, not schedule time —
 * a tab that lost leadership during the debounce window does not
 * write (strictly safer than the old immediate write).
 *
 * P2-F9: a suppressed flush (leadership lost in the window) KEEPS
 * the pending value instead of dropping it — but arms NO retry
 * timer, so stale follower state can never auto-write if leadership
 * silently returns. The kept value lands only on an explicit flush
 * (pagehide / critical action) or a fresh edit, and a rehydrate
 * getItem supersedes (cancels) it: that is the takeover decision
 * point. The purge-abort check is judged from firstPendingAt (when
 * this pending chain began), not the last edit — refreshing the
 * clock on every setItem let a tab that missed purge convergence
 * write pre-purge state with a post-purge timestamp.
 */

export interface StringStorageLike {
  getItem: (name: string) => string | null;
  setItem: (name: string, value: string) => void;
  removeItem: (name: string) => void;
}

export interface DebouncedPersistStorage<V> {
  getItem: (name: string) => V | null;
  setItem: (name: string, value: V) => void;
  removeItem: (name: string) => void;
  /** Write the pending value now (no-op when nothing pending). */
  flush: () => void;
  /** Drop the pending value without writing (purge/import paths). */
  cancel: () => void;
  hasPending: () => boolean;
}

export const PERSIST_DEBOUNCE_MS = 400;
export const PERSIST_MAX_WAIT_MS = 2000;

export function createDebouncedPersistStorage<V>(
  underlying: StringStorageLike,
  opts?: {
    debounceMs?: number;
    maxWaitMs?: number;
    /**
     * Return true to abort a flush whose pending chain began at
     * `firstPendingAt` (epoch ms — P2-F9: NOT the last edit, whose
     * refreshed timestamp defeated the check). The main store wires
     * this to the purge marker: a pending write that began before
     * a purge must never land after it, even if this tab reclaims
     * leadership in the meantime (the snapshot-timer resurrection
     * class, B1b).
     */
    shouldAbortWrite?: (firstPendingAt: number) => boolean;
    /**
     * P2-F9: return true when the underlying write would be
     * suppressed right now (tab-leader guard). A suppressed flush
     * keeps the pending value for the takeover decision instead of
     * silently dropping the edit; no retry timer is armed.
     */
    isWriteSuppressed?: () => boolean;
  },
): DebouncedPersistStorage<V> {
  const debounceMs = opts?.debounceMs ?? PERSIST_DEBOUNCE_MS;
  const maxWaitMs = opts?.maxWaitMs ?? PERSIST_MAX_WAIT_MS;
  let pending: { name: string; value: V; scheduledAt: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstPendingAt = 0;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = () => {
    clearTimer();
    if (!pending) return;
    // Purge abort wins over suppression-keep: pre-purge state must
    // be dropped, never held for a later flush.
    if (opts?.shouldAbortWrite?.(firstPendingAt)) {
      pending = null;
      firstPendingAt = 0;
      return;
    }
    // P2-F9: leadership lost — keep pending, arm no timer. It
    // lands on the next explicit flush / fresh edit if this tab
    // legitimately leads again, or is superseded by the rehydrate
    // getItem on takeover.
    let suppressed = false;
    try {
      suppressed = opts?.isWriteSuppressed?.() ?? false;
    } catch {
      // A broken guard must not break persistence; the underlying
      // adapter re-checks leadership before writing.
      suppressed = false;
    }
    if (suppressed) return;
    const { name, value } = pending;
    pending = null;
    firstPendingAt = 0;
    underlying.setItem(name, JSON.stringify(value));
  };

  const cancel = () => {
    clearTimer();
    pending = null;
    firstPendingAt = 0;
  };

  return {
    getItem: (name) => {
      // Reads are rehydrates: they must see DISK, not this tab's
      // pending write (a follower tab taking over rehydrates to get
      // the leader's latest state; its own suppressed pending value
      // shadowing the blob would resurrect stale data). The pending
      // write is superseded by the rehydrate, so cancel it.
      if (pending && pending.name === name) cancel();
      const raw = underlying.getItem(name);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as V;
      } catch {
        // Corrupt JSON is quarantined by the underlying adapter
        // before it can reach here; treat anything unparseable as
        // "nothing stored" so boot proceeds on defaults.
        return null;
      }
    },
    setItem: (name, value) => {
      const now = Date.now();
      if (!pending) firstPendingAt = now;
      pending = { name, value, scheduledAt: now };
      clearTimer();
      const wait = Math.min(debounceMs, Math.max(0, firstPendingAt + maxWaitMs - now));
      timer = setTimeout(flush, wait);
      // Node/test environments: a pending persist timer must never
      // hold the process open.
      (timer as unknown as { unref?: () => void }).unref?.();
    },
    removeItem: (name) => {
      if (pending && pending.name === name) cancel();
      underlying.removeItem(name);
    },
    flush,
    cancel,
    hasPending: () => pending !== null,
  };
}

/**
 * Registry for the ONE main-store persist controller, so modules
 * that write/remove the blob directly (storage.ts purge + backup
 * import) can cancel/flush the pending write without importing
 * store.ts (which imports storage.ts — a cycle).
 */
let mainController: Pick<DebouncedPersistStorage<unknown>, 'flush' | 'cancel'> | null = null;

export function registerMainStorePersist(
  controller: Pick<DebouncedPersistStorage<unknown>, 'flush' | 'cancel'>,
): void {
  mainController = controller;
}

/** Flush the pending main-store write synchronously, if any. */
export function flushMainStorePersist(): void {
  try {
    mainController?.flush();
  } catch {
    // A flush failure must never break the action that triggered it;
    // the underlying adapter already flags quota failures.
  }
}

/** Drop the pending main-store write (purge / direct-blob import). */
export function cancelMainStorePersist(): void {
  try {
    mainController?.cancel();
  } catch {
    // Best-effort; purge/import proceed regardless.
  }
}

let triggersInstalled = false;

/**
 * Never lose the last write: flush when the page is hidden or
 * unloading. pagehide + visibilitychange cover Android WebView
 * backgrounding and tab close; beforeunload is the desktop belt.
 * Idempotent; no-op outside a browser.
 */
export function installPersistFlushTriggers(): void {
  if (triggersInstalled || typeof window === 'undefined') return;
  triggersInstalled = true;
  window.addEventListener('pagehide', flushMainStorePersist);
  window.addEventListener('beforeunload', flushMainStorePersist);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushMainStorePersist();
  });
}
