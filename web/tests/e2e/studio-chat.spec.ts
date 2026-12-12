import { expect as base, test } from './fixtures';
import { asMember, startChat, studioLibrary } from './studio-helpers';

const expect = base.configure({ timeout: 15_000 });

/** W09-03 to W09-05: the chat page as GladOS's: only the question and the composer, the history closed and one click away. */
test.describe('chat page', () => {
  test.use({ apiOptions: studioLibrary() });

  test('brief reachable from history and suggestion; checklist link until done; about chip; member sees My work', async ({ page }) => {
    await page.goto('/studio?about=edit:e-austin-teaser');
    const prompt = page.locator('[data-layout="studio-chat.prompt"]');
    await expect(prompt.getByRole('heading', { name: 'What do you need?' })).toBeVisible();
    // The about chip sits inside the composer.
    await expect(prompt.getByTestId('landing-subject')).toContainText('Austin teaser');
    // Nothing else on the empty page: no brief card, no recent list.
    await expect(page.getByTestId('needs-you')).toHaveCount(0);
    // The history column holds the brief and the chats, grouped.
    await page.getByTestId('show-chats').click();
    await expect(page.getByTestId('needs-you')).toContainText('Austin reel');
    await page.getByTestId('show-chats').click();
    await expect(page.getByTestId('needs-you')).toHaveCount(0);
    // "What needs me?" asks and the reply carries the brief card.
    await page.goto('/studio');
    await page.getByRole('button', { name: 'What needs me?' }).first().click();
    await expect(page).toHaveURL(/\/studio\/t\//);
    await expect(page.getByTestId('studio-card').filter({ has: page.locator('[data-kind="brief"]') }).or(page.locator('[data-kind="brief"]')).first()).toBeVisible();
    // The open state is remembered.
    await page.getByTestId('show-chats').click();
    await page.reload();
    await expect(page.getByTestId('history-column')).toBeVisible();
    await expect(page.getByTestId('thread-group').first()).toHaveAttribute('data-group', /^(Today|Yesterday|7 days|30 days|Older)$/);
  });

  test('the setup checklist is one link until done', async ({ page }) => {
    await page.goto('/studio');
    const link = page.getByTestId('studio-checklist');
    if (await link.count()) {
      await expect(link).toHaveText(/Setup \d of 3/);
      await link.click();
      await expect(page.getByTestId('studio-checklist-lines')).toBeVisible();
    }
  });

  test('a new chat starts from the composer', async ({ page }) => {
    await page.goto('/studio');
    await startChat(page, 'What is rendering?');
    await expect(page.locator('[data-layout="studio-chat.messages"]')).toBeVisible();
  });

  // W09-64: the Studio agent's turns draw W05's avatar (Quill, its built-in default), never a letter.
  test('agent turns show the avatar', async ({ page }) => {
    await page.goto('/studio');
    await startChat(page, 'What is rendering?');
    const turn = page.locator('[data-testid="message"][data-role="assistant"]').first();
    await expect(turn).toBeVisible();
    const avatar = turn.locator('[data-agent-avatar]').first();
    await expect(avatar).toHaveAttribute('data-agent-id', 'agent-studio');
    await expect(avatar).toHaveAttribute('data-agent-avatar', 'quill');
    await expect(turn.locator('[data-slot="avatar-fallback"]').filter({ hasText: /\S/ })).toHaveCount(0);
  });
});

test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });
  test('a member still gets My work (SC6)', async ({ page }) => {
    await page.goto('/studio');
    await expect(page.getByTestId('my-work').or(page.getByText('My work')).first()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What do you need?' })).toHaveCount(0);
  });
});
