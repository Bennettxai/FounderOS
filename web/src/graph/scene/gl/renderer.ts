/**
 * The WebGL2 renderer (W06-04): dependency-free, 4 programs, at most 4 draw
 * calls a frame (edges, the core constellation, nodes, particles).
 *
 * Per frame it writes one uniform buffer (the Frame block: time, transition
 * clock, uDim, uRot, viewport, pixel ratio). Positions, states and the
 * palette upload only when they change. The backing store is the CSS size
 * times the pixel ratio capped at 2; the context is premultiplied and never
 * preserves its drawing buffer. It never reads pixels back.
 */
import { CURVE_ROWS, LUT_SAMPLES, type EasingLut } from '../easing';
import { HOOKS } from '../hooks';
import { NODE_TEX_W, type SceneModel } from '../model';
import { PALETTE_SIZE, type Palette } from '../palette';
import { cappedDpr, type FrameReport, type FrameValues, type SceneRenderer, type SceneValues } from '../renderer';
import { gatherSprites, type SpriteData } from '../sprites';
import { EDGE_FS, EDGE_VS, NODE_FS, NODE_VS, PARTICLE_FS, PARTICLE_VS, SPRITE_FS, SPRITE_VS } from './shaders';

const FRAME_BINDING = 0;
const SCENE_BINDING = 1;
const SCENE_FLOATS = PALETTE_SIZE * 4 + 8;

type Program = { prog: WebGLProgram; base: WebGLUniformLocation | null };
type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

export class WebGLUnavailable extends Error {}

function shader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  return sh;
}

type Pending = { prog: WebGLProgram; vs: WebGLShader; fs: WebGLShader };

/** Compile and link without waiting: with KHR_parallel_shader_compile the driver works off the main thread. */
function startLink(gl: WebGL2RenderingContext, vs: string, fs: string): Pending {
  const prog = gl.createProgram()!;
  const v = shader(gl, gl.VERTEX_SHADER, vs);
  const f = shader(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(prog, v);
  gl.attachShader(prog, f);
  gl.linkProgram(prog);
  return { prog, vs: v, fs: f };
}

/** Check the link (it has finished by now), bind the uniform blocks and set the samplers, once. */
function finishLink(gl: WebGL2RenderingContext, p: Pending): Program {
  const { prog } = p;
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) {
    const log = [gl.getShaderInfoLog(p.vs), gl.getShaderInfoLog(p.fs), gl.getProgramInfoLog(prog)].filter(Boolean).join('\n');
    throw new Error(`graph program: ${log}`);
  }
  gl.deleteShader(p.vs);
  gl.deleteShader(p.fs);
  const fi = gl.getUniformBlockIndex(prog, 'Frame');
  const si = gl.getUniformBlockIndex(prog, 'Scene');
  if (fi !== gl.INVALID_INDEX) gl.uniformBlockBinding(prog, fi, FRAME_BINDING);
  if (si !== gl.INVALID_INDEX) gl.uniformBlockBinding(prog, si, SCENE_BINDING);
  gl.useProgram(prog);
  // Samplers: set once, never per frame.
  gl.uniform1i(gl.getUniformLocation(prog, 'uNodes'), 0);
  gl.uniform1i(gl.getUniformLocation(prog, 'uEase'), 1);
  return { prog, base: gl.getUniformLocation(prog, 'uBase') };
}

type ParallelExt = { COMPLETION_STATUS_KHR: number };

export class WebGL2Renderer implements SceneRenderer {
  readonly kind = 'webgl2' as const;
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  private edge!: Program;
  private nodes!: Program;
  private core!: Program;
  private parts!: Program;
  private sprite!: Program;
  private spriteLoc: WebGLUniformLocation | null = null;
  /** The sprite set last uploaded (W05-16), and its image. */
  private spriteData: SpriteData | null = null;
  private spriteImage: ImageBitmap | null = null;
  private spriteTex: WebGLTexture;
  /** Programs still compiling (KHR_parallel_shader_compile); the renderer draws once they are done. */
  private pending: Pending[] | null;
  private parallel: ParallelExt | null;
  private frameUbo: WebGLBuffer;
  private sceneUbo: WebGLBuffer;
  private frameData = new Float32Array(8);
  private sceneData = new Float32Array(SCENE_FLOATS);
  private nodeTex: WebGLTexture;
  private easeTex: WebGLTexture;
  private texH = 0;
  private bufs: Record<'state' | 'hover' | 'eEnds' | 'eStyle' | 'eState' | 'eFrom' | 'pEnds' | 'pData' | 'sNode' | 'sUv' | 'sState' | 'sHover', WebGLBuffer>;
  private vao: { edge: WebGLVertexArrayObject; nodes: WebGLVertexArrayObject; core: WebGLVertexArrayObject; parts: WebGLVertexArrayObject; sprites: WebGLVertexArrayObject };
  private model: SceneModel | null = null;
  private timer: TimerExt | null = null;
  private queries: WebGLQuery[] = [];
  private gpuTimes: number[] = [];
  private uniformWrites = 0;

