import { expect as base, test } from './fixtures';
import { recordStudio, studioLibrary } from './studio-helpers';

/** Cold routes compile on first visit under parallel workers: allow 15 s. */
const expect = base.configure({ timeout: 15_000 });

/**
 * M02-U06, the Calendar on the library's content-calendar (D23): a card drags
 * from the "Not placed" tray onto a day; a third post on a day is refused
 * "That day already has 2 posts" (optimistic, rolled back with the server's
 * reason); the keyboard picks a card with M and places it on another day or
 * back in the tray; Autofill then Confirm drafts; Find angles writes the body
 * once an angle is picked. The month is pinned to 2026-11 so the fixture's
 * entries show, and the clock to 2026-11-20 so the days under test are never
 * past (past days don't take moves).
 */
test.use({ apiOptions: studioLibrary(), expectedHttpErrors: ['/api/v1/fos/studio/entries'] });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T10:00:00'));
});

test('a tray card drags onto a day; a third post on a full day is refused with the reason, and rolled back', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio/calendar?month=2026-11');
  const cal = page.locator('[data-slot="content-calendar"]');
  const tray = cal.locator('[data-slot="calendar-unplaced"]');
  const day26 = cal.locator('[data-date="2026-11-26"]');
  await expect(cal).toContainText('Launch day');
  await tray.getByRole('button', { name: /^Why I left the agency/ }).dragTo(day26);
  await expect(day26).toContainText('Why I left the agency');
  await expect(tray.getByRole('button', { name: /^Why I left the agency/ })).toHaveCount(0);
  expect(calls.find((c) => c.method === 'POST' && c.path === '/api/v1/fos/studio/entries')?.body).toMatchObject({ day: '2026-11-26', position: 1 });
  // Another tab fills the 26th's second slot; this page hasn't heard yet.
  await page.evaluate(async () => {
    await fetch('http://127.0.0.1:8801/api/v1/fos/studio/entries', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-workspace-id': 'ws-e2e' }, body: JSON.stringify({ edit_id: 'e-austin', day: '2026-11-26', position: 2, platforms: ['instagram'] }) });
  });
  // Click picks a tray card; the free slot then reads Place here.
  await tray.getByRole('button', { name: /^Austin teaser/ }).click();
  await day26.getByRole('button', { name: /^Place “Austin teaser” in slot 2/ }).click();
  await expect(cal.locator('[data-slot="calendar-move-error"]')).toContainText('Couldn’t move “Austin teaser”. That day already has 2 posts');
  await expect(page.locator('[data-slot="toast"]', { hasText: 'That day already has 2 posts' })).toBeVisible();
  await expect(tray.getByRole('button', { name: /^Austin teaser/ })).toHaveCount(1);
  await expect(day26).not.toContainText('Austin teaser');
});

test('the keyboard picks a card with M: onto another day moves the entry, into the tray removes it', async ({ page }) => {
  const calls = recordStudio(page);
  await page.goto('/studio/calendar?month=2026-11');
  const cal = page.locator('[data-slot="content-calendar"]');
  const tray = cal.locator('[data-slot="calendar-unplaced"]');
  const day25 = cal.locator('[data-date="2026-11-25"]');
  const day27 = cal.locator('[data-date="2026-11-27"]');
  await day25.getByRole('button', { name: /^Launch day/ }).press('m');
  await day27.getByRole('button', { name: /^Place “Launch day” in slot 1/ }).click();
  await expect(day27).toContainText('Launch day');
  await expect.poll(() => calls.find((c) => c.method === 'PATCH' && c.path === '/api/v1/fos/studio/entries/en-1')?.body).toMatchObject({ day: '2026-11-27', position: 1 });
  await day25.getByRole('button', { name: /^Night routine in Austin/ }).press('m');
  await tray.getByRole('button', { name: 'Unplace “Night routine in Austin”' }).click();
  await expect(tray.getByRole('button', { name: /^Night routine in Austin/ })).toHaveCount(1);
  await expect(day25).not.toContainText('Night routine in Austin');
  await expect.poll(() => calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/fos/studio/entries/en-2')).toBe(true);
});

test('Autofill places drafts; Confirm drafts clears the banner', async ({ page }) => {
  await page.goto('/studio/calendar?month=2026-11');
  await page.getByTestId('autofill').click();
  await expect(page.getByTestId('drafts-banner')).toContainText('drafts from Autofill. Confirm or Discard.');
  await page.getByTestId('confirm-drafts').click();
  await expect(page.getByTestId('drafts-banner')).toHaveCount(0);
});

test('Find angles: three angles, and Pick writes the body', async ({ page }) => {
  await page.goto('/studio/calendar?month=2026-11&idea=id-1');
  const sheet = page.getByTestId('idea-sheet');
  await sheet.getByTestId('find-angles').click();
  await expect(sheet.getByTestId('angle')).toHaveCount(3);
  await sheet.getByTestId('angle').nth(1).getByRole('button', { name: 'Pick' }).click();
  await expect(page.locator('[data-slot="toast"]', { hasText: 'Angle picked' })).toBeVisible();
  await expect(sheet.getByRole('textbox', { name: 'Body' })).toHaveValue('Angle 2: Hook 2 for Night routine in Austin');
});
