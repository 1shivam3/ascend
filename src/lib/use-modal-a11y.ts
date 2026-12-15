'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { useKeyboardScrollIntoView } from './keyboard-scroll';

/**
 * Shared modal accessibility system (QA4-003).
 *
 * Attach in every modal/sheet: given a container ref, an open flag and a
 * close handler it
 *  - remembers the element focused before the modal opened,
 *  - moves focus into the dialog on open (first focusable, else container),
 *  - traps Tab / Shift+Tab cycling inside the container,
 *  - inerts the background (P3-I3, for TalkBack/WebView),
 *  - closes on Escape (unless `closeOnEscape: false`),
 *  - restores focus to the remembered element on close / unmount.
 *
 * Spread the returned `dialogProps` onto the container element:
 *   const ref = useRef<HTMLDivElement>(null);
 *   const { dialogProps } = useModalA11y(ref, isOpen, onClose);
 *   <div ref={ref} {...dialogProps} className="modal-overlay">…
 */

export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabIndex]:not([tabIndex="-1"])';

type FocusableLike = {
  focus: () => void;
  hasAttribute?: (name: string) => boolean;
};

type ContainerLike = {
  querySelectorAll: (selector: string) => ArrayLike<FocusableLike>;
  focus?: () => void;
  contains?: (el: unknown) => boolean;
};

/** Focusable descendants of `container`, in DOM order. Pure / testable. */
export function getFocusableElements(
  container: ContainerLike | null | undefined,
): FocusableLike[] {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const nodes = container.querySelectorAll(FOCUSABLE_SELECTOR);
  const out: FocusableLike[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i] as FocusableLike & { disabled?: boolean };
    if (!el || typeof el.focus !== 'function') continue;
    if ((el as { disabled?: boolean }).disabled) continue;
    out.push(el);
  }
  return out;
}

export type ModalKeyEvent = {
  key: string;
  shiftKey?: boolean;
  preventDefault: () => void;
  stopPropagation?: () => void;
};

/**
 * Handle one keydown for a modal. Returns true when the event was consumed.
 * Pure logic (the hook wires it to the document) so it can be unit-tested
 * without a DOM renderer: pass the current active element explicitly, or
 * let it fall back to `document.activeElement` when available.
 */
export function handleModalKeyDown(
  event: ModalKeyEvent,
  container: ContainerLike | null | undefined,
  onClose: () => void,
  options?: { closeOnEscape?: boolean; activeElement?: unknown },
): boolean {
  if (event.key === 'Escape') {
    if (options?.closeOnEscape === false) return false;
    event.preventDefault();
    event.stopPropagation?.();
    onClose();
    return true;
  }
  if (event.key !== 'Tab' || !container) return false;

  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault();
    container.focus?.();
    return true;
  }

  const active =
    options && 'activeElement' in options
      ? options.activeElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const activeIndex = focusables.indexOf(active as FocusableLike);

  if (event.shiftKey) {
    // Shift+Tab on the first element, on the container itself, or from
    // outside wraps to the last.
    if (active === (container as unknown) && activeIndex === -1) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (active === first || activeIndex === -1) {
      // Only intercept when focus is on the first element, or has escaped
      // the container entirely; otherwise let the browser move normally
      // unless focus is outside — then pulling it back is the trap's job.
      if (active === first || (container.contains && active && !container.contains(active))) {
        event.preventDefault();
        last.focus();
        return true;
      }
      if (activeIndex === -1 && !container.contains) {
        event.preventDefault();
        last.focus();
        return true;
      }
    }
    return false;
  }

  // Tab on the last element (or from outside) wraps to the first.
  if (active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  if (activeIndex === -1) {
    // Focus is outside the dialog (or on the container itself, which is
    // not in the focusable list) — pull the first Tab into the dialog,
    // but only when we know focus is not already on a focusable inside.
    // The container itself has tabIndex=-1, so Tab from it should go to
    // the first focusable naturally; intercepting here is still correct.
    if (container.contains && active && !container.contains(active)) {
      event.preventDefault();
      first.focus();
      return true;
    }
  }
  return false;
}

