/**
 * Batch 10 — UI/UX + accessibility fixes.
 * UX-2 contrast (all presets × themes), UX-3/UX-11 token pairings,
 * UX-1 back routing decision + topmost-modal close, UX-4/8/10/14
 * source pins for the systemic fixes.
 */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ACCENT_PRESETS, contrastRatio } from '../src/lib/accent-themes';
import { decideBackAction } from '../src/lib/navigation';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
const ratio = (a: string, b: string) => {
  const r = contrastRatio(a, b);
  if (r === null) throw new Error(`unparseable ${a}/${b}`);
  return r;
};

describe('UX-2: filled-accent CTA contrast, all presets × themes', () => {
  for (const preset of ACCENT_PRESETS) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${preset.id} ${mode}: accent-on on accent ≥4.5:1`, () => {
        expect(ratio(preset[mode].on, preset[mode].accent)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
  it('the old chalk-on-dim pairing really did fail for 4 presets (regression record)', () => {
    const failing = ACCENT_PRESETS.filter(
      (p) => ratio('#F3F0E7', p.dark.dim) < 4.5,
    ).map((p) => p.id);
    expect(failing.sort()).toEqual(['forest', 'plum', 'rose', 'teal']);
  });
  it('globals.css has no chalk override rule', () => {
    const css = read('src/app/globals.css');
    expect(css).not.toContain('.dark .btn-primary,');
    expect(css).not.toMatch(/\.dark \.bg-accent\.text-accent-on \{/);
  });
});

describe('UX-3 / UX-11: semantic label pairings', () => {
  it('black labels on emerald/sky/WhatsApp fills clear AA', () => {
    expect(ratio('#000000', '#10B981')).toBeGreaterThanOrEqual(4.5); // emerald-500 8.28
    expect(ratio('#000000', '#059669')).toBeGreaterThanOrEqual(4.5); // emerald-600/WhatsApp 5.57
    expect(ratio('#000000', '#0EA5E9')).toBeGreaterThanOrEqual(4.5); // sky-500 7.58
    expect(ratio('#000000', '#858076')).toBeGreaterThanOrEqual(4.5); // sage 5.35
  });
  it('danger-on tokens clear AA on solid danger in both themes', () => {
    expect(ratio('#FFFFFF', '#B42318')).toBeGreaterThanOrEqual(4.5); // light 6.57
    expect(ratio('#3A1714', '#F87171')).toBeGreaterThanOrEqual(4.5); // dark 5.78
    const css = read('src/app/globals.css');
    expect(css).toContain('--danger-on: #FFFFFF');
    expect(css).toContain('--danger-on: #3A1714');
  });
  it('info token clears AA on card + page in both themes', () => {
    expect(ratio('#1D4ED8', '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#1D4ED8', '#F3F0E7')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#93C5FD', '#242823')).toBeGreaterThanOrEqual(4.5);
    expect(ratio('#93C5FD', '#121411')).toBeGreaterThanOrEqual(4.5);
    const config = read('tailwind.config.js');
    expect(config).toContain("info: 'rgb(var(--info) / <alpha-value>)'");
    expect(config).not.toContain("'#3b82f6'");
  });
});

describe('UX-1: back routing decision', () => {
  const base = { handled: false, stackLength: 1, activeTab: 'home' as const, now: 10_000, lastBackPressAt: 0 };
  it('handled (modal/handler) wins over everything', () => {
    expect(decideBackAction({ ...base, handled: true, stackLength: 5 })).toBe('handled');
  });
  it('stack pops before home/exit logic', () => {
    expect(decideBackAction({ ...base, stackLength: 3, activeTab: 'meals' })).toBe('pop-stack');
  });
  it('non-home root goes home', () => {
    expect(decideBackAction({ ...base, activeTab: 'workout' })).toBe('go-home');
  });
  it('root home: first press prompts, second within 2s exits, stale press prompts again', () => {
    expect(decideBackAction(base)).toBe('prompt-exit');
    expect(decideBackAction({ ...base, lastBackPressAt: 9_000 })).toBe('exit');
    expect(decideBackAction({ ...base, lastBackPressAt: 7_999 })).toBe('prompt-exit');
  });
  it('native listener is wired and guarded', () => {
    const nav = read('src/lib/navigation.tsx');
    expect(nav).toContain("App.addListener('backButton'");
    expect(nav).toContain('Capacitor.isNativePlatform()');
    expect(nav).toContain('closeTopmostModal()');
  });
});

describe('UX-4/8/10/14 systemic pins', () => {
  it('Chip and btn floors are 44px', () => {
    expect(read('src/components/ui/Chip.tsx')).toContain('min-h-[44px]');
    const css = read('src/app/globals.css');
    expect(css).toContain('@apply w-11 h-11');
    expect(css).not.toMatch(/\.btn-(ghost|danger) \{[^}]*min-height: 40px/);
  });
  it('no 10px text remains', () => {
    const { execSync } = require('node:child_process') as typeof import('node:child_process');
    const hits = execSync(
      "grep -rn 'text-\\[0.625rem\\]\\|text-\\[10px\\]' src/ || true",
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(hits.trim()).toBe('');
  });
  it('keyboard scroll is inherited by every modal via useModalA11y', () => {
    expect(read('src/lib/use-modal-a11y.ts')).toContain(
      'useKeyboardScrollIntoView(containerRef, isOpen)',
    );
  });
  it('page top padding consumes safe-area-inset-top', () => {
    expect(read('src/app/globals.css')).toContain(
      'padding-top: calc(0.75rem + env(safe-area-inset-top, 0px))',
    );
  });
});

