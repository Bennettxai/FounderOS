import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api-error';
import { onFosEvent } from '@/api/events';
import { canvasFetch } from '@/modules/work/http';

/**
 * Terminals' Go routes (T §6.1, docs/founderos/openapi/terminals.yaml, built
 * by the Go terminals package). Path columns come back null unless this is
 * the operator on the same machine. A route that isn't there yet (404) reads
 * as an empty list, never as invented rows.
 */

export type TermProject = {
  id: string;
  name: string;
  color: string | null;
  repo_path: string | null;
  remote_url: string | null;
  default_branch: string | null;
  source: string;
};

export type TermWorkspace = {
  id: string;
  project_id: string;
  kind: 'worktree' | 'session' | 'local';
  path: string | null;
  branch: string | null;
  name: string;
  archived_at: string | null;
  last_activity_at: string | null;
};

/** A fos_term_sessions row: the fields the board (T-36) and cloud panes (T-37) need. */
export type TermGoSession = {
  id: string;
  daemon_session_id: string | null;
  status: string;
  transport?: 'local' | 'cloud';
  computer_id?: string | null;
  term_workspace_id?: string | null;
  title?: string;
  ended_at?: string | null;
};

const BASE = '/api/v1/fos/terminals';

async function list<T>(path: string): Promise<{ rows: T[]; available: boolean }> {
  const res = await canvasFetch(`${BASE}${path}`);
  if (res.status === 404 || res.status === 501) return { rows: [], available: false };
  if (!res.ok) throw new ApiError(`Loading terminals failed (HTTP ${res.status}).`, res.status);
  const body = (await res.json()) as T[] | { items?: T[] };
  return { rows: Array.isArray(body) ? body : (body.items ?? []), available: true };
}

export const terminalsKeys = {
  projects: ['terminals', 'projects'] as const,
  workspaces: ['terminals', 'workspaces'] as const,
  layout: (id: string) => ['terminals', 'layout', id] as const,
  sessions: ['terminals', 'sessions'] as const,
  scripted: ['terminals', 'scripted'] as const,
};

export const projectsQuery = queryOptions({ queryKey: terminalsKeys.projects, queryFn: () => list<TermProject>('/projects'), staleTime: 30_000, retry: false });
export const workspacesQuery = queryOptions({ queryKey: terminalsKeys.workspaces, queryFn: () => list<TermWorkspace>('/workspaces'), staleTime: 30_000, retry: false });
/**
 * Go's session rows, read only when a terminal.status event arrives: the event
 * names Go's row id, the board's cards are daemon session ids. Every
 * `terminals` event invalidates it (keys start with their topic).
 */
export const goSessionsQuery = queryOptions({ queryKey: terminalsKeys.sessions, queryFn: () => list<TermGoSession>('/sessions'), staleTime: 30_000, retry: false });

const STATUSES = ['idle', 'working', 'needs_attention', 'finished', 'exited'] as const;
export type GoStatus = (typeof STATUSES)[number];

/** K7 terminal.status's payload, or null when it isn't one. */
export function parseStatusEvent(type: string, data: unknown): { sessionId: string; status: GoStatus } | null {
  if (type !== 'terminal.status' || !data || typeof data !== 'object') return null;
  const d = data as { session_id?: unknown; status?: unknown };
  if (typeof d.session_id !== 'string' || typeof d.status !== 'string' || !(STATUSES as readonly string[]).includes(d.status)) return null;
  return { sessionId: d.session_id, status: d.status as GoStatus };
}

