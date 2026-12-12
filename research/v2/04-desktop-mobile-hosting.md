# 04 Desktop, IDE, terminal, OptimalEngine, mobile and hosting

Research for the next spec, covering NEXT-SPEC-NOTES §6 (OptimalEngine must work), §12 (demo workspace, for the no-side-effects rule), §13 (BusinessOS desktop, IDE, availability), §16 (mobile) and SPEC §4 and §13 Q1 (hosting). Written 2026-11-23.

**Method.** Code reading only. No service was started, stopped or changed; the stack on 25432, 26379, 4200, 8801 and 5300 was left alone. Every claim cites a file. "Read from code" means it wasn't run. Web sources are listed at the end. Canopy (§13) is outside this brief and isn't covered here.

Paths are relative to `~/projects/FounderOS-2.0`. `bgo/` is short for `desktop/backend-go/`.

---

## Recommendations at a glance

| Area | Recommendation |
|---|---|
| 1. Desktop and IDE | Serve the Svelte desktop's production build from the Go server on a second loopback port (`127.0.0.1:5273`), the same host as the API, so the session cookie is shared. Open `/window` in its own Electron window and in a browser tab, with deep links from FounderOS. Don't iframe it into FounderOS pages. Port Terminal, Files and an editor into React later, as FounderOS modules. There is no working upstream IDE to bring over (§1.2). |
| 2. Terminal | Never give a network client a host shell. In Electron on your own Mac, the Terminal uses Electron's own node-pty over IPC, which both shells already have. Everywhere else (browser, phone, hosted, other users), it uses M06 Compute's exec stream to a MIOSA sandbox, which already has role checks, workspace scoping and an activity log. Go's host-PTY mode fails closed unless Docker containers are on. Fix the five findings in §0 first. |
| 3. OptimalEngine and packaged sign-in | Fix packaged sign-in by making the page same-site with the API. The packaged app loads the web build from the Go server it talks to (`http://127.0.0.1:<port>/` locally, the hosted origin when hosted), not from `app://localhost`. SameSite=Lax then works exactly as it does in dev Electron today, with no change to upstream's cookie code. Offline on one Mac also needs bundled Postgres with pgvector and per-install secrets. `make fos-app` is a production `web/` build plus the stack plus Electron (§3.4). |
| 4. Mobile | Don't build on `/api/mobile/v1`. It serves upstream tasks, daily log and chat, not FounderOS data, and it has an IDOR (§0). Make `web/` a PWA with `vite-plugin-pwa` (injectManifest), an IndexedDB-persisted query cache for offline reads, an outbox for idea capture only, and Web Push on upstream's existing VAPID service. For personal use now: Tailscale Serve to the Mac. For anyone else: hosted. |
| 5. Hosting | Minimum viable is one box: TLS proxy, Go API (also serving `web/dist`), OE container on a volume, Postgres 16 with pgvector, an S3-compatible bucket, and Content Lab when it goes live. Redis is only needed past one API instance. Eight code changes come first (§5.2). My recommendation is Tailscale now and one-box hosting before anyone else uses it. It's Brody's call. |

---

## 0. Findings that need action first

These came up while reading the terminal and auth code. #1 applies to the stack running on Brody's Mac today. All are read from code and not exploited.

| # | Severity | Finding | Where |
|---|---|---|---|
| 1 | Critical | **The Go API listens on every interface, not loopback.** `Addr: ":" + port`, so `:8801` is reachable from the LAN (café Wi-Fi, office). Sign-up is open and returns a session at once (`auth_email.go` SignUp, `routes_auth.go:23`). A non-browser client can send any `Origin` header, so the WebSocket origin check doesn't stop it. Together: anyone on the same network can register, open `/api/terminal/ws` and get a shell as Brody, or read, write and delete anything in his home folder through `/api/filesystem/*`. Postgres, Redis and Vite are bound to loopback; only the API isn't. | `bgo/cmd/server/main.go:52,74`; `bgo/internal/handlers/routes_infra.go:14-37`; `scripts/dev-local.sh:386,455` (Postgres default `listen_addresses`, Redis `--bind 127.0.0.1`) |
| 2 | Critical | **Every keystroke typed in the terminal is logged at Info,** as text and hex, before and after sanitizing. Passwords, tokens and `export KEY=` lines land in `.run/backend.log`. The sanitizing logger can't mask single characters. | `bgo/internal/terminal/websocket.go:325,370` |
| 3 | High | **Request headers, including `Cookie`, are logged** on every terminal connect. That puts the signed session token in the log. | `bgo/internal/handlers/terminal.go:58` |
| 4 | High | **Mobile chat IDOR.** `GET /api/mobile/v1/chat/history/:id` and `POST /chat/message` read and write any conversation by ID with no ownership check. | `bgo/internal/handlers/mobile_chat.go:46,108`; `bgo/internal/database/queries/mobile.sql:165-179` |
| 5 | High | **The terminal input sanitizer isn't a security control.** It is a regex blocklist applied to each WebSocket message. xterm sends one message per keystroke (`TerminalShell.svelte:215-217`), so a typed `rm -rf ~` arrives as single characters and never matches. Only pasted text is checked as a whole. Treat it as a typo guard, and say so in the spec. | `bgo/internal/terminal/sanitizer.go:89-151,400-432` |

