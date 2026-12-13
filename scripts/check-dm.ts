// Match lifecycle, join/leave, timing and standings, with and without bots.
import assert from 'node:assert/strict';
import { Match } from '../src/server/match';
import { newBody, BTN_ACTION } from '../src/shared/sim';
import { compareScores, emptyScore, type GameEvent, type LobbyPlayer } from '../src/shared/protocol';
import { COUNTDOWN, HALF_TIME, RESPAWN_TIME, TICK_RATE, RESULT_TIME } from '../src/shared/constants';
import { roofsForPlayers } from '../src/shared/map';
import { DEFAULT_LOADOUT } from '../src/shared/items';
import { isRules } from '../src/shared/rules';

const player = (id: number, bot=false): LobbyPlayer => ({ id, name:'Friend '+id, character: id%8, bot, kit: DEFAULT_LOADOUT, ready: true });
const friends = [1,2,3,4].map(id => player(id));
const robots = Array.from({ length: 15 },(_,i) => player(i+5,true));
const events: GameEvent[] = [];
let results = 0;
const m = new Match({
  send(id,msg) { if (id === 1 && msg.type === 'ev') events.push(...msg.events); },
  onMatchEnd(rows) { assert.equal(rows.length, 4); results++; },
}, [...friends, ...robots], roofsForPlayers(19));

m.startHalf(1);
assert.ok(m.players.every(p => p.role === (p.bot ? 'runner' : 'tagger')));
const run = (n: number) => { for (let i=0; i<n; i++) m.step(); };
const spots = m.players.map(p => [p.body.x, p.body.z]);
run(TICK_RATE*COUNTDOWN-1);
assert.deepEqual(m.players.map(p => [p.body.x,p.body.z]),spots,'no one runs off during the countdown');
assert.equal(m.phase,'start');
run(1);
assert.equal(m.phase,'chase');
assert.equal(m.timeLeft, HALF_TIME);
assert.equal(m.standings().length,4,'only friends compete for survival');
const [friend,,,,bot] = m.players;
friend.body = newBody(m.map,0,-3);
bot.body = newBody(m.map,0,-2.16);
// The relocation is a fresh spawn. Old positions belong to the previous location.
bot.hist = [];
m.pushInput(1,1,{mx:0,mz:1,b:BTN_ACTION},m.tick);
m.step();
assert.equal(bot.alive,false,'a close tag counts');
assert.equal(friend.score.tags,1);
run(Math.ceil(RESPAWN_TIME*TICK_RATE)+1);
assert.ok(bot.alive && bot.prot > 0 && bot.role === 'runner' && friend.role === 'tagger');
m.timeLeft = 1/TICK_RATE;
m.step();
assert.equal(m.half,2);
assert.ok(m.players.every(p => p.alive && p.role === (p.bot ? 'tagger' : 'runner')));
assert.equal(friend.score.tags,1);
assert.ok(m.players.every(p => !p.body.cooldowns.some(Boolean)));
assert.equal(m.items.active.length,0);
const joiner = m.addPlayer(player(22));
assert.equal(joiner.role, 'runner');
run(TICK_RATE*COUNTDOWN);
assert.equal(joiner.alive,true);
m.removePlayer(joiner.id);
assert.equal(m.standings().length,4);
assert.equal(friend.score.total,1);
run(11);
assert.equal(friend.score.life,12);
assert.equal(friend.score.best,12);
Object.assign(friend.body,{y:-7,x:80,z:80,grounded:false});
m.pushInput(1,2,{mx:0,mz:0,b:0});
m.step();
assert.equal(friend.alive,false);
const total = friend.score.total;
run(Math.floor(.8*TICK_RATE));
assert.equal(friend.score.total,total,'dead time never counts');
run(Math.ceil(.4*TICK_RATE));
assert.equal(friend.alive, true);
assert.ok(friend.prot > 0);
assert.equal(friend.role, 'runner');
assert.ok(events.some(e => e.k === 'kill' && e.id === friend.id && e.runTicks === total));
assert.ok(friend.score.life < friend.score.total && friend.score.best >= 12);
assert.ok(events.some(e => e.k === 'spawn' && e.id===1));
m.timeLeft = 1/TICK_RATE;
m.step();
assert.equal(m.phase,'end');
run(TICK_RATE*RESULT_TIME);
assert.equal(results,1);

const scores = [
  {...emptyScore(1), best:500, total:580, tags:14},
  {...emptyScore(2), best:501, total:570},
  {...emptyScore(3), best:501, total:571},
  {...emptyScore(4), best:501, total:571, tags:1},
];
assert.deepEqual(scores.sort(compareScores).map(s => s.id),[4,3,2,1],'longest run, then total alive, then tags');
const duel = new Match({ send() {}, onMatchEnd() {} },friends,roofsForPlayers(4));
duel.startHalf(1);
assert.deepEqual(duel.players.map(p=>p.role),['tagger','runner','tagger','runner']);
duel.startHalf(2);
assert.deepEqual(duel.players.map(p=>p.role),['runner','tagger','runner','tagger']);
const rules = { first: 'runner', chase: 75, run: 120, difficulty: 'Hard' } as const;
assert.ok(isRules(rules));
for (const bad of [null, {}, { ...rules, run: -1 }, { ...rules, first: 'bot' }, { ...rules, chase: '90' },
  { ...rules, difficulty: 'Unknown' }, { ...rules, difficulty: undefined }]) assert.ok(!isRules(bad));
const flipped = new Match({ send() {}, onMatchEnd() {} }, [...friends, ...robots], roofsForPlayers(19), 2, rules);
flipped.startHalf(1);
assert.ok(flipped.players.every(p => p.bot ? p.brain?.difficulty === 'Hard' : !p.brain));
flipped.timeLeft = 1/TICK_RATE;
flipped.step();
assert.equal(flipped.timeLeft, 120);
assert.ok(flipped.players.every(p => p.role === (p.bot ? 'tagger' : 'runner')));
flipped.timeLeft = 1/TICK_RATE;
flipped.step();
flipped.timeLeft = 1/TICK_RATE;
flipped.step();
assert.equal(flipped.timeLeft, 75);
flipped.addPlayer(player(22));
assert.ok(flipped.players.every(p => p.role === (p.bot ? 'runner' : 'tagger')));
const friendsOnly = new Match({ send() {}, onMatchEnd() {} }, friends, roofsForPlayers(4), 3, rules);
friendsOnly.startHalf(1);
assert.deepEqual(friendsOnly.players.map(p => p.role), ['runner','tagger','runner','tagger']);
console.log('PASS 4 vs 15, one timed swap, quick respawns, late join, score and friend-only sides');
