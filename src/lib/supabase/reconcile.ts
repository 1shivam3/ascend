/**
 * Deletion reconciliation helpers for Supabase sync.
 *
 * Root cause they address: the sync push path only ever UPSERTS. A locally
 * deleted plan (or PR, workout, meal, body metric) stayed on the server
 * forever, and the pull-merge — which unions remote rows into the local
 * store — resurrected it on the next sync (refresh, re-login, other device).
 *
 * Pure functions so the reconciliation logic is vitest-regressable without
 * a live Supabase client.
 */

/** Remote ids that no longer exist locally — safe to delete server-side. */
export function remoteIdsToDelete(
  localIds: Iterable<string>,
  remoteIds: string[],
): string[] {
  const local = new Set(localIds);
  return remoteIds.filter((id) => !local.has(id));
}

export interface MergeRemotePlansResult<T> {
  merged: T[];
  /** True when at least one remote-only row was added. */
  changed: boolean;
}

/**
 * Union-merge remote records into the local list, but never resurrect a
 * record the user deleted: rows whose id is in `tombstonedIds` are skipped.
 * Generic form of the original plan-only merge — used for plans, PRs,
 * workouts, meals and body metrics (QA4-001).
 */
export function mergeRemoteRecords<T extends { id: string }>(
  localRecords: T[],
  remoteRecords: T[],
  tombstonedIds: Iterable<string> = [],
): MergeRemotePlansResult<T> {
  const tombstones = new Set(tombstonedIds);
  const localIds = new Set(localRecords.map((p) => p.id));
  const merged = [...localRecords];
  let changed = false;
  for (const r of remoteRecords) {
    if (tombstones.has(r.id)) continue;
    if (!localIds.has(r.id)) {
      localIds.add(r.id);
      merged.push(r);
      changed = true;
    }
  }
  return { merged, changed };
}

/**
 * Re-audit DI-R1: body_metrics carries a UNIQUE (user_id, date) constraint
 * (migration 2026102903) and every single-device write path enforces one
 * entry per date — but the id-keyed union merge above does not. Two
 * devices logging the same date under different ids union into duplicate
 * local rows, and the next push (upsert onConflict 'id') violates the
 * constraint. This post-merge pass restores the invariant: per date, the
 * row with the newest updatedAt wins (missing stamp = oldest; ties keep
 * the earlier row, which is the local one — mergeRemoteRecords puts local
 * first). Losers are returned as supersededIds so the caller can
 * tombstone them: they must neither be re-pushed nor resurrected.
 */
export function dedupeBodyMetricsByDate<T extends { id: string; date?: string; updatedAt?: string }>(
  rows: T[],
): { rows: T[]; supersededIds: string[] } {
  const bestByDate = new Map<string, T>();
  for (const r of rows) {
    if (!r || typeof r.date !== 'string' || !r.date) continue;
    const cur = bestByDate.get(r.date);
    if (!cur) {
      bestByDate.set(r.date, r);
      continue;
    }
    // P3-C3: a far-future stamp is untrusted ordering evidence
    // (parseEditStamp) — it reads as oldest here, never as newest.
    const curTs = parseEditStamp(cur.updatedAt) ?? 0;
    const rTs = parseEditStamp(r.updatedAt) ?? 0;
    if (rTs > curTs) bestByDate.set(r.date, r);
  }
  const keep = new Set(Array.from(bestByDate.values()).map((r) => r.id));
  const out = rows.filter((r) => !r || typeof r.date !== 'string' || !r.date || keep.has(r.id));
  const supersededIds = rows
    .filter((r) => r && typeof r.date === 'string' && r.date && !keep.has(r.id))
    .map((r) => r.id);
  return { rows: out, supersededIds };
}

/**
 * Union-merge remote plans into the local list, but never resurrect a plan
 * the user deleted: rows whose id is in `tombstonedIds` are skipped.
 */
export function mergeRemotePlans<T extends { id: string }>(
  localPlans: T[],
  remotePlans: T[],
  tombstonedIds: Iterable<string> = [],
): MergeRemotePlansResult<T> {
  return mergeRemoteRecords(localPlans, remotePlans, tombstonedIds);
}

