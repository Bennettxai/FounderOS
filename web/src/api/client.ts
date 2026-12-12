import createClient, { type Client, type Middleware } from 'openapi-fetch';
import type { paths } from './schema';
import { API_BASE_URL } from './config';
import { CSRF_HEADER, MUTATING_METHODS, clearCsrfToken, getCsrfToken } from './csrf';
import { getWorkspaceId } from './workspace';
import { requestReauth } from './reauth';
import { guardWrite } from '@/pwa/write-guard';

export const WORKSPACE_HEADER = 'X-Workspace-ID';

export type ApiClientOptions = {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** The current workspace; defaults to the workspace store. */
  workspaceId?: () => string | null;
};

/**
 * Every request: cookies (`credentials: 'include'`) and `X-Workspace-ID`.
 * Mutations: `X-CSRF-Token`. A 403 with a `csrf_*` code drops the cached token.
 */
export function fosMiddleware({ baseUrl = API_BASE_URL, fetch: f, workspaceId = getWorkspaceId }: ApiClientOptions = {}): Middleware {
  // W01-SEC-06e: a copy of each request, to send again after a re-auth.
  const copies = new WeakMap<Request, Request>();
  return {
    async onRequest({ request }) {
      // W14-03: a view-only screen at phone width can't write, even through a control nobody marked.
      guardWrite(request.method, request.url);
      const ws = workspaceId();
      if (ws && !request.headers.has(WORKSPACE_HEADER)) request.headers.set(WORKSPACE_HEADER, ws);
      if (MUTATING_METHODS.has(request.method)) {
        const token = await getCsrfToken({ baseUrl, fetch: f });
        if (token) request.headers.set(CSRF_HEADER, token);
      }
      copies.set(request, request.clone());
      return request;
    },
    async onResponse({ request, response }) {
      // W01-SEC-06e: 401 reauth_required means this action needs a recent
      // sign-in. Ask the person once, then send the same request again.
      if (response.status === 401) {
        const body: unknown = await response
          .clone()
          .json()
          .catch(() => null);
        const err = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
        const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        const copy = copies.get(request);
        if (code === 'reauth_required' && copy && (await requestReauth())) {
          return (f ?? fetch)(copy);
        }
      }
      if (response.status === 403 && MUTATING_METHODS.has(request.method)) {
        const body: unknown = await response
          .clone()
          .json()
          .catch(() => null);
        const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
        if (typeof code === 'string' && code.startsWith('csrf')) clearCsrfToken();
      }
      return response;
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- mirrors openapi-fetch's own constraint
export function createApiClient<P extends {} = paths>(opts: ApiClientOptions = {}): Client<P> {
  const client = createClient<P>({
    baseUrl: opts.baseUrl ?? API_BASE_URL,
    credentials: 'include',
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
  client.use(fosMiddleware(opts));
  return client;
}

/** The app's API client, typed from docs/founderos/openapi.yaml. */
export const api = createApiClient();
