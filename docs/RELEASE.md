# ASCEND Android Release Guide

How to produce the signed AAB for Google Play. The keystore and its
passwords are **owner-only**: they are never committed, never shared
in chat, and no automation creates them. `android/keystore.properties`,
`*.jks`, and `*.keystore` are gitignored.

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

1. Bump versions in `android/app/build.gradle`:
   - `versionCode`: **+1 for every upload** to any Play track
     (Play rejects reused codes).
   - `versionName`: user-visible, e.g. `1.0.1`, `1.1.0`.
2. Build:
   - Windows: `.\scripts\build-aab.ps1`
   - macOS/Linux: `./scripts/build-aab.sh`
   Both run `npm ci` (AAB script only) → `npm run build` →
   `npx cap sync android` → `gradlew bundleRelease`.
   Output: `android/app/build/outputs/bundle/release/app-release.aab`.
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