/** Collection slices the pull reconciles. Keys match the store fields. */
export type PullSliceKey =
  | 'prs'
  | 'workouts'
  | 'meals'
  | 'bodyMetrics'
  | 'plannedWorkouts';

export interface PullSliceInput {
  /** Fresh local rows at apply time (NOT the pre-round-trip capture). */
  local: { id: string }[];
  /** Fresh tombstones at apply time. */
  tombstones: Iterable<string>;
}

/**
 * Recompute pulled collection slices against FRESH local state at apply
 * time (audit R2/R5 fix).
 *
 * The pull captures local state BEFORE the network round-trip, then
 * applies `updates` built from that stale capture. Any delete, edit, or
 * add made mid-sync was overwritten by the stale arrays on apply, and the
 * tombstone left behind produced the poisoned local+tombstoned state.
 * This helper re-derives each slice from the state that is current when
 * the apply actually happens:
 *
 * - Merge branch (same account / guest migration): re-run the union
 *   merge from fresh local rows + fresh tombstones. A row deleted
 *   mid-sync is absent from fresh local AND tombstoned, so it stays
 *   deleted; an edit or add made mid-sync survives because fresh local
 *   is the merge base. Slices with no remote-only addition are omitted
 *   (returning them would rewrite identical content with new array
 *   references and fire persist/subscribers for nothing).
 * - Replace branch (cross-account switch): server rows win as-is.
 *   P3-N3: the caller passes NO local tombstones here — they belong
 *   to the previous account and filtering through them ate the new
 *   account's deterministic-id rows. The new account's own server
 *   tombstones apply stamp-gated in the caller's post-pass.
 *
 * The profile update is NOT recomputed here — it carries its own
 * last-write-wins logic; its mid-sync race is guarded at the apply
 * site instead (gauntlet DI-09, shouldDropStaleProfileUpdate below).
 * Pure function: vitest-regressable without a Supabase client.
 *
 * F28 (audit) — adoptRemoteChanges (merge branch ONLY, never replace):
 * when true, a remote row whose id already exists locally REPLACES the
 * local row instead of being skipped. The caller sets this only when
 * the fresh local signature equals the last-pushed signature, i.e. the
 * local copy is unchanged since the last push — so the remote row must
 * be an edit from another device, and adopting it cannot clobber a
 * local edit. This branch is UNCHANGED by R1/DI-08: signature equality
 * already proves there is no local edit to lose.
 *
 * R1/DI-08 — newest-wins (merge branch, adoptRemoteChanges = false):
 * when false, the historical behaviour kept local for every existing
 * row and let the next push overwrite remote (silent last-push-wins).
 * That is replaced by per-row stamp comparison (resolvePullWinner):
 * the newer stamp wins, ties go to remote, a missing local stamp
 * loses to a parseable remote stamp, and rows with no parseable stamp
 * on either side keep local (no ordering information; the push gate
 * still protects the remote copy). Tombstones filter first in every
 * branch: a tombstoned row is never adopted, merged, or resurrected.
 * The F28 signature mechanism itself is untouched — only the
 * conflict branch's decision rule changed.
 */
/** A local edit the pull is about to discard (§9 conflict record). */
export interface PullConflict {
  slice: PullSliceKey;
  id: string;
  loser: 'local';
  loserStamp: string | null;
  winnerStamp: string | null;
}

