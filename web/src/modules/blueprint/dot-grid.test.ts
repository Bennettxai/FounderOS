import { describe, expect, it } from 'vitest';
import { dotGrid, MAX_PITCH, MIN_PITCH, TILE_STEPS, tilePitch } from './dot-grid';

describe('the dot grid (W08-03)', () => {
  it('keeps the on-screen pitch in [18, 36) px for every zoom from 0.1 to 4', () => {
    for (let s = 0.1; s <= 4.0001; s += 0.01) {
      const { pitch } = dotGrid({ x: 0, y: 0, s });
      expect(pitch, `zoom ${s.toFixed(2)}`).toBeGreaterThanOrEqual(MIN_PITCH);
      expect(pitch, `zoom ${s.toFixed(2)}`).toBeLessThan(MAX_PITCH);
    }
  });

  it('is the 24-unit grid on screen where that fits, doubling under 18 px', () => {
    expect(dotGrid({ x: 0, y: 0, s: 1 }).pitch).toBe(24);
    expect(dotGrid({ x: 0, y: 0, s: 0.5 }).pitch).toBe(24);
    expect(dotGrid({ x: 0, y: 0, s: 0.25 }).pitch).toBe(24);
    expect(dotGrid({ x: 0, y: 0, s: 0.7 }).pitch).toBeCloseTo(33.6);
  });

  it('offsets follow the pan, modulo the pitch', () => {
    const a = dotGrid({ x: 10, y: -5, s: 1 });
    const b = dotGrid({ x: 210, y: -5, s: 1 });
    expect((b.ox - a.ox + 24) % 24).toBeCloseTo(200 % 24);
    expect(a.oy).toBeCloseTo(19);
    for (const x of [-1000, -1, 0, 7, 1e5]) {
      const g = dotGrid({ x, y: x, s: 0.37 });
      expect(g.ox).toBeGreaterThanOrEqual(0);
      expect(g.ox).toBeLessThan(g.pitch);
    }
  });

  // W08-21: drawn once, moved by transform.
  it('is rastered at one of 4 fixed tile pitches, and scaled within 2^(±1/8), so a dot stays 1.1 ± 0.1 px', () => {
    const tiles = new Set<number>();
    for (let s = 0.1; s <= 4.0001; s += 0.001) {
      const g = dotGrid({ x: 0, y: 0, s });
      tiles.add(g.tile);
      expect(g.scale, `zoom ${s.toFixed(3)}`).toBeGreaterThanOrEqual(2 ** (-1 / (2 * TILE_STEPS)) - 1e-4);
      expect(g.scale, `zoom ${s.toFixed(3)}`).toBeLessThan(2 ** (1 / (2 * TILE_STEPS)) + 1e-4);
      expect(Math.abs(1.1 * g.scale - 1.1), `dot radius at zoom ${s.toFixed(3)}`).toBeLessThanOrEqual(0.1);
      expect(g.tile * g.scale).toBeCloseTo(g.pitch, 6);
    }
    expect(tiles.size).toBe(TILE_STEPS);
  });

  it('keeps its tile pitch (no new raster) for every pan, and for zooms inside a band', () => {
    const t = dotGrid({ x: 0, y: 0, s: 1 }).tile;
    for (const x of [-5000, -13, 0, 9, 777, 1e5]) expect(dotGrid({ x, y: -x, s: 1 }).tile).toBe(t);
    // 24 px sits in the band [18·2^(1/4), 18·2^(2/4)) = [21.4, 25.5).
    for (const s of [0.9, 0.95, 1, 1.05]) expect(dotGrid({ x: 0, y: 0, s }).tile).toBe(t);
    expect(tilePitch(MIN_PITCH)).toBeCloseTo(MIN_PITCH * 2 ** (1 / 8), 3);
    expect(tilePitch(MAX_PITCH - 1e-9)).toBeCloseTo(MIN_PITCH * 2 ** (7 / 8), 3);
  });

  it('puts the dots where the background did: translated by the offset less one period, the lattice is the same', () => {
    for (const v of [{ x: 13.7, y: -40, s: 0.37 }, { x: -900, y: 55, s: 1.6 }, { x: 0, y: 0, s: 1 }]) {
      const g = dotGrid(v);
      for (let i = 0; i < 40; i++) {
        // the layer's i-th dot centre on screen, against the background's lattice ox + (k + 1/2)·pitch
        const x = g.ox - g.pitch + (i + 0.5) * g.tile * g.scale;
        const k = (x - g.ox) / g.pitch - 0.5;
        expect(Math.abs(k - Math.round(k))).toBeLessThan(1e-6);
      }
      // the layer's left edge never shows inside the canvas
      expect(g.ox - g.pitch).toBeLessThanOrEqual(0);
    }
  });
});
