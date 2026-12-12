/**
 * The Instrument stage's controller (spec/v3/workstreams/B-brain.md §5, §7):
 * the levels, the camera, every transition and the live overlays, as a pure
 * function of state and time. The React stage owns the canvases, input and
 * the frame loop; this owns what is drawn.
 *
 * A frame is a list of views (gl/renderer.ts). Scenes are rebuilt only when
 * something they draw changes: during a transition every frame, at rest
 * never (the creatures breathe, blink and turn their arcs in the shader from
 * uTime). Live overlays (hover, lock-on, the sweep, pulses) are their own
 * small scene, rebuilt only while they move. Draw calls stay at 7 or fewer:
 * at rest the base (3) and the overlay (2); in a transition the two scenes
 * that cross-fade (3 + 3), with the overlay folded into the first.
 *
 * Calm and reduced motion (§7.1): every move is an instant cut, ambient motion
 * stops (creatures in their still poses, arcs parked) and pulses are 600 ms
 * static highlights; once settled, `animating` is false and the stage stops
 * drawing.
 */
import type { AgentState } from '../../creatures/rig';
import { easeInstrument } from '../ease';
import type { View } from '../gl/renderer';
import { dialRadius, layoutDial, PHONE_W, type DialLayout, type LabelMode, type Pt } from '../layout/dial';
import { bearingLabel, pad3, type Agent, type FxDocument, type FxSkill, type K6Event, type Model } from '../model';
import { docIndex, pulseTarget } from '../pulse-target';
import { Builder, Scene } from '../scene/build';
import { creaturePlate, drawDial, drawHover, drawLock, drawPulses, drawSweep, skillShapeState, type DialOpts, type Pulse, type Sweep } from '../scene/dial';
import { capCopy, drawField } from '../scene/field';
import { drawTree, layoutTree, type TreeLayout } from '../scene/tree';
import type { InstrumentColours } from '../tokens';

export type Level = 'dial' | 'department' | 'documents';
export const LEVELS: readonly Level[] = ['dial', 'department', 'documents'];

/** Durations (§7.1, L-B-1's tokens): one curve for all of them. */
export const DUR = { ui: 150, lock: 120, camera: 600, rotate: 900, grow: 40, edge: 120, node: 120, sweepTurn: 3000, pulse: 500, calmPulse: 600, pulsesMax: 32 } as const;

/** Something the pointer or keyboard can land on. */
export type Target =
  | { kind: 'creature'; id: string; x: number; y: number; r: number; slot: number; agent: Agent }
  | { kind: 'skill'; id: string; x: number; y: number; r: number; slot: number; skill: FxSkill }
  | { kind: 'source'; id: string; x: number; y: number; r: number }
  | { kind: 'sector'; id: string; x: number; y: number; r: number; slot: number }
  | { kind: 'core'; id: 'core'; x: number; y: number; r: number };

type Transition =
  | { kind: 'dive'; t0: number; slot: number; rot0: number; turn: number; diveAt: number; growAt: number; end: number }
  | { kind: 'rise'; t0: number; slot: number; end: number }
  | { kind: 'pan'; t0: number; from: number; to: number; dir: 1 | -1; end: number }
  | { kind: 'core-in'; t0: number; end: number }
  | { kind: 'core-out'; t0: number; end: number };

export type ControllerOpts = {
  colours: InstrumentColours;
  measure: Builder['measure'];
  dpr: number;
  /** Stage size, CSS px. */
  W: number;
  H: number;
  /** `none` hides the labels and keeps counts (windows under 320 px, §8). */
  labels?: LabelMode;
};

export type FrameResult = {
  views: View[];
  /** Whether the next frame differs from this one (a transition, a live overlay, or ambient motion). */
  animating: boolean;
  /** No instance at alpha 0.24 or more in this frame (B-32 counts these in level changes; it must stay 0). */
  blank: boolean;
  /** This frame is inside a level change. */
  transition: boolean;
  creatures: number;
  pulses: number;
};

export type IngestState = { done: number; total: number; source: string };

const NO_TIME = -1e9;

/** The shortest signed turn from a to b, in degrees (-180, 180]. */
export const shortestTurn = (from: number, to: number): number => {
  const d = ((((to - from) % 360) + 540) % 360) - 180;
  return d === -180 ? 180 : d;
};

export class InstrumentController {
  colours: InstrumentColours;
  measure: Builder['measure'];
  dpr: number;
  W: number;
  H: number;
  labels: LabelMode;
  model: Model | null = null;

  level: Level = 'dial';
  /** Department slot shown in L2. */
  slot = 0;
  /** The dial's bearing offset; kept for the session (§7.6). */
  rotation = 0;
  calm = false;
  transition: Transition | null = null;
  /** The entrance (§7.9): first visit per session draws on; a repeat visit cross-fades in 180 ms. */
  entrance: { t0: number; mode: 'draw' | 'fade' } | null = null;

  hover: (Target & { t0: number }) | null = null;
  lock: (Target & { t0: number }) | null = null;
  /** The skill whose card is open (L2). */
  card: string | null = null;
  /** L2 camera pan to the carded skill (§7.7). */
  private pan: { t0: number; from: Pt; to: Pt } | null = null;

  /** L3 zoom (1 to 8) and where it looks. */
  zoom = 1;
  zoomAt: Pt = { x: 0, y: 0 };
  showAll = false;

