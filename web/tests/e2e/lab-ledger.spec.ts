import { expect, test } from './fixtures';
import { labOptions } from './lab-helpers';

/**
 * M03-U07, Ledger (§3.9): a hidden predictor shows its reason line; n 9
 * shows "at chance until n 20".
 */
test.describe('full world', () => {
  test.use({ apiOptions: labOptions() });

  test('Ledger: a hidden predictor shows its reason line; n 9 says at chance until n 20', async ({ page }) => {
    await page.goto('/lab/ledger');
    await expect(page.getByTestId('hidden-predictor')).toContainText('Hidden: 24-hour forecast has 7 graded posts.');
    await expect(page.getByTestId('predictor-text').filter({ hasText: 'at chance until n 20' })).toHaveText('67% (n 9, at chance until n 20)');
    await expect(page.getByTestId('predictor-row')).toHaveCount(2);
  });
});
