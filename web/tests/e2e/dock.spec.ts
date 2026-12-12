import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';

/**
 * M05-U01, the chat dock (§3.1): the collapsed bar on every page, the docked
 * panel on Cmd J, screen_context with every message, the width remembered
 * across a reload, and the honest Not set up state with no model.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.describe('with the stub model (Fakes on)', () => {
  test.use({ apiOptions: withAgents({}, { fakes: ['llm'] }) });

  test('Cmd J toggles the panel on three routes, and Escape closes it', async ({ page }) => {
    // /studio itself is a chat route: there Cmd J focuses Studio's composer (M02 §3.1).
    // Not /work: there the conductor bar takes the bottom centre and the dock isn't drawn (2.2 CR80).
    for (const path of ['/home', '/studio/queue', '/usage']) {
      await page.goto(path);
      await waitForScreen(page);
      const dock = page.getByRole('complementary', { name: 'Chat dock' });
      await expect(page.getByTestId('chat-dock-bar')).toBeVisible();
      await page.keyboard.press(`${MOD}+j`);
      await expect(dock).toBeVisible();
      await expect(dock.getByTestId('model-chip')).toHaveText('Stub model');
      await expect(page.getByTestId('chat-dock-bar')).toBeHidden();
      await page.keyboard.press(`${MOD}+j`);
      await expect(dock).toBeHidden();
      await page.keyboard.press(`${MOD}+j`);
      await expect(dock).toBeVisible();
      await dock.getByRole('textbox').first().focus();
      await page.keyboard.press('Escape');
      await expect(dock).toBeHidden();
    }
  });

  test('a message from the bar carries screen_context and opens the team thread', async ({ page, api }) => {
    await page.goto('/studio');
    await waitForScreen(page);
    const bar = page.getByTestId('chat-dock-bar');
    await bar.getByRole('textbox', { name: 'Message the team' }).fill('what is on this screen?');
    await bar.getByRole('textbox', { name: 'Message the team' }).press('Enter');
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock).toBeVisible();
    await expect(dock.getByTestId('agent-thread')).toHaveAttribute('data-thread', 'thread-team');
    await expect(dock.locator('[data-role="assistant"][data-status="done"]')).toContainText('stub reply: what is on this screen?');
    const post = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads/thread-team/messages')!;
    expect((post.body as { screen_context: { route: string } }).screen_context.route).toBe('/studio');
    // From the panel too.
    await dock.getByRole('textbox', { name: 'Message Team' }).fill('and now?');
    await dock.getByRole('textbox', { name: 'Message Team' }).press('Enter');
    await expect(dock.locator('[data-role="assistant"][data-status="done"]').last()).toContainText('stub reply: and now?');
    const second = api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/threads/thread-team/messages')[1]!;
    expect((second.body as { screen_context: { route: string } }).screen_context.route).toBe('/studio');
  });

  test('the width survives a reload', async ({ page }) => {
    await page.goto('/home');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+j`);
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock).toHaveAttribute('data-width', '380');
    await dock.getByTestId('dock-width').click();
    await page.getByRole('menuitemradio', { name: '560 px' }).click();
    await expect(dock).toHaveAttribute('data-width', '560');
    await expect.poll(async () => (await dock.boundingBox())?.width).toBeGreaterThan(540);
    await page.reload();
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+j`);
    await expect(page.getByRole('complementary', { name: 'Chat dock' })).toHaveAttribute('data-width', '560');
  });
});

test.describe('with no model provider', () => {
  test('the bar shows Not set up with a Set up link, the composer is disabled, and no reply renders', async ({ page, api }) => {
    await page.goto('/home');
    await waitForScreen(page);
    const bar = page.getByTestId('chat-dock-bar');
    await expect(bar.getByText('Not set up')).toBeVisible();
    await expect(bar.getByTestId('chat-not-configured')).toContainText('Agent chat needs a model key.');
    await expect(bar.locator('a[href$="/connections#llm"]')).toBeVisible();
    await expect(bar.getByRole('textbox', { name: 'Message the team' })).toBeDisabled();
    await page.keyboard.press(`${MOD}+j`);
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock.getByTestId('chat-not-configured')).toContainText('Agent chat needs a model key.');
    await expect(dock.getByTestId('model-chip')).toHaveText('Not set up');
    await expect(dock.getByRole('textbox', { name: 'Message Team' })).toBeDisabled();
    await expect(dock.locator('[data-role="assistant"]')).toHaveCount(0);
    expect(api.calls.filter((c) => c.method === 'POST' && c.url.pathname.includes('/messages'))).toHaveLength(0);
  });
});