  /** Live ingests by id (§7.4): the sweep turns while any is open. */
  ingests = new Map<string, IngestState>();
  sweepT0 = NO_TIME;
  sweepStop: { t0: number; bearing: number } | null = null;
  pulses: Pulse[] = [];
  /** Pulses past the 32 cap, collapsed into the count numeral (§7.5). */
  overflow = 0;
  /** Documents written live since the payload (CountUp on knowledge.write, B-20). */
  written = 0;
  /** OE state: no pulses when down or none; the snapshot's age under the count. */
  oe: { state: 'live' | 'snapshot' | 'down' | 'none'; note?: string } = { state: 'live' };

  private cache: { key: string; views: View[]; base: Scene; fx: Scene | null; baseFinal: boolean; fxFinal: boolean } | null = null;
  private idx = new Map<string, FxDocument>();
  private dialL: DialLayout | null = null;
  private treeL: TreeLayout | null = null;
  private version = 0;

  constructor(o: ControllerOpts) {
    this.colours = o.colours;
    this.measure = o.measure;
    this.dpr = o.dpr;
    this.W = o.W;
    this.H = o.H;
    this.labels = o.labels ?? (o.W < PHONE_W ? 'numerals' : 'full');
  }

  // ---------------------------------------------------------------- inputs

  setModel(model: Model): void {
    this.model = model;
    this.idx = docIndex(model);
    if (this.slot >= model.depts.length) this.slot = 0;
    this.written = 0;
    this.invalidate();
  }

  setSize(W: number, H: number, dpr: number, labels?: LabelMode): void {
    if (W === this.W && H === this.H && dpr === this.dpr && (labels ?? this.labels) === this.labels) return;
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    this.labels = labels ?? (W < PHONE_W ? 'numerals' : 'full');
    this.invalidate();
  }

  setColours(c: InstrumentColours): void {
    this.colours = c;
    this.invalidate();
  }

  setCalm(calm: boolean, now: number): void {
    if (this.calm === calm) return;
    this.calm = calm;
    if (calm) this.finish(now);
    this.invalidate();
  }

  /** Drop every cached scene (the next frame rebuilds). */
  invalidate(): void {
    this.version++;
    this.cache = null;
    this.dialL = null;
    this.treeL = null;
  }

  /** The current L1 layout (bearings include the rotation). */
  dial(): DialLayout | null {
    if (!this.model) return null;
    if (!this.dialL || this.dialL.rotation !== this.rotation) this.dialL = layoutDial(this.model, this.W, this.H, this.rotation, this.labels);
    return this.dialL;
  }

  tree(): TreeLayout | null {
    if (!this.model || !this.model.depts.length) return null;
    if (!this.treeL || this.treeL.dept.slot !== this.slot) this.treeL = layoutTree(this.model, this.slot, this.W, this.H);
    return this.treeL;
  }

  get R(): number {
    return dialRadius(this.W, this.H, this.labels);
  }

  /** Cut any running transition to its end state (Calm, or a new move). */
  finish(now: number): void {
    const tr = this.transition;
    if (!tr) return;
    if (tr.kind === 'dive') this.rotation = tr.rot0 + tr.turn;
    this.transition = null;
    this.entrance = null;
    void now;
    this.invalidate();
  }

  // ---------------------------------------------------------------- moves

  /** L1 to L2 (§7.6): rotate the sector to 6 o'clock (the short way, skipped within 2 degrees), dive, grow. */
  enterDepartment(slot: number, now: number): void {
    const m = this.model;
    if (!m || slot < 0 || slot >= m.depts.length) return;
    if (this.level === 'department') {
      if (slot === this.slot) return;
      this.neighbour(shortestTurn(0, (slot - this.slot) * (360 / m.depts.length)) > 0 ? 1 : -1, now, slot);
      return;
    }
    this.finish(now);
    if (this.level === 'documents') this.level = 'dial';
    const N = m.depts.length;
    const bearing = 180 + slot * (360 / N) + this.rotation;
    const turn = shortestTurn(bearing, 180);
    const rotates = Math.abs(turn) > 2;
    this.lock = null;
    this.hover = null;
    this.card = null;
    this.slot = slot;
    this.level = 'department';
    if (this.calm) {
      this.rotation = (((this.rotation + turn) % 360) + 360) % 360;
      this.invalidate();
      return;
    }
    const diveAt = rotates ? 600 : 0;
    const growAt = rotates ? 1020 : 420;
    this.transition = { kind: 'dive', t0: now, slot, rot0: this.rotation, turn, diveAt, growAt, end: growAt + 40 * 3 + DUR.edge + DUR.node + 60 };
    this.invalidate();
  }

  /** L2 to L1 (§7.6): the tree folds depth-last, then the camera pulls out. The dial keeps its bearing. */
  back(now: number): void {
    if (this.level === 'dial') return;
    this.finish(now);
    this.lock = null;
    this.hover = null;
    this.card = null;
    this.pan = null;
    const from = this.level;
    this.level = 'dial';
    if (this.calm) {
      this.invalidate();
      return;
    }
    if (from === 'department') this.transition = { kind: 'rise', t0: now, slot: this.slot, end: 40 * 3 + 120 + DUR.camera };
    else this.transition = { kind: 'core-out', t0: now, end: DUR.camera };
    this.zoom = 1;
    this.invalidate();
  }

