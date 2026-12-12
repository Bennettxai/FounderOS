import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { LAB_API, labOptions } from './lab-helpers';

/**
 * W10-26: the widgets' performance on Today. Runs in the `perf` project (one
 * worker, rAF uncapped), after the parallel run.
 *
 * - Today's layout shift stays under 0.05 from the first load to the page
 *   settled (the signature row's skeleton has the widgets' final size).
 * - While nothing moves, the signature row neither mutates its DOM nor runs a
 *   long task: no React render per frame.
 * - The creator network (the kit's Network3D) at 150 nodes: at most 4 ms of
 *   script per frame at p95 while it turns, no long task, and 0 frames when
 *   paused (hover), offscreen or in a hidden tab. A frame is an animation
 *   frame callback that draws the network's canvas, timed from outside.
 */
test.use({ apiOptions: labOptions(), viewport: { width: 1440, height: 900 } });

test('Today: layout shift under 0.05 from load to settled', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number; __shifts: { v: number; at: number }[] };
    w.__cls = 0;
    w.__shifts = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (e.hadRecentInput) continue;
        w.__cls += e.value;
        w.__shifts.push({ v: e.value, at: Math.round(e.startTime) });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  });
  // One warm-up load so the dev server's first module compile isn't measured.
  await page.goto('/lab');
  await expect(page.getByTestId('network-card')).toHaveAttribute('data-state', 'ready');
  const runs: number[] = [];
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(page.getByTestId('network-card')).toHaveAttribute('data-state', 'ready');
    await page.waitForTimeout(1200);
    runs.push(await page.evaluate(() => (window as unknown as { __cls: number }).__cls));
  }
  console.log(`LAB_TODAY_CLS ${runs.map((r) => r.toFixed(4)).join(',')}`);
  test.info().annotations.push({ type: 'cls', description: runs.map((r) => r.toFixed(4)).join(', ') });
  for (const r of runs) expect(r).toBeLessThan(0.05);
});

test('Today at rest: the signature row makes no DOM change and no long task over 3 s', async ({ page }) => {
  await page.goto('/lab');
  await expect(page.getByTestId('chart-card')).toHaveAttribute('data-state', 'ready');
  await page.waitForTimeout(1500);
  const r = await page.evaluate(
    () =>
      new Promise<{ mutations: number; longTasks: number }>((resolve) => {
        let mutations = 0;
        let longTasks = 0;
        const row = document.querySelector('[data-layout="lab-top.band"]')!;
        const mo = new MutationObserver((ms) => (mutations += ms.length));
        mo.observe(row, { subtree: true, childList: true, attributes: true, characterData: true });
        const po = new PerformanceObserver((l) => (longTasks += l.getEntries().length));
        po.observe({ type: 'longtask' });
        setTimeout(() => {
          mo.disconnect();
          po.disconnect();
          resolve({ mutations, longTasks });
        }, 3000);
      }),
  );
  console.log(`LAB_TODAY_IDLE mutations=${r.mutations} long_tasks=${r.longTasks}`);
  expect(r).toEqual({ mutations: 0, longTasks: 0 });
});

/** Today with a 150-creator network: the fork's full world, its network swapped for 150 nodes on the sphere with 3 links each. */
function today150(): string {
  const w = JSON.parse(readFileSync(fileURLToPath(new URL('../../../desktop/backend-go/internal/founderos/cintel/testdata/worlds/full.json', import.meta.url)), 'utf8')) as { pages: { today: { hero_graphs: { network: Record<string, unknown> } } } };
  const n = 150;
  const golden = Math.PI * (3 - Math.sqrt(5));
  const nodes = Array.from({ length: n }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const k = Math.max(0, 9 - Math.floor(i / 16));
    return { id: `00000000-0000-4000-8001-${String(1000 + i).padStart(12, '0')}`, handle: `@c${i}`, name: `@c${i}`, platform: 'instagram', breakouts: k, hot: i % 7 === 0, topic: null, href: `/lab/breakouts?creator=x${i}&days=30`, title: `@c${i}: ${k} breakouts in 30 days`, size: k / 9, labelled: i < 3, x: Math.cos(golden * i) * r, y, z: Math.sin(golden * i) * r };
  });
  const edges: { a: number; b: number; kind: string; w: number }[] = [];
  for (let i = 0; i < n; i++) for (const d of [1, 7, 23]) if (i + d < n) edges.push({ a: i, b: i + d, kind: 'topic', w: ((i * d) % 10) / 10 });
  const net = w.pages.today.hero_graphs.network;
  Object.assign(net, { nodes, edges, drawn: n, total: n, max_breakouts: 9 });
  return JSON.stringify(w.pages.today);
}

