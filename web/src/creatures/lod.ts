/**
 * Zoom levels (spec/v3/workstreams/B-brain.md §6.6, B-45), by a creature's
 * on-screen radius in CSS px (its radius times the camera scale), each with
 * a 2 px crossfade band centred on its threshold. The shader computes the
 * same weights (glsl.ts reads LOD from rig.ts); this is the CPU mirror the
 * tests and the DOM surfaces use.
 *
 *   under 3 px   the agent diamond, 1 px in the department colour; no sphere
 *   3 to 6       the sphere, no eyes
 *   6 to 10      sphere and eyes as plain arcs; no gaze, no blink
 *   10 to 20     the full rig: gaze, blink, state eyes, ring
 *   over 20      plus the window highlight at full strength and a name plate
 */
import { LOD } from './rig';

export const LOD_LEVELS = ['diamond', 'sphere', 'eyes', 'rig', 'hero'] as const;
export type LodLevel = (typeof LOD_LEVELS)[number];

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export type LodWeights = {
  /** The diamond's weight (1 below the band, 0 above). */
  diamond: number;
  /** Eyes drawn at all. */
  eyes: number;
  /** The full rig (state eyes, gaze, blink, ring). */
  rig: number;
  /** The window highlight's strength (0.6 to 1). */
  window: number;
  /** A name plate shows. */
  plate: boolean;
};

/** The weights for an on-screen radius (CSS px), exactly as the shader blends them. */
export function lodWeights(radiusPx: number): LodWeights {
  const b = LOD.band / 2;
  return {
    diamond: 1 - smoothstep(LOD.diamond - b, LOD.diamond + b, radiusPx),
    eyes: smoothstep(LOD.eyes - b, LOD.eyes + b, radiusPx),
    rig: smoothstep(LOD.rig - b, LOD.rig + b, radiusPx),
    window: 0.6 + 0.4 * smoothstep(LOD.window - b, LOD.window + b, radiusPx),
    plate: radiusPx > LOD.window,
  };
}

/** The level a radius sits in (the band's midpoint decides). */
export function lodLevel(radiusPx: number): LodLevel {
  if (radiusPx < LOD.diamond) return 'diamond';
  if (radiusPx < LOD.eyes) return 'sphere';
  if (radiusPx < LOD.rig) return 'eyes';
  if (radiusPx <= LOD.window) return 'rig';
  return 'hero';
}

/** On-screen radius from a world radius and the camera scale. */
export const screenRadius = (radius: number, cameraScale: number) => radius * cameraScale;
