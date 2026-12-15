/**
 * P3-C6: double-log guard for one-tap meal actions.
 *
 * Frequent-meal one-tap (and copy-yesterday / copy-day) mint a fresh
 * meal id per tap, so an accidental double-tap logged the same meal
 * twice with two success toasts — the store's same-id dedupe cannot
 * help because the ids differ. This guard accepts the first tap for
 * a key and rejects repeats of the SAME key inside a short window.
 *
 * The window is deliberately short and keyed (meal + multiplier +
 * target date): logging the same meal again on purpose (second
 * serving) works after the window, and a different meal or
 * multiplier is never blocked. Rejected taps are silent — the first
 * tap's success toast is already on screen explaining what happened.
 */
export const ONE_TAP_GUARD_WINDOW_MS = 700;

export class OneTapGuard {
  private lastAcceptedAt = new Map<string, number>();

  /**
   * Returns true (and records the tap) when this key may proceed;
   * false when it is a repeat inside the guard window. A rejected
   * tap does NOT extend the window — the window runs from the
   * accepted tap, so a deliberate re-tap right after it expires is
   * never pushed further out by storm taps in between.
   */
  tryAccept(key: string, now: number = Date.now()): boolean {
    const last = this.lastAcceptedAt.get(key);
    if (last !== undefined && now >= last && now - last < ONE_TAP_GUARD_WINDOW_MS) {
      return false;
    }
    this.lastAcceptedAt.set(key, now);
    // Bound growth: keys are per meal/day; prune anything expired.
    if (this.lastAcceptedAt.size > 64) {
      for (const [k, at] of this.lastAcceptedAt) {
        if (now - at >= ONE_TAP_GUARD_WINDOW_MS) this.lastAcceptedAt.delete(k);
      }
    }
    return true;
  }
}
