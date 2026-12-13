import {
  PLAYER_RADIUS, STEP_HEIGHT, RUN_SPEED, GROUND_ACCEL, GROUND_DECEL, AIR_CONTROL, GRAVITY, FALL_GRAVITY,
  JUMP_VELOCITY, JUMP_CUT, COYOTE_TIME, JUMP_BUFFER, HOP_WINDOW, HOP_GAIN, HOP_MAX, STAB_COOLDOWN, LUNGE_SPEED, LUNGE_TIME,
  TICK_RATE, CHILL_SPEED, PLAYER_HEIGHT, HEAD_JUMP_BOOST, STOMP_BOUNCE, STOMP_MIN_SPEED, BONK_BOUNCE, BONK_KNOCKBACK,
} from './constants';
import { CHARGE_TICKS, DEFAULT_LOADOUT, ITEMS, SLOT_BUTTONS, TAP_TICKS, type ItemId, type Loadout } from './items';
import type { GameMap } from './map';
import { carry, deckAt, floorMotion, fanAt, throughDoor, DOOR_LOCK, FAN_LIFT, FAN_TICKS, type Spot } from './routes';

export const BTN_JUMP = 1;
export const BTN_ACTION = 2; // close-range tag

export interface Input {
  mx: number; // stick, -1..1, already length ≤ 1
  mz: number;
  b: number; // button bitmask
  miss?: boolean; // this lunge tick had no runner near the local player
}

export type Role = 'runner' | 'tagger';

export interface Body {
  tick: number; // last simulated match tick, including during input catch-up
  doorLock: number;
  wind: number;
  coast: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  facing: number; // radians, 0 = +z (towards camera)
  grounded: boolean;
  airTime: number; // since leaving ground (coyote)
  groundTime: number; // since landing (bunny-hop timing)
  jumpBuf: number;
  rising: boolean; // in a jump that can still be cut short by releasing Space
  attackCd: number;
  lunge: number;
  prevB: number;
  cooldowns: [number, number, number]; // fixed ticks, exactly replayed on the client
  aimSlot: number;
  aimTicks: number;
  guard: number;
  rush: number;
  impulse: number; // ticks of committed horizontal motion (dash or knockback)
  diving: boolean;
  climbing: boolean;
  onHead: boolean; // standing on another player (jumping from here is a boost)
  hop: number; // bunny-hop speed multiplier: 1 normal, up to HOP_MAX
}

/** Everything that moves and isn't in the map: other players (solid, with heads to stand on) and broken planks. */
export interface Dyn {
  tick?: number; // server time for this input during catch-up
  bodies: { id: number; x: number; y: number; z: number; role: Role }[];
  broken?: ReadonlySet<number>; // indices into map.bridges that have collapsed
}

/** Per-player conditions the sim needs that are owned by the server (frozen, chilled, role). */
export interface Status {
  role: Role;
  frozen: boolean;
  chilled: boolean;
  kit?: Loadout;
  locked: boolean; // countdown, dead or time up
}

export interface StepEvents {
  route?: 'fan' | 'door' | 'launch';
  jumped: boolean;
  landed: number; // impact speed (0 = no landing this step)
  lunged: boolean;
  pressed: number; // buttons that went down this step
  released: number;
  used: { kind: ItemId; held: number }[];
  bouncedOff: number | null;
  stomped: number | null; // id of the enemy whose head we landed on
}

export function newBody(map: GameMap, x: number, z: number, tick = 0): Body {
  return {
    tick, doorLock: 0, wind: 0, coast: 0,
    x, y: map.heightAt(x, z, undefined, tick), z, vx: 0, vy: 0, vz: 0, facing: 0,
    grounded: true, airTime: 0, groundTime: 1, jumpBuf: 0, rising: false,
    cooldowns: [0, 0, 0], aimSlot: -1, aimTicks: 0, guard: 0, rush: 0, impulse: 0, diving: false, climbing: false,
    attackCd: 0, lunge: 0, prevB: 0, onHead: false, hop: 1,
  };
}

