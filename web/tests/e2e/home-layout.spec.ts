import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { richHome, routeHome } from './mocks/home';

/**
 * M01-U01 and W04-26: the route, the container grid, the header and the
 * region order in GladOS's layout (W04 §3.5). The grid follows the page box
 * (the space the sidebar and the chat dock leave): wide is three columns
 * 300 | 508 | 296 with gap 20 (left, main, right), medium is main on top
 * with left and right side by side, narrow one column of main, left, right.
 */

const COLS = {
  left: ['home.checklist', 'home.agents', 'home.brain', 'home.audience'],
  main: ['home.heroes', 'home.kpis', 'home.command', 'home.needs-done', 'home.inbound', 'home.by-category', 'home.usage', 'home.team', 'home.outputs'],
  right: ['home.agents-live', 'home.spend', 'home.computers', 'home.quick-actions'],
} as const;

type Box = { name: string; x: number; y: number; w: number; h: number };

async function boxes(page: Page, sel: string): Promise<Box[]> {
  return page.locator(sel).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { name: (el as HTMLElement).dataset.layout!, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }),
  );
}

async function expectOrder(page: Page) {
  const grid = page.getByTestId('home-grid');
  await expect(page.locator('[data-section="needs_you"][data-state="ready"]')).toBeVisible();
  const width = await grid.evaluate((el) => el.getBoundingClientRect().width);
  const tier = width >= 1080 ? 'wide' : width >= 640 ? 'medium' : 'narrow';
  await expect(grid).toHaveAttribute('data-tier', tier);
  // measure once the arrival motion and the dock's slide have finished
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 3000))]));
  const cols = await boxes(page, '[data-testid="home-grid"] [data-layout="home.left"], [data-testid="home-grid"] [data-layout="home.main"], [data-testid="home-grid"] [data-layout="home.right"]');
  const at = (n: string) => cols.find((c) => c.name === n)!;
  const [left, main, right] = [at('home.left'), at('home.main'), at('home.right')];
  if (tier === 'wide') {
    // 300 | 508 | 296 as shares of the box, gap 20, left to right
    expect(left.x).toBeLessThan(main.x);
    expect(main.x).toBeLessThan(right.x);
    expect(Math.abs(left.w / width - 300 / 1144)).toBeLessThan(0.025);
    expect(Math.abs(main.w / width - 508 / 1144)).toBeLessThan(0.025);
    expect(Math.abs(main.x - (left.x + left.w) - 20)).toBeLessThanOrEqual(2);
    expect(Math.abs(left.y - main.y)).toBeLessThanOrEqual(2);
  } else if (tier === 'medium') {
    // main on top across both columns, then left and right side by side
    expect(main.w).toBeGreaterThan(left.w * 1.8);
    expect(left.y).toBeGreaterThan(main.y);
    expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(2);
    expect(right.x).toBeGreaterThan(left.x);
  } else {
    // one column: main, left, right, one left edge
    expect(left.y).toBeGreaterThan(main.y);
    expect(right.y).toBeGreaterThan(left.y);
    for (const c of [left, right]) expect(Math.abs(c.x - main.x)).toBeLessThanOrEqual(1);
  }
  // inside each column the regions run top to bottom in GladOS's order
  for (const [col, ids] of Object.entries(COLS)) {
    const b = await boxes(page, ids.map((id) => `[data-layout="home.${col}"] [data-layout="${id}"]`).join(', '));
    const order = [...b].sort((p, q) => p.y - q.y).map((x) => x.name);
    expect(order, col).toEqual(ids.filter((id) => b.some((x) => x.name === id)));
  }
  return { tier, width };
}

test.describe('Home layout', () => {
  test.beforeEach(async ({ page }) => {
    await routeHome(page, richHome());
  });

  // Below 600 px Home is W14's phone glance (master §12 CR7; phone/home.spec.ts), so the narrow tier is checked at 600.
  for (const vw of [1920, 1440, 1024, 768, 600]) {
    test(`card order at ${vw} px`, async ({ page }) => {
      await page.setViewportSize({ width: vw, height: 1100 });
      await page.goto('/home');
      const { tier } = await expectOrder(page);
      if (vw === 1920) expect(tier).toBe('wide');
      if (vw === 600) expect(tier).toBe('narrow');
      if (process.env.FOS_HOME_SHOTS) await page.screenshot({ path: `${process.env.FOS_HOME_SHOTS}/home-${vw}.png`, fullPage: true });
    });
  }

  test('at 1440 with the dock open at 760 px the grid follows the narrower box', async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'fos-dock-width', value: '760', url: baseURL! }]);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/home');
    const before = await expectOrder(page);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock).toHaveAttribute('data-width', '760');
    await expect.poll(async () => (await page.getByTestId('home-grid').evaluate((el) => el.getBoundingClientRect().width)) < before.width - 500).toBe(true);
    const after = await expectOrder(page);
    expect(after.tier).not.toBe('wide');
    if (process.env.FOS_HOME_SHOTS) await page.screenshot({ path: `${process.env.FOS_HOME_SHOTS}/home-1440-dock760.png`, fullPage: true });
  });

  test('the header greets in the workspace zone and shows ready pills only', async ({ page }) => {
    const m = richHome();
    m.sections.spend = { source: 'mock', as_of: new Date().toISOString(), state: 'error', error: { code: 'upstream_failed', message: 'The ledger is down.', ref: 'r1' } };
    m.sections.inbound = { source: 'mock', as_of: new Date().toISOString(), state: 'error', error: { code: 'upstream_failed', message: 'Attio is down.', ref: 'r2' } };
    await routeHome(page, m);
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1, name: 'Good morning, Ada' })).toBeVisible();
    const header = page.getByTestId('home-header');
    // W04: the pills replace 2.0's text status line; a pill goes when its section isn't ready.
    await expect(header.getByTestId('home-pills').locator('[data-pill]')).toHaveCount(2);
    await expect(header.locator('[data-pill="agents"]')).toHaveText('14/17 agents live');
    await expect(header.locator('[data-pill="inbound"]')).toHaveCount(0);
    await expect(header).not.toContainText('this month');
    // the failing source degrades only its own card, with its real message and a Retry
    const spend = page.locator('[data-section="spend"]');
    await expect(spend).toHaveAttribute('data-state', 'error');
    await expect(spend).toContainText('The ledger is down.');
    await expect(spend.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  test('a card that is hidden goes, and comes back', async ({ page }) => {
    await page.goto('/home');
    await page.locator('[data-section="outputs"]').getByRole('button', { name: 'Hide' }).click();
    await expect(page.locator('[data-section="outputs"]')).toHaveCount(0);
    await page.getByTestId('home-show-hidden').click();
    await expect(page.locator('[data-section="outputs"]')).toBeVisible();
  });
});
