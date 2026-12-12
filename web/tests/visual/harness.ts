/**
 * Node-side harness helpers (W03 §5.1): open a route on the e2e mocks with a
 * ground set before first paint, wait until at rest, and run one trigger.
 * The API is a dead port (`FOS_E2E_API_URL`, 8899 by default) answered by the
 * mocks in `tests/e2e/mocks/` through `page.route`.
 */
import { VISUAL_BASE_URL, VISUAL_DEVICE, VISUAL_VIEWPORT } from './env';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { E2E_WORKSPACE_ID, mockApi, type MockApi, type MockApiOptions, type MockNotification } from '../e2e/mock-api';
import { findTrigger, type Trigger } from './crawl';
import { AGENT_CONFIG, installAgent, type TriggerRead } from './probes/agent';
import type { VisRoute } from './routes';

export type Ground = 'grey' | 'white' | 'black' | 'dots';
export const MODES: Ground[] = ['grey', 'white'];
export const ALL_GROUNDS: Ground[] = ['grey', 'white', 'black', 'dots'];

/** Three unread notifications (W03-03's "3 unread"). */
export const UNREAD_3: MockNotification[] = [
  { id: 'n1', title: 'Austin reel is ready to review', created_at: '2026-11-24T09:00:00Z', is_read: false },
  { id: 'n2', title: 'Your weekly usage summary', created_at: '2026-11-24T08:00:00Z', is_read: false },
  { id: 'n3', title: 'A new member joined Northwind', created_at: '2026-11-24T07:00:00Z', is_read: false },
];

export type OpenOptions = {
  ground: Ground;
  /** Unread notifications (0 by default). */
  unread?: 0 | 3;
  /** Extra mock options, merged over the route's own. */
  api?: MockApiOptions;
  /** Ground preference stored before load; `auto` follows the emulated colour scheme. */
  groundPref?: Ground | 'auto';
};

export type Opened = { api: MockApi; route: VisRoute; opts: OpenOptions };

/** What the page stores before first paint: the ground in localStorage and the cookie mirror. */
export function appearanceValue(ground: Ground | 'auto') {
  return { ground, accent: 'ice', transparency: 'auto', motion: 'auto' };
}

/** Mocks, the workspace, the appearance and the probe agent, once per page. */
export async function prepare(page: Page, route: VisRoute, opts: OpenOptions): Promise<MockApi> {
  const pref = opts.groundPref ?? opts.ground;
  const unread = opts.unread ?? 0;
  const api = await mockApi(page, {
    ...route.api,
    ...(unread ? { unread, notifications: UNREAD_3 } : {}),
    ...opts.api,
  });
  const value = JSON.stringify(appearanceValue(pref));
  await page.context().addCookies([{ name: 'fos-appearance', value: encodeURIComponent(value), url: VISUAL_BASE_URL }]);
  await page.addInitScript(
    ([v, ws, signedOut]) => {
      localStorage.setItem('fos-appearance', v);
      if (!signedOut) localStorage.setItem('fos-workspace-id', ws);
    },
    [value, E2E_WORKSPACE_ID, route.signedOut ?? false] as const,
  );
  await page.addInitScript(installAgent, AGENT_CONFIG);
  page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
  // An upload control opens the file chooser: intercepted (no native picker in a headed or Electron run), no
  // file set, and the trigger still counts as exercised
  page.on('filechooser', () => undefined);
  return api;
}

/** Close any window a trigger opens (an external link), so it never steals the test. */
export function closePopupWindows(context: BrowserContext) {
  context.on('page', (p) => void p.close().catch(() => undefined));
}

/** Load (or reload) the route and wait until at rest. */
export async function load(page: Page, route: VisRoute): Promise<void> {
  await page.goto(new URL(route.path, VISUAL_BASE_URL).toString(), { waitUntil: 'load' });
  await page
    .locator('main [data-slot="page"], [data-slot="page"], main')
    .first()
    .waitFor({ state: 'visible', timeout: 15_000 });
  await atRest(page);
}

export async function atRest(page: Page, maxMs = 3000) {
  return page.evaluate((ms) => window.__vis.rest(ms), maxMs);
}

export async function open(page: Page, route: VisRoute, opts: OpenOptions): Promise<Opened> {
  const api = await prepare(page, route, opts);
  closePopupWindows(page.context());
  await load(page, route);
  return { api, route, opts };
}

export type TriggerRun = {
  key: string;
  found: boolean;
  clicked: 'pointer' | 'dom' | null;
  error?: string;
  probes?: TriggerRead;
};