  /** L1 to L3 (§7.8): the core ring becomes the field's inner edge. */
  enterCore(now: number): void {
    if (this.level === 'documents') return;
    if (this.level === 'department') {
      this.back(now);
      this.finish(now);
    }
    this.lock = null;
    this.hover = null;
    this.level = 'documents';
    this.zoom = 1;
    this.zoomAt = { x: 0, y: 0 };
    if (!this.calm) this.transition = { kind: 'core-in', t0: now, end: DUR.camera };
    this.invalidate();
  }

  /** L2 sideways to the previous (-1) or next (+1) department by bearing (§5.2, §7.6): a 600 ms pan, then grow. */
  neighbour(dir: 1 | -1, now: number, slotOverride?: number): void {
    const m = this.model;
    if (!m || this.level !== 'department' || m.depts.length < 2) return;
    this.finish(now);
    const N = m.depts.length;
    const to = slotOverride ?? (this.slot + dir + N) % N;
    const from = this.slot;
    this.rotation -= dir * (360 / N) * (slotOverride === undefined ? 1 : Math.abs(to - from));
    this.rotation = ((this.rotation % 360) + 360) % 360;
    this.slot = to;
    this.lock = null;
    this.card = null;
    this.pan = null;
    if (!this.calm) this.transition = { kind: 'pan', t0: now, from, to, dir, end: DUR.camera + 40 * 3 + DUR.edge + DUR.node + 60 };
    this.invalidate();
  }

  /** Lock-on (§7.3); a second lock replaces the first. */
  lockOn(t: Target | null, now: number): void {
    if (!t) {
      this.lock = null;
      this.invalidateFx();
      return;
    }
    this.lock = { ...t, t0: this.calm ? now - 1000 : now };
    this.invalidateFx();
  }

  setHover(t: Target | null, now: number): boolean {
    const same = (!t && !this.hover) || (t && this.hover && t.kind === this.hover.kind && t.id === this.hover.id);
    if (same) return false;
    this.hover = t ? { ...t, t0: this.calm ? now - 1000 : now } : null;
    // The chain dims under hover: the base scene changes.
    this.invalidate();
    return true;
  }

  /** Open a skill's card in L2 (§7.7): lock on it and pan the camera so it sits centred right of the card. */
  openCard(skillId: string | null, now: number, cardW = 0): void {
    const T = this.tree();
    this.card = skillId;
    if (!skillId || !T) {
      this.pan = null;
      this.lock = null;
      this.invalidate();
      return;
    }
    const s = T.skills.find((x) => x.skill.id === skillId);
    if (!s) return;
    const cur = this.panAt(now);
    // Pan only as far as keeps the skill clear of the card and on the stage (the tree stays where it is otherwise).
    const sx = s.x - cur.x + this.W / 2;
    const sy = s.y - cur.y + this.H / 2;
    const minX = cardW ? cardW + 64 : 48;
    const dx = sx < minX ? sx - minX : sx > this.W - 140 ? sx - (this.W - 140) : 0;
    const dy = sy < 72 ? sy - 72 : sy > this.H - 72 ? sy - (this.H - 72) : 0;
    const to = { x: cur.x + dx, y: cur.y + dy };
    this.pan = { t0: this.calm ? now - DUR.camera : now, from: cur, to };
    this.lock = { kind: 'skill', id: s.skill.id, x: s.x, y: s.y, r: 4.5, slot: this.slot, skill: s.skill, t0: this.calm ? now - 1000 : now };
    this.invalidate();
  }

  private panAt(now: number): Pt {
    const p = this.pan;
    if (!p) return { x: 0, y: 0 };
    const k = easeInstrument((now - p.t0) / DUR.camera);
    return { x: p.from.x + (p.to.x - p.from.x) * k, y: p.from.y + (p.to.y - p.from.y) * k };
  }

  /** L3 zoom about a screen point (§5.3): 1x to 8x. */
  zoomBy(factor: number, sx: number, sy: number): void {
    if (this.level !== 'documents') return;
    const before = this.toWorld(sx, sy);
    this.zoom = Math.min(8, Math.max(1, this.zoom * factor));
    if (this.zoom === 1) this.zoomAt = { x: 0, y: 0 };
    else {
      // Keep the world point under the pointer fixed.
      const s = this.zoom;
      this.zoomAt = { x: before.x - (sx - this.W / 2) / s, y: before.y - (sy - this.H / 2) / s };
    }
    this.invalidate();
  }

  setShowAll(v: boolean): void {
    if (this.showAll === v) return;
    this.showAll = v;
    this.invalidate();
  }

  // ---------------------------------------------------------------- K6 (live events only)

