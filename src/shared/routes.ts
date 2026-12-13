// All moving toys use the 60 Hz match clock. Bodies, aim previews, bots and
// the renderer query the same poses. No room-local timers or platform packets.
import { TICK_RATE } from './constants';

export interface Spot { x: number; z: number }
export interface Link extends Spot { to: Spot }
export interface Door extends Link { pair: number }
export interface Disc extends Spot { radius: number; spin: number }
export interface Belt extends Link { speed: number }
export type DeckKind = 'book' | 'drawer' | 'ruler';
export interface Deck extends Spot {
  kind: DeckKind;
  width: number;
  length: number;
  // Yaw from +z toward +x. Books slide along this axis. Drawers extend from x,z.
  yaw: number;
  period: number;
  offset: number;
  travel: number;
}

export interface Routes {
  doors: Door[];
  fans: Link[];
  discs: Disc[];
  belts: Belt[];
  decks: Deck[];
}

export const FAN_RADIUS = 1.16;
export const FAN_TICKS = 43;
export const FAN_LIFT = 13.7;
export const BELT_WIDTH = 1.65;
export const DOOR_WIDTH = 2.15;
export const DOOR_HEIGHT = 2.08;
export const DOOR_LOCK = 18;

export function routesFor(ids: ReadonlySet<number>): Routes {
  const routes: Routes = { doors: [], fans: [], discs: [], belts: [], decks: [] };
  const pair = (a: Spot, b: Spot, pair: number) => routes.doors.push({ ...a, to: b, pair }, { ...b, to: a, pair });
  if (ids.has(6) && ids.has(8)) pair({ x: -19.65, z: -4.25 }, { x: 15.28, z: -5.05 }, 0);
  if (ids.has(3) && ids.has(11)) pair({ x: 11.35, z: -18.1 }, { x: -9.35, z: 13.12 }, 1);

  if (ids.has(7)) routes.discs.push({ x: 4.05, z: -3.08, radius: 1.92, spin: 2.65 });
  if (ids.has(13)) routes.discs.push({ x: 15.03, z: 10.95, radius: 1.83, spin: -2.95 });
  if (ids.has(7) && ids.has(2)) {
    routes.fans.push({ x: -5.23, z: -8.68, to: { x: -4.24, z: -16.3 } });
    routes.belts.push({ x: -1.55, z: -5.27, to: { x: -1.55, z: -9.32 }, speed: 5.4 });
    routes.decks.push({ kind: 'drawer', x: 4.35, z: -9.48, width: 1.32, length: 2.15, yaw: Math.PI, period: 4.5, offset: .1, travel: 0 });
  }
  if (ids.has(6) && ids.has(2)) {
    routes.decks.push({ kind: 'book', x: -8, z: -12, width: 1.94, length: 2.38, yaw: Math.PI / 2, period: 4.1, offset: 0, travel: 1.55 });
  }
  if (ids.has(7) && ids.has(12)) {
    routes.decks.push({ kind: 'ruler', x: -4.95, z: 4.5, width: 1.14, length: 6.42, yaw: 0, period: 5.25, offset: .42, travel: 0 });
  }
  if (ids.has(8) && ids.has(12)) routes.fans.push({ x: 11.9, z: -.34, to: { x: 5.8, z: 7.72 } });
  if (ids.has(6) && ids.has(11)) {
    routes.decks.push({ kind: 'book', x: -14.1, z: 2.5, width: 2.25, length: 2.55, yaw: 0, period: 4.6, offset: .35, travel: 1.94 });
  }
  if (ids.has(8) && ids.has(13)) {
    routes.belts.push({ x: 15.35, z: -3.08, to: { x: 15.35, z: .35 }, speed: 6.2 });
    routes.decks.push({ kind: 'drawer', x: 21.05, z: 2.52, width: 1.45, length: 2.18, yaw: Math.PI, period: 4.5, offset: .6, travel: 0 });
  }
  if (ids.has(1) && ids.has(2)) routes.fans.push({ x: -9.3, z: -23.64, to: { x: -1.35, z: -20.1 } });
  if (ids.has(3) && ids.has(8)) routes.belts.push({ x: 18.5, z: -18.25, to: { x: 18.5, z: -13.69 }, speed: 5.7 });
  if (ids.has(11) && ids.has(16)) routes.fans.push({ x: -6.73, z: 16.23, to: { x: 2, z: 20.13 } });
  return routes;
}

