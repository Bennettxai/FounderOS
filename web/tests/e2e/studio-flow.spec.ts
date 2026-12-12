import { expect as base, test } from './fixtures';
import { ask, recordStudio, releaseWorker, scrubTo, startChat, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02 acceptance 2, the whole path in the chat with every fake on: register a
 * Mac (M06 registration, role studio_worker, the fake worker), upload footage
 * and index it; "night shots of me walking, wide" returns a shots card;
 * attach one and ask "start an edit from the Nov 19 shoot with this shot"
 * (one start_edit proposal); Confirm, and the run card streams phases in the
 * thread; "v1 is ready" posts; "play v1" docks it; pause at 0:14 and Enter in
 * Note mode saves a note with a receipt; Undo removes it; a second note
 * stays; "fix that note" makes one request_revision proposal; Confirm twice
 * runs once; the note goes fixing then fixed and v2 posts into the thread;
 * Approve on the edit card gives a receipt and no proposal; place it on the
 * Calendar and run the post from Watch (approval) to posted.
 *
 * The fake worker holds before each version lands (holdWorker), so every
 * in-between state is seen before the test lets it go on.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true, worker: 'ok', holdWorker: true }) });
test.describe.configure({ timeout: 180_000 });

const isApprove = (path: string) => /^\/api\/v1\/fos\/approvals\/[^/]+\/approve$/.test(path);

/** A day three days out (never past, and never the fixture's full 2026-11-25). */
function freeDay(): string {
  const d = new Date();
  d.setDate(d.getDate() + 3);
  const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  if (iso(d) === '2026-11-25') d.setDate(d.getDate() + 1);
  return iso(d);
}

