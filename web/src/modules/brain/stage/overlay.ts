/**
 * The stage's DOM overlay, driven without React (W06-07): department labels
 * (and agent labels in focus, folder labels in the dive), the seats'
 * positions, the core orb's place and size, the keyboard ring, the hover
 * chip, the seat washes and the reduced-motion pulse rings.
 *
 * Positions come from the scene model's CPU mirror (`evalNode`), written as
 * transforms: on a scene build, then every frame while a transition, a hover
 * fade or the orb's own tween runs, and never while the stage idles.
 * Labels never move: they fade out when a move starts and back in at their
 * new places after 450 ms (§6.4), so at most 40 exist at any time (W06-25).
 */
import { CURVE, sampleLut } from '@/graph/scene/easing';
import { KIND, KIND_NAMES, type KindCode } from '@/graph/scene/model';
import type { BrainScene } from '@/graph/scene/brain-scene';
import type { BrainStage, StageMode } from '@/graph/scene/brain-stage';
import { FOLD } from '@/graph/layout/brain-focus';

/** At most this many DOM labels at once (W06-25). */
export const MAX_LABELS = 40;
/** Labels arrive this long after a focus starts (§6.4). */
export const LABEL_DELAY_MS = 450;
/** Folder labels arrive with the dive (§6.4: +400 ms). */
const FOLDER_LABEL_DELAY_MS = 400;
/** The orb: 0.40R across at rest, folded with the core in focus, 0.9R (radius) when open (§6.4). */
export const ORB = { rest: 0.4, open: 1.8 } as const;
const PULSE_RING_MS = 2000;

/** Words for a node's kind (the hover chip and the announcements). */
export const KIND_WORD: Record<string, string> = {
  nucleus: 'Brain',
  seat: 'Department',
  agent: 'Agent',
  more: 'More agents',
  skill: 'Skill',
  file: 'File',
  support: 'Support agent',
  folder: 'Folder',
  coreFile: 'File',
  page: 'File',
  pageFolder: 'Folder',
};

export type OverlayEls = {
  stage: HTMLElement;
  /** The graph layer (the engine's host): positions are relative to it. */
  layer: HTMLElement;
  overlay: HTMLElement;
  orb: HTMLElement;
  ring: HTMLElement;
  chip: HTMLElement;
  chipName: HTMLElement;
  chipKind: HTMLElement;
  live: HTMLElement;
};

/** A label for the node, from the scene's sources (the rest layout and the dive). */
export type LabelOf = (index: number) => string;

type Tween = { from: number; to: number; start: number; dur: number; curve: number };

export class StageOverlay {
  private els: OverlayEls;
  private stage: BrainStage;
  private labelOf: LabelOf;
  private seats: { el: HTMLElement; index: number }[] = [];
  private labels: HTMLElement[] = [];
  private washes: HTMLElement[] = [];
  private labelTimer: ReturnType<typeof setTimeout> | null = null;
  private pulseRings = new Set<ReturnType<typeof setTimeout>>();
  private orbScale: Tween = { from: 1, to: 1, start: -1e9, dur: 1, curve: CURVE.ease };
  private orbBase = 140;
  private placed = false;
  private hovered = -1;
  private tmp = new Float32Array(4);
  mode: StageMode = 'rest';
  private gone = false;

  /** The ring shows only while the keyboard drives the stage (focus-visible's rule). */
  private keyboard = false;
  private offModality: () => void;

  constructor(stage: BrainStage, els: OverlayEls, labelOf: LabelOf) {
    this.stage = stage;
    this.els = els;
    this.labelOf = labelOf;
    els.ring.hidden = true;
    els.chip.hidden = true;
    const onKey = () => {
      this.keyboard = true;
      if (stage.cursor < 0) stage.setCursor(stage.cursorPath()[0] ?? -1);
      else this.onCursor(stage.cursor);
    };
    const onPointer = () => {
      this.keyboard = false;
      els.ring.hidden = true;
    };
    const onFocus = () => {
      // Focus from the keyboard (Tab) shows where the cursor is; a click's focus doesn't.
      if (els.layer.querySelector('[data-kg-canvas]:focus-visible')) onKey();
    };
    const onBlur = () => {
      els.ring.hidden = true;
    };
    els.layer.addEventListener('keydown', onKey, true);
    els.layer.addEventListener('pointerdown', onPointer, true);
    els.layer.addEventListener('focusin', onFocus);
    els.layer.addEventListener('focusout', onBlur);
    this.offModality = () => {
      els.layer.removeEventListener('keydown', onKey, true);
      els.layer.removeEventListener('pointerdown', onPointer, true);
      els.layer.removeEventListener('focusin', onFocus);
      els.layer.removeEventListener('focusout', onBlur);
    };
  }

