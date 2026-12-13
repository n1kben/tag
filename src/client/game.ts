// Client glue: lobby flow, fixed-step prediction + reconciliation for the local players,
// snapshot interpolation for everyone else, and turning server events into juice.
// Up to four local players share the screen (split screen). Each is a seat with its own connection,
// so to the server they're ordinary players; seat 1's connection also drives the lobby, the match
// lifecycle and everyone else's bodies, and the other seats only follow their own player.
import * as THREE from 'three';
import { createWorld, aimCamera, adaptResolution, setMap, updatePlanks, CAMERA_DIST, type World } from './world';
import { Character, ToyBurst } from './characters';
import { Fx } from './fx';
import { UI, esc, loadKit, MAX_SEATS, SEAT_COLORS, type HudState, type Rect, type SeatHud } from './ui';
import { Network } from './net';
import { readInput, isHeld, clearTaps, resumeInput, latchPad, setMenuOwner, setSeatSources, lastDevice, noteDevice, sameSource, sourceTaken, connectedPads, padsFor, rumble, CONFIRM_KEYS, type InputSource } from './input';
import { onTouchMenu, touchBoardHeld, updateTouch } from './touch';
import { START, menuButtons, onPadPress, padBoardHeld, padPresses, pickPad, pollPad } from './pad';
import { sfx, spatial, toggleMusic, music } from './audio';
import { CHARGE_TICKS, ITEMS } from '../shared/items';
import { ClientNet, lerpAngle } from './netcode';
import { INPUT_REDUNDANCY } from '../shared/wire';
import { FULL_MAP, mapFor, roofsForPlayers, type GameMap } from '../shared/map';
import { deckAt, deckPose, fanAt, floorMotion } from '../shared/routes';
import type { Body } from '../shared/sim';
import { TICK_DT, TICK_RATE, CHARACTERS, PARTY_BOTS } from '../shared/constants';
import { DEFAULT_RULES, halfTime } from '../shared/rules';
import { compareScores, type GameEvent, type LobbyPlayer, type Phase, type ServerMessage, type Snapshot, type Standing } from '../shared/protocol';

type Mode = 'title' | 'lobby' | 'match' | 'end';

const PRACTICE_BOTS = 5; // Starting crowd in Play solo
const NO_INPUT = { mx: 0, mz: 0, b: 0 };

function actionHint(map: GameMap, b: Body): string {
  if (b.climbing) return 'Jump sideways to break away';
  const { x, z, y } = b;
  const { doors, fans, decks, discs } = map.routes;
  if (b.grounded && y < .35) {
    if (map.drumAt(x, z)) return 'Jump for a big bounce';
    if (fanAt(fans, x, z)) return 'Jump to ride the wind';
    const door = doors.find(d => !b.doorLock && Math.hypot(x - d.x, z - d.z) < 2.26);
    if (door) {
      const direction = (Math.abs(door.to.z - z) < 5 ? '' : door.to.z > z ? 'south' : 'north') + (door.to.x > x ? 'east' : 'west');
      return (door.pair ? 'Diamond door' : 'Star door') + ' · Walk through to go ' + direction;
    }
    if (floorMotion(map.routes, x, z)) {
      return discs.some(d => Math.hypot(x - d.x, z - d.z) <= d.radius)
        ? 'Run with the spin, then jump' : 'Jump at the end for extra speed';
    }
    const deck = deckAt(decks, x, z, b.tick);
    if (deck?.kind === 'drawer' && deckPose(deck, b.tick).warning) return 'Closing! Jump!';
    if (deck?.kind === 'book') return 'Ride the book, then jump';
    if (deck?.kind === 'ruler') return 'Jump as the ruler swings past';
  }
  return map.ladders.some(l => Math.abs(x - l.x) < .86 && z >= l.z && z < l.z + 1.32
    && y >= l.foot && y < l.top - .35) ? 'Push up to climb' : '';
}

/** One local player. */
interface Seat {
  n: number; // 0 = P1
  src: InputSource;
  net: Network;
  cn: ClientNet; // prediction, snapshot buffer, render clock
  id: number; // server player id (-1 until welcomed)
  hud: SeatHud;
  camera: THREE.PerspectiveCamera;
  camTarget: THREE.Vector3;
  aimZoom: number;
  rect: Rect;
}

