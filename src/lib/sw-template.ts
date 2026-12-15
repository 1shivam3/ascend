/**
 * sw-template.ts — single source of the shipped service worker
 * (Batch 8: REL-1 / PERF-5 / REL-8).
 *
 * WHY A ROUTE HANDLER, NOT public/sw.js:
 * The old pipeline generated public/sw.js in `prebuild` (empty
 * precache on a fresh Vercel clone — .next does not exist yet) and
 * regenerated it in `postbuild` with the real chunk list, but the
 * postbuild file is not what Vercel ships: the live /sw.js verified
 * 2026-12-14 precached ZERO JS/CSS chunks while assert-sw.js passed
 * against the on-disk postbuild artifact. Serving /sw.js from
 * src/app/sw.js/route.ts removes the public/-snapshot timing from
 * the equation entirely — the bytes are produced by the deployed
 * function, stamped with the build SHA baked in at build time
 * (next.config.js `env.NEXT_PUBLIC_BUILD_SHA`).
 *
 * PREcache DESIGN (PERF-5): the worker precaches only the app
 * shell — static shell files plus the JS/CSS chunks referenced by
 * the prerendered '/' HTML, discovered at install time by fetching
 * '/' and parsing /_next/static/*.js|css URLs (the same ground
 * truth generate-sw.js used, moved to runtime where it cannot go
 * stale). Lazy tab/modal chunks are NOT precached (~4.5 MB per
 * deploy re-download eliminated); they runtime-cache cache-first
 * on first use (content-hashed URLs are immutable), and page.tsx
 * idle-preloads tab chunks after first load, so a normal first
 * online session still leaves every tab available offline.
 *
 * UPDATE MODEL (REL-8): no skipWaiting on install. A new worker
 * waits; ServiceWorkerRegister shows the update banner; Refresh
 * posts SKIP_WAITING and reloads on controllerchange. The old
 * page therefore never loses its chunks mid-session: activation
 * (which purges the previous shell cache) happens only as part of
 * the user-accepted reload. The persistent runtime static cache
 * (ascend-static-v1) and MediaPipe cache (ascend-mediapipe-v1,
 * P2-P4) are kept across deploys — hashed chunk URLs
 * that did not change are never re-downloaded, and old-page lazy
 * chunks already fetched stay available.
 */

export const SW_STATIC_CACHE = 'ascend-static-v1';

/**
 * P2-P4: MediaPipe assets (~18 MB wasm/model, cached on first Form
 * Coach use) live in their own cache, excluded from the static
 * cache's 160-entry trim. In the shared cache they were the oldest
 * entries after ~2 deploys of chunk churn and got evicted first,
 * forcing the PERF-9 re-download. Kept across deploys like the
 * static cache; still purged on logout (ascend- prefix).
 */
export const SW_MEDIAPIPE_CACHE = 'ascend-mediapipe-v1';

/** Cache name for the per-deploy shell precache. */
export function swCacheName(buildSha: string | undefined | null): string {
  const sha = (buildSha || 'dev').slice(0, 7).replace(/[^0-9a-zA-Z-]/g, '') || 'dev';
  return `ascend-${sha}-cache`;
}

/**
 * Extract /_next/static JS/CSS URLs from shell HTML. This is the
 * exact regex the SW runs at install time; exported so tests pin
 * the discovery logic against real build output.
 */
