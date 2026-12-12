import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { blueprint300, buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/** M09-U05: the states (empty, partial, problems, error, loading, dense) and the honest connector labels. */

test.describe('empty', () => {
  test.use({ apiOptions: withBlueprint({ graph: buildBlueprint({ fresh: true }) }) });
  test('a fresh install shows the canvas and the empty card with its links', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-page')).toHaveAttribute('data-state', 'empty');
    await expect(page.getByTestId('bp-canvas')).toBeVisible();
    const card = page.getByTestId('bp-empty');
    await expect(card).toContainText('Your agents, skills and computers appear here as you add them.');
    for (const [name, href] of [['Agents', '/agents'], ['Skills', '/skills'], ['Compute', '/compute']]) await expect(card.locator(`a[href="${href}"]`), name).toHaveText(name);
    await expect(page.locator('[data-node]')).toHaveCount(3);
  });
});

test.describe('partial', () => {
  test.use({ apiOptions: withBlueprint({ graph: buildBlueprint({ failing: [{ registry: 'skills', error: 'skills store offline' }] }) }) });
  test('a failing registry shows Source unavailable in its group and the subline says so', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.locator('[data-unavailable="group:skills"]')).toContainText('Source unavailable: skills store offline');
    await expect(page.getByTestId('bp-subline')).toContainText('compiled with 1 source failing');
    await expect(page.locator('[data-node][data-kind="agent"]').first()).toBeAttached();
  });
});

test.describe('problems', () => {
  const g = buildBlueprint({ problem: true });
  const agent = g.meta.problems![0].node_id!;
  test.use({ apiOptions: withBlueprint({ graph: g }) });
  test('the subline badge counts problems; the inspector lists them on the item', async ({ page }) => {
    await page.goto(`/blueprint?focus=${encodeURIComponent(agent)}`);
    await expect(page.getByTestId('bp-problems')).toHaveText('1 problem');
    await expect(page.locator(`[data-node="${agent}"]`).first()).toHaveAttribute('data-problem', '');
    await expect(page.getByTestId('bp-inspector-problems')).toContainText('computer:gone');
  });
});

