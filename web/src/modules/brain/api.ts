import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, getCsrfToken } from '@/api/csrf';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import type { GraphPayload } from '@/graph/types';
import { registerTopicKeys } from '@/api/events';

/**
 * M07 Brain data (spec/modules/M07-brain.md §5), typed from
 * docs/founderos/openapi.yaml. Query keys (§6.7): ['graph', view] and
 * ['brain', ...]. The workspace stream invalidates ['brain'] on the brain
 * topic, and ['graph'] on agents, skills, compute and brain (see
 * registerTopicKeys in @/api/events).
 */
type S = components['schemas'];
export type BrainState = S['BrainState'];
export type BrainStats = S['BrainStats'];
export type BrainNode = S['BrainNode'];
export type BrainFile = S['BrainFile'];
export type Citation = S['BrainCitation'];
export type SearchResult = S['BrainSearchResult'];
export type ReadResult = S['BrainRead'];
export type Ask = S['BrainAsk'];
export type AskSource = S['BrainSource'];
export type AskUsed = S['BrainUsed'];
export type Ingest = S['BrainIngest'];
export type OEState = BrainState['state'];
// W06 (spec/v2/workstreams/W06-brain.md §10).
export type BrainFocus = S['BrainFocus'];
export type LearnedItem = S['BrainLearnedItem'];
export type LearnedList = S['BrainLearnedList'];
export type LearnedEvent = S['BrainLearnedEvent'];
export type CoverageItem = S['BrainCoverageItem'];
export type Coverage = S['BrainCoverage'];
export type MappingItem = S['BrainMappingItem'];
export type Mapping = S['BrainMapping'];
export type MappingInput = S['BrainMappingInput'];
export type BrainDepartmentMeta = S['GraphBrainDepartment'];
export type BrainCoreMeta = S['GraphBrainCore'];
export type DepartmentData = S['BrainDepartmentData'];
export type PageData = S['BrainPageData'];
export type FolderData = S['BrainFolderData'];
/** The engine's identity and probe on /brain/state (W06-22); Go always sends them. */
export type EngineInfo = NonNullable<BrainState['engine']>;
export type ProbeInfo = NonNullable<BrainState['probe']>;

/** The connections slug for Set up links (M10 catalogue). */
export const OE_SLUG = 'optimalengine';
export const LLM_SLUG = 'llm';

/** A failed Brain call with its status, stable code, detail and Set up href. */
export class BrainError extends ApiError {
  readonly detail: unknown;
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: unknown, setup?: string) {
    super(message, status, code);
    this.name = 'BrainError';
    this.detail = detail;
    this.setup = setup;
  }
}

