# Security Policy

## Reporting a Vulnerability

We take the security and privacy of ASCEND and our users seriously. Because ASCEND operates on a **local-first default architecture**, user workout records, body metrics, and personal data remain strictly on-device in Guest Mode, or in PostgreSQL tables guarded by Row Level Security (RLS) when opted into Cloud Mode.

If you believe you have discovered a security vulnerability or privacy flaw (such as unexpected network telemetry, API key leakage, or unsafe dependencies), please report it responsibly:

- **Email:** Report details directly to [ascendfitnessapp.help@gmail.com](mailto:ascendfitnessapp.help@gmail.com)
- **GitHub:** Or open a private security advisory through the repository's **Security > Report a vulnerability** tab.

Please include:
1. Description of the issue and potential impact.
2. Steps or proof-of-concept to reproduce the behavior.
3. Relevant environment details (Browser, OS version, or Android runtime).

We will review reports promptly and publish patches to protect all users.

---

## Architecture & Data Safety Guidelines

- **On-Device Storage:** In Guest Mode, all workout sessions, personal records, body metrics, habit checks, and theme preferences reside solely in client-side `localStorage`.
- **API Key Confidentiality:** All AI provider API keys live exclusively in server environment variables. The client never accepts, stores, or transmits user-supplied API keys.
- **External Network Requests:** External requests are strictly limited to:
  - User-initiated AI calls through ASCEND's server routes to the provider fallback chain — Groq, then OpenRouter (some free-tier models, which may retain submitted content as disclosed in the Privacy Policy), then Google Gemini (coach chat, post-workout take, meal photo scan, meal/voice parsing). The user's name, email, date of birth, and device identifiers are never sent to AI providers.
  - Anonymous barcode lookups to the Open Food Facts public database (product data credited under ODbL in the app).
  - Optional user-authenticated Supabase cloud synchronization and account management.
  - Optional Web Push reminder delivery when explicitly enabled (dispatch triggered via Upstash QStash, which receives no personal data); Android reminders are scheduled on-device.
  - Feedback and AI content reports, stored in Supabase and emailed to the support inbox via Resend when configured.
  - Consent-gated diagnostics and usage analytics (Google Analytics 4, Vercel Analytics, Sentry) — nothing loads before explicit opt-in. Microsoft Clarity is not configured and its hosts are not allowlisted in the CSP.
  - App asset loading via standard web hosting (Vercel).
