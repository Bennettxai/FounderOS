import type { ApprovalCard, Message, Thread } from './api';

/**
 * The thread stream reducer (§5.4): pure, so its event order and snapshot
 * merge are unit tested. Persisted messages are keyed by id and ordered by
 * seq; a live run keeps the streamed text until its reply is persisted.
 */
export type LiveRun = {
  runId: string;
  messageId: string;
  agentId: string | null;
  routed: { agent_id: string; name: string; reason: string; note: string | null } | null;
  text: string;
  /** A tool call in flight (tool.call without its result yet). */
  calling: { step: number; tool: string; args_summary: string } | null;
};

export type ThreadState = {
  messages: Record<string, Message>;
  live: Record<string, LiveRun>;
  /** run id -> the run's error (run.error). */
  errors: Record<string, { code: string; message: string }>;
  lastEventId: string | null;
  /** The last finished run's usage (run.done) and the model the last run used, for the context meter. */
  usage: { tokens_in: number; tokens_out: number; cost_cents: number | null; model: string | null } | null;
  model: string | null;
};

export const emptyThread: ThreadState = { messages: {}, live: {}, errors: {}, lastEventId: null, usage: null, model: null };

export type StreamEvent = { id: string; event: string; data: unknown };

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function upsert(state: ThreadState, m: Message): ThreadState {
  const prev = state.messages[m.id];
  // Never let an older copy replace a newer one (a replay after a refetch).
  if (prev && prev.status === 'done' && m.status === 'streaming') return state;
  const messages = { ...state.messages, [m.id]: m };
  let live = state.live;
  for (const [runId, r] of Object.entries(state.live)) {
    if (r.messageId === m.id && m.role === 'assistant') {
      live = { ...live };
      delete live[runId];
    }
  }
  return { ...state, messages, live };
}

/** Load (or reload) persisted messages from the list query. */
export function loadMessages(state: ThreadState, list: Message[]): ThreadState {
  let s = state;
  for (const m of list) s = upsert(s, m);
  return s;
}

export function reduceThread(state: ThreadState, ev: StreamEvent): ThreadState {
  const d = (ev.data ?? {}) as Obj;
  const s: ThreadState = ev.id ? { ...state, lastEventId: ev.id } : state;
  switch (ev.event) {
    case 'message.created':
    case 'message.done':
      return upsert(s, ev.data as Message);
    case 'run.started': {
      const runId = str(d.run_id);
      const routed = (d.routed_to ?? null) as LiveRun['routed'];
      return {
        ...s,
        model: str(d.model) || s.model,
        live: { ...s.live, [runId]: { runId, messageId: str(d.message_id), agentId: str(d.agent_id) || null, routed, text: '', calling: null } },
      };
    }
    case 'snapshot': {
      const runId = str(d.run_id);
      const prev = s.live[runId];
      const steps = Array.isArray(d.steps) ? (d.steps as Obj[]) : [];
      const open = steps.filter((x) => x.event === 'tool.call').length > steps.filter((x) => x.event !== 'tool.call').length;
      const lastCall = [...steps].reverse().find((x) => x.event === 'tool.call');
      // The snapshot is the server's whole text so far: it replaces, never appends.
      const r: LiveRun = {
        runId,
        messageId: str(d.message_id) || prev?.messageId || '',
        agentId: str(d.agent_id) || prev?.agentId || null,
        routed: prev?.routed ?? null,
        text: str(d.text_so_far),
        calling: open && lastCall ? { step: Number(lastCall.step), tool: str(lastCall.tool), args_summary: str(lastCall.args_summary) } : null,
      };
      if (s.messages[r.messageId]) return s;
      return { ...s, live: { ...s.live, [runId]: r } };
    }
    case 'token': {
      const runId = str(d.run_id);
      const r = s.live[runId];
      if (!r) return s;
      return { ...s, live: { ...s.live, [runId]: { ...r, text: r.text + str(d.text) } } };
    }
    case 'tool.call': {
      const r = s.live[str(d.run_id)];
      if (!r) return s;
      return { ...s, live: { ...s.live, [r.runId]: { ...r, calling: { step: Number(d.step), tool: str(d.tool), args_summary: str(d.args_summary) } } } };
    }
    case 'tool.result':
    case 'approval.required': {
      const r = s.live[str(d.run_id)];
      if (!r) return s;
      return { ...s, live: { ...s.live, [r.runId]: { ...r, calling: null } } };
    }
    case 'run.done':
    case 'run.error': {
      const runId = str(d.run_id);
      const live = { ...s.live };
      delete live[runId];
      const errors = ev.event === 'run.error' ? { ...s.errors, [runId]: { code: str(d.code), message: str(d.message) } } : s.errors;
      const u = d.usage as { tokens_in?: unknown; tokens_out?: unknown; cost_cents?: unknown } | undefined;
      const usage =
        ev.event === 'run.done' && u && typeof u.tokens_in === 'number' && u.tokens_in > 0
          ? { tokens_in: u.tokens_in, tokens_out: typeof u.tokens_out === 'number' ? u.tokens_out : 0, cost_cents: typeof u.cost_cents === 'number' ? u.cost_cents : null, model: s.model }
          : s.usage;
      return { ...s, live, errors, usage };
    }
    default:
      return s;
  }
}

