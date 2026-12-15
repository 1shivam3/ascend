import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import {
  useStore,
  migratePersistedState,
  clampInsertIndex,
  PERSIST_VERSION,
} from '@/lib/store';
import {
  sanitizeStateSlices,
  inspectPersistEnvelope,
  withPersistVersionGuard,
} from '@/lib/persist-sanitize';
import { getInitialCoachBlocksState } from '@/lib/block-engine';

/**
 * Batch 11a (pre-Play audit 2026-12-14, group A: sync/store):
 * FUNC-33 dedupe race, FUNC-34 generation guard vs in-flight push,
 * FUNC-35 tombstone fetch failure, FUNC-36 offline retry +
 * visibility trigger, FUNC-37 singleton quarantine, FUNC-38
 * persist version guard, FUNC-41 per-user singleton meta,
 * FUNC-43 unhandled rejections, FUNC-44 recovery preserveStamps,
 * FUNC-57 delete/update/insert derived refresh + tombstone/index
 * guards, FUNC-61 shape/draft gaps.
 */

class MockStorage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  key(i: number) {
    return Array.from(this.store.keys())[i] ?? null;
  }
  getItem(k: string) {
    return this.store.has(k) ? this.store.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.store.set(k, String(v));
  }
  removeItem(k: string) {
    this.store.delete(k);
  }
  clear() {
    this.store.clear();
  }
}

const windowListeners = new Map<string, ((e?: any) => void)[]>();
const documentListeners = new Map<string, ((e?: any) => void)[]>();
const nav = { onLine: true };

beforeAll(() => {
  (globalThis as any).localStorage = new MockStorage();
  (globalThis as any).window = globalThis;
  Object.defineProperty(globalThis, 'navigator', {
    value: nav,
    configurable: true,
    writable: true,
  });
  (globalThis as any).addEventListener = (type: string, cb: any) => {
    windowListeners.set(type, [...(windowListeners.get(type) ?? []), cb]);
  };
  (globalThis as any).document = {
    visibilityState: 'visible',
    addEventListener: (type: string, cb: any) => {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), cb]);
    },
  };
});

// ── Supabase double ──────────────────────────────────────────────
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';

const server = {
  tables: new Map<string, Map<string, any>>(),
  upsertCalls: [] as { table: string; ids: string[] }[],
  deleteCalls: [] as { table: string; ids: string[] }[],
  selectError: new Map<string, { code: string; message: string }>(),
  upsertError: new Map<string, { code: string; message: string }>(),
  missingTables: new Set<string>(['coach_blocks', 'user_state', 'sync_tombstones']),
  getUserCalls: 0,
  getUserDelay: null as Promise<void> | null,
  rangeGate: null as { table: string; promise: Promise<void> } | null,
};

function rowsOf(table: string): any[] {
  return [...(server.tables.get(table)?.values() ?? [])];
}
function seedRow(table: string, row: any) {
  if (!server.tables.has(table)) server.tables.set(table, new Map());
  server.tables.get(table)!.set(row.id ?? row.record_id, { ...row });
}
function tableError(table: string) {
  if (server.missingTables.has(table)) {
    return { code: 'PGRST205', message: `Could not find the table 'public.${table}'` };
  }
  return server.selectError.get(table) ?? null;
}

function selectBuilder(table: string) {
  const b: any = {
    eq: () => b,
    order: () => b,
    range: async (from: number, _to: number) => {
      if (server.rangeGate && server.rangeGate.table === table && from === 0) {
        const gate = server.rangeGate;
        server.rangeGate = null;
        await gate.promise;
      }
      const error = tableError(table);
      if (error) return { data: null, error };
      return { data: rowsOf(table), error: null };
    },
    maybeSingle: async () => {
      const error = tableError(table);
      if (error) return { data: null, error };
      return { data: rowsOf(table)[0] ?? null, error: null };
    },
    then: (res: any, rej: any) => {
      const error = tableError(table);
      return Promise.resolve(
        error ? { data: null, error } : { data: rowsOf(table), error: null },
      ).then(res, rej);
    },
  };
  return b;
}

