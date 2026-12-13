// What travels at 30-60Hz, in binary. Snapshots: small enough for a single UDP packet (~500 bytes for 13 players
// instead of ~3.3KB of JSON). Other players are quantized (positions to 1cm, angles to a byte,
// timers to 1/20s): they're only drawn. Our own body stays exact (float64): prediction replays
// inputs from it, and any rounding would show up as corrections.
import type { NetPlayer, NetProjectile, Phase, Snapshot } from './protocol';
import { ITEM_IDS } from './items';
import type { Input } from './sim';

const PHASES: Phase[] = ['start', 'chase', 'end'];
export const SNAPSHOT_TAG = 1; // first byte; every other server message is JSON text
export const INPUT_REDUNDANCY = 4;
export const UDP_BUDGET = 1100; // room for transport headers without fragmentation
const INPUT_BYTES = 11; // sequence, 2 axes, buttons, view tick
export const INPUTS_TAG = 2; // client → server over UDP: the last few inputs

const ME_F64 = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'facing', 'airTime', 'groundTime', 'jumpBuf', 'attackCd', 'lunge', 'hop'] as const;
const ME_F32 = ['frozen', 'chilled', 'blind', 'respawn', 'stun'] as const;
const TAU = Math.PI * 2;

class Writer {
  private buf = new ArrayBuffer(1024);
  private v = new DataView(this.buf);
  n = 0;
  private room(k: number): void {
    if (this.n + k <= this.buf.byteLength) return;
    const next = new ArrayBuffer(Math.max(this.buf.byteLength * 2, this.n + k));
    new Uint8Array(next).set(new Uint8Array(this.buf, 0, this.n));
    this.buf = next;
    this.v = new DataView(next);
  }
  u8(x: number): void { this.room(1); this.v.setUint8(this.n, x); this.n += 1; }
  u16(x: number): void { this.room(2); this.v.setUint16(this.n, x, true); this.n += 2; }
  i16(x: number): void { this.room(2); this.v.setInt16(this.n, Math.max(-32768, Math.min(32767, Math.round(x))), true); this.n += 2; }
  u32(x: number): void { this.room(4); this.v.setUint32(this.n, x, true); this.n += 4; }
  f32(x: number): void { this.room(4); this.v.setFloat32(this.n, x, true); this.n += 4; }
  f64(x: number): void { this.room(8); this.v.setFloat64(this.n, x, true); this.n += 8; }
  /** A 0..max value in a byte, with `per` steps per unit. */
  q8(x: number, per: number): void { this.u8(Math.max(0, Math.min(255, Math.round(x * per)))); }
  bytes(): Uint8Array { return new Uint8Array(this.buf, 0, this.n); }
}

