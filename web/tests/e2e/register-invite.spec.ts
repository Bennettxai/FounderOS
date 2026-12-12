import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures';
import { API_URL, E2E_CSRF, mockApi } from './mock-api';
import { settingsState } from './mocks/settings';

/**
 * W01-SEC-02b: after an install's first account, sign-up is invite-only.
 * The server checks the invite at sign-up (403 cannot_sign_up otherwise) and
 * POST /fos/invites/redeem consumes it. With `?invite=` the register page
 * makes the account and joins the workspace; without one, it says an invite
 * is needed.
 */

const TOKEN = 'ws-e2e.register-invite-secret';
const NEW = { name: 'Rae Newcomer', email: 'rae@example.com', password: 'Rae-Strong-Pass-1' };
const CANNOT = "This FounderOS install takes new accounts by invite only. Ask its owner for an invite link.";

function cors(route: Route): Record<string, string> {
  return {
    'access-control-allow-origin': route.request().headers()['origin'] ?? '*',
    'access-control-allow-credentials': 'true',
    'content-type': 'application/json',
  };
}

/** The install already has its owner; a new person needs an open invite. */
async function inviteOnly(page: Page) {
  const state = settingsState();
  state.invites.push({
    id: 'inv-register',
    token: TOKEN,
    role: 'member',
    email: null,
    note: null,
    created_by_name: 'Ada Founder',
    created_at: '2026-11-22T10:00:00Z',
    expires_at: '2026-11-29T10:00:00Z',
    state: 'open',
  });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const api = await mockApi(page, {
    signedIn: false,
    user: { id: 'user-rae', ...NEW },
    workspaces: [],
    settings: { state, user: { id: 'user-rae', name: NEW.name, email: NEW.email } },
  });
  const signUps: { invite?: string }[] = [];
  // Registered after mockApi, so it answers first: the server's sign-up gate.
  await page.route(`${API_URL}/api/v1/auth/sign-up/email`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (route.request().headers()['x-csrf-token'] !== E2E_CSRF) return route.fallback();
    const body = (route.request().postDataJSON() ?? {}) as { invite?: string; email?: string };
    signUps.push({ invite: body.invite });
    const open = state.invites.some((i) => i.token === body.invite && i.state === 'open');
    if (!open) {
      return route.fulfill({ status: 403, headers: cors(route), body: JSON.stringify({ error: CANNOT, code: 'cannot_sign_up' }) });
    }
    api.state.signedIn = true;
    return route.fulfill({ status: 201, headers: cors(route), body: JSON.stringify({ user: { id: 'user-rae', email: body.email, name: NEW.name } }) });
  });
  return { api, state, signUps };
}

async function fill(page: Page) {
  await page.getByLabel('Name').fill(NEW.name);
  await page.getByLabel('Email').fill(NEW.email);
  await page.getByLabel('Password').fill(NEW.password);
  await page.getByRole('button', { name: 'Create account' }).click();
}

test.describe('register: invite-only sign-up', () => {
  // The refusals are a 403 the browser logs as a failed load.
  test.use({ apiOptions: { signedIn: false }, expectedHttpErrors: ['/api/v1/auth/sign-up/email'] });

  test('with ?invite= the account is made and the workspace joined', async ({ page }) => {
    const { api, state, signUps } = await inviteOnly(page);
    await page.goto(`/register?invite=${encodeURIComponent(TOKEN)}`);
    await fill(page);
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
    expect(signUps).toEqual([{ invite: TOKEN }]);
    const redeem = api.calls.filter((c) => c.method === 'POST' && c.url.pathname === '/api/v1/fos/invites/redeem');
    expect(redeem).toHaveLength(1);
    expect(redeem[0].body).toEqual({ token: TOKEN });
    expect(state.members.some((m) => m.user_id === 'user-rae' && m.role === 'member')).toBe(true);
    expect(state.invites.find((i) => i.token === TOKEN)?.state).toBe('used');
    expect(api.unmocked).toEqual([]);
  });

  test('without an invite the page says one is needed', async ({ page }) => {
    const { api, signUps } = await inviteOnly(page);
    await page.goto('/register');
    await fill(page);
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByText(CANNOT)).toBeVisible();
    await expect(page.getByTestId('register-invite-needed')).toContainText('invite link');
    expect(signUps).toEqual([{ invite: undefined }]);
    expect(api.calls.some((c) => c.url.pathname === '/api/v1/fos/invites/redeem')).toBe(false);
    expect(api.state.signedIn).toBe(false);
    expect(api.unmocked).toEqual([]);
  });

  test('a dead invite in ?invite= gets the same refusal', async ({ page }) => {
    const { signUps } = await inviteOnly(page);
    await page.goto('/register?invite=ws-e2e.not-a-real-secret');
    await fill(page);
    await expect(page.getByText(CANNOT)).toBeVisible();
    await expect(page.getByTestId('register-invite-needed')).toBeVisible();
    expect(signUps).toEqual([{ invite: 'ws-e2e.not-a-real-secret' }]);
  });
});
