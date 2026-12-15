# Phase 3 — Persona Simulations

Read-only code trace of `fix/preplay-audit` @ `f7981c2` (Batches 1–14, ledger 264 rows, zero OPEN).
Four simulation clusters, every claim file:line- or test-evidenced. No app code modified.

## Simulation limits (honest)

- No real device: LCP/INP, barcode camera, back button, TalkBack, keyboard overlap, WebView
  `_blank` links, fontScale rendering are code-inferred, UNVERIFIED on hardware.
- No live accounts / Supabase session: sync, merge, deletion traced through code + existing tests,
  not executed against production. Migration 2026121501 unapplied — pre-migration impact noted.
- No real AI providers: prompt/context/payload traced; model behaviour assumed worst-case where stated.
- Hindi quality not native-reviewed (parity counted: en 3,448 / hi 3,448 keys, 0 missing).
- Ratings are simulated persona judgement from traced journeys, not user research.

## Scoreboard

| # | Persona | Rating | Uninstall / Reject |
|---|---------|--------|--------------------|
| 1 | Rohan, 19, budget Redmi, Hindi/English, guest→signup | 4/5 | No |
| 2 | Priya, 27, vegetarian, Indian food + barcode | 3/5 | No, on probation |
| 3 | Arjun, 24, powerlifter, kg/lbs exactness | 4/5 | No |
| 4 | Meera, 35, privacy, consent/export/deletion | 4/5 | No |
| 5 | Imran, 52, low vision, large text/TalkBack path | 4/5 | No |
| 6 | Kabir, 16, minor safety | 4/5 | No |
| 7 | Neha, 30, offline two phones | 3/5 | No |
| 8 | Hacker | 3/5 | **Reject as-is** (H1) |
| 9 | Chaos tester | 3/5 | No |
| 10 | Play reviewer | 2/5 | **Reject** (P1) |

**Average 3.4/5 — below the 4.0 exit criterion.** Zero uninstalls; two rejects, both code-fixable.
The low average is driven by the two adversarial personas (Hacker 3, Play 2) and three 3s
(Priya, Neha, Chaos) whose complaints are specific, evidenced, and fixable — not by core-journey failure.
Every everyday persona (Rohan, Arjun, Meera, Imran, Kabir) rated 4.

**New findings: 6 HIGH, 18 MEDIUM, 19 LOW. No BLOCKER.**

---

## 1. Rohan, 19 — budget Redmi, Hindi/English, guest → signup — 4/5

Steps: cold start paints server-prerendered AppShell (brand+skeleton+tab bar) before hydration;
tabs/Onboarding/HistoryFork/MergeChoice code-split (`ClientApp.tsx:33-72`). Guest is first-class:
"Continue as Guest" + language picker on screen one (`WelcomeScreen.tsx:32-37,93-105`), staged atomic
commit (`Onboarding.tsx:225-237,725-760`). Guests never download sync stack — engine+supabase-js
dynamic-import only on session evidence (`useSupabaseSync.ts:4-15,64-95`), idle preload profile-gated
(`ClientApp.tsx:401-430`). Hindi dictionary lazy; shell held until ready, no English-then-flip
(`i18n/index.ts:48-65`). Dictionaries counted: en 3,448 / hi 3,448, 0 missing, 3,433 values Devanagari.
Signup with guest data + cloud data → non-dismissible Merge/Archive choice incl. OAuth/OTP
(`sync.ts:1023-1044,1183-1210`); fresh account merges silently; guest profile re-linked (`sync.ts:3494-3510`).

Bugs:
- **MEDIUM P3-R1** Hardcoded English on Hindi first-run surfaces despite perfect dictionary parity:
  Welcome restore banner (`WelcomeScreen.tsx:58-68`), first-Fuel prompt labels+errors
  (`FuelPrefsPrompt.tsx:27-32,70,74,128,150,163` — header admits known gap), AI-report buttons
  (`BarcodeScannerModal.tsx:912`, `ScanMealModal.tsx:1275`). English exactly at trust moments.
- **LOW P3-R2** AppShell English tab labels (`AppShell.tsx:62`) visible during Hindi cold-start hold, then flip.
- Known/deferred: PERF-14 en dictionary in initial chunk — Rohan pays first-parse tax; Lighthouse-gated.

