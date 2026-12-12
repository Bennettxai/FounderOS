import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openBrain } from './brain-helpers';
import { BRAIN_530, withBrain } from './mocks/brain';

/**
 * W06-26: the core orb's caption in each OE state (M07 §3.5's words): live,
 * keyword only, snapshot, down (the real error and Retry) and not set up
 * (Not set up and a Set up link). The OE chip carries the same badge, and
 * the org rings always draw.
 */
const PAGES = (BRAIN_530.meta as unknown as { core: { pages_total: number } }).core.pages_total;
const files = PAGES.toLocaleString('en-US');

const orbState = (page: Page) => page.getByTestId('brain-orb-caption');
const chip = (page: Page) => page.getByTestId('brain-oe-chip').getByTestId('brain-state');

test.describe('live', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });
  test('the workspace name, the files (counted up) and "live"', async ({ page }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText('Northwind');
    await expect(page.getByTestId('brain-orb-files')).toHaveAttribute('data-value', String(PAGES));
    await expect(orbState(page)).toContainText(`${files} files · live`);
    await expect(chip(page)).toHaveText('Live');
    await expect(page.getByTestId('brain-orb')).toHaveAttribute('data-state', 'live');
  });
});

test.describe('keyword only', () => {
  test.use({ apiOptions: withBrain({ keywordOnly: true }, { connections: 'live' }) });
  test('"keyword search" in the count line and on the badge', async ({ page }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText(`${files} files · keyword search`);
    await expect(page.getByTestId('brain-oe-chip').getByTestId('brain-keyword-only')).toHaveText('Keyword search');
  });
});

test.describe('snapshot', () => {
  test.use({ apiOptions: withBrain({ state: 'snapshot' }, { connections: 'live' }) });
  test('the snapshot and its age', async ({ page }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText(`${files} files · snapshot, 2 h old`);
    await expect(chip(page)).toHaveText('Snapshot, 2 h old');
  });
});

test.describe('down', () => {
  test.use({ apiOptions: withBrain({ state: 'down' }, { connections: 'live' }) });
  test('"Brain is down", the real error and Retry; the org rings still draw', async ({ page, api }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText('Brain is down');
    await expect(orbState(page)).toContainText('OptimalEngine failed: connection refused (127.0.0.1:4200)');
    await expect(chip(page)).toHaveText('Down');
    await expect(page.locator('[data-kg-seat]')).toHaveCount(8);
    const before = api.calls.filter((c) => c.url.pathname === '/api/v1/fos/brain/state').length;
    await orbState(page).getByRole('button', { name: 'Retry' }).click();
    await expect.poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/brain/state').length).toBeGreaterThan(before);
    expect(await orbState(page).innerText()).not.toMatch(/files/);
  });
});

test.describe('not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }) });
  test('Not set up with the Set up link; no numbers; the org rings still draw', async ({ page }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText('Not set up');
    await expect(orbState(page).locator('a[href$="/connections#optimalengine"]')).toBeVisible();
    await expect(chip(page)).toHaveText('Not set up');
    await expect(page.locator('[data-kg-seat]')).toHaveCount(8);
    expect(await orbState(page).innerText()).not.toMatch(/\d/);
    await expect(page.getByTestId('brain-ask-pill').getByRole('textbox')).toBeDisabled();
  });
});

test.describe('files not reported', () => {
  test.use({ apiOptions: withBrain({ brainGraph: { ...BRAIN_530, meta: { ...BRAIN_530.meta, core: { pages_total: null, pages_in_core: null } } as typeof BRAIN_530.meta } }, { connections: 'live' }) });
  test('a null count says so, never 0', async ({ page }) => {
    await openBrain(page);
    await expect(orbState(page)).toContainText('Files not reported · live');
    expect(await orbState(page).innerText()).not.toMatch(/\d/);
  });
});
