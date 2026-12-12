# T Terminals

Version 1.0, written 2026-12-10. Part of FounderOS 2.2 (`spec/v3/SPEC.md`). Phase P2; the daemon spike (T-01 to T-09) may start in P1 on its own branch and merges in P2 (SPEC §5). Migrations 320 to 329. Decisions D45 and D46; run rules 2 and 7. Contracts K1, K2, K5, K7 and K10 (`spec/v3/CONTRACTS.md`).

Paths are relative to `~/projects/FounderOS-2.0`. `bgo/` is `desktop/backend-go/`. "The research" is `research/v3-canvas/02-terminals-paradev.md`. "Paradev" means `ParadevAI/Paradev` at commit `0d1dedac` (MIT, Copyright 2025-2026 Superset Inc.). MIOSA's Terminals screen is `research/v3-miosa/ui/_raw/01b-terminals-cloud.md` and `ui/work-app.md` §1.1 and §2.

---

## 1. Purpose

**Brody's intent, in his words** (brief, 2026-12-10):
> "widget 2 on the left is going to be terminals. basically a paradev clone, and exactly as roberto has it here. i want a full paradev build out (it's open source so you can go look at the architecture here) and i love miosa's ui. i also need an import from orca or paradev button that somehow is going to get all my projects from there and pull them in here."

And on 2026-12-10, on local harnesses: "yes, operator-only" (D45).

**The real problem.** A 2.1 terminal dies with its window. Agents run for hours, so the terminal has to outlive the window, the app and an update, and the founder has to see every agent's state at a glance. Brody's work already lives in Paradev (18 projects, 98 workspaces), so it has to come across in one click without FounderOS touching a secret.

**What T delivers:**
1. **One terminal engine** (D46): Paradev's PTY daemon, ported, run by Electron main on a 0600 Unix socket behind the 2.1 operator gate. Sessions survive window close, app quit and app update, and reattach to the same screen.
2. **The Terminals page:** projects, workspaces, tabs, splits and a status board (Idle, Working, Needs attention, Finished), with MIOSA's structure drawn in Glass.
3. **Terminal windows on the canvas** for C's `terminal_local` and `terminal_cloud` kinds, with level of detail so 8 live terminals hold the canvas budget.
4. **Worktree workspaces** with the repo's own setup, teardown and run scripts, shown to the user before they first run.
5. **Ports and previews**, **agent presets** as data, and **harness launch, resume and fork** on the user's own subscriptions (D45), with status read from the PTY only.
6. **Cloud terminals** over M06's exec stream, Move to cloud and Pull to local, and a view-only mirror for sharing (D48).
7. **Import from other tools:** Paradev, Orca and Paradev's 8-source worktree detector, read-only, by reference, with a secret-file canary that proves nothing on the never-read list is opened.

**Done when:** the P2 gate in SPEC §5 passes: agents survive close, quit and update; the import finds Brody's 18 projects and 98 workspaces read-only with the canary untouched; the harness threat-model tests pass; K10 conformance passes.

---

## 2. Ownership

### 2.1 T owns (creates or edits)

| Path | What |
|---|---|
| `desktop/src/main/pty-daemon/**` | New. The ported daemon: `protocol/` (`messages.ts`, `framing.ts`, `version.ts`, `handoff.ts`), `Server.ts`, `SessionStore/` (ring buffer, `snapshot.ts`), `main.ts`. Every file keeps Paradev's MIT header. `UPSTREAM` records repo, commit `0d1dedac`, licence and fetch date, as `services/canopy/UPSTREAM` does |
| `desktop/src/main/terminals/**` | New. `supervisor.ts` (spawn, socket, handoff, quit), `client.ts` (daemon client), `ipc.ts` (`fos:term:*`), `env.ts` (hygiene), `shell-ready.ts`, `worktrees.ts`, `config/` (resolver, ported schema), `scripts.ts`, `ports/` (ported scanner), `presets.ts`, `harness/` (launch, quoting, resume, fork), `status/` (classifier), `importer/**` |
| `desktop/src/main/terminal/local-pty.ts`, `env.ts`, `pty-manager.ts` | Edits: `fos:local-pty:*` moves onto the daemon (T-12); `buildPtyEnv` gives way to T's env (T-10); the PTY core is used only by the daemon |
| `desktop/scripts/stage-pty-daemon.sh` | New. Builds the daemon bundle and stages the pinned Node runtime into `resources/pty-daemon/<platform>-<arch>/` |
| `web/src/modules/terminals/**` | New. `panes/core/**` (ported `packages/panes` core and `types.ts`), `page/` (the Terminals page), `board/`, `window/` (the canvas renderer slot), `import/` (the review sheet), `ports/`, `presets/` |
| `web/src/app/routes/terminals/**` | New. `/terminals` and `/terminals/$workspaceId` |
| `web/src/modules/compute/ide/term.ts` | Edit: a third transport, `daemonSession` (T-14). The two 2.1 transports stay as they are |
| `bgo/internal/founderos/terminals/**` | New Go package: store, routes, import commit, presets, config approvals, mirror, `terminal.status` events |
| `bgo/internal/database/migrations/320_*.sql` to `327_*.sql` | §5. 320 to 326 land in P2; 327 (the `fos_share` policy) lands in P4 after M's 315. 328 and 329 held in reserve |
| `docs/founderos/openapi/terminals.yaml` | New fragment (§6) |
| `scripts/fos/terminals/**` | `import-dry-run` (T-47), `branding-check` (T-51) |
| Tests | `desktop/src/main/pty-daemon/**/*.test.ts`, `desktop/src/main/terminals/**/*.test.ts`, `desktop/tests/electron/terminals-*.spec.ts`, `desktop/tests/fixtures/import-homes/**`, `web/src/modules/terminals/**/*.test.ts(x)`, `web/tests/e2e/terminals-*.spec.ts`, `web/tests/e2e/mocks/terminals.ts` |

### 2.2 Shared, edited by agreement

- `desktop/src/preload/index.ts`: `window.fos.term` only. Every `fos:term:*` channel is listed in `window.fos`, so W01's `desktop/src/main/ipc/registry.test.ts` stays true.
- `desktop/src/main/index.ts`: one call registering the supervisor and `fos:term:*`.
- `desktop/forge.config.ts`: the daemon resources and the Node runtime as extra resources. **The fuses do not change** (`RunAsNode` stays `false`).
- `bgo/internal/founderos/compute/relay.go`: one read-only tee on the exec stream's output for the mirror (T-40). M06's frames and roles are unchanged.
- `bgo/internal/founderos/founderos.go`: register `terminals`.
- `THIRD_PARTY_NOTICES.md` (new at the repo root if no workstream has made it yet): T's rows (§3.14).
- `contracts/import/records.json` fixtures and `contracts/conformance` K10 checks: T writes them, the coordinator commits them (SPEC run rule 3).
- `docs/founderos/SETUP.md`: a new "Terminals (2.2)" section, and the two stale lines in §10.1 conflict 5 and 6.

### 2.3 T must not touch

