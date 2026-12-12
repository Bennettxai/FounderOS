/**
 * The creature program as a small reusable renderer (B-brain.md §6.1): the
 * one shader in glsl.ts, drawn instanced, for the page-level creature layer
 * (layer.ts) and the atlas bake (bake.worker.ts). The Instrument Brain draws
 * the same program inside its own engine.
 *
 * Works on an HTMLCanvasElement or an OffscreenCanvas. Every colour arrives
 * as numbers the caller resolved from tokens (tokens.ts on the main thread);
 * nothing here names a colour.
 */
import { CREATURE_FLOATS, CREATURE_FS, CREATURE_VS } from './glsl';
import { EYE, stateCode, type AgentState } from './rig';
import type { Rgb } from './palette';

export type Rgba4 = readonly [number, number, number, number] | readonly number[];

/** The token colours the program reads (straight RGBA 0..1). */
export type CreatureInks = {
  ground: Rgba4;
  ink24: Rgba4;
  ink56: Rgba4;
  ink100: Rgba4;
  signal: Rgba4;
  alert: Rgba4;
  /** Department strokes 0..7 (the diamond below 3 px); may be empty. */
  dept: Rgba4[];
};

/** Look parameters (the look-dev's defaults, B-02). */
export const SHADE = {
  lightYaw: -0.62,
  lightPitch: 0.62,
  wrap: 0.35,
  rim: 0.35,
  window: 1,
  windowSoft: 0.035,
  eyeYaw: EYE.yaw,
  eyePitch: EYE.pitch,
  eyeStroke: EYE.stroke,
  eyeHalf: EYE.halfWidth,
};

/** Times before this never animate (a morph or hop that "started" long ago). */
export const LONG_AGO = -1e9;

/** One creature as the program draws it. Positions and radius in CSS px of the target. */
export type CreatureInstance = {
  x: number;
  y: number;
  r: number;
  alpha?: number;
  body: Rgb;
  low: Rgb;
  conductor?: boolean;
  seed: number;
  state: AgentState;
  prev?: AgentState;
  morphT0?: number;
  stateT0?: number;
  gazeFrom?: readonly [number, number];
  gaze?: readonly [number, number];
  gazeT0?: number;
  /** Working arc progress 0..1, or null for the turning arc. */
  progress?: number | null;
  /** Talking: ms per token (0: no hop). */
  talkMs?: number;
  /** Department slot 0..7, 8 for the Conductor (the diamond's colour). */
  slot?: number;
};

/** Write one instance at `i` (CREATURE_FLOATS floats each, the layout glsl.ts documents). */
export function packCreature(out: Float32Array, i: number, c: CreatureInstance): void {
  const o = i * CREATURE_FLOATS;
  const st = stateCode(c.state);
  const g = c.gaze ?? [0, 0];
  const gf = c.gazeFrom ?? g;
  out[o] = c.x;
  out[o + 1] = c.y;
  out[o + 2] = c.r;
  out[o + 3] = c.alpha ?? 1;
  out[o + 4] = c.body[0];
  out[o + 5] = c.body[1];
  out[o + 6] = c.body[2];
  out[o + 7] = c.conductor ? 1 : 0;
  out[o + 8] = c.low[0];
  out[o + 9] = c.low[1];
  out[o + 10] = c.low[2];
  out[o + 11] = c.seed & 0xffffff;
  out[o + 12] = st;
  out[o + 13] = c.prev !== undefined ? stateCode(c.prev) : st;
  out[o + 14] = c.morphT0 ?? LONG_AGO;
  out[o + 15] = c.stateT0 ?? LONG_AGO;
  out[o + 16] = gf[0];
  out[o + 17] = gf[1];
  out[o + 18] = g[0];
  out[o + 19] = g[1];
  out[o + 20] = c.gazeT0 ?? LONG_AGO;
  out[o + 21] = c.progress === null || c.progress === undefined ? -1 : Math.min(1, Math.max(0, c.progress));
  out[o + 22] = c.talkMs ?? 0;
  out[o + 23] = c.slot ?? (c.conductor ? 8 : 0);
}

const UNIFORMS = ['uView', 'uVp', 'uRigAdj', 'uLight', 'uShade', 'uEyeInk', 'uHi', 'uInk24', 'uInk56', 'uInk100', 'uSignal', 'uAlert', 'uDeptCols'] as const;
type Uniform = (typeof UNIFORMS)[number];

