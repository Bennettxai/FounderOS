import { expect, test } from './fixtures';
import { richHome, routeHome } from './mocks/home';

/**
 * M01-U11 and X31: Home's first paint is under 1.5 s on the dev build with
 * fakes. The aggregate is the one request on the critical path; the team
 * graph waits for the card to scroll into view. Measured after one warm-up
 * load, so Vite's first module compile is not counted, over five reloads;
 * the median is held to the 1.5 s budget. It runs in the serial project,
 * alone after the parallel run (playwright.config.ts), so the budget is the
 * strict one on every run. Every run is recorded.
 */
test('first paint of Home is under 1.5 s, and every card is filled within it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await routeHome(page, richHome());
  await page.goto('/home');
  await expect(page.locator('[data-section="needs_you"]')).toHaveAttribute('data-state', 'ready');
  const runs: { fcp: number; cards: number }[] = [];
  for (let i = 0; i < 5; i++) {
    await page.reload();
    await expect(page.locator('[data-section="needs_you"]')).toHaveAttribute('data-state', 'ready');
    const t = await page.evaluate(async () => {
      const fcp = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? NaN;
      // the moment every card left its skeleton (the Home grid painted with data)
      const ready = await new Promise<number>((resolve) => {
        const check = () => (document.querySelector('[data-testid="home-grid"] [aria-busy="true"]') ? requestAnimationFrame(check) : resolve(performance.now()));
        check();
      });
      return { fcp, cards: ready };
    });
    runs.push(t);
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const fcp = median(runs.map((r) => r.fcp));
  const cards = median(runs.map((r) => r.cards));
  test.info().annotations.push({ type: 'first-paint', description: `FCP ${runs.map((r) => Math.round(r.fcp)).join('/')} ms; cards filled ${runs.map((r) => Math.round(r.cards)).join('/')} ms` });
  console.log(`HOME_FIRST_PAINT fcp_ms=${runs.map((r) => Math.round(r.fcp)).join(',')} cards_ms=${runs.map((r) => Math.round(r.cards)).join(',')}`);
  const budget = 1500;
  expect(fcp).toBeLessThan(budget);
  expect(cards).toBeLessThan(budget);
});
