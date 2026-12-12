import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, getCsrfToken } from '@/api/csrf';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M06 Compute data (spec/modules/M06-compute.md §5.2), typed from
 * docs/founderos/openapi.yaml. Every query key starts with 'compute', so the
 * workspace event stream's `compute` topic refreshes all of them.
 */
type S = components['schemas'];
export type Computer = S['ComputeComputer'];
export type ComputerDetail = S['ComputeComputerDetail'];
export type ComputeList = S['ComputeList'];
export type ComputeSource = S['ComputeSource'];
export type ComputeSummary = S['ComputeSummary'];
export type PickerOption = S['ComputePickerOption'];
export type Picker = S['ComputePicker'];
export type Viewer = S['ComputeViewer'];
export type MachineResult = S['ComputeMachineResult'];
/** What a Mac is for (M06 §2): `studio_worker` takes Studio jobs, `general` doesn't. */
export type MachineRole = NonNullable<S['ComputeMachineBody']['role']>;
export type TokenResult = S['ComputeTokenResult'];
export type ConfirmDetail = S['ComputeConfirmDetail'];
export type ComputeKind = S['ComputeKind'];
export type ComputeStatus = S['ComputeStatus'];
export type LifecycleAction = 'start' | 'stop' | 'restart' | 'pause' | 'resume' | 'extend' | 'resize';
export type Catalog = S['ComputeCatalog'];
export type CreateBody = S['ComputeCreateBody'];
export type AssignBody = S['ComputeAssignBody'];
export type History = S['ComputeHistory'];
export type HistoryItem = S['ComputeHistoryItem'];
export type FileList = S['ComputeFileList'];
export type FileEntry = S['ComputeFileEntry'];
export type ImportList = S['ComputeImportList'];
export type ExecFrame = S['ComputeExecFrame'];
export type ComputeSize = 'xs' | 'small' | 'medium' | 'large' | 'xl';

/** A failed Compute call with its status, stable code, detail and Set up href. */
export class ComputeError extends ApiError {
  readonly detail: unknown;
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: unknown, setup?: string) {
    super(message, status, code);
    this.name = 'ComputeError';
    this.detail = detail;
    this.setup = setup;
  }
}

/** A 412 confirm_required: the statement to show and the token to send back. */
export function confirmDetail(e: unknown): ConfirmDetail | null {
  if (e instanceof ComputeError && e.status === 412 && e.detail && typeof e.detail === 'object' && 'confirm_token' in e.detail) {
    return e.detail as ConfirmDetail;
  }
  return null;
}