  setLabelOf(fn: LabelOf): void {
    this.labelOf = fn;
  }

  // ---- scene and mode ----

  /** A new scene: find the seats, lay the washes and labels, place everything. */
  onScene(scene: BrainScene): void {
    if (this.gone) return;
    const seatEls = new Map<string, HTMLElement>();
    this.els.overlay.querySelectorAll<HTMLElement>('[data-kg-seat]').forEach((el) => seatEls.set(el.dataset.kgSeat!, el));
    this.seats = [];
    scene.spec.nodes.forEach((n, i) => {
      if (scene.kind[i] !== KIND.seat) return;
      const el = seatEls.get(n.id);
      if (!el) return;
      el.style.width = `${2 * scene.rest.seatR}px`;
      el.style.height = `${2 * scene.rest.seatR}px`;
      el.style.transformOrigin = '50% 50%';
      this.seats.push({ el, index: i });
    });
    this.els.stage.toggleAttribute('data-phone', scene.rest.phone);
    this.orbBase = ORB.rest * scene.rest.R;
    this.els.orb.style.setProperty('--orb-d', `${this.orbBase}px`);
    this.layWashes(scene);
    this.showLabels(0);
    this.placed = false;
    this.place(true);
  }

  /**
   * The stage resized and the scene drew the same about its new centre (W06-04): move the washes
   * and labels that exist and place the rest, in the same frame, without rebuilding any element.
   */
  onShift(scene: BrainScene): void {
    if (this.gone) return;
    const { R, centre, seats } = scene.rest;
    const d = 1.8 * R;
    if (this.washes.length === seats.length) {
      seats.forEach((s, k) => {
        const x = centre.x + 0.62 * R * Math.cos(s.angle);
        const y = centre.y + 0.62 * R * Math.sin(s.angle);
        this.washes[k].style.transform = `translate(${x - d / 2}px, ${y - d / 2}px)`;
      });
    } else this.layWashes(scene);
    const specs = this.labelTimer === null ? this.labelSpecs().slice(0, MAX_LABELS) : null;
    if (specs && specs.length === this.labels.length) {
      specs.forEach((spec, k) => {
        const el = this.labels[k];
        el.style.transform = `translate(${spec.x}px, ${spec.y}px)`;
        if (spec.w) el.style.width = `${spec.w}px`;
      });
    } else if (specs) this.showLabels(0);
    this.placed = false;
    this.place(true);
  }

  /** The mode changed: fade the labels, tween the orb, and bring the new labels in. */
  onMode(mode: StageMode): void {
    if (this.gone) return;
    const T = this.stage.engine.sceneNow();
    const now = this.orbScaleAt(T);
    const to = mode === 'focus' ? FOLD.scale : mode === 'core' ? ORB.open / ORB.rest : 1;
    const reduced = this.stage.engine.reducedMotion;
    const durs = this.stage.engine.durations;
    const dur = mode === 'core' ? durs.page : mode === 'focus' ? durs.turn : this.mode === 'core' ? 420 : 600;
    this.orbScale = { from: now, to, start: T, dur: reduced ? 1 : dur, curve: mode === 'core' ? CURVE.enter : CURVE.ease };
    this.mode = mode;
    this.els.orb.dataset.mode = mode;
    for (const l of this.labels) l.toggleAttribute('data-hidden', true);
    this.showLabels(reduced ? 0 : mode === 'core' ? FOLDER_LABEL_DELAY_MS : LABEL_DELAY_MS);
    this.place(true);
  }

