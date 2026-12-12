/**
 * The Brain stage controller: layouts, the scene and the engine together,
 * with the interaction of §6.3 (hover, click a seat or ← → to focus, click
 * the core to open it, Esc down the ladder, M07 §3.2.12's keys) and the
 * motion of §6.4. No React: the `/brain` page and the spike page
 * (`/__kg-spike`) drive it, and it tells them what happened through
 * `StageEvents`, so a hover or a focus never makes React render (W06-07).
 */
import { brainCore, type CoreLayout } from '../layout/brain-core';
import { brainFocus, focusSteps, type BrainFocusLayout, type FocusPose } from '../layout/brain-focus';
import { brainRadial, departmentsOf, sameAboutCentre, stageR, type BrainRadialLayout } from '../layout/brain-radial';
import type { GraphEdge, GraphNode, GraphPayload } from '../types';
import { brainScene, corePose, entrance, focusPose, restPose, type BrainScene, type FocusExtra } from './brain-scene';
import { CURVE } from './easing';
import { SceneEngine, type EngineOptions } from './engine';
import { timed } from './hooks';
import { LayoutClient } from './layout-client';
import { FLAG, KIND, makePose, type Pose } from './model';
import { PAL } from './palette';

export type StageMode = 'rest' | 'focus' | 'core';
export type CoreSource = { url: string } | { payload: Pick<GraphPayload, 'nodes' | 'edges'> };
type Payload = Pick<GraphPayload, 'nodes' | 'edges'>;

/** What the stage tells its page. Every callback runs outside React. */
export type StageEvents = {
  /** The mode or the focused department changed (index into the rest layout's seats, or -1). */
  onMode?: (mode: StageMode, focused: number) => void;
  /** A node was selected (its universe index), or the selection cleared (-1). */
  onSelect?: (index: number) => void;
  /** "+N" was clicked: the page shows that department's agents in Files. */
  onMore?: (dept: number) => void;
  /** The keyboard cursor moved (universe index, or -1). */
  onCursor?: (index: number) => void;
  /** Esc reached the stage: the page closes its card first (return true when it did). */
  onEscape?: () => boolean;
  /** A new scene was built (load, refresh or resize). */
  onScene?: (scene: BrainScene) => void;
  /** The stage changed size but draws the same thing about its centre: re-place the overlay only. */
  onShift?: (scene: BrainScene) => void;
  /** The hovered node changed (universe index, or -1), after the 40 ms intent delay. */
  onHover?: (index: number) => void;
};

/** How the first scene arrives: the full entrance (first visit per session), or a snap the page crossfades. */
export type Arrival = 'entrance' | 'snap';

/** The ingest pop: a new file's dot from 1.8 to 1 (§6.4). */
const POP_SCALE = 1.8;

export class BrainStage {
  readonly engine: SceneEngine;
  readonly layouts = new LayoutClient();
  mode: StageMode = 'rest';
  focused = -1;
  rotation = 0;
  /** The keyboard cursor (a universe index), or -1. */
  cursor = -1;
  selected = -1;
  private events: StageEvents;
  private payload: Payload | null = null;
  private coreSrc: CoreSource | null = null;
  private rest: BrainRadialLayout | null = null;
  private core: CoreLayout | null = null;
  private corePending: Promise<void> | null = null;
  private coreFrom: { R: number; w: number; h: number } | null = null;
  scene: BrainScene | null = null;
  focusLayout: BrainFocusLayout | null = null;
  private onKey = (e: KeyboardEvent) => this.key(e);
  private relayoutTimer: ReturnType<typeof setTimeout> | null = null;
  /** The exact layout once a live resize settles (W06-46: no layout on the main thread per step). */
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** The dive was scaled during a live resize: lay it out exactly once it settles. */
  private coreScaled = false;
  /** Focus extras by department node id (W06-19), and the wait for a move to land before they join. */
  private extras = new Map<string, { nodes: GraphNode[]; edges: GraphEdge[] }>();
  private extrasTimer: ReturnType<typeof setTimeout> | null = null;
  /** Destroyed: layouts that finish later build nothing. */
  private gone = false;

