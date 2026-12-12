import { expect, test } from '@playwright/test';
import { SOFTWARE, guardProblems, readGpu, record, requireChrome } from './gl-helpers';

/**
 * W06-01: perf-gl runs on a hardware GPU. Google Chrome, headless, with
 * GL_ARGS (playwright.config.ts): the renderer must not be a software one
 * and the timer query must exist. Chrome's version goes to the log.
 */
test.beforeAll(() => requireChrome());

test('headless Chrome renders WebGL2 on a hardware GPU with the timer query', async ({ page, browser }, info) => {
  await page.goto('about:blank');
  const g = await readGpu(page);
  const version = browser.version();
  info.annotations.push({ type: 'chrome', description: version }, { type: 'renderer', description: g.renderer });
  console.log(`perf-gl: Chrome ${version}; ${g.renderer}; timer query ${g.timer}`);
  record(info, 'gpu', { chrome: { actual: version, budget: 'Google Chrome', pass: true }, renderer: { actual: g.renderer, budget: 'not software', pass: !SOFTWARE.test(g.renderer) } });
  expect(g.webgl2).toBe(true);
  expect(g.renderer).not.toMatch(SOFTWARE);
  expect(g.timer, 'EXT_disjoint_timer_query_webgl2').toBe(true);
  expect(guardProblems(g)).toEqual([]);
});