**Immediate mitigation for #1 without touching code:** turn on the macOS firewall (System Settings, Network, Firewall). The real fix is a bind setting that defaults to `127.0.0.1` (GladOS already has `GLADOS_HOST` for this). It's a one-line change in `main.go`, but it is an upstream core file. I haven't checked how the firewall treats the unsigned `.run/backend` binary.

---

## 1. The BusinessOS desktop and IDE

### 1.1 What `/window` is

`frontend/src/routes/window/+page.svelte` is 2,480 lines. It is a macOS-style desktop built from `MenuBar`, `Dock`, `DesktopIcon`, `Window` (drag, snap zones, multiple desktops), `SpotlightSearch`, a boot screen, onboarding, an animated background, an optional three.js 3D desktop (`desktop3d/`, with MediaPipe hand tracking and voice control) and an OSA orb. Each window's body is chosen by `frontend/src/lib/components/window/WindowContent.svelte`:

| App | Component | Needs from the Go backend (or elsewhere) |
|---|---|---|
| Terminal | `components/terminal/TerminalApp.svelte` (tabs, splits, an AI chat pane, a Monaco pane) | Inside upstream's Electron: node-pty over IPC (`window.electron.terminal`, `lib/services/electron-terminal.service.ts`). In a browser: `GET /api/terminal/ws` (`lib/services/terminal.service.ts:72-74`). In "production" mode: `GET /api/computer/terminal-session`, which is on only when `MIOSA_API_KEY` is set, and FounderOS keeps that key empty (SPEC R5). So that path is off. |
| Files / Finder | `components/desktop/FileBrowser.svelte` | `/api/filesystem/list, read, download, info, quick-access, mkdir, upload, delete`. Without Docker, these are confined only to the server user's home folder (`bgo/internal/handlers/filesystem_security.go`, called with `os.UserHomeDir()` in `filesystem_files.go:101` and others). `filepath.Abs` doesn't resolve symlinks. |
| Browser / workspace apps | `<webview partition="persist:businessos-webapps">` in Electron, an iframe otherwise | `/api/v1/apps`, `/apps/catalog`. The `<webview>` tag needs `webviewTag: true`, which FounderOS's window already sets (`desktop/src/main/window.ts:102`). |
| Module windows (54 registry entries, some aliases) | iframes of upstream SvelteKit routes with `?embed=true` (`moduleWindowRegistry.ts`): dashboard, tasks, projects, crm, knowledge, agents, calendar, inbox, finance, `code` and more | Each route's upstream API. These duplicate FounderOS modules (two Agents, two Knowledge, two Calendar) and write upstream tables, not `fos_*`. `code` points at `/code`, which has no route under `frontend/src/routes/(app)/`. |
| OSA apps | iframe of a deployed app URL | `/api/v1/osa/deployments`, plus OSA at `:18080` or Docker sandboxes (`SANDBOX_ENABLED`, default false) |
| Desktop spaces and presence | `stores/desktopPresenceStore` | `/api/v1/workspaces/:id/desktop-spaces` and its presence WebSocket (`bgo/internal/handlers/routes_workspaces.go:32-36`) |
| Notes, settings, Spotlight | local | `localStorage` and window data |

Upstream's Svelte app isn't started by `make fos-dev` (SETUP "Ports": 5273 is `make dev-local` only). In a browser, it calls the API with relative `/api/v1` paths (`frontend/src/lib/config/runtime.ts`, `getApiBaseUrl`). That only works when the page and API share an origin, which its Vite dev server provides with a proxy (`frontend/vite.config.ts:35-57`). The terminal and backend URLs default to `http://localhost:8801` (`runtime.ts`, `LOCAL_BACKEND_URL`), and `localhost` is a different cookie host from `127.0.0.1`.

### 1.2 The "IDE" that exists upstream

There is no working IDE. These are the pieces:

| Piece | State |
|---|---|
| `frontend/src/lib/editor/` (`MonacoEditor`, `MonacoDiffEditor`, a theme, language detection; `monaco-editor` ^0.55) | A working Monaco wrapper |
| Terminal "Switch to Editor" pane (`TerminalPane.svelte:160-190`) | It can't open a file: no `edit` command exists (`businessos_init.sh` has none), and `setPaneFile` is only called from the editor's own change handler. Save is `console.log` (`TerminalPane.svelte:96-98`). |
| `stores/generated-apps/editorStore.svelte.ts` (file tree, tabs, save) | Not imported anywhere. Its save calls `PUT /api/osa/module-instances/:id/files`, which no route serves (`bgo/internal/handlers/routes_osa.go:106-110`). |
| `routes/window/osa/[id]` | A read-only viewer for OSA workflow files (preview, copy, download, "install as module") |
| `routes/(app)/builders` | CRUD of "builder" records (form, flow), not code editing |
| `routes/(app)/sandbox` | An iframe preview of a URL kept in `localStorage` |
| `bgo/internal/container/` | Docker sandboxes for OSA apps and terminal containers, off by default (`CONTAINER_MANAGER_ENABLED=false`, `SANDBOX_ENABLED=false`, `bgo/internal/config/config_load.go:155-156`) |

**Reading:** "the IDE" in the brief means a Terminal with an editor beside it. Upstream gives us a Monaco component and a terminal, not an editor that opens and saves files. Building one is new work wherever it lives. The natural home is FounderOS's M06 Compute (a file tree plus Monaco against a MIOSA sandbox's files API) or the Electron local filesystem for Brody's own Mac.

### 1.3 Ways to reach the desktop from FounderOS

