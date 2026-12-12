import { expect, test } from './fixtures';
import { LAB_API, LAB_IDS, labOptions } from './lab-helpers';

/**
 * M03-U08: the Lab's sheets (§3.1, §3.8 to §3.10). They are URL params, one at
 * a time by precedence; Back and Escape close; the script editor guards
 * unsaved edits, and a save on a stale version offers a reload.
 */
test.describe('sheets', () => {
  test.use({ apiOptions: labOptions() });

  test('two params open only the higher one', async ({ page }) => {
    await page.goto(`/lab?post=${LAB_IDS.post1}&event=${LAB_IDS.event1}`);
    await expect(page.getByTestId('sheet-event')).toBeVisible();
    await expect(page.getByTestId('sheet-post')).toHaveCount(0);
  });

  test('a post tile opens its sheet; Back closes it, Escape too', async ({ page }) => {
    await page.goto('/lab');
    await page.locator(`[data-testid="post-tile"][href*="post=${LAB_IDS.post1}"]`).click();
    await expect(page).toHaveURL(new RegExp(`post=${LAB_IDS.post1}`));
    await expect(page.getByTestId('sheet-post')).toBeVisible();
    await expect(page.getByTestId('z-text')).not.toBeEmpty();
    await page.goBack();
    await expect(page).toHaveURL(/\/lab$/);
    await expect(page.getByTestId('sheet-post')).toHaveCount(0);
    await page.goto(`/lab/radar?event=${LAB_IDS.event2}`);
    await expect(page.getByTestId('sheet-event')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/lab\/radar$/);
    await expect(page.getByTestId('sheet-event')).toHaveCount(0);
  });

  test('Setup opens on its tab, with a Set up link for every key not live', async ({ page }) => {
    await page.goto('/lab?setup=keys');
    const sheet = page.getByTestId('sheet-setup');
    await expect(sheet.getByTestId('keys')).toBeVisible();
    await sheet.getByRole('tab', { name: 'Spend' }).click();
    await expect(page).toHaveURL(/setup=spend/);
    await expect(sheet.getByTestId('spend')).toContainText('Live spend is off for this install');
  });

  test('the script editor guards unsaved edits', async ({ page }) => {
    await page.goto(`/lab?script=${LAB_IDS.script1}`);
    const editor = page.getByTestId('sheet-script');
    const first = editor.getByTestId('script-section').first();
    await expect(first).toHaveValue('I set up Claude Code skills in 5 minutes and it now edits my videos');
    await first.fill('A new hook');
    await page.keyboard.press('Escape');
    const guard = page.getByTestId('script-guard');
    await expect(guard).toBeVisible();
    await guard.getByRole('button', { name: 'Keep editing' }).click();
    await expect(guard).toBeHidden();
    await expect(first).toHaveValue('A new hook');
    await page.keyboard.press('Escape');
    await page.getByTestId('script-discard').click();
    await expect(editor).toHaveCount(0);
    await expect(page).toHaveURL(/\/lab$/);
  });
});

test.describe('a stale script', () => {
  test.use({ apiOptions: labOptions({ scriptAhead: true }), expectedHttpErrors: [`${LAB_API}/scripts/${LAB_IDS.script1}`] });

  test('a save on an old version is 409 and offers a reload; after it the save goes through', async ({ page, api }) => {
    await page.goto(`/lab?script=${LAB_IDS.script1}`);
    const editor = page.getByTestId('sheet-script');
    await expect(editor.getByText('Version 2', { exact: true })).toBeVisible();
    await editor.getByTestId('script-section').first().fill('A new hook');
    await editor.getByTestId('script-save').click();
    const stale = editor.getByTestId('script-stale');
    await expect(stale).toContainText('This script changed since you opened it (now version 3). Reload to see it.');
    await stale.getByRole('button', { name: 'Reload' }).click();
    await expect(editor.getByText('Version 3', { exact: true })).toBeVisible();
    await expect(stale).toHaveCount(0);
    await editor.getByTestId('script-section').first().fill('A new hook');
    await editor.getByTestId('script-save').click();
    await expect.poll(() => api.calls.filter((c) => c.method === 'PATCH').map((c) => (c.body as { base_version: number }).base_version)).toEqual([2, 3]);
    await expect(stale).toHaveCount(0);
  });
});
