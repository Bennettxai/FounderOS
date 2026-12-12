/**
 * Scene building blocks for the Instrument prototype: growable instance
 * lists, and primitives in the Instrument's own units. Bearings are degrees,
 * 000 at 12 o'clock, clockwise. World units are CSS px; stroke widths are
 * device px (a hairline is 1 device px at any zoom), so the department
 * stroke is 2 CSS px = 2 x dpr device px.
 */
import type { Rgba } from '../../graph/scene/palette';
import { CREATURE_FLOATS } from '../../creatures/glsl';
import { stateCode, type AgentState } from '../../creatures/rig';
import type { Rgb } from '../../creatures/palette';
import { LINE_FLOATS, SHAPE_FLOATS } from '../gl/shaders';

export class FloatList {
  private arr: Float32Array;
  n = 0;
  constructor(cap = 1024) {
    this.arr = new Float32Array(cap);
  }
  push(...v: number[]): void {
    if (this.n + v.length > this.arr.length) {
      const next = new Float32Array(Math.max(this.arr.length * 2, this.n + v.length));
      next.set(this.arr.subarray(0, this.n));
      this.arr = next;
    }
    this.arr.set(v, this.n);
    this.n += v.length;
  }
  data(): Float32Array {
    return this.arr.subarray(0, this.n);
  }
}

export type TextItem = {
  kind?: 'text' | 'plate' | 'backdrop';
  x: number;
  y: number;
  text: string;
  size: number;
  font?: 'mono' | 'display';
  weight?: number;
  /** Letter spacing in em. */
  track?: number;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  /** A token name (`--in-ink-56`) or `dept:N`. */
  colour: string;
  alpha: number;
  space?: 'world' | 'screen';
  scaleWithView?: boolean;
  rotate?: number;
  outline?: boolean;
  /** Fade in over 120 ms from this time (ms). */
  appear?: number;
  w?: number;
  h?: number;
};

let sceneIds = 0;

export class Scene {
  /** Unique per scene, so the overlay repaints when a different scene with the same version is drawn. */
  readonly id = ++sceneIds;
  version = 0;
  lines = new FloatList(4096);
  shapes = new FloatList(1024);
  creatures = new FloatList(1024);
  texts: TextItem[] = [];
  /** Text whose look depends on time (appear fades). */
  animatedText = false;
  textVersion(t: number): string {
    return this.animatedText ? `${this.id}.${this.version}:${Math.round(t)}` : `${this.id}.${this.version}`;
  }
  get lineCount() {
    return this.lines.n / LINE_FLOATS;
  }
  get shapeCount() {
    return this.shapes.n / SHAPE_FLOATS;
  }
  get creatureCount() {
    return this.creatures.n / CREATURE_FLOATS;
  }
}

export const DEG = Math.PI / 180;
/** A point at a bearing (degrees, 000 up, clockwise) and radius from (cx, cy). */
export const at = (cx: number, cy: number, bearing: number, r: number): [number, number] => [cx + r * Math.sin(bearing * DEG), cy - r * Math.cos(bearing * DEG)];

export type LineOpts = { screen?: boolean; t0?: number; dur?: number };
const NO_DRAW = -1e9;

export class Builder {
  constructor(
    readonly s: Scene,
    readonly dpr: number,
    readonly measure: (text: string, size: number, font?: 'mono' | 'display', track?: number) => number,
  ) {}

  /** A straight stroke. Width in device px. */
  line(x0: number, y0: number, x1: number, y1: number, col: Rgba, alpha = 1, width = 1, o: LineOpts = {}): void {
    if (alpha <= 0) return;
    this.s.lines.push(x0, y0, x1, y1, col[0], col[1], col[2], col[3] * alpha, width, o.screen ? 1 : 0, o.t0 ?? NO_DRAW, o.dur ?? 0);
  }

  /** An arc from bearing b0 to b1 (clockwise), as short chords (about segPx CSS px each). */
  arc(cx: number, cy: number, r: number, b0: number, b1: number, col: Rgba, alpha = 1, width = 1, o: LineOpts & { segPx?: number } = {}): void {
    const span = b1 - b0;
    const len = Math.abs(span * DEG * r);
    const n = Math.max(2, Math.ceil(len / (o.segPx ?? 3)));
    let [px, py] = at(cx, cy, b0, r);
    for (let i = 1; i <= n; i++) {
      const [x, y] = at(cx, cy, b0 + (span * i) / n, r);
      // A draw-on arc: each chord starts when the sweep reaches it.
      const lo = o.dur ? { ...o, t0: (o.t0 ?? 0) + ((i - 1) / n) * o.dur, dur: o.dur / n } : o;
      this.line(px, py, x, y, col, alpha, width, lo);
      px = x;
      py = y;
    }
  }

  /** A dashed arc: `on` and `off` in CSS px along the arc. */
  dashedArc(cx: number, cy: number, r: number, b0: number, b1: number, on: number, off: number, col: Rgba, alpha = 1, width = 1): void {
    const total = Math.abs((b1 - b0) * DEG * r);
    const period = on + off;
    for (let s = 0; s < total; s += period) {
      const e = Math.min(total, s + on);
      const a0 = b0 + (s / total) * (b1 - b0);
      const a1 = b0 + (e / total) * (b1 - b0);
      this.arc(cx, cy, r, a0, a1, col, alpha, width, { segPx: 2 });
    }
  }

