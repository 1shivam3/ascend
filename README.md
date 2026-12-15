# ASCEND — Evidence-Based Training & Nutrition System

<p align="center">
  <img src="public/icon.svg" alt="ASCEND Logo" width="80" height="80" />
</p>

<p align="center">
  A high-performance, evidence-based training, autoregulation, and nutrition platform built with Next.js 16, Tailwind CSS, and TypeScript. AI coaching is served by a Groq → OpenRouter → Gemini provider cascade.<br/>
  <strong>Engineered for every gym-goer — Bodybuilding & Hypertrophy, Maximum Strength, Fat Loss & Shredding, Stamina & Conditioning, and General Fitness.</strong><br/>
  <em>Local-first by default — your data lives on your device, with zero forced accounts, optional cloud sync, consent-based analytics, and Google Play Store compliance.</em>
</p>

<p align="center">
  <a href="https://nextjs.org/"><img alt="Next.js" src="https://img.shields.io/badge/Next.js-16-black?logo=next.js" /></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-blue?logo=typescript" /></a>
  <a href="https://tailwindcss.com/"><img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-3-38bdf8?logo=tailwindcss" /></a>
  <a href="https://ascendtonext.vercel.app/privacy"><img alt="AI Cascade" src="https://img.shields.io/badge/AI_Cascade-Groq_OpenRouter_Gemini-orange" /></a>
  <a href="https://web.dev/progressive-web-apps/"><img alt="PWA" src="https://img.shields.io/badge/PWA-Installable-purple" /></a>
  <a href="#automated-qa-testing"><img alt="Tests" src="https://img.shields.io/badge/Tests-2,622%20Passed-emerald" /></a>
  <a href="#license"><img alt="License" src="https://img.shields.io/badge/License-MIT-green" /></a>
</p>

---

## ⚡ The ASCEND Core Philosophy

Most fitness applications either force casual gym-goers into rigid competitive powerlifting equations or subject bodybuilding trainees to generic, unscientific checklists. ASCEND bridges the gap with a clean, evidence-based loop:

$$\text{OPEN ASCEND} \longrightarrow \text{KNOW WHAT TO DO TODAY} \longrightarrow \text{TRAIN} \longrightarrow \text{LOG EASILY} \longrightarrow \text{SEE WHAT HAPPENED} \longrightarrow \text{GET USEFUL FEEDBACK} \longrightarrow \text{KNOW WHAT TO DO NEXT}$$

* **For Hypertrophy & Muscle Building:** Autoregulates volume, tracks RPE/RIR to ensure close-to-failure mechanical tension without systemic burnout, optimizes rest intervals (90s–120s), and prescribes lean caloric surpluses (+250 kcal).
* **For Maximum Strength:** Implements heavy compound double progression, official DOTS powerlifting coefficients, 1RM strength standards (1–100 scale), 3–4 minute rest timers, and warmup ramp calculators.
* **For Fat Loss & Shredding:** Dynamically monitors calorie deficits in real time, elevates protein targets (2.2 g/kg) to protect lean body mass, and pairs fast-paced density workouts (60s–75s rest).
* **For Stamina & Conditioning:** Prioritizes high-carb glycogen fueling, higher repetition brackets (12–20 reps), and aerobic recovery pacing.
* **For General Fitness & Longevity:** Delivers sustainable, balanced movement patterns, joint-friendly stimulus-preserving substitutions, and full-spectrum daily habit tracking.

---

## 🚀 Key Highlights & Architectural Systems

### 🏋️ 1. Active Workout Engine & In-Gym Ergonomics
* **One Screen, One Decision:** The Train tab immediately highlights today's workout, target compound lift, and scheduled body parts with a prominent single-action CTA.
* **Weekly Schedule & Muscle Customizer (Mon–Sun):** Trainees choose which days they train, which are rest days, and target muscle groups (`Chest`, `Back`, `Legs`, `Shoulders`, `Arms`, `Core`). Includes 1-tap presets for 3-Day Full Body, 4-Day Upper/Lower, 5-Day Split, and 6-Day PPL.
* **Tucked-Away Catalog:** Once a plan is chosen or created, split templates and AI suggestions neatly collapse into an expandable drawer, removing visual clutter.
* **Dual Athlete Modes (🌱 Beginner vs ⚡ Advanced):**
  * *Beginner Mode:* Shows weight, reps, and a checkmark. Hides complex RPE, plates, and voice tools for an effortless first-time gym experience.
  * *Advanced Mode:* Unlocks per-set RPE/RIR autoregulation, bar plate loaders, warm-up sets, and voice dictation.
