import { expect, test } from './fixtures';

// M12-U04: with llm forced off, the provider says Not set up with a Set up link.
test.use({ apiOptions: { connections: 'not_set_up' } });

test('Models shows Not set up and a Set up link when llm is off', async ({ page }) => {
  await page.goto('/settings/models');
  const region = page.locator('[data-depends="llm"]');
  await expect(region.getByText('Not set up', { exact: true })).toBeVisible();
  await expect(region.locator('a[href$="/connections#llm"]')).toBeVisible();
  await expect(page.getByTestId('model-roles')).toContainText('claude-haiku-5-5');
});

test.describe('with a live provider and its model list', () => {
  test.use({ apiOptions: { connections: 'live', settings: { availableModels: ['claude-haiku-5-5', 'claude-sonnet-5-5'] } } });
  test('roles pick from the live list and save through the save bar', async ({ page, api }) => {
    await page.goto('/settings/models');
    await expect(page.locator('[data-depends="llm"]').getByText('Live', { exact: true })).toBeVisible();
    await page.getByRole('combobox', { name: 'Cheap model' }).click();
    await page.getByRole('option', { name: 'claude-sonnet-5-5' }).click();
    await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden();
    const put = api.calls.find((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/fos/settings/models');
    expect(put?.body).toMatchObject({ model_cheap: 'claude-sonnet-5-5' });
  });
});

test.describe('with the fake model', () => {
  test.use({ apiOptions: { settings: { fakeLlm: true } } });
  test('it says no model is called, never Live', async ({ page }) => {
    await page.goto('/settings/models');
    await expect(page.getByText('Fake model on. No model is called.')).toBeVisible();
    await expect(page.locator('[data-depends="llm"]').getByText('Live', { exact: true })).toHaveCount(0);
  });
});
