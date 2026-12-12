import { expect, test } from '../fixtures';
import { studioLibrary } from '../studio-helpers';
import { forModes, openPhone } from './modes';

// W14-12: /studio on a phone leads with To review (W09-62's review[]), then
// the Studio chat; an empty To review keeps its card and says so.

forModes(() => {
  test.describe('with edits in review', () => {
    test.use({ apiOptions: studioLibrary() });
    test('to review first', async ({ page }) => {
      await openPhone(page, '/studio');
      const review = page.getByTestId('to-review');
      const chat = page.getByTestId('phone-studio-chat');
      await expect(review.getByTestId('to-review-row').first()).toBeVisible();
      expect((await review.boundingBox())!.y).toBeLessThan((await chat.boundingBox())!.y);
      await review.getByTestId('to-review-row').first().click();
      await expect(page).toHaveURL(/\/studio\/videos\/e-austin/);
    });
  });

  test('empty to review keeps layout', async ({ page }) => {
    await openPhone(page, '/studio');
    await expect(page.getByTestId('to-review')).toBeVisible();
    await expect(page.getByTestId('to-review-empty')).toHaveText('Nothing is waiting for review.');
    await expect(page.getByTestId('phone-studio-chat')).toBeVisible();
  });
});
