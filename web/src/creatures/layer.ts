/**
 * The creature layer (spec/v3/workstreams/B-brain.md §6.9, B-50; A-agents.md
 * §3.14): one page-level WebGL2 canvas, pointer-events none, that draws every
 * live creature outside the Brain: the Agents hero and bench (mounted into
 * host elements), perches on canvas windows, and flights between them.
 *
 * B draws; A decides when. A starts a flight only on K7 `dispatch.accepted`
 * and brings it home on `dispatch.finished`; this layer never flies on its
 * own and never invents a state.
 *
 * The API A drives (all on `getCreatureLayer()`):
 *   mount(host, agent, size, opts?) -> MountHandle   draw a creature centred in `host`
 *   setState(agentId, state, reason?)                K7 state (reason only with `disabled`)
 *   setGaze(agentId, target)                         where its eyes look
 *   fly(agentId, fromRect, toRect, opts?) -> Promise<FlightResult>
 *   perch(agentId, windowId, opts?)                  sit on a window's top edge
 *   release(agentId)                                 back to its mount (or gone)
 *   setCalm(on), configure({...}), stats()
 *
 * Rules (§6.9, SPEC §3.4):
 * - A flight is a cubic arc whose apex sits 18% of the chord above it,
 *   650 to 900 ms by distance, on the one curve. At most 3 fly at once; more
 *   wait for a free slot and start 120 ms apart.
 * - Calm or reduced motion: a flight is an instant cut (it resolves at once
 *   with `cut: true`) and creatures hold their still poses.
 * - Perches are 24 px on the window's top-right edge, eyes down; several
 *   line up leftward 4 px apart, in the order they perched. A perch follows
 *   its window, read once per frame.
 * - The layer sits above window content and below popovers, sheets, modals
 *   and toasts (z 40 under the kit's z 50 overlays).
 * - Each drawn creature has an invisible `<button>` proxy with its accessible
 *   name ("Ledger, working") and `data-agent-avatar`, for clicks, focus and
 *   the flicker harness's avatar exclusion (2.1 CR12).
 *
 * Without WebGL2 (no GPU, tests) the layer keeps the same state, proxies and
 * counts, and mounted creatures fall back to the static SVG (`<CreatureSvg>`'s
 * markup), so nothing pretends and nothing breaks.
 */
import { easeInstrument } from '../instrument/ease';
import { CREATURE_FLOATS } from './glsl';
import { CreatureRenderer, packCreature, type CreatureInstance } from './gl';
import { gazeChanged, gazeToward, VIEWER, type Gaze, type Point } from './gaze';
import { AnchorCache, onTokensChange, readCreatureInks } from './inks';
import { resolveCreature, type CreatureAgentInput, type CreatureRef } from './defaults';
import type { AgentState } from './rig';
import { normaliseState, stateWords, type StateReason } from './state';
import { creatureSvgMarkup } from './svg-markup';

/** An agent as the layer needs it. */
export type CreatureAgent = CreatureAgentInput & { name: string };

/** A screen rectangle (a DOMRect fits). */
export type LayerRect = { x: number; y: number; width: number; height: number };

export type GazeTarget = Point | { agentId: string } | 'viewer' | 'down' | null;

export type MountOptions = {
  state?: AgentState;
  reason?: StateReason | null;
  /** Draw as the Conductor (pearl, tick ring room); implied by the agent's family. */
  conductor?: boolean;
  /** The proxy's accessible name, when it isn't "Name, state". */
  label?: string;
  /** The proxy is out of the tab order (the host already has a focusable control). */
  decorative?: boolean;
};

export type MountHandle = {
  readonly agentId: string;
  /** Change the agent, size or options in place. */
  update(next: { agent?: CreatureAgent; size?: number } & MountOptions): void;
  unmount(): void;
};

export type FlyOptions = {
  /** The agent, when the layer hasn't seen it (no mount yet). */
  agent?: CreatureAgent;
  /** Body diameter in CSS px at the start and the end (default 24, the perch size). */
  fromSize?: number;
  toSize?: number;
  signal?: AbortSignal;
};

export type FlightResult = { agentId: string; cut: boolean; cancelled: boolean };

export type PerchOptions = { agent?: CreatureAgent };

