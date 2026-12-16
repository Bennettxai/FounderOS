import { CameraStore, type Camera } from './camera/store';
import { History } from './history';
import type { CaptureFn, Level, SnapshotData } from './kinds/contract';
import { rendererFor } from './kinds/registry';
import { assignLod, PROMOTE_DELAY_MS } from './lod/controller';
import type { LiveBudgets } from './lod/budgets';
import { COMPILED_BUDGETS } from './lod/load';
import { applyBatch, countsTowardCap, emptyState, onPlane, type SpaceState, windowIdsOf } from './model';
import { placeNew, SAFE_AREA_PX } from './arrange/place';
import type { Transport, TransportStatus } from './sync/transport';
import {
  type Ack,
  type ActorRef,
  CanvasError,
  type CanvasGroup,
  type CanvasWindow,
  type KindSpec,
  type LiveCost,
  MAX_OPS_PER_BATCH,
  MAX_WINDOWS,
  type Op,
  type Point,
  type Rect,
  type Ref,
  type Reject,
  type RemoteEvent,
  type Size,
  SPACE_FULL_MESSAGE,
  type SpaceSettings,
  type WindowKind,
  type WindowPatch,
  type WindowState,
} from './types';
import { uuidv7 } from './util/id';
import { writeRect } from './frame/rect-style';
import { compareKeys, keyAfter, maxKey, needsRenumber, renumber, zRanks } from './z/fractional';

/**
 * The canvas engine for one space (C §3): the window state, local-first
 * ops through a `Transport`, undo, selection and focus, z-order, the camera
 * and the level-of-detail controller. React reads it through narrow
 * subscriptions (one per window, one for the window list, one for UI
 * state), so a pan or a drag causes no React work: the camera and the
 * gestures write the DOM directly, and a gesture becomes one op batch at
 * pointer-up.
 */

/**
 * What `openWindow` opens (C §3.9): `{kind, ref, props, title}`, plus an
 * optional `size` (world units), clamped to the kind's min and max; without
 * one the kind's default size is used.
 */
export type OpenSpec<P extends object = Record<string, unknown>> = { kind: WindowKind; ref: Ref | null; props?: P; title: string; size?: { w: number; h: number } };

/** K1: a window's props are at most 8 KB of compact JSON text. */
export const MAX_PROPS_BYTES = 8 * 1024;
const propsBytes = (p: unknown): number => new TextEncoder().encode(JSON.stringify(p ?? {})).length;

/**
 * Where a window sits on screen when a view lays windows out in screen space
 * (the Grid view, C §3.11): its top left in stage px and a uniform scale.
 * The camera is held at identity meanwhile, and no DOM node moves.
 */
export type ScreenPlacement = { x: number; y: number; scale: number; size?: Size };
/** Each window's placement, or null to leave it out (minimized, closed). */
export type ScreenLayout = (w: CanvasWindow) => ScreenPlacement | null;

function placedRect(win: CanvasWindow, p: ScreenPlacement): Rect {
  const { w, h } = p.size ?? win.rect;
  return { x: p.x, y: p.y, w: w * p.scale, h: h * p.scale };
}

export type DragEvent = {
  phase: 'start' | 'move' | 'end' | 'cancel';
  /** What the gesture is doing to the windows it moves. */
  mode: 'move' | 'resize';
  /** In-flight world rects of every window the gesture moves. */
  rects: ReadonlyMap<string, Rect>;
  /** The pointer, in client px. */
  pointer: Point;
};

export type EngineOptions = {
  spaceId: string;
  transport: Transport;
  kinds: readonly KindSpec[];
  budgets?: LiveBudgets;
  windows?: readonly CanvasWindow[];
  groups?: readonly CanvasGroup[];
  seq?: number;
  settings?: Partial<SpaceSettings>;
  camera?: Partial<Camera>;
  me?: ActorRef;
  /** Local operator mode (Electron on the owner's Mac): `operator_only` kinds may run. */
  operator?: boolean;
  /** A window's live cost when it isn't the kind's (a `module` window's K8 manifest). */
  costOf?: (w: CanvasWindow) => LiveCost | undefined;
};

export type UiState = {
  selection: ReadonlySet<string>;
  focusedId: string | null;
  /** The focused window's content has input (the inert layer is off). */
  activeId: string | null;
  /** A drag, resize, pan or marquee is running (the pointer shield is up). */
  interacting: boolean;
  saving: TransportStatus;
};

type Listener = () => void;

export const DEFAULT_SETTINGS: SpaceSettings = { grid: 16, snap: true, background: 'dots' };

export class CanvasEngine {
  readonly spaceId: string;
  readonly camera: CameraStore;
  readonly history = new History();
  readonly transport: Transport;
  settings: SpaceSettings;
  budgets: LiveBudgets;
  readonly operator: boolean;
  me: ActorRef;

  private state: SpaceState = emptyState();
  private kindMap: Map<WindowKind, KindSpec>;
  private costOverride?: (w: CanvasWindow) => LiveCost | undefined;
  private seq = 0;
  private ownSeqs = new Set<number>();
  private sentIds = new Set<string>();
  /** winId -> field -> outstanding own ops (Figma's rule: ignore remote values meanwhile). */
  private pending = new Map<string, Map<string, number>>();
  private goneByOthers = new Set<string>();

  // UI state
  private selection = new Set<string>();
  private focusedId: string | null = null;
  private activeId: string | null = null;
  private interacting = false;
  private saving: TransportStatus = { pending: 0, retrying: false };
  private ui: UiState;
  private mru = new Map<string, number>();
  private mruClock = 0;

