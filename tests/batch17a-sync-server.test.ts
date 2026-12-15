import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Batch 17 cluster A (sync/server) regressions:
 * 1 P4-N1G habit-only guest merge gate + no-baseline cloud win
 * 2 P4-N1C singleton CAS re-merge (user_state + coach_blocks)
 * 3 P4-P1S diet provenance sync
 * 4 P4-H2 caps arithmetic < 500 MB/account + SQL lock/runbook
 * 5 P4-H1E refused sign-in link surface + intent consumption
 * 6 P4-N1X conflict log + notice
 * 7 follower copy/promotion-pending, 8 archive edges,
 * 9 telemetry ?code= scrub, 10 ai-report classification,
 * 11 barcode cache/chain-stop, 12 image dimension caps.
 */

class MockStorage {
  private store = new Map<string, string>();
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
  (globalThis as any).history = { replaceState: () => {} };
  (globalThis as any).location = {
    href: 'https://ascend.example/',
    pathname: '/',
    search: '',
    hash: '',
    origin: 'https://ascend.example',
  };
  (globalThis as any).dispatchEvent = () => true;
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
  maybeSingleCalls: new Map<string, number>(),
  // Test hook: runs before a maybeSingle read resolves; may
  // mutate the server row to simulate a concurrent push.
  onMaybeSingle: null as null | ((table: string, call: number) => void),
};

let sessionUser: Record<string, unknown> = {
  id: 'account-b',
  email: 'b@example.com',
  user_metadata: {},
  app_metadata: {},
};
let exchangeError: { message: string } | null = null;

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
    maybeSingle: async () => {
      const call = (server.maybeSingleCalls.get(table) ?? 0) + 1;
      server.maybeSingleCalls.set(table, call);
      server.onMaybeSingle?.(table, call);
      return { data: tableRows(table)[0] ?? null, error: null };
    },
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
    exchangeCodeForSession: async () => ({ error: exchangeError }),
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
vi.mock('@/lib/tab-leader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tab-leader')>();
  return { ...actual, getTabLeaderGuard: () => tabGuard };
});

import {
  syncEngine,
  mergeUserStateSlices,
  userStatePayloadFromState,
  userStateSignature,
  sliceSignatures,
  writeUserStateSyncMeta,
  readUserStateSyncMeta,
  localDeviceHasMergeableData,
  mergeChoiceDataSignature,
  evaluateSignInMergeGate,
  resolveDietProvenance,
  crossAccountArchiveRequired,
  recordSliceDiscards,
  readSyncConflicts,
  USER_STATE_SLICE_KEYS,
  type CoachBlocksSyncMeta,
} from '@/lib/supabase/sync';
import { readSyncConflictNotice } from '@/lib/sync-conflict-notice';
import { useStore, buildFreshHistoryState } from '@/lib/store';
import { cancelMainStorePersist } from '@/lib/debounced-persist';
import { getInitialCoachBlocksState } from '@/lib/block-engine';
import { TabLeaderGuard, setTabPromotionHandler } from '@/lib/tab-leader';
import { appendArchive, readArchiveGenerations } from '@/lib/history-fork';
import { en } from '@/lib/i18n/en';
import { hi } from '@/lib/i18n/hi';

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

const profileRow = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: 'Bee',
  gender: 'male',
  bodyweight_kg: 72,
  bodyweight_lbs: 159,
  height_cm: 178,
  unit: 'kg',
  goals: ['build_muscle'],
  diet_preference: 'vegetarian',
  created_at: T1,
  updated_at: T2,
  ...extra,
});

