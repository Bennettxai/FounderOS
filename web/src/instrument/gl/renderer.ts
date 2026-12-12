/**
 * The Instrument prototype renderer (B-02, B-07): one WebGL2 context, three
 * instanced programs (strokes, shapes, creatures) and a Canvas 2D overlay
 * for type and plates. A frame is a list of views; each view is a camera on
 * a scene, drawn into a rectangle of the canvas (the look-dev sheet composes
 * several views per frame). Per view: one stroke draw, one shape draw, one
 * creature draw. Buffers upload only when a scene changes; an idle frame
 * writes uniforms only, and everything that moves (breathing, blinks, gaze,
 * the working arc) runs in the shaders from uTime.
 *
 * The overlay is for the prototype only: P3 draws plates in the engine (L-B-2).
 */
import { CREATURE_FLOATS, CREATURE_FS, CREATURE_VS } from '../../creatures/glsl';
import { EYE } from '../../creatures/rig';
import { srgbToLinear, type Rgb } from '../../creatures/palette';
import type { Rgba } from '../../graph/scene/palette';
import type { InstrumentColours } from '../tokens';
import { LINE_FLOATS, LINE_FS, LINE_VS, SHAPE_FLOATS, SHAPE_FS, SHAPE_VS } from './shaders';
import type { Scene } from '../scene/build';
import { paintOverlay } from './overlay';

export type Camera = { scale: number; cx: number; cy: number };
export type View = {
  /** CSS px rectangle in the canvas. */
  rect: { x: number; y: number; w: number; h: number };
  camera: Camera;
  scene: Scene;
  /** Shape size multiplier (the 3x inspection row). */
  nodeScale?: number;
  /** Scene time (ms) for this view; defaults to the frame time. */
  time?: number;
  /** Calm: creatures in their still poses. */
  calm?: boolean;
  /** A magnified crop: world type and plates scale with the camera, like everything else. */
  magnify?: boolean;
  /**
   * The GPU slot this view's scene uploads into. A live stage rebuilds its
   * scenes during transitions; keyed slots reuse one set of buffers instead
   * of allocating per scene. Unkeyed views (the look-dev) cache per scene.
   */
  key?: string;
};

/** Look-dev controls (the page's sliders). */
export type ShadeParams = {
  lightYaw: number;
  lightPitch: number;
  wrap: number;
  rim: number;
  window: number;
  windowSoft: number;
  eyeYaw: number;
  eyePitch: number;
  eyeStroke: number;
  eyeHalf: number;
  /** Eye ink: 'ground' (the default, contrast-safe) or 'ink' (§6.3's light ink, kept to compare). */
  eyeInk: 'ground' | 'ink';
  /** Body hue shift in degrees (the look-dev's hue slider; the page rebuilds the bodies). */
  hue: number;
};

export const DEFAULT_SHADE: ShadeParams = {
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
  eyeInk: 'ground',
  hue: 0,
};

export type FrameStats = { drawCalls: number; instances: number; uniformWrites: number; uploads: number };

type Prog = { prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null>; cacheKey: string };
type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

function compile(gl: WebGL2RenderingContext, vs: string, fs: string, uniforms: string[]): Prog {
  const prog = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`instrument shader: ${gl.getShaderInfoLog(sh)}`);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`instrument program: ${gl.getProgramInfoLog(prog)}`);
  const u: Prog['u'] = {};
  for (const n of uniforms) u[n] = gl.getUniformLocation(prog, n);
  return { prog, u, cacheKey: `${++progIds}:` };
}

let progIds = 0;

type Batch = { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number; capacity: number; version: number };

/** Cached GPU buffers for one scene, keyed by the scene object. */
type SceneGpu = { lines: Batch; shapes: Batch; creatures: Batch };

const lin3 = (c: Rgba): Rgb => srgbToLinear([c[0], c[1], c[2]]);

export class InstrumentGL {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  readonly overlay: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private line: Prog;
  private shape: Prog;
  private creature: Prog;
  private quads: Record<'along' | 'centred' | 'unit', WebGLBuffer>;
  private cache = new WeakMap<Scene, SceneGpu>();
  private slots = new Map<string, SceneGpu & { scene: number }>();
  private ucache = new Map<string, number[]>();
  private deptColsKey: InstrumentColours | null = null;
  private deptColsArr = new Float32Array(36);

  /** The department strokes and the Conductor's ink, rebuilt only when the colours change. */
  private deptCols(): Float32Array {
    if (this.deptColsKey !== this.colours) {
      const c = this.colours;
      c.dept.forEach((d, i) => this.deptColsArr.set(d, i * 4));
      this.deptColsArr.set(c.ink100, 32);
      this.deptColsKey = c;
    }
    return this.deptColsArr;
  }
  private timer: TimerExt | null;
  private queries: WebGLQuery[] = [];
  readonly gpuMs: number[] = [];
  cssW = 0;
  cssH = 0;
  dpr = 1;
  colours: InstrumentColours;
  shade: ShadeParams = { ...DEFAULT_SHADE };
  last: FrameStats = { drawCalls: 0, instances: 0, uniformWrites: 0, uploads: 0 };
  /** Whether the overlay needs repainting (it repaints only when a view's text changes). */
  private overlayState = { key: '' };
  private overlayPainted = false;

