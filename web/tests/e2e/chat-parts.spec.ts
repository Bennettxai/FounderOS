import { expect, test } from './fixtures';
import { team } from './agents-fixtures';

/** M05-U08: a brain_search tool reply renders citation chips and its sources. */
test.use({ apiOptions: team() });

test('a brain_search reply shows [n] chips and the sources under it', async ({ page }) => {
  await page.goto('/chat');
  const box = page.getByRole('textbox', { name: 'Message Team' });
  await box.fill('@ada what is the price? [[tool:brain_search]]');
  await box.press('Enter');
  const reply = page.getByTestId('cited-reply');
  await expect(reply).toBeVisible();
  await expect(reply.locator('[data-slot="inline-citation"]')).toHaveCount(2);
  await expect(reply.locator('[data-slot="sources"]')).toContainText('Pricing notes');
  await expect(reply.locator('[data-slot="sources"]')).toContainText('Launch plan');
});

test('attachments: pick a file, it uploads, and the message carries it', async ({ page, api }) => {
  await page.goto('/chat');
  await page.getByTestId('attach-input').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('Launch on Friday.') });
  const chips = page.getByTestId('composer-attachments');
  await expect(chips).toContainText('notes.md');
  await expect.poll(() => api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads/attachments')).toBe(true);
  const box = page.getByRole('textbox', { name: 'Message Team' });
  await box.fill('read this');
  await box.press('Enter');
  await expect(page.getByTestId('message-attachments')).toContainText('notes.md');
  await expect(chips).toHaveCount(0);
  const post = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads/thread-team/messages')!;
  expect((post.body as { attachments: string[] }).attachments[0]).toMatch(/\/chat\/.+\/notes\.md$/);
});
