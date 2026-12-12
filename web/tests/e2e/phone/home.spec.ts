import { expect, test } from '../fixtures';
import { GLANCE_NOT_SET_UP, withW14 } from '../mocks/w14';
import { forModes, openPhone } from './modes';

// W14-05: Home at a glance on a phone. The first viewport holds revenue and
// Needs you; the page is at most two viewports tall; each card keeps its own
// state (a not-set-up source keeps the layout and says so with Set up).

forModes(() => {
  test('first viewport', async ({ page }) => {
    await openPhone(page, '/');
    const vp = page.viewportSize()!;
    await expect(page.getByTestId('glance-revenue')).toContainText('$1,240');
    for (const id of ['glance-revenue', 'glance-needs-you']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.y + b.height, `${id} bottom`).toBeLessThanOrEqual(vp.height);
    }
    await expect(page.getByTestId('needs-approvals')).toContainText('2');
    await page.getByTestId('needs-approvals').click();
    await expect(page).toHaveURL(/\/approvals$/);
  });

  test('height at most two viewports', async ({ page }) => {
    await openPhone(page, '/');
    await expect(page.getByTestId('glance-compute')).toBeVisible();
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(h).toBeLessThanOrEqual(page.viewportSize()!.height * 2);
  });

  test.describe('nothing set up', () => {
    test.use({ apiOptions: withW14({ glance: GLANCE_NOT_SET_UP, approvals: [] }) });
    test('not set up keeps layout', async ({ page }) => {
      await openPhone(page, '/');
      for (const id of ['glance-revenue', 'glance-needs-you', 'glance-usage', 'glance-compute']) await expect(page.getByTestId(id)).toBeVisible();
      await expect(page.getByTestId('glance-revenue').getByText('Not configured · Set up').first()).toBeVisible();
      await expect(page.getByTestId('glance-compute').getByText('Not configured · Set up').first()).toBeVisible();
      // A real zero for approvals, a dash for sources that can't answer.
      await expect(page.getByTestId('needs-approvals')).toContainText('0');
      await expect(page.getByTestId('needs-reviews')).toContainText('—');
      const b = (await page.getByTestId('glance-needs-you').boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    });
  });
});
