import * as React from 'react';
import { canvasApi, type OpenSpec } from './canvas-bridge';

/**
 * Dragging a drawer row onto the canvas (P-apps.md §3): pointer-down on a
 * row with a window, then a move of 4 px or more, starts C's external drag
 * (C §3.9 `beginExternalDrag`). C opens the window with its top-left at the
 * drop point and cancels a drop anywhere else. Rows without a window don't
 * drag.
 */
export const DRAG_THRESHOLD_PX = 4;

export function passedThreshold(from: { x: number; y: number }, to: { x: number; y: number }): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_THRESHOLD_PX;
}

/** Pointer handlers for one row; spec is null for a row that can't open as a window. */
export function useRowDrag(spec: OpenSpec | null, onStart?: () => void) {
  const start = React.useRef<{ x: number; y: number; id: number } | null>(null);
  const started = React.useRef(false);
  const onPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      if (!spec || e.button !== 0) return;
      start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
      started.current = false;
      // Keep the moves coming to this row until the drag starts, even once the pointer has left it.
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    },
    [spec],
  );
  const onPointerMove = React.useCallback(
    (e: React.PointerEvent) => {
      const s = start.current;
      if (!spec || !s || started.current || e.pointerId !== s.id) return;
      if (!passedThreshold(s, { x: e.clientX, y: e.clientY })) return;
      const begin = canvasApi().beginExternalDrag;
      start.current = null;
      (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
      if (!begin) return;
      started.current = true;
      onStart?.();
      begin({ spec, label: spec.title }, e.nativeEvent);
    },
    [spec, onStart],
  );
  const end = React.useCallback(() => {
    start.current = null;
  }, []);
  /** A click that ended a drag isn't also an Open. */
  const consumeDrag = React.useCallback(() => {
    const was = started.current;
    started.current = false;
    return was;
  }, []);
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end, consumeDrag };
}
