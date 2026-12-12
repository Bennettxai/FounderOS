import { expect, test } from '../fixtures';
import { withApps } from '../mocks/apps';

// P-16, P-17 (spec/v3/workstreams/P-apps.md §7): / redirects to the landing
// (FOS_LANDING, from GET /api/v1/fos/apps/state) and keeps the search string;
// /home is Home; /?sample=1 goes to /home?sample=1; a phone goes to /home.
// The two landings are two mock servers here; modules/landing_test.go proves
// the Go side reads FOS_LANDING (banana is work, with one warning).

test.describe('FOS_LANDING=work', () => {
  test.use({ apiOptions: withApps({ landing: 'work' }) });

  test('/ goes to /work and keeps the search string', async ({ page }) => {
    await page.goto('/?view=grid');
    await expect(page).toHaveURL(/\/work(\/[^?]*)?\?view=grid$/);
  });

  test('/?sample=1 always goes to /home?sample=1', async ({ page }) => {
    await page.goto('/?sample=1');
    await expect(page).toHaveURL(/\/home\?sample=1$/);
    await expect(page.locator('[data-module="home"][data-sample]')).toBeVisible();
  });

  test('/home is Home', async ({ page }) => {
    await page.goto('/home');
    await expect(page.locator('[data-module="home"]')).toBeVisible();
    await expect(page).toHaveURL(/\/home$/);
  });
});

test.describe('FOS_LANDING=home', () => {
  test.use({ apiOptions: withApps({ landing: 'home' }) });

  test('/ goes to /home', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.locator('[data-module="home"]')).toBeVisible();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, apiOptions: withApps({ landing: 'work' }) });

  test('/ goes to /home, the phone glance (Q-P-2)', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/home$/);
  });
});
