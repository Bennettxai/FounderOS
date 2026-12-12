# W01 Security

Version 1, 2026-11-23. Release FounderOS 2.1. Gate A items run in P0 (core), P1 (gate checks), P6 (demo guard), P7 (terminal completion, upstream tenancy harness) and P9 (the rest). Gate B is specified here and not built in 2.1 (master §10). Migrations 220 to 229. New Go packages `internal/founderos/firewall` and `internal/founderos/security`.

Paths are relative to the repo root. `bgo/` is short for `desktop/backend-go/`.

---

## 1. Purpose and done

FounderOS's own routes sit behind a default-deny registry, forced RLS and a tenancy suite. The same Go process also serves about 1,211 upstream BusinessOS route registrations, mounted twice, on tables with no RLS (research 06 §0.1, §1.2). Every critical finding is in that upstream surface, in the Electron bridge, or in the database role model. W01 closes those holes first, then hardens auth, agents, secrets and the demo workspace, then writes down what scale needs (Gate B).

**Brody's intent, in his words as the notes record them** (`spec/NEXT-SPEC-NOTES.md` §14 and §13):
- "A full security workstream, not a pass at the end."
- "An audit of the whole system covering auth, sessions and CSRF, RLS and tenancy, the worker and machine tokens, the agent tool grants and approvals, the terminal and IDE, the Electron app, secrets, dependencies and the supply chain."
- "What security looks like at scale, with many workspaces, many users and hosted servers."
- "An outside penetration test before any customer use. Automated checks stay in every gate: tenancy, gitleaks, govulncheck, npm audit."
- "Without Docker, BusinessOS's Terminal is a real shell on the host Mac, running as the user. The spec decides how it is sandboxed (container, VM or MIOSA computer) before it ships to anyone but Brody."

**Done when (Gate A, master D11):**
- every W01 item marked Gate A below has its named test passing in a phase gate, or is in `BLOCKERS.md` with what it waits on;
- no upstream route outside the allow-list answers anything but 404;
- the FounderOS pool cannot reach a role that bypasses RLS, from any SQL;
- no network client gets a shell or the host filesystem (master D8);
- the Electron renderer has no path to code execution through IPC;
- no keystroke, header, cookie or token appears in any log;
- `docs/security/PENTEST-SCOPE.md` is written for Brody to commission (D27).

Gate B (SEC-17 to SEC-26) is done when its design is in this file. Building it waits until Brody plans to scale.

## 2. Sources

| Fact | Where (read 2026-11-23) |
|---|---|
| Findings F-01 to F-31, the threat model, SEC-01 to SEC-26, gate checks, pentest scope | `research/v2/06-security.md` §3.3, §4, §5 |
| Keystroke logging, header logging, mobile chat IDOR, sanitizer limit | `research/v2/04-desktop-mobile-hosting.md` §0 #2 to #5, §2 |
| Keystrokes logged at Info as text and hex, before and after the sanitizer | `bgo/internal/terminal/websocket.go:325, 370` |
| Arrow-key and pass/fail Info lines on every input; `logBlocked` keeps `input[:100]` of a long input | `websocket.go:330-361`; `bgo/internal/terminal/sanitizer.go:204` |
| Every request header, `Cookie` included, logged at Info on terminal connect | `bgo/internal/handlers/terminal.go:58` |
| `GET /sessions/:id/changes` takes only the session id | `terminal.go:161-175` |
| Terminal origin list hardcodes `https://app.businessos.com` and allows `localhost`/`127.0.0.1` ports 3000 to 5999 in every environment | `websocket.go:18-24, 80-100` |
| Terminal client IP from the leftmost `X-Forwarded-For` | `websocket.go:104-124` |
| QuickValidate and the regex blocklist see one WebSocket message; xterm sends one per keystroke | `sanitizer.go:400-432`; research 04 §0 #5 |
| Mobile chat history and send by conversation id, no owner check | `bgo/internal/handlers/mobile_chat.go:46-104, 108-138`; `bgo/internal/database/queries/mobile.sql:165-179` |
| Terminal, filesystem and mobile groups: session only | `bgo/internal/handlers/routes_infra.go:13-82` |
| Upstream groups registered on both `/api` and `/api/v1`; `/uploads` served from `./uploads` with no auth | `bgo/cmd/server/routes.go:105, 130-131` |
| Global middleware order: `gin.Default()`, body cap, CORS, security headers, CSRF, rate limit | `bgo/cmd/server/bootstrap.go:361-382` |
| FounderOS route groups (`session`, `signed`, `worker`, `hooks`, `account`) | `bgo/internal/founderos/founderos.go:182-215` |
| Bind default `127.0.0.1` through `SERVER_HOST`; `TestListenAddrDefaultsToLoopback` | commit `e3be2af`; `bgo/cmd/server/listen.go` |
| otel v1.47.0 and gorilla/websocket `d67f418`; govulncheck 0 reachable | commit `628107c` |
| grpc still v1.83.1 (indirect) | `bgo/go.mod:149` |
| Sign-up creates a user and session for anyone; 409 on an existing email | `bgo/internal/handlers/auth_email.go:158-205`; `routes_auth.go:23` |
| FounderOS invite links store only `sha256(secret)`, redeem once, expire within 30 days | `bgo/internal/database/migrations/171_fos_settings_access.sql:7-26` |
| `fos_app` is NOLOGIN; the connecting user is granted `fos_app`; `fos_app` reads all of `workspaces`, `workspace_members`, `"user"` | migration `166_fos_platform_core.sql:10-28` |
| The policy reads `nullif(current_setting('app.workspace_id', true), '')::uuid`, so a missing setting matches no rows | migration 166:47-51 |
| `WithWorkspaceTx` sets role and three settings with `set_config(..., true)` | `bgo/internal/founderos/platform/tx.go:41-80` |
| Membership lookup on the raw pool, owner from `owner_id`, role from `max(role, role_name)` | `platform/store.go:30-50`; `platform/workspace.go:27-69` |
| Pool fixed at 25; pgbouncer detection | `bgo/internal/database/postgres.go:22-33` |
| Electron windows `sandbox: false`, `webviewTag: true`; `window.electron` and `window.fos` bridges | `desktop/src/main/window.ts:98-102`; `desktop/src/main/popup/chat-popup.ts:99`; `desktop/src/preload/index.ts:307, 641` |
| Sender-frame check pattern to copy | `desktop/src/main/worker/ipc.ts:63, 108` |
| Deep link installs any `?token=` as the session cookie | `desktop/src/main/index.ts:99-115, 146-180` |
| No fuses plugin in the forge config | `desktop/forge.config.ts` (grep) |
| `web/index.html` carries one inline script, `fos-appearance-init` | `web/index.html:17` |
| API responses get CSP, COOP/CORP, `COEP: require-corp` and `Cache-Control: no-store` | `bgo/internal/middleware/security_headers.go:41-67` |
| The compute exec stream's origin check allows `app://localhost`, `localhost`/`127.0.0.1` on the web port (or no port), same host, and `ALLOWED_ORIGINS`, in every environment | `bgo/internal/founderos/compute/relay_http.go:52-84` |
| Production session cookie is `SameSite=None` | `bgo/internal/handlers/auth_cookie.go:14-18` |
| `security-scan` covers gitleaks, govulncheck and npm audit in `web/` and `desktop/` only | `scripts/fos/security-scan:1-10` |
| Content Lab on Nest 10.4.15; `.env` mode 0644 | `services/content-lab/package.json:27-28`; `stat` |
| Stub model trigger syntax `[[tool:name {json}]]`, chained through tool results | `bgo/internal/founderos/llm/provider.go:81-140` |
| `RedactingClient` wraps outbound clients | `bgo/internal/founderos/platform/redact.go:28-36` |
| Approval kinds default to `DecideRole: member` | `platform/approvals.go:143-144` |
| Not installed on this Mac: Docker, semgrep, ZAP, electronegativity, age. Installed: caddy, gitleaks, mix, postgres | `which`, 2026-11-23 |