Review: "Guest mode mein bina account ke shuru ho gaya, aur Hindi almost pura hai — ye do cheezein
sahi hain. Lekin pehli baar Fuel khola toh activity/weight wala card pura English mein tha, wahi pe
atka. Signup pe mera guest data merge ho gaya bina ghumaye, isliye app rakha hai."
Uninstall? No. Delight: language picker on first screen with "भाषा" beside it (`WelcomeScreen.tsx:35`).

## 2. Priya, 27 — vegetarian, Indian food, barcode — 3/5

Steps: meal builder defaults dal tadka to 1 katori, not 100g (`MealsPage.tsx:626-635`); 160-dish Indian
overlay with household units, recipe assumptions, ghee/oil tsp selector (`indian-foods.ts:40-69,262-327`);
~617 foods total. Unit change katori→g→piece preserves amount of food; scanned/custom never re-estimated
(`macros.ts:1236-1290`). Unknown units priced as pieces + flagged approximate; zero-data rows blocked at
save with named toast (`macros.ts:1017-1140`, `MealsPage.tsx:3378-3423`). Barcode: native detector →
ZXing fallback; not-found vs network-error distinguished (`openfoodfacts.ts:63-127`); serving-size default
(`barcode-scanner.ts:140-167`); zero-macro product needs explicit second tap naming it
(`BarcodeScannerModal.tsx:533-541`); unknown barcode remembered incl. UPC-A/EAN-13 variants.
Protein anchor after 14:00 from real DB values, diet-scoped, honest gap math (`nutrition-coach.ts:72-176`).

Bugs:
- **MEDIUM P3-P1** Diet never asked. Onboarding seeds `dietPreference:'non_vegetarian'`, defers to first
  Fuel visit (`Onboarding.tsx:175,563-565`), but `FuelPrefsPrompt.tsx` has no diet field; picker is a
  collapsed Fuel/Settings section (`MealsPage.tsx:2020-2046`). Until found, protein-anchor pool is
  eggs/chicken/fish (`nutrition-coach.ts:78-80`) — first protein suggestion to a vegetarian can be chicken.
- **MEDIUM P3-P2** AI coach diet-blind even after setting vegetarian: no diet field in
  `CoachChatUserData`/prompt (`coach-chat.ts:536-600,1070-1110`). Deterministic anchors are diet-scoped;
  the LLM path is the gap.
- **LOW P3-P3** Protein target diet-blind: 2.2g/kg lose_fat for vegetarians, no feasibility note
  (`macros.ts:1684-1755`).

Review: "Katori mein dal log karna, roti piece mein — ye kisi app mein nahi milta, aur ghee kitna
assumed hai woh bhi likha hai. Lekin app ne mujhse poochha hi nahi ki main vegetarian hoon, aur pehla
protein suggestion chicken ka aaya. Barcode scan sahi chala, serving size bhi sahi default hua."
Uninstall? No, on probation — one more chicken suggestion after setting vegetarian and she concludes
the app doesn't listen. Delight: sabudana khichdi own entry, honest low protein (`indian-foods.ts:99-101`).

## 3. Arjun, 24 — powerlifter, kg/lbs exactness — 4/5

Holds: single conversion source (`units.ts:21-34`, grep-clean elsewhere); sets carry own unit; voice
converts spoken→set unit (`voice-logger.ts:542-574`); PR minting one path for banner/finish/history-edit
replay (`pr-reevaluation.ts:85-193,567-639`), warmups excluded, unrounded e1RM gating; plate DP exact
change-making with honest remainder (`plate-calculator.ts:112-188`); rest timer `endsAt`-derived,
backgrounding-proof (`rest-timer.ts:47-93`).

Bugs:
- **MEDIUM P3-A1** lbs PRs gain weight: kg rounded to 0.1 then `weightLbs` derived from rounded kg
  (`pr-reevaluation.ts:128,177`); 225 lb → 102.1 kg → card reads **225.1 lbs** (`progress-analytics.ts:41`).
- **MEDIUM P3-A2** e1RM discontinuity: reps=1 → weight, reps=2 → ×1.0667 (`strength-standards.ts:18-25`);
  190×2 mints "All-Time 1RM PR" over tested 200×1; no tested-vs-estimated copy.
