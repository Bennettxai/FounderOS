import type { Level } from '../kinds/contract';
import type { CanvasWindow, LiveCost, Rect } from '../types';
import type { LiveBudgets } from './budgets';

/**
 * The level-of-detail controller (C §3.7, C-30). Pure:
 * `assignLod(windows, camera, viewport, focusedId, budgets, ctx)` gives every
 * window a level.
 *
 * | level  | when |
 * |--------|------|
 * | hot    | focused, or on screen at zoom >= 0.6 and inside its budget |
 * | warm   | on screen at zoom 0.3 to 0.6, or over the hot budget |
 * | cold   | off screen, zoom < 0.3, under 64x64 screen px, minimized or closed |
 * | frozen | an iframe past the mount cap |
 *
 * - Hysteresis: hot is left below 0.55 and warm below 0.27.
 * - Promotions wait until the camera has been still for 150 ms
 *   (`ctx.promote`); demotions are immediate. A window that can't be
 *   promoted yet never takes a budget slot, so no budget is ever exceeded.
 * - Priority inside a budget: focused, then selected, then the larger
 *   on-screen area, then most recently used, then id.
 * - Budgets are per K2 `live_cost`: `iframe` hot, `iframe_mounted` hot plus
 *   warm (past it: frozen), `webgl` hot (over it: warm, the DOM renderer),
 *   `video` playing, `stream` live, `native` live. `none` has no budget.
 * - The focused window is always first in its budget, so it stays live
 *   whatever the zoom; it is cold only when minimized or closed.
 */
export const HOT_ZOOM = 0.6;
export const HOT_KEEP = 0.55;
export const WARM_ZOOM = 0.3;
export const WARM_KEEP = 0.27;
export const MIN_SCREEN_PX = 64;
export const PROMOTE_DELAY_MS = 150;

export type LodCamera = { x: number; y: number; zoom: number };
export type LodViewport = { w: number; h: number };
export type LodContext = {
  /** Levels from the last pass (hysteresis, delayed promotion). */
  prev?: ReadonlyMap<string, Level>;
  /** True once the camera has been still for PROMOTE_DELAY_MS. */
  promote?: boolean;
  selected?: ReadonlySet<string>;
  /** Most recently used: higher is more recent. */
  mru?: ReadonlyMap<string, number>;
  /** Each window's live cost (K2, or a module's manifest). */
  costOf: (w: CanvasWindow) => LiveCost;
  /**
   * A view that lays windows out in screen space (Grid): each window's
   * stage rect and the scale it is drawn at, in place of the camera's
   * (null: not shown, so cold).
   */
  screenOf?: (w: CanvasWindow) => { rect: Rect; zoom: number } | null;
};

const RANK: Record<Level, number> = { frozen: 0, cold: 0, warm: 1, hot: 2 };

/** A window's rect on the stage, in px. */
export const screenRect = (r: Rect, c: LodCamera): Rect => ({ x: r.x * c.zoom + c.x, y: r.y * c.zoom + c.y, w: r.w * c.zoom, h: r.h * c.zoom });

function visibleArea(r: Rect, v: LodViewport): number {
  const w = Math.min(r.x + r.w, v.w) - Math.max(r.x, 0);
  const h = Math.min(r.y + r.h, v.h) - Math.max(r.y, 0);
  return w > 0 && h > 0 ? w * h : 0;
}

type Cand = { w: CanvasWindow; want: 'hot' | 'warm'; area: number; focused: boolean; selected: boolean; mru: number; cost: LiveCost; prev: Level };

const byPriority = (a: Cand, b: Cand) =>
  Number(b.focused) - Number(a.focused) || Number(b.selected) - Number(a.selected) || b.area - a.area || b.mru - a.mru || (a.w.id < b.w.id ? -1 : a.w.id > b.w.id ? 1 : 0);

export function assignLod(
  windows: readonly CanvasWindow[],
  camera: LodCamera,
  viewport: LodViewport,
  focusedId: string | null,
  budgets: LiveBudgets,
  ctx: LodContext,
): Map<string, Level> {
  const out = new Map<string, Level>();
  const prev = ctx.prev ?? new Map<string, Level>();
  const promote = ctx.promote ?? true;
  const zoom = camera.zoom;
  const cands: Cand[] = [];

  for (const w of windows) {
    const p = prev.get(w.id) ?? 'cold';
    if (w.deleted_at || w.state !== 'normal') {
      out.set(w.id, 'cold');
      continue;
    }
    const focused = w.id === focusedId;
    const placed = ctx.screenOf ? ctx.screenOf(w) : { rect: screenRect(w.rect, camera), zoom };
    if (!placed) {
      out.set(w.id, 'cold');
      continue;
    }
    const s = placed.rect;
    const z = placed.zoom;
    const area = visibleArea(s, viewport);
    let want: 'hot' | 'warm' | 'cold';
    if (focused) want = 'hot';
    else if (area <= 0 || s.w < MIN_SCREEN_PX || s.h < MIN_SCREEN_PX) want = 'cold';
    else if (z >= HOT_ZOOM || (p === 'hot' && z >= HOT_KEEP)) want = 'hot';
    else if (z >= WARM_ZOOM || (RANK[p] >= 1 && z >= WARM_KEEP)) want = 'warm';
    else want = 'cold';
    if (want === 'cold') {
      out.set(w.id, 'cold');
      continue;
    }
    cands.push({ w, want, area, focused, selected: ctx.selected?.has(w.id) ?? false, mru: ctx.mru?.get(w.id) ?? 0, cost: ctx.costOf(w), prev: p });
  }

  cands.sort(byPriority);
  const hotLimit: Record<LiveCost, number> = { none: Infinity, iframe: budgets.iframe, webgl: budgets.webgl, video: budgets.video, stream: budgets.stream, native: budgets.native };
  const used: Record<LiveCost, number> = { none: 0, iframe: 0, webgl: 0, video: 0, stream: 0, native: 0 };
  let iframesMounted = 0;

  for (const c of cands) {
    // Not promoted before the camera has settled: a window can only keep or lower its level.
    const canHot = promote || c.prev === 'hot';
    const canWarm = promote || RANK[c.prev] >= 1;
    let level: Level;
    if (c.want === 'hot' && canHot && used[c.cost] < hotLimit[c.cost]) level = 'hot';
    else if (canWarm) level = 'warm';
    else level = c.prev === 'frozen' && c.cost === 'iframe' ? 'frozen' : 'cold';
    if (c.cost === 'iframe' && (level === 'hot' || level === 'warm')) {
      if (iframesMounted >= budgets.iframe_mounted) level = 'frozen';
      else iframesMounted++;
    }
    if (level === 'hot') used[c.cost]++;
    out.set(c.w.id, level);
  }
  return out;
}

/** Live counts per cost for a level map (tests, the perf records). */
export function tally(levels: ReadonlyMap<string, Level>, windows: readonly CanvasWindow[], costOf: (w: CanvasWindow) => LiveCost): Record<LiveCost, Record<Level, number>> {
  const t = {} as Record<LiveCost, Record<Level, number>>;
  for (const w of windows) {
    const c = costOf(w);
    const row = (t[c] ??= { hot: 0, warm: 0, cold: 0, frozen: 0 });
    row[levels.get(w.id) ?? 'cold']++;
  }
  return t;
}
