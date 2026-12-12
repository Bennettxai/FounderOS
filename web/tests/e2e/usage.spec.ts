import { expect, test } from './fixtures';
import { mockComputer, withCompute } from './mocks/compute';
import { holdGet } from './mocks/hold';
import { withUsage, type MockEvent } from './mocks/usage';

/**
 * M11 screens (spec/modules/M11-usage.md §3, §8 U02 to U08) against the
 * ledger mock: totals equal their events, unknown costs read "Not reported",
 * Not set up sources show their Set up link, and sample data writes nothing.
 */

const writer = { id: 'a1', name: 'Writer' };
const reader = { id: 'a2', name: 'Reader' };
const EVENTS: MockEvent[] = [
  { id: 'e1', kind: 'llm', cents: 1200, agent: writer, model: 'claude-sonnet-5-5', tokensIn: 1000, tokensOut: 200, provider: 'anthropic' },
  { id: 'e2', kind: 'compute', cents: 3000, agent: writer, computer: { id: 'cmp1', name: 'Edit desk' }, provider: 'miosa' },
  { id: 'e3', kind: 'llm', cents: 800, agent: reader, model: 'claude-haiku-5-5', tokensIn: 500, tokensOut: 100, provider: 'anthropic' },
  { id: 'e4', kind: 'apify', cents: null, agent: reader, provider: 'apify' },
];

test.describe('overview states', () => {
  test.describe('empty', () => {
    test.use({ apiOptions: withUsage({}) });
    test('a fresh workspace says no spend is recorded', async ({ page }) => {
      await page.goto('/usage');
      await expect(page.getByTestId('usage-empty')).toContainText('No spend recorded yet');
      await expect(page.getByTestId('usage-hero')).toContainText('Nothing recorded');
    });
  });
  test.describe('loading', () => {
    test.use({ apiOptions: withUsage({ events: EVENTS }) });
    test('skeletons while the summary loads', async ({ page }) => {
      const release = await holdGet(page, '/api/v1/fos/usage/summary');
      await page.goto('/usage');
      await expect(page.getByTestId('usage-loading').first()).toBeVisible();
      await expect(page.getByTestId('usage-hero')).toHaveCount(0);
      release();
      await expect(page.getByTestId('usage-hero')).toContainText('$50.00 + 1 not reported');
    });
  });
  test.describe('error', () => {
    test.use({ apiOptions: withUsage({ summaryError: true }), expectedHttpErrors: ['/api/v1/fos/usage/summary'] });
    test('the error with Retry', async ({ page }) => {
      await page.goto('/usage');
      await expect(page.getByTestId('usage-error')).toContainText('The ledger read failed');
      await expect(page.getByTestId('usage-error').getByRole('button', { name: 'Retry' })).toBeVisible();
    });
  });
  test.describe('partial and ready', () => {
    test.use({ apiOptions: withUsage({ events: EVENTS }) });
    test('totals with the not-reported count, and the share by kind', async ({ page }) => {
      await page.goto('/usage');
      await expect(page.getByTestId('usage-hero')).toContainText('$50.00 + 1 not reported');
      await expect(page.getByTestId('usage-at-risk')).toContainText('No budget is at its alert level.');
    });
    // W04-17: Over time and Top spenders moved from Overview to the top of Spend.
    test('spend tab over time and top spenders', async ({ page }) => {
      await page.goto('/usage');
      await expect(page.getByTestId('usage-hero')).toBeVisible();
      await expect(page.getByTestId('usage-top')).toHaveCount(0);
      await page.goto('/usage/spend');
      await expect(page.getByTestId('usage-over-time')).toBeVisible();
      await expect(page.getByTestId('usage-top')).toContainText('Writer');
      await expect(page.getByTestId('usage-top').locator('[data-agent-avatar]').first()).toHaveAttribute('data-agent-id', 'a1');
      await page.getByTestId('usage-top').getByText('Writer').click();
      await expect(page).toHaveURL(/\/usage\/spend\/agent\/a1/);
    });
  });
});

