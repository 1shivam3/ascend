import { reportServerError, reportServerWarning } from '@/lib/server-error-report';
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
// REL-2 (Batch 8): explicit function duration (short route;
// valid on Vercel Hobby). Owner: confirm plan limit in dashboard.
export const maxDuration = 15;
export const dynamic = 'force-dynamic';

// Common offline / quick catalog for popular fitness & Indian products
const COMMON_BARCODES: Record<string, {
  name: string;
  brand?: string;
  per100g: { calories: number; proteinG: number; carbsG: number; fatG: number };
  servingSize?: string;
  servingQuantity?: number;
}> = {
  // MuscleBlaze Whey
  '8906067022137': {
    name: 'Biozyme Performance Whey',
    brand: 'MuscleBlaze',
    per100g: { calories: 388, proteinG: 70, carbsG: 10, fatG: 7 },
    servingSize: '1 scoop (36g)',
    servingQuantity: 36,
  },
  '8906067022144': {
    name: 'Raw Whey Isolate 90%',
    brand: 'MuscleBlaze',
    per100g: { calories: 387, proteinG: 90, carbsG: 2, fatG: 1.5 },
    servingSize: '1 scoop (30g)',
    servingQuantity: 30,
  },
  // Optimum Nutrition Gold Standard 100% Whey
  '748927028669': {
    name: 'Gold Standard 100% Whey Double Rich Chocolate',
    brand: 'Optimum Nutrition',
    per100g: { calories: 375, proteinG: 77.4, carbsG: 9.7, fatG: 3.2 },
    servingSize: '1 scoop (31g)',
    servingQuantity: 31,
  },
  '748927056341': {
    name: 'Gold Standard 100% Whey Vanilla Ice Cream',
    brand: 'Optimum Nutrition',
    per100g: { calories: 374, proteinG: 77, carbsG: 10, fatG: 3.1 },
    servingSize: '1 scoop (31g)',
    servingQuantity: 31,
  },
  // Dymatize ISO 100
  '705016110328': {
    name: 'ISO 100 Hydrolyzed Whey Gourmet Chocolate',
    brand: 'Dymatize',
    per100g: { calories: 373, proteinG: 83.3, carbsG: 3.3, fatG: 1.7 },
    servingSize: '1 scoop (30g)',
    servingQuantity: 30,
  },
  // MyProtein Impact Whey
  '5055534356788': {
    name: 'Impact Whey Protein Chocolate Smooth',
    brand: 'MyProtein',
    per100g: { calories: 412, proteinG: 75, carbsG: 8, fatG: 7.5 },
    servingSize: '1 scoop (25g)',
    servingQuantity: 25,
  },
  // Quaker Rolled Oats
  '8901491101907': {
    name: 'Rolled Oats',
    brand: 'Quaker',
    per100g: { calories: 389, proteinG: 12, carbsG: 69, fatG: 7 },
    servingSize: '1 bowl (40g)',
    servingQuantity: 40,
  },
  // Saffola Masala Oats
  '8901088004523': {
    name: 'Masala Oats',
    brand: 'Saffola',
    per100g: { calories: 386, proteinG: 8.5, carbsG: 68, fatG: 9 },
    servingSize: '1 pouch (38g)',
    servingQuantity: 38,
  },
  // Epigamia Greek Yogurt Natural
  '8906074490011': {
    name: 'Greek Yogurt Natural',
    brand: 'Epigamia',
    per100g: { calories: 84, proteinG: 6.8, carbsG: 5.5, fatG: 3.8 },
    servingSize: '1 cup (90g)',
    servingQuantity: 90,
  },
  '8906074490158': {
    name: 'High Protein Milkshake Chocolate',
    brand: 'Epigamia',
    per100g: { calories: 95, proteinG: 8.3, carbsG: 10, fatG: 2.2 },
    servingSize: '1 bottle (180ml)',
    servingQuantity: 180,
  },
  // Amul Taaza Milk
  '8901262010058': {
    name: 'Taaza Homogenised Toned Milk',
    brand: 'Amul',
    per100g: { calories: 58, proteinG: 3.0, carbsG: 4.7, fatG: 3.0 },
    servingSize: '1 glass (200ml)',
    servingQuantity: 200,
  },
  // Amul Gold Milk
  '8901262010065': {
    name: 'Amul Gold Full Cream Milk',
    brand: 'Amul',
    per100g: { calories: 87, proteinG: 3.5, carbsG: 5.0, fatG: 6.0 },
    servingSize: '1 glass (200ml)',
    servingQuantity: 200,
  },
  // Amul Salted Butter
  '8901262010041': {
    name: 'Pasteurised Butter',
    brand: 'Amul',
    per100g: { calories: 722, proteinG: 0.6, carbsG: 0, fatG: 80 },
    servingSize: '1 tbsp (10g)',
    servingQuantity: 10,
  },
  // Amul Malai Paneer
  '8901262080013': {
    name: 'Malai Paneer',
    brand: 'Amul',
    per100g: { calories: 289, proteinG: 18.5, carbsG: 2.5, fatG: 23 },
    servingSize: '100g',
    servingQuantity: 100,
  },
  // Amul High Protein Lassi
  '8901262084561': {
    name: 'High Protein Rose Lassi (15g Protein)',
    brand: 'Amul',
    per100g: { calories: 65, proteinG: 7.5, carbsG: 6.5, fatG: 1.0 },
    servingSize: '1 pack (200ml)',
    servingQuantity: 200,
  },
  // Amul High Protein Buttermilk
  '8901262084578': {
    name: 'High Protein Buttermilk (15g Protein)',
    brand: 'Amul',
    per100g: { calories: 43, proteinG: 7.5, carbsG: 2.5, fatG: 0.3 },
    servingSize: '1 pack (200ml)',
    servingQuantity: 200,
  },
  // Amul Cheese Slices
  '8901262020026': {
    name: 'Processed Cheese Slices',
    brand: 'Amul',
    per100g: { calories: 310, proteinG: 20, carbsG: 2.5, fatG: 25 },
    servingSize: '1 slice (20g)',
    servingQuantity: 20,
  },
  // Mother Dairy Classic Curd / Dahi
  '8901648007014': {
    name: 'Classic Dahi / Curd',
    brand: 'Mother Dairy',
    per100g: { calories: 60, proteinG: 3.7, carbsG: 4.8, fatG: 3.0 },
    servingSize: '1 katori (100g)',
    servingQuantity: 100,
  },
  // Mother Dairy Paneer
  '8901648012018': {
    name: 'Fresh Paneer',
    brand: 'Mother Dairy',
    per100g: { calories: 285, proteinG: 18.0, carbsG: 3.0, fatG: 22 },
    servingSize: '100g',
    servingQuantity: 100,
  },
  // Pintola Peanut Butter
  '8906109960014': {
    name: 'All Natural Peanut Butter Crunchy',
    brand: 'Pintola',
    per100g: { calories: 625, proteinG: 30, carbsG: 19, fatG: 49 },
    servingSize: '2 tbsp (32g)',
    servingQuantity: 32,
  },
  // MyFitness Peanut Butter
  '8906114170040': {
    name: 'Original Dark Chocolate Peanut Butter',
    brand: 'MyFitness',
    per100g: { calories: 580, proteinG: 26, carbsG: 28, fatG: 42 },
    servingSize: '2 tbsp (32g)',
    servingQuantity: 32,
  },
  // Britannia Whole Wheat Bread
  '8901063012031': {
    name: '100% Whole Wheat Bread',
    brand: 'Britannia',
    per100g: { calories: 245, proteinG: 9.5, carbsG: 46, fatG: 2.5 },
    servingSize: '2 slices (50g)',
    servingQuantity: 50,
  },
  // Parle-G Biscuits
  '8901719101038': {
    name: 'Original Gluco Biscuits',
    brand: 'Parle-G',
    per100g: { calories: 454, proteinG: 6.5, carbsG: 78, fatG: 13 },
    servingSize: '4 biscuits (20g)',
    servingQuantity: 20,
  },
  // Tata Sampann Unpolished Toor Dal
  '8901058852338': {
    name: 'Unpolished Toor Dal',
    brand: 'Tata Sampann',
    per100g: { calories: 343, proteinG: 22, carbsG: 63, fatG: 1.5 },
    servingSize: '1 katori (50g raw)',
    servingQuantity: 50,
  },
  // Tata Sampann Chana Dal
  '8901058852314': {
    name: 'Unpolished Chana Dal',
    brand: 'Tata Sampann',
    per100g: { calories: 372, proteinG: 21.5, carbsG: 59.8, fatG: 5.6 },
    servingSize: '1 katori (50g raw)',
    servingQuantity: 50,
  },
  // Kellogg's Corn Flakes
  '8901499008017': {
    name: 'Original Corn Flakes',
    brand: "Kellogg's",
    per100g: { calories: 378, proteinG: 7.5, carbsG: 84, fatG: 0.8 },
    servingSize: '1 bowl (30g)',
    servingQuantity: 30,
  },
  // Yakult Probiotic Drink
  '8906038740015': {
    name: 'Probiotic Fermented Milk Drink',
    brand: 'Yakult',
    per100g: { calories: 75, proteinG: 1.2, carbsG: 17.5, fatG: 0.1 },
    servingSize: '1 bottle (65ml)',
    servingQuantity: 65,
  },
  // Red Bull Energy Drink
  '9002490100070': {
    name: 'Energy Drink Original',
    brand: 'Red Bull',
    per100g: { calories: 45, proteinG: 0, carbsG: 11, fatG: 0 },
    servingSize: '1 can (250ml)',
    servingQuantity: 250,
  },
  '90162602': {
    name: 'Energy Drink Original',
    brand: 'Red Bull',
    per100g: { calories: 45, proteinG: 0, carbsG: 11, fatG: 0 },
    servingSize: '1 can (250ml)',
    servingQuantity: 250,
  },
  // Farm Fresh Eggs
  '8908006321010': {
    name: 'Farm Fresh Brown Eggs (Pack of 6)',
    brand: 'Eggoz',
    per100g: { calories: 143, proteinG: 12.6, carbsG: 0.7, fatG: 9.5 },
    servingSize: '1 egg (50g)',
    servingQuantity: 50,
  },
  // Maggi Noodles
  '8901058859016': {
    name: '2-Minute Masala Noodles',
    brand: 'Maggi',
    per100g: { calories: 427, proteinG: 8.0, carbsG: 63.5, fatG: 15.7 },
    servingSize: '1 pack (70g)',
    servingQuantity: 70,
  },
  // Fortune Soya Chunks
  '8906007281433': {
    name: 'Soya Chunks (52% Protein)',
    brand: 'Fortune',
    per100g: { calories: 345, proteinG: 52.0, carbsG: 33.0, fatG: 0.5 },
    servingSize: '50g',
    servingQuantity: 50,
  },
  // MuscleBlaze Creatine Monohydrate
  '8906067023301': {
    name: 'Creatine Monohydrate Unflavored',
    brand: 'MuscleBlaze',
    per100g: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
    servingSize: '1 scoop (3g)',
    servingQuantity: 3,
  },
  // Nutrabay Pure 100% Whey Protein Isolate
  '8908012674018': {
    name: 'Pure 100% Whey Protein Isolate Unflavored',
    brand: 'Nutrabay',
    per100g: { calories: 390, proteinG: 90.0, carbsG: 1.0, fatG: 1.0 },
    servingSize: '1 scoop (30g)',
    servingQuantity: 30,
  },
  // Alpino Peanut Butter Super Crunch
  '8908008882014': {
    name: 'Natural Peanut Butter Super Crunch',
    brand: 'Alpino',
    per100g: { calories: 635, proteinG: 30.0, carbsG: 18.0, fatG: 50.0 },
    servingSize: '2 tbsp (32g)',
    servingQuantity: 32,
  },
  // Amul High Protein Lassi Mango
  '8901262084554': {
    name: 'High Protein Mango Lassi (15g Protein)',
    brand: 'Amul',
    per100g: { calories: 65, proteinG: 7.5, carbsG: 6.5, fatG: 1.0 },
    servingSize: '1 pack (200ml)',
    servingQuantity: 200,
  },
  // True Elements Rolled Oats
  '8906079930017': {
    name: 'Rolled Oats Whole Grain',
    brand: 'True Elements',
    per100g: { calories: 395, proteinG: 13.0, carbsG: 66.0, fatG: 7.5 },
    servingSize: '1 bowl (40g)',
    servingQuantity: 40,
  },
};


