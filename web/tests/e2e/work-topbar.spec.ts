import { expect, test, waitForScreen } from './fixtures';
import { withCanvas } from './mocks/canvas';
import { win } from './canvas/helpers';

/**
 * C-63 (C §3.11): Work's top bar, left to right: the space menu, the view
 * switcher (Space shows the window count), Simple and Pro, Layouts, the
 * saving state; on the right the Share slot, which renders nothing until M
 * fills it (a Share button that doesn't share would be dishonest).
 */

test.use({ apiOptions: withCanvas({ windows: [win('notes', { title: 'Plan' }), win('notes', { x: 480, title: 'Copy' })] }) });

test('the top bar, left to right', async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  const bar = page.locator('[data-work-topbar]');
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox())!.height).toBe(48);
  const order = await bar.evaluate((el) => {
    const at = (sel: string) => el.querySelector(sel)?.getBoundingClientRect().left ?? -1;
    return [at('[data-space-menu]'), at('[data-views]'), at('[data-mode]'), at('[data-layouts-menu]')];
  });
  expect(order.every((x) => x >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expect(bar.locator('[data-views]')).toContainText('Space');
  // Its accessible name is what it shows (C-26: no aria-label that differs from the text).
  await expect(bar.locator('[data-views]').getByRole('button', { name: /^Space\s*2$/ }).or(bar.locator('[data-views]').getByRole('radio', { name: /^Space\s*2$/ })).first()).toBeVisible();
});

test('no share control before M', async ({ page }) => {
  await page.goto('/work');
  await waitForScreen(page);
  await expect(page.locator('[data-work-topbar]')).toBeVisible();
  await expect(page.locator('[data-share-slot]')).toBeEmpty();
  await expect(page.getByRole('button', { name: /share/i })).toHaveCount(0);
});

test('the sessions toggle stays in reach on a tablet with the sidebar open', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 860 });
  await page.goto('/work');
  await waitForScreen(page);
  const sessions = page.getByRole('button', { name: 'Sessions and computers', exact: true });
  await expect(sessions).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  await expect(sessions).toBeInViewport({ ratio: 1 });
  const stage = page.locator('[data-work-stage]');
  const before = await stage.boundingBox();
  await sessions.click();
  await expect(page.locator('#work-sessions')).toBeVisible();
  expect((await stage.boundingBox())!.width).toBe(before!.width);
  await sessions.click();
  await expect(page.locator('#work-sessions')).toHaveCount(0);
});
