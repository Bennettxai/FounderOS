import { expect, test } from '../fixtures';
import { withW14, w14States } from '../mocks/w14';
import { forModes, openPhone } from './modes';

// W14-10: the notifications page: upstream's list, newest first, mark read,
// mark all read, and a tap goes to the target through /n/<id>; the bell
// counts unread.

const NOTIFS = [
  { id: 'n-old', title: 'Usage at 80 percent', body: 'The monthly budget is at its alert level.', created_at: '2026-11-24T09:00:00Z', is_read: false },
  { id: 'n-new', title: 'Approval needed', body: 'Post "Night routine". About $0.42', created_at: '2026-11-25T09:00:00Z', is_read: false },
  { id: 'n-read', title: 'Edit ready for review', created_at: '2026-11-23T09:00:00Z', is_read: true },
];

forModes(() => {
  test.use({ apiOptions: withW14({ targets: { 'n-new': '/approvals/ap-post' } }, { notifications: NOTIFS, unread: 2 }) });

  test('list, mark read, mark all read, tap to target', async ({ page }) => {
    await openPhone(page, '/notifications');
    await expect(page.getByTestId('phone-bell-count')).toHaveText('2');
    const rows = page.getByTestId('notification-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Approval needed');
    await expect(rows.nth(1)).toContainText('Usage at 80 percent');
    await expect(rows.nth(2)).toContainText('Edit ready for review');
    await rows.nth(1).getByTestId('notification-mark-read').click();
    await expect.poll(() => w14States.get(page)!.reads).toContain('n-old');
    await page.getByTestId('notifications-read-all').click();
    await expect.poll(() => w14States.get(page)!.readAll).toBe(1);
    await rows.nth(0).getByTestId('notification-open').click();
    await expect(page).toHaveURL(/\/approvals\/ap-post$/);
    await expect(page.getByTestId('approval-detail')).toBeVisible();
    expect(w14States.get(page)!.reads).toContain('n-new');
  });
});
