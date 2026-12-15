/**
 * Batch 17 P4-N1X: one-shot sync-conflict notice flag.
 * Lightweight module (no sync-engine import) so the shell banner
 * can read it without pulling the engine into the guest bundle.
 * The engine (supabase/sync.ts recordSliceDiscards) writes it
 * when a slice merge discards a differing copy; SyncErrorBanner
 * renders + clears it. Carries slice keys + time, never content.
 */
export const SYNC_CONFLICT_NOTICE_KEY = 'ascend_sync_conflict_notice_v1';
export const SYNC_CONFLICT_NOTICE_EVENT = 'ascend:sync-conflict-notice';

export function writeSyncConflictNotice(slices: string[]): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(
      SYNC_CONFLICT_NOTICE_KEY,
      JSON.stringify({ slices, at: new Date().toISOString() }),
    );
    window.dispatchEvent(new CustomEvent(SYNC_CONFLICT_NOTICE_EVENT));
  } catch {
    // Best-effort — the conflict log is the durable trace.
  }
}

export function readSyncConflictNotice(): { slices: string[]; at: string } | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(SYNC_CONFLICT_NOTICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { slices?: unknown; at?: unknown };
    if (!Array.isArray(parsed.slices) || typeof parsed.at !== 'string') return null;
    return {
      slices: parsed.slices.filter((s): s is string => typeof s === 'string'),
      at: parsed.at,
    };
  } catch {
    return null;
  }
}

export function clearSyncConflictNotice(): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(SYNC_CONFLICT_NOTICE_KEY);
  } catch {
    // Best-effort.
  }
}
