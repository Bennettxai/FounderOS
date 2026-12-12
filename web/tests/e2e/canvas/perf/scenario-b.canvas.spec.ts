import { expect, test } from '@playwright/test';
import { regressions, rowOf, writeBaseline } from './baseline.ts';
import { requireChrome, writePerf } from './metrics.ts';
import { brief, measureRun, type PointResult, settle } from './run.ts';

/**
 * C-34 (SPEC §3.4): scenario B on the engine. 200 windows in scenario A's
 * mix at zoom 0.15: every window cold (zoom under 0.3, C §3.7), at least
 * 55 fps while panning (the shared script's pan phase: four ways, 720 px/s),
 * no WebGL context lost and no context-loss warning. 3 runs, CR27's quiet
 * machine; renderer processes and memory recorded; a regression over 10%
 * against engine-baseline.json fails.
 */
test.beforeAll(() => requireChrome());

test('scenario B on the engine', async ({ browser }, info) => {
  test.setTimeout(90 * 60_000);
  const log = (s: string) => console.log(`[scenario B ${new Date().toISOString().slice(11, 19)}] ${s}`);
  await settle(log);
  // Three runs, each judged by scenario B's own bar (55 fps), so measurePoint's 57 fps stop doesn't apply.
  const live = { iframes: 0, webgl: 0, videos: 0, streams: 0 };
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const r = await measureRun(browser, 'scenario-b', live, log, { kind: 'engine', phases: ['pan'] });
    log(`run ${i + 1}: fps ${r.frames.fps} p95 ${r.frames.p95} long ${r.frames.longTasks} glLost ${r.glLost} load ${r.load.join('/')}${r.valid ? '' : ' INVALID'}`);
    runs.push(r);
  }
  const p: PointResult = { live, fixture: 'scenario-b', pass: runs.every((r) => r.frames.fps >= 55 && r.glLost === 0 && r.contextWarnings === 0), valid: runs.every((r) => r.valid), runs };
  const row = rowOf(p.runs, browser.version());
  const why = regressions('scenario_b', row);
  writePerf(info, 'engine-scenario-b', { ...brief(p), levels: p.runs[0]?.levels, procs: p.runs.map((r) => r.procs), row, regressions: why });
  // Every window cold at 0.15, whatever the load: levels are the controller's, not the machine's.
  for (const r of p.runs) {
    const live = Object.values(r.levels).reduce((n, l) => n + (l.hot ?? 0) + (l.warm ?? 0) + (l.frozen ?? 0), 0);
    expect(live, `levels ${JSON.stringify(r.levels)}`).toBe(0);
  }
  if (!p.valid) {
    info.annotations.push({ type: 'report-only', description: `CR27: the load never stayed under 8 (${row.load.join(', ')}); not judged. ${JSON.stringify(brief(p).runs)}` });
    return;
  }
  for (const r of p.runs) {
    expect(r.frames.fps, 'fps while panning').toBeGreaterThanOrEqual(55);
    expect(r.glLost, 'WebGL contexts lost').toBe(0);
    expect(r.contextWarnings, 'context-loss warnings').toBe(0);
  }
  expect(why).toEqual([]);
  if (process.env.FOS_CANVAS_WRITE_BASELINE === '1') writeBaseline('scenario_b', row);
});
