// Toybox Towers. Baked paper scenery, bouncy hand-made toys and moving ruler bridges.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BUILDINGS, FULL_MAP, type GameMap, type Building, type Prop, type Bridge, type RoofStyle,
} from '../shared/map';

import { card, paintRoof, paintBox, paintRuler } from './paper';

export const MIST = new THREE.Color(0xa6c8fc);
const MIST_TOP = -0.25; // world y where walls start fading
const MIST_BOTTOM = -15;

// ── Materials ─────────────────────────────────────────────────────────────

const matCache = new Map<string, THREE.MeshLambertMaterial>();

/** Matte material with the height-mist patch, cached by colour. */
export function mat(color: number, opts: { transparent?: boolean; opacity?: number; emissive?: number; cache?: boolean } = {}): THREE.MeshLambertMaterial {
  const key = `${color}|${opts.transparent ?? ''}|${opts.opacity ?? ''}|${opts.emissive ?? ''}`;
  if (opts.cache !== false && matCache.has(key)) return matCache.get(key)!;
  const m = new THREE.MeshLambertMaterial({
    color,
    transparent: opts.transparent ?? false,
    opacity: opts.opacity ?? 1,
    emissive: opts.emissive ?? 0x000000,
  });
  addMist(m);
  if (opts.cache !== false) matCache.set(key, m);
  return m;
}

export function addMist(m: THREE.MeshLambertMaterial, toy = false): void {
  m.onBeforeCompile = shader => {
    shader.uniforms.uMist = { value: MIST };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vMistY;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvMistY = (modelMatrix * vec4(transformed, 1.0)).y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vMistY;\nuniform vec3 uMist;')
      .replace('#include <opaque_fragment>', `
        ${toy ? `
        // A broad softbox on the upper left and a warm, narrow rim.
        vec3 viewDir = normalize(vViewPosition);
        vec3 halfDir = normalize(viewDir + vec3(-.49, .81, .31));
        float highlight = pow(max(dot(normal, halfDir), 0.), 25.);
        float rim = pow(1. - clamp(dot(viewDir, normal), 0., 1.), 3.);
        outgoingLight += vec3(1., .89, .68) * (.135 * highlight + rim * (.24 + normal.y * .18));
        ` : ''}
        float depth = 1.0 - smoothstep(${MIST_BOTTOM.toFixed(2)}, ${MIST_TOP.toFixed(2)}, vMistY);
        vec3 shadowInk = mix(vec3(1.), vec3(.38, .36, .65), smoothstep(.0, 3.8, -vMistY));
        outgoingLight = mix(outgoingLight * shadowInk, uMist, depth);
        #include <opaque_fragment>`);
  };
  // Lambert's default program key would share the unpatched program
  m.customProgramCacheKey = () => toy ? 'toy' : 'mist';
}

// ── Scene setup ───────────────────────────────────────────────────────────

export interface World {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  sun: THREE.DirectionalLight;
  fans: THREE.Group[];
  city: THREE.Group | null; // the baked rooftops for the current map
  planks: { group: THREE.Group; state: number; t: number }[]; // weak planks: kept separate so they can shake and fall
  debris: { group: THREE.Group; vy: number; spin: number; t: number }[];
  map: GameMap;
}

export const CAMERA_FOV = 30;
export const CAMERA_PITCH = THREE.MathUtils.degToRad(50);
export const CAMERA_DIST = 27.5;

// The canvas fills its parent, which CSS sizes to the real screen (taller than innerHeight in iOS home-screen apps)
let viewParent: HTMLElement | null = null;
const viewW = () => viewParent?.clientWidth || window.innerWidth;
const viewH = () => viewParent?.clientHeight || window.innerHeight;

