# M09 Blueprint

Version 1, 2026-11-22. Phase P9, library wave W6. Depends on: the shared graph engine (SPEC §7.4), M05 (agents, Conductor), M06 (computers registry), M08 (skills registry), M10 (connection states), M12 (departments, members), the §6.9 llm layer.

Binding: SPEC §6, §7.4, §8 template, §9 P9. Where this file and `SPEC.md` disagree, `SPEC.md` wins.

---

## 1. Purpose and done

The system drawn from itself: machines, then groups, then things. The Blueprint is compiled on request from the live registries, so it cannot drift from what runs. GladOS's compiler (research/03 §8) is replaced by the Go graph service with `view=blueprint`; its hand-listed infrastructure layer is replaced by the M06 computers registry and FounderOS's own service registry; its skills drift bug is fixed by reading the M08 registry.

**Done means:**
- `GET /api/v1/fos/graph?view=blueprint` returns every registered agent, department, person, skill, connector, model, computer, store and daemon, each exactly once, with real status.
- A completeness test fails when any registry row is missing from the graph, and an edge validation pass fails on any dangling edge, duplicate id or disallowed edge kind.
- No node is hand-listed: on a fresh install the graph holds only the workspace, this install's machine, and the stores and daemons that actually started.
- `/blueprint` renders the hierarchy view with three disclosure levels, focus mode, search, legend filters, the inspector and the Ask bar, all from library chrome over the §7.4 engine.
- The Ask bar answers through one Go model call grounded only in the selected scope; with no model provider it shows Not set up with a Set up link. No local `claude` binary is used.

---

## 2. Sources

| Source | Use |
|---|---|
| `research/03-glados-modules.md` §8 | Node and edge kinds, sources per kind, hierarchy view, interactions, Ask bar, the hand-listed layer, the skills drift bug |
| GladOS `lib/blueprint/{compile,graph,hierarchy,hierarchy-layout}.ts`, `components/blueprint/*`, `app/api/blueprint/ask/route.ts` | `validateGraph`, `describeScope` (60 inside, 60 relations), the Ask system prompt and 90-word cap, the disclosure levels, suggested questions (behaviour only) |
| SPEC §7.4 | Graph contract `{nodes, edges, meta}`, node and edge kinds, cache, performance budget, glass on chrome only |
| Glass library `SPEC.md` v2.3 §11.0, §18 | Item names and waves |

---

## 3. Screens

### 3.1 Route

`/blueprint` (sidebar: System > Blueprint). A full-height canvas inside the shell. URL params: `level` (1, 2, 3; default 2), `focus=<node or group id>`, `q=<search>`, `hide=<kind,kind>`, `inspector=0|1`.

### 3.2 Library items used

| Wave | Items |
|---|---|
| W1 | `button` `card` |
| W2 | `page` `breadcrumb` `toggle-group` `input-group` `kbd` `tooltip` `badge` `item` `collapsible` `scroll-area` `empty` `skeleton` `spinner` `error-line` `typography` `table` `popover` `alert` `separator` |
| W3 | `chip` `ask` `suggestion` `message` `hover-card` |
| W4 | `button-group` |
| W6 | `blob` |

Node glyphs, container frames, group boxes and edges are module code on the §7.4 SVG renderer, drawn crisp with token colours read per ground. Glass goes only on the chrome below.

### 3.3 Regions

| Region | Content | Items |
|---|---|---|
| Header | "Blueprint"; subline "{N} components, {A} agents, {D} daemons, {M} machines, compiled {rel time}" plus "{p} problems" when any | `page` `typography` `badge` |
| Levels | Overview / Systems / Everything | `toggle-group` |
| Search | filters live as you type; results (at most 16) with their path; `/` focuses (`Cmd K` stays global search, M07) | `input-group` `kbd` `popover` `item` |
| Camera | fit all (`f`), fit top (`t`), zoom in and out (`+`, `-`), recompile | `button-group` `tooltip` `button` |
| Legend | one chip per kind with its count; click hides or shows the kind and its edges; status chips filter by status | `chip` `badge` |
| Path | the focused item's chain, each step clickable | `breadcrumb` |
| Canvas | containers (machines and the workspace), groups, things, edges | engine (§7.4) |
| Hover | name, kind, status, one fact | `hover-card` |
| Inspector (`i` toggles) | name, kind, status and its reason, health blob for stores and daemons, facts, relations grouped by edge kind (click-through), source registry with a link to the owning page, "Trace to the top", problems on this item | `card` `scroll-area` `badge` `blob` `item` `collapsible` `button` `error-line` |
| Ask bar | question box docked at the bottom; suggested questions for the selected scope's kind; the answer with its scope and model; recent asks | `ask` `suggestion` `message` `spinner` `popover` `item` |
| Screen-reader table | every visible node: name, kind, status, group, machine | `table` (visually hidden) |

