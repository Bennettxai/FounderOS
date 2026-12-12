import type { Locator, Page } from '@playwright/test';
import { ROUTES, expect, test, waitForScreen } from './fixtures';
import { CATALOGUE, CONNECTABLE_SLUGS } from '../../src/api/catalog.gen';
import { API_URL, CONNECTION_SLUGS } from './mock-api';
import { SETTINGS_HONESTY_CASES } from './settings-honesty';
import { COMPUTE_HONESTY_CASES } from './compute-honesty';
import { USAGE_HONESTY_CASES } from './usage-honesty';
import { BRAIN_HONESTY_CASES, BRAIN_HONESTY_PATHS } from './brain-honesty';
import { AGENTS_HONESTY_CASES } from './agents-honesty';
import { FUNNEL_HONESTY_CASES, FUNNEL_HONESTY_PATHS } from './funnel-honesty';
import { STUDIO_HONESTY_CASES, STUDIO_HONESTY_PATHS } from './studio-honesty';
import { HOME_HONESTY_CASES, HOME_HONESTY_PATHS } from './home-honesty';
import { LAB_HONESTY_CASES, LAB_HONESTY_PATHS } from './lab-honesty';
import { SKILLS_HONESTY_CASES, SKILLS_HONESTY_PATHS } from './skills-honesty';
import { BLUEPRINT_HONESTY_CASES, BLUEPRINT_HONESTY_PATHS } from './blueprint-honesty';
import { LAYOUT_KEPT, digitsIn, settledKeptProblems } from './layout-kept';
import { CANVAS_HONESTY_CASES, CANVAS_HONESTY_OPTIONS } from './canvas/honesty';

/**
 * The honesty runner (SPEC §6.7). Every route renders with every connection
 * forced to `not_set_up`, and:
 * - each view that depends on a connection shows "Not set up" or "Not configured"
 *   plus a Set up link to /connections#<slug>;
 * - no number renders where its source is missing.
 *
 * Each module adds its views to HONESTY_CASES as it lands: `sources` lists the
 * connection slugs the route reads, `numberFree` the regions whose numbers come
 * only from those sources. In P1 every module route is still a placeholder: no
 * sources, and the whole of <main> must be number-free. <main> holds the app
 * frame's top bar too (workspace, breadcrumb, Fakes on, the bell), so the frame
 * is checked on every route: with the system report and module switches not
 * landed (404) and the unread count unknown, it shows no number.
 */
type HonestyCase = {
  path: string;
  sources: (typeof CONNECTION_SLUGS)[number][];
  /** Selector for regions that must hold no digits while their sources are missing. */
  numberFree: string;
  /** Rendered signed out (the auth screens). */
  signedOut?: boolean;
  /** What shows once the screen is ready. Default: the module page frame. */
  ready?: string;
};

const HONESTY_CASES: HonestyCase[] = [
  ...ROUTES.filter((r) => r.path !== '/settings' && r.path !== '/connections' && r.path !== '/chat' && r.path !== '/compute' && r.path !== '/usage' && r.path !== '/agents' && !BRAIN_HONESTY_PATHS.includes(r.path) && !FUNNEL_HONESTY_PATHS.includes(r.path) && !STUDIO_HONESTY_PATHS.includes(r.path) && !HOME_HONESTY_PATHS.includes(r.path) && !BLUEPRINT_HONESTY_PATHS.includes(r.path) && !LAB_HONESTY_PATHS.includes(r.path) && !SKILLS_HONESTY_PATHS.includes(r.path)).map((r) => ({ path: r.path, sources: [], numberFree: 'main' })),
  // M05: the roster, the team thread and the dock need a model key (agents-honesty.ts).
  ...AGENTS_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  // M10: the board's numbers are the summary's own; no region of it depends on a connection.
  { path: '/connections', sources: [], numberFree: '[data-depends]', ready: '[data-section="core"]' },
  ...SETTINGS_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...COMPUTE_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...USAGE_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...BRAIN_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...FUNNEL_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...STUDIO_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...SKILLS_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  ...BLUEPRINT_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  // M01 Home: cloud computers and credits (miosa), the next invoice (stripe), the agent and edit actions (llm).
  ...HOME_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  // M03 Content Lab: the service (contentlab) and the Apify key it reads posts through (lab-honesty.ts).
  ...LAB_HONESTY_CASES.map((c) => ({ ...c, sources: [...c.sources] })),
  { path: '/login', sources: [], numberFree: 'main', signedOut: true, ready: 'main form' },
  { path: '/register', sources: [], numberFree: 'main', signedOut: true, ready: 'main form' },
];

test.use({ apiOptions: { connections: 'not_set_up', unread: null }, expectedHttpErrors: ['/api/v1/notifications/unread-count'] });

async function expectNotConfigured(page: Page, slug: string) {
  const link = page.locator(`a[href$="/connections#${slug}"], a[href*="/connections?"][href$="#${slug}"]`).first();
  await expect(link, `Set up link for ${slug}`).toBeVisible();
  await expect(page.getByText(/Not set up|Not configured/).filter({ visible: true }).first(), `Not set up state for ${slug}`).toBeVisible();
}

async function expectNoNumbers(region: Locator) {
  expect(await digitsIn(region), 'a number rendered without its source').toEqual([]);
}

