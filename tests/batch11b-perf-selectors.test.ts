/**
 * Batch 11b — PERF-10 remainder + PERF-12 remainder (pre-Play audit §3).
 *
 * PERF-10: the last 10 whole-store `useStore()` subscriptions converted
 * to `useShallow` selectors (Batch 9 pattern). Whole-store subscribers
 * re-render on every unrelated store write. Pin: no no-arg `useStore()`
 * anywhere in src/, and each converted file selects via useShallow.
 * PostWorkoutTakeModal still needs the whole state for the AI user
 * context — it reads `useStore.getState()` imperatively at call time
 * instead of subscribing.
 *
 * PERF-12: hero JPEG (532 KB) gets a WebP variant (q85, same 768×1376,
 * ~31 KB) and the 540px logo PNG (72 KB, displayed at 64px) gets 128px
 * WebP/PNG variants — both wired via <picture> with the originals kept
 * as fallback (PWA icons untouched).
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

const CONVERTED = [
  'src/components/ChallengesSheet.tsx',
  'src/components/FriendChallengesSection.tsx',
  'src/components/MeetAttemptPlannerModal.tsx',
  'src/components/Onboarding.tsx',
  'src/components/PRsPage.tsx',
  'src/components/PostWorkoutTakeModal.tsx',
  'src/components/ProgressChart.tsx',
  'src/components/ScanMealModal.tsx',
  'src/components/WorkoutDetailsView.tsx',
  'src/components/ui/ThemeToggle.tsx',
];

describe('PERF-10 — no whole-store subscriptions remain', () => {
  it('each converted file selects fields via useShallow', () => {
    for (const file of CONVERTED) {
      const src = read(file);
      expect(src, file).toContain("import { useShallow } from 'zustand/react/shallow';");
      expect(src, file).toContain('useShallow((s) => ({');
      expect(src, file).not.toContain('useStore()');
    }
  });

  it('no src file subscribes to the whole store', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && fs.readFileSync(full, 'utf8').includes('useStore()')) {
          offenders.push(path.relative(process.cwd(), full));
        }
      }
    };
    walk(path.join(process.cwd(), 'src'));
    expect(offenders).toEqual([]);
  });

  it('PostWorkoutTakeModal reads whole state imperatively for the AI take', () => {
    const src = read('src/components/PostWorkoutTakeModal.tsx');
    expect(src).toContain('fetchPostWorkoutTake(useStore.getState(), completedWorkout)');
  });
});

describe('PERF-12 — optimized hero/logo variants (P2-P6: dead fallbacks removed)', () => {
  it('hero serves WebP only, lazy + dimensions kept, JPEG deleted', () => {
    const src = read('src/components/WorkoutDetailsView.tsx');
    expect(src).toContain('<source srcSet="/images/splash-athlete.webp" type="image/webp" />');
    expect(src).toContain('src="/images/splash-athlete.webp"');
    expect(src).not.toContain('splash-athlete.jpg');
    expect(src).toContain('loading="lazy"');
    const webp = fs.statSync(path.join(process.cwd(), 'public/images/splash-athlete.webp'));
    expect(webp.size).toBeLessThan(532382 / 10);
    expect(fs.existsSync(path.join(process.cwd(), 'public/images/splash-athlete.jpg'))).toBe(false);
  });

  it('auth screens serve 128px logo variants, full-size PNG deleted', () => {
    for (const file of [
      'src/components/onboarding/LoginScreen.tsx',
      'src/components/onboarding/CreateAccountScreen.tsx',
    ]) {
      const src = read(file);
      expect(src, file).toContain('<source srcSet="/ascend-logo-128.webp" type="image/webp" />');
      expect(src, file).toContain('src="/ascend-logo-128.png"');
      expect(src, file).not.toContain('src="/ascend-logo.png"');
    }
    const variant = fs.statSync(path.join(process.cwd(), 'public/ascend-logo-128.png'));
    expect(variant.size).toBeLessThan(72491 / 4);
    expect(fs.existsSync(path.join(process.cwd(), 'public/ascend-logo-128.webp'))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), 'public/ascend-logo.png'))).toBe(false);
  });
});
