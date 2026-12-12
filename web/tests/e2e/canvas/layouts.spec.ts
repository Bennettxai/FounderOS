import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { addMenu, openWork, win } from './helpers';

/**
 * C-62 (C §3.11): saved layouts from the top bar's Layouts menu. Save
 * current, apply (one batch on the server: the windows it names take their
 * rects, a window it doesn't name is shelf-packed to the right of its box),
 * delete. The 50 cap and the batch itself are TestLayoutsCRUD,
 * TestLayoutApplyOneBatch and TestLayoutCap50.
 */

const A = win('notes', { x: 40, y: 40, w: 400, h: 300, title: 'Plan' });
const B = win('notes', { x: 480, y: 40, w: 400, h: 300, title: 'Copy' });
test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [A, B] }) });

/** A window's world position, from its transform (the engine writes translate3d in world units). */
async function pos(page: Page, title: string) {
  const t = await page.locator(`[data-window][aria-label="${title}"]`).evaluate((el) => (el as HTMLElement).style.transform);
  const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(t)!;
  return { x: Number(m[1]), y: Number(m[2]) };
}

test('save, move, apply restores the rects and packs a new window to the right; delete', async ({ page, api }) => {
  await openWork(page);
  await page.locator('[data-layouts-menu]').click();
  await page.getByRole('menuitem', { name: 'Save current layout' }).click();
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/layouts')).length).toBe(1);

  // Move Plan by its title bar; open a third window the layout doesn't name.
  const bar = (await page.locator(`[data-window][aria-label="Plan"] [data-window-title]`).boundingBox())!;
  await page.mouse.move(bar.x + 20, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + 220, bar.y + 300, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await pos(page, 'Plan')).y).toBeGreaterThan(200);
  const menu = await addMenu(page, 'Widgets');
  await menu.locator('[data-add-kind="notes"]').click();
  await expect(page.locator('[data-window]')).toHaveCount(3);

  await page.locator('[data-layouts-menu]').click();
  await page.getByRole('menuitem', { name: 'Apply Layout 1' }).click();
  await expect.poll(() => api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/apply')).length).toBe(1);
  await expect.poll(() => pos(page, 'Plan')).toEqual({ x: 40, y: 40 });
  expect(await pos(page, 'Copy')).toEqual({ x: 480, y: 40 });
  // The new window sits right of the layout's box (Copy's right edge plus the 24 gap).
  await expect.poll(async () => (await pos(page, 'Notes')).x).toBeGreaterThanOrEqual(480 + 400 + 24);

  await page.locator('[data-layouts-menu]').click();
  await page.getByRole('menuitem', { name: 'Delete Layout 1' }).click();
  await expect.poll(() => api.calls.filter((c) => c.method === 'DELETE' && /\/layouts\//.test(c.url.pathname)).length).toBe(1);
  await page.locator('[data-layouts-menu]').click();
  await expect(page.getByRole('menuitem', { name: /Layout 1/ })).toHaveCount(0);
});
