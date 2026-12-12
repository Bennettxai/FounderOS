/**
 * The Skills stage controller (W07 §5.5 to §5.8): the hierarchy, the layouts,
 * the scene and W06's engine together. No React: the page drives it and it
 * reports back through `SkillsStageEvents`, so a hover never renders React.
 *
 * - Interaction: hover (the engine's chain), click a seat to focus it, a
 *   group to isolate it, a leaf to read it; ← → between seats, ↓ ↑ through
 *   groups and leaves, Enter opens; the page owns Esc's ladder.
 * - Growth, live: `update()` diffs the new payload against the scene. New
 *   leaves draw in from their group (the twig, then the pop and a ring burst),
 *   at most 3 at once, 250 ms apart; past 12 pending the rest settle at once.
 *   Removed leaves shrink out; moved leaves travel.
 * - "Watch it grow": the union of the timeline is laid out once and leaves
 *   appear as the replay's date passes them.
 * - No pan, no zoom: the wheel scrolls the page.
 */
import { skillsColumns } from '@/graph/layout/skills-columns';
import { skillsHierarchy, type GroupBy, type SkillsHierarchy, type TreeLeaf } from '@/graph/layout/skills-group';
import { focusTreePose, pickLayout, restTreePose, skillsRadial, type LayoutPref, type SkillsTreeLayout, type TreePose } from '@/graph/layout/skills-radial';
import { CURVE } from '@/graph/scene/easing';
import { SceneEngine, type EngineOptions } from '@/graph/scene/engine';
import { HOOKS, timed } from '@/graph/scene/hooks';
import { BURST, EDGE, FLAG, makePose, type Pose, type SceneSpec } from '@/graph/scene/model';
import type { GraphPayload, Size } from '@/graph/types';
import { enginePose, entranceTiming, skillsScene, TREE_KIND, type SkillsScene } from './scene';
import { REPLAY, dateAt, frameAt, progressAt, replayItems, replayLength, replayRange, replayVisible, unionPayload, type ReplayItem, type ReplaySpeed, type Timeline } from './replay';

type Payload = Pick<GraphPayload, 'nodes' | 'edges'>;

/** §5.6's choreography (ms). */
export const GROW = { draw: 600, popAt: 360, groupPopAt: 300, pop: 420, burst: BURST.ms, slide: 420, reseat: 720, move: 720, shrink: 320, maxRunning: 3, gap: 250, maxPending: 12, reducedRing: 2000, replayRing: 600 } as const;

export type ReplayState = { active: boolean; playing: boolean; progress: number; date: number; speed: ReplaySpeed; start: number; end: number; shown: number };

export type SkillsStageEvents = {
  /** A new scene was built (load, relayout, growth, replay): labels and the orb refresh. */
  onScene?: () => void;
  /** Focus or isolate changed (seat -1: none). */
  onFocus?: (seat: number, group: number) => void;
  /** A leaf was picked (its slug), from a click or Enter. */
  onSelect?: (slug: string) => void;
  /** A department or agent seat was picked (grouping by department or agent). */
  onSeatOpen?: (seat: number) => void;
  /** The hovered instance (after the engine's 40 ms intent), or -1. */
  onHover?: (i: number) => void;
  onCursor?: (i: number) => void;
  /** A leaf grew in (the count ticks, the newest line updates); `settled` counts leaves that settled at once. */
  onGrow?: (leaf: TreeLeaf | null, settled: number) => void;
  /** Reduced motion: show a static highlight ring round instance i for ms. */
  onRing?: (i: number, ms: number) => void;
  /** The replay moved (throttled to 10 a second while playing). */
  onReplay?: (s: ReplayState) => void;
};

export type StagePrefs = { layout: LayoutPref; groupBy: GroupBy };

type PendingPop = { leaf: string; seat: string | null; group: string | null };

export class SkillsStage {
  readonly engine: SceneEngine;
  payload: Payload | null = null;
  h: SkillsHierarchy | null = null;
  layout: SkillsTreeLayout | null = null;
  scene: SkillsScene | null = null;
  prefs: StagePrefs = { layout: 'auto', groupBy: 'domain' };
  focusSeat = -1;
  isoGroup = -1;
  cursor = -1;
  private query = '';
  private dims: Uint8Array | null = null;
  private events: SkillsStageEvents;
  private onKey = (e: KeyboardEvent) => this.key(e);
  private gone = false;
  // Growth.
  private pops: PendingPop[] = [];
  private running: number[] = [];
  private lastStart = -1e9;
  private popTimer: ReturnType<typeof setTimeout> | null = null;
  private ghostTimer: ReturnType<typeof setTimeout> | null = null;
  private ghostEnd = 0;
  /** Ids drawn but not yet popped (growth waiting its turn). */
  private hidden = new Set<string>();
  /** Leaves a diff removed: one that comes back is a restore, which pops without the burst (§5.6). */
  private removedLeaves = new Set<string>();
  // Replay.
  private rp: {
    items: ReplayItem[];
    range: { start: number; end: number };
    length: number;
    progress: number;
    speed: ReplaySpeed;
    playing: boolean;
    raf: number;
    last: number;
    lastEmit: number;
    shown: Set<string>;
    leafOf: Map<string, number>;
    live: Payload | null;
  } | null = null;
  private queued: Payload | null = null;
  /** Test builds: when the payload was handed over, the first frame after it, and when the entrance settles (ms on the page clock). */
  timings = { load: 0, firstFrame: 0, settled: 0 };