- **MEDIUM P3-A3** Adapt readiness caps RPE label ≤7.5, load untouched, primary never trimmed
  (`lifter-twin.ts:975-991`) — cosmetic autoregulation on the lift that matters.
- **LOW P3-A4** No 0.25kg/1.25lb micro-plates (`plate-calculator.ts:72-90`).
- **LOW P3-A5** Warmup ramp duplicates empty bar at light targets (`PlateCalculatorModal.tsx:54-68`).
- **LOW P3-A6** Voice: no plate slang, no "point five" decimals (`voice-logger.ts:195-260`).

Review: "Unit handling is the best I've seen in a free tracker — my lbs session didn't corrupt my kg
history, and editing a set actually fixed the PR instead of leaving a ghost. But it told me my 225
bench was 225.1 and crowned a double over my tested single, and a powerlifter notices both instantly.
Adapt on a tired day changed the label, not the bar weight, which is the opposite of autoregulation."
Uninstall? No. Delight: history-edit PR re-evaluation un-mints/re-mints correctly.

## 4. Meera, 35 — privacy, consent, export, deletion — 4/5

Holds: declining genuinely stops loads — GA/Sentry/Clarity/Vercel render only on `accepted`
(`TelemetryProvider.tsx:38-104`), banner X = decline, equal-weight buttons; per-event consent re-check
(`error-report.ts:89`); server Sentry only with diagnostics header (`api-client.ts:54-55`). AI disclosure
honest about free-tier retention (`en.ts:3503-3504`); report button on all 6 generative surfaces.
Deletion thorough: 14 tables + feedback-by-validated-email + auth purge + anonymized nonce
(`delete-account/route.ts:121-140,526-630`), local wipe collect-then-remove incl. `sb-*`
(`DeleteAccountView.tsx:76-132`), web flow enumeration-resistant. Export canonical builder, sensitive
keys stripped, plaintext warning (`storage.ts:244-362`).

Bugs:
- **MEDIUM P3-M1** Revoking consent doesn't stop already-loaded Sentry/GA until reload: toggle flips
  storage only (`SettingsView.tsx:1344-1352`, `telemetry.ts:95-108`); unmounting Script tags doesn't
  remove executed loaders. Toast/policy claim immediate disable.
- **MEDIUM P3-M2** Export omits coach-chat + form-coach local data (`storage.ts:244-311` vs
  `coach-chat-store.ts:118`) vs privacy §5 "export all of your local data" (`privacy/page.tsx:228`).
  Wiped on deletion, but not exported, not disclosed as excluded.
- **LOW P3-M3** "Wipes all device storage" overstates: theme/config keys survive by design
  (`storage.ts:32-39`, `privacy/page.tsx:179`).
- **LOW P3-M4** AI first-use notice only meal-scan/coach-chat (`ai-notices.ts:28`); voice + meal-text
  send to same chain without in-context banner. (Same root as Play P2.)

Review: "Declining actually means declining — nothing loads, and the AI banner told me free-tier
models may keep my meal photo before I scanned, which almost no app admits. But when I revoked
diagnostics in Settings it said 'disabled' while the already-loaded Sentry could keep reporting until
I restarted, and my export silently left out my coach-chat history. The deletion flow is the most
serious I've seen in a fitness app; the revocation path needs the same seriousness."
Uninstall? No. Delight: deletion nonce + partial-deletion recovery ledger.

## 5. Imran, 52 — low vision, large text, TalkBack path — 4/5

*No real TalkBack in this environment; path inferred from semantics, UNVERIFIED on device.*
Holds: system fontScale mirrored to WebView textZoom clamped [85,200] (`MainActivity.java:27-39`),
in-app scale multiplies, rem-based; contrast tokens ratio-documented (`globals.css:15,93`); single
`main`, labelled navs + `aria-current`, one h1/page, skip link; modal focus trap/Escape/restore/
`aria-labelledby`/back stack (`use-modal-a11y.ts:227-354`); rest-end announced once via polite live
region; scripted scan: zero unlabelled icon buttons.

