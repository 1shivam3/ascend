# Phase 2 re-audit — PERFORMANCE + UI/UX (branch fix/preplay-audit @ 320c789)

Method: read-only. Originals `~/workspace/audit-2026-12-14/section-3-performance.md`
+ `section-4-ui-ux.md`, ledger `docs/audit/ledger.md`. Every fix assumed wrong
until code + built output + tests proved it. Contrast ratios recomputed from
hex values with the WCAG luminance formula (not copied from comments). Built
output inspected in `out/` (native static export, 2026-12-14 23:52). Pin tests
re-run: batch9/10/10-modal-back/11b-selectors/11b-labels-text/12b/i18n/
preplay-theme-contrast — **8 files, 99/99 pass**.

## Measured numbers (built `out/`, this checkout)

| Metric | Value |
|---|---|
| `out/` total | 6,609,594 B (155 files); **no `out/mediapipe/`** |
| `out/index.html` | 18,560 B; contains ASCEND + Today/Train/Progress/Fuel/You shell text |
| Initial JS (23 chunks referenced by `/` HTML) | **1,715,112 B raw / 507,695 B gzip** |
| Initial CSS (2 files) | 104,223 B raw / 17,631 B gzip |
| All JS chunks | 85 files, 4,576,891 B |
| supabase-js chunk (`39t6z7be7pb9b.js`) | 244,045 B raw / 63,190 B gzip — **not** in initial set |
| PoseLandmarker / QRCode markers | lazy chunks only, absent from initial set |
| Font preloads in HTML | 3 woff2 (Inter + Barlow 600/700) |
| i18n keys | en 3,444 = hi 3,444, zero missing/extra (own count + i18n.test) |
| `useStore()` no-arg in src | 0 |
| text-2xs (11px) sites remaining | 476 (meta/badges per UX-8 audit); sub-11px arbitrary sizes: 0 |

Note: initial JS grew from the Batch-9 ledger figure 1,683,574 B to
1,715,112 B (+31.5 KB raw) across Batches 10–12. Still −17% vs the
pre-fix 2,070,411 B.

## Verdicts — original BLOCKER/HIGH (none were BLOCKER)

| ID | Sev | Verdict | Evidence |
|---|---|---|---|
| PERF-1 | HIGH | **HOLDS** | `capacitor.config.ts`: `webDir:'out'`, no `server.url`. `out/` = 6.61 MB total, mediapipe (28 MB in `public/`) absent. Form Coach fetches wasm/model from production origin (`PoseLandmarkerService.ts:25`) — first use needs network, documented trade-off. |
| PERF-2 | HIGH | **HOLDS** | `src/app/page.tsx` is a server component; `ClientApp.tsx:444` pre-hydration gate renders `AppShell`. Built `out/index.html` (18,560 B) contains brand + skeleton + tab labels — not splash-only. Caveats: P2-P5 (geometry/accent flash). Real-device LCP/CLS still UNVERIFIED. |
| PERF-3 | HIGH | **HOLDS** | `src/lib/debounced-persist.ts`: trailing 400 ms / max-wait 2 s, stringify+write deferred (no `createJSONStorage`), flush on pagehide/beforeunload/visibility-hidden (`installPersistFlushTriggers`, wired `store.ts:1781`), explicit flush on addWorkout (`store.ts:2939`) + import (`:5611`), cancel on purge/logout/import-blob (`storage.ts:87,718`, `store.ts:4762`), purge-marker abort, getItem cancels pending. 8 tests pass. Residual: process death while foregrounded loses ≤2 s; Capacitor `pause` event not wired (visibilitychange is the only background signal — device-verify). |
| PERF-4 | HIGH | **PARTIALLY REOPENED** | Initial bundle: HOLDS — supabase-js + sync engine absent from the 23 initial chunks (marker grep); `useSupabaseSync.ts` is a type-only shell, engine dynamic-imported only with session evidence. **But** the ledger claim "guests never download" is false in practice: idle preload pulls it back in for every guest within ~3 s (P2-P1). |
| PERF-5 | HIGH | **HOLDS** | `src/lib/sw-template.ts`: precache = shell list + chunks discovered from prerendered `/` HTML only; no skipWaiting on install (banner + SKIP_WAITING message governs); lazy chunks cache-first in persistent `ascend-static-v1`; chunk-error guarded reload in `ServiceWorkerRegister.tsx:149-156`. Caveat: P2-P4 (trim eviction). |
| PERF-6 | HIGH | **HOLDS** (elapsed) | `ElapsedTimer` leaf owns the 1 s tick (`ActiveWorkoutScreen.tsx:256-272`); root elapsed state gone; whole-store subscription replaced by useShallow selectors (`:287`). Remainder the ledger itself noted: rest timer still ticks at root (P2-P2). |
| UX-1 | HIGH | **HOLDS** (code; FIXED-NEEDS-DEVICE stands) | Capacitor `backButton` listener (`navigation.tsx:536`) → registered handlers → `closeTopmostModal()` → stack → home → double-back exit, via pure `decideBackAction` (`:66`). Modal coverage: 44/45 modal-ish components use `useModalA11y`/`registerBackHandler`; the 45th (CustomizeSheet) inherits both via `ui/Sheet.tsx`. Only opt-out is MergeChoiceModal `closeOnBack:false` (forced choice, deliberate). Onboarding steps walk backwards (`Onboarding.tsx:123`). Gap: RunSessionScreen (P2-U1). Device behaviour still unverified. |
| UX-2 | HIGH | **HOLDS** (resting state) | Chalk-on-dim override gone from `globals.css` (comment at :564 documents removal). Recomputed on/accent for all 6 presets × 2 themes: min **4.70** (rose light), max 8.55 — all ≥4.5. Full table below. Hover/active dim state was not part of the fix and fails (P2-U3). |

