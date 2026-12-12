import { expect as base, test } from './fixtures';
import { ask, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C08, footage levels in the chat (Go's toolSearchFootage): on a level-1
 * source (listed by shoot, date and file name, no index) a facet ask answers
 * `not_configured` naming the footage index with its Set up, and "clips from
 * the Nov 19 shoot" still lists them by file.
 */
test.describe('on the level-1 fixture', () => {
  test.use({ apiOptions: studioLibrary({ levels: 'files', liveEvents: true }) });

  test('a facet ask is not_configured for the footage index; clips from the Nov 19 shoot still list', async ({ page }) => {
    await page.goto('/studio');
    await startChat(page, 'night shots of me walking, wide');
    const card = page.getByTestId('not-configured-card');
    await expect(card).toHaveAttribute('data-capability', 'footage_index');
    await expect(card).toContainText('Footage index is not configured');
    await expect(card).toContainText('Footage index is not set up for this source.');
    await expect(card.getByRole('button', { name: 'Set up' })).toHaveAttribute('href', '/studio/footage?tab=ingest');
    await expect(page.getByTestId('shots-card')).toHaveCount(0);

    await ask(page, 'clips from the Nov 19 shoot');
    const files = page.getByTestId('files-card');
    await expect(files).toContainText("Listed by shoot and date: this source isn't indexed.");
    const rows = files.getByTestId('file-row');
    await expect(rows).toHaveCount(4);
    expect((await rows.locator('td:first-child').allInnerTexts()).map((t) => t.split('\n')[0]!.trim())).toEqual(['C000.MP4', 'C001.MP4', 'C002.MP4', 'C003.MP4']);
    await expect(files).toContainText('Footage/C000.MP4');
  });
});

test.describe('on the library fixture', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

  test('a facet ask scoped to its level-1 source is not_configured while the indexed source still searches', async ({ page }) => {
    await page.goto('/studio');
    await startChat(page, 'night shots in the Phone dump');
    await expect(page.getByTestId('not-configured-card')).toHaveAttribute('data-capability', 'footage_index');
    await expect(page.getByTestId('shots-card')).toHaveCount(0);
    await ask(page, 'night shots, wide');
    await expect(page.getByTestId('shots-card').getByTestId('shot-tile').first()).toBeVisible();
    await expect(page.getByTestId('not-configured-card')).toHaveCount(1);
  });
});
