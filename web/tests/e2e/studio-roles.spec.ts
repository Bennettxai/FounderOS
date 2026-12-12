import { expect as base, test } from './fixtures';
import { asMember, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C01, role gating: a member's /studio is My work with no composer, and
 * Footage and Team are the 403 view; the header tabs follow the role. A
 * manager gets the chat, and Cmd J on a chat route focuses its composer. A
 * thread that doesn't exist is Page not found.
 */
test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });

  test('/studio is My work with no composer, and the tabs leave out Footage', async ({ page }) => {
    await page.goto('/studio');
    await expect(page.getByTestId('my-work')).toContainText('Studio chat is for reviewers in this version.');
    await expect(page.getByRole('textbox', { name: 'Ask Studio' })).toHaveCount(0);
    await expect(page.locator('[data-studio-composer]')).toHaveCount(0);
    await expect(page.getByTestId('studio-tab-chat')).toBeVisible();
    await expect(page.getByTestId('studio-tab-queue')).toBeVisible();
    await expect(page.getByTestId('studio-tab-calendar')).toBeVisible();
    await expect(page.getByTestId('studio-tab-footage')).toHaveCount(0);
  });

  test('Footage and Team are the 403 view', async ({ page }) => {
    await page.goto('/studio/footage');
    await expect(page.getByTestId('studio-forbidden')).toContainText("Your role can't open Footage. Ask an admin.");
    await page.goto('/studio?sheet=team');
    await expect(page.getByTestId('studio-forbidden')).toContainText("Your role can't open Team. Ask an admin.");
  });
});

test.describe('as a manager', () => {
  test.use({ apiOptions: studioLibrary({}, asMember('manager')) });

  test('the chat and its composer; Cmd J on the chat route focuses the composer', async ({ page }) => {
    await page.goto('/studio');
    const box = page.getByRole('textbox', { name: 'Ask Studio' });
    await expect(box).toBeFocused();
    await expect(page.getByTestId('studio-tab-footage')).toBeVisible();
    await expect(page.getByTestId('my-work')).toHaveCount(0);
    await page.getByTestId('show-chats').click();
    await page.getByTestId('needs-you').click();
    await expect(box).not.toBeFocused();
    await page.keyboard.press('ControlOrMeta+j');
    await expect(box).toBeFocused();
  });
});

test.describe('unknown ids', () => {
  test.use({ apiOptions: studioLibrary() });

  test('a thread that does not exist is Page not found', async ({ page }) => {
    await page.goto('/studio/t/00000000-0000-4000-8000-000000000999');
    await expect(page.getByTestId('thread-not-found')).toContainText('Page not found');
    await expect(page.locator('[data-slot="agent-thread"]')).toHaveCount(0);
  });
});
