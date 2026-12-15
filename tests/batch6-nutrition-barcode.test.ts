import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchProductByBarcode,
  fetchProductByBarcodeResult,
  scannedProductToFoodItem,
} from '../src/lib/openfoodfacts';
import { derivePerServing, parseServingGrams } from '../src/lib/barcode-scanner';
import { barcodeVariants } from '../src/lib/openfoodfacts';
import { getCustomBarcode } from '../src/lib/storage';
import {
  estimateMacros,
  nextFoodItemOnUnitChange,
  scaleFoodByQuantity,
} from '../src/lib/macros';
import type { FoodItem } from '../src/lib/types';

/**
 * Batch 6 — nutrition/barcode audit fixes.
 * FUNC-30 serving derivation, FUNC-31 unit conversion, FUNC-63
 * error-vs-not-found, FUNC-70 sugar scaling, FUNC-103 variants.
 * Camera generation-token behavior (FUNC-29) is logic in the modal
 * component; it needs a device to verify end to end.
 */

vi.mock('../src/lib/storage', () => ({
  getCustomBarcode: vi.fn(),
}));
const mockGetCustom = vi.mocked(getCustomBarcode);
const fetchMock = vi.fn();

function apiResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

const WHEY_PER100 = { calories: 388, proteinG: 70, carbsG: 10, fatG: 7, sugarG: 3 };

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  mockGetCustom.mockReset();
  mockGetCustom.mockReturnValue(null);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('FUNC-30 derivePerServing', () => {
  it('whey scoop: 36 g serving derives 140 kcal / 25.2 g protein, not 100 g', () => {
    expect(derivePerServing(WHEY_PER100, 36)).toEqual({
      calories: 140,
      proteinG: 25.2,
      carbsG: 3.6,
      fatG: 2.5,
      sugarG: 1.1,
    });
  });

  it('unknown/invalid serving grams derive nothing', () => {
    expect(derivePerServing(WHEY_PER100, undefined)).toBeUndefined();
    expect(derivePerServing(WHEY_PER100, 0)).toBeUndefined();
    expect(derivePerServing(WHEY_PER100, NaN)).toBeUndefined();
  });

  it('parses serving grams from label strings', () => {
    expect(parseServingGrams('1 scoop (36g)')).toBe(36);
    expect(parseServingGrams('1 pack (200ml)')).toBeUndefined();
    expect(parseServingGrams(undefined)).toBeUndefined();
  });

  it('catalog API product without perServing gets it derived client-side', async () => {
    fetchMock.mockResolvedValue(
      apiResponse({
        found: true,
        name: 'Biozyme Performance Whey',
        brand: 'MuscleBlaze',
        servingSize: '1 scoop (36g)',
        servingQuantity: 36,
        per100g: WHEY_PER100,
        // no perServing — the pre-fix catalog shape
      })
    );
    const p = await fetchProductByBarcode('8906067022137');
    expect(p?.perServing?.calories).toBe(140);
    const item = scannedProductToFoodItem(p!, 'serving', 1);
    expect(item.calories).toBe(140);
    expect(item.quantity).toBe(1);
    expect(item.servingGrams).toBe(36);
  });

  it('remembered custom barcode serving is respected on re-scan (FUNC-77)', async () => {
    mockGetCustom.mockReturnValue({
      barcode: '12345678',
      name: 'My Whey',
      per100g: WHEY_PER100,
      servingSize: '36g',
      servingQuantity: 36,
      updatedAt: 1,
    } as never);
    const p = await fetchProductByBarcode('12345678');
    expect(p?.perServing?.proteinG).toBe(25.2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serving mode derives even if perServing was never attached', () => {
    const item = scannedProductToFoodItem(
      {
        barcode: 'x',
        name: 'Whey',
        servingQuantity: 30,
        per100g: { calories: 390, proteinG: 90, carbsG: 1, fatG: 1 },
      },
      'serving',
      2
    );
    expect(item.calories).toBe(234);
    expect(item.proteinG).toBe(54);
  });
});

describe('FUNC-63 error vs not-found', () => {
  it('network failure is error, found:false is not-found, 5xx is error', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    expect((await fetchProductByBarcodeResult('8906067022137')).status).toBe('error');

    fetchMock.mockResolvedValue(apiResponse({ found: false }));
    expect((await fetchProductByBarcodeResult('8906067022137')).status).toBe('not-found');

    fetchMock.mockResolvedValue(apiResponse({}, false));
    expect((await fetchProductByBarcodeResult('8906067022137')).status).toBe('error');
  });
});

