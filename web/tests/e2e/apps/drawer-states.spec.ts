import { expect, test, waitForScreen } from '../fixtures';
import { withApps } from '../mocks/apps';
import { API_URL } from '../mock-api';

// P-09 (P-apps.md §3): the Apps list's states, from the registry's available.
// Shown on /apps, the same model the drawer renders (drawer.spec.ts covers the
// drawer itself on Work).

test.describe('Content Lab not set up', () => {
  test.use({ apiOptions: withApps({}, { connections: 'not_set_up' }) });

  test('shows Not configured and a Set up link to its connection', async ({ page }) => {
    await page.goto('/apps');
    await waitForScreen(page);
    const row = page.locator('[data-app-row="contentlab"]');
    await expect(row).toHaveAttribute('data-state', 'needs_setup');
    await expect(row.getByTestId('apps-not-configured')).toHaveText('Not configured');
    await expect(row.locator('[data-setup-slug="contentlab"]')).toHaveAttribute('href', /\/connections#contentlab$/);
    // Open still works: the page shows its own Not configured state.
    await row.locator('[data-row-open]').click();
    await expect(page).toHaveURL(/\/lab$/);
  });
});

test.describe('Usage switched off', () => {
  test.use({ apiOptions: withApps({}, { modules: [{ module: 'usage', enabled: false }] }) });

  test('is absent', async ({ page }) => {
    await page.goto('/apps');
    await waitForScreen(page);
    await expect(page.locator('[data-app-row="funnel"]')).toBeVisible();
    await expect(page.locator('[data-app-row="usage"]')).toHaveCount(0);
  });
});

test('reserved rows are disabled, and hovering or clicking them sends nothing', async ({ page, api }) => {
  await page.goto('/apps');
  await waitForScreen(page);
  const row = page.locator('[data-app-row="whatsapp"]');
  await expect(row).toHaveAttribute('data-state', 'reserved');
  await expect(row).toContainText('Not available yet');
  await expect(row.locator('button:not([disabled]), a')).toHaveCount(0);
  await expect(page.locator('[data-app-row="user_module"] button:not([disabled])')).toHaveCount(0);
  const before = api.calls.filter((c) => c.url.href.startsWith(API_URL)).length;
  await row.hover();
  await row.click({ force: true });
  await page.waitForTimeout(300);
  expect(api.calls.filter((c) => c.url.href.startsWith(API_URL)).length).toBe(before);
});
