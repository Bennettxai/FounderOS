import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U08, posting: the post run's approval is the review step (the exact
 * payload, decided in the dialog by the person who started it), then
 * Uploading, Posting, Verifying, Posted with links. With the Zernio fake
 * failing once, Retry posts exactly once.
 */
test.describe('a clean post', () => {
  test.use({ apiOptions: studioLibrary() });
  test('review shows the payload; Approve posts and links the post', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/videos/e-ready');
    await page.getByTestId('watch-post').click();
    const d = page.getByTestId('post-dialog');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Launch day is here');
    await d.getByRole('textbox', { name: 'Keyword (optional)' }).fill('LAUNCH');
    await d.getByText(/^Facebook/).click();
    await d.getByTestId('post-submit').click();
    const review = d.getByTestId('post-review');
    await expect(review).toContainText('"caption": "Launch day is here"');
    await expect(review).toContainText('"instagram": "@ada.builds"');
    expect(calls.find((c) => c.path === '/api/v1/fos/studio/edits/e-ready/post-runs')?.body).toMatchObject({ caption: 'Launch day is here', keyword: 'LAUNCH', platforms: ['instagram', 'facebook'], when_mode: 'now', confirm: true });
    await review.getByRole('button', { name: 'Approve and post' }).click();
    const bar = page.getByTestId('post-run-bar');
    await expect(bar).toHaveAttribute('data-status', 'posted');
    await expect(bar.getByTestId('post-links').getByRole('link', { name: 'Instagram post' })).toHaveAttribute('href', 'https://instagram.com/p/launch');
    await expect(bar.getByTestId('post-step-verify')).toHaveAttribute('data-state', 'done');
  });
});

test.describe('when Zernio fails once', () => {
  test.use({ apiOptions: studioLibrary({ postError: true }) });
  test('the bar shows the error at Posting; Retry posts once', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/videos/e-ready');
    await page.getByTestId('watch-post').click();
    const d = page.getByTestId('post-dialog');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Launch day is here');
    await d.getByTestId('post-submit').click();
    await d.getByTestId('post-review').getByRole('button', { name: 'Approve and post' }).click();
    const bar = page.getByTestId('post-run-bar');
    await expect(bar).toHaveAttribute('data-status', 'failed');
    await expect(bar).toContainText('Zernio answered 502');
    await expect(bar.getByTestId('post-step-post')).toHaveAttribute('data-state', 'failed');
    await bar.getByTestId('post-retry').click();
    await expect(bar).toHaveAttribute('data-status', 'posted');
    expect(calls.filter((c) => /\/post-runs\/[^/]+\/retry$/.test(c.path))).toHaveLength(1);
    await page.reload();
    await expect(page.getByTestId('watch-posts')).toContainText('instagram · main');
    await expect(page.getByTestId('watch-posts').locator('[data-slot="item"]')).toHaveCount(1);
  });
});

test.describe('with Zernio not set up', () => {
  test.use({ apiOptions: studioLibrary({ deps: { zernio: 'not_set_up' } }) });
  test('the Post dialog says so and offers Set up', async ({ page }) => {
    await page.goto('/studio/videos/e-ready');
    await page.getByTestId('watch-post').click();
    const d = page.getByTestId('post-dialog');
    await expect(d.getByTestId('not-set-up-zernio')).toContainText('Zernio is not set up.');
    await expect(d.locator('a[href$="/connections#zernio"]')).toBeVisible();
    await expect(d.getByTestId('post-submit')).toBeDisabled();
  });
});