  /**
   * One K6 event (§7.4, §7.5). The sweep starts only on ingest.started and stops
   * only on ingest.finished; pulses come only from knowledge.read and .write.
   * Returns whether the graph should be refetched (node.* and graph.changed).
   */
  feed(e: K6Event, now: number): 'refetch' | null {
    if (e.type === 'node.added' || e.type === 'node.removed' || e.type === 'graph.changed') return 'refetch';
    if (e.type.startsWith('ingest.')) {
      const id = e.ingest_id ?? e.source ?? 'ingest';
      if (e.type === 'ingest.finished') {
        if (!this.ingests.delete(id)) return null;
        if (!this.ingests.size) {
          this.sweepStop = { t0: now, bearing: this.sweepBearing(now) };
          this.sweepT0 = NO_TIME;
        }
      } else {
        if (!this.ingests.size && this.sweepT0 === NO_TIME) {
          this.sweepT0 = now;
          this.sweepStop = null;
        }
        this.ingests.set(id, { done: e.done ?? this.ingests.get(id)?.done ?? 0, total: e.total ?? this.ingests.get(id)?.total ?? 0, source: e.source ?? this.ingests.get(id)?.source ?? '' });
      }
      this.invalidateFx();
      return null;
    }
    if (e.type === 'knowledge.read' || e.type === 'knowledge.write') {
      if (this.oe.state === 'down' || this.oe.state === 'none' || this.oe.state === 'snapshot') return null;
      const L = this.dial();
      const m = this.model;
      if (!L || !m || !e.agent_id) return null;
      if (!L.creatures.some((c) => c.agent.id === e.agent_id)) return null;
      const kind = e.type === 'knowledge.read' ? 'read' : 'write';
      const tgt = pulseTarget(m, L, this.idx, e.target as { node?: string; uri?: string } | undefined);
      if (kind === 'write' && !tgt.doc) this.written++;
      const live = this.pulses.filter((p) => now - p.t0 < (this.calm ? DUR.calmPulse : DUR.pulse));
      if (live.length >= DUR.pulsesMax) {
        this.overflow++;
        this.pulses = live;
      } else {
        this.pulses = [...live, { kind, agentId: e.agent_id, t0: now, point: tgt.point, toCore: tgt.kind === 'core', doc: tgt.doc }];
      }
      this.invalidateFx();
    }
    return null;
  }

  get sweepActive(): boolean {
    return this.ingests.size > 0;
  }

  private sweepBearing(now: number): number {
    return (((now - this.sweepT0) / DUR.sweepTurn) * 360) % 360;
  }

  private sweep(now: number): Sweep | undefined {
    const ing = [...this.ingests.values()];
    if (ing.length) {
      const done = ing.reduce((a, x) => a + x.done, 0);
      const total = ing.reduce((a, x) => a + x.total, 0);
      const sources = [...new Set(ing.map((x) => x.source).filter(Boolean))];
      const src = sources.length === 1 ? sources[0].toUpperCase() : `${sources.length} SOURCES`;
      // Calm: the arm holds at 000 (no rotation); the count still moves.
      return { bearing: this.calm ? 0 : this.sweepBearing(now), passed: 28.8, label: `INGEST ${pad3(done)} / ${pad3(total)} · ${src}` };
    }
    const st = this.sweepStop;
    if (st && !this.calm && now - st.t0 < DUR.edge) return { bearing: st.bearing, passed: 0, label: '', alpha: 1 - easeInstrument((now - st.t0) / DUR.edge) };
    return undefined;
  }

  // ---------------------------------------------------------------- hit testing

  /** Screen (stage CSS px) to world. */
  toWorld(sx: number, sy: number): Pt {
    const cam = this.camera(performance.now());
    return { x: (sx - this.W / 2) / cam.scale + cam.cx, y: (sy - this.H / 2) / cam.scale + cam.cy };
  }

  toScreen(p: Pt, now: number): Pt {
    const cam = this.camera(now);
    return { x: (p.x - cam.cx) * cam.scale + this.W / 2, y: (p.y - cam.cy) * cam.scale + this.H / 2 };
  }

  /** The rest camera for the current level. */
  camera(now: number): { scale: number; cx: number; cy: number } {
    if (this.level === 'documents') return { scale: this.zoom, cx: this.zoomAt.x, cy: this.zoomAt.y };
    if (this.level === 'department') {
      const p = this.panAt(now);
      return { scale: 1, cx: p.x, cy: p.y };
    }
    return { scale: 1, cx: 0, cy: 0 };
  }

  /** What is under a stage point (CSS px), nearest first; null on empty ground. */
  hit(sx: number, sy: number): Target | null {
    const m = this.model;
    if (!m || this.transition) return null;
    const w = this.toWorld(sx, sy);
    if (this.level === 'dial') {
      const L = this.dial()!;
      let best: Target | null = null;
      let bestD = Infinity;
      const consider = (t: Target, slack: number) => {
        const d = Math.hypot(w.x - t.x, w.y - t.y);
        if (d <= t.r + slack && d < bestD) {
          best = t;
          bestD = d;
        }
      };
      for (const c of L.creatures) consider({ kind: 'creature', id: c.agent.id, x: c.x, y: c.y, r: c.r, slot: c.dept.slot, agent: c.agent }, 3);
      for (const s of L.skills) consider({ kind: 'skill', id: s.skill.id, x: s.x, y: s.y, r: 3.5, slot: s.dept.slot, skill: s.skill }, 5);
      m.sources.forEach((s, i) => consider({ kind: 'source', id: s.id, x: L.sources[i].x, y: L.sources[i].y, r: 4.5 }, 5));
      if (best) return best;
      const r = Math.hypot(w.x, w.y);
      if (r <= L.coreR + 4) return { kind: 'core', id: 'core', x: 0, y: 0, r: L.coreR };
      if (r >= 0.6 * L.R && r <= 1.25 * L.R) return this.sectorTarget(this.sectorAt(w));
      return null;
    }
    if (this.level === 'department') {
      const T = this.tree()!;
      let best: Target | null = null;
      let bestD = Infinity;
      for (const s of T.skills) {
        const d = Math.hypot(w.x - s.x, w.y - s.y);
        if (d <= 10 && d < bestD) {
          best = { kind: 'skill', id: s.skill.id, x: s.x, y: s.y, r: 4.5, slot: this.slot, skill: s.skill };
          bestD = d;
        }
      }
      for (const a of T.agents) {
        const d = Math.hypot(w.x - a.x, w.y - a.y);
        if (d <= 17 && d < bestD) {
          best = { kind: 'creature', id: a.agent.id, x: a.x, y: a.y, r: 14, slot: this.slot, agent: a.agent };
          bestD = d;
        }
      }
      return best;
    }
    // L3: the core ring takes you back.
    const L = this.dial()!;
    if (Math.hypot(w.x, w.y) <= 0.2 * L.R + 4) return { kind: 'core', id: 'core', x: 0, y: 0, r: 0.2 * L.R };
    return null;
  }

