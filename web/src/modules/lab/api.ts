import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M03 Content Lab data (spec/modules/M03-content-lab.md §5.1), typed from
 * docs/founderos/openapi.yaml, whose view models are the fork's own
 * (services/content-lab/openapi.internal.yaml). Query keys start with
 * 'contentlab', so the workspace stream's contentlab topic refreshes them.
 * The UI computes nothing (§3.1): it renders `Num.text`, never `Num.value`.
 */
type S = components['schemas'];
export type Num = S['LabNum'];
export type Frame = S['LabTodayPageView']['frame'];
export type Mode = Frame['mode'];
export type TodayView = S['LabTodayPageView'];
export type RadarView = S['LabRadarPageView'];
export type BreakoutsView = S['LabBreakoutsPageView'];
export type PlaybookView = S['LabPlaybookPageView'];
export type IdeasView = S['LabIdeasPageView'];
export type LedgerView = S['LabLedgerPageView'];
export type PostSheet = S['LabPostSheetView'];
export type EventSheet = S['LabEventSheetView'];
export type IdeaSheet = S['LabIdeaSheetView'];
export type ScriptSheet = S['LabScriptSheetView'];
export type TestSheet = S['LabTestSheetView'];
export type AskView = S['LabAskView'];
export type SetupBundle = S['LabSetup'];
export type Plan = S['LabPlan'];
export type RunProgress = S['LabRunProgress'];
export type SpendView = S['LabSpend'];
export type LabStatus = S['LabStatus'];
export type PostCard = TodayView['your_posts'][number];
export type IdeaDetail = IdeasView['groups'][number]['items'][number];

export type PageName = 'today' | 'radar' | 'breakouts' | 'playbook' | 'ideas' | 'ledger';
export type PageViews = { today: TodayView; radar: RadarView; breakouts: BreakoutsView; playbook: PlaybookView; ideas: IdeasView; ledger: LedgerView };
export type SheetKind = 'post' | 'event' | 'idea' | 'script' | 'test';
export type SheetViews = { post: PostSheet; event: EventSheet; idea: IdeaSheet; script: ScriptSheet; test: TestSheet };

/** The connections slugs the Lab reads (Set up links go through setupHrefFor). */
export const APIFY_SLUG = 'apify';
export const LAB_SLUG = 'contentlab';

/** A failed Lab call with its status, stable code, detail and Set up href. */
export class LabError extends ApiError {
  readonly detail: unknown;
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: unknown, setup?: string) {
    super(message, status, code);
    this.name = 'LabError';
    this.detail = detail;
    this.setup = setup;
  }
}

function toLabError(status: number, body: unknown, what: string): LabError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown } }).error : undefined;
  const setup = inner && typeof inner.setup === 'string' ? inner.setup : undefined;
  return new LabError(message ?? `${what} failed (HTTP ${status}).`, status, code, inner?.detail, setup);
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) throw toLabError(response.status, error, what);
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

/** A fresh Idempotency-Key for one create or money action. */
export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export type PageFilters = Record<string, string | undefined>;

export const labKeys = {
  all: ['contentlab'] as const,
  status: ['contentlab', 'status'] as const,
  page: (name: PageName, f: PageFilters) => ['contentlab', 'page', name, f] as const,
  sheet: (kind: SheetKind, id: string, ver?: number) => ['contentlab', 'sheet', kind, id, ver ?? null] as const,
  ask: (q: string) => ['contentlab', 'ask', q] as const,
  setup: ['contentlab', 'setup'] as const,
  spend: ['contentlab', 'spend'] as const,
  run: (id: string) => ['contentlab', 'run', id] as const,
  runs: ['contentlab', 'runs'] as const,
};

export function clean(f: PageFilters): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '') out[k] = v;
  return out;
}

export const statusQuery = queryOptions({
  queryKey: labKeys.status,
  queryFn: () => call('The Content Lab status', () => api.GET('/api/v1/fos/lab/status', { params: { header: ws() } })),
  staleTime: 30_000,
});

export const pageQuery = <P extends PageName>(name: P, f: PageFilters = {}) =>
  queryOptions({
    queryKey: labKeys.page(name, clean(f)),
    queryFn: async () =>
      (await call(`The ${name} page`, () => api.GET('/api/v1/fos/lab/pages/{page}', { params: { path: { page: name }, query: clean(f), header: ws() } }))) as unknown as PageViews[P],
    staleTime: 15_000,
  });

