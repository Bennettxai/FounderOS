import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U02, Watch: Enter saves a note at the playhead at once and Undo removes
 * it; Request revision flips open notes to sent; the fake worker's
 * notes_mixed lands fixed and can't do; the new version opens by itself
 * (version.created on the studio topic); Approve is refused with an open note.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true, worker: 'notes_mixed' }), expectedHttpErrors: ['/api/v1/fos/studio/actions'] });

test('a note at the playhead saves at once, and Undo removes it', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio/videos/e-austin?t=14000');
  await expect(page.getByTestId('watch-title')).toHaveText('Austin reel');
  // The library's video-player: ?t= lands once the metadata is in.
  const clock = page.locator('[data-slot="video-time"]');
  await expect(clock).toHaveText('0:14 / 0:42');
  // keyboard="global": the arrows step 5 s from anywhere on the page; Enter outside a field focuses the composer.
  await page.getByTestId('watch-title').click();
  await page.keyboard.press('ArrowRight');
  await expect(clock).toHaveText('0:19 / 0:42');
  await page.keyboard.press('ArrowLeft');
  await expect(clock).toHaveText('0:14 / 0:42');
  await page.keyboard.press('Enter');
  const box = page.getByTestId('note-input');
  await expect(box).toBeFocused();
  await box.fill('Tighten this cut');
  await box.press('Enter');
  const note = page.getByTestId('watch-notes').locator('[data-testid="note-row"][data-at="14000"]');
  await expect(note).toContainText('Tighten this cut');
  expect(calls.find((c) => c.path === '/api/v1/fos/studio/actions')?.body).toMatchObject({ tool: 'studio_add_note', via: 'watch', args: { edit: 'e-austin', version: 3, at_ms: 14000 } });
  // The note is a marker on the seek bar, named by its time and status, toned by status.
  const marker = page.getByRole('button', { name: '0:14: Open: Tighten this cut' });
  await expect(marker).toHaveAttribute('data-tone', 'accent');
  await page.locator('[data-slot="toast"]', { hasText: 'Note saved' }).getByRole('button', { name: 'Undo' }).click();
  await expect(note).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  // Space plays and pauses from anywhere outside a field.
  const player = page.locator('[data-slot="video-player"]');
  await page.getByTestId('watch-title').click();
  await page.keyboard.press(' ');
  await expect(player).toHaveAttribute('data-playing', '');
  await page.keyboard.press(' ');
  await expect(player).not.toHaveAttribute('data-playing', '');
});

test('Approve is refused with an open note; Request revision sends the notes; the worker lands fixed and can’t do; v4 opens by itself', async ({ page }) => {
  await page.goto('/studio/videos/e-austin');
  await page.getByTestId('watch-approve').click();
  await expect(page.getByTestId('approve-refused')).toContainText('Approve is refused while notes are open');

  await page.getByTestId('request-revision').click();
  await expect(page.getByTestId('revision-dialog')).toContainText('Request revision (2 open notes)');
  await page.getByTestId('revision-submit').click();
  await expect(page.locator('[data-testid="note-row"][data-status="sent"]').first()).toBeVisible();

  // The fake worker (notes_mixed): v4 lands and opens by itself, the notes come back fixed and can't do.
  await expect(page).toHaveURL(/v=4/, { timeout: 15_000 });
  await page.getByTestId('version-select').click();
  await page.getByRole('option', { name: /v3/ }).click();
  await expect(page.locator('[data-testid="note-row"][data-status="fixed"]')).toHaveCount(1);
  const cant = page.locator('[data-testid="note-row"][data-status="cant_do"]');
  await expect(cant).toHaveCount(1);
  await expect(cant.getByTestId('note-status')).toHaveText("Can't do");
});

test.describe('states', () => {
  test.use({ expectedHttpErrors: ['/api/v1/fos/studio/edits/nope'] });
  test('a posted video takes no more revisions; a version that has not landed says so', async ({ page }) => {
  await page.goto('/studio/videos/e-posted');
  await expect(page.getByTestId('posted-no-revisions')).toHaveText('A posted video takes no more revisions.');
  await expect(page.getByTestId('request-bar')).toHaveCount(0);
  await page.goto('/studio/videos/e-cutting');
  await expect(page.getByTestId('no-version')).toContainText('Studio is still cutting this. Progress shows in Queue.');
  await page.goto('/studio/videos/nope');
  await expect(page.getByTestId('not-found')).toContainText('Page not found');
});
});