/** The harness's browser context: 1400 x 900 at device scale 2 (research 05), or a phone with FOS_VISUAL_PHONE (W14-04). No runtime import of @playwright/test here: the packaged run loads this file under desktop's copy. */
export const CONTEXT = { viewport: VISUAL_VIEWPORT, ...VISUAL_DEVICE, baseURL: VISUAL_BASE_URL };

/**
 * A fresh load of the route for one trigger: a new context, so nothing a
 * previous click stored (the mocks' server state, localStorage, cookies, a
 * collapsed sidebar or an open dock) leaks into the next (W03-10).
 */
export async function freshPage(browser: Browser, route: VisRoute, opts: OpenOptions): Promise<{ page: Page; api: MockApi; close: () => Promise<void> }> {
  const context = await browser.newContext(CONTEXT);
  context.setDefaultTimeout(15_000);
  context.setDefaultNavigationTimeout(30_000);
  const page = await context.newPage();
  const api = await prepare(page, route, opts);
  closePopupWindows(context);
  return { page, api, close: () => context.close() };
}

/** Load, find the trigger again, arm the DOM probes, click, wait 1.4 s, read (W03 §5.1 step 4). */
export type RunHooks = {
  poll?: boolean;
  /** After the load, before the trigger is found (a self-test plant's style tag). */
  afterLoad?: () => Promise<void>;
  /** After arming, just before the click (start a screencast). */
  before?: () => Promise<void>;
  /** After the 1.4 s wait, before the probes are read. */
  after?: () => Promise<void>;
};

export async function runTrigger(page: Page, route: VisRoute, t: Pick<Trigger, 'key'>, opts: RunHooks = {}): Promise<TriggerRun> {
  await load(page, route);
  if (opts.afterLoad) {
    await opts.afterLoad();
    await atRest(page, 1500);
  }
  const found = await findTrigger(page, t.key);
  if (!found) return { key: t.key, found: false, clicked: null };
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  // Arm only once the trigger holds still: a click on a moving trigger makes Playwright retry from other scroll
  // positions (the top bar, then the chat bar, intercept it there), and those scrolls read as a bounce (/brain's
  // coverage selects, a row still settling after the page's sections load)
  await (await page.$('[data-vis-target]'))?.waitForElementState('stable', { timeout: 2000 }).catch(() => undefined);
  await page.evaluate((poll) => window.__vis.arm({ poll }), opts.poll ?? false);
  await opts.before?.();
  let clicked: TriggerRun['clicked'] = null;
  let error: string | undefined;
  try {
    await page.locator('[data-vis-target]').click({ timeout: 2500 });
    clicked = 'pointer';
  } catch (e) {
    // covered by another element or detached mid-click: a DOM click still exercises the handler
    try {
      await page.locator('[data-vis-target]').evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: 1000 });
      clicked = 'dom';
    } catch {
      error = String((e as Error).message ?? e).split('\n')[0];
    }
  }
  await page.waitForTimeout(1400);
  await opts.after?.();
  let probes: TriggerRead | undefined;
  try {
    probes = await page.evaluate(() => window.__vis.read());
  } catch (e) {
    error ??= `read failed: ${String((e as Error).message ?? e).split('\n')[0]}`;
  }
  return { key: t.key, found, clicked, error, probes };
}

/** The module a path belongs to (its first segment): arrival on a new module visit is intended (W03-05). */
export function moduleOf(path: string): string {
  return path.split('/')[1] ?? '';
}

/** A point where the pointer rests between hovers: nothing interactive, no widget, no landmark control under it. */
export async function parkingSpot(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const reacts =
      'a, button, input, textarea, select, summary, label, [tabindex], [draggable=true], [role=button], [role=tab], [role=link], [role=menuitem], [role=switch], [role=combobox], [data-slot$=trigger], [data-slot=sidebar], [data-slot=dock], .glass-face, .glass-hero, canvas';
    const tries: [number, number][] = [];
    for (const fy of [0.03, 0.97, 0.5, 0.2, 0.8]) for (const fx of [0.5, 0.98, 0.7, 0.3, 0.9]) tries.push([Math.round(w * fx), Math.round(h * fy)]);
    for (const [x, y] of tries) {
      const el = document.elementFromPoint(x, y);
      if (!el || el === document.documentElement || el === document.body) return { x, y };
      if (!el.closest(reacts)) return { x, y };
    }
    return { x: w - 2, y: h - 2 };
  });
}
