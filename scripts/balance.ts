// Run e.g. tsx scripts/balance.ts 6 4 15 Hard for six full matches of 4 friends vs 15 bots.
import { simulate } from './simulation';
import { TICK_RATE } from '../src/shared/constants';
import { BOT_LEVELS } from '../src/shared/rules';

const [runs=5,humans=4,bots=15] = process.argv.slice(2,5).map(Number);
const difficulty = BOT_LEVELS.find(l => l === (process.argv[5] ?? 'Normal'));
if (!difficulty) throw Error('Expected Easy, Normal or Hard');
const rows = [];
for (let seed=1;seed<=runs;seed++) {
  const { maxBytes,stats,standings }=simulate(humans,bots,seed,difficulty);
  for (const [i,s] of stats.entries()) {
    rows.push({seed, friends: bots === 0 ? 'mixed ' + (i + 1) : i === 0 ? 'chase' : 'run', tags:s.tags, drops:s.drops,
      items:s.items, combos:s.perfect, climbs:s.climbs, falls:s.botFalls, inPack:s.fallsNearPack,
      byPlank:s.fallsAtPlank, stuckPct:s.samples ? +(s.stuck/s.samples*100).toFixed(2) : null,
      pressurePct: Math.round(s.engaged/s.friendSamples*100), lullSecs:s.longestLull/10,
      bestSecs:i ? +(standings[0].best/TICK_RATE).toFixed(1) : null, maxBytes });
  }
}
console.table(rows);
