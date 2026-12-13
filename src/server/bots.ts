// Bots play through normal inputs. Decisions are staggered and jumps commit, so a
// runner can sell a turn, turn back or drop something on the landing.
import { navFor, steerTo, type Nav, type NavEdge } from '../shared/nav';
import type { GameMap, Ladder } from '../shared/map';
import { BTN_ACTION, BTN_JUMP, type Body, type Input } from '../shared/sim';
import { STAB_HEIGHT, STOMP_BOUNCE, TICK_RATE, PLAYER_RADIUS, RUN_SPEED } from '../shared/constants';
import { deckAt, floorMotion } from '../shared/routes';
import { enter, openAt, readExit, shortcuts, traverse, type Crossing, type Shortcut } from './shortcuts';
import { ITEMS, SLOT_BUTTONS, type Loadout } from '../shared/items';
import type { BotLevel } from '../shared/rules';
import type { Match, MPlayer } from './match';

export const BOT_KITS: Loadout[] = [
  ['frost', 'gong', 'leap'], ['peel', 'rush', 'bubble'], ['syrup', 'spring', 'dash'],
  ['mine', 'guard', 'flash'], ['fan', 'leap', 'gust'], ['pop', 'snare', 'rush'],
];

type Spot = { x: number; z: number };
type Goal = Spot & { node: number };
const still = (): Input => ({ mx: 0, mz: 0, b: 0 });
const distance = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.z - b.z);
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));

// Decision times in ticks. Every level has the same movement, tag reach and
// cooldowns. Even a hard chaser telegraphs the tag and can be sidestepped.
const SKILL = {
  Easy:   { rethink: 18, windup: 31, commit: 18, escape: 30, itemPause: 8 },
  Normal: { rethink: 7,  windup: 20, commit: 10, escape: 18, itemPause: 4 },
  Hard:   { rethink: 4,  windup: 16, commit: 8,  escape: 10, itemPause: 1.5 },
};

export class Brain {
  private readonly skill: typeof SKILL[BotLevel];

  constructor(readonly difficulty: BotLevel = 'Normal') {
    this.skill = SKILL[difficulty];
  }

  target = 0;
  tagTarget = 0;
  private plan: Goal | null = null;
  private edge: NavEdge | null = null;
  private approach: NavEdge | null = null;
  private jumping = false;
  private origin = -1;
  private thinkIn = 0;
  private useIn = 0;
  private swingIn = 0;
  private swingX = 0;
  private swingZ = 0;
  private lastX = 0;
  private lastZ = 0;
  private stuck = 0;
  private lastRoof = -1;
  private roof = -1;
  private anchor: Spot = { x: 0, z: 0 };
  private circling = 0;
  private detour = 0;
  private tower: { up: Ladder; across: Ladder; ticks: number } | null = null;
  private crossing: Crossing | null = null;
  private steerUntil = 0;
  private nextDodge = 0;
  private readUntil = 0;
  private nextShortcut = 0;
  private move = still();
  private nav!: Nav;

  get winding(): boolean { return this.swingIn > 0; }

  reset(): void {
    this.plan = this.edge = this.approach = null;
    this.jumping = false;
    this.thinkIn = this.stuck = this.target = this.tagTarget = this.swingIn = 0;
    this.lastRoof = this.roof = -1;
    this.circling = this.detour = 0;
    this.tower = null;
    this.crossing = null;
    this.steerUntil = this.nextDodge = 0;
    this.readUntil = this.nextShortcut = 0;
    this.useIn = 40 + Math.floor(Math.random() * 150);
    this.move = still();
  }