export function stepBody(map: GameMap, s: Body, input: Input, st: Status, dt: number, dyn?: Dyn): StepEvents {
  const ev: StepEvents = { jumped: false, landed: 0, lunged: false, pressed: 0, released: 0, used: [], bouncedOff: null, stomped: null };
  ev.pressed = input.b & ~s.prevB;
  ev.released = s.prevB & ~input.b;
  s.prevB = input.b;
  const prevTick = s.tick;
  s.tick = dyn?.tick ?? prevTick + 1;
  s.doorLock = Math.max(0, s.doorLock - 1);
  s.wind = Math.max(0, s.wind - 1);
  s.coast = Math.max(0, s.coast - 1);

  s.attackCd = Math.max(0, s.attackCd - dt);
  s.lunge = Math.max(0, s.lunge - dt);

  s.guard = Math.max(0, s.guard - 1);
  s.rush = Math.max(0, s.rush - 1);
  s.impulse = Math.max(0, s.impulse - 1);
  const canAct = !st.locked && !st.frozen && !s.diving;
  let mx = canAct ? input.mx : 0;
  let mz = canAct ? input.mz : 0;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  if (len > 0.2) s.facing = Math.atan2(mx, mz);

  if (st.role === 'runner') stepKit(s, ev, st.kit ?? DEFAULT_LOADOUT, canAct);
  if (s.impulse || s.diving || st.frozen || s.grounded) s.wind = s.coast = 0;
  const floor = !st.locked && s.grounded && !s.onHead && s.y === 0 && map.routes
    ? movingFloor(map, s, prevTick) : undefined;

  // A short, committed reach. The server resolves contact.
  if (canAct && !s.impulse && st.role === 'tagger' && (ev.pressed & BTN_ACTION) && s.attackCd <= 0) {
    s.attackCd = STAB_COOLDOWN;
    s.lunge = LUNGE_TIME;
    ev.lunged = true;
    const fx = Math.sin(s.facing), fz = Math.cos(s.facing);
    const along = s.vx * fx + s.vz * fz;
    const boost = Math.max(0, LUNGE_SPEED - Math.max(0, along));
    s.vx += fx * boost;
    s.vz += fz * boost;
  }

  // Horizontal: snap up to speed, short slide when letting go, near-full steering in the air
  if (s.lunge <= 0 && !s.impulse && !s.diving && s.wind <= 7) {
    const aiming = s.aimSlot >= 0;
    const cap = aiming ? 0 : RUN_SPEED * (st.chilled ? CHILL_SPEED : 1) * s.hop * (s.rush ? 1.4 : 1);
    const tx = mx * cap, tz = mz * cap;
    if (s.grounded) {
      // Dropping a quick throw behind you mustn't cost you the run-up to a jump.
      // Preserve forward momentum during the tap. Turning to aim still plants you.
      const glide = aiming && s.aimTicks <= TAP_TICKS && s.vx * mx + s.vz * mz > 0;
      const rate = aiming ? (glide ? 0 : 12) : len > 0.2 ? GROUND_ACCEL : GROUND_DECEL;
      const k = 1 - Math.exp(-rate * dt);
      s.vx += (tx - s.vx) * k;
      s.vz += (tz - s.vz) * k;
    } else if (len > 0.2 && !aiming) {
      // Preserve speed through a turn. A hard reversal must let the velocity
      // pass through zero, even on a keyboard with just one axis held.
      const k = 1 - Math.exp(-(s.wind ? 5 : AIR_CONTROL) * dt);
      const oldSpeed = s.vx * tx + s.vz * tz < 0 ? 0 : Math.hypot(s.vx, s.vz);
      s.vx += (tx - s.vx) * k;
      s.vz += (tz - s.vz) * k;
      const newSpeed = Math.hypot(s.vx, s.vz);
      const keep = s.coast ? oldSpeed : Math.min(oldSpeed, cap);
      if (newSpeed < keep && newSpeed > 1e-6) { s.vx *= keep / newSpeed; s.vz *= keep / newSpeed; }
    }
  }
  if (st.frozen) { s.vx = 0; s.vz = 0; s.hop = 1; s.jumpBuf = 0; s.impulse = 0; }

  // Push into a yellow ladder to climb, release to hang. Jump, steer away,
  // freeze or take a hit to detach. A falling runner can catch the lower rungs.
  const ladder = canAct && !s.impulse && !s.rising && (s.climbing || mz < -0.35)
    ? map.ladders?.find(l => Math.abs(s.x - l.x) < 0.63 && s.z >= l.z && s.z < l.z + 0.71
      && s.y >= l.foot - 0.1 && s.y < l.top - STEP_HEIGHT) : undefined;
  s.climbing = !!ladder && mz < 0.25 && Math.abs(mx) < 0.85;
  if (ladder && s.climbing && !(ev.pressed & BTN_JUMP)) {
    s.x += (ladder.x - s.x) * 0.35;
    s.z = ladder.z + PLAYER_RADIUS;
    s.vx = s.vz = 0;
    // A lower ladder is a recovery, so it carries you back into play once
    // grabbed. On forts you can hang, sell a climb and spring sideways.
    const climb = ladder.foot < 0 ? 1 : Math.max(0, -mz);
    s.vy = climb * (st.chilled ? 2.8 : 5.7);
    s.y += s.vy * dt;
    s.grounded = s.onHead = false;
    s.airTime = 0;
    if (s.y >= ladder.top - STEP_HEIGHT) {
      s.y = ladder.top;
      s.z = ladder.z - 0.06;
      s.grounded = true;
      s.climbing = false;
      s.vy = 0;
      s.groundTime = 0;
    }
    if (dyn) {
      ev.bouncedOff = collideBodies(s, dyn, st.role);
      collideWalls(map, s, dyn.broken);
    }
    return ev;
  }
  if (ladder && ev.pressed & BTN_JUMP) {
    s.climbing = false;
    s.vy = 0;
    s.airTime = 0;
    s.vx = mx * RUN_SPEED;
    s.vz = mz * RUN_SPEED;
  }

  // Jump with a short buffer (a press just before touching down fires on landing) + coyote time
  if (s.grounded) s.groundTime += dt; else s.airTime += dt;
  if (canAct && (ev.pressed & BTN_JUMP)) s.jumpBuf = JUMP_BUFFER;
  else s.jumpBuf = Math.max(0, s.jumpBuf - dt);
  if (s.grounded && s.groundTime > HOP_WINDOW) s.hop = 1; // lingered on the ground: hop speed gone

  if (canAct && s.jumpBuf > 0 && (s.grounded || s.airTime < COYOTE_TIME) && s.vy <= 0.01) {
    // Hopping again right as you land builds speed (bunny hop)
    if (s.grounded && s.groundTime <= HOP_WINDOW) s.hop = Math.min(HOP_MAX, s.hop + HOP_GAIN);
    const drum = s.y < STEP_HEIGHT && map.drumAt?.(s.x, s.z);
    s.vy = JUMP_VELOCITY * (s.onHead ? HEAD_JUMP_BOOST : drum ? 1.67 : 1);
    s.onHead = false;
    s.rising = !drum;
    s.grounded = false;
    s.airTime = COYOTE_TIME;
    s.jumpBuf = 0;
    ev.jumped = true;
    if (floor) {
      s.vx += floor.x / dt;
      s.vz += floor.z / dt;
      s.coast = 31;
      if (Math.hypot(s.vx, s.vz) > RUN_SPEED + 1) ev.route = 'launch';
    }
  }

  // Jump from a grill or hop into the updraft. Walking past it sells a fake.
  if (map.routes && canAct && !s.wind && !s.impulse && !s.grounded && s.y >= 0 && s.y < 1.15 && s.vy > 0) {
    const fan = fanAt(map.routes.fans, s.x, s.z);
    if (fan) {
      s.wind = FAN_TICKS;
      s.vx = (fan.to.x - s.x) / (FAN_TICKS * dt);
      s.vz = (fan.to.z - s.z) / (FAN_TICKS * dt);
      s.vy = FAN_LIFT;
      s.rising = false;
      s.coast = 0;
      ev.route = 'fan';
    }
  }

  // Variable height: let go of Space on the way up for a short hop
  if (s.rising && (!(input.b & BTN_JUMP) || s.vy <= 0)) {
    if (s.vy > 0) s.vy *= JUMP_CUT;
    s.rising = false;
  }

  // Integrate horizontal, then push out of anything taller than a step
  const x = s.x + s.vx * dt + (s.grounded && floor ? floor.x : 0);
  const z = s.z + s.vz * dt + (s.grounded && floor ? floor.z : 0);
  const exit = !s.doorLock && !st.locked && map.routes && throughDoor(map.routes.doors, s, x, s.y, z);
  if (exit) {
    s.x = exit.x;
    s.z = exit.z;
    s.doorLock = DOOR_LOCK;
    ev.route = 'door';
  } else {
    s.x = x;
    s.z = z;
  }
  collideWalls(map, s, dyn?.broken);
  if (dyn) {
    ev.bouncedOff = collideBodies(s, dyn, st.role);
    collideWalls(map, s, dyn.broken);
  }

  // Vertical: the ground is the map (minus broken planks) or a head we're above
  let ground = map.heightAt(s.x, s.z, dyn?.broken, s.tick);
  const head = dyn ? headUnder(s, dyn) : null;
  const headTop = head ? head.y + PLAYER_HEIGHT : -Infinity;
  if (headTop > ground) ground = headTop;
  const onHeadNow = head !== null && headTop >= ground - 1e-6;
  if (s.grounded) {
    // A head can rise under you (they jumped): get carried up rather than fall through
    const reach = onHeadNow ? 0.6 : STEP_HEIGHT;
    if (ground >= s.y - STEP_HEIGHT && ground <= s.y + reach) {
      s.y = ground; // follow steps and small drops
      s.vy = 0;
    } else {
      s.grounded = false; // walked off an edge
      s.airTime = 0;
    }
  }
  if (!s.grounded) {
    s.vy -= (s.vy > 0 ? GRAVITY : FALL_GRAVITY) * dt;
    const ny = s.y + s.vy * dt;
    if (s.vy <= 0 && ny <= ground && s.y >= ground - STEP_HEIGHT) {
      if (onHeadNow && head!.role !== st.role && st.role === 'runner' && -s.vy >= STOMP_MIN_SPEED) {
        // Runner stomps a tagger: bounce off (the server stuns them)
        ev.stomped = head!.id;
        s.y = ground;
        s.vy = STOMP_BOUNCE;
        s.airTime = COYOTE_TIME;
      } else if (onHeadNow && head!.role !== st.role) {
        // Tagger on a runner's head: bonk, knocked back the way they came (no standing on runners)
        s.y = ground;
        ev.bouncedOff = head!.id;
        s.impulse = 9;
        s.vy = BONK_BOUNCE;
        s.vx *= -BONK_KNOCKBACK;
        s.vz *= -BONK_KNOCKBACK;
        s.airTime = COYOTE_TIME;
      } else {
        ev.landed = -s.vy;
        s.y = ground;
        s.vy = 0;
        s.grounded = true;
        s.rising = false;
        s.groundTime = 0;
      }
    } else {
      s.y = ny;
    }
  }
  s.onHead = s.grounded && onHeadNow;
  if (s.diving && (s.grounded || ev.stomped !== null)) {
    s.diving = false;
    ev.used.push({ kind: 'dive', held: Math.max(0, ev.landed - 9) });
    ev.landed = 0;
  }

  return ev;
}

