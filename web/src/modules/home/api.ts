import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { registerTopicKeys } from '@/api/events';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import type { GraphPayload } from '@/graph/types';

/**
 * M01 Home data (spec/modules/M01-home.md §5), typed from
 * docs/founderos/openapi.yaml. One aggregate, GET /api/v1/fos/home, serves
 * every card; each section carries its own state. Keys start with 'home',
 * and live updates refetch only the sections a topic touches
 * (invalidation.ts).
 */
type S = components['schemas'];
export type HomePayload = S['HomePayload'];
export type HomeSections = HomePayload['sections'];
export type SectionName = keyof HomeSections;
export type SectionState = S['HomeSectionState'];
export type SectionMeta = S['HomeSectionMeta'];
export type NeedsYou = S['HomeNeedsYou'];
export type NeedsRow = S['HomeNeedsRow'];
export type DoneToday = S['HomeDoneToday'];
export type DoneRow = DoneToday['rows'][number];
export type SpendPeriod = S['HomeSpendPeriod'];
export type Computers = S['HomeComputers'];
export type ComputerRow = Computers['rows'][number];
export type Team = S['HomeTeam'];
export type Outputs = S['HomeOutputs'];
export type OutputRow = Outputs['rows'][number];
export type QuickAction = S['HomeQuickAction'];
export type Checklist = S['HomeChecklist'];
export type Step = Checklist['steps'][number];
export type Prefs = S['HomePrefs'];
// W04: the business sections and the header pills.
export type StatusPill = S['HomeStatusPill'];
export type Revenue = S['HomeRevenue'];
export type RevenueSource = S['HomeRevenueSource'];
export type Inbound = S['HomeInbound'];
export type KPIs = S['HomeKPIs'];
export type AgentRun = S['HomeAgentRun'];
export type LiveAgent = S['HomeLiveAgent'];
export type BrainFreshness = S['HomeBrain'];
export type AudienceRow = S['HomeAudienceRow'];
export type HomeUsage = S['HomeUsage'];
export type HideableCard = S['HomeHideableCard'];

/** Every section, in payload order (§5.2). */
export const SECTIONS = [
  'needs_you',
  'done_today',
  'spend',
  'computers',
  'team',
  'outputs',
  'quick_actions',
  'checklist',
  'revenue',
  'inbound',
  'by_category',
  'kpis',
  'agents',
  'agents_live',
  'brain',
  'audience',
  'usage',
] as const satisfies readonly SectionName[];

export class HomeError extends ApiError {
  constructor(message: string, status: number, code?: string) {
    super(message, status, code);
    this.name = 'HomeError';
  }
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    throw new HomeError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code);
  }
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

/** The browser's zone, for local midnight while the workspace has none (Q7). */
export function clientZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export const homeKeys = {
  all: ['home'] as const,
  payload: (sample: boolean) => ['home', 'payload', sample ? 'sample' : 'live'] as const,
  prefs: ['home', 'prefs'] as const,
};

/** GET /home, every section or only `sections`. */
export function fetchHome(opts: { sample?: boolean; sections?: readonly SectionName[] } = {}): Promise<HomePayload> {
  const query: { sample?: '1'; sections?: string; tz?: string } = {};
  if (opts.sample) query.sample = '1';
  if (opts.sections?.length) query.sections = opts.sections.join(',');
  const tz = clientZone();
  if (tz) query.tz = tz;
  return call('Loading Home', () => api.GET('/api/v1/fos/home', { params: { header: ws(), query } }));
}

export const homeQuery = (sample = false) =>
  queryOptions({
    queryKey: homeKeys.payload(sample),
    queryFn: () => fetchHome({ sample }),
    staleTime: 15_000,
  });

export const prefsQuery = queryOptions({
  queryKey: homeKeys.prefs,
  queryFn: () => call('Loading Home preferences', () => api.GET('/api/v1/fos/home/prefs', { params: { header: ws() } })),
  staleTime: 60_000,
});

export function putPrefs(body: S['HomePrefsInput']): Promise<Prefs> {
  return call('Saving Home preferences', () => api.PUT('/api/v1/fos/home/prefs', { params: { header: ws() }, body }));
}

/**
 * Merge a partial refetch into the cached payload: the fetched sections
 * replace theirs, a fetched section that is now absent (omitted) goes, and
 * the status line is rebuilt from the merged sections.
 */
