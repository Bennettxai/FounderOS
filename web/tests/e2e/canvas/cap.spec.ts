import { expect, test } from '../fixtures';
import { canvas, openWork, opsRequests, probes, win } from './canvas-helpers';

/**
 * C-29 (C §3.2, CR52): 250 windows a space, closed ones included. At the
 * cap the Add window menu says so instead of offering kinds, and the API
 * refuses with space_full before sending anything.
 */
const ws = Array.from({ length: 250 }, (_, i) => win({ x: (i % 25) * 420, y: Math.floor(i / 25) * 320 + 2000, title: `W${i}`, state: i % 10 === 0 ? 'docked' : 'normal' }));

test.use({ apiOptions: canvas({ windows: ws }), viewport: { width: 1440, height: 900 } });

test('the 251st window is refused, and the Add menu says why', async ({ page, api }) => {
  await probes(page);
  await openWork(page);
  await expect.poll(() => page.evaluate(() => window.__eng().windowCount())).toBe(250);
  const n = opsRequests(api).length;
  const err = await page.evaluate(() => window.__fosCanvas.openWindow({ kind: 'notes', ref: null, title: 'One too many' }).then(() => null, (e: { code: string; reason?: string; message: string }) => ({ code: e.code, reason: e.reason, message: e.message })));
  expect(err).toEqual({ code: 'conflict', reason: 'space_full', message: 'This space holds 250 windows. Close or delete some to add more.' });
  expect(opsRequests(api).length).toBe(n);
  await expect(page.locator('[data-canvas-live]')).toHaveText('This space holds 250 windows. Close or delete some to add more.');
  await page.locator('[data-add-window]').first().click();
  await expect(page.locator('[data-space-full]')).toHaveText('This space holds 250 windows. Close or delete some to add more.');
  await expect(page.locator('[data-add-kind]')).toHaveCount(0);
});
