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
| AND-11 | MEDIUM | 11 | OPEN | |
| AND-12 | MEDIUM | 11 | OPEN | |
| AND-13 | MEDIUM | 11 | FIXED-NEEDS-DEVICE | R8 minify+shrink enabled; Capacitor consumer rules verified in node_modules; app keep rules added. UNVERIFIED until first AAB + device smoke test. |
| AND-9 | MEDIUM | 11 | OPEN | |
| FUNC-33 | MEDIUM | 11 | OPEN | |
| FUNC-34 | MEDIUM | 11 | OPEN | |
| FUNC-35 | MEDIUM | 11 | OPEN | |
| FUNC-36 | MEDIUM | 11 | OPEN | |
| FUNC-37 | MEDIUM | 11 | OPEN | |
| FUNC-38 | MEDIUM | 11 | OPEN | |
| FUNC-39 | MEDIUM | 11 | FIXED-VERIFIED | Done early in Batch 3: coach-chat quarantine adapter + version:1 + validating merge; tests. Tab-leadership half remains (follower overwrite) — Batch 11. |
| FUNC-40 | MEDIUM | 11 | FIXED-VERIFIED | Done early in Batch 3: importFullBackupJSON writes CURRENT_PERSIST_VERSION (mirror pinned by test) after shape-sanitize; DOB/avatar drop half is FUNC-28 (Batch 5). |
| FUNC-41 | MEDIUM | 11 | OPEN | |
| FUNC-42 | MEDIUM | 11 | OPEN | |
| FUNC-43 | MEDIUM | 11 | OPEN | |
| FUNC-44 | MEDIUM | 11 | OPEN | |
| FUNC-45 | MEDIUM | 11 | OPEN | |
| FUNC-46 | MEDIUM | 11 | OPEN | |
| FUNC-47 | MEDIUM | 11 | OPEN | |
| FUNC-48 | MEDIUM | 11 | OPEN | |
| FUNC-49 | MEDIUM | 11 | OPEN | |
| FUNC-50 | MEDIUM | 11 | OPEN | |
| FUNC-51 | MEDIUM | 11 | OPEN | |
| FUNC-52 | MEDIUM | 11 | OPEN | |
| FUNC-53 | MEDIUM | 11 | OPEN | |
| FUNC-54 | MEDIUM | 11 | OPEN | |
| FUNC-55 | MEDIUM | 11 | OPEN | |
| FUNC-56 | MEDIUM | 11 | OPEN | |
| FUNC-57 | MEDIUM | 11 | OPEN | |
| FUNC-58 | MEDIUM | 11 | OPEN | |
| FUNC-59 | MEDIUM | 11 | OPEN | |
| FUNC-60 | MEDIUM | 11 | OPEN | |
| FUNC-61 | MEDIUM | 11 | OPEN | |
| FUNC-62 | MEDIUM | 11 | OPEN | |
| FUNC-63 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): fetchProductByBarcodeResult discriminates found/not-found/error; modal copy distinguishes lookup failure (en+hi) so guesses are not saved as not-found; route OFF timeouts 4s+4s < client 10s. Retry via Scan Another. |
| FUNC-64 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): onAddFood returns boolean (Meals + Home paths, absurd check both); modal gates success toast/favorite/remember/close on acceptance; quantity input decimal + clearable (half servings), confirm guards qty>0. |
| FUNC-65 | MEDIUM | 11 | OPEN | |
| FUNC-66 | MEDIUM | 11 | OPEN | |
| FUNC-67 | MEDIUM | 11 | OPEN | |
| FUNC-68 | MEDIUM | 11 | OPEN | |
| FUNC-69 | MEDIUM | 11 | OPEN | |
| FUNC-70 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): sugarG scaled in scaleFoodByQuantity and frequent-meal multiplier. tests/batch6. |
| FUNC-71 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): typed quantity preserved when selecting Indian dish; household-unit default only when quantity unset. |
| FUNC-72 | MEDIUM | 11 | OPEN | |
| FUNC-73 | MEDIUM | 11 | OPEN | |
| FUNC-74 | MEDIUM | 11 | OPEN | |
| FUNC-75 | MEDIUM | 11 | OPEN | Batch 6 partial: OFF nutriments coerced (strings) + clamped per-100g (macros/sugar 0-100, calories 0-1000) in v2+v0, tests added. Remaining: zero-calorie catalog confirm-add UX (creatine is legitimately 0 kcal — needs product decision). |
| FUNC-76 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): dirty-field flags — name auto-estimate never overwrites hand-typed or label-extracted macros; explicit suggestion tap fills all. |
| FUNC-77 | MEDIUM | 11 | FIXED-VERIFIED | Batch 6 (early): remembered portion now used on re-scan via derived perServing (FUNC-30 normalization); stored servingQuantity is the portion the user confirmed, presented as their serving. |
| FUNC-78 | MEDIUM | 11 | OPEN | |
| FUNC-79 | MEDIUM | 11 | OPEN | |
| FUNC-80 | MEDIUM | 11 | OPEN | |
| FUNC-81 | MEDIUM | 11 | OPEN | |
| LEG-10 | MEDIUM | 11 | FIXED-VERIFIED (early) | Reports POST to /api/feedback ([AI-REPORT] title, category general — DB CHECK has no ai-report value); local copy kept. |
| LEG-11 | MEDIUM | 11 | FIXED-VERIFIED (early) | Privacy §1/§4 sync lists complete incl. habits/check-ins/coach/barcodes/user_state. |
| LEG-12 | MEDIUM | 11 | FIXED-VERIFIED (early) | OFF ODbL credit in barcode result UI, source-tagged (custom barcodes uncredited). |
| LEG-13 | MEDIUM | 11 | FIXED-VERIFIED (early) | IP rate-limit processing disclosed privacy §1/§4; live row purge UNVERIFIED. |
| LEG-14 | MEDIUM | 11 | FIXED-VERIFIED (early) | Feedback diagnostics disclosed privacy §1. |
| LEG-7 | MEDIUM | 11 | FIXED-VERIFIED (early) | Consent banner + Settings name GA4/Vercel Analytics/Sentry (en+hi). |
| LEG-8 | MEDIUM | 11 | FIXED-VERIFIED (early) | Privacy §4 + Data Safety disclose analytics client ID/IP; Sentry project settings UNVERIFIED (owner). |
| LEG-9 | MEDIUM | 11 | FIXED-VERIFIED | Health data flow deleted with the integration; privacy-page Health Connect bullet removed; PLAY_STORE_COMPLIANCE permissions row updated. (Legal version bump still owed in Batch 7.) |
| PERF-10 | MEDIUM | 11 | FIXED-PARTIAL | useShallow selectors: ClientApp, HomePage (~32 fields), ActiveWorkoutScreen. Remainder 10 whole-store files (ChallengesSheet, FriendChallengesSection, MeetAttemptPlannerModal, Onboarding, PRsPage, PostWorkoutTakeModal, ProgressChart, ScanMealModal, WorkoutDetailsView, ThemeToggle) — mostly modal/tab-local, lower yield; batch 11. |
| PERF-11 | MEDIUM | 11 | FIXED-VERIFIED | Navigation + Toast context values useMemo (callbacks already stable). Early from batch 11. |
| PERF-12 | MEDIUM | 11 | FIXED-PARTIAL | Hero img: loading=lazy, decoding=async, width/height (768×1376) — CLS-safe. Remainder: 532 KB hero recompress/WebP + 128 px logo variant (asset change, owner taste call) — batch 11. |
| PERF-7 | MEDIUM | 11 | FIXED-VERIFIED | Onboarding/HistoryFork/MergeChoiceModal dynamic (shell fallback); qrcode dynamic import in generateProgramQRCode (absent from initial chunks); AuthModal dynamic in BackupNudge. Early from batch 11. |
| PERF-8 | MEDIUM | 11 | FIXED-VERIFIED | FormCoachModal dynamic in ActiveWorkoutScreen (matches HomePage); PoseLandmarker absent from initial chunks. Early from batch 11. |
| PERF-9 | MEDIUM | 11 | FIXED-VERIFIED | MediaPipe assets cache-first in SW static cache. Early from batch 11. |
| REL-10 | MEDIUM | 11 | FIXED-VERIFIED | Dispatch bounded concurrency 10, per-send 10s timeout, total failure returns 502 (QStash retries/alerts), maxDuration 30. Health endpoint/dead-man switch + schedule verify remain owner ops. Early from batch 11. |
| REL-11 | MEDIUM | 11 | OPEN | |
| REL-12 | MEDIUM | 11 | OPEN | |
| REL-6 | MEDIUM | 11 | FIXED-VERIFIED | req.signal passed into all 5 AI provider chains (abandonment stops spend); apiFetch default 30s timeout combined with caller signal. Early from batch 11. |
| REL-7 | MEDIUM | 11 | FIXED-VERIFIED | Stage budget caps 45%/80%/100% of deadline + 429/5xx skips rest of provider models, both chains. Circuit breaker not added (budget caps bound worst case). Early from batch 11. |
| REL-8 | MEDIUM | 11 | FIXED-VERIFIED | No skipWaiting on install; banner posts SKIP_WAITING + reload on controllerchange; hourly/visibility update checks; chunk-load-error one-guarded-reload. Early from batch 11. |
| REL-9 | MEDIUM | 11 | OPEN | |
| SEC-2 | MEDIUM | 11 | OPEN | |
| SEC-3 | MEDIUM | 11 | OPEN | |
| SEC-4 | MEDIUM | 11 | FIXED-VERIFIED | No remote code in native shell: server.url removed, webDir=out, no allowNavigation (OAuth via system browser). |
| SEC-5 | MEDIUM | 11 | OPEN | |
| SEC-6 | MEDIUM | 11 | OPEN | |
| UX-10 | MEDIUM | 11 | FIXED-NEEDS-DEVICE | useKeyboardScrollIntoView inherited via useModalA11y by every modal/sheet |
| UX-11 | MEDIUM | 11 | FIXED-VERIFIED | --info per-theme tokens (6.70/5.88 light, 8.30/10.27 dark), tailwind wired |
| UX-3 | MEDIUM | 11 | FIXED-VERIFIED | black labels on emerald/sky/WhatsApp/sage (5.35-8.28:1); --danger-on token both themes |
| UX-4 | MEDIUM | 11 | FIXED-VERIFIED | Chip min-h-44, btn-ghost/danger 44, btn-circle 44, heatmap filter chips 44 |
| UX-5 | MEDIUM | 11 | OPEN | confirmed sites fixed (Hydration checkboxes label+44px row, Barcode macros, Creatine, DataVault file inputs, FriendChallenges); 65-site sweep remainder for Batch 11 |
| UX-6 | MEDIUM | 11 | FIXED-VERIFIED | WorkoutDetailsView tokenized (hero-on-photo hexes kept), strings i18n en+hi |
| UX-7 | MEDIUM | 11 | FIXED-VERIFIED | Train history empty states i18n en+hi |
| UX-8 | MEDIUM | 11 | OPEN | 10px eliminated (86 sites -> text-2xs 11px, grep 0); 1058 text-2xs promotion audit remains Batch 11 |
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