export function createWorld(canvasParent: HTMLElement): World {
  viewParent = canvasParent;
  // MSAA costs ~40% of frame time; dense (Retina) screens don't need it. ?noaa forces it off.
  const antialias = !new URLSearchParams(location.search).has('noaa') && window.devicePixelRatio < 1.5;
  const renderer = new THREE.WebGLRenderer({ antialias, powerPreference: 'high-performance' });
  // ?lite: half resolution, no shadows (weak machines, headless tests)
  const lite = new URLSearchParams(location.search).has('lite');
  // ?dpr=1 pins the resolution (benchmarks, or players who prefer a fixed one)
  const fixed = Number(new URLSearchParams(location.search).get('dpr'));
  adaptive = !lite && !(fixed > 0);
  maxPixelRatio = lite ? 0.5 : fixed > 0 ? fixed : Math.min(window.devicePixelRatio, 2);
  pixelRatio = ceiling = maxPixelRatio;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(viewW(), viewH());
  renderer.shadowMap.enabled = !lite && !new URLSearchParams(location.search).has('noshadow');
  renderer.shadowMap.type = THREE.PCFShadowMap; // PCF + radius: soft enough, much cheaper than PCFSoft
  // The city never moves and characters use blob shadows, so the shadow map is drawn once
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.localClippingEnabled = true;
  canvasParent.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = MIST.clone();

  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, viewW() / viewH(), 1, 200);

  // Bright sky fill with a lavender ground bounce: shadows come out periwinkle, never grey
  scene.add(new THREE.HemisphereLight(0xf3f4ff, 0xd1bbff, 1.72));
  // Fixed sun with one shadow map over the whole map (front-left light in the bedroom)
  const sun = new THREE.DirectionalLight(0xffebce, 2.12);
  sun.position.set(-42, 61, 29);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(3072, 3072);
  const sc = sun.shadow.camera;
  sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48; sc.near = 20; sc.far = 130;
  sun.shadow.bias = -0.00042;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 2.45;
  scene.add(sun, sun.target);

  const world: World = { scene, camera, renderer, sun, city: null, fans: [], map: FULL_MAP, planks: [], debris: [] };
  // The far-below street: a flat mist floor so nothing reads as a hard edge
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial({ color: MIST }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = MIST_BOTTOM - 2;
  scene.add(floor);

  window.addEventListener('resize', () => {
    camera.aspect = viewW() / viewH();
    camera.updateProjectionMatrix();
    renderer.setSize(viewW(), viewH());
  });
  return world;
}

// ── Adaptive resolution ───────────────────────────────────────────────────
// Pixels are the main cost (Retina = 4× the pixels). Start at full resolution, step down a little
// whenever frames run slower than ~50fps, and probe back up once there's headroom again.
let adaptive = true;
let maxPixelRatio = 1;
let pixelRatio = 1;
let ceiling = 1; // don't climb above this for a while after a step down
let ceilingT = 0;
let windowT = 0;
let windowFrames = 0;
let windowWork = 0;
let goodWindows = 0;
const MIN_PIXEL_RATIO = 0.6;

export function adaptResolution(world: World, dt: number): void {
  if (!adaptive || dt > 0.1) return; // pinned, or a tab switch / hitch that isn't representative
  windowT += dt;
  windowFrames++;
  windowWork += dt;
  if (windowT < 1) return;
  const avgMs = (windowWork / windowFrames) * 1000;
  windowT = windowFrames = windowWork = 0;
  ceilingT = Math.max(0, ceilingT - 1);
  if (ceilingT === 0) ceiling = maxPixelRatio;
  let next = pixelRatio;
  if (avgMs > 20 && pixelRatio > MIN_PIXEL_RATIO) {
    next = Math.max(MIN_PIXEL_RATIO, pixelRatio - 0.15);
    ceiling = next + 0.05;
    ceilingT = 20;
    goodWindows = 0;
  } else if (avgMs < 17.5 && pixelRatio < ceiling) {
    if (++goodWindows >= 3) { next = Math.min(ceiling, pixelRatio + 0.1); goodWindows = 0; }
  } else {
    goodWindows = 0;
  }
  if (Math.abs(next - pixelRatio) > 0.01) {
    pixelRatio = next;
    world.renderer.setPixelRatio(pixelRatio);
    world.renderer.setSize(viewW(), viewH());
  }
}

/** Point a camera (the world's, or a split-screen seat's) at a ground target from the fixed chase angle. */
export function aimCamera(camera: THREE.PerspectiveCamera, tx: number, ty: number, tz: number, dist = CAMERA_DIST): void {
  // Portrait screens: back off until the view is as wide as a square one, so a phone held upright
  // sees the same width of roof (at the same character size) as one held sideways sees in height
  dist *= Math.max(1, 1 / camera.aspect);
  camera.position.set(tx, ty + Math.sin(CAMERA_PITCH) * dist, tz + Math.cos(CAMERA_PITCH) * dist);
  camera.lookAt(tx, ty, tz);
}

// ── Model construction ───────────────────────────────────────────────────

