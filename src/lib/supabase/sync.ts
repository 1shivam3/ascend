import { getSupabase } from './client';
import { normalizeDateToLocalDay } from '../formatters';
import { useStore, resolveAvatar, buildFreshHistoryState, PROGRESS_PHOTOS_KEY, stampTombstoneDeletes, clearTombstoneStamps } from '../store';
import { getTabLeaderGuard } from '../tab-leader';
import { UserProfile, PersonalRecord, WorkoutEntry, MealEntry, BodyMetricEntry, PlannedWorkout, MacroGoals } from '../types';
import {
  mergeRemotePlans,
  mergeRemoteRecords,
  dedupeBodyMetricsByDate,
  isLocalProfileNewer,
  buildPlanExtras,
  planFieldsFromExtras,
  recomputePullSlices,
  filterRowsForPush,
  shouldPushRow,
  shouldDropStaleProfileUpdate,
  resolveDeleteVsEdit,
  effectiveTombstones,
  applyRemoteTombstones,
  partitionTombstonesForPush,
  filterOutServerDeleted,
  parseEditStamp,
  stampedTombstones,
  tombstoneStampKey,
  type PullSliceKey,
  type PullConflict,
  type StampedTombstone,
  type TombstoneCollection,
} from './reconcile';
import {
  syncStateReducer,
  initialSyncState,
  isSyncRunning,
  toLegacySyncStatus,
  syncStateError,
  type SyncState,
  type SyncEvent,
  type LegacySyncStatus,
  type SyncErrorKind,
} from './sync-state';
import { decideStartFreshGate } from '../start-fresh-guard';
import { classifyIdentity, isCrossAccountProfile, type IdentityProfile } from '../identity';
import { hasRetainedHistory, readArchiveGenerations } from '../history-fork';
import { clearLoggedOutLatch, isLoggedOutLatchSet, markLoggedOut } from '../logged-out-latch';
import { DEFAULT_BODYWEIGHT_KG } from '../defaults';
import { getInitialCoachBlocksState, type CoachBlocksState } from '../block-engine';
import { apiFetch } from '../api-client';
import { isFetchTimeoutError } from './fetch-timeout';
import { sanitizeStateSlices } from '../persist-sanitize';
import { calculateAgeFromDob } from '../age';
import { isNativePlatform, registerNativeAuthListener, signInWithOAuthNative } from '../native-auth';
import { writeSyncConflictNotice } from '../sync-conflict-notice';
import { enforceStoredMacroGoals } from '../minor-targets';
export {
  SYNC_CONFLICT_NOTICE_KEY,
  readSyncConflictNotice,
  clearSyncConflictNotice,
} from '../sync-conflict-notice';

/** Page size for sync reads — equal to the PostgREST row cap. */
export const SYNC_READ_PAGE_SIZE = 1000;

/**
 * FUNC-2: throw on the first failed pull read. A PostgREST error
 * carries data:null, which downstream merge code reads as "the
 * account has no rows" — the exact misreading that wiped local
 * state on cross-account switch. The thrown error keeps the
 * original PostgREST message/code (classifySyncError reads them)
 * and names the table for the failure banner/logs.
 */
export function assertPullSucceeded(
  results: ReadonlyArray<readonly [string, { error: unknown }]>,
): void {
  for (const [table, result] of results) {
    if (result?.error) {
      const err = result.error as { message?: string; code?: string };
      const wrapped = new Error(
        `Sync pull failed (${table}): ${err?.message || 'unknown error'}`,
      ) as Error & { code?: string; cause?: unknown };
      if (err?.code) wrapped.code = err.code;
      wrapped.cause = result.error;
      throw wrapped;
    }
  }
}

/**
 * DI2-1 (audit-3): fetch ALL of one user's rows from a sync table,
 * paging past the 1,000-row PostgREST cap (supabase/config.toml
 * max_rows = 1000) with a stable id order + .range(), mirroring the
 * SEC-09 subscriptions helper (notification-dispatch.ts). The bare
 * .select().eq() reads this replaces silently truncated at 1,000
 * rows, which (a) lost rows on new-device restore, (b) made the push
 * stamp-gate treat past-cap rows as absent (stale local copies could
 * overwrite newer remote edits), and (c) let tombstone pruning clear
 * tombstones whose server rows sat past the cap — resurrecting
 * deleted records on the next pull. There is deliberately NO total
 * cap here: the merge, stamp-gate and tombstone logic are only
 * correct over the complete set.
 *
 * Returns the PostgREST shape ({ data, error }) so call sites keep
 * their existing handling. Client doubles without order/range keep
 * the legacy single-query behaviour (feature-detected, same as
 * fetchAllSubscriptions) — the real client always paginates.
 */
export async function fetchAllUserRowsPaged(
  supabase: any,
  table: string,
  columns: string,
  filterColumn: string,
  filterValue: string,
): Promise<{ data: any[] | null; error: any }> {
  const build = () => supabase.from(table).select(columns).eq(filterColumn, filterValue);
  const probe = build();
  const ordered =
    probe && typeof probe.order === 'function' ? probe.order('id', { ascending: true }) : null;
  if (!ordered || typeof ordered.range !== 'function') {
    const { data, error } = await probe;
    return { data: (data as any[] | null) ?? null, error: error ?? null };
  }
  const rows: any[] = [];
  for (let from = 0; ; from += SYNC_READ_PAGE_SIZE) {
    const { data, error } = await build()
      .order('id', { ascending: true })
      .range(from, from + SYNC_READ_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const page = (data as any[] | null) || [];
    rows.push(...page);
    if (page.length < SYNC_READ_PAGE_SIZE) return { data: rows, error: null };
  }
}

/**
 * Sync convergence S1/S2: the server tombstone layer
 * (public.sync_tombstones, migration 2026110501). One row per
 * deletion: (collection, record_id, deleted_at). The table has no
 * `id` column (its PK is the triple), so it cannot reuse
 * fetchAllUserRowsPaged's `id` ordering — this twin pages by
 * record_id with the same feature-detection posture for client
 * doubles. Rows for unknown collections are dropped defensively.
 * Errors come back as `error`; the caller (fetchSyncTombstones)
 * treats ONLY missing-table codes as "layer unavailable"
 * (pre-convergence behaviour) and aborts the cycle on any other
 * failure (FUNC-35).
 */
const SYNC_TOMBSTONE_COLLECTIONS: readonly TombstoneCollection[] = [
  'planned_workouts',
  'personal_records',
  'workouts',
  'meals',
  'body_metrics',
];

export interface SyncTombstoneRow {
  collection: TombstoneCollection;
  recordId: string;
  deletedAt: string | null;
}

export async function fetchSyncTombstoneRows(
  supabase: any,
  userId: string,
): Promise<{ data: SyncTombstoneRow[] | null; error: any }> {
  const build = () =>
    supabase
      .from('sync_tombstones')
      .select('collection, record_id, deleted_at')
      .eq('user_id', userId);
  const mapRows = (rows: any[]): SyncTombstoneRow[] =>
    (rows || [])
      .filter(
        (r: any) =>
          r &&
          typeof r.record_id === 'string' &&
          (SYNC_TOMBSTONE_COLLECTIONS as readonly string[]).includes(r.collection),
      )
      .map((r: any) => ({
        collection: r.collection as TombstoneCollection,
        recordId: r.record_id as string,
        deletedAt: typeof r.deleted_at === 'string' ? r.deleted_at : null,
      }));
  const probe = build();
  const ordered =
    probe && typeof probe.order === 'function'
      ? probe.order('record_id', { ascending: true })
      : null;
  if (!ordered || typeof ordered.range !== 'function') {
    const { data, error } = await probe;
    if (error) return { data: null, error };
    return { data: mapRows(data), error: null };
  }
  const rows: any[] = [];
  for (let from = 0; ; from += SYNC_READ_PAGE_SIZE) {
    const { data, error } = await build()
      .order('record_id', { ascending: true })
      .range(from, from + SYNC_READ_PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const page = (data as any[] | null) || [];
    rows.push(...page);
    if (page.length < SYNC_READ_PAGE_SIZE) return { data: mapRows(rows), error: null };
  }
}

/**
 * Gauntlet DI-03: the unsynced-slice reset applied on a cross-account
 * switch, as a pure, testable builder. The switch branch's comment
 * promises "Replace local store completely", but only the 6 synced
 * slices were replaced — coach blocks, weekly reviews, water/creatine
 * logs, habits, goals, XP, streak, challenges and friends survived into
 * the next account on the same device. This returns the fresh slate
 * MINUS the synced collections (the caller overwrites those from remote
 * rows) plus the separately-persisted progress photos.
 * Device-level preferences (theme, language,
 * density, today layout, notification prefs, ui prefs) are deliberately
 * NOT reset: they belong to the device, not the account.
 */
export function buildCrossAccountResetUpdates(): Record<string, unknown> {
  const fresh = buildFreshHistoryState() as Record<string, unknown>;
  const { prs: _prs, workouts: _workouts, meals: _meals, bodyMetrics: _bodyMetrics, plannedWorkouts: _plannedWorkouts, ...unsynced } = fresh;
  return {
    ...unsynced,
    progressPhotos: [],
  };
}

/**
 * P3-N4: does the previous account hold anything on this device
 * that the cross-account wipe would destroy? History records,
 * progress photos, a non-empty user_state document, or coach
 * blocks. When true, a failed archive write BLOCKS the switch
 * (fail closed, like the merge choice) instead of wiping the
 * only copy — the archive embeds photo data URLs across two
 * generations, so quota failure on a shared phone is realistic.
 * When false there is nothing to lose and a failed archive of
 * an empty slate must not wedge the switch forever.
 */
export function crossAccountArchiveRequired(state: Record<string, any>): boolean {
  return (
    hasRetainedHistory({
      workouts: state.workouts,
      meals: state.meals,
      plannedWorkouts: state.plannedWorkouts,
      prs: state.prs,
      bodyMetrics: state.bodyMetrics,
      prTargets: state.prTargets,
      macroGoals: state.macroGoals,
    }) ||
    (Array.isArray(state.progressPhotos) && state.progressPhotos.length > 0) ||
    !isUserStateEmpty(state as Record<string, unknown>) ||
    !isCoachBlocksStateEmpty(state.coachBlocks) ||
    // Batch 17 (archive LOW): a draft-only or lifter-only device
    // holds real, wipe-destroyed state that none of the checks
    // above see — the in-progress workout draft and the lifter
    // twin profile live outside user_state/history. Count them.
    (state.activeWorkoutDraft &&
      Array.isArray(state.activeWorkoutDraft.exercises) &&
      state.activeWorkoutDraft.exercises.length > 0) ||
    (state.lifterProfile !== null && state.lifterProfile !== undefined)
  );
}

/**
 * Batch 17 P4-N1G: habit/progress slices that count as device
 * data for the merge-choice gate. The gate previously counted
 * history rows only, so a habit-only guest (water, check-ins,
 * custom foods — no workouts/meals) never got the merge choice
 * and the no-baseline merge silently overwrote cloud slices.
 * Compared against the fresh slate per slice, so seeded defaults
 * (favoriteFoods, xp/streak initial states) never self-trigger.
 * macroGoals/weeklySchedule/trainingProfile are excluded:
 * onboarding seeds them before any user data exists.
 */
export const HABIT_MERGE_SLICE_KEYS = [
  'waterLogs',
  'creatineLogs',
  'gymLogs',
  'dailyCheckins',
  'customFoods',
  'favoriteFoods',
  'challenges',
  'friendChallenges',
  'weeklyReviews',
  'goals',
  'xp',
  'streak',
  'runProgram',
  'coach',
] as const;

export function localDeviceHasMergeableData(state: Record<string, any>): boolean {
  if (
    hasRetainedHistory({
      workouts: state.workouts,
      meals: state.meals,
      plannedWorkouts: state.plannedWorkouts,
      prs: state.prs,
      bodyMetrics: state.bodyMetrics,
      prTargets: state.prTargets,
      macroGoals: state.macroGoals,
    })
  ) {
    return true;
  }
  const fresh = buildFreshHistoryState() as Record<string, unknown>;
  return HABIT_MERGE_SLICE_KEYS.some(
    (key) => sliceSignature(state[key] ?? null) !== sliceSignature(fresh[key] ?? null),
  );
}


/**
 * Batch 17 P4-P1S: diet provenance syncs WITH the diet.
 * dietPreferenceSource was local-only: a seeded-default device
 * winning profile LWW pushed 'non_vegetarian' as fact, and the
 * pull overwrote diet while keeping the local source — a
 * vegetarian phone could end up non_vegetarian + source 'user'
 * and chicken anchors returned. Now the source rides the
 * profile payload (profiles.diet_preference_source, migration
 * 2026121501; bare-retry stripped pre-migration) and pull
 * applies diet+source together, never mixing remote diet with
 * local source. Legacy rows without a source: a restrictive
 * diet could only have been picked ('user'); non-vegetarian
 * reads as unknown (source 'default' — the seeded/unknown
 * marker dietForProteinTarget already honours).
 */
export function resolveDietProvenance(
  diet: string | null | undefined,
  source: string | null | undefined,
): { dietPreference: string; dietPreferenceSource: 'user' | 'default' } {
  const dietPreference = diet || 'non_vegetarian';
  const restrictive =
    dietPreference === 'vegetarian' ||
    dietPreference === 'eggitarian' ||
    dietPreference === 'vegan';
  if (restrictive) return { dietPreference, dietPreferenceSource: 'user' };
  return {
    dietPreference,
    dietPreferenceSource: source === 'user' ? 'user' : 'default',
  };
}

export const CROSS_ACCOUNT_ARCHIVE_FAILED_MESSAGE =
  'Could not archive the previous account data on this device, so the account switch was stopped to avoid losing it. Free up storage space and try again.';

/** Map a `planned_workouts` row to a local plan, restoring the
 *  column-less fields (description / goalTag / intensityMode) from the
 *  row's `extras` jsonb when present (QA4-006). Rows from a database
 *  without the extras column simply have no `extras` key. */
function planFromRemoteRow(r: any): PlannedWorkout {
  return {
    id: r.id,
    name: r.name,
    exercises: r.exercises || [],
    createdAt: r.created_at || new Date().toISOString(),
    // R1/DI-08: carry the server stamp into the local row so
    // newest-wins comparisons work on the next sync.
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
    ...planFieldsFromExtras(r.extras),
  };
}

/**
 * Gauntlet DI-02: body-metric measurement columns. The local entry
 * carries bodyFatPct / chestIn / waistIn / hipsIn and CSV export
 * includes them, but the sync push/pull field lists dropped them and
 * the table has no such columns — so measurements tracked on one
 * device vanished on the next. The push mapping carries the fields;
 * the pull mapping restores them when present and tolerates their
 * absence pre-migration (select * simply omits missing columns).
 * The push retry (see pushLocalData) strips them on a missing-column
 * error, so this code is safe to ship before the 2026102801 migration
 * is applied — and starts syncing measurements the moment it is.
 */
export function bodyMetricRowForPush(b: BodyMetricEntry, userId: string): Record<string, unknown> {
  return {
    id: b.id,
    user_id: userId,
    date: b.date,
    weight_kg: b.weightKg,
    height_cm: b.heightCm || null,
    body_fat_pct: b.bodyFatPct ?? null,
    chest_in: b.chestIn ?? null,
    waist_in: b.waistIn ?? null,
    hips_in: b.hipsIn ?? null,
    notes: b.notes || null,
    // FUNC-4: `source` has no column — extras (bare retry strips
    // it pre-migration, see pushLocalData body-metrics step).
    extras: bodyMetricExtras(b as unknown as Record<string, unknown>),
    // R1/DI-08: carry the row's own last-edit stamp up — stamping
    // `now` here used to make every push look newest and overwrite
    // newer remote rows. Rows without a stamp still get `now` (the
    // push gate only upserts those when they are absent remotely,
    // where there is nothing to clobber).
    updated_at: b.updatedAt || new Date().toISOString(),
  };
}

export function bodyMetricFromRemoteRow(r: any): BodyMetricEntry {
  const extras = extrasFields(r.extras, BODY_METRIC_LOCAL_ONLY_FIELDS);
  return {
    id: r.id,
    date: r.date,
    weightKg: Number(r.weight_kg),
    heightCm: r.height_cm ? Number(r.height_cm) : undefined,
    bodyFatPct: r.body_fat_pct != null ? Number(r.body_fat_pct) : undefined,
    chestIn: r.chest_in != null ? Number(r.chest_in) : undefined,
    waistIn: r.waist_in != null ? Number(r.waist_in) : undefined,
    hipsIn: r.hips_in != null ? Number(r.hips_in) : undefined,
    notes: r.notes || undefined,
    // FUNC-4: source rides extras; __extrasPresent marks the row
    // as extras-authoritative for preserveLocalOnlyFields.
    ...(extras ? { ...extras, __extrasPresent: true } : {}),
    // R1/DI-08: carry the server stamp into the local row.
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
  } as BodyMetricEntry;
}

/** FUNC-4: map a personal_records row, restoring extras fields. */
export function prFromRemoteRow(r: any): PersonalRecord {
  const extras = extrasFields(r.extras, PR_LOCAL_ONLY_FIELDS);
  return {
    id: r.id,
    exercise: r.exercise,
    weightKg: Number(r.weight_kg),
    weightLbs: Number(r.weight_lbs),
    reps: Number(r.reps),
    oneRepMax: Number(r.one_rep_max),
    date: r.date,
    notes: r.notes || undefined,
    ...(extras ? { ...extras, __extrasPresent: true } : {}),
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
  } as PersonalRecord;
}

/** FUNC-4: map a workouts row, restoring extras fields. */
export function workoutFromRemoteRow(r: any): WorkoutEntry {
  const extras = extrasFields(r.extras, WORKOUT_LOCAL_ONLY_FIELDS);
  return {
    id: r.id,
    name: r.name || undefined,
    // Gauntlet DI-01: legacy cloud rows may carry ISO timestamps
    // from the Log Past flow; the store contract is YYYY-MM-DD.
    date: normalizeDateToLocalDay(r.date),
    durationMinutes: r.duration_minutes || undefined,
    notes: r.notes || undefined,
    exercises: r.exercises || [],
    ...(extras ? { ...extras, __extrasPresent: true } : {}),
    ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
  } as WorkoutEntry;
}

/** The remote body_metrics fields the push plan needs (D-Q2-1). */
export interface RemoteBodyMetricRow {
  id: string;
  date: string;
  updated_at?: string | null;
}

export interface BodyMetricPushPlan {
  /** Upsert keyed on `id` — no foreign row holds these dates. */
  idUpserts: BodyMetricEntry[];
  /**
   * Upsert keyed on `(user_id, date)` — atomically replaces the
   * foreign row holding the date, in one statement.
   */
  dateUpserts: BodyMetricEntry[];
  /**
   * Rows the push must not touch this cycle: the remote side holds
   * the date with an equal-or-newer stamp, or the row's identity is
   * tangled (its id also exists remotely under another date) and
   * only the pull merge can resolve it.
   */
  skipped: BodyMetricEntry[];
}

/**
 * D-Q2-1: plan one body-metrics push against the remote rows.
 *
 * body_metrics has a UNIQUE(user_id, date) constraint, but the push
 * gate historically compared rows by id only. A local metric whose
 * date is already held server-side under a DIFFERENT id (the classic
 * case: this device superseded a pulled row locally, or two devices
 * logged the same day) passed the id gate as "absent remotely" and
 * its upsert 409'd on body_metrics_user_date_unique — every cycle,
 * forever, holding the whole sync in the error state.
 *
 * The plan extends the R1/DI-08 stamp discipline from ids to dates:
 * per date, the newest-stamped contender wins, judged by
 * shouldPushRow exactly like the id gate.
 * - No foreign holder for the date → the classic id gate decides.
 * - A foreign row holds the date and the local row is strictly
 *   newer → upsert on the (user_id, date) conflict target: Postgres
 *   rewrites the holder row into ours in a single statement, so the
 *   date is never left empty and can never 409.
 * - The foreign row is equal-or-newer (or either stamp is
 *   unparseable) → skip; the pull adopts the remote row and the
 *   local dedupe supersedes ours.
 * - Our id ALSO exists remotely under a different date (a date edit
 *   raced a same-date create) → skip: rewriting either row could
 *   collide with the other; the pull merge + dedupe untangles
 *   identity first, then a later push proceeds cleanly.
 *
 * Pure function — the push path and the tests both consume it.
 */
export function planBodyMetricPush(
  localRows: BodyMetricEntry[],
  remoteRows: RemoteBodyMetricRow[],
): BodyMetricPushPlan {
  const remoteById = new Map(remoteRows.map((r) => [r.id, r]));
  const remoteByDate = new Map(remoteRows.map((r) => [r.date, r]));
  const idUpserts: BodyMetricEntry[] = [];
  const dateUpserts: BodyMetricEntry[] = [];
  const skipped: BodyMetricEntry[] = [];
  for (const row of localRows) {
    const partner = remoteByDate.get(row.date);
    if (partner && partner.id !== row.id) {
      if (remoteById.has(row.id)) {
        skipped.push(row);
      } else if (shouldPushRow(row.updatedAt, partner.updated_at)) {
        dateUpserts.push(row);
      } else {
        skipped.push(row);
      }
      continue;
    }
    const remote = remoteById.get(row.id);
    if (remote === undefined || shouldPushRow(row.updatedAt, remote.updated_at)) {
      idUpserts.push(row);
    } else {
      skipped.push(row);
    }
  }
  return { idUpserts, dateUpserts, skipped };
}

/**
 * F-11 (Build-my-block audit): coach block state sync.
 *
 * The coach_blocks table (schema.sql §16; migration
 * 2026102701_add_coach_tables_and_plan_extras.sql) is a per-user
 * JSONB document: one row per user, id = the user's id (the profiles
 * pattern), the whole CoachBlocksState in `payload`. Before F-11 the
 * client never read or wrote it, so the active block, a pending
 * proposal and the progression schemes lived only in local
 * persistence — a device switch silently lost the block even though
 * its plans synced.
 */
/** Coach-blocks fields that merge per-slice (P3-N1). */
export const COACH_BLOCKS_SLICE_KEYS = [
  'pendingProposal',
  'activeBlock',
  'pastBlocks',
  'adoptedPlans',
  'plateauProposals',
  'dismissedProposals',
  'compactedBlockCount',
] as const;

export function coachBlocksRowForPush(
  state: CoachBlocksState,
  userId: string,
  sliceStamps?: Record<string, string | null> | null,
): Record<string, unknown> {
  // P3-N1: per-slice edit stamps ride inside the payload as
  // `__sliceStamps` (older clients ignore the extra field; their
  // pushes drop it and the next new-client push re-derives stamps
  // from its baseline). With no stamps known the payload is the
  // bare state, exactly as before.
  const stamps = sanitizeSliceStamps(sliceStamps, COACH_BLOCKS_SLICE_KEYS);
  return {
    id: userId,
    user_id: userId,
    payload:
      Object.keys(stamps).length > 0 ? { ...state, __sliceStamps: stamps } : state,
    updated_at: new Date().toISOString(),
  };
}

/** Extract the (sanitized) per-slice stamps from a coach_blocks payload. */
export function coachBlocksSliceStampsFromPayload(
  payload: unknown,
): Record<string, string> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return sanitizeSliceStamps(
    (payload as { __sliceStamps?: unknown }).__sliceStamps,
    COACH_BLOCKS_SLICE_KEYS,
  );
}

/**
 * Parse a remote payload back into a CoachBlocksState, field by
 * field against the initial state, so a malformed or older payload
 * can never produce a half-shaped slice. Returns null when the
 * payload is not an object at all.
 */
export function coachBlocksStateFromPayload(payload: unknown): CoachBlocksState | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const p = payload as Partial<CoachBlocksState>;
  const initial = getInitialCoachBlocksState();
  return {
    pendingProposal: p.pendingProposal ?? initial.pendingProposal,
    activeBlock: p.activeBlock ?? initial.activeBlock,
    pastBlocks: Array.isArray(p.pastBlocks) ? p.pastBlocks : initial.pastBlocks,
    adoptedPlans:
      p.adoptedPlans && typeof p.adoptedPlans === 'object' && !Array.isArray(p.adoptedPlans)
        ? p.adoptedPlans
        : initial.adoptedPlans,
    plateauProposals: Array.isArray(p.plateauProposals)
      ? p.plateauProposals
      : initial.plateauProposals,
    // P3-N1: these two fields were dropped on adopt (the payload
    // carried them; the parser rebuilt them from initial state),
    // so a device switch silently forgot dismissed proposals and
    // the compaction count. Carry them, shape-checked.
    dismissedProposals: Array.isArray(p.dismissedProposals)
      ? p.dismissedProposals
      : initial.dismissedProposals,
    compactedBlockCount:
      typeof p.compactedBlockCount === 'number' &&
      Number.isFinite(p.compactedBlockCount) &&
      p.compactedBlockCount >= 0
        ? Math.floor(p.compactedBlockCount)
        : initial.compactedBlockCount,
  };
}

/** True when there is nothing worth syncing or adopting. */
export function isCoachBlocksStateEmpty(
  state: CoachBlocksState | null | undefined,
): boolean {
  if (!state) return true;
  return (
    !state.activeBlock &&
    !state.pendingProposal &&
    (state.pastBlocks?.length ?? 0) === 0 &&
    (state.plateauProposals?.length ?? 0) === 0 &&
    // P3-N1: a dismissal record is real state (it stops the coach
    // re-proposing a refused block) — dismissed-only is not empty.
    (state.dismissedProposals?.length ?? 0) === 0 &&
    Object.keys(state.adoptedPlans ?? {}).length === 0
  );
}

/**
 * S3 (sync convergence): stamp-gated coach-blocks adoption.
 *
 * The pre-S3 adoption rule (shouldAdoptCoachBlocks, removed in
 * Phase 2.3 §11 — grep proved it had no production caller; its
 * cases are covered against the live gate in
 * tests/coach-blocks-stamp-sync.test.ts) never adopted when both
 * sides were non-empty, so two devices with a block each diverged
 * silently —
 * whichever pushed last won the row, and the other device never
 * learned. The gate below keeps the F-11 cases (no remote → keep;
 * cross-account → adopt; empty local → adopt) and adds ordering for
 * the both-non-empty case, driven by a small persisted baseline:
 *
 * CoachBlocksSyncMeta records, as of the last settled sync, the
 * local state's signature, the remote row's updated_at, and when
 * the local state last diverged from that signature (maintained by
 * the engine's store subscription). With a baseline:
 *  - local unchanged → adopt iff the remote stamp moved;
 *  - remote unchanged → keep local (the push carries it up);
 *  - both changed → the newer stamp wins; a tie, or a remote stamp
 *    at least as new as the local edit, adopts (devices converge on
 *    the server copy instead of flip-flopping). An untimed local
 *    divergence is NEVER adopted over — keep local is the safe side.
 * With NO baseline (first sync after this ships) both-non-empty
 * keeps local — exactly the pre-S3 behaviour — and the baseline is
 * seeded from that settled state, so later divergence is gated.
 */
export interface CoachBlocksSyncMeta {
  /** Signature of the local coach-blocks state at the last settled sync. */
  sig: string;
  /** The remote row's updated_at at the last settled sync (null = no row seen). */
  remoteStamp: string | null;
  /** When the local state last diverged from `sig` (ISO), null while it matches. */
  localEditedAt: string | null;
  /**
   * P3-N1: per-slice baseline signatures — the slice contents both
   * sides agreed on at the last settle. A slice whose local sig
   * differs was edited here; one whose remote sig differs was
   * edited elsewhere; only slices BOTH sides changed need stamp
   * arbitration. Absent on pre-P3-N1 baselines (merge falls back
   * to stamps / fresh-default / keep-local per slice, then seeds
   * these on the next settle).
   */
  sliceSigs?: Record<string, string>;
  /**
   * P3-N1: per-slice local edit stamps (ISO). Maintained by the
   * store subscription on every slice change; carried in the
   * pushed payload so the other device can arbitrate the slices
   * both sides changed. A missing stamp means "edited at an
   * unknown time" (guest / pre-engine cold start) and loses only
   * its own slice, never the whole document.
   */
  sliceStamps?: Record<string, string | null>;
}

export const COACH_BLOCKS_SYNC_META_KEY = 'ascend_coach_blocks_sync_meta';

/**
 * Canonical (sorted-key) serialization: object keys are sorted at
 * every level, array order is preserved (sequence is content).
 * Two states with identical content but different key order — a
 * payload round-trip can reorder keys — serialize identically.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`)
    .join(',')}}`;
}

/**
 * Content signature for the singleton state (§11, Phase 2.3:
 * canonical — key order is NOT content; the pre-2.3 JSON.stringify
 * signature read a key-reordered round-trip as a divergence and
 * poisoned the baseline). NOTE: signature VALUES changed with
 * canonicalization; a persisted pre-2.3 baseline simply reads as
 * "local changed" once, resolves keep-local (the safe side), and
 * the next settle re-seeds it in canonical form.
 */
export function coachBlocksSignature(state: CoachBlocksState | null | undefined): string {
  return canonicalStringify(state ?? null);
}

/** P3-N1: content signature of ONE slice (canonical, like the whole-doc sig). */
export function sliceSignature(value: unknown): string {
  return canonicalStringify(value ?? null);
}

/** P3-N1: per-slice baseline signatures for a slice record. */
export function sliceSignatures(
  slices: Record<string, unknown>,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) out[key] = sliceSignature(slices[key] ?? null);
  return out;
}

/**
 * P3-N1: keep only well-formed slice stamps for known keys.
 * Anything else in a payload/meta is dropped, never trusted.
 * Far-future stamps survive sanitizing but read as untrusted at
 * comparison time (parseEditStamp, P3-C3).
 */
export function sanitizeSliceStamps(
  raw: unknown,
  keys: readonly string[],
): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const allowed = new Set(keys);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(key) || typeof value !== 'string') continue;
    const t = Date.parse(value);
    if (!Number.isFinite(t)) continue;
    out[key] = new Date(t).toISOString();
  }
  return out;
}

/** P3-N1: sanitize a persisted per-slice signature map. */
function sanitizeSliceSigs(
  raw: unknown,
  keys: readonly string[],
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const allowed = new Set(keys);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(key) || typeof value !== 'string' || value.length > 200_000) continue;
    out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Parse a persisted singleton meta (shared by coach_blocks + user_state). */
