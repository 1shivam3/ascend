import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  useStore,
  mainStoreStorage,
  getPersistSaveFailed,
  isMainStoreWriteBlocked,
  PERSIST_VERSION,
} from '@/lib/store';
import {
  sanitizeStateSlices,
  withCorruptBlobQuarantine,
  withPersistVersionGuard,
  getPersistHealthNotices,
  resetPersistHealthNoticesForTests,
} from '@/lib/persist-sanitize';
import { getAbsurdQuantityWarning } from '@/lib/macros';
import { warnIfSaveNotPersisted } from '@/lib/save-health-toast';
import { en } from '@/lib/i18n/en';
import { hi } from '@/lib/i18n/hi';

// Batch 15 Part D — Chaos P3-C1 (silent write-block/quarantine),
// P3-C2 (create-boundary caps), P3-C4 (quota-full at save time).

class MockStorage implements Storage {
  private store = new Map<string, string>();
  failSets = false;
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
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
    if (this.failSets) {
      const err = new Error('Storage quota exceeded');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.store.set(key, String(value));
  }
}

const mockStorage = new MockStorage();
const read = (p: string) => readFileSync(p, 'utf8');

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.clear();
  mockStorage.failSets = false;
  Object.defineProperty(global, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
  resetPersistHealthNoticesForTests();
  // Clear any write block / health flag left by a prior case.
  mainStoreStorage.removeItem('ascend_store');
  mainStoreStorage.setItem('ascend_store', '{}');
  useStore.setState({ meals: [], workouts: [] });
});

describe('P3-C1 persist-health notices are surfaced, not console-only', () => {
  it('future-version write block records a notice; explicit wipe clears it', () => {
    const backing = new Map<string, string>();
    const inner = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
      removeItem: (k: string) => void backing.delete(k),
    };
    backing.set(
      'ascend_store',
      JSON.stringify({ state: { profile: null }, version: PERSIST_VERSION + 1 }),
    );
    const guarded = withPersistVersionGuard(inner, PERSIST_VERSION);
    guarded.getItem('ascend_store');
    expect(guarded.isWriteBlocked('ascend_store')).toBe(true);
    expect(getPersistHealthNotices()).toContainEqual({
      kind: 'write-blocked',
      name: 'ascend_store',
    });
    guarded.removeItem('ascend_store');
    expect(getPersistHealthNotices()).toEqual([]);
  });

  it('corrupt blob quarantine records a notice', () => {
    const inner = {
      getItem: (_name: string) => 'not-json{{{',
      setItem: (_name: string, _value: string) => {},
      removeItem: (_name: string) => {},
    };
    const wrapped = withCorruptBlobQuarantine(inner);
    expect(wrapped.getItem('ascend_store')).toBeNull();
    expect(getPersistHealthNotices()).toContainEqual({
      kind: 'corrupt-quarantine',
      name: 'ascend_store',
    });
  });

  it('banner is mounted on every ClientApp surface and copy exists en+hi', () => {
    const client = read('src/components/ClientApp.tsx');
    expect(client.match(/<PersistHealthBanner \/>/g)).toHaveLength(3);
    const banner = read('src/components/ui/PersistHealthBanner.tsx');
    // Write-blocked row has no dismiss handler; quarantine/recovery do.
    expect(banner).toContain("t('persistHealth.writeBlocked')");
    expect(banner).toContain('clearPersistHealthNotice');
    for (const key of [
      'persistHealth.writeBlocked',
      'persistHealth.saveFailed',
      'persistHealth.quarantine',
      'persistHealth.recovered',
      'persistHealth.dismiss',
      'toast.saveNotPersisted',
      'toast.titleSaveNotPersisted',
      'toast.absurdMacro',
      'lp.toastTooHeavy',
      'lp.toastTooHeavyT',
    ] as const) {
      expect(en[key]).toBeTruthy();
      expect(hi[key]).toBeTruthy();
    }
    // Honest subset wording: recovery copy names what may be missing.
    expect(en['persistHealth.recovered']).toMatch(/water/i);
    expect(en['persistHealth.recovered']).toMatch(/streak/i);
    // Disaster recovery in store records the notice.
    expect(read('src/lib/store.ts')).toContain(
      "recordPersistHealthNotice('disaster-recovery')",
    );
  });
});