* **Session Recovery Auto-Save:** Active drafts persist automatically in local storage on every keystroke. Never lose a session to browser refreshes or dead phone batteries.
* **Goal-Adaptive Rest Timers:** Automatic rest timer presets calibrated to your goal:
  * Strength: 180s–240s
  * Hypertrophy: 90s–120s
  * Fat Loss / Stamina: 60s–75s
  * Includes manual ±15s steppers, background audio chimes, and haptic vibration feedback.
* **Barbell Plate Calculator & Warmup Ramp:** 1-tap plate breakdown for 20kg/15kg bars with an automated **5-Stage Warm-Up Ramp**.
* **Automatic PR Detection:** Computes Epley 1RM across every completed set and instantly flags new personal bests with celebratory badges.

### 🧠 2. Autoregulation, Fatigue & Progression Analytics
* **RPE & RIR Integration:** Every set card displays effort level with intuitive color-coded badges and calculated Reps In Reserve (`RIR = 10 - RPE`).
* **Within-Session Effort Drift:** Tracks fatigue progression across sets (e.g. `Avg @8.2 RPE • +0.5 drift`). Detects when sets spike above RPE 9.5 or drop reps under accumulated fatigue.
* **Dual-Mode Progress Charting:** Toggle seamlessly between **1RM Progression** and **Volume & Fatigue**:
  * Visualizes session tonnage ($Volume = \text{Sets} \times \text{Reps} \times \text{Weight}$).
  * Color-codes data points by fatigue intensity: green for reserve, gold for target working zone, amber for fatigue spikes.
* **Plain-English Progression Advice:** Explains *why* a weight increase or deload is recommended (e.g. *"Target reached with 2 reps in reserve. Increase load by +2.5 kg next session"*).

### 🏆 3. Scientific Strength Standards & DOTS Calculation
* **Validated 1-Rep Max Math:** Uses the established **Epley Formula**:
  $$\text{1RM} = \text{Weight} \times \left(1 + \frac{\text{Reps}}{30}\right) \quad (\text{if Reps} > 1)$$
* **Smooth 1–100 Level Calibration:** Calibrates 30+ lifts against bodyweight ratios with gender multipliers and continuous interpolation (no arbitrary step buckets).
* **Official DOTS Powerlifting Polynomials:** Equalizes strength across weight classes for Squat, Bench, and Deadlift.
* **Interactive Progression Modal:** Displays remaining kilograms/pounds required to reach the next level tier (`Foundation` → `Trained` → `Skilled` → `Advanced` → `Elite` → `Master` → `Grandmaster`).

### 🔄 4. Constraint & Equipment Adaptation Engine
* **Gym Rush & Crowded Gym Solvers:** 1-tap stimulus-preserving exercise swaps replace occupied equipment while preserving identical biomechanical muscle recruitment (e.g., Barbell Bench Press $\rightarrow$ Dumbbell Flat Press with automatic weight recalibration; Lat Pulldown $\rightarrow$ Bodyweight Pull-ups).
* **Time Crunch Adaptations:** When you only have 20–30 minutes, ASCEND trims accessory fluff, caps compound working sets to 3, and recalibrates rest intervals.

### 🎙️ 5. Hands-Free Hinglish Voice Logger
* **Natural In-Gym Dictation:** Speak sets hands-free between heavy breaths:
  * *"Bench press 80 kg 5 reps rpe 8"*
  * *"Squat 100 char rpe saat"* (Hinglish numbers supported)
  * *"Deadlift 120 paanch rpe aath"*
* Speech recognition uses the device's speech service (on Android usually Google's speech service, which may process audio on Google's servers unless an offline language pack handles it; browser speech recognition on web may likewise use the browser provider's servers — the plugin exposes no on-device/offline option). ASCEND never stores audio; the resulting transcript is parsed by the AI provider cascade (Groq → OpenRouter → Google Gemini) to extract exercise, weight, reps, and RPE.

