import { expect, test } from './fixtures';

// M12-U03: the invite link is shown once; a second look has no link; revoke.
test('a new invite link is shown once, never again, and can be revoked', async ({ page, api }) => {
  await page.goto('/settings/people');
  await page.getByRole('button', { name: 'New invite' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[aria-label="Invite note"]').fill('For Sam');
  await dialog.getByRole('button', { name: 'Create link' }).click();
  const link = dialog.getByTestId('invite-link');
  await expect(link).toHaveValue(/^founderos:\/\/join\/ws-e2e\./);
  await expect(dialog).toContainText("Copy it now. It can't be shown again.");
  await expect(dialog).toContainText("points at this install's server");
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The list and a second open show no link.
  const row = page.getByTestId('invites-table').locator('tbody tr').first();
  await expect(row).toContainText('For Sam');
  await expect(row).toContainText('Open');
  await expect(page.getByText('founderos://join/')).toHaveCount(0);
  await page.getByRole('button', { name: 'New invite' }).click();
  await expect(page.getByRole('dialog').getByTestId('invite-link')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Create link' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.reload();
  await expect(page.getByTestId('invites-table')).toBeVisible();
  await expect(page.getByText('founderos://join/')).toHaveCount(0);
  const list = api.calls.filter((c) => c.method === 'GET' && c.url.pathname === '/api/v1/fos/settings/invites');
  expect(list.length).toBeGreaterThan(0);

  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('Revoked');
});

test('members show with their role, and the permission matrix opens', async ({ page }) => {
  await page.goto('/settings/people');
  const table = page.getByTestId('members-table');
  await expect(table).toContainText('Ada Founder');
  await expect(table).toContainText('Owner');
  await page.getByRole('button', { name: 'Show the permission matrix' }).click();
  await expect(page.getByTestId('roles-matrix')).toContainText('settings.invites.create');
});
