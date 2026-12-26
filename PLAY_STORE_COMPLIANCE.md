# ASCEND — Google Play Compliance Checklist

Last audited: December 15, 2026 (Batch 13D legal pass: privacy v2.15, user_state slice enumeration + form-check AI disclosure + complete permissions table; Batch 7 legal pass before it; originally October 20, 2026, PR #13)
Production URLs (must stay live — Play reviewers fetch them):

- Privacy Policy: https://ascendtonext.vercel.app/privacy
- Terms of Service: https://ascendtonext.vercel.app/terms
- Health Disclaimer: https://ascendtonext.vercel.app/disclaimer
- **Account deletion URL: https://ascendtonext.vercel.app/delete-account**

## Status of every requirement

| Requirement | Status | Where / notes |
|---|---|---|
| Privacy policy (public URL, accurate) | ✅ Done | `/privacy` v2.18 — discloses Supabase sync (incl. the exact 18 `user_state` slices + deletion markers), AI providers (Groq → OpenRouter → Google Gemini) incl. form-check summaries in coach-chat context, Form Coach first-use model download (~28 MB from ASCEND servers; video never uploaded), Upstash QStash scheduling, Resend email, device-only progress photos, consent-gated diagnostics (GA4 / Sentry; Vercel Analytics + Speed Insights web-only, scoped as such in §4), retention + user rights. Contact email constant: `src/lib/legal.ts` (`SUPPORT_EMAIL`). **Must match the email in Play Console.** |
| Terms of service | ✅ Done | `/terms` v2.18 (shared LEGAL_VERSION; terms content unchanged in 2.18) — 13+ eligibility, medical/assumption-of-risk section, multi-provider AI terms, deletion rights. |
| Health disclaimer (fitness/nutrition ≠ medical advice) | ✅ Done | Terms §2 + `/disclaimer` page + visible line in Settings legal area + link from Settings. |
| Account deletion in-app | ✅ Done | Settings → Delete Account (typed "DELETE" confirmation). Calls `/api/auth/delete-account`, which purges **all** user tables server-side (incl. `user_feedback`, `push_subscriptions`, `notification_preferences/deliveries`) **and** the Supabase Auth user via service role, then wipes ASCEND's local data: every `ascend_*` app-data key, `sb-*` sign-in tokens, session copies, and app caches. Kept by design (non-personal device settings only, P3-M3): theme keys (`ascend_theme`/`ascend_theme_mode`/`ascend_has_custom_theme`), backend connection config (`ascend_supabase_url`/`ascend_supabase_anon_key`), logged-out latch (`ascend_logged_out`), purge marker (`ascend_purge_at`), tab-leader record (`ascend_tab_leader`). Privacy §5 states the same scope. |
| Account deletion web URL (Play mandatory: app name + steps + submit) | ✅ Done | `/delete-account` — describes in-app steps and offers an email-verification flow (single-use token via Resend) for users who uninstalled. |
| Minimum age 13+ | ✅ Done | Onboarding details screen rejects age < 13 with a clear message and stores nothing (also enforced in Edit Profile: 13–120). Terms state 13+ (16+ in EEA). |
| Target SDK | ✅ Done | `android/variables.gradle`: compile/target SDK **36**, min SDK 24. Meets the Play requirement (API 36, Android 16) for new apps since Aug 31, 2026. |
| Notification permission (Android 13+) | ✅ Done | `POST_NOTIFICATIONS` added to `AndroidManifest.xml`. |
| Camera permission | ✅ Done | `CAMERA` declared; `<uses-feature android.hardware.camera required="false">` added — devices without a camera can still install. |
| App name | ✅ Done | `capacitor.config.ts` `appName: 'ASCEND'`, appId `com.ascend.training`. |
| Ads / tracking SDKs | ✅ None bundled | No ad SDKs. Diagnostics (Google Analytics 4 / Sentry) are **configured in production** (verified 2026-12-14: `NEXT_PUBLIC_GA_ID` + `NEXT_PUBLIC_SENTRY_DSN` set for production) but load **only** after explicit user opt-in via the consent banner / Settings toggle — nothing loads or is collected before consent. Microsoft Clarity code exists but is **not configured** in production (no `NEXT_PUBLIC_CLARITY_ID`) and must not be declared. **Vercel Analytics + Speed Insights are web-only** (P3-G4, Batch 16c; Speed Insights added 2026-12-26): their same-origin `/_vercel/*` script/beacon don't exist in the bundled Android shell, the native CSP doesn't allowlist them, and `TelemetryProvider` gates them off native behind the same consent opt-in — **do not declare Vercel in the Android Data Safety form**; they are disclosed for the web version in `/privacy` §4 only. Speed Insights must be enabled in the Vercel dashboard or it is a silent no-op. |
| Data Safety section | 📋 Answers prepared | See below — paste into Play Console. |
| Content rating (IARC) | 📋 Guidance below | User completes in Console. |
| Health apps declaration | 📋 Guidance below | User completes in Console. |
| Signed AAB | ⛔ User only | See checklist below. `scripts/build-apk.ps1` produces a **debug APK only** — not submittable. |
| **Reminder delivery (Android app)** | ✅ Resolved — local notifications | In-app reminders are scheduled **on-device** via `@capacitor/local-notifications` (see below). Web push remains the browser/PWA path. FCM is future-only. |

## Reminder delivery — how it works now

Reminder notifications use two delivery paths:

- **Browser / PWA:** web push (VAPID) via the existing `/api/notifications/*`
  backend and QStash dispatch — unchanged.
- **Android app (Capacitor):** web push cannot deliver inside the WebView when
  the app is closed, so reminders are scheduled **on the device** with
  `@capacitor/local-notifications` (`src/lib/local-notifications.ts`). The
  on-device planner mirrors the server dispatcher's rules (training days from
  the weekly schedule, meal times, water intervals across the awake window,
  weekly report, nothing inside quiet hours) over a rolling 14-day horizon,
  re-synced on app start, on preference/schedule changes, and on every
  foreground resume. The plugin merges `POST_NOTIFICATIONS`,
  `RECEIVE_BOOT_COMPLETED`, and `WAKE_LOCK` itself, so scheduled reminders
  survive reboot and fire while the app is closed.

