/**
 * The tree card's imperative DOM (W07 §5.5, §5.8), driven without React so a
 * hover sweep renders nothing (W06-07's rule): the hover chip, the keyboard
 * ring, reduced motion's static highlight rings, and the lean.
 *
 * - The chip shows the hovered node's name, `Domain / Group`, owners and when
 *   it was first seen ("about" when the date is approximate).
 * - The lean: the scene leans up to 6 px toward the pointer, eased over
 *   `--dur-lift`. Off under reduced motion.
 *
 * Nothing here writes an attribute or an inline style while the pointer
 * moves: the chip and the lean move through the Web Animations API and the
 * chip's words change as text data. Any attribute or inline-style change on
 * the page makes Chrome restyle the whole document for the kit's `:has()`
 * rules (L-W08-1), which on a 400-skill page (its grid and screen-reader
 * table) took a hover frame past 50 ms.
 */
import { HOOKS } from '@/graph/scene/hooks';
import type { SkillsStage } from './stage';

export type ChipInfo = { name: string; path: string; meta: string };
export type OverlayEls = {
  card: HTMLElement;
  lean: HTMLElement;
  chip: HTMLElement;
  chipName: HTMLElement;
  chipPath: HTMLElement;
  chipMeta: HTMLElement;
  ring: HTMLElement;
  rings: HTMLElement;
};

export const LEAN_PX = 6;

export class SkillsOverlay {
  private els: OverlayEls;
  private stage: SkillsStage;
  private info: (i: number) => ChipInfo | null;
  private tmp = new Float32Array(4);
  private leanOn = false;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private texts: { name: Text; path: Text; meta: Text };
  private chipAnim: Animation | null = null;
  private leanAnim: Animation | null = null;
  private leanAt = 'translate(0px, 0px)';
  private chipShown = false;
  /** --dur-lift (ms), read once. */
  private durLift = 180;
  private cleanup: (() => void)[] = [];

  constructor(els: OverlayEls, stage: SkillsStage, info: (i: number) => ChipInfo | null) {
    this.els = els;
    this.stage = stage;
    this.info = info;
    // One text node per line, written as data from here on.
    const text = (el: HTMLElement) => {
      el.textContent = '';
      const t = document.createTextNode('');
      el.appendChild(t);
      return t;
    };
    this.texts = { name: text(els.chipName), path: text(els.chipPath), meta: text(els.chipMeta) };
    els.chip.hidden = false;
    this.durLift = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-lift')) || 180;
    const move = (e: PointerEvent) => this.lean(e);
    const leave = () => this.unlean();
    els.card.addEventListener('pointermove', move, { passive: true });
    els.card.addEventListener('pointerleave', leave, { passive: true });
    this.cleanup.push(() => {
      els.card.removeEventListener('pointermove', move);
      els.card.removeEventListener('pointerleave', leave);
    });
  }

  setInfo(info: (i: number) => ChipInfo | null): void {
    this.info = info;
  }

  /** Show the chip at instance i (or hide it with -1). */
  hover(i: number): void {
    const inf = i >= 0 ? this.info(i) : null;
    // Test builds: the lit chain on the host, for the specs (an attribute write, so never in production).
    if (HOOKS) {
      const m = this.stage.engine.model;
      const host = this.stage.engine.host;
      if (m && i >= 0) {
        const chain: string[] = [];
        for (let j = 0; j < m.n; j++) if (m.state[j] & 2) chain.push(m.ids[j]);
        host.setAttribute('data-hover', m.ids[i] ?? '');
        host.setAttribute('data-chain', chain.join(' '));
      } else {
        host.removeAttribute('data-hover');
        host.removeAttribute('data-chain');
      }
    }
    if (!inf) {
      if (this.chipShown) this.place('translate(-9999px, -9999px)', 0);
      this.chipShown = false;
      return;
    }
    const p = this.stage.targetPx(i, this.tmp);
    this.texts.name.data = inf.name;
    this.texts.path.data = inf.path;
    this.texts.meta.data = inf.meta;
    // Above the node, flipped below near the top; kept inside the card.
    const w = this.els.card.clientWidth;
    const below = p[1] < 90;
    this.place(`translate(${Math.round(Math.min(Math.max(p[0], 120), w - 120))}px, ${Math.round(p[1] + (below ? 14 : -14))}px) translate(-50%, ${below ? '0%' : '-100%'})`, 1);
    this.chipShown = true;
  }

  /** The chip's place and visibility, held by a finished animation (no attribute or style write). */
  private place(transform: string, opacity: number): void {
    const prev = this.chipAnim;
    this.chipAnim = this.els.chip.animate([{ transform, opacity }], { duration: 0, fill: 'forwards' });
    prev?.cancel();
  }

  /** The keyboard ring round instance i (or none). */
  cursor(i: number): void {
    const ring = this.els.ring;
    if (i < 0) {
      ring.hidden = true;
      return;
    }
    const p = this.stage.targetPx(i, this.tmp);
    const r = Math.max(8, (this.stage.engine.model?.radius[i] ?? 4) * Math.max(0.35, p[2]) + 6);
    ring.hidden = false;
    ring.style.width = ring.style.height = `${Math.round(r * 2)}px`;
    ring.style.transform = `translate(${Math.round(p[0] - r)}px, ${Math.round(p[1] - r)}px)`;
  }

  /** Reduced motion: a static highlight ring round instance i for ms, then gone (no animation). */
  ring(i: number, ms: number): void {
    const p = this.stage.targetPx(i, this.tmp);
    const r = Math.max(9, (this.stage.engine.model?.radius[i] ?? 4) * 3);
    const el = document.createElement('span');
    el.className = 'sk-static-ring';
    el.setAttribute('data-testid', 'skills-static-ring');
    el.style.width = el.style.height = `${Math.round(r * 2)}px`;
    el.style.transform = `translate(${Math.round(p[0] - r)}px, ${Math.round(p[1] - r)}px)`;
    this.els.rings.appendChild(el);
    const t = setTimeout(() => {
      el.remove();
      this.timers.delete(t);
    }, ms);
    this.timers.add(t);
  }

  private lean(e: PointerEvent): void {
    if (this.stage.reduced) return;
    const rect = this.els.card.getBoundingClientRect();
    const dx = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const dy = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    this.leanTo(`translate(${(dx * 2 * LEAN_PX).toFixed(2)}px, ${(dy * 2 * LEAN_PX).toFixed(2)}px)`);
    this.leanOn = true;
  }

  private unlean(): void {
    if (!this.leanOn) return;
    this.leanOn = false;
    this.leanTo('translate(0px, 0px)');
  }

  /** Ease the lean layer to a transform over --dur-lift, from where it is now. */
  private leanTo(to: string): void {
    if (to === this.leanAt) return;
    const el = this.els.lean;
    const from = this.leanAnim ? getComputedStyle(el).transform : this.leanAt;
    const prev = this.leanAnim;
    const dur = this.durLift;
    this.leanAnim = el.animate([{ transform: from === 'none' ? 'translate(0px, 0px)' : from }, { transform: to }], { duration: dur, easing: 'cubic-bezier(0.2, 0, 0, 1)', fill: 'forwards' });
    prev?.cancel();
    this.leanAt = to;
  }

  /** The lean layer's offset now (px), for the specs. */
  leanOffset(): [number, number] {
    const m = new DOMMatrixReadOnly(getComputedStyle(this.els.lean).transform);
    return [m.m41, m.m42];
  }

  destroy(): void {
    this.chipAnim?.cancel();
    this.leanAnim?.cancel();
    for (const t of this.timers) clearTimeout(t);
    for (const c of this.cleanup) c();
  }
}
