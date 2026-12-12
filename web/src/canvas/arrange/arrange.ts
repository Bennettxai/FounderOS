import type { Purpose, Rect, Size, WindowKind } from '../types';
import { inflate, overlaps, union } from './geometry';

/**
 * Smart arrange (C §3.4, C-17). Every arrange is
 * `(windows, target, obstacles) -> rects`, pure and deterministic, and the
 * engine commits the result as one op batch (one undo step).
 *
 * - Arrange all: grouped by purpose left to right (talk, build, make, see),
 *   each group shelf-packed in reading order (y, then x); eight shelf
 *   widths are tried and the one whose bounding box is closest to the
 *   target's aspect wins. Gap 24.
 * - Tile: rows and columns chosen for the fewest empty cells, then the
 *   least aspect error; each window takes its cell, clamped to its kind's
 *   min and max, centred.
 * - Cascade: 32-unit steps from the target's top left, in z order.
 *
 * For all three: locked windows stay put and are obstacles; minimized and
 * closed windows aren't passed in; no two results overlap (nor touch an
 * obstacle, with the gap kept); the same input always gives the same output.
 */
export const GAP = 24;
export const CASCADE_STEP = 32;
export const SHELF_TRIES = 8;

export type ArrangeWindow = { id: string; kind: WindowKind; rect: Rect; z: string; min: Size; max: Size; purpose?: Purpose };

/** K2 purpose; kinds without one (none in 2.2) count as `see`. */
export const PURPOSE_ORDER: Purpose[] = ['talk', 'build', 'make', 'see'];
const DEFAULT_PURPOSE: Partial<Record<WindowKind, Purpose>> = {
  agent_chat: 'talk',
  conductor: 'talk',
  whatsapp: 'talk',
  terminal_local: 'build',
  terminal_cloud: 'build',
  browser_embed: 'build',
  browser_local: 'build',
  browser_cloud: 'build',
  computer: 'build',
  video: 'make',
  canvas_board: 'make',
  notes: 'make',
};
export const purposeOf = (w: Pick<ArrangeWindow, 'kind' | 'purpose'>): Purpose => w.purpose ?? DEFAULT_PURPOSE[w.kind] ?? 'see';

const byReading = (a: ArrangeWindow, b: ArrangeWindow) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byZ = (a: ArrangeWindow, b: ArrangeWindow) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Shelf-pack sizes in order inside `width`, from (0, 0). A window wider than the shelf gets one to itself. */
function shelf(items: readonly ArrangeWindow[], width: number): Map<string, Rect> {
  const out = new Map<string, Rect>();
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const w of items) {
    if (x > 0 && x + Math.round(w.rect.w) > width) {
      x = 0;
      y += rowH + GAP;
      rowH = 0;
    }
    const ww = Math.round(w.rect.w);
    const hh = Math.round(w.rect.h);
    out.set(w.id, { x, y, w: ww, h: hh });
    x += ww + GAP;
    rowH = Math.max(rowH, hh);
  }
  return out;
}

/**
 * Move a laid-out block (rects relative to one origin) right, then down, until
 * no rect overlaps an obstacle grown by the gap. Monotone, so it ends.
 */
function clearObstacles(rects: Map<string, Rect>, obstacles: readonly Rect[]): Map<string, Rect> {
  if (!obstacles.length) return rects;
  const grown = obstacles.map((o) => inflate(o, GAP));
  let dx = 0;
  // Each pass moves the block at least past one (rect, obstacle) pair, so it ends within rects x obstacles passes.
  for (let guard = 0; guard <= (obstacles.length + 1) * (rects.size + 1); guard++) {
    let need = 0;
    for (const r of rects.values()) {
      const s = { ...r, x: r.x + dx };
      for (const g of grown) if (overlaps(s, g)) need = Math.max(need, g.x + g.w - s.x);
    }
    if (need <= 0) break;
    dx += Math.ceil(need);
  }
  if (dx === 0) return rects;
  return new Map([...rects].map(([id, r]) => [id, { ...r, x: r.x + dx }]));
}

const roundRect = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) });

