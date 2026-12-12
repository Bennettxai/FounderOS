import { useCallback, useSyncExternalStore } from 'react';
import { activeEngine, onActiveEngine } from './active';
import type { Camera } from './camera/store';
import type { CanvasEngine, UiState } from './engine';
import type { Level, SnapshotData } from './kinds/contract';
import type { CanvasGroup, CanvasWindow } from './types';

/**
 * React bindings. Each is a narrow subscription: a frame re-renders when
 * its own window, level or UI slice changes, never on a camera move or a
 * drag frame.
 */

export function useWindow(engine: CanvasEngine, id: string): CanvasWindow | undefined {
  const sub = useCallback((l: () => void) => engine.subscribeWindow(id, l), [engine, id]);
  return useSyncExternalStore(sub, () => engine.getWindow(id));
}

export function useWindowIds(engine: CanvasEngine): readonly string[] {
  const sub = useCallback((l: () => void) => engine.subscribeList(l), [engine]);
  return useSyncExternalStore(sub, () => engine.windowIds());
}

export function useGroups(engine: CanvasEngine): readonly CanvasGroup[] {
  const sub = useCallback((l: () => void) => engine.subscribeGroups(l), [engine]);
  return useSyncExternalStore(sub, () => engine.groups());
}

/** A slice of the UI state; re-renders only when the selected value changes (Object.is). */
export function useUi<T>(engine: CanvasEngine, select: (u: UiState) => T): T {
  const sub = useCallback((l: () => void) => engine.subscribeUi(l), [engine]);
  return useSyncExternalStore(sub, () => select(engine.getUi()));
}

export function useLevel(engine: CanvasEngine, id: string): { level: Level; snapshot: SnapshotData | null } {
  const sub = useCallback((l: () => void) => engine.subscribeLevel(id, l), [engine, id]);
  const level = useSyncExternalStore(sub, () => engine.getLevel(id));
  const snapshot = useSyncExternalStore(sub, () => engine.getSnapshot(id));
  return { level, snapshot };
}

/** The camera, re-rendering on every move: for overlays that need it, never for frames. */
export function useCamera(engine: CanvasEngine): Camera {
  const sub = useCallback((l: () => void) => engine.camera.subscribe(l), [engine]);
  return useSyncExternalStore(sub, () => engine.camera.get());
}

let version = 0;
const subActive = (l: () => void) =>
  onActiveEngine(() => {
    version++;
    l();
  }, false);

/** The engine of the space on screen, or null. */
export function useActiveEngine(): CanvasEngine | null {
  useSyncExternalStore(subActive, () => version);
  return activeEngine();
}
