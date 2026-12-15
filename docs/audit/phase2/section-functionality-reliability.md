# Phase 2 Re-Audit — Functionality (Section 1) + Reliability (Section 7)

Branch `fix/preplay-audit` @ 320c789. Read-only re-audit: every original
BLOCKER/HIGH (FUNC-1..32, REL-1..5) re-checked against current code, not
commit messages. Tests run this session: batch3/4/5a/5b(×3)/6/8/9/11a-sync
(180 tests, pass), batch11a-workout/voice/share, batch12a, account-deletion,
reset-purge-broadcast, logout-onboarding, barcode-route (174 tests, pass),
plus throwaway probes in /tmp (results quoted inline).

Verdict key: HOLDS = fix present in current code + a test that would catch
regression. REOPENED = bug class still reproduces. "HOLDS (code)" =
correct in repo, still gated on migration/deploy/device as the ledger says.

## Verdict table

| ID | Verdict | Evidence (current code + regression test) |
|---|---|---|
| FUNC-1 BLOCKER | HOLDS (code, migration unapplied) | Migration `supabase/migrations/2026121501…sql:60-121` converts 9 row tables to PK (user_id,id) with dup/null pre-flight; client upserts `user_id,id` with 42P10 fallback (`sync.ts:1467`, coach_blocks twin ~4935). tests/batch4-sync-engine. Live collision persists until owner runs migration — ledger FIXED-NEEDS-MIGRATION is accurate. |
| FUNC-2 BLOCKER | **REOPENED (partial)** | Original six pull reads fixed: `assertPullSucceeded` sync.ts:63, called sync.ts:3223 before merge/push/wipe. BUT the two singleton reads added by FUNC-6/8 repeat the exact bug class: coach_blocks (sync.ts:~3240) and user_state (sync.ts:3260-3283) swallow ANY error as "no remote state", indistinguishable from missing-table. See P2-F2 — on cross-account switch a transient read failure resets local slices, then a later push can clear the cloud singleton. |
| FUNC-3 BLOCKER | HOLDS | `withCorruptBlobQuarantine` persist-sanitize.ts:507 + `quarantineCorruptBlob`:475 (quota retry drops older quarantines); onRehydrate error path unblocks hydration store.ts:5624. tests/batch3-storage-safety (21). |
| FUNC-4 HIGH | HOLDS (code) | extras push/pull mappers sync.ts:231-320, `extrasFields`:749 authoritative-when-present, `preserveLocalOnlyFields`:759 same-device layer works pre-migration. tests/batch4. Cross-device field carry still needs migration extras columns. |
| FUNC-5 HIGH | HOLDS | dirtyDuringSync set in subscription sync.ts:2318-2330, consumed on success, survives failure (sync.ts:2065). Caveat: singleton divergence stamps are NOT recorded during sync (early return sync.ts:2331) — feeds P2-F3. tests/batch4. |
| FUNC-6 HIGH | HOLDS | `decideSingletonSync` sync.ts:627; push path stamp-gated incl. clear propagation sync.ts:4860-4955. tests/batch4. (Transient-read hole is P2-F2, not the gate itself.) |
| FUNC-7 HIGH | HOLDS | `sanitizeStateSlices` persist-sanitize.ts:182 wired into merge store.ts:5936-5948 and import store.ts:5012. Residual: map/defaulted slice *values* unchecked (gymLogs/dailyCheckins/trainingDecisions inner shapes, coach/xp inner fields on rehydrate) — corrupt inner values pass; no crash reproduced, not counted as reopen. tests/batch3. |
| FUNC-8 HIGH | HOLDS (code) | user_state singleton sync.ts:803-1010, sanitize-on-adopt `userStateSlicesFromPayload`:953, per-user meta keys:973; profiles DOB/user_mode in migration:130-131; deletion purge includes user_state (delete-account/route.ts:99). tests/batch4 fresh-device restore. Restore completeness still migration-gated. |
| FUNC-9 HIGH | HOLDS | PUSH_CHUNK_SIZE=200 sync.ts:1442, chunked upserts/deletes :4116/:4154, permanent codes incl. 21000 :1372, split-retry 57014/413 :1481. tests/batch4. |
| FUNC-10 HIGH | HOLDS | Leader guard sync.ts:2106-2113 (shouldSuppressWrites + isOtherLeaderActive) at sync/push entries; persist write guard store.ts:1700-1720. tests/batch4. |
| FUNC-11 HIGH | HOLDS | Adapt: isLogged gate lifter-twin.ts:792; time trim pending-only :813-850; equipment split keeps logged under original :900-933, fully-logged no-op; readiness RPE cap pending-only :948-950. tests/batch5a. (Load derivation nit: P2-F7.) |
| FUNC-12 HIGH | HOLDS | clearAllData spreads buildFreshHistoryState store.ts:4644-4665 + purge + leader re-claim + purge marker :4675-4700. tests/batch3 + reset-purge-broadcast. Sibling paths not covered: P2-F1, P2-F4. |
| FUNC-13 HIGH | HOLDS | autoStart intent only (WorkoutPage.tsx:1577-1589 region; Home resume sets it explicitly), autosave meaningful-content + ownership rule store.ts:1220-1295. tests/batch5a. Stale-resume bypass via Home: P2-F5. |
| FUNC-14 HIGH | HOLDS | draftNeedsReplaceConfirm store.ts:1250 wired Home/WorkoutPage guardDraftReplace. Same-plan = resume by design — but see P2-F5 for stale same-plan. tests/batch5a. |
| FUNC-15 HIGH | HOLDS | applyVoiceResultToExercises voice-logger.ts:477: exact-name only, explicit set must exist, completed never overwritten, spoken→set unit conversion + clamp. tests/batch5b-voice (225 lbs→102.1 kg). Warmup targeting nit: P2-F8. |
| FUNC-16 HIGH | HOLDS | VoiceSessionGuard voice-logger.ts:593 generation + transcript dedupe; modal checks after awaits. tests/batch5b-voice. Modal close-during-fetch still not render-tested (ledger honest). |
| FUNC-17 HIGH | HOLDS | TrainingDecision.unit stamped on generate paths; ledger compares canonical kg. tests/batch5b-units-backup. Legacy unitless decisions remain display-unit assumption (documented). |
| FUNC-18 HIGH | HOLDS | Implement-relative fatigue floor in lifter-twin; lateral-raise/pull-up cases pinned tests/batch5b-units-backup. |
| FUNC-19 HIGH | HOLDS | getNextSessionTarget workout-engine.ts:230 normalizes units, same-set pairing, warm-ups excluded. tests/batch5b-units-backup + calc-audit-gaps. |
| FUNC-20 HIGH | HOLDS | LogPast opens empty (LogPastWorkoutModal.tsx:81-86), reset per open, idempotent save, unit conversions. tests/batch5a. UI flow device-verify still owed. |
| FUNC-21 HIGH | HOLDS | computeSessionBest pr-reevaluation.ts:85 strictly-past filter; replay/edit callers :297-304. tests/batch5a. |
| FUNC-22 HIGH | HOLDS | displayPairs carry exerciseIndex WorkoutPage.tsx:2912-2954; single reconcile path. tests/completed-set-edit (source pin updated with reason). |
| FUNC-23 HIGH | HOLDS | onboarding-staging.ts:71-147 stage/apply order trainingProfile→profile→macroGoals→goals→userMode; plan-offer minor-clamped display :147. Onboarding.tsx writes only via applyPendingProfile :795-822. tests/batch5b-onboarding. |
| FUNC-24 HIGH | HOLDS | PR outcomes computed, minted after onFinish ActiveWorkoutScreen.tsx:2020,2121-2122. tests/batch5a. |
| FUNC-25 HIGH | HOLDS | addWorkout store.ts:2516 boundary sanitize + duplicate/invalid early no-op before side effects; flushMainStorePersist on finish :2939. tests/batch5a. |
| FUNC-26 HIGH | HOLDS | exportFullBackupJSON(liveState) storage.ts:427, null on empty/corrupt, callers gate toast/record. tests/batch5b-units-backup. |
| FUNC-27 HIGH | HOLDS | Shared sanitizeStateSlices on import store.ts:5012, future-major backup rejected :5000-5007, skipped count surfaced. tests/batch3/5b. |
| FUNC-28 HIGH | HOLDS | BACKUP_STATE_FIELDS storage.ts:240-303 incl. coach/tombstoneStamps/draft/goal prefs; import restores coach/DOB/avatar/sources store.ts:5472-5530; side-data on all paths. Export→wipe→import round-trip test batch5b. Residual: import merges dailyCheckins/customExerciseMuscles over current (store.ts:5465,5472) — pre-import entries absent from backup survive a restore; minor, noted not filed. |
| FUNC-29 HIGH | HOLDS (code) | Generation token BarcodeScannerModal.tsx:66,188,281 checked after awaits; single-lookup lock. Camera on/off still needs device (ledger FIXED-NEEDS-DEVICE accurate). |
| FUNC-30 HIGH | HOLDS | derivePerServing barcode-scanner.ts:147 shared by catalog/OFF/client openfoodfacts.ts:42,154. tests/batch6 + barcode-route. |
| FUNC-31 HIGH | HOLDS | nextFoodItemOnUnitChange macros.ts:1235 gram-equivalent conversion, servingGrams override, non-DB rows verbatim. tests/batch6. |
| FUNC-32 HIGH | HOLDS | addPlannedWorkout scheduleToday opt-in store.ts:3397; import-only paths don't touch schedule. tests/batch5a. |
| REL-1 HIGH | HOLDS (code, needs deploy) | /sw.js route handler src/app/sw.js/route.ts (no-store, SHA-stamped via next.config.js:25 + runtime fallback), install-time shell discovery sw-template.ts:86-130, per-asset fail-soft precache. tests/batch8. Live precache verify after deploy still owed. |
| REL-2 HIGH | HOLDS | maxDuration on all 13 API routes (grep: 13/13) + /sw.js 15s. Plan-limit confirm remains owner ops. |
| REL-3 HIGH | HOLDS | fetchWithTimeout supabase/fetch-timeout.ts:24-27 (client 15s), server clients 8s. tests/batch8. |
| REL-4 HIGH | HOLDS (code, needs device) | export-file.ts:82-112 native Filesystem+Share, cancel ≠ success, web blob path unchanged. Device verify owed. |
| REL-5 HIGH | HOLDS | captureException in both boundaries (error.tsx:23, global-error.tsx:27), global handlers error-report.ts:69-82, consent checked per event :49. Quality defect: P2-F6. |

