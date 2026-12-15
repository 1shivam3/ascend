# Phase 2 Re-Audit — Android/Play + Privacy/Legal

Branch `fix/preplay-audit` @ `320c789`. Read-only; fixes assumed wrong until
proven. No Gradle/JDK 21/device in this VM — anything needing a compiled
artifact or a phone is labelled NEEDS-DEVICE/UNVERIFIED, not passed.

**Section verdict: GO for owner first-build, NO-GO for Play submission today.**
Every original BLOCKER/HIGH fix HOLDS in code. Submission is still blocked by
owner-only steps (keystore, first signed AAB + device smoke test, Play Console
forms, Supabase redirect allowlist, Batch 4 migration decision) and one new
HIGH legal finding (P2-L1, local deletion wipe skips keys). No original ID is
REOPENED.

## Verdict table — original BLOCKER/HIGH

| ID | Sev | Verdict | Evidence (current tree) |
|---|---|---|---|
| AND-1 | BLOCKER | HOLDS (device-owed) | `capacitor.config.ts:17-21` webDir `out`, no `server.url`, androidScheme https, cleartext false; `scripts/build-native.mjs` static export, strips mediapipe + SW from bundle. Offline first launch still NEEDS-DEVICE. |
| AND-2 | BLOCKER | HOLDS (deploy-owed) | Zero direct `fetch('/api…')` in `src/`; 16 files route via `apiFetch` (`src/lib/api-client.ts:24-52`); CORS allowlist `https://localhost`+`capacitor://localhost` at `src/middleware.ts:67`. Live CORS after deploy UNVERIFIED from repo. |
| AND-3 | BLOCKER | HOLDS (owner-owed) | `android/app/build.gradle:8-15,42-52,54-67` signing from gitignored `keystore.properties`; `.gitignore:44-46` + `android/.gitignore:103` ignore keystore files; `git ls-files` shows no `.jks`/`.keystore`/`keystore.properties`; secrets grep clean (only env-var names + `.env.example` placeholder). `scripts/build-aab.sh/.ps1`: npm ci → build:native → cap sync → bundleRelease, warns when unsigned. Signed AAB itself UNVERIFIED — no keystore exists yet (owner step). |
| AND-4 | BLOCKER | HOLDS (build-owed) | Health plugin gone from `package.json` (plugins: app, browser, core, filesystem, local-notifications, share, speech-recognition); every remaining plugin minSdk ≤24 (verified in node_modules build.gradle files; speech fallback 23, rest inherit ext); `android/variables.gradle` minSdk 24 / compile+target 36 consistent. Manifest merger UNVERIFIED until first Gradle build. |
| AND-5 | HIGH | HOLDS (device+owner-owed) | `@capacitor/browser` installed; manifest auth-callback intent-filter (`AndroidManifest.xml:38-43`, scheme `com.ascend.training` host `auth-callback`); `src/lib/native-auth.ts:139-175` appUrlOpen handler, PKCE code + implicit tokens, closes Custom Tab. Owner: Supabase redirect allowlist entry (docs/RELEASE.md §6). Device round trip owed. |
| AND-6 | HIGH | HOLDS (superseded) | Health Connect removed entirely: no plugin, no `health.*` permissions, no rationale activity, no `health_connect_privacy_policy_url` string owed. No Health Connect declaration owed to Play. |
| AND-7 | HIGH | HOLDS (merged-manifest-owed) | `AndroidManifest.xml:98-99` strips `SCHEDULE_EXACT_ALARM` + `USE_EXACT_ALARM` via `tools:node="remove"`; `allowWhileIdle: false` at all 3 schedule sites (`src/lib/local-notifications.ts:386,410,458`); approximate-timing copy `rem.grantedNative` (en.ts:2321). Plugin still declares the permission in node_modules, so merged-manifest check on first build remains mandatory (docs/RELEASE.md §4). |
| AND-8 | HIGH | HOLDS (device-owed) | `src/lib/export-file.ts:36-52,87+` native Filesystem cache `exports/` + Share sheet, web blob fallback, cancel ≠ success; all 4 original sites routed (DataVaultModal, SettingsView ×2, BackupNudge, WeeklyRecapModal). Share-sheet verify on device owed. |
| LEG-1 | HIGH | HOLDS | Name out of both builders: `src/lib/ai-context.ts:39-42` (`USER: Gender=… BW=…`, no name); `src/lib/coach-chat.ts:537-543` no name field in `CoachChatUserData`, `:866-873` renders only `Minor athlete: yes`, never exact age. Grep of `src/lib/ai-*.ts`, `coach-chat.ts`, `src/app/api/ai/`, CoachChatSection: no `profile.name`/`user.email` in any AI payload path. Privacy §2 "No Direct Identifiers" now true. Note: exact age reaches only the client-side builder input (`CoachChatSection.tsx:320`), never the wire context. |
| LEG-2 | HIGH | HOLDS | Code order Groq → OpenRouter `:free` → Gemini (`src/lib/ai-provider.ts:425,472+` vision; text stages same). Copy matches everywhere checked: privacy §2 bullets 1+3, terms §4 (`terms/page.tsx:140`), `aiNotice.mealScan` (en.ts:3499), README:120,122, compliance Data Safety rows. One stale code comment remains (P2-L5, LOW). |
| LEG-3 | HIGH | HOLDS | `ReportAIModal` mounted on all generative surfaces: CoachChatSection, ScanMealModal, BarcodeScannerModal, VoiceWorkoutLoggerModal, PostWorkoutTakeModal, MealsPage (parse-meal). `/api/ai/coach` output surfaces via PostWorkoutTakeModal (covered). No other AI endpoint exists (coach, coach-chat, parse-meal, parse-voice, scan-meal). |
| LEG-4 | HIGH | HOLDS | Privacy §1 cloud bullet + §4 Personal Info list name/gender/bodyweight/height/goals/diet/DOB/avatar; compliance + README:119 Data Safety rows match. Residual gap is the Batch 4 `user_state` slice list — see P2-L2. |
| LEG-5 | HIGH | HOLDS | "ASCEND is operated by SHIVAM KUMAR (sole proprietorship), Samastipur, Bihar, India" + support email in privacy §8 and terms §8 (`terms/page.tsx:183`); `SUPPORT_EMAIL` single source `src/lib/legal.ts:11`. Play Console contact match = owner step. |
| LEG-6 | HIGH | HOLDS | README Data Safety table replaced (README:116-123): AI sharing + free-tier retention disclosed, voice = on-device Android / browser-provider web / transcript to AI (README:81,123,136), PAR-Q corrected (README:114), appId `com.ascend.training` (README:229). |

