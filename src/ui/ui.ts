/*
 * Copyright (c) 2026 Christopher Guindon
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

import { BRAND } from '../brand';
import { SQUAD_LABELS, SquadMix } from '../render/characters/squad';
import { ACHIEVEMENTS } from '../game/achievements';
import type { PlayerProgress } from '../game/progress';
import type { CupRecord } from '../game/tournament/record';
import type { SiteConfig } from '../game/siteConfig';
import { champion, nextPlayerFixture, type CupFormat } from '../game/tournament/cup';
import { cupFinishedHtml, cupHubHtml, cupSetupHtml, fixtureLabel } from './cupScreen';
import { applyRosterEdit, rosterHtml, sortedRoster, type RosterEdit } from './rosterScreen';
import { loadMyRoster, saveMyRoster } from '../game/myRoster';
import { generateRoster, type RosterPlayer, type StatKey } from '../sim/roster';
import { MAX_IMPORT_BYTES, applySaveFile, exportSaveData, readSaveFile, resetAllData, resetProgress, type SaveFile } from '../game/saveData';
import { download, stamp } from '../game/diagnostics';
import { TeamIdentity } from '../sim/teams';
import { nationByCode } from '../sim/nations';
import { CLUBS, CLUB_REGIONS, clubByCode } from '../sim/clubs';
import { DIFFICULTY_LABEL, FORMAT_LABEL, lengthLabel, matchFormatLabel } from './labels';
import { resolveKits } from '../render/matchView';
import { Difficulty, GameMode, MatchFormat } from '../sim/config';
import { Match, TeamStats } from '../sim/match';
import {
  KEY_ACTION_HELP,
  KEY_ACTION_LABELS,
  KeyAction,
  Settings,
  bindingConflicts,
  keyLabel,
  loadKeyboardLayout,
  DEFAULT_BINDINGS,
  DEFAULT_KBM_BINDINGS,
  DEFAULT_PAD_BINDINGS,
  PAD_ACTION_LABELS,
  PAD_BUTTON_LABELS,
  PAD_BUTTON_LABELS_PS,
  PadAction,
  activeBindings,
  ControlScheme,
} from '../game/settings';

/**
 * What the UI may ask of the game (implemented by `Game`). Keeping the UI behind this small interface
 * means menus never reach into the simulation or renderer directly.
 */
export interface UIHost {
  settings: Settings;
  startMatch(mode: GameMode): void;
  startTutorial(): void;
  tutorialAction(a: 'retry' | 'skip' | 'restart' | 'exit'): void;
  resume(): void;
  restart(): void;
  quitToMenu(): void;
  applySettings(changed: keyof Settings | 'all'): void;
  captureKey(cb: (code: string) => void, mouse?: boolean): void;
  capturePadButton(cb: (button: number) => void): void;
  cancelCapture(): void;
  click(): void;
  gamepadName(): string | null;
  /** Current adaptive graphics state, for the settings screen. */
  graphicsStatus?(): string;
  /** The player's local record, for the Records screen. */
  readonly progress: PlayerProgress;
  /** Saved data was imported or reset: reload so every part of the game starts from it. */
  reloadSavedData(): void;
  /** Presentation extras from the hosting site (creator portrait), if it provides any. */
  readonly siteConfig: SiteConfig;
  /** The XI Nations Cup record (the cup in progress and past cups). */
  readonly cup: CupRecord;
  /** Start a new cup with the player's chosen team and match settings. */
  startCup(format: CupFormat): void;
  /** Play the player's next cup match. */
  playCupMatch(): void;
  /** Abandon the cup in progress (or clear a finished one). */
  abandonCup(): void;
}

/** Everything the in-match HUD shows, gathered by the game once per frame. */
export interface HudData {
  teams: [TeamIdentity, TeamIdentity];
  colors: [string, string];
  score: [number, number];
  clock: string;
  player: { name: string; role: string; stamina: number } | null;
  power: { label: string; value: number } | null;
  hint: string | null;
  fps: number | null;
  pens: Array<{ team: 0 | 1; scored: boolean }> | null;
  replay: boolean;
}

/** Positions for the minimap, in pitch metres. */
export interface MinimapData {
  length: number;
  width: number;
  players: Array<{ x: number; z: number; team: 0 | 1; human: boolean; gk: boolean }>;
  ball: { x: number; z: number };
  colors: [string, string];
}

type Screen =
  | 'loading'
  | 'menu'
  | 'setup'
  | 'settings'
  | 'howto'
  | 'about'
  | 'chooser'
  | 'pause'
  | 'fulltime'
  | 'tutorialOffer'
  | 'records'
  | 'cup'
  | 'roster'
  | 'error'
  | 'none';

const el = <T extends HTMLElement = HTMLElement>(html: string): T => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as T;
};

const DIFF_DESC: Record<Difficulty, string> = {
  beginner: 'Prima volta con un gioco di calcio? Avversari tranquilli e tanto spazio per imparare.',
  easy: 'Avversari che ti lasciano tempo con la palla.',
  medium: 'Partite equilibrate e combattute.',
  hard: 'Pressing, marcature strette e tiri precisi.',
};
const FORMAT_DESC: Record<MatchFormat, string> = {
  '3v3': 'Azione veloce su un campo piccolo, tanti gol. Regole semplificate: niente fuorigioco né cartellini.',
  '5v5': 'Tattica, spazio e velocità. Regole semplificate: niente fuorigioco né cartellini.',
  '9v9': 'Il calcio a 9 delle giovanili: campo ridotto, porte piccole, 4 tempi. Regole semplificate: niente fuorigioco né cartellini.',
  '11v11': 'Campo regolamentare e squadre complete, regole standard: fuorigioco, cartellini e assistenti.',
};

/** DOM-based user interface. Kept framework-free: the UI is small and this keeps the bundle lean. */
export class UI {
  readonly root: HTMLElement;
  private screens = new Map<Screen, HTMLElement>();
  private current: Screen = 'none';
  private previous: Screen = 'menu';
  private hudEl: HTMLElement;
  private bannerEl: HTMLElement;
  /** Screen-reader announcements of match events and referee decisions (visually hidden). */
  private liveEl: HTMLElement;
  private bannerTimer = 0;
  private tutorialEl: HTMLElement;
  private playerLabelEl: HTMLElement;
  private playerLabelText = '';
  private toastEl: HTMLElement | null = null;
  private minimapCanvas: HTMLCanvasElement;
  private settingsTab: 'game' | 'graphics' | 'audio' | 'controls' | 'data' = 'game';
  /** Saved-data tab: a pending destructive action awaiting confirmation, a checked import, and a message. */
  private dataConfirm: 'progress' | 'all' | null = null;
  private pendingImport: { file: SaveFile; summary: string } | null = null;
  private dataMessage: { text: string; error: boolean } | null = null;
  private lastScore = '';
  private hudRefs: Record<string, HTMLElement> = {};
  private pauseFrom: 'match' | null = null;

