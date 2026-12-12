# 02 Terminals widget: a Paradev-style workspace, and Import from Paradev / Orca

Research, 2026-12-10. Read only: nothing outside this folder was changed, and no secret, token or value from anyone's state files was read into this note (shapes and row counts only).

Sources: Paradev at `ParadevAI/Paradev` commit `0d1dedac` (2026-12-10), cloned to a scratch folder; Orca at `stablyai/orca` (GitHub API); this Mac's `~/.paradev`, `~/orca` and `~/Library/Application Support/Orca` (key shapes only); FounderOS `spec/modules/M06-compute.md`, `spec/modules/M05-agents-chat.md`, `docs/founderos/SETUP.md`, `desktop/src/main/terminal/*`, `web/src/modules/compute/ide/*`, `research/v3-miosa/ui/*`.

---

## 1. Licence

**Verdict: MIT. Copying, modifying and shipping Paradev code inside a closed, paid FounderOS is allowed. Nothing in the licence blocks a clone.**

- Repo: https://github.com/ParadevAI/Paradev (`github.com/superset-sh/superset` and `github.com/paradevai/paradev` both resolve to it).
- Licence file: https://github.com/ParadevAI/Paradev/blob/main/LICENSE.md, "MIT License, Copyright (c) 2025-2026 Superset Inc." GitHub detects it as `MIT`. The README says the same: "open source under the MIT License ... inspect, modify, and self-host it ... fork it".
- **What MIT allows:** use, copy, modify, merge, publish, distribute, sublicense and sell, in a commercial closed-source product.
- **What it requires:** keep the copyright and permission notice "in all copies or substantial portions". In practice that's a `NOTICE`/third-party licences entry in the FounderOS app and a header on any ported file. FounderOS already does this for Canopy (`services/canopy/UPSTREAM`, `NOTICE.md`), so the same pattern works.
- **What it doesn't give you (these are the limits):**
  1. **No trademark rights.** You can't call the feature "Paradev" or "Superset", or use their logos or agent icons as branding. A button that says "Import from Paradev" is fair descriptive use. A widget called "Paradev" is not.
  2. **No patent grant.** MIT has no explicit patent licence (Apache-2.0 has one). This is low risk, but it isn't nothing.
  3. **Third-party pieces inside the repo keep their own licences.** `apps/desktop/src/renderer/assets/card-brands/` is Apache-2.0 with a NOTICE. `.../url-link-provider/utils/url-parser/` is MIT (Microsoft). `packages/sdk/src/internal/qs/` is BSD-3-Clause. Carry those notices if you copy those files.
  4. **A CLA is in force** (`CLA.md`, adapted from the Apache ICLA). Superset Inc. holds broad rights to contributions, so it can relicense *future* versions. Code you copy from an MIT commit stays MIT forever, so pin the commit you port from (as Canopy does).
  5. **The paid features are services, not licences.** Relay, cloud workspaces and the API are in the repo under MIT, but running them means running your own infra. Their hosted relay isn't something you get.
- **Orca** (the other import source, §3.3): https://github.com/stablyai/orca, licence https://github.com/stablyai/orca/blob/main/LICENSE, "MIT License, Copyright (c) 2026 Lovecast Inc.". Same verdict.

---

## 2. How Paradev is built

A bun + turbo monorepo (`package.json`, `turbo.jsonc`, `bun.lock`), about 25,400 paths. Desktop app version `@superset/desktop` 2.0.16, the same version as the CLI on this Mac (`~/.paradev/bin/paradev --version` prints 2.0.16). Internally everything is still named `superset`.

### 2.1 Processes (the important part)

There are three local processes, and they're split so agents survive the UI going away:

