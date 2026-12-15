/**
 * Batch 16b — Phase-3 persona LOWs:
 *  P3-M3 wipe copy states exact scope (preserved theme/config/latch…)
 *  P3-I3 modal background inert for TalkBack/WebView
 *  P3-C5 back-storm double-close + WorkoutDetailsView registration
 *  P3-C6 frequent-meal one-tap double-log guard
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const mockState = vi.hoisted(() => ({ effects: [] as Array<() => unknown> }));
vi.mock('react', () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (fn: () => unknown) => {
    mockState.effects.push(fn);
  },
}));

import {
  useModalA11y,
  applyModalBackgroundInert,
  closeTopmostModal,
  openModalCount,
  isWithinStormWindow,
  BACK_PRESS_STORM_MS,
  type InertibleElement,
} from '../src/lib/use-modal-a11y';
import { OneTapGuard, ONE_TAP_GUARD_WINDOW_MS } from '../src/lib/one-tap-guard';
import { PRESERVED_LOCAL_KEYS } from '../src/lib/storage';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');

// ─── P3-M3 ────────────────────────────────────────────────────────────

describe('P3-M3 wipe copy states exact scope', () => {
  const privacy = read('src/app/privacy/page.tsx');
  const readme = read('README.md');
  const compliance = read('PLAY_STORE_COMPLIANCE.md');

  it('no surface claims to wipe ALL device storage', () => {
    for (const doc of [privacy, readme, compliance]) {
      expect(doc).not.toMatch(/wipes all device storage/i);
      expect(doc).not.toMatch(/wipe all local device storage/i);
      expect(doc).not.toMatch(/wipes all local `ascend_\*`\/`sb-\*` storage/i);
    }
  });

  it('privacy/compliance/README name the preserved settings', () => {
    for (const doc of [privacy, readme, compliance]) {
      expect(doc).toMatch(/theme/i);
      expect(doc).toMatch(/backend connection config/i);
      expect(doc).toMatch(/logged-out (flag|latch)/i);
      expect(doc).toMatch(/purge (timestamp|marker)/i);
      expect(doc).toMatch(/tab-leader/i);
    }
    // The exact preserved key set the code keeps (storage.ts) is
    // named in the compliance doc, so copy and code cannot drift
    // silently: every preserved key appears there.
    for (const key of PRESERVED_LOCAL_KEYS) {
      expect(compliance).toContain(key);
    }
    expect(compliance).toContain('ascend_purge_at');
    expect(compliance).toContain('ascend_tab_leader');
  });
});

// ─── P3-I3 ────────────────────────────────────────────────────────────

type FakeEl = InertibleElement & {
  name: string;
  attrs: Map<string, string>;
  children: FakeEl[];
  parentElement: FakeEl | null;
};

function fakeEl(name: string, tagName = 'DIV'): FakeEl {
  const el: FakeEl = {
    name,
    tagName,
    attrs: new Map(),
    children: [],
    parentElement: null,
    inert: false,
    getAttribute: (n) => (el.attrs.has(n) ? (el.attrs.get(n) as string) : null),
    setAttribute: (n, v) => void el.attrs.set(n, v),
    removeAttribute: (n) => void el.attrs.delete(n),
    hasAttribute: (n) => el.attrs.has(n),
  };
  return el;
}

function append(parent: FakeEl, ...kids: FakeEl[]): FakeEl {
  for (const kid of kids) {
    kid.parentElement = parent;
    parent.children.push(kid);
  }
  return parent;
}

describe('P3-I3 modal background inert', () => {
  it('inerts sibling subtrees up to body, spares exempt + non-visual, restores exactly', () => {
    const body = fakeEl('body', 'BODY');
    const main = fakeEl('main');
    const toast = fakeEl('toast');
    toast.attrs.set('data-inert-exempt', 'true');
    const script = fakeEl('script', 'SCRIPT');
    const wrapper = fakeEl('wrapper');
    const bgSibling = fakeEl('bgSibling');
    const modal = fakeEl('modal');
    const preHidden = fakeEl('preHidden');
    preHidden.attrs.set('aria-hidden', 'true');
    const preFalse = fakeEl('preFalse');
    preFalse.attrs.set('aria-hidden', 'false');
    append(wrapper, bgSibling, modal);
    append(body, main, toast, script, preHidden, preFalse, wrapper);
    modal.ownerDocument = { body };

    const release = applyModalBackgroundInert(modal);
    for (const el of [main, bgSibling, preHidden, preFalse]) {
      expect(el.inert, el.name).toBe(true);
      expect(el.attrs.get('aria-hidden'), el.name).toBe('true');
    }
    // Ancestors, the modal itself, exempt toast, script: untouched.
    for (const el of [body, wrapper, modal, toast, script]) {
      expect(el.inert, el.name).toBe(false);
      expect(el.attrs.has('aria-hidden'), el.name).toBe(false);
    }

    release();
    release(); // idempotent
    for (const el of [main, bgSibling]) {
      expect(el.inert, el.name).toBe(false);
      expect(el.attrs.has('inert'), el.name).toBe(false);
      expect(el.attrs.has('aria-hidden'), el.name).toBe(false);
    }
    // Pre-existing values preserved exactly.
    expect(preHidden.attrs.get('aria-hidden')).toBe('true');
    expect(preFalse.attrs.get('aria-hidden')).toBe('false');
  });

  it('nested modals refcount: background stays inert until the last closes', () => {
    const body = fakeEl('body', 'BODY');
    const main = fakeEl('main');
    const outer = fakeEl('outer');
    const outerBg = fakeEl('outerBg');
    const inner = fakeEl('inner');
    append(outer, outerBg, inner);
    append(body, main, outer);
    outer.ownerDocument = { body };
    inner.ownerDocument = { body };

    const releaseOuter = applyModalBackgroundInert(outer);
    const releaseInner = applyModalBackgroundInert(inner);
    expect(main.inert).toBe(true);
    expect(outerBg.inert).toBe(true);
    expect(outer.inert).toBe(false);

    releaseInner();
    expect(outerBg.inert).toBe(false);
    expect(main.inert).toBe(true); // outer still open

    releaseOuter();
    expect(main.inert).toBe(false);
  });

  it('detached container is a safe no-op', () => {
    const lone = fakeEl('lone');
    expect(() => applyModalBackgroundInert(lone)()).not.toThrow();
    expect(() => applyModalBackgroundInert(null)()).not.toThrow();
  });

  it('toast live region is marked inert-exempt in source', () => {
    expect(read('src/components/ui/Toast.tsx')).toContain('data-inert-exempt="true"');
  });
});

// ─── P3-C5 ────────────────────────────────────────────────────────────

describe('P3-C5 back-storm double-close', () => {
  function openModal(onClose: () => void) {
    const container = {
      querySelectorAll: () => [],
      querySelector: () => null,
      contains: () => false,
      focus: () => {},
      setAttribute: () => {},
      removeAttribute: () => {},
    };
    mockState.effects = [];
    useModalA11y({ current: container } as never, true, onClose);
    return mockState.effects[1]() as () => void;
  }

  it('storm presses consume without re-invoking the same close; retry after window works', () => {
    const listeners: Record<string, (e: any) => void> = {};
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      addEventListener: (type: string, fn: (e: any) => void) => {
        listeners[type] = fn;
      },
      removeEventListener: () => {},
      contains: () => true,
    });
    try {
      let closes = 0;
      const cleanup = openModal(() => {
        closes += 1;
      });
      const t0 = 1_000_000;
      expect(closeTopmostModal(t0)).toBe(true);
      expect(closeTopmostModal(t0 + 50)).toBe(true); // storm: consumed
      expect(closeTopmostModal(t0 + BACK_PRESS_STORM_MS - 1)).toBe(true);
      expect(closes).toBe(1);
      // Vetoed close (modal stayed open): retry after the window.
      expect(closeTopmostModal(t0 + BACK_PRESS_STORM_MS + 1)).toBe(true);
      expect(closes).toBe(2);

      // Escape auto-repeat / storm likewise invokes once.
      const esc = (repeat = false) => {
        let prevented = false;
        listeners.keydown({
          key: 'Escape',
          repeat,
          preventDefault: () => {
            prevented = true;
          },
          stopPropagation: () => {},
        });
        return prevented;
      };
      // Wait out the back-storm stamp via a fresh modal instead:
      cleanup();
      const cleanup2 = openModal(() => {
        closes += 1;
      });
      esc();
      esc(true); // held-key repeat
      esc(); // storm press inside window
      expect(closes).toBe(3);
      cleanup2();
      expect(openModalCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('storm window predicate boundaries', () => {
    expect(isWithinStormWindow(null, 100)).toBe(false);
    expect(isWithinStormWindow(100, 100)).toBe(true);
    expect(isWithinStormWindow(100, 100 + BACK_PRESS_STORM_MS - 1)).toBe(true);
    expect(isWithinStormWindow(100, 100 + BACK_PRESS_STORM_MS)).toBe(false);
    expect(isWithinStormWindow(200, 100)).toBe(false); // clock skew: not storm
  });

  it('registered back handlers get the same storm guard; WorkoutDetailsView registers as modal', () => {
    const nav = read('src/lib/navigation.tsx');
    expect(nav).toContain('isWithinStormWindow(handlerHandledAtRef.current.get(id)');
    expect(nav).toContain('handlerHandledAtRef.current.set(id, Date.now())');

    const details = read('src/components/WorkoutDetailsView.tsx');
    expect(details).toContain('useModalA11y(overlayRef, true, onBack)');
    expect(details).toContain('ref={overlayRef} {...dialogProps}');
  });
});

// ─── P3-C6 ────────────────────────────────────────────────────────────

describe('P3-C6 one-tap double-log guard', () => {
  it('rejects same-key repeats inside the window, allows after, never blocks other keys', () => {
    const guard = new OneTapGuard();
    const t0 = 5_000_000;
    expect(guard.tryAccept('frequent:m1:1:2026-12-15', t0)).toBe(true);
    expect(guard.tryAccept('frequent:m1:1:2026-12-15', t0 + 120)).toBe(false);
    // Different multiplier / meal / action: never blocked.
    expect(guard.tryAccept('frequent:m1:2:2026-12-15', t0 + 120)).toBe(true);
    expect(guard.tryAccept('frequent:m2:1:2026-12-15', t0 + 120)).toBe(true);
    // Rejected taps do not extend the window.
    expect(guard.tryAccept('frequent:m1:1:2026-12-15', t0 + 600)).toBe(false);
    expect(
      guard.tryAccept('frequent:m1:1:2026-12-15', t0 + ONE_TAP_GUARD_WINDOW_MS),
    ).toBe(true);
  });

  it('MealsPage wires the guard into frequent-meal and copy-day handlers', () => {
    const meals = read('src/components/MealsPage.tsx');
    expect(meals).toContain('oneTapGuardRef.current.tryAccept(`frequent:${meal.id}:${multiplier}:${today}`)');
    expect(meals).toContain('oneTapGuardRef.current.tryAccept(`copy:${yesterdayDate}:${todayDate}`)');
    expect(meals).toContain('oneTapGuardRef.current.tryAccept(`copy:${sourceDate}:${todayDate}`)');
  });
});
