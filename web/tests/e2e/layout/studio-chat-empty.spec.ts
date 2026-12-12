/** W09-04: the empty chat page: one centred 760 block, the composer's top between 30% and 50% of the window, nothing else in main. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, near, sideways } from './studio-sizes.ts';

const record = loadRecord('studio-chat');
test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('block 760, centred, composer in the upper middle, no other region', async ({ page }) => {
  await openState(page, record, 'empty');
  await expect(page.getByRole('heading', { name: 'What do you need?' })).toBeVisible();
  const b = await boxes(page, { main: '[data-layout="studio-chat.main"]', prompt: '[data-layout="studio-chat.prompt"]', input: '[data-layout="studio-chat.prompt"] textarea' });
  expect(near(b.prompt!.w, 760, 4)).toBe(true);
  const mainMid = b.main!.x + b.main!.w / 2;
  expect(near(b.prompt!.x + b.prompt!.w / 2, mainMid, 4)).toBe(true);
  const top = await page.locator('[data-layout="studio-chat.prompt"] [data-slot="ask"], [data-layout="studio-chat.prompt"] form').first().evaluate((e) => e.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(900 * 0.3);
  expect(top).toBeLessThanOrEqual(900 * 0.5);
  // The hero composer (L-W09-1): a 76 px field, + on the left of the tool row, Dictate, Voice mode and Send on the right.
  const ask = page.locator('[data-layout="studio-chat.prompt"] [data-slot="ask"]');
  await expect(ask).toHaveAttribute('data-size', 'hero');
  expect(b.input!.h).toBeGreaterThanOrEqual(76);
  const tools = ask.locator('[data-slot="ask-tools"]');
  const names = await tools.locator('button, a').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(names).toEqual(['Attach footage', 'Dictate', 'Voice mode', 'Send']);
  // Main holds the Show chats button and the block only.
  const others = await page.locator('[data-layout="studio-chat.main"] [data-layout]').evaluateAll((els) => els.map((e) => e.getAttribute('data-layout')).filter((x) => x !== 'studio-chat.prompt'));
  expect(others).toEqual([]);
  expect(await sideways(page)).toBe(false);
});