  sectorAt(w: Pt): number {
    const m = this.model!;
    const N = m.depts.length;
    const b = ((((Math.atan2(w.x, -w.y) * 180) / Math.PI - 180 - this.rotation + 360 / N / 2) % 360) + 720) % 360;
    return Math.floor(b / (360 / N)) % N;
  }

  sectorTarget(slot: number): Target {
    const L = this.dial()!;
    const sec = L.sectors[slot];
    const p = { x: 0.78 * L.R * Math.sin((sec.bearing * Math.PI) / 180), y: -0.78 * L.R * Math.cos((sec.bearing * Math.PI) / 180) };
    return { kind: 'sector', id: sec.dept.id, x: p.x, y: p.y, r: 0.2 * L.R, slot };
  }

  /** The label plate's lines for a target (§7.3): name, state, last run. */
  plateLines(t: Target): string[] {
    const m = this.model!;
    if (t.kind === 'creature') return creaturePlate(t.agent, m);
    if (t.kind === 'skill') {
      const label: Record<FxSkill['state'], string> = { idle: 'IDLE', running: 'RUNNING', done: 'DONE', needs_you: 'NEEDS YOU', disabled: 'DISABLED' };
      const st = t.skill.state === 'running' && t.skill.progress != null ? `RUNNING · ${Math.round(t.skill.progress * 100)}%` : label[t.skill.state];
      if (!t.skill.runs || !t.skill.last_run_at) return [t.skill.name, st, 'NO RUNS YET'];
      const days = Math.floor((Date.parse(m.fx.now) - Date.parse(t.skill.last_run_at)) / 86_400_000);
      return [t.skill.name, st, days <= 0 ? 'LAST RUN TODAY' : `LAST RUN ${days}D AGO`];
    }
    if (t.kind === 'source') {
      const s = m.sources.find((x) => x.id === t.id);
      if (!s) return [];
      const st = { connected: 'CONNECTED', syncing: 'SYNCING', synced: 'SYNCED', needs_reauth: 'NEEDS REAUTH', not_configured: 'NOT CONFIGURED' }[s.state];
      return [s.name, st, `${s.count.toLocaleString('en-US')} DOCS`];
    }
    if (t.kind === 'sector') {
      const d = m.depts[t.slot];
      const L = this.dial()!;
      return [d.name.toUpperCase(), `${bearingLabel(L.sectors[t.slot].bearing - this.rotation)} · ${pad3(d.skills.length)} SKILLS · ${pad3(d.files_total ?? d.docs.length)} DOCS`, 'ENTER TO OPEN'];
    }
    return [];
  }

  // ---------------------------------------------------------------- frames

  private invalidateFx(): void {
    if (this.cache) this.cache.fx = null;
  }

  private builder(s: Scene): Builder {
    return new Builder(s, this.dpr, this.measure);
  }

  /** The focus chain under hover or lock (§7.2): full ink on the chain, the rest at 0.24. */
  private focus(now: number): DialOpts['focus'] {
    const h = this.hover;
    if (!h || h.kind === 'core') return undefined;
    // The chain dims in over 150 ms after the 40 ms intent delay.
    const k = this.calm ? 1 : easeInstrument((now - h.t0 - 40) / DUR.ui);
    const dim = 1 - 0.76 * k;
    if (h.kind === 'creature') return { agentId: h.id, slot: h.slot, dim };
    if (h.kind === 'skill') return { skillId: h.id, agentId: h.skill.agent_id ?? undefined, slot: h.slot, dim };
    if (h.kind === 'sector') return { slot: h.slot, dim };
    return undefined;
  }

  private dialOpts(now: number): DialOpts {
    const ent = this.entrance;
    return {
      colours: this.colours,
      t: now,
      focus: this.focus(now),
      calm: this.calm,
      labels: this.labels !== 'none',
      labelMode: this.labels === 'numerals' ? 'numerals' : 'full',
      enter: ent && ent.mode === 'draw' ? now - ent.t0 : undefined,
      count: (this.model?.pagesTotal ?? 0) + this.written,
      coreNote: this.oe.note,
    };
  }

