import type { ScreenPlacement } from '../engine';
import type { CanvasWindow, Rect, Size } from '../types';

export const isTerminal = (win: CanvasWindow) => win.kind === 'terminal_local' || win.kind === 'terminal_cloud';

/** Reflow panes at full text size. Scale only when a cell is smaller than its frame's minimum. */
export function stackPlacements(wins: readonly { id: string; min: Size }[], area: Rect): Map<string, ScreenPlacement> {
  const n = wins.length;
  if (!n || area.w <= 0 || area.h <= 0) return new Map();
  const cols = Math.min(n, Math.max(area.w >= 520 ? 2 : 1, Math.ceil(Math.sqrt(n * area.w / (1.6 * area.h)))));
  const rows = Math.ceil(n / cols);
  const gap = Math.min(12, area.w / (2 * cols), area.h / (2 * rows));
  const h = (area.h + gap) / rows - gap;
  return new Map(wins.map(({ id, min }, i) => {
    const row = Math.floor(i / cols);
    const w = (area.w + gap) / Math.min(cols, n - row * cols) - gap;
    const x = area.x + (i % cols) * (w + gap);
    const y = area.y + row * (h + gap);
    const scale = Math.min(1, w / min.w, h / min.h);
    return [id, { x, y, scale, size: { w: w / scale, h: h / scale } }];
  }));
}

/**
 * The Grid view's layout (C §3.11, C-60): every window on the plane in an
 * even grid in screen space, in reading order (y, then x, then id). Each
 * window keeps its own size and aspect, scaled down uniformly (never up) to
 * fit its cell, and centred in it. The column count is the one that draws
 * the windows largest overall; ties go to fewer empty cells, then fewer
 * columns. Pure: the stage hands the result to `engine.setScreenLayout`.
 */
export const GRID_GAP = 24;

export function gridPlacements(wins: readonly { id: string; rect: Rect }[], area: Rect, gap = GRID_GAP): Map<string, ScreenPlacement> {
  const out = new Map<string, ScreenPlacement>();
  const n = wins.length;
  if (!n || area.w <= 0 || area.h <= 0) return out;
  const ws = [...wins].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const scaleIn = (r: Rect, cw: number, ch: number) => Math.min(1, cw / Math.max(1, r.w), ch / Math.max(1, r.h));
  let best: { cols: number; rows: number; drawn: number; empty: number } | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (area.w - gap * (cols - 1)) / cols;
    const ch = (area.h - gap * (rows - 1)) / rows;
    if (cw <= 0 || ch <= 0) continue;
    let drawn = 0;
    for (const w of ws) {
      const s = scaleIn(w.rect, cw, ch);
      drawn += w.rect.w * w.rect.h * s * s;
    }
    const empty = rows * cols - n;
    if (!best || drawn > best.drawn * (1 + 1e-9) || (Math.abs(drawn - best.drawn) <= best.drawn * 1e-9 && empty < best.empty)) best = { cols, rows, drawn, empty };
  }
  const cols = best?.cols ?? Math.ceil(Math.sqrt(n));
  const rows = best?.rows ?? Math.ceil(n / cols);
  const cw = Math.max(1, (area.w - gap * (cols - 1)) / cols);
  const ch = Math.max(1, (area.h - gap * (rows - 1)) / rows);
  ws.forEach((w, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const s = scaleIn(w.rect, cw, ch);
    const x = area.x + c * (cw + gap) + (cw - w.rect.w * s) / 2;
    const y = area.y + r * (ch + gap) + (ch - w.rect.h * s) / 2;
    out.set(w.id, { x: Math.round(x), y: Math.round(y), scale: s });
  });
  return out;
}
