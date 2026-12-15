import { describe, it, expect } from 'vitest';
// Batch 5b: exact-value pins from the pre-Play audit
// (section-1-functionality.md, "Missing tests"). The report's second
// describe holds regressions for FUNC-79/80/81/104/105/106/107,
// which belong to Batches 11/12 — those tests are added with their
// fixes, not here, so this file stays green on current code.
import { calculateDOTS, getDOTSClassification, getBigThreeStats } from '../src/lib/dots';
import {
  calculateOneRepMax, suggestLoad, getLiftLevel, getNextLevelInfo,
} from '../src/lib/strength-standards';
import {
  calculateMaintenanceCalories, calculateRecommendedMacroGoals, scaleMacroGoalsToCalories,
} from '../src/lib/macros';
import { calculatePlates } from '../src/lib/plate-calculator';
import { kgToLbs, lbsToKg, normalizeWeightToKg } from '../src/lib/units';
import { getLevel, progressToNext } from '../src/lib/xp-system';
import { calculateStreak } from '../src/lib/streak-freeze';
import { getWeekRange } from '../src/lib/formatters';
import type { PersonalRecord } from '../src/lib/types';

const pr = (exercise: string, oneRepMax: number): PersonalRecord => ({
  id: exercise, exercise, weightKg: oneRepMax, weightLbs: oneRepMax * 2.20462,
  reps: 1, oneRepMax, date: '2026-10-01',
});