const mockClient = {
  auth: {
    getUser: async () => {
      server.getUserCalls += 1;
      if (server.getUserDelay) await server.getUserDelay;
      return { data: { user: { id: 'user_1', email: 'a@b.c' } } };
    },
    getSession: async () => ({ data: { session: { user: { id: 'user_1' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  },
  from: (table: string) => ({
    select: () => selectBuilder(table),
    upsert: async (rowsIn: any) => {
      const rows: any[] = Array.isArray(rowsIn) ? rowsIn : [rowsIn];
      server.upsertCalls.push({ table, ids: rows.map((r) => r.id ?? r.record_id) });
      if (server.missingTables.has(table)) {
        return { error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      }
      const err = server.upsertError.get(table);
      if (err) return { error: err };
      for (const row of rows) seedRow(table, row);
      return { error: null };
    },
    delete: () => {
      const del: any = {
        eq: () => del,
        in: async (_col: string, ids: string[]) => {
          server.deleteCalls.push({ table, ids: [...ids] });
          const t = server.tables.get(table);
          if (t) for (const id of ids) t.delete(id);
          return { error: null };
        },
        then: (res: any, rej: any) => Promise.resolve({ error: null }).then(res, rej),
      };
      return del;
    },
  }),
};

vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => mockClient }));
vi.mock('@/lib/tab-leader', () => ({
  getTabLeaderGuard: () => ({
    shouldSuppressWrites: () => false,
    isOtherLeaderActive: () => false,
  }),
}));

import {
  syncEngine,
  readCoachBlocksSyncMeta,
  writeCoachBlocksSyncMeta,
  coachBlocksSyncMetaKey,
  readSyncQuarantine,
  COACH_BLOCKS_SYNC_META_KEY,
} from '@/lib/supabase/sync';

const engine = syncEngine as any;

const profile = {
  id: 'user_1',
  name: 'Batch Eleven',
  gender: 'male',
  bodyweightKg: 72,
  bodyweightLbs: 159,
  heightCm: 178,
  unit: 'kg',
  goals: ['build_muscle'],
  dietPreference: 'vegetarian',
  createdAt: T1,
  updatedAt: T2,
} as any;

const workout = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: `Workout ${id}`,
    date: '2026-12-01',
    durationMinutes: 45,
    exercises: [
      {
        name: 'Squat',
        sets: [{ weight: 60, reps: 5, status: 'completed' }],
      },
    ],
    updatedAt: T2,
    ...extra,
  }) as any;

function seedStore(patch: Record<string, unknown> = {}) {
  useStore.setState({
    profile,
    prs: [],
    workouts: [],
    meals: [],
    bodyMetrics: [],
    plannedWorkouts: [],
    deletedWorkoutIds: [],
    deletedMealIds: [],
    deletedBodyMetricIds: [],
    deletedPlanIds: [],
    deletedPrIds: [],
    tombstoneStamps: {},
    coachBlocks: getInitialCoachBlocksState(),
    activeWorkoutDraft: null,
    trainingDecisions: {},
    decisionsLedgerHistory: [],
    policyDecisionRecords: {},
    policyDecisionsLedgerHistory: [],
    policyDecisionApplications: [],
    ...patch,
  } as any);
}

beforeEach(() => {
  (globalThis as any).localStorage.clear();
  server.tables.clear();
  server.upsertCalls = [];
  server.deleteCalls = [];
  server.selectError.clear();
  server.upsertError.clear();
  server.missingTables = new Set(['coach_blocks', 'user_state', 'sync_tombstones']);
  server.getUserCalls = 0;
  server.getUserDelay = null;
  server.rangeGate = null;
  nav.onLine = true;
  engine.pendingSyncPromise = null;
  engine.currentUser = null;
  engine.retryAttempt = 0;
  if (engine.retryTimer) clearTimeout(engine.retryTimer);
  engine.retryTimer = null;
  useStore.getState().clearAllData();
  seedStore();
});

describe('FUNC-33 sync dedupe race', () => {
  it('concurrent triggers share one placeholder promise synchronously', async () => {
    let release!: () => void;
    server.getUserDelay = new Promise<void>((r) => {
      release = r;
    });
    const p1 = syncEngine.triggerSyncNow();
    const p2 = syncEngine.triggerSyncNow();
    expect(p2).toBe(p1);
    release();
    await p1;
    expect(server.getUserCalls).toBe(1);
  });
});

describe('FUNC-34 generation guard vs in-flight push', () => {
  it('a stale-generation push writes nothing', async () => {
    seedStore({ workouts: [workout('w1')] });
    const staleGen = engine.generation;
    engine.resetSyncSession();
    await engine.pushLocalData('user_1', staleGen);
    expect(server.upsertCalls).toEqual([]);
    expect(server.deleteCalls).toEqual([]);
  });

  it('teardown mid-push stops later steps writing', async () => {
    seedStore({ workouts: [workout('w1')] });
    seedRow('profiles', { id: 'user_1', name: 'Old', updated_at: T1 });
    let release!: () => void;
    server.rangeGate = {
      table: 'profiles',
      promise: new Promise<void>((r) => {
        release = r;
      }),
    };
    const p = syncEngine.triggerSyncNow();
    // Let the run reach the gated profile-stamp fetch in push.
    await vi.waitFor(() => expect(server.rangeGate).toBeNull());
    engine.resetSyncSession();
    release();
    await p;
    // Profile upsert (next write after the gate) and every later
    // step must have been skipped.
    expect(server.upsertCalls.filter((c) => c.table === 'profiles')).toEqual([]);
    expect(server.upsertCalls.filter((c) => c.table === 'workouts')).toEqual([]);
  });
});

describe('FUNC-35 tombstone fetch failure', () => {
  it('non-missing-table error aborts the cycle and keeps local tombstones', async () => {
    server.missingTables.delete('sync_tombstones');
    server.selectError.set('sync_tombstones', {
      code: '42501',
      message: 'permission denied for table sync_tombstones',
    });
    seedStore({ deletedWorkoutIds: ['w-gone'] });
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getSyncStatus()).toBe('error');
    expect(useStore.getState().deletedWorkoutIds).toContain('w-gone');
    expect(server.deleteCalls).toEqual([]);
  });

  it('missing-table still reads as layer unavailable (sync succeeds)', async () => {
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getSyncStatus()).toBe('synced');
  });
});

