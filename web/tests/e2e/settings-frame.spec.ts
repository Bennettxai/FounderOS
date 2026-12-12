import { expect, test } from './fixtures';
import { settingsState } from './mocks/settings';

// M12-U01: the Settings frame is the library settings block; each tab is a
// route; a member sees admin controls disabled, with the reason.
const TABS = [
  { label: 'Workspace', path: '/settings', ready: '[data-testid="modules-list"]' },
  { label: 'People', path: '/settings/people', ready: '[data-testid="members-table"]' },
  { label: 'Models', path: '/settings/models', ready: '[data-testid="model-roles"]' },
  { label: 'Appearance', path: '/settings/appearance', ready: '[data-slot="appearance-picker"]' },
  { label: 'Notifications', path: '/settings/notifications', ready: '[data-testid="push-row"]' },
  { label: 'Security', path: '/settings/security', ready: '[data-testid="sessions-table"]' },
  { label: 'Setup', path: '/settings/setup', ready: '[data-step="manual.recovery"]' },
  { label: 'Danger zone', path: '/settings/danger', ready: 'text=Delete this workspace' },
];

for (const t of TABS) {
  test(`${t.path} renders the ${t.label} tab`, async ({ page }) => {
    await page.goto(t.path);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('tab', { name: t.label })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(t.ready).first()).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(TABS.length);
  });
}

test('choosing a tab moves to its route', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.locator('[data-testid="modules-list"]')).toBeVisible();
  await page.getByRole('tab', { name: 'Security' }).click();
  await expect(page).toHaveURL(/\/settings\/security$/);
  await expect(page.locator('[data-testid="sessions-table"]')).toBeVisible();
  await page.getByRole('tab', { name: 'Workspace' }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test.describe('as a member', () => {
  const state = settingsState({ owner: { id: 'user-owner', name: 'Olu Owner', email: 'olu@example.com' } });
  state.members.push({ user_id: 'user-e2e', name: 'Ada Founder', email: 'ada@example.com', role: 'member', status: 'active', joined_at: '2026-11-22T10:00:00Z', last_active_at: '2026-11-22T10:00:00Z' });
  test.use({ apiOptions: { settings: { state } } });

  test('admin controls are off and say why', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.locator('[data-testid="modules-list"]')).toBeVisible();
    await expect(page.locator('input[aria-label="Workspace name"]')).toBeDisabled();
    const studio = page.getByRole('switch', { name: 'Studio on' });
    await expect(studio).toHaveAttribute('aria-disabled', 'true');
    await expect(studio).toHaveAttribute('title', 'Admins change this');
    await expect(page.getByRole('button', { name: 'Upload logo' })).toHaveAttribute('title', 'Admins change this');
    await page.getByRole('tab', { name: 'People' }).click();
    await expect(page.getByRole('button', { name: 'New invite' })).toHaveAttribute('title', 'Managers and admins invite people');
    await page.getByRole('tab', { name: 'Danger zone' }).click();
    await expect(page.getByRole('button', { name: 'Delete workspace' })).toHaveAttribute('title', 'Owners delete the workspace');
  });
});