describe('P3-C2 create-boundary caps', () => {
  it('addWorkout clamps weight/reps to update/persist caps (kg and lbs)', () => {
    useStore.getState().addWorkout({
      id: 'w-absurd',
      date: '2026-12-10',
      name: 'Absurd',
      exercises: [
        {
          name: 'Squat',
          sets: [
            { weight: 99999, reps: 99999, unit: 'kg', completed: true },
            { weight: 99999, reps: 5, unit: 'lbs', completed: true },
          ],
        },
      ],
    } as never);
    const saved = useStore.getState().workouts.find((w) => w.id === 'w-absurd');
    expect(saved?.exercises[0].sets[0].weight).toBe(500);
    expect(saved?.exercises[0].sets[0].reps).toBe(100);
    expect(saved?.exercises[0].sets[1].weight).toBeLessThanOrEqual(1102.3);
  });

  it('addMeal validates shape and clamps food numerics to update caps', () => {
    const s = useStore.getState();
    s.addMeal({ name: 'No id', date: '2026-12-10', foods: [] } as never);
    s.addMeal({ id: 'm-bad-date', name: 'X', date: 'not-a-date', foods: [] } as never);
    s.addMeal({ id: 'm-bad-foods', name: 'X', date: '2026-12-10', foods: 'x' } as never);
    expect(useStore.getState().meals).toEqual([]);

    s.addMeal({
      id: 'm-absurd',
      name: 'Absurd',
      date: '2026-12-10T12:00:00.000Z',
      foods: [
        {
          name: 'Crafted',
          calories: 1e9,
          proteinG: 1e9,
          carbsG: -5,
          fatG: Number.NaN,
          quantity: 1e9,
          unit: 'g',
        },
      ],
    } as never);
    const meal = useStore.getState().meals.find((m) => m.id === 'm-absurd');
    expect(meal?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(meal?.foods[0].calories).toBe(10000);
    expect(meal?.foods[0].proteinG).toBe(2000);
    expect(meal?.foods[0].carbsG).toBe(0);
    expect(meal?.foods[0].fatG).toBe(0);
  });

  it('absurd guard caps protein/carbs/fat even when calories lie low', () => {
    expect(
      getAbsurdQuantityWarning({ name: 'Shake', calories: 100, proteinG: 5000 }),
    ).toMatchObject({ key: 'toast.absurdMacro' });
    expect(
      getAbsurdQuantityWarning({ name: 'Rice', calories: 100, carbsG: 5000 }),
    ).toMatchObject({ key: 'toast.absurdMacro' });
    expect(
      getAbsurdQuantityWarning({ name: 'Oil', calories: 100, fatG: 900 }),
    ).toMatchObject({ key: 'toast.absurdMacro' });
    expect(
      getAbsurdQuantityWarning({
        name: 'Dal',
        calories: 300,
        proteinG: 18,
        carbsG: 40,
        fatG: 8,
        quantity: 200,
        unit: 'g',
      }),
    ).toBeNull();
  });

  it('persist-sanitize clamps crafted-backup food numerics (meal/favorite/custom)', () => {
    const validFood = {
      name: 'Dal',
      calories: 300,
      proteinG: 18,
      carbsG: 40,
      fatG: 8,
      quantity: 200,
      unit: 'g',
    };
    const { state, report } = sanitizeStateSlices({
      meals: [
        {
          id: 'm1',
          date: '2026-12-10',
          name: 'Crafted',
          foods: [
            { name: 'Bomb', calories: 1e9, proteinG: 1e9, carbsG: 1e9, fatG: 1e9, quantity: 1e9, sugarG: 1e9 },
            validFood,
          ],
        },
      ],
      favoriteFoods: [{ id: 'f1', name: 'Bomb', calories: 1e9, proteinG: 1e9, carbsG: 0, fatG: 0, unit: 'g' }],
      customFoods: [{ id: 'c1', name: 'Bomb', calories: 1e9, proteinG: 0, carbsG: 1e9, fatG: 0, unit: 'g', createdAt: 'x' }],
    });
    const meals = state.meals as Array<{ foods: Array<Record<string, number>> }>;
    expect(meals[0].foods[0].calories).toBe(10000);
    expect(meals[0].foods[0].proteinG).toBe(2000);
    expect(meals[0].foods[0].carbsG).toBe(2000);
    expect(meals[0].foods[0].fatG).toBe(2000);
    expect(meals[0].foods[0].quantity).toBe(100000);
    expect(meals[0].foods[0].sugarG).toBe(2000);
    // Valid food passes through by reference.
    expect(meals[0].foods[1]).toBe(validFood);
    const favs = state.favoriteFoods as Array<Record<string, number>>;
    const customs = state.customFoods as Array<Record<string, number>>;
    expect(favs[0].calories).toBe(10000);
    expect(customs[0].carbsG).toBe(2000);
    expect(report.repaired.meals).toBeGreaterThan(0);
  });
});

describe('P3-C4 quota-full surfaced at save time', () => {
  it('meal save under quota flips save-failed and warns instead of success-only', () => {
    mockStorage.failSets = true;
    useStore.getState().addMeal({
      id: 'm-quota',
      name: 'Quota meal',
      date: '2026-12-10',
      foods: [{ name: 'Dal', calories: 300, proteinG: 18, carbsG: 40, fatG: 8 }],
    } as never);
    // In memory it exists; persistence honestly reports failure.
    expect(useStore.getState().meals.some((m) => m.id === 'm-quota')).toBe(true);
    expect(getPersistSaveFailed()).toBe(true);
    const toast = { error: vi.fn() };
    const t = (k: string) => en[k as keyof typeof en] as string;
    expect(warnIfSaveNotPersisted(toast, t as never)).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(
      en['toast.saveNotPersisted'],
      en['toast.titleSaveNotPersisted'],
    );
  });

  it('healthy save does not warn', () => {
    useStore.getState().addMeal({
      id: 'm-ok',
      name: 'OK meal',
      date: '2026-12-10',
      foods: [{ name: 'Dal', calories: 300, proteinG: 18, carbsG: 40, fatG: 8 }],
    } as never);
    expect(getPersistSaveFailed()).toBe(false);
    const toast = { error: vi.fn() };
    expect(warnIfSaveNotPersisted(toast, ((k: string) => k) as never)).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('write-blocked main store counts as save-failed (P3-C1 x C4)', () => {
    mockStorage.setItem(
      'ascend_store',
      JSON.stringify({ state: { profile: null }, version: PERSIST_VERSION + 1 }),
    );
    mainStoreStorage.getItem('ascend_store');
    expect(isMainStoreWriteBlocked()).toBe(true);
    expect(getPersistSaveFailed()).toBe(true);
    expect(getPersistHealthNotices()).toContainEqual({
      kind: 'write-blocked',
      name: 'ascend_store',
    });
    // Cleanup: explicit wipe clears the block for later suites.
    mainStoreStorage.removeItem('ascend_store');
    expect(isMainStoreWriteBlocked()).toBe(false);
  });

  it('meal/workout save surfaces call the warning helper', () => {
    for (const file of [
      'src/components/MealsPage.tsx',
      'src/components/HomePage.tsx',
      'src/components/ScanMealModal.tsx',
      'src/components/WorkoutPage.tsx',
      'src/components/LogPastWorkoutModal.tsx',
    ]) {
      expect(read(file)).toContain('warnIfSaveNotPersisted(toast, t)');
    }
  });
});
