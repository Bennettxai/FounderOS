import { expect as base, test } from './fixtures';
import { recordStudio, releaseWorker, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02 acceptance 3, the grade handoff: a fake cloud worker plus a fake Mac
 * with `grade`. An edit of an ungraded shoot begun on the cloud worker is
 * claimed there and asks for its grade; the parent is held while the grade
 * job runs on the Mac (job.tgz up, graded.tgz down: W05's test_handoff.py
 * and Go's TestGradeHandoffEndToEnd cover the bytes); when the grade is
 * done the parent resumes on the cloud worker and v1 lands in Review.
 *
 * The fake worker holds before the grade finishes and before the version
 * lands (holdWorker), so the held state is seen before the test lets it go.
 */
test.use({ apiOptions: studioLibrary({ liveEvents: true, gradeMac: true, holdWorker: true }), expectedHttpErrors: ['/api/v1/fos/studio/edits/begin'] });
test.describe.configure({ timeout: 90_000 });

test('a cloud edit of an ungraded shoot hands its grade to the Mac, holds, then resumes and lands v1', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?sheet=shoot:sh-austin');
  await page.getByTestId('shoot-sheet').getByTestId('shoot-begin').click();
  const dialog = page.getByTestId('begin-edit');
  // A Mac here can grade, so an ungraded shoot needs no skip.
  await expect(dialog.getByTestId('shoot-count')).toHaveText('1 of 12 shoots');
  await expect(dialog.getByTestId('skip-grade-warning')).toHaveCount(0);
  await dialog.locator('[data-slot="radio-group-card"]', { hasText: 'Talking head' }).click();
  await dialog.locator('[data-slot="computer-picker"] [role="radio"]', { hasText: 'Studio worker 2' }).click();
  await dialog.getByTestId('begin-submit').click();
  const confirm = page.getByTestId('confirm-cost');
  await expect(confirm.getByTestId('confirm-line')).toHaveText('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)');
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Queued' })).toBeVisible();
  const begins = calls.filter((c) => c.path === '/api/v1/fos/studio/edits/begin');
  expect(begins).toHaveLength(2);
  expect(begins[1]!.body).toMatchObject({ shoot_ids: ['sh-austin'], worker_id: 'w-cloud', confirm: true });
  expect((begins[1]!.body as { skip_grade?: boolean }).skip_grade).toBeFalsy();

  await page.goto('/studio/queue');
  const q = page.getByTestId('queue');
  const running = q.getByRole('region', { name: 'Now running' });
  const tile = (id: string) => q.locator(`[data-testid="worker-tile"][data-worker="${id}"]`);
  await tile('w-cloud').click();
  await expect(page.getByTestId('machine-window').getByTestId('fake-worker')).toHaveText('Fake worker');
  await page.keyboard.press('Escape');

  // The cloud worker claimed it and asked for the grade: the parent holds, the grade runs on the Mac.
  await expect(q.getByTestId('held')).toHaveText('Austin Nov 19 edit: Waiting for the colour grade on the mini');
  await expect(running).toContainText('Austin Nov 19 edit grade');
  await expect(tile('w-mac')).toHaveText(/, Busy$/);

  // The grade finishes on the Mac: the parent is released and runs again on the cloud worker.
  await releaseWorker(page);
  await expect(q.getByTestId('held')).toHaveCount(0);
  await expect(running).not.toContainText('Austin Nov 19 edit grade');
  await expect(running).toContainText('Austin Nov 19 edit');
  await expect(tile('w-mac')).not.toHaveText(/, Busy$/);

  // v1 lands: the edit is in Review.
  await releaseWorker(page);
  await expect(running).not.toContainText('Austin Nov 19 edit');
  await page.getByTestId('studio-tab-chat').click();
  await page.getByTestId('show-chats').click();
  await expect(page.getByTestId('brief-line-review')).toContainText('Review · 3');
  await expect(page.getByTestId('brief-line-review').getByTestId('brief-chip').filter({ hasText: 'Austin Nov 19 edit' })).toHaveCount(1);
});
