// Plush couriers, action figures and wind-up chasers. Each rigid part is
// baked once per toy, then reused by every instance and by the portrait camera.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mat, addMist } from './models';
import { COLOR_RUNNER, COLOR_TAGGER } from '../shared/constants';
import { ITEMS, type ItemId, type Point } from '../shared/items';
import type { Role } from '../shared/sim';
import type { GameMap } from '../shared/map';

const plum = 0x321f40, white = 0xfff8ea, gold = 0xffc332, navy = 0x283680, pink = 0xff8590;
const palettes = [
  [0xffe6d9, 0xffb5ba, 0xffe4d7], // rabbit
  [0xb7a3a2, 0x4c364e, 0x50344b], // raccoon
  [0xc1d4ed, 0x6a79ad, 0x38456f], // tin robot
  [0x423776, 0x231e50, 0x312859], // ninja
  [0xffac43, 0xe15d25, 0xffebca], // tabby
  [0xfffaf0, 0x342845, 0x433456], // panda
  [0xffc456, 0x8c4a26, 0xc36a36], // bear
  [0xf8754a, 0x852d44, 0x702c3d], // fox
];
const sphere = new THREE.SphereGeometry(1, 16, 10);
const ringGeo = new THREE.RingGeometry(0.52, 0.6, 40);
const shadowGeo = new THREE.CircleGeometry(0.66, 32);
const plastic = new THREE.MeshLambertMaterial({ vertexColors: true });
addMist(plastic, true);
const cache = new Map<number, Model>();
const ON_FLOOR = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 };
const ringMats = [COLOR_RUNNER, COLOR_TAGGER].map(color => new THREE.MeshBasicMaterial({ color, ...ON_FLOOR }));
const blobMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, ...ON_FLOOR,
  vertexShader: `varying vec2 point;
    void main() {
      point = uv - .5;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
    }`,
  fragmentShader: `varying vec2 point;
    void main() {
      float d = dot(point,point);
      gl_FragColor = vec4(.076, .019, .108, .42 * (1. - smoothstep(.032, .245, d)));
      #include <colorspace_fragment>
    }`,
});
// Draw just the occluded part in team ink when a tall toy covers a player.
const behind = [COLOR_RUNNER, COLOR_TAGGER].map(color => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity: .8, depthWrite: false, depthFunc: THREE.GreaterDepth, ...ON_FLOOR,
}));
const bubbleMat = new THREE.MeshBasicMaterial({ color: 0x60ffe3, transparent: true, opacity: 0.26, depthWrite: false });
const chillMat = new THREE.MeshLambertMaterial({ color: 0x92e4ff, transparent: true, opacity: .63, emissive: 0x286aaf });
const iceGeo = new RoundedBoxGeometry(1.48, 1.8, 1.48, 3, .17);
// Frosted bevels, clear faces. Keep the chaser's shape and team readable
// through the ice even when several players freeze on the same landing.
const iceMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false,
  vertexShader: `varying vec3 localPos;
    void main() {
      localPos = position / vec3(.74, .9, .74);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
    }`,
  fragmentShader: `varying vec3 localPos;
    void main() {
      vec3 a = abs(localPos);
      float edge = max(min(a.x, a.y), min(max(a.x, a.y), a.z));
      float bevel = smoothstep(.72, .94, edge);
      float shine = dot(localPos, vec3(.78, -.57, .41));
      float stripe = 1. - smoothstep(.085, .12, abs(shine + .56));
      stripe += 1. - smoothstep(.01, .04, abs(shine + .34));
      float frost = max(bevel, stripe * .58);
      vec3 frostColor = mix(vec3(.015, .27, .92), vec3(.05, .86, 1.), localPos.y * .5 + .5);
      gl_FragColor = vec4(mix(frostColor, vec3(.92, 1., 1.), frost), .32 + .65 * frost);
      #include <colorspace_fragment>
    }`,
});
const starGeo = new THREE.OctahedronGeometry(.105);

