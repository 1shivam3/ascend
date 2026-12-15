import { FoodItem } from './types';
import { getCustomBarcode } from './storage';
import { apiFetch } from './api-client';
import { derivePerServing, parseServingGrams } from './barcode-scanner';

export { derivePerServing, parseServingGrams } from './barcode-scanner';

export interface ScannedProduct {
  barcode: string;
  name: string;
  brand?: string;
  /** LEG-12: provenance for ODbL attribution — Open Food Facts data
   * must be credited where displayed; remembered custom barcodes
   * are the user's own data and get no credit line. */
  source?: 'custom' | 'open-food-facts';
  servingSize?: string;
  servingQuantity?: number;
  servingUnit?: string;
  per100g: {
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    sugarG?: number;
  };
  perServing?: {
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    sugarG?: number;
  };
}

/** Fill servingQuantity/perServing gaps so every source (catalog,
 *  Open Food Facts, remembered custom) behaves the same in the UI. */
function normalizeProduct(p: ScannedProduct): ScannedProduct {
  const servingQuantity = p.servingQuantity ?? parseServingGrams(p.servingSize);
  return {
    ...p,
    servingQuantity,
    perServing: p.perServing ?? derivePerServing(p.per100g, servingQuantity),
  };
}

/**
 * FUNC-103: the same product scans as UPC-A (12 digits) on some
 * packages and EAN-13 (leading 0) on others. A remembered custom
 * barcode saved under one form must hit under the other.
 */
export function barcodeVariants(cleanBarcode: string): string[] {
  const variants = [cleanBarcode];
  if (cleanBarcode.length === 12) variants.push(`0${cleanBarcode}`);
  if (cleanBarcode.length === 13 && cleanBarcode.startsWith('0')) {
    variants.push(cleanBarcode.slice(1));
  }
  return variants;
}

export type BarcodeLookupResult =
  | { status: 'found'; product: ScannedProduct }
  | { status: 'not-found' }
  | { status: 'error' };

/**
 * Fetches verified product details and nutritional facts from Open Food Facts API.
 * Free, open-source worldwide database of 3M+ food products.
 *
 * FUNC-63: failure (network/timeout/5xx) is distinguished from a
 * genuine not-found — previously both presented the "new barcode"
 * form, so a transient outage got the user's guess saved as a custom
 * barcode shadowing the real product forever.
 */
export async function fetchProductByBarcodeResult(
  barcode: string
): Promise<BarcodeLookupResult> {
  const cleanBarcode = barcode.trim().replace(/\D/g, '');
  if (!cleanBarcode || cleanBarcode.length < 5) return { status: 'not-found' };

  // 1. Check local user custom database first (UPC-A/EAN-13 variants)
  for (const variant of barcodeVariants(cleanBarcode)) {
    const custom = getCustomBarcode(variant);
    if (custom) {
      return {
        status: 'found',
        product: normalizeProduct({
          barcode: custom.barcode,
          name: custom.name,
          source: 'custom',
          brand: custom.brand,
          servingSize: custom.servingSize,
          servingQuantity: custom.servingQuantity,
          per100g: custom.per100g,
        }),
      };
    }
  }

  try {
    const controller = new AbortController();
    // Route worst case is the shared 6s OFF budget + overhead
    // (REL-16; client timeout must exceed it).
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    // Call internal Next.js API route to bypass browser CORS and User-Agent restrictions
    const res = await apiFetch(`/api/barcode?code=${cleanBarcode}`, {
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!res.ok) return { status: 'error' };
    const data = await res.json();
    // REL-16: server-side upstream failure is an error, not a
    // genuine not-found (same FUNC-63 distinction, end to end).
    if (data.degraded) return { status: 'error' };
    if (data.found && data.per100g) {
      return {
        status: 'found',
        product: normalizeProduct({
          barcode: cleanBarcode,
          name: data.name,
          source: 'open-food-facts',
          brand: data.brand,
          servingSize: data.servingSize,
          servingQuantity: data.servingQuantity,
          per100g: data.per100g,
          perServing: data.perServing,
        }),
      };
    }
    return { status: 'not-found' };
  } catch (err) {
    console.warn('Error fetching barcode from /api/barcode:', err);
    return { status: 'error' };
  }
}

export async function fetchProductByBarcode(barcode: string): Promise<ScannedProduct | null> {
  const result = await fetchProductByBarcodeResult(barcode);
  return result.status === 'found' ? result.product : null;
}

/**
 * Converts a ScannedProduct into a pre-filled FoodItem
 */
export function scannedProductToFoodItem(
  product: ScannedProduct,
  mode: '100g' | 'serving' = '100g',
  customQuantity?: number
): FoodItem {
  // FUNC-30: a serving-mode request on a product whose per-serving
  // block was never derived still honors the known serving size.
  const perServing =
    product.perServing ?? derivePerServing(product.per100g, product.servingQuantity);
  if (mode === 'serving' && perServing) {
    const qty = customQuantity ?? 1;
    return {
      name: product.brand ? `${product.name} (${product.brand})` : product.name,
      calories: Math.round(perServing.calories * qty),
      proteinG: Number((perServing.proteinG * qty).toFixed(1)),
      carbsG: Number((perServing.carbsG * qty).toFixed(1)),
      fatG: Number((perServing.fatG * qty).toFixed(1)),
      ...(typeof perServing.sugarG === 'number'
        ? { sugarG: Number((perServing.sugarG * qty).toFixed(1)) }
        : {}),
      quantity: qty,
      unit: product.servingQuantity ? 'serving' : 'piece',
      ...(product.servingQuantity ? { servingGrams: product.servingQuantity } : {}),
    };
  }

  // 100g mode
  const qty = customQuantity ?? 100;
  const multiplier = qty / 100;
  return {
    name: product.brand ? `${product.name} (${product.brand})` : product.name,
    calories: Math.round(product.per100g.calories * multiplier),
    proteinG: Number((product.per100g.proteinG * multiplier).toFixed(1)),
    carbsG: Number((product.per100g.carbsG * multiplier).toFixed(1)),
    fatG: Number((product.per100g.fatG * multiplier).toFixed(1)),
    ...(typeof product.per100g.sugarG === 'number'
      ? { sugarG: Number((product.per100g.sugarG * multiplier).toFixed(1)) }
      : {}),
    quantity: qty,
    unit: 'g',
    ...(product.servingQuantity ? { servingGrams: product.servingQuantity } : {}),
  };
}
