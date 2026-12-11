/*
 * Copyright (c) 2026 Christopher Guindon and SOCCER U13 contributors
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * Italian display names for settings values that several screens show (menu, team chooser, cup).
 * Kept in one place so the same value always reads the same way. Stored values stay the English ids
 * ('easy', '9v9'…): only what the player reads is translated.
 */
import { PERIODS, type Difficulty, type MatchFormat } from '../sim/config';
import type { Match } from '../sim/match';

/** Difficulty levels as the player reads them. */
export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  beginner: 'Principiante',
  easy: 'Facile',
  medium: 'Medio',
  hard: 'Difficile',
};

/** Team sizes as the player reads them. */
export const FORMAT_LABEL: Record<MatchFormat, string> = {
  '3v3': '3 contro 3',
  '5v5': '5 contro 5',
  '9v9': 'Calcio a 9',
  '11v11': '11 contro 11',
};

/**
 * The match length in words for a format: "4 tempi da 2'" for a format played in quarters, "4 min"
 * otherwise (where `minutes` is the whole match).
 */
export function lengthLabel(format: MatchFormat, minutes: number): string {
  const periods = PERIODS[format];
  return periods > 1 ? `${periods} tempi da ${minutes}'` : `${minutes} min`;
}

/** Format and length together: "Calcio a 9 · 4 tempi da 2'". */
export function matchFormatLabel(format: MatchFormat, minutes: number): string {
  return `${FORMAT_LABEL[format]} · ${lengthLabel(format, minutes)}`;
}

/**
 * The scoreboard clock. A match in periods (youth quarters) shows the period and the time left in it,
 * counting down like a youth-football stopwatch ("2T 1:35"); a one-period match shows the minute ("67'").
 */
export function matchClock(m: Pick<Match, 'minute' | 'period' | 'periodTimeLeft' | 'options'>): string {
  if (m.options.periods <= 1) return `${String(Math.floor(m.minute)).padStart(2, '0')}'`;
  const left = Math.ceil(m.periodTimeLeft);
  return `${m.period}T ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}
