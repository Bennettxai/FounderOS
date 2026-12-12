import type { components } from '../../src/api/schema';
import { expect, test } from './fixtures';
import { withUsage, type MockEvent } from './mocks/usage';

/**
 * W04-16 to W04-19: Usage Overview in GladOS's layout. The burn regions
 * (hero, token burn, lanes, models, limits, plans), Compute (MIOSA) and
 * Spend this month, the Raw reading sheet, and every region kept when
 * nothing has reported.
 */
type S = components['schemas'];

const EVENTS: MockEvent[] = [
  { id: 'e1', kind: 'llm', cents: 1240, agent: { id: 'a1', name: 'Writer' }, model: 'claude-sonnet-5-5', tokensIn: 812_000, tokensOut: 96_000, provider: 'anthropic' },
  { id: 'e2', kind: 'compute', cents: 3120, computer: { id: 'cmp-1', name: 'Edit desk' }, provider: 'miosa' },
];
const ready = (burn: object = {}, extra: object = {}) => withUsage({ events: EVENTS, credits: 'fake', burn: { state: 'ready', ...burn }, ...extra }, { connections: 'live' });

test.describe('ready', () => {
  test.use({ apiOptions: ready() });

  test('window switch', async ({ page }) => {
    await page.goto('/usage');
    const hero = page.getByTestId('burn-hero');
    await expect(hero).toContainText('Tokens burned · last 7 days');
    await expect(page.getByTestId('usage-period')).toHaveCount(0);
    await page
      .getByTestId('usage-burn-actions')
      .getByRole('radio', { name: '30 d' })
      .or(page.getByTestId('usage-burn-actions').getByRole('button', { name: '30 d' }))
      .first()
      .click();
    await expect(page).toHaveURL(/window=30d/);
    await expect(hero).toContainText('Tokens burned · last 30 days');
    await expect(page.getByTestId('burn-token-burn')).toContainText('Claude Code + Codex · last 30 days');
    // Other tabs keep the period bar.
    await page.getByRole('tab', { name: 'Spend' }).click();
    await expect(page.getByTestId('usage-period')).toBeVisible();
  });

  test('limits not reported for claude', async ({ page }) => {
    await page.goto('/usage');
    const limits = page.getByTestId('burn-limits');
    await expect(limits.getByTestId('burn-limits-none')).toContainText('No provider reported an official gauge.');
    await expect(limits).toContainText('Not reported');
    await expect(limits.locator('[data-plan="claude"]')).toHaveCount(0);
  });

  test('plans third card from ledger', async ({ page }) => {
    await page.goto('/usage');
    const plans = page.locator('[data-layout="usage.plans"] [data-testid="burn-plan"]');
    await expect(plans).toHaveCount(3);
    await expect(plans.nth(0)).toContainText('Claude Code');
    await expect(plans.nth(1)).toContainText('Codex');
    await expect(plans.nth(2)).toContainText('FounderOS models');
    await expect(page.getByTestId('burn-founderos-cost')).toContainText('$12.40 this month · metered by FounderOS');
    await expect(plans.nth(2).locator('[role="img"]').first()).toHaveAttribute('aria-label', 'FounderOS model tokens this month: 908K');
    // The lanes and models read the burn, by their own labels.
    await expect(page.getByTestId('burn-lanes')).toContainText('My sessions');
    await expect(page.getByTestId('burn-models')).toContainText('claude-opus-4-5');
  });

  test('token burn capsules coloured from its config', async ({ page }) => {
    await page.goto('/usage');
    const chart = page.getByTestId('burn-token-burn-chart');
    // Each plan's colour comes from the ChartContainer config (claude var(--chart-1), codex var(--chart-6)), not the palette.
    await expect(chart).toHaveAttribute('style', /--color-claude: var\(--chart-1\)/);
    await expect(chart).toHaveAttribute('style', /--color-codex: var\(--chart-6\)/);
    await chart.scrollIntoViewIfNeeded();
    const bars = chart.locator('svg rect[fill^="var(--color-"]');
    await expect(bars.first()).toBeVisible();
    const seen = await chart.evaluate((fig) => {
      const probe = (v: string) => {
        const el = document.createElement('span');
        el.style.color = v;
        fig.appendChild(el);
        const c = getComputedStyle(el).color;
        el.remove();
        return c;
      };
      const want = { claude: probe('var(--chart-1)'), codex: probe('var(--chart-6)'), palette2: probe('var(--g-series-2)') };
      const rects = [...fig.querySelectorAll<SVGRectElement>('svg rect[fill^="var(--color-"]')];
      const by = (k: string) => rects.filter((r) => r.getAttribute('fill')!.startsWith(`var(--color-${k},`));
      const fills = (k: string) => [...new Set(by(k).map((r) => getComputedStyle(r).fill))];
      // capsule: every segment fully rounded (rx is half its thinner side)
      const capsule = rects.every((r) => Math.abs(Number(r.getAttribute('rx')) - Math.min(Number(r.getAttribute('width')), Number(r.getAttribute('height'))) / 2) < 0.01);
      const swatch = (name: string) => {
        const item = [...fig.querySelectorAll('[data-slot="chart-legend"] > *')].find((el) => el.textContent?.trim() === name);
        return item ? getComputedStyle(item.querySelector('span')!).backgroundColor : null;
      };
      return { want, claude: fills('claude'), codex: fills('codex'), counts: [by('claude').length, by('codex').length], capsule, legend: [swatch('Claude Code'), swatch('Codex')] };
    });
    expect(seen.counts[0]).toBeGreaterThan(0);
    expect(seen.counts[1]).toBeGreaterThan(0);
    expect(seen.claude).toEqual([seen.want.claude]);
    expect(seen.codex).toEqual([seen.want.codex]);
    // Codex is the second series: by position the palette would draw it in series 2; its config says chart 6.
    expect(seen.want.codex).not.toBe(seen.want.palette2);
    expect(seen.capsule).toBe(true);
    // The legend swatches use the same tokens.
    expect(seen.legend).toEqual([seen.want.claude, seen.want.codex]);
  });

  test('compute credits and hours left', async ({ page }) => {
    await page.goto('/usage');
    const c = page.getByTestId('usage-compute');
    await expect(c).toContainText('Credits used this month');
    await expect(c).toContainText('1200');
    await expect(c).toContainText('Hours left');
  });

  test('raw reading per-day table', async ({ page }) => {
    await page.goto('/usage');
    await page.getByTestId('usage-raw-reading').click();
    await expect(page).toHaveURL(/raw=rows/);
    const sheet = page.getByTestId('burn-raw-sheet');
    await expect(sheet).toContainText('Token counts only. Never transcript text, never a path.');
    const rows = sheet.getByTestId('burn-raw-rows');
    await expect(rows).toContainText('studio-mbp');
    await expect(rows).toContainText('Cache reads');
    await expect(rows).not.toContainText('/Users');
  });

  test('sources checked', async ({ page }) => {
    await page.goto('/usage?raw=sources');
    const s = page.getByTestId('burn-sources');
    await expect(s.getByTestId('burn-source-local').locator('[data-source="claude"]')).toContainText('Found');
    await expect(s.getByTestId('burn-source-local')).toContainText('2 lines not understood');
    await expect(s.locator('[data-machine="mac-mini"]').getByTestId('burn-stale')).toHaveText('Stale');
    await expect(s.locator('[data-machine="studio-mbp"] [data-testid="burn-stale"]')).toHaveCount(0);
    // CR11: the usage_reporter role exists, so minting is on.
    await expect(s.getByTestId('burn-reporters-not-configured')).toHaveCount(0);
    await expect(s.getByTestId('burn-mint')).toBeEnabled();
  });
});

