import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { LAB_API, LAB_NO_APIFY, labOptions } from './lab-helpers';

/**
 * M03-U01 and W10-01: the Lab frame in the kit's look. One title row:
 * "Content Lab", the pill nav (Today, Radar {open windows}, Breakouts,
 * Playbook, Ideas {open ideas}, Ledger {graded this month}, counts only when a
 * source gives them), Synced, the Ask the Lab pill (`/` focuses it) and the
 * setup menu; a second row with the actions and the Sample, Fakes on and Dry
 * chips. The mode banners, the run dialog (the estimate, one confirm, one run)
 * and run progress that survives a route change keep 2.0's behaviour.
 */
const BANNERS = [
  ['degraded', 'degraded', 'Gemini is failing'],
  ['fresh', 'empty', 'Add your accounts to start'],
  ['thin', 'thin', 'Thin data'],
] as const;

for (const [world, mode, text] of BANNERS) {
  test.describe(`world ${world}`, () => {
    test.use({ apiOptions: labOptions({ world }) });
    test(`shows the ${mode} banner`, async ({ page }) => {
      await page.goto('/lab');
      const banner = page.getByTestId('lab-banner');
      await expect(banner).toHaveAttribute('data-mode', mode);
      await expect(banner).toContainText(text);
      if (mode === 'degraded') await expect(banner.locator('a[href$="#contentlab"]')).toBeVisible();
    });
  });
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Content Lab' });

test.describe('ready', () => {
  test.use({ apiOptions: labOptions({ runPolls: 1 }) });

  test('one title row: the title, the pill nav with its counts, Synced, the Ask pill and the setup menu; then the actions row', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('lab-today')).toBeVisible();
    const title = page.getByTestId('lab-title-row');
    const h1 = title.getByRole('heading', { level: 1, name: 'Content Lab' });
    await expect(h1).toBeVisible();
    expect(await h1.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight])).toEqual(['22px', '600']);
    await expect(nav(page).getByRole('link')).toHaveText([/^Today$/, /^Radar\s*2$/, /^Breakouts$/, /^Playbook$/, /^Ideas\s*5$/, /^Ledger$/]);
    // Graded this month is 0 in the fixture: no count rather than a 0 badge.
    await expect(page.getByTestId('ledger-badge')).toHaveCount(0);
    await expect(page.getByTestId('radar-badge')).toHaveText('2');
    await expect(page.getByTestId('ideas-badge')).toHaveText('5');
    await expect(title.getByTestId('lab-synced')).toHaveText('Synced 2h ago');
    await expect(title.getByTestId('lab-ask')).toBeVisible();
    await expect(title.getByTestId('lab-setup')).toBeVisible();
    const row = page.getByTestId('lab-actions-row');
    for (const name of ['Add source', 'New idea', 'Log a test', 'Run now']) await expect(row.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(row.getByTestId('toolbar-more')).toBeVisible();
    // The actions row sits under the title row.
    const tb = (await title.boundingBox())!;
    const rb = (await row.boundingBox())!;
    expect(rb.y).toBeGreaterThanOrEqual(tb.y + tb.height - 1);
    await expect(page.getByTestId('lab-banner')).toHaveCount(0);
  });

  test('six pills, each its own route, the current one marked; a pill keeps only the sample flag', async ({ page }) => {
    await page.goto('/lab?days=7');
    for (const [name, path] of [['Radar', '/lab/radar'], ['Breakouts', '/lab/breakouts'], ['Playbook', '/lab/playbook'], ['Ideas', '/lab/ideas'], ['Ledger', '/lab/ledger'], ['Today', '/lab']] as const) {
      await nav(page).getByRole('link', { name: new RegExp(`^${name}`) }).click();
      await expect(page).toHaveURL(new RegExp(`${path.replace(/\//g, '\\/')}$`));
      await expect(nav(page).getByRole('link', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-current', 'page');
    }
  });

  test('`/` focuses the Ask the Lab pill and Enter opens the ask sheet; the setup menu opens each setup sheet', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('lab-today')).toBeVisible();
    await page.locator('body').press('/');
    await expect(page.getByTestId('lab-ask')).toBeFocused();
    await page.keyboard.type('What broke out this week?');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/ask=What/);
    await expect(page.getByTestId('sheet-ask')).toBeVisible();
    await page.goto('/lab');
    await page.getByTestId('lab-setup').click();
    await page.getByTestId('lab-setup-schedule').click();
    await expect(page).toHaveURL(/setup=schedule/);
    await expect(page.getByTestId('sheet-setup')).toBeVisible();
  });

  test('Run now shows the estimate; one confirm starts one run, and its progress survives a route change', async ({ page, api }) => {
    await page.goto('/lab');
    await page.getByTestId('run-now').click();
    const dialog = page.getByTestId('run-dialog');
    await expect(dialog.getByTestId('run-statement')).toHaveText('This run reads about 120 posts for $0.12 to $0.30.');
    await dialog.getByTestId('run-confirm').click();
    await expect(dialog).toBeHidden();
    const progress = page.getByTestId('run-progress');
    await expect(progress).toBeVisible();
    await expect(page.getByTestId('run-now')).toHaveCount(0);
    await nav(page).getByRole('link', { name: /^Radar/ }).click();
    await expect(page).toHaveURL(/\/lab\/radar$/);
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
    const starts = api.calls.filter((c) => c.method === 'POST' && c.url.pathname === `${LAB_API}/runs`);
    expect(starts).toHaveLength(1);
    expect((starts[0].body as { confirm?: boolean }).confirm).toBe(true);
    expect(starts[0].headers['idempotency-key']).toBeTruthy();
  });
});