describe('exact-value pins (pass on current code)', () => {
  it('DOTS exact: 80kg male, 500kg total', () => {
    // denom = -307.75076 +24.0900756*80 -0.1918759221*80^2
    //         +0.0007391293*80^3 -0.000001093*80^4 = 725.11
    // 500/725.11*500 = 344.8
    expect(calculateDOTS(80, 500, 'male')).toBe(344.8);
    // Female 60/350: denom 451.04 -> 350/451.04*500 = 388.0
    expect(calculateDOTS(60, 350, 'female')).toBe(388.0);
    expect(calculateDOTS(80, 500, 'other')).toBe(0);
  });

  it('DOTS tier boundaries are inclusive at the threshold', () => {
    expect(getDOTSClassification(560).tier).toBe('WORLD CLASS');
    expect(getDOTSClassification(559.9).tier).toBe('ELITE');
    expect(getDOTSClassification(300).tier).toBe('INTERMEDIATE');
    expect(getDOTSClassification(299.9).tier).toBe('DEVELOPING');
  });

  it('1RM dampening boundary: 10 -> 11 -> 20 reps', () => {
    expect(calculateOneRepMax(100, 10)).toBeCloseTo(133.33, 2); // 100*(1+10/30)
    expect(calculateOneRepMax(100, 11)).toBeCloseTo(135.56, 2); // 100*(1+1/3+1/45)
    expect(calculateOneRepMax(100, 20)).toBeCloseTo(155.56, 2); // 100*(1+1/3+10/45)
  });

  it('suggestLoad exact values', () => {
    // eff reps 5+(10-8)=7, divisor 1+7/30=1.2333, 100/1.2333=81.08 -> 80 (2.5 step)
    expect(suggestLoad(100, 5, 8, 'kg')).toBe(80);
    // 100kg=220.462lb, 220.462/1.2333=178.75 -> 180 (5 step)
    expect(suggestLoad(100, 5, 8, 'lbs')).toBe(180);
    // eff 15, divisor 1+1/3+5/45=1.4444, 100/1.4444=69.23 -> 70
    expect(suggestLoad(100, 15, 10, 'kg')).toBe(70);
  });

  it('lift level exact interpolation', () => {
    // Bench ratio 80/80=1.0, segment L20(0.75)-L35(1.15):
    // 20 + (1.0-0.75)/(0.40)*15 = 29.375 -> 29
    expect(getLiftLevel('Bench Press', 80, 80, 'male').level).toBe(29);
    expect(getLiftLevel('Bench Press', 60, 80, 'male').level).toBe(20);
    expect(getLiftLevel('Bench Press', 196, 80, 'male').level).toBe(100);
    // Female bench 40/60=0.667; standards x0.58: L35=1.15*0.58=0.667 -> 35
    expect(getLiftLevel('Bench Press', 40, 60, 'female').level).toBe(35);
    // Deadlift 300/75=4.0 > L100(3.80): 100 + (0.20/0.50)*15 = 106
    expect(getLiftLevel('Deadlift', 300, 75, 'male').level).toBe(106);
    // Pull-ups total basis: (160-80)/80=1.0, segment L70(0.80)-L85(1.05): 70+(0.20/0.25)*15=82
    const pu = getLiftLevel('Pull-ups', 160, 80, 'male');
    expect(pu.ratio).toBe(1);
    expect(pu.level).toBe(82);
  });

  it('next-level requirement exact kg', () => {
    // Bench L28->29, t=9/15=0.6, ratio=0.75+0.6*0.40=0.99 -> 79.2 kg
    expect(getNextLevelInfo('Bench Press', 28, 80, 'male').requiredRatioKg).toBe(79.2);
  });

  it('maintenance exact (Mifflin-St Jeor x activity)', () => {
    // M 80/178/25: BMR=800+1112.5-125+5=1792.5; x1.375=2464.7 -> 2465
    expect(calculateMaintenanceCalories(80, 'male', 178, 25, 'light')).toBe(2465);
    // F 65/165/25: BMR=650+1031.25-125-161=1395.25; x1.375=1918.5 -> 1918
    expect(calculateMaintenanceCalories(65, 'female', 165, 25, 'light')).toBe(1918);
    // Other 70/170/30: BMR=700+1062.5-150-78=1534.5; x1.2=1841.4 -> 1841
    expect(calculateMaintenanceCalories(70, 'other', 170, 30, 'sedentary')).toBe(1841);
  });

  it('recommended goals exact objects', () => {
    // maint 2465; surplus 247 target 2712; P144 F75 C365; exact 2711 delta 246
    expect(calculateRecommendedMacroGoals(80, 'build_muscle', 'male', 178, 25, 'light'))
      .toEqual({ calories: 2711, proteinG: 144, fatG: 75, carbsG: 365,
                 maintenanceCalories: 2465, calorieDelta: 246 });
    // lose: deficit 450 target 2015; P176 F56 C202; exact 2016 delta -449
    expect(calculateRecommendedMacroGoals(80, 'lose_fat', 'male', 178, 25, 'light'))
      .toEqual({ calories: 2016, proteinG: 176, fatG: 56, carbsG: 202,
                 maintenanceCalories: 2465, calorieDelta: -449 });
    const g = calculateRecommendedMacroGoals(80, 'general_fitness', 'male', 178, 25, 'light');
    expect(g.calories).toBe(2464);
    expect(g.calorieDelta).toBe(0);
    // floor: F50/155/30 sedentary maint 1389, target floored 1200; P110 F40 C100
    const f = calculateRecommendedMacroGoals(50, 'lose_fat', 'female', 155, 30, 'sedentary');
    expect(f).toEqual({ calories: 1200, proteinG: 110, fatG: 40, carbsG: 100,
                         maintenanceCalories: 1389, calorieDelta: -189 });
  });

  it('scaleMacroGoalsToCalories exact', () => {
    // P150(600) F70(630) C200(800)=2030 -> scale 1800: F59 C167 exact 1799 delta -301
    const next = scaleMacroGoalsToCalories(
      { calories: 2030, proteinG: 150, carbsG: 200, fatG: 70,
        maintenanceCalories: 2100, calorieDelta: -70 }, 1800);
    expect(next).toEqual({ calories: 1799, proteinG: 150, fatG: 59, carbsG: 167,
                           maintenanceCalories: 2100, calorieDelta: -301 });
  });

  it('plate calculator kg/lbs exact loading + remainder', () => {
    const pairs = (r: ReturnType<typeof calculatePlates>) =>
      r.plates.map((p) => [p.weight, p.count]);
    expect(pairs(calculatePlates(100, 20, 'kg'))).toEqual([[25, 1], [15, 1]]);
    expect(pairs(calculatePlates(102.5, 20, 'kg'))).toEqual([[25, 1], [15, 1], [1.25, 1]]);
    expect(pairs(calculatePlates(60, 15, 'kg'))).toEqual([[20, 1], [2.5, 1]]);
    expect(pairs(calculatePlates(225, 45, 'lbs'))).toEqual([[45, 2]]);
    expect(pairs(calculatePlates(185, 45, 'lbs'))).toEqual([[45, 1], [25, 1]]);
    const r = calculatePlates(20.5, 20, 'kg');
    expect(r.totalLoadedWeight).toBe(20);
    expect(r.remainder).toBe(0.5);
    expect(calculatePlates(46, 45, 'lbs').remainder).toBe(1);
  });

  it('units exact + negative clamp', () => {
    expect(kgToLbs(100)).toBe(220.462);
    expect(lbsToKg(220)).toBeCloseTo(99.79024, 5);
    expect(normalizeWeightToKg(-5, 'kg')).toBe(0);
  });

  it('XP progress just below a boundary', () => {
    expect(getLevel(399)).toBe(1);
    expect(progressToNext(399)).toEqual({ level: 1, current: 299, needed: 300, pct: 99.7 });
  });

  it('week range across year boundary', () => {
    expect(getWeekRange(new Date(2027, 0, 1, 12)))
      .toEqual({ start: '2026-12-28', end: '2027-01-03' });
  });
});
