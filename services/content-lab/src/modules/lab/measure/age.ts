import { hoursBetween } from "./stats";
import type { LabPlatform } from "./types";

export const TARGET_AGES_H = [3, 6, 12, 24, 48, 72, 168, 336] as const;
export const X_TARGET_AGES_H = [0.5, 1, 1.5, 2, 3, 6, 12, 24, 48] as const;
export const JUDGE_AGES_H = [6, 24, 72, 168] as const;
export const X_JUDGE_AGES_H = [6, 24] as const;
export const MATURE_AGE_H = 336;
export const X_MATURE_AGE_H = 48;
export const BASELINE_AGES_H = [6, 24, 72, 168, 336] as const;

export type AgeValue = {
  ageH: number;
  views: number;
  y: number;
  how: "interpolated" | "nearest" | "mature";
  fromH: [number, number];
};

export type BasisSnap = { capturedAt: string; basis: number | null };

/** Hours from posting to capture; negative reads (clock skew) are dropped by callers. */
export function ageHours(postedAt: string, capturedAt: string): number {
  return hoursBetween(postedAt, capturedAt);
}

export const matureAge = (platform: LabPlatform): number => (platform === "twitter" ? X_MATURE_AGE_H : MATURE_AGE_H);

/**
 * The basis at targetH from snapshots captured at or before asOf (04 §3.1):
 * 1. bracketed s1 < t < s2 with s2 <= 3 s1 and s2 - s1 <= 168 h: interpolate log views in log age;
 * 2. else a snapshot within max(0.5, 0.25 t): use it;
 * 3. at the mature age with the newest read older: the nearest read not younger than it;
 * 4. else null. Never extrapolates.
 */
export function valueAtAge(
  snaps: readonly BasisSnap[],
  postedAt: string,
  targetH: number,
  asOf: string,
  platform: LabPlatform = "instagram",
): AgeValue | null {
  const asOfMs = Date.parse(asOf);
  const pts = snaps
    .filter((s) => s.basis !== null && Date.parse(s.capturedAt) <= asOfMs)
    .map((s) => ({ h: ageHours(postedAt, s.capturedAt), v: s.basis as number }))
    .filter((p) => p.h > 0)
    .sort((a, b) => a.h - b.h);
  if (pts.length === 0) return null;
  const y = (v: number) => Math.log10(Math.max(v, 1));

  const exact = pts.find((p) => p.h === targetH);
  if (exact) return { ageH: targetH, views: exact.v, y: y(exact.v), how: "nearest", fromH: [exact.h, exact.h] };

  let s1: { h: number; v: number } | undefined;
  let s2: { h: number; v: number } | undefined;
  for (const p of pts) {
    if (p.h < targetH) s1 = p;
    else if (p.h > targetH && !s2) s2 = p;
  }
  if (s1 && s2 && s2.h <= 3 * s1.h && s2.h - s1.h <= 168) {
    const f = (Math.log(targetH) - Math.log(s1.h)) / (Math.log(s2.h) - Math.log(s1.h));
    const yy = y(s1.v) + (y(s2.v) - y(s1.v)) * f;
    return { ageH: targetH, views: Math.round(10 ** yy), y: yy, how: "interpolated", fromH: [s1.h, s2.h] };
  }

  const tol = Math.max(0.5, 0.25 * targetH);
  let near: { h: number; v: number } | undefined;
  for (const p of pts) if (Math.abs(p.h - targetH) <= tol && (!near || Math.abs(p.h - targetH) < Math.abs(near.h - targetH))) near = p;
  if (near) return { ageH: targetH, views: near.v, y: y(near.v), how: "nearest", fromH: [near.h, near.h] };

  if (targetH === matureAge(platform)) {
    const older = pts.filter((p) => p.h >= targetH);
    if (older.length > 0 && pts[pts.length - 1].h > targetH) {
      const m = older[0];
      return { ageH: targetH, views: m.v, y: y(m.v), how: "mature", fromH: [m.h, m.h] };
    }
  }
  return null;
}

/** The largest judge age at or under the current age; null under 6 h ("too new"). */
export function judgeAge(ageNowH: number, platform: LabPlatform): number | null {
  const ages: readonly number[] = platform === "twitter" ? X_JUDGE_AGES_H : JUDGE_AGES_H;
  let out: number | null = null;
  for (const a of ages) if (ageNowH >= a) out = a;
  return out;
}

export const targetAges = (platform: LabPlatform): readonly number[] => (platform === "twitter" ? X_TARGET_AGES_H : TARGET_AGES_H);
