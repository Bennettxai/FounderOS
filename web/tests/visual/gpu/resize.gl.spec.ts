/**
 * W03-32 on the GPU: W03-02's resize pass, Connections, 1400 -> 900 -> 1400
 * at 20 px a frame, both modes: frame time, dropped frames and render passes
 * (§5.3: 5.3 a frame).
 */
import { test } from '@playwright/test';
import { BUDGETS } from '../budgets';
import { resizePassTo } from '../probes/resize';
import { MODES, gpuReady, judge, measure, openRoute } from './gpu';

for (const mode of MODES) {
  test(`/connections · ${mode} · GPU: resize 1400 -> 900 -> 1400`, async ({ page, browser }, info) => {
    const l0 = await gpuReady(page, info);
    await page.setViewportSize({ width: 1400, height: 900 });
    await openRoute(page, '/connections', mode);
    const row = await measure(browser, page, info, 'Connections resize', mode, { passesPerFrame: BUDGETS.resize.passesPerFrame, checkerboard: null }, async () => void (await resizePassTo(page, 900)), l0);
    judge(row, '/connections');
  });
}
