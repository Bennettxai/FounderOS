import { expect, test } from './fixtures';

/**
 * M04-U04: Journeys and the journey sheet (§3.6). A non-USD value shows in
 * its own currency, never converted; `?lead=` opens the sheet with the
 * Trakyo events newest first; the filters are typed search params.
 */
test('a non-USD value shows its own currency', async ({ page }) => {
  await page.goto('/funnel/journeys?sample=1&state=converted');
  const row = page.getByRole('row', { name: /Lena Sable/ });
  await expect(row.getByTestId('funnel-journey-value')).toHaveText('€31,000');
  await expect(page.getByRole('row', { name: /Hugo Vela/ }).getByTestId('funnel-journey-value')).toHaveText('$26,000');
});

test('?lead= opens the sheet with the touches and the Trakyo events newest first', async ({ page }) => {
  await page.goto('/funnel/journeys?sample=1&lead=attio%3Ad01');
  const sheet = page.getByTestId('funnel-journey-sheet');
  await expect(sheet).toContainText('Northwind retainer');
  await expect(sheet).toContainText('YouTube: How I built an AI agency in 90 days');
  const events = sheet.getByTestId('funnel-event');
  await expect(events.first()).toHaveAttribute('data-type', 'payment');
  const ats = await events.evaluateAll((els) => els.map((e) => e.getAttribute('data-at') ?? ''));
  expect([...ats].sort().reverse()).toEqual(ats);
  await expect(sheet.locator('a[href*="app.attio.com"]', { hasText: 'Open in Attio' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/lead=/);
});

test('clicking a row opens its sheet; filters live in the URL', async ({ page }) => {
  await page.goto('/funnel/journeys?sample=1');
  await page.getByRole('group', { name: 'State' }).getByText('Stalled').click();
  await expect(page).toHaveURL(/state=stalled/);
  await page.getByRole('row', { name: /Pioneer Clinic|Elena Park/ }).click();
  await expect(page).toHaveURL(/lead=attio/);
  await expect(page.getByTestId('funnel-journey-sheet')).toContainText('stalled');
});

test('decay map filters the table', async ({ page }) => {
  await page.goto('/funnel/journeys?sample=1');
  const map = page.getByTestId('funnel-decay-map').getByRole('grid', { name: 'Journeys by stage and days quiet' });
  await expect(map.getByRole('rowheader')).toHaveText(['First touch', 'Engaged', 'Nurtured', 'Opted in']);
  await expect(map.getByRole('gridcell')).toHaveCount(16);
  // Engaged, 8 to 21 days quiet.
  await map.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Engaged' }) }).getByRole('gridcell').nth(1).click();
  await expect(page).toHaveURL(/stage=engaged/);
  await expect(page).toHaveURL(/quiet=8-21/);
  await expect(page.getByTestId('funnel-quiet-filter')).toHaveText('Engaged, 8 to 21 days quiet');
  const quiet = await page.getByTestId('funnel-journeys-table').getByRole('row').evaluateAll((rows) => rows.length);
  expect(quiet).toBeGreaterThan(0);
  for (const row of await page.getByTestId('funnel-journeys-table').locator('tbody tr').all()) {
    const cells = await row.locator('td').allInnerTexts();
    if (cells.length < 4) continue;
    expect(cells[1]).toBe('Engaged');
    expect(Number(cells[3])).toBeGreaterThanOrEqual(8);
    expect(Number(cells[3])).toBeLessThanOrEqual(21);
  }
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page).not.toHaveURL(/quiet=/);
});

test('not set up keeps the layout', async ({ page }) => {
  await page.goto('/funnel/journeys');
  // The decay map, the filter bar, the table header and one in-table row with Not configured and Set up.
  await expect(page.getByTestId('funnel-decay-map').getByText('Not configured').first()).toBeVisible();
  await expect(page.getByTestId('funnel-journey-filters')).toBeVisible();
  const table = page.getByTestId('funnel-journeys-table');
  await expect(table.getByRole('columnheader', { name: 'Person or company' })).toBeVisible();
  const row = table.getByTestId('funnel-table-not-configured');
  await expect(row).toContainText('Not configured');
  await expect(row.locator('a[href$="/connections#attio"]')).toBeVisible();
  await expect(row.locator('a[href$="/connections#gohighlevel"]')).toBeVisible();
  expect(await table.innerText()).not.toMatch(/\d/);
});
