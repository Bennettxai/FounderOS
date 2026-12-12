/**
 * The Instrument's Canvas 2D fallback (B-13): the same views and scenes as the
 * WebGL2 renderer, drawn with a 2D context when WebGL2 is missing or its
 * context is lost. Shapes and strokes keep their 1 device px lines and state
 * fills; creatures draw as their still pose (flat body in its family colour,
 * the state's eyes and ring) until B-creatures' atlas lands (B-47), which
 * this then draws instead. No animation runs here: the fallback is a still.
 */
import { CREATURE_FLOATS } from '../../creatures/glsl';
import { AGENT_STATES, EYE, RIG, RING, type AgentState } from '../../creatures/rig';
import { linearToSrgb, type Rgb } from '../../creatures/palette';
import type { InstrumentColours } from '../tokens';
import { paintOverlay } from './overlay';
import type { FrameStats, View } from './renderer';
import { LINE_FLOATS, SHAPE_FLOATS } from './shaders';

/** A token's resolved channels back to a CSS colour for the 2D context (never a literal: every value came from a token). */
const css = (c: ArrayLike<number>, a = 1) => `color(srgb ${c[0].toFixed(4)} ${c[1].toFixed(4)} ${c[2].toFixed(4)} / ${a.toFixed(3)})`;
const TAU = Math.PI * 2;

export class InstrumentCanvas2D {
  readonly kind = '2d' as const;
  readonly canvas: HTMLCanvasElement;
  readonly overlay: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private octx: CanvasRenderingContext2D;
  private overlayState = { key: '' };
  colours: InstrumentColours;
  cssW = 0;
  cssH = 0;
  dpr = 1;
  last: FrameStats = { drawCalls: 0, instances: 0, uniformWrites: 0, uploads: 0 };
  readonly gpuMs: number[] = [];

  constructor(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement, colours: InstrumentColours) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.colours = colours;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    this.octx = overlay.getContext('2d')!;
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

  render(views: View[], t: number): FrameStats {
    const ctx = this.ctx;
    this.last = { drawCalls: 0, instances: 0, uniformWrites: 0, uploads: 0 };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.colours.css['--in-ground'];
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    for (const v of views) this.drawView(v, v.time ?? t);
    paintOverlay(this.octx, this.overlayState, views, t, this.colours, this.dpr, this.cssW, this.cssH);
    return this.last;
  }

  private drawView(v: View, t: number): void {
    const ctx = this.ctx;
    const dpr = this.dpr;
    const { x, y, w, h } = v.rect;
    const cam = v.camera;
    const tx = x + w / 2 - cam.cx * cam.scale;
    const ty = y + h / 2 - cam.cy * cam.scale;
    const toDev = (wx: number, wy: number, screen: boolean): [number, number] => (screen ? [wx * dpr, wy * dpr] : [(wx * cam.scale + tx) * dpr, (wy * cam.scale + ty) * dpr]);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x * dpr, y * dpr, w * dpr, h * dpr);
    ctx.clip();

