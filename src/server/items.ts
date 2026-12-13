import { TICK_RATE, COYOTE_TIME } from '../shared/constants';
import { advanceFlight, ITEMS, launch, type Flight, type ItemId, type Point } from '../shared/items';
import { deckAt, carry, floorMotion } from '../shared/routes';
import type { GameEvent, NetProjectile, Trick } from '../shared/protocol';
import type { Match, MPlayer } from './match';

interface ActiveItem extends NetProjectile {
  ticks: number;
  flight: Flight | null;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z, a.y - b.y);
const moves = new Set<ItemId>(['rush', 'dash', 'guard', 'leap']);

export function credit(target: MPlayer, by: number, trick: Trick): void {
  target.shovedBy = by;
  target.shovedT = 2.25;
  target.trick = trick;
}

// A committed impulse beats steering briefly. Without that window a bot can
// perfectly counter a push on the very next tick, even when it's already falling.
function shove(p: MPlayer, dx: number, dz: number, speed: number, up: number, ticks: number): void {
  const b = p.body;
  const d = Math.hypot(dx, dz) || 1;
  b.vx = dx / d * speed;
  b.vz = dz / d * speed;
  b.vy = up;
  b.impulse = ticks;
  b.grounded = b.rising = b.climbing = b.onHead = false;
  b.jumpBuf = 0;
  b.airTime = COYOTE_TIME;
  b.lunge = 0;
  p.stabPending = false;
  p.frozen = p.stun = 0;
}

export function reflect(runner: MPlayer, chaser: MPlayer): void {
  runner.body.guard = 0;
  shove(chaser, chaser.body.x - runner.body.x, chaser.body.z - runner.body.z, 13, 6, 18);
  credit(chaser, runner.id, 'Parry');
}

export class ItemSystem {
  active: ActiveItem[] = [];
  private nextId = 1;

  constructor(private match: Match) {}

  snapshot(): NetProjectile[] {
    return this.active.map(({ id, kind, owner, x, y, z, field }) => ({ id, kind, owner, x, y, z, field }));
  }

  use(p: MPlayer, kind: ItemId, held: number): void {
    const b = p.body;
    const pos = { x: b.x, y: b.y + 0.6, z: b.z };
    const style = ITEMS[kind].style;
    if (style === 'instant') {
      this.burst(kind, p.id, pos, b.facing, held);
      return;
    }
    const flight = style === 'throw' ? launch(b, held) : null;
    if (!flight) {
      // Traps also work on top of a hut, or laid while jumping over a landing.
      pos.y = this.match.map.heightAt(pos.x, pos.z, this.match.broken, this.match.tick) + 0.08;
      if (!Number.isFinite(pos.y)) return;
    }
    this.active.push({ ...pos, id: this.nextId++, kind, owner: p.id, field: !flight, ticks: 0, flight });
    this.match.emit({ k: 'throw', by: p.id, kind });
  }

  step(): void {
    this.active = this.active.filter(item => this.keep(item));
  }

  private keep(item: ActiveItem): boolean {
    const { map, broken, players, tick } = this.match;
    const { kind, owner, flight } = item;
    if (flight) {
      const hit = advanceFlight(flight, map, broken, tick);
      item.x = flight.x; item.y = flight.y; item.z = flight.z;
      if (!hit) return true;
      this.burst(kind, owner, item);
      if (kind !== 'syrup' && kind !== 'fan') return false;
      item.flight = null;
      item.field = true;
      if (kind === 'syrup') {
        item.y = map.heightAt(item.x, item.z, broken, tick) + 0.08;
        if (!Number.isFinite(item.y)) return false;
      }
    }

    item.ticks++;
    const zone = kind === 'fan' || kind === 'syrup';
    if (item.ticks > (zone ? 3 : 5) * TICK_RATE) return false;
    if (kind !== 'fan') {
      if (item.ticks > 1 && item.y < .2) {
        const deck = !map.buildingAt(item.x, item.z) && deckAt(map.routes.decks, item.x, item.z, tick - 1);
        const move = deck ? carry(deck, item.x, item.z, tick) : floorMotion(map.routes, item.x, item.z);
        if (move) { item.x += move.x; item.z += move.z; }
      }
      if (!Number.isFinite(map.heightAt(item.x, item.z, broken, tick))) return false;
    }
    if (!zone && item.ticks < 9) return true; // arming delay
    for (const p of players) {
      if (!p.connected || !p.alive || p.prot > 0) continue;
      const b = p.body;
      const d = distance(item, b);
      if (zone) {
        if (d > ITEMS[kind].radius) continue;
        if (kind === 'fan' && p.role === 'tagger' && !p.frozen && !p.stun && item.ticks % 18 === 1) {
          const dx = b.x - item.x, dz = b.z - item.z;
          shove(p, -dz + dx * 0.3, dx + dz * 0.3, 8, 2, 8);
          credit(p, owner, 'Knockout');
        }
        if (kind === 'syrup' && p.role === 'tagger' && !p.frozen) p.chilled = Math.max(p.chilled, 0.35);
        continue;
      }
      if (d > 1 || !b.grounded) continue;
      if (kind === 'spring') {
        shove(p, b.vx, b.vz, Math.hypot(b.vx, b.vz), 15.5, 5);
      } else if (p.id === owner) continue;
      else if (kind === 'peel') {
        const speed = p.role === 'runner' ? 7 : 10;
        shove(p, Math.sin(b.facing), Math.cos(b.facing), speed, 1, p.role === 'runner' ? 9 : 19);
      } else if (p.role === 'tagger') {
        this.burst(kind, owner, item);
        return false;
      } else continue;
      if (p.role === 'tagger') credit(p, owner, 'Knockout');
      this.emit(kind, owner, item, [p.id]);
      return false;
    }
    return true;
  }

