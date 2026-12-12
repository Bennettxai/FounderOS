import { expect, test, waitForScreen } from './fixtures';
import { withAgents } from './mocks/agents';

/**
 * R4 (M05-U20): registerToolRenderer(toolName, Component) draws a module's
 * own card for its tool in chat, in place of the generic tool row. The Vite
 * dev build exposes the registry to the page for this check.
 */
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test.use({ apiOptions: withAgents({}, { fakes: ['llm'] }) });

test('a registered renderer replaces the tool row for its tool', async ({ page }) => {
  // /work has no chat dock (2.2 CR80: the conductor bar takes the bottom centre); Home is /home.
  await page.goto('/home');
  await waitForScreen(page);
  await page.evaluate(() => {
    const reg = (globalThis as unknown as { __fosRegisterToolRenderer: (n: string, c: (p: { part: { summary: string } }) => string) => void }).__fosRegisterToolRenderer;
    reg('agents_demo_card', ({ part }) => `Studio card: ${part.summary}`);
  });
  await page.keyboard.press(`${MOD}+j`);
  const dock = page.getByRole('complementary', { name: 'Chat dock' });
  const box = dock.getByRole('textbox', { name: 'Message Team' });
  await box.fill('show me [[tool:agents_demo_card]]');
  await box.press('Enter');
  const row = dock.locator('[data-testid="tool-row"][data-tool="agents_demo_card"]');
  await expect(row).toContainText('Studio card: agents_demo_card ran: demo');
  await expect(row.locator('[data-slot="tool"]')).toHaveCount(0);
  // Another tool keeps the generic row.
  await box.fill('and [[tool:agents_demo_read]]');
  await box.press('Enter');
  await expect(dock.locator('[data-testid="tool-row"][data-tool="agents_demo_read"] [data-slot="tool"]')).toBeVisible();
});
