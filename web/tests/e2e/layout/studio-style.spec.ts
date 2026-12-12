/** W09-29: the style page's portrait player is 360 px, left of the notes. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, near, sideways } from './studio-sizes.ts';

const record = loadRecord('studio-library');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('player 360, left of notes', async ({ page }) => {
  await openState(page, record, 'style');
  await expect(page.getByTestId('style-page')).toBeVisible();
  const b = await boxes(page, { player: '[data-layout="studio-library.player"]', notes: '[data-layout="studio-library.notes"]' });
  expect(near(b.player!.w, 360, 4)).toBe(true);
  expect(b.player!.x + b.player!.w).toBeLessThanOrEqual(b.notes!.x + 1);
  expect(await sideways(page)).toBe(false);
});
