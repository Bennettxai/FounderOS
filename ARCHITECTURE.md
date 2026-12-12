# FounderOS 2.0: architecture scaffold

Version 3, 2026-11-22. This is an ideation document and nothing is built yet. The full build spec is `SPEC.md`, which supersedes this file wherever they differ. No screen gets built until the FounderOS Glass component library lands.

## 1. What FounderOS 2.0 is

FounderOS 2.0 is a desktop app (Electron) where a business owner runs the company through agents, computers and one shared brain. It runs on Roberto's BusinessOS backend and on OptimalEngine. From GladOS it takes features and UI, but no code. `glados-private` is frozen and used read only, as a reference.

## 2. Stack

| Layer | Choice | Comes from |
|---|---|---|
| Desktop shell | Electron (TypeScript), node-pty terminal | BusinessOS `desktop/` (it is on Electron 28; upgrade before shipping) |
| Frontend | React 19 + TypeScript single-page app on Vite, FounderOS Glass components only | New |
| App backend | Go, PostgreSQL, Redis. Upstream `docs/openapi.yaml` covers only about 2% of the routes, so FounderOS writes its own contract (`docs/founderos/openapi.yaml`) | BusinessOS `desktop/backend-go/` |
| Brain | OptimalEngine (Elixir), HTTP on :4200 | OptimalEngine, bundled in BusinessOS |
| Content Lab backend | CINTEL backend (TypeScript, Postgres/Supabase) | `brodyautomates/contentintel` |
| Compute | MIOSA computers and sandboxes through the MIOSA SDK | `Miosa-osa` |

**Why React and not BusinessOS's Svelte frontend:**
- Almost every v1 module is custom: Studio, Content Lab, Funnel, Compute, Skills tree, Blueprint and the Knowledge tree. Each one already exists in React in GladOS, and BusinessOS's frontend has none of them.
- The UI is glass only, so every BusinessOS screen would be rebuilt anyway.
- The glass library spec, the Remotion motion kit and CINTEL are all React or TypeScript.
- The frontend can be swapped cleanly: Electron's `app://` loader doesn't care which framework built the files, and FounderOS writes its own API contract.

What we keep is the backend layering, which is the part that is properly built. The cost is that changes to BusinessOS's frontend no longer merge in; changes to its backend still do.

## 3. System map

```
Electron app
  React app (FounderOS Glass)
      |  HTTPS + WebSocket, one client generated from docs/founderos/openapi.yaml
      v
BusinessOS Go API ------------------------> OptimalEngine (Elixir, :4200)
  auth, workspaces, roles, members            knowledge, memory, search
  agents, skills registry, chats, approvals   brain files, retrieval, context
  computers registry, job queue
  usage and billing ledger
  connections, settings
  graph service (joins app state + OE)
      |                         |
      v                         v
CINTEL backend (TS)        MIOSA compute
  Content Lab                computers, sandboxes, render workers,
                             agent computer use
```

Rule: the React app talks only to the Go API, and Go is the one way in to OptimalEngine, CINTEL and MIOSA. That gives one place for auth, workspace isolation and usage metering.

## 4. Who owns which data

This keeps the BusinessOS `SYSTEM.md` rule: app state and knowledge never mix.

- **BusinessOS (Postgres)** holds users, workspaces, roles, agents, the skills registry and assignments, chats, approvals, the computers registry, Studio jobs and calendar, funnel records, the usage ledger, connections and settings.
- **OptimalEngine** holds knowledge, sources, brain files, memory, search and assembled context. Skill files are indexed here so search finds them.
- **CINTEL** keeps its own Postgres, linked to a workspace by id.
- **MIOSA** holds the machines themselves. BusinessOS stores only the registry, the assignments and the costs.

## 5. Modules (v1)

