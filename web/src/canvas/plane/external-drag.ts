import type { CanvasEngine, OpenSpec } from '../engine';
import type { CanvasWindow } from '../types';

/**
 * A drag from outside the canvas (C §3.9): P's Apps drawer, or a window
 * dragged onto the conductor bar's drop target (CR66). The pointer is
 * followed on the document; a ghost of the window's default size shows
 * under it on the stage (screen space, drawn without React), at the size the
 * window will open with (`spec.size`, or the kind's default). Dropped on the
 * stage, the window opens with its top left at the drop point. Dropped
 * anywhere else (or Esc), nothing happens.
 */
export type ExternalDragPayload = { spec: OpenSpec; label?: string };
export type ExternalDrag = { cancel(): void; done: Promise<CanvasWindow | null> };

export function beginExternalDrag(engine: CanvasEngine, payload: ExternalDragPayload, start: PointerEvent | MouseEvent): ExternalDrag {
  const stage = engine.stage;
  const ghost = document.createElement('div');
  ghost.className = 'cv-ghost';
  ghost.dataset.canvasGhost = '';
  ghost.hidden = true;
  ghost.textContent = payload.label ?? payload.spec.title;
  stage?.querySelector('[data-canvas-overlay]')?.append(ghost);
  // The ghost is the window that will open: spec.size (clamped to the kind's limits), or the kind's default.
  const size = engine.openSize(payload.spec);
  let finished = false;
  let resolve!: (w: CanvasWindow | null) => void;
  const done = new Promise<CanvasWindow | null>((r) => (resolve = r));

  const over = (x: number, y: number) => {
    if (!stage) return null;
    const r = stage.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    // Not over the canvas chrome (zoom pill, dock) or anything the page lays on top of the stage.
    const top = document.elementFromPoint(x, y);
    if (top && !stage.contains(top)) return null;
    return { x: x - r.left, y: y - r.top };
  };
  const move = (e: PointerEvent | MouseEvent) => {
    const p = over(e.clientX, e.clientY);
    if (!p) {
      ghost.hidden = true;
      return;
    }
    const z = engine.camera.get().zoom;
    ghost.hidden = false;
    ghost.style.transform = `translate(${p.x}px, ${p.y}px)`;
    ghost.style.width = `${size.w * z}px`;
    ghost.style.height = `${size.h * z}px`;
  };
  const finish = (win: CanvasWindow | null) => {
    if (finished) return;
    finished = true;
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('keydown', key, true);
    ghost.remove();
    engine.setInteracting(false);
    resolve(win);
  };
  const up = (e: PointerEvent | MouseEvent) => {
    const p = over(e.clientX, e.clientY);
    if (!p) return finish(null);
    const at = engine.camera.toWorld(p);
    engine.openWindow(payload.spec, at).then(finish, () => finish(null));
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') finish(null);
  };
  document.addEventListener('pointermove', move, true);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('keydown', key, true);
  // The shield keeps iframes from swallowing the pointer on the way across.
  engine.setInteracting(true);
  move(start);
  return { cancel: () => finish(null), done };
}
