import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { requireChrome, waitMs } from './gl-helpers';
import { openBrainGl, pageApi } from './brain-page-gl';

/**
 * W06-28 (no pan, no zoom), W06-34 (the scroll exit and the docked pill) and
 * W06-44 (pausing), on the real page in Chrome on the GPU.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off', apiOptions: pageApi('brain-530') });

const frames = (page: Page) => page.evaluate(() => window.__kgStats!.frames);
const hash = (page: Page) => page.evaluate(() => window.__kgStats!.positionHash);

test('W06-28: a 600 px wheel over the stage scrolls the page; ctrl+wheel and a drag leave the graph unchanged', async ({ page }) => {
  await openBrainGl(page);
  const r = await page.evaluate(() => window.__kgBrain!.stageRect());
  expect(await page.evaluate(() => (document.querySelector('[data-kg-canvas]') as HTMLCanvasElement & { onwheel: unknown }).onwheel)).toBeNull();
  const h0 = await hash(page);
  await page.mouse.move(r.x + r.w * 0.7, r.y + r.h * 0.4);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(540);
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitMs(page, 200);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -300);
  await page.keyboard.up('Control');
  await page.mouse.move(r.x + 60, r.y + 60);
  await page.mouse.down();
  await page.mouse.move(r.x + 260, r.y + 60, { steps: 10 });
  await page.mouse.up();
  await waitMs(page, 300);
  expect(await hash(page)).toBe(h0);
  expect(await page.evaluate(() => window.__kgBrain!.mode())).toBe('rest');
});

test('W06-34: the graph layer exits with the scroll; off screen the loop stops and the docked pill shows; it scrolls back to the top', async ({ page }) => {
  await openBrainGl(page);
  const layer = page.locator('[data-kg-part="graph"]');
  expect(await layer.evaluate((el) => getComputedStyle(el).getPropertyValue('animation-timeline'))).toContain('--brain-stage');
  const r = await page.evaluate(() => window.__kgBrain!.stageRect());
  // A quarter of the stage scrolled out: the layer is part way to scale 0.9, up 8%, opacity 0.55.
  await page.evaluate((y) => window.scrollTo(0, y), Math.round(r.h / 4));
  await waitMs(page, 200);
  const mid = await layer.evaluate((el) => ({ o: Number(getComputedStyle(el).opacity), scale: new DOMMatrix(getComputedStyle(el).transform).a }));
  expect(mid.o).toBeLessThan(1);
  expect(mid.o).toBeGreaterThan(0.55);
  const scale = mid.scale;
  expect(scale).toBeLessThan(1);
  expect(scale).toBeGreaterThan(0.9);
  // Fully off screen.
  await page.evaluate(() => window.scrollTo(0, 2 * innerHeight));
  await expect(page.getByTestId('brain-docked-pill')).toBeVisible();
  await waitMs(page, 400);
  const f0 = await frames(page);
  await waitMs(page, 2000);
  expect((await frames(page)) - f0, 'frames while off screen').toBe(0);
  await page.getByTestId('brain-docked-pill').click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByTestId('brain-docked-pill')).toHaveCount(0);
});

test('W06-44: with the document hidden the frame count holds over 2 s; visible again, it draws', async ({ page }) => {
  await openBrainGl(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await waitMs(page, 400);
  const f0 = await frames(page);
  await waitMs(page, 2000);
  expect((await frames(page)) - f0, 'frames while hidden').toBe(0);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => frames(page)).toBeGreaterThan(f0);
});
