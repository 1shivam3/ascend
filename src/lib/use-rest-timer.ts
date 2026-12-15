'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  restTimerReducer,
  REST_TIMER_INITIAL,
  type RestTimerAction,
  type RestTimerState,
} from './rest-timer';

/**
 * §21 (Phase 3.2): the ONE rest-timer hook — every effect of the
 * machine lives here, so there is exactly one start path.
 *
 *  - Tick loop: while running, a 500ms interval + visibilitychange
 *    dispatch `tick` with the current time; the reducer derives
 *    the remainder from endsAt (backgrounding/sleep cannot drift).
 *  - Finish: onFinish fires exactly once per transition into
 *    'finished' (chime/haptic/notification are the caller's).
 *  - OS alert: scheduleAlert is called ONLY from start/resume/
 *    adjust-while-running — always with the same endsAt the
 *    reducer holds; cancelAlert from pause/skip/reset.
 *  - unlockAudio runs on the gesture paths (start/resume), while
 *    the user's tap is still on the stack.
 *
 * P2-P2 (Batch 13c): the timer state lives in an external store,
 * NOT in the calling component. useRestTimer() returns stable
 * controls + subscribe/getSnapshot and never subscribes itself, so
 * the screen root that owns the timer does NOT re-render on the
 * 1 s tick (the whole ~4,400-line ActiveWorkoutScreen used to).
 * Only leaf components that call useRestTimerSnapshot(timer)
 * re-render per second — the same isolation PERF-6 gave the
 * elapsed timer, extended to rest.
 */
export interface UseRestTimerOptions {
  /** Duration start() uses when called without an explicit value. */
  defaultSeconds: number;
  onFinish?: () => void;
  scheduleAlert?: (endsAtMs: number) => void;
  cancelAlert?: () => void;
  unlockAudio?: () => void;
}

export interface RestTimerControls {
  /** The single start path. `seconds || defaultSeconds`, mirroring
   *  the historical startTimer semantics. */
  start: (seconds?: number) => void;
  pause: () => void;
  resume: () => void;
  /** running → pause; paused → resume; otherwise (idle/finished
   *  with nothing standing) → start. */
  togglePause: (startSeconds?: number) => void;
  adjust: (deltaSeconds: number) => void;
  skip: () => void;
  reset: (seconds: number) => void;
}

/** Controls + external-store access. Identity is stable for the
 *  life of the owning component; getSnapshot() returns the same
 *  object reference until the reducer actually changes state
 *  (no-op ticks return the previous state), which is what makes
 *  useSyncExternalStore bail out on duplicate ticks. */
export interface RestTimer extends RestTimerControls {
  getSnapshot: () => RestTimerState;
  subscribe: (listener: () => void) => () => void;
}

interface RestTimerStore {
  state: RestTimerState;
  listeners: Set<() => void>;
  interval: ReturnType<typeof setInterval> | null;
  onVisibility: (() => void) | null;
  attached: boolean;
}