  think(m: Match, me: MPlayer): Input {
    this.nav = navFor(m.map);
    const b = me.body;
    if (me.frozen > 0 || me.stun > 0 || me.blind > 0.3 || m.phase !== 'chase') {
      this.swingIn = this.tagTarget = this.thinkIn = 0;
      this.plan = this.edge = this.approach = this.tower = null;
      this.crossing = null;
      this.steerUntil = 0;
      this.readUntil = 0;
      this.jumping = false;
      this.circling = this.detour = 0;
      return still();
    }
    if (b.wind) {
      this.steerUntil = 0;
      this.edge = this.approach = this.crossing = this.plan = null;
      this.jumping = false;
      return still();
    }

    if (b.grounded && Math.hypot(b.x - this.lastX, b.z - this.lastZ) < 0.014) this.stuck++;
    else this.stuck = 0;
    this.lastX = b.x; this.lastZ = b.z;
    if (this.stuck > 20) {
      this.edge = this.plan = null;
      this.jumping = false;
      this.thinkIn = 0;
    }
    const foes = m.players.filter(p => p !== me && p.connected && p.alive && p.role !== me.role && !p.prot);
    let near: MPlayer | undefined, gap = Infinity;
    for (const p of foes) {
      const d = distance(p.body, b);
      if (d < gap) { gap = d; near = p; }
    }
    const here = this.surface(b);
    if (b.impulse) this.steerUntil = 0;
    if (m.tick < this.steerUntil) return this.move;
    // A landing lane can end right on someone's head. The bounce never
    // sets grounded, so steering back to the same spot repeats the stomp.
    const rebounding = me.role === 'runner' && !b.grounded && b.vy === STOMP_BOUNCE;
    const pinned = me.role === 'tagger' && me.resist > 0 && b.grounded && gap < 1
      && near && !near.body.grounded && near.body.y > b.y + .8;
    if ((rebounding || pinned) && !b.impulse && here >= 0 && here < this.nav.roofs.length) {
      const roof = this.nav.roofs[here];
      const center = { x: roof.cx, z: roof.cz };
      const exit = distance(b, center) > 2 ? center : this.nav.openSpot(roof);
      const move = steerTo(m.map, b, exit.x, exit.z, 1, false, m.broken);
      return this.commit({ ...move, b: 0 }, m.tick + (rebounding ? 18 : 13));
    }
    if (b.grounded && here >= 0 && here < this.nav.roofs.length && here !== this.roof) {
      this.lastRoof = this.roof;
      this.roof = here;
      this.approach = null;
      this.thinkIn = 0;
      // Beginners get a chance to close the gap at each landing. Keep
      // full speed for the crossing itself, even on the longest jumps.
      if (this.difficulty === 'Easy' && me.role === 'runner' && this.lastRoof >= 0
        && !b.impulse && !floorMotion(m.map.routes, b.x, b.z)) {
        return this.commit(still(), m.tick + 15 + me.id % 6);
      }
    }
    // A bot can be moving every frame and still be shuffling around a corner.
    // Pick a short, clear approach on this roof if progress has stalled.
    if (!this.circling || distance(this.anchor, b) > 1.15 || b.climbing) {
      this.anchor = { x: b.x, z: b.z };
      this.circling = 0;
    }
    if (++this.circling >= 60 && b.grounded && here >= 0 && here < this.nav.roofs.length
        && (me.role === 'runner' || gap > 1.6)) {
      this.circling = this.stuck = 0;
      this.edge = this.tower = null;
      this.crossing = null;
      this.jumping = false;
      this.plan = { ...this.nav.openSpot(this.nav.nodes[here]), node: here };
      this.thinkIn = this.detour = 26;
    }
    if (this.detour && (--this.detour === 0 || gap < 2)) {
      this.plan = null;
      this.thinkIn = this.detour = 0;
    }
    if (me.role === 'tagger') {
      // Start the tell early enough to read over a network. Follow one runner
      // through the first part, then commit to the final line, even at a ledge.
      if (b.impulse) this.swingIn = this.tagTarget = 0;
      if (this.swingIn) {
        const tag = --this.swingIn === 0 ? BTN_ACTION : 0;
        // Hold the lower rung. Climbing through a hanging runner knocks
        // the chaser sideways and it would finish its tag on the ground.
        if (b.climbing) return { mx: 0, mz: 0, b: tag };
        const mark = foes.find(p => p.id === this.tagTarget);
        if (mark && this.swingIn >= this.skill.commit) {
          const d = distance(b, mark.body) || 1;
          this.swingX = (mark.body.x - b.x) / d;
          this.swingZ = (mark.body.z - b.z) / d;
        }
        return { mx: this.swingX, mz: this.swingZ, b: tag };
      }
      const reach = b.climbing && near?.body.climbing ? 1.18 : .95;
      if (near && gap < 1.96 && !b.attackCd && !b.impulse && Math.abs(near.body.y - b.y) < reach
        && m.map.lineOfSight(b.x, b.y + STAB_HEIGHT, b.z, near.body.x, near.body.y + STAB_HEIGHT, near.body.z, m.broken)) {
        this.swingIn = this.skill.windup + me.id % 5;
        this.tagTarget = near.id;
        this.swingX = (near.body.x - b.x) / (gap || 1);
        this.swingZ = (near.body.z - b.z) / (gap || 1);
        if (b.climbing) return still();
      }
    }

    if (me.role === 'runner' && this.difficulty === 'Hard') {
      // Commit to the dodge once airborne. A chaser who brakes early can
      // turn and meet us at the landing instead of following the fake.
      if (near && gap < 2.8 && m.tick >= this.nextDodge && b.grounded && b.y === 0 && !b.impulse
        && !me.chilled && !b.rush && !this.crossing?.committed && !this.jumping && !this.tower && !(b.prevB & BTN_JUMP)) {
        const dodge = this.sidestep(m, me, near, foes);
        if (dodge) {
          this.nextDodge = m.tick + 180;
          return this.commit(dodge, m.tick + 24);
        }
      }
    }

    if (this.crossing) {
      const input = traverse(m.map, b, this.crossing, m.tick);
      if (input) return input;
      this.crossing = this.plan = null;
      this.thinkIn = 0;
      this.nextShortcut = m.tick + 40;
    }
    if (b.grounded && here < 0 && deckAt(m.map.routes.decks, b.x, b.z, m.tick - 1)) {
      // Landed on a moving toy after a shove or a missed jump. Aim for
      // solid ground, even if the earlier plan was interrupted.
      const exits = shortcuts(m.map).filter(r => r.deck && distance(b, r.deck) < 4);
      const best = exits.sort((a, c) => distance(b, a.end) - distance(b, c.end))[0];
      if (best) return { ...steerTo(m.map, b, best.end.x, best.end.z), b: BTN_JUMP };
    }

    // Sample the world at about human reaction speed. Locked-in leaps ignore replans.
    if (--this.thinkIn <= 0 || !this.plan) {
      this.thinkIn = this.skill.rethink + me.id % 7;
      if (me.role === 'tagger') this.hunt(m, me, foes, here);
      else this.escape(m, me, foes, here, gap);
      if (b.grounded && !b.impulse && !me.chilled && !this.jumping && !this.tower && !this.detour && m.tick >= this.nextShortcut) {
        const path = this.pickShortcut(m, me, foes, here, gap);
        if (path) {
          this.crossing = enter(path, b, m.tick);
          this.edge = this.approach = null;
          const input = traverse(m.map, b, this.crossing, m.tick);
          if (input) return input;
          this.crossing = null;
        }
      }
    }
    const input = this.navigate(m, me, here);
    if (me.role === 'runner' && near && !b.impulse) {
      this.useIn--;
      const range = this.difficulty === 'Easy' ? 2.4 : 4.5;
      if (this.useIn <= 0 && gap < range) this.trick(me, near, input, gap);
      else if (this.difficulty === 'Hard' && gap < 2 && b.aimSlot < 0 && Math.abs(near.body.y - b.y) < 1) {
        // Keep a defensive slot in reserve for a chaser rushing straight in.
        // Bait it from outside tag range, then close when the effect wears off.
        const c = near.body;
        if ((b.x - c.x) * c.vx + (b.z - c.z) * c.vz > gap * 2) {
          const slot = me.kit.findIndex((k,i) => !b.cooldowns[i] && (k === 'guard' || k === 'gong'));
          if (slot >= 0) input.b |= SLOT_BUTTONS[slot];
        }
      }
    }
    return input;
  }

