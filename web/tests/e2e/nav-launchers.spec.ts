import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { canopyState, withW13 } from './mocks/w13';

/**
 * W13-35: the Desktop and Canopy launchers (W13 §4.5). They open a window
 * instead of routing, take no rail key, and Canopy says why it won't open:
 * outside the app, or when it isn't ready, with a Set up action for
 * not_set_up. In 2.2 the rail replaced 2.1's sidebar (C §3.11, CR80), so the
 * launchers are rows in P's Apps drawer (D49) and the reason is a toast.
 */

const rail = (page: Page) => page.getByRole('navigation', { name: 'FounderOS navigation' });
const drawer = (page: Page) => page.getByTestId('apps-drawer');
async function openApps(page: Page) {
  await page.goto('/studio');
  await rail(page).getByRole('button', { name: 'Apps', exact: true }).click();
  await expect(drawer(page)).toBeVisible();
}
const launcher = (page: Page, id: 'desktop' | 'canopy') => drawer(page).locator(`[data-app-row="${id}"] [data-row-open]`);
/** The launcher's reason, said in a toast. */
async function expectReason(page: Page, text: string) {
  await expect(page.locator('[data-slot="toast"]').filter({ hasText: text }).first()).toBeVisible();
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __w13: { calls: { fn: string; args: unknown[] }[] } }).__w13.calls);

test.describe('in a browser', () => {
  test('desktop opens', async ({ page, context }) => {
    // The desktop's own origin; answered here so nothing real on :5273 is touched.
    await context.route('http://127.0.0.1:5273/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>BusinessOS desktop</title>' }));
    await openApps(page);
    await expect(launcher(page, 'desktop')).toBeVisible();
    // Launchers sit right after Compute, as 2.1's sidebar had them.
    const rows = await drawer(page).locator('[data-app-row]').evaluateAll((els) => els.map((e) => e.getAttribute('data-app-row')));
    const compute = rows.indexOf('compute');
    expect(rows.slice(compute, compute + 3)).toEqual(['compute', 'desktop', 'canopy']);
    const [popup] = await Promise.all([page.waitForEvent('popup'), launcher(page, 'desktop').click()]);
    expect(popup.url()).toBe('http://127.0.0.1:5273/window');
    await expect(page).toHaveURL(/\/studio$/);
  });

  test('canopy says it opens in the app on this Mac', async ({ page }) => {
    await openApps(page);
    await launcher(page, 'canopy').click();
    await expectReason(page, "Canopy runs on this Mac's own shell, so it opens in the FounderOS app on this Mac.");
    await expect(page).toHaveURL(/\/studio$/);
  });
});

test.describe('in the app', () => {
  test.describe('desktop', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' } }) });
    test('desktop opens its window through Electron main', async ({ page }) => {
      await openApps(page);
      await launcher(page, 'desktop').click();
      await expect.poll(async () => (await calls(page)).filter((c) => c.fn === 'openDesktop').length).toBe(1);
    });
  });

  test.describe('not ready', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' }, canopy: canopyState('starting', 'Canopy is starting. It waits on its database.') }) });
    test('canopy not ready shows reason', async ({ page }) => {
      await openApps(page);
      await launcher(page, 'canopy').click();
      await expectReason(page, 'Canopy is starting. It waits on its database.');
      expect((await calls(page)).filter((c) => c.fn === 'openCanopy')).toEqual([]);
      // Not set up only: no Set up action on a Canopy that is starting.
      await expect(page.locator('[data-slot="toast"]').getByRole('button', { name: 'Set up' })).toHaveCount(0);
    });
  });

  test.describe('not set up', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' }, canopy: canopyState('not_set_up') }) });
    test('canopy set up link', async ({ page }) => {
      await openApps(page);
      await launcher(page, 'canopy').click();
      await expectReason(page, 'Canopy is not set up in this workspace yet.');
      await page.locator('[data-slot="toast"]').getByRole('button', { name: 'Set up' }).click();
      await expect(page).toHaveURL(/\/compute#canopy$/);
      const card = page.getByTestId('canopy-card');
      await expect(card.getByTestId('canopy-state')).toHaveText('Not set up');
      await card.getByTestId('canopy-attach').click();
      await expect(card.getByTestId('canopy-state')).toHaveText('Starting');
    });
  });

  test.describe('ready', () => {
    test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' }, canopy: canopyState('ready') }) });
    test('canopy opens for this workspace when ready', async ({ page }) => {
      await openApps(page);
      await launcher(page, 'canopy').click();
      await expect.poll(async () => (await calls(page)).filter((c) => c.fn === 'openCanopy').map((c) => c.args)).toEqual([['ws-e2e']]);
    });
  });
});

test.describe('switched off', () => {
  test.use({ apiOptions: { modules: [{ module: 'desktop', enabled: false }, { module: 'canopy', enabled: true }] } });
  test('a switched-off launcher leaves Apps', async ({ page }) => {
    await openApps(page);
    await expect(launcher(page, 'canopy')).toBeVisible();
    await expect(launcher(page, 'desktop')).toHaveCount(0);
  });
});