**FCM is future-only:** native *server-initiated* push (announcements,
cloud-generated recaps sent to users who never open the app) would need
Firebase Cloud Messaging bridged to `/api/notifications/*`. It is **not**
required for the reminder features the app ships today.

## Data Safety section — prepared answers

Data is **encrypted in transit** (TLS everywhere). Users can request deletion: **Yes**
(in-app + web URL above). No data is sold. No ads.

**Paste-in guidance (P4-G4D, Batch 17):** in Play Console, answer **Shared = Yes** for
every row whose Shared cell below starts with "Yes" — including Name, Email address, and
Other info. Name/Email are shared only as the identity attached to a feedback copy emailed
to support via Resend (signed-in submitters only; never sent to AI providers), and Other
info is shared only as the gender/bodyweight slice of AI training context. Do not paste
"Shared = No" for those three rows: the Feedback and Health & fitness rows below already
admit the Resend/AI transfers, and the form must not contradict itself.

| Data type (Play category) | Collected? | Shared? | Required/Optional | Purpose |
|---|---|---|---|---|
| Name (Personal info) | Yes, if account created | Yes — only as the identity attached to a feedback copy emailed to support via Resend when a signed-in user submits feedback; never sent to AI providers (LEG-1 fix) | Optional (account) | Account management, app functionality, support |
| Other info (Personal info): gender, height, diet preference, goals, date of birth | Yes, if account created (profile sync) | Yes — gender/bodyweight ride in AI training context when the user invokes AI features (Groq → OpenRouter → Gemini; free-tier may retain); DOB never sent, minor flag only | Optional | App functionality, personalization |
| Email address (Personal info) | Yes, if account created | Yes — only as the identity attached to a feedback copy emailed to support via Resend when a signed-in user submits feedback, and as the recipient of the account-deletion verification email via Resend | Optional (account) | Account management, account deletion verification, support |
| User IDs (Personal info) | Yes (Supabase account ID; guest mode mints an on-device guest profile ID — `ascend_guest_id` in local storage, the guest onboarding identity — and guest AI quota keys are server-side IP hashes) | No | Required for account; guest ID local-only | App functionality |
| Workouts, PRs, body metrics/measurements, nutrition, coach plans, and the 18 synced app-state slices — macro goals, weekly schedule, water/creatine/gym-attendance logs, XP, streak, monthly challenges, friend challenges (incl. entered names + scores), run-program enrollment, daily check-ins, custom + favourite foods, PR targets, training profile (incl. injuries/limitations entered), weekly reviews, selected goals, coach state (readiness history, stall flags, deload/calorie-adjustment records) — plus deletion markers (record IDs + timestamps) (Health & fitness) | Yes | Yes — training context (incl. form-check summaries, never video) shared with AI providers (Groq → OpenRouter → Gemini; free-tier may retain) only when user invokes AI features | Optional (cloud sync + AI features; local-only in Guest Mode) | App functionality, personalization |
| Meal photos (Photos & videos) | Yes — only when the user uses AI meal scan; **not stored on ASCEND servers** | Yes — Groq first, then OpenRouter free-tier vision (may retain), then Google Gemini | Optional (the scan feature) | App functionality |
| Profile avatar photo (Photos & videos) | Yes, if set + account (synced in profiles.avatar_url) | No | Optional | Account management |
| Progress photos | **No** — stored only on the user's device, never uploaded | No | — | — |
| Form Coach video | **No** — analyzed on-device, never uploaded (first use downloads the ~28 MB analysis model from ASCEND servers; no user data sent with it) | No | — | — |
| Form-check result summaries (Health & fitness) | Yes — kept on-device; a one-line summary may sync inside weekly reviews if signed in | Yes — summary lines included in AI coach-chat context (Groq → OpenRouter → Gemini; free-tier may retain) only when user chats | Optional | App functionality, personalization |
| Voice recordings (Audio) | **Yes** — only when the user invokes hands-free voice logging. The plugin (`@capacitor-community/speech-recognition` v7) uses Android's standard `SpeechRecognizer` (usually Google's speech service), which may send audio to Google's servers unless an offline language pack handles it; the plugin exposes no offline/on-device option (Batch 15 P3-G1). Web path may process audio on the browser provider's servers. ASCEND stores no audio | Yes — audio to the device speech service (Google/browser provider) for transcription; transcript text to AI providers | Optional | App functionality |
| Push subscription endpoint (Device or other IDs) | Yes, if web reminders enabled (Android reminders are local) | Yes — push service only; QStash trigger carries no personal data | Optional | App functionality (reminders) |
| Analytics client ID / IP address (Device or other IDs) | Yes — only after consent opt-in (GA4 client ID, Sentry event metadata) | Yes — Google, Sentry (processing). Vercel Analytics + Speed Insights are web-only, not in the Android app — do not declare | Optional (consent) | Analytics, diagnostics |
| Feedback messages (App activity / user-generated content) | Yes, if the user submits feedback | Yes — emailed to support via Resend when configured, with the signed-in submitter's name/email attached (see Name/Email rows) | Optional | App functionality, support |
| Diagnostics / usage analytics | Yes — **only if the user opts in** via the consent banner (GA4 usage events; Sentry crash/error diagnostics). Vercel Analytics + Speed Insights run on the web version only, never in the Android app. Nothing is collected before consent or after declining | Yes — with Google (GA4) and Sentry, for processing only | Optional (consent) | Analytics, crash/error diagnostics. Standard technical identifiers (client ID, IP, device type) + sanitized app events — never workout, nutrition, or body data (see `/privacy` §4) |
| Approximate/precise location | No | No | — | — |
| Financial info, contacts, calendar, SMS | No | No | — | — |

