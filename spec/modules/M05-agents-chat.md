# M05 Agents and Chat

> Read with `SPEC.md` §8.1: the cross-module rulings there override this file where they conflict (2026-11-22).

Version 1, 2026-11-22. Phase P2 for items marked `core`, P5 for the rest. Library waves W3 (core) and W5. Depends on the llm layer (SPEC §6.9), approvals (§6.10), spend (§6.12), M10 (connection states) and M06 thin (computer registry). M08 supplies skills; M07 supplies brain tools.

---

## 1. Purpose and done

FounderOS's workforce: a Go agent runtime with a real tool loop, an agent registry, a team thread where `@agent` routes directly and the Conductor routes everything else, direct threads per agent, approvals inline, deliverables review, tasks and schedules, broadcast, an activity feed, `/dispatch` receipts, and a chat dock on every page.

**Done means:**
- An agent turn runs the tool loop on `llm.Run` (max 8 steps), streams tokens over SSE, persists every tool call as a tool row, and stops at a gated call with an inline approval card that runs exactly once on approve and resumes the turn.
- Every assistant message in the team thread carries `routed_to` and a `route_reason`; a bad `@name` or a bad router pick never throws.
- The tool registry rejects at boot any tool without an action class, an args schema, an estimate (spend) or a loss statement (destroy), and every module's tools pass `TestToolRegistryContract`.
- Direct threads are private to their owner at the RLS level.
- Chat memory commits to OE through `/api/sessions/commit`, retry safe.
- The dock opens with `Cmd J` on every route and sends `screen_context`.
- With no model provider, chat shows Not set up with a Set up link and never a fake reply.

**`core` (P2) scope:** B01 to B07, A01, U01 to U03. Everything else is P5.

## 2. Sources

| Source | What we take | What we leave |
|---|---|---|
| GladOS `lib/agents/chat.ts`, `conductor.ts`, `spend-confirm.ts`, `agent-review.ts` (research/03 §5) | rolling per-agent thread, screen context capped 4,000 chars, tool rows persisted, `@id|name-slug` match, model picks one id, never throws, spend ask runs once on confirm, deliverable = finished `ok` run with a non-empty summary, reject needs a reason | `routable[0]` fallback, status-reporting `run()`, `builtin` model and instance, read-only-only tools |
| GladOS `/agents`, `/chats` (research/03 §5, §6) | 560 px agent sheet (Chat, Work, What it does, Connected to, Works with depth 10 with Back, Run feed), stat tiles, Review tab, chats rail (pinned, newest first, preview 120 chars, New chat), not-configured composer copy | face wall, failover-by-gateway list, setup guide page |
| Bennett-OS (research/04 §8) | dock on every page (300 to 760 px), screen context and quick actions, explicit-prefix dispatch with a `{text, href}` receipt ("a receipt always means a change"), activity union (runs, tool and assistant messages, broadcast replies; user turns excluded) | Paperclip Conductor, cockpit-issue hack, Superset CLI, 4 s polling |
| BusinessOS (research/01 §5.1, §5.2, §5.13) | upstream `scheduled_jobs` as the cron engine; upstream SSE helpers | `workspace_agents` (single LLM call, no tools), legacy agent framework, OSA, Sorx, Electron CLI runner, upstream `conversations` (per user, no `workspace_id`, no RLS), AGENTS.md permission-bypass launch flags |
| OE (research/05 §1.3, §1.10) | `POST /api/sessions/commit` (`correlation_id`, ≤ 1,000 messages, ≤ 1 MB, ≤ 50 learned items, roles `user|assistant|system|tool`) | everything else (M07 owns it) |

## 3. Screens

States on every view: `loading` (`skeleton`), `empty` (`empty`), `error` (`error-line` with the real message and Retry), `not_configured` (`badge` Not set up plus Set up link to `/connections#<slug>`), `ready`. Library items are exact registry names with their wave.

### 3.1 Chat dock (every page) `core`

| Region | Contents | Library items |
|---|---|---|
| Collapsed bar | bottom-centre bar: composer plus up to 4 quick actions from the screen's context | `dock` (W3), `ask` (W3), `button` (W1), `tooltip` (W2) |
| Expanded panel | right side, docked non-modal; header with thread picker (Team or a direct thread), model chip, memory indicator, close; body is the thread view (§3.2) | `sheet` (W2, `side=right`, `modal=false`), `agent-chat` (W3 block), `select` (W2), `badge` (W2) |
| Width | 300 to 760 px, persisted per user in BusinessOS user settings (`fos.dock_width`) with a cookie mirror. P2: snap widths 300 / 380 / 560 / 760 from the header menu (`dropdown-menu` W2). P3 onward: drag handle with `resizable` (W4, `ResizableHandle withHandle`, min 300, max 760) | `dropdown-menu` (W2), `resizable` (W4) |
| Quick actions | up to 4 per route, `{label, prompt, icon}`; click sends the prompt with the screen context | `suggestion` (W3) |

- `Cmd J` toggles the panel; Escape closes it. Submitting from the collapsed bar opens the panel on the team thread.
- Default thread: team. On a module page whose module registers an agent (Studio), the picker preselects that agent's direct thread.
- Screen context: each route calls `useScreenContext({title, summary, selectedIds, quickActions})`. The client sends `{route, title, selected_ids, summary}`; Go truncates `summary` to 4,000 chars and wraps it in the prompt as data, never as instructions.
- States: no model provider (composer disabled, "Agent chat needs a model key.", Set up link `/connections#llm`); Fakes on (model chip reads "Stub model"); OE not set up (memory indicator "Brain not set up").

### 3.2 Thread view (dock, `/chat`, embedded) `core`

