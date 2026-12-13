// Predictable traversal, exit traps and moving floors use the real fixed-step sim.
import assert from 'node:assert/strict';
import { TICK_DT, TICK_RATE, RUN_SPEED } from '../src/shared/constants';
import { mapFor, roofsForPlayers } from '../src/shared/map';
import { DEFAULT_LOADOUT, advanceFlight, launch } from '../src/shared/items';
import { FAN_TICKS, deckPose } from '../src/shared/routes';
import { BTN_JUMP, stepBody, newBody, type Body, type Role } from '../src/shared/sim';
import { Match } from '../src/server/match';
import { ClientNet } from '../src/client/netcode';
import { encodeSnapshot, decodeSnapshot } from '../src/shared/wire';
import type { Snapshot } from '../src/shared/protocol';

const map = mapFor(roofsForPlayers(19));
function step(b: Body, mx = 0, mz = 0, buttons = 0, role: Role = 'runner', frozen = false) {
  return stepBody(map, b, { mx, mz, b: buttons }, { role, frozen, locked: false, chilled: false }, TICK_DT);
}
const near = (a: number, b: number, tolerance = .001) => assert.ok(Math.abs(a - b) <= tolerance, `${a} should be within ${tolerance} of ${b}`);
for (const size of [2, 6, 12, 16, 19, 24]) {
  const m = mapFor(roofsForPlayers(size));
  assert.ok(m.routes.decks.length >= 3 && m.routes.discs.length && m.routes.fans.length && m.routes.doors.length && m.routes.belts.length);
  for (const l of [...m.routes.fans, ...m.routes.doors, ...m.routes.belts]) {
    assert.equal(m.heightAt(l.x, l.z), 0);
    assert.equal(m.heightAt(l.to.x, l.to.z), 0);
  }
  for (const d of m.routes.doors) {
    for (const dx of [-1,0,1]) for (const dz of [-.8,.8]) assert.equal(m.heightAt(d.x + dx, d.z + dz), 0, 'doorway is clear on both sides');
  }
}
for (const role of ['runner','tagger'] as const) {
  for (const f of map.routes.fans) {
    const b = newBody(map, f.x, f.z);
    const walk = step(b, 0, 0, 0, role);
    assert.equal(walk.route, undefined);
    const ev = step(b, 0, 0, BTN_JUMP, role);
    assert.equal(ev.route, 'fan');
    for (let i = 1; i < FAN_TICKS + 4; i++) step(b, 0, 0, 0, role);
    assert.ok(b.grounded && b.y === 0, 'one tap clears the alley');
    near(b.x, f.to.x, 1);
    near(b.z, f.to.z, 1);
  }
  for (const d of map.routes.doors) for (const side of [-1,1]) {
    const b = newBody(map, d.x, d.z - side * .05);
    const centered = newBody(map, d.x, d.z);
    assert.equal(step(centered, 0, side, 0, role).route, 'door');
    b.vz = side * RUN_SPEED;
    const ev = step(b, 0, side, 0, role);
    assert.equal(ev.route, 'door');
    near(b.x, d.to.x);
    near(b.z, d.to.z + side * .6);
    near(b.vz, side * RUN_SPEED);
    const drop = launch(b, 1);
    for (let i = 0; i < 12; i++) advanceFlight(drop, map);
    near(drop.x, d.x);
    near(drop.z, d.z - side * .8);
    for (let i = 0; i < 16; i++) assert.notEqual(step(b, 0, -side, 0, role).route, 'door', 'no instant return');
  }
}
for (const deck of map.routes.decks) {
  const duration = Math.round(deck.period * TICK_RATE);
  const tick = deck.kind === 'drawer' ? Math.round((1.1 - deck.offset) * duration) : 0;
  const start = deckPose(deck, tick);
  const b = newBody(map, start.x, start.z, tick);
  assert.ok(!map.buildingAt(b.x,b.z));
  if (deck.kind === 'drawer') {
    assert.equal(start.warning, false);
    assert.ok(deckPose(deck, tick + duration * .33).warning);
    for (let i = 0; i < duration * .64; i++) step(b);
    assert.ok(b.y < -2, 'hesitate too long and the drawer drops you');
    assert.equal(map.heightAt(start.x, start.z, undefined, tick + duration), 0, 'the same route comes back');
  } else {
    if (deck.kind === 'ruler') { b.x += Math.sin(start.yaw) * .71; b.z += Math.cos(start.yaw) * .71; }
    for (let i = 0; i < duration; i++) {
      step(b);
      const p = deckPose(deck, i + 1);
      const offset = deck.kind === 'ruler' ? .71 : 0;
      near(b.x, p.x + Math.sin(p.yaw) * offset);
      near(b.z, p.z + Math.cos(p.yaw) * offset);
      assert.ok(b.grounded, 'rider stays on through a full cycle');
    }
  }
}
const belt = map.routes.belts[0];
const boost = newBody(map, belt.x, belt.to.z + .18);
boost.vz = -RUN_SPEED;
assert.equal(step(boost, 0, -1, BTN_JUMP).route, 'launch');
for (let i = 0; i < 22; i++) step(boost, 0, -1, BTN_JUMP);
assert.ok(boost.z < -13 && boost.vz < -10, 'the jump carries belt speed');
step(boost, 0, -1, BTN_JUMP, 'runner', true);
assert.equal(boost.vz, 0, 'Frost kills boosted momentum');
const vinyl = map.routes.discs[0];
const rider = newBody(map, vinyl.x, vinyl.z + 1.5);
for (let i = 0; i < 24; i++) step(rider);
near(Math.hypot(rider.x - vinyl.x, rider.z - vinyl.z), 1.5);
assert.ok(rider.x > vinyl.x + 1);
const launchOff = newBody(map, vinyl.x, vinyl.z + 1.5);
launchOff.vx = RUN_SPEED;
assert.ok(step(launchOff, 1, 0, BTN_JUMP).route === 'launch' && launchOff.vx > 9);

