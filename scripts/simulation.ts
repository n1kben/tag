// A seeded match played with real inputs. No wall clock, sockets or renderer.
// These stand-ins are for repeatable tuning, not predictions of human scores.
import assert from 'node:assert/strict';
import { Brain, BOT_KITS } from '../src/server/bots';
import { Match } from '../src/server/match';
import { roofsForPlayers } from '../src/shared/map';
import { encodeSnapshot } from '../src/shared/wire';
import { HALF_TIME, TICK_RATE, COUNTDOWN, RESULT_TIME } from '../src/shared/constants';
import { DEFAULT_RULES, type BotLevel } from '../src/shared/rules';

export function simulate(humans: number, bots: number, seed: number, difficulty: BotLevel = 'Normal') {
  const rand = Math.random;
  Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const roster = Array.from({ length: humans + bots }, (_, i) => ({
    id: i+1, name: 'p'+(i+1), character: i%8, ready: true, bot: i>=humans, kit: BOT_KITS[i% BOT_KITS.length],
  }));
  let ended = false, maxBytes = 0;
  const stats = [1,2].map(() => ({
    tags:0, drops:0, botFalls:0, items:0, climbs:0, hops:0, fallsNearPack:0, fallsAtPlank:0,
    idle:0, stuck:0, samples:0, engaged:0, friendSamples:0, longestLull:0, perfect:0,
  }));
  const trails = roster.map(() => [] as {x:number; z:number; y:number; near:boolean}[]);
  const lulls = roster.map(()=>0);
  const m = new Match({
    send(id,msg) {
      if (id !== 1) return;
      if (msg.type === 'snap') maxBytes=Math.max(maxBytes,encodeSnapshot(msg).length);
      if (msg.type !== 'ev') return;
      const s=stats[m.half-1];
      for (const e of msg.events) {
        if (e.k==='kill') {
          if (e.cause==='stab') s.tags++;
          else if (e.id>humans && !e.by) {
            s.botFalls++;
            if (trails[e.id-1].slice(-10).some(p=>p.near)) s.fallsNearPack++;
            if (m.map.bridges.some(b=>e.x>b.x0-.5 && e.x<b.x1+.5 && e.z>b.z0-.5 && e.z<b.z1+.5)) s.fallsAtPlank++;
            if (process.env.TRACE_FALLS) console.log('fall',e.id,m.tick,trails[e.id-1].slice(-16).map(p=>[p.x,p.z,p.y].map(n=>n.toFixed(1)).join(',')).join(' '));
          }
          if (e.trick) s.drops++;
          trails[e.id-1]=[];
        }
        if (e.k==='det') {
          s.items++;
          if (e.combo) s.perfect++;
        }
      }
    },
    onMatchEnd() { ended=true; },
  },roster,roofsForPlayers(roster.length),1,{ ...DEFAULT_RULES, difficulty });
  m.startHalf(1);
  const clients=m.players.slice(0,humans).map(p=>({p,brain:new Brain()}));
  const duration=((HALF_TIME+COUNTDOWN)*2+RESULT_TIME)*TICK_RATE;
  try {
    for(let t=0;!ended && t<=duration;t++) {
      for (const c of clients) {
        if (c.p.alive) m.pushInput(c.p.id,t+1,c.brain.think(m,c.p),t);
        else c.brain.reset();
      }
      m.step();
      if (m.phase!=='chase' || t%6) continue;
      const s=stats[m.half-1];
      for (const p of m.players) {
        const {x,y,z,vx,vy,vz}=p.body;
        assert.ok(Number.isFinite(x+y+z),'finite position');
        const i=p.id-1;
        if (!p.alive) { lulls[i]=0; continue; }
        if (!p.bot) {
          s.friendSamples++;
          if (m.players.some(q=>q.alive && q.role!==p.role && Math.hypot(x-q.body.x,z-q.body.z)<6)) {
            s.engaged++; lulls[i]=0;
          } else s.longestLull=Math.max(s.longestLull,++lulls[i]);
          continue;
        }
        const trail=trails[i];
        if (p.stun || p.frozen || p.blind) { trail.length=0; continue; }
        const near=m.players.some(q=>q!==p && q.alive && Math.hypot(q.body.x-x,q.body.z-z)<1.5);
        if (p.body.climbing && !trail.at(-1)?.y) s.climbs++;
        if (p.body.hop>1) s.hops++;
        trail.push({x,y,z,near});
        if (trail.length>20) trail.shift();
        if (trail.length===20 && !trail.some(q=>Math.hypot(q.x-x,q.y-y,q.z-z)>1.4)) s.stuck++;
        s.samples++;
        if (Math.hypot(vx,vy,vz)<.1) s.idle++;
      }
    }
    assert.ok(ended && m.tick===duration,'both timed halves and results complete');
    return { maxBytes, stats, standings:m.standings() };
  } finally { Math.random=rand; }
}
