import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/** M01-U03: Done today, finished since local midnight in the workspace timezone (§3.2). */
test.describe('Done today', () => {
  test('shows the count, the caption, three rows newest first and the failed count', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const card = page.locator('[data-section="done_today"]');
    await expect(card).toHaveAttribute('data-state', 'ready');
    await expect(card).toContainText('2 tasks · 1 run · 1 render since midnight');
    await expect(card.getByLabel('4 finished today')).toBeVisible();
    const rows = card.locator('[data-row]');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Researcher summarised 12 posts');
    await expect(rows.nth(0)).toContainText('Done');
    await expect(rows.nth(2)).toContainText('Failed');
    await expect(card.getByTestId('done-failed')).toHaveText('1 failed');
    await expect(rows.nth(0)).toHaveAttribute('href', '/agents?agent=a2&sheet_tab=runs&run=r-1');
  });

  test('says nothing finished yet, with no number', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const card = page.locator('[data-section="done_today"]');
    await expect(card).toHaveAttribute('data-state', 'empty');
    await expect(card).toContainText('Nothing finished yet today.');
    expect(await card.innerText()).not.toMatch(/\d/);
  });

  test('a failing source shows its own error and Retry refetches only this card', async ({ page }) => {
    const m = richHome();
    const good = m.sections.done_today!;
    m.sections.done_today = { source: 'mock', as_of: new Date().toISOString(), state: 'timeout', error: { code: 'timeout', message: 'Took too long.', ref: 'r' } };
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="done_today"]');
    await expect(card).toContainText('Took too long.');
    await expect(page.locator('[data-section="needs_you"]')).toHaveAttribute('data-state', 'ready');
    m.sections.done_today = good;
    await card.getByRole('button', { name: 'Retry' }).click();
    await expect(card).toHaveAttribute('data-state', 'ready');
    expect(m.gets.at(-1)?.get('sections')).toBe('done_today');
  });
});
