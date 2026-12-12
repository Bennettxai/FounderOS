import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * W08-20: reduced motion (data-motion="reduced") and reduced transparency
 * (prefers-reduced-transparency over CDP): no stagger, no flare (a static
 * highlight for 2 s), instant level changes, no glow spot, and focus dims in
 * place of blurring.
 */
const f = buildBlueprint();
const rep = f.nodes.find((n) => n.label === 'Rep')!.id;
test.use({ apiOptions: withBlueprint({ graph: f }) });

async function dimsOnly(page: Page) {
  await page.goto(`/blueprint?level=2&focus=${encodeURIComponent(rep)}`);
  const world = page.getByTestId('bp-svg');
  await expect(world).toHaveAttribute('data-bp-dimmed', '');
  await expect.poll(() => world.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.22');
  expect(await world.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
}

test.describe('data-motion="reduced"', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([{ name: 'fos-appearance', value: encodeURIComponent(JSON.stringify({ ground: 'grey', motion: 'reduced' })), url: baseURL! }]);
  });

  test('no stagger, no glow spot, instant level changes', async ({ page }) => {
    await page.goto('/blueprint?level=1');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
    await expect(page.getByTestId('bp-canvas')).toBeVisible();
    expect(await page.locator('[data-layer="world"] .bp-enter').count()).toBe(0);
    await expect(page.getByTestId('bp-spot')).toHaveCount(0);
    const anims = await page.locator('[data-layer="world"] [data-node]').evaluateAll((els) => els.map((e) => getComputedStyle(e).animationName));
    expect(anims.every((a) => a === 'none')).toBe(true);
    await page.getByTestId('bp-levels').getByText('Everything').click();
    await expect(page.locator('[data-layer="nodes"] [data-node]').first()).toBeAttached();
    const durations = await page.locator('[data-layer="nodes"] [data-node]').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).transitionDuration))]);
    expect(durations).toEqual(['0s']);
  });

  test('trace is a static highlight for 2 s, with no flare', async ({ page }) => {
    await page.clock.install();
    await page.goto('/blueprint?level=2');
    await expect(page.getByTestId('bp-canvas')).toBeVisible();
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 1000);
    await page.getByTestId('bp-trace-chain').click();
    await expect(page.getByTestId('bp-canvas')).toHaveAttribute('data-trace', 'still');
    for (const s of f.meta.spine) for (const id of [s.from, ...s.to]) await expect(page.locator(`[data-layer="world"] [data-node="${id}"][data-lit-trace]`)).toHaveCount(1);
    await page.clock.runFor(1000);
    await expect(page.locator('.bp-flare')).toHaveCount(0);
    await expect(page.locator('[data-lit-trace]').first()).toBeAttached();
    await page.clock.runFor(1050);
    await expect(page.locator('[data-lit-trace]')).toHaveCount(0);
  });

  test('focus dims in place of blurring', async ({ page }) => {
    await dimsOnly(page);
  });
});

test.describe('prefers-reduced-transparency', () => {
  test('focus dims in place of blurring', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches)).toBe(true);
    await dimsOnly(page);
  });
});