describe('FUNC-103 UPC-A / EAN-13 variants', () => {
  it('variant forms', () => {
    expect(barcodeVariants('748927028669')).toEqual(['748927028669', '0748927028669']);
    expect(barcodeVariants('0748927028669')).toEqual(['0748927028669', '748927028669']);
    expect(barcodeVariants('8906067022137')).toEqual(['8906067022137']);
  });

  it('custom barcode saved as UPC-A hits when scanned as EAN-13', async () => {
    mockGetCustom.mockImplementation((code: string) =>
      code === '748927028669'
        ? ({
            barcode: '748927028669',
            name: 'ON Whey',
            per100g: WHEY_PER100,
            servingQuantity: 31,
            updatedAt: 1,
          } as never)
        : null
    );
    const p = await fetchProductByBarcode('0748927028669');
    expect(p?.name).toBe('ON Whey');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('FUNC-31 meal-builder unit conversion', () => {
  it('1 katori dal -> grams keeps the amount of food (not 1 g)', () => {
    const row = estimateMacros('dal', 1, 'katori');
    const converted = nextFoodItemOnUnitChange(row, 'g');
    expect(converted.unit).toBe('g');
    expect(converted.quantity).toBeGreaterThan(100);
    expect(Math.abs(converted.calories - row.calories)).toBeLessThanOrEqual(2);
  });

  it('grams -> katori converts back', () => {
    const row = estimateMacros('dal', 150, 'g');
    const converted = nextFoodItemOnUnitChange(row, 'katori');
    expect(converted.quantity).toBeCloseTo(1, 1);
    expect(Math.abs(converted.calories - row.calories)).toBeLessThanOrEqual(2);
  });

  it('2 g -> kg is 0.002 kg, not 2 kg', () => {
    const row = estimateMacros('paneer', 2, 'g');
    const converted = nextFoodItemOnUnitChange(row, 'kg');
    expect(converted.quantity).toBe(0.002);
    expect(converted.calories).toBe(row.calories);
  });

  it('scanned/custom row macros are never re-estimated or zeroed', () => {
    const scanned: FoodItem = {
      name: 'Biozyme Performance Whey (MuscleBlaze)',
      quantity: 1,
      unit: 'serving',
      servingGrams: 36,
      calories: 140,
      proteinG: 25.2,
      carbsG: 3.6,
      fatG: 2.5,
      sugarG: 1.1,
    };
    const inGrams = nextFoodItemOnUnitChange(scanned, 'g');
    expect(inGrams.quantity).toBe(36);
    expect(inGrams.calories).toBe(140);
    expect(inGrams.proteinG).toBe(25.2);
    const back = nextFoodItemOnUnitChange(inGrams, 'serving');
    expect(back.quantity).toBe(1);
    expect(back.calories).toBe(140);
  });

  it('unmatched hand-entered row keeps macros across unit change', () => {
    const row: FoodItem = {
      name: 'Mystery Mix',
      quantity: 50,
      unit: 'g',
      calories: 200,
      proteinG: 10,
      carbsG: 20,
      fatG: 8,
      isUnmatched: true,
    };
    const converted = nextFoodItemOnUnitChange(row, 'oz');
    expect(converted.quantity).toBeCloseTo(1.76, 2);
    expect(converted.calories).toBe(200);
    expect(converted.proteinG).toBe(10);
  });

  it('piece conversion uses the food piece weight (roti)', () => {
    const row = estimateMacros('roti', 2, 'piece');
    const converted = nextFoodItemOnUnitChange(row, 'g');
    expect(converted.quantity).toBeGreaterThan(40);
    expect(Math.abs(converted.calories - row.calories)).toBeLessThanOrEqual(2);
  });

  it('no quantity yet: relabel only, macros untouched', () => {
    const row: FoodItem = {
      name: 'dal',
      quantity: undefined,
      unit: 'g',
      calories: 116,
      proteinG: 9,
      carbsG: 20,
      fatG: 0.4,
    };
    const converted = nextFoodItemOnUnitChange(row, 'katori');
    expect(converted.unit).toBe('katori');
    expect(converted.calories).toBe(116);
  });
});

describe('FUNC-70 sugar scaling', () => {
  it('scaleFoodByQuantity scales sugarG proportionally', () => {
    const row: FoodItem = {
      name: 'Whey',
      quantity: 36,
      unit: 'g',
      calories: 140,
      proteinG: 25.2,
      carbsG: 3.6,
      fatG: 2.5,
      sugarG: 1.1,
    };
    const doubled = scaleFoodByQuantity(row, 72);
    expect(doubled.sugarG).toBe(2.2);
    expect(doubled.calories).toBe(280);
  });
});
