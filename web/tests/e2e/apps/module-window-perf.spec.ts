import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { withSkills } from '../mocks/skills';
import { TREE } from '../skills-tree-seed';
import { loadCanvasApi } from '../canvas/canvas-helpers';
import { gotoWork } from './helpers';

// P-15 (P-apps.md §6.1, §11): module windows against their budgets. With one
// window per module page (15) open and live, the JS heap grows at most 80 MB
// over the empty canvas; a window paints within 300 ms at p95 once its chunk
// is cached; and each page's declared live_cost matches whether it creates a
// WebGL context (with data behind it: the skills tree is seeded). This runs on the dev server with the mocked API; the gate
// runs it on the production build (CR27's quiet-machine rule), and C's
// scenario A budgets, once C's perf scenarios run on the engine, win where
// tighter.

const here = dirname(fileURLToPath(import.meta.url));
const DIR = join(here, '../../../../desktop/backend-go/internal/founderos/modules/manifests');
type P = { ref: string; path: string; w: number; h: number; live: string };
const PAGES: P[] = readdirSync(DIR).flatMap((f) => {
  const m = JSON.parse(readFileSync(join(DIR, f), 'utf8')) as { id: string; routes: { path: string }[]; windows: { kind: string; page: string; default: { w: number; h: number }; live_cost?: string }[] };
  const plain = m.routes.map((r) => r.path).filter((p) => !p.includes('$'));
  return m.windows
    .filter((w) => w.kind === 'module')
    .map((w) => ({ ref: `${m.id}:${w.page}`, path: plain.find((p) => p.split('/').pop() === w.page) ?? plain[0], w: w.default.w, h: w.default.h, live: w.live_cost ?? 'none' }));
});

test.use({ viewport: { width: 2400, height: 1400 }, apiOptions: withSkills(TREE, withCanvas({ windows: [] })), launchOptions: { args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] } });
test.setTimeout(180_000);

async function heapMB(page: Page) {
  return page.evaluate(async () => {
    (window as unknown as { gc?: () => void }).gc?.();
    await new Promise((r) => setTimeout(r, 200));
    return (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize / 1048576;
  });
}

/** Open one module window at a world point; ms from the call to its page's first paint. */
async function openTimed(page: Page, p: P, at: { x: number; y: number }) {
  return page.evaluate(
    async ({ p, at }) => {
      const t0 = performance.now();
      const w = await window.__fosCanvas.openWindow({ kind: 'module', ref: { type: 'module_page', id: p.ref }, props: { path: p.path }, title: p.ref, size: { w: p.w, h: p.h } } as never, at);
      await new Promise<void>((resolve) => {
        const tick = () => {
          const root = document.querySelector(`[data-window-id="${w.id}"]`);
          if (root?.querySelector('[data-module], [data-testid="bp-ask"]')) requestAnimationFrame(() => resolve());
          else requestAnimationFrame(tick);
        };
        tick();
      });
      return { id: w.id, ms: performance.now() - t0 };
    },
    { p, at },
  );
}

test('15 module windows: heap within 80 MB of the empty canvas, paint p95 within 300 ms cached, live_cost matches WebGL use', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __gl: Record<string, number>; __glWindow: () => string };
    w.__gl = {};
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === 'webgl' || type === 'webgl2') {
        const id = this.closest('[data-module-window]')?.getAttribute('data-module-window') ?? 'outside';
        w.__gl[id] = (w.__gl[id] ?? 0) + 1;
      }
      return (orig as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof orig;
  });
  await gotoWork(page);
  await loadCanvasApi(page);
  const empty = await heapMB(page);

  // First pass: load every page's chunk (each window opened, then closed).
  for (const [i, p] of PAGES.entries()) {
    const { id } = await openTimed(page, p, { x: 40 + (i % 5) * 20, y: 40 });
    await page.evaluate((wid) => window.__fosCanvas.activeEngine()!.deleteWindows([wid]), id);
  }
  // Second pass, chunks cached: 15 windows laid out at zoom 0.6 so all are on screen and live.
  await page.evaluate(() => window.__eng().camera.set({ zoom: 0.6, x: 0, y: 0 }));
  // Let the camera settle (LOD promotions wait 150 ms after it, C §3.7) before timing.
  await page.waitForTimeout(500);
  const times: number[] = [];
  const byRef: string[] = [];
  for (const [i, p] of PAGES.entries()) {
    const r = await openTimed(page, p, { x: (i % 5) * 1150, y: Math.floor(i / 5) * 800 });
    times.push(r.ms);
    byRef.push(`${p.ref} ${r.ms.toFixed(0)}`);
  }
  await page.waitForTimeout(1500);
  const live = await heapMB(page);
  // Two more cached opens of every page (45 samples in all), so one slow frame isn't the p95.
  for (let round = 0; round < 2; round++) {
    for (const p of PAGES) {
      const r = await openTimed(page, p, { x: 0, y: 2600 });
      times.push(r.ms);
      await page.evaluate((wid) => window.__fosCanvas.activeEngine()!.deleteWindows([wid]), r.id);
    }
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(`heap empty ${empty.toFixed(1)} MB, with 15 windows ${live.toFixed(1)} MB; first cached paint ms ${byRef.join(', ')}`);
  expect.soft(live - empty, 'JS heap growth (MB)').toBeLessThanOrEqual(80);
  expect.soft(p95, `paint p95 over ${times.length} cached opens (ms)`).toBeLessThanOrEqual(300);

  const gl = await page.evaluate(() => (window as unknown as { __gl: Record<string, number> }).__gl);
  for (const p of PAGES) expect.soft(!!gl[p.ref], `${p.ref} declares live_cost ${p.live}`).toBe(p.live === 'webgl');
});
