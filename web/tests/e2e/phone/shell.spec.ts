import { expect, test } from '../fixtures';
import { withW13 } from '../mocks/w13';
import { barItem, forModes, openPhone } from './modes';

// W14-01: the phone shell. Under 600 CSS px and not in Electron: a top bar
// with the title, a back chevron on detail screens and the bell with its
// unread count; a bottom bar with Home, Approvals (pending badge), Capture,
// Chats and More; detail screens hide the bar.

forModes(() => {
  test.describe('with unread notifications', () => {
    test.use({ apiOptions: { unread: 3 } });

    test('bar items and badges', async ({ page }) => {
      await openPhone(page, '/');
      const bar = page.getByTestId('phone-bar');
      await expect(bar).toBeVisible();
      // The kit DockTabBar (L-W14-1): five targets, Capture the raised centre action.
      await expect(bar).toHaveAttribute('data-slot', 'dock-tab-bar');
      const items = bar.locator('li > :is(a, button)');
      await expect(items).toHaveCount(5);
      await expect(items.nth(0)).toContainText('Home');
      await expect(items.nth(1)).toContainText('Approvals');
      await expect(items.nth(2)).toContainText('Capture');
      await expect(items.nth(3)).toContainText('Chats');
      await expect(items.nth(4)).toContainText('More');
      // Two of the mock's approvals are pending and decidable.
      await expect(bar.locator('[data-slot="dock-tab-badge"]')).toHaveText('2');
      // The count is in the name (the kit's screen-reader text; engines join it as "Approvals, 2" or "Approvals , 2").
      await expect(barItem(page, 'Approvals')).toHaveAccessibleName(/^Approvals ?, 2$/);
      await expect(items.nth(2)).toHaveAttribute('data-primary', '');
      // Home is the current page; the links route in the app (no page load: the marker survives).
      await expect(barItem(page, 'Home')).toHaveAttribute('aria-current', 'page');
      await page.evaluate(() => ((window as unknown as { __barNav: number }).__barNav = 1));
      await barItem(page, 'Chats').click();
      await expect(page).toHaveURL(/\/chat$/);
      await expect(barItem(page, 'Chats')).toHaveAttribute('aria-current', 'page');
      await barItem(page, 'Home').click();
      await expect(page).toHaveURL(/\/$/);
      expect(await page.evaluate(() => (window as unknown as { __barNav?: number }).__barNav)).toBe(1);
      await expect(page.getByTestId('phone-bell-count')).toHaveText('3');
      await expect(page.getByTestId('phone-bell')).toHaveAccessibleName('Notifications, 3 unread');
      for (let i = 0; i < 5; i++) {
        const b = (await items.nth(i).boundingBox())!;
        expect(b.width, `bar item ${i} width`).toBeGreaterThanOrEqual(44);
        expect(b.height, `bar item ${i} height`).toBeGreaterThanOrEqual(44);
      }
      // The bar sits inside the viewport, above the bottom edge (the safe area is 0 here).
      const vp = page.viewportSize()!;
      const bb = (await bar.boundingBox())!;
      expect(bb.y + bb.height).toBeLessThanOrEqual(vp.height);
      expect(bb.x).toBeGreaterThanOrEqual(0);
      expect(bb.x + bb.width).toBeLessThanOrEqual(vp.width);
      // The bell opens the notifications page.
      await page.getByTestId('phone-bell').click();
      await expect(page).toHaveURL(/\/notifications$/);
      await expect(page.getByTestId('phone-title')).toHaveText('Notifications');
    });
  });

  test('more sheet lists view only group', async ({ page }) => {
    await openPhone(page, '/');
    await barItem(page, 'More').click();
    const sheet = page.getByTestId('more-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('more-first').getByRole('button')).toHaveText(['Notifications', 'Studio', 'Calendar', 'Compute']);
    const viewOnly = sheet.getByTestId('more-view-only').getByRole('button');
    await expect(viewOnly).toHaveText(['Content Lab', 'Funnel', 'Agents', 'Skills', 'Brain', 'Connections', 'Usage', 'Blueprint', 'Settings']);
    await expect(sheet.getByRole('heading', { name: 'View only' })).toBeVisible();
    // A view-only screen says so, and the sheet closes on the way.
    await viewOnly.filter({ hasText: 'Usage' }).click();
    await expect(page).toHaveURL(/\/usage$/);
    await expect(page.getByTestId('view-only-line')).toHaveText('Editing is on a larger screen.');
  });

  test('detail hides bar', async ({ page }) => {
    await openPhone(page, '/approvals');
    await expect(page.getByTestId('phone-bar')).toBeVisible();
    await expect(page.getByTestId('phone-back')).toHaveCount(0);
    await page.getByTestId('approval-row').first().click();
    await expect(page).toHaveURL(/\/approvals\/ap-/);
    await expect(page.getByTestId('approval-detail')).toBeVisible();
    await expect(page.getByTestId('phone-bar')).toHaveCount(0);
    await expect(page.getByTestId('phone-back')).toBeVisible();
    await page.getByTestId('phone-back').click();
    await expect(page).toHaveURL(/\/approvals$/);
    await expect(page.getByTestId('phone-bar')).toBeVisible();
  });
});

test.describe('in the FounderOS app', () => {
  test.use({ apiOptions: withW13({ electron: true }) });
  test('electron never gets phone shell', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-slot="app-topbar"]')).toBeVisible();
    await expect(page.locator('[data-slot="phone-frame"]')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-fos-phone', '');
  });
});
