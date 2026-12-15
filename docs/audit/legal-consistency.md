# Legal consistency table — Batch 7 (2026-12-15)

Exit-criteria evidence: every material claim in the privacy policy, terms,
in-app notices, README, and Play Data Safety draft vs the code that backs it.
Legal version 2.14 (`src/lib/legal.ts:17`). Line numbers as of Batch 7 tree.

| # | Claim (where) | Code evidence | Match? |
|---|---|---|---|
| 1 | Name/email/DOB/device IDs never sent to AI providers (privacy §2) | `src/lib/ai-context.ts:39` (no Name field); `src/lib/coach-chat.ts:866` (minor flag only, no exact age; no userName field in CoachChatUserData); tests/batch7-privacy-legal.test.ts | ✅ |
| 2 | AI context = gender, bodyweight, goal/experience, workouts, PRs, meals summary, injuries, pain episodes, check-in notes, minor flag (privacy §2) | `src/lib/ai-context.ts` buildCompactUserContext; `src/lib/coach-chat.ts` buildCoachChatContext (painEpisodes, checkinToday, athleteFacts) | ✅ |
| 3 | Provider order Groq → OpenRouter (free-tier) → Gemini, text and vision (privacy §2, terms §4, aiNotice.mealScan en/hi, README, compliance) | `src/lib/ai-provider.ts:421/441/459` vision stages; `:678/698/718` text stages | ✅ |
| 4 | Free-tier models may retain/train on submitted content; commercial tiers don't train on API data; no-data-collection instruction sent (privacy §2) | OpenRouter `:free` models in chain (ai-provider.ts stage 2); provider terms themselves UNVERIFIED from repo — owner re-checks provider terms at submission | ⚠️ code ✅, provider terms UNVERIFIED |
| 5 | Meal photos not stored by ASCEND (privacy §2, notices) | scan-meal route processes in-memory, no storage write (src/app/api/ai/scan-meal/route.ts) | ✅ |
| 6 | Voice: Android on-device recognition; web may use browser-provider servers; transcript to AI chain; no raw audio stored (privacy §2/§3, README) | src/lib/voice-logger.ts; src/app/api/ai/parse-voice/route.ts | ✅ |
| 7 | Report button on coach chat, meal scan, barcode, voice, post-workout (privacy §2) | CoachChatSection.tsx:590; ScanMealModal; BarcodeScannerModal; VoiceWorkoutLoggerModal; PostWorkoutTakeModal; MealsPage (parse-meal) — test-pinned in batch7 tests | ✅ |
| 8 | Reports sent to developer via feedback pipeline + local copy (privacy §1/§2, terms §4) | src/components/ReportAIModal.tsx:101 (`[AI-REPORT]` title, category general — DB CHECK has no ai-report value, no migration needed) | ✅ |
| 9 | Cloud sync field list incl. avatar, DOB, habits, check-ins, coach (privacy §1/§4, compliance, README) | src/lib/supabase/sync.ts:4228-4229 (avatar_url, date_of_birth), profile row 4204-4210, USER_STATE_SLICE_KEYS sync.ts:785 | ✅ (DOB/avatar/user_state sync only after owner applies Batch 4 migration; client degrades silently pre-migration) |
| 10 | Guest Mode local-only; DOB on-device in guest mode (privacy §1) | Zustand persist localStorage; sync only when signed in | ✅ |
| 11 | Progress photos + Form Coach device-only (privacy §1) | ascend_progress_photos_v1 local key; MediaPipe on-device (Batch 2b: model loads from production origin on native, video never uploaded) | ✅ |
| 12 | Feedback + device diagnostics stored/emailed via Resend (privacy §1) | src/app/api/feedback/route.ts; src/lib/feedback-sanitize.ts diagnostics allowlist | ✅ |
| 13 | Share links encode plan/progress + entered name; ASCEND receives no copy (privacy §1) | src/lib/program-sharing.ts; src/lib/friend-challenges.ts | ✅ |
| 14 | IP processed for rate limiting; counters keyed by IP/hash, expire with window (privacy §1/§4) | src/lib/rate-limit.ts; src/lib/ai-quota.ts; api_rate_limits table. Row purge job UNVERIFIED in live DB | ⚠️ code ✅, live purge UNVERIFIED |
| 15 | QStash receives no personal data; push endpoint only to push service (privacy §1, compliance, README) | src/app/api/notifications/dispatch/route.ts (signed empty trigger) | ✅ |
| 16 | Telemetry GA4/Sentry/Vercel Analytics consent-gated, named in consent copy; technical identifiers disclosed (privacy §4, banner, Settings) | src/components/TelemetryProvider.tsx consent gate; i18n telemetry.body / settings.diagnosticsHint (en+hi) | ✅ (Sentry project settings UNVERIFIED — Session Replay defaults must be checked in Sentry dashboard) |
| 17 | Clarity not configured, not declared, hosts not in CSP (compliance, SECURITY.md) | next.config.js: zero clarity hosts (SEC-7); TelemetryProvider comment | ✅ |
| 18 | Developer identity SHIVAM KUMAR + support email (privacy §8, terms §8) | src/app/privacy/page.tsx:223; src/app/terms/page.tsx:180; SUPPORT_EMAIL src/lib/legal.ts:11 | ✅ (Play Console contact must match — owner step) |
| 19 | Account deletion in-app + web; all user tables + feedback + auth user + local wipe (privacy §5, compliance, README) | src/app/api/auth/delete-account/route.ts TABLES_TO_DELETE incl. user_state:90, feedback purge by validated email, auth admin delete; /delete-account page | ✅ (live run UNVERIFIED — needs test account; SUPABASE_DELETION_SECRET must be set in Vercel, SEC-13) |
| 20 | Deletion record kept, anonymized on completion (privacy §5) | consumed_deletion_nonces ledger, route anonymization | ✅ |
| 21 | Age gate 13+; nothing stored under 13 (privacy §6, compliance) | onboarding PersonalDetailsScreen; terms eligibility | ✅ |
| 22 | Open Food Facts anonymous lookup + ODbL credit in UI (privacy §3) | src/app/api/barcode/route.ts proxy; BarcodeScannerModal.tsx:1011 credit, source-tagged in src/lib/openfoodfacts.ts | ✅ |
| 23 | Legal version bump announced in-app, non-blocking (terms §8) | src/lib/legal-ack.ts + src/components/LegalUpdateBanner.tsx mounted in layout; test-pinned logic | ✅ |
| 24 | Data Safety answers (compliance table + README table) | Rows aligned to rows 1-17 above in Batch 7 | ✅ |
| 25 | No ads, no data sold (privacy §4, compliance) | No ad SDKs in package.json; no sale code paths | ✅ |

## UNVERIFIED (owner checks)
- Sentry project settings: Session Replay / tracing defaults in the CDN loader — check Sentry dashboard; disable replay or disclose.
- Provider retention terms (Groq/OpenRouter/Gemini) current wording at submission time.
- api_rate_limits live row cleanup (pg_cron/TTL) in Supabase.
- SUPABASE_DELETION_SECRET actually set in Vercel production (deletion 503s without it).
- Live account-deletion run against a throwaway account (in-app + web).
- Play Console developer contact email = ascendfitnessapp.help@gmail.com; mailbox receives mail.
- Splash image license provenance (LEG-20a, still open).
