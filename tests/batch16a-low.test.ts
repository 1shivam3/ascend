/**
 * Batch 16a — Phase-3 persona LOWs:
 *  P3-R2 AppShell English tab-label flash on Hindi cold start
 *  P3-P3 protein target diet-blind / feasibility
 *  P3-A4 micro-plates 0.25 kg / 1.25 lb
 *  P3-A5 warmup ramp duplicate empty bar
 *  P3-A6 voice plate slang + spoken decimals
 *  P3-I2 plate-modal ~20px targets
 *  P3-I4 320px × 250% fixed grid-cols-3 (ActiveWorkoutScreen)
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculatePlates, buildWarmupRamp } from '../src/lib/plate-calculator';
import {
  assessProteinFeasibility,
  calculateRecommendedMacroGoals,
  dietForProteinTarget,
} from '../src/lib/macros';
import { resolveDietForSuggestions } from '../src/lib/nutrition-coach';
import { normalizeVoiceTranscript, parseHinglishWorkoutVoice } from '../src/lib/voice-logger';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

describe('P3-R2 AppShell labels follow <html lang>, stamped pre-paint', () => {
  const shell = read('src/components/AppShell.tsx');
  const css = read('src/app/globals.css');
  const themeInit = read('public/theme-init.js');

  it('ships both label languages, Hindi pinned to the hi dictionary nav.*', () => {
    for (const key of ['nav.today', 'nav.train', 'nav.progress', 'nav.fuel', 'nav.you'] as const) {
      expect(shell).toContain(`'${en[key]}'`);
      expect(shell).toContain(`'${hi[key]}'`);
    }
    expect(shell).toContain('shell-label-en');
    expect(shell).toContain('shell-label-hi');
  });

  it('CSS hides Hindi by default and swaps under html[lang=hi]', () => {
    expect(css).toMatch(/\.shell-label-hi\s*\{\s*display:\s*none/);
    expect(css).toMatch(/html\[lang='hi'\] \.shell-label-hi\s*\{\s*display:\s*inline/);
    expect(css).toMatch(/html\[lang='hi'\] \.shell-label-en\s*\{\s*display:\s*none/);
  });

  it('theme-init stamps lang from the persisted preference before paint', () => {
    expect(themeInit).toContain('uiPreferences.language');
    expect(themeInit).toContain("setAttribute('lang', lang)");
  });
});

describe('P3-P3 protein target is diet-aware with a feasibility cap', () => {
  const loseFat = (diet?: Parameters<typeof calculateRecommendedMacroGoals>[6]) =>
    calculateRecommendedMacroGoals(70, 'lose_fat', 'female', 165, 27, 'light', diet);

  it('vegetarian lose_fat caps 2.2 -> 2.0 g/kg; vegan -> 1.8', () => {
    expect(loseFat('vegetarian').proteinG).toBe(140);
    expect(loseFat('eggitarian').proteinG).toBe(140);
    expect(loseFat('vegan').proteinG).toBe(126);
  });

  it('non-vegetarian keeps 2.2 g/kg; unanswered caps vegan-safe 1.8', () => {
    // Batch 17 diet LOW: unknown diet no longer prescribes 2.2
    // beside a plant-only suggestion pool; answering lifts it.
    expect(loseFat('non_vegetarian').proteinG).toBe(154);
    expect(loseFat('unknown').proteinG).toBe(126);
    expect(loseFat(undefined).proteinG).toBe(126);
  });

  it('goals at/below the cap are untouched (build_muscle 1.8)', () => {
    const veg = calculateRecommendedMacroGoals(70, 'build_muscle', 'female', 165, 27, 'light', 'vegetarian');
    const nonVeg = calculateRecommendedMacroGoals(70, 'build_muscle', 'female', 165, 27, 'light', 'non_vegetarian');
    expect(veg.proteinG).toBe(nonVeg.proteinG);
  });

  it('capped targets stay Atwater-consistent', () => {
    const g = loseFat('vegan');
    expect(g.calories).toBe(g.proteinG * 4 + (g.carbsG ?? 0) * 4 + (g.fatG ?? 0) * 9);
  });

  it('feasibility assessment reports cap + demanding flag', () => {
    expect(assessProteinFeasibility(2.2, 'vegetarian')).toEqual({
      requestedPerKg: 2.2,
      prescribedPerKg: 2.0,
      capped: true,
      demanding: true,
    });
    expect(assessProteinFeasibility(2.2, 'non_vegetarian').capped).toBe(false);
    expect(assessProteinFeasibility(1.6, 'vegan').demanding).toBe(false);
  });

  it('provenance: seeded default is unanswered, picked/legacy-restrictive count', () => {
    expect(dietForProteinTarget({ dietPreference: 'non_vegetarian', dietPreferenceSource: 'default' })).toBe('unknown');
    expect(dietForProteinTarget({ dietPreference: 'vegetarian', dietPreferenceSource: 'user' })).toBe('vegetarian');
    expect(dietForProteinTarget({ dietPreference: 'vegan' })).toBe('vegan');
    expect(dietForProteinTarget({ dietPreference: 'non_vegetarian' })).toBe('unknown');
    expect(dietForProteinTarget(null)).toBe('unknown');
    // Suggestion pool and protein target share one provenance rule.
    for (const profile of [
      { dietPreference: 'vegetarian', dietPreferenceSource: 'user' },
      { dietPreference: 'non_vegetarian', dietPreferenceSource: 'default' },
      { dietPreference: 'eggitarian' },
      null,
    ] as const) {
      expect(resolveDietForSuggestions(profile)).toBe(dietForProteinTarget(profile));
    }
  });

  it('every derivation call site passes a diet (no diet-blind path left)', () => {
    for (const f of [
      'src/lib/effective-goals.ts',
      'src/lib/store.ts',
      'src/lib/coach-action-executor.ts',
      'src/components/MealsPage.tsx',
      'src/components/FuelPrefsPrompt.tsx',
      'src/components/GoalSelectorModal.tsx',
    ]) {
      const src = read(f);
      const calls = src.match(/calculateRecommendedMacroGoals\(/g) ?? [];
      const dietArgs = src.match(/dietForProteinTarget\(|^\s*dietPreference$|diet \?\? resolveDietForSuggestions/gm) ?? [];
      expect(dietArgs.length, f).toBeGreaterThanOrEqual(calls.length);
    }
  });
});

describe('P3-A4 micro-plates', () => {
  it('0.25 kg/side loads 20.5 kg exactly on a 20 kg bar', () => {
    const r = calculatePlates(20.5, 20, 'kg');
    expect(r.totalLoadedWeight).toBe(20.5);
    expect(r.remainder).toBe(0);
    expect(r.plates).toEqual([expect.objectContaining({ weight: 0.25, count: 1 })]);
  });

  it('1.25 lb/side loads 47.5 lb exactly on a 45 lb bar', () => {
    const r = calculatePlates(47.5, 45, 'lbs');
    expect(r.totalLoadedWeight).toBe(47.5);
    expect(r.remainder).toBe(0);
    expect(r.plates).toEqual([expect.objectContaining({ weight: 1.25, count: 1 })]);
  });

  it('conventional loadings unchanged (100 kg, 225 lb, 23 kg exact-change)', () => {
    expect(calculatePlates(100, 20, 'kg').plates.map((p) => [p.weight, p.count])).toEqual([
      [25, 1],
      [15, 1],
    ]);
    expect(calculatePlates(225, 45, 'lbs').plates.map((p) => [p.weight, p.count])).toEqual([[45, 2]]);
    const r23 = calculatePlates(23, 20, 'kg');
    expect(r23.totalLoadedWeight).toBe(23);
    expect(r23.remainder).toBe(0);
  });
});

describe('P3-A5 warmup ramp has no duplicate weights', () => {
  it('light target: empty bar appears once (30 kg on 20 kg bar)', () => {
    const ramp = buildWarmupRamp(30, 20, 'kg');
    const weights = ramp.map((s) => s.weight);
    expect(weights).toEqual([...new Set(weights)]);
    expect(weights[0]).toBe(20);
    expect(weights[weights.length - 1]).toBe(30);
    expect(weights.filter((w) => w === 20)).toHaveLength(1);
  });

  it('just above the bar still ramps bar -> work with no dupes', () => {
    expect(buildWarmupRamp(22.5, 20, 'kg').map((s) => s.weight)).toEqual([20, 22.5]);
    expect(buildWarmupRamp(50, 45, 'lbs').map((s) => s.weight)).toEqual([45, 50]);
  });

  it('heavy target keeps the full 5-step ramp, strictly increasing', () => {
    const weights = buildWarmupRamp(140, 20, 'kg').map((s) => s.weight);
    expect(weights).toEqual([20, 70, 97.5, 120, 140]);
  });

  it('target at/below bar or non-finite -> no ramp', () => {
    expect(buildWarmupRamp(20, 20, 'kg')).toEqual([]);
    expect(buildWarmupRamp(15, 20, 'kg')).toEqual([]);
    expect(buildWarmupRamp(Number.NaN, 20, 'kg')).toEqual([]);
  });

  it('modal renders the shared builder, not its own fixed ramp', () => {
    const modal = read('src/components/PlateCalculatorModal.tsx');
    expect(modal).toContain('buildWarmupRamp(targetWeight, barWeight, unit)');
  });
});

describe('P3-A6 voice plate slang + spoken decimals', () => {
  it('spoken decimals fold to a decimal weight', () => {
    expect(normalizeVoiceTranscript('eighty two point five pe five')).toContain('82.5');
    const r = parseHinglishWorkoutVoice('bench eighty two point five pe five', 'Bench Press', 'kg');
    expect(r).toMatchObject({ weight: 82.5, reps: 5, unit: 'kg' });
    const digitByDigit = parseHinglishWorkoutVoice('squat 82 point 2 5 pe 3', 'Squat', 'kg');
    expect(digitByDigit).toMatchObject({ weight: 82.25, reps: 3 });
    const rpe = parseHinglishWorkoutVoice('bench 80 pe 5 rpe eight point five', 'Bench Press', 'kg');
    expect(rpe).toMatchObject({ weight: 80, reps: 5, rpe: 8.5 });
  });

  it('plate slang in lbs: two plates = 225, a plate and a quarter = 157.5', () => {
    expect(parseHinglishWorkoutVoice('bench two plates pe three', 'Bench Press', 'lbs')).toMatchObject({
      weight: 225,
      reps: 3,
      unit: 'lbs',
    });
    expect(parseHinglishWorkoutVoice('bench a plate and a quarter pe five', 'Bench Press', 'lbs')).toMatchObject({
      weight: 157.5,
      reps: 5,
    });
    expect(parseHinglishWorkoutVoice('deadlift three plates pe one', 'Deadlift', 'lbs')).toMatchObject({
      weight: 315,
      reps: 1,
    });
  });

  it('plate slang in kg: two plates = 100, two and a half plates = 120', () => {
    expect(parseHinglishWorkoutVoice('squat two plates pe five', 'Squat', 'kg')).toMatchObject({
      weight: 100,
      reps: 5,
      unit: 'kg',
    });
    expect(parseHinglishWorkoutVoice('squat two and a half plates pe three', 'Squat', 'kg')).toMatchObject({
      weight: 120,
      reps: 3,
    });
  });

  it('explicit spoken unit wins over profile for slang; empty bar = bar', () => {
    expect(parseHinglishWorkoutVoice('bench two plates lbs pe three', 'Bench Press', 'kg')).toMatchObject({
      weight: 225,
      unit: 'lbs',
    });
    expect(parseHinglishWorkoutVoice('bench empty bar pe ten', 'Bench Press', 'kg')).toMatchObject({
      weight: 20,
      reps: 10,
    });
    expect(parseHinglishWorkoutVoice('bench just the bar pe ten', 'Bench Press', 'lbs')).toMatchObject({
      weight: 45,
      reps: 10,
      unit: 'lbs',
    });
  });

  it('existing forms still parse (no slang/decimal regression)', () => {
    expect(parseHinglishWorkoutVoice('bench 80 pe 5', 'Bench Press', 'kg')).toMatchObject({ weight: 80, reps: 5 });
    expect(parseHinglishWorkoutVoice('bench 82.5 pe 5', 'Bench Press', 'kg')).toMatchObject({ weight: 82.5, reps: 5 });
  });
});

describe('P3-I2 plate-modal targets are >=44px', () => {
  const modal = read('src/components/PlateCalculatorModal.tsx');
  it('quick-step chips, hide/show, load-plates and steppers carry min-h-[44px]', () => {
    // close, 2 preset, 2 steppers, 2 chips, bar presets, hide/show, load
    expect((modal.match(/min-h-\[44px\]/g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect(modal).not.toContain('className="flex-1 py-1 rounded');
    expect(modal).not.toContain('hover:underline"');
    expect(modal).not.toContain('px-2 py-0.5 rounded');
  });
});

describe('P3-I4 ActiveWorkoutScreen grids collapse instead of crushing', () => {
  const src = read('src/components/ActiveWorkoutScreen.tsx');
  it('no fixed grid-cols-3 remains; both grids use rem-floor auto-fit', () => {
    expect(src).not.toContain('grid-cols-3');
    expect(
      (src.match(/grid-cols-\[repeat\(auto-fit,minmax\(min\(100%,6rem\),1fr\)\)\]/g) ?? []).length,
    ).toBe(2);
  });
});