class Part {
  pieces: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rz = 0, rx = 0): void {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.rotateZ(rz).rotateX(rx).translate(x, y, z);
    const colors = new Float32Array(g.attributes.position.count * 3);
    const c = new THREE.Color(color);
    for (let i = 0; i < colors.length; i += 3) c.toArray(colors, i);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.deleteAttribute('uv');
    g.clearGroups();
    this.pieces.push(g);
  }

  oval(color: number, x: number, y: number, z: number, w: number, h: number, d: number, rz = 0, rx = 0): void {
    this.add(new THREE.SphereGeometry(1, 14, 9).scale(w, h, d), color, x, y, z, rz, rx);
  }

  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number, r: number, rz = 0, rx = 0): void {
    this.add(new RoundedBoxGeometry(w, h, d, 2, r), color, x, y, z, rz, rx);
  }

  finish(): THREE.BufferGeometry {
    return mergeGeometries(this.pieces)!;
  }
}

interface Model {
  head: THREE.BufferGeometry;
  torso: THREE.BufferGeometry;
  eyes: THREE.BufferGeometry;
  tail?: THREE.BufferGeometry;
  limb: number;
  juice: number;
}

function model(id: number): Model {
  const cached = cache.get(id);
  if (cached) return cached;
  const robot = id === 2 || id > 7;
  const [coat, accent, limb] = palettes[id] ?? [id === 8 ? 0x42dbc9 : 0xf95050, 0x47385f, 0x443353];
  const head = new Part(), torso = new Part(), eyes = new Part(), tail = new Part();
  if (robot) {
    head.box(coat, 0, 0, 0, 1.03, .76, .78, .18);
    head.box(accent, 0, 0, .34, .94, .64, .16, .08);
    head.box(0x261d39, 0, 0, .4, .83, .51, .12, .06);
    head.box(accent, 0, .46, 0, .06, .23, .06, .02);
    head.oval(id === 9 ? gold : 0xff4458, 0, .59, 0, .104, .104, .104);
    for (const s of [-1, 1]) {
      head.box(accent, s * .54, 0, 0, .12, .33, .3, .06);
      eyes.oval(id === 9 ? gold : 0xfff7a5, s * .19, 0, .468, id === 9 ? .118 : .072, id === 9 ? .047 : .09, .022, id === 9 ? s * .44 : 0);
    }
    head.box(0xffcc79, 0, -.125, .469, .109, .032, .023, .01);
    // Keep the bots recognizable when they are running away from the camera.
    head.box(accent, 0, -.018, -.395, .703, .413, .047, .02);
    for (let i=-1; i<=1; i++) head.box(0x261d39, 0, i*.101, -.419, .441, .049, .029, .012);
    head.box(white, -.236, .22, .45, .184, .033, .018, .008);
    torso.box(coat, 0, .39, 0, .66, .52, .55, .11);
    torso.box(accent, 0, .38, .268, .45, .2, .06, .03);
    for (let i = 0; i < 3; i++) torso.oval([0x4aeacd, gold, 0xff5d60][i], (i-1)*.139, .38, .305, .05, .05, .025);
  } else {
    head.box(coat, 0, 0, 0, 1.02, .8, .83, .345);
    torso.oval(coat, 0, .395, 0, .35, .338, .3);
    if (id === 3) {
      head.box(0xffcf83, 0, .008, .35, .83, .35, .19, .095);
      head.box(0xfa425b, 0, .19, 0, 1.015, .125, .85, .061);
      head.box(0xfe5162, .58, .22, -.26, .51, .12, .15, .06, .4);
      head.box(0xbc2a54, .58, .12, -.34, .45, .12, .13, .055, -.18);
    } else {
      torso.oval(white, 0, .385, .16, .27, .285, .175);
      head.oval(white, 0, -.086, .34, .39, .219, .103);
      head.oval(plum, 0, -.035, .46, .06, .04, .035);
      head.oval(0x652847, 0, -.154, .438, .092, .072, .023);
      head.oval(0xff6377, 0, -.185, .456, .06, .033, .013);
    }
    for (const s of [-1, 1]) {
      if (id === 0) {
        head.oval(coat, s * .3, .55, -.085, .135, .397, .13, -s * .32, -.3);
        head.oval(pink, s * .31, .56, .006, .074, .30, .055, -s * .32, -.3);
      } else if (id === 6 || id === 5) {
        head.oval(id === 5 ? accent : coat, s * .36, .32, -.035, .207, .19, .137);
        head.oval(id === 5 ? plum : accent, s * .36, .32, .045, .12, .113, .09);
      } else if (id !== 3) {
        head.add(new THREE.ConeGeometry(.218, .4, 8), coat, s*.33, .36, 0, -s*.28);
        head.add(new THREE.ConeGeometry(.138, .27, 8), id === 1 ? accent : pink, s*.33, .38, .073, -s*.28);
      }
      if (id === 1 || id === 5) {
        head.oval(accent, s * .23, .015, .366, .205, .146, .085, id === 1 ? s * .39 : -s * .44);
      }
      if (id === 4) head.box(accent, s*.36, 0, .335, .18, .046, .08, .02, -s*.26);
      if (id !== 3) head.oval(pink, s*.32, -.113, .396, .076, .042, .021);
      const ez = id === 1 || id === 5 || id === 3 ? .456 : .424;
      eyes.oval(id === 1 ? white : 0x221a34, s * .18, 0, ez, .061, .082, .04, id === 3 ? -s*.18 : 0);
      eyes.oval(id === 1 ? plum : white, s*.18-.014, .026, ez+.035, .023, .026, .009);
    }
    if (id === 0) {
      head.oval(navy, .02, .37, .1, .34, .17, .32, -.13);
      head.oval(0x343b96, .025, .32, .35, .32, .056, .22, -.13);
      head.box(white, .035, .426, .415, .213, .121, .034, .012, -.13);
      for (const s of [-1, 1]) head.box(navy, .034 + s*.048, .43, .438, .123, .019, .01, .003, s*.51-.13);
      torso.box(0x994629, .235, .35, .26, .35, .26, .18, .05, .15);
      torso.box(white, .235, .35, .36, .2, .12, .02, .01, .15);
      for (const s of [-1, 1]) torso.box(0x994629, .23 + s*.048, .36, .373, .115, .016, .01, .003, s*.51+.15);
      torso.box(0xba6836, .153, .38, -.272, .459, .344, .144, .064, -.17);
      torso.box(0xf6a655, .146, .461, -.34, .462, .147, .058, .027, -.17);
      torso.box(gold, .14, .391, -.374, .102, .092, .035, .015, -.17);
    }
    if (id === 4) for (let i = -1; i < 2; i++) head.oval(accent, i*.12, .32, .24, .047, .098, .12, i*.21);
    if (id === 1 || id === 4 || id === 7) {
      for (let i = 0; i < 5; i++) tail.oval(i % 2 ? coat : id === 7 ? white : accent, .04*i, .044*i, -.15*i, .149, .155, .136);
    }
  }
  if (id === 1 || robot) {
    torso.box(gold, 0, .73, -.47, .061, .08, .48, .023);
    for (const s of [-1, 1]) torso.add(new THREE.TorusGeometry(.098, .043, 6, 14), gold, s*.1, .76, -.7, 0, -.85);
  }
  const toy = { head: head.finish(), torso: torso.finish(), eyes: eyes.finish(),
    tail: tail.pieces.length ? tail.finish() : undefined, limb, juice: coat };
  cache.set(id, toy);
  return toy;
}

