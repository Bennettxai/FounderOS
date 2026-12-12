import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { BudgetsFile, type LiveBudgets } from '../../../../src/canvas/lod/budgets.ts';
import type { Live } from './engine.ts';
import { requireChrome, writePerf } from './metrics.ts';
import { brief, measurePoint, type PointResult, settle } from './run.ts';

/**
 * C-08 wrote web/src/canvas/lod/budgets.json from the P0 prototype's sweep
 * (2026-12-11, its record is in that file). C-35 re-ran the sweep on the
 * engine and, with it agreeing within one step, deleted the prototype; the
 * sweep that remains is the engine's, and it never writes budgets.json.
 * Every run plays the shared 20 s script (./script.ts) and is judged by C
 * §3.8: p95 frame ≤ 20 ms, no long task over 50 ms, 60 fps, no WebGL
 * context lost. 3 runs a point; a point fails at its first failing run.
 * CR27: each run's load is sampled every 10 s and a run that crosses 8 is
 * retried (run.ts); runs that never got a quiet machine are report-only.
 */
const SWEEP = process.env.FOS_CANVAS_SWEEP === 'engine' || process.env.FOS_CANVAS_SWEEP === '1';
const BUDGETS_JSON = new URL('../../../../src/canvas/lod/budgets.json', import.meta.url);
const DIMS = [
  { key: 'iframes', budget: 'iframe', values: [2, 4, 6, 8, 10, 12], step: 2 },
  { key: 'webgl', budget: 'webgl', values: [4, 8, 12, 16], step: 4 },
  { key: 'videos', budget: 'video', values: [1, 2, 3, 4], step: 1 },
  { key: 'streams', budget: 'stream', values: [1, 2, 3], step: 1 },
] as const;

test.beforeAll(() => requireChrome());

/**
 * C-35 (C §3.8, §4.3): the sweep re-run on the engine agrees with
 * budgets.json within one step. Each dimension is swept on the engine over
 * the same space, script and criteria, with the engine's budgets set to the
 * point's value and the others at budgets.json's, starting at budgets.json's
 * value: upward while points pass, downward while they fail. The engine's
 * budget is the largest passing value minus one step, and it must be within
 * one step of the file's. The engine's own LOD decides what is live (at the
 * sweep space's fit, every window is warm at rest and goes hot as the
 * script's pinch brings it near), so this measures the engine as it runs.
 * Runs on request: FOS_CANVAS_SWEEP=engine npx playwright test --project=perf-canvas budget-sweep
 * (FOS_CANVAS_SWEEP=1 still runs it). First measured on 2026-12-11: every
 * dimension agreed, with every run on a quiet machine (CR27).
 */
test('the sweep on the engine agrees with budgets.json within one step', async ({ browser }, info) => {
  test.skip(!SWEEP, 'The engine sweep runs on request (FOS_CANVAS_SWEEP=engine): it takes 20 to 40 minutes of a quiet machine.');
  test.setTimeout(4 * 60 * 60_000);
  const log = (s: string) => console.log(`[engine sweep ${new Date().toISOString().slice(11, 19)}] ${s}`);
  const file = BudgetsFile.parse(JSON.parse(readFileSync(BUDGETS_JSON, 'utf8')));
  const points: PointResult[] = [];
  const results: Record<string, { file: number; engine: number | null; step: number; values: { value: number; pass: boolean; valid: boolean }[]; agrees: boolean }> = {};
  const record = () => writePerf(info, 'engine-sweep', { budgets: file.budgets, results, points: points.map(brief) });
  await settle(log);
  for (const d of DIMS) {
    const max = d.values[d.values.length - 1]!;
    const tried = new Map<number, PointResult>();
    const at = async (v: number) => {
      if (!tried.has(v)) {
        const budgets = { ...file.budgets, [d.budget]: v, iframe_mounted: Math.max(file.budgets.iframe_mounted, d.budget === 'iframe' ? v : 0) } as LiveBudgets;
        const p = await measurePoint(browser, 'scenario-sweep', { [d.key]: v } as unknown as Live, 3, log, { kind: 'engine', budgets });
        tried.set(v, p);
        points.push(p);
        record();
      }
      return tried.get(v)!;
    };
    let v = file.budgets[d.budget];
    if ((await at(v)).pass) while (v + d.step <= max && (await at(v + d.step)).pass) v += d.step;
    else while (v - d.step > 0 && !(await at(v - d.step)).pass) v -= d.step;
    const values = [...tried].sort(([a], [b]) => a - b).map(([value, p]) => ({ value, pass: p.pass, valid: p.valid }));
    const largest = values.filter((x) => x.pass).reduce<number | null>((m, x) => (m === null || x.value > m ? x.value : m), null);
    const engine = largest === null ? null : largest - d.step;
    const agrees = engine !== null && Math.abs(engine - file.budgets[d.budget]) <= d.step;
    results[d.key] = { file: file.budgets[d.budget], engine, step: d.step, values, agrees };
    record();
    log(`${d.key}: engine budget ${engine} (largest passing ${largest}), budgets.json ${file.budgets[d.budget]}: ${agrees ? 'agrees' : 'DISAGREES'}`);
  }
  const valid = points.every((p) => p.valid);
  if (!valid) {
    info.annotations.push({ type: 'report-only', description: `CR27: some runs never had a quiet machine; not judged. ${JSON.stringify(results)}` });
    return;
  }
  for (const [k, r] of Object.entries(results)) expect(r.agrees, `${k}: engine ${r.engine} vs budgets.json ${r.file}`).toBe(true);
});
