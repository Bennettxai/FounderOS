/** W09-22: the machine window is a 480 px dialog. W09-19, W09-20: the summary 2 : 1 at 144, the 221 x 60 tiles second. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, near } from './studio-sizes.ts';

const record = loadRecord('studio-queue');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('width 480', async ({ page }) => {
  await openState(page, record, 'editor');
  const b = await boxes(page, { modal: '[data-layout="studio-queue.modal"]' });
  expect(near(b.modal!.w, 480, 4)).toBe(true);
});

test('summary 2 : 1 at 144, tiles 221 x 60 right under it', async ({ page }) => {
  await openState(page, record, 'ready');
  await expect(page.getByTestId('worker-tile').first()).toBeVisible();
  const b = await boxes(page, { sum: '[data-layout="studio-queue.summary"]', spend: '[data-layout="studio-queue.spend"]', machines: '[data-layout="studio-queue.machines"]', running: '[data-testid="queue-running"]' });
  expect(near(b.sum!.w / b.spend!.w, 2, 0.1)).toBe(true);
  expect(near(b.sum!.h, 144, 8)).toBe(true);
  expect(b.machines!.y).toBeGreaterThan(b.sum!.y + b.sum!.h - 1);
  expect(b.machines!.y).toBeLessThan(b.running!.y);
  for (const t of await page.getByTestId('worker-tile').all()) {
    const x = (await t.boundingBox())!;
    expect(near(x.width, 221, 4) && near(x.height, 60, 4)).toBe(true);
  }
});
