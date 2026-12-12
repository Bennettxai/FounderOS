import { expect, test } from './fixtures';

// M12-U02: the save bar survives a tab switch; a module switched off leaves
// the rail (2.2 CR80: the rail replaced the sidebar) and its route is Page
// not found; departments start empty.
test('the save bar survives a tab switch and saves the profile', async ({ page, api }) => {
  await page.goto('/settings');
  const tagline = page.getByLabel('Tagline');
  await expect(tagline).toBeEnabled();
  await tagline.fill('Espresso machines for cafes');
  const bar = page.getByRole('region', { name: 'Unsaved changes' });
  await expect(bar).toBeVisible();
  await page.getByRole('tab', { name: 'People' }).click();
  await expect(page).toHaveURL(/\/settings\/people$/);
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Save' }).click();
  await expect(bar).toBeHidden();
  const put = api.calls.find((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/fos/settings/profile');
  expect(put?.body).toMatchObject({ tagline: 'Espresso machines for cafes', name: 'Northwind' });
  await page.getByRole('tab', { name: 'Workspace' }).click();
  await expect(page.getByLabel('Tagline')).toHaveValue('Espresso machines for cafes');
});

test('Discard puts the saved values back', async ({ page }) => {
  await page.goto('/settings');
  await page.getByLabel('Website').fill('http://not-https.example');
  await expect(page.getByText('Use an https:// address')).toBeVisible();
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByLabel('Website')).toHaveValue('');
});

test('a module switched off leaves the rail and its route answers Page not found', async ({ page }) => {
  await page.goto('/settings');
  const nav = page.getByRole('navigation', { name: 'FounderOS navigation' });
  await expect(nav.getByRole('link', { name: 'Agents', exact: true })).toBeVisible();
  await page.getByRole('switch', { name: 'Agents on' }).click();
  await expect(page.getByText('Agents is off. Its data is kept.')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Agents', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-module="home"]').getByText('Always on')).toBeVisible();
  await page.goto('/agents');
  await expect(page.getByTestId('not-found')).toContainText('Page not found');
});

test('departments start empty and the first one is named by hand', async ({ page }) => {
  await page.goto('/settings');
  const empty = page.getByTestId('departments-empty');
  await expect(empty).toContainText('No departments yet. Name the first one.');
  await empty.getByRole('button', { name: 'Add a department' }).click();
  await page.locator('input[aria-label="Department name"]').fill('Field service');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByTestId('departments-list')).toContainText('Field service');
  await expect(empty).toHaveCount(0);
});
