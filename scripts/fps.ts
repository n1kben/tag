// Measure an active practice match (or a fixed ?cam view) in headless
// Chrome. Software GL is useful for comparisons between builds only.
// Usage: npx tsx scripts/fps.ts <url> [url2 …]
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
for (const url of process.argv.slice(2)) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const target = new URL(url);
  if (!target.searchParams.has('cam')) target.searchParams.set('practice', '1');
  await p.goto(target.toString(), { waitUntil: 'load', timeout: 60000 });
  if (target.searchParams.has('practice')) await p.waitForFunction('window.__net?.state().phase === "chase"');
  await p.waitForTimeout(2500);
  // Passed as a string: tsx's injected helpers don't exist inside the page
  const fps = await p.evaluate<number>(`new Promise(res => {
    let n = 0; const t0 = performance.now();
    const f = () => { n++; if (performance.now() - t0 < 5000) requestAnimationFrame(f); else res(n / ((performance.now() - t0) / 1000)); };
    requestAnimationFrame(f);
  })`);
  await p.keyboard.press('KeyP');
  await p.waitForTimeout(1200);
  const info = (await p.textContent('.debug').catch(() => '')) ?? '';
  console.log(`${url}  ${fps.toFixed(1)} fps  ${info.replace(/.*?(draws.*)/, '$1')}`);
  await p.close();
}
await browser.close();
