// One deathmatch. Humans play together against bots and switch at halftime.
// In friend-only rooms the two sides are assigned once in join order.
import {
  TICK_DT, TICK_RATE, SNAPSHOT_EVERY, PLAYER_RADIUS, SAFE_FALL_SPEED, FATAL_FALL_SPEED, KILL_Y, MAX_HP,
  STAB_RANGE, STAB_ARC_COS, STAB_DAMAGE, STAB_HEIGHT, UNLAG_MAX_TICKS, UNLAG_NOW_SLACK,
  COUNTDOWN, RESULT_TIME, RESPAWN_TIME, SPAWN_PROTECTION, STOMP_STUN, PLANK_CRACK_TIME, PLANK_FIX_TIME,
} from '../shared/constants';
import { CREW_SPAWNS, FULL_MAP, mapFor, type GameMap } from '../shared/map';
import { newBody, stepBody, copyBody, type Body, type Dyn, type Input, type Role, type Status } from '../shared/sim';
import { CHARGE_TICKS, DEFAULT_LOADOUT, type Loadout } from '../shared/items';
import {
  compareScores, emptyScore, type GameEvent, type Half, type KillCause, type LobbyPlayer,
  type NetPlayer, type Phase, type Score, type ServerMessage, type Snapshot, type Standing, type Trick,
} from '../shared/protocol';
import { Brain } from './bots';
import { DEFAULT_RULES, halfTime, opposite } from '../shared/rules';
import { fanAt, floorMotion } from '../shared/routes';
import { ItemSystem, credit, reflect } from './items';

const INPUT_BANK = 60; // ticks of input a player can catch up on after a stall (1s)
const STALL_TICKS = 15; // no input this long (250ms): carry on without them (gravity, planks)

export interface MatchHost {
  send(playerId: number, msg: ServerMessage): void;
  onMatchEnd(standings: Standing[]): void;
}

export interface MPlayer {
  id: number;
  name: string;
  character: number;
  bot: boolean;
  connected: boolean;
  body: Body;
  input: Input;
  queue: { seq: number; input: Input; v?: number }[];
  viewTick: number; // tick the client was showing others at for the input being run
  lastSeq: number; // newest input seq queued (inputs can arrive more than once over UDP)
  hist: { t: number; x: number; y: number; z: number; alive: boolean }[]; // recent positions, for rewinds
  ack: number;
  credit: number; // inputs this player may still run: +1 per tick, banked up to INPUT_BANK
  waitT: number; // ticks since an input last arrived
  owed: number; // ticks we ran without them (a long stall); that many late inputs get skipped
  net: { dropped: number; waited: number }; // input trouble so far (net bench / netgraph)
  role: Role;
  hp: number;
  alive: boolean;
  frozen: number;
  chilled: number;
  blind: number;
  kit: Loadout;
  initialRole: Role;
  resist: number;
  stabPending: boolean;
  shovedBy: number;
  shovedT: number;
  trick?: Trick;
  respawnT: number;
  prot: number;
  stun: number;
  score: Score;
  chain: number;
  lastDrop: number;
  brain: Brain | null;
}

type Plank = { state: 0 | 1 | 2; t: number; starter: number };

export class Match {
  players: MPlayer[] = [];
  phase: Phase = 'start';
  timeLeft = COUNTDOWN;
  half: Half = 1;
  tick = 0;
  private planks: Plank[] = [];
  broken = new Set<number>();
  readonly items = new ItemSystem(this);
  private events: GameEvent[] = [];
  private interval: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  private acc = 0;
  readonly map: GameMap;
  private readonly vsBots: boolean;
  private started = false;

  constructor(private host: MatchHost, roster: LobbyPlayer[], roofs?: number[], readonly matchId = 1, readonly rules = DEFAULT_RULES) {
    this.map = roofs ? mapFor(roofs) : FULL_MAP;
    this.vsBots = roster.some(p => p.bot) && roster.some(p => !p.bot);
    for (const p of roster) this.addPlayer(p);
  }

  private enemies(a: MPlayer, b: MPlayer): boolean {
    return a.role !== b.role;
  }