/** Arrange all, by purpose (Shift A, the zoom pill's Arrange). */
export function arrangeAll(windows: readonly ArrangeWindow[], target: Rect, obstacles: readonly Rect[] = []): Map<string, Rect> {
  if (!windows.length) return new Map();
  const groups = PURPOSE_ORDER.map((p) => windows.filter((w) => purposeOf(w) === p).sort(byReading)).filter((g) => g.length);
  const widest = Math.max(...windows.map((w) => w.rect.w));
  const total = windows.reduce((s, w) => s + w.rect.w + GAP, 0);
  const aspect = target.w / Math.max(1, target.h);
  let best: { rects: Map<string, Rect>; err: number } | null = null;
  for (let i = 0; i < SHELF_TRIES; i++) {
    // Shelf widths from the widest window to all of a group in one row, spread geometrically.
    const f = i / (SHELF_TRIES - 1);
    const width = widest * Math.pow(Math.max(1, total / widest), f);
    const rects = new Map<string, Rect>();
    let gx = 0;
    for (const g of groups) {
      const packed = shelf(g, width);
      const box = union(packed.values())!;
      for (const [id, r] of packed) rects.set(id, { ...r, x: r.x + gx });
      gx += box.w + GAP;
    }
    const box = union(rects.values())!;
    const err = Math.abs(Math.log(box.w / Math.max(1, box.h)) - Math.log(aspect));
    if (!best || err < best.err - 1e-9) best = { rects, err };
  }
  return place(best!.rects, target, obstacles);
}

/** Centre a block on the target's middle (or its top left when it's bigger), clear obstacles, round. */
function place(rel: Map<string, Rect>, target: Rect, obstacles: readonly Rect[]): Map<string, Rect> {
  const box = union(rel.values())!;
  // Integer offsets on integer layouts, so the gaps stay exactly 24.
  const ox = Math.round(target.x + Math.max(0, (target.w - box.w) / 2) - box.x);
  const oy = Math.round(target.y + Math.max(0, (target.h - box.h) / 2) - box.y);
  const moved = new Map([...rel].map(([id, r]) => [id, { ...r, x: r.x + ox, y: r.y + oy }]));
  return clearObstacles(moved, obstacles);
}

/** Tile the windows in a grid filling the target. */
export function tile(windows: readonly ArrangeWindow[], target: Rect, obstacles: readonly Rect[] = []): Map<string, Rect> {
  const n = windows.length;
  if (!n) return new Map();
  const ws = [...windows].sort(byReading);
  const meanAspect = ws.reduce((s, w) => s + w.rect.w / w.rect.h, 0) / n;
  let best: { rows: number; cols: number; empty: number; err: number } | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const empty = rows * cols - n;
    const cell = { w: (target.w - GAP * (cols - 1)) / cols, h: (target.h - GAP * (rows - 1)) / rows };
    const err = Math.abs(Math.log(Math.max(1e-6, cell.w) / Math.max(1e-6, cell.h)) - Math.log(meanAspect));
    if (!best || empty < best.empty || (empty === best.empty && err < best.err - 1e-9)) best = { rows, cols, empty, err };
  }
  const { rows, cols } = best!;
  // A cell is never smaller than the largest minimum, so a clamped window always fits its cell.
  const minW = Math.max(...ws.map((w) => w.min.w));
  const minH = Math.max(...ws.map((w) => w.min.h));
  const cw = Math.floor(Math.max(minW, (target.w - GAP * (cols - 1)) / cols));
  const ch = Math.floor(Math.max(minH, (target.h - GAP * (rows - 1)) / rows));
  const rel = new Map<string, Rect>();
  ws.forEach((w, i) => {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const width = Math.floor(Math.min(w.max.w, Math.max(w.min.w, cw)));
    const height = Math.floor(Math.min(w.max.h, Math.max(w.min.h, ch)));
    rel.set(w.id, { x: c * (cw + GAP) + Math.floor((cw - width) / 2), y: r * (ch + GAP) + Math.floor((ch - height) / 2), w: width, h: height });
  });
  const grid = { x: 0, y: 0, w: cols * cw + GAP * (cols - 1), h: rows * ch + GAP * (rows - 1) };
  // Place the whole grid at the target's top left (centred when smaller), then clear obstacles.
  const ox = Math.round(target.x + Math.max(0, (target.w - grid.w) / 2));
  const oy = Math.round(target.y + Math.max(0, (target.h - grid.h) / 2));
  const moved = new Map([...rel].map(([id, r]) => [id, { ...r, x: r.x + ox, y: r.y + oy }]));
  return clearObstacles(moved, obstacles);
}

/** Cascade from the target's top left, 32 units a step, in z order. */
export function cascade(windows: readonly ArrangeWindow[], target: Rect, obstacles: readonly Rect[] = []): Map<string, Rect> {
  const ws = [...windows].sort(byZ);
  const rel = new Map<string, Rect>();
  ws.forEach((w, i) => rel.set(w.id, roundRect({ x: target.x + i * CASCADE_STEP, y: target.y + i * CASCADE_STEP, w: w.rect.w, h: w.rect.h })));
  return clearObstacles(rel, obstacles);
}
