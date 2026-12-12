import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import { API_BASE_URL } from '@/api/config';
import { CSRF_HEADER, getCsrfToken } from '@/api/csrf';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';
import type { GraphPayload } from '@/graph/types';

/**
 * M08 Skills data (spec/modules/M08-skills.md §5), typed from
 * docs/founderos/openapi.yaml. Query keys start with 'skills' so the
 * workspace stream's skills topic refreshes them; the skills graph is
 * ['graph', 'skills'], which M07 registers for the agents, skills, compute
 * and brain topics.
 */
type S = components['schemas'];
export type SkillSummary = S['SkillSummary'];
export type Skill = S['Skill'];
export type SkillFile = S['SkillFile'];
export type SkillVersion = S['SkillVersion'];
export type SkillVersionBody = S['SkillVersionBody'];
export type SkillRuns = S['SkillRuns'];
export type SkillProposal = S['SkillProposal'];
export type SkillPlacement = S['SkillPlacement'];
export type SkillGroup = S['SkillGroups']['items'][number];
export type SkillImportCreated = S['SkillImportCreated'];
export type SkillImportRow = S['SkillImportRow'];
export type SkillImportResult = S['SkillImportResult'];
export type SkillStatus = S['SkillStatus'];
export type SkillOEState = S['SkillOEState'];
export type SkillTimeline = S['SkillTimeline'];
export type SkillViewPrefs = S['SkillViewPrefs'];

/** The connections slug for the brain's Set up links (M10 catalogue). */
export const OE_SLUG = 'optimalengine';

/** A failed Skills call with its status and stable code. */
export class SkillsError extends ApiError {
  readonly detail: unknown;
  constructor(message: string, status: number, code?: string, detail?: unknown) {
    super(message, status, code);
    this.name = 'SkillsError';
    this.detail = detail;
  }
}

function toError(status: number, body: unknown, what: string): SkillsError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown } }).error : undefined;
  return new SkillsError(message ?? `${what} failed (HTTP ${status}).`, status, code, inner && typeof inner === 'object' ? inner.detail : undefined);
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

function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function post() {
  return { ...ws(), 'Idempotency-Key': newKey() };
}

export type ListQuery = { q?: string; group?: string; status?: 'draft' | 'live' | 'archived' | 'all'; agent_id?: string; unused?: boolean };

export const skillsKeys = {
  all: ['skills'] as const,
  list: (q: ListQuery = {}) => ['skills', 'list', q] as const,
  groups: ['skills', 'groups'] as const,
  skill: (slug: string) => ['skills', 'skill', slug] as const,
  files: (slug: string, sha?: string) => ['skills', 'files', slug, sha ?? 'current'] as const,
  content: (slug: string, path: string, sha?: string) => ['skills', 'content', slug, path, sha ?? 'current'] as const,
  versions: (slug: string) => ['skills', 'versions', slug] as const,
  version: (slug: string, sha: string) => ['skills', 'version', slug, sha] as const,
  runs: (slug: string) => ['skills', 'runs', slug] as const,
  graph: ['graph', 'skills'] as const,
  timeline: ['skills', 'timeline'] as const,
  viewPrefs: ['skills', 'view-prefs'] as const,
};