  // Levels
  private levels = new Map<string, Level>();
  private snapshots = new Map<string, SnapshotData>();
  private capturers = new Map<string, CaptureFn>();
  private lodQueued = false;
  private lodTimer: ReturnType<typeof setTimeout> | null = null;
  /** Promotions waiting for their frame: at most one live-cost window mounts per frame. */
  private promoteQueue: string[] = [];

  /** The stage wires its DOM here when it mounts, and passes nulls when it unmounts. */
  attachDom(d: { stage: HTMLElement | null; world: HTMLElement | null; liveRegion: HTMLElement | null }): void {
    this.stage = d.stage;
    this.world = d.world;
    this.liveRegion = d.liveRegion;
  }

  // DOM
  private elements = new Map<string, HTMLElement>();
  /** z-index by rank of z (C §3.2): the DOM order never changes, only this. */
  private zIdx = new Map<string, number>();
  stage: HTMLElement | null = null;
  world: HTMLElement | null = null;
  liveRegion: HTMLElement | null = null;

  // Listeners
  private windowListeners = new Map<string, Set<Listener>>();
  private listListeners = new Set<Listener>();
  private uiListeners = new Set<Listener>();
  private levelListeners = new Map<string, Set<Listener>>();
  private groupListeners = new Set<Listener>();
  private dockListeners = new Set<Listener>();
  private anyListeners = new Set<Listener>();
  private dock = '';
  private dragListeners = new Set<(e: DragEvent) => void>();
  private rejectListeners = new Set<(r: Reject, ops: Op[]) => void>();
  private ids: string[] = [];
  private groupList: CanvasGroup[] = [];
  private unsubs: (() => void)[] = [];
  private disposed = false;

  constructor(o: EngineOptions) {
    this.spaceId = o.spaceId;
    this.transport = o.transport;
    this.kindMap = new Map(o.kinds.map((k) => [k.kind, k]));
    this.budgets = o.budgets ?? COMPILED_BUDGETS;
    this.settings = { ...DEFAULT_SETTINGS, ...o.settings };
    this.operator = o.operator ?? false;
    this.me = o.me ?? { kind: 'member', id: 'me' };
    this.costOverride = o.costOf;
    this.camera = new CameraStore(o.camera);
    this.seq = o.seq ?? 0;
    for (const w of o.windows ?? []) this.state.windows.set(w.id, structuredClone(w));
    for (const g of o.groups ?? []) this.state.groups.set(g.id, structuredClone(g));
    this.ids = [...this.state.windows.values()].filter((w) => !w.deleted_at).map((w) => w.id);
    this.groupList = [...this.state.groups.values()];
    this.zIdx = zRanks(this.windows());
    this.dock = this.ids.filter((id) => this.state.windows.get(id)?.state === 'minimized').join('|');
    this.ui = this.makeUi();
    this.unsubs.push(this.transport.onRemote((e) => this.onRemote(e)));
    if (this.transport.onStatus)
      this.unsubs.push(
        this.transport.onStatus((s) => {
          this.saving = s;
          this.emitUi();
        }),
      );
    this.unsubs.push(this.camera.subscribe(() => this.scheduleLod()));
    this.unsubs.push(
      this.camera.onMoving((moving) => {
        if (!moving) this.scheduleLodAfterSettle();
      }),
    );
  }

  // ------------------------------------------------------------------ reads

  getWindow(id: string): CanvasWindow | undefined {
    return this.state.windows.get(id);
  }
  /** Every window that isn't deleted, in creation order (the DOM order, which never changes). */
  windowIds(): readonly string[] {
    return this.ids;
  }
  windows(): CanvasWindow[] {
    return this.ids.map((id) => this.state.windows.get(id)!).filter(Boolean);
  }
  /** Soft-deleted windows (the Trash). */
  deletedWindows(): CanvasWindow[] {
    return [...this.state.windows.values()].filter((w) => !!w.deleted_at);
  }
  groups(): readonly CanvasGroup[] {
    return this.groupList;
  }
  getGroup(id: string): CanvasGroup | undefined {
    return this.state.groups.get(id);
  }
  kind(k: WindowKind): KindSpec | undefined {
    return this.kindMap.get(k);
  }
  kinds(): KindSpec[] {
    return [...this.kindMap.values()];
  }
  costOf = (w: CanvasWindow): LiveCost => this.costOverride?.(w) ?? this.kindMap.get(w.kind)?.live_cost ?? 'none';
  getSeq(): number {
    return this.seq;
  }
  getUi(): UiState {
    return this.ui;
  }
  getLevel(id: string): Level {
    return this.levels.get(id) ?? 'cold';
  }
  levelMap(): ReadonlyMap<string, Level> {
    return this.levels;
  }
  getSnapshot(id: string): SnapshotData | null {
    return this.snapshots.get(id) ?? null;
  }
  /** How many windows count toward the 250 cap (closed included, deleted not). */
  windowCount(): number {
    let n = 0;
    for (const w of this.state.windows.values()) if (countsTowardCap(w)) n++;
    return n;
  }
  isFull(): boolean {
    return this.windowCount() >= MAX_WINDOWS;
  }

  /** The aspect a resize keeps for this window, if its renderer or kind fixes one. */
  aspectOf(w: CanvasWindow): number | null {
    const r = rendererFor(w.kind);
    const a = r?.aspect?.(w);
    if (a) return a;
    return this.kindMap.get(w.kind)?.aspect ?? null;
  }
  sizeLimits(w: CanvasWindow): { min: { w: number; h: number }; max: { w: number; h: number } } {
    const k = this.kindMap.get(w.kind);
    return { min: k?.min ?? { w: 160, h: 120 }, max: k?.max ?? { w: 4000, h: 4000 } };
  }

  // ------------------------------------------------------------------ subscriptions