export type LayerStats = { flights: number; queued: number; perches: number; mounts: number; drawn: number; frames: number; gl: boolean };

export type LayerConfig = {
  /** A canvas window's on-screen rect (default: the `[data-window-id]` element's box). */
  windowRect?: (windowId: string) => LayerRect | null;
  /** A proxy was clicked: where it was drawn. */
  onActivate?: (agentId: string, where: 'mount' | 'perch' | 'flight' | 'parked') => void;
};

export interface CreatureLayer {
  mount(host: HTMLElement, agent: CreatureAgent, size: number, opts?: MountOptions): MountHandle;
  /** Tell the layer about an agent without drawing it (so a later fly or perch knows its look). */
  upsertAgent(agent: CreatureAgent): void;
  setState(agentId: string, state: AgentState, reason?: StateReason | null): void;
  setGaze(agentId: string, target: GazeTarget): void;
  fly(agentId: string, fromRect: LayerRect, toRect: LayerRect, opts?: FlyOptions): Promise<FlightResult>;
  perch(agentId: string, windowId: string, opts?: PerchOptions): void;
  release(agentId: string): void;
  setCalm(on: boolean): void;
  configure(c: LayerConfig): void;
  stats(): LayerStats;
  destroy(): void;
}

/** The perch size and spacing (A §3.14). */
export const PERCH_PX = 24;
export const PERCH_GAP_PX = 4;
/** Flights (§6.9). */
export const FLIGHT_MAX = 3;
export const FLIGHT_STAGGER_MS = 120;
export const FLIGHT_MIN_MS = 650;
export const FLIGHT_MAX_MS = 900;
export const FLIGHT_APEX = 0.18;
/** The distance (px) at which a flight takes its longest. */
export const FLIGHT_FAR_PX = 1200;
/** z: above window content, under the kit's z-50 overlays. */
export const LAYER_Z = 40;

/** How long a flight of `dist` px takes (650 to 900 ms). */
export function flightMs(dist: number): number {
  const k = Math.min(1, Math.max(0, dist / FLIGHT_FAR_PX));
  return FLIGHT_MIN_MS + (FLIGHT_MAX_MS - FLIGHT_MIN_MS) * k;
}

const centre = (r: LayerRect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** A point on the flight arc at eased progress e: a cubic whose apex sits 18% of the chord above it. */
export function flightPoint(from: Point, to: Point, e: number): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  // The apex of a cubic with both controls lifted by k sits 0.75k off the chord.
  const lift = (FLIGHT_APEX * len) / 0.75;
  const c1 = { x: from.x + dx / 3, y: from.y + dy / 3 - lift };
  const c2 = { x: from.x + (2 * dx) / 3, y: from.y + (2 * dy) / 3 - lift };
  const u = 1 - e;
  return {
    x: u * u * u * from.x + 3 * u * u * e * c1.x + 3 * u * e * e * c2.x + e * e * e * to.x,
    y: u * u * u * from.y + 3 * u * u * e * c1.y + 3 * u * e * e * c2.y + e * e * e * to.y,
  };
}

/** Where the i-th creature perched on a window sits (centre, screen px): its top-right edge, lining up leftward. */
export function perchPoint(win: LayerRect, i: number, size = PERCH_PX): Point {
  const r = size / 2;
  return { x: win.x + win.width - 12 - r - i * (size + PERCH_GAP_PX), y: win.y - r * 0.55 };
}

type Mount = {
  host: HTMLElement;
  size: number;
  opts: MountOptions;
  proxy: HTMLButtonElement;
  fallback: HTMLSpanElement | null;
};

type Flight = {
  from: Point;
  to: Point;
  fromSize: number;
  toSize: number;
  t0: number;
  dur: number;
  resolve: (r: FlightResult) => void;
  onAbort?: () => void;
  signal?: AbortSignal;
};

type Queued = { agentId: string; fromRect: LayerRect; toRect: LayerRect; opts: FlyOptions; resolve: (r: FlightResult) => void };