  addPlayer(p: LobbyPlayer): MPlayer {
    const first = this.rules.first;
    const home = this.players.filter(q => q.initialRole === first).length;
    const initialRole = (this.vsBots ? !p.bot : home * 2 <= this.players.length) ? first : opposite(first);
    const mp: MPlayer = {
      id: p.id, name: p.name, character: p.character, bot: p.bot, connected: true,
      body: newBody(this.map, 0, 0), input: { mx: 0, mz: 0, b: 0 }, queue: [], viewTick: 0, lastSeq: 0,
      hist: [], ack: 0, credit: 0, waitT: 0, owed: 0, net: { dropped: 0, waited: 0 },
      initialRole, role: this.half === 1 ? initialRole : opposite(initialRole), kit: p.kit ?? DEFAULT_LOADOUT,
      hp: MAX_HP, alive: false, frozen: 0, chilled: 0, blind: 0, resist: 0,
      stabPending: false, shovedBy: 0, shovedT: 0, respawnT: this.started ? 0.25 : 0, prot: 0, stun: 0,
      score: emptyScore(p.id), chain: 0, lastDrop: -Infinity, brain: p.bot ? new Brain(this.rules.difficulty) : null,
    };
    this.players.push(mp);
    return mp;
  }

  removePlayer(id: number): void {
    this.players = this.players.filter(p => p.id !== id);
    this.items.active = this.items.active.filter(i => i.owner !== id);
  }

  start(): void {
    this.startHalf(1);
    this.last = performance.now();
    this.interval = setInterval(() => this.frame(), 4);
  }

  stop(): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  pushInput(id: number, seq: number, input: Input, v?: number): void {
    const p = this.players.find(q => q.id === id);
    if (!p || !Number.isSafeInteger(seq) || seq <= p.lastSeq || seq > 0xffffffff) return; // old, or a redundant copy
    p.lastSeq = seq;
    if (p.queue.length === INPUT_BANK * 2) { p.ack = p.queue.shift()!.seq; p.net.dropped++; }
    p.queue.push({ seq, input, v });
  }

  private frame(): void {
    const now = performance.now();
    this.acc += Math.min(250, now - this.last);
    this.last = now;
    while (this.acc >= TICK_DT * 1000) {
      this.acc -= TICK_DT * 1000;
      this.step();
      if (!this.interval) break;
    }
  }

  emit(e: GameEvent): void {
    this.events.push(e);
  }

  startHalf(half: Half): void {
    this.half = half;
    this.started = true;
    this.phase = 'start';
    this.timeLeft = COUNTDOWN;
    this.events = [];
    this.items.active = [];
    this.planks = this.map.bridges.map(() => ({ state: 0, t: 0, starter: 0 }));
    this.broken.clear();
    for (const p of this.players) {
      p.alive = false;
      p.role = half === 1 ? p.initialRole : opposite(p.initialRole);
      p.queue = [];
      p.ack = p.lastSeq;
      p.credit = p.owed = p.waitT = 0;
    }
    // Friends fan out across the central roof, bots arrive from different streets.
    for (const p of this.players.filter(p => !p.bot)) this.spawn(p, false);
    for (const p of this.players.filter(p => p.bot)) this.spawn(p, false);
  }

  private spawn(p: MPlayer, announce: boolean): void {
    const others = this.players.filter(q => q.alive && q !== p);
    const roofs = !announce && !p.bot && this.vsBots
      ? this.map.buildings.filter(b => b.style === 'plaza') : this.map.buildings;
    const crew = !announce && !p.bot && this.vsBots && roofs.length
      ? CREW_SPAWNS[others.filter(q => !q.bot).length] : undefined;
    let [x, z] = crew ?? [0, -3];
    let best = -Infinity;
    for (let i = 0; !crew && i < 48; i++) {
      const b = roofs[Math.floor(Math.random() * roofs.length)];
      const px = b.x0 + 1 + Math.random() * (b.x1 - b.x0 - 2);
      const pz = b.z0 + 1 + Math.random() * (b.z1 - b.z0 - 2);
      const routes = this.map.routes;
      if (this.map.drumAt(px,pz) || fanAt(routes.fans, px, pz) || floorMotion(routes, px, pz)) continue;
      if (routes.doors.some(d => Math.hypot(d.x - px, d.z - pz) < 1.65)) continue;
      if (this.map.props.some(pr => Math.abs(pr.x - px) < pr.w / 2 + 0.6 && Math.abs(pr.z - pz) < pr.d / 2 + 0.6)) continue;
      let nearest = 20, rival = 25;
      for (const q of others) {
        const d = Math.hypot(q.body.x - px, q.body.z - pz);
        nearest = Math.min(nearest, d);
        if (this.enemies(p, q)) rival = Math.min(rival, d);
      }
      // A moment to breathe, then straight back into the chase.
      const desired = !announce && p.bot ? 6.5 + (p.id % 4) * 2.4 : 8;
      const fit = Math.min(5.2, nearest) - Math.abs(rival - desired) * .68 - Math.max(0, 4.8 - rival) * 2;
      if (fit > best) { best = fit; x = px; z = pz; }
    }
    p.body = newBody(this.map, x, z, this.tick);
    p.body.facing = crew ? -x * .27 : Math.atan2(-x, -3 - z);
    p.alive = true;
    p.hp = MAX_HP;
    p.stabPending = false;
    p.frozen = p.chilled = p.blind = p.stun = p.resist = p.shovedT = p.respawnT = 0;
    p.score.life = p.chain = 0;
    p.hist = [];
    p.prot = announce ? SPAWN_PROTECTION : 0;
    p.brain?.reset();
    if (announce) this.emit({ k: 'spawn', id: p.id, x, y: p.body.y, z });
  }

