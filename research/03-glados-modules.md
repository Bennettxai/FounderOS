# 03. GladOS modules (reference for FounderOS 2.0 specs)

Source: `glados-private` shallow clone (Next.js 16, React 19, SQLite via better-sqlite3, zod). Read only, rg/sed/cat, nothing run.
Path shorthand: `gp:` = glados-private root. Tags: **[V]** VERIFIED (read in the file cited), **[I]** INFERRED (reasoned from code or docs, not proven).
Specs that exist per page: `gp:docs/projects/founderos-ui/pages/*.md`, `gp:docs/projects/glados-ui/specs/0*.md`, `gp:docs/projects/content-lab/v2/spec/*.md`.

## 0. Cross-cutting facts that change how to read everything below

- **One DB, three UI trees.** Every page forks on `treeFor(appearance, route)` into Classic, GladOS (G kit, glass) and sometimes Legacy trees, all fed by the same server fetch. [V] `gp:app/agents/page.tsx`, `gp:app/blueprint/page.tsx`, `gp:app/usage/page.tsx`. FounderOS 2.0 needs one tree only (glass), so ignore the Classic/Legacy markup in every spec.
- **Server components read the DB directly.** There is no client API layer for most pages; the `app/api/*` routes exist for mutations and polling. [V]
- **Two GladOS data stores for the same concept.** Skills live on disk (`~/.claude/skills`) AND in a `skills` SQLite table (fallback). Agents live in a code registry (`lib/agents/real.ts`) AND a DB mirror (`agents` table). [V] sections 5 and 6.
- **A fresh install is blank by design**; only departments and the agent roster are seeded. [V] `gp:lib/seed.ts`.
- **Module toggles.** Settings -> Modules switches sidebar items off per install; core (`/`, `/setup`) cannot be switched off. Default OFF on a fresh install: `/clients /trading /lead-magnets /chats /knowledge /drift /editor /footage`. [V] `gp:lib/modules.ts` lines 12-20. So Chats and Lead Magnets are shipped-but-hidden in GladOS, which is a signal of how much Brody values them.
- **GladOS "Conductor" is named "Wizard" in the UI.** The `conductor` agent id carries display name Wizard. [V] `gp:lib/agents/real.ts:131`, `gp:lib/chats.ts` (`WIZARD_ID = 'conductor'`).

## 1. Sidebar and navigation structure [V `gp:lib/nav.ts`, `gp:lib/sidebar.ts`]

`NAV_GROUPS` is the single source of truth; sidebar, command palette (Cmd K), digit shortcuts and the Blueprint's surface nodes all read it.

| Group | Items (label -> route) |
|---|---|
| Command (no heading) | Home `/`, Wizard `/wizard`, Comms `/inbox` |
| Revenue | Funnel `/funnel`, Brand Deals `/brand-deals`, Clients `/clients`, Finances `/finances`, Trading `/trading` |
| Content | Content Calendar `/content-calendar`, Media Tracker `/media-tracker`, Social `/social`, Content Lab `/lab`, Creative Engine `/creative-engine` (alias `/ad-engine`) |
| Growth | AdPilot `/adpilot`, Analytics `/analytics`, Lead Magnets `/lead-magnets` |
| Workforce | Agents `/agents` (also highlights `/org`), Chats `/chats`, Tasks `/tasks`, Workflows `/workflows`, Skills `/skills`, Compute `/compute` |
| Knowledge | G-Brain `/brain`, Brain Files `/database`, Knowledge Visualizer `/knowledge`, Drift `/drift` |
| System | Settings `/setup`, Connections `/integrations`, Usage `/usage`, Blueprint `/blueprint`, Roadmap `/roadmap` |

