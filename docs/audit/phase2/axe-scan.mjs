// Phase 2 axe-core scan (throwaway audit script).
// Run from worktree root: node docs/audit/phase2/axe-scan.mjs
// Requires prod server on :3100 and chrome-headless-shell at CHROME_PATH.
import { chromium } from 'playwright-core';
import { readFileSync } from 'fs';

const axeSource = readFileSync(new URL('../../../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/tmp/chrome-headless-shell-linux64/chrome-headless-shell',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
});
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const screens = [
  ['home-or-onboarding', 'http://localhost:3100/'],
  ['privacy', 'http://localhost:3100/privacy'],
  ['terms', 'http://localhost:3100/terms'],
  ['delete-account', 'http://localhost:3100/delete-account'],
];
for (const [name, url] of screens) {
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(1500);
    await page.evaluate(axeSource);
    const res = await page.evaluate(async () => await window.axe.run(document, { resultTypes: ['violations'] }));
    console.log(`\n== ${name} (${url}) violations: ${res.violations.length}`);
    for (const v of res.violations) {
      console.log(`  [${v.impact}] ${v.id}: ${v.help} — ${v.nodes.length} node(s)`);
      for (const n of v.nodes.slice(0, 3)) console.log(`      ${n.target.join(' ')} :: ${n.html.slice(0, 120)}`);
    }
    const title = await page.title();
    const h1 = await page.evaluate(() => document.querySelector('h1')?.textContent?.slice(0, 60) || '(no h1)');
    console.log(`  title="${title}" h1="${h1}"`);
  } catch (e) {
    console.log(`\n== ${name} ERROR ${e.message.split('\n')[0]}`);
  }
}
await browser.close();