  constructor(host: HTMLElement, opts: Omit<EngineOptions, 'onResize' | 'onClick'> & { events?: StageEvents } = {}) {
    this.layouts.warm();
    this.events = opts.events ?? {};
    let canvas: HTMLCanvasElement | null = null;
    const { events: _e, ...engineOpts } = opts;
    this.engine = new SceneEngine(host, {
      ...engineOpts,
      onResize: () => this.relayout(),
      onClick: (i) => this.click(i),
      onHover: (i) => {
        engineOpts.onHover?.(i);
        this.events.onHover?.(i);
      },
      // A renderer swap brings a fresh canvas: keys follow it.
      onRenderer: (kind) => {
        if (canvas && this.engine) {
          canvas.removeEventListener('keydown', this.onKey);
          this.engine.canvas.addEventListener('keydown', this.onKey);
          canvas = this.engine.canvas;
        }
        engineOpts.onRenderer?.(kind);
      },
    });
    canvas = this.engine.canvas;
    this.engine.canvas.addEventListener('keydown', this.onKey);
  }

  /** Replace the page's callbacks (React effects re-bind them). */
  setEvents(events: StageEvents): void {
    this.events = events;
  }

  get size() {
    return { w: this.engine.cssW, h: this.engine.cssH };
  }

  get restLayout(): BrainRadialLayout | null {
    return this.rest;
  }

  get coreLayout(): CoreLayout | null {
    return this.core;
  }

  get loadedPayload(): Payload | null {
    return this.payload;
  }

  /** Load the rest payload (and, when given, the dive's source), lay out and show it. */
  async load(payload: Payload, core?: CoreSource, arrival: Arrival = 'entrance', opts: { worker?: boolean } = {}): Promise<void> {
    this.payload = payload;
    this.coreSrc = core ?? null;
    const size = this.size;
    // A page that boots beside the stage lays the first payload out in the worker, off a busy main thread.
    if (opts.worker) this.layouts.offMain.add('radial');
    const restP = this.layouts.radial(payload, size, () => brainRadial(payload, size));
    const coreP = core ? this.layouts.core(core, size, 'payload' in core ? () => brainCore(core.payload, size) : undefined) : Promise.resolve(null);
    let rest: BrainRadialLayout;
    let coreL: CoreLayout | null;
    try {
      [rest, coreL] = await Promise.all([restP, coreP]);
    } catch (err) {
      // Destroyed while the worker laid it out (a remount): nothing to show.
      if (this.gone) return;
      throw err;
    }
    if (this.gone) return;
    this.rest = rest;
    this.core = coreL;
    this.coreFrom = coreL ? { R: coreL.R, w: size.w, h: size.h } : null;
    this.build(arrival === 'entrance' ? 'entrance' : 'snap');
  }

  /**
   * New data for the same stage (a refetch): lay out again and keep the mode.
   * New files pop in (scale 1.8 to 1, §6.4's ingest pulse); nothing else moves.
   */
  async update(payload: Payload): Promise<void> {
    if (!this.payload) return this.load(payload);
    const before = new Set(this.scene?.spec.nodes.map((n) => n.id) ?? []);
    this.payload = payload;
    const size = this.size;
    try {
      this.rest = await this.layouts.radial(payload, size, () => brainRadial(payload, size));
    } catch (err) {
      if (this.gone) return;
      throw err;
    }
    if (this.mode === 'focus' && this.focused >= this.rest.seats.length) {
      this.mode = 'rest';
      this.focused = -1;
      this.rotation = 0;
    }
    if (this.mode === 'focus') this.focusLayout = brainFocus({ payload: this.focusPayload(this.focused), rest: this.rest, index: this.focused, prevRotation: this.rotation });
    this.build('pop', before);
  }

