import type { Locator, Page, Route } from '@playwright/test';
import { expect, test } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { API_URL, activate, content, openWork, sentOps, win, windowOf } from './helpers';

/**
 * C-45 (C §3.9): the table window is a read-only view over one source in the
 * registry. Rows are virtualised (10,000 scroll with no long task over 50
 * ms) and the column picker keeps the chosen columns in the window's props
 * (one win.set), so they survive a reload.
 */

const ROWS = 10_000;
const SOURCE = { key: 'e2e.leads', label: 'Leads', endpoint: '/api/v1/fos/e2e-table/leads', rows: 'items', columns: [{ key: 'name', label: 'Name' }, { key: 'stage', label: 'Stage' }, { key: 'owner', label: 'Owner' }], module: 'funnel', min_role: 'member', guest_safe: false };
const TABLE = win('table', { x: 20, y: 20, w: 900, h: 520, ref: { type: 'table_view', id: SOURCE.key }, props: { source: SOURCE.key }, title: 'Leads' });

const ok = (r: Route, body: unknown) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': r.request().headers()['origin'] ?? '*', 'access-control-allow-credentials': 'true', 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function serveSource(page: Page) {
  await page.route(`${API_URL}/api/v1/fos/canvas/tables/sources`, (r) => ok(r, { sources: [SOURCE] }));
  await page.route(`${API_URL}${SOURCE.endpoint}`, (r) => ok(r, { items: Array.from({ length: ROWS }, (_, i) => ({ name: `Lead ${i + 1}`, stage: i % 3 ? 'New' : 'Won', owner: 'Ada' })) }));
}

test.use({ apiOptions: withCanvas({ windows: [TABLE] }) });

test('10,000 rows scroll with no long task, only the rows in view in the DOM', async ({ page }) => {
  await serveSource(page);
  await openWork(page);
  const table = content(windowOf(page, 'table')).getByRole('table', { name: 'Leads' });
  await expect(table).toHaveAttribute('aria-rowcount', String(ROWS));
  const rendered = () => table.locator('[role="row"][aria-rowindex]').count();
  expect(await rendered()).toBeLessThan(80);
  await activate(windowOf(page, 'table'));
  const longest = await table.evaluate(async (el, rows) => {
    const tasks: number[] = [];
    const po = new PerformanceObserver((l) => l.getEntries().forEach((e) => tasks.push(e.duration)));
    po.observe({ type: 'longtask', buffered: false });
    const end = rows * 28;
    for (let top = 0; top <= end; top += 2_000) {
      el.scrollTop = top;
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    el.scrollTop = end;
    await new Promise((r) => setTimeout(r, 200));
    po.disconnect();
    return Math.max(0, ...tasks);
  }, ROWS);
  expect(longest, 'longest task while scrolling (ms)').toBeLessThanOrEqual(50);
  await expect(table.getByRole('cell', { name: `Lead ${ROWS}`, exact: true })).toBeVisible();
  expect(await rendered()).toBeLessThan(80);
  // Read only: no input anywhere in the table.
  await expect(table.locator('input, textarea, [contenteditable="true"]')).toHaveCount(0);
});

test('the column picker keeps the columns in props, through a reload', async ({ page, api }) => {
  await serveSource(page);
  await openWork(page);
  const w = windowOf(page, 'table');
  await expect(content(w).getByRole('columnheader')).toHaveText(['Name', 'Stage', 'Owner']);
  await activate(w);
  await content(w).locator('[data-table-columns]').click();
  await page.getByRole('menuitemcheckbox', { name: 'Owner' }).click();
  await page.keyboard.press('Escape');
  await expect(content(w).getByRole('columnheader')).toHaveText(['Name', 'Stage']);
  await expect.poll(() => sentOps(api).filter((o) => o.k === 'win.set').length).toBe(1);
  expect(sentOps(api).find((o) => o.k === 'win.set')).toMatchObject({ id: TABLE.id, p: { props: { source: SOURCE.key, columns: ['name', 'stage'] } } });
  await page.reload();
  await expect(content(windowOf(page, 'table')).getByRole('columnheader')).toHaveText(['Name', 'Stage']);
});

/** The world's transform: the camera as the page draws it. */
const cameraOf = (page: Page) => page.locator('[data-canvas-world]').evaluate((e) => (e as HTMLElement).style.transform);

/** Press on a menu item, drag 200 px off it and let go: what a stray pan or marquee would start from. */
async function dragFrom(page: Page, item: Locator) {
  const b = (await item.boundingBox())!;
  await page.mouse.move(b.x + 6, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 206, b.y + 160, { steps: 12 });
  await page.mouse.up();
}

test.describe('B4', () => {
  // Narrower than the file's table, so its title bar's buttons sit clear of the zoom pill.
  test.use({ apiOptions: withCanvas({ windows: [win('table', { x: 20, y: 20, w: 600, h: 420, ref: { type: 'table_view', id: SOURCE.key }, props: { source: SOURCE.key }, title: 'Leads' })] }) });

  test('a press and drag on a menu portaled from a window never pans the canvas or selects', async ({ page, api }) => {
    await serveSource(page);
    await openWork(page);
    const w = windowOf(page, 'table');
    await activate(w);
    const before = await cameraOf(page);
    const opsBefore = sentOps(api).length;
    // The table's column picker (a kit dropdown in a portal; its React parents are the window and the stage).
    await content(w).locator('[data-table-columns]').click();
    await dragFrom(page, page.getByRole('menuitemcheckbox', { name: 'Owner' }));
    expect(await cameraOf(page)).toBe(before);
    await page.keyboard.press('Escape');
    // The frame's own ··· menu.
    await w.getByRole('button', { name: /^More for/ }).click();
    await dragFrom(page, page.getByRole('menuitem').first());
    expect(await cameraOf(page)).toBe(before);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-canvas-marquee]')).toBeHidden();
    expect(sentOps(api).length, 'no op from a press on a menu').toBe(opsBefore);
  });
});
