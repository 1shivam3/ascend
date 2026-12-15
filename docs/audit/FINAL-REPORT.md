# ASCEND Pre-Play Fix Program — Final Report (2026-12-15)

## A. Verdict

**Code: GO. Play submission today: NO-GO — blocked only by owner steps, not code.**

Every audit finding across four rounds is fixed in code or written-deferred.
What stands between this branch and Play is verification only the owner can
do: merge the stack, run migrations after backup, first Gradle AAB build,
device checks, Play org registration. No known BLOCKER/HIGH remains open in
code. Persona average 4.0/5 on code (3.8 live pre-migration).

## B. Ledger

344 rows, zero OPEN, zero FIXED-PARTIAL (`docs/audit/ledger.md`):
- 275 FIXED-VERIFIED + 19 FIXED-VERIFIED (early) + 1 RESOLVED-VERIFIED
- 34 FIXED-NEEDS-DEVICE · 7 FIXED-NEEDS-MIGRATION · 3 FIXED-NEEDS-DEPLOY
- 5 DEFERRED with written reasons: TOOL-3 (middleware→proxy rename,
  retest on preview), FUNC-82 (tombstone prune migration, owner runs),
  FUNC-83 (delta-sync redesign project), LEG-20 (splash image license,
  owner confirms/replaces), PERF-14 (dictionary split, revisit if
  post-deploy Lighthouse TBT fails)

Rounds: original audit 7 BLOCKER/52 HIGH/89 MEDIUM/66 LOW → Batches 1–12.
Phase 2 re-audit: 3 reopened partial + 3 HIGH/15 MEDIUM/28 LOW →
Batches 13–14. Phase 3 personas round 1: 6 HIGH/18 MEDIUM/19 LOW →
Batches 15–16. Round 2: 12 MEDIUM/25 LOW → Batch 17. Loops used: 2 of 4.

Scope decisions honored throughout: v1 without Health Connect, without
exact alarms (inexact + honest copy), bundled shell, all other features kept.
Legal version 2.13 → 2.17 with re-consent banner. Privacy/Data Safety/README
match code, test-pinned (`docs/audit/legal-consistency.md`).

## C. Command outputs (final gate, Batch 17 tree)

- `npx tsc --noEmit` → exit 0
- `npm run lint` → exit 0 (0 errors, 108 pre-existing-class warnings)
- `npm run test` → 413 files passed / 1 skipped; 5,027 tests passed /
  21 skipped (integration needs local Supabase DB; `npm run test:integration`)
- `npm run build` → exit 0 · `npm run build:native` → exit 0
  (out/ 155 files, 5.87 MB, no mediapipe payload)
- `npm audit` → BLOCKED by registry policy in this environment (403).
  Owner must run it; exit criterion UNVERIFIED until then.
- Lighthouse mobile (Phase 2, prod build on throttled VM): Performance 45,
  Accessibility 100, Best Practices 100, SEO 100; LCP 8.4s, CLS 0,
  TBT 3,620ms. Absolute Perf number inflated by VM + simulated 4× slowdown;
  90+ NOT demonstrated. Re-measure on real hardware/PageSpeed after deploy.
  Initial JS was cut 2.07MB → 1.68MB raw (Batch 9) and guests no longer
  preload supabase-js (Batch 13).
- axe-core: app shell clean; legal-page contrast fixed Batch 14
  (re-scan on built pages owed).
- Emulator: unavailable (no Java/Gradle/adb in VM) — first AAB is owner step.

## D. Personas

Round 1 avg 3.4/5, zero uninstalls, rejects: Hacker, Play reviewer.
Round 2 avg **4.0/5 on code** (Rohan 4, Priya 4, Arjun 4, Meera 4, Imran 4,
Kabir 4, Neha 4, Hacker 4, Chaos 4, Play 4 conditional), zero uninstalls,
one deploy-shaped reject (Hacker, until migrations + device PKCE check).
Live-today avg 3.8 (Neha/Hacker 3 pre-migration). Batch 17 then fixed all
round-2 MEDIUM/LOW findings; no third simulation run (loops within budget
if owner wants one). Reports: `docs/audit/phase3-personas.md`,
`phase3-personas-round2.md`. Limits: no device/TalkBack, no live
accounts/AI, migrations unapplied, Hindi machine-written (parity exact).