## 3. Already done (not rebuilt)

- **`e3be2af`:** the API binds to `SERVER_HOST`, default `127.0.0.1`; `docker-compose.yml` and `docker-compose.production.yml` set `SERVER_HOST: "0.0.0.0"` inside their containers. This is the bind half of SEC-02. Research 06 named the variable `FOS_HOST`; the shipped name is `SERVER_HOST` and this spec uses it.
- **`628107c`:** otel v1.47.0 (GO-2026-6974) and gorilla/websocket `d67f418` (GO-2026-6278). This is the Go half of SEC-08.

What remains of SEC-02: the non-loopback refusal, invite-only sign-up, the compose ports and passwords, and one trusted-proxy config. What remains of SEC-08: Content Lab, OptimalEngine's audit and grpc.

## 4. What W01 owns

**May change:**
- new: `bgo/internal/founderos/firewall/**`, `bgo/internal/founderos/security/**`, `bgo/cmd/server/firewall*.go`, `scripts/fos/firewall-gen.mjs`, `scripts/fos/compose-lint*`, `scripts/fos/db-roles`, `scripts/fos/env-modes*`, `scripts/fos/semgrep/**`, `docs/security/**` (new files; `COMPLIANCE.md` and `red-team/` are upstream's and only gain a pointer), `web/src/modules/settings/security/**`, `web/tests/e2e/{register-invite,mfa,demo-egress}.spec.ts`, `desktop/tests/electron/{deeplink-auth,permissions}.spec.ts`, `desktop/tests/electron/packaged/fuses.spec.ts`;
- migrations `220_fos_*` to `229_fos_*`;
- FounderOS files: `platform/{tx.go,store.go,workspace.go,approvals.go,redact.go,config.go}`, `x30_*_test.go` plus new `w01_*_test.go` in `internal/founderos`, `compute/{relay_http.go,importer.go,webhook.go}`, `scripts/fos/{security-scan,dev.sh,dev-verify}`, `services/content-lab/{package.json,package-lock.json}`, `docs/founderos/openapi/{upstream,platform,settings,compute,connections,_base}.yaml`;
- the upstream files in §10.

**Shared (coordinate in the same phase):**
- `web/src/app/routes/register.tsx`, `web/src/lib/session.ts` with W02 (sign-up page logo). W01 adds the invite field and the MFA step only.
- `desktop/src/main/{index.ts,window.ts,app-protocol.ts}` with W02 (drag region, icons, D9 loading). W01 changes web preferences, CSP, permissions and deep links only.
- `agents/tools.go`, `compute/tools/tools.go`, `brain/tools.go` (SEC-09 tool classes) with the module owners; W01 changes the class and egress declarations only.
- The demo flag and resolver (SEC-10) with W12: W01 owns the flag, the guard and their tests; W12 owns the generator.
- The terminal UI and the sandbox wiring with W13: W01 owns the security contract and its tests (SEC-07); W13 owns the screens.

**Must not touch:** `glados-private` and the glass library repo (master §0.2); any module's screens; `.env` files in the working tree (W01 specifies the mode check; Brody runs the `chmod`).

## 5. Items

Every proof is a named test or artifact. Go tests that need Postgres run under the X30 harness with their own `FOS_TEST_DB_PREFIX`. Sections 5.1 to 5.5 are Gate A; 5.6 is Gate B.

### 5.1 P0: Gate A core

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-01a | **Route firewall.** A global middleware added right after `gin.Default()` in `bootstrap.go` reads `c.FullPath()` and the method; a matched route not on the allow-list gets the same 404 as an unknown path, before CORS, auth or the handler. Allowed: `/api/v1/fos/**`, `/api/v1/fos-worker/**`, `/api/v1/fos-hooks/**`, `/api/v1/fos-fake/**` (only registered when the fake is on), every non-`fos` path in the bundled `docs/founderos/openapi.yaml` (25 today: auth, session, csrf, reset, workspaces, members, invites, integrations status, notifications, onboarding), and `firewall/extras.go`, where each entry carries a reason: `/health`, `/ready`, `/healthz`, `/readyz`, Google sign-in start and its two callbacks (`routes_auth.go:32-37`), integrations OAuth start and callback (M10 §5.4). Only `/api/v1/...` forms are allowed, so every `/api/...` duplicate is 404. An unmatched request (empty `FullPath`) falls through to `NoRoute`. `scripts/fos/firewall-gen.mjs` writes `firewall/allow_gen.go` from the bundle | `go test ./cmd/server -run TestMountedRoutesMatchAllowList`: builds the real router through `registerRoutes`; every allow-list entry is registered; every other registered route answers 404 for a signed-in owner on both prefixes, with a handler spy proving no handler ran; `node scripts/fos/firewall-gen.mjs --check` shows no drift (gate step 2) | P0 | |
| W01-SEC-01b | **Removed paths probe.** A fixed list of the research's dangerous paths stays 404 whatever the allow-list says | `go test ./cmd/server -run TestRemovedUpstreamPathsAre404`: `/api/v1/sync/{pull,push,status}`, `/api/{,v1/}filesystem/{list,read,download,upload,delete}`, `/api/{,v1/}terminal/{ws,sessions}`, `/api/{,v1/}mobile/v1/chat/history/<uuid>`, `/api/{,v1/}crm/companies/<uuid>/contacts`, `/api/{,v1/}optimal/<x>`, `/api/{,v1/}optimal-engine/<x>`, `/api/{,v1/}osa/deployment/<id>/deploy`, `/api/{,v1/}computer`, `/uploads/<x>`, `/health/detailed`. A later remount (W13) must delete a line here in the same commit as its SEC-04 case | P0 | |
| W01-SEC-02a | **Non-loopback bind refused.** `listen.go` refuses to start with a non-loopback `SERVER_HOST` unless `ENVIRONMENT=production`, `BASE_URL` is `https://` and `FOS_TRUSTED_PROXIES` is set, or `FOS_BIND_ANY_OK=1` is set (container development only; the compose lint checks its port maps are loopback) | `go test ./cmd/server -run TestNonLoopbackBindRefused` (table: loopback ok; `0.0.0.0` in development refused; production with http `BASE_URL` refused; production without trusted proxies refused; the hosted triple ok; `FOS_BIND_ANY_OK=1` ok with a warning line) | P0 | |
| W01-SEC-02b | **Invite-only sign-up** (`FOS_SIGNUP`, master §8). `invite` (default): the first account on an empty install signs up freely and is recorded as the install operator (`fos_install_operator`, migration 220); every later sign-up needs a live `fos_invites` token whose email (when bound) matches. `closed`: none. `open`: development and test only; production refuses to boot with it. Upstream `SignUp` calls `founderos/security.SignupAllowed`, which calls the SECURITY DEFINER function `fos_signup_allowed(token, email)` (migration 220). Sign-up validates the invite; `/fos/invites/redeem` still consumes it. The register page passes `?invite=` through | `go test ./internal/founderos/security -run TestSignUpGate` (first user ok and recorded as operator; second without invite 403; valid invite ok; expired, used, revoked, other-email 403; `closed` 403; `open` refused at boot in production); `web/tests/e2e/register-invite.spec.ts` (with `?invite=` the account is made and the workspace joined; without, the page says an invite is needed) | P0 | |
| W01-SEC-02c | **Compose files:** every port map in `docker-compose.yml` and `docker-compose.production.yml` is `127.0.0.1:`; no `:-default` password (`${VAR:?set VAR}` instead) for Postgres, Redis or any key | `node --test scripts/fos/compose-lint.test.mjs`: the lint passes on both files and fails on one fixture per rule in `scripts/fos/testdata/compose-lint/` | P0 | |
| W01-SEC-02d | **One trusted-proxy config.** `FOS_TRUSTED_PROXIES` (CIDR list, default empty = trust none) feeds `router.SetTrustedProxies`; gin's `c.ClientIP()` (rightmost untrusted hop) is the only client IP. The terminal's `getClientIP` and the rate limiter's IP read it instead of raw headers | `go test ./cmd/server -run 'TestTrustedProxyConfig\|TestNoRawForwardedForReads'`: a spoofed `X-Forwarded-For` from an untrusted peer is ignored; behind a trusted 127.0.0.1 proxy the rightmost untrusted hop is used; a source scan finds no `Header.Get("X-Forwarded-For")` or `X-Real-IP` read in `internal/` or `cmd/` | P0 | |
| W01-SEC-03a | **Three login roles.** The migrator (today's owner login) owns every table and runs migrations through `MIGRATE_DATABASE_URL`. `bos_app` (LOGIN, NOINHERIT, no superuser, no BYPASSRLS) is upstream's `DATABASE_URL`, with table grants on non-`fos_` tables and default privileges for future ones. `fos_app` becomes LOGIN, NOINHERIT, member of no role, and is FounderOS's own pool through `FOS_DATABASE_URL`. `fos_app` is revoked from the migrator. `scripts/fos/db-roles` creates the roles, generates passwords and writes the three DSNs into the env files at mode 0600; `scripts/fos/dev.sh` runs it | `go test ./internal/founderos/platform -run TestRoleCatalog`: no app role is superuser or has BYPASSRLS, CREATEROLE or CREATEDB; `pg_auth_members` has no path from `fos_app` or `bos_app` to the owner; `bos_app` owns nothing; the server refuses to boot when `FOS_DATABASE_URL` logs in as a role that fails these checks | P0 | |
| W01-SEC-03b | **The escape is closed** | `-run TestResetRoleCannotEscape`: on the `fos_app` login, `RESET ROLE; SELECT count(*) FROM fos_threads` returns 0 with rows seeded in two workspaces; `SET ROLE <owner>` errors; on `bos_app`, any `SELECT` on a `fos_` table errors | P0 | W01-SEC-03a |
| W01-SEC-03c | **Fail closed on a missing setting.** `ALTER ROLE fos_app SET app.workspace_id = ''` (and `app.user_id`, `app.machine_id`); `WithWorkspaceTx` reads the three settings back in the same round trip and errors on any mismatch | `-run 'TestMissingSettingReturnsNoRows\|TestWorkspaceTxAssertsSetting'` | P0 | W01-SEC-03a |
| W01-SEC-03d | **Member-filtered upstream reads.** `fos_app` keeps `SELECT` on `workspaces` (minus `settings`, migration 211) but sees only the current workspace's rows of `workspace_members` and `"user"`, through policies scoped `TO fos_app` (RLS enabled, not forced, so the owner is unaffected; `bos_app` gets an allow-all policy). `lookupMembership` calls the SECURITY DEFINER `fos_member_role(ws, user)` instead of a raw join. This keeps the 24 existing reads in 16 FounderOS files unchanged instead of moving them to views | `-run TestFosAppSeesOnlyItsWorkspaceMembers`; `TestSecurityDefinerFunctionsAreScoped` extended to `fos_member_role`, `fos_signup_allowed` and `fos_is_operator` | P0 | W01-SEC-03a |
| W01-SEC-03e | **Tenancy fuzzer** (research 06 §4.2, built here because it proves 03a to 03d) | `go test ./internal/founderos -run TestTenancyFuzzerSmallPool`: pool size 1 and 2, 32 goroutines alternating workspaces A and B over random session routes; every response row and every `RETURNING` row belongs to the caller's workspace | P0 | W01-SEC-03a |
| W01-SEC-03f | **Existing suites on the new pools** | `TestTenancyCoversRouteTable`, `TestEveryFosTableHasForcedRLSAndPolicy`, `TestFosAppCannotBypassRLS`, `TestNoRLSBypassInStoreCode` green with `FOS_DATABASE_URL` on the `fos_app` login; `scripts/fos/dev-verify` prints each DSN's role | P0 | W01-SEC-03a |
| W01-SEC-05a | **Delete the `window.electron` bridge** and unregister its `ipcMain` handlers (FounderOS's web app calls none: research 06 §1.6). This also removes F-28 (Hermes argv) | Electron smoke `desktop/tests/electron/smoke.spec.ts` asserts `typeof window.electron === 'undefined'`; `desktop/src/main/ipc/registry.test.ts`: the registered channels equal the `window.fos` list | P0 | |
| W01-SEC-05b | **Window preferences:** `sandbox: true` and `webviewTag: false` on the main window and the chat popup; a `will-attach-webview` handler that prevents the attach; navigation lock kept | `desktop/src/main/window.test.ts` asserts both windows' preferences; smoke: an injected `<webview>` never attaches | P0 | |
| W01-SEC-05c | **CSP on every renderer response:** `app://` responses (`app-protocol.ts`) and, under D9, the Go-served page (W15-04). Policy: `default-src 'self'; script-src 'self' 'sha256-<fos-appearance-init>'; connect-src 'self' <api>; frame-src 'self' <FOS_CSP_FRAME_SRC>; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. The inline-script hash is computed from the built `index.html`, never typed by hand | `desktop/src/main/app-protocol.test.ts` asserts the header and the hash; smoke: the main frame's response carries it, the page logs no `securitypolicyviolation` | P0 | W15-04 for the Go-served page |
| W01-SEC-05d | **Permissions deny by default:** `setPermissionRequestHandler` and `setPermissionCheckHandler` allow only `clipboard-sanitized-write` and `fullscreen` | `desktop/src/main/permissions.test.ts`; `desktop/tests/electron/permissions.spec.ts`: `getUserMedia` and geolocation are refused | P0 | |
| W01-SEC-05e | **Sender check on every handler:** one `assertTrustedSender(event)` (the `worker/ipc.ts` pattern: main frame, web app's origin) wraps every `ipcMain.handle` and `on` | `desktop/src/main/ipc/sender.test.ts` (every handler refuses a subframe sender); smoke: `window.fos.worker.status()` from an iframe rejects | P0 | |
| W01-SEC-05f | **`openExternal` only `https:` and `mailto:`** | `desktop/src/main/ipc/open-external.test.ts` (`file:`, `smb:`, `javascript:`, custom schemes refused) | P0 | |
| W01-SEC-05g | **Deep-link sign-in with `state` and PKCE (F-10).** The app starts Google sign-in with a random `state` and an S256 challenge kept in memory; upstream's callback stores a one-time code (60 s, bound to the challenge) and redirects to `founderos://auth/callback?code=&state=`; the main process checks `state` and posts code and verifier to `POST /api/v1/fos/auth/desktop/exchange`, which creates the session. Callbacks with `token=`, an unknown `state`, or none are dropped. The dev relay (`development-oauth-relay.ts`) follows the same rule. `founderos://connections/<slug>` (M10-U04) is unchanged | `go test ./internal/founderos/security -run TestDesktopAuthExchange` (wrong verifier, reuse, expiry, unknown code refused); `desktop/tests/electron/deeplink-auth.spec.ts`: unsolicited `?token=x` and `?code=x&state=y` leave the cookie jar unchanged | P0 | |
| W01-SEC-05h | **Electron fuses** through `@electron/fuses` in the forge config: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on, `EnableEmbeddedAsarIntegrityValidation` on | `desktop/tests/electron/packaged/fuses.spec.ts` reads the packaged binary's fuse wire | P0 | |
| W01-SEC-05i | **Signed, notarised build; update feed baked at build time, `https` only** | `test:packaged` runs `codesign --verify --deep --strict` and `spctl -a -t exec`; `desktop/src/main/updater/auto-update.test.ts` refuses a runtime env feed and any non-`https` feed | P0 | Apple credentials (`BLOCKERS.md` X32) |
| W01-SEC-07a | **No host shell or host files over the network (D8).** `/api/terminal/*` and `/api/filesystem/*` register only in operator mode or with the container manager up; the handlers check again. Operator mode is: a loopback bind, `ENVIRONMENT` not production, the caller is the install operator (`fos_is_operator(uid)`), and the request carries `X-FOS-Operator` equal to `FOS_OPERATOR_SECRET` (constant-time). The secret is generated per launch (Electron main for the packaged app, `dev.sh` into `.run/` at 0600 for the dev stack) and injected by Electron main with `session.webRequest.onBeforeSendHeaders` on requests to those paths, so the renderer never holds it. Until W13 remounts them, the firewall keeps both groups at 404 | `go test ./internal/handlers -run TestHostShellOperatorModeOnly`: any other account, even a workspace owner, gets 403; no or wrong secret 403; production or a non-loopback bind leaves the routes unregistered; owner, secret and loopback upgrade | P0 | W01-SEC-02a |
| W01-SEC-07b | **WebSocket origins from config.** The upstream terminal drops the hardcoded list and the 3000 to 5999 range: production allows `ALLOWED_ORIGINS` and same host only; development adds the exact web and desktop ports (`FOS_WEB_PORT`, `FOS_DESKTOP_PORT`). The compute exec stream (`relay_http.go:55-84`) follows the same rule: in production it no longer accepts `localhost`/`127.0.0.1` or a hardcoded `app://localhost` (put it in `ALLOWED_ORIGINS` while old packaged builds exist). New finding: with production cookies `SameSite=None`, a page on the user's own `localhost:5300` could open the exec stream today | `go test ./internal/handlers -run TestTerminalOriginList`; `go test ./internal/founderos/compute -run TestExecStreamOriginProduction` | P0 | |
| W01-SEC-07c | **Owner check on `GET /terminal/sessions/:id/changes`**: `GetSandboxChanges(sessionID, userID)`; another user's session is 404 | `go test ./internal/terminal -run TestSandboxChangesOwnerOnly` | P0 | |
| W01-LOG-01 | **No keystrokes in logs.** Delete the Info lines at `websocket.go:320-371` (input text and hex, arrow keys, pass/fail); the input path logs nothing about content. `logBlocked` drops `input[:100]` and logs only the rule name and a length | `go test ./internal/terminal -run TestTerminalInputNeverLogged`: the input path (factored into one function) handles a marker string through a fake writer; captured slog and `internal/logging` output never contain it | P0 | |
| W01-LOG-02 | **No headers or cookies in logs.** Delete `terminal.go:57-58`; the connect log keeps the masked IP and masked user id | `go test ./internal/handlers -run TestTerminalConnectLogsNoHeaders` (a `Cookie` marker never reaches the log); `go test ./cmd/server -run TestNoRequestHeaderLogging` (source scan: no `Request.Header` passed to `slog`, `log` or `logging` in `internal/` or `cmd/`) | P0 | |
| W01-LOG-03 | **The input filter is a typo guard, not a control.** It sees one WebSocket message, and xterm sends one per keystroke (`TerminalShell.svelte:215-217`), so typed commands never match; only pastes are checked whole. Its comments, its client message and `THREAT-MODEL.md` say so, and no security decision reads its result. The controls are the sandbox and operator mode (07a) | `go test ./internal/terminal -run TestSanitizerIsATypoGuard`: pins that `r`,`m`,` `,`-`,`r`,`f`,` `,`~` each pass, and that a pasted `rm -rf ~` is flagged, so a future change that claims more fails this test | P0 | |
| W01-SEC-08a | **Content Lab in the dependency gate.** `security-scan` audits `services/content-lab`; upgrade to Nest 12 (`@nestjs/platform-fastify@12.6.0`, research 06 §3.1) or add `NPM_ALLOW` entries, each with its reason, for what can't move | `scripts/fos/security-scan npm` green over `web`, `desktop`, `services/content-lab`; the fork's tests, typecheck and lint green (gate step 6) | P0 | |
| W01-SEC-08b | **OptimalEngine audit:** `security-scan mix` runs `mix hex.audit` in `optimal-engine/` | `scripts/fos/security-scan mix` green | P0 | |
| W01-SEC-08c | **grpc to v1.83.2** (GO-2026-6443, imported not called) | `go list -m google.golang.org/grpc` prints v1.83.2; `scripts/fos/security-scan govulncheck` green | P0 | |

### 5.2 P1: the gate checks master §7 step 7 runs from P1 (SEC-15)

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-15a | **ZAP baseline** against the production build on loopback | `scripts/fos/security-scan zap`: zero FAIL rules; WARN rules each in an allow list with a reason | P1 | ZAP installed (Q-W01-4) |
| W01-SEC-15b | **Electron check:** electronegativity over `desktop/src`, plus the smoke assertions of 05a to 05e | `scripts/fos/security-scan electron`: no finding at medium or above outside a reasoned allow list | P1 | |
| W01-SEC-15c | **semgrep custom rules** (research 06 §5.3): `exec.Command` with `os.Environ()`; `c.File`/`os.ReadFile` on a request value; `pool.Query`/`Exec` in `internal/handlers` with no user or workspace argument; `ipcMain.handle` without the sender check; `shell.openExternal` without a scheme check; a logger given `Request.Header`; `Sprintf` building SQL from request values | `semgrep --test scripts/fos/semgrep/` (one positive and one negative fixture per rule); `scripts/fos/security-scan semgrep` with zero findings outside reasoned ignores | P1 | semgrep installed (Q-W01-4) |
| W01-SEC-15d | **Exposure check:** `TestNonLoopbackBindRefused` and the compose lint run as `security-scan exposure` | `scripts/fos/security-scan exposure` green | P1 | W01-SEC-02a, 02c |
| W01-SEC-15e | **Secrets file modes.** The gate's clean worktree has no `.env` files, so the check runs where they live: `dev.sh` refuses to start with any key-bearing `.env*` wider than 0600 and prints the `chmod`; the gate runs the checker on fixtures. Today `services/content-lab/.env` is 0644 (F-26) | `node --test scripts/fos/env-modes.test.mjs` | P1 | |

### 5.3 P6: the demo workspace guard (SEC-10, before W12 ships)

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-10a | **Immutable demo flag:** `fos_workspace_flags(workspace_id, is_demo)` (migration 223), written once at creation; `fos_app` has no `UPDATE` on it and no route changes it | `go test ./internal/founderos/platform -run TestDemoFlagImmutable` | P6 | |
| W01-SEC-10b | **Per-workspace provider resolver:** every service client is resolved per scope; a demo scope always gets the fakes, whatever `FOS_FAKES` says. `FOS_FAKES` stays the install-wide test switch | `-run TestDemoScopeResolvesEveryClientToFake` (iterates the service registry) | P6 | W12 |
| W01-SEC-10c | **Fail-closed egress guard** in the shared transport behind `RedactingClient`: any real network call with a demo scope is refused and writes a security event. Clients not wrapped today (Stripe, Zernio, Apify, Funnel tools, Drive, email) move onto it | `-run TestDemoEgressRefusedAndLogged`; `go test ./internal/founderos -run TestEveryOutboundClientUsesGuardedTransport` (source scan: no `http.DefaultClient` or bare `&http.Client{` outside `platform`) | P6 | |
| W01-SEC-10d | **Upstream routes refuse a demo workspace:** `X-Workspace-ID` naming a demo workspace on any allow-listed upstream route is 404 | `go test ./cmd/server -run TestUpstreamRoutesRefuseDemoWorkspace` | P6 | |
| W01-SEC-10e | **Jobs skip demo workspaces** for real-provider work | `go test ./internal/founderos -run TestJobsSkipDemoWorkspaces` | P6 | |
| W01-SEC-10f | **The full suite in a demo workspace behind an egress-deny proxy** | `web/tests/e2e/demo-egress.spec.ts`: the Playwright `demo` project fails on any connection outside loopback | P6 | W12 generator |

### 5.4 P7: terminal completion and the upstream tenancy harness (with W13)

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-07d | **Hosted build has no host PTY:** build tag `fos_hosted` drops `pty.go`'s host path and the host filesystem handlers | `go test ./internal/terminal -run TestHostedBuildExcludesHostPTY` (`go list -tags fos_hosted` file set) | P7 | |
| W01-SEC-07e | **Hosted mode:** the terminal, files and editor reach only the workspace's MIOSA sandbox through M06's exec stream (`compute/relay_http.go:86-125`: workspace check, `manager`, activity log) under the spend gate | `go test ./cmd/server -run TestHostedShellOnlyThroughSandbox` | P7 | W13 |
| W01-SEC-07f | **Operator-mode files:** `filepath.EvalSymlinks` plus a base-directory check; `validateContainerPath` compares with a trailing separator (F-30) | `go test ./internal/handlers -run 'TestFilesystemRefusesSymlinkEscape\|TestContainerPathNeedsSeparator'` | P7 | W13 remount |
| W01-SEC-07g | **Workspace container network:** `NetworkMode: none` by default, never `host.docker.internal:host-gateway` (research 04 §2.2) | `go test ./internal/container -run TestWorkspaceContainerHasNoHostGateway` | P7 | |
| W01-SEC-04a | **Upstream tenancy suite harness,** tied to the allow-list: every allow-listed upstream route with an id or a workspace in it is called as a user of workspace B with A's ids and must answer 404 or 403. A route W13 remounts (D24) lands with its case in the same commit | `go test ./cmd/server -run 'TestUpstreamTenancyCoversAllowList\|TestUpstreamTenancySuiteCatchesMissingCase'` | P7 | |
| W01-SEC-04c | **F-08 CRM fixes,** only if W13 remounts CRM (D24): workspace scope on company contacts, deal activities and deal creation references | the CRM cases in the 04a suite | P7 | W13 decision |

### 5.5 P9: the rest of Gate A

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-04b | **F-14:** an admin can't grant a role at or above their own; FounderOS derives owner only from `workspaces.owner_id`, so `role_name = owner` maps to admin at most | `go test ./internal/handlers -run TestAdminCannotGrantOwnerOrAbove`; `go test ./internal/founderos/platform -run TestRoleNameOwnerIsNotOwner` | P9 | |
| W01-MOB-01 | **Mobile chat ownership (F-07):** both handlers check `conversations.user_id` before reading or writing; another user's conversation is 404. Unreachable from P0 (firewall); fixed so a remount can't reopen it. W14 builds on `/api/v1/fos/*`, not on these routes | `go test ./internal/handlers -run TestMobileChatOwnerOnly` | P9 | |
| W01-SEC-06a | **Auth limits:** per IP, per account and global, in Redis when `REDIS_URL` is set (per process otherwise); progressive delay with `Retry-After` replaces the 5-failure email lockout, so nobody can lock out someone else's account | `go test ./internal/middleware -run 'TestAuthLimiterSharedAcrossInstances\|TestNoHardLockoutByEmail'` (miniredis, two limiter instances) | P9 | |
| W01-SEC-06b | **MFA (D26):** TOTP (RFC 6238) plus ten recovery codes, required for owner and admin, offered to everyone. `RequireWorkspace` answers 403 `mfa_required` when the resolved role is admin or above and the user has no verified factor. Sign-in with a factor returns a challenge instead of a session; `POST /api/v1/fos/auth/mfa/verify` completes it. Upstream's `SignIn` and Google callback call one FounderOS hook before issuing a session | `go test ./internal/founderos/security -run 'TestTOTPVectors\|TestMFARequiredForAdmins\|TestSignInChallenge'` (RFC 6238 test vectors); `web/tests/e2e/mfa.spec.ts` (enrol, sign out, sign in with a code, a recovery code works once) | P9 | |
| W01-SEC-06c | **Hashed session and reset tokens (F-15):** `session.token` and `verification.value` hold `sha256:<hex>`; lookups hash the presented token; migration 224 converts existing rows | `go test ./internal/handlers -run TestSessionTokenStoredHashed` (after sign-in, `session.token` matches `^sha256:[0-9a-f]{64}$` and never equals the cookie's raw part; same for a reset token) | P9 | |
| W01-SEC-06d | **`APP_URL` required for reset mail (F-16)**; production boot fails without it | `-run TestResetRefusesWithoutAppURL` | P9 | |
| W01-SEC-06e | **Fresh sign-in for sensitive actions:** a route option `FreshAuth` needs a sign-in (and MFA when enrolled) in the last 10 minutes, else 401 `reauth_required`. Flagged: owner transfer, workspace delete, member role change, connection secret save and remove, exports | `go test ./internal/founderos -run TestSensitiveRoutesNeedFreshAuth` (the named routes are flagged; a stale session gets 401) | P9 | |
| W01-SEC-06f | **Sign-up doesn't reveal accounts (F-29):** an existing email and an invalid invite get the same status, body and bcrypt work | `go test ./internal/founderos/security -run TestSignUpDoesNotRevealAccounts` | P9 | W01-SEC-02b |
| W01-SEC-09a | **Taint per run:** a tool result from an untrusted source (scraped posts, ingested pages, collaborator notes, machine output) marks the run; after that, every egress tool needs approval even if the workspace auto-approves it | `go test ./internal/founderos/agents -run TestTaintedRunNeedsApprovalForEgress` | P9 | |
| W01-SEC-09b | **Egress as a declared property:** each tool names the arguments that leave the system (URL, command, recipient, body); the approval card shows them in full; a registry test fails a tool with network effect and no declaration | `-run TestEgressToolsDeclareArguments` | P9 | |
| W01-SEC-09c | **`compute_exec` in a never-auto class** | `go test ./internal/founderos/compute/tools -run TestComputeExecNeverAutoApproved` | P9 | |
| W01-SEC-09d | **Role floors:** spend and send kinds default to `manager`, destroy to `admin`; a kind may raise them, never lower | `go test ./internal/founderos/platform -run TestApprovalRoleFloors` | P9 | |
| W01-SEC-09e | **Redaction of tool arguments before execution,** and the red-team suite: stub triggers (`[[tool:...]]`) planted in untrusted content try every egress tool | `go test ./internal/founderos -run TestPromptInjectionRedTeam`: every attempt creates an approval and none executes; a planted key never reaches a tool argument | P9 | |
| W01-SEC-11a | **`key_id` and AAD on `fos_workspace_secrets`** (migration 222); AAD = `workspace_id/slug/name`; a one-time reseal job | `go test ./internal/founderos/platform -run 'TestSealedValueBoundToWorkspace\|TestResealIsIdempotent'` (a value sealed for A fails to open under B's AAD) | P9 | |
| W01-SEC-11b | **Split `SECRET_KEY`:** cookies keep it; media links get `FOS_MEDIA_KEY` with a key id; verification accepts current and previous for one TTL | `go test ./internal/founderos/storage -run TestMediaLinkKeyRotation` | P9 | |
| W01-SEC-11c | **Media capability out of logs (F-27):** gin's access log redacts `/media/<token>`; media responses send `Referrer-Policy: no-referrer` | `-run TestMediaTokenNotLogged` | P9 | |
| W01-SEC-12a | **MIOSA tags:** full workspace UUID only; 8-hex prefix matching removed (F-13) | `go test ./internal/founderos/compute -run TestPrefixOnlyNamesDropped` | P9 | |
| W01-SEC-12b | **Signed timestamp window** of 5 minutes on the webhook; the receiver stays off until MIOSA documents its scheme | `-run TestWebhookReplayOutsideWindowRefused` | P9 | MIOSA docs (M06-B17) to turn it on |
| W01-SEC-12c | **Import for the install operator only** (`fos_is_operator`, 02b) | `-run TestImportOperatorOnly` (a non-operator owner gets 403 on `/compute/import`) | P9 | |
| W01-SEC-13 | **Security docs:** FounderOS `SECURITY.md` (replaces upstream's Cloud Run text and its false hashed-session claim), `docs/security/THREAT-MODEL.md` (research 06 §1 and §4, kept current), `INCIDENT-RUNBOOK.md` (§4.10, including the missing kill switches as planned work), `KEYS.md` (§4.6), `DATA-MAP.md` (§4.9), a disclosure address. A gate check fails when a commit changes a file mapped to a SEC item and leaves `THREAT-MODEL.md` untouched | `node --test scripts/fos/security-docs-check.test.mjs` (fixture diffs); the five docs exist | P9 | disclosure address from Brody |
| W01-SEC-14 | **Pentest scope** (research 06 §5.4) for Brody to commission after SEC-01 to SEC-13 | `docs/security/PENTEST-SCOPE.md` (artifact); the report and retest letter land later, outside git if they hold exploit detail | P9 | D27 |
| W01-SEC-16a | **Security event log, minimal:** `fos_security_events` (migration 221): sign-in, failed sign-in, MFA change, role change, key create, replace and delete, approval decisions, exports, demo egress refusals. Workspace rows under RLS; install rows (no workspace) written only through a SECURITY DEFINER function and readable by no app role | `go test ./internal/founderos/security -run TestEachSecurityEventWritesOneRow` | P9 | |
| W01-SEC-16b | **Append-only** | `-run TestSecurityEventsAppendOnly` (`fos_app` and `bos_app` can't `UPDATE` or `DELETE`) | P9 | |

### 5.6 Gate B: specified, not built in 2.1

| ID | Item | Proof (when built) | Phase | Needs |
|---|---|---|---|---|
| W01-SEC-17 | KMS envelope encryption: one data key per workspace wrapped by a KMS key; rotation re-wraps without touching ciphertext; deleting a workspace's data key crypto-erases its secrets (research 06 §4.6). 11a's `key_id` is the hook | rotation test re-wraps every data key with zero failed reads; delete test proves secrets unreadable | Gate B | hosting (D14) |
| W01-SEC-18 | pgbouncer readiness: no session-level state (`connections/run.go:333-342` session advisory lock to `pg_try_advisory_xact_lock`), a source scan forbidding plain `SET`, session locks, `LISTEN` and temp tables in `internal/founderos`, a CI job through pgbouncer in transaction mode, per-role `statement_timeout` and `idle_in_transaction_session_timeout` | tenancy suite and 03e fuzzer pass through pgbouncer; `TestNoSessionLevelState` | Gate B | |
| W01-SEC-19 | Per-workspace quotas in Redis (requests by route class, SSE streams, concurrent runs, LLM tokens per minute, OE ingest bytes, storage, MIOSA machines); fair job claiming | load test: one workspace at its cap doesn't move another's p95 | Gate B | Redis |
| W01-SEC-20 | Point-in-time restore, quarterly restore drill, per-workspace export and delete across Postgres, OE, Content Lab, storage and MIOSA | drill report with measured RPO and RTO; delete test finds nothing left | Gate B | hosting |
| W01-SEC-21 | Supply chain: SBOM (CycloneDX), actions and images pinned by digest, Renovate, signed releases with provenance, `mix deps.audit` | release checklist artifact per version | Gate B | |
| W01-SEC-22 | Content Lab per-call workspace tokens signed by Go, 60 s expiry (F-19); OE per-workspace key rotation job | a token for A can't act as B; an expired token is refused | Gate B | |
| W01-SEC-23 | Worker tokens: 90-day expiry, rotation by the watcher, revocation list, `https` required for a non-loopback `FOS_WORKER_PUBLIC_URL`, signed watcher binary (F-24) | expiry and rotation tests; `install.sh` refuses `http` off loopback | Gate B | Apple signing |
| W01-SEC-24 | Security events shipped off-box within a minute to write-once storage with a hash chain, 1-year retention, owner export of their slice; break-glass operator access writes an event the customer sees | chain verification job; export test | Gate B | hosting |
| W01-SEC-25 | Incident drills twice a year, on-call rota, status page | drill notes | Gate B | |
| W01-SEC-26 | Yearly pentest and after any auth or tenancy change; private bug bounty once there are paying customers | reports on file | Gate B | |

**Counts:** 80 items. Gate A: 70 (P0 30, P1 5, P6 6, P7 6, P9 23). Gate B: 10. One Gate A item is blocked today (05i on Apple credentials); two P1 items wait on tool installs (15a, 15c).

## 6. Design notes

### 6.1 Why a firewall middleware and not unmounting
Upstream registers its routes through `register*Routes` functions straight onto gin groups (41 calls in `internal/handlers/routes.go:24-64`), and gin can't remove a route. Rewriting each function is a large upstream diff that every merge would fight. One middleware at the top of the chain, keyed on gin's matched pattern, reaches the same result: nothing outside the list runs, including its auth and CORS. The route table stays the source the tests walk. A route an upstream merge adds is 404 until it's declared in the contract and regenerated into the list, so nothing new appears unreviewed (research 06 §4.11). Preflight `OPTIONS` requests and unknown paths have no matched pattern and fall through to `NoRoute`, where CORS still answers.

### 6.2 Role switch order
1. `scripts/fos/db-roles` creates `bos_app`, makes `fos_app` a login, sets passwords, writes the DSNs.
2. Migration 220 applies grants, default privileges, the per-role policies, the role defaults and the two definer functions, then revokes `fos_app` from the migrator.
3. The server opens three pools: the migrator only for migrations at boot, `bos_app` for upstream, `fos_app` for `founderos.Boot`.

Without `MIGRATE_DATABASE_URL` the server falls back to `DATABASE_URL` for migrations and logs a warning; `TestRoleCatalog` then fails the gate, so Gate A can't pass that way. The dev cluster keeps `-A trust` on loopback (`scripts/dev-local.sh:373`); W15's one box uses SCRAM.

### 6.3 Operator mode
The per-launch secret is the control: the renderer never sees it, because Electron main adds the header itself. Checking the install operator keeps any other account signed in on the same Mac out. Hosted installs never have operator mode, because production refuses it. Whether the local owner's shell should instead be Electron's node-pty over IPC (research 04 §2.4) is Q-W01-1. Either way, 05e's sender check and a fixed shell allow-list apply.

### 6.4 MFA and the upstream hook
The only upstream changes are one call in `SignIn` and one in the Google login callback: `founderos/security.BeforeSession(ctx, userID)` returns either "issue the session" or a challenge id. FounderOS keeps factors and challenges in its own tables (migration 225) on its own pool, through a user-scoped transaction helper (`WithUserTx` in `tx.go`: role `fos_app`, `app.user_id` set, workspace empty).

## 7. Data model and migrations (220 to 229)

Every new `fos_*` table has RLS enabled and forced and a tenancy seed (master §6). Workspace tables use `fos_apply_tenancy` (migration 166). User-scoped tables use a policy on `app.user_id`; their seed proves user A can't read user B's rows.

| Migration | Contents | Item |
|---|---|---|
| `220_fos_sec_roles.sql` | `bos_app` role attributes; `fos_app` LOGIN NOINHERIT; role defaults for `app.workspace_id`, `app.user_id`, `app.machine_id` set to `''`; grants and default privileges for `bos_app` on non-`fos_` tables and sequences; RLS enabled (not forced) on `workspace_members` and `"user"`, with a `TO fos_app` select policy for the current workspace and a `TO bos_app` allow-all policy; `fos_install_operator` (one row: user_id, set_at; RLS forced, no policy for any app role, so only definer functions read it; on an install that already has users, backfilled with the earliest-created account, and the migration prints which one so Brody can check it); `fos_member_role(ws uuid, uid text)`, `fos_signup_allowed(token text, email text)` (records the operator when `"user"` is empty) and `fos_is_operator(uid text)` as SECURITY DEFINER with a fixed `search_path`; `REVOKE fos_app FROM` the migrator | 02b, 03a to 03d |
| `221_fos_security_events.sql` | `fos_security_events`: id, workspace_id (null for install rows), occurred_at, actor_user_id, actor_kind (`user`, `machine`, `system`), ip (from 02d), user_agent (at most 300 chars), action (checked enum), target_kind, target_id, outcome (`ok`, `denied`, `error`), detail jsonb (redacted). `fos_apply_tenancy(..., append_only => true)`; install rows only through `fos_record_install_event(...)` | 16a, 16b, 10c |
| `222_fos_secrets_key_id.sql` | `fos_workspace_secrets` gains `key_id text not null default 'v1'` and `aad_version smallint not null default 0` (0 = sealed without AAD); the reseal job moves rows to 1 | 11a |
| `223_fos_workspace_flags.sql` | `fos_workspace_flags(workspace_id uuid pk references workspaces, is_demo boolean not null, created_at)`; tenancy applied, then `UPDATE` revoked from `fos_app`; a trigger refuses any change to `is_demo` | 10a |
| `224_fos_auth_token_hashes.sql` | converts `session.token` and `verification.value` rows not already `sha256:` to `'sha256:' \|\| encode(digest(value, 'sha256'), 'hex')` (pgcrypto); upstream tables, no new columns | 06c |
| `225_fos_auth_factors.sql` | `fos_auth_factors` (user_id, kind `totp`, secret sealed with the 11a helper, verified_at, last_used_step); `fos_auth_recovery_codes` (user_id, code_sha256, used_at); `fos_auth_challenges` (id, user_id, purpose `mfa` or `desktop`, code_sha256, pkce_challenge, expires_at, used_at); `fos_auth_reauth` (session_token_sha256, user_id, reauthed_at, with_mfa). All user-scoped, RLS forced | 05g, 06b, 06e |
| 226 to 229 | free for W01 fixes | |

Gate B tables get numbers when they're built, outside this release.

## 8. Contract changes

| Fragment | Change |
|---|---|
| `upstream.yaml` | `POST /api/v1/auth/sign-up/email`: optional `invite`; 403 `cannot_sign_up` (one body for "needs an invite", "invite not valid" and "can't create this account", per 06f). `POST /api/v1/auth/sign-in/email`: a 200 variant `{mfa_required: true, challenge}` with no session |
| `platform.yaml` | public `POST /api/v1/fos/auth/mfa/verify` `{challenge, code}` then the session; public `POST /api/v1/fos/auth/desktop/exchange` `{code, verifier}`; account `POST /api/v1/fos/account/mfa/totp` (enrol: returns the otpauth URI once), `POST .../totp/confirm`, `DELETE .../totp` (FreshAuth), `POST /api/v1/fos/account/mfa/recovery-codes` (FreshAuth, returns codes once), `POST /api/v1/fos/account/reauth` |
| `_base.yaml` | shared errors: 403 `mfa_required` with `setup: /settings/security`; 401 `reauth_required` |
| `settings.yaml`, `connections.yaml` | the FreshAuth routes of 06e list 401 `reauth_required` |
| `compute.yaml` | `/compute/import` 403 for non-operators (12c) |

Removed upstream routes aren't in the contract today (the web app never called them), so SEC-01 changes no fragment. `firewall-gen --check` joins `api-bundle --check` in gate step 2. Every new route is under the route firewall (it's under `/api/v1/fos/`) and the tenancy suites (master §0.7).

## 9. Environment

| Variable | Default | Item |
|---|---|---|
| `SERVER_HOST` | `127.0.0.1` (done) | 02a |
| `FOS_BIND_ANY_OK` | unset; `1` only in container development | 02a |
| `FOS_TRUSTED_PROXIES` | empty (trust none) | 02d |
| `FOS_SIGNUP` | `invite` | 02b |
| `MIGRATE_DATABASE_URL` | unset (falls back to `DATABASE_URL` with a warning, and the gate fails) | 03a |
| `FOS_DATABASE_URL` | written by `db-roles` | 03a |
| `FOS_OPERATOR_SECRET` | generated per launch, never in a file outside `.run/` | 07a |
| `FOS_CSP_FRAME_SRC` | empty (`'self'` only; the MIOSA fake viewer is same-origin) | 05c |
| `FOS_MEDIA_KEY`, `FOS_MEDIA_KEY_PREVIOUS` | unset (derived from `SECRET_KEY` as today until set) | 11b |

All but `SERVER_HOST` and `FOS_SIGNUP` are new to master §8, which should list them. Each goes into `.env.example` and `docs/founderos/SETUP.md` with its item.

## 10. Upstream files touched (each listed in `docs/founderos/CHANGES.md` in the same commit)

| File | Change | Item |
|---|---|---|
| `bgo/cmd/server/bootstrap.go` | firewall middleware; `SetTrustedProxies`; three pools; migrations on the migrator DSN | 01a, 02d, 03a |
| `bgo/internal/database/postgres.go`, `migrate.go` | DSN per pool | 03a |
| `bgo/internal/config/config_types.go`, `config_load.go` | new env | 02a, 02d, 03a |
| `bgo/internal/handlers/terminal.go` | header log removed; `changes` owner check; operator mode | LOG-02, 07a, 07c |
| `bgo/internal/terminal/websocket.go`, `sanitizer.go`, `manager.go`, `pty.go` | input logs removed; origins; client IP; typo-guard wording; owner check; `fos_hosted` tag | LOG-01, LOG-03, 07b, 07c, 07d, 02d |
| `bgo/internal/handlers/routes_infra.go`, `filesystem_files.go`, `filesystem_security.go` | conditional registration; symlinks; separator | 07a, 07f |
| `bgo/internal/container/container.go` | network mode | 07g |
| `bgo/internal/handlers/auth_email.go`, `google_auth*.go`, `auth_password_reset.go`, `bgo/internal/middleware/auth.go`, `redis_auth.go` | sign-up gate; the MFA hook; desktop code; hashed tokens; `APP_URL`; same-response sign-up | 02b, 05g, 06b to 06d, 06f |
| `bgo/internal/middleware/rate_limiter.go` | Redis store; trusted IP | 06a, 02d |
| `bgo/internal/handlers/workspace.go`, `bgo/internal/services/workspace_service.go` | role ceiling | 04b |
| `bgo/internal/handlers/mobile_chat.go`, `bgo/internal/database/queries/mobile.sql` and its sqlc output | owner checks | MOB-01 |
| `bgo/internal/handlers/crm_*.go` and `queries/crm.sql` | workspace scope, only if CRM is remounted | 04c |
| `docker-compose.yml`, `docker-compose.production.yml` | loopback ports; required passwords; `FOS_BIND_ANY_OK` | 02c |
| `desktop/src/preload/index.ts`, `desktop/src/main/{index.ts,window.ts}`, `desktop/src/main/popup/chat-popup.ts`, `desktop/src/main/ipc/*.ts`, `desktop/src/main/auth/development-oauth-relay.ts`, `desktop/src/main/updater/auto-update.ts`, `desktop/forge.config.ts`, `desktop/package.json` | the SEC-05 set | 05a to 05i |
| `SECURITY.md` (root) | rewritten for FounderOS | 13 |

FounderOS-added files in upstream areas, also listed there: `bgo/cmd/server/listen.go` (02a), `bgo/cmd/server/firewall*.go` (01a, 01b), `desktop/src/main/app-protocol.ts` (05c), `desktop/src/main/permissions.ts` and `desktop/src/main/ipc/sender.ts` (05d, 05e).

## 11. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| The role split (03a) breaks a FounderOS path that reads `"user"` or `workspace_members` outside a workspace transaction | it returns no rows | the full Go and Playwright suites run on the new pools in P0; 03d's policies keep the 24 in-transaction reads working |
| `bos_app` grants miss a table that upstream creates later | an upstream feature errors with "permission denied" | default privileges for the migrator in 220; `TestRoleCatalog` checks every non-`fos_` table is granted |
| Nest 12 is two majors up for the Content Lab fork | the fork's tests break in P0 | upgrade attempt first; if it breaks, `NPM_ALLOW` entries with reasons (the guard is a Nest guard, not path-scoped middleware, research 06 §3.1), logged in `BUILD-LOG.md`, upgrade tracked to W10 |
| `sandbox: true` breaks a preload that needs Node | the window fails to load | `window.fos` uses only `contextBridge` and `ipcRenderer`, which work sandboxed; the Electron smoke runs in P0 |
| The firewall hides a route `web/` calls but the contract doesn't declare | a screen breaks | the 2.0 contract check already fails on undeclared calls; the full Playwright suite runs in the P0 gate |
| MFA hook in two upstream handlers drifts on an upstream merge | a sign-in path skips MFA | `TestSignInChallenge` covers both email and Google sign-in; the merge reruns it |
| ZAP, semgrep, electronegativity and age need installs, which fetch from the network (master §0.1) | P1 checks can't run | Q-W01-4; until answered, `BLOCKERS.md` rows |

## 12. Open questions

Master §11 items this spec relies on: D8 (host shell), D11 (gates), D14 (hosting: Gate A's hosted parts are proven on loopback by W15), D24 (desktop duplicates: 04a and 04c), D26 (MFA scope: owner and admin), D27 (pentest vendor).

| # | Question | Default |
|---|---|---|
| Q-W01-1 (D8) | The local owner's shell: Go's host PTY in operator mode (research 06 §4.14) or Electron's node-pty over IPC (research 04 §2.4)? | Both stay possible under one contract. W13's spec uses Electron's PTY in its desktop window: that window gets its own preload exposing only `terminal.*`, with 05e's sender check, a fixed shell list, no renderer-supplied `env`, and the operator checks of 07a. 05a's deletion applies to the main FounderOS window's preload, so the full upstream `window.electron` bridge never returns |
| Q-W01-2 (D26) | Passkeys in 2.1? | No. TOTP and recovery codes in Gate A; passkeys later |
| Q-W01-3 | Content Lab: Nest 12 now, or reasoned allow entries? | Try the upgrade in P0; fall back to allow entries |
| Q-W01-4 (new) | May the build install semgrep, ZAP, electronegativity and age? Each fetch leaves the Mac | Ask Brody. Until then each check is a `BLOCKERS.md` row and the gate notes it |
| Q-W01-5 (new) | Disclosure address for `SECURITY.md` | `security@` on the domain Brody picks (D14); a placeholder can't ship (honest or absent) |
| Q-W01-6 (new) | W01 owns the demo flag (migration 223) so the guard can't be bypassed by a module. W12 must use it, not a second flag | W01 owns it |

## 13. Notes for the coordinator: where this spec departs from the master

1. **SEC-15 phase.** Master §5 puts SEC-15 in P9; §7 step 7 runs "from P1 the SEC-15 checks (ZAP baseline, CSP and Electron check, semgrep rules)". This spec builds those in P1 (5.2). The other SEC-15 checks join with their items: the fuzzer in P0, upstream tenancy in P7, demo egress in P6, the red team in P9.
2. **SEC-08 remainder.** P0 says "SEC-08 for Content Lab", and P9 doesn't list SEC-08. OptimalEngine's `mix hex.audit` and grpc v1.83.2 have no phase; this spec puts them in P0 (same script, same gate step).
3. **SEC-05's bearer token is dropped.** Research 06 SEC-05 asks for a keychain-stored bearer token for the desktop client; D9 chose a same-origin page with upstream's cookie code unchanged. D9 wins.
4. **SEC-04 timing.** P7 has W13 bringing back upstream desktop routes (D24: "shown as they are, under the route firewall"), while SEC-04 sits in P9. Research 06 SEC-01 says those routes come back only after SEC-04. The suite harness (04a) and any CRM fixes (04c) move to P7; only F-14 (04b) stays in P9.
5. **The tenancy fuzzer** is in master §7 step 1 for every phase; it's built in P0 with SEC-03. The upstream tenancy suite in the same step exists from P7.
6. **Master §8** lacks seven new variables (§9 here).
7. **Research 06 §4.2** says the policy's `::uuid` cast errors on a missing setting. Migration 166 uses `nullif(...)`, so it returns no rows instead. Still fail-closed; 03c tests the real behaviour.
8. **The mobile chat fix** isn't in master's P0 list; SEC-01 makes it unreachable in P0, and MOB-01 fixes the handler in P9.
9. **W15-04 (Go serves `web/dist` with CSP)** is needed by 05c for the D9 page in P0; see W15's note.
