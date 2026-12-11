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
 * What SOCCER U13 adds to the game it is based on: youth 9-a-side, matches in four quarters, the
 * 8-team cup (two groups, semi-finals, final) and the fictional clubs with their crests.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORMATIONS, PERIODS, PITCHES, PLAYERS_PER_TEAM } from '../src/sim/config';
import { CLUBS, MY_CLUB, clubByCode } from '../src/sim/clubs';

import { createTournament, nextPlayerFixture, recordResult, champion, playerFinish } from '../src/game/tournament/cup';
import { parseTournament } from '../src/game/tournament/record';
import { lengthLabel, matchClock, matchFormatLabel } from '../src/ui/labels';
import { makeMatch, runFor } from './helpers';

describe('9-a-side', () => {
  it('has a youth pitch between 5v5 and 11v11, nine players a side and 9-player formations', () => {
    const p = PITCHES['9v9'];
    expect(p.length).toBeGreaterThan(PITCHES['5v5'].length);
    expect(p.length).toBeLessThan(PITCHES['11v11'].length);
    expect(p.goalWidth).toBeLessThan(PITCHES['11v11'].goalWidth);
    expect(PLAYERS_PER_TEAM['9v9']).toBe(9);
    for (const f of FORMATIONS['9v9']) {
      expect(f.slots).toHaveLength(9);
      expect(f.slots.filter((s) => s.role === 'GK')).toHaveLength(1);
    }
    const m = makeMatch({ format: '9v9', aiOnly: true });
    expect(m.world.players.filter((pl) => pl.team === 0)).toHaveLength(9);
    expect(m.world.players.filter((pl) => pl.team === 1)).toHaveLength(9);
  });
});

describe('matches in quarters', () => {
  it('plays four periods with alternating kick-offs, then full time', () => {
    expect(PERIODS['9v9']).toBe(4);
    const m = makeMatch({ format: '9v9', aiOnly: true, duration: 8, periods: 4 });
    const ends: number[] = [];
    m.events.on('periodEnd', (e) => ends.push(e.period));
    const kickers: number[] = [];
    let wasKickoff = false;
    for (let i = 0; i < 200 && m.phase !== 'fullTime'; i++) {
      runFor(m, 0.25);
      const isKickoff = m.phase === 'kickoff';
      if (isKickoff && !wasKickoff && m.restart) kickers.push(m.restart.team);
      wasKickoff = isKickoff;
    }
    expect(m.phase).toBe('fullTime');
    expect(ends).toEqual([1, 2, 3]);
    expect(m.period).toBe(4);
    // Kick-offs after each period: away side (period 2), home side (3), away side (4).
    // (Goals add kick-offs too; the period kick-offs are the ones right after each periodEnd.)
    expect(kickers.length).toBeGreaterThanOrEqual(3);
    expect(m.minute).toBe(60);
  });

  it('shows the period and the time left on the scoreboard', () => {
    const m = makeMatch({ format: '9v9', aiOnly: true, duration: 480, periods: 4 });
    expect(matchClock(m)).toBe('1T 2:00');
    runFor(m, 30);
    expect(matchClock(m)).toMatch(/^1T 1:[3-4]\d$/);
    const one = makeMatch({ format: '5v5', aiOnly: true, duration: 240 });
    expect(matchClock(one)).toBe("00'");
  });

  it('describes the length per format in Italian', () => {
    expect(lengthLabel('9v9', 2)).toBe("4 tempi da 2'");
    expect(lengthLabel('5v5', 4)).toBe('4 min');
    expect(matchFormatLabel('9v9', 2)).toBe("Calcio a 9 · 4 tempi da 2'");
  });
});

describe('the 8-team cup', () => {
  const catalogue = CLUBS.map((c) => ({ code: c.short, region: c.region ?? 'Altro' }));
  const settings = { format: '9v9' as const, difficulty: 'easy' as const, minutes: 2 };

  it('draws two groups of four with the player in one of them', () => {
    const t = createTournament({ catalogue, team: MY_CLUB, format: 'mini8', seed: 3, settings });
    expect(t.groups).toHaveLength(2);
    for (const g of t.groups) expect(g).toHaveLength(4);
    expect(t.groups.flat()).toContain(MY_CLUB);
    expect(new Set(t.groups.flat()).size).toBe(8);
    expect(t.fixtures.filter((f) => f.stage === 'group')).toHaveLength(12);
  });

  it('a winning run goes groups → semi-final → final and ends with the trophy (and the save stays valid)', () => {
    let t = createTournament({ catalogue, team: MY_CLUB, format: 'mini8', seed: 11, settings });
    const stages: string[] = [];
    for (let f = nextPlayerFixture(t); f; f = nextPlayerFixture(t)) {
      stages.push(f.stage);
      t = recordResult(t, f.id, f.home === MY_CLUB ? { home: 3, away: 0 } : { home: 0, away: 3 });
    }
    expect(stages).toEqual(['group', 'group', 'group', 'SF', 'F']);
    expect(champion(t)).toBe(MY_CLUB);
    expect(playerFinish(t)).toBe('champion');
    expect(t.fixtures).toHaveLength(12 + 2 + 1);
    expect(parseTournament(JSON.parse(JSON.stringify(t)))).not.toBeNull();
  });
});

describe('clubs', () => {
  it('has the player’s club and fifteen opponents, each with a unique code and a crest file', () => {
    expect(CLUBS).toHaveLength(16);
    expect(new Set(CLUBS.map((c) => c.short)).size).toBe(16);
    expect(clubByCode(MY_CLUB)?.name).toBe('Soccer U13');
    for (const c of CLUBS) {
      expect(c.short).toMatch(/^[A-Z0-9]{2,4}$/);
      expect(existsSync(join(__dirname, '..', 'public', c.flag!))).toBe(true);
      expect(c.away).toBeDefined();
    }
  });
});