Everything depends on one cookie fact. The session cookie `better-auth.session_token` is host-scoped. Cookies aren't isolated by port (RFC 6265 §8.5), and SameSite compares sites, which ignore ports. So any page on `http://127.0.0.1:<any port>` shares Brody's FounderOS sign-in with the API on `127.0.0.1:8801`. A page on `localhost`, or on `app://localhost`, doesn't.

| Option | How | Pros | Cons |
|---|---|---|---|
| **(a) Serve alongside, link and deep-link** | Build the Svelte app static (`ELECTRON_BUILD=true` selects adapter-static with an SPA fallback, `frontend/svelte.config.js`) with `VITE_LOCAL_BACKEND_URL=http://127.0.0.1:8801`. The Go server serves it on a second listener, `127.0.0.1:5273`, with the same router, so relative `/api` works. FounderOS opens `http://127.0.0.1:5273/window?open=<app>` in its own Electron `BrowserWindow`, or a browser tab. | Same sign-in for free (same host). Upstream code runs unmodified apart from a deep-link param. Electron's existing preload gives its Terminal the local node-pty (`desktop/src/preload/index.ts:401-420` matches upstream's `electron?.terminal`). The desktop's own `<webview>` and iframes work because it is top-level. | A second design language next to FounderOS Glass. Duplicate modules confuse (§1.1). A second static listener in Go is a fork change. `/window` has no deep-link param today. Go's `X-Frame-Options: DENY` and `frame-ancestors 'none'` (`bgo/internal/middleware/security_headers.go:25,87`) must be relaxed to `'self'` for the desktop's own same-origin module iframes. |
| **(b) Embed in an iframe or Electron view** | Put the `/window` page in an iframe in a FounderOS route, or a `WebContentsView` in the main window | One window | Window manager inside window manager: two docks and menu bars, and fights over focus and shortcuts. In the packaged app (`app://localhost`), the iframe is cross-site, so Lax cookies aren't sent and it can't sign in, which is the §3 problem again. Nested `<webview>`s, the 3D desktop and camera inside a frame are fragile. X-Frame-Options blocks it today. |
| **(c) Port selected apps to React** | Rebuild Terminal (xterm), Files and an editor as FounderOS components on FounderOS routes | One design language, one sign-in, FounderOS RLS and roles, phone layouts possible | Real work: an xterm terminal, a file tree, Monaco, and a backend for each (M06 sandbox files, or Electron fs). Nothing comes for free from upstream except the Monaco wrapper. |

### 1.4 Recommendation

Do (a) now and (c) for the pieces Brody uses daily. Don't do (b).

1. **Go serves static builds** (fork change in `internal/founderos/platform`, registered from `bootstrap.go`):
   - `FOS_WEB_DIR` serves `web/dist` at `/` on the API port. §3.3 needs this too.
   - `FOS_DESKTOP_DIR` and `FOS_DESKTOP_PORT` (default 5273, bound to `127.0.0.1`) serve the Svelte build plus the API router on a second listener.
   - Both send their own CSP. The desktop's must allow `frame-ancestors 'self'`.
2. **Deep links:**
   - Add `?open=<module>` (and `?app=<id>`) handling to `routes/window/+page.svelte`.
   - FounderOS gets a "Desktop" entry (sidebar plus command palette) that calls `window.fos.openDesktop(module)` in Electron (a new `BrowserWindow`, same session and preload), or `window.open` in a browser.
3. **Curate the desktop.** In FounderOS builds, hide desktop icons that duplicate FounderOS modules, or point them at FounderOS deep links. Keep Terminal, Files, Browser and Notes.
4. **Later, (c):**
   - An M06 "Workspace" tab with an xterm terminal on the exec stream (the current `web/src/components/ui/terminal.tsx` is line mode only).
   - A file tree and Monaco against the sandbox's files.
   - This is what makes "the IDE" real and gives it a phone view.

Rough effort, estimated and not measured: (a) is about 2 to 3 days including tests; (c) is about a week for terminal plus editor.

---

## 2. The Terminal's security

### 2.1 How it runs

`bgo/internal/terminal/manager.go:90-185`:

- **Container mode** runs only when `CONTAINER_MANAGER_ENABLED=true` and Docker answers (`bgo/cmd/server/bootstrap.go:250-271`). Each session gets a container from `businessos-workspace:latest` (`bgo/docker/workspace/Dockerfile`) with a per-user volume at `/workspace`.
- **Local PTY mode** is the default (`startPTY`, `pty.go:18-92`). It is a real shell on the host, running as the server's user, starting in that user's home folder.
- `environment_mode=sandbox|production|local` only changes the prompt colour and label in local mode (`manager.go:412-421`). "Sandbox" in local mode is not a sandbox.

### 2.2 Controls in place and how they hold up

