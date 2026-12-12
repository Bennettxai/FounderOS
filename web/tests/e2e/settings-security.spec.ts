import { E2E_WORKSPACE, expect, test } from './fixtures';
import { mockApi } from './mock-api';
import { settingsState } from './mocks/settings';

// M12-U07: revoking a second browser's session signs that browser out.
test("revoking another browser's session signs it out", async ({ page, browser, baseURL }) => {
  const state = settingsState();
  state.sessions.push({ id: 'sess-2', user_id: 'user-e2e', current_for: 'sess-2', device: 'iPhone', browser: 'Safari', ip: '203.0.113.9', created_at: '2026-11-22T09:00:00Z', last_active_at: '2026-11-22T09:30:00Z', expires_at: '2026-11-29T09:00:00Z' });

  const other = await browser.newContext({ baseURL });
  const phone = await other.newPage();
  await mockApi(phone, { settings: { state, sessionId: 'sess-2' } });
  await phone.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), E2E_WORKSPACE);
  await phone.goto('/settings/security');
  await expect(phone.getByTestId('sessions-table')).toContainText('This device');

  // This browser shares the server state through its own mock.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, { settings: { state, sessionId: 'sess-1' } });
  await page.goto('/settings/security');
  const row = page.locator('[data-session="sess-2"]');
  await expect(row).toContainText('iPhone');
  await row.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toHaveCount(0);

  await phone.reload();
  await expect(phone).toHaveURL(/\/login/);
  await other.close();
});

test('the password form checks its fields and changes the password', async ({ page, api }) => {
  await page.goto('/settings/security');
  await page.locator('input[aria-label="Current password"]').fill('Correct-Horse-Battery');
  await page.locator('input[aria-label="New password"]').fill('short');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('At least 12 characters')).toBeVisible();
  await page.locator('input[aria-label="New password"]').fill('a much longer secret');
  await page.locator('input[aria-label="Confirm new password"]').fill('a much longer secret');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Password changed. Your other sessions are signed out.')).toBeVisible();
  const call = api.calls.find((c) => c.url.pathname === '/api/v1/fos/settings/security/password');
  expect(call?.body).toEqual({ current_password: 'Correct-Horse-Battery', new_password: 'a much longer secret' });
});
