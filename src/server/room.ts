import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import type { ClientMessage, LobbyPlayer, ServerMessage, Standing } from '../shared/protocol';
import { CHARACTERS, MAX_BOTS, MAX_PLAYERS } from '../shared/constants';
import { DEFAULT_LOADOUT, isLoadout, type Loadout } from '../shared/items';
import { DEFAULT_RULES, isRules } from '../shared/rules';
import { BOT_KITS } from './bots';
import { Match } from './match';
import { roofsForPlayers } from '../shared/map';
import { encodeSnapshot, UDP_BUDGET } from '../shared/wire';
import { rtcSend } from './rtc';

const ADJECTIVES = ['Sneaky', 'Zippy', 'Sly', 'Jolly', 'Turbo', 'Fuzzy', 'Dizzy', 'Lucky', 'Sassy', 'Brave', 'Bouncy', 'Shifty'];

function pick<T>(xs: T[]): T {
  return xs[Math.floor(Math.random() * xs.length)];
}

function generateRoomId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = '';
  for (let i = 0; i < 5; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}

const rooms = new Map<string, Room>();
const roomOf = new Map<WebSocket, Room>();

export function createRoom(ws: WebSocket, practice: boolean, bots = 0, kit?: Loadout, solo = false): Room {
  let id: string;
  // Extra local seats still need to join, but solo games have no public code.
  do { id = solo ? randomUUID().toUpperCase() : generateRoomId(); } while (rooms.has(id));
  const room = new Room(id, practice, solo);
  rooms.set(id, room);
  room.join(ws, kit, practice ? 0 : bots);
  if (practice) room.startPractice();
  return room;
}

export function joinRoom(ws: WebSocket, roomId: string, kit?: Loadout): Room | null {
  const room = rooms.get(roomId.toUpperCase());
  if (!room || !room.join(ws, kit)) return null;
  return room;
}

export function findRoom(ws: WebSocket): Room | undefined {
  return roomOf.get(ws);
}

export function leaveRoom(ws: WebSocket): void {
  roomOf.get(ws)?.leave(ws);
}

export class Room {
  private roster: LobbyPlayer[] = [];
  private sockets = new Map<number, WebSocket>();
  private match: Match | null = null;
  private lastStandings?: Standing[];
  private nextId = 1;
  private cleanup: ReturnType<typeof setTimeout> | null = null;
  private matchId = 0;
  private rules = DEFAULT_RULES;

  constructor(readonly id: string, readonly practice: boolean, readonly solo = false) {}

  private get hostId(): number {
    return this.roster.find(p => !p.bot)?.id ?? -1;
  }

  join(ws: WebSocket, kit?: Loadout, startingBots = 0): boolean {
    if (this.roster.length >= MAX_PLAYERS) {
      // Make room by dropping a bot if one is there
      const bot = this.roster.findLast(p => p.bot);
      if (!bot || this.match) return false;
      this.roster = this.roster.filter(p => p !== bot);
    }
    const p = this.newPlayer(false);
    if (isLoadout(kit)) p.kit = kit;
    this.roster.push(p);
    for (let i = 0; i < Math.min(startingBots, MAX_BOTS) && this.roster.length < MAX_PLAYERS; i++) this.roster.push(this.newPlayer(true));
    this.sockets.set(p.id, ws);
    roomOf.set(ws, this);
    if (this.cleanup) { clearTimeout(this.cleanup); this.cleanup = null; }
    this.sendTo(p.id, { type: 'welcome', roomId: this.id, playerId: p.id, practice: this.practice, solo: this.solo });
    if (this.match) {
      this.match.addPlayer(p);
      this.sendTo(p.id, this.matchStart(this.match));
    }
    this.broadcastLobby();
    return true;
  }

  leave(ws: WebSocket): void {
    const id = [...this.sockets].find(([, s]) => s === ws)?.[0];
    roomOf.delete(ws);
    if (id === undefined) return;
    this.sockets.delete(id);
    this.roster = this.roster.filter(p => p.id !== id);
    this.match?.removePlayer(id);
    if (this.sockets.size === 0) {
      this.match?.stop();
      this.match = null;
      this.cleanup = setTimeout(() => rooms.delete(this.id), 5000);
      return;
    }
    this.broadcastLobby();
    if (!this.match) this.maybeStart(); // the last unready player may have just left
  }

