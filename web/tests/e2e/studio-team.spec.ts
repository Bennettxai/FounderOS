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

  test('publish says when Zernio is still publishing, and why a post failed', async ({ page }) => {
    const publish = { id: 'pub-1', edit_id: 'e', platform: 'instagram', actor_user_id: 'u', url: null, zernio_post_id: 'z1', created_at: '2026-12-01T10:00:00Z', finished_at: null };
    let answer: Record<string, unknown> = { ...publish, status: 'failed', error: 'Zernio failed: instagram: Too long.' };
    await page.goto('/studio');
    await page.route('**/api/v1/fos/studio/edits/*/publish', (r) => r.fulfill({ json: { publishes: [answer] } }));
    await page.getByTestId('my-work').getByTestId('member-publish').click();
    const d = page.getByTestId('publish-dialog');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Launch day');
    await d.getByTestId('publish-submit').click();
    await expect(d).toContainText('Zernio failed: instagram: Too long.');
    answer = { ...publish, status: 'claimed', error: null };
    await d.getByTestId('publish-submit').click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Publishing' })).toBeVisible();
    await expect(d).toBeHidden();
  });
});

test.describe('as a member whose last post may be live', () => {
  test.use({ apiOptions: studioLibrary({}, asMember()), expectedHttpErrors: ['/api/v1/fos/studio/edits/e-ready/publish'] });
  test('publishing again asks first when the last post may be live', async ({ page }) => {
    const sent: unknown[] = [];
    await page.goto('/studio');
    await page.route('**/api/v1/fos/studio/edits/*/publish', (r) => {
      const body = r.request().postDataJSON() as { confirm?: boolean };
      sent.push(body.confirm);
      if (!body.confirm) return r.fulfill({ status: 412, json: { error: { code: 'confirm_required', message: 'The last post may already be live.' } } });
      return r.fulfill({ json: { publishes: [{ id: 'pub-1', edit_id: 'e', platform: 'instagram', actor_user_id: 'u', status: 'claimed', url: null, error: null, zernio_post_id: 'z1', created_at: '2026-12-01T10:00:00Z', finished_at: null }] } });
    });
    await page.getByTestId('my-work').getByTestId('member-publish').click();
    const d = page.getByTestId('publish-dialog');
    await d.getByRole('textbox', { name: 'Caption' }).fill('Launch day');
    await d.getByTestId('publish-submit').click();
    await expect(page.getByTestId('confirm-line')).toHaveText('The last post may already be live.');
    await page.getByTestId('confirm-cost').getByRole('button', { name: 'Confirm' }).click();
    await expect(page.locator('[data-slot="toast"]', { hasText: 'Publishing' })).toBeVisible();
    expect(sent).toEqual([undefined, true]);
  });
});
