import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { openBrainGl, openCore, pageApi, pillResting, type PageFixture } from './brain-page-gl';
import { brainCore } from '../../../src/graph/layout/brain-core';
import { brainRadial } from '../../../src/graph/layout/brain-radial';
import type { GraphPayload } from '../../../src/graph/types';
import { GL_ARGS } from '../../../playwright.config';
import {
  commits,
  dropped,
  expectGpu,
  fps,
  frameMark,
  instrument,
  longTasks,
  rate,
  onVsync,
  pct,
  recStart,
  recStop,
  record,
  requireChrome,
  resetLong,
  row,
  stats,
  statsReset,
  waitMs,
  type Row,
} from './gl-helpers';

/**
 * W06-46, page perf: every row of W06 §8 on the real /brain page (the app,
 * its sections, the overlay and the mocks), on brain-230 (the 230 column),
 * brain-530 and brain-1000 (the 1,000 column), plus the 4x CPU throttle
 * pass. The same measures as the spike's gate (W06-12), read from the page's
 * test hooks (window.__kgBrain) instead of the spike's.
 *
 * - CR18: a long frame that ends before the engine starts (the stage's
 *   mount, `kg:mount`) is the app's boot: recorded as appBootLongFrames, not
 *   counted against the engine.
 * - React idles once the ask pill has typed its suggestions once (about
 *   5 s after the entrance); every idle row is measured after that.
 *
 * - vsync on (60 Hz): this project's Chrome. Uncapped: a second Chrome with
 *   --disable-frame-rate-limit --disable-gpu-vsync, launched here.
 * - brain-1000 is the dive: the 530 org layer at rest with the 1,000-page
 *   core behind it; its idle rows are measured with the core open.
 * - Frame time is the rAF interval. Main-thread JS per frame is the engine's
 *   frame work (__kgStats.cpu), with each move's own start cost (the input
 *   handler: layout and the transition write) counted in its first frame.
 * - Every row is recorded in <output>/brain-perf.json and checked softly, so
 *   one red row never hides the others.
 */
// One worker, in order; not serial, so one red row never stops the rest being measured.
// No trace recording while measuring: its snapshots cost frames.
test.use({ trace: 'off' });
test.beforeAll(() => requireChrome());
test.setTimeout(240_000);

type Fixture = PageFixture;
type Budget = { col: string; idleFps: number; transFps: number; cpuIdle: number; cpuTrans: number; gpu: number; firstFrame: number; heapMB: number; nodeLayout: number };
const B230: Budget = { col: '230', idleFps: 120, transFps: 90, cpuIdle: 1, cpuTrans: 3, gpu: 3, firstFrame: 150, heapMB: 0.5, nodeLayout: 3 };
const B1000: Budget = { col: '1000', idleFps: 100, transFps: 60, cpuIdle: 2, cpuTrans: 4, gpu: 5, firstFrame: 250, heapMB: 1, nodeLayout: 8 };
const FIXTURES: { fx: Fixture; b: Budget }[] = [
  { fx: 'brain-230', b: B230 },
  { fx: 'brain-530', b: B1000 },
  { fx: 'brain-1000', b: B1000 },
];
const FRAME = 16.7;
const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/graph');
const load = (n: string) => JSON.parse(readFileSync(path.join(FIX, `${n}.json`), 'utf8')) as GraphPayload;

const CANVAS = '[data-kg-canvas]';
/** The dive is brain-1000's resting state. */
const isDive = (fx: Fixture) => fx === 'brain-1000';

async function openDive(page: Page) {
  await openCore(page);
}

/** /brain on a fixture, the entrance settled, with avatars on: W05-16, the agents drawn from the atlas. */
async function openPage(page: Page) {
  await openBrainGl(page);
  await page.waitForFunction(() => (window.__kgStats?.sprites ?? 0) > 0, null, { timeout: 15_000 });
}

/** Node ids for a 20-node hover sweep: org nodes at rest, pages in the dive. */
async function sweepIds(page: Page, fx: Fixture): Promise<string[]> {
  return page.evaluate((dive) => {
    const s = window.__kgBrain!;
    const pick = dive ? s.ids('page') : [...s.ids('agent'), ...s.ids('skill')];
    const step = Math.max(1, Math.floor(pick.length / 20));
    return pick.filter((_, i) => i % step === 0).slice(0, 20);
  }, isDive(fx));
}