export function toBrainError(status: number, body: unknown, what: string): BrainError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown } }).error : undefined;
  const detail = inner && typeof inner === 'object' ? inner.detail : undefined;
  const setup = inner && typeof inner === 'object' && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new BrainError(message ?? `${what} failed (HTTP ${status}).`, status, code, detail, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toBrainError(response.status, error, what);
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

/** A fresh Idempotency-Key for one create. */
export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const brainKeys = {
  all: ['brain'] as const,
  state: ['brain', 'state'] as const,
  stats: ['brain', 'stats'] as const,
  nodes: ['brain', 'nodes'] as const,
  files: (slug: string) => ['brain', 'files', slug] as const,
  ingests: ['brain', 'ingests'] as const,
  asks: ['brain', 'asks'] as const,
  ask: (id: string) => ['brain', 'asks', id] as const,
  graph: (view: string) => ['graph', view] as const,
  focus: (deptId: string) => ['brain', 'focus', deptId] as const,
  learned: (deptId: string | null) => ['brain', 'learned', deptId ?? 'all'] as const,
  coverage: ['brain', 'coverage'] as const,
  mapping: ['brain', 'mapping'] as const,
};

/** A department node id (`department:<uuid>`) to its uuid, and back. */
export const deptUuid = (nodeId: string) => (nodeId.startsWith('department:') ? nodeId.slice('department:'.length) : nodeId);
export const deptNodeId = (uuid: string) => (uuid.startsWith('department:') ? uuid : `department:${uuid}`);

type GraphView = 'knowledge' | 'skills' | 'team' | 'blueprint' | 'brain' | 'brain_core';

export const graphQuery = (view: GraphView = 'knowledge') =>
  queryOptions({
    queryKey: brainKeys.graph(view),
    queryFn: () =>
      call('The graph', () =>
        api.GET('/api/v1/fos/graph', { params: { query: { view }, header: ws() } }),
      ) as unknown as Promise<GraphPayload>,
    staleTime: 30_000,
  });

/** The Brain's rest set (view=brain) and the core dive (view=brain_core, at most 1,000 pages). */
export const brainGraphQuery = graphQuery('brain');
export const brainCoreQuery = graphQuery('brain_core');

/** GET /brain/focus/{department_id}: the focused department's extras (12 agents, 60 files), from the cached source. */
export const focusQuery = (deptId: string) =>
  queryOptions({
    queryKey: brainKeys.focus(deptUuid(deptId)),
    queryFn: () => call('The department', () => api.GET('/api/v1/fos/brain/focus/{department_id}', { params: { path: { department_id: deptUuid(deptId) }, header: ws() } })),
    staleTime: 30_000,
  });

export const LEARNED_PAGE = 20;

/** GET /brain/learned: 20 a page, newest first; Show more follows next_cursor. */
export const learnedQuery = (deptId: string | null) =>
  infiniteQueryOptions({
    queryKey: brainKeys.learned(deptId ? deptUuid(deptId) : null),
    queryFn: ({ pageParam }) =>
      call('Recently learned', () =>
        api.GET('/api/v1/fos/brain/learned', {
          params: { query: { limit: LEARNED_PAGE, ...(deptId ? { department_id: deptUuid(deptId) } : {}), ...(pageParam ? { cursor: pageParam } : {}) }, header: ws() },
        }),
      ),
    initialPageParam: '' as string,
    getNextPageParam: (last: LearnedList) => last.next_cursor ?? undefined,
    staleTime: 10_000,
  });

export const coverageQuery = queryOptions({
  queryKey: brainKeys.coverage,
  queryFn: () => call('Coverage', () => api.GET('/api/v1/fos/brain/coverage', { params: { header: ws() } })),
  staleTime: 15_000,
});

export const mappingQuery = queryOptions({
  queryKey: brainKeys.mapping,
  queryFn: () => call('The mapping', () => api.GET('/api/v1/fos/brain/mapping', { params: { header: ws() } })),
  staleTime: 15_000,
});

/** PUT /brain/mapping/{department_id} (owner): map a department to a node, or to none. */
export function setMapping(deptId: string, body: MappingInput) {
  return call('Mapping', () =>
    api.PUT('/api/v1/fos/brain/mapping/{department_id}', { params: { path: { department_id: deptUuid(deptId) }, header: { ...ws(), 'Idempotency-Key': newKey() } }, body }),
  );
}

/** DELETE /brain/mapping/{department_id} (owner): back to matching by name, then slug. */
export async function clearMapping(deptId: string): Promise<void> {
  await call('Mapping', () => api.DELETE('/api/v1/fos/brain/mapping/{department_id}', { params: { path: { department_id: deptUuid(deptId) }, header: ws() } }));
}

export const stateQuery = queryOptions({
  queryKey: brainKeys.state,
  queryFn: () => call('The brain state', () => api.GET('/api/v1/fos/brain/state', { params: { header: ws() } })),
  staleTime: 15_000,
});

export const statsQuery = queryOptions({
  queryKey: brainKeys.stats,
  queryFn: () => call("What's indexed", () => api.GET('/api/v1/fos/brain/stats', { params: { header: ws() } })),
  staleTime: 15_000,
});

export const nodesQuery = queryOptions({
  queryKey: brainKeys.nodes,
  queryFn: async () => (await call('The brain nodes', () => api.GET('/api/v1/fos/brain/nodes', { params: { header: ws() } }))).items,
  staleTime: 15_000,
});

export const filesQuery = (slug: string) =>
  queryOptions({
    queryKey: brainKeys.files(slug),
    queryFn: async () =>
      (await call('The node files', () => api.GET('/api/v1/fos/brain/nodes/{slug}/files', { params: { path: { slug }, header: ws() } }))).files,
    staleTime: 15_000,
  });

export const ingestsQuery = queryOptions({
  queryKey: brainKeys.ingests,
  queryFn: () => call('The ingest log', () => api.GET('/api/v1/fos/brain/ingests', { params: { query: { limit: 50 }, header: ws() } })),
  staleTime: 5_000,
});

export const asksQuery = queryOptions({
  queryKey: brainKeys.asks,
  queryFn: () => call('Your asks', () => api.GET('/api/v1/fos/brain/asks', { params: { query: { limit: 30 }, header: ws() } })),
  staleTime: 5_000,
});

export const askQuery = (id: string) =>
  queryOptions({
    queryKey: brainKeys.ask(id),
    queryFn: () => call('The ask', () => api.GET('/api/v1/fos/brain/asks/{id}', { params: { path: { id }, header: ws() } })),
  });

/** GET /brain/search (type-ahead and Cmd K). Pass the signal so each keystroke cancels the last. */
export function searchBrain(q: string, limit = 8, signal?: AbortSignal): Promise<SearchResult> {
  return call('Search', () => api.GET('/api/v1/fos/brain/search', { params: { query: { q, limit }, header: ws() }, signal }));
}

/** GET /brain/read (the preview sheet). */
export function readBrain(uri: string, tier: 'l0' | 'l1' | 'full' = 'full'): Promise<ReadResult> {
  return call('Reading', () => api.GET('/api/v1/fos/brain/read', { params: { query: { uri, tier }, header: ws() } }));
}

export const readQuery = (uri: string, tier: 'l0' | 'l1' | 'full' = 'full') =>
  queryOptions({ queryKey: ['brain', 'read', uri, tier] as const, queryFn: () => readBrain(uri, tier), staleTime: 60_000 });

export function createAsk(question: string, confirmed = false) {
  return call('Asking', () =>
    api.POST('/api/v1/fos/brain/asks', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body: { question, confirmed } }),
  );
}

