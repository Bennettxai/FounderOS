import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { BRAIN_530, withBrain } from './mocks/brain';
import { settingsState, type SettingsState } from './mocks/settings';

/**
 * W06-17: the department to brain folder mapping, inline in Coverage and in
 * Settings, Workspace. The owner edits it; an admin (and everyone else) reads it.
 */

const DEPTS = BRAIN_530.nodes.filter((n) => n.kind === 'department');
const uuid = (id: string) => id.replace(/^department:/, '');
const SALES = DEPTS.find((d) => d.label === 'Sales')!;

/** Settings state whose departments are the brain fixture's, with the signed-in user in `role`. */
function withDepartments(role: 'owner' | 'admin'): SettingsState {
  const s = settingsState();
  s.departments = DEPTS.map((d, i) => ({ id: uuid(d.id), name: d.label, slug: d.label.toLowerCase(), tagline: null, colour_token: null, position: i, refs: 0 }));
  if (role === 'admin') {
    const me = s.members[0]!;
    s.members = [{ ...me, role: 'admin' }, { ...me, user_id: 'user-owner', name: 'Ola Owner', email: 'ola@example.com', role: 'owner' }];
  }
  return s;
}

const card = (page: Page) => page.getByTestId('brain-mapping-settings');

test.describe('Settings, Workspace: the owner', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live', settings: { state: withDepartments('owner') } }) });

  test('every department has a folder select; a pick saves and shows its source', async ({ page, api }) => {
    await page.goto('/settings');
    await expect(card(page)).toHaveAttribute('data-editable', 'true');
    await expect(card(page).getByTestId('brain-mapping')).toHaveCount(DEPTS.length);
    await card(page).getByRole('combobox', { name: 'Brain folder for Sales' }).click();
    await page.getByRole('option', { name: 'Marketing' }).click();
    await expect.poll(() => api.calls.some((c) => c.method === 'PUT' && c.url.pathname.endsWith(`/brain/mapping/${uuid(SALES.id)}`))).toBe(true);
    const sales = card(page).locator(`[data-testid="brain-mapping"][data-dept="${uuid(SALES.id)}"]`);
    await expect(sales).toContainText('Set by the owner');
    await expect(sales.getByRole('combobox')).toContainText('Marketing');
  });
});

test.describe('Settings, Workspace: an admin', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live', settings: { state: withDepartments('admin') } }) });

  test('reads every mapping and can change none', async ({ page }) => {
    await page.goto('/settings');
    await expect(card(page)).toHaveAttribute('data-editable', 'false');
    await expect(card(page)).toContainText('Only the owner changes these.');
    await expect(card(page).getByTestId('brain-mapping')).toHaveCount(DEPTS.length);
    await expect(card(page).getByRole('combobox')).toHaveCount(0);
    await expect(card(page).locator(`[data-dept="${uuid(SALES.id)}"]`)).toContainText('sales');
  });

  test('Coverage on /brain is read-only for an admin too', async ({ page }) => {
    await page.goto('/brain/files');
    const coverage = page.getByTestId('brain-coverage');
    await coverage.scrollIntoViewIfNeeded();
    await expect(coverage.getByTestId('brain-mapping').first()).toHaveAttribute('data-editable', 'false');
    await expect(coverage.getByRole('combobox')).toHaveCount(0);
  });
});

test.describe('Settings, Workspace: the brain not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }, { settings: { state: withDepartments('owner') } }) });

  test('says Not set up with its Set up link, never an empty list', async ({ page }) => {
    await page.goto('/settings');
    await expect(card(page)).toHaveAttribute('data-state', 'none');
    await expect(card(page)).toContainText('Not set up');
    await expect(card(page).locator('a[href$="/connections#optimalengine"]')).toBeVisible();
    await expect(card(page).getByTestId('brain-mapping')).toHaveCount(0);
  });
});

test.describe('Coverage on /brain: the owner', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live', settings: { state: withDepartments('owner') } }) });

  test('edits inline, and the Settings card shows the same mapping', async ({ page }) => {
    await page.goto('/brain/files');
    const coverage = page.getByTestId('brain-coverage');
    await coverage.scrollIntoViewIfNeeded();
    await coverage.getByRole('combobox', { name: 'Brain folder for Sales' }).click();
    await page.getByRole('option', { name: 'Never map' }).click();
    await expect(coverage.locator(`[data-testid="brain-mapping"][data-dept="${uuid(SALES.id)}"]`)).toContainText('Not mapped');
    await page.goto('/settings');
    await expect(card(page).locator(`[data-testid="brain-mapping"][data-dept="${uuid(SALES.id)}"]`).getByRole('combobox')).toContainText('Never map');
  });
});