PERF-3 (debounced persist, hunt area): trailing 400ms/max-wait 2s,
flush on pagehide/visibility/addWorkout/import, cancel on purge/import/
logout-clear, purge-marker abort — debounced-persist.ts:66-187,
store.ts:1751-1782. tests/batch9 (8). Residuals in P2-F9.

## New findings (ranked)

### P2-F1 HIGH — Account-deletion local wipe skips keys, never cancels pending persist, never resets memory or other tabs
`src/components/DeleteAccountView.tsx:265-288` wipeLocalData:
1. Remove-while-iterating: `for i<localStorage.length` + removeItem shifts
   indices, skipping every other ascend_/sb- key. Probe (node simulation
   of the exact loop): remaining = [ascend_coach_chat_v1, sb-auth-token,
   ascend_sync_meta]. Survivors can include ascend_progress_photos_v1
   (loaded synchronously at store creation), ascend_archived_history,
   ascend_emergency_snapshot (boot disaster-recovery resurrects profile/
   workouts), ascend_custom_barcodes, sync meta.
2. No cancelMainStorePersist() — a debounced write scheduled <2s before
   deletion flushes after the wipe and recreates ascend_store in full.
3. No in-memory reset, no purge marker, no cache purge — other open tabs
   keep the deleted user's state and rewrite it on next set(); SW shell
   cache (incl. cached navigations) survives.