const shell = new THREE.MeshLambertMaterial({ vertexColors: true });
addMist(shell, true);
const plum = 0x372948, cream = 0xfff0cc, red = 0xee484c, orange = 0xff922c, yellow = 0xffcb38;
const silver = 0xd1d8ed;
const covers = [red, 0x2ba6b3, yellow, 0xec6ea2, 0x7271c9, orange];
const DEPTH = 16;

function put(parent: THREE.Object3D, geo: THREE.BufferGeometry, color: number | THREE.Material,
  x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, typeof color === 'number' ? mat(color) : color);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

function box(g: THREE.Object3D, color: number, x: number, y: number, z: number,
  w: number, h: number, d: number, radius = 0): THREE.Mesh {
  const geo = radius ? new RoundedBoxGeometry(w, h, d, 1, radius) : new THREE.BoxGeometry(w, h, d);
  return put(g, geo, color, x, y, z);
}

function ball(g: THREE.Object3D, color: number, x: number, y: number, z: number, w: number, h: number, d: number): THREE.Mesh {
  return put(g, new THREE.SphereGeometry(1, 12, 8).scale(w,h,d),color,x,y,z);
}

function disc(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, h: number, sides = 24): THREE.Mesh {
  return put(g, new THREE.CylinderGeometry(r,r,h,sides),color,x,y,z);
}

function hoop(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, t: number): THREE.Mesh {
  return put(g, new THREE.TorusGeometry(r,t,6,26),color,x,y,z);
}

function rod(g: THREE.Object3D, color: number, r: number,
  ax: number, ay: number, az: number, bx: number, by: number, bz: number): THREE.Mesh {
  const v = new THREE.Vector3(bx-ax,by-ay,bz-az);
  const m = disc(g,color,(ax+bx)/2,(ay+by)/2,(az+bz)/2,r,v.length(),6);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize());
  return m;
}

function star(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, flat = true): void {
  for (const [radius, paint, offset] of [[r*1.17, cream, 0], [r, color, .009]]) {
    const s = new THREE.Shape();
    for (let i=0; i<10; i++) {
      const a = i * Math.PI / 5, l = radius * (i%2 ? .54 : 1);
      const px = Math.sin(a)*l, py = Math.cos(a)*l;
      if (!i) s.moveTo(px,py);
      else s.lineTo(px,py);
    }
    s.closePath();
    const m = put(g,new THREE.ShapeGeometry(s),paint,x,y+(flat ? offset : 0),z+(flat ? 0 : offset));
    if (flat) m.rotation.x = -Math.PI/2;
  }
}

function printed(texture: THREE.Texture): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ map: texture });
  addMist(m);
  return m;
}

// Merge parts per roof, carrying the paint as vertex colours. Only printed
// surfaces need their own material. Keeping roofs separate lets the frustum
// cull whole blocks of toys without issuing hundreds of tiny draw calls.
function bake(root: THREE.Group, cast = true): THREE.Group {
  const out = new THREE.Group();
  const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return;
    const paint = o.material as THREE.MeshLambertMaterial;
    const batch = paint.map ? paint : shell;
    const list = batches.get(batch) ?? [];
    batches.set(batch, list);
    const geo = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    geo.applyMatrix4(o.matrixWorld);
    geo.clearGroups();
    if (!paint.map) {
      geo.deleteAttribute('uv');
      const colors = new Uint8Array(geo.attributes.position.count * 3);
      const { r, g, b } = paint.color;
      for (let i = 0; i < colors.length; i += 3) {
        colors[i] = Math.round(r*255); colors[i+1] = Math.round(g*255); colors[i+2] = Math.round(b*255);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
    }
    list.push(geo);
  });
  for (const [m,list] of batches) {
    const mesh = new THREE.Mesh(mergeGeometries(list)!,m);
    mesh.castShadow = cast && !('map' in m && m.map);
    mesh.receiveShadow = true;
    out.add(mesh);
  }
  return out;
}

function clearMap(world: World): void {
  if (!world.city) return;
  const materials = new Set<THREE.MeshLambertMaterial>();
  for (const g of [world.city, ...world.planks.map(p => p.group)]) {
    g.removeFromParent();
    g.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      if (o.material.map) materials.add(o.material);
    });
  }
  for (const m of materials) { m.map!.dispose(); m.dispose(); }
  for (const d of world.debris) d.group.removeFromParent();
  world.debris = [];
  world.fans = [];
}

