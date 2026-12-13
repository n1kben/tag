// Client netcode, free of DOM and three.js so the browser and the network test bench
// (scripts/net-bench.ts) run the same code: fixed-step prediction + reconciliation for the
// local player, a snapshot buffer and render clock for everyone else, and the numbers that
// say how it's going (corrections, starved render time, snapshot gaps).
import { copyBody, stepBody, type Body, type Dyn, type Input, type Status } from '../shared/sim';
import type { GameMap } from '../shared/map';
import type { GameEvent, NetPlayer, Snapshot } from '../shared/protocol';
import { TICK_DT, TICK_RATE, SNAPSHOT_EVERY, PLAYER_RADIUS, RUN_SPEED, STAB_RANGE } from '../shared/constants';
import { quantizeInput, type WireInput } from '../shared/wire';

export interface Buffered { tick: number; players: Map<number, NetPlayer>; snap: Snapshot; at: number }
export type ViewPlayer = NetPlayer & { visible: boolean };

// Remote players are drawn `delay` ticks behind our estimate of the server's clock: one
// snapshot interval plus however late snapshots tend to arrive (90th percentile over the last
// few seconds), so there's nearly always a newer snapshot to blend towards. Smooth network:
// ~50ms. Bumpy: more, but only as much as it needs.
// Cap the buffer at ~117ms. A TCP retransmit can otherwise push the view
// outside the server's rewind window for seconds after the stall has ended.
const MIN_DELAY = SNAPSHOT_EVERY + 1, MAX_DELAY = 7;
const LATE_WINDOW = 90; // snapshots (~3s) of lateness samples
const EXTRAPOLATE_TICKS = 10; // only the remote visuals coast, never collision or tag tests
const EVENT_MAX_WAIT = 400; // ms: play an event anyway if the render clock hasn't reached it by then

/** Running totals; read (and reset) by the netgraph and the bench. */
export class NetStats {
  snaps = 0;
  corrections = 0; // reconciles that moved us more than 0.3m
  teleports = 0; // …more than 1m
  maxCorrection = 0;
  gaps = 0; // snapshots that arrived >100ms after the previous one
  maxGap = 0; // ms
  starvedMs = 0; // render time past the newest snapshot and the extrapolation (remote players stuck)
  extrapolatedMs = 0; // render time spent guessing ahead of the newest snapshot
  lastAt = 0;

  reset(): void {
    this.snaps = this.corrections = this.teleports = this.maxCorrection = this.gaps = this.maxGap = this.starvedMs = this.extrapolatedMs = 0;
  }
}

export class ClientNet {
  myId = -1;
  latest: Snapshot | null = null;
  pred: Body | null = null;
  pending: { seq: number; input: Input; v: number }[] = [];
  seq = 0;
  buffer: Buffered[] = [];
  renderTick = 0;
  /** Render delay in ticks (see MIN_DELAY); tracks network jitter. */
  delay = 6;
  /** Server tick ≈ now * TICK_RATE / 1000 + clockOff (fitted to the least-delayed snapshots). */
  private clockOff = NaN;
  private late: number[] = [];
  private evq: { tick: number; at: number; events: GameEvent[] }[] = [];
  private deadAt = 0; // when a snapshot first said we're dead (it can beat the kill event over UDP)
  private deathShown = false;
  private now = 0;
  /** Visual offset left by a correction; decays so the fix is a slide, not a pop. */
  err = { x: 0, y: 0, z: 0 };
  /** Where pred was one tick ago: we draw between the two, so movement is smooth at any refresh rate. */
  private prev = { x: 0, y: 0, z: 0 };
  stats = new NetStats();

  constructor(public map: GameMap) {}

  /** New round / match: drop everything tied to the old one. */
  reset(): void {
    this.clockOff = NaN;
    this.late = [];
    this.renderTick = 0;
    this.delay = 6;
    this.newRound();
  }

  /** A round starts: bodies teleport to spawns and old events are moot. */
  newRound(): void {
    this.latest = null;
    this.err = { x: 0, y: 0, z: 0 };
    this.deadAt = 0;
    this.deathShown = false;
    this.stats.lastAt = 0;
    this.pred = null;
    this.pending = [];
    this.buffer = [];
    this.evq = [];
  }

