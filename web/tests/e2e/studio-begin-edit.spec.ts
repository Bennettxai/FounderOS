import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U01: the Shoot sheet and Begin edit with computer-picker. The shoot
 * count against the 12 limit, attached shots carried into the job, the
 * skip-grade warning with no Mac that can grade, and the 412 cost confirm on
 * a cloud worker (miosa fake).
 */
test.use({ apiOptions: studioLibrary() });

test('the Shoot sheet opens from ?sheet= and Begin edit warns about the grade, then queues on the Mac', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?sheet=shoot:sh-austin');
  const sheet = page.getByTestId('shoot-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Austin Nov 19' })).toBeVisible();
  await expect(sheet.locator('[data-slot="media-tile"]')).toHaveCount(4);
  await sheet.getByTestId('shoot-begin').click();
  const dialog = page.getByTestId('begin-edit');
  await expect(dialog.getByTestId('shoot-count')).toHaveText('1 of 12 shoots');
  // Austin isn't graded and the fixture's only Mac can't grade (§3.9).
  await expect(dialog.getByTestId('skip-grade-warning')).toContainText('Not graded, and no Mac here can grade.');
  await dialog.getByRole('checkbox', { name: 'Skip the grade' }).click();
  await dialog.locator('[data-slot="radio-group-card"]', { hasText: 'Talking head' }).click();
  await expect(dialog.getByTestId('cost-line')).toHaveText('Runs on the first free machine that can take it.');
  await dialog.locator('[data-slot="computer-picker"] [role="radio"]', { hasText: 'the mini' }).click();
  await expect(dialog.getByTestId('cost-line')).toHaveText('Runs on the mini. No compute cost.');
  await dialog.getByTestId('begin-submit').click();
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Queued' })).toBeVisible();
  const begin = calls.find((c) => c.path === '/api/v1/fos/studio/edits/begin');
  expect(begin?.body).toMatchObject({ shoot_ids: ['sh-austin'], style_id: 'st-talk', skip_grade: true, worker_id: 'w-mac', format: 'short-form' });
});

test.describe('on a cloud worker', () => {
  test.use({ expectedHttpErrors: ['/api/v1/fos/studio/edits/begin'] });
test('attached shots from a Footage selection are carried, and a cloud worker asks for the cost once', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio/footage?tab=search');
  await page.getByRole('searchbox', { name: /Search footage/ }).fill('night');
  const tiles = page.locator('[data-slot="media-tile"]');
  await expect(tiles.first()).toBeVisible();
  await page.getByRole('checkbox', { name: /^Select / }).nth(0).click();
  await page.getByRole('checkbox', { name: /^Select / }).nth(1).click();
  await page.getByTestId('footage-begin').click();
  const dialog = page.getByTestId('begin-edit');
  await expect(dialog.getByTestId('begin-shots').locator('[data-slot="chip"]')).toHaveCount(2);
  await dialog.locator('[data-slot="computer-picker"] [role="radio"]', { hasText: 'Studio worker 2' }).click();
  await dialog.getByTestId('begin-submit').click();
  const confirm = page.getByTestId('confirm-cost');
  await expect(confirm.getByTestId('confirm-line')).toHaveText('Wakes Studio worker 2: about $1.20/h while it runs (est. $0.40)');
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Queued' })).toBeVisible();
  const begins = calls.filter((c) => c.path === '/api/v1/fos/studio/edits/begin');
  expect(begins).toHaveLength(2);
  expect(begins[0]!.body).toMatchObject({ confirm: false, worker_id: 'w-cloud' });
  expect(begins[1]!.body).toMatchObject({ confirm: true });
  expect((begins[1]!.body as { shots: unknown[] }).shots).toHaveLength(2);
});
});
