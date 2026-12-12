import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M05 Agents and Chat data (spec/modules/M05-agents-chat.md §5), typed from
 * docs/founderos/openapi.yaml. Query keys start with their topic ('threads'
 * or 'agents'), so the workspace event stream refreshes them.
 */
type S = components['schemas'];
export type Agent = S['Agent'];
export type AgentSummary = S['AgentSummary'];
export type Thread = S['ChatThread'];
export type Message = S['ChatMessage'];
export type Run = S['ChatRun'];
export type ScreenContextBody = S['ChatScreenContext'];
export type ThreadContext = S['ChatThreadContext'];
export type PostResult = S['ChatPostResult'];
export type ApprovalCard = S['ChatApprovalCard'];
export type CommitResult = S['ChatCommitResult'];
export type Grant = S['AgentGrant'];
export type ToolInfo = S['AgentTool'];
export type AgentInput = S['AgentInput'];
export type Task = S['AgentTask'];
export type TaskInput = S['AgentTaskInput'];
export type Schedule = S['AgentSchedule'];
export type ScheduleList = S['AgentScheduleList'];
export type ScheduleInput = S['AgentScheduleInput'];
export type CronPreview = S['AgentCronPreview'];
export type Deliverable = S['AgentDeliverable'];
export type Broadcast = S['AgentBroadcast'];
export type BroadcastResult = S['AgentBroadcastResult'];
export type Receipt = S['AgentReceipt'];
export type RunReceipt = S['AgentRunReceipt'];
export type ActivityItem = S['AgentActivityItem'];
export type Stats = S['AgentStats'];
export type WorksWithItem = S['AgentWorksWithItem'];
export type Connected = S['AgentConnected'];
export type ConnectedTool = S['AgentConnectedTool'];
export type Person = S['AgentPerson'];
export type RunDetail = S['AgentRunDetail'];
export type Step = S['AgentStep'];
export type Models = S['AgentModels'];
export type DockWidth = S['ChatDockWidth'];
export type Attachment = S['ChatAttachment'];
export type Department = S['SettingsDepartment'];
export type Member = S['SettingsMember'];
export type AgentAvatarBody = S['AgentAvatar'];
export type AgentAvatarInput = S['AgentAvatarInput'];

/** A failed chat call: status, the stable code and the Set up href (503). */
export class ChatError extends ApiError {
  readonly setup: string | undefined;
  constructor(message: string, status: number, code?: string, setup?: string) {
    super(message, status, code);
    this.name = 'ChatError';
    this.setup = setup;
  }
}

type Result<T> = { data?: T; error?: unknown; response: Response };

async function call<T>(what: string, run: () => Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await reach(run);
  if (!response.ok) {
    const { message, code } = errorBodyMessage(error);
    const inner = error && typeof error === 'object' ? (error as { error?: { setup?: unknown } }).error : undefined;
    const setup = inner && typeof inner.setup === 'string' ? inner.setup : undefined;
    throw new ChatError(message ?? `${what} failed (HTTP ${response.status}).`, response.status, code, setup);
  }
  return data as T;
}

function ws() {
  return { 'X-Workspace-ID': getWorkspaceId() ?? '' };
}

