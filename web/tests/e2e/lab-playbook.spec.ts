import { expect, test } from './fixtures';
import { labOptions } from './lab-helpers';

/**
 * M03-U05 and W10-17, Playbook (§5.4.3): the page keeps every card under the
 * family gate (it no longer collapses to one gate card), and each card that
 * needs a profile shows the gate and its readiness date inside it.
 */
test.describe('full world', () => {
  test.use({ apiOptions: labOptions() });

  test('Playbook: every card stays; the ones under the family gate show the gate and its readiness date inside, and no lift rows', async ({ page }) => {
    await page.goto('/lab/playbook');
    for (const id of ['playbook-families', 'beat-shape', 'pace', 'lifts', 'dna', 'gaps', 'script-rules']) await expect(page.getByTestId(id)).toBeVisible();
    await expect(page.getByTestId('playbook-families').getByRole('button', { name: 'AI tool tutorials' })).toHaveAttribute('aria-current', 'page');
    for (const id of ['lifts', 'dna', 'gaps', 'script-rules']) {
      const gate = page.getByTestId(id).getByTestId('playbook-gate');
      await expect(gate).toContainText('needs 8 breakouts and 8 controls');
      await expect(gate.getByTestId('gate-eta')).toHaveText('Ready about 2026-12-01');
    }
    await expect(page.getByTestId('lift-row')).toHaveCount(0);
    // The beats aren't gated: they draw.
    await expect(page.getByTestId('beat-shape').getByTestId('playbook-gate')).toHaveCount(0);
    await expect(page.getByTestId('pace')).toContainText('wpm');
  });

  test('a family is a pill: picking one rides the URL', async ({ page }) => {
    await page.goto('/lab/playbook');
    await page.getByTestId('playbook-families').getByRole('button', { name: 'Screen recording' }).click();
    await expect(page).toHaveURL(/\/lab\/playbook\?format=Screen(%20|\+)recording$/);
  });
});
