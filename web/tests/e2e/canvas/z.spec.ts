import { expect, test } from '../fixtures';
import { canvas, crossSiteFrames, domMoves, frameUrl, iframeLoads, openWork, probes, win } from './canvas-helpers';

/**
 * C-15 (C §3.2): bring to front changes z-index by rank and never moves a
 * DOM node (a move would reload an iframe and drop focus). Over 50
 * bring-to-front clicks a MutationObserver sees 0 childList moves of
 * [data-window], and iframe load counts don't change.
 */
// A staircase: each window overlaps the next, and each title bar's middle-left (x + 200) is clear of every other window.
const ws = [
  win({ x: 40, y: 40, w: 360, h: 260, title: 'One' }),
  win({ kind: 'browser_embed', x: 300, y: 100, w: 360, h: 260, title: 'Two', props: { url: frameUrl(1) } }),
  win({ x: 560, y: 160, w: 360, h: 260, title: 'Three' }),
  win({ kind: 'browser_embed', x: 820, y: 220, w: 360, h: 260, title: 'Four', props: { url: frameUrl(2) } }),
];

test.use({ apiOptions: canvas({ windows: ws }), viewport: { width: 1440, height: 900 }, bypassCSP: true });

test('50 bring-to-front clicks: 0 childList moves, no iframe reload, z-index by rank', async ({ page }) => {
  await probes(page);
  await crossSiteFrames(page);
  await openWork(page, 4);
  await expect.poll(() => iframeLoads(page)).toBe(2);
  const loads = await iframeLoads(page);
  const moves = await domMoves(page);
  const order0 = await page.locator('[data-window]').evaluateAll((els) => els.map((e) => e.getAttribute('data-window-id')));
  for (let i = 0; i < 50; i++) {
    const w = ws[(i * 3) % ws.length]!;
    const bar = (await page.locator(`[data-window-id="${w.id}"] [data-window-titlebar]`).boundingBox())!;
    await page.mouse.click(bar.x + 200, bar.y + bar.height / 2);
    // The clicked window is on top: the highest z-index of all.
    await expect
      .poll(() => page.locator('[data-window]').evaluateAll((els, id) => {
        const z = (e: Element) => Number((e as HTMLElement).style.zIndex);
        const mine = els.find((e) => e.getAttribute('data-window-id') === id)!;
        return els.every((e) => e === mine || z(e) < z(mine));
      }, w.id))
      .toBe(true);
  }
  expect(await domMoves(page), 'childList moves of [data-window]').toBe(moves);
  expect(await iframeLoads(page), 'iframe loads').toBe(loads);
  const order1 = await page.locator('[data-window]').evaluateAll((els) => els.map((e) => e.getAttribute('data-window-id')));
  expect(order1).toEqual(order0);
  // z-index is a rank: 1..n, no gaps.
  const zs = await page.locator('[data-window]').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).style.zIndex)).sort((a, b) => a - b));
  expect(zs).toEqual([1, 2, 3, 4]);
});