export function startGame(): void {
  const world: World = createWorld(document.getElementById('app')!);
  const fx = new Fx(world.scene);
  const ui = new UI();
  const seats: Seat[] = [];
  const p1 = addSeat('keys');
  const { net, cn } = p1;
  // For the netgraph and browser tests (seat 1)
  (window as unknown as { __net: unknown }).__net = { transport: () => net.transport, stats: cn.stats, delay: () => cn.delay, rtt: () => net.rtt,
    state: () => ({ id: p1.id, half: cn.latest?.half, tick: cn.latest?.tick, phase: cn.latest?.phase, role: cn.latest?.me?.role, players: cn.latest?.players.length, scores: cn.latest?.scores, kit: cn.latest?.me?.kit, cds: cn.pred?.cooldowns, pos: cn.pred && { x: cn.pred.x, y: cn.pred.y, z: cn.pred.z } }),
    server: () => ({ ack: cn.latest?.ack ?? 0, x: cn.latest?.me?.x ?? 0, z: cn.latest?.me?.z ?? 0, alive: !!cn.latest?.me?.alive, phase: cn.latest?.phase, frozen: cn.latest?.me?.frozen ?? 0, stun: cn.latest?.me?.stun ?? 0 }),
    seats: () => seats.map(s => ({ id: s.id, x: s.cn.latest?.me?.x ?? 0, z: s.cn.latest?.me?.z ?? 0, alive: !!s.cn.latest?.me?.alive })),
  };

  let mode: Mode = 'title';
  let roomId = '';
  let solo = false;
  let hostId = -1;
  let rules = DEFAULT_RULES;
  let menuSeat: Seat | null = null; // whose in-match menu is open (their player stands still)
  let lobbyPlayers: LobbyPlayer[] = [];
  let lastStandings: Standing[] | undefined;
  let lobbyInMatch = false;
  let matchId = 0;
  let standings: Standing[] = [];

  // Match state
  const chars = new Map<number, Character>();
  const bursts: ToyBurst[] = [];
  const dead = new Set<number>();
  let phase: Phase = 'start';
  let timeLeft = 0;

  // Local prediction
  let acc = 0;
  const overview = new THREE.PerspectiveCamera(world.camera.fov, 1, 1, 200); // the spare quarter of a three-way split

  net.onClose = () => {
    if (mode !== 'title') {
      dropExtraSeats();
      cleanupMatch();
      mode = 'title';
      showTitle();
      ui.setStatus('Disconnected from server');
    }
  };

  // ── Seats ───────────────────────────────────────────────────────────────
  function addSeat(src: InputSource): Seat {
    const seat: Seat = {
      n: seats.length, src, net: null!, cn: new ClientNet(world.map), id: -1, hud: ui.seat(seats.length),
      camera: seats.length ? new THREE.PerspectiveCamera(world.camera.fov, 1, 1, 200) : world.camera,
      camTarget: new THREE.Vector3(0, 1, -3), aimZoom: 0, rect: { x: 0, y: 0, w: 1, h: 1 },
    };
    seat.net = new Network(msg => handle(seat, msg));
    if (seats.length) seat.net.onClose = () => dropSeat(seat);
    seats.push(seat);
    setSeatSources(seats.map(s => s.src));
    return seat;
  }

  function dropSeat(seat: Seat): void {
    if (seat === p1 || !seats.includes(seat)) return;
    if (menuSeat === seat) closeMenu();
    seat.net.onClose = null;
    seat.net.send({ type: 'leave' });
    seat.net.disconnect();
    fx.hideArc(); // seat numbers shift
    seats.splice(seats.indexOf(seat), 1);
    seats.forEach((s, i) => { s.n = i; s.hud = ui.seat(i); });
    setSeatSources(seats.map(s => s.src));
    refreshLobby();
  }

  function dropExtraSeats(): void {
    for (const s of seats.slice(1)) dropSeat(s);
    cancelWait();
  }

  const isLocal = (id: number) => seats.some(s => s.id === id);

  // Overcooked-style: A / Start on a free pad, or Enter / Space on a free keyboard, joins; B / Esc drops out.
  // P1 starts on the keyboard. On the title, the device you use becomes P1's (nobody can join there), and
  // in the lobby so does the first pad press of a P1 who has only used the mouse.
  /** The device last used before this frame's presses (null: only the mouse so far). */
  let p1Device: InputSource | null = null;

  /** Can this free device join now? */
  function canJoin(src: InputSource): boolean {
    return mode === 'lobby' && ui.lobbyShowing() && !!roomId && seats.length < MAX_SEATS && !waiting && !sourceTaken(src);
  }

  /** A lone P1 takes this device. */
  function adopt(src: InputSource): void {
    if (seats.length !== 1 || sameSource(p1.src, src)) return;
    p1.src = src;
    setSeatSources([src]);
    refreshLobby();
  }

  function join(src: InputSource): void {
    cancelWait();
    const seat = addSeat(src);
    seat.net.send({ type: 'join_room', roomId, kit: loadKit(seat.n) });
    rumble(src, 220);
    sfx.ui();
    refreshLobby();
  }

  onPadPress((pad, button) => {
    const src = { index: pad.index, id: pad.id };
    // P1 takes it (and it drives the menus from this very press)
    if (mode === 'title' || (seats.length === 1 && p1Device === null)) { adopt(src); return false; }
    if ((button !== menuButtons(pad.id).confirm && button !== START) || !canJoin(src)) return false;
    join(src);
    return true;
  });

  /** Waiting for a device: + PLAYER (seat null) or a card's device pill (that seat changes device). */
  let waiting: { seat: Seat | null } | null = null;
  let stopWait = () => {};

  function startWait(seat: Seat | null): void {
    if (waiting) { const same = waiting.seat === seat; cancelWait(); if (same) return; }
    if (!seat && (seats.length >= MAX_SEATS || !roomId)) return;
    waiting = { seat };
    const take = (src: InputSource): boolean => {
      if (seat) {
        if (sourceTaken(src) && !sameSource(seat.src, src)) return false; // someone else's
        seat.src = src;
        setSeatSources(seats.map(s => s.src));
        cancelWait();
        rumble(src, 220);
        sfx.ui();
        return true;
      }
      if (sourceTaken(src)) return false;
      join(src);
      return true;
    };
    // Capture phase: the key is this player's choice, not a lobby shortcut (Enter joining, Esc dropping out)
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.code === 'Tab') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.code !== 'Escape') take('keys');
      else cancelWait();
    };
    const listenPad = () => pickPad((pad, button) => {
      if (button === menuButtons(pad.id).back) cancelWait();
      else if (!take({ index: pad.index, id: pad.id })) listenPad();
    });
    window.addEventListener('keydown', onKey, { capture: true });
    listenPad();
    stopWait = () => { window.removeEventListener('keydown', onKey, { capture: true }); pickPad(null); };
    refreshWaiting();
  }

  /** The lobby card or in-match menu showing a device wait (or its result). */
  function refreshWaiting(): void {
    refreshLobby();
    if (menuSeat) openMenu(menuSeat); // also hands the menu to the player's new device
  }

  function cancelWait(): void {
    stopWait();
    stopWait = () => {};
    if (!waiting) return;
    waiting = null;
    refreshWaiting();
  }

  /** The other seats' pads in the lobby: bumpers change character, B drops out, Start readies everyone. */
  function seatPadButtons(): void {
    for (const { pad, button } of padPresses()) {
      const seat = seats.find(s => s !== p1 && padsFor(s.src)[0]?.index === pad.index);
      if (!seat) continue;
      if (button === menuButtons(pad.id).back) dropSeat(seat);
      else if (button === 4 || button === 5) changeCharacter(seat, button === 4 ? -1 : 1);
      else if (button === START) readyAll();
    }
  }

  const buzzedAt = new Map<Seat, number>();
  /** Pointing at a card buzzes that player's pad. */
  function identify(seat: Seat): void {
    const t = performance.now();
    if (t - (buzzedAt.get(seat) ?? 0) < 400) return;
    buzzedAt.set(seat, t);
    rumble(seat.src, 120, 0.4);
  }

  function changeCharacter(seat: Seat, delta: number): void {
    const me = lobbyPlayers.find(p => p.id === seat.id);
    if (me) seat.net.send({ type: 'profile', character: (me.character + delta + CHARACTERS.length) % CHARACTERS.length });
    sfx.ui();
  }

  /** READY flips seat 1, and the other seats follow it. */
  function readyAll(): void {
    sfx.ui();
    const want = !lobbyPlayers.find(p => p.id === p1.id)?.ready;
    for (const s of seats) if (s.id >= 0 && !!lobbyPlayers.find(p => p.id === s.id)?.ready !== want) s.net.send({ type: 'ready' });
  }

  function refreshLobby(): void {
    if (mode !== 'lobby') return;
    ui.updateLobby({ code: solo ? '' : roomId, hostId, rules }, lobbyPlayers,
      seats.map(s => ({ id: s.id, device: s.src, changing: waiting?.seat === s })),
      lobbyInMatch, lastStandings, !!waiting && !waiting.seat);
  }

  /** Split-screen layout in CSS px: full, side by side, or a 2×2 grid (three players leave the board a quarter). */
  function layout(n: number): { rects: Rect[]; spare: Rect | null } {
    const size = world.renderer.getSize(new THREE.Vector2());
    const W = size.x, H = size.y, hw = Math.floor(W / 2), hh = Math.floor(H / 2);
    if (n <= 1) return { rects: [{ x: 0, y: 0, w: W, h: H }], spare: null };
    if (n === 2) return { rects: [{ x: 0, y: 0, w: hw, h: H }, { x: hw, y: 0, w: W - hw, h: H }], spare: null };
    const q = [{ x: 0, y: 0, w: hw, h: hh }, { x: hw, y: 0, w: W - hw, h: hh }, { x: 0, y: hh, w: hw, h: H - hh }, { x: hw, y: hh, w: W - hw, h: H - hh }];
    return { rects: q.slice(0, n), spare: n === 3 ? q[3] : null };
  }

  // ── Screens ─────────────────────────────────────────────────────────────
  function showTitle(): void {
    music('lobby');
    clearTaps();
    ui.showTitle({
      practice: () => { sfx.ui(); net.send({ type: 'create_room', solo: true, kit: loadKit(0), bots: PRACTICE_BOTS }); ui.setStatus('Getting ready…'); },
      create: () => { sfx.ui(); net.send({ type: 'create_room', kit: loadKit(0), bots: PARTY_BOTS }); ui.setStatus('Creating room…'); },
      join: code => { sfx.ui(); net.send({ type: 'join_room', roomId: code, kit: loadKit(0) }); ui.setStatus('Joining…'); },
    });
  }

  function showLobby(): void {
    mode = 'lobby';
    music('lobby');
    setMenuOwner(null);
    ui.showLobby({
      rename: (name, n) => seats[n]?.net.send({ type: 'profile', name }),
      character: (delta, n) => { if (seats[n]) changeCharacter(seats[n], delta); },
      addSeat: () => startWait(null),
      changeDevice: n => { if (seats[n]) startWait(seats[n]); },
      identify: n => { if (seats[n]) identify(seats[n]); },
      controlsFor: n => setMenuOwner(n === null ? null : seats[n]?.src ?? null),
      dropSeat: n => { if (seats[n]) dropSeat(seats[n]); },
      ready: readyAll,
      rules: next => net.send({ type: 'rules', rules: next }),
      addBot: () => net.send({ type: 'add_bot' }),
      removeBot: () => net.send({ type: 'remove_bot' }),
      leave: leave,
      kit: (kit, n) => seats[n]?.net.send({ type: 'profile', kit }),
    });
    refreshLobby();
  }

  function leave(): void {
    dropExtraSeats();
    net.send({ type: 'leave' });
    net.disconnect();
    cleanupMatch();
    mode = 'title';
    history.replaceState(null, '', location.pathname + location.search);
    showTitle();
  }

  // ── In-match menu (Esc / Start) ─────────────────────────────────────────
  function openMenu(seat: Seat): void {
    if (mode !== 'match') return;
    menuSeat = seat;
    setMenuOwner(seat.src); // that player's pad drives it
    ui.showMenu({
      resume: closeMenu,
      changeDevice: () => startWait(seat),
      controls: () => ui.showControls(seat.src, () => {
        ui.showHud();
        openMenu(seat);
        ui.root.querySelector<HTMLElement>('.menu [data-a=controls]')?.focus({ preventScroll: true });
      }),
      dropOut: seat !== p1 ? () => { closeMenu(); dropSeat(seat); } : undefined,
      leave: () => { closeMenu(); leave(); },
    }, seats.length > 1 ? seat.n : null, seat.src, waiting?.seat === seat);
    if (!document.documentElement.classList.contains('pad')) ui.root.querySelector<HTMLElement>('.menu [data-a=back]')?.focus({ preventScroll: true });
  }

  function closeMenu(): void {
    const seat = menuSeat;
    if (!seat) return;
    resumeInput(seat.src);
    menuSeat = null;
    if (waiting?.seat === seat) cancelWait();
    setMenuOwner(null);
    ui.hideMenu();
    if (mode === 'match') ui.showHud(); // back from CONTROLS too
  }

  /** The seat a key press belongs to: the keyboard player, else P1. */
  const keyboardSeat = () => seats.find(s => s.src === 'keys') ?? p1;

  window.addEventListener('keydown', e => {
    if (e.target instanceof HTMLInputElement || ui.root.querySelector('.screen.sky.on') || e.repeat) return;
    if (mode === 'match' && e.code === 'Escape') {
      if (!menuSeat) openMenu(keyboardSeat());
    } else if (mode === 'title') {
      adopt('keys');
    } else if (mode === 'lobby' && CONFIRM_KEYS.has(e.code)) {
      if (canJoin('keys')) { e.preventDefault(); join('keys'); }
    } else if (mode === 'lobby' && e.code === 'Escape') {
      const kb = seats.find(s => s !== p1 && s.src === 'keys');
      if (kb) dropSeat(kb);
      else if (ui.lobbyShowing()) leave();
    }
  });

  onTouchMenu(() => openMenu(p1));

  /** Start on a player's pad opens their menu (Start in the open menu is RESUME, handled by pad.ts). */
  function menuPadButtons(): void {
    for (const { pad, button } of padPresses()) {
      if (button !== START) continue;
      const seat = seats.find(s => padsFor(s.src).some(p => p.index === pad.index));
      if (seat) { openMenu(seat); return; }
    }
  }

  // ── Messages ────────────────────────────────────────────────────────────
  function handle(seat: Seat, msg: ServerMessage): void {
    if (seat !== p1) { handleSeat(seat, msg); return; }
    switch (msg.type) {
      case 'welcome':
        p1.id = cn.myId = msg.playerId;
        roomId = msg.roomId;
        solo = msg.solo;
        if (!msg.practice) {
          lobbyPlayers = [];
          lastStandings = undefined;
          rules = DEFAULT_RULES;
          history.replaceState(null, '', location.pathname + location.search + (solo ? '' : '#' + roomId));
          // Wait for the roster before drawing a menu. Otherwise a single
          // gamepad frame can focus Leave while Start is still disabled.
          mode = 'lobby';
        }
        break;
      case 'lobby': {
        const entering = mode === 'lobby' && lobbyPlayers.length === 0;
        hostId = msg.hostId;
        rules = msg.rules;
        lobbyPlayers = msg.players;
        lastStandings = msg.lastStandings;
        lobbyInMatch = msg.inMatch;
        ui.setNames(msg.players);
        if (entering) showLobby();
        else refreshLobby();
        if (mode === 'match' && !msg.inMatch) { cleanupMatch(); showLobby(); }
        break;
      }
      case 'match_start':
        rules = msg.rules;
        matchId = msg.matchId;
        ui.setNames(msg.roster);
        startMatch(msg.roster);
        setMap(world, mapFor(msg.roofs));
        fx.map = world.map;
        for (const s of seats) s.cn.map = world.map;
        break;
      case 'match_end': {
        standings = msg.standings;
        cleanupMatch();
        mode = 'end';
        music('lobby');
        const mine = seats.map(s => s.id);
        ui.showMatchEnd(msg.standings, mine, () => showLobby());
        (mine.includes(msg.standings[0]?.id) ? sfx.win : sfx.lose)();
        break;
      }
      case 'snap':
        onSnapshot(p1, msg);
        break;
      case 'ev':
        if (mode === 'match' && msg.half === cn.latest?.half) {
          const now = cn.pushEvents(msg.tick, msg.events, performance.now());
          playEvents(now);
          playOwn(p1, now);
        }
        break;
      case 'error':
        ui.setStatus(msg.msg);
        if (mode !== 'title') { dropExtraSeats(); mode = 'title'; showTitle(); ui.setStatus(msg.msg); }
        history.replaceState(null, '', location.pathname + location.search);
        break;
    }
  }

  /** Seats 2–4 only follow their own player; seat 1's connection runs everything else. */
  function handleSeat(seat: Seat, msg: ServerMessage): void {
    switch (msg.type) {
      case 'welcome':
        seat.id = seat.cn.myId = msg.playerId;
        refreshLobby();
        break;
      case 'snap':
        onSnapshot(seat, msg);
        break;
      case 'ev':
        if (mode === 'match' && msg.half === seat.cn.latest?.half) playOwn(seat, seat.cn.pushEvents(msg.tick, msg.events, performance.now()));
        break;
      case 'error':
        ui.setStatus(msg.msg);
        dropSeat(seat);
        break;
    }
  }

  function startMatch(roster: LobbyPlayer[]): void {
    cleanupMatch();
    mode = 'match';
    for (const seat of seats) resumeInput(seat.src);
    music(null); // the lobby song fades to silence; the match song comes in with the gong
    cancelWait();
    setMenuOwner(null);
    cn.stats.reset(); // the netgraph counts per match
    ui.showHud();
    lobbyPlayers = roster;
    for (const p of roster) ensureChar(p.id, p.character);
    standings = [];
  }

  function ensureChar(id: number, character?: number): Character {
    let c = chars.get(id);
    if (!c) {
      const ch = character ?? lobbyPlayers.find(p => p.id === id)?.character ?? id;
      c = new Character(ch, lobbyPlayers.some(p => p.id === id && p.bot));
      c.root.visible = false;
      world.scene.add(c.root);
      chars.set(id, c);
    }
    return c;
  }

  function cleanupMatch(): void {
    closeMenu();
    fx.map = world.map;
    for (const c of chars.values()) c.dispose();
    chars.clear();
    for (const s of bursts) s.update(99);
    bursts.length = 0;
    fx.update(99);
    dead.clear();
    for (const s of seats) { s.cn.map = world.map; s.cn.reset(); }
    fx.syncProjectiles([], 0);
    fx.hideArc();
    for (let i = 0; i < seats.length; i++) ui.seat(i).hideLabelsExcept(new Set());
  }

  // A snapshot carries its half so an unordered UDP packet can never undo a switch.
  function onSnapshot(seat: Seat, snap: Snapshot): void {
    const prev = seat.cn.latest;
    if (mode !== 'match' || snap.matchId !== matchId || (prev && snap.tick <= prev.tick)) return;
    const switched = !prev || prev.half !== snap.half;
    seat.cn.onSnapshot(snap, performance.now());
    if (switched && snap.me) {
      clearTaps();
      const me = snap.me;
      seat.camTarget.set(me.x, me.y, me.z);
      seat.aimZoom = 0;
      const tag = me.role === 'tagger';
      seat.hud.banner(tag ? 'CHASE!' : 'RUN!', tag
        ? `${halfTime(rules, snap.half)}s · Get close and tag the runners` : `${halfTime(rules, snap.half)}s · Longest life wins`, tag ? '#ffda44' : '#56efce', 1900);
      if (seat === p1) { dead.clear(); fx.hideArc(); sfx.beep(true); }
    }
    if (seat !== p1) return;
    const prevPhase = phase;
    phase = snap.phase;
    timeLeft = snap.timeLeft;
    standings = snap.scores.map(sc => ({ ...sc, name: ui.nameOf(sc.id),
      character: lobbyPlayers.find(p => p.id === sc.id)?.character ?? 0 }));
    if (prevPhase !== 'end' && phase === 'end') {
      const top = [...standings].sort(compareScores)[0];
      for (const st of seats) st.hud.banner('TIME!', top ? `Best run · ${top.name}` : '', '#ffd23f', 1800);
    }
    if ((prevPhase !== 'chase' || switched) && phase === 'chase') {
      sfx.gong();
      music('match', 0.15);
    }
    if (phase === 'start' && prev && Math.ceil(timeLeft) !== Math.ceil(prev.timeLeft)) sfx.beep();
  }

  function fixedStep(seat: Seat): void {
    const input = seat === menuSeat ? NO_INPUT : readInput(seat.src, seats.length === 1);
    const { cn } = seat;
    const step = cn.predict(input);
    if (!step) return;
    seat.net.sendInputs(cn.pending.slice(-INPUT_REDUNDANCY).map(p => ({ seq: p.seq, ...p.input, v: p.v })));
    const { ev } = step;
    const pred = cn.pred!;
    const c = chars.get(seat.id);
    if (ev.route) {
      routeEffect(ev.route, pred.x, pred.y, pred.z, true);
      rumble(seat.src, 85, .45);
      if (ev.route === 'door') seat.camTarget.set(pred.x, pred.y, pred.z);
    } else if (ev.jumped) {
      fx.puff(pred.x, pred.y, pred.z, 5);
      if (pred.vy > 14) {
        sfx.boing();
        fx.ring(pred.x, pred.y, pred.z, 0xffdc4f, 1.8);
        rumble(seat.src, 70);
      } else {
        sfx.jump(pred.hop);
        if (pred.hop > 1) {
          fx.ring(pred.x, pred.y, pred.z, 0xffdf56, .9, .18);
          rumble(seat.src, 32, .16);
        }
      }
    }
    if (ev.landed > 3) { fx.puff(pred.x, pred.y, pred.z, 6); sfx.land(Math.min(1, ev.landed / 12)); c?.land(ev.landed); }
    if (ev.lunged) { fx.slash(pred.x, pred.y, pred.z, pred.facing); sfx.swish(); }
    for (const u of ev.used) {
      if (ITEMS[u.kind].style === 'throw') sfx.throw();
      else if (u.kind === 'dash' || u.kind === 'rush') sfx.swish();
      else if (u.kind === 'leap') sfx.boing();
      rumble(seat.src, 45, 0.22);
    }
  }

  // ── Events → juice ──────────────────────────────────────────────────────
  /** Volume and pan for a sound, heard from whichever seat's camera is closest. */
  function hear(x: number, z: number): { vol: number; pan: number } {
    let best = { vol: 0, pan: 0 };
    for (const s of seats) {
      const sp = spatial(x, z, s.camTarget.x, s.camTarget.z);
      if (sp.vol > best.vol) best = seats.length > 1 ? { vol: sp.vol, pan: sp.pan * 0.5 } : sp;
    }
    return best;
  }

  function safely(events: GameEvent[], fn: (e: GameEvent) => void): void {
    for (const e of events) {
      try {
        fn(e);
      } catch (err) {
        console.error('event effect failed', e.k, err); // never let one effect drop the rest
      }
    }
  }

  /** The world's side of events (effects, sounds, slices), from seat 1's connection. */
  function playEvents(events: GameEvent[]): void {
    safely(events, onEvent);
  }

  /** A seat's own side (its banners, its shake, its camera), from that seat's connection. */
  function playOwn(seat: Seat, events: GameEvent[]): void {
    safely(events, e => onOwnEvent(seat, e));
  }

  function routeEffect(toy: 'fan' | 'door' | 'launch', x: number, y: number, z: number, local = false): void {
    const sound = local ? { vol: 1, pan: 0 } : hear(x, z);
    if (toy === 'door') {
      // The chaser at the entrance sees and hears the runner disappear.
      // A friend waiting at the matching door gets the same signal.
      const door = world.map.routes.doors.find(d => Math.hypot(d.x - x, d.z - z) < 2);
      const color = door?.pair ? 0x7affff : 0xffda49;
      if (sound.vol > .01) {
        fx.puff(x, y + .5, z, 15, 0xff81e8, .16);
        fx.ring(x, y, z, color, 1.7, .3);
      }
      const entry = door && hear(door.to.x, door.to.z);
      if (door && entry && entry.vol > .01) {
        fx.puff(door.to.x, y + .6, door.to.z, 8, color, .13);
        fx.ring(door.to.x, y, door.to.z, color, 1.3, .24);
      }
      const { vol, pan } = entry && entry.vol > sound.vol ? entry : sound;
      if (vol > .01) sfx.warp(local ? vol : vol * .6, pan);
    } else if (sound.vol > .01) {
      fx.ring(x, y, z, toy === 'fan' ? 0x7affff : 0xffb440, 1.35, .22);
      fx.puff(x, y + .12, z, 5);
      sfx.swish(local ? sound.vol : sound.vol * .6, sound.pan);
    }
  }

  function onEvent(e: GameEvent): void {
    if (mode !== 'match') return;
    const posOf = (id: number) => {
      const seat = seats.find(s => s.id === id);
      if (seat?.cn.pred) return seat.cn.pred;
      const c = chars.get(id);
      return c ? { x: c.root.position.x, y: c.root.position.y, z: c.root.position.z, facing: c.root.rotation.y } : null;
    };
    switch (e.k) {
      case 'route': {
        if (isLocal(e.by)) break;
        routeEffect(e.toy, e.x, e.y, e.z);
        break;
      }
      case 'stab': {
        if (isLocal(e.by)) break; // already predicted locally
        const p = posOf(e.by);
        if (p && chars.get(e.by)?.root.visible) {
          fx.slash(p.x, p.y, p.z, p.facing);
          const sp = hear(p.x, p.z);
          sfx.swish(sp.vol, sp.pan);
        }
        break;
      }
      case 'hurt': {
        const p = posOf(e.id);
        const c = chars.get(e.id);
        if (p && c?.root.visible) {
          fx.juice(p.x, p.y, p.z, c.def.juice, 0, 0, 10);
          const sp = hear(p.x, p.z);
          sfx.hit(sp.vol, sp.pan);
          if (sp.vol > 0.5) fx.freeze(0.05, 0.03);
        }
        break;
      }
      case 'kill': {
        const c = chars.get(e.id);
        dead.add(e.id);
        const sp = hear(e.x, e.z);
        const personal = isLocal(e.id) || e.by !== null && isLocal(e.by);
        if (c) {
          const shown = personal && c.root.visible ? c.root.position : e;
          if (e.cause !== 'void' && sp.vol > 0) {
            bursts.push(new ToyBurst(world.scene, c, shown, e.dx, e.dz));
            fx.juice(shown.x, shown.y, shown.z, c.def.juice, e.dx, e.dz, 14);
          }
          c.root.visible = false;
        }
        sfx.kill(personal ? 1 : sp.vol * 0.4, sp.pan);
        if (personal) { fx.freeze(0.055, 0.035); fx.addShake(0.32); }
        if (e.by !== null && (personal || !lobbyPlayers.find(p => p.id === e.by)?.bot)) {
          ui.killfeed(`${esc(ui.nameOf(e.by))} · ${e.trick ?? 'Tagged'} · ${esc(ui.nameOf(e.id))}`);
        }
        break;
      }
      case 'throw': {
        const p = posOf(e.by);
        if (!p || isLocal(e.by)) break;
        const sp = hear(p.x, p.z);
        sfx.throw(sp.vol, sp.pan);
        break;
      }
      case 'det': {
        const sp = hear(e.x, e.z);
        if (sp.vol <= 0) break;
        fx.detonate(e.kind, e.x, e.y, e.z, sp.vol, posOf(e.by)?.facing);
        if (e.shattered) {
          for (const id of e.shattered) {
            const at = posOf(id);
            if (at) fx.shatter(at);
          }
          sfx.frost(sp.vol, sp.pan);
        }
        if (e.kind === 'spark') {
          let at = { x: e.x, y: e.y, z: e.z };
          for (const id of e.hits) {
            const t = posOf(id);
            if (!t) continue;
            const next = { x: t.x, y: t.y + .5, z: t.z };
            fx.arcZap(at, next);
            at = next;
          }
        }
        sfx.item(e.kind, sp.vol, sp.pan);
        break;
      }
      case 'stomp': {
        const sp = hear(e.x, e.z);
        sfx.boing(sp.vol, sp.pan);
        fx.puff(e.x, e.y, e.z, 8, 0xffd23f, 0.14);
        break;
      }
      case 'spawn':
        dead.delete(e.id);
        fx.puff(e.x, e.y, e.z, 10, 0xffffff, 0.22);
        break;
    }
  }

  function onOwnEvent(seat: Seat, e: GameEvent): void {
    if (mode !== 'match') return;
    const me = seat.id, hud = seat.hud;
    switch (e.k) {
      case 'hurt':
        if (e.id === me) { sfx.hurt(); fx.addShake(0.35); }
        break;
      case 'kill':
        if (e.id === me) {
          const run = e.runTicks === undefined ? '' : (e.runTicks / TICK_RATE).toFixed(2) + 's run';
          hud.banner(e.cause === 'stab' ? 'TAGGED!' : 'TUMBLE!', run, '#ff637a', 850);
          rumble(seat.src, 180, 0.8);
        }
        if (e.by === me) {
          const chain = e.chain >= 2 ? ` ×${e.chain}` : '';
          hud.banner((e.trick ?? 'Tag!').toUpperCase() + chain, '', '#ffda44', 760);
          rumble(seat.src, 100, 0.5);
          if (e.chain > 1) sfx.combo(e.chain);
        }
        break;
      case 'det':
        if (e.by !== me || !e.hits.length) break;
        if (e.combo) hud.banner(e.combo.toUpperCase() + '!', '', '#8fe3ff', 620);
        else {
          const caught = seat.cn.latest?.players.filter(p => p.role === 'tagger' && e.hits.includes(p.id)).length ?? 0;
          if (caught) hud.impact(e.kind, caught);
        }
        rumble(seat.src, e.combo ? 60 : 35, e.combo ? .5 : .25);
        break;
      case 'stomp':
        if (e.by === me) hud.banner('STOMP!', '', '#ffd23f', 620);
        if (e.id === me) { hud.banner('DIZZY!', '', '#ef767a', 650); fx.addShake(0.2); }
        break;
      case 'spawn':
        if (e.id === me) seat.camTarget.set(e.x, e.y, e.z);
        break;
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────
  let last = performance.now();
  let fpsFrames = 0, fpsT = 0, fps = 0;
  let debugOn = false;
  let jsMs = 0, renderMs = 0;
  let boardHeld = false;

  window.addEventListener('keydown', e => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.code === 'KeyP') debugOn = !debugOn;
    if (e.code === 'KeyM') toggleMusic();
  });

  function frame(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    // Judged before pollPad: a press that closes a menu (or leaves CONTROLS for the lobby) mustn't also act on what's under it
    const menuWasOpen = menuSeat !== null;
    const lobbyWasUp = mode === 'lobby' && ui.lobbyShowing();
    // A stick can be the first input, including on an invite that skips Home.
    if (seats.length === 1 && !waiting && (!lastDevice() || (mode === 'title' && p1.src === 'keys'))) {
      const pad = connectedPads().find(p => Math.hypot(p.axes[0] ?? 0, p.axes[1] ?? 0) > .5);
      if (pad) {
        const src = { index: pad.index, id: pad.id };
        adopt(src);
        noteDevice(src);
      }
    }
    pollPad();
    p1Device = lastDevice(); // after this frame's presses were judged against the old one
    if (lobbyWasUp && mode === 'lobby' && ui.lobbyShowing()) seatPadButtons();
    if (mode === 'match' && !menuWasOpen) {
      menuPadButtons();
      if (!menuSeat) for (const { pad, button } of padPresses()) latchPad(pad.index, button);
    }
    fpsFrames++; fpsT += dt;
    adaptResolution(world, dt);
    if (fpsT >= 1) { fps = fpsFrames; fpsFrames = 0; fpsT = 0; }

    // Fixed 60Hz simulation for the local players (inputs are sent at the same rate)
    if (mode === 'match') {
      acc += dt;
      let n = 0;
      while (acc >= TICK_DT && n < 8) { for (const s of seats) fixedStep(s); acc -= TICK_DT; n++; }
      if (n === 8) acc = 0;
    }

    // Hitstop: hold the visuals for a beat (the sim keeps running underneath)
    const animDt = fx.hitstop > 0 ? dt * 0.12 : dt;
    fx.hitstop = Math.max(0, fx.hitstop - dt);

    const split = mode === 'match' ? layout(seats.length) : layout(1);
    if (mode === 'match') renderMatch(dt, split.rects, split.spare);
    else {
      if (devCam) {
        world.moveToys(now / 1000 * TICK_RATE);
        fitCamera(world.camera, split.rects[0]);
        aimCamera(world.camera, devCam[0], 0, devCam[1], devCam[2] || CAMERA_DIST);
      }
      updateTouch(null);
    }

    fx.update(animDt);
    for (let i = bursts.length - 1; i >= 0; i--) { bursts[i].update(animDt); if (bursts[i].done) bursts.splice(i, 1); }

    const ns = cn.stats;
    // Netgraph: how we're connected and what the network is doing to us (totals this match)
    ui.debug(debugOn ? `${net.transport.toUpperCase()} · ping ${net.rtt.toFixed(0)}ms · others ${Math.round(cn.delay * TICK_DT * 1000)}ms behind\n`
      + `late snapshots ${ns.gaps} (worst ${Math.round(ns.maxGap)}ms) · frozen ${(ns.starvedMs / 1000).toFixed(1)}s\n`
      + `corrections ${ns.corrections} · teleports ${ns.teleports} · unacked ${cn.pending.length}\n`
      + `fps ${fps} · tick ${cn.latest?.tick ?? "-"} · draws ${world.renderer.info.render.calls} · tris ${(world.renderer.info.render.triangles / 1000).toFixed(0)}k\ndpr ${world.renderer.getPixelRatio().toFixed(2)} · js ${jsMs.toFixed(1)}ms · render ${renderMs.toFixed(1)}ms`
      + (seats.length > 1 ? `\nseats ${seats.length} · ${seats.map(s => `${s.id}: ${s.net.transport} ${s.net.rtt.toFixed(0)}ms`).join(' · ')}` : '') : null);
    const tRender = performance.now();
    if (mode === 'match' || devCam) draw(split.rects, split.spare);
    // Smoothed CPU cost per frame: game logic vs. submitting the render (shown in the P HUD)
    jsMs = jsMs * 0.95 + (tRender - now) * 0.05;
    renderMs = renderMs * 0.95 + (performance.now() - tRender) * 0.05;
    requestAnimationFrame(frame);
  }

  /** One camera full screen, or each seat's camera in its own viewport (and the overview in a spare quarter). */
  function draw(rects: Rect[], spare: Rect | null): void {
    const r = world.renderer;
    const render = (camera: THREE.PerspectiveCamera) => {
      for (const c of chars.values()) if (c.root.visible) c.checkCover(world.map, camera.position);
      r.render(world.scene, camera);
    };
    if (rects.length === 1) {
      r.setScissorTest(false);
      r.setViewport(0, 0, rects[0].w, rects[0].h);
      render(world.camera);
      return;
    }
    const H = r.getSize(new THREE.Vector2()).y;
    const views: [Rect, THREE.PerspectiveCamera][] = seats.map((s, i) => [rects[i], s.camera]);
    if (spare) views.push([spare, overview]);
    r.setScissorTest(true);
    r.info.autoReset = false; // the netgraph counts the whole frame
    r.info.reset();
    for (const [v, cam] of views) {
      const y = H - v.y - v.h; // WebGL counts from the bottom
      r.setViewport(v.x, y, v.w, v.h);
      r.setScissor(v.x, y, v.w, v.h);
      render(cam);
    }
    r.info.autoReset = true;
  }

  // Dev: ?cam=x,z,dist parks the camera and hides the UI (map screenshots)
  const devCam = new URLSearchParams(location.search).get('cam')?.split(',').map(Number);
  if (devCam) ui.root.style.display = 'none';
  // Dev: &players=N previews the map size that many players get
  const devPlayers = Number(new URLSearchParams(location.search).get('players'));
  if (devCam) setMap(world, devPlayers > 0 ? mapFor(roofsForPlayers(devPlayers)) : FULL_MAP);

  function fitCamera(cam: THREE.PerspectiveCamera, r: Rect): void {
    const aspect = r.w / Math.max(1, r.h);
    if (Math.abs(cam.aspect - aspect) > 1e-4) { cam.aspect = aspect; cam.updateProjectionMatrix(); }
  }

  function renderMatch(dt: number, rects: Rect[], spare: Rect | null): void {
    const now = performance.now();
    const clock = cn.pred && cn.latest?.me?.alive ? cn.pred.tick - 1 + acc / TICK_DT : cn.renderTick;
    world.moveToys(phase === 'end' ? cn.latest?.tick ?? clock : clock);
    for (const s of seats) s.cn.advance(dt, now);
    const due = cn.dueEvents(now);
    playEvents(due);
    playOwn(p1, due);
    for (const s of seats) if (s !== p1) playOwn(s, s.cn.dueEvents(now));
    timeLeft = Math.max(0, timeLeft - dt);

    const remote = cn.interpolate();
    // Let a warning appear on receipt, before interpolation catches up to
    // the bot's wind-up animation. This buys a full snapshot or two to dodge.
    const confirmed = cn.buffer.at(-1)?.players;
    const shown = new Set<number>();
    const broken = cn.latest ? cn.dynFrom(cn.latest).broken : undefined;

    // Local players from their own prediction (+ decaying correction offset)
    for (const seat of seats) {
      const me = seat.cn.latest?.me ?? null;
      const pred = seat.cn.pred;
      const at = pred ? seat.cn.drawPos(acc / TICK_DT) : null; // smoothed between ticks
      const c = seat.id >= 0 ? chars.get(seat.id) ?? ensureChar(seat.id) : undefined;
      const alive = !!me && (me.alive || seat.cn.deathPending()); // keep showing them until their death plays
      if (c && pred && at && me && alive && !dead.has(seat.id)) {
        c.root.visible = true;
        c.root.position.set(at.x, at.y, at.z);
        c.root.rotation.y = lerpAngle(c.root.rotation.y, pred.facing, Math.min(1, dt * 20));
        const charging = pred.aimTicks / CHARGE_TICKS;
        const item = me.kit[pred.aimSlot];
        c.setItem(item ?? null);
        c.setRole(me.role);
        c.update(dt, {
          speed: Math.hypot(pred.vx, pred.vz), vy: pred.vy, grounded: pred.grounded, lunge: pred.lunge,
          aiming: charging, frozen: me.frozen > 0, chilled: me.chilled > 0, stunned: me.stun > 0,
          ground: world.map.heightAt(at.x, at.z, broken, pred.tick), climbing: pred.climbing, protected: !!pred.guard || remote.get(seat.id)?.prot, rushing: !!(pred.rush || pred.impulse || pred.coast || pred.wind || pred.hop > 1),
        });
        if (item) fx.showArc(seat.n, pred, item, broken);
        else fx.hideArc(seat.n);
        shown.add(seat.id);
      } else {
        fx.hideArc(seat.n);
        if (c) c.root.visible = false;
      }
    }

    for (const [id, p] of remote) {
      if (isLocal(id)) continue;
      const c = ensureChar(id);
      const vis = p.visible && p.alive && !dead.has(id);
      c.root.visible = vis;
      if (!vis) continue;
      c.root.position.set(p.x, p.y, p.z);
      c.root.rotation.y = lerpAngle(c.root.rotation.y, p.f, Math.min(1, dt * 20));
      c.setRole(p.role);
      c.setItem(p.item);
      c.update(dt, {
        speed: Math.hypot(p.vx, p.vz), vy: p.vy, grounded: Math.abs(p.vy) < 0.01, lunge: p.lunge,
        aiming: p.aiming, frozen: p.frozen > 0, chilled: p.chilled > 0, stunned: p.stun > 0, ground: world.map.heightAt(p.x, p.z, broken, cn.renderTick), climbing: p.climbing, protected: p.guard || p.prot, rushing: p.rush, winding: p.windup,
      });
      shown.add(id);
    }
    for (const [id, c] of chars) if (!remote.has(id) && !isLocal(id)) c.root.visible = false;

    const snap = cn.buffer.at(-1)?.snap;
    if (snap) {
      fx.syncProjectiles(snap.projectiles, dt);
      // Weak planks: shake, collapse, rebuild (with sound when it's near)
      for (const ch of updatePlanks(world, snap.planks, dt)) {
        const br = world.map.bridges[ch.i];
        const sp = hear((br.x0 + br.x1) / 2, (br.z0 + br.z1) / 2);
        if (ch.to === 1) sfx.creak(sp.vol, sp.pan);
        if (ch.to === 2) { sfx.crash(sp.vol, sp.pan); fx.puff((br.x0 + br.x1) / 2, br.h, (br.z0 + br.z1) / 2, 8, 0xc9a27c, 0.2); }
      }
    }

    const split = seats.length > 1;
    ui.placeSeats(rects, seats.map(s => s.src), spare);
    const v = new THREE.Vector3();
    for (const seat of seats) {
      const me = seat.cn.latest?.me ?? null;
      const pred = seat.cn.pred;
      const at = pred ? seat.cn.drawPos(acc / TICK_DT) : null;
      const alive = !!me && (me.alive || seat.cn.deathPending());
      const rect = rects[seat.n];

      // Frame the actual landing, including an early impact against a wall.
      // Perspective and the item bar leave less room below than above.
      const t = seat.camTarget;
      const aim = fx.aimPoint(seat.n);
      let x = t.x, y = t.y, z = t.z, zoom = 0;
      if (pred && at && alive) {
        x = at.x + pred.vx * .25;
        y = Math.max(0, at.y);
        z = at.z + pred.vz * .2;
        if (Math.hypot(at.x - t.x, at.z - t.z) > 10) t.set(at.x, y, at.z);
        if (aim && Math.hypot(aim.x - at.x, aim.z - at.z) < 12) {
          const dx = aim.x - at.x, dz = aim.z - at.z;
          x += dx * (rect.w < 1.45 * rect.h ? .34 : .2);
          z += dz * (dz > 0 ? .52 : .28);
          zoom = Math.min(.12, Math.hypot(dx, dz) * .014);
        }
      }
      const k = 1 - Math.exp(-dt * (aim ? 9 : 6));
      t.x += (x - t.x) * k;
      t.y += (y - t.y) * k * 0.5;
      t.z += (z - t.z) * k;
      seat.aimZoom += (zoom - seat.aimZoom) * k;
      const shake = fx.shake * fx.shake;
      fitCamera(seat.camera, rect);
      aimCamera(seat.camera,
        t.x + (Math.random() - 0.5) * shake, t.y, t.z + (Math.random() - 0.5) * shake,
        CAMERA_DIST * (1 + seat.aimZoom - fx.zoomPunch * 2));

      // Only friends need names. Point toward the closest opponent outside
      // the view, and show a small tell above a bot about to commit to a tag.
      seat.camera.updateMatrixWorld();
      let nearest = Infinity, nx = 0, ny = 0, threats = 0;
      const labels = new Set<number>();
      const self = chars.get(seat.id)?.root.position;
      if (self) v.set(self.x, self.y + 2.26, self.z).project(seat.camera);
      const myX = (v.x + 1) * rect.w / 2, myY = (1 - v.y) * rect.h / 2;
      for (const id of shown) {
        const c = chars.get(id)!;
        const other = seats.find(s => s.id === id);
        const info = remote.get(id);
        const pos = c.root.position;
        v.set(pos.x, pos.y + (c.bot ? 1.75 : 2.26), pos.z).project(seat.camera);
        const sx = (v.x * 0.5 + 0.5) * rect.w, sy = (-v.y * 0.5 + 0.5) * rect.h;
        if (at && id !== seat.id && info && info.role !== me?.role && !info.prot) {
          const d = Math.hypot(pos.x - at.x, pos.z - at.z);
          if (d < nearest) { nearest = d; nx = v.x; ny = -v.y; }
          if (Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1) threats++;
        }
        if (c.bot && !info?.windup && !confirmed?.get(id)?.windup) continue;
        // Don't put another nameplate across your face in a scrum.
        if (id !== seat.id && self && shown.has(seat.id) && !c.bot
          && Math.abs(myX - sx) < 70 && sy > myY - 23 && sy < myY + 68) continue;
        const text = c.bot ? '!' : id === seat.id ? 'YOU' : other && split ? `P${other.n + 1} ${ui.nameOf(id)}` : ui.nameOf(id);
        const color = c.bot ? '#dd234c' : id === seat.id ? '#33203f' : info?.role === 'tagger' ? '#ba2948' : '#02786c';
        seat.hud.label(id, sx, sy, text, color, split && other ? SEAT_COLORS[other.n] : undefined);
        labels.add(id);
      }
      seat.hud.hideLabelsExcept(labels);
      const scale = 0.82 / Math.max(0.01, Math.abs(nx), Math.abs(ny) * 1.15);
      seat.hud.pointAt((1 + nx * scale) * rect.w / 2, (1 + ny * scale) * rect.h / 2,
        Math.atan2(ny * rect.h, nx * rect.w), !!me?.alive && me.role === 'tagger' && scale < 0.87);
      const latest = seat.cn.latest;
      if (me && latest) {
        const hud: HudState = {
          phase, timeLeft, half: latest.half, role: me.role, alive: me.alive, frozen: me.frozen, blind: me.blind,
          kit: me.kit, cooldowns: pred?.cooldowns ?? me.cooldowns, respawn: me.respawn,
          scores: standings, id: seat.id, threats,
          aimSlot: pred?.aimSlot ?? -1, hop: pred?.hop ?? 1,
          actionHint: pred ? actionHint(world.map, pred) : '',
        };
        seat.hud.updateHud(hud);
        if (seat === p1) updateTouch(split || menuSeat ? null : hud);
      } else if (seat === p1) updateTouch(null);
    }
    if (spare) {
      fitCamera(overview, spare);
      const bs = world.map.buildings;
      const x0 = Math.min(...bs.map(b => b.x0)), x1 = Math.max(...bs.map(b => b.x1));
      const z0 = Math.min(...bs.map(b => b.z0)), z1 = Math.max(...bs.map(b => b.z1));
      aimCamera(overview, (x0 + x1) / 2, 0, (z0 + z1) / 2, CAMERA_DIST * Math.max(2, (x1 - x0) / 30, (z1 - z0) / 18));
    }
    const tab = isHeld('Tab') || touchBoardHeld() || padBoardHeld();
    if (tab !== boardHeld || tab || spare) ui.showBoard(tab, standings, seats.map(s => s.id));
    boardHeld = tab;
  }

  // ── Boot ────────────────────────────────────────────────────────────────
  showTitle();
  requestAnimationFrame(frame);
  const params = new URLSearchParams(location.search);
  const hashRoom = location.hash.slice(1);
  if (params.has('practice')) net.send({ type: 'create_room', practice: true, kit: loadKit(0) });
  else if (hashRoom) net.send({ type: 'join_room', roomId: hashRoom, kit: loadKit(0) });
}
