import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, test, type Page } from '@playwright/test';
import { GL_ARGS } from '../../../playwright.config';
import { dropped, expectGpu, fps, instrument, longTasks, onVsync, pct, recStart, recStop, requireChrome, resetLong, waitMs } from './gl-helpers';
import { lookdev, openLookdev } from './instrument-lookdev-page';

/**
 * B-07 (spec/v3/workstreams/B-brain.md §10, §15): the prototype perf read.
 * The 1,000-node dial plus 200 creatures (instrument-1000) and the 530 + 60
 * set, live with every ambient behaviour on, in the prototype renderer.
 * It informs §15 and isn't gating in P0: every row is measured and written
 * to test-results/instrument-proto.json with its §15 budget and a pass flag,
 * and the test fails only when the run itself is invalid.
 *
 * CR27: valid only while the 1-minute load stays under 8 from start to end;
 * the load is recorded, and a loud run is skipped (rerun, not judged).
 * Run alone: --project perf-gl --workers 1 (CR19).
 */
test.use({ trace: 'off', colorScheme: 'dark' });
test.beforeAll(() => requireChrome());
test.setTimeout(300_000);

const MAX_LOAD = 8;
const load1 = () => Math.round(os.loadavg()[0] * 100) / 100;
type Row = { actual: number | string; budget: string; pass: boolean };
const row = (actual: number, op: '<=' | '>=', budget: number, unit = ''): Row => ({
  actual: Math.round(actual * 1000) / 1000,
  budget: `${op} ${budget}${unit}`,
  pass: op === '<=' ? actual <= budget : actual >= budget,
});

const SETS = [
  { name: 'instrument-1000', label: '1,000 + 200 creatures', idleUncapped: 100, gpu: 5, cpuIdle: 2 },
  { name: 'instrument-530', label: '530 + 60 creatures', idleUncapped: 120, gpu: 4, cpuIdle: 1 },
] as const;

async function measureVsync(page: Page) {
  const ld = lookdev(page);
  await waitMs(page, 800);
  await ld.reset();
  await resetLong(page);
  await recStart(page);
  await waitMs(page, 5000);
  const deltas = await recStop(page);
  const s = await ld.stats();
  const long = await longTasks(page);
  return { deltas, s, long };
}

test('prototype perf read: the dial with 200 creatures', async ({ page }, info) => {
  await expectGpu(page);
  const loadStart = load1();
  if (loadStart >= MAX_LOAD) test.skip(true, `CR27: the 1-minute load was ${loadStart} at the start; rerun, not judged`);
  const gpuInfo = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')!;
    const d = gl.getExtension('WEBGL_debug_renderer_info');
    return d ? String(gl.getParameter(d.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  });
  const out: Record<string, unknown> = { item: 'B-07', note: 'Prototype renderer (web/src/instrument/proto), not the P3 engine. Informs §15; not gating in P0.', gpu: gpuInfo, dpr: 2, viewport: '1440x900', load: { start: loadStart } };

  // Uncapped rAF needs a Chrome with the frame-rate limit and vsync off (as W06-12 does).
  const uncapped = await chromium.launch({ channel: 'chrome', headless: true, args: [...GL_ARGS, '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
  try {
    for (const set of SETS) {
      await instrument(page);
      await openLookdev(page, `perf=${set.name}`);
      const v = await measureVsync(page);
      const snapped = onVsync(v.deltas);
      const rows: Record<string, Row> = {
        'frame time p95, vsync on, idle (ms)': row(pct(snapped, 95), '<=', 16.7, ' ms'),
        'dropped frames over 5 s idle (%)': row(dropped(v.deltas).percent, '<=', 1, ' %'),
        'GPU time per frame p95 (ms)': row(pct(v.s.gpu, 95), '<=', set.gpu, ' ms'),
        'main-thread JS per frame p95, idle (ms)': row(pct(v.s.cpu, 95), '<=', set.cpuIdle, ' ms'),
        'draw calls per frame': row(v.s.drawCalls, '<=', 7),
        'uniform writes per idle frame': row(v.s.uniformWrites, '<=', 8),
        'long tasks and long animation frames > 50 ms': row(v.long.length, '<=', 0),
      };
      const up = await uncapped.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark', baseURL: info.project.use.baseURL });
      const upage = await up.newPage();
      await instrument(upage);
      await openLookdev(upage, `perf=${set.name}`);
      await waitMs(upage, 800);
      await recStart(upage);
      await waitMs(upage, 3000);
      const ud = await recStop(upage);
      rows['uncapped rAF, idle (fps)'] = row(fps(ud), '>=', set.idleUncapped, ' fps');
      await up.close();
      out[set.name] = { label: set.label, instances: v.s.instances, gpu_p50_ms: pct(v.s.gpu, 50), rows };
    }
  } finally {
    await uncapped.close();
  }
  const loadEnd = load1();
  out.load = { start: loadStart, end: loadEnd, valid: loadStart < MAX_LOAD && loadEnd < MAX_LOAD };
  const file = path.join(info.project.outputDir, 'instrument-proto.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  info.annotations.push({ type: 'results', description: file });
  if (loadEnd >= MAX_LOAD) test.skip(true, `CR27: the 1-minute load reached ${loadEnd} by the end; rerun, not judged`);
});
