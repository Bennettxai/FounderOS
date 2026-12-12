import { expect, test } from './fixtures';

/**
 * M04-U03: Attribution (§3.5). The touch toggle re-ranks the leaderboard; a
 * low_sample rate reads "low sample", never a number; no Trakyo key is Not
 * set up with the preview; a lead opens its events newest first.
 */
test('the touch toggle re-ranks the leaderboard', async ({ page }) => {
  await page.goto('/funnel/attribution?sample=1');
  const rows = page.getByTestId('funnel-leaderboard').getByTestId('funnel-leaderboard-row');
  await expect(rows.first()).toHaveAttribute('data-key', 'ci_01');
  await page.getByTestId('funnel-touch-last').click();
  await expect(page).toHaveURL(/touch=last/);
  await expect(rows.first()).toHaveAttribute('data-key', 'ci_02');
  await page.getByTestId('funnel-touch-first').click();
  await expect(rows.first()).toHaveAttribute('data-key', 'ci_01');
});

test('a low_sample rate reads "low sample"', async ({ page }) => {
  await page.goto('/funnel/attribution?sample=1&period=7d');
  await expect(page.getByTestId('funnel-days-to-close')).toContainText('low sample');
  await expect(page.getByTestId('funnel-days-to-close')).not.toContainText(/\d+(\.\d)? d/);
});

test('content to cash: four counts and revenue as money with the close rate; the content share pins ?content=', async ({ page }) => {
  await page.goto('/funnel/attribution?sample=1');
  const steps = page.getByTestId('funnel-content-to-cash').getByRole('list', { name: 'Content to cash' }).getByRole('listitem');
  await expect(steps).toHaveCount(5);
  await expect(steps.nth(1)).toContainText('Visits: 9,603, 74 % from Clicks');
  await expect(steps.nth(4)).toContainText('Revenue: $41,912, 32 % from Bookings');
  const share = page.getByTestId('funnel-content-share').getByRole('group', { name: 'Revenue share by content' });
  await expect(share.locator('[data-rest]')).toHaveCount(1);
  const top = share.getByRole('button', { name: /^How I built an AI agency in 90 days/ });
  await top.click();
  await expect(page).toHaveURL(/content=ci_01/);
  await expect(top).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('funnel-leaderboard-row').and(page.locator('[data-key="ci_01"]'))).toHaveAttribute('aria-selected', 'true');
});

test('leads by warmth: a lead opens its Trakyo events, newest first', async ({ page }) => {
  await page.goto('/funnel/attribution?sample=1');
  await page.getByTestId('funnel-leads').getByTestId('funnel-lead').first().click();
  await expect(page).toHaveURL(/lead=trakyo%3Ald_|lead=trakyo:ld_/);
  const sheet = page.getByTestId('funnel-lead-sheet');
  const events = sheet.getByTestId('funnel-event');
  await expect(events.first()).toBeVisible();
  const ats = await events.evaluateAll((els) => els.map((e) => e.getAttribute('data-at') ?? ''));
  expect([...ats].sort().reverse()).toEqual(ats);
});

test('not set up keeps the layout', async ({ page }) => {
  await page.goto('/funnel/attribution');
  await expect(page.getByTestId('funnel-attribution')).toHaveAttribute('data-state', 'not_configured');
  await expect(page.getByRole('group', { name: 'Attribution period' })).toBeVisible();
  // Each region keeps its place with Trakyo's Set up inside it.
  for (const id of ['stats', 'cash', 'share', 'leaderboard', 'channels', 'timeseries', 'warmth']) {
    const region = page.locator(`[data-layout="funnel.attribution.${id}"]`);
    await expect(region, id).toBeVisible();
    await expect(region.locator('a[href$="/connections#trakyo"]').first(), id).toBeVisible();
    expect(await region.innerText(), id).not.toMatch(/\d/);
  }
  await expect(page.getByTestId('funnel-headline')).toContainText('Key Trakyo to see which content makes the money.');
  await expect(page.locator('[data-layout="funnel.attribution.leaderboard"]').getByRole('columnheader', { name: 'Content' })).toBeVisible();
  await expect(page.getByTestId('funnel-preview')).toBeVisible();
});
