# ASCEND Pre-Play Audit Ledger — 2026-12-14

Source: 7 section reports (~/workspace/audit-2026-12-14/). Status: OPEN / FIXED-VERIFIED / FIXED-NEEDS-DEVICE / DEFERRED(reason) / RESOLVED.
Scope decisions (owner): v1 without Health Connect; v1 without exact alarms; bundled shell + absolute API base; keep all features.

| ID | Severity | Batch | Status | Evidence / test |
|---|---|---|---|---|
| TOOL-1 | HIGH | 1 | FIXED-VERIFIED | eslint ignores public/mediapipe/** (2 false-positive errors) |
| TOOL-2 | HIGH | 1 | FIXED-VERIFIED | Monday fixture bug tests/coach-engine.test.ts:634 |
| TOOL-3 | MEDIUM | 1 | DEFERRED | middleware->proxy rename REVERTED 2026-10-29: Node-runtime proxy deadlocked POST routes on Vercel preview (documented src/middleware.ts:5-13). Retest on preview deployment before release; middleware convention still supported in Next 16. |
| TOOL-4 | HIGH | 1 | FIXED-VERIFIED | security-integration tests skip cleanly w/o local DB + documented command |
| AND-1 | BLOCKER | 2 | FIXED-NEEDS-DEVICE | Bundled shell: capacitor webDir=out, server.url removed; npm run build:native static export proven (140 files, 6.12 MB, index.html). Offline launch verify on device. |
| AND-2 | BLOCKER | 2 | FIXED-NEEDS-DEVICE | src/lib/api-client.ts; all 14 /api fetch sites via apiFetch (grep zero direct); native base baked https://ascendtonext.vercel.app; middleware CORS allowlist https://localhost+capacitor://localhost, no credentials, tests/bundled-shell.test.ts. Live CORS verify after deploy. |
| AND-3 | BLOCKER | 2 | FIXED-NEEDS-DEVICE | Signing from gitignored keystore.properties (2a) + build-aab.sh/.ps1 now build:native -> cap sync -> bundleRelease. Signed AAB itself UNVERIFIED (no Gradle/keystore here) — owner first build. |
| AND-4 | BLOCKER | 2 | FIXED-NEEDS-DEVICE | Health plugin (only minSdk-26 floor) removed; remaining plugins verified <=24 in node_modules; app minSdk 24 consistent. Manifest merger itself UNVERIFIED (no Gradle in VM) — owner first build confirms. |
| AND-5 | HIGH | 2 | FIXED-NEEDS-DEVICE | @capacitor/browser Custom Tab + com.ascend.training://auth-callback deep link (manifest intent-filter, appUrlOpen, PKCE code + implicit tokens). Owner: Supabase redirect allowlist entry (docs/RELEASE.md §6). Device round trip owed. |
| AND-6 | HIGH | 2 | FIXED-VERIFIED | Health Connect removed entirely: plugin, permissions, rationale activity, Settings UI, i18n. No rationale page owed. |
| AND-7 | HIGH | 2 | FIXED-NEEDS-DEVICE | SCHEDULE_EXACT_ALARM + USE_EXACT_ALARM stripped via tools:node=remove; allowWhileIdle=false everywhere; reminder copy says timing approximate (en+hi). Merged-manifest + Doze timing verify on device. |
| AND-8 | HIGH | 2 | FIXED-NEEDS-DEVICE | src/lib/export-file.ts: native Filesystem cache + Share sheet, web blob download; success toast only on real success, cancel != success; delete-with-backup now awaits export. All 4 sites routed. Device verify owed. |
| PERF-1 | HIGH | 2 | FIXED-VERIFIED | out/ export 6.12 MB total, mediapipe absent (build script asserts); Form Coach loads wasm/model from production origin on native (first use online, documented). |
| FUNC-2 | BLOCKER | 3 | FIXED-VERIFIED | assertPullSucceeded throws on any of 6 pull reads before merge/push/wipe; cause preserved so classifySyncError stays honest (auth/offline); tests/batch3-storage-safety.test.ts. Live cross-account switch still device-verify. |
| FUNC-3 | BLOCKER | 3 | FIXED-VERIFIED | withCorruptBlobQuarantine adapter: corrupt/non-envelope blob copied verbatim to ascend_store_corrupt_<ts>, boot from defaults + disaster recovery, _hasHydrated resolves; onRehydrate error path unblocks. Tests incl. quota retry. |
| FUNC-12 | HIGH | 3 | FIXED-VERIFIED | clearAllData spreads buildFreshHistoryState + userMode reset; test asserts memory AND persisted blob fresh (draft/schedule/goals/check-ins/gymLogs). themeMode/notificationPreferences kept by design (device prefs). |
| FUNC-27 | HIGH | 3 | FIXED-VERIFIED | Shared sanitizeStateSlices on both import paths; corrupt rows dropped/repaired + counted, vault.rowsSkipped surfaced in DataVault/Settings (en+hi); future-major backup rejected. |
| FUNC-7 | HIGH | 3 | FIXED-VERIFIED | merge shape-coerces all slices via sanitizeStateSlices; corrupt slice defaults, rest survives; wrong-shape + pre-v4 legacy rehydrate tests. |
| FUNC-1 | BLOCKER | 4 | FIXED-NEEDS-MIGRATION | Composite PK migration 2026121501 + rollback written, NOT applied (owner: backup → approve → run, docs/RELEASE.md §7). Client upserts user_id,id with 42P10 fallback to id, learned per table; tests/batch4-sync-engine.test.ts. |
| FUNC-10 | HIGH | 4 | FIXED-VERIFIED | Leader guard at top of startSyncNow/syncPush/pushLocalData (shouldSuppressWrites + isOtherLeaderActive record check); follower/leader tests. |
| FUNC-4 | HIGH | 4 | FIXED-NEEDS-MIGRATION | extras jsonb (workouts/PRs/body_metrics) in 2026121501 + bare-retry pre-migration; same-device preserveLocalOnlyFields works pre-migration (tie/adopt cannot strip pain/hold flags); extras authoritative when present. Tests incl. pull-tie. |
| FUNC-5 | HIGH | 4 | FIXED-VERIFIED | dirtyDuringSync flag in subscription; consumed by markSyncSucceeded → debounced push; survives failure for backoff retry. Test. |
| FUNC-6 | HIGH | 4 | FIXED-VERIFIED | decideSingletonSync generalizes gate: empty is a settled state; push path stamp-gated (stale device cannot clobber), clear propagates, fresh-device empty never written. Coach-blocks test updated (empty-remote-newer now adopts — was the resurrection bug). |
| FUNC-8 | HIGH | 4 | FIXED-NEEDS-MIGRATION | user_state singleton (18 slices: macroGoals, weeklySchedule, water/creatine/gym logs, xp, streak, challenges, friendChallenges, runProgram, dailyCheckins, custom/favorite foods, prTargets, trainingProfile, weeklyReviews, goals, coach) + profiles.date_of_birth/user_mode in 2026121501; client feature-tolerant pre-migration (missing table/columns silent); sanitize-on-adopt; fresh-device restore test. NOT synced by design: progressPhotos (device-local), activeWorkoutDraft, tombstoneStamps (REL-15, batch 12). |
| FUNC-9 | HIGH | 4 | FIXED-VERIFIED | Dedupe by id, chunk 200, split-retry on 57014/413, permanent codes += 21000/22001/42804, chunked deletes/tombstone writes. Tests. |
| REL-3 | HIGH | 4 | FIXED-VERIFIED | fetchWithTimeout: client 15s, server rate-limit/quota/verifier 8s; timeout classifies server/retryable. Batch 8: remaining server clients (delete/feedback/dispatch/preferences/subscribe) also bounded 8s. |
| FUNC-11 | HIGH | 5 | FIXED-VERIFIED | Adapt trims/rewrites pending sets only (draft-semantics isLogged); logged RPE immutable, absent RPE never fabricated; equipment swap keeps logged sets under original movement, substitute gets remaining sets; fully-logged swap is no-op. tests/batch5a-workout-bugs.test.ts |
| FUNC-13 | HIGH | 5 | FIXED-VERIFIED | Explicit autoStart intent flag (Start actions only; autosave/pause construct drafts without it) replaces age/no-work heuristic — Pause stays paused. Autosave saves meaningful content (logged or prescription-deviating pre-first-set edits), clears own draft when emptied, keeps session date + planId/startedFromPlanId. Helper tests batch5a; device resume flow owed. |
| FUNC-14 | HIGH | 5 | FIXED-VERIFIED | draftNeedsReplaceConfirm guard on Home start / change-workout / coach Do-it-today / WorkoutPage plan+suggested starts; same-plan = resume, different plan with logged work = ConfirmationModal (en+hi train.replaceDraft*), confirm clears old draft before starting. Helper tests batch5a. |
| FUNC-15 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: VoiceWorkoutResult carries spoken unit (parser captures kg/lbs incl. kilo/pounds/Hindi; absent = profile default; AI parse-voice schema+prompt carry unit, clamp ceiling in spoken unit). Pure applyVoiceResultToExercises: exact exercise-name match only (no substring guess), explicit set must exist, completed set never overwritten (error toast en+hi voice.*), first incomplete non-skipped set otherwise, weight converted spoken→set unit. tests/batch5b-voice.test.ts (225 lbs→~102.1 kg). Alias names ("bench") now error instead of guessing — omit name to log to active exercise. |
| FUNC-16 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: VoiceSessionGuard generation token + transcript dedupe; modal begins on listen, invalidates on close, bails after every await if stale/closed; countdown + apply check isOpen; duplicate transcript processed once. Guard unit tests batch5b-voice; modal close-during-fetch not render-tested (no harness) — device check owed. |
| FUNC-17 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: TrainingDecision.unit added (all decision weights in decision.unit; deltaKg true kg); all 4 generate paths stamp unit; ledger top-set compares canonical kg (60 kg beats 100 lbs), recordedWeight stored in decision unit; prescription + decision card convert at edges. Legacy unitless decisions treated as already-in-display-unit (old unit unrecoverable). tests/batch5b-units-backup.test.ts |
| FUNC-18 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: fatigue reduction floor is implement-relative — empty-bar floor only for barbell work at/above bar weight; otherwise reduction clamps at >=0 and never above last weight (lateral raise 5 kg no longer prescribed 20 kg; pull-ups 0 stays 0). Tests batch5b-units-backup. |
| FUNC-19 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: getNextSessionTarget normalizes all sets into userUnit before comparing, rep target paired with top-weight set (same-set), warm-ups excluded (isWarmup threaded from ActiveWorkout/PostWorkoutTake/ai-coach); prefill converts history weight into target set unit (reps inherit same-set, P0-1 kept); getLastExercisePerformance callers pass userUnit. Tests batch5b-units-backup + calc-audit-gaps (DOTS/plate/levels kg+lbs pins). |
| FUNC-20 | HIGH | 5 | FIXED-VERIFIED | Log Past opens empty (no fabricated Bench/duration), full form reset per open, idempotent save guard; plan targetWeight converted from targetUnit (bodyweight added load kept), library defaultWeightKg converted kg->userUnit, no fabricated RPE on plan load. UI flow device-verify owed. |
| FUNC-21 | HIGH | 5 | FIXED-VERIFIED | computeSessionBest sessionDate filter (strictly past), replay passes strictly-earlier sessions (same-day = history order), edit planner history strictly past. Tests batch5a (future session cannot erase rep PR). |
| FUNC-22 | HIGH | 5 | FIXED-VERIFIED | History displayPairs carry unfiltered exerciseIndex into HistorySetChip; chip double-reconcile removed — updateWorkout reconcileDerivedPRs is the single path. Source pin updated in completed-set-edit.test.ts with reason. |
| FUNC-23 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: onboarding stages profile/goals/trainingProfile/macroGoals/userMode in pendingCommit (src/lib/onboarding-staging.ts); abandoning persists nothing, retry recomputes; apply order trainingProfile→profile→macroGoals→goals→userMode (profile before macroGoals so minor clamp never runs vs null; trainingProfile first so clamp uses staged activity); plan-offer shows minor-clamped target = what lands. tests/batch5b-onboarding.test.ts. Pre-existing profile-null+persisted-goals rows left alone (can't distinguish stale vs deliberately preserved; display+apply clamp them). Component flow not browser-exercised. |
| FUNC-24 | HIGH | 5 | FIXED-VERIFIED | PR outcomes computed aggregated per exercise (duplicate blocks once, NaN-safe gate), minted only after onFinish/addWorkout saves workout (ActiveWorkoutScreen + LogPast). Abandon/throw leaves no orphan PRs. |
| FUNC-25 | HIGH | 5 | FIXED-VERIFIED | addWorkout true no-op on missing/duplicate id + invalid date before set() (no XP/coach/streak side effects); boundary sanitize (null/nameless exercises dropped, weight finite>=0 with unit, reps int>=0, RPE 1-10); decision evaluate/generate only valid sets, once per exercise, never from session predating current decision. Tests batch5a. |
| FUNC-26 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: exportFullBackupJSON(liveState) snapshots useStore.getState() at click time (Settings + BackupNudge); returns null on empty/corrupt instead of '{}'; callers error-toast and skip recordBackupExported/success toast on null. Tests batch5b-units-backup (live beats stale blob, empty→null, corrupt→null); backup-nudge source pin updated to live-state call. |
| FUNC-28 | HIGH | 5 | FIXED-VERIFIED | Batch 5b: backup field list += autoRecalculateGoals/goalRecalcPromptSeen/goalDiagnostics/tombstoneStamps/activeWorkoutDraft; import restores coach (merged over initial), goal prefs/diagnostics, tombstone stamps, draft, profile dateOfBirth/bodyweightSource/heightSource/avatar (all validated; invalid dropped); DataVault restore now calls restoreBackupSideData (custom barcodes + progress photos). Export→wipe→import round-trip test batch5b-units-backup. |
| FUNC-32 | HIGH | 5 | FIXED-VERIFIED | addPlannedWorkout scheduleToday opt-in; import-only/duplicate/save-suggested never touch weeklySchedule; import-and-start + own-plan creation pass scheduleToday, import-and-start confirms replacement naming current vs imported plan (en+hi import.replaceToday*). Tests batch5a. |
| FUNC-29 | HIGH | 6 | FIXED-NEEDS-DEVICE | Batch 6: session generation token checked after every await in startCamera (getUserMedia/play/ZXing import/decode), native loop + watchdog stale-checked, lookup result dropped if close/reopen during fetch, manual+camera single-lookup lock. Logic traced; camera on/off needs real device. |
| FUNC-30 | HIGH | 6 | FIXED-VERIFIED | Batch 6: derivePerServing shared by catalog route, OFF v2/v0, client normalization (custom + API) and scannedProductToFoodItem; whey 36g scoop defaults 1 serving/140kcal. tests/batch6-nutrition-barcode.test.ts + barcode-route.test.ts. |
| FUNC-31 | HIGH | 6 | FIXED-VERIFIED | Batch 6: nextFoodItemOnUnitChange converts quantity via gram equivalents (gramsForUnit single source, servingGrams override for scanned products); clean DB rows re-estimate at converted qty, scanned/custom/edited rows keep macros verbatim. tests/batch6 (katori<->g, g->kg, serving<->g whey, unmatched oz). |
| LEG-1 | HIGH | 7 | FIXED-VERIFIED | Name removed from ai-context + coach-chat (field deleted); exact age replaced by minor flag; policy §2 lists exact context sent. Test-pinned (batch7). |
| LEG-2 | HIGH | 7 | FIXED-VERIFIED | Copy corrected to true order Groq→OpenRouter free→Gemini (privacy, terms, aiNotice en/hi, README, compliance). Code order kept (owner decision 2026-11-05 in ai-provider comment); disclosure now matches. |
| LEG-3 | HIGH | 7 | FIXED-VERIFIED | Report button per assistant message in CoachChatSection; all 6 generative surfaces test-pinned. |
| LEG-4 | HIGH | 7 | FIXED-VERIFIED | Privacy §1/§4 + Data Safety (compliance+README) list gender/height/diet/goals/DOB/avatar sync. |
| LEG-5 | HIGH | 7 | FIXED-VERIFIED | SHIVAM KUMAR (sole proprietorship) + support email in privacy §8 and terms §8. |
| LEG-6 | HIGH | 7 | FIXED-VERIFIED | README Data Safety table replaced; voice/mic copy corrected to transcript-to-AI truth. |
| SEC-1 | HIGH | 7 | RESOLVED-VERIFIED (live RLS clean 2026-12-14) | |
| PERF-5 | HIGH | 8 | FIXED-VERIFIED | Shell-only precache (discovered), lazy chunks cache-first in persistent ascend-static-v1 (kept across deploys, trimmed 160), no per-deploy 4.5MB re-download; banner-governed activation + chunk-error guarded reload. |
| REL-1 | HIGH | 8 | FIXED-NEEDS-DEPLOY | /sw.js served by route handler (src/app/sw.js/route.ts + src/lib/sw-template.ts), SHA-stamped via next.config env; precache = shell + chunks discovered from served HTML at install. generate-sw/assert-sw/prebuild/postbuild removed. Fresh-order build + served /sw.js verified locally; live precache verify after deploy (owner). |
| REL-2 | HIGH | 8 | FIXED-VERIFIED | maxDuration on all 13 API routes + /sw.js: AI+dispatch 30s (15s chain + bounded pre-checks, Hobby-valid), others 15s. Owner: confirm plan limit in Vercel dashboard. |
| REL-4 | HIGH | 8 | FIXED-NEEDS-DEVICE | Same fix as AND-8 (export-file.ts); false-success backup toast eliminated, cancel/failure honest. Device verify owed. |
| REL-5 | HIGH | 8 | FIXED-VERIFIED | captureException in both boundaries + unhandledrejection/window-error handlers, all consent-gated per event + scrubbed; server structured logs always, Sentry envelope only with x-ascend-diagnostics consent header from apiFetch. Owner: verify Sentry receives test error post-consent after deploy. |
| PERF-2 | HIGH | 9 | FIXED-VERIFIED | Server page + ClientApp; AppShell (brand+skeleton+tab bar) prerendered in initial HTML (verified in built index.html: ASCEND/Today/Train/Progress/Fuel/You present, 17,681 B). Layout-mirroring shell, no splash-only LCP. Real-device LCP/CLS UNVERIFIED (Phase 2 Lighthouse). |
| PERF-3 | HIGH | 9 | FIXED-VERIFIED | Debounced persist (src/lib/debounced-persist.ts): trailing 400 ms, max-wait 2 s, stringify+write deferred; flush on pagehide/beforeunload/visibility-hidden + addWorkout/import; cancel on purge/import-blob/logout; purge-marker abort for pre-purge pending writes (B1b class); getItem reads disk + cancels pending (follower takeover). 8 new tests; quota/purge/FUNC-12 tests updated to flush boundary. |
| PERF-4 | HIGH | 9 | FIXED-VERIFIED | useSupabaseSync lazy shell: engine+supabase-js dynamic-imported only with session evidence (sb-*-auth-token / OAuth callback) or explicit auth action; ai-client-auth dynamic; page init gated; Settings idle-preload gated. Measured: initial JS 2,070,411→1,683,574 B raw (−387 KB), gzip 597,999→496,407 B; supabase-js chunk 244,045 B + sync engine chunk lazy-only (gotrue/GoTrueClient/pendingMergeChoiceFor absent from initial set). |
| PERF-6 | HIGH | 9 | FIXED-VERIFIED | ElapsedTimer leaf owns 1 s tick; root elapsed state/interval removed; sessionStats duration derived from sessionStartTime, refreshed on finish-modal open; finish recomputes (J2.3). Rest-timer tick still at root (useRestTimer owns chime/scheduling) — remainder noted. |
| UX-1 | HIGH | 10 | FIXED-NEEDS-DEVICE | Capacitor backButton listener -> handlers -> closeTopmostModal (all useModalA11y modals) -> stack/home/double-back exit; onboarding step handler; decideBackAction + stack tests |
| UX-2 | HIGH | 10 | FIXED-VERIFIED | chalk-on-dim override removed; preset accent/on tokens all ≥4.5 (dark 4.77-8.55); batch10 contrast tests |
| AND-10 | MEDIUM | 11 | FIXED-VERIFIED | SW registration skipped on native (ServiceWorkerRegister Capacitor guard); native export contains no sw.js. |
| AND-11 |MEDIUM|11| FIXED-NEEDS-DEVICE | .page safe-area-inset-top (UX-14) + utility overrides removed (Home/Profile/Settings), inset-aware fixed shells (offline banner, sticky headers, workout/run headers, modal overlays, onboarding progress). Android 15/16 edge-to-edge visual pass owed on device. |
| AND-12 |MEDIUM|11| FIXED-NEEDS-DEVICE | Verified: @capacitor/app backButton listener navigation.tsx (UX-1): handlers -> close topmost modal -> tab stack -> home -> double-back exit; tests/batch10-modal-back.test.ts. Predictive back Android 16 device-owed. |
| AND-13 | MEDIUM | 11 | FIXED-NEEDS-DEVICE | R8 minify+shrink enabled; Capacitor consumer rules verified in node_modules; app keep rules added. UNVERIFIED until first AAB + device smoke test. |
| AND-9 |MEDIUM|11| FIXED-NEEDS-DEVICE | Root AGP 8.7.2->8.13.0, Gradle wrapper 8.10.2->8.14.3-all (evidence: @capacitor/cli 8.5.3 android-template.tar.gz); JDK 21 documented docs/RELEASE.md §0. No Gradle/JDK21 in VM — owner first bundleRelease verifies. |
| FUNC-33 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: claimSyncSlot placeholder promise synchronously; concurrent triggers share one promise; tests/batch11a-sync-store.test.ts |
| FUNC-34 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: generation threaded through push steps/chunks/deletes/setState; stale-gen writes nothing (in-flight request unrecallable, all after it stops); tests |
| FUNC-35 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: tombstone fetch null only missing-table codes, other errors abort cycle keeping local tombstones; tests |
| FUNC-36 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: offline returns reschedule backoff retry; visibilitychange-visible triggers sync (Capacitor resume); tests |
| FUNC-37 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: profile/coach_blocks/user_state permanent errors quarantine like rows (skip until edited, release on success), Settings labels en+hi; tests |
| FUNC-38 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: missing/non-numeric persist version normalized to 0 (migrate runs); future version backed up verbatim + writes refused for session; tests |
| FUNC-39 | MEDIUM | 11 | FIXED-VERIFIED | Done early in Batch 3: coach-chat quarantine adapter + version:1 + validating merge; tests. Tab-leadership half remains (follower overwrite) — Batch 11. |
| FUNC-40 | MEDIUM | 11 | FIXED-VERIFIED | Done early in Batch 3: importFullBackupJSON writes CURRENT_PERSIST_VERSION (mirror pinned by test) after shape-sanitize; DOB/avatar drop half is FUNC-28 (Batch 5). |
| FUNC-41 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: coach-blocks (and user_state twin) sync meta keyed per userId, legacy global never adopted; tests |
| FUNC-42 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: debounce+pagehide (Batch 9) + draft write-failure surfaced on resume bar en+hi. Draft stays local-only by Batch 4 design (activeWorkoutDraft excluded from user_state) — design decision, not defect |
| FUNC-43 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: sync listeners guarded, placeholder promise never rejects, dynamic sync imports retry once + catch; tests |
| FUNC-44 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: importAllData preserveStamps for disaster-recovery (row stamps kept, invalid stamp-less); user restore re-stamps; tests |
| FUNC-45 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: set-entry clamp in set unit, non-finite rejected, propagation converts units, reps sanitized, zero-rep completion blocked; tests/batch11a-workout.test.ts |
| FUNC-46 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: synchronous completingSetRef guard both modes, reset before weight prompt; tests |
| FUNC-47 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: renameActiveExercise splits completed/skipped under old name, pending stripped of plan/decision IDs+prescription; tests |
| FUNC-48 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: add-set copies unit, no fabricated RPE/prescription; remove-set confirm/refuse-last/clamp index; coach target skips done+skipped, converts unit; tests |
| FUNC-49 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: true empty state (no fabricated Bench), sanitizeActiveWorkoutExercises on resume, weightCleared marker, effort on exercise; tests |
| FUNC-50 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: working weight = max non-warmup converted, barbell-gated empty-bar set, ramp dedupe, warm-ups out of adherence/planned/live counts; tests |
| FUNC-51 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: newest pending policy record, card keyed by id, override validated (0 allowed bodyweight), prescription-unit labels; tests |
| FUNC-52 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: missing RPE = unknown (no fabricated 8, no overload from unrecorded), exact-name history, warm-ups excluded, policy records capped 200; tests |
| FUNC-53 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: estimateAdaptedMinutes drives trimming + honest summary, real timeSaved, dumbbell cap, unknown substitute no-op + error toast, modal reset; tests |
| FUNC-54 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: longest-alias match, compound numbers, lone decimal/fractional reps reject, clamps in spoken unit, set 0/>20 reject; tests/batch11a-voice-calc.test.ts |
| FUNC-55 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: parse-voice validation (non-string 400, fractional reps/missing loaded weight 422, exerciseName capped, reps cap 100); spoken unit already fixed Batch 5b, pinned; tests |
| FUNC-56 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: onboarding finish try/catch/finally, session-restore catch+unsubscribe, deep-link summary guard, unknown goals filtered, restore failures toast; tests |
| FUNC-57 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: missing-target early return (no tombstones), clampInsertIndex, derived refresh (streak/model/coach/decisions prune) on delete/update/insert; tests |
| FUNC-58 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: manual PR reps/date validated, bodyweight e1RM real bodyweight only (no 70kg fabrication), case-insensitive grouping, weightLbs derived, dedup error surfaced, addPR boundary rejects null; tests |
| FUNC-59 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: progress-analytics.ts same-day best, stored oneRepMax, local-day cutoffs, future excluded, zero-set excluded, prorated current week; tests |
| FUNC-60 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: invalid dates no roll-forward/fabrication, weekly review deleted-plan/zero-set/local-day, streak bridged day counts + Monday-only refill + NaN sanitize; tests |
| FUNC-61 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: sanitizeStateSlices shared path repairs draft timestamps, drops id-less rows counted, import clears draft when backup has none; tests |
| FUNC-62 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: finalize clamps RPE/prescription (Infinity weight unrecorded), meaningful needs completed/skipped, plan targets sanitized; tests |
| FUNC-63 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): fetchProductByBarcodeResult discriminates found/not-found/error; modal copy distinguishes lookup failure (en+hi) so guesses are not saved as not-found; route OFF timeouts 4s+4s < client 10s. Retry via Scan Another. |
| FUNC-64 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): onAddFood returns boolean (Meals + Home paths, absurd check both); modal gates success toast/favorite/remember/close on acceptance; quantity input decimal + clearable (half servings), confirm guards qty>0. |
| FUNC-65 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: QR sequence token, cleared before regen, honest qrError >2000 chars/failure, input caps; tests/batch11a-share-food.test.ts |
| FUNC-66 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: touched flags + seed on open/late hydration; description encoded only when note untouched, clearing clears; tests |
| FUNC-67 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: decode requires v===1/name/>=1 named exercise; hash stripped + invalid-link toast en+hi; tests |
| FUNC-68 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: exact DB/alias match before quantity parsing (chicken 65, britannia 50 50); tests |
| FUNC-69 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: unknown units price at piece weight, flagged approximate, never grams; tests |
| FUNC-70 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): sugarG scaled in scaleFoodByQuantity and frequent-meal multiplier. tests/batch6. |
| FUNC-71 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): typed quantity preserved when selecting Indian dish; household-unit default only when quantity unset. |
| FUNC-72 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: nextFoodItemOnNameChange zeroes macros when quantity unset; tests |
| FUNC-73 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: single MAX_BACKUP_IMPORT_BYTES 20MB everywhere + export over-cap warning toast; tests |
| FUNC-74 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: import main-first with two-phase rollback, side-data failure honest, follower-tab import guard; tests |
| FUNC-75 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 partial (OFF coerce/clamp) + Batch 11a remainder: zero-macro catalog item needs two-tap confirm naming product (creatine legit 0 kcal), en+hi; tests |
| FUNC-76 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): dirty-field flags — name auto-estimate never overwrites hand-typed or label-extracted macros; explicit suggestion tap fills all. |
| FUNC-77 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): remembered portion now used on re-scan via derived perServing (FUNC-30 normalization); stored servingQuantity is the portion the user confirmed, presented as their serving. |
| FUNC-78 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: getLiftLevel basis total|added explicit at callers; added=bodyweight ratio 1.0; tests |
| FUNC-79 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: freeze bridges yesterday during today-grace, no burn without bridge; calc-gaps cases added |
| FUNC-80 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: carb floor cannot invent calories (fat scales first, remaining max(0)); audit case prescribed <= target; calc-gaps cases |
| FUNC-81 | MEDIUM | 11 | FIXED-VERIFIED | Batch 11a: age clamped 13-120, default 25 only missing/non-finite; calc-gaps cases |
| LEG-10 | MEDIUM | 11 | FIXED-VERIFIED (early) | Reports POST to /api/feedback ([AI-REPORT] title, category general — DB CHECK has no ai-report value); local copy kept. |
| LEG-11 | MEDIUM | 11 | FIXED-VERIFIED (early) | Privacy §1/§4 sync lists complete incl. habits/check-ins/coach/barcodes/user_state. |
| LEG-12 | MEDIUM | 11 | FIXED-VERIFIED (early) | OFF ODbL credit in barcode result UI, source-tagged (custom barcodes uncredited). |
| LEG-13 | MEDIUM | 11 | FIXED-VERIFIED (early) | IP rate-limit processing disclosed privacy §1/§4; live row purge UNVERIFIED. |
| LEG-14 | MEDIUM | 11 | FIXED-VERIFIED (early) | Feedback diagnostics disclosed privacy §1. |
| LEG-7 | MEDIUM | 11 | FIXED-VERIFIED (early) | Consent banner + Settings name GA4/Vercel Analytics/Sentry (en+hi). |
| LEG-8 | MEDIUM | 11 | FIXED-VERIFIED (early) | Privacy §4 + Data Safety disclose analytics client ID/IP; Sentry project settings UNVERIFIED (owner). |
| LEG-9 | MEDIUM | 11 | FIXED-VERIFIED | Health data flow deleted with the integration; privacy-page Health Connect bullet removed; PLAY_STORE_COMPLIANCE permissions row updated. (Legal version bump still owed in Batch 7.) |
| PERF-10 |MEDIUM|11| FIXED-VERIFIED | All 10 remainder files useShallow selectors; grep useStore() no-arg in src = zero. PostWorkoutTakeModal reads getState() at call time (AI context unchanged). tests/batch11b-perf-selectors.test.ts. |
| PERF-11 | MEDIUM | 11 | FIXED-VERIFIED | Navigation + Toast context values useMemo (callbacks already stable). Early from batch 11. |
| PERF-12 |MEDIUM|11| FIXED-VERIFIED | Hero splash-athlete.jpg 532,382B -> splash-athlete.webp q85 31,168B (-94%, 768x1376, PSNR 42.1dB); logo 72,491B -> ascend-logo-128.webp 6,882B lossless (+png 10,288B); picture WebP-first with original fallback. Visual device check owed. |
| PERF-7 | MEDIUM | 11 | FIXED-VERIFIED | Onboarding/HistoryFork/MergeChoiceModal dynamic (shell fallback); qrcode dynamic import in generateProgramQRCode (absent from initial chunks); AuthModal dynamic in BackupNudge. Early from batch 11. |
| PERF-8 | MEDIUM | 11 | FIXED-VERIFIED | FormCoachModal dynamic in ActiveWorkoutScreen (matches HomePage); PoseLandmarker absent from initial chunks. Early from batch 11. |
| PERF-9 | MEDIUM | 11 | FIXED-VERIFIED | MediaPipe assets cache-first in SW static cache. Early from batch 11. |
| REL-10 | MEDIUM | 11 | FIXED-VERIFIED | Dispatch bounded concurrency 10, per-send 10s timeout, total failure returns 502 (QStash retries/alerts), maxDuration 30. Health endpoint/dead-man switch + schedule verify remain owner ops. Early from batch 11. |
| REL-11 |MEDIUM|11| FIXED-VERIFIED | All restore paths restoreBackupSideData (Settings/DataVault/Onboarding); overwrite ConfirmationModal with backup date+counts+undo wording en+hi; single MAX_BACKUP_IMPORT_BYTES pinned; photo-persist failure flag surfaced, removeProgressPhoto boolean + honest toast. tests/batch11b-server.test.ts. |
| REL-12 |MEDIUM|11| FIXED-VERIFIED | Verified bundled shell intact: capacitor webDir=out, no server.url (Batch 2b). |
| REL-6 | MEDIUM | 11 | FIXED-VERIFIED | req.signal passed into all 5 AI provider chains (abandonment stops spend); apiFetch default 30s timeout combined with caller signal. Early from batch 11. |
| REL-7 | MEDIUM | 11 | FIXED-VERIFIED | Stage budget caps 45%/80%/100% of deadline + 429/5xx skips rest of provider models, both chains. Circuit breaker not added (budget caps bound worst case). Early from batch 11. |
| REL-8 | MEDIUM | 11 | FIXED-VERIFIED | No skipWaiting on install; banner posts SKIP_WAITING + reload on controllerchange; hourly/visibility update checks; chunk-load-error one-guarded-reload. Early from batch 11. |
| REL-9 |MEDIUM|11| FIXED-NEEDS-DEPLOY | Exact-host permanent redirect ascend-ten-lovat -> canonical in next.config.js (previews untouched); auth redirectTo origin kept deliberately. Owner: Vercel domain attach + curl 308 verify; Supabase allowlist entries docs/RELEASE.md §6. |
| SEC-2 |MEDIUM|11| FIXED-VERIFIED | check:sinks script (exit 0) + vitest sink pin over all src (dangerouslySetInnerHTML/eval/new Function/.innerHTML=). Nonce CSP still deferred per next.config rationale; localStorage session residual documented. |
| SEC-3 |MEDIUM|11| FIXED-VERIFIED | assertAiDailyBudget per provider stage attempt (6 loops, outside try) — cap counts provider calls, mid-chain trip bills no further stage; cap alert structured log throttled 1/hr (Sentry needs consent header, unavailable at provider layer). Scan/parse-meal degrade to offline estimates on cap. Tests batch11b-server. |
| SEC-4 | MEDIUM | 11 | FIXED-VERIFIED | No remote code in native shell: server.url removed, webDir=out, no allowNavigation (OAuth via system browser). |
| SEC-5 |MEDIUM|11| FIXED-VERIFIED | Feedback: per-IP failClosed + global 200/day failClosed; limiter down -> 503. Tests batch11b-server. |
| SEC-6 |MEDIUM|11| FIXED-VERIFIED | Generic message + stable code in scan-meal/coach/parse-meal/parse-voice/dispatch/preferences/subscribe/delete-account; redacted detail server logs only. Source pin: no route returns raw/redacted internal message. |
| UX-10 | MEDIUM | 11 | FIXED-NEEDS-DEVICE | useKeyboardScrollIntoView inherited via useModalA11y by every modal/sheet |
| UX-11 | MEDIUM | 11 | FIXED-VERIFIED | --info per-theme tokens (6.70/5.88 light, 8.30/10.27 dark), tailwind wired |
| UX-3 | MEDIUM | 11 | FIXED-VERIFIED | black labels on emerald/sky/WhatsApp/sage (5.35-8.28:1); --danger-on token both themes |
| UX-4 | MEDIUM | 11 | FIXED-VERIFIED | Chip min-h-44, btn-ghost/danger 44, btn-circle 44, heatmap filter chips 44 |
| UX-5 |MEDIUM|11| FIXED-VERIFIED | All input/select/textarea in src labelled (scan 47 unlabelled -> 0 real; aria-label from visible key or id+htmlFor; checkbox/radio rows 44px). Pin tests/batch11b-ux-labels-text.test.ts scans all src, zero exclusions. TalkBack device pass owed. |
| UX-6 | MEDIUM | 11 | FIXED-VERIFIED | WorkoutDetailsView tokenized (hero-on-photo hexes kept), strings i18n en+hi |
| UX-7 | MEDIUM | 11 | FIXED-VERIFIED | Train history empty states i18n en+hi |
| UX-8 |MEDIUM|11| FIXED-VERIFIED | Content-vs-meta audit: 524+83+15+9 sites promoted 11px->12px text-xs; ~464 kept 11px meta/badges/eyebrows/dense; 9px sites floored to 11px; zero arbitrary sub-12px sizes in src. Visual density sweep 320-390px owed. |
| UX-9 | MEDIUM | 11 | FIXED-VERIFIED | heatmap cells min-h-44, future-day opacity /60, month arrows 44px |
| AND-14 | LOW | 12 | OPEN | |
| AND-15 | LOW | 12 | OPEN | |
| AND-16 | LOW | 12 | OPEN | |
| AND-17 | LOW | 12 | OPEN | |
| AND-18 | LOW | 12 | OPEN | |
| AND-19 | LOW | 12 | OPEN | |
| AND-20 | LOW | 12 | OPEN | |
| FUNC-100 | LOW | 12 | OPEN | |
| FUNC-101 | LOW | 12 | OPEN | |
| FUNC-102 | LOW | 12 | OPEN | |
| FUNC-103 | LOW | 12 | FIXED-VERIFIED | Batch 6 (early): letter payloads ignored (no digit-strip lookup), UPC-A/EAN-13 variants hit custom cache, single AudioContext closed on unmount. tests/batch6 variants. |
| FUNC-104 | LOW | 12 | OPEN | |
| FUNC-105 | LOW | 12 | OPEN | |
| FUNC-106 | LOW | 12 | OPEN | |
| FUNC-107 | LOW | 12 | OPEN | |
| FUNC-82 | LOW | 12 | OPEN | |
| FUNC-83 | LOW | 12 | OPEN | |
| FUNC-84 | LOW | 12 | OPEN | |
| FUNC-85 | LOW | 12 | OPEN | |
| FUNC-86 | LOW | 12 | OPEN | |
| FUNC-87 | LOW | 12 | OPEN | |
| FUNC-88 | LOW | 12 | OPEN | |
| FUNC-89 | LOW | 12 | OPEN | |
| FUNC-90 | LOW | 12 | OPEN | |
| FUNC-91 | LOW | 12 | OPEN | |
| FUNC-92 | LOW | 12 | OPEN | |
| FUNC-93 | LOW | 12 | OPEN | |
| FUNC-94 | LOW | 12 | OPEN | |
| FUNC-95 | LOW | 12 | FIXED-VERIFIED | Batch 6 (early): missing quantity with g/ml defaults to 100 (per-100g basis) instead of 1 g with serving calories. |
| FUNC-96 | LOW | 12 | OPEN | |
| FUNC-97 | LOW | 12 | OPEN | |
| FUNC-98 | LOW | 12 | OPEN | |
| FUNC-99 | LOW | 12 | OPEN | |
| LEG-15 | LOW | 12 | FIXED-VERIFIED (early) | README PAR-Q/tables/OAuth/appId corrected. |
| LEG-16 | LOW | 12 | FIXED-VERIFIED (early) | Compliance guest-ID/QStash/voice/meal-photo/closed-testing corrected. |
| LEG-17 | LOW | 12 | FIXED-VERIFIED (early) | DOB disclosed: guest on-device, syncs in Cloud Mode (Batch 4). |
| LEG-18 | LOW | 12 | FIXED-VERIFIED (early) | Share-link/challenge-code sentence in privacy §1. |
| LEG-19 | LOW | 12 | OPEN | |
| LEG-20 | LOW | 12 | OPEN | (b) CCPA claim dropped, (c) deletion-record retention disclosed — done early. (a) splash image license UNVERIFIED, owner to confirm source. |
| LEG-21 | LOW | 12 | FIXED-VERIFIED (early) | QStash wording corrected privacy §1. |
| PERF-13 | LOW | 12 | OPEN | |
| PERF-14 | LOW | 12 | OPEN | |
| PERF-15 | LOW | 12 | FIXED-VERIFIED | /_next/static cache-first, no SWR revalidation of hashed assets. Early from batch 12. |
| REL-13 | LOW | 12 | FIXED-VERIFIED | .env.example completed (AI_DAILY_GLOBAL_CAP, GOOGLE_API_KEY, QSTASH_URL, NEXT_PUBLIC_APP_URL, NEXT_PUBLIC_SENTRY_SCRIPT_URL, SENTRY_DSN, NEXT_PUBLIC_API_BASE_URL). Early from batch 12. |
| REL-14 | LOW | 12 | FIXED-VERIFIED | AbortSignal.timeout(8000) on both Resend fetches. Early from batch 12. |
| REL-15 | LOW | 12 | OPEN | |
| REL-16 | LOW | 12 | FIXED-VERIFIED | Shared 6s OFF budget v2+v0; degraded:true on upstream failure; client maps degraded to error status. Early from batch 12. |
| SEC-10 | LOW | 12 | FIXED-VERIFIED (early) | Cap 0/negative falls back to default; disable only via AI_DAILY_CAP_DISABLED=1; test-pinned. |
| SEC-11 | LOW | 12 | OPEN | |
| SEC-12 | LOW | 12 | FIXED-VERIFIED (early) | SECURITY.md rewritten: real provider list, support email, no custom-key fiction. |
| SEC-13 | LOW | 12 | FIXED-VERIFIED (early) | .env.example: deletion secret REQUIRED, no fallback, 503 when unset. Live Vercel value UNVERIFIED (owner). |
| SEC-14 | LOW | 12 | OPEN | |
| SEC-15 | LOW | 12 | FIXED-VERIFIED (early) | rel="noopener noreferrer" already present on all target=_blank (verified Batch 7). |
| SEC-16 | LOW | 12 | OPEN | |
| SEC-17 | LOW | 12 | OPEN | |
| SEC-18 | LOW | 12 | OPEN | |
| SEC-7 | LOW | 12 | FIXED-VERIFIED (early) | Clarity hosts removed from CSP; loader comment documents re-adoption path. |
| SEC-8 | LOW | 12 | FIXED-VERIFIED (early) | userNotes delimited + breakout-stripped in scan-meal prompt. |
| SEC-9 | LOW | 12 | FIXED-VERIFIED (early) | MalformedJsonBodyError typed 400 in all readJsonBodyWithLimit routes; test-pinned. |
| UX-12 | LOW | 12 | OPEN | |
| UX-13 | LOW | 12 | OPEN | |
| UX-14 | LOW | 12 | FIXED-NEEDS-DEVICE | .page padding-top consumes safe-area-inset-top (early, Batch 10) |
| UX-15 | LOW | 12 | OPEN | |
| UX-16 | LOW | 12 | OPEN | |
| UX-17 | LOW | 12 | OPEN | |
| UX-18 | LOW | 12 | OPEN | |