| Process | Where | What it does |
|---|---|---|
| Desktop app | `apps/desktop` | Electron **44.10.0**, electron-vite, React 19, TanStack Router/Query/DB, tRPC over `trpc-electron`. It's only the UI. It starts and stops the host service (`apps/desktop/src/main/lib/host-service-coordinator.ts`, `host-service-manifest.ts`). |
| Host service | `packages/host-service` | A Hono server with tRPC and WebSockets (`src/app.ts`) and drizzle SQLite `host.db` (`src/db/schema.ts`). It owns projects, workspaces, terminal sessions, agent configs, ports, git watching, PRs, setup and teardown, and the relay tunnel. It's called by the desktop app, the CLI and the mobile app, often on mixed versions (`packages/host-service/AGENTS.md`: tRPC changes must be additive). Its endpoint and an auth token are in `~/.paradev/host/<orgId>/manifest.json`. |
| PTY daemon | `packages/pty-daemon` | A Node process (not Bun: "node-pty + Bun's tty.ReadStream don't get along", `src/main.ts`) that owns every PTY over a Unix socket. It survives app quit and app updates (`apps/docs/.../keep-agents-running.mdx`). An update uses `--handoff`: the old daemon passes its PTY master fds to a successor (`src/protocol/handoff.ts`). It keeps a per-session ring buffer (`--buffer-bytes`, 64 KB by default) and a snapshot (`src/SessionStore/snapshot.ts`). |

The PTY daemon's protocol (`packages/pty-daemon/src/protocol/messages.ts`): client messages `hello`, `open`, `input`, `resize`, `colors`, `close`, `list`, `subscribe`, `unsubscribe`, `prepare-upgrade`; server messages `hello-ack`, `open-ok`, `output`, `replay-complete`, `exit`, `closed`, `list-reply`, `error`, `upgrade-prepared`. Framing is in `framing.ts` and versioning in `version.ts`.

### 2.2 Terminal stack

- **The renderer uses xterm.js 6.1 beta** (`@xterm/xterm` 6.1.0-beta.315) with the webgl, fit, search, serialize, unicode11, image, ligatures, clipboard and progress addons (`apps/desktop/package.json`).
- **PTYs come from node-pty 1.2.0-beta.14**, running inside the PTY daemon.
- **The host keeps a server-side headless xterm per terminal** (`@xterm/headless`, `packages/host-service/src/terminal/headless-xterm.ts`, `terminal-mode-tracker.ts`). That lets it hand a reconnecting client a correct screen snapshot rather than only raw bytes (`terminal.send-snapshot`, `terminal.seq-catchup` tests).
- **Paradev doesn't use tmux.** Its own marketing positions it as a tmux alternative (`apps/marketing/content/compare/tmux-alternatives-for-ai-agents.mdx`).
- **Environment hygiene:**
  - `packages/host-service/src/terminal/env-strip.ts` takes a denylist of the keys the desktop injects out of the shell environment.
  - `clean-shell-env.ts` and `shell-launch.ts` pick the login shell.
  - `shell-ready-evidence.ts` learns when the prompt is ready, so an agent command isn't typed before the shell is up.

### 2.3 Panes, tabs and splits

- **Layout model.** `packages/panes/src/types.ts` defines it. A `LayoutNode` is either `{type:"pane", paneId}` or `{type:"split", direction, first, second, splitPercentage}`, which makes it a binary split tree. A `Tab` holds `{layout, panes, activePaneId}`, and a `WorkspaceState` holds `{version:1, tabs, activeTabId}`. Panes have a `kind` (terminal, chat, browser, file, diff, page and so on).
- **Rendering.** `react-mosaic-component` and `react-resizable-panels`, with drag-to-merge tabs (`terminal-integration.mdx`).
- **Persistence (v2).** Layouts are stored per workspace in a renderer-side TanStack DB `localStorage` collection, `v2-workspace-local-state-<orgId>` (`apps/desktop/src/renderer/routes/_authenticated/providers/CollectionsProvider/collections.ts`). That means they live in Chromium storage under `~/Library/Application Support/Superset`, not in a file you can read.
- **Scripting.** The CLI exposes layouts as JSON through `paradev panes list --workspace <id> --json` (`apps/docs/content/docs/cli/cli-reference.mdx`).

### 2.4 Workspaces and worktrees

From `apps/docs/content/docs/superset-model.mdx` and `workspaces.mdx`:

