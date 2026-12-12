/**
 * W03-32 on the GPU: W03-02's hover pass, the pointer across 12 cards on
 * Connections, both modes: frame time, dropped frames and render passes
 * (§5.3: 4.0 a frame).
 */
import { test } from '@playwright/test';
import { motionBudget } from '../budgets';
import { MODES, gpuReady, judge, measure, openRoute } from './gpu';

for (const mode of MODES) {
  test(`/connections · ${mode} · GPU: hover across 12 cards`, async ({ page, browser }, info) => {
    const l0 = await gpuReady(page, info);
    await page.setViewportSize({ width: 1400, height: 900 });
    await openRoute(page, '/connections', mode);
    const cards = (await page.evaluate(() => window.__vis.rects('[data-slot=card].glass-face'))).filter((r) => r.y > 60 && r.y + r.height < 900).slice(0, 12);
    const b = motionBudget('connectionsHover');
    const row = await measure(browser, page, info, 'Connections hover across 12 cards', mode, { passesPerFrame: b.passesPerFrame, checkerboard: null }, async () => {
      for (const c of cards) {
        await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2, { steps: 4 });
        await page.waitForTimeout(220);
      }
    }, l0);
    info.annotations.push({ type: 'cards', description: String(cards.length) });
    judge(row, '/connections');
  });
}
