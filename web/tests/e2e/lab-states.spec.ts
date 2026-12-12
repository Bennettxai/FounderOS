import { expect, test } from './fixtures';
import { LAB_NO_APIFY, labOptions } from './lab-helpers';
import { LAB_KEPT_REGIONS } from './lab-honesty';

/**
 * W10-21: the layout is kept in every Lab state. Not configured (no service:
 * Go's shell; no Apify key: the shell over the fork's frame), empty, thin and
 * ready all render the frame, the six pills and every region, each card with
 * its own state; a 502 from the fork still shows the error line with Retry.
 */
const STATES = [
  ['not configured (no service)', { connections: 'not_set_up' }, 'contentlab'],
  ['not configured (no Apify key)', labOptions({}, LAB_NO_APIFY), 'apify'],
  ['empty', labOptions({ world: 'empty' }), null],
  ['thin', labOptions({ world: 'thin' }), null],
  ['ready', labOptions(), null],
] as const;

for (const [name, apiOptions, slug] of STATES) {
  test.describe(name, () => {
    test.use({ apiOptions: apiOptions as never });
    test(`every Lab route keeps its frame and regions (${name})`, async ({ page }) => {
      for (const [path, ids] of Object.entries(LAB_KEPT_REGIONS)) {
        await page.goto(path);
        await expect(page.getByTestId('lab-frame')).toBeVisible();
        await expect(page.getByRole('navigation', { name: 'Content Lab' }).getByRole('link')).toHaveCount(6);
        for (const id of ids) await expect(page.locator(`[data-layout="${id}"]`), `${path}: ${id}`).toHaveCount(1);
        await expect(page.locator(`[data-layout="${ids[0]}"]`)).toBeVisible();
        if (slug) {
          // Each region says Not configured in its own box, with a Set up link.
          const ncs = page.getByTestId('lab-section-nc');
          expect(await ncs.count(), `${path}: a Not configured line per region`).toBeGreaterThanOrEqual(path === '/lab' ? 7 : 2);
          await expect(ncs.first().locator(`a[href$="#${slug}"]`)).toBeVisible();
          for (const el of await page.locator('[data-layout-content] [data-depends]').all()) expect((await el.innerText()).trim(), `${path}: a figure without its source`).not.toMatch(/\d/);
        } else {
          await expect(page.getByTestId('lab-section-nc')).toHaveCount(0);
        }
      }
    });
  });
}

test.describe('a fork error', () => {
  test.use({ apiOptions: labOptions({ pageFailure: { status: 502, code: 'upstream_failed', message: 'The Content Lab service failed: database refused.' } }), expectedHttpErrors: ['/api/v1/fos/lab/pages/today'] });
  test('shows the error line with Retry inside the frame', async ({ page }) => {
    await page.goto('/lab');
    await expect(page.getByTestId('lab-frame')).toBeVisible();
    const err = page.getByTestId('lab-error');
    await expect(err).toContainText('database refused');
    await expect(err.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});
