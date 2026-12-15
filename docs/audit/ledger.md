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
| REL-3 | HIGH | 4 | FIXED-VERIFIED | fetchWithTimeout: client 15s, server rate-limit/quota/verifier 8s; timeout classifies server/retryable. No 60s watchdog (would abandon progressing paged syncs; per-request bound is the fix). Other server clients = batch 8. |
| FUNC-11 | HIGH | 5 | OPEN | |
| FUNC-13 | HIGH | 5 | OPEN | |
| FUNC-14 | HIGH | 5 | OPEN | |
| FUNC-15 | HIGH | 5 | OPEN | |
| FUNC-16 | HIGH | 5 | OPEN | |
| FUNC-17 | HIGH | 5 | OPEN | |
| FUNC-18 | HIGH | 5 | OPEN | |
| FUNC-19 | HIGH | 5 | OPEN | |
| FUNC-20 | HIGH | 5 | OPEN | |
| FUNC-21 | HIGH | 5 | OPEN | |
| FUNC-22 | HIGH | 5 | OPEN | |
| FUNC-23 | HIGH | 5 | OPEN | |
| FUNC-24 | HIGH | 5 | OPEN | |
| FUNC-25 | HIGH | 5 | OPEN | |
| FUNC-26 | HIGH | 5 | OPEN | |
| FUNC-28 | HIGH | 5 | OPEN | |
| FUNC-32 | HIGH | 5 | OPEN | |
| FUNC-29 | HIGH | 6 | OPEN | |
| FUNC-30 | HIGH | 6 | OPEN | |
| FUNC-31 | HIGH | 6 | OPEN | |
| LEG-1 | HIGH | 7 | OPEN | |
| LEG-2 | HIGH | 7 | OPEN | |
| LEG-3 | HIGH | 7 | OPEN | |
| LEG-4 | HIGH | 7 | OPEN | |
| LEG-5 | HIGH | 7 | OPEN | |
| LEG-6 | HIGH | 7 | OPEN | |
| SEC-1 | HIGH | 7 | RESOLVED-VERIFIED (live RLS clean 2026-12-14) | |
| PERF-5 | HIGH | 8 | OPEN | |
| REL-1 | HIGH | 8 | OPEN | |
| REL-2 | HIGH | 8 | OPEN | |
| REL-4 | HIGH | 8 | FIXED-NEEDS-DEVICE | Same fix as AND-8 (export-file.ts); false-success backup toast eliminated, cancel/failure honest. Device verify owed. |
| REL-5 | HIGH | 8 | OPEN | |
| PERF-2 | HIGH | 9 | OPEN | |
| PERF-3 | HIGH | 9 | OPEN | |
| PERF-4 | HIGH | 9 | OPEN | |
| PERF-6 | HIGH | 9 | OPEN | |
| UX-1 | HIGH | 10 | OPEN | |
| UX-2 | HIGH | 10 | OPEN | |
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
| FUNC-63 | MEDIUM | 11 | OPEN | |
| FUNC-64 | MEDIUM | 11 | OPEN | |
| FUNC-65 | MEDIUM | 11 | OPEN | |
| FUNC-66 | MEDIUM | 11 | OPEN | |
| FUNC-67 | MEDIUM | 11 | OPEN | |
| FUNC-68 | MEDIUM | 11 | OPEN | |
| FUNC-69 | MEDIUM | 11 | OPEN | |
| FUNC-70 | MEDIUM | 11 | OPEN | |
| FUNC-71 | MEDIUM | 11 | OPEN | |
| FUNC-72 | MEDIUM | 11 | OPEN | |
| FUNC-73 | MEDIUM | 11 | OPEN | |
| FUNC-74 | MEDIUM | 11 | OPEN | |
| FUNC-75 | MEDIUM | 11 | OPEN | |
| FUNC-76 | MEDIUM | 11 | OPEN | |
| FUNC-77 | MEDIUM | 11 | OPEN | |
| FUNC-78 | MEDIUM | 11 | OPEN | |
| FUNC-79 | MEDIUM | 11 | OPEN | |
| FUNC-80 | MEDIUM | 11 | OPEN | |
| FUNC-81 | MEDIUM | 11 | OPEN | |
| LEG-10 | MEDIUM | 11 | OPEN | |
| LEG-11 | MEDIUM | 11 | OPEN | |
| LEG-12 | MEDIUM | 11 | OPEN | |
| LEG-13 | MEDIUM | 11 | OPEN | |
| LEG-14 | MEDIUM | 11 | OPEN | |
| LEG-7 | MEDIUM | 11 | OPEN | |
| LEG-8 | MEDIUM | 11 | OPEN | |
| LEG-9 | MEDIUM | 11 | FIXED-VERIFIED | Health data flow deleted with the integration; privacy-page Health Connect bullet removed; PLAY_STORE_COMPLIANCE permissions row updated. (Legal version bump still owed in Batch 7.) |
| PERF-10 | MEDIUM | 11 | OPEN | |
| PERF-11 | MEDIUM | 11 | OPEN | |
| PERF-12 | MEDIUM | 11 | OPEN | |
| PERF-7 | MEDIUM | 11 | OPEN | |
| PERF-8 | MEDIUM | 11 | OPEN | |
| PERF-9 | MEDIUM | 11 | OPEN | |
| REL-10 | MEDIUM | 11 | OPEN | |
| REL-11 | MEDIUM | 11 | OPEN | |
| REL-12 | MEDIUM | 11 | OPEN | |
| REL-6 | MEDIUM | 11 | OPEN | |
| REL-7 | MEDIUM | 11 | OPEN | |
| REL-8 | MEDIUM | 11 | OPEN | |
| REL-9 | MEDIUM | 11 | OPEN | |
| SEC-2 | MEDIUM | 11 | OPEN | |
| SEC-3 | MEDIUM | 11 | OPEN | |
| SEC-4 | MEDIUM | 11 | FIXED-VERIFIED | No remote code in native shell: server.url removed, webDir=out, no allowNavigation (OAuth via system browser). |
| SEC-5 | MEDIUM | 11 | OPEN | |
| SEC-6 | MEDIUM | 11 | OPEN | |
| UX-10 | MEDIUM | 11 | OPEN | |
| UX-11 | MEDIUM | 11 | OPEN | |
| UX-3 | MEDIUM | 11 | OPEN | |
| UX-4 | MEDIUM | 11 | OPEN | |
| UX-5 | MEDIUM | 11 | OPEN | |
| UX-6 | MEDIUM | 11 | OPEN | |
| UX-7 | MEDIUM | 11 | OPEN | |
| UX-8 | MEDIUM | 11 | OPEN | |
| UX-9 | MEDIUM | 11 | OPEN | |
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
| FUNC-103 | LOW | 12 | OPEN | |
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
| FUNC-95 | LOW | 12 | OPEN | |
| FUNC-96 | LOW | 12 | OPEN | |
| FUNC-97 | LOW | 12 | OPEN | |
| FUNC-98 | LOW | 12 | OPEN | |
| FUNC-99 | LOW | 12 | OPEN | |
| LEG-15 | LOW | 12 | OPEN | |
| LEG-16 | LOW | 12 | OPEN | |
| LEG-17 | LOW | 12 | OPEN | |
| LEG-18 | LOW | 12 | OPEN | |
| LEG-19 | LOW | 12 | OPEN | |
| LEG-20 | LOW | 12 | OPEN | |
| LEG-21 | LOW | 12 | OPEN | |
| PERF-13 | LOW | 12 | OPEN | |
| PERF-14 | LOW | 12 | OPEN | |
| PERF-15 | LOW | 12 | OPEN | |
| REL-13 | LOW | 12 | OPEN | |
| REL-14 | LOW | 12 | OPEN | |
| REL-15 | LOW | 12 | OPEN | |
| REL-16 | LOW | 12 | OPEN | |
| SEC-10 | LOW | 12 | OPEN | |
| SEC-11 | LOW | 12 | OPEN | |
| SEC-12 | LOW | 12 | OPEN | |
| SEC-13 | LOW | 12 | OPEN | |
| SEC-14 | LOW | 12 | OPEN | |
| SEC-15 | LOW | 12 | OPEN | |
| SEC-16 | LOW | 12 | OPEN | |
| SEC-17 | LOW | 12 | OPEN | |
| SEC-18 | LOW | 12 | OPEN | |
| SEC-7 | LOW | 12 | OPEN | |
| SEC-8 | LOW | 12 | OPEN | |
| SEC-9 | LOW | 12 | OPEN | |
| UX-12 | LOW | 12 | OPEN | |
| UX-13 | LOW | 12 | OPEN | |
| UX-14 | LOW | 12 | OPEN | |
| UX-15 | LOW | 12 | OPEN | |
| UX-16 | LOW | 12 | OPEN | |
| UX-17 | LOW | 12 | OPEN | |
| UX-18 | LOW | 12 | OPEN | |