export const keys = {
  context: ['threads', 'context'] as const,
  team: ['threads', 'team'] as const,
  list: ['threads', 'list'] as const,
  messages: (id: string) => ['threads', id, 'messages'] as const,
  direct: (agentId: string, contextKey: string | null) => ['threads', 'direct', agentId, contextKey ?? ''] as const,
  agents: ['agents', 'list'] as const,
  agent: (id: string) => ['agents', 'one', id] as const,
  tools: ['agents', 'tools'] as const,
  stats: ['agents', 'stats'] as const,
  models: ['agents', 'models'] as const,
  activity: (agentId: string | null) => ['agents', 'activity', agentId ?? 'all'] as const,
  people: ['agents', 'people'] as const,
  tasks: (agentId: string | null) => ['agents', 'tasks', agentId ?? 'all'] as const,
  schedules: (agentId: string | null) => ['agents', 'schedules', agentId ?? 'all'] as const,
  preview: (cron: string, tz: string) => ['agents', 'cron-preview', cron, tz] as const,
  deliverables: (status: string) => ['agents', 'deliverables', status] as const,
  broadcasts: ['agents', 'broadcasts'] as const,
  runs: (agentId: string) => ['agents', 'runs', agentId] as const,
  run: (runId: string) => ['agents', 'run', runId] as const,
  worksWith: (agentId: string, depth: number) => ['agents', 'works-with', agentId, depth] as const,
  connected: (agentId: string) => ['agents', 'connected', agentId] as const,
  dock: ['threads', 'dock'] as const,
  departments: ['agents', 'departments'] as const,
  members: ['agents', 'members'] as const,
};

export const threadContextQuery = queryOptions({
  queryKey: keys.context,
  queryFn: () => call('Loading the chat state', () => api.GET('/api/v1/fos/threads/context', { params: { header: ws() } })),
  staleTime: 30_000,
});

export const teamThreadQuery = queryOptions({
  queryKey: keys.team,
  queryFn: () => call('Loading the team thread', () => api.GET('/api/v1/fos/threads/team', { params: { header: ws() } })),
});

export const threadsQuery = queryOptions({
  queryKey: keys.list,
  queryFn: async () => (await call('Loading threads', () => api.GET('/api/v1/fos/threads', { params: { header: ws() } }))).items,
});

export const agentsQuery = queryOptions({
  queryKey: keys.agents,
  queryFn: async () => (await call('Loading agents', () => api.GET('/api/v1/fos/agents', { params: { header: ws(), query: { limit: 200 } } }))).items,
  staleTime: 30_000,
});

export function messagesQuery(threadId: string) {
  return queryOptions({
    queryKey: keys.messages(threadId),
    queryFn: async () =>
      (await call('Loading messages', () => api.GET('/api/v1/fos/threads/{id}/messages', { params: { header: ws(), path: { id: threadId }, query: { limit: 50 } } })))
        .items,
  });
}

/** The caller's direct thread with an agent for a context key (existing or new). */
export function openDirect(agentId: string, contextKey: string | null): Promise<Thread> {
  return call('Opening the chat', () =>
    api.POST('/api/v1/fos/threads', { params: { header: ws() }, body: { kind: 'direct', agent_id: agentId, ...(contextKey ? { context_key: contextKey } : {}) } }),
  );
}

export function directThreadQuery(agentId: string, contextKey: string | null) {
  return queryOptions({ queryKey: keys.direct(agentId, contextKey), queryFn: () => openDirect(agentId, contextKey), staleTime: Infinity });
}

export function postMessage(threadId: string, content: string, screen: ScreenContextBody | null, attachments: string[] = []): Promise<PostResult> {
  return call('Sending', () =>
    api.POST('/api/v1/fos/threads/{id}/messages', {
      params: { header: ws(), path: { id: threadId } },
      body: { content, ...(screen ? { screen_context: screen } : {}), ...(attachments.length ? { attachments } : {}) },
    }),
  );
}

export function editMessage(threadId: string, messageId: string, content: string): Promise<PostResult> {
  return call('Saving the edit', () =>
    api.PATCH('/api/v1/fos/threads/{id}/messages/{mid}', { params: { header: ws(), path: { id: threadId, mid: messageId } }, body: { content } }),
  );
}

export function retryMessage(threadId: string, messageId: string) {
  return call('Retrying', () => api.POST('/api/v1/fos/threads/{id}/messages/{mid}/retry', { params: { header: ws(), path: { id: threadId, mid: messageId } } }));
}