  standings(): Standing[] {
    return this.players.filter(p => !p.bot)
      .map(p => ({ ...p.score, name: p.name, character: p.character }))
      .sort(compareScores);
  }

  step(): void {
    this.tick++;
    this.timeLeft -= TICK_DT;
    if (this.timeLeft < 1e-7) {
      if (this.phase === 'start') {
        this.phase = 'chase';
        this.timeLeft = halfTime(this.rules, this.half);
      } else if (this.phase === 'chase') {
        if (this.half === 1) this.startHalf(2);
        else { this.phase = 'end'; this.timeLeft = RESULT_TIME; this.items.active = []; }
      } else {
        this.stop();
        const standings = this.standings();
        this.broadcast({ type: 'match_end', standings });
        this.host.onMatchEnd(standings);
        return;
      }
    }

    // Resolve runner inputs first, independent of join order. A last-tick
    // parry, stomp, or shove should beat the incoming tag on that tick.
    for (const p of this.players) if (p.role === 'runner') this.stepPlayer(p);
    for (const p of this.players) if (p.role === 'tagger') this.stepPlayer(p);
    for (const p of this.players) {
      p.hist.push({ t: this.tick, x: p.body.x, y: p.body.y, z: p.body.z, alive: p.alive });
      if (p.hist.length > UNLAG_MAX_TICKS + 4) p.hist.shift();
      if (this.phase === 'chase' && p.role === 'runner' && p.alive) {
        p.score.total++;
        p.score.best = Math.max(p.score.best, ++p.score.life);
      }
    }
    if (this.phase !== 'end') {
      this.stepPlanks();
      this.items.step();
    }
    if (this.events.length) {
      this.broadcast({ type: 'ev', half: this.half, tick: this.tick, events: this.events });
      this.events = [];
    }
    if (this.tick % SNAPSHOT_EVERY === 0) this.sendSnapshots();
  }

  private status(p: MPlayer): Status {
    return {
      role: p.role, kit: p.kit,
      frozen: p.frozen > 0 || p.stun > 0, // frozen solid, or dizzy from a stomp
      chilled: p.chilled > 0,
      locked: !p.alive || this.phase !== 'chase',
    };
  }

