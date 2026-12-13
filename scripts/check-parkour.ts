// Movement routes use the same arena and inputs as multiplayer.
import assert from 'node:assert/strict';
import { TICK_DT, RUN_SPEED } from '../src/shared/constants';
import { mapFor, roofsForPlayers } from '../src/shared/map';
import { newBody, BTN_JUMP, stepBody, type Body } from '../src/shared/sim';

const map = mapFor(roofsForPlayers(19));
const runner = { role: 'runner', frozen: false, chilled: false, locked: false } as const;
const move = (body: Body, mx: number, mz: number, jump = false) =>
  stepBody(map, body, { mx, mz, b: jump ? BTN_JUMP : 0 }, runner, TICK_DT);
const fort = map.ladders.find(l => l.top > 1 && l.x === -7.25)!;
const other = map.ladders.find(l => l.top > 1 && l.x === -12.25)!;
const approach = () => newBody(map, fort.x, fort.z + 0.6);

{
  const b = approach();
  for (let i = 0; i < 10; i++) move(b, 0, -1);
  assert.ok(b.climbing && b.y > 0 && b.y < fort.top);
  const height = b.y;
  for (let i = 0; i < 10; i++) move(b, 0, 0);
  assert.equal(b.y, height, 'hang after a fake climb');
  const ev = move(b, 1, 0, true);
  assert.ok(ev.jumped && !b.climbing && b.vx > 5 && b.vy > 8, 'spring sideways off a rung');
}

{
  const b = approach();
  for (let i = 0; i < 34; i++) move(b, 0, -1);
  assert.ok(b.grounded && b.y === fort.top, 'climb onto the fort');
  for (let i = 0; i < 10; i++) move(b, -1, 0);
  assert.ok(move(b, -1, 0, true).jumped);
  for (let i = 0; i < 36; i++) move(b, -1, 0, true);
  assert.ok(b.grounded && b.y === other.top && Math.abs(b.x - other.x) < 1.4, 'clear the alley between towers');
}

{
  const rescue = map.ladders.find(l => l.top === 0 && l.x === -1.6)!;
  const b = newBody(map, rescue.x, rescue.z + 0.45);
  Object.assign(b, { y: -2.35, grounded: false, vy: -11 });
  move(b, 0, -1);
  assert.ok(b.climbing && b.vy > 0, 'grab a low rung while falling');
  for (let i = 0; i < 30; i++) move(b, 0, 0);
  assert.ok(b.grounded && b.y === 0 && b.z < rescue.z, 'scramble back on the roof without camping below it');
}

{
  const { x, z } = map.drums[0];
  const b = newBody(map, x, z);
  move(b, 0, 0, true);
  let peak = 0;
  for (let i = 0; i < 60; i++) {
    move(b, 0, 0);
    peak = Math.max(b.y, peak);
  }
  assert.ok(peak > 3.5 && b.grounded, 'tap jump for a full bounce on a star drum');
}

{
  const b = newBody(map, 0, -3);
  b.vx = RUN_SPEED;
  move(b, 1, 0, true);
  for (let i = 0; i < 9; i++) move(b, -1, 0, true);
  assert.ok(!b.grounded && b.vx < 0, 'reverse a jump using a single keyboard axis');
}
console.log('PASS fake climb, jump between forts, ledge save, star drum and air reversal');