/**
 * Counts the network's frames from outside the kit: every animation frame
 * callback is timed, and one that clears a canvas inside the network is a
 * frame of it.
 */
function countFrames() {
  const w = window as unknown as { __labNet: { frames: number; costs: number[]; drew: boolean } };
  w.__labNet = { frames: 0, costs: [], drew: false };
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (this: CanvasRenderingContext2D, ...a: [number, number, number, number]) {
    if (this.canvas.closest?.('[data-slot="network-3d"]')) w.__labNet.drew = true;
    return clear.apply(this, a);
  };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((t) => {
      w.__labNet.drew = false;
      const t0 = performance.now();
      cb(t);
      if (w.__labNet.drew) {
        w.__labNet.frames++;
        w.__labNet.costs.push(performance.now() - t0);
      }
    });
}

async function stats(page: Page) {
  return page.evaluate(() => {
    const s = (window as unknown as { __labNet: { frames: number; costs: number[] } }).__labNet;
    return { frames: s.frames, costs: [...s.costs] };
  });
}

test.describe('the network at 150 nodes', () => {
  test.beforeEach(async ({ page }) => {
    const body = today150();
    await page.addInitScript(countFrames);
    await page.route(new RegExp(`${LAB_API}/pages/today`), (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': route.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true' }, body }));
  });

  test('turning: at most 4 ms of script per frame at p95, no long task', async ({ page }) => {
    await page.goto('/lab');
    const stage = page.getByTestId('network-stage');
    await expect(stage).toHaveAttribute('data-turning', 'true');
    await page.mouse.move(5, 5);
    await page.waitForTimeout(1000);
    await page.evaluate(() => Object.assign((window as unknown as { __labNet: object }).__labNet, { frames: 0, costs: [] }));
    const longTasks = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let n = 0;
          const po = new PerformanceObserver((l) => (n += l.getEntries().length));
          po.observe({ type: 'longtask' });
          setTimeout(() => {
            po.disconnect();
            resolve(n);
          }, 3000);
        }),
    );
    const s = await stats(page);
    const sorted = [...s.costs].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    console.log(`LAB_NETWORK_150 frames=${s.costs.length} p95_ms=${p95.toFixed(2)} median_ms=${(sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(2)} long_tasks=${longTasks}`);
    test.info().annotations.push({ type: 'network-150', description: `${s.costs.length} frames in 3 s, p95 ${p95.toFixed(2)} ms, long tasks ${longTasks}` });
    expect(s.costs.length, 'it draws while turning').toBeGreaterThan(30);
    expect(p95).toBeLessThanOrEqual(4);
    expect(longTasks).toBe(0);
  });

  test('0 frames while paused (hover), offscreen or hidden', async ({ page }) => {
    await page.goto('/lab');
    const stage = page.getByTestId('network-stage');
    await expect(stage).toHaveAttribute('data-turning', 'true');
    const box = (await stage.boundingBox())!;
    const idleFrames = async (label: string) => {
      await page.waitForTimeout(900);
      const a = (await stats(page)).frames;
      await page.waitForTimeout(1200);
      const b = (await stats(page)).frames;
      console.log(`LAB_NETWORK_PAUSED ${label} frames=${b - a}`);
      expect(b - a, label).toBe(0);
    };
    await page.mouse.move(box.x + 4, box.y + 4);
    await expect(stage).toHaveAttribute('data-turning', 'false');
    await idleFrames('hover');
    await page.mouse.move(5, 5);
    await expect(stage).toHaveAttribute('data-turning', 'true');
    await page.getByTestId('pipeline').scrollIntoViewIfNeeded();
    await expect(stage).toHaveAttribute('data-turning', 'false');
    await idleFrames('offscreen');
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(stage).toHaveAttribute('data-turning', 'true');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(stage).toHaveAttribute('data-turning', 'false');
    await idleFrames('hidden');
  });
});
