import { DEFAULT_LOADOUT } from '../src/shared/items';
// Binary snapshot codec: round-trips real match snapshots. Our own body must come back
// bit-exact (prediction replays from it); everyone else within the quantization; size small
// enough for one UDP packet. Run: npx tsx scripts/check-codec.ts
import { Match } from '../src/server/match';
import { roofsForPlayers } from '../src/shared/map';
import { encodeInputs, decodeInputs, encodeSnapshot, decodeSnapshot, UDP_BUDGET } from '../src/shared/wire';
import type { LobbyPlayer, Snapshot } from '../src/shared/protocol';

let failures = 0;
const fail = (msg: string) => { if (failures++ < 10) console.log('FAIL', msg); };
const packet = encodeInputs([{ seq: 1, mx: 0, mz: -1, b: 4, v: 42 }]);
for (let size = 0; size < packet.length; size++) {
  if (decodeInputs(packet.subarray(0, size)).length) fail('accepted a truncated input');
}
if (decodeInputs(packet)[0]?.v !== 42) fail('valid input lost');

for (const n of [2, 8, 19, 24]) {
  const roster: LobbyPlayer[] = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `p${i}`, character: i, kit: DEFAULT_LOADOUT, ready: true, bot: i >= (n >= 19 ? 4 : 1) }));
  const snaps: Snapshot[] = [];
  const m = new Match({ send(id, msg) { if (id === 1 && msg.type === 'snap') snaps.push(msg); }, onMatchEnd() {} }, roster, roofsForPlayers(n));
  m.startHalf(1);
  for (let t = 0; t < 60 * 60; t++) m.step();
  let maxBytes = 0;
  for (const s of snaps) {
    const bytes = encodeSnapshot(s);
    maxBytes = Math.max(maxBytes, bytes.length);
    const d = decodeSnapshot(bytes);
    if (d.matchId !== s.matchId || d.half !== s.half || d.tick !== s.tick || d.phase !== s.phase || d.ack !== s.ack || Math.abs(d.timeLeft - s.timeLeft) > 0.01) fail(`header ${s.tick}`);
    if (s.me) {
      for (const [k, v] of Object.entries(s.me)) {
        const got = (d.me as unknown as Record<string, unknown>)[k];
        const ok = typeof v === 'object' ? JSON.stringify(v) === JSON.stringify(got)
          : ['frozen', 'chilled', 'blind', 'respawn', 'stun'].includes(k) ? Math.abs((v as number) - (got as number)) < 1e-4
          : v === got;
        if (!ok) fail(`me.${k} ${String(v)} → ${String(got)} (tick ${s.tick})`);
      }
    }
    s.players.forEach((p, i) => {
      const q = d.players[i];
      const angle = Math.abs(Math.atan2(Math.sin(p.f - q.f), Math.cos(p.f - q.f)));
      if (q.id !== p.id || q.alive !== p.alive || q.role !== p.role || q.prot !== p.prot || q.item !== p.item || q.climbing !== p.climbing || q.windup !== p.windup || q.rush !== p.rush || q.guard !== p.guard) fail(`player ${p.id} flags`);
      if (Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y), Math.abs(q.z - p.z), Math.abs(q.vx - p.vx), Math.abs(q.vz - p.vz)) > 0.006 || angle > 0.02) fail(`player ${p.id} position/facing`);
      if (Math.abs(q.frozen - p.frozen) > 0.03 || Math.abs(q.stun - p.stun) > 0.03 || Math.abs(q.lunge - p.lunge) > 0.001) fail(`player ${p.id} timers`);
    });
    if (JSON.stringify(d.scores) !== JSON.stringify(s.scores) || JSON.stringify(d.planks) !== JSON.stringify(s.planks)) fail('scores/planks');
    if (d.projectiles.length !== s.projectiles.length || d.projectiles.some((pr, i) => {
      const o = s.projectiles[i];
      return pr.kind !== o.kind || pr.owner !== o.owner || pr.id !== o.id || pr.field !== o.field
        || Math.max(Math.abs(pr.x - o.x), Math.abs(pr.y - o.y), Math.abs(pr.z - o.z)) > .006;
    })) fail('projectiles');
  }
  const json = Math.max(...snaps.map(s => JSON.stringify(s).length));
  console.log(`${n} players: ${snaps.length} snapshots, binary max ${maxBytes}B (JSON ${json}B)`);
  if (maxBytes > UDP_BUDGET) fail(`${n} players: ${maxBytes}B doesn't fit one UDP packet (${UDP_BUDGET}B)`);
}
console.log(failures ? `${failures} FAILURE(S)` : 'ALL PASS');
process.exit(failures ? 1 : 0);
