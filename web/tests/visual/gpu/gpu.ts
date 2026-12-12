/**
 * The flicker harness's perf checks on the GPU (W03-32), hosted by W06's
 * `perf-gl` project: headless Google Chrome on the real GPU (W06-01's
 * guard refuses SwiftShader), vsync on at 60 Hz, the perf-gl production
 * build, the e2e mocks. Each spec replays one of W03-02's passes and gates:
 * - frame time p95 <= 16.7 ms (rAF intervals snapped to the vsync grid);
 * - dropped frames <= 1 % (an interval of n refreshes drops n - 1);
 * - render passes per frame within §5.3's gate values (the compositor trace);
 * - checkerboard frames at 7,500 px/s = 0 (research 05: gate at zero once on
 *   GPU raster); the 11,700 px/s fling is reported, its budget set from the
 *   first GPU run.
 * CR27: a run counts only while the 1-minute load stays under 8 from start to
 * end. The load is recorded with every result; a run that crosses 8 is
 * skipped with that reason (rerun, not judged), never passed.
 * Results merge into test-results/visual/gpu.json.
 */
import os from 'node:os';
import { expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi } from '../../e2e/mock-api';
import { expectGpu, onVsync, pct, requireChrome } from '../../e2e/gl/gl-helpers';
// not ../harness: its env module defaults FOS_E2E_API_URL to the visual config's dead port, and perf-gl's build uses its own
type Ground = 'grey' | 'white';
const appearanceValue = (ground: Ground) => ({ ground, accent: 'ice', transparency: 'auto', motion: 'auto' });
import { AGENT_CONFIG, installAgent } from '../probes/agent';
import { traced, type TraceSummary } from '../probes/trace';
import { ratchet, ratchetMessage, readResult, writeResult, type Finding } from '../report';

export const MODES: Ground[] = ['grey', 'white'];
/** CR27's quiet machine: the 1-minute load under 8 from start to end. */
export const MAX_LOAD = 8;
const MEASURE_LOUD = process.env.FOS_GPU_MEASURE_LOUD === '1';
export const load1 = () => Math.round(os.loadavg()[0]! * 100) / 100;
/** 60 Hz: one refresh. */
export const FRAME_MS = 1000 / 60;

/** Checks before any GPU pass: Google Chrome, a hardware renderer with the timer query (W06-01), and a quiet machine. */
export async function gpuReady(page: Page, info: TestInfo): Promise<number> {
  requireChrome();
  await expectGpu(page);
  const l = load1();
  info.annotations.push({ type: 'load', description: `1-minute load ${l} at the start` });
  // FOS_GPU_MEASURE_LOUD=1: measure and record anyway (valid: false), for a consumer of the rows such as the
  // packaged run's CR31 check; the run is still not judged
  if (!MEASURE_LOUD) notJudgedIfLoud(info, l, 'at the start');
  return l;
}

function notJudgedIfLoud(info: TestInfo, l: number, when: string) {
  // CR27: not judged. Playwright's skip from inside the test.
  if (l >= MAX_LOAD) info.skip(true, `CR27: the 1-minute load was ${l} ${when} (must stay under ${MAX_LOAD}); rerun on a quiet machine, not judged`);
}

/**
 * A route on the mocks (a fresh install: Connections and Home, as routes.ts has
 * them; not imported, because routes.ts loads the visual env) with the ground
 * set before first paint and the probe agent in, at rest.
 */
export async function openRoute(page: Page, path: string, ground: Ground): Promise<void> {
  await mockApi(page, {});
  const v = JSON.stringify(appearanceValue(ground));
  // cookies ignore the port: one for the loopback host covers the perf-gl server
  await page.context().addCookies([{ name: 'fos-appearance', value: encodeURIComponent(v), url: 'http://127.0.0.1' }]);
  await page.addInitScript(
    ([x, ws]) => {
      localStorage.setItem('fos-appearance', x);
      localStorage.setItem('fos-workspace-id', ws);
    },
    [v, E2E_WORKSPACE_ID] as const,
  );
  await page.addInitScript(installAgent, AGENT_CONFIG);
  await page.goto(path);
  await page.locator('main [data-slot="page"], [data-slot="page"], main').first().waitFor({ state: 'visible', timeout: 20_000 });
  await page.evaluate(() => window.__vis.rest(3000));
}

/**
 * rAF intervals over a pass, in the page. The recorder's own start is left out: the loop runs two frames
 * before the pass, and its intervals count from there. Without that, the frames that carry the trace's start
 * and the recorder's set-up (Chrome reports them as backfill, not affecting smoothness) were measured as the
 * pass's: one 33 ms interval before the first pointer move failed the 4-card hover pass (1 of 74, W03-32).
 */
