import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach } from 'vitest';
import { useStore, partializeAppState, DEFAULT_UI_PREFERENCES } from '../src/lib/store';
import {
  translate,
  resolveLanguage,
  getCurrentLanguage,
  weekdayNames,
  type Dictionaries,
} from '../src/lib/i18n';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';

class MockStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
}
const mockStorage = new MockStorage();

beforeEach(() => {
  Object.defineProperty(global, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
  mockStorage.clear();
  useStore.getState().clearAllData();
});

describe('i18n translate()', () => {
  it('returns the English string for en', () => {
    expect(translate('en', 'common.save')).toBe('Save');
    expect(translate('en', 'nav.train')).toBe('Train');
  });

  it('returns natural Hindi (Devanagari) for hi', () => {
    expect(translate('hi', 'common.save')).toBe('सेव करें');
    expect(translate('hi', 'nav.today')).toBe('आज');
    expect(translate('hi', 'home.todaysWorkout')).toBe('आज का वर्कआउट');
    expect(translate('hi', 'meals.breakfast')).toBe('नाश्ता');
  });

  it('interpolates {params}', () => {
    expect(translate('en', 'packed.tryInstead', { name: 'Dumbbell Bench Press' })).toBe(
      'Packed gym: try Dumbbell Bench Press instead'
    );
    expect(translate('hi', 'packed.tryInstead', { name: 'पुश-अप' })).toContain('पुश-अप');
  });

  it('falls back to English when a key has no Hindi translation — never a raw key', () => {
    const partial: Dictionaries = { en, hi: { 'common.save': 'सेव करें' } };
    // A key present in en but absent from this hi dict must degrade to en.
    expect(translate('hi', 'common.cancel', undefined, partial)).toBe('Cancel');
    expect(translate('hi', 'common.save', undefined, partial)).toBe('सेव करें');
  });

  it('every en key resolves to real copy in both languages (no raw keys)', () => {
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(translate('en', key)).not.toBe(key);
      expect(translate('hi', key)).not.toBe(key);
      expect(translate('hi', key).length).toBeGreaterThan(0);
    }
  });

  it('hi dictionary only contains keys that exist in en', () => {
    for (const key of Object.keys(hi)) {
      expect(en).toHaveProperty(key);
    }
  });

  it('resolveLanguage normalizes legacy/corrupt values to en', () => {
    expect(resolveLanguage('hi')).toBe('hi');
    expect(resolveLanguage('en')).toBe('en');
    expect(resolveLanguage(undefined)).toBe('en');
    expect(resolveLanguage('fr')).toBe('en');
    expect(resolveLanguage(null)).toBe('en');
  });

  it('weekday names localize, Monday-first, numerals untouched', () => {
    expect(weekdayNames('en', 'short')[0]).toBe('Mon');
    expect(weekdayNames('hi', 'short')[0]).toBe('सोम');
    expect(weekdayNames('hi', 'full')[6]).toBe('रविवार');
    expect(weekdayNames('hi')).toHaveLength(7);
  });
});

describe('i18n wiring coverage (pinned)', () => {
  // Every .tsx surface under src/components and src/app must resolve its
  // user-visible copy through the i18n dictionaries, EXCEPT the pinned
  // list below. If you wire a file, remove it from the list; if a new
  // unwired file appears, this test fails until it is wired or the
  // exception is justified here.
  const EXPECTED_UNWIRED = [
    // No user-visible strings (verified): pure layout/logic/providers.
    // LegalLangSync (re-audit UX-R5) carries no copy — it only syncs
    // <html lang> from the stored locale on the legal pages.
    'src/components/LegalLangSync.tsx',
    // LegalHindiSummary (LEG-19, Batch 12b): intentionally hardcoded
    // Hindi — it IS the Hindi summary box on the English legal
    // pages; routing it through the locale dictionary would hide it
    // from exactly the readers it exists for.
    'src/components/LegalHindiSummary.tsx',
    // CoachMarkdown (Slice B, 2026-11-05): a pure markdown-lite
    // renderer — it renders the coach's reply text as React nodes and
    // carries no user-visible strings of its own.
    'src/components/CoachMarkdown.tsx',
    'src/components/TabSkeleton.tsx',
    'src/components/TelemetryProvider.tsx',
    'src/components/ui/Badge.tsx',
    'src/components/ui/Button.tsx',
    'src/components/ui/Card.tsx',
    'src/components/ui/CircularProgress.tsx',
    // UX redesign Stage 1: purely presentational — all copy arrives
    // as props, no user-visible strings of their own.
    'src/components/ui/EmptyState.tsx',
    'src/components/ui/Section.tsx',
    'src/components/ui/SegmentedControl.tsx',
    // Phase 4 (Task 4.1): Switch + Chip are presentational like
    // SegmentedControl — labels arrive via ariaLabel / children props.
    'src/components/ui/Chip.tsx',
    'src/components/ui/Switch.tsx',
    // B1 (bug program Phase 1): TextInput is presentational like the
    // other ui primitives — all copy (placeholder, aria-label) arrives
    // as props from wired call sites; it owns no strings.
    'src/components/ui/TextInput.tsx',
    // U3 (bug program Phase 5): TrainIcon is a pure SVG glyph — it
    // owns no strings at all (the tab's label comes from page.tsx).
    'src/components/icons/TrainIcon.tsx',
    // TabGuardBanner wired in Round 5 (tabGuard.* keys).
    // App shells: error/loading delegate to the wired state components;
    // layout + legal pages carry metadata / formal legal text only.
    'src/app/delete-account/page.tsx',
    'src/app/disclaimer/page.tsx',
    'src/app/error.tsx',
    // Re-audit PERF-R3: global-error mirrors error.tsx — it replaces the
    // root layout on failure, so it must stay self-contained/off-i18n.
    'src/app/global-error.tsx',
    'src/app/layout.tsx',
    'src/app/loading.tsx',
    'src/app/privacy/page.tsx',
    'src/app/terms/page.tsx',
    // PERF-2: root page is now a server shell rendering ClientApp
    // (wired); AppShell is the prerendered static shell — static
    // English tab labels by design, replaced by the wired app on
    // hydration in the stored language.
    'src/app/page.tsx',
    'src/components/AppShell.tsx',
  ].sort();

  it('pins the exact set of files not yet calling the i18n API', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const roots = ['src/components', 'src/app'];
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.tsx')) files.push(full);
      }
    };
    roots.forEach(walk);
    const unwired = files.map((f) => f.replace(/\\/g, '/'))
      .filter((f) => {
        const src = readFileSync(f, 'utf8');
        return !src.includes('useTranslation') && !src.includes('translate(');
      })
      .sort();
    expect(unwired).toEqual(EXPECTED_UNWIRED);
  });
});

