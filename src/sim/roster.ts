/*
 * Copyright (c) 2026 Christopher Guindon and others
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import type { Role } from './config';
import { Rng } from '../core/rng';

/**
 * SOCCER U13 rosters: 13 players (9 starters and 4 on the bench), each with six abilities.
 *
 * Every ability starts at {@link STAT_BASE}; a player has {@link CREATION_POINTS} points to spread
 * on top, at most up to {@link STAT_MAX}. In a match the abilities become small multipliers on speed,
 * shot power and accuracy, passing accuracy, ball protection, tackling and goalkeeping (see
 * {@link abilityOf}): a value of {@link STAT_NEUTRAL} plays exactly like an unrated player.
 */

export type StatKey = 'vel' | 'tir' | 'pas' | 'dri' | 'dif' | 'por';
export type Stats = Record<StatKey, number>;

export const STATS: readonly { key: StatKey; name: string; short: string; help: string }[] = [
  { key: 'vel', name: 'Velocità', short: 'VEL', help: 'Corsa, scatto e accelerazione' },
  { key: 'tir', name: 'Tiro', short: 'TIR', help: 'Potenza e precisione dei tiri' },
  { key: 'pas', name: 'Passaggio', short: 'PAS', help: 'Precisione di passaggi, filtranti e cross' },
  { key: 'dri', name: 'Dribbling', short: 'DRI', help: 'Velocità palla al piede e resistenza ai contrasti' },
  { key: 'dif', name: 'Difesa', short: 'DIF', help: 'Contrasti riusciti e passaggi intercettati' },
  { key: 'por', name: 'Parata', short: 'PAR', help: 'Riflessi e tuffi del portiere' },
];

export const STAT_BASE = 40;
export const CREATION_POINTS = 60;
export const STAT_MAX = 90;
/** An ability at this value changes nothing: the player plays exactly like the original game. */
export const STAT_NEUTRAL = 55;
export const ROSTER_SIZE = 13;
export const STARTERS = 9;

export const ROLE_NAME: Record<Role, string> = { GK: 'Portiere', DEF: 'Difensore', MID: 'Centrocampista', FWD: 'Attaccante' };
export const ROLE_SHORT: Record<Role, string> = { GK: 'POR', DEF: 'DIF', MID: 'CEN', FWD: 'ATT' };
export const ROLES: readonly Role[] = ['GK', 'DEF', 'MID', 'FWD'];

/** How much each ability counts for a role: drives the overall rating and the automatic point spread. */
export const ROLE_WEIGHTS: Record<Role, Stats> = {
  GK: { vel: 0.08, tir: 0.02, pas: 0.12, dri: 0.03, dif: 0.1, por: 0.65 },
  DEF: { vel: 0.22, tir: 0.06, pas: 0.2, dri: 0.07, dif: 0.45, por: 0 },
  MID: { vel: 0.2, tir: 0.15, pas: 0.35, dri: 0.2, dif: 0.1, por: 0 },
  FWD: { vel: 0.27, tir: 0.4, pas: 0.1, dri: 0.23, dif: 0, por: 0 },
};

export interface RosterPlayer {
  id: string;
  name: string;
  number: number;
  role: Role;
  stats: Stats;
  /** In the starting nine. */
  starter: boolean;
}

/** The match-time effect of a player's abilities: each −1..1, 0 = neutral. */
export type Ability = Stats;

export const NEUTRAL_ABILITY: Readonly<Ability> = Object.freeze({ vel: 0, tir: 0, pas: 0, dri: 0, dif: 0, por: 0 });

/** One ability as a −1..1 factor around {@link STAT_NEUTRAL} (40 → −0.43, 90 → +1). */
export function statFactor(v: number): number {
  return Math.max(-1, Math.min(1, (v - STAT_NEUTRAL) / 35));
}

export function abilityOf(stats: Stats): Ability {
  return {
    vel: statFactor(stats.vel),
    tir: statFactor(stats.tir),
    pas: statFactor(stats.pas),
    dri: statFactor(stats.dri),
    dif: statFactor(stats.dif),
    por: statFactor(stats.por),
  };
}

