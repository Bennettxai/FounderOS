// B-45 (spec/v3/workstreams/B-brain.md §6.6): the five zoom levels and their
// 2 px crossfade bands, as the shader blends them.
import { describe, expect, it } from 'vitest';
import { CREATURE_FS } from './glsl';
import { lodLevel, lodWeights, screenRadius } from './lod';
import { LOD } from './rig';

describe('zoom levels (B-45)', () => {
  it('thresholds are 3, 6, 10 and 20 px with 2 px bands', () => {
    expect([LOD.diamond, LOD.eyes, LOD.rig, LOD.window, LOD.band]).toEqual([3, 6, 10, 20, 2]);
  });

  it.each([
    [2, 'diamond'],
    [5, 'sphere'],
    [8, 'eyes'],
    [16, 'rig'],
    [40, 'hero'],
  ] as const)('%s px is %s (the look-dev sheet frame 9 radii)', (r, level) => {
    expect(lodLevel(r)).toBe(level);
  });

  it('outside the bands each level is all or nothing', () => {
    expect(lodWeights(1.9)).toMatchObject({ diamond: 1, eyes: 0, rig: 0, plate: false });
    expect(lodWeights(4.1)).toMatchObject({ diamond: 0, eyes: 0, rig: 0 });
    expect(lodWeights(8)).toMatchObject({ diamond: 0, eyes: 1, rig: 0 });
    expect(lodWeights(16)).toMatchObject({ diamond: 0, eyes: 1, rig: 1, window: 0.6, plate: false });
    expect(lodWeights(40)).toMatchObject({ diamond: 0, eyes: 1, rig: 1, window: 1, plate: true });
  });

  it('crossfades across each 2 px band, half way at the threshold', () => {
    for (const [t, key] of [
      [3, 'diamond'],
      [6, 'eyes'],
      [10, 'rig'],
    ] as const) {
      expect(lodWeights(t)[key]).toBeCloseTo(0.5, 6);
      const lo = lodWeights(t - 0.5)[key];
      const hi = lodWeights(t + 0.5)[key];
      expect(lo).toBeGreaterThan(0);
      expect(lo).toBeLessThan(1);
      expect(hi).toBeGreaterThan(0);
      expect(hi).toBeLessThan(1);
    }
    expect(lodWeights(20).window).toBeCloseTo(0.8, 6);
  });

  it('the shader blends with the same smoothsteps', () => {
    expect(CREATURE_FS).toContain('float wDia = 1.0 - smoothstep(');
    expect(CREATURE_FS).toContain('float wEyes = smoothstep(');
    expect(CREATURE_FS).toContain('float wRig = smoothstep(');
    expect(CREATURE_FS).toContain('mix(0.6, 1.0, smoothstep(');
  });

  it('screen radius is world radius times the camera scale', () => {
    expect(screenRadius(10, 0.25)).toBe(2.5);
  });
});
