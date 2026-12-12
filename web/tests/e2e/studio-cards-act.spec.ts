import { expect as base, test } from './fixtures';
import { recordStudio, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C13, card buttons and write commands are Brody's own actions: they run
 * directly with a receipt and never make a proposal. Approve on a card moves
 * the edit to Finished; /revise on a cloud worker shows the spend gate's
 * cost line once (412), then runs.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }), expectedHttpErrors: ['/api/v1/fos/studio/actions'] });

type Body = { tool: string; via: string; confirm?: boolean; args: Record<string, unknown> };

test('Approve on a card moves the edit to Finished, with a receipt and no proposal', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?about=edit:e-austin-teaser');
  await startChat(page, 'play v1');
  const card = page.getByTestId('edit-card').last();
  await expect(card).toContainText('Austin teaser');
  await expect(card.getByTestId('stage-chip')).toHaveText('Review');
  await card.getByTestId('card-approve').click();
  await expect(card.getByTestId('stage-chip')).toHaveText('Finished');
  await expect(page.getByTestId('receipt').filter({ hasText: 'Austin teaser approved.' })).toHaveCount(1);
  await expect(page.getByTestId('approval-card')).toHaveCount(0);
  const acts = calls.filter((c) => c.path === '/api/v1/fos/studio/actions').map((c) => c.body as Body);
  expect(acts).toHaveLength(1);
  expect(acts[0]).toMatchObject({ tool: 'studio_approve', via: 'card', args: { edit: 'e-austin-teaser' } });
  expect(calls.some((c) => c.path.startsWith('/api/v1/fos/approvals/'))).toBe(false);
});

test('/revise on a cloud worker shows the cost line once, then runs', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?about=edit:e-austin');
  await startChat(page, 'which notes are still open?');
  await expect(page.getByTestId('notes-card')).toBeVisible();
  await page.getByTestId('commands-open').click();
  await page.getByTestId('cmd-revise').click();
  const dialog = page.getByTestId('revision-dialog');
  await expect(dialog).toContainText('Request revision (2 open notes)');
  await dialog.locator('[data-slot="computer-picker"] [role="radio"]', { hasText: 'Studio worker 2' }).click();
  await dialog.getByTestId('revision-submit').click();
  const confirm = page.getByTestId('confirm-cost');
  await expect(confirm.getByTestId('confirm-line')).toHaveText('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)');
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested: 2 notes sent.' })).toHaveCount(1);
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  const revs = calls.filter((c) => c.path === '/api/v1/fos/studio/actions').map((c) => c.body as Body);
  expect(revs).toHaveLength(2);
  expect(revs[0]).toMatchObject({ tool: 'studio_request_revision', via: 'command', confirm: false, args: { edit: 'e-austin', version: 3, worker: 'w-cloud' } });
  expect(revs[1]).toMatchObject({ tool: 'studio_request_revision', via: 'command', confirm: true });
  await expect(page.getByTestId('approval-card')).toHaveCount(0);
});
