# FounderOS 2.0

This repo is FounderOS 2.0: a desktop app (Electron) where a business owner runs the company with agents, computers and one shared brain. It's a local fork of BusinessOS (fork base `upstream/main` `7b55da3`), with 12 modules on the BusinessOS Go backend, the bundled OptimalEngine, the Content Lab service (`services/content-lab/`) and MIOSA compute, drawn with the FounderOS Glass library. It has no hosted remote, and nothing here is pushed.

- [`docs/founderos/SETUP.md`](docs/founderos/SETUP.md): prerequisites, first run, every env var, fakes and live spend, services, tests and gates, the desktop app, the component library, upstream merges, troubleshooting.
- [`SPEC.md`](SPEC.md): the build spec (v1.2, 2026-11-22), with module specs in `spec/modules/`.
- [`BUILD-LOG.md`](BUILD-LOG.md): every item's state, date and proof. [`BLOCKERS.md`](BLOCKERS.md): what's waiting, and on what.

Quick start: `FOS_HEADLESS=1 make fos-dev`, then `scripts/fos/dev-verify`, then open `http://127.0.0.1:5300`: no sign-in on a local install, it opens straight on Home as the install's owner. `FOS_SIGN_IN=1` in `desktop/backend-go/.env` brings back accounts and sign-in (tests, hosted installs, a Mac shared between people). Stop with `make fos-stop`.

