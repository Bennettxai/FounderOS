import { readFileSync } from 'node:fs';
import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/** M02-U07, the Tracker sheet: arrow-key navigation, paste into notes, and the CSV matching the golden file. */
test.use({ apiOptions: studioLibrary() });

const GOLDEN = `id,name,stage,notes,cta
e-austin,Austin reel,review,Fix the hook,NIGHT
e-austin-teaser,Austin teaser,review,Recut,DAY
e-cutting,Office tour,in_progress,,
e-ready,Launch day,finished,,
e-posted,Lisbon trams,posted,,
`;

test('arrow keys move between cells, a pasted block fills notes and CTA, and the CSV matches', async ({ page, context }) => {
  const calls = recordStudio(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/studio?sheet=tracker&tab=videos');
  const grid = page.getByTestId('tracker-grid');
  const first = grid.locator('[data-cell="0:2"]');
  await first.focus();
  await page.keyboard.press('ArrowDown');
  await expect(grid.locator('[data-cell="1:2"]')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(grid.locator('[data-cell="0:1"]')).toBeFocused();
  await first.focus();
  await page.evaluate(() => navigator.clipboard.writeText('Fix the hook\tNIGHT\nRecut\tDAY'));
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(() => calls.find((c) => c.path === '/api/v1/fos/studio/tracker/cells')?.body).toMatchObject({
    sheet: 'videos',
    cells: [
      { row_id: 'e-austin', column: 'notes', value: 'Fix the hook' },
      { row_id: 'e-austin', column: 'cta', value: 'NIGHT' },
      { row_id: 'e-austin-teaser', column: 'notes', value: 'Recut' },
      { row_id: 'e-austin-teaser', column: 'cta', value: 'DAY' },
    ],
  });
  const download = page.waitForEvent('download');
  await page.getByTestId('export-csv').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('studio-videos.csv');
  expect(readFileSync((await file.path())!, 'utf8')).toBe(GOLDEN);
});
