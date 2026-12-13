// Gamepad in the menus: the stick / d-pad moves a focus ring between the buttons, A presses, B leaves
// (or goes back), Start readies up, the bumpers flip your character. Also: holding Select shows the
// scoreboard, and the `pad` class on <html> swaps the key hints for pad buttons (`nin` for
// Nintendo-style labels). In-match movement is input.ts. With
// several seats (split screen) only seat 1's pad drives the menus; padPresses() hands every pad's
// presses to game.ts for the other seats' lobby buttons and for joining.
import { CONFIRM_KEYS, connectedPads, menuSource, noteDevice, padsFor } from './input';
import { gamepadUsed } from './touch';

/** Pads that get Nintendo labels (A/B and X/Y swapped). */
export const NINTENDO = /nintendo|pro controller|joy-con|switch|8bitdo/i;

// Standard gamepad indices follow positions. In menus follow the printed A and B instead.
const standard = { confirm: 0, back: 1 };
const nintendo = { confirm: 1, back: 0 };
export function menuButtons(id: string) {
  return NINTENDO.test(id) ? nintendo : standard;
}

export const START = 9;
const X = 2, Y = 3, LB = 4, RB = 5, SELECT = 8, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;
const REPEAT_DELAY = 400, REPEAT_EVERY = 150; // ms, holding a direction

let prevDir = '';
let repeatAt = 0;
let lastKey = ''; // data-a / data-m of the focused button, to find it again after a re-render
let selectHeld = false;
let capture: { cb: (button: number) => void; index: number | null } | null = null;
let hintPad = ''; // id of the pad the menus last saw, for its button labels
let pick: ((pad: Gamepad, button: number) => void) | null = null;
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
export function pickPad(cb: typeof pick): void {
  pick = cb;
}

/** Call once a frame. */
export function pollPad(): void {
  const all = connectedPads();
  const pressedOnAll = new Map(all.map(p => [p.index, p.buttons.map(b => b.pressed)]));
  presses = all.flatMap(p => pressedOnAll.get(p.index)!.flatMap((on, i) => (on && !prevAll.get(p.index)?.[i] ? [{ pad: p, button: i }] : [])));
  prevAll = pressedOnAll;
  if (presses.length) noteDevice({ index: presses[0].pad.index, id: presses[0].pad.id });
  if (pick && presses.length) {
    const cb = pick, { pad, button } = presses[0];
    pick = null;
    presses = [];
    cb(pad, button);
    return;
  }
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
  // Changing the menu owner mustn't turn their held Start into a second
  // press and immediately close the menu they just opened.
  const drivesMenu = (pad: Gamepad) => pads.some(p => p.index === pad.index);
  const down = (i: number) => presses.some(q => q.button === i && drivesMenu(q.pad));
  selectHeld = !!now[SELECT];
  if (capture) {
    // Start can cancel from the menu owner's pad as well as the one being configured.
    const { cb, index } = capture;
    const button = down(START) ? START : presses.find(q => index === null ? drivesMenu(q.pad) : q.pad.index === index)?.button;
    if (button !== undefined) { capture = null; cb(button); }
    return;
  }

  const screen = document.querySelector<HTMLElement>('.ui .screen.on');
  if (!screen || !html.classList.contains('pad')) return;
  if (document.activeElement instanceof HTMLInputElement && !screen.querySelector('.letters')) return;
  const buttons = enabledButtons(screen);
  if (!buttons.length) return;
  const dir = now[UP] ? 'u' : now[DOWN] ? 'd' : now[LEFT] ? 'l' : now[RIGHT] ? 'r' : stickDirection(ax, ay);
  const click = (sel: string) => screen.querySelector<HTMLElement>(sel)?.click();
  const buttonsForPad = menuButtons(hintPad);
  if (down(SELECT)) return click('[data-a=settings]');
  if (down(buttonsForPad.back)) return back(screen);
  if (down(X)) return click('[data-a=rules]');
  if (down(Y)) return click('[data-a=kit-0]');
  if (down(START)) return click(screen.classList.contains('menu') ? '[data-a=back]' : '[data-a=ready], [data-a=save], [data-a=confirm]');
  const cur = document.activeElement instanceof HTMLElement && buttons.includes(document.activeElement) ? document.activeElement : null;
  if (!cur) {
    // Take over the on-screen keyboard without entering a letter on the same press.
    focus(screen.querySelector<HTMLElement>('.letters button') ?? buttons.find(b => lastKey && key(b) === lastKey) ?? initial(buttons));
    prevDir = dir;
    repeatAt = performance.now() + REPEAT_DELAY;
    return;
  }

  const t = performance.now();
  if (dir && (dir !== prevDir || t >= repeatAt)) {
    repeatAt = t + (dir !== prevDir ? REPEAT_DELAY : REPEAT_EVERY);
    move(cur, buttons, dir);
  }
  prevDir = dir;

  if (down(buttonsForPad.confirm)) cur.click();
  if (down(LB)) click('[data-a=prev]');
  if (down(RB)) click('[data-a=next]');
}

