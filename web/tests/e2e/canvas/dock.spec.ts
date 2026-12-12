import { expect, test } from '../fixtures';
import { canvas, engineWindow, openWork, probes, win } from './canvas-helpers';

/**
 * C-22 (C §3.5): Minimize puts a chip in the dock strip (bottom left); the
 * window leaves the plane and its renderer is cold; the chip restores it
 * to its last rect.
 */
const M = win({ x: 300, y: 180, w: 420, h: 320, title: 'Scratch' });
const O = win({ x: 800, y: 180, title: 'Other' });

test.use({ apiOptions: canvas({ windows: [M, O] }), viewport: { width: 1440, height: 900 } });

test('the chip appears; restore returns the last rect; a minimized window is cold', async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
  const f = page.locator(`[data-window-id="${M.id}"]`);
  await expect(f).toHaveAttribute('data-level', 'hot');
  await f.locator('[data-window-action="minimize"]').click();
  const chip = page.locator(`[data-dock-chip="${M.id}"]`);
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAccessibleName('Restore Scratch');
  await expect(f).toBeHidden();
  await expect(f).toHaveAttribute('data-level', 'cold');
  expect((await engineWindow(page, M.id)).state).toBe('minimized');
  // Bottom left of the stage, above the conductor bar's safe area.
  const dock = (await page.locator('[data-canvas-dock]').boundingBox())!;
  const stage = (await page.locator('[data-canvas-stage]').boundingBox())!;
  expect(dock.x - stage.x).toBeLessThan(stage.width / 2);
  expect(dock.y + dock.height).toBeLessThanOrEqual(stage.y + stage.height);
  await chip.click();
  await expect(f).toBeVisible();
  await expect(chip).toHaveCount(0);
  const w = await engineWindow(page, M.id);
  expect(w.state).toBe('normal');
  expect(w.rect).toEqual(M.rect);
  await expect(f).toHaveAttribute('data-level', 'hot');
  // M from the keyboard minimizes the selection.
  await page.evaluate((id) => window.__eng().select([id]), O.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('m');
  await expect(page.locator(`[data-dock-chip="${O.id}"]`)).toBeVisible();
});