  private layWashes(scene: BrainScene): void {
    for (const w of this.washes) w.remove();
    this.washes = [];
    const { R, centre, seats } = scene.rest;
    const d = 1.8 * R;
    for (const s of seats) {
      const el = document.createElement('div');
      el.className = 'brain-wash';
      el.setAttribute('aria-hidden', 'true');
      el.dataset.kgPart = 'ground';
      const x = centre.x + 0.62 * R * Math.cos(s.angle);
      const y = centre.y + 0.62 * R * Math.sin(s.angle);
      el.style.width = `${d}px`;
      el.style.height = `${d}px`;
      el.style.transform = `translate(${x - d / 2}px, ${y - d / 2}px)`;
      el.style.setProperty('--wash', `var(${this.stage.engine.palette.tokens[8 + (s.index % 8)]})`);
      this.els.layer.insertBefore(el, this.els.layer.firstChild);
      this.washes.push(el);
    }
  }

  /** The labels of the current mode, faded in after `delay` ms. */
  private showLabels(delay: number): void {
    if (this.labelTimer) clearTimeout(this.labelTimer);
    this.labelTimer = null;
    const build = () => {
      this.labelTimer = null;
      if (this.gone) return;
      for (const l of this.labels) l.remove();
      this.labels = this.labelSpecs().slice(0, MAX_LABELS).map((spec) => {
        const el = document.createElement('div');
        el.className = 'brain-label';
        el.dataset.kgPart = 'label';
        el.dataset.kind = spec.kind;
        el.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'brain-label-name';
        name.textContent = spec.name;
        el.appendChild(name);
        if (spec.sub) {
          const sub = document.createElement('span');
          sub.className = 'brain-label-sub';
          sub.textContent = spec.sub;
          el.appendChild(sub);
        }
        el.style.transform = `translate(${spec.x}px, ${spec.y}px)`;
        if (spec.w) el.style.width = `${spec.w}px`;
        if (delay > 0) el.toggleAttribute('data-hidden', true);
        this.els.overlay.appendChild(el);
        return el;
      });
      if (delay > 0) {
        // One frame later, so the fade runs.
        requestAnimationFrame(() => this.labels.forEach((l) => l.toggleAttribute('data-hidden', false)));
      }
    };
    if (delay > 0) this.labelTimer = setTimeout(build, delay);
    else build();
  }

  /** Where each label goes in the current mode (stage px, top left of its box). */
  private labelSpecs(): { kind: string; name: string; sub: string; x: number; y: number; w?: number }[] {
    const scene = this.stage.scene;
    const m = this.stage.engine.model;
    if (!scene || !m) return [];
    const out: { kind: string; name: string; sub: string; x: number; y: number; w?: number }[] = [];
    const W = this.stage.engine.cssW;
    const H = this.stage.engine.cssH;
    const t = this.tmp;
    if (this.mode === 'rest') {
      for (const l of scene.rest.labels) if (l.visible) out.push({ kind: 'department', name: l.name, sub: l.sub, x: l.x, y: l.y, w: l.w });
      return out;
    }
    if (this.mode === 'focus') {
      const f = this.stage.focusLayout;
      const seat = scene.rest.seats[this.stage.focused];
      const label = scene.rest.labels[this.stage.focused];
      if (f && seat) {
        const fp = f.poses.get(seat.id);
        if (fp) {
          const w = Math.max(label?.w ?? 160, 160);
          out.push({ kind: 'department', name: seat.name, sub: label?.sub ?? '', x: fp.x - w / 2, y: fp.y + scene.rest.seatR + 10, w });
        }
        // Agent labels, under their dots (only in focus, W06-25), no wider than the gap to the next dot.
        for (const row of f.rows) {
          if (row.kind !== 'agents') continue;
          const xs = row.ids.map((id) => {
            const i = m.index.get(id);
            return i === undefined ? NaN : m.target(i, t)[0];
          });
          row.ids.forEach((id, k) => {
            const i = m.index.get(id);
            if (i === undefined) return;
            m.target(i, t);
            if (t[3] < 0.05) return;
            const gap = Math.min(k > 0 ? Math.abs(xs[k] - xs[k - 1]) : Infinity, k < xs.length - 1 ? Math.abs(xs[k + 1] - xs[k]) : Infinity);
            const name = this.labelOf(i);
            const w = Math.min(140, Math.max(40, name.length * 6.4), Number.isFinite(gap) ? gap - 8 : 140);
            out.push({ kind: 'agent', name, sub: '', x: W / 2 + t[0] - w / 2, y: H / 2 + t[1] + 9, w });
          });
        }
        // "+N": the agents the fan leaves out.
        const more = m.index.get(`more:${seat.id}`);
        if (more !== undefined && m.target(more, t)[3] > 0.05) {
          const name = this.labelOf(more);
          out.push({ kind: 'agent', name, sub: '', x: W / 2 + t[0] - 20, y: H / 2 + t[1] + 9, w: 40 });
        }
      }
      return out;
    }
    // The dive: folder labels outside their clusters.
    const core = scene.core;
    if (core) {
      for (const fo of core.folders) {
        const w = Math.min(160, Math.max(48, fo.label.length * 8));
        const r = fo.clusterR + 14;
        const x = fo.x + r * Math.cos(fo.angle);
        const y = fo.y + r * Math.sin(fo.angle);
        out.push({ kind: 'folder', name: fo.label, sub: `${fo.count} files`, x: x - w / 2 + (Math.cos(fo.angle) * w) / 2, y: y - 14 + Math.sin(fo.angle) * 14, w });
      }
    }
    return out;
  }

