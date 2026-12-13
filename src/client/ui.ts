import * as THREE from 'three';
import './style.css';
import { Character } from './characters';
import { CHARACTERS, MAX_BOTS, MAX_PLAYERS, TICK_RATE } from '../shared/constants';
import { BOT_LEVELS, ROUND_TIMES, halfTime, opposite, type MatchRules } from '../shared/rules';
import { compareScores, type Half, type LobbyPlayer, type Phase, type Score, type Standing } from '../shared/protocol';
import { DEFAULT_LOADOUT, ITEM_IDS, ITEMS, isLoadout, type ItemId, type Loadout } from '../shared/items';
import { icon, sticker, tint } from './stickers';
import type { Role } from '../shared/sim';
import { SLOTS, PAD_ACTIONS, PAD_BUTTONS, bindsVersion, connectedPads, keyBindable, keyBinds, keyName, padBinds, padsFor, resetBinds, setBind, type InputSource, type PadAction } from './input';
import { NINTENDO, START, capturePad, hintPadId } from './pad';
import { setVolume, sfx, toggleVolume, volumes } from './audio';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}

/** Make `live` match the tree `twin` sits in, with `keep` standing in for `twin` and never detached. */
function keepAround(live: HTMLElement, keep: HTMLElement, twin: HTMLElement): void {
  let k = keep, t = twin;
  while (k !== live) {
    const kp = k.parentElement!, tp = t.parentElement!;
    const kids = [...tp.childNodes], i = kids.indexOf(t);
    for (const c of [...kp.childNodes]) if (c !== k) c.remove();
    k.before(...kids.slice(0, i));
    k.after(...kids.slice(i + 1));
    if (kp !== live) kp.className = tp.className;
    k = kp; t = tp;
  }
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// ── Portraits rendered from the real 3D characters ────────────────────────
const portraitCache = new Map<number, string>();
let portraitRenderer: THREE.WebGLRenderer | null = null;

export function portrait(character: number): string {
  if (portraitCache.has(character)) return portraitCache.get(character)!;
  try {
    if (!portraitRenderer) {
      portraitRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      portraitRenderer.setSize(220, 220);
    }
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa2e0, 2.2));
    const sun = new THREE.DirectionalLight(0xfff1dc, 1.4);
    sun.position.set(-2, 4, 4);
    scene.add(sun);
    const ch = new Character(character, character >= 8);
    if (character === 9) ch.setRole('tagger');
    ch.setRingVisible(false);
    ch.update(0.016, { speed: 0, vy: 0, grounded: true, lunge: 0, aiming: 0, frozen: false, chilled: false });
    ch.root.rotation.y = -0.35;
    scene.add(ch.root);
    const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
    const tall = character === 0;
    cam.position.set(0, 1.67, tall ? 4.19 : 3.71);
    cam.lookAt(0, tall ? 1.03 : .905, 0);
    portraitRenderer.render(scene, cam);
    const url = portraitRenderer.domElement.toDataURL('image/png');
    ch.dispose();
    portraitCache.set(character, url);
    return url;
  } catch {
    return '';
  }
}


export function loadKit(n: number): Loadout {
  try {
    const kit = JSON.parse(localStorage.getItem('kit-' + n) ?? 'null');
    if (isLoadout(kit)) return kit;
  } catch { /* Private browsing may disable storage. */ }
  return [...DEFAULT_LOADOUT];
}

export interface TitleHandlers { practice(): void; create(): void; join(code: string): void }
interface LobbyRoom { code: string; hostId: number; rules: MatchRules }
export interface LobbyHandlers {
  rules(rules: MatchRules): void;
  kit(kit: Loadout, seat: number): void;
  rename(name: string, seat: number): void;
  character(delta: number, seat: number): void;
  addSeat(): void;
  changeDevice(seat: number): void; // the next key or pad press becomes this player's device
  identify(seat: number): void; // pointing at their card: buzz their pad
  controlsFor(seat: number | null): void; // their CONTROLS screen opened (their pad drives it) or closed
  dropSeat(seat: number): void;
  ready(): void;
  addBot(): void;
  removeBot(): void;
  leave(): void;
}

export interface MenuHandlers {
  resume(): void;
  changeDevice(): void; // as on the lobby card: the next key or pad press becomes this player's device
  controls(): void;
  dropOut?: () => void;
  leave(): void;
}


export interface HudState {
  phase: Phase;
  half: Half;
  timeLeft: number;
  role: Role;
  alive: boolean;
  frozen: number;
  blind: number;
  kit: Loadout;
  cooldowns: number[];
  respawn: number;
  scores: Standing[];
  id: number;
  threats: number;
  actionHint: string;
  aimSlot: number;
  hop: number;
}

const seconds = (ticks: number) => (ticks / TICK_RATE).toFixed(1) + 's';
const finishTime = (ticks: number) => (ticks / TICK_RATE).toFixed(2) + 's';
// An active timer should never say 0.0 while the action is still locked.
const remaining = (s: number) => Math.max(.1, s).toFixed(1);
const clock = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const settingsButton = `<button class="btn round corner" data-a="settings" aria-label="Settings">
  ${icon('cog')}${hint('', padKey('View', '−'))}</button>`;

function schedule(rules: MatchRules, away = false): string {
  const first = away ? opposite(rules.first) : rules.first;
  const action = (r: Role) => r === 'runner' ? 'Run' : 'Chase';
  return `${action(first)} ${clock(halfTime(rules, 1))} → ${action(opposite(first))} ${clock(halfTime(rules, 2))}`;
}

export class UI {
  readonly root = el('div', 'ui');
  private title = el('div', 'screen title');
  private lastTitleButton = 'practice';
  private entry = el('div', 'screen overlay');
  private locker = el('div', 'screen overlay');
  private lobby = el('div', 'screen lobby');
  private end = el('div', 'screen overlay');
  private controls = el('div', 'screen sky');
  private settings = el('div', 'screen sky');
  private rules = el('div', 'screen sky');
  private menu = el('div', 'screen menu');
  private hud = el('div', 'hud');
  private debugEl = el('div', 'debug');
  private titleStatus!: HTMLDivElement;
  private feed = el('div', 'feed');
  private board = el('div', 'board panel');
  private seats: SeatHud[] = [];
  private boardRect: Rect | null = null; // three-way split: the board lives in the spare quarter
  private lobbyHandlers: LobbyHandlers | null = null;
  private lobbyArgs: Parameters<UI['updateLobby']> | null = null; // to redraw the lobby on the way back from CONTROLS
  private controlsOff: (() => void) | null = null;
  private names = new Map<number, { name: string; character: number }>();
  private boardKey = '';

  constructor() {
    this.root.append(this.hud, this.title, this.entry, this.locker, this.lobby, this.end, this.controls, this.settings, this.rules, this.menu, this.debugEl);
    document.body.appendChild(this.root);

    this.hud.append(this.feed, this.board);
    this.board.style.display = 'none';
  }

