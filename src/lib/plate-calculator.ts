export interface PlateInfo {
  weight: number;
  count: number; // Count PER SIDE
  color: string;
  textColor: string;
  heightRatio: number; // for visual height on barbell
}

export interface PlateCalculationResult {
  targetWeight: number;
  barWeight: number;
  weightPerSide: number;
  totalLoadedWeight: number;
  plates: PlateInfo[];
  remainder: number;
  unit: 'kg' | 'lbs';
}

export interface BarbellPreset {
  id: string;
  name: string;
  shortName: string;
  weightKg: number;
  weightLbs: number;
  description: string;
}

export const BARBELL_PRESETS: BarbellPreset[] = [
  {
    id: 'olympic_standard',
    name: "Olympic Standard Barbell",
    shortName: "Olympic",
    weightKg: 20,
    weightLbs: 45,
    description: "Standard Men's 20kg / 45lb barbell",
  },
  {
    id: 'olympic_womens',
    name: "Women's Olympic Barbell",
    shortName: "Women's",
    weightKg: 15,
    weightLbs: 35,
    description: "Standard Women's 15kg / 35lb bar",
  },
  {
    id: 'trap_bar',
    name: "Trap / Hex Bar",
    shortName: "Trap Bar",
    weightKg: 25,
    weightLbs: 55,
    description: "Hex deadlift bar (25kg / 55lb)",
  },
  {
    id: 'smith_machine',
    name: "Smith Machine Bar",
    shortName: "Smith Bar",
    weightKg: 11,
    weightLbs: 25,
    description: "Counterbalanced bar (11kg / 25lb)",
  },
  {
    id: 'ez_curl',
    name: "EZ-Curl Bar",
    shortName: "EZ-Curl",
    weightKg: 10,
    weightLbs: 22,
    description: "Cambered bar (10kg / 22lb)",
  },
];

// Standard IPF Olympic plate colors & specs
const METRIC_PLATES = [
  { weight: 25, color: '#ef4444', textColor: '#ffffff', heightRatio: 1.0 }, // Red
  { weight: 20, color: '#3b82f6', textColor: '#ffffff', heightRatio: 0.95 }, // Blue
  { weight: 15, color: '#eab308', textColor: '#000000', heightRatio: 0.88 }, // Yellow
  { weight: 10, color: '#10b981', textColor: '#ffffff', heightRatio: 0.78 }, // Green
  { weight: 5, color: '#f8fafc', textColor: '#000000', heightRatio: 0.65 }, // White
  { weight: 2.5, color: '#1e293b', textColor: '#ffffff', heightRatio: 0.55 }, // Black
  { weight: 1.25, color: '#94a3b8', textColor: '#000000', heightRatio: 0.45 }, // Silver
  { weight: 0.5, color: '#64748b', textColor: '#ffffff', heightRatio: 0.38 }, // Micro
  // P3-A4: 0.25 kg micro-plate — 0.5 kg total increments are
  // loadable (20.5 kg on a 20 kg bar), not a remainder.
  { weight: 0.25, color: '#cbd5e1', textColor: '#000000', heightRatio: 0.32 }, // Micro
];

const IMPERIAL_PLATES = [
  { weight: 45, color: '#3b82f6', textColor: '#ffffff', heightRatio: 1.0 },
  { weight: 35, color: '#eab308', textColor: '#000000', heightRatio: 0.9 },
  { weight: 25, color: '#10b981', textColor: '#ffffff', heightRatio: 0.8 },
  { weight: 10, color: '#f8fafc', textColor: '#000000', heightRatio: 0.65 },
  { weight: 5, color: '#1e293b', textColor: '#ffffff', heightRatio: 0.55 },
  { weight: 2.5, color: '#94a3b8', textColor: '#000000', heightRatio: 0.45 },
  // P3-A4: 1.25 lb micro-plate — 2.5 lb total increments exact.
  { weight: 1.25, color: '#64748b', textColor: '#ffffff', heightRatio: 0.38 },
];