  subscribeWindow(id: string, l: Listener): () => void {
    return add(this.windowListeners, id, l);
  }
  subscribeList(l: Listener): () => void {
    this.listListeners.add(l);
    return () => this.listListeners.delete(l);
  }
  subscribeUi(l: Listener): () => void {
    this.uiListeners.add(l);
    return () => this.uiListeners.delete(l);
  }
  subscribeLevel(id: string, l: Listener): () => void {
    return add(this.levelListeners, id, l);
  }
  subscribeGroups(l: Listener): () => void {
    this.groupListeners.add(l);
    return () => this.groupListeners.delete(l);
  }
  /** Any window changed (group outlines, lists). */
  subscribeAnyWindow(l: Listener): () => void {
    this.anyListeners.add(l);
    return () => this.anyListeners.delete(l);
  }
  /** Minimized windows changed (the dock strip). */
  onDockChange(l: Listener): () => void {
    this.dockListeners.add(l);
    return () => this.dockListeners.delete(l);
  }
  /** The minimized windows' ids, joined by '|', in DOM order (a stable snapshot for the dock strip). */
  dockKey(): string {
    return this.dock;
  }
  /** A drag's in-flight rects each frame (M's drag presence, A's flights). */
  onDrag(cb: (e: DragEvent) => void): () => void {
    this.dragListeners.add(cb);
    return () => this.dragListeners.delete(cb);
  }
  /** A batch the server rejected (after the rollback). */
  onReject(cb: (r: Reject, ops: Op[]) => void): () => void {
    this.rejectListeners.add(cb);
    return () => this.rejectListeners.delete(cb);
  }
  emitDrag(e: DragEvent): void {
    for (const l of this.dragListeners) l(e);
  }

  // ------------------------------------------------------------------ DOM registry

  zIndexOf(id: string): number {
    return this.zIdx.get(id) ?? 1;
  }
  /** Re-rank z and write z-index straight to the frames whose rank changed. */
  private refreshZ() {
    const next = zRanks(this.windows());
    for (const [id, z] of next) {
      if (this.zIdx.get(id) === z) continue;
      const el = this.elements.get(id);
      if (el) el.style.zIndex = String(z);
    }
    // A frame lifted at pointerdown (gesture) gets its ranked value back too.
    for (const [id, el] of this.elements) if (next.has(id) && el.style.zIndex !== String(next.get(id))) el.style.zIndex = String(next.get(id));
    this.zIdx = next;
  }

  registerElement(id: string, el: HTMLElement | null): void {
    if (el) this.elements.set(id, el);
    else this.elements.delete(id);
  }
  element(id: string): HTMLElement | undefined {
    return this.elements.get(id);
  }