export function extractShellAssets(html: string): string[] {
  const files = new Set<string>();
  for (const m of html.matchAll(/\/_next\/static\/[^\s"'\\]+\.(?:js|css)/g)) {
    files.add(m[0]);
  }
  return [...files].sort();
}

/** Render the service worker source for a given build SHA. */
export function renderServiceWorker(buildSha: string | undefined | null): string {
  const cacheName = swCacheName(buildSha);
  // NOTE: the worker body below intentionally uses string
  // concatenation only (no template literals) so it can live inside
  // this template string without escaping hazards.
  return `// ASCEND Service Worker - Offline Resilience & Cache Management
// Served by src/app/sw.js/route.ts (Batch 8, REL-1). Do not edit a
// generated copy; the source is src/lib/sw-template.ts.
const CACHE_NAME = '${cacheName}';
const STATIC_CACHE = '${SW_STATIC_CACHE}';
const MEDIAPIPE_CACHE = '${SW_MEDIAPIPE_CACHE}';
const STATIC_CACHE_MAX_ENTRIES = 160;

const SHELL_PRECACHE = [
  '/',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
];

// Discover the shell chunks this deploy actually references by
// parsing the prerendered '/' HTML at install time. Fail-soft:
// any failure leaves the static shell list, and runtime caching
// covers the rest on first use.
async function discoverShellAssets() {
  try {
    const res = await fetch('/', { credentials: 'same-origin' });
    if (!res || !res.ok) return [];
    const html = await res.text();
    const found = new Set();
    const re = /\\/_next\\/static\\/[^\\s"'\\\\]+\\.(?:js|css)/g;
    let m;
    while ((m = re.exec(html)) !== null) found.add(m[0]);
    return Array.from(found);
  } catch (err) {
    return [];
  }
}

// Install: precache the app shell only (PERF-5). NO skipWaiting:
// the update banner in ServiceWorkerRegister governs activation
// (REL-8), so an open page never loses its chunks mid-session.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const discovered = await discoverShellAssets();
      const cache = await caches.open(CACHE_NAME);
      const assets = SHELL_PRECACHE.concat(discovered);
      // Fail-soft PER ASSET: cache.addAll is atomic — one missing
      // URL would reject the whole batch and leave the cache empty.
      const results = await Promise.allSettled(
        assets.map((assetUrl) => cache.add(assetUrl))
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) {
        console.warn('[SW] Shell precache: ' + failed + '/' + assets.length + ' assets failed');
      }
    })()
  );
});

// The page posts SKIP_WAITING when the user accepts the update
// banner; activation + reload then happen together.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Activate: purge previous shell caches, KEEP the persistent
// runtime static cache (hashed chunks survive deploys), trim it,
// then claim clients.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME && name !== STATIC_CACHE && name !== MEDIAPIPE_CACHE)
          .map((name) => caches.delete(name))
      );
      try {
        const staticCache = await caches.open(STATIC_CACHE);
        // P2-P4 migration: MediaPipe entries cached by older workers
        // sit in the static cache, where the trim below would evict
        // them first (oldest). Move them to their own cache first.
        const mediapipeCache = await caches.open(MEDIAPIPE_CACHE);
        for (const req of await staticCache.keys()) {
          if (new URL(req.url).pathname.startsWith('/mediapipe/')) {
            const hit = await staticCache.match(req);
            if (hit) await mediapipeCache.put(req, hit);
            await staticCache.delete(req);
          }
        }
        const keys = await staticCache.keys();
        if (keys.length > STATIC_CACHE_MAX_ENTRIES) {
          const excess = keys.slice(0, keys.length - STATIC_CACHE_MAX_ENTRIES);
          await Promise.all(excess.map((req) => staticCache.delete(req)));
        }
      } catch (err) { /* trim is best-effort */ }
      await self.clients.claim();
    })()
  );
});

// Fetch: cache-first for hashed statics + MediaPipe, network-first
// for navigations, network-only for API, same-origin guard.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (!url.protocol.startsWith('http')) return;

  // SEC-18: cross-origin requests are never intercepted or cached.
  // Previously the static-asset/hashed/MediaPipe/API branches ran
  // before the same-origin check at the bottom, so any cross-origin
  // GET ending in .png/.js/.css (or under /api/) was cached —
  // a minor cache-pollution surface. Same-origin only, up front.
  if (url.origin !== self.location.origin) return;

  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const isHashedStatic = url.pathname.startsWith('/_next/static/');
  const isMediaPipe = url.pathname.startsWith('/mediapipe/');
  const isStaticAsset =
    isHashedStatic ||
    url.pathname.endsWith('.svg') ||
    url.pathname.endsWith('.png') ||
    url.pathname.endsWith('.ico') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js');

  // Development on localhost: bypass SW cache so hot reloads are
  // never masked — EXCEPT static assets and navigations, so a local
  // production build (next start) can serve the shell offline.
  if (isLocalhost && !isStaticAsset && !isMediaPipe && request.mode !== 'navigate') {
    return;
  }

  // API calls are network-only to prevent stale response caching.
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(request).catch(() => {
        return new Response(
          JSON.stringify({ error: 'Offline', message: 'Network unavailable in gym mode' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );
    return;
  }

  // Navigation: network-first raced against 3s, shell cache fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        try {
          const response = await fetch(request, { signal: controller.signal });
          clearTimeout(timeoutId);
          if (response && response.status === 200) {
            cache.put(request, response.clone());
          }
          return response;
        } catch (err) {
          clearTimeout(timeoutId);
          const cachedResponse = await cache.match(request);
          if (cachedResponse) return cachedResponse;
          const root = await cache.match('/');
          if (root) return root;
          return new Response(
            '<!doctype html><html><body style="font-family:sans-serif;padding:2rem;text-align:center"><h1>You are offline</h1><p>ASCEND could not load. Check your connection and reopen the app.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html' } }
          );
        }
      })()
    );
    return;
  }

  // Hashed statics + MediaPipe (PERF-5/9/15): content-addressed or
  // deploy-versioned, so cache-first in the persistent static cache
  // with NO revalidation. On localhost, network-first so dev servers
  // serve fresh chunks, precache/runtime cache as offline fallback.
  if (isHashedStatic || isMediaPipe) {
    // P2-P4: MediaPipe goes to its own trim-exempt cache.
    const runtimeCache = isMediaPipe ? MEDIAPIPE_CACHE : STATIC_CACHE;
    if (isLocalhost) {
      event.respondWith(
        fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              const clone = networkResponse.clone();
              caches.open(runtimeCache).then((cache) => cache.put(request, clone));
            }
            return networkResponse;
          })
          .catch(async () => {
            const cached = await caches.match(request);
            if (cached) return cached;
            return new Response('', { status: 504, statusText: 'Offline and not cached' });
          })
      );
      return;
    }
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(runtimeCache).then((cache) => cache.put(request, clone));
          }
          return networkResponse;
        });
      })
    );
    return;
  }

  // Other static assets (unhashed public files): stale-while-revalidate.
  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        const fetchPromise = fetch(request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              const clone = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
            }
            return networkResponse;
          })
          .catch(() => cachedResponse);
        return cachedResponse || fetchPromise;
      })
    );
    return;
  }

  // Default: Network with cache fallback — SAME-ORIGIN ONLY
  // (final-cert SEC F-05). Cross-origin requests go straight to the
  // network and are never cached or replayed by this branch.
  if (url.origin !== self.location.origin) {
    event.respondWith(fetch(request));
    return;
  }
  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return networkResponse;
      })
      .catch(() => caches.match(request))
  );
});

// ── Web Push Event: Incoming Push Delivery ───────────────────────────────────
self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json();
    } catch {
      data = { title: 'ASCEND', body: event.data.text() };
    }
  }

  const title = data.title || 'ASCEND Training';
  const options = {
    body: data.body || 'You have a training or nutrition reminder.',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    tag: data.tag || 'ascend-reminder',
    renotify: true,
    data: {
      url: data.url || '/',
      tab: data.tab || 'home',
      timestamp: Date.now(),
      ...(data.data || {}),
    },
    actions: data.actions || [
      { action: 'open', title: 'Open ASCEND' },
    ],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// ── Notification Click Event: Focus Tab or Open Window ──────────────────────
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetTab = event.notification.data?.tab || 'home';
  const targetUrl = event.notification.data?.url || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url && 'focus' in client) {
          client.postMessage({ type: 'NAVIGATE_TAB', tab: targetTab });
          return client.focus();
        }
      }
      if (clients.openWindow) {
        const fullUrl = targetTab && targetTab !== 'home' ? '/?tab=' + targetTab : targetUrl;
        return clients.openWindow(fullUrl);
      }
    })
  );
});
`;
}
