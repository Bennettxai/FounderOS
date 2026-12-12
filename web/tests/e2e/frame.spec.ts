import type { Page } from '@playwright/test';
import { E2E_WORKSPACE, expect, test, waitForScreen } from './fixtures';
import { E2E_CSRF, E2E_USER, E2E_WORKSPACES, mockApi } from './mock-api';
import { settingsState } from './mocks/settings';

/**
 * The app frame (SPEC §7.2, §7.3, §6.6): sign in, the session guard, the
 * workspace switcher, the Fakes on badge, Cmd K, Cmd J, the rail and its
 * keys (2.2 C §3.11, CR80: it replaced 2.1's grouped sidebar), Cmd B, module
 * switches, the bell and the user menu, all on the mocked API. Plus the M12
 * hooks: /join open to everyone, /join and /welcome without the shell, and the
 * once-per-session first-run redirect to /welcome.
 */

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const topbar = (page: Page) => page.locator('[data-slot="app-topbar"]');
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]');
/** The rail's items (the kit sidebar's menu buttons, CR80). */
const railItem = (page: Page, name: string) => sidebar(page).locator('[data-slot="sidebar-menu-button"]', { hasText: new RegExp(`^${name}$`) });
/** P's Apps drawer, opened from the rail: 2.1's modules are its rows (D49). */
async function openApps(page: Page) {
  await railItem(page, 'Apps').click();
  await expect(page.getByTestId('apps-drawer')).toBeVisible();
  return page.getByTestId('apps-drawer');
}
const switcher = (page: Page) => page.getByTestId('workspace-switcher');

