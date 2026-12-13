// Short, local-only effects. The throwing preview uses the same fixed steps as the server.
import * as THREE from 'three';
import { type ItemId, type Point, ITEMS, TAP_TICKS, advanceFlight, launch } from '../shared/items';
import type { Body } from '../shared/sim';
import type { NetProjectile } from '../shared/protocol';
import { FULL_MAP, type GameMap } from '../shared/map';
import { mat } from './models';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  max: number;
  grow: number;
  gravity: number;
  fade: boolean;
}

const sphere = new THREE.IcosahedronGeometry(1, 1);
const ringGeo = new THREE.RingGeometry(0.85, 1, 48);
const arcGeo = new THREE.RingGeometry(0.55, 1.05, 24, 1, -1.2, 2.4);

const targetGeo = new THREE.RingGeometry(.9, 1, 48);
// One mesh for the whole dashed outline. Leave room to see the landing underneath.
const white = new THREE.Color(0xffffff);
const rangeGeo = new THREE.RingGeometry(.981, 1, 144);
rangeGeo.setIndex(Array.from(rangeGeo.index!.array).filter((_, i) => i % 24 < 18));
const shardGeo = new THREE.OctahedronGeometry(1);
const pulseGeo = new THREE.CylinderGeometry(.048, .048, 1, 5);
const vertical = new THREE.Vector3(0, 1, 0);

export class Fx {
  private parts: Particle[] = [];
  private projectiles = new Map<number, THREE.Object3D>();
  private targets: THREE.Mesh[] = [];
  private ranges: THREE.Mesh[] = [];
  private arcs: THREE.Mesh[][] = []; // one dotted arc per split-screen seat
  shake = 0;
  map: GameMap = FULL_MAP; // set by the game when a match's map loads
  hitstop = 0;
  zoomPunch = 0;

  constructor(private scene: THREE.Scene) {}

