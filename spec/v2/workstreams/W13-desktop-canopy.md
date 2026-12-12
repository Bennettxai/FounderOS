# W13 Desktop, IDE and Canopy

Version 1.0, written 2026-11-23. Phase P7. Read with `spec/v2/SPEC.md`: where this file and the master disagree, the master wins, and where the master and `spec/NEXT-SPEC-NOTES.md` disagree, the notes win. Format follows `spec/modules/M06-compute.md`.

Paths are relative to `~/projects/FounderOS-2.0`. `bgo/` is `desktop/backend-go/`. `fe/` is upstream's Svelte app, `frontend/`. Research references: R03 is `research/v2/03-brain-and-canopy.md` (Canopy is its Part 4), R04 is `research/v2/04-desktop-mobile-hosting.md`, R06 is `research/v2/06-security.md`.

---

## 1. Purpose and done

Three things become reachable from FounderOS, with the same sign-in, in the dev stack and the packaged app (master D7, D8):
1. **BusinessOS's own desktop** (Roberto's Svelte app at `/window`), served as a production build by the Go server on the same host as the API, opened in its own Electron window or a browser tab, with deep links from FounderOS.
2. **The IDE:** a real terminal and a file editor, rebuilt inside Compute (M06). The local owner on loopback, in Electron, gets this Mac's shell through Electron's PTY. Everyone else gets the workspace's MIOSA sandbox.
3. **Canopy** (`Miosa-osa/canopy`), the coding-agents workspace: a Phoenix sidecar on `127.0.0.1:9190` with its own database and role, reached only through a Go proxy at `/canopy` after FounderOS's session and role checks, with its SPA served under `/canopy/`.

**Done when:**
- `make fos-dev` serves the desktop on `127.0.0.1:5273` and Canopy behind `/canopy`, and both open from the FounderOS sidebar signed in, with no second sign-in.
- The packaged app does the same against its local server (Canopy waits on a Postgres the packaged app can reach, §11 Q4).
- Compute has an interactive terminal and an editor for every running cloud computer and sandbox, and a This Mac target for the local operator only.
- No network client, browser tab or phone reaches a host shell through anything W13 builds. The tests in §7 prove each path refuses.
- Every upstream file W13 changes is listed in `docs/founderos/CHANGES.md` in the same commit.

### Brody's intent, in his words (NEXT-SPEC-NOTES §13, "important")

> **Reaching them:** the next version has a way to get to:
> - BusinessOS's own desktop: Roberto's Svelte app at `/window`, today on :5273 and not started by `make fos-dev`, with its windowed apps and Terminal.
> - The IDE.
> - Canopy (`Miosa-osa/canopy`). It was in the original brief but never made it into the spec, so research it first.
>
> **Availability:** they work wherever FounderOS runs, in the dev stack and the packaged app, with the same sign-in.
>
> **Terminal:** without Docker, BusinessOS's Terminal is a real shell on the host Mac, running as the user. The spec decides how it is sandboxed (container, VM or MIOSA computer) before it ships to anyone but Brody.

Master D19 settles the naming: Canopy is not the IDE. The IDE is the terminal and editor in Compute.

---

## 2. Sources

