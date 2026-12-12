import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

/**
 * W14-31: every phone spec runs light and dark. The phone projects set the
 * size, touch and engine; this sets the scheme the app's ground follows
 * (appearance `system`: white on light, grey on dark).
 */
export const MODES = ['light', 'dark'] as const;
export type Mode = (typeof MODES)[number];

export function forModes(fn: (mode: Mode) => void): void {
  for (const mode of MODES) {
    test.describe(mode, () => {
      test.use({ colorScheme: mode });
      fn(mode);
    });
  }
}

/**
 * Open a path and wait for the phone shell (never the sidebar shell).
 *
 * The shell is the readiness signal, so the navigation waits only for its commit, never for `load`, and
 * each try is bounded. A click a moment earlier (or the dev server's own reload) may still be navigating
 * and interrupt a goto. In WebKit on the dev server under parallel load, the retry that followed such an
 * interruption once waited on a `load` that never came, with no timeout, until view-only's 10-minute crawl
 * timed out (2026-11-26); a hung try is now given up after 30 s and the path opened again.
 */
export async function openPhone(page: Page, path: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(path, { waitUntil: 'commit', timeout: 30_000 });
      break;
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
  await expect(page.locator('[data-slot="phone-frame"]')).toBeVisible({ timeout: 20_000 });
}

/** A bottom bar item (the kit DockTabBar, L-W14-1): Capture and More are buttons, the rest router links. */
export function barItem(page: Page, name: 'Home' | 'Approvals' | 'Capture' | 'Chats' | 'More') {
  const role = name === 'Capture' || name === 'More' ? 'button' : 'link';
  return page.getByTestId('phone-bar').getByRole(role, { name: new RegExp(`^${name}\\b`) });
}

/** The element's box, or a failure naming it. */
export async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, selector).not.toBeNull();
  return b!;
}