MEDIUM/LOW spot-verification (all HOLDS in code): AND-9 AGP 8.13.0
(`android/build.gradle`) + Gradle 8.14.3 wrapper + JDK 21 documented
(RELEASE.md §0); AND-10 SW skipped on native
(`ServiceWorkerRegister.tsx:132`); AND-11 safe-area-inset-top in globals.css
(413,445,453) — visual pass device-owed; AND-12 backButton chain
(`navigation.tsx:536+`: handlers → modal → tab stack → home → double-back
exit), predictive-back device-owed; AND-13 R8 minify+shrink
(`build.gradle:60-61`) + keep rules `proguard-rules.pro` — UNVERIFIED until
first AAB smoke test; AND-14 `ic_stat_ascend.xml` + config smallIcon
(`capacitor.config.ts:28-30`); AND-15 versionName from VERSION file
(`build.gradle:30`), VERSION = package.json = 1.6.0, versionCode auto-bump in
both build scripts (see P2-A2); AND-16 dead drawables deleted, `<monochrome>`
in both adaptive icons; AND-17 `MODIFY_AUDIO_SETTINGS` declared
(manifest:88); AND-18 App Link root-path-only autoVerify filter
(manifest:54-61) + hash forwarding (`native-auth.ts:120-137`), assetlinks
placeholder = owner step; AND-19 splash theme items (styles.xml
NoActionBarLaunch); AND-20 file_paths narrowed to `cache-path exports/` only,
provider `exported=false`. LEG-7 consent copy names GA4/Vercel/Sentry
(en.ts:1456,1957); LEG-8 analytics IDs/IP disclosed privacy §4; LEG-9 health
flow deleted; LEG-10 reports POST to `/api/feedback` (`ReportAIModal.tsx:93-111`,
fire-and-forget, local copy kept — privacy/terms wording matches); LEG-11/13/14/21
privacy §1 bullets present; LEG-12 ODbL credit rendered
(`BarcodeScannerModal.tsx:1037`, en.ts:2483); LEG-15/16 doc corrections present;
LEG-17 DOB disclosed; LEG-18 share-code sentence present; LEG-19 Hindi summary
box on all three legal pages; LEG-20(b) CCPA claim gone from UI (one stale code
comment, P2-L5), (c) deletion-record retention disclosed privacy §5, (a) splash
image provenance still UNVERIFIED — owner step, correctly deferred.

## Android deep-check (current tree)

