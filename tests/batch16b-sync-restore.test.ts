/**
 * Batch 16b — Phase-3 persona LOWs:
 *  P3-N5 merge choice is state-based (restored session / slow OAuth
 *        gate; no 1h intent window), without weakening P3-H1 intent
 *  P3-N6 backup restore replaces check-ins/muscles/uiPrefs/barcodes
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

class MockStorage {
  private map = new Map<string, string>();
  getItem(k: string) {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

let upsertCalls = 0;
const mockChain = () => {
  const o: any = {
    eq: () => o,
    select: () => o,
    order: () => o,
    limit: () => o,
    in: () => o,
    range: async () => ({ data: [], error: null }),
    maybeSingle: async () => ({ data: { id: 'user-gate-1' }, error: null }),
    upsert: async () => {
      upsertCalls += 1;
      return { error: null };
    },
    delete: () => o,
    then: (resolve: any) => resolve({ data: [], error: null }),
  };
  return o;
};
const mockClient = {
  from: () => mockChain(),
  auth: {
    getUser: async () => ({
      data: {
        user: {
          id: 'user-gate-1',
          email: 'gate@example.com',
          user_metadata: {},
          app_metadata: { provider: 'google' },
          is_anonymous: false,
        },
      },
    }),
    getSession: async () => ({ data: { session: null } }),
  },
};

vi.mock('@/lib/supabase/client', () => ({ getSupabase: () => mockClient }));

import {
  syncEngine,
  mergeChoiceDataSignature,
  writeMergeChoiceResolved,
  readMergeChoiceResolved,
  writeSignInIntent,
  readSignInIntentAt,
} from '@/lib/supabase/sync';
import { useStore, DEFAULT_UI_PREFERENCES } from '@/lib/store';
import { restoreBackupSideData, getCustomBarcodes } from '@/lib/storage';
import {
  registerCustomExerciseMuscle,
  resolveExerciseMuscle,
} from '@/lib/exercise-library';

let storage: MockStorage;
beforeEach(() => {
  vi.clearAllMocks();
  upsertCalls = 0;
  storage = new MockStorage();
  Object.defineProperty(global, 'localStorage', {
    value: storage,
    writable: true,
    configurable: true,
  });
  (global as any).window = global;
  Object.defineProperty(global.navigator, 'onLine', {
    get: () => true,
    configurable: true,
  });
  useStore.getState().clearAllData();
  (syncEngine as any).pendingMergeChoiceFor = null;
  (syncEngine as any).currentUser = null;
});

function seedGuestWithData() {
  useStore.setState({
    profile: { id: 'guest_0123456789abcdef', name: 'Guest' } as any,
    workouts: [{ id: 'w1', name: 'W', date: '2026-11-01', exercises: [] } as any],
  });
}

describe('P3-N5 state-based merge gate', () => {
  it('restored session with NO sign-in intent gates instead of silent-merging', async () => {
    seedGuestWithData();
    expect(readSignInIntentAt()).toBeNull();
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getStatus().pendingMergeChoice).toBe(true);
    // Guest data untouched while paused.
    expect(useStore.getState().workouts.map((w) => w.id)).toEqual(['w1']);
    expect(useStore.getState().profile?.id).toBe('guest_0123456789abcdef');
  });

  it('stale intent (slow OAuth/OTP, >1h) gates the same way', async () => {
    seedGuestWithData();
    storage.setItem(
      'ascend_signin_intent',
      JSON.stringify({ at: Date.now() - 2 * 60 * 60 * 1000 }),
    );
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getStatus().pendingMergeChoice).toBe(true);
  });

  it('already-linked profile syncs without gating (ordinary returning user)', async () => {
    useStore.setState({
      profile: { id: 'user-gate-1', name: 'Linked' } as any,
      workouts: [{ id: 'w1', name: 'W', date: '2026-11-01', exercises: [] } as any],
    });
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getStatus().pendingMergeChoice).toBe(false);
  });

  it('a recorded resolution for this exact data stands the gate down', async () => {
    seedGuestWithData();
    writeMergeChoiceResolved(
      'user-gate-1',
      mergeChoiceDataSignature(useStore.getState()),
    );
    await syncEngine.triggerSyncNow();
    expect(syncEngine.getStatus().pendingMergeChoice).toBe(false);
  });

  it('push-only path gates too — first debounced edit cannot slip guest rows up', async () => {
    seedGuestWithData();
    await (syncEngine as any).syncPush();
    expect(syncEngine.getStatus().pendingMergeChoice).toBe(true);
    expect(upsertCalls).toBe(0);
  });

  it('suppressMergeGateFor records AuthModal resolution and clears the intent', () => {
    seedGuestWithData();
    writeSignInIntent();
    expect(readSignInIntentAt()).not.toBeNull();
    syncEngine.suppressMergeGateFor('user-gate-1');
    expect(readMergeChoiceResolved()).toContain('user-gate-1:');
    // P3-H1: intent does not linger to honour a later callback.
    expect(readSignInIntentAt()).toBeNull();
  });
});

describe('P3-N6 backup restore replaces, not merges', () => {
  it('check-ins, muscles, uiPrefs replace current state when present in backup', () => {
    useStore.setState({
      dailyCheckins: {
        '2026-12-01': { mood: 1 } as any,
        '2026-12-02': { mood: 2 } as any,
      },
      customExerciseMuscles: { zzoldcustom: 'Arms', sharedmove: 'Legs' } as any,
      uiPreferences: {
        ...DEFAULT_UI_PREFERENCES,
        language: 'hi',
        gamificationEnabled: false,
        density: 'detailed',
      } as any,
    });
    registerCustomExerciseMuscle('zzoldcustom', 'Arms');
    expect(resolveExerciseMuscle('zzoldcustom')).toBe('Arms');

    const ok = useStore.getState().importAllData({
      version: '2.0.0',
      profile: { id: 'guest_restore', name: 'Restored' },
      workouts: [],
      dailyCheckins: { '2026-12-02': { mood: 5 }, '2026-12-03': { mood: 4 } },
      customExerciseMuscles: { sharedmove: 'Back' },
      uiPreferences: { language: 'en', density: 'simple' },
    } as any);
    expect(ok).toBe(true);

    const s = useStore.getState();
    // Exact backup contents — 2026-12-01 did not survive.
    expect(Object.keys(s.dailyCheckins).sort()).toEqual(['2026-12-02', '2026-12-03']);
    expect((s.dailyCheckins['2026-12-02'] as any).mood).toBe(5);
    expect(s.customExerciseMuscles).toEqual({ sharedmove: 'Back' });
    // Registry replaced too: removed custom no longer classifies.
    expect(resolveExerciseMuscle('zzoldcustom')).toBeNull();
    expect(resolveExerciseMuscle('sharedmove')).toBe('Back');
    // uiPrefs: backup over defaults, not over current device prefs.
    expect(s.uiPreferences.language).toBe('en');
    expect(s.uiPreferences.density).toBe('simple');
    expect(s.uiPreferences.gamificationEnabled).toBe(true);
  });

  it('absent slices (old backup) keep current state', () => {
    useStore.setState({
      dailyCheckins: { '2026-12-01': { mood: 3 } as any },
      customExerciseMuscles: { keepmove: 'Core' } as any,
      uiPreferences: { ...DEFAULT_UI_PREFERENCES, language: 'hi' } as any,
    });
    const ok = useStore.getState().importAllData({
      version: '2.0.0',
      profile: { id: 'guest_restore', name: 'Restored' },
      workouts: [],
    } as any);
    expect(ok).toBe(true);
    const s = useStore.getState();
    expect(Object.keys(s.dailyCheckins)).toEqual(['2026-12-01']);
    expect(s.customExerciseMuscles).toEqual({ keepmove: 'Core' });
    expect(s.uiPreferences.language).toBe('hi');
  });

  it('custom barcodes replace; absent barcode slice leaves current untouched', () => {
    storage.setItem(
      'ascend_custom_barcodes',
      JSON.stringify({ '111': { name: 'Old', calories: 1 } }),
    );
    expect(
      restoreBackupSideData({
        customBarcodes: { '222': { name: 'New', calories: 2 } },
      } as any),
    ).toBe(true);
    expect(Object.keys(getCustomBarcodes())).toEqual(['222']);

    expect(restoreBackupSideData({} as any)).toBe(true);
    expect(Object.keys(getCustomBarcodes())).toEqual(['222']);
  });
});
