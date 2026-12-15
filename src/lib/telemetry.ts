/**
 * ASCEND Privacy & Telemetry Utilities
 * Manages environment-driven telemetry configuration and user consent gating.
 */

/**
 * §37: consent is an explicit tri-state — 'unasked' is a real
 * value, not a smuggled null. Stored representation (migration):
 * the localStorage key holds 'accepted' or 'declined' once the
 * user chooses; ABSENCE of the key is 'unasked'. Nothing on disk
 * changes for existing users — the reader maps absence/garbage
 * to 'unasked', so old stored values keep their meaning.
 */
export type TelemetryConsent = 'unasked' | 'accepted' | 'declined';

export const TELEMETRY_CONSENT_KEY = 'ascend_telemetry_consent';
export const TELEMETRY_CONSENT_EVENT = 'ascend_telemetry_consent_changed';

/**
 * Batch 8 (REL-5): header apiFetch attaches ONLY when consent is
 * accepted, so server-side error capture honors the same opt-in.
 */
export const DIAGNOSTICS_CONSENT_HEADER = 'x-ascend-diagnostics';

/**
 * Resolves Google Analytics 4 Measurement ID from environment only.
 * (2026-10-26 security review: the old dev fallback ID was a real
 * project identifier baked into the public repo — deleted. Dev builds
 * without NEXT_PUBLIC_GA_ID simply load no analytics, which is the
 * correct default: dev traffic must never pollute production data.)
 */
export function getGaMeasurementId(): string | undefined {
  return process.env.NEXT_PUBLIC_GA_ID?.trim() || undefined;
}

/**
 * Resolves Microsoft Clarity Project ID from environment only.
 * (Same as above: the dev fallback project ID is deleted.)
 */
export function getClarityProjectId(): string | undefined {
  const id = process.env.NEXT_PUBLIC_CLARITY_ID?.trim();
  if (!id || id === 'ywdt5rqnzv' || id === 'your_clarity_project_id' || id === 'placeholder') {
    return undefined;
  }
  return id;
}

/**
 * Resolves Sentry Browser CDN loader URL from environment only.
 * (Same as above: the dev fallback loader key is deleted.)
 */
export function getSentryLoaderUrl(): string | undefined {
  const customScriptUrl = process.env.NEXT_PUBLIC_SENTRY_SCRIPT_URL?.trim();
  if (customScriptUrl) return customScriptUrl;

  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim();
  if (dsn) {
    const match = dsn.match(/https:\/\/([a-f0-9]+)@/i);
    if (match && match[1]) {
      return `https://js.sentry-cdn.com/${match[1]}.min.js`;
    }
  }
  return undefined;
}

/**
 * Checks whether at least one telemetry provider is actively configured.
 */
export function hasConfiguredTelemetry(): boolean {
  return Boolean(getGaMeasurementId() || getClarityProjectId() || getSentryLoaderUrl());
}

/**
 * Returns the athlete's current telemetry consent status from localStorage.
 */
export function getTelemetryConsent(): TelemetryConsent {
  // Server / no storage: no choice has been recorded — 'unasked'.
  // Every consumer gates on 'accepted', so this can never enable
  // telemetry by accident.
  if (typeof window === 'undefined') return 'unasked';
  try {
    const val = window.localStorage.getItem(TELEMETRY_CONSENT_KEY);
    if (val === 'accepted' || val === 'declined') {
      return val;
    }
    return 'unasked';
  } catch {
    return 'unasked';
  }
}

/**
 * P3-M1 (Batch 15): true once loaded telemetry has been stopped in
 * this page session. Re-accepting afterwards cannot reliably
 * resurrect a closed Sentry client / removed loaders without a
 * reload, so Settings uses this to give honest toast copy.
 */
let telemetryStoppedThisSession = false;
export function wasTelemetryStoppedThisSession(): boolean {
  return telemetryStoppedThisSession;
}

