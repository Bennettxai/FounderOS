import type { Rect } from '../types';
import { type Item, SpatialHash } from './hash';

/**
 * Snapping (C §3.3, C-16). Pure functions over world rects.
 *
 * - Candidates: the left, right, top and bottom edges and both centres of
 *   every other visible window; the viewport edges; the grid.
 * - Threshold: 8 screen px, so `8 / zoom` world units.
 * - Priority, per axis: window edges, then window centres, then the
 *   viewport edges, then equal gaps, then the grid. Inside a tier the
 *   nearest wins; equal distances go to the lower window id.
 * - Equal gaps: when the moving window lines up in a row (or column) with
 *   two or more windows, it snaps to the gap they already share, or to the
 *   middle between two neighbours; both gaps show a measured guide.
 * - Resize snaps only the edges being dragged (edges, viewport, grid).
 * - Candidates come from a spatial hash (512-unit cells), the 50 nearest.
 */
export const SNAP_PX = 8;
export const NEAREST = 50;

export type GuideKind = 'edge' | 'centre' | 'viewport' | 'gap' | 'grid';
/** axis 'x': a vertical line at x = at, from y = from to y = to (world units). 'y': horizontal. A gap guide measures `from`..`to` along its axis at `at` across. */
export type Guide = { axis: 'x' | 'y'; at: number; from: number; to: number; kind: GuideKind; size?: number };

export type SnapContext = {
  /** The windows that aren't moving: a hash (built once per gesture) or a list. */
  others: SpatialHash | readonly Item[];
  zoom: number;
  /** The visible world rect. */
  viewport?: Rect | null;
  /** Grid size in world units (8 to 64), or null for no grid. */
  grid?: number | null;
  /** Screen px (default 8). */
  threshold?: number;
};

export type SnapResult = { rect: Rect; guides: Guide[]; x: GuideKind | null; y: GuideKind | null };

const TIER: Record<GuideKind, number> = { edge: 0, centre: 1, viewport: 2, gap: 3, grid: 4 };

type Cand = { delta: number; kind: GuideKind; id: string; guides: (r: Rect) => Guide[] };

function better(a: Cand, b: Cand | null): boolean {
  if (!b) return true;
  if (TIER[a.kind] !== TIER[b.kind]) return TIER[a.kind] < TIER[b.kind];
  const da = Math.abs(a.delta);
  const db = Math.abs(b.delta);
  if (Math.abs(da - db) > 1e-9) return da < db;
  return a.id < b.id;
}

const hashOf = (o: SnapContext['others']): SpatialHash => (o instanceof SpatialHash ? o : new SpatialHash(o));

type Axis = {
  lo: (r: Rect) => number;
  size: (r: Rect) => number;
  crossLo: (r: Rect) => number;
  crossSize: (r: Rect) => number;
  axis: 'x' | 'y';
};
const X: Axis = { lo: (r) => r.x, size: (r) => r.w, crossLo: (r) => r.y, crossSize: (r) => r.h, axis: 'x' };
const Y: Axis = { lo: (r) => r.y, size: (r) => r.h, crossLo: (r) => r.x, crossSize: (r) => r.w, axis: 'y' };

/** A line guide along `ax` at `at`, spanning the cross extent of the rects. */
function line(ax: Axis, at: number, kind: GuideKind, ...rs: Rect[]): Guide {
  const from = Math.min(...rs.map(ax.crossLo));
  const to = Math.max(...rs.map((r) => ax.crossLo(r) + ax.crossSize(r)));
  return { axis: ax.axis, at, from, to, kind };
}

/** A measured gap along `ax` between a and b (a before b), drawn at the middle of their shared cross span. */
function gapGuide(ax: Axis, a: Rect, b: Rect, moving: Rect): Guide {
  const lo = Math.max(ax.crossLo(a), ax.crossLo(b), ax.crossLo(moving));
  const hi = Math.min(ax.crossLo(a) + ax.crossSize(a), ax.crossLo(b) + ax.crossSize(b), ax.crossLo(moving) + ax.crossSize(moving));
  const at = hi > lo ? (lo + hi) / 2 : (ax.crossLo(a) + ax.crossLo(b) + ax.crossSize(a) / 2 + ax.crossSize(b) / 2) / 2;
  const from = ax.lo(a) + ax.size(a);
  return { axis: ax.axis === 'x' ? 'y' : 'x', at, from, to: ax.lo(b), kind: 'gap', size: Math.round(ax.lo(b) - from) };
}

