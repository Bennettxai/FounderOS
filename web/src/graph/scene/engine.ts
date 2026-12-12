/**
 * The scene engine: one canvas, one scene model, one renderer, one loop.
 * No React: hover, focus and selection never cause a React render (W06-07).
 *
 * - Renderer: WebGL2, else the Canvas 2D fallback (W06-08). On
 *   `webglcontextlost`, or the first frame that finds the context lost, it swaps to 2D on a fresh canvas and
 *   keeps the scene, the hover, the focus and the selection.
 * - Loop: it draws only when something moves, and runs only while the stage
 *   is on screen, the document is visible and motion is allowed, or while a
 *   transition runs (W06-44). Otherwise it draws one last frame and stops.
 * - Resize: a ResizeObserver resizes the backing store (pixel ratio capped at
 *   2) and draws in the same callback, so a resize never shows a blank frame.
 * - Tokens: the palette and the easing curves are read on start and again
 *   when the ground or accent changes, never per frame.
 * - Hit testing: a 32 px grid on target positions (W06-06), with a 40 ms
 *   hover intent delay (§6.3).
 */
import { isReducedMotion } from '@/hooks/use-reduced-motion';
import { observeTokens } from '../engine/tokens';
import { Canvas2DRenderer } from './canvas2d';
import { EasingLut, parseDuration, readEaseTokens } from './easing';
import { WebGL2Renderer } from './gl/renderer';
import { HitGrid } from './hit-grid';
import { HOOKS, installStats, type KgStats } from './hooks';
import { FLAG, SPARK_SLOTS, SceneModel, type Pose, type SceneSpec, type Timing } from './model';
import { readPalette, type Palette } from './palette';
import { resolveSprites, type SpriteSet } from './sprites';
import { cappedDpr, type FrameValues, type RendererKind, type SceneRenderer } from './renderer';

/** One turn of the constellation per 150 s (M07's ROTATION_S). */
export const ROTATION_S = 150;
export const HOVER_INTENT_MS = 40;
/** Particles start this long after the entrance begins (§6.4). */
export const PARTICLES_AFTER_MS = 1200;
const REBASE_MS = 600_000;
const RING = 8192;

/** A fixed ring of samples, so the stats never grow the heap. */
class Samples {
  private buf = new Float32Array(RING);
  private count = 0;
  private at = 0;
  push(v: number) {
    this.buf[this.at] = v;
    this.at = (this.at + 1) % RING;
    if (this.count < RING) this.count++;
  }
  clear() {
    this.count = 0;
    this.at = 0;
  }
  list(): number[] {
    const out: number[] = [];
    const start = (this.at - this.count + RING) % RING;
    for (let k = 0; k < this.count; k++) out.push(this.buf[(start + k) % RING]);
    return out;
  }
}

export type EngineOptions = {
  /** Force a renderer (test builds: ?kgRenderer=). */
  renderer?: RendererKind | null;
  /** Freeze the clock at this time in ms (test builds: ?kgTime=). */
  frozenTime?: number | null;
  /** Test builds: false holds the idle particles back (?kgParticles=0). */
  particles?: boolean;
  deptColours?: readonly (string | null)[];
  onResize?: (w: number, h: number) => void;
  onHover?: (index: number) => void;
  onClick?: (index: number, ev: MouseEvent) => void;
  onRenderer?: (kind: RendererKind) => void;
  onFrame?: () => void;
};

/** How long after the last size change a live resize counts as over (ms). */
const RESIZE_HOLD_MS = 150;

export class SceneEngine {
  readonly host: HTMLElement;
  canvas: HTMLCanvasElement;
  renderer: SceneRenderer;
  model: SceneModel | null = null;
  readonly ease: EasingLut;
  palette: Palette;
  cssW = 1;
  cssH = 1;
  private opts: EngineOptions;
  private epoch = performance.now();
  private raf = 0;
  private visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
  private onScreen = true;
  private reduced = isReducedMotion();
  private grid = new HitGrid();
  private gridDirty = true;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private pending = -2;
  private particlesStart = -1e9;
  private needsDraw = true;
  private stats: KgStats | null = null;
  private cpu = new Samples();
  private gpu = new Samples();
  private cleanups: (() => void)[] = [];
  private destroyed = false;
  private frozen: number | null;
  /** Durations from the kit's tokens. */
  durations = { colour: 150, lift: 180, arrive: 420, page: 560, turn: 720, pulse: 900 };