- **Permissions, merged set** (app manifest + plugin manifests in node_modules):
  INTERNET, CAMERA, POST_NOTIFICATIONS, RECORD_AUDIO, MODIFY_AUDIO_SETTINGS,
  VIBRATE (app); RECEIVE_BOOT_COMPLETED, WAKE_LOCK, POST_NOTIFICATIONS,
  SCHEDULE_EXACT_ALARM→stripped (local-notifications); RECORD_AUDIO
  (speech). Filesystem/share/app/browser plugins declare **no** permissions.
  Every dangerous permission justified: CAMERA (barcode/meal scan, runtime,
  `uses-feature required=false`), RECORD_AUDIO (voice logging, runtime,
  feature not required), POST_NOTIFICATIONS (reminders, runtime Android 13+).
  No location/contacts/storage/SMS/phone/background permissions anywhere.
- **Exported components**: MainActivity only (launcher + auth-callback +
  App Link). BrowserControllerActivity, both local-notification receivers,
  FileProvider all `exported=false`. No health activities remain.
- **Deep links**: custom-scheme auth callback (not autoVerify, correct for
  OAuth return) + https App Link root-path-only so /privacy, /terms,
  /delete-account stay in browser. `public/.well-known/assetlinks.json` still
  carries `REPLACE_WITH_PLAY_CONSOLE_SHA256_CERT_FINGERPRINT` — autoVerify
  will fail and fall back to browser/chooser until owner replaces it with the
  Play signing SHA-256 after first upload (documented in manifest comment +
  ledger AND-18; not a submission blocker, share links degrade gracefully).
- **Signing/secrets**: no secrets committed (grep + git ls-files above);
  unsigned release still configures (CI-safe) but build scripts warn.
- **Versions**: versionName single-sourced from VERSION; versionCode 1 in tree,
  auto-bumped by build scripts (P2-A2 for the doc mismatch).
- **SDK levels**: min 24 / compile 36 / target 36 — meets Play API-36
  requirement; consistent across app + plugins.
- **Assets**: notification icon, splash drawables all densities, adaptive +
  monochrome + round icons, legacy mipmaps present.
- **Portrait lock**: `screenOrientation="portrait"` (manifest:31) with
  configChanges covering orientation/uiMode/density — no recreation on rotate.
- **fontScale**: `MainActivity.java:24-38` mirrors system fontScale into
  WebView textZoom clamped [85,200]. NEEDS-DEVICE.
- **Back button / edge-to-edge**: see AND-11/12 above; both device-owed.
- **64-bit**: no `.so` in repo outside node_modules; pure Java/Kotlin +
  WebView — AAB 64-bit compliant, no abiFilters needed.
- `allowBackup="false"`, cleartext off, mixed content off, WebView debugging
  off — all still set.

## Legal deep-check (current tree)

- **AI payloads**: name/email/DOB/exact-age absent from every builder (LEG-1
  evidence). Context sent = gender, bodyweight, goal/experience, workouts,
  PRs, meals summary, injuries, pain episodes, check-in notes, minor flag —
  matches privacy §2 list except form-check results (P2-L3).
- **Provider order** Groq → OpenRouter free → Gemini in code and in every
  user-facing disclosure checked (privacy, terms, aiNotice en, README,
  compliance). Provider retention terms themselves UNVERIFIED from repo —
  owner re-checks at submission.
- **Telemetry**: GA4/Sentry/Vercel Analytics/Clarity all behind
  `isAccepted` consent gate (`TelemetryProvider.tsx:41-100`); Clarity hosts
  out of CSP, not configured in production (per compliance doc, verified
  2026-12-14 — not re-verifiable from repo). Batch 8 additions preserve the
  gate: client error reporting checks consent per event
  (`error-report.ts:41`), server Sentry envelope only with the client's
  diagnostics-consent header (`api-client.ts`, `server-error-report.ts:8`).
  Sentry project settings (Session Replay defaults) still UNVERIFIED — owner
  dashboard check.
- **Report buttons**: all 6 generative surfaces (LEG-3). Privacy §2 list omits
  parse-meal (MealsPage) — under-disclosure, see P2-L4.
- **Deletion**: server purges 14 tables incl. `user_state`
  (`delete-account/route.ts:82-101`) + feedback by validated email + auth user
  (`:432-467`); in-app typed-DELETE + web `/delete-account` portal both exist.
  Local wipe has a real bug — P2-L1. Live deletion run UNVERIFIED (needs test
  account + `SUPABASE_DELETION_SECRET` in Vercel).