test.describe('no machine registry', () => {
  test.use({ apiOptions: ready({ reporters: false }) });
  test('reporters not configured', async ({ page }) => {
    await page.goto('/usage?raw=sources');
    const s = page.getByTestId('burn-sources');
    await expect(s.getByTestId('burn-reporters-not-configured')).toContainText('The machine registry is not set up.');
    await expect(s.getByTestId('burn-mint')).toBeDisabled();
  });
});

test.describe('reporters', () => {
  test.use({ apiOptions: ready() });
  test('mint shows token once', async ({ page }) => {
    await page.goto('/usage?raw=sources');
    await page.getByTestId('burn-mint').click();
    const dialog = page.getByTestId('burn-mint-dialog');
    await dialog.getByRole('textbox', { name: 'Machine name' }).fill('mac-mini');
    await dialog.getByTestId('burn-mint-submit').click();
    await expect(dialog.getByTestId('burn-token-once')).toContainText('fosw_e2e_1_');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('burn-reporters')).toContainText('mac-mini');
    await expect(page.getByTestId('burn-reporters')).not.toContainText('fosw_e2e_1_');
    await page.getByTestId('burn-mint').click();
    await expect(page.getByTestId('burn-mint-dialog').getByTestId('burn-token-once')).toHaveCount(0);
  });
});