    // Strokes: width in device px, drawn-on segments cut at their progress.
    const L = v.scene.lines.data();
    for (let i = 0; i < L.length; i += LINE_FLOATS) {
      const [x0, y0] = toDev(L[i], L[i + 1], L[i + 9] > 0.5);
      const [x1, y1] = toDev(L[i + 2], L[i + 3], L[i + 9] > 0.5);
      const dur = L[i + 11];
      const frac = dur > 0 ? Math.min(1, Math.max(0, (t - L[i + 10]) / dur)) : 1;
      if (frac <= 0) continue;
      ctx.strokeStyle = css([L[i + 4], L[i + 5], L[i + 6]], L[i + 7]);
      ctx.lineWidth = L[i + 8];
      ctx.beginPath();
      // Odd widths on pixel centres, even widths on pixel edges (as the GL program snaps).
      const off = Math.round(L[i + 8]) % 2 ? 0.5 : 0;
      let ax = x0;
      let ay = y0;
      let bx = x1;
      let by = y1;
      if (Math.abs(ay - by) < 0.01) ay = by = Math.floor(ay) + off;
      if (Math.abs(ax - bx) < 0.01) ax = bx = Math.floor(ax) + off;
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax + (bx - ax) * frac, ay + (by - ay) * frac);
      ctx.stroke();
    }
    this.last.drawCalls++;
    this.last.instances += L.length / LINE_FLOATS;

    // Shapes (§4.3).
    const S = v.scene.shapes.data();
    for (let i = 0; i < S.length; i += SHAPE_FLOATS) {
      const appear = S[i + 11] > -1e8 ? Math.min(1, Math.max(0, (t - S[i + 11]) / 120)) : 1;
      const alpha = S[i + 3] * appear;
      if (alpha <= 0) continue;
      const [cx, cy] = toDev(S[i], S[i + 1], false);
      const R = S[i + 2] * (v.nodeScale ?? 1) * dpr;
      const col = [S[i + 4], S[i + 5], S[i + 6]];
      const type = Math.round(S[i + 8]);
      const state = Math.round(S[i + 9]);
      const path = shapePath(type, Math.floor(cx) + 0.5, Math.floor(cy) + 0.5, R - 0.5);
      ctx.lineWidth = 1;
      ctx.strokeStyle = css(col, S[i + 7] * alpha);
      if (state === 2) {
        ctx.fillStyle = css(col, S[i + 7] * alpha);
        ctx.fill(path);
      } else if (state === 4) {
        ctx.setLineDash([2, 2]);
        ctx.stroke(path);
        ctx.setLineDash([]);
      } else {
        ctx.stroke(path);
        if (state === 3) {
          // The notch: a 60 degree gap at 12 o'clock in the signal colour.
          ctx.strokeStyle = this.colours.css['--in-signal'];
          ctx.beginPath();
          ctx.arc(cx, cy, R - 0.5, -Math.PI / 2 - Math.PI / 6, -Math.PI / 2 + Math.PI / 6);
          ctx.stroke();
        } else if (state === 1) {
          const p = S[i + 10];
          ctx.fillStyle = css(col, S[i + 7] * alpha);
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          const start = -Math.PI / 2 + (p >= 0 ? 0 : Math.PI / 4);
          ctx.arc(cx, cy, Math.max(0, R - 2), start, start + (p >= 0 ? Math.max(0.03, p) * TAU : Math.PI / 2));
          ctx.fill();
        }
      }
    }
    this.last.drawCalls++;
    this.last.instances += S.length / SHAPE_FLOATS;

    // Creatures: their still pose.
    const C = v.scene.creatures.data();
    for (let i = 0; i < C.length; i += CREATURE_FLOATS) {
      const alpha = C[i + 3];
      if (alpha <= 0) continue;
      const [cx, cy] = toDev(C[i], C[i + 1], false);
      const r = C[i + 2] * cam.scale * dpr;
      const body = linearToSrgb([C[i + 4], C[i + 5], C[i + 6]] as Rgb);
      const state = AGENT_STATES[Math.round(C[i + 12])] ?? 'idle';
      drawCreature2d(ctx, cx, cy, r, body, state, C[i + 7] > 0.5, alpha, this.colours);
    }
    this.last.drawCalls++;
    this.last.instances += C.length / CREATURE_FLOATS;
    ctx.restore();
  }

  measure(text: string, size: number, font: 'mono' | 'display' = 'mono', track = 0): number {
    const ctx = this.octx;
    ctx.save();
    ctx.font = `400 ${size}px ${font === 'display' ? this.colours.display : this.colours.mono}`;
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = track ? `${(track * size).toFixed(2)}px` : '0px';
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  }

  pollTimers(): void {}
  dispose(): void {}
}

function shapePath(type: number, x: number, y: number, R: number): Path2D {
  const p = new Path2D();
  if (type === 0) p.arc(x, y, R, 0, TAU);
  else if (type === 1) {
    p.moveTo(x, y - R);
    p.lineTo(x + R, y);
    p.lineTo(x, y + R);
    p.lineTo(x - R, y);
    p.closePath();
  } else if (type === 2) p.rect(x - R, y - R, R * 2, R * 2);
  else {
    for (let k = 0; k < 6; k++) {
      const a = (k * TAU) / 6;
      const px = x + R * Math.sin(a);
      const py = y - R * Math.cos(a);
      if (k) p.lineTo(px, py);
      else p.moveTo(px, py);
    }
    p.closePath();
  }
  return p;
}

/** One creature's still pose in 2D: body, the state's eyes, the ring (§6.4). */
export function drawCreature2d(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, body: Rgb, state: AgentState, conductor: boolean, alpha: number, c: InstrumentColours): void {
  const rig = RIG[state];
  ctx.save();
  ctx.globalAlpha = alpha;
  if (r < 3) {
    ctx.strokeStyle = css(body);
    ctx.lineWidth = 1;
    ctx.stroke(shapePath(1, x, y, 3));
    ctx.restore();
    return;
  }
  // The ring under the body.
  const ink = { ink24: c.css['--in-ink-24'], ink56: c.css['--in-ink-56'], ink100: c.css['--in-ink-100'], signal: c.css['--in-signal'], alert: c.css['--in-alert'] }[rig.ring.ink];
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.ellipse(x, y - (conductor ? RING.conductorCy : RING.cy) * r, RING.rx * r, Math.max(1, RING.ry * r), 0, 0, TAU);
  if (rig.ring.fill === 'solid') ctx.fill();
  else {
    if (rig.ring.fill === 'dashed') ctx.setLineDash([4, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.fillStyle = css(body);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  if (r >= 6) {
    ctx.strokeStyle = c.css['--in-ground'];
    ctx.fillStyle = c.css['--in-ground'];
    ctx.lineWidth = Math.max(1, EYE.stroke * 2 * r);
    ctx.lineCap = 'round';
    for (const s of [-1, 1]) {
      const ex = x + Math.sin(s * EYE.yaw) * r;
      const ey = y - Math.sin(EYE.pitch + rig.eyes.lift) * r;
      const hw = EYE.halfWidth * r;
      if (rig.eyes.open > 0.5) {
        ctx.beginPath();
        ctx.arc(ex, ey, EYE.dot * r, 0, TAU);
        ctx.fill();
        continue;
      }
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(-s * rig.eyes.tilt);
      ctx.beginPath();
      ctx.moveTo(-hw, 0);
      ctx.quadraticCurveTo(0, -2 * rig.eyes.k * hw, hw, 0);
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}
