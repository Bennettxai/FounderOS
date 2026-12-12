import { expect, test } from '../fixtures';
import { studioLibrary } from '../studio-helpers';
import { forModes, openPhone } from './modes';

// W14-14: the calendar on a phone is an agenda: days from today, items as
// cards with type and status, two weeks loaded, "Add an idea for this day"
// opens Capture with the day set; no grid, no drag.

function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

forModes(() => {
  test.use({ apiOptions: studioLibrary() });

  test('agenda from today', async ({ page }) => {
    await openPhone(page, '/studio/calendar');
    const days = page.getByTestId('agenda-day');
    await expect(days).toHaveCount(14);
    await expect(days.first()).toHaveAttribute('data-day', iso(new Date()));
    await expect(days.first()).toContainText('Today');
    await expect(page.locator('[role="grid"]')).toHaveCount(0);
    await expect(page.locator('[draggable="true"]')).toHaveCount(0);
    const items = page.getByTestId('agenda-item');
    if ((await items.count()) > 0) {
      await expect(items.first().getByTestId('agenda-type')).toHaveText(/Video|Idea|Plan/);
      await expect(items.first().getByTestId('agenda-status')).not.toBeEmpty();
    }
  });

  test('add idea sets the day', async ({ page }) => {
    await openPhone(page, '/studio/calendar');
    const third = page.getByTestId('agenda-day').nth(2);
    const day = await third.getAttribute('data-day');
    await third.getByTestId('agenda-add-idea').click();
    await expect(page).toHaveURL(new RegExp(`/capture\\?day=${day}`));
    // The URL changes before Capture's lazy route has drawn, so the agenda can still be on screen for a moment,
    // and a loose getByLabel('Day') also matches its sections ("Today", "Saturday, Nov 28"): a strict-mode
    // failure the assertion doesn't retry. Wait for the Capture form, then read its Day field by its exact name.
    const form = page.getByRole('form', { name: 'New idea' });
    await expect(form).toBeVisible();
    await expect(form.getByRole('textbox', { name: 'Day', exact: true })).toHaveValue(day!);
  });
});
