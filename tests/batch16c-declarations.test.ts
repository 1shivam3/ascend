/**
 * Batch 16c — Phase-3 LOWs P3-H6 (GA page_location token scrub /
 * telemetry on /delete-account), P3-G4 (declaration mismatches:
 * Vercel Analytics native over-declaration, privacy feedback
 * name/email direction, Settings legal links in WebView), P3-G5
 * (honest IARC guidance).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scrubbedPageLocation, isTelemetryExcludedPath } from '../src/lib/telemetry';
import { legalPageHref, LEGAL_VERSION } from '../src/lib/legal';
import { buildNativeCsp } from '../src/lib/native-csp';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('P3-H6 GA token scrub + delete-account exclusion', () => {
  it('page_location is origin+pathname only (query/fragment dropped by construction)', () => {
    expect(scrubbedPageLocation('https://ascendtonext.vercel.app', '/delete-account')).toBe(
      'https://ascendtonext.vercel.app/delete-account',
    );
    expect(scrubbedPageLocation('https://x.test/', 'privacy')).toBe('https://x.test/privacy');
    // The helper takes no query/fragment input at all — tokens in
    // ?token= / #access_token= can never reach GA through it.
    expect(scrubbedPageLocation.length).toBe(2);
  });

  it('telemetry excluded on /delete-account only', () => {
    expect(isTelemetryExcludedPath('/delete-account')).toBe(true);
    expect(isTelemetryExcludedPath('/delete-account/')).toBe(true);
    expect(isTelemetryExcludedPath('/')).toBe(false);
    expect(isTelemetryExcludedPath('/privacy')).toBe(false);
    expect(isTelemetryExcludedPath('/delete-accountish')).toBe(false);
  });

  it('TelemetryProvider wires scrub + exclusion, never raw href', () => {
    const src = read('src/components/TelemetryProvider.tsx');
    expect(src).toContain('isTelemetryExcludedPath(window.location.pathname)');
    expect(src).toContain('scrubbedPageLocation(window.location.origin, window.location.pathname)');
    expect(src).toContain('page_location:');
    // Batch 17: href is read ONLY to detect sensitive auth params and
    // withhold telemetry scripts until stripped — never sent anywhere.
    expect(src).toContain('urlHasSensitiveAuthParams(window.location.href)');
    expect(src.match(/location\.href/g)).toHaveLength(2); // both detection-only (initial + poll)
    expect(src).not.toContain('location.search');
    expect(src).not.toContain('location.hash');
  });
});

describe('P3-G4 declaration mismatches', () => {
  it('Vercel Analytics gated off native; native CSP has no vercel insights hosts', () => {
    const provider = read('src/components/TelemetryProvider.tsx');
    // Batch 17: Analytics gained a beforeSend URL scrub (multiline).
    expect(provider).toContain('{isAccepted && !isNativeApp() && (');
    expect(provider).toContain('beforeSend={(event) => ({');
    expect(provider).toContain('url: scrubTelemetryEventUrl(event.url)');
    const csp = buildNativeCsp({
      supabaseUrl: 'https://proj123.supabase.co',
      apiBaseUrl: 'https://ascendtonext.vercel.app',
    });
    expect(csp).not.toContain('_vercel');
    expect(csp).not.toContain('vercel-insights');
    expect(csp).not.toContain('va.vercel-scripts.com');
  });

  it('privacy + compliance declare Vercel Analytics web-only', () => {
    const privacy = read('src/app/privacy/page.tsx');
    expect(privacy).toContain('Vercel Analytics and Speed Insights on the web version only');
    expect(privacy).toContain('they do not run in the Android app');
    const compliance = read('PLAY_STORE_COMPLIANCE.md');
    expect(compliance).toContain('do not declare Vercel in the Android Data Safety form');
    expect(compliance).not.toContain('Yes — Google, Vercel, Sentry');
    expect(compliance).not.toContain('GA4 + Vercel Analytics usage events');
  });

  it('privacy feedback sentence matches server direction (session identity / guest anonymous)', () => {
    const privacy = read('src/app/privacy/page.tsx');
    expect(privacy).not.toContain('name/email you optionally type into the form');
    expect(privacy).toContain('your account email and profile name');
    expect(privacy).toContain('an email typed into the form is ignored, never stored');
    expect(privacy).toContain('no name or email is stored for guest feedback');
    // Server truth this copy mirrors:
    const sanitize = read('src/lib/feedback-sanitize.ts');
    expect(sanitize).toContain('userName: null');
    expect(sanitize).toContain('userEmail: null');
  });

  it('Settings legal links are absolute in native (API base), relative on web', () => {
    expect(legalPageHref('/privacy', '')).toBe('/privacy');
    expect(legalPageHref('/privacy', 'https://ascendtonext.vercel.app')).toBe(
      'https://ascendtonext.vercel.app/privacy',
    );
    expect(legalPageHref('terms', 'https://ascendtonext.vercel.app/')).toBe(
      'https://ascendtonext.vercel.app/terms',
    );
    const settings = read('src/components/SettingsView.tsx');
    for (const p of ['/privacy', '/terms', '/disclaimer', '/delete-account']) {
      expect(settings).toContain(`legalPageHref('${p}', API_BASE_URL)`);
      expect(settings).not.toContain(`href="${p}"`);
    }
  });

  it('LEGAL_VERSION bumped for the copy corrections', () => {
    expect(LEGAL_VERSION).toBe('2.18');
  });
});

describe('P3-G5 honest IARC guidance', () => {
  it('no Everyone/PEGI 3 promise; UGC/AI-text answered honestly; accept Teen', () => {
    const compliance = read('PLAY_STORE_COMPLIANCE.md');
    expect(compliance).not.toContain('Expected outcome: **Everyone / PEGI 3**');
    expect(compliance).toContain('do NOT assume Everyone / PEGI 3');
    expect(compliance).toContain('unscripted generated text');
    expect(compliance).toContain('friend challenges');
    expect(compliance).toContain('Teen / PEGI 12');
    expect(compliance).toContain('accept the');
    expect(compliance).toContain('never re-answer to chase a lower one');
  });
});