  // ---- per frame ----

  private orbScaleAt(T: number): number {
    const tw = this.orbScale;
    const k = sampleLut(this.stage.engine.ease.values, tw.curve, (T - tw.start) / Math.max(1, tw.dur));
    return tw.from + (tw.to - tw.from) * k;
  }

  /** Called after every frame the engine draws: does nothing unless something moves. */
  onFrame(): void {
    this.place(false);
  }

  private place(force: boolean): void {
    const m = this.stage.engine.model;
    const scene = this.stage.scene;
    if (!m || !scene) return;
    const T = this.stage.engine.sceneNow();
    const tweening = T < this.orbScale.start + this.orbScale.dur + 32;
    const moving = m.moving(T + 32) || m.hoverMoving(T);
    if (!force && this.placed && !moving && !tweening) return;
    this.placed = !moving && !tweening;
    const W = this.stage.engine.cssW / 2;
    const H = this.stage.engine.cssH / 2;
    const t = this.tmp;
    const seatR = scene.rest.seatR;
    for (const s of this.seats) {
      m.evalNode(s.index, T, t);
      const [dimA] = m.hoverNow(s.index, T);
      // The box is 2 seatR at scale 1 (set on the scene); the transform scales it about its centre.
      s.el.style.transform = `translate(${W + t[0] - seatR}px, ${H + t[1] - seatR}px) scale(${t[2]})`;
      s.el.style.opacity = String(Math.min(1, t[3]) * dimA);
    }
    const nucleus = scene.kind.indexOf(KIND.nucleus);
    if (nucleus >= 0) {
      m.evalNode(nucleus, T, t);
      this.els.orb.style.transform = `translate(${W + t[0]}px, ${H + t[1]}px) scale(${this.orbScaleAt(T)})`;
    }
    this.placeRing(T);
    if (this.hovered >= 0) this.placeChip(this.hovered, T);
  }

  // ---- the keyboard ring and the hover chip ----

  onCursor(i: number): void {
    const ring = this.els.ring;
    if (i < 0 || !this.keyboard) {
      ring.hidden = true;
      return;
    }
    ring.hidden = false;
    this.placeRing(this.stage.engine.sceneNow());
    const m = this.stage.engine.model;
    if (m) this.announce(`${this.labelOf(i)}, ${KIND_WORD[KIND_NAMES[m.kind[i] as KindCode]] ?? 'node'}`);
  }

