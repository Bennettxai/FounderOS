import { expect, test } from './fixtures';
import { layoutStates as homeStates } from './mocks/home';
import { withUsage } from './mocks/usage';

/**
 * W04-15 and W04-25: the year grid (D13, D28) on Usage (full width) and Home
 * (compact, the newest week in view), on the kit ActivityGrid (L-W04-1).
 * Today is Wed 25 Nov 2026 (mocks/burn.ts), so the window runs from Mon 24
 * Nov 2025 and Thursday to Sunday of the last week are future.
 */

const ready = withUsage({ credits: 'fake', burn: { state: 'ready' } }, { connections: 'live' });

test.describe('usage', () => {
  test.use({ apiOptions: ready, viewport: { width: 1440, height: 900 } });

  test('usage full width 17px', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('fos-sidebar', '1'));
    await page.goto('/usage');
    const card = page.getByTestId('burn-activity');
    await expect(card.locator('[role="grid"]')).toBeVisible();
    // GladOS's 1144 px content box (this window's classic scrollbar takes some of 1440's).
    const ow0 = await page.getByTestId('usage-overview').evaluate((el) => el.getBoundingClientRect().width);
    await page.setViewportSize({ width: Math.round(1440 + 1144 - ow0), height: 900 });
    await expect.poll(() => page.getByTestId('usage-overview').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(1144);
    const grid = card.locator('[data-slot="activity-grid"]');
    // A fixed 17 px cell at a 1144 px content box, never shrunk to fit.
    const size = await card
      .locator('[role="gridcell"]')
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [r.width, r.height];
      });
    expect(size).toEqual([17, 17]);
    // Full width: the card spans the overview, and the grid scrolls nowhere.
    const [cw, ow] = await Promise.all([
      card.evaluate((el) => el.getBoundingClientRect().width),
      page.getByTestId('usage-overview').evaluate((el) => el.getBoundingClientRect().width),
    ]);
    expect(Math.abs(cw - ow)).toBeLessThanOrEqual(1);
    const scroll = await grid.locator('[data-slot="activity-grid-scroll"]').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(scroll).toBeLessThanOrEqual(1);
    // 53 weeks by 7 days, months on top, Mon, Wed and Fri at the side; stats in dot digits; legend; footnote from real sources.
    await expect(card.locator('[role="row"]')).toHaveCount(7);
    await expect(card.locator('[role="gridcell"]')).toHaveCount(53 * 7);
    await expect(card.locator('[role="row"][aria-label="Tuesday"]')).toHaveCount(1);
    await expect(grid).toContainText('Mon');
    await expect(grid).toContainText('Wed');
    await expect(grid).toContainText('Fri');
    await expect(grid).toContainText('Dec');
    await expect(card.locator('[data-stat="last-year"] [role="img"]')).toHaveAttribute('aria-label', /^Last year: [\d.]+[KMB]$/);
    const legend = card.locator('[data-slot="activity-grid-legend"]');
    await expect(legend).toContainText('Less');
    await expect(legend).toContainText('More');
    await expect(legend).toContainText('Not recorded');
    // The footnote and the legend share the row under the grid.
    const [fy, ly] = await Promise.all([card.getByTestId('burn-footnote').boundingBox(), legend.boundingBox()]);
    expect(Math.abs(fy!.y + fy!.height / 2 - (ly!.y + ly!.height / 2))).toBeLessThanOrEqual(4);
    expect(ly!.x).toBeGreaterThan(fy!.x);
    await expect(card.getByTestId('burn-footnote')).toContainText('Claude Code and Codex on 2 machines. Input, output and cache writes. Read 2 min ago.');
  });

  test('arrows and tooltip', async ({ page }) => {
    await page.goto('/usage');
    const card = page.getByTestId('burn-activity');
    const grid = card.locator('[role="grid"]');
    const tip = card.locator('[role="tooltip"]');
    // Focus lands on today, the newest day.
    await grid.focus();
    await expect(tip).toHaveText(/^Wed 25 Nov 2026 · [\d.]+[KMB]? tokens$/);
    await page.keyboard.press('Control+Home');
    await expect(tip).toHaveText(/^Mon 24 Nov 2025 · /);
    await page.keyboard.press('ArrowRight');
    await expect(tip).toHaveText(/^Mon 1 Dec 2025 · ([\d.]+[KMB]? tokens|Not recorded)$/);
    await page.keyboard.press('ArrowDown');
    await expect(tip).toHaveText(/^Tue 2 Dec 2025 · /);
    await expect(grid).toHaveAttribute('aria-activedescendant', /.+/);
    const active = await grid.getAttribute('aria-activedescendant');
    await expect(card.locator(`[id="${active}"]`)).toHaveAttribute('aria-label', /^Tue 2 Dec 2025 · /);
    // One tab stop: the grid, never a cell.
    await expect(card.locator('[role="grid"][tabindex="0"]')).toHaveCount(1);
    await expect(card.locator('[role="gridcell"][tabindex]')).toHaveCount(0);
    // A future day can't be reached: End on Thursday's row stops on the last Thursday that has happened.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await expect(tip).toHaveText(/^Thu 19 Nov 2026 · /);
  });

  test('screen reader table', async ({ page }) => {
    await page.goto('/usage');
    const table = page.getByTestId('burn-activity').locator('table[data-slot="chart-data-table"]');
    await expect(table.locator('caption')).toHaveText('Token burn per day, last 12 months');
    // Every recorded day, oldest first, with its tokens.
    await expect(table.locator('tbody tr')).toHaveCount(367);
    await expect(table.locator('tbody tr').first()).toContainText('Mon, Nov 24, 2025');
    await expect(table.locator('tbody tr').last()).toContainText('Wed, Nov 25, 2026');
    await expect(table.locator('tbody tr').last()).toContainText(/[\d.]+[KMB]? tokens/);
    // It never stretches the page: the overview ends where its last card does.
    const extra = await page.evaluate(
      () => document.scrollingElement!.scrollHeight - (document.querySelector('[data-testid="usage-footnote"]')!.getBoundingClientRect().bottom + window.scrollY),
    );
    expect(extra).toBeLessThan(200);
  });
});

