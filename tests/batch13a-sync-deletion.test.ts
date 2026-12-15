import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Batch 13A (pre-Play Phase 2 re-audit) — sync/deletion findings:
 * P2-F2/FUNC-2 remainder (singleton pull errors), P2-F1 (deletion
 * local wipe), P2-F3 (tombstoneStamps in userStateSignature),
 * P2-F4 (logout clearLocalData residue), P2-F5 (Home same-plan
 * stale draft), P2-Z1 (sanitize set numerics).
 *
 * The Supabase double is PostgREST-shaped where it matters:
 * missing tables answer PGRST205, transient failures answer a
 * server error object (or throw, for the fetch-failure shape),
 * and every upsert is recorded + applied so "the next push never
 * clears the cloud singleton" is asserted against server state,
 * not call counts alone.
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
  keys() {
    return [...this.store.keys()];
  }
}

const localMock = new MockStorage();
const sessionMock = new MockStorage();
const cacheStore = new Map<string, unknown>();

beforeAll(() => {
  (globalThis as any).localStorage = localMock;
  (globalThis as any).sessionStorage = sessionMock;
  (globalThis as any).window = globalThis;
  (globalThis as any).caches = {
    keys: async () => [...cacheStore.keys()],
    delete: async (name: string) => cacheStore.delete(name),
  };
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
  missingTables: new Set<string>(),
  /** Transient select failure per table (error-object shape). */
  selectError: new Map<string, { code?: string; message: string }>(),
  /** Tables whose maybeSingle REJECTS (fetch-failure shape). */
  throwOnMaybeSingle: new Set<string>(),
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

const TRANSIENT = { code: '57014', message: 'canceling statement due to statement timeout' };

function selectResult(table: string, rows: unknown) {
  if (server.missingTables.has(table)) {
    return {
      data: null,
      error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` },
    };
  }
  const err = server.selectError.get(table);
  if (err) return { data: null, error: err };
  return { data: rows, error: null };
}

function selectBuilder(table: string) {
  const b: any = {
    eq: () => b,
    order: () => b,
    limit: () => b,
    range: async (from: number, to: number) =>
      selectResult(table, tableRows(table).slice(from, to + 1)),
    maybeSingle: async () => {
      if (server.throwOnMaybeSingle.has(table)) {
        throw new Error('Failed to fetch');
      }
      return selectResult(table, tableRows(table)[0] ?? null);
    },
    then: (res: any, rej: any) =>
      Promise.resolve(selectResult(table, tableRows(table))).then(res, rej),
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
      if (server.missingTables.has(table)) {
        return {
          error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` },
        };
      }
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
vi.mock('@/lib/tab-leader', () => ({
  getTabLeaderGuard: () => tabGuard,
  TAB_LEADER_KEY: 'ascend_tab_leader',
}));

import {
  syncEngine,
  assertSingletonPullSucceeded,
  assertSingletonPullThrew,
  decideSingletonSync,
  userStatePayloadFromState,
  userStateSignature,
  isUserStateEmpty,
  isUserStatePayloadEmpty,
  writeUserStateSyncMeta,
  writeCoachBlocksSyncMeta,
  coachBlocksSignature,
} from '@/lib/supabase/sync';
import {
  useStore,
  buildFreshHistoryState,
  homeStartDraftAction,
  flushMainStorePersist,
  PURGE_MARKER_KEY,
} from '@/lib/store';
import { sanitizeStateSlices } from '@/lib/persist-sanitize';
import { cancelMainStorePersist } from '@/lib/debounced-persist';
import { PRESERVED_LOCAL_KEYS } from '@/lib/storage';
import { useCoachChatStore } from '@/lib/coach-chat-store';
import { getInitialCoachBlocksState } from '@/lib/block-engine';
import { wipeLocalDataAfterAccountDeletion } from '@/components/DeleteAccountView';

const engine = syncEngine as any;
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';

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
  date_of_birth: '1996-01-01', // adult fixture (Batch 17)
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

const bUserState = () => ({
  ...buildFreshHistoryState(),
  macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
  goals: ['build_muscle'],
  dailyCheckins: { '2026-12-14': { energy: 4 } },
});

const bCoachBlocks = () => ({
  ...getInitialCoachBlocksState(),
  activeBlock: { id: 'block-b' },
});

/** Account B fully synced on this device before; A is live locally. */
function seedCrossAccountSwitch() {
  sessionUser = {
    id: 'account-b',
    email: 'b@example.com',
    user_metadata: {},
    app_metadata: {},
  };
  seedRow('profiles', profileRow('account-b', 'Bee'));
  seedRow('user_state', {
    id: 'account-b',
    user_id: 'account-b',
    payload: userStatePayloadFromState(bUserState() as Record<string, unknown>),
    updated_at: T2,
  });
  seedRow('coach_blocks', {
    id: 'account-b',
    user_id: 'account-b',
    payload: bCoachBlocks(),
    updated_at: T2,
  });
  // B's pre-existing baselines (the P2-F2 precondition).
  writeUserStateSyncMeta(
    {
      sig: userStateSignature(bUserState() as Record<string, unknown>),
      remoteStamp: T2,
      localEditedAt: null,
    },
    'account-b',
  );
  writeCoachBlocksSyncMeta(
    { sig: coachBlocksSignature(bCoachBlocks() as never), remoteStamp: T2, localEditedAt: null },
    'account-b',
  );
  useStore.setState({
    ...buildFreshHistoryState(),
    profile: localProfile('account-a', 'Ay'),
    macroGoals: { calories: 2000, proteinG: 150, carbsG: 200, fatG: 70 },
    goals: ['lose_fat'],
    coachBlocks: { ...getInitialCoachBlocksState(), activeBlock: { id: 'block-a' } },
  } as never);
  engine.currentUser = { id: 'account-b', email: 'b@example.com', isAnonymous: false };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  cancelMainStorePersist();
  localMock.clear();
  sessionMock.clear();
  cacheStore.clear();
  server.tables.clear();
  server.upsertCalls = [];
  server.missingTables.clear();
  server.selectError.clear();
  server.throwOnMaybeSingle.clear();
  tabGuard.suppress = false;
  tabGuard.otherLeader = false;
  sessionUser = {
    id: 'account-b',
    email: 'b@example.com',
    user_metadata: {},
    app_metadata: {},
  };
  useStore.getState().clearAllData({ convergeOnly: true });
  useCoachChatStore.getState().clearCoachChat();
  cancelMainStorePersist();
  localMock.clear();
  sessionMock.clear();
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
  vi.restoreAllMocks();
});

// ─── P2-F2 / FUNC-2 remainder ───────────────────────────────────────────────

describe('P2-F2 singleton pull verdict (pure)', () => {
  it('missing-table and clean reads pass; transient errors throw with code+cause', () => {
    expect(() =>
      assertSingletonPullSucceeded('user_state', { error: null }),
    ).not.toThrow();
    expect(() =>
      assertSingletonPullSucceeded('user_state', {
        error: { code: 'PGRST205', message: "Could not find the table 'public.user_state'" },
      }),
    ).not.toThrow();
    expect(() =>
      assertSingletonPullSucceeded('coach_blocks', {
        error: { code: '42P01', message: 'relation "public.coach_blocks" does not exist' },
      }),
    ).not.toThrow();
    let caught: any;
    try {
      assertSingletonPullSucceeded('user_state', { error: TRANSIENT });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught.message).toContain('user_state');
    expect(caught.code).toBe('57014');
    expect(caught.cause).toBe(TRANSIENT);
    // Duplicate singleton rows (PGRST116) are not "no remote" either.
    expect(() =>
      assertSingletonPullSucceeded('coach_blocks', {
        error: { code: 'PGRST116', message: 'JSON object requested, multiple rows returned' },
      }),
    ).toThrow(/coach_blocks/);
  });

  it('thrown failures: missing-table-shaped tolerated, anything else throws wrapped', () => {
    expect(() =>
      assertSingletonPullThrew('user_state', {
        code: 'PGRST205',
        message: "Could not find the table 'public.user_state'",
      }),
    ).not.toThrow();
    expect(() => assertSingletonPullThrew('user_state', new Error('Failed to fetch'))).toThrow(
      /Sync pull failed \(user_state\): Failed to fetch/,
    );
  });
});

describe('P2-F2 cross-account switch with transient singleton failure', () => {
  it('user_state transient error aborts before reset; recovery adopts B; next push never clears cloud', async () => {
    seedCrossAccountSwitch();
    const cloudPayloadBefore = structuredClone(tableRows('user_state')[0].payload);
    server.selectError.set('user_state', TRANSIENT);

    await engine.triggerSyncNow();
    clearTimeout(engine.retryTimer);

    // Aborted: honest error, local A state untouched, nothing pushed.
    expect(syncEngine.getStatus().status).toBe('error');
    expect(useStore.getState().profile?.id).toBe('account-a');
    expect(useStore.getState().macroGoals?.calories).toBe(2000);
    expect(server.upsertCalls).toEqual([]);
    expect(tableRows('user_state')[0].payload).toEqual(cloudPayloadBefore);

    // Recovery: the switch now adopts B's document wholesale.
    server.selectError.clear();
    server.upsertCalls = [];
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    expect(useStore.getState().macroGoals?.calories).toBe(2600);
    expect(useStore.getState().goals).toEqual(['build_muscle']);
    expect((useStore.getState().coachBlocks as any).activeBlock?.id).toBe('block-b');
    expect(tableRows('user_state')[0].payload).toEqual(cloudPayloadBefore);

    // The P2-F2 kill shot was the NEXT sync pushing the empty
    // reset document over B's cloud row. It must not happen.
    server.upsertCalls = [];
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(
      server.upsertCalls.filter((c) => c.table === 'user_state' || c.table === 'coach_blocks'),
    ).toEqual([]);
    expect(tableRows('user_state')[0].payload).toEqual(cloudPayloadBefore);
    expect((tableRows('coach_blocks')[0].payload as any).activeBlock?.id).toBe('block-b');
  });

  it('coach_blocks transient error aborts before reset the same way', async () => {
    seedCrossAccountSwitch();
    server.selectError.set('coach_blocks', TRANSIENT);

    await engine.triggerSyncNow();
    clearTimeout(engine.retryTimer);

    expect(syncEngine.getStatus().status).toBe('error');
    expect(useStore.getState().profile?.id).toBe('account-a');
    expect((useStore.getState().coachBlocks as any).activeBlock?.id).toBe('block-a');
    expect(server.upsertCalls).toEqual([]);

    server.selectError.clear();
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    expect((useStore.getState().coachBlocks as any).activeBlock?.id).toBe('block-b');
  });

  it('thrown singleton read (fetch failure) aborts before reset', async () => {
    seedCrossAccountSwitch();
    server.throwOnMaybeSingle.add('user_state');

    await engine.triggerSyncNow();
    clearTimeout(engine.retryTimer);

    expect(syncEngine.getStatus().status).toBe('error');
    expect(useStore.getState().profile?.id).toBe('account-a');
    expect(useStore.getState().macroGoals?.calories).toBe(2000);
    expect(server.upsertCalls).toEqual([]);
  });

  it('same-account transient singleton failure preserves local slices and pushes nothing', async () => {
    seedCrossAccountSwitch();
    // Local already B with B's slices; only the read fails.
    useStore.setState({
      profile: localProfile('account-b', 'Bee'),
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
    } as never);
    const cloudPayloadBefore = structuredClone(tableRows('user_state')[0].payload);
    server.selectError.set('user_state', TRANSIENT);

    await engine.triggerSyncNow();
    clearTimeout(engine.retryTimer);

    expect(syncEngine.getStatus().status).toBe('error');
    expect(useStore.getState().macroGoals?.calories).toBe(2600);
    expect(server.upsertCalls).toEqual([]);
    expect(tableRows('user_state')[0].payload).toEqual(cloudPayloadBefore);
  });

  it('missing singleton tables (pre-migration) still switch + sync cleanly', async () => {
    seedCrossAccountSwitch();
    server.missingTables.add('user_state');
    server.missingTables.add('coach_blocks');

    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    // Reset slate stands (no remote document exists to adopt).
    expect(useStore.getState().macroGoals).toBeNull();

    // Next same-account sync: push-path missing-table reads are
    // tolerated and no empty singleton row is created.
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
  });

  it('no singleton row: switch resets, and the empty document is never written', async () => {
    seedCrossAccountSwitch();
    server.tables.delete('user_state');
    server.tables.delete('coach_blocks');

    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(useStore.getState().profile?.id).toBe('account-b');
    expect(useStore.getState().macroGoals).toBeNull();

    server.upsertCalls = [];
    await engine.triggerSyncNow();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(
      server.upsertCalls.filter((c) => c.table === 'user_state' || c.table === 'coach_blocks'),
    ).toEqual([]);
    expect(tableRows('user_state')).toEqual([]);
    expect(tableRows('coach_blocks')).toEqual([]);
  });

  it('push-path singleton read failure never upserts over the cloud document', async () => {
    seedCrossAccountSwitch();
    useStore.setState({
      profile: localProfile('account-b', 'Bee'),
      macroGoals: { calories: 3000, proteinG: 200, carbsG: 320, fatG: 90 },
      coachBlocks: { ...getInitialCoachBlocksState(), activeBlock: { id: 'block-b2' } },
    } as never);
    const cloudPayloadBefore = structuredClone(tableRows('user_state')[0].payload);
    server.selectError.set('user_state', TRANSIENT);
    server.selectError.set('coach_blocks', TRANSIENT);

    await engine.syncPush();
    clearTimeout(engine.retryTimer);

    expect(syncEngine.getStatus().status).toBe('error');
    expect(
      server.upsertCalls.filter((c) => c.table === 'user_state' || c.table === 'coach_blocks'),
    ).toEqual([]);
    expect(tableRows('user_state')[0].payload).toEqual(cloudPayloadBefore);
    expect((tableRows('coach_blocks')[0].payload as any).activeBlock?.id).toBe('block-b');
  });

  it('cloud-data probe: transient singleton error is unknown, missing-table is tolerated', async () => {
    // Nothing anywhere, but coach_blocks read fails transiently:
    // must offer the merge choice (unknown), never "no data".
    server.selectError.set('coach_blocks', TRANSIENT);
    await expect(syncEngine.accountHasCloudData('account-b')).resolves.toBe(true);

    server.selectError.clear();
    server.missingTables.add('coach_blocks');
    server.missingTables.add('user_state');
    await expect(syncEngine.accountHasCloudData('account-b')).resolves.toBe(false);

    // A user_state row alone counts as cloud data.
    server.missingTables.clear();
    seedRow('user_state', {
      id: 'account-b',
      user_id: 'account-b',
      payload: userStatePayloadFromState(bUserState() as Record<string, unknown>),
      updated_at: T2,
    });
    await expect(syncEngine.accountHasCloudData('account-b')).resolves.toBe(true);
  });
});

// ─── P2-F3 ──────────────────────────────────────────────────────────────────

describe('P2-F3 tombstoneStamps stay out of the user_state gate', () => {
  const stamp = { 'workouts:w1': T2 };

  it('signature and empty-check ignore stamps; slice changes still register', () => {
    const fresh = buildFreshHistoryState() as Record<string, unknown>;
    const stamped = { ...fresh, tombstoneStamps: stamp };
    expect(userStateSignature(stamped)).toBe(userStateSignature(fresh));
    expect(isUserStateEmpty(stamped)).toBe(true);
    expect(isUserStatePayloadEmpty(userStatePayloadFromState(stamped))).toBe(true);

    const edited = {
      ...fresh,
      macroGoals: { calories: 2600, proteinG: 180 },
      tombstoneStamps: stamp,
    };
    expect(userStateSignature(edited)).not.toBe(userStateSignature(fresh));
    expect(isUserStateEmpty(edited)).toBe(false);
  });

  it('stamps still ride the payload (merge-only sync is preserved)', () => {
    const payload = userStatePayloadFromState({
      ...(buildFreshHistoryState() as Record<string, unknown>),
      tombstoneStamps: stamp,
    });
    expect(payload.tombstoneStamps).toEqual(stamp);
  });

  it('delete-only divergence no longer blocks adoption of a remote slice edit', () => {
    // Probe scenario: local deleted a record (stamp only, slices
    // unchanged, localEditedAt never stamped); remote edited a
    // slice. Before P2-F3 this read as both-changed with an
    // untimed local edit -> keep-local -> stale slices pushed
    // over the remote edit.
    const slices = {
      ...(buildFreshHistoryState() as Record<string, unknown>),
      macroGoals: { calories: 2000, proteinG: 150 },
    };
    const meta = { sig: userStateSignature(slices), remoteStamp: T1, localEditedAt: null };
    const decision = decideSingletonSync({
      isCrossAccountSwitch: false,
      localEmpty: isUserStateEmpty({ ...slices, tombstoneStamps: stamp }),
      remoteEmpty: false,
      remoteUpdatedAt: T2,
      localSignature: userStateSignature({ ...slices, tombstoneStamps: stamp }),
      meta,
    });
    expect(decision).toBe('adopt');
  });
});

// ─── P2-F1 ──────────────────────────────────────────────────────────────────

describe('P2-F1 account-deletion local wipe is complete', () => {
  it('zero seeded ascend_*/sb- data keys survive; memory, caches, session swept', async () => {
    vi.useFakeTimers();
    try {
      // Interleaved ascend_/sb- keys: the exact layout the old
      // remove-while-iterating loop skipped every other key in.
      const dataKeys = [
        'ascend_store',
        'sb-auth-token',
        'ascend_coach_chat_v1',
        'sb-refresh-token',
        'ascend_progress_photos_v1',
        'ascend_archived_history',
        'ascend_emergency_snapshot',
        'ascend_custom_barcodes',
        'ascend_sync_meta',
        'ascend_user_state_sync_meta:account-b',
        'ascend_coach_blocks_sync_meta:account-b',
        'ascend_guest_id',
        'ascend_telemetry_consent',
        'ascend_store_corrupt_123',
      ];
      for (const k of dataKeys) localMock.setItem(k, 'secret');
      // Preserved-by-design keys (every purge path keeps these).
      localMock.setItem('ascend_theme', 'dark');
      localMock.setItem('ascend_supabase_url', 'https://example.supabase.co');
      localMock.setItem('other_app_key', 'keep-me');
      sessionMock.setItem('ascend_settings_section', 'data-account');
      sessionMock.setItem('sb-session', 'x');
      cacheStore.set('ascend-shell-v1', {});
      cacheStore.set('ascend-runtime-v1', {});
      cacheStore.set('other-cache', {});

      useStore.setState({
        profile: localProfile('account-b', 'Bee'),
        workouts: [{ id: 'w1', date: '2026-12-14', exercises: [] }],
        activeWorkoutDraft: {
          date: '2026-12-14',
          exercises: [],
          savedAt: new Date().toISOString(),
        },
        progressPhotos: [{ id: 'p1', dataUrl: 'data:image/jpeg;base64,x', date: '2026-12-14' }],
      } as never);
      useCoachChatStore.setState({
        messages: [{ id: 'm1', role: 'user', content: 'my private words' }],
      } as never);
      // A debounced persist is now pending; it must not land.
      flushMainStorePersist();
      useStore.setState({ lastActiveTab: 'train' } as never);

      wipeLocalDataAfterAccountDeletion();
      // Let the async cache purge settle, then fire every timer:
      // no pending persist may resurrect ascend_store.
      await Promise.resolve();
      await Promise.resolve();
      vi.runAllTimers();
      await Promise.resolve();

      for (const k of dataKeys) {
        expect(localMock.getItem(k), k).toBeNull();
      }
      expect(localMock.keys().filter((k) => k.startsWith('sb-'))).toEqual([]);
      const survivors = localMock.keys().filter((k) => k.startsWith('ascend_'));
      const allowed = new Set([
        ...PRESERVED_LOCAL_KEYS,
        PURGE_MARKER_KEY,
        'ascend_tab_leader',
      ]);
      expect(survivors.filter((k) => !allowed.has(k))).toEqual([]);
      // Purge marker + logged-out latch are written by the wipe so
      // other tabs converge and resurrection stays blocked.
      expect(localMock.getItem(PURGE_MARKER_KEY)).not.toBeNull();
      expect(localMock.getItem('ascend_logged_out')).toBe('true');
      expect(localMock.getItem('other_app_key')).toBe('keep-me');
      expect(sessionMock.keys()).toEqual([]);
      expect([...cacheStore.keys()]).toEqual(['other-cache']);

      const s = useStore.getState();
      expect(s.profile).toBeNull();
      expect(s.workouts).toEqual([]);
      expect(s.activeWorkoutDraft).toBeNull();
      expect(s.progressPhotos).toEqual([]);
      expect(useCoachChatStore.getState().messages).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ─── P2-F4 ──────────────────────────────────────────────────────────────────

describe('P2-F4 logout({clearLocalData:true}) leaves no residue', () => {
  it('draft/schedule/goals/check-ins/gymLogs/tombstones/etc all reset; archive untouched', () => {
    const archiveSentinel = JSON.stringify({ workouts: [], archivedAt: T1 });
    localMock.setItem('ascend_archived_history', archiveSentinel);
    localMock.setItem('ascend_store', '{"state":{},"version":4}');
    localMock.setItem('ascend_progress_photos_v1', '[]');
    localMock.setItem('ascend_custom_barcodes', '{}');

    useStore.setState({
      profile: localProfile('account-b', 'Bee'),
      workouts: [{ id: 'w1', date: '2026-12-14', exercises: [] }],
      activeWorkoutDraft: {
        date: '2026-12-14',
        exercises: [],
        savedAt: new Date().toISOString(),
      },
      weeklySchedule: {
        monday: { kind: 'plan', workoutPlanId: 'p1' },
        tuesday: { kind: 'rest' },
        wednesday: { kind: 'rest' },
        thursday: { kind: 'rest' },
        friday: { kind: 'rest' },
        saturday: { kind: 'rest' },
        sunday: { kind: 'rest' },
      },
      goals: ['lose_fat'],
      dailyCheckins: { '2026-12-14': { energy: 4 } },
      gymLogs: { '2026-12-14': { visited: true } },
      tombstoneStamps: { 'workouts:w0': T1 },
      deletedWorkoutIds: ['w0'],
      deletedPlanIds: ['p0'],
      xp: { totalXp: 9999 },
      progressPhotos: [{ id: 'p1', dataUrl: 'x', date: '2026-12-14' }],
    } as never);

    useStore.getState().logout({ clearLocalData: true });

    const s = useStore.getState() as unknown as Record<string, unknown>;
    const fresh = buildFreshHistoryState() as Record<string, unknown>;
    for (const key of Object.keys(fresh)) {
      expect(s[key], key).toEqual(fresh[key]);
    }
    expect(s.profile).toBeNull();
    expect(s.progressPhotos).toEqual([]);
    expect(localMock.getItem('ascend_store')).toBeNull();
    expect(localMock.getItem('ascend_progress_photos_v1')).toBeNull();
    expect(localMock.getItem('ascend_custom_barcodes')).toBeNull();
    // Pinned behaviour: this action never deletes a prior archive.
    expect(localMock.getItem('ascend_archived_history')).toBe(archiveSentinel);

    // The next set() re-persists the FRESH slate, not the residue.
    useStore.setState({ lastActiveTab: 'train' } as never);
    flushMainStorePersist();
    const blob = JSON.parse(localMock.getItem('ascend_store') || '{}');
    expect(blob.state.activeWorkoutDraft).toBeNull();
    expect(blob.state.goals).toEqual([]);
    expect(blob.state.dailyCheckins).toEqual({});
    expect(blob.state.gymLogs).toEqual({});
    expect(blob.state.tombstoneStamps).toEqual({});
    expect(blob.state.deletedWorkoutIds).toEqual([]);
    expect(blob.state.weeklySchedule.monday.kind).toBe('rest');
  });
});

// ─── P2-F5 ──────────────────────────────────────────────────────────────────

describe('P2-F5 Home same-plan Start vs stale draft', () => {
  const now = Date.parse('2026-12-15T08:00:00.000Z');
  const draft = (patch: Record<string, unknown> = {}) =>
    ({
      date: '2026-12-15',
      planId: 'push-1',
      startedFromPlanId: 'push-1',
      savedAt: '2026-12-15T07:00:00.000Z',
      exercises: [
        {
          name: 'Bench Press',
          sets: [{ reps: 5, weight: 100, unit: 'kg', status: 'completed' }],
        },
      ],
      ...patch,
    }) as never;

  it('same plan, today, young draft resumes silently', () => {
    expect(homeStartDraftAction(draft(), 'push-1', now, '2026-12-15')).toBe('resume');
  });

  it('same plan but >12h stale routes to the stale confirm (Monday Push case)', () => {
    const monday = draft({
      date: '2026-12-14',
      savedAt: '2026-12-14T18:00:00.000Z',
    });
    expect(homeStartDraftAction(monday, 'push-1', now, '2026-12-15')).toBe('stale-confirm');
  });

  it('same plan, young but not today (late-night session) still asks', () => {
    const lateNight = draft({
      date: '2026-12-14',
      savedAt: '2026-12-15T01:00:00.000Z',
    });
    expect(homeStartDraftAction(lateNight, 'push-1', now, '2026-12-15')).toBe('stale-confirm');
  });

  it('different plan with logged work keeps the replace confirm; no logged work starts fresh', () => {
    expect(homeStartDraftAction(draft(), 'pull-1', now, '2026-12-15')).toBe('replace-confirm');
    const pristine = draft({
      exercises: [
        { name: 'Bench Press', sets: [{ reps: 5, weight: 100, unit: 'kg', status: 'pending' }] },
      ],
    });
    expect(homeStartDraftAction(pristine, 'push-1', now, '2026-12-15')).toBe('start-fresh');
    expect(homeStartDraftAction(null, 'push-1', now, '2026-12-15')).toBe('start-fresh');
  });

  it('Home wiring: resume intent does not refresh savedAt; stale modal reuses existing copy', () => {
    const home = readFileSync(join(process.cwd(), 'src/components/HomePage.tsx'), 'utf8');
    expect(home).toContain('homeStartDraftAction(');
    // The silent-resume branch must not stamp a fresh savedAt.
    expect(home).toContain('saveWorkoutDraft({ ...existingDraft, autoStart: true })');
    expect(home).toContain("t('train.staleDraftTitle')");
    expect(home).toContain("t('train.staleDraftConfirm')");
    const workout = readFileSync(join(process.cwd(), 'src/components/WorkoutPage.tsx'), 'utf8');
    // autoStart recorded long ago routes through the stale prompt.
    expect(workout).toMatch(/isStaleDraft\(activeWorkoutDraft, Date\.now\(\)\)\) \{\s*setIsStaleResumeConfirmOpen\(true\)/);
  });
});

// ─── P2-Z1 ──────────────────────────────────────────────────────────────────

describe('P2-Z1 sanitizeStateSlices clamps/rejects set numerics', () => {
  it('fuzz probe: negative/NaN/Infinity weights and reps never survive', () => {
    const out = sanitizeStateSlices({
      workouts: [
        {
          id: 'w1',
          date: '2026-12-01',
          exercises: [
            {
              name: 'Bench',
              sets: [
                { weight: -50, reps: 5, unit: 'kg' },
                { weight: NaN, reps: -3, unit: 'kg' },
                { weight: Infinity, reps: 1e9, unit: 'kg' },
                { weight: 100, reps: 5, unit: 'kg' },
              ],
            },
          ],
        },
      ],
    } as never);
    const sets = (out.state as any).workouts[0].exercises[0].sets;
    expect(sets).toHaveLength(4);
    for (const s of sets) {
      expect(Number.isFinite(s.weight)).toBe(true);
      expect(s.weight).toBeGreaterThanOrEqual(0);
      expect(s.weight).toBeLessThanOrEqual(500);
      expect(Number.isFinite(s.reps)).toBe(true);
      expect(s.reps).toBeGreaterThanOrEqual(0);
      expect(s.reps).toBeLessThanOrEqual(100);
    }
    expect(sets[3]).toEqual({ weight: 100, reps: 5, unit: 'kg' });
    expect(out.report.repaired.workouts).toBe(1);
  });

  it('draft + prescribed + plan-target numerics are clamped/rejected too', () => {
    const out = sanitizeStateSlices({
      activeWorkoutDraft: {
        date: '2026-12-15',
        savedAt: new Date().toISOString(),
        exercises: [
          {
            name: 'Squat',
            sets: [
              {
                weight: '120',
                reps: 5.9,
                unit: 'lbs',
                prescribedWeight: -10,
                prescribedReps: NaN,
                prescribedRpe: 99,
                rpe: -2,
              },
              { weight: 5000, reps: 3, unit: 'lbs', prescribedWeight: 'junk' },
            ],
          },
        ],
      },
      plannedWorkouts: [
        {
          id: 'p1',
          name: 'Push',
          exercises: [
            { name: 'Bench', targetSets: -1, targetReps: 1e9, targetWeight: Infinity, targetRpe: 0 },
            { name: 'Row', targetSets: 4, targetReps: 10, targetWeight: 60, targetUnit: 'kg' },
          ],
        },
      ],
    } as never);
    const draftSets = (out.state as any).activeWorkoutDraft.exercises[0].sets;
    expect(draftSets[0].weight).toBe(120); // numeric string parsed
    expect(draftSets[0].reps).toBe(5);
    expect(draftSets[0].prescribedWeight).toBe(0);
    expect('prescribedReps' in draftSets[0]).toBe(false); // junk rejected
    expect(draftSets[0].prescribedRpe).toBe(10);
    expect(draftSets[0].rpe).toBe(1);
    expect(draftSets[1].weight).toBe(1102.3); // lbs ceiling = 500 kg
    expect('prescribedWeight' in draftSets[1]).toBe(false);

    const planEx = (out.state as any).plannedWorkouts[0].exercises;
    expect(planEx[0].targetSets).toBe(0);
    expect(planEx[0].targetReps).toBe(100);
    expect('targetWeight' in planEx[0]).toBe(false);
    expect(planEx[0].targetRpe).toBe(1);
    expect(planEx[1]).toMatchObject({ targetSets: 4, targetReps: 10, targetWeight: 60 });
  });

  it('valid data passes through by reference; absent weight (bodyweight) is kept', () => {
    const workout = {
      id: 'w1',
      date: '2026-12-01',
      exercises: [
        {
          name: 'Pull-Up',
          sets: [
            { reps: 8, unit: 'kg', status: 'completed' },
            { weight: 0, reps: 10, unit: 'kg', status: 'completed' },
          ],
        },
      ],
    };
    const out = sanitizeStateSlices({ workouts: [workout] } as never);
    expect((out.state as any).workouts[0]).toBe(workout);
    expect(out.report.repaired.workouts).toBeUndefined();
  });
});
