import { mean, median, robustSd, variance } from "./stats";

/** Empirical-Bayes baseline with a log-follower prior (04 §3.4, M03 §6.4 M1 and M2). */

export const SHRINK_K = 5;
export const DEFAULT_S2 = 0.06;
export const TAU2_FLOOR = 0.01;
export const MIN_SAMPLE = 5;
export const Z90 = 1.645;
const MEDIAN_VAR = 1.5708; // pi / 2

export type EbFit = {
  key: string;
  alpha: number | null;
  beta: number | null;
  flatPrior: number | null;
  S2: number;
  tau2: number;
  cells: number;
};

export type EbCell = { m: number; s2: number; n: number; logF: number | null };

/**
 * Fits the prior over cells on the same platform x surface x age with n >= 5:
 * OLS of m on log10(F) with 8 or more cells, a flat median with 3 to 7, none under 3
 * (B = 0). S2 is the median cell spread (default 0.06 until 3 cells), tau2 by
 * method of moments floored at 0.01.
 */
export function fitEb(cells: readonly EbCell[], key: string): EbFit {
  const ok = cells.filter((c) => c.n >= MIN_SAMPLE);
  const S2 = ok.length >= 3 ? median(ok.map((c) => c.s2)) : DEFAULT_S2;
  const withF = ok.filter((c) => c.logF !== null) as (EbCell & { logF: number })[];
  let alpha: number | null = null;
  let beta: number | null = null;
  let flatPrior: number | null = null;
  let prior: (c: EbCell) => number | null = () => null;
  if (withF.length >= 8) {
    const xs = withF.map((c) => c.logF);
    const ys = withF.map((c) => c.m);
    const mx = mean(xs);
    const my = mean(ys);
    const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    beta = sxx > 0 ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / sxx : 0;
    alpha = my - beta * mx;
    const a = alpha;
    const b = beta;
    prior = (c) => (c.logF === null ? null : a + b * c.logF);
  } else if (ok.length >= 3) {
    flatPrior = median(ok.map((c) => c.m));
    const f = flatPrior;
    prior = () => f;
  }
  let tau2 = TAU2_FLOOR;
  const fitCells = alpha !== null ? withF : flatPrior !== null ? ok : [];
  if (fitCells.length >= 3) {
    const resid = fitCells.map((c) => c.m - (prior(c) as number));
    const se2 = fitCells.map((c) => (MEDIAN_VAR * ((c.n * c.s2 + SHRINK_K * S2) / (c.n + SHRINK_K))) / c.n);
    tau2 = Math.max(TAU2_FLOOR, variance(resid) - mean(se2));
  }
  return { key, alpha, beta, flatPrior, S2, tau2, cells: ok.length };
}

/** A fit given directly (worked examples, audit replays). */
export function givenFit(f: Partial<EbFit> & { S2: number; tau2: number }): EbFit {
  return { key: f.key ?? "given", alpha: f.alpha ?? null, beta: f.beta ?? null, flatPrior: f.flatPrior ?? null, S2: f.S2, tau2: f.tau2, cells: f.cells ?? 8 };
}

export function priorFor(fit: EbFit, logF: number | null): number | null {
  if (fit.alpha !== null && fit.beta !== null) return logF === null ? null : fit.alpha + fit.beta * logF;
  return fit.flatPrior;
}

export type EbBaseline = {
  m: number;
  s: number;
  sTilde: number;
  se2: number;
  prior: number | null;
  B: number;
  b: number;
  V: number;
  n: number;
  hasPrior: boolean;
};

/** The posterior baseline for one cell sample (log10 values); null when n < 5. */
export function ebBaseline(sample: readonly number[], fit: EbFit, logF: number | null, extraVar = 0): EbBaseline | null {
  const n = sample.length;
  if (n < MIN_SAMPLE) return null;
  const m = median(sample);
  const s = robustSd(sample);
  const s2t = (n * s * s + SHRINK_K * fit.S2) / (n + SHRINK_K);
  const se2 = (MEDIAN_VAR * s2t) / n + extraVar;
  const prior = priorFor(fit, logF);
  const B = prior === null ? 0 : se2 / (se2 + fit.tau2);
  const b = prior === null ? m : B * prior + (1 - B) * m;
  const V = prior === null ? se2 : B * fit.tau2;
  return { m, s, sTilde: Math.sqrt(s2t), se2, prior, B, b, V, n, hasPrior: prior !== null && fit.cells >= 8 };
}

export type Judged = { ratio: number; lo: number; hi: number; z: number };

/** Ratio, 90 % interval and robust z of a post's log value against a baseline. */
export function judge(yT: number, eb: EbBaseline): Judged {
  const d = yT - eb.b;
  const w = Z90 * Math.sqrt(eb.V);
  return { ratio: 10 ** d, lo: 10 ** (d - w), hi: 10 ** (d + w), z: d / eb.sTilde };
}