  constructor(host: HTMLElement, opts: Omit<EngineOptions, 'onResize' | 'onClick'> & { events?: SkillsStageEvents } = {}) {
    this.events = opts.events ?? {};
    const { events: _e, ...engineOpts } = opts;
    let canvas: HTMLCanvasElement | null = null;
    if (HOOKS) performance.mark('skills:mount');
    this.engine = new SceneEngine(host, {
      ...engineOpts,
      onFrame: HOOKS
        ? () => {
            if (this.timings.firstFrame === 0 && this.timings.load > 0) this.timings.firstFrame = performance.now();
          }
        : undefined,
      onResize: () => this.relayout(),
      onClick: (i) => this.click(i),
      onHover: (i) => this.events.onHover?.(i),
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
    canvas.addEventListener('keydown', this.onKey);
    canvas.setAttribute('aria-label', 'Skills tree');
    canvas.setAttribute('data-testid', 'skills-canvas');
  }

  setEvents(e: SkillsStageEvents): void {
    this.events = e;
  }

  get size(): Size {
    return { w: this.engine.cssW, h: this.engine.cssH };
  }

  get reduced(): boolean {
    return this.engine.reducedMotion;
  }

  get replaying(): boolean {
    return !!this.rp;
  }

  // ---- layout and scene ----

  private layoutOf(h: SkillsHierarchy, size: Size): SkillsTreeLayout {
    const mode = pickLayout(this.prefs.layout, h.leaves, size.w);
    return mode === 'columns' ? skillsColumns(h, size) : skillsRadial(h, size);
  }

  /** The target pose for the current focus, isolate and search. */
  private targetPose(): Pose {
    const l = this.layout!;
    const tp: TreePose = this.focusSeat >= 0 && l.mode === 'radial' ? focusTreePose(l, this.focusSeat, this.isoGroup) : restTreePose(l);
    const p = enginePose(this.scene!, tp, this.dims ?? undefined);
    // Growth waiting its turn stays hidden.
    if (this.hidden.size) for (const id of this.hidden) {
      const i = this.scene!.index.get(id);
      if (i !== undefined) {
        p.s[i] = 0;
        p.a[i] = 0;
      }
    }
    if (this.rp) this.replayMask(p);
    return p;
  }

  private build(how: 'entrance' | 'snap' | 'keep', pose?: Pose): void {
    const scene = this.scene!;
    const p = pose ?? this.targetPose();
    if (how === 'entrance' && !this.reduced) {
      const e = entranceTiming(scene, p, this.engine.durations.arrive);
      this.engine.setScene(scene.spec, p, e);
      if (HOOKS) this.timings.settled = e.settled;
    } else {
      this.engine.setScene(scene.spec, p, undefined, how === 'keep');
    }
    this.syncFocusFlag();
    this.publish();
    this.events.onScene?.();
  }

  /** Load a payload and show it: the entrance on first arrival, else a snap. */
  load(payload: Payload, prefs?: Partial<StagePrefs>, arrival: 'entrance' | 'snap' = 'entrance'): void {
    if (prefs) this.prefs = { ...this.prefs, ...prefs };
    if (HOOKS && this.timings.load === 0) this.timings.load = performance.now();
    this.payload = payload;
    this.h = skillsHierarchy(payload, this.prefs.groupBy);
    this.layout = timed('layout', () => this.layoutOf(this.h!, this.size));
    this.scene = skillsScene(this.h, this.layout);
    this.focusSeat = -1;
    this.isoGroup = -1;
    this.hidden.clear();
    this.recomputeDims();
    this.build(arrival);
  }

  /** New prefs: a layout switch interpolates over --dur-page; a new grouping lays out afresh. */
  setPrefs(prefs: Partial<StagePrefs>): void {
    const next = { ...this.prefs, ...prefs };
    const regroup = next.groupBy !== this.prefs.groupBy;
    this.prefs = next;
    if (!this.payload || this.rp) return;
    if (regroup) {
      this.load(this.payload, undefined, 'entrance');
      this.events.onFocus?.(-1, -1);
      return;
    }
    const l = this.layoutOf(this.h!, this.size);
    if (l.mode === this.layout?.mode) return;
    timed('switch', () => {
      this.layout = l;
      this.scene = skillsScene(this.h!, l);
      if (l.mode === 'columns') {
        this.focusSeat = -1;
        this.isoGroup = -1;
        this.events.onFocus?.(-1, -1);
      }
      // Keep every node where it is, then glide to the new layout.
      this.build('keep', this.currentPose());
      this.engine.transition(this.targetPose(), { delay: 0, dur: this.engine.durations.page, curve: CURVE.enter });
      this.publish();
    });
  }

  /** Where every node is drawn now (for a rebuild that must not jump). */
  private currentPose(): Pose {
    const m = this.engine.model;
    const scene = this.scene!;
    const p = this.targetPose();
    if (!m) return p;
    const T = this.engine.sceneNow();
    const v = new Float32Array(4);
    for (let i = 0; i < scene.ids.length; i++) {
      const j = m.index.get(scene.ids[i]);
      if (j === undefined) continue;
      m.evalNode(j, T, v);
      p.x[i] = v[0];
      p.y[i] = v[1];
      p.s[i] = v[2];
      p.a[i] = v[3];
    }
    return p;
  }

  /** The card changed size: lay out again and snap (drawn in the same callback). */
  private relayout(): void {
    if (!this.h || this.gone) return;
    if (this.rp) {
      this.buildReplayScene();
      return;
    }
    this.layout = this.layoutOf(this.h, this.size);
    this.scene = skillsScene(this.h, this.layout);
    if (this.layout.mode === 'columns') {
      this.focusSeat = -1;
      this.isoGroup = -1;
    }
    this.recomputeDims();
    this.build('snap');
  }

  // ---- growth (§5.6) ----

  /**
   * New data for the same stage. Ids added grow in (queued), ids removed
   * shrink out, leaves whose group changed travel, and everything else slides
   * to its new slot. During a replay the payload waits for its end.
   */
  update(payload: Payload): void {
    if (!this.scene || !this.h) {
      this.load(payload);
      return;
    }
    if (this.rp) {
      this.queued = payload;
      return;
    }
    timed('grow', () => this.growTo(payload));
  }

  private growTo(payload: Payload): void {
    const old = this.scene!;
    const oldModel = this.engine.model;
    const oldParent = new Map(old.layout.nodes.map((n) => [n.id, n.parent]));
    this.payload = payload;
    const h = skillsHierarchy(payload, this.prefs.groupBy);
    const l = this.layoutOf(h, this.size);
    const scene = skillsScene(h, l);
    const added = scene.ids.filter((id) => !old.index.has(id));
    const removed = old.ids.filter((id) => !scene.index.has(id) && !id.startsWith('ghost:'));
    const moved = new Set(scene.ids.filter((id) => old.index.has(id) && oldParent.get(id) !== l.nodes[scene.index.get(id)!]?.parent));
    const newSeat = added.some((id) => scene.kind[scene.index.get(id)!] === TREE_KIND.seat);
    if (!added.length && !removed.length && !moved.size && sameLayout(old.layout, l)) {
      // Same tree, fresher fields: keep the scene, refresh the hierarchy (names, statuses).
      this.h = h;
      return;
    }
    // Removed leaves stay one beat as ghosts so they can shrink out.
    const ghosts = removed.filter((id) => old.kind[old.index.get(id)!] !== TREE_KIND.core);
    for (const id of ghosts) if (old.kind[old.index.get(id)!] === TREE_KIND.leaf) this.removedLeaves.add(id);
    const spec: SceneSpec = ghosts.length ? withGhosts(scene, old, ghosts) : scene.spec;
    this.h = h;
    this.layout = l;
    this.scene = { ...scene, spec, ids: spec.nodes.map((n) => n.id), index: new Map(spec.nodes.map((n, i) => [n.id, i])) };
    if (this.focusSeat >= h.seats.length || l.mode === 'columns') {
      this.focusSeat = -1;
      this.isoGroup = -1;
      this.events.onFocus?.(-1, -1);
    }
    this.recomputeDims();
    // New nodes wait hidden for their pop.
    for (const id of added) this.hidden.add(id);
    const target = this.targetPose();
    const s2 = this.scene;
    // Ghost targets: where they were, shrinking out.
    const tmp = new Float32Array(4);
    for (const id of ghosts) {
      const i = s2.index.get(id)!;
      const j = oldModel?.index.get(id);
      if (oldModel && j !== undefined) oldModel.target(j, tmp);
      target.x[i] = tmp[0];
      target.y[i] = tmp[1];
      target.s[i] = 0;
      target.a[i] = 0;
    }
    // Build: survivors carry on where they are; new nodes snap hidden at their slots.
    const start = makePose(target.x.length);
    start.x.set(target.x);
    start.y.set(target.y);
    this.engine.setScene(spec, start, undefined, true);
    this.syncFocusFlag();
    // Survivors slide (or re-seat, or travel); ghosts shrink. A slide ends any burst it catches.
    const n = s2.ids.length;
    this.engine.setFlag(FLAG.burst, () => false);
    const mask = new Uint8Array(n);
    const dur = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const id = s2.ids[i];
      if (this.hidden.has(id)) continue;
      mask[i] = 1;
      dur[i] = ghosts.includes(id) ? GROW.shrink : moved.has(id) ? GROW.move : newSeat ? GROW.reseat : GROW.slide;
    }
    this.engine.transitionSome(target, { delay: 0, dur, curve: CURVE.ease }, mask);
    if (ghosts.length) {
      if (this.ghostTimer) clearTimeout(this.ghostTimer);
      this.ghostEnd = this.engine.sceneNow() + GROW.shrink;
      this.ghostTimer = setTimeout(() => this.dropGhosts(), GROW.shrink + 40);
    }
    // Queue the pops: one per new leaf, carrying its seat and group when they are new too.
    const fresh = new Set(added);
    for (const id of added) {
      const i = s2.index.get(id)!;
      if (s2.kind[i] !== TREE_KIND.leaf) continue;
      const group = l.nodes[i].parent;
      const seat = group ? (l.nodes[l.index.get(group)!]?.parent ?? null) : null;
      this.pops.push({ leaf: id, group: group && fresh.has(group) ? group : null, seat: seat && fresh.has(seat) ? seat : null });
    }
    // New seats or groups with no new leaf (rare) pop at once.
    const covered = new Set(this.pops.flatMap((p) => [p.leaf, p.group, p.seat]));
    const lone = added.filter((id) => !covered.has(id));
    if (lone.length) this.reveal(lone, false);
    this.publish();
    this.events.onScene?.();
    this.pump();
  }

  private dropGhosts(): void {
    this.ghostTimer = null;
    if (!this.scene || this.gone) return;
    // On the scene clock: a frozen test clock keeps the ghosts until it passes the shrink.
    if (this.engine.sceneNow() < this.ghostEnd) {
      this.ghostTimer = setTimeout(() => this.dropGhosts(), 100);
      return;
    }
    const live = skillsScene(this.h!, this.layout!);
    if (live.ids.length === this.scene.ids.length) return;
    this.scene = live;
    this.engine.setScene(live.spec, this.targetPose(), undefined, true);
    this.syncFocusFlag();
    this.events.onScene?.();
  }

  /** Run queued pops: at most 3 at once, 250 ms apart; past 12 pending the rest settle at once. */
  private pump(): void {
    if (this.popTimer) clearTimeout(this.popTimer);
    this.popTimer = null;
    if (this.gone || !this.scene) return;
    if (this.pops.length > GROW.maxPending) {
      const rest = this.pops.splice(GROW.maxPending);
      this.reveal(rest.flatMap((p) => [p.leaf, p.group, p.seat].filter((x): x is string => !!x)), false);
      this.events.onGrow?.(null, rest.length);
    }
    if (!this.pops.length) return;
    const now = performance.now();
    this.running = this.running.filter((e) => e > now);
    const wait = Math.max(this.running.length >= GROW.maxRunning ? Math.min(...this.running) - now : 0, this.lastStart + GROW.gap - now);
    if (wait > 0) {
      this.popTimer = setTimeout(() => this.pump(), Math.ceil(wait));
      return;
    }
    const pop = this.pops.shift()!;
    this.lastStart = now;
    this.running.push(now + GROW.popAt + GROW.pop);
    this.popOne(pop);
    if (this.pops.length) this.popTimer = setTimeout(() => this.pump(), GROW.gap);
  }

  /** One leaf's growth: the twig draws (lead), the leaf pops at +360 with a ring burst; a new group at +300, a new seat at +360. */
  private popOne(p: PendingPop): void {
    const s = this.scene!;
    const ids = [p.leaf, p.group, p.seat].filter((x): x is string => !!x);
    for (const id of ids) this.hidden.delete(id);
    const target = this.targetPose();
    const n = s.ids.length;
    const mask = new Uint8Array(n);
    const delay = new Float32Array(n);
    const li = s.index.get(p.leaf)!;
    mask[li] = 1;
    delay[li] = GROW.popAt;
    if (p.group) {
      const gi = s.index.get(p.group)!;
      mask[gi] = 1;
      delay[gi] = GROW.groupPopAt;
    }
    if (p.seat) {
      const si = s.index.get(p.seat)!;
      mask[si] = 1;
      delay[si] = GROW.popAt;
    }
    if (this.reduced) {
      this.engine.transitionSome(target, { delay: 0, dur: 1, curve: CURVE.linear }, mask);
      this.events.onRing?.(li, GROW.reducedRing);
    } else {
      // A restore is a new leaf without the ring burst.
      const restore = this.removedLeaves.delete(p.leaf);
      this.burstOnly(restore ? new Set() : new Set([li]), mask);
      this.engine.transitionSome(target, { delay, dur: GROW.pop, curve: CURVE.spring }, mask, restore ? 0 : GROW.popAt + GROW.burst);
    }
    this.events.onGrow?.(s.leaf[li], 0);
  }

  /**
   * Burst exactly `on` (plus bursts still running on nodes this move leaves
   * alone): a node that moves again must not burst again.
   */
  private burstOnly(on: Set<number>, moving: Uint8Array): void {
    const m = this.engine.model;
    if (!m) return;
    const T = this.engine.sceneNow();
    this.engine.setFlag(FLAG.burst, (j) => on.has(j) || (!moving[j] && (m.state[j] & FLAG.burst) !== 0 && m.burstAt(j, T)[1] > 0));
  }

  /** Show nodes at once (no draw, no burst). */
  private reveal(ids: string[], ring: boolean): void {
    const s = this.scene!;
    for (const id of ids) this.hidden.delete(id);
    const target = this.targetPose();
    const mask = new Uint8Array(s.ids.length);
    for (const id of ids) {
      const i = s.index.get(id);
      if (i !== undefined) mask[i] = 1;
    }
    this.engine.transitionSome(target, { delay: 0, dur: this.reduced ? 1 : this.engine.durations.colour, curve: CURVE.ease }, mask);
    if (ring) for (const id of ids) this.events.onRing?.(s.index.get(id)!, GROW.reducedRing);
  }

  /** Leaves drawn now: the tree's, less growth still waiting its turn (the core's count). */
  visibleLeaves(): number {
    if (!this.h) return 0;
    let waiting = 0;
    for (const id of this.hidden) if (this.scene?.kind[this.scene.index.get(id) ?? -1] === TREE_KIND.leaf) waiting++;
    return this.h.leaves - waiting;
  }

  /** Growth running or waiting. */
  growing(): { running: number; pending: number } {
    const now = performance.now();
    return { running: this.running.filter((e) => e > now).length, pending: this.pops.length };
  }

  /**
   * The stage's state on its host element, for the page's CSS, assistive
   * tech and the specs: the layout mode, the focused seat, the isolated
   * group, how many leaves the search dims, and a hash of every target
   * position (it changes only when something is laid out or moved).
   */
  private publish(): void {
    const host = this.engine.host;
    const s = this.scene;
    if (!s || !this.layout || !this.h) return;
    host.setAttribute('data-mode', this.layout.mode);
    host.setAttribute('data-groupby', this.h.by);
    const seat = this.focusSeat >= 0 ? this.h.seats[this.focusSeat] : null;
    host.setAttribute('data-focus', seat?.key ?? '');
    host.setAttribute('data-isolate', seat && this.isoGroup >= 0 ? (seat.groups[this.isoGroup]?.name ?? '') : '');
    host.setAttribute('data-dimmed', String(this.dims ? this.dims.reduce((a, b) => a + b, 0) : 0));
    host.setAttribute('data-leaves', String(this.h.leaves));
    const m = this.engine.model;
    if (m) {
      let h = 0x811c9dc5;
      const t = new Float32Array(4);
      for (let i = 0; i < m.n; i++) {
        m.target(i, t);
        h = Math.imul(h ^ Math.round(t[0] * 10), 0x01000193);
        h = Math.imul(h ^ Math.round(t[1] * 10), 0x01000193);
      }
      host.setAttribute('data-hash', (h >>> 0).toString(16));
    }
  }

  // ---- focus, isolate, search (§5.5) ----

  private syncFocusFlag(): void {
    const s = this.scene;
    if (!s) return;
    const f = this.focusSeat;
    this.engine.setFlag(FLAG.focus, (i) => f >= 0 && i < s.seat.length && s.seat[i] === f);
  }

  private move(dur = this.engine.durations.turn, curve: number = CURVE.ease): void {
    this.engine.transition(this.targetPose(), { delay: 0, dur, curve });
    this.syncFocusFlag();
    this.publish();
    this.events.onScene?.();
  }

  focus(seat: number): void {
    if (!this.h || this.layout?.mode !== 'radial' || this.rp) return;
    const n = this.h.seats.length;
    if (!n) return;
    const i = ((seat % n) + n) % n;
    if (this.focusSeat === i && this.isoGroup < 0) return;
    timed('focus', () => {
      this.focusSeat = i;
      this.isoGroup = -1;
      this.move();
      this.setCursor(this.seatIndex(i));
    });
    this.events.onFocus?.(i, -1);
  }

  /** Focus by seat key (the domain tabs); null goes home. */
  focusKey(key: string | null): boolean {
    if (!key) {
      this.home();
      return true;
    }
    const i = this.h?.seats.findIndex((s) => s.key === key) ?? -1;
    if (i < 0) return false;
    this.focus(i);
    return true;
  }

  isolate(seat: number, group: number): void {
    if (!this.h || this.layout?.mode !== 'radial' || this.rp) return;
    if (this.focusSeat === seat && this.isoGroup === group) return;
    timed('isolate', () => {
      this.focusSeat = seat;
      this.isoGroup = group;
      this.move();
    });
    this.events.onFocus?.(seat, group);
  }

  home(): void {
    if (this.focusSeat < 0) return;
    timed('home', () => {
      this.focusSeat = -1;
      this.isoGroup = -1;
      this.move(600);
      this.setCursor(-1);
    });
    this.events.onFocus?.(-1, -1);
  }

  /** Esc below the reader: isolate, then focus. True when it did something. */
  back(): boolean {
    if (this.isoGroup >= 0) {
      this.isoGroup = -1;
      this.move();
      this.events.onFocus?.(this.focusSeat, -1);
      return true;
    }
    if (this.focusSeat >= 0) {
      this.home();
      return true;
    }
    return false;
  }

  /** Search: non-matching leaves dim to 0.15, live (the colour duration). */
  setQuery(q: string): void {
    const next = q.trim().toLowerCase();
    if (next === this.query) return;
    this.query = next;
    this.recomputeDims();
    if (this.scene) this.move(this.engine.durations.colour);
  }

  private recomputeDims(): void {
    const s = this.scene;
    if (!s || !this.query) {
      this.dims = null;
      return;
    }
    const q = this.query;
    const nodes = new Map((this.payload?.nodes ?? []).map((n) => [n.id, n]));
    const d = new Uint8Array(s.ids.length);
    for (let i = 0; i < s.ids.length; i++) {
      const lf = s.leaf[i];
      if (!lf) continue;
      const n = nodes.get(lf.nodeId);
      const text = `${lf.name} ${lf.slug} ${lf.domain} ${lf.group} ${String(n?.data.description ?? '')}`.toLowerCase();
      if (!text.includes(q)) d[i] = 1;
    }
    this.dims = d;
  }

  // ---- pointer and keys ----

  private seatIndex(seat: number): number {
    const s = this.scene;
    if (!s) return -1;
    for (let i = 0; i < s.kind.length; i++) if (s.kind[i] === TREE_KIND.seat && s.seat[i] === seat) return i;
    return -1;
  }

  private click(i: number): void {
    const s = this.scene;
    if (!s || i < 0 || i >= s.kind.length) return;
    this.activate(i);
  }

  /** What a click or Enter does on instance i. */
  activate(i: number): void {
    const s = this.scene!;
    const k = s.kind[i];
    if (k === TREE_KIND.core) {
      this.home();
    } else if (k === TREE_KIND.seat) {
      if (this.prefs.groupBy !== 'domain') this.events.onSeatOpen?.(s.seat[i]);
      if (this.layout?.mode === 'radial') this.focus(s.seat[i]);
    } else if (k === TREE_KIND.group) {
      if (this.layout?.mode === 'radial') this.isolate(s.seat[i], s.group[i]);
    } else if (k === TREE_KIND.leaf && s.leaf[i]) {
      this.setCursor(i);
      this.events.onSelect?.(s.leaf[i]!.slug);
    }
  }

  setCursor(i: number): void {
    if (i === this.cursor) return;
    this.cursor = i;
    this.events.onCursor?.(i);
  }

  /** Siblings of the cursor's level, in layout order. */
  private level(kind: number, seat: number, group: number): number[] {
    const s = this.scene!;
    const out: number[] = [];
    for (let i = 0; i < s.kind.length; i++) {
      if (s.kind[i] !== kind || i >= (this.layout?.nodes.length ?? 0)) continue;
      if (this.layout!.nodes[i].hidden) continue;
      if (kind !== TREE_KIND.seat && s.seat[i] !== seat) continue;
      if (kind === TREE_KIND.leaf && s.group[i] !== group) continue;
      out.push(i);
    }
    return out;
  }

  private key(e: KeyboardEvent): void {
    const s = this.scene;
    if (!s || !this.h) return;
    const c = this.cursor;
    const kind = c >= 0 ? s.kind[c] : -1;
    const step = (dir: 1 | -1) => {
      if (kind === TREE_KIND.group || kind === TREE_KIND.leaf) {
        const lv = this.level(kind, s.seat[c], s.group[c]);
        const at = lv.indexOf(c);
        const next = lv[(at + dir + lv.length) % lv.length];
        if (next !== undefined) this.setCursor(next);
        return;
      }
      const n = this.h!.seats.length;
      if (!n) return;
      const cur = this.focusSeat >= 0 ? this.focusSeat : kind === TREE_KIND.seat ? s.seat[c] : dir === 1 ? -1 : 0;
      const next = (((cur + dir) % n) + n) % n;
      if (this.layout?.mode === 'radial') this.focus(next);
      else this.setCursor(this.seatIndex(next));
    };
    if (e.key === 'ArrowRight') step(1);
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowDown') {
      if (kind === TREE_KIND.seat || (kind < 0 && this.focusSeat >= 0)) {
        const seat = kind === TREE_KIND.seat ? s.seat[c] : this.focusSeat;
        const lv = this.level(TREE_KIND.group, seat, -1);
        if (lv.length) this.setCursor(lv[0]);
      } else if (kind === TREE_KIND.group) {
        const lv = this.level(TREE_KIND.leaf, s.seat[c], s.group[c]);
        if (lv.length) this.setCursor(lv[0]);
      } else if (kind < 0) {
        this.setCursor(this.seatIndex(0));
      }
    } else if (e.key === 'ArrowUp') {
      if (kind === TREE_KIND.leaf) {
        const g = this.layout!.index.get(this.layout!.nodes[c].parent ?? '');
        if (g !== undefined) this.setCursor(g);
      } else if (kind === TREE_KIND.group) this.setCursor(this.seatIndex(s.seat[c]));
    } else if (e.key === 'Enter') {
      if (c >= 0) this.activate(c);
      else if (this.h.seats.length) step(1);
    } else return;
    e.preventDefault();
  }