  constructor(host: HTMLElement, opts: EngineOptions = {}) {
    this.host = host;
    this.opts = opts;
    this.frozen = opts.frozenTime ?? null;
    this.ease = new EasingLut(readEaseTokens());
    this.readDurations();
    this.palette = readPalette(opts.deptColours ?? []);
    const r = host.getBoundingClientRect();
    this.cssW = Math.max(1, r.width);
    this.cssH = Math.max(1, r.height);
    this.canvas = this.makeCanvas();
    const t0 = performance.now();
    this.renderer = this.makeRenderer(opts.renderer ?? null);
    if (HOOKS) performance.measure('kg:renderer-init', { start: t0, duration: performance.now() - t0 });
    this.stats = installStats();
    if (HOOKS && this.stats) {
      const s = this.stats;
      Object.defineProperty(s, 'cpu', { configurable: true, get: () => this.cpu.list() });
      Object.defineProperty(s, 'gpu', { configurable: true, get: () => this.gpu.list() });
      Object.defineProperty(s, 'edgesByKind', { configurable: true, get: () => (this.model ? this.model.visibleEdgesByKind(this.sceneNow()) : {}) });
      s.reset = () => {
        this.cpu.clear();
        this.gpu.clear();
        s.uniformWritesMax = 0;
        s.drawCallsMax = 0;
        s.layout = [];
        s.actions = [];
      };
      s.renderer = this.renderer.kind;
    }
    this.listen();
  }

  // ---- setup ----

  private readDurations() {
    const cs = getComputedStyle(document.documentElement);
    const d = (name: string, fallback: number) => parseDuration(cs.getPropertyValue(name), fallback);
    this.durations = {
      colour: d('--dur-colour', 150),
      lift: d('--dur-lift', 180),
      arrive: d('--dur-arrive', 420),
      page: d('--dur-page', 560),
      turn: d('--kg-dur-turn', 720),
      pulse: d('--kg-dur-pulse', 900),
    };
  }

  private makeCanvas(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.setAttribute('data-kg-canvas', '');
    c.style.position = 'absolute';
    c.style.inset = '0';
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.display = 'block';
    c.style.touchAction = 'pan-y';
    c.tabIndex = 0;
    this.host.appendChild(c);
    return c;
  }

  private makeRenderer(force: RendererKind | null): SceneRenderer {
    let r: SceneRenderer;
    if (force !== '2d') {
      try {
        r = new WebGL2Renderer(this.canvas);
        this.canvas.addEventListener('webglcontextlost', this.onContextLost);
      } catch {
        // No WebGL2: a 2D context needs a fresh canvas.
        this.canvas.remove();
        this.canvas = this.makeCanvas();
        r = new Canvas2DRenderer(this.canvas);
      }
    } else {
      r = new Canvas2DRenderer(this.canvas);
    }
    this.host.setAttribute('data-renderer', r.kind);
    r.setPalette(this.palette);
    r.setEasing(this.ease);
    r.resize(this.cssW, this.cssH, window.devicePixelRatio);
    this.opts.onRenderer?.(r.kind);
    return r;
  }

  private onContextLost = (e: Event) => {
    e.preventDefault();
    this.switchTo2D();
  };

  /** Swap to the Canvas 2D fallback on a fresh canvas, keeping the scene and its state; draws at once. */
  switchTo2D(): void {
    if (this.renderer.kind === '2d') return;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    const old = this.canvas;
    this.canvas = this.makeCanvas();
    this.bindPointer(this.canvas);
    old.remove();
    try {
      this.renderer.destroy();
    } catch {
      // A lost context can't free anything.
    }
    this.renderer = new Canvas2DRenderer(this.canvas);
    this.host.setAttribute('data-renderer', '2d');
    this.renderer.setPalette(this.palette);
    this.renderer.setEasing(this.ease);
    this.renderer.resize(this.cssW, this.cssH, window.devicePixelRatio);
    if (this.model) this.renderer.setScene(this.model);
    if (HOOKS && this.stats) this.stats.renderer = '2d';
    this.opts.onRenderer?.('2d');
    this.drawNow();
  }

