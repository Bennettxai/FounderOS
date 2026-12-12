/**
 * A fetch stand-in for unit tests that render the app: answers the frame's
 * API calls (session, workspaces, notifications) and 404s the routes that
 * haven't landed. The typed client captures `fetch` when it is created, so
 * install this from `vi.hoisted` before the app modules import.
 */
export type Backend = {
  signedIn: boolean;
  workspaces: { id: string; name: string; slug: string; owner_id: string }[];
  calls: { method: string; path: string; headers: Headers }[];
  /** Override one `METHOD /path` answer. */
  routes: Record<string, () => Response>;
};

export const UNIT_USER = { id: 'user-unit', name: 'Ada Founder', email: 'ada@example.com' };

export function createBackend(): Backend {
  return {
    signedIn: true,
    workspaces: [{ id: 'ws-unit', name: 'Northwind', slug: 'northwind', owner_id: UNIT_USER.id }],
    calls: [],
    routes: {},
  };
}

export function backendFetch(backend: Backend): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const { pathname } = new URL(req.url);
    backend.calls.push({ method: req.method, path: pathname, headers: req.headers });
    const key = `${req.method} ${pathname}`;
    if (backend.routes[key]) return backend.routes[key]();
    switch (key) {
      case 'GET /api/v1/auth/session':
        return Response.json(
          backend.signedIn
            ? { user: UNIT_USER, session: { id: 's1', userId: UNIT_USER.id, expiresAt: '2099-01-01T00:00:00Z' } }
            : { user: null, session: null },
        );
      case 'GET /api/v1/auth/csrf':
        return Response.json({ csrf_token: 'unit-csrf' });
      case 'GET /api/v1/workspaces':
        return Response.json({ workspaces: backend.workspaces });
      case 'GET /api/v1/notifications/unread-count':
        return Response.json({ count: 0 });
      case 'GET /api/v1/notifications':
        return Response.json({ data: [], pagination: { page: 1, page_size: 50, total: 0 } });
      default:
        return Response.json({ error: 'page not found' }, { status: 404 });
    }
  };
}
