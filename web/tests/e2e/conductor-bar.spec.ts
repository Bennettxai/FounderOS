// A-01 in C's conductor bar frame (C-66): / focuses the composer, a message
// streams its reply, and the bar expands to the conductor thread. C's canvas
// mock serves /work's space; the agents mock answers POST /threads with a
// context_key and streams the stub reply.
import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';

test.use({ apiOptions: withAgents({ agents: [], replyDelay: 900 }, { fakes: ['llm'] }) });

test('sends and streams in Ask', async ({ page, api }) => {
  await page.goto('/work');
  await waitForScreen(page);
  const bar = page.locator('[data-conductor-bar]');
  const box = bar.getByRole('textbox', { name: 'Message the Conductor' });
  await expect(box).toBeVisible();
  await page.keyboard.press('/');
  await expect(box).toBeFocused();
  await box.fill('what needs me today');
  await box.press('Enter');
  const reply = bar.getByTestId('conductor-reply');
  await expect(reply).toHaveAttribute('data-status', 'streaming');
  await expect(reply).toContainText('stub reply');
  await expect(reply).toHaveAttribute('data-status', 'done');
  await expect(reply).toContainText('stub reply: what needs me today');
  // The private conductor thread for this space.
  const open = api.calls.find((c) => c.method === 'POST' && c.url.pathname.endsWith('/fos/threads'));
  expect(open).toBeTruthy();
  // Expand to the thread: the history in M05's thread view.
  await bar.getByRole('button', { name: 'Expand to the conductor thread' }).click();
  await expect(bar.getByTestId('agent-thread')).toBeVisible();
  await expect(bar.locator('[data-role="user"]').last()).toContainText('what needs me today');
});
