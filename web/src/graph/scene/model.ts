/**
 * The scene model (W06-03, W06-07): pure TypeScript, no DOM, no GL.
 *
 * It turns a node universe (every node any pose can show) into per-instance
 * typed arrays the renderers draw from:
 * - `nodeTex`: 4 RGBA float texels per node, the GPU's position source:
 *   0 from x, from y, to x, to y (stage px, relative to the stage centre)
 *   1 from scale, to scale, from alpha, to alpha
 *   2 transition start (ms), duration, delay, curve row
 *   3 radius, drift amplitude, phase hash, code (kind | palette << 4 | bits << 8)
 * - `state`: one byte per node (hover, chain, dim, selected, focus, recent),
 *   and `hoverFrom`: where each node's hover alpha and scale started, so an
 *   interrupted hover never jumps.
 * - edges: endpoint indices, style (base alpha, width, bow, code), a state
 *   byte and their own hover-from pair. The GPU builds each edge's quadratic
 *   curve (8 segments) from its endpoints, so edges follow nodes through
 *   every transition and the drift.
 * - particles: endpoint indices and timing. The last `SPARK_SLOTS` are the
 *   ingest pulse's sparks (W06-41): one-shot particles (a negative period is
 *   the duration, the offset the start, both in seconds on the idle clock), idle
 *   (period 0, drawn nowhere) until `setSpark` writes one.
 *
 * Buffers are allocated once per node universe. A transition rewrites
 * `nodeTex` in place; a hover, focus or selection rewrites `state` and the
 * hover-from bytes in place. Nothing reallocates after the build.
 *
 * The CPU mirror (`evalNode`) uses the same formula and the same easing
 * lookup as the shaders, so hit testing, interrupted transitions and the
 * Canvas 2D fallback agree with the GPU.
 */
import { CURVE, sampleLut, type EasingLut } from './easing';
import type { SpriteData } from './sprites';

export const KIND = { nucleus: 0, seat: 1, agent: 2, more: 3, skill: 4, file: 5, support: 6, folder: 7, coreFile: 8, page: 9, pageFolder: 10 } as const;
export type KindCode = (typeof KIND)[keyof typeof KIND];
export const KIND_NAMES = ['nucleus', 'seat', 'agent', 'more', 'skill', 'file', 'support', 'folder', 'coreFile', 'page', 'pageFolder'] as const;

/**
 * Node bits (in the code). `lead` (W07, additive): edges into the node draw
 * ahead of it. When the node appears, its edge grows over LEAD_MS from the
 * start of the node's transition, not from its delay, so the twig draws and
 * the node pops after it (W07 §5.6).
 */
export const BIT = { hollow: 1, dashed: 2, thinRing: 4, fill: 8, lead: 16 } as const;
/** How long a lead edge takes to draw (`--dur-draw`, W07 §5.6). */
export const LEAD_MS = 600;

/**
 * State flags, one byte per node. `burst` (W07, additive): a ring bursts
 * from the node when its own move starts (its transition start plus delay):
 * radius r to 5r and alpha 0.6 to 0 over BURST.ms on `--ease-enter`.
 */
export const FLAG = { hover: 1, chain: 2, dim: 4, selected: 8, focus: 16, recent: 32, burst: 64 } as const;
/** The growth ring burst (W07 §5.6). */
export const BURST = { ms: 700, to: 5, alpha: 0.6 } as const;
/** Edge state flags. */
export const EFLAG = { lit: 1, dim: 2 } as const;

export const EDGE = { trunk: 0, limb: 1, twig: 2, reads: 3, related: 4, cites: 5 } as const;
export type EdgeCode = (typeof EDGE)[keyof typeof EDGE];
export const EDGE_NAMES = ['trunk', 'limb', 'twig', 'reads', 'related', 'cites'] as const;
/** §6.1 rest alphas: trunks 0.35, limbs 0.18, twigs 0.12, reads only on hover, page links 0.06. */
export const EDGE_ALPHA: readonly number[] = [0.35, 0.18, 0.12, 0, 0.06, 0.06];
export const EDGE_WIDTH: readonly number[] = [1.4, 1.1, 0.9, 1, 0.8, 0.8];
/** Limbs bow 0.12 (§6.1). */
export const EDGE_BOW: readonly number[] = [0, 0.12, 0.1, 0.08, 0.1, 0.1];