**Containers only.** `make fos-box` runs the same server (Go API, OptimalEngine, Postgres, Redis) in Docker, with only Docker and Node on the Mac, then opens the app against it; see [SETUP.md](docs/founderos/SETUP.md#or-run-the-server-in-containers-make-fos-box).

**Desktop workspace (glass).** [`workspace/`](workspace/README.md) is a second Electron app: the glass desktop with Build (a canvas of chats, terminals, machines and the agent map), Terminal, Apps, Agents, Memory and Computers, one theme for all of it (a photo, a glass color, transparency and light-to-dark sliders) and per-project canvases. `cd workspace && npm install && npm start` (Node 22.13 or newer, macOS). It sits beside the FounderOS 2.0 app in `desktop/` and replaces nothing; its Apps and agent data read from a FounderOS operator server at `FOUNDEROS_URL`, see its README.

**Wallpaper examples.** Choose [Pandemonium or Roman Triumph](web/wallpapers/) in **Settings > Appearance** on the web or **Build > Theme** in the desktop workspace. Each device keeps its own choice. Both sliders keep their current settings.

Upstream's BusinessOS README follows. The screenshots are this repo's current app, on its demo workspace.

---

# BusinessOS

**Give your business and its agents a place to work.**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.26-00ADD8.svg)](https://go.dev)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-2-FF3E00.svg)](https://kit.svelte.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6.svg)](https://typescriptlang.org)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

<p align="center">
  <img src=".github/assets/founderos-brain.jpg" alt="FounderOS Brain: the company's files arranged around its agents, by department" width="100%">
  <br>
  <em>A local-first desktop for the work, knowledge, people, and agents inside a business.</em>
</p>

BusinessOS is an open-source operating layer for running a business.
It gives each organization a place to model its work through isolated workspaces, purpose-built modules, apps, windows, roles, teams, and operational records.

Optimal Engine supplies governed knowledge, memory, search, and context.
BusinessOS supplies the interface where people and agents use that context to perform work.

Follow verified updates in the [public commit history](https://github.com/Miosa-osa/BusinessOS/commits/main/).
Read [how public development history works](docs/public-development.md) for the publication process and history baseline.

## What You Get

- A real desktop environment with draggable, resizable, and persistent module windows.
- A local Go backend with PostgreSQL, Redis, authentication, workspace isolation, roles, and teams.
- A bundled Optimal Engine for governed knowledge, memory, search, and agent context.
- A real local terminal surface powered by a PTY, xterm.js, and your own shell environment.
- A foundational module map for operations, knowledge, relationships, projects, tasks, communication, and integrations.
- A custom-module builder for shaping the system around how your business actually works.
- A clean first workspace with no sample company, fake clients, or private MIOSA data.

BusinessOS is a foundation, not a pretend finished business.
The shell and core primitives are present, but the meaning, records, workflows, policies, and specialized modules come from your organization.

<table>
  <tr>
    <td width="50%">
      <img src=".github/assets/founderos-agents.jpg" alt="FounderOS Agents: the roster, what each agent is doing and what needs your review" width="100%">
      <br>
      <sub><b>Agents.</b> The roster, what each agent is doing and what needs your review.</sub>
    </td>
    <td width="50%">
      <img src=".github/assets/founderos-chat.jpg" alt="FounderOS Chat: the team thread, with each message routed to the right agent" width="100%">
      <br>
      <sub><b>Chat.</b> The team thread, with each message routed to the right agent.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src=".github/assets/founderos-funnel.jpg" alt="FounderOS Funnel: leads, revenue and the pipeline, stage by stage" width="100%">
      <br>
      <sub><b>Funnel.</b> Leads, revenue and the pipeline, stage by stage.</sub>
    </td>
    <td width="50%">
      <img src=".github/assets/founderos-content-lab.jpg" alt="FounderOS Content Lab: your posts against your normal, breakouts and a daily brief" width="100%">
      <br>
      <sub><b>Content Lab.</b> Your posts against your normal, breakouts and a daily brief.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src=".github/assets/founderos-studio.jpg" alt="FounderOS Studio: the render queue and the machines working through it" width="100%">
      <br>
      <sub><b>Studio.</b> The render queue and the machines working through it.</sub>
    </td>
    <td width="50%">
      <img src=".github/assets/founderos-usage.jpg" alt="FounderOS Usage: token burn across every machine, day by day" width="100%">
      <br>
      <sub><b>Usage.</b> Token burn across every machine, day by day.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src=".github/assets/founderos-compute.jpg" alt="FounderOS Compute: cloud computers, sandboxes and your own Macs" width="100%">
      <br>
      <sub><b>Compute.</b> Cloud computers, sandboxes and your own Macs.</sub>
    </td>
    <td width="50%">
      <img src=".github/assets/founderos-skills.jpg" alt="FounderOS Skills: every skill the agents have, by domain" width="100%">
      <br>
      <sub><b>Skills.</b> Every skill the agents have, by domain.</sub>
    </td>
  </tr>
</table>

## Start Here

The supported source-development path is:

```bash
git clone https://github.com/Miosa-osa/BusinessOS.git
cd BusinessOS
make onboard
```

`make onboard` performs the complete first run:

1. Checks every required tool and reports exact installation guidance.
2. Creates local environment files without replacing existing configuration.
3. Initializes an isolated PostgreSQL cluster under `.run/`.
4. Creates the local BusinessOS database when it is absent.
5. Starts isolated Redis and Optimal Engine services.
6. Installs frontend and desktop dependencies.
7. Builds and starts the Go backend, SvelteKit frontend, and Electron shell.
8. Verifies database migrations, schema health, service readiness, and the desktop process.

The first run downloads dependencies and Electron, so it takes longer than later starts.

When verification finishes, open `http://localhost:5273/register` and create a local account.
No Google credentials, hosted account, or MIOSA subscription is required.
BusinessOS creates a clean local workspace with the foundational module map but no example company, client records, tasks, messages, calendar events, or private data.

The empty workspace is intentional.
Start with the business, decide what each module needs to mean, and add records or purpose-built modules as the operating model becomes explicit.

### What the first run creates

The onboarding flow creates only the infrastructure required to begin:

- One local user account that you register yourself.
- One organization and one workspace owned by that account.
- Workspace roles, membership, settings, and the foundational module map.
- Empty operational tables ready for your real data.
- A clean local Optimal Engine data directory.

It does not seed a CRM, calendar, inbox, projects, tasks, conversations, clients, or example knowledge.

### Build modules from the business

Open a foundational module to start defining that part of the organization.
If a custom module has not been implemented yet, BusinessOS shows an intentional unshaped-module screen instead of a raw 404.

A useful module starts with a real responsibility, workflow, or decision boundary:

1. Name the business capability in the language your organization uses.
2. Decide which people and agents work inside it.
3. Define the records, states, policies, and outcomes it owns.
4. Connect the existing tools that already participate in that work.
5. Build only the interface and automation that capability requires.

Use an existing foundational route as the implementation reference, then follow the repository standards in [Contributing](CONTRIBUTING.md).

## Prerequisites

Use the versions declared by the repository where possible.

| Tool | Required version | Purpose |
| --- | --- | --- |
| Node.js | 22 or newer | Frontend and Electron |
| pnpm | 9.15.4 | Frontend package manager |
| Go | 1.26.2 | Backend |
| PostgreSQL | 14 or newer | Operational database |
| Redis | 7 or newer | Cache, sessions, and coordination |
| Elixir and Mix | Current stable | Bundled Optimal Engine |
| Python | 3 | Detached local process launcher |

On macOS:

```bash
brew install node@22 go postgresql@16 redis elixir python
corepack enable
corepack prepare pnpm@9.15.4 --activate
```

Do not start global PostgreSQL or Redis services for BusinessOS.
The launcher runs isolated instances on repository-specific ports.

## Daily Development

```bash
make dev-local           # Start the stack
make dev-local-verify    # Prove every required service is healthy
make dev-local-status    # Show service state and ports
make dev-local-logs      # Follow application logs
make dev-local-restart   # Restart after pulling changes
make dev-local-stop      # Stop services and preserve data
```

For a browser-only or headless development session, use `BUSINESSOS_HEADLESS=1 make dev-local`.

Default local endpoints:

| Service | URL |
| --- | --- |
| Frontend | `http://localhost:5273` |
| Backend | `http://localhost:8801` |
| Optimal Engine | `http://localhost:4200` |
| PostgreSQL | `127.0.0.1:25432` |
| Redis | `127.0.0.1:26379` |

Edit `.env.dev` to change local ports.
The launcher synchronizes those values into generated frontend and backend environment files.

## Local Data

Local runtime state lives under `.run/`.
It is ignored by Git and preserved across normal stops and restarts.

Do not delete `.run/pgdata` to fix a startup problem.
That directory contains the local PostgreSQL database.

The backend owns the migration ledger.
Do not manually apply individual migration files or replay `schema.sql` against an existing database.

Use:

```bash
make db-schema-check
make check-schema
```

## Authentication and Team Access

A clean local installation can create and use local accounts without shared secrets.

Google sign-in and Google integrations require OAuth credentials supplied out-of-band.
Never commit OAuth credentials, API keys, database credentials, or generated environment files.

The canonical Google authentication callback is:

```text
http://localhost:8801/api/auth/google/callback
```

Tool integrations have their own exact callback URLs.
See [Team Onboarding](docs/development/TEAM_ONBOARDING.md) before configuring them.

## Connect Optimal Engine

The launcher uses an engine already running on port `4200` when one is available.
Otherwise, it starts the bundled engine with clean local data under `.run/optimal-engine-data`.

Inside BusinessOS:

1. Open **Settings**.
2. Select **Optimal Engine**.
3. Choose the built-in local engine or configure an existing engine URL.
4. Test the connection.
5. Select the engine workspace mapped to the BusinessOS workspace.

BusinessOS must never bundle Roberto's private OptimalOS data.
Each downloaded installation starts with its own clean local engine.

## Architecture

```text
Electron desktop shell
        |
SvelteKit frontend :5273
        |
Go backend :8801
   |             |
PostgreSQL     Redis
   |
Optimal Engine :4200
```

Core directories:

```text
desktop/             Electron shell and Go backend
workspace/           Glass desktop workspace (Build, Terminal, Apps, Agents, Memory, Computers)
frontend/            SvelteKit application
optimal-engine/      Optimal Engine subtree and SDKs
workspaces/          Workspace templates and private projections
docs/                Architecture, development, deployment, and operations
scripts/             Setup, verification, build, and release automation
```

## Tests

```bash
make test-dev-local-launcher
make test-backend
make test-frontend
make check-schema
```

Before handing work to another developer, run:

```bash
make dev-local-verify
make test
```

## Docker

Docker is an alternative deployment-shaped development path.
It is not the primary Electron development workflow.

```bash
make setup
make status
make logs
make down
```

## Documentation

- [Documentation Index](docs/README.md)
- [Developer Quick Start](docs/development/DEVELOPER_QUICKSTART.md)
- [Team Onboarding](docs/development/TEAM_ONBOARDING.md)
- [Common Issues](docs/development/COMMON_ISSUES.md)
- [Local Runtime SOP](docs/operations/businessos-local-runtime-sop.md)
- [Workspace and Engine Routing](docs/WORKSPACE_ENGINE_ROUTING.md)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)

## Repository Policy

This is the public open-source FounderOS repository.
It is generated from the product source through a governed projection that removes private workspace data, credentials, hosted billing controls, and internal administration surfaces.

Licensing terms for redistributed components must be confirmed before publishing a release.
