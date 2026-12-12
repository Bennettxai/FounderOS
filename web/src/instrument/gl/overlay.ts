/**
 * The Instrument's type and plates (L-B-2 stands in), painted with Canvas 2D
 * over the GL canvas, and by the 2D fallback. Text never moves on its own: it
 * repaints only when a scene's type, the camera or the size changes.
 */
import type { TextItem } from '../scene/build';
import type { InstrumentColours } from '../tokens';
import type { View } from './renderer';

export function paintOverlay(ctx: CanvasRenderingContext2D, state: { key: string }, views: View[], t: number, c: InstrumentColours, dpr: number, cssW: number, cssH: number): boolean {
  // Text never moves on its own: repaint only when what is drawn changes (scenes with no type don't count).
  const key = `${cssW}x${cssH}@${dpr}|${views
    .filter((v) => v.scene.texts.length)
    .map((v) => `${v.scene.textVersion(t)}:${v.rect.x},${v.rect.y},${v.camera.scale},${v.camera.cx},${v.camera.cy}`)
    .join('|')}`;
  if (key === state.key) return false;
  state.key = key;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  for (const v of views) {
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.beginPath();
    ctx.rect(v.rect.x, v.rect.y, v.rect.w, v.rect.h);
    ctx.clip();
    const cam = v.camera;
    const ox = v.rect.x + v.rect.w / 2 - cam.cx * cam.scale;
    const oy = v.rect.y + v.rect.h / 2 - cam.cy * cam.scale;
    for (const item of v.scene.texts) {
      if (v.magnify && item.space !== 'screen') {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.scale(cam.scale, cam.scale);
        drawText(ctx, item, 1, 0, 0, v.time ?? t, cam.scale, c, dpr);
        ctx.restore();
      } else drawText(ctx, item, cam.scale, ox, oy, v.time ?? t, 1, c, dpr);
    }
    ctx.restore();
  }
  return true;
}

function drawText(ctx: CanvasRenderingContext2D, it: TextItem, scale: number, ox: number, oy: number, t: number, mag: number, c: InstrumentColours, dprIn: number): void {
  const self = { dpr: dprIn };
  const alpha = it.alpha * (it.appear !== undefined ? Math.min(1, Math.max(0, (t - it.appear) / 120)) : 1);
  if (alpha <= 0.002) return;
  const screen = it.space === 'screen';
  const x = screen ? it.x : ox + it.x * scale;
  const y = screen ? it.y : oy + it.y * scale;
  const size = it.scaleWithView ? it.size * scale : it.size;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (it.kind === 'backdrop') {
    // A flat ground patch behind a caption, so type never sits on a creature.
    ctx.fillStyle = c.css['--in-ground'];
    ctx.fillRect(x, y, it.w ?? 0, it.h ?? 0);
    ctx.restore();
    return;
  }
  if (it.kind === 'plate') {
    // A 1 px ink-56 outline on the ground (L-B-2 stands in): no frost, radius 0.
    const px = 1 / self.dpr / mag;
    ctx.fillStyle = c.css['--in-ground'];
    ctx.fillRect(x, y, it.w ?? 0, it.h ?? 0);
    ctx.strokeStyle = c.css['--in-ink-56'];
    ctx.lineWidth = px;
    if (mag === 1)
      ctx.strokeRect(
        Math.round(x * self.dpr) / self.dpr + px / 2,
        Math.round(y * self.dpr) / self.dpr + px / 2,
        Math.round((it.w ?? 0) * self.dpr) / self.dpr - px,
        Math.round((it.h ?? 0) * self.dpr) / self.dpr - px,
      );
    else ctx.strokeRect(x + px / 2, y + px / 2, (it.w ?? 0) - px, (it.h ?? 0) - px);
    ctx.restore();
    return;
  }
  const family = it.font === 'display' ? c.display : c.mono;
  ctx.font = `${it.weight ?? 400} ${size}px ${family}`;
  (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = it.track ? `${(it.track * size).toFixed(2)}px` : '0px';
  (ctx as CanvasRenderingContext2D & { fontVariantNumeric?: string }).fontVariantNumeric = 'tabular-nums';
  ctx.textAlign = it.align ?? 'left';
  ctx.textBaseline = it.baseline ?? 'alphabetic';
  const colour = it.colour.startsWith('dept:') ? c.deptCss[Number(it.colour.slice(5))] : c.css[it.colour];
  if (it.rotate) {
    ctx.translate(x, y);
    ctx.rotate(it.rotate);
  }
  const dx = it.rotate ? 0 : x;
  const dy = it.rotate ? 0 : y;
  if (it.outline) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1 / self.dpr / mag;
    ctx.strokeText(it.text, dx, dy);
  } else {
    ctx.fillStyle = colour;
    ctx.fillText(it.text, dx, dy);
  }
  ctx.restore();
}
