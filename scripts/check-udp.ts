// Real browser, real server: does the WebRTC data channel open, and do snapshots arrive over
// it? Also checks ?udp=0 stays on the WebSocket and still plays.
// Run (dev servers up): npx tsx scripts/check-udp.ts http://localhost:8080
import { chromium, type Page } from 'playwright-core';

const base = process.argv[2] ?? 'http://localhost:8080';
let failures = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) failures++; };

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function probe(page: Page, ms: number): Promise<{ transport: string; snaps: number }> {
  const end = Date.now() + ms;
  let last = { transport: 'none', snaps: 0 };
  while (Date.now() < end) {
    last = await page.evaluate(`(() => { const n = window.__net; return n ? { transport: n.transport(), snaps: n.stats.snaps } : { transport: 'none', snaps: 0 }; })()`) as typeof last;
    if (last.transport === 'udp' && last.snaps > 30) break;
    await new Promise(r => setTimeout(r, 250));
  }
  return last;
}

for (const [query, want] of [['', 'udp'], ['&udp=0', 'ws']] as const) {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  page.on('pageerror', e => { console.log('[pageerror]', e.message); failures++; });
  await page.goto(`${base}/?practice&lite${query}`);
  const first = await probe(page, 8000);
  const before = first.snaps;
  await new Promise(r => setTimeout(r, 2000));
  const after = await probe(page, 100);
  check(first.transport === want, `${query || 'default'}: transport ${first.transport} (want ${want})`);
  check(after.snaps - before > 40, `${query || 'default'}: snapshots flowing (${after.snaps - before} in 2s)`);
  // Inputs: hold a direction; the server must ack them and move us
  type Srv = { ack: number; x: number; z: number; alive: boolean; phase: string; frozen: number; stun: number };
  const srv = () => page.evaluate('window.__net.server()') as Promise<Srv>;
  const s0 = await srv();
  // A teammate can be standing right next to us (players are solid), so try each direction
  let moved = 0;
  for (const key of ['KeyD', 'KeyA', 'KeyW', 'KeyS']) {
    // Only count a try while we can move: alive, past the countdown, not frozen or dizzy
    for (let i = 0; i < 60; i++) {
      const st = await srv();
      if (st.alive && st.phase === 'chase' && !st.frozen && !st.stun) break;
      await new Promise(r => setTimeout(r, 200));
    }
    const a = await srv();
    await page.keyboard.down(key);
    await new Promise(r => setTimeout(r, 500));
    await page.keyboard.up(key);
    await new Promise(r => setTimeout(r, 250));
    const b = await srv();
    if (a.alive && b.alive) moved = Math.max(moved, Math.hypot(b.x - a.x, b.z - a.z));
  }
  const s1 = await srv();
  check(s1.ack - s0.ack > 60, `${query || 'default'}: server ran our inputs (ack +${s1.ack - s0.ack})`);
  check(moved > 1, `${query || 'default'}: and moved us (${moved.toFixed(1)}m)`);
  if (want === 'udp') {
    // Drop outgoing gameplay packets locally while the data channel still
    // reports "open". The real server must start accepting WS input again.
    await page.evaluate(() => { RTCDataChannel.prototype.send = () => {}; });
    await page.waitForFunction('window.__net.transport() === "ws"', null, { timeout: 8000 });
    const recovered = await srv();
    await page.waitForFunction(ack => (window as any).__net.server().ack > ack + 15, recovered.ack, { timeout: 5000 });
    check((await srv()).ack > s1.ack, 'a one-way UDP stall recovers over the existing WebSocket');
  }
  await page.close();
}

// Make the close notification for the first room arrive after the second
// room's RTC handshake. Its cleanup must leave the new connection alone.
{
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  page.on('pageerror', e => { console.log('[pageerror]', e.message); failures++; });
  await page.addInitScript(() => {
    let first = true;
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (!first || new URL(url).pathname !== '/ws') return;
        first = false;
        this.addEventListener('close', e => {
          e.stopImmediatePropagation();
          const delayed = this.onclose;
          window.addEventListener('release-close', () => delayed?.call(this, e), { once: true });
          document.body.dataset.held = 'true';
        }, { once: true });
      }
    };
  });
  await page.goto(`${base}/?lite`);
  const choose = (a: string) => page.locator(`.screen.on [data-a="${a}"]`).click();
  await choose('create');
  await page.waitForFunction('window.__net.transport() === "udp"');
  await choose('leave');
  await page.waitForSelector('body[data-held]');
  await choose('create');
  await page.waitForFunction('window.__net.transport() === "udp"');
  await page.evaluate(() => window.dispatchEvent(new Event('release-close')));
  await choose('ready');
  const next = await probe(page, 8000);
  check(next.transport === 'udp' && next.snaps > 30, 'an old room closing cannot tear down the new UDP connection');
  await page.close();
}
await browser.close();
console.log(failures ? `${failures} FAILURE(S)` : 'ALL PASS');
process.exit(failures ? 1 : 0);
