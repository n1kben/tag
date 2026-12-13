// Tiny illustrated stickers shared by the loadout, lobby and item belt.
import { ITEMS, type ItemId } from '../shared/items';

const star = '<path fill="#ffe152" d="m24 7 5 11 12 1-9 9 2 12-10-6-10 6 2-12-9-9 12-1z"/>';
const snow = '<path stroke="white" stroke-width="3.3" d="M24 10v28m-5-25 5 4 5-4m-10 22 5-4 5 4M12 17l24 14M12 31l24-14M13 23l5-3-1-6m14 20-1-6 5-3M13 25l5 3-1 6m14-20-1 6 5 3"/>';
const shine = '<path stroke="white" stroke-width="3" d="M13 21q1-6 7-8"/>';
const bolt = '<path fill="#ffdf40" d="M23 4h15L26 20h12L13 45l7-18H9z"/>';
const sparks = '<path d="M6 17 2 15m10-4L9 5m27 6 3-5m2 11 4-2"/>';
const ice = '<path fill="#50b9ff" d="m7 13 14-9 19 6 2 25-16 9-19-7z"/><path stroke="#bafcff" d="m10 14 16 6 11-7m-11 7v20"/>';
const ring = '<ellipse cx="24" cy="33" rx="18" ry="7"/>';
const spring = '<path d="M13 38C-6 18 53 24 33 36C21 42 -6 15 26 15 59 16 22 36 11 16 6 7 27 3 35 10 41 16 25 21 18 15"/>';
const shapes: Record<ItemId, string> = {
  frost: '<circle cx="24" cy="24" r="19" fill="#309efd"/>' + snow + shine,
  pop: '<path fill="#ff594c" d="m23 2 5 12 12-8-4 14 10 3-11 7 4 11-13-6-7 11-4-12-13 3 8-12-8-9 14 2z"/>' + star,
  vortex: '<path fill="#9768df" d="M43 12C26-11-8 16 10 35 23 48 45 34 31 20 24 14 14 25 24 27 13 33 13 16 25 15 38 14 43 29 36 41 49 34 48 20 43 12Z"/><path stroke="white" d="M10 24q0-12 15-15"/>',
  flash: '<path fill="#ffbb27" d="m25 2 4 14 14-7-8 13 11 7-15 2-2 14-8-12-13 6 5-13-11-6 15-3z"/><circle fill="#fff" cx="24" cy="24" r="8"/>',
  bubble: '<circle cx="21" cy="25" r="17" fill="#f3a5fb"/><path d="M14 37q14 6 19-9" stroke="#ad67cb" stroke-width="4"/>' + shine + '<circle cx="37" cy="11" r="7" fill="#c2fbff"/>',
  spark: bolt + '<path stroke="#fff4b8" d="M25 8h6l-9 12"/>',
  syrup: '<path fill="#ffac25" d="M10 9h28v29q0 5-6 5H16q-6 0-6-5Z"/><rect x="7" y="6" width="34" height="9" rx="4" fill="#ffe356"/><path fill="#fff5c3" d="M10 23h28v12H10z"/><path fill="#eb7541" d="m24 21 5 9-5 5-5-5z"/>',
  fan: '<circle cx="24" cy="24" r="20" fill="#b3ebff"/><path fill="#6883eb" d="M24 24C3 8 33 0 24 24c20-18 25 12 0 0 18 20-12 25 0 0-20 18-25-12 0 0Z"/><circle cx="24" cy="24" r="4" fill="#ffe457"/>',
  peel: '<path fill="#ffdb3d" d="m21 6 7-1c-3 15 6 26 16 26-9 12-16 0-19-5 4 10-1 17-11 17 7-9 5-11 7-17-1 7-13 11-18 5 14-2 21-14 18-25Z"/><path stroke="#fff8b6" d="M24 15q1 7-8 13"/>',
  spring: '<g stroke-width="8">' + spring + '</g><g stroke-width="3" stroke="#61ddff">' + spring + '</g>',
  mine: '<g fill="#fc584f">' + ring + '<path d="M9 31C8 6 40 6 39 31q-15 9-30 0Z"/></g><ellipse fill="#ffdc49" cx="24" cy="16" rx="8" ry="4"/>' + sparks,
  snare: '<g fill="#7066bf">' + ring + '</g>' + ice + snow,
  gust: '<path stroke-width="5" d="M8 16h21c12 0 7-14-1-9M4 23h33c10 0 8 12 0 10M11 30h12c10 0 3 14-4 9"/><path stroke="#a8fff7" d="M8 16h21M4 23h33M11 30h12"/>',
  gong: '<circle cx="23" cy="23" r="19" fill="#f79d24"/><circle cx="23" cy="23" r="14" fill="#ffe27a"/><circle cx="23" cy="23" r="6" fill="#ffab42"/><path stroke-width="5" d="m31 31 12 12"/><circle cx="32" cy="32" r="6" fill="#fc5851"/>',
  magnet: '<path fill="#f85255" d="M5 10h11v15c0 11 16 11 16 0V10h11v15c0 25-38 25-38 0Z"/><path fill="#b3e6ff" d="M5 7h11v9H5zM32 7h11v9H32z"/>',
  dash: '<path fill="#69d9ff" d="M16 8h10l13 16-13 16H16l12-16z"/><path fill="#f8ffff" d="M5 8h10l13 16-13 16H5l12-16z"/>',
  leap: '<path fill="#7bcaff" d="m5 21 19-16 19 16H31v11H17V21z"/><path stroke="white" d="m18 16 6-5 6 5"/><path d="M17 38h14M21 43h6"/>',
  rush: '<path fill="#ff7145" d="M6 30C2 19 16 18 11 9q8 2 10 9 7-7 3-16 18 9 11 25 6-2 6-9C51 48 11 54 6 30Z"/><path fill="#ffe54e" d="M17 40q-6-7 5-13l3-6q12 11 3 19Z"/>',
  guard: '<path fill="#47cc93" d="M5 10 24 3l19 7q-2 26-19 34Q7 36 5 10Z"/><path fill="#a5ffd8" stroke="none" d="M10 14 24 8v29Q14 31 10 14Z"/><path stroke="white" stroke-width="5" d="m16 23 6 6 11-13"/>',
  dive: '<path fill="#f078be" d="m6 20 18 18 18-18H31V6H17v14z"/><path d="M4 37l10 5h20l10-5M4 27l4 4m36-4-4 4"/>',
};

