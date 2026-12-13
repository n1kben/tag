import assert from 'node:assert/strict';
import { simulate } from './simulation';

const [humans=4,bots=15,seed=1337] = process.argv.slice(2).map(Number);
const { maxBytes, stats, standings } = simulate(humans,bots,seed);
console.log({ maxBytes });
for (const s of stats) {
  console.log({ ...s, idlePct:s.samples ? (s.idle/s.samples*100).toFixed(1) : null, underPressurePct:(s.engaged/s.friendSamples*100).toFixed(1) });
}
console.table(standings);
assert.ok(stats.every(s => s.tags > 0 && s.items > 0 && (!bots || s.stuck < s.samples * .08)));
assert.ok(maxBytes<=1100);
