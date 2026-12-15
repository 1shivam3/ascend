# Phase 2 Re-Audit — Summary (2026-12-15)

Method: 4 independent section auditors (functionality+reliability, security+API
attack, performance+UX, Android/Play+legal) assuming fixes wrong until proven,
plus lead-run command gate, Lighthouse mobile, axe-core, and fuzz probes.
Section reports: section-functionality-reliability.md, section-security.md,
section-performance-ux.md, section-android-legal.md. Fuzz: fuzz.test.ts
(+ vitest.fuzz.config.ts). Axe: axe-scan.mjs.

## Verdict

**NO-GO for Play submission today. GO for Phase 4 fix loop.**
Phase 1 fixes overwhelmingly hold (all original BLOCKERs verified in code;
3 partial reopenings), but Phase 2 found 3 new HIGHs — two of them
data-loss/privacy class in account deletion and cross-account sync — and
Lighthouse mobile Performance is far from the 90+ exit target on this
measurement setup. Nothing found requires redesign; all HIGH/MEDIUM items
are batch-fixable.

## Reopened originals (3, all partial)

- **FUNC-2 (partial, BLOCKER class)** — six row-table pull reads fixed, but
  singleton reads (coach_blocks/user_state, sync.ts:3240-3283) swallow any
  error as "no remote state". Evidence P2-F2.
- **PERF-4 (partial, HIGH)** — initial bundle clean, but idle preload
  (ClientApp.tsx:375) downloads supabase-js (244 KB) + all tab chunks for
  every guest within ~3 s. "Guests never download" is false. Evidence P2-P1.
- **UX-4 (partial, MEDIUM)** — CoachBlockModal:87 + CoachChatTab:98 chips
  named in the original finding still ~30 px; ledger dropped them silently.

All other original BLOCKER/HIGH verdicts: HOLDS (functionality/reliability
36, security SEC-1 on live-RLS evidence, PERF-1/2/3/5/6 + UX-1/2,
AND-1..8 + LEG-1..6). Migration/device/deploy-gated items remain labelled
as such, not passed.

## New findings ranked

### HIGH (3)
- **P2-F1** (= P2-L1, same bug found twice) — Deletion local wipe
  (DeleteAccountView.tsx:265-284) removes localStorage keys while iterating,
  skipping ~every second ascend_*/sb- key (probe-verified survivors incl.
  coach-chat + auth token); never cancels debounced persist, no memory
  reset/purge marker/cache purge. Deleted data can resurrect; contradicts
  "wipes all device storage" promise.
- **P2-F2** — Transient singleton read failure during cross-account switch
  resets local slices; next push clears cloud user_state/coach_blocks
  (probe-verified; needs prior meta for that account on device).
- **P2-P1** — Idle preload negates PERF-4 (see reopened PERF-4).

### MEDIUM (15)
- P2-F3 tombstoneStamps inside userStateSignature contrary to design →
  delete-only divergence can push stale slices over another device's edit.
- P2-F4 logout({clearLocalData:true}) hand-list leaves draft/schedule/
  goals/check-ins/gymLogs/tombstones in memory (latent, no UI caller).
- P2-F5 Home same-plan Start silently resumes stale draft, bypassing 12 h
  stale prompt; recurring plan IDs make it reachable weekly.
- P2-S1 Deletion verification emails: no per-email/global cap → distributed
  email bombing + Resend burn + 2,000-account Auth Admin scan per request.
- P2-S2 Preferences validation mutates shared DEFAULT_NOTIFICATION_PREFERENCES
  (shallow copy) → one user's POST pollutes later guest GETs per instance.
- P2-S3 Shared caps claimed before validation → 200 malformed feedback
  requests exhaust global cap 24 h; garbage AI requests burn guest bucket.
- P2-P2 Rest timer still re-renders whole workout screen 1×/s.
- P2-U1 Android back during RunSessionScreen destroys in-progress run.
- P2-U2 Bright `-400` text (118 sites) fails AA in light theme (1.67–2.14:1).
- P2-U3 Hover/active bg-accent-dim CTA fails AA in 5 preset/theme combos.
- P2-U4 ~82 sub-44 px interactive targets remain (incl. 28 px delete).
- P2-L2 user_state slices sync beyond privacy §1/§4 enumeration (copy fix).
- P2-L3 Form Coach trend results enter coach-chat AI context, contradicting
  "kept in local storage"; native MediaPipe download undisclosed.
- P2-A1 PLAY_STORE_COMPLIANCE permissions table omits RECORD_AUDIO + 4
  merged permissions; notifications note wrong for native.
- P2-Z1 (fuzz) sanitizeStateSlices passes negative/NaN/Infinity set
  weights/reps through (repairExerciseRow is shape-only,
  persist-sanitize.ts:147-176) → crafted/corrupt backup or synced row
  survives import/rehydrate/adopt and re-syncs. Probe: weight -50 kept.