| # | Module | What it does | GladOS reference (read only) | Backend |
|---|---|---|---|---|
| 1 | Home (owner view) | The business at a glance: agent team map, what needs you (approvals), spend and billing this month, computers running, latest outputs. Quick actions: make a computer, add an agent | `/`, `/org`, `/usage` | Go (aggregates) |
| 2 | Studio | The video module and the first priority. A chat agent inside, a render queue, library, styles, footage, posting calendar, revisions by timestamp, a team page, and a choice of computer (MIOSA or your own Mac). Skills run inside the sandbox; the user only sees the chat | `/studio`, `/studio/queue`, `/studio/library`, `/studio/styles`, `/studio/team`, `/footage`, `/content-calendar`, `/editor/*` | Go (jobs, calendar) + MIOSA workers |
| 3 | Content Lab | Content intelligence on the full CINTEL backend | `/lab`, `/lab/radar`, `/lab/playbook`, `/lab/breakouts`, `/lab/creatorverse`, `/lab/ledger`, `/lab/studio`, `/creative-engine` | CINTEL service |
| 4 | Funnel | Journeys from lead to customer. Scope to confirm | `/funnel`, `/lead-magnets` | Go |
| 5 | Agents and Chat | Roster, agent pages, one-to-one chats, and a team chat where `@agent` targets an agent and otherwise the Conductor routes it. Approvals inline, activity feed | `/agents`, `/chats`; behaviour from Bennett-OS `docs/specs/agent-chat.md` | Go (agent runtime, see D3) |
| 6 | Compute | Make, start, stop and delete computers; assign them to agents, Studio or team members; live status; cost per computer | `/compute` | Go + MIOSA SDK |
| 7 | Brain | The OptimalEngine page: the Knowledge tree (§6), brain files (browse, upload, see what is indexed), and instant search in chat with cited answers | Replaces `/brain` and `/knowledge`. The G-brain radial is removed, not ported | OE through Go |
| 8 | Skills tree | Agents and their skills, a page per skill (what it does, who uses it, version, runs), and a skill builder | `/skills` | Go + OE |
| 9 | Blueprint | The system drawn from itself: machines, then groups, then things, compiled from the live registries | `/blueprint` (`lib/blueprint/compile`) | Graph service |
| 10 | Connections | Every tool shows Connected or Not configured, with a Set up link | `/integrations` | Go |
| 11 | Usage | Credits, and spend by agent, computer, module and person; budgets and caps; invoices | `/usage` | Go (ledger) |
| 12 | Settings | Workspace, members and roles, security, appearance (glass grounds), API keys | `/setup`, `/users` | Go |

## 6. One graph, four views

The Knowledge tree, Skills tree, Blueprint and the Home team map all draw the same things. We build one graph service and four views of it, not four separate graphs.

**Nodes:** company (the core), department, agent, skill, knowledge node, source or file, computer, person.

**Edges:**
- a department has agents
- an agent uses skills
- a skill reads knowledge
- knowledge cites sources
- an agent runs on a computer
- a person owns an agent

**Built by:** the Go graph service, from BusinessOS records plus the OptimalEngine topology. It is cached and served from one endpoint: `GET /graph?view=knowledge|skills|blueprint|team`.

| View | Shows | Starts from |
|---|---|---|
| Knowledge tree (Brain) | core, then departments, agents, skills, knowledge | Bennett's current `/brain` in Bennett-OS, glassified |
| Skills tree | agents and their skills, with depth by skill dependency | the same canvas, filtered |
| Blueprint | machines, groups, things | GladOS `/blueprint` |
| Team map (Home) | departments and agents with live status | the same canvas, compact |