interface Pose {
  speed: number;
  vy: number;
  grounded: boolean;
  lunge: number;
  aiming: number;
  frozen: boolean;
  chilled: boolean;
  stunned?: boolean;
  ground?: number;
  climbing?: boolean;
  protected?: boolean;
  rushing?: boolean;
  winding?: boolean;
}

const collarGeo = new THREE.TorusGeometry(.343, .082, 6, 20).rotateX(Math.PI / 2);
const ribbonGeo = new RoundedBoxGeometry(.21, .075, .62, 1, .035).translate(0, 0, -.3);
const warningGeo = new THREE.ConeGeometry(.29, .57, 3).rotateX(Math.PI / 2);
const warningMat = new THREE.MeshBasicMaterial({ color: 0xffec6c });
const whiteMat = new THREE.MeshBasicMaterial({ color: white });
const trailGeo = new THREE.ConeGeometry(.085, 1.4, 6).rotateX(-Math.PI / 2);
const snowGeo = new THREE.RingGeometry(.69, .77, 12).rotateX(-Math.PI / 2);

export class Character {
  readonly root = new THREE.Group();
  private figure = new THREE.Group();
  private head: THREE.Mesh;
  private body: THREE.Mesh;
  private eyes: THREE.Mesh;
  private outline: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private tail?: THREE.Mesh;
  private paws: THREE.Mesh[] = [];
  private collar = new THREE.Mesh(collarGeo, mat(COLOR_RUNNER));
  private ribbon = new THREE.Mesh(ribbonGeo, mat(COLOR_RUNNER));
  private blob = new THREE.Mesh(shadowGeo, blobMat);
  private ring = new THREE.Mesh(ringGeo, ringMats[0]);
  private warning = new THREE.Mesh(warningGeo, warningMat);
  private item = new THREE.Mesh(sphere, mat(white));
  private ice = new THREE.Mesh(iceGeo, iceMat);
  private bubble = new THREE.Mesh(sphere, bubbleMat);
  private chill = new THREE.Mesh(snowGeo, chillMat);
  private sparks = new THREE.Group();
  private trails = new THREE.Group();
  private ringVisible = true;
  private role: Role = 'runner';
  private time = Math.random() * 4;
  private walk = 0;
  private squash = 0;
  private held: ItemId | null = null;
  def: Model;

