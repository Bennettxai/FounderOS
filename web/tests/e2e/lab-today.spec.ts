import { expect, test } from './fixtures';
import { LAB_API, LAB_IDS, labOptions } from './lab-helpers';

/**
 * M03-U02 and W10-02 to W10-14: Today, redesigned. The signature row (the
 * hero pair, the creator network, the breakouts chart), the setup bar, the
 * Brief and Ask band, Your posts, Launch radar, Next to make, Pipeline and
 * Ledger. Fixture `full` still prints 1.4x and +18%; `thin` says "not enough
 * yet" with no delta; the period rides the URL to the API.
 */
test.describe('full world', () => {
  test.use({ apiOptions: labOptions() });

  test('hero numbers, gates, pager', async ({ page, api }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('hero-a-text')).toHaveText('1.4x');
    await expect(page.getByTestId('hero-a-delta')).toHaveText('+18%');
    await expect(page.getByTestId('hero-b-text')).toHaveText('6');
    await expect(page.getByTestId('hero-b-delta')).toHaveText('-2');
    // The two clouds (last period, this period) and the figure's n.
    const clouds = page.getByTestId('hero-a-clouds');
    await expect(clouds.locator('[data-slot="dot-cloud"]')).toHaveCount(2);
    await expect(clouds).toContainText('n 7');
    // The pager replaces 2.0's platform chips: All platforms, instagram, tiktok, around again.
    const pager = page.getByTestId('platform-pager');
    await expect(pager.getByTestId('platform-label')).toHaveText('All platforms');
    await pager.getByRole('button', { name: 'Next platform' }).click();
    await expect(page).toHaveURL(/\/lab\?platform=instagram$/);
    await expect(pager.getByTestId('platform-label')).toHaveText('instagram');
    await expect.poll(() => api.calls.some((c) => c.url.pathname === `${LAB_API}/pages/today` && c.url.searchParams.get('platform') === 'instagram')).toBe(true);
    await pager.getByRole('button', { name: 'Next platform' }).click();
    await expect(pager.getByTestId('platform-label')).toHaveText('tiktok');
    await pager.getByRole('button', { name: 'Next platform' }).click();
    await expect(page).toHaveURL(/\/lab$/);
    await expect(pager.getByTestId('platform-label')).toHaveText('All platforms');
    await pager.getByRole('button', { name: 'Previous platform' }).click();
    await expect(pager.getByTestId('platform-label')).toHaveText('tiktok');
  });

  test('Make this opens the event; the Window card folded into the Breakouts caption', async ({ page }) => {
    await page.goto('/lab');
    const card = page.getByTestId('chart-card');
    await expect(card.getByTestId('window-link')).toHaveText('Claude Code skills, closes in 13 days. Recommended: Real examples. No tracked creator has used it yet.');
    await expect(page.getByTestId('window-card')).toHaveCount(0);
    await card.getByTestId('make-this').click();
    await expect(page).toHaveURL(new RegExp(`event=${LAB_IDS.event2}`));
    await expect(page.getByTestId('sheet-event')).toBeVisible();
  });

  test('brief lines, ask inline, period', async ({ page, api }) => {
    await page.goto('/lab');
    const band = page.getByTestId('brief');
    await expect(band.getByTestId('brief-lead')).toHaveText('Gemini 4 opened a window 30 hours ago; 2 tracked creators covered it, first looks broke out.');
    await expect(band.getByTestId('brief-line')).toHaveCount(2);
    await expect(band.getByTestId('brief-cited')).toContainText('creator5: 6.2x');
    // The network's caption links to the brief band.
    await expect(page.getByTestId('network-brief')).toHaveAttribute('href', '#lab-brief');
    // Ask the Lab inline: the deterministic, cited answer.
    await band.getByTestId('band-ask').click();
    const ask = band.getByTestId('ask-inline');
    await ask.getByRole('textbox', { name: 'Ask the Lab' }).fill('What broke out this week?');
    await ask.getByRole('textbox', { name: 'Ask the Lab' }).press('Enter');
    await expect(ask.getByTestId('ask-answer')).toBeVisible();
    await expect(ask.getByTestId('ask-cited').first()).toBeVisible();
    await expect.poll(() => api.calls.some((c) => c.url.pathname === `${LAB_API}/ask` && c.url.searchParams.get('q') === 'What broke out this week?')).toBe(true);
    // The period sits at the band's right and rides the URL to the API.
    await band.getByText('7 days', { exact: true }).click();
    await expect(page).toHaveURL(/\/lab\?days=7$/);
    await expect.poll(() => api.calls.some((c) => c.url.pathname === `${LAB_API}/pages/today` && c.url.searchParams.get('period') === '7')).toBe(true);
  });

  test('your posts tiles and show all', async ({ page }) => {
    await page.goto('/lab');
    const posts = page.getByTestId('your-posts');
    await expect(posts.getByTestId('post-tile')).toHaveCount(8);
    const cols = await posts.getByTestId('post-tile').evaluateAll((els) => new Set(els.slice(0, 4).map((e) => Math.round(e.getBoundingClientRect().y))).size);
    expect(cols, 'the first four tiles share a row').toBe(1);
    await expect(posts.getByTestId('post-tile').first().getByTestId('post-ratio')).toHaveText('0.6x');
    await expect(posts.getByTestId('post-tile').first()).toContainText('judged at 24h');
    await posts.getByTestId('show-all-posts').click();
    await expect(page).toHaveURL(/\/lab\/breakouts\?mine=1$/);
    await expect(page.getByTestId('lab-breakouts')).toBeVisible();
  });

  test('launch radar cards: 190 px, class chip, closes in, the window progress', async ({ page }) => {
    await page.goto('/lab');
    const row = page.getByTestId('launch-row');
    const cards = row.getByTestId('launch-card');
    await expect(cards).toHaveCount(2);
    expect(Math.round((await cards.first().boundingBox())!.width)).toBe(190);
    await expect(cards.first()).toContainText('Adopted');
    await expect(cards.first()).toContainText('closes in 13 days');
    await expect(cards.first().locator('[data-slot="timeline-strip"], [role="img"], svg').first()).toBeAttached();
    await cards.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`event=${LAB_IDS.event1}`));
  });

  test('pipeline and ledger card', async ({ page }) => {
    await page.goto('/lab');
    const pipe = page.getByTestId('pipeline');
    const ledger = page.getByTestId('ledger-card');
    for (const s of ['Sources', 'Posts read', 'Analysed', 'Measured', 'Judged']) await expect(pipe.getByText(s, { exact: true })).toBeVisible();
    await expect(ledger).toContainText('Predictions this month');
    await expect(ledger.getByTestId('ledger-pairwise')).toContainText('67%');
    await expect(ledger.getByTestId('ledger-pairwise')).toContainText('n 9');
    await expect(ledger.getByTestId('ledger-note')).toHaveText('at chance until n 20');
    // 1 : 1.
    const a = (await pipe.boundingBox())!;
    const b = (await ledger.boundingBox())!;
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(2);
    await expect(page.getByTestId('setup-bar')).toHaveCount(0);
  });
});