| Region | Contents | Library items |
|---|---|---|
| Scroller | messages oldest first, paged 50 back; latest kept in view | `message-scroller` (W3), `message` (W3), `avatar` (W2) |
| Assistant message | streamed text; "Routed to {name}" badge with the reason in a tooltip; code in code blocks | `badge` (W2), `tooltip` (W2), `code-block` (W3) |
| Tool row | tool name, class, args summary, status (`running`, `ok`, `error`, `pending approval`, `rejected`, `expired`), result summary, links | `tool` (W3), `spinner` (W2) |
| Approval card | kind, the exact payload as key-value rows, estimate ("Cost not given" when null), loss statement for destroy, expiry, Approve, Reject (reason required) | `confirmation` (W3), `item` (W2), `textarea` (W2), `field` (W2) |
| Receipt row | `{text, href}` with a link; status of the dispatched work | `task` (W3), `badge` (W2) |
| Composer | Enter sends, Shift+Enter newline; placeholder "Message {agent}" (direct) or "Message the team, @agent to pick one, /dispatch to hand off" (team); attachments (P5) | `ask` (W3), `attachment` (W3) |
| P5 additions | brain citations under replies; delegated runs; context meter | `sources` (W5), `inline-citation` (W5), `subagent` (W5), `context` (W5) |

- Own states: `sending` (optimistic user message), `streaming`, `waiting_approval`, `failed` (error row plus Retry), `cancelled` (Stop button while streaming).
- Embeddable as `<AgentThread threadId | agentId contextKey />` (U03) so M02 can put the Studio agent inside Studio.

### 3.3 `/chat` (P5)

| Region | Contents | Library items |
|---|---|---|
| Rail "Conversations" | Team pinned first, then direct threads newest first: name, preview (≤ 120 chars), last role, message count; search (client filter); New chat (roster picker of agents with no direct thread); collapsible (localStorage `fos-chat-rail`, never the app sidebar) | `scroll-area` (W2), `item` (W2), `input-group` (W2), `command` (W2), `collapsible` (W2) |
| Thread pane | §3.2; header shows thread kind, agent, memory toggle, "Save to brain now" | `switch` (W2), `button` (W1) |
| 390 px | two views (rail, thread) with a back button | `button` (W1) |

States: empty ("No direct chats yet. Start one with New chat."), no agents (team thread only; the Conductor answers), not configured (composer disabled plus Set up), error.

### 3.4 `/agents` roster (P5)

| Region | Contents | Library items |
|---|---|---|
| Header | title, Add agent, Broadcast | `page` (W2), `button` (W1) |
| Stat tiles | Total, Active, Open tasks, Schedules, Runs 7d (absent, not 0, when unknown) | `stat` (W3), `count-up` (W3) |
| Tabs | Roster, Review (n), Tasks, Schedules, Activity; `?tab=` | `tabs` (W2) |
| Filter | department chips (`?dept=<slug>`), status chips, search | `chip` (W3), `input-group` (W2) |
| Roster | cards grouped by department, then Support (agents with no department); avatar, name, role, tier, derived status dot, skills count, computer chip, last run | `card` (W1), `avatar` (W2), `badge` (W2), `tick-strip` (W3) |
| People | humans seated in each department (`fos_department_people`), add or remove | `item` (W2), `combobox` (W4) |
| Review | pending deliverables: agent, title, summary, links, age; Approve or Reject with reason | `table` (W2), `confirmation` (W3), `dialog` (W2) |
| Tasks | filterable list: title, agent or Me, status, priority, horizon, due, last run; create, edit, run now | `data-table` (W4), `date-picker` (W4), `select` (W2) |
| Schedules | agent, prompt or task, cron with plain-English preview and next 3 run times, timezone, enabled, last run | `data-table` (W4), `input` (W2), `switch` (W2) |
| Activity | newest first: runs, assistant and tool messages, broadcast replies, decisions; `ok` tone; click opens the agent sheet at Run feed | `item` (W2), `scroll-area` (W2), `timeline-strip` (W4) |

States: empty roster ("No agents yet. Add your first agent." with Add agent; built-in agents are listed in Support), no pending deliverables ("Nothing to review."), schedules off because the upstream job worker isn't running (`alert` W2 "Schedules are paused: the job worker is not running").

### 3.5 Agent sheet (global, `?agent=<id>&sheet_tab=`) (P5)

Opens over any page (roster, graph cards, chat badges). `sheet` (W2, `side=right`, width 560, `SheetBack` for the Works with stack).

| Tab | Contents | Library items |
|---|---|---|
| Header facts | name, role, department, tier, reports to, derived status, model role and resolved model, computer, owner, state actions (Pause, Resume, Archive) | `avatar` (W2), `badge` (W2), `dropdown-menu` (W2), `model-selector` (W5) |
| Chat | the agent's direct thread (§3.2) | `agent-chat` (W3) |
| Work | open tasks and schedules for this agent; add task; add schedule | `item` (W2), `button` (W1) |
| What it does | charter, instructions (editable by manager), skills (link or unlink, from M08), tools with class and auto-approve switch | `textarea` (W2), `field` (W2), `switch` (W2), `chip` (W3), `combobox` (W4) |
| Connected to | every granted tool's connection state from M10 (`Live`, `Key saved`, `Error`, `Not set up`) with Set up links; the computer and its state | `item` (W2), `badge` (W2) |
| Works with | reports-to, reports, same department, shared skills, same computer; click pushes that agent, Back pops; depth cap 10 | `item` (W2), `sheet` `SheetBack` |
| Run feed | runs newest first: trigger, status, summary, steps, cost (absent when unknown), duration; expand shows steps | `tick-strip` (W3), `accordion` (W4), `tool` (W3) |

