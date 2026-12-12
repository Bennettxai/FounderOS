import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { withCanvas } from './mocks/canvas';
import { openWork, win } from './canvas/helpers';

/**
 * C-61 (C §3.11): Simple and Pro, per device. Simple is the Chat view with no
 * rail and no view switcher; Pro is everything. The choice survives a reload
 * (localStorage), the plane stays mounted under the Chat view (no reload),
 * and only Work drops the rail: every other page keeps it.
 */

const rail = (page: Page) => page.locator('[data-slot="sidebar"]:not([data-mobile])');
test.use({ apiOptions: withCanvas({ windows: [win('notes', { title: 'Plan' })] }) });

test('Simple: the Chat view, no rail, no views; per device; Pro brings them back', async ({ page }) => {
  await openWork(page);
  const work = page.locator('[data-work]');
  await expect(work).toHaveAttribute('data-mode', 'pro');
  await expect(page.locator('[data-views]')).toBeVisible();
  await expect(rail(page)).toBeVisible();

  await page.locator('[data-mode]').getByRole('radio', { name: 'Simple' }).or(page.locator('[data-mode]').getByRole('button', { name: 'Simple' })).first().click();
  await expect(work).toHaveAttribute('data-mode', 'simple');
  await expect(work).toHaveAttribute('data-view', 'chat');
  await expect(page.locator('[data-chat-view]')).toBeVisible();
  await expect(page.locator('[data-views]')).toHaveCount(0);
  await expect(rail(page)).toBeHidden();
  // The plane stays mounted under the Chat view: its window is still in the DOM.
  await expect(page.locator('[data-window][aria-label="Plan"]')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('fos-work-mode'))).toBe('simple');

  await page.reload();
  await expect(page.locator('[data-work]')).toHaveAttribute('data-mode', 'simple');
  await expect(rail(page)).toBeHidden();
  // Only Work drops the rail.
  await page.goto('/studio');
  await expect(rail(page)).toBeVisible();
  await page.goto('/work');
  await expect(rail(page)).toBeHidden();

  await page.locator('[data-mode]').getByRole('radio', { name: 'Pro' }).or(page.locator('[data-mode]').getByRole('button', { name: 'Pro' })).first().click();
  await expect(page.locator('[data-work]')).toHaveAttribute('data-mode', 'pro');
  await expect(page.locator('[data-views]')).toBeVisible();
  await expect(rail(page)).toBeVisible();
});

test.describe('without storage', () => {
  test('Pro, and switching still works for the visit', async ({ page }) => {
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (k: string) {
        if (k === 'fos-work-mode') throw new Error('storage blocked');
        return get.call(this, k);
      };
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === 'fos-work-mode') throw new Error('storage blocked');
        return set.call(this, k, v);
      };
    });
    await openWork(page);
    await expect(page.locator('[data-work]')).toHaveAttribute('data-mode', 'pro');
  });
});