  private arc(seat: number): THREE.Mesh[] {
    while (this.arcs.length <= seat) {
      const arc: THREE.Mesh[] = [];
      for (let i = 0; i < 18; i++) {
        const dot = new THREE.Mesh(sphere, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }));
        dot.scale.setScalar(0.07);
        dot.visible = false;
        this.scene.add(dot);
        arc.push(dot);
      }
      const target = new THREE.Mesh(targetGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: .92, depthWrite: false }));
      target.rotation.x = -Math.PI * .5;
      target.visible = false;
      const range = new THREE.Mesh(rangeGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: .8, depthWrite: false }));
      range.rotation.x = target.rotation.x;
      range.visible = false;
      this.scene.add(target, range);
      this.targets.push(target);
      this.ranges.push(range);
      this.arcs.push(arc);
    }
    return this.arcs[seat];
  }

  private spawn(color: number, pos: THREE.Vector3, vel: THREE.Vector3, size: number, life: number, opts: Partial<Pick<Particle, 'grow' | 'gravity' | 'fade'>> & { geo?: THREE.BufferGeometry; basic?: boolean } = {}): Particle {
    const material = opts.basic === false
      ? mat(color, { transparent: true, cache: false })
      : new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false });
    const mesh = new THREE.Mesh(opts.geo ?? sphere, material);
    mesh.position.copy(pos);
    mesh.scale.setScalar(size);
    this.scene.add(mesh);
    const p: Particle = { mesh, vel, life, max: life, grow: opts.grow ?? 0, gravity: opts.gravity ?? 0, fade: opts.fade ?? true };
    this.parts.push(p);
    return p;
  }

  puff(x: number, y: number, z: number, n = 6, color = 0xffffff, size = 0.16): void {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.random();
      this.spawn(color, new THREE.Vector3(x, y + 0.08, z), new THREE.Vector3(Math.cos(a) * 1.6, 0.6 + Math.random() * 0.6, Math.sin(a) * 1.6), size * (0.7 + Math.random() * 0.6), 0.35 + Math.random() * 0.2, { grow: 0.45 });
    }
  }

  juice(x: number, y: number, z: number, color: number, dirX = 0, dirZ = 0, n = 22): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2 + Math.random() * 5;
      const v = new THREE.Vector3(Math.cos(a) * sp + dirX * 4, 3 + Math.random() * 5, Math.sin(a) * sp + dirZ * 4);
      this.spawn(color, new THREE.Vector3(x, y + 0.5, z), v, 0.06 + Math.random() * 0.08, 0.6 + Math.random() * 0.4, { gravity: 20, fade: true });
    }
  }

  /** White crescent swoosh in front of a tagging player. */
  slash(x: number, y: number, z: number, facing: number): void {
    const m = new THREE.Mesh(arcGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = facing - Math.PI / 2;
    m.position.set(x + Math.sin(facing) * 0.4, y + 0.55, z + Math.cos(facing) * 0.4);
    m.scale.setScalar(0.7);
    this.scene.add(m);
    this.parts.push({ mesh: m, vel: new THREE.Vector3(Math.sin(facing) * 2, 0, Math.cos(facing) * 2), life: 0.14, max: 0.14, grow: 2, gravity: 0, fade: true });
  }

  ring(x: number, y: number, z: number, color: number, radius: number, life = 0.45): void {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(x, y + 0.06, z);
    m.scale.setScalar(0.2);
    this.scene.add(m);
    this.parts.push({ mesh: m, vel: new THREE.Vector3(), life, max: life, grow: (radius - 0.2) / life, gravity: 0, fade: true });
  }

  detonate(kind: ItemId, x: number, y: number, z: number, near: number, facing = 0): void {
    const { color, radius } = ITEMS[kind];
    const frost = kind === 'frost' || kind === 'snare';
    const pull = kind === 'magnet' || kind === 'vortex';
    const gust = kind === 'gust';
    const power = kind === 'gong' || kind === 'dive' || kind === 'pop' || kind === 'mine';
    const range = radius || 1.15;
    if (gust) {
      this.slash(x, y, z, facing);
    } else {
      this.ring(x, y - .12, z, color, range, .39);
      if (frost || power || kind === 'flash') this.ring(x, y, z, 0xffffff, range * .78, .23);
    }
    const count = frost ? 17 : power || pull ? 13 : 7;
    for (let i = 0; i < count; i++) {
      const a = gust ? facing + (i / (count - 1) - .5) * 2.1 : i * 2 * Math.PI / count + Math.random() * .28;
      const d = pull ? range * .8 : .24;
      const sp = (pull ? -1 : 1) * (3 + range * (1.3 + Math.random()));
      const dx = Math.sin(a), dz = Math.cos(a);
      const p = this.spawn(i % 3 ? color : 0xffffff,
        new THREE.Vector3(x + dx*d, y + .09, z + dz*d),
        new THREE.Vector3(dx * sp, 1 + Math.random() * (frost ? 5 : 3), dz * sp),
        .065 + Math.random() * .11, pull ? .36 : .53,
        { gravity: frost || power ? 13 : 3, geo: frost || pull || kind === 'spark' ? shardGeo : sphere });
      p.mesh.rotation.set(a, a, 0);
    }
    if (power || frost) this.addShake((power ? .23 : .12) * near);
  }

  arcZap(a: Point, b: Point): void {
    let v = new THREE.Vector3(a.x, a.y, a.z);
    const end = new THREE.Vector3(b.x, b.y, b.z);
    for (let i = 0; i < 5; i++) {
      const next = v.clone().lerp(end, 1 / (5 - i));
      if (i < 4) next.y += (i % 2 ? -.32 : .32);
      const segment = next.clone().sub(v);
      const p = this.spawn(i % 2 ? 0xffe229 : 0xffffff, v.lerp(next, .5), new THREE.Vector3(), 1, .24, { geo: pulseGeo });
      p.mesh.scale.y = segment.length();
      p.mesh.quaternion.setFromUnitVectors(vertical, segment.normalize());
      v = next;
    }
  }

  shatter(at: Point): void {
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4 + Math.random() * .28;
      const x = Math.sin(a), z = Math.cos(a);
      const shard = this.spawn(i % 3 ? 0x6deaff : 0xffffff,
        new THREE.Vector3(at.x + x * .45, at.y + .7 + Math.random() * .7, at.z + z * .45),
        new THREE.Vector3(x * 5, 2 + Math.random() * 5, z * 5),
        .12 + Math.random() * .12, .48, { geo: shardGeo, gravity: 28 });
      shard.mesh.scale.y *= 1.8;
      shard.mesh.rotation.set(a, a, .7);
    }
  }

  addShake(a: number): void {
    this.shake = Math.min(0.8, this.shake + a);
  }

  /** Brief pause for the animation only. Network input and game clocks keep running. */
  freeze(seconds: number, punch = 0.06): void {
    this.hitstop = Math.max(this.hitstop, seconds);
    this.zoomPunch = Math.max(this.zoomPunch, punch);
  }

  syncProjectiles(list: NetProjectile[], dt: number): void {
    const live = new Set(list.map(p => p.id));
    for (const [id, o] of this.projectiles) {
      if (!live.has(id)) { o.removeFromParent(); this.projectiles.delete(id); }
    }
    for (const p of list) {
      let o = this.projectiles.get(p.id);
      if (!o || o.userData.field !== p.field || o.userData.kind !== p.kind) {
        o?.removeFromParent();
        o = projectile(p.kind, p.field);
        this.scene.add(o);
        this.projectiles.set(p.id, o);
        o.position.set(p.x, p.y, p.z);
      }
      const pos = new THREE.Vector3(p.x, p.y, p.z);
      o.position.lerp(pos, o.position.distanceToSquared(pos) > 64 ? 1 : Math.min(1, dt * 30));
      if (!p.field) o.rotation.x += dt * 8;
      else if (p.kind === 'fan') o.rotation.y += dt * 11;
      else if (p.kind !== 'syrup') o.rotation.y += dt * .9;
    }
  }

  showArc(seat: number, b: Body, kind: ItemId, broken?: ReadonlySet<number>): void {
    const arc = this.arc(seat);
    const f = launch(b, b.aimTicks);
    let done = false;
    let tick = b.tick;
    for (let i = 0; i < arc.length; i++) {
      const dot = arc[i];
      dot.visible = !done;
      if (done) continue;
      done = advanceFlight(f, this.map, broken, tick++) || advanceFlight(f, this.map, broken, tick++);
      dot.position.set(f.x, f.y, f.z);
      dot.scale.setScalar(done ? .135 : .065);
      (dot.material as THREE.MeshBasicMaterial).color.setHex(i % 2 ? ITEMS[kind].color : 0xffffff);
    }
    const target = this.targets[seat];
    const ground = this.map.heightAt(f.x, f.z, broken, tick - 1);
    target.visible = true;
    target.position.set(f.x, Math.max(f.y - .38, ground + .055), f.z);
    target.scale.setScalar(.52 + .047 * Math.sin(performance.now() * .014));
    (target.material as THREE.MeshBasicMaterial).color.setHex(ITEMS[kind].color);
    const range = this.ranges[seat];
    range.visible = b.aimTicks > TAP_TICKS;
    range.position.copy(target.position);
    range.scale.setScalar(ITEMS[kind].radius);
    range.rotation.z = performance.now() * .0004;
    (range.material as THREE.MeshBasicMaterial).color.setHex(ITEMS[kind].color).lerp(white, .35);
  }

  hideArc(seat?: number): void {
    for (const [i, arc] of this.arcs.entries()) {
      if (seat !== undefined && seat !== i) continue;
      this.targets[i].visible = false;
      this.ranges[i].visible = false;
      for (const d of arc) d.visible = false;
    }
  }

  aimPoint(seat: number): THREE.Vector3 | undefined {
    return this.ranges[seat]?.visible ? this.targets[seat].position : undefined;
  }

  update(dt: number): void {
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const p = this.parts[i];
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.removeFromParent();
        (p.mesh.material as THREE.Material).dispose();
        this.parts.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.vel.multiplyScalar(p.gravity ? 1 : Math.exp(-5 * dt));
      p.mesh.position.addScaledVector(p.vel, dt);
      if (p.gravity) {
        const g = this.map.heightAt(p.mesh.position.x, p.mesh.position.z);
        if (p.mesh.position.y < g + 0.04 && p.mesh.position.y > g - 0.5) {
          p.mesh.position.y = g + 0.04;
          p.vel.set(p.vel.x * 0.3, 0, p.vel.z * 0.3);
        }
      }
      const s = p.mesh.scale.x + p.grow * dt; // grow is in world units per second
      if (p.grow) p.mesh.scale.setScalar(Math.max(0.001, s));
      if (p.fade) (p.mesh.material as THREE.MeshBasicMaterial).opacity = Math.min(1, (p.life / p.max) * 1.5);
    }
    this.shake = Math.max(0, this.shake - dt * 2.5);
    this.zoomPunch = Math.max(0, this.zoomPunch - dt * 0.4);
  }
}


