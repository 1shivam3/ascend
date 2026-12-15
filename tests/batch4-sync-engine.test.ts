import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { useStore, buildFreshHistoryState } from '@/lib/store';
import type { UserProfile, WorkoutEntry } from '@/lib/types';
import { sanitizeStateSlices } from '@/lib/persist-sanitize';
import { fetchWithTimeout, isFetchTimeoutError } from '@/lib/supabase/fetch-timeout';

/**
 * Batch 4 (pre-Play audit 2026-12-14) — sync engine:
 * FUNC-1 composite conflict target + pre-migration fallback,
 * FUNC-4 extras + same-device field preservation,
 * FUNC-5 dirty-during-sync, FUNC-6 coach-blocks stamp gate on push
 * + clear propagation, FUNC-8 user_state + DOB restore,
 * FUNC-9 chunk/dedupe/split/permanent codes,
 * FUNC-10 follower-tab guard, REL-3 request timeouts.
 *
 * The double is Postgres/PostgREST-faithful where it matters:
 * an upsert whose onConflict target has no matching unique
 * constraint answers 42P10; a batch containing a poison row aborts
 * whole; oversized batches can be made to answer 57014/413.
 */

class MockStorage {
  private store = new Map<string, string>();
  getItem(k: string) { return this.store.has(k) ? this.store.get(k)! : null; }
  setItem(k: string, v: string) { this.store.set(k, String(v)); }
  removeItem(k: string) { this.store.delete(k); }
  clear() { this.store.clear(); }
}

beforeAll(() => {
  (globalThis as any).localStorage = new MockStorage();
  (globalThis as any).window = globalThis;
});

interface ServerRow { id: string; [k: string]: unknown }

const server = {
  tables: new Map<string, Map<string, ServerRow>>(),
  upsertCalls: [] as { table: string; ids: string[]; onConflict?: string }[],
  deleteCalls: [] as { table: string; ids: string[] }[],
  poison: new Map<string, { code?: string; message: string }>(),
  tableError: new Map<string, { code?: string; status?: number; message: string }>(),
  /** Conflict targets that EXIST per table (schema simulation). */
  conflictTargets: new Map<string, Set<string>>(),
  /** Batches larger than this answer 57014 (statement timeout). */
  maxBatch: Number.POSITIVE_INFINITY,
  /** Tables that do not exist yet (pre-migration). */
  missingTables: new Set<string>(),
  /** Columns that do not exist yet, per table (pre-migration). */
  missingColumns: new Map<string, Set<string>>(),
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
  const rows = (): any[] => tableRows(table);
  const b: any = {
    eq: () => b,
    order: () => b,
    range: async (from: number, to: number) => {
      if (server.missingTables.has(table)) {
        return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      }
      return { data: rows().slice(from, to + 1), error: null };
    },
    maybeSingle: async () => {
      if (server.missingTables.has(table)) {
        return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      }
      return { data: rows()[0] ?? null, error: null };
    },
    then: (res: any, rej: any) =>
      Promise.resolve(
        server.missingTables.has(table)
          ? { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } }
          : { data: rows(), error: null },
      ).then(res, rej),
  };
  return b;
}