test.describe('spend', () => {
  test.use({ apiOptions: withUsage({ events: EVENTS }) });
  test('agent drilldown to events', async ({ page }) => {
    await page.goto('/usage/spend?by=agent');
    await expect(page.getByTestId('usage-spend-total')).toHaveText('$50.00 + 1 not reported');
    await page.getByRole('button', { name: 'Writer', exact: true }).click();
    const drill = page.getByTestId('usage-drill-events');
    await expect(drill.locator('tbody tr')).toHaveCount(2);
    await expect(page.getByTestId('usage-drill-total')).toHaveText('$42.00');
  });
  test('nested drill back', async ({ page }) => {
    await page.goto('/usage/spend/agent/a2');
    await expect(page.getByTestId('usage-drill-total')).toHaveText('$8.00 + 1 not reported');
    await page.getByTestId('usage-drill-sub').filter({ hasText: 'Apify' }).click();
    await expect(page.getByTestId('usage-drill-trail')).toHaveText('Agent / Kind');
    await expect(page.getByTestId('usage-drill-events').locator('tbody tr')).toHaveCount(1);
    await expect(page.getByTestId('usage-drill-events')).toContainText('Not reported');
    await page.getByTestId('usage-drill-back').click();
    await expect(page).toHaveURL(/\/usage\/spend\/agent\/a2(\?|$)/);
    await expect(page.getByTestId('usage-drill-trail')).toHaveCount(0);
  });
  test('an unknown dimension in the URL is the not-found view, not a crash', async ({ page }) => {
    await page.goto('/usage/spend/bogus/a2');
    await expect(page.getByTestId('not-found')).toBeVisible();
    await expect(page.getByTestId('usage-drill')).toHaveCount(0);
    // A bad entry in the drill trail is dropped; the drill itself still opens.
    await page.goto('/usage/spend/agent/a2?f=bogus:x');
    await expect(page.getByTestId('usage-drill-total')).toHaveText('$8.00 + 1 not reported');
    await expect(page.getByTestId('usage-drill-trail')).toHaveCount(0);
  });
});

test.describe('budgets', () => {
  const stopped = mockComputer({ id: 'cmp1', name: 'Edit desk', status: 'stopped' });
  test.use({
    apiOptions: withUsage({ events: [...EVENTS, { id: 'e5', kind: 'compute', cents: 1000 }] }, withCompute({ source: 'fake', computers: [stopped] })),
    expectedHttpErrors: ['/api/v1/fos/compute/computers/cmp1/actions/start'],
  });
  test('create budget then hard stop refuses start', async ({ page }) => {
    await page.goto('/usage/budgets');
    await expect(page.getByTestId('budgets-empty')).toContainText('never stops one');
    await page.getByTestId('budget-new').first().click();
    const dialog = page.getByTestId('budget-dialog');
    await expect(dialog).toContainText('At the cap, paid actions are refused and running cloud machines in this scope are stopped.');
    await dialog.getByRole('textbox', { name: 'Monthly cap in USD' }).fill('50');
    await dialog.getByTestId('budget-save').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('usage-budgets')).toContainText('Workspace budget');
    await expect(page.getByTestId('usage-budgets')).toContainText('Over');
    await page.goto('/compute');
    await page.getByRole('button', { name: 'Actions for Edit desk' }).click();
    await page.getByTestId('compute-action-start').click();
    await expect(page.getByTestId('compute-action-error')).toHaveText('This would pass the workspace budget: $60.00 of $50.00 used this month.');
  });
});

test.describe('credits', () => {
  test.describe('stale', () => {
    test.use({ apiOptions: withUsage({ credits: 'stale' }) });
    test('credits shared note and stale badge', async ({ page }) => {
      await page.goto('/usage/credits');
      await expect(page.getByTestId('credits-shared')).toHaveText('These credits are shared by every workspace on this FounderOS install.');
      await expect(page.getByTestId('usage-stale')).toHaveText('Read 2 h ago');
      await expect(page.getByTestId('usage-credits')).toContainText('1 credit = 1 cent (read 2026-10-25)');
      await expect(page.getByTestId('usage-credits')).toContainText('Fake');
      await expect(page.getByTestId('usage-credits')).not.toContainText('Live');
    });
  });
  test.describe('not set up', () => {
    test.use({ apiOptions: withUsage({}) });
    test('not set up shows set up link', async ({ page }) => {
      await page.goto('/usage/credits');
      await expect(page.getByTestId('usage-not-set-up-miosa')).toContainText('Not set up');
      await expect(page.locator('[data-testid="usage-credits"] a[href$="/connections#miosa"]').first()).toBeVisible();
      expect(await page.getByTestId('usage-credits').innerText()).not.toMatch(/\d/);
    });
  });
});

