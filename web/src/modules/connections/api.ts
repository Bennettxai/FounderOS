import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import { useSession } from '@/lib/session';
import { membersQuery } from '@/modules/settings/api';

/**
 * M10 Connections data (spec/modules/M10-connections.md §5.3), typed from
 * docs/founderos/openapi.yaml. Every key starts with 'connections', so the
 * event stream's `connections` topic refreshes all of them. No response here
 * ever holds a key: the server never sends one.
 */
type S = components['schemas'];
export type Entry = S['ConnectionEntry'];
export type Detail = S['ConnectionDetail'];
export type Field = S['ConnectionField'];
export type Summary = S['ConnectionSummary'];
export type ConnectionList = S['ConnectionList'];
export type TestResult = S['ConnectionTestResult'];

export const connectionKeys = {
  all: ['connections'] as const,
  list: ['connections', 'list'] as const,
  one: (slug: string) => ['connections', 'entry', slug] as const,
};

/** A failed Connections call: status, the stable code, the server's detail. */
export class ConnectionsError extends ApiError {
  readonly detail: unknown;
  constructor(message: string, status: number, code?: string, detail?: unknown) {
    super(message, status, code);
    this.name = 'ConnectionsError';
    this.detail = detail;
  }
}

export function isConfirmRequired(e: unknown): e is ConnectionsError {
  return e instanceof ConnectionsError && e.status === 412;
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, fn: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(fn);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    const inner = error && typeof error === 'object' ? (error as { error?: { detail?: unknown } }).error : undefined;
    throw new ConnectionsError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code, inner?.detail);
  }
  return data as T;
}

const ws = () => ({ 'X-Workspace-ID': getWorkspaceId() ?? '' });
const P = '/api/v1/fos/connections' as const;

/** The whole catalogue, one cached query (useConnection reads from it). */
export const connectionsQuery = queryOptions({
  queryKey: connectionKeys.list,
  queryFn: () => call('Loading connections', () => api.GET(P, { params: { header: ws() } })),
  staleTime: 30_000,
});

export function connectionQuery(slug: string) {
  return queryOptions({
    queryKey: connectionKeys.one(slug),
    queryFn: () => call(`Loading ${slug}`, () => api.GET(`${P}/{slug}`, { params: { header: ws(), path: { slug } } })),
    staleTime: 10_000,
  });
}

export function putSecrets(slug: string, values: Record<string, string>) {
  return call('Saving the key', () => api.PUT(`${P}/{slug}/secrets`, { params: { header: ws(), path: { slug } }, body: { values } }));
}

export function putConfig(slug: string, values: Record<string, string>) {
  return call('Saving the settings', () => api.PUT(`${P}/{slug}/config`, { params: { header: ws(), path: { slug } }, body: { values } }));
}

/** Remove a key; the first call is a 412 carrying the loss sentence. */
export function removeSecret(slug: string, field: string, confirm: boolean) {
  return call('Removing the key', () =>
    api.DELETE(`${P}/{slug}/secrets/{field}`, { params: { header: ws(), path: { slug, field } }, body: confirm ? { confirm: true } : {} }),
  );
}

export function testConnection(slug: string) {
  return call('Testing the connection', () => api.POST(`${P}/{slug}/test`, { params: { header: ws(), path: { slug } } }));
}

export function startOAuth(slug: string, returnTo?: string) {
  return call('Starting the sign-in', () =>
    api.POST(`${P}/{slug}/oauth/start`, { params: { header: ws(), path: { slug } }, body: returnTo ? { return_to: returnTo } : {} }),
  );
}

export function disconnectOAuth(slug: string, confirm: boolean) {
  return call('Disconnecting', () => api.DELETE(`${P}/{slug}/oauth`, { params: { header: ws(), path: { slug } }, body: confirm ? { confirm: true } : {} }));
}

export function repairOE() {
  return call('Queueing the repair', () => api.POST(`${P}/optimalengine/repair`, { params: { header: ws() } }));
}

export type Role = 'owner' | 'admin' | 'manager' | 'member';
const RANK: Record<Role, number> = { owner: 4, admin: 3, manager: 2, member: 1 };

/** r meets min; an unknown role meets nothing. */
export function atLeast(r: Role | null, min: Role): boolean {
  return !!r && RANK[r] >= RANK[min];
}

/** The viewer's role in the current workspace (from the members list). */
export function useMyRole(): Role | null {
  const session = useSession();
  const members = useQuery(membersQuery);
  const me = members.data?.find((m) => m.user_id === session.data?.user.id);
  const r = me?.role;
  return r === 'owner' || r === 'admin' || r === 'manager' || r === 'member' ? r : null;
}