export function baseStats(): Stats {
  return { vel: STAT_BASE, tir: STAT_BASE, pas: STAT_BASE, dri: STAT_BASE, dif: STAT_BASE, por: STAT_BASE };
}

/** Overall rating for a role (the weighted average of the abilities). */
export function overall(role: Role, stats: Stats): number {
  const w = ROLE_WEIGHTS[role];
  let s = 0;
  for (const { key } of STATS) s += stats[key] * w[key];
  return Math.round(s);
}

export function spentPoints(stats: Stats): number {
  let s = 0;
  for (const { key } of STATS) s += stats[key] - STAT_BASE;
  return s;
}

export function pointsLeft(stats: Stats, budget = CREATION_POINTS): number {
  return budget - spentPoints(stats);
}

/** Spread points over the abilities following the role's weights, with some randomness. */
export function distributePoints(stats: Stats, role: Role, points: number, rng: Rng, cap = STAT_MAX): Stats {
  const w = ROLE_WEIGHTS[role];
  let left = Math.round(points);
  for (let guard = 0; left > 0 && guard < 5000; guard++) {
    let r = rng.next() * 1.18;
    let chosen: StatKey | null = null;
    for (const { key } of STATS) {
      const wt = w[key] + 0.03; // secondary abilities still get the odd point
      if (r < wt) {
        chosen = key;
        break;
      }
      r -= wt;
    }
    chosen ??= rng.pick(STATS).key;
    if (stats[chosen] < cap) {
      stats[chosen]++;
      left--;
    }
  }
  return stats;
}

const FIRST_NAMES = [
  'Luca', 'Marco', 'Matteo', 'Andrea', 'Davide', 'Simone', 'Lorenzo', 'Tommaso', 'Gabriele', 'Riccardo',
  'Leonardo', 'Alessandro', 'Federico', 'Edoardo', 'Filippo', 'Pietro', 'Giacomo', 'Samuele', 'Nicolò', 'Mattia',
  'Diego', 'Elia', 'Christian', 'Daniele', 'Emanuele', 'Giulio', 'Jacopo', 'Michele', 'Stefano', 'Alessio',
  'Kevin', 'Omar', 'Youssef', 'Ivan', 'Bruno', 'Enea', 'Achille', 'Noah', 'Thomas', 'Francesco',
  'Giorgio', 'Vittorio', 'Cristian', 'Sofian', 'Manuel', 'Nicola', 'Paolo', 'Rayan', 'Adam', 'Dario',
]; // prettier-ignore
const LAST_NAMES = [
  'Rossi', 'Bianchi', 'Ferrari', 'Russo', 'Romano', 'Gallo', 'Costa', 'Fontana', 'Conti', 'Esposito',
  'Ricci', 'Bruno', 'Moretti', 'Marino', 'Greco', 'Barbieri', 'Lombardi', 'Giordano', 'Rinaldi', 'Colombo',
  'Mancini', 'Longo', 'Leone', 'Martinelli', 'Serra', 'Vitale', 'Santoro', 'Mariani', 'Ferri', 'Fabbri',
  'Caruso', 'Gatti', 'Pellegrini', 'Palumbo', 'Sanna', 'Farina', 'Monti', 'Cattaneo', 'Morelli', 'Amato',
  'Silvestri', 'Grassi', 'Testa', 'Valentini', 'Benedetti', 'Riva', 'Parisi', 'De Luca', 'Orlando', 'Bassi',
]; // prettier-ignore