export interface Pose extends Spot { yaw: number; length: number; width: number; warning: boolean }
const TAU = Math.PI * 2;
const smooth = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);

export function deckPose(d: Deck, tick: number): Pose {
  const t = tick / (TICK_RATE * d.period) + d.offset;
  const phase = t - Math.floor(t);
  let length = d.length, yaw = d.yaw, shift = 0, warning = false;
  if (d.kind === 'ruler') yaw += phase * TAU;
  else if (d.kind === 'book') shift = Math.cos(phase * TAU) * d.travel;
  else {
    // Hold out, flash red for the last ~0.8 s, snap shut, then wind back out.
    warning = phase >= .32 && phase < .62;
    length *= 1 - smooth((phase - .51) / .11) + smooth((phase - .83) / .17);
    shift = length / 2;
  }
  return { x: d.x + Math.sin(yaw) * shift, z: d.z + Math.cos(yaw) * shift, yaw, width: d.width, length, warning };
}

export function onDeck(p: Pose, x: number, z: number): boolean {
  const dx = x - p.x, dz = z - p.z, c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  return p.length > .02 && Math.abs(dx * c - dz * s) <= p.width / 2 && Math.abs(dx * s + dz * c) <= p.length / 2;
}

export function deckAt(decks: Deck[], x: number, z: number, tick: number): Deck | undefined {
  for (const d of decks) {
    if (Math.abs(d.x - x) > 4 || Math.abs(d.z - z) > 4) continue;
    if (onDeck(deckPose(d, tick), x, z)) return d;
  }
}

// Incremental transform of a point on a rotating toy, including travel through
// the end of a revolution. A retracting plank slides out from under the rider.
function rotate(x: number, z: number, origin: Spot, angle: number): Spot {
  const dx = x - origin.x, dz = z - origin.z, c = Math.cos(angle) - 1, s = Math.sin(angle);
  return { x: c * dx + s * dz, z: c * dz - s * dx };
}

export function carry(deck: Deck, x: number, z: number, tick: number, from = tick - 1): Spot | undefined {
  if (deck.kind === 'ruler') return rotate(x, z, deck, (tick - from) * TAU / (deck.period * TICK_RATE));
  if (deck.kind === 'book') {
    const a = deckPose(deck, from), b = deckPose(deck, tick);
    return { x: b.x - a.x, z: b.z - a.z };
  }
}

export function beltAt(belts: Belt[], x: number, z: number): Belt | undefined {
  for (const b of belts) {
    const dx = b.to.x - b.x, dz = b.to.z - b.z;
    const dot = (x - b.x) * dx + (z - b.z) * dz;
    if (dot < 0 || dot > dx * dx + dz * dz) continue;
    if (Math.abs((x - b.x) * dz - (z - b.z) * dx) <= Math.hypot(dx, dz) * BELT_WIDTH / 2) return b;
  }
}

export function floorMotion(routes: Routes, x: number, z: number): Spot | undefined {
  for (const d of routes.discs) {
    if ((x - d.x) ** 2 + (z - d.z) ** 2 <= d.radius ** 2) return rotate(x, z, d, d.spin / TICK_RATE);
  }
  const b = beltAt(routes.belts, x, z);
  if (b) {
    const dx = b.to.x - b.x, dz = b.to.z - b.z;
    const speed = b.speed / (Math.hypot(dx, dz) * TICK_RATE);
    return { x: dx * speed, z: dz * speed };
  }
}

export function fanAt(fans: Link[], x: number, z: number): Link | undefined {
  return fans.find(f => (x - f.x) ** 2 + (z - f.z) ** 2 <= FAN_RADIUS ** 2);
}

// The cardboard frame is a plane. Walk or throw through either face, or jump
// over it. Preserve lateral offset and direction, emerge just clear of the exit.
export function throughDoor(doors: Door[], from: Spot, x: number, y: number, z: number): Spot | undefined {
  if (y < -.01 || y >= DOOR_HEIGHT || z === from.z) return;
  for (const d of doors) {
    if ((from.z - d.z) * (z - d.z) > 0) continue;
    const at = from.x + (x - from.x) * ((d.z - from.z) / (z - from.z));
    if (Math.abs(at - d.x) > DOOR_WIDTH / 2) continue;
    return { x: x + d.to.x - d.x, z: z + d.to.z - d.z + Math.sign(z - from.z) * .55 };
  }
}
