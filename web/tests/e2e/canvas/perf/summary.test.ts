// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { budgetFrom, dropped, fps, pct, quiet, summarize } from './summary.ts';

/** C-05: the p95 and fps maths against known vectors. */
describe('canvas perf summary', () => {
  const f = 1000 / 60;

  it('pct is nearest-rank', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(pct(xs, 50)).toBe(50);
    expect(pct(xs, 95)).toBe(95);
    expect(pct(xs, 99)).toBe(99);
    expect(pct(xs, 100)).toBe(100);
    expect(pct([7], 95)).toBe(7);
    expect(pct([3, 1, 2], 95)).toBe(3);
    expect(pct([], 95)).toBeNaN();
  });

  it('fps from intervals', () => {
    expect(fps(Array(60).fill(f))).toBeCloseTo(60, 9);
    expect(fps(Array(30).fill(2 * f))).toBeCloseTo(30, 9);
    expect(fps([10, 30])).toBe(50);
    expect(fps([])).toBe(0);
  });

  it('dropped refreshes at 60 Hz', () => {
    expect(dropped(Array(10).fill(f))).toBe(0);
    expect(dropped([f, 2 * f, 3 * f, f])).toBe(3);
  });

  it('a steady 60 Hz run passes', () => {
    const s = summarize(Array(1200).fill(f), []);
    expect(s).toMatchObject({ frames: 1200, fps: 60, p95: 16.67, longTasks: 0, pass: true });
  });

  it('6% of frames at 33 ms fails p95; 4% passes it', () => {
    const bad = [...Array(94).fill(f), ...Array(6).fill(2 * f)];
    expect(summarize(bad, []).p95).toBeCloseTo(33.33, 2);
    expect(summarize(bad, []).why.join()).toContain('p95');
    const ok = [...Array(96).fill(f), ...Array(4).fill(2 * f)];
    expect(summarize(ok, []).p95).toBeCloseTo(16.67, 2);
    expect(summarize(ok, []).fps).toBeCloseTo(57.69, 2);
    expect(summarize(ok, []).pass).toBe(true);
  });

  it('one long task over 50 ms fails the run; a long animation frame is recorded, not judged', () => {
    const d = Array(100).fill(f);
    expect(summarize(d, [{ type: 'longtask', d: 51, t: 0 }])).toMatchObject({ longTasks: 1, worstLongTask: 51, pass: false });
    expect(summarize(d, [{ type: 'longtask', d: 50, t: 0 }]).pass).toBe(true);
    expect(summarize(d, [{ type: 'long-animation-frame', d: 80, t: 0 }]).pass).toBe(true);
  });

  it('budget is the largest passing value with every smaller one passing, minus one step', () => {
    const pts = (pass: boolean[], from: number, step: number) => pass.map((p, i) => ({ value: from + i * step, pass: p }));
    expect(budgetFrom(pts([true, true, true, true, true, true], 2, 2), 2)).toEqual({ largestPassing: 12, budget: 10 });
    expect(budgetFrom(pts([true, true, false, true], 4, 4), 4)).toEqual({ largestPassing: 8, budget: 4 });
    expect(budgetFrom(pts([false, true], 1, 1), 1)).toEqual({ largestPassing: null, budget: null });
    expect(budgetFrom(pts([true, true, true], 1, 1), 1)).toEqual({ largestPassing: 3, budget: 2 });
  });

  it('CR27: a run counts only with every load sample under 8', () => {
    expect(quiet([2.1, 7.99])).toBe(true);
    expect(quiet([2.1, 8])).toBe(false);
    expect(quiet([])).toBe(false);
  });
});