/** Every skill matching q (the list pages through the cursor; the registry is small). */
export async function listSkills(q: ListQuery = {}): Promise<SkillSummary[]> {
  const out: SkillSummary[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const page = await call('The skills', () =>
      api.GET('/api/v1/fos/skills', { params: { query: { ...q, limit: 200, ...(cursor ? { cursor } : {}) }, header: ws() } }),
    );
    out.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return out;
}

export const skillsQuery = (q: ListQuery = {}) => queryOptions({ queryKey: skillsKeys.list(q), queryFn: () => listSkills(q), staleTime: 15_000 });

export const groupsQuery = queryOptions({
  queryKey: skillsKeys.groups,
  queryFn: async () => (await call('The skill groups', () => api.GET('/api/v1/fos/skills/groups', { params: { header: ws() } }))).items,
  staleTime: 30_000,
});

export const skillQuery = (slug: string) =>
  queryOptions({
    queryKey: skillsKeys.skill(slug),
    queryFn: () => call('The skill', () => api.GET('/api/v1/fos/skills/{slug}', { params: { path: { slug }, header: ws() } })),
    staleTime: 10_000,
  });

export const versionsQuery = (slug: string) =>
  queryOptions({
    queryKey: skillsKeys.versions(slug),
    queryFn: async () => (await call('The versions', () => api.GET('/api/v1/fos/skills/{slug}/versions', { params: { path: { slug }, header: ws() } }))).items,
    staleTime: 10_000,
  });

export const versionQuery = (slug: string, sha: string) =>
  queryOptions({
    queryKey: skillsKeys.version(slug, sha),
    queryFn: () => call('The version', () => api.GET('/api/v1/fos/skills/{slug}/versions/{sha}', { params: { path: { slug, sha }, header: ws() } })),
    staleTime: Infinity,
  });

export const runsQuery = (slug: string) =>
  queryOptions({
    queryKey: skillsKeys.runs(slug),
    queryFn: () => call('The runs', () => api.GET('/api/v1/fos/skills/{slug}/runs', { params: { path: { slug }, header: ws() } })),
    staleTime: 10_000,
  });

export const fileContentQuery = (slug: string, path: string, sha?: string) =>
  queryOptions({
    queryKey: skillsKeys.content(slug, path, sha),
    queryFn: () =>
      call('The file', () =>
        api.GET('/api/v1/fos/skills/{slug}/files/content', { params: { path: { slug }, query: { path, ...(sha ? { sha } : {}) }, header: ws() } }),
      ),
    staleTime: 60_000,
  });

export const skillsGraphQuery = queryOptions({
  queryKey: skillsKeys.graph,
  queryFn: () =>
    call('The skills tree', () => api.GET('/api/v1/fos/graph', { params: { query: { view: 'skills' }, header: ws() } })) as unknown as Promise<GraphPayload>,
  staleTime: 30_000,
});

/** GET /skills/timeline (W07-12): when each skill appeared and was archived, for "Watch it grow". */
export const timelineQuery = queryOptions({
  queryKey: skillsKeys.timeline,
  queryFn: () => call('The timeline', () => api.GET('/api/v1/fos/skills/timeline', { params: { header: ws() } })),
  staleTime: 60_000,
});

/** The caller's own layout and grouping (W07-14); the defaults when unset. */
export const DEFAULT_VIEW_PREFS: SkillViewPrefs = { layout: 'auto', group_by: 'domain' };
export const viewPrefsQuery = queryOptions({
  queryKey: skillsKeys.viewPrefs,
  queryFn: () => call('Your tree settings', () => api.GET('/api/v1/fos/skills/view-prefs', { params: { header: ws() } })),
  staleTime: 5 * 60_000,
});

export function saveViewPrefs(body: Partial<SkillViewPrefs>): Promise<SkillViewPrefs> {
  return call('Saving your tree settings', () => api.PUT('/api/v1/fos/skills/view-prefs', { params: { header: ws() }, body }));
}

export function proposeSkill(description: string): Promise<SkillProposal> {
  return call('Propose', () => api.POST('/api/v1/fos/skills/propose', { params: { header: post() }, body: { description } }));
}

export function createSkill(body: { name: string; description: string; domain: string; group: string }): Promise<Skill> {
  return call('Create', () => api.POST('/api/v1/fos/skills', { params: { header: post() }, body }));
}

export function patchSkill(slug: string, body: { description?: string; domain?: string; group?: string; status?: SkillStatus }): Promise<Skill> {
  return call('Saving', () => api.PATCH('/api/v1/fos/skills/{slug}', { params: { path: { slug }, header: ws() }, body }));
}

export function saveBody(slug: string, body: string, ifMatch: string): Promise<Skill> {
  return call('Saving', () => api.PUT('/api/v1/fos/skills/{slug}/body', { params: { path: { slug }, header: { ...ws(), 'If-Match': ifMatch } }, body: { body } }));
}

export function linkAgent(slug: string, agentId: string, pinnedSha?: string | null) {
  return call('Linking', () =>
    api.POST('/api/v1/fos/skills/{slug}/agents', { params: { path: { slug }, header: post() }, body: { agent_id: agentId, pinned_sha: pinnedSha ?? null } }),
  );
}

export async function unlinkAgent(slug: string, agentId: string): Promise<void> {
  await call('Unlinking', () => api.DELETE('/api/v1/fos/skills/{slug}/agents/{agent_id}', { params: { path: { slug, agent_id: agentId }, header: ws() } }));
}

export function addDep(slug: string, buildsOn: string) {
  return call('Adding the dependency', () => api.POST('/api/v1/fos/skills/{slug}/deps', { params: { path: { slug }, header: post() }, body: { builds_on: buildsOn } }));
}

export async function removeDep(slug: string, buildsOn: string): Promise<void> {
  await call('Removing the dependency', () =>
    api.DELETE('/api/v1/fos/skills/{slug}/deps/{builds_on}', { params: { path: { slug, builds_on: buildsOn }, header: ws() } }),
  );
}

export function reindexSkill(slug: string) {
  return call('Reindex', () => api.POST('/api/v1/fos/skills/{slug}/reindex', { params: { path: { slug }, header: post() } }));
}

/**
 * POST /skills/import (multipart: files plus one paths value per file, and
 * each file's `lastModified` as `last_modified`, W07-13, so the replay keeps
 * when the skills first existed).
 */
export async function importFolder(files: { file: Blob; path: string; lastModified?: number }[]): Promise<SkillImportCreated> {
  const fd = new FormData();
  const times = files.map((f) => f.lastModified ?? (f.file instanceof File ? f.file.lastModified : undefined));
  // One time per file, in order, or none at all (the server pairs them by position).
  const withTimes = times.every((t) => typeof t === 'number' && Number.isFinite(t));
  files.forEach((f, i) => {
    fd.append('files', f.file, f.path.split('/').pop() ?? 'file');
    fd.append('paths', f.path);
    if (withTimes) fd.append('last_modified', String(Math.round(times[i]!)));
  });
  const token = await getCsrfToken();
  const res = await reach(() =>
    fetch(`${API_BASE_URL}/api/v1/fos/skills/import`, {
      method: 'POST',
      credentials: 'include',
      headers: { ...post(), ...(token ? { [CSRF_HEADER]: token } : {}) },
      body: fd,
    }),
  );
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, body, 'Checking the folder');
  return body as SkillImportCreated;
}

export function commitImport(id: string, updateChanged: boolean, skip: string[]): Promise<SkillImportResult> {
  return call('Importing', () =>
    api.POST('/api/v1/fos/skills/import/{id}/commit', { params: { path: { id }, header: post() }, body: { update_changed: updateChanged, skip } }),
  );
}
