import { expect, test } from '@playwright/test';
import { instrument, longTasks, openSpike, pct, resetLong, stats, statsReset, waitMs, record, row, type Row } from './gl-helpers';

/**
 * W06-08 in the bundled Chromium with WebGL off (the gl-fallback project):
 * the stage falls back to Canvas 2D (`data-renderer="2d"`), and on brain-530
 * it meets W06 §8's fallback budget: 0 frames at idle (no drift), a
 * transition frame's main-thread time p95 at most 12 ms, and 0 long tasks.
 * Software rendering is fine here: 2D doesn't need the GPU.
 */
test.use({ trace: 'off' });

test('without WebGL the stage draws brain-530 on Canvas 2D', async ({ page }) => {
  await instrument(page);
  await openSpike(page, 'brain-530');
  await expect(page.getByTestId('kg-stage')).toHaveAttribute('data-renderer', '2d');
  const s = await stats(page);
  expect(s.renderer).toBe('2d');
  expect(s.frames).toBeGreaterThan(10);
  expect(await page.evaluate(() => window.__kgSpike!.ids().length)).toBeGreaterThanOrEqual(525);
});

test('the 2D budget on brain-530: no idle frames, transition frames p95 12 ms, no long tasks', async ({ page }, info) => {
  const rows: Record<string, Row> = {};
  await instrument(page);
  await openSpike(page, 'brain-530');
  await waitMs(page, 800);
  const f0 = (await stats(page)).frames;
  await waitMs(page, 2000);
  row(rows, '2D: frames over 2 s idle', (await stats(page)).frames - f0, '==', 0);

  await resetLong(page);
  const cpu: number[] = [];
  const canvas = page.locator('[data-kg-canvas]');
  for (const k of ['ArrowRight', 'ArrowRight', 'Escape']) {
    await statsReset(page);
    await canvas.focus();
    await page.keyboard.press(k);
    await waitMs(page, 1100);
    const s = await page.evaluate(() => ({ cpu: window.__kgStats!.cpu, actions: window.__kgStats!.actions.slice() }));
    const c = [...s.cpu];
    if (c.length) c[0] += s.actions.reduce((a, x) => a + x.ms, 0);
    cpu.push(...c);
  }
  await statsReset(page);
  const r = await page.evaluate(() => window.__kgSpike!.stageRect());
  await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
  await waitMs(page, 1300);
  await canvas.focus();
  await page.keyboard.press('Escape');
  await waitMs(page, 800);
  const ids = (await page.evaluate(() => window.__kgSpike!.ids('agent'))).slice(0, 20);
  for (const id of ids) {
    const p = (await page.evaluate((i) => window.__kgSpike!.nodeAt(i), id))!;
    await page.mouse.move(p.x, p.y, { steps: 2 });
    await waitMs(page, 90);
  }
  await waitMs(page, 600);
  const s = await page.evaluate(() => ({ cpu: window.__kgStats!.cpu, actions: window.__kgStats!.actions.slice() }));
  cpu.push(...s.cpu, ...s.actions.map((a) => a.ms));
  row(rows, '2D: transition frame main-thread p95 (ms)', pct(cpu, 95), '<=', 12);
  const long = await longTasks(page);
  row(rows, '2D: long tasks > 50 ms', long.length, '==', 0);
  record(info, 'fallback-2d', rows, { frames: cpu.length, cpuMax: Math.max(...cpu), long });
});