export function cancelAsk(id: string) {
  return call('Cancel', () => api.POST('/api/v1/fos/brain/asks/{id}/cancel', { params: { path: { id }, header: { ...ws(), 'Idempotency-Key': newKey() } } }));
}

export function ingestText(title: string, text: string) {
  return call('Adding text', () =>
    api.POST('/api/v1/fos/brain/ingest/text', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body: { title, text } }),
  );
}

export function ingestURL(url: string) {
  return call('Adding the website', () => api.POST('/api/v1/fos/brain/ingest/url', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body: { url } }));
}

export function retryIngest(id: string) {
  return call('Retry', () => api.POST('/api/v1/fos/brain/ingests/{id}/retry', { params: { path: { id }, header: { ...ws(), 'Idempotency-Key': newKey() } } }));
}

/** POST /brain/ingest/file (multipart, field files). */
export async function ingestFiles(files: File[]): Promise<Ingest[]> {
  const fd = new FormData();
  for (const f of files) fd.append('files', f, f.name);
  const token = await getCsrfToken();
  const res = await reach(() =>
    fetch(`${API_BASE_URL}/api/v1/fos/brain/ingest/file`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...ws(), 'Idempotency-Key': newKey(), ...(token ? { [CSRF_HEADER]: token } : {}) },
      body: fd,
    }),
  );
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toBrainError(res.status, body, 'Uploading');
  return (body as { items: Ingest[] }).items;
}

/** The stream path of an ask (SSE, §5.3). */
export function askStreamPath(id: string): string {
  return `/api/v1/fos/brain/asks/${id}/stream`;
}

export const ASK_EVENTS = ['retrieval', 'sources', 'token', 'citations', 'empty', 'done', 'error'] as const;
export type AskEventName = (typeof ASK_EVENTS)[number];

// The shared graph refetches on the topics that change it (§6.7).
registerTopicKeys(['agents', 'skills', 'compute', 'brain'], ['graph']);
