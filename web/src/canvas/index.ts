/**
 * The canvas engine's public client API (spec/v3/workstreams/C-canvas.md
 * §3.9): the one surface other workstreams call. It acts on the space on
 * screen (one canvas plane in the app); calls that need a space reject or
 * return null while none is mounted.
 *
 * - `registerRenderer({kind, Live, Snapshot, ...})`, `registerWidget(key, Body)`
 * - `openWindow(spec, at?)` (`spec.size` clamped to the kind's min and max),
 *   `findWindow(ref, match?)`, `focusWindow(id)`
 * - `setWindowProps(windowId, patch)`: one `win.set` through the op path
 * - `engine.setScreenLayout(fn)`: a per-window screen-space transform for a
 *   view that lays windows out on screen (the Grid view; `<CanvasStage
 *   view="grid">` uses it with `gridPlacements`)
 * - `beginExternalDrag(payload, pointerEvent)`
 * - `registerWindowMenuItem(item)`, `registerOverlay(Component)`
 * - `getWindowScreenRect(id)`, `onDrag(cb)`, the camera store
 *   (`getCameraStore()`, `useCamera`)
 *
 * The Work page (C-60+) mounts a space with `createEngine` and
 * `<CanvasStage>`, and saves through a `Transport` (C-82's RestTransport,
 * later M's SocketTransport).
 */
import { activeEngine, onActiveEngine } from './active';
import type { CameraStore } from './camera/store';
import { CanvasEngine, type DragEvent, type EngineOptions, type OpenSpec } from './engine';
import { beginExternalDrag as begin, type ExternalDrag, type ExternalDragPayload } from './plane/external-drag';
import { CanvasError, type CanvasWindow, type Point, type Rect, type Ref } from './types';

export { registerRenderer, registerWidget, registerWindowMenuItem, registerOverlay } from './kinds/registry';
export type { WindowMenuItem, OverlayProps, WidgetBodyProps } from './kinds/registry';
export type { KindRenderer, Level, LiveProps, SnapshotProps, SnapshotData, CaptureFn, Badge } from './kinds/contract';
export type { Transport, TransportStatus } from './sync/transport';
export { MemoryTransport } from './sync/memory';
export { CanvasEngine, MAX_PROPS_BYTES, type EngineOptions, type OpenSpec, type DragEvent, type UiState, type ScreenPlacement, type ScreenLayout } from './engine';
export { gridPlacements, GRID_GAP } from './plane/grid';
export { WindowsList } from './plane/windows-list';
export { CanvasStage, type StageProps } from './plane/stage';
export type { KeyIntents } from './keys/keymap';
export { CameraStore, type Camera, ZOOM_STEPS } from './camera/store';
export { useCamera, useActiveEngine, useWindow, useWindowIds, useUi, useLevel } from './hooks';
export { onActiveEngine, activeEngine } from './active';
export { placeNew, SAFE_AREA_PX, type PlaceViewport } from './arrange/place';
export { assignLod } from './lod/controller';
export { resolveBudgets, loadBudgets, COMPILED_BUDGETS } from './lod/load';
export type { LiveBudgets } from './lod/budgets';
export { arrange, fitAll, zoomToSelection, zoomTo100, reveal } from './commands';
export * from './types';
export type { ExternalDrag, ExternalDragPayload };

/** Mount a space: the engine the Work page hands to `<CanvasStage>`. */
export const createEngine = (o: EngineOptions): CanvasEngine => new CanvasEngine(o);

const noSpace = () => new CanvasError('unavailable', 'No canvas space is open');

/** Open a window: at `at` (its top left, world units) or in the first free slot from the viewport centre (§3.4). */
export function openWindow<P extends object>(spec: OpenSpec<P>, at?: Point): Promise<CanvasWindow> {
  const e = activeEngine();
  return e ? e.openWindow(spec, at) : Promise.reject(noSpace());
}

/**
 * Merge a patch into a window's props through the normal op path: one
 * `win.set`, applied at once, saved, rolled back on a reject, and one undo
 * step. A key set to `undefined` is removed. Rejects with a CanvasError when
 * no space is open, the window isn't there, the props would pass 8 KB (K1)
 * or the server refuses the change.
 */
export async function setWindowProps(windowId: string, patch: Record<string, unknown>, label?: string): Promise<CanvasWindow> {
  const e = activeEngine();
  if (!e) throw noSpace();
  const r = await e.setProps(windowId, patch, label);
  if (r.t === 'reject') throw new CanvasError(r.code, r.message, r.reason);
  return e.getWindow(windowId)!;
}

/** The first window on the open space showing `ref` (and passing `match`), or null. */
export function findWindow(ref: Ref, match?: (w: CanvasWindow) => boolean): CanvasWindow | null {
  return activeEngine()?.findWindow(ref, match) ?? null;
}

/** Bring a window forward: reopen it if closed or minimized, front, select, and glide it into view. False if it isn't there. */
export function focusWindow(id: string): boolean {
  return activeEngine()?.focusWindow(id) ?? false;
}

/** A window's rect in client px (A's flight director), in flight during a drag; null when it isn't on the plane. */
export function getWindowScreenRect(id: string): Rect | null {
  return activeEngine()?.getWindowScreenRect(id) ?? null;
}

/**
 * A drag's in-flight rects each frame (M's drag presence, M-21; CR66's drop
 * on the conductor bar). Follows the space on screen: the callback keeps
 * working across space switches. Returns an unsubscribe.
 */
export function onDrag(cb: (e: DragEvent) => void): () => void {
  let off: (() => void) | null = null;
  const stop = onActiveEngine((e) => {
    off?.();
    off = e ? e.onDrag(cb) : null;
  });
  return () => {
    stop();
    off?.();
  };
}

/** Start a drag from outside the canvas; dropped on the stage, the window opens with its top left at the drop point. */
export function beginExternalDrag(payload: ExternalDragPayload, pointerEvent: PointerEvent | MouseEvent): ExternalDrag {
  const e = activeEngine();
  if (!e) return { cancel: () => {}, done: Promise.resolve(null) };
  return begin(e, payload, pointerEvent);
}

/** The camera store of the space on screen (M's follow), or null. */
export function getCameraStore(): CameraStore | null {
  return activeEngine()?.camera ?? null;
}