| Control | What it does | Holds up? |
|---|---|---|
| Auth | `auth` + `RequireAuth()` on `/api/terminal/*` (`routes_infra.go:17`) | Any signed-in user gets a shell, with no role or workspace check. Sign-up is open (§0 #1). |
| Origin check | Hardcoded list plus any `http(s)://localhost` or `127.0.0.1` port 3000 to 5999 (`websocket.go:19-25,38-100`) | It ignores `ALLOWED_ORIGINS`, so a hosted origin or `app://localhost` is refused, and so is a page on `127.0.0.1:8801`. Any local dev page in 3000 to 5999 passes. Non-browser clients choose their own Origin. |
| Shell and cwd | Allowlist `zsh, bash, sh, fish`; absolute cwd without `..` (`websocket.go:127-172`) | Fine. Electron's IPC `terminal:create` accepts any `shell` and `env` (`preload/index.ts:403-409`). |
| Env | Only an allowlist of env vars reaches the shell (`pty.go:180-218`) | On Linux, a same-user shell can read `/proc/<server pid>/environ`, so the allowlist doesn't protect secrets on a hosted Linux box. |
| Session binding | 5 sessions per user, 8 h cap, 30 min idle, IP and subnet binding (`session.go:33-37`, `manager.go:95-99`) | Client IP comes from `X-Forwarded-For` without trusted-proxy checks (`websocket.go:104-124`), so it can be spoofed. |
| Rate limit | 1,000 msgs/s, burst 200, 5 connections per user (`ratelimit.go:33-36`) | A DoS guard only (labelled "increased for development") |
| Sanitizer | Regex blocklist (`sanitizer.go`) | Not a control (§0 #5) |
| Logging | Keystrokes and headers at Info | A leak (§0 #2, #3) |
| Container hardening | Drop all caps except CHOWN and FOWNER, `no-new-privileges`, seccomp profile, read-only root fs, tmpfs `noexec`, 512 MB, 100 pids (`bgo/internal/container/container.go:100-155`) | Good, except the network. The comment says "No network access by default" (L49), but the code uses `bridge` with public DNS and `host.docker.internal:host-gateway` (L126-132). So a container can reach host services. Unverified: whether Docker Desktop forwards `host.docker.internal` to the host's loopback, which would expose trust-auth Postgres (`scripts/dev-local.sh:373`, `-A trust`). |

### 2.3 Options to sandbox it for anyone but Brody

| Option | Isolation | Cost and friction | Fit |
|---|---|---|---|
| **Electron local node-pty (IPC)** | None: the Mac user's own shell. Not reachable over the network. | Already built in both shells | Right for the person sitting at their own Mac. It is not a sandbox, and doesn't need to be: they already have a shell. It needs IPC sender checks (§2.4). |
| **Docker (existing container mode)** | Namespaces plus seccomp, inside Docker Desktop's Linux VM on a Mac (two layers) | Docker Desktop on every Mac (not installed on Brody's, per SETUP). The image must be built. | Good for a self-hosted Linux server where Docker is native. Heavy for desktop users. Fix the network first. |
| **macOS sandbox (`sandbox-exec` / Seatbelt)** | A per-process profile | `sandbox-exec` is deprecated. Writing a profile for a general interactive shell is leaky (it must allow `/bin`, `/usr`, network, temp). | Fine for one known command, weak for a shell. Not recommended. |
| **Local VM (Virtualization.framework: Apple's `container` tool, Lima, Tart)** | A full VM boundary | Linux image management, a few seconds' start, disk | Strong, but new infrastructure. Revisit if offline isolated shells become a requirement. Apple's `container` tool details are unverified here. |
| **MIOSA computer or sandbox through M06** | A remote VM. Nothing on the host. | Per-hour credits through the spend gate; needs network; latency | Already built: `GET /api/v1/fos/compute/computers/:id/exec/stream` checks the workspace and `manager` role before the upgrade, and records `computer.terminal` in the activity log (`bgo/internal/founderos/compute/relay_http.go:86-125`, `routes.go:44-45`). Its origin check reads `ALLOWED_ORIGINS` and same-host (`relay_http.go:55-84`). Upstream's `TerminalShell` already supports a pre-minted remote WebSocket URL (`TerminalShell.svelte:72-140`). Frame formats need reconciling. |

### 2.4 Recommendation

- **Nobody gets a host shell over the network.**
  - Go's `/api/terminal/ws` and `/api/filesystem/*` register only when the container manager is up, failing closed with a clear "needs a sandbox" error otherwise.
  - In the next spec, the Terminal everywhere except Electron-on-your-own-Mac is M06's exec stream to a MIOSA sandbox: per workspace, `manager` role, spend gate, activity log.
  - The demo workspace (§12) points it at the MIOSA fake.
- **Electron on your own Mac** keeps node-pty over IPC, with:
  - validation of `event.senderFrame.url` in every `terminal:*` handler (only the FounderOS web origin and the desktop origin);
  - a fixed shell allowlist;
  - no renderer-supplied `env`;
  - navigation locked down (`will-navigate`, `setWindowOpenHandler`).
- **Before any of that:** fix §0 #1 to #3. Move origin checks to `ALLOWED_ORIGINS`. Use gin's trusted-proxy client IP. Relabel the sanitizer.
- **Docker** stays an option for self-hosted Linux, after the network fix (`NetworkMode: none`, or an egress-only network with no host-gateway).

---

## 3. OptimalEngine everywhere, and the packaged app

### 3.1 Dev stack versus packaged app

| | Dev stack (`make fos-dev`) | Packaged app |
|---|---|---|
| Engine | `scripts/fos/dev.sh` starts it on :4200 with auth on. It reuses a running engine only if that engine refuses anonymous calls and accepts this stack's key. | A bundled `mix release` in `resources/engine/<platform>-<arch>/` (PACKAGING) |
| Key | `OPTIMAL_BOOTSTRAP_KEY` generated once into `.env.fos` (mode 600) and copied into `bgo/.env` | A per-install bootstrap key at `<userData>/optimal-engine/bootstrap_key` (mode 600), handed only to the local server's process (`desktop/src/main/engine/manager.ts:36,68-73,173,217-219`) |
| When it starts | Always | `FOUNDEROS_ENABLE_LOCAL_BACKEND=1`, or `FOUNDEROS_BUNDLED_ENGINE=1`; `=0` keeps it off (`engine/policy.ts`) |
| Who calls it | Only the Go API (SPEC §4.1) | The same. `FOUNDEROS_BUNDLED_ENGINE=1` without the local server starts an engine nothing calls: it sets `OPTIMAL_ENGINE_URL` in Electron's env (`index.ts:520-531`), but the external API brings its own engine. The flag only makes sense with the local server. |
| Search | Keyword only, unless `OPTIMAL_OLLAMA_URL` points at an embedder (Q3) | The same |
| Store | SQLite under `.run/` | SQLite under `<userData>/optimal-engine`; `OPTIMAL_STORE=postgres` also exists (`optimal-engine/config/runtime.exs:64-72`) |

### 3.2 What blocks a packaged app working fully offline on one Mac

1. **Postgres isn't bundled.** The Go server has no SQLite mode (PACKAGING). Migrations need `vector`, `pg_trgm` and `pgcrypto` (`bgo/internal/database/migrations`). Fix: stage Postgres 16 with pgvector for arm64 into `resources/postgres/`, the same way `scripts/stage-engine.sh` stages the engine (copy dylibs, re-sign ad hoc). Then `initdb` into `<userData>/postgres` on first run, listen on a Unix socket or `127.0.0.1` only, with a generated password and SCRAM. `embedded-postgres`-style downloaders fail the offline requirement, and Zonky's binaries don't include pgvector.
2. **Sign-in fails** (§3.3).
3. **No per-install secrets.** `sidecarEnv` passes only the port, `DATABASE_URL` and the engine settings (`desktop/src/main/backend/sidecar.ts:142-162`). Outside production the server starts anyway:
   - With no `SECRET_KEY`, session cookies go out unsigned (`bgo/internal/middleware/auth.go:23-33`).
   - With no `TOKEN_ENCRYPTION_KEY`, OAuth tokens are stored in plaintext and FounderOS key storage is Not configured (`bgo/internal/security/validation.go:79-101`).
   - Fix: the sidecar generates `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY` and `REDIS_KEY_HMAC_SECRET` once, into `<userData>/server/secrets` (mode 600) or Keychain via `safeStorage`, as the engine already does for its key.
4. **The bind address** (§0 #1) matters more on a laptop app than in dev.
5. **Models.** Brain search works offline as keyword search. Anything that calls a model needs a key and network, unless `openai_compat` is pointed at a local gateway such as Ollama's OpenAI-compatible endpoint (Q4; unverified with OE's ask path).
6. **Redis is optional.** Without it the server falls back to DB-backed auth and an in-process event hub (`bgo/cmd/server/bootstrap.go:213-230`; `internal/founderos/platform/events.go:65`). Not a blocker.

### 3.3 Packaged sign-in

**Why it fails:**
- The renderer is `app://localhost` (`desktop/src/main/web-target.ts`, scheme privileges `standard, secure, supportFetchAPI, corsEnabled` at `index.ts:263-273`), and the API is `http://127.0.0.1:8801`. Different hosts, so every call is cross-site.
- In development, the session cookie is `SameSite=Lax` and not Secure (`bgo/internal/handlers/auth_cookie.go:14-45`). Lax cookies aren't sent on cross-site fetches.
- The CSRF cookie defaults to `SameSite=Strict` (`bgo/internal/middleware/csrf.go:70`; production switches it to None in `bgo/cmd/server/routes.go:28-33`). `web/` falls back to fetching the token from `/api/v1/auth/csrf` when it can't read the cookie (`web/src/api/csrf.ts`), but the cookie half of the double submit still won't be sent.

**Does Chromium send `SameSite=None; Secure` cookies to `http://127.0.0.1` from `app://`?** Very likely yes, from source. Not tested in Electron 45.

- **Setting.** Chromium treats loopback as trustworthy for Secure cookies. `ProvisionalAccessScheme` returns `kTrustworthy` when `IsLocalhost(source_url)` is true (`net/cookies/cookie_util.cc`). `HostStringIsLocalhost` is true for `localhost`, `*.localhost` and any IP literal where `IsLoopback()` holds (`net/base/url_util.cc`). Chromium has allowed trustworthy URLs to set Secure cookies since at least the 2023-05-22 change `4b08cb4`. MDN says the https requirement "is ignored when the Secure attribute is set by localhost". The `__Host-` and `__Secure-` prefixes are not allowed on localhost (httpwg issue 2605). Our cookie is `better-auth.session_token`, which has no prefix.
- **Sending.** With `SameSite=None` the cookie goes on cross-site requests unless third-party cookies are blocked. I found no evidence Electron blocks them by default, but didn't verify that for Electron 45. A 15-minute spike settles it.
- **Not checked:** the `IsLoopback()` definition (assumed to cover 127.0.0.0/8 and ::1).

**Options:**

| Option | Change | Verdict |
|---|---|---|
| Production cookie mode on loopback (`ENVIRONMENT=production` for the local server) | No code; only config | Likely works, per the Chromium facts above, but it is the wrong lever. Production mode switches 25 branches (`grep IsProduction`): `.env` is ignored, so the sidecar must inject every setting; `Validate()` demands `INTERNAL_API_SECRET`, `WEBHOOK_SIGNING_SECRET` and a non-"localhost" `DATABASE_URL` (`bgo/internal/config/config_helpers.go:60-140`); HSTS; CSRF skipper differences. The dev stack itself would stay Lax. A narrower variant is a new `SESSION_COOKIE_SAMESITE=none` override in `auth_cookie.go` and `routes.go`: two upstream files, the "approved change to upstream's cookie handling" SETUP mentions. It widens CSRF exposure to token-only for browsers too. |
| Custom protocol proxy (`app://localhost/api/*` forwarded by `protocol.handle`) | Electron main only | No. WebSockets can't go through a protocol handler, and the terminal, M06 exec stream and desktop presence all use them. SSE would need the `stream` privilege. Cookie storage on custom schemes is fragile. |
| Token header (`Authorization: Bearer`) | Upstream auth middleware (`SessionTokenCandidates` reads cookies only, `auth.go:44-66`), web client, a WebSocket ticket endpoint, fetch-based SSE | The right shape for a native mobile app or API clients later. Too big and too invasive as the fix now, and it puts a bearer token within JS reach. |
| **Same-site page (recommended)** | Go serves `web/dist` (`FOS_WEB_DIR`, §1.4). The packaged app loads `${FOUNDEROS_API_URL}/` instead of `app://localhost/`, and keeps `app://` only for the "can't reach your server" page. | Same-origin with the API, so Lax cookies, CSRF cookie reads, SSE and WebSockets all work. This is how dev Electron works today (`http://127.0.0.1:5300` with `:8801`, same site). No upstream cookie change. Hosted works the same way (load the hosted origin). Web and API ship together, so no version skew. Needed with it: preload IPC sender checks for the new origin (§2.4), CSP from the static handler, and `ALLOWED_ORIGINS` kept for `app://localhost` while old builds exist. |

### 3.4 Proposed `make fos-app`

Goal: Brody uses the real app on a production build, never the hot-reload server (his rule, SETUP "Nothing visible"). It works with today's cookies, because the page stays on `127.0.0.1`.

```make
.PHONY: fos-app
fos-app: ## FounderOS on a production web build: the stack, web/dist served on :5300, Electron on it
	@FOS_WEB_MODE=build bash scripts/fos/dev.sh start
```

Changes to `scripts/fos/dev.sh`:

1. `start_web`: when `FOS_WEB_MODE=build`, run `npm run build` in `web/` if any file under `web/src`, `web/index.html` or `web/package-lock.json` is newer than `web/dist/index.html`. Then serve `vite preview --port $FOS_WEB_PORT --strictPort --host 127.0.0.1` instead of `vite`.
2. Record the mode in `.run/web.mode`. A later `make fos-dev` restarts web when the mode differs (today it keeps any running web, `dev.sh:172-176`).
3. `start_electron_fos` is unchanged. It loads `http://127.0.0.1:5300` with `FOUNDEROS_API_URL=http://127.0.0.1:8801`.
4. `fos_status` and `dev-verify` print the web mode.

Phase 2, once Go serves `web/dist`: `fos-app` drops `vite preview`, and Electron loads `http://127.0.0.1:8801/`. `make fos-app-packaged` then runs `desktop/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS` with `FOUNDEROS_API_URL` set, for the real packaged shell against the stack.

---

## 4. Mobile

### 4.1 Upstream's `/api/mobile/v1`

Registered in `bgo/internal/handlers/routes_infra.go:44-85`, handlers in `bgo/internal/handlers/mobile*.go` (1,970 lines).

| Group | Routes | Data |
|---|---|---|
| Profile | `GET /me` | user |
| Tasks | list, get, quick create, set status, toggle | upstream `tasks` |
| Notifications | list, count, mark read | upstream `notifications` |
| Daily log | today, history | upstream daily log |
| Sync | `GET /sync` (delta of tasks and notifications) | upstream |
| Chat | threads, history, send | upstream `conversations` and `messages`. Send only stores the message ("AI response will be streamed separately"); nothing streams it. IDOR (§0 #4). |
| Push | register, unregister device | Stores `platform` and `push_token`. No APNs or FCM sender exists anywhere in `bgo/internal`, so registered tokens are never used. |

- **Auth:** the same cookie session as the web, plus CSRF on POST and PUT. An optional `X-Device-ID` (`bgo/internal/middleware/device_id.go`).
- **Verdict:** not usable for FounderOS mobile. None of §16's phone jobs are there: approvals, agent chats, Home, Studio review, Compute status, FounderOS calendar. The useful idea is the lean-payload, cursor style. The PWA should call the same `/api/v1/fos/*` routes as `web/` (one contract, RLS, roles), adding a lean summary endpoint only where a phone screen needs one, such as Home at a glance.

### 4.2 Making `web/` an installable PWA (Vite)

`web/` has no service worker or manifest today (`web/vite.config.ts`). Settings only checks whether VAPID is configured (`web/src/modules/settings/api.ts:310-321`).

| Piece | Plan |
|---|---|
| Plugin | `vite-plugin-pwa` with `strategies: 'injectManifest'`, so our own service worker can handle push. `registerType: 'prompt'`, so a new build never reloads the page by itself (flicker, §2). Vite 7 compatibility is unverified. |
| Manifest | `id`, `name`, `short_name`, `start_url: /`, `display: standalone`, icons 192, 512 and maskable, `theme_color` and `background_color` from kit tokens. Also `apple-touch-icon`. |
| Service worker scope | Register only on `https:` origins and `http://127.0.0.1`, never in Electron (the `app` scheme has no `allowServiceWorkers`, and doesn't need it). Precache the app shell only. |
| Offline reads | TanStack Query `persistQueryClient` with an IndexedDB persister: keyed by user and workspace, max age 24 h, buster = build id, cleared on sign-out or workspace switch. Screens show "Last updated …" when offline (honesty contract §6.7). Don't cache authenticated API responses in Cache Storage. |
| Offline writes | Only idea capture: an IndexedDB outbox, each item with an `Idempotency-Key` (SPEC §6.3), flushed on reconnect or app open. Background Sync isn't on iOS. Approvals are never queued: a decision must be live, with its cost line. |
| Push | Upstream already sends Web Push: `WebPushService` with VAPID (`bgo/internal/services/webpush_service.go`), `/api/v1/notifications/push/subscribe` (`routes_notifications.go:30-36`), and the dispatcher calls it (`notification_dispatcher.go:117-129`). Needed: a SW `push` and `notificationclick` handler with deep links (for example `/approvals/:id`), and FounderOS events that create notifications. Usage alerts already go through the dispatcher (`bgo/internal/founderos/usage/notify.go`); approvals don't create notifications today (`internal/founderos/platform/approvals.go`). |
| iOS | Web Push works only for Home Screen web apps (iOS 16.4+), with permission asked from a tap (WebKit). Declarative Web Push (WebKit, 2025-03-25) lets the browser show a notification from a JSON payload without running the service worker. Optional, worth it for reliability. |
| APNs | Only with a native wrapper later (§16 "a native app only if push or camera needs it"). That wrapper would also want the token-header auth from §3.3. |
| Tests | 390 and 430 px, both modes, flicker test, 44 px targets (§16) |

### 4.3 Reaching a server from the phone

A phone can't reach `127.0.0.1`, and a service worker and push need https.

| | Tailscale Serve (personal) | Cloudflare Tunnel (personal, public) | Hosted FounderOS |
|---|---|---|---|
| Reach | `https://<mac>.<tailnet>.ts.net` with a real cert, tailnet members only. Funnel is the public variant; don't use it. | A public hostname on Cloudflare | A public hostname |
| Mac must be | awake and on | awake and on | n/a |
| Auth in front | The tailnet itself. Phone needs Tailscale on to load (push still arrives without it). | Must add Cloudflare Access, because sign-up is open and §0 applies. When the Access session expires, API fetches get a 302 to Cloudflare's login, so the PWA must detect that and navigate top-level. | FounderOS auth, plus an invite-only sign-up gate (§5.2) |
| Cookies and CORS | Same-origin if Go serves `web/dist`. Lax works. No CORS. Dev mode's non-Secure cookie still works over https, but set Secure. The M06 WebSocket passes (same host). Upstream's terminal WebSocket is refused (hardcoded origins), which is fine. | The same, plus the Access cookie | `ENVIRONMENT=production` (cookie `SameSite=None; Secure`), `ALLOWED_ORIGINS`, `COOKIE_DOMAIN` only with split subdomains |
| TLS terminated by | Tailscale on the Mac | Cloudflare (it sees the traffic) | Your proxy |
| Cost | Free tier | Free tier | A VM, a database, a bucket |

**Recommendation:** Tailscale Serve to the Mac for Brody's phone now. It is the smallest change: Go serves `web/dist` on loopback, then `tailscale serve https / http://127.0.0.1:8801`. Hosted (§5) before anyone else gets a phone login.

---

## 5. Hosting (SPEC §13 Q1)

### 5.1 What a hosted FounderOS looks like

| Part | Runs as | Notes |
|---|---|---|
| TLS proxy | Caddy or the platform's load balancer | HSTS. The only public entry point. |
| Go API | `bgo/Dockerfile` (alpine, :8080, `/health`) | Also serves `web/dist` (and the desktop build). Binding `0.0.0.0` inside the container is fine behind the proxy. |
| Postgres 16 | Managed (Neon, Supabase, RDS, Cloud SQL all have pgvector) or a container with a volume and nightly dumps to the bucket | Needs `vector`, `pg_trgm`, `pgcrypto`. Upstream FounderOS migrations run at boot. |
| Redis | Managed (Upstash) or a container | Optional at one API instance. Required from two (session cache, FounderOS event hub fan-out, terminal pub/sub). |
| OptimalEngine | `optimal-engine/deploy/Dockerfile.engine` | SQLite store on a persistent volume (or `OPTIMAL_STORE=postgres`). Auth on. Private network only: Go is its only caller (SPEC §4.1). |
| Content Lab (CINTEL) | `services/content-lab/Dockerfile` (NestJS) with its own Postgres or Supabase | Private network, `CINTEL_INTERNAL_KEY`. Only once it goes live (BLOCKERS). |
| Media | Any S3-compatible bucket: `FOS_STORAGE=s3` plus `FOS_S3_ENDPOINT, _BUCKET, _KEY, _SECRET` | Already supported and tested. Media streams through Go's signed route; no bucket URLs leak (SETUP "FounderOS"). |
| Compute | MIOSA (SaaS) | Webhooks need the public `BASE_URL` |
| Studio workers | Brody's Mac (glassjaw pipeline) | They call the hosted API through `FOUNDEROS_API_URL` and `FOS_WORKER_PUBLIC_URL`. Pull-based, so no inbound to the Mac. |

Upstream's `docker-compose.production.yml` is not FounderOS-ready. It has no OE (`OPTIMAL_ENABLED: "false"`), no Content Lab and no storage, and it assumes Cloud Run with external Supabase.

### 5.2 Config and code changes

**Config (all real env vars; production ignores `.env`, `bgo/internal/config/config_load.go:199-221`):**
- `ENVIRONMENT=production`.
- `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, `REDIS_KEY_HMAC_SECRET`, `INTERNAL_API_SECRET`, `WEBHOOK_SIGNING_SECRET` (all enforced by `Validate()`), plus `OPTIMAL_BOOTSTRAP_KEY`, `CINTEL_INTERNAL_KEY` and VAPID keys. Kept in the platform's secret manager, with a written rotation plan for `TOKEN_ENCRYPTION_KEY`.
- `DATABASE_URL`, and `REDIS_URL` when there are two or more instances.
- `ALLOWED_ORIGINS` set explicitly (no wildcard, enforced): the web origin, plus `app://localhost` while packaged builds use `app://`.
- `COOKIE_DOMAIN` only if web, API or desktop sit on different subdomains.
- `BASE_URL` public https. `FOUNDEROS_API_URL` and `FOS_WORKER_PUBLIC_URL` set to the public API.
- `FOS_FAKES` empty for live. `MIOSA_API_KEY` empty. `CONTAINER_MANAGER_ENABLED=false`.

**Code, before anyone else uses it:**
1. Host PTY and host filesystem routes fail closed without containers (§2.4). Without this, on a Linux host the env allowlist is beaten by `/proc/<pid>/environ`, and every user has a shell in the API container.
2. Terminal WebSocket origins come from `ALLOWED_ORIGINS` (`websocket.go:19-100` is hardcoded and includes `https://app.businessos.com`).
3. A trusted-proxy client IP (gin `SetTrustedProxies`), replacing raw `X-Forwarded-For` (`websocket.go:104-124`).
4. Go serves `web/dist` and the desktop build with their own CSP (§1.4, §3.3).
5. **A sign-up gate:** invite-only or an email allowlist. Today `POST /api/auth/sign-up/email` creates a user and session for anyone.
6. Fix the mobile IDOR (§0 #4) and remove the logging leaks (§0 #2, #3).
7. A bind address setting (§0 #1). Needed locally, harmless hosted.
8. **A first-run server address screen in Electron.** `FOUNDEROS_API_URL` is env-only, and an app opened from Finder gets no env (PACKAGING).

Optional hardening: a `SESSION_COOKIE_SAMESITE` override, so a same-origin hosted web app can use Lax even in production (today production forces None, `auth_cookie.go:14-19`).

### 5.3 Minimum viable hosted setup

**One box:**
- A single VM (about 2 vCPU and 4 GB) running Docker Compose: Caddy, `fos-api` (Go plus `web/dist`), `oe` (volume), Postgres 16 with pgvector (volume plus dumps), Content Lab later.
- A bucket (R2, S3 or B2). No Redis.
- The packaged app and the phone PWA both use `https://app.<domain>`.
- Before customers: the §14 pen test and the §5.2 changes.

**Recommendation (Brody's call):** Tailscale to the Mac now, for his phone and laptop away from home. That's about one to two days, mostly §0 fixes and Go serving `web/dist`. One-box hosting before any second user. Revisit managed Postgres and Redis at the first second instance or the first customer. Cloud Run as upstream assumes adds cold starts and a second OE location without buying anything at this size. That last point is inferred.

---

## Open questions for Brody

1. Should the Svelte desktop keep its upstream modules (CRM, Tasks, Finance and others), or only Terminal, Files and Browser? Keeping them means two of several modules.
2. Is the Terminal for anyone but you a MIOSA sandbox, billed by the hour through the spend gate? That is the default proposed here.
3. Tailscale for now: is your phone already on a tailnet?
4. Hosting provider and domain: needed before the PWA can serve anyone but you.

## Sources

- MDN, Set-Cookie (`Secure`, `SameSite=None`, localhost exception): https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
- Chromium `net/cookies/cookie_util.cc` (`ProvisionalAccessScheme`, `kTrustworthy` for `IsLocalhost`): https://chromium.googlesource.com/chromium/src/+/main/net/cookies/cookie_util.cc
- Chromium `net/base/url_util.cc` (`HostStringIsLocalhost`: `localhost`, `*.localhost`, loopback IP literals): https://chromium.googlesource.com/chromium/src/+/main/net/base/url_util.cc
- Chromium commit 4b08cb4, 2023-05-22, "[OBC] Warn when secure cookies are allowed access via trustworthy urls": https://chromium.googlesource.com/chromium/src/+/4b08cb466a7b850cea829b8577b938425ced12de
- httpwg/http-extensions issue 2605 (browser table; Chrome allows Secure on localhost, not `__Host-`/`__Secure-`): https://github.com/httpwg/http-extensions/issues/2605
- RFC 6265 §8.5, cookies don't isolate by port (cited from the RFC, not fetched): https://www.rfc-editor.org/rfc/rfc6265#section-8.5
- WebKit, Web Push for Web Apps on iOS and iPadOS (16.4, Home Screen only, permission on interaction): https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- WebKit, Meet Declarative Web Push (2025-03-25): https://webkit.org/blog/16535/meet-declarative-web-push/
- Tailscale Serve (tailnet-only, automatic TLS for `*.ts.net`): https://tailscale.com/docs/features/tailscale-serve
- Tailscale, Enabling HTTPS: https://tailscale.com/kb/1153/enabling-https
