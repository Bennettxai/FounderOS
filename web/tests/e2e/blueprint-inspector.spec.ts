import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/** M09-U03: the inspector: `i` toggles it, a relation refocuses, and each kind links to its owning page. */
const f = buildBlueprint();
const node = (label: string) => f.nodes.find((n) => n.label === label)!;

test.use({ apiOptions: withBlueprint({ graph: f }) });

async function inspect(page: Page, id: string) {
  await page.goto(`/blueprint?level=3&focus=${encodeURIComponent(id)}`);
  await expect(page.getByTestId('bp-inspector')).toHaveAttribute('data-inspecting', id);
}

test('i toggles the inspector, and the choice is kept', async ({ page, api }) => {
  await inspect(page, node('Rep').id);
  await expect(page.getByTestId('bp-inspector')).toContainText('Rep');
  await expect(page.getByTestId('bp-inspector-status')).toContainText('Live');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('i');
  await expect(page.getByTestId('bp-inspector')).toHaveCount(0);
  await expect(page).toHaveURL(/inspector=0/);
  await expect.poll(() => api.calls.some((c) => c.method === 'PUT' && c.url.pathname.endsWith('/blueprint/prefs'))).toBe(true);
  await page.keyboard.press('i');
  await expect(page.getByTestId('bp-inspector')).toBeVisible();
});

test('a relation click refocuses the canvas and the inspector', async ({ page }) => {
  await inspect(page, node('Rep').id);
  const sales = node('Sales').id;
  await page.getByTestId('bp-relations').locator(`[data-relation="${sales}"]`).click();
  await expect(page).toHaveURL(new RegExp(`focus=${encodeURIComponent(sales)}`));
  await expect(page.getByTestId('bp-inspector')).toHaveAttribute('data-inspecting', sales);
  await expect(page.getByTestId('bp-relations')).toContainText('member of');
});

test('each kind links to its owning page; a store has none', async ({ page }) => {
  const cases: [string, string | null][] = [
    [node('Rep').id, `/agents?agent=${node('Rep').id.slice(6)}`],
    ['skill:skill-1', '/skills/skill-1'],
    ['connector:attio', '/connections#attio'],
    [node('Sales').id, `/agents?dept=${node('Sales').id.slice(11)}`],
    ['person:user-1', '/settings#members'],
    ['model:claude-sonnet-5-5', '/settings#models'],
    [node('Agent box').id, `/compute/${node('Agent box').id.slice(9)}`],
    ['store:postgres', null],
  ];
  for (const [id, href] of cases) {
    await inspect(page, id);
    const link = page.getByTestId('bp-owning-page');
    if (href) await expect(link, id).toHaveAttribute('href', href);
    else await expect(link, id).toHaveCount(0);
  }
  // The link opens the page in the app.
  await inspect(page, 'connector:attio');
  await page.getByTestId('bp-owning-page').click();
  await expect(page).toHaveURL(/\/connections#attio$/);
});

test('stores and daemons show their health as a blob, in words too', async ({ page }) => {
  await inspect(page, 'store:postgres');
  const blob = page.getByTestId('bp-health-blob');
  await expect(blob).toHaveAttribute('data-state', 'live');
  await expect(blob).toHaveAttribute('aria-label', 'BusinessOS database: Live');
  await inspect(page, 'daemon:job:d1');
  await expect(page.getByTestId('bp-health-blob')).toHaveAttribute('data-state', 'configured');
  await inspect(page, node('Rep').id);
  await expect(page.getByTestId('bp-health-blob')).toHaveCount(0);
});

test('W08-15: the inspector floats 352 px at the right edge, and the focused item is never behind it', async ({ page }) => {
  for (const label of ['Rep', 'Planner', 'Agent box']) {
    await inspect(page, node(label).id);
    const panel = (await page.locator('[data-layout="blueprint.inspector"]').boundingBox())!;
    const canvas = (await page.locator('[data-layout="blueprint.canvas"]').boundingBox())!;
    expect(Math.abs(panel.width - 352)).toBeLessThanOrEqual(4);
    expect(Math.abs(panel.x + panel.width - (canvas.x + canvas.width))).toBeLessThanOrEqual(1);
    await page.waitForTimeout(500);
    const box = (await page.locator(`[data-layer="world"] [data-node="${node(label).id}"]`).first().boundingBox())!;
    const overlap = box.x < panel.x + panel.width && panel.x < box.x + box.width && box.y < panel.y + panel.height && panel.y < box.y + box.height;
    expect(overlap, `${label} is behind the inspector`).toBe(false);
  }
});
