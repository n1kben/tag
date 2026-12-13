// End-to-end item effects in a small human-only room, with real body and server steps.
import assert from 'node:assert/strict';
import { Match } from '../src/server/match';
import { roofsForPlayers } from '../src/shared/map';
import { newBody, BTN_ACTION, BTN_JUMP, type Input } from '../src/shared/sim';
import { DEFAULT_LOADOUT, SLOT_BUTTONS, type Loadout } from '../src/shared/items';
import type { GameEvent } from '../src/shared/protocol';

const still = { mx:0, mz:0, b:0 };
const press = (b:number) => ({...still,b});
const [first,second,third] = SLOT_BUTTONS;

function setup(kit: Loadout = DEFAULT_LOADOUT) {
  const events: GameEvent[] = [];
  const roster = [1,2,3,4].map(id=>({id, name:'toy'+id, character: id, kit, bot:false, ready:true}));
  const m = new Match({ send(id,msg) { if (id===1 && msg.type==='ev') events.push(...msg.events); }, onMatchEnd() {} },
    roster, roofsForPlayers(4));
  m.startHalf(1);
  m.phase='chase';
  const [chaser,runner,other,ally]=m.players;
  chaser.body = newBody(m.map,0,-4.65);
  runner.body = newBody(m.map,0,-3);
  other.body = newBody(m.map,5,-3);
  ally.body = newBody(m.map,-3,-3);
  const tick = (run:Input=still, tag:Input=still) => {
    for (const p of m.players) m.pushInput(p.id, m.tick+1, p===runner ? run : p===chaser ? tag : still);
    m.step();
  };
  const wait = (ticks: number) => { for (let i=0; i<ticks; i++) tick(); };
  const quick = () => { tick(press(first)); wait(12); };
  return { m, events, chaser, runner, other, ally, tick, wait, quick };
}

// One tap as you cross sends Frost back through the door at the pursuer.
// A later drop stays at the exit, giving them time to turn away.
for (const delay of [0, 5]) {
  const {m, runner, chaser, tick, events} = setup();
  const d = m.map.routes.doors[0];
  runner.body = newBody(m.map, d.x, d.z + .05);
  chaser.body = newBody(m.map, d.x, d.z + 1.95);
  runner.body.vz = chaser.body.vz = -6;
  const run = {mx:0, mz:-1, b:0};
  for (let t = 0; t < delay + 13; t++) tick({ ...run, b:t === delay ? first : 0 }, run);
  assert.ok(runner.body.doorLock > 0 && !chaser.body.doorLock);
  const frost = events.find(e => e.k === 'det' && e.kind === 'frost');
  assert.ok(frost?.k === 'det');
  assert.ok(Math.abs(frost.x - (delay ? d.to.x : d.x)) < .01);
  assert.equal(chaser.frozen > 0, !delay);
}

// Exactly the same jump clears the gap if it isn't interrupted.
for (const freeze of [false,true]) {
  const {m,chaser,runner,tick,events}=setup();
  runner.body=newBody(m.map,3,-8.163);
  chaser.body=newBody(m.map,1.56,-8.99);
  chaser.body.vz=-6;
  // Place the confection on a timer, with the chaser lined up just as it pops.
  if (freeze) {
    m.items.use(runner,'frost',1);
    for(let i=0;i<6;i++) m.items.step();
  }
  for (let i=0;i<47;i++) tick(still,{mx:0,mz:-1,b:BTN_JUMP});
  if (freeze) {
    assert.ok(!chaser.alive && runner.score.drops===1, 'frozen jump leads to a credited fall');
    assert.ok(events.some(e=>e.k==='kill' && e.trick==='Ice drop'));
  } else assert.ok(chaser.alive && chaser.body.z < -11.5,'an uninterrupted jump reaches the next roof');
}