export function recomputePullSlices<T extends { id: string }>(
  fresh: Record<PullSliceKey, { local: T[]; tombstones: Iterable<string> }>,
  // Remote rows are id-shaped: the caller's mappers produce the local
  // shape, but the merge below only relies on `.id` and reference
  // preservation, so they are cast to T at the two return points.
  remote: Partial<Record<PullSliceKey, { id: string }[]>>,
  isCrossAccountSwitch: boolean,
  adoptRemoteChanges = false,
  getStamp: PullStampReader = defaultPullStampReader,
  // §9: invoked once per local row the newest-wins branch replaces
  // with DIFFERENT remote content — the moment a local edit is
  // actually lost. Identical content under a newer stamp is a
  // no-op adoption, not a conflict, and is not reported.
  onConflict?: (conflict: PullConflict) => void,
): Partial<Record<PullSliceKey, T[]>> {
  const slices: Partial<Record<PullSliceKey, T[]>> = {};
  (Object.keys(remote) as PullSliceKey[]).forEach((key) => {
    const remoteRows = remote[key];
    if (!remoteRows) return;
    const { local, tombstones } = fresh[key];
    const tomb = new Set(tombstones);
    if (isCrossAccountSwitch) {
      // Replace semantics, minus locally tombstoned rows.
      slices[key] = remoteRows.filter((r) => !tomb.has(r.id)) as T[];
    } else if (adoptRemoteChanges) {
      // F28 adoption: tombstone-filtered remote rows replace local rows
      // with the same id, and remote-only rows append. Local order is
      // preserved (replacements stay in place); remote-only rows append
      // in remote order. No duplicates, no resurrections. A replacement
      // counts as a change only when its serialized content differs
      // from the local row, so an adopt pass over identical content
      // does not rewrite slices (and fire persist/subscribers) on
      // every sync; key-order differences can still false-positive,
      // which is harmless (same content, new references).
      const localIds = new Set(local.map((row) => row.id));
      const remoteById = new Map(remoteRows.map((r) => [r.id, r as T]));
      let changed = false;
      const merged: T[] = [];
      for (const row of local) {
        const replacement = tomb.has(row.id) ? undefined : remoteById.get(row.id);
        if (replacement !== undefined) {
          merged.push(replacement);
          if (JSON.stringify(replacement) !== JSON.stringify(row)) changed = true;
        } else {
          merged.push(row);
        }
      }
      for (const r of remoteRows) {
        if (tomb.has(r.id)) continue;
        if (!localIds.has(r.id)) {
          merged.push(r as T);
          changed = true;
        }
      }
      if (changed) slices[key] = merged;
    } else {
      // R1/DI-08 newest-wins: for each local row with a remote
      // counterpart, the newer stamp wins (ties → remote, missing
      // local stamp → remote, neither parsing → keep local); remote-
      // only rows append; tombstones filter first. Local order is
      // preserved (replacements stay in place). A replacement counts
      // as a change only when its serialized content differs, same
      // convention as the F28 branch above.
      const localIds = new Set(local.map((row) => row.id));
      const remoteById = new Map(remoteRows.map((r) => [r.id, r as T]));
      let changed = false;
      const merged: T[] = [];
      for (const row of local) {
        const replacement = tomb.has(row.id) ? undefined : remoteById.get(row.id);
        if (replacement !== undefined) {
          const localStamp = getStamp(row as { id: string; updatedAt?: unknown });
          const remoteStamp = getStamp(
            replacement as unknown as { id: string; updatedAt?: unknown },
          );
          const winner = resolvePullWinner(localStamp, remoteStamp);
          if (winner === 'remote') {
            merged.push(replacement);
            if (JSON.stringify(replacement) !== JSON.stringify(row)) {
              changed = true;
              // §9: a conflict is a lost EDIT — content excluding
              // the stamp itself. A stamp-only difference (same
              // content, newer stamp) discards nothing.
              const contentOf = (r: unknown) => {
                const { updatedAt: _stamp, ...rest } = (r ?? {}) as Record<string, unknown>;
                return JSON.stringify(rest);
              };
              if (contentOf(replacement) !== contentOf(row)) {
                onConflict?.({
                  slice: key,
                  id: row.id,
                  loser: 'local',
                  loserStamp: localStamp ?? null,
                  winnerStamp: remoteStamp ?? null,
                });
              }
            }
          } else {
            merged.push(row);
          }
        } else {
          merged.push(row);
        }
      }
      for (const r of remoteRows) {
        if (tomb.has(r.id)) continue;
        if (!localIds.has(r.id)) {
          merged.push(r as T);
          changed = true;
        }
      }
      if (changed) slices[key] = merged;
    }
  });
  return slices;
}

/**
 * Server-side ids that are safe to delete during push: rows that are gone
 * locally AND carry an explicit deletion tombstone. The tombstone check is
 * what makes this fail-safe — a local reset/clear (no tombstones) never
 * wipes the cloud copy.
 */
