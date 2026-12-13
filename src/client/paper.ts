// Paper, stamps and screen-printed markings are drawn once, at map load.
// All coordinates here are in metres, so the print stays the same size as roofs change.
import * as THREE from 'three';
import type { Building, GameMap, RoofStyle } from '../shared/map';

type Pen = CanvasRenderingContext2D;
const ink = '#5c3953', cream = '#fff6db', red = '#f4535e', blue = '#479bc9', yellow = '#ffcb35';

export const card: Record<RoofStyle, { paper: string; fold: string; wall: number; trim: number; tape: string }> = {
  plaza:  { paper: '#f6cc92', fold: '#d99a65', wall: 0xc07753, trim: 0xefab67, tape: '#f15f62' },
  cream:  { paper: '#ffdda3', fold: '#e5ac6d', wall: 0xc4845c, trim: 0xffc877, tape: '#58bdb9' },
  terra:  { paper: '#ffb999', fold: '#e98c75', wall: 0xc36258, trim: 0xff9269, tape: '#ffde71' },
  mint:   { paper: '#a5e2d3', fold: '#63bcbb', wall: 0x429aa6, trim: 0x6fd4bb, tape: '#ffbd55' },
  garden: { paper: '#c4e493', fold: '#93be69', wall: 0x6da080, trim: 0xa2d270, tape: '#5ea882' },
  tower:  { paper: '#dbc5ff', fold: '#b998de', wall: 0x8065b2, trim: 0xbc93ef, tape: '#f495b6' },
};

function paper(w: number, d: number, density: number): Pen {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * density);
  c.height = Math.ceil(d * density);
  const ctx = c.getContext('2d')!;
  ctx.scale(c.width / w, c.height / d);
  ctx.lineCap = ctx.lineJoin = 'round';
  return ctx;
}

function texture(ctx: Pen): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function disk(c: Pen, x: number, y: number, r: number, color: string): void {
  c.fillStyle = color;
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
}

function line(c: Pen, color: string, width: number, ...points: number[]): void {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) c.lineTo(points[i], points[i+1]);
  c.stroke();
}

function star(c: Pen, r: number, color: string, stroke = cream): void {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5, l = i % 2 ? r * .53 : r;
    c.lineTo(Math.sin(a) * l, -Math.cos(a) * l);
  }
  c.closePath();
  c.lineWidth = r * .25;
  c.strokeStyle = stroke; c.stroke();
  c.fillStyle = color; c.fill();
}

// A little two-colour stamp of the courier. Printed on the spawn parcel.
function stamp(c: Pen): void {
  c.save();
  c.rotate(-.16);
  c.strokeStyle = c.fillStyle = '#bf6d49';
  c.globalAlpha = .47;
  c.lineWidth = .092;
  c.beginPath(); c.arc(0, 0, 2.13, 0, 2 * Math.PI); c.stroke();
  c.lineWidth = .045;
  c.beginPath(); c.arc(0, 0, 1.99, 0, 2 * Math.PI); c.stroke();
  c.lineWidth = .09;
  c.beginPath(); c.ellipse(0, .35, 1, .77, 0, 0, Math.PI * 2); c.stroke();
  for (const s of [-1, 1]) {
    c.beginPath(); c.ellipse(s*.46, -.86, .23, .62, s * .32, 0, Math.PI*2); c.stroke();
    disk(c, s*.394, .278, .118, '#bf6d49');
    for (let i = 0; i < 3; i++) {
      const x = s*(1.214+i*.164);
      line(c, '#bf6d49', .059, x, .26, x-s*.068, .42);
    }
    c.beginPath(); c.arc(s*.149, .534, .15, .12, Math.PI - .12); c.stroke();
  }
  for (const a of [-1,1]) {
    c.save(); c.translate(a * 1.25, -.653); c.rotate(.3*a);
    star(c, .191, '#bf6d49', '#bf6d49'); c.restore();
  }
  c.restore();
}

function decal(c: Pen, n: number): void {
  c.save();
  c.shadowColor = '#55244055';
  c.shadowOffsetY = 2;
  c.shadowBlur = 2;
  if (n === 0) star(c, .496, yellow);
  if (n === 1) {
    c.fillStyle = cream; c.fillRect(-.53, -.355, 1.06, .71);
    c.shadowColor = 'transparent';
    c.strokeStyle = blue; c.lineWidth = .059;
    c.strokeRect(-.44, -.276, .88, .554);
    line(c, blue, .056, -.416,-.227,0,.063,.416,-.227);
    disk(c, 0, .063, .121, red);
  }
  if (n === 2) {
    disk(c, 0, 0, .498, cream);
    c.shadowColor = 'transparent';
    disk(c, 0, 0, .421, yellow);
    for (const s of [-1,1]) disk(c, s*.162, -.087, .055, ink);
    c.strokeStyle = ink; c.lineWidth = .058;
    c.beginPath(); c.arc(0, .025, .201, .16, Math.PI - .16); c.stroke();
  }
  if (n === 3) {
    for (const [i, color] of [cream,red,yellow,'#5fd0a5',blue,cream].entries()) {
      c.beginPath(); c.arc(0, .212, .55 - i * .091, Math.PI, 2*Math.PI);
      c.strokeStyle = color; c.lineWidth = .119; c.stroke();
    }
    for (const s of [-1,1]) disk(c, s*.316, .195, .118, cream);
  }
  c.restore();
}