  private surface(b: Body): number {
    // Tall obstacles and low props both belong to the roof under them.
    const building = this.nav.map.buildingAt(b.x, b.z);
    if (building) return this.nav.map.buildings.indexOf(building);
    return this.nav.nodeAt(b.x, b.z, b.y)?.id ?? -1;
  }

  private commit(move: Input, until: number): Input {
    this.crossing = this.edge = this.approach = this.plan = this.tower = null;
    this.jumping = false;
    this.thinkIn = this.circling = this.detour = this.swingIn = this.tagTarget = 0;
    this.steerUntil = until;
    this.move = move;
    return move;
  }

  private sidestep(m: Match, me: MPlayer, near: MPlayer, foes: MPlayer[]): Input | null {
    const b = me.body, c = near.body;
    const d = distance(b, c);
    if (d < .9 || Math.abs(c.y - b.y) > 1 || floorMotion(m.map.routes, b.x, b.z) || m.map.drumAt(b.x, b.z)) return null;
    const dx = (b.x - c.x) / d, dz = (b.z - c.z) / d;
    // React only to a visible, closing run. No button or cooldown reads.
    if (c.vx * dx + c.vz * dz < 2 || (c.vx - b.vx) * dx + (c.vz - b.vz) * dz < 1
      || !m.map.lineOfSight(b.x, .6, b.z, c.x, c.y + .6, c.z, m.broken)) return null;
    let best = 1.5, pick: Input | null = null;
    for (const sign of [-1, 1]) {
      const mx = .44 * dx + sign * .89 * dz, mz = .44 * dz - sign * .89 * dx;
      const x = b.x + mx * 3.6, z = b.z + mz * 3.6;
      if (!m.map.buildingAt(x, z) || m.map.heightAt(x, z) !== 0 || !m.map.lineOfSight(b.x, 1.3, b.z, x, 1.3, z)) continue;
      const room = Math.min(...foes.map(p => Math.hypot(x - p.body.x - p.body.vx * .45, z - p.body.z - p.body.vz * .45)));
      if (room > best) { best = room; pick = { mx, mz, b: BTN_JUMP }; }
    }
    return pick;
  }