Bugs:
- **MEDIUM P3-I1** Settings diagnostics toggle: no `role="switch"`/`aria-checked`, 44×24 target, no
  `.tap-44` (`SettingsView.tsx:1340-1362`) though proper `Switch` exists (`ui/Switch.tsx:37-38`).
  (Also Meera's revocation control.)
- **LOW P3-I2** Plate-modal small targets ~20px (`PlateCalculatorModal.tsx:356-395`).
- **LOW P3-I3** Modal background not `inert`; TalkBack swipe may escape in WebViews ignoring
  `aria-modal` (`use-modal-a11y.ts:343-353`). UNVERIFIED.
- **LOW P3-I4** 320px × 250% effective text: fixed `grid-cols-3` blocks, no collapse
  (`ActiveWorkoutScreen.tsx:3035,4254`). UNVERIFIED, device sweep owed.

Review: "My phone's largest font setting actually reached the app, which puts ASCEND ahead of most
WebView apps, and the muted text is genuinely readable in both themes. The rest timer announces
'ready' once instead of shouting every second — someone thought about this. But the diagnostics
switch doesn't tell my screen reader whether it's on, and a few small buttons in the plate calculator
are still fingertip-sized."
Uninstall? No. Delight: fontScale→textZoom mirroring respects the OS setting.

## 6. Kabir, 16 — minor safety — 4/5

Holds: 13+ gate on picker, submit, and edit-profile paths (`age.ts:62-81`,
`PersonalDetailsScreen.tsx:127-148`, `EditProfileModal.tsx:165-188`); lose_fat derivation clamps to
maintenance under 18 (`macros.ts:1736-1752`), plan offer shows clamped number; manual edit clamp is
single write path with toast (`store.ts:3282-3330`); fasting-day scaling clamped in display; coach
holds at maintenance (`coach-engine.ts:1645-1650`); AI payload sends only `minor:boolean`, never exact
age or name (`CoachChatSection.tsx:318-320`, `coach-chat.ts:865-866`); prompt rule 13 + executor/card
refuse deficit actions; creatine hidden under 18; 18th-birthday unlock re-evaluates in same write.
Pre-migration blank-DOB restore fails safe (unknown-age holds maintenance).

Bugs:
- **HIGH P3-K1** Maintenance clamp has a skip-stats bypass. `minorMaintenanceFor` returns null on
  placeholder stats (`minor-targets.ts:79-84`), `enforceMinorMacroGoals` then returns goals verbatim
  (`:146-147`). Skip weight/height at onboarding (explicitly offered) → Edit Targets → 1,500 kcal
  saves unclamped with success toast (`MealsPage.tsx:1159-1161`). Same hole via AI action: executor/card
  only block when maintenance != null (`coach-action-executor.ts:131`, `CoachActionCard.tsx:380-384`).
  Currently pinned as intended (`tests/phase3-minors.test.ts:213-220`). Fix without inventing numbers:
  block manual/coach calorie-target writes for minors/unknown-age until real stats exist (executor
  already has `needs-body-stats` state). HIGH not BLOCKER: needs deliberate entry or disobedient
  model + Apply tap; 1,500/1,200 floor still binds. But it defeats the headline minor guarantee via
  the exact skip path onboarding offers.

Review: "Fat loss select kiya toh app ne calories maintenance pe rok di aur bola growth pehle — thoda
annoying, but samajh aata hai. Coach ko cut ke liye bola toh usne bhi mana kar diya, protein aur sleep
pe ghuma diya. Workout plan sahi hai, isliye use kar raha hoon."
Uninstall? No — the bypass, if found, makes him more likely to stay, which is why it's a safety
finding, not a churn one. Delight: coach refuses cut by steering to protein/sleep, not a dead end.


## 7. Neha, 30 — offline two phones — 3/5

Holds: row-level offline sync is launch-grade — fail-closed pull (any of six reads failing throws
before merge/push/wipe, `sync.ts:3346-3360`), mid-sync edits survive via fresh-state recompute,
dirty-during-sync re-pushes instead of false "Synced", delete-vs-edit stamp-gated both directions,
tombstone convergence, honest backoff. Merge choice fail-closed on probe error, archive failure, and
reload-mid-choice; push refuses while choice pending. Backup round trip near-lossless: future-major
rejected, corrupt rows counted to user, archive-first, follower import takes over + rehydrates.

Bugs:
- **HIGH P3-N1** `user_state` whole-document last-write-wins for 18 slices (macroGoals, schedule,
  water/creatine/gym logs, xp, streak, check-ins, custom foods, coach…) decided by one stamp gate
  (`sync.ts:627-655,803-822`). Water on phone A + check-in/custom food on B, both offline: loser loses
  *all* of it, no per-slice merge, no conflict UI (conflict log rows-only, never read by UI). Stamp
  comparison is edit-time vs push-time (`sync.ts:5127` vs `:2416-2432`); offline cold-start edit may
  never be stamped → NaN branch → keep-local overwrites B. Streak date-rollover divergence can flip
  winner. Same flaw in coach_blocks. Pre-migration moot — *starts* hurting the day 2026121501 lands.
  Fix direction: per-slice stamps + merge (daily-log slices merge by date key), conflict surface.
- **HIGH P3-N2** Follower-tab takeover/auto-promotion never rehydrates: banner calls only `takeOver()`
  (`TabGuardBanner.tsx:53`), leader exit auto-promotes (`tab-leader.ts:296-330`); neither rehydrates
  from disk, unlike delete/import (`delete-persist-guard.ts:46-48`). Follower's stale in-memory state
  overwrites leader's newer blob on first edit and pushes it. Debounced-persist design assumes a
  rehydrate decision point (`debounced-persist.ts:30-38`) the banner never performs.
- **HIGH P3-N4** Cross-account archive failure ignored, then wipe: replace branch archives best-effort,
  boolean result unchecked (`sync.ts:3533-3538`); `appendArchive` returns false on quota
  (`history-fork.ts:182-197`), archive embeds photo data URLs ×2 generations so quota failure is
  realistic on a shared phone. Previous account's unsynced edits/photos destroyed silently — the exact
  failure merge-choice was built to prevent, unhandled here.
- **MEDIUM P3-N3** Cross-account switch filters new account's rows through previous account's
  tombstones (`sync.ts:3724-3735`, `reconcile.ts:197`); deterministic template ids (`plan_push_day`)
  mean account 1 deleting Push Day makes account 2's Push Day vanish until a later sync trigger
  (none scheduled). Conditional body-metric tombstone carry-over (`sync.ts:3574-3578`).
- **LOW P3-N5** Merge choice only inside 1h sign-in intent window; restored session/slow OAuth →
  silent merge (`sync.ts:1199-1203`).
- **LOW P3-N6** Backup restore merges check-ins/muscles/uiPrefs instead of replacing
  (`store.ts:5495-5525`) vs confirm copy "replacing history".
- Pre-migration (known): template-plan quarantine for later accounts, user_state/DOB/extras not
  syncing, macro clamp on fresh phone; FUNC-83 full-pull cost per sync.

Review: "My workouts and meals sync beautifully offline — I tried to break that and couldn't. But my
water, check-ins and streak live in one all-or-nothing blob, and one phone's day silently ate the
other's. And the second tab I left open on my laptop overwrote newer data when I clicked 'use this tab'."
Uninstall? No — row data safe, losses recoverable; stops trusting daily logs until N1 fixed.
Delight: merge-choice flow fails closed on probe/archive/reload. Rare and correct.

## 8. Hacker — 3/5, reject as-is

Holds: API floor real (unknown 404, 300/min/IP ceiling, CORS exact two origins, no credentials,
`middleware.ts:41-54,137-160`); AI identity unforgeable (`ai-quota.ts:154-189`); prompt delimiters on
every user-text slot; generic error codes; push host-allowlist + delete-token proof; deletion-mailer
origin allowlist; share links capped/clamped/confirm-gated; RLS own-row everywhere; no bundle secrets.

Bugs:
- **HIGH P3-H1** Login CSRF / session fixation + custom-scheme token interception. No `flowType` set
  (`client.ts:27-31`) → supabase-js defaults to **implicit**; native OAuth returns access+refresh tokens
  over hijackable custom scheme `com.ascend.training://auth-callback` (not autoVerify), handler blindly
  `setSession`s whatever arrives (`native-auth.ts:54-58,159-164`). (a) Malicious app registering same
  scheme intercepts victim tokens → account takeover. (b) Anyone fires callback with *attacker* tokens
  (or web link `ascendtonext.vercel.app/#access_token=…`, `detectSessionInUrl:true`) → victim silently
  signed into attacker's account; health data syncs there. Nothing binds callback to user-initiated
  flow; absent intent means "proceed" (`sync.ts:2717,1200`). Fix: `flowType:'pkce'`, delete tokens
  branch, require fresh sign-in intent for any callback.
- **MEDIUM P3-H2** No DB payload/row caps: bare JSONB/TEXT columns (`2026101802:65-145`,
  `2026102701:34-47`, `2026121501:140-145`), no size CHECKs, no row-count trigger. One free account
  fills Supabase DB via PostgREST; fail-closed limiter then takes AI/feedback/deletion down fleet-wide.
  Fix: size CHECKs + row caps migration (write SQL+rollback, owner applies).
- **MEDIUM P3-H3** Global AI cap counts per model attempt (`ai-provider.ts:507-834`); chains 7 text /
  5 vision attempts. Failure-engineered requests (garbage image, non-JSON-forcing prompt) burn 5–7
  global slots per actor slot: ~2 free accounts / ~8 guest IPs kill AI fleet-wide 24h, not documented
  ~10/~50. Fix: count global once per request; stop chain on client-error-class failures.
- **LOW P3-H4** Scan-meal accepts 10MB/16MB bodies vs ~150KB legit; quota claimed after buffering
  (`scan-meal/route.ts:30-31,175,227`). Cap ~2MB, claim quota pre-read, magic-byte check.
- **LOW P3-H5** Barcode route uncached uncapped-daily OFF proxy, 60/min/IP, 2 upstream fetches/miss
  (`barcode/route.ts:408-413,459,576`).
- **LOW P3-H6** GA4 `page_location` may carry auth/deletion URL tokens; telemetry mounts on
  `/delete-account`, token scrub races script load (`TelemetryProvider.tsx:64-68`, `layout.tsx:143`).
  Consent-gated + racy; one-line fix.

Cheapest attacks: 2 free accounts → AI dead 24h daily (H3); 1 account → DB-fill DoS (H2); 1 link →
victim health data in attacker account (H1). Owner spend small; cost is availability + trust.
Review: "API layer is annoyingly well-built — quotas, delimiters, generic errors, no SSRF, no secrets
in the bundle; I bounced off most of it. Then I noticed auth still runs implicit flow over a hijackable
custom scheme, and your global AI cap counts model attempts, so two throwaway accounts silence the
coach for everyone. Your database also trusts me to store as many megabytes as I feel like. Fix those
three and I'll have to actually work."
Reject as-is: H1 account-takeover/data-exfil class in auth path. Delight: deletion flow.

## 9. Chaos tester — 3/5

Holds: corrupt blob quarantined verbatim, boot from defaults, hydration always resolves
(`persist-sanitize.ts:640-700`); wrong-shape slice-sanitized; future version preserved byte-identical,
writes refused; double-tap id-idempotent saves + synchronous ref guards; back chain
handlers→modal→tab→home→double-back shared popstate/hardware; streak freeze farming blocked,
future activity ignored, local-day strings; leader-loss flush keeps pending value, snapshot must
prove leadership.

Bugs:
- **MEDIUM P3-C1** Future-version write-block + corrupt quarantine are silent: health flag stays false
  (`persist-sanitize.ts:798-805`), zero `isWriteBlocked` consumers in UI; downgrade user edits all
  session, success toasts, loses everything on restart, never told. Quarantine console.warn only;
  disaster recovery restores snapshot subset (no water/XP/streak/schedule/check-ins/draft) unannounced.
- **MEDIUM P3-C2** Create-boundary caps missing: `addWorkout` no weight/reps caps
  (`store.ts:2595-2625`) vs update/persist caps; Log Past 99,999kg×99,999 reps saves, syncs, poisons
  analytics both phones, silently becomes 500×100 on reload. Meal absurd-guard caps kcal/grams/pieces
  not protein/carbs/fat (`macros.ts:1563-1575`); `addMeal` validates nothing; food numerics unclamped
  in persist-sanitize — crafted backup 1e9-kcal meal survives import+rehydrate.
- **MEDIUM P3-C3** Wrong device clock poisons LWW: row/tombstone stamps device-clock ISO, no skew
  clamp (`reconcile.ts` winner rules, `sync.ts:859-890`); clock +1yr edit/delete beats legitimate
  edits for a year; conflict log invisible in UI. Draft path clamps future stamps
  (`persist-sanitize.ts:545-575`) — pattern known, not applied.
- **MEDIUM P3-C4** Quota-full surfaced only in DataVault/draft bar (`store.ts:1701-1705`,
  `DataVaultModal.tsx:404`); meal/workout saves show success toast with full storage; restart may eat
  session before user ever opens Data Vault.
- **LOW P3-C5** Back storm double-closes top modal (stack entry removed only in effect cleanup,
  `use-modal-a11y.ts:196-201,294-310`), history re-push drift; `WorkoutDetailsView.tsx:104` overlay
  with no modal/back registration.
- **LOW P3-C6** Frequent-meal one-tap no double-tap guard, fresh id per tap (`MealsPage.tsx:926-950`).

Review: "I could not crash it — corrupt blobs, future versions, quota, back storms all degrade instead
of dying, which is more than most apps manage. But it fails silently: downgrade edits vanish without a
word, a wrong clock wins conflicts for a year, and 99,999 kg gets 'fixed' to 500 kg behind my back on
reload. Graceful, but it doesn't tell me what it did."
Uninstall? No. Delight: corrupt-blob quarantine never sacrifices the only copy to recovery.

## 10. Play reviewer — 2/5 as submission today, reject

Holds: target/compile SDK 36, min 24; exact alarms stripped, no Health Connect, `allowBackup=false`,
cleartext off, WebView debugging off; permission set minimal + feature-matched, camera/mic
`required=false`; deletion in-app (typed DELETE) + web portal genuinely Play-complete; privacy policy
names operator + support email, AI chain + free-tier retention honest, report button all 6 surfaces,
minor clamp/creatine/13+ real code.

Bugs:
- **HIGH P3-G1** "On-device voice recognition" false on Android. Privacy/compliance/README claim audio
  "does not leave your device" (`privacy/page.tsx:118`, `PLAY_STORE_COMPLIANCE.md:106`); plugin uses
  `SpeechRecognizer.createSpeechRecognizer` — not `createOnDeviceSpeechRecognizer` (API 31+), never
  sets `EXTRA_PREFER_OFFLINE` (plugin `SpeechRecognition.java:51,191`; app passes only
  language/maxResults/partialResults/popup, `voice-logger.ts:782-785`). Default recognizer (Google's)
  processes audio on Google servers unless offline pack installed. Voice audio *is* collected/shared;
  Data Safety "Voice recordings: No" wrong. Textbook misleading-privacy/Data Safety rejection.
  Fix either way: force on-device (plugin fork / `EXTRA_PREFER_OFFLINE` + availability check) **or**
  correct all copy + declare Audio collected/shared (optional, app functionality).
- **MEDIUM P3-G2** AI disclosure banner missing on 3 of 5 content-sending features: meal text parsing,
  voice transcript parsing, post-workout take (`ai-notices.ts:28` only meal-scan/coach-chat) while
  `ai-notices.ts:10-11` claims coverage. Play GenAI expects in-app disclosure at feature. (Root = P3-M4.)
- **MEDIUM P3-G3** AI reports can silently vanish: fire-and-forget, response unchecked, unconditional
  success toast (`ReportAIModal.tsx:86-120`); shared feedback 200/day cap (`feedback/route.ts:177-186`)
  trivially exhausted by spam → reports dropped, user told "received". Fix: check response, surface
  failure+retry, separate AI-report cap/queue.
- **LOW P3-G4** Copy/declaration mismatches: native CSP blocks declared Vercel Analytics
  (`native-csp.ts:55-66`) — over-declaration; privacy feedback name/email sentence wrong direction
  (`feedback-sanitize.ts:98-180`); Settings legal links `target="_blank"` relative hrefs unverified in
  WebView (`SettingsView.tsx:1260-1318`) — if dead, required in-app privacy link broken. Device owed.
- **LOW P3-G5** IARC "Everyone/PEGI 3" guidance optimistic vs 13+ audience, AI chat unscripted text,
  friend-challenge names, share links. Answer honestly, accept Teen if it comes out.

Review: "Most of this file is unusually clean — SDK 36, no exact alarms, no Health Connect, real
deletion, honest AI-retention disclosure. Then the voice feature: you declare audio never leaves the
device, but your speech plugin uses the standard recognizer that ships audio to Google's servers.
That's a Data Safety misdeclaration, and it's an instant rejection until the copy or the code changes.
Fix that, disclose AI on the other three surfaces, and make report submission honest, and this sails through."
Reject: G1 alone. Delight: deletion portal + policy enumerating exact 18 synced slices.

---

## Combined ranked issue list (deduped)

### HIGH (6) — all code-fixable, none needs redesign
1. **P3-H1** Implicit-flow auth tokens over hijackable custom scheme; login CSRF/session fixation.
   PKCE + delete token branch + require sign-in intent. (Hacker)
2. **P3-G1** Voice "on-device" claim false; Data Safety voice row wrong. Force on-device or tell truth
   everywhere + declare Audio. (Play)
3. **P3-K1** Minor maintenance clamp bypass via skip-stats (manual + AI action). Block calorie-target
   writes until real stats. (Kabir)
4. **P3-N1** user_state 18-slice whole-doc LWW silent cross-device loss. Per-slice stamps/merge +
   conflict surface. Starts hurting when migration lands — fix before/with migration rollout. (Neha)
5. **P3-N2** Follower-tab takeover without rehydrate overwrites leader state. Rehydrate on takeover/
   auto-promotion. (Neha)
6. **P3-N4** Cross-account archive failure ignored then wipe. Fail closed like merge-choice. (Neha)

### MEDIUM (18)
P3-P1 diet never asked → chicken suggestion · P3-P2 AI coach diet-blind · P3-R1 Hindi English leaks ·
P3-A1 lbs PR 225→225.1 · P3-A2 e1RM discontinuity/label · P3-A3 Adapt label-not-load ·
P3-M1 consent revoke lag · P3-M2 export omits chat/form data · P3-I1 diagnostics toggle a11y ·
P3-N3 cross-account tombstone filter · P3-C1 silent write-block/quarantine · P3-C2 create-boundary
caps · P3-C3 clock-skew LWW poison · P3-C4 quota-full silent at save · P3-H2 DB payload/row caps ·
P3-H3 AI cap per-attempt burn · P3-G2 AI disclosure 3 surfaces (=P3-M4 root) · P3-G3 AI reports vanish.

### LOW (19)
P3-R2 shell label flash · P3-P3 protein target diet-blind · P3-A4 micro-plates · P3-A5 warmup ramp
dup bar · P3-A6 voice slang/decimals · P3-M3 wipe copy overstate · P3-I2 plate targets ·
P3-I3 modal inert · P3-I4 320px×250% grids · P3-N5 merge-gate 1h window · P3-N6 restore merge-vs-
replace · P3-C5 back-storm double-close · P3-C6 frequent-meal double-log · P3-H4 scan-meal body cap ·
P3-H5 barcode proxy caps/cache · P3-H6 GA token in page_location · P3-G4 declaration mismatches ·
P3-G5 IARC guidance. (P3-M4 folded into P3-G2.)

## Exit-criteria assessment

- **Persona average ≥4.0: NOT MET (3.4).** Everyday personas all 4; drag is Hacker 3 / Play 2 /
  Priya-Neha-Chaos 3. Every cause is a named, evidenced, code-fixable finding — no persona rejected
  the core product. Fixing the 6 HIGHs + diet/disclosure MEDIUMs plausibly lifts Play 2→4, Hacker 3→4,
  Neha/Priya/Chaos 3→4, average ≈4.0. That is a projection, not a measurement; re-simulate after fix loop.
- **Code-fixable uninstalls: 0.** Two rejects (Hacker, Play), both code-fixable (H1, G1 + G2/G3).
- **Zero open BLOCKER/HIGH: NOT MET** — 6 new HIGHs. Phase 4 loop required (within ≤4-loop budget;
  this is loop 2 of fixes after Phase 2 batch 13/14).
- Pattern across personas: core journeys trustworthy; failures are honesty-of-surface (claims stronger
  than code: voice on-device, revoke-immediate, export-all, Adapt, 225.1) and silent data loss on
  realistic paths (user_state LWW, follower takeover, archive-then-wipe, skip-stats minor bypass).