  constructor(
    container: HTMLElement,
    private host: UIHost,
  ) {
    this.root = container;
    this.hudEl = el(`<div class="hud" hidden>
      <div class="scoreboard">
        <div class="team"><span class="swatch" data-r="sw0"></span><img class="sb-flag" data-r="f0" alt="" hidden><span data-r="t0">HOM</span></div>
        <div class="score" data-r="score">0 <span style="opacity:.4">-</span> 0</div>
        <div class="team"><span data-r="t1">AWY</span><img class="sb-flag" data-r="f1" alt="" hidden><span class="swatch" data-r="sw1"></span></div>
        <div class="clock" data-r="clock">00'</div>
      </div>
      <div class="pens" data-r="pens" hidden></div>
      <div class="player-card" data-r="card"><div class="prole" data-r="prole"></div><div class="pname" data-r="pname"></div><div class="stamina"><div data-r="stam"></div></div></div>
      <div class="power" data-r="power" hidden><div class="label" data-r="plabel">Potenza</div><div class="bar"><div data-r="pbar"></div></div></div>
      <div class="minimap" data-r="mini"><canvas width="200" height="128"></canvas></div>
      <div class="hud-hint" data-r="hint" hidden></div>
      <div class="letterbox" data-r="letterbox"><i></i><i></i></div>
      <div class="replay-tag" data-r="replay" hidden>REPLAY</div>
      <div class="replay-skip" data-r="skip" hidden>Premi un tasto per saltare</div>
      <div class="fps" data-r="fps" hidden></div>
    </div>`);
    this.hudEl.querySelectorAll<HTMLElement>('[data-r]').forEach((n) => {
      this.hudRefs[n.dataset.r!] = n;
    });
    this.minimapCanvas = this.hudEl.querySelector('canvas')!;
    this.bannerEl = el('<div class="banner" hidden></div>');
    this.liveEl = el('<div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>');
    document.body.append(this.liveEl);
    // role="status": instructions and recovery notes ("The ball is over there…") are read out as they change.
    this.tutorialEl = el('<div class="tutorial" role="status" aria-live="polite" hidden></div>');
    this.root.append(this.hudEl, this.bannerEl, this.tutorialEl);
    // The controlled player's name, floating above them. Decorative for screen readers: the HUD already
    // names the controlled player in text.
    this.playerLabelEl = el('<div class="player-label" aria-hidden="true" hidden></div>');
    this.root.append(this.playerLabelEl);
    // The tutorial card isn't a mounted screen, so it needs its own click handling: without this its
    // Retry / Skip / Restart / Exit buttons did nothing (only the pause-menu copies worked), which left
    // players with no visible way out of a lesson they couldn't finish.
    this.tutorialEl.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (b) {
        this.host.click();
        this.handleAction(b.dataset.action!, b);
      }
    });
    this.buildLoading();
    loadKeyboardLayout(() => {
      if (this.current === 'settings') this.showSettings();
    });
  }

  // ---------------------------------------------------------------------------
  // Screen management
  // ---------------------------------------------------------------------------

  private setScreen(s: Screen): void {
    if (this.current !== s && this.current !== 'none') this.previous = this.current;
    this.current = s;
    for (const [k, node] of this.screens) node.hidden = k !== s;
    if (s !== 'none') {
      const node = this.screens.get(s);
      const first = node?.querySelector<HTMLElement>('button.primary, button');
      first?.focus({ preventScroll: true });
    }
  }

  get screen(): Screen {
    return this.current;
  }

  private mount(s: Screen, node: HTMLElement): void {
    this.screens.get(s)?.remove();
    this.screens.set(s, node);
    node.hidden = this.current !== s;
    this.root.appendChild(node);
    node.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (b) {
        this.host.click();
        this.handleAction(b.dataset.action!, b);
      }
    });
  }

  private buildLoading(): void {
    this.mount(
      'loading',
      el(`<div class="screen loading">
      ${logoHtml(false)}
      <div class="progress"><div data-r="bar"></div></div>
      <div class="status" data-r="status">Riscaldamento…</div>
    </div>`),
    );
    this.setScreen('loading');
  }

  setLoading(progress: number, status: string): void {
    const n = this.screens.get('loading')!;
    (n.querySelector('[data-r=bar]') as HTMLElement).style.width = `${Math.round(progress * 100)}%`;
    (n.querySelector('[data-r=status]') as HTMLElement).textContent = status;
  }

  showError(message: string): void {
    this.mount(
      'error',
      el(`<div class="screen dim"><div class="panel error-box">
      <h2>Impossibile avviare il gioco</h2><p>${escapeHtml(message)}</p>
      <p style="color:var(--muted)">${escapeHtml(BRAND.name)} ha bisogno di un browser con WebGL2 (Chrome, Edge, Firefox o Safari recenti) e accelerazione hardware attiva.</p>
    </div></div>`),
    );
    this.setScreen('error');
  }

  showMenu(): void {
    const s = this.host.settings;
    if (!s.controlsChosen) {
      this.showChooser(false);
      return;
    }
    const pad = this.host.gamepadName();
    const home = teamOf(s.homeTeam),
      away = teamOf(s.awayTeam);
    const offer = s.offerNewControls
      ? `<div class="notice">Nuovi comandi da tastiera, più semplici: <b>Spazio</b> passaggio · <b>J</b> tiro · <b>K</b> filtrante · <b>L</b> pallonetto.
      <button class="btn small" data-action="newControls">Usa i nuovi comandi</button><button class="btn small ghost" data-action="keepControls">Tieni i miei</button></div>`
      : '';
    this.mount(
      'menu',
      el(`<div class="screen menu">
      ${logoHtml(true)}
      ${offer}
      <div class="match-card">
        <button class="team-pick" data-action="setup" data-side="home" title="Scegli la tua squadra">${flagImg(home)}<span class="tname">${escapeHtml(home.name)}</span><span class="tside">Tu</span></button>
        <div class="vs">VS</div>
        <button class="team-pick" data-action="setup" data-side="away" title="Scegli l'avversario">${flagImg(away)}<span class="tname">${escapeHtml(away.name)}</span><span class="tside">Computer</span></button>
      </div>
      <nav class="menu-nav">
        <button class="btn primary big" data-action="play">Amichevole<small>${matchFormatLabel(s.format, s.minutes)} · ${DIFFICULTY_LABEL[s.difficulty]}</small></button>
        ${this.cupMenuButton()}
        <div class="menu-row">
          <button class="btn" data-action="roster">La mia rosa</button>
          <button class="btn" data-action="setup">Squadre e opzioni</button>
          <button class="btn" data-action="penalties">Rigori</button>
        </div>
        <div class="menu-row">
          <button class="btn" data-action="practice">Allenamento</button>
          <button class="btn" data-action="tutorial">Tutorial</button>
          <button class="btn" data-action="records">Statistiche</button>
        </div>
        <div class="menu-row">
          <button class="btn" data-action="howto">Come si gioca</button>
          <button class="btn" data-action="settings">Impostazioni</button>
          <button class="btn" data-action="about">Info</button>
        </div>
      </nav>
      <div class="footer"><span class="pill">${pad ? 'Controller: ' + escapeHtml(pad.slice(0, 40)) : 'Tastiera · controller · touch'}</span><span class="spacer"></span>
        <span class="byline">${escapeHtml(BRAND.name)} — basato su <a href="${BRAND.basedOn.url}" target="_blank" rel="noopener noreferrer">${escapeHtml(BRAND.basedOn.name)}</a>${sourceLink(' · ')}</span></div>
    </div>`),
    );
    this.hide();
    this.setScreen('menu');
  }

  private teamSide: 'home' | 'away' = 'home';
  private teamRegion = 'Tutte';
  private teamQuery = '';

  /** Team selection: large crests, search, area filter, kit previews (with automatic away kits). */
  private showSetup(side?: 'home' | 'away'): void {
    if (side) this.teamSide = side;
    const s = this.host.settings;
    const home = teamOf(s.homeTeam),
      away = teamOf(s.awayTeam);
    const [hk, ak] = resolveKits(home, away);
    const seg = (key: string, values: Array<[string, string]>, cur: string) =>
      `<div class="seg">${values.map(([v, l]) => `<button class="btn ${v === cur ? 'on' : ''}" data-action="opt" data-key="${key}" data-v="${v}">${l}</button>`).join('')}</div>`;
    const sideCard = (t: TeamIdentity, k: ReturnType<typeof resolveKits>[0], sd: 'home' | 'away', label: string) => `
      <button class="side-card ${this.teamSide === sd ? 'active' : ''}" data-action="teamSide" data-side="${sd}">
        ${flagImg(t, 'big')}<div class="side-info"><span class="tside">${label}</span><span class="tname">${escapeHtml(t.name)}</span><span class="tcode">${t.short}${sd === 'away' && k.shirt !== t.primary ? ' · maglia da trasferta' : ''}</span></div>${kitSvg(k)}
      </button>`;
    this.mount(
      'setup',
      el(`<div class="screen dim setup"><div class="panel team-select">
      <div class="ts-head"><h2>Scegli le squadre</h2><div class="ts-sides">
        ${sideCard(home, hk, 'home', 'Tu')}<div class="vs">VS</div>${sideCard(away, ak, 'away', 'Computer')}
      </div></div>
      <div class="ts-tools">
        <span class="ts-picking">Stai scegliendo: <b>${this.teamSide === 'home' ? 'la tua squadra' : "l'avversario"}</b></span>
        <input class="ts-search interactive" type="search" placeholder="Cerca squadre…" value="${escapeHtml(this.teamQuery)}" aria-label="Cerca squadre">
        <div class="seg ts-regions">${['Tutte', ...CLUB_REGIONS].map((r) => `<button class="btn ${r === this.teamRegion ? 'on' : ''}" data-action="region" data-v="${r}">${r}</button>`).join('')}</div>
        <button class="btn" data-action="randomTeam" title="Squadra a caso">A caso</button>
      </div>
      <div class="ts-grid" role="listbox" aria-label="Squadre">${this.teamGrid()}</div>
      <div class="ts-options">
        <div class="option-row"><label>Difficoltà</label><div>${seg(
          'difficulty',
          (Object.keys(DIFFICULTY_LABEL) as Difficulty[]).map((d) => [d, DIFFICULTY_LABEL[d]]),
          s.difficulty,
        )}<div class="desc">${DIFF_DESC[s.difficulty]}</div></div></div>
        <div class="option-row"><label>Giocatori</label><div>${seg(
          'format',
          [
            ['9v9', 'Calcio a 9'],
            ['3v3', '3 contro 3'],
            ['5v5', '5 contro 5'],
            ['11v11', '11 contro 11'],
          ],
          s.format,
        )}<div class="desc">${FORMAT_DESC[s.format]}</div></div></div>
        <div class="option-row"><label>Squadre</label><div>${seg(
          'squad',
          (Object.keys(SQUAD_LABELS) as SquadMix[]).map((k) => [k, SQUAD_LABELS[k]]),
          s.squad,
        )}<div class="desc">Ragazze, ragazzi o squadre miste. Tutti hanno le stesse abilità: l'aspetto non cambia mai come si gioca.</div></div></div>
        <div class="option-row"><label>Durata</label><div>${seg(
          'minutes',
          ['2', '3', '4', '6', '8'].map((m) => [m, lengthLabel(s.format, Number(m))]),
          String(s.minutes),
        )}</div></div>
        <div class="option-row"><label>Orario</label><div>${seg(
          'timeOfDay',
          [
            ['night', 'Sera'],
            ['dusk', 'Tramonto'],
            ['day', 'Giorno'],
          ],
          s.timeOfDay,
        )}</div></div>
      </div>
      <div class="row end" style="margin-top:14px"><button class="btn" data-action="back">Indietro</button><button class="btn" data-action="penalties">Rigori</button><button class="btn primary" data-action="play">Calcio d'inizio</button></div>
    </div></div>`),
    );
    const input = this.screens.get('setup')!.querySelector<HTMLInputElement>('.ts-search')!;
    input.addEventListener('input', () => {
      this.teamQuery = input.value;
      this.screens.get('setup')!.querySelector('.ts-grid')!.innerHTML = this.teamGrid();
    });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    this.setScreen('setup');
  }

  private teamGrid(): string {
    const s = this.host.settings;
    const q = this.teamQuery.trim().toLowerCase();
    const list = CLUBS.filter(
      (n) => (this.teamRegion === 'Tutte' || n.region === this.teamRegion) && (!q || n.name.toLowerCase().includes(q) || n.short.toLowerCase().includes(q)),
    );
    if (!list.length) return '<div class="ts-empty">Nessuna squadra trovata.</div>';
    const picked = this.teamSide === 'home' ? s.homeTeam : s.awayTeam;
    return list
      .map(
        (
          n,
        ) => `<button class="team-tile ${n.short === picked ? 'on' : ''} ${n.short === (this.teamSide === 'home' ? s.awayTeam : s.homeTeam) ? 'other' : ''}" data-action="pickTeam" data-code="${n.short}" role="option" aria-selected="${n.short === picked}">
      ${flagImg(n)}<span class="tile-name">${escapeHtml(n.name)}</span><span class="tile-kit"><i style="background:${n.primary}"></i><i style="background:${n.secondary}"></i><i style="background:${n.shorts}"></i></span></button>`,
      )
      .join('');
  }

  /** About / credits: the project story, attribution, licences. */
  private showAbout(): void {
    const base = import.meta.env?.BASE_URL ?? './';
    // A creator portrait appears only when the hosting site provides one (site-config.json); the game
    // itself shows the creator's initials.
    const portrait = this.host.siteConfig.creatorPortrait;
    const initials = BRAND.logoLines[1];
    const picture = portrait
      ? `<img src="${escapeHtml(base + portrait.src)}" alt="${escapeHtml(portrait.alt)}">`
      : `<div class="portrait-fallback" role="img" aria-label="${escapeHtml(BRAND.maintainer)}">${escapeHtml(initials)}</div>`;
    this.mount(
      'about',
      el(`<div class="screen dim about"><div class="panel about-panel">
      <h2>Info su ${escapeHtml(BRAND.name)}</h2>
      <div class="about-grid">
        <div class="portrait">${picture}</div>
        <div>
          <p>${escapeHtml(BRAND.name)} è un gioco di calcio a 9 per le giovanili: guidi la tua squadra under 13 in un torneo a gironi, con semifinali e finale. Si gioca nel browser, gratis, senza account.</p>
          <p>È basato su <a href="${escapeHtml(BRAND.basedOn.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(BRAND.basedOn.name)}</a> di ${escapeHtml(BRAND.basedOn.author)}, un gioco di calcio 3D open source, adattato al calcio a 9, ai 4 tempi e al torneo U13. Gran parte del codice è scritto con l'aiuto dell'intelligenza artificiale: se trovi un errore, segnalalo.</p>
          <p class="byline-big">A cura di <a href="${escapeHtml(BRAND.maintainerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(BRAND.maintainer)}</a>${sourceLink(' · ')}</p>
        </div>
      </div>
      <details class="credits"><summary>Crediti e licenze</summary>
        <p>Gioco originale: ${escapeHtml(BRAND.basedOn.name)} di ${escapeHtml(BRAND.basedOn.author)} (EPL-2.0). Personaggi e animazioni 3D: Quaternius (CC0). Erba: ambientCG (CC0). Suoni del pubblico e della partita: autori di Freesound (CC0). Bandiere: flag-icons (MIT). Carattere: Inter (SIL OFL). Motore: three.js (MIT). Squadre, maglie, stemmi, nomi e sponsor sono inventati: nessuno stemma, maglia o giocatore reale.</p>
        <p>${escapeHtml(BRAND.name)} è open source con licenza <a href="https://www.eclipse.org/legal/epl-2.0/" target="_blank" rel="noopener noreferrer">Eclipse Public License 2.0</a>. Non è collegato alla Eclipse Foundation né all'autore del gioco originale. <a href="${base}NOTICE.txt" target="_blank" rel="noopener">Licenze e avvisi</a>. ${typeof __REPO_URL__ === 'string' && __REPO_URL__ ? `<a href="${__REPO_URL__}" target="_blank" rel="noopener noreferrer">Codice sorgente su GitHub</a>.` : ''}${portrait?.note ? ` ${escapeHtml(portrait.note)}` : ''}</p>
        <p class="version">Versione ${typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'}</p>
      </details>
      <div class="row end" style="margin-top:16px"><button class="btn primary" data-action="back">Indietro</button></div>
    </div></div>`),
    );
    // A portrait that fails to load falls back to the initials. (Listener, not an inline onerror
    // attribute: the Content-Security-Policy forbids inline handlers.)
    const img = this.screens.get('about')!.querySelector<HTMLImageElement>('.portrait img');
    img?.addEventListener('error', () => {
      const d = document.createElement('div');
      d.className = 'portrait-fallback';
      d.textContent = initials;
      d.setAttribute('role', 'img');
      d.setAttribute('aria-label', BRAND.maintainer);
      img.replaceWith(d);
    });
    this.setScreen('about');
  }

  private showSettings(): void {
    const s = this.host.settings;
    const tab = this.settingsTab;
    const toggle = (key: keyof Settings, label: string, hint = '') =>
      `<div class="setting"><div>${label}${hint ? `<span class="hint">${hint}</span>` : ''}</div><div class="switch interactive ${s[key] ? 'on' : ''}" role="switch" tabindex="0" aria-checked="${!!s[key]}" data-action="toggle" data-key="${key}"></div></div>`;
    const seg = (key: keyof Settings, label: string, values: Array<[string, string]>, hint = '') =>
      `<div class="setting"><div>${label}${hint ? `<span class="hint">${hint}</span>` : ''}</div><div class="seg">${values.map(([v, l]) => `<button class="btn ${String(s[key]) === v ? 'on' : ''}" data-action="set" data-key="${key}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
    const range = (key: keyof Settings, label: string) =>
      `<div class="setting"><div>${label}</div><input type="range" min="0" max="1" step="0.05" value="${s[key]}" data-range="${key}" class="interactive"></div>`;
    let body: string;
    if (tab === 'game') {
      body =
        seg(
          'camera',
          'Telecamera',
          [
            ['broadcast', 'TV'],
            ['dynamic', 'Dinamica'],
            ['tactical', 'Tattica'],
          ],
          'In partita premi C per cambiare telecamera.',
        ) +
        seg(
          'viewZoom',
          'Zoom visuale',
          [
            ['auto', 'Auto'],
            ['normal', 'Normale'],
            ['close', 'Vicina'],
            ['closer', 'Molto vicina'],
          ],
          'Quanto la telecamera si avvicina ai giocatori. Auto: più vicina su telefono e tablet.',
        ) +
        toggle('autoSwitch', 'Cambio giocatore assistito', 'Passa da solo al difensore meglio piazzato.') +
        seg(
          'replays',
          'Replay dei gol',
          [
            ['off', 'No'],
            ['best', 'I più belli'],
            ['all', 'Tutti'],
          ],
          'I replay si saltano sempre con un tasto qualsiasi.',
        ) +
        toggle('minimap', 'Mostra minimappa') +
        toggle('vibration', 'Vibrazione controller') +
        toggle('reduceMotion', 'Riduci movimento', 'Toglie le scosse e gli zoom della telecamera.') +
        seg(
          'touchControls',
          'Comandi touch',
          [
            ['auto', 'Auto'],
            ['on', 'Sì'],
            ['off', 'No'],
          ],
          'Joystick e pulsanti sullo schermo. Auto li mostra sugli schermi touch.',
        );
    } else if (tab === 'graphics') {
      const auto = s.graphicsMode === 'auto';
      const gfx: Array<[string, string]> = [
        ['auto', 'Auto'],
        ['low', 'Bassa'],
        ['medium', 'Media'],
        ['high', 'Alta'],
        ['ultra', 'Ultra'],
      ];
      const status = this.host.graphicsStatus?.() ?? '';
      body =
        `<div class="setting"><div>Qualità grafica<span class="hint">${auto ? 'Consigliata. Il gioco misura il dispositivo e regola risoluzione, effetti e fotogrammi per restare fluido.' : 'Un livello fisso. Ultra aggiunge occlusione ambientale e ombre più definite.'}${status ? `<br><span class="gfx-status">${escapeHtml(status)}</span>` : ''}</span></div><div class="seg">${gfx.map(([v, l]) => `<button class="btn ${(auto ? v === 'auto' : v === s.quality) ? 'on' : ''}" data-action="set" data-key="graphics" data-v="${v}">${l}</button>`).join('')}</div></div>` +
        seg(
          'frameRate',
          'Fotogrammi al secondo',
          [
            ['auto', 'Auto'],
            ['display', 'Max'],
            ['balanced', '60'],
            ['saver', '30'],
          ],
          'Auto: fino a circa 165 fps, abbassati solo se il dispositivo non ce la fa (mai sotto 30). Max: il più fluido, consuma di più. 60 / 30 risparmiano batteria.',
        ) +
        toggle('dynamicResolution', 'Risoluzione dinamica', "Abbassa un po' la risoluzione quando serve per restare fluido.") +
        (auto ? '' : toggle('adaptiveQuality', 'Qualità adattiva', 'Scende sotto il livello scelto se il gioco resta lento anche a risoluzione ridotta.')) +
        seg('timeOfDay', 'Orario della partita', [
          ['night', 'Sera'],
          ['dusk', 'Tramonto'],
          ['day', 'Giorno'],
        ]);
    } else if (tab === 'audio') {
      body = range('masterVolume', 'Volume generale') + range('sfxVolume', 'Effetti') + range('crowdVolume', 'Pubblico');
    } else if (tab === 'data') {
      body = this.savedDataTab();
    } else {
      const scheme = s.controlScheme;
      const kb = activeBindings(s);
      const kbm = scheme === 'keyboardMouse';
      const removable = (a: KeyAction) => kb[a].length > 1;
      const padName = this.host.gamepadName();
      const schemes: Array<[ControlScheme, string]> = [
        ['keyboard', 'Tastiera'],
        ['keyboardMouse', 'Tastiera e mouse'],
        ['controller', 'Controller'],
      ];
      if (s.controlScheme === 'touch' || TOUCH_CAPABLE()) schemes.push(['touch', 'Touch']);
      const keyRows = (Object.keys(KEY_ACTION_LABELS) as KeyAction[])
        .map(
          (a) =>
            `<div class="setting key-row"><div>${KEY_ACTION_LABELS[a]}${KEY_ACTION_HELP[a] ? `<span class="hint">${KEY_ACTION_HELP[a]}</span>` : ''}</div><div class="keys">${kb[a].map((c, i) => `<span class="kbd${removable(a) ? ' removable' : ''}" ${removable(a) ? `data-action="unbind" data-key="${a}" data-i="${i}" title="Togli questo tasto"` : ''}>${keyLabel(c)}</span>`).join('') || '<span class="kbd empty">—</span>'}<button class="btn" style="padding:4px 10px" data-action="rebind" data-key="${a}" title="Cambia il tasto principale">Cambia</button>${kb[a].length < 2 ? `<button class="btn" style="padding:4px 8px" data-action="rebindAlt" data-key="${a}" title="Aggiungi un'alternativa">+</button>` : ''}</div></div>`,
        )
        .join('');
      const padRows = (Object.keys(PAD_ACTION_LABELS) as PadAction[])
        .map(
          (a) =>
            `<div class="setting key-row"><div>${PAD_ACTION_LABELS[a]}</div><div class="keys">${s.padBindings[a].map((i) => `<span class="kbd">${padLabel(i)}</span>`).join('') || '<span class="kbd empty">—</span>'}<button class="btn" style="padding:4px 10px" data-action="rebindPad" data-key="${a}" ${padName ? '' : 'disabled title="Collega prima un controller"'}>Cambia</button></div></div>`,
        )
        .join('');
      body =
        `<div class="setting"><div>Come giochi<span class="hint">Sceglie i comandi mostrati nei suggerimenti e modificabili qui sotto. Tutti i dispositivi continuano a funzionare.</span></div><div class="seg">${schemes.map(([v, l]) => `<button class="btn ${scheme === v ? 'on' : ''}" data-action="set" data-key="controlScheme" data-v="${v}">${l}</button>`).join('')}</div></div>` +
        seg(
          'controls',
          'Stile dei comandi',
          [
            ['simple', 'Semplice'],
            ['advanced', 'Avanzato'],
          ],
          'Semplice: passaggi e tiri partono appena premi, con potenza assistita. Avanzato: tieni premuto per caricare il tiro (e il passaggio, se Passaggio è su Caricato).',
        ) +
        (s.controls === 'advanced'
          ? seg(
              'passControl',
              'Passaggio',
              [
                ['responsive', 'Alla pressione'],
                ['charged', 'Caricato'],
              ],
              'Caricato: rilascia per passare, tieni di più per un passaggio più forte.',
            )
          : '');
      if (scheme === 'controller') {
        body +=
          `<h3 class="keys-head">Pulsanti del controller</h3>` +
          (padName
            ? `<p class="pad-note">Collegato: ${escapeHtml(padName)}. Movimento: levetta sinistra o croce. Menu mette in pausa, Visualizza cambia telecamera.</p>`
            : '<p class="pad-note">Hai un controller? Collegalo e premi un pulsante qualsiasi.</p>') +
          `<div class="keys-table">${padRows}</div><div class="row end" style="margin-top:12px"><button class="btn" data-action="resetPad">Ripristina i pulsanti del controller</button></div>`;
      } else if (scheme === 'touch') {
        body +=
          seg('touchSize', 'Dimensione pulsanti', [
            ['small', 'Piccoli'],
            ['normal', 'Normali'],
            ['large', 'Grandi'],
          ]) + toggle('touchLeftHanded', 'Per mancini', 'Pulsanti a sinistra, joystick a destra.');
      } else {
        body +=
          `<h3 class="keys-head">${kbm ? 'Comandi tastiera e mouse' : 'Comandi tastiera'}</h3>` +
          (kbm
            ? `<p class="pad-note">Clicca <b>Cambia</b>, poi premi un tasto o un pulsante del mouse. I pulsanti del mouse valgono solo in campo, mai nei menu.</p>`
            : '') +
          `<div class="keys-table">${keyRows}</div><div class="row end" style="margin-top:12px"><button class="btn" data-action="resetKeys">Ripristina ${kbm ? 'tastiera e mouse' : 'tastiera'}</button></div>` +
          (kbm
            ? toggle('mouseAim', 'Mira con il mouse', 'Facoltativo: tiri e passaggi vanno verso il puntatore invece che nella direzione in cui corri.')
            : '');
      }
      body += `<div class="row" style="margin-top:14px"><button class="btn" data-action="chooser">Come vuoi giocare?…</button></div>`;
    }
    const tabBtn = (t: string, l: string) => `<button class="btn ${tab === t ? 'on' : ''}" data-action="tab" data-v="${t}">${l}</button>`;
    const node = el(`<div class="screen dim settings"><div class="panel">
      <h2>Impostazioni</h2>
      <div class="tabs">${tabBtn('game', 'Gioco')}${tabBtn('graphics', 'Grafica')}${tabBtn('audio', 'Audio')}${tabBtn('controls', 'Comandi')}${tabBtn('data', 'Dati salvati')}</div>
      <div>${body}</div>
      <div class="row end" style="margin-top:20px"><button class="btn primary" data-action="back">Fatto</button></div>
    </div></div>`);
    node.querySelector<HTMLInputElement>('input[data-import]')?.addEventListener('change', (e) => void this.importChosenFile(e.target as HTMLInputElement));
    node.querySelectorAll<HTMLInputElement>('input[data-range]').forEach((inp) => {
      inp.addEventListener('input', () => {
        (this.host.settings as unknown as Record<string, number>)[inp.dataset.range!] = parseFloat(inp.value);
        this.host.applySettings(inp.dataset.range as keyof Settings);
      });
    });
    node.querySelectorAll<HTMLElement>('.switch').forEach((sw) =>
      sw.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          sw.click();
        }
      }),
    );
    const prev = this.current;
    this.mount('settings', node);
    if (prev !== 'settings') this.setScreen('settings');
    else node.hidden = false;
  }

  /** First launch (and Settings → Controls): "How would you like to play?" Skippable; remembered. */
  showChooser(fromSettings: boolean): void {
    const s = this.host.settings;
    const pad = this.host.gamepadName();
    const card = (v: ControlScheme, title: string, desc: string, disabled = false) =>
      `<button class="choice ${s.controlsChosen && s.controlScheme === v ? 'on' : ''}" data-action="choose" data-v="${v}" data-from="${fromSettings ? 'settings' : 'menu'}" ${disabled ? 'disabled' : ''}><span class="ctitle">${title}</span><span class="cdesc">${desc}</span></button>`;
    const node = el(`<div class="screen dim chooser"><div class="panel">
      <h2>Come vuoi giocare?</h2>
      <p class="sub">Puoi cambiarlo quando vuoi in Impostazioni → Comandi.</p>
      <div class="choices">
        ${card('keyboard', 'Solo tastiera', 'WASD o frecce per muoverti · Spazio passaggio · J tiro · K filtrante · L pallonetto')}
        ${card('keyboardMouse', 'Tastiera e mouse', 'WASD per muoverti · Clic sinistro tiro · Clic destro passaggio · Spazio pallonetto · Q (o clic centrale) filtrante')}
        ${card('controller', 'Controller', pad ? `Collegato: ${escapeHtml(pad)}` : 'Hai un controller? Collegalo per giocare.', !pad)}
      </div>
      <div class="row end" style="margin-top:16px">${fromSettings ? '<button class="btn" data-action="back">Indietro</button>' : '<button class="btn ghost" data-action="chooseSkip">Salta</button>'}</div>
    </div></div>`);
    this.mount('chooser', node);
    this.setScreen('chooser');
    // A controller plugged in while this screen is open becomes selectable straight away.
    const onPad = () => {
      if (this.current === 'chooser') this.showChooser(fromSettings);
    };
    window.addEventListener('gamepadconnected', onPad, { once: true });
  }

  /**
   * Settings → Saved data: what is stored and where, plus export, import and the two resets. Destructive
   * actions always ask for confirmation in words first; nothing is changed by a single click.
   */
  private savedDataTab(): string {
    const msg = this.dataMessage
      ? `<p class="data-msg ${this.dataMessage.error ? 'error' : ''}" role="${this.dataMessage.error ? 'alert' : 'status'}">${escapeHtml(this.dataMessage.text)}</p>`
      : '';
    const confirmBox = (text: string, yes: string, action: string) =>
      `<div class="confirm" role="alertdialog" aria-label="Conferma"><p>${text}</p><div class="row"><button class="btn danger" data-action="${action}">${yes}</button><button class="btn" data-action="dataCancel">Annulla</button></div></div>`;
    const confirm = this.pendingImport
      ? confirmBox(
          `Importare <b>${escapeHtml(this.pendingImport.summary)}</b>? Sostituisce quello che è salvato ora in questo browser.`,
          'Sì, importa',
          'dataImportConfirm',
        )
      : this.dataConfirm === 'progress'
        ? confirmBox(
            'Cancellare statistiche, partite giocate e obiettivi? Le impostazioni restano. Non si può annullare.',
            'Sì, azzera le statistiche',
            'dataResetConfirm',
          )
        : this.dataConfirm === 'all'
          ? confirmBox(
              'Cancellare tutto quello che il gioco ha salvato in questo browser: impostazioni, comandi, statistiche e obiettivi? Non si può annullare.',
              'Sì, azzera tutto',
              'dataResetConfirm',
            )
          : '';
    return `<div class="saved-data">
      <p class="desc">Impostazioni, statistiche e obiettivi sono salvati <b>solo in questo browser</b>. Non c'è nessun account e niente viene inviato. Se cancelli i dati del sito li perdi: esporta una copia per conservarli o spostarli su un altro browser.</p>
      ${msg}${confirm}
      <div class="setting"><div>Copia di sicurezza<span class="hint">Scarica un file con impostazioni e statistiche.</span></div><div><button class="btn" data-action="dataExport">Esporta i dati</button></div></div>
      <div class="setting"><div>Ripristina<span class="hint">Carica un file esportato da questo gioco. Prima di cambiare qualcosa vedrai cosa contiene.</span></div><div><label class="btn file-btn">Importa i dati…<input type="file" accept="application/json,.json" data-import class="sr-only"></label></div></div>
      <div class="setting"><div>Azzera statistiche<span class="hint">Statistiche, partite giocate e obiettivi. Le impostazioni restano.</span></div><div><button class="btn" data-action="dataResetProgress">Azzera statistiche…</button></div></div>
      <div class="setting"><div>Azzera tutto<span class="hint">Impostazioni, comandi, statistiche e obiettivi.</span></div><div><button class="btn" data-action="dataResetAll">Azzera tutto…</button></div></div>
    </div>`;
  }

  /** Read and check a chosen import file; nothing is applied until the player confirms. */
  private async importChosenFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.dataConfirm = null;
    this.pendingImport = null;
    if (file.size > MAX_IMPORT_BYTES) {
      this.dataMessage = { text: 'Il file è troppo grande per essere un salvataggio.', error: true };
    } else {
      const result = readSaveFile(await file.text());
      if (result.ok) {
        this.pendingImport = { file: result.file, summary: result.summary };
        this.dataMessage = null;
      } else this.dataMessage = { text: result.error, error: true };
    }
    this.showSettings();
  }

  /**
   * How to Play: a quick start (move, pass, shoot) for the player's own input method first, then the
   * full reference for that method only, folded away. Young players read three cards, not a table;
   * controls for devices they aren't using are never shown (they can switch in Settings → Controls).
   */
  private showHowTo(): void {
    const st = this.host.settings;
    const scheme = st.controlScheme;
    const b = activeBindings(st);
    const keys = (a: KeyAction, n = 1) =>
      b[a]
        .slice(0, n)
        .map((c) => `<kbd>${escapeHtml(keyLabel(c))}</kbd>`)
        .join(' o ');
    const p = (a: PadAction) =>
      st.padBindings[a].map((i) => `<kbd>${escapeHtml(`${PAD_BUTTON_LABELS[i] ?? i} / ${PAD_BUTTON_LABELS_PS[i] ?? i}`)}</kbd>`).join(' ') || '—';
    const simple = st.controls === 'simple';
    const moveKeys = [b.up[0], b.left[0], b.down[0], b.right[0]].map((c) => `<kbd>${escapeHtml(keyLabel(c))}</kbd>`).join('');
    const quick: Record<ControlScheme, { device: string; move: string; pass: string; shoot: string }> = {
      keyboard: {
        device: 'Tastiera',
        move: `${moveKeys} per correre. Tieni premuto ${keys('sprint')} per lo scatto.`,
        pass: `${keys('pass')} passa al compagno verso cui sei girato.`,
        shoot: `${keys('shoot')} tira in porta. Sterza mentre tiri per scegliere l'angolo.`,
      },
      keyboardMouse: {
        device: 'Tastiera e mouse',
        move: `${moveKeys} per correre. Tieni premuto ${keys('sprint')} per lo scatto.`,
        pass: `${keys('pass', 2)} passa al compagno verso cui sei girato.`,
        shoot: `${keys('shoot', 2)} tira in porta. Sterza mentre tiri per scegliere l'angolo.`,
      },
      controller: {
        device: 'Controller',
        move: `<kbd>Levetta sinistra</kbd> per correre. Tieni premuto ${p('sprint')} per lo scatto.`,
        pass: `${p('pass')} passa al compagno verso cui sei girato.`,
        shoot: `${p('shoot')} tira in porta. Sterza mentre tiri per scegliere l'angolo.`,
      },
      touch: {
        device: 'Touch',
        move: 'Trascina il <b>joystick</b> a sinistra. Spingilo fino al bordo per lo scatto.',
        pass: 'Tocca <b>Passa</b> per passare al compagno verso cui sei girato.',
        shoot: 'Tocca <b>Tira</b> per tirare in porta. Sterza mentre tiri per scegliere l\u2019angolo.',
      },
    };
    const q = quick[scheme];
    // Small, decorative pictures (text alternatives are the card titles and texts next to them).
    const icon = {
      move: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="6" fill="currentColor"/><path d="M24 4l5 7h-10zM24 44l-5-7h10zM4 24l7-5v10zM44 24l-7 5V19z" fill="currentColor" opacity=".7"/></svg>',
      pass: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="10" cy="34" r="5" fill="currentColor"/><circle cx="38" cy="14" r="5" fill="currentColor" opacity=".7"/><path d="M15 31l17-12" stroke="currentColor" stroke-width="3" stroke-dasharray="4 4" fill="none"/><circle cx="25" cy="24" r="3.5" fill="#fff"/></svg>',
      shoot:
        '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 12h32v22" stroke="currentColor" stroke-width="3" fill="none"/><path d="M8 12v22" stroke="currentColor" stroke-width="3"/><path d="M12 42l20-20" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity=".7"/><circle cx="33" cy="21" r="3.5" fill="#fff"/></svg>',
    };
    const card = (n: number, title: string, svg: string, text: string) =>
      `<li class="qs-card"><span class="qs-step" aria-hidden="true">${n}</span>${svg}<h3>${title}</h3><p>${text}</p></li>`;
    const reference: Record<ControlScheme, string> = {
      keyboard: '',
      keyboardMouse: '',
      controller: `<table class="ctl">
          <tr><th scope="col">Pulsante</th><th scope="col">In attacco</th><th scope="col">In difesa</th></tr>
          <tr><td><kbd>Levetta sinistra</kbd></td><td colspan="2">Movimento · ${p('sprint')} scatto</td></tr>
          <tr><td>${p('pass')}</td><td>Passaggio</td><td>Temporeggia (tieni)</td></tr>
          <tr><td>${p('shoot')}</td><td>Tiro</td><td>Contrasto</td></tr>
          <tr><td>${p('lob')}</td><td>Pallonetto / cross</td><td>Scivolata</td></tr>
          <tr><td>${p('through')}</td><td>Filtrante</td><td>—</td></tr>
          <tr><td>${p('switch')}</td><td colspan="2">Cambia giocatore</td></tr>
          <tr><td>${p('skill')}</td><td colspan="2">Dribbling speciale</td></tr>
          <tr><td>Menu · Visualizza</td><td colspan="2">Pausa · Telecamera</td></tr>
        </table>`,
      touch: `<p class="ctl-note">Pollice sinistro: joystick (fino al bordo per lo scatto). Pollice destro: <b>Tira</b> (tieni premuto per tirare più forte), <b>Passa</b> (un tocco: passaggio; tieni premuto: cross, più a lungo per un cross più lungo) e <b>Filtrante</b> (passaggio nello spazio). Quando la palla ce l'hanno gli avversari diventano <b>Contrasto</b>, <b>Cambia</b> giocatore e <b>Scivolata</b>.</p>`,
    };
    const keyTable = `<table class="ctl">
          <tr><th scope="col">Tasto</th><th scope="col">In attacco</th><th scope="col">In difesa</th></tr>
          <tr><td>${moveKeys}</td><td colspan="2">Movimento (vanno bene anche le frecce)</td></tr>
          <tr><td>${keys('sprint')}</td><td colspan="2">Scatto (tieni premuto)</td></tr>
          <tr><td>${keys('pass', scheme === 'keyboardMouse' ? 2 : 1)}</td><td>Passaggio</td><td>Contrasto</td></tr>
          <tr><td>${keys('shoot', scheme === 'keyboardMouse' ? 2 : 1)}</td><td>Tiro${simple ? '' : ' (tieni per la potenza)'}</td><td>Scivolata</td></tr>
          <tr><td>${keys('through')}</td><td>Filtrante</td><td>Cambia giocatore</td></tr>
          <tr><td>${keys('lob')}</td><td>Pallonetto / cross</td><td>Temporeggia (tieni)</td></tr>
          <tr><td>${keys('skill')}</td><td>Dribbling speciale</td><td>—</td></tr>
          <tr><td>${keys('switch')} · ${keys('camera')} · ${keys('pause')}</td><td colspan="2">Cambia giocatore · Telecamera · Pausa</td></tr>
        </table><p class="ctl-note">${simple ? 'Comandi semplici: passaggi e tiri partono subito.' : 'Comandi avanzati: tieni premuto il tiro (e il passaggio, se Caricato) per la potenza.'}</p>`;
    reference.keyboard = reference.keyboardMouse = keyTable;
    this.mount(
      'howto',
      el(`<div class="screen dim howto"><div class="panel">
      <h2>Come si gioca</h2>
      <p class="qs-device">Comandi per: <b>${q.device}</b>. Si cambia in Impostazioni → Comandi.</p>
      <ol class="quick-start">
        ${card(1, 'Muoviti', icon.move, q.move)}
        ${card(2, 'Passa', icon.pass, q.pass)}
        ${card(3, 'Tira', icon.shoot, q.shoot)}
      </ol>
      <p class="qs-goal">Segna più gol del computer prima che finisca il tempo. Quando la palla ce l'hanno gli altri, corri verso chi la porta e contrastalo.</p>
      <details class="qs-more"><summary>Tutti i comandi: ${escapeHtml(q.device.toLowerCase())}</summary>${reference[scheme]}</details>
      <details class="qs-more"><summary>Consigli</summary><div class="tips">
        <b>Mira:</b> i tiri vanno verso la porta da soli. Sterza a destra o a sinistra mentre tiri per scegliere l'angolo.<br>
        <b>Passaggi:</b> la palla va al compagno verso cui spingi (un anello bianco ti mostra chi).<br>
        <b>Dribbling:</b> correndo piano tieni la palla vicina; con lo scatto la spingi più avanti (più veloce, ma più facile da rubare).<br>
        <b>Difesa:</b> stai tra l'avversario e la porta, temporeggia e scegli il momento del contrasto. Se prendi l'avversario prima della palla è fallo.<br>
        <b>Rigori:</b> punta il mirino (fuori dallo specchio è sbagliato) e rilascia tra il 60 e l'80% di potenza. In porta guarda la rincorsa e tuffati quando calcia.
      </div></details>
      <div class="row end" style="margin-top:20px"><button class="btn" data-action="tutorial">Inizia il tutorial</button><button class="btn primary" data-action="back">Indietro</button></div>
    </div></div>`),
    );
    this.setScreen('howto');
  }

  /**
   * Offer the interactive tutorial once. On first launch it comes straight after the controls chooser
   * ('welcome': the moment someone has just said how they play); a player who skipped the chooser is
   * asked at their first Kick Off instead ('kickoff'). Either way it is one click to decline, it is
   * never asked again, and the Tutorial button stays on the menu.
   */
  showTutorialOffer(context: 'welcome' | 'kickoff' = 'kickoff'): void {
    const decline =
      context === 'welcome'
        ? '<button class="btn center" data-action="tutorialLater">Non ora</button>'
        : '<button class="btn center" data-action="skipTutorial">Salta, voglio giocare</button>';
    this.mount(
      'tutorialOffer',
      el(`<div class="screen dim"><div class="panel" style="text-align:center;max-width:480px">
      <h2>Benvenuto in ${escapeHtml(BRAND.name)}</h2>
      <p style="color:var(--muted);line-height:1.6">Prima volta? Fai il tutorial interattivo di un minuto: impari a muoverti, passare, tirare e dribblare sul campo di allenamento. Lo trovi sempre nel menu.</p>
      <div class="modal-actions"><button class="btn primary center" data-action="tutorial">Inizia il tutorial</button>${decline}</div>
    </div></div>`),
    );
    this.setScreen('tutorialOffer');
  }

  showPause(mode: GameMode): void {
    this.pauseFrom = 'match';
    this.mount(
      'pause',
      el(`<div class="screen dim pause"><div class="panel">
      <h2>Pausa</h2>
      <nav>
        <button class="btn primary" data-action="resume">Riprendi</button>
        <button class="btn" data-action="restart">${mode === 'penalties' ? 'Ricomincia i rigori' : mode === 'practice' ? "Ricomincia l'allenamento" : 'Ricomincia la partita'}</button>
        <button class="btn" data-action="settings">Impostazioni</button>
        <button class="btn" data-action="howto">Come si gioca</button>
        ${mode === 'practice' && this.tutorialActive ? '<button class="btn" data-action="tutRetry">Riprova questo passo</button><button class="btn" data-action="tutSkip">Salta questo passo</button><button class="btn" data-action="tutRestart">Ricomincia il tutorial</button><button class="btn" data-action="tutExit">Esci dal tutorial</button>' : ''}
        <button class="btn" data-action="quit">Torna al menu</button>
      </nav>
    </div></div>`),
    );
    this.setScreen('pause');
  }

  /**
   * The full-time screen: result, goal timeline, statistics, a suggested next step, and the actions.
   * @param goals - the match's goals in order, with scorer names already resolved (own goals marked).
   * @param difficulty - used only to suggest the next step (e.g. try a harder level after a win).
   */
  showFullTime(
    teams: [TeamIdentity, TeamIdentity],
    score: [number, number],
    winner: 0 | 1 | null,
    stats: [TeamStats, TeamStats],
    mode: GameMode,
    goals: Array<{ team: 0 | 1; scorer: string; minute: number; ownGoal: boolean }> = [],
    difficulty?: Difficulty,
    /** Names of achievements this match unlocked: shown quietly here, never during play. */
    unlocked: string[] = [],
    /** In a cup match: what happens next (a shootout, or back to the cup) and a line explaining it. */
    cup?: { next: 'penalties' | 'hub'; note: string },
  ): void {
    const total = Math.max(1e-6, stats[0].possession + stats[1].possession);
    const poss0 = Math.round((stats[0].possession / total) * 100);
    const row = (label: string, a: string | number, b: string | number) => `<tr><td>${a}</td><td>${label}</td><td>${b}</td></tr>`;
    const pct = (s: TeamStats) => (s.passes ? Math.round((s.passesCompleted / s.passes) * 100) : 0);
    const title = winner === null ? 'Pareggio' : winner === 0 ? `Vince ${teams[0].name}!` : `Vince ${teams[1].name}`;
    const statsRows =
      mode === 'penalties'
        ? ''
        : `<table class="stats">
        ${row('Possesso palla', poss0 + '%', 100 - poss0 + '%')}
        ${row('Tiri', stats[0].shots, stats[1].shots)}
        ${row('Tiri in porta', stats[0].shotsOnTarget, stats[1].shotsOnTarget)}
        ${row('Passaggi riusciti', pct(stats[0]) + '%', pct(stats[1]) + '%')}
        ${row('Contrasti vinti', stats[0].tackles, stats[1].tackles)}
        ${row('Parate', stats[0].saves, stats[1].saves)}
        ${row("Calci d'angolo", stats[0].corners, stats[1].corners)}
        ${row('Falli', stats[0].fouls, stats[1].fouls)}
      </table>`;
    this.mount(
      'fulltime',
      el(`<div class="screen dim fulltime"><div class="panel final" style="width:min(560px,94vw)">
      <div style="color:var(--muted);letter-spacing:.3em;font-size:12px;font-weight:800">${mode === 'penalties' ? 'RIGORI FINITI' : 'FINE PARTITA'}</div>
      <div class="winner">${title}</div>
      <div class="big-score">${flagImg(teams[0])}<span>${teams[0].short}</span><span class="n">${score[0]}</span><span style="opacity:.4">–</span><span class="n">${score[1]}</span><span>${teams[1].short}</span>${flagImg(teams[1])}</div>
      ${goalTimeline(goals, teams)}
      ${statsRows}
      ${unlocked.length ? `<ul class="ft-achievements" aria-label="Obiettivi sbloccati">${unlocked.map((n) => `<li><span aria-hidden="true">★</span> Obiettivo sbloccato: <b>${escapeHtml(n)}</b></li>`).join('')}</ul>` : ''}
      ${mode === 'match' ? nextStepHint(winner, difficulty) : ''}
      ${cup ? `<p class="cup-note" role="status">${escapeHtml(cup.note)}</p>` : ''}
      <div class="modal-actions ft-actions">${
        cup
          ? cup.next === 'penalties'
            ? '<button class="btn primary center" data-action="cupPlay">Vai ai rigori</button>'
            : '<button class="btn primary center" data-action="cup">Continua il torneo</button><button class="btn center" data-action="quit">Menu principale</button>'
          : '<button class="btn primary center" data-action="restart">Rivincita</button><button class="btn center" data-action="changeTeams">Cambia squadre</button><button class="btn center" data-action="quit">Menu principale</button>'
      }</div>
    </div></div>`),
    );
    this.setScreen('fulltime');
    if (unlocked.length) this.liveEl.textContent = `Obiettivo sbloccato: ${unlocked.join(', ')}.`;
  }

  /** The cup button on the main menu: start one, or continue with the next opponent named. */
  private cupMenuButton(): string {
    const t = this.host.cup.active;
    const next = t ? nextPlayerFixture(t) : null;
    const opp = t && next ? clubByCode(next.home === t.team ? next.away : next.home)?.name : null;
    const sub = !t
      ? '8 squadre: gironi, semifinali e finale'
      : next
        ? `Continua · ${fixtureLabel(next)} contro ${opp ?? ''}`
        : champion(t)
          ? "Guarda com'è finito"
          : 'Continua';
    return `<button class="btn big cup-btn" data-action="cup">${escapeHtml(BRAND.tournamentName)}<small>${escapeHtml(sub)}</small></button>`;
  }

  private cupFormat: CupFormat = 'mini8';
  private cupConfirmAbandon = false;

  /** The XI Nations Cup: setup when no cup is active, the hub during one, the result once it's over. */
  showCup(): void {
    const t = this.host.cup.active;
    const html = !t
      ? cupSetupHtml(this.host.settings, this.cupFormat, this.host.cup)
      : champion(t)
        ? cupFinishedHtml(t)
        : cupHubHtml(t, this.cupConfirmAbandon);
    this.mount('cup', el(html));
    this.setScreen('cup');
  }

  private roster: RosterPlayer[] | null = null;
  private rosterSel = '';
  private rosterNote: string | null = null;
  private rosterConfirmNew = false;

  /** "La mia rosa": edit the player's 13 players (src/ui/rosterScreen.ts). Every change is saved at once. */
  showRoster(): void {
    this.roster ??= loadMyRoster();
    if (!this.roster.some((p) => p.id === this.rosterSel)) this.rosterSel = sortedRoster(this.roster)[0].id;
    // Re-rendering replaces the screen: keep the scroll positions so a tap on + doesn't jump to the top.
    const old = this.screens.get('roster');
    const scroll = old ? [...old.querySelectorAll<HTMLElement>('.panel, .roster-list')].map((n) => n.scrollTop) : [];
    const node = el(rosterHtml(this.roster, this.rosterSel, this.rosterNote, this.rosterConfirmNew));
    if (old && this.current === 'roster') node.classList.add('no-anim'); // an edit, not a new screen
    node.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const field = input.dataset.field;
      if (field === 'name') this.editRoster({ kind: 'name', id: this.rosterSel, name: input.value });
      else if (field === 'number') this.editRoster({ kind: 'number', id: this.rosterSel, number: Number(input.value) });
    });
    this.mount('roster', node);
    [...node.querySelectorAll<HTMLElement>('.panel, .roster-list')].forEach((n, i) => (n.scrollTop = scroll[i] ?? 0));
    if (this.current !== 'roster') this.setScreen('roster');
  }

  private editRoster(e: RosterEdit): void {
    if (!this.roster) return;
    this.rosterConfirmNew = false;
    this.rosterNote = applyRosterEdit(this.roster, e);
    if (!this.rosterNote) saveMyRoster(this.roster);
    this.showRoster();
  }

  /**
   * Records: the player's statistics, every achievement (locked ones included, with their conditions)
   * and recent matches. Plain words and numbers, readable by young players and screen readers.
   */
  showRecords(): void {
    const p = this.host.progress;
    const st = p.stats;
    const card = (label: string, value: string | number) => `<li><span class="rv">${escapeHtml(String(value))}</span><span class="rl">${label}</span></li>`;
    const best = st.biggestWin ? `${st.biggestWin.for}–${st.biggestWin.against}` : '—';
    const date = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' });
    const name = (code: string) => escapeHtml(clubByCode(code)?.name ?? nationByCode(code)?.name ?? code);
    const achievements = ACHIEVEMENTS.map((a) => {
      const u = p.achievements[a.id];
      return `<li class="${u ? 'got' : ''}"><span class="badge" aria-hidden="true">${u ? '★' : '☆'}</span><span><b>${escapeHtml(a.name)}</b><span class="desc">${escapeHtml(a.description)}</span></span><span class="when">${u ? `Sbloccato il ${date(u.unlockedAt)}` : 'Non ancora'}</span></li>`;
    }).join('');
    const unlockedCount = Object.keys(p.achievements).length;
    const history = p.history.length
      ? `<table class="history"><caption class="sr-only">Ultime partite</caption><tr><th scope="col">Data</th><th scope="col">Partita</th><th scope="col">Punteggio</th><th scope="col">Esito</th></tr>${p.history
          .slice(0, 10)
          .map(
            (h) =>
              `<tr><td>${date(h.finishedAt)}</td><td>${name(h.team)} - ${name(h.opponent)}${h.mode === 'penalties' ? ' (rigori)' : ` · ${escapeHtml(FORMAT_LABEL[h.format])} · ${DIFFICULTY_LABEL[h.difficulty]}`}</td><td>${h.goalsFor}–${h.goalsAgainst}</td><td>${h.result === 'win' ? 'Vinta' : h.result === 'loss' ? 'Persa' : 'Pareggio'}</td></tr>`,
          )
          .join('')}</table>`
      : '<p class="desc">Ancora nessuna partita. Gioca una partita fino al fischio finale e la vedrai qui.</p>';
    this.mount(
      'records',
      el(`<div class="screen dim records"><div class="panel">
      <h2>Statistiche</h2>
      <h3>Le tue partite</h3>
      <ul class="record-cards">
        ${card('Giocate', st.played)}${card('Vinte', st.won)}${card('Pareggiate', st.drawn)}${card('Perse', st.lost)}
        ${card('Gol fatti', st.goalsFor)}${card('Gol subiti', st.goalsAgainst)}${card('Porta inviolata', st.cleanSheets)}
        ${card('Vittoria più larga', best)}${card('Più gol in una partita', st.mostGoalsInMatch)}
        ${card('Serie di rigori vinte', st.shootoutsWon)}${card('Serie di rigori perse', st.shootoutsLost)}${card('Rigori parati', st.penaltySaves)}
      </ul>
      <h3>Obiettivi <span class="desc">${unlockedCount} su ${ACHIEVEMENTS.length}</span></h3>
      <ul class="achievements">${achievements}</ul>
      <h3>Ultime partite</h3>
      ${history}
      <p class="desc privacy-note">Le statistiche sono salvate solo in questo browser e non vengono inviate a nessuno. Se cancelli i dati del sito le perdi. Puoi salvarle o azzerarle in Impostazioni → Dati salvati.</p>
      <div class="row end" style="margin-top:16px"><button class="btn primary" data-action="back">Indietro</button></div>
    </div></div>`),
    );
    this.setScreen('records');
  }

  hide(): void {
    this.setScreen('none');
  }

  private handleAction(action: string, node: HTMLElement): void {
    const s = this.host.settings;
    switch (action) {
      case 'play':
        this.host.startMatch('match');
        break;
      case 'practice':
        this.host.startMatch('practice');
        break;
      case 'penalties':
        this.host.startMatch('penalties');
        break;
      case 'setup':
        this.showSetup((node.dataset.side as 'home' | 'away' | undefined) ?? undefined);
        break;
      case 'about':
        this.showAbout();
        break;
      case 'changeTeams':
        this.host.quitToMenu();
        this.showSetup('home');
        break;
      case 'teamSide':
        this.showSetup(node.dataset.side as 'home' | 'away');
        break;
      case 'region':
        this.teamRegion = node.dataset.v!;
        this.showSetup();
        break;
      case 'pickTeam':
      case 'randomTeam': {
        const code = action === 'randomTeam' ? CLUBS[Math.floor(Math.random() * CLUBS.length)].short : node.dataset.code!;
        const mine = this.teamSide === 'home' ? 'homeTeam' : 'awayTeam';
        const other = this.teamSide === 'home' ? 'awayTeam' : 'homeTeam';
        if (s[other] === code) s[other] = s[mine]; // picking the other side's team swaps them
        s[mine] = code;
        this.host.applySettings(mine);
        // After choosing your team, move straight on to the opponent.
        if (this.teamSide === 'home' && action === 'pickTeam') this.teamSide = 'away';
        this.showSetup();
        break;
      }
      case 'settings':
        this.showSettings();
        break;
      case 'howto':
        this.showHowTo();
        break;
      case 'tutorial':
        s.tutorialSeen = true;
        this.host.applySettings('tutorialSeen');
        this.host.startTutorial();
        break;
      case 'tutRetry':
        this.host.tutorialAction('retry');
        break;
      case 'tutSkip':
        this.host.tutorialAction('skip');
        break;
      case 'tutRestart':
        this.host.tutorialAction('restart');
        break;
      case 'tutExit':
        this.host.tutorialAction('exit');
        break;
      case 'records':
        this.showRecords();
        break;
      case 'roster':
        this.roster = null;
        this.rosterNote = null;
        this.rosterConfirmNew = false;
        this.showRoster();
        break;
      case 'rosterSel':
        this.rosterSel = node.dataset.id!;
        this.rosterNote = null;
        this.rosterConfirmNew = false;
        this.showRoster();
        break;
      case 'rosterStat':
        this.editRoster({ kind: 'stat', id: this.rosterSel, key: node.dataset.k as StatKey, delta: Number(node.dataset.d) as 1 | -1 });
        break;
      case 'rosterRole':
        this.editRoster({ kind: 'role', id: this.rosterSel, role: node.dataset.v as RosterPlayer['role'] });
        break;
      case 'rosterStarter':
        this.editRoster({ kind: 'starter', id: this.rosterSel });
        break;
      case 'rosterAuto':
        this.editRoster({ kind: 'auto', id: this.rosterSel, seed: Math.floor(Math.random() * 1e9) });
        break;
      case 'rosterClear':
        this.editRoster({ kind: 'clear', id: this.rosterSel });
        break;
      case 'rosterNew':
        if (!this.rosterConfirmNew) {
          this.rosterConfirmNew = true;
          this.rosterNote = null;
        } else {
          this.roster = generateRoster(Math.floor(Math.random() * 1e9));
          saveMyRoster(this.roster);
          this.rosterConfirmNew = false;
          this.rosterNote = 'Nuova rosa pronta.';
          this.rosterSel = '';
        }
        this.showRoster();
        break;
      case 'cup':
        this.cupConfirmAbandon = false;
        this.showCup();
        break;
      case 'cupFormat':
        this.cupFormat = node.dataset.v as CupFormat;
        this.showCup();
        break;
      case 'cupTeam':
        this.showSetup('home');
        break;
      case 'cupStart':
        this.host.startCup(this.cupFormat);
        this.showCup();
        this.liveEl.textContent = `${BRAND.tournamentName} started.`;
        break;
      case 'cupPlay':
        this.host.playCupMatch();
        break;
      case 'cupAbandon':
        this.cupConfirmAbandon = true;
        this.showCup();
        break;
      case 'cupAbandonCancel':
        this.cupConfirmAbandon = false;
        this.showCup();
        break;
      case 'cupAbandonConfirm':
      case 'cupNew':
        this.cupConfirmAbandon = false;
        this.host.abandonCup();
        this.showCup();
        break;
      case 'dataExport':
        download(`${BRAND.filePrefix}-player-data-${stamp()}.json`, JSON.parse(exportSaveData()));
        this.dataMessage = { text: 'Saved data exported. Keep the file somewhere safe.', error: false };
        this.showSettings();
        break;
      case 'dataResetProgress':
      case 'dataResetAll':
        this.pendingImport = null;
        this.dataMessage = null;
        this.dataConfirm = action === 'dataResetAll' ? 'all' : 'progress';
        this.showSettings();
        break;
      case 'dataCancel':
        this.dataConfirm = null;
        this.pendingImport = null;
        this.dataMessage = null;
        this.showSettings();
        break;
      case 'dataResetConfirm':
        if (this.dataConfirm === 'all') resetAllData();
        else if (this.dataConfirm === 'progress') resetProgress();
        this.dataConfirm = null;
        this.host.reloadSavedData();
        break;
      case 'dataImportConfirm':
        if (this.pendingImport) applySaveFile(this.pendingImport.file);
        this.pendingImport = null;
        this.host.reloadSavedData();
        break;
      case 'tutorialLater':
        s.tutorialSeen = true;
        this.host.applySettings('tutorialSeen');
        this.showMenu();
        break;
      case 'skipTutorial':
        s.tutorialSeen = true;
        this.host.applySettings('tutorialSeen');
        this.host.startMatch('match');
        break;
      case 'resume':
        this.host.resume();
        break;
      case 'restart':
        this.host.restart();
        break;
      case 'quit':
        this.host.quitToMenu();
        break;
      case 'back':
        this.back();
        break;
      case 'opt': {
        const key = node.dataset.key!;
        const v = node.dataset.v!;
        (s as unknown as Record<string, unknown>)[key] = key === 'minutes' ? Number(v) : v;
        this.host.applySettings(key as keyof Settings);
        this.showSetup();
        break;
      }
      case 'tab':
        this.settingsTab = node.dataset.v as typeof this.settingsTab;
        this.showSettings();
        break;
      case 'toggle': {
        const key = node.dataset.key as keyof Settings;
        (s as unknown as Record<string, unknown>)[key] = !s[key];
        this.host.applySettings(key);
        this.showSettings();
        break;
      }
      case 'set': {
        if (node.dataset.key === 'graphics') {
          // One control for Auto + the presets: picking a preset switches to manual (handled by the host).
          if (node.dataset.v === 'auto') {
            s.graphicsMode = 'auto';
            this.host.applySettings('graphicsMode');
          } else {
            s.quality = node.dataset.v as Settings['quality'];
            this.host.applySettings('quality');
          }
          this.showSettings();
          break;
        }
        const key = node.dataset.key as keyof Settings;
        (s as unknown as Record<string, unknown>)[key] = node.dataset.v;
        this.host.applySettings(key);
        this.showSettings();
        break;
      }
      case 'rebind':
      case 'rebindAlt': {
        const a = node.dataset.key as KeyAction;
        const alt = action === 'rebindAlt';
        const keys = node.parentElement!;
        if (!alt) keys.querySelectorAll('.kbd').forEach((k) => k.remove());
        const kbm = s.controlScheme === 'keyboardMouse';
        keys.prepend(el(`<span class="kbd capture">${kbm ? 'Premi un tasto o un pulsante del mouse…' : 'Premi un tasto…'} (Esc annulla)</span>`));
        this.host.captureKey((code) => {
          if (code !== 'Escape') {
            const msg = applyBinding(activeBindings(s), a, code, alt);
            this.host.applySettings('bindings');
            if (msg) this.toast(msg, 3.5);
          }
          this.showSettings();
        }, kbm);
        break;
      }
      case 'unbind': {
        const a = node.dataset.key as KeyAction;
        const i = Number(node.dataset.i);
        const kb = activeBindings(s);
        if (kb[a].length > 1) {
          kb[a].splice(i, 1);
          this.host.applySettings('bindings');
        }
        this.showSettings();
        break;
      }
      case 'newControls':
        s.bindings = structuredClone(DEFAULT_BINDINGS);
        s.offerNewControls = false;
        s.controls = 'simple';
        this.host.applySettings('bindings');
        this.toast('Nuovi comandi attivi: Spazio passaggio · J tiro · K filtrante · L pallonetto', 4);
        this.showMenu();
        break;
      case 'keepControls':
        s.offerNewControls = false;
        this.host.applySettings('offerNewControls');
        this.showMenu();
        break;
      case 'resetKeys':
        if (s.controlScheme === 'keyboardMouse') s.kbmBindings = structuredClone(DEFAULT_KBM_BINDINGS);
        else s.bindings = structuredClone(DEFAULT_BINDINGS);
        this.host.applySettings('bindings');
        this.showSettings();
        break;
      case 'resetPad':
        s.padBindings = structuredClone(DEFAULT_PAD_BINDINGS);
        this.host.applySettings('padBindings');
        this.showSettings();
        break;
      case 'rebindPad': {
        const a = node.dataset.key as PadAction;
        const keys = node.parentElement!;
        keys.querySelectorAll('.kbd').forEach((k) => k.remove());
        keys.prepend(el('<span class="kbd capture">Press a controller button… (Esc cancels)</span>'));
        const cancel = (e: KeyboardEvent) => {
          if (e.code === 'Escape') {
            this.host.cancelCapture();
            this.showSettings();
          }
        };
        window.addEventListener('keydown', cancel, { once: true });
        this.host.capturePadButton((btn) => {
          window.removeEventListener('keydown', cancel);
          const msg = applyPadBinding(s.padBindings, a, btn);
          this.host.applySettings('padBindings');
          if (msg) this.toast(msg, 3.5);
          this.showSettings();
        });
        break;
      }
      case 'chooser':
        this.showChooser(true);
        break;
      case 'choose': {
        s.controlScheme = node.dataset.v as ControlScheme;
        s.controlsChosen = true;
        this.host.applySettings('controlScheme');
        if (node.dataset.from === 'settings') this.showSettings();
        else if (!s.tutorialSeen) this.showTutorialOffer('welcome');
        else this.showMenu();
        break;
      }
      case 'chooseSkip':
        s.controlsChosen = true;
        this.host.applySettings('controlsChosen');
        this.showMenu();
        break;
    }
  }

  /** Back navigation (Esc / gamepad B in menus). Returns true when handled. */
  back(): boolean {
    switch (this.current) {
      case 'chooser':
        // From Settings: back to Settings. On first launch, Esc / B = Skip (keyboard; asked once only).
        if (this.previous === 'settings') {
          this.showSettings();
          return true;
        }
        this.host.settings.controlsChosen = true;
        this.host.applySettings('controlsChosen');
        this.showMenu();
        return true;
      case 'setup':
      case 'howto':
      case 'settings':
      case 'about':
      case 'records':
      case 'cup':
      case 'roster':
        if (this.pauseFrom === 'match' && this.previous === 'pause') {
          this.setScreen('pause');
        } else if (this.pauseFrom === 'match' && (this.current === 'settings' || this.current === 'howto')) {
          this.setScreen('pause');
        } else {
          this.showMenu();
        }
        return true;
      case 'tutorialOffer':
        this.showMenu();
        return true;
      case 'pause':
        this.host.resume();
        return true;
      default:
        return false;
    }
  }

  clearPauseContext(): void {
    this.pauseFrom = null;
  }

  /** Gamepad / keyboard focus navigation inside menus. */
  navigate(dir: 'up' | 'down' | 'left' | 'right'): void {
    const node = this.screens.get(this.current);
    if (!node) return;
    const items = Array.from(node.querySelectorAll<HTMLElement>('button, .switch, input[type=range]')).filter((e) => e.offsetParent !== null);
    if (!items.length) return;
    const active = document.activeElement as HTMLElement | null;
    if (active instanceof HTMLInputElement && active.type === 'range' && (dir === 'left' || dir === 'right')) {
      active.value = String(Math.max(0, Math.min(1, parseFloat(active.value) + (dir === 'right' ? 0.1 : -0.1))));
      active.dispatchEvent(new Event('input'));
      return;
    }
    let i = active ? items.indexOf(active) : -1;
    i = dir === 'up' || dir === 'left' ? (i <= 0 ? items.length - 1 : i - 1) : (i + 1) % items.length;
    items[i].focus();
  }

  confirm(): void {
    const a = document.activeElement as HTMLElement | null;
    if (a && this.screens.get(this.current)?.contains(a)) a.click();
  }

  // ---------------------------------------------------------------------------
  // HUD
  // ---------------------------------------------------------------------------

  showHud(show: boolean, minimap: boolean): void {
    this.hudEl.hidden = !show;
    this.minimapWanted = minimap;
    this.hudRefs.mini.hidden = !minimap;
  }

  /** Cache of last-written HUD values: the DOM is only touched when something actually changes. */
  private hudCache = new Map<string, string>();
  private setText(key: string, el: HTMLElement, v: string): void {
    if (this.hudCache.get(key) === v) return;
    this.hudCache.set(key, v);
    el.textContent = v;
  }
  private setHtml(key: string, el: HTMLElement, v: string): void {
    if (this.hudCache.get(key) === v) return;
    this.hudCache.set(key, v);
    el.innerHTML = v;
  }
  private setStyle(key: string, el: HTMLElement, prop: 'width' | 'background', v: string): void {
    if (this.hudCache.get(key) === v) return;
    this.hudCache.set(key, v);
    el.style[prop] = v;
  }
  private setHidden(key: string, el: HTMLElement, hidden: boolean): void {
    const v = hidden ? '1' : '0';
    if (this.hudCache.get(key) === v) return;
    this.hudCache.set(key, v);
    el.hidden = hidden;
  }

  updateHud(d: HudData): void {
    const r = this.hudRefs;
    this.setText('t0', r.t0, d.teams[0].short);
    this.setText('t1', r.t1, d.teams[1].short);
    // Flags (only touch the DOM when the team changes).
    for (const i of [0, 1] as const) {
      const f = d.teams[i].flag ? BASE + d.teams[i].flag : '';
      if (this.hudCache.get(`f${i}`) !== f) {
        this.hudCache.set(`f${i}`, f);
        const img = r[`f${i}`] as HTMLImageElement;
        img.hidden = !f;
        if (f) img.src = f;
      }
    }
    this.setStyle('sw0', r.sw0, 'background', d.colors[0]);
    this.setStyle('sw1', r.sw1, 'background', d.colors[1]);
    const sc = `${d.score[0]} <span style="opacity:.4">-</span> ${d.score[1]}`;
    if (sc !== this.lastScore) {
      if (this.lastScore) {
        r.score.classList.remove('flash');
        void r.score.offsetWidth;
        r.score.classList.add('flash');
      }
      r.score.innerHTML = sc;
      this.lastScore = sc;
    }
    this.setText('clock', r.clock, d.clock);
    // Replays are clean footage: no player card / minimap / power bar over the action.
    this.setHidden('card', r.card, !d.player || d.replay);
    this.setHidden('mini', r.mini, d.replay || !this.minimapWanted);
    if (d.player) {
      this.setText('pname', r.pname, d.player.name);
      this.setText('prole', r.prole, d.player.role);
      this.setStyle('stam', r.stam, 'width', `${Math.round(d.player.stamina * 50) * 2}%`);
    }
    this.setHidden('power', r.power, !d.power || d.replay);
    if (d.power) {
      this.setText('plabel', r.plabel, d.power.label);
      this.setStyle('pbar', r.pbar, 'width', `${Math.round(d.power.value * 100)}%`);
    }
    this.setHidden('hint', r.hint, !d.hint);
    if (d.hint) this.setHtml('hintHtml', r.hint, d.hint);
    this.setHidden('replay', r.replay, !d.replay);
    if (d.replay !== this.wasReplay) {
      this.wasReplay = d.replay;
      r.letterbox.classList.toggle('on', d.replay);
      this.wipe();
    }
    this.setHidden('skip', r.skip, !d.replay);
    this.setHidden('fps', r.fps, d.fps === null || d.replay);
    if (d.fps !== null) this.setText('fpsText', r.fps, `${d.fps} FPS`);
    this.setHidden('pens', r.pens, !d.pens);
    if (d.pens) {
      const rows = [0, 1].map((t) => {
        const kicks = d.pens!.filter((k) => k.team === t);
        const dots: string[] = [];
        for (let i = 0; i < Math.max(5, kicks.length); i++) {
          const k = kicks[i];
          dots.push(`<span class="dot ${k ? (k.scored ? 'g' : 'm') : ''}"></span>`);
        }
        return `<div class="prow"><span>${d.teams[t].short}</span>${dots.join('')}</div>`;
      });
      this.setHtml('pensHtml', r.pens, rows.join(''));
    }
  }

  resetHud(): void {
    this.lastScore = '';
    this.hudCache.clear();
  }

  drawMinimap(m: MinimapData): void {
    const c = this.minimapCanvas;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = c.width,
      H = c.height;
    const pad = 6;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(34, 94, 46, 0.85)';
    ctx.fillRect(pad, pad, W - pad * 2, H - pad * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);
    ctx.beginPath();
    ctx.moveTo(W / 2, pad);
    ctx.lineTo(W / 2, H - pad);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 10, 0, Math.PI * 2);
    ctx.stroke();
    const sx = (x: number) => pad + ((x + m.length / 2) / m.length) * (W - pad * 2);
    const sz = (z: number) => pad + ((z + m.width / 2) / m.width) * (H - pad * 2);
    for (const p of m.players) {
      ctx.beginPath();
      ctx.fillStyle = m.colors[p.team];
      ctx.arc(sx(p.x), sz(p.z), p.human ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = p.human ? 2 : 1;
      ctx.strokeStyle = p.human ? '#fde047' : 'rgba(0,0,0,0.6)';
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.fillStyle = '#fff';
    ctx.arc(sx(m.ball.x), sz(m.ball.z), 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  banner(text: string, sub: string | undefined, kind: 'goal' | 'info' | 'big', duration = 1.8): void {
    this.bannerEl.className = `banner ${kind}`;
    this.bannerEl.innerHTML = `<span class="text">${escapeHtml(text)}</span>${sub ? `<span class="sub">${escapeHtml(sub)}</span>` : ''}`;
    this.bannerEl.hidden = false;
    this.bannerTimer = duration;
    // Decisions are also announced in words (not only by colour or animation).
    this.liveEl.textContent = sub ? `${text}. ${sub}` : text;
  }

  private wasReplay = false;
  /** Minimap visibility chosen by the mode / settings (showHud); replays hide it on top of that. */
  private minimapWanted = true;
  /** Broadcast stinger: a fast diagonal wipe that hides the cut into / out of a replay. */
  wipe(): void {
    const w = el('<div class="wipe"><i></i><i></i><span>REPLAY</span></div>');
    this.root.append(w);
    setTimeout(() => w.remove(), 900);
  }

  private lineupEl: HTMLElement | null = null;
  private lineupTimer = 0;
  /** Broadcast-style starting line-ups shown over the intro dolly. */
  showLineups(m: Match, clubs: [TeamIdentity, TeamIdentity], duration: number): void {
    this.hideLineups();
    const side = (t: 0 | 1) => {
      const c = clubs[t];
      const rows = m.world.players
        .filter((p) => p.team === t)
        .map((p, i) => `<li style="animation-delay:${0.15 + i * 0.07}s"><b>${p.number}</b><span>${escapeHtml(p.name)}</span><em>${p.role}</em></li>`)
        .join('');
      return `<div class="lineup ${t ? 'away' : 'home'}" style="--club:${c.primary};--club2:${c.secondary}">
        <header><i></i><span>${escapeHtml(c.name)}</span></header><ol>${rows}</ol></div>`;
    };
    this.lineupEl = el(`<div class="lineups">${side(0)}${side(1)}</div>`);
    this.root.append(this.lineupEl);
    this.lineupTimer = duration;
  }

  hideLineups(): void {
    this.lineupEl?.remove();
    this.lineupEl = null;
    this.lineupTimer = 0;
  }

  clearBanner(): void {
    this.bannerEl.hidden = true;
    this.bannerTimer = 0;
  }

  /** Set by the game while the tutorial runs (pause menu shows tutorial controls). */
  tutorialActive = false;

  /**
   * Show the controlled player's name at a screen position (percent of the viewport), or hide it with
   * null. `opacity` fades a brief name out (see src/ui/playerLabel.ts). Called every frame: it only
   * touches the DOM text when the name changes, and moves the label with a transform (cheap, no layout).
   */
  playerLabel(text: string | null, xPct: number, yPct: number, opacity = 1): void {
    const e = this.playerLabelEl;
    if (!text) {
      if (!e.hidden) e.hidden = true;
      return;
    }
    if (text !== this.playerLabelText) {
      this.playerLabelText = text;
      e.textContent = text;
    }
    if (e.hidden) e.hidden = false;
    e.style.transform = `translate(-50%, -100%) translate(${xPct.toFixed(2)}vw, ${yPct.toFixed(2)}vh)`;
    const o = opacity >= 1 ? '' : opacity.toFixed(2);
    if (e.style.opacity !== o) e.style.opacity = o;
  }

  tutorial(step: string | null, msg = '', done = false): void {
    if (!step) {
      this.tutorialEl.hidden = true;
      return;
    }
    this.tutorialEl.hidden = false;
    this.tutorialEl.innerHTML = `<div class="card"><div class="step">${step}</div><div class="msg ${done ? 'done' : ''}">${msg}</div>
      <div class="tut-actions"><button class="tut-btn" data-action="tutRetry">Retry step</button><button class="tut-btn" data-action="tutSkip">Skip step</button><button class="tut-btn" data-action="tutRestart">Restart</button><button class="tut-btn" data-action="tutExit">Exit tutorial</button></div></div>`;
  }

  toast(msg: string, seconds = 2.5): void {
    this.toastEl?.remove();
    const t = el(`<div class="toast">${escapeHtml(msg)}</div>`);
    this.root.appendChild(t);
    this.toastEl = t;
    setTimeout(() => {
      if (this.toastEl === t) {
        t.remove();
        this.toastEl = null;
      }
    }, seconds * 1000);
  }

  update(dt: number): void {
    if (this.lineupEl && (this.lineupTimer -= dt) <= 0) {
      const e = this.lineupEl;
      this.lineupEl = null;
      e.classList.add('out');
      setTimeout(() => e.remove(), 400);
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.hidden = true;
    }
  }
}

/**
 * Escape text for insertion into HTML. Use it for anything not written by us: team names, key labels
 * from the keyboard layout, messages, imported data. The UI is built from template strings, so this
 * is what keeps it safe from HTML injection.
 */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Key codes as `<kbd>` labels on the player's own keyboard layout, joined with "/". */
export function keyHtml(codes: string[]): string {
  return codes.map((c) => `<kbd>${keyLabel(c)}</kbd>`).join('/');
}

/** Display name of a standard-layout controller button. */
export function padLabel(i: number): string {
  return PAD_BUTTON_LABELS[i] ?? `Button ${i}`;
}

const PAD_FIXED: Partial<Record<KeyAction, string>> = {
  up: 'L-Stick',
  down: 'L-Stick',
  left: 'L-Stick',
  right: 'L-Stick',
  pause: 'Menu',
  camera: 'View',
  reset: 'R-Stick',
};
/**
 * Touch controls (src/input/touch.ts): a joystick (pushed to the edge to sprint), three action buttons
 * labelled Shoot / Pass / Through when attacking (Tackle / Switch / Slide when defending) and a pause
 * button. Anything not listed here (skill moves, lob while attacking, ball reset, camera) has no touch
 * control, so hints and the tutorial must not mention it: see {@link controlAvailable}.
 */
const TOUCH_LABELS: Partial<Record<KeyAction, string>> = {
  up: 'Joystick',
  down: 'Joystick',
  left: 'Joystick',
  right: 'Joystick',
  sprint: 'Joystick fino al bordo',
  shoot: 'Tira',
  pass: 'Passa',
  through: 'Filtrante',
  tackle: 'Contrasto',
  switch: 'Cambia',
  pause: '❚❚',
};

/** Whether the player's control scheme has a control for an action (touch lacks a few). */
export function controlAvailable(s: Pick<Settings, 'controlScheme'>, a: KeyAction): boolean {
  return s.controlScheme !== 'touch' || a in TOUCH_LABELS;
}

/**
 * The button / key for an action in the player's chosen control scheme (for hints and the tutorial).
 * Check {@link controlAvailable} first: an action with no control returns an empty string.
 */
export function bindHtml(s: Settings, a: KeyAction): string {
  if (s.controlScheme === 'touch') {
    const label = TOUCH_LABELS[a];
    return label ? `<kbd>${label}</kbd>` : '';
  }
  if (s.controlScheme === 'controller') {
    const fixed = PAD_FIXED[a];
    if (fixed) return `<kbd>${fixed}</kbd>`;
    const i = s.padBindings[a as PadAction]?.[0];
    if (i !== undefined) return `<kbd>${padLabel(i)}</kbd>`;
  }
  return keyHtml(activeBindings(s)[a].slice(0, 1));
}

/**
 * Bind `code` to action `a` (main key, or alternative when `alt`). A key does one thing only: if
 * another action used it, that action takes over `a`'s previous main key instead (a swap), so no
 * action is ever left without a key. Returns a message describing any swap.
 */
export function applyBinding(bindings: Record<KeyAction, string[]>, a: KeyAction, code: string, alt: boolean): string | null {
  const previous = bindings[a][0];
  const others = bindingConflicts(bindings, code, a);
  if (bindings[a].includes(code)) return null;
  // An alternative key may not take another action's only key (there's no freed key to swap in).
  const stranded = others.find((o) => bindings[o].length === 1);
  if (alt && stranded) return `${keyLabel(code)} è l'unico tasto per ${KEY_ACTION_LABELS[stranded]}: cambia prima quello.`;
  if (alt) bindings[a] = [bindings[a][0], code].filter(Boolean) as string[];
  else bindings[a] = [code, ...bindings[a].slice(1).filter((c) => c !== code)];
  const moved: string[] = [];
  for (const o of others) {
    bindings[o] = bindings[o].filter((c) => c !== code);
    if (!bindings[o].length && previous && !alt) {
      bindings[o] = [previous];
      moved.push(`${KEY_ACTION_LABELS[o]} spostato su ${keyLabel(previous)}`);
    } else if (!bindings[o].length) moved.push(`${KEY_ACTION_LABELS[o]} ora non ha tasti`);
    else moved.push(`${keyLabel(code)} tolto da ${KEY_ACTION_LABELS[o]}`);
  }
  return moved.length ? `${keyLabel(code)} → ${KEY_ACTION_LABELS[a]}. ${moved.join('; ')}.` : null;
}

/** "12' Novak · 54' Rahman (o.g.)" per team, so a player can see how the result happened. */
function goalTimeline(goals: Array<{ team: 0 | 1; scorer: string; minute: number; ownGoal: boolean }>, teams: [TeamIdentity, TeamIdentity]): string {
  if (!goals.length) return '';
  const side = (t: 0 | 1) =>
    goals
      .filter((g) => g.team === t)
      .map((g) => `${g.minute}′ ${escapeHtml(g.scorer)}${g.ownGoal ? ' (autogol)' : ''}`)
      .join(' · ') || '—';
  return `<div class="ft-goals" aria-label="Gol"><div><b>${escapeHtml(teams[0].short)}</b> ${side(0)}</div><div><b>${escapeHtml(teams[1].short)}</b> ${side(1)}</div></div>`;
}

/** One gentle suggestion for what to try next (never pushy, never a timer or streak). */
function nextStepHint(winner: 0 | 1 | null, difficulty?: Difficulty): string {
  const next: Partial<Record<Difficulty, string>> = { beginner: 'Facile', easy: 'Medio', medium: 'Difficile' };
  const text =
    winner === 0 && difficulty && next[difficulty]
      ? `Bravi! Pronti per una sfida più dura? Prova la difficoltà ${next[difficulty]}.`
      : winner === 1
        ? // Device-neutral on purpose: jockeying is a different button per control scheme (and absent on touch).
          "Consiglio: in difesa stai tra l'attaccante e la tua porta, e contrasta quando la palla si stacca dal suo piede."
        : '';
  return text ? `<p class="ft-hint">${text}</p>` : '';
}

/** Remap a controller action: a button does one thing, so the previous owner gets this action's old button. */
export function applyPadBinding(pad: Record<PadAction, number[]>, a: PadAction, btn: number): string | null {
  if (pad[a].includes(btn)) return null;
  const previous = pad[a][0];
  const owner = (Object.keys(pad) as PadAction[]).find((o) => o !== a && pad[o].includes(btn));
  pad[a] = [btn];
  if (!owner) return null;
  pad[owner] = previous !== undefined ? [previous] : [];
  return `${padLabel(btn)} → ${PAD_ACTION_LABELS[a]}. ${PAD_ACTION_LABELS[owner]} spostato su ${previous !== undefined ? padLabel(previous) : 'nessun pulsante'}.`;
}

/** "Open source" link to the repository (empty until the repository URL is configured). */
/**
 * The game's logo from the brand definition: the words of the first line stacked, with the emphasised
 * "XI" beside them. The visible letters are decorative (`aria-hidden`); screen readers get the full
 * name once. Only the menu's copy is a heading, so the page never has two top-level headings.
 */
function logoHtml(menu: boolean): string {
  const [words, emphasis] = BRAND.logoLines;
  const tag = menu ? 'h1' : 'div';
  return `<div class="logo"><${tag} class="mark"${menu ? '' : ' role="img"'} aria-label="${escapeHtml(BRAND.name)}"><span class="l1" aria-hidden="true">${words
    .split(' ')
    .map((w) => `<span>${escapeHtml(w)}</span>`)
    .join(
      '',
    )}</span><span class="l2" aria-hidden="true">${escapeHtml(emphasis)}</span></${tag}><span class="tag">${escapeHtml(BRAND.tagline)}</span>${menu ? '<span class="beam"></span>' : ''}</div>`;
}

function sourceLink(prefix: string): string {
  return typeof __REPO_URL__ === 'string' && __REPO_URL__
    ? `${prefix}<a href="${__REPO_URL__}" target="_blank" rel="noopener noreferrer">Codice aperto su GitHub</a>`
    : '';
}

const TOUCH_CAPABLE = () => typeof matchMedia === 'function' && matchMedia('(any-pointer: coarse)').matches;

const BASE = import.meta.env?.BASE_URL ?? './';
function teamOf(code: string): TeamIdentity {
  return clubByCode(code) ?? CLUBS[0];
}
function flagImg(t: TeamIdentity, size = ''): string {
  return t.flag
    ? `<img class="flag ${size}" src="${BASE}${t.flag}" alt="Stemma ${escapeHtml(t.name)}" loading="lazy" decoding="async">`
    : `<span class="flag ${size}" style="background:${t.primary}"></span>`;
}
let kitId = 0;
/** Small SVG shirt + shorts preview in the kit's colours and pattern (generic design). */
export function kitSvg(k: { shirt: string; secondary: string; shorts: string; socks: string; trim: string; pattern: string }): string {
  const id = `kit${kitId++}`;
  const pat: Record<string, string> = {
    stripes: `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="${k.shirt}"/><rect width="4" height="8" fill="${k.secondary}"/></pattern>`,
    hoops: `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="${k.shirt}"/><rect width="8" height="4" fill="${k.secondary}"/></pattern>`,
    checks: `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="${k.shirt}"/><rect width="4" height="4" fill="${k.secondary}"/><rect x="4" y="4" width="4" height="4" fill="${k.secondary}"/></pattern>`,
    halves: `<linearGradient id="${id}" x1="0" x2="1"><stop offset="0.5" stop-color="${k.secondary}"/><stop offset="0.5" stop-color="${k.shirt}"/></linearGradient>`,
    sash: `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0.42" stop-color="${k.shirt}"/><stop offset="0.42" stop-color="${k.secondary}"/><stop offset="0.58" stop-color="${k.secondary}"/><stop offset="0.58" stop-color="${k.shirt}"/></linearGradient>`,
  };
  const body = pat[k.pattern] ? `url(#${id})` : k.shirt;
  const sleeve = k.pattern === 'sleeves' ? k.secondary : body;
  return `<svg class="kit" viewBox="0 0 64 72" aria-hidden="true"><defs>${pat[k.pattern] ?? ''}</defs>
    <path d="M14 10 L2 22 L10 30 L16 25 Z" fill="${sleeve}" stroke="rgba(0,0,0,.35)"/><path d="M50 10 L62 22 L54 30 L48 25 Z" fill="${sleeve}" stroke="rgba(0,0,0,.35)"/>
    <path d="M14 10 Q24 6 26 6 Q32 12 38 6 Q40 6 50 10 L48 48 L16 48 Z" fill="${body}" stroke="rgba(0,0,0,.35)"/>
    <path d="M26 6 Q32 12 38 6" fill="none" stroke="${k.trim}" stroke-width="2.5"/>
    <path d="M16 50 L48 50 L47 64 L34 64 L32 58 L30 64 L17 64 Z" fill="${k.shorts}" stroke="rgba(0,0,0,.35)"/>
    <rect x="18" y="66" width="10" height="5" rx="1" fill="${k.socks}"/><rect x="36" y="66" width="10" height="5" rx="1" fill="${k.socks}"/></svg>`;
}
