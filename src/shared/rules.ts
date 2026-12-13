import { HALF_TIME } from './constants';
import type { Half } from './protocol';
import type { Role } from './sim';

export const BOT_LEVELS = ['Easy', 'Normal', 'Hard'] as const;
export type BotLevel = typeof BOT_LEVELS[number];

// Timings are from the host team's perspective. In a room without bots the
// opposing friends play the same two clocks in the opposite role.
export interface MatchRules {
  first: Role;
  chase: number;
  run: number;
  difficulty: BotLevel;
}

export const DEFAULT_RULES: MatchRules = { first: 'tagger', chase: HALF_TIME, run: HALF_TIME, difficulty: 'Normal' };
export const ROUND_TIMES = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300];

export function isRules(value: unknown): value is MatchRules {
  const r = value as Partial<MatchRules> | null;
  return !!r && (r.first === 'tagger' || r.first === 'runner')
    && ROUND_TIMES.includes(r.chase ?? 0) && ROUND_TIMES.includes(r.run ?? 0)
    && r.difficulty !== undefined && BOT_LEVELS.includes(r.difficulty);
}

export function opposite(role: Role): Role {
  return role === 'runner' ? 'tagger' : 'runner';
}

export function halfTime(rules: MatchRules, half: Half): number {
  const role = half === 1 ? rules.first : opposite(rules.first);
  return role === 'runner' ? rules.run : rules.chase;
}