Impact: user deletes account, is told data purged; photos/archive/snapshot
can greet the next person on the device or resurrect on relaunch. This is
the FUNC-12/B1b class on the one path that most promises erasure.
Fix sketch: reuse purgeLocalAppData() (storage.ts:85, already cancels
persist + purges caches) + clearAllData() for memory/marker/convergence;
collect keys before removing.

### P2-F2 HIGH — Singleton pull errors read as "no remote": transient failure on account switch can push an empty user_state/coach_blocks over cloud
sync.ts:3240-3283: any coach_blocks/user_state read error (network, 5xx,
timeout — not just missing table) → "no remote state". On cross-account
switch the reset slate then stands (buildCrossAccountResetUpdates), push
is skipped that cycle, profile now belongs to account B. Next sync:
decideSingletonSync with B's pre-existing meta (sig=old B state,
remoteStamp=unchanged remote) → localChanged, !remoteChanged →
keep-local (probe-verified), and the push path (sync.ts:4955-5100)
upserts the empty/reset document over B's cloud macroGoals, schedule,
XP, streak, check-ins, coach. Subscription also stamps localEditedAt on
the reset, making it look intentional. Requires: B previously synced on
this device (meta exists) + transient singleton read failure during the
switch sync. Same-account variant is safe (no reset).
Fix sketch: distinguish missing-table codes (isMissingCoachBlocksTable)
from other errors; on other errors abort the cycle like
assertPullSucceeded, or at minimum suppress singleton push until a
successful singleton read this session. This reopens FUNC-2's class for
the FUNC-6/8 layers.

