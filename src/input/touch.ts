/*
 * Copyright (c) 2026 Christopher Guindon
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * Touch controls for phones and tablets — designed for thumbs rather than copied from the keyboard:
 * - Left half: a floating virtual joystick that appears where the thumb lands. Pushing it to the
 *   rim sprints (no separate sprint button).
 * - Right: three large contextual buttons. Attacking: TIRA (hold to charge), PASSA (SOCCER U13: tap to
 *   pass, hold for a cross, longer hold = longer cross) and FILTRANTE (through ball, hold for a longer
 *   one). Defending: CONTRASTO, CAMBIA (switch player) and SCIVOLATA (slide tackle).
 * - A pause button. Gestures are blocked from scrolling / zooming the page during play.
 * Same game rules as every other device: these only produce the standard InputFrame actions.
 */
export type TouchAction = 'shoot' | 'pass' | 'through' | 'tackle' | 'switch' | 'lob';

const RADIUS = 56; // px: joystick throw
const DEAD = 0.12;
const SPRINT_AT = 0.92;
/** ms: holding PASSA longer than this turns the pass into a cross (a lob, charged from that moment). */
export const CROSS_HOLD_MS = 260;

export class TouchControls {
  readonly el: HTMLElement;
  /** Joystick vector in screen space (x right, y up), magnitude 0..1. */
  readonly move = { x: 0, y: 0 };
  sprint = false;
  /** Whether the human's team is defending (switches button labels / actions). */
  defending = false;
  private down = new Set<TouchAction>();
  private tapped = new Set<TouchAction>();
  private stickId: number | null = null;
  private origin = { x: 0, y: 0 };
  private base: HTMLElement;
  private knob: HTMLElement;
  private buttons: HTMLButtonElement[] = [];
  /** PASSA is being held: when it went down, and whether it has already become a cross. */
  private passHold: { t: number; cross: boolean; timer: ReturnType<typeof setTimeout> | null } | null = null;
  private visible = false;
  onPause: (() => void) | null = null;
  /** Timestamp of the latest touch input (for latency diagnostics; consumed by the input poll). */
  lastEventT = 0;

