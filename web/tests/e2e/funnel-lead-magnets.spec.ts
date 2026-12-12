import { expect, test } from './fixtures';
import { withFunnel } from './mocks/funnel';

/**
 * M04-U06: the lead magnets register (§3.8). An http link is refused with
 * the sentence; a delete confirms with the loss sentence first; captures
 * read "Not tracked" with a Set up link without Trakyo, never 0.
 */
const KIT = {
  id: '00000000-0000-4000-8000-0000000000aa',
  name: 'AI agency kit',
  offer: 'A 12-page kit',
  live_url: 'https://brody.example/kit',
  destination: 'email',
  campaign: 'YouTube',
  status: 'live',
  went_live_at: '2026-11-10T12:00:00Z',
  notes: null,
  created_by: 'user-e2e',
  created_at: '2026-11-01T12:00:00Z',
  updated_at: '2026-11-10T12:00:00Z',
};

test('empty register keeps the layout', async ({ page }) => {
  await page.goto('/funnel/lead-magnets');
  // The charts (empty), the status filter and the table, with the sentence and Register inside the table.
  await expect(page.getByTestId('funnel-magnets-charts')).toContainText('Nothing has gone live yet.');
  await expect(page.getByRole('group', { name: 'Status filter' })).toBeVisible();
  const table = page.getByTestId('funnel-magnets-table');
  await expect(table.getByRole('columnheader', { name: 'Captures' })).toBeVisible();
  await expect(table.getByTestId('funnel-table-empty')).toContainText('No lead magnets registered yet.');
  await table.getByTestId('funnel-magnets-empty').click();
  await expect(page).toHaveURL(/magnet=new/);
});

test('an http link is refused with the sentence, an https one registers', async ({ page, api }) => {
  await page.goto('/funnel/lead-magnets?magnet=new');
  const sheet = page.getByTestId('funnel-register-sheet');
  await sheet.getByRole('textbox', { name: 'Name' }).fill('Swipe file');
  await sheet.getByRole('textbox', { name: 'What they get' }).fill('Three offers');
  await sheet.getByRole('textbox', { name: 'Live link' }).fill('http://brody.example/offers');
  await expect(sheet.getByText('Use an https link with no username or password in it.').first()).toBeVisible();
  await page.getByTestId('funnel-register-save').click();
  await expect(page.getByTestId('funnel-register-error')).toHaveText('Use an https link with no username or password in it.');
  expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname.endsWith('/lead-magnets'))).toHaveLength(0);
  await sheet.getByRole('textbox', { name: 'Live link' }).fill('https://brody.example/offers');
  await page.getByTestId('funnel-register-save').click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('row', { name: /Swipe file/ })).toBeVisible();
});

test.describe('with rows', () => {
  test.use({ apiOptions: withFunnel({ magnets: [KIT] }) });

  test('captures read "Not tracked" with a Set up link, never 0', async ({ page }) => {
    await page.goto('/funnel/lead-magnets');
    const cell = page.getByRole('row', { name: /AI agency kit/ }).getByTestId('funnel-captures');
    await expect(cell).toHaveAttribute('data-state', 'not_tracked');
    await expect(cell).toContainText('Not tracked');
    await expect(cell.locator('a[href$="/connections#trakyo"]')).toBeVisible();
    await expect(cell).not.toContainText('0');
  });

  test('delete confirms with the loss sentence, then removes the row', async ({ page }) => {
    await page.goto('/funnel/lead-magnets');
    await page.getByRole('row', { name: /AI agency kit/ }).getByTestId('funnel-magnet-menu').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByTestId('funnel-delete-dialog');
    await expect(dialog).toContainText('Deletes the register entry. The page itself is not touched.');
    await dialog.getByTestId('funnel-delete-confirm').click();
    await expect(page.getByTestId('funnel-magnets-empty')).toBeVisible();
  });

  test('the status filter is ?status=', async ({ page }) => {
    await page.goto('/funnel/lead-magnets');
    await page.getByRole('group', { name: 'Status filter' }).getByText('Draft').click();
    await expect(page).toHaveURL(/status=draft/);
    await expect(page.getByRole('row', { name: /AI agency kit/ })).toHaveCount(0);
  });
});

test.describe('Trakyo keyed', () => {
  test.use({ apiOptions: withFunnel({ magnets: [KIT] }, { connections: 'not_set_up', connectionsOptions: { states: { trakyo: 'live' } } }) });
  test('a live page with Trakyo shows its tracked count', async ({ page }) => {
    await page.goto('/funnel/lead-magnets');
    await expect(page.getByRole('row', { name: /AI agency kit/ }).getByTestId('funnel-captures')).toHaveAttribute('data-state', 'tracked');
  });
});

test('the sample register is badged and read-only', async ({ page }) => {
  await page.goto('/funnel/lead-magnets?sample=1');
  await expect(page.getByTestId('funnel-sample-banner')).toBeVisible();
  await expect(page.getByTestId('funnel-register')).toBeDisabled();
  await expect(page.getByRole('row', { name: /Free audit call/ }).getByTestId('funnel-captures')).toHaveAttribute('data-state', 'tracked');
});