function stickDirection(x: number, y: number): string {
  if (Math.max(Math.abs(x), Math.abs(y)) <= 0.5) return '';
  if (Math.abs(x) > Math.abs(y)) return x < 0 ? 'l' : 'r';
  return y < 0 ? 'u' : 'd';
}

function initial(buttons: HTMLElement[]): HTMLElement {
  return buttons.find(b => b.classList.contains('pink')) ?? buttons[0];
}

function back(screen: HTMLElement): void {
  screen.querySelector<HTMLElement>('[data-a=leave], [data-a=back]')?.click();
}

/** Stick, D-pad and keys follow the same focus path. Left/right edit sliders in place. */
function move(from: HTMLElement, buttons: HTMLElement[], dir: string): void {
  if (from.hasAttribute('data-slider') && (dir === 'l' || dir === 'r')) {
    from.dispatchEvent(new CustomEvent('nudge', { detail: dir === 'l' ? -1 : 1 }));
  } else {
    const next = nearest(from, buttons, dir) ?? from;
    if (next !== document.activeElement) focus(next);
  }
}

function key(b: HTMLElement): string {
  return b.dataset.a ?? b.dataset.m ?? '';
}

function focus(b: HTMLElement): void {
  b.focus({ preventScroll: true });
  b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  lastKey = key(b);
}

/** Keep left/right in the current row. Up/down can step into an offset card
 * instead of skipping all the way to a perfectly aligned header or footer. */
function nearest(from: HTMLElement, buttons: HTMLElement[], dir: string): HTMLElement | null {
  const vertical = dir === 'u' || dir === 'd';
  const o = from.getBoundingClientRect();
  let best: HTMLElement | null = null, bestScore = Infinity, inRow = false;
  for (const b of buttons) {
    if (b === from) continue;
    const p = b.getBoundingClientRect();
    const dx = (p.left + p.right - o.left - o.right) / 2;
    const dy = (p.top + p.bottom - o.top - o.bottom) / 2;
    const along = dir === 'u' ? -dy : dir === 'd' ? dy : dir === 'l' ? -dx : dx;
    const across = vertical ? Math.abs(dx) : Math.abs(dy);
    // Measure the sideways gap from the edges. Ready and Loadout are much
    // wider than the icon buttons immediately above or below them.
    const gap = Math.max(0, across - (vertical ? p.width + o.width : p.height + o.height) / 2);
    if (along < 4 || gap > along) continue;
    const sameRow = !vertical && gap === 0;
    const score = along + (gap ? across + gap * 2 : across / 2);
    if (sameRow !== inRow ? sameRow : score < bestScore) {
      bestScore = score;
      best = b;
      inRow = sameRow;
    }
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
  if (!screen || e.target instanceof HTMLInputElement || e.altKey || e.ctrlKey || e.metaKey) return;
  if (capture && e.code !== 'Escape') return;
  if (screen.classList.contains('lobby') && menuSource() !== 'keys') return;
  if (e.code === 'Escape') {
    if (screen.classList.contains('lobby')) return;
    if (!e.repeat) back(screen);
    e.stopImmediatePropagation();
    return;
  }
  const dir = dirs[e.code], submit = CONFIRM_KEYS.has(e.code);
  const tab = e.code === 'Tab';
  if (!dir && !submit && !tab) return;
  e.preventDefault();
  html.classList.add('key-nav');
  const buttons = enabledButtons(screen);
  if (!buttons.length) return;
  const cur = buttons.find(b => b === document.activeElement) ?? initial(buttons);
  if (submit) {
    if (!e.repeat) cur.click();
  } else if (tab) {
    const all = [...screen.querySelectorAll<HTMLElement>('button:enabled, input')].filter(b => b.offsetParent !== null);
    focus(all[(all.indexOf(cur) + (e.shiftKey ? -1 : 1) + all.length) % all.length]);
  } else {
    move(cur, buttons, dir);
  }
});