- **Project:** a repo checkout on a host, from a local folder or a Git URL. It's host-owned, so there's no org-wide listing. On this Mac the checkouts live in `~/.paradev/projects/<name>` (all 18 `repo_path`s point there).
- **Workspace:** the `host.db` `workspaces.type` column takes three values:
  - `worktree`: a git worktree on its own branch at `<worktrees path>/<project>/<branch>`, by default `~/.paradev/worktrees/`.
  - `session`: a project-less, git-initialised scratch folder under `~/.paradev/sessions`.
  - `local`: the main checkout itself.
- **Only tracked files reach a new worktree.** Setup scripts copy `.env` and the like.
- **Branch names** are generated from the prompt and renamed only while the branch is unpushed.
- **Lifecycle:** deleting a workspace archives it and can restore it later. Board columns come from agent state plus PR state (Idle, Working, Needs attention, Finished, In review, Merged, Deleted).
- **Import of other tools' worktrees is built in** (`packages/host-service/src/projects/external-worktrees/sources.ts`). It knows the default roots of Conductor (`~/conductor/workspaces`), T3 Code (`~/.t3/worktrees`), **Orca (`~/orca/workspaces`)**, emdash, claude-squad (`~/.claude-squad/worktrees`), Cursor (`~/.cursor/worktrees`), herdr and paseo. It adopts worktrees in place (nothing is copied) and only adopts ones that have a branch checked out. It's MIT, so this file can be ported as is.

### 2.5 Agent launching

- **Agent configs are rows in `host.db` `host_agent_configs`:** `preset_id, label, command, args_json, prompt_transport (argument|stdin), prompt_args_json, env_json, resume_args_json, fork_args_json, icon_id`.
  - Presets on this Mac: claude, amp, codex, gemini, mastracode, opencode, omp, pi, copilot, vibe, kimi, grok, cursor-agent, droid, polygraph, kiro, agy, fx and hermes (19).
  - Fork args use a `{sessionId}` placeholder (`agent-integration.mdx`).
- **Status comes from wrappers and hooks, not from proxying.**
  - `packages/agent-setup` writes wrapper scripts into `~/.paradev/bin/` (claude, codex, cursor-agent, gemini and others are present on this Mac), which go first on the terminal's `PATH`. Source files: `agent-wrappers-*.ts`, `shell-wrappers.ts`.
  - It also merges lifecycle hooks into each agent's own config (`managed-json-hooks.ts`, `managed-toml-block.ts`, `notify-hook.ts`; scripts land in `~/.paradev/hooks/`).
  - "It never touches model traffic" (`superset-model.mdx`).
- **Binding and resume:** `terminal_agent_bindings` maps `terminal_id → agent_id, agent_session_id, transcript_path`, so a dead terminal can be resumed (`claude --resume <id>`) or forked.
- **The built-in chat is separate** (`packages/chat*`, `host/<org>/chat.db`).

### 2.6 Config files

- **Legacy, still read: `.paradev/config.json`** (or `.superset/config.json`): `setup[]`, `teardown[]` and `run[]` arrays plus `cwd`. Overrides come from three places:
  - `config.local.json` next to it (gitignored).
  - A per-user override at `~/.paradev/projects/<absolute repo path>/config.json`.
  - A script fallback: `.paradev/setup.sh`, `teardown.sh` or `run.sh`.

  Priority is user override, then worktree, then repo, merged per key (`setup-teardown-scripts.mdx`).
- **New: `.paradev/config.toml`.** Paradev's own repo uses it (`.paradev/config.toml`), and the schema is `packages/shared/src/project-config/schema.ts`, loaded in `packages/host-service/src/runtime/setup/project-config-toml.ts`. It has:
  - `[install]`, `[setup]` and `[archive]` phases, each `{run, cwd}` with `.cloud` and `.local` overrides.
  - `[terminals.<name>]` with `{run, default, cwd}`, which replaces the old single `run`.
  - `[ports.<name>]` with `{default, label, preview}`, at most 13 previews.
  - `[mcp]` with `{enabled, allow = ["name@marketplace"]}`.
- **Env vars given to scripts and terminals:** `SUPERSET_ROOT_PATH`, `SUPERSET_WORKSPACE_NAME`, `SUPERSET_WORKSPACE_PATH`, plus `PARADEV_*` copies.
- **Port labels:** `.paradev/ports.json` maps `{ports:[{port,label}]}`.

### 2.7 Ports and preview

