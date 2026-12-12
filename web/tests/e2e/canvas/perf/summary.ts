/**
 * C-05: the pure maths of the canvas metrics (no Playwright, so vitest can
 * check it against known vectors).
 */

/** Nearest-rank percentile (the same rule as perf-gl's pct()). */
export function pct(xs: readonly number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
}

/** Frames per second over a run of rAF intervals. */
export function fps(deltas: readonly number[]): number {
  const total = deltas.reduce((a, b) => a + b, 0);
  return total > 0 ? (1000 * deltas.length) / total : 0;
}

/** Refreshes missed against a 60 Hz cadence (an interval of two refreshes is one dropped). */
export function dropped(deltas: readonly number[], hz = 60): number {
  const f = 1000 / hz;
  let d = 0;
  for (const x of deltas) if (x > 1.5 * f) d += Math.round(x / f) - 1;
  return d;
}

export type LongEntry = { type: string; d: number; t: number };

/** SPEC §3.4 and C §3.8: a run passes with p95 frame ≤ 20 ms, no long task over 50 ms, and 60 fps (57 allows for the clock). */
export const P95_BUDGET_MS = 20;
export const LONG_TASK_BUDGET_MS = 50;
export const FPS_BUDGET = 57;

export type FrameSummary = {
  frames: number;
  fps: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  dropped: number;
  longTasks: number;
  worstLongTask: number;
  pass: boolean;
  why: string[];
};

/** Summarise one run: rAF intervals plus long tasks (type `longtask`; long animation frames are kept for the record, not judged). */
export function summarize(deltas: readonly number[], long: readonly LongEntry[]): FrameSummary {
  const tasks = long.filter((e) => e.type === 'longtask' && e.d > LONG_TASK_BUDGET_MS);
  const s = {
    frames: deltas.length,
    fps: round(fps(deltas)),
    p50: round(pct(deltas, 50)),
    p95: round(pct(deltas, 95)),
    p99: round(pct(deltas, 99)),
    max: round(deltas.length ? Math.max(...deltas) : NaN),
    dropped: dropped(deltas),
    longTasks: tasks.length,
    worstLongTask: round(tasks.reduce((m, e) => Math.max(m, e.d), 0)),
  };
  const why: string[] = [];
  if (!(s.frames > 0)) why.push('no frames');
  if (!(s.p95 <= P95_BUDGET_MS)) why.push(`p95 ${s.p95} ms > ${P95_BUDGET_MS}`);
  if (s.longTasks > 0) why.push(`${s.longTasks} long task(s), worst ${s.worstLongTask} ms`);
  if (!(s.fps >= FPS_BUDGET)) why.push(`${s.fps} fps < ${FPS_BUDGET}`);
  return { ...s, pass: why.length === 0, why };
}

const round = (x: number) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : x);

/**
 * The sweep's rule (C §3.8): the budget is the largest value whose point and
 * every smaller point passed, minus one step. Values are the sweep's, in
 * ascending order; null when even the smallest failed.
 */
export function budgetFrom(points: readonly { value: number; pass: boolean }[], step: number): { largestPassing: number | null; budget: number | null } {
  const sorted = [...points].sort((a, b) => a.value - b.value);
  let largest: number | null = null;
  for (const p of sorted) {
    if (!p.pass) break;
    largest = p.value;
  }
  return { largestPassing: largest, budget: largest === null ? null : largest - step };
}

/** CR27: a run counts only if every 1-minute load sample stayed under 8. */
export const LOAD_LIMIT = 8;
export const quiet = (samples: readonly number[]) => samples.length > 0 && samples.every((l) => l < LOAD_LIMIT);
