import type { Page, Route } from '@playwright/test';
import type { MockApi, MockApiOptions } from '../mock-api';
import { CATALOG } from '../../../src/avatars/catalog';
import { defaultAvatar } from '../../../src/avatars/default';

/**
 * The e2e stand-in for M05's routes (docs/founderos/openapi/agents.yaml) and
 * the platform approval decisions the chat uses. A small stateful server: the
 * team thread, direct threads, messages, and a scripted reply per message
 * that mirrors the Go stub provider (`[[tool:NAME]]` calls a tool, a gated
 * tool waits for approval, `[[error]]` fails). Its thread stream sends each
 * event once with `<seq>.<n>` ids and resumes after Last-Event-ID.
 *
 * mock-api.ts calls agentsMock after its own route, so these routes win;
 * anything else falls back to it (and counts as unmocked there).
 */
export type ModelState = 'not_set_up' | 'stub' | 'live';

export type MockAgentSeed = {
  id: string;
  slug: string;
  name: string;
  role?: string;
  department_id?: string | null;
  reports_to?: string | null;
  state?: 'active' | 'paused' | 'archived';
  /** Granted tools: [name, class]. Default: agents_list (read). */
  tools?: [string, string][];
  last_run_ok?: boolean | null;
  /** A stored avatar choice (W05); absent: the default mapping. */
  avatar?: { character: string; palette: string; accessory: string | null } | null;
};

export type AgentsMockOptions = {
  /** Default: stub when FOS_FAKES has llm, else the llm connection's state. */
  model?: ModelState;
  /** Extra agents besides the Conductor. */
  agents?: MockAgentSeed[];
  /** Deliverables waiting for review: {agent id, title, summary}. */
  deliverables?: { agent_id: string; title: string; summary: string }[];
  /** Whether upstream's job scheduler turns (GET /agents/schedules worker). Default running. */
  scheduler?: 'running' | 'paused' | 'unknown';
  /** The stored dock width (GET /threads/dock); null: never set. */
  dockWidth?: number | null;
  /** Messages already in the team thread (a module's notices and receipts). */
  teamMessages?: { role: 'system' | 'receipt' | 'user' | 'assistant'; content: string; parts?: Json[] }[];
  /** Tools that stop for approval (write, spend, send, destroy). */
  gatedTools?: string[];
  /** ms between a run's tokens and its message.done. Default 600. */
  replyDelay?: number;
  /** ms a non-gated tool runs between tool.call and tool.result (W05 working state). Default 0. */
  toolDelay?: number;
  /** The viewer's role for the avatar routes (W05 §3.4). Default owner. */
  viewerRole?: 'owner' | 'admin' | 'manager' | 'member';
  /** PUT /agents/:id/avatar answers 500 (the picker's rollback). */
  avatarSaveFails?: boolean;
  /** M02's built-in Studio agent is on the roster (`agent-studio`, the studio mock's id). */
  studioAgent?: boolean;
};

/**
 * W11-22: the Agents `empty` fixture: a fresh workspace's team. Only the
 * built-in Conductor (always there, never seeded rows), no agents of your
 * own, nothing waiting for review, no team messages; the model is live.
 */
export const AGENTS_EMPTY: AgentsMockOptions = { agents: [], deliverables: [], teamMessages: [] };

/** Pass agents mock options through test.use({ apiOptions }). */
export function withAgents(agents: AgentsMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, agents } as MockApiOptions;
}

type Json = Record<string, unknown>;
type Msg = Json & { id: string; thread_id: string; seq: number; role: string; parts: Json[] };
type Ev = { id: string; event: string; data: unknown; due: number };
type MockThread = Json & { id: string; kind: 'team' | 'direct'; seq: number; n: number; events: Ev[]; messages: Msg[]; memory_enabled: boolean };

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const ME = 'user-e2e';
const NOW = '2026-11-22T10:00:00Z';