## Content rating guidance (IARC questionnaire)

- Category: **Utility / Health & Fitness** (not a game).
- Violence, sexual content, profanity, substances, gambling, digital purchases:
  **No** to all — ASCEND contains none of these.
- **Answer the interaction / user-generated-content questions honestly — do
  not claim "no UGC"** (P3-G5, Batch 16c). ASCEND has no public feed, comments,
  or messaging, and account data is private by default, BUT: friend challenges
  carry creator/participant names and scores; share links/challenge codes let a
  user send plan/progress data (including a name they enter) to anyone with the
  link; and the AI coach chat produces **unscripted generated text** (with an
  in-app report button on every AI surface). If the questionnaire asks whether
  users can share user-generated content or interact with each other / with
  unscripted content, answer **Yes** and describe those features as above.
  Location sharing: **No**. Unrestricted internet access / web browsing: **No**
  (the app only contacts its own API and named providers).
- The questionnaire asks whether the app provides medical advice/diagnosis: answer
  **No** — ASCEND is tracking + general educational guidance, and says so in-app.
  If asked about health/fitness information, answer truthfully that it tracks
  workouts/nutrition and gives general fitness guidance.
- **Expected outcome: do NOT assume Everyone / PEGI 3.** The target audience is
  13+ (under-13 onboarding is blocked), and honest Yes answers on shareable
  UGC / unscripted AI text commonly yield **Teen / PEGI 12**-equivalent
  ratings. That is fine and consistent with the 13+ audience — **accept the
  rating IARC returns; never re-answer to chase a lower one.** A rating above
  the declared target-audience floor is a store-consistency question for the
  owner, not a reason to misdeclare.

## Target audience

- Select **13–15, 16–17, 18+** (or simply 18+ and 13–17 bands). **Do not** select
  under-13 age groups — the app is not designed for children, onboarding blocks
  under-13, and selecting child audiences triggers the Families policy and
  Designed-for-Families requirements the app does not meet.

## Permissions declarations

Complete merged-manifest set (app manifest + Capacitor plugin manifests;
verify against the merged manifest on the first Gradle build — UNVERIFIED
until then). No location, contacts, storage, SMS, phone, or
background-service permissions anywhere.