export function cancelRun(threadId: string, runId: string): Promise<Run> {
  return call('Stopping the reply', () =>
    api.POST('/api/v1/fos/threads/{id}/runs/{run_id}/cancel', { params: { header: ws(), path: { id: threadId, run_id: runId } } }),
  );
}

export function commitThread(threadId: string): Promise<CommitResult> {
  return call('Saving to the brain', () => api.POST('/api/v1/fos/threads/{id}/commit', { params: { header: ws(), path: { id: threadId } } }));
}

/** Tool approvals are decided through the platform queue (§6.10). */
export function approve(approvalId: string) {
  return call('Approving', () => api.POST('/api/v1/fos/approvals/{id}/approve', { params: { header: ws(), path: { id: approvalId } }, body: {} }));
}

export function reject(approvalId: string, reason: string) {
  return call('Rejecting', () => api.POST('/api/v1/fos/approvals/{id}/reject', { params: { header: ws(), path: { id: approvalId } }, body: { reason } }));
}

/** The thread stream path (§5.4). */
export function streamPath(threadId: string) {
  return `/api/v1/fos/threads/${threadId}/stream`;
}

// ---- P5: the roster, the sheet and the work (§5.2, §5.5) ----

const enc = encodeURIComponent;

/** One page of a list (most lists here fit in one page of 200). */
export function agentQuery(id: string) {
  return queryOptions({
    queryKey: keys.agent(id),
    queryFn: () => call('Loading the agent', () => api.GET('/api/v1/fos/agents/{id}', { params: { header: ws(), path: { id } } })),
    enabled: !!id,
  });
}

export const toolsQuery = queryOptions({
  queryKey: keys.tools,
  queryFn: async () => (await call('Loading tools', () => api.GET('/api/v1/fos/agents/tools', { params: { header: ws() } }))).items,
  staleTime: 60_000,
});

export const statsQuery = queryOptions({
  queryKey: keys.stats,
  queryFn: () => call('Loading the stats', () => api.GET('/api/v1/fos/agents/stats', { params: { header: ws() } })),
});

export const modelsQuery = queryOptions({
  queryKey: keys.models,
  queryFn: () => call('Loading models', () => api.GET('/api/v1/fos/agents/models', { params: { header: ws() } })),
  staleTime: 5 * 60_000,
});

export function activityQuery(agentId: string | null, limit = 50) {
  return queryOptions({
    queryKey: [...keys.activity(agentId), limit],
    queryFn: async () =>
      (await call('Loading activity', () => api.GET('/api/v1/fos/agents/activity', { params: { header: ws(), query: { limit, ...(agentId ? { agent_id: agentId } : {}) } } }))).items,
  });
}

export const peopleQuery = queryOptions({
  queryKey: keys.people,
  queryFn: async () => (await call('Loading people', () => api.GET('/api/v1/fos/agents/people', { params: { header: ws() } }))).items,
});

export function tasksQuery(agentId: string | null) {
  return queryOptions({
    queryKey: keys.tasks(agentId),
    queryFn: async () =>
      (await call('Loading tasks', () => api.GET('/api/v1/fos/agents/tasks', { params: { header: ws(), query: { limit: 200, ...(agentId ? { agent_id: agentId } : {}) } } }))).items,
  });
}

export function schedulesQuery(agentId: string | null) {
  return queryOptions({
    queryKey: keys.schedules(agentId),
    queryFn: () => call('Loading schedules', () => api.GET('/api/v1/fos/agents/schedules', { params: { header: ws(), query: agentId ? { agent_id: agentId } : {} } })),
  });
}

export function cronPreviewQuery(cron: string, timezone: string) {
  return queryOptions({
    queryKey: keys.preview(cron, timezone),
    queryFn: () => call('Reading the schedule', () => api.GET('/api/v1/fos/agents/schedules/preview', { params: { header: ws(), query: { cron, timezone } } })),
    enabled: cron.trim().length > 0,
    staleTime: 60_000,
  });
}