test.describe('a run already going', () => {
  test.use({ apiOptions: labOptions({ world: 'running' }) });
  test('shows its progress from the frame, with Stop in place of Run now', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('run-progress')).toBeVisible();
    await expect(page.getByTestId('run-stop')).toBeVisible();
    await expect(page.getByTestId('run-now')).toHaveCount(0);
  });
});

test.describe('no Apify key', () => {
  test.use({ apiOptions: labOptions({}, LAB_NO_APIFY) });
  test('every route keeps its regions; the frame names the missing key once with its Set up link, and Run now is off', async ({ page }) => {
    for (const [path, root] of [['/lab', 'lab-today'], ['/lab/breakouts', 'lab-breakouts'], ['/lab/ideas', 'lab-ideas']] as const) {
      await page.goto(path);
      const banner = page.getByTestId('lab-not-configured');
      await expect(banner).toContainText('Content Lab needs an Apify key');
      await expect(banner.getByText('Not configured')).toBeVisible();
      await expect(banner.locator('a[href$="#apify"]')).toBeVisible();
      await expect(page.getByTestId(root)).toBeVisible();
      await expect(page.getByTestId('lab-section-nc').first()).toBeVisible();
      await expect(page.getByTestId('run-now')).toBeDisabled();
    }
  });
});

test.describe('sample', () => {
  test('?sample=1 shows the badged sample world with every write off, without any key', async ({ page }) => {
    await page.goto('/lab?sample=1');
    await expect(page.getByTestId('lab-today')).toBeVisible();
    await expect(page.getByTestId('lab-chips').getByText('Sample')).toBeVisible();
    await expect(page.getByTestId('hero-a-text')).toHaveText('1.4x');
    await expect(page.getByTestId('run-now')).toBeDisabled();
    await nav(page).getByRole('link', { name: /^Ideas/ }).click();
    await expect(page).toHaveURL(/\/lab\/ideas\?sample=1$/);
    await expect(page.getByTestId('generate')).toBeDisabled();
  });
});

test.describe('fakes and dry', () => {
  test.use({ apiOptions: labOptions({ fakes: true, dry: true }) });
  test('Fakes on and Dry sit at the right of the actions row', async ({ page }) => {
    await page.goto('/lab');
    const chips = page.getByTestId('lab-chips');
    await expect(chips.getByTestId('lab-fakes')).toHaveText('Fakes on');
    await expect(chips.getByTestId('lab-dry')).toHaveText('Dry');
    const run = (await page.getByTestId('run-now').boundingBox())!;
    const fakes = (await chips.getByTestId('lab-fakes').boundingBox())!;
    expect(fakes.x).toBeGreaterThan(run.x + run.width);
  });
});
