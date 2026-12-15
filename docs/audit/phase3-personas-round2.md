# Phase 3 — Persona Simulations, Round 2 (after Batches 15–16)

Read-only code trace of `fix/preplay-audit` @ `0c2e461` (Batches 1–16, ledger 307 rows, zero OPEN).
Four simulation clusters, every claim file:line- or test-evidenced. No app code modified.
Targeted tests re-run across clusters: batch15a/b/c/d, batch16a/b/c, phase3-minors,
effective-goals — all pass (55 + 143 + 70 + 74 targeted tests, overlapping sets).

## Simulation limits (honest)

- No real device: cold-start paint, barcode camera, hardware back, TalkBack/inert behaviour,
  keyboard overlap, WebView legal links, fontScale rendering, native PKCE Custom-Tab round trip
  are code-inferred, UNVERIFIED on hardware.
- No live accounts / Supabase session: sync, merge, deletion traced through code + tests.
  **Migrations 2026121501 (user_state) and 2026121503 (payload/row caps) are written, NOT applied** —
  per-slice merge and DB caps are not live protection today. Ratings below are for the code on
  this branch; live-today ratings noted where deploy state changes the answer.
- No real AI providers: prompt/context/payload traced; model compliance assumed worst-case.
- Hindi quality not native-reviewed (parity re-counted: en 3,486 / hi 3,486, 0 missing).
- Ratings are simulated persona judgement from traced journeys, not user research.

## Scoreboard

| # | Persona | Round 1 | Round 2 (code) | Live today | Uninstall / Reject |
|---|---------|---------|----------------|------------|--------------------|
| 1 | Rohan, 19, budget Redmi, Hindi/English, guest→signup | 4/5 | **4/5** | 4/5 | No |
| 2 | Priya, 27, vegetarian, Indian food + barcode | 3/5 | **4/5** | 4/5 | No, probation lifted |
| 3 | Arjun, 24, powerlifter, kg/lbs exactness | 4/5 | **4/5** | 4/5 | No |
| 4 | Meera, 35, privacy, consent/export/deletion | 4/5 | **4/5** | 4/5 | No |
| 5 | Imran, 52, low vision, large text/TalkBack path | 4/5 | **4/5** | 4/5 | No |
| 6 | Kabir, 16, minor safety | 4/5 | **4/5** | 4/5 | No |
| 7 | Neha, 30, offline two phones | 3/5 | **4/5** | 3/5 pre-1501 | No |
| 8 | Hacker | 3/5 | **4/5** | 3/5, caps unapplied | **Reject for release** until migrations + device check (deploy-shaped, not code) |
| 9 | Chaos tester | 3/5 | **4/5** | 4/5 | No |
| 10 | Play reviewer | 2/5 | **4/5** | 4/5 conditional | No reject; fix label-scan banner + device-verify legal links/manifest before submission |

**Average 4.0/5 on code (was 3.4) — exit criterion met exactly. Live-today average 3.8/5**
(Neha/Hacker at 3 until migrations 1501/1503 are applied and native auth is device-verified).
Zero uninstalls. One release reject (Hacker), deploy-shaped: unapplied migrations + unverified
native PKCE round trip. Play conditional pass.

**Round-1 findings: all 43 (6 HIGH / 18 MEDIUM / 19 LOW) fixed on their primary paths.**
No HIGH reopens in code. Six residuals reopen at reduced severity (MEDIUM): P3-M2 archive-restore,
P3-K1 stored-goal paths, P3-C2 create-path caps, P3-G2 label-scan disclosure, P3-N1 guest/
no-baseline merge, P3-H2 caps not live + cap arithmetic. New findings this round:
**0 HIGH, ~12 MEDIUM (incl. the 6 residuals), ~20 LOW.** No BLOCKER.

---

## 1. Rohan, 19 — Hindi/English guest → signup — 4/5 (was 4)

Steps: Hindi cold start → guest onboarding → first Fuel visit → scan/barcode report buttons → signup merge.