  constructor(parent: HTMLElement) {
    const el = document.createElement('div');
    el.className = 'touch';
    el.hidden = true;
    el.innerHTML = `
      <div class="touch-stick-zone"><div class="touch-base"><div class="touch-knob"></div></div></div>
      <div class="touch-buttons">
        <button class="tb tb-a" data-slot="0"><span></span><small></small></button>
        <button class="tb tb-b" data-slot="1"><span></span><small></small></button>
        <button class="tb tb-c" data-slot="2"><span></span><small></small></button>
      </div>
      <button class="touch-pause" aria-label="Pausa">❚❚</button>`;
    parent.appendChild(el);
    this.el = el;
    this.base = el.querySelector('.touch-base')!;
    this.knob = el.querySelector('.touch-knob')!;
    this.buttons = [...el.querySelectorAll<HTMLButtonElement>('.tb')];
    const zone = el.querySelector<HTMLElement>('.touch-stick-zone')!;
    zone.addEventListener('pointerdown', (e) => this.stickStart(e));
    zone.addEventListener('pointermove', (e) => this.stickMove(e));
    zone.addEventListener('pointerup', (e) => this.stickEnd(e));
    zone.addEventListener('pointercancel', (e) => this.stickEnd(e));
    for (const b of this.buttons) {
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try {
          b.setPointerCapture(e.pointerId);
        } catch {
          // The pointer is already gone (a very quick tap): the press still counts.
        }
        const a = this.actionFor(+b.dataset.slot!);
        this.lastEventT = e.timeStamp || performance.now();
        b.classList.add('on');
        if (a === 'pass') {
          this.passDown(b);
          return;
        }
        this.down.add(a);
        this.tapped.add(a);
      });
      const up = (e: PointerEvent) => {
        e.preventDefault();
        if (this.passHold && +b.dataset.slot! === 1) this.passUp(b);
        for (const a of ['shoot', 'pass', 'through', 'tackle', 'switch', 'lob'] as TouchAction[]) if (this.slotOf(a) === +b.dataset.slot!) this.down.delete(a);
        b.classList.remove('on', 'cross');
      };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
    }
    el.querySelector('.touch-pause')!.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.onPause?.();
    });
    // No page scroll / pinch-zoom / double-tap zoom while the controls are up.
    el.addEventListener(
      'touchstart',
      (e) => {
        if (this.visible) e.preventDefault();
      },
      { passive: false },
    );
    el.addEventListener(
      'touchmove',
      (e) => {
        if (this.visible) e.preventDefault();
      },
      { passive: false },
    );
    document.addEventListener('gesturestart', (e) => {
      if (this.visible) e.preventDefault();
    });
    this.relabel();
  }

  /** Touch-capable device with a coarse pointer (phone / tablet). */
  static isTouchDevice(): boolean {
    return (navigator.maxTouchPoints > 0 || 'ontouchstart' in window) && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  }

  /** Player preferences: button size and a mirrored (left-handed) layout. */
  setPrefs(size: 'small' | 'normal' | 'large', leftHanded: boolean): void {
    this.el.classList.toggle('size-small', size === 'small');
    this.el.classList.toggle('size-large', size === 'large');
    this.el.classList.toggle('left-handed', leftHanded);
  }

  show(on: boolean): void {
    if (on === this.visible) return;
    this.visible = on;
    this.el.hidden = !on;
    if (!on) this.reset();
  }

  /** PASSA pressed: nothing happens yet; past {@link CROSS_HOLD_MS} it becomes a cross that charges until release. */
  private passDown(b: HTMLButtonElement): void {
    this.cancelPassHold();
    const hold = { t: performance.now(), cross: false, timer: null as ReturnType<typeof setTimeout> | null };
    hold.timer = setTimeout(() => {
      hold.timer = null;
      if (this.passHold !== hold) return;
      hold.cross = true;
      this.down.add('lob');
      this.tapped.add('lob');
      b.classList.add('cross');
    }, CROSS_HOLD_MS);
    this.passHold = hold;
  }
  /** PASSA released: a short press is a pass; a long one lets the cross go (the lob is released). */
  private passUp(b: HTMLButtonElement): void {
    const hold = this.passHold!;
    this.cancelPassHold();
    if (hold.cross) this.down.delete('lob');
    else this.tapped.add('pass');
    b.classList.remove('cross');
  }
  private cancelPassHold(): void {
    if (this.passHold?.timer) clearTimeout(this.passHold.timer);
    this.passHold = null;
  }

  private reset(): void {
    this.cancelPassHold();
    this.down.clear();
    this.tapped.clear();
    this.stickId = null;
    this.move.x = this.move.y = 0;
    this.sprint = false;
    this.base.classList.remove('active');
    for (const b of this.buttons) b.classList.remove('on');
  }

  setDefending(d: boolean): void {
    if (d === this.defending) return;
    this.defending = d;
    // Release anything held across the switch so a held "shoot" doesn't become a held "tackle".
    this.cancelPassHold();
    this.down.clear();
    for (const b of this.buttons) b.classList.remove('on', 'cross');
    this.relabel();
  }

  private actionFor(slot: number): TouchAction {
    return (this.defending ? ['tackle', 'switch', 'lob'] : ['shoot', 'pass', 'through'])[slot] as TouchAction;
  }
  private slotOf(a: TouchAction): number {
    // Attacking "lob" is PASSA held (a cross); defending "lob" is the Scivolata button (slide tackle).
    return ({ shoot: 0, tackle: 0, pass: 1, switch: 1, through: 2, lob: this.defending ? 2 : 1 } as Record<TouchAction, number>)[a];
  }
  private relabel(): void {
    const labels = this.defending ? ['Contrasto', 'Cambia', 'Scivolata'] : ['Tira', 'Passa', 'Filtrante'];
    const subs = this.defending ? ['', '', ''] : ['tieni: più forte', 'tieni: cross', 'nello spazio'];
    this.buttons.forEach((b, i) => {
      b.querySelector('span')!.textContent = labels[i];
      b.querySelector('small')!.textContent = subs[i];
    });
  }

  /** Held this frame (or tapped since the last poll). PASSA held long = "lob" (a cross). */
  isDown(a: TouchAction): boolean {
    return this.down.has(a) || this.tapped.has(a);
  }
  endPoll(): void {
    this.tapped.clear();
  }

  private stickStart(e: PointerEvent): void {
    if (this.stickId !== null) return;
    e.preventDefault();
    this.stickId = e.pointerId;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.origin.x = e.clientX;
    this.origin.y = e.clientY;
    this.base.style.left = `${e.clientX}px`;
    this.base.style.top = `${e.clientY}px`;
    this.base.classList.add('active');
    this.stickMove(e);
  }
  private stickMove(e: PointerEvent): void {
    if (e.pointerId !== this.stickId) return;
    e.preventDefault();
    this.lastEventT = e.timeStamp || performance.now();
    let dx = (e.clientX - this.origin.x) / RADIUS,
      dy = (e.clientY - this.origin.y) / RADIUS;
    const m = Math.hypot(dx, dy);
    if (m > 1) {
      dx /= m;
      dy /= m;
    }
    const mag = Math.min(1, m);
    // Dead zone with a rescaled response so small thumb movements still give fine control.
    const k = mag < DEAD ? 0 : (mag - DEAD) / (1 - DEAD) / Math.max(mag, 1e-6);
    this.move.x = dx * k;
    this.move.y = -dy * k;
    this.sprint = mag >= SPRINT_AT;
    this.knob.style.transform = `translate(${dx * RADIUS}px, ${dy * RADIUS}px)`;
    this.knob.classList.toggle('sprint', this.sprint);
  }
  private stickEnd(e: PointerEvent): void {
    if (e.pointerId !== this.stickId) return;
    this.stickId = null;
    this.move.x = this.move.y = 0;
    this.sprint = false;
    this.knob.style.transform = '';
    this.knob.classList.remove('sprint');
    this.base.classList.remove('active');
  }
}