/** A cardboard box city built from the same collision data as the server. */
export function setMap(world: World, map: GameMap): void {
  if (world.city && world.map === map) return;
  clearMap(world);
  const city = new THREE.Group();
  const sides = new Map<RoofStyle, THREE.MeshLambertMaterial>();
  for (const b of map.buildings) {
    const g = new THREE.Group();
    const rand = mulberry(573 + b.id * 233);
    if (!sides.has(b.style)) sides.set(b.style, printed(paintBox(b.style,rand)));
    building(g, b, map, sides.get(b.style)!, rand);
    for (const p of map.props) {
      if (map.buildingAt(p.x,p.z) !== b) continue;
      const toy = buildProp(p,rand);
      toy.position.set(p.x,p.base,p.z);
      g.add(toy);
    }
    for (const l of map.ladders) {
      if (map.buildingAt(l.x,l.z-.01) === b) ladder(g,l.x,l.z,l.foot,l.top);
    }
    for (const d of map.drums) {
      if (map.buildingAt(d.x,d.z) === b) drum(g,d.x,b.h,d.z);
    }
    city.add(bake(g));
  }
  for (const b of map.buntings) city.add(bunting(b.ax,b.az,b.bx,b.bz,b.base));
  world.planks = map.bridges.map(br => ({ group: ruler(world.scene,br), state: 0, t: 0 }));
  scenery(city,map,world.fans);
  world.city = city;
  world.scene.add(city);
  world.map = map;
  world.renderer.shadowMap.needsUpdate = true;
}

function building(g: THREE.Group, b: Building, map: GameMap, side: THREE.Material, rand: () => number): void {
  const w = b.x1-b.x0, d = b.z1-b.z0, x = (b.x1+b.x0)/2, z = (b.z1+b.z0)/2, y=b.h;
  const { wall, trim } = card[b.style];
  box(g,wall,x,y-DEPTH/2-.16,z,w-.19,DEPTH,d-.19,.13);
  box(g,trim,x,y-.155,z,w,.3,d,.074);
  put(g,new THREE.PlaneGeometry(w-.061,d-.061),printed(paintRoof(b,map,rand)),x,y,z).rotation.x=-Math.PI/2;
  for (const s of [-1,1]) {
    const zFace = z+s*(d/2+.003), xFace = x+s*(w/2+.003);
    put(g,new THREE.PlaneGeometry(w-.136,6),side,x,y-3.007,zFace).rotation.y = s<0 ? Math.PI : 0;
    put(g,new THREE.PlaneGeometry(d-.136,6),side,xFace,y-3.007,z).rotation.y = s*Math.PI/2;
  }
  // Another, slightly offset toy box below the cardboard lid.
  const shade = covers[(b.id+2)%covers.length];
  box(g,shade,x,y-6.5,z,w-.08,1.08,d-.08,.15);
  box(g,shade,x,y-9.17,z,w-.145,4.2,d-.145,.15);
  for (let n=-1; n<=1; n++) box(g,0x52314e,x+w*.281*n,y-8.28,b.z1-.062,w*.128,1.53,.125,.061);
}

function ruler(scene: THREE.Scene, br: Bridge): THREE.Group {
  const w = br.x1 - br.x0, d = br.z1 - br.z0;
  const length = Math.max(w,d), width = Math.min(w,d);
  const g = new THREE.Group();
  box(g,0xe68b22,0,-.116,0,length,.226,width,.053);
  put(g,new THREE.PlaneGeometry(length-.04,width-.05),printed(paintRuler(length)),0,.012,0).rotation.x=-Math.PI/2;
  for (const s of [-1,1]) {
    const x = s*(length/2-.229);
    box(g,plum,x,.047,0,.316,.145,.669,.024);
    for (const t of [-1,1]) rod(g,silver,.026,x,.096,t*.219,x-s*.387,.18,t*.154);
    rod(g,silver,.028,x-s*.387,.18,-.154,x-s*.387,.18,.154);
  }
  const pl = bake(g,false);
  pl.position.set((br.x0+br.x1)/2,br.h+.021,(br.z0+br.z1)/2);
  if (d>w) pl.rotation.y = Math.PI/2;
  scene.add(pl);
  return pl;
}