| What | Where | Used for |
|---|---|---|
| The desktop, its apps and the missing IDE | R04 §1.1 to §1.4; `fe/src/routes/window/+page.svelte` (2,480 lines), `fe/src/lib/components/window/WindowContent.svelte`, `moduleWindowRegistry.ts` | what `/window` needs, option (a) serve alongside, option (c) port to React |
| Cookie and origin facts | R04 §1.3 (host-scoped cookie, ports ignored by SameSite); `fe/src/lib/config/runtime.ts:3-4, 73, 94` (absolute `http://localhost:8801` in local mode) | why the desktop must be same-origin |
| Terminal security | R04 §0 #1 to #5, §2.1 to §2.4; R06 §4.14, SEC-07, F-03, F-04 | the two modes (local operator, sandbox) |
| Electron surface | R06 §1.6; `desktop/src/preload/index.ts:401-420` (upstream `terminal` bridge), `:641` (`window.fos`); `desktop/src/main/terminal/pty-manager.ts:104-190` (renderer `shell` and `env` accepted); `desktop/src/main/worker/ipc.ts:62-70` (the sender check to copy) | the PTY bridge and its hardening |
| Canopy | R03 Part 4 §4.1 to §4.7 (stack, ~370 routes, no auth on API or socket, hardcoded `localhost:9190` in 8+ SPA files, Apache-2.0, maturity) | sidecar, proxy, the three patches |
| Compute today | `spec/modules/M06-compute.md` §5.2 (exec stream, files routes), §5.6 (manager+ for exec, files, terminal); `bgo/internal/founderos/compute/relay_http.go` (origin check, role check before upgrade, `computer.terminal` activity); `web/src/modules/compute/tabs.tsx:204-220` and `hooks.ts:244-250` (line-mode terminal over the exec stream); `web/src/components/ui/terminal.tsx` (kit item, line mode only) | what the IDE rebuilds |
| Go wiring | `bgo/internal/founderos/founderos.go:169-215` (`CSRFSkipper`, `RegisterRoutes` gets only the `/api/v1` group); `bgo/internal/handlers/routes.go:65`; `bgo/cmd/server/main.go:72-84` and `listen.go` (one listener, `SERVER_HOST`); `bgo/internal/middleware/security_headers.go:25, 87` (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) | the second listener and the `/canopy` mount |
| Precedent for a second database on the local Postgres | `Makefile` `fos-lab-dev` (Content Lab's `fos_cintel_dev`) | Canopy's database |

---

## 3. Ownership

### 3.1 W13 owns (creates or edits)

- **Go, new:** `bgo/internal/founderos/desktophost/**` (desktop listener, operator route, desktop app list), `bgo/internal/founderos/canopy/**` (instance registry, proxy, static SPA, status, key push).
- **Go, edits:** the exec-stream and files handlers in `bgo/internal/founderos/compute/` (`relay.go`, `relay_http.go`, the files content handlers) for PTY framing and ETags; `bgo/internal/founderos/founderos.go` (register, `CSRFSkipper` entry for `/canopy/`).
- **Migrations:** `bgo/internal/database/migrations/270_fos_canopy_instances.sql`. 271 to 274 stay reserved for W13.
- **Contract:** `docs/founderos/openapi/desktop.yaml` (new) and the files-content entries in `docs/founderos/openapi/compute.yaml`.
- **Web:** `web/src/modules/compute/ide/**` (new), `web/src/app/routes/compute/this-mac.tsx` (new), `web/src/lib/launch.ts` (new), the Terminal and Editor entries in `web/src/modules/compute/tabs.tsx`, two launcher items in `web/src/app/nav.ts`, palette entries in `web/src/components/command-palette.tsx`.
- **Electron, new:** `desktop/src/main/desktop-window.ts`, `desktop/src/main/terminal/local-pty.ts` (the `fos:local-pty:*` handlers), `desktop/src/main/local-fs/**`, `desktop/src/main/canopy/**`, `desktop/src/preload/desktop.ts`, `desktop/scripts/stage-canopy.sh`.
- **Electron, edits:**
  - `desktop/src/preload/index.ts` (`window.fos` additions only);
  - `desktop/src/main/terminal/pty-manager.ts` (export its PTY core);
  - the URL filter of W01's operator-header code (§4.2);
  - `desktop/src/main/index.ts` (registration);
  - `desktop/vite.preload.config.ts` and `desktop/forge.config.ts` (second preload entry).
- **Upstream Svelte, patches:** `fe/src/routes/window/+page.svelte`, `fe/src/lib/config/runtime.ts`, `fe/src/lib/components/terminal/TerminalShell.svelte`.
- **Canopy:** `services/canopy/**` (vendored, §4.4).
- **Scripts and docs:** `scripts/fos/canopy-db.sh`, `scripts/fos/canopy-verify`, `scripts/fos/desktop-build-check` (new); the desktop and Canopy steps in `scripts/fos/dev.sh`; `Makefile` targets `fos-desktop`, `fos-canopy-dev`, `fos-canopy-verify`; `.env.example`; the Desktop, IDE and Canopy sections of `docs/founderos/SETUP.md`; W13's lines in `docs/founderos/CHANGES.md`.
- **Tests:** `web/tests/e2e/compute-ide.spec.ts`, `web/tests/e2e/canopy.spec.ts`, `web/tests/e2e/desktop-host.spec.ts`, `web/tests/e2e/nav-launchers.spec.ts`, `web/tests/e2e/mocks/w13.ts`, `desktop/tests/electron/desktop-window.spec.ts`, `desktop/tests/electron/this-mac.spec.ts`.

### 3.2 Shared files, edited by agreement

- **Root routes:** `bgo/cmd/server/routes.go` already changes in W15-04, where `/` and `NoRoute` hand off to `webserve` for D9. `/canopy` sits outside the `/api/v1` group that `RegisterRoutes` receives, so W13 adds one call there, `founderos.RegisterRoot(router, deps)`, which registers `/canopy` and `/canopy/*path` as explicit routes. Matched routes never reach `NoRoute`, so W15's fallback never serves FounderOS's `index.html` under `/canopy/`.
- **Route firewall (W01-SEC-01a):** W13 adds its `/canopy` entries, each with a reason, to `firewall/extras.go`, and remounts the desktop's boot set (W13-41) with its W01-SEC-04a tenancy cases, in the same commit as `TestMountedRoutesMatchAllowList` (master §6).
- **Electron IPC registry (W01-SEC-05a, 05e):**
  - W13's channels (`fos:open-desktop`, `fos:open-canopy`, `fos:local-pty:*`, `fos:local-fs:*`) are all listed in `window.fos`, so W01's `registry.test.ts` (registered channels equal the `window.fos` list) stays true.
  - W01's `assertTrustedSender` gains one allowance: the desktop origin's main frame, for `fos:local-pty:*` only.
- **`bgo/cmd/server/main.go`:** one call that starts the desktop listener (the master §3.1 touch point).

### 3.3 W13 must not touch

- Upstream's host terminal and file routes: `bgo/internal/terminal/**`, `bgo/internal/handlers/terminal.go`, `bgo/internal/handlers/filesystem_*.go`, `routes_infra.go`. W01 gates or unmounts them (SEC-01, SEC-07). W13 never calls them.
- `bgo/internal/middleware/security_headers.go` and `bgo/internal/handlers/auth_cookie.go`. W13 sets its own headers on its own handlers.
- The main window's `webPreferences` and the `window.electron` removal (W02, W01 SEC-05).
- M06's lifecycle, spend, rate and confirm code. The IDE uses M06's routes as they are, plus the ETag change.
- `web/src/components/ui/**` (installed kit), the glass library repo, `glados-private`.

---

## 4. Design

### 4.1 The BusinessOS desktop

**Build.** `make fos-desktop` builds `fe/` with `ELECTRON_BUILD=true` (adapter-static with an SPA fallback, `fe/svelte.config.js:6`) and `VITE_FOS_SAME_ORIGIN=1` into `frontend/build`. `scripts/fos/dev.sh` rebuilds it when any file under `frontend/src` is newer than `frontend/build/index.html`, the same staleness rule as `web/` (R04 §3.4).

**Same origin.** `runtime.ts` returns an absolute `http://localhost:8801` in local mode (`:3-4, 73`), and `localhost` is a different cookie host from `127.0.0.1` (R04 §1.3). The patch: when `VITE_FOS_SAME_ORIGIN=1`, the API, WebSocket and terminal bases are `window.location.origin`. The bundle then carries no `localhost:8801`.

**Serve.** `desktophost` starts a second `http.Server` on `SERVER_HOST:FOS_DESKTOP_PORT` (default `127.0.0.1:5273`) when `FOS_DESKTOP_DIR` holds a build:
- `/api/**` and every other router path go to the same gin router as `:8801`, so the session cookie, CSRF, the route firewall and the tenancy suites apply unchanged.
- Everything else is the static build with an SPA fallback to `index.html`.
- Static responses carry their own headers: `X-Frame-Options: SAMEORIGIN` and a CSP with `frame-ancestors 'self'`, because the desktop frames its own module routes (`?embed=true`, R04 §1.3). API responses keep upstream's `DENY` (`security_headers.go:25`).
- With `SERVER_HOST` non-loopback, the listener follows SEC-02's rule for the API (refuse without TLS termination and `ENVIRONMENT=production`).

**Open.** FounderOS calls `launch.openDesktop(module?, app?)` (`web/src/lib/launch.ts`):
- **In Electron:** `window.fos.openDesktop(...)` asks the main process to open or focus one `BrowserWindow` on `http://127.0.0.1:5273/window?open=<module>&app=<id>`. Same default session, so the same cookies. It uses the desktop preload (§4.2), `sandbox: true`, navigation locked to the desktop origin (`will-navigate`), `setWindowOpenHandler` sending only `https:` to `shell.openExternal`, and the SEC-05 `will-attach-webview` rule. `webviewTag` stays on for the desktop's Browser app (R04 §1.1).
- **In a browser:** `window.open(url, '_blank', 'noopener')`.

**Deep links.** `/window` reads `?open=<module>` and `?app=<id>` once on load and opens that window. Values are checked against `moduleWindowRegistry` ids; anything else is ignored.

**Curation (D24).** The desktop runs "as it is, under the route firewall". Most of its module windows call upstream routes that W01-SEC-01a unmounts in P0 (R04 §1.1 table). Showing those windows broken breaks "honest or absent" (master rule 6). So:
- **Boot set.** A boot audit loads `/window` behind the firewall and records every API call. The upstream routes the desktop shell needs to boot (expected: desktop spaces and their presence socket, `bgo/internal/handlers/routes_workspaces.go:32-36`) are remounted through `firewall/extras.go`, each with its W01-SEC-04a tenancy case in the same commit. W01 builds that harness in P7 for this.
- **Everything else stays unmounted:** the module windows that duplicate FounderOS (CRM, Tasks, Projects, Knowledge, Agents, Calendar and others) and `code`, which has no route upstream.
- `GET /api/v1/fos/desktop/apps` reports, for each registry app, whether every route it calls is mounted, read from gin's route table at boot. The patched `/window` hides apps that aren't shown. If a later decision remounts a group with its tenancy case, its app comes back with no W13 change.
- FounderOS never links to the desktop's duplicate modules (D24). Its deep links name only Terminal, Notes and the desktop itself.

**The desktop's Terminal.**
- **In the Electron desktop window:** the upstream `TerminalApp` finds `window.electron.terminal` (`electron-terminal.service.ts:53-59`) and gets Electron's PTY, behind the operator checks in §4.2.
- **In a browser tab:** upstream falls back to `GET /api/terminal/ws` (`TerminalShell.svelte:142`), a host shell (F-04). The patch replaces that fallback with a panel: "This terminal runs in Compute." with an Open Compute link to the workspace's terminal (§4.3). The desktop never opens `/api/terminal/ws`, and W01-SEC-01b keeps that path at 404 server-side, so both hold.

### 4.2 Local operator mode (how D8 is enforced)

W13 uses W01's operator mode as W01-SEC-07a defines it. "Local operator" means all four of these hold, checked on every use:
1. The API is bound to loopback, and `ENVIRONMENT` is not production.
2. The request carries `X-FOS-Operator` equal to `FOS_OPERATOR_SECRET`, compared in constant time. The secret is generated per launch, by Electron main for the packaged app and by `dev.sh` into `.run/` at mode 600 for the dev stack.
3. The signed-in user is the install operator: `fos_is_operator(uid)`, the first account on the install (W01-SEC-02b, migration 220).
4. For IPC, the sender is the main frame of a FounderOS window: the web app's origin, or the desktop origin for `fos:local-pty:*` only.

**Never from RemoteAddr.** Tailscale Serve (W14's phone recipe) forwards the phone's requests to `127.0.0.1`, so a loopback source address is not proof the caller sits at this Mac.

**How the secret travels.**
- W01's Electron code adds the header with `session.webRequest.onBeforeSendHeaders` for its own paths, so page JavaScript never holds the value.
- W13 extends that URL filter to `/api/v1/fos/local/operator`, `/api/v1/fos/canopy/**` and `/canopy/**`, on the local API origin, for requests from FounderOS's own windows.
- The header never goes to any other origin.

**The route.** `GET /api/v1/fos/local/operator` answers `{operator, reason}` using W01's check. The web app uses it to show or hide This Mac and Canopy. Electron main calls it, with the window's session cookies and the header, before it serves any `fos:local-pty:*` or `fos:local-fs:*` IPC.

**The local shell is Electron's PTY, not Go's (W01's Q-W01-1).**
- D8 says "the local owner, in Electron on loopback", and node-pty keeps every host shell off HTTP entirely. So W13 does not remount `/api/terminal/*` or `/api/filesystem/*`.
- W01-SEC-01b's probe lines for them stay, and W01-SEC-07f (operator-mode file routes) has nothing to guard in 2.1.
- W01-SEC-05a unregisters upstream's `terminal:*` channels. W13 reuses `pty-manager.ts`'s PTY core under `fos:local-pty:*`, and every handler:
  - runs W01's `assertTrustedSender` and the operator check;
  - ignores any renderer-supplied `shell` and `env`. The shell is the user's login shell if it is in `/etc/shells` and one of `zsh, bash, sh, fish`, and the env is `buildPtyEnv` with no renderer overlay;
  - requires `cwd` to resolve (realpath) inside the home folder.

**The desktop preload.** `desktop/src/preload/desktop.ts` exposes exactly one thing: `window.electron.terminal`, with upstream's shape (`electron-terminal.service.ts:53-59`), as a thin adapter over `fos:local-pty:*`. The main FounderOS window keeps no `window.electron`, so W01-SEC-05a's smoke assertion holds there (§11 conflict 1).

### 4.3 The IDE in Compute

**Targets.**
- **Cloud computers and sandboxes:** `/compute/$computerId`, tabs Terminal and Editor, manager and up (M06 §5.6).
- **This Mac:** `/compute/this-mac`, tabs Terminal and Editor, operator only. It is absent from the UI when `operator` is false, and the route itself shows "This Mac's terminal opens in the FounderOS app on this Mac."

**Terminal.**
- An interactive terminal, replacing today's line-mode tab (`tabs.tsx:204-220`): raw keystrokes, resize, copy and paste, scrollback, up to 5 tabs per person.
- Sandboxes and computers use M06's exec stream unchanged in shape: client frames `stdin`, `resize`, `close`; server frames `stdout`, `stderr`, `exit`, `error`, `close` (M06 §5.2). This Mac uses `window.fos.local.pty`.
- The view is the kit's `terminal` item in a new interactive mode, which W13 requests from the library session (xterm.js inside the kit's frame and tokens). Until it lands, the item is in `BLOCKERS.md` (master rule 5).
- A machine that isn't running shows "Start it to open a terminal." with Start, which goes through M06's 412 confirm and the spend gate.

**Editor.**
- A file tree (kit `file-tree`) and a code editor (Monaco, requested from the library as `code-editor`, lazy-loaded with the tab).
- Sandboxes use M06's files routes. This Mac uses `window.fos.local.fs`, rooted at the FounderOS home folder (`app:get-founderos-home`, `desktop/src/main/ipc/index.ts:336`).
- Text files up to 2 MB open. Larger or binary files offer Download.
- Save carries the file's `ETag`. If the file changed underneath, the server answers 409 `file_changed`, and the editor offers Reload or Overwrite. Leaving with unsaved changes asks first.
- Local fs IPC resolves every path with `fs.realpath` and refuses anything outside the root, so `..` and symlink escapes fail. 2.1 has no delete.

**Logging.** Input bytes and request headers are never logged, on the relay or in Electron (R04 §0 #2 and #3 found both upstream). Opening a terminal writes `computer.terminal` (as today). Saving a file writes `computer.file_saved` with the path and size, never the content.

**Demo workspace (W12, SEC-10).** Terminal and Editor run against the MIOSA fake. This Mac and Canopy are absent: no host shell on camera, and Canopy runtimes spend real model tokens.

### 4.4 Canopy

**Vendor (D20).**
- `services/canopy/` holds Canopy at a pinned commit. `services/canopy/UPSTREAM` records the SHA. `LICENSE` and `NOTICE` stay (Apache-2.0, R03 §4.2).
- `services/canopy/PATCHES.md` lists each FounderOS patch with a note for upstream. Patches stay in this build. Opening a PR to Roberto waits on Brody's word (D20).
- The fetch is read-only and named here, as master rule 1 requires: `git clone https://github.com/Miosa-osa/canopy` at the pinned SHA, then `mix deps.get` (hex.pm) and `pnpm install` (npm registry) to build.

**The three patches (R03 §4.7.3).**
- **(a) Configurable base:**
  - SvelteKit `paths.base = '/canopy'`.
  - One `API_BASE` (`/canopy/api/v1`) and one `WS_BASE` (`/canopy/socket`), relative by default, replacing the 8+ hardcoded `http://localhost:9190` and `ws://localhost:9190` sites (R03 §4.5 lists them: `lib/api/client.ts`, `scrollback.ts`, `sessions.ts`, `live-runs.ts`, `terminal-harness.svelte.ts`, `TerminalSession.svelte`, `CommandTile.svelte`, `CommitModal.svelte`).
- **(b) `RequireSharedSecret`:** a plug on the `:api` pipeline and a check in `UserSocket.connect/3`. They compare `x-canopy-secret` (the socket reads it from `x_headers` connect info) to `CANOPY_SHARED_SECRET` in constant time. A missing or wrong secret gets 401, and the socket refuses the connection.
- **(c) Origin check:** `check_origin` on in dev, not only prod (R03 §4.5: dev sets `check_origin: false`).

**Run.**
- **Dev stack:** `make fos-dev` (through `scripts/fos/dev.sh`) builds and starts Canopy's backend on `127.0.0.1:9190`, with `PHX_BIND_IP` unset.
  - `CANOPY_SHARED_SECRET` comes from `.env.fos` (generated once, mode 600, never committed), and Go reads the same value.
  - `MIOSA_API_URL` and `MIOSA_API_KEY` stay unset for Canopy, so Canopy can't make billable sandboxes outside FounderOS's spend gate. This is the same reasoning as upstream's compute routes (F-25).
  - `make fos-canopy-dev` and `make fos-canopy-verify` follow the `fos-lab-*` pattern.
  - If `mix` or the pinned Elixir/OTP isn't available, Canopy is skipped with a clear line in `fos_status`, and its status reads `not_installed`.
- **Database:** `scripts/fos/canopy-db.sh` (idempotent) creates role `canopy_app` (LOGIN, no SUPERUSER, no BYPASSRLS, no CREATEROLE, no CREATEDB) and database `canopy` owned by it, with the `vector` extension (Canopy needs pgvector, R03 §4.2). It revokes CONNECT on FounderOS's database from `canopy_app`. It lives on the existing Postgres (`:25432` in the dev stack), with no new server. It is a script, not a FounderOS migration, because `CREATE DATABASE` can't run inside a migration transaction.
- **Packaged app:** Electron main starts Canopy's `mix release` (staged by `desktop/scripts/stage-canopy.sh` into `resources/canopy/<platform>-<arch>/`, as `stage-engine.sh` stages the engine) on a random loopback port, with a per-launch secret. This happens only when the local server runs and a Postgres is reachable. Otherwise the status is `not_available_here` with the reason. The release's size is measured and logged in `BUILD-LOG.md`.
- **Hosted:** none in 2.1. Canopy has no users or tenancy (R03 §4.5), so a hosted install needs one Canopy per workspace in its own container or MIOSA computer (R03 §4.7.1). That waits on W15 and D14. With a non-loopback bind or `ENVIRONMENT=production`, every `/canopy` path answers 404 and nothing starts.

**Who may use it (D8).**
- Canopy's PTYs and agent runtimes run as the host user (R03 §4.5, last bullet). Reaching Canopy is therefore reaching a host shell, so the proxy requires local operator mode (§4.2), not only "owner or admin" as R03 §4.7.2 proposed.
- In a browser tab, on the phone, or for any other account, the Canopy launcher shows "Canopy runs on this Mac's own shell, so it opens in the FounderOS app on this Mac." (§11 conflict 3.)

**One workspace.** A Canopy instance belongs to one workspace, recorded in `fos_canopy_instances` (§5).
- The operator attaches it once ("Set up Canopy here").
- From any other workspace, the proxy answers 404, and status reads `other_workspace`.
- Moving it to another workspace means resetting Canopy's database (`canopy-db.sh --reset`), because Canopy keeps every session in one store.

**The proxy (Go, `internal/founderos/canopy`), in order:**
1. FounderOS session (upstream `auth`).
2. Local operator (§4.2).
3. The current workspace owns the instance.
4. CSRF by origin. Canopy's SPA doesn't send FounderOS's double-submit token. So every non-GET request, and the WebSocket upgrade, must carry `Origin` equal to the request's own origin and `Sec-Fetch-Site: same-origin`. `CSRFSkipper` exempts `/canopy/` only because this check replaces the token.
5. The route-group allow-list: health, workspaces, sessions (including SSE `/sessions/:id/events`), scrollback, worktree status, diff and commit, and runtimes. Parked modules (issues, goals, governance, knowledge bases and others, R03 §4.1) answer 404.
6. Strip `Cookie`, `Authorization` and every `X-FOS-*` header, so Canopy never sees FounderOS's session.
7. Add `x-canopy-secret`.
8. Forward to `CANOPY_URL`. A down sidecar gets 502 with the reason.

The WebSocket path `/canopy/socket/websocket` takes the same steps and relays Phoenix frames (`terminal:session:*`, `live_runs:*`, R03 §4.3).

**The SPA.** Go serves the patched build at `/canopy/` with an SPA fallback. A signed-out request redirects to `/login?next=/canopy/`. The CSP is `default-src 'self'; connect-src 'self'; frame-ancestors 'none'`. Same origin and same cookie, so there is no second sign-in (R03 §4.7.4).

**Open.** `window.fos.openCanopy()` opens or focuses one `BrowserWindow` on `<API origin>/canopy/`:
- no preload, `sandbox: true`, the same default session;
- navigation locked to `/canopy/`, and external links go only to `https:`;
- the operator header (§4.2) covers it, because `/canopy/` is on the local API origin.

There is no iframe, so FounderOS never runs a window manager inside its own window (R04 §1.3 option (b)). Outside Electron, the launcher only explains (Q1).

**Keys (R03 §4.7.5, §11 Q2).**
- FounderOS owns runtime API keys. On start, and when the key changes in Connections, Go pushes the Anthropic, OpenAI and Google keys from `creds` to Canopy's credentials API, server-side.
- Browser writes to Canopy's credential routes answer 403 "Keys are set in FounderOS Connections."
- Device-code sign-in flows (CLI logins with no key in the browser) pass through.
- Keys never appear in logs or responses.

### 4.5 Navigation

- **Sidebar (`nav.ts`).** Two launcher items go under Workforce, after Compute: **Desktop** and **Canopy**.
  - A launcher has `kind: 'launch'`. It opens a window instead of routing, and it is excluded from the 1 to 9 digit shortcuts, so existing shortcuts don't move.
  - Both can be switched off in Settings, like other switchable modules.
  - Canopy's launcher reads `/fos/canopy/status`. When the state isn't `ready`, it shows the reason in a tooltip and, for `not_set_up`, a Set up link (master §3.3).
- **Command palette.** Open Desktop; Open Desktop: Terminal (Electron only); Open Canopy; This Mac: Terminal (operator only); and, per running computer, "Terminal on <name>" and "Edit files on <name>".
- **Compute.**
  - The `/compute` header gets a This Mac tile (operator only).
  - Each row's menu gets Terminal and Editor (manager+, running).
  - `/compute/$id` gets the Terminal and Editor tabs.
- **Phone.** Below 600 px, none of these launch. W14 renders Compute status only, with "Open on a larger screen" for Terminal and Editor.

### 4.6 Security items this depends on

| SEC item (W01) | What W13 needs from it | W13's own proof |
|---|---|---|
| SEC-01 route firewall (W01-SEC-01a, 01b) | `/canopy` entries in `firewall/extras.go`. The desktop listener shares the router, so its upstream calls stay firewalled. `/api/terminal/*` and `/api/filesystem/*` stay on the removed-paths probe | W13-06, W13-28, W13-41 |
| SEC-04 upstream tenancy (W01-SEC-04a, P7) | The harness the desktop's boot set lands its cases in | W13-41 |
| SEC-07 terminal, IDE and files (W01-SEC-07a) | `FOS_OPERATOR_SECRET`, `X-FOS-Operator`, `fos_is_operator`, the Electron header injection W13 extends, and the production WebSocket origin list without the 3000 to 5999 localhost range (F-04: the desktop's port 5273 is inside that range today) | W13-10 to W13-12, W13-15, W13-18, W13-19 |
| SEC-05 Electron hardening (W01-SEC-05a, 05e) | The IPC registry and `assertTrustedSender`, `will-attach-webview`, permission deny-by-default, CSP. W13's desktop preload is the one scoped exception to "delete `window.electron`" (§11 conflict 1) | W13-08, W13-09 |
| SEC-02 exposure (W01-SEC-02a, 02b) | The loopback default the desktop listener inherits; the install operator | W13-03, W13-11 |
| SEC-03 Postgres roles | `canopy_app` never a member of `fos_app`, `bos_app` or the migrator | W13-25 |
| SEC-10 demo guard | No host shell and no Canopy in the demo workspace | W13-40 |
| SEC-15 gate checks | ZAP baseline also run against `:5273` and `/canopy/` | W13-04 |

---

## 5. Data model and migrations (range 270 to 274)

Only one table is needed. Terminal sessions and file saves go to the existing activity log, and secrets stay in `fos_workspace_secrets` and Electron memory.

**270 `fos_canopy_instances`**, which ends with `SELECT fos_apply_tenancy('fos_canopy_instances');` (RLS enabled and forced, the standard policy, as `175_fos_compute_worker_tokens.sql` does):

| Column | Type and rule |
|---|---|
| `id` | `uuid pk default gen_random_uuid()` |
| `workspace_id` | `uuid not null references workspaces(id) on delete cascade` |
| `mode` | `text not null check (mode in ('local'))`; `'workspace_vm'` is added when hosting lands |
| `base_url` | `text not null`, a loopback URL in `local` mode (checked in Go) |
| `version` | `text not null`, the vendored SHA from `services/canopy/UPSTREAM` |
| `status` | `text not null check (status in ('starting','ready','stopped','error'))` |
| `status_reason` | `text null`, scrubbed |
| `attached_by` | `text not null` (user id) |
| `created_at`, `status_at`, `health_at` | `timestamptz` |

Indexes:
- `unique (workspace_id)`;
- `create unique index uq_fos_canopy_local on fos_canopy_instances ((true)) where mode = 'local'`. One local Canopy per install. A second workspace's attach fails with 409 `other_workspace`, which tells only the install operator that another of their workspaces holds it.

The tenancy seed gets one row per test workspace, and the tenancy suite covers every `/api/v1/fos/canopy/**` route.

271 to 274 are reserved for W13 (for example `workspace_vm` mode when hosting lands).

---

## 6. Contract fragments

**`docs/founderos/openapi/desktop.yaml` (new; bundled by `scripts/fos/api-bundle.mjs`, then `npm run api:gen`):**

| Route | Auth and role | Response | Class |
|---|---|---|---|
| `GET /api/v1/fos/local/operator` | session; reads `X-FOS-Operator` | `{operator: boolean, reason: "ok"\|"not_electron"\|"not_loopback"\|"not_install_operator"\|"hosted"}` | read |
| `GET /api/v1/fos/desktop/apps` | member | `{available: boolean, url: string\|null, reason: string\|null, apps: [{id, shown, reason\|null}]}` | read |
| `GET /api/v1/fos/canopy/status` | member | `{state: "ready"\|"starting"\|"not_set_up"\|"not_installed"\|"not_available_here"\|"other_workspace"\|"error", reason\|null, version\|null, url: "/canopy/"\|null, health_at\|null}` | read |
| `POST /api/v1/fos/canopy/instance` | owner, operator; `Idempotency-Key` | 201 `CanopyInstance`; 409 `other_workspace`; 403 `not_operator` | write |
| `DELETE /api/v1/fos/canopy/instance` | owner, operator | 204 (detach; Canopy's data stays until `canopy-db.sh --reset`) | destroy |

**`docs/founderos/openapi/compute.yaml` (edit):**
- `GET /computers/{id}/files/content` adds an `ETag` response header (a hash of size and modified time).
- `PUT /computers/{id}/files/content` accepts `If-Match` and answers `409 {error: "file_changed", current_etag}` when it differs. No `If-Match` keeps today's behaviour, for M02's uploads.

**Passthrough, not in OpenAPI (Canopy's own API), in the route-firewall allow-list:**
- `GET /canopy/` and `/canopy/*` (static SPA)
- `GET|POST|PUT|PATCH|DELETE /canopy/api/v1/<allowed group>/**`
- `GET /canopy/socket/websocket`

**IPC (Electron preload; types in `desktop/src/preload/fos-types.ts`):**
```ts
window.fos.openDesktop(module?: string, app?: string): Promise<void>
window.fos.openCanopy(): Promise<void>
window.fos.local.pty: { available(), create({cols, rows, cwd?}), input(id, data), resize(id, cols, rows), kill(id), onData(cb), onExit(cb) } // no shell, no env
window.fos.local.fs: { root(), list(path), read(path) -> {text, etag}, write(path, text, etag) -> {etag} | {error: "file_changed"} }
// desktop window only:
window.electron.terminal // upstream's shape (preload/index.ts:401-420); shell and env are ignored by main
```

---

## 7. Items

All items are phase P7. "Fakes" means `FOS_FAKES=miosa` for anything that touches Compute.

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W13-01 | Desktop production build: `make fos-desktop` (`ELECTRON_BUILD=true`, `VITE_FOS_SAME_ORIGIN=1`) into `frontend/build`; `dev.sh` rebuilds when stale | `scripts/fos/desktop-build-check` (build exists, newer than sources, bundle has no `localhost:8801` or `localhost:9190`) | P7 | |
| W13-02 | Same-origin API, WebSocket and terminal bases in `runtime.ts` when `VITE_FOS_SAME_ORIGIN=1` | `frontend` vitest `src/lib/config/runtime.fos.test.ts › same origin when flagged` | P7 | |
| W13-03 | Go desktop listener on `SERVER_HOST:FOS_DESKTOP_PORT` (5273): static build, SPA fallback, the same router; off when `FOS_DESKTOP_DIR` has no build | `go test ./internal/founderos/desktophost -run 'TestListenerLoopbackDefault\|TestSPAFallback\|TestSharesRouter\|TestOffWithoutBuild\|TestNonLoopbackFollowsSEC02'` | P7 | W01 SEC-02 |
| W13-04 | Desktop headers: static gets `X-Frame-Options: SAMEORIGIN` and CSP `frame-ancestors 'self'`; API responses keep `DENY` | `TestStaticFramesSelf`, `TestAPIKeepsDeny`; ZAP baseline on `:5273` in the SEC-15 gate | P7 | W01 SEC-15 |
| W13-05 | Deep links `?open=<module>&app=<id>` in `/window`, checked against the registry | `web/tests/e2e/desktop-host.spec.ts › open=terminal opens the terminal`, `› unknown open is ignored` | P7 | W13-03 |
| W13-06 | Desktop app curation: `GET /fos/desktop/apps` from the mounted route table; `/window` hides apps that aren't shown (D24) | `TestDesktopAppsFollowMountedRoutes` (an unmounted group hides its app); `desktop-host.spec.ts › unmounted apps absent` | P7 | W01 SEC-01 |
| W13-07 | Desktop Terminal in a browser tab shows "This terminal runs in Compute." with Open Compute; never opens `/api/terminal/ws` | `desktop-host.spec.ts › browser terminal links to compute` (asserts no request to `/api/terminal/ws`) | P7 | W13-13 |
| W13-08 | Electron desktop and Canopy windows: open or focus one of each, same session, `sandbox: true`, navigation locked to their origin or path, `https:`-only external links; the desktop window has the desktop preload, the Canopy window has none | `desktop/tests/electron/desktop-window.spec.ts › opens on deep link`, `› second call focuses`, `› off-origin navigation blocked`, `› canopy window has no preload` (with `FOS_HIDE_WINDOW=1`) | P7 | W02, W01 SEC-05 |
| W13-09 | Desktop preload exposes only `electron.terminal`, an adapter over `fos:local-pty:*`; the main window has no `window.electron`; W01's IPC registry test still passes | `desktop-window.spec.ts › desktop exposes terminal only`; `smoke.spec.ts` (W01-SEC-05a's `typeof window.electron === 'undefined'` in the main window); `desktop/src/main/ipc/registry.test.ts` | P7 | W01-SEC-05a |
| W13-10 | Local PTY on `fos:local-pty:*` (the `pty-manager.ts` core): `assertTrustedSender`, operator check, login shell from the allowlist, renderer `shell` and `env` ignored, `cwd` realpath inside home | `desktop/src/main/terminal/local-pty.test.ts › refuses webview sender`, `› refuses non-operator`, `› ignores renderer env`, `› ignores renderer shell`, `› refuses cwd outside home` | P7 | W01-SEC-05e, SEC-07a |
| W13-11 | `GET /fos/local/operator` on W01's check: true only with the secret, loopback bind, not production, `fos_is_operator`; never from RemoteAddr | `go test ./internal/founderos/desktophost -run 'TestOperatorNeedsSecret\|TestOperatorNotGrantedByLoopbackAlone\|TestOperatorOnlyInstallOperator\|TestOperatorOffWhenHosted'` | P7 | W01-SEC-02b, SEC-07a |
| W13-12 | W01's header injection extended to `/api/v1/fos/local/operator`, `/api/v1/fos/canopy/**` and `/canopy/**`, including the WebSocket upgrade; never sent to another origin; page script can't read it | `desktop/tests/electron/desktop-window.spec.ts › operator header on local api only`, `› header on the canopy socket upgrade`, `› not sent to other origins` (echo server on another port) | P7 | W01-SEC-07a |
| W13-13 | Interactive terminal in Compute on the exec stream: raw keys, resize, copy and paste, 5 tabs, Start when not running | `web/tests/e2e/compute-ide.spec.ts › sandbox terminal: echo, resize, tabs`, `› not running offers start`; vitest `src/modules/compute/ide/terminal.test.tsx` | P7 | library `terminal` interactive mode; M06 |
| W13-14 | MIOSA fake honours PTY semantics (resize, raw echo, prompt) | `go test ./internal/founderos/miosa/fake -run TestFakePTYResize` | P7 | |
| W13-15 | The relay never logs input bytes or headers | `go test ./internal/founderos/compute -run 'TestRelayNeverLogsInput\|TestRelayNeverLogsCookie'` | P7 | W01-SEC-07a |
| W13-16 | Editor tab: file tree and Monaco on M06 files, text up to 2 MB, save with ETag, conflict choice, unsaved-changes guard, lazy-loaded | `compute-ide.spec.ts › open edit save`, `› conflict offers reload or overwrite`, `› large file offers download`, `› leaving with changes asks` | P7 | library `code-editor` |
| W13-17 | Files ETag and `If-Match` 409 `file_changed`; no `If-Match` unchanged for M02 | `go test ./internal/founderos/compute -run 'TestFileETag\|TestPutIfMatch409\|TestPutWithoutIfMatchUnchanged'`; `TestRoutesMatchContract` | P7 | |
| W13-18 | This Mac (`/compute/this-mac`): Terminal on `window.fos.local.pty`, Editor on `window.fos.local.fs`; absent for non-operators | `desktop/tests/electron/this-mac.spec.ts › terminal runs echo`, `› editor saves inside root`; `compute-ide.spec.ts › this mac absent in a browser` | P7 | W13-10 to W13-12 |
| W13-19 | Local fs IPC: sender check, operator check, realpath confinement to the root, 2 MB limit, no delete | `desktop/src/main/local-fs/ipc.test.ts › refuses ../`, `› refuses symlink escape`, `› refuses webview sender`, `› refuses over 2 MB` | P7 | W01-SEC-05e, SEC-07a |
| W13-20 | Activity: `computer.file_saved` (path and size only) | `go test ./internal/founderos/compute -run TestFileSaveRecordsActivityNoContent` | P7 | |
| W13-21 | Vendor Canopy at a pinned SHA in `services/canopy/` with `UPSTREAM`, `LICENSE`, `NOTICE`, `PATCHES.md` | `scripts/fos/canopy-verify` (SHA matches, NOTICE present, every patch in `PATCHES.md` applied) | P7 | the named read-only fetch |
| W13-22 | Patch (a): `paths.base` `/canopy`, one `API_BASE` and `WS_BASE`, the 8+ hardcoded sites removed | Canopy `pnpm --dir services/canopy/desktop test`; `canopy-verify` grep finds no `localhost:9190` in source or build | P7 | W13-21 |
| W13-23 | Patch (b): `RequireSharedSecret` on `:api` and in `UserSocket.connect` | ExUnit `services/canopy/backend/test/canopy_web/plugs/require_shared_secret_test.exs` (401 without, socket refused without, constant-time compare) | P7 | W13-21 |
| W13-24 | Patch (c): `check_origin` on in dev | ExUnit `services/canopy/backend/test/canopy_web/check_origin_config_test.exs` | P7 | W13-21 |
| W13-25 | `canopy-db.sh`: role `canopy_app` and database `canopy` with `vector`; no CONNECT on FounderOS's database; idempotent; `--reset` | `go test ./internal/founderos/canopy -run TestCanopyRoleIsolated` (no superuser, no BYPASSRLS, no membership in `fos_app`, `bos_app` or the migrator, CONNECT refused) | P7 | W01 SEC-03 |
| W13-26 | Dev stack runs Canopy on `127.0.0.1:9190` with the shared secret from `.env.fos` (mode 600) and its MIOSA path off; `fos_status` and `dev-verify` report it; `make fos-canopy-dev`, `make fos-canopy-verify` | `scripts/fos/canopy-verify` (bound to loopback, 401 without secret, healthy through the proxy); `BUILD-LOG.md` row | P7 | W13-21 to W13-25 |
| W13-27 | Migration 270 `fos_canopy_instances`, RLS forced, one local instance per install | `go test ./internal/founderos/canopy -run 'TestMigration270\|TestCanopyInstancesRLS\|TestOneLocalInstance'`; tenancy suite | P7 | |
| W13-28 | Go proxy `/canopy/api/v1/**` and `/canopy/socket/websocket` with the steps in §4.4 | `go test ./internal/founderos/canopy -run 'TestProxyNoSession401\|TestProxyNotOperator403\|TestProxyOtherWorkspace404\|TestProxyCrossSite403\|TestProxyParkedGroup404\|TestProxyStripsCookieAddsSecret\|TestSocketProxyFrames\|TestProxyDown502'` (httptest fake Canopy); `TestMountedRoutesMatchAllowList` | P7 | W01 SEC-01, SEC-07 |
| W13-29 | Canopy SPA at `/canopy/`: SPA fallback, sign-in redirect, own CSP | `TestCanopyStaticNeedsSession`, `TestCanopyStaticCSP`; `web/tests/e2e/canopy.spec.ts › opens signed in` | P7 | W13-22 |
| W13-30 | The allow-list matches what the SPA uses: loading the SPA, opening a session and a terminal make no call outside it | `canopy.spec.ts › no call outside the allow-list` (needs Canopy in the stack; logged in `BLOCKERS.md` when the toolchain is missing) | P7 | W13-26 |
| W13-31 | Keys: FounderOS pushes runtime keys to Canopy on start and on change; browser writes to Canopy credentials get 403; device-code flows pass | `go test ./internal/founderos/canopy -run 'TestKeysPushedOnStart\|TestKeysPushedOnChange\|TestBrowserCredentialWrite403\|TestKeyNeverInLogs'` | P7 | M10 creds |
| W13-32 | `GET /fos/canopy/status`, `POST` and `DELETE /fos/canopy/instance` | `TestCanopyStatusStates` (each state), `TestAttachOwnerOperatorOnly`, `TestAttachOtherWorkspace409`; `TestRoutesMatchContract` | P7 | W13-27 |
| W13-33 | Packaged app: Electron starts Canopy's release on a random loopback port with a per-launch secret when the local server and a Postgres are present; size recorded | `npm --prefix desktop run test:packaged › canopy healthy` on a fresh `npm run make`; `BUILD-LOG.md` size row | P7 | W02; a Postgres for the packaged app (§11 Q4) |
| W13-34 | Hosted stance: a non-loopback bind or production means every `/canopy` path is 404 and nothing starts; the hosted build (`-tags fos_hosted`, W15-11) registers no `desktophost` or `canopy` route and has no local PTY or Canopy code path | `TestCanopyOffWhenHosted`; `go test -tags fos_hosted ./internal/founderos/... -run TestHostedBuildHasNoLocalShellOrCanopy` | P7 | W15-11 |
| W13-35 | Sidebar launchers Desktop and Canopy (`kind: 'launch'`, no digit shortcut, switchable, Canopy shows its state and reason) | vitest `src/app/nav.test.ts › launchers`; `web/tests/e2e/nav-launchers.spec.ts › desktop opens`, `› canopy not ready shows reason`, `› canopy set up link` | P7 | W02 |
| W13-36 | Command palette entries (§4.5) | `web/tests/e2e/cmdk.spec.ts › desktop, canopy and ide entries`, `› operator entries absent in a browser` | P7 | |
| W13-37 | Compute entry points: This Mac tile, row menu Terminal and Editor, `/compute/$id` tabs | `compute-ide.spec.ts › entry points by role` (member sees none, manager sees both) | P7 | |
| W13-38 | `docs/founderos/CHANGES.md` lists every upstream file W13 changes, each with a one-line reason | the regenerated list (`git diff --name-status upstream/main..HEAD`) has no file missing from `CHANGES.md` | P7 | |
| W13-39 | `SETUP.md`: Desktop, IDE and Canopy sections (ports, make targets, the operator rule, how to switch each off) | the doc exists; the SEC-13 docs-touched check passes | P7 | W01 SEC-13 |
| W13-40 | Demo workspace: Terminal and Editor on the MIOSA fake; This Mac and Canopy absent | `compute-ide.spec.ts › demo uses the fake, no this mac, no canopy`; the SEC-10 egress-deny run | P7 | W12, W01 SEC-10 |
| W13-41 | Desktop boot set: a boot audit of `/window` behind the firewall; the routes it needs to boot are remounted through `firewall/extras.go`, each with its tenancy case in the same commit; duplicates stay unmounted and hidden | `desktop-host.spec.ts › boots with no failed api call`; `go test ./cmd/server -run 'TestMountedRoutesMatchAllowList\|TestUpstreamTenancyCoversAllowList'`; the audit's call list in `BUILD-LOG.md` | P7 | W01-SEC-01a, SEC-04a |

**Count: 41 items** (W13-01 to W13-41).

---

## 8. Upstream files touched (each listed in `docs/founderos/CHANGES.md` in the same commit)

| File | Change |
|---|---|
| `desktop/backend-go/cmd/server/main.go` | one call starting the desktop listener (already in CHANGES for `SERVER_HOST`; the line is extended) |
| `desktop/backend-go/cmd/server/routes.go` | `founderos.RegisterRoot(router, deps)` for `/canopy`, beside W15-04's `webserve` hand-off (§3.2) |
| `frontend/src/lib/config/runtime.ts` | same-origin bases when `VITE_FOS_SAME_ORIGIN=1` |
| `frontend/src/routes/window/+page.svelte` | `?open=` and `?app=` deep links; hides apps `/fos/desktop/apps` marks not shown |
| `frontend/src/lib/components/terminal/TerminalShell.svelte` | browser fallback becomes the Open Compute panel instead of `/api/terminal/ws` |
| `desktop/src/main/terminal/pty-manager.ts` | its PTY core is exported for `fos:local-pty:*` (W01-SEC-05a has already removed the `terminal:*` registrations) |
| `desktop/src/preload/index.ts` | `window.fos.openDesktop`, `openCanopy`, `local.pty`, `local.fs` (already in CHANGES) |
| `desktop/src/main/index.ts` | registers the desktop window, operator header, local fs and Canopy manager (already in CHANGES) |
| `desktop/vite.preload.config.ts`, `desktop/forge.config.ts` | second preload entry; Canopy resources (already in CHANGES) |
| `Makefile`, `.env.example` | `fos-desktop`, `fos-canopy-*`; new variables (already in CHANGES) |

New files W13 adds under upstream folders (`desktop/src/main/desktop-window.ts`, `terminal/local-pty.ts`, `local-fs/**`, `canopy/**`, `desktop/src/preload/desktop.ts`, `desktop/scripts/stage-canopy.sh`) are FounderOS's own and listed under "Areas that are entirely FounderOS's own". `services/canopy/` is listed there too, as a vendored Apache-2.0 component with its own `NOTICE`.

---

## 9. Environment

| Variable | Default | Notes |
|---|---|---|
| `FOS_DESKTOP_DIR` | `frontend/build` in the dev stack; `<resources>/desktop` packaged | no build means no listener |
| `FOS_DESKTOP_PORT` | `5273` | bound to `SERVER_HOST` (loopback by default) |
| `CANOPY_URL` | `http://127.0.0.1:9190`; a random loopback port in the packaged app | Go's proxy target |
| `CANOPY_SHARED_SECRET` | generated into `.env.fos` (mode 600) in the dev stack; per launch in the packaged app | never logged, never sent to the browser |
| `FOS_CANOPY` | `on` when `mix` and the pinned toolchain are present | `off` skips Canopy in `dev.sh` |
| `VITE_FOS_SAME_ORIGIN` | `1` for FounderOS's desktop build | build-time only |

The operator secret, `FOS_OPERATOR_SECRET`, is W01-SEC-07a's and is not redefined here.

---

## 10. Tests (summary)

- **Go:** `go test ./internal/founderos/desktophost/... ./internal/founderos/canopy/... ./internal/founderos/compute/... ./internal/founderos/miosa/...` with every test in §7, plus the tenancy suite on `/api/v1/fos/canopy/**` and the route-firewall test with the `/canopy/**` entries.
- **Canopy:** `mix test` in `services/canopy/backend` (including W13-23 and W13-24) and `pnpm test` in `services/canopy/desktop`, in the phase gate whenever Canopy is present.
- **Web:** vitest for `ide/`, `launch.ts` and `nav.ts`; Playwright `compute-ide`, `canopy`, `desktop-host`, `nav-launchers`, `cmdk`. Fakes on, headless.
- **Electron:** `test:electron` with `FOS_HIDE_WINDOW=1` (`desktop-window`, `this-mac`, `smoke`); `npm test` for `pty-manager.test.ts` and `local-fs/ipc.test.ts`; `test:packaged` for W13-33.
- **Honesty and quality:** `/compute/this-mac` and the Compute tabs join the honesty runner (layout kept, §3.3) and the flicker harness (W03).

---

## 11. Risks, conflicts and open questions

### 11.1 Conflicts with the master spec or research, and how this spec resolves them

1. **SEC-05 versus D7.** W01-SEC-05a deletes the `window.electron` bridge, but the desktop's Terminal needs `window.electron.terminal` (R04 §1.3; `electron-terminal.service.ts:53-59`). Resolution:
   - only the desktop window's own preload exposes it, as an adapter over the operator-gated `fos:local-pty:*` channels;
   - W01-SEC-05a's smoke assertion stays true for the FounderOS main window, and its registry test stays true because every channel is in `window.fos`.
   W01 should word 05a as "no `window.electron` in the main window".
2. **W01's Q-W01-1 (the local shell).** W01's default is Go's host PTY in operator mode. D8 and this brief say the local owner uses Electron's PTY, and W01 allows W13 to choose it. Resolution: Electron's node-pty.
   - W13 does not remount `/api/terminal/*` or `/api/filesystem/*`. W01-SEC-01b keeps them at 404, and W01-SEC-07f has nothing to guard in 2.1.
   - W01 should record Q-W01-1 as settled.
3. **D8 versus R03 §4.7.2.** R03 gates the Canopy proxy on "owner or admin". Canopy's PTYs and runtimes are host shells (R03 §4.5), so D8 makes Canopy operator-only: in Electron on this Mac. So the master done line "the BusinessOS desktop and Canopy open from FounderOS with the same sign-in" holds for Canopy in Electron on the Mac only. In a browser or on the phone, the launcher says why it won't open.
4. **D24 and phase order.**
   - The desktop's module windows need upstream routes that W01-SEC-01a unmounts in P0. Master §5 puts SEC-04 in P9, but W01 builds its harness (W01-SEC-04a) in P7 for W13.
   - Resolution: W13 remounts only the desktop's boot set, with its tenancy cases (W13-41). The duplicate modules stay unmounted and hidden, not shown broken. That narrows D24's "shown as they are" (§11.3).
5. **Master §3.1 names one W13 upstream touch point** ("serving the desktop build"). Delivering D7 and D8 also needs:
   - the root route registration (`cmd/server/routes.go`, which W15-04 also changes);
   - three upstream Svelte patches;
   - `pty-manager.ts` (§8).
   All of these are listed in `CHANGES.md`.
6. **The proxy path.** R03 §4.7.2 put the proxy at `/api/v1/fos/canopy/*`. Master D7 says `/canopy`, and this spec follows the master. That is why the root hook is needed, and why `/canopy/` is CSRF-checked by origin instead of by token.
7. **Rule 5 (the kit is the only UI, with two named exceptions).** An interactive terminal and a code editor aren't in the kit. W13 requests both from the library session (`terminal` interactive mode, `code-editor`) and logs them in `BLOCKERS.md` until they land, instead of claiming a third exception.

### 11.2 Risks

- **Canopy's maturity.** Single maintainer, idle since early October, honest that auth and packaging lack evidence (R03 §4.4). Treat it as a beta behind the proxy.
- **Toolchain.** R03 §4.2 records Elixir 1.19.5 on OTP 28. This Mac has Elixir 1.20.5 on OTP 29 (`elixir --version`, 2026-11-23). Canopy may not compile here. `fos_status` reports it, and W13-26 and W13-30 go to `BLOCKERS.md` with the exact error.
- **The packaged app has no bundled Postgres** (R04 §3.2 #1), and no 2.1 workstream owns bundling it. Packaged Canopy works only when a Postgres is reachable (§11.3 Q4).
- **Dev Postgres trusts local logins** (`scripts/dev-local.sh:373`, `-A trust`). `canopy_app`'s isolation in the dev stack rests on grants and CONNECT, not passwords.
- **Header injection on WebSocket upgrades.** That `onBeforeSendHeaders` reaches the WebSocket handshake in Electron 45 is unverified. W13-12 includes a WebSocket case. If it fails, Electron main fetches a single-use ticket (30 s, bound to the session) from the server with the header, and hands only that ticket to the page for the one upgrade. The secret itself never reaches page script. The result is recorded in `BUILD-LOG.md`.
- **Exec stream PTY semantics on real MIOSA** (tty allocation, resize) are proven only on the fake until M06's live exec check runs with a key.
- **Two more design languages** (the Svelte desktop and Canopy's SPA) beside Glass. Both open in their own windows, so nothing nests.
- **Monaco's bundle size.** It loads only with the Editor tab, so the 2.0 web budgets hold on every other route.
- **The desktop's 3D mode** asks for the camera (MediaPipe). SEC-05's deny-by-default permission handler blocks it. Hand tracking stays off and is not a W13 goal.

### 11.3 Open questions, mapped to master §11, with the defaults taken

| # | Question | Default |
|---|---|---|
| D19 | Is Canopy the IDE? | No (master). The IDE is Compute's terminal and editor (§4.3). Canopy is its own launcher |
| D20 | Patches upstream or a fork? | Kept in `services/canopy/` with `PATCHES.md` notes. A PR to Roberto only on Brody's word |
| D24 | The desktop's duplicate modules | Shown as they are under the route firewall; FounderOS doesn't link to them. W13 remounts only the desktop's boot set, with tenancy cases (W13-41); duplicates whose routes aren't mounted are hidden, not shown broken (§11.1 conflict 4) |
| New, Q1 | Canopy outside Electron (a browser on this Mac, the phone, other accounts) | Not in 2.1: Canopy is a host shell, so D8 keeps it operator-only. A per-workspace Canopy on a MIOSA computer comes with hosting (W15, D14) |
| New, Q2 | Who owns Canopy's runtime keys | FounderOS Connections, pushed to Canopy; one store (R03 §4.7.5). The alternative is Canopy's own Vault |
| New, Q3 | The desktop's Terminal in a browser tab | A link to Compute's terminal. The alternative is wiring upstream's remote-terminal mode (`TerminalShell.svelte:72-140`) to M06's exec stream, which duplicates the Compute terminal |
| New, Q4 | Bundled Postgres for the packaged app (R04 §3.2 #1) | Unassigned in the master. W13-33 runs against a reachable Postgres and logs the gap in `BLOCKERS.md`. The coordinator should give it an owner (W02 or W15) |

The coordinator assigns master numbers to the new questions, to avoid collisions with other workstream specs written in parallel.