Owning pages for the inspector link: agent `/agents?agent=<id>`, skill `/skills/<slug>`, connector `/connections#<slug>`, computer `/compute/<id>`, model `/settings#models`, department `/agents?dept=<id>`, person `/settings#members`, store and daemon `/usage` health section (or none when that module has no page for it).

### 3.4 Interactions

| Interaction | Behaviour |
|---|---|
| Disclosure | level 1: containers with top groups collapsed; level 2: groups at level 2 or less expanded; level 3: everything. Clicking a group toggles it. Levels change by animated layout (reduced motion: instant) |
| Focus mode | click a node or group: it and its direct relations keep full ink, related edges light in their kind's token colour, everything else dims to 15 % opacity (dim, never blur, per §7.4). Esc or a click on empty canvas clears. `?focus=` keeps it across reload |
| Search | names, sublines and facts; non-matches dim live; Enter flies the camera to the first hit and focuses it; Esc clears |
| Legend filters | hidden kinds leave the layout; counts stay visible on the chips |
| Trace to the top | from a focused thing, highlight its chain to the workspace (thing, group, container, workspace), drawn along the path once (reduced motion: static highlight) |
| Camera | wheel or pinch zoom, drag pan, double-click resets; fly-to on search and breadcrumb clicks |
| Keyboard | Tab moves through the screen-reader table; Enter focuses that node on the canvas; `i` inspector, `/` search, `f`, `t`, `+`, `-` camera, Esc clears |

Screen context (SPEC §7.5): level, focused id and its `describeScope` text, hidden kinds, problem count.

### 3.5 States

| State | When | Shows |
|---|---|---|
| `loading` | first compile | canvas skeleton with header and legend shapes |
| `empty` | fresh install (only the workspace, this install and its services) | the canvas plus an `empty` card: "Your agents, skills and computers appear here as you add them." with links to Agents, Skills, Compute |
| `partial` | a registry failed to read | that group shows "Source unavailable: {error}" in place of its things; subline gains "compiled with {k} source failing" |
| `problems` | validation found problems | subline badge; the inspector lists them on each affected item; problems never stop the render |
| `error` | the compile itself failed | `error-line` with the real error and Retry |
| `ask_not_configured` | no model provider (SPEC Q4) | Ask bar disabled: "Ask needs a model key." with a Set up link to `/connections#llm` |
| `ask_error` | provider or budget refusal | the refusal sentence in the answer slot (`budget_exceeded`, provider message) |
| `dense` | over 400 drawn elements | dense layer moves to canvas (§7.4); interactions unchanged |
| `ready` | | |

---

## 4. Data (migration 209, RLS per SPEC §6.2)

`209_fos_blueprint.sql`:

| Table | Columns and constraints |
|---|---|
| `fos_blueprint_prefs` | workspace_id, user_id, level smallint default 2 check (level between 1 and 3), hidden_kinds text[] default '{}', inspector_open bool default true, updated_at; PK (workspace_id, user_id) |
| `fos_blueprint_asks` | id uuid, workspace_id, user_id, question text check (char_length between 3 and 600), scope_id text null, scope_label text, answer text, model text, usage_event_id null references `fos_usage_events`, created_at; index (workspace_id, user_id, created_at desc) |

The graph itself is never stored. It is compiled per workspace, cached in memory (and Redis when present) and invalidated by the §6.5 topics `agents`, `skills`, `compute`, `brain`, plus `connections` for this view; the cache entry also expires after 60 s so health states stay current.

---

## 5. API

### 5.1 The compiled graph

