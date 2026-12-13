// Dynamic toys are baked once per moving part. The match tick drives both
// the surfaces and their visual cues, including the drawer's warning lights.
import * as THREE from 'three';
import { FALL_GRAVITY, GRAVITY, TICK_DT, TICK_RATE } from '../shared/constants';
import { deckPose, BELT_WIDTH, DOOR_HEIGHT, DOOR_WIDTH, FAN_LIFT, FAN_RADIUS, FAN_TICKS, type Deck, type Routes, type Link } from '../shared/routes';
import { bake, ball, box, cream, disc, hoop, orange, plum, red, rod, silver, star, yellow } from './models';

const aqua = 0x46e7eb, blue = 0x2583d9, pink = 0xfd518d, ink = 0x332448;
const tau = 2 * Math.PI;
type Motion = (tick: number) => void;

function group(parent: THREE.Group, x: number, y: number, z: number, yaw = 0): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = yaw;
  parent.add(g);
  return g;
}

function ring(g: THREE.Group, color: number, x: number, y: number, z: number, radius: number, thickness: number): void {
  hoop(g, color, x, y, z, radius, thickness).rotation.x = Math.PI / 2;
}

function chevron(parent: THREE.Group, x: number, y: number, z: number, yaw: number, size: number, color: number): void {
  const arrow = group(parent, x, y, z, yaw);
  for (const sign of [-1, 1]) {
    box(arrow, color, sign * .22 * size, 0, 0, .6 * size, .025, .17 * size, .012).rotation.y = sign * .58;
  }
}

function aim(l: Link): number { return Math.atan2(l.to.x - l.x, l.to.z - l.z); }

export function buildPlayground(city: THREE.Group, routes: Routes): Motion {
  const update: Motion[] = [];
  for (const d of routes.decks) update.push(platform(city, d));
  for (const d of routes.discs) {
    const g = new THREE.Group(), r = d.radius;
    disc(g, 0xcb334d, 0, .012, 0, r, .12, 48);
    disc(g, ink, 0, .067, 0, r - .095, .07, 48);
    ring(g, yellow, 0, .074, 0, r - .054, .052);
    for (const a of [.41, .47, .81, .89]) ring(g, 0x625781, 0, .1, 0, r * a, .015);
    disc(g, pink, 0, .099, 0, r * .36, .035);
    star(g, yellow, 0, .124, 0, .5);
    disc(g, plum, 0, .142, 0, .112, .066);
    for (let i = 0; i < 6; i++) {
      const a = i * tau / 6;
      chevron(g, Math.sin(a) * r * .64, .117, Math.cos(a) * r * .64, a + Math.sign(d.spin) * Math.PI / 2, .61, i % 2 ? aqua : cream);
    }
    const vinyl = bake(g, false);
    vinyl.position.set(d.x, 0, d.z);
    city.add(vinyl);
    update.push(t => { vinyl.rotation.y = t / TICK_RATE * d.spin; });
  }
  for (const b of routes.belts) {
    const length = Math.hypot(b.x - b.to.x, b.z - b.to.z);
    const base = group(city, b.x, 0, b.z, aim(b));
    const g = new THREE.Group();
    box(g, plum, 0, .014, length / 2, BELT_WIDTH, .098, length, .044);
    box(g, 0x11548f, 0, .054, length / 2, BELT_WIDTH - .23, .052, length - .09, .022);
    for (const sign of [-1, 1]) {
      const x = sign * (BELT_WIDTH / 2 - .065);
      box(g, orange, x, .065, length / 2, .13, .126, length, .05);
      for (let i = 0; i <= 5; i++) box(g, yellow, x, .129, .18 + i * (length - .36) / 5, .127, .02, .26);
    }
    for (const z of [.12, length - .12]) rod(g, silver, .086, -.69, .063, z, .69, .063, z);
    base.add(bake(g, false));
    const count = Math.round(length / .75);
    const rows = new THREE.Group();
    for (let i = 0; i < count; i++) {
      const z = i * (length - .69) / count;
      chevron(rows, 0, .105, z - .109, 0, .98, aqua);
      chevron(rows, 0, .123, z, 0, .98, cream);
    }
    const stripe = bake(rows, false);
    base.add(stripe);
    update.push(t => { stripe.position.z = .345 + (t * b.speed * .48 / TICK_RATE) % ((length - .69) / count); });
  }
  for (const f of routes.fans) update.push(fan(city, f));
  for (const door of routes.doors) {
    const frame = group(city, door.x, 0, door.z);
    const g = new THREE.Group(), w = DOOR_WIDTH / 2, h = DOOR_HEIGHT;
    const accent = door.pair ? 0x994cda : 0xec3979;
    const edge = door.pair ? aqua : yellow;
    for (const sign of [-1, 1]) {
      box(g, 0xaa5235, sign * (w + .11), h / 2, 0, .35, h, .51, .065);
      box(g, accent, sign * (w + .11), h / 2 + .08, .04, .36, h - .18, .54, .06);
      box(g, edge, sign * (w - .05), h / 2, .07, .08, h, .53, .028);
      for (const y of [.27, 1.65]) box(g, cream, sign * (w + .11), y, .06, .38, .13, .544, .02).rotation.z = sign * .22;
      box(g, 0xcd8245, sign * (w + .12), .11, 0, .57, .22, .97, .04);
      chevron(g, 0, .04, sign * .84, sign < 0 ? 0 : Math.PI, 1.1, accent);
    }
    box(g, 0xed9f5b, 0, h + .14, 0, 2 * w + .84, .43, .62, .096);
    box(g, accent, 0, h + .17, .018, 2 * w + .94, .275, .687, .048);
    box(g, accent, 0, .035, 0, w * 2 + .5, .068, .89, .04);
    box(g, edge, 0, .081, 0, w * 2, .03, .15);
    const badge = group(g, 0, h + .2, .36);
    badge.rotation.x = -.52;
    disc(badge, cream, 0, 0, 0, .63, .21, 20).rotation.x = Math.PI / 2;
    disc(badge, accent, 0, 0, .115, .549, .1, 20).rotation.x = Math.PI / 2;
    if (door.pair) {
      box(badge, edge, 0, 0, .2, .55, .55, .06, .025).rotation.z = Math.PI / 4;
    } else star(badge, yellow, 0, 0, .171, .387, false);
    frame.add(bake(g));
    const sparkle = new THREE.Group();
    for (let i = 0; i < 9; i++) {
      const a = i * tau / 9;
      box(sparkle, i % 2 ? edge : accent, Math.cos(a) * .79, Math.sin(a) * .79, 0, .13, .13, .13, .024).rotation.z = a + .66;
    }
    const swirl = bake(sparkle, false);
    swirl.position.y = h / 2;
    frame.add(swirl);
    update.push(t => { swirl.rotation.z = t * .026; swirl.scale.setScalar(.9 + .12 * Math.sin(t * .1)); });
  }
  return tick => { for (const f of update) f(tick); };
}