/** GET the stored layout; null when none is stored or the route isn't there. */
export async function loadLayout(workspaceId: string): Promise<unknown | null> {
  const res = await canvasFetch(`${BASE}/workspaces/${encodeURIComponent(workspaceId)}/layout`);
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** PUT the layout (at most 64 KB; the server answers 413 past it). */
export async function saveLayout(workspaceId: string, state: unknown): Promise<boolean> {
  const res = await canvasFetch(`${BASE}/workspaces/${encodeURIComponent(workspaceId)}/layout`, { method: 'PUT', body: JSON.stringify(state) });
  return res.ok;
}

/**
 * Board cards from the workspace stream (T-36): each terminal.status on the
 * terminals topic, mapped from Go's session row to its daemon session id (the
 * card). Rows without a daemon session (cloud) move no card. Returns the stop.
 */
export function onStreamStatus(queryClient: QueryClient, cb: (e: { id: string; status: GoStatus }) => void): () => void {
  let live = true;
  const off = onFosEvent('terminals', (ev) => {
    const s = parseStatusEvent(ev.type, ev.data);
    if (!s) return;
    void queryClient
      .fetchQuery(goSessionsQuery)
      .then(({ rows }) => {
        const daemonId = rows.find((r) => r.id === s.sessionId)?.daemon_session_id;
        if (live && daemonId) cb({ id: daemonId, status: s.status });
      })
      .catch(() => undefined);
  });
  return () => {
    live = false;
    off();
  };
}

/** A failed Terminals write: the server's sentence, its code and reason, and its detail. */
export class TermApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly reason?: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'TermApiError';
  }
}

async function write<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body: unknown, what: string): Promise<T> {
  const res = await canvasFetch(`${BASE}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await res.json().catch(() => null)) as T & {
    error?: {
      message?: string;
      code?: string;
      reason?: string;
      detail?: unknown;
    };
  };
  if (!res.ok) {
    const e = json?.error;
    throw new TermApiError(e?.message ?? `${what} failed (HTTP ${res.status}).`, res.status, e?.code, e?.reason, e?.detail);
  }
  return json;
}

/**
 * "Remove from Terminals" (termProjectsDelete): Go archives the project row
 * (deleted_at), so it leaves the list. Nothing on disk changes: the folder,
 * its branches and worktrees stay, and open terminals keep running. Only the
 * operator on the project's own Mac may (403 operator_required, other_machine
 * or demo_workspace otherwise, with Go's sentence).
 */
export function removeProject(id: string): Promise<TermProject> {
  return write('DELETE', `/projects/${encodeURIComponent(id)}`, undefined, 'Removing the project');
}

/** T-37: a cloud terminal session on a cloud computer (manager and up). Its id names the exec stream's session. */
export function createCloudSession(o: { computerId: string; termWorkspaceId?: string; title?: string }): Promise<TermGoSession> {
  return write(
    'POST',
    '/sessions',
    {
      transport: 'cloud',
      computer_id: o.computerId,
      title: o.title ?? 'Cloud terminal',
      ...(o.termWorkspaceId ? { term_workspace_id: o.termWorkspaceId } : {}),
    },
    'Opening the cloud terminal',
  );
}

/** A cloud session ended: the program exited, or the stream dropped on a machine without tmux. */
export function endCloudSession(id: string, reason: 'exit' | 'connection_dropped', code?: number): Promise<TermGoSession> {
  return write(
    'PATCH',
    `/sessions/${encodeURIComponent(id)}`,
    {
      status: 'exited',
      ended_reason: reason,
      ...(code !== undefined ? { exit_code: code } : {}),
    },
    'Ending the cloud terminal',
  );
}

/** POST /sessions/{id}/move-to-cloud's answer (T-38, Q-T-9). */
export type MoveResult = {
  cloud_session: TermGoSession;
  commands: string[];
  branch: string;
  resume_preset_id: string | null;
};

/**
 * Move to cloud: never moves a process. 409 `unpushed` carries {commits,
 * push} (the exact push line); `no_remote` and `no_branch` say why.
 */
export function moveToCloud(sessionId: string, o: { computerId: string; unpushedCommits: number; dirtyFiles: number }): Promise<MoveResult> {
  return write(
    'POST',
    `/sessions/${encodeURIComponent(sessionId)}/move-to-cloud`,
    {
      computer_id: o.computerId,
      unpushed_commits: o.unpushedCommits,
      dirty_files: o.dirtyFiles,
    },
    'Moving to the cloud',
  );
}

/** GET /scripted (T-48): the demo workspace's scripted terminal, or null where this Mac's shell is the real one. */
export type Scripted = {
  prompt: string;
  lines: { line: string; output: string }[];
  unknown: string;
};
export const scriptedQuery = queryOptions({
  queryKey: terminalsKeys.scripted,
  queryFn: async (): Promise<Scripted | null> => {
    const res = await canvasFetch(`${BASE}/scripted`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Loading the demo terminal failed (HTTP ${res.status}).`);
    return (await res.json()) as Scripted;
  },
  staleTime: Infinity,
  retry: false,
});
