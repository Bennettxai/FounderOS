import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { asMacShell } from './shell-helpers';

/**
 * W02-08: with the lights at {18, 21} (desktop/src/main/window-chrome.ts),
 * the mark sits below them, and the top bar's first control clears them when
 * the sidebar is collapsed or off canvas.
 */

test('the mark sits below the traffic lights: top >= 44, left >= 12', async ({ page }) => {
  await asMacShell(page);
  await page.goto('/');
  const mark = page.locator('[data-brand-mark]:visible');
  await expect(mark).toHaveCount(1);
  const box = (await mark.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(44);
  expect(box.x).toBeGreaterThanOrEqual(12);
});

async function firstControlLeft(page: Page) {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-slot="app-topbar"]')!;
    const first = [...bar.querySelectorAll('button, a, input, [role=button]')].find((el) => (el as HTMLElement).offsetParent !== null)!;
    return first.getBoundingClientRect().left;
  });
}

test('with the sidebar collapsed to icons, the first top-bar control starts at 80 px or more', async ({ page }) => {
  await asMacShell(page);
  await page.goto('/');
  await page.locator('[data-slot="sidebar-trigger"]').click();
  await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute('data-state', 'collapsed');
  await expect.poll(() => firstControlLeft(page)).toBeGreaterThanOrEqual(80);
});

test('at 683 CSS px (off canvas), the first top-bar control starts at 80 px or more', async ({ page }) => {
  await page.setViewportSize({ width: 683, height: 467 });
  await asMacShell(page);
  await page.goto('/');
  await expect(page.locator('[data-slot="app-topbar"]')).toBeVisible();
  expect(await firstControlLeft(page)).toBeGreaterThanOrEqual(80);
});

test('in a browser the shell rules stay off', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-slot="sidebar-header"]')).toBeVisible();
  const pad = await page.locator('[data-slot="sidebar-header"]').evaluate((el) => getComputedStyle(el).paddingTop);
  expect(pad).toBe('12px');
});