### P2-F3 MEDIUM — tombstoneStamps ride inside userStateSignature, contrary to the design comment
userStatePayloadFromState (sync.ts:828-850) comment says stamps "must stay
out of the signature/empty/adopt gate", but userStateSignature (:925)
stringifies the whole payload including tombstoneStamps. Probe:
sig(fresh) ≠ sig(fresh+one stamp); isUserStateEmpty(fresh+stamp)=false.
Consequences: (a) a delete-only divergence makes localChanged true with
localEditedAt never stamped (subscription tracks only slice keys,
sync.ts:2347) → both-changed vs a remote slice edit resolves keep-local
(probe-verified: localEditedAt null → NaN → keep-local) and pushes stale
slices over the other device's edit; (b) stamp-only state is "non-empty",
so the fresh-device empty protections don't apply to it.
Fix sketch: signature over {v, slices} only; empty-check likewise.

### P2-F4 MEDIUM — logout({clearLocalData:true}) hand-list leaves draft/schedule/goals/check-ins/gymLogs/tombstones in memory
store.ts:4726-4775 resets a hand-listed subset, cancels pending persist,
removes ascend_store — but probe-verified residue: activeWorkoutDraft,
weeklySchedule, gymLogs, dailyCheckins, goals, tombstoneStamps,
deletedWorkoutIds all survive; the next set() re-persists them under the
next profile. Exactly FUNC-12's bug in the sibling path clearAllData was
fixed for. Reachability today: only via syncEngine.signOut({clearLocalData:
true}) (sync.ts:2830), no current UI caller (Settings passes false) — a
latent trap for the next caller, hence MEDIUM not HIGH.
Fix sketch: spread buildFreshHistoryState() like clearAllData.