  /** Seat n's HUD (made on first use). Seat 1's role also lands on .hud, where tests read it. */
  seat(n: number): SeatHud {
    while (this.seats.length <= n) {
      const first = this.seats.length === 0;
      const h = new SeatHud(role => { if (first) this.hud.dataset.role = role; });
      this.hud.insertBefore(h.root, this.feed);
      this.seats.push(h);
    }
    return this.seats[n];
  }

  /** Lay the seats out (and drop the HUDs of seats that left). */
  placeSeats(rects: Rect[], devices: (InputSource | null)[], boardRect: Rect | null): void {
    while (this.seats.length > rects.length) this.seats.pop()!.root.remove();
    rects.forEach((r, i) => this.seat(i).place(r, rects.length > 1 ? devices[i] : null));
    this.boardRect = boardRect;
  }

  setNames(players: LobbyPlayer[]): void {
    for (const p of players) this.names.set(p.id, { name: p.name, character: p.character });
  }

  nameOf(id: number | null): string {
    return id === null ? '' : this.names.get(id)?.name ?? `#${id}`;
  }


  showTitle(h: TitleHandlers): void {
    this.hideAll();
    this.title.innerHTML = `
      <div class="title-stack">
        <h1 class="logo" aria-label="Rooftop Fu"><span data-word="ROOFTOP">ROOFTOP</span>
          <strong data-word="FU!">FU!</strong></h1>
        <div class="title-buttons">
          <button class="btn pink" data-a="practice">${icon('play')}Play solo${icon('arrow')}</button>
          <button class="btn" data-a="create">${icon('friends')}Create room${icon('arrow')}</button>
          <button class="btn" data-a="join">${icon('ticket')}Join room${icon('arrow')}</button>
        </div>
        <div class="status"></div>
      </div>
      ${settingsButton}
      <div class="legend">${hint('<kbd>↑ ↓ ← →</kbd> Move &nbsp; <kbd>Enter</kbd> Select &nbsp; <kbd>Esc</kbd> Back', 'Stick or D-pad &nbsp; <kbd>A</kbd> Select &nbsp; <kbd>B</kbd> Back')}</div>`;
    this.titleStatus = this.title.querySelector('.status')!;
    this.title.querySelector('[data-a=practice]')!.addEventListener('click', h.practice);
    this.title.querySelector('[data-a=create]')!.addEventListener('click', h.create);
    this.title.querySelector('[data-a=join]')!.addEventListener('click', () =>
      this.keypad(null, code => h.join(code), () => this.showTitle(h)));
    this.title.querySelector('[data-a=settings]')!.addEventListener('click', () => this.showSettings());
    for (const b of this.title.querySelectorAll<HTMLButtonElement>('.title-buttons button')) {
      b.addEventListener('click', () => { this.lastTitleButton = b.dataset.a!; });
    }
    this.title.classList.add('on');
    this.title.querySelector<HTMLElement>(`[data-a=${this.lastTitleButton}]`)?.focus({ preventScroll: true });
  }

