import { api } from '@/api/client';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * The notifications page's writes (W14-10) and the target hop (W14-24):
 * upstream's mark read and mark all read, and FounderOS's
 * GET /api/v1/fos/notifications/{id}/target, which answers the caller's own
 * notification's same-origin path and marks it read.
 */

async function ok(what: string, fn: () => Promise<{ data?: unknown; error?: unknown; response: Response }>): Promise<unknown> {
  const { data, error, response } = await reach(fn);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new ApiError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data;
}

export function markRead(id: string): Promise<unknown> {
  return ok('Marking it read', () => api.POST('/api/v1/notifications/{id}/read', { params: { path: { id } } }));
}

export function markAllRead(): Promise<unknown> {
  return ok('Marking everything read', () => api.POST('/api/v1/notifications/read-all'));
}

/** Only a path on this origin is ever followed: "/x", never "//x" or a URL. */
export function safeTarget(href: unknown): string {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//') || href.startsWith('/\\')) return '/';
  return href;
}

export async function notificationTarget(id: string): Promise<string> {
  const data = (await ok('Opening the notification', () => api.GET('/api/v1/fos/notifications/{id}/target', { params: { path: { id }, header: { 'X-Workspace-ID': getWorkspaceId() ?? '' } } }))) as { href?: unknown } | undefined;
  return safeTarget(data?.href);
}
