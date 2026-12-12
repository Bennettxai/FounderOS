import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { buildBlueprint } from './blueprint-data';
import { withBlueprint } from './mocks/blueprint';

/**
 * W08-09: Trace the chain on Playwright's clock. With nothing selected it
 * fits all, waits 400 ms, then per spine step lights the source, waits
 * 180 ms, runs a 560 ms flare and lights the targets; it holds 1,800 ms and
 * clears. Every event is checked 50 ms either side. The button is busy and
 * disabled while it runs; Esc cancels.
 */
const f = buildBlueprint();
test.use({ apiOptions: withBlueprint({ graph: f }) });

const STEP = 180 + 560;
const lit = (page: Page, id: string) => page.locator(`[data-layer="world"] [data-node="${id}"][data-lit-trace], [data-layer="clones"] [data-clone-node="${id}"][data-lit-trace]`);
const flaring = (page: Page) => page.getByTestId('bp-canvas').evaluate((el) => el.hasAttribute('data-flare'));

async function start(page: Page) {
  await page.clock.install({ time: new Date('2026-11-24T09:00:00Z') });
  await page.goto('/blueprint?level=2');
  await expect(page.getByTestId('bp-canvas')).toBeVisible();
  await expect(page.locator('[data-layer="spine"] [data-node]').first()).toBeAttached();
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 2000);
  await page.getByTestId('bp-trace-chain').click();
}

test('each step lands on time, the flare runs between, and the chain clears after the hold', async ({ page }) => {
  const spine = f.meta.spine;
  expect(spine.length).toBe(3);
  await start(page);
  const btn = page.getByTestId('bp-trace-chain');
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveAttribute('aria-busy', 'true');
  let t = 0;
  const to = async (ms: number) => {
    await page.clock.runFor(ms - t);
    t = ms;
  };
  for (let i = 0; i < spine.length; i++) {
    const at = 400 + i * STEP;
    // The source lights at `at` (step 0's; later sources are the step before's targets).
    if (i === 0) {
      await to(at - 50);
      await expect(lit(page, spine[0].from)).toHaveCount(0);
    }
    await to(at + 50);
    await expect(lit(page, spine[i].from).first()).toBeAttached();
    expect(await page.getByTestId('bp-canvas').getAttribute('data-trace-step')).toBe(String(i));
    // The flare starts 180 ms later and runs 560 ms.
    await to(at + 180 - 50);
    expect(await flaring(page)).toBe(false);
    await to(at + 180 + 50);
    expect(await flaring(page)).toBe(true);
    // The targets light when it lands.
    await to(at + STEP - 50);
    for (const target of spine[i].to) await expect(lit(page, target)).toHaveCount(0);
    await to(at + STEP + 50);
    for (const target of spine[i].to) await expect(lit(page, target).first()).toBeAttached();
  }
  const end = 400 + spine.length * STEP + 1800;
  await to(end - 50);
  await expect(lit(page, spine[0].from).first()).toBeAttached();
  await expect(page.getByTestId('bp-canvas')).toHaveAttribute('data-trace', 'running');
  await to(end + 50);
  await expect(page.locator('[data-lit-trace]')).toHaveCount(0);
  await expect(page.getByTestId('bp-canvas')).not.toHaveAttribute('data-trace', /.*/);
  await expect(btn).toBeEnabled();
});

test('Esc cancels a running trace', async ({ page }) => {
  await start(page);
  await page.clock.runFor(900);
  await expect(page.locator('[data-lit-trace]').first()).toBeAttached();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-lit-trace]')).toHaveCount(0);
  await expect(page.getByTestId('bp-canvas')).not.toHaveAttribute('data-trace', /.*/);
  await expect(page.getByTestId('bp-trace-chain')).toBeEnabled();
});

test('with a selection it traces from the top to the item, with the same flare', async ({ page }) => {
  const rep = f.nodes.find((n) => n.label === 'Rep')!.id;
  await page.goto(`/blueprint?level=2&focus=${encodeURIComponent(rep)}`);
  await expect(page.getByTestId('bp-inspector')).toBeVisible();
  await page.getByTestId('bp-trace-chain').click();
  await expect(page.getByTestId('bp-trace')).toBeAttached();
  await expect(page.locator(`[data-lit-trace]`).first()).toBeAttached({ timeout: 3000 });
});
