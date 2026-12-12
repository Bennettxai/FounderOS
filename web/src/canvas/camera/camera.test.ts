import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORLD_LIMIT, ZOOM_MAX, ZOOM_MIN } from '../types';
import { attachCamera } from './loop';
import { CameraStore, SETTLE_MS, ZOOM_STEPS, clampZoom } from './store';

/**
 * C-10 (C §3.2): the camera store and its frame loop. Zoom about the
 * pointer keeps the world point under it in place, zoom and the world are
 * clamped (K1), the button steps, and `will-change: transform` only while
 * the camera moves.
 */
function store(init?: { x: number; y: number; zoom: number }) {
  const c = new CameraStore(init);
  c.setViewport(1440, 900);
  return c;
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('camera', () => {
  it('the world point under the pointer moves < 0.01 px across a zoom', () => {
    const pointers = [
      { x: 0, y: 0 },
      { x: 37.5, y: 811 },
      { x: 720, y: 450 },
      { x: 1439, y: 3 },
    ];
    const starts = [
      { x: 0, y: 0, zoom: 1 },
      { x: -5123.25, y: 911.5, zoom: 0.37 },
      { x: 88_000, y: -42_000, zoom: 1.83 },
    ];
    for (const s of starts)
      for (const p of pointers)
        for (const z of [0.1, 0.15, 0.333, 0.6, 1, 1.25, 1.999, 2]) {
          const c = store(s);
          const before = c.toWorld(p);
          c.zoomAbout(p, z);
          expect(c.get().zoom).toBeCloseTo(z, 12);
          const after = c.toScreen(before);
          expect(dist(after, p)).toBeLessThan(0.01);
        }
  });

  it('wheel and pinch (a ctrlKey wheel) zoom about the pointer too, over many events', () => {
    const c = store({ x: 120, y: -40, zoom: 1 });
    const p = { x: 903, y: 217 };
    const w = c.toWorld(p);
    for (let i = 0; i < 200; i++) c.wheelZoom(p, i < 100 ? -7 : 11);
    expect(dist(c.toScreen(w), p)).toBeLessThan(0.01);
  });

  it('a zoom past the range is clamped to 0.1 and 2.0 and still keeps the pointer point', () => {
    const c = store();
    const p = { x: 300, y: 600 };
    const w = c.toWorld(p);
    c.zoomAbout(p, 50);
    expect(c.get().zoom).toBe(ZOOM_MAX);
    expect(dist(c.toScreen(w), p)).toBeLessThan(0.01);
    c.zoomAbout(p, 0.0001);
    expect(c.get().zoom).toBe(ZOOM_MIN);
    expect(dist(c.toScreen(w), p)).toBeLessThan(0.01);
    for (let i = 0; i < 500; i++) c.wheelZoom(p, -100);
    expect(c.get().zoom).toBe(ZOOM_MAX);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it('the world is clamped to ±1,000,000 at the stage centre, and bad numbers never reach the camera', () => {
    const c = store();
    c.panBy(-5e9, 7e9);
    const centre = c.toWorld({ x: 720, y: 450 });
    expect(centre.x).toBeCloseTo(WORLD_LIMIT, 6);
    expect(centre.y).toBeCloseTo(-WORLD_LIMIT, 6);
    c.set({ x: Number.NaN, y: Number.POSITIVE_INFINITY });
    expect(Number.isFinite(c.get().x)).toBe(true);
    expect(Number.isFinite(c.get().y)).toBe(true);
    // At the far edge, zooming out still holds the clamp.
    c.set({ x: -1e12, y: 0, zoom: 2 });
    c.zoomAbout({ x: 0, y: 0 }, 0.1);
    expect(Math.abs(c.toWorld({ x: 720, y: 450 }).x)).toBeLessThanOrEqual(WORLD_LIMIT + 1e-6);
  });

  it('button and key steps follow the step list, about the viewport centre', () => {
    expect([...ZOOM_STEPS]).toEqual([0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2]);
    const c = store();
    const centre = c.toWorld({ x: 720, y: 450 });
    const seen: number[] = [];
    for (let i = 0; i < 12; i++) {
      c.step(1);
      seen.push(c.get().zoom);
    }
    expect(seen).toEqual([1.25, 1.5, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
    expect(dist(c.toScreen(centre), { x: 720, y: 450 })).toBeLessThan(0.01);
    c.set({ zoom: 0.4 });
    c.step(-1);
    expect(c.get().zoom).toBe(0.33);
    c.step(1);
    expect(c.get().zoom).toBe(0.5);
    for (let i = 0; i < 20; i++) c.step(-1);
    expect(c.get().zoom).toBe(0.1);
  });

  it('fitCamera shows a world rect inside a stage rect, at most at the given zoom', () => {
    const c = store();
    const cam = c.fitCamera({ x: 1000, y: 1000, w: 4000, h: 1000 }, { x: 24, y: 24, w: 1392, h: 756 }, 1);
    expect(cam.zoom).toBeCloseTo(1392 / 4000, 9);
    const small = c.fitCamera({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 1440, h: 804 }, 1);
    expect(small.zoom).toBe(1);
  });
});

describe('camera loop', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  });
  afterEach(() => vi.useRealTimers());

  it('writes the world transform once a frame, and will-change only while the camera moves', () => {
    const c = store();
    const world = document.createElement('div');
    const detach = attachCamera(c, world);
    expect(world.style.transform).toBe('translate3d(0px, 0px, 0) scale(1)');
    expect(world.style.willChange).toBe('');
    c.panBy(10, 0);
    c.panBy(10, 5);
    c.set({ zoom: 0.5 });
    // Moving: will-change on at once; the transform waits for the frame.
    expect(world.style.willChange).toBe('transform');
    vi.advanceTimersToNextFrame();
    expect(world.style.transform).toBe(`translate3d(${c.get().x}px, ${c.get().y}px, 0) scale(0.5)`);
    vi.advanceTimersByTime(SETTLE_MS - 20);
    expect(world.style.willChange).toBe('transform');
    vi.advanceTimersByTime(40);
    expect(world.style.willChange).toBe('');
    expect(world.style.getPropertyValue('--canvas-zoom')).toBe('0.5');
    detach();
    c.panBy(100, 100);
    vi.advanceTimersToNextFrame();
    expect(world.style.transform).not.toContain(`${c.get().x}px`);
  });
});