  constructor(character: number, readonly bot = false) {
    this.def = model(bot ? 8 : character);
    this.body = new THREE.Mesh(this.def.torso, plastic);
    this.head = new THREE.Mesh(this.def.head, plastic);
    this.eyes = new THREE.Mesh(this.def.eyes, plastic);
    this.eyes.position.y = .022;
    this.head.add(this.eyes);
    this.outline = new THREE.Mesh(this.def.head, behind[0]);
    this.outline.visible = false;
    this.head.add(this.outline);
    this.figure.add(this.body, this.head, this.collar, this.ribbon, this.item);
    if (this.def.tail) {
      this.tail = new THREE.Mesh(this.def.tail, plastic);
      this.tail.position.set(0, .34, -.22);
      this.figure.add(this.tail);
    }
    for (let i = 0; i < 4; i++) {
      const paw = new THREE.Mesh(sphere, mat(this.def.limb));
      this.paws.push(paw);
      this.figure.add(paw);
    }
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      const spark = new THREE.Mesh(starGeo, i === 1 ? whiteMat : warningMat);
      spark.position.set(.56*Math.cos(a), i * .05, .56*Math.sin(a));
      this.sparks.add(spark);
      const streak = new THREE.Mesh(trailGeo, whiteMat);
      streak.position.set((i - 1) * .32, .36 + (i % 2)*.32, -.9 - i*.15);
      this.trails.add(streak);
    }
    this.item.visible = false;
    this.item.scale.setScalar(.207);
    this.blob.rotation.x = this.ring.rotation.x = -Math.PI / 2;
    this.ice.position.y = .9;
    this.bubble.position.y = .73;
    this.sparks.position.y = 1.61;
    this.collar.position.y = .596;
    this.ribbon.position.set(-.21, .61, -.25);
    this.root.add(this.blob, this.ring, this.figure, this.warning, this.ice, this.bubble, this.sparks, this.chill, this.trails);
  }

  setRole(role: Role): void {
    if (role === this.role) return;
    this.role = role;
    const tag = role === 'tagger';
    if (this.bot) {
      this.def = model(tag ? 9 : 8);
      this.head.geometry = this.def.head;
      this.eyes.geometry = this.def.eyes;
      this.body.geometry = this.def.torso;
    }
    this.outline.geometry = this.def.head;
    this.outline.material = behind[tag ? 1 : 0];
    this.ring.material = ringMats[tag ? 1 : 0];
    this.collar.material = this.ribbon.material = mat(tag ? COLOR_TAGGER : COLOR_RUNNER);
  }

  // Only test the short part of the sight line below the tallest fort.
  // The actual depth test keeps the rest of the animated head untouched.
  checkCover(map: GameMap, eye: THREE.Vector3): void {
    const { x, y, z } = this.root.position;
    const dy = 3.6 - y;
    const t = dy / (eye.y - y);
    this.outline.visible = y >= -.5 && dy > .75 && !map.lineOfSight(
      x, y + .69, z, x + (eye.x - x) * t, 3.6, z + (eye.z - z) * t);
  }

  setItem(kind: ItemId | null): void {
    if (this.held === kind) return;
    this.held = kind;
    this.item.visible = !!kind;
    if (kind) this.item.material = mat(ITEMS[kind].color);
  }

  setRingVisible(show: boolean): void { this.ringVisible = show; }

  land(impact: number): void { this.squash = Math.min(.25, impact * .018); }

  update(dt: number, pose: Pose): void {
    const { vy, grounded, aiming, climbing, winding, frozen, stunned } = pose;
    const move = frozen || stunned ? 0 : Math.min(1.32, pose.speed / 6);
    this.time += dt;
    if (!frozen) this.walk += dt * (climbing ? 15 : 5 + 13 * move);
    const step = Math.sin(this.walk);
    const bob = .019 * Math.sin(this.time * 4) + (grounded ? Math.abs(step) * move * .087 : 0);
    const stride = climbing ? step : grounded ? step * move : Math.sign(vy) * .61;
    const lunging = pose.lunge > 0;
    this.squash *= Math.exp(-dt * 15);
    const squeeze = (winding ? .19 : stunned ? .2 : .0) + this.squash - (grounded ? 0 : Math.max(0, vy) * .008);
    const scale = this.bot ? .985 : 1.075;
    this.figure.scale.set(scale * (1 + squeeze * .47), scale * (1 - squeeze), scale * (1 + squeeze * .47));
    this.figure.position.y = bob;
    this.figure.rotation.x = winding ? -.22 : lunging ? .33 : climbing ? .05 : move * .16;
    this.figure.rotation.z = stunned ? Math.sin(this.time*23)*.23 : -.053 * stride;
    this.head.position.set(0, .969 + bob * .25, climbing ? -.072 : 0);
    // Lift the face toward the camera. When running away, keep the ears
    // and antennae above the head silhouette.
    const tilt = this.ringVisible ? -.18 - .32 * Math.cos(this.root.rotation.y) : -.095;
    this.head.rotation.x = tilt - this.figure.rotation.x * .58 + (vy < -4 ? .19 : 0);
    this.head.rotation.z = stunned ? -.24 : winding ? .16 : .093 * stride;
    this.eyes.scale.y = frozen || (this.ringVisible && this.time % 3.9 < .105) ? .12 : winding ? .56 : 1;
    if (this.tail) this.tail.rotation.set(.25 + .16 * Math.abs(stride), .34 * Math.sin(this.walk * .86), 0);
    this.ribbon.rotation.set(move * .27 + Math.sin(this.time * 10) * .18 - .25, .48 + stride * .14, .3);
    for (let i = 0; i < 4; i++) {
      const paw = this.paws[i], side = i % 2 ? 1 : -1;
      const swing = stride * side;
      if (i < 2) {
        const reaching = i === 1 && (aiming > 0 || lunging || winding);
        paw.position.set(side*(reaching ? .49 : .423),
          climbing ? .58 + .35*swing : reaching ? .65 + aiming*.33 : .383 + Math.abs(stride)*.115,
          climbing ? .33 : reaching ? (lunging ? .68 : -.28) : .03 + swing*.24);
        paw.scale.setScalar(reaching ? .207 : .153);
      } else {
        paw.position.set(side*.186, .134 + (climbing ? .17 - swing * .148 : Math.max(0, -swing) * .107), .048 - swing * .239);
        paw.scale.set(.152, .136, .191);
        paw.rotation.x = swing * .63;
      }
    }
    if (this.held) this.item.position.copy(this.paws[1].position).y += .219;
    const floor = pose.ground ?? this.root.position.y;
    const height = this.root.position.y - floor;
    this.blob.visible = this.ring.visible = this.ringVisible && height > -.21 && height < 7;
    this.blob.scale.setScalar(Math.max(.43, 1.06 - height * .21));
    this.blob.position.y = .018 - height;
    this.blob.position.x = Math.cos(this.root.rotation.y) * .096;
    this.blob.position.z = Math.sin(this.root.rotation.y) * .096;
    this.ring.position.y = .029 - height;
    this.ring.scale.setScalar(winding ? 1.29 : this.bot ? .96 : 1.13);
    this.warning.visible = !!winding || (!this.bot && this.ring.visible && !stunned && !frozen);
    this.warning.material = winding ? warningMat : whiteMat;
    this.warning.scale.setScalar(winding ? 1 : .65);
    this.warning.position.set(0, winding ? .3 : .074 - height, .88);
    this.sparks.visible = !!stunned;
    this.sparks.rotation.y = this.time * 7;
    this.ice.visible = frozen;
    this.ice.rotation.y = Math.sin(this.time * 46) * .047;
    this.bubble.visible = !!pose.protected;
    this.bubble.scale.setScalar(1 + .033 * Math.sin(this.time * 11));
    this.chill.visible = pose.chilled && !frozen;
    this.chill.position.y = .17;
    this.trails.visible = !!pose.rushing && move > .8;
    this.trails.scale.z = .92 + Math.sin(this.time * 49) * .14;
  }

  dispose(): void { this.root.removeFromParent(); }
}

