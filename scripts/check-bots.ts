// Can a runner bait a bot off a lip? Do the same chasers catch a camper?
import assert from 'node:assert/strict';
import { Match } from '../src/server/match';
import { TICK_RATE } from '../src/shared/constants';
import { DEFAULT_LOADOUT, SLOT_BUTTONS } from '../src/shared/items';
import { mapFor, roofsForPlayers } from '../src/shared/map';
import type { GameEvent } from '../src/shared/protocol';
import { BTN_ACTION, BTN_JUMP, newBody, stepBody } from '../src/shared/sim';
import { BOT_LEVELS, DEFAULT_RULES, type BotLevel } from '../src/shared/rules';
import { FAN_TICKS } from '../src/shared/routes';
import { enter, openAt, readExit, shortcuts, traverse } from '../src/server/shortcuts';

function chase(bots = 1, difficulty: BotLevel = 'Normal') {
  const events: GameEvent[] = [];
  const roster = Array.from({ length: bots + 1 }, (_, i) => ({
    id: i + 1, name: 'toy' + i, character: 0, bot: i !== 0, ready: true, kit: DEFAULT_LOADOUT,
  }));
  const m = new Match({
    send(id, msg) { if (id === 1 && msg.type === 'ev') events.push(...msg.events); },
    onMatchEnd() {},
  }, roster, roofsForPlayers(roster.length), 1, { ...DEFAULT_RULES, difficulty });
  m.startHalf(2);
  m.phase = 'chase';
  m.timeLeft = 30;
  const [runner, bot] = m.players;
  const step = (mx = 0, b = 0) => {
    m.pushInput(runner.id, m.tick + 1, { mx, mz: 0, b });
    m.step();
  };
  return { m, runner, bot, step, events };
}

// Hold the same players in range. Compare the warning each level actually
// gives, then swap sides and check the runner's opportunity to combo.
const windups = BOT_LEVELS.map(level => {
  const {m, runner, bot} = chase(1, level);
  runner.body = newBody(m.map, 0, -1.8);
  bot.body = newBody(m.map, 0, -3);
  const decision = () => { m.tick++; return bot.brain!.think(m, bot).b; };
  assert.equal(decision(), 0);
  assert.ok(bot.brain!.winding);
  let ticks = 1;
  while (ticks < 60 && !(decision() & BTN_ACTION)) ticks++;
  assert.ok(ticks >= 15 && ticks < 60);
  bot.role = 'runner';
  runner.role = 'tagger';
  bot.brain!.reset();
  let first = 0;
  for (let t = 0; t < 200 && !first; t++) first = decision() & SLOT_BUTTONS[0];
  assert.ok(first, 'the runner uses Frost');
  bot.body.cooldowns[0] = 300;
  let combo = 0;
  for (let t = 0; t < 30; t++) combo |= decision() & SLOT_BUTTONS[1];
  assert.equal(!!combo, level !== 'Easy', 'only tougher bots immediately follow up with Gong');
  return ticks;
});
assert.ok(windups[0] > windups[1] && windups[1] > windups[2]);

// Easy runners take a beat to choose a new route after landing. The pause
// must end promptly and can't repeat while standing on the same roof.
{
  const {m, bot, runner} = chase(1, 'Easy');
  bot.role = 'runner';
  runner.role = 'tagger';
  const f = m.map.routes.fans[0];
  bot.body = newBody(m.map, f.x, f.z);
  runner.body = newBody(m.map, 0, -3);
  bot.brain!.think(m, bot);
  bot.body = newBody(m.map, f.to.x, f.to.z);
  m.tick += FAN_TICKS;
  const quiet = {mx: 0, mz: 0, b: 0};
  for (let i = 0; i < 15; i++, m.tick++) assert.deepEqual(bot.brain!.think(m, bot), quiet);
  m.tick += 6;
  assert.notDeepEqual(bot.brain!.think(m, bot), quiet, 'the breather ends within a third of a second');
}

// Sell a head-on chase, then brake. A hard runner has already chosen a side.
{
  const {m, runner, bot} = chase(1, 'Hard');
  bot.role = 'runner';
  runner.role = 'tagger';
  bot.body = newBody(m.map, 0, -3);
  runner.body = newBody(m.map, 0, -5);
  runner.body.vz = 6;
  const dodge = bot.brain!.think(m, bot);
  assert.ok(dodge.b & BTN_JUMP && Math.abs(dodge.mx) > .8);
  runner.body.vz = -6;
  for (let t = 0; t < 16; t++) {
    stepBody(m.map, bot.body, dodge, { role: 'runner', locked: false, frozen: false, chilled: false }, 1 / TICK_RATE);
    m.tick++;
    assert.deepEqual(bot.brain!.think(m, bot), dodge);
  }
  assert.ok(Math.abs(bot.body.x) > .9, 'the runner commits to the sidestep');
}

