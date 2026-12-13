// Can a runner bait a bot off a lip? Do the same chasers catch a camper?
import assert from 'node:assert/strict';
import { Match } from '../src/server/match';
import { TICK_RATE } from '../src/shared/constants';
import { DEFAULT_LOADOUT, SLOT_BUTTONS } from '../src/shared/items';
import { roofsForPlayers } from '../src/shared/map';
import type { GameEvent } from '../src/shared/protocol';
import { newBody } from '../src/shared/sim';

function chase(bots = 1) {
  const events: GameEvent[] = [];
  const roster = Array.from({ length: bots + 1 }, (_, i) => ({
    id: i + 1, name: 'toy' + i, character: 0, bot: i !== 0, ready: true, kit: DEFAULT_LOADOUT,
  }));
  const m = new Match({
    send(id, msg) { if (id === 1 && msg.type === 'ev') events.push(...msg.events); },
    onMatchEnd() {},
  }, roster, roofsForPlayers(roster.length));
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

console.log('PASS readable wind-up, sidestep, credited fake-out and climbing after a runner');