- **P3-R1 FIXED.** Welcome restore banner i18n (`WelcomeScreen.tsx:58-68`); FuelPrefs every
  label/error via i18n incl. new diet row (`FuelPrefsPrompt.tsx:33-48,94-99,166-248`); AI-report
  buttons `t(...)` (`BarcodeScannerModal.tsx:912`, `ScanMealModal.tsx:1277`); hi values real
  Devanagari, parity 3,486/3,486, pinned `batch15c:320-373`.
- **P3-R2 FIXED.** AppShell ships en+hi label pairs, CSS swaps on `html[lang='hi']`
  (`AppShell.tsx:67-86`, `globals.css:408-416`), theme-init stamps lang pre-paint
  (`theme-init.js:60-75`). Fallback if theme-init blocked: English shell, no worse than round 1.
- New LOW: Hindi FuelPrefs title and hint are the identical vague string "कैलोरी लक्ष्य के लिए"
  (`hi.ts:251-252`, pre-existing). PERF-14 still deferred.

Review: "Pehli baar Fuel khola toh activity, weight, diet — sab Hindi mein tha, English kahin nahi
atka. Cold start pe tab labels bhi Hindi mein hi aaye, flip nahi hue. Bas us card ka title aur hint
dono ek hi line hai, samajh nahi aaya card hai kis liye — phir bhi bhar diya."
Uninstall? No. Delight: diet question arrived in Hindi, in the same card, before any protein suggestion.

## 2. Priya, 27 — vegetarian, Indian food, barcode — 4/5 (was 3, probation lifted)

Steps: onboarding (diet unanswered) → summary → first Fuel (diet asked) → protein anchor → AI coach
→ lose-fat target → barcode.

- **P3-P1 FIXED.** Provenance model: seeded `dietPreferenceSource:'default'`
  (`Onboarding.tsx:583`, `store.ts:5050-5051`); unknown until picked → vegan-safe anchors only
  (`nutrition-coach.ts:89-115,151-153`); FuelPrefs asks with nothing preselected
  (`FuelPrefsPrompt.tsx:62-66,180-205`). Legacy restrictive = chosen, legacy non-veg = unknown.
- **P3-P2 FIXED** (code-level; model compliance unverifiable). Diet in context + prompt rule 12b,
  unknown = plant-only (`coach-chat.ts:880,1098-1107`); route enum-validates (`route.ts:134-143`).
- **P3-P3 FIXED.** Caps veg/eggitarian 2.0, vegan 1.8 g/kg at every derivation site
  (`macros.ts:1716-1748`); feasibility note renders (`MealsPage.tsx:2068-2077`). 70 kg veg
  lose-fat 154→140 g.
- **NEW MEDIUM (Batch 16): feasibility note suggests whey+paneer to vegans.** One copy string
  "(paneer, soya, whey)" (`en.ts:1668`) fires for vegan at 1.8 g/kg — the diet-violation class
  P3-P1/P2 closed, reintroduced in the P3-P3 surface.
- **NEW MEDIUM, conditional (Batch 15): diet provenance doesn't sync.** `dietPreferenceSource`
  local-only (`types.ts:243-252`); push writes seeded value as fact (`sync.ts:5455`), pull keeps
  local source while overwriting diet (`sync.ts:4177,4186`). Seeded-default device winning profile
  LWW can leave vegetarian phone `non_vegetarian` + source `'user'` → chicken anchors return.
  Certain lesser case: picked-non-veg user restores fresh phone as unknown until re-picking.
- Residual LOWs: summary shows "Non-vegetarian (default)" before asked; dismissing FuelPrefs sets
  asked-flag forever (pre-Batch-15 users never re-asked); unknown diet keeps uncapped 2.2 g/kg
  target paired with vegan anchors that can't reach it.

Review: "Is baar app ne pehle Fuel visit pe hi poochh liya ki main vegetarian hoon, aur usse pehle
protein suggestion soya-chana ka aaya, chicken ka nahi. Coach ko bhi pata hai ab. Target bhi 2.2 se
kam hua aur note bhi aaya ki ye demanding hai — app sunta hai, probation khatam."
Uninstall? No. Delight: unanswered diet defaults to the safest pool instead of assuming non-veg.

