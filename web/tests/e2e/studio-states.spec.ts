import { expect as base, test } from './fixtures';
import { STUDIO_FAKES } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U11 and C01: the fresh-install state of every Studio route and sheet
 * (nothing in any table), the not-configured map (§3.3), and unknown ids:
 * a gone video is Page not found, an unknown sheet closes with "That no
 * longer exists".
 */
test.describe('a fresh install with nothing set up', () => {
  test('/studio: the checklist, the one-sentence brief, the model Set up, no chats', async ({ page }) => {
    await page.goto('/studio');
    await expect(page.getByTestId('studio-checklist')).toHaveText('Setup 0 of 3');
    await page.getByTestId('studio-checklist').click();
    await expect(page.getByTestId('studio-checklist-lines')).toContainText('Add footage: connect Google Drive or upload');
    await expect(page.getByTestId('studio-checklist-lines')).toContainText('Set up the render pipeline');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('model-not-configured')).toContainText('Not configured');
    await expect(page.getByRole('textbox', { name: 'Ask Studio' })).toBeDisabled();
    await page.getByTestId('show-chats').click();
    await expect(page.getByTestId('brief-empty')).toHaveText('Nothing needs you right now');
    await expect(page.getByTestId('no-threads')).toContainText('No chats yet. Ask Studio about a video, your footage or the queue.');
  });

  test('/studio/queue: no machine yet, the pipeline and MIOSA Not set up, Add cloud workers off', async ({ page }) => {
    await page.goto('/studio/queue');
    await expect(page.getByTestId('add-machine-tile')).toContainText('Add a machine');
    await expect(page.getByTestId('add-machine-tile')).toHaveAttribute('data-slot', 'device-tile-add');
    await expect(page.getByTestId('not-set-up-glassjaw')).toContainText('The render pipeline is not set up.');
    await expect(page.getByTestId('spend-not-configured').locator('a[href$="/connections#miosa"]')).toBeVisible();
    await expect(page.getByTestId('add-cloud')).toBeDisabled();
    await expect(page.getByRole('region', { name: 'Up next' })).toContainText('Nothing waiting.');
  });

  test('/studio/footage: nothing indexed; Sources says Google Drive is not set up', async ({ page }) => {
    await page.goto('/studio/footage');
    await expect(page.getByTestId('footage-search')).toContainText('No footage indexed yet. Add a source.');
    await page.getByRole('tab', { name: 'Sources' }).click();
    await expect(page.getByTestId('not-set-up-google_drive')).toContainText('Google Drive is not set up.');
    await expect(page.getByTestId('add-folder')).toBeDisabled();
    await page.getByRole('tab', { name: 'Dump' }).click();
    await expect(page.getByTestId('no-dump')).toBeVisible();
  });

  test('/studio/calendar: an empty month; Zernio Not set up', async ({ page }) => {
    await page.goto('/studio/calendar?month=2026-11');
    await expect(page.getByTestId('calendar-empty')).toHaveText('Nothing planned in November.');
    await expect(page.getByTestId('not-set-up-zernio').locator('a[href$="/connections#zernio"]')).toBeVisible();
  });

  test('every sheet has its empty state', async ({ page }) => {
    await page.goto('/studio?sheet=library&tab=styles');
    await expect(page).toHaveURL(/\/studio\/library/);
    await expect(page.getByTestId('no-styles')).toContainText('No styles yet. Train one from a few reels you like, or write a recipe.');
    await page.getByTestId('library-tab-skills').click();
    await expect(page.getByTestId('no-skills')).toHaveText('Skills arrive with the render pipeline when a worker first connects.');
    await page.getByTestId('library-tab-rules').click();
    await expect(page.getByTestId('rules-tab')).toContainText('No rules here yet.');
    await page.getByTestId('library-tab-assets').click();
    await expect(page.getByTestId('assets-tab')).toContainText('No assets yet.');
    await page.goto('/studio?sheet=team');
    await expect(page.getByTestId('no-members')).toContainText('Invite a member in Settings to hand off edits.');
    await page.goto('/studio?sheet=tracker&tab=videos');
    await expect(page.getByTestId('tracker-sheet')).toContainText('Nothing to track yet.');
    await page.goto('/studio?sheet=threads');
    await expect(page.getByTestId('threads-sheet')).toContainText('No chats match.');
    await page.goto('/studio?sheet=settings');
    await expect(page.getByTestId('studio-settings')).toBeVisible();
  });

  test('an unknown sheet closes with "That no longer exists"', async ({ page }) => {
    await page.goto('/studio?sheet=board');
    await expect(page.locator('[data-slot="toast"]', { hasText: 'That no longer exists' })).toBeVisible();
    await expect(page).not.toHaveURL(/sheet=/);
  });
});

test.describe('unknown ids', () => {
  test.use({ expectedHttpErrors: ['/api/v1/fos/studio/edits/gone', '/api/v1/fos/studio/shoots/gone'] });
  test('a gone video is Page not found; a gone shoot sheet closes', async ({ page }) => {
    await page.goto('/studio/videos/gone');
    await expect(page.getByTestId('not-found')).toContainText('Page not found');
    await page.goto('/studio?sheet=shoot:gone');
    await expect(page.locator('[data-slot="toast"]', { hasText: 'That no longer exists' })).toBeVisible();
  });
});

test.describe('with fakes on but no machine and no footage', () => {
  test.use({ apiOptions: { fakes: STUDIO_FAKES } });
  test('the chat is ready while the checklist still asks for footage and a machine', async ({ page }) => {
    await page.goto('/studio');
    await expect(page.getByRole('textbox', { name: 'Ask Studio' })).toBeEnabled();
    await page.getByTestId('studio-checklist').click();
    await expect(page.getByTestId('studio-checklist-lines')).toContainText('Add a machine: register your Mac or add a cloud worker');
  });
});