- **Paradev doesn't allocate ports.** It discovers listening ports from each workspace's process tree (`packages/port-scanner`: `scanner.ts`, `procfs.ts`, `port-manager.ts`) and groups them by workspace. From a port you can kill the process, jump to the owning terminal, or open it in the in-app browser (Electron with Chrome extensions, `electron-chrome-extensions`).
- **Remote ports** are forwarded through `packages/host-service/src/ports/forward-mux-route.ts` (`ports.mdx`).
- **Deterministic port ranges** are left to setup and teardown scripts.

### 2.8 Cloud and multi-host

- **The host service binds 127.0.0.1** and registers with **Paradev Relay** (`apps/relay`, `packages/host-service/src/tunnel/`), so phones, other desktops and automations can reach it.
- **Remote access:** turn it on in desktop Settings, or run `paradev start --daemon` on a dedicated box. Headless hosts use `SUPERSET_API_KEY` (`remote-access.mdx`).
- **Bring Your Own Cloud:** a Linux host in your account; traffic goes over the relay (`bring-your-own-cloud.mdx`).
- **Cloud workspaces** (paid, Team or Ultra): one sandbox per workspace, built from an "environment" (up to 20 repos, variables, a region, an optional snapshot). Sizes run from small (2 vCPU) to 2xlarge, and agent keys are deliberately ignored in favour of the user's sign-in (`cloud-workspaces.mdx`, `packages/sandbox`).

### 2.9 State storage

| File | Role |
|---|---|
| `~/.paradev/host/<orgId>/host.db` | v2 source of truth on a host: projects, workspaces, terminal_sessions, host_agent_configs, terminal_agent_bindings, pull_requests, tags |
| `~/.paradev/host/<orgId>/chat.db` | chat content |
| `~/.paradev/local.db` | v1 desktop DB (drizzle): projects, workspaces, worktrees, settings, tasks and others. **Empty on this Mac**, already migrated (`v1_migration_state`) |
| `~/.paradev/app-state.json` | desktop UI state: legacy single-window `tabsState`, theme, hotkeys |
| `~/.paradev/window-state.json`, `windows-state.json` | window geometry per org |
| Chromium localStorage under `~/Library/Application Support/Superset` | v2 pane layouts (§2.3) |
| Cloud Postgres (`packages/db`, `apps/api`) | orgs, users, tasks, sync |

---

## 3. Import formats on this Mac

Shapes only. Types are shown, never values.

### 3.1 Paradev / Superset

- **`~/.superset` is a symlink to `~/.paradev`** (made 2026-11-05; `legacy-home-move.json` records `{from, to}`). MIOSA's "Review Superset setup" and "Review Paradev setup" buttons therefore read the same file.
- **`~/.paradev/app-state.json`:**
  ```
  { tabsState: { tabs: [], panes: {}, activeTabIds: {}, focusedPaneIds: {}, tabHistoryStacks: {} },
    tabsStateByWindow: {}, v1AgentSessions: {},
    themeState: { activeThemeId, customThemes[], systemLightThemeId, systemDarkThemeId },
    hotkeysState: { version, byPlatform: { darwin, win32, linux } },
    lastRunVersion }
  ```
  **The tabs are empty.** In Paradev 2.x this file holds only the legacy single-window layout (`apps/desktop/src/main/lib/window-state/window-state.ts`: "app-state.json holds exactly one `tabsState` from the single-window era"). **An importer that reads only `app-state.json`, as MIOSA's does, finds nothing for a current Paradev user.**
- **`~/.paradev/host/<orgId>/host.db`** is the useful source. Row counts on this Mac:

  | Table | Rows |
  |---|---|
  | projects | 18 (17 not deleted; 12 with a `repo_url`) |
  | workspaces | 98: 24 `worktree`, 67 `session`, 7 `local`; 69 not archived |
  | terminal_sessions | 406 (88 `active`) |
  | host_agent_configs | 19 (all `env_json` empty here) |
  | terminal_agent_bindings | 361 |
  | pull_requests | 1 |

  Columns worth importing:
  - `projects(id, name, repo_path, repo_url, repo_owner, repo_name, color, icon, worktree_base_dir, deleted_at)`
  - `workspaces(id, project_id, worktree_path, branch, name, type, archived_at, last_activity_at)`
  - optionally `host_agent_configs(preset_id, label, command, args_json, prompt_transport, resume_args_json, fork_args_json)`