  /** The instance's target in card px (where its label or ring goes). */
  targetPx(i: number, out = new Float32Array(4)): Float32Array {
    const m = this.engine.model;
    if (!m || i < 0 || i >= m.n) {
      out.fill(0);
      return out;
    }
    m.target(i, out);
    out[0] += this.engine.cssW / 2;
    out[1] += this.engine.cssH / 2;
    return out;
  }

  // ---- "Watch it grow" (§5.7) ----

  private replayMask(p: Pose): void {
    const on = replayVisible(this.scene!, this.rp!.shown);
    for (let i = 0; i < on.length; i++) {
      if (on[i]) continue;
      p.s[i] = 0;
      p.a[i] = 0;
    }
  }

  private buildReplayScene(): void {
    const rp = this.rp!;
    const union = unionPayload(rp.items, rp.live);
    const h = skillsHierarchy(union, 'domain');
    this.h = h;
    this.layout = this.layoutOf(h, this.size);
    this.scene = skillsScene(h, this.layout);
    this.dims = null;
    rp.leafOf = new Map(this.scene.ids.map((id, i) => [this.scene!.leaf[i]?.slug ?? id, i]));
    this.build('snap');
  }

  /** Enter the replay at a date (paused). The union is laid out once. */
  enterReplay(t: Timeline, at?: number): void {
    if (!this.payload) return;
    this.cancelGrowth();
    const items = replayItems(t);
    const range = replayRange(items, Date.parse(t.now) || Date.now());
    const date = at === undefined ? range.start : Math.min(range.end, Math.max(range.start, at));
    this.focusSeat = -1;
    this.isoGroup = -1;
    this.rp = { items, range, length: replayLength(items.length), progress: progressAt(range, date), speed: this.rp?.speed ?? 1, playing: false, raf: 0, last: 0, lastEmit: 0, shown: frameAt(items, date), leafOf: new Map(), live: this.payload };
    this.buildReplayScene();
    this.events.onFocus?.(-1, -1);
    this.emitReplay(true);
  }

