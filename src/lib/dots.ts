import { PersonalRecord, Gender } from './types';
import { resolveCompoundVariant } from './strength-standards';

// DOTS Formula Coefficients (standardized bodyweight-normalized powerlifting comparison score)
// Note: Official IPF competitions use IPF GL Points; DOTS is widely used across federations as a bodyweight comparison metric.
const DOTS_MALE = {
  A: -307.75076,
  B: 24.0900756,
  C: -0.1918759221,
  D: 0.0007391293,
  E: -0.000001093,
};

const DOTS_FEMALE = {
  A: -57.96288,
  B: 13.6175032,
  C: -0.1126655495,
  D: 0.0005158568,
  E: -0.0000010706,
};

/**
 * Checks whether the IPF DOTS formula provides standardized polynomial coefficients for the given gender.
 * The International Powerlifting Federation (IPF) has published official formulas exclusively for male and female divisions.
 */
export function isDOTSSupportedForGender(gender?: Gender | null): boolean {
  return gender === 'male' || gender === 'female';
}

export function getDOTSUnavailableReason(gender?: Gender | null): string {
  if (gender === 'other') {
    return 'DOTS coefficients are standardized by the International Powerlifting Federation (IPF) specifically for competitive male and female divisions. Score is unavailable for non-binary athlete profiles.';
  }
  return 'DOTS calculation requires valid athlete bodyweight and Big 3 total.';
}

/**
 * Calculates DOTS powerlifting coefficient given bodyweight and Big 3 Total (in kg).
 * Provides a standardized bodyweight-normalized comparison across weight classes.
 * Returns 0 if calculation is unavailable or unsupported for the lifter's gender profile.
 */
export function calculateDOTS(
  bodyweightKg: number,
  totalKg: number,
  gender: Gender = 'male'
): number {
  if (!isDOTSSupportedForGender(gender)) return 0;
  // FUNC-107: Infinity total/bodyweight must not yield Infinity DOTS.
  if (!Number.isFinite(bodyweightKg) || bodyweightKg <= 0 || !Number.isFinite(totalKg) || totalKg <= 0) return 0;

  const c = gender === 'female' ? DOTS_FEMALE : DOTS_MALE;
  const bw = Math.max(35, Math.min(220, bodyweightKg));
  const denominator =
    c.A +
    c.B * bw +
    c.C * Math.pow(bw, 2) +
    c.D * Math.pow(bw, 3) +
    c.E * Math.pow(bw, 4);

  if (denominator <= 0) return 0;
  return Number(((totalKg / denominator) * 500).toFixed(1));
}

export interface DOTSClassification {
  tier: string;
  badge: string;
  description: string;
  percentile: string;
}

export function getDOTSClassification(dots: number, gender?: Gender | null): DOTSClassification {
  if (gender === 'other') {
    return {
      tier: 'UNAVAILABLE',
      badge: 'N/A',
      description: getDOTSUnavailableReason('other'),
      percentile: 'N/A',
    };
  }

  if (dots >= 560) {
    return {
      tier: 'WORLD CLASS',
      badge: 'S-TIER',
      description: 'International competitor standard (ASCEND tier, not a population statistic).',
      percentile: 'S-tier band',
    };
  }
  if (dots >= 500) {
    return {
      tier: 'ELITE',
      badge: 'A-TIER',
      description: 'National podium caliber pound-for-pound strength (ASCEND tier).',
      percentile: 'A-tier band',
    };
  }
  if (dots >= 440) {
    return {
      tier: 'NATIONAL CLASS',
      badge: 'B-TIER',
      description: 'Competitive powerlifting meet qualifier. Advanced strength mastery.',
      percentile: 'B-tier band',
    };
  }
  if (dots >= 375) {
    return {
      tier: 'REGIONAL CLASS',
      badge: 'C-TIER',
      description: 'High-level gym strength. Formidable across all 3 compound lifts.',
      percentile: 'C-tier band',
    };
  }
  if (dots >= 300) {
    return {
      tier: 'INTERMEDIATE',
      badge: 'D-TIER',
      description: 'Solid foundational power. Consistent disciplined strength work.',
      percentile: 'D-tier band',
    };
  }
  return {
    tier: 'DEVELOPING',
    badge: 'BASE',
    description: 'Foundational phase. Building joint integrity and movement baseline.',
    percentile: 'Baseline',
  };
}

export interface BigThreeStats {
  benchMax: number;
  squatMax: number;
  deadliftMax: number;
  totalKg: number;
  missingLifts: string[];
  isComplete: boolean;
}

export function getBigThreeStats(prs: PersonalRecord[]): BigThreeStats {
  let benchMax = 0;
  let squatMax = 0;
  let deadliftMax = 0;

  for (const pr of prs || []) {
    if (!pr || !Number.isFinite(pr.oneRepMax) || pr.oneRepMax <= 0) continue;
    // FUNC-106: canonical-name matching only. Substring matching let
    // Decline Bench, Trap Bar Deadlift, Safety-Bar/Zercher/Overhead
    // Squat (and dumbbell/goblet/machine variants before them)
    // inflate the competition total. Only the canonical lifts count
    // (sumo is a competition-legal deadlift stance and stays).
    const canonical = resolveCompoundVariant(pr.exercise || '');
    if (canonical === 'Bench Press') {
      if (pr.oneRepMax > benchMax) benchMax = pr.oneRepMax;
    } else if (canonical === 'Squat') {
      if (pr.oneRepMax > squatMax) squatMax = pr.oneRepMax;
    } else if (canonical === 'Deadlift' || canonical === 'Sumo Deadlift') {
      if (pr.oneRepMax > deadliftMax) deadliftMax = pr.oneRepMax;
    }
  }

  const missingLifts: string[] = [];
  if (benchMax === 0) missingLifts.push('Bench Press');
  if (squatMax === 0) missingLifts.push('Squat');
  if (deadliftMax === 0) missingLifts.push('Deadlift');

  // FUNC-106: maxima and total share 1-dp rounding, and the total
  // is the sum of the shown maxima (100.4+140.4+180.4 showed
  // 100+140+180 beside a 421.2 total).
  const round1 = (n: number) => Number(n.toFixed(1));
  const bench = round1(benchMax);
  const squat = round1(squatMax);
  const deadlift = round1(deadliftMax);
  const totalKg = round1(bench + squat + deadlift);

  return {
    benchMax: bench,
    squatMax: squat,
    deadliftMax: deadlift,
    totalKg,
    missingLifts,
    isComplete: missingLifts.length === 0,
  };
}
