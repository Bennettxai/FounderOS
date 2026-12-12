import type { Page } from '@playwright/test';
import { expect as base, test } from './fixtures';
import { studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C09 as W09-04 and W09-07 changed it: the brief lives in the history
 * column (a sheet below 900 px), and a video plays inline under its card at
 * every width; there is no right-hand dock.
 */
test.use({ apiOptions: studioLibrary() });

async function playFromChat(page: Page) {
  await page.getByRole('textbox', { name: 'Ask Studio' }).fill('the Austin reels in review');
  await page.getByRole('textbox', { name: 'Ask Studio' }).press('Enter');
  await page.getByRole('button', { name: 'Play Austin reel' }).click();
  await expect(page.getByTestId('player-dock')).toHaveAttribute('data-inline', '');
}

test.describe('at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the history is a sheet with the brief, and the player plays inline inside the screen', async ({ page }) => {
    await page.goto('/studio');
    await page.getByTestId('show-chats').click();
    await expect(page.locator('[data-slot="sheet-content"]').getByTestId('brief-line-review')).toContainText('Review · 2');
    await page.keyboard.press('Escape');
    await playFromChat(page);
    const box = await page.getByTestId('player-dock').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: test.info().outputPath('studio-390.png'), fullPage: true });
  });
});

test.describe('at 1440 px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('the brief shows every line in the history column; the player is inline, not a right column', async ({ page }) => {
    await page.goto('/studio');
    await page.getByTestId('show-chats').click();
    await expect(page.getByTestId('history-column').getByTestId('brief-line-review')).toBeVisible();
    await playFromChat(page);
    await expect(page.locator('[data-panel-resize-handle-id]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('studio-1440.png'), fullPage: true });
  });
});
