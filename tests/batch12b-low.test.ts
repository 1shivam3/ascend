/**
 * Batch 12b — LOW items outside functionality.
 *
 * Pins: REL-15 tombstone-stamp merge semantics (max per key, never
 * lose a newer delete, sanitize hostile payloads, payload shape),
 * SEC-11 QStash url claim, AND-18 app-link hash parsing, and
 * source pins for the Android/config/UX changes that have no
 * runtime harness here (manifest, gradle, SW template, i18n).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import {
  mergeTombstoneStamps,
  sanitizeTombstoneStamps,
  tombstoneStampsFromPayload,
  userStatePayloadFromState,
  isUserStateEmpty,
  isUserStatePayloadEmpty,
  MAX_SYNCED_TOMBSTONE_STAMPS,
} from '../src/lib/supabase/sync';
import { buildFreshHistoryState } from '../src/lib/store';
import { dispatchUrlForQStashVerify } from '../src/lib/qstash-verify-url';
import { parseAppLinkHash } from '../src/lib/native-auth';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('REL-15 tombstone stamp merge', () => {
  const t1 = '2026-12-01T10:00:00.000Z';
  const t2 = '2026-12-10T10:00:00.000Z';

  it('keeps the newest stamp per key from either side', () => {
    const merged = mergeTombstoneStamps(
      { 'workouts:a': t1, 'meals:b': t2 },
      { 'workouts:a': t2, 'meals:b': t1 },
    );
    expect(merged).toEqual({ 'workouts:a': t2, 'meals:b': t2 });
  });

  it('unions keys present on only one side (no delete lost)', () => {
    const merged = mergeTombstoneStamps(
      { 'workouts:a': t1 },
      { 'personal_records:p': t2 },
    );
    expect(merged).toEqual({ 'workouts:a': t1, 'personal_records:p': t2 });
  });

  it('is commutative and idempotent (devices converge)', () => {
    const a = { 'workouts:a': t1, 'meals:b': t2 };
    const b = { 'workouts:a': t2, 'body_metrics:c': t1 };
    expect(mergeTombstoneStamps(a, b)).toEqual(mergeTombstoneStamps(b, a));
    expect(mergeTombstoneStamps(a, a)).toEqual(a);
    const once = mergeTombstoneStamps(a, b);
    expect(mergeTombstoneStamps(once, b)).toEqual(once);
  });

  it('sanitizes hostile/corrupt payloads', () => {
    expect(sanitizeTombstoneStamps(null)).toEqual({});
    expect(sanitizeTombstoneStamps('nope')).toEqual({});
    expect(sanitizeTombstoneStamps([1, 2])).toEqual({});
    expect(
      sanitizeTombstoneStamps({
        'workouts:ok': t1,
        'no-colon-key': t1,
        'workouts:bad-date': 'not a date',
        'workouts:number': 123,
        'workouts:null': null,
      }),
    ).toEqual({ 'workouts:ok': t1 });
  });

  it('caps the number of synced stamps', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_SYNCED_TOMBSTONE_STAMPS + 50; i++) {
      many[`workouts:id-${i}`] = t1;
    }
    expect(Object.keys(sanitizeTombstoneStamps(many)).length).toBe(
      MAX_SYNCED_TOMBSTONE_STAMPS,
    );
  });

  it('payload carries stamps beside slices; empty stays empty', () => {
    const fresh = buildFreshHistoryState() as unknown as Record<string, unknown>;
    const payload = userStatePayloadFromState({
      ...fresh,
      tombstoneStamps: { 'workouts:a': t1 },
    });
    expect(payload.tombstoneStamps).toEqual({ 'workouts:a': t1 });
    expect(payload.slices).not.toHaveProperty('tombstoneStamps');
    // A stamp-only document is still "empty" for the slice gate:
    // stamps must never make a fresh device look like it has data
    // worth pushing over another device's real state.
    expect(isUserStatePayloadEmpty(payload)).toBe(true);
    expect(isUserStateEmpty(fresh)).toBe(true);
    expect(tombstoneStampsFromPayload(payload)).toEqual({ 'workouts:a': t1 });
    expect(tombstoneStampsFromPayload(null)).toEqual({});
    expect(tombstoneStampsFromPayload({ slices: {} })).toEqual({});
  });

  it('pull merges stamps regardless of gate; push writes merged', () => {
    const src = read('src/lib/supabase/sync.ts');
    expect(src).toContain('tombstoneStampsFromPayload(remoteUserStatePayload)');
    expect(src).toContain('mergeTombstoneStamps(baseStamps, remoteStamps)');
    expect(src).toContain('tombstoneStampsFromPayload(existingUs?.payload)');
  });
});

describe('SEC-11 QStash url claim', () => {
  it('defaults to the canonical dispatch URL', () => {
    expect(dispatchUrlForQStashVerify({})).toBe(
      'https://ascendtonext.vercel.app/api/notifications/dispatch',
    );
  });
  it('honours an https origin override, strips trailing slashes', () => {
    expect(
      dispatchUrlForQStashVerify({ NEXT_PUBLIC_SITE_URL: 'https://ascend.example/' }),
    ).toBe('https://ascend.example/api/notifications/dispatch');
  });
  it('rejects non-origin / non-https overrides (fails to canonical)', () => {
    expect(
      dispatchUrlForQStashVerify({ NEXT_PUBLIC_SITE_URL: 'http://evil.example' }),
    ).toBe('https://ascendtonext.vercel.app/api/notifications/dispatch');
    expect(
      dispatchUrlForQStashVerify({
        NEXT_PUBLIC_SITE_URL: 'https://ascend.example/some/path',
      }),
    ).toBe('https://ascendtonext.vercel.app/api/notifications/dispatch');
  });
  it('dispatch route passes the url claim to verify', () => {
    expect(read('src/app/api/notifications/dispatch/route.ts')).toContain(
      'url: dispatchUrlForQStashVerify()',
    );
  });
});

describe('SEC-16 failClosed limiters', () => {
  // Scoped to delete-account (the audit's stated minimum and the
  // email-bombing vector). Subscribe/preferences/barcode keep the
  // in-memory fallback: failClosed there 503s every request when
  // the service key is absent (local dev) for a minor cap-
  // multiplication risk at 30-60 req/min.
  const routes = ['src/app/api/auth/delete-account/route.ts'];
  it.each(routes)('%s: every checkRateLimit is failClosed + 503', (route) => {
    const src = read(route);
    const calls = src.match(/checkRateLimit\(req, \{[^}]*\}\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call).toContain('failClosed: true');
    expect(src).toContain('rateLimitUnavailableResponse()');
  });
});

describe('SEC-18 service worker same-origin guard', () => {
  it('cross-origin returns before any caching branch', () => {
    const src = read('src/lib/sw-template.ts');
    const guard = src.indexOf('if (url.origin !== self.location.origin) return;');
    const firstBranch = src.indexOf("url.pathname.startsWith('/api/')");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(firstBranch);
  });
});

describe('AND-18 app-link hash parsing', () => {
  it('extracts share hashes from the canonical root link', () => {
    expect(parseAppLinkHash('https://ascendtonext.vercel.app/#plan=abc')).toBe('#plan=abc');
    expect(parseAppLinkHash('https://ascendtonext.vercel.app/#v1_xyz')).toBe('#v1_xyz');
  });
  it('rejects other hosts, paths, schemes and bare links', () => {
    expect(parseAppLinkHash('https://evil.example/#plan=abc')).toBeNull();
    expect(parseAppLinkHash('https://ascendtonext.vercel.app/privacy#plan=abc')).toBeNull();
    expect(parseAppLinkHash('http://ascendtonext.vercel.app/#plan=abc')).toBeNull();
    expect(parseAppLinkHash('https://ascendtonext.vercel.app/')).toBeNull();
    expect(parseAppLinkHash('not a url')).toBeNull();
    expect(parseAppLinkHash('com.ascend.training://auth-callback?code=x')).toBeNull();
  });
});

describe('Android / config pins (AND-14..20, UX-16/17)', () => {
  it('AND-14 small icon drawable + capacitor config', () => {
    expect(existsSync(join(process.cwd(), 'android/app/src/main/res/drawable/ic_stat_ascend.xml'))).toBe(true);
    expect(read('capacitor.config.ts')).toContain("smallIcon: 'ic_stat_ascend'");
  });
  it('AND-15 VERSION is the single versionName source; scripts bump code', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionName file("$rootDir/../VERSION").text.trim()');
    const version = read('VERSION').trim();
    expect(JSON.parse(read('package.json')).version).toBe(version);
    expect(read('scripts/build-aab.sh')).toContain('SKIP_VERSION_BUMP');
    expect(read('scripts/build-aab.ps1')).toContain('SKIP_VERSION_BUMP');
  });
  it('AND-16 dead drawables gone, monochrome layer present', () => {
    expect(existsSync(join(process.cwd(), 'android/app/src/main/res/drawable/ic_launcher_background.xml'))).toBe(false);
    expect(existsSync(join(process.cwd(), 'android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml'))).toBe(false);
    for (const f of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
      expect(read(`android/app/src/main/res/mipmap-anydpi-v26/${f}`)).toContain('<monochrome');
    }
  });
  it('AND-17/18 + UX-16 manifest', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.MODIFY_AUDIO_SETTINGS');
    expect(manifest).toContain('android:screenOrientation="portrait"');
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:host="ascendtonext.vercel.app"');
  });
  it('AND-19 splash theme items', () => {
    const styles = read('android/app/src/main/res/values/styles.xml');
    expect(styles).toContain('windowSplashScreenBackground');
    expect(styles).toContain('windowSplashScreenAnimatedIcon');
  });
  it('AND-20 FileProvider narrowed to exports cache subdir', () => {
    const paths = read('android/app/src/main/res/xml/file_paths.xml');
    expect(paths).toContain('<cache-path name="exports" path="exports/" />');
    expect(paths).not.toContain('external-path');
    expect(read('src/lib/export-file.ts')).toContain('`exports/${filename}`');
  });
  it('UX-17 MainActivity mirrors fontScale into textZoom', () => {
    const main = read('android/app/src/main/java/com/ascend/training/MainActivity.java');
    expect(main).toContain('setTextZoom');
    expect(main).toContain('fontScale');
  });
});

describe('UX-12/13/15/18 + SEC-14 + LEG-19 pins', () => {
  it('UX-12: no hardcoded English aria-label/title left in src tsx', () => {
    const { execSync } = require('child_process') as typeof import('child_process');
    const out = execSync(
      `grep -rn 'aria-label="[A-Za-z]\\|title="[A-Za-z]' src/ --include="*.tsx" || true`,
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    const lines = out.split('\n').filter(Boolean);
    // Sole survivors: bilingual LanguagePicker label and the
    // pre-hydration AppShell status (server-rendered, language
    // unknown until the store hydrates).
    expect(lines.every((l) => l.includes('LanguagePicker') || l.includes('AppShell'))).toBe(true);
  });
  it('UX-12/SEC-14 keys exist in en and hi', () => {
    const keys = [
      'common.mainNavigation', 'common.new', 'common.skipForNow',
      'run.closeRun', 'voice.closeLogger', 'onboarding.fitnessGoalsGroup',
      'active.weightPerDumbbell', 'active.targetEffortTitle',
      'active.subtract30', 'active.add30', 'report.closeForm',
      'suggested.closeGenerator', 'suggested.removeExercise',
      'suggested.decreaseSets', 'suggested.increaseSets',
      'workout.weightUnit', 'workout.skippedSetTitle', 'workout.notAttempted',
      'workout.personalRecordSet', 'workout.trainNavigation',
      'workout.createPlanTitle', 'workout.policyRecommendation',
      'workout.togglePolicyRecommendation', 'formCoach.closeSummary',
      'formCoach.editRepCount', 'vault.plaintextWarning',
    ] as const;
    for (const k of keys) {
      expect(en[k], `en ${k}`).toBeTruthy();
      expect(hi[k], `hi ${k}`).toBeTruthy();
    }
  });
  it('SEC-14 warning rendered at export surfaces', () => {
    expect(read('src/components/DataVaultModal.tsx')).toContain("t('vault.plaintextWarning')");
    expect(read('src/components/BackupNudge.tsx')).toContain("t('vault.plaintextWarning')");
    expect(en['settings.exportJsonHint']).toContain('Not encrypted');
  });
  it('UX-15 logged unit is "workout" in history/count strings', () => {
    expect(en['train.historyEmptyBody']).toContain('Completed workouts');
    expect(en['workout.sessionSaved']).toBe('WORKOUT SAVED');
    expect(en['recap.sessionsWord']).toBe('workouts');
    expect(en['home.quickLogPast']).toContain('past workout');
  });
  it('UX-18 text buttons meet the 44px floor', () => {
    expect(read('src/components/HomePage.tsx')).toContain('min-h-[44px] inline-flex items-center px-2');
    expect(read('src/components/onboarding/FitnessGoalsScreen.tsx')).toContain('min-h-[44px] inline-flex items-center px-2');
  });
  it('LEG-19 Hindi summary on all three legal pages', () => {
    for (const p of ['privacy', 'terms', 'disclaimer']) {
      expect(read(`src/app/${p}/page.tsx`)).toContain('<LegalHindiSummary');
    }
    expect(read('src/components/LegalHindiSummary.tsx')).toContain('आधिकारिक');
  });
  it('PERF-13 Barlow Condensed preloaded', () => {
    expect(read('src/app/layout.tsx')).toContain('preload: true');
  });
});