function ladder(g: THREE.Group, x: number, z: number, foot: number, top: number): void {
  const steps = Math.max(2,Math.round((top-foot)/.63));
  for (const s of [-1,1]) {
    box(g,0x71404f,x+s*.255,(foot+top)/2,z+.076,.079,top-foot,.074,.026);
    box(g,yellow,x+s*.29,top+.018,z-.127,.132,.066,.379,.029);
  }
  for (let i=0; i<steps; i++) {
    const y = top-i*(top-foot)/steps-.153;
    box(g,plum,x,y,z+.115,.685,.24,.18,.046);
    box(g,0x63536a,x,y+.089,z+.202,.669,.042,.029);
    for (const s of [-1,1]) rod(g,silver,.039,x+s*.239,y-.035,z+.213,x+s*.161,y-.399,z+.254);
    rod(g,cream,.039,x-.159,y-.4,z+.253,x+.159,y-.4,z+.253);
  }
  // Yellow lip is readable even when the ladder is just below the roof.
  box(g,yellow,x,top+.021,z-.074,.89,.053,.16,.022);
}

function drum(g: THREE.Group, x: number, y: number, z: number): void {
  disc(g,0xb73243,x,y+.114,z,1.077,.226,30);
  disc(g,red,x,y+.213,z,1.012,.076,30);
  for (const r of [.88,1.047]) hoop(g,r===.88 ? cream : yellow,x,y+.243,z,r,.034).rotation.x=Math.PI/2;
  for (let i=0; i<10; i++) {
    const a=i*Math.PI/5;
    disc(g,cream,x+Math.sin(a)*1.046,y+.155,z+Math.cos(a)*1.046,.058,.246,7);
  }
  star(g,yellow,x,y+.262,z,.67);
}