/** Roles of a generated roster: 2 keepers, 4 defenders, 4 midfielders, 3 forwards. */
const DEFAULT_ROLES: Role[] = ['GK', 'GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'MID', 'FWD', 'FWD', 'FWD'];
/** Starting nine for the 3-2-3 the game uses: keeper, 3 defenders, 2 midfielders, 3 forwards. */
const DEFAULT_STARTERS = [0, 2, 3, 4, 6, 7, 10, 11, 12];

/** "Luca Rossi" → "L. Rossi" (the label shown over the player in a match). */
export function shortName(full: string): string {
  const parts = full.trim().split(/\s+/);
  if (parts.length < 2) return full.trim();
  return `${parts[0][0]}. ${parts.slice(1).join(' ')}`;
}

function hashCode(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A full 13-player roster. The same seed always gives the same roster (computer clubs are generated
 * from their code, so they keep their players between matches). `points` scales every player's budget.
 */
export function generateRoster(seed: string | number, points = CREATION_POINTS): RosterPlayer[] {
  const rng = new Rng(typeof seed === 'number' ? seed : hashCode(seed));
  const used = new Set<string>();
  const pool = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const nums = pool.slice(0, 11).sort((a, b) => a - b);
  let ni = 0;
  return DEFAULT_ROLES.map((role, i) => {
    let name = '';
    for (let k = 0; k < 50 && (!name || used.has(name)); k++) name = `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`;
    used.add(name);
    return {
      id: `p${i + 1}`,
      name,
      number: role === 'GK' ? (i === 0 ? 1 : 12) : nums[ni++],
      role,
      stats: distributePoints(baseStats(), role, points, rng),
      starter: DEFAULT_STARTERS.includes(i),
    };
  });
}

/** How strong a computer club is: its players' budget, 85–115% of the player's, fixed per club. */
export function clubPoints(code: string): number {
  return Math.round(CREATION_POINTS * (0.85 + (hashCode(`lvl:${code}`) % 31) / 100));
}

/**
 * Choose who plays in each position: starters first, then whoever fits the role best. A keeper is
 * only put in goal (and outfield players outfield) unless there is no one else.
 */
export function pickLineup(roster: readonly RosterPlayer[], roles: readonly Role[]): RosterPlayer[] {
  const avail = [...roster];
  const out: RosterPlayer[] = [];
  // Fill the keeper first, then outfield positions in order.
  const order = roles.map((_, i) => i).sort((a, b) => (roles[a] === 'GK' ? 0 : 1) - (roles[b] === 'GK' ? 0 : 1));
  for (const i of order) {
    const slot = roles[i];
    let best = -1;
    let bestScore = -Infinity;
    avail.forEach((p, k) => {
      let sc = overall(slot, p.stats) + (p.role === slot ? 8 : 0) + (p.starter ? 100 : 0);
      if ((slot === 'GK') !== (p.role === 'GK')) sc -= 300;
      if (sc > bestScore) {
        bestScore = sc;
        best = k;
      }
    });
    if (best >= 0) out[i] = avail.splice(best, 1)[0];
  }
  return out;
}

/** Check a roster read from storage or an import file; anything unusable gives null. */
export function parseRoster(raw: unknown): RosterPlayer[] | null {
  if (!Array.isArray(raw) || raw.length !== ROSTER_SIZE) return null;
  const out: RosterPlayer[] = [];
  const ids = new Set<string>();
  for (const r of raw as unknown[]) {
    if (!r || typeof r !== 'object') return null;
    const p = r as Record<string, unknown>;
    if (typeof p.id !== 'string' || !/^[a-z0-9]{1,12}$/i.test(p.id) || ids.has(p.id)) return null;
    if (typeof p.name !== 'string' || !p.name.trim()) return null;
    if (typeof p.number !== 'number' || !Number.isInteger(p.number) || p.number < 1 || p.number > 99) return null;
    if (typeof p.role !== 'string' || !ROLES.includes(p.role as Role)) return null;
    if (!p.stats || typeof p.stats !== 'object') return null;
    const s = p.stats as Record<string, unknown>;
    const stats = baseStats();
    for (const { key } of STATS) {
      const v = s[key];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < STAT_BASE || v > STAT_MAX) return null;
      stats[key] = v;
    }
    if (spentPoints(stats) > CREATION_POINTS) return null;
    ids.add(p.id);
    out.push({ id: p.id, name: p.name.trim().slice(0, 24), number: p.number, role: p.role as Role, stats, starter: p.starter === true });
  }
  return out;
}
