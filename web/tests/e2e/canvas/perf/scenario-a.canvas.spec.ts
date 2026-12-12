import { expect, test } from '@playwright/test';
import { regressions, rowOf, writeBaseline } from './baseline.ts';
import { requireChrome, writePerf } from './metrics.ts';
import { brief, measurePoint, settle } from './run.ts';

/**
 * C-33 (SPEC §3.4, C §3.8): scenario A on the engine. 30 windows (6
 * cross-site iframes, 8 streaming terminals, 2 videos, 1 desktop stream, 13
 * static) at the fixture's fit, the engine's own levels from budgets.json,
 * the shared 20 s script, 3 runs: 60 fps (57 allows for the clock), p95
 * frame ≤ 20 ms, no long task over 50 ms, no WebGL context lost; renderer
 * processes, memory and iframe reloads recorded (an iframe the pan takes
 * off screen goes cold and unmounts by design, C §3.7); a regression over 10%
 * against engine-baseline.json fails. CR27: a run counts only on a quiet
 * machine (1-minute load under 8 throughout, sampled every 10 s); runs that
 * never get one are report-only and not judged.
 */
test.beforeAll(() => requireChrome());

test('scenario A on the engine', async ({ browser }, info) => {
  test.setTimeout(90 * 60_000);
  const log = (s: string) => console.log(`[scenario A ${new Date().toISOString().slice(11, 19)}] ${s}`);
  await settle(log);
  const p = await measurePoint(browser, 'scenario-a', { iframes: 6, webgl: 8, videos: 2, streams: 1 }, 3, log, { kind: 'engine' });
  const row = rowOf(p.runs, browser.version());
  const why = regressions('scenario_a', row);
  writePerf(info, 'engine-scenario-a', { ...brief(p), levels: p.runs[0]?.levels, procs: p.runs.map((r) => r.procs), row, regressions: why });
  if (!p.valid) {
    info.annotations.push({ type: 'report-only', description: `CR27: the load never stayed under 8 (${row.load.join(', ')}); not judged. ${JSON.stringify(brief(p).runs)}` });
    return;
  }
  for (const r of p.runs) {
    expect(r.frames.why, `run frames: fps ${r.frames.fps}, p95 ${r.frames.p95}, long ${r.frames.longTasks}`).toEqual([]);
    expect(r.glLost, 'WebGL contexts lost').toBe(0);
    expect(r.procs.renderers).toBeGreaterThan(0);
  }
  expect(p.runs).toHaveLength(3);
  expect(why).toEqual([]);
  if (process.env.FOS_CANVAS_WRITE_BASELINE === '1') writeBaseline('scenario_a', row);
});
