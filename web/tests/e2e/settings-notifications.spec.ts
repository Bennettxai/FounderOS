import { expect, test } from './fixtures';

// M12-U06: the channels and quiet hours save through the save bar; push says
// Not configured with a Set up link until web push is set up.
test('channels save through the save bar; push is Not configured', async ({ page, api }) => {
  await page.goto('/settings/notifications');
  const push = page.getByTestId('push-row');
  await expect(push).toContainText('Not configured');
  await expect(push.locator('a[href="/connections"]')).toContainText('Set up');
  await page.getByRole('switch', { name: 'Email notifications' }).click();
  await page.getByRole('switch', { name: 'Quiet hours' }).click();
  await page.getByRole('region', { name: 'Unsaved changes' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('region', { name: 'Unsaved changes' })).toBeHidden();
  const put = api.calls.find((c) => c.method === 'PUT' && c.url.pathname === '/api/v1/notifications/preferences');
  expect(put?.body).toMatchObject({ email_enabled: false, quiet_hours_enabled: true, quiet_hours_start: '22:00', quiet_hours_end: '07:00' });
});

test.describe('with web push set up', () => {
  test.use({ apiOptions: { settings: { push: true } } });
  test('push is a switch', async ({ page }) => {
    await page.goto('/settings/notifications');
    await expect(page.getByRole('switch', { name: 'Push notifications' })).toBeVisible();
    await expect(page.getByTestId('push-row')).not.toContainText('Not configured');
  });
});