## E. Owner-only steps (in order)

1. **Review + merge the PR stack** (#148–#151 open; Batches 4–17 local
   commits on `fix/preplay-audit` awaiting push approval taps — push as
   stacked PRs or one branch, your call). Never auto-merged, per your rule.
2. **npm audit** on your machine; report high/critical.
3. **Vercel env**: confirm `SUPABASE_DELETION_SECRET` and `CRON_SECRET`
   set, ≥32 chars (deletion verification 503s honestly until set);
   `VAPID_SUBJECT` update optional; confirm plan (function maxDuration
   values are Hobby-valid); attach old domain, verify 308 redirect.
4. **Supabase Auth**: redirect allowlist incl.
   `com.ascend.training://auth-callback` + Site URL (RELEASE.md §6).
5. **Database backup → approve → run migrations in order**:
   `2026121501` (composite keys + user_state + diet source, RELEASE.md §7),
   then `2026121502` (rate-limit prune), then `2026121503` (payload caps,
   §9). Pre-flights abort on surprises by design. Post-checks + two-account
   template-plan test in RELEASE.md. Rollbacks beside each; 1501 rollback
   impossible once two accounts share a template id — backup is the way back.
6. **Keystore**: generate upload keystore per RELEASE.md §1–2, back it up
   offline, never commit. (Never created/asked for by agent, per your rule.)
7. **First Gradle build** on JDK 21 machine: `./gradlew bundleRelease`;
   check merged manifest (8 permissions, no exact alarm/health), R8 output,
   versionCode/Name derivation.
8. **Device checklist** (34 FIXED-NEEDS-DEVICE items; highlights): native
   PKCE sign-in round trip, back-button chain, barcode camera stop,
   voice behavior, TalkBack pass, 320px + xlarge text, Hindi cold start,
   edge-to-edge/notch, notification icons/splash, share-sheet export,
   deletion live run on throwaway account (in-app + web).
9. **Deploy checks** (RELEASE.md §8): curl /sw.js SHA + discovery,
   Cache Storage, offline relaunch, Sentry consent test + dashboard
   Session Replay setting, QStash schedule list.
10. **Play org registration**: D-U-N-S 310228793 (allow ~5 business days
    Google sync; rejection = wait/retry, never reapply), PAN card ID,
    Udyam as org doc, organization website, $25 card with international
    transactions, developer contact = ascendfitnessapp.help@gmail.com
    (verify mailbox receives mail), payments profile matching D&B record.
11. **Play submission data**: Data Safety from PLAY_STORE_COMPLIANCE.md
    (voice Yes, Vercel Analytics web-only), IARC honest answers (expect
    Teen/PEGI 12), assetlinks SHA-256 after first upload, splash image
    license confirmation (LEG-20) or replace asset.
12. **Lighthouse re-measure** mid-range Android/PageSpeed post-deploy;
    PERF-14 dictionary split only if TBT fails.

## F. Residual risk

- **Unverified-by-design surface**: 34 device + 7 migration + 3 deploy
  items. Code is test-pinned; hardware/provider behavior is not proven.
  Native PKCE and first AAB are the two highest-uncertainty steps.
- **Migration risk**: SQL never executed anywhere. Pre-flight asserts +
  single transactions + backups mitigate; tightened caps may quarantine a
  legit extreme account (pre-flight surfaces it before applying).
- **Performance**: Lighthouse 90+ not demonstrated; JS parse/eval still
  dominates on low-end. PERF-14 + further splitting available if real
  measurement fails.
- **Hindi**: parity exact, translation machine-written, not native-reviewed
  (your deprioritization). First-run surfaces fixed; quality sweep parked.
- **Known trade-offs documented in ledger**: same-slice LWW discards
  (conflict notice added), CAS re-read window, email-link PKCE binding
  (cross-device links need resend), delta-sync O(history) reads (FUNC-83).
- **Provider terms**: AI free-tier retention wording, Sentry settings,
  QStash destination — re-check at submission time.