  private hunt(m: Match, me: MPlayer, foes: MPlayer[], here: number): void {
    if (m.tick < this.readUntil && this.plan && foes.some(p => p.id === this.target)) return;
    let pick: MPlayer | undefined, best = Infinity;
    const b = me.body;
    for (const p of foes) {
      const d = distance(b, p.body);
      const crowd = m.players.filter(q => q.alive && q !== me && q.brain?.target === p.id && q.role === me.role).length;
      const cost = d < 3.2 ? d - 15 : d + crowd * 3.6 - (p.id === this.target ? 3.5 : 0);
      if (cost < best) { best = cost; pick = p; }
    }
    if (!pick) {
      this.target = 0;
      if (here >= 0 && (!this.plan || distance(this.plan, b) < 1)) this.plan = this.patrol(here);
      return;
    }
    this.target = pick.id;
    const t = pick.body;
    const d = distance(b, t);
    // Pursuers follow the heels, cutters lead the run and sentries approach
    // an exit from the side. Everyone closes straight in when within reach.
    const tactic = this.difficulty === 'Easy' ? me.id % 2 : me.id % 4;
    if (d > 3 && tactic >= 2) {
      const exit = readExit(m.map, t, m.tick);
      if (exit && distance(b, exit.end) < d + 6) {
        const side = tactic === 2 ? .72 : -.72;
        const x = exit.end.x + side;
        const z = exit.end.z + (exit.kind === 'door' ? Math.sign(t.vz) * 1.05 : 0);
        const safe = m.map.buildingAt(x, z) === m.map.buildings[exit.to] && m.map.heightAt(x, z) === 0;
        this.plan = { x: safe ? x : exit.end.x, z: safe ? z : exit.end.z, node: exit.to };
        // The commitment outlasts a last-second turn away from the entrance.
        this.readUntil = m.tick + Math.round(25 + 5 * distance(t, exit.start));
        return;
      }
    }
    const lead = d < 3 ? 0.045 : this.difficulty === 'Hard' ? [0.15, 0.36, 0.58, 0.82][tactic] : [0.08, 0.25, 0.58, 0.82][tactic];
    const side = d > 5 && tactic >= 2 ? (tactic === 2 ? 1 : -1) * 1.4 : 0;
    let x = t.x + t.vx * lead + side * t.vz / 6;
    let z = t.z + t.vz * lead - side * t.vx / 6;
    let node = this.nav.map.buildingAt(x, z);
    if (!node) {
      node = this.nav.map.buildingAt(t.x, t.z);
      if (!node) {
        // Aim for the far side of the gap if their jump is still in flight.
        node = this.nav.map.buildingAt(t.x + t.vx * 0.4, t.z + t.vz * 0.4);
        if (!node) return;
      }
    }
    x = clamp(x, node.x0 + 0.3, node.x1 - 0.3);
    z = clamp(z, node.z0 + 0.3, node.z1 - 0.3);
    const id = this.nav.map.buildings.indexOf(node);
    if (here === id && t.y >= 1.8 && b.y + 1.2 < t.y) {
      const ladder = this.nav.map.ladders.find(l => l.top > 1 && Math.abs(t.x - l.x) < 1.8 && t.z <= l.z + 0.6 && t.z > l.z - 2.8);
      if (ladder) {
        const aligned = Math.abs(b.x - ladder.x) < 0.45 && b.z > ladder.z && b.z < ladder.z + 1.3;
        x = ladder.x;
        z = ladder.z + (aligned ? -0.5 : 0.9);
      }
    }
    this.plan = { x, z, node: id };
  }

