import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U03, Footage: facet search over the fixture shots, the keyword badge
 * with OptimalEngine faked down, uploading two files (indexed by the fake
 * worker), organizing the dump and undoing it, and assigning files to a
 * shoot. Faces don't exist: no People tab.
 */
test.describe('on the fixture library', () => {
  test.use({ apiOptions: studioLibrary() });

  test('facet search narrows to matching shots; the shot sheet opens with its tags', async ({ page }) => {
    await page.goto('/studio/footage');
    await expect(page.getByRole('tab', { name: 'People' })).toHaveCount(0);
    const tiles = page.locator('[data-slot="media-tile"]');
    await expect(tiles).toHaveCount(18);
    await page.getByRole('button', { name: 'night', exact: true }).click();
    await expect(tiles).toHaveCount(6);
    await page.getByRole('button', { name: 'wide', exact: true }).click();
    await expect(tiles).toHaveCount(4);
    await expect(page.getByTestId('keyword-badge')).toHaveCount(0);
    await tiles.first().getByRole('button', { name: /^Open / }).click();
    await expect(page).toHaveURL(/shot=shot-sh-austin-/);
    const sheet = page.getByTestId('shot-sheet');
    await expect(sheet).toContainText('vision · 90%');
    await expect(sheet.getByRole('button', { name: 'Use in an edit' })).toBeVisible();
  });

  test('upload two files: each shows its progress and lands in the index', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio/footage?tab=sources');
    await page.getByTestId('upload-input').setInputFiles([
      { name: 'walk-1.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(2048) },
      { name: 'walk-2.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(4096) },
    ]);
    const uploads = page.getByTestId('uploads');
    await expect(uploads.locator('[data-slot="progress"]')).toHaveCount(2);
    await expect.poll(() => calls.filter((c) => /\/uploads\/[^/]+\/complete$/.test(c.path)).length).toBe(2);
    expect(calls.filter((c) => c.path === '/api/v1/fos/studio/uploads' && c.method === 'POST').map((c) => (c.body as { purpose: string }).purpose)).toEqual(['footage', 'footage']);
    await page.getByRole('tab', { name: 'Search' }).click();
    await page.getByRole('searchbox', { name: /Search footage/ }).fill('uploaded');
    await expect(page.locator('[data-slot="media-tile"]')).toHaveCount(2);
  });

  test('organize the dump into a shoot, undo it, then assign files by hand', async ({ page }) => {
    await page.goto('/studio/footage?tab=dump');
    await expect(page.getByTestId('dump-banner')).toContainText('2 files waiting · 2 stable');
    await page.getByTestId('organize').click();
    const plan = page.getByTestId('plan-dialog');
    await expect(plan.getByTestId('plan-group')).toHaveCount(1);
    await plan.getByTestId('plan-apply').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Organized' })).toBeVisible();
    await expect(page.getByTestId('dump-banner')).toContainText('0 files waiting');
    const undo = page.getByTestId('plan-undo');
    await undo.getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('dump-banner')).toContainText('2 files waiting');

    await page.getByTestId('dump-file').first().click();
    await page.getByRole('combobox', { name: 'Shoot to assign to' }).click();
    await page.getByRole('option', { name: 'Office' }).click();
    await page.getByTestId('assign').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Moved 1 file into Office' })).toBeVisible();
  });

  test('the Ingest tab shows the level per source', async ({ page }) => {
    await page.goto('/studio/footage?tab=ingest');
    const levels = page.getByTestId('source-level');
    await expect(levels).toHaveCount(2);
    await expect(levels.nth(0)).toContainText('Index');
    await expect(levels.nth(1)).toContainText('Files');
  });
});

test.describe('with OptimalEngine down', () => {
  test.use({ apiOptions: studioLibrary({ oeDown: true }) });
  test('search falls back to keywords and says so', async ({ page }) => {
    await page.goto('/studio/footage');
    await expect(page.getByTestId('keyword-badge')).toHaveText('Keyword search');
  });
});

test.describe('with nothing indexed yet', () => {
  test.use({ apiOptions: studioLibrary({ fixture: 'empty' }) });
  test('empty index keeps the search layout', async ({ page }) => {
    await page.goto('/studio/footage');
    const search = page.getByTestId('footage-search');
    // W09-55: the search field, the facet chips and the grid stay; the grid says why it's empty.
    await expect(search.getByRole('searchbox', { name: /Search footage/ })).toBeVisible();
    await expect(search).toContainText('No footage indexed yet. Add a source.');
    await page.getByTestId('footage-empty').getByRole('button', { name: 'Sources' }).click();
    await expect(page).toHaveURL(/tab=sources/);
  });
});

// A member on Footage gets the 403 view: studio-roles.spec.ts (C01).
