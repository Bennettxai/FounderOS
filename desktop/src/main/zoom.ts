// Zoom limited to 100% to 150% (W02-17, spec/v2/workstreams/W02-shell.md
// §5.4). The View menu's Actual Size, Zoom In and Zoom Out step through
// ZOOM_STEPS with setZoomFactor instead of Electron's roles (half a zoom
// level per step, unbounded). Ctrl+wheel (zoom-changed) moves one step the
// same way, pinch zoom is off, and a zoom outside the range (Chromium keeps a
// per-origin level) is clamped once the page loads. Every change moves the
// traffic lights to the top bar's centre line at that zoom (window-chrome.ts).
//
// The step maths is plain functions; attachZoom takes the parts of a
// BrowserWindow it uses, so zoom.test.ts runs it without Electron.

import { trafficLights } from "./window-chrome";

export const ZOOM_STEPS = [1, 1.1, 1.25, 1.5] as const;
export const ZOOM_MIN = ZOOM_STEPS[0];
export const ZOOM_MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1];

const EPS = 1e-6;

/** The factor clamped into 1.0 to 1.5. */
export function clampZoom(factor: number): number {
  if (!Number.isFinite(factor)) return ZOOM_MIN;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, factor));
}

/** The next step above `factor` (or the top). A factor between steps goes to the next one up. */
export function zoomInFrom(factor: number): number {
  const f = clampZoom(factor);
  return ZOOM_STEPS.find((s) => s > f + EPS) ?? ZOOM_MAX;
}

/** The next step below `factor` (or the bottom). */
export function zoomOutFrom(factor: number): number {
  const f = clampZoom(factor);
  return [...ZOOM_STEPS].reverse().find((s) => s < f - EPS) ?? ZOOM_MIN;
}

/** The nearest step to `factor`, after clamping (a stored 1.2 becomes 1.25). */
export function nearestStep(factor: number): number {
  const f = clampZoom(factor);
  let best: number = ZOOM_MIN;
  for (const s of ZOOM_STEPS) if (Math.abs(s - f) < Math.abs(best - f) - EPS) best = s;
  return best;
}

export interface ZoomContents {
  getZoomFactor(): number;
  setZoomFactor(factor: number): void;
  setVisualZoomLevelLimits(min: number, max: number): Promise<void> | void;
  on(event: "zoom-changed", listener: (event: unknown, direction: "in" | "out") => void): unknown;
  on(event: "did-finish-load", listener: () => void): unknown;
  isDestroyed(): boolean;
}

export interface ZoomWindow {
  webContents: ZoomContents;
  setWindowButtonPosition?(position: { x: number; y: number } | null): void;
}

export interface ZoomControl {
  zoomIn(): number;
  zoomOut(): number;
  reset(): number;
  set(factor: number): number;
  current(): number;
}

/**
 * Bound zoom for one window. `mac` moves the traffic lights with it.
 */
export function attachZoom(win: ZoomWindow, opts: { mac: boolean }): ZoomControl {
  const contents = win.webContents;
  const apply = (factor: number): number => {
    if (contents.isDestroyed()) return factor;
    const f = nearestStep(factor);
    if (Math.abs(contents.getZoomFactor() - f) > EPS) contents.setZoomFactor(f);
    if (opts.mac) win.setWindowButtonPosition?.(trafficLights(f));
    return f;
  };
  // No pinch zoom: it scales the page without relaying it out.
  void Promise.resolve(contents.setVisualZoomLevelLimits(1, 1)).catch(() => {});
  contents.on("zoom-changed", (_event, direction) => {
    const now = contents.getZoomFactor();
    apply(direction === "in" ? zoomInFrom(now) : zoomOutFrom(now));
  });
  // Chromium restores a per-origin zoom level on load; keep it in range.
  contents.on("did-finish-load", () => {
    apply(contents.getZoomFactor());
  });
  return {
    zoomIn: () => apply(zoomInFrom(contents.getZoomFactor())),
    zoomOut: () => apply(zoomOutFrom(contents.getZoomFactor())),
    reset: () => apply(ZOOM_MIN),
    set: (factor) => apply(factor),
    current: () => contents.getZoomFactor(),
  };
}
