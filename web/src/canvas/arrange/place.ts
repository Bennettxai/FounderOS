import type { Rect, Size } from '../types';
import { overlaps } from './geometry';

/**
 * Free-slot placement for one new window (C §3.4, C-17). Mirrored exactly in
 * Go as `canvas.PlaceNew` (the other C builder's), and both are checked on
 * `web/tests/fixtures/canvas/place-cases.json` (`place.test.ts` here,
 * `TestPlaceNewMatchesClient` there). The algorithm, to the letter:
 *
 * 1. The search centre `c` is the world point under the stage point
 *    `(w / 2, (h - SAFE_AREA_PX) / 2)`: the middle of the stage above the
 *    conductor bar's safe area. world = (screen - camera) / zoom.
 * 2. The safe area is the world rect under the stage's bottom SAFE_AREA_PX:
 *    `{x: -cam.x / zoom, y: (h - SAFE_AREA_PX - cam.y) / zoom, w: w / zoom, h: SAFE_AREA_PX / zoom}`.
 * 3. Rings k = 0, 1, ... MAX_RINGS. Ring k is every offset (i * 24, j * 24)
 *    with max(|i|, |j|) = k, tried in order of i*i + j*j, then j, then i
 *    (all ascending).
 * 4. The candidate is `{x: round(c.x - size.w / 2 + i * 24), y: round(c.y - size.h / 2 + j * 24), w, h}`,
 *    where round(v) = floor(v + 0.5) (not Go's math.Round, which differs on negative halves).
 * 5. The first candidate that overlaps neither the safe area nor any
 *    visible window wins. Overlap is strict: touching edges don't overlap.
 *    Visible means state `normal` and not deleted.
 * 6. If no ring has room, the window goes at ring 0 (overlapping).
 */
export const SAFE_AREA_PX = 96;
export const RING_STEP = 24;
export const MAX_RINGS = 120;

/** The stage: the camera and the stage size in px. */
export type PlaceViewport = { x: number; y: number; zoom: number; w: number; h: number };

const round = (v: number) => Math.floor(v + 0.5);

/** Offsets of ring k, in the order they're tried. */
export function ringOffsets(k: number): [number, number][] {
  if (k === 0) return [[0, 0]];
  const out: [number, number][] = [];
  for (let j = -k; j <= k; j++) for (let i = -k; i <= k; i++) if (Math.max(Math.abs(i), Math.abs(j)) === k) out.push([i, j]);
  out.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]) || a[1] - b[1] || a[0] - b[0]);
  return out;
}

export function safeAreaWorld(v: PlaceViewport, safePx = SAFE_AREA_PX): Rect {
  return { x: -v.x / v.zoom, y: (v.h - safePx - v.y) / v.zoom, w: v.w / v.zoom, h: safePx / v.zoom };
}

export function placeNew(size: Size, v: PlaceViewport, visible: readonly Rect[], safePx = SAFE_AREA_PX): Rect {
  const c = { x: (v.w / 2 - v.x) / v.zoom, y: ((v.h - safePx) / 2 - v.y) / v.zoom };
  const safe = safeAreaWorld(v, safePx);
  const at = (i: number, j: number): Rect => ({ x: round(c.x - size.w / 2 + i * RING_STEP), y: round(c.y - size.h / 2 + j * RING_STEP), w: size.w, h: size.h });
  for (let k = 0; k <= MAX_RINGS; k++) {
    for (const [i, j] of ringOffsets(k)) {
      const r = at(i, j);
      if (overlaps(r, safe)) continue;
      if (visible.some((o) => overlaps(r, o))) continue;
      return r;
    }
  }
  return at(0, 0);
}
