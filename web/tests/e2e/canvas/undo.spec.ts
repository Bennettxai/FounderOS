import { expect, test } from '../fixtures';
import { canvas, drag, engineWindow, openWork, probes, titleBar, win } from './canvas-helpers';

/**
 * C-24 (C §3.5): Cmd Z undoes the last change (a move, a close, a rename),
 * Cmd Shift Z redoes it. Camera moves are never undone.
 */
const A = win({ x: 100, y: 100, title: 'A' });

test.use({ apiOptions: canvas({ windows: [A] }), viewport: { width: 1440, height: 900 } });

test('undo and redo a move, a close and a rename; the camera is not undone', async ({ page }) => {
  await probes(page);
  await openWork(page, 1);
  const stage = page.locator('[data-canvas-stage]');
  const p = await titleBar(page, A.id);
  await drag(page, p, { x: p.x + 200, y: p.y + 100 }, 10, { modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toMatchObject({ x: 300, y: 200 });
  await page.locator(`[data-window-id="${A.id}"] [data-window-action="close"]`).click();
  await expect.poll(async () => (await engineWindow(page, A.id)).state).toBe('docked');
  // A camera move in between is not an undo step.
  await page.mouse.move(700, 600);
  await page.mouse.wheel(0, 150);
  const cam = await page.evaluate(() => window.__eng().camera.get());
  await stage.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).state).toBe('normal');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toMatchObject({ x: 100, y: 100 });
  expect(await page.evaluate(() => window.__eng().camera.get())).toEqual(cam);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).rect).toMatchObject({ x: 300, y: 200 });
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).state).toBe('docked');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await engineWindow(page, A.id)).state).toBe('normal');
  // A rename, undone.
  await page.locator(`[data-window-id="${A.id}"] [data-window-title]`).dblclick();
  await page.getByRole('textbox', { name: 'Window title' }).fill('Renamed');
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-window-id="${A.id}"] [data-window-title]`)).toHaveText('Renamed');
  await stage.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator(`[data-window-id="${A.id}"] [data-window-title]`)).toHaveText('A');
  await expect(page.locator('[data-canvas-live]')).toHaveText(/^Undid /);
});