/**
 * Stop ALREADY-LOADED telemetry immediately, not at next reload.
 * Unmounting the <Script> tags (TelemetryProvider) does not remove
 * executed loaders, so revocation must also:
 *  - GA4: set the official `ga-disable-<ID>` opt-out flag (checked
 *    by gtag.js before every hit) + consent-mode update to denied.
 *  - Sentry: close the client (getClient().close(), falling back to
 *    Sentry.close()) so queued/future events are dropped. Our own
 *    reportClientError already re-checks consent per event; this
 *    also stops Sentry's automatic instrumentation.
 *  - Clarity: consent=false + stop, when present (not configured in
 *    production, SEC-7 — guarded no-op there).
 *  - Vercel Analytics: no supported runtime kill switch; unmounting
 *    <Analytics/> stops its route-change pageviews, and the toast
 *    copy honestly says a restart fully clears loaded tools.
 * Every step is guarded: a missing/foreign global must never break
 * the consent write itself. Returns which tools were stopped.
 */
export function stopLoadedTelemetry(): string[] {
  const stopped: string[] = [];
  if (typeof window === 'undefined') return stopped;
  const w = window as any;
  try {
    const gaId = getGaMeasurementId();
    if (gaId) {
      w[`ga-disable-${gaId}`] = true;
      stopped.push('ga');
    }
    if (typeof w.gtag === 'function') {
      w.gtag('consent', 'update', {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      });
      if (!stopped.includes('ga')) stopped.push('ga');
    }
  } catch {}
  try {
    const sentry = w.Sentry;
    if (sentry) {
      const client =
        typeof sentry.getClient === 'function' ? sentry.getClient() : null;
      if (client && typeof client.close === 'function') {
        void client.close(0);
        stopped.push('sentry');
      } else if (typeof sentry.close === 'function') {
        void sentry.close(0);
        stopped.push('sentry');
      }
    }
  } catch {}
  try {
    if (typeof w.clarity === 'function') {
      w.clarity('consent', false);
      w.clarity('stop');
      stopped.push('clarity');
    }
  } catch {}
  if (stopped.length > 0) telemetryStoppedThisSession = true;
  return stopped;
}

/**
 * Persists the athlete's consent choice and broadcasts a change event.
 * Declining stops already-loaded tools immediately (P3-M1);
 * accepting clears the GA opt-out flag and re-grants consent mode
 * (a Sentry client closed earlier this session needs a reload —
 * wasTelemetryStoppedThisSession lets the UI say so).
 */
export function setTelemetryConsent(consent: 'accepted' | 'declined') {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TELEMETRY_CONSENT_KEY, consent);
    if (consent === 'declined') {
      stopLoadedTelemetry();
    } else {
      const w = window as any;
      const gaId = getGaMeasurementId();
      if (gaId) w[`ga-disable-${gaId}`] = false;
      if (typeof w.gtag === 'function') {
        w.gtag('consent', 'update', {
          analytics_storage: 'granted',
          ad_storage: 'denied',
        });
      }
    }
    window.dispatchEvent(new CustomEvent(TELEMETRY_CONSENT_EVENT, { detail: { consent } }));
  } catch {}
}


/**
 * P3-H6 (Batch 16c): GA4's default page_location is the full URL,
 * which on auth/deletion landings can carry tokens in the query
 * string or fragment (#access_token=..., #token=...). The scrub in
 * DeleteAccountView races script load, so telemetry must never
 * receive the raw URL in the first place: page_location/page_path
 * are built from origin + pathname ONLY — query and fragment are
 * dropped unconditionally, on every page.
 */
export function scrubbedPageLocation(origin: string, pathname: string): string {
  const safePath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${origin.replace(/\/+$/, '')}${safePath}`;
}

/**
 * P3-H6: routes where NO telemetry (and no consent banner) mounts
 * at all. /delete-account URLs carry single-use deletion tokens;
 * even scrubbed pageviews there are unnecessary collection on the
 * most sensitive page in the app. Auth callback landings are
 * covered by the scrub above (they render the app shell, where
 * consent state is meaningful).
 */
export function isTelemetryExcludedPath(pathname: string): boolean {
  return pathname === '/delete-account' || pathname.startsWith('/delete-account/');
}
