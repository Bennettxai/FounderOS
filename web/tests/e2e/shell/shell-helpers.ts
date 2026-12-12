import type { BrowserContext, Page } from '@playwright/test';

/**
 * The Mac shell in a browser: the Electron preload exposes window.fos.platform,
 * and index.html's pre-paint script turns it into data-shell="desktop-darwin"
 * (W02-06). Playwright stands in with an init script.
 */
export async function asMacShell(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { fos: { platform: string } }).fos = { platform: 'darwin' };
  });
}

/** The ground before first paint, through the cookie mirror the pre-paint script reads. */
export async function withGround(context: BrowserContext, baseURL: string, ground: 'grey' | 'white') {
  await context.addCookies([{ name: 'fos-appearance', value: encodeURIComponent(JSON.stringify({ ground })), url: baseURL }]);
}

/** Every interactive element inside `root` (what must stay clickable in a drag region). */
export const INTERACTIVE =
  'button, a, input, select, textarea, summary, label, [role=button], [role=link], [role=combobox], [role=searchbox], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=switch], [role=checkbox], [role=slider], [contenteditable], [tabindex]:not([tabindex="-1"])';