export function tombstonedIdsToDelete(
  localIds: Iterable<string>,
  remoteIds: string[],
  tombstonedIds: Iterable<string>,
): string[] {
  const tombstones = new Set(tombstonedIds);
  return remoteIdsToDelete(localIds, remoteIds).filter((id) => tombstones.has(id));
}

/**
 * Last-write-wins for the profile (QA4A-001): the local profile is newer
 * than the server row only when BOTH timestamps parse and local is
 * strictly later. Missing/unparseable stamps fail open to the server
 * (the historical behaviour), never to a stale local copy.
 */
export function isLocalProfileNewer(
  localUpdatedAt: string | undefined | null,
  remoteUpdatedAt: string | undefined | null,
): boolean {
  // P3-C3: far-future stamps are untrusted (parseEditStamp) on
  // BOTH sides — a skewed clock cannot mint a "newer" profile.
  const local = parseEditStamp(localUpdatedAt);
  const remote = parseEditStamp(remoteUpdatedAt);
  if (local === null || remote === null) return false;
  return local > remote;
}

/**
 * Gauntlet DI-09 — the profile race the recompute above cannot see.
 *
 * updates.profile is built during the pull from the PRE-round-trip
 * local capture, and the profile is not a PullSliceKey, so the
 * fresh-state recompute never re-validates it. If the user edits
 * their profile while a sync round-trip is in flight, applying the
 * captured update would clobber that edit with the older remote row.
 * At apply time the caller re-checks: when the FRESH local profile is
 * strictly newer than the remote row the pending update was built
 * from (and this is not a cross-account switch, where the remote
 * profile is a different account's data), the stale update must be
 * dropped — the push that follows carries the fresh edit up instead.
 */
export function shouldDropStaleProfileUpdate(args: {
  freshLocalUpdatedAt?: string | null;
  remoteUpdatedAt?: string | null;
  isCrossAccountSwitch: boolean;
}): boolean {
  if (args.isCrossAccountSwitch) return false;
  return isLocalProfileNewer(args.freshLocalUpdatedAt, args.remoteUpdatedAt);
}

/**
 * Gauntlet R1/DI-08 — newest-wins sync, per row, both directions.
 *
 * The old rule was silent last-push-wins: push stamped `updated_at =
 * now` on every row, destroying recency, so any device's push
 * overwrote newer remote rows, and pull kept stale local rows over
 * remote edits (true conflicts). The user chose keep-the-newest
 * instead. These pure helpers are the whole decision surface, so the
 * rule is vitest-pinnable without a Supabase client:
 *
 * - `resolvePullWinner` is THE edit-vs-edit rule; `shouldPushRow`
 *   is the same rule read from the push side (Phase 2.2, §9 — the
 *   two used to diverge on missing stamps: pull kept a local winner
 *   the push gate refused to upload, stranding the row and letting
 *   devices diverge permanently on legacy stamp-less rows. The
 *   DI-08 "strands safely" arms below are SUPERSEDED by the unified
 *   table; the loss each overwrite risks is now at least recorded,
 *   see the conflict log note.)
 *
 *   UNIFIED RULE TABLE (edit vs edit; an unparseable stamp is a
 *   missing stamp, on both sides, everywhere):
 *     local newer (both parse)     -> local wins: pull keeps, push uploads
 *     remote newer (both parse)    -> remote wins: pull adopts, push skips
 *     tie (both parse, equal)      -> remote wins (convergence)
 *     local missing, remote parses -> remote wins
 *     local parses, remote missing -> local wins: pull keeps, push uploads
 *     both missing                 -> local wins: pull keeps, push uploads
 *                                     (the payload stamps the row, so the
 *                                     server copy gains ordering and every
 *                                     device converges on the next pull)
 *     row absent remotely          -> push uploads (nothing to clobber)
 *
 *   Delete vs edit has its own single function (resolveDeleteVsEdit,
 *   shared by pull and push): deletion strictly newer or TIED ->
 *   delete; edit strictly newer -> keep; tombstone unstamped +
 *   row parseable -> keep; row stamp missing -> delete (the row
 *   cannot prove it is newer than the deletion).
 *
 *   Deliberate exception: isLocalProfileNewer (the profile
 *   stale-update race guard) keeps its stricter both-must-parse
 *   rule — it guards an apply-time race, not a merge, and a false
 *   negative there only defers to the next sync.
 *
 * CLOCK-SKEW (P3-C3): "newest" is judged by DEVICE clocks — row
 * stamps are written by whichever device edited the row. A stamp
 * more than MAX_CLOCK_SKEW_MS in the future is not credible
 * ordering evidence and parseEditStamp reads it as MISSING, so a
 * device set a year ahead cannot win every conflict for a year:
 * its edits still sync as content (absent-row push, union merge),
 * they just cannot outrank a credible stamp, and once the clock
 * is fixed the next honest edit heals the row. Within the skew
 * allowance a fast clock still wins normally. Fully
 * server-stamped row edits would need a DB trigger on every
 * synced table (migration, not yet proposed). The conflict log
 * below keeps the evidence when a pick loses an edit.
 *
 * KNOWN RESIDUALS (not fixed here, by scope):
 * - Deletion boundary: CLOSED by the sync-convergence pass (S1/S2)
 *   — deletions are now stamp-gated and converge through the
 *   server tombstone layer; see "Sync convergence S1/S2" below.
 * - No conflict UI: the user chose the rule, not a conflict screen.
 *   The losing side's CONTENT is not preserved — but since §9 its
 *   id and both stamps are recorded in the local conflict log
 *   (sync.ts: recordSyncConflicts), so a lost edit is diagnosable.
 */

