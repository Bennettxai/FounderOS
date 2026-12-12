import { expect as base, test } from './fixtures';
import { ask, pinSubject, recordStudio, scrubTo, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C14, Note at the playhead: with v3 docked and paused at 0:14, Enter
 * in Note mode saves a note on v3 at 14,000 ms and the thread's receipt
 * shows it; a note the model writes (T1, inline) shows Undo on its receipt,
 * and Undo removes it.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

test.beforeEach(async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await expect(page.getByTestId('brief-card')).toBeVisible();
  await pinSubject(page, 'aus', 'Austin reel');
  await ask(page, 'play v3');
  await expect(page.getByTestId('player-dock')).toHaveAttribute('data-version', '3');
});

test('pause at 0:14, type, Enter: a note on v3 at 14,000 ms, and the receipt shows it', async ({ page }) => {
  const calls = recordStudio(page);
  const dock = page.getByTestId('player-dock');
  await scrubTo(dock, 14);
  await expect(dock.locator('[data-slot="video-time"]')).toHaveText('0:14 / 0:42');
  await expect(dock.locator('[data-slot="video-player"]')).not.toHaveAttribute('data-playing', '');
  const mode = dock.getByTestId('note-mode');
  await expect(mode).toHaveAttribute('data-mode', 'note');
  await expect(mode).toContainText('Note at 0:14');
  await dock.getByTestId('note-input').fill('Cut this pause');
  await dock.getByTestId('note-input').press('Enter');
  await expect
    .poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/actions' && (c.body as { tool: string }).tool === 'studio_add_note')?.body)
    .toMatchObject({ via: 'note_mode', args: { edit: 'e-austin', version: 3, at_ms: 14000, body: 'Cut this pause' } });
  await expect(dock.getByTestId('note-input')).toHaveValue('');
  // The note exists on v3 at 0:14: a marker on the dock's seek bar.
  await expect(dock.getByRole('button', { name: '0:14: Open: Cut this pause' })).toBeVisible();
  // The thread's receipt shows it.
  const receipt = page.getByTestId('receipt').filter({ hasText: 'Note saved at 0:14.' });
  await expect(receipt).toHaveCount(1);
  const row = receipt.getByTestId('note-row').filter({ hasText: 'Cut this pause' });
  await expect(row).toHaveAttribute('data-status', 'open');
  await expect(row.getByTestId('ref-chip')).toHaveText('0:14');
  await expect(receipt.getByTestId('receipt-undo')).toHaveText(/^Undo · \d+:\d{2} left$/);
});

test('a note the model writes shows Undo, and Undo removes it', async ({ page }) => {
  const calls = recordStudio(page);
  const dock = page.getByTestId('player-dock');
  await ask(page, 'note at 0:30: the music is too loud here');
  const receipt = page.getByTestId('receipt').filter({ hasText: 'Note saved at 0:30.' });
  await expect(receipt).toHaveCount(1);
  const undo = receipt.getByTestId('receipt-undo');
  await expect(undo).toHaveText(/^Undo · \d+:\d{2} left$/);
  // Written by the model's T1 call inline, not by a card or the composer's Note mode.
  expect(calls.some((c) => c.path === '/api/v1/fos/studio/actions')).toBe(false);
  const marker = dock.getByRole('button', { name: '0:30: Open: the music is too loud here' });
  await expect(marker).toBeVisible();
  await undo.click();
  await expect.poll(() => calls.some((c) => c.method === 'POST' && /^\/api\/v1\/fos\/studio\/actions\/[^/]+\/undo$/.test(c.path))).toBe(true);
  await expect(receipt.getByText(/^Undone /)).toBeVisible();
  await expect(undo).toHaveCount(0);
  await expect(marker).toHaveCount(0);
});