// Reconcile through an actual encoded door crossing. Neither camera should
// interpolate through thirty metres of unrelated rooftops.
const roster = [1,2].map(id => ({ id, character: 0, name: String(id), ready: true, bot: false, kit: DEFAULT_LOADOUT }));
const cn = new ClientNet(map);
cn.myId = 1;
let last!: Snapshot;
const m = new Match({ send(id, msg) { if (id === 1 && msg.type === 'snap') last = decodeSnapshot(encodeSnapshot(msg)); }, onMatchEnd() {} }, roster, map.roofIds);
m.startHalf(1);
m.phase = 'chase';
const door = map.routes.doors[0];
const person = m.players[0];
person.body = newBody(map, door.x, door.z + .26);
person.body.vz = -6;
const run = (seq: number) => {
  m.pushInput(1, seq, { mx: 0, mz: -1, b: 0 });
  m.step();
};
run(1); run(2);
cn.seq = 2;
cn.onSnapshot(last, 100);
const button = { mx: 0, mz: -1, b: 0 };
assert.equal(cn.predict(button)?.ev.route, 'door');
near(cn.drawPos(.01).x, door.to.x);
cn.predict(button);
run(3); run(4);
cn.onSnapshot(last, 133);
assert.equal(cn.stats.teleports, 0);
assert.ok(last.me!.doorLock > 0 && last.me!.tick === 4);
cn.renderTick = 3;
near(cn.interpolate().get(1)!.x, door.x);
cn.renderTick = 4;
near(cn.interpolate().get(1)!.x, door.to.x);
assert.ok(person.hist.every(p => p.t >= 3), 'a rewind never crosses the door');

// One late packet, then the rest of the missing inputs in a burst. The book
// carries the rider through the gap once, including a trap left underfoot.
const book = map.routes.decks.find(d => d.kind === 'book')!;
m.tick = Math.round(book.period * TICK_RATE / 4);
const start = deckPose(book, m.tick);
person.body = newBody(map, start.x, start.z, m.tick);
m.items.use(person, 'peel', 0);
m.items.step();
const idle = { mx: 0, mz: 0, b: 0 };
for (let i = 0; i < 7; i++) m.step();
m.pushInput(1, 5, idle);
m.step();
near(person.body.x, deckPose(book, m.tick).x);
for (let seq = 6; seq <= 13; seq++) m.pushInput(1, seq, idle);
m.step();
near(person.body.x, deckPose(book, m.tick).x);
assert.ok(person.body.grounded && person.body.tick === m.tick);
near(m.items.active[0].x, person.body.x);
console.log('PASS all seven routes, two-way portal throws, shared movement and UDP replay');
