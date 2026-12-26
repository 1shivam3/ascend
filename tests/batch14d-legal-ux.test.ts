/**
 * Batch 14d — Phase-2 LOWs P2-L4, P2-A2, P2-L5, axe P2-Z4/P2-Z5,
 * plus the Batch 13 residuals (raw text-accent contrast, py-2.5/py-3
 * touch targets).
 *
 * Contrast ratios are recomputed from the preset hex values with the
 * WCAG luminance formula, never copied from comments. Source scans
 * pin the systemic fixes so a future regression fails here instead
 * of in the next audit.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import {
  ACCENT_PRESETS,
  ACCENT_TEXT_WORST_SURFACE,
  contrastRatio,
  deriveCustomAccent,
} from '../src/lib/accent-themes';
import { LEGAL_VERSION } from '../src/lib/legal';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tailwindConfig: any = require('../tailwind.config.js');

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
const ratio = (a: string, b: string) => {
  const r = contrastRatio(a, b);
  if (r === null) throw new Error(`unparseable ${a}/${b}`);
  return r;
};

function srcFiles(dir = path.join(process.cwd(), 'src')): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return srcFiles(p);
    return /\.(tsx|ts)$/.test(e.name) ? [p] : [];
  });
}
const rel = (p: string) => path.relative(process.cwd(), p);

// ── P2-L4: privacy report list + terms "commercial" ─────────────────
describe('P2-L4: legal copy matches shipped surfaces/providers', () => {
  it('privacy §2 report-button list includes meal text parsing', () => {
    const privacy = read('src/app/privacy/page.tsx');
    expect(privacy).toContain(
      'coach chat, meal scanning, meal text parsing, barcode results, voice logging, and post-workout summaries',
    );
    // The surface really renders the flag (MealsPage parse-meal).
    expect(read('src/components/MealsPage.tsx')).toContain('report-ai-meal-parse');
  });

  it('terms no longer calls the whole chain "commercial AI providers"', () => {
    const terms = read('src/app/terms/page.tsx');
    expect(terms).not.toContain('commercial AI providers');
    expect(terms).toContain('powered by AI providers — Groq, OpenRouter, and Google Gemini');
    // The free-tier clarification that follows stays.
    expect(terms).toContain('Free-Tier Models &amp; Your Data');
  });

  it('LEGAL_VERSION 2.18 (Speed Insights disclosure superseded the 2.17 pin)', () => {
    expect(LEGAL_VERSION).toBe('2.18') // Speed Insights disclosure bump (2026-12-26);
  });
});

// ── P2-A2: RELEASE.md versionCode ───────────────────────────────────
describe('P2-A2: RELEASE.md matches the auto-bumping build scripts', () => {
  it('documents automatic bump, SKIP_VERSION_BUMP, and VERSION for versionName', () => {
    const release = read('docs/RELEASE.md');
    expect(release).toContain('versionCode` is bumped automatically by the build script');
    expect(release).toContain('SKIP_VERSION_BUMP=1');
    expect(release).toContain('repo-root `VERSION` file');
    expect(release).not.toContain('+1 for every upload');
    // And the scripts really do it (the doc is not aspirational).
    expect(read('scripts/build-aab.sh')).toContain('SKIP_VERSION_BUMP');
    expect(read('scripts/build-aab.ps1')).toContain('SKIP_VERSION_BUMP');
  });
});

// ── P2-L5: stale comments + guest id reality ────────────────────────
describe('P2-L5: comments match the fixed disclosures', () => {
  it('ai-provider comment states the Groq -> OpenRouter -> Gemini order', () => {
    const src = read('src/lib/ai-provider.ts');
    expect(src).not.toContain('first-party commercial endpoints first');
    expect(src).toContain('then to Google Gemini (the order the Privacy Policy §2 discloses)');
  });

  it('delete-account header no longer claims CCPA compliance', () => {
    expect(read('src/app/delete-account/page.tsx')).not.toContain('CCPA');
  });

  it('getOrCreateGuestId is LIVE (not dead) and disclosed as on-device', () => {
    // Audit premise was wrong: two production callers mint the guest
    // profile id. Deleting it would break guest onboarding identity,
    // so the fix is disclosure, pinned here.
    expect(read('src/components/Onboarding.tsx')).toContain('getOrCreateGuestId()');
    expect(read('src/lib/store.ts')).toContain('id: getOrCreateGuestId()');
    const compliance = read('PLAY_STORE_COMPLIANCE.md');
    expect(compliance).not.toContain('no guest ID exists');
    expect(compliance).toContain('ascend_guest_id');
  });
});

// ── P2-Z4 + residual: text-accent is AA by construction ────────────
describe('P2-Z4/residual: accent text meets AA in both themes, all presets', () => {
  it('tailwind text-accent resolves to --accent-text; fills keep raw accent', () => {
    const extend = tailwindConfig.theme.extend;
    expect(extend.textColor.accent.DEFAULT).toBe('var(--accent-text)');
    expect(extend.colors.accent.DEFAULT).toBe('rgb(var(--accent) / <alpha-value>)');
    expect(extend.colors.accent.text).toBe('var(--accent-text)');
  });

  // Every surface accent text sits on, per mode (globals.css tokens).
  const SURFACES = {
    light: ['#F3F0E7', '#FFFFFF', '#E8E5DC', '#DFDCD2'], // page, card, secondary, tertiary
    dark: ['#121411', '#242823', '#2E322D', '#181B17', '#20231F'], // page, card, elevated, secondary, tertiary
  } as const;

  it('every preset text shade is >=4.5:1 on every surface, both modes', () => {
    let worst = { ratio: Infinity, label: '' };
    for (const preset of ACCENT_PRESETS) {
      for (const mode of ['light', 'dark'] as const) {
        for (const surface of SURFACES[mode]) {
          const r = ratio(preset[mode].text, surface);
          if (r < worst.ratio) worst = { ratio: r, label: `${preset.id} ${mode} on ${surface}` };
          expect(r, `${preset.id} ${mode} text on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
    // Worst case today: rose light on tertiary (~4.58). Vermilion
    // light on tertiary was 3.87 with the old #C7351B text shade;
    // #B02E16 gives ~4.71.
    expect(worst.label).toContain('rose light');
    expect(worst.ratio).toBeGreaterThanOrEqual(4.5);
    expect(worst.ratio).toBeLessThan(5);
  });

  it('raw accent really did fail (the residual was real)', () => {
    const vermilion = ACCENT_PRESETS[0];
    expect(ratio(vermilion.light.accent, '#F3F0E7')).toBeLessThan(4.5); // 3.57 page
    expect(ratio(vermilion.light.accent, '#FFFFFF')).toBeLessThan(4.5); // 4.07 card
    expect(ratio(vermilion.dark.accent, '#242823')).toBeLessThan(4.5); // 4.04 dark card
  });

  it('globals.css default --accent-text matches the vermilion preset', () => {
    const css = read('src/app/globals.css');
    expect(css).toContain(`--accent-text: ${ACCENT_PRESETS[0].light.text};`);
    expect(css).toContain(`--accent-text: ${ACCENT_PRESETS[0].dark.text};`);
  });

  it('custom accents derive text >=4.5:1 against the worst-case surface', () => {
    for (const hex of ['#E44427', '#FFEB00', '#808080', '#F5EFE0', '#1A1A2E', '#22C55E']) {
      for (const mode of ['light', 'dark'] as const) {
        const derived = deriveCustomAccent(hex, mode);
        expect(derived, `${hex} ${mode}`).not.toBeNull();
        expect(
          ratio(derived!.variant.text, ACCENT_TEXT_WORST_SURFACE[mode]),
          `${hex} ${mode} derived text on worst surface`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('legal pages use the explicit AA token for links/headings (axe nodes)', () => {
    for (const f of ['src/app/privacy/page.tsx', 'src/app/terms/page.tsx', 'src/components/DeleteAccountView.tsx']) {
      const src = read(f);
      expect(src, f).not.toContain('className="text-accent underline');
      expect(src, f).toContain('text-accent-text underline');
    }
    // Terms h1 container was one of the 5 axe nodes on /terms.
    expect(read('src/app/terms/page.tsx')).toContain('flex items-center gap-2 text-accent-text');
  });

  it('always-dark chips opt out to raw vermilion (5.15:1 on black)', () => {
    expect(ratio('#E44427', '#000000')).toBeGreaterThanOrEqual(4.5);
    expect(read('src/features/form-coach/components/FormCoachModal.tsx')).toContain(
      'bg-black/70 backdrop-blur-md text-accent-vermilion',
    );
    expect(read('src/components/BarcodeScannerModal.tsx')).toContain(
      'text-accent-vermilion animate-spin',
    );
  });
});

// ── P2-Z5: banner landmark ──────────────────────────────────────────
describe('P2-Z5: splash is not a nested banner landmark', () => {
  it('SplashScreen carries no role="banner" (it renders inside <main>)', () => {
    const src = read('src/components/onboarding/SplashScreen.tsx');
    expect(src).not.toContain('role="banner"');
    expect(src).toContain('<h1');
  });
});

// ── Residual: py-2.5/py-3 standalone targets ────────────────────────
describe('residual: py-2.5/py-3 standalone controls meet the 44px floor', () => {
  it('scan: zero offenders (extends the Batch 13 py-1..py-2 scan)', () => {
    // Standalone interactive = cursor-pointer on the class line, or a
    // button/link/input/select/onClick opening within the 2 lines
    // above it. Inline-sentence links carry no py token and stay
    // WCAG inline-exempt (Batch 13 documented exemption). btn-*
    // classes carry their own min-height in globals.css.
    const token = /(?<![\w-])(py-2\.5|py-3)(?![\w.-])/;
    const offenders: string[] = [];
    for (const p of srcFiles()) {
      if (!p.endsWith('.tsx')) continue;
      const lines = read(rel(p)).split('\n');
      lines.forEach((line, i) => {
        if (!token.test(line)) return;
        if (
          line.includes('min-h-[44px]') ||
          line.includes('min-h-[46px]') ||
          line.includes('min-h-[48px]') ||
          line.includes('tap-44') ||
          line.includes('btn-') ||
          line.includes('h-11') ||
          line.includes('h-12')
        ) {
          return;
        }
        const ctx = lines.slice(Math.max(0, i - 2), i + 1).join(' ');
        if (
          line.includes('cursor-pointer') ||
          /<(button|a|input|select|textarea|Link)\b|onClick/.test(ctx)
        ) {
          offenders.push(`${rel(p)}:${i + 1}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