class Reader {
  private v: DataView;
  n = 0;
  constructor(data: ArrayBuffer | ArrayBufferView) {
    this.v = data instanceof ArrayBuffer ? new DataView(data) : new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  u8(): number { return this.v.getUint8(this.n++); }
  u16(): number { const x = this.v.getUint16(this.n, true); this.n += 2; return x; }
  i16(): number { const x = this.v.getInt16(this.n, true); this.n += 2; return x; }
  u32(): number { const x = this.v.getUint32(this.n, true); this.n += 4; return x; }
  f32(): number { const x = this.v.getFloat32(this.n, true); this.n += 4; return x; }
  f64(): number { const x = this.v.getFloat64(this.n, true); this.n += 8; return x; }
}

export function encodeSnapshot(s: Snapshot): Uint8Array {
  const w = new Writer();
  w.u8(SNAPSHOT_TAG);
  w.u32(s.matchId);
  w.u8(s.half);
  w.u32(s.tick);
  w.u8(PHASES.indexOf(s.phase));
  w.f32(s.timeLeft);
  w.u32(s.ack);
  const me = s.me;
  w.u8(me ? 1 : 0);
  if (me) {
    for (const k of ME_F64) w.f64(me[k]);
    for (const k of ME_F32) w.f32(me[k]);
    w.u8((me.grounded ? 1 : 0) | (me.rising ? 2 : 0) | (me.onHead ? 4 : 0) | (me.alive ? 8 : 0) | (me.role === 'tagger' ? 16 : 0)
      | (me.diving ? 32 : 0) | (me.climbing ? 64 : 0));
    w.u8(me.prevB);
    w.u8(me.hp);
    for (const id of me.kit) w.u8(ITEM_IDS.indexOf(id));
    for (const cd of me.cooldowns) w.u16(cd);
    w.u8(me.aimSlot + 1); w.u8(me.aimTicks);
    w.u8(me.rush); w.u8(me.guard); w.u8(me.impulse);
    w.u32(me.tick); w.u8(me.doorLock); w.u8(me.wind); w.u8(me.coast);
  }
  w.u8(s.players.length);
  for (const p of s.players) {
    w.u16(p.id);
    w.i16(p.x * 100); w.i16(p.y * 100); w.i16(p.z * 100);
    w.i16(p.vx * 100); w.i16(p.vy * 100); w.i16(p.vz * 100);
    w.u8(Math.round((((p.f % TAU) + TAU) % TAU) / TAU * 256) & 255);
    w.u8(p.hp);
    w.u8((p.alive ? 1 : 0) | (p.role === 'tagger' ? 2 : 0) | (p.prot ? 4 : 0) | (p.guard ? 8 : 0)
      | (p.rush ? 16 : 0) | (p.windup ? 32 : 0) | (p.climbing ? 64 : 0));
    w.u8(p.item ? ITEM_IDS.indexOf(p.item) + 1 : 0);
    w.q8(p.frozen, 20); w.q8(p.chilled, 20); w.q8(p.stun, 20);
    w.q8(p.lunge, 1000);
    w.q8(p.aiming, 255);
  }
  w.u8(s.projectiles.length);
  for (const pr of s.projectiles) {
    w.u16(pr.id); w.u8(ITEM_IDS.indexOf(pr.kind) | (pr.field ? 128 : 0));
    w.i16(pr.x * 100); w.i16(pr.y * 100); w.i16(pr.z * 100);
    w.u16(pr.owner);
  }
  w.u8(s.scores.length);
  for (const sc of s.scores) {
    w.u16(sc.id); w.u16(sc.best); w.u16(sc.total); w.u16(sc.life);
    w.u16(sc.tags); w.u16(sc.drops); w.u8(sc.combo);
  }
  w.u8(s.planks.length);
  for (const pl of s.planks) w.u8(pl);
  return w.bytes();
}

export function decodeSnapshot(data: ArrayBuffer | ArrayBufferView): Snapshot {
  const r = new Reader(data);
  r.u8(); // tag
  const matchId = r.u32(), half = r.u8() === 2 ? 2 : 1;
  const tick = r.u32(), phase = PHASES[r.u8()], timeLeft = r.f32(), ack = r.u32();
  let me: Snapshot['me'] = null;
  if (r.u8()) {
    const m: Record<string, unknown> = {};
    for (const k of ME_F64) m[k] = r.f64();
    for (const k of ME_F32) m[k] = r.f32();
    const bits = r.u8();
    m.grounded = !!(bits & 1); m.rising = !!(bits & 2); m.onHead = !!(bits & 4); m.alive = !!(bits & 8);
    m.role = bits & 16 ? 'tagger' : 'runner';
    m.prevB = r.u8();
    m.hp = r.u8();
    m.diving = !!(bits & 32); m.climbing = !!(bits & 64);
    m.kit = [ITEM_IDS[r.u8()], ITEM_IDS[r.u8()], ITEM_IDS[r.u8()]];
    m.cooldowns = [r.u16(), r.u16(), r.u16()];
    m.aimSlot = r.u8() - 1; m.aimTicks = r.u8();
    m.rush = r.u8(); m.guard = r.u8(); m.impulse = r.u8();
    m.tick = r.u32(); m.doorLock = r.u8(); m.wind = r.u8(); m.coast = r.u8();
    me = m as unknown as Snapshot['me'];
  }
  const players: NetPlayer[] = [];
  for (let i = r.u8(); i > 0; i--) {
    const id = r.u16();
    const x = r.i16() / 100, y = r.i16() / 100, z = r.i16() / 100;
    const vx = r.i16() / 100, vy = r.i16() / 100, vz = r.i16() / 100;
    const f = (r.u8() / 256) * TAU, hp = r.u8(), bits = r.u8();
    players.push({
      id, x, y, z, vx, vy, vz, f: f > Math.PI ? f - TAU : f, hp,
      alive: !!(bits & 1), role: bits & 2 ? 'tagger' : 'runner', prot: !!(bits & 4),
      guard: !!(bits & 8), rush: !!(bits & 16), windup: !!(bits & 32), climbing: !!(bits & 64),
      item: ITEM_IDS[r.u8() - 1] ?? null,
      frozen: r.u8() / 20, chilled: r.u8() / 20, stun: r.u8() / 20, lunge: r.u8() / 1000, aiming: r.u8() / 255,
    });
  }
  const projectiles: NetProjectile[] = [];
  for (let i = r.u8(); i > 0; i--) {
    const id = r.u16(), kind = r.u8();
    projectiles.push({ id, kind: ITEM_IDS[kind & 127], field: !!(kind & 128), x: r.i16() / 100, y: r.i16() / 100, z: r.i16() / 100, owner: r.u16() });
  }
  const scores: Snapshot['scores'] = [];
  for (let i = r.u8(); i > 0; i--) scores.push({ id: r.u16(), best: r.u16(), total: r.u16(), life: r.u16(), tags: r.u16(), drops: r.u16(), combo: r.u8() });
  const planks: number[] = [];
  for (let i = r.u8(); i > 0; i--) planks.push(r.u8());
  return { type: 'snap', matchId, half, tick, phase, timeLeft, ack, me, players, projectiles, scores, planks };
}

// ── Inputs ─────────────────────────────────────────────────────────────────
export interface WireInput extends Input { seq: number; v: number }
const MISS = 128; // spare bit in the buttons byte

/**
 * Stick values travel as 1/127 steps. The client predicts with the rounded input too, so the
 * server runs exactly what the client ran, whichever way it was sent.
 */
export function quantizeInput(i: Input): Input {
  const q = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 127) / 127;
  return { mx: q(i.mx), mz: q(i.mz), b: i.b };
}

