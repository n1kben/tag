// Stage one close call in the real simulation. Route its packets straight
// into the game so a slow software renderer can't miss a 600ms effect.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Match } from '../src/server/match';
import { HALF_TIME } from '../src/shared/constants';
import { DEFAULT_LOADOUT, SLOT_BUTTONS } from '../src/shared/items';
import { roofsForPlayers } from '../src/shared/map';
import type { LobbyPlayer, ServerMessage } from '../src/shared/protocol';
import { newBody } from '../src/shared/sim';
import { encodeSnapshot } from '../src/shared/wire';

const [site = 'http://127.0.0.1:8080', outDir] = process.argv.slice(2);
const roster: LobbyPlayer[] = Array.from({ length: 19 }, (_, i) => ({
  id: i + 1, name: ['Rocket', 'Berry', 'Pixel', 'Saffron'][i] ?? 'Tin ' + i,
  bot: i >= 4, ready: true, character: i % 4, kit: DEFAULT_LOADOUT,
}));
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1000);
  let send: (msg: ServerMessage) => void;
  const game = new Match({
    send(id, msg) { if (id === 1) send(msg); },
    onMatchEnd() {},
  }, roster, roofsForPlayers(roster.length));
  game.startHalf(2);
  game.phase = 'chase';
  game.timeLeft = HALF_TIME;
  const spots = [
    [-2.46, -3.04, .28], [2.4, -2.5, -1.15], [7, -4, 0], [-7.2, -5.7, .78],
    [-4.94, -4.09, .98], [-.46, -5.06, -.21], [-6.3, -1.93, 1.3], [1.23, -1.24, -1.9],
    [-5.62, 1.28, -2.6], [5.41, -5.05, -1.01], [-8, 2.03, -1.6], [2.65, -7.36, .1],
    [-5.23, -8.13, .46], [-11.41, -1.53, 1.4], [2.64, 2.65, -1.4], [-.47, -11.95, .32],
    [7.2, .43, -1], [6.68, -7.42, .3], [-13.13, -5.6, .6],
  ];
  spots.forEach(([x, z, facing], i) => {
    game.players[i].body = { ...newBody(game.map, x, z), facing };
  });
  let seq = 0;
  const tick = (b = 0) => {
    game.pushInput(1, ++seq, { mx: 0, mz: 0, b });
    game.step();
  };
  await page.routeWebSocket('**/ws', ws => {
    send = msg => ws.send(msg.type === 'snap' ? Buffer.from(encodeSnapshot(msg)) : JSON.stringify(msg));
    ws.onMessage(raw => {
      if (typeof raw !== 'string') return;
      const request = JSON.parse(raw);
      // Discard any idle prediction from the time spent loading the scene.
      if (request.type === 'input') seq = Math.max(seq, request.seq);
      if (request.type !== 'create_room') return;
      send({ type: 'welcome', playerId: 1, practice: true, solo: false, roomId: 'DEMO1' });
      send({ type: 'lobby', players: roster, inMatch: true, hostId: 1, rules: game.rules });
      send({ type: 'match_start', roster, matchId: game.matchId, roofs: game.map.roofIds, rules: game.rules });
      tick(); tick();
    });
  });
  await page.goto(`${site}/?practice&udp=0&dpr=1`);
  const render = async (charging: number, name?: string) => {
    // Effects arrive as events. The corresponding snapshot and the next
    // rendered frame can both arrive later, especially in software GL.
    for (let frame = 0; frame < 30; frame++) {
      await page.clock.runFor(17);
      if (await page.evaluate('window.__net?.state().tick') !== game.tick) continue;
      if (await page.locator('.slot.charging').count() !== charging) continue;
      await page.clock.runFor(64);
      if (name && outDir) await page.screenshot({ path: `${outDir}/${name}.png`, animations: 'disabled' });
      return;
    }
    assert.fail(`Tick ${game.tick} never showed ${charging} charging slots`);
  };
  await render(0);
  await page.clock.fastForward(2500);

  tick(SLOT_BUTTONS[0]);
  for (let i = 0; i < 13; i++) tick();
  const frozen = game.players.filter(p => p.frozen > 0);
  assert.ok(frozen.length >= 2 && frozen.every(p => p.bot));
  await render(1, 'combo-frost');
  assert.equal((await page.locator('.impact').innerText()).trim(), `Frost · ${frozen.length} hits`);
  tick(SLOT_BUTTONS[1]);
  for (let i = 0; i < 5; i++) tick();
  assert.ok(frozen.filter(p => !p.frozen && p.body.impulse).length >= 2);
  await render(2, 'combo-shatter');
  assert.equal((await page.locator('.banner').innerText()).trim(), 'SHATTER!');
  assert.deepEqual(errors, []);
  console.log('PASS Frost hit count, Gong shatter, knockback and independent cooldowns in a 19-player scene');
} finally {
  await browser.close();
}
