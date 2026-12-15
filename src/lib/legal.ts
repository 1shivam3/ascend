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
export const LEGAL_LAST_UPDATED = 'December 15, 2026';

/** Policy document version — bump together with LEGAL_LAST_UPDATED on changes.
 * 2.16 (2026-12-15, Batch 15 P3-G1/P3-M2): voice-logger audio may go
 * to the device speech service (Google/browser) — the previous
 * on-device claim was false; export now includes coach-chat +
 * Form Coach local data. Material copy change, hence the bump. */
export const LEGAL_VERSION = '2.16';
