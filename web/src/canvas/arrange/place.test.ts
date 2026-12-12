// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { overlaps } from './geometry';
import { MAX_RINGS, RING_STEP, SAFE_AREA_PX, placeNew, ringOffsets, safeAreaWorld } from './place';

/**
 * C-17 (C §3.4): free-slot placement for one new window. The window takes
 * its kind's default size and the first spot, searched outward from the
 * viewport centre in 24-unit rings, that overlaps no visible window and
 * stays out of the bottom safe area. The shared cases
 * (web/tests/fixtures/canvas/place-cases.json) are the ones Go's
 * TestPlaceNewMatchesClient checks, so the two agree to the unit.
 */
type Case = {
  name: string;
  camera: { x: number; y: number; zoom: number };
  stage: { w: number; h: number };
  visible: { x: number; y: number; w: number; h: number }[] | null;
  size: { w: number; h: number };
  want: { x: number; y: number; w: number; h: number };
};
const cases = (JSON.parse(readFileSync(new URL('../../../tests/fixtures/canvas/place-cases.json', import.meta.url), 'utf8')) as { cases: Case[] }).cases;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('free-slot placement', () => {
  it('the shared cases give the rect Go gives', () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const c of cases) expect(placeNew(c.size, { ...c.camera, ...c.stage }, c.visible ?? []), c.name).toEqual(c.want);
  });

  it('the new window overlaps nothing and clears the safe area', () => {
    const rand = rng(1211);
    for (let n = 0; n < 300; n++) {
      const v = { x: (rand() - 0.5) * 4000, y: (rand() - 0.5) * 4000, zoom: [0.25, 0.5, 1, 1.5, 2][n % 5]!, w: 1440, h: 852 };
      const visible = Array.from({ length: Math.floor(rand() * 30) }, () => {
        const c = { x: (v.w * rand() - v.x) / v.zoom, y: (v.h * rand() - v.y) / v.zoom };
        return { x: Math.round(c.x), y: Math.round(c.y), w: 200 + Math.round(rand() * 600), h: 150 + Math.round(rand() * 400) };
      });
      const size = { w: 440, h: 600 };
      const r = placeNew(size, v, visible);
      expect(r.w).toBe(440);
      expect(r.h).toBe(600);
      expect(Number.isInteger(r.x) && Number.isInteger(r.y)).toBe(true);
      const fits = visible.every((o) => !overlaps(r, o)) && !overlaps(r, safeAreaWorld(v));
      // Rings run to 120 x 24 units; a space this crowded always has room within them.
      expect(fits, `case ${n}`).toBe(true);
    }
  });

  it('starts at the middle of the stage above the safe area', () => {
    const r = placeNew({ w: 400, h: 300 }, { x: 0, y: 0, zoom: 1, w: 1440, h: 900 }, []);
    expect(r).toEqual({ x: 520, y: Math.floor((900 - SAFE_AREA_PX) / 2 - 150 + 0.5), w: 400, h: 300 });
    expect(overlaps(r, safeAreaWorld({ x: 0, y: 0, zoom: 1, w: 1440, h: 900 }))).toBe(false);
  });

  it('rings: ring k holds every offset at Chebyshev distance k, nearest first', () => {
    expect(ringOffsets(0)).toEqual([[0, 0]]);
    for (const k of [1, 2, 5]) {
      const r = ringOffsets(k);
      expect(r).toHaveLength(8 * k);
      expect(r.every(([i, j]) => Math.max(Math.abs(i), Math.abs(j)) === k)).toBe(true);
      const d = r.map(([i, j]) => i * i + j * j);
      expect([...d].sort((a, b) => a - b)).toEqual(d);
    }
    expect(RING_STEP).toBe(24);
    expect(MAX_RINGS).toBeGreaterThan(0);
  });

  it('with no room anywhere, it goes at ring 0', () => {
    const v = { x: 0, y: 0, zoom: 1, w: 1440, h: 852 };
    const wall = [{ x: -10_000, y: -10_000, w: 20_000, h: 20_000 }];
    const r = placeNew({ w: 400, h: 300 }, v, wall);
    expect(r).toEqual(placeNew({ w: 400, h: 300 }, v, []));
  });
});