export function deliverablesQuery(status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending') {
  return queryOptions({
    queryKey: keys.deliverables(status),
    queryFn: async () => (await call('Loading the review queue', () => api.GET('/api/v1/fos/agents/deliverables', { params: { header: ws(), query: { status } } }))).items,
  });
}

export const broadcastsQuery = queryOptions({
  queryKey: keys.broadcasts,
  queryFn: async () => (await call('Loading broadcasts', () => api.GET('/api/v1/fos/agents/broadcasts', { params: { header: ws() } }))).items,
});

export function runsQuery(agentId: string) {
  return queryOptions({
    queryKey: keys.runs(agentId),
    queryFn: async () => (await call('Loading runs', () => api.GET('/api/v1/fos/agents/{id}/runs', { params: { header: ws(), path: { id: agentId }, query: { limit: 50 } } }))).items,
    enabled: !!agentId,
  });
}

export function runQuery(runId: string) {
  return queryOptions({
    queryKey: keys.run(runId),
    queryFn: () => call('Loading the run', () => api.GET('/api/v1/fos/agents/runs/{run_id}', { params: { header: ws(), path: { run_id: runId } } })),
    enabled: !!runId,
  });
}

export function worksWithQuery(agentId: string, depth = 1) {
  return queryOptions({
    queryKey: keys.worksWith(agentId, depth),
    queryFn: async () =>
      (await call('Loading who it works with', () => api.GET('/api/v1/fos/agents/{id}/works-with', { params: { header: ws(), path: { id: agentId }, query: { depth } } }))).items,
    enabled: !!agentId,
  });
}

export function connectedQuery(agentId: string) {
  return queryOptions({
    queryKey: keys.connected(agentId),
    queryFn: () => call('Loading connections', () => api.GET('/api/v1/fos/agents/{id}/connected', { params: { header: ws(), path: { id: agentId } } })),
    enabled: !!agentId,
  });
}

export const departmentsQuery = queryOptions({
  queryKey: keys.departments,
  queryFn: async () => (await call('Loading departments', () => api.GET('/api/v1/fos/settings/departments', { params: { header: ws() } }))).items,
  staleTime: 60_000,
});

export const membersQuery = queryOptions({
  queryKey: keys.members,
  queryFn: async () => (await call('Loading members', () => api.GET('/api/v1/fos/settings/members', { params: { header: ws(), query: { limit: 200 } } }))).items,
  staleTime: 60_000,
});

export const dockQuery = queryOptions({
  queryKey: keys.dock,
  queryFn: () => call('Loading the dock width', () => api.GET('/api/v1/fos/threads/dock', { params: { header: ws() } })),
  staleTime: Infinity,
});

export function saveDockWidth(width: number): Promise<DockWidth> {
  return call('Saving the dock width', () => api.PUT('/api/v1/fos/threads/dock', { params: { header: ws() }, body: { width } }));
}

export function createAgent(body: AgentInput): Promise<Agent> {
  return call('Adding the agent', () => api.POST('/api/v1/fos/agents', { params: { header: ws() }, body }));
}

export function updateAgent(id: string, body: AgentInput & { state?: 'active' | 'paused' | 'archived' }): Promise<Agent> {
  return call('Saving the agent', () => api.PATCH('/api/v1/fos/agents/{id}', { params: { header: ws(), path: { id } }, body }));
}

export function setGrants(id: string, grants: { tool_name: string; auto_approve: boolean }[]) {
  return call('Saving the tools', () => api.PUT('/api/v1/fos/agents/{id}/tools', { params: { header: ws(), path: { id } }, body: { grants } }));
}

export function runAgent(id: string, body: { prompt?: string; task_id?: string; confirm?: boolean }): Promise<RunReceipt> {
  return call('Running the agent', () => api.POST('/api/v1/fos/agents/{id}/run', { params: { header: ws(), path: { id } }, body }));
}

