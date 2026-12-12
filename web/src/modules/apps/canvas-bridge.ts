import type { ComponentType } from 'react';

/**
 * P's view of C's public client API (C-canvas.md §3.9, `web/src/canvas/index.ts`):
 * the one surface P calls. The canvas engine is built in parallel by C, so
 * this reads the module through an eager glob: the same static import once
 * C's index lands, and an empty object before, so P's drawer, pages and
 * tests work without a canvas and every canvas action says it isn't there
 * instead of throwing. Types are the documented shapes, kept minimal.
 */

export type Point = { x: number; y: number };
export type Ref = { type: string; id: string };

/** What P asks C to open (C §3.9 `openWindow(spec, at?)`). `size` is the manifest page's default (P-11). */
export type OpenSpec = {
  kind: string;
  ref: Ref | null;
  props: Record<string, unknown>;
  title: string;
  size?: { w: number; h: number };
};

/** The window fields P reads. */
export type CanvasWindowLike<P = Record<string, unknown>> = {
  id: string;
  kind: string;
  ref: Ref | null;
  title: string;
  props: P;
  rect?: { x: number; y: number; w: number; h: number };
};

export type LiveBodyProps<P = Record<string, unknown>> = {
  win: CanvasWindowLike<P>;
  level: 'hot' | 'warm';
  active: boolean;
};
export type SnapshotBodyProps<P = Record<string, unknown>> = { win: CanvasWindowLike<P> };

export type RendererLike = {
  kind: string;
  Live: ComponentType<LiveBodyProps<never>>;
  Snapshot: ComponentType<SnapshotBodyProps<never>>;
};

export type WidgetBody = ComponentType<{ win: CanvasWindowLike<{ widget: string; settings?: Record<string, unknown> }>; level: 'hot' | 'warm' }>;

/** The engine fields P uses through `activeEngine()` (C §3.9 exports it). */
export type EngineLike = {
  /** One win.set op with the props patch, as C's engine writes it. */
  setProps: (id: string, patch: Record<string, unknown>, label?: string) => Promise<unknown>;
};

export type CanvasApi = {
  registerRenderer: (r: RendererLike) => () => void;
  registerWidget: (key: string, Body: WidgetBody) => () => void;
  /** Resolves with the new window; rejects (code unavailable) while no space is open. */
  openWindow: (spec: OpenSpec, at?: Point) => Promise<CanvasWindowLike>;
  findWindow: (ref: Ref, match?: (w: CanvasWindowLike) => boolean) => CanvasWindowLike | null;
  focusWindow: (id: string) => boolean;
  beginExternalDrag: (payload: { spec: OpenSpec; label?: string }, ev: PointerEvent | MouseEvent) => unknown;
  activeEngine: () => EngineLike | null;
  /** C §3.9: one win.set through the op path (dc2ca613). */
  setWindowProps: (windowId: string, patch: Record<string, unknown>, label?: string) => Promise<unknown>;
};

const found = import.meta.glob<Partial<CanvasApi>>('../../canvas/index.ts', { eager: true });

let override: Partial<CanvasApi> | null = null;

/** C's API, or an empty object while the canvas isn't built. */
export function canvasApi(): Partial<CanvasApi> {
  return override ?? found['../../canvas/index.ts'] ?? {};
}

/** Tests: stand in for C's API (null restores the real one). */
export function setCanvasApiForTest(api: Partial<CanvasApi> | null): void {
  override = api;
}

/** True once C's API is there and a space is open on screen. */
export function canvasReady(): boolean {
  const a = canvasApi();
  return typeof a.openWindow === 'function' && typeof a.findWindow === 'function' && typeof a.focusWindow === 'function' && !!a.activeEngine?.();
}

/** Write a window's props through the open space's engine (one win.set op); false when no space is open. */
export function setWindowProps(id: string, patch: Record<string, unknown>, label = 'Navigate in window'): boolean {
  const api = canvasApi();
  if (api.setWindowProps) {
    void api.setWindowProps(id, patch, label).catch(() => undefined);
    return true;
  }
  const e = api.activeEngine?.();
  if (!e) return false;
  void e.setProps(id, patch, label).catch(() => undefined);
  return true;
}
