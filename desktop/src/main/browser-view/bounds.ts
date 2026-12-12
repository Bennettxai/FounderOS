// Where a browser_local window's native view sits (C §3.10, C-52). Pure.
//
// A WebContentsView is native: it can't scale with the canvas plane. So it is
// live only when its window is focused, the canvas zoom is exactly 1 and
// nothing is dragging; then main sets its bounds from the frame's content
// rect in the page (CSS px, relative to the window's content area). In any
// other case it is hidden and the frame shows a capture.

export type FrameRect = { x: number; y: number; w: number; h: number };
export type LiveState = { rect: FrameRect | null; zoom: number; focused: boolean; dragging: boolean };
export type Bounds = { x: number; y: number; width: number; height: number };

/** The smallest content area worth showing a page in. */
export const MIN_PX = 64;

/** The native view's bounds, or null when it must be hidden. */
export function liveBounds(s: LiveState, content: { width: number; height: number }): Bounds | null {
  if (!s.focused || s.dragging || s.zoom !== 1 || !s.rect) return null;
  const r = s.rect;
  if (![r.x, r.y, r.w, r.h].every(Number.isFinite)) return null;
  // Clip to the window's content area; never place a view past its edge.
  const x0 = Math.max(0, Math.round(r.x));
  const y0 = Math.max(0, Math.round(r.y));
  const x1 = Math.min(content.width, Math.round(r.x + r.w));
  const y1 = Math.min(content.height, Math.round(r.y + r.h));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width < MIN_PX || height < MIN_PX) return null;
  return { x: x0, y: y0, width, height };
}

/** A capture at most every 2 s per window (C §3.10). */
export const CAPTURE_EVERY_MS = 2000;

export function captureDue(last: number | undefined, now: number): boolean {
  return last === undefined || now - last >= CAPTURE_EVERY_MS;
}

/** A browser_local window id from the page: a UUID, nothing else. */
export function isWindowId(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** A frame rect from the page, or null when it isn't one. */
export function asFrameRect(v: unknown): FrameRect | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const n = (k: string) => (typeof r[k] === "number" && Number.isFinite(r[k]) ? (r[k] as number) : NaN);
  const out = { x: n("x"), y: n("y"), w: n("w"), h: n("h") };
  return Object.values(out).every(Number.isFinite) && out.w > 0 && out.h > 0 ? out : null;
}
