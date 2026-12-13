// Shared construction and batching for the static city and its moving toys.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const MIST = new THREE.Color(0xa6c8fc);
const MIST_TOP = -0.25; // world y where walls start fading
export const MIST_BOTTOM = -15;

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

const shell = new THREE.MeshLambertMaterial({ vertexColors: true });
addMist(shell, true);
export const plum = 0x372948, cream = 0xfff0cc, red = 0xee484c, orange = 0xff922c, yellow = 0xffcb38;
export const silver = 0xd1d8ed;

export function put(parent: THREE.Object3D, geo: THREE.BufferGeometry, color: number | THREE.Material,
  x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, typeof color === 'number' ? mat(color) : color);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

export function box(g: THREE.Object3D, color: number, x: number, y: number, z: number,
  w: number, h: number, d: number, radius = 0): THREE.Mesh {
  const geo = radius ? new RoundedBoxGeometry(w, h, d, 1, radius) : new THREE.BoxGeometry(w, h, d);
  return put(g, geo, color, x, y, z);
}

export function ball(g: THREE.Object3D, color: number, x: number, y: number, z: number, w: number, h: number, d: number): THREE.Mesh {
  return put(g, new THREE.SphereGeometry(1, 12, 8).scale(w,h,d),color,x,y,z);
}

export function disc(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, h: number, sides = 24): THREE.Mesh {
  return put(g, new THREE.CylinderGeometry(r,r,h,sides),color,x,y,z);
}

export function hoop(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, t: number): THREE.Mesh {
  return put(g, new THREE.TorusGeometry(r,t,6,26),color,x,y,z);
}

export function rod(g: THREE.Object3D, color: number, r: number,
  ax: number, ay: number, az: number, bx: number, by: number, bz: number): THREE.Mesh {
  const v = new THREE.Vector3(bx-ax,by-ay,bz-az);
  const m = disc(g,color,(ax+bx)/2,(ay+by)/2,(az+bz)/2,r,v.length(),6);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize());
  return m;
}

export function star(g: THREE.Object3D, color: number, x: number, y: number, z: number, r: number, flat = true): void {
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

export function printed(texture: THREE.Texture): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ map: texture });
  addMist(m);
  return m;
}

// Merge parts per roof, carrying the paint as vertex colours. Only printed
// surfaces need their own material. Keeping roofs separate lets the frustum
// cull whole blocks of toys without issuing hundreds of tiny draw calls.
export function bake(root: THREE.Group, cast = true): THREE.Group {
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