export function useRestTimer(options: UseRestTimerOptions): RestTimer {
  // Latest callbacks/defaults without re-creating the controls or
  // re-subscribing the tick loop when a parent re-renders.
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [store] = useState<RestTimerStore>(() => ({
    state: REST_TIMER_INITIAL,
    listeners: new Set(),
    interval: null,
    onVisibility: null,
    attached: false,
  }));
  const stateRef = useRef(store.state);

  const stopTickLoop = useCallback(() => {
    if (store.interval !== null) {
      clearInterval(store.interval);
      store.interval = null;
    }
    if (store.onVisibility) {
      document.removeEventListener('visibilitychange', store.onVisibility);
      store.onVisibility = null;
    }
  }, [store]);

  const dispatch = useCallback(
    (action: RestTimerAction) => {
      const prev = store.state;
      const next = restTimerReducer(prev, action);
      if (next === prev) return;
      store.state = next;
      stateRef.current = next;
      // Tick loop follows the machine: armed exactly while running
      // (and attached — an unmounted screen must not tick).
      if (next.status === 'running' && store.attached && store.interval === null) {
        const tick = () => dispatch({ type: 'tick', now: Date.now() });
        store.interval = setInterval(tick, 500);
        store.onVisibility = () => {
          if (document.visibilityState === 'visible') tick();
        };
        document.addEventListener('visibilitychange', store.onVisibility);
      } else if (next.status !== 'running') {
        stopTickLoop();
      }
      for (const listener of [...store.listeners]) listener();
      // Finish fires exactly once per transition into 'finished' —
      // the reducer cannot re-enter it without a new start, and
      // no-op ticks return the previous state above.
      if (prev.status !== 'finished' && next.status === 'finished') {
        optionsRef.current.onFinish?.();
      }
    },
    [store, stopTickLoop],
  );

  // Attach/detach the tick loop with the owning component. On
  // detach (unmount / StrictMode remount) the interval and
  // listener are torn down; on re-attach a still-running timer
  // re-arms and immediately re-derives from endsAt, so no second
  // is lost or double-counted.
  useEffect(() => {
    store.attached = true;
    if (store.state.status === 'running') {
      dispatch({ type: 'tick', now: Date.now() });
      if (store.state.status === 'running' && store.interval === null) {
        // tick was a no-op (same second) so dispatch did not arm
        // the loop; force arming via a resume-shaped re-entry is
        // wrong — arm directly here instead.
        const tick = () => dispatch({ type: 'tick', now: Date.now() });
        store.interval = setInterval(tick, 500);
        store.onVisibility = () => {
          if (document.visibilityState === 'visible') tick();
        };
        document.addEventListener('visibilitychange', store.onVisibility);
      }
    }
    return () => {
      store.attached = false;
      stopTickLoop();
    };
  }, [store, dispatch, stopTickLoop]);

  const start = useCallback((seconds?: number) => {
    const o = optionsRef.current;
    const effective = seconds || o.defaultSeconds;
    const now = Date.now();
    dispatch({ type: 'start', now, seconds: effective });
    if (effective > 0) {
      o.unlockAudio?.();
      if (o.scheduleAlert) o.scheduleAlert(now + effective * 1000);
    }
  }, [dispatch]);

  const pause = useCallback(() => {
    dispatch({ type: 'pause', now: Date.now() });
    optionsRef.current.cancelAlert?.();
  }, [dispatch]);

  const resume = useCallback(() => {
    const o = optionsRef.current;
    const s = stateRef.current;
    if (s.status !== 'paused' || s.secondsLeft <= 0) return;
    const now = Date.now();
    dispatch({ type: 'resume', now });
    o.unlockAudio?.();
    if (o.scheduleAlert) o.scheduleAlert(now + s.secondsLeft * 1000);
  }, [dispatch]);

  const togglePause = useCallback(
    (startSeconds?: number) => {
      const s = stateRef.current;
      if (s.status === 'running') {
        pause();
      } else if (s.status === 'paused') {
        resume();
      } else if (s.secondsLeft > 0 && s.status === 'idle') {
        // A standing preset/remainder (logger bar): start from the
        // standing value, through the same single start path.
        start(s.secondsLeft);
      } else {
        start(startSeconds);
      }
    },
    [pause, resume, start]
  );

  const adjust = useCallback((deltaSeconds: number) => {
    const s = stateRef.current;
    // Move the OS alert to the same shifted instant the reducer
    // computes — before dispatching, from the pre-adjust endsAt.
    if (s.status === 'running' && s.endsAt !== null) {
      optionsRef.current.scheduleAlert?.(s.endsAt + deltaSeconds * 1000);
    }
    dispatch({ type: 'adjust', deltaSeconds });
  }, [dispatch]);

  const skip = useCallback(() => {
    dispatch({ type: 'skip' });
    optionsRef.current.cancelAlert?.();
  }, [dispatch]);

  const reset = useCallback((seconds: number) => {
    dispatch({ type: 'reset', seconds });
    optionsRef.current.cancelAlert?.();
  }, [dispatch]);

  // Stable identity: every control is a useCallback over the
  // stable dispatch, so capturing the first-render set is exact.
  const [timer] = useState<RestTimer>(() => ({
    start,
    pause,
    resume,
    togglePause,
    adjust,
    skip,
    reset,
    getSnapshot: () => store.state,
    subscribe: (listener) => {
      store.listeners.add(listener);
      return () => {
        store.listeners.delete(listener);
      };
    },
  }));
  return timer;
}

/**
 * Subscribe a LEAF component to the rest timer. Only components
 * calling this re-render on the 1 s tick; the screen root that
 * called useRestTimer() does not.
 */
export function useRestTimerSnapshot(timer: RestTimer): RestTimerState {
  return useSyncExternalStore(timer.subscribe, timer.getSnapshot, timer.getSnapshot);
}
