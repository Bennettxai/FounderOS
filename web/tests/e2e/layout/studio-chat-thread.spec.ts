/** W09-06: the thread in one centred 760 column; edit_list tiles 238 px; the composer sticks to the bottom inside the column. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, near, sideways } from './studio-sizes.ts';

const record = loadRecord('studio-chat');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('column 760 centred, tiles 238, composer bottom-sticky in the column', async ({ page }) => {
  await openState(page, record, 'thread');
  const box = page.locator('[data-slot="agent-thread"] textarea[data-slot="ask-input"]');
  await box.fill('the Austin reels in review');
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Play Austin reel' })).toBeVisible();
  const b = await boxes(page, { main: '[data-layout="studio-chat.main"]', col: '[data-layout="studio-chat.messages"]', composer: '[data-layout="studio-chat.composer"]' });
  expect(near(b.col!.w, 760, 4)).toBe(true);
  expect(near(b.col!.x + b.col!.w / 2, b.main!.x + b.main!.w / 2, 4)).toBe(true);
  expect(b.composer!.x).toBeGreaterThanOrEqual(b.col!.x - 1);
  expect(b.composer!.x + b.composer!.w).toBeLessThanOrEqual(b.col!.x + b.col!.w + 1);
  const tiles = await page.locator('[data-testid="edit-list-tiles"] > *').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  expect(tiles.length).toBeGreaterThan(0);
  for (const w of tiles) expect(near(w, 238, 4)).toBe(true);
  const pos = await page.locator('[data-layout="studio-chat.composer"]').evaluate((e) => getComputedStyle(e).position);
  expect(pos).toBe('sticky');
  expect(await sideways(page)).toBe(false);
});
