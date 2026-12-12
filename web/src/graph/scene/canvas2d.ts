/**
 * The Canvas 2D fallback (W06-08), with the same scene interface as the
 * WebGL2 renderer. It draws pre-rendered glow sprites (one per palette entry
 * and glyph style, made once per palette) and quadratic edges, at the
 * positions the CPU mirror gives. No drift, no rotation, no particles: at
 * idle it draws nothing (the engine stops its loop).
 *
 * It is chosen when WebGL2 is missing, when the GL context is lost, and in
 * test builds with ?kgRenderer=2d.
 */
import { CURVE, sampleLut, type EasingLut } from './easing';
import { BIT, EDGE_STYLE_FLOATS, EFLAG, FLAG, HOVER, KIND, type SceneModel } from './model';
import type { Palette } from './palette';
import { cappedDpr, type FrameReport, type FrameValues, type SceneRenderer, type SceneValues } from './renderer';

type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | 'setTransform'
  | 'clearRect'
  | 'beginPath'
  | 'moveTo'
  | 'quadraticCurveTo'
  | 'stroke'
  | 'drawImage'
  | 'arc'
  | 'fill'
  | 'globalAlpha'
  | 'strokeStyle'
  | 'fillStyle'
  | 'lineWidth'
  | 'lineCap'
>;

/** A sprite surface: the browser's canvas, or a test double. */
export type SpriteSurface = { canvas: CanvasImageSource; ctx: Ctx2D };
export type SpriteFactory = (size: number) => SpriteSurface;

const SPRITE_R = 16;
const SPRITE_PAD = 3.6;

const GLOW: Record<number, number> = {
  [KIND.nucleus]: 0.6,
  [KIND.seat]: 0.1,
  [KIND.agent]: 0.22,
  [KIND.more]: 0.12,
  [KIND.skill]: 0.1,
  [KIND.file]: 0,
  [KIND.support]: 0.12,
  [KIND.folder]: 0.25,
  [KIND.coreFile]: 0.1,
  [KIND.page]: 0.06,
  [KIND.pageFolder]: 0.2,
};

function browserSprite(size: number): SpriteSurface {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return { canvas: c, ctx: c.getContext('2d')! };
}

export class Canvas2DRenderer implements SceneRenderer {
  readonly kind = '2d' as const;
  readonly canvas: HTMLCanvasElement;
  private ctx: Ctx2D;
  private palette: Palette | null = null;
  private ease: EasingLut | null = null;
  private sprites = new Map<string, SpriteSurface>();
  private makeSprite: SpriteFactory;
  private dpr = 1;
  private cssW = 1;
  private cssH = 1;
  private pos = new Float32Array(0);
  private tmp = new Float32Array(4);

  constructor(canvas: HTMLCanvasElement, ctx?: Ctx2D, makeSprite: SpriteFactory = browserSprite) {
    this.canvas = canvas;
    const c = ctx ?? (canvas.getContext('2d') as CanvasRenderingContext2D | null);
    if (!c) throw new Error('Canvas 2D is not available');
    this.ctx = c;
    this.makeSprite = makeSprite;
  }

  setScene(m: SceneModel): void {
    this.pos = new Float32Array(m.n * 4);
  }

  setPalette(p: Palette): void {
    this.palette = p;
    this.sprites.clear();
  }

  setEasing(lut: EasingLut): void {
    this.ease = lut;
  }

  setSceneValues(_v: SceneValues): void {}

  resize(cssW: number, cssH: number, dpr: number): void {
    this.dpr = cappedDpr(dpr);
    this.cssW = cssW;
    this.cssH = cssH;
    const w = Math.max(1, Math.round(cssW * this.dpr));
    const h = Math.max(1, Math.round(cssH * this.dpr));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.sprites.clear();
  }

