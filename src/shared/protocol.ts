import type { Body, Input, Role } from './sim';
import type { MatchRules } from './rules';
import type { ItemId, Loadout, Point } from './items';

export type Phase = 'start' | 'chase' | 'end';
export type Half = 1 | 2;

export type ClientMessage =
  | { type: 'create_room'; practice?: boolean; solo?: boolean; bots?: number; kit?: Loadout }
  | { type: 'rules'; rules: MatchRules }
  | { type: 'join_room'; roomId: string; kit?: Loadout }
  | { type: 'profile'; name?: string; character?: number; kit?: Loadout }
  | { type: 'ready' }
  | { type: 'add_bot' }
  | { type: 'remove_bot' }
  | { type: 'leave' }
  | { type: 'ping'; t: number }
  | ({ type: 'input'; seq: number; v?: number } & Input)
  | { type: 'rtc_start' }
  | { type: 'rtc_stop' }
  | { type: 'rtc_answer'; sdp: string }
  | { type: 'rtc_ice'; candidate: string; mid: string };

export interface LobbyPlayer {
  id: number;
  name: string;
  character: number;
  ready: boolean;
  bot: boolean;
  kit: Loadout;
}

// Times are integer simulation ticks. The same ordering drives HUD, board and results.
export interface Score {
  id: number;
  best: number;
  total: number;
  life: number;
  tags: number;
  drops: number;
  combo: number;
}

export interface Standing extends Score {
  name: string;
  character: number;
}

export function compareScores(a: Score, b: Score): number {
  return b.best - a.best || b.total - a.total || b.tags - a.tags || b.drops - a.drops;
}

export function emptyScore(id: number): Score {
  return { id, best: 0, total: 0, life: 0, tags: 0, drops: 0, combo: 0 };
}

export interface NetPlayer extends Point {
  id: number;
  vx: number; vy: number; vz: number;
  f: number;
  hp: number;
  alive: boolean;
  role: Role;
  frozen: number;
  chilled: number;
  lunge: number;
  aiming: number;
  item: ItemId | null;
  prot: boolean;
  guard: boolean;
  rush: boolean;
  windup: boolean;
  climbing: boolean;
  stun: number;
}

export interface NetProjectile extends Point {
  id: number;
  kind: ItemId;
  field: boolean;
  owner: number;
}

export interface Snapshot {
  type: 'snap';
  matchId: number;
  half: Half;
  tick: number;
  phase: Phase;
  timeLeft: number;
  ack: number;
  me: (Body & { hp: number; alive: boolean; role: Role; frozen: number; chilled: number; blind: number; kit: Loadout; respawn: number; stun: number }) | null;
  players: NetPlayer[];
  projectiles: NetProjectile[];
  scores: Score[];
  planks: number[];
}

export type KillCause = 'stab' | 'fall' | 'void';
export type Trick = 'Ice drop' | 'Shatter' | 'Edge block' | 'Plank bait' | 'Fake-out' | 'Stomp' | 'Parry' | 'Air combo' | 'Knockout';

export type GameEvent =
  | ({ k: 'route'; by: number; toy: 'fan' | 'door' | 'launch' } & Point)
  | { k: 'stab'; by: number }
  | { k: 'hurt'; id: number; hp: number; cause: 'stab' | 'fall' }
  | ({ k: 'kill'; id: number; by: number | null; cause: KillCause; dx: number; dz: number; trick?: Trick; chain: number; runTicks?: number } & Point)
  | { k: 'throw'; by: number; kind: ItemId }
  | ({ k: 'det'; by: number; kind: ItemId; hits: number[]; combo?: Trick; shattered?: number[] } & Point)
  | ({ k: 'spawn'; id: number } & Point)
  | ({ k: 'stomp'; by: number; id: number } & Point);

export type ServerMessage =
  | { type: 'welcome'; roomId: string; playerId: number; practice: boolean; solo: boolean }
  | { type: 'lobby'; players: LobbyPlayer[]; inMatch: boolean; lastStandings?: Standing[]; hostId: number; rules: MatchRules }
  | { type: 'match_start'; roster: LobbyPlayer[]; matchId: number; roofs: number[]; rules: MatchRules }
  | { type: 'match_end'; standings: Standing[] }
  | Snapshot
  | { type: 'ev'; tick: number; half: Half; events: GameEvent[] }
  | { type: 'error'; msg: string }
  | { type: 'pong'; t: number }
  | { type: 'rtc_offer'; sdp: string; sdpType: string }
  | { type: 'rtc_ice'; candidate: string; mid: string };