/**
 * P3-C3: how far ahead of this device's clock a stamp may be and
 * still count as ordering evidence — the same 5-minute allowance
 * the draft repair uses (persist-sanitize FUNC-61). Beyond it the
 * stamp is untrusted, not clamped: clamping a +1yr stamp to
 * "now" at comparison time would re-clamp it to a fresh "now" on
 * every later comparison, so it would beat every honest edit
 * forever. Reading it as missing bounds the damage to the skewed
 * device's own conflict outcomes (the fail-safe side everywhere
 * else in sync) and self-heals once its clock is corrected.
 */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Parse an edit stamp to epoch ms, or null when missing,
 * unparseable, or implausibly far in the future (P3-C3).
 * `nowMs` is injectable for tests; production reads the clock.
 */
export function parseEditStamp(
  stamp: string | undefined | null,
  nowMs: number = Date.now(),
): number | null {
  if (!stamp) return null;
  const ms = Date.parse(stamp);
  if (Number.isNaN(ms)) return null;
  if (ms > nowMs + MAX_CLOCK_SKEW_MS) return null;
  return ms;
}

/** Pull-side winner for one row present on both sides. */
export function resolvePullWinner(
  localUpdatedAt: string | undefined | null,
  remoteUpdatedAt: string | undefined | null,
): 'local' | 'remote' {
  const local = parseEditStamp(localUpdatedAt);
  const remote = parseEditStamp(remoteUpdatedAt);
  if (local !== null && remote !== null) {
    // Strictly newer wins; ties go to remote for convergence.
    return local > remote ? 'local' : 'remote';
  }
  if (local === null && remote !== null) return 'remote';
  if (local !== null && remote === null) return 'local';
  // Neither side parses: no ordering information — keep local
  // (historical behaviour); the push gate still protects remote.
  return 'local';
}

/**
 * Push-side gate for one row. `remoteUpdatedAt` is undefined when the
 * row is absent remotely (always push: nothing to clobber). Otherwise
 * this is exactly resolvePullWinner (§9 unified rule — see the table
 * above): the push uploads precisely the rows the pull would keep.
 */
export function shouldPushRow(
  localUpdatedAt: string | undefined | null,
  remoteUpdatedAt: string | undefined | null,
): boolean {
  if (remoteUpdatedAt === undefined) return true;
  return resolvePullWinner(localUpdatedAt, remoteUpdatedAt) === 'local';
}

export interface PushGateResult<T> {
  /** Rows the push may upsert (absent remotely, or strictly newer). */
  toUpsert: T[];
  /** Rows present remotely that this device must NOT overwrite. */
  skipped: T[];
}

/**
 * Partition one collection's local rows through the push gate.
 * `remoteStamps` maps remote row id → its `updated_at` (null when the
 * column value is missing); ids absent from the map are absent
 * remotely. Pure function: the push path tests this, not the network.
 */
