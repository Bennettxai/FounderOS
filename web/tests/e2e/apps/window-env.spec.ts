import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { activate, win } from '../canvas/helpers';
import { loadCanvasApi } from '../canvas/canvas-helpers';
import { withStudio } from '../mocks/studio';
import { gotoWork } from './helpers';

// P-14 (P-apps.md §6.4): inside a module window the phone layout never
// applies; a module's keyboard shortcuts fire only while its window has
// focus (CR75, useScopedKeys); kit menus portal to the body and stay anchored
// to their trigger at any canvas zoom.

const FUNNEL = win('module', { x: 40, y: 40, w: 480, h: 600, ref: { type: 'module_page', id: 'funnel:overview' }, props: { path: '/funnel' }, title: 'Funnel' });
const BLUEPRINT = win('module', { x: 560, y: 40, w: 900, h: 600, ref: { type: 'module_page', id: 'blueprint:map' }, props: { path: '/blueprint' }, title: 'Blueprint' });

test.describe('phone layout and shortcuts', () => {
  test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [FUNNEL, BLUEPRINT] }) });

  test('a 480 px Funnel window keeps the desktop layout', async ({ page }) => {
    await gotoWork(page);
    const w = page.locator('[data-module-window="funnel:overview"]');
    await expect(w.locator('[data-module="funnel"]')).toBeVisible();
    expect((await w.boundingBox())!.width).toBeLessThanOrEqual(482);
    await expect(page.locator('html[data-fos-phone]')).toHaveCount(0);
    // The phone shell's own frame never renders inside a window.
    await expect(w.locator('[data-phone-frame], [data-slot="sidebar"]')).toHaveCount(0);
  });

  test("a Blueprint key does nothing while the Funnel window has focus, and works once Blueprint's does", async ({ page }) => {
    await gotoWork(page);
    const funnel = page.locator('[data-window][data-kind="module"]').filter({ has: page.locator('[data-module-window="funnel:overview"]') });
    const blueprint = page.locator('[data-window][data-kind="module"]').filter({ has: page.locator('[data-module-window="blueprint:map"]') });
    await expect(blueprint.getByTestId('bp-search')).toBeVisible();
    await expect(funnel.getByTestId('funnel-jump')).toBeVisible();
    await activate(funnel);
    // Focus inside the window's content (a key on the frame itself is a canvas key, C §3.6).
    await funnel.locator('[data-window-content] button:not([disabled])').first().focus();
    await page.keyboard.press('/');
    // Funnel's own / focused its jump field; Blueprint's search did not take it.
    await expect(funnel.getByRole('combobox', { name: 'Jump to a stage or a view' })).toBeFocused();
    await expect(blueprint.getByTestId('bp-search')).not.toBeFocused();
    await page.keyboard.press('Escape');
    await activate(blueprint);
    await blueprint.locator('[data-window-content] button:not([disabled])').first().focus();
    await page.keyboard.press('/');
    await expect(blueprint.getByTestId('bp-search')).toBeFocused();
    await expect(funnel.getByRole('combobox', { name: 'Jump to a stage or a view' })).not.toBeFocused();
  });
});

test.describe('menus at any zoom', () => {
  const STUDIO = win('module', { x: 40, y: 40, w: 900, h: 640, ref: { type: 'module_page', id: 'studio:queue' }, props: { path: '/studio/queue' }, title: 'Studio queue' });
  test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [STUDIO] }, withStudio({}, { fakes: ['llm'] })) });

  test('a dropdown opens within 2 px of its trigger at canvas zoom 0.5, 1 and 1.5', async ({ page }) => {
    await gotoWork(page);
    await loadCanvasApi(page);
    const w = page.locator('[data-window][data-kind="module"]').first();
    await activate(w);
    const gap = async (zoom: number) => {
      await page.evaluate((z) => window.__eng().camera.set({ zoom: z, x: 40, y: 40 }), zoom);
      await page.waitForTimeout(400);
      const trigger = w.getByTestId('studio-menu');
      await trigger.click();
      const menu = page.locator('[role="menu"]').last();
      await expect(menu).toBeVisible();
      const t = (await trigger.boundingBox())!;
      const m = (await menu.boundingBox())!;
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      return { top: m.y - (t.y + t.height), right: m.x + m.width - (t.x + t.width) };
    };
    const base = await gap(1);
    for (const z of [0.5, 1.5]) {
      const g = await gap(z);
      expect(Math.abs(g.top - base.top), `zoom ${z} top`).toBeLessThanOrEqual(2);
      expect(Math.abs(g.right - base.right), `zoom ${z} right`).toBeLessThanOrEqual(2);
    }
  });
});
