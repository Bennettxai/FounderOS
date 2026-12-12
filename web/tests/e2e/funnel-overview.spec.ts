import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { withFunnel } from './mocks/funnel';

/**
 * M04-U02 and W11-02 to W11-12: the Overview in GladOS's card grid. Every 2.0
 * number has a card; with nothing set up the grid stays, each card with its
 * own Not configured and Set up; a live zero is a 0; one source missing or
 * erroring is said inside its own cards.
 */
const fx = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/funnel/${name}.json`, import.meta.url)), 'utf8'));
const O = fx('overview-90d');
const CRM_CARDS = ['funnel.touches', 'funnel.new-leads', 'funnel.converted', 'funnel.revenue', 'funnel.pipeline', 'funnel.insight'];
const card = (page: Page, id: string) => page.locator(`[data-layout="${id}"]`);
const LIVE = { connections: 'live' as const };

test.describe('live', () => {
  test.use({ apiOptions: LIVE });

  test('row 1 cards', async ({ page }) => {
    await page.goto('/funnel');
    const touches = card(page, 'funnel.touches');
    await expect(touches.getByRole('group', { name: 'Series' })).toBeVisible();
    await expect(touches.getByRole('img', { name: /Touches/ }).or(touches.locator('[data-slot="chart"]')).first()).toBeVisible();
    await touches.getByRole('group', { name: 'Grain' }).getByText('Monthly').click();
    await expect(page).toHaveURL(/grain=monthly/);
    await touches.getByRole('group', { name: 'Series' }).getByText('Stages').click();
    await expect(page).toHaveURL(/series=stages/);
    // New leads and Converted: dot digit, weekday matrix, the peak and vs previous, an arrow to Journeys at the stage.
    const leads = card(page, 'funnel.new-leads');
    await expect(leads.getByRole('img', { name: `New leads: ${O.cards.new_leads.count}` })).toBeVisible();
    await expect(leads.getByRole('group', { name: 'New leads by weekday' })).toBeVisible();
    await expect(leads.getByTestId('funnel-peak-new_leads')).toContainText('Peak');
    await expect(leads.getByTestId('funnel-vs-new_leads')).toContainText('vs previous period');
    const conv = card(page, 'funnel.converted');
    await expect(conv.getByRole('img', { name: `Converted: ${O.cards.converted.count}` })).toBeVisible();
    await expect(conv.getByTestId('funnel-median')).toContainText(`${O.cards.converted.median_days_to_convert} days`);
    // Revenue in its own currency, never converted; three lanes and the closed line.
    const rev = card(page, 'funnel.revenue');
    await expect(rev.getByTestId('funnel-revenue-total')).toContainText('$42,997');
    await expect(rev.getByTestId('funnel-revenue-other')).toContainText('€31,000');
    for (const lane of ['Organic', 'Ads', 'CRM inbound']) await expect(rev.getByRole('img', { name: new RegExp(`^${lane}:`) })).toBeAttached();
    await expect(rev.getByTestId('funnel-revenue-closed')).toHaveText(`${O.cards.revenue.closed_count} closed in the period, split by how each deal entered.`);
    await conv.getByTestId('funnel-converted-open').click();
    await expect(page).toHaveURL(/\/funnel\/journeys\?stage=converted$/);
  });

  test('leak highlighted, jump field, push and save chips', async ({ page }) => {
    await page.goto('/funnel');
    const pipeline = card(page, 'funnel.pipeline');
    await expect(pipeline).toContainText(`${O.cards.pipeline.active} active · ${O.cards.pipeline.stalled} stalled`);
    const steps = pipeline.getByRole('list', { name: 'Pipeline' }).getByRole('listitem');
    await expect(steps).toHaveCount(5);
    await expect(pipeline.getByRole('list', { name: 'Pipeline' })).toHaveAttribute('data-layout', 'columns');
    // The leak is Go's leak_stage (Converted here), drawn in the accent: its bar and its conversion, nowhere else.
    const leakAt = O.cards.pipeline.stages.findIndex((s: { stage: string }) => s.stage === O.cards.pipeline.leak_stage);
    expect(leakAt).toBe(4);
    await expect(steps.nth(leakAt)).toContainText('Converted: 4, 30.8 % from Opted in, the leak');
    await expect(steps.nth(leakAt).locator('[data-slot="funnel-bar"][data-leak]')).toHaveCount(1);
    await expect(steps.nth(leakAt).locator('[data-slot="funnel-conversion"][data-leak]')).toHaveCount(1);
    await expect(pipeline.locator('[data-leak]')).toHaveCount(2);
    await expect(pipeline.locator('[data-slot="funnel-connector"]')).toHaveCount(4);
    const insight = card(page, 'funnel.insight');
    await expect(insight.getByRole('img', { name: 'Converted: 16%' })).toBeVisible();
    await expect(insight.getByTestId('funnel-leak-text')).toHaveText(O.cards.insight.leak_text);
    await expect(insight.getByTestId('funnel-chip-push')).toContainText(String(O.cards.insight.push_total));
    await insight.getByTestId('funnel-chip-save').click();
    await expect(page).toHaveURL(/\/funnel\?focus=save$/);
    await page.goBack();
    // "/" focuses the jump field; a stage opens Journeys at it, a view opens the tab.
    await page.locator('body').press('/');
    const jump = page.getByRole('combobox', { name: 'Jump to a stage or a view' });
    await expect(jump).toBeFocused();
    await jump.fill('Nurt');
    await page.getByRole('option', { name: 'Stage: Nurtured' }).click();
    await expect(page).toHaveURL(/\/funnel\/journeys\?stage=nurtured$/);
    await page.goBack();
    await page.getByRole('combobox', { name: 'Jump to a stage or a view' }).fill('Archi');
    await page.getByRole('option', { name: 'Archive' }).click();
    await expect(page).toHaveURL(/\/funnel\/archive$/);
  });

  test('links and channels', async ({ page }) => {
    await page.goto('/funnel');
    const links = card(page, 'funnel.links');
    await expect(links.getByTestId('funnel-link-row')).toHaveCount(5);
    await expect(links.getByTestId('funnel-link-row').first()).toContainText(O.cards.links.items[0].label);
    await expect(links.getByTestId('funnel-link-row').first()).toContainText('8,424');
    const channels = card(page, 'funnel.channels');
    await expect(channels.getByTestId('funnel-channel-row')).toHaveCount(O.cards.channels.items.length);
    await expect(channels.getByTestId('funnel-channel-row').first()).toContainText('YouTube');
    await expect(channels.getByTestId('funnel-channel-row').first()).toContainText('$65,880');
  });

  test('push and save tabs list the full queue', async ({ page }) => {
    const push = fx('attention-push');
    const save = fx('attention-save');
    await page.goto('/funnel?focus=push');
    const tab = page.getByTestId('funnel-push-now');
    await expect(tab.getByTestId('funnel-attention-item')).toHaveCount(push.total);
    expect(push.total).toBeGreaterThan(4);
    await expect(tab.getByTestId('funnel-attention-item').first()).toContainText(push.items[0].name);
    await expect(tab.locator(`a[aria-label="Open ${push.items[0].name} in the CRM"]`)).toBeVisible();
    await page.getByRole('navigation', { name: 'Funnel views' }).getByRole('link', { name: /Save now/ }).click();
    await expect(page).toHaveURL(/focus=save$/);
    await expect(page.getByTestId('funnel-save-now').getByTestId('funnel-attention-item')).toHaveCount(save.total);
  });

  test('every 2.0 overview field rendered', async ({ page }) => {
    await page.goto('/funnel?period=all');
    const A = fx('overview-all');
    // Active journeys and stalled now (Pipeline header); converted in period (Converted); median days (Converted subline).
    await expect(card(page, 'funnel.pipeline')).toContainText(`${A.stats.active} active · ${A.stats.stalled} stalled`);
    await expect(card(page, 'funnel.converted').getByRole('img', { name: `Converted: ${A.stats.converted}` })).toBeVisible();
    await expect(card(page, 'funnel.converted').getByTestId('funnel-median')).toContainText(String(A.stats.median_days_to_convert));
    // Stage counts and conversions (Pipeline).
    const steps = card(page, 'funnel.pipeline').getByRole('list', { name: 'Pipeline' }).getByRole('listitem');
    for (const [i, s] of (A.stages as { label: string; count: number }[]).entries()) await expect(steps.nth(i)).toContainText(`${s.label}: ${s.count}`);
    // Lanes: the Pipeline's lane select and Revenue's bars.
    await expect(card(page, 'funnel.pipeline').getByRole('combobox', { name: 'Lane' })).toBeVisible();
    await expect(card(page, 'funnel.revenue').getByTestId('funnel-revenue-lanes').getByRole('img')).toHaveCount(3);
    // The trend (Touches · Stages).
    await card(page, 'funnel.touches').getByRole('group', { name: 'Series' }).getByText('Stages').click();
    await expect(card(page, 'funnel.touches').getByTestId('funnel-trend-not-recorded')).toHaveCount(A.trend.recorded ? 0 : 1);
    // Push now and Save now (insight chips and tabs).
    await expect(card(page, 'funnel.insight').getByTestId('funnel-chip-push')).toBeVisible();
    // Closed Lost (Pipeline footnote).
    await expect(card(page, 'funnel.pipeline').getByTestId('funnel-closed-lost-note')).toHaveText(`Closed Lost: ${A.closed_lost} excluded`);
    // The decay map lives on Journeys (W11-07).
    await page.goto('/funnel/journeys');
    await expect(page.getByTestId('funnel-decay-map').getByRole('grid', { name: 'Journeys by stage and days quiet' })).toBeVisible();
  });
});

test('not set up cards', async ({ page, api }) => {
  await page.goto('/funnel');
  await expect(page.getByTestId('funnel-overview')).toHaveAttribute('data-state', 'not_configured');
  for (const id of CRM_CARDS) {
    const c = card(page, id);
    await expect(c, id).toHaveAttribute('data-state', 'not_configured');
    await expect(c.getByText('Not configured').first(), id).toBeVisible();
    await expect(c.locator('a[href$="/connections#attio"]'), id).toBeVisible();
    await expect(c.locator('a[href$="/connections#gohighlevel"]'), id).toBeVisible();
    expect(await c.innerText(), `${id} shows no digit`).not.toMatch(/\d/);
  }
  for (const id of ['funnel.links', 'funnel.channels']) await expect(card(page, id).locator('a[href$="/connections#trakyo"]'), id).toBeVisible();
  await expect(card(page, 'funnel.pipeline')).toContainText('No journeys yet.');
  await expect(card(page, 'funnel.pipeline')).toContainText('Connect a CRM and the funnel fills itself.');
  await expect(card(page, 'funnel.pipeline').getByRole('combobox', { name: 'Jump to a stage or a view' })).toBeVisible();
  await expect(card(page, 'funnel.insight')).toContainText('Nothing to read yet');
  await expect(card(page, 'funnel.insight')).toContainText('Connect Attio or GoHighLevel and this card starts reading the pipeline.');
  // The dot digits show the dash, never a 0.
  await expect(card(page, 'funnel.new-leads').getByRole('img', { name: 'New leads: No data' })).toBeVisible();
  // Tab counts are hidden; the read is a 200 shape, not a 503.
  expect(await page.getByRole('navigation', { name: 'Funnel views' }).innerText()).not.toMatch(/\d/);
  expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/funnel/overview')).toBe(true);
});

test.describe('live zero', () => {
  test.use({ apiOptions: { data: 'empty' } });
  test('live zero', async ({ page }) => {
    await page.goto('/funnel');
    await expect(page.getByTestId('funnel-overview')).toHaveAttribute('data-state', 'empty');
    const leads = card(page, 'funnel.new-leads');
    await expect(leads.getByRole('img', { name: 'New leads: 0' })).toBeVisible();
    await expect(leads.getByTestId('funnel-new_leads-none')).toHaveText('None in this range');
    await expect(leads.getByTestId('funnel-vs-new_leads')).toHaveText('+0 vs previous period');
    await expect(card(page, 'funnel.touches').getByTestId('funnel-touches-none')).toHaveText('No touches in the last 6 months');
    await expect(card(page, 'funnel.converted').getByRole('img', { name: 'Converted: 0' })).toBeVisible();
    await expect(card(page, 'funnel.revenue').getByTestId('funnel-revenue-total')).toContainText('$0');
    for (const id of CRM_CARDS) await expect(card(page, id).locator('a[href*="/connections#"]'), id).toHaveCount(0);
  });
});

test.describe('partial', () => {
  test.use({
    apiOptions: withFunnel(
      { sourceError: { slug: 'gohighlevel', message: 'GoHighLevel returned HTTP 500.' } },
      { connections: 'not_set_up', connectionsOptions: { states: { attio: 'live', gohighlevel: 'live' } } },
    ),
  });
  test('partial: one source missing, one source erroring', async ({ page }) => {
    await page.goto('/funnel');
    // Trakyo isn't set up: Links and Channels say so inside their cards while the rest is live.
    await expect(card(page, 'funnel.links').getByText('Not configured')).toBeVisible();
    await expect(card(page, 'funnel.links').locator('a[href$="/connections#trakyo"]')).toBeVisible();
    const channels = card(page, 'funnel.channels');
    await expect(channels.getByTestId('funnel-channel-row').first()).toContainText('Not tracked');
    await expect(channels.locator('a[href$="/connections#trakyo"]')).toBeVisible();
    // GoHighLevel erroring: the partial banner names it, and its own cards carry the error with Retry.
    await expect(page.getByTestId('funnel-partial')).toContainText('GoHighLevel returned HTTP 500.');
    const pipeline = card(page, 'funnel.pipeline');
    await expect(pipeline.getByTestId('funnel-card-error')).toContainText('GoHighLevel returned HTTP 500.');
    await expect(pipeline.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(pipeline.getByRole('list', { name: 'Pipeline' })).toBeVisible();
  });
});

test.describe('controls', () => {
  test.use({ apiOptions: LIVE });
  test('the period and compare controls are typed search params', async ({ page }) => {
    await page.goto('/funnel');
    await page.getByTestId('funnel-period').click();
    await page.getByRole('option', { name: 'All time' }).click();
    await expect(page).toHaveURL(/period=all/);
    await expect(page.getByTestId('funnel-compare')).toHaveText('No comparison');
    await page.getByTestId('funnel-period').click();
    await page.getByRole('option', { name: 'Last 30 days' }).click();
    await page.getByTestId('funnel-compare').click();
    await page.getByRole('option', { name: 'No comparison' }).click();
    await expect(page).toHaveURL(/compare=none/);
  });
});

test.describe('rate limited', () => {
  test.use({
    apiOptions: withFunnel(
      { crmFailure: { status: 429, code: 'rate_limited', message: 'Attio is rate limiting. Retrying in 30 s.', retry_after: 30 } },
      { connections: 'not_set_up', connectionsOptions: { states: { attio: 'live' } } },
    ),
    expectedHttpErrors: ['/api/v1/fos/funnel/overview'],
  });
  test('"Attio is rate limiting. Retrying in {s} s."', async ({ page }) => {
    await page.goto('/funnel');
    await expect(page.getByTestId('funnel-rate-limited')).toContainText(/Attio is rate limiting\. Retrying in \d+ s\./);
  });
});