export function filterRowsForPush<T extends { id: string; updatedAt?: string | null }>(
  rows: T[],
  remoteStamps: ReadonlyMap<string, string | null | undefined> | Record<string, string | null | undefined>,
): PushGateResult<T> {
  const lookup = (id: string): string | null | undefined => {
    if (remoteStamps instanceof Map) return remoteStamps.get(id);
    return (remoteStamps as Record<string, string | null | undefined>)[id];
  };
  const toUpsert: T[] = [];
  const skipped: T[] = [];
  for (const row of rows) {
    const remote = lookup(row.id);
    if (remote === undefined) {
      toUpsert.push(row);
    } else if (shouldPushRow(row.updatedAt, remote)) {
      toUpsert.push(row);
    } else {
      skipped.push(row);
    }
  }
  return { toUpsert, skipped };
}

/** Default stamp reader for pull rows: both local store rows and
 * remote-mapped rows carry `updatedAt` (sync.ts maps `updated_at`
 * into it on pull). Callers may pass their own reader. */
export type PullStampReader = (row: { id: string; updatedAt?: unknown }) => string | undefined | null;

export const defaultPullStampReader: PullStampReader = (row) =>
  typeof row.updatedAt === 'string' ? row.updatedAt : null;

/** Plan fields that have no column on `planned_workouts` (QA4-006). */
export interface PlanExtras {
  description?: string;
  goalTag?: string;
  intensityMode?: 'rpe' | 'percent';
  /** PR-B: coach block that created this plan (grouping label only). */
  coachBlockId?: string;
}

/**
 * Build the `extras` jsonb payload for a plan, or undefined when the plan
 * carries none of the column-less fields (so rows stay clean).
 */
export function buildPlanExtras(plan: {
  description?: string;
  goalTag?: string;
  intensityMode?: 'rpe' | 'percent';
  coachBlockId?: string;
}): PlanExtras | undefined {
  const extras: PlanExtras = {};
  if (typeof plan.description === 'string' && plan.description) extras.description = plan.description;
  if (typeof plan.goalTag === 'string' && plan.goalTag) extras.goalTag = plan.goalTag;
  if (plan.intensityMode === 'rpe' || plan.intensityMode === 'percent') {
    extras.intensityMode = plan.intensityMode;
  }
  if (typeof plan.coachBlockId === 'string' && plan.coachBlockId) {
    extras.coachBlockId = plan.coachBlockId;
  }
  return Object.keys(extras).length > 0 ? extras : undefined;
}

/**
 * Read a plan's column-less fields back out of a remote row's `extras`
 * payload. Tolerates a missing column (undefined), a null payload, and
 * malformed values — anything unrecognized is dropped, never thrown.
 */
export function planFieldsFromExtras(extras: unknown): PlanExtras {
  if (!extras || typeof extras !== 'object' || Array.isArray(extras)) return {};
  const e = extras as Record<string, unknown>;
  const out: PlanExtras = {};
  if (typeof e.description === 'string' && e.description) out.description = e.description;
  if (typeof e.goalTag === 'string' && e.goalTag) out.goalTag = e.goalTag;
  if (e.intensityMode === 'rpe' || e.intensityMode === 'percent') {
    out.intensityMode = e.intensityMode;
  }
  if (typeof e.coachBlockId === 'string' && e.coachBlockId) {
    out.coachBlockId = e.coachBlockId;
  }
  return out;
}

/**
 * Tombstones that the server has confirmed gone: any tombstoned id that is
 * neither in the local list nor among the remaining remote ids needs no
 * further protection and can be pruned.
 */
export function prunableTombstones(
  tombstonedIds: Iterable<string>,
  localIds: Iterable<string>,
  remoteIds: string[],
): string[] {
  const local = new Set(localIds);
  const remote = new Set(remoteIds);
  const pruned: string[] = [];
  for (const id of tombstonedIds) {
    if (!local.has(id) && !remote.has(id)) pruned.push(id);
  }
  return pruned;
}