  private placeRing(T: number): void {
    const i = this.stage.cursor;
    const m = this.stage.engine.model;
    if (i < 0 || !m || this.els.ring.hidden) return;
    const t = this.tmp;
    m.evalNode(i, T, t);
    const kind = m.kind[i];
    const r = (kind === KIND.nucleus ? this.orbBase / 2 : m.hitR[i] * t[2]) + 5;
    const s = kind === KIND.nucleus ? this.orbScaleAt(T) : 1;
    this.els.ring.style.width = `${2 * r}px`;
    this.els.ring.style.height = `${2 * r}px`;
    this.els.ring.style.transform = `translate(${this.stage.engine.cssW / 2 + t[0] - r}px, ${this.stage.engine.cssH / 2 + t[1] - r}px) scale(${s})`;
  }

  /** The hover chip: the node's name and kind beside it (no React, W06-07). */
  onHover(i: number): void {
    this.hovered = i;
    const chip = this.els.chip;
    const m = this.stage.engine.model;
    if (i < 0 || !m || m.kind[i] === KIND.nucleus || m.kind[i] === KIND.seat) {
      chip.hidden = true;
      return;
    }
    this.els.chipName.textContent = this.labelOf(i);
    this.els.chipKind.textContent = KIND_WORD[KIND_NAMES[m.kind[i] as KindCode]] ?? '';
    chip.hidden = false;
    this.placeChip(i, this.stage.engine.sceneNow());
  }

  private placeChip(i: number, T: number): void {
    const m = this.stage.engine.model;
    if (!m) return;
    const t = this.tmp;
    m.evalNode(i, T, t);
    const chip = this.els.chip;
    const W = this.stage.engine.cssW;
    const H = this.stage.engine.cssH;
    const w = chip.offsetWidth || 160;
    const h = chip.offsetHeight || 44;
    let x = W / 2 + t[0] + m.hitR[i] * t[2] + 12;
    let y = H / 2 + t[1] - h / 2;
    if (x + w > W - 8) x = W / 2 + t[0] - m.hitR[i] * t[2] - 12 - w;
    x = Math.max(8, x);
    y = Math.min(H - h - 8, Math.max(8, y));
    chip.style.transform = `translate(${x}px, ${y}px)`;
  }

  /** A polite announcement for screen readers (the cursor's node). */
  announce(text: string): void {
    this.els.live.textContent = text;
  }

  // ---- the ingest pulse under reduced motion ----

  /** A static highlight ring on a department's seat (or the core) for 2 s (§6.5). */
  pulseRing(dept: number): void {
    const scene = this.stage.scene;
    const m = this.stage.engine.model;
    if (!scene || !m) return;
    let i = -1;
    for (let k = 0; k < scene.kind.length; k++) if (scene.kind[k] === (dept >= 0 ? KIND.seat : KIND.nucleus) && (dept < 0 || scene.dept[k] === dept)) i = k;
    if (i < 0) return;
    const t = m.evalNode(i, this.stage.engine.sceneNow(), this.tmp);
    const r = (dept >= 0 ? scene.rest.seatR : this.orbBase / 2) + 6;
    const el = document.createElement('div');
    el.className = 'brain-pulse-ring';
    el.dataset.kgPart = 'pulse';
    el.setAttribute('aria-hidden', 'true');
    el.style.width = `${2 * r}px`;
    el.style.height = `${2 * r}px`;
    el.style.transform = `translate(${this.stage.engine.cssW / 2 + t[0] - r}px, ${this.stage.engine.cssH / 2 + t[1] - r}px)`;
    this.els.overlay.appendChild(el);
    const timer = setTimeout(() => {
      this.pulseRings.delete(timer);
      el.remove();
    }, PULSE_RING_MS);
    this.pulseRings.add(timer);
  }

  /** How many labels are in the DOM now (the clutter rule). */
  get labelCount(): number {
    return this.labels.length;
  }

  destroy(): void {
    this.gone = true;
    this.offModality();
    if (this.labelTimer) clearTimeout(this.labelTimer);
    for (const t of this.pulseRings) clearTimeout(t);
    for (const l of this.labels) l.remove();
    for (const w of this.washes) w.remove();
  }
}