// Low pieces are school supplies, all with a broad uninterrupted top to land on.
// Anything as tall as the cardboard forts carries a ladder on its front face.
function buildProp(p: Prop, rand: () => number): THREE.Group {
  const g = new THREE.Group();
  const { w,d,h } = p;
  const n = Math.floor(rand()*covers.length), color=covers[n];
  const book = (wide: number, deep: number, base: number, thick: number, cover: number) => {
    box(g,cream,0,base+thick/2,0,wide-.139,thick-.101,deep-.088,.044);
    for (const edge of [base+.032,base+thick-.032]) box(g,cover,0,edge,0,wide,.064,deep,.03);
    box(g,cover,-wide/2+.065,base+thick/2,0,.148,thick,deep,.063);
    box(g,0xeab780,0,base+thick*.48,deep/2-.039,wide-.156,.019,.016);
    box(g,red,wide*.25,base+thick*.49,deep/2+.035,.139,.028,.167);
  };
  if (p.kind === 'hedge' || p.kind === 'ac' || p.kind === 'skylight') {
    const wide = Math.max(w,d), deep = Math.min(w,d);
    const count = p.kind === 'skylight' ? 1 : 2;
    for (let i=0; i<count; i++) book(wide-i*.063,deep,i*h/count,h/count,covers[(n+i)%covers.length]);
    const ink = covers[(n+1)%covers.length];
    box(g,cream,0,h+.01,0,Math.min(wide*.64,1.94),.01,deep*.57);
    for (const s of [-1,1]) box(g,ink,wide*.102,h+.019,s*deep*.09,wide*.168,.01,.063);
    star(g,red,-Math.min(wide*.16,.501),h+.024,0,deep*.195);
    box(g,0xffcb61,-wide*.4,h+.01,0,.071,.016,deep);
    if (w<d) g.rotation.y = Math.PI/2;
  } else if (p.kind === 'duct' || p.kind === 'wall') {
    // Giant striped pencil with a rounded eraser cap.
    const length = Math.max(w,d);
    const body = disc(g,color,-.13,h/2,0,h*.519,length-.768,8);
    body.rotation.z = Math.PI/2;
    disc(g,0xf17583,-length/2+.144,h/2,0,h*.502,.288,12).rotation.z = Math.PI/2;
    disc(g,silver,-length/2+.393,h/2,0,h*.525,.231,12).rotation.z = Math.PI/2;
    for (const s of [-1,1]) disc(g,0x64638b,-length/2+.396+s*.066,h/2,0,h*.532,.022,12).rotation.z = Math.PI/2;
    put(g,new THREE.ConeGeometry(h*.519,.591,8),0xf5c181,length/2-.311,h/2,0).rotation.z = -Math.PI/2;
    put(g,new THREE.ConeGeometry(.108,.199,8),plum,length/2-.079,h/2,0).rotation.z = -Math.PI/2;
    box(g,cream,.076,h+.011,0,Math.max(.24,length-1.719),.018,.059);
    if (d>w) g.rotation.y = Math.PI/2;
  } else if (p.kind === 'crate') {
    // Sturdy tin lunchbox with silver catches and an inset star on the lid.
    box(g,color,0,h*.44,0,w,h*.88,d,.137);
    box(g,plum,0,h*.73,0,w+.01,.055,d+.01,.018);
    box(g,color,0,h*.85,0,w+.025,h*.3,d+.025,.081);
    for (const s of [-1,1]) {
      box(g,silver,s*w*.277,h*.66,d*.506,.21,.272,.091,.039);
      box(g,plum,s*w*.277,h*.703,d*.55,.107,.079,.03);
      box(g,0xffffff,s*w*.279,h+.01,0,.053,.015,d-.27);
    }
    star(g,yellow,0,h+.019,0,.361);
  } else if (p.kind === 'vent') {
    box(g,color,0,h*.5,0,w,h,d,.071);
    for (let i=-1; i<=1; i++) disc(g,cream,i*.142,h+.008,i*.142,.064,.021,8);
    box(g,cream,0,h*.51,d*.496,.31,.282,.037,.018);
    box(g,color,0,h*.51,d*.536,.123,.123,.028);
  } else if (p.kind === 'chimney' || p.kind === 'tank') {
    // Stacked building blocks.
    const count = p.kind === 'tank' ? 2 : 3;
    const thick=h/count;
    for (let i=0; i<count; i++) {
      const col=covers[(n+count-i)%covers.length], y=(i+.5)*thick;
      box(g,col,0,y,0,w,thick-.012,d,.098);
      box(g,0xffde9a,0,y,d/2,w*.795,thick*.77,.026);
      box(g,0xffde9a,w/2,y,0,.026,thick*.77,d*.795);
      if (count === 3) star(g,col,0,y,d/2+.028,.211,false);
      else {
        for (const s of [-1,1]) disc(g,col,s*w*.267,y,d*.513,.112,.054).rotation.x = Math.PI/2;
      }
    }
    box(g,0xffde9a,0,h+.005,0,w*.811,.017,d*.811);
    star(g,color,0,h+.019,0,w*.31);
  } else {
    // Handmade castles with a gummed paper badge, tiny telescoping flag and battlements.
    const side = p.kind === 'hut' ? 0xcd8350 : 0xe7a164;
    box(g,side,0,h*.5,0,w,h-.04,d,.064);
    box(g,0x7f453f,0,h-.385,0,w+.039,.062,d+.036);
    box(g,0xf5bf7c,0,h-.209,0,w+.073,.34,d+.072,.043);
    box(g,0xffcf8a,0,h-.016,0,w-.027,.032,d-.027);
    for (const s of [-1,1]) {
      box(g,color,s*w*.338,h*.48,d*.502,.491,h*.531,.039);
      star(g,yellow,s*w*.338,h*.493,d*.516,.182,false);
      box(g,0xfde5b5,s*w*.343,h+.006,0,.31,.015,d);
      box(g,0xf6c48f,s*w*.493,h*.531,0,.034,h*.975,.359);
      for (let i=-1; i<=1; i++) box(g,0xf1b172,s*(w/2-.145),h+.116,i*d*.401,.285,.299,.375,.029);
    }
    for (let i=-1; i<=1; i++) box(g,0xf1b172,i*w*.219,h+.132,-d/2+.156,.362,.294,.329,.024);
    star(g,color,0,h+.015,0,.49);
    // Tape down the front corners. Leave the binder clips in the middle clear.
    for (const s of [-1,1]) {
      box(g,0xffdb94,s*(w*.5-.084),h*.425,d*.5,.135,h*.75,.043);
      box(g,0xffd385,s*(w*.5-.097),h-.195,d*.516,.18,.333,.04);
      box(g,0xb35745,s*w*.344,h*.24,d*.514,.485,.053,.027);
    }
    flag(g,-w*.419,h,-d*.364,color);
  }
  return g;
}

function flag(g: THREE.Group, x: number, y: number, z: number, color: number): void {
  rod(g,plum,.037,x,y,z,x,y+1.151,z);
  ball(g,yellow,x,y+1.166,z,.081,.081,.081);
  for (let i=0; i<5; i++) {
    const u=i*.153;
    box(g,color,x+.075+u,y+.867+.059*Math.sin(u*7),z+.069*Math.sin(u*9),.164,.413,.085,.028);
  }
  star(g,yellow,x+.349,y+.89,z+.112,.125,false);
}

