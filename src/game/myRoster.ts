/*
 * Copyright (c) 2026 Christopher Guindon and others
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { MY_CLUB } from '../sim/clubs';
import { clubPoints, generateRoster, parseRoster, type RosterPlayer } from '../sim/roster';
import { STORAGE_KEYS, readJson, writeJson } from './storage';

/**
 * The player's own SOCCER U13 roster, saved in this browser. The first time it is generated at random
 * (and saved, so it stays the same); after that it is whatever the player made of it on the Rosa screen.
 */
export function loadMyRoster(seed = Math.floor(Math.random() * 1e9)): RosterPlayer[] {
  const saved = parseRoster(readJson(STORAGE_KEYS.roster));
  if (saved) return saved;
  const fresh = generateRoster(seed);
  writeJson(STORAGE_KEYS.roster, fresh);
  return fresh;
}

export function saveMyRoster(roster: readonly RosterPlayer[]): void {
  writeJson(STORAGE_KEYS.roster, roster);
}

/** Who plays for a club: the player's roster for their own club, a fixed generated one for the others. */
export function rosterForClub(code: string): RosterPlayer[] {
  return code === MY_CLUB ? loadMyRoster() : generateRoster(code, clubPoints(code));
}