test.describe('models', () => {
  test.use({ apiOptions: withUsage({ events: [...EVENTS, { id: 'e6', kind: 'llm', cents: null, model: 'mystery-model', tokensIn: 10, tokensOut: 10 }] }) });
  test('price not set shown for unpriced model', async ({ page }) => {
    await page.goto('/usage/models');
    await expect(page.getByTestId('usage-models-table')).toContainText('mystery-model');
    await expect(page.getByTestId('usage-price-not-set')).toHaveText('Price not set');
    await expect(page.getByTestId('usage-models')).toContainText("Studio workers use a Claude subscription. Their tokens aren't counted here.");
  });
});

test.describe('billing', () => {
  test.describe('not set up', () => {
    test.use({ apiOptions: withUsage({}) });
    test('billing not set up', async ({ page }) => {
      await page.goto('/usage/billing');
      await expect(page.getByTestId('usage-not-set-up-stripe')).toContainText('Not set up');
      await expect(page.locator('[data-testid="usage-billing"] a[href$="/connections#stripe"]').first()).toBeVisible();
    });
  });
  test.describe('past due', () => {
    test.use({ apiOptions: withUsage({ billing: 'past_due' }) });
    test('past due alert', async ({ page }) => {
      await page.goto('/usage/billing');
      await expect(page.getByTestId('billing-past-due')).toContainText('The last payment failed');
      await expect(page.getByTestId('billing-past-due').getByRole('button', { name: 'Manage billing' })).toBeVisible();
      await expect(page.getByTestId('billing-plan')).toContainText('Past due');
    });
  });
  test.describe('ok', () => {
    test.use({ apiOptions: withUsage({ billing: 'ok' }) });
    test('invoices list', async ({ page }) => {
      await page.goto('/usage/billing');
      await expect(page.getByTestId('billing-invoice')).toHaveCount(3);
      await expect(page.getByTestId('billing-plan')).toContainText('Active');
      await expect(page.getByTestId('billing-test-mode')).toHaveText('Test mode');
    });
  });
  test.describe('choose a plan', () => {
    test.use({ apiOptions: withUsage({ billing: 'no_customer' }), expectedHttpErrors: ['/api/v1/fos/usage/billing/checkout'] });
    test('checkout states the price first', async ({ page, api }) => {
      await page.goto('/usage/billing');
      await page.getByTestId('billing-choose').click();
      const confirm = page.getByTestId('billing-confirm');
      await expect(confirm).toContainText('Pro costs $49.00 a month, billed by Stripe.');
      const popup = page.waitForEvent('popup');
      await confirm.getByRole('button', { name: 'Continue to Stripe' }).click();
      await (await popup).close();
      const posts = api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/billing/checkout'));
      expect(posts).toHaveLength(2);
      expect(posts[0].headers['idempotency-key']).toBeTruthy();
      expect((posts[1].body as { confirm_token?: string }).confirm_token).toBe('tok-checkout-pro');
    });
  });
});

test.describe('sample', () => {
  test.use({ apiOptions: withUsage({}) });
  test('sample badge and nothing written', async ({ page, api }) => {
    await page.goto('/usage?sample=1');
    await expect(page.getByTestId('usage-sample')).toBeVisible();
    await expect(page.getByTestId('usage-hero')).toContainText('$93.40');
    await page.goto('/usage/budgets?sample=1');
    await expect(page.getByTestId('usage-budgets')).toContainText('Studio budget');
    await expect(page.getByTestId('budget-new')).toHaveCount(0);
    const writes = api.calls.filter((c) => c.url.pathname.startsWith('/api/v1/fos/usage') && c.method !== 'GET');
    expect(writes).toEqual([]);
    expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/usage/summary')).toEqual([]);
  });
});