test('the mock really forces every connection to not_set_up', async ({ page }) => {
  await page.goto('/');
  await waitForScreen(page);
  const body = await page.evaluate(async (url) => (await fetch(url, { credentials: 'include' })).json(), `${API_URL}/api/v1/fos/connections`);
  expect(body.items).toHaveLength(CATALOGUE.length);
  expect(new Set(body.items.map((i: { state: string }) => i.state))).toEqual(new Set(['not_set_up']));
  expect(body.summary.not_set_up).toBe(CATALOGUE.length);
  expect(body.summary.connectable).toBe(CONNECTION_SLUGS.length);
});

// §9.4: /connections shows every connectable entry as Not set up and no entry as Live.
test('/connections shows every connectable entry Not set up and none Live', async ({ page }) => {
  await page.goto('/connections');
  await expect(page.locator('[data-section="core"]')).toBeVisible();
  for (const slug of CONNECTABLE_SLUGS) {
    const card = page.locator(`[id="${slug}"]`);
    await expect(card, slug).toHaveAttribute('data-state', 'not_set_up');
    await expect(card.getByText('Not set up', { exact: true }), slug).toBeVisible();
  }
  await expect(page.locator('main [data-state="live"]')).toHaveCount(0);
  await expect(page.locator('main [data-slot="badge"]', { hasText: /^Live$/ })).toHaveCount(0);
});

async function expectHonest(page: Page, c: HonestyCase) {
  await page.goto(c.path);
  if (c.ready) await expect(page.locator(c.ready).first()).toBeVisible();
  else await waitForScreen(page);
  await expect(page).toHaveURL(new RegExp(`${c.path.replace(/[/]/g, '\\/')}$`));
  for (const slug of c.sources) await expectNotConfigured(page, slug);
  await expectNoNumbers(page.locator(c.numberFree));
}

for (const c of HONESTY_CASES.filter((h) => !h.signedOut)) {
  test(`${c.path} is honest with every connection Not set up`, async ({ page }) => expectHonest(page, c));
}

// 2.2 C-41: /work with the canvas fixture (canvas/honesty.ts): its MIOSA windows say Not configured.
test.describe('the canvas', () => {
  test.use({ apiOptions: CANVAS_HONESTY_OPTIONS });
  for (const c of CANVAS_HONESTY_CASES) {
    test(`${c.path} with the canvas fixture is honest with every connection Not set up`, async ({ page }) => expectHonest(page, { ...c, sources: [...c.sources] }));
  }
});

test.describe('signed out', () => {
  test.use({ apiOptions: { connections: 'not_set_up', signedIn: false } });
  for (const c of HONESTY_CASES.filter((h) => h.signedOut)) {
    test(`${c.path} is honest with every connection Not set up`, async ({ page }) => expectHonest(page, c));
  }
});

// W11-24: a planted dot-digit 0 (DotNumber's own markup: SVG dots named in
// aria-label, no text) inside a number-free region must fail the check.
test('aria labels in number-free regions: a planted dot-digit 0 fails the check', async ({ page }) => {
  await page.goto('/funnel/lead-magnets');
  await waitForScreen(page);
  await page.evaluate(() => {
    const host = document.createElement('div');
    host.setAttribute('data-planted', 'w11-24');
    host.setAttribute('data-depends', 'attio');
    host.innerHTML =
      '<span data-slot="dot-number" role="img" aria-label="New leads: 0" class="inline-flex"><svg width="10" height="14" aria-hidden="true"><circle cx="2" cy="2" r="2"></circle></svg></span>';
    document.querySelector('main')!.appendChild(host);
  });
  const planted = page.locator('[data-planted="w11-24"]');
  expect(await planted.innerText(), 'the dot digit has no text for innerText to see').toBe('');
  expect(await digitsIn(planted)).toEqual(['img: New leads: 0']);
  await planted.evaluate((el) => el.remove());
  expect(await digitsIn(page.locator('main [data-depends]'))).toEqual([]);
});

/**
 * W11-21 (W11 §5.2): the layout-kept assertion. Each route in the registry
 * renders twice, once with every connection not set up and once with
 * `data: 'empty'`, and keeps its layout: every region present and visible (at
 * least 48 × 48 px, a thin bar at least 16 px tall), in the registry's DOM
 * order, no empty or unconfigured block over half of main, and (not set up)
 * each region that depends on a source holds its own Set up link. A pending
 * route runs the "no single block" rule only.
 */

for (const mode of ['not_set_up', 'empty'] as const) {
  test.describe(`layout kept (${mode === 'empty' ? 'empty data' : 'not set up'})`, () => {
    test.use({
      apiOptions: mode === 'empty' ? { data: 'empty', unread: null } : { connections: 'not_set_up', unread: null },
      expectedHttpErrors: ['/api/v1/notifications/unread-count'],
    });
    for (const [path, entry] of Object.entries(LAYOUT_KEPT)) {
      test(`layout kept: ${path} (${mode})`, async ({ page }) => {
        await page.goto(path);
        await waitForScreen(page, 15_000);
        const problems = await settledKeptProblems(page, entry, mode);
        expect(problems, `${path} (${entry.owner}${entry.status === 'pending' ? `, pending: ${entry.pending}` : ''})`).toEqual([]);
      });
    }
  });
}
