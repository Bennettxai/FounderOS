import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, engineWindow, openWork, probes, titleBar, win } from './canvas-helpers';

/**
 * C-25 (C §3.6), with the coordinator's fix of 2026-12-11: window keys work
 * when the canvas has focus, not a window's content. A click on content
 * that can't take focus leaves focus on the window's frame; while that
 * window is active its frame counts as content, so `/`, M, Delete and the
 * arrows reach the content (P's scoped keys, CR75) and the canvas neither
 * acts on them nor prevents them. A press on the title bar keeps focus on
 * the canvas, so window keys act on that window.
 */
// A reserved kind's frame: "Not available yet", nothing in it can take focus.
const R = win({ kind: 'whatsapp', x: 120, y: 120, w: 440, h: 360, title: 'Messages' });
const O = win({ x: 700, y: 120, title: 'Other' });

test.use({ apiOptions: canvas({ windows: [R, O] }), viewport: { width: 1440, height: 900 } });

/** Keys as the page sees them after React (the canvas handles them at the root): [key, defaultPrevented]. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __keys: [string, boolean][] };
    w.__keys = [];
    document.addEventListener('keydown', (e) => w.__keys.push([e.key, e.defaultPrevented]));
  });
  return () => page.evaluate(() => (window as unknown as { __keys: [string, boolean][] }).__keys);
}

test("keys typed after a click on a window's content go to the content, not the canvas", async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  const keys = await record(page);
  const f = page.locator(`[data-window-id="${R.id}"]`);
  // The content: the first click goes to the inert layer, which focuses the window and gives its content input.
  const c = (await f.locator('[data-window-content]').boundingBox())!;
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await expect(f).toHaveAttribute('data-active', '');
  expect(await page.evaluate(() => document.activeElement?.closest('[data-window]')?.getAttribute('data-window-id'))).toBe(R.id);
  for (const k of ['m', 'Delete', 'ArrowRight', '=']) await page.keyboard.press(k);
  const w = await engineWindow(page, R.id);
  expect(w.state).toBe('normal');
  expect(w.rect).toEqual(R.rect);
  expect(await page.evaluate(() => window.__eng().camera.get().zoom)).toBe(1);
  // None was taken by the canvas: each reached the page unprevented, for the content's own handler.
  expect(await keys()).toEqual([
    ['m', false],
    ['Delete', false],
    ['ArrowRight', false],
    ['=', false],
  ]);
  // `/` isn't the canvas's either while the content has input.
  await page.keyboard.press('/');
  await expect.poll(() => keys().then((k) => k.find(([key]) => key === '/'))).toEqual(['/', false]);
  // Escape leaves the content; window keys act again.
  await page.keyboard.press('Escape');
  await expect(f).not.toHaveAttribute('data-active', '');
  await page.keyboard.press('m');
  await expect.poll(async () => (await engineWindow(page, R.id)).state).toBe('minimized');
});

test('a press on the title bar keeps window keys on the canvas', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  const p = await titleBar(page, O.id);
  await page.mouse.click(p.x, p.y);
  expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-canvas-stage'))).toBe(true);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await engineWindow(page, O.id)).rect.y).toBe(O.rect.y + 16);
  await page.keyboard.press('Delete');
  await expect.poll(async () => (await engineWindow(page, O.id)).state).toBe('docked');
});
