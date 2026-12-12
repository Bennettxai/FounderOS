import { expect, test } from './fixtures';
import { LAB_IDS, labOptions } from './lab-helpers';

/**
 * M03-U04, Breakouts (§3.4): Dual-High only on fixture `thin` shows "not
 * enough yet"; a card opens `?post=`.
 */
test.describe('full world', () => {
  test.use({ apiOptions: labOptions() });

  test('Breakouts: the field and the cards; a card opens ?post=', async ({ page }) => {
    await page.goto('/lab/breakouts');
    await expect(page.getByTestId('field')).toBeVisible();
    await expect(page.getByTestId('breakout-card')).toHaveCount(24);
    await expect(page.getByTestId('dual-high-gate')).toHaveCount(0);
    await page.locator(`[data-testid="breakout-card"][href*="post=${LAB_IDS.post22}"]`).click();
    await expect(page).toHaveURL(new RegExp(`post=${LAB_IDS.post22}`));
    await expect(page.getByTestId('sheet-post')).toBeVisible();
  });
});

test.describe('thin world', () => {
  test.use({ apiOptions: labOptions({ world: 'thin' }) });

  test('Breakouts: Dual-High only says not enough yet', async ({ page }) => {
    await page.goto('/lab/breakouts');
    await page.getByTestId('dual-high').click();
    await expect(page).toHaveURL(/\/lab\/breakouts\?dual_high=1$/);
    await expect(page.getByTestId('dual-high-gate')).toHaveText('Dual-High: not enough yet');
  });
});

test.describe('from the network', () => {
  test.use({ apiOptions: labOptions() });

  test('creator filter from the network', async ({ page, api }) => {
    await page.goto('/lab');
    await page.getByTestId('network-slot').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => new URL(page.url()).pathname).toBe('/lab/breakouts');
    expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ creator: '00000000-0000-4000-8001-000000000010', days: '30' });
    const chip = page.getByTestId('creator-chip');
    await expect(chip).toContainText('@creator1');
    await expect.poll(() => api.calls.some((c) => c.url.pathname.endsWith('/pages/breakouts') && c.url.searchParams.get('creator') === '00000000-0000-4000-8001-000000000010' && c.url.searchParams.get('days') === '30')).toBe(true);
    const cards = page.getByTestId('breakout-card');
    await expect(cards.first()).toBeVisible();
    for (const t of await cards.allInnerTexts()) expect(t).toContain('creator1');
    // The chip removes the filter.
    await page.getByRole('button', { name: 'Remove @creator1' }).click();
    await expect(page).toHaveURL(/\/lab\/breakouts\?days=30$/);
    await expect(page.getByTestId('creator-chip')).toHaveCount(0);
  });
});

