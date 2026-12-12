import type { Page } from '@playwright/test';
import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';
import { idea } from './mocks/studio';

/**
 * R4: a module's renderer draws its system notices and receipts in chat
 * (Studio's receipt with Undo while undo_until is ahead), and
 * registerApprovalRenderer draws a module's own approval card.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/** Move inside the app through the rail's Apps drawer (2.2 CR80: 2.1's sidebar links are Apps rows). */
async function openFromApps(page: Page, id: string) {
  await page.getByRole('navigation', { name: 'FounderOS navigation' }).getByRole('button', { name: 'Apps', exact: true }).click();
  await page.locator(`[data-testid="apps-drawer"] [data-app-row="${id}"] [data-row-open]`).click();
}
const later = new Date(Date.now() + 10 * 60_000).toISOString();

test.use({
  apiOptions: withAgents(
    {
      teamMessages: [
        { role: 'receipt', content: 'Note saved.', parts: [{ type: 'receipt', action_id: 'act-1', tool: 'studio_add_note', ok: true, summary: 'Note saved at 0:14.', undo_until: later }] },
        { role: 'receipt', content: 'Old note.', parts: [{ type: 'receipt', action_id: 'act-0', tool: 'studio_add_note', ok: true, summary: 'Note saved at 0:02.', undo_until: '2026-01-01T00:00:00Z' }] },
        { role: 'system', content: 'A plain system line.' },
      ],
    },
    { fakes: ['llm'] },
  ),
});

test('a Studio receipt with Undo renders through its renderer in the team thread', async ({ page }) => {
  // Studio's frame registers its renderers (M02) when it loads; moving to
  // /chat inside the app keeps them, and the team thread then uses them.
  await page.goto('/studio/queue');
  await waitForScreen(page);
  await openFromApps(page, 'chat');
  await expect(page).toHaveURL(/\/chat$/);
  const chat = page.getByTestId('chats');
  const rendered = chat.locator('[data-rendered="module"][data-tool="studio_add_note"]');
  await expect(rendered).toHaveCount(2);
  const live = rendered.filter({ hasText: 'Note saved at 0:14.' });
  await expect(live.getByTestId('studio-receipt')).toBeVisible();
  await expect(live.getByRole('button', { name: /Undo/ })).toBeVisible();
  // Past its window, no Undo.
  const old = rendered.filter({ hasText: 'Note saved at 0:02.' });
  await expect(old.getByTestId('studio-receipt')).toBeVisible();
  await expect(old.getByRole('button', { name: /Undo/ })).toHaveCount(0);
  // A system message nobody renders stays plain text.
  await expect(chat.locator('[data-role="system"]').filter({ hasText: 'A plain system line.' })).toBeVisible();
});

test("a module's approval renderer draws its card, with the default as the fallback", async ({ page }) => {
  // /work has no chat dock (2.2 CR80: the conductor bar takes the bottom centre); Home is /home.
  await page.goto('/home');
  await waitForScreen(page);
  await page.evaluate(() => {
    const reg = (globalThis as unknown as { __fosRegisterApprovalRenderer: (k: string, c: (p: { card: { summary: string } }) => string) => void }).__fosRegisterApprovalRenderer;
    reg('agents_demo_write', ({ card }) => `Module approval: ${card.summary}`);
  });
  await page.keyboard.press(`${MOD}+j`);
  const dock = page.getByRole('complementary', { name: 'Chat dock' });
  const box = dock.getByRole('textbox', { name: 'Message Team' });
  await box.fill('write it [[tool:agents_demo_write]]');
  await box.press('Enter');
  const card = dock.getByTestId('approval-card');
  await expect(card).toHaveAttribute('data-renderer', 'module');
  await expect(card).toContainText('Module approval: Conductor wants to run agents_demo_write');
});

/** W09-08: Studio's idea and idea_list cards, drawn through registerToolRenderer in any thread. */
test.describe('Studio idea cards', () => {
  const part = (tool: string, summary: string, card: unknown) => ({ type: 'tool', run_id: 'run-i', step: 1, tool, class: 'read', args: {}, args_summary: '', status: 'ok', summary, links: [], card });
  // A tool row, as the Studio run writes it (the agents mock's type lists the roles people write).
  const TOOL = 'tool' as 'assistant';
  const night = idea('idea-n', 'Night routine in Austin', { tags: ['routines', 'austin'], used_count: 2 });
  test.use({
    apiOptions: withAgents(
      {
        teamMessages: [
          { role: TOOL, content: '2 ideas.', parts: [part('studio_search_ideas', '2 ideas.', { kind: 'idea_list', filter: { q: 'night' }, items: [night, idea('idea-g', 'Gym then edit')], index: 'postgres', oe: null, more: false })] },
          { role: TOOL, content: 'Idea saved.', parts: [part('studio_capture_idea', 'Idea saved.', { kind: 'idea', idea: night, looks_like: [] })] },
        ],
      },
      { fakes: ['llm'] },
    ),
  });

  test('idea and idea_list cards', async ({ page }) => {
    // Cold routes compile on first visit under parallel workers: allow 15 s.
    const slow = expect.configure({ timeout: 15_000 });
    await page.goto('/studio/queue');
    await waitForScreen(page);
    await openFromApps(page, 'chat');
    const chat = page.getByTestId('chats');
    const list = chat.getByTestId('idea-list-card');
    await slow(list).toContainText('Night routine in Austin');
    await slow(list).toContainText('Gym then edit');
    await slow(list.getByTestId('idea-index')).toHaveText('Keyword');
    const card = chat.getByTestId('idea-card');
    await slow(card).toContainText('Night routine in Austin');
    await slow(card).toContainText('routines');
    await slow(card.getByRole('button', { name: 'Make again' })).toBeVisible();
  });
});