- `services/canopy/**`, `desktop/src/main/canopy/**`, `bgo/internal/founderos/canopy/**`. Canopy stays as 2.1 left it and owns no canvas terminal (D46).
- `web/src/canvas/**` (C's engine and window chrome). T fills the renderer slot through C's kind registry and nothing else.
- `spec/v3/CONTRACTS.md` and `contracts/**/*.json`. T proposes (§7).
- M's room hub, projection and share routes. T supplies the mirror's source; M decides who sees it.
- `desktop/src/main/agents/runner.ts` (§10.1 conflict 5). S-H-18 deletes it in P2 (SPEC CR50); T neither wires nor edits it.
- `desktop/src/main/security/**` (S). T calls S's modules (§3.9, §3.12) and never copies them.
- Any harness's own config: `~/.claude/**`, `~/.codex/**`, and every other agent's dot folder. T writes nothing there, ever (D45).
- `web/src/components/ui/**` (the installed kit) and the kit repo. Gaps are library requests (§8).
- Upstream's host terminal: `bgo/internal/terminal/**`, `bgo/internal/handlers/terminal.go`. It stays at 404.

---

## 3. Design

### 3.1 The daemon

**Port.** `packages/pty-daemon` at `0d1dedac`: the protocol, `Server`, `SessionStore`, the ring buffer, the snapshot and `--handoff`. The protocol is kept message for message (research §2.1):
- Client: `hello`, `open`, `input`, `resize`, `colors`, `close`, `list`, `subscribe`, `unsubscribe`, `prepare-upgrade`.
- Server: `hello-ack`, `open-ok`, `output`, `replay-complete`, `exit`, `closed`, `list-reply`, `error`, `upgrade-prepared`.
- FounderOS adds no message types. `hello` carries the protocol version from `version.ts` and the daemon token (below); a version mismatch answers `error` and starts the upgrade path below.

**Sessions.**
- Each session holds a 64 KB ring buffer (Paradev's `--buffer-bytes` default) and a headless xterm (`@xterm/headless`, 1,000 lines of scrollback) fed with the same bytes.
- `subscribe` answers with a serialized screen (`@xterm/addon-serialize`), then the ring's bytes after the snapshot's sequence number, then `replay-complete`, then live `output`. Every `output` carries a monotonic `seq`, so a client can prove nothing was skipped.
- Limits: 64 live sessions per daemon; 64 KB per `input`; `cols` 2 to 500 and `rows` 1 to 300 (the 2.1 clamps in `local-pty.ts`).
- The daemon never logs input or output bytes. Its log records message types, session ids and exit codes only.

**Where it runs.**
- Electron main's supervisor (`terminals/supervisor.ts`) starts it on first need, and only after the operator check (W13 §4.2) passes for the calling window.
- It is spawned **detached** (own process group, `unref()`), so it outlives Electron main. Its stdio goes to `~/FounderOS/run/pty-daemon.log` (0600).
- **Runtime:** a pinned Node 22 LTS binary staged with the app, and node-pty rebuilt for that Node's ABI. Not `ELECTRON_RUN_AS_NODE`: the packaged app sets the `RunAsNode` fuse to `false` (`desktop/forge.config.ts`, checked by `tests/electron/packaged/fuses.spec.ts`), and `utilityProcess` children die with the app (Q-T-1).
- Before spawning, main checks the daemon bundle's SHA-256 against the value compiled into main, because the bundle lives outside the integrity-checked asar.
- The hosted build (`-tags fos_hosted`) and the web app outside Electron have no daemon code path.

**Socket.**
- `FOS_PTY_DAEMON_SOCKET`, default `~/FounderOS/run/pty.sock`. The run folder is 0700 and the socket 0600.
- The supervisor refuses a socket path that is a symlink or owned by another uid, and replaces a stale socket that answers no `hello` within 1 s.
- **Token** (S §6, H10): `hello` carries a 32-byte token read from `~/FounderOS/run/pty.token` (0600), compared in constant time. A wrong or missing token closes the connection with no reply. The token never enters a child's env. The daemon opens no TCP socket.
- Only Electron main connects. The renderer never sees the socket; it talks to main over `fos:term:*` IPC.
- The boundary is the OS user: any process running as Brody can read the token file and reach a 0600 socket, as it could already open a shell. This is written into S's harness threat model (Q-S-2).

**Lifetime.**
- **Window close:** a canvas window closes to `docked` (K1) and its session keeps running. A Terminals tab closes its panes only on Close tab, with a confirm when a harness is running.
- **App quit:** the daemon keeps running (Paradev's default, Q-T-2). The next launch connects to the existing socket and reattaches every pane.
- **Quit completely** (app menu, and the Terminals More menu): closes every session, then the daemon.
- **Idle:** a daemon with no sessions for 10 minutes exits.
- **Update:** the new app's supervisor finds an older daemon by `hello`, sends `prepare-upgrade`, and the ported `handoff.ts` passes each PTY master to a successor started from the new bundle. The shell processes keep their pids.
- **Crash or reboot:** sessions end. Rows move to `exited` with reason `daemon_stopped`, and panes say "This terminal ended when the terminal service stopped." with Open new shell. Nothing pretends to be running.

### 3.2 Shell start and environment

**Environment (T-10).** 2.1's `buildPtyEnv` copies all of `process.env` and `local-pty.ts` deletes 5 named keys. T replaces that with an allowlist base plus a strip list, for every daemon session:
- **Base allowlist:** `HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH` (via `terminalPath`), `LANG`, `LC_*`, `TERM=xterm-256color`, `COLORTERM=truecolor`, `TMPDIR`, `SSH_AUTH_SOCK`, `__CF_USER_TEXT_ENCODING`. The login shell (`-l`) then loads the user's own profile, so their own variables come back from their own files.
- **Strip list** (applied last, even to allowlisted names): every key with prefix `FOS_`, `CANOPY_`, `OPTIMAL_`, `ELECTRON_`, `VITE_`, `GLADOS_`, `npm_`; and `NODE_OPTIONS`, `DATABASE_URL`, `SESSION_SECRET`, plus every key main loaded from `~/Library/Application Support/FounderOS/server/.env`. Paradev's `env-strip.ts` denylist is ported into the same list.
- **Workspace variables** (set after stripping): `FOUNDEROS_ROOT_PATH`, `FOUNDEROS_WORKSPACE_NAME`, `FOUNDEROS_WORKSPACE_PATH`, and the same three as `SUPERSET_*` and `PARADEV_*` so existing scripts run unchanged. Scripts from `orca.yaml` also get `ORCA_ROOT_PATH` and `ORCA_WORKTREE_PATH`.
- **No FounderOS-held key** (Connections, model providers) ever reaches a shell or a harness. Harnesses sign in with their own login (D45).

**Shell.** The login shell from `pickLoginShell` (zsh, bash, sh or fish, listed in `/etc/shells`), `cwd` realpath inside home. Unchanged from 2.1.

**Shell-ready (T-11).** Ported from `shell-ready-evidence.ts`. A command is typed only after one of:
- an OSC 133 `A` prompt mark;
- 300 ms of quiet after the first output;
- a 5 s cap, after which the pane says "The shell is slow to start." and types anyway.
FounderOS never edits a shell rc file to add prompt marks.

### 3.3 The session seam

- `web/src/modules/compute/ide/term.ts` gains `daemonSession(term, ev, size, sessionId?)` beside `execSession` and `localSession`. It opens or attaches through `window.fos.term`, writes the snapshot first, then output. `detach()` unsubscribes without killing.
- **One engine (D46, T-12):** `fos:local-pty:*` (This Mac in Compute, and the BusinessOS desktop window's Terminal) moves onto the daemon. Its contract stays: those PTYs still end when their window closes or navigates. After T-12, main's `ptyCore` spawns nothing; only the daemon spawns PTYs.
- Cloud panes are the same pane kind on `execSession` (M06 §5.2).

### 3.4 Panes and tabs

- **Port** `packages/panes/src/core` and `types.ts` into `web/src/modules/terminals/panes/core/`: a binary split tree (`{type:"pane", paneId}` or `{type:"split", direction, first, second, splitPercentage}`), `Tab {layout, panes, activePaneId}`, `WorkspaceState {version:1, tabs, activeTabId}`. Paradev's core tests are ported with it.
- **Pane kinds:** `terminal` only in 2.2. Chats, browsers, files and diffs are canvas windows, not panes.
- **Limits:** 16 panes per tab, 32 tabs per workspace.
- **Drawn** with the kit's `resizable` (nested groups) and `tabs`. Tabs drag to reorder and rename on double-click.
- **Keys** (only while a terminal has focus): New terminal ⌘T, Split right ⌘D, Split down ⇧⌘D, Close pane ⌘W, focus ⌘[ and ⌘].
- **Persistence:** one `WorkspaceState` per terminal workspace in `fos_term_layouts` (at most 64 KB). Panes hold session ids, never paths.

### 3.5 The Terminals page

MIOSA's structure (research ui §2), drawn in Glass with kit tokens only:

| Region | What's there |
|---|---|
| Left list | Projects, then their workspaces, then sessions. Each session shows a status dot, where it runs ("This Mac" or the machine's name), the harness label and the age. Search, group and sort |
| Header | Local or Cloud (N), Machine (cloud shows vCPU, memory and disk), Starting folder, Resume, Set up (the import and project sheet), Tools, More (Quit completely, guide, details) |
| Tab strip | Tabs per workspace, New terminal, Split right, Split down, Copy context, Move to cloud or Pull to local, Share (cloud only; local shows "Only on this Mac", not a toggle) |
| Body | The pane tree, or the **Board**: four columns, Idle, Working, Needs attention, Finished, one card per session, moving only on `terminal.status` events |
| Ended pane | "The program ended." with Open new shell |

- **Copy context** copies the last 200 lines of the screen plus the folder name and branch to the clipboard. It sends nothing anywhere.
- **Honest or absent:** with no operator mode, the page shows cloud terminals only, and the Local toggle reads "Local terminals open in the FounderOS app on this Mac." With no cloud machine, Cloud shows Not configured with a Set up link.
- **Demo workspace:** the scripted terminal (`bgo/internal/founderos/terminal`, `Scripted`). No daemon session is ever opened.

### 3.6 Terminal windows on the canvas

- T registers the renderer for `terminal_local` (`ref_type: pty_session`) and `terminal_cloud` (`ref_type: exec_session`) in C's registry. A window holds one tab: its pane tree and its sessions.
- **Level of detail.** C's `assignLod` (C §3.7) picks each window's level, with C's zoom thresholds and C's `webgl` budget from `budgets.json`. T only decides how each level draws:

| C level | Drawn as |
|---|---|
| hot | xterm with `@xterm/addon-webgl` |
| warm | xterm with the DOM renderer, subscribed |
| cold, frozen | no xterm; the daemon subscription dropped (`unsubscribe`); the last serialized screen drawn as static HTML in the kit `terminal` frame |

- A cold window becoming warm subscribes again and gets snapshot plus ring, so it shows the current screen, not the cold one.
- A WebGL context loss falls back to DOM for that window and frees its hot slot.
- Status dots and the Needs you tray (C) still update for cold windows, because status events don't need a subscription.

### 3.7 Projects, worktree workspaces and scripts

**Projects.** A folder that realpaths inside home, exists and is a git repo. It holds name, colour, remote URL and default branch, and is tied to this Mac's `own_machine` row (M06 §6.4; Q-T-8). Path columns are returned only to an operator request from the same machine (Electron main adds `X-FOS-Machine-ID` beside the operator header); everyone else gets `null`.

**Workspaces.** Three kinds, as in Paradev:
- `worktree`: `git worktree add -b <branch> <FOS_WORKTREES_DIR>/<project-slug>/<branch-slug> <base>`. Branch names are slugs of the title, at most 48 characters, with `-2`, `-3` on collision.
- `session`: a git-initialised scratch folder under `FOS_WORKTREES_DIR/_sessions/`.
- `local`: the project's main checkout.
- Delete archives (runs teardown, after approval) and can restore. Removing a worktree with uncommitted or unpushed work asks first and names the count of changed files.

**Config sources**, in this order, the first family found wins:
1. `.paradev/config.toml` (the schema in `packages/shared/src/project-config/schema.ts`, ported).
2. `.paradev/config.json`, merged per key with `config.local.json` beside it.
3. `.superset/config.json`, merged the same way.
4. `orca.yaml` (`scripts.setup`, `scripts.archive`, `defaultTabs`), mapped by Paradev's `migrate-from-orca` table.
5. `.paradev/setup.sh`, `teardown.sh`, `run.sh`.
- Used: `setup`, `teardown` or `archive`, `run`, `[terminals.<name>]` (`run`, `default`, `cwd`), `[ports.<name>]` (`default`, `label`, `preview`; at most 13 previews), and `.paradev/ports.json`.
- Ignored: `[mcp]` (it configures the harness, which T never touches) and `.cloud` overrides.
- A config file whose realpath is on the never-read list (§3.12), or outside the repo, is refused.

**Shown before first run (T-27).** The Set up sheet lists every command exactly, with its phase and the file it came from. Nothing runs until the operator approves. Approval is stored against the SHA-256 of the resolved commands; any change asks again. Scripts run in a visible pane in the workspace, with §3.2's environment. Import never runs scripts.

### 3.8 Ports and previews

- **Port** `packages/port-scanner` (`scanner.ts`, `port-manager.ts`; the macOS path uses `lsof -nP -iTCP -sTCP:LISTEN` on the session's process tree). It never allocates ports.
- Listening ports are grouped by workspace and labelled from config. The scan runs every 2.5 s while the Terminals page or a terminal window is visible, and every 10 s otherwise. A listener outside a session's tree is never shown.
- **Actions:** jump to the owning terminal; kill the process (confirm, names the command); **Preview**, which opens a `browser_embed` window on `http://127.0.0.1:<port>` next to the terminal. A loopback preview is never shown to a guest (P-T-3).

### 3.9 Presets and harnesses (D45)

**Presets are data** (`fos_term_presets`, K10 `Preset`): label, command, args, prompt transport (`argument` or `stdin`), prompt args, resume args, fork args, and session-id args. There is no env field anywhere, in the table or the schema.
- **Seeds:** Paradev's 19 preset ids (claude, amp, codex, gemini, mastracode, opencode, omp, pi, copilot, vibe, kimi, grok, cursor-agent, droid, polygraph, kiro, agy, fx, hermes), command and args only. The research recorded ids, not args, so each seed's args are copied from Paradev's preset source at `0d1dedac`, and a seed whose harness isn't installed shows "Not installed" instead of a launcher.
- **Labels** are plain text (for example "Claude Code"). No harness logo or Paradev icon is imported or drawn (Q-T-11).
- **No permission bypass.** The validator rejects any argument on S's one bypass-flag list (`desktop/src/main/security/bypass-flags.ts`, S-H-04: the skip-permissions flags, the approval-and-sandbox bypass flag, yolo-style aliases and the bypass permission mode), in any argv position and as `--flag=value`, in seeds, imports and edits (M05 §10; Q-T-4). This file names no flag literally, so `TestNoPermissionBypassFlags` needs no row for it.

**S's modules.** T's launcher calls S's `desktop/src/main/security/` modules and keeps no copy of them: `bypass-flags.ts` (above), `binary-resolve.ts` (the harness binary's realpath, H5, S-H-07) and `harness-policy.ts` (the cwd rule and the operator check, H2 and H6, S-H-03 and S-H-08).

**Launch** (SPEC CR67). Workspace, preset and an optional prompt. T opens a pane whose program is S's H4 form: `<shell> -l -c '"$@"; exec "$SHELL" -l' fos-harness <abs-bin> <args…>`. The login shell loads the owner's profile, the harness gets its arguments as argv, and when the harness exits the pane drops into a normal login shell. Nothing is ever typed into a shell.
- `argument`: the prompt is quoted by a per-shell quoter (POSIX single quotes for zsh, bash and sh; fish's rules for fish). NUL is refused; other control characters are escaped.
- `stdin`: the prompt is typed into the harness after its own first quiet period.
- When the harness exits, the user is back at their shell.

**Resume and fork.**
- Where a preset has session-id args, T generates a UUID, passes it at launch and stores it on the session row. Resume uses resume args and fork uses fork args, with `{sessionId}` filled.
- Without them, Resume runs the preset's "latest in this folder" args and says so in its label.
- T never reads a harness transcript or session file to find an id.

**Status from the PTY only (T-36).** The daemon classifies each session from bytes and the process tree, never from a timer alone and never from hooks:

| Status | Rule |
|---|---|
| Working | a harness process (preset command basename) is in the foreground process group, and output arrived in the last 8 s |
| Needs attention | BEL, OSC 9 or OSC 777 notify arrived after the user last focused the pane; or the harness exited non-zero |
| Finished | was Working, then 8 s with no output and the harness still in the foreground, or it exited with 0; and the user hasn't focused the pane since |
| Idle | anything else; focusing a Finished or Needs attention pane makes it Idle |

- Changes go out as `terminal.status` (P-T-2) on the workspace stream, member only.
- **Hooks into harness configs** (Paradev's `agent-setup`) are not ported and not built. Turning them on is Q-T-3, default off.

**Who may launch.** Only a window in local operator mode, with `FOS_HARNESSES=on`. A launch request that carries a guest actor, or comes from a run whose root prompt came from a guest (K5 `allow_prompting`), is refused at T's boundary whatever A asks (T-35).

### 3.10 Cloud terminals

- Cloud panes use M06's exec stream unchanged (manager and up, 5 per person per machine).
- Where the machine has `tmux`, the shell starts inside `tmux new -A -s fos-<session id>`, so a dropped stream reattaches. Without it, a dropped stream ends the session and the pane says so (Q-T-10).
- **Move to cloud** continues the work, it doesn't move a process (Q-T-9). It needs the workspace's branch pushed; with unpushed commits it shows the count and the exact `git push` line and stops. Then it opens a cloud pane on the chosen machine, clones or fetches the remote, checks out the branch, and offers to relaunch the same preset with Resume. The local session stays until the user closes it.
- **Pull to local** opens a local pane in the project's checkout or a new worktree on the cloud workspace's branch after `git fetch`.

### 3.11 Sharing (D48, run rule 7)

- `terminal_local` is never shareable (K2). A link for it is refused, and the projection omits it, title and position included.
- `terminal_cloud` shares as a **view mirror**: the guest gets snapshot, output and exit, and nothing else. Any guest frame other than `ping` closes the socket with 4400. Revocation closes it within 1 s (K5.6). There is no control role.
- **Share with workspace** (cloud only, default off) lets other members see the same mirror in their list. Input stays with the session's owner.

### 3.12 The importer

**Where it runs.** Electron main only, in local operator mode. The renderer gets a K10 `Preview` and row choices over IPC, never file access. The hosted build has no importer. `FOS_IMPORT_SOURCES` (default `paradev,orca,detector`) picks the sources.

**Sources, in order:**

| # | Source | Read | Fields (allowlist) | K10 source |
|---|---|---|---|---|
| 1 | Paradev CLI, if `~/.paradev/bin/paradev` exists | `paradev projects list --json`, `workspaces list --json`, `panes list --workspace <id> --json`; 10 s timeout each, stderr dropped, a non-zero exit is "skipped: cli_unavailable" | `id, name, repo, path`; workspace `id, project, path, branch, type`; panes as `WorkspaceState` | `paradev-v2` |
| 2 | `~/.paradev/host/*/host.db` | better-sqlite3 `readonly`, `fileMustExist`; fixed SQL statements only; never `SELECT *`; never `manifest.json` beside it | `projects(id, name, repo_path, repo_url, color, worktree_base_dir, deleted_at)`; `workspaces(id, project_id, worktree_path, branch, name, type, archived_at)`; `host_agent_configs(preset_id, label, command, args_json, prompt_transport, prompt_args_json, resume_args_json, fork_args_json)` | `paradev-v2` |
| 3 | `~/.paradev/local.db` | as 2 | `projects(id, main_repo_path, name, color, default_branch)`; `worktrees(id, path, branch)`; `workspaces(id, type, branch, name, worktree_id)` | `paradev-v1` |
| 4 | `~/.paradev/app-state.json` | streaming picker | `tabsState` only (v1 layouts; empty on current installs) | `paradev-v1` |
| 5 | Orca: `~/Library/Application Support/Orca/orca-profile-index.json`, then `profiles/<activeProfileId>/orca-data.json` | streaming picker | index `activeProfileId`; `repos[].{id, path, displayName, badgeColor}`; `projects[].{id, displayName, sourceRepoIds}`; `worktreeMeta` keys (path) plus `{displayName, isArchived, isPinned}` | `orca` |
| 6 | Disk | `git worktree list --porcelain` in each found repo | path, branch, HEAD; detached worktrees skipped | `disk` |
| 7 | Paradev's detector (`external-worktrees/sources.ts`, ported) | directory listing of the 8 roots: `~/conductor/workspaces`, `~/.t3/worktrees`, `~/orca/workspaces`, emdash, `~/.claude-squad/worktrees`, `~/.cursor/worktrees`, herdr, paseo | adopted worktrees with a branch checked out | `detector` |
| 8 | Repo configs | §3.7 resolver | commands, shown in review | (local only, not K10) |

- CLI and `host.db` records share source `paradev-v2` and Paradev's ids, so they dedupe.
- The **streaming picker** tokenises JSON bytes and materialises only allowlisted paths. A skipped subtree (Orca's `settings`, `sshTargets`, `automations`, `workspaceSession`) is skipped by bracket matching and is never decoded into a string. The read buffer is zeroed after use.

**One door (S I1, I2).** Every importer read goes through S's `read-guard.ts`, with S's `import-allow.json` (the allowlist per source) and `never-read.json` (below). T's importer imports both files from `desktop/src/main/security/` and keeps no copy (S-I-11). It never imports `fs` or a SQLite driver directly (semgrep `fos-ts-importer-raw-fs`).

**Never read** (from the research, verbatim in substance; held as data in S's `never-read.json`, and the guard checks each candidate's realpath against it before any open):
- Paradev: `auth-token.enc`, `terminal-host.token`, `host/*/manifest.json` (holds `authToken`), `chat.db`, `resources.jsonl`, `daemon.log`, the column `host_agent_configs.env_json`, the setting `settings.agent_custom_definitions`, every `.env*` inside the checkouts.
- Orca: `orca-e2ee-keypair.json`, `daemon/*.token`, `orca-devices.json`, `Cookies`, `codex-accounts/`, `codex-runtime-home/`, `terminal-history/*/output.log`, and the `settings` object of `orca-data.json` (it holds `opencodeSessionCookie`, `codexManagedAccounts[]` with emails, and `httpProxyUrl`).
- Cursor: `state.vscdb`, not opened at all in 2.2 (Q-T-7).
- Generic: any `*.token`, `*.log`, `Cookies`, `.env*`, and any file outside the 8 sources above.

**Never imported:** env values, tokens, cookies, emails or account data, proxy URLs, SSH targets, agent sign-ins, icons. Harnesses keep using their own `~/.claude` and `~/.codex`.

**Behaviour.**
- By reference: nothing is copied, moved or deleted, and no setup script runs.
- Every path must realpath inside home, exist, and be a git worktree (or the repo itself). Failures appear in `skipped` with a reason.
- The review sheet ("Import from other tools") lists sources with counts, then rows with checkboxes. Deleted projects and archived workspaces are found but unchecked. Save commits the ticked rows as K10 records to Go.
- Re-import is idempotent on `(machine_id, source, source_id)`. A name or branch change updates the row; nothing is deleted because it vanished from the source.
- SQLite is opened read-only and never checkpoints. A locked or unreadable file is skipped with its reason; it is never copied.
- Telemetry and the activity log get counts per source and per skip reason, never a path or a name.

### 3.13 Harness threat-model hooks into S

S writes the threat model (D45). T commits to the controls below and exports their tests as `npm --prefix desktop run test:harness-threats`, which S's gate runs:

| Threat | T's control | Test |
|---|---|---|
| A guest or remote caller gets a shell | operator gate per IPC call; `terminal_local` never shareable; mirror is output only | T-13, T-39, T-40 |
| A guest prompt reaches a local harness through the Conductor | guest-rooted launch refused at T's boundary | T-35 |
| FounderOS secrets leak into a shell or harness | allowlist env and strip list | T-10 |
| FounderOS edits a harness's config | no writer exists; fs spy over a fixture home | T-33 |
| A preset disables the harness's permission checks | bypass-flag validator | T-30 |
| A prompt escapes into the shell | argv-only launch in S's H4 form (CR67), hostile corpus | T-31 |
| The importer reads a secret | never-read list, allowlist fields, canary | T-43, T-44 |
| A tampered daemon bundle runs as the user | hash check before spawn | T-04 |

### 3.14 Licence and notices (run rule 2)

- Every ported file keeps Paradev's MIT header and gains a line naming FounderOS's changes.
- `THIRD_PARTY_NOTICES.md` gets one row per ported package, in the same commit as the port: `packages/pty-daemon`, `packages/panes` (core and types), `packages/port-scanner`, `packages/host-service/src/projects/external-worktrees`, `packages/shared/src/project-config`, `packages/host-service/src/terminal/shell-ready-evidence.ts` and `env-strip.ts`. Each row: source repo, commit `0d1dedac`, licence MIT, "Copyright (c) 2025-2026 Superset Inc.", the full MIT text once.
- New npm dependencies (`@xterm/headless`, `@xterm/addon-serialize`, `@xterm/addon-webgl`) are MIT and listed the same way. T stays on the xterm 6.0 stable line in both the renderer and the daemon (Q-T-13).
- **No branding.** UI copy never says Paradev, Superset or Orca except as an import source label ("Import from Paradev"). The feature is "Terminals".

---

## 4. Items

All items are phase P2, except the guest parts of T-39 and T-40 and migration 327, which need M's projection, revocation and `fos_share` role and land in P4 (each says which part). T-01 to T-09 may be built in P1 on the `t-daemon-spike` branch. Electron tests run with `FOS_HIDE_WINDOW=1`.

| ID | Item | Test that proves it | Needs |
|---|---|---|---|
| T-01 | Port `packages/pty-daemon` protocol, framing and version at `0d1dedac` with headers and `UPSTREAM` | `desktop/src/main/pty-daemon/protocol/messages.test.ts › every message round-trips through framing`, `› version mismatch answers error` | |
| T-02 | SessionStore: 64 KB ring, headless xterm, serialized snapshot, `seq` on output, replay on subscribe | `desktop/src/main/pty-daemon/SessionStore/snapshot.test.ts › reattach shows the same screen`, `› ring keeps the last 64 KB`, `› seq contiguous across subscribe` | T-01 |
| T-03 | Socket at `FOS_PTY_DAEMON_SOCKET`: folder 0700, socket 0600, symlink and foreign-uid refused, stale socket replaced; the `hello` token (§3.1) | `desktop/src/main/terminals/supervisor.test.ts › socket mode 0600`, `› run folder 0700`, `› symlinked socket refused`, `› stale socket replaced`, `› wrong or missing token closed with no reply`, `› token absent from child env`; S's `s22-daemon.spec.ts` (S-H-15) | T-01 |
| T-04 | Supervisor: detached spawn after the operator check, pinned Node runtime, bundle hash check; fuses unchanged; hosted build has none | `supervisor.test.ts › not spawned without operator`, `› hash mismatch refuses`; `desktop/tests/electron/packaged/fuses.spec.ts`; `go test -tags fos_hosted ./internal/founderos/... -run TestHostedBuildHasNoLocalTerminals` | Q-T-1 |
| T-05 | Survives window close: a docked window's session keeps running and reattaches | `desktop/tests/electron/terminals-survival.spec.ts › survives window close` | T-02 |
| T-06 | Survives app quit and relaunch with the counter contiguous | `terminals-survival.spec.ts › survives app quit and reattaches` | T-04 |
| T-07 | Update handoff: `prepare-upgrade`, successor from the new bundle, shell pid unchanged | `terminals-survival.spec.ts › update handoff keeps the shell pid and the output contiguous` (two daemon bundles differing only in version) | T-04 |
| T-08 | Quit completely; idle exit after 10 minutes; a crashed daemon shows ended sessions honestly | `terminals-survival.spec.ts › quit completely ends every session`, `› daemon killed shows ended, not running`; `supervisor.test.ts › idle daemon exits after 10 minutes` (fake clock) | T-04 |
| T-09 | Limits (64 sessions, 64 KB input, clamps) and no byte logging | `desktop/src/main/pty-daemon/Server.test.ts › 65th open refused`, `› input over 64 KB refused`, `› log holds no output or input bytes` | T-01 |
| T-10 | Env: allowlist base, strip list, workspace variables; replaces `buildPtyEnv` for every daemon session | `desktop/src/main/terminals/env.test.ts › base is the allowlist`, `› strip list wins over the allowlist`, `› server .env keys never reach a shell`, `› FOUNDEROS_, SUPERSET_ and PARADEV_ vars set` | |
| T-11 | Shell-ready detection, ported | `desktop/src/main/terminals/shell-ready.test.ts › OSC 133 marks ready`, `› 300 ms quiet after first output`, `› 5 s cap`, `› nothing typed before ready` | |
| T-12 | One engine: `fos:local-pty:*` on the daemon, window lifetime kept; main spawns no PTY | `desktop/src/main/terminal/local-pty.test.ts` (existing cases unchanged); `desktop/tests/electron/this-mac.spec.ts`; `desktop/src/main/terminals/one-engine.test.ts › only the daemon imports the PTY spawner` | T-04 |
| T-13 | `fos:term:*` IPC: trusted sender and operator check on every call; registry stays equal to `window.fos` | `desktop/src/main/terminals/ipc.test.ts › refuses webview sender`, `› refuses non-operator`, `› refuses desktop-window origin`; `desktop/src/main/ipc/registry.test.ts` | |
| T-14 | `daemonSession` transport in `term.ts`: snapshot first, `detach` unsubscribes | `web/src/modules/compute/ide/term.test.ts › daemon session attaches with snapshot`, `› detach keeps the session` | T-13 |
| T-15 | Port `packages/panes` core and types; pane kind `terminal` only; 16 panes, 32 tabs | `web/src/modules/terminals/panes/core/layout.test.ts › split, close, ratio, merge`, `› ported upstream cases`, `› limits` | |
| T-16 | Panes drawn on kit `resizable` and `tabs`; shortcuts only with terminal focus; drag to reorder, rename | `web/tests/e2e/terminals-page.spec.ts › split right and down`, `› shortcuts need terminal focus`, `› rename and reorder tabs` | T-15 |
| T-17 | Layouts in `fos_term_layouts`, restored with sessions after quit | `go test ./internal/founderos/terminals -run 'TestLayoutRoundTrip\|TestLayoutOver64KB413'`; `terminals-survival.spec.ts › panes restored after quit` | T-06 |
| T-18 | The Terminals page regions (§3.5), honest states, ended pane | `terminals-page.spec.ts › regions present`, `› no operator shows cloud only`, `› ended pane offers a new shell`, `› empty keeps layout` | |
| T-19 | Board with Idle, Working, Needs attention, Finished, moved only by `terminal.status` | `terminals-page.spec.ts › board columns follow status events`, `› no event no move` | T-36 |
| T-20 | Copy context: 200 lines, folder name and branch to the clipboard only | `terminals-page.spec.ts › copy context writes the clipboard and makes no request` | |
| T-21 | Renderer slot for `terminal_local` and `terminal_cloud` in C's registry; title shows where it runs, never a path | `web/src/modules/terminals/window/terminal-window.test.tsx › registers both kinds`, `› title has no path` | C's registry |
| T-22 | Level of detail per C's levels (§3.6): hot WebGL, warm DOM and subscribed, cold unsubscribed static snapshot, rewarm replays, context loss falls back | `web/tests/e2e/terminals-canvas.spec.ts › cold window holds no subscription`, `› webgl contexts never exceed the webgl budget in budgets.json`, `› rewarm shows the current screen`, `› context loss falls back to dom`; C's perf scenario A (C-33) | T-14, C-30 |
| T-23 | Closing a terminal window docks it and keeps the session (K1) | `terminals-canvas.spec.ts › close docks and keeps the shell` | T-05 |
| T-24 | Projects: folder inside home, git repo, tied to `own_machine`; paths only to the same machine's operator | `desktop/src/main/terminals/projects.test.ts › refuses folder outside home`; `go test ./internal/founderos/terminals -run 'TestProjectNeedsOwnMachine\|TestPathNullForOtherMachine\|TestPathNullWithoutOperator'` | Q-T-8 |
| T-25 | Worktree, session and local workspaces; naming; archive with teardown; restore; uncommitted work asks first | `desktop/src/main/terminals/worktrees.test.ts › creates under the worktrees folder`, `› collision adds a suffix`, `› archive asks before teardown`, `› dirty worktree asks before removal` | T-24 |
| T-26 | Config resolver: order, merge, ported toml schema, orca mapping, `[mcp]` ignored, never-read and outside-repo refused | `desktop/src/main/terminals/config/resolve.test.ts › precedence`, `› json and local merge per key`, `› orca mapping`, `› mcp ignored`, `› symlink to .env refused` | |
| T-27 | Scripts shown before first run; approval by SHA-256; change asks again; run in a visible pane; never on import | `desktop/src/main/terminals/scripts.test.ts › not run without approval`, `› changed commands ask again`; `go test ./internal/founderos/terminals -run TestConfigApproval`; `terminals-page.spec.ts › setup sheet lists exact commands and source file` | T-26 |
| T-28 | Port scanner, ported: session tree only, labels from config, 2.5 s and 10 s polls | `desktop/src/main/terminals/ports/scanner.test.ts › finds a listener in the tree`, `› ignores listeners outside the tree`, `› labels from config` | |
| T-29 | Port actions: jump, kill with confirm, Preview opens a `browser_embed` on loopback | `terminals-canvas.spec.ts › preview opens a browser window beside the terminal`, `› kill asks first` | T-28, P-T-3 |
| T-30 | Presets as data: 19 seeds, no env anywhere, bypass flags rejected, plain labels | `go test ./internal/founderos/terminals -run 'TestSeedNineteen\|TestPresetHasNoEnvColumn\|TestPresetRejectsBypassFlags'`; `contracts` K10 Preset fixtures | |
| T-31 | Harness launch in S's H4 form (CR67): argv only, the login profile loaded, a login shell after the harness exits, `stdin` transport; hostile prompts arrive exactly | `desktop/src/main/terminals/harness/launch.test.ts › hostile prompts reach argv exactly` (a fake harness prints its argv; the same corpus as S-H-06), `› pane falls back to a login shell after exit`, `› NUL refused` | T-11 |
| T-32 | Resume and fork with `{sessionId}`; fallback "latest in this folder"; no transcript read | `desktop/src/main/terminals/harness/resume.test.ts › resume fills the id`, `› fork fills the id`, `› fallback labelled`, `› reads no harness file` | T-31 |
| T-33 | No harness config is written by any T path | `desktop/src/main/terminals/harness/no-config-writes.test.ts › launch, resume, fork and status write nothing under the fixture home's dot folders` | |
| T-34 | `FOS_HARNESSES` on only in local operator mode; impossible to force on elsewhere | `go test ./internal/founderos/terminals -run 'TestHarnessesOffWhenHosted\|TestHarnessesOffWhenNotLoopback\|TestHarnessesEnvCannotForceOn'`; `ipc.test.ts › launch refused without operator` | |
| T-35 | Launch refused for a guest actor or a guest-rooted run | `go test ./internal/founderos/terminals -run TestGuestRootedLaunchRefused`; `harness/launch.test.ts › refuses guest-rooted request` | None in P2: the tests use fixture launch requests whose initiator is a guest, or a run marked as carrying a guest's text. A's real run records reach this check in P3 (A-21) and guest turns in P4 (A-34) |
| T-36 | Status from PTY signals per §3.9; `terminal.status` member only | `desktop/src/main/terminals/status/classify.test.ts › bell needs attention`, `› OSC 9 and 777`, `› 8 s quiet after working is finished`, `› focus clears`, `› non-zero exit`; `go test ./internal/founderos/terminals -run TestTerminalStatusNeverToGuest` | P-T-2 |
| T-37 | Cloud panes on the exec stream, tmux wrap when present, reattach after a drop | `go test ./internal/founderos/compute -run 'TestExecTmuxWrap\|TestExecReattach'` (MIOSA fake); `terminals-page.spec.ts › cloud terminal on the fake machine` | M06 |
| T-38 | Move to cloud and Pull to local per §3.10 | `go test ./internal/founderos/terminals -run TestMoveToCloudNeedsPushedBranch`; `terminals-page.spec.ts › move to cloud opens a cloud pane on the branch`, `› pull to local checks out the branch` | T-37 |
| T-39 | `terminal_local` never shareable or projected | P2: `go test ./internal/founderos/terminals -run TestLocalTerminalNeverShareable` (the kind's registry entry and T's rows). P4: S's projection property test (S-SH-05) and `TestNonShareableKindsNeverReachGuest` (S-SH-06) include `terminal_local` | P4 part: M-31, S-SH-05 |
| T-40 | `terminal_cloud` view mirror: output only, guest input closes 4400, revoked within 1 s, workspace toggle; migration 327 (P4) | P2: `go test ./internal/founderos/terminals -run 'TestMirrorOutputOnly\|TestMirrorWorkspaceVisibility'` (the member mirror). P4: `-run 'TestMirrorGuestFrameCloses4400\|TestMirrorRevokedWithin1s\|TestMigration327SharePolicy'` | P-T-4; P4 part: M-30, M-33, M-34 |
| T-41 | Importer only in Electron main, operator only; preview over IPC; counts-only telemetry | `desktop/src/main/terminals/importer/ipc.test.ts › refuses non-operator`, `› renderer gets a preview, never a file handle`; `go test ./internal/founderos/terminals -run TestImportActivityCountsOnly` | T-13 |
| T-42 | The 8 sources in order against fixture homes | `desktop/src/main/terminals/importer/sources.test.ts › paradev cli`, `› host.db`, `› local.db`, `› app-state tabs`, `› orca`, `› git worktree list`, `› detector roots`, `› repo configs` | |
| T-43 | Fixed SQL statements; streaming JSON picker never decodes a skipped subtree | `desktop/src/main/terminals/importer/sql.test.ts › statements are the fixed list, no star, no env_json`; `importer/json-pick.test.ts › settings subtree never decoded` | |
| T-44 | The secret-file canary (§3.12) | `desktop/src/main/terminals/importer/canary.test.ts › no never-read file opened`, `› no open with a write flag`, `› canary absent from preview, IPC, request bodies, rows, logs and telemetry`, `› holds in a fresh process with the open hook` | T-42 |
| T-45 | Paths: realpath inside home, exists, git worktree; detached skipped; deleted and archived unchecked | `desktop/src/main/terminals/importer/paths.test.ts › symlink out of home skipped`, `› detached skipped`, `› deleted unchecked` | |
| T-46 | K10 records committed to Go; idempotent; schema rejects env values and emails | `go test ./internal/founderos/terminals -run 'TestImportIdempotent\|TestImportRejectsEnvValue\|TestImportRejectsEmail'`; conformance K10 | |
| T-47 | Brody's Mac dry run: counts and opened-path audit | `scripts/fos/terminals/import-dry-run` prints found counts (18 projects, 98 workspaces) and every opened path, each on the allowlist; result row in `BUILD-LOG.md` | T-44 |
| T-48 | Demo workspace uses the scripted terminal; no daemon session | `terminals-page.spec.ts › demo uses the scripted terminal`; `go test ./internal/founderos/terminals -run TestDemoOpensNoDaemonSession` | W12 |
| T-49 | Migrations 320 to 326, RLS forced, tenancy seed | `go test ./internal/founderos/terminals -run 'TestMigrations320To326\|TestTermTablesTenancy'`; the tenancy suite | |
| T-50 | `terminals.yaml`, bundled and generated; `terminal.status` in `x-sse-events` | `TestRoutesMatchContract`; `npm run api:gen` drift check | |
| T-51 | Notices and branding: headers, `THIRD_PARTY_NOTICES.md` rows, no Paradev or Superset branding in the built web app | `desktop/src/main/terminals/notices.test.ts › every ported file has the MIT header and a notices row`; `scripts/fos/terminals/branding-check` over `web/dist` (allows only the import source labels) | |
| T-52 | `SETUP.md`: Terminals section (socket, worktrees folder, quit completely, import, harnesses); the stale lines fixed, including the sentence about W01-SEC-15c (SPEC CR50) | `desktop/src/main/terminals/setup-doc.test.ts › SETUP.md has a "Terminals (2.2)" section naming FOS_PTY_DAEMON_SOCKET, FOS_WORKTREES_DIR, FOS_IMPORT_SOURCES and FOS_HARNESSES`, `› no sentence says the runner was deleted in W01-SEC-15c`, `› no sentence says escape codes are stripped until L-W13-1`; the SEC-13 docs-touched check passes | |
| T-53 | Threat-model test bundle for S | `npm --prefix desktop run test:harness-threats` runs T-10, T-13, T-30, T-31, T-33 to T-35, T-39, T-40, T-43, T-44 | S |
| T-54 | **`HarnessBridge` transport (CR68).** In local operator mode, Electron main keeps one WebSocket to Go at `/api/v1/fos/local/harness/ws` on loopback, authenticated with `FOS_OPERATOR_SECRET` (2.1 CR4). Go's `terminals.Bridge` implements A's `HarnessBridge` (`Launch`, `Prompt`, `Watch`, `Stop`) over it, and the daemon does the work. Without a connected Electron, `Available` answers `operator_only`. The route is absent from the hosted build | P3 | `go test ./internal/founderos/terminals -run 'TestBridgeOverSocket\|TestBridgeUnavailableWithoutElectron\|TestBridgeRejectsWithoutOperatorSecret\|TestBridgeRouteAbsentHosted'`; `desktop/src/main/terminals/harness/bridge-client.test.ts` |

**Count: 53 items** (T-01 to T-53).

---

## 5. Data and migrations (320 to 329)

Every table ends with `SELECT fos_apply_tenancy('<table>');` and has a tenancy seed row per test workspace. None gets a `fos_share` policy except `fos_term_sessions` (below). No table stores output, input, env values or tokens.

| # | Table | Columns (beyond `id uuid pk`, `workspace_id`, `created_by`, `created_at`, `updated_at`) |
|---|---|---|
| 320 | `fos_term_projects` | `machine_id uuid not null references fos_computers(id)` (an `own_machine` row, checked in Go); `name text ≤ 200`; `color text null` (a kit token name); `repo_path text`; `remote_url text null`; `default_branch text null`; `source text check (in 'manual','paradev-v2','paradev-v1','orca','detector','disk')`; `source_id text null`; `deleted_at`. Unique `(workspace_id, machine_id, source, source_id)` |
| 321 | `fos_term_workspaces` | `project_id` (cascade); `machine_id`; `kind check (in 'worktree','session','local')`; `path text`; `branch text null`; `base_branch text null`; `name text ≤ 200`; `archived_at`; `source`, `source_id` (unique as 320); `last_activity_at` |
| 322 | `fos_term_sessions` | `term_workspace_id null`; `transport check (in 'local','cloud')`; `machine_id null` (local); `computer_id null` (cloud); `daemon_session_id text null`; `title text ≤ 120`; `preset_id null`; `harness_session_id uuid null`; `status check (in 'idle','working','needs_attention','finished','exited')`; `exit_code int null`; `ended_reason text null`; `visibility check (in 'private','workspace') default 'private'`; `ended_at`. Its `fos_share` policy is migration 327 |
| 323 | `fos_term_layouts` | `term_workspace_id unique`; `state jsonb` (`WorkspaceState v1`, check `pg_column_size(state) <= 65536`) |
| 324 | `fos_term_presets` | `source`; `source_id null`; `label text ≤ 80`; `command text ≤ 256`; `args jsonb` (array of strings, each ≤ 512, at most 32); `prompt_transport check (in 'argument','stdin')`; `prompt_args`, `resume_args`, `fork_args`, `session_id_args jsonb null`; `enabled bool`; `builtin bool`. No env column |
| 325 | `fos_term_config_approvals` | `project_id`; `config_sha256 text`; `sources text[]` (file names only); `approved_by`; `approved_at`. Unique `(project_id, config_sha256)` |
| 326 | `fos_term_imports` | `machine_id`; `started_at`, `finished_at`; `counts jsonb` (`{source: {projects, workspaces, presets, skipped: {reason: n}}}`, numbers only) |
| 327 | `fos_term_sessions` share policy (P4) | Written in P4, after M's 315 creates the `fos_share` role: `GRANT SELECT ON fos_term_sessions TO fos_share` and a RESTRICTIVE policy `TO fos_share` that allows only `transport = 'cloud'`; M's scope check applies on top. The grant also goes into S's `s22-share-grants.json` (S-SH-08) |
| 328, 329 | reserved | |

- **Local-only data** (SPEC §6): path columns are served only to an operator request whose `X-FOS-Machine-ID` matches the row. Window props and titles (K1) carry session ids, never paths, because K3 syncs them to every member.
- **Seeds:** none per workspace. The 19 presets are seeded by Go on first Terminals open in a workspace, with `builtin = true`, so a fresh install stays blank until used.

---

## 6. Contract

### 6.1 `docs/founderos/openapi/terminals.yaml`

"Operator" means local operator mode (W13 §4.2) plus `X-FOS-Machine-ID`. Cloud routes follow M06 roles.

| Route | Auth | Response |
|---|---|---|
| `GET /api/v1/fos/terminals/projects` | member | `[TermProject]`; `repo_path` null unless operator on the same machine |
| `POST`, `PATCH /projects/{id}`, `DELETE /projects/{id}` | operator | `TermProject`; delete archives |
| `GET /api/v1/fos/terminals/workspaces?project=` | member | `[TermWorkspace]`, paths as above |
| `POST`, `PATCH /workspaces/{id}` (archive, restore) | operator | `TermWorkspace` |
| `GET`, `PUT /workspaces/{id}/layout` | operator | `WorkspaceState`; 413 over 64 KB |
| `GET /api/v1/fos/terminals/sessions` | member | `[TermSession]`; local rows only to the operator |
| `POST /sessions`, `PATCH /sessions/{id}` | operator (local), manager+ (cloud) | `TermSession` |
| `POST /sessions/{id}/move-to-cloud` | operator and manager+ | `{cloud_session}` or 409 `unpushed {commits}` |
| `GET /sessions/{id}/mirror` (WebSocket) | member, `visibility = workspace` | frames `snapshot`, `output`, `exit` |
| `GET`, `POST`, `PATCH /presets/{id}`, `DELETE /presets/{id}` | member read, operator write | `Preset` (K10); 422 `bypass_flag` |
| `POST /projects/{id}/config-approval` | operator | `{config_sha256, approved_at}` |
| `POST /api/v1/fos/terminals/import` | operator | body `{machine_id, projects, workspaces, presets}` (K10); `{created, updated, skipped}` |
| `GET /api/v1/fos/terminals/imports` | operator | `[ImportRun]`, counts only |
| `x-sse-events: terminal.status` | member | `{session_id, window_id?, status, at}`; never projected |

### 6.2 IPC (`window.fos.term`, types in `desktop/src/preload/fos-types.ts`)

```ts
window.fos.term: {
  available(): Promise<{ ok: boolean; reason?: string }>,
  open(o: { workspaceId?: string; cwd?: string; cols: number; rows: number }): Promise<{ sessionId: string }>,
  attach(sessionId: string): Promise<{ snapshot: string; seq: number }>, detach(sessionId: string): Promise<void>,
  input(sessionId: string, data: string): Promise<void>, resize(sessionId: string, cols: number, rows: number): Promise<void>,
  kill(sessionId: string): Promise<void>, onOutput(cb), onExit(cb), onStatus(cb),
  launch(o: { workspaceId: string; presetId: string; prompt?: string }): Promise<{ sessionId: string }>,
  resume(sessionId: string): Promise<{ sessionId: string }>, fork(sessionId: string): Promise<{ sessionId: string }>,
  worktrees: { create(o), archive(id), restore(id) }, scripts: { preview(projectId), approve(projectId, sha256), run(workspaceId, phase) },
  ports: { list(workspaceId?), kill(pid) },
  import: { preview(): Promise<K10Preview & { rows: ImportRow[] }>, commit(rowIds: string[]): Promise<{ created; updated; skipped }> },
  quitCompletely(): Promise<void>,
} // no shell, no env, no path outside home is ever accepted from the renderer
```

### 6.3 K sections T builds to

- **K1:** terminal windows dock on close and keep their session; `ref` is the session id, set at create.
- **K2:** `terminal_local` (`operator_only`, never shareable, `live_cost: webgl`), `terminal_cloud` (`needs_setup`, view mirror). Preview windows are `browser_embed`.
- **K5:** the `terminal_cloud` mirror is the window's guest content (P-T-4). T registers `share.RegisterGuestResolver("terminal_cloud", …)` (M §5.4) from its own package; the content is the URL of the view socket `WS /api/v1/fos-share/windows/{id}/term`, which must be declared in M's `share.yaml` so the generated firewall lets it through (S-SH-01).
- **K7:** `terminal.status` (P-T-2).
- **K10:** every import record, the fixture homes and the K10 conformance checks.

---

## 7. Contract proposals (outcomes; T does not edit CONTRACTS.md)

| # | Section | Proposal | Why | Outcome |
|---|---|---|---|---|
| P-T-1 | K10 | Add optional `prompt_args` and `session_id_args` to `Preset`; optional `tool` (one of the 8 detector tools) on `detector` records; a `skipped.reason` enum: `deleted`, `archived`, `outside_home`, `not_git`, `detached`, `never_read`, `cli_unavailable`, `locked`, `unreadable`. State that Paradev CLI records use source `paradev-v2` | Paradev's configs have `prompt_args_json`; resume needs a chosen id; the review sheet needs stable reasons | Accepted, merged in CONTRACTS v1.1 K10, except three reasons: the merged enum has no `cli_unavailable`, `locked` or `unreadable` (it has `parse_error` instead). Settled by CR73: the three reasons are in K10. |
| P-T-2 | K7 | Additive event `terminal.status {session_id, window_id?, status: idle\|working\|needs_attention\|finished\|exited, at}`, member only; the guest projection drops it | The board, window dots and C's Needs you tray need it, and harness sessions aren't K7 agents | Accepted, merged in CONTRACTS v1.1 K7. The merged row lists only `window_id` and `status`; T emits the shape in §6.1 (with `session_id`, and `window_id` optional), and the K7 row's correction is reported to the coordinator |
| P-T-3 | K2, K5.6 | A `browser_embed` whose URL host is loopback or a private address is derived `shareable: false` by the server | Local previews would otherwise reach a guest as a window pointing at their own machine, and leak the port | Accepted, merged in CONTRACTS v1.1 K2 (Rules) |
| P-T-4 | K5.5 | `terminal_cloud` guest content is a view socket `WS /api/v1/fos-share/windows/{id}/term` with server frames `snapshot`, `output`, `exit`; any client frame but `ping` closes 4400 | D48 needs a mirror with no input path, defined black-box for Muhammad's platform | Accepted, merged in CONTRACTS v1.1 K5.5 (content for `terminal_cloud`) |
| P-T-5 | K2 | Props schema `contracts/canvas/props/terminal.json`: `{session_ids: uuid[] ≤ 16, layout?: WorkspaceState}`, at most 8 KB, no string field that can hold a path | K3 syncs props and titles to every member; paths are machine-local (SPEC §6) | Accepted, merged in CONTRACTS v1.1 K1 (Props) |

---

## 8. Library requests

| # | Request | Acceptance | Until it lands |
|---|---|---|---|
| L-T-1 | Kit `board`: columns with a header count, cards that move between columns with the one motion curve, keyboard reachable | 4 columns render empty with layout kept; a card move is an instant cut under reduced motion | The board draws with kit `card` in a CSS grid, no drag (cards move only on events anyway) |
| L-T-2 | Kit `tabs`: drag to reorder, double-click to rename, a close button per tab, overflow scroll | reorder and rename by keyboard too | Reorder by menu (Move left, Move right) |
| L-T-3 | Kit `terminal` frame: a static mode that takes serialized HTML (the cold snapshot) with the same frame, status dot and tokens as `TerminalSession` | a cold and a warm window look identical apart from the cursor | T draws the snapshot in the frame's `pre` slot |

`TerminalSession` (kit v1.2.0) already exposes its xterm through `onReady`, so the WebGL, serialize and search addons load in FounderOS code with no kit change.

---

## 9. Environment

| Variable | Default | Notes |
|---|---|---|
| `FOS_PTY_DAEMON_SOCKET` | `~/FounderOS/run/pty.sock`, mode 0600, folder 0700 | read by Electron main only |
| `FOS_WORKTREES_DIR` | `~/FounderOS/worktrees` | must realpath inside home; `_sessions/` holds scratch workspaces |
| `FOS_HARNESSES` | `on` in local operator mode; forced off in the hosted build, a non-loopback bind and production | the value can turn it off, never on where operator mode fails |
| `FOS_IMPORT_SOURCES` | `paradev,orca,detector` | `paradev` covers the CLI, `host.db`, `local.db` and `app-state.json` |

---

## 10. Risks, conflicts and open questions

### 10.1 Conflicts found, and how they were settled

1. **SPEC P2 gate says "the 18 projects"; the research says 17 aren't deleted.** Settled by SPEC §5's P2 gate wording: the gate counts records *found* in the preview (18 projects, 98 workspaces). The deleted project and the 29 archived workspaces are found but unchecked (Q-T-12).
2. **Survival needs a process that outlives Electron, but `desktop/forge.config.ts` sets `RunAsNode: false`** and `utilityProcess` children die with the app. Settled by CR51: a pinned Node 22 runtime staged with the app (Q-T-1). The fuses stay as they are.
3. **2.1's `buildPtyEnv` copies all of `process.env`,** and `local-pty.ts` removes 5 named keys. Settled by CR41: T-10 builds the one env module for every daemon session, including This Mac, and S-H-01 is its adversarial test.
4. **Run rule 2 bars product names that aren't ours in UI copy,** but D45 names Claude Code and Codex. Settled by CR45: plain-text descriptive labels, no logos (Q-T-11).
5. **`desktop/src/main/agents/runner.ts` exists, unwired,** while `SETUP.md` says the local runner was deleted (W01-SEC-15c). Settled by CR50: S-H-18 deletes it in P2, before harnesses ship.
6. **`SETUP.md`'s IDE section is stale:** it says the terminal draws with escape codes stripped until L-W13-1 lands, and `BLOCKERS.md` shows L-W13-1 cleared on 2026-11-25. Settled by CR50: T-52 fixes that line and the runner sentence.
7. **K2 makes `browser_embed` shareable,** and previews are loopback URLs. Settled: P-T-3 accepted (K2 Rules).
8. **K10's `Preset` has no `prompt_args`,** and its `source` enum has no CLI value. Settled: P-T-1 accepted (K10), and the three extra skip reasons are added by CR73.
9. **SPEC §6 keeps paths machine-local,** but K3 syncs window props and titles to every member. Settled: P-T-5 accepted (K1 Props); T-21 keeps paths out of titles.
10. **Settled by CR67:** S's H4 form. Nothing is typed into a shell.
11. **Settled by CR68:** T-54 builds the bridge: Electron main dials Go over a loopback socket authenticated with the operator secret.
12. **Settled by alignment with S §6 (H10):** the daemon `hello` carries a token (§3.1, T-03). T's first draft had no token, and S-H-15 tests for one.

### 10.2 Risks

- **Handoff on macOS** is proven in Paradev on its own runtime, not on ours. T-07 runs in the gate; if it fails, the update path falls back to "quit completely, then update", stated in the update dialog, and T-07 goes to `BLOCKERS.md`.
- **A WAL database read while Paradev runs** may fail to open read-only if its `-shm` file isn't readable. The source is then skipped with `locked`, never copied.
- **The Paradev CLI is a third-party binary** the importer runs. It may use the network and its own sign-in. Only its stdout JSON is read, through the allowlist (Q-T-14).
- **Status heuristics** can misread a harness that draws a spinner for minutes. The rules are data in `status/classify.ts` with fixture transcripts per harness, so they can be tuned without code changes elsewhere.
- **Seed args are copied, not verified,** for harnesses not installed on the build Mac.

### 10.3 Open questions, each with the default the build takes

| # | Question | Default |
|---|---|---|
| Q-T-1 | How the daemon runs outside Electron's lifetime | A pinned Node 22 LTS binary in `resources/pty-daemon/`, signed with the app, node-pty built for it. Fuses unchanged |
| Q-T-2 | Keep agents running after FounderOS quits (research Q3) | Yes. Quit completely in the app menu and the More menu; idle exit after 10 minutes with no sessions |
| Q-T-3 | Install hooks into harness configs for richer status (research Q4) | Off, and not built in 2.2. PTY signals only. Turning it on later needs S's sign-off and a per-harness opt-in |
| Q-T-4 | Permission-bypass flags in presets | Refused in seeds, imports and edits (M05 §10 stands; D45 brought harnesses back, not bypass) |
| Q-T-5 | Paradev v2 pane layouts, only reachable through the CLI while its app runs (research Q6) | Use them when `panes list` answers; otherwise one terminal per workspace |
| Q-T-6 | An Orca button of its own (research Q7) | One "Import from other tools" sheet with source rows: Paradev, Orca, and other worktree tools (the detector) |
| Q-T-7 | Cursor's `state.vscdb` | Not opened in 2.2. Cursor worktrees arrive through the detector's `~/.cursor/worktrees` root |
| Q-T-8 | This Mac has no `own_machine` row (research Q5) | First Terminals open, as operator, registers this Mac through M06's existing `POST /machines` path; its token goes to Electron `safeStorage`. Without it, Local shows Not configured with Set up |
| Q-T-9 | What Move to cloud means | Continue on a cloud machine at the pushed branch and offer Resume; never a live process move. The local session stays |
| Q-T-10 | Cloud session persistence | `tmux new -A` when the machine has tmux; otherwise a dropped stream ends the session, and the pane says so |
| Q-T-11 | Harness names under run rule 2 | Plain-text descriptive labels, no logos or imported icons |
| Q-T-12 | Deleted and archived records in the import | Found and listed, unchecked by default |
| Q-T-13 | xterm version (Paradev is on 6.1 beta) | 6.0 stable in the renderer and the daemon, same minor in both, so snapshots parse the same |
| Q-T-14 | Running the Paradev CLI from the importer | On, with a 10 s timeout, a minimal env, stdout JSON through the allowlist, stderr dropped. A failure skips it and the `host.db` fallback runs |

The coordinator assigns master numbers to these questions, to avoid collisions with the other workstream specs.