function bunting(ax: number, az: number, bx: number, bz: number, base: number): THREE.Group {
  // Hang the streamers under the lip, clear of the active running lanes.
  const g = new THREE.Group();
  const n = Math.round(Math.hypot(ax-bx,az-bz)/.759);
  const x = (t: number) => ax + (bx-ax)*t;
  const z = (t: number) => az + (bz-az)*t;
  const y = (t: number) => base-.389 - Math.sin(Math.PI*t)*.46;
  for (let i=0; i<n; i++) {
    const u=i/n, v=(i+1)/n, t=(u+v)/2;
    rod(g,plum,.023,x(u),y(u),z(u),x(v),y(v),z(v));
    const flag = put(g,new THREE.ConeGeometry(.323,.49,3),covers[i%covers.length],x(t),y(t)-.19,z(t));
    flag.scale.z = .14;
    flag.rotation.z = Math.PI+Math.cos(i)*.12;
  }
  return bake(g,false);
}

// A handful of oversized desk toys frame the edges. They sit below the
// walkable roofs, with no collision or unexplained invisible walls.
function fan(city: THREE.Group, fans: THREE.Group[], x: number, z: number, angle: number): void {
  const g = new THREE.Group(), blades = new THREE.Group();
  const blue = 0x477ac2, dark = 0x303d7e;
  box(g,dark,0,-3.22,0,3.825,.659,2.411,.246);
  box(g,blue,0,-2.974,0,3.49,.407,2.183,.187);
  box(g,blue,0,-1.799,-.29,.784,2.118,.632,.303);
  disc(g,dark,0,0,-.422,2.54,.547,36).rotation.x = Math.PI/2;
  for (const r of [2.474,2.234,1.591,.797]) hoop(g,r===2.474 ? blue : silver,0,0,.341,r,r===2.474 ? .14 : .037);
  for (let i=0; i<10; i++) {
    const a=i*Math.PI/5;
    rod(g,silver,.033,Math.cos(a)*.32,Math.sin(a)*.32,.499,Math.cos(a)*2.443,Math.sin(a)*2.443,.321);
    if (i%2) {
      const blade = ball(blades,0x82e0ec,Math.cos(a)*1.306,Math.sin(a)*1.306,0,1.075,.537,.147);
      blade.rotation.z=a+.344;
    }
  }
  disc(g,blue,0,0,.491,.587,.241,18).rotation.x=Math.PI/2;
  disc(g,cream,0,0,.633,.374,.076,18).rotation.x=Math.PI/2;
  g.position.set(x,-2.427,z);
  g.rotation.order = 'YXZ';
  g.rotation.set(-.41,angle,0);
  const pivot = new THREE.Group();
  pivot.position.copy(g.position); pivot.rotation.copy(g.rotation);
  const rotor = bake(blades,false);
  pivot.add(rotor);
  fans.push(rotor);
  city.add(bake(g,false),pivot);
}

function crane(city: THREE.Group, x: number, z: number, side: number): void {
  const g = new THREE.Group();
  for (const s of [-1,1]) {
    box(g,orange,s*.417,-4,0,.236,11,.34,.062);
    box(g,yellow,2.67,1.629+s*.466,0,7.144,.237,.331,.076);
  }
  for (let i=0; i<12; i++) {
    const y = 1.324-i*.852, d=i%2 ? 1 : -1;
    rod(g,yellow,.078,d*.397,y,0,-d*.397,y-.873,0);
  }
  for (let i=0; i<8; i++) {
    const u=i*.839-.671;
    rod(g,orange,.087,u,1.214,0,u+.42,2.041,0);
    rod(g,orange,.087,u+.42,2.041,0,u+.848,1.214,0);
  }
  box(g,0xffa02c,0,.511,0,1.62,1.569,1.42,.156);
  box(g,0x495483,0,.626,.031,1.672,1.005,1.453,.11);
  box(g,0x98def2,0,.721,.744,1.147,.685,.14,.061);
  rod(g,plum,.046,5.67,1.314,0,5.67,-.49,0);
  hoop(g,plum,5.67,-.657,0,.213,.071);
  put(g,new THREE.TorusGeometry(.798,.279,8,22,Math.PI),red,5.67,-1.927,0);
  for (const s of [-1,1]) {
    disc(g,red,5.67+s*.798,-2.286,0,.278,.734);
    disc(g,silver,5.67+s*.798,-2.857,0,.269,.391);
  }
  g.position.set(x,0,z); g.rotation.y=side*.51;
  city.add(bake(g,false));
}

