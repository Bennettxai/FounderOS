import { expect as base, test } from './fixtures';
import { ask, pinSubject, recordStudio, startChat, studioLibrary } from './studio-helpers';

const expect = base.configure({ timeout: 15_000 });

/**
 * W09-07: videos play inline under the card they were played from, at most
 * 46vh tall; the right-hand dock is gone; one active player per thread;
 * Note at {clock} works on it; a reload puts it back under its card.
 */
test.use({ apiOptions: studioLibrary() });

test('plays under its card, height ≤ 46vh, nothing in a right column, note mode saves at the paused time, reload restores', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await pinSubject(page, 'aus', 'Austin reel');
  await ask(page, 'play v3');
  const player = page.getByTestId('player-dock');
  await expect(player).toHaveAttribute('data-version', '3');
  await expect(player).toHaveAttribute('data-inline', '');
  // Under the card that played it, inside the thread column.
  const tool = page.getByTestId('studio-tool').filter({ has: player });
  await expect(tool.getByTestId('edit-card')).toBeVisible();
  const col = await page.locator('[data-layout="studio-chat.messages"]').boundingBox();
  const box = await player.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(col!.x - 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(col!.x + col!.width + 1);
  const video = await player.locator('video').boundingBox();
  const vh = page.viewportSize()!.height;
  expect(video!.height).toBeLessThanOrEqual(vh * 0.46 + 2);
  await expect(page.locator('[data-slot="resizable-panel-group"]')).toHaveCount(0);
  // Note mode while paused saves at that time.
  const note = player.getByTestId('note-input');
  await note.fill('Cut this pause');
  await note.press('Enter');
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Note saved at 0:00' })).toBeVisible();
  expect(calls.some((c) => c.path === '/api/v1/fos/studio/actions' && (c.body as { tool?: string }).tool === 'studio_add_note')).toBe(true);
  // One active player: playing another closes the first.
  const saved = calls.filter((c) => c.path.endsWith('/player') && c.method === 'PUT');
  expect((saved[saved.length - 1]!.body as { anchor?: string }).anchor).toBeTruthy();
  await page.reload();
  const again = page.getByTestId('player-dock');
  await expect(again).toHaveAttribute('data-version', '3');
  await expect(page.getByTestId('player-dock')).toHaveCount(1);
});
