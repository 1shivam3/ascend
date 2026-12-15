import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Pre-play fixes D-PWA-1 / D-PWA-2 / D-PWA-5:
// - the generated public/sw.js must never be committed again (a stale
//   committed copy once shipped an old cache name without the SEC F-05
//   guard and would be bundled verbatim by a Capacitor build);
// - the template is the single source of the shipped worker and must
//   carry the cache-name + app-shell placeholders and the SEC F-05
//   same-origin guard;
// - the manifest's theme colours must match the HTML themeColor.
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

describe('pre-play PWA fixes (D-PWA-1/2/5)', () => {
  it('public/sw.js is git-ignored so it cannot shadow the route', () => {
    const gitignore = read('.gitignore');
    expect(gitignore).toMatch(/^\/public\/sw\.js$/m);
    expect(fs.existsSync(path.join(root, 'public', 'sw.js'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'public', 'sw.template.js'))).toBe(false);
  });

  // Batch 8 (REL-1): /sw.js is served by a route handler rendering
  // src/lib/sw-template.ts — the prebuild/postbuild generation that
  // shipped an empty precache to production is gone.
  it('the SW route renders the template with the build SHA', () => {
    const route = read('src/app/sw.js/route.ts');
    expect(route).toContain('renderServiceWorker');
    expect(route).toContain('NEXT_PUBLIC_BUILD_SHA');
    expect(route).toContain("'Service-Worker-Allowed': '/'");
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.scripts.prebuild).toBeUndefined();
    expect(pkg.scripts.postbuild).toBeUndefined();
  });

  it('the SW template keeps the SEC F-05 guard, claim, and banner activation', () => {
    const template = read('src/lib/sw-template.ts');
    expect(template).toContain('url.origin !== self.location.origin');
    expect(template).toContain('clients.claim()');
    // REL-8: activation via banner SKIP_WAITING message, not install.
    expect(template).toContain("event.data.type === 'SKIP_WAITING'");
  });

  it('native build excludes the SW route (bundled shell has no SW)', () => {
    const buildNative = read('scripts/build-native.mjs');
    expect(buildNative).toContain("join(ROOT, 'src/app/sw.js')");
  });

  it('manifest theme colours match the HTML themeColor (D-PWA-5)', () => {
    const manifest = JSON.parse(read('public/manifest.json'));
    const layout = read('src/app/layout.tsx');
    const themeColor = /themeColor:\s*'(#[0-9a-fA-F]{6})'/.exec(layout)?.[1];
    expect(themeColor).toBeTruthy();
    expect(manifest.theme_color).toBe(themeColor);
    expect(manifest.background_color).toBe(themeColor);
  });
});
