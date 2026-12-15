import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  encodeProgramForSharing,
  decodeProgramFromHash,
} from '../src/lib/program-sharing';
import {
  estimateMacros,
  parseNaturalMealOffline,
  nextFoodItemOnNameChange,
} from '../src/lib/macros';
import {
  MAX_BACKUP_IMPORT_BYTES,
  backupExceedsImportCap,
  importFullBackupJSON,
  getLastImportError,
} from '../src/lib/storage';
import { isZeroMacroItem } from '../src/lib/barcode-scanner';
import { en } from '../src/lib/i18n/en';
import { hi } from '../src/lib/i18n/hi';
import type { FoodItem, PlannedWorkout } from '../src/lib/types';

/**
 * Batch 11a group D — FUNC-65/66/67 sharing, FUNC-68/69/72 food
 * parsing + builder, FUNC-73/74 backup caps + partial restore,
 * FUNC-75 remainder zero-macro catalog confirm.
 * Component-only behavior (QR sequence token, follower-tab guard,
 * two-tap zero confirm) is pinned by source assertions, matching
 * prior batches; the pure logic is exercised directly.
 */

const plan = (partial: Partial<PlannedWorkout> = {}): PlannedWorkout =>
  ({
    id: 'p1',
    name: 'Push Day',
    description: 'Week 3 notes',
    exercises: [
      { name: 'Bench Press', targetSets: 4, targetReps: 8 },
    ],
    ...partial,
  }) as PlannedWorkout;

const src = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('FUNC-66 clearing the share note actually clears it', () => {
  it('untouched note: description still travels', () => {
    const decoded = decodeProgramFromHash(
      encodeProgramForSharing(plan(), 'Coach', 'Week 3 notes')
    );
    expect(decoded?.description).toBe('Week 3 notes');
    expect(decoded?.notes).toBe('Week 3 notes');
  });

  it('touched/cleared note: description is not encoded separately', () => {
    const decoded = decodeProgramFromHash(
      encodeProgramForSharing(plan(), 'Coach', undefined, {
        includeDescription: false,
      })
    );
    expect(decoded?.notes).toBeUndefined();
    expect(decoded?.description).toBeUndefined();
  });

  it('modal seeds coach name on open and caps inputs', () => {
    const modal = src('src/components/ShareProgramModal.tsx');
    expect(modal).toContain('setCoachName(profile?.name');
    expect(modal).toContain('includeDescription: !notesTouched');
    expect(modal).toContain('maxLength={100}');
    expect(modal).toContain('maxLength={500}');
  });
});

describe('FUNC-65 QR regeneration cannot go stale or fail silently', () => {
  it('modal uses a sequence token, clears before regen, has error state', () => {
    const modal = src('src/components/ShareProgramModal.tsx');
    expect(modal).toContain('qrSeqRef');
    expect(modal).toContain('setQrCodeDataUrl(null)');
    expect(modal).toContain('setQrError(true)');
    expect(modal).toContain("t('share.qrTooLarge')");
    // No unguarded .then(setQrCodeDataUrl) left.
    expect(modal).not.toContain('.then(setQrCodeDataUrl)');
  });
});

