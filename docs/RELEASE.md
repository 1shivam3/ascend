# ASCEND Android Release Guide

How to produce the signed AAB for Google Play. The keystore and its
passwords are **owner-only**: they are never committed, never shared
in chat, and no automation creates them. `android/keystore.properties`,
`*.jks`, and `*.keystore` are gitignored.

## 0. Toolchain (AND-9)

- **JDK 21 is required** — Capacitor 8's `capacitor.build.gradle`
  forces Java 21 source/target compatibility, and AGP 8.13 needs
  JDK 17+ to run. JDK 17 alone will not build this project. Verify
  with `java -version` (must report 21.x) and point `JAVA_HOME` at
  the JDK 21 install before running any Gradle/build script.
- Android Gradle Plugin **8.13.0** (root `android/build.gradle`),
  matching the Capacitor 8.5.3 template and its plugins.
- Gradle wrapper **8.14.3** (`android/gradle/wrapper/`), the version
  the Capacitor 8.5 template ships; AGP 8.13 requires Gradle 8.13+.
- Android SDK with platform 36 (`compileSdk`/`targetSdk` 36).

## 1. One-time: create the upload keystore (owner runs this)

Requires JDK 21 (`keytool` ships with the JDK). Run from the repo root:

```bash
keytool -genkeypair -v \
  -keystore android/ascend-upload.jks \
  -alias ascend-upload \
  -keyalg RSA -keysize 2048 -validity 10000
```

`keytool` will prompt for a keystore password, your name/org details,
and a key password (press Enter to reuse the keystore password).
Use a strong password and store it in your password manager.

> **Back up `android/ascend-upload.jks` + both passwords in two
> separate places** (e.g. password manager + encrypted USB/cloud).
> With Play App Signing (below) a lost *upload* key can be reset by
> Google support, but it takes days and identity verification —
> treat the backup as mandatory, not optional.

## 2. One-time: create `android/keystore.properties`

Copy this template to `android/keystore.properties` and fill in the
values you chose above. This file is gitignored — never commit it.

```properties
storeFile=../ascend-upload.jks
storePassword=YOUR_KEYSTORE_PASSWORD
keyAlias=ascend-upload
keyPassword=YOUR_KEY_PASSWORD
```

`storeFile` is resolved by Gradle relative to `android/app/`, hence
the `../` for a keystore in `android/`. Keep the keystore itself
outside the repo if you prefer and use an absolute path — just never
commit either file.

