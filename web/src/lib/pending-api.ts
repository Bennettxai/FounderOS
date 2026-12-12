import { WORKSPACE_HEADER } from '@/api/client';
import { apiUrl } from '@/api/config';
import { CSRF_HEADER, MUTATING_METHODS, getCsrfToken } from '@/api/csrf';
import { getWorkspaceId } from '@/api/workspace';
import { reach } from './api-error';

/**
 * Calls to FounderOS routes that other items own and that are not in
 * docs/founderos/openapi.yaml yet (M12 settings, the platform system route).
 * Same rules as the typed client: cookies, X-Workspace-ID, X-CSRF-Token on
 * mutations. A 404 means the route has not landed; callers treat that as
 * "unknown" and show nothing invented. Move each call to the typed `api`
 * client once its fragment is bundled.
 */
export type PendingResponse = { status: number; body: unknown };

export async function pendingRequest(method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown): Promise<PendingResponse> {
  return reach(async () => {
    const headers = new Headers({ accept: 'application/json' });
    const ws = getWorkspaceId();
    if (ws) headers.set(WORKSPACE_HEADER, ws);
    if (MUTATING_METHODS.has(method)) {
      const token = await getCsrfToken();
      if (token) headers.set(CSRF_HEADER, token);
    }
    if (body !== undefined) headers.set('content-type', 'application/json');
    const res = await globalThis.fetch(apiUrl(path), {
      method,
      headers,
      credentials: 'include',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    return { status: res.status, body: parsed };
  });
}
