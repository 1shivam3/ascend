/**
 * UX-1 (Batch 10): Android hardware back closes the topmost modal.
 * Exercised through useModalA11y with mocked React (same pattern as
 * tests/modal-a11y.test.ts): every modal registers on the shared
 * stack, closeTopmostModal() closes only the topmost, and a
 * closeOnBack:false forced-choice dialog lets back fall through.
 */
import { describe, it, expect, vi } from 'vitest';

const mockState = vi.hoisted(() => ({ effects: [] as Array<() => unknown> }));
vi.mock('react', () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useEffect: (fn: () => unknown) => {
    mockState.effects.push(fn);
  },
}));

import {
  useModalA11y,
  closeTopmostModal,
  openModalCount,
} from '../src/lib/use-modal-a11y';

describe('UX-1: closeTopmostModal', () => {
  it('closes only the topmost modal; opt-out modal traps nothing', () => {
    const closed: string[] = [];
    const container = {
      querySelectorAll: () => [],
      querySelector: () => null,
      contains: () => false,
      focus: () => {},
      setAttribute: () => {},
      removeAttribute: () => {},
    };
    vi.stubGlobal('document', {
      activeElement: null,
      body: {},
      addEventListener: () => {},
      removeEventListener: () => {},
      contains: () => true,
    });
    try {
      mockState.effects = [];
      useModalA11y({ current: container } as never, true, () => closed.push('parent'));
      const parentCleanup = mockState.effects[1]() as () => void;

      mockState.effects = [];
      useModalA11y({ current: container } as never, true, () => closed.push('child'));
      const childCleanup = mockState.effects[1]() as () => void;

      expect(openModalCount()).toBe(2);
      expect(closeTopmostModal()).toBe(true);
      expect(closed).toEqual(['child']);
      childCleanup();

      expect(closeTopmostModal()).toBe(true);
      expect(closed).toEqual(['child', 'parent']);
      parentCleanup();
      expect(closeTopmostModal()).toBe(false);

      mockState.effects = [];
      useModalA11y({ current: container } as never, true, () => closed.push('forced'), {
        closeOnBack: false,
      });
      const forcedCleanup = mockState.effects[1]() as () => void;
      expect(closeTopmostModal()).toBe(false);
      expect(closed).toEqual(['child', 'parent']);
      forcedCleanup();
      expect(openModalCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