### LOW (28)
P2-F6 Sentry scrub loses stack · P2-F7 Adapt swap load from warm-up set ·
P2-F8 voice targets pending warm-up · P2-F9 debounced-persist leader-loss
drop · P2-S4 prompt delimiter breakout · P2-S5 IP regex accepts non-IPs ·
P2-S6 guest push-subscription claimable · P2-S7 malformed JSON 500s remain
on 5 routes · P2-S8 native shell no CSP; supabase wildcard connect-src ·
P2-S9 global AI cap failClosed:false vs comment · P2-S10 rate-limit rows
never cleaned · P2-S11 no secret min-length · P2-S12 PRIVILEGES.md stale ·
P2-P3 failed sync chunk import cached forever · P2-P4 SW trim can evict
MediaPipe cache · P2-P5 AppShell geometry/accent flash CLS · P2-P6 605 KB
dead fallback images in AAB · P2-U5 lazy modals no loading fallback ·
P2-U6 xlarge×fontScale compounding · P2-U7 stale t closure in double-back
toast · P2-L4 privacy §2 omits parse-meal; terms "commercial" wording ·
P2-A2 RELEASE.md versionCode double-bump · P2-L5 stale comments/dead
getOrCreateGuestId · P2-Z2 (fuzz) recalculateMealResult keeps NaN/Infinity/
negative item macros (totals use `|| 0`; 1e308 fat → Infinity total) —
upstream AI-parse clamping UNVERIFIED · P2-Z3 (fuzz) parseVoiceWorkout
returns 999999 unclamped (no component caller; apply path clamps — dead
code) · P2-Z4 (axe) legal pages serious color-contrast (text-accent links/
headings, 13 nodes across /privacy /terms /delete-account) · P2-Z5 (axe)
home banner landmark nested (moderate).

## Commands (real, lead-run 2026-12-15)
- tsc --noEmit: exit 0
- lint: exit 0 (0 errors, 102 warnings, pre-existing class)
- test: exit 0 (full suite; 261 s)
- build: exit 0 · build:native: exit 0 (out/ 155 files, 6.30 MB, no mediapipe)
- npm audit: BLOCKED by registry policy (zz_managed_internal_spaces_package_
  registries, audit endpoint error) — owner must run it. Exit criterion
  "npm audit no high/critical" remains UNVERIFIED.

## Lighthouse mobile (prod build, localhost, simulated throttling)
Performance **45** · Accessibility 100 · Best Practices 100 · SEO 100.
LCP 8.4 s · FCP 1.1 s · CLS 0 · TBT 3,620 ms · TTI 9.0 s · total 1,027 KiB.
Main thread: script eval 2,933 ms + parse/compile 1,855 ms (simulated);
unused JS est. savings 379 KiB; bootup 4.1 s.
CAVEAT: measured on this VM (1.5 shared CPU, CPU-throttled) with Lighthouse
simulated 4× slowdown on top — absolute numbers are inflated vs a real
budget phone on 4G, and localhost removes network latency the other way.
Direction is still clear: JS parse/eval dominates; 90+ not demonstrated.
Re-measure on owner hardware / PageSpeed Insights after deploy. PERF-14
(dictionary split) deferral condition — "unless TBT still fails" — is now
arguably triggered; Phase 4 should decide with a cleaner measurement.

## axe-core (390×844, prod build)
- `/` (onboarding): 1 moderate (landmark-banner-is-top-level).
- `/privacy`: 1 serious color-contrast, 7 nodes. `/terms`: serious, 5 nodes.
  `/delete-account`: serious, 1 node. (P2-Z4; legal pages only — app shell
  clean, consistent with UX-2 fix holding in-app.)
- Authenticated/tab screens not scanned (fresh profile = onboarding);
  TalkBack remains device-owed.

## Fuzz (fuzz.test.ts, 11 probes: 8 pass, 3 fail = findings)
Pass: persist-envelope junk, share-hash junk + round-trip, barcode junk,
validateCoachOutput 200 junk, backup recognition, voice finite/non-negative.
Fail→findings: P2-Z1 sanitize numerics, P2-Z2 meal recalc macros,
P2-Z3 voice parser clamp (dead code). No crashes, no proto pollution.

## API attack review
All 13 routes tabled in section-security.md. Clean: SSRF, PostgREST
injection, CORS allowlist, bundle secrets grep, QStash verification,
security headers. Findings P2-S1..S3 MEDIUM + S4..S12 LOW above.
No production calls made.

## Round-trips
Backup export→wipe→import, sync merge, account switch, deletion, logout,
SW, error reporting: verified via 354 existing tests + probes in
section-functionality-reliability.md. Deletion and account-switch
round-trips are exactly where P2-F1/F2 bite.

## Android emulator
Unavailable: no Java, Gradle, adb, or emulator in VM (checked). First AAB +
device smoke remain owner steps (docs/RELEASE.md).

## Exit-criteria status
- Zero open BLOCKER/HIGH: **NOT MET** (FUNC-2 partial + P2-F1/F2/P1).
- MEDIUM/LOW fixed or deferred: Phase 1 yes; Phase 2 adds 15 MEDIUM +
  28 LOW open.
- tsc/lint/test/build exit 0: MET. npm audit: UNVERIFIED (registry block).
- Lighthouse 90+: NOT MET on this measurement (45, caveated).
- Round-trips: backup/sync pass; deletion/switch have HIGH defects.
- Policy/notices/Data Safety match code: mostly; P2-L2/L3/A1 copy gaps.

Phase 4 fix order suggestion: P2-F1+F2 (data loss) → P2-P1/PERF-4 →
MEDIUM batch → LOW batch → re-measure Lighthouse on real hardware →
personas (Phase 3) → final verdict.
