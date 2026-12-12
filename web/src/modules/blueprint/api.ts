import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { registerTopicKeys } from '@/api/events';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M09 Blueprint data (spec/modules/M09-blueprint.md §5), typed from
 * docs/founderos/openapi.yaml. The compiled graph is the shared graph
 * service's ['graph', 'blueprint']; the module's own keys sit under
 * ['blueprint']. The graph refetches when an agents, skills, compute, brain
 * or connections event lands (the brain module registers the first four for
 * every ['graph'] key; connections is this view's own, §11 Q5).
 */
type S = components['schemas'];
export type BlueprintGraph = S['BlueprintGraph'];
export type BlueprintMeta = S['BlueprintMeta'];
export type BlueprintGroup = S['BlueprintGroup'];
export type BlueprintContainer = S['BlueprintContainer'];
export type BlueprintProblem = S['BlueprintProblem'];
export type BlueprintSource = S['BlueprintSource'];
export type BlueprintSummary = S['BlueprintSummary'];
export type NodeDetail = S['BlueprintNodeDetail'];
export type Relation = S['BlueprintRelation'];
export type AskResult = S['BlueprintAskResult'];
export type AskRow = S['BlueprintAsk'];
export type Prefs = S['BlueprintPrefs'];
export type PrefsInput = S['BlueprintPrefsInput'];
export type BpNode = S['GraphNode'];
export type BpEdge = S['GraphEdge'];

export const LLM_SLUG = 'llm';

/** A failed call with its status, stable code and Set up href. */
export class BlueprintError extends ApiError {
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, setup?: string) {
    super(message, status, code);
    this.name = 'BlueprintError';
    this.setup = setup;
  }
}

function toError(status: number, body: unknown, what: string): BlueprintError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { setup?: unknown } }).error : undefined;
  const setup = inner && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new BlueprintError(message ?? `${what} failed (HTTP ${status}).`, status, code, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toError(response.status, error, what);
  return data as T;
}

const ws = () => ({ 'X-Workspace-ID': getWorkspaceId() ?? '' });

export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const blueprintKeys = {
  all: ['blueprint'] as const,
  graph: ['graph', 'blueprint'] as const,
  node: (id: string) => ['blueprint', 'node', id] as const,
  asks: ['blueprint', 'asks'] as const,
  prefs: ['blueprint', 'prefs'] as const,
};

registerTopicKeys(['agents', 'skills', 'compute', 'brain', 'connections'], blueprintKeys.graph);
registerTopicKeys(['agents', 'skills', 'compute', 'brain', 'connections'], ['blueprint', 'node']);

export const graphQuery = queryOptions({
  queryKey: blueprintKeys.graph,
  queryFn: () =>
    call('Compiling the Blueprint', () => api.GET('/api/v1/fos/graph', { params: { query: { view: 'blueprint' }, header: ws() } })) as unknown as Promise<BlueprintGraph>,
  staleTime: 30_000,
});

export const nodeQuery = (id: string) =>
  queryOptions({
    queryKey: blueprintKeys.node(id),
    queryFn: () => call('The inspector', () => api.GET('/api/v1/fos/blueprint/nodes/{id}', { params: { path: { id }, header: ws() } })),
    staleTime: 15_000,
  });

export const asksQuery = queryOptions({
  queryKey: blueprintKeys.asks,
  queryFn: async () => (await call('Recent asks', () => api.GET('/api/v1/fos/blueprint/asks', { params: { query: { limit: 10 }, header: ws() } }))).items,
  staleTime: 15_000,
});

export const prefsQuery = queryOptions({
  queryKey: blueprintKeys.prefs,
  queryFn: () => call('Your Blueprint prefs', () => api.GET('/api/v1/fos/blueprint/prefs', { params: { header: ws() } })),
  staleTime: 60_000,
});

export function putPrefs(body: PrefsInput): Promise<Prefs> {
  return call('Saving prefs', () => api.PUT('/api/v1/fos/blueprint/prefs', { params: { header: ws() }, body }));
}

export function recompile(): Promise<unknown> {
  return call('Recompiling', () => api.POST('/api/v1/fos/blueprint/recompile', { params: { header: ws() } }));
}

export function ask(question: string, selected: string | null): Promise<AskResult> {
  return call('Asking the Blueprint', () =>
    api.POST('/api/v1/fos/blueprint/ask', {
      params: { header: { ...ws(), 'Idempotency-Key': newKey() } },
      body: selected ? { question, selected } : { question },
    }),
  );
}
