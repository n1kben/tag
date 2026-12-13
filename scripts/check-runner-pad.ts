// A player opens a live invite and plays with only a standard-mapped pad.
// Three idle room members let us check all three items without a bot interrupting.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { WebSocket } from 'ws';
import type { GameEvent, ServerMessage } from '../src/shared/protocol';

const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const friends: WebSocket[] = [];
const events: GameEvent[] = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const timeout = AbortSignal.timeout(60000);

async function friend(code?: string) {
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
  friends.push(ws);
  await once(ws, 'open', { signal: timeout });
  ws.send(JSON.stringify(code ? { type: 'join_room', roomId: code } : { type: 'create_room', bots: 0 }));
  const [data] = await once(ws, 'message', { signal: timeout });
  const welcome: ServerMessage = JSON.parse(String(data));
  assert.equal(welcome.type, 'welcome');
  return welcome.roomId;
}

try {
  const code = await friend();
  await Promise.all([friend(code), friend(code)]);
  const start = new Promise<void>(resolve => {
    friends[0].on('message', (data, binary) => {
      if (binary) return;
      const msg: ServerMessage = JSON.parse(String(data));
      if (msg.type === 'match_start') resolve();
      if (msg.type === 'ev') events.push(...msg.events);
    });
  });
  for (const ws of friends) ws.send(JSON.stringify({ type: 'ready' }));
  await Promise.race([start, once(timeout, 'abort').then(() => { throw Error('Match did not start'); })]);
  const page = await browser.newPage({ viewport: { width: 900, height: 540 } });
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => {
    const pad = { id: 'Xbox Wireless Controller', index: 0, connected: true, mapping: 'standard',
      axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    Object.assign(window, { pad });
    navigator.getGamepads = () => [pad as unknown as Gamepad];
  });
  await page.goto(`${base}/?lite#${code}`);
  await page.waitForFunction('window.__net?.state().role === "runner" && window.__net.server().alive && window.__net.state().phase === "chase"');
  const id = await page.evaluate<number>('window.__net.state().id');
  const pos = await page.evaluate<{ x: number; z: number }>('window.__net.server()');
  // Stick only, before pressing any buttons. Turn toward the center of the roof.
  await page.evaluate(`pad.axes[0]=${pos.x > 0 ? -.7 : .7}`);
  await page.waitForFunction('document.documentElement.classList.contains("pad")');
  await page.evaluate('pad.axes[0]=0');
  await page.waitForFunction('window.__net.transport() === "udp"');
  console.log('PASS live invite picks up the controller, no keyboard or mouse');

  const hold = (i: number, down: boolean) => page.evaluate(`pad.buttons[${i}].pressed = ${down}`);
  await hold(7, true); // RT: hold to aim
  await page.locator('.slot.aiming').waitFor();
  await page.evaluate('pad.axes[1] = -1');
  await page.waitForTimeout(510);
  await page.evaluate('pad.axes[1] = 0');
  await hold(7, false);
  await page.waitForFunction('window.__net.state().cds[0] > 0');
  for (const [button, slot] of [[3, 1], [1, 2]]) {
    await hold(button, true);
    await page.waitForFunction(`window.__net.state().cds[${slot}] > 0`);
    await hold(button, false);
  }
  await page.waitForFunction('window.__net.state().cds.every(cd => cd > 0)');
  const until = Date.now() + 4000;
  const played = () => new Set(events.flatMap(e => e.k === 'det' && e.by === id ? [e.kind] : []));
  while (played().size < 3 && Date.now() < until) await page.waitForTimeout(40);
  assert.deepEqual(played(), new Set(['frost', 'gong', 'dash']));
  console.log('PASS trigger aim, release, Gong and Dash reached the other player over the real server');
} finally {
  for (const ws of friends) ws.close();
  await browser.close();
}