import { checkRateLimit } from '@/lib/rate-limit';
import { rateLimitResponse } from '@/lib/server-security';
import { derivePerServing, parseServingGrams } from '@/lib/barcode-scanner';
import {
  barcodeCacheGet,
  barcodeCacheSet,
  BARCODE_DAILY_UPSTREAM_CAP,
  BARCODE_FOUND_TTL_MS,
  BARCODE_NOT_FOUND_TTL_MS,
} from '@/lib/barcode-cache';

/**
 * FUNC-75: OFF nutriments are community data — values arrive as
 * strings, negatives, or physically impossible per-100g amounts
 * (protein 500 g/100 g). Coerce and clamp like manual entry instead
 * of crashing on toFixed or passing junk through.
 */
function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? parseFloat(v) : (v as number);
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}
function clampMacro100(v: number | undefined): number {
  return Math.min(100, Math.max(0, Number((v ?? 0).toFixed(1))));
}
function clampCalories100(v: number | undefined): number {
  return Math.min(1000, Math.max(0, Math.round(v ?? 0)));
}

/**
 * P2-S7: upstream OFF JSON was parsed unbounded (res.json()) and
 * name/brand/servingSize passed through unclamped; a huge
 * serving_quantity scaled per-serving macros without limit. Cap the
 * upstream read, clamp every passthrough string, and bound serving
 * grams + per-serving values to physically sane maxima.
 */