// Sample the same launch and heavier downward gravity as a centered jump.
// The wind streak takes one flight time to reach the landing mark.
const arc = [0];
for (let i = 0, vy = FAN_LIFT; i < FAN_TICKS; i++) {
  vy -= (vy > 0 ? GRAVITY : FALL_GRAVITY) * TICK_DT;
  arc.push(Math.max(0, arc[i] + vy * TICK_DT));
}

function fan(city: THREE.Group, f: Link): Motion {
  const base = group(city, f.x, 0, f.z, aim(f));
  const g = new THREE.Group(), r = FAN_RADIUS;
  disc(g, blue, 0, .015, 0, r, .21, 32);
  disc(g, ink, 0, .099, 0, r - .12, .05, 32);
  ring(g, aqua, 0, .173, 0, r - .076, .081);
  for (const radius of [.52, .78]) ring(g, silver, 0, .225, 0, radius, .022);
  for (let i = 0; i < 10; i++) {
    const a = tau * i / 10;
    rod(g, silver, .019, 0, .237, 0, Math.sin(a) * 1.03, .215, Math.cos(a) * 1.03);
  }
  disc(g, orange, 0, .23, 0, .346, .1);
  chevron(g, 0, .292, 0, 0, .5, cream);
  base.add(bake(g, false));
  const blades = new THREE.Group();
  for (let i = 0; i < 5; i++) {
    const blade = group(blades, 0, .17, 0, i * tau / 5);
    ball(blade, 0x47d6f1, 0, 0, .601, .222, .045, .403).rotation.y = .34;
  }
  const rotor = bake(blades, false);
  base.add(rotor);
  // A dotted arc of curling air shows the landing before the jump.
  const length = Math.hypot(f.x - f.to.x, f.z - f.to.z);
  const marker = new THREE.Group();
  ring(marker, blue, 0, .037, length, .808, .058);
  ring(marker, cream, 0, .04, length, .655, .041);
  chevron(marker, 0, .041, length, 0, .73, blue);
  base.add(bake(marker, false));
  const ribbons = new THREE.Group();
  for (const x of [-.35, 0, .35]) {
    const color = x ? aqua : cream;
    const len = x ? .43 : .65;
    rod(ribbons, color, .045, x, -.07, -len, x, 0, 0);
    rod(ribbons, color, .045, x, 0, 0, x, -.04, len * .54);
  }
  const gust = bake(ribbons, false);
  base.add(gust);
  const trail = new THREE.Group();
  for (let i = 1; i < 13; i++) {
    const t = i / 13;
    ball(trail, i % 2 ? cream : aqua, 0, .25 + arc[Math.round(t * FAN_TICKS)], t * length, .063, .063, .085);
  }
  base.add(bake(trail, false));
  return t => {
    rotor.rotation.y = -t * .26;
    const tick = (t % FAN_TICKS + FAN_TICKS) % FAN_TICKS;
    const i = Math.floor(tick), a = tick / FAN_TICKS;
    const dy = arc[i + 1] - arc[i];
    gust.position.set(0, .25 + arc[i] + dy * (tick - i), a * length);
    gust.rotation.x = -Math.atan(dy * FAN_TICKS / length);
    gust.scale.setScalar(.83 + .23 * Math.sin(a * Math.PI));
  };
}

