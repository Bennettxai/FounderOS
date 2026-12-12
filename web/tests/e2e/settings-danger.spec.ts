import { expect, test } from './fixtures';

// M12-U09: delete answers 412 first; the dialog names the counts and needs
// the typed slug.
test.use({ expectedHttpErrors: ['/api/v1/fos/settings/danger/delete-workspace', '/api/v1/fos/settings/danger/leave'] });

test('deleting the workspace states what goes and needs the typed slug', async ({ page, api }) => {
  await page.goto('/settings/danger');
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  const dialog = page.getByTestId('danger-dialog');
  await expect(dialog).toContainText('3 agents');
  await expect(dialog).toContainText('12 threads');
  await expect(dialog).toContainText('41 files');
  await expect(dialog).toContainText('the OptimalEngine workspace');
  const go = dialog.getByRole('button', { name: 'Delete workspace' });
  await expect(go).toBeDisabled();
  await dialog.locator('input[aria-label="Type to confirm"]').fill('wrong');
  await expect(go).toBeDisabled();
  await dialog.locator('input[aria-label="Type to confirm"]').fill('northwind');
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page).toHaveURL(/\/$/);
  const calls = api.calls.filter((c) => c.url.pathname === '/api/v1/fos/settings/danger/delete-workspace').map((c) => c.body);
  expect(calls).toEqual([
    { confirm_slug: '', confirm: false },
    { confirm_slug: 'northwind', confirm: true },
  ]);
});

test('the last owner is told to transfer before leaving', async ({ page }) => {
  await page.goto('/settings/danger');
  await page.getByRole('button', { name: 'Leave workspace' }).click();
  await expect(page.getByText('A workspace needs an owner. Transfer ownership before you leave.')).toBeVisible();
});
