import { expect, test, waitForScreen } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { loadCanvasApi, sentOps } from '../canvas/canvas-helpers';
import { openDrawer } from './helpers';

// P-11 (P-apps.md §3, §6): Open goes to the module's first route; Open as
// window opens one module window with ref studio:chat at the page's default
// 720x760; a second Open as window focuses it; a drag from the drawer puts
// the window's top left at the drop point.

test.use({ viewport: { width: 1600, height: 1000 }, apiOptions: withCanvas({ windows: [] }) });

const creates = (api: Parameters<typeof sentOps>[0]) => sentOps(api).filter((o) => o.k === 'win.create').map((o) => o.window as { kind: string; ref: { type: string; id: string }; rect: { x: number; y: number; w: number; h: number }; props: { path: string } });

test.beforeEach(async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
});

test('Open gives /studio', async ({ page }) => {
  await openDrawer(page);
  await page.locator('[data-testid="apps-drawer"] [data-app-row="studio"] [data-row-open]').click();
  await expect(page).toHaveURL(/\/studio$/);
});

test('Open as window: one studio:chat window at 720x760; again focuses it', async ({ page, api }) => {
  await openDrawer(page);
  const row = page.locator('[data-testid="apps-drawer"] [data-app-row="studio"]');
  await row.locator('[data-row-windows]').click();
  await row.locator('[data-window-page="studio:chat"]').click();
  await expect(page.locator('[data-window][data-kind="module"]')).toHaveCount(1);
  await expect.poll(() => creates(api).length).toBe(1);
  const w = creates(api)[0];
  expect(w).toMatchObject({ kind: 'module', ref: { type: 'module_page', id: 'studio:chat' }, props: { path: '/studio' } });
  expect([w.rect.w, w.rect.h]).toEqual([720, 760]);

  await openDrawer(page);
  if (!(await row.locator('[data-window-page="studio:chat"]').isVisible())) await row.locator('[data-row-windows]').click();
  await row.locator('[data-window-page="studio:chat"]').click();
  await page.waitForTimeout(500);
  await expect(page.locator('[data-window][data-kind="module"]')).toHaveCount(1);
  expect(creates(api)).toHaveLength(1);
});

test('a drag from the drawer to (400, 300) on screen puts the top left within 1 world unit of it', async ({ page, api }) => {
  await loadCanvasApi(page);
  await openDrawer(page);
  const row = page.locator('[data-testid="apps-drawer"] [data-app-row="funnel"] [data-row-open]');
  const b = (await row.boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + 20 + ((400 - b.x - 20) * i) / 10, b.y + b.height / 2 + ((300 - b.y - b.height / 2) * i) / 10);
  await page.mouse.up();
  await expect.poll(() => creates(api).length).toBe(1);
  const want = await page.evaluate(() => {
    const r = document.querySelector('[data-canvas-stage]')!.getBoundingClientRect();
    return window.__eng().camera.toWorld({ x: 400 - r.left, y: 300 - r.top });
  });
  const got = creates(api)[0];
  expect(got.ref.id).toBe('funnel:overview');
  expect(Math.abs(got.rect.x - want.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(got.rect.y - want.y)).toBeLessThanOrEqual(1);
});