  /** A radial tick from r0 to r1 at a bearing. */
  tick(cx: number, cy: number, bearing: number, r0: number, r1: number, col: Rgba, alpha = 1, width = 1, o: LineOpts = {}): void {
    const [x0, y0] = at(cx, cy, bearing, r0);
    const [x1, y1] = at(cx, cy, bearing, r1);
    this.line(x0, y0, x1, y1, col, alpha, width, o);
  }

  /** A rectangle outline (axis-aligned, pixel-snapped by the stroke program). */
  rect(x: number, y: number, w: number, h: number, col: Rgba, alpha = 1, width = 1, o: LineOpts = {}): void {
    this.line(x, y, x + w, y, col, alpha, width, o);
    this.line(x + w, y, x + w, y + h, col, alpha, width, o);
    this.line(x + w, y + h, x, y + h, col, alpha, width, o);
    this.line(x, y + h, x, y, col, alpha, width, o);
  }

  /** A registration cross: arms `arm` CSS px from the centre. */
  cross(x: number, y: number, arm: number, col: Rgba, alpha = 1, o: LineOpts = {}): void {
    this.line(x - arm, y, x + arm, y, col, alpha, 1, o);
    this.line(x, y - arm, x, y + arm, col, alpha, 1, o);
  }

  /** A node shape. size is the diameter in CSS px. */
  shape(x: number, y: number, size: number, type: ShapeType, state: ShapeState, col: Rgba, alpha = 1, progress = -1, appear = NO_DRAW): void {
    if (alpha <= 0) return;
    this.s.shapes.push(x, y, size / 2, alpha, col[0], col[1], col[2], col[3], SHAPE_TYPES.indexOf(type), SHAPE_STATES.indexOf(state), progress, appear);
  }

  creature(c: CreatureInstance): void {
    if ((c.alpha ?? 1) <= 0) return;
    const st = stateCode(c.state);
    this.s.creatures.push(
      c.x,
      c.y,
      c.r,
      c.alpha ?? 1,
      c.body[0],
      c.body[1],
      c.body[2],
      c.conductor ? 1 : 0,
      c.low[0],
      c.low[1],
      c.low[2],
      c.seed & 0xffffff,
      st,
      c.prev !== undefined ? stateCode(c.prev) : st,
      c.morphT0 ?? NO_DRAW,
      c.stateT0 ?? NO_DRAW,
      c.gazeFrom?.[0] ?? c.gaze?.[0] ?? 0,
      c.gazeFrom?.[1] ?? c.gaze?.[1] ?? 0,
      c.gaze?.[0] ?? 0,
      c.gaze?.[1] ?? 0,
      c.gazeT0 ?? NO_DRAW,
      c.progress ?? -1,
      c.talkMs ?? 0,
      // 8 families (slots 0..7), 8 the Conductor's ink: the shader's uDeptCols has 9 entries.
      c.conductor ? 8 : c.slot % 8,
    );
  }

  text(t: TextItem): void {
    if (t.alpha <= 0) return;
    this.s.texts.push(t);
    if (t.appear !== undefined) this.s.animatedText = true;
  }

  /** A label plate: outline box with lines of mono text; returns its size. (x, y) is its top-left in world px. */
  plate(x: number, y: number, lines: { text: string; colour?: string; size?: number; track?: number }[], alpha = 1, appear?: number, space: 'world' | 'screen' = 'world'): { w: number; h: number } {
    const padX = 8;
    const padY = 6;
    const lh = 13;
    let w = 0;
    for (const l of lines) w = Math.max(w, this.measure(l.text, l.size ?? 10, 'mono', l.track ?? 0.08));
    const pw = Math.ceil(w + padX * 2);
    const ph = Math.ceil(lines.length * lh + padY * 2 - 2);
    this.text({ kind: 'plate', x, y, w: pw, h: ph, text: '', size: 0, colour: '--in-ink-56', alpha, appear, space });
    lines.forEach((l, i) =>
      this.text({
        x: x + padX,
        y: y + padY + 9 + i * lh,
        text: l.text,
        size: l.size ?? 10,
        track: l.track ?? 0.08,
        colour: l.colour ?? (i === 0 ? '--in-ink-100' : '--in-ink-56'),
        alpha,
        appear,
        space,
      }),
    );
    return { w: pw, h: ph };
  }
}

export const SHAPE_TYPES = ['circle', 'diamond', 'square', 'hexagon'] as const;
export type ShapeType = (typeof SHAPE_TYPES)[number];
export const SHAPE_STATES = ['hollow', 'running', 'solid', 'notched', 'dashed'] as const;
export type ShapeState = (typeof SHAPE_STATES)[number];

export type CreatureInstance = {
  x: number;
  y: number;
  /** Radius, CSS px. */
  r: number;
  body: Rgb;
  low: Rgb;
  seed: number;
  state: AgentState;
  prev?: AgentState;
  morphT0?: number;
  stateT0?: number;
  gaze?: [number, number];
  gazeFrom?: [number, number];
  gazeT0?: number;
  progress?: number | null;
  talkMs?: number;
  conductor?: boolean;
  /** Department slot 0..7, or 8 for the Conductor. */
  slot: number;
  alpha?: number;
};