  /** Load the dive's source once (the page prefetches it after the entrance); resolves when laid out. */
  loadCore(core: CoreSource): Promise<void> {
    if (this.core && this.coreSrc === core) return Promise.resolve();
    if (this.corePending) return this.corePending;
    this.coreSrc = core;
    const size = this.size;
    this.corePending = this.layouts
      .core(core, size, 'payload' in core ? () => brainCore(core.payload, size) : undefined)
      .then(
        (coreL) => {
          this.core = coreL;
          this.coreFrom = { R: coreL.R, w: size.w, h: size.h };
          // The dive joins the scene without disturbing it: whatever moves goes on moving.
          if (this.rest) this.build('keep');
        },
        (err: unknown) => {
          if (!this.gone) throw err;
        },
      )
      .finally(() => {
        this.corePending = null;
      });
    return this.corePending;
  }

  private build(how: 'entrance' | 'snap' | 'pop' | 'keep', before?: Set<string>) {
    if (!this.rest || this.gone) return;
    const scene = brainScene(this.rest, this.core, this.sceneExtras());
    this.scene = scene;
    const pose = this.poseFor(this.mode);
    this.engine.setDeptColours(departmentsOf(this.payload!).map((d) => (typeof d.data?.colour_token === 'string' ? d.data.colour_token : null)));
    if (how === 'entrance' && this.mode === 'rest') {
      const rest = restPose(scene);
      const e = entrance(scene, rest, { arrive: this.engine.durations.arrive });
      this.engine.setScene(scene.spec, rest, e);
    } else if (how === 'pop' && before && this.mode === 'rest') {
      const n = pose.x.length;
      const from = makePose(n);
      let any = false;
      for (let i = 0; i < n; i++) {
        from.x[i] = pose.x[i];
        from.y[i] = pose.y[i];
        from.a[i] = pose.a[i];
        const fresh = !before.has(scene.spec.nodes[i].id) && (scene.kind[i] === KIND.file || scene.kind[i] === KIND.coreFile);
        from.s[i] = fresh ? POP_SCALE : pose.s[i];
        any ||= fresh;
      }
      const dur = this.engine.durations.pulse;
      this.engine.setScene(scene.spec, pose, any ? { from, timing: { delay: 0, dur, curve: CURVE.enter }, settled: dur } : undefined);
    } else {
      this.engine.setScene(scene.spec, pose, undefined, how === 'keep');
    }
    if (this.cursor >= scene.spec.nodes.length) this.cursor = -1;
    this.syncFlags();
    this.events.onScene?.(scene);
  }

  private poseFor(mode: StageMode): Pose {
    const scene = this.scene!;
    if (mode === 'core') return corePose(scene).pose;
    if (mode === 'focus' && this.focusLayout) return focusPose(scene, this.focusLayout).pose;
    return restPose(scene);
  }