  /** Room codes and player names share the same controller keyboard. */
  private keypad(name: string | null, accept: (text: string) => void, back: () => void): void {
    this.hideAll();
    const root = this.entry;
    root.classList.add('on');
    const rename = name !== null;
    const alphabet = rename ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_' : 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    root.innerHTML = `<div class="panel col keypad">
      <h2>${rename ? 'Player name' : 'Join room'}</h2>
      <input class="${rename ? 'name-entry' : 'code-in'}" aria-label="${rename ? 'Player name' : 'Room code'}"
        maxlength="${rename ? 16 : 5}" autocomplete="off" placeholder="${rename ? 'Your name' : 'CODE'}">
      <div class="letters">${[...alphabet].map(c => `<button data-a="type-${c}">${c}</button>`).join('')}
        ${rename ? '<button data-a="case" aria-label="Change case">Aa</button><button data-a="space" aria-label="Space">␣</button>' : ''}</div>
      <div class="row"><button class="btn small" data-a="back">Back</button>
        ${rename ? '<button class="btn small" data-a="clear">Clear</button>' : ''}
        <button class="btn small" data-a="erase">Erase</button><button class="btn pink" data-a="confirm">${rename ? 'Save' : 'Join'}</button></div>
      <div class="status"></div></div>`;
    const field = root.querySelector('input')!;
    field.value = name ?? '';
    this.titleStatus = root.querySelector('.status')!;
    const submit = () => {
      const text = field.value.trim();
      if (rename && !text) return this.setStatus('Enter a name to save.');
      if (!rename && text.length !== 5) return this.setStatus('Enter the five letters or numbers on the invite.');
      accept(rename ? text : text.toUpperCase());
    };
    const on = (a: string, fn: () => void) => root.querySelector(`[data-a=${a}]`)?.addEventListener('click', fn);
    const keys = root.querySelectorAll<HTMLButtonElement>('[data-a^=type-]');
    const edit = (value: string) => {
      field.classList.remove('replace');
      field.value = value;
      this.setStatus('');
    };
    const type = (c: string) => {
      const value = field.classList.contains('replace') ? '' : field.value;
      if (value.length < field.maxLength) edit(value + c);
    };
    on('confirm', submit);
    on('back', back);
    on('clear', () => edit(''));
    on('erase', () => edit(Array.from(field.value).slice(0, -1).join('')));
    on('space', () => type(' '));
    let lower = false;
    on('case', () => {
      lower = !lower;
      keys.forEach((key, i) => { key.textContent = lower ? alphabet[i].toLowerCase() : alphabet[i]; });
    });
    for (const key of keys) {
      key.onclick = () => type(key.textContent!);
    }
    field.onfocus = () => field.classList.remove('replace');
    field.oninput = () => this.setStatus('');
    field.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'Enter') submit();
      if (e.key === 'Escape') back();
    };
    if (document.documentElement.classList.contains('pad')) {
      field.classList.toggle('replace', rename);
      keys[0].focus();
    } else {
      field.focus();
      field.select();
    }
  }

  setStatus(text: string): void {
    if (this.titleStatus) this.titleStatus.textContent = text;
  }

  // ── Settings: Music and Sound volume, over the title or the lobby (the in-match menu has the same rows) ──
  showSettings(): void {
    const from = this.lobby.classList.contains('on') ? this.lobby : this.title;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.a : null;
    this.hideAll();
    const back = () => {
      this.hideAll();
      from.classList.add('on');
      if (from === this.lobby && this.lobbyArgs) this.updateLobby(...this.lobbyArgs);
      from.querySelector<HTMLElement>(previous ? `[data-a="${previous}"]` : '.pink')?.focus({ preventScroll: true });
    };
    const render = () => {
      const had = document.activeElement instanceof HTMLElement && this.settings.contains(document.activeElement) ? document.activeElement.dataset.a : null;
      this.settings.innerHTML = `
        <div class="panel col">
          <div class="display" style="font-size:48px;color:var(--yellow)">SETTINGS</div>
          ${volumeRows()}
          <div class="volume-tip">Left / right to adjust · ${hint('<kbd>Enter</kbd>', '<kbd>A</kbd>')} to mute or restore</div>
          <button class="btn pink" data-a="back">BACK</button>
        </div>`;
      bindVolume(this.settings);
      this.settings.querySelector('[data-a=back]')!.addEventListener('click', back);
      this.settings.querySelector<HTMLElement>(had ? `[data-a=${had}]` : '[data-slider]')?.focus({ preventScroll: true });
    };
    this.settings.classList.add('on');
    render();
  }

  // ── Controls: pick a device and an action, press the key or button for it ──
  /** Opens on `device`: the player who asked's. */
  showControls(device: InputSource, back: () => void): void {
    this.hideAll();
    let pad: number | null = typeof device === 'object' ? padsFor(device)[0]?.index ?? null : null; // null: the keyboard
    let stopKey = () => {};
    const listen = (action: PadAction | null) => {
      stopKey();
      stopKey = () => {};
      capturePad(null);
      render(action);
      if (!action) return;
      const id = pad === null ? 'keys' : connectedPads().find(p => p.index === pad)?.id;
      if (!id) return;
      if (pad === null) {
        // Swallow the key (it mustn't press the focused button, mute, …); fixed keys keep it waiting
        const onKey = (e: KeyboardEvent) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (e.repeat) return;
          if (e.code === 'Escape') listen(null);
          else if (keyBindable(e.code)) { setBind('keys', action, e.code); listen(null); }
        };
        window.addEventListener('keydown', onKey, { capture: true });
        stopKey = () => window.removeEventListener('keydown', onKey, { capture: true });
      } else {
        capturePad(i => {
          if (i in PAD_BUTTONS) { setBind(id, action, i); listen(null); }
          else if (i === START) listen(null);
          else listen(action); // d-pad and Select stay fixed
        }, pad);
      }
    };
    const render = (listening: PadAction | null) => {
      const had = document.activeElement instanceof HTMLElement && this.controls.contains(document.activeElement) ? document.activeElement.dataset.a : 'bind-jump';
      const pads = connectedPads();
      if (pad !== null && !pads.some(p => p.index === pad)) pad = null;
      const cur = pads.find(p => p.index === pad);
      const nintendo = cur && NINTENDO.test(cur.id);
      const help = !cur ? 'Pick an action, then press a key. Movement, Tab, Esc, M and P are fixed.'
        : listening ? `Press a button to bind it. Press ${nintendo ? '+' : 'Start'} or Esc to cancel.`
        : `Pick an action, then press a button on that controller. The stick, D-pad, ${nintendo ? '− and +' : 'View and Start'} are fixed.`;
      const shown = (a: PadAction) => cur ? padBinds(a, cur.id).map(i => padKey(...PAD_BUTTONS[i])).join(' ') || '<kbd>—</kbd>'
        : keyBinds(a).map(k => `<kbd>${esc(keyName(k))}</kbd>`).join(' ') || '<kbd>—</kbd>';
      this.controls.innerHTML = `
        <div class="panel col">
          <div class="display" style="font-size:48px;color:var(--yellow)">CONTROLS</div>
          <div class="seg">
            <button data-a="dev-keys" class="${pad === null ? 'on' : ''}">KEYBOARD</button>
            ${pads.map(p => `<button data-a="dev-${p.index}" class="${p.index === pad ? 'on' : ''}" title="${esc(p.id)}">PAD ${p.index + 1}</button>`).join('')}
          </div>
          <div style="font-weight:600;color:#8a7bb5">${cur ? `${esc(padName(cur.id))}: every controller of this model shares these` : 'Keyboard'}</div>
          <div class="binds ${nintendo ? 'nin' : 'xbl'}">${PAD_ACTIONS.map(a => `
            <div>${ACTION_LABEL[a]}</div>
            <button class="btn ${a === listening ? 'listen' : ''}" data-a="bind-${a}">${a === listening ? (cur ? 'PRESS A BUTTON…' : 'PRESS A KEY…') : shown(a)}</button>`).join('')}
          </div>
          <div style="font-weight:600;color:#8a7bb5">${help}</div>
          <div class="row"><button class="btn small" data-a="reset">RESET</button><button class="btn pink" data-a="back">${listening ? 'CANCEL' : 'BACK'}</button></div>
        </div>`;
      const on = (a: string, fn: () => void) => this.controls.querySelector(`[data-a=${a}]`)?.addEventListener('click', fn);
      on('dev-keys', () => { pad = null; listen(null); });
      for (const p of pads) on(`dev-${p.index}`, () => { pad = p.index; listen(null); });
      for (const a of PAD_ACTIONS) on(`bind-${a}`, () => listen(a === listening ? null : a));
      on('reset', () => { resetBinds(cur ? cur.id : 'keys'); listen(null); });
      on('back', listening ? () => listen(null) : back);
      this.controls.querySelector<HTMLElement>(`[data-a=${had}]`)?.focus({ preventScroll: true }); // the pad's ring stays put
    };
    const replug = () => listen(null);
    addEventListener('gamepadconnected', replug);
    addEventListener('gamepaddisconnected', replug);
    this.controlsOff = () => { stopKey(); capturePad(null); removeEventListener('gamepadconnected', replug); removeEventListener('gamepaddisconnected', replug); };
    this.controls.classList.add('on');
    listen(null);
  }

  /** In a match (Esc / Start): RESUME, DEVICE and CONTROLS (as on the lobby card), MUSIC and SOUND, DROP OUT (split-screen seats), LEAVE MATCH (asks first). */
  showMenu(h: MenuHandlers, seat: number | null, device: InputSource, changing: boolean): void {
    let sure = false;
    const render = () => {
      const had = document.activeElement instanceof HTMLElement && this.menu.contains(document.activeElement) ? document.activeElement.dataset.a : 'back';
      this.menu.innerHTML = `
        <div class="panel col">
          <div class="display" style="font-size:44px;color:var(--yellow)">${seat !== null ? `<span style="color:${SEAT_COLORS[seat]}">P${seat + 1}</span> ` : ''}MENU</div>
          <button class="btn pink" data-a="back">${sure ? 'CANCEL' : 'RESUME'}</button>
          <button class="btn ${changing ? 'yellow' : ''}" data-a="device" title="${esc(deviceTitle(device))}">${changing ? 'PRESS A BUTTON OR KEY…' : `DEVICE: ${deviceLabel(device)}`}</button>
          <button class="btn" data-a="controls">CONTROLS</button>
          ${volumeRows()}
          ${h.dropOut ? '<button class="btn" data-a="drop">DROP OUT</button>' : ''}
          <button class="btn ${sure ? 'yellow' : ''}" data-a="quit">${sure ? 'SURE? LEAVE THE ROOM' : 'LEAVE MATCH'}</button>
          <div style="font-weight:600;color:#8a7bb5">The match keeps going${seat !== null ? ' for the others' : ''} while this is open.</div>
        </div>`;
      const on = (a: string, fn: () => void) => this.menu.querySelector(`[data-a=${a}]`)?.addEventListener('click', fn);
      on('back', () => { if (sure) { sure = false; render(); } else h.resume(); });
      on('device', h.changeDevice);
      on('controls', h.controls);
      bindVolume(this.menu);
      on('drop', () => h.dropOut?.());
      on('quit', () => { if (sure) h.leave(); else { sure = true; render(); } });
      this.menu.querySelector<HTMLElement>(`[data-a=${had}]`)?.focus({ preventScroll: true });
    };
    this.menu.classList.add('on');
    render();
  }

  /** The lobby itself is up (not CONTROLS over it): its per-player pad buttons and joining apply. */
  lobbyShowing(): boolean {
    return this.lobby.classList.contains('on');
  }

  hideMenu(): void {
    this.menu.classList.remove('on');
  }

  // ── Lobby ───────────────────────────────────────────────────────────────
  showLobby(h: LobbyHandlers): void {
    this.hideAll();
    this.lobbyHandlers = h;
    this.lobby.classList.add('on');
  }

  /** Rebuild from the newest roster, then put the ring back on the launching button. */
  private returnToLobby(action: string): void {
    this.hideAll();
    this.lobby.classList.add('on');
    if (this.lobbyArgs) this.updateLobby(...this.lobbyArgs);
    this.lobby.querySelector<HTMLElement>(`[data-a="${action}"]:enabled`)?.focus();
  }

  /** `local`: this screen's players (split-screen seats), seat 1 first. `joining`: + PLAYER is waiting for a device. */
  updateLobby(room: LobbyRoom, players: LobbyPlayer[], local: LocalSeat[], inMatch: boolean, last: Standing[] | undefined, joining: boolean): void {
    this.lobbyArgs = [room, players, local, inMatch, last, joining];
    this.setNames(players);
    if (!this.lobby.classList.contains('on') || !this.lobbyHandlers) return;
    const h = this.lobbyHandlers;
    const myId = local[0]?.id ?? -1;
    const host = myId === room.hostId;
    const roomId = room.code;
    const me = players.find(p => p.id === myId);
    const seatOf = (id: number) => local.findIndex(l => l.id === id);
    const humans = players.filter(p => !p.bot).sort((a, b) => {
      // Keep every local player's controls visible in a crowded online room.
      const order = (p: LobbyPlayer) => seatOf(p.id) < 0 ? local.length : seatOf(p.id);
      return order(a) - order(b);
    });
    const bots = players.length - humans.length;
    const focus = document.activeElement instanceof HTMLElement && this.lobby.contains(document.activeElement) ? document.activeElement.dataset.a : null;
    const away = !bots && players.findIndex(p => p.id === myId) % 2 === 1;
    const card = (p: LobbyPlayer) => {
      const n = seatOf(p.id);
      const arrows = n < 0 ? '' : `<div class="arrows">
        <button aria-label="Previous toy" data-a="${n ? 'prev-' + n : 'prev'}">‹</button>
        <button aria-label="Next toy" data-a="${n ? 'next-' + n : 'next'}">›</button></div>`;
      const name = n < 0 ? `<div class="nm">${esc(p.name)}</div>` :
        `<div class="name-box">
          <button data-a="name-${n}" aria-label="Edit player name" title="Edit name">${icon('pencil')}</button>
          <input class="name-in" data-n="${n}" aria-label="Player name" maxlength="16" value="${esc(p.name)}"/>
        </div>`;
      const items = p.kit.map(k => `<i style="${tint(k)}">${sticker(k)}</i>`).join('');
      const controls = n < 0 ? '' : `<div class="dev">
        <button class="src" data-a="seatdev-${n}" title="${esc(deviceTitle(local[n].device))}">${local[n].changing ? hint('Press a key','Press a button') : deviceLabel(local[n].device)}</button>
        <button class="seat-button" data-a="ctl-${n}" aria-label="Controls" title="Controls">${icon('gamepad')}</button>
        ${n > 0 ? `<button class="seat-button" data-a="drop-${n}" aria-label="Drop out">×</button>` : ''}</div>`;
      return `<div class="card ${n >= 0 ? 'me' : ''} ${p.ready ? 'ready' : ''}">
        <div class="tag">${p.ready ? 'Ready!' : n === 0 ? 'You' : n > 0 ? 'P' + (n + 1) : 'Picking'}</div>
        <div class="toy"><img src="${portrait(p.character)}" alt="${CHARACTERS[p.character]}"/>${arrows}</div>
        ${name}${n < 0 ? `<div class="mini-kit">${items}</div>` :
        `<button class="mini-kit" data-a="kit-${n}">${items}<span class="kit-caption">${n === 0 ? hint('',padKey('Y','X')) : ''} Loadout</span></button>`}
        ${controls || `<div class="toy-name">${esc(CHARACTERS[p.character])}</div>`}</div>`;
    };
    const html = `<div class="room panel" data-players="${humans.length}">
      <div class="room-head">
        <button class="btn small" data-a="leave">${icon('back')} Leave</button>
        ${roomId ? `<button class="room-code" data-a="copy" aria-label="Copy invite link"><small>Invite code</small><b>${esc(roomId)}</b>${icon('copy')}</button>` :
        `<span class="solo-label">${local.length > 1 ? 'Local play' : 'Solo play'}</span>`}
        ${host ? `<button class="btn small" data-a="rules">${icon('rules')} Rules ${hint('',padKey('X','Y'))}</button>` :
          `<span class="host-label">${icon('crown')} ${esc(players.find(p => p.id === room.hostId)?.name ?? 'Host')}</span>`}
      </div>
      <div class="room-mode"><h2>Deathmatch</h2>
      <div><b>${schedule(room.rules, away)}</b> · Longest run wins!</div></div>
      <div class="lineup">
        <div class="cards">${humans.map(card).join('')}</div>
        <span class="versus display">VS</span>
        <div class="bots">
          <div class="bot-toy"><img src="${portrait(9)}" alt="Wind-up bot"/></div>
          <div class="counter">${host ? `<button data-a="rm" aria-label="Remove bot" ${!bots ? 'disabled' : ''}>−</button>` : ''}
          <strong>${bots}</strong>
          ${host ? `<button data-a="add" aria-label="Add bot" ${bots >= MAX_BOTS || players.length >= MAX_PLAYERS ? 'disabled' : ''}>+</button>` : ''}</div>
          <b>${bots ? room.rules.difficulty + (bots === 1 ? ' bot' : ' bots') : 'No bots'}</b>
        </div>
      </div>
      ${last?.length ? `<div class="last-winner">${icon('crown')} Last match &nbsp; ${esc(last[0].name)} · ${seconds(last[0].best)}</div>` : ''}
      <div class="room-foot">
        <button class="btn small" data-a="addseat" ${local.length >= MAX_SEATS ? 'disabled' : ''}>${joining ? 'Press a key or button' : '+ Local player'}</button>
        <button class="btn pink" data-a="ready" ${players.length < 2 || inMatch ? 'disabled' : ''}>${inMatch ? 'Joining…' : me?.ready ? 'Cancel ready' : players.length < 2 ? 'Add a bot or friend' : humans.length === 1 ? 'Start game' : "I'm ready!"}</button>
        <div class="ready-count">${humans.length === 1 ? hint('<kbd>Esc</kbd> Back', '<kbd>B</kbd> Back') : `${humans.filter(p => p.ready).length} / ${humans.length} ready`}</div>
      </div>
    </div>${settingsButton}`;
    // Mid-edit, rebuild everything around the name input but keep that element attached, so the caret,
    // selection, IME composition and on-screen keyboard survive other players changing the lobby
    const typing = document.activeElement instanceof HTMLInputElement && this.lobby.contains(document.activeElement) ? document.activeElement : null;
    const next = el('div', '', html);
    const fresh = typing && next.querySelector<HTMLInputElement>(`.name-in[data-n="${typing.dataset.n}"]`);
    if (typing && fresh) keepAround(this.lobby, typing, fresh);
    else this.lobby.innerHTML = html;
    const q = (a: string) => this.lobby.querySelector(`[data-a=${a}]`);
    q('add')?.addEventListener('click', () => h.addBot());
    q('rm')?.addEventListener('click', () => h.removeBot());
    q('leave')?.addEventListener('click', () => h.leave());
    q('settings')?.addEventListener('click', () => this.showSettings());
    q('rules')?.addEventListener('click', () => this.editRules(room.rules, bots === 0, h));
    const controls = (n: number) => { h.controlsFor(n); this.showControls(local[n]?.device ?? 'keys', () => {
      h.controlsFor(null);
      this.returnToLobby(`ctl-${n}`);
    }); };
    for (let n = 0; n < local.length; n++) {
      q(`name-${n}`)?.addEventListener('click', () => {
        const player = players.find(p => p.id === local[n].id);
        if (!player) return;
        const back = () => this.returnToLobby(`name-${n}`);
        this.keypad(player.name, text => {
          if (text !== player.name) h.rename(text, n);
          back();
        }, back);
      });
      q(`kit-${n}`)?.addEventListener('click', () => {
        const player = players.find(p => p.id === local[n].id);
        if (player) this.pickKit(n, player.kit, h);
      });
      q(`ctl-${n}`)?.addEventListener('click', () => controls(n));
      q(`seatdev-${n}`)?.addEventListener('click', () => h.changeDevice(n));
    }
    // Pointing at a local player's card (mouse, or the pad's focus ring) buzzes their pad
    const cards = [...this.lobby.querySelectorAll<HTMLElement>('.card')];
    humans.forEach((p, i) => {
      const n = seatOf(p.id);
      if (n < 0 || !cards[i]) return;
      cards[i].addEventListener('mouseenter', () => h.identify(n));
      cards[i].addEventListener('focusin', () => h.identify(n));
    });
    q('addseat')?.addEventListener('click', () => h.addSeat());
    q('ready')?.addEventListener('click', () => h.ready());
    q('prev')?.addEventListener('click', () => h.character(-1, 0));
    q('next')?.addEventListener('click', () => h.character(1, 0));
    for (let n = 1; n < local.length; n++) {
      q(`prev-${n}`)?.addEventListener('click', () => h.character(-1, n));
      q(`next-${n}`)?.addEventListener('click', () => h.character(1, n));
      q(`drop-${n}`)?.addEventListener('click', () => h.dropSeat(n));
    }
    q('copy')?.addEventListener('click', async () => {
      const status = q('copy')!.querySelector('small')!;
      try {
        await navigator.clipboard.writeText(`${location.origin}${location.pathname}#${roomId}`);
        status.textContent = 'Copied!';
      } catch {
        status.textContent = 'Share code';
      }
    });
    if (!typing && me) {
      const previous = focus && this.lobby.querySelector<HTMLElement>(`[data-a="${focus}"]:enabled`);
      (previous || this.lobby.querySelector<HTMLElement>('[data-a=ready]:enabled')
        || this.lobby.querySelector<HTMLElement>('[data-a=add]'))?.focus({ preventScroll: true });
    }
    for (const nameIn of this.lobby.querySelectorAll<HTMLInputElement>('.name-in')) {
      if (nameIn.dataset.bound) continue;
      nameIn.dataset.bound = '1';
      const n = Number(nameIn.dataset.n);
      // Rename once editing is done: renaming per keystroke would re-render the lobby under the user's fingers.
      // defaultValue is the server's name when this input was rendered, and only we rename ourselves.
      nameIn.addEventListener('blur', () => {
        const name = nameIn.value.trim();
        if (name && name !== nameIn.defaultValue) h.rename(name, n);
      });
      nameIn.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') nameIn.value = nameIn.defaultValue;
        this.lobby.querySelector<HTMLElement>(`[data-a=kit-${n}]`)?.focus();
      });
    }
  }

  private editRules(current: MatchRules, friendsOnly: boolean, h: LobbyHandlers): void {
    this.hideAll();
    const draft = { ...current };
    const labels = { first: 'Start as', chase: 'Chase time', run: 'Run time', difficulty: 'Bot difficulty' };
    const keys = (Object.keys(labels) as (keyof MatchRules)[]).filter(k => k !== 'difficulty' || !friendsOnly);
    const info = friendsOnly ? 'Times are for the host’s side. Friends alternate teams.' : 'Your whole team switches sides together.';
    const levels = {
      Easy: 'Long tag warnings and fewer items.',
      Normal: 'Watch for ambushes at shortcut exits.',
      Hard: 'Quick dodges and more item combos.',
    };
    this.rules.innerHTML = `<div class="panel col rule-panel">
      <h2>Match rules</h2>
      <p aria-live="polite"></p>
      <div class="rule-rows">${keys.map(k => `<button data-a="${k}" data-slider>
        <span>${labels[k]}</span><i>‹</i><b aria-live="polite"></b><i>›</i></button>`).join('')}</div>
      <div class="schedule"></div>
      <div class="row"><button class="btn small" data-a="back">Cancel</button>
        <button class="btn pink" data-a="save">${icon('check')} Save rules</button></div>
    </div>`;
    this.rules.classList.add('on');
    const button = (k: string) => this.rules.querySelector<HTMLButtonElement>(`[data-a=${k}]`)!;
    const redraw = () => {
      button('first').querySelector('b')!.textContent = draft.first === 'runner' ? 'Runner' : 'Chaser';
      for (const k of ['chase', 'run'] as const) button(k).querySelector('b')!.textContent = clock(draft[k]);
      if (!friendsOnly) button('difficulty').querySelector('b')!.textContent = draft.difficulty;
      this.rules.querySelector('p')!.textContent = !friendsOnly && document.activeElement === button('difficulty') ? levels[draft.difficulty] : info;
      this.rules.querySelector('.schedule')!.textContent = schedule(draft);
    };
    const cycle = <T>(values: readonly T[], value: T, d: number) => values[(values.indexOf(value) + d + values.length) % values.length];
    for (const k of keys) {
      const step = (d: number) => {
        if (k === 'first') draft.first = opposite(draft.first);
        else if (k === 'difficulty') draft.difficulty = cycle(BOT_LEVELS, draft.difficulty, d);
        else draft[k] = cycle(ROUND_TIMES, draft[k], d);
        sfx.ui();
        redraw();
      };
      button(k).addEventListener('nudge', e => step((e as CustomEvent<number>).detail));
      button(k).onclick = e => step(e.target === button(k).querySelector('i') ? -1 : 1);
    }
    const back = () => this.returnToLobby('rules');
    button('back').onclick = back;
    button('save').onclick = () => { h.rules(draft); back(); };
    this.rules.querySelector('.rule-panel')!.addEventListener('focusin', redraw);
    redraw();
    button('first').focus();
  }

  private pickKit(n: number, initial: Loadout, h: LobbyHandlers): void {
    this.hideAll();
    h.controlsFor(n);
    const kit: Loadout = [...initial];
    let slot = 0;
    const root = this.locker;
    const finish = (save: boolean) => {
      if (save) {
        try { localStorage.setItem('kit-' + n, JSON.stringify(kit)); } catch { /* session only */ }
        h.kit(kit, n);
      }
      h.controlsFor(null);
      this.returnToLobby(`kit-${n}`);
    };
    root.classList.add('on');
    root.innerHTML = `<div class="panel loadout">
      <div class="kit-head"><button class="btn small" data-a="back">${icon('back')} Back</button>
        <h2>Runner kit</h2><button class="btn small pink" data-a="save">${hint('',padKey('Start','+'))} Done</button></div>
      <div class="kit-body">
        <div class="kit-slots">
          <h3>Pick a slot</h3>
          ${SLOTS.map((_, i) => `<button data-a="slot-${i}"></button>`).join('')}
          <div class="kit-info"></div>
        </div>
        <div class="catalog">${ITEM_IDS.map(k => `<button data-a="item-${k}" style="${tint(k)}">${sticker(k)}<span>${ITEMS[k].name}</span><b></b></button>`).join('')}</div>
      </div></div>`;
    const button = (key: string) => root.querySelector<HTMLButtonElement>(`[data-a="${key}"]`)!;
    const info = (kind: ItemId) => {
      const item = ITEMS[kind];
      root.querySelector('.kit-info')!.innerHTML = `<h3>${item.name} · ${item.cooldown}s</h3>
        <b>${item.style === 'throw' ? 'Tap to drop · hold to aim' : item.style === 'instant' ? 'Press to use' : 'Press to place'}</b><p>${item.tip}</p>`;
    };
    const update = () => {
      kit.forEach((k, i) => {
        const btn = button('slot-' + i);
        btn.innerHTML = hint(keyAction(SLOTS[i]), padAction(SLOTS[i], hintPadId())) + sticker(k) + ITEMS[k].name;
        btn.classList.toggle('chosen', slot === i);
        btn.setAttribute('aria-pressed', String(slot === i));
      });
      for (const k of ITEM_IDS) {
        const i = kit.indexOf(k), btn = button('item-' + k);
        btn.classList.toggle('equipped', i >= 0);
        btn.querySelector('b')!.textContent = i < 0 ? '' : String(i + 1);
      }
    };
    for (const [i] of SLOTS.entries()) {
      const btn = button('slot-' + i);
      btn.onclick = () => {
        slot = i;
        update();
        info(kit[i]);
        button('item-' + kit[i]).focus();
      };
      btn.onfocus = btn.onmouseenter = () => info(kit[i]);
    }
    for (const k of ITEM_IDS) {
      const btn = button('item-' + k);
      btn.onmouseenter = btn.onfocus = () => info(k);
      btn.onclick = () => {
        const current = kit.indexOf(k);
        if (current >= 0) kit[current] = kit[slot];
        kit[slot] = k;
        slot = (slot + 1) % kit.length;
        sfx.ui();
        update();
        info(k);
      };
    }
    button('save').onclick = () => finish(true);
    button('back').onclick = () => finish(false);
    update();
    info(kit[0]);
    button('slot-0').focus();
  }

  // ── In game ─────────────────────────────────────────────────────────────
  showHud(): void {
    this.hideAll();
    this.hud.classList.add('on');
  }

  killfeed(html: string): void {
    const d = el('div', '', html);
    this.feed.prepend(d);
    while (this.feed.children.length > 3) this.feed.lastChild!.remove();
    setTimeout(() => d.remove(), 2400);
  }

  /** The scores (Tab / Select held), or always in the spare quarter of a three-way split. `mine`: this screen's players. */
  showBoard(show: boolean, standings: Standing[], mine: number[]): void {
    const r = this.boardRect;
    show ||= !!r;
    this.board.style.display = show ? 'block' : 'none';
    Object.assign(this.board.style, r ? { left: `${r.x + r.w / 2}px`, top: `${r.y + r.h / 2}px` } : { left: '', top: '' });
    if (!show) return;
    const key = standings.map(p => [p.id, p.best, p.tags, p.total, p.drops].join()).join('|');
    if (key === this.boardKey) return;
    this.boardKey = key;
    this.board.innerHTML = table(standings, mine);
  }

  showMatchEnd(standings: Standing[], mine: number[], back: () => void): void {
    this.hideAll();
    const [top, next] = standings;
    if (!top) { back(); return; }
    const winners = standings.filter(p => compareScores(top, p) === 0);
    const tie = winners.length > 1;
    const decidingStat = !next || tie || top.best !== next.best ? 'Longest run'
      : top.total !== next.total ? 'Tiebreak · Total alive'
      : top.tags !== next.tags ? 'Tiebreak · Tags' : 'Tiebreak · Drops';
    const award = (stat: 'tags' | 'combo', label: string) => {
      const count = Math.max(...standings.map(p => p[stat]));
      if (stat === 'combo' && count < 2) return '';
      if (!count) return 'No tags this match';
      const leaders = standings.filter(p => p[stat] === count);
      return `${label} · ${leaders.length === 1 ? esc(leaders[0].name) : 'Tied'} ${stat === 'combo' ? '×' : ''}${count}`;
    };
    this.end.innerHTML = `<div class="panel col results">
      <div class="medal">${icon('crown')} ${decidingStat}</div>
      <h2>${tie ? 'Draw!' : esc(top.name) + ' wins!'}</h2>
      <div class="winner">${winners.slice(0, 4).map(p => `<img src="${portrait(p.character)}" alt="">`).join('')}${finishTime(top.best)}</div>
      ${table(standings, mine)}
      <p>${[award('tags', 'Most tags'), award('combo', 'Best combo')].filter(Boolean).join(' &nbsp; / &nbsp; ')}</p>
      <button class="btn pink" data-a="back">Back to lobby</button>
    </div>`;
    this.end.querySelector('[data-a=back]')!.addEventListener('click', back);
    this.end.classList.add('on');
  }

  debug(text: string | null): void {
    this.debugEl.style.display = text === null ? 'none' : 'block';
    if (text !== null) this.debugEl.textContent = text;
  }

  hideAll(): void {
    for (const s of [this.title, this.entry, this.locker, this.lobby, this.end, this.controls, this.settings, this.rules, this.menu]) s.classList.remove('on');
    capturePad(null);
    this.controlsOff?.(); // leaving CONTROLS by any route (BACK, or a match starting under it)
    this.controlsOff = null;
    this.hud.classList.remove('on');
    this.boardKey = '';
    this.feed.replaceChildren();
    this.board.style.display = 'none';
    for (const h of this.seats) h.hideLabelsExcept(new Set());
  }
}