export function hex(color: number): string {
  return '#' + color.toString(16).padStart(6, '0');
}

export function sticker(kind: ItemId): string {
  return `<svg class="sticker" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="#392543" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round">${shapes[kind]}</svg>`;
}

export function tint(kind: ItemId): string {
  return `--tint:${hex(ITEMS[kind].color)}`;
}

const symbols = {
  pencil: '<path d="m4 15 11-11 5 5L9 20l-6 1zM13 6l5 5M4 15l5 5"/>',
  play: '<path d="M8 4 20 12 8 20Z" fill="currentColor"/>',
  gamepad: '<path d="M9 6h6c4-2 6 1 7 9q0 7-6 1H8q-8 7-6-2C3 6 5 4 9 6Z"/><path d="M6 11h4m-2-2v4m7-1h.1m2.8-2h.1"/>',
  rules: '<path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/>',
  friends: '<circle cx="9" cy="7" r="3.3"/><path d="M2 20v-1a7 6 0 0 1 14 0v1Zm14-16a3 3 0 0 1 0 6m2 3q4 1 4 7h-3"/>',
  ticket: '<path d="M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4zM15 6v2m0 3v2m0 3v2"/>',
  cog: '<path d="M10 2h4l1 3 3 1 3-.4 1.5 3.5L20 12l2.5 3-2 3.5-3-.5-2.5 1-1 3h-4l-1-3-3-1-3 .5L1.5 15 4 12 1.5 9 3 5.5 6 6l3-1Z"/><circle cx="12" cy="12" r="3.5"/>',
  crown: '<path d="m2 6 6 4 4-7 4 7 6-4-3 12H5zM6 21h12" fill="#ffcc31"/>',
  back: '<path d="m11 5-7 7 7 7M4 12h16"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M4 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="m4 12 5 5 11-11"/>',
};
export function icon(name: keyof typeof symbols): string {
  return `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${symbols[name]}</svg>`;
}
