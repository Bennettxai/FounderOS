import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { canvas, drag, engineWindow, openWork, opsRequests, probes, stageBox, titleBar, win } from './canvas-helpers';

/**
 * C-19: selection. A click selects one window, Shift click adds, a Shift
 * drag on the background draws a marquee, Cmd A selects all, and dragging
 * one selected window moves the whole selection as one batch.
 */
const A = win({ x: 60, y: 60, w: 300, h: 200, title: 'A' });
const B = win({ x: 420, y: 60, w: 300, h: 200, title: 'B' });
const C = win({ x: 60, y: 320, w: 300, h: 200, title: 'C' });
const D = win({ x: 800, y: 420, w: 300, h: 200, title: 'D' });

test.use({ apiOptions: canvas({ windows: [A, B, C, D] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 4);
});

const selected = (page: Page) => page.locator('[data-window][data-selected]').evaluateAll((els) => els.map((e) => e.getAttribute('data-window-title') ?? e.getAttribute('aria-label')).sort());

test('click selects, Shift click adds and removes', async ({ page }) => {
  await page.mouse.click(...Object.values(await titleBar(page, A.id)) as [number, number]);
  await expect.poll(() => selected(page)).toEqual(['A']);
  await page.keyboard.down('Shift');
  await page.mouse.click(...Object.values(await titleBar(page, B.id)) as [number, number]);
  await page.mouse.click(...Object.values(await titleBar(page, C.id)) as [number, number]);
  await page.keyboard.up('Shift');
  await expect.poll(() => selected(page)).toEqual(['A', 'B', 'C']);
  await page.keyboard.down('Shift');
  await page.mouse.click(...Object.values(await titleBar(page, B.id)) as [number, number]);
  await page.keyboard.up('Shift');
  await expect.poll(() => selected(page)).toEqual(['A', 'C']);
  // A click on the background clears it.
  const s = await stageBox(page);
  await page.mouse.click(s.x + 1150, s.y + 200);
  await expect.poll(() => selected(page)).toEqual([]);
});

test('a Shift drag on the background is a marquee', async ({ page }) => {
  const s = await stageBox(page);
  // From the empty space right of B, down and left across B and A's lower halves and C's top.
  await drag(page, { x: s.x + 760, y: s.y + 150 }, { x: s.x + 200, y: s.y + 360 }, 12, { modifiers: ['Shift'] });
  await expect.poll(() => selected(page)).toEqual(['A', 'B', 'C']);
  await expect(page.locator('[data-canvas-marquee]')).toBeHidden();
  await expect(page.locator('[data-canvas-live]')).toHaveText('3 windows selected');
});

test('Cmd A selects all', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await expect.poll(() => selected(page)).toEqual(['A', 'B', 'C', 'D']);
});

test('dragging one selected window moves the selection, as one batch', async ({ page, api }) => {
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+a');
  const n = opsRequests(api).length;
  const p = await titleBar(page, D.id);
  await drag(page, p, { x: p.x + 40, y: p.y + 30 }, 10, { modifiers: ['ControlOrMeta'] });
  await expect.poll(() => opsRequests(api).length - n).toBe(1);
  const rects = (opsRequests(api).at(-1)!.body as { ops: Array<{ id: string; p: { rect?: unknown } }> }).ops.filter((o) => o.p.rect).map((o) => o.id).sort();
  expect(rects).toEqual([A.id, B.id, C.id, D.id].sort());
  for (const w of [A, B, C, D]) expect((await engineWindow(page, w.id)).rect).toMatchObject({ x: w.rect.x + 40, y: w.rect.y + 30 });
});