describe('FUNC-36 offline retry + visibility trigger', () => {
  it('offline trigger with a known user reschedules a retry', async () => {
    engine.currentUser = { id: 'user_1' };
    nav.onLine = false;
    await syncEngine.triggerSyncNow();
    expect(engine.retryTimer).not.toBeNull();
  });

  it('visibilitychange to visible triggers a sync', async () => {
    engine.init();
    const cbs = documentListeners.get('visibilitychange') ?? [];
    expect(cbs.length).toBeGreaterThan(0);
    const before = server.getUserCalls;
    for (const cb of cbs) cb();
    await vi.waitFor(() => expect(server.getUserCalls).toBeGreaterThan(before));
    await engine.pendingSyncPromise;
  });
});

describe('FUNC-37 singleton quarantine', () => {
  it('permanent profile rejection quarantines instead of failing every cycle', async () => {
    seedRow('profiles', { id: 'user_1', name: 'Old', updated_at: T1 });
    server.upsertError.set('profiles', {
      code: '22003',
      message: 'numeric field overflow',
    });
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getSyncStatus()).toBe('synced');
    const quarantined = readSyncQuarantine('user_1');
    expect(quarantined.some((q) => q.collection === 'profiles')).toBe(true);
    const profileAttempts = server.upsertCalls.filter((c) => c.table === 'profiles').length;
    expect(profileAttempts).toBeGreaterThan(0);
    // Second cycle at the same stamp: profile step skipped.
    await syncEngine.triggerSyncNow();
    expect(server.upsertCalls.filter((c) => c.table === 'profiles').length).toBe(
      profileAttempts,
    );
    expect(syncEngine.getSyncStatus()).toBe('synced');
  });

  it('transient singleton errors are not quarantined', () => {
    const quarantined = engine.quarantineSingletonError('user_1', 'coach_blocks', 'sig', {
      code: '57014',
      message: 'statement timeout',
    });
    expect(quarantined).toBe(false);
    expect(readSyncQuarantine('user_1')).toEqual([]);
  });
});

