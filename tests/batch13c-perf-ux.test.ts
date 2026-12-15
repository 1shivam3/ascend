/**
 * Batch 13c — Phase-2 performance + UX findings P2-P1, P2-P2,
 * P2-U1..U4 (+ reopened PERF-4 / UX-4 remainder).
 *
 * Contrast ratios are recomputed from hex values with the WCAG
 * luminance formula (src/lib/accent-themes contrastRatio), never
 * copied from comments. Source scans pin the systemic fixes so a
 * future bare bright-text class, unpaired accent-dim hover, or
 * sub-44px target fails here instead of in the next audit.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ACCENT_PRESETS, contrastRatio, deriveCustomAccent } from '../src/lib/accent-themes';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';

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

// ── P2-P1 / PERF-4: idle preload must not download supabase-js ─────
describe('P2-P1: guest idle preload carries no supabase-js', () => {
  it('ReportAIModal + FeedbackModal dynamic-import getSupabase on submit only', () => {
    for (const f of ['src/components/ReportAIModal.tsx', 'src/components/FeedbackModal.tsx']) {
      const src = read(f);
      expect(src, f).not.toContain("from '@/lib/supabase/client'");
      expect(src, f).toContain("await import('@/lib/supabase/client')");
    }
  });

  it('no component statically imports the supabase client except the delete-account route surface', () => {
    // DeleteAccountView is owned by another batch (do-not-touch) and
    // is only reachable via its own /delete-account route — it is
    // in no tab chunk and never idle-preloaded.
    const offenders = srcFiles()
      .filter((p) => rel(p).startsWith('src/components/') || rel(p).startsWith('src/features/'))
      .filter((p) => read(rel(p)).includes("from '@/lib/supabase/client'"))
      .map(rel);
    expect(offenders).toEqual(['src/components/DeleteAccountView.tsx']);
  });

  it('ClientApp preload is gated on a profile; Settings on session evidence', () => {
    const src = read('src/components/ClientApp.tsx');
    expect(src).toContain('const hasProfile = Boolean(profile);');
    expect(src).toContain('if (typeof window === \'undefined\' || !hasProfile) return;');
    expect(src).toContain('}, [hasProfile]);');
    expect(src).toContain('hasStoredSupabaseSession()');
    // Preload failures must not surface as unhandled rejections.
    expect(src).toContain(".catch(swallow)");
  });
});

// ── P2-P2: rest tick isolated to leaves ────────────────────────────
describe('P2-P2: rest timer tick does not re-render screen roots', () => {
  it('hook is an external store; snapshot subscription is leaf-only API', () => {
    const hook = read('src/lib/use-rest-timer.ts');
    expect(hook).toContain('useSyncExternalStore(timer.subscribe, timer.getSnapshot, timer.getSnapshot)');
    expect(hook).not.toContain('useReducer');
    expect(hook).toContain('export function useRestTimerSnapshot');
  });

  it('ActiveWorkoutScreen root reads no tick state; leaves subscribe', () => {
    const src = read('src/components/ActiveWorkoutScreen.tsx');
    const root = src.slice(src.indexOf('export default function ActiveWorkoutScreen'));
    expect(root).not.toContain('useRestTimerSnapshot(');
    expect(root).not.toContain('restSecondsLeft');
    expect(root).not.toContain('restTimer.secondsLeft');
    expect(root).not.toContain('restTimer.status');
    // Both leaves exist and subscribe.
    expect(src).toContain('function RestTimerPill(');
    expect(src).toContain('function RestTimerCountdown(');
    expect(src.match(/useRestTimerSnapshot\(timer\)/g)).toHaveLength(2);
  });

  it('WorkoutPage root reads no tick state; RestTimerBar leaf subscribes', () => {
    const src = read('src/components/WorkoutPage.tsx');
    const root = src.slice(src.indexOf('export default function WorkoutPage'));
    expect(root).not.toContain('useRestTimerSnapshot(');
    expect(root).not.toContain('restTimer.secondsLeft');
    expect(root).not.toContain('restTimer.status');
    expect(src).toContain('function RestTimerBar(');
    expect(src.match(/useRestTimerSnapshot\(timer\)/g)).toHaveLength(1);
  });
});

// ── P2-U1: Android back during a run ───────────────────────────────
describe('P2-U1: back during RunSessionScreen pauses + confirms', () => {
  const src = read('src/components/RunSessionScreen.tsx');
  it('registers a priority-100 back handler that pauses and confirms', () => {
    expect(src).toContain('registerBackHandler(() => {');
    expect(src).toContain('}, 100);');
    expect(src).toContain("if (player.status === 'running') dispatch({ type: 'pause' });");
    expect(src).toContain('setShowDiscardConfirm(true)');
    expect(src).toContain('<ConfirmationModal');
  });
  it('onCancel is reachable only from the confirm, never directly from back/Escape/X', () => {
    expect(src).not.toContain('useEscapeToClose(!finished, onCancel)');
    expect(src).not.toContain('onClick={onCancel}');
    // Exactly one call site: the ConfirmationModal onConfirm.
    expect(src.match(/onCancel\(\)/g)).toHaveLength(1);
  });
  it('discard copy exists in en + hi (i18n parity for new keys)', () => {
    for (const k of ['run.discardTitle', 'run.discardMsg', 'run.discardConfirm', 'run.keepRunning'] as const) {
      expect(en[k], `en ${k}`).toBeTruthy();
      expect(hi[k], `hi ${k}`).toBeTruthy();
    }
  });
});

// ── P2-U3: hover/active accent-dim AA ──────────────────────────────
describe('P2-U3: on-dim label clears AA on dim, all presets × themes', () => {
  for (const preset of ACCENT_PRESETS) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${preset.id} ${mode}: onDim on dim ≥4.5:1`, () => {
        expect(ratio(preset[mode].onDim, preset[mode].dim)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
  it('the old on-on-dim pairing really did fail for 5 combos (regression record)', () => {
    const failing = ACCENT_PRESETS.flatMap((p) =>
      (['light', 'dark'] as const)
        .filter((m) => ratio(p[m].on, p[m].dim) < 4.5)
        .map((m) => `${p.id}-${m}`),
    );
    expect(failing.sort()).toEqual([
      'cobalt-dark', 'plum-dark', 'rose-dark', 'vermilion-dark', 'vermilion-light',
    ]);
  });
  it('custom accents derive an AA onDim for any hex (both modes)', () => {
    for (const hex of ['#E44427', '#2563EB', '#FFEB00', '#7C3AED', '#0EA5E9', '#F43F5E', '#22C55E', '#808080']) {
      for (const mode of ['light', 'dark'] as const) {
        const derived = deriveCustomAccent(hex, mode);
        expect(derived, `${hex} ${mode}`).not.toBeNull();
        expect(ratio(derived!.variant.onDim, derived!.variant.dim)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it('every hover/active accent-dim site pairs the on-dim label; no brightness hover remains', () => {
    const offenders: string[] = [];
    for (const p of srcFiles()) {
      read(rel(p)).split('\n').forEach((line, i) => {
        if (line.includes('hover:bg-accent-dim') && !line.includes('hover:text-accent-on-dim')) {
          offenders.push(`${rel(p)}:${i + 1} hover`);
        }
        if (line.includes('active:bg-accent-dim') && !line.includes('active:text-accent-on-dim')) {
          offenders.push(`${rel(p)}:${i + 1} active`);
        }
        if (line.includes('hover:brightness-')) offenders.push(`${rel(p)}:${i + 1} brightness`);
      });
    }
    expect(offenders).toEqual([]);
    // btn-primary (globals) uses the same pairing — brightness-105
    // failed rose-light at 4.32:1, so it is not an AA hover.
    expect(read('src/app/globals.css')).toContain('hover:bg-accent-dim hover:text-accent-on-dim');
    expect(read('tailwind.config.js')).toContain("'on-dim': 'var(--accent-on-dim)'");
  });
});

// ── P2-U2: bright -400/-500/-600 text AA in light theme ────────────
// Tailwind palette hexes for the remapped hues: light shade is used
// bare, dark shade behind dark:. Surfaces: white card #FFFFFF,
// chalk page #F3F0E7, sunken #E8E5DC, worst tint = hue-500 at 20%
// over chalk; dark card #242823, elevated #2E322D, tint over card.
const HUES: Record<string, { light: string; dark: string; fill500: string }> = {
  emerald: { light: '#065F46', dark: '#34D399', fill500: '#10B981' }, // 800 / 400
  amber: { light: '#92400E', dark: '#FBBF24', fill500: '#F59E0B' }, //   800 / 400
  sky: { light: '#075985', dark: '#38BDF8', fill500: '#0EA5E9' }, //     800 / 400
  rose: { light: '#9F1239', dark: '#FDA4AF', fill500: '#F43F5E' }, //    800 / 300
  red: { light: '#991B1B', dark: '#FCA5A5', fill500: '#EF4444' }, //     800 / 300
  purple: { light: '#7E22CE', dark: '#C084FC', fill500: '#A855F7' }, //  700 / 400
  cyan: { light: '#155E75', dark: '#22D3EE', fill500: '#06B6D4' }, //    800 / 400
  blue: { light: '#1D4ED8', dark: '#60A5FA', fill500: '#3B82F6' }, //    700 / 400
  orange: { light: '#9A3412', dark: '#FB923C', fill500: '#F97316' }, //  800 / 400
};
const blend = (fg: string, alpha: number, bg: string) =>
  '#' +
  [1, 3, 5]
    .map((i) =>
      Math.round(alpha * parseInt(fg.slice(i, i + 2), 16) + (1 - alpha) * parseInt(bg.slice(i, i + 2), 16))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

describe('P2-U2: remapped bright-text shades clear AA on every surface', () => {
  for (const [hue, { light, dark, fill500 }] of Object.entries(HUES)) {
    it(`${hue}: light shade ≥4.5 on white/chalk/sunken/tint, dark shade ≥4.5 on card/elevated/tint`, () => {
      for (const bg of ['#FFFFFF', '#F3F0E7', '#E8E5DC', blend(fill500, 0.2, '#F3F0E7')]) {
        expect(ratio(light, bg), `${hue} light on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const bg of ['#242823', '#2E322D', blend(fill500, 0.2, '#242823')]) {
        expect(ratio(dark, bg), `${hue} dark on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
  it('the old bare -400 shades really did fail on white (regression record)', () => {
    expect(ratio('#34D399', '#FFFFFF')).toBeLessThan(2); // emerald-400 1.92
    expect(ratio('#FBBF24', '#FFFFFF')).toBeLessThan(2); // amber-400 1.67
    expect(ratio('#38BDF8', '#FFFFFF')).toBeLessThan(2.5); // sky-400 2.14
    expect(ratio('#FB7185', '#FFFFFF')).toBeLessThan(3); // rose-400 2.69
  });
  it('no bare bright text class remains outside documented exemptions', () => {
    // Exemptions: DeleteAccountView + legal pages are owned by
    // another batch this cycle (do-not-touch) — their 11 sites are
    // reported as remainder, not silently dropped. The FormCoach
    // chip sits on bg-black/70 in BOTH themes, where sky-400 is
    // 9.9:1 and the light shade would fail.
    const exemptFiles = new Set([
      'src/components/DeleteAccountView.tsx',
      'src/app/privacy/page.tsx',
      'src/app/terms/page.tsx',
      'src/app/disclaimer/page.tsx',
    ]);
    const bare =
      /(?<!dark:)(?<!dark:hover:)(?<!dark:focus:)(?<!dark:group-hover:)(?:hover:|focus:|active:|group-hover:)?text-(?:emerald|amber|sky|rose|red|purple|cyan|blue|orange)-(?:400|500|600)\b/g;
    const offenders: string[] = [];
    for (const p of srcFiles()) {
      if (exemptFiles.has(rel(p))) continue;
      read(rel(p)).split('\n').forEach((line, i) => {
        if (line.includes('bg-black/70')) return;
        // Strip dark: variants first — dark:text-*-400 is the
        // intended dark shade, including stacked dark:group-hover:.
        const stripped = line.replace(/dark:[^\s"'`]+/g, '');
        for (const m of stripped.matchAll(bare)) offenders.push(`${rel(p)}:${i + 1} ${m[0]}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});

// ── P2-U4 / UX-4 remainder: sub-44px targets ───────────────────────
describe('P2-U4: interactive targets meet the 44px floor', () => {
  it('named UX-4 chips + destructive delete are 44px', () => {
    expect(read('src/components/CoachBlockModal.tsx')).toContain(
      'px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors min-h-[44px]',
    );
    expect(read('src/components/CoachChatTab.tsx')).toContain(
      'px-3 py-1.5 rounded-full border text-xs font-bold transition-colors min-h-[44px]',
    );
    const body = read('src/components/BodyMetricsModal.tsx');
    expect(body).toContain('p-1 min-h-[44px] min-w-[44px]');
    expect(body).not.toContain('min-h-[28px]');
  });

  it('scan: every cursor-pointer py-1/1.5/2 or p-1/1.5/2 line carries the 44px floor', () => {
    // The audit scan (82 lines at py-1/1.5 + p-1/1.5) extended to
    // py-2/p-2 (51 more, ~32-36px tall). Inline-text links inside
    // sentences carry no padding token and are WCAG inline-exempt;
    // they are enumerated in the batch report, not pinned here.
    const token = /(?<![\w-])(py-1|py-1\.5|py-2|p-1|p-1\.5|p-2)(?![\w.-])/;
    const offenders: string[] = [];
    for (const p of srcFiles()) {
      if (!p.endsWith('.tsx')) continue;
      read(rel(p)).split('\n').forEach((line, i) => {
        if (!line.includes('cursor-pointer') || !token.test(line)) return;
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
        offenders.push(`${rel(p)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('no tap-40 (40px hit area) remains; no sub-44 min-height remains outside tap-44', () => {
    const offenders: string[] = [];
    for (const p of srcFiles()) {
      if (!p.endsWith('.tsx')) continue;
      read(rel(p)).split('\n').forEach((line, i) => {
        if (line.includes('tap-40')) offenders.push(`${rel(p)}:${i + 1} tap-40`);
        if (/min-h-\[(28|32|36|40)px\]/.test(line) && !line.includes('tap-44')) {
          offenders.push(`${rel(p)}:${i + 1} sub-44 min-h`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
