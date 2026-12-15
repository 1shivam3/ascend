import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

/**
 * Batch 15A (Phase 3 personas, Neha + Chaos C3):
 * - P3-N1 user_state / coach_blocks per-slice merge (water on
 *   phone A + check-in on phone B both survive; old payloads
 *   without slice stamps still merge daily logs by date key).
 * - P3-N2 follower takeover / auto-promotion rehydrates first.
 * - P3-N4 cross-account archive failure blocks the wipe.
 * - P3-N3 previous account's tombstones don't eat the new
 *   account's deterministic-id rows.
 * - P3-C3 far-future stamps are untrusted ordering evidence.
 */

class MockStorage {
  private store = new Map<string, string>();
  failKeys = new Set<string>();
  getItem(k: string) {
    return this.store.has(k) ? this.store.get(k)! : null;
  }
  setItem(k: string, v: string) {
    if (this.failKeys.has(k)) throw new Error('QuotaExceededError');
    this.store.set(k, String(v));
  }
  removeItem(k: string) {
    this.store.delete(k);
  }
  clear() {
    this.store.clear();
    this.failKeys.clear();
  }
  get length() {
    return this.store.size;
  }
  key(i: number) {
    return [...this.store.keys()][i] ?? null;
  }
}

const localMock = new MockStorage();
const sessionMock = new MockStorage();

beforeAll(() => {
  (globalThis as any).localStorage = localMock;
  (globalThis as any).sessionStorage = sessionMock;
  (globalThis as any).window = globalThis;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    writable: true,
    configurable: true,
  });
});

interface ServerRow {
  id: string;
  [k: string]: unknown;
}

const server = {
  tables: new Map<string, Map<string, ServerRow>>(),
  upsertCalls: [] as { table: string; ids: string[] }[],
};

let sessionUser: Record<string, unknown> = {
  id: 'account-b',
  email: 'b@example.com',
  user_metadata: {},
  app_metadata: {},
};

function tableRows(table: string): ServerRow[] {
  if (!server.tables.has(table)) server.tables.set(table, new Map());
  return [...server.tables.get(table)!.values()];
}

function seedRow(table: string, row: ServerRow) {
  if (!server.tables.has(table)) server.tables.set(table, new Map());
  server.tables.get(table)!.set(row.id, { ...row });
}

function selectBuilder(table: string) {
  const b: any = {
    eq: () => b,
    order: () => b,
    limit: () => b,
    range: async (from: number, to: number) => ({
      data: tableRows(table).slice(from, to + 1),
      error: null,
    }),
    maybeSingle: async () => ({ data: tableRows(table)[0] ?? null, error: null }),
    then: (res: any, rej: any) =>
      Promise.resolve({ data: tableRows(table), error: null }).then(res, rej),
  };
  return b;
}