`GET /api/v1/fos/graph?view=blueprint` (member, read), built by this module inside the shared graph service:

- **Node** `{id, kind, label, status, data}` with `id` = `<kind>:<registry id>`. Kinds used: `core`, `department`, `agent`, `person`, `skill`, `connector`, `model`, `computer`, `store`, `daemon` (no new kinds; `task`, `tool`, `knowledge_*` are not drawn here). `data` holds `group_id`, `sub` (one line), `facts` (key to string; never a secret, key value or last4), `source` (registry name), `href`, `status_reason`.
- **Edge** `{source, target, kind}`.
- **`meta`** `{compiled_at, counts: {<kind>: n}, containers: [{id, label, kind: workspace | machine | cloud, node_id?, order}], groups: [{id, label, container_id, level, kind_filter}], problems: [{code, message, node_id?, edge?}], sources: [{registry, state: ok | unavailable, rows, error?}], oe}`. Containers and groups live in `meta`, so the §7.4 node and edge contract is unchanged.

**Status values** for Blueprint nodes: `live`, `configured`, `error`, `not_set_up`, `off`. Labels: Live, Configured (present, not yet proven), Error, Not set up, Off. Connector `configured` is labelled Key saved (SPEC §6.7) and skill `configured` is labelled Draft. Every status carries `status_reason`. Rows a registry marks archived or gone are not drawn and are not counted by the completeness test.

### 5.2 Module routes `/api/v1/fos/blueprint/**`

| Method and path | Role | Class | Body or query | Returns | Errors |
|---|---|---|---|---|---|
| GET `/blueprint/summary` | member | read | | `{components, agents, daemons, machines, problems, compiled_at}` | |
| GET `/blueprint/nodes/:id` | member | read | node or group id | `{node, path[], relations: {<edge kind>: [{dir, other_id, label, status}]}, scope_text, href, problems}` | 404 |
| POST `/blueprint/recompile` | manager | read | | 202; drops the cache entry | |
| POST `/blueprint/ask` | member | spend | `{question (3 to 600 chars), selected?: id}` + `Idempotency-Key` | `{text, scope, model, ask_id}` | 400 short question; 409 `budget_exceeded`; 502 provider failed (real message); 503 `not_configured` with `setup` |
| GET `/blueprint/asks` | member | read | `limit, cursor` | own asks, newest first | |
| GET `/blueprint/prefs` | member | read | | prefs | |
| PUT `/blueprint/prefs` | member | write | `{level?, hidden_kinds?, inspector_open?}` | prefs | 400 |

Ask is a `spend` action under the auto-approve budget: it passes the spend gate (§6.12) and needs no approval card unless the workspace budget says so. No SSE stream of its own: the web app refetches the graph when the §6.5 topics above fire. Each ask writes one `fos_activity` row (topic `activity`, type `blueprint.ask`).

---

## 6. Jobs, integrations, env, metering and spend

### 6.1 Contributors (where each kind comes from)

The compiler calls one `blueprint.Contributor` per registry, in parallel with a 1.5 s timeout each. Each contributor is implemented in the owning module's package against its own service (never a copied table read), so the Blueprint reads exactly what the module's own pages read.