type Entry = {
  agent: CreatureAgent | null;
  ref: CreatureRef | null;
  state: AgentState;
  reason: StateReason | null;
  prev: AgentState;
  morphT0: number;
  stateT0: number;
  gazeTarget: GazeTarget;
  gaze: Gaze;
  gazeFrom: Gaze;
  gazeT0: number;
  mounts: Set<Mount>;
  perch: { windowId: string; order: number } | null;
  parked: { at: Point; size: number } | null;
  flight: Flight | null;
  /** The proxy for perches, flights and parking (mounts have their own). */
  floatProxy: HTMLButtonElement | null;
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function reducedMotion(): boolean {
  try {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function defaultWindowRect(id: string): LayerRect | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector(`[data-window-id="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&')}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

class Layer implements CreatureLayer {
  private entries = new Map<string, Entry>();
  private mountCount = 0;
  private perchOrder = 0;
  private active = 0;
  private queue: Queued[] = [];
  private lastStart = -Infinity;
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private calmFlag = false;
  private config: LayerConfig = {};
  private canvas: HTMLCanvasElement | null = null;
  private proxies: HTMLDivElement | null = null;
  private renderer: CreatureRenderer | null = null;
  private glFailed = false;
  private anchors = new AnchorCache();
  private raf = 0;
  private frames = 0;
  private drawn = 0;
  private lastKey = '';
  private buf = new Float32Array(CREATURE_FLOATS * 16);
  private unwatch: (() => void) | null = null;
  private mq: MediaQueryList | null = null;

  private get calm(): boolean {
    return this.calmFlag || reducedMotion();
  }

  // ---- registry ----

  private entry(id: string): Entry {
    let e = this.entries.get(id);
    if (!e) {
      e = {
        agent: null,
        ref: null,
        state: 'idle',
        reason: null,
        prev: 'idle',
        morphT0: -1e9,
        stateT0: -1e9,
        gazeTarget: null,
        gaze: VIEWER,
        gazeFrom: VIEWER,
        gazeT0: -1e9,
        mounts: new Set(),
        perch: null,
        parked: null,
        flight: null,
        floatProxy: null,
      };
      this.entries.set(id, e);
    }
    return e;
  }

  upsertAgent(agent: CreatureAgent): void {
    const e = this.entry(agent.id);
    e.agent = agent;
    e.ref = resolveCreature(agent);
    this.labelAll(e);
    this.wake();
  }

  private gc(id: string): void {
    const e = this.entries.get(id);
    if (e && !e.mounts.size && !e.perch && !e.flight && !e.parked) {
      e.floatProxy?.remove();
      e.floatProxy = null;
    }
  }

  // ---- mounts ----

  mount(host: HTMLElement, agent: CreatureAgent, size: number, opts: MountOptions = {}): MountHandle {
    this.ensureDom();
    this.upsertAgent(agent);
    let e = this.entry(agent.id);
    if (opts.state) this.applyState(e, opts.state, opts.reason ?? null, true);
    const proxy = this.makeProxy(agent.id, 'mount');
    proxy.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;background:transparent;cursor:pointer;';
    if (opts.decorative) proxy.tabIndex = -1;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(proxy);
    const m: Mount = { host, size, opts, proxy, fallback: null };
    e.mounts.add(m);
    this.mountCount++;
    this.label(e, proxy, opts.label);
    this.gl();
    this.syncFallback(e, m);
    this.wake();
    let gone = false;
    return {
      agentId: agent.id,
      update: (next) => {
        if (gone) return;
        if (next.agent && next.agent.id !== e.agent?.id) {
          // A different agent: move the mount.
          e.mounts.delete(m);
          this.gc(e.agent?.id ?? '');
          this.upsertAgent(next.agent);
          e = this.entry(next.agent.id);
          e.mounts.add(m);
          m.proxy.dataset.agentId = next.agent.id;
        } else if (next.agent) this.upsertAgent(next.agent);
        if (next.size !== undefined) m.size = next.size;
        m.opts = { ...m.opts, ...next };
        if (next.state) this.applyState(e, next.state, next.reason ?? null, false);
        m.proxy.tabIndex = m.opts.decorative ? -1 : 0;
        this.label(e, m.proxy, m.opts.label);
        this.syncFallback(e, m);
        this.wake();
      },
      unmount: () => {
        if (gone) return;
        gone = true;
        e.mounts.delete(m);
        this.mountCount--;
        m.proxy.remove();
        m.fallback?.remove();
        this.gc(e.agent?.id ?? '');
        this.wake();
      },
    };
  }

  // ---- state and gaze ----

  private applyState(e: Entry, state: AgentState, reason: StateReason | null, initial: boolean): void {
    const n = normaliseState(state, reason);
    if (e.state === n.state && e.reason === (n.reason ?? null)) return;
    const t = now();
    e.prev = initial ? n.state : e.state;
    e.morphT0 = initial ? -1e9 : t;
    e.stateT0 = initial ? -1e9 : t;
    e.state = n.state;
    e.reason = n.reason ?? null;
    this.labelAll(e);
    for (const m of e.mounts) this.syncFallback(e, m);
  }

  setState(agentId: string, state: AgentState, reason: StateReason | null = null): void {
    this.applyState(this.entry(agentId), state, reason, false);
    this.wake();
  }

  setGaze(agentId: string, target: GazeTarget): void {
    const e = this.entry(agentId);
    e.gazeTarget = target;
    this.wake();
  }

  private aim(e: Entry, at: Point, t: number): void {
    const tg = e.gazeTarget;
    let g: Gaze = VIEWER;
    if (tg === 'down') g = [0, -0.45];
    else if (tg && typeof tg === 'object' && 'agentId' in tg) {
      const other = this.entries.get(tg.agentId);
      const p = other ? this.positionOf(other) : null;
      g = p ? gazeToward(at, p.at) : VIEWER;
    } else if (tg && typeof tg === 'object') g = gazeToward(at, tg);
    else if (e.perch) g = [0, -0.45]; // perched: eyes down into the window (A §3.14)
    if (gazeChanged(e.gaze, g)) {
      // Start the 180 ms ease from wherever the eyes are now (the shader eases from, to, t0).
      e.gazeFrom = e.gaze;
      e.gaze = g;
      e.gazeT0 = t;
    }
  }

  // ---- flights and perches ----

  fly(agentId: string, fromRect: LayerRect, toRect: LayerRect, opts: FlyOptions = {}): Promise<FlightResult> {
    this.ensureDom();
    if (opts.agent) this.upsertAgent(opts.agent);
    const e = this.entry(agentId);
    if (opts.signal?.aborted) return Promise.resolve({ agentId, cut: false, cancelled: true });
    if (this.calm) {
      // Calm and reduced motion: an instant cut (SPEC §3.4). It lands where it was going.
      this.cancelFlight(e);
      e.parked = { at: centre(toRect), size: opts.toSize ?? PERCH_PX };
      this.syncFloatProxy(e);
      this.wake();
      return Promise.resolve({ agentId, cut: true, cancelled: false });
    }
    return new Promise((resolve) => {
      const q: Queued = { agentId, fromRect, toRect, opts, resolve };
      opts.signal?.addEventListener(
        'abort',
        () => {
          const i = this.queue.indexOf(q);
          if (i >= 0) {
            this.queue.splice(i, 1);
            resolve({ agentId, cut: false, cancelled: true });
          }
        },
        { once: true },
      );
      this.queue.push(q);
      this.pump();
    });
  }

  private pump(): void {
    if (this.queueTimer) return;
    while (this.queue.length && this.active < FLIGHT_MAX) {
      const wait = this.lastStart + FLIGHT_STAGGER_MS - now();
      if (wait > 0) {
        this.queueTimer = setTimeout(() => {
          this.queueTimer = null;
          this.pump();
        }, wait);
        return;
      }
      const q = this.queue.shift()!;
      this.start(q);
    }
  }

  private start(q: Queued): void {
    const e = this.entry(q.agentId);
    this.cancelFlight(e);
    const from = centre(q.fromRect);
    const to = centre(q.toRect);
    const t = now();
    this.lastStart = t;
    this.active++;
    e.perch = null;
    e.parked = null;
    const f: Flight = {
      from,
      to,
      fromSize: q.opts.fromSize ?? PERCH_PX,
      toSize: q.opts.toSize ?? PERCH_PX,
      t0: t,
      dur: flightMs(Math.hypot(to.x - from.x, to.y - from.y)),
      resolve: q.resolve,
      signal: q.opts.signal,
    };
    if (q.opts.signal) {
      f.onAbort = () => {
        if (e.flight === f) this.endFlight(e, { agentId: q.agentId, cut: false, cancelled: true });
      };
      q.opts.signal.addEventListener('abort', f.onAbort, { once: true });
    }
    e.flight = f;
    this.syncFloatProxy(e);
    this.wake();
  }

  private endFlight(e: Entry, r: FlightResult, landed?: Point): void {
    const f = e.flight;
    if (!f) return;
    e.flight = null;
    if (f.onAbort) f.signal?.removeEventListener('abort', f.onAbort);
    this.active--;
    if (landed) e.parked = { at: landed, size: f.toSize };
    this.syncFloatProxy(e);
    f.resolve(r);
    this.pump();
  }

  private cancelFlight(e: Entry): void {
    if (e.flight) this.endFlight(e, { agentId: e.agent?.id ?? '', cut: false, cancelled: true });
  }

  perch(agentId: string, windowId: string, opts: PerchOptions = {}): void {
    this.ensureDom();
    if (opts.agent) this.upsertAgent(opts.agent);
    const e = this.entry(agentId);
    this.cancelFlight(e);
    e.parked = null;
    e.perch = { windowId, order: ++this.perchOrder };
    this.syncFloatProxy(e);
    this.wake();
  }

  release(agentId: string): void {
    const e = this.entries.get(agentId);
    if (!e) return;
    this.cancelFlight(e);
    e.perch = null;
    e.parked = null;
    this.syncFloatProxy(e);
    this.gc(agentId);
    this.wake();
  }

  setCalm(on: boolean): void {
    this.calmFlag = on;
    if (this.calm) for (const e of this.entries.values()) if (e.flight) this.endFlight(e, { agentId: e.agent?.id ?? '', cut: true, cancelled: false }, e.flight.to);
    this.lastKey = '';
    this.wake();
  }

  configure(c: LayerConfig): void {
    this.config = { ...this.config, ...c };
  }

  stats(): LayerStats {
    let flights = 0;
    let perches = 0;
    for (const e of this.entries.values()) {
      if (e.flight) flights++;
      if (e.perch) perches++;
    }
    return { flights, queued: this.queue.length, perches, mounts: this.mountCount, drawn: this.drawn, frames: this.frames, gl: !!this.renderer };
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.queueTimer) clearTimeout(this.queueTimer);
    for (const e of this.entries.values()) {
      this.cancelFlight(e);
      for (const m of e.mounts) {
        m.proxy.remove();
        m.fallback?.remove();
      }
      e.floatProxy?.remove();
    }
    this.entries.clear();
    for (const q of this.queue) q.resolve({ agentId: q.agentId, cut: false, cancelled: true });
    this.queue = [];
    this.unwatch?.();
    this.renderer?.dispose();
    this.renderer = null;
    this.canvas?.remove();
    this.proxies?.remove();
    this.canvas = null;
    this.proxies = null;
    if (singleton === this) singleton = null;
  }

  // ---- DOM ----

  private ensureDom(): void {
    if (this.canvas || typeof document === 'undefined') return;
    const c = document.createElement('canvas');
    c.setAttribute('data-creature-layer', '');
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = `position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:${LAYER_Z};`;
    const p = document.createElement('div');
    p.setAttribute('data-creature-proxies', '');
    p.style.cssText = `position:fixed;left:0;top:0;width:0;height:0;z-index:${LAYER_Z};`;
    document.body.append(c, p);
    this.canvas = c;
    this.proxies = p;
    this.unwatch = onTokensChange(() => {
      this.anchors.clear();
      if (this.renderer) this.renderer.inks = readCreatureInks();
      this.lastKey = '';
      this.wake();
    });
    try {
      this.mq = matchMedia('(prefers-reduced-motion: reduce)');
      this.mq.addEventListener?.('change', () => this.setCalm(this.calmFlag));
    } catch {
      this.mq = null;
    }
    addEventListener('resize', () => this.wake(), { passive: true });
    addEventListener('scroll', () => this.wake(), { passive: true, capture: true });
  }

  private gl(): CreatureRenderer | null {
    if (this.renderer || this.glFailed || !this.canvas) return this.renderer;
    try {
      this.renderer = new CreatureRenderer(this.canvas, readCreatureInks());
      this.canvas.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        this.renderer = null;
        this.glFailed = true;
        for (const e of this.entries.values()) for (const m of e.mounts) this.syncFallback(e, m);
      });
    } catch {
      this.glFailed = true;
      this.renderer = null;
      for (const e of this.entries.values()) for (const m of e.mounts) this.syncFallback(e, m);
    }
    return this.renderer;
  }

  private makeProxy(agentId: string, where: 'mount' | 'float'): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.agentId = agentId;
    b.dataset.creatureProxy = where;
    b.addEventListener('click', () => {
      const e = this.entries.get(b.dataset.agentId ?? '');
      if (!e) return;
      const w = where === 'mount' ? 'mount' : e.flight ? 'flight' : e.perch ? 'perch' : 'parked';
      this.config.onActivate?.(b.dataset.agentId!, w);
    });
    return b;
  }

  private label(e: Entry, b: HTMLButtonElement, custom?: string): void {
    const name = e.agent?.name || 'Agent';
    b.setAttribute('aria-label', custom ?? `${name}, ${stateWords({ state: e.state, reason: e.reason })}`);
    b.setAttribute('data-agent-avatar', e.ref?.hue_family ?? 'creature');
    b.dataset.state = e.state;
    if (e.reason) b.dataset.stateReason = e.reason;
    else delete b.dataset.stateReason;
  }

  private labelAll(e: Entry): void {
    for (const m of e.mounts) this.label(e, m.proxy, m.opts.label);
    if (e.floatProxy) this.label(e, e.floatProxy);
  }

  private syncFloatProxy(e: Entry): void {
    const needs = !!(e.perch || e.flight || e.parked) && !!e.agent;
    if (needs && !e.floatProxy && this.proxies) {
      e.floatProxy = this.makeProxy(e.agent!.id, 'float');
      e.floatProxy.style.cssText = 'position:absolute;left:0;top:0;margin:0;padding:0;border:0;opacity:0;background:transparent;cursor:pointer;';
      this.proxies.appendChild(e.floatProxy);
      this.label(e, e.floatProxy);
    } else if (!needs && e.floatProxy) {
      e.floatProxy.remove();
      e.floatProxy = null;
    }
    if (e.floatProxy) e.floatProxy.dataset.where = e.flight ? 'flight' : e.perch ? 'perch' : 'parked';
  }

  /** Without a GPU, a mounted creature is the static SVG in its host. */
  private syncFallback(e: Entry, m: Mount): void {
    const want = this.glFailed && !!e.ref;
    if (!want) {
      m.fallback?.remove();
      m.fallback = null;
      return;
    }
    if (!m.fallback) {
      m.fallback = document.createElement('span');
      m.fallback.setAttribute('aria-hidden', 'true');
      m.fallback.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;';
      m.host.insertBefore(m.fallback, m.proxy);
    }
    m.fallback.innerHTML = creatureSvgMarkup({ ref: e.ref!, state: e.state, size: m.size * 1.45 });
  }

  // ---- frames ----

  private wake(): void {
    this.lastKey = '';
    if (this.raf || typeof requestAnimationFrame === 'undefined') return;
    this.raf = requestAnimationFrame(this.frame);
  }

  private positionOf(e: Entry): { at: Point; size: number; where: 'flight' | 'perch' | 'parked' } | null {
    const t = now();
    if (e.flight) {
      const f = e.flight;
      const k = Math.min(1, (t - f.t0) / f.dur);
      const ez = easeInstrument(k);
      return { at: flightPoint(f.from, f.to, ez), size: f.fromSize + (f.toSize - f.fromSize) * ez, where: 'flight' };
    }
    if (e.perch) {
      const rect = (this.config.windowRect ?? defaultWindowRect)(e.perch.windowId);
      if (!rect) return null;
      const order = e.perch.order;
      let i = 0;
      for (const o of this.entries.values()) if (o.perch && o.perch.windowId === e.perch.windowId && o.perch.order < order) i++;
      return { at: perchPoint(rect, i), size: PERCH_PX, where: 'perch' };
    }
    if (e.parked) return { at: e.parked.at, size: e.parked.size, where: 'parked' };
    return null;
  }

  private frame = (): void => {
    this.raf = 0;
    const t = now();
    // Flights that have landed.
    for (const e of this.entries.values()) {
      const f = e.flight;
      if (f && t - f.t0 >= f.dur) this.endFlight(e, { agentId: e.agent?.id ?? '', cut: false, cancelled: false }, f.to);
    }
    const vw = innerWidth;
    const vh = innerHeight;
    const list: CreatureInstance[] = [];
    const keyParts: string[] = [];
    for (const e of this.entries.values()) {
      if (!e.agent || !e.ref) continue;
      const pos = this.positionOf(e);
      const draws: { at: Point; size: number }[] = [];
      if (pos) {
        draws.push(pos);
        if (e.floatProxy) {
          const s = pos.size;
          e.floatProxy.style.transform = `translate(${pos.at.x - s / 2}px, ${pos.at.y - s / 2}px)`;
          e.floatProxy.style.width = `${s}px`;
          e.floatProxy.style.height = `${s}px`;
        }
      } else if (!e.perch) {
        // At home: every mount draws (a creature away on a flight or perch leaves its mount empty).
        for (const m of e.mounts) {
          const r = m.host.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.right < -64 || r.bottom < -64 || r.left > vw + 64 || r.top > vh + 64) continue;
          draws.push({ at: { x: r.left + r.width / 2, y: r.top + r.height / 2 }, size: m.size });
        }
      }
      for (const d of draws) {
        this.aim(e, d.at, t);
        const c = this.anchors.colours(e.ref.hue_family, e.ref.seed, e.ref.swatch);
        list.push({
          x: d.at.x,
          y: d.at.y,
          r: d.size / 2,
          body: c.body,
          low: c.low,
          conductor: e.ref.hue_family === 'conductor',
          seed: e.ref.seed,
          state: e.state,
          prev: e.prev,
          morphT0: e.morphT0,
          stateT0: e.stateT0,
          gazeFrom: e.gazeFrom,
          gaze: e.gaze,
          gazeT0: e.gazeT0,
          slot: slotOf(e.ref.hue_family),
        });
        keyParts.push(`${e.agent.id}:${d.at.x.toFixed(1)},${d.at.y.toFixed(1)},${d.size},${e.state},${e.gaze[0].toFixed(3)}`);
      }
    }
    this.drawn = list.length;
    const animating = list.length > 0 && (!this.calm || [...this.entries.values()].some((e) => e.flight));
    const key = `${vw}x${vh}|${this.calm}|${keyParts.join(';')}`;
    const r = list.length || this.renderer ? this.gl() : null;
    if (r && (animating || key !== this.lastKey)) {
      const dpr = devicePixelRatio || 1;
      r.resize(vw, vh, dpr);
      r.clear();
      if (list.length) {
        if (this.buf.length < list.length * CREATURE_FLOATS) this.buf = new Float32Array(list.length * CREATURE_FLOATS * 2);
        list.forEach((c, i) => packCreature(this.buf, i, c));
        r.draw({ data: this.buf.subarray(0, list.length * CREATURE_FLOATS), time: t, calm: this.calm });
      }
      this.frames++;
    }
    this.lastKey = key;
    // Keep going while something moves, a mount or perch may move with the page, or a flight is in the air.
    const keep = [...this.entries.values()].some((e) => e.flight || e.perch || e.parked || e.mounts.size);
    if (keep) this.raf = requestAnimationFrame(this.frame);
  };
}

/** Department slot for the diamond's colour: dept-N is N-1, the Conductor 8, built-ins the ink (8). */
function slotOf(f: string): number {
  const m = /^dept-([1-8])$/.exec(f);
  return m ? Number(m[1]) - 1 : 8;
}

let singleton: Layer | null = null;

/** The page's one creature layer (created on first use). */
export function getCreatureLayer(): CreatureLayer {
  if (!singleton) {
    singleton = new Layer();
    installTestHook(singleton);
  }
  return singleton;
}

/** Tests only: drop the layer so the next `getCreatureLayer()` starts fresh. */
export function resetCreatureLayerForTests(): void {
  singleton?.destroy();
  singleton = null;
}

declare global {
  interface Window {
    __creatureLayer?: { stats(): LayerStats };
  }
}

function installTestHook(layer: Layer): void {
  // Test builds only; a production build drops this branch (test-hooks-stripped).
  if (import.meta.env.VITE_FOS_TEST_HOOKS === '1' && typeof window !== 'undefined') {
    window.__creatureLayer = { stats: () => layer.stats() };
  }
}