  /** The context is lost: Chrome fires `webglcontextlost` from a later task, so the engine also checks before each frame. */
  lost(): boolean {
    return this.gl.isContextLost();
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new WebGLUnavailable('WebGL2 is not available');
    this.gl = gl;
    // Shaders compile off the main thread where the driver can; nothing waits on them here.
    this.parallel = gl.getExtension('KHR_parallel_shader_compile') as ParallelExt | null;
    this.pending = [startLink(gl, EDGE_VS, EDGE_FS), startLink(gl, NODE_VS(false), NODE_FS), startLink(gl, NODE_VS(true), NODE_FS), startLink(gl, PARTICLE_VS, PARTICLE_FS), startLink(gl, SPRITE_VS, SPRITE_FS)];
    this.frameUbo = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
    gl.bufferData(gl.UNIFORM_BUFFER, this.frameData.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, FRAME_BINDING, this.frameUbo);
    this.sceneUbo = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.sceneUbo);
    gl.bufferData(gl.UNIFORM_BUFFER, this.sceneData.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, SCENE_BINDING, this.sceneUbo);
    this.nodeTex = gl.createTexture()!;
    this.easeTex = gl.createTexture()!;
    this.spriteTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    for (const [unit, tex] of [
      [0, this.nodeTex],
      [1, this.easeTex],
    ] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    const mk = () => gl.createBuffer()!;
    this.bufs = { state: mk(), hover: mk(), eEnds: mk(), eStyle: mk(), eState: mk(), eFrom: mk(), pEnds: mk(), pData: mk(), sNode: mk(), sUv: mk(), sState: mk(), sHover: mk() };
    this.vao = { edge: gl.createVertexArray()!, nodes: gl.createVertexArray()!, core: gl.createVertexArray()!, parts: gl.createVertexArray()!, sprites: gl.createVertexArray()! };
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    if (HOOKS) this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  setScene(m: SceneModel): void {
    const gl = this.gl;
    this.model = m;
    this.texH = m.texH;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, NODE_TEX_W, m.texH, 0, gl.RGBA, gl.FLOAT, m.nodeTex);
    const data = (buf: WebGLBuffer, arr: ArrayBufferView, usage: number) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, usage);
    };
    data(this.bufs.state, m.state, gl.DYNAMIC_DRAW);
    data(this.bufs.hover, m.hoverFrom, gl.DYNAMIC_DRAW);
    data(this.bufs.eEnds, m.edgeEnds, gl.STATIC_DRAW);
    data(this.bufs.eStyle, m.edgeStyle, gl.STATIC_DRAW);
    data(this.bufs.eState, m.edgeState, gl.DYNAMIC_DRAW);
    data(this.bufs.eFrom, m.edgeFrom, gl.DYNAMIC_DRAW);
    // The spark slots are rewritten in place (W06-41).
    data(this.bufs.pEnds, m.particleEnds, gl.DYNAMIC_DRAW);
    data(this.bufs.pData, m.particles, gl.DYNAMIC_DRAW);

    const nodeVao = (vao: WebGLVertexArrayObject, base: number) => {
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.state);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_BYTE, 0, base);
      gl.vertexAttribDivisor(0, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.hover);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.UNSIGNED_BYTE, true, 0, base * 2);
      gl.vertexAttribDivisor(1, 1);
    };
    nodeVao(this.vao.core, 0);
    nodeVao(this.vao.nodes, m.nRot);

    gl.bindVertexArray(this.vao.edge);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eEnds);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eStyle);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eState);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, 0, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eFrom);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.vertexAttribDivisor(3, 1);

    gl.bindVertexArray(this.vao.parts);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.pEnds);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.pData);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    if (!this.pending) this.setBases(m);
    this.sceneData[PALETTE_SIZE * 4 + 2] = m.nRot;
    this.writeScene();
    m.dirty.nodes = m.dirty.state = m.dirty.edges = m.dirty.particles = false;
  }

  private setBases(m: SceneModel): void {
    const gl = this.gl;
    gl.useProgram(this.nodes.prog);
    gl.uniform1i(this.nodes.base, m.nRot);
    gl.useProgram(this.core.prog);
    gl.uniform1i(this.core.base, 0);
  }

  /** Are the programs linked? Never blocks while the driver compiles in parallel. */
  ready(): boolean {
    if (!this.pending) return true;
    const gl = this.gl;
    if (this.parallel && !this.pending.every((p) => gl.getProgramParameter(p.prog, this.parallel!.COMPLETION_STATUS_KHR))) return false;
    const [e, n, c, p, sp] = this.pending.map((x) => finishLink(gl, x));
    this.edge = e;
    this.nodes = n;
    this.core = c;
    this.parts = p;
    this.sprite = sp;
    gl.useProgram(sp.prog);
    gl.uniform1i(gl.getUniformLocation(sp.prog, 'uSprites'), 2);
    this.spriteLoc = gl.getUniformLocation(sp.prog, 'uSprite');
    this.pending = null;
    if (this.model) this.setBases(this.model);
    return true;
  }

  setPalette(p: Palette): void {
    this.sceneData.set(p.rgba, 0);
    this.writeScene();
  }

  setEasing(lut: EasingLut): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.easeTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, LUT_SAMPLES, CURVE_ROWS, 0, gl.RED, gl.FLOAT, lut.values);
  }

  setSceneValues(v: SceneValues): void {
    const o = PALETTE_SIZE * 4;
    this.sceneData[o] = v.turn;
    this.sceneData[o + 1] = v.particlesStart;
    this.sceneData[o + 3] = v.idleMotion ? 1 : 0;
    this.sceneData[o + 4] = v.durColour;
    this.sceneData[o + 5] = v.durLift;
    this.sceneData[o + 6] = 0.25;
    this.sceneData[o + 7] = 0.6;
    this.writeScene();
  }

  private writeScene(): void {
    const gl = this.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.sceneUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.sceneData);
    this.uniformWrites++;
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    const r = cappedDpr(dpr);
    const w = Math.max(1, Math.round(cssW * r));
    const h = Math.max(1, Math.round(cssH * r));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  draw(m: SceneModel, f: FrameValues): FrameReport {
    const gl = this.gl;
    if (!this.ready()) return { drawCalls: 0, instances: 0, uniformWrites: 0, skipped: true };
    let draws = 0;
    let instances = 0;
    if (m !== this.model) this.setScene(m);
    // Uploads, only for what changed.
    if (m.dirty.nodes) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.nodeTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NODE_TEX_W, this.texH, gl.RGBA, gl.FLOAT, m.nodeTex);
      m.dirty.nodes = false;
    }
    if (m.sprites && m.dirty.state) gatherSprites(m, m.sprites);
    if (m.dirty.state) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.state);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.state);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.hover);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.hoverFrom);
      m.dirty.state = false;
    }
    if (m.dirty.particles) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.pEnds);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.particleEnds);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.pData);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.particles);
      m.dirty.particles = false;
    }
    if (m.dirty.edges) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eState);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.edgeState);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.eFrom);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.edgeFrom);
      m.dirty.edges = false;
    }
    // The one per-frame write.
    const fd = this.frameData;
    fd[0] = f.time;
    fd[1] = f.transitionT;
    fd[2] = f.dim;
    fd[3] = f.rot;
    fd[4] = f.width;
    fd[5] = f.height;
    fd[6] = cappedDpr(f.dpr);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, fd);
    this.uniformWrites++;

    const timing = this.timer ? this.beginTimer() : null;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.nodeTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.easeTex);
    if (m.e > 0) {
      gl.useProgram(this.edge.prog);
      gl.bindVertexArray(this.vao.edge);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 18, m.e);
      draws++;
      instances += m.e;
    }
    if (m.nRot > 0) {
      gl.useProgram(this.core.prog);
      gl.bindVertexArray(this.vao.core);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m.nRot);
      draws++;
      instances += m.nRot;
    }
    if (m.n - m.nRot > 0) {
      gl.useProgram(this.nodes.prog);
      gl.bindVertexArray(this.vao.nodes);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m.n - m.nRot);
      draws++;
      instances += m.n - m.nRot;
    }
    const spr = m.sprites;
    if (spr && spr.count > 0) {
      this.uploadSprites(spr);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
      gl.useProgram(this.sprite.prog);
      gl.bindVertexArray(this.vao.sprites);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spr.count);
      draws++;
      instances += spr.count;
    }
    if (m.p > 0) {
      gl.useProgram(this.parts.prog);
      gl.bindVertexArray(this.vao.parts);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, m.p);
      draws++;
      instances += m.p;
    }
    gl.bindVertexArray(null);
    if (timing) this.endTimer(timing);
    const writes = this.uniformWrites;
    this.uniformWrites = 0;
    return { drawCalls: draws, instances, uniformWrites: writes };
  }

  /** Upload what changed of the sprite set: the image once per set, the arrays per scene, the state per change. */
  private uploadSprites(d: SpriteData): void {
    const gl = this.gl;
    const fresh = d !== this.spriteData;
    if (fresh || d.dirty.image) {
      if (d.set.image !== this.spriteImage) {
        // Through a 2D canvas, so the upload honours UNPACK_PREMULTIPLY_ALPHA (an ImageBitmap may not).
        const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(d.set.width, d.set.height) : Object.assign(document.createElement('canvas'), { width: d.set.width, height: d.set.height });
        (c.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D).drawImage(d.set.image, 0, 0);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.spriteTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c as TexImageSource);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        this.spriteImage = d.set.image;
      }
      const data = (buf: WebGLBuffer, arr: ArrayBufferView) => {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
      };
      data(this.bufs.sNode, d.node);
      data(this.bufs.sUv, d.uv);
      data(this.bufs.sState, d.state);
      data(this.bufs.sHover, d.hover);
      gl.bindVertexArray(this.vao.sprites);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sNode);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 0, 0);
      gl.vertexAttribDivisor(0, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sUv);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
      gl.vertexAttribDivisor(2, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sState);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_BYTE, 0, 0);
      gl.vertexAttribDivisor(3, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sHover);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 2, gl.UNSIGNED_BYTE, true, 0, 0);
      gl.vertexAttribDivisor(4, 1);
      gl.useProgram(this.sprite.prog);
      gl.uniform4f(this.spriteLoc, d.set.r, d.set.du, d.set.dv, d.set.fps);
      this.uniformWrites++;
      this.spriteData = d;
      d.dirty.image = false;
      d.dirty.state = false;
      return;
    }
    if (d.dirty.state) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sState);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, d.state);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.bufs.sHover);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, d.hover);
      d.dirty.state = false;
    }
  }

  private beginTimer(): WebGLQuery | null {
    const gl = this.gl;
    this.pollTimers();
    if (this.queries.length > 6) return null;
    const q = gl.createQuery();
    if (!q) return null;
    gl.beginQuery(this.timer!.TIME_ELAPSED_EXT, q);
    return q;
  }

  private endTimer(q: WebGLQuery): void {
    this.gl.endQuery(this.timer!.TIME_ELAPSED_EXT);
    this.queries.push(q);
  }

  private pollTimers(): void {
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timer!.GPU_DISJOINT_EXT);
    while (this.queries.length) {
      const q = this.queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) this.gpuTimes.push(ns / 1e6);
      gl.deleteQuery(q);
      this.queries.shift();
    }
  }

  takeGpuTimes(): number[] {
    if (this.timer && !this.gl.isContextLost()) this.pollTimers();
    const out = this.gpuTimes;
    this.gpuTimes = [];
    return out;
  }

  destroy(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    for (const q of this.queries) gl.deleteQuery(q);
    for (const p of this.pending ?? [this.edge, this.nodes, this.core, this.parts, this.sprite]) gl.deleteProgram(p.prog);
    for (const b of Object.values(this.bufs)) gl.deleteBuffer(b);
    for (const v of Object.values(this.vao)) gl.deleteVertexArray(v);
    gl.deleteBuffer(this.frameUbo);
    gl.deleteBuffer(this.sceneUbo);
    gl.deleteTexture(this.nodeTex);
    gl.deleteTexture(this.easeTex);
    gl.deleteTexture(this.spriteTex);
  }
}
