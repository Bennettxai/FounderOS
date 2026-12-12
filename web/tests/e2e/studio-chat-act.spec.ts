import { expect as base, test } from './fixtures';
import { ask, recordStudio, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-C17, the chat's P2 acceptance on the fixture: "the hook drags, cut the
 * first pause" makes one studio_request_revision proposal; nothing runs until
 * Confirm; Confirm twice runs once; with a shot attached, "swap the B-roll at
 * 0:14 for this" makes one proposal carrying the shot, its time in and out,
 * and 0:14. (The live intent eval is M02-T03-live.)
 *
 * M02-C11, Studio's approval renderer (§7.3) on those proposals: the summary
 * and effects, each target (a batch lists all), each shot (clip, time in and
 * out, at), the style change, the cost line only when known, the exact args
 * one tap away; Confirm and Reject are M05's flow, unchanged.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true }) });
// A confirmed revision waits on a whole fake run.
test.describe.configure({ timeout: 60_000 });

const isApprove = (path: string) => /^\/api\/v1\/fos\/approvals\/[^/]+\/approve$/.test(path);
const isReject = (path: string) => /^\/api\/v1\/fos\/approvals\/[^/]+\/reject$/.test(path);

test('"the hook drags, cut the first pause" makes one proposal; nothing runs until Confirm; Confirm twice runs once', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?about=edit:e-austin');
  await startChat(page, 'the hook drags, cut the first pause');
  const proposal = page.getByTestId('approval-card');
  await expect(proposal).toHaveCount(1);
  // Studio's renderer, not M05's default card.
  await expect(proposal).toHaveAttribute('data-renderer', 'module');
  const card = proposal.getByTestId('studio-approval');
  await expect(card).toHaveAttribute('data-kind', 'studio.request_revision');
  await expect(card.locator('[data-slot="confirmation"]')).toHaveAttribute('aria-label', 'Request a revision of Austin reel v3');
  await expect(card.getByTestId('approval-effects')).toContainText('Starts a render on the mini');
  await expect(card.getByTestId('approval-effects')).toContainText('The edit goes back to In progress');
  await expect(card.getByTestId('approval-target')).toHaveText(['Austin reel v3']);
  // No cost is known for the Mac, so there is no cost line.
  await expect(card.getByTestId('approval-cost')).toHaveCount(0);
  await expect(card.getByTestId('approval-shot')).toHaveCount(0);
  await expect(card.getByTestId('approval-style')).toHaveCount(0);
  // The exact args, one tap away.
  await card.getByTestId('approval-args-toggle').click();
  await expect(card.locator('[data-slot="collapsible-content"]')).toContainText('"ask": "the hook drags, cut the first pause"');
  await expect(page.locator('[data-testid="tool-row"][data-tool="studio_request_revision"]')).toHaveAttribute('data-status', 'pending_approval');

  // Nothing ran: no action, no approval decided, the notes are still open.
  expect(calls.some((c) => c.path === '/api/v1/fos/studio/actions' || isApprove(c.path))).toBe(false);
  await ask(page, 'which notes are still open?');
  await expect(page.getByTestId('notes-card').last().getByTestId('note-row')).toHaveCount(2);
  for (const row of await page.getByTestId('notes-card').last().getByTestId('note-row').all()) await expect(row).toHaveAttribute('data-status', 'open');

  // Confirm twice: the card takes the first and is busy for the second.
  await card.getByRole('button', { name: 'Confirm' }).dblclick();
  await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested: 2 notes sent.' })).toHaveCount(1);
  expect(calls.filter((c) => c.method === 'POST' && isApprove(c.path))).toHaveLength(1);
  await expect(page.locator('[data-testid="tool-row"][data-tool="studio_request_revision"]')).toHaveAttribute('data-status', 'ok');
  // One revision: its two notes sent once, and one new version back from the worker.
  await expect(page.getByTestId('studio-notice').filter({ hasText: 'Austin reel v4 is ready to review' })).toHaveCount(1);
  await expect(page.getByTestId('studio-notice').filter({ hasText: /Austin reel v\d is ready to review/ })).toHaveCount(1);
  await expect(page.getByTestId('receipt').filter({ hasText: /^Revision requested/ })).toHaveCount(1);
  expect(calls.filter((c) => c.method === 'POST' && isApprove(c.path))).toHaveLength(1);
});

