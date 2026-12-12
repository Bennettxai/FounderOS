/** W09-03: the history column closed (0), open (248) and, below 900, a 300 px slide-over. */
import { expect, test } from '@playwright/test';
import { loadRecord } from './harness/record.ts';
import { openState } from './harness/spec.ts';
import { boxes, near } from './studio-sizes.ts';

const record = loadRecord('studio-chat');
const grid = '[data-testid="studio-chat-grid"]';

test.use({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });

test('closed 0, open 248, remembered', async ({ page }) => {
  await openState(page, record, 'empty');
  await expect(page.getByTestId('show-chats')).toBeVisible();
  const cols = () => page.locator(grid).evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').map(parseFloat));
  expect((await cols())[0]).toBe(0);
  await expect(page.locator('[data-layout="studio-chat.history"]')).toBeHidden();
  await page.getByTestId('show-chats').click();
  await expect(page.getByTestId('history-column')).toBeVisible();
  // The column eases open over a frame or two: settle, then measure.
  await expect.poll(async () => (await cols())[0]).toBeGreaterThan(240);
  const b = await boxes(page, { history: '[data-layout="studio-chat.history"]', main: '[data-layout="studio-chat.main"]' });
  expect(near(b.history!.w, 248, 2)).toBe(true);
  expect(near(b.main!.x, b.history!.x + b.history!.w, 8)).toBe(true);
  await page.reload();
  await expect(page.getByTestId('history-column')).toBeVisible();
});

test.describe('below 900', () => {
  test.use({ viewport: { width: 860, height: 900 } });
  test('the history is a 300 px slide-over', async ({ page }) => {
    await openState(page, record, 'empty');
    await page.getByTestId('show-chats').click();
    const sheet = page.getByTestId('chat-history-sheet');
    await expect(sheet).toBeVisible();
    await expect.poll(async () => Math.round((await sheet.boundingBox())!.width)).toBeGreaterThanOrEqual(298);
    expect(near((await sheet.boundingBox())!.width, 300, 2)).toBe(true);
    // The grid keeps the main column full width.
    expect((await page.locator(grid).evaluate((g) => getComputedStyle(g).gridTemplateColumns.split(' ').map(parseFloat)))[0]).toBe(0);
  });
});