export interface Rect { x: number; y: number; w: number; h: number }
export interface LocalSeat { id: number; device: InputSource; changing: boolean }
export const MAX_SEATS = 4;
/** P1–P4 on lobby cards and name tags. */
export const SEAT_COLORS = ['#f0408f', '#3d8bff', '#ff8a3d', '#9b5cff'];

/** One local player's slice of the screen in a match: their HUD, banners, overlays and the name tags their camera sees. */
export class SeatHud {
  readonly root = el('div', 'seat');
  private labels = el('div', 'pe-none');
  private bannerEl = el('div', 'pe-none');
  private timer = el('div', 'timer');
  private stats = el('div', 'stats');
  private impactEl = el('div', 'impact');
  private rank = el('div', 'rank');
  private inventory = el('div', 'inv');
  private guide = el('div', 'guide', icon('arrow'));
  private notice = el('div', 'notice');
  private prompt = el('div', 'action-tip');
  private whiteout = el('div', 'whiteout');
  private frostout = el('div', 'frostout');
  private labelEls = new Map<number, HTMLDivElement>();
  private lastHud = '';
  private device: InputSource | null = null;

  constructor(private onRole: (role: string) => void) {
    this.root.append(this.whiteout, this.frostout, this.labels, this.guide, this.timer, this.stats, this.impactEl,
      this.rank, this.inventory, this.notice, this.prompt, this.bannerEl);
  }