test.describe('send to studio', () => {
  test.use({ apiOptions: labOptions({ studio: true }) });
  test('next to make, send to studio state', async ({ page }) => {
    await page.goto('/lab');
    const first = page.getByTestId('next-row').first();
    await expect(first).toContainText('Gemini 4 vs Claude for real client work');
    await expect(first).toContainText('window open, closes in 42 hours');
    await expect(first).toContainText('grounded in 2');
    await expect(first.getByTestId('next-studio')).toHaveText('Not sent');
    await expect(page.getByTestId('next-row').nth(1).getByRole('button', { name: 'Open script' })).toBeVisible();
    // Send it from Ideas, then Today shows Sent with a link to the Studio idea.
    await page.goto(`/lab/ideas?idea=${LAB_IDS.idea1}`);
    await page.getByTestId('idea-detail').getByTestId('send-to-studio').click();
    await expect(page.getByTestId('idea-detail').getByTestId('sent-to-studio')).toBeVisible();
    await page.goto('/lab');
    const sent = page.getByTestId('next-row').first().getByTestId('next-studio');
    await expect(sent).toHaveText('Sent to Studio');
    await expect(sent).toHaveAttribute('href', /^\/studio\/calendar\?idea=/);
    // Write script goes to the idea.
    await page.getByTestId('next-row').first().getByRole('button', { name: 'Write script' }).click();
    await expect(page).toHaveURL(new RegExp(`/lab/ideas\\?idea=${LAB_IDS.idea1}`));
  });
});

test.describe('studio switched off', () => {
  test.use({ apiOptions: labOptions({ studioOff: true }) });
  test('next to make says Studio switched off', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('next-row').first().getByTestId('next-studio')).toHaveText('Studio switched off');
  });
});

test.describe('quiet world', () => {
  test.use({ apiOptions: labOptions({ world: 'quiet' }) });
  test('launch radar row present when empty', async ({ page }) => {
    await page.goto('/lab');
    const row = page.getByTestId('launch-row');
    await expect(row).toBeVisible();
    await expect(row.getByTestId('no-launches')).toHaveText('No launch windows open.');
    await expect(row.getByTestId('launch-card')).toHaveCount(0);
  });

  test('Make this: no window, no button', async ({ page }) => {
    await page.goto('/lab');
    const card = page.getByTestId('chart-card');
    await expect(card.getByTestId('no-window')).toHaveText('No launch window is open.');
    await expect(card.getByTestId('make-this')).toHaveCount(0);
  });
});

test.describe('fresh world', () => {
  test.use({ apiOptions: labOptions({ world: 'fresh' }) });
  test('setup bar until done: n of the checklist, a progress bar, and Open the checklist', async ({ page }) => {
    await page.goto('/lab');
    const bar = page.getByTestId('setup-bar');
    await expect(bar).toContainText('Setup: 2 of 5 done');
    await expect(bar.getByRole('progressbar')).toBeVisible();
    await bar.getByTestId('open-checklist').click();
    await expect(page).toHaveURL(/setup=checklist/);
    await expect(page.getByTestId('sheet-setup')).toBeVisible();
  });
});

test.describe('thin world', () => {
  test.use({ apiOptions: labOptions({ world: 'thin' }) });

  test('Today says not enough yet and shows no delta', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('hero-a-text')).toHaveText('not enough yet');
    await expect(page.getByTestId('hero-a-delta')).toHaveCount(0);
  });
});
