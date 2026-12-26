/**
 * ASCEND legal constants.
 *
 * SUPPORT_EMAIL is the single source of truth for the contact address used
 * across the privacy policy, terms of service, and deletion flows.
 *
 * IMPORTANT: this must match the support/contact email entered in the
 * Google Play Console "Store presence → App content → Developer contact"
 * form, or policy pages and Play listings will disagree during review.
 */
export const SUPPORT_EMAIL = 'ascendfitnessapp.help@gmail.com';

/** Last-updated line rendered on the legal pages. */
export const LEGAL_LAST_UPDATED = 'December 26, 2026';

/** Policy document version — bump together with LEGAL_LAST_UPDATED on changes.
 * 2.16 (2026-12-15, Batch 15 P3-G1/P3-M2): voice-logger audio may go
 * to the device speech service (Google/browser) — the previous
 * on-device claim was false; export now includes coach-chat +
 * Form Coach local data. Material copy change, hence the bump.
 * 2.17 (2026-12-15, Batch 16c P3-G4): feedback identity sentence
 * corrected to match the server (signed-in: account email/profile
 * name attached; guest: anonymous, typed name/email not stored);
 * Vercel Analytics scoped web-only (does not run in Android app).
 * 2.18 (2026-12-26, reel-audit gaps): Vercel Speed Insights added
 * beside Analytics — same consent gate, web-only, disclosed in
 * /privacy §4 + consent copy; banner body rewritten for this
 * change. New processor disclosure, hence the bump. */
export const LEGAL_VERSION = '2.18';

/**
 * P3-G4: href for a legal page from in-app Settings. On web the
 * API base is '' and the relative path opens same-origin in a new
 * tab. In the bundled native shell a relative target="_blank"
 * href resolves against https://localhost and its WebView
 * behaviour is unverified (may be a dead link — Play requires a
 * working in-app privacy link), so native builds (which bake
 * NEXT_PUBLIC_API_BASE_URL to the production origin) link to the
 * absolute production URL instead, which the WebView hands to
 * the system browser. Device verification still owed.
 */
export function legalPageHref(path: string, apiBaseUrl: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${apiBaseUrl.replace(/\/+$/, '')}${cleanPath}`;
}