  private stepPlayer(p: MPlayer): void {
    p.frozen = Math.max(0, p.frozen - TICK_DT);
    p.chilled = Math.max(0, p.chilled - TICK_DT);
    p.blind = Math.max(0, p.blind - TICK_DT);
    p.shovedT = Math.max(0, p.shovedT - TICK_DT);
    p.prot = Math.max(0, p.prot - TICK_DT);
    p.stun = Math.max(0, p.stun - TICK_DT);
    p.resist = Math.max(0, p.resist - TICK_DT);
    if (!p.alive && p.respawnT > 0 && this.phase !== 'end' && (p.respawnT -= TICK_DT) <= 0) this.spawn(p, true);
    if (!p.alive || this.phase === 'end') {
      // Freeze the scene on the round result; the client doesn't step either, so just ack
      for (const q of p.queue) p.ack = q.seq;
      p.queue = [];
      return;
    }

    if (p.bot) { p.viewTick = this.tick; this.runInput(p, p.brain!.think(this, p)); return; }
    // Humans: run every input that arrived, in order, each exactly once, so the client's
    // prediction (which ran the same inputs) agrees. Nothing arrived: wait, don't guess.
    // Late inputs bank credit, so a burst after a network stall is caught up at once, but
    // a client can't run faster than real time for more than INPUT_BANK ticks.
    p.credit = Math.min(INPUT_BANK, p.credit + 1);
    if (p.queue.length && p.owed > 0) {
      // Input again after a stall we stood in for. A backlog that piled up during it is late
      // for the ticks we already ran: skip that many of the oldest, but never the newest (a
      // client that simply wasn't sending, like a background tab, has no backlog to skip)
      // Keep button taps through a slow frame. Dropping already-simulated movement
      // mustn't eat a single-frame throw, jump or tag at the front of the batch.
      let taps = 0;
      for (let k = Math.min(p.owed, p.queue.length - 1); k > 0; k--) {
        const skipped = p.queue.shift()!;
        p.ack = skipped.seq;
        p.net.dropped++;
        taps |= skipped.input.b;
      }
      if (taps) {
        const next = p.queue[0];
        next.input = { ...next.input, b: next.input.b | taps };
      }
      p.owed = 0;
    }
    if (!p.queue.length) {
      p.net.waited++;
      // A long stall (or a backgrounded tab): don't let them hang in the air or on a broken
      // plank; stand still for them (and skip a backlog of that size when it turns up, above)
      if (++p.waitT > STALL_TICKS && p.credit >= 1) {
        p.credit--;
        p.owed = Math.min(INPUT_BANK, p.owed + 1);
        this.runInput(p, { mx: 0, mz: 0, b: 0, miss: p.input.miss });
      }
      return;
    }
    p.waitT = 0;
    while (p.queue.length && p.credit >= 1 && p.alive) {
      const next = p.queue.shift()!;
      p.credit--;
      p.ack = next.seq;
      p.input = next.input;
      p.viewTick = next.v ?? this.tick;
      this.runInput(p, next.input);
    }
  }

  /** One input's worth of movement and actions (one 60Hz client tick). */
  private runInput(p: MPlayer, input: Input): void {
    const st = this.status(p);
    const ev = stepBody(this.map, p.body, input, st, TICK_DT, this.dynFor(p));
    if (ev.route === 'door') p.hist = [];
    if (ev.route) this.emit({ k: 'route', toy: ev.route, by: p.id, x: p.body.x, y: p.body.y, z: p.body.z });
    if (ev.stomped !== null) this.stomp(p, ev.stomped);
    if (ev.bouncedOff !== null) credit(p, ev.bouncedOff, 'Edge block');
    if (ev.lunged || ev.used.length) p.prot = 0;
    for (const use of ev.used) this.items.use(p, use.kind, use.held);

    if (ev.lunged) {
      p.stabPending = true;
      this.events.push({ k: 'stab', by: p.id });
    }
    if (p.stabPending && !st.frozen && !st.locked && !p.body.impulse) {
      if (p.body.lunge > 0) {
        if (!input.miss) this.tryStab(p);
      } else {
        p.stabPending = false;
        // A bot that followed a sidestep into a gap just missed its tag.
        // Give the bait credit only until the bot recovers or lands.
        if (p.brain?.tagTarget && !p.shovedT && !p.body.grounded && !p.body.climbing
          && !Number.isFinite(this.map.heightAt(p.body.x, p.body.z, this.broken, p.body.tick))) {
          credit(p, p.brain.tagTarget, 'Fake-out');
        }
      }
    }
    if (p.trick === 'Fake-out' && (p.body.grounded || p.body.climbing)) p.shovedT = 0;

    // Fall damage on big drops
    if (ev.landed > SAFE_FALL_SPEED) {
      const dmg = ((ev.landed - SAFE_FALL_SPEED) / (FATAL_FALL_SPEED - SAFE_FALL_SPEED)) * MAX_HP;
      this.damage(p, dmg, this.shover(p), 'fall', 0, 0);
    }
    if (p.alive && p.body.y < KILL_Y) this.kill(p, this.shover(p), 'void', 0, 0);
  }

  /** Whoever knocked this player around in the last few seconds gets credit for their fall. */
  private shover(p: MPlayer): MPlayer | null {
    if (p.shovedT <= 0) return null;
    return this.players.find(q => q.id === p.shovedBy && this.enemies(q, p)) ?? null;
  }

