import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { chromium, type Page, type TestInfo } from '@playwright/test';
import { expect, test } from '../fixtures';
import { E2E_WORKSPACE_ID, mockApi } from '../mock-api';
import { GL_ARGS } from '../../../playwright.config';
import { skillsHierarchy } from '../../../src/graph/layout/skills-group';
import { skillsRadial } from '../../../src/graph/layout/skills-radial';
import { skillsColumns } from '../../../src/graph/layout/skills-columns';
import { skillsTreeFixture, withExtraSkill } from '../mocks/skills';
import { commits, dropped, expectGpu, frameMark, instrument, longTasks, onVsync, pct, rate, recStart, recStop, requireChrome, resetLong, stats, statsReset, waitMs, type Row } from './gl-helpers';
import { liveFor, openSkillsGl, treeApi } from './skills-page-gl';
import type { GraphPayload } from '../../../src/graph/types';

/**
 * W07-17: the Skills tree's performance (W07 §7) on perf-gl (a production
 * build with the test hooks, Chrome on the GPU). Up to 200 skills meet W06
 * §8's 230-node column and 400 skills its 1,000-node column; W07's own rows
 * (a burst of 12 additions, the replay at 4x, the radial to columns switch,
 * Node layout, the chunk) are added. Every row goes to
 * <outputDir>/skills-perf.json.
 */
test.use({ trace: 'off' });
test.beforeAll(() => requireChrome());
test.setTimeout(240_000);

type Budget = { col: string; idleFps: number; transFps: number; cpuIdle: number; cpuTrans: number; gpu: number; firstFrame: number; heapMB: number };
const B230: Budget = { col: '230', idleFps: 120, transFps: 90, cpuIdle: 1, cpuTrans: 3, gpu: 3, firstFrame: 150, heapMB: 0.5 };
const B1000: Budget = { col: '1000', idleFps: 100, transFps: 60, cpuIdle: 2, cpuTrans: 4, gpu: 5, firstFrame: 250, heapMB: 1 };
const FRAME = 16.7;
const CANVAS = '[data-kg-canvas]';

function record(info: TestInfo, section: string, rows: Record<string, Row>, extra: Record<string, unknown> = {}): void {
  const file = path.join(info.project.outputDir, 'skills-perf.json');
  mkdirSync(path.dirname(file), { recursive: true });
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    data = {};
  }
  data[section] = { ...((data[section] as Record<string, unknown>) ?? {}), ...rows, ...extra };
  writeFileSync(file, JSON.stringify(data, null, 2));
}
function row(rows: Record<string, Row>, name: string, raw: number, op: '<=' | '>=' | '==', budget: number, unit = ''): void {
  const actual = Number.isFinite(raw) ? Math.round(raw * 1000) / 1000 : raw;
  const pass = op === '<=' ? actual <= budget : op === '>=' ? actual >= budget : actual === budget;
  rows[name] = { actual: Number.isFinite(actual) ? actual : String(actual), budget: `${op} ${budget}${unit}`, pass };
  expect.soft(pass, `${name}: ${actual} ${op} ${budget}${unit}`).toBe(true);
}

/** Twenty leaves to sweep, spread over the tree. */
async function sweep(page: Page) {
  const pts = await page.evaluate(() => {
    const t = window.__skillsTree!;
    const r = t.rect();
    const p = Object.entries(t.positions()).filter(([id]) => id.startsWith('leaf:'));
    const step = Math.max(1, Math.floor(p.length / 20));
    return p.filter((_, i) => i % step === 0).slice(0, 20).map(([, [x, y]]) => ({ x: r.x + x, y: r.y + y }));
  });
  for (const p of pts) {
    await page.mouse.move(p.x, p.y, { steps: 2 });
    await waitMs(page, 90);
  }
  await page.mouse.move(5, 5);
}

type Move = { name: string; run: (page: Page) => Promise<void>; settle: number };
const key = (k: string) => async (page: Page) => {
  await page.locator(CANVAS).focus();
  await page.keyboard.press(k);
};
const MOVES: Move[] = [
  { name: 'focus', run: key('ArrowRight'), settle: 1000 },
  { name: 'focus step', run: key('ArrowRight'), settle: 1000 },
  { name: 'isolate', run: async (page) => (await key('ArrowDown')(page), await key('Enter')(page)), settle: 1000 },
  { name: 'unfocus', run: async (page) => (await key('Escape')(page), await key('Escape')(page)), settle: 1000 },
];