function movingFloor(map: GameMap, s: Body, prevTick: number): Spot | undefined {
  const floor = floorMotion(map.routes, s.x, s.z);
  if (floor || map.buildingAt(s.x, s.z)) return floor;
  const deck = deckAt(map.routes.decks, s.x, s.z, prevTick);
  if (!deck || s.tick === prevTick) return;
  // Carry the rider across missed poses first. Only the last tick of
  // motion should contribute velocity if this input is a jump.
  if (s.tick > prevTick + 1) {
    const delta = carry(deck, s.x, s.z, s.tick - 1, prevTick);
    if (delta) { s.x += delta.x; s.z += delta.z; }
  }
  return carry(deck, s.x, s.z, s.tick);
}

/** The highest other player whose head is right under us (and that we're above). */
function headUnder(s: Body, dyn: Dyn): Dyn['bodies'][number] | null {
  let best: Dyn['bodies'][number] | null = null;
  for (const o of dyn.bodies) {
    if (Math.hypot(o.x - s.x, o.z - s.z) >= PLAYER_RADIUS * 1.25) continue;
    if (s.y < o.y + PLAYER_HEIGHT - STEP_HEIGHT) continue; // we're beside them, not on top
    if (!best || o.y > best.y) best = o;
  }
  return best;
}

