import { E2E_WORKSPACE, expect, test } from './fixtures';
import { mockApi } from './mock-api';
import { settingsState } from './mocks/settings';

// M12-U11: a second user accepts once; reuse shows the dead link; the token
// leaves the address and the history.
test('a second user accepts an invite once', async ({ page, browser, baseURL }) => {
  const state = settingsState();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, { settings: { state } });
  await page.goto('/settings/people');
  await page.getByRole('button', { name: 'New invite' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create link' }).click();
  const link = await page.getByRole('dialog').getByTestId('invite-link').inputValue();
  const token = link.replace('founderos://join/', '');
  expect(token).toMatch(/^ws-e2e\./);

  const ctx = await browser.newContext({ baseURL });
  const sam = await ctx.newPage();
  const samApi = await mockApi(sam, {
    user: { id: 'user-sam', name: 'Sam Seller', email: 'sam@example.com', password: 'Sam-Password-123' },
    workspaces: [{ id: 'ws-sam', name: 'Sam & Co', slug: 'sam-co', owner_id: 'user-sam' }],
    settings: { state, user: { id: 'user-sam', name: 'Sam Seller', email: 'sam@example.com' } },
  });
  await sam.addInitScript((id) => localStorage.setItem('fos-workspace-id', id), 'ws-sam');
  await sam.goto(`/join/${token}`);
  await expect(sam).toHaveURL(/\/join$/);
  expect(sam.url()).not.toContain(token);
  const summary = sam.getByTestId('invite-summary');
  await expect(summary).toContainText('Join Northwind');
  await expect(summary).toContainText('Member');
  await expect(summary).toContainText('Ada Founder');
  await summary.getByRole('button', { name: 'Accept' }).click();
  await expect(sam).toHaveURL(/\/$/);
  expect(await sam.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe(E2E_WORKSPACE);
  expect(state.members.some((m) => m.user_id === 'user-sam' && m.role === 'member')).toBe(true);
  expect(samApi.calls.filter((c) => c.url.pathname === '/api/v1/fos/invites/redeem')).toHaveLength(1);

  // The link is spent: a second visit shows the dead-link state.
  await sam.goto(`/join/${token}`);
  await expect(sam.getByTestId('invite-dead')).toContainText("This invite link doesn't work. Ask for a new one.");
  // The token never stays in the history.
  await sam.goBack();
  expect(sam.url()).not.toContain(token);
  await ctx.close();
});