describe('FUNC-67 corrupt share links fail loudly', () => {
  const encodeRaw = (payload: unknown) => {
    const b64 = Buffer.from(JSON.stringify(payload), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return `v1_${b64}`;
  };

  it('round-trips a valid program', () => {
    const decoded = decodeProgramFromHash(encodeProgramForSharing(plan()));
    expect(decoded?.name).toBe('Push Day');
    expect(decoded?.exercises).toHaveLength(1);
  });

  it('rejects wrong/missing version, blank name, zero exercises', () => {
    const ex = [{ n: 'Squat', s: 3, r: 5 }];
    expect(decodeProgramFromHash(encodeRaw({ v: 2, n: 'X', ex }))).toBeNull();
    expect(decodeProgramFromHash(encodeRaw({ n: 'X', ex }))).toBeNull();
    expect(decodeProgramFromHash(encodeRaw({ v: 1, n: '   ', ex }))).toBeNull();
    expect(decodeProgramFromHash(encodeRaw({ v: 1, n: 'X', ex: [] }))).toBeNull();
    expect(
      decodeProgramFromHash(encodeRaw({ v: 1, n: 'X', ex: [{ s: 3, r: 5 }] }))
    ).toBeNull();
    expect(decodeProgramFromHash('v1_not-valid-base64!!!')).toBeNull();
  });

  it('ClientApp toasts and strips the hash on decode failure', () => {
    const app = src('src/components/ClientApp.tsx');
    expect(app).toContain("t('share.invalidLinkMsg')");
    expect(app).toContain('window.history.replaceState');
  });
});

describe('FUNC-68 numeric food names are dishes, not quantities', () => {
  it('"chicken 65" parses as one serving of chicken 65, not 65 g chicken', () => {
    const [item] = parseNaturalMealOffline('chicken 65');
    expect(item.name.toLowerCase()).toBe('chicken 65');
    expect(item.quantity).toBe(1);
    expect(item.unit).toBe('piece');
    // 200 g piece weight at 280 kcal/100g.
    expect(item.calories).toBe(560);
    expect(item.isUnmatched).toBeFalsy();
  });

  it('"britannia 50 50" parses as one biscuit, not 50 g', () => {
    const [item] = parseNaturalMealOffline('britannia 50 50');
    expect(item.name.toLowerCase()).toBe('britannia 50 50');
    expect(item.quantity).toBe(1);
    // 10 g piece at 480 kcal/100g.
    expect(item.calories).toBe(48);
  });

  it('estimateMacros without quantity returns per-100g of the dish', () => {
    const est = estimateMacros('chicken 65');
    expect(est.calories).toBe(280);
    expect(est.quantity).toBeUndefined();
  });

  it('explicit quantity still works: "chicken 65 200g" and "2 chicken 65"', () => {
    const [a] = parseNaturalMealOffline('chicken 65 200g');
    expect(a.calories).toBe(560);
    const [b] = parseNaturalMealOffline('2 chicken 65');
    expect(b.calories).toBe(1120);
  });

  it('ordinary suffix quantities still parse', () => {
    const [item] = parseNaturalMealOffline('paneer 200g');
    expect(item.quantity).toBe(200);
    expect(item.calories).toBe(530);
  });
});

describe('FUNC-69 unknown units are piece-weight estimates, never grams', () => {
  it('"paneer 2 packets" is not 2 g', () => {
    const [item] = parseNaturalMealOffline('paneer 2 packets');
    expect(item.quantity).toBe(2);
    expect(item.unit).toBe('piece');
    expect(item.calories).toBeGreaterThan(100);
    expect(item.isApproximateMatch).toBe(true);
  });

  it('"2 packets paneer" likewise', () => {
    const [item] = parseNaturalMealOffline('2 packets paneer');
    expect(item.quantity).toBe(2);
    expect(item.calories).toBeGreaterThan(100);
    expect(item.isApproximateMatch).toBe(true);
  });

  it('explicit unknown unit in estimateMacros is flagged', () => {
    const est = estimateMacros('paneer', 2, 'packets');
    expect(est.calories).toBeGreaterThan(100);
    expect(est.isApproximateMatch).toBe(true);
    expect(est.unit).toBe('piece');
  });

  it('known units are unaffected', () => {
    const est = estimateMacros('paneer', 200, 'g');
    expect(est.calories).toBe(530);
    expect(est.isApproximateMatch).toBeFalsy();
  });
});

describe('FUNC-72 renaming a builder row with quantity unset zeroes macros', () => {
  const row: FoodItem = {
    name: 'Paneer',
    calories: 530,
    proteinG: 36,
    carbsG: 8,
    fatG: 40,
    sugarG: 4,
    quantity: undefined,
    unit: 'g',
  };

  it('zeroes previous macros and refreshes match flags', () => {
    const next = nextFoodItemOnNameChange(row, 'Chicken Breast');
    expect(next.name).toBe('Chicken Breast');
    expect(next.calories).toBe(0);
    expect(next.proteinG).toBe(0);
    expect(next.carbsG).toBe(0);
    expect(next.fatG).toBe(0);
    expect(next.sugarG).toBeUndefined();
    expect(next.isUnmatched).toBe(false);
  });

  it('with a quantity, re-estimates for the new name', () => {
    const next = nextFoodItemOnNameChange(
      { ...row, quantity: 100 },
      'Chicken Breast'
    );
    expect(next.calories).toBe(165);
    expect(next.proteinG).toBe(31);
  });

  it('MealsPage routes name changes through the helper', () => {
    expect(src('src/components/MealsPage.tsx')).toContain(
      'nextFoodItemOnNameChange(prev[index]'
    );
  });
});

class MockStorage implements Storage {
  private store = new Map<string, string>();
  failKeys = new Set<string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
    this.failKeys.clear();
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number) {
    return Array.from(this.store.keys())[index] || null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    if (this.failKeys.has(key)) throw new Error('QuotaExceededError');
    this.store.set(key, String(value));
  }
}
const mockStorage = new MockStorage();

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.clear();
  Object.defineProperty(global, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(global, 'window', {
    value: { localStorage: mockStorage },
    writable: true,
    configurable: true,
  });
});

describe('FUNC-73 one backup cap everywhere', () => {
  it('cap is 20MB and the export warning uses it', () => {
    expect(MAX_BACKUP_IMPORT_BYTES).toBe(20 * 1024 * 1024);
    expect(backupExceedsImportCap('x'.repeat(MAX_BACKUP_IMPORT_BYTES + 1))).toBe(true);
    expect(backupExceedsImportCap('{}')).toBe(false);
  });

  it('no component hardcodes its own import cap', () => {
    for (const rel of [
      'src/components/DataVaultModal.tsx',
      'src/components/SettingsView.tsx',
      'src/components/Onboarding.tsx',
    ]) {
      const s = src(rel);
      expect(s).toContain('MAX_BACKUP_IMPORT_BYTES');
      expect(s).not.toContain('20 * 1024 * 1024');
      expect(s).not.toContain('10 * 1024 * 1024');
    }
  });

  it('every exporter warns when over the cap', () => {
    for (const rel of [
      'src/components/DataVaultModal.tsx',
      'src/components/SettingsView.tsx',
      'src/components/BackupNudge.tsx',
    ]) {
      expect(src(rel)).toContain('backupExceedsImportCap');
    }
  });
});