/** Hover (§6.4): the rest dims to 0.25, the hovered node scales to 1.35, chain edges go to 0.6. */
export const HOVER = { dim: 0.25, scale: 1.35, edge: 0.6 } as const;

export const TEXELS_PER_NODE = 4;
export const FLOATS_PER_NODE = TEXELS_PER_NODE * 4;
/** Texture width in texels (512 nodes per row). */
export const NODE_TEX_W = 2048;
export const EDGE_STYLE_FLOATS = 4;
export const PARTICLE_FLOATS = 4;
/** The ingest pulse's sparks: at most 3 at once (§6.4). */
export const SPARK_SLOTS = 3;

export type SceneNodeSpec = {
  id: string;
  kind: KindCode;
  /** Glyph radius in CSS px. */
  r: number;
  palette: number;
  /** Idle drift amplitude in px (0.8 agents, 1.0 skills, 1.2 files). */
  drift: number;
  /** Turns with the core constellation (uRot). Rotating nodes must come first. */
  rotates: boolean;
  bits: number;
  /** The node above it in its chain (seat, owner agent, folder), or null. */
  parent: string | null;
  recent: boolean;
  /** Hit radius when it differs from r (the core's 0.2R disc). */
  hitR?: number;
};
export type SceneEdgeSpec = { source: string; target: string; kind: EdgeCode; palette: number };
export type SceneParticleSpec = { source: string; target: string; inward: boolean; periodS: number; offset: number; size: number; palette: number };
export type SceneSpec = { nodes: SceneNodeSpec[]; edges: SceneEdgeSpec[]; particles: SceneParticleSpec[] };

/** A pose: one target per node (stage px relative to the centre, scale, alpha). */
export type Pose = { x: Float32Array; y: Float32Array; s: Float32Array; a: Float32Array };
export type Timing = { delay: Float32Array | number; dur: Float32Array | number; curve: Uint8Array | number };

export function makePose(n: number): Pose {
  return { x: new Float32Array(n), y: new Float32Array(n), s: new Float32Array(n), a: new Float32Array(n) };
}