export function createTask(body: TaskInput): Promise<Task> {
  return call('Adding the task', () => api.POST('/api/v1/fos/agents/tasks', { params: { header: ws() }, body }));
}

export function updateTask(id: string, body: TaskInput): Promise<Task> {
  return call('Saving the task', () => api.PATCH('/api/v1/fos/agents/tasks/{id}', { params: { header: ws(), path: { id } }, body }));
}

export function runTask(id: string, confirm = false): Promise<RunReceipt> {
  return call('Running the task', () => api.POST('/api/v1/fos/agents/tasks/{id}/run', { params: { header: ws(), path: { id } }, body: { confirm } }));
}

export function createSchedule(body: ScheduleInput): Promise<Schedule> {
  return call('Adding the schedule', () => api.POST('/api/v1/fos/agents/schedules', { params: { header: ws() }, body }));
}

export function updateSchedule(id: string, body: ScheduleInput): Promise<Schedule> {
  return call('Saving the schedule', () => api.PATCH('/api/v1/fos/agents/schedules/{id}', { params: { header: ws(), path: { id } }, body }));
}

export function broadcast(message: string, confirm = false): Promise<BroadcastResult> {
  return call('Broadcasting', () => api.POST('/api/v1/fos/agents/broadcast', { params: { header: ws() }, body: { message, confirm } }));
}

export function dispatch(body: { target: { kind: 'agent' | 'computer'; id: string }; request: string; thread_id?: string | null; confirm?: boolean }): Promise<{ receipt: Receipt }> {
  return call('Dispatching', () => api.POST('/api/v1/fos/agents/dispatch', { params: { header: ws() }, body }));
}

export function seatPerson(body: { department_id: string; user_id: string; title?: string }): Promise<Person> {
  return call('Seating the person', () => api.POST('/api/v1/fos/agents/people', { params: { header: ws() }, body }));
}

export function unseatPerson(id: string) {
  return call('Removing the person', () => api.DELETE('/api/v1/fos/agents/people/{id}', { params: { header: ws(), path: { id } } }));
}

export function patchThread(id: string, body: { title?: string; memory_enabled?: boolean; archived?: boolean }): Promise<Thread> {
  return call('Saving the chat', () => api.PATCH('/api/v1/fos/threads/{id}', { params: { header: ws(), path: { id } }, body }));
}

/** Upload chat attachments (multipart; at most 5 files of 10 MB). */
export async function uploadAttachments(files: File[]): Promise<Attachment[]> {
  const form = new FormData();
  for (const f of files) form.append('files', f);
  const out = await call<{ items: Attachment[] }>('Uploading', () =>
    api.POST('/api/v1/fos/threads/attachments', {
      params: { header: ws() },
      body: form as unknown as { files: string[] },
      bodySerializer: (b: unknown) => b as FormData,
    }) as Promise<Result<{ items: Attachment[] }>>,
  );
  return out.items;
}

/** W05 §3.4: choose an agent's avatar (manager and up). */
export function setAgentAvatar(id: string, body: AgentAvatarInput): Promise<AgentAvatarBody> {
  return call('Saving the avatar', () => api.PUT('/api/v1/fos/agents/{id}/avatar', { params: { header: ws(), path: { id } }, body }));
}

/** W05 §3.4: back to the agent's default avatar. */
export function resetAgentAvatar(id: string): Promise<AgentAvatarBody> {
  return call('Resetting the avatar', () => api.DELETE('/api/v1/fos/agents/{id}/avatar', { params: { header: ws(), path: { id } } }));
}

/** The agent sheet's address (§3.5): ?agent=<id>&sheet_tab=. */
export function sheetHref(pathname: string, search: string, agentId: string, tab?: string): string {
  const q = new URLSearchParams(search);
  q.set('agent', agentId);
  if (tab) q.set('sheet_tab', tab);
  else q.delete('sheet_tab');
  return `${pathname}?${q.toString()}`;
}

export { enc };
