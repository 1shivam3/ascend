import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useStore } from '@/lib/store';

/**
 * Audit F29 regression: push upsert errors used to be swallowed while
 * the sync status still reported 'synced'. The engine's client is
 * mocked; the store and the engine singleton are real.
 */

const upsertByTable = new Map<string, { error: { message: string } | null }>();

const mockClient = {
  auth: {
    getUser: async () => ({ data: { user: { id: 'user_1' } } }),
  },
  from: (table: string) => ({
    upsert: async () => upsertByTable.get(table) ?? { error: null },
    select: () => ({
      // Batch 4: the push path now reads coach_blocks/user_state
      // singletons via .eq().maybeSingle() before writing (stamp
      // gate); other reads await .eq() directly. Support both.
      eq: () => ({
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (v: { data: never[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      }),
    }),
    delete: () => ({
      eq: () => ({
        in: async () => ({ error: null }),
      }),
    }),
  }),
};

vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => mockClient,
}));

// Import AFTER the mock so the engine picks up the mocked client.
import { syncEngine } from '@/lib/supabase/sync';

const engine = syncEngine as any;

const workout = {
  id: 'w_f29',
  name: 'Push Test',
  date: '2026-10-27',
  durationMinutes: 30,
  exercises: [],
};

describe('F29: failed push must not report synced', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    upsertByTable.clear();
    useStore.getState().clearAllData();
    // P3-N5: profile linked to the signed-in account — the ordinary
    // returning-user state. (Unlinked profile + local data now
    // correctly pauses for the merge choice instead of pushing.)
    useStore.setState({ profile: { id: 'user_1' } as never });
    // Phase 2.1 (§1/§2): the engine's status/errorMessage fields
    // are gone — status is a projection of the one SyncState, read
    // via getStatus()/getState(). (This file used to poke the
    // private fields directly.)
    engine.pendingSyncPromise = null;
    Object.defineProperty(global, 'navigator', {
      value: { onLine: true },
      writable: true,
      configurable: true,
    });
  });

  it('pushLocalData rejects when a workouts upsert errors', async () => {
    useStore.setState({ workouts: [workout] });
    upsertByTable.set('workouts', { error: { message: 'boom' } });
    await expect(engine.pushLocalData('user_1')).rejects.toThrow('Supabase push failed');
  });

  it('pushLocalData resolves when every upsert succeeds', async () => {
    useStore.setState({ workouts: [workout] });
    await expect(engine.pushLocalData('user_1')).resolves.toBeUndefined();
  });

  it('syncPush reports error (not synced) when the push fails', async () => {
    useStore.setState({ workouts: [workout] });
    upsertByTable.set('workouts', { error: { message: 'boom' } });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('error');
    expect(syncEngine.getStatus().error).toMatch(/boom/);
    expect(syncEngine.getState().kind).toBe('error');
  });
});
