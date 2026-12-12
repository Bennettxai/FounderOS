import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/**
 * W04-24, W04-25 and W04-28: Home shows the business. Agents carry their W05
 * avatars; the usage card is owners' and admins' (omitted otherwise); and
 * with nothing keyed every region keeps its place with its own Set up link.
 */

test.describe('ready', () => {
  test.use({ apiOptions: { connections: 'live' }, viewport: { width: 1440, height: 900 } });

  test('agents rows show avatars', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const runs = page.getByTestId('home-agent-run');
    await expect(runs).toHaveCount(4);
    for (const row of await runs.all()) await expect(row.locator('[data-agent-avatar]')).toHaveCount(1);
    await expect(runs.first().locator('[data-agent-avatar]')).toHaveAttribute('data-agent-id', 'agent-ada');
    const live = page.getByTestId('home-agent-live');
    await expect(live).toHaveCount(4);
    await expect(live.first().locator('[data-agent-avatar]')).toBeVisible();
    await expect(page.getByTestId('home-agents-more')).toHaveText('+10 more');
    // No initials anywhere on Home.
    const letters = await page.locator('[data-agent-id] [data-slot="avatar-fallback"]').evaluateAll((els) => els.filter((e) => /\S/.test(e.textContent ?? '')).length);
    expect(letters).toBe(0);
  });

  test('the business: heroes, KPIs, pills, inbound and revenue by source', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1, name: 'Good morning, Ada' })).toBeVisible();
    const pills = page.getByTestId('home-pills');
    await expect(pills.locator('[data-pill="health"]')).toHaveText('1 needs attention');
    await expect(pills.locator('[data-pill="inbound"]')).toHaveText('22 inbound today');
    await expect(pills.locator('[data-pill="agents"]')).toHaveText('14/17 agents live');
    await expect(page.locator('[data-section="revenue"] [role="img"]').first()).toHaveAttribute('aria-label', 'Revenue this year: $631K');
    await expect(page.locator('[data-section="inbound-hero"]')).toContainText('Inbound · today');
    await expect(page.locator('[data-kpi="connections"]')).toContainText('of 17 systems');
    await expect(page.locator('[data-kpi="runs"] [role="img"]').first()).toHaveAttribute('aria-label', 'runs · 7d: 212');
    await expect(page.locator('[data-section="by_category"]')).toContainText('$347,100.00');
    await expect(page.locator('[data-section="brain"]')).toContainText('changed in the last 30 days');
    await expect(page.locator('[data-section="audience"]')).toContainText('@northwind');
  });

  test('usage omitted for manager', async ({ page }) => {
    // The server leaves the usage section out below admin (W04 §3.6); Home draws nothing in its place.
    const m = richHome();
    delete m.sections.usage;
    await routeHome(page, m);
    await page.goto('/home');
    await expect(page.locator('[data-section="needs_you"]')).toBeVisible();
    await expect(page.getByTestId('home-usage')).toHaveCount(0);
    await expect(page.locator('[data-layout="home.by-category"]')).toBeVisible();
  });
});

const REGIONS = [
  'home.header',
  'home.left',
  'home.main',
  'home.right',
  'home.heroes',
  'home.kpis',
  'home.command',
  'home.needs-done',
  'home.inbound',
  'home.by-category',
  'home.usage',
  'home.agents',
  'home.brain',
  'home.audience',
  'home.agents-live',
];

test.describe('not set up', () => {
  test.use({ apiOptions: { connections: 'not_set_up' }, viewport: { width: 1440, height: 900 } });
  test('nothing keyed keeps every region', async ({ page }) => {
    await routeHome(page, freshHome('not_set_up'));
    await page.goto('/home');
    await expect(page.locator('[data-section="computers"][data-state="not_configured"]')).toBeVisible();
    for (const id of REGIONS) {
      const box = await page.locator(`[data-layout="${id}"]`).first().boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.width, id).toBeGreaterThan(48);
      expect(box!.height, id).toBeGreaterThan(16);
    }
    // Revenue keeps its face: the absent mark, Not configured and Set up, never $0.
    const rev = page.locator('[data-section="revenue"]');
    await expect(rev.locator('a', { hasText: 'Set up' })).toHaveAttribute('href', '/connections#attio');
    await expect(rev).toContainText('Not configured');
    expect(await rev.innerText()).not.toMatch(/\d/);
    await expect(page.locator('[data-section="brain"] a', { hasText: 'Set up' })).toHaveAttribute('href', '/connections#optimalengine');
    await expect(page.locator('[data-section="audience"] a', { hasText: 'Set up' })).toHaveAttribute('href', '/connections#contentlab');
    await expect(page.getByTestId('home-pills').locator('[data-pill="inbound"]')).toHaveCount(0);
  });
});