const mockClient = {
  auth: {
    getUser: async () => ({ data: { user: { id: 'user_1' } } }),
    getSession: async () => ({ data: { session: { user: { id: 'user_1' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  },
  from: (table: string) => ({
    select: () => selectBuilder(table),
    upsert: async (rowsIn: any, opts?: { onConflict?: string }) => {
      const rows: any[] = Array.isArray(rowsIn) ? rowsIn : [rowsIn];
      server.upsertCalls.push({ table, ids: rows.map((r: any) => r.id), onConflict: opts?.onConflict });
      if (server.missingTables.has(table)) {
        return { error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
      }
      const targets = server.conflictTargets.get(table);
      if (opts?.onConflict && targets && !targets.has(opts.onConflict)) {
        return {
          error: {
            code: '42P10',
            message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification',
          },
        };
      }
      const missingCols = server.missingColumns.get(table);
      if (missingCols) {
        for (const row of rows) {
          for (const col of Object.keys(row)) {
            if (missingCols.has(col)) {
              return {
                error: {
                  code: 'PGRST204',
                  message: `Could not find the '${col}' column of '${table}' in the schema cache`,
                },
              };
            }
          }
        }
      }
      if (rows.length > server.maxBatch) {
        return { error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      }
      const tableWide = server.tableError.get(table);
      if (tableWide) return { error: tableWide };
      for (const row of rows) {
        const p = server.poison.get(row.id);
        if (p) return { error: p };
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

const tabGuard = {
  suppress: false,
  otherLeader: false,
  shouldSuppressWrites: () => tabGuard.suppress,
  isOtherLeaderActive: () => tabGuard.otherLeader,
  isProvenLeader: () => !tabGuard.suppress && !tabGuard.otherLeader,
  isLeader: () => !tabGuard.suppress,
  hasOtherTab: () => tabGuard.otherLeader,
  subscribe: () => () => {},
  start: () => {},
};

vi.mock('@/lib/supabase/client', () => ({
  getSupabase: () => mockClient,
}));
vi.mock('@/lib/tab-leader', () => ({
  getTabLeaderGuard: () => tabGuard,
}));

import {
  syncEngine,
  isPermanentRowError,
  isMissingConflictTargetError,
  isOversizedBatchError,
  classifySyncError,
  decideCoachBlocksSync,
  coachBlocksSignature,
  writeCoachBlocksSyncMeta,
  preserveLocalOnlyFields,
  workoutExtras,
  extrasFields,
  WORKOUT_LOCAL_ONLY_FIELDS,
  userStatePayloadFromState,
  userStateSlicesFromPayload,
  isUserStateEmpty,
  isUserStatePayloadEmpty,
  resetLearnedConflictTargetsForTests,
  PUSH_CHUNK_SIZE,
} from '@/lib/supabase/sync';
import { getInitialCoachBlocksState } from '@/lib/block-engine';

const engine = syncEngine as any;
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';
const T3 = '2026-12-03T10:00:00.000Z';

const workout = (id: string, updatedAt: string, extra: Record<string, unknown> = {}): WorkoutEntry =>
  ({
    id,
    name: `Workout ${id}`,
    date: '2026-12-01',
    durationMinutes: 45,
    exercises: [],
    updatedAt,
    ...extra,
  }) as unknown as WorkoutEntry;

function seedStore(patch: Record<string, unknown> = {}) {
  useStore.setState({
    profile: {
      id: 'user_1',
      name: 'Batch Four',
      gender: 'male',
      bodyweightKg: 72,
      bodyweightLbs: 159,
      heightCm: 178,
      unit: 'kg',
      goals: ['build_muscle'],
      dietPreference: 'vegetarian',
      age: 30, // adult fixture (Batch 17 unknown-age goal enforcement)
      updatedAt: T2,
    } as unknown as UserProfile,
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
    ...patch,
  } as any);
}

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as any).localStorage.clear();
  server.tables.clear();
  server.upsertCalls = [];
  server.deleteCalls = [];
  server.poison.clear();
  server.tableError.clear();
  server.conflictTargets.clear();
  server.missingTables.clear();
  server.missingColumns.clear();
  server.maxBatch = Number.POSITIVE_INFINITY;
  tabGuard.suppress = false;
  tabGuard.otherLeader = false;
  resetLearnedConflictTargetsForTests();
  useStore.getState().clearAllData();
  engine.pendingSyncPromise = null;
  engine.dirtyDuringSync = false;
  engine.currentUser = { id: 'user_1', email: 'qa@example.com', isAnonymous: false };
  engine.pendingMergeChoiceFor = null;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: true },
    writable: true,
    configurable: true,
  });
});

describe('FUNC-9 classification', () => {
  it('21000/22001/42804 are permanent row errors', () => {
    for (const code of ['21000', '22001', '42804']) {
      expect(isPermanentRowError({ code, message: 'x' }), code).toBe(true);
    }
  });
  it('42P10 is the missing-conflict-target signature', () => {
    expect(isMissingConflictTargetError({ code: '42P10', message: 'x' })).toBe(true);
    expect(
      isMissingConflictTargetError({
        message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification',
      }),
    ).toBe(true);
    expect(isMissingConflictTargetError({ code: '23505', message: 'x' })).toBe(false);
  });
  it('57014/413 are oversized-batch errors', () => {
    expect(isOversizedBatchError({ code: '57014', message: 'x' })).toBe(true);
    expect(isOversizedBatchError({ status: 413, message: 'x' })).toBe(true);
    expect(isOversizedBatchError({ code: '23505', message: 'x' })).toBe(false);
  });
});

describe('FUNC-1 conflict-target fallback', () => {
  it('pre-migration: user_id,id answers 42P10, retry on id lands and is learned', async () => {
    server.conflictTargets.set('workouts', new Set(['id']));
    seedStore({ workouts: [workout('w1', T2)] });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('workouts').map((r) => r.id)).toEqual(['w1']);
    const targets = server.upsertCalls.filter((c) => c.table === 'workouts').map((c) => c.onConflict);
    expect(targets).toEqual(['user_id,id', 'id']);
    // Second push probes nothing: learned target used directly.
    server.upsertCalls = [];
    useStore.setState({ workouts: [workout('w1', T3)] } as any);
    await engine.syncPush();
    const targets2 = server.upsertCalls.filter((c) => c.table === 'workouts').map((c) => c.onConflict);
    expect(targets2).toEqual(['id']);
  });

  it('learned target never overrides the body_metrics date target', async () => {
    server.conflictTargets.set('body_metrics', new Set(['id', 'user_id,date']));
    const row = { id: 'm1', user_id: 'user_1', date: '2026-12-01', updated_at: T2 };
    await engine.pushRowBatch({ table: 'body_metrics', payloads: [row], onConflict: 'user_id,id' });
    server.upsertCalls = [];
    const outcome = await engine.pushRowBatch({
      table: 'body_metrics',
      payloads: [{ ...row, id: 'm2' }],
      onConflict: 'user_id,date',
    });
    expect(outcome.okIds).toEqual(['m2']);
    expect(server.upsertCalls.map((c) => c.onConflict)).toEqual(['user_id,date']);
  });

  it('post-migration: composite target used directly', async () => {
    server.conflictTargets.set('workouts', new Set(['user_id,id']));
    seedStore({ workouts: [workout('w1', T2)] });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    const targets = server.upsertCalls.filter((c) => c.table === 'workouts').map((c) => c.onConflict);
    expect(targets).toEqual(['user_id,id']);
  });
});

describe('FUNC-9 chunking, dedupe, split', () => {
  it('dedupes duplicate ids (last wins) instead of 21000-aborting', async () => {
    seedStore({
      workouts: [workout('w1', T1, { name: 'old' }), workout('w1', T2, { name: 'new' })],
    });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('workouts')).toHaveLength(1);
    expect(tableRows('workouts')[0].name).toBe('new');
  });

  it('chunks pushes at PUSH_CHUNK_SIZE', async () => {
    const rows = Array.from({ length: PUSH_CHUNK_SIZE + 50 }, (_, i) =>
      workout(`w${i}`, T2),
    );
    seedStore({ workouts: rows });
    await engine.syncPush();
    const sizes = server.upsertCalls.filter((c) => c.table === 'workouts').map((c) => c.ids.length);
    expect(sizes).toEqual([PUSH_CHUNK_SIZE, 50]);
    expect(tableRows('workouts')).toHaveLength(PUSH_CHUNK_SIZE + 50);
  });

  it('splits and retries smaller on statement timeout instead of wedging', async () => {
    server.maxBatch = 2;
    seedStore({ workouts: [workout('a', T2), workout('b', T2), workout('c', T2), workout('d', T2)] });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('workouts')).toHaveLength(4);
  });

  it('one poison row does not block the chunk (fan-out + quarantine)', async () => {
    server.poison.set('bad', { code: '22001', message: 'value too long' });
    seedStore({ workouts: [workout('good', T2), workout('bad', T2)] });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('workouts').map((r) => r.id)).toEqual(['good']);
  });
});

describe('FUNC-4 extras + preservation', () => {
  it('push carries pain/hold flags in extras; bare retry strips pre-migration', async () => {
    seedStore({
      workouts: [workout('w1', T2, { reportsPain: true, requestHold: true, planId: 'plan_push_day' })],
    });
    await engine.syncPush();
    const row = tableRows('workouts')[0];
    expect(row.extras).toMatchObject({ reportsPain: true, requestHold: true, planId: 'plan_push_day' });

    // Pre-migration: extras column absent → bare retry lands the row.
    server.tables.clear();
    server.missingColumns.set('workouts', new Set(['extras']));
    useStore.setState({
      workouts: [workout('w1', T3, { reportsPain: true })],
    } as any);
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('workouts')).toHaveLength(1);
    expect(tableRows('workouts')[0].extras).toBeUndefined();
  });

  it('preserveLocalOnlyFields: no extras evidence → local fields carried; extras authoritative → cleared stays cleared', () => {
    const local = [{ id: 'w1', reportsPain: true, planId: 'p1' }];
    const noEvidence = preserveLocalOnlyFields(
      [{ id: 'w1', name: 'remote' }],
      local,
      WORKOUT_LOCAL_ONLY_FIELDS,
    );
    expect(noEvidence[0]).toMatchObject({ reportsPain: true, planId: 'p1' });

    const authoritative = preserveLocalOnlyFields(
      [{ id: 'w1', name: 'remote', __extrasPresent: true } as any],
      local,
      WORKOUT_LOCAL_ONLY_FIELDS,
    );
    expect((authoritative[0] as any).reportsPain).toBeUndefined();
    expect((authoritative[0] as any).__extrasPresent).toBeUndefined();
  });

  it('extrasFields distinguishes absent evidence from authoritative empty', () => {
    expect(extrasFields(null, WORKOUT_LOCAL_ONLY_FIELDS)).toBeNull();
    expect(extrasFields(undefined, WORKOUT_LOCAL_ONLY_FIELDS)).toBeNull();
    expect(extrasFields({}, WORKOUT_LOCAL_ONLY_FIELDS)).toEqual({});
    expect(workoutExtras({ reportsPain: true })).toEqual({ reportsPain: true });
    expect(workoutExtras({})).toBeNull();
  });

  it('pull tie does not strip pain flag from the local row (same-device, pre-migration)', async () => {
    // Server row: same stamp, no extras column evidence.
    seedRow('workouts', {
      id: 'w1', user_id: 'user_1', name: 'Workout w1', date: '2026-12-01',
      duration_minutes: 45, notes: null, exercises: [], updated_at: T2,
    });
    seedStore({ workouts: [workout('w1', T2, { reportsPain: true, requestHold: true })] });
    await engine.triggerSyncNow();
    const local = useStore.getState().workouts.find((w) => w.id === 'w1') as any;
    expect(local.reportsPain).toBe(true);
    expect(local.requestHold).toBe(true);
  });
});

describe('FUNC-5 dirty-during-sync', () => {
  it('edit landing mid-sync schedules a follow-up push; status does not lie', async () => {
    seedStore({ workouts: [workout('w1', T2)] });
    engine.initialized = true;
    // Simulate the subscription seeing an edit while syncing.
    engine.state = { kind: 'syncing', attempt: 0, startedAt: Date.now(), wentOffline: false };
    const prev = useStore.getState();
    useStore.setState({ workouts: [workout('w1', T2), workout('w2', T3)] } as any);
    // The store subscription is only wired in init(); drive the same
    // decision the subscription makes.
    const { hasSyncedContentChanged, syncedSliceFromState } = await import('@/lib/supabase/sync');
    if (
      hasSyncedContentChanged(
        syncedSliceFromState(prev as unknown as Record<string, any>),
        syncedSliceFromState(useStore.getState() as unknown as Record<string, any>),
      )
    ) {
      engine.dirtyDuringSync = true;
    }
    expect(engine.dirtyDuringSync).toBe(true);
    const schedule = vi.spyOn(engine, 'scheduleDebouncedPush');
    engine.markSyncSucceeded();
    expect(engine.dirtyDuringSync).toBe(false);
    expect(schedule).toHaveBeenCalledTimes(1);
    schedule.mockRestore();
  });
});

describe('FUNC-6 coach-blocks push gate', () => {
  const withBlock = (id: string) => ({
    ...getInitialCoachBlocksState(),
    activeBlock: { id } as any,
  });

  it('stale device does not clobber a newer remote block on push', async () => {
    const local = withBlock('local-block');
    const remote = withBlock('remote-block');
    seedRow('coach_blocks', { id: 'user_1', user_id: 'user_1', payload: remote, updated_at: T3 });
    // FUNC-41: baselines are per-user; seed user_1's.
    writeCoachBlocksSyncMeta(
      {
        sig: coachBlocksSignature(local),
        remoteStamp: T1,
        localEditedAt: null,
      },
      'user_1',
    );
    seedStore({ coachBlocks: local });
    await engine.syncPush();
    expect(tableRows('coach_blocks')[0].payload).toEqual(remote);
  });

  it('cleared local state propagates empty over an existing remote row', async () => {
    const remote = withBlock('remote-block');
    seedRow('coach_blocks', { id: 'user_1', user_id: 'user_1', payload: remote, updated_at: T1 });
    const cleared = getInitialCoachBlocksState();
    writeCoachBlocksSyncMeta(
      {
        sig: coachBlocksSignature(remote),
        remoteStamp: T1,
        localEditedAt: T2,
      },
      'user_1',
    );
    seedStore({ coachBlocks: cleared });
    await engine.syncPush();
    const payload = tableRows('coach_blocks')[0].payload as any;
    expect(payload.activeBlock ?? null).toBeNull();
  });

  it('fresh device with empty local never writes an empty row over absent remote', async () => {
    seedStore({ coachBlocks: getInitialCoachBlocksState() });
    await engine.syncPush();
    expect(tableRows('coach_blocks')).toHaveLength(0);
  });

  it('decide: cleared local + unchanged remote → keep-local (push the clear)', () => {
    const cleared = getInitialCoachBlocksState();
    const remote = withBlock('remote-block');
    expect(
      decideCoachBlocksSync({
        isCrossAccountSwitch: false,
        local: cleared,
        remote,
        remoteUpdatedAt: T1,
        localSignature: coachBlocksSignature(cleared),
        meta: { sig: coachBlocksSignature(remote), remoteStamp: T1, localEditedAt: T2 },
      }),
    ).toBe('keep-local');
  });
});

describe('FUNC-8 user_state + DOB', () => {
  it('payload round-trips through sanitize; corrupt slices drop, sound ones survive', () => {
    const payload = userStatePayloadFromState({
      macroGoals: { calories: 2600, proteinG: 180 },
      weeklySchedule: { monday: { kind: 'training' } },
      waterLogs: { '2026-12-01': 1500 },
      creatineLogs: { '2026-12-01': { taken: true, amountG: 5 } },
      xp: 'corrupt',
    });
    const slices = userStateSlicesFromPayload(payload)!;
    expect(slices.macroGoals).toMatchObject({ calories: 2600 });
    expect(slices.waterLogs).toEqual({ '2026-12-01': 1500 });
    expect(slices.creatineLogs).toEqual({ '2026-12-01': { taken: true, amountG: 5 } });
    expect('xp' in slices).toBe(false);
    expect(userStateSlicesFromPayload(null)).toBeNull();
    expect(userStateSlicesFromPayload({ nope: true })).toBeNull();
  });

  it('fresh slate reads empty; any real slice reads non-empty', () => {
    expect(isUserStateEmpty(buildFreshHistoryState())).toBe(true);
    expect(
      isUserStateEmpty({ ...buildFreshHistoryState(), macroGoals: { calories: 1, proteinG: 1 } }),
    ).toBe(false);
    expect(isUserStatePayloadEmpty(userStatePayloadFromState(buildFreshHistoryState()))).toBe(true);
  });

  it('push writes user_state; pull on a fresh device restores goals/schedule/logs', async () => {
    seedStore({
      macroGoals: { calories: 2600, proteinG: 180, carbsG: 300, fatG: 80 },
      waterLogs: { '2026-12-01': 2000 },
      gymLogs: { '2026-12-01': true },
    });
    await engine.syncPush();
    expect(tableRows('user_state')).toHaveLength(1);

    // Fresh device: wipe local slices AND sync baselines (a real
    // fresh device has no meta), keep the server row.
    useStore.getState().clearAllData();
    (globalThis as any).localStorage.clear();
    seedStore({});
    await engine.triggerSyncNow();
    const s = useStore.getState() as any;
    expect(s.macroGoals).toMatchObject({ calories: 2600, proteinG: 180 });
    expect(s.waterLogs).toEqual({ '2026-12-01': 2000 });
    expect(s.gymLogs).toEqual({ '2026-12-01': true });
  });

  it('pre-migration: missing user_state table degrades silently, cycle still synced', async () => {
    server.missingTables.add('user_state');
    seedStore({ macroGoals: { calories: 2600, proteinG: 180 } });
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
  });

  it('profile push carries date_of_birth + user_mode; bare retry pre-migration', async () => {
    seedStore({});
    useStore.setState({
      profile: {
        ...(useStore.getState().profile as any),
        dateOfBirth: '2000-05-01',
        userMode: 'intermediate',
        updatedAt: T3,
      },
    } as any);
    await engine.syncPush();
    expect(tableRows('profiles')[0]).toMatchObject({
      date_of_birth: '2000-05-01',
      user_mode: 'intermediate',
    });

    server.tables.clear();
    server.missingColumns.set('profiles', new Set(['date_of_birth', 'user_mode']));
    await engine.syncPush();
    expect(syncEngine.getStatus().status).toBe('synced');
    expect(tableRows('profiles')).toHaveLength(1);
  });

  it('pull restores DOB + derived age from the profile row', async () => {
    seedRow('profiles', {
      id: 'user_1', name: 'Batch Four', gender: 'male', bodyweight_kg: 72,
      bodyweight_lbs: 159, height_cm: 178, unit: 'kg', goals: ['build_muscle'],
      diet_preference: 'vegetarian', date_of_birth: '2000-05-01',
      user_mode: 'advanced', created_at: T1, updated_at: T3,
    });
    seedStore({});
    await engine.triggerSyncNow();
    const profile = useStore.getState().profile as any;
    expect(profile.dateOfBirth).toBe('2000-05-01');
    expect(profile.userMode).toBe('advanced');
    expect(typeof profile.age).toBe('number');
    expect(profile.age).toBeGreaterThan(20);
  });
});

describe('FUNC-10 follower tab', () => {
  it('follower runs no full sync and no push', async () => {
    tabGuard.suppress = true;
    tabGuard.otherLeader = true;
    seedStore({ workouts: [workout('w1', T2)] });
    await engine.triggerSyncNow();
    await engine.syncPush();
    expect(server.upsertCalls).toHaveLength(0);
    expect(tableRows('workouts')).toHaveLength(0);
  });

  it('leader syncs normally', async () => {
    seedStore({ workouts: [workout('w1', T2)] });
    await engine.syncPush();
    expect(tableRows('workouts')).toHaveLength(1);
  });
});

describe('REL-3 timeouts', () => {
  it('fetchWithTimeout aborts a hung request with TimeoutError', async () => {
    const hung = (_input: any, init?: any) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal.reason));
      });
    const wrapped = fetchWithTimeout(20, hung as any);
    await expect(wrapped('https://example.invalid')).rejects.toMatchObject({
      name: 'TimeoutError',
    });
  });

  it('caller signal wins over the wrapper deadline', async () => {
    const seen: any[] = [];
    const base = async (_input: any, init?: any) => {
      seen.push(init?.signal);
      return new Response('ok');
    };
    const controller = new AbortController();
    const wrapped = fetchWithTimeout(20, base as any);
    await wrapped('https://example.invalid', { signal: controller.signal });
    expect(seen[0]).toBe(controller.signal);
  });

  it('timeout classifies as server (retryable), never offline/auth', () => {
    const err = new Error('Supabase request timed out after 15000ms');
    err.name = 'TimeoutError';
    expect(isFetchTimeoutError(err)).toBe(true);
    expect(classifySyncError(err)).toBe('server');
    expect(classifySyncError({ cause: err })).toBe('server');
  });
});

describe('persist-sanitize creatineLogs regression (found in Batch 4)', () => {
  it('creatine log objects survive sanitization', () => {
    const { state } = sanitizeStateSlices({
      creatineLogs: { '2026-12-01': { taken: true, amountG: 5 } },
      waterLogs: { '2026-12-01': 1500, bad: 'x' },
    });
    expect(state.creatineLogs).toEqual({ '2026-12-01': { taken: true, amountG: 5 } });
    expect(state.waterLogs).toEqual({ '2026-12-01': 1500 });
  });
});
