// Exercise close calls through a real match, including histories and binary snapshots.
import assert from 'node:assert/strict';
import { ClientNet } from '../src/client/netcode';
import { Match } from '../src/server/match';
import { TICK_DT, UNLAG_MAX_TICKS } from '../src/shared/constants';
import { SLOT_BUTTONS, type Loadout } from '../src/shared/items';
import { roofsForPlayers } from '../src/shared/map';
import type { GameEvent, Snapshot } from '../src/shared/protocol';
import { BTN_ACTION, newBody } from '../src/shared/sim';
import { decodeInputs, decodeSnapshot, encodeInputs, encodeSnapshot } from '../src/shared/wire';

const still = { mx: 0, mz: 0, b: 0 };
function duel(half: 1 | 2 = 1) {
  const events: GameEvent[] = [];
  const snaps: Snapshot[] = [];
  const kit: Loadout = ['frost', 'gong', 'guard'];
  const roster = [1, 2].map(id => ({ id, name:'p' + id, character: id, kit, bot: false, ready: true }));
  const m = new Match({
    send(id, msg) {
      if (id !== 1) return;
      if (msg.type === 'ev') events.push(...msg.events);
      if (msg.type === 'snap') snaps.push(decodeSnapshot(encodeSnapshot(msg)));
    },
    onMatchEnd() {},
  }, roster, roofsForPlayers(2));
  m.startHalf(half);
  m.phase = 'chase';
  m.timeLeft = 30;
  const chaser = m.players.find(p => p.role === 'tagger')!;
  const runner = m.players.find(p => p.role === 'runner')!;
  chaser.body = newBody(m.map, 0, -3);
  runner.body = newBody(m.map, 0.87, -3);
  chaser.body.facing = Math.PI / 2;
  const tick = (action = 0, defense = 0, view = m.tick) => {
    m.pushInput(chaser.id, m.tick + 1, { ...still, b: action }, view);
    m.pushInput(runner.id, m.tick + 1, { ...still, b: defense });
    m.step();
  };
  return { m, chaser, runner, tick, events, snaps };
}

for (const half of [1, 2] as const) {
  const { runner, chaser, events, tick } = duel(half);
  tick(BTN_ACTION, SLOT_BUTTONS[2]);
  assert.ok(runner.alive && !runner.body.guard && chaser.body.impulse > 0);
  assert.equal(events.filter(e => e.k === 'det' && e.combo === 'Parry').length, 1);
  assert.equal(chaser.score.tags, 0, 'same-tick guard wins in either join order');
}

for (const [at, hit] of [[1.52, true], [2.95, false]] as const) {
  const { chaser, runner, tick } = duel();
  for (let i = 0; i < 10; i++) tick();
  // At the delayed view time the runner was nearly touching the chaser.
  runner.body.x = at;
  tick(BTN_ACTION, 0, 3.5);
  assert.equal(!runner.alive, hit, 'a visible close tag lands unless the runner has escaped');
  assert.equal(chaser.score.tags, Number(hit));
}

{
  const { runner, tick } = duel();
  tick();
  runner.body.x = 1.65;
  for (let i = 0; i < 14; i++) tick();
  tick(BTN_ACTION, 0, 1);
  assert.ok(!runner.alive, 'a visible contact can survive 150ms RTT plus the interpolation buffer');
}

{
  const { runner, tick } = duel();
  tick();
  runner.body.x = 1.65;
  for (let i = 0; i < UNLAG_MAX_TICKS + 3; i++) tick();
  tick(BTN_ACTION, 0, 1);
  assert.ok(runner.alive, 'a view older than the rewind window cannot reach back to a tag');
}