  private pickShortcut(m: Match, me: MPlayer, foes: MPlayer[], here: number, gap: number): Shortcut | undefined {
    const b = me.body;
    if (!this.plan || here < 0 || gap < 1.8 || b.doorLock) return;
    const chasing = me.role === 'tagger';
    let best = 0, choice: Shortcut | undefined;
    for (const r of shortcuts(m.map)) {
      if (r.from !== here) continue;
      const approach = distance(b, r.start);
      if (approach > 7 || !openAt(r, m.tick + approach * TICK_RATE / RUN_SPEED)) continue;
      if (!m.map.lineOfSight(b.x, 1.3, b.z, r.start.x, 1.3, r.start.z)) continue;
      const crowd = m.players.filter(p => p !== me && p.alive && p.role === me.role && p.brain?.crossing?.path === r).length;
      if (crowd >= 2) continue;
      let score = -approach - crowd * 3.2;
      if (chasing) {
        const saving = distance(this.plan, b) - distance(this.plan, r.end);
        const duration = r.kind === 'door' ? 1 : r.kind === 'book' ? 7 : 4;
        score += saving - duration + (r.to === this.plan.node ? 2 : 0);
      } else {
        if (foes.some(p => distance(p.body, r.end) < 3 || distance(p.body, r.start) < approach * .81)) continue;
        score += 4.8 + (gap < 7 ? 1.8 : 0) + (r.to === this.plan.node ? 2 : 0) - (r.to === this.lastRoof ? 4 : 0);
      }
      if (score > best) { best = score; choice = r; }
    }
    return choice;
  }

  private patrol(here: number): Goal {
    const next = this.nav.nodes[here].edges.filter(e => e.to < this.nav.roofs.length);
    const n = this.nav.nodes[next[Math.floor(Math.random() * next.length)]?.to ?? here];
    return { ...this.nav.openSpot(n), node: n.id };
  }

  private escape(m: Match, me: MPlayer, foes: MPlayer[], here: number, gap: number): void {
    if (here < 0 || this.jumping || this.tower) return;
    const b = me.body;
    if (this.plan && this.plan.node !== here && this.stuck <= 20 && gap > 4) return;
    const exits = new Set(this.nav.nodes[here].edges.filter(e => e.to < this.nav.roofs.length).map(e => e.to));
    let best = -Infinity;
    for (const id of exits) {
      const n = this.nav.nodes[id];
      let clearance = 18, crowd = 0;
      for (const p of foes) {
        const lead = this.difficulty === 'Hard' ? .5 : 0;
        clearance = Math.min(clearance, Math.hypot(n.cx - p.body.x - p.body.vx * lead, n.cz - p.body.z - p.body.vz * lead));
      }
      for (const p of m.players) if (p.role === me.role && Math.hypot(n.cx - p.body.x, n.cz - p.body.z) < 6) crowd++;
      const lane = this.nav.lane(here, id, b, { x: n.cx, z: n.cz }, 0);
      if (!lane) continue;
      const from = { x: lane.rx, z: lane.rz };
      const risk = this.difficulty !== 'Easy' && foes.some(p => distance(p.body, from) < distance(b, from) * 0.8 && distance(p.body, b) < 7);
      const score = clearance - distance(b, from) * 0.65 - crowd * 1.8 + Math.random() * 2.2
        + (this.plan?.node === id ? 3 : 0) - (id === this.lastRoof ? 4 : 0) - (risk ? 9 : 0);
      if (score <= best) continue;
      best = score;
      this.plan = { x: n.cx, z: n.cz, node: id };
    }
    if (best === -Infinity) this.plan = this.patrol(here);
    // Try the high route when an adjacent fort spans this alley. Other
    // runners can still take the ruler or jump below at the same time.
    if (this.plan && this.plan.node !== here && me.id % 3 !== 0 && !me.chilled) {
      for (const up of m.map.ladders) {
        if (up.top < 1 || distance(b, up) > 6 || b.z < up.z - 0.1 || m.map.buildingAt(up.x, up.z) !== m.map.buildings[here]) continue;
        const across = m.map.ladders.find(l => l !== up && l.top === up.top && Math.abs(l.z - up.z) < 0.5
          && distance(l, up) < 5.4 && m.map.buildingAt(l.x, l.z) === m.map.buildings[this.plan!.node]);
        if (across) { this.tower = { up, across, ticks: 0 }; break; }
      }
    }
    this.thinkIn = gap < 4 ? this.skill.escape : 34;
  }