const localProfile = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: 'Bee',
    gender: 'male',
    bodyweightKg: 72,
    bodyweightLbs: 159,
    heightCm: 178,
    unit: 'kg',
    goals: ['build_muscle'],
    dietPreference: 'vegetarian',
    createdAt: T1,
    updatedAt: T2,
    ...extra,
  }) as never;

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  cancelMainStorePersist();
  localMock.clear();
  sessionMock.clear();
  server.tables.clear();
  server.upsertCalls = [];
  server.maybeSingleCalls.clear();
  server.onMaybeSingle = null;
  exchangeError = null;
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
  engine.pendingMergeChoiceFor = null;
  engine.currentUser = { id: 'account-b', email: 'b@example.com', isAnonymous: false };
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

// ─── 1. P4-N1G guest/no-baseline merge ──────────────────────────────

describe('P4-N1G habit-only guest + no-baseline merge', () => {
  it('habit slices count as device data; seeded defaults do not', () => {
    const fresh = freshRecord();
    expect(localDeviceHasMergeableData(fresh)).toBe(false);
    expect(
      localDeviceHasMergeableData({ ...fresh, waterLogs: { '2026-12-14': 2000 } }),
    ).toBe(true);
    expect(
      localDeviceHasMergeableData({
        ...fresh,
        dailyCheckins: { '2026-12-14': { energy: 4 } },
      }),
    ).toBe(true);
    expect(
      localDeviceHasMergeableData({
        ...fresh,
        customFoods: [{ id: 'f1', name: 'Guest food' }],
      }),
    ).toBe(true);
  });

  it('habit-only guest gets the merge choice; signature tracks habits', () => {
    const state = { ...freshRecord(), waterLogs: { '2026-12-14': 2000 } };
    const verdict = evaluateSignInMergeGate({
      isAnonymous: false,
      profile: { id: 'guest_0123456789abcdef' } as never,
      userId: 'account-b',
      localHasData: localDeviceHasMergeableData(state),
      cloudHasData: true,
      resolvedMarker: null,
      dataSignature: mergeChoiceDataSignature(state as never),
    });
    expect(verdict).toBe('gate');
    const edited = { ...state, waterLogs: { '2026-12-14': 2500 } };
    expect(mergeChoiceDataSignature(edited as never)).not.toBe(
      mergeChoiceDataSignature(state as never),
    );
  });

  it('no-baseline: stamped cloud slice beats unstamped differing local', () => {
    const local = {
      ...freshRecord(),
      customFoods: [{ id: 'guest', name: 'Guest food' }],
    };
    const remote = {
      ...freshRecord(),
      customFoods: [{ id: 'cloud', name: 'Cloud food' }],
    };
    const merged = mergeUserStateSlices({
      local,
      remotePayload: userStatePayloadFromState(remote, { customFoods: T2 }),
      remoteUpdatedAt: T2,
      meta: null,
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect(merged.slices.customFoods).toEqual([
      expect.objectContaining({ id: 'cloud', name: 'Cloud food' }),
    ]);
    expect(merged.discarded).toContainEqual(
      expect.objectContaining({ key: 'customFoods', loser: 'local' }),
    );
  });

  it('stamped guest edit newer than cloud still wins by LWW', () => {
    const local = {
      ...freshRecord(),
      customFoods: [{ id: 'guest', name: 'Guest food' }],
    };
    const remote = {
      ...freshRecord(),
      customFoods: [{ id: 'cloud', name: 'Cloud food' }],
    };
    const merged = mergeUserStateSlices({
      local,
      remotePayload: userStatePayloadFromState(remote, { customFoods: T2 }),
      remoteUpdatedAt: T2,
      meta: { sig: '', remoteStamp: null, localEditedAt: T3, sliceStamps: { customFoods: T3 } },
      isCrossAccountSwitch: false,
      nowMs: NOW,
    })!;
    expect(merged.slices.customFoods).toEqual([{ id: 'guest', name: 'Guest food' }]);
  });

  it('guest stamps (no-user meta) are read at first sign-in', () => {
    writeUserStateSyncMeta(
      { sig: '', remoteStamp: null, localEditedAt: T3, sliceStamps: { waterLogs: T3 } },
      null,
    );
    expect(readUserStateSyncMeta('account-b')?.sliceStamps?.waterLogs).toBe(T3);
    // Once a per-user meta exists it wins; guest meta is ignored.
    writeUserStateSyncMeta(baselineMeta(freshRecord(), { waterLogs: T1 }), 'account-b');
    expect(readUserStateSyncMeta('account-b')?.sliceStamps?.waterLogs).toBe(T1);
  });
});

// ─── 2. P4-N1C CAS re-merge ─────────────────────────────────────────

describe('P4-N1C concurrent singleton pushes re-merge (CAS)', () => {
  it('user_state: concurrent customFoods push survives our water push', async () => {
    const baseline = freshRecord();
    const remoteV1 = { ...baseline, dailyCheckins: { '2026-12-14': { energy: 4 } } };
    seedRow('user_state', {
      id: 'account-b',
      user_id: 'account-b',
      payload: userStatePayloadFromState(remoteV1, { dailyCheckins: T2 }),
      updated_at: T2,
    });
    writeUserStateSyncMeta(baselineMeta(baseline, { waterLogs: T3 }), 'account-b');
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-b'),
      waterLogs: { '2026-12-14': 2000 },
      dailyCheckins: { '2026-12-14': { energy: 4 } },
    } as never);
    // Concurrent phone pushes customFoods between our merge read
    // (maybeSingle #1) and our upsert (recheck is #2).
    server.onMaybeSingle = (table, call) => {
      if (table !== 'user_state' || call !== 2) return;
      const remoteV2 = {
        ...remoteV1,
        customFoods: [{ id: 'cloud', name: 'Cloud food' }],
      };
      seedRow('user_state', {
        id: 'account-b',
        user_id: 'account-b',
        payload: userStatePayloadFromState(remoteV2, {
          dailyCheckins: T2,
          customFoods: T3,
        }),
        updated_at: T3,
      });
    };
    await engine.pushLocalData('account-b');
    const payload = tableRows('user_state')[0].payload as any;
    expect(payload.slices.waterLogs).toEqual({ '2026-12-14': 2000 });
    expect(payload.slices.dailyCheckins).toEqual({ '2026-12-14': { energy: 4 } });
    // The concurrent edit was re-merged, not clobbered.
    expect(payload.slices.customFoods).toEqual([
      expect.objectContaining({ id: 'cloud', name: 'Cloud food' }),
    ]);
  });

  it('coach_blocks: concurrent plateau proposal survives our push', async () => {
    const initial = getInitialCoachBlocksState();
    const remoteV1 = {
      ...initial,
      activeBlock: { proposalId: 'block-a' },
    } as never;
    const { coachBlocksRowForPush } = await import('@/lib/supabase/sync');
    seedRow('coach_blocks', {
      ...(coachBlocksRowForPush(remoteV1 as never, 'account-b', {
        activeBlock: T2,
      }) as Record<string, unknown>),
      id: 'account-b',
      user_id: 'account-b',
      updated_at: T2,
    } as ServerRow);
    const localCoach = {
      ...initial,
      activeBlock: { proposalId: 'block-a' },
      dismissedProposals: [{ id: 'dismissed-b', status: 'dismissed' }],
    };
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-b'),
      coachBlocks: localCoach,
    } as never);
    server.onMaybeSingle = (table, call) => {
      if (table !== 'coach_blocks' || call !== 2) return;
      const remoteV2 = {
        ...initial,
        activeBlock: { proposalId: 'block-a' },
        plateauProposals: [{ id: 'plateau-b' }],
      } as never;
      seedRow('coach_blocks', {
        ...(coachBlocksRowForPush(remoteV2 as never, 'account-b', {
          activeBlock: T2,
          plateauProposals: T3,
        }) as Record<string, unknown>),
        id: 'account-b',
        user_id: 'account-b',
        updated_at: T3,
      } as ServerRow);
    };
    await engine.pushLocalData('account-b');
    const payload = tableRows('coach_blocks')[0].payload as any;
    expect(payload.plateauProposals).toHaveLength(1);
    expect(payload.dismissedProposals).toHaveLength(1);
    expect(payload.activeBlock.proposalId).toBe('block-a');
  });
});