  /**
   * The stage changed size (a live resize: one call per step). It draws in the same callback without
   * laying anything out: a step that leaves R alone moves the scene about the new centre (no rebuild,
   * no upload, the overlay moves, W06-04); a step that moves R scales the current layouts about the
   * centre and rebuilds. Once the resize settles (200 ms without a step), the exact layout runs once.
   */
  private relayout() {
    if (!this.payload || !this.rest) return;
    const size = this.size;
    const prev = this.rest;
    const { R, phone } = stageR(size);
    if (phone !== prev.phone) {
      this.relayoutExact();
      return;
    }
    const k = R / prev.R;
    const from = prev.centre;
    const to = { x: size.w / 2, y: size.h / 2 };
    const map = (x: number, y: number) => ({ x: to.x + (x - from.x) * k, y: to.y + (y - from.y) * k });
    this.rest = {
      ...prev,
      size,
      centre: to,
      R,
      seatR: prev.seatR * k,
      coreR: prev.coreR * k,
      nodes: prev.nodes.map((n) => ({ ...n, ...map(n.x, n.y), r: n.kind === 'seat' || n.kind === 'core' ? n.r * k : n.r })),
      labels: prev.labels.map((l) => {
        const c = map(l.x + l.w / 2, l.y + l.h / 2);
        return { ...l, x: c.x - l.w / 2, y: c.y - l.h / 2 };
      }),
    };
    if (this.core && this.coreFrom) {
      const kc = R / this.coreFrom.R;
      const c0 = { x: this.coreFrom.w / 2, y: this.coreFrom.h / 2 };
      const mc = (x: number, y: number) => ({ x: to.x + (x - c0.x) * kc, y: to.y + (y - c0.y) * kc });
      this.core = {
        ...this.core,
        size,
        centre: to,
        R,
        folders: this.core.folders.map((f) => ({ ...f, ...mc(f.x, f.y) })),
        pages: this.core.pages.map((p) => ({ ...p, ...mc(p.x, p.y), r: p.r })),
      };
      this.coreFrom = { R, w: size.w, h: size.h };
      if (kc !== 1) this.coreScaled = true;
    }
    if (this.mode === 'focus' && this.focusLayout) {
      const f = this.focusLayout;
      const poses = new Map<string, FocusPose>();
      for (const [id, p] of f.poses) poses.set(id, { ...p, ...map(p.x, p.y) });
      this.focusLayout = { ...f, size, poses, rows: f.rows.map((r) => ({ ...r, y: map(0, r.y).y })), core: map(f.core.x, f.core.y) };
    }
    if (k === 1 && this.scene) {
      this.scene = { ...this.scene, rest: this.rest, core: this.core };
      this.events.onShift?.(this.scene);
    } else this.build('snap');
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.settleExact();
    }, 200);
  }

  /** The exact rest layout in the worker once a resize settles, then applied if nothing moved on since. */
  private async settleExact() {
    if (!this.payload || !this.rest) return;
    const size = this.size;
    const payload = this.payload;
    let exact: BrainRadialLayout;
    try {
      exact = await this.layouts.radialOff(payload, size, () => brainRadial(payload, size));
    } catch (err) {
      if (this.gone) return;
      throw err;
    }
    if (this.gone || this.payload !== payload || size.w !== this.size.w || size.h !== this.size.h) return;
    this.relayoutExact(exact);
  }

  /** The exact layouts at the current size: once a resize settles. */
  private relayoutExact(exact?: BrainRadialLayout) {
    if (!this.payload || !this.rest) return;
    if (this.coreScaled) {
      this.coreScaled = false;
      if (this.relayoutTimer) clearTimeout(this.relayoutTimer);
      this.relayoutTimer = setTimeout(() => void this.relayoutCore(), 50);
    }
    const size = this.size;
    const prev = this.rest;
    const prevFocus = this.focusLayout;
    this.rest = exact ?? this.layouts.main('radial', () => brainRadial(this.payload!, size));
    let same = sameAboutCentre(prev, this.rest);
    if (this.core && this.coreFrom) {
      // Scale the dive about the centre now; lay it out exactly once the resize settles (when R moved).
      const k = this.rest.R / this.coreFrom.R;
      const cx0 = this.coreFrom.w / 2;
      const cy0 = this.coreFrom.h / 2;
      const map = (x: number, y: number) => ({ x: size.w / 2 + (x - cx0) * k, y: size.h / 2 + (y - cy0) * k });
      this.core = {
        ...this.core,
        size,
        centre: { x: size.w / 2, y: size.h / 2 },
        R: this.rest.R,
        folders: this.core.folders.map((f) => ({ ...f, ...map(f.x, f.y) })),
        pages: this.core.pages.map((p) => ({ ...p, ...map(p.x, p.y), r: p.r })),
      };
      this.coreFrom = { R: this.rest.R, w: size.w, h: size.h };
      if (k !== 1) {
        same = false;
        if (this.relayoutTimer) clearTimeout(this.relayoutTimer);
        this.relayoutTimer = setTimeout(() => void this.relayoutCore(), 250);
      }
    }
    if (this.mode === 'focus' && this.focused >= 0 && this.focused < this.rest.seats.length) {
      this.focusLayout = brainFocus({ payload: this.focusPayload(this.focused), rest: this.rest, index: this.focused, prevRotation: this.rotation });
      same &&= !!prevFocus && sameFocusAboutCentre(prevFocus, this.focusLayout, prev.centre, this.rest.centre);
    }
    if (same && this.scene) {
      this.scene = { ...this.scene, rest: this.rest, core: this.core };
      this.events.onShift?.(this.scene);
      return;
    }
    this.build('snap');
  }

  private async relayoutCore() {
    if (!this.coreSrc) return;
    const size = this.size;
    const src = this.coreSrc;
    let coreL: CoreLayout;
    try {
      coreL = await this.layouts.core(src, size, 'payload' in src ? () => brainCore(src.payload, size) : undefined);
    } catch (err) {
      if (this.gone) return;
      throw err;
    }
    if (size.w !== this.size.w || size.h !== this.size.h) return;
    this.core = coreL;
    this.coreFrom = { R: coreL.R, w: size.w, h: size.h };
    this.build('snap');
  }

  // ---- moves ----

  focus(index: number): void {
    timed('focus', () => this.focusNow(index));
  }

  /** Focus a department by its node id; false when it has no seat. */
  focusById(deptNodeId: string): boolean {
    const i = this.rest?.seats.findIndex((s) => s.id === deptNodeId) ?? -1;
    if (i < 0) return false;
    if (!(this.mode === 'focus' && this.focused === i)) this.focus(i);
    return true;
  }

  // ---- focus extras (W06-19) ----

  /** The rest payload, plus the department's `/brain/focus` extras when they're loaded. */
  private focusPayload(index: number): Pick<GraphPayload, 'nodes' | 'edges'> {
    const p = this.payload!;
    const x = this.extras.get(this.rest?.seats[index]?.id ?? '');
    if (!x) return p;
    const ids = new Set(p.nodes.map((n) => n.id));
    const keys = new Set(p.edges.map((e) => `${e.kind}|${e.source}|${e.target}`));
    return { nodes: [...p.nodes, ...x.nodes.filter((n) => !ids.has(n.id))], edges: [...p.edges, ...x.edges.filter((e) => !keys.has(`${e.kind}|${e.source}|${e.target}`))] };
  }

  /** Every loaded department's extras the rest layout doesn't draw, for the scene. */
  private sceneExtras(): FocusExtra[] {
    if (!this.rest) return [];
    const drawn = new Set(this.rest.nodes.map((n) => n.id));
    const out: FocusExtra[] = [];
    for (const [deptId, x] of this.extras) {
      const dept = this.rest.seats.findIndex((s) => s.id === deptId);
      if (dept < 0) continue;
      const nodes: FocusExtra['nodes'] = [];
      for (const n of x.nodes) {
        if (drawn.has(n.id)) continue;
        if (n.kind === 'agent') nodes.push({ id: n.id, kind: 'agent', draft: false });
        else if (n.kind === 'skill') nodes.push({ id: n.id, kind: 'skill', draft: n.data?.draft === true || n.status === 'draft' });
        else if (n.kind === 'knowledge_page') nodes.push({ id: n.id, kind: 'file', draft: false });
      }
      const edges: FocusExtra['edges'] = [];
      for (const e of x.edges) {
        if (e.kind === 'member_of') edges.push({ source: deptId, target: e.source, kind: 'limb' });
        else if (e.kind === 'uses_skill') edges.push({ source: e.source, target: e.target, kind: 'twig' });
      }
      if (nodes.length) out.push({ dept, nodes, edges });
    }
    return out;
  }

  /**
   * A department's focus extras arrived (agents, their skills and files beyond the rest set). A burst
   * (every department's at once, after load) joins the scene in one rebuild once nothing moves, folded
   * at their seats and unseen, so a focus later is one motion. If that department is in focus, its
   * fan re-spreads to take them in.
   */
  setFocusExtras(deptNodeId: string, extra: { nodes: GraphNode[]; edges: GraphEdge[] }): void {
    if (this.gone || this.extras.get(deptNodeId) === extra) return;
    this.extras.set(deptNodeId, extra);
    if (this.extrasTimer) clearTimeout(this.extrasTimer);
    const apply = () => {
      this.extrasTimer = null;
      if (this.gone || !this.rest || !this.scene) return;
      const m = this.engine.model;
      if (m && m.moving(this.engine.sceneNow())) {
        this.extrasTimer = setTimeout(apply, 120);
        return;
      }
      if (!this.extrasDrawn()) this.build('keep');
      const seat = this.rest.seats[this.focused]?.id ?? '';
      if (this.mode !== 'focus' || !this.extras.has(seat)) return;
      const f = this.layouts.main('focus', () => brainFocus({ payload: this.focusPayload(this.focused), rest: this.rest!, index: this.focused, prevRotation: this.rotation }));
      this.focusLayout = f;
      this.rotation = f.rotation;
      const { pose, delay } = focusPose(this.scene!, f);
      this.engine.transition(pose, { delay, dur: this.engine.durations.turn, curve: CURVE.ease }, 0);
      this.events.onShift?.(this.scene!);
    };
    this.extrasTimer = setTimeout(apply, 30);
  }

  /** Every department's extras are loaded and drawn (folded) in the scene. */
  get extrasReady(): boolean {
    return !!this.rest && this.rest.seats.every((s) => this.extras.has(s.id)) && this.extrasDrawn();
  }

  /** Whether the scene holds every loaded department's extras. */
  private extrasDrawn(): boolean {
    if (!this.scene) return false;
    const want = this.sceneExtras().reduce((a, x) => a + x.nodes.length, 0);
    return this.scene.source.filter((s) => s === 'focus').length >= want;
  }

  private focusNow(index: number): void {
    if (!this.rest || !this.scene || !this.payload) return;
    const n = this.rest.seats.length;
    if (n === 0) return;
    const i = ((index % n) + n) % n;
    const from = this.mode === 'focus' ? this.focused : -1;
    const dir: 1 | -1 = from >= 0 && focusSteps(from, i, n) < 0 ? -1 : 1;
    const prev = this.mode === 'core' ? 0 : this.rotation;
    // Extras that arrived since the last rebuild join first (folded at their seat, unseen).
    if (this.extras.has(this.rest.seats[i]?.id ?? '') && !this.extrasDrawn()) this.build('keep');
    const f = this.layouts.main('focus', () => brainFocus({ payload: this.focusPayload(i), rest: this.rest!, index: i, prevRotation: prev, dir }));
    this.focusLayout = f;
    this.rotation = f.rotation;
    this.focused = i;
    this.mode = 'focus';
    const { pose, delay } = focusPose(this.scene, f);
    this.engine.transition(pose, { delay, dur: this.engine.durations.turn, curve: CURVE.ease }, f.rotation - prev);
    this.setCursor(this.seatIndex(i));
    this.syncFlags();
    this.events.onMode?.('focus', i);
  }

  step(dir: 1 | -1): void {
    if (!this.rest) return;
    this.focus(this.mode === 'focus' ? this.focused + dir : dir === 1 ? 0 : this.rest.seats.length - 1);
  }

  home(): void {
    timed('home', () => this.homeNow());
  }

  private homeNow(): void {
    if (!this.scene) return;
    const turn = -this.rotation;
    const wasCore = this.mode === 'core';
    this.rotation = 0;
    this.mode = 'rest';
    this.focused = -1;
    this.focusLayout = null;
    const dur = wasCore ? 420 : 600;
    this.engine.transition(restPose(this.scene), { delay: 0, dur, curve: CURVE.ease }, wasCore ? 0 : turn);
    this.setCursor(-1);
    this.syncFlags();
    this.events.onMode?.('rest', -1);
  }

  /** Open the core (the dive). Without the dive's layout yet, it waits for it. */
  openCore(): void {
    if (!this.core && this.corePending) {
      void this.corePending.then(() => this.openCore());
      return;
    }
    timed('open', () => this.openNow());
  }

  private openNow(): void {
    if (!this.scene) return;
    const turn = -this.rotation;
    this.rotation = 0;
    this.mode = 'core';
    this.focused = -1;
    this.focusLayout = null;
    const { pose, delay } = corePose(this.scene);
    this.engine.transition(pose, { delay, dur: this.engine.durations.page, curve: CURVE.enter }, turn);
    this.setCursor(this.nucleusIndex());
    this.syncFlags();
    this.events.onMode?.('core', -1);
  }

  /** Esc: card (the page's), then focus, then the open core, then home (M07's ladder). */
  back(): void {
    if (this.events.onEscape?.()) return;
    if (this.selected >= 0) {
      this.select(-1);
      return;
    }
    if (this.mode !== 'rest') this.home();
  }

  /** Select a node (its card opens on the page), or -1. */
  select(i: number): void {
    if (i === this.selected) return;
    this.selected = i;
    this.engine.setFlag(FLAG.selected, (j) => j === i);
    this.events.onSelect?.(i);
  }

  private syncFlags() {
    const scene = this.scene;
    if (!scene) return;
    const f = this.focused;
    this.engine.setFlag(FLAG.focus, (i) => this.mode === 'focus' && scene.dept[i] === f);
  }

  private nucleusIndex(): number {
    return this.scene ? this.scene.kind.indexOf(KIND.nucleus) : -1;
  }

  private seatIndex(dept: number): number {
    const s = this.scene;
    if (!s) return -1;
    for (let i = 0; i < s.kind.length; i++) if (s.kind[i] === KIND.seat && s.dept[i] === dept) return i;
    return -1;
  }

  private click(i: number) {
    const scene = this.scene;
    if (!scene || i < 0) return;
    const k = scene.kind[i];
    if (k === KIND.seat) {
      if (!(this.mode === 'focus' && this.focused === scene.dept[i])) this.focus(scene.dept[i]);
    } else if (k === KIND.nucleus || ((k === KIND.folder || k === KIND.coreFile) && this.mode !== 'core')) {
      if (this.mode === 'core') this.home();
      else this.openCore();
    } else if (k === KIND.more) {
      this.events.onMore?.(scene.dept[i]);
    } else if (k === KIND.agent || k === KIND.skill || k === KIND.file || k === KIND.page || k === KIND.support) {
      this.setCursor(i);
      this.select(i);
    }
  }

  // ---- the keyboard (M07 §3.2.12) ----

  /**
   * The keyboard path through the stage. At rest: the core. Focused: the
   * department, then its agents, skills and files, left to right (the fan is
   * upright, so Up goes out along the chain). In the dive: the core, then the
   * folders and their pages.
   */
  cursorPath(): number[] {
    const s = this.scene;
    const m = this.engine.model;
    if (!s || !m) return [];
    const nucleus = this.nucleusIndex();
    if (this.mode === 'rest') return nucleus >= 0 ? [nucleus] : [];
    const t = new Float32Array(4);
    const visible = (i: number) => m.target(i, t)[3] > 0.05;
    const x = (i: number) => m.target(i, t)[0];
    if (this.mode === 'focus') {
      const out: number[] = [];
      const seat = this.seatIndex(this.focused);
      if (seat >= 0) out.push(seat);
      for (const kind of [KIND.agent, KIND.more, KIND.skill, KIND.file]) {
        const ring: number[] = [];
        for (let i = 0; i < s.kind.length; i++) if (s.kind[i] === kind && s.dept[i] === this.focused && visible(i)) ring.push(i);
        ring.sort((a, b) => x(a) - x(b));
        out.push(...ring);
      }
      return out;
    }
    const out: number[] = nucleus >= 0 ? [nucleus] : [];
    for (let i = 0; i < s.kind.length; i++) if ((s.kind[i] === KIND.pageFolder || s.kind[i] === KIND.page) && visible(i)) out.push(i);
    return out;
  }

  setCursor(i: number): void {
    if (i === this.cursor) return;
    this.cursor = i;
    this.events.onCursor?.(i);
  }

  private moveCursor(dir: 1 | -1) {
    const path = this.cursorPath();
    if (!path.length) return;
    const at = path.indexOf(this.cursor);
    const next = at < 0 ? path[0] : path[Math.min(path.length - 1, Math.max(0, at + dir))];
    this.setCursor(next);
  }

  private enter() {
    const s = this.scene;
    const i = this.cursor >= 0 ? this.cursor : this.nucleusIndex();
    if (!s || i < 0) return;
    const k = s.kind[i];
    if (k === KIND.nucleus) {
      if (this.mode !== 'core') this.openCore();
    } else if (k === KIND.seat) {
      if (!(this.mode === 'focus' && this.focused === s.dept[i])) this.focus(s.dept[i]);
    } else {
      this.click(i);
    }
  }

  private key(e: KeyboardEvent) {
    if (e.key === 'ArrowRight') this.step(1);
    else if (e.key === 'ArrowLeft') this.step(-1);
    else if (e.key === 'ArrowUp') this.moveCursor(1);
    else if (e.key === 'ArrowDown') this.moveCursor(-1);
    else if (e.key === 'Enter') this.enter();
    else if (e.key === 'Escape') this.back();
    else return;
    e.preventDefault();
  }

  // ---- the ingest pulse (W06-41) ----

  /**
   * A spark from the core to a department's seat (`dept` its seat index), or
   * to the constellation (-1: unmapped). False when all three sparks run.
   */
  spark(dept: number): boolean {
    const s = this.scene;
    if (!s) return false;
    const src = this.nucleusIndex();
    let tgt = dept >= 0 ? this.seatIndex(dept) : -1;
    if (tgt < 0) {
      // The constellation: its busiest folder dot.
      tgt = s.kind.indexOf(KIND.folder);
      if (tgt < 0) tgt = s.kind.indexOf(KIND.coreFile);
    }
    if (tgt < 0) return true;
    return this.engine.spark(src, tgt, PAL.accent);
  }

  destroy(): void {
    this.gone = true;
    if (this.relayoutTimer) clearTimeout(this.relayoutTimer);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    if (this.extrasTimer) clearTimeout(this.extrasTimer);
    this.engine.canvas.removeEventListener('keydown', this.onKey);
    this.layouts.destroy();
    this.engine.destroy();
  }
}

/** Two focus layouts pose every node the same about their centres. */
function sameFocusAboutCentre(a: BrainFocusLayout, b: BrainFocusLayout, ca: { x: number; y: number }, cb: { x: number; y: number }): boolean {
  if (a.poses.size !== b.poses.size || a.rotation !== b.rotation) return false;
  for (const [id, p] of a.poses) {
    const q = b.poses.get(id);
    if (!q || q.scale !== p.scale || q.alpha !== p.alpha || Math.abs(q.x - cb.x - (p.x - ca.x)) > 1e-3 || Math.abs(q.y - cb.y - (p.y - ca.y)) > 1e-3) return false;
  }
  return true;
}
