/** W09-28: 216 px columns of the kit's portrait cards (L-W09-5), lettered variants under one family header. CR32: each card is the kit's 216 x 453 (± 4), a 9:16 thumb (384 at 216 wide) plus the name, meta and chip. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { near, sideways } from './studio-sizes.ts';

const record = loadRecord('studio-library');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('columns 216, cards 216 x 453, families grouped', async ({ page }) => {
  await openState(page, record, 'styles');
  const tiles = page.getByTestId('styles-tab').locator('[data-slot="media-tile"]');
  await expect(tiles.first()).toBeVisible();
  const sizes = await tiles.evaluateAll((els) => els.map((e) => ({ w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) })));
  expect(sizes.length).toBeGreaterThan(0);
  // CR32 (2026-11-26): the 9:16 thumb is the requirement and GladOS's 349 was an estimate, so the card is the kit's 216 x 453.
  const off = sizes.filter((s) => !near(s.w, 216, 4) || !near(s.h, 453, 4));
  expect(off, `cards not 216 x 453 (± 4): ${off.map((s) => `${s.w} x ${s.h}`).join(', ')}`).toEqual([]);
  await expect(page.getByTestId('styles-tab').locator('[data-slot="media-group-header"]').first()).toBeVisible();
  expect(await sideways(page)).toBe(false);
});