// ─── 3. P4-P1S diet provenance ──────────────────────────────────────

describe('P4-P1S diet provenance sync', () => {
  it('resolver: legacy restrictive = user, legacy non-veg = unknown', () => {
    expect(resolveDietProvenance('vegetarian', null)).toEqual({
      dietPreference: 'vegetarian',
      dietPreferenceSource: 'user',
    });
    expect(resolveDietProvenance('non_vegetarian', null)).toEqual({
      dietPreference: 'non_vegetarian',
      dietPreferenceSource: 'default',
    });
    expect(resolveDietProvenance('non_vegetarian', 'user').dietPreferenceSource).toBe('user');
    expect(resolveDietProvenance('vegan', 'default').dietPreferenceSource).toBe('user');
    expect(resolveDietProvenance(null, null).dietPreferenceSource).toBe('default');
  });

  it('pull applies diet+source together (seeded device cannot flip veg)', async () => {
    seedRow('profiles', profileRow('account-b', {
      diet_preference: 'vegetarian',
      diet_preference_source: 'user',
    }));
    useStore.setState({
      ...buildFreshHistoryState(),
      profile: localProfile('account-b', {
        dietPreference: 'non_vegetarian',
        dietPreferenceSource: 'default',
        updatedAt: T1,
      }),
    } as never);
    await engine.triggerSyncNow();
    const profile = useStore.getState().profile as any;
    expect(profile.dietPreference).toBe('vegetarian');
    expect(profile.dietPreferenceSource).toBe('user');
  });

  it('push carries diet_preference_source; 1501 adds the column', () => {
    const sync = read('src/lib/supabase/sync.ts');
    expect(sync).toContain('diet_preference_source: resolveDietProvenance(');
    const migration = read(
      'supabase/migrations/2026121501_batch4_sync_composite_keys_extras_user_state.sql',
    );
    expect(migration).toContain('diet_preference_source');
  });
});

