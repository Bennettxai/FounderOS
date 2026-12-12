import { expect, test } from './fixtures';
import { freshHome, routeHome } from './mocks/home';

/** W04-27: the command input. Plain text to the team thread and the dock, /task, /note. */

test.describe('with a model', () => {
  test.use({ apiOptions: { connections: 'live' } });

  test('plain text opens dock on team thread', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const box = page.getByTestId('home-command').getByRole('textbox');
    await box.fill('Draft the launch post for Friday');
    const post = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/v1\/fos\/threads\/[^/]+\/messages$/.test(new URL(r.url()).pathname));
    await box.press('Enter');
    const req = await post;
    expect(req.postDataJSON()).toMatchObject({ content: 'Draft the launch post for Friday' });
    await expect(page.getByTestId('home-command-receipt')).toContainText('Sent to the team thread.');
    await expect(page.getByRole('complementary', { name: 'Chat dock' })).toBeVisible();
  });

  test('/task creates a task', async ({ page }) => {
    await routeHome(page, freshHome('live'));
    await page.goto('/home');
    const box = page.getByTestId('home-command').getByRole('textbox');
    await box.fill('/task Call Dana about the renewal');
    const post = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/v1/fos/agents/tasks');
    await box.press('Enter');
    expect((await post).postDataJSON()).toMatchObject({ title: 'Call Dana about the renewal', owner_kind: 'me' });
    await expect(page.getByTestId('home-command-receipt')).toContainText('Task added: Call Dana about the renewal');
  });
});

test.describe('without the brain', () => {
  test.use({ apiOptions: { connections: 'live', connectionsOptions: { states: { optimalengine: 'not_set_up' } } } });
  test('/note without brain shows not configured', async ({ page }) => {
    await routeHome(page, freshHome({ miosa: 'live', stripe: 'live', llm: 'live', optimalengine: 'not_set_up' }));
    await page.goto('/home');
    const box = page.getByTestId('home-command').getByRole('textbox');
    await box.fill('/note Dana prefers calls on Tuesdays');
    let sent = false;
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/v1/fos/brain/ingest/text') sent = true;
    });
    await box.press('Enter');
    const receipt = page.getByTestId('home-command-receipt');
    await expect(receipt).toContainText('Not configured: notes are saved to the brain, which needs OptimalEngine.');
    await expect(receipt.locator('a', { hasText: 'Set up' })).toHaveAttribute('href', /\/connections#optimalengine$/);
    expect(sent).toBe(false);
  });
});

test.describe('without a model', () => {
  test.use({ apiOptions: { connections: 'not_set_up' } });
  test('the team thread says Not configured with its Set up link', async ({ page }) => {
    await page.goto('/home');
    const c = page.getByTestId('home-command');
    await expect(c).toHaveAttribute('data-depends', 'llm');
    await expect(c.getByTestId('home-command-receipt')).toContainText('The team thread needs a model.');
    await expect(c.locator('a', { hasText: 'Set up' })).toHaveAttribute('href', /\/connections#llm$/);
  });
});