  /** The live overlays at rest: hover crosshair, lock-on, sweep, pulses. */
  private fxScene(now: number): Scene {
    const s = new Scene();
    const b = this.builder(s);
    const L = this.level === 'department' ? null : this.dial();
    const c = this.colours;
    if (this.level === 'dial' && L) {
      const sw = this.sweep(now);
      if (sw) drawSweep(b, this.model!, L, { colours: c, t: now, sweep: sw });
      const live = this.pulses.filter((p) => now - p.t0 <= (this.calm ? DUR.calmPulse : DUR.pulse));
      if (live.length) drawPulses(b, L, { colours: c, t: now, pulses: live, calm: this.calm });
    }
    const h = this.hover;
    if (h && h.kind !== 'sector' && h.kind !== 'core' && !(this.lock && this.lock.id === h.id)) drawHover(b, h, c, now);
    const lk = this.lock;
    if (lk) {
      const lines = lk.kind === 'skill' && this.level === 'department' ? [] : this.plateLines(lk);
      drawLock(b, { x: lk.x, y: lk.y, r: lk.r, t0: lk.t0, lines }, c, now, { W: this.W / this.camera(now).scale, H: this.H / this.camera(now).scale });
    }
    return s;
  }

  /** The frame at `now` (ms, the stage's clock). */
  frame(now: number): FrameResult {
    const m = this.model;
    if (!m || !m.depts.length) return { views: [], animating: false, blank: true, transition: false, creatures: 0, pulses: 0 };
    const tr = this.transition;
    if (tr && now - tr.t0 >= tr.end) {
      if (tr.kind === 'dive') this.rotation = (((tr.rot0 + tr.turn) % 360) + 360) % 360;
      this.transition = null;
      this.invalidate();
    }
    if (this.entrance && now - this.entrance.t0 >= (this.entrance.mode === 'draw' ? 1200 : 180)) {
      this.entrance = null;
      this.invalidate();
    }
    const inTr = !!this.transition;
    const views = this.transition ? this.transitionViews(this.transition, now) : this.restViews(now);
    let creatures = 0;
    let shapes = 0;
    for (const v of views) {
      creatures += v.scene.creatureCount;
      shapes += v.scene.shapeCount;
    }
    const livePulses = this.pulses.filter((p) => now - p.t0 <= (this.calm ? DUR.calmPulse : DUR.pulse)).length;
    if (!livePulses && this.pulses.length) this.pulses = [];
    const hoverMoving = !!this.hover && !this.calm && now - this.hover.t0 < 40 + DUR.ui + 20;
    const lockMoving = !!this.lock && !this.calm && now - this.lock.t0 < 400;
    const panMoving = !!this.pan && !this.calm && now - this.pan.t0 < DUR.camera + 20;
    const sweepMoving = this.ingests.size > 0 || (!!this.sweepStop && now - this.sweepStop.t0 < DUR.edge + 20);
    const animating = !!this.transition || !!this.entrance || livePulses > 0 || hoverMoving || lockMoving || panMoving || (sweepMoving && !this.calm) || !this.calm;
    return { views, animating, blank: creatures + shapes === 0, transition: inTr, creatures, pulses: livePulses };
  }

  /** Whether anything but ambient creature motion is moving (Calm stops the loop when this is false). */
  busy(now: number): boolean {
    return (
      !!this.transition ||
      !!this.entrance ||
      this.pulses.some((p) => now - p.t0 <= (this.calm ? DUR.calmPulse : DUR.pulse)) ||
      (!!this.hover && now - this.hover.t0 < 40 + DUR.ui + 20) ||
      (!!this.lock && now - this.lock.t0 < 400) ||
      (!!this.pan && now - this.pan.t0 < DUR.camera + 20) ||
      (this.ingests.size > 0 && !this.calm)
    );
  }

  private restViews(now: number): View[] {
    const key = `${this.version}:${this.level}:${this.slot}:${this.rotation}:${this.zoom}:${this.showAll}`;
    const animBase = !!this.entrance || (!!this.hover && !this.calm && now - this.hover.t0 < 40 + DUR.ui + 20) || (!!this.pan && !this.calm && now - this.pan.t0 < DUR.camera + 20);
    // A scene built mid-animation is rebuilt once more when the animation ends, so its last state is exact.
    if (!this.cache || this.cache.key !== key || animBase || !this.cache.baseFinal) {
      this.cache = {
        key,
        views: [],
        base: this.baseScene(now),
        fx: this.cache?.key === key ? this.cache.fx : null,
        baseFinal: !animBase,
        fxFinal: this.cache?.key === key ? this.cache.fxFinal : false,
      };
    }
    const fxLive = this.busyFx(now);
    if (!this.cache.fx || fxLive || !this.cache.fxFinal) {
      this.cache.fx = this.fxScene(now);
      this.cache.fxFinal = !fxLive;
    }
    const cam = this.camera(now);
    const views: View[] = [{ key: 'base', rect: { x: 0, y: 0, w: this.W, h: this.H }, camera: cam, scene: this.cache.base, calm: this.calm }];
    if (this.cache.fx.lineCount || this.cache.fx.shapeCount || this.cache.fx.texts.length)
      views.push({ key: 'fx', rect: { x: 0, y: 0, w: this.W, h: this.H }, camera: cam, scene: this.cache.fx, calm: this.calm });
    return views;
  }

  private busyFx(now: number): boolean {
    return (
      this.ingests.size > 0 ||
      (!!this.sweepStop && now - this.sweepStop.t0 < DUR.edge + 20) ||
      this.pulses.length > 0 ||
      (!!this.hover && now - this.hover.t0 < 40 + DUR.ui + 20) ||
      (!!this.lock && now - this.lock.t0 < 400)
    );
  }

