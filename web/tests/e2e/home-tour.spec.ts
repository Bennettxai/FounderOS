import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/** M01-U10: the spotlight tour (§3.5), offered once per user after the checklist is done. */
test.describe('Tour', () => {
  test('runs once after the checklist completes, can be skipped, and is remembered', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1200 });
    const m = richHome();
    delete m.sections.checklist;
    await routeHome(page, m);
    await page.goto('/home');
    const tour = page.locator('[data-slot="spotlight"]');
    await expect(tour).toBeVisible();
    await expect(tour).toContainText('Needs you');
    await tour.getByRole('button', { name: /Next/ }).click();
    await expect(tour).toContainText('Your team');
    await tour.getByRole('button', { name: /Skip/ }).click();
    await expect(tour).toHaveCount(0);
    await expect.poll(() => m.prefs.tour_done_at).not.toBeNull();
    await page.reload();
    await expect(page.locator('[data-section="needs_you"]')).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('[data-slot="spotlight"]')).toHaveCount(0);
    // and it can be taken again from the header
    await page.getByTestId('home-header').getByRole('button', { name: 'Tour' }).click();
    await expect(page.locator('[data-slot="spotlight"]')).toContainText('Needs you');
  });

  test('is not offered while the checklist is open', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    await expect(page.locator('[data-section="checklist"]')).toBeVisible();
    await expect(page.locator('[data-slot="spotlight"]')).toHaveCount(0);
  });
});