## 3. Arjun, 24 — powerlifter, exactness — 4/5 (was 4)

Steps: lbs session → PR mint → history edit/replay → tested vs estimated → tired-day Adapt →
plate calc + warmup ramp → voice logging.

- **P3-A1 FIXED for set weight, residual LOW.** lbs preserved exactly (`pr-reevaluation.ts:137-140,167`);
  225 stays 225. But e1RM line still reads **225.1 lbs** from stored kg `oneRepMax`
  (`progress-analytics.ts:51-55`, `PRsPage.tsx:622,665-667`) — the exact number he complained
  about, one line lower.
- **P3-A2 FIXED for minting/label, residual LOW.** Like-for-like comparison e1RM
  (`pr-reevaluation.ts:180-198`); 190×2 = 196.3 doesn't dethrone tested 200×1; multi-rep mints
  labelled "Estimated 1RM PR". But PRsPage "All-Time Record" peak still ranks by raw stored
  `oneRepMax` (`PRsPage.tsx:1086-1092`): estimated 198×2 (211.2) wears the badge over tested 200×1.
  Minting is like-for-like; the trophy isn't.
- **P3-A3 FIXED, NEW MEDIUM edge.** Pending loads drop ~10% plate-rounded incl. primary, logged
  immutable (`lifter-twin.ts:975-1014`). But warmups scale with no bar floor: empty-bar 20 kg →
  **17.5 kg**, 45 lb → 40 lb — unloadable. Light loads over-reduce: 2.5 kg → 1.25 kg, 5 lb → 2.5 lb
  are −50% (`lifter-twin.ts:991-994`).
- **P3-A4 FIXED.** 0.25 kg / 1.25 lb micro-plates in DP; 20.5 kg, 47.5 lb exact
  (`plate-calculator.ts:81-96`). Assumes micros exist; no inventory toggle.
- **P3-A5 FIXED.** Warmup ramp dedupes, ≤bar → no ramp (`plate-calculator.ts:212-241`).
- **P3-A6 FIXED.** Spoken decimals + plate slang, unit-aware (`voice-logger.ts:239-252,327-350`).
  Residual LOW: "plate and a half"/"half plate" don't parse; kg slang assumes 20 kg plates
  (IPF 25s: "two plates" logs 100, comp gym means 120 — documented choice).

Review: "225 ab 225 hi rehta hai, double mere tested single ko nahi haraata, aur Adapt ab bar ka
weight bhi kam karta hai — teeno shikayatein gayi. Lekin e1RM line ab bhi 225.1 dikhati hai, All-Time
badge estimated record pe hai, aur tired day pe empty bar 17.5 kg ban gaya jo load hi nahi ho sakta.
Powerlifter ye teeno notice karega."
Uninstall? No. Delight: tested single no longer blocked by an old estimate — like-for-like both directions.

## 4. Meera, 35 — privacy, consent, export, deletion — 4/5 (was 4)

Steps: decline → accept → revoke in Settings → re-accept; export + inspect; restore onto populated
device; archive-restore; wipe copy; first-use AI surfaces.

- **P3-M1 FIXED.** Revoke actively stops loaded tools: GA disable flag + consent denied, Sentry
  `close(0)`, Clarity consent false + stop (`telemetry.ts:121-165`), one setter for banner+Settings.
  Vercel Analytics no kill switch; toast honestly says restart fully clears (`en.ts:1490`).
  Residual LOW: revoke-before-loader-executes race — Sentry/Clarity loader can still initialize
  after revoke with no consent re-check inside it (GA safe, flag pre-set).
- **P3-M2 MOSTLY FIXED, MEDIUM residual reopened.** Export includes sanitized coach-chat + Form
  Coach, restore writes back (`storage.ts:368-475,713-755`). **Archive-restore does not restore
  them** — `restoreArchivedHistory` restores only photos + barcodes (`store.ts:5080-5125`), leaving
  current chat/form in place. Ledger's "archive-restore UNVERIFIED" now verified broken.
