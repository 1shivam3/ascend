import Link from 'next/link';
import LegalLangSync from '@/components/LegalLangSync';
import LegalHindiSummary from '@/components/LegalHindiSummary';
import { Dumbbell, ArrowLeft, Scale, Shield, AlertTriangle, FileText, CheckCircle2, Sparkles, HardDrive, Flag } from 'lucide-react';
import type { Metadata } from 'next';
import { SUPPORT_EMAIL, LEGAL_LAST_UPDATED, LEGAL_VERSION } from '@/lib/legal';

export const metadata: Metadata = {
  title: 'Terms of Service | ASCEND',
  description: 'ASCEND Powerlifting & Fitness WebApp Terms of Service and End-User Agreement. Medical disclaimers, local data ownership, AI feature terms, and limitations of liability.',
};

export default function TermsPage() {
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
        <div className="flex items-center gap-2 text-accent-text">
          <Scale className="w-6 h-6" />
          <h1 className="text-xl sm:text-2xl font-black font-mono tracking-tight">
            TERMS OF SERVICE
          </h1>
        </div>
        <p className="text-xs text-text-muted">
          Effective Date: {LEGAL_LAST_UPDATED} • Version {LEGAL_VERSION} • Global &amp; Play Store Agreement
        </p>
      </div>

      <LegalHindiSummary summary="ASCEND एक फिटनेस लॉगिंग ऐप है, चिकित्सा सलाह नहीं। ऐप का उपयोग अपने विवेक और ज़िम्मेदारी से करें। आपका डेटा आपका है। AI द्वारा दिए गए सुझाव सामान्य जानकारी हैं — दर्द या चोट होने पर व्यायाम रोकें और डॉक्टर से सलाह लें।" />

      {/* Summary Box */}
      <div className="p-4 rounded-xl bg-bg-secondary border border-border space-y-2 text-sm text-text-secondary">
        <span className="text-xs uppercase tracking-wider font-bold text-accent-text block">
          Key Takeaways
        </span>
        <ul className="space-y-1.5 text-sm">
          <li className="flex items-start gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
            <span>ASCEND is an analytical workout journal, NOT a doctor, physical therapist, or clinical dietitian.</span>
          </li>
          <li className="flex items-start gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
            <span>Heavy resistance training carries inherent risks of injury; you voluntarily assume all training risks.</span>
          </li>
          <li className="flex items-start gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
            <span>Your data is stored locally on your device by default. If you sign in, it also syncs to your private cloud account (see Section 3). In Guest Mode, you are responsible for maintaining your own backup files via the Data Vault.</span>
          </li>
          <li className="flex items-start gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
            <span>AI features are synthetic assistants with an integrated in-app reporting button for content review.</span>
          </li>
        </ul>
      </div>

      {/* Terms Content */}
      <div className="space-y-6 text-sm text-text-secondary leading-relaxed">
        {/* Section 1 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary">
            1. Acceptance of Terms &amp; Age Eligibility
          </h2>
          <p>
            By accessing or using the ASCEND application (&quot;ASCEND&quot;, &quot;Service&quot;, &quot;App&quot;), you confirm that you have read, understood, and agreed to be bound by these Terms of Service. If you do not agree, you must discontinue use immediately.
          </p>
          <p>
            You must be at least 13 years of age (or 16 years of age in jurisdictions subject to GDPR-K) to use this Service. If you are under 18, you may use ASCEND only with the active involvement and consent of a parent or legal guardian.
          </p>
        </section>

        {/* Section 2 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-amber-800 dark:text-amber-400 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-800 dark:text-amber-400" />
            2. Medical &amp; Physical Activity Assumption of Risk
          </h2>
          <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/40 text-amber-900 dark:border-amber-500/20 dark:text-amber-200/90 text-sm space-y-2">
            <p>
              <strong>WARNING:</strong> Weightlifting, powerlifting, and maximal strength attempts (such as 1-Rep Max squats, bench presses, and deadlifts) involve intrinsic physical hazards, including musculoskeletal strains, tears, joint injuries, drops, and acute cardiovascular strain.
            </p>
            <p>
              ASCEND provides mathematical estimations (e.g. Epley formula, DOTS coefficients, warm-up plate breakdowns) for informational and entertainment purposes only. ASCEND does not provide professional medical diagnosis, clinical treatment, or individualized medical coaching.
            </p>
            <p>
              You expressly agree that your participation in athletic activities tracked via ASCEND is voluntary, and you assume full responsibility for any risks, injuries, or damages that may arise. Always consult a physician before engaging in strenuous resistance programs.
            </p>
          </div>
        </section>

        {/* Section 3 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-1.5">
            <HardDrive className="w-4 h-4 text-accent" />
            3. Data Architecture, Backup &amp; Account Eradication
          </h2>
          <p>
            ASCEND operates on a local-first architecture. In Guest Mode, your personal records, body metrics, workouts, active drafts, and meals reside strictly within your device&apos;s browser memory (<code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">localStorage</code>). For athletes opting into Cloud Mode, records are synchronized with an encrypted Supabase database protected by Row Level Security.
          </p>
          <p>
            In Guest Mode, ASCEND cannot recover your data if you clear your browser history, reset your device, or delete web storage without a previously exported backup file. You are encouraged to download regular <code className="text-text-primary bg-bg-secondary px-1 py-0.5 rounded">.json</code> backups via the Data Vault or sign in for cloud sync. Users can delete their account and all associated cloud data at any time in Settings or via <Link href="/delete-account" className="text-accent-text underline">our deletion portal</Link>.
          </p>
        </section>

        {/* Section 4 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-accent" />
            4. Generative Athletic Intelligence, Reporting &amp; Conduct
          </h2>
          <p>
            ASCEND provides optional generative athletic utilities (Autoregulated Coach, Meal Photo Estimator, Natural Language Voice Logger) powered by AI providers — Groq, OpenRouter, and Google Gemini — via a server-side fallback chain. Output generated by AI is synthetic and probabilistic. ASCEND does not warrant the clinical accuracy of nutrition estimates or the fitness suitability of training splits. ASCEND&apos;s fitness and nutrition guidance is general educational information, not medical advice; see Section 2 and our <Link href="/disclaimer" className="text-accent-text underline">Medical &amp; Safety Disclaimer</Link>.
          </p>
          <p>
            Users agree NOT to use AI features to generate abusive, offensive, defamatory, or harmful content, or to attempt prompt injection attacks against the service.
          </p>
          <p>
            <strong>Free-Tier Models &amp; Your Data:</strong> Some models in the AI fallback chain are free-tier services (served via OpenRouter). When a free-tier model handles your request, its provider may retain the text you submitted and use it to operate, improve, or train its models, under that provider&apos;s own terms and privacy policy. Commercial-tier providers in the chain do not train on API data; meal photos go to Groq first, then to free-tier vision models via OpenRouter if Groq is unavailable, and only then to Google Gemini, as the Privacy Policy describes. Do not enter sensitive personal information into AI features. See our <Link href="/privacy" className="text-accent-text underline">Privacy Policy</Link> for exactly what is sent.
          </p>
          <p>
            <strong>In-App Reporting:</strong> If you receive any objectionable, unsafe, or inappropriate AI output, you must report it using the integrated in-app flag button. The report (reason, optional details, and an excerpt of the output) is sent to the developer for safety review in compliance with Google Play Store AI Policies, and a copy is kept on your device.
          </p>
        </section>

        {/* Section 5 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary">
            5. Intellectual Property &amp; Open Scientific Formulas
          </h2>
          <p>
            The ASCEND brand, user interface, software code, and styling are protected by copyright and intellectual property laws. Scientific formulas utilized within the app (including the Epley equation for 1RM estimation and the DOTS polynomial scoring formula for bodyweight normalization) remain open mathematical standards credited to their respective researchers and powerlifting federations.
          </p>
        </section>

        {/* Section 6 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary">
            6. Disclaimer of Warranties (&quot;As-Is&quot;)
          </h2>
          <p>
            ASCEND IS PROVIDED ON AN &quot;AS-IS&quot; AND &quot;AS-AVAILABLE&quot; BASIS WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS OR IMPLIED, INCLUDING FITNESS FOR A PARTICULAR PURPOSE, ACCURACY OF FORMULAS, OR UNINTERRUPTED AVAILABILITY.
          </p>
        </section>

        {/* Section 7 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary">
            7. Limitation of Liability
          </h2>
          <p>
            TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, IN NO EVENT SHALL ASCEND, ITS CREATORS, OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, PUNITIVE, OR CONSEQUENTIAL DAMAGES ARISING OUT OF YOUR USE OF THE APPLICATION, INCLUDING PHYSICAL INJURY, LOSS OF DATA, OR HARDWARE FAILURE.
          </p>
        </section>

        {/* Section 8 */}
        <section className="space-y-2">
          <h2 className="text-sm font-bold text-text-primary">
            8. Contact &amp; Updates to Terms
          </h2>
          <p>
            ASCEND is operated by SHIVAM KUMAR (sole proprietorship), Samastipur, Bihar, India. We reserve the right to modify these Terms of Service at any time; material changes are announced in the app with the new version number. Continued use of the application following any modifications signifies your acceptance of the updated terms. For legal inquiries, contact <a href={`mailto:${SUPPORT_EMAIL}`} className="text-accent-text underline">{SUPPORT_EMAIL}</a>.
          </p>
        </section>
      </div>

      {/* Navigation */}
      <div className="pt-4 border-t border-border/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-center sm:text-left">
        <Link
          href="/privacy"
          className="text-sm text-accent-text hover:underline"
        >
          View Privacy Policy &rarr;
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