test.describe('spend this month', () => {
  const budget: S['UsageBudgetStatus'] = {
    id: 'b-ws',
    scope_kind: 'workspace',
    scope_id: null,
    label: 'Workspace budget',
    cap_cents: 5000,
    alert_pct: 80,
    hard_stop: false,
    period_start: '2026-11-01T00:00:00Z',
    spent: { cents: 0, known_cents: 0, unknown_count: 0, credits: null },
    held_cents: 0,
    pct: 0,
    level: 'ok',
    last_alert_at: null,
    calibration: null,
  } as S['UsageBudgetStatus'];
  test.use({ apiOptions: ready({}, { budgets: [budget] }) });
  test('spend ring and budgets at risk', async ({ page }) => {
    await page.goto('/usage');
    const spend = page.locator('[data-layout="usage.spend"]');
    await expect(spend.getByTestId('usage-hero')).toContainText('$43.60');
    await expect(spend.locator('[data-slot="ring-gauge"], [aria-label*="Workspace budget"]').first()).toBeVisible();
    await expect(spend.getByTestId('usage-at-risk')).toContainText('Workspace budget');
    await expect(spend.getByTestId('usage-at-risk')).toContainText('At its alert level');
  });
});

const REGIONS = ['usage.header', 'usage.activity', 'usage.hero', 'usage.burn', 'usage.volume', 'usage.models', 'usage.limits', 'usage.plans', 'usage.compute', 'usage.spend'];

test.describe('empty', () => {
  test.use({ apiOptions: withUsage({ burn: { state: 'not_configured' } }), viewport: { width: 1440, height: 900 } });
  test('empty keeps layout', async ({ page }) => {
    await page.goto('/usage');
    await expect(page.getByTestId('usage-overview')).toBeVisible();
    for (const id of REGIONS) {
      const box = await page.locator(`[data-layout="${id}"]`).first().boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.width, id).toBeGreaterThan(48);
      expect(box!.height, id).toBeGreaterThan(30);
    }
    // Each burn card says Not configured with a Set up link to Sources checked.
    for (const t of ['burn-token-burn', 'burn-lanes', 'burn-models']) {
      await expect(page.getByTestId(t).locator('a', { hasText: 'Set up' }).first()).toHaveAttribute('href', '/usage?raw=sources');
    }
    await expect(page.getByTestId('burn-hero')).toContainText('Not configured');
    await expect(page.locator('[data-testid="burn-plan-not-reported"]')).toHaveCount(2);
    // Compute keeps its own state: MIOSA not set up.
    await expect(page.getByTestId('usage-compute').locator('a', { hasText: 'Set up' }).first()).toHaveAttribute('href', /\/connections#miosa$/);
  });
});