export function mergeSections(prev: HomePayload, next: HomePayload, asked: readonly SectionName[], statusLine: (s: HomeSections) => string[]): HomePayload {
  const sections: HomeSections = { ...prev.sections };
  for (const name of asked) {
    const v = next.sections[name];
    if (v === undefined) delete sections[name];
    else (sections as Record<string, unknown>)[name] = v;
  }
  // The pills follow the merged sections: the inbound and agents pills from
  // theirs, health as the server last said it (its inputs aren't all sections).
  const pills = (prev.status_pills ?? []).filter((p) => p.kind === 'health');
  const inbound = sections.inbound?.state === 'ready' ? sections.inbound.data : undefined;
  if (inbound?.last_24h != null)
    pills.push({
      kind: 'inbound',
      text: `${inbound.last_24h} inbound · 24h`,
      tone: 'ok',
    });
  else if (inbound?.today != null)
    pills.push({
      kind: 'inbound',
      text: `${inbound.today} inbound today`,
      tone: 'ok',
    });
  const live = sections.agents_live && (sections.agents_live.state === 'ready' || sections.agents_live.state === 'empty') ? sections.agents_live.data : undefined;
  if (live && live.total > 0)
    pills.push({
      kind: 'agents',
      text: `${live.live}/${live.total} agents live`,
      tone: 'ok',
    });
  return {
    ...prev,
    as_of: next.as_of,
    workspace: next.workspace,
    greeting: next.greeting,
    sections,
    status_line: statusLine(sections),
    status_pills: pills,
  };
}

/** Refetch some sections and write them into the cache (§5.4). */
export async function refreshSections(qc: QueryClient, sample: boolean, names: readonly SectionName[], statusLine: (s: HomeSections) => string[]): Promise<void> {
  if (!names.length) return;
  const key = homeKeys.payload(sample);
  const prev = qc.getQueryData<HomePayload>(key);
  if (!prev) {
    await qc.invalidateQueries({ queryKey: key });
    return;
  }
  const next = await fetchHome({ sample, sections: names });
  const cur = qc.getQueryData<HomePayload>(key) ?? prev;
  qc.setQueryData(key, mergeSections(cur, next, names, statusLine));
}

// ---- actions on Home (§3.4): the providers' own routes ----

/** Approve once: a double click sends the same key, so it executes once (X13). */
export function approve(id: string): Promise<unknown> {
  return call('Approving', () =>
    api.POST('/api/v1/fos/approvals/{id}/approve', {
      params: {
        header: { ...ws(), 'Idempotency-Key': `home-approve-${id}` },
        path: { id },
      },
      body: {},
    }),
  );
}

export function reject(id: string, reason: string): Promise<unknown> {
  return call('Rejecting', () =>
    api.POST('/api/v1/fos/approvals/{id}/reject', {
      params: {
        header: { ...ws(), 'Idempotency-Key': `home-reject-${id}` },
        path: { id },
      },
      body: { reason },
    }),
  );
}

export function markStep(id: string): Promise<unknown> {
  return call('Marking the step', () =>
    api.POST('/api/v1/fos/settings/setup/steps/{id}/mark', {
      params: { header: ws(), path: { id } },
    }),
  );
}

// ---- the team map (the shared graph engine, §3.3) ----

export const teamGraphQuery = queryOptions({
  queryKey: ['graph', 'team'] as const,
  queryFn: () =>
    call('The team map', () =>
      api.GET('/api/v1/fos/graph', {
        params: { query: { view: 'team' }, header: ws() },
      }),
    ) as unknown as Promise<GraphPayload>,
  staleTime: 30_000,
});

// Work and Home can mount before Brain registers the shared graph prefix.
registerTopicKeys(['agents', 'compute'], ['graph']);
registerTopicKeys(['settings'], teamGraphQuery.queryKey);

// ---- the command input (W04 §3.5): the team thread, /task, /note ----

/** Plain text to the team thread; the dock then opens on it. */
export async function tellTeam(text: string): Promise<{ threadId: string }> {
  const t = await call('Opening the team thread', () => api.GET('/api/v1/fos/threads/team', { params: { header: ws() } }));
  const id = (t as { id: string }).id;
  await call('Sending', () =>
    api.POST('/api/v1/fos/threads/{id}/messages', {
      params: { header: ws(), path: { id } },
      body: { content: text },
    }),
  );
  return { threadId: id };
}

/** /task: a task for the viewer. */
export function addTask(title: string): Promise<unknown> {
  return call('Adding the task', () =>
    api.POST('/api/v1/fos/agents/tasks', {
      params: { header: ws() },
      body: { title, owner_kind: 'me' },
    }),
  );
}

/** /note: a text note saved to the brain. */
export function saveNote(text: string): Promise<unknown> {
  const title = text.length > 60 ? `${text.slice(0, 57)}...` : text;
  return call('Saving the note', () =>
    api.POST('/api/v1/fos/brain/ingest/text', {
      params: {
        header: {
          ...ws(),
          'Idempotency-Key': `home-note-${Date.now().toString(36)}`,
        },
      },
      body: { title, text },
    }),
  );
}