async function hoverSweep(page: Page, ids: string[]) {
  for (const id of ids) {
    const p = await page.evaluate((i) => window.__kgBrain!.nodeAt(i), id);
    if (p) await page.mouse.move(p.x, p.y, { steps: 2 });
    await waitMs(page, 90);
  }
  await page.mouse.move(5, 5);
}

type Move = { name: string; run: (page: Page) => Promise<void>; settle: number };
const MOVES = (fx: Fixture): Move[] => {
  const key = (k: string) => async (page: Page) => {
    await page.locator(CANVAS).focus();
    await page.keyboard.press(k);
  };
  const clickCore = async (page: Page) => {
    const r = await page.evaluate(() => window.__kgBrain!.stageRect());
    await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
  };
  const moves: Move[] = [
    { name: 'focus', run: key('ArrowRight'), settle: 1150 },
    { name: 'focus step', run: key('ArrowRight'), settle: 1150 },
    { name: 'unfocus', run: key('Escape'), settle: 900 },
    { name: 'core open', run: clickCore, settle: 1300 },
    { name: 'core close', run: key('Escape'), settle: 800 },
  ];
  // brain-1000 rests in the dive: open it first, close it last.
  return isDive(fx) ? [moves[3], moves[4], moves[0], moves[1], moves[2], { ...moves[3], name: 'core open (again)' }] : moves;
};

async function scrollPass(page: Page) {
  const r = await page.evaluate(() => window.__kgBrain!.stageRect());
  await page.mouse.move(r.x + r.w / 2, r.y + r.h * 0.8);
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 60);
    await waitMs(page, 40);
  }
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, -60);
    await waitMs(page, 40);
  }
  await waitMs(page, 200);
}

async function resizePass(page: Page) {
  await page.evaluate(async () => {
    const stage = document.querySelector<HTMLElement>('[data-testid="kg-stage"]')!;
    for (let k = 1; k <= 20; k++) {
      await new Promise((r) => requestAnimationFrame(r));
      stage.style.height = `${900 - k * 12}px`;
    }
    for (let k = 19; k >= 0; k--) {
      await new Promise((r) => requestAnimationFrame(r));
      stage.style.height = `${900 - k * 12}px`;
    }
    stage.style.height = '';
  });
  await waitMs(page, 400);
}