function platform(city: THREE.Group, d: Deck): Motion {
  const g = new THREE.Group(), w = d.width, len = d.length;
  let blink: THREE.Group | undefined;
  if (d.kind === 'ruler') {
    box(g, 0xb44c28, 0, -.107, 0, w, .29, len, .059);
    box(g, yellow, 0, .023, 0, w - .03, .071, len - .08, .031);
    for (let i = -15; i <= 15; i++) {
      const h = i % 5 === 0 ? .345 : .165;
      for (const sign of [-1,1]) box(g, 0x9c462c, sign * (w / 2 - h / 2), .065, i * .2, h, .021, .034);
    }
    disc(g, plum, 0, .066, 0, .486, .112);
    disc(g, red, 0, .126, 0, .394, .136);
    box(g, cream, 0, .197, 0, .5, .025, .079).rotation.y = .79;
    for (const sign of [-1, 1]) chevron(g, 0, .082, sign * 2.45, sign * Math.PI / 2, .411, red);
  } else if (d.kind === 'book') {
    for (const y of [-.297,.004]) box(g, blue, 0, y, 0, w, .098, len, .04);
    box(g, cream, .015, -.151, 0, w - .15, .252, len - .19, .044);
    box(g, 0x5749b4, -w / 2 + .116, -.15, 0, .266, .386, len, .095);
    box(g, pink, .32, -.151, len / 2, .24, .026, .56);
    box(g, 0x55ccdc, .047, .054, 0, w - .44, .016, len - .26);
    star(g, yellow, .045, .071, 0, .521);
    for (const sign of [-1, 1]) chevron(g, .04, .073, sign * .785, sign < 0 ? Math.PI : 0, .667, cream);
  } else {
    box(g, 0xb76443, 0, -.106, 0, w, .28, len, .061);
    box(g, red, 0, .036, 0, w - .06, .054, len - .051, .012);
    for (let i = -1; i <= 1; i++) chevron(g, 0, .076, .6 * i, Math.PI, .853, cream);
    const mouth = group(city, d.x, 0, d.z, d.yaw);
    const trim = new THREE.Group(), light = new THREE.Group();
    box(trim, ink, 0, -.047, -.132, w + .55, .24, .363, .037);
    for (const s of [-1,1]) {
      box(trim, orange, s * (w / 2 + .111), .06, -.15, .238, .21, .5, .045);
      disc(light, red, s * (w / 2 + .11), .208, -.15, .136, .146);
    }
    blink = bake(light, false);
    mouth.add(bake(trim, false), blink);
  }
  const body = bake(g, false);
  city.add(body);
  return t => {
    const p = deckPose(d, t);
    body.position.set(p.x, 0, p.z);
    body.rotation.y = p.yaw;
    body.visible = p.length > .02;
    body.scale.z = p.length / d.length;
    if (blink) blink.visible = p.warning && Math.floor(t / 7) % 2 === 0;
  };
}
