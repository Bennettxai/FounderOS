import { rng, quantile } from "../measure/stats";

/** Grading at 7 days against creator_median (M03 §6.4 M6, GladOS 06). Pure. */

export const GRADE_AFTER_H = 168;
export const BANDS = ["below", "normal", "above", "breakout"] as const;
export type Band = (typeof BANDS)[number];

/** The band a 7-day ratio lands in: under 0.67 below, to 1.5 normal, to 3 above, 3 and over breakout. */
export function bandOf(ratio: number): Band {
  if (ratio < 0.67) return "below";
  if (ratio < 1.5) return "normal";
  if (ratio < 3) return "above";
  return "breakout";
}

export type Prediction = { id: string; predictor: string; subjectId: string; creatorId: string; band: Band; score: number | null; frozenAt: string };
export type Outcome = { subjectId: string; ratio7d: number; postedAt: string };

export type Graded = Prediction & { landed: Band; hit: boolean; ratio: number };

/** A prediction is graded once its post is 7 days old at asOf. */
export function grade(preds: readonly Prediction[], outcomes: ReadonlyMap<string, Outcome>, asOf: string): Graded[] {
  const out: Graded[] = [];
  for (const p of preds) {
    const o = outcomes.get(p.subjectId);
    if (!o) continue;
    if ((Date.parse(asOf) - Date.parse(o.postedAt)) / 3_600_000 < GRADE_AFTER_H) continue;
    if (Date.parse(p.frozenAt) > Date.parse(o.postedAt)) continue; // frozen after posting is not a prediction
    const landed = bandOf(o.ratio7d);
    out.push({ ...p, landed, hit: landed === p.band, ratio: o.ratio7d });
  }
  return out;
}

/** Within-creator pairwise accuracy: share of same-creator pairs ordered right by score. */
export function pairwiseAccuracy(g: readonly Graded[]): { value: number | null; pairs: number } {
  let right = 0;
  let pairs = 0;
  for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) {
    const a = g[i];
    const b = g[j];
    if (a.creatorId !== b.creatorId || a.score === null || b.score === null || a.ratio === b.ratio || a.score === b.score) continue;
    pairs++;
    if ((a.score - b.score) * (a.ratio - b.ratio) > 0) right++;
  }
  return { value: pairs ? right / pairs : null, pairs };
}

/** Paired bootstrap 90 % interval of (hit rate of predictor) minus (hit rate of baseline). */
export function pairedBootstrap(pred: readonly boolean[], base: readonly boolean[], iters = 2000, seed = 7): { diff: number; lo: number; hi: number } {
  const n = Math.min(pred.length, base.length);
  const r = rng(seed);
  const diffs: number[] = [];
  const d = (idx: number[]) => idx.reduce((a, i) => a + (pred[i] ? 1 : 0) - (base[i] ? 1 : 0), 0) / idx.length;
  for (let k = 0; k < iters; k++) diffs.push(d(Array.from({ length: n }, () => Math.floor(r() * n))));
  return { diff: n ? d([...Array(n).keys()]) : 0, lo: quantile(diffs, 0.05), hi: quantile(diffs, 0.95) };
}