for (const udp of [false, true]) {
  const { m, runner, chaser, tick, snaps } = duel();
  tick(); tick();
  const cn = new ClientNet(m.map);
  cn.myId = chaser.id;
  cn.onSnapshot(snaps[0], 0);
  cn.renderTick = cn.seq = m.tick;
  // During a stall the server sees contact, the chaser sees empty air.
  cn.pred!.x = -1;
  const swing = (b: number) => {
    const { msg } = cn.predict({ ...still, b })!;
    const i = udp ? decodeInputs(encodeInputs([msg]))[0] : JSON.parse(JSON.stringify(msg));
    assert.equal(i.b, b, 'a miss cannot change button edges');
    m.pushInput(chaser.id, i.seq, i, i.v);
    m.pushInput(runner.id, i.seq, still);
    m.step();
  };
  swing(BTN_ACTION);
  assert.ok(runner.alive && chaser.body.lunge > 0, 'a swing through empty air cannot become a tag');
  cn.pred!.x = chaser.body.x;
  swing(0);
  assert.ok(!runner.alive, 'visible contact on the next lunge tick can still tag');
}

{
  const { m, chaser, tick, snaps } = duel();
  tick(); tick();
  const cn = new ClientNet(m.map);
  cn.myId = chaser.id;
  cn.onSnapshot(snaps[0], 0);
  cn.predict({ ...still, b: BTN_ACTION });
  cn.pushEvents(6, [{ k: 'stab', by: 2 }], 1);
  m.startHalf(2);
  tick(); tick();
  cn.onSnapshot(snaps[1], 35);
  cn.onSnapshot(snaps[0], 36);
  cn.onSnapshot({ ...snaps[0], matchId: 99, tick: 100 }, 37);
  cn.onSnapshot(snaps[1], 45);
  assert.equal(cn.stats.snaps, 2, 'reject duplicates, previous halves and other matches');
  assert.equal(cn.latest?.me?.role, 'runner');
  assert.equal(cn.pending.length, 0);
  assert.equal(cn.buffer.length, 1);
  assert.equal(cn.dueEvents(500).length, 0, 'old tags and queued inputs cannot cross the switch');
}

{
  const { m, chaser, tick, snaps } = duel();
  chaser.frozen = 4.5 * TICK_DT;
  tick(); tick();
  const cn = new ClientNet(m.map);
  cn.myId = chaser.id;
  cn.onSnapshot(snaps[0], 0);
  const x = cn.pred!.x;
  for (let i = 0; i < 2; i++) cn.predict({ ...still, mx: -1 });
  assert.equal(cn.pred!.x, x, 'still frozen');
  cn.predict({ ...still, mx: -1 });
  assert.ok(cn.pred!.x < x, 'prediction thaws during the unacknowledged ticks');
}

{
  const { m, runner, chaser, tick, snaps } = duel();
  const cn = new ClientNet(m.map);
  cn.myId = chaser.id;
  for (let i = 0; i < 30; i++) {
    tick(); tick();
    const s = snaps[i];
    for (const p of s.players) p.vx = 6;
    s.players.find(p => p.id === chaser.id)!.frozen = 1;
    // A lost TCP segment holds the following snapshots up by 200ms.
    cn.onSnapshot(s, s.tick * TICK_DT * 1000 + (i ? 200 : 0));
  }
  assert.ok(cn.delay > 6 && cn.delay <= 7, 'a TCP stall cannot blow out the rewind window');
  const last = snaps.at(-1)!;
  const x = (id: number) => last.players.find(p => p.id === id)!.x;
  const confirmed = x(runner.id);
  cn.renderTick = last.tick + 9;
  const view = cn.interpolate();
  assert.ok(Math.abs(view.get(runner.id)!.x - x(runner.id) - .9) < 1e-6, 'a moving toy coasts through a short gap');
  assert.equal(view.get(chaser.id)!.x, x(chaser.id), 'ice stops visual drift too');
  cn.renderTick = last.tick + 60;
  assert.ok(Math.abs(cn.interpolate().get(runner.id)!.x - x(runner.id) - 1) < 1e-6, 'after ten ticks visuals stop guessing');
  assert.equal(x(runner.id), confirmed, 'rendering leaves confirmed positions alone');
}
console.log('PASS delayed tag, escape, rewind bound, simultaneous guard, switch, thaw and snapshot stalls');