  replayState(): ReplayState {
    const rp = this.rp;
    if (!rp) return { active: false, playing: false, progress: 0, date: 0, speed: 1, start: 0, end: 0, shown: 0 };
    return { active: true, playing: rp.playing, progress: rp.progress, date: dateAt(rp.range, rp.progress), speed: rp.speed, start: rp.range.start, end: rp.range.end, shown: rp.shown.size };
  }

  private emitReplay(force = false): void {
    const rp = this.rp;
    const now = performance.now();
    // At most 10 a second (§5.7), with headroom for the frame that lands just past each tenth.
    if (!force && rp && now - rp.lastEmit < 1200 / REPLAY.scrubHz) return;
    if (rp) rp.lastEmit = now;
    this.events.onReplay?.(this.replayState());
  }

  setSpeed(speed: ReplaySpeed): void {
    if (!this.rp) return;
    this.rp.speed = speed;
    this.emitReplay(true);
  }

  play(): void {
    const rp = this.rp;
    if (!rp || rp.playing) return;
    if (rp.progress >= 1) this.seek(0);
    rp.playing = true;
    rp.last = performance.now();
    rp.raf = requestAnimationFrame(this.tick);
    this.emitReplay(true);
  }

  pause(): void {
    const rp = this.rp;
    if (!rp) return;
    rp.playing = false;
    if (rp.raf) cancelAnimationFrame(rp.raf);
    rp.raf = 0;
    this.emitReplay(true);
  }