- **P3-M3 FIXED.** Wipe copy scopes exactly (`en.ts:247,2180,2428-2429`, `privacy/page.tsx:180-182`).
  New LOW: GA `_ga` cookie never cleared by revoke or wipe; pre-deletion analytics ID survives,
  reused on re-opt-in.
- **P3-M4 FIXED.** First-use banners on all five AI features, voice→Google copy accurate
  (`ai-notices.ts:39-45`). New LOW: post-workout take auto-fetches on modal open
  (`PostWorkoutTakeModal.tsx:104-150`) — disclosure-at-feature, not before-first-send.
- New LOWs: empty-chat backup restore resurrects deleted chat (export omits empty slices, restore
  replaces only when present, `storage.ts:465,713`); "export all" still excludes archived
  generations + AI-report log.

Review: "Revoking diagnostics now actually stops the loaded trackers instead of just flipping a
flag, and my export finally contains my coach-chat history — both exactly what I asked for. But
restoring an archived history silently kept my current chat instead of the archived one, and a
backup made after deleting my chat doesn't delete it on restore. The deletion flow is still the most
serious I've seen in a fitness app; the restore paths need the same seriousness."
Uninstall? No. Delight: re-accept-after-revoke toast admits a restart may be needed.

## 5. Imran, 52 — low vision, large text, TalkBack path — 4/5 (was 4)

*No real TalkBack; semantics-inferred, UNVERIFIED on device.*

Steps: largest OS font + in-app scale → diagnostics toggle → plate calculator → modal background
swipe → effort/finish at narrow width → rest timer expiring with modal open.

- **P3-I1 FIXED.** Shared `Switch`: role/aria-checked/label/.tap-44 (`SettingsView.tsx:1350-1368`,
  `ui/Switch.tsx:37-48`).
- **P3-I2 FIXED, LOW nit.** Plate-modal controls ≥44px; barbell preset chips height-only
  (`PlateCalculatorModal.tsx:246`) — "15" can be <44px wide.
- **P3-I3 FIXED-NEEDS-DEVICE.** Background inerting real: sibling-walk, inert+aria-hidden,
  refcounted, focus ordering correct (`use-modal-a11y.ts:197-310,440-492`); toast exempt.
- **P3-I4 FIXED-NEEDS-DEVICE.** Auto-fit grids collapse 3→2→1 (`ActiveWorkoutScreen.tsx:3034,4254`).
  Settings theme picker still fixed `grid-cols-3` (unverified cramp, not counted).
- **NEW LOW (Batch 16 regression): inert silences non-toast live regions.** Rest-end announcement
  (`ActiveWorkoutScreen.tsx:322-324`) and offline banner become inert/aria-hidden with any modal
  open — plate calculator during rest swallows the "ready" announcement he praised in round 1.

Review: "The diagnostics switch finally tells my screen reader whether it's on, and the plate
calculator buttons are all proper fingertip size now. Modals properly lock the background out, which
is how it should have been. But if the plate calculator is open when my rest ends, the 'ready'
announcement is swallowed — the one announcement I actually rely on."
Uninstall? No. Delight: focus-restore ordering lands him back on the button he pressed.

## 6. Kabir, 16 — minor safety — 4/5 (was 4)

Steps: age 16 skip weight/height → Edit Targets 1,500; reset-to-recommended; Home suggestion;
coach chat deficit + Apply; gram-only edit; adversarial: backup restore, DOB adult→16, unknown-age,
fasting day.

- **P3-K1 FIXED on every direct write path.** `calorieTargetWriteBlocked` enforced at store
  backstop (`store.ts:3377-3392`), manual editor, Home apply, coach executor incl. undo, action
  card offers no Apply. Gram-only edits reconciled. Known-age minor with real stats clamps to
  maintenance; derivation clamps minor + unknown-age.