  private baseScene(now: number): Scene {
    const s = new Scene();
    const b = this.builder(s);
    const m = this.model!;
    if (this.level === 'dial') {
      drawDial(b, m, this.dial()!, this.dialOpts(now));
    } else if (this.level === 'department') {
      const T = this.tree()!;
      drawTree(b, m, T, { colours: this.colours, t: now, neighbours: this.W < PHONE_W ? null : this.neighbours(), lockSkillId: this.card ?? undefined, calm: this.calm, backPlate: false });
    } else {
      this.drawL3(b, now, 1);
    }
    return s;
  }

  private neighbours(): NonNullable<Parameters<typeof drawTree>[3]['neighbours']> {
    const m = this.model!;
    const N = m.depts.length;
    const prev = m.depts[(this.slot + N - 1) % N];
    const next = m.depts[(this.slot + 1) % N];
    const L = this.dial()!;
    return { prev, next, prevBearing: L.sectors[prev.slot].bearing - this.rotation, nextBearing: L.sectors[next.slot].bearing - this.rotation };
  }

  /** L3 at dive progress u (0: L1, 1: settled): bands move from 0.64 to 0.86R out to 0.20 to 0.92R, creatures fade to 0.24, the core ring becomes the field's inner edge. */
  private drawL3(b: Builder, now: number, u: number): void {
    const m = this.model!;
    const L = this.dial()!;
    const c = this.colours;
    const fade = this.calm ? 1 : easeInstrument(Math.min(1, u * (DUR.camera / 180)));
    drawDial(b, m, L, { ...this.dialOpts(now), bands: false, orbits: u < 0.5, creatureAlpha: 1 - 0.76 * fade, core: false, crosses: true, focus: undefined });
    const cam = this.camera(now);
    const half = { w: this.W / 2 / cam.scale, h: this.H / 2 / cam.scale };
    drawField(b, m, L, {
      colours: c,
      zoom: this.zoom,
      screenScale: cam.scale,
      view: { x0: cam.cx - half.w, y0: cam.cy - half.h, x1: cam.cx + half.w, y1: cam.cy + half.h },
      showAll: this.showAll,
      r0: 0.64 + (0.2 - 0.64) * u,
      r1: 0.86 + (0.92 - 0.86) * u,
    });
    // The core ring scales from 0.16R to 0.20R and becomes the field's inner edge; the Conductor stays seated.
    const coreR = (0.16 + 0.04 * u) * L.R;
    b.arc(0, 0, coreR, 0, 360, c.ink56, 1, 1, { segPx: 1.5 });
    const k = Math.min(1, L.R / 378);
    const cy = L.conductor.y * (1 - u) + 4 * k * u;
    for (const sec of L.sectors) for (let j = 0; j < 6; j++) b.tick(0, cy, sec.bearing + (j - 2.5) * 7.5, 31 * k, 35 * k, c.dept[sec.dept.slot % 8], 1, 2 * this.dpr);
    b.creature({ x: 0, y: cy, r: L.conductor.r, body: m.conductor.colours.body, low: m.conductor.colours.low, seed: m.conductor.seed, state: m.conductor.state, conductor: true, slot: 8 });
    b.text({ x: 0, y: cy + 58 * k, text: ((m.pagesTotal ?? 0) + this.written).toLocaleString('en-US'), size: 11, align: 'center', colour: '--in-ink-100', alpha: 1 });
  }

  /** The cap plate's copy (§5.3): the true total, never rounded. */
  capCopy(): string {
    return this.model ? capCopy(this.model, this.showAll) : '';
  }

  private transitionViews(tr: Transition, now: number): View[] {
    const t = now - tr.t0;
    const full = { x: 0, y: 0, w: this.W, h: this.H };
    if (tr.kind === 'dive' || tr.kind === 'rise') {
      // The rise is the dive run backwards on the no-rotation timing (§7.6: fold depth-last, then pull out).
      const dive = tr.kind === 'dive' ? tr : { kind: 'dive' as const, t0: tr.t0, slot: tr.slot, rot0: this.rotation, turn: 0, diveAt: 0, growAt: 420, end: tr.end };
      const tt = tr.kind === 'dive' ? t : Math.max(0, dive.growAt + 40 * 3 + DUR.edge + DUR.node - t);
      return this.diveViews(dive, tt, full, now);
    }
    if (tr.kind === 'core-in' || tr.kind === 'core-out') {
      const k = easeInstrument(t / DUR.camera);
      const u = tr.kind === 'core-in' ? k : 1 - k;
      const s = new Scene();
      this.drawL3(this.builder(s), now, u);
      return [{ key: 'base', rect: full, camera: { scale: 1, cx: 0, cy: 0 }, scene: s, calm: this.calm }];
    }
    // pan: the old tree slides out, the new one slides in over 600 ms, then grows.
    const m = this.model!;
    const k = easeInstrument(t / DUR.camera);
    const oldT = layoutTree(m, tr.from, this.W, this.H);
    const newT = this.tree()!;
    const a = new Scene();
    drawTree(this.builder(a), m, oldT, { colours: this.colours, t: now, calm: this.calm, backPlate: false, chrome: 1 - k });
    const bS = new Scene();
    drawTree(this.builder(bS), m, newT, { colours: this.colours, t: now, growStart: tr.t0 + DUR.camera, neighbours: this.neighbours(), calm: this.calm, backPlate: false });
    return [
      { key: 'base', rect: full, camera: { scale: 1, cx: tr.dir * this.W * k, cy: 0 }, scene: a, calm: this.calm },
      { key: 'tree', rect: full, camera: { scale: 1, cx: -tr.dir * this.W * (1 - k), cy: 0 }, scene: bS, calm: this.calm },
    ];
  }

