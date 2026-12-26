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
 * P4-M3C (Batch 17): GA cookies (_ga, _ga_<container>, _gid,
 * _gat*) survived revoke and the deletion wipe — they are cookies,
 * not localStorage, so neither path touched them and the
 * pre-deletion analytics ID was reused on re-opt-in. Expiry must
 * repeat for every domain/path variant the cookie may have been
 * set under (host-only, dotted host, each parent domain; root and
 * each ancestor path of the current page) or the browser keeps
 * the variant that does not match. Pure string builder so the
 * variant coverage is unit-testable without a DOM.
 */
const GA_COOKIE_NAME = /^(_ga(_.+)?|_gid|_gat(_.+)?)$/;

export function gaCookieClearStrings(
  cookieHeader: string,
  hostname: string,
  pathname: string,
): string[] {
  const names = cookieHeader
    .split(';')
    .map((part) => part.split('=')[0]?.trim())
    .filter((name): name is string => Boolean(name) && GA_COOKIE_NAME.test(name));
  if (names.length === 0) return [];

  const domains: (string | null)[] = [null];
  const labels = hostname.split('.').filter(Boolean);
  // Host-only is the null variant; then dotted host + parents.
  // A bare TLD (last label alone) is never a valid cookie domain.
  for (let i = 0; i < labels.length - 1; i++) {
    domains.push(`.${labels.slice(i).join('.')}`);
    domains.push(labels.slice(i).join('.'));
  }

  const paths = new Set<string>(['/']);
  const segments = pathname.split('/').filter(Boolean);
  for (let i = 1; i <= segments.length; i++) {
    paths.add(`/${segments.slice(0, i).join('/')}`);
    paths.add(`/${segments.slice(0, i).join('/')}/`);
  }

  const out: string[] = [];
  for (const name of names) {
    for (const path of paths) {
      for (const domain of domains) {
        out.push(
          `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=${path}` +
            (domain ? `; domain=${domain}` : ''),
        );
      }
    }
  }
  return out;
}

/**
 * Expire every GA cookie visible on this origin. Returns the
 * cookie names cleared. Guarded: no document (SSR/tests) or a
 * blocked cookie jar is a no-op, never a throw into consent/wipe.
 */
export function clearGaCookies(): string[] {
  try {
    if (typeof document === 'undefined') return [];
    const hostname =
      typeof window !== 'undefined' ? window.location.hostname : '';
    const pathname =
      typeof window !== 'undefined' ? window.location.pathname : '/';
    const strings = gaCookieClearStrings(document.cookie, hostname, pathname);
    for (const s of strings) document.cookie = s;
    return [...new Set(strings.map((s) => s.split('=')[0]))];
  } catch {
    return [];
  }
}

/**
 * P4-M1R (Batch 17): revoke-before-loader race. TelemetryProvider
 * renders loaders when consent reads 'accepted', but a revoke can
 * land before an afterInteractive loader executes — the loader
 * then initialized Sentry/Clarity/GA with no consent re-check
 * (GA's disable flag was pre-set, the others were not). Every
 * loader body now starts with this snippet and bails unless
 * consent is STILL accepted at execution time.
 */
export function telemetryConsentAcceptedSnippet(): string {
  return `(function(){try{return window.localStorage.getItem(${JSON.stringify(
    TELEMETRY_CONSENT_KEY,
  )})==='accepted';}catch(e){return false;}})()`;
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
 *  - Vercel Analytics + Speed Insights: no supported runtime kill
 *    switch; unmounting them stops further pageviews/vitals, and the toast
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
  // P4-M3C: revoke also expires the GA cookies themselves, so a
  // later re-opt-in mints a fresh analytics ID instead of
  // resurrecting the revoked one.
  if (clearGaCookies().length > 0 && !stopped.includes('ga')) {
    stopped.push('ga');
  }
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

/**
 * Batch 17 (Sentry/Clarity/Vercel ?code= LOW): GA already gets a
 * scrubbed page_location, but Sentry breadcrumbs, Clarity and
 * Vercel Analytics read the raw URL themselves. On an auth
 * landing (?code= / #access_token=) telemetry scripts must not
 * mount until the auth callback has stripped the URL — stripping
 * it here would break the exchange, so the provider defers.
 */
const SENSITIVE_URL_PARAMS = [
  'code',
  'access_token',
  'refresh_token',
  'token',
  'error_description',
] as const;

export function urlHasSensitiveAuthParams(href: string): boolean {
  try {
    const url = new URL(href);
    const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
    return SENSITIVE_URL_PARAMS.some(
      (param) => url.searchParams.has(param) || fragment.has(param),
    );
  } catch {
    return false;
  }
}

/** Scrub query+fragment from a telemetry event URL (beforeSend). */
export function scrubTelemetryEventUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return scrubbedPageLocation(url.origin, url.pathname);
  } catch {
    return rawUrl.split(/[?#]/)[0];
  }
}
