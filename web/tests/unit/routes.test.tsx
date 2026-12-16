import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NAV, NAV_ITEMS, activeNavItem } from '@/app/nav';
import { BRAIN_LINKS } from '@/modules/brain/links';
import { Providers } from '@/app/providers';
import { createQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { getWorkspaceId, setWorkspaceId } from '@/api/workspace';
import { markWelcomeChecked, WELCOME_CHECK_KEY } from '@/lib/welcome-check';
import { SESSION_KEY } from '@/lib/session';
import { workspacesQuery } from '@/lib/workspaces';
import { readInviteToken } from '@/modules/settings/join';
import { computeKeys } from '@/modules/compute/api';
import { teamGraphQuery } from '@/modules/home/api';
import { terminalsKeys } from '@/modules/terminals/api';
import { asEventSource, FakeEventSource } from './fake-event-source';
import { backendFetch, createBackend, UNIT_USER, type Backend } from './mock-backend';

// The typed API client binds fetch when it is created: install the stand-in first.
const backend = vi.hoisted(() => {
  const ref: { current: Backend | null; fetch: typeof fetch | null } = { current: null, fetch: null };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => ref.fetch!(input, init)) as typeof fetch;
  return ref;
});

function renderAt(path: string, queryClient = createQueryClient()) {
  const router = createAppRouter(queryClient, { history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return router;
}

beforeEach(() => {
  backend.current = createBackend();
  backend.fetch = backendFetch(backend.current);
  vi.stubGlobal('EventSource', asEventSource);
  FakeEventSource.reset();
  setWorkspaceId(null);
  localStorage.removeItem(WELCOME_CHECK_KEY);
});

afterEach(cleanup);

describe('sidebar model (SPEC §7.3)', () => {
  it('has the groups and routes in order', () => {
    expect(NAV.map((s) => s.label ?? null)).toEqual([null, 'Make', 'Workforce', 'Knowledge', 'System']);
    expect(NAV_ITEMS.map((i) => `${i.label} ${i.href}`)).toEqual([
      'Home /',
      'Chat /chat',
      'Studio /studio',
      'Content Lab /lab',
      'Funnel /funnel',
      'Agents /agents',
      'Skills /skills',
      'Compute /compute',
      'Brain /brain',
      'Connections /connections',
      'Usage /usage',
      'Blueprint /blueprint',
      'Settings /settings',
    ]);
  });

  it('never lets Home, Connections or Settings be switched off', () => {
    expect(NAV_ITEMS.filter((i) => !i.switchable).map((i) => i.id)).toEqual(['home', 'connections', 'settings']);
  });

  it('finds the active item by path prefix, Home only exactly', () => {
    expect(activeNavItem('/')?.id).toBe('home');
    expect(activeNavItem('/brain/files')?.id).toBe('brain');
    expect(activeNavItem('/settings/people')?.id).toBe('settings');
    expect(activeNavItem('/studio/')?.id).toBe('studio');
    expect(activeNavItem('/studiox')).toBeNull();
    expect(activeNavItem('/nowhere')).toBeNull();
  });
});

describe('route placeholders, signed in', () => {
  // Built modules have their own screen tests (Settings: tests/e2e/settings-*.spec.ts; Connections: tests/e2e/connections-*.spec.ts; Compute: tests/e2e/compute.spec.ts; Usage: tests/e2e/usage.spec.ts; Agents: tests/e2e/agents-*.spec.ts; Studio: tests/e2e/studio-*.spec.ts; Skills: tests/e2e/skill*.spec.ts; Funnel: tests/e2e/funnel-*.spec.ts; Blueprint: tests/e2e/blueprint-*.spec.ts; Content Lab: tests/e2e/lab-*.spec.ts).
  for (const item of NAV_ITEMS.filter((i) => i.id !== 'brain' && i.id !== 'settings' && i.id !== 'connections' && i.id !== 'chat' && i.id !== 'compute' && i.id !== 'usage' && i.id !== 'agents' && i.id !== 'studio' && i.id !== 'skills' && i.id !== 'funnel' && i.id !== 'blueprint' && i.id !== 'home' && i.id !== 'lab')) {
    it(`${item.href} renders the ${item.label} placeholder in the frame`, async () => {
      renderAt(item.href);
      expect(await screen.findByRole('heading', { level: 1, name: item.label })).toBeTruthy();
      expect(screen.getByTestId('module-placeholder').textContent).toContain(`${item.label} isn't built yet`);
      expect(screen.getByTestId('workspace-switcher').textContent).toContain('Northwind');
    });
  }

  for (const link of [{ href: '/brain' }, ...BRAIN_LINKS]) {
    it(`${link.href} renders the one Brain page (W06-23)`, async () => {
      const router = renderAt(link.href);
      expect(await screen.findByRole('heading', { level: 1, name: 'Brain' })).toBeTruthy();
      expect(await screen.findByTestId('brain-page')).toBeTruthy();
      expect(router.state.location.pathname).toBe(link.href);
    });
  }

  it('/brain/tree redirects to /brain', async () => {
    const router = renderAt('/brain/tree');
    await screen.findByTestId('brain-page');
    await waitFor(() => expect(router.state.location.pathname).toBe('/brain'));
  });

  it('types and cleans /brain/ask search params', async () => {
    const router = renderAt('/brain/ask?q=%20pricing%20');
    await screen.findByRole('heading', { level: 1, name: 'Brain' });
    expect(router.state.location.search).toEqual({ q: 'pricing' });
    cleanup();
    const empty = renderAt('/brain/ask?q=');
    await screen.findByRole('heading', { level: 1, name: 'Brain' });
    expect(empty.state.location.search.q).toBeUndefined();
  });

  it('an unknown address shows Page not found with a way home', async () => {
    renderAt('/nowhere');
    expect(await screen.findByText('Page not found')).toBeTruthy();
    // the library Button renders the router link with role="button"
    const home = screen.getByRole('button', { name: 'Go to Home' });
    expect(home.tagName).toBe('A');
    expect(home.getAttribute('href')).toBe('/');
  });

  it('opens the workspace stream once the workspace is confirmed, and the notification stream', async () => {
    // 2.2 (P-apps.md §7): Home is at /home; / redirects to the landing.
    renderAt('/home');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    const urls = FakeEventSource.instances.map((e) => new URL(e.url));
    expect(urls.filter((u) => u.pathname === '/api/v1/fos/events').map((u) => u.searchParams.get('workspace_id'))).toEqual(['ws-unit']);
    expect(urls.some((u) => u.pathname === '/api/v1/notifications/stream' && !u.searchParams.has('workspace_id'))).toBe(true);
  });
});

describe('session guard', () => {
  it('sends a signed-out user to /login with the way back', async () => {
    backend.current!.signedIn = false;
    const router = renderAt('/studio?tab=x');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.search).toEqual({ redirect: '/studio?tab=x' });
  });

  it('keeps a signed-in user off /register', async () => {
    // 2.2 (P-16): / then follows the landing, here FOS_LANDING=home.
    backend.current!.routes['GET /api/v1/fos/apps/state'] = () => Response.json({ landing: 'home', pins: [] });
    const router = renderAt('/register');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(router.state.location.pathname).toBe('/home');
  });

  it('shows the error state when the server cannot be reached', async () => {
    backend.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    renderAt('/');
    expect(await screen.findByText(/can't reach its server/)).toBeTruthy();
  });
});

describe('first-run redirect (M12 §3.9)', () => {
  const onboarding = (completed_at: string | null) => () =>
    Response.json({ step: completed_at ? 'done' : 'profile', skipped: [], scan_state: 'idle', scan_error: null, needs: { gmail: false, llm: false }, completed_at });

  it('sends the owner of an unfinished workspace to /welcome, once per session', async () => {
    backend.current!.routes['GET /api/v1/fos/settings/onboarding'] = onboarding(null);
    const router = renderAt('/studio');
    await waitFor(() => expect(router.state.location.pathname).toBe('/welcome'));
    expect(document.querySelector('[data-slot="sidebar"]')).toBeNull();
    cleanup();
    const again = renderAt('/studio');
    expect(await screen.findByRole('heading', { level: 1, name: 'Studio' })).toBeTruthy();
    expect(again.state.location.pathname).toBe('/studio');
  });

  it('leaves finished onboarding alone', async () => {
    backend.current!.routes['GET /api/v1/fos/settings/onboarding'] = onboarding('2026-11-22T10:00:00Z');
    const router = renderAt('/studio');
    expect(await screen.findByRole('heading', { level: 1, name: 'Studio' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/studio');
  });

  it('leaves members who are not the owner alone', async () => {
    backend.current!.workspaces = [{ id: 'ws-unit', name: 'Northwind', slug: 'northwind', owner_id: 'someone-else' }];
    backend.current!.routes['GET /api/v1/fos/settings/onboarding'] = onboarding(null);
    const router = renderAt('/home');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/home');
    expect(backend.current!.calls.some((c) => c.path === '/api/v1/fos/settings/onboarding')).toBe(false);
  });
});

describe('/join is open', () => {
  it('keeps a signed-out visitor on the invite page', async () => {
    backend.current!.signedIn = false;
    const router = renderAt('/join/ws-unit.secret');
    await waitFor(() => expect(router.state.location.pathname).toBe('/join'));
    expect(document.querySelector('[data-slot="sidebar"]')).toBeNull();
  });
});

describe('workspace changes', () => {
  const next = { id: 'ws-next', name: 'Contoso', slug: 'contoso', owner_id: 'other' };
  const keys = [terminalsKeys.sessions, teamGraphQuery.queryKey, computeKeys.list()];
  const preview = () => Response.json({
    workspace_name: next.name, role: 'member', invited_by_name: 'Owner', expires_at: '2099-01-01T00:00:00Z',
  });

  it('redeems once, refreshes membership and clears outgoing workspace data before landing', async () => {
    const api = backend.current!;
    setWorkspaceId('ws-unit');
    markWelcomeChecked('s1');
    api.routes['POST /api/v1/fos/invites/peek'] = preview;
    api.routes['POST /api/v1/fos/invites/redeem'] = () => {
      api.workspaces.push(next);
      return Response.json({ workspace_id: next.id });
    };
    api.routes['GET /api/v1/fos/apps/state'] = () => Response.json({ landing: 'home', pins: [] });
    const router = renderAt('/join/invitation');
    const qc = router.options.context.queryClient;
    await qc.fetchQuery(workspacesQuery);
    for (const key of keys) qc.setQueryData<unknown>(key, { workspace: 'ws-unit' });
    const accept = await screen.findByRole('button', { name: 'Accept' });
    const session = qc.getQueryData(SESSION_KEY);
    fireEvent.click(accept);
    await waitFor(() => expect(router.state.location.pathname).toBe('/home'));
    for (const key of keys) expect(qc.getQueryData(key)).toBeUndefined();
    expect(qc.getQueryData(SESSION_KEY)).toBe(session);
    expect(readInviteToken()).toBeNull();
    for (const action of ['peek', 'redeem']) expect(api.calls.filter(c => c.path.endsWith('/invites/' + action))).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId('workspace-switcher').textContent).toContain(next.name));
    expect(getWorkspaceId()).toBe(next.id);
    expect(api.calls.find(c => c.path.endsWith('/apps/state'))?.headers.get('X-Workspace-ID')).toBe(next.id);
  });

  it('leaves the current workspace and session cache intact if an invite expired', async () => {
    setWorkspaceId('ws-unit');
    backend.current!.routes['POST /api/v1/fos/invites/peek'] = preview;
    const router = renderAt('/join/expired');
    const qc = router.options.context.queryClient;
    qc.setQueryData(terminalsKeys.sessions, { rows: [{ id: 'original' }], available: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }));
    expect(await screen.findByTestId('invite-dead')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/join');
    expect(getWorkspaceId()).toBe('ws-unit');
    expect(qc.getQueryData(terminalsKeys.sessions)).toEqual({ rows: [{ id: 'original' }], available: true });
    expect(readInviteToken()).toBeNull();
  });

  it.each([['member', next.owner_id], ['owner', UNIT_USER.id]])('clears stale workspace records when the %s loses access to the stored workspace', async (_, owner_id) => {
    setWorkspaceId('ws-removed');
    backend.current!.workspaces = [{ ...next, owner_id }];
    const qc = createQueryClient();
    for (const key of keys) qc.setQueryData<unknown>(key, { workspace: 'ws-removed' });
    renderAt('/home', qc);
    await waitFor(() => expect(screen.getByTestId('workspace-switcher').textContent).toContain(next.name));
    expect(getWorkspaceId()).toBe(next.id);
    for (const key of keys) expect(qc.getQueryData(key)).toBeUndefined();
    expect(qc.getQueryData(workspacesQuery.queryKey)?.[0]?.id).toBe(next.id);
  });

  it('opens the remembered canvas of the destination when switching without leaving Work', async () => {
    const api = backend.current!;
    api.workspaces.push(next);
    setWorkspaceId('ws-unit');
    const key = 'fos-work-last-space:' + next.id;
    const first = 'fos-work-last-space:ws-unit';
    localStorage.removeItem(first);
    localStorage.setItem(key, 'studio');
    api.routes['GET /api/v1/fos/canvas/spaces/default'] = () =>
      Response.json({ id: getWorkspaceId() + '-home', workspace_id: getWorkspaceId(), name: 'Home' });
    api.routes['GET /api/v1/fos/canvas/spaces'] = () => Response.json({ spaces: [{ id: 'studio', workspace_id: next.id, name: 'Studio' }] });
    try {
      renderAt('/work?view=grid');
      await waitFor(() => expect(localStorage.getItem(first)).toBe('ws-unit-home'));
      fireEvent.click(screen.getByTestId('workspace-switcher'));
      fireEvent.click(await screen.findByRole('menuitemradio', { name: next.name }));
      await waitFor(() => expect(api.calls.some(c => c.path.endsWith('/studio/state') && c.headers.get('X-Workspace-ID') === next.id)).toBe(true));
      expect(localStorage.getItem(key)).toBe('studio');
    } finally {
      localStorage.removeItem(key);
      localStorage.removeItem(first);
    }
  });

  it.each([
    ['/work/previous-space?view=grid', '/work'],
    ['/work?view=grid', '/work?view=grid'],
    ['/home', '/home'],
  ])('switches from %s without carrying the previous space into another workspace', async (initial, destination) => {
    backend.current!.workspaces.push(next);
    setWorkspaceId('ws-unit');
    const router = renderAt(initial);
    await waitFor(() => expect(screen.getByTestId('workspace-switcher').textContent).toContain('Northwind'));
    expect(router.state.location.href).toBe(initial);
    fireEvent.click(screen.getByTestId('workspace-switcher'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: next.name }));
    await waitFor(() => expect(getWorkspaceId()).toBe(next.id));
    await waitFor(() => expect(router.state.location.href).toBe(destination));
    expect(router.history.length).toBe(1);
  });
});
