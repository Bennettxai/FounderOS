import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { expectGpu, pct, requireChrome, waitMs } from './gl-helpers';
import { lookdev, openLookdev } from './instrument-lookdev-page';

/**
 * B-02 (spec/v3/workstreams/B-brain.md §6, §10): the creature shader
 * prototype. 200 creatures draw in one draw call, every K7 state renders
 * (the same body in 8 states gives 8 different pictures, each with a
 * creature in it), and the GPU time per frame stays at or under 2 ms
 * (EXT_disjoint_timer_query_webgl2 on the real GPU).
 */
test.use({ trace: 'off', colorScheme: 'dark' });
test.beforeAll(() => requireChrome());
test.setTimeout(120_000);

test('200 creatures in 1 draw call, GPU <= 2 ms per frame', async ({ page }) => {
  await expectGpu(page);
  await openLookdev(page, 'proto=creatures200');
  const ld = lookdev(page);
  await waitMs(page, 500);
  await ld.reset();
  await waitMs(page, 2000);
  const s = await ld.stats();
  expect(s.instances).toBe(200);
  expect(s.drawCalls).toBe(1);
  expect(s.gpu.length, 'timer query samples').toBeGreaterThan(30);
  const p50 = pct(s.gpu, 50);
  const p95 = pct(s.gpu, 95);
  test.info().annotations.push({ type: 'gpu', description: `GPU ms per frame p50 ${p50.toFixed(3)} p95 ${p95.toFixed(3)} over ${s.gpu.length} frames` });
  expect(p95, 'GPU ms per frame, p95').toBeLessThanOrEqual(2);
});

test('all 8 K7 states render, each different, on one body', async ({ page }) => {
  await expectGpu(page);
  await openLookdev(page, 'proto=states8&kgTime=4000');
  const hashes: string[] = [];
  for (let i = 0; i < 8; i++) {
    const png = await page.screenshot({ clip: { x: 120 + i * 160 - 56, y: 300 - 44, width: 112, height: 112 } });
    hashes.push(createHash('sha256').update(png).digest('hex'));
  }
  expect(new Set(hashes).size, 'distinct state pictures').toBe(8);
  // A cell with nothing drawn would match the ground: no cell may equal an empty crop.
  const empty = await page.screenshot({ clip: { x: 0, y: 600, width: 112, height: 112 } });
  expect(hashes).not.toContain(createHash('sha256').update(empty).digest('hex'));
});
