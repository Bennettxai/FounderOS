import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';
import { team } from './agents-fixtures';

/**
 * M05-U04, /chat (§3.3): the Conversations rail (Team pinned first, then
 * direct chats newest first, search, New chat), the memory toggle and Save
 * to brain now, and the narrow-window two-view layout with a back button.
 */
test.describe('with a team', () => {
  test.use({ apiOptions: team() });

  test('the rail pins Team first; New chat opens a direct chat', async ({ page }) => {
    await page.goto('/chat');
    await waitForScreen(page);
    const rail = page.getByTestId('chat-rail');
    await expect(rail.getByTestId('rail-thread')).toHaveCount(1);
    await expect(rail.getByTestId('rail-thread').first()).toHaveAttribute('data-kind', 'team');
    await expect(page.getByTestId('chats-empty')).toContainText('No direct chats yet. Start one with New chat.');
    await page.getByTestId('new-chat').click();
    await page.getByTestId('new-chat-agent').filter({ hasText: 'Bo' }).click();
    await expect(page).toHaveURL(/thread=/);
    await expect(page.getByTestId('thread-header')).toContainText('Direct chat');
    const box = page.getByRole('textbox', { name: 'Message Bo' });
    await box.fill('hello Bo');
    await box.press('Enter');
    await expect(page.locator('[data-role="assistant"][data-status="done"]')).toContainText('stub reply: hello Bo');
    await expect(rail.getByTestId('rail-thread')).toHaveCount(2);
    await expect(rail.getByTestId('rail-thread').first()).toHaveAttribute('data-kind', 'team');
    await expect(rail.getByTestId('rail-thread').nth(1)).toContainText('Bo');
    // Search filters on the client.
    await rail.getByRole('searchbox', { name: 'Search chats' }).fill('zzz');
    await expect(rail.getByTestId('rail-thread')).toHaveCount(0);
    await rail.getByRole('searchbox', { name: 'Search chats' }).fill('bo');
    await expect(rail.getByTestId('rail-thread')).toHaveCount(1);
  });

  test('memory toggle and Save to brain now', async ({ page, api }) => {
    await page.goto('/chat');
    await expect(page.getByTestId('memory-toggle')).toBeChecked();
    await page.getByTestId('save-to-brain').click();
    await expect.poll(() => api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads/thread-team/commit')).toBe(true);
    await page.getByTestId('memory-toggle').click();
    await expect(page.getByTestId('memory-toggle')).not.toBeChecked();
    await expect(page.getByTestId('save-to-brain')).toBeDisabled();
    await expect.poll(() => api.calls.some((c) => c.method === 'PATCH' && c.url.pathname === '/api/v1/fos/threads/thread-team')).toBe(true);
    const patch = api.calls.find((c) => c.method === 'PATCH' && c.url.pathname === '/api/v1/fos/threads/thread-team');
    expect((patch!.body as { memory_enabled: boolean }).memory_enabled).toBe(false);
  });

  test('the rail collapses and remembers it', async ({ page }) => {
    await page.goto('/chat');
    await expect(page.getByTestId('chat-rail')).toBeVisible();
    await page.getByTestId('rail-toggle').click();
    await expect(page.getByTestId('chat-rail')).toBeHidden();
    await page.reload();
    await expect(page.getByTestId('chat-rail')).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('fos-chat-rail'))).toBe('closed');
  });
});

// A narrow desktop window (under 768 px): below 600 px the phone shell's own Chats takes over (phone/chats.spec.ts).
test.describe('at 700 px', () => {
  test.use({ apiOptions: team(), viewport: { width: 700, height: 844 } });

  test('the rail and the thread are two views with a back button', async ({ page }) => {
    await page.goto('/chat');
    await expect(page.getByTestId('chats')).toHaveAttribute('data-view', 'rail');
    await page.getByTestId('new-chat').click();
    await page.getByTestId('new-chat-agent').filter({ hasText: 'Cy' }).click();
    await expect(page.getByTestId('chats')).toHaveAttribute('data-view', 'thread');
    await expect(page.getByTestId('chat-rail')).toBeHidden();
    await page.getByTestId('chat-back').click();
    await expect(page.getByTestId('chats')).toHaveAttribute('data-view', 'rail');
    await expect(page.getByTestId('chat-rail')).toBeVisible();
  });
});

test.describe('no agents yet', () => {
  test.use({ apiOptions: withAgents({}, { fakes: ['llm'] }) });

  test('only the team thread; the Conductor answers', async ({ page }) => {
    await page.goto('/chat');
    await expect(page.getByTestId('chats-empty')).toContainText('the Conductor answers');
    const box = page.getByRole('textbox', { name: 'Message Team' });
    await box.fill('hi');
    await box.press('Enter');
    await expect(page.locator('[data-role="assistant"][data-status="done"]')).toContainText('stub reply: hi');
  });
});