export async function agentsMock(page: Page, api: MockApi, opts: MockApiOptions & { agents?: AgentsMockOptions }, connState: string) {
  const o = opts.agents ?? {};
  const delay = o.replyDelay ?? 600;
  const gated = new Set(o.gatedTools ?? ['agents_demo_write']);
  const conductor = { id: 'agent-conductor', slug: 'conductor', name: 'Conductor', role: 'Routes the team thread', builtin: true, department_id: null as string | null, reports_to: null as string | null, state: 'active' as 'active' | 'paused' | 'archived', tools: [['agents_list', 'read'], ['agents_delegate', 'write']] as [string, string][], last_run_ok: null as boolean | null, avatar: null as MockAgentSeed['avatar'] };
  const roster = [
    conductor,
    ...(o.studioAgent ? [{ ...conductor, id: 'agent-studio', slug: 'studio', name: 'Studio', role: 'Video studio', tools: [['studio_read', 'read']] as [string, string][] }] : []),
    ...(o.agents ?? []).map((a) => ({ role: '', department_id: null, reports_to: null, state: 'active' as const, tools: [['agents_list', 'read']] as [string, string][], last_run_ok: null, avatar: null, ...a, builtin: false })),
  ];
  const modelState = (): ModelState => o.model ?? (api.state.fakes?.includes('llm') ? 'stub' : connState === 'live' ? 'live' : connState === 'key_saved' ? 'live' : 'not_set_up');
  const threads = new Map<string, MockThread>();
  const approvals = new Map<string, { thread: MockThread; toolMsg: Msg; card: Json; agentId: string; runId: string }>();
  let ids = 0;
  const id = (p: string) => `${p}-${++ids}`;

  const agentRef = (a: (typeof roster)[number]) => ({ id: a.id, slug: a.slug, name: a.name, state: 'active', builtin_key: a.builtin ? a.slug : null });
  const view = (t: MockThread) => {
    const last = t.messages[t.messages.length - 1];
    const { events: _e, messages: _m, seq: _s, n: _n, ...rest } = t;
    void _e;
    void _m;
    void _s;
    void _n;
    return { ...rest, message_count: t.messages.length, last_message_at: last ? (last.created_at as string) : null, preview: last ? String(last.content).slice(0, 120) : '', last_role: last?.role ?? null };
  };
  const makeThread = (kind: 'team' | 'direct', agent: (typeof roster)[number] | null, contextKey: string | null): MockThread => {
    const t: MockThread = {
      id: kind === 'team' ? 'thread-team' : id('thread'),
      kind,
      agent: agent ? agentRef(agent) : null,
      owner_user_id: kind === 'team' ? null : ME,
      context_key: contextKey,
      title: kind === 'team' ? 'Team' : (agent?.name ?? ''),
      memory_enabled: true,
      last_committed_seq: 0,
      archived_at: null,
      created_at: NOW,
      seq: 0,
      n: 0,
      events: [],
      messages: [],
    };
    threads.set(t.id, t);
    return t;
  };
  const team = makeThread('team', null, null);
  for (const m of o.teamMessages ?? []) {
    const seq = team.messages.length + 1;
    team.messages.push({
      id: `msg-seed-${seq}`, thread_id: team.id, seq, author_user_id: m.role === 'user' ? ME : null, agent_id: null, run_id: null, routed_agent_id: null,
      route_reason: null, route_note: null, screen_context: null, status: 'done', error_code: null, error_message: null, edited_at: null,
      created_at: NOW, ...m, parts: m.parts ?? [],
    } as Msg);
    team.seq = seq;
  }

  const emit = (t: MockThread, event: string, data: unknown, at = 0, persistedSeq = 0) => {
    if (persistedSeq > t.seq) {
      t.seq = persistedSeq;
      t.n = 0;
    }
    t.n++;
    t.events.push({ id: `${t.seq}.${t.n}`, event, data, due: Date.now() + at });
  };
  const addMessage = (t: MockThread, m: Partial<Msg> & { role: string; content: string }, at = 0, event = 'message.created') => {
    const seq = t.messages.length + 1;
    const msg: Msg = {
      id: id('msg'),
      thread_id: t.id,
      seq,
      author_user_id: m.role === 'user' ? ME : null,
      agent_id: null,
      run_id: null,
      routed_agent_id: null,
      route_reason: null,
      route_note: null,
      screen_context: null,
      status: 'done',
      error_code: null,
      error_message: null,
      edited_at: null,
      created_at: NOW,
      parts: [],
      ...m,
    } as Msg;
    t.messages.push(msg);
    emit(t, event, msg, at, seq);
    return msg;
  };

  const route = (t: MockThread, content: string) => {
    const m = /^@(\S+)\s*/.exec(content);
    if (t.kind === 'direct') return { agent: roster.find((a) => a.id === (t.agent as Json).id)!, reason: 'direct', note: null as string | null };
    if (m) {
      const a = roster.find((x) => x.slug === m[1] || x.id === m[1]);
      if (a) return { agent: a, reason: 'mention', note: null };
      return { agent: conductor, reason: 'fallback', note: `No agent called @${m[1]}; the Conductor picked Conductor` };
    }
    return { agent: conductor, reason: 'fallback', note: null };
  };

  /** One scripted turn, like the Go stub. */
  const turn = (t: MockThread, content: string, extra?: string, agentId?: string) => {
    const picked = agentId ? roster.find((a) => a.id === agentId) : undefined;
    const r = picked ? { agent: picked, reason: t.kind === 'team' ? 'mention' : 'direct', note: null as string | null } : route(t, content);
    const runId = id('run');
    const replyId = id('msg-reply');
    const routed = { agent_id: r.agent.id, name: r.agent.name, reason: r.reason, note: r.note };
    emit(t, 'run.started', { run_id: runId, agent_id: r.agent.id, message_id: replyId, model: 'claude-sonnet-5-5', routed_to: routed });
    const say = (text: string, at: number) => text.split(' ').forEach((w, i) => emit(t, 'token', { run_id: runId, message_id: replyId, text: (i ? ' ' : '') + w }, at));
    const finish = (text: string, status: 'done' | 'failed', at: number, err?: { code: string; message: string }) => {
      const reply = { id: replyId, role: 'assistant', content: text, agent_id: r.agent.id, run_id: runId, status, routed_agent_id: r.agent.id, route_reason: r.reason, route_note: r.note, error_code: err?.code ?? null, error_message: err?.message ?? null };
      addMessage(t, reply, at, 'message.done');
      if (err) emit(t, 'run.error', { run_id: runId, code: err.code, message: err.message, ref: runId }, at);
      else emit(t, 'run.done', { run_id: runId, status: 'done', steps: 1, usage: { tokens_in: 10, tokens_out: 5, cost_cents: 0 } }, at);
    };
    if (extra) {
      say(extra, 0);
      finish(extra, 'done', delay);
      return runId;
    }
    if (content.startsWith('[[tool:brain_search]]') || content.includes('[[tool:brain_search]]')) {
      emit(t, 'tool.call', { run_id: runId, step: 1, tool: 'brain_search', class: 'read', args_summary: 'q: pricing' });
      const links = [
        { label: 'Pricing notes', href: 'optimal://ws/pricing-notes.md' },
        { label: 'Launch plan', href: 'optimal://ws/launch-plan.md' },
      ];
      emit(t, 'tool.result', { run_id: runId, step: 1, tool: 'brain_search', status: 'ok', summary: '2 notes', links });
      addMessage(t, { role: 'tool', content: '2 notes', agent_id: r.agent.id, run_id: runId, parts: [{ type: 'tool', run_id: runId, step: 1, tool: 'brain_search', class: 'read', args: { q: 'pricing' }, args_summary: 'q: pricing', status: 'ok', summary: '2 notes', links }] });
      const text = 'The price is $49 a month [1], from the launch on Friday [2].';
      say(text, 0);
      finish(text, 'done', delay);
      return runId;
    }
    // agents_delegate (W05-12): `[[delegate:SLUG]]` hands the request to SLUG, as the Go stub's Conductor does.
    const del = /\[\[delegate:([a-z0-9-]+)\]\]/.exec(content);
    const to = del ? roster.find((a) => a.slug === del[1]) : undefined;
    if (to) {
      const request = content.replace(del![0], '').trim() || 'demo';
      const run = newRun(to, 'delegate', request);
      run.id = `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
      const links = [{ label: 'Open the run', href: `/agents?agent=${to.id}&sheet_tab=runs&run=${run.id}` }];
      emit(t, 'tool.call', { run_id: runId, step: 1, tool: 'agents_delegate', class: 'write', args_summary: `slug: ${to.slug}` });
      emit(t, 'tool.result', { run_id: runId, step: 1, tool: 'agents_delegate', status: 'ok', summary: `Sent to ${to.name} as a task`, links });
      addMessage(t, { role: 'tool', content: `Sent to ${to.name} as a task`, agent_id: r.agent.id, run_id: runId, parts: [{ type: 'tool', run_id: runId, step: 1, tool: 'agents_delegate', class: 'write', args: { slug: to.slug, request }, args_summary: `slug: ${to.slug}`, status: 'ok', summary: `Sent to ${to.name} as a task`, links }] });
      const text = `Handed to ${to.name}.`;
      say(text, 0);
      finish(text, 'done', delay);
      return runId;
    }
    if (content.includes('[[error]]')) {
      finish('', 'failed', delay, { code: 'upstream_failed', message: 'The model (stub) failed: stub error trigger' });
      return runId;
    }
    const call = /\[\[tool:([a-z0-9_]+)\]\]/.exec(content);
    if (call) {
      const tool = call[1]!;
      say(`Calling ${tool}.`, 0);
      emit(t, 'tool.call', { run_id: runId, step: 1, tool, class: gated.has(tool) ? 'write' : 'read', args_summary: 'text: demo' });
      if (gated.has(tool)) {
        const apId = id('approval');
        const card = { id: apId, kind: 'agents.tool_write', class: 'write', summary: `${r.agent.name} wants to run ${tool} (text: demo)`, payload: { tool, args: { text: 'demo' } }, estimate_cents: null, statement: null, expires_at: '2026-11-25T10:00:00Z', status: 'pending', reason: null, reason_required: true };
        emit(t, 'approval.required', { run_id: runId, step: 1, approval: card });
        const toolMsg = addMessage(t, {
          role: 'tool', content: 'Waiting for approval', agent_id: r.agent.id, run_id: runId,
          parts: [{ type: 'tool', run_id: runId, step: 1, tool, class: 'write', args: { text: 'demo' }, args_summary: 'text: demo', status: 'pending_approval', summary: 'Waiting for approval', links: [], approval_id: apId }, { type: 'approval', approval: card }],
        });
        approvals.set(apId, { thread: t, toolMsg, card, agentId: r.agent.id, runId });
        finish(`stub: ${tool} returned {"status":"awaiting_approval","approval_id":"${apId}"}`, 'done', delay);
        return runId;
      }
      const td = o.toolDelay ?? 0;
      emit(t, 'tool.result', { run_id: runId, step: 1, tool, status: 'ok', summary: `${tool} ran: demo`, links: [] }, td);
      addMessage(t, { role: 'tool', content: `${tool} ran: demo`, agent_id: r.agent.id, run_id: runId, parts: [{ type: 'tool', run_id: runId, step: 1, tool, class: 'read', args: { text: 'demo' }, args_summary: 'text: demo', status: 'ok', summary: `${tool} ran: demo`, links: [] }] }, td);
      finish(`Calling ${tool}. stub: ${tool} returned {"echo":"demo"}`, 'done', td + delay);
      return runId;
    }
    const text = `stub reply: ${content.replace(/^@\S+\s*/, '')}`;
    say(text, 0);
    finish(text, 'done', delay);
    return runId;
  };

  // ---- P5: the roster, the sheet and the work (§5.2, §5.5) ----
  const dock = { width: o.dockWidth ?? null };
  type MockTask = Json & { id: string; agent_id: string | null; title: string; status: string };
  type MockRun = Json & { id: string; agent_id: string; status: string; trigger: string; summary: string };
  const tasks: MockTask[] = [];
  const schedules: (Json & { id: string; agent_id: string; enabled: boolean })[] = [];
  const runs: MockRun[] = [];
  const people: (Json & { id: string })[] = [];
  const broadcasts: (Json & { id: string })[] = [];
  const deliverables: (Json & { id: string; status: string; approval_id: string })[] = [];
  const statusOf = (a: (typeof roster)[number]) =>
    a.state === 'paused' ? 'paused' : a.state === 'archived' ? 'archived' : modelState() === 'not_set_up' ? 'needs_setup' : a.last_run_ok === false ? 'error' : 'idle';
  const ref = (a: (typeof roster)[number]) => ({ id: a.id, slug: a.slug, name: a.name, state: a.state, builtin_key: a.builtin ? a.slug : null });
  const avatarOf = (a: (typeof roster)[number]) =>
    a.avatar ? { ...a.avatar, accessory: a.avatar.accessory ?? null, chosen: true, catalog_version: CATALOG.version } : defaultAvatar(a.id, a.builtin ? a.slug : null);
  const summary = (a: (typeof roster)[number]) => ({
    id: a.id, slug: a.slug, name: a.name, role: a.role, department_id: a.department_id, tier: a.builtin ? 'lead' : 'worker', status: statusOf(a),
    builtin: a.builtin, skills_count: 0, computer_id: null, last_run_at: runs.find((x) => x.agent_id === a.id)?.created_at ?? null, last_run_ok: a.last_run_ok,
    avatar: avatarOf(a),
  });
  const detail = (a: (typeof roster)[number]) => ({
    ...summary(a), reports_to: a.reports_to, charter: '', instructions: '', model_role: 'agent', model_override: null, owner_user_id: null, state: a.state,
    builtin_key: a.builtin ? a.slug : null, max_steps: 8, created_by: ME, created_at: NOW, updated_at: NOW,
    tools: a.tools.map(([name, cls]) => ({ tool_name: name, auto_approve: false, locked: false, class: cls, module: name.split('_')[0], known: true, configured: !name.endsWith('_unset'), setup_href: name.endsWith('_unset') ? '/connections#zernio' : null })),
    skills: [], computer: null, last_run: null,
  });
  const newRun = (a: (typeof roster)[number], trigger: string, prompt: string, taskId: string | null = null): MockRun => {
    const run: MockRun = {
      id: id('00000000-0000-4000-8000-0000000run'), agent_id: a.id, thread_id: null, trigger_message_id: null, reply_message_id: null, parent_run_id: null,
      trigger, status: 'done', model: 'claude-sonnet-5-5', steps: 1, ok: true, summary: `stub reply: ${prompt}`.slice(0, 500), error_code: null, error_message: null,
      usage: { tokens_in: 120, tokens_out: 12, cost_cents: null }, created_at: NOW, started_at: NOW, finished_at: NOW, task_id: taskId,
    };
    runs.unshift(run);
    if (trigger === 'task' || trigger === 'dispatch' || trigger === 'schedule') {
      const apId = id('approval-deliv');
      deliverables.unshift({ id: id('deliv'), run_id: run.id, agent: ref(a), task_id: taskId, title: prompt.slice(0, 200), summary: run.summary, links: [], approval_id: apId, status: 'pending', reason: null, decided_at: null, created_at: NOW });
    }
    return run;
  };
  const receiptFor = (run: MockRun, a: (typeof roster)[number], text: string, did = run.id) => ({
    id: did, text, href: `/agents?agent=${a.id}&sheet_tab=runs&run=${run.id}`, status: 'done', target_kind: 'agent', target_id: a.id, run_id: run.id, task_id: run.task_id ?? null, message_id: null, result: '',
  });
  const dispatchTo = (a: (typeof roster)[number], request: string, t: MockThread | null) => {
    const task: MockTask = { id: id('task'), agent_id: a.id, agent: ref(a), owner_kind: 'agent', assignee_user_id: null, title: request.slice(0, 200), detail: request, status: 'done', priority: 'normal', horizon: null, due_at: null, status_at: NOW, last_run_id: null, last_run: null, source: 'dispatch', created_by: ME, created_at: NOW, updated_at: NOW };
    tasks.unshift(task);
    const run = newRun(a, 'dispatch', request, task.id);
    const rec = receiptFor(run, a, `Sent to ${a.name} as a task`, id('dispatch'));
    if (t) {
      const msg = addMessage(t, { role: 'receipt', content: rec.text, agent_id: a.id, run_id: run.id, parts: [{ type: 'receipt', dispatch_id: rec.id, text: rec.text, href: rec.href, status: 'done', ok: true }] });
      rec.message_id = msg.id as never;
    }
    return rec;
  };
  for (const d of o.deliverables ?? []) {
    const a = roster.find((x) => x.id === d.agent_id) ?? conductor;
    const run = newRun(a, 'task', d.title);
    deliverables[0]!.summary = d.summary;
    run.summary = d.summary;
  }
  const cronText = (cron: string) => (cron.trim() === '0 9 * * 1-5' ? 'Every weekday at 09:00 (UTC)' : cron.trim() === '0 9 * * 1' ? 'Every Monday at 09:00 (UTC)' : `Cron ${cron.trim()} (UTC)`);
  const validCron = (cron: string) => cron.trim().split(/\s+/).length === 5 && !/[a-z]/i.test(cron.replace(/MON|FRI/g, ''));

  /** The P5 routes: a promise when handled, undefined to fall through. */
  const p5 = (r: Route, method: string, p: string, seg: string[], body: Json, url: URL): Promise<void> | undefined => {
    const key = `${method} ${p}`;
    if (key === 'GET /agents/stats') {
      return json(r, { total: roster.filter((a) => a.state !== 'archived').length, active: roster.filter((a) => a.state === 'active').length, open_tasks: tasks.filter((t) => t.status !== 'done').length, schedules: schedules.filter((x) => x.enabled).length, runs_7d: null, pending_deliverables: deliverables.filter((d) => d.status === 'pending').length });
    }
    if (key === 'GET /agents/models') return json(r, { items: [{ id: 'claude-haiku-5-5', provider: 'anthropic', input_per_m: 0.1, output_per_m: 0.5, context: null }, { id: 'claude-sonnet-5-5', provider: 'anthropic', input_per_m: 2, output_per_m: 10, context: null }], roles: { agent: 'claude-sonnet-5-5', deep: 'claude-opus-5-5', cheap: 'claude-haiku-5-5', router: 'claude-haiku-5-5' }, fake: modelState() === 'stub' });
    if (key === 'GET /agents/tools') return json(r, { items: [['agents_list', 'read'], ['agents_delegate', 'write'], ['agents_demo_write', 'write'], ['agents_demo_send', 'send']].map(([name, cls]) => ({ name, module: 'agents', class: cls, description: name, args_schema: {}, configured: true, setup_href: null, default_auto_approve: false, locked: false, auto_approve_allowed: cls !== 'send' })) });
    if (key === 'GET /agents/activity') {
      const items = [
        ...runs.map((x) => ({ id: x.id, kind: 'run', agent_id: x.agent_id, at: NOW, summary: `${roster.find((a) => a.id === x.agent_id)?.name} done (${x.trigger}): ${x.summary}`, ok: true, run_id: x.id, thread_id: null })),
        ...deliverables.filter((d) => d.status !== 'pending').map((d) => ({ id: d.id, kind: 'decision', agent_id: (d.agent as Json).id, at: NOW, summary: `${d.status === 'approved' ? 'Approved' : 'Rejected'}: ${d.title}`, ok: d.status === 'approved', run_id: d.run_id, thread_id: null })),
      ];
      const agentId = url.searchParams.get('agent_id');
      return json(r, { items: agentId ? items.filter((x) => x.agent_id === agentId) : items, next_cursor: null });
    }
    if (key === 'GET /agents/people') return json(r, { items: people });
    if (key === 'POST /agents/people') {
      if (people.some((x) => x.department_id === body.department_id && x.user_id === body.user_id)) return fail(r, 409, 'already_seated', 'That person is already in this department.');
      const row = { id: id('seat'), department_id: body.department_id, user_id: body.user_id, name: 'Ada Founder', email: 'ada@example.com', title: body.title ?? '', created_at: NOW };
      people.push(row);
      return json(r, row, 201);
    }
    if (method === 'DELETE' && seg[1] === 'people' && seg[2]) {
      const i = people.findIndex((x) => x.id === seg[2]);
      if (i < 0) return fail(r, 404, 'not_found', 'Not found.');
      people.splice(i, 1);
      return r.fulfill({ status: 204, headers: cors(r) });
    }
    if (key === 'GET /agents/tasks') {
      const agentId = url.searchParams.get('agent_id');
      return json(r, { items: agentId ? tasks.filter((t) => t.agent_id === agentId) : tasks, next_cursor: null });
    }
    if (key === 'POST /agents/tasks') {
      const title = String(body.title ?? '').trim();
      if (!title) return fail(r, 400, 'invalid_title', 'A task needs a title.');
      const a = roster.find((x) => x.id === body.agent_id);
      const t: MockTask = { id: id('task'), agent_id: a?.id ?? null, agent: a ? ref(a) : null, owner_kind: a ? 'agent' : 'me', assignee_user_id: a ? null : ME, title, detail: String(body.detail ?? ''), status: 'open', priority: String(body.priority ?? 'normal'), horizon: body.horizon ?? null, due_at: body.due_at ?? null, status_at: NOW, last_run_id: null, last_run: null, source: 'manual', created_by: ME, created_at: NOW, updated_at: NOW };
      tasks.unshift(t);
      return json(r, t, 201);
    }
    if (seg[1] === 'tasks' && seg[2]) {
      const t = tasks.find((x) => x.id === seg[2]);
      if (!t) return fail(r, 404, 'not_found', 'Not found.');
      if (method === 'PATCH') {
        Object.assign(t, Object.fromEntries(Object.entries(body).filter(([k]) => ['title', 'detail', 'status', 'priority', 'horizon', 'due_at'].includes(k))));
        return json(r, t);
      }
      if (method === 'POST' && seg[3] === 'run') {
        const a = roster.find((x) => x.id === t.agent_id);
        if (!a) return fail(r, 409, 'no_agent', 'This task is yours, so no agent runs it.');
        const run = newRun(a, 'task', t.title, t.id);
        t.status = 'done';
        t.last_run = { id: run.id, status: 'done', trigger: 'task', ok: true, summary: run.summary, started_at: NOW, finished_at: NOW };
        return json(r, { run_id: run.id, receipt: receiptFor(run, a, `Sent to ${a.name}`) }, 202);
      }
    }
    if (key === 'GET /agents/schedules/preview') {
      const cron = url.searchParams.get('cron') ?? '';
      if (!validCron(cron)) return json(r, { valid: false, text: '', next_runs: [], error: 'A schedule is 5 cron fields: minute, hour, day of month, month, day of week.' });
      return json(r, { valid: true, text: cronText(cron), next_runs: ['2026-11-23T09:00:00Z', '2026-11-24T09:00:00Z', '2026-11-25T09:00:00Z'], error: null });
    }
    if (key === 'GET /agents/schedules') {
      const agentId = url.searchParams.get('agent_id');
      return json(r, { items: agentId ? schedules.filter((x) => x.agent_id === agentId) : schedules, next_cursor: null, worker: o.scheduler ?? 'running' });
    }
    if (key === 'POST /agents/schedules') {
      const cron = String(body.cron ?? '');
      if (!validCron(cron)) return fail(r, 400, 'bad_cron', 'A schedule is 5 cron fields: minute, hour, day of month, month, day of week.');
      const a = roster.find((x) => x.id === body.agent_id);
      if (!a) return fail(r, 400, 'unknown_agent', "That agent doesn't exist in this workspace.");
      const row = { id: id('sched'), agent_id: a.id, agent: ref(a), task_id: null, prompt: String(body.prompt ?? ''), cron, cron_text: cronText(cron), timezone: String(body.timezone ?? 'UTC'), enabled: true, mirrored: true, last_run_at: null, last_run_id: null, next_run_at: '2026-11-23T09:00:00Z', next_runs: ['2026-11-23T09:00:00Z', '2026-11-24T09:00:00Z', '2026-11-25T09:00:00Z'], created_by: ME, created_at: NOW, updated_at: NOW };
      schedules.unshift(row);
      return json(r, row, 201);
    }
    if (method === 'PATCH' && seg[1] === 'schedules' && seg[2]) {
      const row = schedules.find((x) => x.id === seg[2]);
      if (!row) return fail(r, 404, 'not_found', 'Not found.');
      if (typeof body.enabled === 'boolean') {
        row.enabled = body.enabled;
        row.mirrored = body.enabled;
        row.next_runs = body.enabled ? ['2026-11-23T09:00:00Z', '2026-11-24T09:00:00Z', '2026-11-25T09:00:00Z'] : [];
      }
      return json(r, row);
    }
    if (key === 'GET /agents/deliverables') {
      const st = url.searchParams.get('status') ?? 'pending';
      return json(r, { items: deliverables.filter((d) => st === 'all' || d.status === st) });
    }
    if (key === 'POST /agents/broadcast') {
      const message = String(body.message ?? '').trim();
      if (!message) return fail(r, 400, 'empty_message', 'Type the broadcast first.');
      const targets = roster.filter((a) => !a.builtin && a.state === 'active');
      if (!targets.length) return fail(r, 409, 'no_agents', 'There is no active agent to broadcast to yet.');
      const m = addMessage(team, { role: 'user', content: message, status: 'sent', parts: [{ type: 'broadcast', agents: targets.length }] });
      for (const a of targets) turn(team, message, `Broadcast reply from ${a.name}`, a.id);
      const b = { id: id('bcast'), thread_id: team.id, message_id: m.id, content: message, created_by: ME, agent_count: targets.length, reply_count: targets.length, created_at: NOW, replies: [] };
      broadcasts.unshift(b);
      return json(r, { broadcast_id: b.id, message_id: m.id, agent_count: targets.length }, 202);
    }
    if (key === 'GET /agents/broadcasts') return json(r, { items: broadcasts.slice(0, 10) });
    if (key === 'POST /agents/dispatch') {
      const target = (body.target ?? {}) as Json;
      const a = roster.find((x) => x.id === target.id);
      if (!a) return fail(r, 404, 'not_found', 'Not found.');
      const t = typeof body.thread_id === 'string' ? (threads.get(body.thread_id) ?? null) : null;
      return json(r, { receipt: dispatchTo(a, String(body.request ?? ''), t) }, 201);
    }
    if (method === 'GET' && seg[1] === 'runs' && seg[2]) {
      const run = runs.find((x) => x.id === seg[2]);
      if (!run) return fail(r, 404, 'not_found', 'Not found.');
      return json(r, { ...run, schedule_id: null, duration_ms: 1200, steps: [{ id: id('step'), run_id: run.id, seq: 1, kind: 'llm', tool_name: null, action_class: null, args: {}, result_summary: 'claude-sonnet-5-5, 120 in, 12 out', status: 'ok', approval_id: null, message_id: null, usage_event_id: null, started_at: NOW, finished_at: NOW }] });
    }
    // ---- W05: avatars (§6) ----
    if (key === 'GET /agents/avatars/catalog') {
      return json(r, { version: CATALOG.version, characters: CATALOG.characters.map((c) => ({ key: c.key, name: c.name, accessories: c.accessories })), palettes: CATALOG.palettes.map((p) => p.key) });
    }
    if (seg[0] === 'agents' && seg[2] === 'avatar' && (method === 'PUT' || method === 'DELETE')) {
      const who = roster.find((x) => x.id === seg[1]);
      if (!who) return fail(r, 404, 'not_found', 'Not found.');
      if ((o.viewerRole ?? 'owner') === 'member') return fail(r, 403, 'role_required', 'This needs the manager role or higher.');
      if (method === 'DELETE') {
        who.avatar = null;
        return json(r, avatarOf(who));
      }
      if (o.avatarSaveFails) return fail(r, 500, 'internal', 'The avatar could not be saved.');
      const c = CATALOG.characters.find((x) => x.key === body.character);
      if (!c) return fail(r, 400, 'unknown_character', 'That character is not in the catalog.');
      if (!CATALOG.palettes.some((x) => x.key === body.palette)) return fail(r, 400, 'unknown_palette', 'That palette is not in the catalog.');
      const acc = (body.accessory as string | null | undefined) ?? null;
      if (acc && !(c.accessories as string[]).includes(acc)) return fail(r, 400, 'accessory_not_for_character', `${c.name} can't wear that.`);
      who.avatar = { character: c.key, palette: String(body.palette), accessory: acc };
      return json(r, avatarOf(who));
    }
    if (seg[0] === 'agents' && seg[1] === 'runs' && seg[2] && method === 'GET') {
      const run = runs.find((x) => x.id === seg[2]);
      return run ? json(r, { ...run, steps_detail: [] }) : fail(r, 404, 'not_found', 'Not found.');
    }
    const a = seg[0] === 'agents' && seg[1] ? roster.find((x) => x.id === seg[1]) : undefined;
    if (seg[0] === 'agents' && seg[1] && !a && seg[1].startsWith('agent-')) return fail(r, 404, 'not_found', 'Not found.');
    if (!a) return undefined;
    if (key === `GET /agents/${a.id}`) return json(r, detail(a));
    if (key === `PATCH /agents/${a.id}`) {
      if (typeof body.state === 'string') a.state = body.state as never;
      if (typeof body.role === 'string') a.role = body.role;
      if (typeof body.name === 'string' && !a.builtin) a.name = body.name;
      if ('department_id' in body) a.department_id = (body.department_id as string | null) ?? null;
      return json(r, detail(a));
    }
    if (key === `PUT /agents/${a.id}/tools`) {
      const grants = (body.grants ?? []) as { tool_name: string }[];
      a.tools = grants.map((g) => [g.tool_name, g.tool_name.includes('send') ? 'send' : g.tool_name.includes('write') || g.tool_name.includes('delegate') ? 'write' : 'read']);
      return json(r, { grants: detail(a).tools });
    }
    if (key === `GET /agents/${a.id}/runs`) return json(r, { items: runs.filter((x) => x.agent_id === a.id), next_cursor: null });
    if (key === `POST /agents/${a.id}/run`) {
      const prompt = String(body.prompt ?? '').trim();
      if (!prompt) return fail(r, 400, 'empty_prompt', 'Say what the agent should do.');
      const run = newRun(a, 'manual', prompt);
      return json(r, { run_id: run.id, receipt: receiptFor(run, a, `Sent to ${a.name}`) }, 202);
    }
    if (key === `GET /agents/${a.id}/works-with`) {
      const items = roster
        .filter((b) => b.id !== a.id && (b.reports_to === a.id || a.reports_to === b.id || (a.department_id && b.department_id === a.department_id)))
        .map((b) => ({ agent: summary(b), relation: b.reports_to === a.id ? 'report' : a.reports_to === b.id ? 'reports_to' : 'department', depth: 1, via: null }));
      return json(r, { items });
    }
    if (key === `GET /agents/${a.id}/connected`) {
      const model = modelState() === 'not_set_up' ? { provider: null, model: null, state: 'not_set_up', fake: false, setup: '/connections#llm' } : { provider: 'stub', model: 'claude-sonnet-5-5', state: 'key_saved', fake: modelState() === 'stub', setup: null };
      return json(r, {
        tools: a.tools.map(([name, cls]) => (name.endsWith('_unset') ? { name, module: 'agents', class: cls, state: 'not_set_up', slug: 'zernio', fake: false, setup_href: '/connections#zernio' } : { name, module: 'agents', class: cls, state: 'none', slug: null, fake: false, setup_href: null })),
        computer: null,
        model,
      });
    }
    return undefined;
  };

  const json = (r: Route, body: unknown, status = 200) =>
    r.fulfill({ status, headers: { ...cors(r), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (r: Route, status: number, code: string, message: string, setup?: string) =>
    json(r, { error: { code, message, ref: `fos_e2e_${code}`, ...(setup ? { setup } : {}) } }, status);

  const stream = async (r: Route, t: MockThread, last: string | null) => {
    const after = (e: Ev) => {
      if (!last) return true;
      const [s, n] = last.split('.').map(Number);
      const [es, en] = e.id.split('.').map(Number);
      return es! > s! || (es === s && en! > (n ?? 0));
    };
    const deadline = Date.now() + 1500;
    let ready: Ev[] = [];
    while (Date.now() < deadline) {
      ready = t.events.filter((e) => after(e) && e.due <= Date.now());
      if (ready.length) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const body = 'retry: 150\n\n' + ready.map((e) => `id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('') + ': heartbeat\n\n';
    try {
      await r.fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body });
    } catch {
      /* the page closed the stream */
    }
  };

  const handle = async (r: Route) => {
    const req = r.request();
    const url = new URL(req.url());
    let body: Json = {};
    try {
      body = (req.postDataJSON() as Json) ?? {};
    } catch {
      body = {};
    }
    api.calls.push({ method: req.method(), url, headers: req.headers(), body });
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors(r) });
    if (!api.state.signedIn) return json(r, { error: 'Not authenticated' }, 401);
    const p = url.pathname.replace('/api/v1/fos', '');
    const key = `${req.method()} ${p}`;
    const seg = p.split('/').filter(Boolean);

    if (key === 'GET /threads/context') {
      const st = modelState();
      return json(r, {
        model: st === 'not_set_up' ? { provider: null, model: null, state: 'not_set_up', fake: false, setup: '/connections#llm' } : { provider: st === 'stub' ? 'stub' : 'anthropic', model: 'claude-sonnet-5-5', state: st === 'stub' ? 'key_saved' : 'live', fake: st === 'stub', setup: null },
        conductor_state: 'active',
        memory_state: st === 'stub' ? 'fake' : 'not_configured',
      });
    }
    if (key === 'POST /threads/attachments') {
      const raw = req.postData() ?? '';
      const names = [...raw.matchAll(/filename="([^"]+)"/g)].map((m) => m[1]!);
      if (names.length > 5) return fail(r, 400, 'too_many_files', 'Attach at most 5 files at a time.');
      return json(r, { items: names.map((n) => ({ storage_key: `ws-e2e/chat/${id('file')}/${n}`, name: n, mime: n.endsWith('.png') ? 'image/png' : 'text/markdown', bytes: 24 })) }, 201);
    }
    if (key === 'GET /threads/team') return json(r, view(team));
    if (key === 'GET /threads/dock') return json(r, dock.width === null ? { width: 380, stored: false } : { width: dock.width, stored: true });
    if (key === 'PUT /threads/dock') {
      const w = Number(body.width);
      if (!(w >= 300 && w <= 760)) return fail(r, 400, 'invalid_width', 'The dock is 300 to 760 px wide.');
      dock.width = w;
      return json(r, { width: w, stored: true });
    }
    if (key === 'GET /threads') return json(r, { items: [...threads.values()].map(view), next_cursor: null });
    if (key === 'POST /threads') {
      const agent = roster.find((a) => a.id === body.agent_id);
      if (!agent) return fail(r, 400, 'unknown_agent', "That agent doesn't exist in this workspace.");
      const ck = (body.context_key as string | undefined) ?? null;
      const existing = [...threads.values()].find((t) => t.kind === 'direct' && (t.agent as Json)?.id === agent.id && t.context_key === ck);
      if (existing) return json(r, view(existing), 200);
      return json(r, view(makeThread('direct', agent, ck)), 201);
    }
    if (key === 'GET /agents') return json(r, { items: roster.map(summary), next_cursor: null });
    const work = p5(r, req.method(), p, seg, body, url);
    if (work) return work;
    if (seg[0] === 'approvals' && seg.length === 3 && req.method() === 'POST') {
      const d = deliverables.find((x) => x.approval_id === seg[1]);
      if (d) {
        if (d.status !== 'pending') return fail(r, 409, 'approval_decided', `This approval is already ${d.status}.`);
        if (seg[2] === 'reject') {
          const reason = String(body.reason ?? '').trim();
          if (!reason) return fail(r, 400, 'reason_required', "Say why you're rejecting this.");
          Object.assign(d, { status: 'rejected', reason, decided_at: NOW });
          return json(r, { id: seg[1], status: 'rejected', reason });
        }
        Object.assign(d, { status: 'approved', decided_at: NOW });
        return json(r, { id: seg[1], status: 'approved' });
      }
      const ap = approvals.get(seg[1]!);
      if (!ap) return r.fallback();
      if (ap.card.status !== 'pending') return fail(r, 409, 'approval_decided', `This approval is already ${String(ap.card.status)}.`);
      const t = ap.thread;
      const tool = (ap.toolMsg.parts[0] as Json).tool as string;
      if (seg[2] === 'reject') {
        const reason = String(body.reason ?? '').trim();
        if (!reason) return fail(r, 400, 'reason_required', "Say why you're rejecting this.");
        ap.card.status = 'rejected';
        ap.card.reason = reason;
        Object.assign(ap.toolMsg.parts[0]!, { status: 'rejected', summary: `Rejected: ${reason}` });
        emit(t, 'approval.decided', { approval_id: seg[1], status: 'rejected', reason });
        emit(t, 'message.created', ap.toolMsg);
        turn(t, '', `[approval] The call to ${tool} was rejected: ${reason}`, ap.agentId);
        return json(r, { id: seg[1], status: 'rejected', reason });
      }
      if (seg[2] === 'approve') {
        ap.card.status = 'approved';
        Object.assign(ap.toolMsg.parts[0]!, { status: 'ok', summary: `${tool} ran: demo` });
        ap.toolMsg.content = `${tool} ran: demo`;
        emit(t, 'approval.decided', { approval_id: seg[1], status: 'approved' });
        emit(t, 'tool.result', { run_id: ap.runId, step: 1, tool, status: 'ok', summary: `${tool} ran: demo`, links: [] });
        emit(t, 'message.created', ap.toolMsg);
        turn(t, '', `The call to ${tool} was approved and ran. It returned: ${tool} ran: demo`, ap.agentId);
        return json(r, { id: seg[1], status: 'approved' });
      }
    }
    if (seg[0] === 'threads' && seg[1]) {
      const t = threads.get(seg[1]);
      if (!t) return fail(r, 404, 'not_found', 'Not found.');
      if (key === `GET /threads/${t.id}/messages`) return json(r, { items: t.messages, next_cursor: null });
      if (key === `GET /threads/${t.id}/stream`) return stream(r, t, req.headers()['last-event-id'] ?? url.searchParams.get('last_event_id'));
      if (key === `POST /threads/${t.id}/messages`) {
        const content = String(body.content ?? '').trim();
        if (!content) return fail(r, 400, 'empty_message', 'Type a message first.');
        const dm = /^\/dispatch\s+@(\S+)\s+([\s\S]+)$/.exec(content);
        if (dm) {
          const a = roster.find((x) => x.slug === dm[1]);
          if (!a) return fail(r, 400, 'unknown_agent', `There is no agent called @${dm[1]}.`);
          const m = addMessage(t, { role: 'user', content, status: 'done' });
          const rec = dispatchTo(a, dm[2]!, t);
          return json(r, { message: m, run_id: rec.run_id, stream: `/api/v1/fos/threads/${t.id}/stream` }, 202);
        }
        if (modelState() === 'not_set_up') return fail(r, 503, 'not_configured', 'Agent chat needs a model key.', '/connections#llm');
        const files = Array.isArray(body.attachments) ? (body.attachments as string[]) : [];
        const m = addMessage(t, {
          role: 'user', content, status: 'sent', screen_context: body.screen_context ?? null,
          parts: files.map((k) => ({ type: 'attachment', storage_key: k, name: k.split('/').pop(), mime: 'text/markdown', bytes: 24 })),
        });
        const runId = turn(t, content);
        return json(r, { message: m, run_id: runId, stream: `/api/v1/fos/threads/${t.id}/stream` }, 202);
      }
      if (seg[2] === 'runs' && seg[4] === 'cancel') return json(r, { id: seg[3], status: 'cancelled' });
      if (seg[2] === 'messages' && seg[4] === 'retry') return json(r, { run_id: turn(t, 'retry') }, 202);
      if (seg[2] === 'commit') return json(r, { correlation_id: `fos-thread:${t.id}:1-${t.messages.length}`, segments: [], committed: t.messages.length, skipped: false }, 202);
      if (key === `PATCH /threads/${t.id}`) {
        if (typeof body.memory_enabled === 'boolean') t.memory_enabled = body.memory_enabled;
        return json(r, view(t));
      }
      if (key === `DELETE /threads/${t.id}`) {
        threads.delete(t.id);
        return r.fulfill({ status: 204, headers: cors(r) });
      }
    }
    return r.fallback();
  };

  for (const prefix of ['/api/v1/fos/threads', '/api/v1/fos/agents', '/api/v1/fos/approvals']) {
    await page.route(`${API_URL}${prefix}**`, handle);
  }
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}