const overlapCross = (ax: Axis, a: Rect, b: Rect) => ax.crossLo(a) < ax.crossLo(b) + ax.crossSize(b) && ax.crossLo(b) < ax.crossLo(a) + ax.crossSize(a);

/** The best snap along one axis for a moving rect. */
function moveAxis(ax: Axis, r: Rect, near: Item[], ctx: SnapContext, thr: number): Cand | null {
  let best: Cand | null = null;
  const lo = ax.lo(r);
  const hi = lo + ax.size(r);
  const mid = lo + ax.size(r) / 2;
  const consider = (c: Cand) => {
    if (Math.abs(c.delta) <= thr && better(c, best)) best = c;
  };
  // Candidates are made only when they are inside the threshold: most aren't, and this runs every frame.
  const edge = (o: Item, theirs: number, mine: number) => {
    const d = theirs - mine;
    if (d <= thr && d >= -thr) consider({ delta: d, kind: 'edge', id: o.id, guides: (s) => [line(ax, theirs, 'edge', s, o.rect)] });
  };
  for (const o of near) {
    const olo = ax.lo(o.rect);
    const ohi = olo + ax.size(o.rect);
    const omid = olo + ax.size(o.rect) / 2;
    edge(o, olo, lo);
    edge(o, ohi, lo);
    edge(o, olo, hi);
    edge(o, ohi, hi);
    const dm = omid - mid;
    if (dm <= thr && dm >= -thr) consider({ delta: dm, kind: 'centre', id: o.id, guides: (s) => [line(ax, omid, 'centre', s, o.rect)] });
  }
  const vp = ctx.viewport;
  if (vp) {
    const vlo = ax.lo(vp);
    const vhi = vlo + ax.size(vp);
    consider({ delta: vlo - lo, kind: 'viewport', id: '', guides: () => [line(ax, vlo, 'viewport', vp)] });
    consider({ delta: vhi - hi, kind: 'viewport', id: '', guides: () => [line(ax, vhi, 'viewport', vp)] });
  }
  // Equal gaps: the nearest neighbours before and after in the same row (for x) or column (for y). Single passes, no sorts.
  const end = (o: Item) => ax.lo(o.rect) + ax.size(o.rect);
  /** The later of two items by `key` (ties: the lower id), for the neighbour searches below. */
  const pickMax = (a: Item | undefined, b: Item, key: (o: Item) => number) => (!a || key(b) > key(a) || (key(b) === key(a) && b.id < a.id) ? b : a);
  let a1: Item | undefined;
  let b1: Item | undefined;
  for (const o of near) {
    if (!overlapCross(ax, o.rect, r)) continue;
    if (end(o) <= lo + thr) a1 = pickMax(a1, o, end);
    if (ax.lo(o.rect) >= hi - thr) b1 = pickMax(b1, o, (x) => -ax.lo(x.rect));
  }
  const row = near;
  if (a1) {
    // The window before a1, in a1's row: the gap they share.
    let a2: Item | undefined;
    for (const o of row) if (o !== a1 && overlapCross(ax, o.rect, r) && end(o) <= ax.lo(a1.rect) && overlapCross(ax, o.rect, a1.rect)) a2 = pickMax(a2, o, end);
    if (a2) {
      const g = ax.lo(a1.rect) - (ax.lo(a2.rect) + ax.size(a2.rect));
      const target = ax.lo(a1.rect) + ax.size(a1.rect) + g;
      if (g > 0) consider({ delta: target - lo, kind: 'gap', id: a1.id, guides: (s) => [gapGuide(ax, a2.rect, a1.rect, s), gapGuide(ax, a1.rect, s, s)] });
    }
  }
  if (b1) {
    let b2: Item | undefined;
    for (const o of row) if (o !== b1 && overlapCross(ax, o.rect, r) && ax.lo(o.rect) >= end(b1) && overlapCross(ax, o.rect, b1.rect)) b2 = pickMax(b2, o, (x) => -ax.lo(x.rect));
    if (b2) {
      const g = ax.lo(b2.rect) - (ax.lo(b1.rect) + ax.size(b1.rect));
      const target = ax.lo(b1.rect) - g - ax.size(r);
      if (g > 0) consider({ delta: target - lo, kind: 'gap', id: b1.id, guides: (s) => [gapGuide(ax, s, b1.rect, s), gapGuide(ax, b1.rect, b2.rect, s)] });
    }
  }
  if (a1 && b1) {
    const space = ax.lo(b1.rect) - (ax.lo(a1.rect) + ax.size(a1.rect)) - ax.size(r);
    if (space > 0) {
      const target = ax.lo(a1.rect) + ax.size(a1.rect) + space / 2;
      consider({ delta: target - lo, kind: 'gap', id: a1.id < b1.id ? a1.id : b1.id, guides: (s) => [gapGuide(ax, a1.rect, s, s), gapGuide(ax, s, b1.rect, s)] });
    }
  }
  if (ctx.grid) {
    const g = ctx.grid;
    consider({ delta: Math.round(lo / g) * g - lo, kind: 'grid', id: '', guides: () => [] });
  }
  return best;
}