  /** Position at a fractional view tick, bounded by the rewind window. */
  private rewound(t: MPlayer, v: number): { x: number; y: number; z: number } | null {
    v = Math.max(this.tick - UNLAG_MAX_TICKS, Math.min(this.tick, v));
    const h = t.hist;
    if (v >= this.tick || !h.length) return t.alive ? t.body : null;
    // A view from a previous life or the other side of a door can't hit this one.
    if (v < h[0].t) return null;
    for (let i = h.length; i > 0; i--) {
      const a = h[i - 1];
      if (a.t > v) continue;
      const b = h[i] ?? { t: this.tick, x: t.body.x, y: t.body.y, z: t.body.z, alive: t.alive };
      if (!a.alive || !b.alive) return null;
      const k = b.t > a.t ? Math.min(1, (v - a.t) / (b.t - a.t)) : 1;
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
    }
    return t.alive ? t.body : null;
  }

  private tryStab(p: MPlayer): void {
    const fx = Math.sin(p.body.facing), fz = Math.cos(p.body.facing);
    let target: MPlayer | undefined;
    let closest = Infinity;
    for (const t of this.players) {
      if (!t.alive || !this.enemies(p, t) || t.prot > 0) continue; // spawn protection: no hit, no knockback
      // Lag compensation: judge the slash against where the attacker saw the target...
      const at = p.bot ? t.body : this.rewound(t, p.viewTick);
      if (!at) continue;
      const dx = at.x - p.body.x, dz = at.z - p.body.z;
      const d = Math.hypot(dx, dz);
      if (d >= closest || d > STAB_RANGE + PLAYER_RADIUS * 2 || Math.abs(at.y - p.body.y) > 1.2) continue;
      if (d > 0.3 && (dx * fx + dz * fz) / d < STAB_ARC_COS) continue;
      // ...but someone who has really got away (on the server, now) can't be reached back in time
      if (Math.hypot(t.body.x - p.body.x, t.body.z - p.body.z) > STAB_RANGE + PLAYER_RADIUS * 2 + UNLAG_NOW_SLACK) continue;
      if (Math.abs(t.body.y - p.body.y) > 1.2 + UNLAG_NOW_SLACK) continue;
      // Both the on-screen and present-day sight lines must be open.
      if (!this.map.lineOfSight(p.body.x, p.body.y + STAB_HEIGHT, p.body.z, at.x, at.y + STAB_HEIGHT, at.z, this.broken)) continue;
      if (!this.map.lineOfSight(p.body.x, p.body.y + STAB_HEIGHT, p.body.z, t.body.x, t.body.y + STAB_HEIGHT, t.body.z, this.broken)) continue;
      target = t;
      closest = d;
    }
    if (!target) return;
    p.stabPending = false;
    if (target.body.guard > 0) {
      reflect(target, p);
      this.emit({ k: 'det', kind: 'guard', by: target.id, hits: [p.id], combo: 'Parry',
        x: target.body.x, y: target.body.y + 0.6, z: target.body.z });
    } else this.damage(target, STAB_DAMAGE, p, 'stab', fx, fz);
  }

  private damage(t: MPlayer, dmg: number, by: MPlayer | null, cause: Exclude<KillCause, 'void'>, dx: number, dz: number): void {
    if (!t.alive || t.prot > 0) return;
    t.hp -= dmg;
    if (t.hp <= 0) this.kill(t, by, cause, dx, dz);
    else this.events.push({ k: 'hurt', id: t.id, hp: Math.round(t.hp), cause });
  }

  private kill(t: MPlayer, by: MPlayer | null, cause: KillCause, dx: number, dz: number): void {
    t.alive = false;
    t.hp = 0;
    t.stabPending = false;
    t.body.aimSlot = -1;
    t.respawnT = RESPAWN_TIME;
    let chain = 0;
    if (by && this.enemies(by, t)) {
      if (by.role === 'tagger') by.score.tags++;
      else {
        by.score.drops++;
        by.chain = this.tick - by.lastDrop <= 3 * TICK_RATE ? by.chain + 1 : 1;
        by.lastDrop = this.tick;
        chain = by.chain;
        by.score.combo = Math.max(by.score.combo, chain);
      }
    }
    this.emit({
      k: 'kill', id: t.id, by: by?.id ?? null, cause, chain,
      runTicks: !t.bot && t.role === 'runner' ? t.score.life : undefined,
      trick: by?.role === 'runner' ? t.trick : undefined,
      x: t.body.x, y: t.body.y, z: t.body.z, dx, dz,
    });
  }