  /**
   * Server events are played when our render clock reaches the tick they happened on, so a
   * kill lands when the tagger's lunge does on this screen, not ~100ms before. Events we
   * caused (our kills and throws) are returned to play at once: that's where the feedback
   * should be instant, and our view of the victim is what the server judged the hit by.
   */
  pushEvents(tick: number, events: GameEvent[], now: number): GameEvent[] {
    const mine = events.filter(e => 'by' in e && e.by === this.myId);
    const later = events.filter(e => !mine.includes(e));
    if (later.length) this.evq.push({ tick, at: now, events: later });
    return mine;
  }

  /**
   * Our own death is known but hasn't played yet: the kill event is waiting for its moment on
   * the render clock, or the server says we're dead and the event itself is still on its way.
   */
  deathPending(): boolean {
    if (this.evq.some(q => q.events.some(e => e.k === 'kill' && e.id === this.myId))) return true;
    return !this.deathShown && this.deadAt > 0 && this.now - this.deadAt < EVENT_MAX_WAIT;
  }

  /** Queued events whose moment has come on the render clock. */
  dueEvents(now: number): GameEvent[] {
    const out: GameEvent[] = [];
    this.now = now;
    while (this.evq.length && (this.evq[0].tick <= this.renderTick || now - this.evq[0].at > EVENT_MAX_WAIT)) out.push(...this.evq.shift()!.events);
    if (out.some(e => e.k === 'kill' && e.id === this.myId)) this.deathShown = true;
    return out;
  }

  myStatus(ahead = 0): Status | null {
    const me = this.latest?.me;
    if (!me) return null;
    const elapsed = ahead * TICK_DT;
    return {
      role: me.role, kit: me.kit,
      frozen: me.frozen > elapsed || me.stun > elapsed,
      chilled: me.chilled > elapsed,
      locked: !me.alive || this.latest!.phase !== 'chase',
    };
  }

  /** Collide with the latest confirmed bodies. Extrapolating velocities through
   * sharp turns and landings can invent a block and knock the player off a ledge. */
  dynFrom(s: Snapshot): Dyn {
    return {
      bodies: s.players.filter(p => p.id !== this.myId && p.alive)
        .map(p => ({ id: p.id, role: p.role, x: p.x, y: p.y, z: p.z })),
      broken: new Set(s.planks.flatMap((st, i) => (st === 2 ? [i] : []))),
    };
  }

