import type { CameraStore } from './store';

/**
 * The one rAF loop for the camera (C §3.2, C-10): a camera change queues one
 * frame that writes `translate3d(x, y, 0) scale(zoom)` on the world.
 * `will-change: transform` is on only while the camera moves and comes off
 * when it settles (150 ms after the last move), so text re-rasterises crisp.
 * On settle the world's `--canvas-zoom` is updated once (chrome that keeps
 * a constant screen width, like the focus ring, divides by it).
 *
 * `held` keeps the world at identity while a view lays windows out in
 * screen space (the Grid view); the camera keeps its value meanwhile.
 *
 * Returns a detach function. React is never involved.
 */
export function attachCamera(camera: CameraStore, world: HTMLElement, onFrame?: () => void, held: () => boolean = () => false): () => void {
  let queued = 0;
  const write = () => {
    queued = 0;
    // Held while a view lays windows out in screen space (Grid): the world stays at identity.
    if (held()) return;
    const { x, y, zoom } = camera.get();
    world.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
    onFrame?.();
  };
  const unsub = camera.subscribe(() => {
    if (!queued) queued = requestAnimationFrame(write);
  });
  const unsubMoving = camera.onMoving((moving) => {
    world.style.willChange = moving ? 'transform' : '';
    world.dataset.moving = moving ? '1' : '';
    if (!moving && !held()) world.style.setProperty('--canvas-zoom', String(camera.get().zoom));
  });
  write();
  world.style.setProperty('--canvas-zoom', String(camera.get().zoom));
  return () => {
    unsub();
    unsubMoving();
    if (queued) cancelAnimationFrame(queued);
  };
}