describe('FUNC-38 persist version guard', () => {
  it('missing version normalizes to 0 so migrate runs', () => {
    const raw = JSON.stringify({ state: { profile: null } });
    const verdict = inspectPersistEnvelope(raw, PERSIST_VERSION);
    expect(verdict.kind).toBe('missing-version');
    if (verdict.kind === 'missing-version') {
      expect(JSON.parse(verdict.normalizedRaw).version).toBe(0);
    }
    // migrate treats a non-numeric version as 0 (density migration runs)
    const migrated = migratePersistedState(
      { uiPreferences: { density: 'detailed' } },
      undefined as unknown as number,
    );
    expect((migrated.uiPreferences as any).density).toBe('simple');
  });

  it('future version backs up verbatim and refuses the destructive rewrite', () => {
    const backing = new Map<string, string>();
    const inner = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
      removeItem: (k: string) => {
        backing.delete(k);
      },
    };
    const futureRaw = JSON.stringify({
      state: { profile: null, futureField: { x: 1 } },
      version: PERSIST_VERSION + 1,
    });
    backing.set('ascend_store', futureRaw);
    const guarded = withPersistVersionGuard(inner, PERSIST_VERSION);
    expect(guarded.getItem('ascend_store')).toBe(futureRaw);
    expect(
      (globalThis as any).localStorage.getItem(
        `ascend_store_future_v${PERSIST_VERSION + 1}`,
      ),
    ).toBe(futureRaw);
    guarded.setItem('ascend_store', JSON.stringify({ state: {}, version: PERSIST_VERSION }));
    expect(backing.get('ascend_store')).toBe(futureRaw);
    expect(guarded.isWriteBlocked('ascend_store')).toBe(true);
    // Explicit wipe clears the block.
    guarded.removeItem('ascend_store');
    guarded.setItem('ascend_store', 'fresh');
    expect(backing.get('ascend_store')).toBe('fresh');
  });

  it('migrate passes a future-version state through untouched', () => {
    const state = { healthSummary: { steps: 1 }, futureField: true };
    const out = migratePersistedState(state, PERSIST_VERSION + 1);
    expect(out).toEqual(state);
  });
});

describe('FUNC-41 per-user singleton meta', () => {
  it('baselines are keyed by user and legacy global is not adopted', () => {
    writeCoachBlocksSyncMeta(
      { sig: 'sig-a', remoteStamp: T1, localEditedAt: null },
      'user_a',
    );
    expect(readCoachBlocksSyncMeta('user_a')?.sig).toBe('sig-a');
    expect(readCoachBlocksSyncMeta('user_b')).toBeNull();
    expect(coachBlocksSyncMetaKey('user_a')).toBe(
      `${COACH_BLOCKS_SYNC_META_KEY}:user_a`,
    );
    // A legacy global baseline cannot be attributed to a user.
    (globalThis as any).localStorage.setItem(
      COACH_BLOCKS_SYNC_META_KEY,
      JSON.stringify({ sig: 'legacy', remoteStamp: null, localEditedAt: null }),
    );
    expect(readCoachBlocksSyncMeta('user_b')).toBeNull();
  });
});

describe('FUNC-43 unhandled rejections', () => {
  it('a throwing sync listener breaks neither subscribe nor trigger', async () => {
    const unsub = syncEngine.subscribe(() => {
      throw new Error('listener boom');
    });
    await expect(syncEngine.triggerSyncNow()).resolves.toBeUndefined();
    unsub();
  });
});

describe('FUNC-44 disaster-recovery preserveStamps', () => {
  const backup = () => ({
    profile: { ...profile, updatedAt: T1 },
    workouts: [workout('w-old', { updatedAt: T1 })],
    meals: [
      { id: 'm-old', name: 'Meal', date: '2026-12-01', foods: [], updatedAt: T1 },
    ],
    prs: [],
    bodyMetrics: [],
    plannedWorkouts: [],
  });

  it('preserveStamps keeps snapshot stamps', () => {
    const ok = useStore.getState().importAllData(backup(), {
      archiveFirst: false,
      preserveStamps: true,
    });
    expect(ok).toBe(true);
    const s = useStore.getState();
    expect(s.profile?.updatedAt).toBe(T1);
    expect(s.workouts[0]?.updatedAt).toBe(T1);
    expect(s.meals[0]?.updatedAt).toBe(T1);
  });

  it('user restore still re-stamps now', () => {
    const ok = useStore.getState().importAllData(backup(), { archiveFirst: false });
    expect(ok).toBe(true);
    const s = useStore.getState();
    expect(s.workouts[0]?.updatedAt).not.toBe(T1);
    expect(Date.parse(s.workouts[0]?.updatedAt ?? '')).toBeGreaterThan(Date.parse(T2));
  });
});

