import { expect, test } from './fixtures';

/** M04-U05: Archive (§3.7): decayed journeys and the Closed Lost line. Read-only. */
test('decayed journeys and "Closed Lost: {n} excluded"', async ({ page }) => {
  await page.goto('/funnel/archive?sample=1');
  await expect(page.getByTestId('funnel-closed-lost')).toHaveText('Closed Lost: 5 excluded');
  for (const name of ['Iris Meridian', 'Ben Frost', 'Kai Oak']) await expect(page.getByRole('row', { name: new RegExp(name) })).toBeVisible();
  await expect(page.getByRole('button', { name: /Delete|Register/ })).toHaveCount(0);
});

test('not set up keeps the layout', async ({ page }) => {
  await page.goto('/funnel/archive');
  const table = page.getByTestId('funnel-archive-table');
  await expect(table.getByRole('columnheader', { name: 'Person or company' })).toBeVisible();
  const row = table.getByTestId('funnel-table-not-configured');
  await expect(row).toContainText('Not configured');
  await expect(row.locator('a[href$="/connections#gohighlevel"]')).toBeVisible();
  // No Closed Lost number without a source.
  await expect(page.getByTestId('funnel-closed-lost')).toHaveCount(0);
  expect(await table.innerText()).not.toMatch(/\d/);
});