  /** Scrub: the frame at that point, snapped (no animation). */
  seek(progress: number): void {
    const rp = this.rp;
    if (!rp || !this.scene) return;
    rp.progress = Math.min(1, Math.max(0, progress));
    rp.shown = frameAt(rp.items, dateAt(rp.range, rp.progress));
    this.engine.transition(this.targetPose(), { delay: 0, dur: 1, curve: CURVE.linear });
    this.emitReplay(true);
  }

  private tick = (now: number) => {
    const rp = this.rp;
    if (!rp || !rp.playing || this.gone) return;
    const dt = Math.min(100, Math.max(0, now - rp.last));
    rp.last = now;
    const from = dateAt(rp.range, rp.progress);
    rp.progress = Math.min(1, rp.progress + (dt * rp.speed) / rp.length);
    const to = dateAt(rp.range, rp.progress);
    this.replayStep(from, to);
    this.emitReplay();
    if (rp.progress >= 1) {
      rp.playing = false;
      rp.raf = 0;
      // Let the last pops finish, then hand back to the live tree.
      setTimeout(() => this.exitReplay(), Math.max(REPLAY.minDur, (GROW.popAt + GROW.pop) / rp.speed));
      return;
    }
    rp.raf = requestAnimationFrame(this.tick);
  };