/**
 * Sync convergence S1/S2 — delete-vs-edit ordering.
 *
 * Until now deletions were NOT stamp-gated (see the KNOWN RESIDUALS
 * note above): a local tombstone deleted the server row regardless of
 * stamps, so an older delete could erase a newer edit from another
 * device, and a device that never saw the tombstone kept its copy and
 * re-uploaded it (deletions never converged). The fix is a
 * server-stamped tombstone layer (public.sync_tombstones, migration
 * 2026110501): every deletion carries WHEN it happened, and the
 * delete-vs-edit question is decided by the same newest-wins rule as
 * edits — with the helpers below as the whole decision surface, so
 * the rule is vitest-pinnable without a Supabase client:
 *
 * - `resolveDeleteVsEdit(deletedAt, remoteUpdatedAt)`:
 *   - remote stamp missing/unparseable → 'delete' (the row cannot
 *     prove it is newer than the deletion).
 *   - deletedAt missing/unparseable and the other side's stamp
 *     parses → 'keep': the provable edit wins over an unprovable
 *     delete. (Legacy LOCAL tombstones — recorded before stamps
 *     existed — are special-cased by the callers and never reach
 *     this rule: partitionTombstonesForPush gives them the
 *     pre-convergence always-delete semantics, and the pull filter
 *     always applies them. Server tombstone rows always carry a
 *     deleted_at, so an unparseable one is a malformed row.)
 *   - both parse → strictly-older edit loses ('delete'); a tie goes
 *     to the deletion ('delete'): the tombstone is an explicit act
 *     stamped at the same instant as the last known edit, and giving
 *     ties to the delete makes two devices converge on the same
 *     answer instead of flip-flopping.
 * - Clock skew (DI-08.5) applies here exactly as it does to edits:
 *   "newer" is judged by device clocks; the server only stores the
 *   stamp the deleting device supplied.
 */

/** The five synced collections deletions converge for (sync table names). */
export type TombstoneCollection =
  | 'planned_workouts'
  | 'personal_records'
  | 'workouts'
  | 'meals'
  | 'body_metrics';

/** One deletion, stamped. `deletedAt` is null for legacy (pre-stamp) tombstones. */
export interface StampedTombstone {
  id: string;
  deletedAt: string | null;
}

/** Key under which a tombstone's stamp lives in the store's stamp map. */
export function tombstoneStampKey(collection: TombstoneCollection, id: string): string {
  return `${collection}:${id}`;
}

/** Pair bare tombstone ids with their stamps from the store's stamp map. */
export function stampedTombstones(
  ids: Iterable<string>,
  stamps: Record<string, string> | null | undefined,
  collection: TombstoneCollection,
): StampedTombstone[] {
  const out: StampedTombstone[] = [];
  for (const id of ids) {
    out.push({ id, deletedAt: stamps?.[tombstoneStampKey(collection, id)] ?? null });
  }
  return out;
}

/** Delete-vs-edit for one record: does the tombstone beat this stamp? */
export function resolveDeleteVsEdit(
  deletedAt: string | undefined | null,
  remoteUpdatedAt: string | undefined | null,
): 'delete' | 'keep' {
  const remote = parseEditStamp(remoteUpdatedAt);
  if (remote === null) return 'delete';
  const deleted = parseEditStamp(deletedAt);
  if (deleted === null) return 'keep';
  return deleted >= remote ? 'delete' : 'keep';
}

/**
 * Pull-side filter set: which local tombstones still block a remote
 * row from being merged/adopted. A tombstone is INACTIVE when the
 * remote row's edit is newer than the deletion (the edit resurrects
 * the record): the caller drops those tombstones locally and lets
 * the row through. Ids absent from `remoteStamps` have no remote row,
 * so their tombstones stay active (nothing to resurrect from here).
 */
export function effectiveTombstones(
  tombstones: StampedTombstone[],
  remoteStamps: ReadonlyMap<string, string | null | undefined>,
): { active: StampedTombstone[]; resurrectedIds: string[] } {
  const active: StampedTombstone[] = [];
  const resurrectedIds: string[] = [];
  for (const tomb of tombstones) {
    const remote = remoteStamps.get(tomb.id);
    if (remote !== undefined && resolveDeleteVsEdit(tomb.deletedAt, remote) === 'keep') {
      resurrectedIds.push(tomb.id);
    } else {
      active.push(tomb);
    }
  }
  return { active, resurrectedIds };
}