| Registry | Owner | Node kind | Status mapping | Edges it adds |
|---|---|---|---|---|
| Workspace | platform | `core` (one node, the workspace name) | live | `pillar` core to each department; `pillar` core to the Conductor agent |
| Departments | `fos_departments` (§7.1) | `department` | live | |
| Agents | M05 agents service, `fos_agents` (includes Conductor, `builtin_key=conductor`, and module built-ins) | `agent` | M05 derived status: `running` or `idle` to live; `needs_setup` to not_set_up; `error` to error; `paused` to off; `archived` not drawn | `member_of` agent to department; `reports_to` agent to parent agent; `uses_skill` (M08 links); `uses` agent to connector (connectors required by the agent's tools); `uses` agent to model (resolved from `model_role` and `model_override`); `runs_on` agent to computer (M06 assignments with `assigned_kind = agent`, plus `fos_agents.computer_id`) |
| People | workspace members (upstream `workspace_members`) | `person` | active member to live; pending invites are not drawn | `member_of` person to department when M12 records one |
| Skills | M08 skills service (`fos_skills`, `fos_agent_skills`), the same call `view=skills` uses | `skill` | `live` to live; `draft` to configured; `archived` not drawn | |
| Connectors | M10 connection states, `service` and `oauth` entries only (catalogue-only entries carry no state and are not drawn) | `connector` | live, key_saved to configured, error, not_set_up | |
| Models | §6.9 role config plus M05 per-agent overrides; provider key state from M10 | `model` (one per distinct model id; `facts.roles` lists `agent`, `router`, `deep`, `cheap`) | provider live to live; key saved to configured; missing to not_set_up; stub provider to configured with reason "stub provider" | |
| Computers | M06 `fos_computers` (MIOSA computers and sandboxes, own machines, `role = studio_worker` machines) | `computer` (each is a machine container) | `running` to live; `making`, `starting`, `waiting` to configured; `stopping`, `asleep`, `stopped` to off; `offline`, `error` to error; `gone` not drawn | |
| Services | `platform.Services` (new, §6.2) | `computer` for this install's host; `store`; `daemon` | health check result (§6.2) | `runs_on` store and daemon to their machine; `reads` daemon to store; `delivers_to` daemon to store (writes); `uses` daemon to connector |

### 6.2 `platform.Services` (replaces GladOS's hand-listed stores, daemons and hosts)

A registry in `internal/founderos/platform/services.go`. Components register themselves when they start; nothing registers a component that did not start.

| Registered by | Kind | Health | Relations declared at registration |
|---|---|---|---|
| bootstrap, for this host (`os.Hostname()`) | install machine | live while the API answers | |
| Postgres pool | store "BusinessOS database" | ping under 1 s | |
| Redis client, only when connected | store "Redis" | ping | |
| `oe` client | store "OptimalEngine" | OE health; state model live, snapshot, down | |
| `cintel` client (from P7) | store "Content Lab service" | `GET /api/v1/health/details` | |
| `storage` | store "Media storage" (local dir or S3) | `Stat` of a probe key | |
| upstream job worker | one daemon per registered job type (`JobWorker.RegisterHandler` list) | last run ok within 2 x its interval to live; last run failed to error; registered, never run to configured; disabled to off | reads and writes declared by each FounderOS job (for example `fos-lab-usage-sync` reads Content Lab service, delivers to BusinessOS database) |
| FounderOS workers started in bootstrap (event hub, worker protocol server, schedulers) | daemon | heartbeat age | as declared |

Health checks run in parallel, each cached 30 s, each with a 1.5 s timeout; a timeout is `error` with "No answer in 1.5 s". Stores outside this machine (S3, MIOSA API) sit in the cloud container.

### 6.3 Hierarchy (machines, then groups, then things)

| Container (order) | Groups (level) | Things |
|---|---|---|
| Workspace (the `core` node) | People (3); one group per department (2) under Departments (1); Unassigned agents (2); Skills by M08 `domain`, then `group_name` (2) under Skills (1) | people, agents, skills |
| This install (machine) | Stores (1), Daemons (1) | stores, daemons |
| Each M06 computer (machine), by name | Daemons (1) when any run there | daemons; agents appear once, in their department, with `runs_on` edges to the machine |
| Cloud | Connectors (1), Models (1), cloud stores (1) | connectors, models, S3, MIOSA |

### 6.4 Validation

`validate(graph)` (port of GladOS `validateGraph` plus a kind table) returns problems and never throws:
- every edge endpoint exists; node ids are unique; no self edges; duplicate edges collapse to one;
- each edge kind joins only these kinds:

| Edge | From | To |
|---|---|---|
| `pillar` | core | department, agent (Conductor) |
| `member_of` | agent, person | department |
| `reports_to` | agent | agent, person |
| `uses_skill` | agent | skill |
| `uses` | agent, daemon | connector, model, store |
| `runs_on` | agent, daemon, store | computer |
| `reads` | agent, daemon | store |
| `delivers_to` | agent, daemon | store, person |

### 6.5 Ask (grounded, Go model call)

1. Compile (cache), then `describeScope(selected)` (port): with no selection, `{scope: "the whole system", containers: [{name, what, holds: ["Group (n)" or names]}]}`; with a selection, `{scope, path, item: {name, kind, status, what, facts}, inside: [at most 60 things], relations: [at most 60 lines "→ uses: Attio (Connector, Live)"]}`.
2. `llm.Run` with role `agent`, `max_steps` 1, no tools, max 300 output tokens. System prompt (ported): answer only from CONTEXT, which was compiled from the running system a moment ago; if the context does not say, say so plainly; never invent numbers, files, keys or status; direct and short, 90 words at most unless asked for a list; plain text only; name components by their names.
3. Strip markdown from the answer, store `fos_blueprint_asks`, return. The usage row comes from the llm layer (`module = blueprint`).

Suggested questions per scope kind (ported, `{n}` = scope name):

| Scope | Suggestions |
|---|---|
| whole system | What is not wired yet? / Which agents actually run, and on what? / Where does the OS depend on one thing? |
| agent | What does {n} do, and is it wired? / Which connectors and models does {n} depend on? / Why is {n} marked the way it is? |
| daemon | What breaks if {n} stops? / What does {n} read and write? |
| skill | Which agents load {n}? / What would improve {n}? |
| connector | Is {n} configured here? / Which agents use {n}? / What would it take to make {n} live? |
| model | What routes to {n}? / Is {n} the only path, or is there a fallback? |
| store | Who reads and writes {n}? |
| department | Which agents in {n} actually run? / What is missing in {n}? |
| machine | Summarise what runs on {n}. / What is the biggest risk on {n}? |
| person | What does {n} own? / Which agents work beside {n}? |
| group | Summarise {n} in three lines. / What in {n} is not configured? |
| other | What is {n} and what is it connected to? / What is wrong with {n}? |

### 6.6 Env, metering, spend

No new env vars. Ask uses the §6.9 provider config. Metering and the spend gate come from the llm layer. `FOS_FAKES=llm` answers Ask with the stub provider (deterministic text naming the scope).

---

## 7. Agent tools

| Tool | Class | Args | Returns |
|---|---|---|---|
| `blueprint_scope` | read | `{id?}` | the `describeScope` context for an id or the whole system (no model call) |
| `blueprint_find` | read | `{q, kind?}` | at most 16 hits with path |
| `blueprint_problems` | read | `{}` | current validation problems and unavailable sources |

Agents do not call Ask: they reason over `blueprint_scope` themselves.

---

## 8. Build items

All items run on fakes (`none`); none needs a live key except the Ask live check.

| Id | Item | Keys | Done when |
|---|---|---|---|
| M09-B01 | `platform.Services`: registry, health runner, registration in bootstrap and in the `oe`, `cintel`, `storage`, Postgres, Redis and job-worker start paths | none | `TestServicesOnlyStarted` (a worker not started is absent); `TestServiceHealthTimeout` (1.5 s gives error) |
| M09-B02 | `blueprint.Contributor` interface and the nine contributors of §6.1, each in its owning package | none | `TestContributorsComplete` with fake registries (2 departments, 5 agents including Conductor, 3 people, 6 skills, 4 connectors, 2 models, 2 computers, the test process's services): every row appears exactly once as `<kind>:<id>` and counts per kind match |
| M09-B03 | Compiler for `view=blueprint`: parallel contributors, status mapping, edges, meta (containers, groups, sources), cache and invalidation | none | `TestCompileBlueprint`; `TestPartialSource` (one contributor errors: its source is `unavailable`, the rest compile); `TestCacheInvalidation` on topics `agents`, `skills`, `compute`, `brain`, `connections` |
| M09-B04 | Validation (§6.4) | none | `TestValidateGraph`: dangling edge, duplicate id, self edge and `runs_on` to a skill each give one problem; the fixture graph gives none |
| M09-B05 | Guards against drift: no hand-listed nodes; one skills source; every registry contributes | none | `TestFreshInstallGraph` (empty registries: only core, install machine and started services); `TestNoNodeLiterals` (Go AST check: no `graph.Node` literal with a constant `Label` in `internal/founderos/blueprint`); `TestSkillsSameSourceAsSkillsTree` (create and delete a skill through M08: present and absent in both views with the same id); `TestEveryRegistryContributes` (contributor names equal the §6.1 list) |
| M09-B06 | Hierarchy and `describeScope` (§6.3, §6.5) | none | `TestHierarchyContainers` (order: workspace, this install, computers by name, cloud); `TestDescribeScopeCaps` (61 relations give 60); `TestScopeHasNoSecrets` |
| M09-B07 | Migration 209, prefs and ask history | none | migration test; tenancy suite covers both tables |
| M09-B08 | Ask: route, spend gate, llm call, storage | none (stub); live: `ANTHROPIC_API_KEY` (LB-1) | `TestAskGrounded` (stub sees only the scope context); `TestAskNotConfigured` (503 with setup href); `TestAskBudgetExceeded` (409, no llm call) |
| M09-B09 | Node detail endpoint for the inspector | none | `TestNodeDetail` (relations grouped by edge kind; href per kind) |
| M09-B10 | Agent tools | none | `TestBlueprintToolsRead` |
| M09-A01 | `openapi.yaml`: `view=blueprint` meta schema and `/fos/blueprint/**` | none | `scripts/fos/contract-check` green; `npm run api:gen` clean |
| M09-U01 | `layoutBlueprintHierarchy` pure function in `web/src/graph/` | none | vitest: deterministic for the same input; no box overlaps; container order; adding one node moves no other group |
| M09-U02 | Canvas, levels, focus mode, search, legend filters, camera, trace to the top, keyboard | none | `web/tests/blueprint/canvas.spec.ts`: level 1 to 3 counts; focus dims unrelated nodes and keeps relations; `/` search flies to the hit; hiding a kind removes its edges |
| M09-U03 | Inspector | none | `blueprint/inspector.spec.ts`: `i` toggles; relation click refocuses; owning-page link per kind |
| M09-U04 | Ask bar | none | `blueprint/ask.spec.ts`: suggestions change with the scope kind; stub answer shows scope and model; no provider shows Not set up with Set up link |
| M09-U05 | States, screen-reader table, honesty | none | `blueprint/states.spec.ts` (empty, partial, problems, error); `web/tests/honesty.spec.ts` covers `/blueprint` (a `not_set_up` connector renders Not set up, never Live) |
| M09-U06 | Performance | none | X31 Playwright trace on a 300-node fixture: at rest at least 100 fps, hover sweep at least 50 fps, no long task over 50 ms on open and close; dense layer switches to canvas above 400 elements |

If a dependency module is blocked at P9, its contributor returns `unavailable` with the blocker's reason, the group shows "Source unavailable", and the item is tested on its fake registry.

---

## 9. Tests

- **Go:** every `Test*` in §8; the tenancy suite over `/fos/blueprint/**` and `graph?view=blueprint` (a member of A never sees a B node; asks history is per user); the contract check.
- **Web:** vitest for the layout function, the search matcher and the focus-set builder (pure); Playwright specs of §8 U items on fakes; route smoke for `/blueprint` with each `level`; API smoke for every GET.
- **Live check (logged, never gates):** LB-1, one Ask on the whole system with a real provider; the answer names only components present in the context.

---

## 10. Out of scope

- Editing the system from the Blueprint (no add, wire or delete actions on the canvas).
- GladOS surface nodes (one per nav item) and router diamonds: FounderOS has no surface or router node kind; Conductor routing is shown as the Conductor agent.
- Agent tools and tasks as drawn nodes (tools show as inspector facts).
- Saved layouts or manual node positions; history or diffs of past compiles.
- A local `claude` binary for Ask.

---

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | §7.4 has no `writes` edge | writes are drawn as `delivers_to` from the writer to the store; reads as `reads` |
| Q2 | §7.4 has no container or group kinds | containers and groups travel in `meta`; machines are `computer` nodes, the workspace is the `core` node, Cloud has no node |
| Q3 | Search shortcut | `/` on the canvas; `Cmd K` stays M07 global search |
| Q4 | Focus mode blur | dim to 15 % opacity instead of blur, because §7.4 keeps glyphs crisp |
| Q5 | Extra invalidation topic | `connections` also invalidates this view (status of connectors and models) |
| Q6 | Ask model role | `agent` (`claude-sonnet-5-5`); `cheap` would save little at one call per question and answers worse |