for (const dodge of [false, true]) {
  const { m, runner, bot, step, events } = chase();
  runner.body = newBody(m.map, -3.6, 3.45);
  bot.body = newBody(m.map, -3.6, 1.65);
  step();
  assert.ok(bot.brain?.winding, 'the bot signals the tag');
  for (let i = 0; i < 13; i++) step();
  assert.ok(bot.brain?.winding && runner.alive, 'the warning gives time to react');
  if (dodge) step(1, SLOT_BUTTONS[2]);
  for (let i = 0; i < 50 && runner.alive && bot.alive; i++) step();
  if (dodge) {
    assert.ok(runner.alive && !bot.alive, 'a late dash dodges the committed tag');
    assert.equal(runner.score.drops, 1);
    assert.ok(events.some(e => e.k === 'kill' && e.trick === 'Fake-out' && e.by === runner.id));
  } else {
    assert.ok(!runner.alive && bot.score.tags === 1, 'staying put gets you tagged');
  }
}

for (const hang of [0, .7, 1.15, 1.5, 1.8, 2]) {
  const { m, runner, bot, step } = chase();
  const ladder = m.map.ladders.find(l => l.x === -7.25)!;
  bot.body = newBody(m.map, -6.68, ladder.z + 2.45);
  runner.body = newBody(m.map, ladder.x, ladder.z - .56);
  if (hang) Object.assign(runner.body, { y: hang, z: ladder.z + .4, climbing: true, grounded: false });
  for (let i = 0; i < 5 * TICK_RATE && runner.alive; i++) step();
  assert.equal(bot.score.tags, 1, 'chaser reaches a runner camping ' + (hang ? 'on the ladder at ' + hang : 'on the lid'));
}

// A stomp should buy an escape, even when the head is exactly where the
// runner wanted to land. Holding still must not create a perpetual bounce.
{
  const {m, runner: chaser, bot, step, events} = chase();
  m.startHalf(1);
  m.phase = 'chase';
  chaser.body = newBody(m.map, 0, -6);
  bot.body = newBody(m.map, 0, -6);
  Object.assign(bot.body, { y: 1.03, grounded: false, vy: -4 });
  step();
  assert.ok(events.some(e => e.k === 'stomp'));
  for (let t = 0; t < 34; t++) step();
  assert.ok(Math.hypot(bot.body.x, bot.body.z + 6) > 1.5, 'steer away from the head on the rebound');
}

// An interceptor sees the approach from across the gap. It should still be
// running to the landing after the runner has turned away from the grille.
{
  const { m, runner, bot } = chase();
  const fan = m.map.routes.fans[0];
  runner.body = newBody(m.map, fan.x + 2.85, fan.z);
  runner.body.vx = -6;
  bot.body = newBody(m.map, fan.to.x, fan.to.z + 3);
  assert.equal(readExit(m.map, runner.body, 0)?.kind, 'fan');
  for (let t = 0; t < 19; t++) {
    if (t === 1) {
      runner.body.vx = 6;
      assert.equal(readExit(m.map, runner.body, t), undefined);
    }
    m.tick++;
    const move = bot.brain!.think(m, bot);
    assert.ok(move.mz < -.5, 'the chaser stays committed to the landing');
    stepBody(m.map, bot.body, move, { role: 'tagger', locked: false, frozen: false, chilled: false }, 1 / TICK_RATE);
  }
  assert.ok(bot.body.z < fan.to.z + 1.65, 'the fake bought space');
}

// Check every entrance at multiple points in its cycle, including moving
// books travelling both toward and away from the jumping bot.
const map = mapFor(roofsForPlayers(19));
for (const path of shortcuts(map)) {
  if (path.kind === 'belt') {
    const b = newBody(map, path.start.x + .5, path.start.z + Math.sign(path.end.z - path.start.z) * .9);
    const route = enter(path, b, 0);
    for (let i = 0; i < 90; i++) {
      const input = traverse(map, b, route, b.tick);
      if (!input) break;
      stepBody(map, b, input, { role: 'runner', locked: false, frozen: false, chilled: false }, 1 / TICK_RATE);
    }
    assert.equal(map.buildingAt(b.x, b.z), map.buildings[path.to], 'use a belt from the side');
  }
  let attempts = 0;
  for (let tick = 0; tick < 330; tick += 5) {
    if (!openAt(path, tick)) continue;
    attempts++;
    const b = newBody(map, path.start.x, path.start.z, tick);
    const route = enter(path, b, tick);
    for (let i = 0; i < 220; i++) {
      const input = traverse(map, b, route, b.tick);
      if (!input) break;
      stepBody(map, b, input, { role: 'runner', locked: false, frozen: false, chilled: false }, 1 / TICK_RATE);
    }
    assert.equal(map.buildingAt(b.x, b.z), map.buildings[path.to], `${path.kind} at tick ${tick}${JSON.stringify(b)}`);
    assert.ok(b.y >= -.1);
  }
  assert.ok(attempts, 'there is a playable window for ' + path.kind);
}
console.log('PASS tag wind-up, credited fake-out, climbing, fan bluff and timed shortcut steering');
