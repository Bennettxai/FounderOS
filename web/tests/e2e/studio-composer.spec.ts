import { expect as base, test } from './fixtures';
import { recordStudio, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C07, the composer's @ picker and read / commands: `@aus` lists the
 * Review edits first and Enter inserts the chip inside M05's composer (and
 * pins the subject, with its system note); Backspace at the start of the
 * text takes the chip whole; the sent message carries its fos-ref link;
 * `/find stage:review` posts an edit_list into the thread with no model call.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

test('@aus lists Review edits first; Enter inserts the chip inside the composer and pins the subject', async ({ page }) => {
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await expect(page.getByTestId('brief-card')).toBeVisible();
  await page.getByTestId('mention-open').click();
  await page.getByRole('searchbox', { name: 'Mention' }).fill('aus');
  const rows = page.getByTestId('mention-row');
  // Austin reel and Austin teaser (Review), then the Austin Nov 19 shoot.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Austin reel');
  await expect(rows.nth(0)).toContainText('Review');
  await expect(rows.nth(1)).toContainText('Review');
  await expect(rows.nth(2)).toHaveAttribute('data-kind', 'shoot');
  await page.getByRole('searchbox', { name: 'Mention' }).press('Enter');

  // The chip is inside the composer, ahead of the text, and the caret is back in the text.
  const composer = page.locator('[data-slot="agent-thread"] [data-slot="ask"]');
  const chip = composer.getByTestId('composer-chip');
  await expect(chip).toHaveText('Austin reel');
  await expect(chip).toHaveAttribute('data-ref', 'edit:e-austin');
  const box = composer.locator('textarea');
  await expect(box).toBeFocused();
  // The subject bar works as before.
  const subject = page.getByTestId('subject-bar');
  await expect(subject).toContainText('Austin reel');
  await expect(subject.locator('[data-slot="badge"]', { hasText: 'Review' })).toBeVisible();
  await expect(page.locator('[data-role="system"]').last()).toContainText('Subject: Austin reel');
});

test('Backspace at the start of the text takes the chip whole; the sent message carries its ref', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await expect(page.getByTestId('brief-card')).toBeVisible();
  const composer = page.locator('[data-slot="agent-thread"] [data-slot="ask"]');
  const chip = composer.getByTestId('composer-chip');
  const box = composer.locator('textarea');
  await page.getByTestId('mention-open').click();
  await page.getByRole('searchbox', { name: 'Mention' }).fill('aus');
  await page.getByRole('searchbox', { name: 'Mention' }).press('Enter');
  await expect(chip).toHaveCount(1);

  // Backspace edits the text first; only at its very start does it take the chip, whole.
  await box.pressSequentially('ab');
  await box.press('Backspace');
  await expect(box).toHaveValue('a');
  await expect(chip).toHaveCount(1);
  await box.press('Backspace');
  await expect(box).toHaveValue('');
  await expect(chip).toHaveCount(1);
  await box.press('Backspace');
  await expect(chip).toHaveCount(0);
  await expect(box).toHaveValue('');
  // The subject stays pinned: the chip is the message's ref, the subject is the thread's.
  await expect(page.getByTestId('subject-bar')).toContainText('Austin reel');

  // Pick it again and send: the message leads with the chip's fos-ref link.
  await page.getByTestId('mention-open').click();
  await page.getByRole('searchbox', { name: 'Mention' }).fill('teaser');
  await expect(page.getByTestId('mention-row').first()).toContainText('Austin teaser');
  await page.getByRole('searchbox', { name: 'Mention' }).press('Enter');
  await expect(chip).toHaveText('Austin teaser');
  await box.fill('what files does this have');
  await box.press('Enter');
  const sent = () => calls.filter((c) => c.method === 'POST' && /^\/api\/v1\/fos\/threads\/[^/]+\/messages$/.test(c.path)).map((c) => (c.body as { content: string }).content);
  await expect.poll(() => sent().at(-1)).toBe('[Austin teaser](fos-ref:edit/e-austin-teaser) what files does this have');
  await expect(chip).toHaveCount(0);
  // In the thread, the ref is a chip in the user's message; the reply is about that video.
  const mine = page.locator('[data-role="user"]').last();
  await expect(mine.getByTestId('ref-chip')).toHaveAttribute('data-ref', 'edit:e-austin-teaser');
  await expect(mine).toContainText('Austin teaser what files does this have');
  await expect(page.getByTestId('files-card').last().getByTestId('file-row').first()).toContainText('v1.mp4');
  await expect(page.getByTestId('subject-bar')).toContainText('Austin teaser');
});

test('/find stage:review posts an edit_list into the thread with no model call', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'what needs me?');
  await expect(page.getByTestId('brief-card')).toBeVisible();
  const sends = () => calls.filter((c) => c.method === 'POST' && /^\/api\/v1\/fos\/threads\/[^/]+\/messages$/.test(c.path)).length;
  const before = sends();
  await page.getByTestId('commands-open').click();
  await page.getByTestId('cmd-find').click();
  await page.getByTestId('command-run').click();
  await expect(page.getByTestId('command-find').getByTestId('edit-list-card').getByTestId('edit-hit')).toHaveCount(2);
  const find = calls.find((c) => c.path === '/api/v1/fos/studio/actions' && (c.body as { tool: string }).tool === 'studio_search_edits');
  expect(find?.body).toMatchObject({ via: 'command', args: { stage: ['review'] } });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('command-find')).toHaveCount(0);
  // The card is in the thread as Go's system message, drawn by the same renderer.
  const posted = page.locator('[data-slot="agent-thread"] [data-tool="studio_search_edits"]').getByTestId('edit-list-card');
  await expect(posted.getByTestId('edit-hit')).toHaveCount(2);
  for (const h of await posted.getByTestId('edit-hit').all()) await expect(h).toHaveAttribute('data-stage', 'review');
  expect(sends()).toBe(before);
  await expect(page.getByTestId('stop')).toHaveCount(0);
});
