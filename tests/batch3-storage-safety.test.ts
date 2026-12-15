import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  useStore,
  mainStoreStorage,
  flushMainStorePersist,
  PERSIST_VERSION,
  getLastImportSkippedCount,
} from '@/lib/store';
import {
  sanitizeStateSlices,
  isValidPersistEnvelope,
  quarantineCorruptBlob,
} from '@/lib/persist-sanitize';
import {
  importFullBackupJSON,
  getLastImportError,
  getLastBackupSkippedCount,
  CURRENT_PERSIST_VERSION,
} from '@/lib/storage';
import { assertPullSucceeded, classifySyncError } from '@/lib/supabase/sync';
import { useCoachChatStore, COACH_CHAT_STORAGE_KEY } from '@/lib/coach-chat-store';

// Batch 3 storage/data-loss blockers:
// FUNC-2 pull errors, FUNC-3 corrupt blob, FUNC-7 wrong-shape
// rehydrate, FUNC-12 clearAllData resurrection, FUNC-27 import
// crash-loop, FUNC-39 coach-chat shapes, FUNC-40 import version.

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
  keys() {
    return Array.from(this.store.keys());
  }
}

const mockStorage = new MockStorage();

beforeEach(() => {
  vi.clearAllMocks();
  mockStorage.clear();
  mockStorage.failSets = false;
  Object.defineProperty(global, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
  useStore.getState().clearAllData({ convergeOnly: true });
  mockStorage.clear();
});

describe('FUNC-3 corrupt ascend_store blob is quarantined, boot proceeds', () => {
  it('unparseable JSON: getItem returns null and the raw blob is preserved verbatim', () => {
    const corrupt = '{"state":{"workouts":[{"id":"w1"';
    mockStorage.setItem('ascend_store', corrupt);
    expect(mainStoreStorage.getItem('ascend_store')).toBeNull();
    const quarantineKeys = mockStorage.keys().filter((k) => k.startsWith('ascend_store_corrupt_'));
    expect(quarantineKeys).toHaveLength(1);
    expect(mockStorage.getItem(quarantineKeys[0])).toBe(corrupt);
  });

  it('valid JSON that is not a persist envelope is also quarantined', () => {
    mockStorage.setItem('ascend_store', JSON.stringify({ workouts: [] }));
    expect(mainStoreStorage.getItem('ascend_store')).toBeNull();
    expect(mockStorage.keys().some((k) => k.startsWith('ascend_store_corrupt_'))).toBe(true);
  });

  it('a sound envelope passes through untouched', () => {
    const blob = JSON.stringify({ state: { workouts: [] }, version: 4 });
    mockStorage.setItem('ascend_store', blob);
    expect(mainStoreStorage.getItem('ascend_store')).toBe(blob);
    expect(mockStorage.keys().some((k) => k.includes('_corrupt_'))).toBe(false);
  });

  it('rehydrate over a corrupt blob resolves hydrated on defaults (recovery can run)', async () => {
    useStore.setState({ _hasHydrated: false });
    mockStorage.setItem('ascend_store', 'not json at all {{{');
    await useStore.persist.rehydrate();
    expect(useStore.getState()._hasHydrated).toBe(true);
    expect(useStore.getState().workouts).toEqual([]);
    // The corrupt original survives under its quarantine key even
    // though rehydration wrote a fresh defaults blob.
    const q = mockStorage.keys().find((k) => k.startsWith('ascend_store_corrupt_'));
    expect(q).toBeTruthy();
    expect(mockStorage.getItem(q!)).toBe('not json at all {{{');
  });

  it('quarantine under quota drops older quarantines and keeps the newest', () => {
    mockStorage.setItem('ascend_store_corrupt_1', 'old');
    // First setItem throws (quota), retry after dropping stale succeeds.
    let calls = 0;
    const realSet = mockStorage.setItem.bind(mockStorage);
    mockStorage.setItem = (k: string, v: string) => {
      calls += 1;
      if (calls === 1) throw new Error('quota');
      realSet(k, v);
    };
    const key = quarantineCorruptBlob('ascend_store', 'new-corrupt');
    mockStorage.setItem = realSet;
    expect(key).toBeTruthy();
    expect(mockStorage.getItem(key!)).toBe('new-corrupt');
    expect(mockStorage.getItem('ascend_store_corrupt_1')).toBeNull();
  });

  it('isValidPersistEnvelope accepts only {state: object} envelopes', () => {
    expect(isValidPersistEnvelope('{"state":{},"version":4}')).toBe(true);
    expect(isValidPersistEnvelope('{"state":null}')).toBe(false);
    expect(isValidPersistEnvelope('[]')).toBe(false);
    expect(isValidPersistEnvelope('"x"')).toBe(false);
    expect(isValidPersistEnvelope('{')).toBe(false);
  });
});

describe('FUNC-7 wrong-shape persisted state cannot crash boot', () => {
  it('sanitize coerces corrupt slices, keeps sound data by reference', () => {
    const goodWorkout = { id: 'w1', date: '2026-01-01', exercises: [{ name: 'Squat', sets: [{ weight: 100, reps: 5 }] }] };
    const { state, report } = sanitizeStateSlices({
      workouts: [goodWorkout, 'junk', null],
      meals: [{ id: 'm1', date: '2026-01-01', name: 'Lunch', foods: 'x' }],
      prs: {},
      plannedWorkouts: [{ id: 'p1', exercises: {} }],
      activeWorkoutDraft: { exercises: {} },
      profile: { id: 123 },
      macroGoals: { calories: NaN, proteinG: 100 },
      waterLogs: { '2026-01-01': 500, '2026-01-02': 'lots' },
      deletedWorkoutIds: ['a', 42, 'b'],
      weeklySchedule: 'nope',
      xp: 'lots',
      userMode: 'pro',
    });
    expect(state.workouts).toEqual([goodWorkout]);
    expect((state.workouts as unknown[])[0]).toBe(goodWorkout);
    expect(state.meals).toEqual([{ id: 'm1', date: '2026-01-01', name: 'Lunch', foods: [] }]);
    expect(state.prs).toEqual([]);
    expect(state.plannedWorkouts).toEqual([{ id: 'p1', exercises: [] }]);
    expect(state.activeWorkoutDraft).toBeNull();
    expect(state.profile).toBeNull();
    expect(state.macroGoals).toBeNull();
    expect(state.waterLogs).toEqual({ '2026-01-01': 500 });
    expect(state.deletedWorkoutIds).toEqual(['a', 'b']);
    expect('weeklySchedule' in state).toBe(false);
    expect('xp' in state).toBe(false);
    expect('userMode' in state).toBe(false);
    expect(report.dropped.workouts).toBe(2);
    expect(report.repaired.meals).toBe(1);
  });

  it('partial payloads stay partial (absent slices untouched)', () => {
    const { state } = sanitizeStateSlices({ meals: [] });
    expect(Object.keys(state)).toEqual(['meals']);
  });

  it('rehydrate over wrong-shape blob: hydrated, corrupt slices defaulted, good data kept', async () => {
    const blob = {
      state: {
        workouts: {},
        meals: [{ id: 'm1', date: '2026-01-01', name: 'Lunch', foods: 'x' }],
        activeWorkoutDraft: { exercises: {} },
        profile: { id: 42, name: 'Broken' },
        dailyCheckins: [],
      },
      version: 4,
    };
    useStore.setState({ _hasHydrated: false });
    mockStorage.setItem('ascend_store', JSON.stringify(blob));
    await useStore.persist.rehydrate();
    const s = useStore.getState();
    expect(s._hasHydrated).toBe(true);
    expect(s.workouts).toEqual([]);
    expect(s.meals).toHaveLength(1);
    expect(s.meals[0].foods).toEqual([]);
    expect(s.activeWorkoutDraft).toBeNull();
    expect(s.profile).toBeNull();
    expect(s.dailyCheckins).toEqual({});
  });

  it('pre-v4 legacy blob still loads with user data intact', async () => {
    const legacy = {
      state: {
        profile: { id: 'user_1', name: 'Legacy', bodyweightKg: 80 },
        workouts: [{ id: 'w1', date: '2025-06-01', exercises: [{ name: 'Bench', sets: [{ weight: 60, reps: 8, completed: true }] }] }],
        meals: [{ id: 'm1', date: '2025-06-01', name: 'Dinner', foods: [{ name: 'Dal' }] }],
        healthSummary: { stepsToday: 5000 },
      },
      version: 0,
    };
    mockStorage.setItem('ascend_store', JSON.stringify(legacy));
    await useStore.persist.rehydrate();
    const s = useStore.getState();
    expect(s._hasHydrated).toBe(true);
    expect(s.profile?.name).toBe('Legacy');
    expect(s.workouts).toHaveLength(1);
    expect(s.meals).toHaveLength(1);
    expect(s.meals[0].foods).toHaveLength(1);
  });
});

describe('FUNC-12 clearAllData leaves nothing to resurrect', () => {
  it('draft/schedule/goals/check-ins/gym logs/userMode reset in memory AND in the persisted blob', () => {
    useStore.setState({
      activeWorkoutDraft: { id: 'd1', exercises: [{ name: 'Squat', sets: [] }] } as any,
      weeklySchedule: { monday: { kind: 'workout', customTitle: 'Legs' } } as any,
      goals: ['lose_fat'] as any,
      dailyCheckins: { '2026-01-01': { mood: 3 } } as any,
      gymLogs: { '2026-01-01': { visited: true } } as any,
      userPortionPreferences: { roti: 40 },
      customExerciseMuscles: { 'my lift': 'Chest' } as any,
      userMode: 'advanced',
    });
    useStore.getState().clearAllData({ convergeOnly: true });
    const s = useStore.getState();
    expect(s.activeWorkoutDraft).toBeNull();
    expect(s.weeklySchedule.monday.kind).toBe('rest');
    expect(s.goals).toEqual([]);
    expect(s.dailyCheckins).toEqual({});
    expect(s.gymLogs).toEqual({});
    expect(s.userPortionPreferences).toEqual({});
    expect(s.customExerciseMuscles).toEqual({});
    expect(s.userMode).toBe('beginner');
    // The persist write triggered by the reset must carry the fresh
    // slate — this blob is what used to resurrect the old user.
    // PERF-3: writes are debounced; flush is the synchronous
    // boundary the blob assertion reads after.
    flushMainStorePersist();
    const blob = JSON.parse(mockStorage.getItem('ascend_store')!);
    expect(blob.state.activeWorkoutDraft).toBeNull();
    expect(blob.state.weeklySchedule.monday.kind).toBe('rest');
    expect(blob.state.goals).toEqual([]);
    expect(blob.state.dailyCheckins).toEqual({});
    expect(blob.state.gymLogs).toEqual({});
    expect(blob.state.userMode).toBe('beginner');
  });
});

describe('FUNC-27 backup import rejects/repairs corrupt rows, reports skips', () => {
  it('importAllData: corrupt meal row repaired, junk rows dropped, count reported', () => {
    const ok = useStore.getState().importAllData({
      version: '2.0.0',
      meals: [
        { id: 'm1', date: '2026-01-01', name: 'Lunch', foods: 'x' },
        'junk-row',
        { id: 'm2', date: '2026-01-02', name: 'Dinner', foods: [{ name: 'Dal' }, 42] },
      ],
      workouts: {},
      macroGoals: { calories: 'lots', proteinG: 100 },
      favoriteFoods: 'nope',
      waterLogs: { '2026-01-01': 'lots' },
    });
    expect(ok).toBe(true);
    const s = useStore.getState();
    expect(s.meals).toHaveLength(2);
    expect(s.meals[0].foods).toEqual([]);
    expect(s.meals[1].foods).toHaveLength(1);
    expect(s.workouts).toEqual([]);
    expect(s.macroGoals).toBeNull();
    expect(s.waterLogs).toEqual({});
    expect(getLastImportSkippedCount()).toBeGreaterThan(0);
  });

  it('importAllData: future-major backup version is rejected, state untouched', () => {
    useStore.setState({ meals: [{ id: 'keep', date: '2026-01-01', name: 'Keep', foods: [] } as any] });
    const ok = useStore.getState().importAllData({
      version: '3.0.0',
      meals: [{ id: 'm9', date: '2026-01-01', name: 'Future', foods: [] }],
    });
    expect(ok).toBe(false);
    expect(useStore.getState().meals).toHaveLength(1);
    expect(useStore.getState().meals[0].id).toBe('keep');
  });

  it('importFullBackupJSON: corrupt rows sanitized before the blob write; version is current (FUNC-40)', () => {
    // Direct-blob path is window-gated; stub a minimal window.
    Object.defineProperty(global, 'window', {
      value: { localStorage: mockStorage },
      writable: true,
      configurable: true,
    });
    try {
      const ok = importFullBackupJSON(
        JSON.stringify({
          version: '2.0.0',
          meals: [{ id: 'm1', date: '2026-01-01', name: 'Lunch', foods: 'x' }, null],
          workouts: 'corrupt',
        }),
      );
      expect(ok).toBe(true);
      const blob = JSON.parse(mockStorage.getItem('ascend_store')!);
      expect(blob.version).toBe(CURRENT_PERSIST_VERSION);
      expect(blob.state.meals).toHaveLength(1);
      expect(blob.state.meals[0].foods).toEqual([]);
      expect(blob.state.workouts).toEqual([]);
      expect(getLastBackupSkippedCount()).toBeGreaterThan(0);
    } finally {
      // @ts-expect-error test cleanup
      delete global.window;
    }
  });

  it('importFullBackupJSON: future-major version rejected with a recorded reason', () => {
    Object.defineProperty(global, 'window', {
      value: { localStorage: mockStorage },
      writable: true,
      configurable: true,
    });
    try {
      const ok = importFullBackupJSON(
        JSON.stringify({ version: '9.0.0', meals: [] }),
      );
      expect(ok).toBe(false);
      expect(getLastImportError()).toMatch(/newer version/);
    } finally {
      // @ts-expect-error test cleanup
      delete global.window;
    }
  });

  it('storage persist-version mirror matches the store (FUNC-40 pin)', () => {
    expect(CURRENT_PERSIST_VERSION).toBe(PERSIST_VERSION);
  });
});

describe('FUNC-2 pull errors throw before merge/push/wipe', () => {
  it('all-clean pull passes', () => {
    expect(() =>
      assertPullSucceeded([
        ['profiles', { error: null }],
        ['workouts', { error: null }],
      ]),
    ).not.toThrow();
  });

  it('first failed read throws, naming the table, cause preserved for classification', () => {
    const pgError = { message: 'JWT expired', code: 'PGRST301', status: 401 };
    let thrown: any = null;
    try {
      assertPullSucceeded([
        ['profiles', { error: null }],
        ['workouts', { error: pgError }],
        ['meals', { error: { message: 'later' } }],
      ]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.message).toContain('workouts');
    expect(thrown.cause).toBe(pgError);
    // Honest status: auth failures classify as auth (no auto-retry
    // loop, banner asks for sign-in), not a generic success.
    expect(classifySyncError(thrown)).toBe('auth');
  });

  it('network-shaped pull error classifies offline (backoff retry, not wipe)', () => {
    let thrown: any = null;
    try {
      assertPullSucceeded([['meals', { error: { message: 'Failed to fetch' } }]]);
    } catch (e) {
      thrown = e;
    }
    expect(classifySyncError(thrown)).toBe('offline');
  });
});

describe('FUNC-39 coach-chat store shapes', () => {
  it('wrong-shape blob rehydrates to a sound empty thread', async () => {
    mockStorage.setItem(
      COACH_CHAT_STORAGE_KEY,
      JSON.stringify({
        state: {
          messages: [{ role: 'user', content: 'hi' }, { role: 'hacker', content: 42 }, 'junk'],
          dailyLeft: '3',
          dailyLeftDate: 20260101,
        },
        version: 1,
      }),
    );
    await useCoachChatStore.persist.rehydrate();
    const s = useCoachChatStore.getState();
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0].content).toBe('hi');
    expect(s.dailyLeft).toBeNull();
    expect(s.dailyLeftDate).toBeNull();
  });

  it('corrupt coach-chat blob is quarantined, thread boots empty', async () => {
    useCoachChatStore.getState().clearCoachChat();
    mockStorage.setItem(COACH_CHAT_STORAGE_KEY, '{{{');
    await useCoachChatStore.persist.rehydrate();
    expect(useCoachChatStore.getState().messages).toEqual([]);
    expect(
      mockStorage.keys().some((k) => k.startsWith(`${COACH_CHAT_STORAGE_KEY}_corrupt_`)),
    ).toBe(true);
  });
});