- **`~/.paradev/local.db`** is the v1 schema: `projects(main_repo_path, name, color, default_branch, ...)`, `worktrees(path, branch, base_branch, ...)`, `workspaces(type, branch, name, worktree_id, ...)`, and `settings.terminal_presets`. It has 0 rows here, but it's the right source for an older install.
- **Other files:** `windows-state.json` is `[{key, orgId, state:{x,y,width,height,isMaximized,zoomLevel}}]`. `agent-hooks.json` is `{disabledAgentIds[]}` and `disabled-skills.json` is `{disabledSkillIds[]}`.
- **Directories:** `projects/` (24 entries, repo checkouts), `worktrees/` (20), `sessions/` (46), `bin/` (agent wrappers), `hooks/`, `plugins/mcp-ledger.json`.
- **Never read (credentials or content):**
  - `auth-token.enc`, `terminal-host.token`, and `host/*/manifest.json` (it contains `authToken`)
  - `chat.db`, `resources.jsonl` (19 MB) and `daemon.log`
  - `host_agent_configs.env_json`, `settings.agent_custom_definitions`
  - every `.env*` file inside the checkouts. `~/.paradev/projects/glados/.env.local` exists, for example.
- **A stable interface exists.** `paradev projects list --json` (`{id,name,repo,path}[]`), `paradev workspaces list --json` and `paradev panes list --workspace <id> --json` are documented contracts (`cli-reference.mdx`), whereas the DB schema is internal and migrates often. They need the CLI signed in. The panes command needs the Paradev desktop app running.

### 3.2 Cursor (MIOSA's third button)

MIOSA reads `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`, a SQLite key-value store. Not inspected here because it's out of scope and it holds auth items. If it's ever imported, read only the recently-opened-folders key and nothing else.

### 3.3 What "Orca" is

