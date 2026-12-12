import { expect, test } from './fixtures';
import { routeHome, freshHome } from './mocks/home';

/** M01-U10: /?sample=1 (§3.5). Every card badged, every action disabled, nothing written. */
test.describe('Sample mode', () => {
  test('every card is badged, every action is off, and nothing is written', async ({ page }) => {
    const m = freshHome('not_set_up');
    await routeHome(page, m);
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/fos/') && !['GET', 'OPTIONS'].includes(r.method())) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
    });
    await page.setViewportSize({ width: 1920, height: 1300 });
    await page.goto('/home?sample=1');
    await expect(page.locator('[data-module="home"]')).toHaveAttribute('data-sample', '');
    // M01's eight cards and W04's business sections (the revenue and inbound heroes, KPIs, agents, brain, audience, usage).
    const cards = page.locator('[data-testid="home-grid"] [data-section]:is(.fos-home-card, [data-slot="card"])');
    await expect(cards).toHaveCount(17);
    for (const card of await cards.all()) {
      const name = await card.getAttribute('data-section');
      await expect(card.getByText('Sample', { exact: true }).first(), `${name} sample badge`).toBeVisible();
    }
    // the decisions and actions are all off
    for (const b of await page.getByRole('button', { name: /^(Approve|Reject|Make a computer|Add an agent|Start an edit|Hide)\b/ }).all()) await expect(b).toBeDisabled();
    expect(m.gets.every((q) => q.get('sample') === '1')).toBe(true);
    // no prefs read, no tour, and no write of any kind
    await expect(page.locator('[data-slot="spotlight"]')).toHaveCount(0);
    expect(writes).toEqual([]);
  });
});