States: archived (read only, Restore), needs setup (banner listing what's missing with Set up links), running (live status).

### 3.6 Agent form and broadcast (P5)

- Add or edit agent: `dialog` (W2) with `field`, `input`, `textarea`, `select` (department, tier, reports to, model role), the computer field is M06's `computer-picker` (W3 block) fed by `GET /compute/picker?for=agent&agent_id=`; assignment itself is M06's action. Validation errors inline.
- Broadcast: `dialog` (W2) with `textarea`, the estimate line, Send; replies render in the team thread. Last 10 broadcasts listed in the Activity tab.

### 3.7 Screen context M05 screens send (SPEC §7.5)

| Screen | `selected_ids` | Summary (≤ 4,000 chars) | Quick actions |
|---|---|---|---|
| `/agents` roster | filtered department | counts by status, pending deliverables count, the visible agents (name, role, status, last run) | "Who is idle?", "What needs my review?" |
| Agent sheet | the agent id | charter, tools with states, skills, last 5 runs with status | "What did {agent} do today?", "Give {agent} a task" |
| Tasks, Schedules | selected task or schedule | the selected item's fields, open count by agent | "What is overdue?" |
| `/chat` | the thread id | none (the thread is already the context) | none |

## 4. Data

Migrations `180` to `184`. Every table has `workspace_id uuid not null references workspaces(id) on delete cascade`, RLS enabled and forced, the §6.2 policy, and an index led by `workspace_id`. `user_id` columns are `text`, the type `app.user_id` carries.

**Extra policy for private rows.** `fos_threads`, `fos_agent_runs` add `and (<owner col> is null or <owner col> = current_setting('app.user_id', true))`. `fos_messages` and `fos_run_steps` add `exists (select 1 from fos_threads|fos_agent_runs p where p.id = <fk>)`, so the parent's policy applies. No role, owner included, can read another member's direct thread.

### 180 `fos_agents_core` (`core`)

| Table | Columns and constraints |
|---|---|
| `fos_agents` | `id uuid pk`, `slug text` (kebab, ≤ 60, unique `(workspace_id, slug)`), `name text` (≤ 80), `role text` (≤ 120), `department_id uuid null` → `fos_departments` on delete set null, `tier text` check `lead|specialist|worker` default `worker`, `reports_to uuid null` → `fos_agents` on delete set null, check `reports_to <> id`, `charter text` (≤ 2,000), `instructions text` (≤ 20,000), `model_role text` check `agent|deep|cheap` default `agent`, `model_override text null` (must be in `llm/prices.go`), `computer_id uuid null` → `fos_computers` (M06, migration 174) on delete set null, written only through `agents.Store.SetComputer` (M06 calls it on assignment; one agent may hold several computers and this is the latest), `owner_user_id text null`, `state text` check `active|paused|archived` default `active`, `builtin_key text null` unique `(workspace_id, builtin_key)`, `max_steps int` check 1 to 16 default 8, `last_run_at`, `last_run_ok bool null`, `created_by text`, `created_at`, `updated_at` |
| `fos_agent_tools` | `agent_id` → `fos_agents` cascade, `tool_name text` (registry name), `auto_approve bool default false`, `granted_by text`, `granted_at`; pk `(agent_id, tool_name)` |
| `fos_department_people` | `id`, `department_id` → `fos_departments` cascade, `user_id text`, `title text` (≤ 120), `created_at`; unique `(department_id, user_id)`. Humans seated in a department (drawn as `person` nodes by M07) |

- `status` is derived, never stored: `running` (a run in flight), `paused`, `archived`, `needs_setup` (no model provider, or a granted tool not configured), `error` (last run failed), else `idle`.
- `reports_to` cycles are refused in the service (409 "That would make {a} report to itself").
- Built-in agents are structural, like `fos_departments`: the Conductor (`builtin_key=conductor`) is created by the workspace-create hook; modules register theirs (`agents.RegisterBuiltin`, e.g. M02's `studio`) and they are created when the module is enabled. They can be paused, never archived or deleted. No other agent is ever seeded (D12).

### 181 `fos_agents_threads` (`core`)

| Table | Columns and constraints |
|---|---|
| `fos_threads` | `id`, `kind text` check `team|direct`, `agent_id uuid null` → `fos_agents`, `owner_user_id text null`, `context_key text null` (≤ 120, e.g. `studio:job:<id>`), `title text`, `memory_enabled bool`, `next_seq bigint default 1`, `message_count int`, `last_message_at`, `last_committed_seq bigint default 0`, `archived_at`; check (`kind='team'` and `agent_id`, `owner_user_id` null) or (`kind='direct'` and both set); unique partial `(workspace_id) where kind='team'`; unique `(workspace_id, owner_user_id, agent_id, coalesce(context_key,'')) where kind='direct'` |
| `fos_messages` | `id`, `thread_id` → cascade, `seq bigint`, `role text` check `user|assistant|tool|receipt|system`, `author_user_id text null`, `agent_id uuid null`, `run_id uuid null`, `content text` (user ≤ 32,000), `parts jsonb default '[]'` (typed: `citation`, `attachment`, `tool`, `approval`, `receipt`), `routed_agent_id uuid null`, `route_reason text null` check `mention|conductor|keyword|fallback|direct|broadcast|dispatch`, `screen_context jsonb null`, `status text` check `sent|streaming|done|failed|cancelled`, `created_at`; unique `(thread_id, seq)`; index `(workspace_id, thread_id, seq desc)` |

### 182 `fos_agents_runs` (`core`)

| Table | Columns and constraints |
|---|---|
| `fos_agent_runs` | `id`, `agent_id` → `fos_agents`, `thread_id null`, `trigger_message_id null`, `task_id uuid null`, `schedule_id uuid null`, `broadcast_id uuid null`, `dispatch_id uuid null`, `parent_run_id uuid null` (resume or delegation chain), `trigger text` check `chat|task|schedule|broadcast|dispatch|resume|manual`, `status text` check `queued|running|waiting_approval|done|failed|cancelled`, `model text`, `steps int`, `ok bool null`, `summary text` (≤ 500), `error_code`, `error_message`, `visibility_user_id text null` (set for direct-thread runs), `started_at`, `finished_at`; index `(workspace_id, agent_id, started_at desc)` |
| `fos_run_steps` | `id`, `run_id` → cascade, `seq int`, `kind text` check `llm|tool`, `tool_name text null`, `action_class text null`, `args jsonb` (fields marked `x-secret` in the tool schema are redacted), `result_summary text` (≤ 500), `result jsonb` (≤ 64 KB, larger results truncated with a flag), `status text` check `ok|error|pending_approval|approved|rejected|expired|cancelled`, `approval_id uuid null` → `fos_approvals`, `usage_event_id uuid null`, `started_at`, `finished_at`; unique `(run_id, seq)` |

### 183 `fos_agents_work` (P5)

| Table | Columns and constraints |
|---|---|
| `fos_agent_tasks` | `id`, `agent_id uuid null` (null = an owner's own task), `owner_kind text` check `agent|me`, `assignee_user_id text null`, `title` (≤ 200), `detail` (≤ 4,000), `status` check `open|doing|blocked|done`, `priority` check `low|normal|high` default `normal`, `horizon` check `week|month|quarter` null, `due_at null`, `status_at`, `last_run_id null`, `created_by`, `created_at` |
| `fos_agent_schedules` | `id`, `agent_id` → `fos_agents`, `task_id null`, `prompt text` (≤ 4,000; required when no task), `cron text` (5 fields), `timezone text` (IANA), `enabled bool`, `scheduled_job_id uuid null` (upstream `scheduled_jobs.id`), `last_run_at`, `next_run_at`, `created_by`, `created_at` |
| `fos_deliverables` | `id`, `run_id` unique → `fos_agent_runs`, `agent_id`, `title` (≤ 200), `summary` (≤ 2,000), `links jsonb`, `approval_id` → `fos_approvals`, `status` check `pending|approved|rejected`, `decided_at`, `created_at` |

### 184 `fos_agents_broadcast_dispatch` (P5)

| Table | Columns and constraints |
|---|---|
| `fos_broadcasts` | `id`, `message_id` → `fos_messages` (in the team thread), `created_by`, `agent_count int`, `reply_count int`, `created_at` |
| `fos_dispatches` | `id`, `thread_id null`, `message_id null`, `target_kind` check `agent|computer`, `target_id uuid`, `request text` (≤ 4,000), `task_id null`, `run_id null`, `compute_ref text null` (M06 exec or job id), `status` check `accepted|running|done|failed`, `receipt_text`, `receipt_href`, `created_by`, `created_at` |

## 5. API

All under `/api/v1/fos`, behind `RequireWorkspace`. Errors, idempotency and pagination per SPEC §6.3. `Idempotency-Key` is accepted on every POST that creates or spends.

### 5.1 Roles

| Action | member | manager | admin | owner |
|---|---|---|---|---|
| Read agents, roster, runs, activity, team thread | yes | yes | yes | yes |
| Own direct threads, post messages, run an agent (spend gate applies), create own tasks | yes | yes | yes | yes |
| Create and edit agents, grant tools, link skills, seat people, schedules, broadcast | | yes | yes | yes |
| Set `auto_approve` on `write` or `spend` tools, archive agents | | | yes | yes |

`auto_approve` is refused (400 `auto_approve_not_allowed`) for `send` and `destroy` tools, for every role.

### 5.2 Agents

| Route | Body or query | Response | Role | Errors |
|---|---|---|---|---|
| `GET /agents` `core` | `?department=&status=&q=&limit=&cursor=` | `{items: AgentSummary[], next_cursor}` | member | |
| `POST /agents` `core` | `{slug?, name, role, department_id?, tier, reports_to?, charter, instructions, model_role, model_override?, computer_id?, owner_user_id?}` | 201 `Agent` | manager | 400, 409 `slug_taken`, 409 `reports_to_cycle` |
| `GET /agents/:id` `core` | | `Agent` (with `status`, `tools[]`, `skills[]`, `computer`, `last_run`) | member | 404 |
| `PATCH /agents/:id` `core` | any create field, `state` | `Agent` | manager (`archived`: admin) | 409 `builtin_locked` |
| `GET /agents/tools` `core` | | `{items: [{name, module, class, description, args_schema, configured, setup_href?}]}` | member | |
| `PUT /agents/:id/tools` `core` | `{grants: [{tool_name, auto_approve}]}` | `{grants}` | manager | 400 unknown tool, 400 `auto_approve_not_allowed`, 403 |
| `GET /agents/:id/runs` | `?cursor` | `{items: Run[], next_cursor}` | member | |
| `GET /agents/runs/:run_id` | | `Run` with `steps[]` | member | 404 |
| `POST /agents/:id/run` | `{prompt?, task_id?}` | 202 `{run_id, receipt}` | member | 412 `confirm_required`, 409 `budget_exceeded`, 503 `not_configured` |
| `GET /agents/:id/works-with` | `?depth=1..10` | `{items: [{agent, relation}]}` | member | |
| `GET /agents/:id/connected` | | `{tools: [{name, state, setup_href?}], computer?}` | member | |
| `GET /agents/stats` | | `{total, active, open_tasks, schedules, runs_7d}` (null when unknown) | member | |
| `GET/POST/DELETE /agents/people` | `{department_id, user_id, title}` | `{items}` | read member, write manager | 409 duplicate |

`AgentSummary`: `{id, slug, name, role, department_id, tier, status, builtin, skills_count, computer_id, last_run_at, last_run_ok}`.

### 5.3 Threads

| Route | Body or query | Response | Role |
|---|---|---|---|
| `GET /threads` `core` | `?kind=team|direct&agent_id=&context_key=` | `{items: [{id, kind, agent, title, preview, last_role, message_count, last_message_at, memory_enabled}]}` (team first, then newest) | member |
| `POST /threads` `core` | `{kind: 'direct', agent_id, context_key?}` | 200 existing or 201 new `Thread` | member |
| `GET /threads/team` `core` | | the workspace team thread (created on first read) | member |
| `GET /threads/:id/messages` `core` | `?before_seq=&limit=50` | `{items: Message[] (oldest first), next_cursor}` | member |
| `POST /threads/:id/messages` `core` | `{content, screen_context?: {route, title, selected_ids[], summary}, attachments?: [storage_key]}` | 202 `{message, run_id, stream: "/api/v1/fos/threads/:id/stream"}` | member |
| `GET /threads/:id/stream` `core` | SSE, `Last-Event-ID` | events §5.4 | member |
| `POST /threads/:id/runs/:run_id/cancel` `core` | | 200 `Run` | member (author or manager) |
| `POST /threads/:id/messages/:mid/retry` `core` | | 202 `{run_id}` | author |
| `PATCH /threads/:id` | `{memory_enabled?, title?, archived?}` | `Thread` | direct: owner; team: manager |
| `POST /threads/:id/commit` | | 202 `{correlation_id}` or 503 `not_configured` | direct: owner; team: member |
| `POST /threads/attachments` | multipart, ≤ 5 files, ≤ 10 MB each, types png, jpg, webp, gif, pdf, txt, md, csv | `{items: [{storage_key, name, mime, bytes}]}` | member |

Slash commands, parsed by Go from the message text (explicit only, no intent detection):
- `/dispatch @<agent> <request>` or `/dispatch computer:<name> <request>`: §6.6.
- `/broadcast <message>`: manager; §6.5.
- Unknown `/word`: the text is treated as a normal message.

### 5.4 Thread stream events (`x-sse-events`)

| Event | Data |
|---|---|
| `message.created` | `Message` (user, receipt, system) |
| `run.started` | `{run_id, agent_id, routed_to: {agent_id, name, reason}, model}` |
| `token` | `{run_id, message_id, text}` |
| `tool.call` | `{run_id, step, tool, class, args_summary}` |
| `tool.result` | `{run_id, step, tool, status, summary, links[]}` |
| `approval.required` | `{run_id, step, approval: {id, kind, class, payload, estimate_cents|null, statement, expires_at}}` |
| `approval.decided` | `{approval_id, status, reason?}` |
| `receipt` | `{message_id, text, href, dispatch_id}` |
| `message.done` | `Message` (assistant, final) |
| `run.done` | `{run_id, status, steps, usage: {tokens_in, tokens_out, cost_cents|null}}` |
| `run.error` | `{run_id, code, message, ref}` |
| `snapshot` | `{run_id, message_id, text_so_far, steps[]}`: sent first on a reconnect into a live run |

Event ids are `<seq>.<n>` per thread and monotonic. Heartbeat comment every 15 s. Thread state changes also publish to the §6.5 `threads` topic.

### 5.5 Work, review, broadcast, dispatch, activity (P5)

| Route | Body or query | Response | Role |
|---|---|---|---|
| `GET /agents/tasks` | `?agent_id=&status=&owner_kind=` | `{items, next_cursor}` | member |
| `POST /agents/tasks` | `{agent_id?, owner_kind, title, detail?, priority?, horizon?, due_at?}` | 201 `Task` | member (agent tasks: manager) |
| `PATCH /agents/tasks/:id` | any field | `Task` | creator or manager |
| `POST /agents/tasks/:id/run` | | 202 `{run_id, receipt}` | member; 412, 409 as above |
| `GET /agents/schedules` | `?agent_id=` | `{items}` with `next_runs[3]` | member |
| `POST /agents/schedules` | `{agent_id, task_id?, prompt?, cron, timezone}` | 201 `Schedule` | manager; 400 `bad_cron` |
| `PATCH /agents/schedules/:id` | `{cron?, timezone?, enabled?, prompt?}` | `Schedule` | manager |
| `GET /agents/deliverables` | `?status=pending&limit=60` (30-day window) | `{items: [{id, run_id, agent, title, summary, links, approval_id, status, created_at}]}` | member |
| `POST /agents/broadcast` | `{message}` | 202 `{broadcast_id, message_id}` | manager; 412, 409 |
| `GET /agents/broadcasts` | | last 10 with replies | member |
| `POST /agents/dispatch` | `{target: {kind: agent|computer, id}, request, thread_id?}` | 201 `{receipt: {id, text, href, status}}` | member; 400, 404, 412, 409, 502 with the real error, 503 |
| `GET /agents/activity` | `?agent_id=&limit=50&cursor=` | `{items: [{kind: run|message|broadcast|decision, agent_id, at, summary, ok}], next_cursor}` | member |

Deliverable decisions go through the platform routes `POST /approvals/:id/approve|reject` (X13).

### 5.6 Screen context

`GET /threads/context?route=` returns `{model: {provider, model, state}, conductor_state, memory_state}` for the dock header. The summary and quick actions are built client-side by each route (`useScreenContext`) from data it already loaded; M05 owns the hook and the 4,000-char cap.

## 6. Jobs, integrations, env, metering and spend

### 6.1 The agent runtime (`internal/founderos/agents/runtime.go`) `core`

`Runtime.Turn(ctx, TurnRequest{workspace, thread_id, agent_id, trigger, user_message_id, screen_context, parent_run_id?})`:

1. Create `fos_agent_runs` (`running`), emit `run.started`.
2. Build the system prompt, in order: identity (name, role, department, tier, reports-to); charter; instructions; linked skills index `- <slug>: <description>` (≤ 50 skills, ≤ 8,000 chars; bodies load through `skills_load`, M08); tool rules ("tools marked write, spend, send or destroy may stop for approval; never claim an action ran until its result arrives"); screen context wrapped as `<screen_context>` data (≤ 4,000 chars).
3. History: the thread's last messages within 24,000 tokens; tool rows from earlier turns replay as one line each (`tool, status, summary`), never as raw results.
4. Tools: the agent's grants ∩ registry, minus tools whose `Configured()` is false (they show in Connected to as Not set up).
5. `llm.Run` with the model resolved from `model_override` or `model_role`, `max_steps` from the agent (default 8), streaming to the run buffer. The spend gate runs before each model call (§6.9).
6. Each tool call goes through the gate (§7.1). `read` runs inline. A gated call writes the step as `pending_approval`, creates the `fos_approvals` row with the exact args and estimate, emits `approval.required`, returns `{"status":"awaiting_approval","approval_id":…}` to the model, and the turn ends with `waiting_approval` after the model's final text.
7. On approve, the platform executes the call once (in-flight lock, unique `executed_at`), writes the tool row, and starts a `resume` run (`parent_run_id`) that reports the result. On reject, the tool row reads "Rejected: {reason}" and a resume run tells the model. On expiry (72 h), the row reads "Expired".
8. Persist the assistant message (`done`), set `summary` (first 500 chars), `ok`, `last_run_at`. On error: `failed`, an error row with the real message, Retry on the user's message.

**Concurrency.** One active run per `(thread, agent)`; a new message while one runs is queued (`queued`) and starts after. Runs survive the HTTP request (they run on a worker goroutine with a job context carrying the workspace id).

**Persistence.** The user message is stored at receipt (`sent`) so team members see it; a failed run never deletes it. This differs from GladOS (stored only after the reply) because the team thread is shared.

### 6.2 Conductor routing (team thread) `core`

1. Leading `@token` (`^@(\S+)\s*`) matches an active agent by id, slug, or slugified name (`lower, [^a-z0-9]+ to -`). Match: `reason=mention`, the token is stripped.
2. Unknown `@name` falls through, never throws; the reply shows "No agent called @name; the Conductor picked {agent}".
3. Router call (`router` role, 5 s timeout, metered): the roster as `- <slug>: <name>, <department>, <role>. Skills: <≤5 slugs>` (≤ 60 agents; above 60, the top 60 by keyword overlap), plus the screen title; "Reply with only the slug". Parse the first token, strip to `[a-z0-9-]`. Valid: `reason=conductor`.
4. Invalid, empty, or timed out: keyword overlap between the message and each agent's name, role, charter and skill names (tokens over 2 chars, stopwords removed, ties alphabetical). Top score above 0: `reason=keyword`.
5. Else the Conductor answers itself with its own grants: `reason=fallback`.
6. Built-in agents other than the Conductor are routable. Paused and archived agents are not.

Direct threads skip routing (`reason=direct`).

### 6.3 Streaming

One run buffer per live run in memory (and Redis when present, so a second Go process can serve the stream). Tokens are not persisted; the final message is. A reconnect with `Last-Event-ID` inside a live run gets `snapshot` and then live events; after the run ends it gets the persisted messages from that seq.

### 6.4 Chat memory to OE (P5)

- Job `fos-thread-commit`, every 5 min per workspace: threads with `memory_enabled`, idle ≥ 30 min, and ≥ 2 messages after `last_committed_seq`. Also on "Save to brain now" and on archive.
- Body: `{correlation_id: "fos-thread:<thread_id>:<from_seq>-<to_seq>", title, source: "founderos-chat", summary?, messages: [{role, content, at}]}`; receipt rows go as `system`, tool rows as `tool` with the summary only. Over 1,000 messages or 1 MB, split into consecutive segments.
- A retry reuses the same `correlation_id` (OE replays). `idempotency_key_conflict` is logged and the segment is skipped.
- Defaults: team thread on; direct threads on, with the indicator and toggle in the header (owner decides). OE not set up: skipped, `memory_state=not_configured`, never queued as if it worked.

### 6.5 Broadcast (P5)

Posts the message to the team thread, reserves an estimate per target agent with `Spend.Reserve` (412 with the total when over the auto-approve budget), then runs a turn on every active, non-Conductor agent, 4 at a time. Each reply is a message with `reason=broadcast`. Gated tool calls create approvals as usual.

### 6.6 Dispatch and receipts (P5)

- To an agent: creates a task (`owner_kind=agent`) and a `dispatch` run on it; the receipt is "Sent to {agent} as a task", linking to the run in the agent sheet.
- To a computer: goes through the gate as a `spend` action, then calls M06's service interface `Exec(ctx, Actor, computerID, cmd, timeout)` (thin, P2; cloud computers only, `wrong_kind` for Macs, output capped at 1 MB); the receipt is "Running on {computer}", linking to the computer page. Macs take work through M06's worker protocol, not dispatch.
- A receipt is written only when the work was accepted; a refused dispatch returns the real error (502 carries the provider's message) and writes no receipt. Every accepted dispatch has exactly one receipt.

### 6.7 Tasks, schedules, deliverables, activity (P5)

- **Schedules** live in `fos_agent_schedules`; each enabled one is mirrored into one upstream `scheduled_jobs` row (`job_type='fos.agent_schedule'`, `payload={workspace_id, schedule_id}`, `cron_expression`, `timezone`). The handler re-reads the fos row inside `WithWorkspaceTx` and refuses if it's missing, disabled or changed (stale upstream rows never run anything). Disabling deletes the mirror. Cron is validated as 5 fields with `robfig/cron/v3`.
- **Deliverables:** a run that finishes `ok` with a non-empty summary and trigger `task`, `schedule` or `dispatch` creates a `fos_deliverables` row and an approval (`kind=deliverable`, `action_class=write`). Approve marks it accepted; reject needs a reason.
- **Activity:** every state change writes `fos_activity` (§6.11) with topic `agents` or `threads`. `GET /agents/activity` unions runs, assistant and tool messages, broadcast replies and decisions; user turns are excluded.

### 6.8 Env, metering, spend

- Env: none new. Uses `LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `LLM_GATEWAY_URL`, `LLM_GATEWAY_KEY`, `LLM_MODEL_*` (SPEC §11).
- Every model call (turn steps, router) writes `fos_usage_events` (`kind=llm`, `module=agents`, `agent_id`, `user_id`). Tool costs are metered by the owning module.
- `POST /agents/:id/run`, task run, broadcast and computer dispatch call `Spend.Reserve` first; scopes `agent`, `workspace`, `person`.
- Fakes: `llm` stub covers routing, tool loop, approvals and streaming; `oe` fake covers memory commit; `miosa` fake covers computer dispatch.

## 7. Agent tools

### 7.1 The tool registry contract (every module uses it) `core`

```go
// internal/founderos/agents/tools.go
type Tool struct {
    Name        string                // ^[a-z][a-z0-9_]{2,63}$, "<module>_<verb>", unique
    Module      string                // owning module package
    Description string                // shown to the model and in the UI, <= 400 chars
    Class       platform.ActionClass  // read | write | spend | send | destroy
    Args        any                   // Go struct; JSON Schema generated; `x-secret` tags redact
    Estimate    func(ToolCtx, json.RawMessage) (platform.Estimate, error)  // required for spend
    Loss        func(ToolCtx, json.RawMessage) (string, error)             // required for destroy
    Configured  func(ToolCtx) (ok bool, setupHref string)                  // nil = always configured
    Run         func(ToolCtx, json.RawMessage) (ToolResult, error)
}
type ToolCtx struct { Ctx context.Context; WorkspaceID, AgentID, RunID, UserID string; Deps *platform.Deps }
type ToolResult struct { Summary string; Data any; Links []Link; Usage []UsageRef }
func Register(t Tool)   // called from each module's Register(); panics on a contract breach
```

Gate:

| Class | Behaviour |
|---|---|
| `read` | runs inline |
| `write` | runs inline if the agent's grant has `auto_approve`; else approval |
| `spend` | `Estimate`, then `Spend.Reserve`; runs inline if auto-approved and under the auto-approve budget, else approval; `Settle` or `Release` after |
| `send` | always approval |
| `destroy` | always approval, with the `Loss` statement on the card |

- `Run` executes inside `WithWorkspaceTx` for the run's workspace. A tool error becomes a tool row with the real message; the model sees it.
- API actions declare the same classes in the openapi (`x-action-class`), checked by the contract script.

### 7.2 Tools M05 exposes (P5)

| Name | Class | Args |
|---|---|---|
| `agents_list` | read | `{department?, q?}` |
| `agents_get` | read | `{slug}` |
| `agents_delegate` | write | `{slug, request}`: creates a task and a run on another agent; the reply comes back as a `subagent` row |
| `tasks_list` | read | `{agent?, status?}` |
| `tasks_create` | write | `{title, detail?, agent?, priority?, due_at?}` |
| `tasks_update` | write | `{id, status?, detail?}` |
| `schedules_create` | write | `{agent, prompt, cron, timezone}` |
| `dispatch_run` | spend | `{target_kind, target, request}` |
| `activity_recent` | read | `{agent?, limit?<=50}` |

Default grants for a new agent: every `read` tool. The Conductor: every `read` tool plus `agents_delegate`.

## 8. Build items

"Fakes" means the item is fully proven with `FOS_FAKES`. "Live" names the key a live check needs; live checks run only with the key present and `FOS_LIVE_SPEND_OK=1`.

| Id | Item | Done when | Live keys / fakes |
|---|---|---|---|
| M05-B01 `core` | Migrations 180 to 182 with RLS and the private-row policies | `go test ./internal/founderos/agents -run 'TestM05Migrations|TestDirectThreadPrivate|TestPrivateRunSteps'`; tenancy suite covers the tables | fakes |
| M05-B02 `core` | Tool registry, schema generation, gate by class | `TestToolRegistryContract` (every registered tool across modules), `TestToolGateClasses`, `TestAutoApproveRefusedForSendDestroy` | fakes |
| M05-B03 `core` | Agent store and service: CRUD, cycle refusal, derived status, built-in agents (Conductor on workspace create, module built-ins on enable) | `TestAgentReportsToCycleRefused`, `TestDerivedStatus`, `TestBuiltinAgentsCreated`, `TestFreshInstallOnlyBuiltins` | fakes |
| M05-B04 `core` | Runtime turn (§6.1): prompt, history window, tool loop, step rows, metering, failure rows | `TestTurnToolLoop` (stub emits a tool call on its trigger token), `TestTurnMaxSteps`, `TestTurnWritesUsageRow`, `TestScreenContextCapped4000`, `TestFailedRunKeepsUserMessage` | live: `ANTHROPIC_API_KEY` (one turn with one `read` tool) |
| M05-B05 `core` | Approvals in the loop: create, wait, run once on approve, resume; reject and expire rows | `TestToolApprovalRunsOnceAndResumes`, `TestDoubleApproveExecutesOnce`, `TestRejectResumesWithReason`, `TestExpiredApprovalRow` | fakes |
| M05-B06 `core` | Threads: team singleton, direct per user+agent+context, post with idempotency, run buffer, SSE, resume snapshot, cancel, queueing | `TestThreadStreamEventOrder`, `TestStreamResumeSnapshot`, `TestPostMessageIdempotent`, `TestCancelRun`, `TestSecondMessageQueues` | fakes |
| M05-B07 `core` | Conductor routing (§6.2) | `TestRouteMention`, `TestRouteUnknownMentionFallsThrough`, `TestRouteBadPickUsesKeyword`, `TestRouterTimeoutFallsBack`, `TestEveryTeamReplyHasRoutedTo` | live: `ANTHROPIC_API_KEY` (router picks from a 3-agent roster) |
| M05-B08 | Migrations 183, 184 | `TestM05WorkMigrations` plus tenancy suite | fakes |
| M05-B09 | Tasks and schedules on upstream `scheduled_jobs` | `TestScheduleMirrorsScheduledJob`, `TestStaleScheduledJobRefused`, `TestScheduleRunCreatesRun`, `TestBadCron400` | fakes |
| M05-B10 | Deliverables from runs, decisions through approvals | `TestDeliverableFromOkRun`, `TestNoDeliverableForChatRun`, `TestDeliverableRejectNeedsReason` | fakes |
| M05-B11 | Broadcast (§6.5) | `TestBroadcastFansOutToActiveAgents`, `TestBroadcastConcurrency4`, `TestBroadcastRefusedOverCap` | fakes |
| M05-B12 | Dispatch and receipts (§6.6) | `TestDispatchAgentReceipt`, `TestDispatchComputerReceipt` (miosa fake), `TestDispatchFailureNoReceipt`, `TestOneReceiptPerDispatch` | live: `MIOSA_API_KEY` (one exec on a running sandbox) |
| M05-B13 | Chat memory commit (§6.4) | `TestThreadCommitSegment`, `TestCommitRetrySameCorrelation`, `TestCommitSplitsOver1000`, `TestCommitSkippedWhenNotConfigured`, `TestCommitSkippedWhenMemoryOff` | local OE (no key needed, `FOS_FAKES` without `oe`) |
| M05-B14 | Activity union, roster stats, works-with (depth cap 10), connected-to from M10 states | `TestActivityExcludesUserTurns`, `TestWorksWithDepthCap`, `TestConnectedToHonestStates`, `TestStatsNullWhenUnknown` | fakes |
| M05-B15 | M05 agent tools (§7.2), attachments (limits, storage, model content blocks) | `TestAgentsDelegateNeedsApproval`, `TestAttachmentLimits`, registry contract | fakes |
| M05-A01 `core` | openapi: `/agents` core routes, `/threads/**`, `x-sse-events` for the stream, `x-action-class` | `scripts/fos/contract-check` green; `TestM05CoreShapes` | fakes |
| M05-A02 | openapi: §5.5 routes and the rest of §5.2 | contract check green; `TestM05Shapes` | fakes |
| M05-A03 | Role matrix §5.1 | `TestM05RoleMatrix` (each route, each role) | fakes |
| M05-U01 `core` | Chat dock: collapsed `dock`, expanded docked `sheet`, `Cmd J`, snap widths persisted, `useScreenContext`, quick actions, not-configured composer | Playwright `dock.spec.ts`: toggles on 3 routes; request body carries `screen_context.route`; width survives reload; honesty spec shows Not set up with no model | fakes |
| M05-U02 `core` | Thread view on `agent-chat`: streaming, tool rows, approval cards, routed badge, retry, stop | Playwright `chat-stream.spec.ts`: tokens arrive before `run.done`; tool row renders; approve shows the result row and the resumed reply; reject without reason is blocked | fakes |
| M05-U03 `core` | `<AgentThread>` embeddable component for M02 | vitest `AgentThread.test.tsx` (opens by `agentId` + `contextKey`, reuses the thread) | fakes |
| M05-U04 | `/chat` page: rail, search, New chat, memory toggle, 390 px | Playwright `chats.spec.ts` | fakes |
| M05-U05 | `/agents` roster with tabs, filters, stat tiles, people | Playwright `agents-roster.spec.ts`; empty fresh-install state in route smoke | fakes |
| M05-U06 | Agent sheet (6 tabs, Back stack, edit forms) | Playwright `agent-sheet.spec.ts`: Works with pushes 3 levels, Back pops; tool auto-approve switch hidden for send and destroy | fakes |
| M05-U07 | Review, Tasks, Schedules, Activity tabs; broadcast dialog; receipts | Playwright `agents-work.spec.ts`: reject requires a reason; cron preview shows 3 times; dispatch shows one receipt | fakes |
| M05-U08 | W5 parts in chat: `sources`, `inline-citation`, `subagent`, `model-selector`, `context` | vitest snapshot per part; Playwright: a `brain_search` tool reply renders citation chips | fakes |

Screens whose library items are missing at build time follow SPEC §0 (hooks, routes and tests built, no custom UI, blocker logged).

## 9. Tests

- **Go:** every test named in §8, plus the tenancy suite and contract check. Stub provider scenarios: `tool_call:<name>` trigger token, `slow` (tokens every 200 ms), `error`, `not_configured`.
- **Web:** vitest for `useScreenContext` (cap, truncation marker), stream reducer (event order, snapshot merge), thread list ordering. Playwright specs in §8.
- **Honesty:** with the model provider `not_set_up`, the dock, `/chat` and the agent sheet show "Not set up" plus a Set up link, and no assistant message renders. A fake model never shows as live; the shell shows `Fakes on`.
- **Smoke:** `/chat` and `/agents` render empty on a fresh install with only built-in agents listed.

## 10. Out of scope

- External runtimes (Claude Code, Codex, Hermes, OSA) and upstream `workspace_agents`, the legacy agent framework and Sorx.
- More than one direct thread per agent per user, except module threads with a `context_key`.
- Voice input, read-aloud, message editing and reactions.
- Intent detection for dispatch (slash commands only).
- Agents creating computers, members or keys without approval.
- Paperclip, Superset and any permission-bypass flag.
- Hard delete of agents (archive only).

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| 1 | Do direct threads commit to the shared brain by default? | Yes, with a visible indicator and a per-thread toggle the owner controls |
| 2 | Router roster cap | 60 agents, prefiltered by keyword overlap above that |
| 3 | Failover model per agent (GladOS) | `model_override`, limited to models in the price table |
| 4 | Who sees runs from a private direct thread? | Only the thread owner (`visibility_user_id`); the run counts toward the agent's stats for everyone |
| 5 | Agent avatars | Initials in `avatar`; image upload later |
| 6 | Auto-approve budget for `spend` tools | The agent's `fos_budgets` soft limit (M11); with no budget, every spend call asks |
