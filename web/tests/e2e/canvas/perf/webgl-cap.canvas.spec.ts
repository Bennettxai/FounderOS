import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { measureWebglCap, requireChrome, writePerf } from './metrics';

/**
 * C-07: the WebGL context cap, measured by opening WebGL2 contexts in an
 * empty page (nothing else holding one) until Chrome loses one, and recorded in canvas-perf.json.
 * The terminal budget in budgets.json is at most the cap minus 4, leaving
 * room for the Brain and the Agents widget (C §3.8).
 */
test.beforeAll(() => requireChrome());

test('the WebGL context cap, and the terminal budget under it by 4', async ({ page, browser }, info) => {
  await page.goto('about:blank');
  const { cap, opened } = await measureWebglCap(page);
  const budgets = JSON.parse(readFileSync(new URL('../../../../src/canvas/lod/budgets.json', import.meta.url), 'utf8')) as { budgets: { webgl: number }; measured: { webgl_context_cap: number } };
  writePerf(info, 'webgl_cap', { cap, opened, chrome: browser.version(), budget_webgl: budgets.budgets.webgl, recorded_cap: budgets.measured.webgl_context_cap });
  console.log(`perf-canvas: WebGL context cap ${cap} (opened ${opened}); terminal budget ${budgets.budgets.webgl}`);
  expect(cap).toBeGreaterThan(4);
  expect(budgets.budgets.webgl).toBeLessThanOrEqual(cap - 4);
  // The cap budgets.json was written against is the one this Chrome has.
  expect(budgets.measured.webgl_context_cap).toBe(cap);
});