/** Other players are solid cylinders: push out of any we overlap in height. */
function collideBodies(s: Body, dyn: Dyn, role: Role): number | null {
  let blocker: number | null = null;
  const min = PLAYER_RADIUS * 2;
  for (const o of dyn.bodies) {
    if (s.y >= o.y + PLAYER_HEIGHT - 0.1 || o.y >= s.y + PLAYER_HEIGHT - 0.1) continue; // one is on top of the other
    const dx = s.x - o.x, dz = s.z - o.z;
    const d = Math.hypot(dx, dz);
    if (d >= min) continue;
    const nx = d > 1e-6 ? dx / d : 1, nz = d > 1e-6 ? dz / d : 0;
    s.x = o.x + nx * min;
    s.z = o.z + nz * min;
    const vn = s.vx * nx + s.vz * nz;
    if (!s.grounded && vn < -1.6 && role === 'tagger' && o.role === 'runner') blocker = o.id;
    if (vn < 0) { s.vx -= vn * nx; s.vz -= vn * nz; } // stop dead against them (no sliding through)
  }
  return blocker;
}

function collideWalls(map: GameMap, s: Body, broken?: ReadonlySet<number>): void {
  const r = PLAYER_RADIUS;
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    for (let i = 0; i < map.solids.length; i++) {
      const w = map.solids[i];
      if (broken?.size && broken.has(i - map.buildings.length)) continue;
      if (w.top <= s.y + STEP_HEIGHT) continue;
      const cx = Math.max(w.x0, Math.min(s.x, w.x1));
      const cz = Math.max(w.z0, Math.min(s.z, w.z1));
      const dx = s.x - cx, dz = s.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= r * r) continue;
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        const nx = dx / d, nz = dz / d;
        s.x = cx + nx * r;
        s.z = cz + nz * r;
        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) { s.vx -= vn * nx; s.vz -= vn * nz; }
      } else {
        // Centre is inside the box: leave by the shallowest side
        const pen = [s.x - w.x0, w.x1 - s.x, s.z - w.z0, w.z1 - s.z];
        const m = pen.indexOf(Math.min(...pen));
        if (m === 0) { s.x = w.x0 - r; s.vx = Math.min(0, s.vx); }
        if (m === 1) { s.x = w.x1 + r; s.vx = Math.max(0, s.vx); }
        if (m === 2) { s.z = w.z0 - r; s.vz = Math.min(0, s.vz); }
        if (m === 3) { s.z = w.z1 + r; s.vz = Math.max(0, s.vz); }
      }
      moved = true;
    }
    if (!moved) break;
  }
}