// ─── 4. P4-H2 caps ──────────────────────────────────────────────────

describe('P4-H2 caps arithmetic', () => {
  it('worst case per account is under the 500 MB budget', async () => {
    const { worstCaseAccountBytes, ACCOUNT_STORAGE_BUDGET_BYTES, JSONB_PAYLOAD_CAPS } =
      await import('@/lib/payload-caps');
    const worst = worstCaseAccountBytes();
    expect(worst).toBeLessThan(ACCOUNT_STORAGE_BUDGET_BYTES);
    expect(worst).toBeGreaterThan(100 * 1024 * 1024); // sanity: real bound, not zero
    // Previously uncapped columns are capped now.
    expect(JSONB_PAYLOAD_CAPS.planned_workouts.extras).toBeGreaterThan(0);
    expect(JSONB_PAYLOAD_CAPS.profiles.goals).toBeGreaterThan(0);
  });

  it('SQL has advisory-lock trigger; RELEASE runbook covers 1503 after 1501', () => {
    const sql = read('supabase/migrations/2026121503_payload_row_caps.sql');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain("('planned_workouts','extras',4096,'jsonb')");
    expect(sql).toContain("('profiles','goals',4096,'jsonb')");
    const release = read('docs/RELEASE.md');
    expect(release).toContain('2026121503_payload_row_caps.sql');
    expect(release).toContain('after §7 (2026121501)');
    expect(release).toContain('backup');
  });
});

// ─── 5. P4-H1E refused link surface ─────────────────────────────────