  /** Where it sits; a device means split screen, hinting for that device. */
  place(r: Rect, device: InputSource | null): void {
    Object.assign(this.root.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    const pad = typeof device === 'object' && device ? padsFor(device)[0] : undefined;
    const cls = `seat${device ? ' split' : ''}${device === 'keys' ? ' kb' : ''}${typeof device === 'object' && device ? ' pad' : ''}${pad && NINTENDO.test(pad.id) ? ' nin' : ''}`;
    if (this.root.dataset.layout !== cls) {
      this.root.dataset.layout = cls;
      this.root.className = cls;
      this.lastHud = '';
    }
    this.device = device;
  }

  /** Whose pad labels the hints: this seat's pad, or (one player with every pad) the one the menus last saw. */
  private padId(): string {
    const d = this.device;
    return typeof d === 'object' && d ? padsFor(d)[0]?.id ?? d.id : hintPadId();
  }

  updateHud(s: HudState): void {
    const pid = this.padId();
    const tag = s.role === 'tagger';
    this.root.classList.toggle('hunting', tag);
    const me = s.scores.find(p => p.id === s.id);
    const t = Math.max(0, Math.ceil(s.timeLeft));
    const key = [s.role, pid, bindsVersion(), ...s.kit].join();
    this.whiteout.style.opacity = String(Math.min(0.65, s.blind * 0.65));
    this.frostout.style.opacity = s.frozen > 0 ? '1' : '0';
    if (key !== this.lastHud) {
      this.lastHud = key;
      this.onRole(s.role.toUpperCase());

      const binding = (a: PadAction) => hint(keyAction(a), padAction(a, pid));
      this.inventory.innerHTML = (tag ? `<div class="hint-key">${binding('first')} Tag</div>` :
        s.kit.map((k, i) => `<div class="slot" style="${tint(k)}">
          <div class="item-icon">${sticker(k)}<span class="cool"></span></div>
          <div class="slot-name">${binding(SLOTS[i])} ${ITEMS[k].name}</div></div>`).join(''))
        + `<div class="hint-key jump-key">${binding('jump')} Jump</div>`;
    }
    const display = (node: HTMLElement, html: string) => {
      if (node.dataset.value !== html) { node.dataset.value = html; node.innerHTML = html; }
    };
    this.timer.classList.toggle('low', s.phase === 'chase' && t <= 10);
    display(this.timer, `<b>${tag ? 'Chase' : 'Run'} · ${s.half}/2</b>${s.phase === 'chase' ? clock(t) : s.phase === 'start' ? '0:0' + t : '0:00'}`);
    if (me) {
      const byTags = (a: Score, b: Score) => b.tags - a.tags;
      const leader = [...s.scores].sort(tag ? byTags : compareScores)[0];
      const compare = tag ? byTags : compareScores;
      const rank = s.scores.filter(p => compare(p, me) < 0).length + 1;
      const tied = s.scores.some(p => p !== me && compare(p, me) === 0);
      const gap = leader.best - me.best;
      const progress = !tag && gap > 0 ? ' · ' + (gap < 6 ? finishTime(gap) : seconds(gap)) + ' back' : '';
      this.rank.classList.toggle('ahead', rank === 1 && !tied && s.scores.length > 1);
      display(this.stats, tag
        ? `<b>${me.tags} ${me.tags === 1 ? 'tag' : 'tags'}</b><span>${s.scores.length > 1 ? 'Crew · ' + s.scores.reduce((n, r) => n + r.tags, 0) : 'Close in to tag'}</span>`
        : `<b>${seconds(me.life)} <small>${s.alive ? 'alive' : 'last run'}</small></b><span>Best ${seconds(me.best)} · Total ${seconds(me.total)}</span>`);
      display(this.rank, s.scores.length > 1 ? `<b>${icon('crown')} ${esc(leader.name)} · ${tag ? leader.tags : seconds(leader.best)}</b>
        <span>${tied ? 'Tied' : rank === 1 ? 'You lead' : 'You'} · #${rank} of ${s.scores.length}${progress}</span>` :
        `<b>${tag ? (s.threats === 1 ? '1 runner' : s.threats + ' runners') : me.drops + (me.drops === 1 ? ' drop' : ' drops')}</b><span>${tag ? 'In view' : s.threats + ' in view'}</span>`);
    }
    this.inventory.style.visibility = s.alive ? '' : 'hidden';
    this.inventory.querySelectorAll<HTMLElement>('.slot').forEach((el, i) => {
      const cd = s.cooldowns[i];
      el.classList.toggle('aiming', s.aimSlot === i);
      el.classList.toggle('charging', cd > 0);
      if (cd) {
        const val = cd / TICK_RATE;
        el.style.setProperty('--cd', (val / ITEMS[s.kit[i]].cooldown * 360) + 'deg');
        display(el.querySelector('.cool')!, val < 1 ? remaining(val) : String(Math.ceil(val)));
      }
    });
    display(this.notice, !s.alive && s.respawn > 0 ? 'Back in ' + remaining(s.respawn) + 's'
      : s.alive && s.frozen > 0 ? 'Frozen · ' + remaining(s.frozen) + 's' : '');
    // Put instructions by the controls, only at the moment they help.
    const tip = () => {
      if (!s.alive || s.frozen > 0 || s.phase === 'end') return '';
      if (s.aimSlot >= 0) return 'Release to throw';
      if (s.actionHint) return s.actionHint;
      if (s.hop > 1) return 'Hop +' + Math.round((s.hop - 1) * 100) + '% speed';
      if (s.phase !== 'start') return '';
      if (tag) return 'Jump again as you land to build speed';
      const throwable = s.kit.find(k => ITEMS[k].style === 'throw');
      return throwable ? ITEMS[throwable].name + ' · Tap to drop behind or hold to aim' : 'Use all three items. Each recharges separately.';
    };
    display(this.prompt, tip());
  }

  pointAt(x: number, y: number, angle: number, show: boolean): void {
    this.guide.hidden = !show;
    if (show) this.guide.style.transform = `translate(${x}px,${y}px) translate(-50%,-50%) rotate(${angle}rad)`;
  }

  /** Confirm a hit even if the trap or throw has already gone out of view. */
  impact(kind: ItemId, count: number): void {
    const note = el('div', '', `${sticker(kind)} ${ITEMS[kind].name} · ${count} ${count === 1 ? 'hit' : 'hits'}`);
    note.style.cssText = tint(kind);
    this.impactEl.replaceChildren(note);
    setTimeout(() => note.remove(), 1000);
  }

  banner(big: string, sub = '', color = '#ffd23f', ms = 1800): void {
    const b = el('div', 'banner', `<div class="display big" style="color:${color}">${esc(big)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}`);
    this.bannerEl.innerHTML = '';
    this.bannerEl.appendChild(b);
    setTimeout(() => { if (b.parentElement) b.remove(); }, ms);
  }

  // Floating name labels, in this seat's coordinates
  /** `ring`: a split-screen seat's P colour around the tag. */
  label(id: number, x: number, y: number, text: string, color: string, ring?: string): void {
    let e = this.labelEls.get(id);
    if (!e) {
      e = el('div', 'label');
      this.labels.appendChild(e);
      this.labelEls.set(id, e);
    }
    const html = `<span class="tagp" style="background:${color};border-color:${color}${ring ? `;outline:3px solid ${ring}` : ''}">${esc(text)}</span>`;
    if (e.dataset.h !== html) { e.innerHTML = html; e.dataset.h = html; }
    e.style.zIndex = text === 'YOU' ? '1' : '';
    e.style.left = `${x}px`;
    e.style.top = `${y}px`;
    e.style.display = 'block';
  }

  hideLabelsExcept(ids: Set<number>): void {
    for (const [id, e] of this.labelEls) if (!ids.has(id)) e.style.display = 'none';
  }

}


/** MUSIC and SOUND sliders. Buttons, so the stick and arrows reach them; left / right slide them (pad.ts sends `nudge`). */
function volumeRows(): string {
  const row = (kind: 'music' | 'sound') => `<div>${kind.toUpperCase()}</div>
    <button class="slider" data-a="${kind}" data-slider role="slider" aria-label="${kind}" aria-valuemin="0" aria-valuemax="100">
      <span class="track"><span class="fill"></span></span><span class="val"></span>
    </button>`;
  return `<div class="binds">${row('music')}${row('sound')}</div>`;
}

function bindVolume(root: HTMLElement): void {
  for (const kind of ['music', 'sound'] as const) {
    const b = root.querySelector<HTMLElement>(`[data-a=${kind}]`);
    if (!b) continue;
    const show = () => {
      const pct = Math.round(volumes()[kind] * 100);
      b.style.setProperty('--v', `${pct}%`);
      b.querySelector('.val')!.textContent = pct ? `${pct}` : 'OFF';
      b.setAttribute('aria-valuenow', `${pct}`);
    };
    let lastSound = 0;
    const set = (v: number) => {
      const was = volumes()[kind];
      setVolume(kind, v);
      show();
      // hear the new sound level, but not a ping per pixel of drag
      if (kind === 'sound' && volumes().sound !== was && performance.now() - lastSound > 90) { lastSound = performance.now(); sfx.ui(); }
    };
    const fromPointer = (e: PointerEvent) => {
      const r = b.querySelector('.track')!.getBoundingClientRect();
      set((e.clientX - r.left) / r.width);
    };
    b.addEventListener('pointerdown', e => {
      b.setPointerCapture(e.pointerId);
      fromPointer(e);
      const move = (m: PointerEvent) => fromPointer(m);
      const up = () => { b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', up); };
      b.addEventListener('pointermove', move);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
    });
    // A / Enter (no pointer): off, or back to the old level
    b.addEventListener('click', e => { if (e.detail === 0) { toggleVolume(kind); show(); if (kind === 'sound') sfx.ui(); } });
    b.addEventListener('nudge', e => set(volumes()[kind] + (e as CustomEvent<number>).detail * 0.1));
    show();
  }
}

function table(standings: Standing[], mine: number[]): string {
  return `<table><tr><th>Toy</th><th>Best run</th><th>Total alive</th><th>Tags</th><th>Drops</th></tr>
    ${[...standings].sort(compareScores).map(s => `<tr class="${mine.includes(s.id) ? 'me' : ''}">
    <td><img src="${portrait(s.character)}" alt=""/> ${esc(s.name)}</td><td>${finishTime(s.best)}</td>
    <td>${finishTime(s.total)}</td><td>${s.tags}</td><td>${s.drops}</td></tr>`).join('')}</table>`;
}

/** A pad button: Xbox label, and the Nintendo one for the same spot. */
function padKey(xbox: string, nintendo: string): string {
  return `<kbd><span class="xb">${xbox}</span><span class="nn">${nintendo}</span></kbd>`;
}

/** A pad model's button for an action, as bound on the CONTROLS screen (the first one, to keep hints short). */
function padAction(action: PadAction, padId: string): string {
  const i = padBinds(action, padId)[0];
  return i === undefined ? '<kbd>—</kbd>' : padKey(...PAD_BUTTONS[i]);
}

/** The keyboard's key for an action (the first one). */
function keyAction(action: PadAction): string {
  const k = keyBinds(action)[0];
  return `<kbd>${k ? esc(keyName(k)) : '—'}</kbd>`;
}

/** A seat's device in full, for its card's tooltip. */
function deviceTitle(src: InputSource): string {
  if (src === 'keys') return 'Keyboard';
  return padName(src.id);
}

/** A seat's device, for its lobby card. */
function deviceLabel(src: InputSource): string {
  if (src === 'keys') return 'Keyboard';
  const pad = padsFor(src)[0];
  return pad ? `Pad ${pad.index + 1}` : 'Disconnected';
}

/** "8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2dc8)" → "8BitDo Pro 2". */
function padName(id: string): string {
  return id.replace(/\s*\(.*$/, '').trim() || id;
}


const ACTION_LABEL: Record<PadAction, string> = { jump: 'Jump', first: 'Tag / item 1', second: 'Tag / item 2', third: 'Tag / item 3' };

/** Keyboard and gamepad versions of a hint; CSS shows the one in use. */
function hint(keys: string, pad: string): string {
  return (keys ? `<span class="kbh">${keys}</span>` : '') + `<span class="padh">${pad}</span>`;
}