const mockClient = {
  auth: {
    getUser: async () => ({ data: { user: sessionUser }, error: null }),
    getSession: async () => ({
      data: { session: { user: sessionUser, access_token: 'tok' } },
      error: null,
    }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    signOut: async () => ({ error: null }),
  },
  from: (table: string) => ({
    select: () => selectBuilder(table),
    upsert: async (rowsIn: any) => {
      const rows: any[] = Array.isArray(rowsIn) ? rowsIn : [rowsIn];
      server.upsertCalls.push({ table, ids: rows.map((r: any) => r.id) });
      if (!server.tables.has(table)) server.tables.set(table, new Map());
      const t = server.tables.get(table)!;
      for (const row of rows) t.set(row.id, { ...row });
      return { error: null };
    },
    delete: () => {
      const del: any = {
        eq: () => del,
        in: async (_col: string, ids: string[]) => {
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

const tabGuard = {
  suppress: false,
  otherLeader: false,
  shouldSuppressWrites: () => tabGuard.suppress,
  isOtherLeaderActive: () => tabGuard.otherLeader,
  isProvenLeader: () => !tabGuard.suppress && !tabGuard.otherLeader,
  isLeader: () => !tabGuard.suppress,
  hasOtherTab: () => tabGuard.otherLeader,
  takeOver: vi.fn(),
  subscribe: () => () => {},
  start: () => {},
};

vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => mockClient,
}));
// Real tab-leader module (P3-N2 tests drive TabLeaderGuard), with
// only the singleton getter stubbed for the sync engine.
vi.mock('@/lib/tab-leader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tab-leader')>();
  return { ...actual, getTabLeaderGuard: () => tabGuard };
});

import {
  syncEngine,
  mergeUserStateSlices,
  mergeCoachBlocksState,
  coachBlocksStateFromPayload,
  userStatePayloadFromState,
  userStateSignature,
  sliceSignatures,
  nextSingletonSyncMeta,
  writeUserStateSyncMeta,
  sanitizeTombstoneStamps,
  USER_STATE_SLICE_KEYS,
  type CoachBlocksSyncMeta,
} from '@/lib/supabase/sync';
import {
  parseEditStamp,
  resolvePullWinner,
  shouldPushRow,
  resolveDeleteVsEdit,
  dedupeBodyMetricsByDate,
  MAX_CLOCK_SKEW_MS,
} from '@/lib/supabase/reconcile';
import { useStore, buildFreshHistoryState } from '@/lib/store';
import { cancelMainStorePersist } from '@/lib/debounced-persist';
import { getInitialCoachBlocksState } from '@/lib/block-engine';
import {
  TabLeaderGuard,
  setTabPromotionHandler,
  STALE_MS,
  type BroadcastChannelLike,
  type TabLeaderDeps,
} from '@/lib/tab-leader';

const engine = syncEngine as any;
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';
const T3 = '2026-12-03T10:00:00.000Z';
const NOW = Date.parse('2026-12-15T10:00:00.000Z');

const freshRecord = () =>
  buildFreshHistoryState() as unknown as Record<string, unknown>;

function baselineMeta(
  baseline: Record<string, unknown>,
  sliceStamps: Record<string, string | null> = {},
): CoachBlocksSyncMeta {
  return {
    sig: userStateSignature(baseline),
    remoteStamp: T1,
    localEditedAt: null,
    sliceSigs: sliceSignatures(baseline, USER_STATE_SLICE_KEYS),
    sliceStamps,
  };
}

const profileRow = (id: string, name: string) => ({
  id,
  name,
  gender: 'male',
  bodyweight_kg: 72,
  bodyweight_lbs: 159,
  height_cm: 178,
  unit: 'kg',
  goals: ['build_muscle'],
  diet_preference: 'vegetarian',
  created_at: T1,
  updated_at: T1,
});

const localProfile = (id: string, name: string) =>
  ({
    id,
    name,
    gender: 'male',
    bodyweightKg: 72,
    bodyweightLbs: 159,
    heightCm: 178,
    unit: 'kg',
    goals: ['build_muscle'],
    dietPreference: 'vegetarian',
    createdAt: T1,
    updatedAt: T2,
  }) as never;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  cancelMainStorePersist();
  localMock.clear();
  sessionMock.clear();
  server.tables.clear();
  server.upsertCalls = [];
  tabGuard.suppress = false;
  tabGuard.otherLeader = false;
  sessionUser = {
    id: 'account-b',
    email: 'b@example.com',
    user_metadata: {},
    app_metadata: {},
  };
  useStore.getState().clearAllData({ convergeOnly: true });
  cancelMainStorePersist();
  localMock.clear();
  engine.pendingSyncPromise = null;
  engine.dirtyDuringSync = false;
  engine.currentUser = { id: 'account-b', email: 'b@example.com', isAnonymous: false };
  engine.pendingMergeChoiceFor = null;
  clearTimeout(engine.retryTimer);
  clearTimeout(engine.debounceTimer);
});

afterEach(() => {
  clearTimeout(engine.retryTimer);
  clearTimeout(engine.debounceTimer);
  cancelMainStorePersist();
  setTabPromotionHandler(null);
  vi.restoreAllMocks();
});

// ─── P3-N1: per-slice user_state merge (pure) ───────────────────────────────