function parseSingletonSyncMeta(
  raw: string | null,
  keys: readonly string[],
): CoachBlocksSyncMeta | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CoachBlocksSyncMeta>;
    if (typeof parsed.sig !== 'string') return null;
    const sliceStamps = sanitizeSliceStamps(parsed.sliceStamps, keys);
    return {
      sig: parsed.sig,
      remoteStamp: typeof parsed.remoteStamp === 'string' ? parsed.remoteStamp : null,
      localEditedAt: typeof parsed.localEditedAt === 'string' ? parsed.localEditedAt : null,
      sliceSigs: sanitizeSliceSigs(parsed.sliceSigs, keys),
      sliceStamps: Object.keys(sliceStamps).length > 0 ? sliceStamps : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * The baseline-maintenance transition (§11, Phase 2.3), pure so the
 * store subscription stays a thin caller. Returns the meta to
 * persist, or null when nothing needs writing:
 *  - no baseline -> null (the engine seeds baselines at settle);
 *  - state diverges from the baseline sig -> stamp localEditedAt;
 *  - state MATCHES the baseline sig again (an edit was reverted)
 *    -> CLEAR localEditedAt. The field's contract is "null while
 *    it matches"; before 2.3 the subscription only ever set the
 *    stamp, so a reverted edit left a stale divergence time that
 *    the gate could read as a live edit.
 */
export function nextCoachBlocksSyncMeta(
  meta: CoachBlocksSyncMeta | null,
  currentSignature: string,
  nowIso: string,
): CoachBlocksSyncMeta | null {
  if (!meta) return null;
  if (currentSignature !== meta.sig) {
    return meta.localEditedAt === nowIso ? null : { ...meta, localEditedAt: nowIso };
  }
  if (meta.localEditedAt !== null) {
    return { ...meta, localEditedAt: null };
  }
  return null;
}

/**
 * P3-N1: the subscription transition for per-slice stamps, pure
 * so the store subscription stays a thin caller. Given the slice
 * records before/after one store transition:
 *  - a slice whose CONTENT changed gets stamped `nowIso`, unless
 *    it changed back to its baseline content (a revert is not an
 *    edit — the baseline stamp already describes it);
 *  - a whole-slate reset (>=4 slices landing on their fresh
 *    defaults in one transition: clearAllData / logout / start
 *    fresh) CLEARS stamps + baselines instead of stamping the
 *    empty slate as the newest edit — a reset device must behave
 *    like a fresh device on the next sign-in (adopt the cloud
 *    document), not push its emptiness over it. A single-slice
 *    clear is a real edit and stamps normally;
 *  - with no baseline yet, a stamp-only meta is created (sig ''
 *    never matches a real signature) so edits made before the
 *    first settle still carry ordering evidence.
 * Returns the meta to persist, or null when nothing changed.
 */
export function nextSingletonSyncMeta(args: {
  meta: CoachBlocksSyncMeta | null;
  prevSlices: Record<string, unknown>;
  nextSlices: Record<string, unknown>;
  keys: readonly string[];
  freshSlices: Record<string, unknown>;
  wholeSignature: string;
  nowIso: string;
  /** Profile left in the same transition (clear/logout) — a slate reset. */
  isResetTransition?: boolean;
}): CoachBlocksSyncMeta | null {
  const { meta, prevSlices, nextSlices, keys, freshSlices, wholeSignature, nowIso } = args;
  const changedKeys = keys.filter(
    (key) => sliceSignature(prevSlices[key] ?? null) !== sliceSignature(nextSlices[key] ?? null),
  );
  if (changedKeys.length === 0) {
    return meta ? nextCoachBlocksSyncMeta(meta, wholeSignature, nowIso) : null;
  }
  const resetKeys = changedKeys.filter(
    (key) => sliceSignature(nextSlices[key] ?? null) === sliceSignature(freshSlices[key] ?? null),
  );
  const isSlateReset =
    resetKeys.length === changedKeys.length &&
    (resetKeys.length >= 4 || args.isResetTransition === true);
  const base: CoachBlocksSyncMeta = meta ?? {
    sig: '',
    remoteStamp: null,
    localEditedAt: null,
  };
  const sliceStamps: Record<string, string | null> = { ...(base.sliceStamps ?? {}) };
  const sliceSigs: Record<string, string> = { ...(base.sliceSigs ?? {}) };
  if (isSlateReset) {
    for (const key of changedKeys) {
      delete sliceStamps[key];
      delete sliceSigs[key];
    }
    return {
      sig: '',
      remoteStamp: base.remoteStamp,
      localEditedAt: null,
      sliceSigs: Object.keys(sliceSigs).length > 0 ? sliceSigs : undefined,
      sliceStamps: Object.keys(sliceStamps).length > 0 ? sliceStamps : undefined,
    };
  }
  for (const key of changedKeys) {
    const nextSig = sliceSignature(nextSlices[key] ?? null);
    if (sliceSigs[key] !== undefined && sliceSigs[key] === nextSig) continue;
    sliceStamps[key] = nowIso;
  }
  return {
    ...base,
    localEditedAt: wholeSignature !== base.sig ? nowIso : null,
    sliceSigs: Object.keys(sliceSigs).length > 0 ? sliceSigs : undefined,
    sliceStamps,
  };
}

/**
 * FUNC-41: singleton sync baselines are PER-USER. The global key
 * meant an account switch decided adopt/keep against the PREVIOUS
 * account's baseline (sig + remote stamp + localEditedAt). With a
 * userId the key is namespaced; the legacy global key is never
 * adopted for a user (it cannot be attributed) — the gate falls
 * back to its no-baseline rules and re-seeds per-user. No-arg
 * calls keep the legacy key for existing tests/callers without a
 * session context.
 */
export function coachBlocksSyncMetaKey(userId?: string | null): string {
  // Batch 17: guest meta under :guest — legacy bare global key is
  // unattributable (FUNC-41) and must never be adopted by a user.
  return `${COACH_BLOCKS_SYNC_META_KEY}:${userId ?? 'guest'}`;
}

export function readCoachBlocksSyncMeta(userId?: string | null): CoachBlocksSyncMeta | null {
  try {
    if (typeof window === 'undefined') return null;
    const own = parseSingletonSyncMeta(
      localStorage.getItem(coachBlocksSyncMetaKey(userId)),
      COACH_BLOCKS_SLICE_KEYS,
    );
    if (own || !userId) return own;
    // Batch 17 P4-N1G: guest edits are slice-stamped under the
    // no-user key; a first sign-in with no per-user meta yet
    // arbitrates with those stamps instead of reading the guest
    // copy as unstamped/stale. Once a per-user meta settles, the
    // guest meta is never consulted again.
    return parseSingletonSyncMeta(
      localStorage.getItem(coachBlocksSyncMetaKey(null)),
      COACH_BLOCKS_SLICE_KEYS,
    );
  } catch {
    return null;
  }
}

export function writeCoachBlocksSyncMeta(
  meta: CoachBlocksSyncMeta,
  userId?: string | null,
): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(coachBlocksSyncMetaKey(userId), JSON.stringify(meta));
  } catch {
    // Best-effort — a missing baseline fails safe to keep-local.
  }
}

/**
 * FUNC-6/FUNC-8: the singleton-document decision, generalized from
 * coach-blocks so user_state shares the exact same ordering rules.
 * P3-N1: SUPERSEDED in the engine by per-slice merge
 * (mergeSliceDocuments below); retained as the pinned whole-doc
 * rule its unit tests describe, and its baseline inference is
 * folded into the merge for pre-P3-N1 metas.
 *
 * The pre-FUNC-6 gate treated "empty" as "absent" on both sides:
 * an empty local always adopted (a cleared block/proposal
 * RESURRECTED from the server) and an empty remote never adopted
 * (a clear made on another device never propagated). Empty is a
 * legitimate settled state once a baseline exists: with a baseline,
 * whichever side CHANGED since the settle wins — including changing
 * to empty — ordered by stamps when both changed. Without a
 * baseline the F-11 fresh-device rules stand (empty local adopts a
 * non-empty remote; an empty/absent remote never overwrites local).
 */
export function decideSingletonSync(args: {
  isCrossAccountSwitch: boolean;
  localEmpty: boolean;
  /** null = no remote row at all (distinct from an empty payload). */
  remoteEmpty: boolean | null;
  remoteUpdatedAt: string | null;
  localSignature: string;
  meta: CoachBlocksSyncMeta | null;
}): 'adopt' | 'keep-local' {
  const { isCrossAccountSwitch, localEmpty, remoteEmpty, remoteUpdatedAt, localSignature, meta } = args;
  if (remoteEmpty === null) return 'keep-local';
  if (isCrossAccountSwitch) return 'adopt';
  if (localEmpty && remoteEmpty) return 'keep-local';
  if (!meta) {
    // No baseline: fresh-device recovery only.
    return localEmpty && !remoteEmpty ? 'adopt' : 'keep-local';
  }
  const localChanged = localSignature !== meta.sig;
  const remoteChanged = remoteUpdatedAt !== meta.remoteStamp;
  if (!localChanged) return remoteChanged ? 'adopt' : 'keep-local';
  if (!remoteChanged) return 'keep-local';
  // P3-C3: far-future stamps are untrusted ordering evidence.
  const localMs = parseEditStamp(meta.localEditedAt);
  const remoteMs = parseEditStamp(remoteUpdatedAt);
  if (localMs !== null && remoteMs !== null) {
    return remoteMs >= localMs ? 'adopt' : 'keep-local';
  }
  return 'keep-local';
}

export function decideCoachBlocksSync(args: {
  isCrossAccountSwitch: boolean;
  local: CoachBlocksState | null | undefined;
  remote: CoachBlocksState | null;
  remoteUpdatedAt: string | null;
  localSignature: string;
  meta: CoachBlocksSyncMeta | null;
}): 'adopt' | 'keep-local' {
  return decideSingletonSync({
    isCrossAccountSwitch: args.isCrossAccountSwitch,
    localEmpty: isCoachBlocksStateEmpty(args.local),
    remoteEmpty: args.remote === null ? null : isCoachBlocksStateEmpty(args.remote),
    remoteUpdatedAt: args.remoteUpdatedAt,
    localSignature: args.localSignature,
    meta: args.meta,
  });
}

/**
 * P3-N1: per-slice singleton merge — the successor to the
 * whole-document adopt/keep gate above (decideSingletonSync,
 * retained for its pinned unit tests; the engine's pull/push
 * paths merge through here). The whole-doc gate meant water
 * logged on phone A and a check-in on phone B, both offline,
 * silently destroyed one side's ENTIRE document. Now each slice
 * is decided on its own evidence:
 *
 *  - Baseline sigs (meta.sliceSigs) give a 3-way merge per slice:
 *    only-local-changed keeps local, only-remote-changed adopts
 *    remote — no stamps needed, deletions propagate.
 *  - Both sides changed a RECORD slice (daily logs keyed by date,
 *    prTargets, adoptedPlans): union by key, so different days
 *    from both phones survive; the same key edited on both sides
 *    goes to the newer slice stamp (tie → remote, convergence).
 *    Trade-off: a key DELETED on one side while the other side
 *    edited a different key resurrects — bounded to that key,
 *    and only in the both-changed case.
 *  - Both sides changed any other slice: per-slice LWW by edit
 *    stamp (payload sliceStamps vs meta sliceStamps; an old
 *    payload without stamps falls back to the row's updated_at).
 *  - No baseline for a slice (fresh device, pre-P3-N1 baseline,
 *    old payload): stamp comparison when both sides carry
 *    credible stamps; a fresh-default local slice adopts remote
 *    (fresh-device restore); a fresh-default remote never
 *    overwrites a non-default local; a stamped remote beats an
 *    UNSTAMPED differing local (Batch 17 P4-N1G — guest edits
 *    are stamped at edit time, so unstamped means stale);
 *    otherwise keep local. Every real discard is reported in
 *    `discarded` for the conflict log/notice (P4-N1X).
 *  - Cross-account: remote wholesale over the reset slate.
 *  - Far-future stamps are untrusted (parseEditStamp, P3-C3).
 *
 * Pure: pull, push and the regression tests consume the same
 * decision. `remote` slices absent from the payload (sanitized
 * away / older client) keep the local slice untouched.
 */
export interface SliceMergeResult {
  slices: Record<string, unknown>;
  stamps: Record<string, string | null>;
  /**
   * Batch 17 P4-N1X: slices where a differing, non-fresh copy was
   * discarded by arbitration (per-slice LWW, no-baseline cloud
   * win, same-key record merge). Callers record these in the
   * conflict log and surface a minimal notice — LWW losses must
   * not be silent. Fresh-default adoptions are not discards.
   */
  discarded?: Array<{
    key: string;
    loser: 'local' | 'remote';
    loserStamp: string | null;
    winnerStamp: string | null;
  }>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Newer credible stamp of the two (ISO), or null when neither is credible. */
function newerStamp(
  a: string | null | undefined,
  b: string | null | undefined,
  nowMs: number,
): string | null {
  const aMs = parseEditStamp(a, nowMs);
  const bMs = parseEditStamp(b, nowMs);
  if (aMs === null && bMs === null) return null;
  if (bMs === null) return a ?? null;
  if (aMs === null) return b ?? null;
  return bMs >= aMs ? (b ?? null) : (a ?? null);
}

export function mergeSliceDocuments(args: {
  keys: readonly string[];
  local: Record<string, unknown>;
  /** Remote slices; a key ABSENT here keeps the local slice. */
  remote: Record<string, unknown>;
  remoteStamps: Record<string, string>;
  /** Row updated_at — stamp fallback for pre-P3-N1 payloads. */
  remoteUpdatedAt: string | null;
  meta: CoachBlocksSyncMeta | null;
  freshSlices: Record<string, unknown>;
  /** Record slices merged by key when both sides changed. */
  recordMergeKeys: ReadonlySet<string>;
  /** Array slices union-merged by identity when both sides changed. */
  arrayUnionKeys?: ReadonlySet<string>;
  /** Cap for union-merged arrays (newest createdOn first). */
  arrayUnionCaps?: Record<string, number>;
  isCrossAccountSwitch: boolean;
  nowMs?: number;
  /**
   * Whole-document signatures, for pre-P3-N1 baselines that carry
   * only the whole-doc sig: meta.sig matching the local document
   * proves local unchanged since settle; matching the remote
   * document (or an unchanged remote row stamp) proves remote
   * unchanged. That inference keeps the old gate's stale-device
   * and clear-propagation cases exact during the transition.
   */
  wholeLocalSignature?: string;
  wholeRemoteSignature?: string;
}): SliceMergeResult {
  const nowMs = args.nowMs ?? Date.now();
  const slices: Record<string, unknown> = {};
  const stamps: Record<string, string | null> = {};
  const discarded: NonNullable<SliceMergeResult['discarded']> = [];
  for (const key of args.keys) {
    const localValue = args.local[key] ?? null;
    const localStamp =
      args.meta?.sliceStamps?.[key] ?? args.meta?.localEditedAt ?? null;
    if (!(key in args.remote)) {
      slices[key] = localValue;
      stamps[key] = args.meta?.sliceStamps?.[key] ?? null;
      continue;
    }
    const remoteValue = args.remote[key] ?? null;
    const remoteStamp = args.remoteStamps[key] ?? args.remoteUpdatedAt;
    const localSig = sliceSignature(localValue);
    const remoteSig = sliceSignature(remoteValue);
    if (args.isCrossAccountSwitch) {
      slices[key] = remoteValue;
      stamps[key] = args.remoteStamps[key] ?? null;
      continue;
    }
    if (localSig === remoteSig) {
      slices[key] = localValue;
      stamps[key] = newerStamp(localStamp, remoteStamp, nowMs);
      continue;
    }
    // P4-N1X: record a discard only when BOTH copies carry real
    // (non-fresh) differing content — adopting over a fresh
    // default loses nothing and must not raise a notice.
    const freshSigForKey = sliceSignature(args.freshSlices[key] ?? null);
    const bothNonFresh = localSig !== freshSigForKey && remoteSig !== freshSigForKey;
    const noteDiscard = (loser: 'local' | 'remote') => {
      if (!bothNonFresh) return;
      discarded.push({
        key,
        loser,
        loserStamp: loser === 'local' ? localStamp : remoteStamp,
        winnerStamp: loser === 'local' ? remoteStamp : localStamp,
      });
    };
    const baselineSig = args.meta?.sliceSigs?.[key];
    let localChanged = baselineSig !== undefined ? localSig !== baselineSig : undefined;
    let remoteChanged = baselineSig !== undefined ? remoteSig !== baselineSig : undefined;
    if (baselineSig === undefined && args.meta?.sig) {
      if (args.wholeLocalSignature && args.meta.sig === args.wholeLocalSignature) {
        localChanged = false;
        remoteChanged = true;
      } else if (
        (args.wholeRemoteSignature && args.meta.sig === args.wholeRemoteSignature) ||
        (args.meta.remoteStamp !== null &&
          args.remoteUpdatedAt !== null &&
          args.meta.remoteStamp === args.remoteUpdatedAt)
      ) {
        remoteChanged = false;
        localChanged = true;
      }
    }
    if (localChanged === false && remoteChanged === true) {
      slices[key] = remoteValue;
      stamps[key] = args.remoteStamps[key] ?? remoteStamp;
      continue;
    }
    if (remoteChanged === false && localChanged === true) {
      slices[key] = localValue;
      stamps[key] = localStamp;
      continue;
    }
    // Both sides changed, or no baseline evidence for this slice.
    // Arbitration evidence tiers: with a both-changed baseline,
    // fallback stamps (localEditedAt / row updated_at) may
    // arbitrate — both sides provably edited THIS slice. Without
    // a baseline, only true per-slice stamps arbitrate: a row
    // updated_at proves some OTHER slice was pushed then, and
    // letting it beat a local slice the remote never touched
    // would reintroduce whole-document loss one slice at a time.
    const bothChangedKnown = localChanged === true && remoteChanged === true;
    const localMs = bothChangedKnown
      ? parseEditStamp(localStamp, nowMs)
      : parseEditStamp(args.meta?.sliceStamps?.[key], nowMs);
    const remoteMs = bothChangedKnown
      ? parseEditStamp(remoteStamp, nowMs)
      : parseEditStamp(args.remoteStamps[key], nowMs);
    if (
      args.recordMergeKeys.has(key) &&
      isPlainRecord(localValue) &&
      isPlainRecord(remoteValue) &&
      // An empty record with no both-changed baseline evidence is
      // a fresh device (or a deliberate clear) — union would
      // resurrect entries it never held / deliberately removed.
      // The fresh-default rules below decide those cases.
      ((localChanged === true && remoteChanged === true) ||
        (Object.keys(localValue).length > 0 && Object.keys(remoteValue).length > 0))
    ) {
      const merged: Record<string, unknown> = { ...remoteValue };
      for (const [entryKey, entryValue] of Object.entries(localValue)) {
        if (!(entryKey in merged)) {
          merged[entryKey] = entryValue;
        } else if (sliceSignature(entryValue) !== sliceSignature(merged[entryKey])) {
          // Same key edited on both sides: newer slice stamp wins
          // the key; tie → remote (convergence); an unstamped side
          // loses the key to a stamped one; neither stamped keeps
          // local (the safe side).
          const remoteWinsKey =
            remoteMs !== null && (localMs === null || remoteMs >= localMs);
          if (!remoteWinsKey) merged[entryKey] = entryValue;
          noteDiscard(remoteWinsKey ? 'local' : 'remote');
        }
      }
      slices[key] = merged;
      const mergedSig = sliceSignature(merged);
      stamps[key] =
        mergedSig === localSig
          ? localStamp
          : mergedSig === remoteSig
            ? (args.remoteStamps[key] ?? remoteStamp)
            : newerStamp(localStamp, remoteStamp, nowMs);
      continue;
    }
    if (
      args.arrayUnionKeys?.has(key) &&
      Array.isArray(localValue) &&
      Array.isArray(remoteValue) &&
      ((localChanged === true && remoteChanged === true) ||
        (localValue.length > 0 && remoteValue.length > 0))
    ) {
      const seen = new Set<string>();
      const merged: unknown[] = [];
      for (const item of [...localValue, ...remoteValue]) {
        const id =
          isPlainRecord(item) && typeof item.id === 'string'
            ? `id:${item.id}`
            : isPlainRecord(item) && typeof item.proposalId === 'string'
              ? // pastBlocks carry no id; proposal + creation day is
                // their identity (local copy wins a duplicate).
                `proposal:${item.proposalId}:${String(item.createdOn ?? '')}`
              : sliceSignature(item);
        if (seen.has(id)) continue;
        seen.add(id);
        merged.push(item);
      }
      const cap = args.arrayUnionCaps?.[key];
      if (cap !== undefined && merged.length > cap) {
        merged.sort((a, b) => {
          const aOn = isPlainRecord(a) && typeof a.createdOn === 'string' ? a.createdOn : '';
          const bOn = isPlainRecord(b) && typeof b.createdOn === 'string' ? b.createdOn : '';
          return bOn.localeCompare(aOn);
        });
        merged.length = cap;
      }
      slices[key] = merged;
      const mergedSig = sliceSignature(merged);
      stamps[key] =
        mergedSig === localSig
          ? localStamp
          : mergedSig === remoteSig
            ? (args.remoteStamps[key] ?? remoteStamp)
            : newerStamp(localStamp, remoteStamp, nowMs);
      continue;
    }
    // Per-slice LWW.
    if (localMs !== null && remoteMs !== null) {
      if (remoteMs >= localMs) {
        slices[key] = remoteValue;
        stamps[key] = args.remoteStamps[key] ?? remoteStamp;
        noteDiscard('local');
      } else {
        slices[key] = localValue;
        stamps[key] = localStamp;
        noteDiscard('remote');
      }
      continue;
    }
    if (localChanged === true && remoteChanged === true) {
      // Both provably changed but ordering is unprovable (an
      // unstamped edit on one side): keep local, bounded to this
      // slice — the pre-P3-N1 safe side.
      slices[key] = localValue;
      stamps[key] = localStamp;
      noteDiscard('remote');
      continue;
    }
    // No baseline: fresh-default evidence decides before stamps.
    const freshSig = sliceSignature(args.freshSlices[key] ?? null);
    if (localSig === freshSig && remoteSig !== freshSig) {
      // Fresh local slice adopts remote — unless a credible local
      // stamp proves the emptiness is a deliberate clear newer
      // than the remote edit.
      if (localMs !== null && (remoteMs === null || localMs > remoteMs)) {
        slices[key] = localValue;
        stamps[key] = localStamp;
      } else {
        slices[key] = remoteValue;
        stamps[key] = args.remoteStamps[key] ?? remoteStamp;
      }
      continue;
    }
    if (remoteSig === freshSig && localSig !== freshSig) {
      if (remoteMs !== null && (localMs === null || remoteMs > localMs)) {
        slices[key] = remoteValue;
        stamps[key] = args.remoteStamps[key] ?? remoteStamp;
      } else {
        slices[key] = localValue;
        stamps[key] = localStamp;
      }
      continue;
    }
    if (remoteMs !== null && localMs === null && baselineSig === undefined && !args.meta?.sliceStamps?.[key]) {
      // Batch 17 P4-N1G: remote carries stamp evidence, local
      // carries none and no baseline proves a local edit. The
      // old keep-local rule let an unstamped guest/stale copy
      // silently overwrite a differing non-empty cloud slice on
      // push (stamped "now"). Cloud wins this case now: guest
      // edits are slice-stamped at edit time (subscription,
      // incl. signed-out), so a genuine newer guest edit carries
      // a stamp and arbitrates by LWW above; what remains
      // unstamped is a stale or pre-stamp copy, and the merge-
      // choice gate (habit slices counted) has already offered
      // the user merge-vs-archive before this runs. The discard
      // is recorded for the conflict notice (P4-N1X).
      slices[key] = remoteValue;
      stamps[key] = args.remoteStamps[key] ?? remoteStamp;
      noteDiscard('local');
      continue;
    }
    slices[key] = localValue;
    stamps[key] = localStamp;
    // Final fallback keep-local with both copies real: the remote
    // copy is being discarded — record it (P4-N1X). Reached only
    // when neither side carries usable stamp evidence.
    if (baselineSig === undefined) noteDiscard('remote');
  }
  return { slices, stamps, discarded };
}

/**
 * P3-N1: the meta to persist after a pull-side merge. Baseline
 * sigs advance ONLY for slices the merged result agrees with the
 * remote on — a merged slice that still differs from remote is
 * an unpushed local divergence, and advancing its baseline would
 * make the next pull read it as "local unchanged" and adopt the
 * stale remote over it if the push failed. The push settle
 * advances everything once the merged document lands.
 */
export function settledMetaAfterMerge(args: {
  meta: CoachBlocksSyncMeta | null;
  keys: readonly string[];
  merged: SliceMergeResult;
  remote: Record<string, unknown>;
  remoteUpdatedAt: string | null;
  wholeSignature: string;
  remoteWholeSignature: string | null;
  nowIso: string;
}): CoachBlocksSyncMeta {
  const sliceSigs: Record<string, string> = { ...(args.meta?.sliceSigs ?? {}) };
  for (const key of args.keys) {
    if (
      key in args.remote &&
      sliceSignature(args.merged.slices[key] ?? null) ===
        sliceSignature(args.remote[key] ?? null)
    ) {
      sliceSigs[key] = sliceSignature(args.merged.slices[key] ?? null);
    }
  }
  const agreed =
    args.remoteWholeSignature !== null &&
    args.wholeSignature === args.remoteWholeSignature;
  return {
    sig: agreed ? args.wholeSignature : (args.meta?.sig ?? ''),
    remoteStamp: args.remoteUpdatedAt,
    localEditedAt: agreed ? null : (args.meta?.localEditedAt ?? args.nowIso),
    sliceSigs: Object.keys(sliceSigs).length > 0 ? sliceSigs : undefined,
    sliceStamps: args.merged.stamps,
  };
}

/** P3-N1: the meta after the merged document is confirmed on the server. */
export function settledMetaAfterPush(args: {
  keys: readonly string[];
  merged: SliceMergeResult;
  wholeSignature: string;
  remoteStamp: string | null;
}): CoachBlocksSyncMeta {
  return {
    sig: args.wholeSignature,
    remoteStamp: args.remoteStamp,
    localEditedAt: null,
    sliceSigs: sliceSignatures(args.merged.slices, args.keys),
    sliceStamps: args.merged.stamps,
  };
}

/**
 * FUNC-4 (pre-Play audit): column-less row fields must survive sync.
 *
 * Push/pull mappings carried only table columns. Workouts dropped
 * planId/kind/run attribution/distance/plannedTotalSets/
 * durationSeconds and the pain/hold safety flags; PRs dropped
 * isBaseline/prType; body metrics dropped source. After a successful
 * push the stamps matched, so the NEXT pull replaced the local row
 * with the stripped remote copy (tie → remote wins) — the safety
 * flags vanished silently on the same device.
 *
 * Two layers, mirroring the planned_workouts.extras pattern:
 *  1. `extras` jsonb columns (migration 2026121501, NOT applied by
 *     code): push carries the fields, pull restores them. The push
 *     bare-variant retry strips `extras` pre-migration, so this is
 *     safe to ship before the owner runs the migration.
 *  2. Same-device preservation (works pre-migration): when a remote
 *     row is about to replace a local row and the remote row carries
 *     NO extras evidence, the local row's column-less fields are
 *     carried into the replacement. When extras IS present it is
 *     authoritative — a field absent from extras was cleared on the
 *     other device and must not be resurrected from local.
 */
export const WORKOUT_LOCAL_ONLY_FIELDS = [
  'planId',
  'kind',
  'runSessionId',
  'runEnrollmentId',
  'runIntervalsCompleted',
  'runIntervalsTotal',
  'distanceKm',
  'plannedTotalSets',
  'durationSeconds',
  'reportsPain',
  'requestHold',
  'athleteFlags',
] as const;

export const PR_LOCAL_ONLY_FIELDS = ['isBaseline', 'prType', 'workoutId'] as const;
export const BODY_METRIC_LOCAL_ONLY_FIELDS = ['source'] as const;

function pickDefined(
  source: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (source[f] !== undefined) out[f] = source[f];
  }
  return out;
}

/** extras payload for a workout row, or null when it carries none. */
export function workoutExtras(w: Record<string, unknown>): Record<string, unknown> | null {
  const extras = pickDefined(w, WORKOUT_LOCAL_ONLY_FIELDS);
  return Object.keys(extras).length > 0 ? extras : null;
}

export function prExtras(p: Record<string, unknown>): Record<string, unknown> | null {
  const extras = pickDefined(p, PR_LOCAL_ONLY_FIELDS);
  return Object.keys(extras).length > 0 ? extras : null;
}

export function bodyMetricExtras(b: Record<string, unknown>): Record<string, unknown> | null {
  const extras = pickDefined(b, BODY_METRIC_LOCAL_ONLY_FIELDS);
  return Object.keys(extras).length > 0 ? extras : null;
}

/**
 * Read column-less fields back out of a remote row's `extras`.
 * Returns null when the row carries no extras evidence at all
 * (column absent pre-migration, or SQL NULL from a client that did
 * not write extras) — the caller then preserves local fields.
 * An extras OBJECT (even empty) is authoritative.
 */
export function extrasFields(
  extras: unknown,
  fields: readonly string[],
): Record<string, unknown> | null {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return null;
  return pickDefined(extras as Record<string, unknown>, fields);
}

/**
 * FUNC-4 layer 2: enrich mapped remote rows with the local row's
 * column-less fields wherever the remote row has no extras evidence
 * (marked by the mapper leaving `__extrasPresent` unset). Rows the
 * mapper built from an extras object keep exactly what extras said.
 * Pure; returns new row objects only where enrichment happened.
 */
export function preserveLocalOnlyFields<T extends { id: string }>(
  remoteRows: T[],
  localRows: readonly Record<string, unknown>[],
  fields: readonly string[],
): T[] {
  const localById = new Map(localRows.map((r) => [r.id as string, r]));
  return remoteRows.map((row) => {
    const r = row as Record<string, unknown>;
    if (r.__extrasPresent) {
      const { __extrasPresent: _marker, ...rest } = r;
      return rest as T;
    }
    const local = localById.get(row.id);
    if (!local) return row;
    const carried = pickDefined(local, fields);
    return Object.keys(carried).length > 0 ? ({ ...row, ...carried } as T) : row;
  });
}

/**
 * FUNC-8 (pre-Play audit): signed-in restore was materially
 * incomplete. macroGoals, weeklySchedule, water/creatine/gym logs,
 * XP, streak, challenges, check-ins, custom/favorite foods, PR
 * targets, training profile, weekly reviews, goals and the coach
 * state never left the device — a new phone reported "Synced" with
 * an all-rest schedule, re-estimated goals and no habits.
 *
 * Fix: a `user_state` singleton document (the coach_blocks pattern:
 * id = user id, whole payload in jsonb, stamp-gated adoption via
 * decideSingletonSync with its own persisted baseline), created by
 * migration 2026121501. Pre-migration the table read/write fails
 * with missing-table and every path degrades to today's behaviour
 * silently — no error state, no data loss. DOB + userMode ride on
 * profiles columns from the same migration (bare-retry stripped
 * pre-migration); DOB blank was re-triggering the macro clamp.
 *
 * Payload slices are shape-sanitized on adopt (persist-sanitize),
 * so a corrupt or older payload can never crash-loop the store.
 */
export const USER_STATE_SLICE_KEYS = [
  'macroGoals',
  'weeklySchedule',
  'waterLogs',
  'creatineLogs',
  'gymLogs',
  'xp',
  'streak',
  'challenges',
  'friendChallenges',
  'runProgram',
  'dailyCheckins',
  'customFoods',
  'favoriteFoods',
  'prTargets',
  'trainingProfile',
  'weeklyReviews',
  'goals',
  'coach',
] as const;

export type UserStateSliceKey = (typeof USER_STATE_SLICE_KEYS)[number];

/**
 * P3-N1: record slices merged by key when both devices changed
 * them — the daily logs (keyed by local date) plus prTargets
 * (keyed by exercise). Different days/targets from both phones
 * survive; every other slice is per-slice LWW by edit stamp.
 */
export const USER_STATE_RECORD_MERGE_KEYS: ReadonlySet<string> = new Set([
  'waterLogs',
  'creatineLogs',
  'gymLogs',
  'dailyCheckins',
  'prTargets',
]);

export const USER_STATE_SYNC_META_KEY = 'ascend_user_state_sync_meta';

export function userStatePayloadFromState(
  state: Record<string, unknown>,
  sliceStamps?: Record<string, string | null> | null,
): {
  v: 1;
  slices: Record<string, unknown>;
  tombstoneStamps: Record<string, string>;
  sliceStamps: Record<string, string>;
} {
  const slices: Record<string, unknown> = {};
  for (const key of USER_STATE_SLICE_KEYS) {
    slices[key] = state[key] ?? null;
  }
  // REL-15: tombstone stamps ride beside the slices, deliberately
  // NOT in USER_STATE_SLICE_KEYS. They are merge-only metadata
  // (max stamp per key — mergeTombstoneStamps), so they must stay
  // out of the signature/empty/adopt gate that governs the slices:
  // a stamp-only change never makes an empty document non-empty,
  // and adoption never wholesale-replaces a newer local stamp with
  // an older remote one. Older clients ignore the extra field;
  // their pushes drop it and the next new-client push re-merges
  // from local state, so nothing is lost permanently.
  return {
    v: 1,
    slices,
    tombstoneStamps: sanitizeTombstoneStamps(state.tombstoneStamps),
    // P3-N1: per-slice edit stamps, merge-only metadata beside
    // the slices exactly like tombstoneStamps — out of the
    // signature/empty gate, ignored by older clients, dropped by
    // their pushes and re-derived by the next new-client push.
    sliceStamps: sanitizeSliceStamps(sliceStamps, USER_STATE_SLICE_KEYS),
  };
}

