#!/usr/bin/env node
/**
 * build-native.mjs — static export for the bundled Capacitor shell
 * (Batch 2b, AND-1/2, PERF-1).
 *
 * The web deployment keeps the full Next server (API routes +
 * middleware on Vercel). The native bundle is client-only: this
 * script temporarily moves src/app/api and src/middleware.ts out of
 * the tree, builds with ASCEND_NATIVE_EXPORT=1 (output:'export' in
 * next.config.js) and NEXT_PUBLIC_API_BASE_URL pointing at the
 * production API, then restores everything — including on failure.
 *
 * Post-process: the 28 MB public/mediapipe payload is removed from
 * out/ (Form Coach loads it from the production origin at runtime
 * on native — first use needs network, see PoseLandmarkerService),
 * and the service worker files are removed (SW registration is
 * skipped on native; a stale sw.js in the bundle must never run).
 *
 * Usage: npm run build:native
 * Override API base: NEXT_PUBLIC_API_BASE_URL=https://staging… npm run build:native
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const STASH = join(ROOT, '.native-excluded');
const MOVES = [
  [join(ROOT, 'src/app/api'), join(STASH, 'api')],
  [join(ROOT, 'src/middleware.ts'), join(STASH, 'middleware.ts')],
  // Batch 8 (REL-1): /sw.js is a route handler on web; the bundled
  // shell registers no service worker, and a dynamic route cannot
  // static-export.
  [join(ROOT, 'src/app/sw.js'), join(STASH, 'sw.js-route')],
];

if (existsSync(STASH)) {
  console.error(
    '.native-excluded/ already exists — a previous native build crashed mid-move.\n' +
      'Restore manually: move .native-excluded/api -> src/app/api and ' +
      '.native-excluded/middleware.ts -> src/middleware.ts, delete .native-excluded/, re-run.',
  );
  process.exit(1);
}

function restore() {
  for (const [from, to] of MOVES) {
    if (existsSync(to) && !existsSync(from)) renameSync(to, from);
  }
  rmSync(STASH, { recursive: true, force: true });
}

mkdirSync(STASH, { recursive: true });
let exitCode = 1;
try {
  for (const [from, to] of MOVES) renameSync(from, to);

  const env = {
    ...process.env,
    ASCEND_NATIVE_EXPORT: '1',
    NEXT_PUBLIC_API_BASE_URL:
      process.env.NEXT_PUBLIC_API_BASE_URL ?? 'https://ascendtonext.vercel.app',
  };
  console.log(`[build-native] API base: ${env.NEXT_PUBLIC_API_BASE_URL}`);
  const res = spawnSync('npx', ['next', 'build'], { stdio: 'inherit', env, shell: process.platform === 'win32' });
  exitCode = res.status ?? 1;
} finally {
  restore();
}

if (exitCode !== 0) {
  console.error('[build-native] next build failed; source tree restored.');
  process.exit(exitCode);
}

// Post-process the export.
const OUT = join(ROOT, 'out');
for (const junk of ['mediapipe', 'sw.js', 'sw.template.js']) {
  rmSync(join(OUT, junk), { recursive: true, force: true });
}
if (!existsSync(join(OUT, 'index.html'))) {
  console.error('[build-native] out/index.html missing — export is not shippable.');
  process.exit(1);
}
if (existsSync(join(OUT, 'mediapipe'))) {
  console.error('[build-native] out/mediapipe still present — PERF-1 regression.');
  process.exit(1);
}

let files = 0;
let bytes = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else {
      files += 1;
      bytes += st.size;
    }
  }
};
walk(OUT);
console.log(
  `[build-native] out/ ready: ${files} files, ${(bytes / 1024 / 1024).toFixed(2)} MB, index.html present, no mediapipe payload.`,
);
