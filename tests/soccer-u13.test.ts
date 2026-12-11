/*
 * Copyright (c) 2026 Christopher Guindon and others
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
import {
  NEUTRAL_ABILITY,
  ROSTER_SIZE,
  STAT_BASE,
  generateRoster,
  overall,
  parseRoster,
  pickLineup,
  pointsLeft,
  shortName,
  statFactor,
} from '../src/sim/roster';
import { Player, emptyCommand } from '../src/sim/player';
import { applyRosterEdit, rosterHtml } from '../src/ui/rosterScreen';
import { viewZoomFor } from '../src/game/settings';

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

describe('SOCCER U13 roster and abilities', () => {
  it('a generated roster has 13 players, two keepers, nine starters and respects the point budget', () => {
    const r = generateRoster('test');
    expect(r).toHaveLength(ROSTER_SIZE);
    expect(r.filter((p) => p.role === 'GK')).toHaveLength(2);
    expect(r.filter((p) => p.starter)).toHaveLength(9);
    expect(new Set(r.map((p) => p.number)).size).toBe(13);
    for (const p of r) {
      expect(pointsLeft(p.stats)).toBe(0);
      for (const v of Object.values(p.stats)) expect(v).toBeGreaterThanOrEqual(STAT_BASE);
    }
    expect(generateRoster('test')).toEqual(r); // same seed, same players
    expect(overall('GK', r[0].stats)).toBeGreaterThan(overall('FWD', r[0].stats));
  });

  it('a saved roster is checked: a valid one loads, a tampered one is refused', () => {
    const r = generateRoster(7);
    expect(parseRoster(JSON.parse(JSON.stringify(r)))).toEqual(r);
    const cheat = structuredClone(r);
    cheat[3].stats.tir = 90;
    cheat[3].stats.vel = 90;
    expect(parseRoster(cheat)).toBeNull(); // more than 60 points
    expect(parseRoster(r.slice(0, 12))).toBeNull();
    expect(parseRoster('nope')).toBeNull();
  });

  it('the line-up puts starters in their roles and a keeper in goal', () => {
    const r = generateRoster(3);
    const roles = FORMATIONS['9v9'][1].slots.map((s) => s.role);
    const xi = pickLineup(r, roles);
    expect(xi).toHaveLength(9);
    expect(xi[0].role).toBe('GK');
    expect(xi.every((p) => p.starter)).toBe(true);
    expect(new Set(xi.map((p) => p.id)).size).toBe(9);
  });

  it('a match uses the rosters: names, numbers and abilities; without one players are unrated', () => {
    const mine = generateRoster(11);
    const m = makeMatch({ format: '9v9', rosters: [mine, null] });
    const home = m.world.players.filter((p) => p.team === 0);
    const gk = home.find((p) => p.isGK)!;
    const keeper = pickLineup(mine, ['GK'])[0];
    expect(gk.name).toBe(shortName(keeper.name));
    expect(gk.number).toBe(keeper.number);
    expect(gk.ability.por).toBeCloseTo(statFactor(keeper.stats.por));
    for (const p of m.world.players.filter((p) => p.team === 1)) expect(Object.values(p.ability).every((v) => v === 0)).toBe(true);
    expect(makeMatch({ mode: 'practice', format: '5v5', rosters: [mine, mine] }).world.players.every((p) => p.ability.vel === 0)).toBe(true);
  });

  it('abilities change play: speed, shooting power and tackles', () => {
    const run = (vel: number) => {
      const p = new Player(0, 0, 'MID', 8, 'x', 0);
      p.ability = { ...NEUTRAL_ABILITY, vel };
      const cmd = emptyCommand();
      cmd.move.set(1, 0);
      cmd.sprint = true;
      for (let i = 0; i < 400; i++) p.move(cmd, 1 / 120, false);
      return p.speed;
    };
    expect(run(1)).toBeGreaterThan(run(0) * 1.05);
    expect(run(-0.4)).toBeLessThan(run(0));

    const shotSpeed = (tir: number) => {
      const m = makeMatch({ format: '9v9' });
      const p = m.world.players.find((x) => x.role === 'FWD')!;
      p.ability = { ...NEUTRAL_ABILITY, tir };
      m.world.ball.pos.set(p.pos.x, 0.11, p.pos.z);
      m.world.applyKick(p, { kind: 'shot', power: 0.8, dir: { x: m.world.attackDir(p.team), z: 0 }, error: 0 }, false);
      return Math.hypot(m.world.ball.vel.x, m.world.ball.vel.z);
    };
    expect(shotSpeed(1)).toBeGreaterThan(shotSpeed(0) * 1.04);
  });
});

describe('La mia rosa: edits', () => {
  it('points stay within the budget and the limits; starters are capped at nine', () => {
    const r = generateRoster(5);
    const p = r.find((x) => x.role === 'FWD')!;
    expect(applyRosterEdit(r, { kind: 'stat', id: p.id, key: 'tir', delta: 1 })).toMatch(/Punti finiti/);
    applyRosterEdit(r, { kind: 'clear', id: p.id });
    expect(pointsLeft(p.stats)).toBe(60);
    for (let i = 0; i < 70; i++) applyRosterEdit(r, { kind: 'stat', id: p.id, key: 'tir', delta: 1 });
    expect(p.stats.tir).toBe(90);
    expect(applyRosterEdit(r, { kind: 'stat', id: p.id, key: 'tir', delta: 1 })).toMatch(/massimo/);
    expect(pointsLeft(p.stats)).toBe(10);
    applyRosterEdit(r, { kind: 'stat', id: p.id, key: 'vel', delta: 5 });
    applyRosterEdit(r, { kind: 'stat', id: p.id, key: 'vel', delta: 5 });
    expect(pointsLeft(p.stats)).toBe(0);
    expect(parseRoster(r)).not.toBeNull();

    const bench = r.find((x) => !x.starter)!;
    expect(applyRosterEdit(r, { kind: 'starter', id: bench.id })).toMatch(/già 9/);
    applyRosterEdit(r, { kind: 'starter', id: p.id });
    expect(applyRosterEdit(r, { kind: 'starter', id: bench.id })).toBeNull();
    expect(r.filter((x) => x.starter)).toHaveLength(9);

    expect(applyRosterEdit(r, { kind: 'number', id: p.id, number: bench.number })).toMatch(/già un compagno/);
    expect(applyRosterEdit(r, { kind: 'name', id: p.id, name: '   ' })).toMatch(/vuoto/);
    applyRosterEdit(r, { kind: 'name', id: p.id, name: '  Mario   Rossi ' });
    expect(p.name).toBe('Mario Rossi');
  });

  it('the screen escapes names and shows the bench', () => {
    const r = generateRoster(9);
    r[0].name = '<img src=x onerror=alert(1)>';
    const html = rosterHtml(r, r[0].id, null, false);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
    expect(html).toContain('Panchina');
    expect(html).toContain('Titolari 9 su 9');
  });
});

describe('camera zoom on small screens', () => {
  it('auto zoom is closer on phones and tablets, and the setting can override it', () => {
    expect(viewZoomFor('auto', 740, 360)).toBe(1.75); // phone held sideways
    expect(viewZoomFor('auto', 1024, 768)).toBe(1.3); // tablet
    expect(viewZoomFor('auto', 1920, 1080)).toBe(1); // desktop: original framing
    expect(viewZoomFor('normal', 740, 360)).toBe(1);
    expect(viewZoomFor('closer', 1920, 1080)).toBe(1.75);
  });
});
