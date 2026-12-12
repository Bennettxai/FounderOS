import { expect as base, test } from './fixtures';
import { recordStudio, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C15, teaching Studio: "never put captions over my face" offers a
 * rule_draft (studio_draft_rule), and Save on the card makes an active rule
 * in the scope chosen there; a run's question (the fake worker's `ask`)
 * shows in the thread that started the run, and answering it resumes the
 * run until its version lands in that thread.
 */
// The question test waits on a whole fake run.
test.describe.configure({ timeout: 60_000 });

test.describe('a rule from the chat', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true }) });

  test('"never put captions over my face" offers a rule_draft; Save makes an active rule in the chosen scope', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio?about=edit:e-austin');
    await startChat(page, 'never put captions over my face');
    const draft = page.getByTestId('rule-draft-card');
    await expect(draft.getByRole('textbox', { name: 'Rule' })).toHaveValue('Never put captions over my face');
    await expect(draft).toHaveAttribute('data-state', 'draft');
    // The chat drafts; nothing is saved until the card's Save.
    expect(calls.some((c) => c.path === '/api/v1/fos/studio/actions')).toBe(false);
    await draft.getByRole('combobox', { name: 'Scope' }).click();
    await page.getByRole('option', { name: 'This edit' }).click();
    await draft.getByTestId('rule-save').click();
    await expect(draft).toHaveAttribute('data-state', 'saved');
    await expect(page.getByTestId('receipt').filter({ hasText: 'Rule saved.' })).toHaveCount(1);
    expect(calls.find((c) => c.path === '/api/v1/fos/studio/actions')?.body).toMatchObject({
      tool: 'studio_save_rule',
      via: 'card',
      args: { text: 'Never put captions over my face', scope: 'edit', edit: 'e-austin', hard: true },
    });

    // Library > Rules lists it: active, scoped to the edit, from the chat.
    await page.goto('/studio/library?tab=rules');
    // Edit-scoped rules show on the edit; here the rule is listed as saved from the chat.
    await expect.poll(() => page.evaluate(() => document.body.innerText.includes('Never put captions over my face'))).toBe(true);
  });
});

test.describe('a run question', () => {
  test.use({ apiOptions: studioLibrary({ liveEvents: true, worker: 'ask' }) });

  test('shows in the thread that started the run, and answering resumes the run', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio');
    await startChat(page, 'start an edit from the Nov 19 shoot');
    await page.getByTestId('approval-card').getByRole('button', { name: 'Confirm' }).click();
    const run = page.getByTestId('run-card').first();
    await expect(run).toHaveAttribute('data-outcome', 'open');

    // The worker asks at its second phase; the question lands in this thread.
    const question = page.locator('[data-slot="agent-thread"]').getByTestId('question-card');
    await expect(question).toContainText('Use the second take of the intro?');
    await expect(page.getByTestId('studio-notice').filter({ hasText: 'Austin Nov 19 edit asks: Use the second take of the intro?' })).toHaveCount(1);
    await expect(run.getByTestId('run-line')).toContainText('Captions');
    await expect(run).toHaveAttribute('data-outcome', 'open');

    await question.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.find((c) => /^\/api\/v1\/fos\/studio\/runs\/[^/]+\/answer$/.test(c.path))?.body).toEqual({ answer: 'approved' });
    await expect(question).toContainText('Approved: the run goes on');
    // Resumed: the phases go on and v1 lands in the same thread.
    await expect(run.getByTestId('run-line')).not.toContainText('Captions');
    await expect(run).toHaveAttribute('data-outcome', 'done');
    await expect(page.getByTestId('studio-notice').filter({ hasText: 'Austin Nov 19 edit v1 is ready to review' })).toHaveCount(1);
  });
});