export interface UseModalA11yOptions {
  closeOnEscape?: boolean;
  /**
   * UX-1: Android hardware back closes the topmost modal via
   * closeTopmostModal(). Set false for dialogs that must not be
   * dismissed by back (e.g. a forced choice with a no-op onClose) —
   * back then falls through to navigation instead of being trapped.
   */
  closeOnBack?: boolean;
  /** Explicit accessible name; wins over any derived heading id. */
  label?: string;
  /** Explicit aria-labelledby id; wins over any derived heading id. */
  labelledBy?: string;
}

type HeadingLike = {
  id?: string;
  textContent?: string | null;
};

type HeadingContainerLike = {
  querySelector?: (selector: string) => HeadingLike | null;
};

let dialogTitleIdCounter = 0;

/**
 * Gauntlet A11Y-02: derive a dialog's accessible name from its first
 * heading. Most dialogs in this codebase render an h2 (some an h3)
 * title but never wired aria-labelledby, so ~30 dialogs were unnamed
 * for assistive tech. Pure / testable: given a container, return the
 * id to use for aria-labelledby — the heading's existing id, or a
 * generated `modal-title-N` id assigned to it (idempotent on repeat
 * calls). Returns null when there is no non-empty heading: such
 * dialogs stay unnamed and need an explicit `label`/`labelledBy`
 * option instead. The heuristic assumes the first heading is the
 * dialog title, which holds wherever titles precede section content.
 */
export function resolveDialogLabelledBy(
  container: HeadingContainerLike | null | undefined,
): string | null {
  if (!container || typeof container.querySelector !== 'function') return null;
  const heading = container.querySelector('h1, h2, h3');
  if (!heading || !heading.textContent?.trim()) return null;
  if (heading.id) return heading.id;
  dialogTitleIdCounter += 1;
  heading.id = `modal-title-${dialogTitleIdCounter}`;
  return heading.id;
}

/**
 * P3-I3: make everything OUTSIDE the modal inert while it is open.
 * `aria-modal="true"` alone does not stop TalkBack swipe navigation
 * in WebViews that ignore it — the background stays reachable. The
 * standard fix walks from the dialog up to <body>, inerting every
 * sibling subtree along the way (the dialog's own ancestors stay
 * live, so nested/sibling child modals keep working: a child modal
 * inerts the parent's other children, and refcounts below keep the
 * shared background inert until the LAST modal closes).
 *
 * `aria-hidden="true"` rides along as the fallback for WebViews
 * without `inert` support (it removes the background from the
 * accessibility tree; inert additionally blocks focus/touch).
 * Pre-existing inert/aria-hidden values are preserved exactly —
 * release restores what was there before the first modal opened.
 *
 * Subtrees marked `data-inert-exempt="true"` are skipped: the toast
 * live region must keep announcing (and its Undo button must stay
 * tappable, z-100 above modals) while a modal is open.
 *
 * P4-I3R/C1R (Batch 17): live-region roots are exempt the same
 * way — aria-live="polite"/"assertive" plus the implicit live
 * roles (alert/status/log). Inerting them silenced the rest-timer
 * "ready" announcement and the offline banner whenever any modal
 * was open, and left the persist-health banner (role="alert",
 * z-119 above modals) painted over the modal with a dead dismiss.
 * The walk DESCENDS toward exempt descendants instead of inerting
 * their ancestors wholesale, so the rest of the background —
 * including siblings of the live region — stays locked.
 */
export type InertibleElement = {
  tagName?: string;
  parentElement?: InertibleElement | null;
  children?: ArrayLike<InertibleElement>;
  ownerDocument?: { body?: InertibleElement | null } | null;
  inert?: boolean;
  getAttribute?: (name: string) => string | null;
  setAttribute?: (name: string, value: string) => void;
  removeAttribute?: (name: string) => void;
  hasAttribute?: (name: string) => boolean;
};

const INERT_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'NOSCRIPT', 'TEMPLATE']);