/** The persisted messages oldest first. */
export function orderedMessages(state: ThreadState): Message[] {
  return Object.values(state.messages).sort((a, b) => a.seq - b.seq || a.created_at.localeCompare(b.created_at));
}

/** The resume point for a stream: the latest persisted seq. */
export function resumeId(state: ThreadState): string | undefined {
  if (state.lastEventId) return state.lastEventId;
  const list = orderedMessages(state);
  const last = list[list.length - 1];
  return last ? `${last.seq}.0` : undefined;
}

// ---- parts ----

export type ToolPart = {
  type: 'tool';
  run_id: string;
  step: number;
  tool: string;
  class: string;
  args?: Record<string, unknown>;
  args_summary?: string;
  status: string;
  summary: string;
  links?: { label: string; href: string }[];
  approval_id?: string;
  /** A module's own card (the tool's Data.card), for its renderer. */
  card?: Record<string, unknown>;
};

export type ApprovalPart = { type: 'approval'; approval: ApprovalCard };

export function partsOf(m: Message): { tool: ToolPart | null; approval: ApprovalPart['approval'] | null; receipt: Obj | null } {
  let tool: ToolPart | null = null;
  let approval: ApprovalPart['approval'] | null = null;
  let receipt: Obj | null = null;
  for (const p of m.parts as Obj[]) {
    if (p.type === 'tool') tool = p as unknown as ToolPart;
    if (p.type === 'approval') approval = (p as unknown as ApprovalPart).approval;
    if (p.type === 'receipt') receipt = p;
  }
  return { tool, approval, receipt };
}

/** Split text into prose and fenced code (``` blocks) for code-block. */
export function splitCode(text: string): ({ kind: 'text'; text: string } | { kind: 'code'; code: string; language?: string })[] {
  const out: ({ kind: 'text'; text: string } | { kind: 'code'; code: string; language?: string })[] = [];
  const re = /```([\w+-]*)\n([\s\S]*?)```/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push({ kind: 'text', text: text.slice(at, m.index) });
    out.push({ kind: 'code', code: m[2] ?? '', language: m[1] || undefined });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) });
  return out;
}

/** Thread lists: the team thread first, then newest (§5.3), whatever order arrives. */
export function orderThreads<T extends Pick<Thread, 'kind' | 'last_message_at'>>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'team' ? -1 : 1;
    return (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '');
  });
}

// ---- W05: the avatar's view of a thread ----

/**
 * What an agent's avatar reads from a thread (W05 §3.2): its reply streaming,
 * a tool of its run running, or a tool row waiting on approval. It changes
 * only at a stream or tool start or end, never per token, so the avatar's
 * data-state changes once per transition.
 */
export function threadAvatarInput(state: ThreadState, agentId: string | null): { streaming: boolean; toolRunning: boolean; pendingApproval: boolean } {
  let streaming = false;
  let toolRunning = false;
  for (const r of Object.values(state.live)) {
    if (agentId && r.agentId !== agentId && r.routed?.agent_id !== agentId) continue;
    if (r.calling) toolRunning = true;
    else streaming = true;
  }
  let pendingApproval = false;
  for (const m of Object.values(state.messages)) {
    if (m.role !== 'tool' || (agentId && m.agent_id !== agentId)) continue;
    const { tool, approval } = partsOf(m);
    if (tool?.status === 'pending_approval' && (!approval || approval.status === 'pending')) pendingApproval = true;
  }
  return { streaming, toolRunning, pendingApproval };
}
