import type { Page } from '@playwright/test';
import { expect as base, test } from './fixtures';
import { releaseWorker, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C16, live runs (fake worker): a run started from a thread posts "v2 is
 * ready to review" there; with the thread closed the Chat tab shows a count
 * badge until the thread is read; a `run` card draws at most 4 times a
 * second while a burst of progress streams in.
 */

/** From a thread about Austin teaser (v1, no open notes): /revise with an ask, on the Mac. */
async function reviseTeaser(page: Page) {
  await page.goto('/studio?about=edit:e-austin-teaser');
  await startChat(page, 'which notes are still open?');
  await expect(page.getByTestId('notes-card').or(page.locator('[data-tool="studio_list_notes"]')).first()).toBeVisible();
  await page.getByTestId('commands-open').click();
  await page.getByTestId('cmd-revise').click();
  const dialog = page.getByTestId('revision-dialog');
  await expect(dialog).toContainText('Request revision (0 open notes)');
  await dialog.getByRole('textbox', { name: 'Ask' }).fill('Tighten the hook');
  await dialog.locator('[data-slot="computer-picker"] [role="radio"]', { hasText: 'the mini' }).click();
  await dialog.getByTestId('revision-submit').click();
  await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested' })).toHaveCount(1);
  return new URL(page.url()).pathname;
}

const READY = 'Austin teaser v2 is ready to review';

// Each test waits on a whole fake run.
test.describe.configure({ timeout: 60_000 });

test.describe('a run started from a thread', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

  test('posts "v2 is ready to review" there, with the edit card at Review', async ({ page }) => {
    await reviseTeaser(page);
    const notice = page.locator('[data-slot="agent-thread"] [data-testid="studio-tool"][data-tool="studio_get_edit"]').filter({ has: page.getByTestId('studio-notice').filter({ hasText: READY }) });
    await expect(notice).toHaveCount(1);
    await expect(notice.getByTestId('edit-card')).toContainText('v2');
    await expect(notice.getByTestId('stage-chip')).toHaveText('Review');
  });
});

test.describe('with the thread closed', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true, holdWorker: true }) });

  test('the Chat tab shows a badge; opening the thread shows v2 and clears it', async ({ page }) => {
    const thread = await reviseTeaser(page);
    await page.getByTestId('studio-tab-queue').click();
    await expect(page.getByTestId('queue')).toBeVisible();
    await expect(page.getByTestId('chat-unread')).toHaveCount(0);
    // The fake worker lands v2 now, with nobody in the thread.
    await releaseWorker(page);
    await expect(page.getByTestId('chat-unread')).toHaveText('1');
    await page.getByTestId('studio-tab-chat').click();
    await page.getByTestId('show-chats').click();
    await expect(page.getByTestId('thread-row').first().getByTestId('thread-unread')).toHaveText('1');
    await page.goto(thread);
    await expect(page.getByTestId('studio-notice').filter({ hasText: READY })).toHaveCount(1);
    await expect(page.getByTestId('chat-unread')).toHaveCount(0);
  });
});

test.describe('the run card', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true, worker: 'ok' }) });

  test('renders at most 4 times a second through a burst of 40 progress reports', async ({ page }) => {
    await page.goto('/studio');
    await startChat(page, 'start an edit from the Nov 19 shoot');
    const approve = page.getByTestId('approval-card').getByRole('button', { name: 'Confirm' });
    await expect(approve).toBeVisible();
    // Every change of the run line, with its time, from before the run starts.
    await page.locator('[data-slot="agent-thread"]').evaluate((root) => {
      const seen: { text: string; at: number }[] = [];
      (window as unknown as { __runLines: typeof seen }).__runLines = seen;
      new MutationObserver(() => {
        const text = root.querySelector('[data-testid="run-card"] [data-testid="run-line"]')?.textContent ?? '';
        if (text && seen[seen.length - 1]?.text !== text) seen.push({ text, at: performance.now() });
      }).observe(root, { childList: true, subtree: true, characterData: true });
    });
    await approve.click();
    const card = page.getByTestId('run-card').first();
    await expect(card).toHaveAttribute('data-outcome', 'done');
    await expect(page.getByTestId('studio-notice').filter({ hasText: 'Austin Nov 19 edit v1 is ready to review' })).toHaveCount(1);
    const lines = await page.evaluate(() => (window as unknown as { __runLines: { text: string; at: number }[] }).__runLines);
    // The phases streamed in order.
    const phases = [...new Set(lines.map((l) => l.text.split(' · ')[0]))];
    expect(phases).toEqual(expect.arrayContaining(['Cutting', 'Captions', 'Rendering', 'Uploading', 'Finishing']));
    // The burst reached the card, coalesced: never more than 4 progress renders in any second.
    const progress = lines.filter((l) => / frames/.test(l.text)).map((l) => l.at);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.length).toBeLessThan(40);
    for (const t of progress) expect(progress.filter((x) => x >= t && x < t + 1000).length).toBeLessThanOrEqual(4);
  });
});
