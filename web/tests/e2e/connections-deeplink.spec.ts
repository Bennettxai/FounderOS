import { expect, test } from './fixtures';

// M10-U03: deep links, aliases and the return path (spec/modules/M10-connections.md §3.3).

test.use({ apiOptions: { connections: 'not_set_up', connectionsOptions: { states: { stripe: 'live' } } } });

test('/connections#anthropic opens Model provider', async ({ page }) => {
  await page.goto('/connections#anthropic');
  const sheet = page.getByTestId('connection-sheet');
  await expect(sheet).toHaveAttribute('data-slug', 'llm');
  await expect(sheet).toContainText('Model provider');
  await expect(page).toHaveURL(/\/connections#llm$/);
  await expect(page.locator('[id="llm"]')).toBeFocused();
});

test('every alias resolves first', async ({ page }) => {
  for (const [alias, slug] of [
    ['ghl', 'gohighlevel'],
    ['email', 'gmail'],
    ['oe', 'optimalengine'],
  ]) {
    await page.goto(`/connections#${alias}`);
    await expect(page.getByTestId('connection-sheet')).toHaveAttribute('data-slug', slug);
    await expect(page).toHaveURL(new RegExp(`#${slug}$`));
  }
});

test('a Live entry is focused but its sheet stays shut', async ({ page }) => {
  await page.goto('/connections#stripe');
  await expect(page.locator('[id="stripe"]')).toBeFocused();
  await expect(page.getByTestId('connection-sheet')).toHaveCount(0);
});

test('?return=<path> brings you back once the entry works', async ({ page }) => {
  await page.goto('/connections?return=/studio#zernio');
  const sheet = page.getByTestId('connection-sheet');
  await expect(sheet.getByRole('button', { name: 'Back to Studio' })).toHaveCount(0);
  await sheet.getByLabel('API key').fill('zernio_key_000000000001');
  await sheet.getByRole('button', { name: 'Save' }).click();
  const back = sheet.getByText('Back to Studio');
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(/\/studio\/?$/);
});

test('?return=//evil is dropped', async ({ page }) => {
  await page.goto('/connections?return=//evil.example#zernio');
  const sheet = page.getByTestId('connection-sheet');
  await sheet.getByLabel('API key').fill('zernio_key_000000000001');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveAttribute('data-state', 'key_saved');
  await expect(sheet.getByText(/^Back to/)).toHaveCount(0);
  await expect(page.locator('a[href*="evil"]')).toHaveCount(0);
});
