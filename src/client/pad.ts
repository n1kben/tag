// Gamepad in the menus: the stick / d-pad moves a focus ring between the buttons, A presses, B leaves
// (or goes back), Start readies up, the bumpers flip your character. Also: holding Select shows the
// scoreboard, and the `pad` class on <html> swaps the key hints for pad buttons (`nin` for
// Nintendo-style labels, where A and B, X and Y trade places). In-match movement is input.ts. With
// several seats (split screen) only seat 1's pad drives the menus; padPresses() hands every pad's
// presses to game.ts for the other seats' lobby buttons and for joining.
import { connectedPads, menuSource, noteDevice, padsFor } from './input';
import { gamepadUsed } from './touch';

/** Pads that get Nintendo labels (A/B and X/Y swapped). */
export const NINTENDO = /nintendo|pro controller|joy-con|switch|8bitdo/i;

const A = 0, B = 1, Y = 3, LB = 4, RB = 5, SELECT = 8, START = 9, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;
const REPEAT_DELAY = 400, REPEAT_EVERY = 150; // ms, holding a direction

let prev: boolean[] = [];
let prevDir = '';
let repeatAt = 0;
let lastKey = ''; // data-a / data-m of the focused button, to find it again after a re-render
let selectHeld = false;
let capture: { cb: (button: number) => void; index: number | null } | null = null;
let hintPad = ''; // id of the pad the menus last saw, for its button labels
let pick: ((pad: Gamepad) => void) | null = null;
let prevAll = new Map<number, boolean[]>(); // per pad index, for picking among every pad
let presses: { pad: Gamepad; button: number }[] = [];
let claim: ((pad: Gamepad, button: number) => boolean) | null = null;

const html = document.documentElement;
const setPad = (on: boolean) => html.classList.toggle('pad', on);
window.addEventListener('keydown', () => { if (typeof menuSource() !== 'object') setPad(false); }, { capture: true });
window.addEventListener('pointerdown', () => { setPad(false); html.classList.remove('key-nav'); }, { capture: true });

/** Select (−) held: show the scoreboard. */
export function padBoardHeld(): boolean {
  return selectHeld;
}

/** The CONTROLS screen: the next fresh button press on pad `index` (or the menu pads) goes to `cb` instead of the menus. null cancels. */
export function capturePad(cb: ((button: number) => void) | null, index: number | null = null): void {
  capture = cb && { cb, index };
}

/** The pad the menus last saw (for hints when one player has every pad). */
export function hintPadId(): string {
  return hintPad;
}

/** Fresh button presses on every pad this frame. */
export function padPresses(): readonly { pad: Gamepad; button: number }[] {
  return presses;
}

/** game.ts: offered every fresh press first; true takes it (a free pad joining), so it doesn't press a menu button too. */
export function onPadPress(cb: ((pad: Gamepad, button: number) => boolean) | null): void {
  claim = cb;
}

/** The lobby's + PLAYER: the next fresh button press on any pad, even ones the menus ignore, picks it. null cancels. */
export function pickPad(cb: ((pad: Gamepad) => void) | null): void {
  pick = cb;
}

/** Call once a frame. */
export function pollPad(): void {
  const all = connectedPads();
  const pressedOnAll = new Map(all.map(p => [p.index, p.buttons.map(b => b.pressed)]));
  presses = all.flatMap(p => pressedOnAll.get(p.index)!.flatMap((on, i) => (on && !prevAll.get(p.index)?.[i] ? [{ pad: p, button: i }] : [])));
  prevAll = pressedOnAll;
  if (presses.length) noteDevice({ index: presses[0].pad.index, id: presses[0].pad.id });
  if (pick && presses.length) { const cb = pick, fresh = presses[0].pad; pick = null; prev = fresh.buttons.map(b => b.pressed); presses = []; cb(fresh); return; }
  const claimed = new Set<number>();
  for (const q of presses) if (!claimed.has(q.pad.index) && claim?.(q.pad, q.button)) claimed.add(q.pad.index);
  presses = presses.filter(q => !claimed.has(q.pad.index));

  const pads = padsFor(menuSource()).filter(p => !claimed.has(p.index));
  const now: boolean[] = [];
  let ax = 0, ay = 0;
  for (const p of pads) {
    p.buttons.forEach((b, i) => { now[i] ||= b.pressed; });
    if (Math.hypot(p.axes[0] ?? 0, p.axes[1] ?? 0) > Math.hypot(ax, ay)) { ax = p.axes[0]; ay = p.axes[1]; }
    if (p.buttons.some(b => b.pressed) || Math.hypot(p.axes[0] ?? 0, p.axes[1] ?? 0) > 0.5) {
      setPad(true);
      html.classList.toggle('nin', NINTENDO.test(p.id));
      hintPad = p.id;
      gamepadUsed();
    }
  }
  const was = prev;
  const down = (i: number) => !!now[i] && !was[i];
  prev = now;
  selectHeld = !!now[SELECT];
  if (capture) {
    // Only fresh presses: the A that picked the row doesn't count until it's let go and pressed again
    const { cb, index } = capture;
    const hit = presses.find(q => (index === null ? pads.some(p => p.index === q.pad.index) : q.pad.index === index));
    if (hit) { capture = null; cb(hit.button); }
    return;
  }

  const screen = document.querySelector<HTMLElement>('.ui .screen.on');
  if (!screen || !html.classList.contains('pad') || document.activeElement instanceof HTMLInputElement) return;
  const buttons = enabledButtons(screen);
  if (!buttons.length) return;
  const dir = now[UP] || ay < -0.5 ? 'u' : now[DOWN] || ay > 0.5 ? 'd' : now[LEFT] || ax < -0.5 ? 'l' : now[RIGHT] || ax > 0.5 ? 'r' : '';
  const cur = document.activeElement instanceof HTMLElement && buttons.includes(document.activeElement) ? document.activeElement : null;
  if (!cur) {
    // Nothing focused yet (the press that wakes the pad only shows the ring), or the screen re-rendered under us
    focus(buttons.find(b => lastKey && key(b) === lastKey) ?? buttons.find(b => b.classList.contains('pink')) ?? buttons[0]);
    prevDir = dir;
    repeatAt = performance.now() + REPEAT_DELAY;
    return;
  }

  const t = performance.now();
  if (dir && (dir !== prevDir || t >= repeatAt)) {
    repeatAt = t + (dir !== prevDir ? REPEAT_DELAY : REPEAT_EVERY);
    if (!slide(cur, dir)) {
      const next = nearest(cur, buttons, dir);
      if (next) focus(next);
    }
  }
  prevDir = dir;

  const click = (sel: string) => screen.querySelector<HTMLElement>(sel)?.click();
  if (down(Y)) click('[data-a=kit-0]');
  if (down(A)) cur.click();
  if (down(B)) click('[data-a=leave], [data-a=back]');
  if (down(START)) click('[data-a=ready], [data-a=save], [data-a=confirm]');
  if (down(START) && screen.classList.contains('menu')) click('[data-a=back]');
  if (down(LB)) click('[data-a=prev]');
  if (down(RB)) click('[data-a=next]');
}