### Recomputed contrast (own calculation)

on/accent: vermilion 5.15/4.77, cobalt 5.17/4.81, forest 5.02/8.55,
plum 5.38/5.77, teal 5.47/7.77, rose 4.70/5.81 (light/dark) — all AA.
accent-text on page: 4.66–13.19, all AA. UX-3 fills with black labels:
emerald-500 8.28, sky-500 7.58, WhatsApp #059669 5.57, sage 5.35.
danger-on: 6.57 light / 5.78 dark. info: 6.70 light-on-white, 8.30
dark-on-card. text-muted worst case 4.78 (light/tertiary), 5.02
(dark/elevated). Dark tab-bar active label (raw accent on #121411):
5.00–10.63 all presets. White on SyncErrorBanner red-600: 4.83.

## Verdicts — MEDIUMs spot-verified

| ID | Verdict | Evidence |
|---|---|---|
| PERF-7 | HOLDS | Onboarding/HistoryFork/MergeChoice dynamic (`ClientApp.tsx:58-68`, shell fallback); qrcode dynamic (`program-sharing.ts:236`), absent from initial chunks. |
| PERF-8 | HOLDS | FormCoachModal dynamic in both HomePage:86 and ActiveWorkoutScreen:41; PoseLandmarker absent from initial set. First-open blank state: P2-U5. |
| PERF-9 | HOLDS | SW cache-first branch for `/mediapipe/` in persistent static cache (`sw-template.ts:174,236+`). Eviction risk P2-P4. |
| PERF-10 | HOLDS | Zero no-arg `useStore()` in src; 26 useShallow sites / 13 files; no selector derives a fresh array/object inline (grep for filter/map/slice in selectors: clean). ClientApp still subscribes to workouts/meals arrays (fork detection) — root re-renders on those slices only, acceptable. |
| PERF-11 | HOLDS | Navigation value useMemo (`navigation.tsx:603`); Toast value useMemo (`Toast.tsx:131`) and `t` is useCallback-stable per language (`i18n/index.ts:130`), so the memo actually holds. |
| PERF-12 | HOLDS | Hero WebP 31,168 B (was 532,382) WebP-first with lazy+dimensions (`WorkoutDetailsView.tsx:166-175`); logo 128px WebP 6,882 B. Dead fallback bytes: P2-P6. |
| UX-3 | HOLDS (named sites) | Black labels on emerald/sky/WhatsApp/sage verified in code + ratios above; `--danger-on` token both themes, used at ReportAIModal:236, WorkoutPage:3058. Wider bright-text class missed: P2-U2. |
| UX-4 | **REOPENED (partial)** | Chip/btn-ghost/btn-danger/btn-circle/heatmap chips are 44px. But two sites named in the original finding — CoachBlockModal chip (`:87`) and CoachChatTab chip (`:98`) — are still `py-1.5 text-xs` ≈30px, and ~80 sub-44 interactive sites remain app-wide (P2-U4). Ledger entry silently dropped the named chip sites. |
| UX-5 | HOLDS | Pin test scans all src, zero exclusions, passes; scan logic inspected (aria-label / id+htmlFor / wrapping label) — not tautological. Only hardcoded aria-labels left: bilingual LanguagePicker + AppShell status (both documented). TalkBack pass still owed. |
| UX-6 | HOLDS | WorkoutDetailsView tokenized; remaining #171916/#F3F0E7 are hero-photo overlay chips only (:177-183). Strings via t(). |
| UX-7 | HOLDS | History empty states are i18n keys en+hi (`train.historyEmpty*`). |
| UX-8 | HOLDS | 0 sub-11px arbitrary sizes; text-2xs 940→476 sites; pin test enforces no content `<p>` at 11px. Side effects: P2-U6. |
| UX-9 | HOLDS | Heatmap cells `min-h-[44px]` (:349), filter chips 44px, month arrows 44px. At 320px cells are ~31px wide × 44 tall — height fixed, width still dense (grid constraint, accepted). |
| UX-10 | HOLDS (code) | `useKeyboardScrollIntoView` inherited via `useModalA11y` by every modal; hook re-attaches on open (`keyboard-scroll.ts` deps). Device keyboard behaviour UNVERIFIED. |
| UX-11 | HOLDS | `--info` per-theme tokens; recomputed 6.70/5.88 light, 8.30/10.27 dark. |

LOWs spot-checked: PERF-13 Barlow preload present in built HTML (3 woff2
preloads); PERF-14 deferred as recommended; PERF-15 hashed-static
cache-first, no SWR; UX-12 clean except 2 documented survivors; UX-13
partial (see P2-U4); UX-14 safe-area-top consumed in 23 places (.page,
modal overlays, sticky/fixed shells, tab bar bottom) — code HOLDS, device
pass owed; UX-16 portrait lock in manifest:28; UX-17 MainActivity
fontScale→textZoom clamp present; UX-18 covered by batch12b tests.

## New findings (ranked)

### P2-P1 · HIGH · Idle preload re-downloads supabase-js + all tab chunks for every guest, negating PERF-4's data saving
`src/components/ClientApp.tsx:375-398` idle-preloads WorkoutPage,
ProgressPage, MealsPage, ProfileView with `requestIdleCallback`
timeout 3000 ms — unconditionally, including guests and users still in
onboarding (`!profile`). Static import chains pull supabase-js into three
of those tabs: MealsPage:89 → ReportAIModal:9 → `getSupabase` →
`@supabase/supabase-js`; WorkoutPage:87 → CoachChatSection →
ReportAIModal; ProfileView:33 → FeedbackModal:19 → `getSupabase`.
SettingsView was explicitly gated for exactly this reason (comment
:384-386) but the other tabs were not. Net: every guest on slow/metered
4G downloads the 244,045 B (63,190 B gzip) supabase chunk plus all tab
chunks within ~3 s of first paint. Initial-parse win of PERF-4 stands;
"guests never download the sync stack" does not.
Fix sketch: dynamic-import `getSupabase` at its two call sites
(ReportAIModal:86, FeedbackModal:144 — both submit handlers), and/or
gate tab preload on `profile` existing; keep Settings gating.

### P2-U1 · MEDIUM · Android back during a run session destroys the session
`RunSessionScreen.tsx` wires Escape (`:106`) but registers no back
handler, and WorkoutPage registers none for `activeRunSession`
(WorkoutPage.tsx:3166). Back therefore pops the tab stack to Home;
tabs unmount on switch (`ClientApp.tsx:626-663`), so WorkoutPage state
— including the in-progress run — is lost. Same class UX-1 fixed for
modals; this fullscreen surface was missed.
Fix sketch: registerBackHandler in WorkoutPage while
`activeRunSession` (confirm-or-cancel, priority 100), or in
RunSessionScreen itself.

### P2-U2 · MEDIUM · Bright `-400` text colours fail AA in light theme (118 sites)
`text-emerald-400` (56), `text-amber-400` (61), `text-sky-400` (10),
`text-rose-400` (12) used without `dark:` variants, many text-bearing:
`ui/Badge.tsx:22,24` (success/warning variants), BodyMetricsModal:658-659,
MuscleVolumeSection:25-27, PlanVsActualReview:120,142,
DeleteAccountView:412-446, SettingsView:1447. On white card:
emerald-400 **1.92:1**, amber-400 **1.67:1**, sky-400 **2.14:1**,
rose-400 ~2.7:1 — all far below 4.5. Fine in dark (7.79 on dark card),
which is presumably why it survived; light theme is a supported mode.
Pre-existing, missed by the UX-3 sweep (which only covered white-on-fill).
Fix sketch: `text-emerald-700 dark:text-emerald-400` pattern (already
used correctly at AuthModal:233), or route through success/warning
tokens; add a source-scan pin like the label test.

### P2-U3 · MEDIUM · Hover/active accent-dim state fails AA for 5 preset/theme combos
~30 CTAs use `bg-accent hover:bg-accent-dim text-accent-on`
(e.g. LoginScreen:213, CreateAccountScreen:239, BackupNudge:159,
SettingsView:732; `ui/Button.tsx:43` uses `active:bg-accent-dim`).
Recomputed on/dim: vermilion light **3.95**, vermilion dark **3.33**,
cobalt dark **3.42**, plum dark **3.85**, rose dark **4.26** — below
4.5 (resting state passes, UX-2). Touch WebViews apply sticky hover
after tap, and `active:` applies on every press, so this is the colour
users see while pressing the primary CTA.
Fix sketch: hover via `hover:brightness-105` (btn-primary already does)
instead of bg-accent-dim, or derive a per-preset `on-dim` token.

### P2-U4 · MEDIUM · ~80 sub-44px interactive targets remain (UX-4/UX-13 incomplete)
Scan (cursor-pointer + py-1/py-1.5/p-1/p-1.5, excluding btn-*/tap-44/
min-h-44): **82 candidate lines**, spot-verified real (~28-32px):
CoachBlockModal:87 + CoachChatTab:98 chips (named in original UX-4,
still ~30px), ExerciseSelectorModal:138,151,175 filter chips,
MealsPage 14 sites (e.g. :1788 tools button, :3337 oil-level chips),
LogPastWorkoutModal 7, SettingsView:732,788 sign-in buttons,
BodyMetricsModal:685 delete-record explicit 28×28px (destructive),
HomeMatrix:160,190 icon buttons, SyncErrorBanner:90,98,
ServiceWorkerRegister:232,240 banner actions.
Fix sketch: min-h-[44px] on chip/button classes (visual unchanged via
inline-flex centering); extend batch11b pin test with a target-size scan.

### P2-P2 · MEDIUM · Rest timer re-renders the whole workout screen every second
`useRestTimer` is called at ActiveWorkoutScreen root (:938); its state
changes once per second while running (reducer bails on the 500 ms
duplicate tick, `rest-timer.ts:93`, so exactly 1 render/s). The
~4,400-line screen tree re-renders for every rest period (60-180 s ×
every set) — the same class PERF-6 removed for elapsed time, disclosed
as a remainder in the ledger but still the largest avoidable re-render
in the core flow.
Fix sketch: extract a RestTimerPill leaf owning useRestTimer; lift only
start/pause/skip commands via ref/callback registration.

### P2-P3 · LOW · Failed sync-engine chunk load is cached forever; sign-in dead until reload
`useSupabaseSync.ts:31-40`: `enginePromise` caches the import promise
with no rejection path. One transient chunk failure (offline first
sign-in attempt, stale-hash 404) poisons every later action in the
session; the hook effect (`:118`) has no catch, so status silently
stays `unconfigured`. Web is partly rescued by the one-shot
chunk-reload guard (ServiceWorkerRegister) — but the flag is
once-per-session, and native returns before installing that guard
(`ServiceWorkerRegister.tsx:131`). ClientApp:350,384 dynamic imports
also lack catches (unhandled rejections).
Fix sketch: `enginePromise.catch(() => { enginePromise = null; })`
rethrow; surface an error state in the hook.

### P2-P4 · LOW · SW static-cache trim can evict MediaPipe assets
`sw-template.ts:144-150` trims `ascend-static-v1` to 160 entries,
deleting oldest first. One deploy emits 85 JS chunks; after ~2 deploys
of chunk churn the cache exceeds 160 and the oldest entries — the
~18 MB MediaPipe wasm/model cached on first Form Coach use — are
evicted, forcing a re-download (the PERF-9 cost returns). Shell chunks
are safe (also in per-deploy precache).
Fix sketch: separate `ascend-mediapipe-v1` cache excluded from trim,
or exempt `/mediapipe/` keys in the trim filter.

### P2-P5 · LOW · AppShell geometry/accent mismatch → small CLS + accent flash on swap
Shell tab bar: py-2 + 24px icon placeholder + text-2xs label ≈ 74px+
safe-area; real bar: min-h-48 items + pt-1.5 ≈ 62px+safe-area — the
bar shrinks ~12px at hydration. Shell content is max-w-md px-5 pt-4
vs real `.page` max-w-[480px] px-4 pt-3+safe-area. Shell "Today" label
is `text-accent` with default vermilion vars; accent vars apply only
after persist hydration (ClientApp effect), so non-vermilion users see
a vermilion flash. Theme (dark/light) does not flash (theme-init.js).
Fix sketch: mirror native-tab-item geometry in shell (min-h-[48px],
20px icon, 0.75rem label); stamp accent vars in theme-init from the
persisted blob.

### P2-U5 · LOW · Lazy modals have no loading fallback — tap appears dead on slow network
18 `dynamic()` sites, only 7 specify `loading:`. FormCoachModal,
ScanMealModal, BarcodeScannerModal etc. render nothing until their
chunk arrives; first open on slow 4G (web) shows no feedback. Native
chunks are bundled, so this is web-only. PERF-8 made Form Coach in the
workout screen lazy, so its first mid-workout open is now in this class.
Fix sketch: shared `loading: () => <SheetSkeleton/>` for modal dynamics.

### P2-P6 · LOW · Dead fallback images ship in the AAB (605 KB)
`out/images/splash-athlete.jpg` (532,382 B) and `out/ascend-logo.png`
(72,491 B) are `<picture>` fallbacks for browsers without WebP.
Android WebView has supported WebP since forever; on web the fallback
is near-dead too. 605 KB of the 6.61 MB export (~9%).
Fix sketch: drop the jpg/png fallbacks (keep WebP + 128px PNG), or
exclude from native export.

### P2-U6 · LOW · Text-size xlarge × system fontScale compounds; tab labels can wrap and underlap
Static reasoning: in-app xlarge = root 125%; UX-17 mirrors Android
fontScale into textZoom (clamp 200) and the two multiply. Largest
system font (~1.3) × xlarge ≈ 162%: tab label 0.75rem ≈ 19.5px,
"Progress" ≈ 72px > 60.8px column at 320px viewport → wraps (no
truncate), tab bar grows past the `.page` bottom padding
(76px + safe-area), potentially covering last content rows. Hindi nav
labels are short (ट्रेनिंग longest) so Hindi is safer than English
here. UX-8's 11→12px promotion adds ~9% to the same surfaces.
Fix sketch: truncate tab labels; make page bottom padding track bar
height (CSS var) or cap combined scale.

### P2-U7 · LOW · Stale `t` closure in goBack/popstate toast
`navigation.tsx` goBack useCallback deps `[runBackHandlers, navigate,
toast]` and popstate effect deps `[runBackHandlers, toast]` both use
`t` — after a language switch the double-back toast can render in the
previous language until remount. The backButton effect includes `t`
correctly.
Fix sketch: add `t` to both dep arrays.

## UNVERIFIED (device/Lighthouse still owed)

- Real-device LCP/CLS/TBT after PERF-2 shell; Barlow preload CLS effect.
- UX-1 back behaviour, UX-10 keyboard overlap, UX-14 edge-to-edge,
  UX-16/17 — all code-present, none device-verified.
- Persist flush on Android backgrounding (visibilitychange in WebView).
- TalkBack pass; light-theme visual sweep (P2-U2 predicts failures).
- 320px / Hindi / xlarge visual sweep (P2-U6 is static reasoning only).