  /** A window's rect on screen, in client px (A's flight director), in-flight during a drag. */
  getWindowScreenRect(id: string): Rect | null {
    const w = this.state.windows.get(id);
    if (!w || !onPlane(w) || (this.screenLayout && !this.screenLayout(w))) return null;
    const el = this.elements.get(id);
    if (el) {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height };
    }
    const s = this.screenRectOf(w);
    if (!s) return null;
    const o = this.stage?.getBoundingClientRect();
    return { x: s.x + (o?.x ?? 0), y: s.y + (o?.y ?? 0), w: s.w, h: s.h };
  }

  /** A window's rect in stage px: through the camera, or its screen placement while a view lays windows out. */
  screenRectOf(w: CanvasWindow): Rect | null {
    if (!this.screenLayout) return this.camera.rectToScreen(w.rect);
    const p = this.screenLayout(w);
    return p ? placedRect(w, p) : null;
  }

  // ------------------------------------------------------------------ screen layout (views)

  private screenLayout: ScreenLayout | null = null;
  private layoutListeners = new Set<Listener>();

  /**
   * Lay windows out in screen space (the Grid view, C §3.11), or go back to
   * the plane with null. While a layout is set the world is held at the
   * identity transform (the camera keeps its value, so leaving restores
   * it), each frame is placed by its own screen transform, gestures and
   * camera input stop, and levels follow each window's on-screen size. No
   * DOM node moves and nothing is an op: views are personal.
   */
  setScreenLayout(fn: ScreenLayout | null): void {
    if (!fn && !this.screenLayout) return;
    const leaving = !fn;
    this.screenLayout = fn;
    if (this.world) {
      const { x, y, zoom } = this.camera.get();
      this.world.style.transform = fn ? 'translate3d(0px, 0px, 0) scale(1)' : `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
      this.world.style.setProperty('--canvas-zoom', String(fn ? 1 : zoom));
    }
    for (const id of this.elements.keys()) this.placeElement(id, leaving);
    for (const l of this.layoutListeners) l();
    this.scheduleLod();
  }
  /** True while a view lays windows out in screen space (the camera is held, gestures are off). */
  hasScreenLayout(): boolean {
    return this.screenLayout !== null;
  }
  /** A window's screen placement under the current layout, or null. */
  placementOf(id: string): ScreenPlacement | null {
    const w = this.state.windows.get(id);
    return w && this.screenLayout ? this.screenLayout(w) : null;
  }
  onScreenLayout(l: Listener): () => void {
    this.layoutListeners.add(l);
    return () => this.layoutListeners.delete(l);
  }

  /** Write a frame's position: its world rect on the plane, or its screen placement under a layout. */
  placeElement(id: string, leavingLayout = false): void {
    const el = this.elements.get(id);
    const w = this.state.windows.get(id);
    if (!el || !w) return;
    const p = this.screenLayout?.(w) ?? null;
    el.hidden = !onPlane(w) || (!!this.screenLayout && !p);
    if (p) {
      const size = p.size ?? w.rect;
      el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) scale(${p.scale})`;
      el.style.width = `${size.w}px`;
      el.style.height = `${size.h}px`;
      el.style.setProperty('--canvas-zoom', String(p.scale));
      return;
    }
    writeRect(el, w.rect);
    if (leavingLayout || !this.screenLayout) el.style.removeProperty('--canvas-zoom');
  }

  // ------------------------------------------------------------------ ops

  /**
   * Apply ops at once and send them as one batch (split past 100 ops).
   * `undoable` puts the inverse on the history. Resolves with the ack, or
   * the reject after the ops were rolled back.
   */
  commit(ops: Op[], opts: { label: string; undoable?: boolean; announce?: string }): Promise<Ack | Reject> {
    if (ops.length === 0) return Promise.resolve({ t: 'ack', op_id: '', seq: this.seq });
    const chunks: Op[][] = [];
    for (let i = 0; i < ops.length; i += MAX_OPS_PER_BATCH) chunks.push(ops.slice(i, i + MAX_OPS_PER_BATCH));
    const inverses: Op[][] = [];
    const sends: Promise<Ack | Reject>[] = [];
    for (const chunk of chunks) {
      const inverse = this.applyLocal(chunk);
      inverses.push(inverse);
      sends.push(this.send(chunk, inverse));
    }
    if (opts.undoable !== false) this.history.record(inverses.reverse().flat(), opts.label);
    if (opts.announce) this.announce(opts.announce);
    return Promise.all(sends).then((rs) => {
      const rej = rs.find((r): r is Reject => r.t === 'reject');
      if (rej && opts.undoable !== false) this.history.dropLast('undo');
      return rej ?? rs[rs.length - 1]!;
    });
  }

  private applyLocal(ops: Op[]): Op[] {
    const touched = this.touch(ops);
    const inverse = applyBatch(this.state, ops);
    this.afterChange(touched, ops);
    return inverse;
  }

  private async send(ops: Op[], inverse: Op[]): Promise<Ack | Reject> {
    const op_id = uuidv7();
    this.sentIds.add(op_id);
    this.markPending(ops, 1);
    let r: Ack | Reject;
    try {
      r = await this.transport.send({ op_id, base_seq: this.seq, ops });
    } catch (e) {
      r = { t: 'reject', op_id, code: 'unavailable', message: e instanceof Error ? e.message : String(e) };
    }
    this.markPending(ops, -1);
    if (this.disposed) return r;
    if (r.t === 'ack') {
      this.ownSeqs.add(r.seq);
      this.advanceSeq();
    } else {
      // Roll back: the inverse, computed when the ops were applied.
      const touched = this.touch(inverse);
      applyBatch(this.state, inverse);
      this.afterChange(touched, inverse);
      for (const l of this.rejectListeners) l(r, ops);
      if (r.reason === 'space_full') this.announce(SPACE_FULL_MESSAGE);
    }
    return r;
  }

  private markPending(ops: Op[], d: 1 | -1) {
    for (const op of ops) {
      if (op.k !== 'win.set') continue;
      let m = this.pending.get(op.id);
      if (!m) this.pending.set(op.id, (m = new Map()));
      for (const f of Object.keys(op.p)) {
        const n = (m.get(f) ?? 0) + d;
        if (n <= 0) m.delete(f);
        else m.set(f, n);
      }
      if (m.size === 0) this.pending.delete(op.id);
    }
  }

  private advanceSeq() {
    while (this.ownSeqs.has(this.seq + 1)) {
      this.ownSeqs.delete(this.seq + 1);
      this.seq++;
    }
  }

  private onRemote(e: RemoteEvent) {
    if (this.disposed) return;
    if (e.t === 'snapshot') {
      this.state = emptyState();
      for (const w of e.windows) this.state.windows.set(w.id, structuredClone(w));
      for (const g of e.groups) this.state.groups.set(g.id, structuredClone(g));
      this.seq = e.seq;
      this.ownSeqs.clear();
      this.afterChange(new Set(this.state.windows.keys()), [], true);
      return;
    }
    if (this.sentIds.has(e.op_id)) {
      // Our own batch coming back: already applied; only the seq moves.
      this.sentIds.delete(e.op_id);
      if (e.seq > this.seq) this.ownSeqs.add(e.seq);
      this.advanceSeq();
      return;
    }
    if (e.seq <= this.seq) return;
    if (e.seq > this.seq + 1 && !this.ownSeqs.has(this.seq + 1)) {
      // A gap: ask for everything after what we have; it arrives through onRemote in order.
      void this.transport.resume(this.seq);
      return;
    }
    const ops = e.ops
      .map((op) => {
        if (op.k !== 'win.set') return op;
        const pend = this.pending.get(op.id);
        if (!pend) return op;
        const p: WindowPatch = {};
        for (const [k, v] of Object.entries(op.p)) if (!pend.has(k)) (p as Record<string, unknown>)[k] = v;
        return Object.keys(p).length ? { ...op, p } : null;
      })
      .filter((op): op is Op => op !== null);
    for (const op of e.ops) {
      if (op.k === 'win.delete') this.goneByOthers.add(op.id);
      if (op.k === 'win.restore') this.goneByOthers.delete(op.id);
    }
    const touched = this.touch(ops);
    applyBatch(this.state, ops, e.seq);
    this.seq = e.seq;
    this.advanceSeq();
    this.afterChange(touched, ops);
  }

  private touch(ops: Op[]): Set<string> {
    const s = new Set<string>();
    for (const op of ops) for (const id of windowIdsOf(op)) s.add(id);
    for (const op of ops) if (op.k === 'group.delete') for (const w of this.state.windows.values()) if (w.group_id === op.id) s.add(w.id);
    return s;
  }

  private afterChange(touched: Set<string>, ops: Op[], all = false) {
    // K3 space.set: the space's settings (grid, snap, background) live on the engine, not in the window state.
    for (const o of ops)
      if (o.k === 'space.set' && o.p.settings) {
        this.settings = { ...this.settings, ...o.p.settings };
        this.stage?.setAttribute('data-background', this.settings.background);
      }
    const listChanged = all || ops.some((o) => o.k === 'win.create' || o.k === 'win.delete' || o.k === 'win.restore');
    if (listChanged) {
      const alive = new Set([...this.state.windows.values()].filter((w) => !w.deleted_at).map((w) => w.id));
      // Keep the DOM order stable: existing ids keep their place, new ones go last.
      const next = this.ids.filter((id) => alive.has(id));
      for (const id of alive) if (!next.includes(id)) next.push(id);
      this.ids = next;
      for (const id of [...this.selection]) if (!alive.has(id)) this.selection.delete(id);
      if (this.focusedId && !alive.has(this.focusedId)) this.focusedId = this.activeId = null;
    }
    // A closed or minimized window can't stay focused or selected.
    for (const id of touched) {
      const w = this.state.windows.get(id);
      if (w && w.state !== 'normal') {
        this.selection.delete(id);
        if (this.focusedId === id) this.focusedId = this.activeId = null;
      }
    }
    if (all || listChanged || ops.some((o) => o.k === 'win.set' && o.p.z !== undefined)) this.refreshZ();
    if (all || ops.some((o) => o.k.startsWith('group.'))) {
      this.groupList = [...this.state.groups.values()];
      for (const l of this.groupListeners) l();
    }
    const dock = this.ids.filter((id) => this.state.windows.get(id)?.state === 'minimized').join('|');
    if (dock !== this.dock) {
      this.dock = dock;
      for (const l of this.dockListeners) l();
    }
    for (const id of touched) this.windowListeners.get(id)?.forEach((l) => l());
    if (touched.size || all) for (const l of this.anyListeners) l();
    if (all) for (const set of this.windowListeners.values()) set.forEach((l) => l());
    if (listChanged) for (const l of this.listListeners) l();
    this.emitUi();
    this.scheduleLod();
  }

  // ------------------------------------------------------------------ UI state

  private makeUi(): UiState {
    return { selection: new Set(this.selection), focusedId: this.focusedId, activeId: this.activeId, interacting: this.interacting, saving: this.saving };
  }
  private emitUi() {
    const u = this.ui;
    const same =
      u.focusedId === this.focusedId &&
      u.activeId === this.activeId &&
      u.interacting === this.interacting &&
      u.saving === this.saving &&
      u.selection.size === this.selection.size &&
      [...this.selection].every((id) => u.selection.has(id));
    if (same) return;
    this.ui = this.makeUi();
    for (const l of this.uiListeners) l();
  }

  /** The pointer shield (C §3.2): `.is-interacting` on the stage takes pointer events off every iframe and native view. */
  setInteracting(on: boolean): void {
    if (this.interacting === on) return;
    this.interacting = on;
    this.stage?.classList.toggle('is-interacting', on);
    // Not through React: a drag starts and ends without a commit for the shield.
    this.ui = this.makeUi();
  }

  select(ids: Iterable<string>, mode: 'replace' | 'add' | 'toggle' = 'replace'): void {
    const list = [...ids].filter((id) => onPlane(this.state.windows.get(id) ?? ({ deleted_at: 'x' } as unknown as CanvasWindow)));
    if (mode === 'replace') this.selection = new Set(list);
    else
      for (const id of list) {
        if (mode === 'toggle' && this.selection.has(id)) this.selection.delete(id);
        else this.selection.add(id);
      }
    this.emitUi();
    this.scheduleLod();
  }
  clearSelection(): void {
    this.selection.clear();
    this.focusedId = null;
    this.activeId = null;
    this.emitUi();
    this.scheduleLod();
  }
  selectedIds(): string[] {
    return [...this.selection];
  }

  /** Focus a window: select it, bring it to front, and (with `active`) give its content input. */
  setFocus(id: string | null, opts: { active?: boolean; front?: boolean; keepSelection?: boolean } = {}): void {
    const w = id ? this.state.windows.get(id) : undefined;
    if (id && (!w || !onPlane(w))) return;
    this.focusedId = id;
    this.activeId = id && opts.active ? id : null;
    if (id) {
      if (!opts.keepSelection) this.selection = new Set([id]);
      else this.selection.add(id);
      this.mru.set(id, ++this.mruClock);
    }
    this.emitUi();
    this.scheduleLod();
    if (id && opts.front) this.bringToFront([id]);
  }
  setActive(on: boolean): void {
    this.activeId = on ? this.focusedId : null;
    this.emitUi();
  }

  // ------------------------------------------------------------------ z-order

  topZ(): string | null {
    return maxKey(this.windows().map((w) => w.z));
  }

  /** The z ops that put these windows on top, in their current order, plus a renumbering if a key grows past 48 chars. */
  frontOps(ids: readonly string[]): Op[] {
    const ws = ids.map((id) => this.state.windows.get(id)).filter((w): w is CanvasWindow => !!w && !w.deleted_at);
    if (ws.length === 0) return [];
    const others = this.windows().filter((w) => !ids.includes(w.id));
    const top = maxKey(others.map((w) => w.z));
    // Already on top, in this order: nothing to do.
    const sorted = [...ws].sort((a, b) => compareKeys(a.z, b.z));
    if (top === null || sorted.every((w) => compareKeys(w.z, top) > 0)) return [];
    let k = top;
    const ops: Op[] = [];
    for (const w of sorted) {
      k = keyAfter(k);
      ops.push({ k: 'win.set', id: w.id, p: { z: k } });
    }
    const after = new Map(this.windows().map((w) => [w.id, w.z]));
    for (const op of ops) if (op.k === 'win.set' && op.p.z) after.set(op.id, op.p.z);
    if (needsRenumber(after.values())) {
      const fresh = renumber([...after].map(([id, z]) => ({ id, z })));
      return [...fresh].map(([id, z]) => ({ k: 'win.set', id, p: { z } }) as Op);
    }
    return ops;
  }

  bringToFront(ids: readonly string[]): void {
    const ops = this.frontOps(ids);
    if (ops.length) void this.commit(ops, { label: 'Bring to front', undoable: false });
  }

  // ------------------------------------------------------------------ windows

  /** Open a window (C §3.9): at `at` (its top left, world units) or in the first free slot. */
  async openWindow<P extends object>(spec: OpenSpec<P>, at?: Point): Promise<CanvasWindow> {
    const k = this.kindMap.get(spec.kind);
    if (!k) throw new CanvasError('invalid', `unknown window kind ${spec.kind}`);
    if (k.available === 'reserved') throw new CanvasError('invalid', `${k.label} isn't available yet`);
    // The terminal bridge has one attachment per session, even when a window is docked.
    const resource = spec.kind === 'terminal_local' || spec.kind === 'terminal_cloud' || spec.kind === 'computer';
    if (spec.ref && resource) {
      const existing = this.findWindow(spec.ref, (w) => w.kind === spec.kind);
      if (existing && this.focusWindow(existing.id)) return this.getWindow(existing.id)!;
    }
    if (this.isFull()) {
      this.announce(SPACE_FULL_MESSAGE);
      throw new CanvasError('conflict', SPACE_FULL_MESSAGE, 'space_full');
    }
    const size = this.openSize(spec);
    if (propsBytes(spec.props) > MAX_PROPS_BYTES) throw new CanvasError('invalid', 'A window keeps at most 8 KB of settings.');
    const rect = at ? { x: Math.round(at.x), y: Math.round(at.y), ...size } : placeNew(size, { ...this.camera.get(), ...this.camera.getViewport() }, this.windows().filter(onPlane).map((w) => w.rect), SAFE_AREA_PX);
    const win: CanvasWindow = {
      id: uuidv7(),
      space_id: this.spaceId,
      kind: spec.kind,
      ref: spec.ref,
      rect,
      z: keyAfter(this.topZ()),
      state: 'normal',
      group_id: null,
      title: spec.title.slice(0, 200),
      locked: false,
      props: (spec.props ?? {}) as CanvasWindow['props'],
      version: 0,
    };
    const r = await this.commit([{ k: 'win.create', window: win }], { label: 'Open window', announce: `${win.title || k.label} opened` });
    if (r.t === 'reject') throw new CanvasError(r.code, r.reason === 'space_full' ? SPACE_FULL_MESSAGE : r.message, r.reason);
    this.setFocus(win.id, { active: false });
    if (resource && !at && !this.hasScreenLayout()) this.revealHook?.(win.id);
    return this.state.windows.get(win.id) ?? win;
  }

  /** The size `openWindow` gives a spec: `spec.size` clamped to the kind's min and max, or the kind's default. */
  openSize(spec: Pick<OpenSpec, 'kind' | 'size'>): { w: number; h: number } {
    const k = this.kindMap.get(spec.kind);
    if (!k) return spec.size ? { w: Math.round(spec.size.w), h: Math.round(spec.size.h) } : { w: 400, h: 300 };
    const s = spec.size;
    return s && Number.isFinite(s.w) && Number.isFinite(s.h) ? { w: Math.round(clamp(s.w, k.min.w, k.max.w)), h: Math.round(clamp(s.h, k.min.h, k.max.h)) } : { ...k.default };
  }

  /** The first live window showing `ref` (and passing `match`), or null. */
  findWindow(ref: Ref, match?: (w: CanvasWindow) => boolean): CanvasWindow | null {
    for (const id of this.ids) {
      const w = this.state.windows.get(id)!;
      if (w.ref && w.ref.type === ref.type && w.ref.id === ref.id && (!match || match(w))) return w;
    }
    return null;
  }

  /** Focus a window from outside (A's flights, a notification): reopen it if closed or minimized, bring it to front, show it. */
  focusWindow(id: string): boolean {
    const w = this.state.windows.get(id);
    if (!w || w.deleted_at) return false;
    if (w.state !== 'normal') void this.commit([{ k: 'win.set', id, p: { state: 'normal' } }], { label: 'Restore window' });
    this.setFocus(id, { front: !this.hasScreenLayout() });
    this.revealHook?.(id);
    return true;
  }
  /** Set by the stage: glide the camera so a window is in view. */
  private revealHook: ((id: string) => void) | null = null;
  setRevealHook(fn: ((id: string) => void) | null): void {
    this.revealHook = fn;
  }

  setWindowState(ids: readonly string[], state: WindowState, label: string): Promise<Ack | Reject> {
    const ops: Op[] = [];
    for (const id of ids) {
      const w = this.state.windows.get(id);
      if (!w || w.deleted_at || w.state === state) continue;
      // A locked window can't be closed (C §3.5); minimizing it is allowed.
      if (state === 'docked' && w.locked) continue;
      ops.push({ k: 'win.set', id, p: { state } });
    }
    const names = ops.map((o) => (o.k === 'win.set' ? this.state.windows.get(o.id)?.title : '')).filter(Boolean);
    const verb = state === 'minimized' ? 'minimized' : state === 'docked' ? 'closed' : 'restored';
    return this.commit(ops, { label, announce: names.length ? `${names.length === 1 ? names[0] : `${names.length} windows`} ${verb}` : undefined });
  }

  deleteWindows(ids: readonly string[]): Promise<Ack | Reject> {
    const ops: Op[] = ids.filter((id) => this.state.windows.get(id) && !this.state.windows.get(id)!.deleted_at && !this.state.windows.get(id)!.locked).map((id) => ({ k: 'win.delete', id }) as Op);
    return this.commit(ops, { label: 'Delete window', announce: ops.length ? `${ops.length === 1 ? 'Window' : `${ops.length} windows`} deleted` : undefined });
  }

  restoreWindow(id: string): Promise<Ack | Reject> {
    if (this.isFull()) {
      this.announce(SPACE_FULL_MESSAGE);
      return Promise.resolve({ t: 'reject', op_id: '', code: 'conflict', message: SPACE_FULL_MESSAGE, reason: 'space_full' });
    }
    return this.commit([{ k: 'win.restore', id }], { label: 'Restore window', announce: 'Window restored' });
  }

  setLocked(ids: readonly string[], locked: boolean): Promise<Ack | Reject> {
    const ops: Op[] = ids.filter((id) => this.state.windows.get(id) && this.state.windows.get(id)!.locked !== locked).map((id) => ({ k: 'win.set', id, p: { locked } }) as Op);
    return this.commit(ops, { label: locked ? 'Lock' : 'Unlock', announce: ops.length ? `${ops.length === 1 ? 'Window' : `${ops.length} windows`} ${locked ? 'locked' : 'unlocked'}` : undefined });
  }

  rename(id: string, title: string): Promise<Ack | Reject> {
    const w = this.state.windows.get(id);
    const t = title.trim().slice(0, 200);
    if (!w || w.title === t) return Promise.resolve({ t: 'ack', op_id: '', seq: this.seq });
    return this.commit([{ k: 'win.set', id, p: { title: t } }], { label: 'Rename', announce: `Renamed to ${t}` });
  }

  /**
   * Merge a patch into a window's props: one `win.set`, applied at once,
   * saved through the transport, rolled back on a reject, and one undo step.
   * A key set to `undefined` is removed. Props over 8 KB (K1) are refused
   * before anything is applied.
   */
  setProps(id: string, patch: Record<string, unknown>, label = 'Change window'): Promise<Ack | Reject> {
    const w = this.state.windows.get(id);
    if (!w || w.deleted_at) return Promise.resolve({ t: 'reject', op_id: '', code: 'not_found', message: 'No such window in this space.' });
    const props: Record<string, unknown> = { ...w.props, ...patch };
    for (const [k, v] of Object.entries(props)) if (v === undefined) delete props[k];
    if (propsBytes(props) > MAX_PROPS_BYTES) return Promise.resolve({ t: 'reject', op_id: '', code: 'invalid', message: 'A window keeps at most 8 KB of settings.' });
    return this.commit([{ k: 'win.set', id, p: { props } }], { label });
  }

  /** Move windows to rects (arrange, layouts, nudges) as one batch and one undo step. */
  setRects(rects: ReadonlyMap<string, Rect>, label: string, extra: Op[] = [], announce?: string): Promise<Ack | Reject> {
    const ops: Op[] = [...extra];
    for (const [id, r] of rects) {
      const w = this.state.windows.get(id);
      if (!w || w.deleted_at) continue;
      if (w.rect.x === r.x && w.rect.y === r.y && w.rect.w === r.w && w.rect.h === r.h) continue;
      ops.push({ k: 'win.set', id, p: { rect: { ...r } } });
    }
    return this.commit(ops, { label, announce });
  }

  // ------------------------------------------------------------------ groups

  groupWindows(ids: readonly string[], name = 'Group'): Promise<Ack | Reject> | null {
    const members = ids.filter((id) => onPlane(this.state.windows.get(id) ?? ({ deleted_at: 'x' } as unknown as CanvasWindow)));
    if (members.length < 2) return null;
    const lowest = members.map((id) => this.state.windows.get(id)!.z).sort(compareKeys)[0]!;
    const group: CanvasGroup = { id: uuidv7(), space_id: this.spaceId, name: name.slice(0, 80), z: lowest, version: 0 };
    const ops: Op[] = [{ k: 'group.create', group }, ...members.map((id) => ({ k: 'win.set', id, p: { group_id: group.id } }) as Op)];
    return this.commit(ops, { label: 'Group', announce: `${members.length} windows grouped` });
  }

  ungroup(groupIds: readonly string[]): Promise<Ack | Reject> | null {
    const ops: Op[] = [];
    for (const gid of groupIds) {
      if (!this.state.groups.get(gid)) continue;
      for (const w of this.windows()) if (w.group_id === gid) ops.push({ k: 'win.set', id: w.id, p: { group_id: null } });
      ops.push({ k: 'group.delete', id: gid });
    }
    if (!ops.length) return null;
    return this.commit(ops, { label: 'Ungroup', announce: 'Ungrouped' });
  }

  groupMembers(gid: string): CanvasWindow[] {
    return this.windows().filter((w) => w.group_id === gid && onPlane(w));
  }

  // ------------------------------------------------------------------ undo

  undo(): void {
    this.history.undo(
      (id) => this.goneByOthers.has(id),
      (ops, label) => this.applyHistory(ops, label, 'redo'),
    );
  }
  redo(): void {
    this.history.redo(
      (id) => this.goneByOthers.has(id),
      (ops, label) => this.applyHistory(ops, label, 'undo'),
    );
  }
  private applyHistory(ops: Op[], label: string, into: 'undo' | 'redo'): Op[] {
    const inverse = this.applyLocal(ops);
    void this.send(ops, inverse).then((r) => {
      if (r.t === 'reject') this.history.dropLast(into);
    });
    this.announce(`${into === 'redo' ? 'Undid' : 'Redid'} ${label.toLowerCase()}`);
    return inverse;
  }

  // ------------------------------------------------------------------ LOD

  /** Recompute levels on the next frame (demotions now, promotions once the camera has settled). */
  scheduleLod(): void {
    if (this.lodQueued || this.disposed) return;
    this.lodQueued = true;
    raf(() => {
      this.lodQueued = false;
      this.runLod();
    });
  }
  private scheduleLodAfterSettle() {
    if (this.lodTimer) clearTimeout(this.lodTimer);
    this.lodTimer = setTimeout(() => {
      this.lodTimer = null;
      this.scheduleLod();
    }, PROMOTE_DELAY_MS);
  }

  private runLod() {
    if (this.disposed) return;
    const settled = !this.camera.isMoving() || this.camera.sinceMove() >= PROMOTE_DELAY_MS;
    const promote = settled && !this.interacting;
    const layout = this.screenLayout;
    const next = assignLod(this.windows(), this.camera.get(), this.camera.getViewport(), this.focusedId, this.budgets, {
      prev: this.levels,
      promote,
      selected: this.selection,
      mru: this.mru,
      costOf: this.costOf,
      screenOf: layout
        ? (w) => {
            const p = layout(w);
            return p ? { rect: placedRect(w, p), zoom: p.scale } : null;
          }
        : undefined,
    });
    const rank = (l: Level) => (l === 'hot' ? 2 : l === 'warm' ? 1 : 0);
    const promotions: string[] = [];
    for (const [id, to] of next) {
      const from = this.levels.get(id) ?? 'cold';
      if (from === to) continue;
      if (rank(to) > rank(from)) promotions.push(id);
      else this.setLevel(id, from, to);
    }
    // Promotions: windows with a live cost mount one per frame, so a settle never mounts eight terminals in one task.
    this.promoteQueue = promotions.filter((id) => this.costOf(this.state.windows.get(id)!) !== 'none');
    for (const id of promotions) if (!this.promoteQueue.includes(id)) this.setLevel(id, this.levels.get(id) ?? 'cold', next.get(id)!);
    this.pendingLevels = next;
    if (this.promoteQueue.length) this.drainPromotions();
  }
  private pendingLevels = new Map<string, Level>();
  private draining = false;
  private drainPromotions() {
    if (this.draining) return;
    this.draining = true;
    const step = () => {
      const id = this.promoteQueue.shift();
      if (id === undefined || this.disposed) {
        this.draining = false;
        return;
      }
      const to = this.pendingLevels.get(id);
      const from = this.levels.get(id) ?? 'cold';
      if (to && to !== from) this.setLevel(id, from, to);
      raf(step);
    };
    step();
  }

  private setLevel(id: string, from: Level, to: Level) {
    const w = this.state.windows.get(id);
    const demoting = (from === 'hot' || from === 'warm') && (to === 'cold' || to === 'frozen');
    if (demoting && w) this.captureSnapshot(w);
    this.levels.set(id, to);
    if (w) rendererFor(w.kind)?.onLevel?.(from, to, w);
    this.levelListeners.get(id)?.forEach((l) => l());
    this.levelsVersion++;
    for (const l of this.anyLevelListeners) l();
  }
  private levelsVersion = 0;
  private anyLevelListeners = new Set<Listener>();
  /** Any window's level changed (the screen reader's Windows list). */
  subscribeAnyLevel(l: Listener): () => void {
    this.anyLevelListeners.add(l);
    return () => this.anyLevelListeners.delete(l);
  }
  /** A number that changes whenever a level does. */
  levelsKey(): number {
    return this.levelsVersion;
  }

  private captureSnapshot(w: CanvasWindow) {
    const fn = this.capturers.get(w.id);
    const done = (s: SnapshotData | null) => {
      if (!s) return;
      this.snapshots.set(w.id, s);
      this.levelListeners.get(w.id)?.forEach((l) => l());
    };
    try {
      const r = fn ? fn() : (rendererFor(w.kind)?.capture?.(w) ?? null);
      if (r && typeof (r as Promise<unknown>).then === 'function') void (r as Promise<SnapshotData | null>).then(done, () => {});
      else done(r as SnapshotData | null);
    } catch {
      // A failed capture keeps the last snapshot; the Snapshot renders without one.
    }
  }

  provideSnapshot(id: string, fn: CaptureFn): () => void {
    this.capturers.set(id, fn);
    return () => {
      if (this.capturers.get(id) === fn) this.capturers.delete(id);
    };
  }

  /** Mount a frozen or cold window live again (the frozen card's Reload): it takes focus, which puts it first in its budget. */
  reload(id: string): void {
    this.setFocus(id, { front: true });
  }

  setBudgets(b: LiveBudgets): void {
    this.budgets = b;
    this.scheduleLod();
  }

  // ------------------------------------------------------------------ announcements

  /** The live region (C §3.13): "Terminal moved to 320, 140". */
  announce(msg: string): void {
    const el = this.liveRegion;
    if (!el) return;
    // Clear then set, so the same words twice are read twice.
    el.textContent = '';
    raf(() => {
      el.textContent = msg;
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.lodTimer) clearTimeout(this.lodTimer);
    for (const u of this.unsubs) u();
    this.camera.dispose();
  }
}

function add<K>(m: Map<K, Set<Listener>>, k: K, l: Listener): () => void {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  s.add(l);
  return () => {
    s.delete(l);
    if (s.size === 0) m.delete(k);
  };
}

const raf = (cb: () => void): void => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(cb);
  else setTimeout(cb, 16);
};

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
