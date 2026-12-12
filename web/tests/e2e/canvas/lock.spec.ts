import { expect, test } from '../fixtures';
import { canvas, drag, engineWindow, openWork, probes, titleBar, win } from './canvas-helpers';

/**
 * C-21 (C §3.5): a locked window can't be moved, resized or closed by
 * pointer or key, shows a lock glyph, and arrange leaves it where it is.
 */
const L = win({ x: 200, y: 150, w: 400, h: 300, title: 'Pinned' });
const O = win({ x: 900, y: 500, w: 300, h: 200, title: 'Other' });

test.use({ apiOptions: canvas({ windows: [L, O] }), viewport: { width: 1440, height: 900 } });

test('no move, resize or close by pointer or key; arrange leaves it put', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  const f = page.locator(`[data-window-id="${L.id}"]`);
  // Lock from the ··· menu.
  await f.locator('[data-window-action="menu"]').click();
  await page.locator(`[data-window-menu="${L.id}"] [data-menu="lock"]`).click();
  await expect(f).toHaveAttribute('data-locked', '');
  await expect(f.locator('[data-window-lock]')).toBeVisible();
  // Pointer: the title bar doesn't drag, no resize handles, Close is disabled.
  const p = await titleBar(page, L.id);
  await drag(page, p, { x: p.x + 150, y: p.y + 100 });
  expect((await engineWindow(page, L.id)).rect).toEqual(L.rect);
  await expect(f.locator('[data-resize-handle]')).toHaveCount(0);
  await expect(f.locator('[data-window-action="close"]')).toBeDisabled();
  // Keys: arrows, Alt arrows, Delete.
  await page.evaluate((id) => window.__eng().select([id]), L.id);
  await page.locator('[data-canvas-stage]').focus();
  for (const k of ['ArrowRight', 'Shift+ArrowDown', 'Alt+ArrowRight', 'Delete', 'Backspace']) await page.keyboard.press(k);
  await page.waitForTimeout(200);
  const w = await engineWindow(page, L.id);
  expect(w.rect).toEqual(L.rect);
  expect(w.state).toBe('normal');
  // Arrange moves the other window, not this one.
  await page.locator('[data-canvas-zoom-pill] [data-zoom="arrange"]').click();
  await expect.poll(async () => (await engineWindow(page, O.id)).rect).not.toEqual(O.rect);
  expect((await engineWindow(page, L.id)).rect).toEqual(L.rect);
  // Cmd Shift L unlocks; then it moves.
  await page.evaluate((id) => window.__eng().select([id]), L.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ControlOrMeta+Shift+l');
  await expect(f).not.toHaveAttribute('data-locked', '');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await engineWindow(page, L.id)).rect.x).toBe(L.rect.x + 16);
});
