import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { DEMO_WORKSPACE_ID, withDemo } from './mocks/demo';
import { settingsState } from './mocks/settings';

// W12-19: the demo workspace switch in Settings, Workspace.

const card = (page: Page) => page.getByTestId('settings-demo');

test.describe('the owner, with the install allowing it', () => {
  // After Open, the page is in the demo workspace, where the route is 404.
  test.use({ apiOptions: withDemo({ allowed: true }) });

  test('owner sees switch, admin does not', async ({ page }) => {
    await page.goto('/settings');
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('for filming and client demos');
    await expect(card(page).getByTestId('demo-switch')).not.toBeChecked();
  });

  test('progress to ready then open', async ({ page, api }) => {
    await page.goto('/settings');
    await card(page).getByTestId('demo-switch').click();
    await expect(card(page).getByTestId('demo-progress')).toBeVisible();
    await expect(card(page).getByTestId('demo-ready')).toBeVisible({
      timeout: 15_000,
    });
    await expect(card(page)).toContainText('Pinecrest');
    await expect(card(page)).toContainText('World date 2026-11-24');
    expect(api.calls.filter((c) => c.method === 'PUT' && c.url.pathname.endsWith('/settings/demo')).map((c) => c.body)).toEqual([{ on: true }]);
    await card(page).getByTestId('demo-open').click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe(DEMO_WORKSPACE_ID);
  });
});

test.describe('off asks to confirm', () => {
  test.use({ apiOptions: withDemo({ allowed: true, ready: true }) });

  test('off asks to confirm', async ({ page, api }) => {
    await page.goto('/settings');
    await expect(card(page).getByTestId('demo-ready')).toBeVisible();
    await card(page).getByTestId('demo-switch').click();
    const dialog = page.getByTestId('demo-confirm');
    await expect(dialog).toContainText('deletes the demo workspace and everything in it');
    await expect(dialog).toContainText('Real workspaces are not touched');
    expect(api.calls.some((c) => c.method === 'PUT')).toBe(false);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page).getByTestId('demo-switch')).toBeChecked();
    await card(page).getByTestId('demo-switch').click();
    await page.getByTestId('demo-confirm-action').click();
    await expect.poll(() => api.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ on: false }]);
    await expect(card(page).getByTestId('demo-switch')).not.toBeChecked();
  });
});

test.describe('an admin', () => {
  const s = settingsState();
  const me = s.members[0]!;
  s.members = [
    { ...me, role: 'admin' },
    {
      ...me,
      user_id: 'user-owner',
      name: 'Ola Owner',
      email: 'ola@example.com',
      role: 'owner',
    },
  ];
  test.use({
    apiOptions: withDemo({ allowed: true }, { settings: { state: s } }),
  });

  test('owner sees switch, admin does not', async ({ page, api }) => {
    await page.goto('/settings');
    await expect(page.getByText('Workspace profile')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    expect(api.calls.some((c) => c.url.pathname.startsWith('/api/v1/fos/settings/demo'))).toBe(false);
  });
});

test.describe('the install not allowing it', () => {
  test('the section is absent', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByText('Workspace profile')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });
});

test.describe('inside the demo workspace', () => {
  test.use({
    apiOptions: withDemo({ allowed: true, ready: true, inside: true }),
  });

  test('no switch inside the demo workspace', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByText('Workspace profile')).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });
});