/** Extract the (sanitized) per-slice stamps from a user_state payload. */
export function userStateSliceStampsFromPayload(
  payload: unknown,
): Record<string, string> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return sanitizeSliceStamps(
    (payload as { sliceStamps?: unknown }).sliceStamps,
    USER_STATE_SLICE_KEYS,
  );
}

/** Cap on synced stamps — far above any real deletion count; a
 *  corrupt/hostile payload cannot bloat the document unboundedly. */
export const MAX_SYNCED_TOMBSTONE_STAMPS = 5000;

/**
 * REL-15: keep only well-formed `${collection}:${id}` -> ISO-date
 * entries. Anything else is dropped, never trusted.
 */
export function sanitizeTombstoneStamps(
  raw: unknown,
): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_SYNCED_TOMBSTONE_STAMPS) break;
    if (!key.includes(':') || key.length > 200) continue;
    if (typeof value !== 'string') continue;
    // P3-C3: a far-future delete stamp is untrusted — dropping it
    // here stops it merging into other devices and becoming
    // credible a year later; the server tombstone layer carries
    // a DB-stamped deleted_at for the same deletion.
    const t = parseEditStamp(value);
    if (t === null) continue;
    out[key] = new Date(t).toISOString();
  }
  return out;
}

/**
 * REL-15: union merge, newest stamp per key wins.
 *
 * Why this is safe:
 * - Never lose a newer delete: for any key present on either side,
 *   the merged stamp is the MAX, so a deletion made on device A
 *   keeps its ordering strength on device B even if B's document
 *   is otherwise newer and wins the slice gate.
 * - Never resurrect a delete: a stamp alone deletes nothing —
 *   consumers look stamps up only for ids currently in a tombstone
 *   array (store.ts stampTombstoneDeletes contract). A stamp that
 *   returns after an undo/re-add (which clears it locally) is
 *   inert unless the id is deleted again, and that delete
 *   re-stamps with a newer time.
 * - Monotonic: merging is idempotent and commutative, so devices
 *   converge regardless of sync order.
 */
export function mergeTombstoneStamps(
  a: unknown,
  b: unknown,
): Record<string, string> {
  const out = sanitizeTombstoneStamps(a);
  for (const [key, value] of Object.entries(sanitizeTombstoneStamps(b))) {
    const existing = out[key];
    if (!existing || Date.parse(value) > Date.parse(existing)) {
      out[key] = value;
    }
  }
  return out;
}

/** Extract the (sanitized) stamps from a remote user_state payload. */
export function tombstoneStampsFromPayload(
  payload: unknown,
): Record<string, string> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  return sanitizeTombstoneStamps(
    (payload as { tombstoneStamps?: unknown }).tombstoneStamps,
  );
}

export function userStateSignature(state: Record<string, unknown>): string {
  // P2-F3: the signature covers {v, slices} ONLY. The payload's
  // tombstoneStamps are merge-only metadata (see
  // userStatePayloadFromState) and must stay out of the
  // signature/empty/adopt gate: when they rode inside, a
  // delete-only divergence read as a local slice edit whose
  // localEditedAt was never stamped (the subscription tracks
  // slice keys only), so a both-changed decision fell to
  // keep-local and pushed stale slices over the other device's
  // edit; stamp-only state also read as non-empty, defeating the
  // fresh-device empty protections. Stamps still sync: the push
  // payload comparison/write includes the merged stamps, so a
  // stamp-only change still propagates on the next push.
  // NOTE: signature VALUES changed; a persisted pre-fix baseline
  // reads as "local changed" once and re-seeds on the next settle
  // (same one-time posture as the canonicalization change).
  const { v, slices } = userStatePayloadFromState(state);
  return canonicalStringify({ v, slices });
}

/**
 * "Empty" for the singleton gate = the payload a fresh install /
 * cross-account reset would produce. Compared by signature against
 * buildFreshHistoryState so the definition can never drift from
 * the reset slate. (favoriteFoods defaults are non-empty — they
 * are part of the fresh signature, correctly.)
 */
let freshUserStateSignature: string | null = null;
export function isUserStateEmpty(state: Record<string, unknown>): boolean {
  if (!freshUserStateSignature) {
    freshUserStateSignature = userStateSignature(
      buildFreshHistoryState() as Record<string, unknown>,
    );
  }
  return userStateSignature(state) === freshUserStateSignature;
}

export function isUserStatePayloadEmpty(payload: unknown): boolean {
  const slices = userStateSlicesFromPayload(payload);
  if (!slices) return true;
  // Overlay on the fresh slate: a slice absent from the payload
  // (sanitized away / older client) reads as its fresh default,
  // not as a difference.
  return isUserStateEmpty({
    ...(buildFreshHistoryState() as Record<string, unknown>),
    ...slices,
  });
}

/**
 * Extract + sanitize the slices from a remote payload. Returns
 * null when the payload is not a recognizable user_state document.
 * Sanitized-away slices are simply absent from the result (the
 * caller keeps local/reset values for them).
 */
export function userStateSlicesFromPayload(
  payload: unknown,
): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const p = payload as { slices?: unknown };
  if (!p.slices || typeof p.slices !== 'object' || Array.isArray(p.slices)) return null;
  const picked: Record<string, unknown> = {};
  for (const key of USER_STATE_SLICE_KEYS) {
    if (key in (p.slices as Record<string, unknown>)) {
      picked[key] = (p.slices as Record<string, unknown>)[key];
    }
  }
  return sanitizeStateSlices(picked).state;
}

/**
 * P3-N1: merge a remote user_state payload into local slices,
 * per slice (mergeSliceDocuments). Returns null when the payload
 * is not a recognizable document — the caller keeps local state
 * and the push overwrites the unreadable remote copy.
 */
export function mergeUserStateSlices(args: {
  local: Record<string, unknown>;
  remotePayload: unknown;
  remoteUpdatedAt: string | null;
  meta: CoachBlocksSyncMeta | null;
  isCrossAccountSwitch: boolean;
  nowMs?: number;
}): (SliceMergeResult & { remoteSlices: Record<string, unknown> }) | null {
  const remoteSlices = userStateSlicesFromPayload(args.remotePayload);
  if (!remoteSlices) return null;
  const merged = mergeSliceDocuments({
    keys: USER_STATE_SLICE_KEYS,
    local: args.local,
    remote: remoteSlices,
    remoteStamps: userStateSliceStampsFromPayload(args.remotePayload),
    remoteUpdatedAt: args.remoteUpdatedAt,
    meta: args.isCrossAccountSwitch ? null : args.meta,
    freshSlices: buildFreshHistoryState() as Record<string, unknown>,
    recordMergeKeys: USER_STATE_RECORD_MERGE_KEYS,
    isCrossAccountSwitch: args.isCrossAccountSwitch,
    nowMs: args.nowMs,
    wholeLocalSignature: userStateSignature(args.local),
    wholeRemoteSignature: userStateSignature({ ...args.local, ...remoteSlices }),
  });
  return { ...merged, remoteSlices };
}

/**
 * P3-N1: the same per-slice merge for coach_blocks — a pending
 * proposal approved on one phone no longer destroys a plateau
 * proposal recorded on the other. adoptedPlans merges by plan
 * key; the proposal/block history arrays union by identity.
 */
export function mergeCoachBlocksState(args: {
  local: CoachBlocksState;
  remote: CoachBlocksState;
  remotePayload: unknown;
  remoteUpdatedAt: string | null;
  meta: CoachBlocksSyncMeta | null;
  isCrossAccountSwitch: boolean;
  nowMs?: number;
}): SliceMergeResult & { state: CoachBlocksState; remoteSlices: Record<string, unknown> } {
  const local = args.local as unknown as Record<string, unknown>;
  const remote = args.remote as unknown as Record<string, unknown>;
  const merged = mergeSliceDocuments({
    keys: COACH_BLOCKS_SLICE_KEYS,
    local,
    remote,
    remoteStamps: coachBlocksSliceStampsFromPayload(args.remotePayload),
    remoteUpdatedAt: args.remoteUpdatedAt,
    meta: args.isCrossAccountSwitch ? null : args.meta,
    freshSlices: getInitialCoachBlocksState() as unknown as Record<string, unknown>,
    recordMergeKeys: new Set(['adoptedPlans']),
    arrayUnionKeys: new Set(['pastBlocks', 'plateauProposals', 'dismissedProposals']),
    // MAX_PAST_BLOCKS in block-engine — the union must not
    // resurrect blocks the cap already folded away.
    arrayUnionCaps: { pastBlocks: 8 },
    isCrossAccountSwitch: args.isCrossAccountSwitch,
    nowMs: args.nowMs,
    wholeLocalSignature: coachBlocksSignature(args.local),
    wholeRemoteSignature: coachBlocksSignature(args.remote),
  });
  return {
    ...merged,
    state: merged.slices as unknown as CoachBlocksState,
    remoteSlices: remote,
  };
}

export function userStateSyncMetaKey(userId?: string | null): string {
  return `${USER_STATE_SYNC_META_KEY}:${userId ?? 'guest'}`;
}

export function readUserStateSyncMeta(userId?: string | null): CoachBlocksSyncMeta | null {
  try {
    if (typeof window === 'undefined') return null;
    const own = parseSingletonSyncMeta(
      localStorage.getItem(userStateSyncMetaKey(userId)),
      USER_STATE_SLICE_KEYS,
    );
    if (own || !userId) return own;
    // Batch 17 P4-N1G: guest-stamp fallback (see coach twin).
    return parseSingletonSyncMeta(
      localStorage.getItem(userStateSyncMetaKey(null)),
      USER_STATE_SLICE_KEYS,
    );
  } catch {
    return null;
  }
}

export function writeUserStateSyncMeta(
  meta: CoachBlocksSyncMeta,
  userId?: string | null,
): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(userStateSyncMetaKey(userId), JSON.stringify(meta));
  } catch {
    // Best-effort — a missing baseline fails safe to keep-local.
  }
}

/**
 * S4 (sync convergence): OAuth / email-OTP sign-ins route through
 * the SAME merge choice as the Phase 1 email/password login
 * (Task 1.4). Those flows complete inside onAuthStateChange /
 * verifyEmailOtp, which used to call triggerSyncNow unconditionally
 * — silently merging this device's guest data into the account.
 *
 * Mechanism (P3-N5): the gate is a property of the STATE, not of
 * how recently sign-in started. It pauses whenever a non-anonymous
 * session meets unlinked guest data on this device AND cloud data
 * on the account AND this exact (user, device-data) pair has not
 * already resolved a choice — whether the session just completed,
 * was restored on launch, or finished a slow OAuth/OTP flow after
 * the old 1-hour intent window (which used to silent-merge those).
 * The sign-in intent flag still exists, but only as the P3-H1
 * callback binding (auth-callback.ts refuses callbacks without a
 * fresh intent); it no longer gates the merge choice, so removing
 * the window here does not weaken H1. A profile already linked to
 * the account (the ordinary returning-user sync) never gates, and
 * a different account's profile follows cross-account replace.
 * While paused, NO sync runs (pushLocalData refuses, and the
 * push-only path evaluates the same gate, so neither can slip a
 * silent merge past the pause); the app shows the merge choice
 * (MergeChoiceModal — same strings and semantics as AuthModal's
 * Task 1.4 view). resolveMergeChoice runs the chosen path and
 * records the resolution. One-sided cases proceed exactly as
 * before. The cloud probe runs only in the candidate state
 * (unlinked profile + local data + unresolved), which a
 * successful sync exits by linking the profile.
 */
export const SIGN_IN_INTENT_KEY = 'ascend_signin_intent';
export const MERGE_CHOICE_RESOLVED_KEY = 'ascend_merge_choice_resolved';
export const SIGN_IN_INTENT_MAX_AGE_MS = 60 * 60 * 1000;

export function writeSignInIntent(): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(SIGN_IN_INTENT_KEY, JSON.stringify({ at: Date.now() }));
  } catch {
    // Best-effort — no flag means the P3-H1 callback binding will
    // refuse the callback (retry sign-in), never silently accept.
  }
}

export function readSignInIntentAt(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(SIGN_IN_INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: unknown };
    return typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : null;
  } catch {
    return null;
  }
}

export function clearSignInIntent(): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(SIGN_IN_INTENT_KEY);
  } catch {
    // Best-effort.
  }
}

/**
 * Which device data a merge-choice resolution applies to: a CONTENT
 * signature of the five synced collections (Phase 1.3, §4). The
 * original version joined sorted row ids only, so editing a workout
 * after resolving the choice left the resolution in force for data
 * the user never saw when they chose. Rows are sorted by id before
 * hashing so the signature is order-stable; any value edit changes
 * it (collectionSignature: length + FNV-1a of the serialized rows +
 * id-set hash). A resolution recorded under the old ids-only format
 * simply never matches — the choice is offered once more after the
 * upgrade, the fail-safe direction.
 */
export function mergeChoiceDataSignature(
  input: {
    workouts?: { id: string }[];
    meals?: { id: string }[];
    plannedWorkouts?: { id: string }[];
    prs?: { id: string }[];
    bodyMetrics?: { id: string }[];
  } & Partial<Record<(typeof HABIT_MERGE_SLICE_KEYS)[number], unknown>>,
): string {
  const sig = (rows?: { id: string }[]) =>
    collectionSignature(
      [...(rows || [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    );
  return [
    sig(input.workouts),
    sig(input.meals),
    sig(input.plannedWorkouts),
    sig(input.prs),
    sig(input.bodyMetrics),
    // Batch 17 P4-N1G: habit slices are part of the resolved
    // data — editing water/check-ins/custom foods after choosing
    // re-offers the choice. Format change invalidates old
    // resolutions once (fail-safe re-ask, as before).
    ...HABIT_MERGE_SLICE_KEYS.map((key) => sliceSignature(input[key] ?? null)),
  ].join('|');
}

export function readMergeChoiceResolved(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem(MERGE_CHOICE_RESOLVED_KEY);
  } catch {
    return null;
  }
}

export function writeMergeChoiceResolved(userId: string, dataSignature: string): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(MERGE_CHOICE_RESOLVED_KEY, `${userId}:${dataSignature}`);
  } catch {
    // Best-effort — worst case the choice is offered once more.
  }
}

/**
 * The PENDING merge choice, persisted (Phase 1.3, §4). The original
 * pending state lived only in an engine field, so a page reload while
 * the merge modal was up let the next sync silently merge the guest
 * data — the exact outcome the gate exists to prevent. The record is
 * keyed by (userId, dataSignature): it restores only for the same
 * user over the same data; a record whose data moved underneath it
 * is stale and discarded (the gate then re-evaluates fresh).
 */
export const MERGE_CHOICE_PENDING_KEY = 'ascend_merge_choice_pending';

export interface PendingMergeChoice {
  userId: string;
  dataSignature: string;
}

export function writePendingMergeChoice(userId: string, dataSignature: string): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.setItem(
      MERGE_CHOICE_PENDING_KEY,
      JSON.stringify({ userId, dataSignature, at: Date.now() }),
    );
  } catch {
    // Best-effort — worst case a reload re-evaluates the gate fresh.
  }
}

export function readPendingMergeChoice(): PendingMergeChoice | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = localStorage.getItem(MERGE_CHOICE_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; dataSignature?: unknown };
    if (typeof parsed.userId !== 'string' || typeof parsed.dataSignature !== 'string') {
      return null;
    }
    return { userId: parsed.userId, dataSignature: parsed.dataSignature };
  } catch {
    return null;
  }
}

export function clearPendingMergeChoice(): void {
  try {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(MERGE_CHOICE_PENDING_KEY);
  } catch {
    // Best-effort.
  }
}

/**
 * The merge-gate verdict. Pure, in the style of
 * decideCoachBlocksSync: every input is passed in, so the whole
 * matrix is unit-testable. P3-N5: NO sign-in-intent input — the
 * verdict is a property of the state (restored session and slow
 * OAuth/OTP gate exactly like a fresh sign-in; the intent flag's
 * only job now is the P3-H1 callback binding). 'gate' requires
 * ALL of: a non-anonymous user, local data, cloud data, no
 * matching resolution, and a device profile not linked to this
 * account and not provably another account's (guest profile or
 * none, via the identity classifier) — a different account's
 * profile follows cross-account replace semantics instead, and an
 * already-linked profile is the account's own data.
 */
export function evaluateSignInMergeGate(args: {
  isAnonymous: boolean;
  profile: IdentityProfile | null | undefined;
  userId: string;
  localHasData: boolean;
  cloudHasData: boolean;
  resolvedMarker: string | null;
  dataSignature: string;
}): 'gate' | 'proceed' {
  if (args.isAnonymous) return 'proceed';
  if (args.resolvedMarker === `${args.userId}:${args.dataSignature}`) return 'proceed';
  // A profile already linked to THIS account (by id, or by
  // createdByUid provenance under a guest-shaped id) means the
  // device data is the account's own — a normal sync.
  if (args.profile?.id && args.profile.id === args.userId) return 'proceed';
  if (args.profile?.createdByUid && args.profile.createdByUid === args.userId) {
    return 'proceed';
  }
  if (isCrossAccountProfile(args.profile, args.userId)) {
    // A different account's profile (incl. an imported backup with
    // foreign/absent provenance) — cross-account replace semantics,
    // archive-first and fail-closed in the pull.
    return 'proceed';
  }
  return args.localHasData && args.cloudHasData ? 'gate' : 'proceed';
}

/**
 * The coach tables exist only after the §16 migration is applied to
 * a deployment; until then PostgREST answers with a table-not-found
 * error. Tolerate exactly that (the DI-02 ship-before-migration
 * pattern — the state simply stays local-only, as before F-11);
 * every other error is real and recorded.
 */
export function isMissingCoachBlocksTable(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === '42P01') return true;
  const msg = error.message || '';
  return /could not find the table/i.test(msg) || /relation .* does not exist/i.test(msg);
}

/** FUNC-35: the same missing-table signature, named for the
 *  tombstone layer (and any optional table) it also gates. */
export const isMissingTableError = isMissingCoachBlocksTable;

/**
 * P2-F2 (reopened FUNC-2 class): the coach_blocks / user_state
 * singleton reads are OPTIONAL layers only in one narrow sense —
 * pre-migration the table may not exist, and that (and only that)
 * reads as "no remote state". Every other failure (network, 5xx,
 * timeout, duplicate-row PGRST116, …) is transient/unknown, and
 * treating it as "no remote" was destructive: on a cross-account
 * switch the reset slate stood, the profile became account B's,
 * and the NEXT sync's stamp gate read the empty local document as
 * a local edit and pushed it over B's cloud macroGoals, schedule,
 * XP, streak, check-ins and coach state. So: missing-table →
 * tolerate (layer unavailable); anything else → throw exactly
 * like assertPullSucceeded, aborting the cycle BEFORE any
 * adopt/reset/merge/push, with code+cause preserved so
 * classifySyncError stays honest. The push path already had this
 * posture (a singleton read error records and never upserts);
 * this brings the pull to match. A clean read with no row is NOT
 * an error — callers keep distinguishing no-row from empty.
 */
export function assertSingletonPullSucceeded(
  table: string,
  result: { error: unknown } | null | undefined,
): void {
  if (!result?.error) return;
  if (isMissingTableError(result.error as { code?: string; message?: string })) {
    return;
  }
  assertPullSucceeded([[table, result]]);
}

/**
 * P2-F2, thrown-error twin: a singleton read that REJECTS (fetch
 * timeout / network throw instead of a PostgREST error object)
 * gets the same verdict — missing-table-shaped throws are the
 * layer being unavailable; everything else aborts the cycle.
 * Always throws for a transient failure; returns only when the
 * failure is the tolerated missing-table signature.
 */
export function assertSingletonPullThrew(table: string, err: unknown): void {
  if (isMissingTableError(err as { code?: string; message?: string })) return;
  const e = err as { message?: string; code?: string } | null;
  const wrapped = new Error(
    `Sync pull failed (${table}): ${e?.message || 'unknown error'}`,
  ) as Error & { code?: string; cause?: unknown };
  if (e?.code) wrapped.code = e.code;
  wrapped.cause = err;
  throw wrapped;
}

/**
 * Task 2.2: verdict for the accountHasCloudData probe (Task 1.4's
 * merge choice). Pure + exported so the decision is unit-testable
 * without a Supabase client, in the style of decideCoachBlocksSync.
 *
 * - 'has-data': at least one probed table returned a row.
 * - 'no-data': every probe answered cleanly and found nothing.
 * - 'unknown': a CORE table's query errored. The caller must treat
 *   this as "offer the merge choice" (fail-closed): the pre-2.2 probe
 *   read any failure as "no cloud data" and silently merged, which
 *   could bury account data the probe simply failed to see.
 * A response flagged `tolerateError` (the optional coach_blocks
 * table, which may not exist on a deployment — same posture as its
 * pull path) never makes the verdict 'unknown'.
 */
export interface CloudDataProbeResponse {
  data: unknown;
  error: unknown;
  tolerateError?: boolean;
}

export function resolveCloudDataProbe(
  responses: CloudDataProbeResponse[],
): 'has-data' | 'no-data' | 'unknown' {
  let sawRow = false;
  for (const r of responses) {
    if (r.error) {
      if (!r.tolerateError) return 'unknown';
      continue;
    }
    if (Array.isArray(r.data) ? r.data.length > 0 : r.data != null) sawRow = true;
  }
  return sawRow ? 'has-data' : 'no-data';
}

/**
 * §1/§2 (Phase 2.1): the status string is a PROJECTION of the one
 * SyncState (sync-state.ts) — kept as the type of the legacy
 * listener surface. SyncErrorKind lives in sync-state.ts too (the
 * error state carries it); re-exported here for existing imports.
 *
 * QA-hardening R6: sync failures are classified so the UI can speak
 * plainly instead of showing one generic "Sync failed" (or worse, a
 * raw PostgREST message). Classes: 'offline' (no connectivity /
 * network-level failure), 'auth' (session expired / rejected —
 * retrying cannot heal it; the user must sign in again), 'server'
 * (5xx, timeouts, and everything else — safe to retry with backoff).
 */
export type SyncStatus = LegacySyncStatus;
export type { SyncErrorKind } from './sync-state';

export function classifySyncError(err: unknown): SyncErrorKind {
  const e: any = err as any;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  // pushLocalData wraps the first transport error (see its throw);
  // classify by the original error when one is attached.
  const inner: any = e?.cause ?? e;
  // REL-3: our own request timeout is a transient server-class
  // failure — retry with backoff. It must never read as offline
  // (the device may be online; the request just hung) or auth.
  if (isFetchTimeoutError(inner) || inner?.name === 'TimeoutError' || inner?.name === 'AbortError') {
    return 'server';
  }
  const msg = String(inner?.message ?? inner ?? '');
  if (inner instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed|err_internet|err_network|connection.*(refused|reset)/i.test(msg)) {
    return 'offline';
  }
  const status = typeof inner?.status === 'number' ? inner.status : undefined;
  if (status === 401 || inner?.code === 'PGRST301' || inner?.code === 'PGRST302') return 'auth';
  if (/jwt|invalid.*token|token.*(expired|invalid)|unauthori[sz]ed|not authenticated|session.*expired|refresh[_ ]token/i.test(msg)) {
    return 'auth';
  }
  return 'server';
}

/** QA-hardening R6: exponential backoff for automatic sync retries. */
export function syncRetryDelayMs(attempt: number): number {
  return Math.min(15_000 * 2 ** Math.max(0, attempt), 300_000);
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-row push quarantine (deep-test defect 2 / report D1, 2026-11-08).
//
// pushLocalData used to record the FIRST upsert error and throw after
// attempting all steps (finding F29), so ONE permanently-rejected row
// failed every cycle and held the red "Backup hit a server problem"
// banner up forever — while everything else actually synced. A row the
// server will reject identically forever (constraint violation, invalid
// value shape, RLS denial) can never heal by retrying,
// so it is quarantined: excluded from future pushes, recorded here with
// its error class, and surfaced in Settings in plain words. The cycle then
// completes as 'synced' for everything else. (Phase 1.7: unknown-column
// SCHEMA errors are table-level, not per-row — see SCHEMA_PUSH_ERROR_CODES;
// they fail the cycle instead of quarantining.)
//
// TRANSIENT failures (network, 5xx, timeouts, stamp-fetch failures) are
// NOT quarantined — they keep the classic whole-cycle error state + R6
// backoff. The permanent/transient line is the error's code: Postgres
// SQLSTATEs for constraint/value errors and PostgREST schema errors are
// deterministic properties of the row; everything else is retried.
//
// Release rules: a quarantined row is retried once its local updatedAt
// stamp changes (the user edited it — possibly fixing the problem); it
// is pruned when the row is deleted locally (the tombstone flow owns
// the server copy); a successful push clears it.
// ─────────────────────────────────────────────────────────────────────────────

export const SYNC_QUARANTINE_KEY = 'ascend_sync_quarantine_v1';

export type SyncQuarantineCollection =
  | 'personal_records'
  | 'workouts'
  | 'meals'
  | 'body_metrics'
  | 'planned_workouts'
  // FUNC-37: singleton steps quarantine under the same mechanism
  // (rowId = userId, stamp = profile stamp / content signature).
  | 'profiles'
  | 'coach_blocks'
  | 'user_state';

export interface QuarantinedSyncRow {
  collection: SyncQuarantineCollection;
  rowId: string;
  /**
   * The pushed payload's updated_at at quarantine time — the release
   * trigger (Phase 1.7: read from the payload, not a local-row
   * lookup, so it is the stamp the server actually rejected).
   */
  stamp: string | null;
  code: string | null;
  /**
   * Stable error class (Phase 1.7) — NEVER the raw server message:
   * server text carries table/constraint details and does not belong
   * in persisted local state or the Settings UI.
   */
  errorClass: string;
  quarantinedAt: string;
}

const PERMANENT_ROW_ERROR_CODES = new Set([
  '23505', // unique_violation
  '23503', // foreign_key_violation
  '23502', // not_null_violation
  '23514', // check_violation
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow
  '22003', // numeric_value_out_of_range
  '22P02', // invalid_text_representation
  '42501', // insufficient_privilege (RLS denial — deterministic per row)
  // FUNC-9: deterministic per-row rejections the audit found missing.
  // Retrying these identically can never succeed; without quarantine
  // one such row wedged the whole cycle in 'error' forever.
  '21000', // cardinality_violation (duplicate id inside one upsert)
  '22001', // string_data_right_truncation (value too long for column)
  '42804', // datatype_mismatch (deterministic value shape)
]);

/**
 * Table-level schema errors (Phase 1.7, §7): a missing column means
 * the DEPLOYMENT predates a migration — every row fails identically,
 * and quarantining them would bury healthy rows until each is edited
 * by hand. These are never quarantined: the cycle fails as a whole
 * (classic F29 error + backoff) and retries after the migration. The
 * bare-variant retry in pushRowBatch still handles the known cases
 * before this classification is consulted.
 */
const SCHEMA_PUSH_ERROR_CODES = new Set([
  '42703', // undefined_column
  'PGRST204', // PostgREST schema cache: column not found
]);

/** True when `err` is a deterministic per-row rejection (see above). */
export function isPermanentRowError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && PERMANENT_ROW_ERROR_CODES.has(code);
}

/** True when `err` is a table-level schema error (never quarantined). */
export function isSchemaPushError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && SCHEMA_PUSH_ERROR_CODES.has(code);
}

const ROW_ERROR_CLASSES: Record<string, string> = {
  '23505': 'unique_violation',
  '23503': 'foreign_key_violation',
  '23502': 'not_null_violation',
  '23514': 'check_violation',
  '22007': 'invalid_datetime',
  '22008': 'datetime_overflow',
  '22003': 'numeric_out_of_range',
  '22P02': 'invalid_text_representation',
  '42501': 'permission_denied',
  '21000': 'duplicate_in_batch',
  '22001': 'value_too_long',
  '42804': 'datatype_mismatch',
};

/** Stable, persistable label for a push error — never the raw message. */
export function syncErrorClass(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return (typeof code === 'string' && ROW_ERROR_CLASSES[code]) || 'unknown_error';
}

/**
 * The DI-02 missing-column signature: a deploy that predates a column
 * migration gets PGRST204 / 42703 "column ... does not exist" from
 * PostgREST. Used to trigger the bare-payload retry (and classify the
 * 42703 case before quarantine can claim it).
 */
export function isMissingColumnError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const msg = typeof e?.message === 'string' ? e.message : '';
  return (
    e?.code === 'PGRST204' ||
    e?.code === '42703' ||
    /column .* does not exist/i.test(msg) ||
    /could not find the .* column/i.test(msg)
  );
}

/** FUNC-9: maximum rows per upsert statement. */
export const PUSH_CHUNK_SIZE = 200;

/**
 * FUNC-1: per-table conflict target proven to exist on this
 * deployment (session-scoped). The composite PK (user_id, id)
 * arrives with migration 2026121501; until the owner runs it, the
 * legacy 'id' target is the one that exists. Learning the working
 * target avoids a failed probe on every batch, in both directions.
 */
const learnedConflictTarget = new Map<string, string>();

/** Test seam: forget learned conflict targets between scenarios. */
export function resetLearnedConflictTargetsForTests(): void {
  learnedConflictTarget.clear();
}

/**
 * FUNC-1: the ON CONFLICT target has no matching unique constraint
 * on this deployment (42P10 invalid_column_reference from
 * PostgREST). This is the pre-/post-migration signature — the
 * caller retries with the other target instead of failing.
 */
export function isMissingConflictTargetError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.code === '42P10') return true;
  const msg = typeof e.message === 'string' ? e.message : '';
  return /no unique or exclusion constraint matching the on conflict/i.test(msg);
}

/**
 * FUNC-9: the statement itself was too big/slow — split and retry
 * smaller. 57014 = query_canceled (statement timeout); 413 =
 * payload too large (PostgREST/proxy). Neither is a per-row
 * property, so neither quarantines.
 */
export function isOversizedBatchError(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.code === '57014' || e.status === 413) return true;
  const msg = typeof e.message === 'string' ? e.message : '';
  return /statement timeout|payload too large|request entity too large/i.test(msg);
}

function readSyncQuarantineMap(): Record<string, QuarantinedSyncRow[]> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SYNC_QUARANTINE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, QuarantinedSyncRow[]>) : {};
  } catch {
    return {};
  }
}

function writeSyncQuarantineMap(map: Record<string, QuarantinedSyncRow[]>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SYNC_QUARANTINE_KEY, JSON.stringify(map));
  } catch {
    /* storage full/blocked — quarantine degrades to in-cycle only */
  }
}

const SYNC_QUARANTINE_COLLECTIONS: readonly SyncQuarantineCollection[] = [
  'personal_records',
  'workouts',
  'meals',
  'body_metrics',
  'planned_workouts',
  'profiles',
  'coach_blocks',
  'user_state',
];

/**
 * Validate + normalize one stored entry (Phase 1.7). The collection
 * must be a member of the union and every field must carry its
 * declared type — anything else is dropped (it cannot be acted on
 * safely). Legacy entries (PR #126 shape) hold a raw server `message`
 * and no errorClass: they normalize to errorClass 'unknown_error'
 * and the raw text is discarded, never carried forward.
 */