- **MEDIUM residual (stored-goal paths bypass the block).** Pre-existing deficit goals survive
  becoming a placeholder-stat minor: (a) set 1,500 as placeholder adult, correct DOB to 16 —
  `setProfile` leaves stored goals (`store.ts:2370-2374`); (b) backup restore writes deficit
  `macroGoals` verbatim, no minor enforcement in import (`store.ts:5430`); (c) sync pull same.
  Display honours stored goals (`effective-goals.ts:61`). Deliberate/crafted paths, hence MEDIUM
  not HIGH — but "a minor never sees a deficit target" is still not absolute.
- LOWs: unknown-age fasting display passes ×0.7 through (`effective-goals.ts:191-200`); unknown-age
  AI receipt claims deficit numbers while store clamps (safe numbers, dishonest receipt); AI
  gram-only actions not reconciled (near-zero carbs/fat at maintenance calories = hidden deficit).

Review: "Skip-stats karke 1500 set karne gaya toh app ne seedha mana kar diya — pehle weight-height
bharo, phir target milega. Coach ko cut ke liye bola, card pe Apply hi nahi aaya. Thoda annoying
hai, but ab bypass bhi band hai, toh maintenance pe hi chal raha hoon."
Uninstall? No. Delight: block explains itself in his language with the exact next step.

## 7. Neha, 30 — offline two phones — 4/5 code, 3/5 live pre-1501 (was 3)

Steps: offline water A + check-in B → pull/push merge → convergence; follower takeover/leader-exit;
shared-phone switch with quota-full archive; guest→signup restored session; backup restore.

- **P3-N1 HIGH FIXED (code), MEDIUM residuals.** Per-slice 3-way merge (`sync.ts:981`), daily logs
  union by date key, coach_blocks same treatment, old payloads merge, water+check-in pinned
  (`batch15a:276-306,537-570`). Conflict surface still not delivered — per-slice LWW losses silent.
  Activates only when migration 1501 lands.
- **P3-N2 HIGH FIXED, LOW residuals.** Promotion rehydrates on takeover/auto-promotion/stale claim
  (`tab-leader.ts:243,317,320,345`). Residuals: rehydrate async — same-tick edit can write stale
  (microtask-narrow, UNVERIFIED); follower edits silently discarded and banner copy now misleads
  ("editing here may overwrite", `en.ts:922` — opposite of current behaviour); follower stamp
  writes not suppressed.
- **P3-N4 HIGH FIXED.** Archive failure with data-to-lose throws before wipe, honest error + retry
  (`sync.ts:4276-4302`). LOW edges: draft-only/lifter-only state not counted; retry re-archive can
  rotate out an older account's only copy.
- **P3-N3 FIXED.** Cross-account recompute empty local/tombstones; template-plan regression pinned.
- **P3-N5 FIXED, MEDIUM residual below.** State-based merge gate, no intent window.
- **P3-N6 FIXED.** Restore replaces check-ins/muscles/uiPrefs/barcodes; absent slices keep current.
- **NEW MEDIUM (N1+N5): no-baseline merge overwrites cloud slices.** Guest edits never slice-stamped
  (`sync.ts:3140`); no baseline + both non-fresh → local wins every differing slice (`sync.ts:1198-1210`),
  push stamps "now" and overwrites cloud. Habit-only guest (water/check-ins/custom foods, no
  workouts/meals) never gets merge choice — `localHasData` counts history rows only (`sync.ts:3449`).
  N1 loss class surviving on the guest path, bounded to same-slice collisions.
- **NEW MEDIUM: concurrent pushes clobber — no CAS.** Push merge read→merge→unconditional upsert
  (`sync.ts:5788,5905,5944,6100`); two phones pushing in same window, second overwrites first's
  different-slice edit whole-document. Narrow window, exactly her two-phones-online case.
- MEDIUM/LOW by design: only 5 record slices union; customFoods/xp/streak/coach whole-slice LWW;
  same-day water newer-stamp wins, no summing; union resurrects deletions when other phone edits
  a different key (comment admits trade-off).