  /** Appearances and departures between two dates, each with §5.6's new-leaf choreography scaled by the speed. */
  private replayStep(from: number, to: number): void {
    const rp = this.rp!;
    const s = this.scene!;
    const appear: number[] = [];
    const leave: number[] = [];
    for (const it of rp.items) {
      if (it.appeared > to) break;
      if (it.appeared > from && it.appeared <= to && (it.archived === null || it.archived > to)) {
        rp.shown.add(it.slug);
        const i = rp.leafOf.get(it.slug);
        if (i !== undefined) appear.push(i);
      }
    }
    for (const it of rp.items) {
      if (it.archived !== null && it.archived > from && it.archived <= to && rp.shown.delete(it.slug)) {
        const i = rp.leafOf.get(it.slug);
        if (i !== undefined) leave.push(i);
      }
    }
    if (!appear.length && !leave.length) return;
    const target = this.targetPose();
    const n = s.ids.length;
    const mask = new Uint8Array(n);
    const delay = new Float32Array(n);
    const dur = new Float32Array(n);
    const curve = new Uint8Array(n).fill(CURVE.spring);
    const sp = rp.speed;
    // Crowded: more than 6 appearances inside 250 ms of playback pop without the draw.
    const window = (REPLAY.crowdWindow * sp * (rp.range.end - rp.range.start)) / rp.length;
    const crowded = appear.length > REPLAY.crowd || rp.items.filter((it) => it.appeared > to && it.appeared <= to + window).length > REPLAY.crowd;
    const popDur = Math.max(REPLAY.minDur, GROW.pop / sp);
    const popAt = crowded ? 0 : GROW.popAt / sp;
    const m = this.engine.model!;
    const probe = new Float32Array(4);
    for (const i of appear) {
      mask[i] = 1;
      delay[i] = popAt;
      dur[i] = popDur;
      // Its seat and group pop with their first leaf.
      const g = this.layout!.index.get(this.layout!.nodes[i].parent ?? '');
      const st = g !== undefined ? this.layout!.index.get(this.layout!.nodes[g].parent ?? '') : undefined;
      for (const j of [g, st]) {
        if (j === undefined || m.target(j, probe)[3] > 0) continue;
        mask[j] = 1;
        delay[j] = crowded ? 0 : (j === g ? GROW.groupPopAt : GROW.popAt) / sp;
        dur[j] = popDur;
      }
    }
    for (const i of leave) {
      mask[i] = 1;
      dur[i] = Math.max(REPLAY.minDur, GROW.shrink / sp);
      curve[i] = CURVE.ease;
    }
    if (this.reduced) {
      this.engine.transitionSome(target, { delay: 0, dur: 1, curve: CURVE.linear }, mask);
      for (const i of appear) this.events.onRing?.(i, GROW.replayRing);
      return;
    }
    if (crowded) {
      // Crowded pops skip the draw: an alpha just above the engine's "appearing" threshold shows the twig whole with the leaf.
      for (const i of appear) {
        m.nodeTex[i * 16 + 6] = 0.002;
        m.nodeTex[i * 16 + 7] = 0.002;
      }
    }
    this.burstOnly(crowded ? new Set() : new Set(appear), mask);
    this.engine.transitionSome(target, { delay, dur, curve }, mask, crowded ? 0 : popAt + GROW.burst);
  }