function scenery(city: THREE.Group, map: GameMap, fans: THREE.Group[]): void {
  const g = new THREE.Group();
  const rng = mulberry(403);
  const ids = new Set(map.roofIds);
  // Distant fort silhouettes give the gaps a sense of depth.
  for (let i=-5; i<=5; i++) for (let j=-4; j<=4; j++) {
    const x=i*9.67 + rng()*2, z=j*8.46 + rng()*2;
    const h = Math.abs(i)>3 || Math.abs(j)>3 ? -5.3-rng()*6 : -8.16-rng()*3;
    const r = 4+rng()*4;
    box(g,covers[Math.floor(rng()*6)],x,h-5,z,r,10,r*.94,.241);
    box(g,0xfddab4,x,h,z,r+.093,.502,r*.94+.093,.139);
    if (rng()>.52) box(g,covers[Math.floor(rng()*6)],x+.517,h+.686,z,r*.52,1.67,r*.516,.18);
  }
  for (const b of BUILDINGS) if (!ids.has(b.id)) {
    const x=(b.x0+b.x1)/2, z=(b.z0+b.z1)/2;
    for (let j=-1; j<=1; j++) {
      const size=1.419+rng();
      ball(g,0xfff9f2,x+j*1.98,-6+rng()*.921,z,size,1.21,size);
    }
  }
  city.add(bake(g,false));
  const nearest = (x: number,z: number) => Math.min(...map.buildings.map(b => Math.hypot(
    Math.max(0,b.x0-x,x-b.x1),Math.max(0,b.z0-z,z-b.z1))));
  for (const b of map.buildings) {
    const x=(b.x0+b.x1)/2, z=(b.z0+b.z1)/2;
    if (b.id % 2 === 0 && nearest(b.x0-4,z)>3.92) fan(city,fans,b.x0-4,z,1.02);
    else if (b.id % 3 !== 2 && nearest(b.x1+4,z)>3.92) fan(city,fans,b.x1+4,z,-1.02);
    if (b.id % 2 === 0 && nearest(x,b.z0-4.9)>4.47) crane(city,x-3,b.z0-5.193,1);
  }
}

export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Weak planks: shake while cracking (1), drop away as tumbling debris when collapsed (2),
 * pop back when rebuilt (0). Returns which planks changed state this frame.
 */
export function updatePlanks(world: World, states: number[], dt: number): { i: number; to: number }[] {
  for (const rotor of world.fans) rotor.rotation.z -= dt * 2.8;
  const changes: { i: number; to: number }[] = [];
  world.planks.forEach((pl, i) => {
    const to = states[i] ?? 0;
    const g = pl.group;
    const base = g.userData.base ?? (g.userData.base = g.position.clone());
    if (to !== pl.state) {
      changes.push({ i, to });
      if (to === 2) {
        // Drop a copy as debris; hide the real one until it's rebuilt
        const falling = g.clone();
        world.scene.add(falling);
        world.debris.push({ group: falling, vy: 0, spin: (Math.random() - 0.5) * 3, t: 0 });
        g.visible = false;
      }
      if (to === 0) { g.visible = true; pl.t = 0; }
      pl.state = to;
    }
    pl.t += dt;
    if (pl.state === 1) {
      // Creaking: jitter that grows until it gives way
      const k = 0.02 + Math.min(1, pl.t) * 0.05;
      g.position.set(base.x + (Math.random() - 0.5) * k, base.y - Math.random() * k, base.z + (Math.random() - 0.5) * k);
    } else if (pl.state === 0) {
      g.position.copy(base);
      g.scale.setScalar(Math.min(1, 0.6 + pl.t * 1.6)); // rebuilt: little pop
    }
  });
  for (let i = world.debris.length - 1; i >= 0; i--) {
    const d = world.debris[i];
    d.t += dt;
    d.vy -= 20 * dt;
    d.group.position.y += d.vy * dt;
    d.group.rotation.z += d.spin * dt;
    d.group.rotation.x += d.spin * 0.6 * dt;
    if (d.t > 2.5) { d.group.removeFromParent(); world.debris.splice(i, 1); }
  }
  return changes;
}