describe('P4-H1E email/PKCE link refusal is surfaced', () => {
  it('no-intent code: refused + one-shot notice recorded', async () => {
    const auth = await import('@/lib/auth-callback');
    (globalThis as any).location = {
      href: 'https://ascend.example/?code=abc123',
      pathname: '/',
      search: '?code=abc123',
      hash: '',
      origin: 'https://ascend.example',
    };
    await expect(auth.handleWebAuthCallback()).resolves.toBe('reject-no-intent');
    expect(auth.consumeAuthLinkRefusedNotice()).toBe(true);
    expect(auth.consumeAuthLinkRefusedNotice()).toBe(false);
  });

  it('exchange failure: notice + exchange-failed; success consumes intent', async () => {
    const auth = await import('@/lib/auth-callback');
    auth.writeSignInIntent();
    exchangeError = { message: 'expired' };
    await expect(auth.handleWebAuthCallback()).resolves.toBe('exchange-failed');
    expect(auth.consumeAuthLinkRefusedNotice()).toBe(true);
    // Success path consumes the intent (single-flow).
    auth.writeSignInIntent();
    exchangeError = null;
    await expect(auth.handleWebAuthCallback()).resolves.toBe('exchange-code');
    expect(auth.readSignInIntentAt()).toBeNull();
  });

  it('copy exists en+hi with resend action', () => {
    for (const key of [
      'auth.linkExpiredTitle',
      'auth.linkExpiredMsg',
      'auth.linkResendAction',
      'sync.conflictNotice',
      'sync.conflictDismiss',
    ] as const) {
      expect(en[key], key).toBeTruthy();
      expect(hi[key], key).toBeTruthy();
    }
    const clientApp = read('src/components/ClientApp.tsx');
    expect(clientApp).toContain('auth.linkResendAction');
    expect(clientApp).toContain("navigate('settings')");
  });
});

// ─── 6. P4-N1X conflict surface ─────────────────────────────────────

describe('P4-N1X conflict log + notice', () => {
  it('discards land in the log (deduped) and set the banner notice', () => {
    recordSliceDiscards(
      [
        { key: 'customFoods', loser: 'local', loserStamp: T1, winnerStamp: T2 },
        { key: 'customFoods', loser: 'local', loserStamp: T1, winnerStamp: T2 },
        { key: 'waterLogs', loser: 'remote', loserStamp: T1, winnerStamp: T3 },
      ],
      'account-b',
    );
    const log = readSyncConflicts('account-b');
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ slice: 'customFoods', loser: 'local' });
    expect(readSyncConflictNotice()?.slices).toEqual(['customFoods', 'waterLogs']);
    const banner = read('src/components/SyncErrorBanner.tsx');
    expect(banner).toContain('sync.conflictNotice');
  });
});

// ─── 7. Follower LOWs ───────────────────────────────────────────────

describe('follower banner copy + promotion-pending suppression', () => {
  it('copy says edits here will not be saved (not overwrite)', () => {
    expect(en['tabGuard.message']).toContain('will not be saved');
    expect(en['tabGuard.message']).not.toContain('overwrite');
    expect(hi['tabGuard.message']).toContain('सेव नहीं होंगे');
  });

  it('writes stay suppressed while promotion rehydrate is in flight', async () => {
    const storage = new MockStorage();
    let resolveRehydrate: () => void = () => {};
    setTabPromotionHandler(
      () => new Promise<void>((resolve) => { resolveRehydrate = resolve; }),
    );
    const guard = new TabLeaderGuard({
      storage,
      now: () => 1000,
      setInterval: () => 0,
      clearInterval: () => {},
      createChannel: () => null,
      newId: () => 'tab-1',
      addUnloadListener: () => {},
    });
    guard.start(); // leader (no record)
    // Simulate follower state then takeover via private fields:
    (guard as any).leader = false;
    (guard as any).otherPresent = true;
    guard.takeOver();
    expect(guard.isPromotionPending()).toBe(true);
    expect(guard.shouldSuppressWrites()).toBe(true);
    resolveRehydrate();
    await Promise.resolve();
    await Promise.resolve();
    expect(guard.isPromotionPending()).toBe(false);
    expect(guard.shouldSuppressWrites()).toBe(false);
  });
});

