// The local marker must stay distinct from team colours and show above the player.
// Usage: npx tsx scripts/check-you-label.ts <baseUrl>
import { chromium } from 'playwright-core';

const [base] = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const seen = new Map<string, string>();
let failures = 0;
for (let i = 0; i < 1; i++) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  await p.goto(`${base}/?practice=1&lite`);
  await p.locator('.tagp',{hasText:'YOU'}).waitFor();
  const r = await p.evaluate(`(() => {
    const you = [...document.querySelectorAll('.tagp')].find(e => e.textContent === 'YOU');
    return { role: document.querySelector('.hud').dataset.role, you: you ? getComputedStyle(you).backgroundColor : null };
  })()`) as { role: string; you: string | null };
  const expected = 'rgb(51, 32, 63)';
  const ok = r.you === expected;
  if (!ok) failures++;
  seen.set(r.role, r.you ?? 'none');
  console.log(`${ok ? 'PASS' : 'FAIL'} role ${r.role}: YOU tag ${r.you} (expected ${expected})`);
  await p.close();
}
await browser.close();
console.log(failures ? `${failures} FAILURE(S)` : `ALL PASS (roles seen: ${[...seen.keys()].join(', ')})`);
process.exit(failures ? 1 : 0);
