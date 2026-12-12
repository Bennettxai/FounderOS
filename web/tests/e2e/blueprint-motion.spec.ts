import { expect, test } from './fixtures';
import { blueprint130 } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * W08-19: the first compile of a session staggers the cards in, min(i x 12,
 * 600) ms, on --dur-arrive and --ease-enter; containers materialise (glass,
 * never faded); later changes crossfade new cards over 240 ms.
 */
test.use({ apiOptions: withBlueprint({ graph: blueprint130() }) });

const seconds = (v: string) => (v.endsWith('ms') ? parseFloat(v) / 1000 : parseFloat(v));

test('the entrance staggers cards to at most 600 ms and materialises the containers', async ({ page }) => {
  await page.clock.install();
  await page.goto('/blueprint?level=3');
  await expect(page.getByTestId('bp-canvas')).toBeVisible();
  const cards = page.locator('[data-layer="world"] .bp-enter');
  // The cards mount 24 a frame (canvas.tsx, Progressive): let a few frames run on the installed clock.
  await page.clock.runFor(100);
  expect(await cards.count()).toBeGreaterThan(60);
  const delays = await cards.evaluateAll((els) => els.map((e) => getComputedStyle(e).animationDelay));
  const ms = delays.map((d) => seconds(d) * 1000);
  expect(Math.max(...ms)).toBeLessThanOrEqual(600);
  expect(Math.max(...ms)).toBeGreaterThanOrEqual(590);
  expect(ms[1] - ms[0]).toBeCloseTo(12, 0);
  const anim = await cards.first().evaluate((e) => ({ name: getComputedStyle(e).animationName, dur: getComputedStyle(e).animationDuration, ease: getComputedStyle(e).animationTimingFunction }));
  expect(anim.name).toBe('bp-rise');
  expect(seconds(anim.dur)).toBeCloseTo(0.42, 2);
  expect(anim.ease).toBe('cubic-bezier(0.16, 1, 0.3, 1)');
  for (const c of await page.locator('[data-container]').all()) {
    await expect(c).toHaveClass(/glass-materialise/);
    await expect(c).not.toHaveClass(/bp-enter/);
  }
});

test('a later change crossfades the new cards over 240 ms', async ({ page }) => {
  await page.goto('/blueprint?level=1');
  await expect(page.getByTestId('bp-canvas')).toBeVisible();
  await page.getByTestId('bp-levels').getByText('Everything').click();
  const fresh = page.locator('[data-layer="nodes"] .bp-new');
  await expect(fresh.first()).toBeAttached();
  expect(await page.locator('[data-layer="world"] .bp-enter').count()).toBe(0);
  const dur = await fresh.first().evaluate((e) => getComputedStyle(e).animationDuration);
  expect(seconds(dur)).toBeCloseTo(0.24, 2);
});
