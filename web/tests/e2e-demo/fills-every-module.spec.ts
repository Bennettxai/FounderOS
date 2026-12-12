import { expect, test, type Page } from '@playwright/test';
import { CONTROL, MODULE_ROUTES, open } from './helpers';

// W12-24: every module renders ready and full: no empty state, no Set up
// link, no Not configured badge.
//
// Master §12 CR28 (2026-11-25): Home is one of the routes, and the media
// pack's Home tour still showed "Cloud credits: Not configured · Set up" and
// an open "Backups are running" setup step. This passed because (1) the
// suite's install had a MIOSA key (the SEC-10 canary), and Usage asked the
// install, not the demo scope, whether credits were set up, so the bug only
// showed on an install without that key; (2) the Set up check matched only
// `/connections#slug`, and the setup checklist's links carry a return path
// (`/connections?return=%2F#slug`); (3) nothing looked at the checklist's
// manual steps. Now the runner also runs this file on an install with no
// service keys (run-egress-suite.mjs, the bare pass), every link or button
// named Set up counts, and Home's checklist may not ask for backups (nor,
// since the same day, for the stored encryption key or the OAuth apps: the
// world has done both; "A second person joined" stays open, W12 §9 Q4).
test.skip(CONTROL, 'the control run uses a blank real workspace');

/** Every Set up link in main: by href (with or without a return path) and by name. */
async function setUpLinks(page: Page): Promise<string[]> {
  const main = page.locator('main');
  const byHref = main.locator('a[href^="/connections#"], a[href^="/connections?"][href*="#"]');
  const byName = main.getByRole('link', { name: /(^|·\s*)set up\b/i }).or(main.getByRole('button', { name: /^set up\b/i }));
  const out = new Set<string>();
  for (const l of [byHref, byName]) {
    for (const s of await l.evaluateAll((els) => els.map((e) => `${(e.textContent ?? '').replace(/\s+/g, ' ').trim()} -> ${e.getAttribute('href') ?? '(button)'}`))) out.add(s);
  }
  return [...out];
}

for (const r of MODULE_ROUTES) {
  test(`${r.title} (${r.path}) is filled`, async ({ page }) => {
    await open(page, r.path);
    const main = page.locator('main');
    await expect(main).toBeVisible();
    const empty = page.locator('main [data-slot="empty"]');
    await expect(empty, `an empty state: ${(await empty.allInnerTexts()).join(' | ').replace(/\s+/g, ' ')}`).toHaveCount(0);
    expect(await setUpLinks(page), 'Set up links').toEqual([]);
    await expect(main).not.toContainText(/not configured|not set up/i);
    const text = (await main.innerText()).replace(/\s+/g, ' ');
    expect(text.length, 'the module shows real content').toBeGreaterThan(60);
  });
}

test('Home: the spend card reads the world credits, and the setup checklist never asks for what the world has done', async ({ page }) => {
  await open(page, '/');
  const main = page.locator('main');
  const spend = main.locator('[data-section="spend"]');
  await expect(spend, 'the spend card').toBeVisible({ timeout: 30_000 });
  await expect(spend).toHaveAttribute('data-state', /^(ready|empty)$/);
  // The credits stat shows a number of credits, not a dash with Not configured.
  await expect(spend.getByText('Cloud credits')).toBeVisible();
  await expect(spend).toContainText(/\d[\d,]*\s*credits/);
  await expect(spend).not.toContainText(/not configured/i);
  // The usage card's month strip: Compute has a figure, not Not configured.
  const compute = main.getByTestId('home-usage-strip').locator('[data-strip="compute"]');
  await expect(compute, 'the usage card strip').toBeVisible({ timeout: 30_000 });
  await expect(compute).toContainText(/\d[\d,]*\s*credits/);
  await expect(compute).not.toContainText(/not configured|set up/i);
  // The world's backups are running: no open backup step, Mark done or Set up.
  await expect(main.getByRole('button', { name: /backup/i }), 'a backup setup button').toHaveCount(0);
  await expect(main.getByRole('link', { name: /backup/i }), 'a backup setup link').toHaveCount(0);
  await expect(main, 'the open backup step').not.toContainText(/are backed up/i);
  // The world's stored encryption key and its OAuth apps (CR28,
  // 2026-11-25): neither is an open step, with its detail line or a Mark done.
  for (const [what, detail] of [
    ['encryption key', /is stored somewhere safe/i],
    ['OAuth apps', /oauth apps exist for the providers/i],
  ] as const) {
    await expect(main, `the open ${what} step`).not.toContainText(detail);
  }
  await expect(main.getByRole('button', { name: /encryption key|oauth/i }), 'a Mark done on a step the world has done').toHaveCount(0);
});

test('Settings, Setup: three steps the world has done, and a second person still to invite', async ({ page }) => {
  // W12 §9 Q4: no people besides the owner, so "A second person joined"
  // stays open, as for a solo founder. Its action is People (an invite),
  // never a Set up link or a not-set-up line.
  await open(page, '/settings/setup');
  const main = page.locator('main');
  for (const id of ['manual.backup', 'manual.recovery', 'manual.oauth_apps']) {
    await expect(main.locator(`[data-step="${id}"]`), id).toHaveAttribute('data-status', 'marked', { timeout: 30_000 });
  }
  const second = main.locator('[data-step="team.second_member"]');
  await expect(second).toHaveAttribute('data-status', 'open');
  // The kit Button drawn as a router link: an <a> to People, labelled Open.
  await expect(second.locator('a[href="/settings/people"]'), 'its People link').toHaveText('Open');
  await expect(second).not.toContainText(/set up|not configured/i);
  await expect(second.locator('a[href^="/connections"]'), 'a Set up link').toHaveCount(0);
});