test.describe('unrecorded', () => {
  test.use({ apiOptions: withUsage({ credits: 'fake', burn: { state: 'empty' } }, { connections: 'live' }) });
  test('unrecorded hollow, future hidden', async ({ page }) => {
    await page.goto('/usage');
    const card = page.getByTestId('burn-activity');
    await expect(card.locator('[role="grid"]')).toBeVisible();
    // Recorded from 19 Nov: 7 days drawn as recorded zeros, every earlier day hollow, the 4 days after today nothing.
    await expect(card.locator('[role="gridcell"][data-level="0"]')).toHaveCount(7);
    await expect(card.locator('[role="gridcell"][data-level="none"]')).toHaveCount(53 * 7 - 7 - 4);
    await expect(card.locator('[role="gridcell"][data-future]')).toHaveCount(4);
    const hollow = card.locator('[role="gridcell"][data-level="none"]').first();
    expect(await hollow.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
    await expect(hollow).toHaveAttribute('aria-label', 'Mon 24 Nov 2025 · Not recorded');
    await expect(card.locator('[role="gridcell"][data-level="0"]').first()).toHaveAttribute('aria-label', 'Mon 23 Nov 2026 · 0 tokens');
    await expect(card.locator('[data-stat="active"] [role="img"]')).toHaveAttribute('aria-label', 'Active days: 0');
  });
  test('future cells draw nothing', async ({ page }) => {
    await page.goto('/usage');
    const future = page.getByTestId('burn-activity').locator('[role="gridcell"][data-future]');
    await expect(future).toHaveCount(4);
    // Thursday to Sunday of this week: not drawn, not named, not in the table.
    for (const v of await future.evaluateAll((els) => els.map((el) => [getComputedStyle(el).visibility, el.getAttribute('aria-hidden'), el.getAttribute('aria-label')]))) expect(v).toEqual(['hidden', 'true', null]);
    await expect(page.getByTestId('burn-activity').locator('table[data-slot="chart-data-table"] tbody tr')).toHaveCount(7);
  });
});

test.describe('not configured', () => {
  test.use({ apiOptions: withUsage({ burn: { state: 'not_configured' } }) });
  test('the grid keeps its height with a Set up to Sources checked', async ({ page }) => {
    await page.goto('/usage');
    const st = page.getByTestId('burn-activity').locator('[data-slot="activity-grid"]');
    await expect(st).toHaveAttribute('data-state', 'unconfigured');
    await expect(st).toContainText('Not configured.');
    await expect(st.locator('a', { hasText: 'Set up' })).toHaveAttribute('href', '/usage?raw=sources');
    // The grid's own height: 7 rows of 17 with 3 px gaps, the months row and the legend.
    const h = await st.locator('[data-slot="chart-state"]').evaluate((el) => el.getBoundingClientRect().height);
    expect(Math.round(h)).toBe(7 * 17 + 6 * 3 + 18 + 26);
    await expect(page.getByTestId('burn-activity').locator('[data-stat="last-year"] [role="img"]')).toHaveAttribute('aria-label', 'Last year: No data');
  });
});

test.describe('home', () => {
  test.use({ apiOptions: homeStates.ready!.api!, viewport: { width: 1440, height: 900 } });
  test('home compact 10px newest in view', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('fos-sidebar', '1'));
    await page.goto('/');
    const card = page.getByTestId('home-usage');
    await expect(card.locator('[role="grid"]')).toBeAttached();
    const size = await card
      .locator('[role="gridcell"]')
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [r.width, r.height];
      });
    expect(size).toEqual([10, 10]);
    await expect(card.locator('[data-slot="activity-grid-legend"]')).toContainText('Less');
    const s = await card.locator('[data-slot="activity-grid-scroll"]').evaluate((el) => ({ left: el.scrollLeft, w: el.clientWidth, sw: el.scrollWidth }));
    // The newest week is in view, and about 35 weeks show.
    expect(s.left + s.w).toBeGreaterThanOrEqual(s.sw - 1);
    expect(Math.round(s.w / 13)).toBeGreaterThanOrEqual(30);
    expect(Math.round(s.w / 13)).toBeLessThanOrEqual(40);
    await expect(card.getByTestId('home-usage-last-year').locator('[role="img"]')).toHaveAttribute('aria-label', /^Last year: [\d.]+[KMB]$/);
    await expect(card.getByTestId('home-usage-strip')).toContainText('1.8M tokens · $23.10');
    await expect(card.getByTestId('home-usage-strip')).toContainText('1,200 credits');
  });
});

test.describe('home no history', () => {
  test.use({ apiOptions: { connections: 'not_set_up' }, viewport: { width: 1440, height: 900 } });
  test('home no history keeps card', async ({ page, browser }) => {
    await page.addInitScript(() => localStorage.setItem('fos-sidebar', '1'));
    await page.goto('/');
    const card = page.getByTestId('home-usage');
    await expect(card).toHaveAttribute('data-state', 'not_configured');
    const st = card.locator('[data-slot="activity-grid"]');
    await expect(st).toHaveAttribute('data-state', 'unconfigured');
    await expect(st.locator('a', { hasText: 'Set up' })).toHaveAttribute('href', '/usage?raw=sources');
    await expect(card.locator('[data-strip="compute"] a')).toHaveAttribute('href', /\/connections#miosa$/);
    const h = await card.evaluate((el) => el.getBoundingClientRect().height);
    // The ready card's height, within GladOS's 294 ± 6 %.
    expect(h).toBeGreaterThan(294 * 0.94);
    expect(h).toBeLessThan(294 * 1.06);
    void browser;
  });
});
