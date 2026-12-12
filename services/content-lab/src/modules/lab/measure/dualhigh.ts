import { median } from "./stats";
import type { Quadrant } from "./types";

export const NICHE_MIN_N = 20;
export const DUAL_HIGH_RATIO = 3;

/** Raw median of tracked (non-owned) posts at the same platform x surface x age; null under n 20. */
export function nicheBaseline(values: readonly number[]): { median: number; n: number } | null {
  if (values.length < NICHE_MIN_N) return null;
  return { median: median(values), n: values.length };
}

export function isDualHigh(creatorRatio: number | null, nicheRatio: number | null): boolean {
  return creatorRatio !== null && nicheRatio !== null && creatorRatio >= DUAL_HIGH_RATIO && nicheRatio >= DUAL_HIGH_RATIO;
}

/**
 * Quadrants split at niche medians of depth and breakout ratio: high depth and
 * high ratio Ideal, high depth and low ratio Loyal, low depth and high ratio
 * Clickbait, both low Dud.
 */
export function quadrantOf(depth: number | null, ratio: number | null, split: { depth: number; ratio: number } | null): Quadrant | null {
  if (depth === null || ratio === null || split === null) return null;
  const deep = depth >= split.depth;
  const big = ratio >= split.ratio;
  if (deep && big) return "ideal";
  if (deep) return "loyal";
  if (big) return "clickbait";
  return "dud";
}
