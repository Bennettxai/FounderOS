import { expect, test } from './fixtures';
import { withBrain } from './mocks/brain';

/**
 * M07-U08 and W06-32: Ask, the first section of the Brain page (M07 §3.4,
 * unchanged in behaviour), against the brain
 * mock: type-ahead after the 150 ms debounce with in-flight requests
 * cancelled, a streamed answer with citation chips that open the preview,
 * the empty path (no model call, no model chip), and the states that turn
 * Ask off.
 */
const searches = (api: { calls: { method: string; url: URL }[] }) =>
  api.calls.filter((c) => c.method === 'GET' && c.url.pathname === '/api/v1/fos/brain/search').map((c) => c.url.searchParams.get('q'));

test.describe('live', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

  test('type-ahead waits for the 150 ms debounce and 2 characters; Enter on a hit opens it', async ({ page, api }) => {
    await page.goto('/brain/ask');
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.click();
    await box.pressSequentially('g', { delay: 10 });
    await page.waitForTimeout(400);
    expect(searches(api)).toEqual([]);
    await box.pressSequentially('rowth', { delay: 30 });
    const hits = page.getByTestId('brain-hit');
    await expect(hits.first()).toBeVisible();
    // Keystrokes 30 ms apart never reach the 150 ms debounce: one search, for the whole word.
    expect(searches(api)).toEqual(['growth']);
    expect(await hits.count()).toBeLessThanOrEqual(8);
    await expect(hits.first()).toContainText('note');
    await box.press('ArrowDown');
    await box.press('Enter');
    await expect(page.getByTestId('brain-preview')).toBeVisible();
    await expect(page.getByTestId('brain-preview-content')).toContainText('growth retainer');
    // Enter on a hit opened it; it did not ask.
    expect(api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/brain/asks')).toBe(false);
  });

  test('the answer streams with numbered chips that open the preview, sources and the model chip', async ({ page }) => {
    await page.goto('/brain/ask');
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.fill('What does the growth retainer cost?');
    await box.press('Enter');
    const answer = page.getByTestId('brain-answer-text');
    await expect(answer).toContainText('The brain says the growth retainer is covered in');
    await expect(page.getByTestId('brain-answer')).toHaveAttribute('data-status', 'done');
    const chip = answer.getByRole('button', { name: /^Source 1:/ });
    await expect(chip).toBeVisible();
    await expect(page.getByTestId('brain-trace')).toBeVisible();
    await expect(page.getByTestId('brain-sources')).toBeVisible();
    await expect(page.getByTestId('brain-ask-model')).toHaveText('stub');
    await chip.click();
    await expect(page.getByTestId('brain-preview')).toBeVisible();
    await expect(page.getByTestId('brain-preview-content')).toContainText('growth retainer');
    await page.keyboard.press('Escape');
    // The ask is in the history.
    await expect(page.getByRole('complementary', { name: 'Your asks' })).toContainText('What does the growth retainer cost?');
  });

  test('?q= asks once on arrival', async ({ page, api }) => {
    await page.goto('/brain/ask?q=onboarding%20pricing');
    await expect(page.getByTestId('brain-answer')).toHaveAttribute('data-status', 'done');
    expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/brain/asks')).toHaveLength(1);
  });
});

test.describe('cancel in flight', () => {
  test.use({ apiOptions: withBrain({ searchDelayMs: 600 }, { connections: 'live' }) });
  test('each keystroke after the debounce aborts the search still in flight', async ({ page }) => {
    const aborted: string[] = [];
    page.on('requestfailed', (r) => {
      if (r.url().includes('/api/v1/fos/brain/search')) aborted.push(new URL(r.url()).searchParams.get('q') ?? '');
    });
    await page.goto('/brain/ask');
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.click();
    // Wait for the search for "gro" to go out (the debounce has passed), not a fixed time: on a busy
    // machine the debounce fires late, and a keystroke before it cancels nothing.
    const sent = page.waitForRequest((r) => r.url().includes('/api/v1/fos/brain/search') && new URL(r.url()).searchParams.get('q') === 'gro');
    await box.pressSequentially('gro', { delay: 20 });
    await sent; // the search for "gro" is in flight (the mock holds it 600 ms)
    await box.pressSequentially('w', { delay: 20 });
    await expect(page.getByTestId('brain-hit').first()).toBeVisible({ timeout: 5000 });
    await expect.poll(() => aborted).toContain('gro');
  });
});

test.describe('empty retrieval', () => {
  test.use({ apiOptions: withBrain({ ragEmpty: true }, { connections: 'live' }) });
  test('says so, with no answer and no model chip', async ({ page }) => {
    await page.goto('/brain/ask');
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.fill('zebra migration');
    await box.press('Enter');
    await expect(page.getByTestId('brain-ask-empty')).toHaveText('Nothing in the brain matches that yet.');
    await expect(page.getByTestId('brain-answer')).toHaveAttribute('data-status', 'empty');
    await expect(page.getByTestId('brain-ask-model')).toHaveCount(0);
    await expect(page.getByTestId('brain-answer-text')).toHaveCount(0);
  });
});