const MAX_UPSTREAM_BYTES = 1024 * 1024; // OFF product JSON is far smaller
const MAX_SERVING_GRAMS = 5000;
const MAX_SERVING_CALORIES = 10000;
const MAX_SERVING_MACRO_G = 1000;

async function readUpstreamJsonCapped(res: Response): Promise<any> {
  const stream = (res as unknown as { body?: ReadableStream<Uint8Array> | null }).body;
  if (!stream || typeof stream.getReader !== 'function') {
    if (typeof res.text === 'function') {
      const text = await res.text();
      if (text.length > MAX_UPSTREAM_BYTES) throw new Error('upstream body too large');
      return JSON.parse(text);
    }
    // Test doubles only: a real fetch Response always has body/text.
    return res.json();
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_UPSTREAM_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('upstream body too large');
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already cancelled or released.
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged));
}

function clampText(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
}

function clampServingGrams(v: number | undefined): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return undefined;
  return Math.min(MAX_SERVING_GRAMS, v);
}

function clampServingCalories(v: number): number {
  return Math.min(MAX_SERVING_CALORIES, Math.max(0, Math.round(v || 0)));
}

function clampServingMacro(v: number): number {
  return Math.min(MAX_SERVING_MACRO_G, Math.max(0, Number((v || 0).toFixed(1))));
}



