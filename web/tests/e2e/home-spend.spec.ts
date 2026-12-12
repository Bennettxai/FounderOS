import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome, type HomeMock } from './mocks/home';

/** M01-U04: Spend this month (§3.2). Unknown is absent, never 0; the budget's state; who sees it. */
function withBudget(m: HomeMock, state: 'under' | 'alert' | 'over' | 'hard_stop', known: number) {
  const d = m.sections.spend!.data!;
  m.sections.spend = { ...m.sections.spend!, data: { ...d, known_cents: known, budget: { cap_cents: 20000, alert_pct: 80, hard_stop: state === 'hard_stop', used_pct: known / 200, state } } };
}

test.describe('Spend this month', () => {
  test('shows the known spend, the unpriced line, the ring, the split, credits and the next invoice', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const card = page.locator('[data-section="spend"]');
    await expect(card).toHaveAttribute('data-state', 'ready');
    await expect(card).toContainText('14 events have no price yet');
    await expect(card.getByTestId('spend-budget')).toHaveAttribute('data-budget-state', 'under');
    await expect(card.getByTestId('spend-budget-badge')).toHaveText('Under');
    await expect(card).toContainText('Models');
    await expect(card).toContainText('812');
    await expect(card).toContainText('from Cloud computers');
    await expect(card).toContainText('$49.00');
    await expect(card).toContainText('from Stripe');
  });

  test('every event unpriced is Not reported, never $0.00', async ({ page }) => {
    const m = richHome();
    m.sections.spend = { ...m.sections.spend!, data: { ...m.sections.spend!.data!, known_cents: null, unpriced_events: 3, by_kind: [] } };
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="spend"]');
    await expect(card).toContainText('3 events have no price yet');
    await expect(card).not.toContainText('$0.00');
    await expect(page.getByTestId('home-header')).not.toContainText('this month');
  });

  test('no budget offers to set one; an empty ledger is $0.00 with its sentence', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const card = page.locator('[data-section="spend"]');
    await expect(card).toHaveAttribute('data-state', 'empty');
    await expect(card).toContainText('No spend recorded this month');
    await expect(card.getByTestId('spend-no-budget')).toContainText('No monthly budget');
    await expect(card.getByRole('button', { name: 'Set a budget' })).toHaveAttribute('href', '/usage/budgets');
  });

  for (const [state, label] of [['over', 'Over'], ['hard_stop', 'Hard stop'], ['alert', 'Alert']] as const) {
    test(`the ${label} state`, async ({ page }) => {
      const m = richHome();
      withBudget(m, state, state === 'alert' ? 17000 : 21000);
      await routeHome(page, m);
      await page.goto('/home');
      await expect(page.getByTestId('spend-budget')).toHaveAttribute('data-budget-state', state);
      await expect(page.getByTestId('spend-budget-badge')).toHaveText(label);
    });
  }

  test("a member doesn't see it (the server omits the section)", async ({ page }) => {
    const m = richHome();
    delete m.sections.spend;
    delete m.sections.checklist;
    m.prefs.tour_done_at = '2026-11-20T10:00:00Z';
    await routeHome(page, m);
    await page.goto('/home');
    await expect(page.locator('[data-section="needs_you"]')).toBeVisible();
    await expect(page.locator('[data-section="spend"]')).toHaveCount(0);
    await expect(page.getByTestId('home-header')).not.toContainText('this month');
  });

  test('credits and billing without their keys are Not configured with Set up, and no number', async ({ page }) => {
    await routeHome(page, freshHome({ miosa: 'not_set_up', stripe: 'not_set_up', llm: 'live' }));
    await page.goto('/home');
    const card = page.locator('[data-section="spend"]');
    for (const slug of ['miosa', 'stripe']) {
      const region = card.locator(`[data-depends="${slug}"]`);
      await expect(region).toContainText('Not configured');
      await expect(region.locator(`a[href$="/connections#${slug}"]`)).toBeVisible();
      expect(await region.innerText()).not.toMatch(/\d/);
    }
  });
});
