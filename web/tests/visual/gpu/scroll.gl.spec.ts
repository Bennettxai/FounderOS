/**
 * W03-32 on the GPU: W03-02's scroll passes, Connections and Home, both
 * modes. The 7,500 px/s pass (120 px wheel steps 16 ms apart) gates frame
 * time, dropped frames, render passes (§5.3: Connections 4.9, Home 4.7) and
 * checkerboarding (0); the 11,700 px/s fling (140 px every 12 ms) is
 * reported, its budget set from the first GPU run (gpu.json).
 */
import { test } from '@playwright/test';
import { motionBudget } from '../budgets';
import { scrollPass } from '../probes/trace';
import { MODES, gpuReady, judge, measure, openRoute } from './gpu';

const PASSES = [
  { name: 'Connections scroll', route: '/connections', budget: 'connectionsScroll' },
  { name: 'Home scroll', route: '/', budget: 'homeScroll' },
];

for (const p of PASSES) {
  for (const mode of MODES) {
    test(`${p.route} · ${mode} · GPU: ${p.name} at 7,500 px/s, and the fling reported`, async ({ page, browser }, info) => {
      const l0 = await gpuReady(page, info);
      await openRoute(page, p.route, mode);
      const b = motionBudget(p.budget);
      const row = await measure(browser, page, info, p.name, mode, { passesPerFrame: b.passesPerFrame, checkerboard: 0 }, async () => void (await scrollPass(page)), l0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      // the fling: reported only (no budget until the first GPU run sets one)
      await measure(browser, page, info, `${p.name} fling 11,700 px/s`, mode, { passesPerFrame: Infinity, checkerboard: null }, async () => void (await scrollPass(page, 140, 12)), l0);
      judge(row, p.route);
    });
  }
}
