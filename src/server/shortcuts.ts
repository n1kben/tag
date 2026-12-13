// Shortcuts are optional. The ordinary roof graph stays available when a
// drawer closes, a book is out of reach, or a crowd blocks an entrance.
import { RUN_SPEED, TICK_RATE } from '../shared/constants';
import type { GameMap } from '../shared/map';
import { steerTo } from '../shared/nav';
import { beltAt, deckPose, onDeck, type Deck, type Spot } from '../shared/routes';
import { BTN_JUMP, type Body, type Input } from '../shared/sim';

export interface Shortcut {
  kind: 'fan' | 'door' | 'belt' | Deck['kind'];
  start: Spot;
  end: Spot;
  from: number;
  to: number;
  deck?: Deck;
}

const cache = new WeakMap<GameMap, Shortcut[]>();
const dist = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.z - b.z);
const along = (p: Spot, yaw: number, d: number) => ({ x: p.x + Math.sin(yaw) * d, z: p.z + Math.cos(yaw) * d });

export function shortcuts(map: GameMap): Shortcut[] {
  const saved = cache.get(map);
  if (saved) return saved;
  const list: Shortcut[] = [];
  const add = (kind: Shortcut['kind'], start: Spot, end: Spot, deck?: Deck) => {
    const a = map.buildingAt(start.x, start.z), b = map.buildingAt(end.x, end.z);
    if (!a || !b || a === b) return;
    list.push({ kind, start, end, deck, from: map.buildings.indexOf(a), to: map.buildings.indexOf(b) });
  };
  for (const f of map.routes.fans) add('fan', f, f.to);
  for (const d of map.routes.doors) add('door', d, d.to);
  for (const b of map.routes.belts) {
    const yaw = Math.atan2(b.to.x - b.x, b.to.z - b.z);
    add('belt', b, along(b.to, yaw, 4.5));
  }
  for (const d of map.routes.decks) {
    const crossing = (a: Spot, b: Spot) => {
      add(d.kind, a, b, d);
      add(d.kind, b, a, d);
    };
    if (d.kind === 'ruler') {
      // Its two diagonals connect different buildings on the south bank.
      for (const s of [-1, 1]) crossing({ x: d.x + s * 1.77, z: d.z - 1.5 }, { x: d.x - s * 1.77, z: d.z + 1.5 });
    } else if (d.kind === 'drawer') {
      crossing(along(d, d.yaw, -.69), along(d, d.yaw, d.length + .61));
    } else {
      const offset = d.travel + d.length / 2 + .37;
      crossing(along(d, d.yaw, -offset), along(d, d.yaw, offset));
    }
  }
  cache.set(map, list);
  return list;
}

export function openAt(r: Shortcut, tick: number): boolean {
  const d = r.deck;
  if (!d) return true;
  if (d.kind === 'book') return dist(deckPose(d, tick + 31), r.start) < 3.53;
  const duration = dist(r.start, r.end) * TICK_RATE / RUN_SPEED;
  for (const f of [.22, .42, .61, .78]) {
    const x = r.start.x + (r.end.x - r.start.x) * f;
    const z = r.start.z + (r.end.z - r.start.z) * f;
    if (!onDeck(deckPose(d, tick + duration * f), x, z)) return false;
  }
  return true;
}

// Look at the runner's motion, never their input or their brain's plan.
export function readExit(map: GameMap, runner: Body, tick: number): Shortcut | undefined {
  const speed = Math.hypot(runner.vx, runner.vz);
  if (speed < 2.8 || runner.doorLock || runner.wind) return;
  let best: Shortcut | undefined, nearest = 4.8;
  const roof = map.buildingAt(runner.x, runner.z);
  for (const r of shortcuts(map)) {
    if (map.buildings[r.from] !== roof) continue;
    const d = dist(runner, r.start);
    if (d < .15 || d > nearest) continue;
    const toward = (r.start.x - runner.x) * runner.vx + (r.start.z - runner.z) * runner.vz;
    if (toward < d * speed * .91 || !openAt(r, tick + d * TICK_RATE / speed)) continue;
    if (r.kind === 'door' && Math.abs(runner.vz) < 1.8) continue;
    best = r;
    nearest = d;
  }
  return best;
}

export interface Crossing { path: Shortcut; until: number; committed: boolean; riding: boolean; side: number }

export function enter(path: Shortcut, b: Body, tick: number): Crossing {
  const duration = path.kind === 'book' ? 215 : path.kind === 'door' ? 100 : 150;
  return { path, until: tick + duration, committed: false, riding: false, side: Math.sign(path.start.z - b.z) || -1 };
}

// Returns ordinary stick and jump inputs. A runner can still be frozen on
// take-off, shoulder-blocked at the exit, or knocked off a moving book.
export function traverse(map: GameMap, b: Body, c: Crossing, tick: number): Input | null {
  const r = c.path;
  const here = map.buildingAt(b.x, b.z);
  if (tick >= c.until || b.y < -.1 || b.doorLock || here === map.buildings[r.to] && b.grounded) return null;
  if (!c.committed) {
    if (here !== map.buildings[r.from] && b.grounded) return null;
    // A side entrance is just as good. Trying to walk back to the start
    // against a faster belt can leave a runner shuffling in place forever.
    const onBelt = r.kind === 'belt' && beltAt(map.routes.belts, b.x, b.z) === r.start;
    const gap = onBelt ? 0 : dist(b, r.start);
    if (gap > (r.kind === 'fan' ? .86 : r.kind === 'door' ? .95 : .53) || !b.grounded) {
      return steerTo(map, b, r.start.x, r.start.z, gap < .9 ? .7 : 1, false);
    }
    if (!openAt(r, tick)) return null;
    c.committed = true;
  }
  if (r.kind === 'door') return steerTo(map, b, r.start.x, r.start.z + c.side, 1, false);
  if (r.kind === 'fan') {
    if (b.wind) return { mx: 0, mz: 0, b: 0 };
    if (dist(b, r.start) > 1.2) return null;
    return { mx: 0, mz: 0, b: BTN_JUMP };
  }
  if (r.kind === 'book') {
    const deck = r.deck!;
    if (!here && b.grounded) c.riding = true;
    if (!c.riding) {
      const future = deckPose(deck, tick + (b.grounded ? 31 : Math.max(0, 14 + b.vy * 1.55)));
      return steerTo(map, b, future.x, future.z, Math.min(1, dist(b, future) * 1.1), true);
    }
    if (b.grounded && (dist(b, r.end) > 2.75 || b.prevB & BTN_JUMP)) {
      const p = deckPose(deck, tick);
      // The book already carries us. Steer against drift and release jump
      // between the inbound leap and the jump to the opposite bank.
      return { mx: (p.x - b.x) * 1.5, mz: (p.z - b.z) * 1.5, b: 0 };
    }
    return { ...steerTo(map, b, r.end.x, r.end.z), b: BTN_JUMP };
  }
  if (r.kind === 'belt') return steerTo(map, b, r.end.x, r.end.z);
  // Take a walkable crossing without jumping. If the ruler rotates out from
  // under us, burn coyote time for a last-chance hop.
  const input = steerTo(map, b, r.end.x, r.end.z);
  input.b = b.grounded ? 0 : BTN_JUMP;
  return input;
}