  private trick(me: MPlayer, near: MPlayer, input: Input, gap: number): void {
    const b = me.body;
    const kit = me.kit;
    const index = kit.findIndex((kind, i) => {
      if (b.cooldowns[i]) return false;
      switch (kind) {
        case 'leap': return !b.grounded && b.vy < 0;
        case 'dash': return this.jumping && !b.grounded;
        case 'guard': return gap < 1.5;
        case 'gong': case 'gust': return gap < 2.6;
        case 'rush': return true;
        default: return b.grounded && gap < (ITEMS[kind].style === 'trap' ? 4.5 : 3.1);
      }
    });
    if (index < 0) return;
    const kind = kit[index];
    if (kind === 'gust') {
      input.mx = (near.body.x - b.x) / (gap || 1);
      input.mz = (near.body.z - b.z) / (gap || 1);
    }
    input.b |= SLOT_BUTTONS[index];
    // Throwables release next tick as a quick drop. Leave a window for a follow-up.
    const followUp = this.difficulty !== 'Easy' && (kind === 'frost' || kind === 'bubble');
    this.useIn = followUp ? 19 : Math.floor(TICK_RATE * (this.skill.itemPause + Math.random() * 3));
  }

  // Look for friends in the run-up or coming the other way. A small
  // preference for the current lane stops two bots swapping back and forth.
  private traffic(m: Match, me: MPlayer, lane: NavEdge): number {
    let cost = lane === this.approach ? -1.3 : 0;
    for (const q of m.players) {
      if (!q.alive || q === me || q.role !== me.role) continue;
      const path = q.brain?.edge ?? q.brain?.approach;
      if (path === lane) { cost += 5; continue; }
      if (path && Math.hypot(path.rx - lane.tx, path.rz - lane.tz) < 2.5
          && Math.hypot(path.tx - lane.rx, path.tz - lane.rz) < 2.5) cost += 4;
      const x = q.body.x + q.body.vx * .22, z = q.body.z + q.body.vz * .22;
      const gap = Math.min(Math.hypot(x - lane.rx, z - lane.rz), Math.hypot(x - lane.tx, z - lane.tz));
      if (gap < 1.35) cost += (1.35 - gap) * 1.8;
    }
    return cost;
  }