test.describe('error', () => {
  test.use({ apiOptions: withBlueprint({ graphError: 'The graph didn’t pass validation.' }), expectedHttpErrors: ['/api/v1/fos/graph'] });
  test('a failed compile shows the real error and Retry', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-error')).toContainText('The graph didn’t pass validation.');
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

test.describe('loading', () => {
  test.use({ apiOptions: withBlueprint({ graphDelayMs: 1500 }) });
  test('the first compile shows the canvas skeleton with the header and legend shapes', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-page')).toHaveAttribute('data-state', 'loading');
    await expect(page.getByTestId('bp-skeleton')).toBeVisible();
    await expect(page.getByTestId('bp-canvas')).toBeVisible({ timeout: 10_000 });
  });
});

test('a not set up connector renders Not set up, never Live', async ({ page }) => {
  await page.goto('/blueprint?level=3');
  const gmail = page.locator('[data-node="connector:gmail"]');
  await expect(gmail).toHaveAttribute('data-status', 'not_set_up');
  await expect(gmail).toContainText('Not set up');
  await expect(gmail).not.toContainText('Live');
  const stripe = page.locator('[data-node="connector:stripe"]');
  await expect(stripe).toContainText('Key saved');
  await expect(page.getByTestId('bp-sr-table').locator('[data-sr-node="connector:gmail"]')).toContainText('Not set up');
});

test.describe('dense', () => {
  test.use({ apiOptions: withBlueprint({ graph: blueprint300() }) });
  test('over 400 drawn elements the edges move to the canvas layer; interactions stay', async ({ page }) => {
    await page.goto('/blueprint?level=3');
    const root = page.getByTestId('bp-canvas');
    await expect(root).toHaveAttribute('data-dense', '');
    await expect(page.getByTestId('bp-dense')).toBeAttached();
    await expect(page.locator('[data-edge]')).toHaveCount(0);
    expect(Number(await root.getAttribute('data-elements'))).toBeGreaterThan(400);
    await page.locator('[data-node][data-kind="agent"]').first().dispatchEvent('click');
    await expect(page.getByTestId('bp-inspector')).toBeVisible();
  });
});

// ---- W08-17, W08-18: the title block, and every state in full bleed ----

const REGIONS = ['blueprint.canvas', 'blueprint.stage', 'blueprint.title', 'blueprint.actions', 'blueprint.legend'];
async function layoutKept(page: Page) {
  for (const r of REGIONS) await expect(page.locator(`[data-layout="${r}"]`), r).toHaveCount(1);
  const main = (await page.locator('main').last().boundingBox())!;
  const canvas = (await page.locator('[data-layout="blueprint.canvas"]').boundingBox())!;
  expect(Math.abs(canvas.x - main.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(canvas.x + canvas.width - (main.x + main.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(canvas.y + canvas.height - page.viewportSize()!.height)).toBeLessThanOrEqual(1);
}

test.describe('title block', () => {
  const g = buildBlueprint({ problem: true });
  test.use({ apiOptions: withBlueprint({ graph: g }) });
  test('the subline counts match the compile, the problems badge shows, and Recompile posts', async ({ page, api }) => {
    await page.goto('/blueprint');
    const c = g.meta.counts;
    const components = g.nodes.length - 1;
    const sub = page.getByTestId('bp-subline');
    await expect(sub).toContainText(`${components} components · ${c.agent} agents · ${c.daemon} daemons · ${c.computer} machines · compiled`);
    await expect(page.getByTestId('bp-problems')).toHaveText('1 problem');
    await page.getByTestId('bp-recompile').click();
    await expect.poll(() => api.calls.some((x) => x.method === 'POST' && x.url.pathname.endsWith('/blueprint/recompile'))).toBe(true);
  });
});

test.describe('layout kept: ready', () => {
  test.use({ apiOptions: withBlueprint({ graph: buildBlueprint() }) });
  test('the full-bleed layout holds', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-page')).toHaveAttribute('data-state', 'ready');
    await layoutKept(page);
    await expect(page.locator('[data-layout="blueprint.ask"]')).toHaveCount(1);
  });
});

test.describe('layout kept: empty', () => {
  test.use({ apiOptions: withBlueprint({ graph: buildBlueprint({ fresh: true }) }) });
  test('the workspace and This install are drawn, the empty card floats above the ask bar', async ({ page }) => {
    await page.goto('/blueprint');
    await layoutKept(page);
    await expect(page.locator('[data-container="container:workspace"]')).toBeVisible();
    await expect(page.locator('[data-container="container:install"]')).toBeVisible();
    const card = (await page.getByTestId('bp-empty').boundingBox())!;
    const ask = (await page.locator('[data-layout="blueprint.ask"]').boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(ask.y);
    const canvas = (await page.locator('[data-layout="blueprint.canvas"]').boundingBox())!;
    expect(Math.abs(card.x + card.width / 2 - (canvas.x + canvas.width / 2))).toBeLessThanOrEqual(8);
  });
});

test.describe('layout kept: loading', () => {
  test.use({ apiOptions: withBlueprint({ graphDelayMs: 1500 }) });
  test('dot grid, title skeleton, legend chips and a container-shaped skeleton', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-page')).toHaveAttribute('data-state', 'loading');
    await layoutKept(page);
    expect(await page.locator('[data-layout="blueprint.legend"] [data-slot="skeleton"]').count()).toBeGreaterThan(3);
  });
});

test.describe('layout kept: error', () => {
  test.use({ apiOptions: withBlueprint({ graphError: 'The graph didn’t pass validation.' }), expectedHttpErrors: ['/api/v1/fos/graph'] });
  test('the error floats on the kept canvas with Retry', async ({ page }) => {
    await page.goto('/blueprint');
    await expect(page.getByTestId('bp-error')).toBeVisible();
    await layoutKept(page);
  });
});
