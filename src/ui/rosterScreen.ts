/*
 * Copyright (c) 2026 Christopher Guindon and others
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import type { Role } from '../sim/config';
import {
  CREATION_POINTS,
  ROLES,
  ROLE_NAME,
  ROLE_SHORT,
  STARTERS,
  STATS,
  STAT_BASE,
  STAT_MAX,
  baseStats,
  distributePoints,
  overall,
  pointsLeft,
  type RosterPlayer,
  type StatKey,
} from '../sim/roster';
import { Rng } from '../core/rng';

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * "La mia rosa": the player's 13 players. Pick one on the left; on the right change their name, number,
 * role, whether they start, and spread their ability points. Pure HTML builders and edits, so they can
 * be tested without a browser; src/ui/ui.ts mounts the screen and saves after every change.
 */

const ROLE_ORDER: Record<Role, number> = { GK: 0, DEF: 1, MID: 2, FWD: 3 };

/** Starters first, then by role and shirt number. */
export function sortedRoster(roster: readonly RosterPlayer[]): RosterPlayer[] {
  return [...roster].sort((a, b) => Number(b.starter) - Number(a.starter) || ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.number - b.number);
}

export function startersCount(roster: readonly RosterPlayer[]): number {
  return roster.filter((p) => p.starter).length;
}

/** Average overall rating of the starters in their own roles. */
export function teamRating(roster: readonly RosterPlayer[]): number {
  const xi = roster.filter((p) => p.starter);
  if (!xi.length) return 0;
  return Math.round(xi.reduce((s, p) => s + overall(p.role, p.stats), 0) / xi.length);
}

export type RosterEdit =
  | { kind: 'stat'; id: string; key: StatKey; delta: 1 | -1 | 5 | -5 }
  | { kind: 'role'; id: string; role: Role }
  | { kind: 'starter'; id: string }
  | { kind: 'name'; id: string; name: string }
  | { kind: 'number'; id: string; number: number }
  | { kind: 'auto'; id: string; seed: number }
  | { kind: 'clear'; id: string };

/**
 * Apply one change. Returns a message when it can't be done (and leaves the roster as it was), or null.
 * Ability points never go below the base, above the maximum or past the player's budget.
 */
export function applyRosterEdit(roster: RosterPlayer[], e: RosterEdit): string | null {
  const p = roster.find((x) => x.id === e.id);
  if (!p) return 'Giocatore non trovato.';
  switch (e.kind) {
    case 'stat': {
      const left = pointsLeft(p.stats);
      let d: number = e.delta;
      if (d > 0) d = Math.min(d, left, STAT_MAX - p.stats[e.key]);
      else d = Math.max(d, STAT_BASE - p.stats[e.key]);
      if (d === 0) return e.delta > 0 ? (left <= 0 ? 'Punti finiti: togline da un’altra abilità.' : `${STAT_MAX} è il massimo.`) : null;
      p.stats[e.key] += d;
      return null;
    }
    case 'role':
      p.role = e.role;
      return null;
    case 'starter':
      if (!p.starter && startersCount(roster) >= STARTERS) return `I titolari sono già ${STARTERS}: prima togline uno.`;
      p.starter = !p.starter;
      return null;
    case 'name': {
      const name = e.name.replace(/\s+/g, ' ').trim().slice(0, 24);
      if (!name) return 'Il nome non può essere vuoto.';
      p.name = name;
      return null;
    }
    case 'number': {
      const n = Math.round(e.number);
      if (!Number.isFinite(n) || n < 1 || n > 99) return 'Il numero va da 1 a 99.';
      if (roster.some((x) => x !== p && x.number === n)) return `Il numero ${n} ce l’ha già un compagno.`;
      p.number = n;
      return null;
    }
    case 'auto':
      p.stats = distributePoints(baseStats(), p.role, CREATION_POINTS, new Rng(e.seed));
      return null;
    case 'clear':
      p.stats = baseStats();
      return null;
  }
}