/** One UDP packet carries the newest few inputs, so a lost packet costs nothing. */
export function encodeInputs(list: WireInput[]): Uint8Array {
  const w = new Writer();
  w.u8(INPUTS_TAG);
  w.u8(list.length);
  for (const i of list) {
    w.u32(i.seq);
    w.u8(Math.round(i.mx * 127) & 255);
    w.u8(Math.round(i.mz * 127) & 255);
    w.u8(i.b | (i.miss ? MISS : 0));
    w.f32(i.v);
  }
  return w.bytes();
}

export function decodeInputs(data: ArrayBuffer | ArrayBufferView): WireInput[] {
  if (data.byteLength < 2) return [];
  const r = new Reader(data);
  if (r.u8() !== INPUTS_TAG) return [];
  const count = r.u8();
  if (count > INPUT_REDUNDANCY || data.byteLength !== 2 + count * INPUT_BYTES) return [];
  const out: WireInput[] = [];
  for (let n = count; n > 0; n--) {
    const seq = r.u32();
    const mx = ((r.u8() << 24) >> 24) / 127, mz = ((r.u8() << 24) >> 24) / 127;
    const buttons = r.u8();
    out.push({ seq, mx, mz, b: buttons & ~MISS, miss: !!(buttons & MISS), v: r.f32() });
  }
  return out;
}
