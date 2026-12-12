/**
 * W03-32 on the GPU: W03-02's sheet pass, the Notifications sheet opened and
 * closed on Connections, both modes: frame time, dropped frames and render
 * passes (§5.3: 5.0 a frame).
 */
import { test } from '@playwright/test';
import { motionBudget } from '../budgets';
import { MODES, gpuReady, judge, measure, openRoute } from './gpu';

for (const mode of MODES) {
  test(`/connections · ${mode} · GPU: the Notifications sheet open and close`, async ({ page, browser }, info) => {
    const l0 = await gpuReady(page, info);
    await page.setViewportSize({ width: 1400, height: 900 });
    await openRoute(page, '/connections', mode);
    const b = motionBudget('connectionsSheet');
    const row = await measure(browser, page, info, 'Connections Notifications sheet open and close', mode, { passesPerFrame: b.passesPerFrame, checkerboard: null }, async () => {
      await page.locator('[data-slot=app-topbar] button[aria-label="Notifications"]').click();
      await page.waitForTimeout(900);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(900);
    }, l0);
    judge(row, '/connections');
  });
}
