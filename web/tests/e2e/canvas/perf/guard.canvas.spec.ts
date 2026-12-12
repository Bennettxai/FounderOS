import { expect, test } from '@playwright/test';
import { SOFTWARE, guardProblems, readGpu } from '../../gl/gl-helpers';
import { processInfo, requireChrome, writePerf } from './metrics';
import { openEngine } from './engine';

/**
 * C-01: perf-canvas runs in headless Google Chrome on a hardware GPU
 * (W06-01's guard: WebGL2, not a software renderer, the timer query), and
 * every fixture iframe is an out-of-process frame (CDP Target.getTargets),
 * each on its own site and so in its own renderer process.
 * Without Chrome it fails, never skips.
 */
test.beforeAll(() => requireChrome());

test('headless Chrome renders on a hardware GPU', async ({ page, browser }, info) => {
  await page.goto('about:blank');
  const g = await readGpu(page);
  writePerf(info, 'guard', { chrome: browser.version(), renderer: g.renderer, vendor: g.vendor, timer: g.timer });
  console.log(`perf-canvas: Chrome ${browser.version()}; ${g.renderer}`);
  expect(g.renderer).not.toMatch(SOFTWARE);
  expect(guardProblems(g)).toEqual([]);
  // A real device scale factor of 2 at 1440 x 900, not an emulated one (playwright.config.ts says why).
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([1440, 900, 2]);
});

test('the scale factor is Chrome\'s own, never CDP emulation', ({ browserName }, info) => {
  expect(browserName).toBe('chromium');
  // Under emulation xterm.js's WebGL renderer draws every cell at twice its size (found 2026-12-11), which
  // would measure the wrong thing. The project runs with no viewport and --force-device-scale-factor=2.
  const use = info.project.use as { viewport?: unknown; deviceScaleFactor?: number; launchOptions?: { args?: string[] } };
  expect(use.viewport).toBeNull();
  expect(use.deviceScaleFactor).toBeUndefined();
  expect(use.launchOptions?.args).toContain('--force-device-scale-factor=2');
});

test('each fixture iframe is an out-of-process frame in its own renderer', async ({ page, browser }) => {
  // Scenario A on the engine mounts all six embeds (hot or warm at the fixture's fit).
  const state = await openEngine(page, 'scenario-a');
  expect(state.iframeUrls).toHaveLength(6);
  expect(state.stats.iframeLoads).toBe(6);
  const cdp = await page.context().newCDPSession(page);
  const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { type: string; url: string }[] };
  const oopifs = targetInfos.filter((t) => t.type === 'iframe').map((t) => t.url);
  for (const url of state.iframeUrls) expect(oopifs, `out-of-process: ${url}`).toContain(url);
  expect(new Set(oopifs.filter((u) => state.iframeUrls.includes(u))).size).toBe(6);
  // Six sites, six processes, plus the page's own renderer.
  expect((await processInfo(browser)).renderers).toBeGreaterThanOrEqual(7);
});