function normalizeQuarantineEntry(e: unknown): QuarantinedSyncRow | null {
  if (!e || typeof e !== 'object') return null;
  const o = e as Record<string, unknown>;
  if (typeof o.rowId !== 'string' || o.rowId.length === 0) return null;
  if (
    typeof o.collection !== 'string' ||
    !SYNC_QUARANTINE_COLLECTIONS.includes(o.collection as SyncQuarantineCollection)
  ) {
    return null;
  }
  if (o.stamp !== null && typeof o.stamp !== 'string') return null;
  if (o.code !== null && typeof o.code !== 'string') return null;
  if (typeof o.quarantinedAt !== 'string') return null;
  return {
    collection: o.collection as SyncQuarantineCollection,
    rowId: o.rowId,
    stamp: o.stamp as string | null,
    code: o.code as string | null,
    errorClass: typeof o.errorClass === 'string' ? o.errorClass : 'unknown_error',
    quarantinedAt: o.quarantinedAt,
  };
}

export function readSyncQuarantine(userId: string): QuarantinedSyncRow[] {
  const entries = readSyncQuarantineMap()[userId];
  if (!Array.isArray(entries)) return [];
  return entries
    .map(normalizeQuarantineEntry)
    .filter((e): e is QuarantinedSyncRow => e !== null);
}

// ── §9 conflict log (Phase 2.2) ─────────────────────────────────
// Newest-wins discards the loser's CONTENT by design (the user
// chose the rule, not a conflict screen) — but a lost edit must at
// least leave a trace: each local row the pull replaces with
// different remote content is recorded here (id + both stamps),
// capped at the newest 50, readable for diagnostics. Best-effort
// storage: a failed write never breaks sync.

export const SYNC_CONFLICTS_KEY = 'ascend_sync_conflicts_v1';
const SYNC_CONFLICTS_CAP = 50;

export interface SyncConflictRecord {
  slice: string;
  id: string;
  loser: 'local' | 'remote';
  loserStamp: string | null;
  winnerStamp: string | null;
  at: string;
}

// FUNC-84: the log is scoped per account ({ userId: records }) —
// one account's discarded edits must never surface under another.
// A legacy global array is unattributable and reads as empty for
// any named account (it is dropped on the next write).
function readSyncConflictsMap(): Record<string, SyncConflictRecord[]> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = localStorage.getItem(SYNC_CONFLICTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, SyncConflictRecord[]> = {};
    for (const [userId, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      out[userId] = list.filter(
        (e): e is SyncConflictRecord =>
          !!e &&
          typeof e === 'object' &&
          typeof (e as SyncConflictRecord).id === 'string' &&
          typeof (e as SyncConflictRecord).slice === 'string' &&
          typeof (e as SyncConflictRecord).at === 'string',
      );
    }
    return out;
  } catch {
    return {};
  }
}

export function readSyncConflicts(userId?: string): SyncConflictRecord[] {
  return readSyncConflictsMap()[userId || 'local'] || [];
}

export function recordSyncConflicts(
  entries: Array<Omit<SyncConflictRecord, 'at'>>,
  userId?: string,
): void {
  if (entries.length === 0) return;
  try {
    if (typeof window === 'undefined') return;
    const at = new Date().toISOString();
    const map = readSyncConflictsMap();
    const key = userId || 'local';
    map[key] = [
      ...(map[key] || []),
      ...entries.map((e) => ({ ...e, at })),
    ].slice(-SYNC_CONFLICTS_CAP);
    localStorage.setItem(SYNC_CONFLICTS_KEY, JSON.stringify(map));
  } catch {
    // Best-effort diagnostics — never break sync over the log.
  }
}

/**
 * Batch 17 P4-N1X: minimal honest conflict surface. Slice-merge
 * discards land in the §9 conflict log AND set a one-shot notice
 * flag the shell banner (SyncErrorBanner) renders dismissibly —
 * "a newer copy from another device replaced some data here" —
 * instead of LWW losses being silent. The flag carries only the
 * slice keys + time, never content.
 */