function toError(status: number, body: unknown, what: string): ComputeError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown } }).error : undefined;
  const detail = inner && typeof inner === 'object' ? inner.detail : undefined;
  const setup = inner && typeof inner === 'object' && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new ComputeError(message ?? `${what} failed (HTTP ${status}).`, status, code, detail, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toError(response.status, error, what);
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

/** A fresh Idempotency-Key for one action call. */
export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const P = '/api/v1/fos/compute' as const;

export type ListFilter = { kind?: ComputeKind; status?: ComputeStatus; tag?: string; assigned_kind?: 'none' | 'agent' | 'studio' | 'person'; assigned_id?: string };

export const computeKeys = {
  all: ['compute'] as const,
  list: (f: ListFilter = {}) => ['compute', 'computers', f] as const,
  computer: (id: string) => ['compute', 'computers', id] as const,
  summary: ['compute', 'summary'] as const,
  picker: (p: PickerParams) => ['compute', 'picker', p] as const,
  // Not under 'compute': an SSE event must never refetch a viewer link (it
  // renews on its own clock), and links are never cached.
  viewer: (id: string) => ['compute-viewer', id] as const,
  catalog: ['compute', 'catalog'] as const,
  history: (id: string) => ['compute', 'history', id] as const,
  files: (id: string, path: string) => ['compute', 'files', id, path] as const,
  importable: ['compute', 'import'] as const,
};

export const computersQuery = (f: ListFilter = {}) =>
  queryOptions({
    queryKey: computeKeys.list(f),
    queryFn: () =>
      call('Loading computers', () =>
        api.GET(`${P}/computers`, { params: { header: ws(), query: { kind: f.kind, status: f.status, tag: f.tag, assigned_kind: f.assigned_kind, assigned_id: f.assigned_id, limit: 200 } } }),
      ),
  });

export const computerQuery = (id: string) =>
  queryOptions({
    queryKey: computeKeys.computer(id),
    queryFn: () => call('Loading the computer', () => api.GET(`${P}/computers/{id}`, { params: { header: ws(), path: { id } } })),
  });

export const summaryQuery = queryOptions({
  queryKey: computeKeys.summary,
  queryFn: () => call('Loading the compute summary', () => api.GET(`${P}/summary`, { params: { header: ws() } })),
});

export type PickerParams = { for?: 'studio' | 'agent'; agent_id?: string; needs?: 'edit' | 'render' | 'grade' | 'train' | 'post' };

export const pickerQuery = (p: PickerParams = {}) =>
  queryOptions({
    queryKey: computeKeys.picker(p),
    queryFn: () => call('Loading machines', () => api.GET(`${P}/picker`, { params: { header: ws(), query: p } })),
  });

export function fetchViewer(id: string): Promise<Viewer> {
  return call('Opening the desktop', () => api.GET(`${P}/computers/{id}/viewer`, { params: { header: ws(), path: { id } } }));
}

/**
 * One lifecycle action. Without a token the server answers 412 with the
 * statement (thrown as a ComputeError; read it with confirmDetail). Each call
 * sends its own Idempotency-Key: the probe and the confirmed call are two
 * requests, and a retry of the confirmed call reuses its key.
 */
export type ActionOpts = { confirmToken?: string; ttlSec?: number; size?: ComputeSize; allowRecreate?: boolean; key?: string };

export function runAction(id: string, action: LifecycleAction, opts: ActionOpts = {}) {
  const body: S['ComputeActionBody'] = {};
  if (opts.confirmToken) body.confirm_token = opts.confirmToken;
  if (opts.ttlSec) body.ttl_sec = opts.ttlSec;
  if (opts.size) body.size = opts.size;
  if (opts.allowRecreate) body.allow_recreate = true;
  return call(`${action[0].toUpperCase()}${action.slice(1)}`, () =>
    api.POST(`${P}/computers/{id}/actions/{action}`, {
      params: { header: { ...ws(), 'Idempotency-Key': opts.key ?? newKey() }, path: { id, action } },
      body,
    }),
  );
}

export function patchComputer(id: string, body: S['ComputePatch']) {
  return call('Saving', () => api.PATCH(`${P}/computers/{id}`, { params: { header: ws(), path: { id } }, body }));
}

export function addMachine(body: S['ComputeMachineBody']): Promise<MachineResult> {
  return call('Adding the Mac', () => api.POST(`${P}/machines`, { params: { header: ws() }, body }));
}

export function rotateToken(id: string): Promise<TokenResult> {
  return call('Making a new token', () => api.POST(`${P}/computers/{id}/token`, { params: { header: ws(), path: { id } } }));
}

export async function revokeToken(id: string): Promise<void> {
  await call('Revoking the token', () => api.DELETE(`${P}/computers/{id}/token`, { params: { header: ws(), path: { id } } }));
}

// ---- P6 (§5.2): create, delete, assignment, history, exec, files, import ----

export const catalogQuery = queryOptions({
  queryKey: computeKeys.catalog,
  queryFn: () => call('Loading what a computer can be made from', () => api.GET(`${P}/catalog`, { params: { header: ws() } })),
});

export const historyQuery = (id: string) =>
  queryOptions({
    queryKey: computeKeys.history(id),
    queryFn: () => call('Loading the activity', () => api.GET(`${P}/computers/{id}/history`, { params: { header: ws(), path: { id }, query: { limit: 100 } } })),
  });

export const filesQuery = (id: string, path: string) =>
  queryOptions({
    queryKey: computeKeys.files(id, path),
    queryFn: () => call('Listing files', () => api.GET(`${P}/computers/{id}/files`, { params: { header: ws(), path: { id }, query: { path } } })),
  });

export const importQuery = queryOptions({
  queryKey: computeKeys.importable,
  queryFn: () => call('Listing machines on the account', () => api.GET(`${P}/import`, { params: { header: ws() } })),
});

/** POST /computers: 412 with the statement until the body carries its confirm token. */
export function createComputer(body: CreateBody, key = newKey()) {
  return call('Making the computer', () => api.POST(`${P}/computers`, { params: { header: { ...ws(), 'Idempotency-Key': key } }, body }));
}

/** DELETE /computers/:id: 412 with the loss until the body carries its confirm token. */
export function deleteComputer(id: string, confirmToken?: string, key = newKey()) {
  return call('Deleting', () =>
    api.DELETE(`${P}/computers/{id}`, { params: { header: { ...ws(), 'Idempotency-Key': key }, path: { id } }, body: confirmToken ? { confirm_token: confirmToken } : {} }),
  );
}

export function assignComputer(id: string, body: AssignBody) {
  return call('Assigning', () => api.PUT(`${P}/computers/{id}/assignment`, { params: { header: ws(), path: { id } }, body }));
}

export function runImport(providerIds: string[]) {
  return call('Importing', () => api.POST(`${P}/import`, { params: { header: ws() }, body: { provider_ids: providerIds } }));
}

/** The file's download link (the session cookie carries the auth). */
export function fileContentUrl(id: string, path: string): string {
  const q = new URLSearchParams({ path, workspace_id: getWorkspaceId() ?? '' });
  return `${API_BASE_URL}${P}/computers/${encodeURIComponent(id)}/files/content?${q}`;
}

/** Download one file into the browser. */
export async function downloadFile(id: string, path: string): Promise<Blob> {
  const res = await fetch(fileContentUrl(id, path), { credentials: 'include', headers: ws() });
  if (!res.ok) throw toError(res.status, await res.json().catch(() => null), 'Downloading');
  return res.blob();
}

/** PUT the raw file to path (at most 2 GB; Go writes it in 6 MB pieces). */
export async function uploadFile(id: string, path: string, file: Blob): Promise<{ path: string; size: number }> {
  const token = await getCsrfToken();
  const headers: Record<string, string> = { ...ws(), 'Content-Type': 'application/octet-stream' };
  if (token) headers[CSRF_HEADER] = token;
  const res = await fetch(`${API_BASE_URL}${P}/computers/${encodeURIComponent(id)}/files/content?${new URLSearchParams({ path })}`, {
    method: 'PUT',
    credentials: 'include',
    headers,
    body: file,
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, body, 'Uploading');
  return body as { path: string; size: number };
}

/** The exec stream's WebSocket address (browsers send the workspace as a query parameter). */
export function execStreamUrl(id: string): string {
  const base = API_BASE_URL.replace(/^http/, 'ws');
  return `${base}${P}/computers/${encodeURIComponent(id)}/exec/stream?${new URLSearchParams({ workspace_id: getWorkspaceId() ?? '' })}`;
}