export async function rafDuring(page: Page, pass: () => Promise<void>): Promise<number[]> {
  await page.evaluate(
    () =>
      new Promise<void>((started) => {
        const w = window as unknown as { __gpuRaf: { ts: number[]; on: boolean } };
        w.__gpuRaf = { ts: [], on: true };
        let warm = 2;
        const loop = (t: number) => {
          if (!w.__gpuRaf.on) return;
          if (warm > 0 && --warm === 0) {
            w.__gpuRaf.ts = [t];
            started();
          } else if (warm === 0) w.__gpuRaf.ts.push(t);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }),
  );
  await pass();
  return page.evaluate(() => {
    const w = window as unknown as { __gpuRaf: { ts: number[]; on: boolean } };
    w.__gpuRaf.on = false;
    const ts = w.__gpuRaf.ts;
    return ts.slice(1).map((t, i) => t - ts[i]!);
  });
}

export type GpuRow = {
  pass: string;
  mode: string;
  p95Ms: number;
  droppedPct: number;
  dropped: number;
  expected: number;
  passesPerFrame: number;
  checkerboard: number;
  presented: number;
  drawMs: number;
  load: [number, number];
  renderer?: string;
  budget: { p95Ms: number; droppedPct: number; passesPerFrame: number; checkerboard: number | null };
  pass_: boolean;
  valid: boolean;
};

/** Run one pass under the trace and the rAF recorder, judge it against its budgets, record it in gpu.json. */
export async function measure(
  browser: Browser,
  page: Page,
  info: TestInfo,
  name: string,
  mode: string,
  budget: { passesPerFrame: number; checkerboard: number | null },
  pass: () => Promise<void>,
  loadAtStart: number,
): Promise<GpuRow> {
  let deltas: number[] = [];
  const s: TraceSummary = await traced(browser, page, async () => {
    deltas = await rafDuring(page, pass);
  });
  const grid = onVsync(deltas);
  let dropped = 0;
  for (const d of grid) dropped += Math.max(0, Math.round(d / FRAME_MS) - 1);
  const expected = grid.length + dropped;
  const loadEnd = load1();
  const row: GpuRow = {
    pass: name,
    mode,
    p95Ms: Math.round(pct(grid, 95) * 10) / 10,
    droppedPct: expected ? Math.round((1000 * dropped) / expected) / 10 : 0,
    dropped,
    expected,
    passesPerFrame: s.passesPerFrame,
    checkerboard: s.checkerboard,
    presented: s.presented,
    drawMs: s.drawMs,
    load: [loadAtStart, loadEnd],
    budget: { p95Ms: 16.7, droppedPct: 1, ...budget },
    pass_: false,
    valid: loadAtStart < MAX_LOAD && loadEnd < MAX_LOAD,
  };
  row.pass_ = row.p95Ms <= 16.7 && row.droppedPct <= 1 && row.passesPerFrame <= budget.passesPerFrame && (budget.checkerboard === null || row.checkerboard <= budget.checkerboard);
  const all = readResult<Record<string, GpuRow>>('gpu.json') ?? {};
  writeResult('gpu.json', { ...all, [`${name} · ${mode}`]: row });
  info.annotations.push({ type: 'gpu', description: JSON.stringify(row) });
  notJudgedIfLoud(info, loadEnd, 'at the end');
  return row;
}

/**
 * The verdict, through the harness's ratchet (W03-21, CR20c): a row over any
 * budget is a `motion` finding on its route and mode, trigger `(gpu) <pass>`.
 * known-failures.json tolerates exactly the rows a library request explains
 * (frost on every card, L-W03-1: with Reduce transparency the same passes
 * checkerboard 0 and drop 0); any other over-budget row fails, and so does a
 * listed row that passed (stale).
 */
export function judge(row: GpuRow, route: string) {
  const over: string[] = [];
  if (row.p95Ms > 16.7) over.push(`frame time p95 ${row.p95Ms} ms (budget 16.7)`);
  if (row.droppedPct > 1) over.push(`${row.droppedPct} % dropped, ${row.dropped} of ${row.expected} (budget 1 %)`);
  if (row.passesPerFrame > row.budget.passesPerFrame) over.push(`${row.passesPerFrame} render passes a frame (budget ${row.budget.passesPerFrame})`);
  if (row.budget.checkerboard !== null && row.checkerboard > row.budget.checkerboard) over.push(`${row.checkerboard} checkerboard frames (budget ${row.budget.checkerboard})`);
  const trigger = `(gpu) ${row.pass}`;
  const findings: Finding[] = over.length ? [{ probe: 'motion', route, mode: row.mode, trigger, detail: over.join('; '), data: row }] : [];
  const res = ratchet(findings, { probes: ['motion'], route, mode: row.mode, triggers: (t) => t === trigger });
  expect(res.unexpected.length + res.stale.length, ratchetMessage(res)).toBe(0);
  return { over, known: res.known.length > 0 };
}