- **Legal version/re-consent**: `LEGAL_VERSION 2.14`, last-updated
  2026-12-15 (`legal.ts:14-17`); `LegalUpdateBanner` mounted in layout
  (`layout.tsx:126`), non-blocking. Note: Batches 8–12 changed data flows
  (server error reporting, user_state slices) after 2.14 was set in Batch 7 —
  if P2-L2/L3 copy fixes land, bump to 2.15 so the banner actually fires.
- **Age gate**: 13+ (16+ EEA) in terms §eligibility (`terms/page.tsx:90`),
  onboarding blocks <13; parental-consent sentence for under-18 present.
- **Data Safety vs code**: compliance table matches code on every row checked
  except the `user_state` slice granularity (P2-L2) and the permissions table
  (P2-A1). Health-apps declaration guidance present (activity/fitness +
  nutrition/weight, no medical claims); no Health Connect / exact-alarm
  declaration owed. Account deletion in-app + web URL present. Target API 36,
  64-bit clean, AAB path documented (RELEASE.md + scripts).

## New findings (ranked)

### P2-L1 — HIGH — Local deletion wipe skips keys (progress photos/avatar/coach chat can survive "wipe all device storage")
`src/components/DeleteAccountView.tsx:276-284` iterates
`for (i < localStorage.length) { k = key(i); removeItem(k) }` — removing
during forward iteration shifts indices, so roughly every second
`ascend_*`/`sb-*` key is skipped. The explicit list above it removes 11 keys,
but `ascend_progress_photos_v1`, `ascend_avatar_v1`, `ascend_coach_chat_v1`,
`ascend_ai_reports`, `ascend_user_state_sync_meta` etc. depend on the buggy
loop. Privacy §5 promises deletion "wipes all device storage"; compliance doc
claims "wipes all local `ascend_*`/`sb-*` storage". The correct collect-first
pattern already exists at `src/lib/storage.ts:93-103` — this site just doesn't
use it. Impact: Play account-deletion completeness + a user who deletes their
account can retain progress photos and chat history on device.
Fix sketch: collect keys first, then remove (mirror storage.ts), add a test
with ≥3 adjacent `ascend_*` keys.

### P2-L2 — MEDIUM — Batch 4 `user_state` slices sync more than privacy/Data Safety enumerate
`src/lib/supabase/sync.ts:803-822` syncs 18 slices; privacy §1/§4, compliance
and README enumerate most but not: `customFoods`, `favoriteFoods`,
`runProgram`, `xp`, `streak`, `prTargets`, `goals`, `trainingProfile`
(contains `injuriesOrLimitations`), `coach` (readiness history, stall flags),
`friendChallenges` (privacy says "challenges" — ambiguous). None is a new
Play data *category* (all Health & fitness / Personal info already declared),
so Data Safety answers stay valid; the privacy policy's field list is simply
incomplete again, in the same way LEG-4/LEG-11 were. Fix: append "custom and
favourite foods, run program, XP/streak, PR targets, goals, training profile
(incl. limitations you entered), and coach readiness history" to privacy §1
cloud bullet + §4 Health & Fitness; bump LEGAL_VERSION.

### P2-L3 — MEDIUM — Form Coach results reach AI providers; privacy says results stay on device
Privacy §1: "Only the measured results (rep counts and joint angles) are kept,
in this device's local storage." But coach chat embeds form-session trend
lines into the AI context (`src/lib/coach-chat.ts:840-851`,
`CoachChatSection.tsx:430` passes `formSessions`), so form-check results are
shared with Groq/OpenRouter-free/Gemini when the user chats — and privacy §2's
context list doesn't mention them. Video itself never leaves the device (true).
Related: on native, Form Coach downloads the 28 MB MediaPipe payload from the
production origin on first use (RELEASE.md §4) — network traffic to Vercel not
mentioned in the Form Coach bullet or the Guest Mode "only network traffic"
sentence. Fix: privacy §1 Form Coach bullet → "…results stay on this device
except summary trends included in coach-chat context if you use it (Section 2);
in the Android app the analysis model downloads from our servers on first
use." Add "form-check summary" to §2 context list.

### P2-A1 — MEDIUM — Compliance permissions table omits RECORD_AUDIO (and 4 more)
`PLAY_STORE_COMPLIANCE.md` Permissions declarations table lists only INTERNET,
CAMERA, POST_NOTIFICATIONS. The merged manifest also carries RECORD_AUDIO
(dangerous/sensitive — the one most likely to draw a Play permissions review
question), MODIFY_AUDIO_SETTINGS, VIBRATE, RECEIVE_BOOT_COMPLETED, WAKE_LOCK.
No declaration form is owed for any of them, but the paste-ready doc the owner
will answer from is incomplete, and its POST_NOTIFICATIONS note ("runtime
prompt handled by the WebView/browser") is wrong for native (plugin + Reminder
Center flow). Fix: add the five rows with justifications from the manifest
comments; correct the notifications note.

