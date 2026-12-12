import type { Rect, Size } from '../types';
import type { Edges } from '../snap/snap';

/**
 * Resize math (C §3.2, C-12). Pure. Eight handles: edges 6 px, corners
 * 12 px. Min and max come from K2. A renderer may declare an aspect
 * (computer 16:9, video from its media); `Shift` keeps any window's
 * aspect. Dragging a left or top handle moves the origin, so the opposite
 * edge stays where it was.
 */
export const HANDLES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
export type Handle = (typeof HANDLES)[number];

export const EDGE_PX = 6;
export const CORNER_PX = 12;

export const edgesOf = (h: Handle): Required<Edges> => ({
  left: h.includes('w'),
  right: h.includes('e'),
  top: h.startsWith('n'),
  bottom: h.startsWith('s'),
});

export type ResizeLimits = { min: Size; max: Size; aspect?: number | null };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The rect after dragging `handle` by (dx, dy) world units from `start`.
 * With an aspect (the renderer's, or the start rect's when `keepAspect`),
 * width and height move together: a corner follows the larger relative
 * change, an edge drives its own dimension. The opposite edges stay fixed;
 * on an edge handle with an aspect, the other dimension grows from the
 * start's top or left.
 */
export function resizeRect(start: Rect, handle: Handle, dx: number, dy: number, lim: ResizeLimits, keepAspect = false): Rect {
  const e = edgesOf(handle);
  let w = start.w + (e.right ? dx : e.left ? -dx : 0);
  let h = start.h + (e.bottom ? dy : e.top ? -dy : 0);
  const aspect = lim.aspect ?? (keepAspect ? start.w / start.h : null);

  if (aspect && aspect > 0) {
    // The range of widths that keep the aspect inside both limits.
    const wMin = Math.max(lim.min.w, lim.min.h * aspect);
    const wMax = Math.min(lim.max.w, lim.max.h * aspect);
    const horizontal = e.left || e.right;
    const vertical = e.top || e.bottom;
    // A corner follows whichever dimension moved further, relative to the start; an edge drives its own.
    const byWidth = horizontal && (!vertical || Math.abs(w / start.w - 1) >= Math.abs(h / start.h - 1));
    if (!byWidth) w = h * aspect;
    w = wMax >= wMin ? clamp(w, wMin, wMax) : wMin;
    h = w / aspect;
  } else {
    w = clamp(w, lim.min.w, lim.max.w);
    h = clamp(h, lim.min.h, lim.max.h);
  }

  const x = e.left ? start.x + start.w - w : start.x;
  const y = e.top ? start.y + start.h - h : start.y;
  return { x, y, w, h };
}
