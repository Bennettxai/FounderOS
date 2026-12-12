/** W09-30: filter chips in GladOS's order, search on the right, the kit's dashed drop zone (L-W09-6) under them. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, sideways } from './studio-sizes.ts';

const record = loadRecord('studio-library');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('chips, search right, dashed drop zone under them', async ({ page }) => {
  await openState(page, record, 'assets');
  const chips = page.getByTestId('asset-filters').getByRole('button');
  await expect(chips).toHaveText(['All', 'Music', 'SFX', 'Overlays', 'Logos', 'Fonts', 'Images', 'B-roll', 'Banned']);
  const b = await boxes(page, { filters: '[data-testid="asset-filters"]', search: '[data-testid="asset-search"]', drop: '[data-testid="assets-tab"] [data-slot="media-drop-zone"]' });
  expect(b.search!.x).toBeGreaterThan(b.filters!.x + b.filters!.w / 2);
  // The kit MediaLibrary's drop zone heads the library section, which takes the drops.
  expect(b.drop!.y).toBeGreaterThan(b.filters!.y);
  expect(await sideways(page)).toBe(false);
});
