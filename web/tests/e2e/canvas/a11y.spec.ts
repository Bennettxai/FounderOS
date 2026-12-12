import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '../fixtures';
import { canvas, openWork, probes, win } from './canvas-helpers';

/**
 * C-26 (C §3.13): windows are groups named by their title, the stage is a
 * labelled region, focus follows reading order, the live region announces
 * moves, resizes, arranges and state changes, and the Windows list names
 * every window with its kind, state and level. axe finds nothing serious
 * or critical on /work.
 */
const A = win({ x: 500, y: 80, w: 300, h: 200, title: 'Roadmap' });
const B = win({ kind: 'table', x: 80, y: 100, w: 400, h: 260, title: 'Leads' });
const C = win({ x: 80, y: 420, w: 300, h: 200, title: 'Ideas', state: 'minimized' });

test.use({ apiOptions: canvas({ windows: [A, B, C] }), viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await probes(page);
  await openWork(page, 2);
});

test('names: the stage is a labelled region, each window a group named by its title', async ({ page }) => {
  await expect(page.getByRole('region', { name: 'Work canvas' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Roadmap' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Leads' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Roadmap' })).toHaveAttribute('aria-roledescription', 'window');
  // Every frame button says what it does to which window.
  await expect(page.getByRole('button', { name: 'Close Roadmap' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Minimize Leads' })).toBeVisible();
});

test('order: Tab walks the windows in reading order', async ({ page }) => {
  await page.locator('[data-canvas-stage]').focus();
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Tab');
    seen.push(await page.evaluate(() => window.__eng().getUi().focusedId ?? ''));
  }
  // Roadmap (y 80), Leads (y 100), then round again; the minimized window isn't in the order.
  expect(seen).toEqual([A.id, B.id, A.id]);
});

test('announcements: moves, resizes, arranges and state changes', async ({ page }) => {
  const live = page.locator('[data-canvas-live]');
  await expect(live).toHaveAttribute('aria-live', 'polite');
  await page.evaluate((id) => window.__eng().select([id]), A.id);
  await page.locator('[data-canvas-stage]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(live).toHaveText('Roadmap moved to 516, 80');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(live).toHaveText('Roadmap resized to 300 by 216');
  await page.keyboard.press('m');
  await expect(live).toHaveText('Roadmap minimized');
  await page.keyboard.press('Shift+A');
  await expect(live).toHaveText('1 window arranged');
});

test('the Windows list names every window with its kind, state and level', async ({ page }) => {
  const list = page.getByRole('navigation', { name: 'Windows' });
  await expect(list.getByRole('listitem')).toHaveText(['Roadmap, Notes, open, live', 'Leads, Table, open, live', 'Ideas, Notes, minimized, snapshot']);
  await page.locator(`[data-window-id="${A.id}"] [data-window-action="close"]`).click();
  await expect(list.getByRole('listitem').first()).toHaveText('Roadmap, Notes, closed, snapshot');
});

test('axe: no serious or critical violations on /work', async ({ page }) => {
  const r = await new AxeBuilder({ page }).include('[data-work]').analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});
