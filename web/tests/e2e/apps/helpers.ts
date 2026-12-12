import type { Page } from '@playwright/test';
import { expect, waitForScreen } from '../fixtures';

/**
 * Shared by P's Work specs: the rail's Apps item (C §3.11, C-64, CR80) and
 * opening the drawer from it. Not a spec itself.
 */
export const appsItem = (page: Page) => page.locator('[data-slot="sidebar"] [data-slot="sidebar-menu-button"]', { hasText: /^Apps$/ });

export async function openDrawer(page: Page) {
  await appsItem(page).click();
  const drawer = page.getByTestId('apps-drawer');
  await expect(drawer).toBeVisible();
  // Settled at the rail's edge once the slide-in has finished.
  const edge = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rail-width')) || 0);
  await expect.poll(async () => Math.round((await drawer.boundingBox())?.x ?? -1)).toBe(Math.round(edge));
}

/** /work with the canvas mounted. */
export async function gotoWork(page: Page, path = '/work') {
  await page.goto(path);
  await waitForScreen(page);
  await expect(page.locator('[data-canvas-stage]')).toBeVisible();
}