/** Main-thread layout spans on the page (User Timing kg:layout). */
const layoutSpans = (page: Page) => page.evaluate(() => performance.getEntriesByName('kg:layout').map((e) => e.duration));
/** The longest few main-thread layouts, with their kind (radial, focus, core), for the record. */
const longestLayouts = (page: Page) =>
  page.evaluate(() =>
    (performance.getEntriesByName('kg:layout') as PerformanceMeasure[])
      .map((e) => ({ kind: String((e.detail as { kind?: string } | null)?.kind ?? '?'), ms: Math.round(e.duration * 10) / 10, at: Math.round(e.startTime) }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5),
  );

for (const { fx, b } of FIXTURES) {
  test.describe(fx, () => {
    test.use({ apiOptions: pageApi(fx) });
    test(`${fx}: load, entrance and 5 s idle at 60 Hz`, async ({ page, browser }, info) => {
      const rows: Record<string, Row> = {};
      // The guard opens about:blank, where the app's init scripts can't reach storage: its own page.
      const guard = await browser.newPage();
      const gpu = await expectGpu(guard);
      await guard.close();
      await instrument(page);
      await openPage(page);
      const t = await page.evaluate(() => window.__kgBrain!.timings);
      row(rows, 'payload received to first frame (ms)', t.firstFrame - t.received, '<=', b.firstFrame);
      row(rows, 'entrance settled after the first frame (ms)', t.settled - t.firstFrame, '<=', 1500);
      if (isDive(fx)) await openDive(page);
      // CR18: the engine's load starts at the stage's mount. A long frame that ends before it is the
      // app booting: recorded, not the engine's.
      const mount = await page.evaluate(() => performance.getEntriesByName('kg:mount').at(-1)?.startTime ?? 0);
      const allLoad = await longTasks(page);
      const loadLong = allLoad.filter((x) => x.t + x.d > mount);
      const bootLong = allLoad.filter((x) => x.t + x.d <= mount);
      row(rows, 'long tasks > 50 ms, load and entrance', loadLong.length, '==', 0);
      const spans = await layoutSpans(page);

      await pillResting(page);
      await waitMs(page, 300);
      await resetLong(page);
      await statsReset(page);
      const c0 = await commits(page);
      await recStart(page);
      await waitMs(page, 5000);
      const deltas = await recStop(page);
      const s = await stats(page);
      const d = dropped(deltas);
      row(rows, 'frame time p95, idle, vsync 60 Hz (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      row(rows, 'dropped frames, 5 s idle (%)', d.percent, '<=', 1);
      row(rows, 'main-thread JS per frame p95, idle (ms)', pct(s.cpu, 95), '<=', b.cpuIdle);
      row(rows, 'GPU time per frame p95, 1440x900 at DPR 2 (ms)', pct(s.gpu, 95), '<=', b.gpu);
      row(rows, 'draw calls per frame (max)', s.drawCallsMax, '<=', 5);
      row(rows, 'agent avatars drawn from the atlas (W05-16)', await page.evaluate(() => window.__kgStats!.sprites), '>=', 1);
      row(rows, 'React commits, 5 s idle', (await commits(page)) - c0, '==', 0);
      row(rows, 'long tasks > 50 ms, idle', (await longTasks(page)).length, '==', 0);
      row(rows, 'longest main-thread layout span, load (ms)', Math.max(0, ...spans), '<=', 5);
      expect(s.renderer).toBe('webgl2');
      expect(s.gpu.length, 'timer query samples').toBeGreaterThan(50);
      record(info, `page ${fx}`, rows, { column: b.col, chrome: browser.version(), renderer: gpu.renderer, instances: s.instances, idleFrames: deltas.length, droppedFrames: d.dropped, idleRawP95: pct(deltas, 95), loadLongTasks: loadLong, appBootLongFrames: bootLong, engineMountMs: mount });
    });

    test(`${fx}: every transition at 60 Hz, hover sweep, scroll and resize`, async ({ page }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openPage(page);
      await resetLong(page);
      const detail: Record<string, unknown> = {};
      const moveCpu: number[] = [];
      for (const m of MOVES(fx)) {
        await statsReset(page);
        await recStart(page);
        await m.run(page);
        await waitMs(page, m.settle);
        const deltas = await recStop(page);
        const s = await page.evaluate(() => ({ cpu: window.__kgStats!.cpu, actions: window.__kgStats!.actions.slice() }));
        // The move's own start cost belongs to its first frame.
        const cpu = [...s.cpu];
        const start = s.actions.reduce((a, x) => a + x.ms, 0);
        if (cpu.length) cpu[0] += start;
        moveCpu.push(...cpu);
        row(rows, `frame time p95, ${m.name}, vsync (ms)`, pct(onVsync(deltas), 95), '<=', FRAME);
        detail[m.name] = { frames: deltas.length, dropped: dropped(deltas).dropped, rawP95: pct(deltas, 95), startMs: Math.round(start * 1000) / 1000, cpuMax: Math.max(0, ...cpu) };
      }
      // Hover sweep: 20 nodes, at rest (in the dive for brain-1000).
      if (isDive(fx)) await openDive(page);
      const ids = await sweepIds(page, fx);
      expect(ids).toHaveLength(20);
      await pillResting(page);
      await statsReset(page);
      const c0 = await commits(page);
      await recStart(page);
      await hoverSweep(page, ids);
      await waitMs(page, 300);
      let deltas = await recStop(page);
      let s = await stats(page);
      moveCpu.push(...s.cpu);
      row(rows, 'frame time p95, hover sweep, vsync (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      detail['hover sweep'] = { frames: deltas.length, dropped: dropped(deltas).dropped, rawP95: pct(deltas, 95) };
      row(rows, 'React commits, 20-node hover sweep', (await commits(page)) - c0, '==', 0);
      // Scroll over the stage.
      await statsReset(page);
      await recStart(page);
      await scrollPass(page);
      deltas = await recStop(page);
      s = await stats(page);
      moveCpu.push(...s.cpu);
      row(rows, 'frame time p95, scroll, vsync (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      detail.scroll = { frames: deltas.length, dropped: dropped(deltas).dropped, rawP95: pct(deltas, 95) };
      row(rows, 'main-thread JS per frame p95, transitions (ms)', pct(moveCpu, 95), '<=', b.cpuTrans);
      // Resize: 40 steps.
      await resizePass(page);
      const long = await longTasks(page);
      row(rows, 'long tasks > 50 ms, focus, open, hover sweep, scroll and resize', long.length, '==', 0);
      const spans = await layoutSpans(page);
      row(rows, 'longest main-thread layout span, all moves (ms)', Math.max(0, ...spans), '<=', 5);
      record(info, `page ${fx}`, rows, { moves: detail, transitionLongTasks: long, transitionCpuMax: Math.max(0, ...moveCpu), longestLayouts: await longestLayouts(page) });
    });

    test(`${fx}: JS heap growth over 60 s idle`, async ({ page }, info) => {
      test.setTimeout(150_000);
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openPage(page);
      if (isDive(fx)) await openDive(page);
      await pillResting(page);
      const cdp = await page.context().newCDPSession(page);
      const used = async () => {
        await cdp.send('HeapProfiler.collectGarbage');
        await cdp.send('HeapProfiler.collectGarbage');
        return (await cdp.send('Runtime.getHeapUsage')).usedSize;
      };
      await waitMs(page, 2000);
      const a = await used();
      await waitMs(page, 60_000);
      const z = await used();
      row(rows, 'JS heap growth over 60 s idle (MB)', (z - a) / (1024 * 1024), '<=', b.heapMB);
      record(info, `page ${fx}`, rows, { heapStartMB: a / 1048576, heapEndMB: z / 1048576 });
    });

    test(`${fx}: no frames off screen, hidden, or reduced motion and settled`, async ({ page, browser }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openPage(page);
      if (isDive(fx)) await openDive(page);
      const frames = async () => (await stats(page)).frames;
      // Off screen: the stage scrolled out of view.
      await page.evaluate(() => window.scrollTo(0, 2 * window.innerHeight));
      await waitMs(page, 400);
      let f0 = await frames();
      await waitMs(page, 2000);
      row(rows, 'frames over 2 s, stage off screen', (await frames()) - f0, '==', 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitMs(page, 300);
      // Hidden document.
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitMs(page, 400);
      f0 = await frames();
      await waitMs(page, 2000);
      row(rows, 'frames over 2 s, document hidden', (await frames()) - f0, '==', 0);
      // Reduced motion, settled.
      const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const rp = await ctx.newPage();
      await mockApi(rp, { welcomeChecked: true, ...pageApi(fx) });
      await rp.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE_ID);
      await instrument(rp);
      await openPage(rp);
      if (isDive(fx)) await openDive(rp);
      await waitMs(rp, 600);
      f0 = (await stats(rp)).frames;
      await waitMs(rp, 2000);
      row(rows, 'frames over 2 s, reduced motion and settled', (await stats(rp)).frames - f0, '==', 0);
      await ctx.close();
      record(info, `page ${fx}`, rows);
    });

    test(`${fx}: uncapped rAF rate, idle and during every move`, async ({ browserName }, info) => {
      expect(browserName).toBe('chromium');
      const rows: Record<string, Row> = {};
      const frames: Record<string, unknown> = {};
      let un: Browser | null = null;
      try {
        un = await chromium.launch({ channel: 'chrome', headless: true, args: [...GL_ARGS, '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
        const ctx = await un.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await mockApi(page, { welcomeChecked: true, ...pageApi(fx) });
        await page.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE_ID);
        await expectGpu(page);
        await instrument(page);
        await openPage(page);
        if (isDive(fx)) await openDive(page);
        // The rate is the engine's own frames over the window (it draws on every rAF while it moves);
        // a second rAF counter runs beside it as a cross-check.
        let a = await frameMark(page);
        await recStart(page);
        await waitMs(page, 3000);
        let check = fps(await recStop(page));
        row(rows, 'uncapped rAF rate, idle (fps)', rate(a, await frameMark(page)), '>=', b.idleFps);
        frames.idle = { rafCounter: Math.round(check) };
        if (isDive(fx)) {
          await page.locator(CANVAS).focus();
          await page.keyboard.press('Escape');
          await waitMs(page, 900);
        }
        for (const m of MOVES(fx).filter((x) => !(isDive(fx) && x.name === 'core open (again)'))) {
          a = await frameMark(page);
          await recStart(page);
          await m.run(page);
          await waitMs(page, m.settle);
          const d = await recStop(page);
          const r = rate(a, await frameMark(page));
          frames[m.name] = { engineFps: Math.round(r), rafCounter: Math.round(fps(d)), longestGap: Math.max(0, ...d) };
          row(rows, `uncapped rAF rate, ${m.name} (fps)`, r, '>=', b.transFps);
        }
        if (isDive(fx)) await openDive(page);
        const ids = await sweepIds(page, fx);
        a = await frameMark(page);
        await recStart(page);
        await hoverSweep(page, ids);
        check = fps(await recStop(page));
        row(rows, 'uncapped rAF rate, hover sweep (fps)', rate(a, await frameMark(page)), '>=', b.transFps);
        frames['hover sweep'] = { rafCounter: Math.round(check) };
        a = await frameMark(page);
        await recStart(page);
        await scrollPass(page);
        check = fps(await recStop(page));
        row(rows, 'uncapped rAF rate, scroll (fps)', rate(a, await frameMark(page)), '>=', b.transFps);
        frames.scroll = { rafCounter: Math.round(check) };
      } finally {
        await un?.close();
      }
      record(info, `page ${fx}`, rows, { uncappedMoves: frames });
    });

    test(`${fx}: 4x CPU throttle at 60 Hz, idle and focus`, async ({ page }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openPage(page);
      if (isDive(fx)) await openDive(page);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      try {
        await waitMs(page, 500);
        await resetLong(page);
        await recStart(page);
        await waitMs(page, 5000);
        const idle = await recStop(page);
        row(rows, '4x throttle: frame time p95, idle (ms)', pct(onVsync(idle), 95), '<=', FRAME);
        await recStart(page);
        await page.locator(CANVAS).focus();
        await page.keyboard.press('ArrowRight');
        await waitMs(page, 1200);
        await page.keyboard.press('ArrowRight');
        await waitMs(page, 1200);
        const focus = await recStop(page);
        row(rows, '4x throttle: frame time p95, focus (ms)', pct(onVsync(focus), 95), '<=', FRAME);
        const long = await longTasks(page);
        row(rows, '4x throttle: long tasks > 50 ms, idle and focus', long.length, '==', 0);
        record(info, `page ${fx}`, rows, { throttleLongTasks: long, throttleRawP95: { idle: pct(idle, 95), focus: pct(focus, 95) }, throttleDropped: { idle: dropped(idle).dropped, focus: dropped(focus).dropped } });
      } finally {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      }
    });
  });
}

test('page: layout compute in Node: brain-230 in 3 ms, the 1,000 column in 8 ms (median of 20)', async ({ browserName }, info) => {
  expect(browserName).toBe('chromium');
  const med = (fn: () => unknown) => {
    const ts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      fn();
      ts.push(performance.now() - t0);
    }
    return ts.sort((a, b) => a - b)[10];
  };
  const size = { w: 1440, h: 900 };
  const p230 = load('brain-230');
  const p530 = load('brain-530');
  const p1000 = load('brain-1000');
  const r230: Record<string, Row> = {};
  const r530: Record<string, Row> = {};
  const r1000: Record<string, Row> = {};
  row(r230, 'layout compute in Node, rest (ms)', med(() => brainRadial(p230, size)), '<=', 3);
  row(r530, 'layout compute in Node, rest (ms)', med(() => brainRadial(p530, size)), '<=', 8);
  row(r1000, 'layout compute in Node, the dive (ms)', med(() => brainCore(p1000, size)), '<=', 8);
  record(info, 'page brain-230', r230);
  record(info, 'page brain-530', r530);
  record(info, 'page brain-1000', r1000);
});
