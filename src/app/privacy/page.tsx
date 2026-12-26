import Link from 'next/link';
import LegalLangSync from '@/components/LegalLangSync';
import LegalHindiSummary from '@/components/LegalHindiSummary';
import {
  Dumbbell,
  ArrowLeft,
  ShieldCheck,
  Lock,
  HardDrive,
  AlertTriangle,
  FileText,
  Sparkles,
  Camera,
  Mic,
  Barcode,
  Trash2,
  Users
} from 'lucide-react';
import type { Metadata } from 'next';
import { SUPPORT_EMAIL, LEGAL_LAST_UPDATED, LEGAL_VERSION } from '@/lib/legal';

export const metadata: Metadata = {
  title: 'Privacy Policy | ASCEND',
  description: 'ASCEND Powerlifting & Fitness WebApp Privacy Policy. Local-first storage on your device with optional account sync, transparent AI disclosures, Google Play Data Safety compliance, and user data deletion.',
};

export default function PrivacyPage() {
  return (
    <main id="main-content" className="min-h-screen bg-bg-primary text-text-primary px-4 py-8 max-w-xl mx-auto space-y-6">
      <LegalLangSync />
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border/60 pb-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 group transition-transform active:scale-95"
        >
          <div className="w-8 h-8 rounded-lg bg-bg-secondary border border-border flex items-center justify-center text-accent">
            <Dumbbell className="w-4 h-4" />
          </div>
          <span className="text-lg font-black tracking-tight font-mono text-text-primary group-hover:text-accent-text transition-colors">
            ASCEND
          </span>
        </Link>

        <Link
          href="/"
          className="btn-secondary py-1.5 px-3 text-xs font-mono flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Dashboard</span>
        </Link>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-400">
          <ShieldCheck className="w-6 h-6" />
          <h1 className="text-xl sm:text-2xl font-black font-mono tracking-tight">
            PRIVACY POLICY
          </h1>
        </div>
        <p className="text-xs text-text-muted">
          Last Updated: {LEGAL_LAST_UPDATED} • Version {LEGAL_VERSION} • Global &amp; Google Play Store Compliant
        </p>
      </div>

      <LegalHindiSummary summary="ASCEND आपका वर्कआउट, खाना और शरीर का डेटा मुख्य रूप से आपके फ़ोन पर रखता है। खाता बनाने पर यह डेटा सिंक के लिए हमारे सर्वर पर जाता है। AI सुविधाओं का उपयोग करने पर संबंधित जानकारी AI सेवा प्रदाताओं को भेजी जाती है। हम आपका डेटा बेचते नहीं हैं। आप ऐप या वेब से अपना खाता और डेटा कभी भी हटा सकते हैं।" />

      {/* Guarantee Card */}
      <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/40 text-emerald-900 dark:border-emerald-500/20 dark:text-emerald-200/90 text-sm space-y-1.5">
        <div className="flex items-center gap-2 font-bold text-sm">
          <Lock className="w-4 h-4" />
          <span>Local-First Default &amp; Transparent Cloud Privacy</span>
        </div>
        <p className="opacity-90 leading-relaxed">
          ASCEND is engineered with privacy as a foundational principle. By default, ASCEND operates in <strong>Guest Mode (100% local-first)</strong>: your logs stay on this device and nothing is synced to a cloud account. For trainees who choose to link a cloud account or enable push reminders, your data is protected with strict Row Level Security (RLS), zero advertising monetization, and account deletion that erases your cloud data from our systems right away (third-party AI provider logs may be kept for up to 30 days, as Section 2 explains).
        </p>
      </div>

      {/* Sections */}
      <div className="space-y-6 text-sm text-text-secondary leading-relaxed">
        {/* Section 1 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <HardDrive className="w-4 h-4 text-accent" />
            1. Information Storage: Guest Mode vs. Optional Cloud Account
          </h2>
          <p>
            ASCEND gives athletes full control over how and where their training data is stored:
          </p>
          <ul className="list-disc list-inside space-y-1.5 pl-2">
            <li><strong>Guest Mode (Default &amp; On-Device):</strong> All application data is stored locally in client-side Web Storage (<code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">localStorage</code> under the <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">ascend_store</code> key). This includes your date of birth, which is used on-device for age checks and targets. In Guest Mode, no workout records, PRs, or nutritional entries are synced to any remote server — the only network traffic is for optional features you explicitly invoke (AI analysis, Section 2; barcode lookup, Section 3; diagnostics you opt into, Section 4; and the one-time Form Coach analysis-model download described below).</li>
            <li><strong>Optional Cloud Sync (Google or Email &amp; Password via Supabase):</strong> If you choose to sign in to protect your data across device changes, your profile (name, gender, bodyweight, height, goals, diet preference, date of birth, and profile avatar photo if you set one), PRs, workouts, planned routines, meals, body metrics and measurements, custom barcodes, and coach plans are backed up to a private, encrypted Supabase PostgreSQL database. The backup also includes one app-state document containing exactly these 18 items: macro goals; your weekly training schedule; water logs; creatine logs; gym-attendance logs; XP state; streak state; monthly challenges; friend challenges (including the creator and participant names and scores entered for them); Couch to 5K run-program enrollment; daily check-ins (sleep, soreness, and energy ratings); custom foods; favourite foods; PR targets; your training profile (goal, experience level, days per week, session length, equipment, activity level, preferred split, disliked exercises, injuries or limitations you entered, and coaching style); weekly reviews; your selected goals; and coach state (readiness-score history, dismissed check-ins, stall flags, deload suggestions, and calorie-adjustment decisions). Alongside them sync deletion markers — record identifiers with deletion timestamps — so records you delete on one device stay deleted on your others. Every table is guarded by strict Row Level Security (RLS) policies enforcing that only your authenticated user ID can read or modify your records.</li>
            <li><strong>Optional Push Notifications (Reminder Center):</strong> If you explicitly opt in to reminders (hydration, meal timing, workout notifications), your device web push subscription token (<code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">endpoint</code>, <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">p256dh</code>, <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">auth</code>) and reminder schedules are stored strictly to deliver your chosen alerts. Reminder dispatch is triggered on schedule through Upstash QStash, which receives no personal data — your push endpoint is read from our database at dispatch time and used only to deliver alerts via your browser&apos;s push service. You can modify preferences or unsubscribe at any time.</li>
            <li><strong>Progress Photos (Device-Only):</strong> Photos you add in Progress are stored only in this device&apos;s local storage (key <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">ascend_progress_photos_v1</code>, up to 24 photos). They are never uploaded, never synced to the cloud, and are deleted when you delete the photo or wipe app data. The only way a progress photo leaves this device is inside a backup file you choose to export yourself from the Data Vault.</li>
            <li><strong>Form Coach Video (Device-Only):</strong> Videos you pick for form analysis are processed entirely on this device — the video is never uploaded or transmitted anywhere. The measured results (rep counts, joint angles, tempo, and observation titles) are kept in this device&apos;s local storage, with two exceptions: if you use AI coach chat, summary lines from your recent form checks are included in the training context sent to the AI providers (Section 2), and a one-line form-check summary may appear in your weekly review, which syncs to the cloud if you are signed in (see Optional Cloud Sync above). On first use, Form Coach downloads its analysis model (about 28 MB) from ASCEND&apos;s servers — in the Android app from our production website, on the web from the same site — so first use needs a network connection; no video or results are sent with that download.</li>
            <li><strong>Feedback Messages:</strong> If you send feedback from inside the app, your message, together with — if you are signed in — your account email and profile name (attached by our server from your verified session and profile so we can reply; an email typed into the form is ignored, never stored), or anonymously if you are a guest (no name or email is stored for guest feedback), and basic device diagnostics (operating system, browser, screen size, device type, app version, page, and timestamp) to help us reproduce issues, is stored in our Supabase database so we can respond. When email forwarding is configured on the server, a copy is also emailed to our support inbox via Resend (transactional email provider). AI content reports you submit with the in-app flag button are sent through the same pipeline (reason, your optional details, and an excerpt of the reported output).</li>
            <li><strong>Share Links &amp; Challenge Codes:</strong> Share links and challenge codes you generate contain the plan or progress data (and the name you enter) encoded in the link itself; anyone with the link can read it, and generating a link sends no copy to ASCEND. If you are signed in, however, your friend-challenge records (names and scores included) sync to the cloud as part of Optional Cloud Sync above.</li>
            <li><strong>Security &amp; Abuse Prevention:</strong> Our servers process your IP address to rate-limit requests. Rate-limit counters keyed by IP address (or a one-way hash of it, for guest AI quotas) are stored in our database and expire with their counting window.</li>
          </ul>
          <p className="text-amber-800 dark:text-amber-300/80 pt-1">
            <strong>Important Notice for Guest Mode:</strong> If you remain in Guest Mode without a cloud account or exported backup file, clearing your browser history, site data, or cache will permanently erase your data. Regular exports via the <em>Data Vault</em> are strongly advised.
          </p>
        </section>

        {/* Section 2: AI & Cloud Services */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-accent" />
            2. Generative Athletic Intelligence &amp; Data Handling (Groq, OpenRouter, Google Gemini)
          </h2>
          <p>
            ASCEND includes optional athletic utilities powered by privacy-hardened machine learning providers (such as the Autoregulated Coach, Meal Photo Estimator, Natural Language Voice Logger, and Exercise Substitutions):
          </p>
          <ul className="list-disc list-inside space-y-1.5 pl-2">
            <li><strong>Multi-Provider Fallback Chain:</strong> AI requests are attempted in order — Groq Cloud (LPU inference), then OpenRouter, then Google Gemini — and stop at the first successful response. Meal photos follow the same chain: they are processed by Groq first, and only if Groq is unavailable do they fall back to free-tier vision models served via OpenRouter, as described in the next two points.</li>
            <li><strong>Free-Tier Text Models &amp; Data Use:</strong> Some text models in the fallback chain (served via OpenRouter) are free-tier services. When one of them handles your request, the text you submit — for example a coach-chat message together with the training context it needs (recent workouts, personal records, meals, bodyweight, your check-in notes, and form-check summaries if you have them) — may be retained by that provider and used to operate, improve, or train its models, under the provider&apos;s own terms and privacy policy. Commercial-tier providers in the chain (Groq, Google Gemini) do not train on API data. Meal photos are handled under the separate photo rule below. Do not type sensitive personal information into AI chat features.</li>
            <li><strong>Meal Photo Handling &amp; Provider Data Retention:</strong> When using the optional meal photo scanner, meal images are transmitted in-memory over encrypted TLS to Groq first. If Groq is unavailable, the photo is sent via OpenRouter to a free-tier vision model, and only then to Google Gemini; free-tier hosts may retain submitted images and use them to operate, improve, or train their models under their own terms, and ASCEND sends a no-data-collection instruction with every such request. ASCEND does not permanently store meal photos on its servers. Commercial API providers retain operational logs for temporary security and abuse detection windows (typically up to 30 days pursuant to standard commercial API terms), and do not train models on API customer data on commercial developer tiers.</li>
            <li><strong>Voice Logging — How Speech Recognition Works:</strong> The hands-free voice logger uses your device&apos;s speech recognition service (on Android, the system recognizer — usually Google&apos;s speech service; in a web browser, the browser&apos;s Web Speech API). Depending on your device and whether an offline language pack is installed, your audio may be sent to that speech service&apos;s servers (for example Google&apos;s) to produce the transcript — ASCEND cannot guarantee on-device transcription. ASCEND itself never stores raw audio recordings; only the resulting text transcript is sent to the AI provider chain described above to extract exercise, weight, and reps.</li>
            <li><strong>100% On-Device Offline Manual Entry:</strong> AI meal scanning is completely optional. Trainees can log foods manually using ASCEND&apos;s built-in on-device food database and offline estimation engine, which operates 100% locally with zero network transmission.</li>
            <li><strong>Opt-In and On-Demand:</strong> Network requests to AI endpoints are executed <em>only</em> when you explicitly initiate an analysis. No background scraping or automated image transmission ever occurs.</li>
            <li><strong>No Direct Identifiers Transmitted:</strong> We never transmit your name, email address, contact details, date of birth, or device identifiers to AI providers. What is sent is the training context the feature needs: for coach features that includes your gender, bodyweight, goal and experience level, recent workouts, personal records, meals summary, limitations or injuries you entered, pain episodes, check-in notes, and — if you have used Form Coach — summary lines from your recent form checks (exercise, date, valid rep counts, joint-angle ranges, tempo, and observation titles; never the video) — and, for users under 18, a flag that the athlete is a minor (never the exact age). For meal scanning it is the photo and any notes you type. Free-tier providers in the chain may retain this submitted content as described above, so do not type sensitive personal information into AI features.</li>
            <li><strong>Server-Side Key Management:</strong> All API credentials are managed exclusively on ASCEND backend servers via secure environment variables. Client-supplied API keys are never accepted or processed, preventing key injection attacks.</li>
            <li><strong>In-App Content Reporting:</strong> In strict compliance with Google Play Store AI Policies, ASCEND provides an integrated in-app reporting button (flag icon) next to AI outputs in coach chat, meal scanning, meal text parsing, barcode results, voice logging, and post-workout summaries. Users can immediately report unsafe, inaccurate, or offensive responses; the report (reason, optional details, and an excerpt of the output) is sent to the developer for safety review through the feedback pipeline described in Section 1, and a copy is kept on your device.</li>
          </ul>
        </section>

        {/* Section 3: Hardware Permissions */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <Barcode className="w-4 h-4 text-accent" />
            3. Device Hardware Permissions &amp; Third-Party Lookups
          </h2>
          <div className="space-y-2">
            <p>
              <strong>Camera Permission:</strong> Camera access is requested strictly when you activate the live barcode scanner or capture a meal photo. Camera video frames are processed in-memory in real time for barcode recognition or meal estimation; video feeds and photos are never recorded, surveilled, or permanently stored on any remote server.
            </p>
            <p>
              <strong>Microphone &amp; Speech-to-Text:</strong> Microphone access is used strictly for the hands-free voice workout logger. Transcription uses your device&apos;s speech recognition service (on Android, the system recognizer — usually Google&apos;s speech service; in a web browser, the browser&apos;s Web Speech API), which may process your audio on that provider&apos;s servers unless an offline language pack handles it on-device. ASCEND never stores raw audio recordings; only the transcript text is used to log exercise, reps, and weight, and that transcript is sent to the AI provider chain in Section 2 for parsing.
            </p>
            <p>
              <strong>Open Food Facts API:</strong> When scanning a food barcode, the app queries the public, open-source Open Food Facts database using the numeric barcode to retrieve nutritional information. These requests are anonymous and contain zero user identifiers.
            </p>
            <p>
              <strong>Haptics &amp; Audio:</strong> Vibration and audio chime capabilities are utilized strictly for the rest interval timer and in-app action confirmations.
            </p>
          </div>
        </section>

        {/* Section 4: Google Play Data Safety Form Disclosure */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-accent" />
            4. Google Play Store &amp; App Store Data Safety Declarations
          </h2>
          <div className="p-3 rounded-lg bg-bg-secondary border border-border/80 space-y-2">
            <p className="font-semibold text-text-primary">Summary of Data Practices for App Store Reviewers &amp; Trainees:</p>
            <div className="space-y-1.5">
              <p>• <strong>Personal Info (Optional):</strong> Name, email, gender, height, diet preference, goals, date of birth, and profile avatar photo (if you set one) are collected only when you explicitly sign in (Google, or email &amp; password) for cloud backup. Not collected in Guest Mode — in Guest Mode they stay on this device.</p>
              <p>• <strong>Health &amp; Fitness:</strong> Workout logs, personal records, bodyweight, body measurements and body-fat percentage, nutrition, custom barcodes, coach plans, and the 18 app-state items listed in Section 1 — macro goals; weekly training schedule; water, creatine, and gym-attendance logs; XP and streak state; monthly challenges; friend challenges (including entered names and scores); Couch to 5K run-program enrollment; daily check-ins; custom and favourite foods; PR targets; training profile (including injuries or limitations you entered); weekly reviews; selected goals; and coach state (readiness history, dismissed check-ins, stall flags, deload suggestions, calorie-adjustment decisions) — plus deletion markers (record identifiers with deletion timestamps). Stored 100% locally on-device in Guest Mode; synced over TLS to a private Supabase PostgreSQL database with Row Level Security in Cloud Mode. When you use AI features, the training context described in Section 2 (including form-check summaries, if you have them) is shared with the AI providers in the fallback chain (some free-tier, may retain submitted content).</p>
              <p>• <strong>Device &amp; Other Identifiers:</strong> Web Push subscription tokens (endpoint and cryptographic keys) are stored solely for delivering user-configured reminders when push notifications are enabled. If you opt in to diagnostics, analytics providers receive standard technical identifiers (a random analytics client ID, IP address, and browser/device type) — see Tracking &amp; Diagnostics below. IP addresses are also processed for rate limiting (Section 1).</p>
              <p>• <strong>Audio (Voice Logger, Optional):</strong> When you use hands-free voice logging, your voice audio is processed by your device&apos;s speech recognition service (on Android usually Google&apos;s speech service; on web, your browser provider&apos;s) and may be sent to that provider&apos;s servers for transcription, as described in Sections 2–3. ASCEND does not store the audio; the transcript text is shared with the AI provider chain for parsing.</p>
              <p>• <strong>Data Shared with Third Parties:</strong> None with advertisers, data brokers, or marketing networks. Third-party API communication is strictly user-initiated (Groq, OpenRouter, and Google Gemini for athletic coaching and meal analysis — some OpenRouter text models are free-tier and may retain submitted text, as disclosed in Section 2 — your device&apos;s speech recognition service for voice-logger transcription, Open Food Facts for barcode lookups, Web Push for reminders).</p>
              <p>• <strong>Tracking &amp; Diagnostics:</strong> Zero advertising tracking, zero cross-app tracking, zero marketing cookies. Diagnostics and usage analytics (Google Analytics 4 and Sentry error monitoring in the app and on the web; Vercel Analytics and Speed Insights on the web version only — they do not run in the Android app) load <em>only</em> if you explicitly opt in via the consent banner or Settings toggle. They receive standard technical identifiers (random analytics client ID, IP address, browser/device type) and sanitized app events — never workout, nutrition, or body data. If you do not opt in, none of these services load and nothing is collected.</p>
              <p>• <strong>Data Deletion:</strong> 1-tap wiping of ASCEND&apos;s on-device data, and cloud account deletion via in-app settings or the external deletion portal that erases ASCEND&apos;s own records right away (AI provider logs may persist for up to 30 days — see Section 2). Section 5 lists the few non-personal device settings a wipe keeps.</p>
            </div>
          </div>
        </section>

        {/* Section 5: Account & Data Deletion (Google Play Mandatory) */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <Trash2 className="w-4 h-4 text-danger" />
            5. User Data Deletion &amp; Account Eradication
          </h2>
          <div className="p-3 rounded-xl bg-danger/10 border border-danger/30 text-sm text-text-secondary space-y-2">
            <p>
              Google Play requires clear disclosure of how users can request or execute complete deletion of their account and data. In ASCEND:
            </p>
            <ul className="list-disc list-inside space-y-1.5 pl-1">
              <li><strong>Instant In-App Deletion:</strong> Open <em>Settings &rarr; Account &amp; Privacy &rarr; Delete My Account</em>. This immediately and permanently deletes your Supabase cloud account and all synchronized workout, PR, meal, and biometric records, and wipes ASCEND&apos;s data from this device (every <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">ascend_*</code> app-data key, <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">sb-*</code> sign-in tokens, session copies, and ASCEND&apos;s app caches), subject to the kept-settings list under Erasure Scope below. Storage belonging to other sites or apps is not touched.</li>
              <li><strong>External Web Deletion Portal:</strong> In compliance with Google Play Data Safety requirements, you can also initiate deletion without having the app installed via our dedicated <Link href="/delete-account" className="text-accent-text underline font-semibold">Account &amp; Data Deletion Request Page</Link>.</li>
              <li><strong>Erasure Scope:</strong> Wiping or requesting deletion erases your data from ASCEND&apos;s cloud databases and authentication directory immediately. A minimal deletion record (a one-way token identifier) is kept to prevent deletion-request replay; it is anonymized once deletion completes. On this device, a wipe (account deletion, or Data Vault &rarr; Wipe All Data) removes all of ASCEND&apos;s app data but deliberately keeps a few non-personal device settings so the app still works afterwards: your theme choice, the backend connection config, a logged-out flag that prevents a deleted session from silently resurrecting, a purge timestamp other open tabs use to converge on the wipe, and the tab-leader record. None of these kept settings contains workout, nutrition, body, or profile data.</li>
              <li><strong>Scope note:</strong> Logs held by third-party AI providers may be retained for up to 30 days under their own policies (see Section 2); ASCEND keeps no copy.</li>
              <li><strong>Manual Support Inquiries:</strong> Contact our privacy team at <a href={`mailto:${SUPPORT_EMAIL}`} className="text-accent-text underline">{SUPPORT_EMAIL}</a>.</li>
            </ul>
          </div>
        </section>

        {/* Section 6: Children's Privacy */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <Users className="w-4 h-4 text-accent" />
            6. Children&apos;s Privacy (COPPA &amp; GDPR-K)
          </h2>
          <p>
            ASCEND is designed for athletes and gym trainees aged 13 and older (or 16 and older in the European Economic Area). We do not knowingly collect, solicit, or maintain personal information from children under the age of 13. If you believe a child under 13 has provided data through the app, please delete the app&apos;s on-device data (Settings &rarr; Data Vault &rarr; Wipe All Data) or contact us to assist.
          </p>
        </section>

        {/* Section 7: Medical & Safety Notice */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-amber-800 dark:text-amber-400 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-800 dark:text-amber-400" />
            7. Health, Fitness &amp; Safety Notice
          </h2>
          <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/40 text-amber-900 dark:border-amber-500/20 dark:text-amber-200/90 text-sm space-y-1.5">
            <p>
              ASCEND is an analytical workout journal and mathematical strength calculator. It is NOT a medical device and does NOT provide medical advice, clinical diagnosis, or rehabilitation prescriptions. Resistance training carries inherent risks of injury. Always consult a licensed healthcare professional before beginning any physical exercise regimen.
            </p>
            <p>
              For complete details, please read our dedicated <Link href="/disclaimer" className="text-accent-text underline font-semibold">Medical &amp; Safety Disclaimer</Link>.
            </p>
          </div>
        </section>

        {/* Section 8: Data Retention & Your Rights */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-2">
            <FileText className="w-4 h-4 text-accent" />
            8. Data Retention &amp; Your Rights
          </h2>
          <div className="space-y-2">
            <p>
              <strong>Retention:</strong> Cloud data is kept only while your account exists — account deletion triggers immediate erasure from all of ASCEND&apos;s own databases and authentication records. Guest Mode data lives in your device&apos;s local storage until you clear site data, reset the app, or delete it yourself. AI provider request logs are retained by the providers only for their standard short abuse-detection windows (typically up to 30 days); ASCEND keeps no copy.
            </p>
            <p>
              <strong>Who operates ASCEND:</strong> ASCEND is operated by SHIVAM KUMAR (sole proprietorship), Samastipur, Bihar, India. Contact: <a href={`mailto:${SUPPORT_EMAIL}`} className="text-accent-text underline">{SUPPORT_EMAIL}</a>.</p>
            <p>
              <strong>Your rights:</strong> You can access and export your current local data at any time via Settings &rarr; Data Vault (JSON backup of your current profile, history, progress photos, custom barcodes, coach-chat history, Form Coach session summaries, and AI-report log). Archived Start-fresh generations are not in the backup file — they stay on this device and can be restored in the app (Settings &rarr; Restore archived history) or erased with the data wipe below. You can correct anything in the app itself, and delete your account and ASCEND&apos;s on-device data via Settings &rarr; Delete Account or the <Link href="/delete-account" className="text-accent-text underline font-semibold">Account &amp; Data Deletion Request Page</Link>. For access, rectification, portability, or erasure requests you cannot complete yourself, email <a href={`mailto:${SUPPORT_EMAIL}`} className="text-accent-text underline">{SUPPORT_EMAIL}</a> and we will act within 30 days.
            </p>
          </div>
        </section>
      </div>

      <div className="pt-4 border-t border-border/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
        <Link
          href="/terms"
          className="text-sm text-accent-text hover:underline"
        >
          View Terms of Service &rarr;
        </Link>
        <Link
          href="/"
          className="btn-primary inline-flex items-center justify-center gap-2 py-2 px-5 text-xs font-bold"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Dashboard</span>
        </Link>
      </div>
    </main>
  );
}