/** P3-H5: cache (when ttlMs > 0) + public Cache-Control; degraded = no-store. */
function barcodeJson(
  code: string,
  payload: Record<string, unknown>,
  ttlMs: number,
): NextResponse {
  barcodeCacheSet(code, payload, ttlMs);
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control':
        ttlMs > 0
          ? `public, s-maxage=${Math.floor(ttlMs / 1000)}, stale-while-revalidate=3600`
          : 'no-store',
    },
  });
}

export async function GET(req: Request) {
  // 1. Rate limiting: 60 barcode lookups per minute per client IP
  const rateLimit = await checkRateLimit(req, {
    windowMs: 60 * 1000,
    maxRequests: 60,
    keyPrefix: 'barcode',
  });

  if (!rateLimit.success) {
    return rateLimitResponse(rateLimit.resetMs);
  }

  try {
    const { searchParams } = new URL(req.url);
    const code = searchParams.get('code')?.trim().replace(/\D/g, '');

    if (!code || code.length < 5 || code.length > 30) {
      return NextResponse.json(
        { error: 'INVALID_CODE', message: 'Valid barcode required (digits only, between 5 and 30 digits).' },
        { status: 400 }
      );
    }

    // 1. Check quick local verified catalog
    if (COMMON_BARCODES[code]) {
      const match = COMMON_BARCODES[code];
      return NextResponse.json({
        found: true,
        source: 'local_catalog',
        barcode: code,
        name: match.name,
        brand: match.brand,
        servingSize: match.servingSize,
        servingQuantity: match.servingQuantity,
        per100g: match.per100g,
        // FUNC-30: catalog serving was returned without perServing,
        // so the modal defaulted whey to 100 g instead of 1 scoop.
        perServing: derivePerServing(match.per100g, match.servingQuantity),
      });
    }

    // 1b. P3-H5: warm-instance cache — repeat lookups cost no
    // upstream fetch and don't count against the daily cap.
    const cached = barcodeCacheGet(code);
    if (cached) {
      return NextResponse.json(cached, {
        headers: { 'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=3600' },
      });
    }

    // 1c. P3-H5: daily per-IP cap on upstream (OFF) lookups.
    const dailyLimit = await checkRateLimit(req, {
      windowMs: 24 * 60 * 60 * 1000,
      maxRequests: BARCODE_DAILY_UPSTREAM_CAP,
      keyPrefix: 'barcode-daily',
    });
    if (!dailyLimit.success) {
      return rateLimitResponse(dailyLimit.resetMs);
    }

    // 2. Query Open Food Facts API v2
    // REL-16: one shared 6s budget across v2+v0 (was 4s+4s), and
    // upstream failure is reported as degraded, not "not found".
    const offDeadline = Date.now() + 6000;
    let upstreamFailed = false;
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      Math.max(500, Math.min(4000, offDeadline - Date.now())),
    );

    try {
      const offUrl = `https://world.openfoodfacts.org/api/v2/product/${code}.json`;
      const res = await fetch(offUrl, {
        headers: {
          'User-Agent': 'ASCEND-StrengthTracker/2.0 (web@ascend.app)',
          'Accept': 'application/json',
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!res.ok && res.status >= 500) upstreamFailed = true;

      if (res.ok) {
        const data = await readUpstreamJsonCapped(res);
        if (data.status === 1 && data.product) {
          const p = data.product;
          const n = p.nutriments || {};

          const brand = clampText(p.brands, 200);
          const name =
            clampText(p.product_name, 200) ||
            clampText(p.product_name_en, 200) ||
            (brand ? `${brand} Product` : `Product (${code})`);

          const kcal100 = clampCalories100(
            num(n['energy-kcal_100g']) ??
            num(n['energy-kcal']) ??
            (num(n['energy_100g']) ? num(n['energy_100g'])! / 4.184 : 0)
          );
          const prot100 = clampMacro100(num(n['proteins_100g']) ?? num(n['proteins']));
          const carbs100 = clampMacro100(num(n['carbohydrates_100g']) ?? num(n['carbohydrates']));
          const fat100 = clampMacro100(num(n['fat_100g']) ?? num(n['fat']));
          // Sugar was fetched and silently dropped — it matters (diabetes,
          // added-sugar awareness), so pass it through when OFF provides it.
          // Fall back to the unsuffixed field like the other macros do:
          // products that report only `sugars` used to lose it entirely.
          const sugarRaw = num(n['sugars_100g']) ?? num(n['sugars']);
          const sugar100 = sugarRaw !== undefined ? clampMacro100(sugarRaw) : undefined;

          // Serving size in grams, for deriving per-serving values OFF
          // didn't provide (below).
          const servingG = clampServingGrams(
            (typeof p.serving_quantity === 'number' && p.serving_quantity > 0
              ? p.serving_quantity
              : undefined) ?? parseServingGrams(p.serving_size),
          );
          const scale100 = (v100: number) =>
            servingG ? Number(((v100 * servingG) / 100).toFixed(1)) : 0;

          let perServing = undefined;
          if (num(n['energy-kcal_serving']) !== undefined || num(n['proteins_serving']) !== undefined) {
            // Fill any macro OFF left out from the per-100g values instead
            // of reporting a hard zero (a whey with only energy-kcal_serving
            // used to scan as 0 g protein per serving).
            const sugarServRaw = num(n['sugars_serving']) ?? (sugar100 !== undefined ? (sugar100 * (servingG ?? 0)) / 100 : undefined);
            perServing = {
              calories: clampServingCalories(
                Math.round(
                  num(n['energy-kcal_serving']) ??
                  (num(n['energy_serving']) ? num(n['energy_serving'])! / 4.184 : 0)
                ) || (servingG ? Math.round((kcal100 * servingG) / 100) : 0),
              ),
              proteinG: clampServingMacro(num(n['proteins_serving']) ?? scale100(prot100)),
              carbsG: clampServingMacro(num(n['carbohydrates_serving']) ?? scale100(carbs100)),
              fatG: clampServingMacro(num(n['fat_serving']) ?? scale100(fat100)),
              ...(sugarServRaw !== undefined && (num(n['sugars_serving']) !== undefined || servingG)
                ? { sugarG: clampServingMacro(sugarServRaw) }
                : {}),
            };
          }

          return barcodeJson(code, {
            found: true,
            source: 'open_food_facts',
            barcode: code,
            name,
            brand,
            servingSize: clampText(p.serving_size, 100),
            servingQuantity: servingG,
            per100g: {
              calories: kcal100,
              proteinG: prot100,
              carbsG: carbs100,
              fatG: fat100,
              ...(sugar100 !== undefined ? { sugarG: sugar100 } : {}),
            },
            // FUNC-30: serving_quantity known but no *_serving
            // nutriments used to mean no perServing and a 100 g default.
            perServing:
              perServing ??
              derivePerServing(
                {
                  calories: kcal100,
                  proteinG: prot100,
                  carbsG: carbs100,
                  fatG: fat100,
                  ...(sugar100 !== undefined ? { sugarG: sugar100 } : {}),
                },
                servingG
              ),
          }, BARCODE_FOUND_TTL_MS);
        }
      }
    } catch (fetchErr) {
      upstreamFailed = true;
      reportServerWarning(req, '/api/barcode', `Open Food Facts v2 query failed or timed out: ${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}`);
    }

    // 3. Fallback: Open Food Facts v0 API endpoint
    // Gauntlet SEC-12: the v2 fetch above has a 4s abort timeout but
    // this fallback had none — a stalled v0 hung the route indefinitely.
    let v0TimeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const v0Controller = new AbortController();
      v0TimeoutId = setTimeout(
        () => v0Controller.abort(),
        Math.max(500, offDeadline - Date.now()),
      );
      const v0Res = await fetch(`https://world.openfoodfacts.org/api/v0/product/${code}.json`, {
        headers: {
          'User-Agent': 'ASCEND-StrengthTracker/2.0 (web@ascend.app)',
          'Accept': 'application/json',
        },
        signal: v0Controller.signal,
      });
      if (!v0Res.ok && v0Res.status >= 500) upstreamFailed = true;
      if (v0Res.ok) {
        const v0Data = await readUpstreamJsonCapped(v0Res);
        if (v0Data.status === 1 && v0Data.product) {
          const p = v0Data.product;
          const n = p.nutriments || {};
          const name =
            clampText(p.product_name, 200) ||
            clampText(p.product_name_en, 200) ||
            `Item ${code}`;
          const kcal100 = clampCalories100(
            num(n['energy-kcal_100g']) ??
            num(n['energy-kcal']) ??
            (num(n['energy_100g']) ? num(n['energy_100g'])! / 4.184 : 0)
          );
          const v0SugarRaw = num(n['sugars_100g']) ?? num(n['sugars']);
          const v0Per100g = {
            calories: kcal100,
            proteinG: clampMacro100(num(n['proteins_100g']) ?? num(n['proteins'])),
            carbsG: clampMacro100(num(n['carbohydrates_100g']) ?? num(n['carbohydrates'])),
            fatG: clampMacro100(num(n['fat_100g']) ?? num(n['fat'])),
            ...(v0SugarRaw !== undefined ? { sugarG: clampMacro100(v0SugarRaw) } : {}),
          };
          const v0ServingG = clampServingGrams(
            (typeof p.serving_quantity === 'number' && p.serving_quantity > 0
              ? p.serving_quantity
              : undefined) ?? parseServingGrams(p.serving_size),
          );
          return barcodeJson(code, {
            found: true,
            source: 'open_food_facts_v0',
            barcode: code,
            name,
            brand: clampText(p.brands, 200),
            servingSize: clampText(p.serving_size, 100),
            servingQuantity: v0ServingG,
            per100g: v0Per100g,
            perServing: derivePerServing(v0Per100g, v0ServingG),
          }, BARCODE_FOUND_TTL_MS);
        }
      }
    } catch {
      upstreamFailed = true;
    } finally {
      if (v0TimeoutId) clearTimeout(v0TimeoutId);
    }

    // Not found in any database — or upstream failed (REL-16):
    // degraded tells the client "lookup unavailable, try again"
    // instead of presenting the new-barcode form for a real product.
    // P3-H5: cache genuine not-founds briefly; degraded (upstream
    // failure) is never cached so recovery is immediate.
    return barcodeJson(
      code,
      {
        found: false,
        ...(upstreamFailed ? { degraded: true } : {}),
        barcode: code,
        message: upstreamFailed
          ? 'Barcode lookup is temporarily unavailable. Please try again.'
          : 'Product not found in Open Food Facts or local databases.',
      },
      upstreamFailed ? 0 : BARCODE_NOT_FOUND_TTL_MS,
    );
  } catch (err: any) {
    const rawMsg = err?.message || 'Error looking up barcode.';
    reportServerError(req, '/api/barcode', err); // REL-5
    return NextResponse.json(
      { error: 'SERVER_ERROR', message: 'Error looking up barcode. Please try again later.' },
      { status: 500 }
    );
  }
}
