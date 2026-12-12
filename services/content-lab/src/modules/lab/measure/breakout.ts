import { median, robustSd } from "./stats";
import type { Confidence, LabPlatform, Surface } from "./types";

export const BREAKOUT_RATIO = 3;
export const BREAKOUT_Z = 2;
export const BREAKOUT_MIN_AGE_H = 24;

/** high n >= 30; ok n >= 10, or 5 to 9 with a fitted prior (8+ cells); low otherwise. */
export function baselineConfidence(n: number, hasPrior: boolean): Confidence {
  if (n >= 30) return "high";
  if (n >= 10) return "ok";
  if (n >= 5 && hasPrior) return "ok";
  return "low";
}

export function isBreakout(m: { ratio: number | null; z: number | null; confidence: Confidence; judgedAgeH: number | null }): boolean {
  return (
    m.ratio !== null &&
    m.z !== null &&
    m.ratio >= BREAKOUT_RATIO &&
    m.z >= BREAKOUT_Z &&
    m.confidence !== "low" &&
    m.judgedAgeH !== null &&
    m.judgedAgeH >= BREAKOUT_MIN_AGE_H
  );
}

export type GrowthOffset = { platform: LabPlatform; surface: Surface; ageH: number; c: number; sd: number; n: number };

/** c(a) = median over posts of (y_mature - y_a), per platform x surface; used when n >= 20. */
export function growthOffsets(
  rows: readonly { platform: LabPlatform; surface: Surface; ages: Record<number, number> }[],
  matureH: (p: LabPlatform) => number,
): GrowthOffset[] {
  const groups = new Map<string, { platform: LabPlatform; surface: Surface; ageH: number; d: number[] }>();
  for (const r of rows) {
    const mature = r.ages[matureH(r.platform)];
    if (mature === undefined) continue;
    for (const [k, y] of Object.entries(r.ages)) {
      const a = Number(k);
      if (a === matureH(r.platform)) continue;
      const key = `${r.platform}|${r.surface}|${a}`;
      const g = groups.get(key) ?? { platform: r.platform, surface: r.surface, ageH: a, d: [] };
      g.d.push(mature - y);
      groups.set(key, g);
    }
  }
  return [...groups.values()].map((g) => ({ platform: g.platform, surface: g.surface, ageH: g.ageH, c: median(g.d), sd: robustSd(g.d), n: g.d.length }));
}

export const PROJECTED_MIN_OFFSET_N = 20;