test('with a shot attached, "swap the B-roll at 0:14 for this" makes one proposal carrying the shot, its time in and out, and 0:14', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?about=edit:e-austin');
  await startChat(page, 'night shots of me in Austin, wide');
  const tile = page.getByTestId('shots-card').getByTestId('shot-tile').nth(1);
  const shotId = await tile.getAttribute('data-shot');
  const [tin, tout] = (await tile.getByTestId('shot-times').innerText()).split(' · ')[0]!.split(' to ');
  await tile.getByTestId('shot-attach').click();
  await expect(page.getByTestId('attached')).toContainText(`Austin Nov 19 ${tin}`);

  await ask(page, 'swap the B-roll at 0:14 for this');
  const proposal = page.getByTestId('approval-card');
  await expect(proposal).toHaveCount(1);
  const card = proposal.getByTestId('studio-approval');
  await expect(card.locator('[data-slot="confirmation"]')).toHaveAttribute('aria-label', 'Request a revision of Austin reel v3');
  // The shot: its clip, its time in and out, and where it goes.
  const shot = card.getByTestId('approval-shot');
  await expect(shot).toHaveCount(1);
  await expect(shot).toHaveAttribute('data-shot', shotId!);
  await expect(shot).toHaveText(new RegExp(`^C00\\d\\.MP4 ${tin} to ${tout} · at 0:14$`));
  await expect(card.getByTestId('approval-effects')).toContainText(new RegExp(`Brings in C00\\d\\.MP4 ${tin} to ${tout} at 0:14`));
  await card.getByTestId('approval-args-toggle').click();
  const args = card.locator('[data-slot="collapsible-content"]');
  await expect(args).toContainText(`"shot_id": "${shotId}"`);
  await expect(args).toContainText('"at_ms": 14000');
  expect(calls.some((c) => c.path === '/api/v1/fos/studio/actions' || isApprove(c.path))).toBe(false);

  // Confirmed, it runs once: the open notes and the shot go to the worker, and v4 comes back.
  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested: 2 notes sent.' })).toHaveCount(1);
  await expect(page.getByTestId('studio-notice').filter({ hasText: 'Austin reel v4 is ready to review' })).toHaveCount(1);
});

test('a style change on the cloud worker shows the style and the cost line; Confirm runs it through M05', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?about=edit:e-austin');
  await startChat(page, 'revise it in the Night vlog style on the cloud worker');
  const card = page.getByTestId('approval-card').getByTestId('studio-approval');
  await expect(card.getByTestId('approval-style')).toContainText('Changes the style to Night vlog');
  await expect(card.getByTestId('approval-effects')).toContainText('Changes the style (an admin or owner must confirm)');
  await expect(card.getByTestId('approval-cost')).toContainText('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)');
  await expect(card.locator('[data-slot="confirmation"]')).toContainText('$0.40');
  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested: 2 notes sent.' })).toHaveCount(1);
  await expect(card).toHaveAttribute('data-status', 'approved');
  expect(calls.filter((c) => isApprove(c.path))).toHaveLength(1);
  // The spend gate's 412 is the proposal's cost line: Confirm doesn't ask again.
  await expect(page.getByTestId('confirm-cost')).toHaveCount(0);
});

test('a batch lists every target; Reject asks M05 for a reason and runs nothing', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio');
  await startChat(page, 'approve both Austin reels');
  const card = page.getByTestId('approval-card').getByTestId('studio-approval');
  await expect(card).toHaveAttribute('data-kind', 'studio.approve');
  await expect(card.locator('[data-slot="confirmation"]')).toHaveAttribute('aria-label', 'Approve 2 videos');
  await expect(card.getByTestId('approval-target')).toHaveText(['Austin reel v3', 'Austin teaser v1']);
  await expect(card.getByTestId('approval-effects')).toContainText('Austin reel moves to Finished');
  await expect(card.getByTestId('approval-effects')).toContainText('Austin teaser moves to Finished');
  await card.getByRole('button', { name: 'Reject' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reject this call' });
  await expect(dialog.getByRole('button', { name: 'Reject' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('Not now');
  await dialog.getByRole('button', { name: 'Reject' }).click();
  await expect(card).toHaveAttribute('data-status', 'rejected');
  await expect(card).toContainText('Rejected: Not now');
  expect(calls.find((c) => isReject(c.path))?.body).toEqual({ reason: 'Not now' });
  expect(calls.some((c) => isApprove(c.path) || c.path === '/api/v1/fos/studio/actions')).toBe(false);
});