// ─── 8. Archive LOWs ────────────────────────────────────────────────

describe('archive draft/lifter + per-account rotation', () => {
  it('draft-only and lifter-only state counts as data-to-lose', () => {
    const fresh = freshRecord();
    expect(crossAccountArchiveRequired(fresh)).toBe(false);
    expect(
      crossAccountArchiveRequired({
        ...fresh,
        activeWorkoutDraft: { exercises: [{ exerciseId: 'squat', sets: [] }] },
      }),
    ).toBe(true);
    expect(
      crossAccountArchiveRequired({ ...fresh, lifterProfile: { level: 'x' } }),
    ).toBe(true);
  });

  it('re-archiving account A never evicts account B only copy', () => {
    const archiveFor = (id: string, at: string) => ({
      profile: { id },
      workouts: [{ id: `w-${at}` }],
      meals: [],
      archivedAt: at,
    });
    appendArchive(archiveFor('account-b', '2026-11-01T00:00:00.000Z'));
    appendArchive(archiveFor('account-a', '2026-11-02T00:00:00.000Z'));
    // Retry re-archives of A (the rotation that used to evict B).
    appendArchive(archiveFor('account-a', '2026-11-03T00:00:00.000Z'));
    appendArchive(archiveFor('account-a', '2026-11-04T00:00:00.000Z'));
    appendArchive(archiveFor('account-a', '2026-11-05T00:00:00.000Z'));
    const generations = readArchiveGenerations();
    const ids = generations.map((g: any) => g.profile?.id);
    expect(ids).toContain('account-b');
    expect(generations[0].archivedAt).toBe('2026-11-05T00:00:00.000Z');
  });
});

// ─── 9. Telemetry ?code= ────────────────────────────────────────────

describe('telemetry auth-param scrub', () => {
  it('detects sensitive params and scrubs event URLs', async () => {
    const { urlHasSensitiveAuthParams, scrubTelemetryEventUrl } =
      await import('@/lib/telemetry');
    expect(urlHasSensitiveAuthParams('https://x.example/?code=secret')).toBe(true);
    expect(urlHasSensitiveAuthParams('https://x.example/#access_token=secret')).toBe(true);
    expect(urlHasSensitiveAuthParams('https://x.example/?tab=fuel')).toBe(false);
    expect(scrubTelemetryEventUrl('https://x.example/?code=secret#frag')).toBe(
      'https://x.example/',
    );
    const provider = read('src/components/TelemetryProvider.tsx');
    expect(provider).toContain('authParamsPresent');
    expect(provider).toContain('beforeSend');
  });
});

// ─── 10. AI-report bucket ───────────────────────────────────────────

describe('ai-report classification', () => {
  it('genuine shape passes; kind+title spoof does not', async () => {
    const { classifyAiReport } = await import('@/lib/feedback-sanitize');
    const genuine = {
      kind: 'ai-report',
      category: 'general',
      title: '[AI-REPORT] AI Coach Chat — unsafe_exercise',
      message: 'AI content report (AI Coach Chat)\nReason: unsafe_exercise',
    };
    expect(classifyAiReport(genuine)).toBe(true);
    expect(classifyAiReport({ ...genuine, title: '[AI-REPORT] spam' })).toBe(false);
    expect(
      classifyAiReport({ ...genuine, title: '[AI-REPORT] Evil — unsafe_exercise' }),
    ).toBe(false);
    expect(classifyAiReport({ ...genuine, message: 'buy followers' })).toBe(false);
    expect(classifyAiReport({ ...genuine, category: 'bug' })).toBe(false);
    expect(classifyAiReport({ ...genuine, kind: 'feedback' })).toBe(false);
    const route = read('src/app/api/feedback/route.ts');
    expect(route).toContain("keyPrefix: 'ai-report-ip'");
  });
});

