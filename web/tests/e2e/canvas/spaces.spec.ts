import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { E2E_SPACE, withCanvas } from '../mocks/canvas';
import { settingsState } from '../mocks/settings';
import { loadCanvasApi } from './canvas-helpers';
import { openWork } from './helpers';

/**
 * C-70 (C §3.11): spaces from the top bar's space menu. List and switch,
 * create, rename, delete (the space's owner or an admin; never a member's
 * default space), and /work opens the space last opened on this device.
 * The server half is TestSpacesCRUD, TestSpaceDeleteRole and
 * TestDefaultSpacePerMember.
 */

const LAUNCH = '01900000-0000-7000-8000-0000000d0001';
const THEIRS = '01900000-0000-7000-8000-0000000d0002';
const spaceMenu = (page: Page) => page.locator('[data-space-menu]');

test.use({ apiOptions: withCanvas({ spaces: [{ id: LAUNCH, name: 'Launch' }, { id: THEIRS, name: 'Ops', owner_user_id: 'someone-else' }] }) });

test('list, switch, create and rename', async ({ page, api }) => {
  await openWork(page);
  await expect(spaceMenu(page)).toHaveText('Work');
  await spaceMenu(page).click();
  await expect(page.getByRole('menuitem')).toContainText(['Work', 'Launch', 'Ops', 'New space', 'Rename space']);
  await page.getByRole('menuitem', { name: 'Launch' }).click();
  await expect(page).toHaveURL(new RegExp(`/work/${LAUNCH}$`));
  await expect(spaceMenu(page)).toHaveText('Launch');

  await spaceMenu(page).click();
  await page.getByRole('menuitem', { name: 'New space' }).click();
  await expect(spaceMenu(page)).toHaveText('New space');
  expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/canvas/spaces')).toHaveLength(1);

  await spaceMenu(page).click();
  await page.getByRole('menuitem', { name: 'Rename space' }).click();
  const dialog = page.getByRole('dialog', { name: 'Rename space' });
  await dialog.getByRole('textbox', { name: 'Space name' }).fill('Launch week');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(spaceMenu(page)).toHaveText('Launch week');
  const patch = api.calls.find((c) => c.method === 'PATCH');
  expect(patch?.body).toEqual({ name: 'Launch week' });
});

test('delete: owner or admin, never the default space', async ({ page, api }) => {
  await openWork(page, `/work/${LAUNCH}`);
  await spaceMenu(page).click();
  await page.getByRole('menuitem', { name: 'Delete space' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Delete Launch?');
  await confirm.getByRole('button', { name: 'Delete space' }).click();
  await expect(page).toHaveURL(/\/work$/);
  expect(api.calls.filter((c) => c.method === 'DELETE' && c.url.pathname === `/api/v1/fos/canvas/${LAUNCH}`)).toHaveLength(1);
  await expect(spaceMenu(page)).toHaveText('Work');
  // The default space has no Delete.
  await spaceMenu(page).click();
  await expect(page.getByRole('menuitem', { name: 'Launch' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Delete space' })).toHaveCount(0);
});

test.describe('as a member', () => {
  const state = settingsState({ owner: { id: 'user-owner', name: 'Olu Owner', email: 'olu@example.com' } });
  state.members.push({ user_id: 'user-e2e', name: 'Ada Founder', email: 'ada@example.com', role: 'member', status: 'active', joined_at: '2026-11-22T10:00:00Z', last_active_at: '2026-11-22T10:00:00Z' });
  test.use({ apiOptions: withCanvas({ role: 'member', spaces: [{ id: THEIRS, name: 'Ops', owner_user_id: 'someone-else' }] }, { settings: { state } }) });

  test("a member can't delete someone else's space", async ({ page }) => {
    await openWork(page, `/work/${THEIRS}`);
    await spaceMenu(page).click();
    await expect(page.getByRole('menuitem', { name: 'Rename space' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Delete space' })).toHaveCount(0);
  });
});

test('last opened remembered', async ({ page }) => {
  await openWork(page, `/work/${LAUNCH}`);
  await expect(spaceMenu(page)).toHaveText('Launch');
  await page.goto('/studio');
  await page.goto('/work');
  await expect(spaceMenu(page)).toHaveText('Launch');
  await expect(page).toHaveURL(/\/work$/);
  // Back to the default space, and /work follows.
  await spaceMenu(page).click();
  await page.locator(`[data-space-item="${E2E_SPACE}"]`).click();
  await page.goto('/work');
  await expect(spaceMenu(page)).toHaveText('Work');
});

test.describe('a space saved with snap off', () => {
  test.use({ apiOptions: withCanvas({ settings: { snap: false, grid: 24 } }) });

  test("opens with the space's own settings (C-16)", async ({ page }) => {
    await openWork(page);
    await loadCanvasApi(page);
    expect(await page.evaluate(() => ({ snap: window.__eng().settings.snap, grid: window.__eng().settings.grid }))).toEqual({ snap: false, grid: 24 });
  });
});