describe('FUNC-74 partial restore rolls back; follower imports guarded', () => {
  const backup = JSON.stringify({
    version: '2.0.0',
    profile: { id: 'u1', name: 'Restored' },
    workouts: [],
    meals: [],
    customBarcodes: { '12345': { barcode: '12345', name: 'New Bar' } },
    progressPhotos: [
      { id: 'ph1', dataUrl: 'data:image/png;base64,AAAA' },
    ],
  });

  it('main-write quota failure leaves side data untouched', () => {
    mockStorage.setItem('ascend_custom_barcodes', '{"old":{}}');
    mockStorage.setItem('ascend_progress_photos_v1', '[{"id":"old"}]');
    mockStorage.failKeys.add('ascend_store');
    expect(importFullBackupJSON(backup)).toBe(false);
    expect(getLastImportError()).toContain('Nothing was changed');
    expect(mockStorage.getItem('ascend_custom_barcodes')).toBe('{"old":{}}');
    expect(mockStorage.getItem('ascend_progress_photos_v1')).toBe('[{"id":"old"}]');
    expect(mockStorage.getItem('ascend_store')).toBeNull();
  });

  it('side-write failure rolls the main blob back too', () => {
    const oldBlob = JSON.stringify({ state: { profile: { name: 'Old' } }, version: 4 });
    mockStorage.setItem('ascend_store', oldBlob);
    mockStorage.setItem('ascend_custom_barcodes', '{"old":{}}');
    mockStorage.failKeys.add('ascend_progress_photos_v1');
    expect(importFullBackupJSON(backup)).toBe(false);
    expect(mockStorage.getItem('ascend_store')).toBe(oldBlob);
    expect(mockStorage.getItem('ascend_custom_barcodes')).toBe('{"old":{}}');
  });

  it('successful restore writes main + side data', () => {
    expect(importFullBackupJSON(backup)).toBe(true);
    const blob = JSON.parse(mockStorage.getItem('ascend_store')!);
    expect(blob.state.profile.name).toBe('Restored');
    expect(blob.state.progressPhotos).toBeUndefined();
    expect(mockStorage.getItem('ascend_custom_barcodes')).toContain('New Bar');
    expect(mockStorage.getItem('ascend_progress_photos_v1')).toContain('ph1');
  });

  it('all import entry points take the persist guard first', () => {
    for (const rel of [
      'src/components/DataVaultModal.tsx',
      'src/components/SettingsView.tsx',
      'src/components/Onboarding.tsx',
    ]) {
      expect(src(rel)).toContain('ensureImportWillPersist');
    }
  });
});

describe('FUNC-75 remainder: zero-macro catalog items confirm explicitly', () => {
  it('isZeroMacroItem detects all-zero nutrition only', () => {
    expect(isZeroMacroItem({ calories: 0, proteinG: 0, carbsG: 0, fatG: 0 })).toBe(true);
    expect(isZeroMacroItem({ calories: 0, proteinG: 5, carbsG: 0, fatG: 0 })).toBe(false);
    expect(isZeroMacroItem({ calories: 120, proteinG: 0, carbsG: 0, fatG: 0 })).toBe(false);
  });

  it('modal arms a named second confirmation before logging', () => {
    const modal = src('src/components/BarcodeScannerModal.tsx');
    expect(modal).toContain('isZeroMacroItem(currentFoodItem)');
    expect(modal).toContain('zeroConfirmName');
    expect(modal).toContain("t('scan2.zeroMacroTitle', { name: currentFoodItem.name })");
    expect(modal).toContain("t('scan2.addAnyway')");
  });
});

describe('Batch 11a i18n parity', () => {
  it('new keys exist in en and hi', () => {
    const keys = [
      'share.qrTooLarge',
      'share.invalidLinkTitle',
      'share.invalidLinkMsg',
      'vault.exportTooLargeTitle',
      'vault.exportTooLargeMsg',
      'vault.importNotSavedTitle',
      'vault.importNotSavedMsg',
      'vault.sideRestoreTitle',
      'vault.sideRestoreMsg',
      'scan2.zeroMacroTitle',
      'scan2.zeroMacroMsg',
      'scan2.addAnyway',
    ] as const;
    for (const k of keys) {
      expect(en[k], `en ${k}`).toBeTruthy();
      expect((hi as Record<string, string>)[k], `hi ${k}`).toBeTruthy();
    }
  });
});