type InertRecord = {
  count: number;
  hadInert: boolean;
  prevAriaHidden: string | null;
};
const inertRecords = new Map<InertibleElement, InertRecord>();

function inertOne(el: InertibleElement): void {
  const existing = inertRecords.get(el);
  if (existing) {
    existing.count += 1;
    return;
  }
  const record: InertRecord = {
    count: 1,
    hadInert: el.inert === true || el.hasAttribute?.('inert') === true,
    prevAriaHidden: el.getAttribute?.('aria-hidden') ?? null,
  };
  inertRecords.set(el, record);
  try {
    el.inert = true;
  } catch {
    /* property not writable in this WebView — attribute below */
  }
  el.setAttribute?.('inert', '');
  el.setAttribute?.('aria-hidden', 'true');
}

function releaseOne(el: InertibleElement): void {
  const record = inertRecords.get(el);
  if (!record) return;
  record.count -= 1;
  if (record.count > 0) return;
  inertRecords.delete(el);
  if (!record.hadInert) {
    try {
      el.inert = false;
    } catch {
      /* see inertOne */
    }
    el.removeAttribute?.('inert');
  }
  if (record.prevAriaHidden === null) {
    el.removeAttribute?.('aria-hidden');
  } else if (record.prevAriaHidden !== 'true') {
    el.setAttribute?.('aria-hidden', record.prevAriaHidden);
  }
}

/** Live-region root: explicit aria-live or an implicit live role. */
function isLiveRegionRoot(el: InertibleElement): boolean {
  const live = el.getAttribute?.('aria-live');
  if (live === 'polite' || live === 'assertive') return true;
  const role = el.getAttribute?.('role');
  return role === 'alert' || role === 'status' || role === 'log';
}

function isInertExempt(el: InertibleElement): boolean {
  return (
    el.getAttribute?.('data-inert-exempt') === 'true' || isLiveRegionRoot(el)
  );
}

/**
 * Inert the modal's background; returns the release function.
 * No-ops (returns a no-op release) for detached/non-DOM containers,
 * which keeps the hook's fake-DOM tests and SSR safe.
 */
export function applyModalBackgroundInert(
  container: InertibleElement | null | undefined,
): () => void {
  if (!container || !container.parentElement) return () => {};
  const body = container.ownerDocument?.body ?? null;
  const touched: InertibleElement[] = [];

  // P4-I3R: does this subtree contain an exempt (live-region /
  // toast) descendant? Memoized per apply — the walk asks at
  // every level on the path down to each live region.
  const exemptMemo = new Map<InertibleElement, boolean>();
  const containsExempt = (el: InertibleElement): boolean => {
    const cached = exemptMemo.get(el);
    if (cached !== undefined) return cached;
    exemptMemo.set(el, false); // cycle guard for fake DOMs
    let found = false;
    const children = el.children;
    if (children) {
      for (let i = 0; i < children.length && !found; i++) {
        const child = children[i];
        if (!child) continue;
        if (child.tagName && INERT_SKIP_TAGS.has(child.tagName)) continue;
        found = isInertExempt(child) || containsExempt(child);
      }
    }
    exemptMemo.set(el, found);
    return found;
  };

  const inertSubtree = (el: InertibleElement): void => {
    if (el.tagName && INERT_SKIP_TAGS.has(el.tagName)) return;
    if (isInertExempt(el)) return;
    if (el.children && el.children.length > 0 && containsExempt(el)) {
      // Descend: inert everything around the live region(s),
      // never an ancestor of one (aria-hidden there would
      // silence the announcement this exemption exists to keep).
      for (let i = 0; i < el.children.length; i++) {
        const child = el.children[i];
        if (child) inertSubtree(child);
      }
      return;
    }
    inertOne(el);
    touched.push(el);
  };

  let node: InertibleElement = container;
  while (node.parentElement && node !== body) {
    const parent = node.parentElement;
    const siblings = parent.children;
    if (siblings) {
      for (let i = 0; i < siblings.length; i++) {
        const sibling = siblings[i];
        if (!sibling || sibling === node) continue;
        inertSubtree(sibling);
      }
    }
    node = parent;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const el of touched) releaseOne(el);
  };
}