- `/org` ("Org Chart") is palette-only (`NAV_EXTRA`) and folds under Agents. `/users` is not in the sidebar at all; it is reached from Settings and is operator-only. [V]
- Optional modules (`lib/modules/registry.ts`) can append items to a group or replace ("absorb") a core item. Studio, Footage and Editor come this way. [V `gp:lib/nav.ts` `standIn`, `ABSORBED`; [I] that Studio is one of them, the manifest was not read]
- Digit keys 1-9 jump to the first nine visible items (minus AdPilot and panel launchers); Cmd K searches label + group + keywords. [V]
- Sidebar width model: one stored width, rail 64, labelled min 184, default 232, max 320, snap points 64/232/320 with 12px magnet radius; auto-rail below 768px viewport, capped at 232 below 1100px, rail if content would be under 560px. localStorage key `glados-sidebar`. Workspace routes (`/workflows /wizard /blueprint /inbox`) drop the topbar and become full-height canvases. [V `gp:lib/sidebar.ts`]
- Wizard dock: a right-hand panel on every page that knows the current screen (`/api/conductor/context`, `gp:lib/screen-context.ts`, `gp:lib/conductor-context.ts`). [V file names, [I] behaviour by analogy with Bennett's `ConductorPanel`]

**FounderOS 2.0 delta:** ARCHITECTURE section 5 has 12 modules; GladOS has about 35 routes. Not carried over by the architecture: Wizard (replaced by team chat), Comms/Inbox, Brand Deals, Clients, Finances, Trading, Social, Media Tracker, AdPilot, Analytics, Tasks, Workflows, Roadmap, Drift, Brain Files. Confirm that is intended, in particular **Tasks** (feeds Home "Needs you") and **Comms** (feeds Home "Inbound").

## 2. Honesty rules [V]

**House rule (CLAUDE.md + AGENTS.md):** "Honest or absent. No placeholder metrics, fake 'connected' states, or demo text dressed as real data. An unconfigured integration shows a *Not configured* badge and a *Set up* link." Also: never commit secrets (keys read through `gp:lib/creds.ts`), no emojis, every colour a token, fresh install blank.

- **`SetupLink`** (`gp:components/SetupLink.tsx`): the one affordance for anything unconfigured. Small accent-outline button "Set up >" routing to a fix; the raw diagnostic ("set INBOX_1_HOST") is moved into the hover `title`. Props: `href` (default `/integrations`), `hint`, `label`.
- **`setupHrefFor(connectorId)`** (`gp:lib/integrations-catalog.ts:195`): finds the catalogue entry by `connectorId` or `slug` and returns `/integrations#<slug>`; unknown ids return `/integrations`. Connection cards carry `id={entry.slug}` anchors with `scroll-mt-24`.
- **`tests/setup-links.test.ts`** is a source-grep contract test, not a render test. It asserts: (a) `setupHrefFor` deep links (`whatsapp`, `email -> #gmail`, `slack`, `attio`, `zernio`; unknown -> board); (b) `ConnectionCard` has the anchor; (c) for each surface (inbox triage, analytics pending metrics, finances processors, social publish, clients, lead magnets, brand deals, funnel source chips, brain doctor, Home hero and empty states) the file text contains `SetupLink` / `setupHrefFor(...)` and a "Not configured" string. FounderOS 2.0 should keep the intent (every unconfigured state has a Set up link) but test it by rendering with a mocked "unconfigured" connection, not by grepping source.
- **Connector state model** (`gp:lib/connectors/types.ts`): `state: connected | not_configured | error`, plus per-capability states. Wording is centralised in `capabilityStatus()`: **Live**, **Key saved** (credentials present but never verified against the service; `unverified: true`), **Error**, **Not set up**. This matters: "connected" is never claimed on a key being present alone.
- **Honest degradations seen in code:** Usage shows "Not reported", never 0, for a plan no machine reported; lead-magnet captures show "Not tracked" not 0; Funnel channel card is `not_configured` without a Trakyo key; chat composer is disabled with "Agent chat needs a model key." when `AI_GATEWAY_API_KEY` is absent; `?sample=1` previews a badged sample set and is never written to the store. [V pages specs `chats.md`, `usage.md`, `lead-magnets.md`, `gp:app/funnel/page.tsx`]
- **Unverified daemons** on the Blueprint are `configured`, never `live`, because the compiler cannot reach the host to prove them. [V `gp:lib/blueprint/compile.ts` DAEMONS]

## 3. Appearance and grounds [V `gp:lib/appearance.ts`, `gp:components/GroundPicker.tsx`, `gp:docs/projects/glados-ui/GLASS-SPEC.md`]

Four axes: **style** (`glass | glados | legacy | classic`), **accent** (`ice | lime | ember | mint`), **ground** (`white | grey | black | dots`, plus `auto` = "System") and for Legacy a skin. Stored in a cookie `glados-appearance` = `<ui>.<accent|skin>.<ground>` (1 year, not HttpOnly) with localStorage mirrors (`glados-ui`, `glados-accent`, `glados-mode`). An inline `APPEARANCE_INIT_SCRIPT` sets `<html data-ui data-accent data-ground data-mode>` before first paint; `OBSERVED_ATTRIBUTES` lets canvas code recolour on change.

- Ground meanings: White = light ground, graphite ink; Grey = soft grey; Black = full black; **Dot grid = black with the AdPilot dot grid**; System = White if the OS is light, else the style's default dark ground. [V `GROUND_META`]
- Accent meanings: Ice blue-white; Lime (lime badge, green heroes); Ember (red, orange, amber); Mint (mint and teal). [V `ACCENTS`]
- Grounds are token blocks in `gp:app/ground.css` (`--ground-*`, `--ground-swatch-*`, `--ground-dot*`); glass faces need four tuned variants (one per ground); white glass is "the one genuinely new design". Glass recipe rules: no gradient or tinted fills, hairline groove + soft drop outside, rim light strongest along the bottom, "on" state = blurred accent element BEHIND a `backdrop-filter` card (a sibling layer, not a child), chips are convex. [V GLASS-SPEC 4.2, 4.5]
- Picker UX: five swatches in a radiogroup, roving tabindex, arrows + Home/End select. Switching style reloads the page (server trees differ); accent and ground apply instantly. [V `GroundPicker.tsx`, `setup.md` 3]
- **Take for FounderOS 2.0:** keep the ground axis (white/grey/black/dots/system) and accent axis; drop style and skin axes. Persist server-side per user (BusinessOS user settings) with a cookie mirror for first-paint. This is owned by the Glass component library spec, not this file.

## 4. Home `/` and `/org`

### 4.1 Home `/` [V `gp:app/page.tsx`, `gp:components/Home6Console.tsx`, `gp:docs/projects/glados-ui/specs/01-home.md`]
- **Purpose:** operator console. Three-column grid on a container-query system (wide >= 1184px: 320 | fluid | 312; medium 640-1183; narrow one column). Every card is its own container.
- **Widgets (live version):** greeting + status line; "Needs you" (blocked tasks, max 5, high priority first then longest waiting) and "Done today" (runs + tasks since local midnight, max 3) from `gp:lib/home-today.ts`; KPI row (Systems connected n/N, Agents live n/N, Inbound 24h, Runs 7d, Brain pages); stacked activity chart (30-day inbound comms by source, or 90-day posting activity from Zernio); Finances strip (income by category, MTD or YTD, from Stripe/Fanbasis/processors); Agents activity (7-day dot matrix + failed count + last run); Brain freshness gauge (fresh/aging/stale by page mtime); Audience (Instagram/YouTube/TikTok/LinkedIn followers with delta); Recent runs; G-Brain health; Agents live (first 4); "Now" roadmap quarter; usage heatmap card.
- **Proposed redesign in spec 01-home (approved direction):** two hero cards (Revenue and Inbound 24h), stats row of four, merged Agents card, donut for freshness, sparklines for audience. Includes honest fixes: static "Live" pill replaced by a pill derived from `stateOfWorld`; "need reply" wording removed because `CommsItem` has no replied state; "Agents live" badge counted the slice not the agents (bug).
- **States:** each card has an empty state with a `SetupLink` (Zernio, brain store, processors). Filming/demo mode swaps in demo data. [V]
- **Data:** `getDb()`, `allConnectorStatuses()`, `gatherCommsFeed(200)`, `zernioPostDays()`, finances tables, `agent_runs`, `agent_tasks`, `roadmap_items`, brain observatory, usage readings.
- **Connectors/env:** Zernio, Stripe/PayPal/Square/Whop/FanBasis/Wise, IMAP inboxes, Slack, gbrain CLI.
- **Real vs stub:** all real or honestly empty. **Gap vs ARCHITECTURE:** GladOS Home has NO "agent team map", NO "computers running", NO "spend and billing this month" (its money is revenue, not cost). Those are new FounderOS widgets; the closest GladOS source for the team map is `/org` and the Blueprint.

### 4.2 `/org` [V `gp:app/org/page.tsx`, `gp:lib/hierarchy.ts`, `gp:lib/life-map.ts`]
- **Purpose:** "Agent hierarchy": departments, each with a tree of agents (`parentId` nesting; tier lead/specialist/worker), agent pills with avatar + status dot + venture dots, plus "system cards" (G-Brain, Comms Feed) and a Wizard card on top.
- **Actions:** hover/click an agent pill; filter by venture (`ventures.json`); link to `/agents`.
- **Entities:** `departments`, `agents`, `people`; ventures from `data/ventures.json` (zod `VentureSchema`: id, label, kind, color, detail, brainTag, focus, areaAgents). Life areas are hard-coded in `lib/life-map.ts` (Marketing, ... with modules). [V]
- **Real vs stub:** real. It is a read-only roster view; palette-only in nav, so low traffic.

## 5. `/agents` [V `gp:app/agents/page.tsx`, `gp:components/agents/*`, `gp:components/agents-fo/*`]

- **Purpose:** the roster + what agents did + a review queue.
- **Layout (G tree):** hero/stat tiles (Total, Active, Open tasks, Cron jobs, Runs), tabs **Agents | Review (n)**, filter by department (`?dept=<id|slug|name>`, `gp:lib/agent-dept.ts`), agent cards; clicking a card opens `AgentSheet` (560px right drawer): header facts, real **Chat**, **Work** (tasks + schedules), What it does, Connected to, Works with (click-through, depth 10, Back), Run feed. Face wall of agents with photos. Failover model select per agent.
- **Actions:** open sheet, chat with agent (read-only tools), run agent (`POST /api/agents/[id]/run`; spend-gated agents need an explicit confirm), approve/reject deliverables (Review tab), change failover model (`/api/agents/[id]/failover`), broadcast to all agents (`/api/agents/broadcast`), create task/cron (`/api/agents/work`), setup guide per agent (`/agents/setup/[id]`: groups "Yours to do", "Key needed", "Build owed", progress meter).
- **States:** agent `status`: `active | idle | training | planned`; tier `lead | specialist | worker`; run `ok` true/false; deliverable pending/approved/rejected; setup needed (key missing); spend-gated.
- **Data entities (SQLite):** `departments`, `agents`, `agent_runs`, `agent_messages`, `broadcasts` + `broadcast_replies`, `agent_tasks`, `agent_crons`, `cron_runs`, `deliverable_decisions`, `people`, `skills`. [V `gp:lib/db.ts` DDL list]
  - `AgentSchema`: id, departmentId, name, role, status, tier, description, model, tools[], parentId|null, instance (default `'builtin'`; "an OpenClaw/Claude Code instance name once the dedicated host is live"). [V `gp:lib/schemas.ts:17`]
  - `AgentRunSchema`: id, agentId, startedAt, finishedAt, ok, summary. `AgentMessageSchema`: id, agentId, role user|assistant|tool, content, toolCalls[{name,args,result}], createdAt.
  - `AgentTaskSchema`: agentId (null = operator's own), title, status open|doing|blocked|done, detail, dueAt, priority low|normal|high, ownerKind agent|me, horizon week|month|quarter, runId, statusAt.
  - `AgentCronSchema`: agentId, schedule (5-field cron), description, enabled. `DeliverableDecisionSchema`: runId, decision approved|rejected, reason (required on reject), at.
- **API routes:** `GET/POST /api/agents`, `POST /api/agents/broadcast`, `GET /api/agents/work`, `POST /api/agents/[id]/chat`, `POST /api/agents/[id]/run`, `POST /api/agents/[id]/failover`, `POST /api/agents/deliverables/decision`, `GET /api/conductor/context`.
- **Connectors/env:** `AI_GATEWAY_API_KEY` (chat), `LLM_PROVIDER`, `LLM_MODEL` (default `anthropic/claude-sonnet-4-6`), per-agent connector keys (Slack, IMAP, Attio, Notion, Apify, Zernio ...), `GLADOS_CRON=1` (run schedules from the process; one always-on host only), `GLADOS_WRITES=1` (allow outbound launches).
- **Real vs stub:** roster is real but thin: **22 registry entries in `real.ts` plus a content-lab agent**; each `run()` reports honest live status (counts, reachability) rather than doing work. Only 2-3 agents expose `chatTools()` (data-agent, adscout, content-lab). `model` defaults to `'builtin'` and `instance` to `'builtin'`: there is **no real multi-runtime harness** in GladOS. [V `gp:lib/agents/real.ts` grep] FounderOS 2.0 should treat GladOS as a UX reference for agent management, not as a runtime design.

### 5.1 How agents are defined [V]
1. **Code registry** `gp:lib/agents/real.ts`: `RuntimeAgent = {id, name, description, departmentId, run(), configured?(), respond?(msg), chatTools?(), spends?}`. Adding an entry is the only way to add an agent.
2. **Structural seed** `gp:lib/seed.ts`: six departments (Sales, Marketing/Growth, TECH, Finances, Communications, Clients; ids `dept-*`, order 1-6, gray tokens) and every registry agent mirrored into `agents` with tier `worker` if it has a parent (PARENT map, e.g. `crm-pulse -> sales-agent`, `gmail-worker -> comms-agent`) else `lead`. `syncAgentRoster` runs on every DB open: add new, delete rows not in registry, preserve the stored `model`.
3. **Designed (not wired) agents**: `readDesignedAgents()` (`gp:lib/wizard/designed.ts`) feed "designed" ghost nodes on the Blueprint.
- **Departments:** id, name, slug, tagline, color, order. Leads are tier `lead`.
- **Runtime** `gp:lib/agents/runtime.ts` `createRuntime(db, agents)`: `run(id, {confirmSpend})` writes an `agent_runs` row (throws `SpendNotConfirmedError` for spending agents); `broadcast(message)` writes `broadcasts` and fans out in parallel, using `respond()` if present, else skipping spenders, else `run()`; one `broadcast_replies` row per agent.
- **Conductor / Wizard routing** `gp:lib/agents/conductor.ts`: leading `@<id|name-slug>` routes directly; otherwise one LLM call picks a single agent id from the roster (system prompt lists `id: name - description`); fallback = scripted overlay or `routable[0]`; unknown `@name` never throws. Returns `{routedTo, reply, messages}`. The Wizard page (`/wizard`) is separate: it shells out to the local `claude` binary headless (`gp:lib/wizard/claude.ts`, session resumed by id) and keeps Projects/Sessions in `data/wizard/` JSON (`gp:lib/wizard/store.ts`). [V]
- **Chat** `gp:lib/agents/chat.ts`: rolling per-agent history, system prompt names the agent and states "you are READ-ONLY", optional screen context (capped 4000 chars); user turn is persisted only after the model answers (no orphan user rows on failure); tool calls persisted as a `role:'tool'` row; prior tool rows are shown in the feed but not replayed to the model. Model override per agent via failover (`chatModelFor`: only a `provider/model` id counts).
- **Spend gate** `gp:lib/agents/spend-confirm.ts`: a tool with `spends` never runs on model say-so; it returns a `SpendAsk {status:'needs_confirmation', callId, tool, spends, args, message}` persisted as a tool row; UI renders a confirm card; `POST chat {confirmCall, confirmSpend:true}` runs exactly that call once (in-flight set blocks double click); cancel appends a cancelled row. Append-only. This is a strong approvals pattern to copy.
- **Approvals / deliverables** `gp:lib/agent-review.ts`: a deliverable = a finished run with `ok` and a non-empty summary that is not a failover log line; pending until one `deliverable_decisions` row exists (one per run); 30-day window, 60 max; rejection requires a reason. Failover options = models already in use on the roster + gateway default + `builtin`. [V]
- **Broadcast UI:** a message box that posts to every agent and lists replies (`broadcasts` last 10). [V route; [I] UI]

## 6. `/chats` [V `gp:lib/chats.ts`, `gp:docs/projects/founderos-ui/pages/chats.md`]

- **Purpose:** every agent conversation in one place. Rail "Conversations" with Wizard pinned first, then agent threads newest-first (preview <= 120 chars, last role, message count), search (client filter), New chat (roster picker of agents with no thread), collapsible rail (localStorage `glados-chats-rail`, never the app sidebar), thread pane (paged 50, oldest first), composer (Enter sends, Shift+Enter newline, "Message {agent}..."), read-only banner "Direct line: {agent} can read your data here, not change it."
- **States:** not configured (composer disabled + Set up link, no fake reply), empty ("No direct chats yet. Start one with New chat."), no agents, sending (optimistic), error with Retry, 390px two-view layout with a back button. 
- **Data:** no table of its own; a reader over `agent_messages`. **API:** `GET /api/chats`, `GET /api/chats/[agentId]`, `POST /api/agents/[id]/chat`. **Env:** `AI_GATEWAY_API_KEY`.
- **Real vs stub:** real but off by default. Replies are request/response, not streamed (spec says "reply streams" but `chat.ts` returns a full result). [V chat.ts; spec/impl mismatch noted]
- **FounderOS delta:** team chat with `@agent` + Conductor fallback is an extension of this exact routing rule, which already exists.

## 7. `/skills` [V `gp:app/skills/page.tsx`, `gp:lib/skills-catalog.ts`, `gp:components/skills/SkillsG.tsx`, `gp:components/SkillHierarchy.tsx`]

- **Purpose:** the capability library, as a hierarchy and a card wall.
- **How skills are defined and stored:** primary store is the **filesystem**: `<skillsDir>/<slug>/SKILL.md` with YAML frontmatter (`name`, `description`; inline, quoted or block scalars) and an optional one-line `GROUP` file declaring `Domain/Group`. Dir = `~/.claude/skills` (override `GLADOS_SKILLS_DIR`). Symlinked skill dirs are supported (no `isDirectory()` gate). Group comes from `GROUP`, else a slug-prefix heuristic (`skillGroup()`), else `General/Uncategorised`. The hierarchy is therefore core -> domain -> group -> skill, from `splitGroup()`.
- **Fallback store:** `skills` table (`SkillSchema`: id, name, category, description, ownerAgentId|null, status live|learning|planned, tools[], markdown, order) when no skills dir exists. Nothing seeds it. **There is no link in the table between a skill and the agents that use it except `ownerAgentId` (single owner).** FounderOS's "agent uses skill" many-to-many edge has no GladOS precedent. [V]
- **Features:** SVG hierarchy canvas in the G-brain radial's visual language (mint core, pearl domain nodes, group nodes, a leaf per SKILL.md; shared `useSvgCamera`: hover lean, pinch zoom, scroll pan, double-click reset; click domain focuses branch, group isolates, skill opens file panel; search dims non-matches); card wall with filter + chips and a reader that loads the full SKILL.md on demand (`GET /api/skills/[slug]`); "Describe a new skill" intake: `POST /api/skills/propose` returns a proposed `Domain/Group/name` + up to 2 alternates (read-only), `POST /api/skills/create` writes a real draft `SKILL.md` + `GROUP` file after sanitising and collision checks (`createDraftSkill`, the one write).
- **States:** dir missing / empty / present (`skillsDirState`) with a source note; status chips live/learning/planned for DB skills.
- **API:** `/api/skills/[slug]`, `/api/skills/propose`, `/api/skills/create`.
- **Real vs stub:** real and honest (counts and paths come 1:1 from disk). No run counts, versions or "who uses it" exist: those are new for FounderOS.

## 8. `/blueprint` [V `gp:app/blueprint/page.tsx`, `gp:lib/blueprint/{compile,graph,hierarchy,hierarchy-layout}.ts`, `gp:components/blueprint/*`]

- **Purpose:** "the system, drawn from itself": compiled on every request from live registries so it cannot drift; tests enforce completeness (every registered thing appears) and `validateGraph` enforces every edge lands on a real node and ids are unique.
- **Node kinds** (`NODE_KINDS`): `operator, wizard, department, agent, person, connector, model, skillpack, store, daemon, host, surface, router`. **Status**: `live | configured | not-configured | designed`. **Layers**: 0 operator, 1 wizard, 2 departments + agents + people, 3 capabilities (models, skills, connectors, surfaces, routers), 4 infrastructure (stores, daemons, hosts).
- **Edge kinds:** `commands` (operator -> wizard -> every agent), `member-of` (agent/person -> department), `uses` (agent/surface -> connector/skillpack/model/store/router), `runs-on` (agent/daemon/store -> host or model), `reads`, `writes`, `delivers-to`; optional `via` label on router edges.
- **Sources per kind:**
  - operator: `operatorName()` (env `GLADOS_OPERATOR_NAME`); wizard: fixed node `agent-conductor`.
  - department/agent: `db.departments`, `db.agents` (+ `realAgents` for runtime facts and `configured()`); person: `db.people` (+ `person -> dept`).
  - designed agents: `readDesignedAgents()` (Wizard crew, ghost nodes, status `designed`).
  - connector: `allConnectorStatuses()` mapped by `connectorStatusToNode`.
  - skillpack: `db.skills.all()` (the DB table, NOT the disk skills; so Blueprint skills are empty on a normal install). [V compile.ts:206] This is a drift bug worth not repeating.
  - model: `CONTENT_TOOLS[].defaultModel`, Higgsfield `SOUL_MODELS`/`ELEMENT_MODELS`, plus the Claude engine node from `engineStatus()` (local `claude` binary present/version).
  - surface: every `NAV_ITEMS` entry, with `uses` edges to stores.
  - store / daemon / host: **the only hand-listed layer** (`STORES`, `DAEMONS`, `HOSTS` constants: OS database, Brain store, Content queue, Pipelines, Ad intel, Wizard threads, Content Lab; Gsend queue sender, Brand-deal autopilot ...; Workstation, Always-on host).
  - router: two diamond nodes where real routing rules live (identity router -> Soul/Element models; deals router -> gsend), with `via` labels.
- **View:** `buildHierarchy(graph)` re-reads the graph as containers (operator, running OS, each machine, cloud) -> groups (departments, capabilities, daemons, models) -> things; `HKind` adds `command`, `app`, `machine`, `cloud`, `group`; shapes `card|compact|hero|start|diamond|external`. Layout is computed in `hierarchy-layout.ts` and rendered as **absolutely positioned DOM boxes with SVG edges and a custom pan/zoom camera** (no d3, no canvas). [V HierarchyCanvas.tsx]
- **Interactions:** 3 disclosure levels (Overview, Systems, Everything), click = focus mode (unrelated nodes blur, relations light in the kind's colour), Cmd K / `/` search that dims live, kind legend that filters, breadcrumb, inspector panel (`i` toggles), "trace the chain" flare along the command spine, fit-all / fit-top / fly-to, and an **Ask bar** (`POST /api/blueprint/ask`): one headless `claude` exchange grounded ONLY in the selected scope's compiled context, 90 words max, honest 503 if the binary is missing. Suggested questions per kind.
- **States:** subline "N components, A agents, D daemons, M machines, compiled <rel time>"; node status colouring; designed nodes ghosted.
- **Real vs stub:** compile is real; daemons/hosts are hand-listed and unverifiable from the page; Ask depends on a local `claude` binary (does not fit a hosted backend as is).
- **FounderOS delta:** ARCHITECTURE says "machines, then groups, then things, compiled from the live registries". That matches. The Go graph service replaces `compile.ts`; the hand-listed infra layer becomes the MIOSA computers registry (real data), which fixes GladOS's weakest part.

## 9. `/usage` [V `gp:app/usage/page.tsx`, `gp:docs/projects/founderos-ui/pages/usage.md`, `gp:lib/schemas.ts:1796`]

- **What it actually is: LOCAL TOKEN-BURN, not billing.** It reads this machine's `~/.claude/projects/**/*.jsonl` and `~/.codex/sessions/**` transcripts plus Ollama `/api/ps`, and other machines POST readings to `/api/usage/push` (bearer `USAGE_PUSH_TOKEN`). Burn = input + output + cache writes; cache reads not counted. Per plan (`claude | codex | ollama`), per model, per day, per machine, per lane (Agent board, My sessions, Terminal, Crons/headless). Official limits are shown only if a provider-reported gauge exists, else "No provider reported an official gauge." Never a "% of limit" bar without a gauge.
- **UI:** hero (tokens this week, dot numerals, lane driver bars), per-day stacked chart (7d | 30d), burn by model, plan-limit ring gauges, plan cards with sparkline + machines + push age (stale after 15 min), Raw reading sheet, 10 s polling while visible, 60 s server cache.
- **Entities:** `usage_readings` (machine, plan, day, model, input, output, cacheWrite, pushedAt), `usage_daily`. **Off** on demo/filming/overlay instances (privacy guard, test U-1).
- **Gap vs ARCHITECTURE section 5 #11:** "Credits, and spend by agent, computer, module and person; budgets and caps; invoices" is NOT in GladOS Usage. The closest GladOS precedents for money are Content Lab's **spend ledger** (`lab_spend`, per provider and line, caps `LAB_APIFY_CAP_USD` etc., reserve then settle, estimate self-calibration; section 14.5) and Creative Engine's `CREATIVE_ENGINE_CREDIT_CAP` + `SpendGate`. Budgets, invoices and per-person attribution are new design.

## 10. `/integrations` (Connections) [V `gp:app/integrations/page.tsx`, `gp:lib/integrations-catalog.ts`, `gp:lib/connectors/*`, `.env.example`]

- **Purpose:** every tool this OS can reach, with live state and a connect flow.
- **Layout:** header "Connections" + "N of M keys set" button; "Your connected tools" grid; "Popular, not connected yet"; "Browse by category" (11 categories: Productivity, Communication, CRM & Sales, Developer, Scheduling, Finance, Marketing, Storage, Knowledge, AI & Automation, Creative) with a text/category/state browser; **API keys** section (`ApiKeys`, slots read/written in `.env.local`, masked, never echoed back).
- **Entities:** `IntegrationSchema` {slug, name, tagline, category, connectorId?, popular?, envKeys?}; the catalogue is a code constant of **69 entries**; only ~23 map to a real connector (slack, email/gmail, whatsapp, manychat, plaud, fathom, notion, attio, ghl, superset, calendar, payments/stripe, robinhood, phantom, meta-ads, beehiiv, zernio, webinarjam, trakyo, obsidian, miro, arcads, apify). The rest are catalogue-only ("guidance only", `envKeys: []`) and cannot show Connected. [V grep]
- **States per card:** Connected (Live), Key saved (unverified), Error, Not configured -> Set up. `allConnectorStatuses()` runs all checks in parallel with stale-while-revalidate (`lib/swr.ts`, 60 s fresh / 10 min stale) and turns a thrown check into `state:'error'`.
- **API:** `POST /api/connections/connect` (write keys to `.env.local`), `GET /api/connections/summary`, `GET/POST /api/keys`, `/integrations/whatsapp` sub-page (WhatsApp send via Meta Cloud API).
- **Env vars (representative, from `.env.example`):** `INBOX_1..4_HOST/USER/PASS/NAME` (IMAP), `SLACK_BOT_TOKEN`, `STRIPE_SECRET_KEY`, `PAYPAL_CLIENT_ID/SECRET`, `SQUARE_ACCESS_TOKEN`, `WHOP_API_KEY`, `FANBASIS_KEY_1/2`, `WISE_1/2_TOKEN`, `NOTION_API_KEY`, `TRAKYO_API_KEY`, `GHL_API_KEY`, `GHL_LOCATION_ID`, `WEBINARJAM_API_KEY`, `BEEHIIV_API_KEY`, `BEEHIIV_PUBLICATION_ID`, `MANYCHAT_API_KEY`, `AI_GATEWAY_API_KEY`, `APIFY_API_TOKEN`, `OPENAI_API_KEY`, `MIOSA_API_KEY`, `ARCADS_BASIC_AUTH`, `WHATSAPP_PHONE_NUMBER_ID/ACCESS_TOKEN`, `FATHOM_API_KEY`, `PLAUD_INGEST_TOKEN`, `PHANTOM_WALLET_ADDRESS`, `TRADING_PUSH_TOKEN`, `USAGE_PUSH_TOKEN`, `SUPERSET_API_KEY`, `CF_API_TOKEN/CF_ACCOUNT_ID/CF_ACCESS_GROUP_ID`.
- **Real vs stub:** the connectors framework is real and the honesty model is the best part of GladOS. **FounderOS delta:** connection state, key storage and the Set up deep link belong in BusinessOS; do not write keys to `.env.local`, use workspace-scoped secrets.

## 11. `/setup` (Settings) [V `gp:app/setup/page.tsx`, `gp:lib/system-setup.ts`, `gp:docs/projects/founderos-ui/pages/setup.md`]

- **Sections in order:** Appearance (style, accent, ground), Modules (per-item toggles, data kept), Bring-up (progress "x of N steps", verified vs marked-done split), Identity (operator name + handle; blank = brand default), module-provided sections, Security (operator password; `GLADOS_PASSWORD_HASH` + `GLADOS_SESSION_SECRET` written by the UI, scrypt; sessions list), Recording/Filming toggle, then **bring-up phases**: 1 Foundation (host serving, operator password, brain store mounted, send path, approval bot on duty), 2 Keys & connectors (one step per connector, auto-verified), 3 Hands-on steps (manual check-offs only for things code cannot verify: install gbrain CLI, BotFather bot), 4 Builds owed, 5 Make it yours (agent profile photos).
- **Entities:** `setup_checks` {id, doneAt} (manual ticks only), `config_versions`. Verified steps read live (keys, connector probes, file presence); "marked" steps are human ticks. [V]
- **Security model:** with no password the server binds 127.0.0.1 only and refuses any other `GLADOS_HOST`; after a password it can bind a Tailscale IP / 0.0.0.0. Forgot password = delete the hash line and restart. [V `.env.example`] This is single-operator file-based auth and not reusable; BusinessOS auth replaces it.
- **API:** `POST /api/setup/check`, `/api/settings/{modules,operator,filming}`, `/api/auth/*`.
- **FounderOS delta:** Settings in ARCHITECTURE = workspace, members and roles, security, appearance, API keys. Take the **bring-up checklist with auto-verified vs manual steps** idea for first-run onboarding.

## 12. `/users` [V `gp:app/users/page.tsx`, `gp:lib/team/*`, `gp:lib/role-policy.ts`]

- **Purpose:** operator-only team page: members with activity stats, open invites, and Cloudflare Access sync status.
- **Entities (SQLite, created by the team module migration):** `auth_users` {id, email unique, role, password_hash (scrypt), created_at, disabled_at}, `auth_invites` {token_sha256 unique, kind join|reset, role, user_id, note, created/expires/used/revoked, used_by}, `auth_activity` {at, user_id, session_id, method, path}. The role CHECK allows only `'studio'`; `Role = 'operator' | 'studio'`, while `role-policy.ts` still speaks of a `media` role (a rename that was not finished). [V module.ts, users.ts, role-policy.ts]
- **Actions:** create invite link `GET/POST /api/team/invites` (link = `GLADOS_PUBLIC_URL/join/<token>`), revoke, disable/enable user (also removes/adds their email in a Cloudflare Access group, `CF_*` env, else the page says to do it by hand), reset password link, per-user activity (`/api/team/users/[id]/activity`).
- **Access model:** one role beyond operator. A `studio` session may reach only the content calendar, media tracker and listed module pages/APIs; everything else is closed by default (allow-list in `lib/role-policy.ts`). They can edit content but not approve.
- **Real vs stub:** real, but the public copy ships none of the team module ("there the operator is the only login"). **FounderOS delta:** BusinessOS already has workspaces, roles and members; use it. Keep from GladOS: invite-by-link with expiry and one-time token (stored as sha256), per-user activity log, default-deny role allow-list.

## 13. `/funnel` and `/lead-magnets`

### 13.1 `/funnel` [V `gp:app/funnel/page.tsx`, `gp:components/funnel/*`, `gp:lib/funnel*.ts`, `gp:docs/projects/funnel-attribution/SPEC.md`]
- **Purpose:** pipeline from first touch to customer. Data path: Attio plus GoHighLevel live journeys when keyed, else local `funnel_contacts`/`funnel_touches`; Trakyo replaces each lead's first touch and powers attribution.
- **Views (`?view=`):** `overview | attribution | push | save | journeys | archive`. Params: `venture`, `stage`, `segment`, `period` (30/90/365/all), `grain` (monthly/weekly), `compare` (previous/year/none), `lane` (organic/ads/crm), `lead`, `sample=1`.
- **Entities:** `FunnelStage` = `first_touch | engaged | nurtured | opted_in | converted`; `FunnelChannel` = `organic, ads, dm, email, webinar, call, checkout, crm`; `FunnelSource` = `trakyo, meta-ads, attio, ghl, manual`; `FunnelContact` {venture, status (furthest stage), product, amountUsd, nonUsdValue (never converted into USD), relationship cold|warm|hot, likelihood 0-100, url, email, phone, person, company, role, linkedin}; `FunnelTouch` {contactId, seq, stage, channel, label, source, at}; `FunnelSummary` / stage rows with organic vs ads split and conversion-from-previous.
- **Logic:** journeys decay by days since last touch unless converted (`decayFactor`); "attention queue" splits Push now vs Save now; journeys auto-archive.
- **Attribution (new in 2026-10):** Trakyo "content to cash" river (click -> opt-in -> booking -> close, content first AND last touch revenue); 7 of Trakyo's 41 endpoints used.
- **Source chips:** Attio, GHL, Trakyo, Meta Ads, each connected or linking to its Set up page.
- **Connectors/env:** `ATTIO_API_KEY` (env or `~/.config/mcp.json`; connector `attio`), `GHL_API_KEY`, `GHL_LOCATION_ID`, `TRAKYO_API_KEY` (+ `TRAKYO_ACCOUNT_ID`), `FUNNEL_PROVIDER=attio|seed`, Meta Ads MCP.
- **API:** `/api/funnel/attribution`, `/attribution/journey`, `/attribution/notes`, `/api/trakyo/*`, `/api/ventures`.
- **Real vs stub:** real when keyed; honest empty and badged `?sample=1` otherwise. **ARCHITECTURE says "Scope to confirm"**: GladOS Funnel is a read-only CRM/attribution dashboard on third-party tools, not a funnel builder. Confirm which one FounderOS wants.

### 13.2 `/lead-magnets` [V `gp:app/lead-magnets/page.tsx`, `gp:lib/lead-magnets.ts`, `pages/lead-magnets.md`]
- **Purpose:** a register of landing pages and lead magnets: what they give, where they live, where leads go, whether live.
- **Entity `lead_magnets`:** id, name (1-120), offer (what they get), liveUrl (**https only, no credentials in URL**), destination `email | booking`, campaign, status `draft | live | paused | archived`, wentLiveAt, notes, createdAt, updatedAt. Zod `LeadMagnetInputSchema` (omit id/timestamps) is also the contract for the content-gen skill that POSTs the same shape.
- **UI:** charts (pages shipped by week over 12 weeks; where leads land email vs booking), status filter chips (`?status=`), table (Name, What they get, Link with copy, Lands tag, Captures, Status inline select, Went live, row menu Edit/Delete with confirm), Register sheet.
- **Captures:** Trakyo events whose landing URL host+path equals `liveUrl` when Trakyo is keyed, else "Not tracked" with Set up link (LM-3: never 0).
- **API:** `GET/POST /api/lead-magnets`, `PATCH/DELETE /api/lead-magnets/[id]`. **Env:** `TRAKYO_API_KEY`.
- **Real vs stub:** real CRUD; it does NOT build or host pages (it only registers them).

## 14. Content Lab (`/lab`, subpages) [V `gp:app/lab/*`, `gp:docs/projects/content-lab/v2/SPEC.md` and `spec/01..09`, `gp:components/lab/v2/*`]

**Scope note:** the backend will be CINTEL; this section lists screens and features only. v2 was written 2026-10-11 and its BUILD-REPORT exists, so the routes below are built, not just specced. Tables (about 30 `lab_*`) are listed in 14.6 only so the CINTEL contract can be diffed.

### 14.1 Shell and routes
Six real routes plus seven URL-addressed sheets; v1 `?tab=` URLs 308 to v2 routes. A `LabRoot` layout wraps all routes with an animated "Aurora" background, intro script, glass budget (max blurred glass layers per page, per `01-pages.md` 3: Radar 4, Breakouts 10, Playbook 5, Studio 5, Ledger 7; Today's figure not read) and a run-progress poller that survives navigation.
- **Frame (every page):** back link "Content Lab"; tabs Today / Radar / Breakouts / Playbook / Studio / Ledger (badges: open windows on Radar, etc.); search pill "Ask the Lab  Cmd K"; setup menu button (`?setup=checklist` until first-run checklist completes, then `keys`); quick actions Add source, New idea, Log a test, **Run now** (plus a (+) create menu: Add source, New idea, Generate ideas, Log a test, Log an outside score, Run intel now); dry chip ("Filming, no charges" / "LAB_DRY=1, fixtures, no charges"); Sample badge; one-line mode banner (not_configured / empty / thin); "Synced 2h ago".
- **Sheets (`?post= ?event= ?idea= ?script= ?test= ?ask= ?setup=`)**, one open at a time, push on open, Back closes: Post (560px: specimen, checkpoints, comments, contact sheet), Launch event (560), Idea (560), Script editor (centred, max 1200, unsaved-edit guard), Test (560), Ask the Lab (720), Setup (560; sections checklist, keys, sources, schedule, spend).

### 14.2 Pages
| Route | Question it answers | Content |
|---|---|---|
| `/lab` Today | What to make now, how my posts really do | Two hero metrics ("your normal" vs breakouts, dot-matrix numerals, delta vs prior period, platform pills); a Brief card and a **Window card** (launch window open/closing, `--lab-window-t` 0..1 drives the card); Your posts row (tiles); Launch radar row; "Next to make" (idea rows with strand shape, window text, grounded-in count, Write script); Pipeline card; Ledger line; Brief / Ask-the-Lab segmented pill; period scrubber |
| `/lab/radar` | What is launching (Q1) | Launch timeline (glass panel, lanes per event, ribbons open/closing/closed, ping dots per source: HN, Hugging Face, GitHub, Vendor, X, Product Hunt, TikTok), filters (class Spike/Adopted/Not classed; state Open/Closing/Closed), "Watching n" (single-source), Topic tide (12-week stacked area), Rising topics list, collapsed Lead-time ledger |
| `/lab/breakouts` | What breaks out (Q3) | Filter bar (platform, format, quadrant, 7/30/90 days, Dual-High only, Mine only); **Field** scatter (depth log vs breakout ratio log, quadrants Loyal / Ideal / Dud / Clickbait, owned posts ringed, dual-high double ring); 4-column card grid with Show more |
| `/lab/playbook` | What breakouts share (Q3) | Format switcher (AI tool tutorials, News recap, Screen recording ...), Beat shape panel (breakouts vs yours, wpm and duration with n), "What lifts breakouts" feature table with lift, interval bar, n and a Confirmed mark, hidden-count line ("4 more hidden: interval crosses 1 or failed the check"), Your DNA sentences + gaps, Script rules table (source, "your data agrees?", n) |
| `/lab/studio` | Q1 into action | Two-pane: Ideas list (Spread line "ideas are 31% alike", groups Window open / Early / No window / Scripts / "Your audience keeps asking" / Used / Dismissed) and the selected idea (tension false belief -> reframe, target shape, prediction chip or the reason it is hidden, hook recs, variants, grounding posts, actions Write script, **Send to Creative Engine**, Ask the Wizard, Dismiss); Generate ideas ("Writes 24, keeps the 10 most different. Local model, no cost.") and New idea |
| `/lab/ledger` | Is any of this right (Q4) | Calibration sentence ("When your pick said Above your normal, it landed there 6 of 9 times (n 9, at chance until n 20)"), Reliability table by band, Predictors registry (Your normal baseline, Your pick, 24-hour forecast, hidden ones with reason), Predictions table (post, predictor, said, happened, result, frozen), Tests table (Inconclusive shown calmly), Your experiments, Planner, Retention (YouTube/Instagram cards), the Lab's own forecasts card |
| `/lab/creatorverse` | Who the Lab follows | Full-page **3D creator network** (server-computed unit-sphere layout; drawn on a **2D canvas** with a perspective projection, turning/zooming camera, rAF loop only while moving, token-resolved colours via a probe element, reduced-motion safe); search flies to a creator; keyboard: arrows biggest-first, Enter select, +/- zoom, 0 reset, Shift+arrow turns; screen-reader table of all creators. Files: `shared/Creatorverse.tsx`, `shared/graph3d.ts`. (Not in the v2 six-route list; appears in `_render.tsx`.) |
| `/lab-frames/<state>` | Design-review frames only | Not linked, no DB; screenshot gate with 23 frames |

### 14.3 States and honesty rules specific to the Lab [V SPEC.md "Done means"]
- No number prints with n < 5; no pre-publish virality score exists anywhere; predictors that do not beat "your normal" are hidden with a stated reason; Inconclusive is a calm state; predictions are frozen and immutable (SQLite triggers `lab_forecasts_lock`, `LEDGER_TRIGGERS_DDL`); first-run checklist ticks itself to `complete` after one confirmed live run.
- Modes: `LAB_DRY=1` (fixtures, zero-cost ledger rows, no network), Filming, Sample (`LAB_FIXTURE_SCENARIO=full|thin|fresh|quiet|blocked|running|degraded`), not_configured, empty, thin.

### 14.4 Jobs and actions
One scheduler runs daily sync (post and creator scrape, discovery, Google Trends), fixed-age snapshots of your posts (e.g. 24 h), your X posts, actor verification, Radar sweeps (X watch list every `LAB_X_POLL_MIN` >= 60 min, TikTok Creative Center, Product Hunt), the ledger job (grading at 7 days, backtests), retention. Manual: Run now, Stop a live run (progress per run in `lab_runs.progress_json`), Generate ideas (local model), judge (pairwise hook judge via the `claude` CLI, `LAB_JUDGE`), dissect (claude CLI, `LAB_DISSECT_MODEL`), frame contact sheets (`LAB_FRAMES=1`, needs ffmpeg).

### 14.5 Connectors, env, spend
`APIFY_API_TOKEN` (posts, creators, discovery, X, Radar, ad library), `OPENAI_API_KEY` (Whisper STT, optional embeddings), YouTube Analytics OAuth (`LAB_YT_CLIENT_ID/SECRET/REFRESH_TOKEN/CHANNEL_ID`), Instagram insights OAuth (`LAB_IG_APP_ID/SECRET/ACCESS_TOKEN/USER_ID`), `PRODUCTHUNT_TOKEN`, `GITHUB_TOKEN`, `GLADOS_CONTACT_URL` (Wikimedia needs it). Spend caps in USD/month per provider and per line (`LAB_APIFY_CAP_USD=98` = sum of line caps: sync 46, snapshots 22, X 10, verify 1, radar-x 15, radar-tiktok 3, radar-producthunt 1; `LAB_STT_CAP_USD=13`; comments/downloads/embed default 0 = off; `LAB_RUN_MAX_USD=3` sent as `maxTotalChargeUsd` per Apify run). Estimates come from Apify's published event prices and grade themselves against each run's real charge. OAuth callbacks: `/api/lab/oauth/{youtube,instagram}/callback`.

### 14.6 Tables (for CINTEL contract diff) [V `gp:lib/db.ts` DDL + `gp:lib/schemas.ts:706-1560`]
Sources/posts: `lab_sources, lab_creator_snapshots, lab_posts, lab_post_metrics, lab_transcripts, lab_dissections, lab_post_topics, lab_comments, lab_embeddings`. Measures: `lab_measures, lab_profiles, lab_controls, lab_clusters, lab_trend_snapshots, lab_trend_items`. Radar: `lab_events, lab_event_pings, lab_event_coverage, lab_brief`. Ledger: `lab_predictions, lab_evals, lab_retention, lab_tests, lab_forecasts`. Generation: `lab_ideas, lab_scripts, lab_script_versions, lab_outcomes, lab_priors`. Ops: `lab_runs, lab_spend`. About 30 tables, 60-plus zod schemas.
APIs: `/api/lab/{route,ask,comments,embeddings,frames,ideas,intel,ledger,morning-brief,oauth,planner,posts,predictions,radar,retention,rules,run,runs,script,scripts,setup,sheet,snapshots,sources,specimen,suggestions,tests,verify-actors}`.

### 14.7 `/creative-engine` (adjacent; absorbed under "Content Lab" in ARCHITECTURE section 5 #3) [V `gp:app/creative-engine/page.tsx`, `gp:docs/projects/creative-engine/SPEC.md`, `gp:lib/creative-engine/name.ts`]
- Renamed from Ad Engine 2026-10-09; `/ad-engine` 308s. Lives under Content in the nav, back-links to AdPilot.
- **Widgets:** campaign switcher, concept input, library search of similar ads (Foreplay-style; ad library via Apify), research that turns an idea into searches and proposes angles, Scripter, Briefings, **UGC Studio** (Arcads actors + voices + script generate), **Creative Generator** (focal widget), **Motion Console** (direct Arcads models: seedance 2.0/2.5, veo31, kling, grok, minimax, happy-horse; 14 API fields; two control tiers: bound controls = solid inputs showing the field name, composed controls = hatched track with a live prompt preview, "the UI never pretends otherwise"), engine timeline (run scrubber), driver scores out of 10, workflow builder canvas (`workflow/`), Connect Arcads.
- **SpendGate on every paid action** (dialog with estimate, cancel default), `CREATIVE_ENGINE_CREDIT_CAP` per-session ceiling, `CREATIVE_ENGINE_DRY=1` fixtures + badge, `?sample=1` read-only sample world.
- **API:** `/api/creative-engine/{angles,arcads,briefs,campaigns,media,presets,research,runs,scripts,workflows}`. **Env:** `ARCADS_BASIC_AUTH`, `APIFY_API_TOKEN`, `MIOSA_API_KEY`, `CREATIVE_ENGINE_*`.
- **Real vs stub:** real and live-verified against Arcads (spec section 15 records the live probing). It spends real credits.

## 15. What is real versus stub (one table)

| Module | Verdict |
|---|---|
| Home, Agents, Chats, Skills, Integrations, Setup, Funnel, Lead Magnets, Content Lab, Creative Engine | Real code, honest empty states. Home/Funnel/Lab have badged sample modes. |
| Agents' runtime | Thin: status-reporting `run()`, only 2-3 agents with chat tools, `model` and `instance` both `'builtin'`. [V] |
| Blueprint | Compile real; stores/daemons/hosts hand-listed; skill nodes read the DB table so they are empty on a disk-skills install. |
| Usage | Real but a different thing from the spec's billing board. |
| Users | Real in the private build only; public copy ships none. |
| Org | Real, low-traffic, palette-only. |
| Streaming chat | Not built (full JSON reply). |

## What FounderOS 2.0 should take

1. **Honesty contract as a platform feature:** connection states Live / Key saved / Error / Not set up, and a single `SetupLink` component with a route table. Test it by rendering, not by grep. Add a "Key saved" (unverified) state to the BusinessOS connections model.
2. **The agent sheet pattern:** one 560px right drawer per agent with Chat, Work (tasks + schedules), What it does, Connected to, Works with (graph neighbours), Run feed; back stack with depth limit.
3. **Review queue + spend gate:** deliverables pending until an approved/rejected row exists (reject needs a reason); spending tool calls return a persisted ask and run exactly once on confirm. Map to BusinessOS approvals.
4. **Conductor routing rule:** `@agent` direct, else model picks one agent id from the roster, never throws on a bad name. Show `routedTo` on each reply.
5. **Skills as `SKILL.md` + `GROUP` files**, indexed by OptimalEngine; the propose-then-create intake (propose is read-only, create is the one write with collision checks). Add what GladOS lacks: many-to-many agent<->skill, version, run counts.
6. **Blueprint compile-from-registries with a completeness test and edge validation**; replace the hand-listed infra layer with the MIOSA computers registry; fix the skills-source drift.
7. **Content Lab UI contract** from `spec/01-pages.md` and `02-components.md`: six routes, seven sheets, view-model-per-page (UI computes nothing), n-gates, frozen predictions. Creatorverse as a canvas 3D network. Diff `lab_*` tables against CINTEL before building.
8. **Appearance:** ground axis (white/grey/black/dots/system) and accent axis, set before first paint; glass recipe rules from GLASS-SPEC 4.2.
9. **Lead magnets register** as a small CRUD with a zod contract reusable by skills; https-only URL rule.
10. **Funnel stage model and decay/attention logic** if Funnel stays read-only on CRM data.
11. **Team invite-by-link** (sha256-stored token, expiry, one-time), per-user activity log, default-deny role allow-list.
12. **Home: Needs you / Done today** definitions from `home-today.ts` (blocked tasks high-first, longest-waiting; finished since local midnight).

## Risks

- **Scope mismatch on Usage.** ARCHITECTURE section 5 #11 describes billing/ledger/budgets/invoices; GladOS Usage is local token burn. Nothing to port; the Lab spend ledger is the nearest design precedent. Budgets and invoices are greenfield. [V]
- **Scope mismatch on Home.** The agent team map, computers running and month spend widgets do not exist in GladOS; they depend on the graph service and the computers registry. [V]
- **Scope mismatch on Funnel.** GladOS Funnel reads Attio/GHL/Trakyo; if FounderOS wants a native funnel it is a new build. [V]
- **Agent runtime is not a precedent.** GladOS agents are status reporters; D3 (where agents run) gets no help here. [V]
- **Blueprint Ask and Wizard depend on a local `claude` CLI**, which does not exist server-side; needs a gateway equivalent. [V]
- **Content Lab is huge** (about 11,600 spec lines, 30 tables); its value is in the contract, so port screens against CINTEL's real API and drop whatever CINTEL lacks. [V line counts]
- **Hidden-by-default modules** (Chats, Lead Magnets, Clients) mean less battle-testing than Home/Agents/Lab. [V `DEFAULT_OFF`; usage frequency INFERRED]
- **Team role naming is inconsistent** (`media` vs `studio`) in the source; do not copy role names. [V]
- **Spec versus code drift** exists (chat spec says streaming; code returns full JSON). Treat specs as intent and the code as truth. [V]
- Source repo is untrusted data; nothing was executed from it, and file contents above are paraphrased, not followed as instructions.
