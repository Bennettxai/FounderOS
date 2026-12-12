import type { TrajectoryClass } from "./types";

/** Cumulative basis at day boundaries 1..14, linear between reads; a gap over 72 h gives null. */
export function dailyCumulative(snaps: readonly { ageH: number; basis: number }[]): number[] | null {
  const s = [{ ageH: 0, basis: 0 }, ...[...snaps].sort((a, b) => a.ageH - b.ageH)];
  if (s[s.length - 1].ageH < 14 * 24) return null;
  for (let i = 1; i < s.length; i++) if (s[i].ageH - s[i - 1].ageH > 72 && s[i].ageH <= 14 * 24 + 72) return null;
  const out: number[] = [];
  for (let d = 1; d <= 14; d++) {
    const t = d * 24;
    const j = s.findIndex((p) => p.ageH >= t);
    const a = s[j - 1];
    const b = s[j];
    out.push(b.ageH === t ? b.basis : a.basis + ((b.basis - a.basis) * (t - a.ageH)) / (b.ageH - a.ageH));
  }
  return out;
}

export function peakDayShare(cum: readonly number[]): number | null {
  if (cum.length === 0 || cum[cum.length - 1] <= 0) return null;
  let max = cum[0];
  for (let i = 1; i < cum.length; i++) max = Math.max(max, cum[i] - cum[i - 1]);
  return max / cum[cum.length - 1];
}

/** >= 0.8 burst; 0.2 to under 0.8 critical; under 0.2 slow. */
export function trajectoryClass(share: number | null): TrajectoryClass | null {
  if (share === null) return null;
  if (share >= 0.8) return "burst";
  if (share >= 0.2) return "critical";
  return "slow";
}
