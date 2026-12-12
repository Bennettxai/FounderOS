import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, MUTATING_METHODS, clearCsrfToken, getCsrfToken } from '@/api/csrf';
import { WORKSPACE_HEADER } from '@/api/client';
import { getWorkspaceId } from '@/api/workspace';

/**
 * fetch for C's canvas routes, with what the app's api middleware adds:
 * cookies, X-Workspace-ID, and the CSRF token on writes. RestTransport takes
 * it as its `fetch` (it needs raw Responses for its retry rules), and the
 * renderers' small reads use `canvasJSON`.
 */
export async function canvasFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const headers = new Headers(init.headers);
  const ws = getWorkspaceId();
  if (ws && !headers.has(WORKSPACE_HEADER)) headers.set(WORKSPACE_HEADER, ws);
  const method = (init.method ?? 'GET').toUpperCase();
  if (MUTATING_METHODS.has(method)) {
    const token = await getCsrfToken();
    if (token) headers.set(CSRF_HEADER, token);
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers, credentials: 'include' });
  if (res.status === 403 && MUTATING_METHODS.has(method)) {
    const body = (await res
      .clone()
      .json()
      .catch(() => null)) as { code?: string } | null;
    if (typeof body?.code === 'string' && body.code.startsWith('csrf')) clearCsrfToken();
  }
  return res;
}

/** A contract error body as an Error with its code and reason. */
export class CanvasHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly reason?: string,
  ) {
    super(message);
    this.name = 'CanvasHttpError';
  }
}

export async function canvasJSON<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await canvasFetch(`/api/v1/fos/canvas${path}`, init);
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string; reason?: string } }) | null;
  if (!res.ok) {
    const e = body?.error;
    throw new CanvasHttpError(res.status, e?.code ?? 'invalid', e?.message ?? `HTTP ${res.status}`, e?.reason);
  }
  return body as T;
}

export const jsonBody = (v: unknown): RequestInit['body'] => JSON.stringify(v);