export type DrawPass = {
  /** Instances to draw (count = data.length / CREATURE_FLOATS). */
  data: Float32Array;
  /** Target rectangle in CSS px of the canvas (default: the whole canvas). */
  rect?: { x: number; y: number; w: number; h: number };
  /** Camera: scale and translation (CSS px). */
  scale?: number;
  tx?: number;
  ty?: number;
  /** Time (ms) the shader animates from. */
  time: number;
  /** Still poses (Calm, reduced motion, a still frame). */
  calm?: boolean;
};

type Gl = WebGL2RenderingContext;

/** One WebGL2 context drawing the creature program. */
export class CreatureRenderer {
  readonly gl: Gl;
  private prog: WebGLProgram;
  private u = {} as Record<Uniform, WebGLUniformLocation | null>;
  private vao: WebGLVertexArrayObject;
  private buf: WebGLBuffer;
  private capacity = 0;
  cssW = 1;
  cssH = 1;
  dpr = 1;
  inks: CreatureInks;
  drawCalls = 0;

  constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    inks: CreatureInks,
    opts: { preserve?: boolean } = {},
  ) {
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: !!opts.preserve }) as Gl | null;
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.inks = inks;
    this.prog = link(gl, CREATURE_VS, CREATURE_FS);
    for (const n of UNIFORMS) this.u[n] = gl.getUniformLocation(this.prog, n);
    const quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray()!;
    this.buf = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    for (let i = 0; i < 6; i++) {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, CREATURE_FLOATS * 4, i * 16);
      gl.vertexAttribDivisor(i + 1, 1);
    }
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
  }

  /** Size the backing store (CSS px and device pixel ratio). */
  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.dpr = dpr;
    const w = Math.max(1, Math.round(this.cssW * dpr));
    const h = Math.max(1, Math.round(this.cssH * dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** Clear to transparent. */
  clear(): void {
    const gl = this.gl;
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Draw one pass of instances (one draw call). */
  draw(p: DrawPass): void {
    const n = p.data.length / CREATURE_FLOATS;
    if (n <= 0) return;
    const gl = this.gl;
    const r = p.rect ?? { x: 0, y: 0, w: this.cssW, h: this.cssH };
    const d = this.dpr;
    const bx = Math.round(r.x * d);
    const by = Math.round((this.cssH - r.y - r.h) * d);
    const bw = Math.round(r.w * d);
    const bh = Math.round(r.h * d);
    gl.viewport(bx, by, bw, bh);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(bx, by, bw, bh);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    if (p.data.length > this.capacity) {
      gl.bufferData(gl.ARRAY_BUFFER, p.data, gl.DYNAMIC_DRAW);
      this.capacity = p.data.length;
    } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, p.data);
    gl.useProgram(this.prog);
    const u = this.u;
    const s = SHADE;
    const c = this.inks;
    gl.uniform4f(u.uView, p.scale ?? 1, p.tx ?? 0, p.ty ?? 0, d);
    gl.uniform4f(u.uVp, r.w, r.h, p.time, p.calm ? 1 : 0);
    gl.uniform4f(u.uRigAdj, s.eyeYaw, s.eyePitch, s.eyeStroke, s.eyeHalf);
    const lx = Math.cos(s.lightPitch) * Math.sin(s.lightYaw);
    const ly = Math.sin(s.lightPitch);
    const lz = Math.cos(s.lightPitch) * Math.cos(s.lightYaw);
    gl.uniform4f(u.uLight, lx, ly, lz, s.wrap);
    gl.uniform4f(u.uShade, s.rim, s.window, s.windowSoft, 1);
    // The eyes in the ground ink: light strokes fail the 3:1 eye rule on every body (the sheet's decision 1).
    gl.uniform4fv(u.uEyeInk, c.ground as number[]);
    gl.uniform4fv(u.uHi, c.ink100 as number[]);
    gl.uniform4fv(u.uInk24, c.ink24 as number[]);
    gl.uniform4fv(u.uInk56, c.ink56 as number[]);
    gl.uniform4fv(u.uInk100, c.ink100 as number[]);
    gl.uniform4fv(u.uSignal, c.signal as number[]);
    gl.uniform4fv(u.uAlert, c.alert as number[]);
    const dept = new Float32Array(36);
    for (let i = 0; i < 8; i++) dept.set((c.dept[i] ?? c.ink100) as number[], i * 4);
    dept.set(c.ink100 as number[], 32);
    gl.uniform4fv(u.uDeptCols, dept);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    gl.bindVertexArray(null);
    this.drawCalls++;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.buf);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
  }
}

function link(gl: Gl, vs: string, fs: string): WebGLProgram {
  const prog = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`creature shader: ${gl.getShaderInfoLog(sh)}`);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`creature program: ${gl.getProgramInfoLog(prog)}`);
  return prog;
}