// ─── 11. Barcode cache + chain-stop ─────────────────────────────────

describe('barcode cache thrash + chain-stop', () => {
  it('not-found flood cannot evict found products; GTIN keys canonicalize', async () => {
    const {
      barcodeCacheGet,
      barcodeCacheSet,
      canonicalBarcodeKey,
      resetBarcodeCacheForTests,
      BARCODE_FOUND_TTL_MS,
      BARCODE_NOT_FOUND_TTL_MS,
    } = await import('@/lib/barcode-cache');
    resetBarcodeCacheForTests();
    barcodeCacheSet('8901234567890', { found: true, name: 'Whey' }, BARCODE_FOUND_TTL_MS);
    for (let i = 0; i < 600; i++) {
      barcodeCacheSet(`1000000000${i}`, { found: false }, BARCODE_NOT_FOUND_TTL_MS);
    }
    expect(barcodeCacheGet('8901234567890')?.name).toBe('Whey');
    expect(canonicalBarcodeKey('0748927028669')).toBe('748927028669');
    barcodeCacheSet('748927028669', { found: true, name: 'ON' }, BARCODE_FOUND_TTL_MS);
    expect(barcodeCacheGet('0748927028669')?.name).toBe('ON');
  });

  it('safety blocks keep the chain alive; definitive errors stop it', async () => {
    const { isClientErrorClassFailure } = await import('@/lib/ai-provider');
    expect(isClientErrorClassFailure('Groq m error (400): safety block')).toBe(false);
    expect(isClientErrorClassFailure('content_policy violation')).toBe(false);
    expect(isClientErrorClassFailure('Groq m error (400): invalid image')).toBe(true);
    expect(isClientErrorClassFailure('OpenRouter m error (413): payload too large')).toBe(true);
  });
});

// ─── 12. Image dimensions ───────────────────────────────────────────

describe('scan image dimension caps', () => {
  const pngHeader = (width: number, height: number) => {
    const b = new Uint8Array(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    b.set([0, 0, 0, 13], 8);
    b.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
    const view = new DataView(b.buffer);
    view.setUint32(16, width);
    view.setUint32(20, height);
    return b;
  };

  it('PNG huge dimensions and polyglot headers are rejected', async () => {
    const { parseImageDimensions, imageDimensionsWithinCaps } =
      await import('@/lib/scan-meal-image');
    expect(parseImageDimensions(pngHeader(800, 600), 'image/png')).toEqual({
      width: 800,
      height: 600,
    });
    expect(
      imageDimensionsWithinCaps(parseImageDimensions(pngHeader(100000, 100000), 'image/png')),
    ).toBe(false);
    const polyglot = pngHeader(800, 600);
    polyglot.set([0x4a, 0x55, 0x4e, 0x4b], 12); // not IHDR
    expect(parseImageDimensions(polyglot, 'image/png')).toBeNull();
    expect(imageDimensionsWithinCaps(null)).toBe(false);
  });

  it('JPEG SOF and WebP VP8X dimensions parse', async () => {
    const { parseImageDimensions, imageDimensionsWithinCaps } =
      await import('@/lib/scan-meal-image');
    // SOI + APP0 + SOF0 (height 480, width 640)
    const jpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0),
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80,
    ]);
    expect(parseImageDimensions(jpeg, 'image/jpeg')).toEqual({ width: 640, height: 480 });
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    webp.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    webp.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
    webp[24] = 0xff; webp[25] = 0x03; // width-1 = 1023
    webp[27] = 0xff; webp[28] = 0x01; // height-1 = 511
    expect(parseImageDimensions(webp, 'image/webp')).toEqual({ width: 1024, height: 512 });
    expect(imageDimensionsWithinCaps('unknown')).toBe(true);
    const route = read('src/app/api/ai/scan-meal/route.ts');
    expect(route).toContain('parseImageDimensions');
  });
});