test.describe('no model provider', () => {
  test.use({ apiOptions: withBrain({ noModel: true }, { connections: 'live' }), expectedHttpErrors: ['/api/v1/fos/brain/asks'] });
  test('Ask is Not set up with the llm Set up link; search still works', async ({ page }) => {
    await page.goto('/brain/ask');
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.pressSequentially('pricing', { delay: 20 });
    await expect(page.getByTestId('brain-hit').first()).toBeVisible();
    await box.press('Enter');
    const notice = page.getByTestId('brain-ask-no-model');
    await expect(notice).toContainText('Not set up');
    await expect(notice.locator('a[href$="/connections#llm"]')).toBeVisible();
  });
});

test.describe('model connection not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'live' }) });
  test('shows Not set up before anything is asked, and asks nothing', async ({ page, api }) => {
    await page.goto('/brain/ask');
    await expect(page.getByTestId('brain-ask-no-model').locator('a[href$="/connections#llm"]')).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Ask the brain' });
    await box.fill('growth');
    await box.press('Enter');
    expect(api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/brain/asks')).toBe(false);
  });
});

for (const state of ['down', 'snapshot'] as const) {
  test.describe(state, () => {
    test.use({ apiOptions: withBrain({ state }, { connections: 'live' }) });
    test(`search and Ask are off with the reason (${state})`, async ({ page, api }) => {
      await page.goto('/brain/ask');
      await expect(page.getByTestId('brain-ask').getByTestId('brain-notice')).toHaveAttribute('data-state', state);
      await expect(page.getByRole('textbox', { name: 'Ask the brain' })).toBeDisabled();
      expect(searches(api)).toEqual([]);
    });
  });
}

test.describe('not set up', () => {
  test.use({ apiOptions: withBrain({ state: 'none' }) });
  test('Not set up with the Set up link', async ({ page }) => {
    await page.goto('/brain/ask');
    await expect(page.getByTestId('brain-ask').locator('[data-testid="brain-notice"] a[href$="/connections#optimalengine"]')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Ask the brain' })).toBeDisabled();
  });
});

test.describe('the ask pill (W06-32)', () => {
  test.use({ apiOptions: withBrain({}, { connections: 'live' }) });

  test('submitting from the pill brings Ask into view and streams there: retrieval, sources, token, citations, done', async ({ page }) => {
    await page.goto('/brain');
    const pill = page.getByTestId('brain-ask-pill').getByRole('textbox', { name: 'Ask from the graph' });
    await expect(pill).toBeEnabled();
    const stream = page.waitForResponse((r) => /\/api\/v1\/fos\/brain\/asks\/[^/]+\/stream(\?|$)/.test(r.url()));
    await pill.fill('What does the growth retainer cost?');
    await pill.press('Enter');
    const body = await (await stream).text();
    const order = [...body.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]).filter((e, i, all) => e !== all[i - 1]);
    expect(order).toEqual(['retrieval', 'sources', 'token', 'citations', 'done']);
    await expect(page.getByTestId('brain-answer')).toHaveAttribute('data-status', 'done');
    await expect(page.getByTestId('brain-section-ask')).toBeInViewport();
    await expect(page.getByTestId('brain-answer-text')).toContainText('growth retainer');
    // The pill clears; the question is the Ask section's now.
    await expect(pill).toHaveValue('');
  });

  test("the pill types the focused department's suggestions, then rests", async ({ page }) => {
    await page.goto('/brain');
    const wrap = page.getByTestId('brain-ask-pill');
    await expect(wrap).toHaveAttribute('data-typing', 'true', { timeout: 8000 });
    await expect(wrap).toHaveAttribute('data-typing', 'false', { timeout: 8000 });
    await expect(wrap.getByRole('textbox')).toHaveAttribute('placeholder', 'Ask what the brain knows');
  });
});

test.describe('the ask pill without a model (W06-32)', () => {
  test.use({ apiOptions: withBrain({ state: 'live' }) });
  test('shows Not set up with a Set up link to /connections#llm', async ({ page, api }) => {
    await page.goto('/brain');
    const pill = page.getByTestId('brain-ask-pill').getByRole('textbox', { name: 'Ask from the graph' });
    await pill.fill('growth');
    await pill.press('Enter');
    const notice = page.getByTestId('brain-ask-no-model');
    await expect(notice).toContainText('Not set up');
    await expect(notice.locator('a[href$="/connections#llm"]')).toBeVisible();
    expect(api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/brain/asks')).toBe(false);
  });
});