  onSnapshot(s: Snapshot, now: number): void {
    if (this.latest && (s.matchId !== this.latest.matchId || s.tick <= this.latest.tick)) return;
    if (this.latest && this.latest.half !== s.half) this.newRound();
    const st = this.stats;
    st.snaps++;
    if (st.lastAt) {
      const gap = now - st.lastAt;
      if (gap > 100) st.gaps++;
      st.maxGap = Math.max(st.maxGap, gap);
    }
    st.lastAt = now;

    const wasAlive = !!this.latest?.me?.alive;
    this.now = now;
    if (s.me?.alive) { this.deadAt = 0; this.deathShown = false; } else if (s.me && !this.deadAt) this.deadAt = now;
    this.latest = s;
    this.buffer.push({ tick: s.tick, players: new Map(s.players.map(p => [p.id, p])), snap: s, at: now });
    while (this.buffer.length > 40) this.buffer.shift();

    // Clock fit + jitter: how much later than the fastest recent snapshot did this one arrive?
    const sample = s.tick - (now * TICK_RATE) / 1000;
    if (Number.isNaN(this.clockOff) || sample > this.clockOff) this.clockOff = sample;
    this.late.push(this.clockOff - sample);
    if (this.late.length > LATE_WINDOW) this.late.shift();
    const sorted = [...this.late].sort((a, b) => a - b);
    const jitter = sorted[Math.floor(sorted.length * 0.9)] ?? 0; // rarer stalls: extrapolation covers them
    const want = Math.min(MAX_DELAY, Math.max(MIN_DELAY, SNAPSHOT_EVERY + jitter + 1));
    // Grow quickly when it gets bumpy, shrink slowly once it calms down
    this.delay += (want - this.delay) * (want > this.delay ? 0.3 : 0.02);
    if (this.renderTick === 0 || Math.abs(this.renderTick - (s.tick - this.delay)) > 30) this.renderTick = s.tick - this.delay;

    // Reconcile the local player: take the server body, replay unacknowledged inputs
    const me = s.me;
    if (!me) return;
    // Dead on the server, but our death hasn't played yet: hold still where we are until it does
    if (!me.alive && this.deathPending()) return;
    const server = copyBody(me);
    this.pending = this.pending.filter(p => p.seq > s.ack);
    // Replaying the same ticks as predict() includes thawing on the right tick.
    if (me.alive && s.phase !== 'end') {
      const dyn = this.dynFrom(s);
      for (let i = 0; i < this.pending.length; i++) {
        stepBody(this.map, server, this.pending[i].input, this.myStatus(i + 1)!, TICK_DT, dyn);
      }
    }
    if (this.pred && me.alive && wasAlive) { // (a respawn isn't a correction)
      const dx = this.pred.x - server.x, dy = this.pred.y - server.y, dz = this.pred.z - server.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > 0.3) st.corrections++;
      if (d > 1) st.teleports++;
      st.maxCorrection = Math.max(st.maxCorrection, d);
      if (d < 3) { this.err.x += dx; this.err.y += dy; this.err.z += dz; } else this.err = { x: 0, y: 0, z: 0 };
    }
    // Keep the in-between-ticks blend on the corrected path (the jump itself is in err)
    if (!wasAlive) this.err = { x: 0, y: 0, z: 0 };
    if (this.pred && wasAlive) { this.prev.x += server.x - this.pred.x; this.prev.y += server.y - this.pred.y; this.prev.z += server.z - this.pred.z; }
    else this.prev = { x: server.x, y: server.y, z: server.z };
    this.pred = server;
  }

  /**
   * One fixed 60Hz client tick: number the input, predict it locally.
   * Returns the message to send and the sim events (null before the first snapshot).
   */
  predict(raw: Input): { msg: { type: 'input' } & WireInput; ev: ReturnType<typeof stepBody> } | null {
    const ahead = this.pending.length + 1;
    const st = this.myStatus(ahead);
    const latest = this.latest, pred = this.pred;
    if (!latest || !pred || !st) return null;
    const input = quantizeInput(raw); // exactly what the server will run
    this.seq++;
    const v = Math.round(this.renderTick * 10) / 10;
    this.prev = { x: pred.x, y: pred.y, z: pred.z };
    const frozenScene = latest.phase === 'end' || !latest.me?.alive;
    const ev: ReturnType<typeof stepBody> = frozenScene
      ? { jumped: false, landed: 0, lunged: false, pressed: input.b & ~pred.prevB, released: 0, used: [], bouncedOff: null, stomped: null }
      : stepBody(this.map, pred, input, st, TICK_DT, this.dynFrom(latest));
    if (frozenScene) pred.prevB = input.b;
    if (ev.route === 'door') {
      this.prev = { x: pred.x, y: pred.y, z: pred.z };
      this.err = { x: 0, y: 0, z: 0 };
    }
    if (pred.lunge > 0 && !this.runnerInReach(pred)) input.miss = true;
    this.pending.push({ seq: this.seq, input, v });
    if (this.pending.length > 120) this.pending.shift();
    return { msg: { type: 'input', seq: this.seq, ...input, v }, ev };
  }

  // During a stall, replay can move a chaser into contact on a swing that went
  // through empty air. Veto only obvious misses, allowing one tick of movement
  // by both players and the local rendering correction. The server decides hits.
  private runnerInReach(pred: Body): boolean {
    const range = PLAYER_RADIUS * 2 + STAB_RANGE + RUN_SPEED * 2 * TICK_DT;
    for (const p of this.interpolate().values()) {
      if (!p.visible || !p.alive || p.role !== 'runner') continue;
      const dx = p.x - pred.x, dz = p.z - pred.z;
      if (Math.hypot(dx, dz) <= range || Math.hypot(dx - this.err.x, dz - this.err.z) <= range) return true;
    }
    return false;
  }

  /**
   * Where to draw our own player: between the last two predicted ticks (`alpha` = how far we
   * are into the next one, 0..1), plus what's left of any correction. Drawing the latest tick
   * as-is steps the character on frames that fall between ticks: judder on 120Hz screens,
   * and a subtle unevenness even at 60.
   */
  drawPos(alpha: number): { x: number; y: number; z: number } {
    const p = this.pred!, q = this.prev, e = this.err;
    return { x: q.x + (p.x - q.x) * alpha + e.x, y: q.y + (p.y - q.y) * alpha + e.y, z: q.z + (p.z - q.z) * alpha + e.z };
  }

  /** Our best guess at the server's current tick. */
  serverTick(now: number): number {
    return (now * TICK_RATE) / 1000 + this.clockOff;
  }

  /** Advance the render clock (remote players are drawn at renderTick) and decay the correction. */
  advance(dt: number, now: number): void {
    const newest = this.buffer.at(-1)?.tick;
    if (newest === undefined) return;
    // The path can get slower: let the clock fit drift back so it re-fits to the new delay
    this.clockOff -= dt * 0.25;
    this.renderTick += dt * TICK_RATE;
    const target = this.serverTick(now) - this.delay;
    this.renderTick += (target - this.renderTick) * Math.min(1, dt * 2);
    if (this.renderTick > newest + EXTRAPOLATE_TICKS) this.stats.starvedMs += dt * 1000;
    else if (this.renderTick > newest) this.stats.extrapolatedMs += dt * 1000;
    const k = Math.exp(-dt * 12);
    this.err.x *= k; this.err.y *= k; this.err.z *= k;
  }

  /** Everyone as they should be drawn at renderTick. */
  interpolate(): Map<number, ViewPlayer> {
    const out = new Map<number, ViewPlayer>();
    const buffer = this.buffer;
    if (!buffer.length) return out;
    let a = buffer[0], b = buffer[buffer.length - 1];
    for (let i = 0; i < buffer.length - 1; i++) {
      if (buffer[i].tick <= this.renderTick && buffer[i + 1].tick >= this.renderTick) { a = buffer[i]; b = buffer[i + 1]; break; }
    }
    if (this.renderTick > b.tick) {
      // Late snapshot: carry everyone on along their velocity for a little while, then hold
      const ahead = Math.min(EXTRAPOLATE_TICKS, this.renderTick - b.tick) * TICK_DT;
      for (const [id, pb] of b.players) {
        const moving = pb.alive && !pb.frozen && !pb.stun;
        out.set(id, { ...pb, x: moving ? pb.x + pb.vx * ahead : pb.x, z: moving ? pb.z + pb.vz * ahead : pb.z, visible: true });
      }
      return out;
    }
    const t = b.tick > a.tick ? Math.min(1, Math.max(0, (this.renderTick - a.tick) / (b.tick - a.tick))) : 1;
    for (const [id, pb] of b.players) {
      const pa = a.players.get(id);
      // Door exits and respawns have no meaningful in-between position.
      if (pa && (pa.alive !== pb.alive || Math.hypot(pb.x - pa.x, pb.z - pa.z) > 8)) {
        out.set(id, { ...(t < 1 ? pa : pb), visible: true });
        continue;
      }
      if (!pa) { out.set(id, { ...pb, visible: t > 0.5 }); continue; }
      out.set(id, {
        ...pb,
        x: pa.x + (pb.x - pa.x) * t, y: pa.y + (pb.y - pa.y) * t, z: pa.z + (pb.z - pa.z) * t,
        f: lerpAngle(pa.f, pb.f, t), visible: true,
      });
    }
    // Present before, gone now: keep them until the newer frame wins
    for (const [id, pa] of a.players) if (!out.has(id) && t < 0.5) out.set(id, { ...pa, visible: true });
    return out;
  }
}

export function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
