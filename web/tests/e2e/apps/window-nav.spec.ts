import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { activate, win } from '../canvas/helpers';
import { sentOps } from '../canvas/canvas-helpers';
import { gotoWork } from './helpers';

// P-13 (P-apps.md §6.3): navigating inside a module window keeps the window
// and writes props.path with one win.set 500 ms after the last change, so a
// reload brings the window back on the same page; a link to another module
// opens that module's window. (Go's modules/props_test.go proves the server
// refuses a path outside the module.) The mock keeps the space across the
// reload, standing in for a server restart.

const STUDIO = win('module', { x: 40, y: 40, w: 900, h: 700, ref: { type: 'module_page', id: 'studio:chat' }, props: { path: '/studio' }, title: 'Studio chat' });

test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [STUDIO] }, { fakes: ['llm'] }) });

const pathSets = (api: Parameters<typeof sentOps>[0]) =>
  sentOps(api)
    .filter((o) => o.k === 'win.set' && (o.p as { props?: { path?: string } } | undefined)?.props?.path !== undefined)
    .map((o) => (o.p as { props: { path: string } }).props.path);

test('navigate to Studio Queue inside the window; reload; it is still on /studio/queue', async ({ page, api }) => {
  await gotoWork(page);
  const w = page.locator(`[data-window][data-kind="module"]`).first();
  await expect(w.locator('[data-module-window="studio:chat"]')).toBeVisible();
  await activate(w);
  await w.getByTestId('studio-tab-queue').click();
  await expect(w.locator('[data-module-window]')).toHaveAttribute('data-window-path', '/studio/queue');
  expect(pathSets(api)).toEqual([]);
  await expect.poll(() => pathSets(api), { timeout: 3000 }).toEqual(['/studio/queue']);
  await page.reload();
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
  await expect(page.locator('[data-module-window="studio:chat"]')).toHaveAttribute('data-window-path', '/studio/queue');
});

test.describe('a link out of the module', () => {
  const SHEET = win('module', { x: 40, y: 40, w: 900, h: 700, ref: { type: 'module_page', id: 'studio:chat' }, props: { path: '/studio?sheet=settings' }, title: 'Studio chat' });
  test.use({ apiOptions: withCanvas({ windows: [SHEET] }, { fakes: ['llm'] }) });

  test('a link to /usage in a Studio window opens a Usage window and leaves Studio where it was', async ({ page, api }) => {
    await gotoWork(page);
    const w = page.locator('[data-window][data-kind="module"]').first();
    await expect(w.locator('[data-module-window="studio:chat"]')).toBeVisible();
    await activate(w);
    // Studio's settings sheet (opened from ?sheet=settings inside the window) links to Usage.
    await page.getByRole('link', { name: 'Budgets live in Usage' }).click();
    await expect.poll(() => sentOps(api).filter((o) => o.k === 'win.create').map((o) => (o.window as { ref: { id: string } }).ref.id)).toEqual(['usage:overview']);
    await expect(page.locator('[data-module-window="usage:overview"]')).toHaveCount(1);
    await expect(page).toHaveURL(/\/work/);
    await expect(page.locator('[data-module-window="studio:chat"]')).toHaveAttribute('data-window-path', '/studio?sheet=settings');
  });
});
