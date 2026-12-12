import { expect, test } from './fixtures';
import { LAB_API, LAB_IDS, labOptions } from './lab-helpers';

/**
 * M03-U06: Ideas (§3.6). Generate asks first and then keeps 10 of 24; a hand
 * idea on an angle with fewer than 2 breakouts gets the 422 sentence inline;
 * Send to Studio gives one Studio idea however often it is sent, and says so
 * honestly while Studio's idea service isn't there.
 */
const SEND = `${LAB_API}/ideas/${LAB_IDS.idea1}/send-to-studio`;

test.describe('Generate and New idea', () => {
  test.use({ apiOptions: labOptions(), expectedHttpErrors: [`${LAB_API}/ideas`] });

  test('Generate confirms, then 10 new ideas land in the bank', async ({ page, api }) => {
    await page.goto('/lab/ideas');
    await expect(page.getByTestId('spread-line')).toHaveText('ideas are 5% alike');
    const rows = page.locator('[data-testid="idea-row"]:visible');
    await expect(rows).toHaveCount(5);
    await page.getByTestId('generate').click();
    const dialog = page.getByTestId('generate-dialog');
    await expect(dialog).toContainText('3 model calls');
    expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname === `${LAB_API}/ideas`)).toHaveLength(0);
    await dialog.getByTestId('generate-confirm').click();
    await expect(page.getByTestId('generate-result')).toHaveText('Kept 10 of 24.');
    await expect(rows).toHaveCount(15);
    const posts = api.calls.filter((c) => c.method === 'POST' && c.url.pathname === `${LAB_API}/ideas`);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ action: 'generate', confirm: true });
  });

  test('a hand idea with 1 breakout on its angle shows the grounding sentence inline', async ({ page }) => {
    await page.goto('/lab/ideas?new=1');
    const dialog = page.getByTestId('new-idea');
    await dialog.getByTestId('new-idea-title').fill('Claude Code skills, the setup nobody shows');
    await dialog.getByTestId('new-idea-save').click();
    await expect(dialog.getByTestId('new-idea-error')).toHaveText('Found 1 breakout on this angle. An idea needs 2 to be grounded.');
    await expect(dialog).toBeVisible();
  });
});

test.describe('Send to Studio, with Studio idea service', () => {
  test.use({ apiOptions: labOptions({ studio: true }) });

  test('sending twice gives one Studio idea', async ({ page, api }) => {
    await page.goto(`/lab/ideas?idea=${LAB_IDS.idea1}`);
    const detail = page.getByTestId('idea-detail');
    await expect(detail).toContainText('Gemini 4 vs Claude for real client work');
    await detail.getByTestId('send-to-studio').click();
    const link = detail.getByTestId('sent-to-studio');
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    expect(href).toMatch(/^\/studio\/calendar\?idea=/);
    // A second send (another tab, the agent) returns the same Studio idea.
    const again = await page.evaluate(async (url) => (await fetch(url, { method: 'POST', credentials: 'include', headers: { 'Idempotency-Key': 'second-send' } })).json(), `http://127.0.0.1:8801${SEND}`);
    expect(again.existing).toBe(true);
    expect(`/studio/calendar?idea=${encodeURIComponent(again.studio_idea_id)}`).toBe(href);
    await page.reload();
    await expect(page.getByTestId('idea-detail').getByTestId('sent-to-studio')).toHaveAttribute('href', href!);
    expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname === SEND)).toHaveLength(2);
  });
});

test.describe('Send to Studio, when Studio isn\'t running on the server', () => {
  test.use({ apiOptions: labOptions(), expectedHttpErrors: [SEND] });

  test('says why, and sends nothing', async ({ page }) => {
    await page.goto(`/lab/ideas?idea=${LAB_IDS.idea1}`);
    await page.getByTestId('idea-detail').getByTestId('send-to-studio').click();
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText("Studio isn't running on this server, so the idea can't be sent.")).toBeVisible();
    await expect(page.getByTestId('sent-to-studio')).toHaveCount(0);
  });
});