export function recordSliceDiscards(
  discarded: SliceMergeResult['discarded'],
  userId?: string,
): void {
  if (!discarded || discarded.length === 0) return;
  // De-dupe per slice+loser: record-merge can note a slice once
  // per differing key; the log/notice need one entry per slice.
  const seen = new Set<string>();
  const entries = discarded.filter((d) => {
    const k = `${d.key}:${d.loser}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  recordSyncConflicts(
    entries.map((d) => ({
      slice: d.key,
      id: d.key,
      loser: d.loser,
      loserStamp: d.loserStamp,
      winnerStamp: d.winnerStamp,
    })),
    userId,
  );
  writeSyncConflictNotice(entries.map((d) => d.key));
}

export function quarantineSyncRow(userId: string, entry: QuarantinedSyncRow): void {
  const map = readSyncQuarantineMap();
  const list = readSyncQuarantine(userId).filter((e) => !(e.collection === entry.collection && e.rowId === entry.rowId));
  list.push(entry);
  map[userId] = list;
  writeSyncQuarantineMap(map);
}

export function releaseSyncQuarantine(userId: string, collection: SyncQuarantineCollection, rowIds: string[]): void {
  if (rowIds.length === 0) return;
  const ids = new Set(rowIds);
  const map = readSyncQuarantineMap();
  const list = readSyncQuarantine(userId);
  const kept = list.filter((e) => !(e.collection === collection && ids.has(e.rowId)));
  if (kept.length === list.length) return;
  map[userId] = kept;
  writeSyncQuarantineMap(map);
}

/** Drop entries whose local row no longer exists (deleted → tombstone flow owns it). */
export function pruneSyncQuarantine(userId: string, collection: SyncQuarantineCollection, liveRowIds: Set<string>): void {
  const map = readSyncQuarantineMap();
  const list = readSyncQuarantine(userId);
  const kept = list.filter((e) => e.collection !== collection || liveRowIds.has(e.rowId));
  if (kept.length === list.length) return;
  map[userId] = kept;
  writeSyncQuarantineMap(map);
}

// ─────────────────────────────────────────────────────────────────────────────
// Defect 3 (report D-F1, 2026-11-08): macro goals lost on
// sign-out → sign-in.
//
// Mechanism: macro goals live ONLY in the local store — no server
// table/column holds them (pushLocalData syncs the profile's athlete
// `goals`, never calories/macros). The keep-data logout ARCHIVES the
// live state (buildFullBackup shape — macroGoals included) under
// ARCHIVED_HISTORY_KEY, then resets live state via
// buildFreshHistoryState(), which sets macroGoals: null. The sign-in
// pull rebuilds the synced collections from the server but has no
// macro-goal source, and the archive was only ever applied by the
// manual Settings "Restore archived history" — so the goals stayed
// null and Today silently substituted a profile-derived estimate.
//
// Fix (client-side, no migration): on sign-in, when the user has no
// macro goals locally and none were pulled, re-apply the goals from
// that same logout archive. The archive's profile id must match the
// signing-in user — on a shared device, another account's goals must
// never leak in. Cross-device restore remains impossible without a
// server column; that migration is proposed in the PR, not run.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Extract macro goals from a logout archive (full-backup shape) for
 * `userId`. Returns null unless the archive belongs to that user and
 * carries a well-formed goals object.
 */
export function macroGoalsFromArchive(archive: unknown, userId: string): MacroGoals | null {
  if (!archive || typeof archive !== 'object') return null;
  const a = archive as { profile?: { id?: unknown } | null; macroGoals?: unknown };
  if (!a.profile || a.profile.id !== userId) return null;
  const g = a.macroGoals as { calories?: unknown; proteinG?: unknown } | null;
  if (!g || typeof g !== 'object') return null;
  if (typeof g.calories !== 'number' || !Number.isFinite(g.calories)) return null;
  if (typeof g.proteinG !== 'number' || !Number.isFinite(g.proteinG)) return null;
  return g as MacroGoals;
}

/**
 * P4-K1S (Batch 17): sync arrival enforcement for macro goals.
 * A pull can land a deficit target (user_state slice, archive
 * restore) beside a minor/unknown-age profile, or land the
 * minor profile beside a local deficit target. Judge the
 * EFFECTIVE pair the apply step is about to write — pulled
 * profile/goals where present, fresh local otherwise — and fold
 * the clamped/blocked goals back into `updates` when enforcement
 * changes them. Known-age adults are untouched.
 */
export function enforcePulledMacroGoals(
  updates: Record<string, any>,
  freshState: Record<string, any>,
): void {
  const profile = updates.profile ?? freshState.profile ?? null;
  const goals =
    updates.macroGoals !== undefined
      ? updates.macroGoals
      : (freshState.macroGoals ?? null);
  if (!goals) return;
  const activityLevel =
    updates.trainingProfile?.activityLevel ??
    freshState.trainingProfile?.activityLevel;
  const enforced = enforceStoredMacroGoals(goals, profile, activityLevel);
  if (enforced !== goals) updates.macroGoals = enforced;
}




export interface AuthUser {
  id: string;
  email?: string;
  name?: string;
  avatarUrl?: string;
  provider?: string;
  isAnonymous: boolean;
}

export function extractUserName(user: any): string | undefined {
  if (!user) return undefined;

  // 1. Check user_metadata fields
  const meta = user.user_metadata || {};
  if (typeof meta.full_name === 'string' && meta.full_name.trim()) {
    return meta.full_name.trim();
  }
  if (typeof meta.name === 'string' && meta.name.trim()) {
    return meta.name.trim();
  }
  if (typeof meta.given_name === 'string' && meta.given_name.trim()) {
    const given = meta.given_name.trim();
    const family = typeof meta.family_name === 'string' ? meta.family_name.trim() : '';
    return family ? `${given} ${family}` : given;
  }

  // 2. Check identities[0].identity_data
  const identity = Array.isArray(user.identities) && user.identities.length > 0 ? user.identities[0]?.identity_data : null;
  if (identity) {
    if (typeof identity.full_name === 'string' && identity.full_name.trim()) {
      return identity.full_name.trim();
    }
    if (typeof identity.name === 'string' && identity.name.trim()) {
      return identity.name.trim();
    }
    if (typeof identity.given_name === 'string' && identity.given_name.trim()) {
      const given = identity.given_name.trim();
      const family = typeof identity.family_name === 'string' ? identity.family_name.trim() : '';
      return family ? `${given} ${family}` : given;
    }
  }

  // 3. Fallback to email prefix formatted nicely
  if (typeof user.email === 'string' && user.email.includes('@')) {
    const emailPrefix = user.email.split('@')[0];
    if (emailPrefix) {
      const parts = emailPrefix
        .split(/[._-]+/)
        .map((p: string) => p.replace(/\d+/g, '').trim())
        .filter((p: string) => p.length > 0);

      if (parts.length > 0) {
        return parts.map((p: string) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
      }
    }
  }

  return undefined;
}

type SyncListener = (
  status: SyncStatus,
  lastSyncedAt: string | null,
  error: string | null,
  user: AuthUser | null
) => void;

/**
 * QA4-018 — synced-content change detection.
 *
 * The store subscription used to schedule a push only when `profile`
 * changed by reference or a collection's LENGTH changed. Content edits
 * that keep the length constant — updateMeal, updatePR,
 * updatePlannedWorkout, a same-day body-metric replacement — scheduled
 * NOTHING, so edits silently never reached the server until some
 * unrelated length change happened to trigger a push.
 *
 * Fix: a cheap per-collection content signature (length + FNV-1a hash
 * of the serialized entries + hash of the id set). Any difference in
 * the combined signature schedules the existing debounced push.
 * Callers should only pay the serialization cost for collections whose
 * array reference actually changed (zustand updates are immutable, so
 * an unchanged reference guarantees unchanged content).
 */
export function collectionSignature(items: readonly unknown[] | null | undefined): string {
  if (!items) return '0:0:0';
  let hash = 0x811c9dc5;
  let idHash = 0x811c9dc5;
  for (const item of items) {
    const serialized = JSON.stringify(item) ?? '';
    for (let i = 0; i < serialized.length; i++) {
      hash ^= serialized.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    const id = (item as { id?: unknown })?.id;
    if (typeof id === 'string') {
      for (let i = 0; i < id.length; i++) {
        idHash ^= id.charCodeAt(i);
        idHash = Math.imul(idHash, 0x01000193);
      }
    }
  }
  return `${items.length}:${(hash >>> 0).toString(36)}:${(idHash >>> 0).toString(36)}`;
}

/** Minimal shape of the store state the sync engine watches. */
export interface SyncedStateSlice {
  profile: unknown;
  prs: readonly unknown[];
  workouts: readonly unknown[];
  meals: readonly unknown[];
  bodyMetrics: readonly unknown[];
  plannedWorkouts: readonly unknown[];
  /** F-11: the coach-blocks singleton, signed like the profile
   *  (wrapped in an array) so a coachBlocks-only change (propose /
   *  dismiss / adopt / plateau) also schedules a push. Signatures
   *  persisted before F-11 have one fewer component and simply never
   *  match — adoption stays off until the next push, the fail-safe
   *  direction. */
  coachBlocks: unknown;
  /** FUNC-8: the user_state singleton slices. Optional in the type
   *  so existing test fixtures keep compiling; the engine always
   *  passes them. A signature persisted before FUNC-8 lacks this
   *  component and never matches — same fail-safe as F-11. */
  userState?: Record<string, unknown>;
}

export function syncedStateSignature(state: SyncedStateSlice): string {
  return [
    collectionSignature([state.profile]),
    collectionSignature(state.prs),
    collectionSignature(state.workouts),
    collectionSignature(state.meals),
    collectionSignature(state.bodyMetrics),
    collectionSignature(state.plannedWorkouts),
    collectionSignature([state.coachBlocks]),
    collectionSignature([state.userState ?? null]),
  ].join('|');
}

/**
 * True when any of the 6 synced collections changed CONTENT between
 * two store states. Fast path: identical references / identical
 * profile reference + identical array references cannot have changed.
 */
export function hasSyncedContentChanged(
  prev: SyncedStateSlice,
  next: SyncedStateSlice,
): boolean {
  if (
    prev.profile === next.profile &&
    prev.prs === next.prs &&
    prev.workouts === next.workouts &&
    prev.meals === next.meals &&
    prev.bodyMetrics === next.bodyMetrics &&
    prev.plannedWorkouts === next.plannedWorkouts &&
    prev.coachBlocks === next.coachBlocks &&
    // userState is rebuilt per snapshot; compare slice references
    // so unrelated store churn still hits the fast path instead of
    // stringifying every user_state slice on every set().
    USER_STATE_SLICE_KEYS.every(
      (key) => (prev.userState?.[key] ?? null) === (next.userState?.[key] ?? null),
    )
  ) {
    return false;
  }
  return syncedStateSignature(prev) !== syncedStateSignature(next);
}

/**
 * Build the watched slice from a store state snapshot. The
 * userState component is a fresh object per call (reference
 * inequality is fine — hasSyncedContentChanged then falls through
 * to the content signature, which is the actual decision).
 */
export function syncedSliceFromState(state: Record<string, any>): SyncedStateSlice {
  const userState: Record<string, unknown> = {};
  for (const key of USER_STATE_SLICE_KEYS) userState[key] = state[key] ?? null;
  return {
    profile: state.profile,
    prs: state.prs || [],
    workouts: state.workouts || [],
    meals: state.meals || [],
    bodyMetrics: state.bodyMetrics || [],
    plannedWorkouts: state.plannedWorkouts || [],
    coachBlocks: state.coachBlocks,
    userState,
  };
}

/**
 * F28 (audit) — last-pushed signature persistence.
 *
 * The pull can adopt remote edits only when the local copy is unchanged
 * since the last push. That fact is recorded here: after every
 * successful push, pushLocalData stores the signature of the state it
 * just pushed (localStorage, best-effort — a write failure simply
 * leaves an older signature, which fails safe to "do not adopt").
 * The pull reads it fresh each time (not cached at init) so a
 * leader tab's push is visible to follower tabs.
 *
 * Why persisted, not just in-memory: the main adoption scenario is a
 * device switch — device A boots after days away, its last push was in
 * a previous session. An in-memory-only signature would be null on
 * every boot, and the first pull after boot would never adopt — the
 * exact case F28 exists to fix. The comparison itself is the guard:
 * any local change since that push (edit, heal, restore) changes the
 * fresh signature, so adoption stays off. A hash collision could in
 * theory adopt over a changed row, but the signature combines length +
 * content hash + id-set hash across all six slices, making that
 * negligible for a sync heuristic (and adoption never resurrects
 * tombstoned rows regardless).
 */
export const LAST_PUSHED_SIGNATURE_KEY = 'ascend_last_pushed_signature';

/**
 * §8 (Phase 1.2): the adoption baseline is scoped PER USER. The original
 * key held one global string, so account A's baseline could satisfy
 * account B's adoption check whenever the datasets' signatures
 * coincided. Scoped keys make that unrepresentable: a baseline exists
 * only for the user whose push wrote it.
 */
export function lastPushedSignatureKey(userId: string): string {
  return `${LAST_PUSHED_SIGNATURE_KEY}:${userId}`;
}

/**
 * Migration for the pre-scoping value: the legacy unscoped key is
 * DISCARDED on first contact, never honored. Losing it costs one full
 * per-row reconciliation on the next pull (adoption stays off until
 * the next successful push re-baselines) — it can never lose data.
 */
function discardLegacyAdoptionSignature(): void {
  try {
    if (typeof window === 'undefined') return;
    if (localStorage.getItem(LAST_PUSHED_SIGNATURE_KEY) !== null) {
      localStorage.removeItem(LAST_PUSHED_SIGNATURE_KEY);
    }
  } catch {
    // Best-effort: a leftover legacy key is inert — nothing reads it.
  }
}

export function readLastPushedSignature(userId: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    discardLegacyAdoptionSignature();
    return localStorage.getItem(lastPushedSignatureKey(userId));
  } catch {
    return null;
  }
}

export function writeLastPushedSignature(userId: string, signature: string): void {
  try {
    if (typeof window === 'undefined') return;
    discardLegacyAdoptionSignature();
    localStorage.setItem(lastPushedSignatureKey(userId), signature);
  } catch {
    // Best-effort only: a failed write leaves the older signature,
    // which fails safe to "do not adopt" on the next pull.
  }
}

/**
 * Pure adoption decision (F28): adopt only when a last-pushed
 * signature exists AND the fresh local signature equals it. A null
 * last-pushed signature (never pushed from this device) never adopts.
 */
export function shouldAdoptRemoteChanges(
  lastPushedSignature: string | null,
  freshSignature: string,
): boolean {
  return lastPushedSignature !== null && lastPushedSignature === freshSignature;
}

/**
 * The ONE session resolution both sync paths use (§27 symmetry,
 * Phase 1.4): distinguishes "the check resolved — here is the user
 * (or genuinely none)" from "the check FAILED" (network). Callers
 * must never fold a failure into `user: null`; classifyIdentity
 * (src/lib/identity.ts) decides what a failure means.
 */
export async function resolveSessionUser(supabase: {
  auth: {
    getUser: () => Promise<{
      data: { user: any };
      error?: { name?: string; message?: string; status?: number } | null;
    }>;
  };
}): Promise<{ user: any | null; checkFailed: boolean; error?: unknown }> {
  try {
    const res = await supabase.auth.getUser();
    const user = res?.data?.user ?? null;
    // FUNC-86: supabase-js reports failures in res.error instead of
    // throwing — an error-shaped response used to read as signed
    // out. Only a genuinely missing session is signed-out; every
    // other error is a failed check.
    if (!user && res?.error) {
      const err = res.error;
      const sessionMissing =
        err.name === 'AuthSessionMissingError' ||
        /auth session missing/i.test(err.message || '');
      if (!sessionMissing) {
        return { user: null, checkFailed: true, error: err };
      }
    }
    return { user, checkFailed: false };
  } catch (error) {
    return { user: null, checkFailed: true, error };
  }
}

class SupabaseSyncEngine {
  /**
   * §1/§2 (Phase 2.1): THE sync state — one discriminated union,
   * transitions only via dispatch() -> syncStateReducer. The fields
   * it replaced (status string, errorMessage, errorKind, isSyncing)
   * survive only as projections in getStatus()/notify().
   * lastSyncedAt stays a plain field: it is HISTORY (when the last
   * success happened), not state — an error after a success must
   * not erase it. retryAttempt is the engine-owned backoff ladder,
   * mirrored into the state on each transition.
   */
  private state: SyncState = initialSyncState;
  private lastSyncedAt: string | null = null;
  private retryAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * §1: bumped whenever the session is torn down (sign-out, account
   * deletion). A sync run captures it at start; a completion whose
   * captured generation no longer matches is DISCARDED — an
   * in-flight sync must never write 'synced' (or an error, or pull
   * updates) over a sign-out.
   */
  private generation = 0;
  private currentUser: AuthUser | null = null;
  private listeners: Set<SyncListener> = new Set();
  private debounceTimer: any = null;
  private initialized = false;
  /** Derived, never stored: the one source of truth for "running". */
  private get isSyncing(): boolean {
    return isSyncRunning(this.state);
  }
  /**
   * Tracks the in-flight sync promise so concurrent callers share a single
   * network round-trip instead of racing against each other.
   */
  private pendingSyncPromise: Promise<void> | null = null;
  /**
   * While set, a session meets unlinked guest data + cloud data
   * but the user has not yet made the merge choice — sync is paused
   * (no pull, and pushLocalData refuses to run) until
   * resolveMergeChoice. Holds the user id the choice belongs to.
   */
  private pendingMergeChoiceFor: string | null = null;
  /**
   * FUNC-5: an edit landed while a sync was in flight. The push
   * captures state once, so that edit is NOT in the running cycle;
   * the subscription used to drop it entirely and the cycle still
   * reported "Synced" with the edit local-only. The flag is
   * consumed by markSyncSucceeded (schedule a debounced push) and
   * deliberately survives recordSyncFailure — the backoff retry's
   * push captures fresh state, and its success consumes the flag.
   */
  private dirtyDuringSync = false;

  /** The one state, for the UI hook and diagnostics. */
  public getState(): SyncState {
    return this.state;
  }

  /** Every state change goes through here: reducer + publish. */
  private dispatch(event: SyncEvent) {
    this.state = syncStateReducer(this.state, event);
    this.notify();
  }

  /**
   * §1: session teardown shared by signOut and deleteAccount —
   * clears ALL timers and the backoff ladder, detaches the
   * in-flight promise (its own finally identity-checks before
   * clearing, so it cannot detach a newer run), bumps the
   * generation so the in-flight completion is discarded, and lands
   * the machine in signed-out.
   */
  private resetSyncSession() {
    this.generation += 1;
    this.clearSyncRetryTimer();
    clearTimeout(this.debounceTimer);
    this.retryAttempt = 0;
    this.dirtyDuringSync = false;
    this.pendingSyncPromise = null;
    this.dispatch({ type: 'session-lost' });
  }

  /**
   * FUNC-10: a follower tab must never run a full sync. Leader
   * suppression covered persist writes and the debounced push, but
   * init/auth/online/manual syncs had no check — a stale tab
   * pull-merged and pushed, propagating stale tombstones and
   * profile overwrites. The record-based check
   * (isOtherLeaderActive) covers the takeover window where the
   * in-memory flag still says leader. A stale/absent record does
   * NOT suppress: that tab is (or is about to become) the leader.
   */
  private isFollowerTab(): boolean {
    const guard = getTabLeaderGuard();
    if (!guard) return false;
    return guard.shouldSuppressWrites() || guard.isOtherLeaderActive();
  }

  /**
   * FUNC-34: true when `gen` belongs to a torn-down session. Every
   * push step checks this before writing (server or local) — the
   * completion guard alone let an in-flight push keep upserting,
   * deleting and clearing tombstones after logout/delete wipe.
   */
  private isStaleGeneration(gen?: number): boolean {
    return gen !== undefined && gen !== this.generation;
  }

  /**
   * FUNC-33: claim the single sync slot SYNCHRONOUSLY. The dedupe
   * promise used to be assigned only after awaits (logged-out
   * latch getSession, session resolution), so concurrent triggers
   * each ran a full pull+push. The placeholder is installed in the
   * same tick as the dedupe check; the run settles it. The
   * placeholder never rejects (FUNC-43): floating triggerSyncNow
   * callers cannot produce unhandled rejections — failures are
   * already published through the sync state machine.
   */
  private claimSyncSlot(run: () => Promise<void>): Promise<void> {
    if (this.pendingSyncPromise) return this.pendingSyncPromise;
    let settle!: () => void;
    const placeholder = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.pendingSyncPromise = placeholder;
    void (async () => {
      try {
        await run();
      } catch (err) {
        console.warn('[sync] sync run failed outside its failure funnel:', err);
      } finally {
        if (this.pendingSyncPromise === placeholder) {
          this.pendingSyncPromise = null;
        }
        settle();
      }
    })();
    return placeholder;
  }

  public subscribe(cb: SyncListener) {
    this.listeners.add(cb);
    // FUNC-43: a throwing listener must not break subscribe/notify
    // (and, through dispatch, reject a floating triggerSyncNow).
    try {
      cb(
        toLegacySyncStatus(this.state),
        this.lastSyncedAt,
        syncStateError(this.state)?.message ?? null,
        this.currentUser,
      );
    } catch (err) {
      console.warn('[sync] sync listener threw on subscribe:', err);
    }
    return () => {
      this.listeners.delete(cb);
    };
  }

  private notify() {
    const status = toLegacySyncStatus(this.state);
    const error = syncStateError(this.state)?.message ?? null;
    this.listeners.forEach((cb) => {
      try {
        cb(status, this.lastSyncedAt, error, this.currentUser);
      } catch (err) {
        console.warn('[sync] sync listener threw:', err);
      }
    });
  }

  public getStatus() {
    const error = syncStateError(this.state);
    return {
      status: toLegacySyncStatus(this.state),
      lastSyncedAt: this.lastSyncedAt,
      error: error?.message ?? null,
      user: this.currentUser,
      // S4: a merge choice is waiting on the user (MergeChoiceModal).
      pendingMergeChoice: this.pendingMergeChoiceFor !== null,
      // QA-hardening R6: classified sync failure (null when healthy).
      errorKind: error?.kind ?? null,
      // Defect 2: rows the server permanently rejected (see the
      // quarantine block above) — Settings surfaces these in plain
      // words; they never hold the cycle in 'error' by themselves.
      quarantined: this.currentUser ? readSyncQuarantine(this.currentUser.id) : ([] as QuarantinedSyncRow[]),
    };
  }

  public getCurrentUser() {
    return this.currentUser;
  }

  public getSyncStatus() {
    return toLegacySyncStatus(this.state);
  }

  public init() {
    if (this.initialized || typeof window === 'undefined') return;
    this.initialized = true;

    const supabase = getSupabase();
    if (!supabase) {
      this.dispatch({ type: 'init', hasClient: false, online: true });
      return;
    }

    if (!navigator.onLine) {
      this.dispatch({ type: 'init', hasClient: true, online: false });
    } else {
      this.dispatch({ type: 'init', hasClient: true, online: true });
    }

    // Window online/offline listeners. §1: the offline event goes
    // through the machine — during an in-flight sync it is QUEUED
    // (the syncing state's wentOffline flag), never overwriting
    // the outcome.
    window.addEventListener('online', () => {
      this.dispatch({ type: 'came-online' });
      void this.triggerSyncNow();
    });

    window.addEventListener('offline', () => {
      this.dispatch({ type: 'went-offline' });
    });

    // FUNC-36: returning to the app is a sync trigger. On Android
    // (Capacitor) resume fires visibilitychange, and timers —
    // including the backoff retry — may have been frozen while
    // backgrounded; without this, a stranded offline retry waited
    // for the next edit or relaunch. Dedupe makes overlap harmless.
    // Guarded like every other DOM access here: init must never throw
    // before the onAuthStateChange registration below (a throw there
    // stranded the ascend_logged_out latch on login recovery).
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void this.triggerSyncNow();
        }
      });
    }

    // Native OAuth return (AND-5): deep-link listener completes the
    // session; onAuthStateChange below drives sync. No-op on web.
    void registerNativeAuthListener(supabase);

    // Listen to Supabase auth state changes (OAuth callbacks, token refresh, magic link)
    supabase.auth.onAuthStateChange(async (event, session) => {
      if (session?.user) {
        if (typeof window !== 'undefined') {
          try {
            clearLoggedOutLatch();
          } catch {}
        }
        this.currentUser = {
          id: session.user.id,
          email: session.user.email,
          name: extractUserName(session.user),
          avatarUrl: session.user.user_metadata?.avatar_url || session.user.user_metadata?.picture,
          provider: session.user.app_metadata?.provider || 'google',
          isAnonymous: Boolean(session.user.is_anonymous),
        };
        this.notify();
        this.triggerSyncNow();
        // Re-link push subscription to the signed-in user so server
        // notifications work (guest subscriptions are skipped by dispatch).
        // Fire-and-forget: never blocks sign-in.
        if (event === 'SIGNED_IN' && !session.user.is_anonymous) {
          (async () => {
            try {
              const { getExistingPushSubscription, subscribeToPush } = await import('@/lib/push-notifications');
              const existing = await getExistingPushSubscription();
              if (existing && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                await subscribeToPush();
              }
            } catch {}
          })();
        }
      } else {
        this.currentUser = null;
        // S4: session gone — a pending merge choice dies with it.
        this.pendingMergeChoiceFor = null;
        clearPendingMergeChoice();
        this.notify();
      }
    });

    // Listen to local store changes for debounced push.
    // QA4-018: content-aware — ANY change to the synced collections
    // (including same-length edits like updateMeal / updatePR /
    // updatePlannedWorkout / same-day metric replacement) schedules
    // the push, not just length changes. hasSyncedContentChanged has
    // a reference fast path, so unrelated state churn costs ~nothing.
    useStore.subscribe((state, prevState) => {
      if (!this.initialized) return;
      // FUNC-5: edits during a sync are recorded, not dropped. The
      // running cycle captured state once; markSyncSucceeded
      // schedules a debounced push for whatever landed mid-flight.
      // Pull-applied changes also set the flag — one extra debounced
      // push whose stamp gates make it a no-op.
      if (this.isSyncing) {
        if (
          hasSyncedContentChanged(
            syncedSliceFromState(prevState as unknown as Record<string, any>),
            syncedSliceFromState(state as unknown as Record<string, any>),
          )
        ) {
          this.dirtyDuringSync = true;
        }
        return;
      }
      // Batch 17 (follower LOW): a follower tab's edits are
      // discarded by design — its stamp writes must be suppressed
      // too, or a follower edit stamps the shared meta "now" and
      // the leader's next merge arbitrates against a phantom
      // edit. Suppression also covers the promotion-pending
      // window (rehydrate in flight, tab-leader.ts).
      if (getTabLeaderGuard()?.shouldSuppressWrites()) return;
      // S3: track WHEN the coach-blocks state diverges from the last
      // settled sync baseline — the adoption gate's local stamp. Runs
      // before the online guard: recording a stamp is not a
      // write to the server, and offline edits are exactly the ones
      // whose time matters. (isSyncing above excludes the engine's
      // own pull-applied changes; adoptions settle the baseline
      // before applying, so they never land here as "edits".)
      // Batch 17 P4-N1G: guest (signed-out) edits stamp too, under
      // the no-user meta key — an unstamped guest copy used to
      // overwrite cloud slices on first sign-in merge.
      const metaUserId = this.currentUser?.id ?? null;
      if (state.coachBlocks !== prevState.coachBlocks) {
        // P3-N1: per-slice stamps (nextSingletonSyncMeta) — a
        // changed field stamps now, a revert to baseline content
        // does not, and a whole-slate reset clears stamps so the
        // reset device reads as fresh, not as the newest edit.
        const nextMeta = nextSingletonSyncMeta({
          meta: readCoachBlocksSyncMeta(metaUserId),
          prevSlices: (prevState.coachBlocks ?? {}) as unknown as Record<string, unknown>,
          nextSlices: (state.coachBlocks ?? {}) as unknown as Record<string, unknown>,
          keys: COACH_BLOCKS_SLICE_KEYS,
          freshSlices: getInitialCoachBlocksState() as unknown as Record<string, unknown>,
          wholeSignature: coachBlocksSignature(state.coachBlocks),
          nowIso: new Date().toISOString(),
          isResetTransition: !!prevState.profile && !state.profile,
        });
        if (nextMeta) writeCoachBlocksSyncMeta(nextMeta, metaUserId);
      }
      // FUNC-8/P3-N1: same per-slice divergence tracking for the
      // user_state singleton baseline.
      if (
        USER_STATE_SLICE_KEYS.some(
          (key) =>
            (state as unknown as Record<string, unknown>)[key] !==
            (prevState as unknown as Record<string, unknown>)[key],
        )
      ) {
        const nextMeta = nextSingletonSyncMeta({
          meta: readUserStateSyncMeta(metaUserId),
          prevSlices: prevState as unknown as Record<string, unknown>,
          nextSlices: state as unknown as Record<string, unknown>,
          keys: USER_STATE_SLICE_KEYS,
          freshSlices: buildFreshHistoryState() as Record<string, unknown>,
          wholeSignature: userStateSignature(state as unknown as Record<string, unknown>),
          nowIso: new Date().toISOString(),
          isResetTransition: !!prevState.profile && !state.profile,
        });
        if (nextMeta) writeUserStateSyncMeta(nextMeta, metaUserId);
      }
      if (!navigator.onLine) return;
      // QA4-010: follower suppression already returned above
      // (stamps + push); guests stamp but never push.
      if (!this.currentUser) return;

      if (
        hasSyncedContentChanged(
          syncedSliceFromState(prevState as unknown as Record<string, any>),
          syncedSliceFromState(state as unknown as Record<string, any>),
        )
      ) {
        this.scheduleDebouncedPush();
      }
    });

    // Run initial sync on launch
    setTimeout(() => {
      this.triggerSyncNow();
    }, 800);
  }

  /**
   * Google sign-in — neutral errors only (UX discoverability).
   *
   * Raw provider errors used to surface verbatim in toasts: provider
   * wordings, config hints, even env var names. The engine now returns
   * only the stable code 'google_signin_incomplete'; UI callers map it
   * to neutral localized copy (auth.googleSignInIncomplete). The raw
   * detail is logged to the console for diagnostics, never shown.
   */
  public async signInWithGoogle(): Promise<{ error?: string }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    // P3-H1: record the intent so the completing callback is bound
    // to this flow (auth-callback/native-auth refuse stale/absent
    // intent). The merge gate itself is state-based (P3-N5).
    writeSignInIntent();
    const supabase = getSupabase();
    if (!supabase) {
      console.warn('[ascend] Google sign-in: Supabase client is not configured.');
      return { error: 'google_signin_incomplete' };
    }

    try {
      // Native: system-browser OAuth + deep-link return (AND-5).
      // Web flow below is unchanged.
      if (isNativePlatform()) {
        const nativeError = await signInWithOAuthNative(supabase, 'google');
        if (nativeError) {
          console.warn('[ascend] Google sign-in failed:', nativeError);
          return { error: 'google_signin_incomplete' };
        }
        return {};
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) {
        console.warn('[ascend] Google sign-in failed:', error.message);
        return { error: 'google_signin_incomplete' };
      }
      return {};
    } catch (err: any) {
      console.warn('[ascend] Google sign-in threw:', err?.message || err);
      return { error: 'google_signin_incomplete' };
    }
  }

  public async signInWithApple(): Promise<{ error?: string }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    // P3-H1: same callback intent binding as Google sign-in.
    writeSignInIntent();
    const supabase = getSupabase();
    if (!supabase) {
      return {
        error: 'Cloud authentication is not configured. Please verify Supabase credentials in your environment.',
      };
    }

    try {
      if (isNativePlatform()) {
        const nativeError = await signInWithOAuthNative(supabase, 'apple');
        if (nativeError) return { error: nativeError };
        return {};
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'apple',
        options: {
          redirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) return { error: error.message };
      return {};
    } catch (err: any) {
      return { error: err?.message || 'Apple sign-in failed' };
    }
  }

  public async signUpWithPassword(
    email: string,
    password: string,
    fullName?: string
  ): Promise<{ error?: string; user?: AuthUser; requiresEmailVerification?: boolean }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    const supabase = getSupabase();
    if (!supabase) {
      return { error: 'Cloud authentication is not configured.' };
    }

    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: fullName ? { full_name: fullName.trim() } : undefined,
          emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) return { error: error.message };
      if (data.user) {
        this.currentUser = {
          id: data.user.id,
          email: data.user.email,
          name: fullName?.trim() || extractUserName(data.user),
          isAnonymous: false,
        };
        this.notify();
        const requiresEmailVerification = !data.session;
        if (data.session) {
          await this.triggerSyncNow();
        }
        return { user: this.currentUser, requiresEmailVerification };
      }
      return {};
    } catch (err: any) {
      return { error: err?.message || 'Sign up failed' };
    }
  }

  public async signInWithPassword(
    email: string,
    password: string,
    opts?: { deferSync?: boolean }
  ): Promise<{ error?: string; user?: AuthUser }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    const supabase = getSupabase();
    if (!supabase) {
      return { error: 'Cloud authentication is not configured.' };
    }

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) return { error: error.message };
      if (data.user) {
        this.currentUser = {
          id: data.user.id,
          email: data.user.email,
          name: extractUserName(data.user),
          isAnonymous: false,
        };
        this.notify();
        // Task 1.4: deferSync lets the caller interpose the
        // merge-choice BEFORE the first sync runs — once
        // triggerSyncNow executes, the guest-migration merge is
        // already decided. Callers that defer MUST call
        // triggerSyncNow themselves after the user chooses.
        if (!opts?.deferSync) {
          await this.triggerSyncNow();
        }
        return { user: this.currentUser };
      }
      return {};
    } catch (err: any) {
      return { error: err?.message || 'Login failed' };
    }
  }

  /**
   * Task 1.4: does this account already hold data in the cloud?
   * Used by the post-login merge choice: the choice is offered only
   * when BOTH the device (guest data) and the account have something
   * to lose. RLS scopes every query to the signed-in user, so any
   * row visible here is the account's own.
   *
   * Task 2.2 hardening: the probe now covers EVERY synced collection
   * (the original probed only profiles/workouts/meals, so an account
   * holding only PRs, plans, body metrics or coach blocks read as
   * "no cloud data" and got no choice), and it FAILS CLOSED: if a
   * core query errors, the answer is "offer the choice" — both
   * choices preserve the data, while a silent merge might not. The
   * optional singleton tables (coach_blocks, user_state) are probed
   * tolerantly ONLY for the missing-table signature (P2-F2: they
   * may not exist on a deployment; a transient singleton error is
   * "unknown", never "no cloud data" — same stance as their pull).
   */
  public async accountHasCloudData(userId: string): Promise<boolean> {
    const supabase = getSupabase();
    if (!supabase) return false;
    try {
      const rowProbe = (table: string) =>
        supabase.from(table).select('id').eq('user_id', userId).limit(1);
      const [profileRes, workoutsRes, mealsRes, prsRes, plansRes, metricsRes, blocksRes, userStateRes] =
        await Promise.all([
          supabase.from('profiles').select('id').eq('id', userId).maybeSingle(),
          rowProbe('workouts'),
          rowProbe('meals'),
          rowProbe('personal_records'),
          rowProbe('planned_workouts'),
          rowProbe('body_metrics'),
          rowProbe('coach_blocks'),
          rowProbe('user_state'),
        ]);
      const verdict = resolveCloudDataProbe([
        { data: profileRes.data, error: profileRes.error },
        { data: workoutsRes.data, error: workoutsRes.error },
        { data: mealsRes.data, error: mealsRes.error },
        { data: prsRes.data, error: prsRes.error },
        { data: plansRes.data, error: plansRes.error },
        { data: metricsRes.data, error: metricsRes.error },
        {
          data: blocksRes.data,
          error: blocksRes.error,
          tolerateError: isMissingTableError(blocksRes.error),
        },
        {
          data: userStateRes.data,
          error: userStateRes.error,
          tolerateError: isMissingTableError(userStateRes.error),
        },
      ]);
      return verdict !== 'no-data';
    } catch {
      // Fail closed (Task 2.2): an unreadable probe offers the merge
      // choice rather than silently merging over unseen cloud data.
      return true;
    }
  }

  /**
   * Merge gate, evaluated at the top of every sync (full and
   * push-only) — before any pull or push. P3-N5: no intent window;
   * a restored session or slow OAuth/OTP gates exactly like a fresh
   * sign-in. Returns true when the sync must PAUSE for the merge
   * choice. The cloud probe runs only when the cheap local verdict
   * is a gate candidate (unlinked profile + local data +
   * unresolved); linked/cross-account/one-sided states never probe.
   */
  private async shouldGateForMergeChoice(user: {
    id: string;
    is_anonymous?: boolean;
  }): Promise<boolean> {
    if (this.pendingMergeChoiceFor === user.id) return true;
    const state = useStore.getState();
    const dataSignature = mergeChoiceDataSignature(state);
    // Phase 1.3 (§4): restore a persisted pending choice — a reload
    // while the merge modal was up must re-present the choice, never
    // fall through to a silent merge. The record restores only for
    // the same user over the same data; anything else is stale and
    // discarded before the fresh evaluation below.
    const persisted = readPendingMergeChoice();
    if (persisted) {
      if (persisted.userId === user.id && persisted.dataSignature === dataSignature) {
        this.pendingMergeChoiceFor = user.id;
        this.dispatch({ type: 'merge-choice', pending: true });
        return true;
      }
      clearPendingMergeChoice();
    }
    // Batch 17 P4-N1G: habit slices count — a habit-only guest
    // gets the merge choice too.
    const localHasData = localDeviceHasMergeableData(state as unknown as Record<string, any>);
    const gateArgs = {
      isAnonymous: Boolean(user.is_anonymous),
      profile: state.profile,
      userId: user.id,
      localHasData,
      resolvedMarker: readMergeChoiceResolved(),
      dataSignature,
    };
    // Cheap local verdict first (cloud assumed present): linked,
    // cross-account, anonymous, resolved, and no-local-data states
    // proceed without a cloud probe — the ordinary returning-user
    // sync pays nothing for this gate.
    if (evaluateSignInMergeGate({ ...gateArgs, cloudHasData: true }) === 'proceed') {
      return false;
    }
    // Candidate: the cloud half decides. Probe fails closed
    // (accountHasCloudData), so an unreadable account gates rather
    // than silent-merging. No evaluation cache: a cloud-empty
    // verdict must not outlive cloud data appearing on another
    // device while this profile is still unlinked; a successful
    // sync links the profile and exits the candidate state.
    const cloudHasData = await this.accountHasCloudData(user.id);
    if (evaluateSignInMergeGate({ ...gateArgs, cloudHasData }) === 'gate') {
      this.pendingMergeChoiceFor = user.id;
      writePendingMergeChoice(user.id, dataSignature);
      this.dispatch({ type: 'merge-choice', pending: true });
      return true;
    }
    return false;
  }

  /**
   * S4: run the user's merge choice (MergeChoiceModal). 'merge'
   * simply unpauses — the sync that follows folds this device's data
   * into the account. 'archive' archives this device's data FIRST
   * via startFreshFromRetainedHistory (restorable in Settings →
   * Data & Account), then syncs the account's data down. If the
   * archive write fails, NOT syncing is the whole point: syncing
   * anyway would silently merge, the opposite of the choice — the
   * choice stays pending so the user can retry (AuthModal Task 1.4
   * semantics, verbatim).
   */
  public async resolveMergeChoice(
    choice: 'merge' | 'archive',
  ): Promise<{ error?: string }> {
    const userId = this.pendingMergeChoiceFor;
    if (!userId) return {};
    if (choice === 'archive') {
      const archived = useStore.getState().startFreshFromRetainedHistory();
      if (!archived) {
        // §2: a failure outside a sync run — the machine's
        // standalone-failure lands it in 'error' (the gate itself
        // stays pending via pendingMergeChoiceFor; the modal and
        // the choice survive for a retry).
        this.dispatch({
          type: 'standalone-failure',
          errorKind: 'server',
          message: "Could not archive this device's data",
        });
        return { error: 'archive_failed' };
      }
    }
    writeMergeChoiceResolved(userId, mergeChoiceDataSignature(useStore.getState()));
    this.pendingMergeChoiceFor = null;
    clearPendingMergeChoice();
    clearSignInIntent();
    this.dispatch({ type: 'merge-choice', pending: false });
    await this.triggerSyncNow();
    return {};
  }

  /**
   * AuthModal's email/password flow already made the merge decision
   * itself (Task 1.4, deferred sync: explicit choice, or one-sided
   * evaluation) — record that resolution so the engine gate does
   * not ask the same question again on the sync AuthModal is about
   * to run. P3-N5: recorded unconditionally. The old fresh-intent
   * condition existed because the gate itself was intent-bound;
   * with a state-based gate, an intent-less AuthModal login (the
   * normal case — login writes no intent) would otherwise resolve
   * the choice in AuthModal and then be re-gated by the engine.
   * The only callers are AuthModal's two post-decision sites, and
   * the marker is bound to this exact data signature.
   */
  public suppressMergeGateFor(userId: string): void {
    writeMergeChoiceResolved(userId, mergeChoiceDataSignature(useStore.getState()));
    // The flow is complete; a lingering intent must not honour a
    // later callback (P3-H1 binding is single-flow).
    clearSignInIntent();
    // If the engine gate had ALSO engaged for this user, the choice
    // AuthModal just resolved is the same one — release the pause.
    if (this.pendingMergeChoiceFor === userId) {
      this.pendingMergeChoiceFor = null;
      clearPendingMergeChoice();
      this.dispatch({ type: 'merge-choice', pending: false });
    }
  }

  public async resetPasswordForEmail(email: string): Promise<{ error?: string; success?: boolean }> {
    const supabase = getSupabase();
    if (!supabase) {
      return { error: 'Cloud authentication is not configured.' };
    }

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: typeof window !== 'undefined' ? `${window.location.origin}#reset-password` : undefined,
      });
      if (error) return { error: error.message };
      return { success: true };
    } catch (err: any) {
      return { error: err?.message || 'Password reset request failed' };
    }
  }

  public async sendEmailOtp(email: string): Promise<{ error?: string }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    // P3-H1: binds the emailRedirectTo magic-link callback to this
    // flow. (verifyEmailOtp needs no callback; the merge gate is
    // state-based either way, P3-N5.)
    writeSignInIntent();
    const supabase = getSupabase();
    if (!supabase) return { error: 'Supabase is not configured' };

    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(),
        options: {
          emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
        },
      });
      if (error) return { error: error.message };
      return {};
    } catch (err: any) {
      return { error: err?.message || 'Failed to send login code' };
    }
  }

  public async verifyEmailOtp(email: string, token: string): Promise<{ error?: string }> {
    if (typeof window !== 'undefined') {
      try {
        clearLoggedOutLatch();
      } catch {}
    }
    const supabase = getSupabase();
    if (!supabase) return { error: 'Supabase is not configured' };

    try {
      const { data, error } = await supabase.auth.verifyOtp({
        email: email.trim(),
        token: token.trim(),
        type: 'email',
      });
      if (error) return { error: error.message };
      if (data.user) {
        this.currentUser = {
          id: data.user.id,
          email: data.user.email,
          name: data.user.user_metadata?.full_name || data.user.user_metadata?.name,
          isAnonymous: Boolean(data.user.is_anonymous),
        };
        this.notify();
        await this.triggerSyncNow();
      }
      return {};
    } catch (err: any) {
      return { error: err?.message || 'Failed to verify code' };
    }
  }

  public async signOut(options?: { clearLocalData?: boolean }): Promise<{ error?: string }> {
    // §1: full session teardown — timers, backoff ladder, in-flight
    // detachment + generation bump (a late completion is discarded),
    // machine to signed-out.
    this.resetSyncSession();
    this.currentUser = null;
    // A pending merge choice belongs to the signed-in session; the
    // next session re-evaluates the gate from state (P3-N5).
    this.pendingMergeChoiceFor = null;
    clearPendingMergeChoice();
    clearSignInIntent();
    this.notify();

    if (typeof window !== 'undefined') {
      try {
        markLoggedOut();
      } catch {}
    }

    if (options?.clearLocalData) {
      useStore.getState().logout({ clearLocalData: true });
    }

    const supabase = getSupabase();
    if (!supabase) return {};

    try {
      const { error } = await supabase.auth.signOut();
      return error ? { error: error.message } : {};
    } catch (err: any) {
      return { error: err?.message || 'Sign out failed' };
    }
  }

  /**
   * F21-B (audit): Start-fresh with verified sign-out-first — the ONLY
   * authorized entry point for startFreshFromRetainedHistory (the fork
   * is its only caller). The store action itself is synchronous and
   * cannot verify a session, so this method owns the gate:
   *
   *  1. If EITHER the engine reports a user OR a Supabase session
   *     exists, sign out first.
   *  2. Verify BOTH are gone afterwards. The engine user alone is not
   *     evidence: signOut() clears engine state before the Supabase
   *     call completes, so a failed network sign-out still leaves the
   *     real session alive. The Supabase session is authoritative; a
   *     getSession failure is treated as unverified (abort).
   *  3. Only then run the store reset (archive-first, then fresh guest
   *     defaults). Server-wipe is NOT implemented: the cloud copy
   *     stays intact and restorable.
   *
   * On any failure the reset never runs: no defaults applied, no
   * profile touched, and the caller gets a clear error to show.
   * With no session live, no push can overwrite the server profile
   * afterwards (both push paths return early without a user).
   */
  public async startFreshAfterVerifiedSignOut(): Promise<{ ok: boolean; error?: string }> {
    const supabase = getSupabase();
    const engineUser = this.getCurrentUser();
    let session: unknown = null;
    let sessionCheckFailed = false;
    try {
      session = (await supabase?.auth.getSession())?.data?.session ?? null;
    } catch {
      sessionCheckFailed = true;
    }
    const hadSession = Boolean(engineUser || session || sessionCheckFailed);
    if (hadSession) {
      const { error } = await this.signOut();
      let sessionAfter: unknown;
      try {
        sessionAfter = (await supabase?.auth.getSession())?.data?.session ?? null;
      } catch {
        // Verification itself failed: fail-safe, do not proceed.
        sessionAfter = undefined;
      }
      const decision = decideStartFreshGate({
        hadSession: true,
        signOutError: error ?? null,
        engineUserAfter: this.getCurrentUser(),
        sessionAfter,
      });
      if (!decision.proceed) {
        return { ok: false, error: decision.error };
      }
    }
    const ok = useStore.getState().startFreshFromRetainedHistory();
    if (!ok) {
      return {
        ok: false,
        error:
          'Could not archive the existing history, so nothing was changed. Please try again.',
      };
    }
    return { ok: true };
  }

   public async deleteAccount(): Promise<{ success: boolean; error?: string }> {
     // §1: same session teardown as signOut (timers, ladder,
     // in-flight detachment, generation bump, machine to signed-out).
     this.resetSyncSession();
     const supabase = getSupabase();

     let apiError: string | undefined;
     let cloudDeleted = false;

     if (supabase) {
       try {
         const { data: { session } } = await supabase.auth.getSession();
         const token = session?.access_token;
         if (token) {
           const res = await apiFetch('/api/auth/delete-account', {
             method: 'POST',
             headers: {
               'Content-Type': 'application/json',
               Authorization: `Bearer ${token}`,
             },
           });
           const json = await res.json().catch(() => ({}));

           // Handle non-2xx responses
           if (!res.ok) {
             apiError = json?.message || 'Server account deletion failed';
           } else if (res.status === 207) {
             cloudDeleted = false;
             apiError = json?.message || 'Partial deletion: Some cloud records could not be purged.';
           } else {
             // Parse the new response format
             cloudDeleted = !!json.cloudDeleted;
             if (!cloudDeleted && json.message?.includes('Cloud deletion skipped')) {
               // In offline/dev mode, cloud deletion was intentionally skipped
               // This is not an error from the sync engine's perspective
               apiError = undefined;
             } else if (!cloudDeleted) {
               apiError = json?.message || 'Cloud account deletion failed';
             }
           }
         }
       } catch (err: any) {
         apiError = err?.message || 'Network error during account deletion';
       }

       try {
         await supabase.auth.signOut();
       } catch {}
     }

     this.currentUser = null;
     this.notify();

     // Comprehensive local wipe
     let localWipeError: string | undefined;
     if (typeof window !== 'undefined') {
       try {
         const keysToRemove = [
           'ascend_store',
           'ascend_profile',
           'ascend_prs',
           'ascend_workouts',
           'ascend_meals',
           'ascend_body_metrics',
           'ascend_emergency_snapshot',
           'ascend_planned_workouts',
           'ascend_telemetry_consent',
           'ascend_reminders',
           'ascend_notification_prefs',
         ];
         keysToRemove.forEach((k) => localStorage.removeItem(k));
         // Remove supabase tokens and any lingering ascend prefixes
         const allKeys: string[] = [];
         try {
           for (let i = 0; i < localStorage.length; i++) {
             const k = localStorage.key(i);
             if (k) allKeys.push(k);
           }
         } catch {}
         allKeys.forEach((k) => {
           if (k.startsWith('sb-') || k.startsWith('ascend_')) {
             localStorage.removeItem(k);
           }
         });
         markLoggedOut();
       } catch (err: any) {
         localWipeError = err?.message || 'Local wipe failed';
       }
     }

     useStore.getState().clearAllData();

     // Success means: cloud deletion succeeded (or was intentionally skipped in offline mode)
     // AND local wipe completed without error
     const success = !apiError && cloudDeleted && !localWipeError;
     return {
       success,
       error: apiError || localWipeError
     };
   }

  /**
   * QA-hardening R6: single funnel for sync failures — classify the
   * error, publish it with the status (one state source for the
   * banner, the Today caption and Settings, all via useSupabaseSync),
   * and schedule an exponential-backoff retry. Auth failures are NOT
   * auto-retried: an expired session cannot heal by retrying; the
   * banner's auth message asks the user to sign in again.
   */
  private recordSyncFailure(err: unknown) {
    const e: any = err as any;
    const errorKind = classifySyncError(err);
    // §2: kind, message, attempt and the retry time land in the
    // state together — one write, no window where they disagree.
    this.dispatch({
      type: 'sync-failed',
      errorKind,
      message: e?.message || 'Sync failed',
      attempt: this.retryAttempt,
      nextRetryAt:
        errorKind === 'auth' ? null : Date.now() + syncRetryDelayMs(this.retryAttempt),
    });
    if (errorKind !== 'auth') {
      this.scheduleSyncRetry();
    }
  }

  private scheduleSyncRetry() {
    this.clearSyncRetryTimer();
    const delay = syncRetryDelayMs(this.retryAttempt);
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // Backoff retries must not reset the attempt counter (only a
      // manual/event-driven sync or a success does).
      void this.startSyncNow(false);
    }, delay);
  }

  private clearSyncRetryTimer() {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * A healthy sync ends the failure state: record the time, reset
   * the backoff ladder, cancel any pending retry, and land the
   * machine in 'synced' — one transition (§2; replaces the old
   * markSyncHealthy + status write pair at each success site).
   */
  private markSyncSucceeded() {
    // FUNC-84: ISO instant (date + time), formatted at display.
    this.lastSyncedAt = new Date().toISOString();
    this.retryAttempt = 0;
    this.clearSyncRetryTimer();
    this.dispatch({ type: 'sync-succeeded', at: this.lastSyncedAt });
    // FUNC-5: edits that landed mid-sync were not in the captured
    // push — schedule the follow-up now instead of reporting a
    // clean "Synced" over local-only data.
    if (this.dirtyDuringSync) {
      this.dirtyDuringSync = false;
      this.scheduleDebouncedPush();
    }
  }

  private scheduleDebouncedPush() {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.syncPush();
    }, 2500);
  }

  public triggerSyncNow(): Promise<void> {
    // Not async: concurrent callers must receive the SAME
    // placeholder promise (FUNC-33), not per-call wrappers.
    return this.startSyncNow(true);
  }

  private startSyncNow(resetBackoff: boolean): Promise<void> {
    // FUNC-10: follower tabs never run a full sync (see isFollowerTab).
    if (this.isFollowerTab()) return Promise.resolve();
    // FUNC-33: claim synchronously — no await between the dedupe
    // check and the placeholder assignment.
    return this.claimSyncSlot(() => this.runStartSyncNow(resetBackoff));
  }

  private async runStartSyncNow(resetBackoff: boolean) {
    // QA-hardening R6: a manual/event-driven sync cancels any pending
    // backoff retry and restarts the backoff ladder; scheduled
    // retries call startSyncNow(false) so the ladder keeps growing.
    if (resetBackoff) {
      this.retryAttempt = 0;
      this.clearSyncRetryTimer();
    }

    if (typeof window !== 'undefined' && isLoggedOutLatchSet()) {
      const supabaseClient = getSupabase();
      let hasActiveSession = false;
      if (supabaseClient) {
        try {
          const { data: { session } } = await supabaseClient.auth.getSession();
          if (session?.user) {
            hasActiveSession = true;
            clearLoggedOutLatch();
          }
        } catch {}
      }

      if (!hasActiveSession) {
        this.currentUser = null;
        this.dispatch({ type: 'session-lost' });
        return;
      }
    }

    const supabase = getSupabase();
    if (!supabase) {
      this.dispatch({ type: 'client-missing' });
      return;
    }

    if (!navigator.onLine) {
      this.dispatch({ type: 'went-offline' });
      // FUNC-36: an offline return must not strand the retry —
      // reschedule (the 'online' event and visibilitychange also
      // trigger, whichever comes first). Only when a session is
      // known or this WAS a retry: a signed-out manual trigger
      // offline has nothing to retry.
      if (this.currentUser || !resetBackoff) this.scheduleSyncRetry();
      return;
    }

    // §1: entering 'syncing' clears any old error kind + message
    // together (they exist only inside the error state).
    this.dispatch({ type: 'sync-started', now: Date.now(), attempt: this.retryAttempt });
    // §1 generation guard: if the session is torn down while this
    // run is in flight, every completion below is discarded.
    const gen = this.generation;

    const sync = async () => {
    try {
      // 1. Ensure active session. Phase 1.4 (§5): a FAILED check
      // (network) is not "signed out" — the old code caught the
      // rejection into null and took the guest branch, clearing the
      // user and flipping the app to its signed-out state on a
      // transient error. The identity classifier decides instead.
      const { user, checkFailed: sessionCheckFailed, error: sessionError } =
        await resolveSessionUser(supabase);
      const identity = classifyIdentity({
        sessionUser: user ? { id: user.id, isAnonymous: Boolean(user.is_anonymous) } : null,
        sessionCheckFailed,
        lastKnownUserId: this.currentUser?.id ?? null,
        profile: useStore.getState().profile,
      });

      if (gen !== this.generation) return;

      if (identity.kind === 'account-offline-stale') {
        // Keep the last known user; report an ordinary sync failure
        // (the classifier reads the fetch error as offline) with the
        // usual backoff, and retry later.
        this.recordSyncFailure(sessionError ?? new Error('Session check failed'));
        return;
      }

      if (!user) {
        this.currentUser = null;
        this.dispatch({ type: 'session-lost' });
        return;
      }

      const extractedName = extractUserName(user);
      this.currentUser = {
        id: user.id,
        email: user.email,
        name: extractedName,
        avatarUrl: user.user_metadata?.avatar_url || user.user_metadata?.picture,
        provider: user.app_metadata?.provider || 'google',
        isAnonymous: Boolean(user.is_anonymous),
      };

      // P3-N5: any session (fresh sign-in, restored, slow OAuth/OTP)
      // meeting unlinked guest data + cloud data owes the user the
      // merge choice BEFORE anything syncs. Pausing here leaves both
      // the pull and the push untouched until resolveMergeChoice.
      if (await this.shouldGateForMergeChoice(user)) {
        return;
      }
      // FUNC-34: teardown during the gate/pull discards the run
      // before any archive/merge/setState below.
      if (gen !== this.generation) return;

      // 2. Pull remote records (DI2-1: the five collection reads page
      // past the 1,000-row PostgREST cap via fetchAllUserRowsPaged;
      // the profile is a single-row maybeSingle and is not capped.)
      const [remoteProfile, remotePRs, remoteWorkouts, remoteMeals, remoteMetrics, remotePlans] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', user.id).maybeSingle(),
        fetchAllUserRowsPaged(supabase, 'personal_records', '*', 'user_id', user.id),
        fetchAllUserRowsPaged(supabase, 'workouts', '*', 'user_id', user.id),
        fetchAllUserRowsPaged(supabase, 'meals', '*', 'user_id', user.id),
        fetchAllUserRowsPaged(supabase, 'body_metrics', '*', 'user_id', user.id),
        fetchAllUserRowsPaged(supabase, 'planned_workouts', '*', 'user_id', user.id),
      ]);
      // FUNC-2 (BLOCKER): a failed pull read is NOT "no remote
      // rows". These six results' .error fields were never checked,
      // so a transient failure read as an empty account: on a
      // cross-account switch the replace branch wiped local slices
      // and still reported "Synced"; same-account, a subset merge
      // pushed over unapplied remote edits/deletions. Throw before
      // ANY merge/push/wipe — the catch below records an honest
      // failure with backoff and local state stays untouched. The
      // coach_blocks / user_state / tombstone reads below are
      // optional layers ONLY for the missing-table signature
      // (pre-migration); P2-F2: any other singleton failure aborts
      // the cycle the same way, before the reset/adopt below.
      if (gen !== this.generation) return;
      assertPullSucceeded([
        ['profiles', remoteProfile],
        ['personal_records', remotePRs],
        ['workouts', remoteWorkouts],
        ['meals', remoteMeals],
        ['body_metrics', remoteMetrics],
        ['planned_workouts', remotePlans],
      ]);
      // F-11: the coach-blocks singleton row — fetched SEPARATELY
      // from the Promise.all above. P2-F2: ONLY the missing-table
      // signature (the §16 table may not exist on a deployment)
      // reads as "no remote state"; a transient error or thrown
      // failure aborts the whole cycle before any adopt/reset, so
      // the reset slate can never stand in for an unread cloud
      // document and be pushed over it next sync. A clean read
      // with no row stays distinct: state null, no adoption.
      let remoteCoachBlocksState: CoachBlocksState | null = null;
      // S3: the row's updated_at is the adoption gate's remote stamp.
      let remoteCoachBlocksUpdatedAt: string | null = null;
      let remoteCoachBlocks: { data: any; error: any } | null = null;
      try {
        remoteCoachBlocks = await supabase
          .from('coach_blocks')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();
      } catch (err) {
        // Tolerated only when missing-table-shaped; otherwise this
        // throws (wrapped) and the outer catch records the failure
        // with backoff — local state untouched.
        assertSingletonPullThrew('coach_blocks', err);
      }
      assertSingletonPullSucceeded('coach_blocks', remoteCoachBlocks);
      if (remoteCoachBlocks && !remoteCoachBlocks.error) {
        remoteCoachBlocksState = coachBlocksStateFromPayload(remoteCoachBlocks.data?.payload);
        remoteCoachBlocksUpdatedAt =
          typeof remoteCoachBlocks.data?.updated_at === 'string'
            ? remoteCoachBlocks.data.updated_at
            : null;
      }

      // FUNC-8: the user_state singleton — same P2-F2 posture as
      // coach_blocks. Pre-migration (table absent) the
      // missing-table error reads as "no remote state" and restore
      // behaves exactly as before; a transient failure aborts the
      // cycle instead of letting an empty reset document stand.
      let remoteUserStatePayload: unknown = null;
      let remoteUserStateUpdatedAt: string | null = null;
      let remoteUserStateRowExists = false;
      let remoteUserState: { data: any; error: any } | null = null;
      try {
        remoteUserState = await supabase
          .from('user_state')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();
      } catch (err) {
        assertSingletonPullThrew('user_state', err);
      }
      assertSingletonPullSucceeded('user_state', remoteUserState);
      if (remoteUserState && !remoteUserState.error && remoteUserState.data) {
        remoteUserStateRowExists = true;
        remoteUserStatePayload = remoteUserState.data.payload;
        remoteUserStateUpdatedAt =
          typeof remoteUserState.data.updated_at === 'string'
            ? remoteUserState.data.updated_at
            : null;
      }

      // S1/S2: the server tombstone layer (deletions made on other
      // devices, stamped), fetched BEFORE the merge so the apply-time
      // recompute below can fold it in. null = layer unavailable
      // (pre-migration) → pre-convergence behaviour everywhere.
      const serverTombstones = await this.fetchSyncTombstones(user.id);

      const localState = useStore.getState();

      // Detect if the existing local profile belongs to a DIFFERENT authenticated account.
      // F20 (audit): guest profiles (guest_ ids from getOrCreateGuestId,
      // plus the legacy user_ form) are NOT switches — they route to the
      // merge (guest-migration) branch. Only a non-guest id different
      // from the session user is a switch (replace branch). This half
      // is safe only together with the sign-out-first gate in
      // startFreshAfterVerifiedSignOut: without it, a signed-in
      // Start-fresh would merge while a session is still live.
      // Phase 1.4 (§5/§6): the rule itself lives in identity.ts and
      // reads provenance (createdByUid / importedFromBackup) before
      // falling back to the F20 id shapes.
      const isCrossAccountSwitch = isCrossAccountProfile(localState.profile, user.id);

      // 3. Reconcile Cloud -> Local (Recovery on phone, device switch, or account switch)
      let needsLocalUpdate = false;
      const updates: any = {};

      // R2/R5: remote rows mapped during the pull, retained so the apply
      // step can recompute the slices against FRESH local state instead
      // of the stale pre-round-trip capture (see recomputePullSlices).
      const pullRemote: Partial<Record<PullSliceKey, { id: string }[]>> = {};
      // Gauntlet DI-09: the remote profile stamp the pending
      // updates.profile was built from, retained for the apply-time
      // staleness re-check.
      let pulledRemoteProfileUpdatedAt: string | null = null;

      if (remoteProfile.data) {
        // Authoritative cloud profile for the authenticated account —
        // UNLESS the local profile was edited more recently than the
        // server row (QA4A-001, last-write-wins): the pull used to rebuild
        // the profile from the server unconditionally, erasing an unsynced
        // local edit (e.g. a weigh-in via updateBodyMetrics) and then
        // pushing the stale copy back up. When local is newer we skip the
        // rebuild and the push below carries the local edit to the server.
        // Cross-account rebuilds always take the server row — it is a
        // different account's data, not an older copy of this one.
        // NOTE: the avatar syncs via the profiles.avatar_url column
        // (gauntlet R11). When the column is absent (older deployment)
        // or empty, fall back to the device-local avatar — otherwise
        // every sync would wipe the user's profile picture.
        // Cross-account rebuilds start clean (no field leakage from
        // the previous account on this device) except for the new
        // account's own synced avatar.
        const rp = remoteProfile.data;
        pulledRemoteProfileUpdatedAt = rp.updated_at ?? null;
        const localProfileIsNewer =
          !isCrossAccountSwitch &&
          localState.profile?.id === rp.id &&
          isLocalProfileNewer(localState.profile?.updatedAt, rp.updated_at);
        if (!localProfileIsNewer) {
          const restoredDob =
            typeof (rp as any).date_of_birth === 'string' && (rp as any).date_of_birth
              ? ((rp as any).date_of_birth as string)
              : isCrossAccountSwitch
                ? undefined
                : localState.profile?.dateOfBirth;
          updates.profile = {
            ...(isCrossAccountSwitch ? {} : localState.profile || {}),
            id: rp.id,
            // §6 provenance: this profile now provably belongs to
            // the session account (Phase 1.4).
            createdByUid: user.id,
            importedFromBackup: undefined,
            name: rp.name,
            gender: rp.gender,
            bodyweightKg: Number(rp.bodyweight_kg) || DEFAULT_BODYWEIGHT_KG,
            bodyweightLbs: Number(rp.bodyweight_lbs) || 165,
            heightCm: rp.height_cm ? Number(rp.height_cm) : undefined,
            unit: rp.unit || 'kg',
            goals: rp.goals || ['build_muscle'],
            // P4-P1S: diet + provenance together (never remote
            // diet over a kept local source).
            ...resolveDietProvenance(rp.diet_preference, (rp as any).diet_preference_source),
            // FUNC-8: DOB + userMode sync via profiles columns
            // (migration 2026121501). Pre-migration the columns are
            // absent from select('*') — keep the local values
            // (same-account) instead of blanking them; blank DOB
            // re-triggers the macro-goal clamp. Cross-account never
            // inherits the previous account's DOB.
            dateOfBirth: restoredDob,
            // Consumers read `age`; keep it derived from the
            // restored DOB so a fresh device never computes macro
            // targets from a blank/stale age.
            age: restoredDob
              ? (calculateAgeFromDob(restoredDob) ?? localState.profile?.age)
              : isCrossAccountSwitch
                ? undefined
                : localState.profile?.age,
            userMode:
              (rp as any).user_mode === 'beginner' ||
              (rp as any).user_mode === 'intermediate' ||
              (rp as any).user_mode === 'advanced'
                ? (rp as any).user_mode
                : isCrossAccountSwitch
                  ? undefined
                  : localState.profile?.userMode,
            createdAt: rp.created_at,
            ...(rp.updated_at ? { updatedAt: rp.updated_at } : {}),
            avatar:
              typeof (rp as any).avatar_url === 'string' && (rp as any).avatar_url
                ? (rp as any).avatar_url
                : isCrossAccountSwitch
                  ? undefined
                  : resolveAvatar(localState.profile?.avatar),
          };
          needsLocalUpdate = true;
        }
      } else if (localState.profile && !isCrossAccountSwitch) {
        // Guest profile linking to newly authenticated cloud account for the first time
        if (localState.profile.id !== user.id) {
          const currentName = localState.profile.name?.trim().toLowerCase() || '';
          const isGenericName = !currentName || currentName === 'athlete' || currentName === 'guest';
          const resolvedName = isGenericName && extractedName ? extractedName : localState.profile.name;

          updates.profile = {
            ...localState.profile,
            id: user.id,
            // §6 provenance: the guest profile just linked to this
            // account (Phase 1.4).
            createdByUid: user.id,
            importedFromBackup: undefined,
            name: resolvedName,
          };
          needsLocalUpdate = true;
        }
      } else if (!localState.profile && (
        (remotePRs.data && remotePRs.data.length > 0) ||
        (remoteWorkouts.data && remoteWorkouts.data.length > 0) ||
        (remoteMeals.data && remoteMeals.data.length > 0)
      )) {
        // Cloud account has records, but profiles row was missing/empty. Synthesize athlete profile so returning user is not locked out.
        updates.profile = {
          id: user.id,
          createdByUid: user.id,
          name: extractedName || '',
          gender: 'male',
          bodyweightKg: DEFAULT_BODYWEIGHT_KG,
          bodyweightLbs: 165,
          unit: 'kg',
          goals: ['build_muscle'],
          dietPreference: 'non_vegetarian',
          createdAt: new Date().toISOString(),
        };
        needsLocalUpdate = true;
      }

      if (isCrossAccountSwitch) {
        // Cross-account switch: Replace local store completely with current user's remote records
        // Gauntlet DI-03: the replace above covered only the 6 synced
        // slices, so the previous account's unsynced data (coach blocks,
        // water/creatine logs, habits, goals, XP, streak, challenges,
        // photos) survived into the next account on this device.
        // Archive first — the archive is restorable via Settings,
        // so the wipe below is recoverable — then reset every
        // unsynced account slice. The remote assignments that follow
        // overwrite the synced slices. Device-level preferences are
        // intentionally kept (see buildCrossAccountResetUpdates).
        // P3-N4: the archive result was unchecked, so a quota
        // failure (the archive embeds photo data URLs ×2
        // generations) wiped the previous account's unsynced
        // edits/photos silently — the exact loss merge-choice
        // exists to prevent. Fail closed: when there is anything
        // to lose and the archive did not land, abort the whole
        // cycle BEFORE any wipe; local state stays untouched and
        // the failure surfaces honestly with backoff retry.
        let archived = false;
        try {
          archived = useStore.getState().archiveRetainedHistory();
        } catch {
          archived = false;
        }
        const hasCustomBarcodes = (() => {
          try {
            const raw =
              typeof window !== 'undefined'
                ? localStorage.getItem('ascend_custom_barcodes')
                : null;
            return !!raw && raw !== '{}' && raw !== '[]';
          } catch {
            return false;
          }
        })();
        if (
          !archived &&
          (crossAccountArchiveRequired(localState as Record<string, any>) ||
            hasCustomBarcodes)
        ) {
          throw new Error(CROSS_ACCOUNT_ARCHIVE_FAILED_MESSAGE);
        }
        Object.assign(updates, buildCrossAccountResetUpdates());
        try {
          if (typeof window !== 'undefined') localStorage.removeItem(PROGRESS_PHOTOS_KEY);
        } catch {
          // Best-effort: the in-memory reset above already clears photos.
        }
        // Gauntlet DI-03 (Cycle 4 catch): custom barcodes are user-created
        // local-only data (storage key ascend_custom_barcodes, written by
        // store.ts:3667; the server table is never written by this client)
        // and live outside the store slices, so the builder cannot clear
        // them. Remove them here — the archive-first call above already
        // saved them (archive includes customBarcodes via buildFullBackup
        // extras), so the previous account's barcodes stay restorable via
        // Settings instead of leaking to the new account.
        try {
          if (typeof window !== 'undefined') localStorage.removeItem('ascend_custom_barcodes');
        } catch {
          // Best-effort: barcodes are a lookup aid, not a synced slice.
        }
        updates.prs = (remotePRs.data || []).map(prFromRemoteRow);
        updates.workouts = (remoteWorkouts.data || []).map(workoutFromRemoteRow);
        updates.meals = (remoteMeals.data || []).map((r: any) => ({
          id: r.id,
          name: r.name,
          date: r.date,
          foods: r.foods || [],
          ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
        }));
        // Re-audit DI-R1: adopted rows get the same one-per-date dedupe
        // as the merge path; superseded remote rows are tombstoned so a
        // later pull does not union them straight back in.
        const adoptedMetrics = dedupeBodyMetricsByDate(
          (remoteMetrics.data || []).map((r: any) => bodyMetricFromRemoteRow(r))
        );
        updates.bodyMetrics = adoptedMetrics.rows;
        if (adoptedMetrics.supersededIds.length > 0) {
          // P3-N3: only the NEW account's superseded rows are
          // tombstoned — the previous account's deletedBodyMetricIds
          // must not carry over (deterministic ids would eat the
          // new account's rows on later pulls/pushes).
          updates.deletedBodyMetricIds = [...new Set(adoptedMetrics.supersededIds)];
        }
        updates.plannedWorkouts = (remotePlans.data || []).map(planFromRemoteRow);
        // Retain the mapped remote rows for apply-time recompute (R2/R5).
        pullRemote.prs = updates.prs;
        pullRemote.workouts = updates.workouts;
        pullRemote.meals = updates.meals;
        pullRemote.bodyMetrics = updates.bodyMetrics;
        pullRemote.plannedWorkouts = updates.plannedWorkouts;
        needsLocalUpdate = true;
      } else {
        // Same account / guest migration: Merge remote cloud records into local store

        // Merge PRs / Workouts / Meals / Body Metrics — tombstone-aware
        // (QA4-001): the union merge must never resurrect a record the
        // user deleted locally, exactly like plans below.
        if (remotePRs.data && remotePRs.data.length > 0) {
          const remoteMapped = remotePRs.data.map(prFromRemoteRow);
          pullRemote.prs = remoteMapped;
          const { merged, changed } = mergeRemoteRecords(
            localState.prs || [],
            remoteMapped,
            localState.deletedPrIds || []
          );
          if (changed) {
            updates.prs = merged;
            needsLocalUpdate = true;
          }
        }

        if (remoteWorkouts.data && remoteWorkouts.data.length > 0) {
          const remoteMapped = remoteWorkouts.data.map(workoutFromRemoteRow);
          pullRemote.workouts = remoteMapped;
          const { merged, changed } = mergeRemoteRecords(
            localState.workouts || [],
            remoteMapped,
            localState.deletedWorkoutIds || []
          );
          if (changed) {
            updates.workouts = merged;
            needsLocalUpdate = true;
          }
        }

        if (remoteMeals.data && remoteMeals.data.length > 0) {
          const remoteMapped = remoteMeals.data.map((r: any) => ({
            id: r.id,
            name: r.name,
            date: r.date,
            foods: r.foods || [],
            ...(r.updated_at ? { updatedAt: r.updated_at } : {}),
          }));
          pullRemote.meals = remoteMapped;
          const { merged, changed } = mergeRemoteRecords(
            localState.meals || [],
            remoteMapped,
            localState.deletedMealIds || []
          );
          if (changed) {
            updates.meals = merged;
            needsLocalUpdate = true;
          }
        }

        if (remoteMetrics.data && remoteMetrics.data.length > 0) {
          const remoteMapped = remoteMetrics.data.map((r: any) => bodyMetricFromRemoteRow(r));
          pullRemote.bodyMetrics = remoteMapped;
          const { merged, changed } = mergeRemoteRecords(
            localState.bodyMetrics || [],
            remoteMapped,
            localState.deletedBodyMetricIds || []
          );
          // Re-audit DI-R1: restore the one-entry-per-date invariant the
          // id-keyed union can break (UNIQUE (user_id, date) in the DB);
          // superseded rows are tombstoned so they are never re-pushed.
          const deduped = dedupeBodyMetricsByDate(merged);
          if (deduped.supersededIds.length > 0) {
            updates.bodyMetrics = deduped.rows;
            updates.deletedBodyMetricIds = [
              ...new Set([...(localState.deletedBodyMetricIds || []), ...deduped.supersededIds]),
            ];
            needsLocalUpdate = true;
          } else if (changed) {
            updates.bodyMetrics = merged;
            needsLocalUpdate = true;
          }
        }

        // Merge Planned Workouts (Routines & Templates) — tombstone-aware:
        // a plan the user deleted locally is never resurrected by a stale
        // server copy.
        if (remotePlans.data && remotePlans.data.length > 0) {
          const remoteMapped = remotePlans.data.map(planFromRemoteRow);
          pullRemote.plannedWorkouts = remoteMapped;
          const { merged, changed } = mergeRemotePlans(
            localState.plannedWorkouts || [],
            remoteMapped,
            localState.deletedPlanIds || []
          );
          if (changed) {
            updates.plannedWorkouts = merged;
            needsLocalUpdate = true;
          }
        }
      }

      // Apply any pulled cloud data to local store
      // R2/R5: the merges above were computed from localState captured
      // BEFORE the network round-trip. A delete, edit, or add made
      // mid-sync must not be overwritten by those stale arrays, and a
      // cross-account replace must not resurrect locally tombstoned
      // rows. Recompute the collection slices against fresh state; the
      // profile update (if any) still applies as computed — its own
      // mid-sync race is a documented residual (R2b-profile).
      const freshState = useStore.getState();
      // S1/S2 (sync convergence): fold the server tombstone layer
      // into the recompute inputs. Per slice:
      // - local rows another device deleted — whose local stamp does
      //   not beat the tombstone — leave the merge base (this is what
      //   makes a deletion CONVERGE on this device);
      // - a STAMPED local tombstone a newer remote edit beats stops
      //   filtering, so the edit resurrects the record (S2);
      //   legacy unstamped tombstones keep the pre-convergence
      //   always-filter semantics;
      // - server tombstones join the filter set, so a record this
      //   device has never held is not adopted only to be deleted
      //   again next cycle.
      // serverTombstones === null (pre-migration) skips all of it:
      // the inputs below are then exactly the pre-convergence ones.
      const TOMBSTONE_TABLE_BY_SLICE: Record<PullSliceKey, TombstoneCollection> = {
        prs: 'personal_records',
        workouts: 'workouts',
        meals: 'meals',
        bodyMetrics: 'body_metrics',
        plannedWorkouts: 'planned_workouts',
      };
      const DELETED_KEY_BY_SLICE = {
        prs: 'deletedPrIds',
        workouts: 'deletedWorkoutIds',
        meals: 'deletedMealIds',
        bodyMetrics: 'deletedBodyMetricIds',
        plannedWorkouts: 'deletedPlanIds',
      } as const;
      const removedByServerTombstone: Partial<Record<PullSliceKey, StampedTombstone[]>> = {};
      const resurrectedLocalTombIds: Partial<Record<PullSliceKey, string[]>> = {};
      const resurrectedServerTombs: { collection: TombstoneCollection; id: string }[] = [];
      const sliceBase: Partial<Record<PullSliceKey, { id: string }[]>> = {};
      const buildSliceInput = (
        key: PullSliceKey,
      ): { local: { id: string }[]; tombstones: Iterable<string> } => {
        // P3-N3: on a cross-account switch the fresh rows and
        // local tombstones belong to the PREVIOUS account.
        // Filtering the new account's remote rows through them
        // ate deterministic-id rows (account 1 deleting the
        // template `plan_push_day` made account 2's Push Day
        // vanish until some later sync). Replace semantics take
        // the remote rows as-is; the NEW account's own server
        // tombstones still apply stamp-gated in the post-pass
        // below.
        if (isCrossAccountSwitch) {
          sliceBase[key] = [];
          return { local: [], tombstones: [] };
        }
        const freshRows = (freshState[key] || []) as unknown as { id: string; updatedAt?: string }[];
        const localTombIds = (freshState[DELETED_KEY_BY_SLICE[key]] ||
          []) as unknown as string[];
        sliceBase[key] = freshRows;
        if (!serverTombstones) return { local: freshRows, tombstones: localTombIds };
        const collection = TOMBSTONE_TABLE_BY_SLICE[key];
        const remoteTombs = serverTombstones.get(collection) || [];
        const applied = applyRemoteTombstones(freshRows, remoteTombs);
        sliceBase[key] = applied.kept;
        if (applied.removedIds.length > 0) {
          removedByServerTombstone[key] = remoteTombs.filter((t) =>
            applied.removedIds.includes(t.id),
          );
        }
        for (const id of applied.resurrectedIds) {
          resurrectedServerTombs.push({ collection, id });
        }
        const remoteStamps = new Map<string, string | null>();
        for (const row of (pullRemote[key] || []) as { id: string; updatedAt?: string }[]) {
          remoteStamps.set(row.id, row.updatedAt ?? null);
        }
        const localTombs = stampedTombstones(localTombIds, freshState.tombstoneStamps, collection);
        const stampedOnly = localTombs.filter((t) => t.deletedAt !== null);
        const { active, resurrectedIds } = effectiveTombstones(stampedOnly, remoteStamps);
        resurrectedLocalTombIds[key] = resurrectedIds;
        const activeIds = new Set(active.map((t) => t.id));
        const filterIds = new Set<string>([
          ...localTombIds.filter(
            (id) =>
              !stampedOnly.some((t) => t.id === id) || activeIds.has(id),
          ),
          ...remoteTombs.map((t) => t.id),
        ]);
        for (const id of applied.resurrectedIds) filterIds.delete(id);
        for (const id of resurrectedIds) filterIds.delete(id);
        return { local: applied.kept, tombstones: filterIds };
      };
      // Explicitly id-shaped: the recompute only relies on `.id` and
      // reference preservation, so the five differently-typed slices
      // share one input type instead of forcing a single record type.
      const freshInput: Record<PullSliceKey, { local: { id: string }[]; tombstones: Iterable<string> }> = {
        prs: buildSliceInput('prs'),
        workouts: buildSliceInput('workouts'),
        meals: buildSliceInput('meals'),
        bodyMetrics: buildSliceInput('bodyMetrics'),
        plannedWorkouts: buildSliceInput('plannedWorkouts'),
      };
      // FUNC-4 layer 2: remote rows without extras evidence inherit
      // the fresh local row's column-less fields (pain/hold flags,
      // run attribution, PR baseline/type, metric source) so a
      // tie/adopt replacement cannot strip them on this device.
      // Extras-bearing rows are authoritative and only lose their
      // marker. Cross-account: no preservation (previous account's
      // fields must never leak), markers still stripped.
      if (pullRemote.prs) {
        pullRemote.prs = preserveLocalOnlyFields(
          pullRemote.prs,
          isCrossAccountSwitch ? [] : ((freshState.prs || []) as unknown as Record<string, unknown>[]),
          PR_LOCAL_ONLY_FIELDS,
        );
      }
      if (pullRemote.workouts) {
        pullRemote.workouts = preserveLocalOnlyFields(
          pullRemote.workouts,
          isCrossAccountSwitch ? [] : ((freshState.workouts || []) as unknown as Record<string, unknown>[]),
          WORKOUT_LOCAL_ONLY_FIELDS,
        );
      }
      if (pullRemote.bodyMetrics) {
        pullRemote.bodyMetrics = preserveLocalOnlyFields(
          pullRemote.bodyMetrics,
          isCrossAccountSwitch ? [] : ((freshState.bodyMetrics || []) as unknown as Record<string, unknown>[]),
          BODY_METRIC_LOCAL_ONLY_FIELDS,
        );
      }
      const freshSlices = (() => {
        // F28: adopt remote edits only in the merge branch AND only
        // when the fresh local state is unchanged since the last
        // successful push (signature equality). Any local change since
        // that push — including a mid-sync edit — disables adoption
        // and falls through to R1/DI-08 newest-wins per row
        // (documented in recomputePullSlices): the newer stamp wins,
        // ties go remote, and the push gate below only uploads
        // strictly-newer rows. The profile is never adopted here; it
        // keeps its own LWW.
        const adoptRemoteChanges =
          !isCrossAccountSwitch &&
          shouldAdoptRemoteChanges(
            readLastPushedSignature(user.id),
            syncedStateSignature(
              syncedSliceFromState(freshState as unknown as Record<string, any>),
            ),
          );
        // §9: collect the local edits this recompute discards and
        // leave them in the conflict log (id + stamps) — the rule
        // destroys the loser's content by design, never silently.
        const pullConflicts: PullConflict[] = [];
        const slices = recomputePullSlices(
          freshInput,
          pullRemote,
          isCrossAccountSwitch,
          adoptRemoteChanges,
          undefined,
          (c) => pullConflicts.push(c),
        );
        recordSyncConflicts(pullConflicts, user.id);
        return slices;
      })();
      for (const key of Object.keys(pullRemote) as PullSliceKey[]) {
        if (key in freshSlices) {
          updates[key] = freshSlices[key];
        } else if (!isCrossAccountSwitch) {
          // Merge branch, recompute says nothing new: drop the stale
          // captured merge so it cannot overwrite a mid-sync change.
          delete updates[key];
        }
      }
      // Gauntlet DI-09: the profile is not a PullSliceKey, so the
      // recompute above never re-validated updates.profile — it was
      // built from the pre-round-trip capture. If the user edited
      // their profile mid-sync, the fresh local profile is now newer
      // than the remote row that update was built from: drop the
      // stale update (the push below carries the fresh edit up).
      if (
        updates.profile &&
        shouldDropStaleProfileUpdate({
          freshLocalUpdatedAt: freshState.profile?.updatedAt,
          remoteUpdatedAt: pulledRemoteProfileUpdatedAt,
          isCrossAccountSwitch,
        })
      ) {
        delete updates.profile;
      }
      // §1 generation guard: the pull has landed; before ANY of it
      // is applied (store writes, baseline settles, the push), a
      // session torn down mid-flight discards the whole run.
      if (gen !== this.generation) return;
      // F-11/P3-N1: coach-blocks merge, decided HERE against the
      // fresh state (not the pre-round-trip capture), so a block
      // approved or proposed mid-sync is never overwritten by the
      // pull. Per-slice merge (mergeCoachBlocksState) replaces the
      // whole-document gate: fields only one side changed both
      // survive. On a cross-account switch this overrides the
      // reset's initial coachBlocks with the new account's row.
      if (remoteCoachBlocksState) {
        const cbMeta = readCoachBlocksSyncMeta(user.id);
        const cbLocal = isCrossAccountSwitch
          ? getInitialCoachBlocksState()
          : freshState.coachBlocks;
        const cbMerged = mergeCoachBlocksState({
          local: cbLocal,
          remote: remoteCoachBlocksState,
          remotePayload: remoteCoachBlocks?.data?.payload,
          remoteUpdatedAt: remoteCoachBlocksUpdatedAt,
          meta: cbMeta,
          isCrossAccountSwitch,
        });
        if (!isCrossAccountSwitch) recordSliceDiscards(cbMerged.discarded, user.id);
        if (
          coachBlocksSignature(cbMerged.state) !== coachBlocksSignature(cbLocal)
        ) {
          updates.coachBlocks = cbMerged.state;
        }
        // Settle BEFORE the setState below applies the merge, so
        // the engine's own subscription does not read it as a
        // local edit. Baselines advance only where merged agrees
        // with remote (settledMetaAfterMerge).
        writeCoachBlocksSyncMeta(
          settledMetaAfterMerge({
            meta: isCrossAccountSwitch ? null : cbMeta,
            keys: COACH_BLOCKS_SLICE_KEYS,
            merged: cbMerged,
            remote: cbMerged.remoteSlices,
            remoteUpdatedAt: remoteCoachBlocksUpdatedAt,
            wholeSignature: coachBlocksSignature(cbMerged.state),
            remoteWholeSignature: coachBlocksSignature(remoteCoachBlocksState),
            nowIso: new Date().toISOString(),
          }),
          user.id,
        );
      } else if (isCrossAccountSwitch) {
        // No coach_blocks row for the new account: settle its
        // baseline to the reset slate so a stale baseline from a
        // previous session of this account cannot arbitrate
        // against the reset state on the next cycle.
        const initial = getInitialCoachBlocksState();
        writeCoachBlocksSyncMeta(
          settledMetaAfterPush({
            keys: COACH_BLOCKS_SLICE_KEYS,
            merged: {
              slices: initial as unknown as Record<string, unknown>,
              stamps: {},
            },
            wholeSignature: coachBlocksSignature(initial),
            remoteStamp: null,
          }),
          user.id,
        );
      }
      // FUNC-8/P3-N1: user_state per-slice merge, decided against
      // fresh state. Water on this phone + a check-in on the
      // other both survive (mergeUserStateSlices); the old
      // whole-document gate destroyed one side entirely. On
      // cross-account switch the merged slices override the reset
      // slate with the new account's own document; slices
      // absent/sanitized-away keep reset values.
      if (remoteUserStateRowExists) {
        const usMeta = readUserStateSyncMeta(user.id);
        const freshRecord = freshState as unknown as Record<string, unknown>;
        const usLocal = isCrossAccountSwitch
          ? (buildFreshHistoryState() as Record<string, unknown>)
          : freshRecord;
        const usMerged = mergeUserStateSlices({
          local: usLocal,
          remotePayload: remoteUserStatePayload,
          remoteUpdatedAt: remoteUserStateUpdatedAt,
          meta: usMeta,
          isCrossAccountSwitch,
        });
        if (usMerged) {
          if (!isCrossAccountSwitch) recordSliceDiscards(usMerged.discarded, user.id);
          for (const key of USER_STATE_SLICE_KEYS) {
            if (
              sliceSignature(usMerged.slices[key] ?? null) !==
              sliceSignature(usLocal[key] ?? null)
            ) {
              updates[key] = usMerged.slices[key];
            }
          }
          // Settle before setState so the subscription does not
          // read the merge as a local edit; baselines advance
          // only where merged agrees with remote.
          writeUserStateSyncMeta(
            settledMetaAfterMerge({
              meta: isCrossAccountSwitch ? null : usMeta,
              keys: USER_STATE_SLICE_KEYS,
              merged: usMerged,
              remote: usMerged.remoteSlices,
              remoteUpdatedAt: remoteUserStateUpdatedAt,
              wholeSignature: userStateSignature({
                ...usLocal,
                ...usMerged.slices,
              }),
              remoteWholeSignature: userStateSignature({
                ...usLocal,
                ...usMerged.remoteSlices,
              }),
              nowIso: new Date().toISOString(),
            }),
            user.id,
          );
        }
        // REL-15: merge remote tombstone stamps on EVERY pull,
        // whichever way the slice gate went — keep-local must not
        // discard a newer delete stamp from another device, and
        // adopt must not overwrite a newer local one. On a
        // cross-account switch the base is empty: the previous
        // account's stamps never leak into the new account.
        const remoteStamps = tombstoneStampsFromPayload(remoteUserStatePayload);
        if (Object.keys(remoteStamps).length > 0) {
          const baseStamps = isCrossAccountSwitch
            ? {}
            : ((updates.tombstoneStamps ?? freshState.tombstoneStamps ?? {}) as Record<string, string>);
          const mergedStamps = mergeTombstoneStamps(baseStamps, remoteStamps);
          if (
            JSON.stringify(mergedStamps) !== JSON.stringify(baseStamps)
          ) {
            updates.tombstoneStamps = mergedStamps;
          }
        }
      } else if (isCrossAccountSwitch) {
        // No user_state row for the new account: settle its
        // baseline to the reset slate (see coach_blocks above).
        const fresh = buildFreshHistoryState() as Record<string, unknown>;
        writeUserStateSyncMeta(
          settledMetaAfterPush({
            keys: USER_STATE_SLICE_KEYS,
            merged: { slices: fresh, stamps: {} },
            wholeSignature: userStateSignature(fresh),
            remoteStamp: null,
          }),
          user.id,
        );
      }
      // S1/S2 post-pass: apply the server tombstone layer to the
      // slices the recompute actually produced (some of its branches
      // merge from the pre-round-trip capture, which never saw the
      // tombstones), and fold the bookkeeping into the same setState:
      // records removed by a server tombstone are recorded as LOCAL
      // tombstones (stamped with the server deleted_at) so the
      // deletion sticks across pulls, and local tombstones a newer
      // remote edit beat are dropped with their stamps. A
      // cross-account switch gets only the row filtering — its
      // tombstone arrays belong to the previous account's lifecycle.
      if (serverTombstones) {
        for (const key of Object.keys(TOMBSTONE_TABLE_BY_SLICE) as PullSliceKey[]) {
          const collection = TOMBSTONE_TABLE_BY_SLICE[key];
          const remoteTombs = serverTombstones.get(collection) || [];
          if (remoteTombs.length > 0 && Array.isArray(updates[key])) {
            const applied = applyRemoteTombstones(updates[key], remoteTombs);
            if (applied.removedIds.length > 0) updates[key] = applied.kept;
            for (const id of applied.resurrectedIds) {
              resurrectedServerTombs.push({ collection, id });
            }
          }
          if (isCrossAccountSwitch) continue;
          const removed = removedByServerTombstone[key] || [];
          const resurrected = resurrectedLocalTombIds[key] || [];
          if (removed.length === 0 && resurrected.length === 0) continue;
          const deletedKey = DELETED_KEY_BY_SLICE[key];
          if (!Array.isArray(updates[key]) && removed.length > 0) {
            // Merge branch, recompute reported no change — but a
            // server tombstone removed rows from the base, and that
            // removal IS the change to apply.
            updates[key] = sliceBase[key];
          }
          const currentDeleted = (updates[deletedKey] ??
            freshState[deletedKey] ??
            []) as unknown as string[];
          let nextDeleted = currentDeleted.filter((id) => !resurrected.includes(id));
          for (const tomb of removed) {
            if (!nextDeleted.includes(tomb.id)) nextDeleted = [...nextDeleted, tomb.id];
          }
          updates[deletedKey] = nextDeleted;
          let stamps = (updates.tombstoneStamps ??
            freshState.tombstoneStamps ??
            {}) as Record<string, string>;
          if (resurrected.length > 0) {
            stamps = clearTombstoneStamps(stamps, collection, resurrected);
          }
          if (removed.length > 0) {
            stamps = { ...stamps };
            for (const tomb of removed) {
              if (!tomb.deletedAt) continue;
              // REL-15: keep the newest stamp for the key — a merged
              // cross-device stamp may be newer than the server row.
              const key = tombstoneStampKey(collection, tomb.id);
              const existing = stamps[key];
              // P3-C3: a far-future local stamp must not block the
              // credible server stamp from being recorded.
              const tombMs = parseEditStamp(tomb.deletedAt);
              const existingMs = parseEditStamp(existing);
              if (tombMs !== null && (existingMs === null || tombMs > existingMs)) {
                stamps[key] = tomb.deletedAt;
              }
            }
          }
          updates.tombstoneStamps = stamps;
        }
      }
      // Defect 3 (D-F1): macro goals are device-local — the pull has
      // no server source for them, and a keep-data logout nulled them
      // (buildFreshHistoryState). Re-apply them from that logout's
      // archive when this user has none locally and none were pulled,
      // so sign-out → sign-in on this device never loses them. The
      // archive is user-checked inside macroGoalsFromArchive; an
      // existing local value is never overwritten. (See the helper's
      // comment block for the full mechanism.)
      if (!updates.macroGoals && !freshState.macroGoals) {
        // §12: iterate the shared generation list (newest first) —
        // the same current-then-previous order the old two-key ??
        // chain had, now over one read path for every format.
        let restored: MacroGoals | null = null;
        for (const generation of readArchiveGenerations()) {
          restored = macroGoalsFromArchive(generation, user.id);
          if (restored) break;
        }
        if (restored) updates.macroGoals = restored;
      }
      // P4-K1S: minor/unknown-age enforcement on the effective
      // profile+goals pair before anything lands (see helper).
      enforcePulledMacroGoals(updates, freshState as Record<string, any>);
      // The captured needsLocalUpdate reflects pre-round-trip state;
      // the only thing that matters now is whether updates still has keys.
      needsLocalUpdate = Object.keys(updates).length > 0;
      if (needsLocalUpdate) {
        useStore.setState(updates);
      }
      // S2: clear the server tombstones newer local/remote edits beat,
      // so the resurrected records are not re-deleted by later pulls.
      if (resurrectedServerTombs.length > 0) {
        await this.clearSyncTombstones(user.id, resurrectedServerTombs, gen);
      }

      // 4. Push Local -> Cloud (Initial Migration or Incremental Updates)
      if (!isCrossAccountSwitch) {
        await this.pushLocalData(user.id, gen);
      }

      // §1: a sign-out during the push discards the success too.
      if (gen !== this.generation) return;
      this.markSyncSucceeded();
     } catch (err: any) {
      if (gen !== this.generation) return;
      console.error('Supabase sync error:', err);
      this.recordSyncFailure(err);
    }
    };

    await sync();
  }

  /**
   * R1/DI-08 push gate — fetch one table's remote (id, updated_at)
   * stamps for this user. Returns null on ANY fetch failure: the
   * caller then skips that table's upserts and records an error, so
   * a failed stamp read can never degrade to an ungated overwrite
   * (fail-safe, never fail-open to last-push-wins).
   */
  private async fetchRemoteStamps(
    table: string,
    column: string,
    value: string,
  ): Promise<Map<string, string | null> | null> {
    try {
      const supabase = getSupabase();
      if (!supabase) return null;
      // DI2-1: paged — a truncated stamp map reads past-cap rows as
      // absent and disarms the newest-wins gate for them.
      const { data, error } = await fetchAllUserRowsPaged(supabase, table, 'id,updated_at', column, value);
      if (error) return null;
      const stamps = new Map<string, string | null>();
      for (const row of data || []) {
        stamps.set((row as any).id as string, ((row as any).updated_at as string | null) ?? null);
      }
      return stamps;
    } catch {
      return null;
    }
  }

  /**
   * D-Q2-1: fetch the remote body_metrics rows (id, date, updated_at)
   * for the date-aware push plan. Same fail-safe contract as
   * fetchRemoteStamps: null on ANY failure, and the caller then
   * skips the table's upserts and records an error rather than
   * pushing ungated.
   */
  private async fetchRemoteBodyMetricRows(
    userId: string,
  ): Promise<RemoteBodyMetricRow[] | null> {
    try {
      const supabase = getSupabase();
      if (!supabase) return null;
      const { data, error } = await fetchAllUserRowsPaged(
        supabase,
        'body_metrics',
        'id,date,updated_at',
        'user_id',
        userId,
      );
      if (error) return null;
      return (data || []).map((r: any) => ({
        id: r.id as string,
        date: r.date as string,
        updated_at: (r.updated_at as string | null) ?? null,
      }));
    } catch {
      return null;
    }
  }

  /**
   * S1/S2: read the server tombstone layer (deletions made on other
   * devices, stamped), grouped by collection. Returns null ONLY
   * when the layer is unavailable — pre-migration the
   * sync_tombstones table does not exist yet (missing-table codes)
   * — and consumers treat null as "fall back to the
   * pre-convergence behaviour".
   *
   * FUNC-35: any OTHER failure THROWS, aborting the cycle. The old
   * any-error-is-unavailable rule meant a transient failure read
   * as pre-migration: deletes pruned locally without a server
   * record and other devices resurrected the records. Aborting
   * keeps local tombstones for the backoff retry instead.
   */
  private async fetchSyncTombstones(
    userId: string,
  ): Promise<Map<TombstoneCollection, StampedTombstone[]> | null> {
    const supabase = getSupabase();
    if (!supabase) return null;
    const { data, error } = await fetchSyncTombstoneRows(supabase, userId);
    if (error) {
      if (isMissingTableError(error)) return null;
      const failure: Error & { cause?: unknown } = new Error(
        `Sync tombstone read failed: ${(error as { message?: string })?.message || 'unknown error'}`,
      );
      failure.cause = error;
      throw failure;
    }
    if (!data) {
      throw new Error('Sync tombstone read returned no data');
    }
    const byCollection = new Map<TombstoneCollection, StampedTombstone[]>();
    for (const row of data) {
      const list = byCollection.get(row.collection) || [];
      list.push({ id: row.recordId, deletedAt: row.deletedAt });
      byCollection.set(row.collection, list);
    }
    return byCollection;
  }

  /**
   * S1: record deletions in the server tombstone layer so other
   * devices learn of them (best-effort; false = not recorded, the
   * caller keeps its local tombstones and retries next push).
   * FUNC-85: deleted_at is OMITTED so the DB default now() stamps
   * it server-side — the device clock (skewed clocks included)
   * never orders deletions against edits. On conflict-update the
   * original server stamp stands.
   */
  private async recordSyncTombstones(
    userId: string,
    collection: TombstoneCollection,
    tombs: StampedTombstone[],
    gen?: number,
  ): Promise<boolean> {
    try {
      if (tombs.length === 0) return true;
      const supabase = getSupabase();
      if (!supabase) return false;
      const rows = tombs.map((t) => ({
        user_id: userId,
        collection,
        record_id: t.id,
      }));
      // FUNC-9: bounded statements, same chunk discipline as pushes.
      for (let i = 0; i < rows.length; i += PUSH_CHUNK_SIZE) {
        // FUNC-34: no server writes after session teardown.
        if (this.isStaleGeneration(gen)) return false;
        const { error } = await supabase
          .from('sync_tombstones')
          .upsert(rows.slice(i, i + PUSH_CHUNK_SIZE), {
            onConflict: 'user_id,collection,record_id',
          });
        if (error) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * S2: clear server tombstones a strictly newer edit has beaten, so
   * the resurrected record is not re-deleted by the next pull on any
   * device (best-effort; a leftover tombstone loses to the same edit
   * again on every pull, so a failed clear self-heals).
   */
  private async clearSyncTombstones(
    userId: string,
    entries: { collection: TombstoneCollection; id: string }[],
    gen?: number,
  ): Promise<void> {
    try {
      if (entries.length === 0) return;
      const supabase = getSupabase();
      if (!supabase) return;
      const byCollection = new Map<TombstoneCollection, string[]>();
      for (const entry of entries) {
        const list = byCollection.get(entry.collection) || [];
        list.push(entry.id);
        byCollection.set(entry.collection, list);
      }
      for (const [collection, ids] of byCollection) {
        for (let i = 0; i < ids.length; i += PUSH_CHUNK_SIZE) {
          if (this.isStaleGeneration(gen)) return;
          await supabase
            .from('sync_tombstones')
            .delete()
            .eq('user_id', userId)
            .eq('collection', collection)
            .in('record_id', ids.slice(i, i + PUSH_CHUNK_SIZE));
        }
      }
    } catch {
      // Best-effort — see the doc comment.
    }
  }

  /**
   * Defect 2 + FUNC-1/FUNC-9: shared row-batch push with
   * permanent-failure isolation, bounded batches and a
   * migration-tolerant conflict target.
   *
   * - Dedupe by id (last wins) before anything reaches Postgres: a
   *   duplicate id inside one upsert is a 21000 cardinality
   *   violation that aborted the whole statement (FUNC-9).
   * - Chunk at PUSH_CHUNK_SIZE rows. A statement-timeout (57014)
   *   or payload-too-large (413) on a chunk splits it in half and
   *   retries recursively instead of retrying the identical
   *   oversized batch forever (FUNC-9).
   * - Conflict target: callers pass 'user_id,id' (the composite PK
   *   from migration 2026121501). Pre-migration that target has no
   *   matching unique constraint and PostgREST answers 42P10 —
   *   retry once with the legacy 'id' target so the app keeps
   *   working before the owner runs the migration, and remember
   *   the working target per table for the session. The reverse
   *   direction is handled too (a session that learned 'id' before
   *   the migration landed retries 'user_id,id' on 42P10).
   * - On a missing-column error with a `bareVariant`, retries bare
   *   (the DI-02 / LOOP-2 pre-migration tolerance — never a mask
   *   for other errors).
   * - A PERMANENT batch rejection fans out to per-row upserts:
   *   Postgres aborts the whole statement on one bad row, and
   *   quarantining the healthy rows along with the poison row
   *   would be exactly the F29 failure mode this defect removes.
   * - A TRANSIENT error (network / 5xx / no deterministic code) is
   *   reported as-is and the caller keeps the classic whole-cycle
   *   error behavior — no fan-out, no quarantine.
   */
  private async pushRowBatch(opts: {
    table: string;
    payloads: any[];
    onConflict?: string;
    bareVariant?: (rows: any[]) => any[];
    bareNote?: string;
    /** FUNC-34: session generation; stale = stop writing. */
    gen?: number;
  }): Promise<{ okIds: string[]; permanentFailures: { id: string; error: unknown; stamp: string | null }[]; transientError: unknown }> {
    const outcome = {
      okIds: [] as string[],
      permanentFailures: [] as { id: string; error: unknown; stamp: string | null }[],
      transientError: null as unknown,
    };
    const supabase = getSupabase();
    if (!supabase || opts.payloads.length === 0) return outcome;

    // FUNC-9: dedupe by id, last wins (the freshest local copy).
    const byId = new Map<string, any>();
    for (const row of opts.payloads) byId.set(row.id as string, row);
    const rows = [...byId.values()];

    const upsertOnce = async (
      chunk: any[],
      onConflict: string | undefined,
    ): Promise<{ error: any }> => {
      let res = await supabase
        .from(opts.table)
        .upsert(chunk, onConflict ? { onConflict } : undefined);
      if (res.error && opts.bareVariant && isMissingColumnError(res.error)) {
        if (opts.bareNote) console.warn(opts.bareNote);
        res = await supabase
          .from(opts.table)
          .upsert(opts.bareVariant(chunk), onConflict ? { onConflict } : undefined);
      }
      return res;
    };

    const upsertChunk = async (chunk: any[]): Promise<{ error: any }> => {
      // The learned target only substitutes within the
      // interchangeable pair ('id' <-> 'user_id,id'). A distinct
      // target like body_metrics' 'user_id,date' is never
      // overridden by what another batch learned for the table.
      const interchangeable =
        opts.onConflict === 'id' || opts.onConflict === 'user_id,id';
      const preferred = interchangeable
        ? (learnedConflictTarget.get(opts.table) ?? opts.onConflict)
        : opts.onConflict;
      let res = await upsertOnce(chunk, preferred);
      if (res.error && isMissingConflictTargetError(res.error)) {
        const alternate =
          preferred === 'user_id,id'
            ? 'id'
            : preferred === 'id'
              ? 'user_id,id'
              : undefined;
        if (alternate) {
          const retry = await upsertOnce(chunk, alternate);
          if (!retry.error || !isMissingConflictTargetError(retry.error)) {
            // The alternate target exists on this deployment —
            // remember it so later batches skip the failed probe.
            learnedConflictTarget.set(opts.table, alternate);
            res = retry;
          }
        }
      } else if (!res.error && preferred) {
        learnedConflictTarget.set(opts.table, preferred);
      }
      return res;
    };

    const pushChunk = async (chunk: any[]): Promise<void> => {
      if (this.isStaleGeneration(opts.gen)) return;
      const { error } = await upsertChunk(chunk);
      if (!error) {
        outcome.okIds.push(...chunk.map((r) => r.id as string));
        return;
      }
      // FUNC-9: an oversized/slow statement splits and retries
      // smaller; a single row that still times out is transient.
      if (isOversizedBatchError(error) && chunk.length > 1) {
        const mid = Math.ceil(chunk.length / 2);
        await pushChunk(chunk.slice(0, mid));
        await pushChunk(chunk.slice(mid));
        return;
      }
      // §7: a schema error that survived the bare retry is
      // table-level — fail the cycle, never fan out or quarantine.
      if (isSchemaPushError(error) || !isPermanentRowError(error)) {
        if (!outcome.transientError) outcome.transientError = error;
        return;
      }
      for (const row of chunk) {
        if (this.isStaleGeneration(opts.gen)) return;
        const res = await upsertChunk([row]);
        if (!res.error) outcome.okIds.push(row.id as string);
        else if (isSchemaPushError(res.error)) {
          if (!outcome.transientError) outcome.transientError = res.error;
        } else if (isPermanentRowError(res.error)) {
          outcome.permanentFailures.push({
            id: row.id as string,
            error: res.error,
            // §7: the stamp of the payload the server rejected.
            stamp:
              typeof (row as { updated_at?: unknown }).updated_at === 'string'
                ? ((row as { updated_at: string }).updated_at as string)
                : typeof (row as { updatedAt?: unknown }).updatedAt === 'string'
                  ? ((row as { updatedAt: string }).updatedAt as string)
                  : null,
          });
        } else if (!outcome.transientError) outcome.transientError = res.error;
      }
    };

    for (let i = 0; i < rows.length; i += PUSH_CHUNK_SIZE) {
      if (this.isStaleGeneration(opts.gen)) break;
      await pushChunk(rows.slice(i, i + PUSH_CHUNK_SIZE));
    }
    return outcome;
  }

  /**
   * Defect 2: fold a pushRowBatch outcome into the quarantine store and
   * the cycle's error record. Landed rows are released; permanent
   * failures are quarantined (never recorded as cycle errors — the
   * cycle is 'synced' with them noted); a transient error goes through
   * `record` exactly as before (F29 → error state + R6 backoff).
   */
  private applyPushOutcome(
    userId: string,
    collection: SyncQuarantineCollection,
    outcome: { okIds: string[]; permanentFailures: { id: string; error: unknown; stamp: string | null }[]; transientError: unknown },
    record: (e: { message?: string } | null | undefined) => void,
    gen?: number,
  ): void {
    // FUNC-34: quarantine bookkeeping is a local write — not after teardown.
    if (this.isStaleGeneration(gen)) return;
    if (outcome.okIds.length > 0) releaseSyncQuarantine(userId, collection, outcome.okIds);
    for (const failure of outcome.permanentFailures) {
      const e = failure.error as { code?: unknown } | null;
      quarantineSyncRow(userId, {
        collection,
        rowId: failure.id,
        // §7: payload stamp + error class only — never the raw
        // server message (it carries schema details and is not the
        // user's business in Settings).
        stamp: failure.stamp,
        code: typeof e?.code === 'string' ? e.code : null,
        errorClass: syncErrorClass(failure.error),
        quarantinedAt: new Date().toISOString(),
      });
      console.warn(
        `[sync] quarantined ${collection} row ${failure.id} (${typeof e?.code === 'string' ? e.code : 'permanent'}): permanently rejected by the server; excluded from future pushes until edited`,
      );
    }
    if (outcome.transientError) record(outcome.transientError as { message?: string });
  }

  /**
   * Defect 2: drop quarantined rows from a push candidate list. A row
   * whose stamp changed since quarantine (the user edited it) is let
   * through for one retry; entries whose local row is gone are pruned
   * (deletion → the tombstone flow owns the server copy).
   */
  private applyQuarantineFilter<T extends { id: string; updatedAt?: unknown }>(
    userId: string,
    collection: SyncQuarantineCollection,
    candidates: T[],
    liveRowIds: Set<string>,
  ): T[] {
    pruneSyncQuarantine(userId, collection, liveRowIds);
    const quarantined = new Map(
      readSyncQuarantine(userId)
        .filter((q) => q.collection === collection)
        .map((q) => [q.rowId, q] as const),
    );
    if (quarantined.size === 0) return candidates;
    return candidates.filter((row) => {
      const entry = quarantined.get(row.id);
      if (!entry) return true;
      const stamp = typeof row.updatedAt === 'string' ? row.updatedAt : null;
      // §7: release only on a CONCRETE, changed stamp (an edit). A
      // stamp-less row stays quarantined — with payload stamps on the
      // entries, "null !== entry.stamp" would otherwise retry it (and
      // re-quarantine it under a fresh generated stamp) every cycle.
      return stamp !== null && stamp !== entry.stamp;
    });
  }

  /**
   * FUNC-37: singleton steps (profile / coach_blocks / user_state)
   * had no quarantine — a permanent rejection (e.g. bodyweight
   * numeric overflow) failed every cycle forever, holding the
   * error banner up and masking real failures. Same classification
   * as row quarantine: permanent + non-schema errors quarantine
   * under (collection, userId, stamp); the step is skipped while
   * the stamp is unchanged and retried once the user edits (stamp
   * moves). Returns true when the error was quarantined (caller
   * must NOT record it as a cycle failure).
   */
  /**
   * Batch 17 P4-N1C: compare-and-swap-ish guard for singleton
   * pushes. The push merges against a row read moments earlier;
   * two phones pushing in the same window meant the second
   * upsert overwrote the first's different-slice edit
   * whole-document. Before upserting, re-read the row stamp:
   *  - 'unchanged': nobody pushed since our merge read — upsert.
   *  - 'changed': re-merge against the fresh row (bounded
   *    retries in the caller) instead of overwriting it.
   *  - 'unknown': the re-read failed — do NOT overwrite blind;
   *    the caller settles partial and the next cycle retries.
   *    (Missing-table reads as 'unchanged' so the upsert gets
   *    its existing silent pre-migration handling.)
   * Honest limit: a race between this re-read and the upsert
   * itself remains possible — the window shrinks from
   * read→merge→apply→upsert to one round trip; a true CAS
   * needs a server-side conditional update (RPC/migration).
   */
  private async recheckSingletonStamp(
    supabase: any,
    table: 'coach_blocks' | 'user_state',
    userId: string,
    expectedStamp: string | null,
  ): Promise<'unchanged' | 'changed' | 'unknown'> {
    try {
      const { data, error } = await supabase
        .from(table)
        .select('updated_at')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) {
        return isMissingCoachBlocksTable(error) ? 'unchanged' : 'unknown';
      }
      const current =
        typeof data?.updated_at === 'string' ? data.updated_at : null;
      // A row appearing where none existed is also a change.
      return current === expectedStamp ? 'unchanged' : 'changed';
    } catch {
      return 'unknown';
    }
  }

  private isSingletonQuarantined(
    userId: string,
    collection: SyncQuarantineCollection,
    stamp: string | null,
  ): boolean {
    const entry = readSyncQuarantine(userId).find(
      (q) => q.collection === collection && q.rowId === userId,
    );
    return !!entry && entry.stamp === stamp;
  }

  private quarantineSingletonError(
    userId: string,
    collection: SyncQuarantineCollection,
    stamp: string | null,
    error: unknown,
  ): boolean {
    if (!error || isSchemaPushError(error) || !isPermanentRowError(error)) {
      return false;
    }
    const e = error as { code?: unknown };
    quarantineSyncRow(userId, {
      collection,
      rowId: userId,
      stamp,
      code: typeof e?.code === 'string' ? e.code : null,
      errorClass: syncErrorClass(error),
      quarantinedAt: new Date().toISOString(),
    });
    console.warn(
      `[sync] quarantined ${collection} singleton (${typeof e?.code === 'string' ? e.code : 'permanent'}): permanently rejected by the server; excluded from future pushes until edited`,
    );
    return true;
  }

  private async pushLocalData(userId: string, gen?: number) {
    // FUNC-34: a push from a torn-down session writes nothing.
    if (this.isStaleGeneration(gen)) return;
    const supabase = getSupabase();
    if (!supabase) return;

    // FUNC-10: defensive leader check — every caller is guarded,
    // but the push itself is the destructive operation.
    if (this.isFollowerTab()) return;

    // S4: while a merge choice is pending for this user, no push may
    // run — the debounced push path (syncPush) bypasses the
    // triggerSyncNow gate, and pushing now would silently merge the
    // guest data the user has not yet decided about.
    if (this.pendingMergeChoiceFor && this.pendingMergeChoiceFor === userId) return;

    const state = useStore.getState();

    // Phase 1.4 (§5/§27): the push NEVER runs over a cross-account
    // profile. The debounced path reaches here without a pull, and
    // pushing would re-home the other account's rows under this
    // session's uid. A full sync classifies first (its pull archives
    // + replaces), after which this guard passes again.
    if (isCrossAccountProfile(state.profile, userId)) return;

    // S1/S2: the server tombstone layer, read once per push. null =
    // unavailable (pre-migration) → every consumer below falls back
    // to the pre-convergence behaviour. Rows another device deleted
    // (server tombstone beats the local stamp) are invisible to the
    // push — re-uploading them was the S1 resurrection path; the
    // pull removes them locally.
    const serverTombstones = await this.fetchSyncTombstones(userId);
    if (this.isStaleGeneration(gen)) return;
    const visibleRows = <T extends { id: string; updatedAt?: string }>(
      rows: T[],
      collection: TombstoneCollection,
    ): T[] =>
      serverTombstones
        ? filterOutServerDeleted(rows, serverTombstones.get(collection) || [])
        : rows;

    // F29 (audit): upsert errors used to be swallowed (the calls below
    // never inspected `{ error }`), yet syncPush reported 'synced'
    // regardless. Record the first failure across all steps, attempt
    // every step anyway, and throw at the end so both callers report
    // 'error' instead of a false 'synced'. Deletion propagation (step 7)
    // is deliberately excluded: it is best-effort by design and keeps
    // its tombstones for retry on the next push.
    // Defect 2 carve-out: PERMANENT per-row rejections are quarantined
    // by applyPushOutcome instead of recorded here — only transient
    // failures (and the non-row-batched profile/coach-blocks steps)
    // can still fail the cycle.
    // Mutable holder (not a plain `let`): TS narrows a captured `let`
    // to its initializer type across the awaits below, which would make
    // the final check see `never`. A property read is re-evaluated.
    const firstError: { current: { message?: string } | null } = { current: null };
    const record = (e: { message?: string } | null | undefined) => {
      if (e && !firstError.current) firstError.current = e;
    };

    // R1/DI-08 push gate (applies to every upsert below): before
    // upserting a collection, fetch remote (id, updated_at) and
    // upsert ONLY rows whose local stamp is strictly newer than
    // remote, or rows absent remotely. Rows where remote is newer —
    // or where either stamp is missing/unparseable — are SKIPPED,
    // never overwritten. A stamp-fetch failure skips that table and
    // records an error (fail-safe); it never falls back to ungated
    // upserts. Skips are silent, not errors: the rule working as
    // designed must not report 'error' on every sync.
    //
    // DELETIONS (S1/S2, sync convergence): explicit deletions ARE
    // stamp-gated now — propagateAllDeletions resolves each tombstone
    // against the remote row's stamp (newer wins) and records the
    // deletion in the server tombstone layer before the local
    // tombstone may prune, so deletions converge across devices.
    // Until the 2026110501 migration runs, the layer reads as
    // unavailable and propagation keeps the pre-convergence
    // semantics exactly.
    //
    // RESIDUAL DI-08.5 (clock skew): "newest" is judged by device
    // clocks; skewed clocks can pick the wrong winner. Server-side
    // stamping would need a DB migration and is out of scope.

    // 1. Profile — gated like every other collection (the old code
    // preserved the local stamp but upserted unconditionally, so a
    // push-only sync still overwrote a newer remote profile). The
    // pull's profile LWW stays as the complementary half: when remote
    // is newer, the pull rebuilds local from remote first, so a
    // skipped profile push is a no-op, not a divergence.
    if (
      state.profile &&
      // FUNC-37: a permanently-rejected profile at this stamp is
      // quarantined — skip silently until the user edits it.
      !this.isSingletonQuarantined(userId, 'profiles', state.profile.updatedAt ?? null)
    ) {
      const profileStamps = await this.fetchRemoteStamps('profiles', 'id', userId);
      if (profileStamps === null) {
        record({ message: 'Could not read remote profile stamp; profile push skipped' });
      } else if (shouldPushRow(state.profile.updatedAt, profileStamps.get(userId))) {
        const profileRow = {
          id: userId,
          name: state.profile.name,
          gender: state.profile.gender,
          bodyweight_kg: state.profile.bodyweightKg,
          bodyweight_lbs: state.profile.bodyweightLbs,
          height_cm: state.profile.heightCm || null,
          unit: state.profile.unit,
          goals: state.profile.goals || ['build_muscle'],
          diet_preference: state.profile.dietPreference || 'non_vegetarian',
          // Carry the local last-edit stamp up (QA4A-001): writing "now"
          // here would make the server row look newer than any offline
          // edit made since, and the next pull would clobber it.
          updated_at: state.profile.updatedAt || new Date().toISOString(),
        };
        // Gauntlet R11: the avatar rides along in avatar_url. On
        // deployments where the column does not exist yet (migration
        // 20261029_profiles_avatar_url.sql not applied), retry
        // without it so the profile push itself never breaks — the
        // DI-02 missing-column tolerance pattern.
        // FUNC-8: date_of_birth + user_mode ride the same pattern
        // (migration 2026121501). DOB was device-local only, so a
        // new phone restored with blank DOB and macro goals clamped
        // to maintenance. Pre-migration the bare retry strips all
        // three optional columns; post-migration they sync.
        if (this.isStaleGeneration(gen)) return;
        let { error: profileError } = await supabase.from('profiles').upsert({
          ...profileRow,
          avatar_url: state.profile.avatar ?? null,
          date_of_birth: state.profile.dateOfBirth ?? null,
          user_mode: state.profile.userMode ?? null,
          // P4-P1S: provenance rides with the diet; the bare
          // retry strips it pre-migration like the columns above.
          diet_preference_source: resolveDietProvenance(
            state.profile.dietPreference,
            state.profile.dietPreferenceSource,
          ).dietPreferenceSource,
        });
        if (profileError && isMissingColumnError(profileError)) {
          ({ error: profileError } = await supabase.from('profiles').upsert(profileRow));
        }
        // FUNC-37: permanent profile rejections quarantine instead
        // of failing every cycle; success releases any entry.
        if (!profileError) {
          releaseSyncQuarantine(userId, 'profiles', [userId]);
        } else if (
          !this.quarantineSingletonError(
            userId,
            'profiles',
            state.profile.updatedAt ?? null,
            profileError,
          )
        ) {
          record(profileError);
        }
      }
    }

    if (this.isStaleGeneration(gen)) return;
    // 2. PRs
    if (state.prs && state.prs.length > 0) {
      const prStamps = await this.fetchRemoteStamps('personal_records', 'user_id', userId);
      if (prStamps === null) {
        record({ message: 'Could not read remote PR stamps; PR push skipped' });
      } else {
        const { toUpsert: gatePassing } = filterRowsForPush(visibleRows(state.prs, 'personal_records'), prStamps);
        const toUpsert = this.applyQuarantineFilter(
          userId,
          'personal_records',
          gatePassing,
          new Set(state.prs.map((r) => r.id)),
        );
        if (toUpsert.length > 0) {
          const prRows = toUpsert.map((p) => ({
            id: p.id,
            user_id: userId,
            exercise: p.exercise,
            weight_kg: p.weightKg,
            weight_lbs: p.weightLbs,
            reps: p.reps,
            one_rep_max: p.oneRepMax,
            date: p.date,
            notes: p.notes || null,
            // Own stamp, not `now` (see the profile comment above).
            // Stamp-less rows reach here only when absent remotely,
            // where there is nothing to clobber.
            updated_at: p.updatedAt || new Date().toISOString(),
            // FUNC-4: isBaseline/prType have no columns — extras.
            extras: prExtras(p as unknown as Record<string, unknown>),
          }));
          const outcome = await this.pushRowBatch({
            table: 'personal_records',
            gen,
            payloads: prRows,
            onConflict: 'user_id,id',
            bareVariant: (rows) => rows.map(({ extras: _extras, ...rest }) => rest),
          });
          this.applyPushOutcome(userId, 'personal_records', outcome, record, gen);
        }
      }
    }

    if (this.isStaleGeneration(gen)) return;
    // 3. Workouts
    if (state.workouts && state.workouts.length > 0) {
      const workoutStamps = await this.fetchRemoteStamps('workouts', 'user_id', userId);
      if (workoutStamps === null) {
        record({ message: 'Could not read remote workout stamps; workout push skipped' });
      } else {
        const { toUpsert: gatePassing } = filterRowsForPush(visibleRows(state.workouts, 'workouts'), workoutStamps);
        const toUpsert = this.applyQuarantineFilter(
          userId,
          'workouts',
          gatePassing,
          new Set(state.workouts.map((r) => r.id)),
        );
        if (toUpsert.length > 0) {
          const workoutRows = toUpsert.map((w) => ({
            id: w.id,
            user_id: userId,
            name: w.name || null,
            date: w.date,
            duration_minutes: w.durationMinutes || null,
            notes: w.notes || null,
            exercises: w.exercises || [],
            updated_at: w.updatedAt || new Date().toISOString(),
            // FUNC-4: planId/kind/run attribution/pain+hold flags
            // have no columns — extras (bare retry pre-migration).
            extras: workoutExtras(w as unknown as Record<string, unknown>),
          }));
          const outcome = await this.pushRowBatch({
            table: 'workouts',
            gen,
            payloads: workoutRows,
            onConflict: 'user_id,id',
            bareVariant: (rows) => rows.map(({ extras: _extras, ...rest }) => rest),
          });
          this.applyPushOutcome(userId, 'workouts', outcome, record, gen);
        }
      }
    }

    if (this.isStaleGeneration(gen)) return;
    // 4. Meals
    if (state.meals && state.meals.length > 0) {
      const mealStamps = await this.fetchRemoteStamps('meals', 'user_id', userId);
      if (mealStamps === null) {
        record({ message: 'Could not read remote meal stamps; meal push skipped' });
      } else {
        const { toUpsert: gatePassing } = filterRowsForPush(visibleRows(state.meals, 'meals'), mealStamps);
        const toUpsert = this.applyQuarantineFilter(
          userId,
          'meals',
          gatePassing,
          new Set(state.meals.map((r) => r.id)),
        );
        if (toUpsert.length > 0) {
          const mealRows = toUpsert.map((m) => ({
            id: m.id,
            user_id: userId,
            name: m.name,
            date: m.date,
            foods: m.foods || [],
            updated_at: m.updatedAt || new Date().toISOString(),
          }));
          const outcome = await this.pushRowBatch({ table: 'meals', payloads: mealRows, onConflict: 'user_id,id', gen });
          this.applyPushOutcome(userId, 'meals', outcome, record, gen);
        }
      }
    }

    if (this.isStaleGeneration(gen)) return;
    // 5. Body Metrics — D-Q2-1: the gate is date-aware, not just
    // id-aware (see planBodyMetricPush). Local state can also carry
    // same-date duplicates (legacy blobs, pre-guard baselines): the
    // dedupe picks one contender per date, because upserting a
    // second same-date row is exactly what 409'd. Losers are
    // SUPERSEDED — removed locally and tombstoned, mirroring the
    // pull path — but only once their date is settled server-side
    // (the winner landed, or the remote row already holds the date),
    // so a date that should have a metric is never left empty by a
    // failed or partial step; and never when the loser IS the
    // server's row for the date (the pull owns that resolution).
    if (state.bodyMetrics && state.bodyMetrics.length > 0) {
      const remoteMetrics = await this.fetchRemoteBodyMetricRows(userId);
      if (remoteMetrics === null) {
        record({ message: 'Could not read remote body-metric rows; body-metric push skipped' });
      } else {
        const { rows: deduped, supersededIds } = dedupeBodyMetricsByDate(
          visibleRows(state.bodyMetrics, 'body_metrics'),
        );
        const contenders = this.applyQuarantineFilter(
          userId,
          'body_metrics',
          deduped,
          new Set(state.bodyMetrics.map((b) => b.id)),
        );
        const plan = planBodyMetricPush(contenders, remoteMetrics);
        const landedIds = new Set<string>();
        // Gauntlet DI-02: measurement columns exist only after the
        // 2026102801 migration — the bare variant retries without
        // them (handled inside pushRowBatch; other errors never masked).
        const bareBodyMetrics = (rows: any[]) =>
          rows.map(({ body_fat_pct: _bf, chest_in: _c, waist_in: _w, hips_in: _h, extras: _extras, ...rest }) => rest);
        if (plan.idUpserts.length > 0) {
          const outcome = await this.pushRowBatch({
            table: 'body_metrics',
            gen,
            payloads: plan.idUpserts.map((r) => bodyMetricRowForPush(r, userId)),
            onConflict: 'user_id,id',
            bareVariant: bareBodyMetrics,
            bareNote: '[sync] body_metrics measurement columns not present on server yet — retrying without them',
          });
          this.applyPushOutcome(userId, 'body_metrics', outcome, record, gen);
          outcome.okIds.forEach((id) => landedIds.add(id));
        }
        if (plan.dateUpserts.length > 0) {
          const outcome = await this.pushRowBatch({
            table: 'body_metrics',
            gen,
            payloads: plan.dateUpserts.map((r) => bodyMetricRowForPush(r, userId)),
            onConflict: 'user_id,date',
            bareVariant: bareBodyMetrics,
            bareNote: '[sync] body_metrics measurement columns not present on server yet — retrying without them',
          });
          this.applyPushOutcome(userId, 'body_metrics', outcome, record, gen);
          outcome.okIds.forEach((id) => landedIds.add(id));
        }
        if (supersededIds.length > 0) {
          const remoteHolderByDate = new Map(remoteMetrics.map((r) => [r.date, r.id]));
          const remoteById = new Map(remoteMetrics.map((r) => [r.id, r]));
          const settledDates = new Set<string>();
          // Holders a landed date-upsert rewrote into our row: their
          // ids no longer exist server-side, so a loser carrying one
          // is safe to supersede (its tombstone just confirms an
          // already-absent row in step 7).
          const replacedHolderIds = new Set<string>();
          for (const row of [...plan.idUpserts, ...plan.dateUpserts]) {
            if (landedIds.has(row.id)) settledDates.add(row.date);
          }
          for (const row of plan.dateUpserts) {
            if (!landedIds.has(row.id)) continue;
            const holder = remoteHolderByDate.get(row.date);
            if (holder && holder !== row.id) replacedHolderIds.add(holder);
          }
          for (const row of plan.skipped) {
            // Skipped only because the remote side already holds
            // this date (newer holder, our own current row, or an
            // identity tangle the pull resolves) — settled either way.
            if (remoteHolderByDate.has(row.date)) settledDates.add(row.date);
          }
          const fresh = useStore.getState();
          const localById = new Map((fresh.bodyMetrics || []).map((b) => [b.id, b]));
          const toSupersede = supersededIds.filter((id) => {
            const loser = localById.get(id);
            if (!loser) return false;
            if (!settledDates.has(loser.date)) return false;
            // Identity tangle (review finding, 2026-11-10): this id
            // is the server's row for a DIFFERENT date — tombstoning
            // it would make step 7 delete that date's row, which this
            // push never touched. planBodyMetricPush refuses the same
            // tangle for upserts; leave identity resolution to the
            // pull merge.
            const remoteRowWithLoserId = remoteById.get(id);
            if (remoteRowWithLoserId && remoteRowWithLoserId.date !== loser.date) {
              return false;
            }
            if (remoteHolderByDate.get(loser.date) === id && !replacedHolderIds.has(id)) {
              return false;
            }
            return true;
          });
          if (toSupersede.length > 0 && !this.isStaleGeneration(gen)) {
            useStore.setState({
              bodyMetrics: (fresh.bodyMetrics || []).filter((b) => !toSupersede.includes(b.id)),
              deletedBodyMetricIds: [
                ...new Set([...(fresh.deletedBodyMetricIds || []), ...toSupersede]),
              ],
              tombstoneStamps: stampTombstoneDeletes(
                fresh.tombstoneStamps,
                'body_metrics',
                toSupersede,
              ),
            });
          }
        }
      }
    }
    if (this.isStaleGeneration(gen)) return;
    // 6. Planned Workouts — description / goalTag / intensityMode have no
    // columns on the table, so they travel in the `extras` jsonb payload
    // (QA4-006). The column exists only after the user runs the migration
    // in supabase/schema.sql; until then PostgREST rejects rows carrying
    // `extras`, so on a missing-column error we retry without it — plans
    // keep syncing and those three fields stay local-only in the meantime.
    if (state.plannedWorkouts && state.plannedWorkouts.length > 0) {
      const planStamps = await this.fetchRemoteStamps('planned_workouts', 'user_id', userId);
      if (planStamps === null) {
        record({ message: 'Could not read remote plan stamps; plan push skipped' });
      } else {
        const { toUpsert: gatePassing } = filterRowsForPush(visibleRows(state.plannedWorkouts, 'planned_workouts'), planStamps);
        const toUpsert = this.applyQuarantineFilter(
          userId,
          'planned_workouts',
          gatePassing,
          new Set(state.plannedWorkouts.map((p) => p.id)),
        );
        if (toUpsert.length > 0) {
          const planRows = toUpsert.map((p) => ({
            id: p.id,
            user_id: userId,
            name: p.name,
            exercises: p.exercises || [],
            // Own stamp, not `now` (see the profile comment in pushLocalData).
            updated_at: p.updatedAt || new Date().toISOString(),
            extras: buildPlanExtras(p) ?? null,
          }));
          const outcome = await this.pushRowBatch({
            table: 'planned_workouts',
            gen,
            payloads: planRows,
            onConflict: 'user_id,id',
            // LOOP-2: the bare retry exists ONLY for the pre-migration
            // case where the `extras` column itself is missing.
            bareVariant: (rows) => rows.map(({ extras: _extras, ...rest }) => rest),
          });
          this.applyPushOutcome(userId, 'planned_workouts', outcome, record, gen);
        }
      }
    }
    if (this.isStaleGeneration(gen)) return;
    // 6b. Coach blocks (F-11) + P3-N1 — the singleton
    // coach_blocks row, merged per-slice on the PUSH path too:
    // the debounced push reads the existing row, merges it with
    // local state field by field (mergeCoachBlocksState), applies
    // any remote-winning fields locally, and pushes the merged
    // document — a stale device can no longer clobber a newer
    // remote field, and fields only one side changed both
    // survive. Empty merged + absent/empty remote writes nothing
    // (never an empty row a fresh device could clear settled
    // state with); a merged-empty that clears a non-empty remote
    // DOES push (clear propagation). A missing-table error
    // (migration not applied) is tolerated silently — the state
    // stays local-only, exactly as before.
    if (state.coachBlocks) {
      // P4-N1C: bounded CAS retries — a concurrent push between
      // merge read and upsert re-merges instead of clobbering.
      for (let cbAttempt = 0; cbAttempt < 3; cbAttempt++) {
      try {
        const { data: existingCb, error: cbReadError } = await supabase
          .from('coach_blocks')
          .select('payload,updated_at')
          .eq('user_id', userId)
          .maybeSingle();
        if (cbReadError) {
          // FUNC-37: permanent read rejections quarantine by sig.
          if (
            !isMissingCoachBlocksTable(cbReadError) &&
            !this.quarantineSingletonError(
              userId,
              'coach_blocks',
              coachBlocksSignature(state.coachBlocks),
              cbReadError,
            )
          ) {
            record(cbReadError);
          }
        } else {
          const remoteState = existingCb
            ? (coachBlocksStateFromPayload(existingCb.payload) ??
              getInitialCoachBlocksState())
            : getInitialCoachBlocksState();
          const remoteStamp =
            typeof existingCb?.updated_at === 'string' ? existingCb.updated_at : null;
          const cbMeta = readCoachBlocksSyncMeta(userId);
          const cbMerged = mergeCoachBlocksState({
            local: state.coachBlocks,
            remote: remoteState,
            remotePayload: existingCb?.payload,
            remoteUpdatedAt: remoteStamp,
            meta: cbMeta,
            isCrossAccountSwitch: false,
          });
          recordSliceDiscards(cbMerged.discarded, userId);
          // Stamp local-origin slices that carry no stamp yet
          // (guest/cold-start edits) at push time; remote-origin
          // slices keep their own stamp evidence.
          const cbStamps: Record<string, string | null> = { ...cbMerged.stamps };
          const cbNowIso = new Date().toISOString();
          for (const key of COACH_BLOCKS_SLICE_KEYS) {
            if (
              !cbStamps[key] &&
              sliceSignature(cbMerged.slices[key] ?? null) ===
                sliceSignature(
                  (state.coachBlocks as unknown as Record<string, unknown>)[key] ?? null,
                ) &&
              sliceSignature(cbMerged.slices[key] ?? null) !==
                sliceSignature(cbMerged.remoteSlices[key] ?? null)
            ) {
              cbStamps[key] = cbNowIso;
            }
          }
          const cbMergedWithStamps: SliceMergeResult = {
            slices: cbMerged.slices,
            stamps: cbStamps,
          };
          const mergedSig = coachBlocksSignature(cbMerged.state);
          const cbRow = coachBlocksRowForPush(cbMerged.state, userId, cbStamps);
          // Apply remote-winning fields locally, unless the user
          // edited coachBlocks mid-push (reference moved) — that
          // edit merges on the next cycle instead of being
          // overwritten here.
          if (
            useStore.getState().coachBlocks === state.coachBlocks &&
            mergedSig !== coachBlocksSignature(state.coachBlocks)
          ) {
            useStore.setState({ coachBlocks: cbMerged.state });
          }
          const settlePartial = () =>
            writeCoachBlocksSyncMeta(
              settledMetaAfterMerge({
                meta: cbMeta,
                keys: COACH_BLOCKS_SLICE_KEYS,
                merged: cbMergedWithStamps,
                remote: cbMerged.remoteSlices,
                remoteUpdatedAt: remoteStamp,
                wholeSignature: mergedSig,
                remoteWholeSignature: existingCb
                  ? coachBlocksSignature(remoteState)
                  : null,
                nowIso: cbNowIso,
              }),
              userId,
            );
          const settleFull = (stamp: string | null) =>
            writeCoachBlocksSyncMeta(
              settledMetaAfterPush({
                keys: COACH_BLOCKS_SLICE_KEYS,
                merged: cbMergedWithStamps,
                wholeSignature: mergedSig,
                remoteStamp: stamp,
              }),
              userId,
            );
          if (
            isCoachBlocksStateEmpty(cbMerged.state) &&
            (!existingCb || isCoachBlocksStateEmpty(remoteState))
          ) {
            // Nothing settled remotely to clear — settle locally,
            // write nothing.
            settleFull(remoteStamp);
          } else if (
            existingCb &&
            mergedSig === coachBlocksSignature(remoteState)
          ) {
            // Merged content already on the server (a stamp-only
            // difference is not worth a rewrite): settle only.
            settleFull(remoteStamp);
          } else if (this.isSingletonQuarantined(userId, 'coach_blocks', mergedSig)) {
            // FUNC-37: quarantined at this signature — skip the
            // write until edited; baselines stay partial.
            settlePartial();
          } else {
            if (this.isStaleGeneration(gen)) return;
            const cbCas = await this.recheckSingletonStamp(
              supabase, 'coach_blocks', userId, remoteStamp,
            );
            if (cbCas === 'changed' && cbAttempt < 2) continue;
            if (cbCas !== 'unchanged') {
              // Changed on the last attempt, or re-read failed:
              // never overwrite blind — partial settle, next
              // cycle re-merges.
              record({ message: 'coach_blocks changed during push; will re-merge next sync' });
              settlePartial();
            } else {
            // FUNC-1: coach_blocks PK converts to (user_id, id) in
            // 2026121501 — fall back across the migration boundary
            // exactly like pushRowBatch does.
            let { error: cbUpsertError } = await supabase
              .from('coach_blocks')
              .upsert(cbRow, { onConflict: 'user_id,id' });
            if (cbUpsertError && isMissingConflictTargetError(cbUpsertError)) {
              ({ error: cbUpsertError } = await supabase
                .from('coach_blocks')
                .upsert(cbRow, { onConflict: 'id' }));
            }
            if (cbUpsertError && !isMissingCoachBlocksTable(cbUpsertError)) {
              if (!this.quarantineSingletonError(userId, 'coach_blocks', mergedSig, cbUpsertError)) {
                record(cbUpsertError);
              }
              settlePartial();
            } else if (!cbUpsertError) {
              releaseSyncQuarantine(userId, 'coach_blocks', [userId]);
              settleFull(
                typeof cbRow.updated_at === 'string' ? cbRow.updated_at : null,
              );
            } else {
              // Missing table (pre-migration): silent, partial
              // settle so the merge retries once the table exists.
              settlePartial();
            }
            }
          }
        }
      } catch (err: any) {
        record({ message: err?.message || 'coach_blocks push failed' });
      }
      break;
      }
    }
    if (this.isStaleGeneration(gen)) return;
    // 6c. User state (FUNC-8/P3-N1) — the user_state singleton
    // document, merged per-slice on the push path exactly like
    // coach blocks above: read existing, merge, apply
    // remote-winning slices locally, push the merged document.
    // Pre-migration the table is absent: missing-table is silent
    // and the slices stay local-only, exactly as before.
    // P4-N1C: bounded CAS retries, exactly like coach_blocks.
    for (let usAttempt = 0; usAttempt < 3; usAttempt++) {
      try {
        const stateRecord = state as unknown as Record<string, unknown>;
        const { data: existingUs, error: usReadError } = await supabase
          .from('user_state')
          .select('payload,updated_at')
          .eq('user_id', userId)
          .maybeSingle();
        if (usReadError) {
          if (
            !isMissingCoachBlocksTable(usReadError) &&
            !this.quarantineSingletonError(
              userId,
              'user_state',
              userStateSignature(stateRecord),
              usReadError,
            )
          ) {
            record(usReadError);
          }
        } else {
          const remoteStamp =
            typeof existingUs?.updated_at === 'string' ? existingUs.updated_at : null;
          const usMeta = readUserStateSyncMeta(userId);
          const freshSlices = buildFreshHistoryState() as Record<string, unknown>;
          // No existing row (or an unreadable payload): merge
          // against the fresh slate, which keeps every local
          // slice (fresh-default rules) and overwrites a corrupt
          // remote copy with the merged document.
          const usMerged =
            (existingUs
              ? mergeUserStateSlices({
                  local: stateRecord,
                  remotePayload: existingUs.payload,
                  remoteUpdatedAt: remoteStamp,
                  meta: usMeta,
                  isCrossAccountSwitch: false,
                })
              : null) ??
            mergeSliceDocuments({
              keys: USER_STATE_SLICE_KEYS,
              local: stateRecord,
              remote: Object.fromEntries(
                USER_STATE_SLICE_KEYS.map((key) => [key, freshSlices[key] ?? null]),
              ),
              remoteStamps: {},
              remoteUpdatedAt: null,
              meta: usMeta,
              freshSlices,
              recordMergeKeys: USER_STATE_RECORD_MERGE_KEYS,
              isCrossAccountSwitch: false,
            });
          recordSliceDiscards(usMerged.discarded, userId);
          const remoteSlices =
            'remoteSlices' in usMerged
              ? (usMerged as { remoteSlices: Record<string, unknown> }).remoteSlices
              : Object.fromEntries(
                  USER_STATE_SLICE_KEYS.map((key) => [key, freshSlices[key] ?? null]),
                );
          const usStamps: Record<string, string | null> = { ...usMerged.stamps };
          const usNowIso = new Date().toISOString();
          for (const key of USER_STATE_SLICE_KEYS) {
            if (
              !usStamps[key] &&
              sliceSignature(usMerged.slices[key] ?? null) ===
                sliceSignature(stateRecord[key] ?? null) &&
              sliceSignature(usMerged.slices[key] ?? null) !==
                sliceSignature(remoteSlices[key] ?? null)
            ) {
              usStamps[key] = usNowIso;
            }
          }
          const usMergedWithStamps: SliceMergeResult = {
            slices: usMerged.slices,
            stamps: usStamps,
          };
          const mergedRecord = { ...stateRecord, ...usMerged.slices };
          const mergedSig = userStateSignature(mergedRecord);
          const usPayload = userStatePayloadFromState(
            {
              ...mergedRecord,
              // REL-15: write the MERGED tombstone stamps so a push
              // can never clobber a newer delete stamp another
              // device already synced.
              tombstoneStamps: mergeTombstoneStamps(
                stateRecord.tombstoneStamps,
                tombstoneStampsFromPayload(existingUs?.payload),
              ),
            },
            usStamps,
          );
          // Apply remote-winning slices locally, per slice, unless
          // that slice was edited mid-push (reference moved).
          const currentState = useStore.getState() as unknown as Record<string, unknown>;
          const applyUpdates: Record<string, unknown> = {};
          for (const key of USER_STATE_SLICE_KEYS) {
            if (
              currentState[key] === stateRecord[key] &&
              sliceSignature(usMerged.slices[key] ?? null) !==
                sliceSignature(stateRecord[key] ?? null)
            ) {
              applyUpdates[key] = usMerged.slices[key];
            }
          }
          // P4-K1S: a remote-winning macroGoals slice (or a local
          // deficit beside a minor profile) is enforced before it
          // lands locally, exactly like the pull path.
          enforcePulledMacroGoals(
            applyUpdates,
            useStore.getState() as unknown as Record<string, any>,
          );
          if (Object.keys(applyUpdates).length > 0) {
            useStore.setState(applyUpdates);
          }
          const settlePartial = () =>
            writeUserStateSyncMeta(
              settledMetaAfterMerge({
                meta: usMeta,
                keys: USER_STATE_SLICE_KEYS,
                merged: usMergedWithStamps,
                remote: remoteSlices,
                remoteUpdatedAt: remoteStamp,
                wholeSignature: mergedSig,
                remoteWholeSignature: existingUs
                  ? userStateSignature({ ...stateRecord, ...remoteSlices })
                  : null,
                nowIso: usNowIso,
              }),
              userId,
            );
          const settleFull = (stamp: string | null) =>
            writeUserStateSyncMeta(
              settledMetaAfterPush({
                keys: USER_STATE_SLICE_KEYS,
                merged: usMergedWithStamps,
                wholeSignature: mergedSig,
                remoteStamp: stamp,
              }),
              userId,
            );
          if (
            isUserStateEmpty(mergedRecord) &&
            (!existingUs || isUserStatePayloadEmpty(existingUs.payload))
          ) {
            settleFull(remoteStamp);
          } else if (
            existingUs &&
            canonicalStringify(usPayload.slices) ===
              canonicalStringify(
                userStatePayloadFromState({ ...stateRecord, ...remoteSlices }).slices,
              ) &&
            canonicalStringify(usPayload.tombstoneStamps) ===
              canonicalStringify(tombstoneStampsFromPayload(existingUs.payload))
          ) {
            // Merged content already on the server (stamp-only
            // difference): settle only, no rewrite.
            settleFull(remoteStamp);
          } else if (this.isSingletonQuarantined(userId, 'user_state', mergedSig)) {
            settlePartial();
          } else {
            if (this.isStaleGeneration(gen)) return;
            const usCas = await this.recheckSingletonStamp(
              supabase, 'user_state', userId, remoteStamp,
            );
            if (usCas === 'changed' && usAttempt < 2) continue;
            if (usCas !== 'unchanged') {
              record({ message: 'user_state changed during push; will re-merge next sync' });
              settlePartial();
            } else {
            const usRow = {
              id: userId,
              user_id: userId,
              payload: usPayload,
              updated_at: usNowIso,
            };
            const { error: usUpsertError } = await supabase
              .from('user_state')
              .upsert(usRow, { onConflict: 'id' });
            if (usUpsertError && !isMissingCoachBlocksTable(usUpsertError)) {
              if (!this.quarantineSingletonError(userId, 'user_state', mergedSig, usUpsertError)) {
                record(usUpsertError);
              }
              settlePartial();
            } else if (!usUpsertError) {
              releaseSyncQuarantine(userId, 'user_state', [userId]);
              settleFull(usRow.updated_at);
            } else {
              settlePartial();
            }
            }
          }
        }
      } catch (err: any) {
        record({ message: err?.message || 'user_state push failed' });
      }
      break;
    }
    // 7. Deletion propagation: the push path historically only upserted,
    // so a locally deleted record stayed on the server forever and the
    // union pull-merge resurrected it on the next sync. Delete exactly the
    // tombstoned records (explicit user deletions) — a full local reset
    // clears tombstones without reaching this path, so a "reset" never
    // wipes the cloud copy. S1/S2: each deletion is also recorded in the
    // server tombstone layer (when available) before its local tombstone
    // prunes, and a tombstone never deletes a NEWER remote edit.
    if (this.isStaleGeneration(gen)) return;
    await this.propagateAllDeletions(userId, serverTombstones, gen);

    // F29: surface the first upsert failure instead of reporting 'synced'.
    if (firstError.current) {
      // QA-hardening R6: attach the original transport error so the
      // sync-failure classifier can read its status/code.
      const pushError: Error & { cause?: unknown } = new Error(
        `Supabase push failed: ${firstError.current.message || 'unknown error'}`,
      );
      pushError.cause = firstError.current;
      throw pushError;
    }

    // F28: the push succeeded, so record the signature of the state
    // just pushed (captured `state`, not fresh state — an edit made
    // mid-push must NOT be folded into the pushed signature, or the
    // next pull would adopt over it). A later pull adopts remote edits
    // only while the fresh local signature still equals this value.
    // FUNC-34: no local bookkeeping writes after teardown.
    if (this.isStaleGeneration(gen)) return;
    writeLastPushedSignature(
      userId,
      syncedStateSignature(
        syncedSliceFromState(state as unknown as Record<string, any>),
      ),
    );
  }

  /**
   * Propagate ONE table's explicit deletions server-side, with the
   * S1/S2 convergence rules. Fail-safe: on any uncertainty, delete
   * nothing and prune nothing. Only ids that are (a) gone locally and
   * (b) explicitly tombstoned are ever deleted — a plain local/server
   * diff alone never deletes (a reset must not wipe the cloud copy).
   *
   * Per tombstone (partitionTombstonesForPush decides):
   * - keptByEdit: a NEWER remote edit beat the tombstone — the local
   *   tombstone is dropped without deleting; the pull resurrects the
   *   record here. (Stamped tombstones only; legacy unstamped ones
   *   keep the pre-convergence always-delete semantics.)
   * - toDelete: the tombstone beats the remote row's stamp — delete
   *   the row.
   * - toConfirm: the row is already gone remotely.
   * A local tombstone prunes only once the deletion is RECORDED in
   * the server tombstone layer (so other devices learn of it), or —
   * when the layer is unavailable (pre-migration) — once the row is
   * confirmed deleted/absent, exactly the pre-convergence rule.
   */
  private async propagateDeletions(
    userId: string,
    table: TombstoneCollection,
    tombstones: StampedTombstone[],
    localIds: Set<string>,
    clearTombstones: (ids: string[]) => void,
    serverTombs: StampedTombstone[] | null,
    gen?: number,
  ): Promise<void> {
    try {
      if (tombstones.length === 0) return;
      const supabase = getSupabase();
      if (!supabase) return;
      // DI2-1: paged — with a truncated list, a tombstoned row past
      // the cap reads as absent and its tombstone gets confirmed
      // without the row ever being deleted.
      const { data, error } = await fetchAllUserRowsPaged(supabase, table, 'id,updated_at', 'user_id', userId);
      if (error) return;
      const remoteStamps = new Map<string, string | null>();
      for (const row of data || []) {
        remoteStamps.set((row as any).id as string, ((row as any).updated_at as string | null) ?? null);
      }
      const { toDelete, toConfirm, keptByEdit } = partitionTombstonesForPush(
        tombstones,
        localIds,
        remoteStamps,
      );
      if (toDelete.length > 0) {
        // FUNC-9: chunk the IN list — an unbounded delete URL can
        // exceed proxy/PostgREST limits and fail every cycle.
        for (let i = 0; i < toDelete.length; i += PUSH_CHUNK_SIZE) {
          // FUNC-34: no server deletes after session teardown.
          if (this.isStaleGeneration(gen)) return;
          const { error: delError } = await supabase
            .from(table)
            .delete()
            .eq('user_id', userId)
            .in('id', toDelete.slice(i, i + PUSH_CHUNK_SIZE));
          if (delError) return;
        }
      }
      const clearable: string[] = [...keptByEdit];
      if (serverTombs !== null) {
        // Record every deletion this device knows about that the
        // layer does not already hold a NEWER-OR-EQUAL stamp for
        // (two devices can delete the same record; the later stamp
        // is the ordering fact other devices resolve against).
        const recorded = new Map(serverTombs.map((t) => [t.id, t.deletedAt]));
        const byId = new Map(tombstones.map((t) => [t.id, t]));
        const toRecord: StampedTombstone[] = [];
        for (const id of [...toDelete, ...toConfirm]) {
          const tomb = byId.get(id);
          if (!tomb) continue;
          const existing = recorded.get(id);
          if (existing === undefined) {
            toRecord.push(tomb);
            continue;
          }
          // Already recorded: only overwrite when OUR stamp is
          // strictly newer (parsed comparison — ISO strings from the
          // server and from device clocks are not lexicographically
          // comparable across formats/offsets).
          // P3-C3: far-future stamps are untrusted ordering evidence.
          const oursMs = parseEditStamp(tomb.deletedAt);
          const existingMs = parseEditStamp(existing);
          if (oursMs !== null && (existingMs === null || oursMs > existingMs)) {
            toRecord.push(tomb);
          }
        }
        if (toRecord.length > 0) {
          const ok = await this.recordSyncTombstones(userId, table, toRecord, gen);
          if (ok) clearable.push(...toDelete, ...toConfirm);
          // Not recorded → keep the local tombstones; the next push
          // retries (the rows are already deleted, so they land in
          // toConfirm then).
        } else {
          clearable.push(...toDelete, ...toConfirm);
        }
      } else {
        clearable.push(...toDelete, ...toConfirm);
      }
      if (clearable.length > 0 && !this.isStaleGeneration(gen)) clearTombstones([...new Set(clearable)]);
    } catch {
      // Offline or unexpected — never block the push on this.
    }
  }

  /** Propagate explicit deletions for every synced entity (QA4-001). */
  private async propagateAllDeletions(
    userId: string,
    serverTombstones: Map<TombstoneCollection, StampedTombstone[]> | null,
    gen?: number,
  ): Promise<void> {
    const s = useStore.getState();
    const per = (collection: TombstoneCollection): StampedTombstone[] | null =>
      serverTombstones ? serverTombstones.get(collection) || [] : null;
    await this.propagateDeletions(
      userId,
      'planned_workouts',
      stampedTombstones(s.deletedPlanIds || [], s.tombstoneStamps, 'planned_workouts'),
      new Set((s.plannedWorkouts || []).map((p) => p.id)),
      (ids) => useStore.getState().clearDeletedPlanIds(ids),
      per('planned_workouts'), gen,
    );
    await this.propagateDeletions(
      userId,
      'personal_records',
      stampedTombstones(s.deletedPrIds || [], s.tombstoneStamps, 'personal_records'),
      new Set((s.prs || []).map((p) => p.id)),
      (ids) => useStore.getState().clearDeletedPrIds(ids),
      per('personal_records'), gen,
    );
    await this.propagateDeletions(
      userId,
      'workouts',
      stampedTombstones(s.deletedWorkoutIds || [], s.tombstoneStamps, 'workouts'),
      new Set((s.workouts || []).map((w) => w.id)),
      (ids) => useStore.getState().clearDeletedWorkoutIds(ids),
      per('workouts'), gen,
    );
    await this.propagateDeletions(
      userId,
      'meals',
      stampedTombstones(s.deletedMealIds || [], s.tombstoneStamps, 'meals'),
      new Set((s.meals || []).map((m) => m.id)),
      (ids) => useStore.getState().clearDeletedMealIds(ids),
      per('meals'), gen,
    );
    await this.propagateDeletions(
      userId,
      'body_metrics',
      stampedTombstones(s.deletedBodyMetricIds || [], s.tombstoneStamps, 'body_metrics'),
      new Set((s.bodyMetrics || []).map((b) => b.id)),
      (ids) => useStore.getState().clearDeletedBodyMetricIds(ids),
      per('body_metrics'), gen,
    );
  }

  private syncPush(): Promise<void> {
    // FUNC-10: follower tabs never push (see isFollowerTab).
    if (this.isFollowerTab()) return Promise.resolve();
    // FUNC-33: synchronous claim, same as startSyncNow.
    return this.claimSyncSlot(() => this.runSyncPush());
  }

  private async runSyncPush() {
    const supabase = getSupabase();
    if (!supabase) return;
    if (!navigator.onLine) {
      // FUNC-36: a debounced push that lands offline reschedules
      // instead of stranding the edit until the next change.
      if (this.currentUser) this.scheduleSyncRetry();
      return;
    }

    // §2: a push-only run passes through the SAME transitions as a
    // full sync (syncing -> synced / error) — one machine for both.
    this.dispatch({ type: 'sync-started', now: Date.now(), attempt: this.retryAttempt });
    const gen = this.generation;

    const sync = async () => {
      try {
        // §27: same session resolution as the full sync — a failed
        // check throws into the failure path below (offline backoff),
        // never a silent "signed out".
        const { user, checkFailed, error } = await resolveSessionUser(supabase);
        if (checkFailed) throw error ?? new Error('Session check failed');
        if (gen !== this.generation) return;
        if (!user) {
          this.dispatch({ type: 'session-lost' });
          return;
        }

        // P3-N5: the push-only path evaluates the same merge gate
        // as the full sync. pushLocalData already refuses while a
        // choice is pending, but a restored session whose gate had
        // not evaluated yet could otherwise push unlinked guest
        // rows into the account on the first debounced edit —
        // the silent merge, via the side door. Linked profiles
        // (the ordinary case) pass the cheap local verdict.
        if (!this.currentUser || this.currentUser.id !== user.id) {
          this.currentUser = {
            id: user.id,
            email: user.email,
            name: extractUserName(user),
            avatarUrl: user.user_metadata?.avatar_url || user.user_metadata?.picture,
            provider: user.app_metadata?.provider || 'google',
            isAnonymous: Boolean(user.is_anonymous),
          };
          this.notify();
        }
        if (await this.shouldGateForMergeChoice(user)) {
          return;
        }
        if (gen !== this.generation) return;

        await this.pushLocalData(user.id, gen);
        if (gen !== this.generation) return;
        this.markSyncSucceeded();
      } catch (err: any) {
        if (gen !== this.generation) return;
        // F29: a failed push used to leave the previous (usually
        // 'synced') status in place. Report the failure honestly; the
        // UI renders 'error' from this status.
        console.warn('Background sync push warning:', err?.message);
        this.recordSyncFailure(err);
      }
    };

    await sync();
  }
}

export const syncEngine = new SupabaseSyncEngine();