  /** Leave the replay: queued live data applies, and the live tree crossfades in (300 ms). */
  exitReplay(): void {
    const rp = this.rp;
    if (!rp) return;
    if (rp.raf) cancelAnimationFrame(rp.raf);
    this.rp = null;
    const payload = this.queued ?? rp.live ?? this.payload!;
    this.queued = null;
    this.payload = payload;
    this.h = skillsHierarchy(payload, this.prefs.groupBy);
    this.layout = this.layoutOf(this.h, this.size);
    this.scene = skillsScene(this.h, this.layout);
    this.recomputeDims();
    this.build('keep', this.currentPose());
    this.engine.transition(this.targetPose(), { delay: 0, dur: REPLAY.crossfade, curve: CURVE.ease });
    this.publish();
    this.engine.host.removeAttribute('data-replay-at');
    this.events.onReplay?.(this.replayState());
  }

  private cancelGrowth(): void {
    if (this.popTimer) clearTimeout(this.popTimer);
    this.popTimer = null;
    this.pops = [];
    this.hidden.clear();
  }

  // ---- test hooks ----

  /** Test builds: how far the edge into a node has drawn, its pop and its burst, at the frozen time. */
  sample(id: string): { x: number; y: number; scale: number; alpha: number; twig: number; burstR: number; burstA: number; r: number } | null {
    if (!HOOKS) return null;
    const m = this.engine.model;
    const i = m?.index.get(id);
    if (!m || i === undefined) return null;
    const T = this.engine.sceneNow();
    const v = m.evalNode(i, T, new Float32Array(4));
    const [br, ba] = m.burstAt(i, T);
    let twig = 1;
    for (let k = 0; k < m.e; k++) if (m.edgeEnds[k * 2 + 1] === i && m.edgeKind[k] !== EDGE.reads) twig = m.edgeGrow(i, T);
    return { x: v[0] + this.engine.cssW / 2, y: v[1] + this.engine.cssH / 2, scale: v[2], alpha: v[3], twig, burstR: br, burstA: ba, r: m.radius[i] };
  }