  /** Other living players as solid bodies for this player's physics step (plus collapsed planks). */
  private dynFor(p: MPlayer): Dyn {
    return {
      // Spread bunched inputs over the missing server ticks. A late packet
      // can spend banked movement credit but can't rewind a moving floor.
      tick: Math.max(p.body.tick, this.tick - Math.min(p.credit, p.queue.length)),
      bodies: this.players.filter(q => q !== p && q.alive).map(q => ({ id: q.id, x: q.body.x, y: q.body.y, z: q.body.z, role: q.role })),
      broken: this.broken,
    };
  }

  /** Landing on an enemy's head: they're dizzy for a moment (the stomper already bounced in the sim). */
  private stomp(by: MPlayer, id: number): void {
    const v = this.players.find(q => q.id === id);
    if (!v || !v.alive || v.prot > 0 || !this.enemies(by, v)) return;
    if (v.resist > 0) return;
    v.stun = STOMP_STUN;
    v.resist = STOMP_STUN + 0.6;
    v.stabPending = false;
    credit(v, by.id, 'Stomp');
    this.events.push({ k: 'stomp', by: by.id, id, x: v.body.x, y: v.body.y + 1, z: v.body.z });
  }

  /** Weak planks crack under a player over the gap, collapse, then get rebuilt once clear. */
  private stepPlanks(): void {
    this.planks.forEach((pl, i) => {
      const br = this.map.bridges[i];
      const on = this.players.filter(p => p.alive && p.body.grounded && Math.abs(p.body.y - br.h) < 0.05
        && p.body.x >= br.x0 && p.body.x <= br.x1 && p.body.z >= br.z0 && p.body.z <= br.z1);
      if (pl.state === 0) {
        // Only weight over the gap counts (the plank ends rest on the roofs)
        const without = new Set(this.broken).add(i);
        const starter = on.find(p => this.map.heightAt(p.body.x, p.body.z, without) < br.h - 0.01);
        if (starter) { pl.state = 1; pl.t = PLANK_CRACK_TIME; pl.starter = starter.id; }
      } else if (pl.state === 1) {
        if ((pl.t -= TICK_DT) <= 0) {
          pl.state = 2; pl.t = PLANK_FIX_TIME;
          this.broken.add(i);
          for (const p of on) if (p.id !== pl.starter) credit(p, pl.starter, 'Plank bait');
        }
      } else if ((pl.t -= TICK_DT) <= 0 && on.length === 0) {
        pl.state = 0;
        this.broken.delete(i);
      }
    });
  }

  private netPlayer(p: MPlayer): NetPlayer {
    const b = p.body;
    return {
      id: p.id, x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, f: b.facing,
      hp: Math.round(p.hp), alive: p.alive, role: p.role, frozen: p.frozen, chilled: p.chilled,
      lunge: b.lunge, aiming: b.aimTicks / CHARGE_TICKS, item: p.kit[b.aimSlot] ?? null,
      prot: p.prot > 0, guard: b.guard > 0, rush: !!(b.rush || b.impulse || b.wind || b.coast || b.hop > 1), windup: p.brain?.winding ?? false,
      climbing: b.climbing, stun: p.stun,
    };
  }

  private sendSnapshots(): void {
    const players = this.players.map(p => this.netPlayer(p));
    const projectiles = this.items.snapshot();
    const scores = this.players.filter(p => !p.bot).map(p => ({ ...p.score }));
    const planks = this.planks.map(pl => pl.state);
    for (const viewer of this.players) {
      if (viewer.bot || !viewer.connected) continue;
      const snap: Snapshot = {
        type: 'snap', matchId: this.matchId, half: this.half, tick: this.tick, phase: this.phase, timeLeft: Math.max(0, this.timeLeft), ack: viewer.ack,
        me: {
          ...copyBody(viewer.body), hp: Math.round(viewer.hp), alive: viewer.alive, role: viewer.role,
          frozen: viewer.frozen, chilled: viewer.chilled, blind: viewer.blind,
          kit: viewer.kit, respawn: Math.max(0, viewer.respawnT), stun: viewer.stun,
        },
        players, projectiles, scores, planks,
      };
      this.host.send(viewer.id, snap);
    }
  }

  private broadcast(msg: ServerMessage): void {
    for (const p of this.players) if (!p.bot && p.connected) this.host.send(p.id, msg);
  }
}