test.describe('signed out', () => {
  test.use({ apiOptions: { signedIn: false } });

  test('the guard sends a signed-out user to /login, and back after signing in', async ({ page, api }) => {
    await page.goto('/studio');
    await expect(page).toHaveURL(/\/login\?redirect=%2Fstudio$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    // Nothing signed-in loaded behind the guard.
    expect(api.calls.filter((c) => c.url.pathname.startsWith('/api/v1/workspaces'))).toHaveLength(0);

    await page.getByLabel('Email').fill(E2E_USER.email);
    await page.getByLabel('Password').fill(E2E_USER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/studio$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible();
    await expect(switcher(page)).toContainText(E2E_WORKSPACES[0]!.name);
    const signIn = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/auth/sign-in/email')!;
    expect(signIn.headers['x-csrf-token']).toBe(E2E_CSRF);
    expect(signIn.body).toEqual({ email: E2E_USER.email, password: E2E_USER.password });
  });

  test.describe('wrong password', () => {
    test.use({ expectedHttpErrors: ['/api/v1/auth/sign-in/email'] });
    test('shows the server error and stays on /login', async ({ page }) => {
      await page.goto('/login');
      await page.getByLabel('Email').fill(E2E_USER.email);
      await page.getByLabel('Password').fill('nope-nope-nope');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByText('Invalid email or password')).toBeVisible();
      await expect(page).toHaveURL(/\/login$/);
    });
  });

  test('register creates the account and lands on Home', async ({ page, api }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await expect(page).toHaveURL(/\/register/);
    await page.getByLabel('Name').fill('Grace Builder');
    await page.getByLabel('Email').fill('grace@example.com');
    await page.getByLabel('Password').fill('Another-Strong-Pass');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    const signUp = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/auth/sign-up/email')!;
    expect(signUp.body).toEqual({ name: 'Grace Builder', email: 'grace@example.com', password: 'Another-Strong-Pass' });
    expect(signUp.headers['x-csrf-token']).toBe(E2E_CSRF);
  });
});

test('a signed-in user skips /login', async ({ page }) => {
  await page.goto('/login?redirect=%2Fusage');
  await expect(page).toHaveURL(/\/usage$/);
  await waitForScreen(page);
});

test('an off-site redirect after sign-in is ignored', async ({ page }) => {
  await page.goto('/login?redirect=%2F%2Fevil.example');
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
});

test('sign out from the user menu returns to /login', async ({ page, api }) => {
  await page.goto('/');
  await waitForScreen(page);
  await sidebar(page).getByRole('button', { name: new RegExp(E2E_USER.name!) }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(api.calls.some((c) => c.method === 'POST' && c.url.pathname === '/api/v1/auth/sign-out')).toBe(true);
  // The guard now holds: Home sends us back to /login.
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test.describe('two workspaces', () => {
  test.use({
    apiOptions: {
      workspaces: [...E2E_WORKSPACES, { id: 'ws-second', name: 'Contoso', slug: 'contoso', owner_id: E2E_USER.id }],
    },
  });

  test('switching workspace changes the header, X-Workspace-ID and the event stream', async ({ page, api }) => {
    await page.goto('/studio');
    await waitForScreen(page);
    await expect(switcher(page)).toContainText('Northwind');
    await expect(topbar(page).getByTestId('topbar-page')).toHaveText('Studio');

    await switcher(page).click();
    await page.getByRole('menuitemradio', { name: 'Contoso' }).click();

    await expect(switcher(page)).toContainText('Contoso');
    expect(await page.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe('ws-second');
    await expect
      .poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/events').map((c) => c.url.searchParams.get('workspace_id')))
      .toEqual([E2E_WORKSPACE, 'ws-second']);
    // Workspace data refetches with the new header.
    await expect
      .poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/system').map((c) => c.headers['x-workspace-id']).at(-1))
      .toBe('ws-second');
  });

  test('a stored workspace the user left falls back to their first', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('fos-workspace-id', 'ws-gone'));
    await page.goto('/');
    await waitForScreen(page);
    await expect(switcher(page)).toContainText('Northwind');
    expect(await page.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe(E2E_WORKSPACE);
  });
});

test('create a workspace from the switcher', async ({ page, api }) => {
  await page.goto('/');
  await waitForScreen(page);
  await switcher(page).click();
  await page.getByRole('menuitem', { name: 'Create workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a workspace' });
  await dialog.getByLabel('Workspace name').fill('Fabrikam');
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog).toBeHidden();
  await expect(switcher(page)).toContainText('Fabrikam');
  const create = api.calls.find((c) => c.method === 'POST' && c.url.pathname === '/api/v1/workspaces')!;
  expect(create.body).toEqual({ name: 'Fabrikam' });
  expect(create.headers['x-csrf-token']).toBe(E2E_CSRF);
});

test.describe('no workspace yet', () => {
  test.use({ apiOptions: { workspaces: [] }, withWorkspace: false });

  test('offers the create-a-workspace path and opens no event stream until there is one', async ({ page, api }) => {
    await page.goto('/');
    await expect(page.getByTestId('first-workspace')).toBeVisible();
    await expect(switcher(page)).toContainText('No workspace');
    expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/events')).toHaveLength(0);

    await page.getByTestId('first-workspace').getByLabel('Workspace name').fill('Tailspin');
    await page.getByTestId('first-workspace').getByRole('button', { name: 'Create workspace' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await expect(switcher(page)).toContainText('Tailspin');
    await expect.poll(() => api.calls.filter((c) => c.url.pathname === '/api/v1/fos/events').map((c) => c.url.searchParams.get('workspace_id'))).toEqual(['ws-tailspin']);
  });
});

test.describe('Fakes on badge', () => {
  test('is hidden while no fake is on', async ({ page, api }) => {
    await page.goto('/');
    await waitForScreen(page);
    await expect.poll(() => api.calls.some((c) => c.url.pathname === '/api/v1/fos/system')).toBe(true);
    await expect(page.getByTestId('fakes-badge')).toHaveCount(0);
    await expect(topbar(page)).not.toContainText('Fakes on');
  });

  test.describe('with fakes on', () => {
    test.use({ apiOptions: { fakes: ['llm', 'miosa'] } });
    test('shows Fakes on and names them', async ({ page, api }) => {
      await page.goto('/');
      await expect(page.getByTestId('fakes-badge')).toHaveText('Fakes on');
      await expect(page.getByTestId('fakes-badge')).toHaveAttribute('aria-label', 'Fakes on: llm, miosa');
      const call = api.calls.find((c) => c.url.pathname === '/api/v1/fos/system')!;
      expect(call.headers['x-workspace-id']).toBe(E2E_WORKSPACE);
    });
  });

  test.describe('while the system route answers 404', () => {
    test.use({ apiOptions: { fakes: null }, expectedHttpErrors: ['/api/v1/fos/system'] });
    test('stays hidden', async ({ page, api }) => {
      await page.goto('/');
      await waitForScreen(page);
      await expect.poll(() => api.calls.some((c) => c.url.pathname === '/api/v1/fos/system')).toBe(true);
      await expect(page.getByTestId('fakes-badge')).toHaveCount(0);
    });
  });
});

test.describe('keyboard', () => {
  test('Cmd K opens global search (M07 palette), honest while the brain is not set up', async ({ page }) => {
    await page.goto('/');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('group', { name: 'Navigation' })).toContainText('Home');
    await page.keyboard.type('pricing');
    await expect(dialog.getByRole('combobox')).toHaveValue('pricing');
    await expect(dialog.getByRole('group', { name: 'Brain' }).getByRole('option', { name: /^The brain is not set up/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('typing in the top bar search opens the same palette', async ({ page }) => {
    await page.goto('/');
    await waitForScreen(page);
    await topbar(page).getByRole('searchbox').or(topbar(page).getByPlaceholder('Search')).first().click();
    await page.keyboard.type('q');
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
  });

  test('Cmd J toggles the chat dock panel beside the page (M05)', async ({ page }) => {
    // Not /work: the conductor bar owns its bottom centre and the dock isn't drawn there (CR80).
    await page.goto('/usage');
    await waitForScreen(page);
    // Collapsed: the bar is on the page; with no model it says so honestly.
    await expect(page.getByTestId('chat-dock-bar')).toContainText('Not set up');
    const dock = page.getByRole('complementary', { name: 'Chat dock' });
    await expect(dock).toHaveCount(0);
    await page.keyboard.press(`${MOD}+j`);
    await expect(dock).toBeVisible();
    await expect(dock.getByTestId('agent-thread')).toBeVisible();
    await expect(page.getByTestId('chat-dock-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press(`${MOD}+j`);
    await expect(dock).toBeHidden();
    await page.getByTestId('chat-dock-toggle').click();
    await expect(dock).toBeVisible();
    await dock.getByRole('button', { name: 'Close the chat dock' }).click();
    await expect(dock).toBeHidden();
  });

  test('Alt 1 to Alt 6 jump to the rail items, top to bottom (C §3.6)', async ({ page }) => {
    await page.goto('/studio');
    await waitForScreen(page);
    const expected: [string, RegExp][] = [
      ['Alt+Digit3', /\/brain$/],
      ['Alt+Digit6', /\/settings$/],
      ['Alt+Digit4', /\/agents$/],
      ['Alt+Digit1', /\/work$/],
    ];
    for (const [key, url] of expected) {
      await page.keyboard.press(key);
      await expect(page).toHaveURL(url);
      await waitForScreen(page);
    }
    // 2.1's bare digits went with its sidebar.
    await page.locator('body').press('3');
    await expect(page).toHaveURL(/\/work$/);
  });

  test('rail keys typed into a field do not navigate', async ({ page }) => {
    await page.goto('/studio');
    await waitForScreen(page);
    await page.keyboard.press(`${MOD}+k`);
    await expect(page.getByRole('dialog', { name: 'Command palette' }).getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Alt+Digit3');
    await page.keyboard.type('3');
    await expect(page).toHaveURL(/\/studio$/);
  });

  test('Cmd B collapses the rail to icons and back', async ({ page }) => {
    await page.goto('/');
    await waitForScreen(page);
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
    await page.keyboard.press(`${MOD}+b`);
    await expect(sidebar(page)).toHaveAttribute('data-state', 'collapsed');
    await expect(sidebar(page)).toHaveAttribute('data-collapsible', 'icon');
    await page.keyboard.press(`${MOD}+b`);
    await expect(sidebar(page)).toHaveAttribute('data-state', 'expanded');
  });
});

test.describe('rail', () => {
  test('shows the rail items and marks the current page; the 2.1 groups are gone', async ({ page }) => {
    await page.goto('/brain/files');
    await waitForScreen(page);
    const nav = sidebar(page);
    await expect(nav.locator('[data-slot="sidebar-menu-button"]')).toHaveText(['Work', 'Terminals', 'Brain', 'Agents', 'Apps', 'Settings']);
    for (const group of ['Make', 'Workforce', 'Knowledge', 'System']) await expect(nav.getByText(group, { exact: true })).toHaveCount(0);
    // One Brain route (W06-23): /brain/files is the Brain page, so Brain is current and the crumb is Brain alone.
    await expect(nav.getByRole('link', { name: 'Brain', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(topbar(page).getByTestId('topbar-page')).toHaveText('Brain');
    await expect(topbar(page)).not.toContainText('Files');
    // 2.1's modules are Apps rows (D49).
    const drawer = await openApps(page);
    for (const id of ['home', 'chat', 'studio', 'contentlab', 'funnel', 'skills', 'compute', 'connections', 'usage', 'blueprint']) await expect(drawer.locator(`[data-app-row="${id}"]`)).toBeVisible();
    await drawer.locator('[data-app-row="usage"] [data-row-open]').click();
    await expect(page).toHaveURL(/\/usage$/);
  });

  test.describe('with modules switched off in Settings', () => {
    test.use({
      apiOptions: {
        modules: [
          { module: 'studio', enabled: false },
          { module: 'contentlab', enabled: false },
          { module: 'brain', enabled: false },
          { module: 'home', enabled: true, locked: true },
          { module: 'settings', enabled: false, locked: true },
        ],
      },
    });

    test('hides them, keeps the locked ones, and answers their routes with Page not found', async ({ page }) => {
      await page.goto('/agents');
      await waitForScreen(page);
      const nav = sidebar(page);
      await expect(nav.getByRole('link', { name: 'Brain', exact: true })).toHaveCount(0);
      await expect(nav.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
      const drawer = await openApps(page);
      await expect(drawer.locator('[data-app-row="studio"]')).toHaveCount(0);
      await expect(drawer.locator('[data-app-row="contentlab"]')).toHaveCount(0);
      await expect(drawer.locator('[data-app-row="funnel"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // The keys count visible items only: with Brain off, Alt 3 is Agents.
      await page.keyboard.press('Alt+Digit1');
      await expect(page).toHaveURL(/\/work$/);
      await page.keyboard.press('Alt+Digit3');
      await expect(page).toHaveURL(/\/agents$/);
      await page.goto('/studio');
      await expect(page.getByTestId('not-found')).toContainText('Page not found');
    });
  });
});

test.describe('notifications', () => {
  test.use({
    apiOptions: {
      unread: 2,
      notifications: [
        { id: 'n1', title: 'Render finished', body: 'Your edit is ready to watch', created_at: '2026-11-22T09:00:00Z', is_read: false },
        { id: 'n2', title: 'Invite accepted', created_at: '2026-11-21T09:00:00Z', is_read: true },
      ],
    },
  });

  test('the bell shows the unread count and opens the inbox; the stream is open', async ({ page, api }) => {
    await page.goto('/');
    await waitForScreen(page);
    const bell = topbar(page).getByRole('button', { name: 'Notifications, 2 unread' });
    await expect(bell).toBeVisible();
    expect(api.calls.some((c) => c.url.pathname === '/api/v1/notifications/stream')).toBe(true);
    await bell.click();
    const inbox = page.getByTestId('notifications-inbox');
    await expect(inbox).toContainText('Render finished');
    await expect(inbox).toContainText('Invite accepted');
  });
});

test.describe('unknown unread count', () => {
  test.use({ apiOptions: { unread: null }, expectedHttpErrors: ['/api/v1/notifications/unread-count'] });
  test('the bell shows no count', async ({ page, api }) => {
    await page.goto('/');
    await waitForScreen(page);
    await expect.poll(() => api.calls.some((c) => c.url.pathname === '/api/v1/notifications/unread-count')).toBe(true);
    await expect(topbar(page).getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  });
});

test('appearance picks apply at once and update the cookie mirror', async ({ page, context }) => {
  await page.goto('/');
  await waitForScreen(page);
  await topbar(page).getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'Ember' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'ember');
  await page.getByRole('radio', { name: 'Black' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-ground', 'black');
  const cookie = (await context.cookies()).find((c) => c.name === 'fos-appearance');
  expect(JSON.parse(decodeURIComponent(cookie!.value))).toMatchObject({ ground: 'black', accent: 'ember' });
});

// ---- M12 hooks: invite accept, onboarding, the chat switch ----

const INVITE_TOKEN = 'ws-e2e.frame-secret';
const SAM = { id: 'user-sam', name: 'Sam Seller', email: 'sam@example.com', password: 'Sam-Password-123' };
const sidebarCount = (page: Page) => page.locator('[data-slot="sidebar"]').count();

/** Settings state with one open member invite to Northwind. */
function withInvite() {
  const state = settingsState();
  state.invites.push({
    id: 'inv-frame',
    token: INVITE_TOKEN,
    role: 'member',
    email: null,
    note: null,
    created_by_name: 'Ada Founder',
    created_at: '2026-11-22T10:00:00Z',
    expires_at: '2026-11-29T10:00:00Z',
    state: 'open',
  });
  return state;
}

/** Sam, signed out, with his own workspace; Northwind has invited him. */
async function samSignedOut(page: Page) {
  const state = withInvite();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const api = await mockApi(page, {
    signedIn: false,
    user: SAM,
    workspaces: [{ id: 'ws-sam', name: 'Sam and Co', slug: 'sam-co', owner_id: SAM.id }],
    settings: { state, user: { id: SAM.id, name: SAM.name, email: SAM.email } },
  });
  return { state, api };
}

test.describe('invite accept (/join)', () => {
  test('a signed-out visitor keeps the token through the guard, signs up, and lands back on /join', async ({ page }) => {
    const { state, api } = await samSignedOut(page);
    await page.goto(`/join/${INVITE_TOKEN}`);
    await expect(page).toHaveURL(/\/join$/);
    expect(page.url()).not.toContain('/login');
    const summary = page.getByTestId('invite-summary');
    await expect(summary).toContainText('Join Northwind');
    expect(await sidebarCount(page)).toBe(0);

    await page.getByRole('button', { name: 'Create one' }).click();
    await expect(page).toHaveURL(/\/register\?redirect=%2Fjoin$/);
    await page.getByLabel('Name').fill(SAM.name);
    await page.getByLabel('Email').fill('sam.new@example.com');
    await page.getByLabel('Password').fill(SAM.password);
    await page.getByRole('button', { name: 'Create account' }).click();

    await expect(page).toHaveURL(/\/join$/);
    await summary.getByRole('button', { name: 'Accept' }).click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    expect(state.members.some((m) => m.user_id === SAM.id && m.role === 'member')).toBe(true);
    expect(api.calls.filter((c) => c.url.pathname === '/api/v1/fos/invites/redeem')).toHaveLength(1);
    expect(api.unmocked).toEqual([]);
  });

  test('sign-in from /login?redirect=/join lands back on /join with the token', async ({ page }) => {
    const { api } = await samSignedOut(page);
    await page.goto(`/join/${INVITE_TOKEN}`);
    await expect(page).toHaveURL(/\/join$/);
    await page.goto('/login?redirect=%2Fjoin');
    await page.getByLabel('Email').fill(SAM.email);
    await page.getByLabel('Password').fill(SAM.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/join$/);
    await expect(page.getByTestId('invite-summary').getByRole('button', { name: 'Accept' })).toBeVisible();
    expect(api.unmocked).toEqual([]);
  });

  test('a signed-in user opens /join without being sent away', async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mockApi(page, { settings: { state: withInvite() } });
    await page.goto(`/join/${INVITE_TOKEN}`);
    await expect(page).toHaveURL(/\/join$/);
    await expect(page.getByTestId('invite-summary')).toContainText('Join Northwind');
    expect(await sidebarCount(page)).toBe(0);
  });
});

test.describe('/join and /welcome without the shell, no workspace yet', () => {
  test.use({ apiOptions: { workspaces: [] }, withWorkspace: false });

  test('neither shows the sidebar, the top bar or the create-a-workspace screen', async ({ page }) => {
    await page.goto('/welcome');
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome to FounderOS' })).toBeVisible();
    await expect(page).toHaveURL(/\/welcome$/);
    expect(await sidebarCount(page)).toBe(0);
    await expect(topbar(page)).toHaveCount(0);
    await expect(page.getByTestId('first-workspace')).toHaveCount(0);

    await page.goto('/join');
    await expect(page.getByTestId('invite-dead')).toBeVisible();
    expect(await sidebarCount(page)).toBe(0);
    await expect(topbar(page)).toHaveCount(0);
    await expect(page.getByTestId('first-workspace')).toHaveCount(0);
  });
});

test.describe('first-run redirect to /welcome', () => {
  test.use({ welcomeChecked: false });

  test('sends the owner there once per session while onboarding is unfinished', async ({ page, api }) => {
    await page.goto('/studio');
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome to FounderOS' })).toBeVisible();
    expect(await sidebarCount(page)).toBe(0);
    const check = api.calls.find((c) => c.url.pathname === '/api/v1/fos/settings/onboarding')!;
    expect(check.headers['x-workspace-id']).toBe(E2E_WORKSPACE);
    // Checked once: the rest of the session goes where it's sent.
    await page.goto('/studio');
    await expect(page).toHaveURL(/\/studio$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible();
  });

  test.describe('finished onboarding', () => {
    const done = settingsState();
    done.onboarding = { ...done.onboarding, step: 'done', completed_at: '2026-11-22T10:00:00Z' };
    test.use({ apiOptions: { settings: { state: done } } });
    test('stays where it was sent', async ({ page, api }) => {
      await page.goto('/studio');
      await expect(page.getByRole('heading', { level: 1, name: 'Studio' })).toBeVisible();
      await expect(page).toHaveURL(/\/studio$/);
      expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/settings/onboarding')).toBe(true);
    });
  });

  test.describe('a member who is not the owner', () => {
    test.use({ apiOptions: { workspaces: [{ id: 'ws-e2e', name: 'Northwind', slug: 'northwind', owner_id: 'user-owner' }] } });
    test('is not sent to /welcome', async ({ page, api }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
      expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/settings/onboarding')).toBe(false);
    });
  });

  test.describe('a new user with no workspace', () => {
    test.use({ apiOptions: { workspaces: [] }, withWorkspace: false });
    test('goes to /welcome once the first workspace exists', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('first-workspace')).toBeVisible();
      await page.getByTestId('first-workspace').getByLabel('Workspace name').fill('Tailspin');
      await page.getByTestId('first-workspace').getByRole('button', { name: 'Create workspace' }).click();
      await expect(page).toHaveURL(/\/welcome$/);
      expect(await page.evaluate(() => localStorage.getItem('fos-workspace-id'))).toBe('ws-tailspin');
    });
  });
});

test.describe('Chat has its own module switch', () => {
  test.use({ apiOptions: { modules: [{ module: 'chat', enabled: false }] } });
  test('chat off hides Chat and keeps Agents', async ({ page }) => {
    await page.goto('/studio');
    await waitForScreen(page);
    const drawer = await openApps(page);
    await expect(drawer.locator('[data-app-row="chat"]')).toHaveCount(0);
    await expect(drawer.locator('[data-app-row="agents"]')).toBeVisible();
    await expect(sidebar(page).getByRole('link', { name: 'Agents', exact: true })).toBeVisible();
    await page.goto('/chat');
    await expect(page.getByTestId('not-found')).toContainText('Page not found');
  });
});