  private navigate(m: Match, me: MPlayer, here: number): Input {
    const b = me.body, goal = this.plan;
    if (!goal) { this.approach = null; return still(); }
    if (b.climbing) return { mx: 0, mz: -1, b: 0 };
    if (this.tower) {
      const { up, across } = this.tower;
      if (++this.tower.ticks > 155 || (b.grounded && here === goal.node) || b.y < -0.1) {
        this.tower = null;
        this.thinkIn = 0;
      } else if (b.y >= up.top - 0.1) {
        return steerTo(m.map, b, across.x, across.z - 1.25, 1, true, m.broken);
      } else {
        const aligned = Math.abs(b.x - up.x) < 0.48 && b.z - up.z < 1.2;
        return steerTo(m.map, b, up.x, up.z + (aligned ? -0.5 : 0.9), 1, false, m.broken);
      }
    }
    if (!b.grounded && b.y < -0.1) {
      const rescue = m.map.ladders.find(l => l.top === 0 && Math.abs(b.x - l.x) < 1.2 && b.z >= l.z && b.z < l.z + 1.2);
      if (rescue) return { mx: clamp(rescue.x - b.x, -0.7, 0.7), mz: -1, b: 0 };
    }
    if (this.edge && this.jumping) {
      if (b.grounded && (here !== this.origin || this.stuck > 10 || distance(b, { x: this.edge.tx, z: this.edge.tz }) < 0.35)) {
        this.jumping = false;
        this.edge = null;
      } else {
        return steerTo(m.map, b, this.edge.tx, this.edge.tz, 1, true, m.broken);
      }
    }
    if (!b.grounded) {
      // When a detour sent us over a low obstacle, correct the landing
      // toward the intended run-up instead of sailing off the opposite lip.
      const aim = this.approach;
      if (aim && !b.impulse) return steerTo(m.map, b, aim.rx, aim.rz, 1, false, m.broken);
      return { ...this.move, b: b.rising ? BTN_JUMP : 0 };
    }
    if (here < 0) return still();
    let dest: Spot = goal;
    if (here === goal.node) this.approach = null;
    if (here !== goal.node) {
      const blocked = new Set([...m.broken].map(i => this.nav.plankNode(i)));
      const next = this.nav.nextEdge(here, goal.node, blocked);
      if (!next) { this.plan = null; return still(); }
      const bias = (me.id % 5 - 2) * 0.21;
      const edge = this.nav.lane(here, next.to, b, goal, bias, e => this.traffic(m, me, e)) ?? next;
      this.approach = edge;
      dest = { x: edge.rx, z: edge.rz };
      if (distance(b, dest) < 0.38 && !me.chilled && !b.impulse) {
        this.jumping = true;
        this.origin = here;
        this.edge = edge;
        this.approach = null;
        return steerTo(m.map, b, edge.tx, edge.tz, 1, true, m.broken);
      }
    }
    const point = steerAround(m.map, b, dest, me.id);
    const d = distance(point, b);
    const move = steerTo(m.map, b, point.x, point.z, d < 1 ? 0.7 : 1, false, m.broken);
    // Jump off a spinning record on the tangent, once the rim lines up
    // with an open landing. Against the spin, just run across it.
    const push = floorMotion(m.map.routes, b.x, b.z);
    if (push && d > 3.6 && (push.x * move.mx + push.z * move.mz) * TICK_RATE > 2.4
        && Number.isFinite(m.map.heightAt(b.x + move.mx * 5, b.z + move.mz * 5, m.broken))) move.b |= BTN_JUMP;
    // Jump over a body blocking the route. An aggressive chaser may bonk and fall.
    if (this.stuck > 9 && !(b.prevB & BTN_JUMP)) move.b |= BTN_JUMP;
    if (this.stuck > 22) {
      const dir = me.id % 2 ? 1 : -1;
      const x = move.mx - move.mz * dir, z = move.mz + move.mx * dir;
      if (Number.isFinite(m.map.heightAt(b.x + x, b.z + z, m.broken))) { move.mx = x; move.mz = z; }
    }
    this.move = { ...move };
    return move;
  }
}

// Route around tall toys using the two corners facing us. Low obstacles are
// handled by steerTo's jump, so the common case is a straight line.
function steerAround(map: GameMap, b: Body, goal: Spot, id: number): Spot {
  const dx = goal.x - b.x, dz = goal.z - b.z;
  for (const p of map.props) {
    if (p.h <= b.y + 1.4) continue;
    const w = p.w / 2 + PLAYER_RADIUS, d = p.d / 2 + PLAYER_RADIUS;
    const x = p.x - b.x, z = p.z - b.z;
    if (Math.abs(x) > Math.abs(dx) + w || Math.abs(z) > Math.abs(dz) + d) continue;
    if (Math.abs(p.x - goal.x) < w && Math.abs(p.z - goal.z) < d) continue;
    const ax = (x - w) / (dx || 1e-8), bx = (x + w) / (dx || 1e-8);
    const az = (z - d) / (dz || 1e-8), bz = (z + d) / (dz || 1e-8);
    const entry = Math.max(Math.min(ax, bx), Math.min(az, bz));
    if (entry > 1 || Math.min(Math.max(ax, bx), Math.max(az, bz)) <= Math.max(0, entry)) continue;
    const across = Math.min(ax, bx) > Math.min(az, bz);
    const corner = (side: number) => ({
      x: p.x + (w + 0.24) * (across ? -Math.sign(x) : side),
      z: p.z + (d + 0.24) * (across ? side : -Math.sign(z)),
    });
    const a = corner(-1), c = corner(1);
    const via = distance(b, a) + distance(a, goal) < distance(b, c) + distance(c, goal) + (id % 2 ? 0.2 : -0.2) ? a : c;
    // At the first corner a straight line to the destination may still clip
    // the box. Round the far corner before turning in.
    if (distance(b, via) < 0.38) {
      if (across) via.x = p.x + (w + 0.24) * Math.sign(x);
      else via.z = p.z + (d + 0.24) * Math.sign(z);
    }
    return via;
  }
  return goal;
}