function statRow(p: RosterPlayer, key: StatKey, name: string, help: string): string {
  const v = p.stats[key];
  const pct = Math.round(((v - STAT_BASE) / (STAT_MAX - STAT_BASE)) * 100);
  return `<div class="stat-row" title="${escapeHtml(help)}">
    <span class="stat-name">${escapeHtml(name)}<small>${escapeHtml(help)}</small></span>
    <button class="btn small stat-btn" data-action="rosterStat" data-k="${key}" data-d="-1" aria-label="Togli un punto a ${escapeHtml(name)}">−</button>
    <span class="stat-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
    <b class="stat-val">${v}</b>
    <button class="btn small stat-btn" data-action="rosterStat" data-k="${key}" data-d="1" aria-label="Aggiungi un punto a ${escapeHtml(name)}">+</button>
  </div>`;
}

/** The whole screen. `note` is a short message about the last change (or null). */
export function rosterHtml(roster: readonly RosterPlayer[], selectedId: string, note: string | null, confirmNew: boolean): string {
  const list = sortedRoster(roster);
  const sel = roster.find((p) => p.id === selectedId) ?? list[0];
  const rows = list
    .map(
      (
        p,
      ) => `<button class="roster-row${p.id === sel.id ? ' sel' : ''}${p.starter ? '' : ' on-bench'}" data-action="rosterSel" data-id="${p.id}" aria-pressed="${p.id === sel.id}">
        <span class="rnum">${p.number}</span><span class="rname">${escapeHtml(p.name)}</span><span class="chip role-${p.role}">${ROLE_SHORT[p.role]}</span><span class="ovr">${overall(p.role, p.stats)}</span>
      </button>`,
    )
    .join('');
  const left = pointsLeft(sel.stats);
  const n = startersCount(roster);
  const firstBench = list.findIndex((p) => !p.starter);
  const listHtml = firstBench > 0 ? rows.replace(/<button class="roster-row[^"]*on-bench/, (m) => `<div class="roster-sep">Panchina</div>${m}`) : rows;
  return `<div class="screen dim roster-screen"><div class="panel">
    <div class="roster-head">
      <h2>La mia rosa</h2>
      <span class="desc">Titolari ${n} su ${STARTERS} · valore medio ${teamRating(roster)}</span>
    </div>
    <div class="roster-body">
      <div class="roster-list" role="list"><div class="roster-sep">Titolari</div>${listHtml}</div>
      <div class="roster-detail">
        <div class="field-row">
          <label>Nome <input type="text" maxlength="24" data-field="name" value="${escapeHtml(sel.name)}" autocomplete="off"></label>
          <label class="num">N° <input type="number" min="1" max="99" data-field="number" value="${sel.number}"></label>
          <span class="ovr big" title="Valore nel suo ruolo">${overall(sel.role, sel.stats)}</span>
        </div>
        <div class="role-pick" role="group" aria-label="Ruolo">
          ${ROLES.map((r) => `<button class="btn small${sel.role === r ? ' primary' : ''}" data-action="rosterRole" data-v="${r}" aria-pressed="${sel.role === r}">${ROLE_NAME[r]}</button>`).join('')}
        </div>
        <div class="roster-starter">
          <button class="btn small${sel.starter ? ' primary' : ''}" data-action="rosterStarter">${sel.starter ? 'Titolare ✓' : 'In panchina'}</button>
          <span class="points${left === 0 ? ' done' : ''}">Punti da distribuire: <b>${left}</b> su ${CREATION_POINTS}</span>
        </div>
        <div class="stats">${STATS.map((s) => statRow(sel, s.key, s.name, s.help)).join('')}</div>
        ${note ? `<p class="roster-note" role="status">${escapeHtml(note)}</p>` : ''}
        <div class="row roster-tools">
          <button class="btn small" data-action="rosterAuto">Distribuisci in automatico</button>
          <button class="btn small" data-action="rosterClear">Azzera punti</button>
        </div>
      </div>
    </div>
    <p class="desc">Le abilità contano davvero in partita: più velocità corre di più, più tiro calcia più forte e preciso, più passaggio sbaglia meno, più dribbling resiste ai contrasti, più difesa vince i contrasti e intercetta, più parata rende il portiere più reattivo. In campo vanno i titolari, ognuno nel ruolo più adatto.</p>
    <div class="row end roster-foot">
      <button class="btn${confirmNew ? ' danger' : ''}" data-action="rosterNew">${confirmNew ? 'Sicuro? Sostituisce tutti i giocatori' : 'Nuova rosa casuale'}</button>
      <button class="btn primary" data-action="back">Fatto</button>
    </div>
  </div></div>`;
}
