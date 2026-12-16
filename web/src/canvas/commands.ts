import { arrangeAll, type ArrangeWindow, cascade, tile } from './arrange/arrange';
import { contains, union } from './arrange/geometry';
import { SAFE_AREA_PX } from './arrange/place';
import type { CanvasEngine } from './engine';
import { onPlane } from './model';
import { ARRANGE_MS, FOCUS_MS, GLIDE_MS, glide, instantMotion } from './motion';
import type { CanvasWindow, Rect } from './types';

/**
 * The engine's commands, shared by the keyboard map, the zoom pill and the
 * public API: fit, zoom steps, arrange, nudges, selection walks. Each
 * window change is one op batch and one undo step.
 */

/** The stage area windows may use: inside a 24 px margin, above the conductor bar's safe area (C §3.1). */
export function usableStage(engine: CanvasEngine, margin = 24): Rect {
  const v = engine.camera.getViewport();
  return { x: margin, y: margin, w: Math.max(1, v.w - 2 * margin), h: Math.max(1, v.h - SAFE_AREA_PX - 2 * margin) };
}

/** The world rect of the usable stage. */
export function usableWorld(engine: CanvasEngine): Rect {
  const s = usableStage(engine);
  const a = engine.camera.toWorld({ x: s.x, y: s.y });
  const z = engine.camera.get().zoom;
  return { x: a.x, y: a.y, w: s.w / z, h: s.h / z };
}

/** Fit rects into the usable stage (never under the conductor bar), at most 100%. */
export function fitTo(engine: CanvasEngine, rects: Rect[], ms = GLIDE_MS): Promise<void> {
  const box = union(rects);
  if (!box) return Promise.resolve();
  const to = engine.camera.fitCamera(box, usableStage(engine), 1);
  return glide(engine.camera, to, ms);
}

/** Shift 0: fit every window on the plane. */
export const fitAll = (engine: CanvasEngine) => fitTo(engine, engine.windows().filter(onPlane).map((w) => w.rect));

/** Shift 2: zoom to the selection (or the focused window). */
export function zoomToSelection(engine: CanvasEngine): Promise<void> {
  const ids = engine.selectedIds();
  const rects = ids.map((id) => engine.getWindow(id)).filter((w): w is CanvasWindow => !!w && onPlane(w)).map((w) => w.rect);
  return rects.length ? fitTo(engine, rects, FOCUS_MS) : Promise.resolve();
}

/** Shift 1: 100%, about the stage centre. */
export function zoomTo100(engine: CanvasEngine): Promise<void> {
  const v = engine.camera.getViewport();
  const c = engine.camera.get();
  const about = { x: v.w / 2, y: v.h / 2 };
  return glide(engine.camera, { zoom: 1, x: about.x - ((about.x - c.x) * 1) / c.zoom, y: about.y - ((about.y - c.y) * 1) / c.zoom });
}

/** Bring a window into view if less than half of it shows. */
export function reveal(engine: CanvasEngine, id: string): Promise<void> {
  const w = engine.getWindow(id);
  if (!w || engine.placementOf(id)) return Promise.resolve();
  const s = engine.camera.rectToScreen(w.rect);
  const stage = usableStage(engine, 0);
  const vis = Math.max(0, Math.min(s.x + s.w, stage.x + stage.w) - Math.max(s.x, stage.x)) * Math.max(0, Math.min(s.y + s.h, stage.y + stage.h) - Math.max(s.y, stage.y));
  if (vis >= (s.w * s.h) / 2 && contains(stage, { x: s.x + s.w / 2, y: s.y + s.h / 2 })) return Promise.resolve();
  return fitTo(engine, [w.rect], FOCUS_MS);
}

function arrangeInput(engine: CanvasEngine, ids?: readonly string[]): { movable: ArrangeWindow[]; obstacles: Rect[] } {
  const all = engine.windows().filter(onPlane);
  const pick = ids ? all.filter((w) => ids.includes(w.id)) : all;
  const movable = pick
    .filter((w) => !w.locked)
    .map((w) => {
      const lim = engine.sizeLimits(w);
      return { id: w.id, kind: w.kind, rect: w.rect, z: w.z, min: lim.min, max: lim.max, purpose: engine.kind(w.kind)?.purpose };
    });
  // Locked windows stay put and are obstacles; so is every window the arrange doesn't move.
  const moving = new Set(movable.map((w) => w.id));
  const obstacles = all.filter((w) => !moving.has(w.id)).map((w) => w.rect);
  return { movable, obstacles };
}

