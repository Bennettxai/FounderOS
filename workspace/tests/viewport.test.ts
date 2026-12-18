import { describe, expect, test } from 'vitest';
import { MAX_ZOOM, MIN_ZOOM, fitView, panBy, wheelView, zoomAt } from '../src/renderer/build/viewport';

const toWorld = (v: { x: number; y: number; k: number }, px: number, py: number) => ({
  x: (px - v.x) / v.k,
  y: (py - v.y) / v.k,
});

describe('zoomAt', () => {
  test('keeps the point under the cursor fixed', () => {
    const v = { x: 30, y: -20, k: 1 };
    const before = toWorld(v, 400, 300);
    const z = zoomAt(v, 1.5, 400, 300);
    expect(z.k).toBeCloseTo(1.5);
    const after = toWorld(z, 400, 300);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  test('clamps the zoom range', () => {
    expect(zoomAt({ x: 0, y: 0, k: 1 }, 100, 0, 0).k).toBe(MAX_ZOOM);
    expect(zoomAt({ x: 0, y: 0, k: 1 }, 0.0001, 0, 0).k).toBe(MIN_ZOOM);
  });
});

describe('panBy', () => {
  test('moves the view in screen pixels', () => {
    expect(panBy({ x: 10, y: 10, k: 2 }, 5, -3)).toEqual({ x: 15, y: 7, k: 2 });
  });
});

describe('fitView', () => {
  test('centres the content and never zooms past 1:1', () => {
    const v = fitView({ x: 0, y: 0, w: 200, h: 100 }, { w: 1000, h: 800 }, 40);
    expect(v.k).toBe(1);
    expect(v.x).toBe(400);
    expect(v.y).toBe(350);
  });

  test('shrinks wide content to fit inside the padding', () => {
    const v = fitView({ x: 0, y: 0, w: 2000, h: 500 }, { w: 1000, h: 800 }, 50);
    expect(v.k).toBeCloseTo(0.45);
    expect(v.x).toBeCloseTo(50);
  });

  test('can pin the content to the top instead of centring it vertically', () => {
    const v = fitView({ x: 0, y: -40, w: 200, h: 100 }, { w: 1000, h: 800 }, 40, 1, 'top');
    expect(v.k).toBe(1);
    expect(v.x).toBe(400); // still centred sideways
    expect(v.y).toBe(80); // the top of the bounds sits one padding below the edge
  });

  test('an empty viewport gets a sane default', () => {
    expect(fitView({ x: 0, y: 0, w: 100, h: 100 }, { w: 0, h: 0 })).toEqual({ x: 0, y: 0, k: 1 });
  });
});

describe('wheelView: trackpad and mouse', () => {
  const v = { x: 0, y: 0, k: 1 };

  test('a two-finger scroll pans', () => {
    expect(wheelView(v, { deltaX: 10, deltaY: 20, deltaMode: 0, ctrlKey: false, metaKey: false }, 0, 0)).toEqual({
      x: -10,
      y: -20,
      k: 1,
    });
  });

  test('a pinch (ctrl+wheel) zooms in on the cursor', () => {
    const z = wheelView(v, { deltaX: 0, deltaY: -50, deltaMode: 0, ctrlKey: true, metaKey: false }, 100, 100);
    expect(z.k).toBeGreaterThan(1);
  });

  test('line-mode wheels scroll by lines', () => {
    expect(wheelView(v, { deltaX: 0, deltaY: 1, deltaMode: 1, ctrlKey: false, metaKey: false }, 0, 0).y).toBe(-16);
  });
});
