import { expect as base, test } from './fixtures';
import { asMember, recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U09, the Team sheet and My work: no columns, a state filter; pass,
 * begin (member), send for approval, send back with a note, approve, and the
 * member publish limits.
 */
test.describe('as the owner', () => {
  test.use({ apiOptions: studioLibrary() });
  test('the state filter narrows the table; send back takes a note; approve moves it on', async ({ page }) => {
    const calls = recordStudio(page);
    await page.goto('/studio?sheet=team');
    const sheet = page.getByTestId('team-sheet');
    await expect(sheet.locator('table').first().locator('tbody tr')).toHaveCount(3);
    await sheet.getByRole('radio', { name: 'With reviewer' }).or(sheet.getByRole('button', { name: 'With reviewer' })).first().click();
    await expect(sheet.locator('table').first().locator('tbody tr')).toHaveCount(1);
    await sheet.getByTestId('send-back').click();
    await page.getByTestId('send-back-dialog').getByRole('textbox').fill('Tighten the open');
    await page.getByTestId('send-back-dialog').getByRole('button', { name: 'Send back' }).click();
    await expect.poll(() => calls.find((c) => c.path.endsWith('/edits/e-austin-teaser/handoff'))?.body).toEqual({ action: 'send_back', note: 'Tighten the open' });
    await sheet.getByRole('radio', { name: 'Posted' }).or(sheet.getByRole('button', { name: 'Posted' })).first().click();
    await expect(sheet).toContainText('Nothing posted');
    await expect(sheet.getByTestId('team-members')).toContainText('Mia Editor');
  });
});

// A member's /studio being My work with no composer, and Team being the 403 view, are role gating: studio-roles.spec.ts (C01).
test.describe('as a member', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()) });
  test('publish from My work shows the limits used', async ({ page }) => {
    await page.goto('/studio');
    const mine = page.getByTestId('my-work');
    await mine.getByTestId('member-publish').click();
    const d = page.getByTestId('publish-dialog');
    await expect(d.getByTestId('publish-limits')).toHaveText('0 of 6 this hour · 0 of 20 today');
    await expect(d.getByTestId('publish-accounts')).toContainText('@ada.builds (instagram)');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Watch https://evil.example/x');
    await expect(d).toContainText("Links to evil.example aren't allowed.");
    await expect(d.getByTestId('publish-submit')).toBeDisabled();
    await d.getByRole('textbox', { name: 'Caption' }).fill('Launch day, link in bio');
    await d.getByTestId('publish-submit').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Published' })).toBeVisible();
  });
});