**Knowledge tree starting point (Bennett's design):**
- **Current page.** Bennett-OS `app/brain/page.tsx` composes `BrainGraphView`, `KnowledgeGraph` (`lib/knowledge-graph.ts`), `BrainSatellites` and `BrainDump`.
- **Its core** is OptimalEngine, live on :4200 or else the latest snapshot.
- **What sits around the core:** departments, SOP tasks, workers and tools from Bennett's own records. Paperclip only supplies the inner board ring and the leads' status. The Stripe client roster is fetched but never drawn. Full numbers are in `research/04`.
- **Design history:** `docs/specs/gbrain-final-picture.md`, `gbrain-organic-tree.md`, `knowledge-graph-obsidian-core.md` and `knowledge-graph-humans-sops.md`. None of these has been read yet; that is the first task when this module is specced.

Changes from Bennett's design: add the skills layer between agents and knowledge, put every face on glass, and drop the GladOS G-brain page entirely.

## 7. UI rules

- Only FounderOS Glass components (`brodyautomates/glassmorphic-components-founderos`). No custom UI.
- GladOS house rules carry over:
  - Honest or absent: no fake data or fake "connected" states.
  - No emojis.
  - Every colour is a token.
  - A fresh install is blank by design.

## 8. Repo layout (proposed)

```
FounderOS-2.0/            private; seeded from BusinessOS history, `upstream` remote
  ARCHITECTURE.md         this file
  SYSTEM.md, AGENTS.md    BusinessOS constitution, kept and extended
  desktop/backend-go/     Go backend (upstream) + FounderOS packages in internal/founderos/
  frontend/               upstream Svelte app, not shipped, kept so upstream merges stay clean
  web/                    FounderOS React app
    modules/              home studio content-lab funnel agents compute brain
                          skills blueprint connections usage settings
    src/api/              client generated from docs/founderos/openapi.yaml
    components/ui/        FounderOS Glass registry items (shadcn add)
  desktop/                Electron shell, loads web/
  optimal-engine/         bundled (upstream)
  services/content-lab/   CINTEL backend (see D4)
  docs/openapi.yaml       API contract (upstream + FounderOS endpoints)
```

## 9. Suggested build order

Studio is the priority. It needs a thin slice of Compute (pick a computer, run a render) and of Agents (the chat agent), so those slices come just before it.

0. Seed the repo, get `make onboard` green, upgrade Electron.
1. When the glass library lands: the app frame (sidebar, Home skeleton), Settings and Connections. BusinessOS already has auth and workspaces.
2. Thin Compute and the Studio chat agent.
3. Studio.
4. Brain: the graph service, the Knowledge tree, brain files and search in chat.
5. Agents and Chat in full, plus the Skills tree.
6. Compute in full, Usage and billing, and the Home owner view (it needs data from everything above).
7. Content Lab (CINTEL service).
8. Funnel.
9. Blueprint.

## 10. Open decisions

| # | Decision | Default here |
|---|---|---|
| D1 | React frontend, or keep BusinessOS's Svelte one | **Decided 2026-11-22: React.** The glass library uses React + Base UI, skips GladOS adoption, and builds Studio's components first |
| D2 | Fork BusinessOS with an upstream remote, or consume it as a pinned dependency | Fork, until we know whether its backend has a module extension point |
| D3 | Where agents run: BusinessOS's agent runtime (if it has one) or a new FounderOS runtime | Unknown until BusinessOS `AGENTS.md` and `src/` are read |
| D4 | CINTEL as a separate service with its own Postgres, or merged into BusinessOS Postgres | Separate service first |
| D5 | Model access: which gateway, and whether users bring their own keys | Open |
| D6 | Whether the owner view is Home, or its own module | Home |
| D7 | Whether the Skills tree is a view of the Knowledge tree or its own canvas | Same canvas, its own sidebar entry |
| D8 | When to open source it, and the licence | Apache 2.0, inherited from BusinessOS |

## 11. To verify before speccing modules

- **BusinessOS:** `AGENTS.md`, the `src/` layout and where custom backend modules go, how much `docs/openapi.yaml` covers, and how far its agents, chat and onboarding are built.
- **OptimalEngine:** the search and retrieval API that instant search will call.
- **Bennett-OS:** the knowledge-graph specs listed in §6.
- **CINTEL:** the backend API.
- **MIOSA SDK:** the computer lifecycle (create, start, stop, cost).

## Changelog

- v1 (2026-11-22): sources and how each one fits (chat only).
- v2 (2026-11-22): Brody's module list, the owner view, Compute, the Skills tree, the Knowledge tree from Bennett-OS, a React frontend, and one graph with four views.
- v3 (2026-11-22): corrected from research/01 to research/05. The Go backend is in `desktop/backend-go/`, FounderOS writes its own API contract, and Bennett's tree sources are fixed. `SPEC.md` is now the build spec.