/** FNV-1a: the phase hash. */
function hash01(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

export class SceneModel {
  readonly n: number;
  /** Nodes [0, nRot) turn with the constellation. */
  readonly nRot: number;
  readonly e: number;
  /** Particles drawn, the spark slots included. */
  readonly p: number;
  /** The first spark slot (the particles before it are the trunks'). */
  readonly sparkBase: number;
  readonly ids: string[];
  readonly index: Map<string, number>;
  readonly kind: Uint8Array;
  readonly palette: Uint8Array;
  readonly radius: Float32Array;
  readonly hitR: Float32Array;
  readonly bits: Uint8Array;
  readonly phase: Float32Array;
  readonly parent: Int32Array;
  readonly nodeTex: Float32Array;
  readonly texH: number;
  readonly state: Uint8Array;
  readonly hoverFrom: Uint8Array;
  readonly edgeEnds: Uint32Array;
  readonly edgeStyle: Float32Array;
  readonly edgeKind: Uint8Array;
  readonly edgeState: Uint8Array;
  readonly edgeFrom: Uint8Array;
  readonly particles: Float32Array;
  readonly particleEnds: Uint32Array;
  /** Children per node (CSR), for the hover chain. */
  readonly childStart: Uint32Array;
  readonly childList: Uint32Array;
  /** Reads partners per node (CSR): a skill's folders, a folder's skills. */
  readonly readsStart: Uint32Array;
  readonly readsList: Uint32Array;
  /** Edges by kind (counts in the universe). */
  readonly edgeKindCount: Uint32Array;

  /** The wheel turn of the running transition (radians). */
  turn = 0;
  /** When the last transition ends (ms on the scene clock). */
  transitionEnd = -Infinity;
  hovered = -1;
  hoverChangedAt = -1e9;
  /** What changed since the renderer last uploaded. */
  dirty = { nodes: true, state: true, edges: true, particles: true };
  /** Sprites drawn over nodes (W05-16's avatar atlas), resolved by the engine for this scene. */
  sprites: SpriteData | null = null;

  private readonly ease: EasingLut;
  private readonly chainMark: Uint8Array;
  private readonly tmp = new Float32Array(4);

  constructor(spec: SceneSpec, ease: EasingLut) {
    this.ease = ease;
    const nodes = spec.nodes;
    this.n = nodes.length;
    let nRot = 0;
    while (nRot < nodes.length && nodes[nRot].rotates) nRot++;
    for (let i = nRot; i < nodes.length; i++) if (nodes[i].rotates) throw new Error('scene: rotating nodes must come first');
    this.nRot = nRot;
    this.ids = nodes.map((x) => x.id);
    this.index = new Map(this.ids.map((id, i) => [id, i]));
    const n = this.n;
    this.kind = new Uint8Array(n);
    this.palette = new Uint8Array(n);
    this.radius = new Float32Array(n);
    this.hitR = new Float32Array(n);
    this.bits = new Uint8Array(n);
    this.phase = new Float32Array(n);
    this.parent = new Int32Array(n).fill(-1);
    this.texH = Math.max(1, Math.ceil((n * TEXELS_PER_NODE) / NODE_TEX_W));
    this.nodeTex = new Float32Array(this.texH * NODE_TEX_W * 4);
    this.state = new Uint8Array(Math.max(1, n));
    this.hoverFrom = new Uint8Array(Math.max(1, n) * 2);
    this.chainMark = new Uint8Array(Math.max(1, n));
    const childCount = new Uint32Array(n + 1);
    nodes.forEach((x, i) => {
      this.kind[i] = x.kind;
      this.palette[i] = x.palette & 15;
      this.radius[i] = x.r;
      this.hitR[i] = x.hitR ?? x.r;
      this.bits[i] = x.bits;
      this.phase[i] = hash01(x.id);
      const pi = x.parent === null ? -1 : (this.index.get(x.parent) ?? -1);
      this.parent[i] = pi;
      if (pi >= 0) childCount[pi]++;
      if (x.recent) this.state[i] |= FLAG.recent;
      const o = i * FLOATS_PER_NODE;
      // Static texel 3.
      this.nodeTex[o + 12] = x.r;
      this.nodeTex[o + 13] = x.drift;
      this.nodeTex[o + 14] = this.phase[i];
      this.nodeTex[o + 15] = x.kind | ((x.palette & 15) << 4) | ((x.bits & 0xff) << 8);
      // Timing: settled (start far in the past), scale 1, alpha 0 until a pose lands.
      this.nodeTex[o + 4] = 1;
      this.nodeTex[o + 5] = 1;
      this.nodeTex[o + 8] = -1e9;
      this.nodeTex[o + 9] = 1;
      this.hoverFrom[i * 2] = 255;
    });
    // Children (CSR).
    this.childStart = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) this.childStart[i + 1] = this.childStart[i] + childCount[i];
    this.childList = new Uint32Array(this.childStart[n]);
    const fill = this.childStart.slice(0, n);
    for (let i = 0; i < n; i++) {
      const pi = this.parent[i];
      if (pi >= 0) this.childList[fill[pi]++] = i;
    }

    // Edges.
    const edges = spec.edges.filter((x) => this.index.has(x.source) && this.index.has(x.target));
    this.e = edges.length;
    this.edgeEnds = new Uint32Array(Math.max(1, this.e) * 2);
    this.edgeStyle = new Float32Array(Math.max(1, this.e) * EDGE_STYLE_FLOATS);
    this.edgeKind = new Uint8Array(Math.max(1, this.e));
    this.edgeState = new Uint8Array(Math.max(1, this.e));
    this.edgeFrom = new Uint8Array(Math.max(1, this.e) * 2);
    this.edgeKindCount = new Uint32Array(EDGE_NAMES.length);
    const readsCount = new Uint32Array(n + 1);
    edges.forEach((x, k) => {
      const s = this.index.get(x.source)!;
      const t = this.index.get(x.target)!;
      this.edgeEnds[k * 2] = s;
      this.edgeEnds[k * 2 + 1] = t;
      const o = k * EDGE_STYLE_FLOATS;
      this.edgeStyle[o] = EDGE_ALPHA[x.kind];
      this.edgeStyle[o + 1] = EDGE_WIDTH[x.kind];
      this.edgeStyle[o + 2] = EDGE_BOW[x.kind];
      this.edgeStyle[o + 3] = x.kind | ((x.palette & 15) << 4);
      this.edgeKind[k] = x.kind;
      this.edgeKindCount[x.kind]++;
      this.edgeFrom[k * 2 + 1] = 255;
      if (x.kind === EDGE.reads) {
        readsCount[s]++;
        readsCount[t]++;
      }
    });
    this.readsStart = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) this.readsStart[i + 1] = this.readsStart[i] + readsCount[i];
    this.readsList = new Uint32Array(this.readsStart[n]);
    const rfill = this.readsStart.slice(0, n);
    for (let k = 0; k < this.e; k++) {
      if (this.edgeKind[k] !== EDGE.reads) continue;
      const s = this.edgeEnds[k * 2];
      const t = this.edgeEnds[k * 2 + 1];
      this.readsList[rfill[s]++] = t;
      this.readsList[rfill[t]++] = s;
    }

    // Particles.
    const parts = spec.particles.filter((x) => this.index.has(x.source) && this.index.has(x.target));
    this.sparkBase = parts.length;
    this.p = n > 0 ? parts.length + SPARK_SLOTS : 0;
    this.particleEnds = new Uint32Array(Math.max(1, this.p) * 2);
    this.particles = new Float32Array(Math.max(1, this.p) * PARTICLE_FLOATS);
    parts.forEach((x, k) => {
      this.particleEnds[k * 2] = this.index.get(x.source)!;
      this.particleEnds[k * 2 + 1] = this.index.get(x.target)!;
      const o = k * PARTICLE_FLOATS;
      this.particles[o] = x.periodS;
      this.particles[o + 1] = x.offset;
      this.particles[o + 2] = x.size;
      this.particles[o + 3] = (x.palette & 15) | (x.inward ? 16 : 0);
    });
  }

  /**
   * Fire spark `slot` from node `src` to node `tgt`, starting at `startS` on the
   * idle clock (s) for `durS` seconds. Rewrites the slot in place.
   */
  setSpark(slot: number, src: number, tgt: number, startS: number, durS: number, palette: number, size = 4.5): void {
    if (slot < 0 || slot >= SPARK_SLOTS || this.p === 0) return;
    const k = this.sparkBase + slot;
    this.particleEnds[k * 2] = src;
    this.particleEnds[k * 2 + 1] = tgt;
    const o = k * PARTICLE_FLOATS;
    this.particles[o] = -Math.max(0.001, durS);
    this.particles[o + 1] = startS;
    this.particles[o + 2] = size;
    this.particles[o + 3] = palette & 15;
    this.dirty.particles = true;
  }

  /** Put spark `slot` away (drawn nowhere). */
  clearSpark(slot: number): void {
    if (slot < 0 || slot >= SPARK_SLOTS || this.p === 0) return;
    this.particles[(this.sparkBase + slot) * PARTICLE_FLOATS] = 0;
    this.dirty.particles = true;
  }

  /**
   * Evaluate node i at time T (ms) without drift or constellation rotation:
   * out = [x, y, scale, alpha]. The shaders' `node()` does the same.
   */
  evalNode(i: number, T: number, out: Float32Array = this.tmp): Float32Array {
    const t = this.nodeTex;
    const o = i * FLOATS_PER_NODE;
    const c = t[o + 11];
    const dur = Math.max(t[o + 9], 1e-3);
    const eT = sampleLut(this.ease.values, c, (T - t[o + 8]) / dur);
    const eU = sampleLut(this.ease.values, c, (T - t[o + 8] - t[o + 10]) / dur);
    const a = this.turn * eT;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const fx = ca * t[o] - sa * t[o + 1];
    const fy = sa * t[o] + ca * t[o + 1];
    out[0] = fx + (t[o + 2] - fx) * eU;
    out[1] = fy + (t[o + 3] - fy) * eU;
    out[2] = t[o + 4] + (t[o + 5] - t[o + 4]) * eU;
    out[3] = t[o + 6] + (t[o + 7] - t[o + 6]) * eU;
    return out;
  }

  /** Target position, scale and alpha of node i (where the running transition ends). */
  target(i: number, out: Float32Array = this.tmp): Float32Array {
    const o = i * FLOATS_PER_NODE;
    out[0] = this.nodeTex[o + 2];
    out[1] = this.nodeTex[o + 3];
    out[2] = this.nodeTex[o + 5];
    out[3] = this.nodeTex[o + 7];
    return out;
  }

  /**
   * Start a transition to `pose` at time T. Every node starts from where it
   * is now (so an interrupted transition never jumps). `turn` swings the
   * start positions round the centre on the way (the wheel). Rewrites
   * `nodeTex` in place.
   */
  transition(pose: Pose, T: number, timing: Timing, turn = 0, from?: Pose): void {
    const t = this.nodeTex;
    const cur = this.tmp;
    let end = T;
    const at = (v: Float32Array | Uint8Array | number, i: number) => (typeof v === 'number' ? v : v[i]);
    for (let i = 0; i < this.n; i++) {
      const o = i * FLOATS_PER_NODE;
      if (from) {
        cur[0] = from.x[i];
        cur[1] = from.y[i];
        cur[2] = from.s[i];
        cur[3] = from.a[i];
      } else this.evalNode(i, T, cur);
      const delay = at(timing.delay, i);
      const dur = Math.max(1e-3, at(timing.dur, i));
      t[o] = cur[0];
      t[o + 1] = cur[1];
      t[o + 2] = pose.x[i];
      t[o + 3] = pose.y[i];
      t[o + 4] = cur[2];
      t[o + 5] = pose.s[i];
      t[o + 6] = cur[3];
      t[o + 7] = pose.a[i];
      t[o + 8] = T;
      t[o + 9] = dur;
      t[o + 10] = delay;
      t[o + 11] = at(timing.curve, i);
      if (T + delay + dur > end) end = T + delay + dur;
    }
    this.turn = turn;
    this.transitionEnd = end;
    this.dirty.nodes = true;
  }

  /**
   * Start a transition for the nodes with `mask[i]` set only (W07, additive):
   * every other node's running move goes on undisturbed. A masked node starts
   * from where it is now. `hold` keeps the loop running that much past the
   * start (a burst outlasting its node's pop).
   */
  transitionSome(pose: Pose, T: number, timing: Timing, mask: Uint8Array, hold = 0): void {
    const t = this.nodeTex;
    const cur = new Float32Array(4);
    let end = Math.max(this.transitionEnd, T + hold);
    const at = (v: Float32Array | Uint8Array | number, i: number) => (typeof v === 'number' ? v : v[i]);
    for (let i = 0; i < this.n; i++) {
      if (!mask[i]) continue;
      const o = i * FLOATS_PER_NODE;
      this.evalNode(i, T, cur);
      // The wheel turn belongs to the last full transition; a partial one starts unturned.
      const delay = at(timing.delay, i);
      const dur = Math.max(1e-3, at(timing.dur, i));
      t[o] = cur[0];
      t[o + 1] = cur[1];
      t[o + 2] = pose.x[i];
      t[o + 3] = pose.y[i];
      t[o + 4] = cur[2];
      t[o + 5] = pose.s[i];
      t[o + 6] = cur[3];
      t[o + 7] = pose.a[i];
      t[o + 8] = T;
      t[o + 9] = dur;
      t[o + 10] = delay;
      t[o + 11] = at(timing.curve, i);
      if (T + delay + dur > end) end = T + delay + dur;
    }
    if (this.turn !== 0 && T >= this.transitionEnd) this.turn = 0;
    this.transitionEnd = end;
    this.dirty.nodes = true;
  }

  /**
   * How far the edge into node i has drawn at T (0..1), as the edge shader
   * computes it: a lead node's edge grows over LEAD_MS from its transition's
   * start, any other appearing node's with the node itself.
   */
  edgeGrow(i: number, T: number): number {
    const t = this.nodeTex;
    const o = i * FLOATS_PER_NODE;
    if (!(t[o + 6] <= 0.001 && t[o + 7] > 0.001)) return 1;
    if (this.bits[i] & BIT.lead) return sampleLut(this.ease.values, CURVE.ease, (T - t[o + 8]) / LEAD_MS);
    const dur = Math.max(t[o + 9], 1e-3);
    return Math.min(1, Math.max(0, sampleLut(this.ease.values, t[o + 11], (T - t[o + 8] - t[o + 10]) / dur)));
  }

  /** The burst ring of node i at T: [radius px, alpha], or [0, 0] when none runs (the node shader's maths). */
  burstAt(i: number, T: number): [number, number] {
    if (!(this.state[i] & FLAG.burst)) return [0, 0];
    const o = i * FLOATS_PER_NODE;
    const b = (T - this.nodeTex[o + 8] - this.nodeTex[o + 10]) / BURST.ms;
    if (b < 0 || b > 1) return [0, 0];
    const e = sampleLut(this.ease.values, CURVE.enter, b);
    return [this.radius[i] * (1 + (BURST.to - 1) * e), BURST.alpha * (1 - e)];
  }

  /** Snap to a pose (no motion). */
  snap(pose: Pose, T: number): void {
    this.transition(pose, T - 1, { delay: 0, dur: 1e-3, curve: CURVE.linear }, 0, pose);
    this.transitionEnd = T - 1;
  }

  /** Is a position transition still running at T? */
  moving(T: number): boolean {
    return T < this.transitionEnd;
  }

  // ---- hover, chain and state ----

  /** The chain of node i: itself, its ancestors, its children, and its reads partners. Marks chainMark. */
  private markChain(i: number): void {
    this.chainMark.fill(0);
    if (i < 0) return;
    for (let k = i; k >= 0; k = this.parent[k]) this.chainMark[k] = 1;
    for (let c = this.childStart[i]; c < this.childStart[i + 1]; c++) this.chainMark[this.childList[c]] = 1;
    for (let c = this.readsStart[i]; c < this.readsStart[i + 1]; c++) {
      const j = this.readsList[c];
      for (let k = j; k >= 0; k = this.parent[k]) this.chainMark[k] = 1;
    }
  }

  /** Displayed hover alpha factor and scale of node i at T (the shader's mix). */
  hoverNow(i: number, T: number): [number, number] {
    const k = Math.min(1, Math.max(0, (T - this.hoverChangedAt) / this.durColour));
    const kl = sampleLut(this.ease.values, CURVE.spring, (T - this.hoverChangedAt) / this.durLift);
    const st = this.state[i];
    const aFrom = this.hoverFrom[i * 2] / 255;
    const sFrom = 1 + (HOVER.scale - 1) * (this.hoverFrom[i * 2 + 1] / 255);
    const aTo = st & FLAG.dim ? HOVER.dim : 1;
    const sTo = st & FLAG.hover ? HOVER.scale : 1;
    return [aFrom + (aTo - aFrom) * k, sFrom + (sTo - sFrom) * kl];
  }

  durColour = 150;
  durLift = 180;

  /**
   * Hover node i (or -1 for none) at time T. Rewrites the state and the
   * hover-from bytes in place. Returns false when nothing changed.
   */
  setHover(i: number, T: number): boolean {
    if (i === this.hovered) return false;
    // Where every node and edge is now, before the targets change.
    const kc = Math.min(1, Math.max(0, (T - this.hoverChangedAt) / this.durColour));
    for (let j = 0; j < this.n; j++) {
      const [a, s] = this.hoverNow(j, T);
      this.hoverFrom[j * 2] = Math.round(Math.min(1, Math.max(0, a)) * 255);
      this.hoverFrom[j * 2 + 1] = Math.round(Math.min(1, Math.max(0, (s - 1) / (HOVER.scale - 1))) * 255);
    }
    for (let k = 0; k < this.e; k++) {
      const st = this.edgeState[k];
      const litFrom = this.edgeFrom[k * 2] / 255;
      const dimFrom = this.edgeFrom[k * 2 + 1] / 255;
      const lit = litFrom + ((st & EFLAG.lit ? 1 : 0) - litFrom) * kc;
      const dim = dimFrom + ((st & EFLAG.dim ? HOVER.dim : 1) - dimFrom) * kc;
      this.edgeFrom[k * 2] = Math.round(lit * 255);
      this.edgeFrom[k * 2 + 1] = Math.round(dim * 255);
    }
    this.markChain(i);
    const active = i >= 0;
    for (let j = 0; j < this.n; j++) {
      let st = this.state[j] & ~(FLAG.hover | FLAG.chain | FLAG.dim);
      if (active) {
        if (this.chainMark[j]) st |= FLAG.chain;
        else st |= FLAG.dim;
      }
      if (j === i) st |= FLAG.hover;
      this.state[j] = st;
    }
    for (let k = 0; k < this.e; k++) {
      const s = this.edgeEnds[k * 2];
      const t = this.edgeEnds[k * 2 + 1];
      let st = 0;
      if (active) st = this.chainMark[s] && this.chainMark[t] ? EFLAG.lit : EFLAG.dim;
      this.edgeState[k] = st;
    }
    this.hovered = i;
    this.hoverChangedAt = T;
    this.dirty.state = true;
    this.dirty.edges = true;
    return true;
  }

  /** Is a hover fade or lift still running at T? */
  hoverMoving(T: number): boolean {
    return T - this.hoverChangedAt < Math.max(this.durColour, this.durLift) + 400;
  }

  /** Set or clear a flag on a set of nodes (selection, focus). */
  setFlag(flag: number, on: (i: number) => boolean): void {
    for (let j = 0; j < this.n; j++) this.state[j] = on(j) ? this.state[j] | flag : this.state[j] & ~flag;
    this.dirty.state = true;
  }

  /** Edges drawn right now, by kind: an edge counts when its pose alpha and its state make it visible. */
  visibleEdgesByKind(T: number): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(EDGE_NAMES.map((k) => [k, 0]));
    const cur = new Float32Array(4);
    const alpha = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) alpha[i] = this.evalNode(i, T, cur)[3];
    for (let k = 0; k < this.e; k++) {
      const base = this.edgeState[k] & EFLAG.lit ? HOVER.edge : this.edgeStyle[k * EDGE_STYLE_FLOATS];
      const a = base * Math.min(alpha[this.edgeEnds[k * 2]], alpha[this.edgeEnds[k * 2 + 1]]);
      if (a > 0.001) out[EDGE_NAMES[this.edgeKind[k]]]++;
    }
    return out;
  }
}
