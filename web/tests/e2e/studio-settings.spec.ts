import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/** M02-U10, Studio settings: hosts and limits saved; index footage off drops every source to level 1; no auto-approve switches. */
test.use({ apiOptions: studioLibrary() });

test('hosts and limits save; indexing off reads level 1 everywhere; there is no auto-approve switch', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio?sheet=settings');
  const s = page.getByTestId('studio-settings');
  await expect(s.getByRole('switch')).toHaveCount(2);
  await expect(page.getByText(/auto-approve/i)).toHaveCount(0);
  await s.getByPlaceholder('yourbrand.com').fill('adabuilds.com');
  await s.getByRole('button', { name: 'Add' }).click();
  await expect(s.getByTestId('link-hosts')).toContainText('adabuilds.com');
  await s.getByRole('textbox', { name: 'Member posts an hour' }).fill('4');
  await s.getByTestId('index-footage').click();
  await page.getByTestId('settings-save').click();
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Studio settings saved' })).toBeVisible();
  expect(calls.find((c) => c.path === '/api/v1/fos/studio/settings' && c.method === 'PATCH')?.body).toMatchObject({
    index_footage: false,
    member_posts_per_hour: 4,
    member_link_hosts: ['instagram.com', 'youtube.com', 'youtu.be', 'adabuilds.com'],
  });
  await page.goto('/studio/footage?tab=ingest');
  for (const l of await page.getByTestId('source-level').all()) await expect(l).toContainText('Files');
  await page.goto('/studio/footage');
  await expect(page.getByTestId('index-off')).toContainText('Indexing is off. Footage lists by shoot, date and file name only.');
});