  /** A glow sprite for a palette entry and glyph style, drawn once at SPRITE_R. */
  private sprite(pal: number, kind: number, bits: number, recent: boolean): SpriteSurface {
    const glow = kind === KIND.file ? (recent ? 0.18 : 0) : (GLOW[kind] ?? 0.1);
    const key = `${pal}|${kind}|${bits}|${recent ? 1 : 0}`;
    const hit = this.sprites.get(key);
    if (hit) return hit;
    const scale = this.dpr;
    const half = Math.ceil(SPRITE_R * SPRITE_PAD * scale);
    const surf = this.makeSprite(half * 2);
    const g = surf.ctx;
    const css = this.palette?.css[pal] ?? 'currentColor';
    g.setTransform(scale, 0, 0, scale, half, half);
    if (glow > 0) {
      // The glow, exp(-d^2 / sigma^2) with sigma = 1.6 r, as concentric fills
      // (each ring adds its share), so no colour string carries an alpha.
      g.fillStyle = css;
      for (let k = 8; k >= 1; k--) {
        const d = (k / 8) * SPRITE_PAD;
        const inner = ((k - 1) / 8) * SPRITE_PAD;
        g.globalAlpha = glow * (Math.exp(-(inner * inner) / 2.56) - Math.exp(-(d * d) / 2.56));
        g.beginPath();
        g.arc(0, 0, SPRITE_R * d, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.globalAlpha = 1;
    g.fillStyle = css;
    g.strokeStyle = css;
    if (bits & BIT.hollow) {
      g.lineWidth = bits & BIT.thinRing ? (1.5 * SPRITE_R) / 8 : 0.36 * SPRITE_R;
      g.beginPath();
      g.arc(0, 0, SPRITE_R - g.lineWidth / 2, 0, Math.PI * 2);
      g.stroke();
    } else {
      g.beginPath();
      g.arc(0, 0, SPRITE_R, 0, Math.PI * 2);
      g.fill();
    }
    this.sprites.set(key, surf);
    return surf;
  }

  draw(m: SceneModel, f: FrameValues): FrameReport {
    const ctx = this.ctx;
    const T = f.transitionT;
    if (this.pos.length !== m.n * 4) this.setScene(m);
    const pos = this.pos;
    const cx = this.cssW / 2;
    const cy = this.cssH / 2;
    const kC = Math.min(1, Math.max(0, f.dim / m.durColour));
    const kL = this.ease ? sampleLut(this.ease.values, CURVE.spring, f.dim / m.durLift) : 1;
    for (let i = 0; i < m.n; i++) {
      const v = m.evalNode(i, T, this.tmp);
      pos[i * 4] = v[0] + cx;
      pos[i * 4 + 1] = v[1] + cy;
      pos[i * 4 + 2] = v[2];
      pos[i * 4 + 3] = v[3];
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    ctx.lineCap = 'round';
    // Edges: quadratic curves with the same bow as the shader.
    let edges = 0;
    for (let k = 0; k < m.e; k++) {
      const s = m.edgeEnds[k * 2];
      const t = m.edgeEnds[k * 2 + 1];
      const o = k * EDGE_STYLE_FLOATS;
      const st = m.edgeState[k];
      const litFrom = m.edgeFrom[k * 2] / 255;
      const dimFrom = m.edgeFrom[k * 2 + 1] / 255;
      const lit = litFrom + ((st & EFLAG.lit ? 1 : 0) - litFrom) * kC;
      const dim = dimFrom + ((st & EFLAG.dim ? HOVER.dim : 1) - dimFrom) * kC;
      const base = (m.edgeStyle[o] + (HOVER.edge - m.edgeStyle[o]) * lit) * dim;
      const pal = (m.edgeStyle[o + 3] >> 4) & 15;
      const alpha = base * Math.min(pos[s * 4 + 3], pos[t * 4 + 3]) * (this.palette ? this.palette.rgba[pal * 4 + 3] : 1);
      if (alpha <= 0.001) continue;
      const ax = pos[s * 4];
      const ay = pos[s * 4 + 1];
      const bx = pos[t * 4];
      const by = pos[t * 4 + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const bow = m.edgeStyle[o + 2];
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = this.palette?.css[pal] ?? 'currentColor';
      ctx.lineWidth = m.edgeStyle[o + 1];
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo((ax + bx) / 2 - dy * bow, (ay + by) / 2 + dx * bow, bx, by);
      ctx.stroke();
      edges++;
    }
    // Nodes: sprites, scaled to each node's radius.
    let nodes = 0;
    for (let i = 0; i < m.n; i++) {
      const st = m.state[i];
      const aFrom = m.hoverFrom[i * 2] / 255;
      const sFrom = 1 + (HOVER.scale - 1) * (m.hoverFrom[i * 2 + 1] / 255);
      const alphaMul = aFrom + ((st & FLAG.dim ? HOVER.dim : 1) - aFrom) * kC;
      const lift = sFrom + ((st & FLAG.hover ? HOVER.scale : 1) - sFrom) * kL;
      const pal = m.palette[i];
      const a = pos[i * 4 + 3] * alphaMul * (this.palette ? this.palette.rgba[pal * 4 + 3] : 1);
      const r = m.radius[i] * pos[i * 4 + 2] * lift;
      if (a <= 0.002 || r <= 0) continue;
      const kind = m.kind[i];
      const spr = this.sprite(pal, kind, m.bits[i], (st & FLAG.recent) !== 0);
      const ext = r * SPRITE_PAD;
      ctx.globalAlpha = a;
      ctx.drawImage(spr.canvas, pos[i * 4] - ext, pos[i * 4 + 1] - ext, ext * 2, ext * 2);
      nodes++;
    }
    // W05-16: sprites over their nodes (the avatar atlas), frame 0: the fallback has no idle loop.
    const spr = m.sprites;
    if (spr) {
      const set = spr.set;
      for (let k = 0; k < spr.count; k++) {
        const i = spr.node[k];
        const st = m.state[i];
        const aFrom = m.hoverFrom[i * 2] / 255;
        const sFrom = 1 + (HOVER.scale - 1) * (m.hoverFrom[i * 2 + 1] / 255);
        const a = pos[i * 4 + 3] * (aFrom + ((st & FLAG.dim ? HOVER.dim : 1) - aFrom) * kC);
        const r = set.r * pos[i * 4 + 2] * (sFrom + ((st & FLAG.hover ? HOVER.scale : 1) - sFrom) * kL);
        if (a <= 0.002 || r <= 0) continue;
        ctx.globalAlpha = a;
        ctx.drawImage(set.image, spr.uv[k * 8] * set.width, spr.uv[k * 8 + 4] * set.height, set.du * set.width, set.dv * set.height, pos[i * 4] - r, pos[i * 4 + 1] - r, r * 2, r * 2);
        nodes++;
      }
    }
    // W07: growth ring bursts (FLAG burst), as the node shader draws them.
    for (let i = 0; i < m.n; i++) {
      if (!(m.state[i] & FLAG.burst)) continue;
      const [br, ba] = m.burstAt(i, T);
      if (ba <= 0.002) continue;
      const pal = m.palette[i];
      ctx.globalAlpha = ba * (this.palette ? this.palette.rgba[pal * 4 + 3] : 1);
      ctx.strokeStyle = this.palette?.css[pal] ?? 'currentColor';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(pos[i * 4], pos[i * 4 + 1], br, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    return { drawCalls: edges + nodes, instances: edges + nodes, uniformWrites: 0 };
  }

  destroy(): void {
    this.sprites.clear();
  }
}
