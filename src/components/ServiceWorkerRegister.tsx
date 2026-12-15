'use client';

import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useTranslation } from '@/lib/i18n';

/**
 * Gauntlet R10: how long after a dismissal the update banner may
 * resurface while the new worker is still waiting. The old banner
 * was one-shot per mount, and SPA/PWA sessions run for days, so a
 * dismissed update prompt never came back.
 */
export const UPDATE_REPROMPT_MS = 30 * 60 * 1000;

export function shouldResurfaceUpdate(
  dismissedAtMs: number | null,
  nowMs: number,
  waitingExists: boolean,
  intervalMs: number = UPDATE_REPROMPT_MS,
): boolean {
  return waitingExists && dismissedAtMs !== null && nowMs - dismissedAtMs >= intervalMs;
}

/**
 * REL-8: a lazy chunk requested by an old page after a deploy can
 * 404 (old hash gone from the server, never runtime-cached). The
 * recovery is one reload onto the new shell — guarded to once per
 * session so a genuinely broken deploy cannot reload-loop.
 */
export function isChunkLoadError(value: unknown): boolean {
  const msg =
    value instanceof Error ? `${value.name}: ${value.message}` : String(value ?? '');
  return (
    /ChunkLoadError/i.test(msg) ||
    /Loading chunk [\w-]+ failed/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg)
  );
}

const CHUNK_RELOAD_FLAG = 'ascend_chunk_reload_attempted';

/**
 * Registers the PWA service worker on the client after initial load.
 * Extracted from the previous inline script to comply with strict CSP
 * (no 'unsafe-inline' in script-src).
 *
 * P0-2/D6: when a newer deploy's worker installs while this page is
 * already controlled, show a one-time "New version available" banner
 * with a Refresh button. Never auto-reload: activation alone never
 * reloads the page, and a forced reload could interrupt a workout.
 * Ignoring (or dismissing) the banner is safe — the new shell loads
 * on next navigation anyway.
 *
 * Batch 8 (REL-8): the worker no longer skipWaits on install, so
 * this banner is the real activation path, not dead code. Refresh
 * posts SKIP_WAITING to the waiting worker and reloads on
 * controllerchange; the old page keeps its chunks until then.
 * Long-lived sessions also re-check for updates hourly and when
 * the tab becomes visible again.
 *
 * Note: this component renders outside ToastProvider (see layout.tsx),
 * and useToast() degrades to a no-op without a provider, so the prompt
 * is a minimal fixed banner instead of a toast. Its copy still goes
 * through i18n (re-audit UX-R4) — useTranslation reads the store
 * directly and needs no provider.
 */