describe('P3-N1 user_state per-slice merge', () => {
  it('water on phone A + check-in on phone B both survive', () => {
    const baseline = freshRecord();
    const localA = { ...baseline, waterLogs: { '2026-12-14': 2000 } };
    const remoteB = {
      ...baseline,
      dailyCheckins: { '2026-12-14': { energy: 4 } },
    };
    const merged = mergeUserStateSlices({
      local: localA,
      remotePayload: userStatePayloadFromState(remoteB, { dailyCheckins: T2 }),
      remoteUpdatedAt: T2,
      meta: baselineMeta(baseline, { waterLogs: T2 }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect(merged.slices.waterLogs).toEqual({ '2026-12-14': 2000 });
    expect(merged.slices.dailyCheckins).toEqual({ '2026-12-14': { energy: 4 } });
  });

  it('old payload without slice stamps + old meta still merges daily logs by date', () => {
    const baseline = freshRecord();
    const localA = {
      ...baseline,
      waterLogs: { '2026-12-14': 2000 },
      customFoods: [{ id: 'food-a', name: 'A food' }],
    };
    const remoteB: Record<string, unknown> = {
      ...baseline,
      dailyCheckins: { '2026-12-14': { energy: 4 } },
      waterLogs: { '2026-12-13': 1500 },
    };
    // Pre-P3-N1 payload shape: no sliceStamps field at all.
    const oldPayload = {
      v: 1,
      slices: Object.fromEntries(
        USER_STATE_SLICE_KEYS.map((k) => [k, remoteB[k] ?? null]),
      ),
      tombstoneStamps: {},
    };
    const merged = mergeUserStateSlices({
      local: localA,
      remotePayload: oldPayload,
      remoteUpdatedAt: T2,
      // Pre-P3-N1 meta: whole-doc fields only.
      meta: { sig: userStateSignature(baseline), remoteStamp: T1, localEditedAt: T2 },
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    // Different days union; the check-in survives; local custom
    // food (non-daily, keep-local safe side) survives.
    expect(merged.slices.waterLogs).toEqual({
      '2026-12-13': 1500,
      '2026-12-14': 2000,
    });
    expect(merged.slices.dailyCheckins).toEqual({ '2026-12-14': { energy: 4 } });
    expect(merged.slices.customFoods).toEqual([{ id: 'food-a', name: 'A food' }]);
  });

  it('both-changed non-daily slice is per-slice LWW by edit stamp', () => {
    const baseline = {
      ...freshRecord(),
      macroGoals: { calories: 2200, proteinG: 160, carbsG: 250, fatG: 70 },
    };
    const localNewer = {
      ...baseline,
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
    };
    const remoteOlder = {
      ...baseline,
      macroGoals: { calories: 2400, proteinG: 170, carbsG: 270, fatG: 75 },
    };
    const merged = mergeUserStateSlices({
      local: localNewer,
      remotePayload: userStatePayloadFromState(remoteOlder, { macroGoals: T2 }),
      remoteUpdatedAt: T2,
      meta: baselineMeta(baseline, { macroGoals: T3 }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect((merged.slices.macroGoals as any).calories).toBe(2600);

    const mergedReverse = mergeUserStateSlices({
      local: remoteOlder,
      remotePayload: userStatePayloadFromState(localNewer, { macroGoals: T3 }),
      remoteUpdatedAt: T3,
      meta: baselineMeta(baseline, { macroGoals: T2 }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect((mergedReverse.slices.macroGoals as any).calories).toBe(2600);
  });

  it('same-day water edited on both phones goes to the newer stamp, other days union', () => {
    const baseline = { ...freshRecord(), waterLogs: { '2026-12-12': 1000 } };
    const local = {
      ...baseline,
      waterLogs: { '2026-12-12': 1000, '2026-12-14': 2000 },
    };
    const remote = {
      ...baseline,
      waterLogs: { '2026-12-12': 1000, '2026-12-13': 1500, '2026-12-14': 500 },
    };
    const merged = mergeUserStateSlices({
      local,
      remotePayload: userStatePayloadFromState(remote, { waterLogs: T2 }),
      remoteUpdatedAt: T2,
      meta: baselineMeta(baseline, { waterLogs: T3 }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect(merged.slices.waterLogs).toEqual({
      '2026-12-12': 1000,
      '2026-12-13': 1500,
      '2026-12-14': 2000,
    });
  });

  it('fresh device adopts remote slices; deliberate clear propagates', () => {
    const remote = {
      ...freshRecord(),
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
      waterLogs: { '2026-12-14': 2000 },
    };
    const adopted = mergeUserStateSlices({
      local: freshRecord(),
      remotePayload: userStatePayloadFromState(remote, {
        macroGoals: T2,
        waterLogs: T2,
      }),
      remoteUpdatedAt: T2,
      meta: null,
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect((adopted.slices.macroGoals as any).calories).toBe(2600);
    expect(adopted.slices.waterLogs).toEqual({ '2026-12-14': 2000 });

    // Local cleared water (baseline had it, remote unchanged):
    // the deletion propagates instead of resurrecting.
    const baseline = { ...freshRecord(), waterLogs: { '2026-12-14': 2000 } };
    const cleared = mergeUserStateSlices({
      local: freshRecord(),
      remotePayload: userStatePayloadFromState(baseline, { waterLogs: T1 }),
      remoteUpdatedAt: T1,
      meta: baselineMeta(baseline, { waterLogs: T3 }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect(cleared.slices.waterLogs).toEqual({});
  });

  it('cross-account merge takes the new account document wholesale', () => {
    const remote = {
      ...freshRecord(),
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
    };
    const merged = mergeUserStateSlices({
      local: freshRecord(),
      remotePayload: userStatePayloadFromState(remote, { macroGoals: T2 }),
      remoteUpdatedAt: T2,
      meta: baselineMeta(freshRecord(), { macroGoals: T3 }),
      isCrossAccountSwitch: true,
      nowMs: NOW,
    })!;
    expect((merged.slices.macroGoals as any).calories).toBe(2600);
  });

  it('subscription stamps changed slices, not reverts; slate reset clears stamps', () => {
    const fresh = freshRecord();
    const edited = { ...fresh, waterLogs: { '2026-12-14': 2000 } };
    const meta = nextSingletonSyncMeta({
      meta: baselineMeta(fresh),
      prevSlices: fresh,
      nextSlices: edited,
      keys: USER_STATE_SLICE_KEYS,
      freshSlices: fresh,
      wholeSignature: userStateSignature(edited),
      nowIso: T2,
    })!;
    expect(meta.sliceStamps?.waterLogs).toBe(T2);

    // Reverting to baseline content is not a new edit.
    const reverted = nextSingletonSyncMeta({
      meta,
      prevSlices: edited,
      nextSlices: fresh,
      keys: USER_STATE_SLICE_KEYS,
      freshSlices: fresh,
      wholeSignature: userStateSignature(fresh),
      nowIso: T3,
    })!;
    expect(reverted.sliceStamps?.waterLogs).toBe(T2);
    expect(reverted.localEditedAt).toBeNull();

    // Whole-slate reset (profile leaves in the same transition)
    // clears stamps so the reset device reads as fresh.
    const reset = nextSingletonSyncMeta({
      meta,
      prevSlices: edited,
      nextSlices: fresh,
      keys: USER_STATE_SLICE_KEYS,
      freshSlices: fresh,
      wholeSignature: userStateSignature(fresh),
      nowIso: T3,
      isResetTransition: true,
    })!;
    expect(reset.sliceStamps?.waterLogs).toBeUndefined();
    expect(reset.sliceSigs?.waterLogs).toBeUndefined();
  });
});

describe('P3-N1 coach_blocks per-slice merge', () => {
  it('active block on A + plateau proposal on B both survive; dismissed carried', () => {
    const initial = getInitialCoachBlocksState();
    const localA = {
      ...initial,
      activeBlock: { proposalId: 'block-a' } as never,
    };
    const remoteB = {
      ...initial,
      plateauProposals: [{ id: 'plateau-b' }] as never,
      dismissedProposals: [{ id: 'dismissed-b', status: 'dismissed' }] as never,
      compactedBlockCount: 2,
    };
    const meta: CoachBlocksSyncMeta = {
      sig: 'baseline',
      remoteStamp: T1,
      localEditedAt: null,
      sliceSigs: sliceSignatures(
        initial as unknown as Record<string, unknown>,
        ['pendingProposal', 'activeBlock', 'pastBlocks', 'adoptedPlans', 'plateauProposals', 'dismissedProposals', 'compactedBlockCount'],
      ),
      sliceStamps: { activeBlock: T2 },
    };
    const merged = mergeCoachBlocksState({
      local: localA,
      remote: remoteB,
      remotePayload: {
        ...remoteB,
        __sliceStamps: { plateauProposals: T2, dismissedProposals: T2 },
      },
      remoteUpdatedAt: T2,
      meta,
      isCrossAccountSwitch: false,
      nowMs: NOW,
    });
    expect((merged.state.activeBlock as any)?.proposalId).toBe('block-a');
    expect(merged.state.plateauProposals).toHaveLength(1);
    expect(merged.state.dismissedProposals).toHaveLength(1);
    expect(merged.state.compactedBlockCount).toBe(2);

    // The payload parser no longer drops dismissed/compacted.
    const parsed = coachBlocksStateFromPayload(
      JSON.parse(JSON.stringify(remoteB)),
    )!;
    expect(parsed.dismissedProposals).toHaveLength(1);
    expect(parsed.compactedBlockCount).toBe(2);
  });
});

describe('P3-N1 engine: pull+push merge lands on both sides', () => {
  it('local water + remote check-in converge locally and on the server', async () => {
    const baseline = freshRecord();
    seedRow('profiles', profileRow('account-b', 'Bee'));
    seedRow('user_state', {
      id: 'account-b',
      user_id: 'account-b',
      payload: userStatePayloadFromState(
        { ...baseline, dailyCheckins: { '2026-12-14': { energy: 4 } } },
        { dailyCheckins: T2 },
      ),
      updated_at: T2,
    });
    writeUserStateSyncMeta(baselineMeta(baseline, { waterLogs: T3 }), 'account-b');
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-b', 'Bee'),
      waterLogs: { '2026-12-14': 2000 },
    } as never);

    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    const s = useStore.getState() as any;
    expect(s.waterLogs).toEqual({ '2026-12-14': 2000 });
    expect(s.dailyCheckins).toEqual({ '2026-12-14': { energy: 4 } });
    const serverPayload = tableRows('user_state')[0].payload as any;
    expect(serverPayload.slices.waterLogs).toEqual({ '2026-12-14': 2000 });
    expect(serverPayload.slices.dailyCheckins).toEqual({
      '2026-12-14': { energy: 4 },
    });
    expect(serverPayload.sliceStamps.waterLogs).toBe(T3);
    expect(serverPayload.sliceStamps.dailyCheckins).toBe(T2);
  });
});

// ─── P3-N4 / P3-N3: cross-account switch ────────────────────────────────────

describe('P3-N4 cross-account archive failure blocks the wipe', () => {
  function seedSwitch() {
    seedRow('profiles', profileRow('account-b', 'Bee'));
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-a', 'Ay'),
      workouts: [{ id: 'w-a', date: '2026-12-10', exercises: [] }],
      macroGoals: { calories: 2000, proteinG: 150, carbsG: 200, fatG: 70 },
    } as never);
  }

  it('quota-failed archive aborts before any wipe, with an honest error', async () => {
    seedSwitch();
    localMock.failKeys.add('ascend_archived_history');

    await engine.triggerSyncNow();
    clearTimeout(engine.retryTimer);

    expect(syncEngine.getStatus().status).toBe('error');
    expect(syncEngine.getStatus().error).toMatch(/archive the previous account/i);
    // Previous account fully intact; nothing pushed for B.
    expect(useStore.getState().profile?.id).toBe('account-a');
    expect(useStore.getState().workouts).toHaveLength(1);
    expect((useStore.getState() as any).macroGoals?.calories).toBe(2000);
    expect(server.upsertCalls).toEqual([]);

    // Space freed: the retry archives and the switch completes.
    localMock.failKeys.clear();
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    expect(useStore.getState().workouts).toHaveLength(0);
  });

  it('nothing to lose: failed archive of an empty slate does not wedge the switch', async () => {
    seedRow('profiles', profileRow('account-b', 'Bee'));
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-a', 'Ay'),
    } as never);
    localMock.failKeys.add('ascend_archived_history');

    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
  });
});

describe('P3-N3 cross-account tombstone filter', () => {
  it("account 1 deleting template plan_push_day does not eat account 2's Push Day", async () => {
    seedRow('profiles', profileRow('account-b', 'Bee'));
    seedRow('planned_workouts', {
      id: 'plan_push_day',
      user_id: 'account-b',
      name: 'Push Day',
      exercises: [],
      created_at: T1,
      updated_at: T1,
    });
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-a', 'Ay'),
      deletedPlanIds: ['plan_push_day'],
      deletedBodyMetricIds: ['metric-shared-id'],
      workouts: [{ id: 'w-a', date: '2026-12-10', exercises: [] }],
    } as never);

    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    expect(
      useStore.getState().plannedWorkouts.map((p: any) => p.id),
    ).toContain('plan_push_day');
    // Previous account's tombstones do not carry over.
    expect(useStore.getState().deletedPlanIds).toEqual([]);
    expect(useStore.getState().deletedBodyMetricIds).toEqual([]);
  });
});

// ─── P3-N2: follower promotion rehydrates ───────────────────────────────────

class FakeStorage {
  private map = new Map<string, string>();
  getItem = (k: string) => (this.map.has(k) ? this.map.get(k)! : null);
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
}

class FakeBus {
  channels = new Set<FakeChannel>();
  deliver(from: FakeChannel, msg: unknown) {
    for (const ch of this.channels) {
      if (ch !== from) ch.onmessage?.({ data: msg });
    }
  }
}

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(private bus: FakeBus) {
    bus.channels.add(this);
  }
  postMessage = (msg: unknown) => this.bus.deliver(this, msg);
  close = () => void this.bus.channels.delete(this);
}

function makeTab(shared: { storage: FakeStorage; bus: FakeBus; now: { t: number } }) {
  const timers: Array<() => void> = [];
  const unloadCbs: Array<() => void> = [];
  let idCounter = 0;
  const deps: TabLeaderDeps = {
    storage: shared.storage,
    now: () => shared.now.t,
    setInterval: (cb) => {
      timers.push(cb);
      return timers.length;
    },
    clearInterval: () => {},
    createChannel: () => new FakeChannel(shared.bus),
    newId: () => `tab-${++idCounter}-${Math.random().toString(36).slice(2, 7)}`,
    addUnloadListener: (cb) => void unloadCbs.push(cb),
  };
  const guard = new TabLeaderGuard(deps);
  return {
    guard,
    tick: () => timers.forEach((cb) => cb()),
    unload: () => unloadCbs.forEach((cb) => cb()),
  };
}

describe('P3-N2 follower takeover / auto-promotion rehydrates', () => {
  it('banner takeover, bye auto-promotion and stale-tick claim all notify; initial election and purge opt-out do not', () => {
    const shared = {
      storage: new FakeStorage(),
      bus: new FakeBus(),
      now: { t: 1_000_000 },
    };
    const onPromote = vi.fn();
    setTabPromotionHandler(onPromote);

    const a = makeTab(shared);
    a.guard.start();
    // Initial election: no rehydrate (boot hydration covers it).
    expect(onPromote).not.toHaveBeenCalled();
    expect(a.guard.isLeader()).toBe(true);

    const b = makeTab(shared);
    b.guard.start();
    expect(b.guard.shouldSuppressWrites()).toBe(true);
    expect(onPromote).not.toHaveBeenCalled();

    // Banner takeover: follower rehydrates before writing.
    b.guard.takeOver();
    expect(onPromote).toHaveBeenCalledTimes(1);
    expect(b.guard.isLeader()).toBe(true);
    expect(a.guard.shouldSuppressWrites()).toBe(true);

    // Leader exit (bye): follower auto-promotes + rehydrates.
    b.unload();
    expect(onPromote).toHaveBeenCalledTimes(2);
    expect(a.guard.isLeader()).toBe(true);

    // Stale-record tick claim: c follows a, a dies silently
    // (record goes stale), c's tick promotes + rehydrates.
    const c = makeTab(shared);
    c.guard.start();
    expect(c.guard.shouldSuppressWrites()).toBe(true);
    shared.now.t += STALE_MS + 1;
    c.tick();
    expect(onPromote).toHaveBeenCalledTimes(3);
    expect(c.guard.isLeader()).toBe(true);

    // Purge re-claim opt-out: no rehydrate (disk just purged).
    const d = makeTab(shared);
    d.guard.start();
    expect(d.guard.shouldSuppressWrites()).toBe(true);
    d.guard.takeOver({ skipPromotionHandler: true });
    expect(onPromote).toHaveBeenCalledTimes(3);
    expect(d.guard.isLeader()).toBe(true);
  });
});

// ─── P3-C3: clock-skew LWW poison ───────────────────────────────────────────

describe('P3-C3 far-future stamps are untrusted', () => {
  const legit = new Date(NOW - 24 * 60 * 60 * 1000).toISOString();
  const newerLegit = new Date(NOW - 60 * 60 * 1000).toISOString();
  const poison = new Date(NOW + 365 * 24 * 60 * 60 * 1000).toISOString();

  it('parseEditStamp rejects far-future, keeps within-skew fast clocks', () => {
    expect(parseEditStamp(poison, NOW)).toBeNull();
    const fastClock = new Date(NOW + MAX_CLOCK_SKEW_MS - 1000).toISOString();
    expect(parseEditStamp(fastClock, NOW)).toBe(NOW + MAX_CLOCK_SKEW_MS - 1000);
    expect(parseEditStamp(legit, NOW)).toBe(NOW - 24 * 60 * 60 * 1000);
    expect(parseEditStamp('not-a-date', NOW)).toBeNull();
    expect(parseEditStamp(null, NOW)).toBeNull();
  });

  it('a +1yr stamp cannot outrank a credible edit in either direction', () => {
    // Use real-clock-relative stamps for the now-implicit helpers.
    const realLegit = new Date(Date.now() - 60_000).toISOString();
    const realPoison = new Date(
      Date.now() + 365 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(resolvePullWinner(realLegit, realPoison)).toBe('local');
    expect(shouldPushRow(realPoison, realLegit)).toBe(false);
    expect(shouldPushRow(realLegit, realPoison)).toBe(true);
    // Delete-vs-edit: future delete loses to a credible edit;
    // credible delete beats a future-stamped edit.
    expect(resolveDeleteVsEdit(realPoison, realLegit)).toBe('keep');
    expect(resolveDeleteVsEdit(realLegit, realPoison)).toBe('delete');
  });

  it('body-metric dedupe and tombstone-stamp sanitize distrust future stamps', () => {
    const realLegit = new Date(Date.now() - 60_000).toISOString();
    const realPoison = new Date(
      Date.now() + 365 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const { rows, supersededIds } = dedupeBodyMetricsByDate([
      { id: 'poisoned', date: '2026-12-14', updatedAt: realPoison },
      { id: 'legit', date: '2026-12-14', updatedAt: realLegit },
    ]);
    expect(rows.map((r) => r.id)).toEqual(['legit']);
    expect(supersededIds).toEqual(['poisoned']);

    expect(
      sanitizeTombstoneStamps({
        'workouts:poisoned': realPoison,
        'workouts:legit': realLegit,
      }),
    ).toEqual({ 'workouts:legit': realLegit });
  });

  it('per-slice merge: future slice stamp loses to a credible stamp', () => {
    const baseline = {
      ...freshRecord(),
      macroGoals: { calories: 2200, proteinG: 160, carbsG: 250, fatG: 70 },
    };
    const local = {
      ...baseline,
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
    };
    const remote = {
      ...baseline,
      macroGoals: { calories: 9999, proteinG: 999, carbsG: 999, fatG: 999 },
    };
    const merged = mergeUserStateSlices({
      local,
      remotePayload: userStatePayloadFromState(remote, { macroGoals: poison }),
      remoteUpdatedAt: poison,
      meta: baselineMeta(baseline, { macroGoals: newerLegit }),
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect((merged.slices.macroGoals as any).calories).toBe(2600);
    expect(legit).toBeTruthy();
  });
});