/** Snap a moving rect (C-16). */
export function snapMove(rect: Rect, ctx: SnapContext): SnapResult {
  const thr = (ctx.threshold ?? SNAP_PX) / ctx.zoom;
  const hash = hashOf(ctx.others);
  const near = hash.near(rect, thr, NEAREST);
  const cx = moveAxis(X, rect, near, ctx, thr);
  const cy = moveAxis(Y, rect, near, ctx, thr);
  const out = { ...rect, x: rect.x + (cx?.delta ?? 0), y: rect.y + (cy?.delta ?? 0) };
  return { rect: out, guides: [...(cx?.guides(out) ?? []), ...(cy?.guides(out) ?? [])], x: cx?.kind ?? null, y: cy?.kind ?? null };
}

export type Edges = { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean };

/** One dragged edge's best snap: window edges, viewport edges, the grid. */
function edgeSnap(ax: Axis, at: number, r: Rect, near: Item[], ctx: SnapContext, thr: number): Cand | null {
  let best: Cand | null = null;
  const consider = (c: Cand) => {
    if (Math.abs(c.delta) <= thr && better(c, best)) best = c;
  };
  for (const o of near) {
    const olo = ax.lo(o.rect);
    const ohi = olo + ax.size(o.rect);
    for (const theirs of [olo, ohi]) consider({ delta: theirs - at, kind: 'edge', id: o.id, guides: (s) => [line(ax, theirs, 'edge', s, o.rect)] });
  }
  if (ctx.viewport) {
    const vlo = ax.lo(ctx.viewport);
    const vhi = vlo + ax.size(ctx.viewport);
    for (const v of [vlo, vhi]) consider({ delta: v - at, kind: 'viewport', id: '', guides: () => [line(ax, v, 'viewport', ctx.viewport!)] });
  }
  if (ctx.grid) consider({ delta: Math.round(at / ctx.grid) * ctx.grid - at, kind: 'grid', id: '', guides: () => [] });
  void r;
  return best;
}

/** Snap the dragged edges of a resizing rect. Edges not dragged stay where they are. */
export function snapResize(rect: Rect, edges: Edges, ctx: SnapContext): SnapResult {
  const thr = (ctx.threshold ?? SNAP_PX) / ctx.zoom;
  const near = hashOf(ctx.others).near(rect, thr, NEAREST);
  let { x, y, w, h } = rect;
  const guides: ((s: Rect) => Guide[])[] = [];
  let kx: GuideKind | null = null;
  let ky: GuideKind | null = null;
  if (edges.left || edges.right) {
    const c = edgeSnap(X, edges.left ? x : x + w, rect, near, ctx, thr);
    if (c) {
      if (edges.left) {
        x += c.delta;
        w -= c.delta;
      } else w += c.delta;
      guides.push(c.guides);
      kx = c.kind;
    }
  }
  if (edges.top || edges.bottom) {
    const c = edgeSnap(Y, edges.top ? y : y + h, rect, near, ctx, thr);
    if (c) {
      if (edges.top) {
        y += c.delta;
        h -= c.delta;
      } else h += c.delta;
      guides.push(c.guides);
      ky = c.kind;
    }
  }
  const out = { x, y, w, h };
  return { rect: out, guides: guides.flatMap((g) => g(out)), x: kx, y: ky };
}