**Orca is `stablyai/orca`** (https://orca.dev, MIT, Copyright 2026 Lovecast Inc.). It's an Electron desktop app (`electron` 45.6.1, `node-pty`, `@xterm/xterm` 6.1 beta with a headless xterm), and it's a direct Paradev competitor: one git worktree per agent, "run a fleet of bots with your own subscription", plus desktop, mobile and a remote runtime. Paradev ships a migration guide for it (`apps/docs/content/docs/migrate-from-orca.mdx`) and an import source for it (§2.4). Other projects named "orca" (`orca-cli/orca` with `orca.toml`) don't fit this context.

**Orca is installed-in-data-only on this Mac.** `/Applications/Orca.app` is absent, the data was last touched 2026-07-29, and there's 1 repo, 1 project and 1 worktree.

- **`~/orca/projects/<name>`** holds repo clones. **`~/orca/workspaces/`** is the default worktree root.
- **`~/Library/Application Support/Orca/orca-profile-index.json`** is `{schemaVersion, activeProfileId, profiles:[{id, name, avatar{kind,initials,color}, kind, createdAt, updatedAt, lastOpenedAt}]}`.
- **`.../profiles/<profileId>/orca-data.json`** (plus rotating `.bak.0` to `.bak.4`) is the registry. Top-level keys:
  - `repos[]`: `{id, path, displayName, badgeColor, upstream, addedAt, kind, externalWorktreeVisibility, projectHostSetupMethod}`
  - `projects[]`: `{id, displayName, badgeColor, kind, sourceRepoIds[]}`
  - `projectHostSetups[]`: `{projectId, hostId, repoId, path, setupState, setupMethod}`
  - `projectGroups[]`, `folderWorkspaces[]`
  - `worktreeMeta`: a map keyed `"<repoId>::<worktree path>"` to `{displayName, comment, linkedIssue, linkedPR, linkedLinearIssue, ..., isArchived, isPinned, sortOrder, lastActivityAt, workspaceStatus, projectId, hostId}`
  - `workspaceSession`: `{tabsByWorktree{<key>:[{id, ptyId, worktreeId, title, customTitle, sortOrder}]}, unifiedTabs, tabGroups, tabGroupLayouts, terminalLayoutsByTabId{<tabId>:{root:{type, leafId, ...}, activeLeafId, ptyIdsByLeafId}}, ...}`
  - `automations[]`: `{name, prompt, agentId, runContext{projectId, repoId, path}, rrule, timezone, enabled, ...}`
  - `automationRuns[]`, `sshTargets[]`
  - `settings` (159 keys)
  - `ui`, `onboarding`, telemetry buckets
- **Secrets inside the same file.** `settings` contains **`opencodeSessionCookie`** (a credential), **`codexManagedAccounts[]`** (`email`, `managedHomePath`, `providerAccountId`) and `httpProxyUrl`. An Orca importer must allowlist `repos`, `projects` and `worktreeMeta`, and must never load or forward `settings`.
- **Never read:**
  - `orca-e2ee-keypair.json`, `daemon/*.token`, `orca-devices.json`, `Cookies`
  - `codex-accounts/`, `codex-runtime-home/`
  - `terminal-history/<key>/output.log` (raw terminal output, which can contain anything a shell printed)
- **Configs:** Orca puts per-repo scripts in `orca.yaml` (`scripts.setup`, `scripts.archive`, `defaultTabs[{title, command}]`, `worktree.sharedDirectories`) and `.worktreeinclude`. Env vars are `ORCA_ROOT_PATH` and `ORCA_WORKTREE_PATH`. Paradev's guide gives the exact mapping to its own config, and the same mapping works for FounderOS.

---

## 4. What FounderOS 2.1 already has

| Piece | Where | What it gives a Paradev-style widget |
|---|---|---|
| Electron PTY core | `desktop/src/main/terminal/pty-manager.ts` | `PtyCore`: node-pty 1.1.0, loaded lazily (a native load failure is reported, not fatal); spawn, write, resize, kill and killAll by id; never logs input or output. Electron 45.4.1. |
| This Mac's terminal IPC | `desktop/src/main/terminal/local-pty.ts`, `env.ts` | `fos:local-pty:{available,create,input,resize,kill}` with a sender check and **local operator mode** (loopback, non-production, `X-FOS-Operator` secret, install operator). `cwd` must realpath inside home. Main picks the shell and ignores the renderer's shell and env. 8 PTYs per window, 64 KB per input. Env scrubbing lives in `env.ts`. |
| Terminal view and session | `web/src/modules/compute/ide/term.ts`, `terminal.tsx` | A `TermSession` abstraction over **two transports** (M06's exec WebSocket, or `window.fos.local.pty`), drawn with `@xterm/xterm` ^6.0.0 and addon-fit, 5,000 lines of scrollback. This is the seam a widget plugs into. |
| Cloud terminal | M06 §5.2 `GET /computers/:id/exec/stream` | WebSocket; the client sends `stdin`, `resize` and `close`; the server sends `stdout`, `stderr`, `exit`, `error` and `close`. Manager role and up. Also `/files` with ETag `If-Match`. Up to 5 terminal tabs per computer (SETUP, "The IDE"). |
| This Mac IDE | `/compute/this-mac` | Electron PTY plus an editor rooted at the FounderOS home folder, operator only. |
| BusinessOS desktop Terminal | SETUP "The desktop" | Electron PTY in the desktop window. In a browser it says "This terminal runs in Compute." |
| Canopy | `services/canopy/` (Apache-2.0, `Miosa-osa/canopy` @ `dfc4ec5`) | A Phoenix backend on 127.0.0.1:9190 with **terminals, agent runtimes, sessions, scrollback and live runs**, proxied at `/canopy`, operator only. Keys are pushed from Connections. It overlaps the widget's backend more than any other piece. |
| Machine registry | M06 §6.4 | An `own_machine` row per Mac, plus a watcher. Imported paths are machine-specific, so they should hang off this row. |

**Decisions already on record that a Paradev clone reverses:**
- SETUP, "Desktop app": "The app has no local agent runner: upstream's was never wired after W01-SEC-05a and was deleted in W01-SEC-15c."
- M05 §10, out of scope: "External runtimes (Claude Code, Codex, Hermes, OSA)" and "Paperclip, Superset and any permission-bypass flag."
- The local shell is operator-only (D8, CR4), and the hosted build (`-tags fos_hosted`) has no local PTY.

**Why porting is cheap:** the FounderOS web stack is React 19 plus TanStack Router (`web/package.json`), which is the same stack as Paradev's renderer.

---

## 5. Recommendation

### 5.1 Build approach: rebuild on FounderOS's seams, and port four MIT modules

**Don't fork Paradev wholesale.** It's a 25k-path monorepo with its own auth, org model, cloud API, relay, chat and billing, and none of that fits FounderOS's Go server, workspaces, Connections, or the operator-mode security model. **Do keep FounderOS's PTY gate and `TermSession`**, and port the pieces that are hard to get right:

| Port (MIT, pin `0d1dedac`, add a NOTICE) | Why |
|---|---|
| `packages/pty-daemon` (protocol, Server, SessionStore, handoff) | The one feature FounderOS lacks that defines the product: **terminals that survive window close, app quit and app update**, with replay on reattach. Today a FounderOS PTY dies with its window. Run it as a child Electron main starts, on a 0600 Unix socket, behind the same operator gate. |
| `packages/panes/src/core` + `types.ts` | A small, tested split-tree model: tabs, splits, ratios, merge. The UI can use FounderOS kit components. |
| `packages/port-scanner` | Listening ports per workspace from the process tree, with kill and "open in browser". |
| `packages/host-service/src/projects/external-worktrees/*` and `packages/shared/src/project-config/*` | The import detector for 8 tools (Orca included), and the `.paradev/config.toml`/`.json` schema and resolver. Imported projects then keep their setup, run and terminal scripts with no rewrite. |

**Build new (small):**
- A **workspace = git worktree per agent** service in Electron main: `git worktree add` under `~/FounderOS/worktrees/<project>/<branch>`, run setup and teardown, and set `SUPERSET_*`/`PARADEV_*` plus `FOUNDEROS_*` env vars so existing scripts work.
- **Agent presets** as data: command, args, prompt transport, resume and fork args, seeded from Paradev's list. No env values.

**Don't port:**
- `packages/agent-setup` wrappers and hooks. They rewrite `~/.claude`, `~/.codex` and other agent configs, which is a high blast radius, and "it works in Paradev" isn't a safety argument. Start with status read from the PTY (OSC/bell, process tree) and add opt-in hooks later.
- The relay, tunnel, cloud workspaces and chat. FounderOS already has M06 (cloud) and M05 (chat).

**Cloud panes** are the same pane kind on a different transport: M06's exec stream through the existing `TermSession`. That gives the widget "local and cloud in one grid", which is what MIOSA's Terminals screen shows (`research/v3-miosa/ui/_raw/01b-terminals-cloud.md`).

**Canopy is a real alternative.** It already has terminals, runtimes and scrollback behind a proxy. Decide on one terminal engine before building; two would duplicate PTY ownership. (§5.3, Q2.)

Suggested order:
1. A local grid with splits and the persistent daemon, operator only.
2. Worktree workspaces and config scripts.
3. Agent presets, launch and resume.
4. Cloud panes over M06.
5. The importer.

### 5.2 Import design: "Import from Paradev / Orca"

**Where it runs.** Electron main only, in local operator mode. The renderer gets a preview list, never file access. The hosted build has no importer.

**Sources, in order:**

| Source | Read | Fields (allowlist) |
|---|---|---|
| Paradev CLI (if present and signed in) | `paradev projects list --json`, `paradev workspaces list --json`, optionally `paradev panes list` | as the CLI emits them |
| Paradev v2 `host.db` (fallback) | SQLite opened `mode=ro`, discovered via `~/.paradev/host/*/host.db`. Never open `manifest.json`. | `projects`: name, repo_path, repo_url, color, default/worktree base; `workspaces`: name, branch, worktree_path, type, archived_at |
| Paradev v1 `local.db` | same, `mode=ro` | `projects.main_repo_path, name, color, default_branch`; `worktrees.path, branch` |
| `~/.paradev/app-state.json` | JSON | `tabsState` only, for v1 layouts (empty on current installs) |
| Orca | `orca-profile-index.json`, then `profiles/<active>/orca-data.json` | `repos[].{path, displayName, badgeColor}`, `projects[].{displayName, sourceRepoIds}`, `worktreeMeta` keys (path) plus `{displayName, isArchived, isPinned}` |
| Disk truth for all | `git worktree list --porcelain` in each repo, and Paradev's 8 default worktree roots | path, branch, HEAD (detached worktrees are skipped, as Paradev does) |
| Repo config | `.paradev/config.toml`/`.json`, `.superset/config.json`, `orca.yaml` | `setup`/`archive`/`run`/`terminals`/`ports` commands, shown to the user before first run |

**Mapping:**
- A Paradev project or Orca repo becomes a FounderOS **terminal project**: name, colour, repo path, remote URL and default branch, tied to this Mac's `own_machine` row (M06 §6.4).
- Each worktree, session or local workspace becomes a FounderOS **terminal workspace**: path, branch and kind. Archived ones are off by default.
- Paradev agent configs become FounderOS presets with command and args only.
- Layouts are imported only when the CLI returns them. Otherwise each workspace opens with one terminal.

**Behaviour.**
- Everything is imported by reference: nothing is copied, moved or deleted, and setup doesn't run (Paradev's own default).
- The user reviews before saving, as in MIOSA's "Review ... setup" and "Save setup (N)" flow.
- Each row records its source (`paradev-v2`, `paradev-v1`, `orca`, `disk`) and the source id, so re-import is idempotent.
- Paths must realpath inside home, exist, and be git worktrees.

**Safety (non-negotiable):**
- Allowlist fields per source. Never read a whole object and then drop keys, because Orca's `settings` holds a session cookie and account emails.
- Never open: `.env*`; `auth-token.enc`, `*.token` and `manifest.json`; `chat.db`; `resources.jsonl`; logs; `terminal-history/*`; `orca-e2ee-keypair.json`; `Cookies`; `codex-accounts/` and `codex-runtime-home/`. Never read Cursor's `state.vscdb` beyond the recent-folders key.
- Never import `env_json`, agent account data, proxy URLs or SSH targets.
- Agent sign-ins aren't migrated. Agents use their own `~/.claude` and `~/.codex` as they already do.
- Open SQLite read-only, and never in WAL-checkpointing write mode. If Paradev is running, read anyway (WAL readers are safe) and never write.
- Log counts, never paths or names, to telemetry.

### 5.3 Open questions

1. **Product call:** does the Terminals widget overturn M05 §10 ("External runtimes ... out of scope", "Superset ... out of scope") and the deleted local agent runner? It needs an explicit decision and a security review. It's an operator-only, local-shell feature by nature.
2. **One engine:** port Paradev's `pty-daemon`, or make Canopy (already vendored, with terminals and scrollback) the backend and build only the UI?
3. **Persistence scope:** should agents keep running after FounderOS quits (Paradev's default), with a "Quit completely" escape hatch?
4. **Agent status:** add hook installation into agents' configs (Paradev's method) as opt-in, or stay with PTY-only signals?
5. **Where import rows live:** Postgres per FounderOS workspace, or local only? Paths are per machine.
6. **Panes from Paradev v2** are only reachable through the CLI while the app runs. Is "projects and worktrees only" good enough?
7. **Is Orca worth a button?** This Mac has one Orca repo, untouched since 2026-07-29. A generic "Import worktrees from other tools" built on Paradev's 8-source detector covers Orca, Conductor, Cursor and the rest for the same cost.
8. **Naming:** the widget can't be called Paradev (trademark). "Import from Paradev" as a source label is fine.

---

Sources: [Paradev repo](https://github.com/ParadevAI/Paradev) · [Paradev LICENSE.md](https://github.com/ParadevAI/Paradev/blob/main/LICENSE.md) · [Paradev CLA](https://github.com/ParadevAI/Paradev/blob/main/CLA.md) · [Orca repo](https://github.com/stablyai/orca) · [Orca LICENSE](https://github.com/stablyai/orca/blob/main/LICENSE) · [orca.dev](https://orca.dev) · [Better Stack guide to Orca](https://betterstack.com/community/guides/ai/orca-ai.md)
