import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '@/app/providers';
import { createQueryClient } from '@/app/query-client';
import { createAppRouter } from '@/app/router';
import { setWorkspaceId } from '@/api/workspace';
import { WELCOME_CHECK_KEY } from '@/lib/welcome-check';
import { asEventSource, FakeEventSource } from './fake-event-source';
import { backendFetch, createBackend, UNIT_USER, type Backend } from './mock-backend';

// The typed API client binds fetch when it is created: install the stand-in first.
const backend = vi.hoisted(() => {
  const ref: { current: Backend | null; fetch: typeof fetch | null } = { current: null, fetch: null };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => ref.fetch!(input, init)) as typeof fetch;
  return ref;
});

function renderAt(path: string) {
  const queryClient = createQueryClient();
  const router = createAppRouter(queryClient, { history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return router;
}

/** A local install without sign-in: the server signs this machine in as the owner. */
function noSignIn(b: Backend) {
  b.signedIn = false;
  b.routes['GET /api/v1/auth/config'] = () => Response.json({ sign_in: false });
  b.routes['POST /api/v1/auth/local'] = () => {
    b.signedIn = true;
    return Response.json({ user: UNIT_USER, message: 'Signed in' });
  };
  b.routes['GET /api/v1/fos/apps/state'] = () => Response.json({ landing: 'home', pins: [] });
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

describe('no sign-in on a local install', () => {
  it('starts the session itself and opens Home', async () => {
    noSignIn(backend.current!);
    const router = renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(router.state.location.pathname).toBe('/home');
    expect(backend.current!.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/auth/local')).toHaveLength(1);
  });

  it.each(['/login', '/register', '/join', '/join/ws-unit.secret'])('sends %s to Home', async (path) => {
    noSignIn(backend.current!);
    const router = renderAt(path);
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(router.state.location.pathname).toBe('/home');
  });

  it('has no Sign out', async () => {
    noSignIn(backend.current!);
    renderAt('/');
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    fireEvent.click(screen.getByText(UNIT_USER.name));
    await screen.findByRole('menuitem', { name: 'Profile' });
    expect(screen.queryByRole('menuitem', { name: 'Sign out' })).toBeNull();
  });

  it('keeps sign-in where the server asks for it', async () => {
    backend.current!.signedIn = false;
    backend.current!.routes['GET /api/v1/auth/config'] = () => Response.json({ sign_in: true });
    const router = renderAt('/studio');
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeTruthy();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(backend.current!.calls.some((c) => c.path === '/api/v1/auth/local')).toBe(false);
  });
});