/**
 * P3-C5: back/Escape storm window. A modal's stack entry (and a
 * registered back handler) is removed only in effect cleanup, after
 * React commits the close — a second back press landing before that
 * commit used to invoke the same close again (double-close, plus a
 * compensating history re-push per press in the popstate handler).
 * Presses against the SAME entry/handler inside this window are
 * consumed without re-invoking. The window is deliberately short
 * and per-entry: a close that was vetoed (modal stays open) can be
 * retried after it, and closing a second stacked modal works as
 * soon as the first cleanup lands (normally one frame).
 */
export const BACK_PRESS_STORM_MS = 300;

export function isWithinStormWindow(
  lastAt: number | null | undefined,
  now: number,
): boolean {
  return lastAt != null && now >= lastAt && now - lastAt < BACK_PRESS_STORM_MS;
}

/**
 * Stack of currently-open modals. Only the topmost modal handles
 * Tab/Escape: several modals in this app nest (e.g. the exercise
 * selector opens over the plan/log modals, child modals render as
 * siblings of their parent overlay), and without a stack every open
 * trap would answer the same keydown — Escape would close the whole
 * stack at once and parent traps would pull Tab focus out of a child
 * dialog sitting outside the parent's container element.
 */
type ModalStackEntry = {
  close: () => void;
  closeOnBack: boolean;
  /** P3-C5: last back/Escape close request, for the storm guard. */
  closeRequestedAt: number | null;
};
const modalStack: ModalStackEntry[] = [];

/**
 * UX-1: close the topmost open modal/sheet for the Android hardware
 * back button. Every useModalA11y consumer registers here, so modals
 * without their own registerBackHandler (28 at audit time) are covered
 * centrally. Returns false when no modal is open or the topmost modal
 * opted out via closeOnBack:false, letting navigation handle the press.
 * P3-C5: a repeat press inside the storm window is consumed (true)
 * without re-invoking the same close — see BACK_PRESS_STORM_MS.
 */
export function closeTopmostModal(now: number = Date.now()): boolean {
  const top = modalStack[modalStack.length - 1];
  if (!top || !top.closeOnBack) return false;
  if (isWithinStormWindow(top.closeRequestedAt, now)) return true;
  top.closeRequestedAt = now;
  top.close();
  return true;
}

/** Test/diagnostic helper: number of currently-open modals. */
export function openModalCount(): number {
  return modalStack.length;
}

