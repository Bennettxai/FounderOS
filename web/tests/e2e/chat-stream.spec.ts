import type { Page } from '@playwright/test';
import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';

/**
 * M05-U02, the thread view (§3.2) on the stream: tokens before run.done, a
 * tool row, approvals inline (approve shows the result and the resumed
 * reply; reject needs a reason), the routed badge, errors with Retry.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.use({
  apiOptions: withAgents({ agents: [{ id: 'agent-ada', slug: 'ada', name: 'Ada', role: 'Researcher' }], gatedTools: ['agents_demo_write'], replyDelay: 900 }, { fakes: ['llm'] }),
});

async function openDock(page: Page) {
  // /work has no chat dock (2.2 CR80: the conductor bar takes the bottom centre); Home is /home.
  await page.goto('/home');
  await waitForScreen(page);
  await page.keyboard.press(`${MOD}+j`);
  const dock = page.getByRole('complementary', { name: 'Chat dock' });
  await expect(dock.getByTestId('agent-thread')).toBeVisible();
  return dock;
}

async function send(dock: ReturnType<Page['getByRole']>, text: string) {
  const box = dock.getByRole('textbox', { name: 'Message Team' });
  await box.fill(text);
  await box.press('Enter');
}

test('tokens arrive before run.done, then the reply replaces them', async ({ page }) => {
  const dock = await openDock(page);
  await send(dock, '@ada tell me about the market');
  const streaming = dock.locator('[data-role="assistant"][data-status="streaming"]');
  await expect(streaming).toContainText('stub reply');
  await expect(dock.locator('[data-role="assistant"][data-status="done"]')).toHaveCount(0);
  await expect(dock.locator('[data-role="assistant"][data-status="done"]')).toContainText('stub reply: tell me about the market');
  await expect(streaming).toHaveCount(0);
  // The team reply says who answered and why.
  await expect(dock.getByTestId('routed-badge').last()).toContainText('Routed to Ada');
});

test('a tool row renders', async ({ page }) => {
  const dock = await openDock(page);
  await send(dock, '@ada look it up [[tool:agents_demo_read]]');
  const row = dock.locator('[data-testid="tool-row"][data-tool="agents_demo_read"]');
  await expect(row).toHaveAttribute('data-status', 'ok');
  await expect(row).toContainText('agents_demo_read ran: demo');
});

test('approve shows the result row and the resumed reply', async ({ page }) => {
  const dock = await openDock(page);
  await send(dock, '@ada save it [[tool:agents_demo_write]]');
  const card = dock.getByTestId('approval-card');
  await expect(card).toContainText('Ada wants to run agents_demo_write');
  await expect(card).toContainText('text');
  await expect(dock.locator('[data-testid="tool-row"]')).toHaveAttribute('data-status', 'pending_approval');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(dock.locator('[data-testid="tool-row"]')).toHaveAttribute('data-status', 'ok');
  await expect(card).toContainText('Approved');
  await expect(dock.locator('[data-role="assistant"][data-status="done"]').last()).toContainText('approved and ran');
});

test('reject without a reason is blocked', async ({ page, api }) => {
  const dock = await openDock(page);
  await send(dock, '@ada send it [[tool:agents_demo_write]]');
  const card = dock.getByTestId('approval-card');
  await card.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reject this call' });
  const confirm = dialog.getByRole('button', { name: 'Reject' });
  await expect(confirm).toBeDisabled();
  expect(api.calls.filter((c) => c.url.pathname.endsWith('/reject'))).toHaveLength(0);
  await dialog.getByRole('textbox').fill('Wrong recipient');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(dock.locator('[data-testid="tool-row"]')).toHaveAttribute('data-status', 'rejected');
  await expect(card).toContainText('Rejected: Wrong recipient');
  await expect(dock.locator('[data-role="assistant"][data-status="done"]').last()).toContainText('rejected: Wrong recipient');
});

test('a failed reply keeps the message and offers Retry', async ({ page }) => {
  const dock = await openDock(page);
  await send(dock, '@ada please [[error]]');
  await expect(dock.locator('[data-role="user"]').last()).toContainText('please [[error]]');
  const err = dock.getByTestId('reply-error');
  await expect(err).toContainText('stub error trigger');
  await err.getByRole('button', { name: 'Retry' }).click();
  await expect(dock.locator('[data-role="assistant"][data-status="done"]').last()).toContainText('stub reply');
});
