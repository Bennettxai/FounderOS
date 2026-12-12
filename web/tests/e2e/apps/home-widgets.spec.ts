import type { Page } from '@playwright/test';
import { expect, test, waitForScreen } from '../fixtures';
import { withCanvas } from '../mocks/canvas';
import { win } from '../canvas/helpers';
import type { MockApiOptions } from '../mock-api';
import { API_URL } from '../mock-api';
import { HOME_WIDGETS } from '../../../src/modules/apps/widgets/map';
import { gotoWork } from './helpers';

// P-19 (P-apps.md §8): Home's 12 widgets on Work. With the same mock world,
// each widget shows the numbers its Home card shows; a section the API
// omits for the member says "Not available for your role"; MIOSA unset shows
// Not configured with its Set up link on Computers running.

const RICH = { connections: 'live', home: { world: 'rich' } } as MockApiOptions;
const numbers = (s: string) => (s.match(/\d[\d,.]*/g) ?? []).join(' ');

async function homeCard(page: Page, section: string) {
  await page.goto('/home');
  await waitForScreen(page);
  const card = page.locator(`[data-module="home"] [data-section="${section}"]`).first();
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute('data-state', 'loading');
  return card.innerText();
}

for (const w of HOME_WIDGETS) {
  test.describe(w.key, () => {
    const W = win('widget', { x: 40, y: 40, w: w.default.w + 120, h: w.default.h + 200, ref: { type: 'widget', id: w.key }, props: { widget: w.key }, title: w.title });
    test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [W] }, RICH) });

    test("shows its Home card's numbers", async ({ page }) => {
      const onHome = numbers(await homeCard(page, w.section));
      await gotoWork(page);
      const body = page.locator(`[data-home-widget="${w.key}"]`);
      await expect(body).toBeVisible();
      const card = body.locator(`[data-section="${w.section}"]`).first();
      await expect(card).toBeVisible();
      await expect(card).not.toHaveAttribute('data-state', 'loading');
      expect(numbers(await card.innerText())).toBe(onHome);
    });
  });
}

test.describe('roles and setup', () => {
  const REV = win('widget', { x: 40, y: 40, w: 600, h: 400, ref: { type: 'widget', id: 'home.revenue' }, props: { widget: 'home.revenue' }, title: 'Revenue' });
  const COMP = win('widget', { x: 700, y: 40, w: 480, h: 480, ref: { type: 'widget', id: 'home.computers' }, props: { widget: 'home.computers' }, title: 'Computers running' });
  test.use({ viewport: { width: 1800, height: 1100 }, apiOptions: withCanvas({ windows: [REV, COMP] }, { connections: 'not_set_up' }) });

  test('a placed Revenue widget says "Not available for your role" when the API omits revenue', async ({ page }) => {
    // The server leaves revenue out of this member's payload.
    await page.route(`${API_URL}/api/v1/fos/home?*`, (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('sections') !== 'revenue') return route.fallback();
      const origin = route.request().headers()['origin'] ?? '*';
      return route.fulfill({
        headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'content-type': 'application/json' },
        body: JSON.stringify({ as_of: '2026-12-11T10:00:00Z', sample: false, workspace: { name: 'Northwind', timezone: 'UTC', timezone_source: 'profile' }, greeting: { name: 'Ada', part_of_day: 'morning' }, sections: {}, status_line: [], status_pills: [] }),
      });
    });
    await gotoWork(page);
    await expect(page.locator('[data-home-widget="home.revenue"]').getByTestId('widget-not-for-role')).toHaveText('Not available for your role');
  });

  test('MIOSA unset: Computers running keeps its card with Not configured and a Set up link', async ({ page }) => {
    await gotoWork(page);
    const card = page.locator('[data-home-widget="home.computers"] [data-section="computers"]');
    await expect(card).toHaveAttribute('data-state', 'not_configured');
    await expect(card).toContainText('Not configured');
    await expect(card.locator('[data-setup-slug="miosa"]')).toBeVisible();
  });

  test("a member without revenue access isn't offered home.revenue in the Add menu", async ({ page }) => {
    // C's Add menu filters the catalog with offeredWidgets(sections) (widgets/map.ts): this member's Home payload has no revenue.
    await page.route(`${API_URL}/api/v1/fos/home*`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== '/api/v1/fos/home' || url.searchParams.get('sections')) return route.fallback();
      const origin = route.request().headers()['origin'] ?? '*';
      return route.fulfill({
        headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'content-type': 'application/json' },
        body: JSON.stringify({ as_of: '2026-12-11T10:00:00Z', sample: false, workspace: { name: 'Northwind', timezone: 'UTC', timezone_source: 'profile' }, greeting: { name: 'Ada', part_of_day: 'morning' }, sections: { spend: { state: 'not_configured' } }, status_line: [], status_pills: [] }),
      });
    });
    await gotoWork(page);
    await page.locator('[data-add-window]').first().click();
    const menu = page.locator('[data-add-menu]');
    await menu.getByRole('tab', { name: 'Widgets' }).click();
    await expect(menu.locator('[data-add-widget="home.spend"]')).toBeVisible();
    await expect(menu.locator('[data-add-widget="home.revenue"]')).toHaveCount(0);
    await expect(menu.locator('[data-add-widget="canvas.activity"]')).toBeVisible();
  });
});