export default function ServiceWorkerRegister() {
  const { t } = useTranslation();
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const promptedRef = useRef(false);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const dismissedAtRef = useRef<number | null>(null);
  const repromptTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // R10: while a dismissed update is still waiting, re-check on an
  // interval and resurface the banner once the quiet period elapses.
  const startRepromptWatch = () => {
    if (repromptTimerRef.current) return;
    repromptTimerRef.current = setInterval(() => {
      const waiting = registrationRef.current?.waiting ?? null;
      if (shouldResurfaceUpdate(dismissedAtRef.current, Date.now(), !!waiting)) {
        dismissedAtRef.current = null;
        if (repromptTimerRef.current) {
          clearInterval(repromptTimerRef.current);
          repromptTimerRef.current = null;
        }
        setUpdateAvailable(true);
      }
    }, UPDATE_REPROMPT_MS);
  };

  const dismissUpdate = () => {
    dismissedAtRef.current = Date.now();
    setUpdateAvailable(false);
    startRepromptWatch();
  };

  // REL-8: accept the update — tell the waiting worker to activate,
  // then reload once it controls the page. If there is no waiting
  // worker (already activated), a plain reload is correct.
  const acceptUpdate = () => {
    const waiting = registrationRef.current?.waiting;
    if (!waiting) {
      window.location.reload();
      return;
    }
    let reloaded = false;
    const onControllerChange = () => {
      if (reloaded) return;
      reloaded = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    waiting.postMessage({ type: 'SKIP_WAITING' });
    // Safety net: if activation stalls, reload anyway after 3s —
    // the new shell loads on navigation regardless.
    setTimeout(onControllerChange, 3000);
  };

  useEffect(() => {
    return () => {
      if (repromptTimerRef.current) clearInterval(repromptTimerRef.current);
    };
  }, []);

  useEffect(() => {
    // Bundled native shell (AND-10): assets ship in the AAB and
    // update via Play; a service worker there can only serve a stale
    // shell. The native export doesn't even contain sw.js.
    if (Capacitor.isNativePlatform()) return;
    if (
      typeof window === 'undefined' ||
      !('serviceWorker' in navigator) ||
      !window.location.protocol.startsWith('http')
    ) {
      return;
    }

    const promptOnce = () => {
      if (promptedRef.current) return;
      promptedRef.current = true;
      setUpdateAvailable(true);
    };

    // Chunk-load failure recovery (REL-8): one guarded reload.
    const onChunkError = (value: unknown) => {
      if (!isChunkLoadError(value)) return;
      try {
        if (sessionStorage.getItem(CHUNK_RELOAD_FLAG)) return;
        sessionStorage.setItem(CHUNK_RELOAD_FLAG, '1');
      } catch {
        return; // no sessionStorage: never risk a reload loop
      }
      window.location.reload();
    };
    const onUnhandledRejection = (e: PromiseRejectionEvent) => onChunkError(e.reason);
    const onWindowError = (e: ErrorEvent) => onChunkError(e.error ?? e.message);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('error', onWindowError);

    const onLoad = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          registrationRef.current = registration;
          // A waiting worker found at registration time (the browser
          // already discovered the update before we attached listeners).
          if (registration.waiting && navigator.serviceWorker.controller) {
            promptOnce();
          }
          registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              // Installed while a controller exists = a newer deploy
              // is ready. (First install has no controller: no prompt.)
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                promptOnce();
              }
            });
          });
          // REL-8: long-lived PWA sessions must discover updates
          // without a navigation — check hourly and on return to
          // the tab. update() is a no-store fetch of /sw.js; cheap.
          const checkForUpdate = () => {
            registration.update().catch(() => {});
          };
          const updateTimer = setInterval(checkForUpdate, 60 * 60 * 1000);
          const onVisibility = () => {
            if (document.visibilityState === 'visible') checkForUpdate();
          };
          document.addEventListener('visibilitychange', onVisibility);
          // Cleanup is best-effort: this component mounts once at
          // the root for the app's lifetime.
          void updateTimer;
        })
        .catch(function (err) {
          console.warn('[PWA] ServiceWorker registration notice:', err);
        });
    };

    // PWA3 (audit): if the component mounts after window load already
    // fired (layout placement mounts on first paint today, so this is
    // latent, not live), the listener above would never run and the
    // worker would never register. Run immediately when already loaded.
    if (document.readyState === 'complete') {
      onLoad();
    } else {
      window.addEventListener('load', onLoad);
    }
    return () => {
      window.removeEventListener('load', onLoad);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('error', onWindowError);
    };
  }, []);

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      className="fixed bottom-24 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded-xl bg-accent px-4 py-3 text-accent-on shadow-lg"
    >
      <span className="text-sm font-semibold">{t('sw.updateAvailable')}</span>
      <span className="flex items-center gap-2">
        <button
          type="button"
          onClick={acceptUpdate}
          className="min-h-[44px] cursor-pointer rounded-lg bg-white/20 px-3 py-1.5 text-sm font-semibold hover:bg-white/30"
        >
          {t('sw.refresh')}
        </button>
        <button
          type="button"
          aria-label={t('sw.dismissUpdate')}
          onClick={dismissUpdate}
          className="min-h-[44px] cursor-pointer rounded-lg px-2 py-1.5 text-sm font-semibold text-accent-on"
        >
          ✕
        </button>
      </span>
    </div>
  );
}
