import type { VolatilityClass } from "./types";

/** steady s~ under 0.15, normal 0.15 to 0.35, swingy over 0.35 (04 §3.6). */
export function volatilityClass(sTilde: number): VolatilityClass {
  if (sTilde < 0.15) return "steady";
  if (sTilde <= 0.35) return "normal";
  return "swingy";
}

/** "Usually lands between 10^-s~ and 10^s~ of normal". */
export function volatilityBand(sTilde: number): { lo: number; hi: number } {
  return { lo: 10 ** -sTilde, hi: 10 ** sTilde };
}

/** 10^(max(y) - m) over the cell's mature sample. */
export function maxOverMedian(ys: readonly number[], m: number): number | null {
  if (ys.length === 0) return null;
  return 10 ** (Math.max(...ys) - m);
}
