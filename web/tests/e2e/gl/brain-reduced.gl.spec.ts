import { expect, test } from '../fixtures';
import { requireChrome, waitMs } from './gl-helpers';
import { appearance, openBrainGl, pageApi } from './brain-page-gl';

/**
 * W06-43: reduced motion, from the app's own setting (data-motion) and
 * again from the OS (prefers-reduced-motion): no rAF callbacks once settled,
 * an instant hover, a 2 s static highlight ring instead of a pulse, and the
 * scroll exit off.
 */
test.beforeAll(() => requireChrome());
test.use({ trace: 'off' });

/** A gate the test opens: the workspace stream sends its events then. */
function makeGate() {
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => (open = r));
  return { gate, release: () => open() };
}
const learned = (n: number) => Array.from({ length: n }, (_, k) => ({ items: [{ id: `kp:new-${k}`, department_id: 'cf3da547-0000-4000-8000-d5f4fbf0f157', title: `New note ${k}` }], total_new: 1 }));

for (const how of ['data-motion', 'prefers-reduced-motion'] as const) {
  const g = makeGate();
  test.describe(how, () => {
    test.use({ apiOptions: pageApi('brain-530', { learnedEvents: { gate: g.gate, events: learned(2) } }), ...(how === 'prefers-reduced-motion' ? { reducedMotion: 'reduce' as const } : {}) });

    test('settled: no rAF callbacks; an instant hover; a static ring for a pulse; no scroll exit', async ({ page }) => {
      if (how === 'data-motion') await appearance(page, 'grey', 'reduced');
      await page.addInitScript(() => {
        const w = window as unknown as { __rafs: number };
        w.__rafs = 0;
        const raf = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (cb) => raf((t) => {
          w.__rafs++;
          cb(t);
        });
      });
      await openBrainGl(page);
      if (how === 'data-motion') await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
      await expect(page.getByTestId('brain-ask-pill')).toHaveAttribute('data-typing', /true|false/);
      await waitMs(page, 800);
      const r0 = await page.evaluate(() => (window as unknown as { __rafs: number }).__rafs);
      const f0 = await page.evaluate(() => window.__kgStats!.frames);
      await waitMs(page, 2000);
      expect(await page.evaluate(() => (window as unknown as { __rafs: number }).__rafs) - r0, 'rAF callbacks after settle').toBe(0);
      expect(await page.evaluate(() => window.__kgStats!.frames) - f0).toBe(0);
      // An instant hover.
      const agent = await page.evaluate(() => window.__kgBrain!.ids('agent')[0]);
      const other = await page.evaluate(() => window.__kgBrain!.ids('agent')[9]);
      await page.evaluate((id) => window.__kgBrain!.hover(id), agent);
      await waitMs(page, 30);
      expect(await page.evaluate((id) => window.__kgBrain!.hoverOf(id), agent)).toEqual({ alpha: 1, lift: 1.35 });
      expect((await page.evaluate((id) => window.__kgBrain!.hoverOf(id), other))!.alpha).toBeCloseTo(0.25, 2);
      await page.evaluate(() => window.__kgBrain!.hover(null));
      // A pulse is a static ring for 2 s, never a spark.
      g.release();
      await expect(page.locator('.brain-pulse-ring').first()).toBeVisible();
      expect(await page.evaluate(() => window.__kgStats!.sparksFired)).toBe(0);
      await expect(page.locator('.brain-pulse-ring')).toHaveCount(0, { timeout: 5000 });
      // No scroll exit.
      const layer = page.locator('[data-kg-part="graph"]');
      await page.evaluate(() => window.scrollTo(0, 250));
      await waitMs(page, 200);
      expect(await layer.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
      expect(await layer.evaluate((el) => getComputedStyle(el).animationName)).not.toContain('brain-scroll-exit');
    });
  });
}