// A tag pops the wind-up toy into the air in a flurry of bright confetti.
export class ToyBurst {
  private root = new THREE.Group();
  private velocity: THREE.Vector3;
  private elapsed = 0;
  done = false;

  constructor(scene: THREE.Scene, c: Character, at: Point, dx: number, dz: number) {
    const toy = new THREE.Mesh(c.def.head, plastic);
    toy.add(new THREE.Mesh(c.def.eyes, plastic));
    this.root.add(toy);
    this.root.position.set(at.x, at.y + .85, at.z);
    this.root.rotation.y = c.root.rotation.y;
    this.velocity = new THREE.Vector3(dx * 3, 5.2, dz * 3);
    for (let i = 0; i < 6; i++) {
      const shard = new THREE.Mesh(starGeo, i % 2 ? warningMat : whiteMat);
      this.root.add(shard);
    }
    scene.add(this.root);
  }

  update(dt: number): void {
    this.elapsed += dt;
    const t = this.elapsed / .61;
    if (t >= 1) { this.root.removeFromParent(); this.done = true; return; }
    this.velocity.y -= 21 * dt;
    this.root.position.addScaledVector(this.velocity, dt);
    this.root.rotation.y += 15 * dt;
    this.root.rotation.x = -t * 6;
    this.root.scale.setScalar(1 - t*t);
    for (let i = 1; i < this.root.children.length; i++) {
      const a = i * Math.PI / 3, size = .6 + t * 1.8;
      this.root.children[i].position.set(Math.sin(a)*size, Math.cos(a)*size, .1);
    }
  }
}