describe('FUNC-57 delete/update/insert guards + derived refresh', () => {
  it('deleting nonexistent ids mints no tombstones', () => {
    const s = useStore.getState();
    s.deleteWorkout('nope');
    s.deleteMeal('nope');
    s.deletePR('nope');
    s.deleteBodyMetric('nope');
    s.deletePlannedWorkout('nope');
    const after = useStore.getState();
    expect(after.deletedWorkoutIds).toEqual([]);
    expect(after.deletedMealIds).toEqual([]);
    expect(after.deletedPrIds).toEqual([]);
    expect(after.deletedBodyMetricIds).toEqual([]);
    expect(after.deletedPlanIds).toEqual([]);
  });

  it('NaN insert index appends instead of splicing at 0', () => {
    expect(clampInsertIndex(NaN, 3)).toBe(3);
    expect(clampInsertIndex(Infinity, 3)).toBe(3);
    seedStore({ workouts: [workout('w1'), workout('w2')] });
    useStore.getState().insertWorkoutAt(workout('w3'), NaN);
    expect(useStore.getState().workouts.map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
  });

  it('deleteWorkout refreshes streak/model and prunes derived decisions/policy', () => {
    const refreshStreak = vi.fn();
    const refreshAthleteModel = vi.fn();
    seedStore({
      workouts: [workout('w1')],
      trainingDecisions: {
        Squat: { id: 'dec1', exerciseName: 'Squat', date: '2026-12-01' },
      },
      policyDecisionRecords: {
        dec_squat_20261201_w_w1_v0: { id: 'dec_squat_20261201_w_w1_v0' },
      },
      policyDecisionsLedgerHistory: [{ id: 'dec_squat_20261201_w_w1_v0' }],
      policyDecisionApplications: [
        { id: 'app1', decisionId: 'dec_squat_20261201_w_w1_v0' },
      ],
    });
    useStore.setState({ refreshStreak, refreshAthleteModel } as any);
    useStore.getState().deleteWorkout('w1');
    const s = useStore.getState();
    expect(s.workouts).toEqual([]);
    expect(s.deletedWorkoutIds).toContain('w1');
    expect(refreshStreak).toHaveBeenCalled();
    expect(refreshAthleteModel).toHaveBeenCalled();
    // No remaining Squat history: decision dropped, policy pruned.
    expect(s.trainingDecisions.Squat).toBeUndefined();
    expect(s.policyDecisionRecords).toEqual({});
    expect(s.policyDecisionsLedgerHistory).toEqual([]);
    expect(s.policyDecisionApplications).toEqual([]);
  });

  it('deleteMeal refreshes the streak; update of missing meal is a no-op', () => {
    const refreshStreak = vi.fn();
    seedStore({
      meals: [{ id: 'm1', name: 'Meal', date: '2026-12-01', foods: [] }],
    });
    useStore.setState({ refreshStreak } as any);
    useStore.getState().updateMeal('missing', { name: 'X' } as any);
    expect(refreshStreak).not.toHaveBeenCalled();
    useStore.getState().deleteMeal('m1');
    expect(refreshStreak).toHaveBeenCalled();
    expect(useStore.getState().deletedMealIds).toContain('m1');
  });
});

describe('FUNC-61 shape/draft gaps', () => {
  it('invalid/future draft timestamps are repaired', () => {
    const future = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    const { state } = sanitizeStateSlices({
      activeWorkoutDraft: {
        date: '2026-12-01',
        exercises: [],
        savedAt: future,
        sessionStartTime: Date.now() + 7 * 24 * 3600 * 1000,
      },
    });
    const draft = state.activeWorkoutDraft as any;
    expect(Date.parse(draft.savedAt)).toBeLessThanOrEqual(Date.now() + 1000);
    expect(draft.sessionStartTime).toBeLessThanOrEqual(Date.now() + 1000);

    const bad = sanitizeStateSlices({
      activeWorkoutDraft: { date: '2026-12-01', exercises: [], savedAt: 'junk' },
    });
    expect(
      Number.isFinite(Date.parse((bad.state.activeWorkoutDraft as any).savedAt)),
    ).toBe(true);
  });

  it('id-less synced rows drop and wrong-shape scalars coerce', () => {
    const { state, report } = sanitizeStateSlices({
      workouts: [{ name: 'no id', exercises: [] }, workout('w1')],
      lastActiveTab: { tab: 'home' },
      progressPhotos: 'nope',
    });
    expect((state.workouts as any[]).map((w) => w.id)).toEqual(['w1']);
    expect(report.dropped.workouts).toBe(1);
    expect('lastActiveTab' in state).toBe(false);
    expect('progressPhotos' in state).toBe(false);
  });

  it('import clears the current draft when the backup has none', () => {
    seedStore({
      activeWorkoutDraft: {
        date: '2026-12-01',
        exercises: [],
        savedAt: T2,
        sessionStartTime: Date.parse(T2),
      },
    });
    const ok = useStore.getState().importAllData(
      { profile, workouts: [], meals: [], prs: [] },
      { archiveFirst: false },
    );
    expect(ok).toBe(true);
    expect(useStore.getState().activeWorkoutDraft).toBeNull();
  });
});