export function useModalA11y<T extends HTMLElement>(
  containerRef: RefObject<T | null>,
  isOpen: boolean,
  onClose: () => void,
  options?: UseModalA11yOptions,
) {
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const closeOnEscape = options?.closeOnEscape;
  // Gauntlet A11Y-02: heading-derived accessible name, applied
  // imperatively on open (see below). No useState: the hook's tests
  // mock React with useRef/useEffect only, and the name is a DOM
  // attribute, not render output — the effect is the right place.

  useEffect(() => {
    if (!isOpen) return;
    if (typeof document === 'undefined') return;

    previouslyFocusedRef.current =
      (document.activeElement as HTMLElement | null) ?? null;

    // Gauntlet A11Y-02: track the imperatively-set name so cleanup can
    // remove exactly what this open added (never an explicit prop).
    let autoLabelledBy: string | null = null;

    const container = containerRef.current as unknown as
      | (T & ContainerLike)
      | null;
    // P3-I3: background inert, applied AFTER the focus move below —
    // aria-hidden on a subtree containing the still-focused trigger
    // is blocked by Chrome ("descendant retained focus"), which
    // would silently defeat the fallback. Released in cleanup
    // before focus restore, so the restore target is live again.
    let releaseBackgroundInert: () => void = () => {};
    if (container) {
      // Gauntlet A11Y-02: name the dialog from its first heading.
      // Imperative, not via dialogProps: the id is only known after
      // mount, and React props cannot carry it on the first render.
      // Explicit options (below) take precedence and need no help.
      // setAttribute is guarded for non-DOM test containers.
      if (!options?.label && !options?.labelledBy) {
        autoLabelledBy = resolveDialogLabelledBy(
          container as unknown as HeadingContainerLike,
        );
        const settable = container as unknown as {
          setAttribute?: (name: string, value: string) => void;
        };
        if (autoLabelledBy && typeof settable.setAttribute === 'function') {
          settable.setAttribute('aria-labelledby', autoLabelledBy);
        }
      }
      // If an element inside the dialog already has focus (e.g. an
      // `autoFocus` search/input field), leave it there — it is
      // already inside the trap.
      const active = document.activeElement as HTMLElement | null;
      const alreadyInside =
        active && active !== document.body && container.contains?.(active);
      if (!alreadyInside) {
        const focusables = getFocusableElements(container);
        const target = (focusables[0] as unknown as HTMLElement) ?? container;
        if (target && typeof target.focus === 'function') {
          target.focus();
        }
      }
      // Focus is inside now — safe to inert + aria-hide background.
      releaseBackgroundInert = applyModalBackgroundInert(
        container as unknown as InertibleElement | null,
      );
    }

    const stackEntry: ModalStackEntry = {
      close: () => onCloseRef.current(),
      closeOnBack: options?.closeOnBack !== false,
      closeRequestedAt: null,
    };
    modalStack.push(stackEntry);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== stackEntry) return;
      // P3-C5: Escape auto-repeat / storm presses must not re-invoke
      // the same close before cleanup lands. A vetoed close can be
      // retried once the window passes.
      if (e.key === 'Escape' && closeOnEscape !== false) {
        if (e.repeat || isWithinStormWindow(stackEntry.closeRequestedAt, Date.now())) {
          e.preventDefault();
          e.stopPropagation?.();
          return;
        }
        stackEntry.closeRequestedAt = Date.now();
      }
      handleModalKeyDown(
        e,
        containerRef.current as unknown as ContainerLike | null,
        () => onCloseRef.current(),
        { closeOnEscape },
      );
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      const idx = modalStack.indexOf(stackEntry);
      if (idx !== -1) modalStack.splice(idx, 1);
      document.removeEventListener('keydown', handleKeyDown, true);
      // Gauntlet A11Y-02: remove only the name this open set, from the
      // same container this effect opened (never re-read the ref).
      if (autoLabelledBy) {
        const settable = container as unknown as {
          removeAttribute?: (name: string) => void;
        } | null;
        if (typeof settable?.removeAttribute === 'function') {
          settable.removeAttribute('aria-labelledby');
        }
      }
      // P3-I3: background live again BEFORE focus restore — focusing
      // an inert/aria-hidden element silently fails.
      releaseBackgroundInert();
      const prev = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (prev && typeof prev.focus === 'function') {
        // Only restore if the element is still in the document.
        try {
          if (!document.contains || document.contains(prev)) prev.focus();
        } catch {
          /* element detached — nothing to restore to */
        }
      }
    };
    // containerRef is stable; closeOnEscape is a primitive option.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, closeOnEscape]);

  // UX-10: every modal/sheet inherits keyboard-overlap protection
  // (previously only ScanMealModal wired it). Declared after the main
  // effect so existing hook-order-sensitive tests keep their indices.
  useKeyboardScrollIntoView(containerRef, isOpen);

  // Gauntlet A11Y-02: explicit label / labelledBy ride in dialogProps.
  // The heading-derived name is applied imperatively in the effect
  // (it is only known after mount). Dialogs with no heading and no
  // explicit option stay unnamed (documented residual, not faked).
  return {
    dialogProps: {
      role: 'dialog' as const,
      'aria-modal': true as const,
      tabIndex: -1,
      ...(options?.label ? { 'aria-label': options.label } : {}),
      ...(options?.label || !options?.labelledBy
        ? {}
        : { 'aria-labelledby': options.labelledBy }),
    },
  };
}

export default useModalA11y;