export function copyBody(s: Body): Body {
  return { ...s, cooldowns: [...s.cooldowns] };
}

function stepKit(s: Body, ev: StepEvents, kit: Loadout, canAct: boolean): void {
  for (let i = 0; i < kit.length; i++) {
    if (s.cooldowns[i] > 0) s.cooldowns[i]--;
  }
  if (!canAct) {
    s.aimSlot = -1;
    s.aimTicks = 0;
    return;
  }
  if (s.aimSlot >= 0) {
    if (ev.released & SLOT_BUTTONS[s.aimSlot]) {
      const kind = kit[s.aimSlot];
      ev.used.push({ kind, held: s.aimTicks });
      s.cooldowns[s.aimSlot] = ITEMS[kind].cooldown * TICK_RATE;
      s.aimSlot = -1;
      s.aimTicks = 0;
    } else s.aimTicks = Math.min(CHARGE_TICKS, s.aimTicks + 1);
  }
  for (let i = 0; i < kit.length; i++) {
    if (!(ev.pressed & SLOT_BUTTONS[i]) || s.cooldowns[i]) continue;
    const kind = kit[i];
    if (ITEMS[kind].style === 'throw') {
      if (s.aimSlot < 0) { s.aimSlot = i; s.aimTicks = 1; }
      continue;
    }
    s.cooldowns[i] = ITEMS[kind].cooldown * TICK_RATE;
    switch (kind) {
      case 'dash':
        s.vx = Math.sin(s.facing) * 16;
        s.vz = Math.cos(s.facing) * 16;
        s.impulse = 11;
        if (!s.grounded) s.vy = Math.max(1.5, s.vy);
        break;
      case 'leap':
        s.vy = JUMP_VELOCITY * 1.2;
        s.grounded = s.rising = s.onHead = s.diving = false;
        s.airTime = COYOTE_TIME;
        break;
      case 'rush': s.rush = 2 * TICK_RATE; break;
      case 'guard': s.guard = TICK_RATE / 2; break;
      case 'dive':
        if (!s.grounded) {
          s.diving = true;
          s.rising = false;
          s.vy = -9;
          s.vx = s.vz = 0;
          continue; // impact is emitted on landing
        }
        break;
    }
    ev.used.push({ kind, held: 0 });
  }
}