  private listen() {
    // A change of visibility draws one last frame, then the loop stops (W06-44).
    const onVis = () => {
      this.visible = document.visibilityState !== 'hidden';
      this.kick(true);
    };
    document.addEventListener('visibilitychange', onVis);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', onVis));

    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      this.onScreen = e.isIntersecting;
      this.kick(true);
    });
    io.observe(this.host);
    this.cleanups.push(() => io.disconnect());

    const ro = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1].contentRect;
      this.resizeTo(box.width, box.height, true);
    });
    ro.observe(this.host);
    this.cleanups.push(() => ro.disconnect());

    const readMotion = () => {
      const was = this.reduced;
      this.reduced = isReducedMotion();
      if (was !== this.reduced) this.pushSceneValues();
      this.kick();
    };
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    mq?.addEventListener?.('change', readMotion);
    const mo = new MutationObserver(readMotion);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    this.cleanups.push(() => {
      mq?.removeEventListener?.('change', readMotion);
      mo.disconnect();
    });

    this.cleanups.push(
      observeTokens(() => {
        this.palette = readPalette(this.opts.deptColours ?? []);
        this.renderer.setPalette(this.palette);
        if (this.ease.update(readEaseTokens())) this.renderer.setEasing(this.ease);
        this.readDurations();
        this.pushSceneValues();
        this.kick(true);
      }),
    );
    this.bindPointer(this.canvas);
  }

  private bindPointer(c: HTMLCanvasElement) {
    c.addEventListener('pointermove', this.onPointerMove, { passive: true });
    c.addEventListener('pointerleave', this.onPointerLeave, { passive: true });
    c.addEventListener('click', this.onClickEv);
  }

  // ---- clock ----

  /** The scene clock (ms since the engine's epoch); frozen in test builds with ?kgTime. */
  sceneNow(): number {
    if (this.frozen !== null) return this.frozen;
    return performance.now() - this.epoch;
  }

  /** Freeze or unfreeze the clock (test builds step it through the motion marks). */
  setFrozenTime(ms: number | null): void {
    this.frozen = ms;
    this.kick(true);
  }

  /**
   * Idle motion (drift, the turning constellation, glow breathing, particles,
   * sparks) runs on WebGL2 unless motion is reduced. A frozen clock (kgTime)
   * keeps it, so a frozen frame is the idle frame at that time; the loop
   * itself never runs while the clock is frozen (wants()).
   */
  private idleMotion(): boolean {
    return this.renderer.kind === 'webgl2' && !this.reduced;
  }

  /** Motion durations are cut to a snap under reduced motion (§6.5). */
  get reducedMotion(): boolean {
    return this.reduced;
  }

  private pushSceneValues() {
    this.renderer.setSceneValues({
      turn: this.model?.turn ?? 0,
      particlesStart: HOOKS && this.opts.particles === false ? 1e12 : this.particlesStart,
      idleMotion: this.idleMotion(),
      durColour: this.durations.colour,
      durLift: this.durations.lift,
    });
    if (this.model) {
      this.model.durColour = this.reduced ? 1 : this.durations.colour;
      this.model.durLift = this.reduced ? 1 : this.durations.lift;
    }
  }

  // ---- scene ----

  /**
   * Build a new scene. With an entrance, it plays from `entrance.from`;
   * otherwise it snaps to `pose`. With `keep`, every node the old scene also
   * had carries on exactly where it was (a running entrance or move goes on
   * undisturbed, the hover holds) and only the new nodes snap: the dive
   * arriving under a live stage.
   */
  setScene(spec: SceneSpec, pose: Pose, entrance?: { from: Pose; timing: Timing; settled: number }, keep = false): SceneModel {
    const m = new SceneModel(spec, this.ease);
    const T = this.rebase();
    const old = this.model;
    this.model = m;
    m.durColour = this.durations.colour;
    m.durLift = this.durations.lift;
    if (keep && old) {
      m.snap(pose, T);
      for (let i = 0; i < m.n; i++) {
        const j = old.index.get(m.ids[i]);
        if (j === undefined) continue;
        // Texels 0 to 2: from, to, scale and alpha pairs, and the timing.
        m.nodeTex.set(old.nodeTex.subarray(j * 16, j * 16 + 12), i * 16);
        m.state[i] = old.state[j];
        m.hoverFrom[i * 2] = old.hoverFrom[j * 2];
        m.hoverFrom[i * 2 + 1] = old.hoverFrom[j * 2 + 1];
      }
      m.turn = old.turn;
      m.transitionEnd = Math.max(m.transitionEnd, old.transitionEnd);
      const hovered = old.hovered >= 0 ? (m.index.get(old.ids[old.hovered]) ?? -1) : -1;
      m.hoverChangedAt = -1e9;
      if (hovered >= 0) m.setHover(hovered, old.hoverChangedAt);
      m.dirty.nodes = m.dirty.state = true;
    } else if (entrance && !this.reduced) {
      m.transition(pose, T, entrance.timing, 0, entrance.from);
      this.particlesStart = T + PARTICLES_AFTER_MS;
    } else {
      m.snap(pose, T);
      this.particlesStart = T - 300;
    }
    // Keep the selection and focus flags of nodes that survive a rebuild.
    if (old && !keep) {
      for (let i = 0; i < m.n; i++) {
        const j = old.index.get(m.ids[i]);
        if (j !== undefined) m.state[i] |= old.state[j] & (FLAG.selected | FLAG.focus);
      }
    }
    this.sparkEnds.fill(-1e12);
    m.sprites = resolveSprites(m, this.spriteSet);
    if (HOOKS && this.stats) this.stats.sprites = m.sprites?.count ?? 0;
    this.renderer.setScene(m);
    this.pushSceneValues();
    this.gridDirty = true;
    this.updateHash();
    this.kick(true);
    return m;
  }

  private spriteSet: SpriteSet | null = null;

  /**
   * Sprites over nodes (W05-16: the agent avatar atlas). The set survives
   * scene rebuilds; each new scene draws the sprites whose node it has. Null
   * removes them.
   */
  setSprites(set: SpriteSet | null): void {
    this.spriteSet = set;
    if (this.model) this.model.sprites = resolveSprites(this.model, set);
    if (HOOKS && this.stats) this.stats.sprites = this.model?.sprites?.count ?? 0;
    // The atlas is built off the main path and can land while the page is hidden or the stage is off
    // screen: then it waits for the frame that showing the stage draws anyway (W06-44, no frames hidden).
    if (!this.visible || !this.onScreen) {
      this.needsDraw = true;
      return;
    }
    this.kick(true);
  }

  /** Move to a pose. `turn` swings the start round the centre (the wheel). */
  transition(pose: Pose, timing: Timing, turn = 0): void {
    const m = this.model;
    if (!m) return;
    const T = this.rebase();
    if (this.reduced) m.snap(pose, T);
    else m.transition(pose, T, timing, turn);
    this.pushSceneValues();
    this.gridDirty = true;
    this.updateHash();
    this.kick(true);
  }

  /**
   * Move only the nodes with `mask[i]` set (W07, additive): every other
   * node's running move goes on. `hold` keeps drawing that long past now.
   * Under reduced motion the masked nodes snap and the rest stay put.
   */
  transitionSome(pose: Pose, timing: Timing, mask: Uint8Array, hold = 0): void {
    const m = this.model;
    if (!m) return;
    const T = this.rebase();
    if (this.reduced) m.transitionSome(pose, T - 1, { delay: 0, dur: 1e-3, curve: 0 }, mask);
    else m.transitionSome(pose, T, timing, mask, hold);
    this.pushSceneValues();
    this.gridDirty = true;
    this.updateHash();
    this.kick(true);
  }

  /** Keep the GPU's float clock precise: move the epoch forward between transitions. */
  private rebase(): number {
    const T = this.sceneNow();
    const m = this.model;
    if (this.frozen !== null || T < REBASE_MS) return T;
    if (m && m.moving(T)) return T;
    const shift = T;
    this.epoch += shift;
    if (m) {
      for (let i = 0; i < m.n; i++) m.nodeTex[i * 16 + 8] -= shift;
      m.transitionEnd -= shift;
      m.hoverChangedAt -= shift;
      m.dirty.nodes = true;
    }
    this.particlesStart -= shift;
    return this.sceneNow();
  }

  // ---- sparks (the ingest pulse, W06-41) ----

  /** When each spark slot frees up (scene clock, ms). */
  private sparkEnds = new Float64Array(SPARK_SLOTS).fill(-1e12);

  /** Sparks running at T. */
  sparksAt(T = this.sceneNow()): number {
    let k = 0;
    for (const e of this.sparkEnds) if (e > T) k++;
    return k;
  }

  /**
   * Fire a spark from node `src` to node `tgt` for `dur` ms, if a slot is free.
   * Returns false when all three run (the caller queues it). Under reduced
   * motion or on the 2D fallback it takes no slot and returns true: the
   * caller shows the static ring instead.
   */
  spark(src: number, tgt: number, palette: number, dur = this.durations.pulse): boolean {
    const m = this.model;
    if (!m || src < 0 || tgt < 0) return false;
    if (!this.idleMotion()) return true;
    const T = this.sceneNow();
    const slot = this.sparkEnds.findIndex((e) => e <= T);
    if (slot < 0) return false;
    this.sparkEnds[slot] = T + dur;
    m.setSpark(slot, src, tgt, T / 1000, dur / 1000, palette);
    if (HOOKS && this.stats) {
      const now = this.sparksAt(T);
      this.stats.sparksMax = Math.max(this.stats.sparksMax, now);
      this.stats.sparksFired++;
    }
    this.kick(true);
    return true;
  }

  /** The departments' colour tokens, for the palette's department slots. */
  setDeptColours(colours: readonly (string | null)[]): void {
    const now = (this.opts.deptColours ?? []).join('|');
    if (now === colours.join('|')) return;
    this.opts = { ...this.opts, deptColours: colours };
    this.palette = readPalette(colours);
    this.renderer.setPalette(this.palette);
    this.kick(true);
  }

  setFlag(flag: number, on: (i: number) => boolean): void {
    this.model?.setFlag(flag, on);
    this.kick(true);
  }

  // ---- hover and hit testing ----

  private rebuildGrid() {
    const m = this.model;
    if (!m) return;
    const n = m.n;
    const x = new Float32Array(n);
    const y = new Float32Array(n);
    const r = new Float32Array(n);
    const t = new Float32Array(4);
    for (let i = 0; i < n; i++) {
      m.target(i, t);
      x[i] = t[0];
      y[i] = t[1];
      r[i] = t[3] > 0.05 ? m.hitR[i] * t[2] : 0;
    }
    this.grid.build({ n, x, y, r, nRot: m.nRot });
    this.grid.coreIndex = m.kind.indexOf(0);
    this.gridDirty = false;
  }

  /** The node at a stage point (CSS px from the stage's top left), or -1. */
  hitAt(px: number, py: number): number {
    if (this.gridDirty) this.rebuildGrid();
    return this.grid.find(px - this.cssW / 2, py - this.cssH / 2, this.rotation());
  }

  private rotation(): number {
    if (!this.idleMotion()) return 0;
    return ((this.sceneNow() / 1000 / ROTATION_S) % 1) * Math.PI * 2;
  }

  /** Hover a node now (no intent delay), or -1. */
  hover(i: number): void {
    const m = this.model;
    if (!m) return;
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
    this.pending = -2;
    if (m.setHover(i, this.sceneNow())) {
      this.opts.onHover?.(i);
      this.kick(true);
    }
  }

  private onPointerMove = (e: PointerEvent) => {
    const i = this.hitAt(e.offsetX, e.offsetY);
    if (this.model && i === this.model.hovered) {
      if (this.hoverTimer) clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
      this.pending = -2;
      return;
    }
    if (i === this.pending) return;
    this.pending = i;
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.hover(i), HOVER_INTENT_MS);
  };

  private onPointerLeave = () => {
    this.pending = -1;
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    this.hoverTimer = setTimeout(() => this.hover(-1), HOVER_INTENT_MS);
  };

  private onClickEv = (e: MouseEvent) => {
    const i = this.hitAt(e.offsetX, e.offsetY);
    this.opts.onClick?.(i, e);
  };

  // ---- size ----

  resizeTo(w: number, h: number, fromObserver = false): void {
    const cw = Math.max(1, w);
    const ch = Math.max(1, h);
    const changed = cw !== this.cssW || ch !== this.cssH;
    if (changed && fromObserver) {
      // A live resize (a window drag): only this callback draws until it settles, so each step costs
      // one frame of the canvas, not one per vsync; idle motion and moves pick up on the scene clock.
      this.resizeHold = performance.now() + RESIZE_HOLD_MS;
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.resizeTimer = null;
        this.kick();
      }, RESIZE_HOLD_MS + 10);
    }
    this.cssW = cw;
    this.cssH = ch;
    this.renderer.resize(cw, ch, window.devicePixelRatio);
    if (changed) this.opts.onResize?.(cw, ch);
    // Draw in this callback: the frame that shows the new size has content.
    this.drawNow();
    if (HOOKS && this.stats) {
      this.stats.resize = { css: [cw, ch], backing: [this.canvas.width, this.canvas.height], drewInCallback: fromObserver, count: this.stats.resize.count + 1 };
    }
  }

  // ---- loop ----

  /** Ask for a frame if the loop should run. `force` draws at least once. */
  kick(force = false): void {
    if (force) this.needsDraw = true;
    if (this.raf || this.destroyed) return;
    this.raf = requestAnimationFrame(this.tick);
  }

  private wants(): boolean {
    const m = this.model;
    if (!m || this.destroyed) return false;
    if (!this.visible || !this.onScreen) return false;
    const T = this.sceneNow();
    if (this.frozen !== null) return false;
    return m.moving(T) || m.hoverMoving(T) || this.idleMotion() || T < this.particlesStart + 400 || this.sparksAt(T) > 0;
  }

  private tick = () => {
    this.raf = 0;
    const going = this.wants();
    // A live resize: the resize callback draws each step; the loop keeps its frame but skips its own.
    const held = going && performance.now() < this.resizeHold;
    if ((going && !held) || this.needsDraw) this.drawNow();
    if (!this.raf && this.wants()) this.raf = requestAnimationFrame(this.tick);
  };

  /** Until when only the resize callback draws (a live resize), and the timer that resumes the loop. */
  private resizeHold = 0;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;

  private frameValues: FrameValues = { time: 0, transitionT: 0, dim: 0, rot: 0, width: 1, height: 1, dpr: 1 };

  /** Draw one frame now. */
  drawNow(): void {
    const m = this.model;
    if (!m || this.destroyed) return;
    // W06-08: a lost context swaps to 2D in the frame that finds it (switchTo2D draws), not a task later.
    if (this.renderer.lost?.()) {
      this.switchTo2D();
      return;
    }
    const t0 = performance.now();
    if (this.gridDirty) this.rebuildGrid();
    const T = this.sceneNow();
    const f = this.frameValues;
    f.time = T / 1000;
    f.transitionT = T;
    f.dim = T - m.hoverChangedAt;
    f.rot = this.rotation();
    f.width = this.cssW;
    f.height = this.cssH;
    f.dpr = cappedDpr(window.devicePixelRatio);
    const rep = this.renderer.draw(m, f);
    if (rep.skipped) {
      // Shaders still compiling: keep asking for frames until the first real one.
      this.needsDraw = true;
      if (!this.raf && !this.destroyed) this.raf = requestAnimationFrame(this.tick);
      return;
    }
    this.needsDraw = false;
    if (HOOKS && this.stats) {
      const s = this.stats;
      s.frames++;
      s.drawCalls = rep.drawCalls;
      s.instances = rep.instances;
      s.uniformWrites = rep.uniformWrites;
      if (rep.uniformWrites > s.uniformWritesMax) s.uniformWritesMax = rep.uniformWrites;
      if (rep.drawCalls > s.drawCallsMax) s.drawCallsMax = rep.drawCalls;
      s.spritesAnimated = m.sprites?.animated ?? 0;
      const g = this.renderer.takeGpuTimes?.();
      if (g) for (const v of g) this.gpu.push(v);
      this.cpu.push(performance.now() - t0);
    }
    this.opts.onFrame?.();
  }

  private updateHash() {
    if (!(HOOKS && this.stats) || !this.model) return;
    const m = this.model;
    let h = 0x811c9dc5;
    const t = new Float32Array(4);
    for (let i = 0; i < m.n; i++) {
      m.target(i, t);
      h = Math.imul(h ^ Math.round(t[0] * 10), 0x01000193);
      h = Math.imul(h ^ Math.round(t[1] * 10), 0x01000193);
    }
    this.stats.positionHash = (h >>> 0).toString(16);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    if (this.raf) cancelAnimationFrame(this.raf);
    if (this.hoverTimer) clearTimeout(this.hoverTimer);
    for (const c of this.cleanups) c();
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('click', this.onClickEv);
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.destroy();
    this.canvas.remove();
  }
}
