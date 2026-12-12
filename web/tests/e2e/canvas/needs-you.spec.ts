import { expect, test } from '../fixtures';
import { openWork } from './helpers';

/**
 * C-67 (C §3.1): the Needs you tray's frame. A pill left of the conductor
 * bar with a count; the tray opens upward, 360 px wide, and says "Nothing
 * needs you" when it's empty. A owns the items: a provider registered
 * through registerNeedsYou fills the count and the list (a stub here).
 */

test('the pill, a count of 0 and the empty tray', async ({ page }) => {
  await openWork(page);
  const pill = page.locator('[data-needs-you]');
  await expect(pill).toHaveAccessibleName(/^Needs you\s*0$/);
  const bar = (await page.locator('[data-conductor-bar]').boundingBox())!;
  expect((await pill.boundingBox())!.x + (await pill.boundingBox())!.width).toBeLessThanOrEqual(bar.x);
  await pill.click();
  const tray = page.locator('[data-needs-you-tray]');
  await expect(tray).toContainText('Nothing needs you');
  // Measured once it has finished opening (the kit popover scales in).
  await expect.poll(async () => Math.round((await tray.boundingBox())!.width)).toBe(360);
  const t = (await tray.boundingBox())!;
  expect(t.y + t.height).toBeLessThanOrEqual((await pill.boundingBox())!.y + 1);
});

test("a stub provider's count and items", async ({ page }) => {
  await openWork(page);
  // The app's own module instance (the dev server serves each source file once).
  await page.evaluate(async () => {
    const m = (await import(/* @vite-ignore */ '/src/modules/work/conductor-frame.tsx' as string)) as { registerNeedsYou: (p: unknown) => () => void };
    m.registerNeedsYou({ count: () => 2, subscribe: () => () => {}, Items: () => 'Approve the launch post, then answer Ada' });
  });
  const pill = page.locator('[data-needs-you]');
  await expect(pill).toHaveAccessibleName(/^Needs you\s*2$/);
  await pill.click();
  await expect(page.locator('[data-needs-you-tray]')).toContainText('Approve the launch post, then answer Ada');
  await expect(page.locator('[data-needs-you-tray]')).not.toContainText('Nothing needs you');
});
