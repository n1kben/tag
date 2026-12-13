import { TICK_RATE } from './constants';
import type { GameMap } from './map';
import { throughDoor } from './routes';

type Item = {
  name: string;
  style: 'throw' | 'trap' | 'instant';
  cooldown: number;
  radius: number;
  color: number;
  tip: string;
};

// In wire order. A kit always occupies the same three buttons regardless of play style.
export const ITEMS = {
  frost:   { name: 'Frost',      style: 'throw', cooldown: 5, radius: 3.2, color: 0x55dfff, tip: 'Stop a jump dead. Frozen chasers fall straight down.' },
  pop:     { name: 'Firework',   style: 'throw', cooldown: 5, radius: 3.5, color: 0xff7947, tip: 'Blast the pack apart. Frozen targets fly twice as far.' },
  vortex:  { name: 'Vortex',     style: 'throw', cooldown: 7, radius: 4.5, color: 0xad84ff, tip: 'Pull everyone to the center. Aim right over a gap.' },
  flash:   { name: 'Flash',      style: 'throw', cooldown: 6, radius: 5.5, color: 0xffed81, tip: 'Dazzle chasers in sight. Double back while they lose you.' },
  bubble:  { name: 'Bubble',     style: 'throw', cooldown: 5, radius: 3,   color: 0xf598f8, tip: 'Pop chasers into the air. Follow up with a gust.' },
  spark:   { name: 'Chain Zap',  style: 'throw', cooldown: 7, radius: 2.8, color: 0xffcf39, tip: 'Stun one chaser, then arc through three nearby friends.' },
  syrup:   { name: 'Syrup',      style: 'throw', cooldown: 6, radius: 2.6, color: 0xffab29, tip: 'Coat the landing in sticky syrup. Slows for three seconds.' },
  fan:     { name: 'Pinwheel',   style: 'throw', cooldown: 7, radius: 3.4, color: 0x8375ca, tip: 'Drop a spinning fan. Its gusts curve chasers off course.' },
  peel:    { name: 'Peel',       style: 'trap', cooldown: 4, radius: 1.05, color: 0xffdf42, tip: 'Send the next player skidding in their travel direction.' },
  spring:  { name: 'Spring',     style: 'trap', cooldown: 5, radius: 1.15, color: 0x39e9b5, tip: 'A launch pad for anyone. Jump to the high road or bait a fall.' },
  mine:    { name: 'Pop Trap',   style: 'trap', cooldown: 6, radius: 3.1, color: 0xff6655, tip: 'A footstep sets it off. Leave it just past a landing.' },
  snare:   { name: 'Snow Trap',  style: 'trap', cooldown: 6, radius: 1.8, color: 0x88beff, tip: 'Freeze the first chasers through a bottleneck.' },
  gust:    { name: 'Gust',       style: 'instant', cooldown: 3, radius: 4.5, color: 0x6af1e0, tip: 'Fan a wedge of air straight ahead. Strongest against airborne chasers.' },
  gong:    { name: 'Gong',       style: 'instant', cooldown: 6, radius: 2.7, color: 0xff9947, tip: 'Knock nearby players back in every direction. Shatters ice.' },
  magnet:  { name: 'Magnet',     style: 'instant', cooldown: 5, radius: 5, color: 0xff7190, tip: 'Pull the closest chaser toward you, then jump over them.' },
  dash:    { name: 'Dash',       style: 'instant', cooldown: 4, radius: 0, color: 0x42caff, tip: 'Shoot forward, even in midair. Time it to clear a wide gap.' },
  leap:    { name: 'Sky Step',   style: 'instant', cooldown: 5, radius: 0, color: 0xa2ebff, tip: 'Jump again in the air. Rescue a missed landing or set up a stomp.' },
  rush:    { name: 'Hot Feet',   style: 'instant', cooldown: 7, radius: 0, color: 0xff8a54, tip: 'Sprint for two seconds. Chain bunny hops to go even faster.' },
  guard:   { name: 'Parry',      style: 'instant', cooldown: 5, radius: 0, color: 0x69ef9a, tip: 'Reflect the next tag for half a second. Send the chaser flying.' },
  dive:    { name: 'Slam',       style: 'instant', cooldown: 4, radius: 3.3, color: 0xed8ad2, tip: 'Dive onto the roof. The higher you start, the harder the shockwave.' },
} as const satisfies Record<string, Item>;

export type ItemId = keyof typeof ITEMS;
export const ITEM_IDS = Object.keys(ITEMS) as ItemId[];
export type Loadout = [ItemId, ItemId, ItemId];
export const DEFAULT_LOADOUT: Loadout = ['frost', 'gong', 'dash'];
export const SLOT_BUTTONS = [8, 16, 4] as const;
export const CHARGE_TICKS = Math.round(0.65 * TICK_RATE);
export const TAP_TICKS = 7;

export function isLoadout(v: unknown): v is Loadout {
  return Array.isArray(v) && v.length === 3 && new Set(v).size === 3 && v.every(i => ITEM_IDS.includes(i));
}

export interface Point { x: number; y: number; z: number }
export interface Flight extends Point { vx: number; vy: number; vz: number; ticks: number }

// Taps land right behind the runner. Holding adds range and flight time. The same
// fixed-step trajectory is used for the aim marker, including early wall impacts.
export function launch(p: Point & { facing: number }, held: number): Flight {
  const x = Math.sin(p.facing), z = Math.cos(p.facing);
  const c = Math.max(0, Math.min(1, (held - TAP_TICKS) / (CHARGE_TICKS - TAP_TICKS)));
  const ticks = Math.round(12 + c * 24);
  const t = ticks / TICK_RATE;
  const speed = (held <= TAP_TICKS ? -0.85 : 0.6 + c * 8.5) / t;
  return { x: p.x, y: p.y + 0.8, z: p.z, vx: x * speed, vy: 15 * (t + 1 / TICK_RATE) - 0.3 / t, vz: z * speed, ticks };
}

export function advanceFlight(f: Flight, map: GameMap, broken?: ReadonlySet<number>, tick?: number): boolean {
  f.vy -= 30 / TICK_RATE;
  let x = f.x + f.vx / TICK_RATE, z = f.z + f.vz / TICK_RATE;
  const y = f.y + f.vy / TICK_RATE;
  const exit = map.routes && throughDoor(map.routes.doors, f, x, y, z);
  if (exit) { x = exit.x; z = exit.z; }
  const h = map.heightAt(x, z, broken, tick);
  if (y <= h + 0.1) return true;
  f.x = x; f.y = y; f.z = z;
  return --f.ticks <= 0;
}
