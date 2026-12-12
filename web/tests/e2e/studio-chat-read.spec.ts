import { expect as base, test } from './fixtures';
import { ask, pinSubject, recordStudio, scrubTo, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C05, the landing and the thread on the fixture library: the brief line
 * by line and the composer focused; "the Austin reels in review" lists
 * exactly the fixture's Review edits for that shoot; "play v3" with a
 * subject docks v3; a timestamp chip (in a notes card, and a bare time inside
 * a reply once the subject has a player) seeks the dock to within one frame;
 * Esc stops a reply that is still streaming.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

/** The fixture's Review edits whose shoots include Austin Nov 19 (mocks/studio.ts, M02-T01). */
const AUSTIN_REVIEW = ['e-austin', 'e-austin-teaser'];
/** One frame of the fixture footage (24 fps). */
const FRAME_S = 1 / 24;

test('the landing shows the brief line by line and the composer focused', async ({ page }) => {
  await page.goto('/studio');
  await expect(page.getByRole('textbox', { name: 'Ask Studio' })).toBeFocused();
  // W09-05: the brief lives at the top of the history column.
  await page.getByTestId('show-chats').click();
  await expect(page.getByTestId('brief-line-questions')).toContainText('Questions · 1');
  await expect(page.getByTestId('brief-line-review')).toContainText('Review · 2');
  await expect(page.getByTestId('brief-line-failed')).toContainText('Failed · 1');
  await expect(page.getByTestId('brief-line-unassigned')).toContainText('Unassigned footage · 2');
  await expect(page.getByTestId('no-threads')).toBeVisible();
});

test('"the Austin reels in review" gives an edit_list of exactly the Review edits for that shoot', async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'the Austin reels in review');
  const hits = page.getByTestId('edit-list-card').getByTestId('edit-hit');
  await expect(hits).toHaveCount(AUSTIN_REVIEW.length);
  expect((await hits.evaluateAll((els) => els.map((e) => e.getAttribute('data-edit')))).sort()).toEqual(AUSTIN_REVIEW);
  for (const h of await hits.all()) await expect(h).toHaveAttribute('data-stage', 'review');
});

test('"play v3" with a subject docks v3, and a timestamp chip seeks it to within one frame', async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await expect(page.getByTestId('brief-card')).toBeVisible();
  await pinSubject(page, 'aus', 'Austin reel');
  await expect(page.getByTestId('player-dock')).toHaveCount(0);

  await ask(page, 'play v3');
  const dock = page.getByTestId('player-dock');
  await expect(dock).toHaveAttribute('data-edit', 'e-austin');
  await expect(dock).toHaveAttribute('data-version', '3');
  const clock = dock.locator('[data-slot="video-time"]');
  await expect(clock).toHaveText('0:00 / 0:42');

  await ask(page, 'which notes are still open?');
  const chip = page.getByTestId('notes-card').last().getByTestId('ref-chip').filter({ hasText: '0:21' });
  await chip.click();
  await expect(clock).toHaveText('0:21 / 0:42');
  const at = await dock.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);
  expect(Math.abs(at - 21)).toBeLessThanOrEqual(FRAME_S);
  // The dock didn't move to another version.
  await expect(dock).toHaveAttribute('data-version', '3');
});

test('a time inside a reply is a timestamp chip once the subject has a player, and seeks the dock within one frame', async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'where does the hook drag?');
  // No subject, no player: the reply's time is plain prose.
  const first = page.locator('[data-role="assistant"]').last();
  await expect(first).toContainText('The hook drags at 0:21, right after the first line.');
  await expect(first.getByTestId('ref-chip')).toHaveCount(0);

  await pinSubject(page, 'aus', 'Austin reel');
  await ask(page, 'where does the hook drag after 0:05?');
  // The user's own time stays text; the reply's is a chip.
  const mine = page.locator('[data-role="user"]').last();
  await expect(mine).toContainText('where does the hook drag after 0:05?');
  await expect(mine.locator('[data-testid="ref-chip"][data-kind="time"]')).toHaveCount(0);
  const reply = page.locator('[data-role="assistant"]').last();
  await expect(reply).toContainText('The hook drags at');
  const chip = reply.locator('[data-testid="ref-chip"][data-kind="time"]', { hasText: '0:21' });
  await expect(chip).toHaveAttribute('data-at', '21000');

  // With the dock closed, the chip docks the subject's version at that time.
  await expect(page.getByTestId('player-dock')).toHaveCount(0);
  await chip.click();
  const dock = page.getByTestId('player-dock');
  await expect(dock).toHaveAttribute('data-edit', 'e-austin');
  await expect(dock).toHaveAttribute('data-version', '3');
  const clock = dock.locator('[data-slot="video-time"]');
  await expect(clock).toHaveText('0:21 / 0:42');
  expect(Math.abs((await dock.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)) - 21)).toBeLessThanOrEqual(FRAME_S);

  // With the dock open, it seeks.
  await scrubTo(dock, 5);
  await expect(clock).toHaveText('0:05 / 0:42');
  await chip.click();
  await expect(clock).toHaveText('0:21 / 0:42');
  expect(Math.abs((await dock.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime)) - 21)).toBeLessThanOrEqual(FRAME_S);
});

test('Esc stops the reply while it streams', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'walk me through the Austin reel');
  const stop = page.getByTestId('stop');
  await expect(stop).toBeVisible();
  await expect(page.locator('[data-slot="agent-thread"] textarea')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect.poll(() => calls.some((c) => c.method === 'POST' && /^\/api\/v1\/fos\/threads\/[^/]+\/runs\/[^/]+\/cancel$/.test(c.path))).toBe(true);
  await expect(stop).toHaveCount(0);
  const stopped = page.locator('[data-role="assistant"][data-status="cancelled"]');
  await expect(stopped).toContainText('Stopped');
  // Cut where it stood: the whole answer never arrives.
  await expect(stopped).not.toContainText('before you can approve it');
  await expect(page.getByTestId('stopped-line')).toHaveText('Stopped. Actions already confirmed still ran; their receipts are above.');
});