for (const [n, b] of [
  [200, B230],
  [400, B1000],
] as const) {
  test.describe(`skills-tree-${n} (the ${b.col}-node column)`, () => {
    test.use({ apiOptions: treeApi(n) });

    test(`${n}: load, entrance and 5 s idle at 60 Hz`, async ({ page, browser }, info) => {
      const rows: Record<string, Row> = {};
      const guard = await browser.newPage();
      const gpu = await expectGpu(guard);
      await guard.close();
      await instrument(page);
      await openSkillsGl(page);
      await waitMs(page, 1600);
      const t = await page.evaluate(() => window.__skillsTree!.timings());
      row(rows, 'payload handed over to first frame (ms)', t.firstFrame - t.load, '<=', b.firstFrame);
      row(rows, 'entrance settled after the first frame (ms)', t.settled, '<=', 1500);
      const mount = await page.evaluate(() => performance.getEntriesByName('skills:mount').at(-1)?.startTime ?? 0);
      const all = await longTasks(page);
      row(rows, 'long tasks > 50 ms, load and entrance', all.filter((x) => x.t + x.d > mount).length, '==', 0);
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
      row(rows, 'React commits, 5 s idle', (await commits(page)) - c0, '==', 0);
      row(rows, 'long tasks > 50 ms, idle', (await longTasks(page)).length, '==', 0);
      record(info, `tree ${n}`, rows, { column: b.col, chrome: browser.version(), renderer: gpu.renderer, instances: s.instances, loadLongTasks: all.filter((x) => x.t + x.d > mount), appBootLongFrames: all.filter((x) => x.t + x.d <= mount), engineMountMs: mount });
    });

    test(`${n}: every move at 60 Hz, a 20-leaf hover sweep and scroll`, async ({ page }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openSkillsGl(page);
      await waitMs(page, 1600);
      await resetLong(page);
      const cpu: number[] = [];
      // Where a long task lands, for the record (W07 perf follow-up).
      const longBy: Record<string, number> = {};
      let longSeen = 0;
      for (const m of MOVES) {
        await statsReset(page);
        await recStart(page);
        await m.run(page);
        await waitMs(page, m.settle);
        const deltas = await recStop(page);
        const s = await page.evaluate(() => ({ cpu: window.__kgStats!.cpu, actions: window.__kgStats!.actions.slice() }));
        const c = [...s.cpu];
        if (c.length) c[0] += s.actions.reduce((a, x) => a + x.ms, 0);
        cpu.push(...c);
        row(rows, `frame time p95, ${m.name}, vsync (ms)`, pct(onVsync(deltas), 95), '<=', FRAME);
        longBy[m.name] = (await longTasks(page)).length - longSeen;
        longSeen += longBy[m.name];
      }
      await statsReset(page);
      const c0 = await commits(page);
      const marks: Record<string, number> = { sweep: await page.evaluate(() => performance.now()) };
      await recStart(page);
      await sweep(page);
      await waitMs(page, 300);
      let deltas = await recStop(page);
      cpu.push(...(await stats(page)).cpu);
      row(rows, 'frame time p95, hover sweep, vsync (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      row(rows, 'React commits, 20-leaf hover sweep', (await commits(page)) - c0, '==', 0);
      await statsReset(page);
      marks.scroll = await page.evaluate(() => performance.now());
      await recStart(page);
      const r = await page.evaluate(() => window.__skillsTree!.rect());
      await page.mouse.move(r.x + r.w / 2, r.y + r.h * 0.8);
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, 60);
        await waitMs(page, 40);
      }
      for (let i = 0; i < 10; i++) {
        await page.mouse.wheel(0, -60);
        await waitMs(page, 40);
      }
      deltas = await recStop(page);
      cpu.push(...(await stats(page)).cpu);
      row(rows, 'frame time p95, scroll, vsync (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      row(rows, 'main-thread JS per frame p95, transitions (ms)', pct(cpu, 95), '<=', b.cpuTrans);
      const long = await longTasks(page);
      longBy['hover sweep and scroll'] = long.length - longSeen;
      row(rows, 'long tasks > 50 ms, moves, hover sweep and scroll', long.length, '==', 0);
      record(info, `tree ${n}`, rows, { [`moveLongTasks#${info.repeatEachIndex}`]: long, [`moveLongBy#${info.repeatEachIndex}`]: longBy, [`moveMarks#${info.repeatEachIndex}`]: marks });
    });

    test(`${n}: uncapped rAF rate, idle and during every move`, async ({ browserName }, info) => {
      void browserName;
      const rows: Record<string, Row> = {};
      const un = await chromium.launch({ channel: 'chrome', headless: true, args: [...GL_ARGS, '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
      try {
        const ctx = await un.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await mockApi(page, { welcomeChecked: true, ...treeApi(n) });
        await page.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE_ID);
        await openSkillsGl(page);
        await waitMs(page, 1600);
        let a = await frameMark(page);
        await waitMs(page, 2000);
        row(rows, 'uncapped rAF rate, idle (fps)', rate(a, await frameMark(page)), '>=', b.idleFps);
        for (const m of MOVES) {
          a = await frameMark(page);
          await m.run(page);
          await waitMs(page, 700);
          row(rows, `uncapped rAF rate, ${m.name} (fps)`, rate(a, await frameMark(page)), '>=', b.transFps);
          await waitMs(page, 300);
        }
        a = await frameMark(page);
        await sweep(page);
        row(rows, 'uncapped rAF rate, hover sweep (fps)', rate(a, await frameMark(page)), '>=', b.transFps);
        record(info, `tree ${n}`, rows);
      } finally {
        await un.close();
      }
    });

    test(`${n}: 4x CPU throttle at 60 Hz, idle and focus`, async ({ page }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openSkillsGl(page);
      await waitMs(page, 1600);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await resetLong(page);
      await recStart(page);
      await waitMs(page, 3000);
      row(rows, '4x throttle: frame p95, idle, vsync (ms)', pct(onVsync(await recStop(page)), 95), '<=', FRAME);
      await recStart(page);
      await MOVES[0].run(page);
      await waitMs(page, 1200);
      row(rows, '4x throttle: frame p95, focus, vsync (ms)', pct(onVsync(await recStop(page)), 95), '<=', FRAME);
      row(rows, '4x throttle: long tasks > 50 ms', (await longTasks(page)).length, '==', 0);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      record(info, `tree ${n}`, rows);
    });

    test(`${n}: JS heap growth over 60 s idle`, async ({ page }, info) => {
      test.setTimeout(150_000);
      const rows: Record<string, Row> = {};
      await openSkillsGl(page);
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
      row(rows, 'JS heap growth over 60 s idle (MB)', (z - a) / 1048576, '<=', b.heapMB);
      record(info, `tree ${n}`, rows);
    });

    test(`${n}: no frames off screen, hidden, or reduced motion and settled`, async ({ page, browser }, info) => {
      const rows: Record<string, Row> = {};
      await openSkillsGl(page);
      await waitMs(page, 1600);
      const frames = async (p: Page) => (await stats(p)).frames;
      await page.evaluate(() => window.scrollTo(0, 3 * window.innerHeight));
      await waitMs(page, 400);
      let f0 = await frames(page);
      await waitMs(page, 2000);
      row(rows, 'frames over 2 s, tree card off screen', (await frames(page)) - f0, '==', 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await waitMs(page, 300);
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitMs(page, 400);
      f0 = await frames(page);
      await waitMs(page, 2000);
      row(rows, 'frames over 2 s, document hidden', (await frames(page)) - f0, '==', 0);
      const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const rp = await ctx.newPage();
      await mockApi(rp, { welcomeChecked: true, ...treeApi(n) });
      await rp.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE_ID);
      await openSkillsGl(rp);
      await waitMs(rp, 800);
      f0 = await frames(rp);
      await waitMs(rp, 2000);
      row(rows, 'frames over 2 s, reduced motion and settled', (await frames(rp)) - f0, '==', 0);
      await ctx.close();
      record(info, `tree ${n}`, rows);
    });
  });
}

test.describe('W07 §7 rows', () => {
  test.describe('a burst of 12 additions', () => {
    const live = liveFor(200);
    test.use({ apiOptions: treeApi(200, { live }) });
    test('0 long tasks, frame p95 at 60 Hz <= 16.7 ms', async ({ page }, info) => {
      const rows: Record<string, Row> = {};
      await instrument(page);
      await openSkillsGl(page);
      await waitMs(page, 1600);
      await resetLong(page);
      let next: GraphPayload = live.payload;
      for (let k = 0; k < 12; k++) next = withExtraSkill(next, `burst-${k}`, ['Content', 'Sales', 'Research'][k % 3], 'Scripts');
      await recStart(page);
      live.push(Array.from({ length: 12 }, (_, k) => ({ type: 'skills.created', data: { slug: `burst-${k}` } })), next);
      await page.waitForFunction(() => window.__skillsTree!.ids().includes('leaf:burst-11'), null, { timeout: 10_000 });
      await page.waitForFunction(() => {
        const g = window.__skillsTree!.growing();
        return g.running === 0 && g.pending === 0;
      }, null, { timeout: 10_000 });
      await waitMs(page, 800);
      const deltas = await recStop(page);
      const burstLong = await longTasks(page);
      row(rows, 'burst of 12: long tasks > 50 ms', burstLong.length, '==', 0);
      row(rows, 'burst of 12: frame p95, vsync 60 Hz (ms)', pct(onVsync(deltas), 95), '<=', FRAME);
      record(info, 'W07 rows', rows, { burstFrames: deltas.length, [`burstLongTasks#${info.repeatEachIndex}`]: burstLong });
    });
  });

  test('replay at 4x over skills-tree-400 (uncapped >= 60 fps, React commits <= 10 a second, 0 long tasks) and the radial to columns switch at 400 (uncapped >= 60 fps, 0 long tasks)', async ({ browserName }, info) => {
    void browserName;
    const rows: Record<string, Row> = {};
    const un = await chromium.launch({ channel: 'chrome', headless: true, args: [...GL_ARGS, '--disable-frame-rate-limit', '--disable-gpu-vsync'] });
    try {
      const ctx = await un.newContext({ baseURL: info.project.use.baseURL, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      await instrument(page);
      await mockApi(page, { welcomeChecked: true, ...treeApi(400) });
      await page.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE_ID);
      await openSkillsGl(page);
      await waitMs(page, 1600);
      // The replay: 412 timeline skills, 40 s at 1x, 10 s at 4x.
      await page.getByTestId('skills-replay-play').click();
      await page.getByTestId('skills-replay-speed-4').click();
      await page.waitForFunction(() => window.__skillsTree!.replay().playing, null, { timeout: 10_000 });
      await waitMs(page, 300);
      await resetLong(page);
      const c0 = await commits(page);
      const a = await frameMark(page);
      const t0 = Date.now();
      await waitMs(page, 5000);
      const secs = (Date.now() - t0) / 1000;
      const a1 = await frameMark(page);
      row(rows, 'replay at 4x over 400: uncapped rAF (fps)', rate(a, a1), '>=', 60);
      row(rows, 'replay at 4x over 400: React commits a second', ((await commits(page)) - c0) / secs, '<=', 10);
      await page.waitForFunction(() => !window.__skillsTree!.replay().active, null, { timeout: 30_000 });
      // The window is a.t to a1.t on the page clock. The observer delivers a long frame's entry in a later task,
      // so the replay's first frame (before the window) can arrive after resetLong, and one late in the window
      // after the 5 s: count by start time, once the replay has ended and every entry is in.
      const inWindow = (await longTasks(page)).filter((l) => l.t >= a.t && l.t <= a1.t);
      row(rows, 'replay at 4x over 400: long tasks > 50 ms', inWindow.length, '==', 0);
      record(info, 'W07 rows', {}, { replayLongTasks: await longTasks(page), replayWindow: [Math.round(a.t), Math.round(a1.t)] });
      await waitMs(page, 800);
      // Radial to columns at 400 (pinned radial first).
      await page.getByTestId('skills-filter').click();
      await page.getByTestId('skills-layout-radial').click();
      await page.keyboard.press('Escape');
      await waitMs(page, 900);
      await resetLong(page);
      await page.getByTestId('skills-filter').click();
      const b0 = await frameMark(page);
      await page.getByTestId('skills-layout-columns').click();
      await waitMs(page, 560);
      const b1 = await frameMark(page);
      row(rows, 'radial to columns at 400: uncapped rAF (fps)', rate(b0, b1), '>=', 60);
      // As above: entries by start time, once two more frames have ended and their entries' delivery task has run.
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0)))));
      const switchLong = (await longTasks(page)).filter((l) => l.t >= b0.t && l.t <= b1.t);
      row(rows, 'radial to columns at 400: long tasks > 50 ms', switchLong.length, '==', 0);
      record(info, 'W07 rows', rows, { switchLongTasks: switchLong });
    } finally {
      await un.close();
    }
  });

  test('layout in Node: radial at 400 <= 4 ms, columns at 400 <= 3 ms (median of 20); the layouts add <= 15 KB gzip to the graph chunk', async ({ browserName }, info) => {
    void browserName;
    const rows: Record<string, Row> = {};
    const h = skillsHierarchy(skillsTreeFixture(400).payload, 'domain');
    const time = (fn: () => void) => {
      fn();
      const t: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        fn();
        t.push(performance.now() - t0);
      }
      return t.sort((x, y) => x - y)[10];
    };
    row(rows, 'layout in Node: radial at 400 (ms)', time(() => skillsRadial(h, { w: 1144, h: 540 })), '<=', 4);
    row(rows, 'layout in Node: columns at 400 (ms)', time(() => skillsColumns(h, { w: 1144, h: 540 })), '<=', 3);
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/graph/layout');
    const out = await build({
      stdin: { contents: "export * from './skills-group'; export * from './skills-radial'; export * from './skills-columns';", resolveDir: root, loader: 'ts' },
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
      external: ['../types'],
    });
    const gz = gzipSync(Buffer.from(out.outputFiles[0].contents)).length / 1024;
    row(rows, 'skills layouts in the graph chunk (KB gzip)', gz, '<=', 15);
    record(info, 'W07 rows', rows);
  });
});
