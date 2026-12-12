import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/** M01-U05: Computers running (§3.2). Unknown rates are "Rate not given"; Not configured is M10's call. */
test.describe('Computers running', () => {
  test('lists each machine with its rate, and the per-hour total over known rates', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const card = page.locator('[data-section="computers"]');
    await expect(card).toHaveAttribute('data-state', 'ready');
    await expect(card).toContainText('$1.10 an hour · 1 without a rate');
    await expect(card.getByLabel('3 computers running')).toBeVisible();
    const mac = card.locator('[data-row="c-3"]');
    await expect(mac).toContainText('Your Mac');
    await expect(mac).toContainText('Rate not given');
    await expect(card.locator('[data-row="c-1"]')).toContainText('$0.85 an hour');
    await expect(card.locator('[data-row="c-1"]')).toContainText('for Editor');
    await expect(card.locator('a[data-row="c-1"]')).toHaveAttribute('href', '/compute/c-1');
  });

  test('with miosa off and no Mac: Not configured, Set up to /connections#miosa, and Register your Mac', async ({ page }) => {
    await routeHome(page, freshHome('not_set_up'));
    await page.goto('/home');
    const card = page.locator('[data-section="computers"]');
    await expect(card).toHaveAttribute('data-state', 'not_configured');
    const region = card.locator('[data-depends="miosa"]');
    await expect(region).toContainText('Not configured');
    const setup = region.getByRole('button', { name: 'Set up' });
    await expect(setup).toHaveAttribute('href', /\/connections\?return=%2F#miosa$/);
    await expect(region.getByRole('button', { name: 'Register your Mac' })).toHaveAttribute('href', '/compute?add=mac');
    expect(await region.innerText()).not.toMatch(/\d/);
    await setup.click();
    await expect(page).toHaveURL(/\/connections\?return=%2F#miosa$/);
  });

  test('your own Mac only: its rows plus a Set up row for cloud computers', async ({ page }) => {
    const m = freshHome('not_set_up');
    m.sections.computers = {
      source: 'mock', as_of: new Date().toISOString(), state: 'ready', setup: { slug: 'miosa', href: '/connections#miosa' },
      data: { rows: [{ id: 'mac', name: 'Studio Mac', kind: 'own_machine', size: null, state: 'running', cost_per_hour_cents: null, running_since: new Date(Date.now() - 3_600_000).toISOString(), assigned_to: null, href: '/compute/mac' }], per_hour_cents: null, without_rate: 1, cloud_usable: false, own_mac_registered: true },
    };
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="computers"]');
    await expect(card.locator('[data-row="mac"]')).toContainText('Rate not given');
    await expect(card).toContainText('No known rate · 1 without a rate');
    await expect(card.locator('[data-depends="miosa"]')).toContainText('Not set up');
    await expect(card.locator('[data-depends="miosa"]').getByRole('button', { name: 'Set up' })).toBeVisible();
  });

  test('connected with nothing running offers Make a computer', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const card = page.locator('[data-section="computers"]');
    await expect(card).toHaveAttribute('data-state', 'empty');
    await expect(card).toContainText('No computers running.');
    await expect(card.getByRole('button', { name: 'Make a computer' })).toHaveAttribute('href', '/compute?make=1');
  });
});
