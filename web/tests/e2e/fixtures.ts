import { test as base, expect, type Page } from '@playwright/test';
import { NAV_ITEMS } from '../../src/app/nav';
import { BRAIN_LINKS } from '../../src/modules/brain/links';
import { FUNNEL_TABS } from '../../src/modules/funnel/model';
import { API_URL, E2E_WORKSPACE_ID, mockApi, type MockApi, type MockApiOptions } from './mock-api';

export const E2E_WORKSPACE = E2E_WORKSPACE_ID;

/** Every routable screen: the §7.3 sidebar, Brain's two deep links (W06-23), and Funnel's other four tabs. */
export const ROUTES: { path: string; title: string }[] = [
  ...NAV_ITEMS.map((i) => ({ path: i.href, title: i.label })),
  ...BRAIN_LINKS.map((t) => ({ path: t.href, title: 'Brain' })),
  ...FUNNEL_TABS.filter((t) => t.href !== '/funnel').map((t) => ({ path: t.href, title: 'Funnel' })),
];

/**
 * Routes other items own that answer 404 until they land. The browser logs
 * each 404 as a console error; those (and only those) don't fail a test.
 */
export const NOT_LANDED_ROUTES = [
  '/api/v1/fos/settings/modules',
  '/api/v1/fos/settings/appearance',
  // Upstream serves the VAPID key only when web push is set up; the 404 is how
  // Settings' Notifications tab learns push is Not configured.
  '/api/v1/notifications/push/vapid-public-key',
];

type Fixtures = {
  /** Options for the mocked API; override with test.use({ apiOptions }). */
  apiOptions: MockApiOptions;
  /** Select a workspace before the app loads. Default true. */
  withWorkspace: boolean;
  /** API paths whose failed responses a test expects (each logs a console error). */
  expectedHttpErrors: string[];
  /**
   * The once-per-session /welcome check has already run (M12 §3.9), so tests
   * land where they navigate. Default true; frame.spec.ts turns it off. Pages
   * mocked by hand with mockApi() get the same default.
   */
  welcomeChecked: boolean;
  api: MockApi;
  /** Console errors and uncaught page errors; any at the end fails the test. */
  consoleErrors: string[];
};

export const test = base.extend<Fixtures>({
  apiOptions: [{}, { option: true }],
  withWorkspace: [true, { option: true }],
  expectedHttpErrors: [[], { option: true }],
  welcomeChecked: [true, { option: true }],
  consoleErrors: [
    async ({ page, expectedHttpErrors }, use) => {
      const errors: string[] = [];
      const allowed = new Set([...NOT_LANDED_ROUTES, ...expectedHttpErrors]);
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const at = m.location().url;
        if (m.text().startsWith('Failed to load resource') && at.startsWith(API_URL) && allowed.has(new URL(at).pathname)) return;
        errors.push(`console.error: ${m.text()}${at ? ` (${at})` : ''}`);
      });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await use(errors);
      expect(errors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
  api: [
    async ({ page, apiOptions, withWorkspace, welcomeChecked }, use) => {
      const api = await mockApi(page, { welcomeChecked, ...apiOptions });
      if (withWorkspace) {
        // Every frame runs init scripts; a sandboxed embed (no allow-same-origin) has no storage, and needs none.
        await page.addInitScript((id) => {
          if (window === window.top) localStorage.setItem('fos-workspace-id', id);
        }, E2E_WORKSPACE);
      }
      await use(api);
      expect(api.unmocked, 'API calls without an e2e mock').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/**
 * Wait until the screen has rendered (a placeholder, a module view, or an
 * error): its page frame, or a region of its own (data-region, or a W16
 * data-layout id such as "blueprint.canvas"). A full-bleed screen like the
 * Blueprint has no page frame once it has loaded, only its loading frame for a
 * frame or two, so waiting on the frame alone passed or failed on timing.
 */
export const SCREEN_READY = 'main :is([data-slot="page"], [data-region], [data-layout*="."])';
export async function waitForScreen(page: Page, timeout?: number) {
  await expect(page.locator(SCREEN_READY).first()).toBeVisible(timeout ? { timeout } : undefined);
}