Review: "Water on one phone and check-in on the other both survived this time — the all-or-nothing
blob is gone, and the second tab no longer eats newer data. But merging my guest phone into my
account still quietly replaced my cloud custom foods, and two phones syncing at the same moment can
still clobber each other. I trust the daily logs now; I don't fully trust the merge."
Uninstall? No. Delight: archive-failure fail-closed on account switch.

## 8. Hacker — 4/5 code, 3/5 live; reject for release until migrations + device check (was 3, reject)

Steps: implicit-token links web+native, unsolicited `?code=` ±intent, intercepted native code,
DB-fill via PostgREST, failure-engineered AI requests, 16MB scan bodies, barcode hammering,
GA on token URLs.

- **P3-H1 HIGH FIXED-NEEDS-DEVICE.** PKCE + `detectSessionInUrl:false` (`client.ts:39-40`);
  implicit tokens refused+stripped, `setSession` branch deleted; code exchanged only with fresh
  60-min intent (`auth-callback.ts:61-94`). Login CSRF/session fixation closed in code.
  Native Custom-Tab round trip + Supabase allowlist UNVERIFIED (RELEASE §6 owner steps).
- **P3-H2 MEDIUM NOT FIXED LIVE.** Migration 1503 written, SQL pinned, client 16MB guard — **not
  applied, SQL unexecuted**; no RELEASE.md runbook entry for 1503. DB-fill fully live today.
- **P3-H3 FIXED.** Global AI cap once per request, chain stops on client-error class
  (`ai-provider.ts:506,785,244-252`). Trade-off: provider spend per counted request up to chain length.
- **P3-H4 FIXED.** 2MB cap, pre-read rejection, capped streaming, magic-byte 415.
- **P3-H5 FIXED (per-instance).** Barcode LRU cache + 500 upstream/day/IP; CDN UNVERIFIED.
- **P3-H6 FIXED for GA.** `page_location` origin+pathname; telemetry never mounts on
  `/delete-account`. LOW: Sentry/Clarity/Vercel may capture raw `?code=` URL on auth landings
  (consent-gated, one-time code).
- **NEW MEDIUM: H2 caps don't bound DB-fill even after applying.** `payload-caps.ts:21-58`
  arithmetic: workouts 20,000×320KB ≈ 6.4GB, meals 30,000×128KB ≈ 3.8GB — one account >10GB,
  orders past free-tier DB. `planned_workouts.extras`, `profiles.goals` uncapped; row-cap trigger
  races under concurrent transactions. Tighten (total-bytes budget), not just apply.
- MEDIUM/LOW: email links die silently cross-device/after 1h — refused+stripped, `console.warn`
  only, no explanation/resend prompt; intent not consumed on success (nuisance class only).
- LOWs: client-error chain-stop can kill legitimate scans (Groq false-positive safety block,
  HEIC); barcode 500/day/IP NAT-shared, cache thrashable; scan magic check passes polyglots /
  huge-dimension 2MB PNGs to providers.

Review: "PKCE plus the intent gate closed the login-CSRF hole properly — my injected codes and
token links all bounced, and the AI cap no longer burns seven slots per request. But your database
caps are still a SQL file nobody has run, and when you do run them they let me store ten gigabytes.
Apply and tighten that migration, prove native sign-in on a phone, and I'll have to actually work."
Reject? Yes as-is for release — deploy state, not code: 1501+1503 unapplied, native auth unverified.
Delight: implicit-token callbacks stripped before any await.

## 9. Chaos tester — 4/5 (was 3)

Steps: corrupt/future blob boot → edit under write-block → quota-full saves → 99,999kg Log Past,
absurd meal, crafted backup → +1yr clock vs honest device → back/Escape storm → double-taps →
other create paths.

- **P3-C1 FIXED.** PersistHealthBanner renders write-block/quarantine/disaster-recovery/save-failed,
  write-block non-dismissible, plain en/hi copy incl. "do not delete app data"
  (`PersistHealthBanner.tsx:34-112`, mounted `ClientApp.tsx:516,562,598`).
