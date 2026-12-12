import { expect, test } from '../fixtures';
import { box, camera, canvas, crossSiteFrames, frameUrl, frames, openWork, probes, titleBar, win } from './canvas-helpers';

/**
 * C-14 (C §3.2): the pointer shield and the inert layer. While a drag runs
 * no iframe takes the pointer, so a drag across three cross-site embeds
 * ends where the pointer is. An unfocused window's content sits under an
 * inert layer, so the wheel over it pans the canvas; once focused, its
 * content takes the wheel.
 */
const N = win({ x: 20, y: 20, w: 300, h: 240, title: 'Mover' });
const E = [1, 2, 3].map((i) => win({ kind: 'browser_embed', x: 360 + (i - 1) * 330, y: 20, w: 310, h: 360, title: `Embed ${i}`, props: { url: frameUrl(i) } }));

test.use({ apiOptions: canvas({ windows: [N, ...E] }), viewport: { width: 1440, height: 900 }, bypassCSP: true });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await crossSiteFrames(page);
  await openWork(page, 4);
  for (const [i, e] of E.entries()) await expect(page.locator(`[data-window-id="${e.id}"] iframe`), `embed ${i + 1}`).toHaveCount(1);
  await expect.poll(() => page.frames().filter((f) => /^http:\/\/f\d\.localhost/.test(f.url())).length).toBe(3);
});

test('a drag across 3 cross-site iframes ends within 1 px of the pointer', async ({ page }) => {
  const start = await titleBar(page, N.id);
  const b0 = await box(page, N.id);
  const end = { x: start.x + 1000, y: start.y + 140 };
  // Cmd (Ctrl elsewhere) holds snapping off, so the window follows the pointer exactly.
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  const steps = 40;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(start.x + ((end.x - start.x) * i) / steps, start.y + ((end.y - start.y) * i) / steps);
    await frames(page, 1);
    // Mid-drag, the shield is up: no iframe takes the pointer.
    if (i === steps / 2) {
      await expect(page.locator('[data-canvas-stage]')).toHaveClass(/is-interacting/);
      const pe = await page.locator('[data-canvas-stage] iframe').evaluateAll((els) => els.map((e) => getComputedStyle(e).pointerEvents));
      expect(pe).toEqual(['none', 'none', 'none']);
    }
  }
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await frames(page, 2);
  const b1 = await box(page, N.id);
  expect(Math.abs(b1.x - (b0.x + (end.x - start.x)))).toBeLessThanOrEqual(1);
  expect(Math.abs(b1.y - (b0.y + (end.y - start.y)))).toBeLessThanOrEqual(1);
  await expect(page.locator('[data-canvas-stage]')).not.toHaveClass(/is-interacting/);
});

test('the wheel over an unfocused embed pans the canvas; once focused, the embed scrolls', async ({ page }) => {
  const e = await box(page, E[1]!.id);
  const over = { x: e.x + e.width / 2, y: e.y + e.height / 2 };
  const frame = page.frames().find((f) => f.url().startsWith(frameUrl(2)))!;
  const c0 = await camera(page);
  await page.mouse.move(over.x, over.y);
  await page.mouse.wheel(0, 200);
  await frames(page, 2);
  const c1 = await camera(page);
  expect(c1.y).toBeCloseTo(c0.y - 200, 3);
  expect(await frame.evaluate(() => scrollY)).toBe(0);
  // The window moved up with the pan: find it again, click its content to focus it (the inert layer takes that click).
  const e2 = await box(page, E[1]!.id);
  await page.mouse.click(e2.x + e2.width / 2, e2.y + e2.height / 2);
  await expect(page.locator(`[data-window-id="${E[1]!.id}"]`)).toHaveAttribute('data-active', '');
  await expect(page.locator(`[data-window-id="${E[1]!.id}"] [data-window-inert]`)).toHaveCount(0);
  await page.mouse.move(e2.x + e2.width / 2, e2.y + e2.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => frame.evaluate(() => scrollY)).toBeGreaterThan(0);
  const c2 = await camera(page);
  expect(c2).toEqual(c1);
});
