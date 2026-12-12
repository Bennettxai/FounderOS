import assert from "node:assert/strict";
import test from "node:test";
import { attachZoom, clampZoom, nearestStep, ZOOM_STEPS, zoomInFrom, zoomOutFrom, type ZoomContents } from "./zoom";

// W02-17: zoom steps 1.0, 1.1, 1.25, 1.5 and nothing outside them.

test("the step function from each factor, up and down", () => {
  assert.deepEqual([...ZOOM_STEPS], [1, 1.1, 1.25, 1.5]);
  assert.deepEqual(ZOOM_STEPS.map(zoomInFrom), [1.1, 1.25, 1.5, 1.5]);
  assert.deepEqual(ZOOM_STEPS.map(zoomOutFrom), [1, 1, 1.1, 1.25]);
  // Between steps: in goes to the next one up, out to the next one down.
  assert.equal(zoomInFrom(1.2), 1.25);
  assert.equal(zoomOutFrom(1.2), 1.1);
  // Electron's own role step (half a level, about 1.095) never escapes.
  assert.equal(zoomInFrom(1.0954), 1.1);
});

test("clamping 0.5 and 3.0, and bad numbers", () => {
  assert.equal(clampZoom(0.5), 1);
  assert.equal(clampZoom(3), 1.5);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(zoomInFrom(0.5), 1.1);
  assert.equal(zoomOutFrom(3), 1.25);
  assert.equal(nearestStep(0.5), 1);
  assert.equal(nearestStep(3), 1.5);
  assert.equal(nearestStep(1.2), 1.25);
  assert.equal(nearestStep(1.04), 1);
});

function fakeWindow(start = 1) {
  let factor = start;
  const listeners: Record<string, ((...a: unknown[]) => void)[]> = {};
  const lights: { x: number; y: number }[] = [];
  const limits: number[][] = [];
  const contents: ZoomContents = {
    getZoomFactor: () => factor,
    setZoomFactor: (f) => {
      factor = f;
    },
    setVisualZoomLevelLimits: (a, b) => {
      limits.push([a, b]);
    },
    on: (event: string, l: (...a: unknown[]) => void) => {
      (listeners[event] ??= []).push(l);
      return contents;
    },
    isDestroyed: () => false,
  } as ZoomContents;
  return {
    win: { webContents: contents, setWindowButtonPosition: (p: { x: number; y: number } | null) => p && lights.push(p) },
    factor: () => factor,
    setRaw: (f: number) => {
      factor = f;
    },
    emit: (event: string, ...a: unknown[]) => listeners[event]?.forEach((l) => l(...a)),
    lights,
    limits,
  };
}

test("attachZoom: menu steps, Ctrl+wheel, a stored level, and the lights", () => {
  const w = fakeWindow();
  const z = attachZoom(w.win, { mac: true });
  assert.deepEqual(w.limits, [[1, 1]], "pinch zoom off");
  for (let i = 0; i < 10; i++) z.zoomIn();
  assert.equal(w.factor(), 1.5);
  for (let i = 0; i < 10; i++) z.zoomOut();
  assert.equal(w.factor(), 1);
  z.zoomIn();
  z.zoomIn();
  assert.equal(z.reset(), 1);
  // Ctrl+wheel: Chromium asks for "in"; one step, never past 1.5.
  for (let i = 0; i < 6; i++) w.emit("zoom-changed", {}, "in");
  assert.equal(w.factor(), 1.5);
  // A stored per-origin level of 2.0 (or 0.5) is clamped on load.
  w.setRaw(2);
  w.emit("did-finish-load");
  assert.equal(w.factor(), 1.5);
  w.setRaw(0.5);
  w.emit("did-finish-load");
  assert.equal(w.factor(), 1);
  // The lights follow: {18, 21}, {18, 24}, {18, 28}, {18, 35}.
  w.lights.length = 0;
  for (const f of ZOOM_STEPS) z.set(f);
  assert.deepEqual(w.lights, [
    { x: 18, y: 21 },
    { x: 18, y: 24 },
    { x: 18, y: 28 },
    { x: 18, y: 35 },
  ]);
});

test("off the Mac the lights aren't touched", () => {
  const w = fakeWindow();
  const z = attachZoom(w.win, { mac: false });
  z.zoomIn();
  assert.equal(w.factor(), 1.1);
  assert.deepEqual(w.lights, []);
});