  /** The L1 to L2 dive at t ms (§7.6): rotate, dive to the root, fade the dial, grow the tree; no blank frame. */
  private diveViews(tr: Extract<Transition, { kind: 'dive' }>, t: number, rect: View['rect'], clock: number): View[] {
    const m = this.model!;
    const W = this.W;
    const H = this.H;
    const N = m.depts.length;
    const rot = tr.rot0 + tr.turn * easeInstrument(t / DUR.rotate);
    const dv = easeInstrument((t - tr.diveAt) / DUR.camera);
    const fade = easeInstrument((t - tr.diveAt - 300) / 300);
    const L = layoutDial(m, W, H, rot, this.labels);
    const s = 1 + 1.5 * dv;
    const camY = (112 / 900) * H * dv;
    const dial = new Scene();
    const db = this.builder(dial);
    const box = (() => {
      const cs = L.creatures.filter((c) => c.dept.slot === tr.slot);
      if (!cs.length) {
        const sec = L.sectors[tr.slot];
        return { x: 0.4 * L.R * Math.sin((sec.bearing * Math.PI) / 180), y: -0.4 * L.R * Math.cos((sec.bearing * Math.PI) / 180), r: 0.1 * L.R };
      }
      const xs = cs.map((c) => c.x);
      const ys = cs.map((c) => c.y);
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2, r: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 8 };
    })();
    drawDial(db, m, L, {
      ...this.dialOpts(clock),
      focus: undefined,
      enter: undefined,
      structure: 1 - fade,
      creatureAlpha: 1 - fade,
      skipSlot: tr.slot,
      lock: t < tr.diveAt + 300 ? { x: box.x, y: box.y, r: box.r, t0: clock - t, lines: [] } : undefined,
    });
    const T = layoutTree(m, tr.slot, W, H);
    const tree = new Scene();
    const byId = new Map(L.creatures.map((c) => [c.agent.id, c]));
    const prev = m.depts[(tr.slot + N - 1) % N];
    const next = m.depts[(tr.slot + 1) % N];
    drawTree(this.builder(tree), m, T, {
      colours: this.colours,
      t: clock,
      growStart: clock - t + tr.growAt,
      chrome: fade,
      backPlate: false,
      neighbours: W < PHONE_W ? null : { prev, next, prevBearing: 180 + prev.slot * (360 / N), nextBearing: 180 + next.slot * (360 / N) },
      creatureAt: (i) => {
        const a = T.agents[i];
        const d = byId.get(a.agent.id);
        if (!d) return { x: a.x, y: a.y, r: 14 };
        const sx = d.x * s;
        const sy = (d.y - camY) * s;
        return { x: sx + (a.x - sx) * dv, y: sy + (a.y - sy) * dv, r: d.r * s + (14 - d.r * s) * dv };
      },
    });
    return [
      { key: 'base', rect, camera: { scale: s, cx: 0, cy: camY }, scene: dial, time: clock, calm: this.calm },
      { key: 'tree', rect, camera: { scale: 1, cx: 0, cy: 0 }, scene: tree, time: clock, calm: this.calm },
    ];
  }

  // ---------------------------------------------------------------- what is on screen (screen readers, B-69)

  /** Rows for the screen-reader table that follows the level. */
  srRows(): { caption: string; head: string[]; rows: string[][] } {
    const m = this.model;
    if (!m) return { caption: 'Brain', head: [], rows: [] };
    if (this.level === 'department') {
      const d = m.depts[this.slot];
      return {
        caption: `${d.name}: its agents and skills`,
        head: ['Name', 'Kind', 'State', 'Detail'],
        rows: [
          ...d.agents.map((a) => [a.name, 'Agent', stateWords(a.state, a.state_reason), a.lead ? 'Lead' : '']),
          ...d.skills.map((s) => [s.name, 'Skill', s.state.replace('_', ' '), s.runs ? `Run ${s.runs} times` : 'No runs yet']),
        ],
      };
    }
    if (this.level === 'documents') {
      return {
        caption: `Documents by department: ${this.capCopy()}`,
        head: ['Department', 'Documents', 'Written in 7 days'],
        rows: [
          ...m.depts.map((d) => [d.name, String(d.files_total ?? d.docs.length), String(d.docs.filter((x) => x.age_days < 7).length)]),
          ...(m.unmapped.length ? [['Unmapped', String(m.unmapped.length), String(m.unmapped.filter((x) => x.age_days < 7).length)]] : []),
        ],
      };
    }
    return {
      caption: `Brain: ${m.depts.length} departments, ${((m.pagesTotal ?? 0) + this.written).toLocaleString('en-US')} documents`,
      head: ['Department', 'Bearing', 'Agents', 'Skills', 'Documents'],
      rows: m.depts.map((d) => [d.name, bearingLabel(180 + d.slot * (360 / m.depts.length)), String(d.agents.length), String(d.skills.length), String(d.files_total ?? d.docs.length)]),
    };
  }
}

export function stateWords(s: AgentState, reason?: string): string {
  const w: Record<AgentState, string> = { idle: 'Idle', asleep: 'Asleep', talking: 'Talking', working: 'Working', needs_you: 'Needs you', error: 'Error', done: 'Done', disabled: 'Disabled' };
  return reason ? `${w[s]} (${reason.replace('_', ' ')})` : w[s];
}

export { skillShapeState };