  handle(ws: WebSocket, msg: ClientMessage): void {
    const id = [...this.sockets].find(([, s]) => s === ws)?.[0];
    if (id === undefined) return;
    const me = this.roster.find(p => p.id === id)!;

    switch (msg.type) {
      case 'input':
        if (!Number.isFinite(msg.seq)) return;
        this.match?.pushInput(id, msg.seq, {
          mx: clamp1(msg.mx), mz: clamp1(msg.mz), b: (Number(msg.b) || 0) & 31, miss: msg.miss === true,
        }, Number.isFinite(msg.v) ? Number(msg.v) : undefined);
        break;
      case 'profile':
        if (this.match) return;
        if (isLoadout(msg.kit)) me.kit = msg.kit;
        if (typeof msg.name === 'string' && msg.name.trim()) me.name = msg.name.trim().slice(0, 16);
        if (Number.isInteger(msg.character)) me.character = ((msg.character! % CHARACTERS.length) + CHARACTERS.length) % CHARACTERS.length;
        this.broadcastLobby();
        break;
      case 'ready':
        if (this.match) return;
        me.ready = !me.ready;
        this.broadcastLobby();
        this.maybeStart();
        break;
      case 'rules': {
        if (this.match || id !== this.hostId || !isRules(msg.rules)) return;
        const { first, chase, run, difficulty } = msg.rules;
        if (first === this.rules.first && chase === this.rules.chase && run === this.rules.run && difficulty === this.rules.difficulty) return;
        this.rules = { first, chase, run, difficulty };
        for (const p of this.roster) if (!p.bot) p.ready = false;
        this.broadcastLobby();
        break;
      }
      case 'add_bot':
        if (this.match || id !== this.hostId || this.roster.length >= MAX_PLAYERS || this.roster.filter(p => p.bot).length >= MAX_BOTS) return;
        this.roster.push(this.newPlayer(true));
        this.broadcastLobby();
        this.maybeStart();
        break;
      case 'remove_bot': {
        if (this.match || id !== this.hostId) return;
        const bot = this.roster.findLast(p => p.bot);
        if (bot) this.roster = this.roster.filter(p => p !== bot);
        this.broadcastLobby();
        break;
      }
    }
  }

  startPractice(): void {
    while (this.roster.length < 6) this.roster.push(this.newPlayer(true));
    this.startMatch();
  }

  private newPlayer(bot: boolean): LobbyPlayer {
    const used = new Set(this.roster.filter(p => p.bot === bot).map(p => p.character));
    const free = CHARACTERS.map((_, i) => i).filter(i => !used.has(i));
    const character = free.length ? free[0] : Math.floor(Math.random() * CHARACTERS.length);
    return {
      id: this.nextId++,
      name: bot ? `Tin ${this.nextId - 1}` : `${pick(ADJECTIVES)} ${CHARACTERS[character]}`,
      kit: bot ? BOT_KITS[(this.nextId - 2) % BOT_KITS.length] : DEFAULT_LOADOUT,
      character,
      ready: bot,
      bot,
    };
  }

  private maybeStart(): void {
    const humans = this.roster.filter(p => !p.bot);
    if (this.roster.length >= 2 && humans.length > 0 && humans.every(p => p.ready)) this.startMatch();
  }

  private startMatch(): void {
    for (const p of this.roster) if (!p.bot) p.ready = false;
    this.match = new Match({
      send: (pid, msg) => this.sendTo(pid, msg),
      onMatchEnd: standings => {
        this.match = null;
        this.lastStandings = standings;
        this.broadcastLobby();
      },
    }, this.roster, roofsForPlayers(this.roster.length), ++this.matchId, this.rules);
    this.broadcastAll(this.matchStart(this.match));
    this.match.start();
    this.broadcastLobby();
  }

  private matchStart(match: Match): ServerMessage {
    return { type: 'match_start', roster: this.roster, matchId: this.matchId, roofs: match.map.roofIds, rules: match.rules };
  }

  private broadcastLobby(): void {
    this.broadcastAll({ type: 'lobby', players: this.roster, inMatch: !!this.match, lastStandings: this.lastStandings, hostId: this.hostId, rules: this.rules });
  }

  private broadcastAll(msg: ServerMessage): void {
    for (const id of this.sockets.keys()) this.sendTo(id, msg);
  }

  private sendTo(id: number, msg: ServerMessage): void {
    const ws = this.sockets.get(id);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // Snapshots go binary (30Hz, the bulk of the traffic), over UDP when the player has it;
    // everything else is JSON on the WebSocket
    if (msg.type === 'snap') {
      const bytes = encodeSnapshot(msg);
      if (bytes.length > UDP_BUDGET || !rtcSend(ws, bytes)) ws.send(bytes);
    } else ws.send(JSON.stringify(msg));
  }
}

function clamp1(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.max(-1, Math.min(1, n));
}