describe('language preference in the store', () => {
  it('defaults to English', () => {
    expect(DEFAULT_UI_PREFERENCES.language).toBe('en');
    expect(useStore.getState().uiPreferences.language).toBe('en');
  });

  it('setUiPreferences switches language and partialize persists it', () => {
    useStore.getState().setUiPreferences({ language: 'hi' });
    expect(useStore.getState().uiPreferences.language).toBe('hi');
    const persisted = partializeAppState(useStore.getState()) as {
      uiPreferences: { language: string };
    };
    expect(persisted.uiPreferences.language).toBe('hi');
  });

  it('clearAllData returns the language to the English default', () => {
    useStore.getState().setUiPreferences({ language: 'hi' });
    useStore.getState().clearAllData();
    expect(useStore.getState().uiPreferences.language).toBe('en');
  });
});

// Renders exactly what a component shows: strings resolved through the
// store's live language preference. (The useTranslation hook resolves via
// the same getCurrentLanguage/translate path; zustand's SSR snapshot
// pins initial state under renderToStaticMarkup, so the sample resolves
// language from live state the way client rendering does.)
function SampleSurface() {
  const lang = getCurrentLanguage();
  return React.createElement(
    'div',
    null,
    React.createElement('span', null, translate(lang, 'nav.today')),
    React.createElement('span', null, translate(lang, 'home.todaysWorkout')),
    React.createElement('button', { type: 'button' }, translate(lang, 'common.save'))
  );
}

describe('rendering key strings', () => {
  it('renders English by default', () => {
    const html = renderToStaticMarkup(React.createElement(SampleSurface));
    expect(html).toContain('Today');
    expect(html).toContain('Save');
  });

  it('renders Hindi once the preference is switched', () => {
    useStore.getState().setUiPreferences({ language: 'hi' });
    const html = renderToStaticMarkup(React.createElement(SampleSurface));
    expect(html).toContain('आज');
    expect(html).toContain('आज का वर्कआउट');
    expect(html).toContain('सेव करें');
    expect(html).not.toContain('home.todaysWorkout');
  });
});

// QA4-004: the surfaces wired after the first i18n pass (Profile, PRs,
// Scan Meal, Active Workout, Settings sections, Meals headings, Progress,
// Hydration/Creatine/EditProfile/BodyMetrics modals) must resolve real
// Hindi copy — not the raw key and not the English string.
describe('QA4-004 newly wired surfaces resolve in Hindi', () => {
  const wiredKeys = [
    'profile.title',
    'profile.editProfile',
    'prs.addPr',
    'prs.title',
    'scan.title',
    'scan.analyzingTitle',
    'workout.completeSet',
    'workout.restTimer',
    'settings.accountSecurity',
    'settings.appearancePersonalization',
    'settings.trainingPreferences',
    'meals.title',
    'meals.dailyIntake',
    'progress.strengthProgress',
    'progress.personalRecords',
    'hydration.title',
    'creatine.title',
    'editProfile.title',
    'bodyMetrics.save',
  ] as const;

  it('every wired-surface key exists in both dictionaries', () => {
    for (const key of wiredKeys) {
      expect(en[key], `en missing ${key}`).toBeTruthy();
      expect(hi[key], `hi missing ${key}`).toBeTruthy();
    }
  });

  it('Hindi copy is Devanagari and differs from English', () => {
    const devanagari = /[\u0900-\u097F]/;
    for (const key of wiredKeys) {
      const hiValue = translate('hi', key);
      expect(hiValue, `hi ${key} fell back to the raw key`).not.toBe(key);
      expect(hiValue, `hi ${key} has no Devanagari`).toMatch(devanagari);
      expect(hiValue, `hi ${key} identical to en`).not.toBe(translate('en', key));
    }
  });

  it('parameterized wired keys interpolate in Hindi', () => {
    expect(translate('hi', 'prs.liftsCount', { count: 12 })).toContain('12');
    expect(translate('hi', 'prs.liftsCount', { count: 12 })).not.toContain('{count}');
    expect(translate('hi', 'meals.waterLogged', { ml: 250 })).toContain('250');
    expect(translate('hi', 'creatine.dayStreak', { count: 7 })).toContain('7');
    expect(translate('hi', 'workout.exerciseOf', { current: 2, total: 5 })).not.toContain('{current}');
  });
});