/**
 * Apply tombstones learned from the server (another device's
 * deletions) to LOCAL rows: a row is removed when its own stamp does
 * not beat the tombstone's deleted_at; a strictly newer local edit
 * keeps the row and marks the tombstone resurrected (the caller
 * clears the server tombstone and the record re-uploads on push).
 */
export function applyRemoteTombstones<T extends { id: string; updatedAt?: string | null }>(
  localRows: T[],
  remoteTombstones: StampedTombstone[],
): { kept: T[]; removedIds: string[]; resurrectedIds: string[] } {
  const byId = new Map(remoteTombstones.map((t) => [t.id, t]));
  const kept: T[] = [];
  const removedIds: string[] = [];
  const resurrectedIds: string[] = [];
  for (const row of localRows) {
    const tomb = byId.get(row.id);
    if (!tomb) {
      kept.push(row);
      continue;
    }
    if (resolveDeleteVsEdit(tomb.deletedAt, row.updatedAt) === 'keep') {
      kept.push(row);
      resurrectedIds.push(row.id);
    } else {
      removedIds.push(row.id);
    }
  }
  return { kept, removedIds, resurrectedIds };
}

/**
 * Push-side partition of one collection's local tombstones:
 * - `toDelete`: the record is still on the server and the tombstone
 *   beats its stamp — delete the row, then record the tombstone
 *   server-side before pruning locally.
 * - `toConfirm`: the record is already gone from the server — the
 *   deletion only needs recording server-side so other devices learn
 *   of it; prune locally once recorded (or, with the tombstone layer
 *   unavailable, once absence is confirmed — the pre-convergence
 *   behaviour).
 * - `keptByEdit`: a newer remote edit beat the tombstone — drop the
 *   local tombstone without deleting; the pull resurrects the record.
 * Ids that are local again (re-added after deletion) are skipped
 * entirely — they are not tombstones any more.
 */
export function partitionTombstonesForPush(
  tombstones: StampedTombstone[],
  localIds: Iterable<string>,
  remoteStamps: ReadonlyMap<string, string | null | undefined>,
): { toDelete: string[]; toConfirm: string[]; keptByEdit: string[] } {
  const local = new Set(localIds);
  const toDelete: string[] = [];
  const toConfirm: string[] = [];
  const keptByEdit: string[] = [];
  for (const tomb of tombstones) {
    if (local.has(tomb.id)) continue;
    const remote = remoteStamps.get(tomb.id);
    if (remote === undefined) {
      toConfirm.push(tomb.id);
    } else if (tomb.deletedAt === null) {
      // LEGACY tombstone (recorded before stamps existed): it
      // carries no ordering information, so it keeps the
      // pre-convergence always-delete semantics — downgrading it to
      // "loses to any stamped edit" would silently drop deletions
      // made before the upgrade. Legacy tombstones prune on their
      // first successful push, so the S2 exposure for them is one
      // sync. (Pull-side filtering treats them the same way.)
      toDelete.push(tomb.id);
    } else if (resolveDeleteVsEdit(tomb.deletedAt, remote) === 'delete') {
      toDelete.push(tomb.id);
    } else {
      keptByEdit.push(tomb.id);
    }
  }
  return { toDelete, toConfirm, keptByEdit };
}

/**
 * Push upsert filter for the tombstone layer: rows another device
 * has deleted (server tombstone beats the row's own stamp) must not
 * be re-uploaded by this device's push — that re-upload was the S1
 * resurrection path. Rows whose edit beats the tombstone pass
 * through (they resurrect the record; the pull clears the server
 * tombstone).
 */
export function filterOutServerDeleted<T extends { id: string; updatedAt?: string | null }>(
  rows: T[],
  serverTombstones: StampedTombstone[],
): T[] {
  if (serverTombstones.length === 0) return rows;
  const byId = new Map(serverTombstones.map((t) => [t.id, t]));
  return rows.filter((row) => {
    const tomb = byId.get(row.id);
    if (!tomb) return true;
    return resolveDeleteVsEdit(tomb.deletedAt, row.updatedAt) === 'keep';
  });
}
