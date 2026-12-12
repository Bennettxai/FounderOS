import { expect, test } from './fixtures';
import { freshHome, richHome, routeHome } from './mocks/home';

/** M01-U08: Quick actions (§3.2). Each opens its module's flow; off with the provider's reason and Set up. */
test.describe('Quick actions', () => {
  test('each action is a link into its module', async ({ page }) => {
    await routeHome(page, richHome());
    await page.goto('/home');
    const card = page.locator('[data-section="quick_actions"]');
    await expect(card.locator('[data-action="make_computer"]')).toHaveAttribute('href', '/compute?make=1');
    await expect(card.locator('[data-action="add_agent"]')).toHaveAttribute('href', '/agents');
    // (Enter, not a click: the fixed chat bar can sit over the card's bottom edge)
    await card.locator('[data-action="start_edit"]').focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/studio$/);
  });

  test('with llm forced off: the reason and a Set up for the model key', async ({ page }) => {
    await routeHome(page, freshHome({ miosa: 'live', stripe: 'live', llm: 'not_set_up' }));
    await page.goto('/home');
    const card = page.locator('[data-section="quick_actions"]');
    const add = card.locator('[data-action="add_agent"]');
    await expect(add.getByRole('button', { name: 'Add an agent' })).toBeDisabled();
    await expect(add).toContainText('Not set up: Agents need a model key to run.');
    await expect(add.getByRole('button', { name: 'Set up' })).toHaveAttribute('href', /\/connections\?return=%2F#llm$/);
    await expect(add).toHaveAttribute('data-depends', 'llm');
    // make a computer stays a link: its key is there
    await expect(card.locator('[data-action="make_computer"]')).toHaveAttribute('href', '/compute?make=1');
  });

  test('a module switched off omits its action (the server leaves it out)', async ({ page }) => {
    const m = richHome();
    m.sections.quick_actions = { ...m.sections.quick_actions!, data: { actions: m.sections.quick_actions!.data!.actions.filter((a) => a.id !== 'make_computer') } };
    delete m.sections.computers;
    await routeHome(page, m);
    await page.goto('/home');
    const card = page.locator('[data-section="quick_actions"]');
    await expect(card.locator('[data-action]')).toHaveCount(2);
    await expect(card.locator('[data-action="make_computer"]')).toHaveCount(0);
    await expect(page.locator('[data-section="computers"]')).toHaveCount(0);
  });
});