### P2-L4 — LOW — Privacy §2 report-button list omits parse-meal; terms call OpenRouter "commercial"
Privacy §2 lists coach chat, meal scan, barcode, voice, post-workout — MealsPage
parse-meal also has the button (under-disclosure only). `terms/page.tsx:134`
says "powered by commercial AI providers — Groq, OpenRouter, and Google
Gemini" before §4's free-tier clarification at :140; a skim reader gets the
wrong impression LEG-2 fixed elsewhere. Fix: add "meal text parsing" to the
privacy list; drop "commercial" at terms:134.

### P2-A2 — LOW — RELEASE.md tells owner to bump versionCode manually; scripts already auto-bump
`docs/RELEASE.md:73-76` step 1 says bump versionCode +1 per upload, but
`build-aab.sh/.ps1` auto-bump before bundleRelease (AND-15) — following both
double-bumps (harmless but confusing), and the very first AAB will ship as
versionCode 2, not 1 (also harmless; Play accepts any first code). Fix:
RELEASE.md step 1 → "versionCode is bumped automatically by the build script
(SKIP_VERSION_BUMP=1 to rebuild the same artifact); only edit versionName via
VERSION."

### P2-L5 — LOW — Stale comments contradicting fixed disclosures
`src/lib/ai-provider.ts:217-219` comment still says meal photos go to "Groq
LPU, then Google Gemini… Only when Groq is unavailable does the cascade fall
through to OpenRouter" — the pre-LEG-2 order. `src/app/delete-account/page.tsx:5`
header comment still claims "CCPA Compliant" (LEG-20b removed it from UI only).
`src/lib/storage.ts:115-136` `getOrCreateGuestId` mints a stable
`ascend_guest_id` — currently dead code (no callers), but compliance doc asserts
"no guest ID exists"; if anything ever calls it, that claim and the Data Safety
User IDs row break silently. Fix: correct both comments; delete the dead
guest-id function or disclose it.

## Play-submission blocker checklist

**Code blockers (fix before submission):**
- [ ] P2-L1 local-wipe bug (HIGH) — one-function fix + test.
- [ ] P2-L2/P2-L3 privacy copy + LEGAL_VERSION bump to 2.15 (MEDIUM).
- [ ] P2-A1 compliance permissions table (MEDIUM, doc-only).

**Owner-only steps (cannot be done from code):**
- [ ] Play developer account (organization, SHIVAM KUMAR) + $25 + identity
      verification; D-U-N-S 310228793 on file.
- [ ] Generate upload keystore + `android/keystore.properties`, back up twice,
      enroll Play App Signing (RELEASE.md §1-3).
- [ ] First signed AAB on JDK 21 machine; verify merged manifest (no
      SCHEDULE_EXACT_ALARM, no health permissions), R8 smoke test on device:
      offline launch, Google sign-in round trip, backup export/import, voice,
      barcode, reminder delivery, back-button/modal behaviour, edge-to-edge,
      fontScale, themed icon, notification icon.
- [ ] Supabase redirect allowlist: add `com.ascend.training://auth-callback`
      (RELEASE.md §6); confirm Site URL.
- [ ] Batch 4 migration decision: backup + apply
      `2026121501_…user_state.sql` or ship client-only (tolerates both).
      Privacy copy already describes post-migration sync.
- [ ] `SUPABASE_DELETION_SECRET` set in Vercel; live deletion run on a
      throwaway account (in-app + web).
- [ ] Sentry dashboard: confirm Session Replay/tracing off or disclose;
      confirm support mailbox receives mail; Play contact email =
      ascendfitnessapp.help@gmail.com.
- [ ] Play Console forms: Data Safety (compliance table), IARC, target
      audience 13+, Health apps declaration, ads = none, app access =
      guest mode, privacy + deletion URLs.
- [ ] Store listing assets (icon, feature graphic, screenshots, descriptions —
      no medical claims, no exact-alarm timing promises).
- [ ] Splash image (`public/images/splash-athlete.jpg/.webp`) license
      provenance — confirm/record or replace (LEG-20a).
- [ ] After first upload: replace assetlinks.json placeholder with Play
      signing SHA-256 (App Links start verifying; until then share links open
      in browser — graceful).

**Explicitly not blockers:** Health Connect declaration (removed), exact-alarm
declaration (stripped), closed testing 12/14 (organization account), 64-bit
(no native libs), target API (36 ✓).