function tape(c: Pen, x: number, y: number, a: number, length: number, color: string, wide = .54): void {
  c.save();
  c.translate(x, y);
  c.rotate(a);
  c.fillStyle = color;
  c.fillRect(-length/2, -wide/2, length, wide);
  c.beginPath();
  for (const s of [-1, 1]) for (let i = 0; i < 7; i++) {
    const dx = length / 2 * s, dy = -wide/2 + wide * i / 7;
    c.moveTo(dx, dy); c.lineTo(dx + s * .061, dy + wide / 14); c.lineTo(dx, dy + wide / 7);
  }
  c.fill();
  c.fillStyle = '#ffffff46';
  c.fillRect(-length / 2, -wide / 2 + .038, length, .044);
  c.setLineDash([.18, .16]);
  line(c, '#fff5dbb5', .052, -.5 * length, 0, .5 * length, 0);
  c.restore();
}

function fibres(c: Pen, w: number, h: number, random: () => number): void {
  for (let i = 0; i < w * h * 29; i++) {
    c.fillStyle = i % 2 ? '#fffde536' : '#56233518';
    c.fillRect(random()*w, random()*h, .018 + random()*.067, .016 + random()*.037);
  }
}

export function paintRoof(b: Building, map: GameMap, rand: () => number): THREE.CanvasTexture {
  const w = b.x1-b.x0, d = b.z1-b.z0;
  const c = paper(w, d, 50);
  const { paper: paperColor, fold, tape: accent } = card[b.style];
  const grad = c.createLinearGradient(0, 0, w*.8, d);
  grad.addColorStop(0, paperColor);
  grad.addColorStop(.59, paperColor);
  grad.addColorStop(1, fold);
  c.fillStyle = grad;
  c.fillRect(0, 0, w, d);
  // Two broad folded flaps. Raised highlights and dark grooves stay legible in motion.
  const seam = Math.round(d * (b.style === 'plaza' ? .5 : .31 + .35*rand())*10)/10;
  c.fillStyle = '#fff1c82b';
  c.fillRect(0, 0, w, seam);
  line(c, '#8146335e', .042, 0, seam, w, seam);
  line(c, '#fff9e579', .05, 0, seam+.041, w, seam+.041);
  c.fillStyle = '#fffff12d';
  c.fillRect(0, seam-.36, w, .72);
  for (const s of [1, -1]) {
    c.save();
    if (s < 0) { c.translate(w, d); c.rotate(Math.PI); }
    c.strokeStyle = '#fff8daca';
    c.lineWidth = .068;
    c.setLineDash([.27,.17]);
    c.beginPath(); c.moveTo(.226, d-.226); c.lineTo(.226, .226); c.lineTo(w-.226, .226); c.stroke();
    c.setLineDash([]);
    tape(c, .72, .68, -.76, 2.68, accent);
    tape(c, w-1.11, .38, .08, 1.11, '#fff2c7ca', .47);
    c.translate(1.165 + rand(), d*.276 + .5*rand());
    c.rotate((rand()-.5) * 1.29);
    decal(c, (b.id+(s === 1 ? 2 : 1))%4);
    c.restore();
  }
  if (b.style === 'plaza') {
    c.save(); c.translate(w/2, d/2); stamp(c); c.restore();
    for (let i = 0; i < 4; i++) {
      const s = i < 2 ? -1 : 1;
      const x = w/2 + (i%2 ? 1 : -1) * 6.61;
      c.save(); c.translate(x, d/2 + s * 4.46); c.rotate(-.29 * s);
      for (let n = -2; n <= 2; n++) line(c, n % 2 ? '#f65c67b3' : '#388dce9c', .142, n*.28, 0, n*.28+.164, -.24);
      c.restore();
    }
  } else {
    // Paperclip doodle and dotted paths between corners.
    c.save();
    c.setLineDash([.18,.19]);
    c.lineWidth = .073;
    c.strokeStyle = '#fffadcab';
    const y = d * .72;
    c.beginPath(); c.moveTo(.6, y); c.bezierCurveTo(w*.24, d*1.03, w*.5, d*.4, w-.5, y-.67); c.stroke();
    c.restore();
    c.save(); c.translate(w*.57, d*.61); c.rotate(rand()*.7-.29); c.globalAlpha = .21;
    star(c, 1.6, '#fff8c7'); c.restore();
  }
  // Alignment marks lead to each breakaway ruler.
  for (const r of map.bridges) {
    if (r.x1 <= b.x0 || r.z1 <= b.z0 || r.x0 >= b.x1 || r.z0 >= b.z1) continue;
    const dx = (r.x0+r.x1)/2-b.x0, dz = (r.z0+r.z1)/2-b.z0;
    c.save();
    c.translate(Math.min(w-.72, Math.max(.72, dx)), Math.min(d-.72, Math.max(.72, dz)));
    c.rotate(dx < 0 ? -Math.PI/2 : dx > w ? Math.PI/2 : dz > d ? Math.PI : 0);
    for (let n=0; n<2; n++) {
      line(c, '#a3554177', .173, -.282,.29,.0,.08,.282,.29);
      line(c, '#fff8dd', .133, -.282,.25,0,.04,.282,.25);
      c.translate(0,.29);
    }
    c.restore();
  }
  fibres(c, w, d, rand);
  // Baked contact shadows keep small pieces grounded even with realtime shadows off.
  c.save();
  c.fillStyle = '#61365555';
  c.shadowColor = '#521341be';
  c.shadowBlur = 14;
  c.shadowOffsetY = 4;
  for (const p of map.props) {
    const x = p.x-b.x0, z = p.z-b.z0;
    if (x > 0 && z > 0 && x < w && z < d) {
      c.beginPath(); c.roundRect(x-p.w/2,z-p.d/2,p.w,p.d,.145); c.fill();
    }
  }
  for (const drum of map.drums) {
    const x = drum.x-b.x0, z = drum.z-b.z0;
    if (x > 0 && z > 0 && x < w && z < d) disk(c,x,z,1.08,'#61365555');
  }
  c.restore();
  return texture(c);
}