const puck = new THREE.CylinderGeometry(.38, .44, .145, 18);
const band = new THREE.TorusGeometry(.235, .041, 6, 18).rotateX(Math.PI / 2);
const blade = new THREE.BoxGeometry(.265, .1, .62).translate(0, 0, .35);
const puddle = new THREE.CircleGeometry(ITEMS.syrup.radius, 36).rotateX(-Math.PI / 2);
const syrup = mat(ITEMS.syrup.color, { transparent: true, opacity: .48 });
const pin = new THREE.TorusGeometry(.4, .041, 6, 24).rotateX(Math.PI / 2);

function projectile(kind: ItemId, field: boolean): THREE.Group {
  const g = new THREE.Group();
  g.userData = { kind, field };
  const color = mat(ITEMS[kind].color);
  const chalk = mat(0xfff8ec);
  if (!field) {
    const ball = new THREE.Mesh(sphere, color);
    ball.scale.setScalar(.251);
    g.add(ball, new THREE.Mesh(band, chalk));
  } else if (kind === 'syrup') {
    g.add(new THREE.Mesh(puddle, syrup));
  } else if (kind === 'fan' || kind === 'peel') {
    const cap = new THREE.Mesh(sphere, kind === 'fan' ? chalk : color);
    cap.scale.set(.185, .21, .185);
    cap.position.y = .14;
    g.add(cap);
    for (let i = 0; i < 3; i++) {
      const fin = new THREE.Mesh(blade, color);
      fin.rotation.order = 'YXZ';
      fin.rotation.set(kind === 'fan' ? -.21 : .17, i * Math.PI * 2 / 3, kind === 'fan' ? .47 : 0);
      fin.position.y = .12;
      g.add(fin);
    }
  } else {
    const base = new THREE.Mesh(puck, mat(0x41385c));
    const top = new THREE.Mesh(puck, color);
    top.position.y = .119;
    const ring = new THREE.Mesh(kind === 'spring' ? pin : band, chalk);
    ring.position.y = .197;
    g.add(base, top, ring);
  }
  return g;
}
