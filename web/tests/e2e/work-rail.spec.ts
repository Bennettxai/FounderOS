import type { Page } from '@playwright/test';
import { expect, test, waitForScreen } from './fixtures';
import type { MockApiOptions } from './mock-api';
import { terminalsMock } from './mocks/terminals';
import { instrumentRoutes } from './mocks/instrument';
import { withW13 } from './mocks/w13';

/**
 * C-64 (C §3.11, CR80): the rail replaces 2.1's grouped sidebar on every
 * page, not only /work. Work, Terminals, Brain, Agents, Apps (P's drawer,
 * with the member's pins under it), Settings at the bottom. `Alt` 1 to 6 in
 * a browser tab and `Cmd` 1 to 6 in the app go to the items top to bottom.
 * On /work the 2.1 chat dock is not drawn: the conductor bar takes the
 * bottom centre (2.1 CR21's rule).
 */

const rail = (page: Page) => page.getByRole('navigation', { name: 'FounderOS navigation' });
// Keyboard and dock checks navigate into Brain, which loads the member's preferences.
test.beforeEach(async ({ page }) => { await instrumentRoutes(page); });
const item = (page: Page, name: string) => rail(page).locator('[data-slot="sidebar-menu-button"]', { hasText: new RegExp(`^${name}$`) });

test('apps opens the drawer', async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(item(page, 'Work')).toHaveAttribute('aria-current', 'page');
  await item(page, 'Apps').click();
  await expect(page.getByTestId('apps-drawer')).toBeVisible();
  // The drawer opens at the rail's edge, under the top bar.
  const railBox = (await rail(page).boundingBox())!;
  await expect.poll(async () => Math.abs((await page.getByTestId('apps-drawer').boundingBox())!.x - (railBox.x + railBox.width))).toBeLessThanOrEqual(1);
  // And on any other page: the rail is the app's, not Work's.
  await page.keyboard.press('Escape');
  await page.goto('/studio');
  await waitForScreen(page);
  await item(page, 'Apps').click();
  await expect(page.getByTestId('apps-drawer')).toBeVisible();
});

test.describe('with pins', () => {
  test.use({ apiOptions: { apps: { pins: ['funnel', 'studio', 'usage'] } } as MockApiOptions });

  test('pins listed in order', async ({ page }) => {
    await page.goto('/work');
    await waitForScreen(page);
    const pinned = rail(page).locator('[data-slot="sidebar-group"]', { hasText: 'Pinned' }).locator('[data-slot="sidebar-menu-button"]');
    await expect(pinned).toHaveText(['Funnel', 'Studio', 'Usage']);
    await pinned.nth(1).click();
    await expect(page).toHaveURL(/\/studio$/);
    // The pin lights for its own page.
    await expect(pinned.nth(1)).toHaveAttribute('aria-current', 'page');
  });
});

test.describe('terminals (T is in)', () => {
  // T's e2e mock doesn't answer GET /terminals/sessions yet (the Terminals finisher's); the page reads it on open.
  test.use({ apiOptions: withW13({ electron: true, operator: { operator: true, reason: 'ok' } }), expectedHttpErrors: ['/api/v1/fos/terminals/sessions'] });

  test('terminals is enabled and opens /terminals', async ({ page }) => {
    await terminalsMock(page);
    await page.goto('/work');
    await waitForScreen(page);
    const t = item(page, 'Terminals');
    await expect(t).toBeEnabled();
    await expect(t).toHaveAttribute('href', '/terminals');
    await t.click();
    await expect(page).toHaveURL(/\/terminals$/);
    await expect(page.locator('[data-slot="terminals-page"]')).toBeVisible();
    await expect(item(page, 'Terminals')).toHaveAttribute('aria-current', 'page');
  });

  test('Cmd 1 to Cmd 6 in the app go to the rail items', async ({ page }) => {
    await terminalsMock(page);
    await page.goto('/studio');
    await waitForScreen(page);
    await page.keyboard.press('Meta+Digit3');
    await expect(page).toHaveURL(/\/brain$/);
    await page.keyboard.press('Meta+Digit1');
    await expect(page).toHaveURL(/\/work$/);
    // Alt is a browser tab's modifier, not the app's.
    await page.keyboard.press('Alt+Digit6');
    await expect(page).toHaveURL(/\/work$/);
  });
});

test('the 2.1 grouped sidebar is gone; its modules are in Apps', async ({ page }) => {
  await page.goto('/studio');
  await waitForScreen(page);
  await expect(rail(page).locator('[data-slot="sidebar-menu-button"]')).toHaveText(['Work', 'Terminals', 'Brain', 'Agents', 'Apps', 'Settings']);
  for (const group of ['Make', 'Workforce', 'Knowledge', 'System']) await expect(rail(page).getByText(group, { exact: true })).toHaveCount(0);
  // Nothing in the rail is lit on Studio (it isn't pinned); the crumb still names it.
  await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(0);
  await expect(page.getByTestId('topbar-page')).toHaveText('Studio');
  await item(page, 'Apps').click();
  await expect(page.locator('[data-testid="apps-drawer"] [data-app-row="studio"]')).toBeVisible();
});

test('Alt 1 to Alt 6 in a browser go to the rail items, top to bottom; never while typing', async ({ page }) => {
  await page.goto('/studio');
  await waitForScreen(page);
  const cases: [string, RegExp][] = [
    ['Alt+Digit3', /\/brain$/],
    ['Alt+Digit4', /\/agents$/],
    ['Alt+Digit6', /\/settings$/],
    ['Alt+Digit1', /\/work$/],
  ];
  for (const [key, url] of cases) {
    await page.keyboard.press(key);
    await expect(page).toHaveURL(url);
  }
  await page.keyboard.press('Alt+Digit5');
  await expect(page.getByTestId('apps-drawer')).toBeVisible();
  // Typing: the field keeps the key.
  await page.getByTestId('apps-search').focus();
  await page.keyboard.press('Alt+Digit3');
  await expect(page).toHaveURL(/\/work$/);
  // 2.1's bare digits are gone with its sidebar.
  await page.keyboard.press('Escape');
  await page.locator('body').press('3');
  await expect(page).toHaveURL(/\/work$/);
});

test('the chat dock is not drawn on /work; it is everywhere else', async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-conductor-frame]')).toBeVisible();
  await expect(page.getByTestId('chat-dock-bar')).toHaveCount(0);
  await expect(page.getByTestId('chat-dock-toggle')).toHaveCount(0);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
  await expect(page.getByRole('complementary', { name: 'Chat dock' })).toHaveCount(0);
  await item(page, 'Brain').click();
  await expect(page).toHaveURL(/\/brain$/);
  await expect(page.getByTestId('chat-dock-toggle')).toBeVisible();
});
