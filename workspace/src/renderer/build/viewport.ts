/**
 * Pan and zoom for the BUILD canvas. A view maps world to screen as
 * screen = world * k + (x, y). Pure, so the gestures are tested without a DOM.
 */
export type View = { x: number; y: number; k: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;

export const clampZoom = (k: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

/** Zoom by `factor`, keeping the world point under (px, py) where it is. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const k = clampZoom(v.k * factor);
  const wx = (px - v.x) / v.k;
  const wy = (py - v.y) / v.k;
  return { x: px - wx * k, y: py - wy * k, k };
}

export function panBy(v: View, dx: number, dy: number): View {
  return { x: v.x + dx, y: v.y + dy, k: v.k };
}

/**
 * Fit `bounds` in a viewport of `size`, shrinking to fit but never past 1:1.
 * Centred both ways, or with `valign: 'top'` pinned one padding below the top
 * edge (an org chart reads from the top; centring leaves a band above it).
 */
export function fitView(
  bounds: Rect,
  size: { w: number; h: number },
  padding = 48,
  maxK = 1,
  valign: 'center' | 'top' = 'center',
): View {
  if (size.w <= 0 || size.h <= 0 || bounds.w <= 0 || bounds.h <= 0) return { x: 0, y: 0, k: 1 };
  const k = clampZoom(Math.min((size.w - 2 * padding) / bounds.w, (size.h - 2 * padding) / bounds.h, maxK));
  const y = valign === 'top' ? padding - bounds.y * k : (size.h - bounds.h * k) / 2 - bounds.y * k;
  return { x: (size.w - bounds.w * k) / 2 - bounds.x * k, y, k };
}

export type WheelLike = { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean; metaKey: boolean };

/** Trackpad semantics: two fingers pan, a pinch (ctrl+wheel) or cmd+wheel zooms at the cursor. */
export function wheelView(v: View, e: WheelLike, px: number, py: number): View {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  if (e.ctrlKey || e.metaKey) return zoomAt(v, Math.exp(-dy * 0.01), px, py);
  return panBy(v, -dx, -dy);
}