/** Animate the next rect change of these windows on the curve (or cut). */
function animateNext(engine: CanvasEngine, ids: Iterable<string>) {
  if (instantMotion()) return;
  const els = [...ids].map((id) => engine.element(id)).filter((e): e is HTMLElement => !!e);
  for (const el of els) el.classList.add('cv-arranging');
  setTimeout(() => els.forEach((el) => el.classList.remove('cv-arranging')), ARRANGE_MS + 40);
}

export function arrange(engine: CanvasEngine, how: 'all' | 'tile' | 'cascade', ids?: readonly string[]) {
  const { movable, obstacles } = arrangeInput(engine, how === 'all' ? undefined : ids);
  if (!movable.length) return null;
  const target = usableWorld(engine);
  const rects = how === 'all' ? arrangeAll(movable, target, obstacles) : how === 'tile' ? tile(movable, target, obstacles) : cascade(movable, target, obstacles);
  animateNext(engine, rects.keys());
  const label = how === 'all' ? 'Arrange' : how === 'tile' ? 'Tile' : 'Cascade';
  const p = engine.setRects(rects, label, [], `${movable.length} window${movable.length === 1 ? '' : 's'} arranged`);
  // Then show the result.
  if (how === 'all') void fitTo(engine, [...rects.values()]);
  return p;
}

/** Arrow keys: nudge the selection by the grid (Shift: 4 grid steps). */
export function nudge(engine: CanvasEngine, dx: number, dy: number) {
  const rects = new Map<string, Rect>();
  for (const id of engine.selectedIds()) {
    const w = engine.getWindow(id);
    if (!w || !onPlane(w) || w.locked) continue;
    rects.set(id, { ...w.rect, x: w.rect.x + dx, y: w.rect.y + dy });
  }
  const first = [...rects][0];
  const w = first ? engine.getWindow(first[0]) : undefined;
  return engine.setRects(rects, 'Nudge', [], w && first ? `${w.title || 'Window'} moved to ${first[1].x}, ${first[1].y}` : undefined);
}

/** Alt arrows: resize the selection by the grid from the bottom right. */
export function resizeBy(engine: CanvasEngine, dw: number, dh: number) {
  const rects = new Map<string, Rect>();
  for (const id of engine.selectedIds()) {
    const w = engine.getWindow(id);
    if (!w || !onPlane(w) || w.locked) continue;
    const { min, max } = engine.sizeLimits(w);
    rects.set(id, { ...w.rect, w: Math.min(max.w, Math.max(min.w, w.rect.w + dw)), h: Math.min(max.h, Math.max(min.h, w.rect.h + dh)) });
  }
  const first = [...rects][0];
  const w = first ? engine.getWindow(first[0]) : undefined;
  return engine.setRects(rects, 'Resize', [], w && first ? `${w.title || 'Window'} resized to ${first[1].w} by ${first[1].h}` : undefined);
}

/** Windows on the plane in reading order (y, then x, then id): Tab order and the focus order. */
export function readingOrder(engine: CanvasEngine): CanvasWindow[] {
  return engine
    .windows()
    .filter(onPlane)
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || (a.id < b.id ? -1 : 1));
}

/** Tab / Shift Tab: the next or previous window in reading order. */
export function cycleFocus(engine: CanvasEngine, dir: 1 | -1): string | null {
  const order = readingOrder(engine).filter((w) => !engine.hasScreenLayout() || engine.placementOf(w.id));
  if (!order.length) return null;
  const cur = engine.getUi().focusedId;
  const i = order.findIndex((w) => w.id === cur);
  const next = order[(i < 0 ? (dir > 0 ? 0 : order.length - 1) : (i + dir + order.length) % order.length)]!;
  engine.setFocus(next.id, { active: false });
  void reveal(engine, next.id);
  return next.id;
}
