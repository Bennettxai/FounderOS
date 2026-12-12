import type { CanvasEngine } from './engine';

/**
 * The engine of the space on screen. There is one canvas plane in the app
 * (Work), so the public API (`index.ts`) acts on whichever engine the
 * mounted stage set here.
 */
let current: CanvasEngine | null = null;
const listeners = new Set<(e: CanvasEngine | null) => void>();

export function setActiveEngine(e: CanvasEngine | null): void {
  if (current === e) return;
  current = e;
  for (const l of listeners) l(e);
}

export const activeEngine = (): CanvasEngine | null => current;

/** Called with the engine whenever a space mounts or unmounts (and once now). */
export function onActiveEngine(cb: (e: CanvasEngine | null) => void, immediate = true): () => void {
  listeners.add(cb);
  if (immediate) cb(current);
  return () => listeners.delete(cb);
}