{
  const {runner, chaser, tick, events,quick, ally,m} = setup();
  ally.body = newBody(m.map,1,-3);
  quick();
  assert.ok(chaser.frozen > 1 && !ally.frozen && !runner.frozen);
  const time = chaser.frozen;
  m.items.use(runner,'frost',1);
  for (let i=0; i<12; i++) tick();
  assert.ok(chaser.frozen < time, 'a second freeze cannot extend the stun');
  tick(press(second));
  assert.ok(!chaser.frozen && chaser.body.vz < -16 && chaser.body.impulse > 0);
  assert.ok(ally.body.vx>0 && ally.body.vx < 6, 'a friend gets a smaller bump');
  const shatter = events.find(e => e.k === 'det' && e.combo === 'Shatter');
  assert.ok(shatter?.k === 'det');
  assert.deepEqual(shatter.shattered, [chaser.id], 'only the frozen chaser breaks into shards');
}

{
  const {runner,chaser,tick,quick,events} = setup(['bubble','gust','dash']);
  quick();
  assert.ok(chaser.body.vy>10);
  tick({mx:0,mz:-1,b:second});
  assert.ok(events.some(e=>e.k==='det' && e.combo==='Air combo'));
  assert.ok(chaser.body.vz < -12);
  tick({mx:1,mz:0,b:third});
  assert.equal(runner.body.vx,16);
}

for (const kind of ['pop','vortex','flash','syrup','fan','spark'] as const) {
  const {m, chaser, other, ally, quick, events,wait} = setup([kind,'dash','guard']);
  other.body = newBody(m.map,2,-4.65);
  ally.body = newBody(m.map,1.55,-3);
  quick();
  assert.ok(events.some(e=>e.k==='det' && e.kind===kind));
  if (kind==='pop') assert.ok(chaser.body.vz < -8);
  if (kind==='vortex') assert.ok(chaser.body.vz > 0);
  if (kind==='flash') assert.ok(chaser.blind > 1 && !ally.blind);
  if (kind==='spark') assert.ok(chaser.stun > other.stun && other.stun > 0 && !ally.stun);
  if (kind==='syrup') assert.ok(chaser.chilled > 0 && !ally.chilled);
  if (kind==='fan') assert.ok(Math.abs(chaser.body.vx)>6);
  wait(184);
  assert.equal(m.items.active.length,0);
}

for (const kind of ['spring','peel','mine','snare'] as const) {
  const {m, events, chaser, runner, tick,wait} = setup([kind,'dash','rush']);
  chaser.body = newBody(m.map,0,-3.93);
  tick(press(first));
  assert.equal(m.items.active.length,1);
  wait(7);
  assert.ok(!events.some(e=>e.k==='det'),'traps need a moment to arm');
  wait(1);
  assert.equal(m.items.active.length,0);
  assert.ok(events.some(e=>e.k==='det' && e.kind===kind));
  if (kind==='spring') assert.ok(chaser.body.vy>15);
  if (kind==='peel') assert.ok(chaser.body.impulse>14);
  if (kind==='mine') assert.ok(chaser.body.vz<-8);
  if (kind==='snare') assert.ok(chaser.frozen && !runner.frozen);
}

{
  const {chaser,runner,tick,events,wait} = setup(['guard','magnet','rush']);
  chaser.body.z=-3.841;
  tick(press(first));
  tick(still,press(BTN_ACTION));
  assert.ok(runner.alive && !runner.body.guard && chaser.body.vz < -12);
  assert.ok(events.some(e=>e.k==='det' && e.combo==='Parry'));
  wait(7); // give the reflected chaser room before reeling them back in
  const pushed = chaser.body.z;
  assert.ok(pushed < -5);
  tick(press(second));
  assert.ok(chaser.body.vz > 0 && chaser.body.z > pushed, 'magnet reverses the parry in midair');
  tick(press(third));
  assert.ok(runner.body.rush > 100);
}

{
  const {runner, chaser, tick, wait,events} = setup(['leap','dive','rush']);
  tick(press(BTN_JUMP));
  wait(5);
  tick(press(first));
  assert.ok(runner.body.vy>10 && !runner.body.grounded);
  wait(10);
  tick(press(second));
  assert.ok(runner.body.diving && runner.body.vy<0);
  wait(13);
  assert.ok(events.some(e=>e.k==='det' && e.kind==='dive' && e.hits.includes(chaser.id)));
  assert.ok(!runner.body.diving && chaser.body.vz<-8);
}
console.log('PASS Frost at takeoff, Shatter, Air combo, friendly splash, traps, fields, zap, parry and movement items');