export function calculatePlates(
  targetWeight: number,
  barWeight: number = 20,
  unit: 'kg' | 'lbs' = 'kg'
): PlateCalculationResult {
  let effectiveBar = typeof barWeight === 'number' ? barWeight : (typeof unit === 'number' ? unit : 20);
  let effectiveUnit: 'kg' | 'lbs' = typeof unit === 'string' && (unit === 'kg' || unit === 'lbs') ? unit : (typeof barWeight === 'string' && (barWeight === 'kg' || barWeight === 'lbs') ? barWeight : 'kg');
  // FUNC-107: an invalid bar defaults to the UNIT's standard bar
  // (45 lbs), not always 20.
  if (!Number.isFinite(effectiveBar) || effectiveBar <= 0) {
    effectiveBar = effectiveUnit === 'lbs' ? 45 : 20;
  }
  // FUNC-87/107: a non-finite/negative target is 0, never NaN out.
  const safeTarget =
    typeof targetWeight === 'number' && Number.isFinite(targetWeight) && targetWeight > 0
      ? targetWeight
      : 0;

  const platesConfig = effectiveUnit === 'kg' ? METRIC_PLATES : IMPERIAL_PLATES;

  if (safeTarget <= effectiveBar) {
    return {
      targetWeight: safeTarget,
      barWeight: effectiveBar,
      weightPerSide: 0,
      totalLoadedWeight: effectiveBar,
      plates: [],
      // FUNC-87: below-bar overshoot is reported (negative), not 0.
      remainder: Number((safeTarget - effectiveBar).toFixed(2)),
      unit: effectiveUnit,
    };
  }

  // FUNC-87: exact change-making, not greedy. Greedy left a
  // 0.25 kg/side remainder on exactly-loadable targets (23 kg on a
  // 20 kg bar = 1.5/side loaded 1.25; exact is 3×0.5). Work in
  // integer smallest-plate units (kg: 0.25 steps ×4; lbs: 1.25
  // plates need ×4 too — ×2 would round 1.25 to 3 units = 1.5 lb),
  // DP for the fewest plates achieving each load, prefer the
  // largest achievable load ≤ target, reconstruct largest-first so
  // conventional loadings (25+15, not 20+20) are preserved.
  const scale = 4;
  // Cap the DP table: absurd typed targets (1e9) must not allocate
  // a multi-GB array. 20k units = 5000 kg/side, far beyond any bar.
  const sideUnits = Math.min(
    Math.floor(((safeTarget - effectiveBar) / 2) * scale + 1e-9),
    20000,
  );
  const plateUnits = platesConfig.map((p) => Math.round(p.weight * scale));
  const minPlates = new Array<number>(sideUnits + 1).fill(Infinity);
  minPlates[0] = 0;
  for (let u = 1; u <= sideUnits; u++) {
    for (const pu of plateUnits) {
      if (pu <= u && minPlates[u - pu] + 1 < minPlates[u]) {
        minPlates[u] = minPlates[u - pu] + 1;
      }
    }
  }
  let achievable = sideUnits;
  while (achievable > 0 && !Number.isFinite(minPlates[achievable])) achievable--;

  const resultPlates: PlateInfo[] = [];
  let remainingUnits = achievable;
  platesConfig.forEach((plate, i) => {
    const pu = plateUnits[i];
    let count = 0;
    while (
      remainingUnits >= pu &&
      minPlates[remainingUnits - pu] === minPlates[remainingUnits] - 1
    ) {
      count++;
      remainingUnits -= pu;
    }
    if (count > 0) {
      resultPlates.push({
        weight: plate.weight,
        count,
        color: plate.color,
        textColor: plate.textColor,
        heightRatio: plate.heightRatio,
      });
    }
  });

  const loadedPerSide = resultPlates.reduce((acc, p) => acc + p.weight * p.count, 0);
  const totalLoaded = Number((effectiveBar + loadedPerSide * 2).toFixed(2));
  const remainder = Number((safeTarget - totalLoaded).toFixed(2));

  return {
    targetWeight: safeTarget,
    barWeight: effectiveBar,
    weightPerSide: loadedPerSide,
    totalLoadedWeight: totalLoaded,
    plates: resultPlates,
    remainder,
    unit: effectiveUnit,
  };
}

export interface WarmupSet {
  label: string;
  weight: number;
  reps: string;
  pct: string;
}


export interface WarmupRampStep {
  weight: number;
  /** Fraction of target this step was derived from (1 = work set). */
  frac: number;
  repsKind: 'empty' | 'reps5' | 'reps3' | 'reps12' | 'work';
}

/**
 * P3-A5: warmup ramp with no duplicate weights. At light targets the
 * 50% (and 70%/85%) steps clamp/round onto the empty bar or onto the
 * work weight, so the old fixed 5-row ramp showed the empty bar two
 * or three times. Steps whose rounded weight equals an already-kept
 * step (or the work weight, for non-work steps) are dropped; the
 * empty bar and the work set always survive exactly once.
 */
export function buildWarmupRamp(
  targetWeight: number,
  barWeight: number,
  unit: 'kg' | 'lbs',
): WarmupRampStep[] {
  if (!Number.isFinite(targetWeight) || !Number.isFinite(barWeight)) return [];
  if (targetWeight <= barWeight) return [];
  const step = unit === 'kg' ? 2.5 : 5;
  const roundToStep = (wt: number) =>
    Math.max(barWeight, Math.round(wt / step) * step);
  const candidates: WarmupRampStep[] = [
    { weight: barWeight, frac: barWeight / targetWeight, repsKind: 'empty' },
    { weight: roundToStep(targetWeight * 0.5), frac: 0.5, repsKind: 'reps5' },
    { weight: roundToStep(targetWeight * 0.7), frac: 0.7, repsKind: 'reps3' },
    { weight: roundToStep(targetWeight * 0.85), frac: 0.85, repsKind: 'reps12' },
    { weight: targetWeight, frac: 1, repsKind: 'work' },
  ];
  const seen = new Set<number>();
  return candidates.filter((c) => {
    if (seen.has(c.weight)) return false;
    seen.add(c.weight);
    return true;
  });
}