### 🥗 6. Precision Nutrition & Macro Tracking
* **Calibrated Macronutrient Alignment:** Balanced calculation between calories and macronutrients:
  $$\text{Calories} = (4 \times \text{Protein}) + (4 \times \text{Carbs}) + (9 \times \text{Fat})$$
* **Goal-Adaptive Macro Engine:** Uses Mifflin-St Jeor BMR and resistance training activity multipliers to generate evidence-based macro splits:
  * **Build Muscle:** Lean growth surplus (+250 kcal, 1.8 g/kg protein).
  * **Lose Fat:** Moderate deficit (-450 kcal, 2.2 g/kg protein to preserve lean body mass).
  * **Get Stronger:** Performance surplus (+150 kcal, high complex carbohydrates).
  * **Stamina:** High-glycogen energy balance.
* **Real-Time Goal Pacing Bar:** Live monitoring on the Nutrition dashboard showing remaining deficit preservation or surplus progress.
* **Offline Staples & Scanners:** 500+ offline food database with instant 1-tap logging, live barcode scanning (Open Food Facts), and optional AI meal photo scanning via the vision provider cascade.
* **India-First Food Logging:** Curated Indian dishes with IFCT-consistent values are logged the way India eats — katori, roti and plate units with gram equivalents, a visible recipe assumption on every dish ("assumes 1 tsp ghee tadka"), a one-tap ghee/oil correction (None / 1 tsp / 1 tbsp / 2 tbsp) applied with real fat math in both the meal builder and photo-scan review, household recipe learning ("Save as my version" — your family's dal tops search results), a vegetarian protein coach, whole-day lighter-dinner adaptation, and per-day fasting/festival target patterns.

### 📱 7. Offline Gym Resilience & PWA Architecture
* **PWA Service Worker (`/sw.js`):** Employs **Stale-While-Revalidate** for static bundles and **Network-First with Cache Fallback** for navigation. Works reliably in underground basement gyms with zero cellular signal.
* **Live Gym Mode Indicator:** Surfaces an ambient status notification whenever the device goes offline:
  > `⚡ Offline Gym Mode Active • All workouts, PRs, and meals are safely saved locally`

---

## 🏛️ Google Play Store Compliance

ASCEND is engineered to meet all guidelines for mobile app store publication:

### 1. Google Play Generative AI Policy
* **In-App Reporting Mechanism:** All AI coaching responses, workout adjustments, and insights include a conspicuous **Flag/Report** button (`ReportAIModal.tsx`) allowing users to report objectionable, unsafe, or inaccurate content without leaving the app.
* **Medical Advice Prohibition:** Embedded system guardrails in the AI provider routes strictly forbid clinical diagnosis, injury treatment, prescription drugs, or extreme starvation diets.
* **Explicit Disclosures:** AI and offline content is labelled by its actual source. Deterministic on-device results carry offline provenance (an `offline_heuristic` source tag and "Local Coach" badging), so a user can always tell whether a local rule or a cloud AI model produced what they are reading. AI features are optional assistants — not medical advice (see the in-app Disclaimer).

### 2. Google Play Health Apps Policy
* **Conspicuous Non-Medical Disclosures:** Clear medical disclaimers (`/disclaimer`) and in-app banners state that ASCEND is for informational/tracking purposes only.
* **Emergency Medical Notice:** Advises users to cease exercise and contact emergency services (911/112) immediately in case of acute chest pain, dizziness, or shortness of breath.
* **PAR-Q Readiness:** Physical Activity Readiness Questionnaire (PAR-Q) guidance is published in the in-app Medical & Safety Disclaimer.

### 3. Data Safety Form Answers (Google Play Console)
| Data Category | Data Type | Collected? | Stored Where? | Shared with 3rd Parties? |
|---|---|---|---|---|
| **Personal Info** | Name, email, gender, height, diet preference, goals, date of birth, avatar photo | Optional (Cloud Sync only) | Private Supabase PostgreSQL (RLS) | No — name/email/DOB are never sent to AI providers |
| **Health & Fitness** | Workouts, PRs, bodyweight, measurements, nutrition, coach plans, and the 18 synced app-state slices (macro goals, weekly schedule, water/creatine/gym logs, XP, streak, monthly + friend challenges incl. entered names/scores, run-program enrollment, daily check-ins, custom + favourite foods, PR targets, training profile incl. injuries/limitations, weekly reviews, selected goals, coach readiness/stall state) plus deletion markers | Yes (user-entered) | 100% on-device (`localStorage`) in Guest Mode; private Supabase in Cloud Mode | Training context (gender, bodyweight, workouts, PRs, meals summary, injuries, pain episodes, check-in notes, form-check summaries — never video; minor flag for under-18s) is shared with AI providers (Groq → OpenRouter → Google Gemini; some OpenRouter models are free-tier and may retain submitted content) only when the user invokes AI features. Form Coach video is analyzed on-device and never uploaded; first use downloads the ~28 MB analysis model from ASCEND servers |
| **Device Identifiers** | Web Push subscription token & keys; analytics client ID / IP (opt-in diagnostics only) | Optional (Reminder Center / consent) | Supabase `push_subscriptions` (push delivery only); GA4/Sentry/Vercel after opt-in | Push service for delivery; Google/Vercel/Sentry for opt-in analytics/diagnostics. QStash scheduling receives no personal data |
| **Photos & Videos** | Meal photos; profile avatar; progress photos | Meal photos optional (on-demand); avatar optional (Cloud Sync); progress photos never collected | Meal photos ephemeral in-memory, not stored; avatar in Supabase profile; progress photos device-only | Meal photos to the AI vision cascade (Groq → OpenRouter free-tier → Google Gemini) if user scans a meal |
| **Audio Files** | Voice dictation | Optional (on-demand) | Audio never stored by ASCEND; transcribed by the device speech service (Android: usually Google's, may process audio server-side; web: browser provider) | Audio to the speech service for transcription; transcript text to the AI provider cascade |
| **App Activity** | Feedback messages + device diagnostics; AI chat messages; AI content reports | Optional (user-submitted) | Supabase; feedback/reports emailed to support via Resend when configured | Chat text to AI providers; feedback via Resend |
| **App Performance** | Usage analytics, crash logs | Optional (opt-in GA4 / Vercel Analytics / Sentry; nothing loads before consent) | Provider dashboards | Google (GA4), Vercel, Sentry — processing only, no sales, no ads |

### 4. Account & User Data Deletion (Play Store Mandatory)
* **In-App Account Deletion:** Trainees can erase their account and all synchronized cloud data (all user tables purged, plus feedback records and the auth user) at any time via **Settings $\rightarrow$ Account & Privacy $\rightarrow$ "Delete My Account"**. The local wipe removes every `ascend_*` app-data key, `sb-*` sign-in tokens, session copies, and ASCEND's app caches; it deliberately keeps only non-personal device settings — theme choice, backend connection config (`ascend_supabase_url`/`ascend_supabase_anon_key`), the logged-out latch (`ascend_logged_out`), the purge marker (`ascend_purge_at`), and the tab-leader record (`ascend_tab_leader`). Other sites'/apps' storage is untouched.
* **External Web Deletion Portal:** In strict compliance with Google Play Data Safety policies, users can request account and data deletion without reinstalling the app via [`/delete-account`](https://ascendtonext.vercel.app/delete-account).
* **Guest Local Wiping:** Guest users can instantly wipe ASCEND's on-device app data via **Settings $\rightarrow$ Data Vault $\rightarrow$ "Wipe All Data"** — same scope as above: all `ascend_*` app-data keys and app caches go; theme, backend connection config, logged-out latch, purge marker, and tab-leader record are kept (none contains profile/health data).
* **Deletion & Retention:** Deleting your account erases your data from ASCEND's cloud databases and authentication directory right away; manual deletion requests are completed within 30 days. AI providers may retain request logs for up to 30 days under their own policies (see Terms §4 / Privacy Policy) — ASCEND keeps no copy.
* **Support Contact:** Trainees can contact `ascendfitnessapp.help@gmail.com` for privacy questions or manual verification.

### 5. Hardware Permissions
* **Camera:** Used strictly for barcode scanning (Open Food Facts) and meal photo capture. Video streams are analyzed in real-time and never recorded.
* **Microphone:** Used strictly for speech-to-text workout dictation. Transcription uses the device's speech recognition service (on Android usually Google's speech service; in a web browser, the browser's Web Speech API), which may process audio on that provider's servers. ASCEND never stores raw audio; only the transcript text is sent to the AI provider cascade for parsing.
* **Notifications:** Reminder delivery is platform-split — web push (VAPID) in browsers/PWA, and on-device **local notifications** (`@capacitor/local-notifications`) inside the Android app, where web push cannot reach the closed WebView. Local reminders are scheduled from the same preference model and fire even with the app closed.

### 6. Age & Child Safety
* Formally declared as suitable for users aged **13 and older** (COPPA & GDPR-K compliant).

---

## 🔒 Privacy, Security & Data Ownership

* **Local-First Default:** All workouts, PRs, nutrition history, and settings are stored locally in browser `localStorage` by default (Guest Mode).
* **Encrypted Cloud Sync (Optional):** Trainees can securely sign in with Google or email & password to back up their data to a private Supabase database protected by Row Level Security (RLS).
* **Zero Advertising Monetization:** No ad networks, no tracking pixels, no selling of user training or health data.
* **Data Vault (Backup & Restore):** 1-tap export of your complete athletic history to a standardized `.json` backup file with instant restoration.

---

## 🛠 Tech Stack

| Layer | Technology |
|---|---|
| **Framework** | [Next.js 16](https://nextjs.org/) (App Router, React 19) |
| **Language** | [TypeScript 5](https://www.typescriptlang.org/) |
| **Styling** | [Tailwind CSS 3](https://tailwindcss.com/) with custom design tokens |
| **State Management** | [Zustand](https://zustand-demo.pmnd.rs/) with localStorage persistence & migration |
| **Cloud & Auth** | [Supabase](https://supabase.com/) (PostgreSQL with RLS, Google OAuth, Web Push) |
| **Data Visualization** | [Recharts](https://recharts.org/) (Custom Volume Load & Fatigue charts) |
| **Athletic AI** | Provider cascade — Groq → OpenRouter → Google Gemini (text); vision provider cascade for meal scans (see Privacy Policy) |
| **Barcode Scanning** | [@zxing/browser](https://github.com/zxing-js/browser) + [Open Food Facts](https://world.openfoodfacts.org/) |
| **Icons** | [Lucide React](https://lucide.dev/) |
| **Offline Caching** | Native PWA Service Worker (`CacheStorage` API) + Web Push notifications |
| **Testing** | [Vitest](https://vitest.dev/) (2,622 unit & integration tests; 20 further security-integration tests require a local Docker database) |

---

## 🧪 Automated QA Testing

ASCEND enforces a strict multi-tier verification gate across all mathematical models, strength coefficients, autoregulation drift calculations, back navigation, account deletion, and UI builds:

```bash
# 1. Type check (0 errors)
npx tsc --noEmit

# 2. Lint check (0 errors)
npm run lint

# 3. Full Automated Test Suite (229 test files, 2,622 passed tests; 20 Docker-gated security tests need a local DB)
npm test

# 4. Production Next.js Build
npm run build
```

---

## 💻 Getting Started

### Prerequisites
* [Node.js](https://nodejs.org/) 18.17 or later
* npm, yarn, or pnpm

### 1. Clone the repository
```bash
git clone https://github.com/1shivam3/ascend.git
cd ascend
```

### 2. Install dependencies
```bash
npm install
```

### 3. Run development server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

### 4. Build for production
```bash
npm run build
npm run start
```

---

## 📱 Mobile & PWA Installation

* **Chrome (Android):** Tap the menu icon $\rightarrow$ **"Install App"** or **"Add to Home Screen"**. Runs fullscreen with zero browser chrome and instant offline launch.
* **Safari (iOS):** Tap the Share button $\rightarrow$ **"Add to Home Screen"**.
* **Native APK / AAB (Capacitor for Google Play Store):**
  ```bash
  npm install @capacitor/core @capacitor/cli @capacitor/android
  npx cap init Ascend com.ascend.training
  npm run build
  npx cap add android
  npx cap open android
  ```
  In Android Studio: Build $\rightarrow$ Generate Signed Bundle / APK $\rightarrow$ Android App Bundle (`.aab`) for Google Play Console upload.

---

## ⚖️ License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for more information.

Copyright (c) 2024–2026 **Shivam Kumar**.