export function paintBox(style: RoofStyle, rand: () => number): THREE.CanvasTexture {
  const c = paper(11, 6, 32);
  const { fold, tape: accent } = card[style];
  c.fillStyle = fold;
  c.fillRect(0, 0, 11, 6);
  // Exposed corrugation, a folded overhang and packing tape.
  c.fillStyle = '#7b3e39';
  c.fillRect(0, 0, 11, .26);
  for (let i = 0; i < 50; i++) {
    line(c, '#f2b175', .045, i*.22,.21,i*.22+.088,.081,i*.22+.18,.21);
  }
  line(c, '#fff0bd', .052, 0,.025,11,.025);
  line(c, '#ffcb94', .058, 0,.26,11,.26);
  line(c, '#83423199', .057, 0,.71,11,.71);
  line(c, '#ffedbe80', .035, 0,.768,11,.768);
  for (const x of [1.32, 9.68]) tape(c, x, .653, Math.PI/2, 1.94, accent, .73);
  c.fillStyle = '#fff6db68';
  c.fillRect(5.2,0,.732,6);
  line(c,'#72395066',.054,5.566,.03,5.566,6);
  for (let i = 0; i < 2; i++) {
    c.save(); c.translate(2.46 + i*5.61, 1.847 + i*.648); c.rotate(.12 - i*.319);
    if (!i) {
      c.lineWidth = .07; c.strokeStyle = '#67303c80'; c.strokeRect(-.735,-.491,1.47,1.089);
      for (const s of [-1,1]) {
        const x = .29*s;
        line(c,'#67303c80',.1,x,.34,x,-.237);
        line(c,'#67303c80',.1,x-.136,-.077,x,-.273,x+.136,-.077);
      }
    } else {
      c.scale(1.38,1.38);
      decal(c,Math.floor(rand()*4));
    }
    c.restore();
  }
  fibres(c,11,6,rand);
  return texture(c);
}

export function paintRuler(len: number): THREE.CanvasTexture {
  const c = paper(len, 1.2, 64);
  c.fillStyle = '#ffcd39';
  c.fillRect(0, 0, len, 1.2);
  c.fillStyle = '#fff8a854';
  c.fillRect(0,.27,len,.6);
  for (let i = 0; i < len*6; i++) {
    const x = i/6;
    line(c, '#a3422e', .039, x, 0, x, i%3 ? .145 : .297);
    line(c, '#a3422e', .041, x, 1.2, x, i%3 ? 1.05 : .914);
    if (i%6 === 3) {
      c.font = 'bold .35px sans-serif';
      c.fillStyle = '#b04a27';
      c.textAlign = 'center';
      c.fillText(String((i+3)/6),x,.701);
    }
    if (i%6 === 0 && i) {
      disk(c,x,.602,.102,'#ffec92');
      disk(c,x,.584,.081,'#a6492e');
    }
  }
  line(c, '#fff8a2', .03, 0, .032, len, .032);
  return texture(c);
}