| Permission | Why | Play form needed? |
|---|---|---|
| `INTERNET` | Cloud sync, AI features, Open Food Facts barcode lookup, Form Coach first-use model download (~28 MB from ASCEND servers) | No (normal permission) |
| `CAMERA` | Live barcode scanning + meal photo capture, only while the feature is in use; `uses-feature camera required=false` | No declaration form (no background use). Runtime prompt when the scanner/camera opens. If asked: "Core functionality — user-initiated scanning." |
| `RECORD_AUDIO` | Hands-free voice workout logging via the device speech recognition service (`@capacitor-community/speech-recognition` also declares it; standard Android recognizer, usually Google's speech service — audio may be processed on Google's servers, see the Voice recordings Data Safety row); `uses-feature microphone required=false`; ASCEND never stores audio | No declaration form. Runtime prompt when voice logging is first used. If asked: "Core functionality — user-initiated voice logging, transcribed by the device speech service." |
| `MODIFY_AUDIO_SETTINGS` | Capacitor's WebChromeClient requests it together with `RECORD_AUDIO` for WebView audio capture and denies the whole request if undeclared (manifest AND-17) | No (normal, install-time; no runtime prompt) |
| `POST_NOTIFICATIONS` | User-configured workout / meal / water reminders, delivered on-device via `@capacitor/local-notifications` | No declaration form. Runtime prompt on Android 13+ is requested by the native plugin from the Reminder Center flow (`requestLocalNotificationPermission` in `src/lib/local-notifications.ts`) — **not** by the WebView/browser; web push is the browser/PWA path only. |
| `RECEIVE_BOOT_COMPLETED` | Merged in by `@capacitor/local-notifications` so scheduled reminders are restored after reboot | No (normal permission) |
| `WAKE_LOCK` | Merged in by `@capacitor/local-notifications` so a due reminder can wake the device briefly to post | No (normal permission) |
| `VIBRATE` | Rest-timer / in-app haptics (`navigator.vibrate` in the WebView) | No (normal permission) |
| _(none)_ | v1 ships **without** Health Connect and **without** exact alarms (owner decision 2026-12-14): the health plugin is removed and `SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM` are stripped from the merged manifest (`tools:node="remove"`); reminders use inexact delivery (`allowWhileIdle: false`) | No Health Connect or exact-alarm declaration owed. Verify in the merged manifest before upload (docs/RELEASE.md §4). |

## Health apps declaration (Play Console → App content → Health apps)

- Declare categories: **Activity and fitness tracking** and **Nutrition and weight management** (tracking only).
- Affirm: the app does **not** diagnose, treat, or claim to treat any medical
  condition; guidance is general educational information. This matches the in-app
  disclaimer (`/disclaimer`, Terms §2, Settings legal line).

## What ONLY the developer can do (Play Console checklist)

1. **Developer account** — create/verify a Google Play developer account ($25 one-time), complete identity verification.
2. **Create the app** — name "ASCEND", default language, app (not game), free.
3. **Signing + AAB** — generate an **upload keystore** (keep it backed up — losing it is painful), enroll in Play App Signing, build a **release AAB** (`bundleRelease` in Android Studio or Gradle) with `targetSdk 36` — Google Play rejects new apps targeting below Android 16 (API 36) since Aug 31, 2026. The repo's `build-apk.ps1` only makes a **debug APK — do not submit it**.
4. **Contact email** — set the Play Console developer contact email to match `SUPPORT_EMAIL` in `src/lib/legal.ts` (`ascendfitnessapp.help@gmail.com`, the dedicated app mailbox created 2026-12-14) **and make sure that mailbox actually receives mail** — reviewers and users use it, and it must match the privacy policy.
5. **App content forms** — paste in:
   - Privacy policy URL (above)
   - Account deletion URL (above)
   - Data Safety answers (table above)
   - Content rating (IARC — guidance above)
   - Target audience 13+ (above)
   - Health apps declaration (above)
   - Ads: **No ads**
   - App access: **"No login required — tap 'Continue as Guest'. All features available in guest mode; sign-in is optional cloud backup."**
   - News app: No. Government app: No. COVID-19: No.
6. **Store listing** — icon (repo has `public/icon-512.png` + maskable), feature graphic, screenshots, short/full description. Do not promise "medical" benefits. Scheduled reminders in the Android app are delivered on-device (local notifications) and are reliable; do not promise server-sent announcements (that would need the future FCM work above).
7. **Closed testing** — N/A: the 12-tester/14-day closed-test requirement applies to new *personal* developer accounts; this is an organization account (SHIVAM KUMAR proprietorship, D-U-N-S on file).
8. **Countries & release** — select distribution countries, complete the declarations, submit for review.

## If you change data practices later

Any new SDK, analytics provider, or data type must be reflected in **all three**
places at the same time: `/privacy`, the Data Safety answers above, and this file.