### P2-F5 MEDIUM — Home same-plan Start silently resumes a stale draft and refreshes its savedAt, defeating the 12h stale prompt
HomePage.tsx:495-501: draft with logged work + same planId → saveWorkoutDraft
{...draft, autoStart:true, savedAt:now} + navigate; WorkoutPage autoStart
effect opens it directly, bypassing handleResumeClick's isStaleDraft prompt
(WorkoutPage.tsx:1552). Plan IDs recur weekly, so tapping Start on today's
Push resumes Monday's half-logged Push (old session date → backdated
workout on finish), and each tap refreshes savedAt so it never goes stale.
No confirm, no stale warning — the FUNC-13/14 protections don't cover this
entry point.
Fix sketch: same-plan resume only when draft is same-day/not stale;
otherwise route through stale/replace confirm; don't refresh savedAt on
resume intent.

### P2-F6 LOW — Scrubbed Sentry errors lose their stack; grouping/diagnosis near-useless
error-report.ts:53-58 builds `new Error(scrubbedMessage)` — stack points at
reportClientError for every crash, so Sentry groups unrelated boundary/
rejection errors together and no culprit frame survives. (Possible double
capture with the loader's default global handlers is UNVERIFIED.)
Fix sketch: scrub message but copy/redact original stack frames, or set
fingerprint from digest+context.

### P2-F7 LOW — Adapt equipment swap derives substitute load from sets[0] (often the warm-up)
lifter-twin.ts:886-899: targetWeight = currentEx.sets[0]?.weight; with a
40kg warm-up before 100kg working sets, dumbbell substitute prescribes
~14kg instead of ~35kg. Summary says "select by feel", so impact is a bad
starting prescription, not data loss.
Fix sketch: derive from max non-warmup pending/logged set.

### P2-F8 LOW — Voice log targets a pending warm-up set
voice-logger.ts:528-531: first incomplete non-skipped set includes warm-ups;
voice-logging the first working set while a warm-up is pending writes the
working weight onto the warm-up (excluded from PR/adherence math).
Fix sketch: prefer first incomplete non-warmup set; fall back to warm-up
only if none.

### P2-F9 LOW — Debounced persist: leader-loss flush silently drops pending write; purge-abort clock refreshes on edit
debounced-persist.ts:84-93 flush clears pending before underlying setItem;
if leadership was lost inside the 400ms window the leader guard suppresses
the write and the edit is gone from disk (old immediate write would have
landed while still leader). Separately, scheduledAt refreshes on every
setItem (:117), so the purge-marker abort (store.ts:1768) only catches
writes idle since before the purge; a tab that missed the storage-event
convergence (frozen/BFCache) and keeps editing writes pre-purge state
with a post-purge timestamp. Both bounded (400ms window; convergence
listener exists), hence LOW.
Fix sketch: on suppressed flush keep pending for takeover rehydrate
decision; abort check against firstPendingAt, not last scheduledAt.

## Round-trip verification results

- Backup export→wipe→import: batch5b-units-backup round-trip test passes
  (coach, DOB, tombstoneStamps, draft, goal prefs restored); field list vs
  partialize diff checked by reading both — only athleteModel (derived,
  documented) and tab fields absent from backup. Import merge-residue
  noted under FUNC-28.
- Sync pull/push/switch: batch4 + batch11a-sync pass; cross-account reset
  builder + archive-first + barcode/photo removal read at sync.ts:3436-3495.
  Failure-mode probes found P2-F2/P2-F3 above — happy path holds, error
  path does not.
- Deletion: server purge list covers user_state/coach_blocks
  (delete-account/route.ts:84-101); sync_tombstones covered by auth FK
  cascade. Local wipe FAILS as P2-F1 (probe-verified key skipping).
- Logout/clear: clearAllData + purge broadcast tests pass; logout-clear
  residue probe-verified as P2-F4.
- SW: template/route read end-to-end; batch8 passes. Navigation branch
  caches any 200 navigation URL (incl. query strings) in the shell cache —
  combined with P2-F1's missing cache purge, a deletion-link URL can
  persist in Cache Storage; noted, not separately filed.
- Error reporting: consent gate + boundaries verified in code; stack loss
  P2-F6. Live Sentry receipt still owner-verify post-deploy.