- **P3-C2 FIXED named paths, MEDIUM residual.** `addWorkout`/`addMeal` clamped/validated, absurd
  guard caps macros, persist-sanitize clamps food numerics. **But `addPR` caps reps not
  weightKg/weightLbs/oneRepMax (`store.ts:2483-2518`), CSV import derives PRs from raw rows before
  clamps (`workout-import.ts:247-270`), persist-sanitize doesn't clamp `prs`** — 99,999 kg PR syncs
  and survives reload, C2 poison one door over. Same class: `setPRTarget` uncapped, share-link
  plans 1000kg/200 reps vs persist 500/100 (silent rewrite), custom-food uncapped.
- **P3-C3 FIXED.** >5-min-future stamps read as missing everywhere incl. singleton/slice merge;
  far-future tombstones dropped at sanitize. Residual LOW: conflict log still no UI.
- **P3-C4 FIXED.** Save-failure flag + toast wired into meal/workout surfaces; banner polls 1s.
  Residual LOW: copy-day/PR/body-metric/plan/custom-food toasts unwarned, banner corrects ~1s.
- **P3-C5 FIXED.** 300ms storm guard per modal/handler; WorkoutDetailsView registers. Deliberate
  second close inside 300ms eaten — documented trade-off. Hardware feel UNVERIFIED.
- **P3-C6 FIXED.** OneTapGuard 700ms on frequent-meal + copy-day; rejected taps don't extend window.
- New LOW (Batch 15×16): persist banner z-[119] paints over modal top edge while inert walk
  aria-hides it — warning strip with dead dismiss over open modal. Visual UNVERIFIED.

Review: "It finally tells me what it did — downgrade, quarantine, quota, all announced in plain
words with the remedy. A year-fast clock no longer wins conflicts, and double-taps stopped
double-logging. But feed it a crafted CSV and a 99,999 kg PR still sails through every cap you just
built."
Uninstall? No. Delight: write-block banner says "do not delete app data".

## 10. Play reviewer — 4/5 conditional, no reject on code evidence (was 2, reject)

Steps: grep every voice/on-device claim → AI surfaces vs disclosure/report → report failure/cap
paths → Data Safety vs code incl. Vercel Analytics gating → legal links → IARC → manifest/SDK/
permissions/deletion.

- **P3-G1 HIGH FIXED (truth-telling).** No false on-device claim remains: privacy, README,
  compliance voice **Collected Yes / Shared Yes** (`PLAY_STORE_COMPLIANCE.md:71`), in-app notice,
  LEGAL 2.17. Plugin limitation documented in code (`voice-logger.ts:712-719`).
- **P3-G2 FIXED named 3, MEDIUM residual.** Banners meal-text/voice/post-workout + scan/chat.
  **Barcode label scan sends photo to AI (`BarcodeScannerModal.tsx:590` → `analyzeMealPhoto`) with
  no AiNoticeBanner**, while `ai-notices.ts:10-27` claims coverage listing five. First-AI-use via
  label scan: no disclosure before photo leaves. Policy + report button cover it — not a reject alone.
- **P3-G3 FIXED.** Response checked, failure+retry, honest local `delivered`, separate
  `ai-report-global` cap, server 503 when nothing lands. Residual LOW: bucket spoofable
  (kind+title), genuine reports then fail honestly with retry.
- **P3-G4 FIXED, LOW residuals.** Vercel Analytics web-only gated, declared web-only; feedback
  sentence corrected; Settings legal rows absolute production hrefs on native. Leftovers: FAQ
  privacy link, LegalUpdateBanner, DeleteAccountView still raw relative `/privacy` — may dead-end
  in bundled shell, UNVERIFIED (device). Required Settings rows fixed.
- **P3-G5 FIXED.** IARC honest: expect Teen/PEGI 12, never re-answer to chase Everyone.
- Still holds: SDK 36/24, exact alarms stripped, camera/mic required=false, allowBackup=false,
  typed-DELETE + web deletion portal. Merged-manifest verification owed.
- New LOW: Data Safety table internal contradictions — Name/Email Shared=No while feedback copies
  emailed via Resend (admitted elsewhere in doc); "Other info" Shared=No with parenthetical
  admitting AI-context sharing. Paste-in guidance contradicts itself.