  constructor(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement, colours: InstrumentColours) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.colours = colours;
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.ctx = overlay.getContext('2d')!;
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    this.line = compile(gl, LINE_VS, LINE_FS, ['uView', 'uVp']);
    this.shape = compile(gl, SHAPE_VS, SHAPE_FS, ['uView', 'uVp', 'uSignal']);
    this.creature = compile(gl, CREATURE_VS, CREATURE_FS, ['uView', 'uVp', 'uRigAdj', 'uLight', 'uShade', 'uEyeInk', 'uHi', 'uInk24', 'uInk56', 'uInk100', 'uSignal', 'uAlert', 'uDeptCols']);
    // One quad (a 4-vertex strip) per corner convention: strokes run 0..1 along and -1..1 across,
    // shapes are centred (-1..1), creatures map 0..1 onto their extent.
    const quad = (v: number[]) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
      return b;
    };
    this.quads = { along: quad([0, -1, 1, -1, 0, 1, 1, 1]), centred: quad([-1, -1, 1, -1, -1, 1, 1, 1]), unit: quad([0, 0, 1, 0, 0, 1, 1, 1]) };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.cssW = cssW;
    this.cssH = cssH;
    this.dpr = dpr;
    for (const c of [this.canvas, this.overlay]) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
      c.style.width = `${cssW}px`;
      c.style.height = `${cssH}px`;
    }
    this.overlayState.key = '';
  }

  private batch(floats: number, attrs: number[], cornerMode: 'along' | 'centred' | 'unit'): Batch {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const buf = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quads[cornerMode]);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    let off = 0;
    attrs.forEach((size, i) => {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, size, gl.FLOAT, false, floats * 4, off * 4);
      gl.vertexAttribDivisor(i + 1, 1);
      off += size;
    });
    gl.bindVertexArray(null);
    return { vao, buf, count: 0, capacity: 0, version: -1 };
  }

  private upload(b: Batch, data: Float32Array, floats: number, version: number): void {
    if (b.version === version) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
    if (data.length > b.capacity) {
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      b.capacity = data.length;
    } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    b.count = data.length / floats;
    b.version = version;
    this.last.uploads++;
  }

  private newGpu(): SceneGpu {
    return {
      lines: this.batch(LINE_FLOATS, [4, 4, 4], 'along'),
      shapes: this.batch(SHAPE_FLOATS, [4, 4, 4], 'centred'),
      creatures: this.batch(CREATURE_FLOATS, [4, 4, 4, 4, 4, 4], 'unit'),
    };
  }

  private gpuFor(scene: Scene, key?: string): SceneGpu {
    let g: SceneGpu | undefined;
    if (key) {
      let s = this.slots.get(key);
      if (!s) {
        s = { ...this.newGpu(), scene: -1 };
        this.slots.set(key, s);
      }
      if (s.scene !== scene.id) {
        // A new scene in this slot: force its upload even when its version number matches the last one's.
        s.lines.version = s.shapes.version = s.creatures.version = -1;
        s.scene = scene.id;
      }
      g = s;
    } else {
      g = this.cache.get(scene);
      if (!g) {
        g = this.newGpu();
        this.cache.set(scene, g);
      }
    }
    this.upload(g.lines, scene.lines.data(), LINE_FLOATS, scene.version);
    this.upload(g.shapes, scene.shapes.data(), SHAPE_FLOATS, scene.version);
    this.upload(g.creatures, scene.creatures.data(), CREATURE_FLOATS, scene.version);
    return g;
  }

  /** Draw a frame of views at time t (ms). */
  render(views: View[], t: number): FrameStats {
    const gl = this.gl;
    this.last = { drawCalls: 0, instances: 0, uniformWrites: 0, uploads: 0 };
    const q = this.timer ? this.beginTimer() : null;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.SCISSOR_TEST);
    const g = this.colours.ground;
    gl.clearColor(g[0], g[1], g[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    for (const v of views) this.drawView(v, t);
    gl.disable(gl.SCISSOR_TEST);
    if (q) this.endTimer();
    this.drawOverlay(views, t);
    return this.last;
  }

  private drawView(v: View, frameT: number): void {
    const gl = this.gl;
    const dpr = this.dpr;
    const t = v.time ?? frameT;
    const { x, y, w, h } = v.rect;
    const bx = Math.round(x * dpr);
    const by = Math.round((this.cssH - y - h) * dpr);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    gl.viewport(bx, by, bw, bh);
    gl.scissor(bx, by, bw, bh);
    const cam = v.camera;
    const tx = w / 2 - cam.cx * cam.scale;
    const ty = h / 2 - cam.cy * cam.scale;
    const gpu = this.gpuFor(v.scene, v.key);
    const c = this.colours;
    const st = this.last;

    // Uniforms are written only when they change (a uniform keeps its value per program): an idle
    // frame writes the clock, and a camera move writes the view (B §15: at most 8 writes per idle frame).
    const set4 = (p: Prog, name: string, x: number, y: number, z: number, w: number) => {
      const k = p.cacheKey + name;
      const last = this.ucache.get(k);
      if (last && last[0] === x && last[1] === y && last[2] === z && last[3] === w) return;
      this.ucache.set(k, [x, y, z, w]);
      gl.uniform4f(p.u[name], x, y, z, w);
      st.uniformWrites++;
    };
    const set4v = (p: Prog, name: string, v: ArrayLike<number>) => {
      const k = p.cacheKey + name;
      const last = this.ucache.get(k);
      let same = !!last && last.length === v.length;
      for (let i = 0; same && i < v.length; i++) same = last![i] === v[i];
      if (same) return;
      this.ucache.set(k, Array.from(v));
      gl.uniform4fv(p.u[name], v as Float32List);
      st.uniformWrites++;
    };

    if (gpu.lines.count) {
      gl.useProgram(this.line.prog);
      set4(this.line, 'uView', cam.scale, tx, ty, dpr);
      set4(this.line, 'uVp', w, h, t, 0);
      gl.bindVertexArray(gpu.lines.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gpu.lines.count);
      st.drawCalls++;
      st.instances += gpu.lines.count;
    }
    if (gpu.shapes.count) {
      gl.useProgram(this.shape.prog);
      set4(this.shape, 'uView', cam.scale, tx, ty, dpr);
      // Calm parks the running wedge at 45 degrees (fract(150 / 1200) of a turn).
      set4(this.shape, 'uVp', w, h, v.calm ? 150 : t, v.nodeScale ?? 1);
      set4v(this.shape, 'uSignal', c.signal);
      gl.bindVertexArray(gpu.shapes.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gpu.shapes.count);
      st.drawCalls++;
      st.instances += gpu.shapes.count;
    }
    if (gpu.creatures.count) {
      const p = this.creature;
      const s = this.shade;
      gl.useProgram(p.prog);
      set4(p, 'uView', cam.scale, tx, ty, dpr);
      set4(p, 'uVp', w, h, v.calm ? 0 : t, v.calm ? 1 : 0);
      set4(p, 'uRigAdj', s.eyeYaw, s.eyePitch, s.eyeStroke, s.eyeHalf);
      const lx = Math.cos(s.lightPitch) * Math.sin(s.lightYaw);
      const ly = Math.sin(s.lightPitch);
      const lz = Math.cos(s.lightPitch) * Math.cos(s.lightYaw);
      set4(p, 'uLight', lx, ly, lz, s.wrap);
      set4(p, 'uShade', s.rim, s.window, s.windowSoft, 1);
      set4v(p, 'uEyeInk', s.eyeInk === 'ground' ? c.ground : c.ink100);
      set4v(p, 'uHi', c.ink100);
      set4v(p, 'uInk24', c.ink24);
      set4v(p, 'uInk56', c.ink56);
      set4v(p, 'uInk100', c.ink100);
      set4v(p, 'uSignal', c.signal);
      set4v(p, 'uAlert', c.alert);
      set4v(p, 'uDeptCols', this.deptCols());
      gl.bindVertexArray(gpu.creatures.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gpu.creatures.count);
      st.drawCalls++;
      st.instances += gpu.creatures.count;
    }
    gl.bindVertexArray(null);
  }

  /** Body colours for the creature buffer (linear), from token colours. */
  static linear = lin3;

  private drawOverlay(views: View[], t: number): void {
    this.overlayPainted = paintOverlay(this.ctx, this.overlayState, views, t, this.colours, this.dpr, this.cssW, this.cssH);
  }

  private beginTimer(): WebGLQuery | null {
    const gl = this.gl;
    this.pollTimers();
    const q = gl.createQuery();
    if (!q) return null;
    gl.beginQuery(this.timer!.TIME_ELAPSED_EXT, q);
    this.queries.push(q);
    return q;
  }

  private endTimer(): void {
    this.gl.endQuery(this.timer!.TIME_ELAPSED_EXT);
  }

  /** Collect finished timer queries into gpuMs. */
  pollTimers(): void {
    const gl = this.gl;
    if (!this.timer) return;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
    while (this.queries.length) {
      const q = this.queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) this.gpuMs.push(ns / 1e6);
      gl.deleteQuery(q);
      this.queries.shift();
    }
  }

  /** Free every GPU object this renderer made (the context itself goes with its canvas). */
  dispose(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    for (const s of this.slots.values())
      for (const b of [s.lines, s.shapes, s.creatures]) {
        gl.deleteVertexArray(b.vao);
        gl.deleteBuffer(b.buf);
      }
    this.slots.clear();
    for (const q of this.queries) gl.deleteQuery(q);
    this.queries = [];
  }

  /** Whether the overlay canvas was repainted by the last render. */
  get overlayDirty(): boolean {
    return this.overlayPainted;
  }

  /** A measure of the text measure for layout (CSS px). */
  measure(text: string, size: number, font: 'mono' | 'display' = 'mono', track = 0): number {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `400 ${size}px ${font === 'display' ? this.colours.display : this.colours.mono}`;
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = track ? `${(track * size).toFixed(2)}px` : '0px';
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  }
}