test('register, upload, find, start, watch, note, revise, approve, schedule and post, all from the chat', async ({ page }) => {
  const calls = recordStudio(page);

  await test.step('register a Mac through M06 (role studio_worker) and give it a Studio profile', async () => {
    await page.goto('/studio/queue');
    await page.getByTestId('register-mac').click();
    const d = page.getByTestId('register-mac-dialog');
    await d.getByRole('textbox', { name: 'Name' }).fill('Edit bay');
    await d.getByTestId('register-make').click();
    await expect(d).toContainText("You won't see this again.");
    await d.getByTestId('register-profile').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'joined Studio' })).toBeVisible();
    expect(calls.find((c) => c.path === '/api/v1/fos/compute/machines')?.body).toMatchObject({ name: 'Edit bay', platform: 'macos', role: 'studio_worker' });
  });

  await test.step('upload footage; the fake worker indexes it', async () => {
    await page.getByTestId('studio-tab-footage').click();
    await page.getByRole('tab', { name: 'Sources' }).click();
    await page.getByTestId('upload-input').setInputFiles([{ name: 'walk.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(4096) }]);
    await expect.poll(() => calls.filter((c) => /\/uploads\/[^/]+\/complete$/.test(c.path)).length).toBe(1);
    await page.getByRole('tab', { name: 'Search' }).click();
    await page.getByRole('searchbox', { name: /Search footage/ }).fill('uploaded');
    await expect(page.locator('[data-slot="media-tile"]')).toHaveCount(1);
  });

  const approvals = page.getByTestId('approval-card');
  await test.step('"night shots of me walking, wide" returns shots; attach the new one; start an edit with it', async () => {
    await page.getByTestId('studio-tab-chat').click();
    await startChat(page, 'night shots of me walking, wide');
    const tiles = page.getByTestId('shots-card').getByTestId('shot-tile');
    await expect(tiles.first()).toBeVisible();
    for (const t of await tiles.all()) await expect(t).toHaveAttribute('data-time-of-day', 'night');
    const mine = tiles.filter({ hasText: 'Uploaded walk.mp4' });
    await expect(mine).toHaveCount(1);
    await mine.getByTestId('shot-attach').click();
    await expect(page.getByTestId('attached')).toContainText('Uploads');

    await ask(page, 'start an edit from the Nov 19 shoot with this shot');
    await expect(approvals).toHaveCount(1);
    await expect(approvals).toContainText('Start an edit from Austin Nov 19');
    await expect(approvals.getByTestId('approval-effects')).toContainText(/Uses C00\d\.MP4 \d:\d{2} to \d:\d{2}/);
    await expect(approvals.getByTestId('approval-shot')).toHaveText(/^C00\d\.MP4 \d:\d{2} to \d:\d{2}$/);
    // Nothing runs until Confirm.
    expect(calls.some((c) => c.path === '/api/v1/fos/studio/edits/begin' || c.path === '/api/v1/fos/studio/actions' || isApprove(c.path))).toBe(false);
  });

  const run = page.getByTestId('run-card').first();
  const notice = (text: string) => page.getByTestId('studio-notice').filter({ hasText: text });
  await test.step('Confirm: the run card streams its phases, then "v1 is ready" posts', async () => {
    // Record each step the run line shows. Two phase updates can land in one frame on a busy machine,
    // so one step may never paint; what must hold is that the steps only move forward.
    await page.evaluate(() => {
      const w = window as unknown as { __runSteps: number[] };
      w.__runSteps = [];
      new MutationObserver(() => {
        const m = /step (\d) of 5/.exec(document.querySelector('[data-testid="run-card"] [data-testid="run-line"]')?.textContent ?? '');
        if (m && w.__runSteps.at(-1) !== Number(m[1])) w.__runSteps.push(Number(m[1]));
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await approvals.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByTestId('receipt').filter({ hasText: 'Queued: Austin Nov 19 edit on New Mac.' })).toHaveCount(1);
    await expect(run.getByTestId('run-line')).toContainText('Finishing · step 5 of 5');
    const steps = await page.evaluate(() => (window as unknown as { __runSteps: number[] }).__runSteps);
    expect(steps, 'the run line streams its steps in order').toEqual([...steps].sort((a, b) => a - b));
    expect(steps.length, `steps shown: ${steps.join(', ')}`).toBeGreaterThanOrEqual(3);
    await expect(run).toHaveAttribute('data-outcome', 'open');
    await releaseWorker(page);
    await expect(run).toHaveAttribute('data-outcome', 'done');
    await expect(notice('Austin Nov 19 edit v1 is ready to review')).toHaveCount(1);
  });

  const dock = page.getByTestId('player-dock');
  const marker = (label: string) => dock.getByRole('button', { name: label });
  await test.step('"play v1" docks it; Note mode at 0:14 saves with a receipt; Undo removes it; a second note stays', async () => {
    await ask(page, 'play v1');
    await expect(dock).toHaveAttribute('data-version', '1');
    await expect(page.getByTestId('subject-bar')).toContainText('Austin Nov 19 edit');
    await scrubTo(dock, 14);
    await expect(dock.getByTestId('note-mode')).toContainText('Note at 0:14');
    await dock.getByTestId('note-input').fill('Tighten the open');
    await dock.getByTestId('note-input').press('Enter');
    const first = page.getByTestId('receipt').filter({ hasText: 'Note saved at 0:14.' });
    await expect(first).toHaveCount(1);
    await expect(marker('0:14: Open: Tighten the open')).toBeVisible();
    await first.getByTestId('receipt-undo').click();
    await expect(first.getByText(/^Undone /)).toBeVisible();
    await expect(marker('0:14: Open: Tighten the open')).toHaveCount(0);

    await dock.getByTestId('note-input').fill('Cut the first pause');
    await dock.getByTestId('note-input').press('Enter');
    await expect(marker('0:14: Open: Cut the first pause')).toBeVisible();
    await expect(dock).toContainText('1 open note on v1');
  });

  await test.step('"fix that note": one request_revision proposal; Confirm twice runs once; the note goes fixing then fixed; v2 posts', async () => {
    await ask(page, 'fix that note');
    await expect(approvals).toHaveCount(2);
    const proposal = approvals.last();
    await expect(proposal).toContainText('Request a revision of Austin Nov 19 edit v1');
    expect(calls.filter((c) => isApprove(c.path))).toHaveLength(1);
    await proposal.getByRole('button', { name: 'Confirm' }).dblclick();
    await expect(page.getByTestId('receipt').filter({ hasText: 'Revision requested: 1 note sent.' })).toHaveCount(1);
    expect(calls.filter((c) => isApprove(c.path))).toHaveLength(2);
    await expect(marker('0:14: Fixing: Cut the first pause')).toBeVisible();
    await releaseWorker(page);
    await expect(marker('0:14: Fixed: Cut the first pause')).toBeVisible();
    await expect(notice('Austin Nov 19 edit v2 is ready to review')).toHaveCount(1);
    await expect(page.getByTestId('receipt').filter({ hasText: /^Revision requested/ })).toHaveCount(1);
  });

  let editId = '';
  await test.step('Approve on the edit card: a receipt and no proposal', async () => {
    const card = page.locator('[data-testid="studio-tool"]', { has: notice('Austin Nov 19 edit v2 is ready to review') }).getByTestId('edit-card');
    editId = (await card.getAttribute('data-edit'))!;
    await card.getByTestId('card-approve').click();
    await expect(card.getByTestId('stage-chip')).toHaveText('Finished');
    await expect(page.getByTestId('receipt').filter({ hasText: 'Austin Nov 19 edit approved.' })).toHaveCount(1);
    await expect(approvals).toHaveCount(2);
    expect(calls.filter((c) => isApprove(c.path))).toHaveLength(2);
  });

  await test.step('place it on the Calendar', async () => {
    const day = freeDay();
    // Tall enough for the grid and the Not placed tray together: dragTo scrolls the tray in first, which can
    // push a first-week cell under the sticky top bar (a day 3 days out lands there near a month's start).
    await page.setViewportSize({ width: 1280, height: 1200 });
    await page.goto(`/studio/calendar?month=${day.slice(0, 7)}`);
    const cal = page.locator('[data-slot="content-calendar"]');
    const tray = cal.locator('[data-slot="calendar-unplaced"]');
    const cell = cal.locator(`[data-date="${day}"]`);
    await tray.getByRole('button', { name: /^Austin Nov 19 edit/ }).dragTo(cell);
    await expect(cell).toContainText('Austin Nov 19 edit');
    expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v1/fos/studio/entries')?.body).toMatchObject({ edit_id: editId, day });
  });

  await test.step('run the post from Watch: the approval, then posted', async () => {
    await page.goto(`/studio/videos/${editId}`);
    await page.getByTestId('watch-post').click();
    const d = page.getByTestId('post-dialog');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Austin at night');
    await d.getByTestId('post-submit').click();
    const review = d.getByTestId('post-review');
    await expect(review).toContainText('"caption": "Austin at night"');
    await review.getByRole('button', { name: 'Approve and post' }).click();
    const bar = page.getByTestId('post-run-bar');
    await expect(bar).toHaveAttribute('data-status', 'posted');
    await expect(bar.getByTestId('post-links').getByRole('link', { name: 'Instagram post' })).toBeVisible();
  });
});