/** Left / right on a volume slider moves it a tenth instead of moving the focus. */
function slide(b: HTMLElement | null | undefined, dir: string): boolean {
  if (!b?.hasAttribute('data-slider') || (dir !== 'l' && dir !== 'r')) return false;
  b.dispatchEvent(new CustomEvent('nudge', { detail: dir === 'l' ? -1 : 1 }));
  return true;
}

function key(b: HTMLElement): string {
  return b.dataset.a ?? b.dataset.m ?? '';
}

function focus(b: HTMLElement): void {
  b.focus({ preventScroll: true });
  b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  lastKey = key(b);
}

/** The closest button within 45° of a direction, preferring ones in line with this one. */
function nearest(from: HTMLElement, buttons: HTMLElement[], dir: string): HTMLElement | null {
  const c = (e: HTMLElement) => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const o = c(from);
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const b of buttons) {
    if (b === from) continue;
    const p = c(b), dx = p.x - o.x, dy = p.y - o.y;
    const along = dir === 'u' ? -dy : dir === 'd' ? dy : dir === 'l' ? -dx : dx;
    const across = dir === 'u' || dir === 'd' ? Math.abs(dx) : Math.abs(dy);
    if (along < 4 || across > along) continue;
    const score = along + across * 2;
    if (score < bestScore) { bestScore = score; best = b; }
  }
  return best;
}

// Arrow keys and WASD use the same spatial menu navigation as the stick. The
// text fields still own normal typing, and the keyboard can still join P2.
function enabledButtons(screen: HTMLElement): HTMLElement[] {
  return [...screen.querySelectorAll<HTMLElement>('button:enabled')].filter(b => b.offsetParent !== null);
}

const dirs: Record<string, string> = {
  ArrowUp: 'u', ArrowLeft: 'l', ArrowRight: 'r', ArrowDown: 'd', KeyW: 'u', KeyA: 'l', KeyD: 'r', KeyS: 'd',
};
window.addEventListener('keydown', e => {
  const screen = document.querySelector<HTMLElement>('.ui .screen.on');
  if (!screen || e.target instanceof HTMLInputElement || e.altKey || e.ctrlKey || e.metaKey || capture) return;
  if (screen.classList.contains('lobby') && menuSource() !== 'keys') return;
  if (e.code === 'KeyL') {
    const kit = screen.querySelector<HTMLElement>('[data-a=kit-0], [data-a=save]');
    if (kit && !e.repeat) { e.preventDefault(); kit.click(); }
    return;
  }
  if (e.code === 'Escape') {
    if (screen.classList.contains('menu') || screen.classList.contains('lobby')) return;
    if (screen.classList.contains('on')) screen.querySelector<HTMLElement>('[data-a=back]')?.click();
    e.stopImmediatePropagation();
    return;
  }
  const dir = dirs[e.code], submit = ['Enter', 'NumpadEnter', 'Space'].includes(e.code);
  const tab = e.code === 'Tab';
  if (!dir && !submit && !tab) return;
  e.preventDefault();
  html.classList.add('key-nav');
  const buttons = enabledButtons(screen);
  if (!buttons.length) return;
  const cur = buttons.find(b => b === document.activeElement);
  const initial = buttons.find(b => b.classList.contains('pink')) ?? buttons[0];
  if (submit) {
    if (!e.repeat) (cur ?? initial).click();
  } else if (tab) {
    const all = [...screen.querySelectorAll<HTMLElement>('button:enabled, input')].filter(b => b.offsetParent !== null);
    focus(all[(all.indexOf(cur ?? initial) + (e.shiftKey ? -1 : 1) + all.length) % all.length]);
  } else {
    const from = cur ?? initial;
    if (!slide(cur, dir)) focus(nearest(from, buttons, dir) ?? from);
  }
});