Review: "The voice misdeclaration is gone — copy, Data Safety, and in-app notice all tell the same
truth now. AI disclosure and honest report submission are nearly complete, and the IARC guidance
stopped being optimistic. One label-scan photo path still skips the disclosure banner, and I want
the legal links proven on a real device."
Reject? No — conditional on device verification (legal links, merged manifest) and fixing the
label-scan banner before submission. Delight: compliance doc instructs *not* to declare Vercel
Analytics on Android.

---

## Combined ranked issue list (deduped)

### HIGH: none new, none reopened in code
All 6 round-1 HIGHs (H1, G1, K1, N1, N2, N4) fixed at mechanism level with pinned regressions.
H1/N1 remain gated on device/migration verification, not code.

### MEDIUM (~12) — Batch 17 candidates, none blocks Play alone
1. **P3-H2 live + arithmetic** — caps migration unapplied, no runbook entry; even applied allows
   >10GB/account; two columns uncapped; trigger races. Tighten + apply. (Hacker)
2. **P3-N1 guest residual** — no-baseline merge overwrites cloud slices; habit-only guest never
   gets merge choice. (Neha)
3. **P3-N1 CAS** — concurrent pushes clobber whole-document, no compare-and-swap. (Neha)
4. **P3-K1 stored-goal residual** — deficit goals survive age-edit/restore/pull into minor. (Kabir)
5. **P3-G2 label-scan residual** — barcode label photo to AI without disclosure banner. (Play)
6. **P3-C2 caps residual** — addPR/CSV-import PRs uncapped, 99,999 kg PR syncs + survives. (Chaos)
7. **P3-M2 archive residual** — archive-restore drops coach-chat/Form Coach. (Meera)
8. **Diet provenance sync** — seeded-default device can flip vegetarian to answered non-veg. (Priya)
9. **Vegan feasibility note** — suggests whey+paneer to vegans. (Priya)
10. **Adapt below-bar** — warmups 20→17.5 kg unloadable; light loads −50%. (Arjun)
11. Same-slice LWW losses by design (customFoods/xp/streak/coach; same-day water; union
    resurrection) — design trade-off, conflict surface still missing. (Neha)
12. Email links die silently cross-device/after 1h, no explanation/resend. (Hacker/Meera)

### LOW (~20)
225.1 e1RM line · All-Time peak by raw e1RM · Hindi FuelPrefs title=hint · summary
"Non-vegetarian (default)"/never-re-asked diet · empty-chat restore resurrection · `_ga` cookie
survives wipe · post-workout disclosure after auto-send · revoke-before-load race · inert silences
rest live region · plate chip width · unknown-age fasting/AI receipt/gram actions · follower banner
copy + async rehydrate + stamp writes · archive draft-only/rotation edges · chain-stop scan kills ·
barcode NAT/cache · Sentry `?code=` capture · conflict-log no UI · save-toast gaps · banner-over-modal
inert · legal-link leftovers · Data Safety table contradictions · ai-report bucket spoofing ·
voice slang gaps.

## Exit-criteria assessment

- **Persona average ≥4.0: MET on code (4.0, all ten at 4). NOT MET live today (3.8)** — Neha and
  Hacker sit at 3 until migrations 1501/1503 are applied (1503 tightened first) and native PKCE
  is device-verified. The gap is deploy state, not code quality.
- **Code-fixable uninstalls: 0.** One release reject (Hacker), deploy-shaped. Play conditional pass.
- **Zero open BLOCKER/HIGH: MET in code.** No new HIGH; ~12 MEDIUM residuals/new, ~20 LOW —
  a Batch 17, not a redesign. None blocks Play submission alone except label-scan banner (cheap)
  and the owner deploy steps.
- Pattern shift from round 1: honesty-of-surface and silent-loss classes are largely closed on
  primary paths; what remains is the same classes one door over (archive-restore, stored goals,
  guest merge, CSV PRs, label scan) plus deploy verification. Fixes held; edges remain.