  private emit(kind: ItemId, by: number, pos: Point, hits: number[], combo?: Trick, shattered?: number[]): void {
    const { x, y, z } = pos;
    const event: GameEvent = { k: 'det', by, kind, x, y, z, hits, combo, shattered };
    this.match.emit(event);
  }

  private burst(kind: ItemId, by: number, pos: Point, angle = 0, charge = 0): void {
    if (moves.has(kind) || kind === 'syrup' || kind === 'fan') {
      this.emit(kind, by, pos, []);
      return;
    }
    const radius = ITEMS[kind].radius;
    const { map } = this.match;
    const candidates = this.match.players.filter(p => p.id !== by && p.connected && p.alive && !p.prot);
    const hits: number[] = [];
    let shattered: number[] | undefined;
    let combo: Trick | undefined;
    const clear = (a: Point, b: Point) => map.lineOfSight(a.x, a.y + 0.35, a.z, b.x, b.y + 0.75, b.z, this.match.broken);

    if (kind === 'spark') {
      let origin = pos;
      for (let hop = 0; hop < 4; hop++) {
        const at = origin;
        const next = candidates.filter(p => p.role === 'tagger' && !p.resist && !hits.includes(p.id) && distance(at, p.body) < radius && clear(at, p.body))
          .sort((a, b) => distance(at, a.body) - distance(at, b.body))[0];
        if (!next) break;
        this.hold(next, 'stun', 0.65 - hop * 0.08);
        credit(next, by, 'Knockout');
        hits.push(next.id);
        origin = next.body;
      }
      this.emit(kind, by, pos, hits);
      return;
    }
    if (kind === 'magnet') candidates.sort((a, b) => distance(pos, a.body) - distance(pos, b.body));

    for (const p of candidates) {
      const b = p.body;
      const d = distance(pos, b);
      if (d > radius || !clear(pos, b)) continue;
      const dx = b.x - pos.x, dz = b.z - pos.z;
      const nx = Math.sin(angle), nz = Math.cos(angle);
      if (kind === 'gust' && dx * nx + dz * nz < Math.hypot(dx, dz) * 0.42) continue;
      const ally = p.role === 'runner';
      if (ally && kind !== 'gust' && kind !== 'gong' && kind !== 'pop' && kind !== 'mine') continue;
      const airborne = !b.grounded;
      const frozen = p.frozen > 0;
      let trick: Trick = 'Knockout';
      switch (kind) {
        case 'frost':
        case 'snare':
          if (this.hold(p, 'frozen', kind === 'frost' ? 1.15 : 0.9)) {
            b.vx = b.vz = b.jumpBuf = b.impulse = 0;
            b.vy = Math.min(0, b.vy);
            p.chilled = 0;
            trick = 'Ice drop';
          } else continue;
          break;
        case 'flash':
          p.blind = Math.max(p.blind, 1.25 - d * 0.1);
          break;
        case 'bubble':
          shove(p, b.vx, b.vz, 1, 11, 12);
          break;
        case 'magnet':
        case 'vortex':
          shove(p, -dx, -dz, Math.min(15, d * 4), 3.5, 15);
          break;
        default: {
          const power = kind === 'dive' ? 7 + Math.min(8, charge) : kind === 'gust' ? 10 : 9;
          const speed = ally ? 4.5 : frozen ? power * 2 : airborne ? power * 1.4 : power;
          if (!ally && frozen) {
            (shattered ??= []).push(p.id);
            trick = combo = 'Shatter';
          } else if (!ally && airborne && p.shovedT > 0) {
            trick = 'Air combo';
            combo ??= trick;
          }
          const directional = kind === 'gust' || d < 0.01;
          shove(p, directional ? nx : dx, directional ? nz : dz, speed, ally ? 2 : 5, ally ? 7 : 15);
        }
      }
      if (!ally) credit(p, by, trick);
      hits.push(p.id);
      if (kind === 'magnet') break;
    }
    this.emit(kind, by, pos, hits, combo, shattered);
  }

  // A brief floor on recovery prevents a whole pack of runners from stun-locking one human.
  private hold(p: MPlayer, status: 'stun' | 'frozen', seconds: number): boolean {
    if (p.resist > 0) return false;
    p[status] = seconds;
    p.resist = seconds + 0.85;
    p.body.lunge = 0;
    p.stabPending = false;
    return true;
  }
}