When `keystore.properties` is absent, release builds configure fine
and produce an **unsigned** bundle (CI/fresh clones don't break);
Play rejects unsigned uploads, so check the build script's warning.

## 3. Play App Signing

Enroll in **Play App Signing** when creating the app in Play Console
(it is the default for new apps): Google holds the app signing key,
and the keystore above is only your *upload* key. Benefits: a lost
upload key can be reset, and Google can re-sign for distribution.
Upload the AAB signed with the upload key; Play re-signs it.

## 4. Every release

1. Versions:
   - `versionCode` is bumped automatically by the build script
     (`build-aab.sh`/`.ps1`, AND-15) before `bundleRelease` — do NOT
     bump it by hand as well, or it double-bumps. Set
     `SKIP_VERSION_BUMP=1` only to rebuild the same artifact.
     (Play rejects reused codes; the first AAB therefore ships as
     versionCode 2, which Play accepts.)
   - `versionName`: user-visible, e.g. `1.0.1`, `1.1.0` — edit only
     the repo-root `VERSION` file (`build.gradle` reads it).
2. Build:
   - Windows: `.\scripts\build-aab.ps1`
   - macOS/Linux: `./scripts/build-aab.sh`
   Both run `npm ci` (AAB script only) → `npm run build:native`
   (static export into `out/`, API base baked as
   `https://ascendtonext.vercel.app`) → `npx cap sync android` →
   `gradlew bundleRelease`.
   Output: `android/app/build/outputs/bundle/release/app-release.aab`.

   The Android app is a **bundled shell**: the web app ships inside
   the AAB (`webDir: 'out'`, no `server.url`), so it launches
   offline and web deploys do NOT change the shipped app. API calls
   go cross-origin to the production domain
   (`src/lib/api-client.ts`); the API middleware allowlists the
   native origins (`https://localhost`, `capacitor://localhost`)
   for CORS. Form Coach's 28 MB MediaPipe wasm+model is NOT in the
   AAB — it downloads from the production origin on first use, so
   first Form Coach use needs network (accepted tradeoff).
3. Verify before uploading:
   - The script printed no "UNSIGNED" warning.
   - `keytool -printcert -jarfile <aab>` shows your upload cert
     (or check with Android Studio's APK Analyzer).
   - Merged manifest check (Android Studio → AndroidManifest.xml →
     Merged Manifest tab): no `SCHEDULE_EXACT_ALARM`, no
     `android.permission.health.*` permissions. v1 ships without
     exact alarms and without Health Connect, so no Play
     declarations are owed for either.
   - Install the release build on a real phone and smoke-test:
     launch, onboarding, log a workout, voice logging, barcode
     scan, notifications permission + a reminder, backup export.
     (Release builds run R8 minification — this is where missing
     keep-rules would surface.)
4. Upload the AAB in Play Console and complete the release notes.

## 5. Debug APK (device testing only)

- Windows: `.\scripts\build-apk.ps1`
- Output: `android/app/build/outputs/apk/debug/app-debug.apk`

Prerequisites for both scripts: Node + npm, JDK 21 (`JAVA_HOME`),
Android SDK (`ANDROID_HOME`, or the platform default location).
No machine-specific paths are hardcoded in the scripts.

## 6. One-time owner steps for the bundled shell (Batch 2b)

### Supabase Auth redirect allowlist (native Google/Apple sign-in)

Native sign-in opens the system browser and returns via deep link.
In Supabase Dashboard → Authentication → URL Configuration →
**Redirect URLs**, add exactly:

```
com.ascend.training://auth-callback
```

Keep the existing web entries (`https://ascendtonext.vercel.app`
and any preview URLs you use). Without this entry Supabase refuses
the redirect and native sign-in cannot complete. Also confirm
**Site URL** is `https://ascendtonext.vercel.app`.

Web auth (`src/lib/supabase/sync.ts`) deliberately uses
`redirectTo: window.location.origin` — the origin the user is
actually on — rather than forcing the canonical origin: forcing
canonical would land preview-deployment sign-ins on production and
lose the preview session, and Supabase only honors redirect URLs
on this allowlist anyway, so a non-allowlisted origin cannot be
abused. Consequence: every origin you sign in from must be listed
here. Exact entries to have:

```
https://ascendtonext.vercel.app
com.ascend.training://auth-callback
```

Add a preview wildcard (e.g. `https://*-<vercel-scope>.vercel.app`)
only if you actually test OAuth/magic-link on preview deployments —
each wildcard widens where session tokens can be delivered.

**PKCE (Batch 15, P3-H1 — FIXED-NEEDS-DEVICE).** The client now sets
`flowType: 'pkce'` and `detectSessionInUrl: false`
(`src/lib/supabase/client.ts`). Callbacks carry a one-time `?code=`
instead of tokens; the app exchanges it only while a fresh sign-in
intent (recorded when the flow started on that device, 60-minute
window) exists, and implicit `#access_token=…` links are stripped
and refused. Dashboard consequences:

- The Redirect URLs above are unchanged — PKCE uses the same
  allowlist. No new Supabase setting is required; confirm the two
  exact entries are present and **Site URL** is the production
  origin, as above.
- Email links (magic link, signup confirmation, password recovery)
  now complete only in the **same browser/app that requested them**
  and within the intent window — that is the PKCE verifier binding,
  by design. A link opened on another device, or after an hour,
  will not sign in; the user requests a fresh link or signs in with
  password/OTP code instead. Old implicit-flow links already sitting
  in inboxes stop working.
- Verify on a real phone before release: native Google sign-in
  round trip (Custom Tab → `com.ascend.training://auth-callback` →
  signed in), web Google sign-in, magic-link sign-in, and that a
  hand-fired callback URL with no sign-in in progress does nothing.

### Canonical domain (old Vercel alias)

`ascend-ten-lovat.vercel.app` must redirect to
`ascendtonext.vercel.app`. The code half is done
(`next.config.js` host-matched permanent redirect, exact host only
so previews are untouched). Dashboard half, in Vercel → project →
Settings → Domains:

1. Confirm `ascendtonext.vercel.app` is the production domain.
2. If `ascend-ten-lovat.vercel.app` is listed as a domain on the
   project, set it to **Redirect to** `ascendtonext.vercel.app`
   (308). If it is not listed, the code redirect alone handles it
   as long as the alias still routes to this project.
3. Verify: `curl -I https://ascend-ten-lovat.vercel.app/` shows a
   308/301 to `https://ascendtonext.vercel.app/`.

### Device checks owed (FIXED-NEEDS-DEVICE)

On a real phone with the release build: offline first launch
renders the app; Google sign-in round trip via Custom Tab returns
signed in; backup export opens the share sheet and the saved file
imports back; Form Coach first use downloads MediaPipe assets;
AI coach/meal scan work from the bundle (CORS + API base).

## 7. Batch 4 sync migration (owner runs — FUNC-1/4/8)

`supabase/migrations/2026121501_batch4_sync_composite_keys_extras_user_state.sql`
converts row-table primary keys to `(user_id, id)` (deterministic
template plan ids collided across accounts), adds `extras` jsonb
columns, `profiles.date_of_birth`/`user_mode`, and the `user_state`
table (complete signed-in restore). **No automation runs this.**

Deploy order — the Batch 4 client tolerates both schemas
(conflict-target fallback, bare-variant retries, missing-table
tolerance), so either order is safe:

1. Ship the Batch 4 client build (web deploy / Play release).
2. Take a database backup first. The Supabase org is on the free
   plan (no dashboard restore points): run the **Database backup**
   GitHub Actions workflow manually and confirm the encrypted
   artifact exists (docs/BACKUP.md).
3. Open the migration file, read it, paste it into the Supabase
   SQL Editor, run it. It is one transaction with pre-flight
   assertions; any surprise aborts everything.
4. Run the post-check query at the bottom of the file; confirm
   composite PKs.
5. Sign in on two devices/accounts, sync template plans on both,
   confirm no quarantine entries appear in Settings.

Rollback file:
`supabase/migrations/rollbacks/2026121501_batch4_sync_composite_keys_extras_user_state_rollback.sql`
(kept in a subfolder so migration tooling never applies it).
Warning in its header:
once two accounts share a template id (the normal post-fix state),
rollback by SQL is impossible — restore from the backup instead.

## 8. Batch 8 reliability deploy checks (owner, after web deploy)

1. **Service worker (REL-1):** `curl -s https://ascendtonext.vercel.app/sw.js | head -5`
   — cache name must be `ascend-<deploy-sha>-cache` (not `dev`), and
   the body must contain `discoverShellAssets`. Then in Chrome
   DevTools → Application → Cache Storage after one visit: the
   `ascend-<sha>-cache` must contain `/` plus `/_next/static/*.js|css`
   shell chunks, and `ascend-static-v1` accumulates lazy chunks.
   Offline relaunch (airplane mode) must render the app.
2. **Function duration (REL-2):** Vercel Dashboard → ascend →
   Settings → Functions: confirm the plan allows `maxDuration = 30`
   (AI + dispatch routes). Code values are Hobby-valid; this is a
   confirmation, not a change.
3. **Sentry (REL-5):** accept telemetry consent on production,
   trigger a test error, confirm the event arrives in Sentry
   (client boundary capture + server capture via the consent
   header). Decline consent and confirm nothing arrives.
4. **Dispatch (REL-10):** `node scripts/qstash-manage.mjs list`
   with the production token — confirm the schedule exists and its
   cadence; a total-failure dispatch run now returns 502 so QStash
   retries instead of recording success.

## 9. Payload/row caps migration (owner runs — P3-H2/P4-H2)

`supabase/migrations/2026121503_payload_row_caps.sql` adds size
CHECKs on every user-writable JSONB/TEXT column and per-user
row-cap triggers, bounding one account to ~337 MB worst case
(arithmetic in `src/lib/payload-caps.ts`). Until it runs, one
free account can fill the shared database via PostgREST.
**No automation runs this.**

Apply order: **after §7 (2026121501)** — 1503 caps objects 1501
creates (`user_state`, `extras` columns,
`profiles.diet_preference_source`); running 1503 first is safe
but leaves those uncapped until a re-run.

1. Confirm §7 (1501) has been applied and its post-check passed.
2. Take a database backup first. The Supabase org is on the free
   plan (no dashboard restore points): run the **Database backup**
   GitHub Actions workflow manually and confirm the encrypted
   artifact exists (docs/BACKUP.md).
3. Open the migration file, read it, paste it into the Supabase
   SQL Editor, run it. It is one transaction; the pre-flight
   aborts (naming the table) if any existing row or per-user
   count already exceeds a cap — trim or raise that cap in
   `payload-caps.ts` + the SQL together, never silently.
4. Run the post-check queries at the bottom of the file; confirm
   `cap_*_size` constraints and `trg_*_row_cap` triggers exist
   for every table, including `user_state`.
5. Sign in, log a workout + meal, confirm sync still succeeds
   (edits to existing rows are never blocked by the row caps).

Rollback file:
`supabase/migrations/rollbacks/2026121503_payload_row_caps_rollback.sql`
— lossless (drops only constraints/triggers/function/indexes),
but the DB-fill exposure returns until re-applied.
