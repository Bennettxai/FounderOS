import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/**
 * W05-17 (D4): /agents manages and /chat talks. The roster has no thread pane
 * and no composer; Message opens /chat on the agent's direct thread, made
 * once; New chat lists agents with their avatars; /chat edits no agent.
 */
test.use({ apiOptions: team() });

test('no composer on /agents', async ({ page }) => {
  await page.goto('/agents');
  await expect(page.getByTestId('agent-card').first()).toBeVisible();
  const main = page.locator('main');
  await expect(main.getByTestId('agent-thread')).toHaveCount(0);
  await expect(main.locator('[data-slot="message-scroller"]')).toHaveCount(0);
  await expect(main.getByRole('textbox', { name: /^Message / })).toHaveCount(0);
  for (const tab of ['Review', 'Tasks', 'Schedules', 'Activity']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(main.getByTestId('agent-thread')).toHaveCount(0);
  }
});

test('message from roster opens chat', async ({ page }) => {
  await page.goto('/agents');
  await page.getByTestId('agent-card').filter({ hasText: 'Bo' }).getByTestId('agent-message').click();
  await expect(page).toHaveURL(/\/chat\?thread=thread-\d+/);
  await expect(page.getByTestId('thread-header')).toContainText('Direct chat');
  await expect(page.getByTestId('agent-thread')).toHaveAttribute('aria-label', 'Chat: Bo');
  await expect(page.locator('[data-testid="rail-thread"][data-kind="direct"] [data-agent-avatar]')).toHaveAttribute('data-agent-id', 'agent-bo');
  // From the sheet header too.
  await page.goto('/agents?agent=agent-cy');
  await page.getByTestId('sheet-message').click();
  await expect(page.getByTestId('agent-thread')).toHaveAttribute('aria-label', 'Chat: Cy');
});

test('message makes the thread once', async ({ page, api }) => {
  await page.goto('/agents');
  await page.getByTestId('agent-card').filter({ hasText: 'Ada' }).getByTestId('agent-message').click();
  await expect(page).toHaveURL(/\/chat\?thread=/);
  const first = new URL(page.url()).searchParams.get('thread');
  await page.goto('/agents');
  await page.getByTestId('agent-card').filter({ hasText: 'Ada' }).getByTestId('agent-message').click();
  await expect(page).toHaveURL(/\/chat\?thread=/);
  expect(new URL(page.url()).searchParams.get('thread')).toBe(first);
  await expect(page.locator('[data-testid="rail-thread"][data-kind="direct"]')).toHaveCount(1);
  const posts = api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads');
  expect(posts.map((c) => c.body)).toEqual([
    { kind: 'direct', agent_id: 'agent-ada' },
    { kind: 'direct', agent_id: 'agent-ada' },
  ]);
});

test('new chat picker shows avatars', async ({ page }) => {
  await page.goto('/chat');
  await page.getByTestId('new-chat').click();
  const rows = page.getByTestId('new-chat-agent');
  await expect(rows.first()).toBeVisible();
  const n = await rows.count();
  expect(n).toBeGreaterThanOrEqual(5);
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i);
    await expect(row.locator('[data-agent-avatar]')).toHaveCount(1);
    expect(await row.locator('[data-agent-avatar]').getAttribute('data-agent-id')).toBe(await row.getAttribute('data-agent-id'));
  }
  // /chat edits no agent: no avatar picker or agent form here.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('avatar-edit')).toHaveCount(0);
  await expect(page.getByTestId('agent-form')).toHaveCount(0);
});