  destroy(): void {
    this.gone = true;
    this.cancelGrowth();
    if (this.ghostTimer) clearTimeout(this.ghostTimer);
    if (this.rp?.raf) cancelAnimationFrame(this.rp.raf);
    this.engine.canvas.removeEventListener('keydown', this.onKey);
    this.engine.destroy();
  }
}

function sameLayout(a: SkillsTreeLayout, b: SkillsTreeLayout): boolean {
  if (a.nodes.length !== b.nodes.length || a.mode !== b.mode) return false;
  for (let i = 0; i < a.nodes.length; i++) if (a.nodes[i].id !== b.nodes[i].id || a.nodes[i].x !== b.nodes[i].x || a.nodes[i].y !== b.nodes[i].y) return false;
  return true;
}

/** The new scene plus the removed nodes as ghosts (and their twigs), so they can shrink out. */
function withGhosts(scene: SkillsScene, old: SkillsScene, ghosts: string[]): SceneSpec {
  const nodes = [...scene.spec.nodes];
  const edges = [...scene.spec.edges];
  const have = new Set(nodes.map((n) => n.id));
  for (const id of ghosts) {
    const o = old.spec.nodes[old.index.get(id)!];
    const parent = o.parent && (have.has(o.parent) || ghosts.includes(o.parent)) ? o.parent : null;
    nodes.push({ ...o, parent });
  }
  for (const e of old.spec.edges) if (ghosts.includes(e.target) && (have.has(e.source) || ghosts.includes(e.source))) edges.push(e);
  return { nodes, edges, particles: scene.spec.particles };
}
