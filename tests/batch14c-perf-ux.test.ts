/**
 * Batch 14c — Phase 2 LOWs, perf/UX-shell (P2-P3..P6, P2-U5..U7).
 * PERF-14 was evaluate-only (no code change; see ledger/report).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import {
  renderServiceWorker,
  SW_STATIC_CACHE,
  SW_MEDIAPIPE_CACHE,
} from '@/lib/sw-template';
import {
  cacheAccentVarsForBoot,
  ACCENT_VARS_CACHE_KEY,
  resolveAccentVariant,
  accentVariantToCssVars,
} from '@/lib/accent-themes';

const read = (rel: string) => readFileSync(rel, 'utf8');

// ── P2-P3: failed sync-engine chunk load is not cached forever ──────
describe('P2-P3: sync engine load failure recovery', () => {
  const hook = read('src/lib/supabase/useSupabaseSync.ts');
  const clientApp = read('src/components/ClientApp.tsx');

  it('loadSyncEngine resets the cached promise on rejection and rethrows', () => {
    expect(hook).toContain('.catch((err: unknown) => {');
    expect(hook).toContain('enginePromise = null;');
    expect(hook).toContain('throw err;');
  });

  it('hook surfaces an error state instead of staying unconfigured', () => {
    expect(hook).toContain("status: 'error'");
    expect(hook).toContain("kind: 'error'");
    // Retry path re-subscribes so a successful retry clears the error.
    expect(hook).toContain('ensureSubscribed(engine)');
  });

  it('ClientApp dynamic imports have catches (no unhandled rejections)', () => {
    expect(clientApp).toContain("loadSyncEngine().catch(");
    const localNotif = clientApp.slice(clientApp.indexOf("import('@/lib/local-notifications')"));
    expect(localNotif.slice(0, 400)).toContain('.catch(');
  });
});

// ── P2-P4: SW trim cannot evict MediaPipe ───────────────────────────
class FakeCache {
  store = new Map<string, unknown>();
  async keys() {
    return [...this.store.keys()].map((url) => ({ url }));
  }
  async match(req: { url: string }) {
    return this.store.get(req.url);
  }
  async put(req: { url: string }, res: unknown) {
    this.store.set(req.url, res);
  }
  async delete(req: { url: string }) {
    return this.store.delete(req.url);
  }
  async add() {}
}

function loadServiceWorker(cachesStub: unknown, fetchStub: unknown) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const selfStub = {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      listeners[type] = fn;
    },
    location: { origin: 'https://x.test' },
    skipWaiting: vi.fn(),
    clients: { claim: async () => {} },
  };
  const fn = new Function(
    'self',
    'caches',
    'fetch',
    renderServiceWorker('abc1234'),
  );
  fn(selfStub, cachesStub, fetchStub);
  return listeners;
}

describe('P2-P4: MediaPipe cache is trim-exempt', () => {
  it('renders the mediapipe cache name and keeps Batch 8 invariants', () => {
    const sw = renderServiceWorker('abc1234');
    expect(sw).toContain(`const STATIC_CACHE = '${SW_STATIC_CACHE}'`);
    expect(sw).toContain(`const MEDIAPIPE_CACHE = '${SW_MEDIAPIPE_CACHE}'`);
    expect(sw).toContain('name !== STATIC_CACHE && name !== MEDIAPIPE_CACHE');
    expect(() => new Function(sw)).not.toThrow();
  });

  it('activate migrates mediapipe entries out of static, trims chunks, keeps both caches', async () => {
    const staticCache = new FakeCache();
    const mediapipeCache = new FakeCache();
    const shellCache = new FakeCache();
    // Oldest entries: MediaPipe (the eviction victims), then 200 chunks.
    staticCache.store.set('https://x.test/mediapipe/pose.wasm', { ok: 1 });
    staticCache.store.set('https://x.test/mediapipe/model.task', { ok: 2 });
    for (let i = 0; i < 200; i++) {
      staticCache.store.set(`https://x.test/_next/static/chunks/c${i}.js`, { i });
    }
    const cachesByName = new Map<string, FakeCache>([
      ['ascend-abc1234-cache', shellCache],
      [SW_STATIC_CACHE, staticCache],
      [SW_MEDIAPIPE_CACHE, mediapipeCache],
      ['ascend-old123-cache', new FakeCache()],
    ]);
    const deleted: string[] = [];
    const cachesStub = {
      keys: async () => [...cachesByName.keys()],
      open: async (name: string) => {
        if (!cachesByName.has(name)) cachesByName.set(name, new FakeCache());
        return cachesByName.get(name);
      },
      delete: async (name: string) => {
        deleted.push(name);
        return cachesByName.delete(name);
      },
      match: async () => undefined,
    };
    const listeners = loadServiceWorker(cachesStub, vi.fn());
    let activation: Promise<unknown> | undefined;
    listeners['activate']({
      waitUntil: (p: Promise<unknown>) => {
        activation = p;
      },
    });
    await activation;

    // MediaPipe survived, in its own cache; static trimmed to 160.
    expect([...mediapipeCache.store.keys()].sort()).toEqual([
      'https://x.test/mediapipe/model.task',
      'https://x.test/mediapipe/pose.wasm',
    ]);
    expect(staticCache.store.size).toBe(160);
    expect([...staticCache.store.keys()].some((u) => u.includes('/mediapipe/'))).toBe(false);
    // Only the old shell cache was purged.
    expect(deleted).toEqual(['ascend-old123-cache']);
  });

  it('fetch caches mediapipe responses in the mediapipe cache, chunks in static', async () => {
    const staticCache = new FakeCache();
    const mediapipeCache = new FakeCache();
    const cachesStub = {
      keys: async () => [SW_STATIC_CACHE, SW_MEDIAPIPE_CACHE],
      open: async (name: string) =>
        name === SW_MEDIAPIPE_CACHE ? mediapipeCache : staticCache,
      delete: async () => true,
      match: async () => undefined,
    };
    const fetchStub = vi.fn(async () => ({
      status: 200,
      clone() {
        return this;
      },
    }));
    const listeners = loadServiceWorker(cachesStub, fetchStub);

    const fire = async (url: string) => {
      let response: Promise<unknown> | undefined;
      listeners['fetch']({
        request: { method: 'GET', url, mode: 'cors' },
        respondWith: (p: Promise<unknown>) => {
          response = p;
        },
      });
      await response;
      // cache.put is fire-and-forget inside the worker; flush microtasks.
      await new Promise((r) => setTimeout(r, 0));
    };

    await fire('https://x.test/mediapipe/pose.wasm');
    await fire('https://x.test/_next/static/chunks/a.js');
    expect([...mediapipeCache.store.keys()]).toEqual(['https://x.test/mediapipe/pose.wasm']);
    expect([...staticCache.store.keys()]).toEqual(['https://x.test/_next/static/chunks/a.js']);
  });
});

// ── P2-P5: AppShell geometry + pre-hydration accent stamp ───────────
describe('P2-P5: AppShell mirrors real chrome', () => {
  const shell = read('src/components/AppShell.tsx');

  it('tab items reuse native-tab-item geometry with 20px icon + 0.75rem label', () => {
    expect(shell).toContain('native-tab-item');
    expect(shell).toContain('native-tab-indicator');
    expect(shell).toContain('w-5 h-5');
    expect(shell).toContain('mt-1 max-w-full truncate text-[0.75rem]');
    expect(shell).not.toContain('py-2 text-2xs');
    expect(shell).not.toContain('w-6 h-6');
  });

  it('content padding mirrors .page safe-area top + bottom clearance', () => {
    expect(shell).toContain('page-bottom-safe');
    expect(shell).toContain('calc(0.75rem + env(safe-area-inset-top, 0px))');
  });
});

describe('P2-P5: accent vars stamped pre-hydration', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('cacheAccentVarsForBoot stores both modes resolved by the real resolver', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        setItem: (k: string, v: string) => store.set(k, v),
        getItem: (k: string) => store.get(k) ?? null,
      },
    });
    cacheAccentVarsForBoot('cobalt', null);
    const payload = JSON.parse(store.get(ACCENT_VARS_CACHE_KEY) ?? '{}');
    expect(payload.light).toEqual(
      accentVariantToCssVars(resolveAccentVariant('cobalt', null, 'light')),
    );
    expect(payload.dark).toEqual(
      accentVariantToCssVars(resolveAccentVariant('cobalt', null, 'dark')),
    );
  });

  it('theme-init stamps the cached set for the resolved mode, allowlisted', () => {
    const boot = read('public/theme-init.js');
    const stamped: Record<string, string> = {};
    const classes = new Set<string>();
    const storage: Record<string, string> = {
      ascend_theme_mode: 'dark',
      ascend_accent_vars: JSON.stringify({
        light: { '--accent': '37 99 235' },
        dark: {
          '--accent': '59 130 246',
          '--accent-text': '#93C5FD',
          '--evil': 'x',
          '--accent-glow': 'red; background:url(evil)',
        },
      }),
    };
    const fn = new Function('localStorage', 'window', 'document', boot);
    fn(
      { getItem: (k: string) => storage[k] ?? null },
      { matchMedia: () => ({ matches: true }) },
      {
        documentElement: {
          classList: {
            add: (c: string) => classes.add(c),
            remove: (c: string) => classes.delete(c),
          },
          setAttribute: () => {},
          style: {
            setProperty: (k: string, v: string) => {
              stamped[k] = v;
            },
          },
        },
      },
    );
    expect(classes.has('dark')).toBe(true);
    expect(stamped['--accent']).toBe('59 130 246');
    expect(stamped['--accent-text']).toBe('#93C5FD');
    expect(stamped['--evil']).toBeUndefined();
    expect(stamped['--accent-glow']).toBeUndefined();
  });

  it('ClientApp refreshes the boot cache whenever the accent applies', () => {
    expect(read('src/components/ClientApp.tsx')).toContain('cacheAccentVarsForBoot(');
  });
});

// ── P2-P6: dead fallback images removed ─────────────────────────────
describe('P2-P6: dead fallback images', () => {
  it('files are deleted, WebP + 128px PNG kept', () => {
    expect(existsSync('public/images/splash-athlete.jpg')).toBe(false);
    expect(existsSync('public/ascend-logo.png')).toBe(false);
    expect(existsSync('public/images/splash-athlete.webp')).toBe(true);
    expect(existsSync('public/ascend-logo-128.png')).toBe(true);
    expect(existsSync('public/ascend-logo-128.webp')).toBe(true);
  });

  it('no src reference to the deleted fallbacks remains', () => {
    for (const file of [
      'src/components/WorkoutDetailsView.tsx',
      'src/components/onboarding/LoginScreen.tsx',
      'src/components/onboarding/CreateAccountScreen.tsx',
    ]) {
      const src = read(file);
      expect(src, file).not.toContain('splash-athlete.jpg');
      expect(src, file).not.toContain('src="/ascend-logo.png"');
    }
  });
});

// ── P2-U5: lazy modals have a loading skeleton ──────────────────────
describe('P2-U5: SheetSkeleton on modal dynamic() sites', () => {
  const sites: Array<[string, number]> = [
    ['src/components/HomePage.tsx', 6],
    ['src/components/ClientApp.tsx', 2],
    ['src/components/BackupNudge.tsx', 1],
    ['src/components/ActiveWorkoutScreen.tsx', 1],
    ['src/components/MealsPage.tsx', 1],
  ];

  it('every modal dynamic site specifies the shared skeleton', () => {
    for (const [file, count] of sites) {
      const src = read(file);
      expect(src.split('loading: () => <SheetSkeleton />').length - 1, file).toBe(count);
    }
  });

  it('always-mounted modals now mount on open (skeleton cannot overlay page load)', () => {
    const home = read('src/components/HomePage.tsx');
    expect(home).toContain('{isLogPastModalOpen && (');
    expect(home).toContain('{isScanMealModalOpen && (');
    expect(home).toContain('{isWeightModalOpen && (');
    expect(read('src/components/BackupNudge.tsx')).toContain('{authOpen && <AuthModal');
    const clientApp = read('src/components/ClientApp.tsx');
    expect(clientApp).toContain('{isImportModalOpen && (');
    expect(clientApp).toContain('syncUser && pendingMergeChoice ? <MergeChoiceModal /> : null');
    expect(clientApp).not.toContain('<MergeChoiceModal />\n        <OnboardingScreen');
  });

  it('skeleton is an accessible status with sheet chrome', () => {
    const skeleton = read('src/components/SheetSkeleton.tsx');
    // Distinct skeleton classes sharing modal declarations: a transient
    // non-interactive placeholder must not register as a modal
    // (modal-a11y pin) and motion spec bans pulse/shimmer.
    expect(skeleton).toContain('sheet-skeleton-overlay');
    expect(skeleton).toContain('sheet-skeleton-content');
    expect(skeleton).not.toContain('animate-pulse');
    const globals = read('src/app/globals.css');
    expect(globals).toContain('.modal-overlay,\n  .sheet-skeleton-overlay');
    expect(globals).toContain('.modal-content,\n  .sheet-skeleton-content');
    expect(skeleton).toContain('role="status"');
    expect(skeleton).toContain("t('common.loading')");
  });
});

// ── P2-U6: xlarge × fontScale ───────────────────────────────────────
describe('P2-U6: tab label truncation + scaling clearance', () => {
  it('tab labels truncate instead of wrapping', () => {
    expect(read('src/components/ClientApp.tsx')).toContain(
      'mt-1 max-w-full truncate text-[0.75rem]',
    );
  });

  it('page bottom padding scales with root font size (76px at default)', () => {
    const css = read('src/app/globals.css');
    expect(css).toContain(
      'padding-bottom: calc(2.75rem + 32px + env(safe-area-inset-bottom, 1rem));',
    );
    expect(css).toContain('max(6rem, 2.75rem + 52px)');
    expect(css).not.toContain('calc(76px + env(safe-area-inset-bottom');
  });
});

// ── P2-U7: stale t closure ──────────────────────────────────────────
describe('P2-U7: double-back toast follows language', () => {
  const nav = read('src/lib/navigation.tsx');

  it('goBack depends on t', () => {
    expect(nav).toContain('}, [runBackHandlers, navigate, toast, t]);');
  });

  it('popstate handler reads latest t via ref without re-seeding boot state', () => {
    expect(nav).toContain("tRef.current('toast.pressBackAgain')");
    expect(nav).toContain('const tRef = useRef(t);');
    // The boot-seeding (popstate) effect must not re-run on language
    // switch: [runBackHandlers, toast, t] appears exactly once, on
    // the hardware-backButton effect, which is safe to re-run.
    expect(nav.split('}, [runBackHandlers, toast, t]);').length - 1).toBe(1);
    expect(nav).toContain('}, [runBackHandlers, toast]);');
  });
});