export const sheetQuery = <K extends SheetKind>(kind: K, id: string, f: { sample?: string; ver?: number } = {}) =>
  queryOptions({
    queryKey: labKeys.sheet(kind, id, f.ver),
    queryFn: async () =>
      (await call(`The ${kind} sheet`, () =>
        api.GET('/api/v1/fos/lab/sheets/{kind}/{id}', { params: { path: { kind, id }, query: clean({ sample: f.sample, ver: f.ver ? String(f.ver) : undefined }), header: ws() } }),
      )) as unknown as SheetViews[K],
    staleTime: 10_000,
  });

export const askQuery = (q: string, sample?: string) =>
  queryOptions({
    queryKey: labKeys.ask(q),
    queryFn: () => call('Ask the Lab', () => api.GET('/api/v1/fos/lab/ask', { params: { query: clean({ q, sample }), header: ws() } })),
    enabled: q.trim().length >= 3,
  });

export const setupQuery = (sample?: string) =>
  queryOptions({
    queryKey: labKeys.setup,
    queryFn: () => call('Setup', () => api.GET('/api/v1/fos/lab/setup', { params: { query: clean({ sample }), header: ws() } })),
  });

export const runQuery = (id: string) =>
  queryOptions({
    queryKey: labKeys.run(id),
    queryFn: () => call('The run', () => api.GET('/api/v1/fos/lab/runs/{id}', { params: { path: { id }, header: ws() } })),
  });

export type RunKind = 'sync' | 'snapshots' | 'x' | 'verify' | 'transcribe';

export function planRun(kind: RunKind): Promise<Plan> {
  return call('Plan the run', () => api.POST('/api/v1/fos/lab/runs/plan', { params: { header: ws() }, body: { kind, line: '' } }));
}

export function startRun(kind: RunKind, confirm: boolean, key: string) {
  return call('Start the run', () => api.POST('/api/v1/fos/lab/runs', { params: { header: { ...ws(), 'Idempotency-Key': key } }, body: { kind, line: '', confirm } }));
}

export function stopRun(id: string) {
  return call('Stop the run', () => api.POST('/api/v1/fos/lab/runs/{id}/stop', { params: { path: { id }, header: ws() } }));
}

export function addSource(body: { platform: string; handle: string; kind: string }) {
  return call('Add the source', () => api.POST('/api/v1/fos/lab/sources', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body: body as never }));
}

export type IdeaAction = { action: 'generate' | 'from_event' | 'create'; event_id?: string; angle?: string; title?: string; notes?: string; confirm?: boolean };

export function ideaAction(body: IdeaAction) {
  return call('The idea', () => api.POST('/api/v1/fos/lab/ideas', { params: { header: { ...ws(), 'Idempotency-Key': newKey() } }, body: body as never }));
}

export function setIdeaState(id: string, state: 'open' | 'used' | 'dismissed') {
  return call('The idea', () => api.POST('/api/v1/fos/lab/ideas/{id}/state', { params: { path: { id }, header: ws() }, body: { state } as never }));
}

export function sendToStudio(id: string, key: string) {
  return call('Send to Studio', () => api.POST('/api/v1/fos/lab/ideas/{id}/send-to-studio', { params: { path: { id }, header: { ...ws(), 'Idempotency-Key': key } } }));
}

export type SectionEdit = { type: string; spoken: string; on_screen: string | null; start_pct: number; end_pct: number };

export function saveScript(id: string, sections: SectionEdit[], baseVersion: number) {
  return call('Save the script', () => api.PATCH('/api/v1/fos/lab/scripts/{id}', { params: { path: { id }, header: ws() }, body: { sections, base_version: baseVersion } as never }));
}

export function freezePrediction(scriptId: string, band: string, version: number) {
  return call('Freeze your pick', () => api.POST('/api/v1/fos/lab/predictions', { params: { header: ws() }, body: { action: 'freeze', subject_kind: 'script', subject_id: scriptId, band, version } as never }));
}

export function markOutsidePush(postId: string, reason: string, note?: string) {
  return call('Mark the outside push', () => api.POST('/api/v1/fos/lab/posts/{id}/exogenous', { params: { path: { id: postId }, header: ws() }, body: { reason, note } as never }));
}

export function logTest(hypothesis: string, arms: { label: string; posts: string[] }[]) {
  return call('Log the test', () => api.POST('/api/v1/fos/lab/tests', { params: { header: ws() }, body: { hypothesis, arms } as never }));
}

export function voidPrediction(id: string, reason: string) {
  return call('Void the prediction', () => api.POST('/api/v1/fos/lab/predictions/{id}/void', { params: { path: { id }, header: ws() }, body: { reason } as never }));
}
