import { overlaps } from '../arrange/geometry';
import type { CanvasWindow, Point, Rect } from '../types';

/**
 * The marquee (C-19): a Shift drag on the background selects every window
 * on the plane that the box touches. Pure.
 */

/** The box between two points (any drag direction). */
export function boxOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Windows on the plane (normal state) that the world box touches, in the given order. */
export function marqueeHits(box: Rect, windows: readonly CanvasWindow[]): string[] {
  if (box.w <= 0 && box.h <= 0) return [];
  return windows.filter((w) => !w.deleted_at && w.state === 'normal' && overlaps(box, w.rect)).map((w) => w.id);
}

/** The selection after a marquee: the hits, plus what was selected before when adding. */
export function marqueeSelection(before: ReadonlySet<string>, hits: readonly string[], add: boolean): Set<string> {
  return add ? new Set([...before, ...hits]) : new Set(hits);
}
