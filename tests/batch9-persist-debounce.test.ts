/**
 * PERF-3: debounced persist storage semantics.
 *
 * The main store blob must not be stringified + written on every
 * set(); writes coalesce on a trailing timer with a max-wait cap,
 * flush synchronously on demand (pagehide / critical actions), and
 * cancel cleanly so purge/import can never be undone by a timer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createDebouncedPersistStorage,
  PERSIST_DEBOUNCE_MS,
  PERSIST_MAX_WAIT_MS,
} from '@/lib/debounced-persist';

function fakeUnderlying() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (name: string) => map.get(name) ?? null,
    setItem: vi.fn((name: string, value: string) => {
      map.set(name, value);
    }),
    removeItem: vi.fn((name: string) => {
      map.delete(name);
    }),
  };
}

describe('PERF-3 debounced persist storage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('coalesces rapid writes into one trailing write of the newest value', () => {
    const under = fakeUnderlying();
    const storage = createDebouncedPersistStorage<{ state: { n: number }; version: number }>(under);
    for (let n = 1; n <= 20; n++) storage.setItem('ascend_store', { state: { n }, version: 4 });
    expect(under.setItem).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PERSIST_DEBOUNCE_MS);
    expect(under.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(under.map.get('ascend_store')!)).toEqual({ state: { n: 20 }, version: 4 });
  });

  it('max-wait caps starvation under continuous writes', () => {
    const under = fakeUnderlying();
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under);
    // Write every 300 ms — faster than the 400 ms trailing debounce,
    // so without a max-wait the write would never land.
    for (let n = 1; n <= 10; n++) {
      storage.setItem('ascend_store', { state: { n } });
      vi.advanceTimersByTime(300);
      if (under.setItem.mock.calls.length > 0) break;
    }
    expect(under.setItem.mock.calls.length).toBeGreaterThan(0);
    expect(PERSIST_MAX_WAIT_MS).toBeLessThanOrEqual(2000);
  });

  it('flush writes synchronously and is a no-op when nothing is pending', () => {
    const under = fakeUnderlying();
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under);
    storage.flush();
    expect(under.setItem).not.toHaveBeenCalled();
    storage.setItem('ascend_store', { state: { n: 7 } });
    storage.flush();
    expect(JSON.parse(under.map.get('ascend_store')!)).toEqual({ state: { n: 7 } });
    vi.advanceTimersByTime(5000);
    expect(under.setItem).toHaveBeenCalledTimes(1);
  });

  it('cancel drops the pending write (purge/import resurrection guard)', () => {
    const under = fakeUnderlying();
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under);
    storage.setItem('ascend_store', { state: { n: 1 } });
    storage.cancel();
    vi.advanceTimersByTime(5000);
    expect(under.setItem).not.toHaveBeenCalled();
    expect(storage.hasPending()).toBe(false);
  });

  it('removeItem cancels the pending write for that name before removing', () => {
    const under = fakeUnderlying();
    under.map.set('ascend_store', '{"state":{"n":0}}');
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under);
    storage.setItem('ascend_store', { state: { n: 9 } });
    storage.removeItem('ascend_store');
    vi.advanceTimersByTime(5000);
    expect(under.map.has('ascend_store')).toBe(false);
    expect(under.setItem).not.toHaveBeenCalled();
  });

  it('getItem reads disk and cancels the pending write (rehydrate supersedes)', () => {
    const under = fakeUnderlying();
    under.map.set('ascend_store', JSON.stringify({ state: { n: 1 }, version: 4 }));
    const storage = createDebouncedPersistStorage<{ state: { n: number }; version: number }>(under);
    expect(storage.getItem('ascend_store')).toEqual({ state: { n: 1 }, version: 4 });
    storage.setItem('ascend_store', { state: { n: 2 }, version: 4 });
    // Follower-takeover rehydrate must see the leader's blob, not
    // this tab's suppressed pending value.
    expect(storage.getItem('ascend_store')).toEqual({ state: { n: 1 }, version: 4 });
    expect(storage.hasPending()).toBe(false);
    expect(storage.getItem('missing')).toBeNull();
  });

  it('shouldAbortWrite drops a write scheduled before a purge marker', () => {
    const under = fakeUnderlying();
    let marker = 0;
    const storage = createDebouncedPersistStorage<{ state: { n: number } }>(under, {
      shouldAbortWrite: (scheduledAt) => marker >= scheduledAt && marker > 0,
    });
    storage.setItem('ascend_store', { state: { n: 1 } });
    marker = Date.now() + 1000; // purge lands after scheduling
    vi.advanceTimersByTime(5000);
    expect(under.setItem).not.toHaveBeenCalled();
  });

  it('getItem treats unparseable stored text as nothing stored', () => {
    const under = fakeUnderlying();
    under.map.set('ascend_store', '{corrupt');
    const storage = createDebouncedPersistStorage(under);
    expect(storage.getItem('ascend_store')).toBeNull();
  });
});
