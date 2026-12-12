import { mkdirSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { blueprint300 } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * M09-U06 (X31 budgets, SPEC §7.4) on the 300-node fixture at level 3: at
 * rest at least 100 fps, a hover sweep at least 50 fps, no long task over
 * 50 ms while the inspector opens and closes, and the dense layer on canvas
 * above 400 drawn elements. Runs in the `perf` project (rAF uncapped); the
 * numbers go to test-results/blueprint-perf.json. Run against a production
 * build with FOS_E2E_PROD=1 and FOS_E2E_PORT pointing at `vite preview`.
 */
const f = blueprint300();
test.use({ apiOptions: withBlueprint({ graph: f }), viewport: { width: 1600, height: 1000 } });
test.describe.configure({ mode: 'serial' });
const results: Record<string, number> = { nodes: f.nodes.length, edges: f.edges.length };
const PROD = process.env.FOS_E2E_PROD === '1';

async function open(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __long: number[]; __fps: (ms: number) => Promise<number> };
    w.__long = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.duration > 50) w.__long.push(e.duration);
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      // longtask is Chromium only
    }
    w.__fps = (ms: number) =>
      new Promise((resolve) => {
        const ts: number[] = [];
        const start = performance.now();
        const loop = (t: number) => {
          ts.push(t);
          if (t - start < ms) requestAnimationFrame(loop);
          else resolve(((ts.length - 1) * 1000) / (ts[ts.length - 1] - ts[0]));
        };
        requestAnimationFrame(loop);
      });
  });
  await page.goto('/blueprint?level=3');
  await expect(page.getByTestId('bp-canvas')).toBeVisible();
  await expect(page.locator('[data-layer="nodes"] [data-node]').first()).toBeAttached();
  await page.waitForTimeout(1500);
}

const fps = (page: Page, ms: number) => page.evaluate((m) => (window as unknown as { __fps: (ms: number) => Promise<number> }).__fps(m), ms);
const longTasks = (page: Page) => page.evaluate(() => (window as unknown as { __long: number[] }).__long.length);
const resetLong = (page: Page) => page.evaluate(() => ((window as unknown as { __long: number[] }).__long = []));

test('the dense layer is on canvas above 400 drawn elements', async ({ page }) => {
  await open(page);
  const root = page.getByTestId('bp-canvas');
  results.elements = Number(await root.getAttribute('data-elements'));
  expect(results.elements).toBeGreaterThan(400);
  await expect(root).toHaveAttribute('data-dense', '');
  await expect(page.locator('[data-edge]')).toHaveCount(0);
});

test('rest: 5 s idle holds at least 100 fps', async ({ page }) => {
  await open(page);
  results.rest = await fps(page, 5000);
  expect(results.rest).toBeGreaterThanOrEqual(100);
});

test('hover sweep across 20 nodes in 2 s holds at least 50 fps', async ({ page }) => {
  await open(page);
  const measure = fps(page, 2000);
  await page.evaluate(async () => {
    const nodes = [...document.querySelectorAll('[data-layer="nodes"] [data-node]')].slice(0, 20);
    for (const el of nodes) {
      el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 95));
      el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
    }
  });
  results.hover = await measure;
  expect(results.hover).toBeGreaterThanOrEqual(50);
});

test('inspector open and close, 5 times, has no long task over 50 ms', async ({ page }) => {
  await open(page);
  const agents = f.nodes.filter((n) => n.kind === 'agent').slice(0, 5);
  await resetLong(page);
  const measure = fps(page, 4000);
  for (const a of agents) {
    await page.locator(`[data-node="${a.id}"]`).first().dispatchEvent('click');
    await expect(page.getByTestId('bp-inspector')).toHaveAttribute('data-inspecting', a.id);
    await page.waitForTimeout(250);
    await page.getByTestId('bp-inspector-close').click();
    await expect(page.getByTestId('bp-inspector')).toHaveCount(0);
    await page.keyboard.press('i');
    await page.waitForTimeout(150);
  }
  results.inspector = await measure;
  results.inspectorLongTasks = await longTasks(page);
  results.productionBuild = PROD ? 1 : 0;
  // React's development build adds about 80 ms of element bookkeeping to
  // each inspector mount, so the long-task budget is held on the production
  // build (FOS_E2E_PROD=1 against `vite preview`); on the dev server the
  // count is recorded, not asserted.
  if (PROD) expect(results.inspectorLongTasks).toBe(0);
  else test.info().annotations.push({ type: 'budget', description: `dev server: ${results.inspectorLongTasks} long tasks recorded; asserted on the production build` });
});

test.afterAll(() => {
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/blueprint-perf.json', JSON.stringify(results, null, 2));
});
