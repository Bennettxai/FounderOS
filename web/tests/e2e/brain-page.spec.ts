import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openBrain, restPoint, dept } from './brain-helpers';
import { BRAIN_530, orgOnly, withBrain } from './mocks/brain';
import type { GraphPayload } from '../../src/graph/types';

/**
 * W06-23 (one route, deep links), W06-31 (the graph drives the page) and
 * W06-33 (the sections below, in order, keeping their layout empty or not
 * set up).
 */
const ORDER = ['ask', 'learned', 'files', 'coverage', 'health'] as const;

test.describe('one route (W06-23)', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

  for (const [path, id, title] of [
    ['/brain/files', 'files', 'Files'],
    ['/brain/ask', 'ask', 'Ask'],
  ] as const) {
    test(`${path} renders /brain scrolled to ${title}, its heading in the top 120 px and focused`, async ({ page }) => {
      await page.goto(path);
      const h = page.getByRole('heading', { level: 2, name: title, exact: true });
      await expect(h).toBeFocused();
      await expect.poll(async () => (await h.boundingBox())?.y ?? 9999).toBeLessThanOrEqual(120);
      expect((await h.boundingBox())!.y).toBeGreaterThanOrEqual(56);
      await expect(page.getByTestId('kg-stage')).toBeAttached();
      await expect(page.getByTestId(`brain-section-${id}`)).toBeInViewport();
      await expect(page.locator('[data-testid^="brain-tab-"]')).toHaveCount(0);
    });
  }

  test('/brain/tree redirects to /brain', async ({ page }) => {
    await page.goto('/brain/tree');
    await expect(page).toHaveURL(/\/brain$/);
    await expect(page.getByTestId('kg-stage')).toBeVisible();
  });

  test('back and forward keep the scroll position', async ({ page }) => {
    await openBrain(page);
    await page.evaluate(() => window.scrollTo(0, 1400));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1400);
    await page.getByRole('link', { name: 'Agents' }).first().click();
    await expect(page).toHaveURL(/\/agents$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/brain$/);
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), { timeout: 8000 }).toBe(1400);
    await page.goForward();
    await expect(page).toHaveURL(/\/agents$/);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY)), { timeout: 8000 }).toBe(1400);
  });
});

test.describe('the graph drives the page (W06-31)', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

  test('focus Sales: Files lists only its mapped subtree, Recently learned and Coverage follow; removing the chip restores all', async ({ page }) => {
    await openBrain(page);
    const files = page.getByTestId('brain-files');
    await expect(files).toHaveAttribute('data-scope', 'all');
    await expect(files.getByTestId('brain-nodes').getByRole('treeitem', { name: /^Company/ })).toBeVisible();
    const sales = dept('Sales');
    const seat = await restPoint(page, sales.id);
    await page.mouse.click(seat.x, seat.y);
    const chip = page.getByTestId('brain-focus-chip');
    await expect(chip).toContainText('Sales');
    await expect(files).toHaveAttribute('data-scope', 'sales');
    const tree = files.getByTestId('brain-nodes');
    await expect(tree.getByRole('treeitem', { name: /^Sales/ })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: /^Company/ })).toHaveCount(0);
    await expect(tree.getByRole('treeitem', { name: /^Finance/ })).toHaveCount(0);
    await expect(page.getByTestId('brain-coverage-row')).toHaveCount(1);
    await expect.poll(async () => [...new Set((await page.getByTestId('brain-learned-item').allInnerTexts()).map((t) => t.split('\n')[1]?.split(' · ')[0]))]).toEqual(['Sales']);
    await chip.getByRole('button', { name: /Show every department/ }).click();
    await expect(chip).toHaveCount(0);
    await expect(files).toHaveAttribute('data-scope', 'all');
    await expect(tree.getByRole('treeitem', { name: /^Company/ })).toBeVisible();
    await expect(page.getByTestId('brain-coverage-row')).toHaveCount(8);
    await expect(page.getByTestId('kg-stage')).toHaveAttribute('data-mode', 'rest');
  });

  test('Esc on the graph clears the focus filter', async ({ page }) => {
    await openBrain(page);
    await page.locator('[data-kg-canvas]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('brain-focus-chip')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('brain-focus-chip')).toHaveCount(0);
  });
});

/** Every section's box, top to bottom. */
async function sectionBoxes(page: Page) {
  const out: { id: string; y: number; w: number; h: number }[] = [];
  for (const id of ORDER) {
    const b = await page.getByTestId(`brain-section-${id}`).boundingBox();
    out.push({ id, y: b?.y ?? NaN, w: Math.round(b?.width ?? 0), h: Math.round(b?.height ?? 0) });
  }
  return out;
}

const empty: GraphPayload = (() => {
  const g = orgOnly(BRAIN_530);
  return { ...g, meta: { ...g.meta, stats: { signals: 0, contexts: 0, entities: 0, edges: 0, memories: 0, claims_pending: 0 } } };
})();

for (const [name, opts] of [
  ['live', withBrain({}, { connections: 'live' })],
  ['not set up', withBrain({ state: 'none' })],
  ['an empty brain', withBrain({ brainGraph: empty, learnedEmpty: true }, { connections: 'live' })],
] as const) {
  test.describe(`the sections (W06-33): ${name}`, () => {
    test.use({ apiOptions: opts });
    test('Ask, Recently learned, Files, Coverage, Engine health, in that order, one width, each keeping its layout', async ({ page }) => {
      await openBrain(page);
      const boxes = await sectionBoxes(page);
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].y, `${boxes[i].id} below ${boxes[i - 1].id}`).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].h - 1);
      expect(new Set(boxes.map((b) => b.w)).size, 'one width').toBe(1);
      // Kept layout (§3.3): every section keeps its face and a real height, never one block for the page.
      for (const b of boxes) expect(b.h, `${b.id} keeps its layout`).toBeGreaterThanOrEqual(150);
      await expect(page.getByTestId('kg-stage')).toBeVisible();
      await expect(page.locator('[data-kg-seat]')).toHaveCount(8);
    });
  });
}
