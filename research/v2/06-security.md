# 06. Security: audit, threat model at scale, and the security workstream

Input for `spec/NEXT-SPEC-NOTES.md` §14 (security at scale), with the security parts of §12 (demo workspace), §13 (BusinessOS desktop, IDE, terminal) and §16 (mobile). Researched 2026-11-23.

**Sources.**
- FounderOS at `51748d6` (2026-11-23): `SPEC.md` §4.1 to §4.4, §6, §13; `BUILD-LOG.md` rows X30, X30 fixes, M06-B17 and the two `limit` rows; `BUILD-REPORT.md` "Security"; `docs/founderos/PACKAGING.md`; root `SECURITY.md`.
- Code read: `desktop/backend-go` (`internal/founderos/**`, `internal/handlers`, `internal/middleware`, `internal/terminal`, `internal/security`, `cmd/server`, migrations 166, 167, 211), `desktop/src/{main,preload}`, `web/src`, `services/content-lab/src`, `optimal-engine/lib/optimal_engine/auth`, `workers/studio/watcher`, `docker-compose.yml`, `scripts/fos/security-scan`.
- Tools run today (read-only): `govulncheck ./...` (desktop/backend-go), `npm audit --omit=dev` (web, services/content-lab, desktop), `gitleaks git .`, three X30 source-scan tests (`go test -run 'TestNoRLSBypassInStoreCode|TestNoPermissionBypassFlags|TestWorkerTokensStoredOnlyAsHash'`, no database), and scoped greps. Nothing was modified; no service was started or touched.
- Not available on this Mac: semgrep, gosec, ZAP. No dynamic test was run, so every exploit chain below is read from code, not executed.
- §4's industry patterns (pgbouncer behaviour, KMS envelope encryption, Electron fuses, Squirrel.Mac signature checks) come from general knowledge. No web research was done, because network calls were limited to the vulnerability databases.

**Tags.** VERIFIED means read in code or tool output at the cited place. INFERRED means my reading of the evidence. UNVERIFIED means a claim I couldn't check.

**Two contexts.** Every finding is rated for the target, a hosted multi-tenant FounderOS with outside users. Where today's reality differs (one user, the dev stack on Brody's Mac), the "Local today" note says so.

---

## 0. Findings that change the spec

1. **FounderOS's own surface is in good shape; upstream's is not.** The 374 FounderOS routes sit behind a default-deny registry, forced RLS and a tenancy suite that discovers routes from gin (VERIFIED, §2). The same process also serves about 1,211 upstream BusinessOS route registrations, mounted twice (`/api` and `/api/v1`, `cmd/server/routes.go:131-132`), on tables with no RLS, each scoping itself by hand. Every critical finding below is in upstream code. **The cheapest, largest fix is a route firewall**: mount only the routes FounderOS uses (SEC-01). FounderOS's web app uses none of `/api/sync`, `/api/filesystem`, `/api/terminal`, `/api/mobile/v1` or `/api/crm` today (VERIFIED by grep of `web/src`).
2. **The Go API listens on every interface, and sign-up is open** (`cmd/server/main.go:74`, `Addr: ":"+port`; `auth_email.go:159` has no gate). On any shared Wi-Fi, a stranger can make an account on Brody's dev server and then reach a host shell and his home directory (F-01 to F-04). This is live today, not a future hosting problem.
3. **`/api/v1/sync/pull` returns every row of six tables for every user** to any signed-in account, and `/push` updates or deletes any row by id (F-02). No user or workspace check exists in the handler.
4. **`/api/filesystem/*` reads, writes and deletes the server user's home directory for any signed-in account**, and `download` ignores Docker even when it's there (F-03). The packaged server's `.env` (`DATABASE_URL`, `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`) lives inside that home directory.
5. **The RLS escape is structural, not a corner case.** The app logs in as the table owner (a superuser in dev) and does `SET ROLE fos_app` per transaction; migration 166 grants `fos_app` to the login role, so `RESET ROLE` always works. The source scan guards FounderOS code only. Fix: separate login roles, so there is nothing to reset back to (SEC-03).
6. **The Electron renderer is one XSS away from running code on the Mac.** `window.electron` exposes raw SQL, a PTY with a renderer-chosen binary and env, `shell.openPath`, unvalidated `shell.openExternal`, with `sandbox: false`, `webviewTag: true` and no CSP (F-09). FounderOS's web app uses none of it: only `window.fos` (which checks the sender frame). Remove the upstream bridge.
7. **The demo workspace's "no side effects" can't hold on today's design.** Fakes are install-wide (`platform/config.go:136`), and upstream routes have no notion of a workspace. The guarantee needs a per-workspace provider resolver and a fail-closed egress guard (§4.12).
8. **The gates are already red.** govulncheck now reports 2 reachable vulnerabilities with fixes (otel, gorilla/websocket), not the 2 Docker ones X30 allowed; Content Lab has 3 critical and 8 high npm advisories, and `security-scan` doesn't audit `services/content-lab` at all (§3.1).
9. **Mobile (§16) can't start from `/api/mobile/v1` as it is.** `GET /chat/history/:id` reads any user's conversation and `POST /chat/message` writes into any conversation (F-07).

---

## 1. Attack-surface inventory (from code)

### 1.1 Processes and listeners

| Process | Listens on | Auth | Source |
|---|---|---|---|
| Go API (dev `:8801`, packaged local server) | **all interfaces** | session cookie, machine token, webhook signature, or none (see 1.2) | `cmd/server/main.go:52, 74` (VERIFIED) |
| web/ (Vite dev, `make fos-dev`) | `127.0.0.1:5300` | none (static) | `scripts/fos/dev.sh:183` |
| Electron renderer | `app://localhost` (packaged) or `http://127.0.0.1:5300` (dev) | n/a | `PACKAGING.md`, `main/window.ts` |
| OptimalEngine (packaged) | `127.0.0.1`, first free port from 4200 | bearer key, `OPTIMAL_AUTH_REQUIRED=true` | `desktop/src/main/engine/manager.ts:99, 206` |
| Content Lab (Nest/Fastify) | `127.0.0.1` by default (`CONTENT_LAB_HOST`) | `X-Internal-Key` on `/internal/v1` | `services/content-lab/src/config/env.validation.ts:22` |
| Postgres (fos-dev) | `pg_ctl -o "-p $port -k /tmp"`: initdb default `listen_addresses = localhost` | password | `scripts/dev-local.sh:386` (INFERRED from initdb defaults) |
| docker-compose stack | Postgres `15432`, Redis `16379`, OE `4200`, API `8001`, web `3300`: **all on 0.0.0.0** | default passwords `dev_password_change_in_prod`, `dev_redis_change_in_prod` | `docker-compose.yml:19-23, 44-48, 72-73, 114-115` |
| Electron dev OAuth relay | `127.0.0.1:<port>/auth/callback` | none: any `?token=` is installed | `desktop/src/main/auth/development-oauth-relay.ts:26-34, 74` |
| Studio watcher (fos-watcher, LaunchAgent) | outbound only (pull) | machine token in `worker.json` (0600) | `compute/install.go`, `workers/studio/watcher/studio.go` |

### 1.2 Route groups

| Group | Count | Gate | Notes |
|---|---|---|---|
| `/api/v1/fos/**` session | 347 (X30) | upstream auth, then `RequireWorkspace`, `RequireModule` (switchable modules), `RequireRole(min)`, optional `Idempotent`; CSRF; global rate limit | Registered only through `Routes.Handle`; a session route without a minimum role panics at boot (`platform/routes.go:131-140`) |
| `/api/v1/fos/media/:token` (signed) | 2 | HMAC capability in the path, no session | `storage/routes.go:36-37` |
| `/api/v1/fos/connections/oauth/done/:token` (signed) | 1 | capability in the path | `connections/routes.go:50` (not reviewed in depth) |
| `/api/v1/fos/invites/{peek,redeem}` (public) | 2 | explicit `PublicRoutes` list; peek has no session | `platform/routes.go:40-43`, `settings/routes.go:83-85` |
| `/api/v1/fos-worker/**` | 25 (X30) | `RequireWorker` (bearer machine token), optional `RequireMachineRole`; CSRF-exempt | `platform/worker.go:63-106` |
| `/api/v1/fos-worker/install.sh` | 1 | none (static script, no secret) | `compute/routes.go:73-83` |
| `/api/v1/fos-hooks/{miosa,stripe}` | 2 | per-provider signature; CSRF-exempt | `compute/webhook.go`, `usage/routes.go:46-48` |
| `/api/v1/fos-fake/miosa/desktop/:id` | 1 when the MIOSA fake is on | none; escaped, CSP `default-src 'none'` | `compute/routes.go:84-91` |
| Upstream `/api/**` and `/api/v1/**` | ~1,211 registrations (static count, non-test, outside `internal/founderos`), each mounted twice | `auth` + `RequireAuth()` per group; **scoping is per handler** | `internal/handlers/routes.go`, `cmd/server/routes*.go` |
| `/api/terminal/{ws,sessions,...}` | 4 | session only, any user | `handlers/routes_infra.go:16-23` |
| `/api/filesystem/*` | 8 | session only, any user | `handlers/routes_infra.go:27-38` |
| `/api/mobile/v1/*` | 17 | session only | `handlers/routes_infra.go:51-82` |
| `/api/v1/sync/{push,pull,status}` | 3 | session only, **no scoping** | `cmd/server/routes_sync.go:17-22` |
| `/api/optimal/*`, `/api/optimal-engine/*` | catch-all proxy | **none outside production or cloud mode**; CSRF-exempt in dev | `handlers/routes_optimal.go:25-30`, `cmd/server/routes.go:52-55` |
| `/api/computer`, `/api/billing` (both prefixes) | 14 | session only; live only with upstream `MIOSA_API_KEY` | `cmd/server/routes_computer.go`; `routes.go:155-156` |
| `/api/osa/deployment/*` | 4 | session only; live only with `OSA_ENABLED=true` (default false, VERIFIED in `.env`) | `handlers/routes_osa.go:161-168` |
| CSRF-exempt upstream prefixes | `/webhooks/`, `/api/webhooks/`, `/api/osa/webhooks/` (HMAC), `/api/internal/osa/` (internal auth), `/api/sorx/callback`, health | per route | `cmd/server/routes.go:37-67` |

### 1.3 Auth model

- **Sessions.** Email and password (bcrypt, `auth_email.go:184`) or Google OAuth. A session is a row in `session` holding the **raw token** (`auth_email.go:391-395`); the cookie `better-auth.session_token` carries `token.HMAC-SHA256(SECRET_KEY, token)` (`middleware/auth.go:23-39`). Lookup is `WHERE s.token = $1` (`redis_auth.go:298`); the Redis cache keys are HMAC'd. 7-day expiry. Password reset deletes every session (`auth_password_reset.go:156`). Root `SECURITY.md` says tokens are stored as HMAC hashes: true for Redis, false for Postgres.
- **Cookies.** Production: `Secure`, `SameSite=None` (for `app://localhost`). Development: `SameSite=Lax`, not `Secure`, optional `COOKIE_DOMAIN` (`cmd/server/routes.go:26-36`). No `__Host-` prefix.
- **CSRF.** Double-submit cookie (`csrf_token` cookie must equal `X-CSRF-Token`), not bound to the session (`middleware/csrf.go`). Skipped for GET/HEAD/OPTIONS, the worker and hook prefixes (`founderos.CSRFSkipper`), and the upstream list above. X30: refused on all 201 unsafe FounderOS session routes.
- **`X-Workspace-ID` and `RequireWorkspace`** (`platform/workspace.go:27-69`): reads the header (or `?workspace_id=` on GET/HEAD for EventSource), loads `workspaces.owner_id` and the `workspace_members` row on the raw pool, and treats a non-member as 404. Owner wins; otherwise role is `max(ParseRole(role), ParseRole(role_name))`. `status IS NULL` counts as active.
- **`RequireRole(min)`**: owner > admin > manager > member, 403 below (`platform/workspace.go:73-86`).
- **`WithWorkspaceTx`** (`platform/tx.go:38-80`): one transaction, `set_config('role','fos_app',true)` plus `app.workspace_id`, `app.user_id`, `app.machine_id`, all transaction-local.
- **`RequireWorker`** (`platform/worker.go:63-106`): bearer token, lookup, `Disabled` check, machine scope.
- **Rate limits.** Global in-memory limiter, 20 req/s per IP and 1,000 req/s per user (`rate_limiter.go:30-41`). Auth routes add the "strict" limiter: 10 req/s per IP, 20 per user (`rate_limiter.go:54-63`). Lockout after 5 failed sign-ins per email for 15 minutes, in process memory (`auth_email.go:24-40`). No MFA (root `SECURITY.md`: "planned").

### 1.4 Worker machine tokens

- Format `fosw_<32 hex of workspace uuid>_<random>`; minted from 32 random bytes; stored as SHA-256 only (`compute/service.go:540-562`; X30 `TestWorkerTokensStoredOnlyAsHash`, re-run PASS today).
- Lookup opens `WithWorkspaceTx` on the workspace named in the token, so there is no cross-workspace query (`compute/service.go:570-602`). Revoked or removed machines get 401.
- No expiry and no rotation. `platform.Machine.Disabled` is never set by the compute lookup (`compute/service.go:598`), so `RequireWorker`'s 403 `machine_disabled` path is dead code.
- Install is `curl -fsSL <WorkerPublicURL>/api/v1/fos-worker/install.sh | sh` (`compute/service.go:617`). The script holds no secret, reads the token with echo off, writes `worker.json` 0600 and a LaunchAgent (`compute/install.go`). The URL comes from config, not the Host header. Nothing forces `https`.

### 1.5 Agent tools, grants and approval classes

- Classes (§6.10): `read` none; `write` approval unless the workspace auto-approves the tool; `spend` spend gate plus approval over budget; `send` and `destroy` always approval. `send` and `destroy` can never be default-auto-approved (`agents/tools.go:167, 395`, VERIFIED).
- Inventory (non-test, VERIFIED by grep): **read** 30+ (agents, brain, blueprint, connections, funnel, home, settings, skills, usage, studio lists); **write** 12 including `compute_exec`, `brain_ingest_url`, `brain_ingest_text`, `agents_dispatch_run`, `agents_schedules_create`, `skills_update_body`; **spend** `compute_create`, `compute_start`, `compute_stop`, `lab_run`, `lab_generate_ideas`, `lab_write_script`; **destroy** `funnel_lead_magnet_delete`, `lab_remove_source`; **send** none as an agent tool today; Studio's `post` approval kind is `send` with `DecideRole: manager` and a required reason (`studio/kinds.go:47`).
- `compute_exec` runs a shell command on a cloud computer or sandbox. It is `write` (auto-approvable) when the machine is running, `spend` when it must wake (`compute/tools/tools.go:277-286`).
- `brain_ingest_url` fetches a model-chosen URL. The fetcher refuses private, loopback and link-local addresses at dial time, which also stops DNS rebinding (`brain/fetch/fetch.go:6, 100-121`, VERIFIED).
- Approval kinds default to `DecideRole: member` (`platform/approvals.go:143-144`); a kind can raise it. An approval runs once (in-flight lock, unique `executed_at`) and stores the exact payload.

### 1.6 Electron IPC surface

- Windows: `contextIsolation: true`, `nodeIntegration: false`, **`sandbox: false`**, `webSecurity: true`, **`webviewTag: true`** (`main/window.ts:97-103`; the chat popup is the same, `popup/chat-popup.ts:97-100`). External links go to `shell.openExternal`; navigation off the app is blocked (`window.ts:132-170`). No `will-attach-webview` handler, no permission request handler, no CSP on the renderer (`web/index.html` has none; no `onHeadersReceived`).
- **`window.electron`** (upstream, `preload/index.ts:307-640`): `db.query(sql, params)` raw SQL on the local SQLite (`ipc/database.ts:178`); `terminal.create({shell, cwd, env})` spawns any executable with a renderer-supplied env merged over `process.env` (`terminal/pty-manager.ts:104-140`, `terminal/env.ts:94-101`); `shell.openExternal(url)` with no scheme check and `shell.openPath(path)` (`ipc/index.ts:690-697`); `agents.run` (claude, codex, hermes, ollama; refused unless `FOS_LOCAL_AGENT_RUNNER=1`); `engine.*` (set config, start, stop); `updates.*`; `dialog.*`; `meeting.*`; `sync.*`. **None of these handlers checks `event.senderFrame`.** FounderOS's web app calls none of them (VERIFIED: `web/src` references only `window.fos`).
- **`window.fos`** (FounderOS, `preload/index.ts:641`): `apiUrl` and `worker.{installLocal, registerLocal, status, uninstall}`. Every worker handler checks that the sender is the main frame on the web app's URL (`main/worker/ipc.ts:41-42, 86-87`). This is the pattern to copy.
- Deep links: `founderos://auth/callback?token=` installs the token as the session cookie with no app-initiated state (`main/index.ts:99-115, 146-175`); `founderos://connections/<slug>` is validated against a slug regex.
- `app://` handler: decodes, normalises and refuses paths outside the renderer root (`main/app-protocol.ts`, VERIFIED).
- Auto-update: off unless `FOUNDEROS_UPDATE_URL` is set at run time; generic provider, `autoDownload` and `autoInstallOnAppQuit` on (`updater/auto-update.ts:15, 67-79`). The build is unsigned (`PACKAGING.md`).

### 1.7 Content Lab internal API key

- One install-wide `INTERNAL_API_KEY` (min 32 chars), compared in constant time (`modules/auth/service-role.guard.ts`).
- The caller names the workspace: `X-Acting-Workspace` (CINTEL id) and `X-FOS-Workspace`; the guard checks they match `settings.founderos_workspace_id` under RLS (`modules/internal/acting-workspace.guard.ts:18-31`). So the key can act as any workspace.
- The internal DB path runs as `fos_internal` (NOBYPASSRLS) with `SET LOCAL app.workspace_id` in one transaction per call (`modules/internal/workspace-tx.ts:8-49`). This is the stronger version of Go's design: a dedicated login role, not `SET ROLE`.

### 1.8 OptimalEngine bootstrap and scoped keys

- The engine always runs with auth on (X30 `TestOERunsWithAuthOn`). The packaged app writes a per-install bootstrap key to `<userData>/optimal-engine/bootstrap_key` (mode 600, every scope), passes it only to the local server process, and refuses an engine that answers without a key (`PACKAGING.md`).
- Bootstrap semantics: root scopes (`*`, `admin`) get every label and partition grant; changing the token rotates (registers new, revokes old); a malformed token fails boot (`optimal_engine/auth/bootstrap.ex` moduledoc).
- Go mints one key per workspace with `workspace_scope` and stores it in `fos_workspace_secrets` (`links/links.go:146, 261-332`; `oe/client.go:26, 370`). Upstream keeps its own per-workspace OE key in `workspaces.settings`, hidden from `fos_app` by migration 211, but **readable by upstream's `/api/optimal` proxy** (F-05).

### 1.9 Storage media links

`v1.<base64url key>.<unix expiry>.<HMAC-SHA256>`, keyed by `HMAC(SECRET_KEY, "founderos/media-link/v1")`, constant-time compare, signature checked before expiry, TTL capped at 15 min, key re-parsed after verify (`storage/service.go:44-49, 153-208`). Serving forces HTML, SVG, XML and JS to `application/octet-stream` with `attachment`, and sets `nosniff` and `CSP: default-src 'none'; sandbox` (`storage/routes.go:42-110`). Gaps: the capability sits in the URL path (access logs, `Referer`), there is no per-link revocation, and the root is the same `SECRET_KEY` as session cookies (domain-separated, but one rotation breaks both).

### 1.10 Webhooks

- **MIOSA** (`compute/webhook.go`): off unless `FOS_MIOSA_WEBHOOK_SECRET` and `FOS_MIOSA_WEBHOOK_SCHEME=hmac-sha256` are set; unsigned is refused first; HMAC-SHA256 of the raw body, constant time; 64 KB cap; dedup on `(workspace_id, delivery_id)`. **UNVERIFIED by design**: the header, event names and scheme are guesses (M06-B17 blocked on MIOSA docs). No timestamp, so no replay window beyond dedup. The workspace comes from the `fos_workspace_id` metadata, else from an **8-hex name prefix** matched against every workspace id (`compute/webhook.go:221-231`, `compute/importer.go:35`).
- **Stripe** (`usage/routes.go:47`): on the hooks prefix; X30 `TestHookRoutesRefuseUnsigned` sends unsigned and bad-signature deliveries to both hooks (`platform/x30_routes_test.go:291-315`). Not reviewed further.
- **Upstream OSA**: HMAC `X-OSA-Signature` (`handlers/osa_webhooks.go:66-67`).

### 1.11 Secrets at rest

| Secret | Where | Protection |
|---|---|---|
| Install keys (`SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, `DATABASE_URL`, provider keys) | `desktop/backend-go/.env` (0600), root `.env.fos` (0600); packaged: `~/Library/Application Support/FounderOS/server/.env` | file mode only; gitignored (VERIFIED) |
| Content Lab keys (`SUPABASE_SERVICE_ROLE_KEY`, `INTERNAL_API_KEY`, two DB URLs) | `services/content-lab/.env` | **mode 0644** (VERIFIED), gitignored |
| Per-workspace service keys | `fos_workspace_secrets` | AES-256-GCM with `TOKEN_ENCRYPTION_KEY`, random nonce, **no additional data** (not bound to workspace), **no key id**; RLS binds the row (`platform/secrets.go:14-20, 63-99`) |
| Upstream OAuth tokens, credential vault | upstream tables | same AES-GCM helper (`internal/security/encryption.go`) |
| Upstream workspace OE keys | `workspaces.settings` | plaintext JSON; hidden from `fos_app` (migration 211) |
| Sessions, password reset tokens | `session.token`, `verification.value` | **plaintext** |
| Worker tokens | `fos_worker_tokens` | SHA-256 |
| OE bootstrap key | `<userData>/optimal-engine/bootstrap_key` | mode 600 |
| Studio Claude access | `CLAUDE_CODE_OAUTH_TOKEN` per install (SPEC Q5) | env; flagged not for distribution |

---

## 2. What already holds, with proof

| Control | Proof | Re-run today |
|---|---|---|
| Default-deny FounderOS routing: every route declares a gate; a session route without a role panics at boot; public routes are an explicit list | `platform/routes.go:120-140, 175-197` | read |
| Tenancy suite covers the whole route table: 374 routes (347 fos, 25 fos-worker, 2 fos-hooks), exemptions reasoned; an unguarded route fails the suite | X30 row; `TestTenancyCoversRouteTable`, `TestTenancySuiteCatchesUnguardedRoute`, `TestUnregisteredFosRouteFails`, `TestTenancyExemptionsHaveReasons` | not re-run (needs Postgres; I didn't touch the running cluster) |
| RLS forced on all 97 `fos_*` tables with policies; `fos_app` has no BYPASSRLS or superuser; SECURITY DEFINER functions scoped | `TestEveryFosTableHasForcedRLSAndPolicy`, `TestFosAppCannotBypassRLS`, `TestSecurityDefinerFunctionsAreScoped` (`platform/x30_rls_test.go`) | not re-run |
| Append-only tables get `SELECT, INSERT` only | migration 166:53 | read |
| No bypass in FounderOS code: no direct pool use on `fos_*`, no role or setting changes outside `tx.go` | `TestNoRLSBypassInStoreCode` (regex `bypassSQL`, `x30_nobypass_test.go`) | **PASS** |
| No permission-bypass flags in agent runners or the terminal | `TestNoPermissionBypassFlags`; runner uses `--permission-mode default` and `--sandbox read-only` (`main/agents/runner.ts:13-41`) | **PASS** |
| Worker tokens stored only as SHA-256 | `TestWorkerTokensStoredOnlyAsHash` | **PASS** |
| CSRF on every unsafe FounderOS session route; 429 on every prefix | `TestCSRFOnFounderOSUnsafeMethods`, `TestRateLimitCoversFounderOS`, `TestBootstrapWiresCSRFAndRateLimit` | not re-run |
| Secret redaction: `RedactingClient` wraps OE, MIOSA, LLM, CINTEL; Connections never echoes a value; migration 211 hides `workspaces.settings` | X30 fixes row; `TestSecretsNeverLeakAcrossModules` | not re-run |
| OE auth always on; per-workspace scoped keys | `TestOERunsWithAuthOn`; §1.8 | not re-run |
| Media links | §1.9 | read |
| SSRF guard on brain URL ingest, at dial time | `brain/fetch/fetch.go` | read |
| `send` and `destroy` never auto-approved; approvals run once with the exact payload | `agents/tools.go:167, 395`; §6.10 | read |
| Terminal PTY env allow-list (no server secrets via `env`) | `internal/terminal/pty.go:180-216` | read |
| Content Lab internal path under RLS as NOBYPASSRLS role; loopback bind | §1.7 | read |
| CORS: explicit allow-list, credentials, production panics on `*` | `middleware/cors.go` | read |
| API security headers (HSTS in production, CSP, XFO, nosniff, COOP/CORP/COEP, no-store) | `middleware/security_headers.go:25-68` | read |
| Secret scanning of history | gitleaks: **260 commits, no leaks** (6 checked exceptions in `.gitleaksignore` with reasons) | **run** |
| npm production deps | web **0**, desktop **0** advisories | **run** |

### 2.1 Known limits (from the build log), with today's status

| Limit | Status 2026-11-23 |
|---|---|
| SQL in a transaction can `SET ROLE` back; the source scan is the guard | Still true. It is structural: migration 166:22 runs `GRANT fos_app TO current_user`, so `RESET ROLE` returns to the owner. The scan covers `internal/founderos` only. Fix in SEC-03 |
| govulncheck leaves 2 Docker daemon issues with no fixed version | Moved: the Docker advisories (GO-2026-4883, -4887, -5617, -5668, -5746) are now module-level only (not reached). **Two new reachable ones have fixes** (§3.1), so `security-scan` fails today |
| MIOSA webhook signature unverified (M06-B17) | Still off by default. Add the full-UUID tag and a timestamp window before turning it on (F-13) |
| Local PTY terminal: without Docker, Terminal is a real shell on the Mac as the user | Still true, and reachable by any account on the server, from the LAN (F-01, F-04) |
| Packaged app plus dev backend: sign-in doesn't stick (`SameSite=Lax`) | Still true; a cookie problem, not a hole. The fix in SEC-05 (token auth for the desktop client) removes it |

---

## 3. Gaps found now

### 3.1 Scanner results

**govulncheck** (`desktop/backend-go`, toolchain go1.26.11 per `go.mod`):
- Reachable (symbol level), both fixable:
  - GO-2026-6974, `go.opentelemetry.io/otel/trace` v1.44.0, fixed in v1.47.0. Attribute length limit bypass; reached through `platform.redactTransport.RoundTrip` (`platform/redact.go:74`).
  - GO-2026-6278, `github.com/gorilla/websocket` v1.5.3, weak PRNG for the client mask key; fix only in a pseudo-version (`v1.5.4-0.20240701034025-d67f41855da4`). Reached by the terminal WebSocket, the MIOSA exec relay and `compute/relay_http.go`.
- Imported, not called: GO-2026-6975 (otel baggage, v1.47.0), GO-2026-6443 (grpc v1.83.1, fixed v1.83.2).
- Required, not imported: GO-2026-6865 (klauspost/compress, v1.20.2), GO-2026-5932 (x/crypto openpgp), five Docker daemon advisories with no fixed version.

**npm audit --omit=dev:**
- `web`: 0. `desktop`: 0.
- `services/content-lab`: **20 (3 critical, 8 high, 9 moderate)**. Critical: `@fastify/middie` path-scoped middleware bypass, `fast-xml-parser` entity handling, `proxy-addr` IPv4-mapped IPv6 trust bypass. High: `fastify` (Content-Type tab body-validation bypass, DoS), `@nestjs/platform-fastify` URL-encoding middleware bypass, `find-my-way`, `fast-uri` host confusion, `lodash`, `ws`, `zod`, `@nestjs/config`. Most fixes need Nest 12 (`@nestjs/platform-fastify@12.6.0`), a major upgrade. Content Lab's auth is a Nest guard, not path-scoped middleware (no `forRoutes` in `src`, VERIFIED), which lowers the middie impact; it doesn't remove the body-validation and DoS issues.
- **Gate gap:** `scripts/fos/security-scan` audits `web/` and `desktop/` only (header lines 3-9), so these never failed a gate.

**gitleaks git .**: 260 commits, ~108 MB, no leaks.

### 3.2 Pattern greps (scoped to `desktop/backend-go/{internal,cmd}`, `desktop/src`, `web/src`, `services/content-lab/src`)

| Pattern | Result |
|---|---|
| `exec.Command` with user input | `services/app_deployment.go` (npm and pip on generated apps, F-11); `tools/code_tools_exec.go:74` (allow-list of `go`, `npm`, `node`, `git`, `cat`, `ls`, `find`, `grep`: bypassable by `npm`/`git -c`, but **not wired anywhere**, dead code); the rest take no user input |
| SQL string building | Table names in `handlers/cloud_sync.go` are allow-listed (safe from injection, unsafe in scope: F-02). `services/background_jobs_service.go:421` interpolates `SortBy`/`SortOrder` (`handlers/background_jobs.go:115` sets it from the query; I didn't confirm whether it is allow-listed first: UNVERIFIED). FounderOS uses `Sprintf` only for `LIMIT $n` placeholders |
| `dangerouslySetInnerHTML` | one: `web/src/components/ui/appearance.tsx:165`, the pre-paint script from normalised enum prefs. Safe |
| `shell: true` | none. One `exec()` string in `desktop/src/main/ipc/index.ts:901` (`command -v <bin>` probe of fixed CLI names) |
| Wide CORS | none (§2). Content Lab defaults to `http://localhost:5173` in dev, `false` in production |
| Missing rate limits on auth | not missing, but weak: see F-12 |
| Header or secret logging | `handlers/terminal.go:58` logs every request header, including `Cookie`, at Info |

### 3.3 Findings

Ranked by severity for the hosted target. "Local today" says whether it bites now.

| ID | Sev | Finding | Where | Fix |
|---|---|---|---|---|
| F-01 | **Critical** | API binds every interface and sign-up is open. A network peer gets an account, then F-02 to F-05. Local today: yes, on any shared network, for the dev stack and the packaged local server | `cmd/server/main.go:52, 74`; `handlers/auth_email.go:159-200` | Bind `127.0.0.1` unless `FOS_HOST` is set (GladOS already has `GLADOS_HOST`); invite-only sign-up after the first owner; hosted only behind TLS |
| F-02 | **Critical** | `/api/v1/sync/pull` returns `row_to_json` of every row changed since `since` in `projects`, `tasks`, `clients`, `custom_modules`, `custom_module_versions`, `custom_module_installations`, for all users. `/push` runs `UPDATE ... WHERE id` and `DELETE ... WHERE id` with no owner check. Unused by FounderOS clients | `handlers/cloud_sync.go:132, 189-249, 358-386, 408-413, 434-442`; `cmd/server/routes_sync.go:17-22`; `routes.go:172` | Unmount (SEC-01). If ever needed, scope by user and workspace and add it to the upstream tenancy suite |
| F-03 | **Critical** | `/api/filesystem/*` lists, reads (10 MB), downloads, uploads, creates and deletes under the server user's home directory for any signed-in user when Docker isn't running. `DownloadFile` has no container branch, so it always reads the host. Symlinks inside home aren't resolved (`filepath.Abs`/`Clean` only). Reaches `~/Library/Application Support/FounderOS/server/.env`, `~/.ssh`, browser profiles. Local today: yes, chained with F-01 | `handlers/routes_infra.go:27-38`; `filesystem_files.go:92-193`; `filesystem_security.go:11-42` | Unmount host mode. Files belong inside the sandbox from SEC-07. If kept for the local operator: loopback only, operator-only, `EvalSymlinks` plus a base-directory check |
| F-04 | **Critical** | `/api/terminal/ws` gives any signed-in user a PTY on the host as the server user when Docker isn't running (the known limit). Also: the Origin check allows any `http(s)://localhost` or `127.0.0.1` port 3000-5999 in every environment, so a page on a local dev server can open a shell (same-site cookies are sent on that handshake), and a non-browser client sets any Origin; full request headers, including the session cookie, are logged; `GET /sessions/:id/changes` has no owner check | `handlers/routes_infra.go:16-23`; `terminal/websocket.go:38-100`; `handlers/terminal.go:58, 161-175` | SEC-07: hosted terminals run only in a per-workspace sandbox; host PTY only in a local-operator mode on loopback with a per-launch secret; production Origin list without the localhost range; drop the header log; owner check on `changes` |
| F-05 | **High** | Upstream `/api/optimal/*` and `/api/optimal-engine/*` are mounted with no auth unless `ENVIRONMENT=production` or cloud mode, and are CSRF-exempt in dev. With no user, the membership check is skipped, and `X-Workspace-ID: <uuid>` makes the proxy attach **that workspace's stored OE key** from `workspaces.settings`. Anyone who can reach the port and knows a workspace id reads and writes that workspace's knowledge. Local today: dev is the mode `make fos-dev` runs, and F-01 exposes the port | `handlers/routes_optimal.go:25-30`; `handlers/optimal_proxy.go:60-71, 124-131, 216-238` | Unmount (FounderOS reaches OE only through `/api/v1/fos/brain`). If kept: always behind auth, and refuse when `user == nil` |
| F-06 | **High** | Postgres privilege model: the app logs in as the table owner (superuser in dev, per `x30_nobypass_test.go` header) and uses `SET LOCAL ROLE fos_app`; `GRANT fos_app TO current_user` means `RESET ROLE` escapes RLS from any SQL. All upstream code runs as the owner, so any upstream SQL injection or missing `WHERE` is cross-tenant. `fos_app` can also `SELECT` every row of `"user"`, `workspace_members` and `workspaces` (minus `settings`) across tenants | `platform/tx.go:63-67`; migration 166:22, 28 | SEC-03: three login roles (migrator owns tables; `fos_app` LOGIN for the FounderOS pool, NOINHERIT, never a member of the owner; `bos_app` for upstream with table-level grants); `ALTER ROLE ... SET app.workspace_id = ''` so a missing setting fails closed; member-filtered views instead of table grants on `"user"` and `workspace_members` |
| F-07 | **High** | Mobile API IDOR: `GET /api/mobile/v1/chat/history/:id` returns any conversation's messages; `POST /chat/message` inserts a user message into any conversation (a prompt-injection path into someone else's agent chat) | `handlers/mobile_chat.go:46-104, 108-138`; `queries/mobile.sql:165-178` | Check `conversations.user_id` (and workspace) before both. Don't build §16 on these routes until an upstream tenancy suite covers them |
| F-08 | **High** | CRM IDORs: `GET /crm/companies/:id/contacts` (contact names and emails), `POST /crm/companies/:id/contacts` (links any contact to any company, which then reveals it), `DELETE /crm/companies/:id/contacts/:relationId`, `GET /crm/deals/:id/activities`, all with no workspace or owner check. `CreateCRMDeal` doesn't check that `stage_id`, `company_id` or `primary_contact_id` belong to the workspace | `handlers/crm_contacts.go:20-45, 56-97, 99-120`; `crm_activities.go:63-85`; `crm_deals.go:122-175`; queries `crm.sql:74-110, 322-326` | `crmWorkspaceScope` plus a join to the workspace on each; covered by the upstream tenancy suite. Systemic: 393 upstream sqlc queries have no user or workspace predicate (heuristic count, §3.4) |
| F-09 | **High** | Electron: any renderer XSS, or a hostile page on `127.0.0.1:5300` in dev, becomes code execution: `shell.openExternal` with any scheme, `shell.openPath` with any path, raw `db.query`, `terminal.create` with any binary and env (`DYLD_INSERT_LIBRARIES`, `NODE_OPTIONS`), with `sandbox: false`, `webviewTag: true` and no `will-attach-webview`, no CSP, no sender checks on upstream handlers | `desktop/src/preload/index.ts:307-640`; `main/ipc/index.ts:690-697`; `ipc/database.ts:178`; `terminal/pty-manager.ts:104-140`; `main/window.ts:97-103` | SEC-05: delete the `window.electron` bridge (FounderOS doesn't use it), `sandbox: true`, CSP, `will-attach-webview` that strips `preload` and forces safe prefs, `setPermissionRequestHandler` deny-by-default, sender-frame checks on every handler, `openExternal` limited to `https:` and `mailto:` |
| F-10 | **High** | Deep-link session fixation (login CSRF): any web page can open `founderos://auth/callback?token=<attacker session>` and the app installs it as the user's session with no state check; the user then works inside the attacker's account. The dev relay on `127.0.0.1` does the same for any local page | `main/index.ts:99-115, 146-175`; `auth/development-oauth-relay.ts:26-34` | The app starts every sign-in with a random `state` (and PKCE verifier) kept in memory; the callback carries a one-time code, exchanged by the app with the verifier; unsolicited callbacks are dropped |
| F-11 | **High** (conditional) | With `OSA_ENABLED=true`, `POST /api/osa/deployment/:app_id/deploy` runs `npm install` and `npm run <script>` (or `pip`, `python`) of AI-generated apps on the host with `os.Environ()` (every server secret), for any signed-in user, with no ownership check. Off by default (VERIFIED) | `handlers/routes_osa.go:161-168`; `osa_deployment.go:34-60`; `services/app_deployment.go:271-361, 405-424` | Keep off; unmount in the route firewall; if ever needed, run builds only in a MIOSA sandbox with an empty env |
| F-12 | **High** | Brute force and lockout: the "strict" limiter allows 10 sign-ins per second per IP (about 864,000 a day); limiters and the 5-failure email lockout are in process memory (reset on restart, not shared across instances); the lockout is keyed by email only, so anyone can lock any account out for 15 minutes; no MFA | `middleware/rate_limiter.go:54-63`; `handlers/auth_email.go:24-80, 305-350` | SEC-06: Redis-backed limits per IP, per account and global; progressive delay instead of a hard lockout; MFA (TOTP and passkeys) required for owners and admins; breached-password check |
| F-13 | **Medium** | MIOSA webhook and import at scale: workspace resolution falls back to an 8-hex (32-bit) name prefix; with n workspaces the chance of some collision is about 1 - e^(-n²/2³³): ~1% at 10,000, ~69% at 100,000, and the first match by id wins, so deliveries land in the wrong tenant. `GET/POST /compute/import` shows any workspace owner every untagged machine on the install's single MIOSA account and lets them claim it. No timestamp in the signed payload | `compute/importer.go:35-104`; `compute/webhook.go:203-233` | Tag with the full workspace UUID only; drop prefix matching; import restricted to the install operator; signed timestamp with a 5-minute window; keep the receiver off until MIOSA documents the scheme |
| F-14 | **Medium** | Admin can make themselves owner: upstream `PUT /api/workspaces/:id/members/:userId` lets an admin set any role that exists, including `owner` (only the actual owner's row is protected), and `RequireWorkspace` maps `role_name = owner` to `RoleOwner` | `handlers/workspace.go:354-395`; `services/workspace_service.go:553-567`; `platform/workspace.go:61-62` | Refuse granting a role at or above the caller's; FounderOS derives owner only from `workspaces.owner_id`, never from `role_name` |
| F-15 | **Medium** | Session and reset tokens are stored raw in Postgres; a backup or read-only DB leak plus `SECRET_KEY` yields live sessions. Root `SECURITY.md` claims hashed storage | `handlers/auth_email.go:391-395`; `middleware/redis_auth.go:298, 372`; `auth_password_reset.go:64-71` | Store `SHA-256(token)`; look up by hash; rotate on deploy. Rewrite `SECURITY.md` for FounderOS (SEC-13) |
| F-16 | **Medium** | Password reset links default to `https://app.businessos.dev` when `APP_URL` is unset, so a FounderOS install with email on mails reset tokens pointing at a domain it doesn't own | `handlers/auth_password_reset.go:77-82` | Refuse to send without `APP_URL`; boot check in production |
| F-17 | **Medium** | Client IP trust: gin's `SetTrustedProxies` is never called (gin trusts every proxy by default); the terminal's `getClientIP` takes `X-Forwarded-For` unconditionally; the limiter takes the leftmost XFF entry behind a loopback proxy, which the client controls. Per-IP limits and IP-bound terminal sessions are spoofable | `terminal/websocket.go:104-115`; `middleware/rate_limiter.go:350-375`; no `SetTrustedProxies` in `cmd/` or `internal/` | One trusted-proxy config; take the rightmost untrusted hop; use it everywhere |
| F-18 | **Medium** | Key management: one install-wide `TOKEN_ENCRYPTION_KEY` with no key id and no additional data (a sealed value isn't bound to its workspace); no rotation path. `SECRET_KEY` roots both session cookies and media links | `platform/secrets.go:14-20, 63-99`; `internal/security/encryption.go:38-110`; `storage/service.go:44-49` | Add `key_id` and AAD = `workspace_id/slug/name` now (a migration is cheap before data grows); envelope encryption with KMS before scale (SEC-17); separate keys with ids for cookies and media links |
| F-19 | **Medium** | Content Lab's internal key is one bearer that can act as any workspace (the caller names it) | §1.7 | Per-call tokens: Go signs `{ws, cintel_ws, exp, nonce}` with a key only Go and Content Lab hold, 60 s expiry; the guard trusts the token's workspace, not headers |
| F-20 | **Medium** | Agent egress: `compute_exec` (`write`) and `brain_ingest_url` (`write`) are auto-approvable and send model-chosen data out (a shell with network on a cloud computer; a GET to any public URL, query string included). With untrusted content in context (scraped posts, ingested pages, emails, collaborator notes), an injected agent can exfiltrate workspace data with no human. Approval kinds default to `member` | `compute/tools/tools.go:277-300`; `brain/tools.go:155-170`; `platform/approvals.go:143-144` | SEC-09: an `egress` property on tools; once a run has read untrusted content, every egress tool needs approval regardless of auto-approve; `compute_exec` gets its own never-auto class; spend and send kinds default to `manager` |
| F-21 | **Medium** | Demo workspace guarantee unsupported: fakes are per install (`FOS_FAKES`), upstream routes ignore workspaces, jobs loop over all workspaces | `platform/config.go:136-139` | SEC-10 (§4.12) |
| F-22 | **Medium** | docker-compose publishes Postgres, Redis, OE, API and web on all interfaces with documented default passwords | `docker-compose.yml:19-23, 44-48, 72-73, 114-115, 229-230` | `127.0.0.1:` prefixes on every mapping; no default passwords (fail if unset) |
| F-23 | **Medium** | pgbouncer readiness: a session-level `pg_try_advisory_lock` (lock and unlock may run on different server connections under transaction pooling); pgx caches prepared statements by default (needs pgbouncer 1.21+ with `max_prepared_statements`); pool fixed at 25 per instance | `founderos/connections/run.go:333-342`; `database/postgres.go:29` | `pg_try_advisory_xact_lock` or a lock table; a pooling test in CI (SEC-18) |
| F-24 | **Medium** | Worker tokens never expire; `Disabled` is dead code; install pipes `install.sh` from `curl` into `sh` over whatever scheme the operator configured | §1.4 | 90-day tokens with rotation from the watcher; `https` required for `FOS_WORKER_PUBLIC_URL` when not loopback; signed watcher binary instead of "build from the repo" |
| F-25 | **Medium** | Upstream `/api/computer` and `/api/v1/computer` (when upstream `MIOSA_API_KEY` is set): any user creates billable computers outside the spend gate and approvals, and `DELETE ?id=` deletes any computer on the account. Off unless that key is set; FounderOS reads `FOS_MIOSA_API_KEY` instead (VERIFIED) | `cmd/server/routes_computer.go:9-21`; `handlers/computer.go:200-262` | Unmount (SEC-01) |
| F-26 | **Low** | `services/content-lab/.env` is 0644 and holds the Supabase service-role key, the internal key and two DB URLs | file mode, VERIFIED | `chmod 600`; a gate check that every `.env*` holding a key is 0600 |
| F-27 | **Low** | Media capability in the URL path ends up in access logs and `Referer`; no per-link revocation | §1.9 | Redact `/media/<token>` in logs; `Referrer-Policy: no-referrer` on media; short TTL already holds |
| F-28 | **Low** | Hermes runner passes the prompt as argv (`-q <prompt>`); a prompt starting with `-` could parse as a flag | `desktop/src/main/agents/runner.ts:43-56` | Pass via stdin or after `--` (moot once the upstream bridge goes) |
| F-29 | **Low** | Sign-up answers 409 for an existing email (account enumeration) | `handlers/auth_email.go:175-180` | Same response either way; send a "you already have an account" email |
| F-30 | **Low** | `validateContainerPath` checks `HasPrefix(path, "/workspace")` without a separator (`/workspace-other` passes) | `handlers/filesystem_security.go:47-80` | Compare with a trailing separator |
| F-31 | **Info** | Dead upstream code with risky shapes: `run_command` tool (unwired), OSA deploy, upstream computer routes. Root `SECURITY.md` describes BusinessOS on Cloud Run, not FounderOS | `internal/tools/code_tools.go:21`; root `SECURITY.md` | Delete or unmount; rewrite `SECURITY.md` |

### 3.4 Upstream tenant isolation

**Method.** Upstream tables have no RLS, so isolation is whatever each handler does. I counted sqlc queries whose `WHERE` names none of `user_id`, `workspace_id`, `owner_id`, `team_id`, org or session columns: **393** (heuristic; many are safe because the handler checks ownership first). I then sampled 10 handlers that call such queries.

**Sample results.**
- Safe (pre-check present): `UpdateClient` (`getClientShared`), `ShareContext` (`GetContext` by user), `UpdateArtifact` (`GetArtifact` by user), `UpdatePipelineStage` (`requirePipelineInActiveWorkspace`), `GetCRMDeal` (joins pipeline workspace after a membership check, `crm_pipelines.go:39-52`).
- Unsafe: `ListCompanyContacts`, `LinkContactToCompany`, `UnlinkContactFromCompany`, `ListDealActivities` (F-08), mobile chat history and send (F-07), cloud sync (F-02), terminal `changes` (F-04), OSA deploy (F-11), upstream computer delete (F-25).
- **5 of 10 sampled IDOR-shaped call sites were exploitable.** That rate, over 393 candidates, means a full manual review isn't the right tool: removing routes and adding a suite is.

**`deals`.** M04-B07 is right that `deals` has no `workspace_id`; reads scope through `pipelines.workspace_id`, while writes (`UpdateCRMDeal`, `UpdateCRMDealStage`, `DeleteCRMDeal`) still use `user_id` (`crm.sql:254-279`). Two members of one workspace can read each other's deals and can't edit them; no cross-tenant leak through deals itself (INFERRED). The leaks are in the relation tables around it (F-08).

**Recommendation.** SEC-01 (route firewall) plus SEC-04 (an upstream tenancy suite for every upstream route that survives the firewall). Longer term, move any upstream data FounderOS depends on behind `fos_*` tables with RLS.

---

## 4. Threat model for hosted multi-tenant FounderOS

### 4.1 Assets, actors, boundaries

- **Assets:** workspace knowledge (OE), client and funnel data, footage and renders, provider keys (`fos_workspace_secrets`), OAuth tokens, money (MIOSA credits, LLM spend, Stripe), the ability to send as the business (posts, emails), registered Macs, the Electron app on each user's machine.
- **Actors:** an anonymous internet user; a signed-up user in another workspace (the main tenant-isolation adversary); a low-role member inside a workspace; a compromised worker Mac; a malicious or compromised provider (webhooks, scraped content); prompt-injected content; a compromised dependency; an insider with infra access.
- **Boundaries:** browser or Electron to API (sessions, CSRF); API to Postgres (RLS); API to OE, Content Lab, MIOSA (scoped keys); workers to API (machine tokens); agents to tools (classes, approvals); release pipeline to user machines (signing).

### 4.2 Tenant isolation under load and connection pooling

- **Today's design works with transaction pooling.** `set_config(name, value, true)` is transaction-local, so a pgbouncer server connection handed to the next transaction carries no workspace (VERIFIED in `tx.go`; pgbouncer behaviour from general knowledge).
- **What breaks it:** any session-level state: a plain `SET`, `SET ROLE` without `LOCAL`, session advisory locks (F-23), `LISTEN`, temp tables, and cached prepared statements on older pgbouncer. Add a CI check that forbids them in `internal/founderos`.
- **Fail closed.** Set a role default `app.workspace_id = ''` so the policy's `::uuid` cast errors on a missing setting instead of reading a stale one, and add a per-transaction assertion in `WithWorkspaceTx` (read the setting back in the same round trip and compare).
- **Remove the escape.** Separate login roles (F-06). The FounderOS pool logs in as `fos_app`; it can't `RESET ROLE` to anything with more rights. Upstream gets its own role with grants on its own tables only.
- **Prove it under load.** A tenancy fuzzer (SEC-15): many goroutines over a pool of size 1 to 2, each alternating workspaces A and B with random route calls, asserting every response and every `RETURNING` row belongs to the caller. It catches setting bleed that single-request tests can't.
- **Upstream tables** are the real isolation risk at scale (§3.4). The hosted build mounts only allow-listed upstream routes.

### 4.3 Noisy neighbours

- **Shared today:** one Go process pool (25 connections), one in-memory rate limiter, one job queue, one OE, one Content Lab, one MIOSA account.
- **Per-workspace quotas:** requests per minute by route class, SSE streams per workspace, concurrent agent runs, LLM tokens per minute (on top of monthly budgets), OE ingest bytes per day, storage bytes, MIOSA concurrent machines. Enforce in Redis so every instance shares counters.
- **Database:** `statement_timeout` per role (for example 10 s for `fos_app`, longer for jobs), `idle_in_transaction_session_timeout`, and per-workspace job fairness (round-robin claim, not FIFO).
- The spend lock is per workspace (`pg_advisory_xact_lock(hashtext('fos_spend'), hashtext(ws))`, `platform/spend.go:263`); 32-bit `hashtext` collisions only add rare contention, not a leak.

### 4.4 Rate limiting and abuse

- Move limiters to Redis (F-12); key by user, workspace, IP (from one trusted-proxy config, F-17) and route class (auth, write, spend, stream, webhook).
- **Sign-up abuse:** invite-only until there is a reason to open it; then email verification before any spend or send, a captcha on sign-up, and per-IP sign-up caps.
- **Cost abuse:** budgets and the spend gate exist (§6.12). Add a per-install global circuit breaker on LLM and MIOSA spend per hour.
- **Webhook floods:** cap body size (done for MIOSA), dedup (done), per-provider rate limit.

### 4.5 Account takeover

- **Brute force and stuffing:** F-12 fixes; MFA required for owners and admins; passkeys offered to everyone.
- **Session theft:** hashed tokens at rest (F-15); `__Host-` cookie prefix on the hosted web origin; the desktop app moves to a bearer token in the OS keychain (Electron `safeStorage`) so the hosted web can keep `SameSite=Lax` and the `SameSite=None` exception goes away; bind refresh to the device.
- **Fixation:** F-10.
- **Sensitive actions** (role change, owner transfer, key reveal or replace, billing, export, workspace delete) require a fresh sign-in within 10 minutes plus MFA, and send an email.
- **Recovery:** reset sends to `APP_URL` only (F-16); a new-device sign-in email; "sign out everywhere" exists (`/auth/logout-all`).

### 4.6 Key management and rotation

| Key | Today | At scale |
|---|---|---|
| `TOKEN_ENCRYPTION_KEY` | one env key, no id, no AAD | KMS key encryption key; one data key per workspace, wrapped by KMS; `key_id` and AAD on every row; rotation re-wraps data keys without touching ciphertext; deleting a workspace's data key crypto-erases its secrets |
| `SECRET_KEY` | session cookie HMAC and media-link root | two keys with ids, both in a secrets manager; verify accepts current and previous for one TTL; rotate quarterly |
| OE bootstrap key | env per install; rotation supported by OE (token change revokes the old one) | secrets manager; rotated on any operator change; per-workspace keys rotated by a job, old key revoked after a grace window |
| Content Lab internal key | static env | per-call signed tokens (F-19) |
| Worker tokens | no expiry | 90-day expiry, rotation by the watcher, revocation list |
| Provider keys (per workspace) | sealed in `fos_workspace_secrets` | unchanged storage; verification on save exists (`MarkVerified`); add "last used" and alerts on failure spikes |
| Release signing (Apple Developer ID) | blocked on credentials | hardware-backed, CI-only, never on a laptop |

### 4.7 Secret storage

- **Hosted:** no `.env` files on hosts. Secrets come from a managed secrets store at boot, by workload identity; the process env holds them, and child processes never inherit them (F-11's `os.Environ()` is the anti-pattern).
- **Local:** `.env` files 0600 (F-26 fails today), `safeStorage` for anything the desktop app keeps, and the gitleaks rule set stays on history only, because the working tree holds real keys.

### 4.8 Audit logs

- `fos_activity` is product activity, append-only by grant (`SELECT, INSERT`). It isn't a security log: it doesn't record sign-ins, failed sign-ins, MFA changes, role changes, key reads, exports or admin access.
- **Add `fos_security_events`** (append-only, RLS by workspace plus a platform stream for install-level events): actor, IP (from the trusted-proxy config), user agent, action, target, outcome. Ship it off-box within a minute to write-once storage with a hash chain, keep it 1 year, and let owners export their workspace's slice.
- **Operator access** to a customer workspace (support) goes through a "break glass" path that writes a security event the customer can see.

### 4.9 Backups and restore

- Postgres: continuous WAL archiving with point-in-time restore, encrypted with a key separate from the app's, cross-region copy.
- OE data directory and the media bucket: versioned, with lifecycle rules.
- Content Lab's Supabase Postgres: same as the main database.
- **Restore drills** quarterly into an isolated environment, with measured RPO and RTO.
- **Per-workspace export and delete**: RLS makes a per-workspace logical export possible; deletion must reach OE (workspace delete), Content Lab, storage keys under `<ws>/`, MIOSA resources tagged with the workspace, and backups (crypto-erasure by deleting the workspace data key).

### 4.10 Incident response

- **Kill switches that exist:** module switches (`RequireModule`), per-workspace budgets with hard stop, worker token revocation, OE key revocation.
- **Missing:** "revoke all sessions for a workspace or install", "rotate every provider key for a workspace", "freeze sends and spends install-wide" (one flag the approval executor and spend gate check), "disable sign-up".
- **Runbook** (SEC-13): severity levels, who is paged, first-hour containment steps per scenario (leaked key, tenant leak, compromised worker, malicious dependency, prompt-injection send), customer notice timelines (GDPR's 72 hours, from general knowledge), and a post-incident review template.

### 4.11 Dependency and supply chain

- Gates: govulncheck (fails today), npm audit for **all three** Node packages (Content Lab missing), `mix hex.audit` and `mix deps.audit` for OE, image scanning for anything containerised.
- Pin by digest: Docker base images; GitHub Actions by commit SHA; the glass kit by tag (already, `web/fos-library.json`).
- SBOM per release (CycloneDX), lockfiles enforced (`npm ci`), Renovate with a weekly security batch.
- Upstream merges (BusinessOS, OptimalEngine, CINTEL) are a supply chain too: each merge reruns the route firewall test, so a new upstream route can't appear unreviewed.
- `install.sh` and the watcher: ship a signed, notarised watcher binary instead of "build it from the repo".

### 4.12 The demo workspace's no-side-effects guarantee (§12)

The guarantee must hold even if a module forgets about demo mode, so it belongs at the egress layer, not in each module.

1. **Immutable flag.** `workspaces` gets `is_demo` (or a `fos_workspace_flags` row), set at creation, never changeable through any route.
2. **Per-workspace provider resolver.** Every service client is resolved per scope: `FOS_FAKES` stays as the install-wide test switch, and a demo workspace always gets the fakes, whatever the install has. LLM in demo: decide whether replies come from the stub or a real model with zero-cost budgeting (open question 3).
3. **Fail-closed egress guard.** The `RedactingClient` transport already wraps OE, MIOSA, LLM and CINTEL; add a check that refuses any real network call when the context scope is a demo workspace, and log it as a security event. Everything not wrapped (Stripe, Zernio, Apify, Funnel tools, Drive, email) must go through the same transport.
4. **Upstream routes refuse demo.** `X-Workspace-ID` of a demo workspace on any upstream route returns 404, since upstream can't honour the flag.
5. **Jobs.** Cross-workspace loops skip demo workspaces for real-provider jobs.
6. **Separation** is plain RLS: demo rows live in their own workspace, so "real workspaces never contain demo rows" holds by construction. The seeder writes only under a `JobScope` on the demo workspace.
7. **Proof** (SEC-10): the full Playwright suite runs against a demo workspace with an egress proxy that fails the test on any connection outside loopback, plus a Go test that every registered service client resolves to a fake for a demo scope.

### 4.13 Agents and prompt injection (send and spend classes)

- **The dangerous combination** is private data, untrusted content and an egress path in one run. FounderOS has all three: Brain and Funnel data; scraped posts, ingested URLs, collaborator notes and machine output; and egress through `compute_exec`, `brain_ingest_url`, `lab_add_source`, Studio post (send) and any future email or DM tool.
- **What holds:** send and destroy always need a human; spend needs the gate; approvals store the exact payload.
- **What to add** (SEC-09):
  - **Taint per run:** when a tool result comes from an untrusted source, the run is marked; after that, every egress-capable tool needs approval, even if the workspace auto-approves it.
  - **Egress as a property:** declare which arguments leave the system (URL, command, recipient, body) and show them in full on the approval card.
  - **Destination allow-lists:** per-tool domains and recipients the workspace has approved before.
  - **Role floors:** spend and send kinds default to `manager`, destroy to `admin`; two-person approval for sends over a recipient count or spends over a threshold.
  - **Output hygiene:** run the redaction pass on tool arguments before execution, so a key the model saw can't be sent.
  - **Red-team suite** in CI with the `stub` provider's trigger tokens: injected content tries to call each egress tool; the test asserts an approval is created and nothing runs.

### 4.14 Terminal and IDE sandboxing (§13)

| Option | Isolation | Fits |
|---|---|---|
| Host PTY (today without Docker) | none: the server user's shell | the local operator only, never another account |
| Docker container (upstream `containerMgr`) | kernel shared; Docker socket access is root-equivalent for the server | local dev; not a multi-tenant boundary |
| gVisor or Firecracker microVM | strong | hosted, if FounderOS runs its own compute |
| MIOSA sandbox or computer per workspace | provider-isolated, already integrated (exec relay, `compute_exec`) | **recommended for hosted**: terminal and IDE attach to the workspace's sandbox |
| macOS VM (Virtualization framework) | strong, local | optional "safe local terminal" for Brody |

Recommendation: two modes. **Local operator mode** (the default for the packaged app): host PTY allowed only when the server binds loopback, the caller is the install owner, and the request carries a per-launch secret the Electron main process passes in (not a cookie). **Hosted mode:** no host PTY and no host filesystem at all; terminal, IDE and file APIs proxy to the workspace's MIOSA sandbox under the spend gate.

### 4.15 Electron auto-update and signing

- macOS updates through Squirrel.Mac check that the new build is signed by the same identity, which is why an unsigned build must never auto-update (general knowledge; UNVERIFIED for the exact electron-updater version here).
- Required before distribution: Developer ID signing, hardened runtime, notarisation; the feed URL baked at build time and `https` only (today it's an env var read at run time); staged rollout and a minimum-version kill switch (the code has `versionParts`/minimum logic, `auto-update.ts:54`).
- Electron fuses: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `OnlyLoadAppFromAsar` on, `EnableEmbeddedAsarIntegrityValidation` on.

---

## 5. The security workstream for the next spec

Two gates. **Gate A: before the first outside user** (anyone who isn't Brody, on any install, including a client on a hosted server). **Gate B: before scale** (open sign-up, many workspaces, more than one server).

### 5.1 Gate A: before the first outside user

| ID | Item | Proof (test or artifact) |
|---|---|---|
| **SEC-01** | **Route firewall.** A single allow-list of mounted routes: `/api/v1/fos/**`, `/fos-worker/**`, `/fos-hooks/**`, and the upstream routes `web/` uses (auth, session, csrf, workspaces, members, invites, roles, integrations, notifications, onboarding: the `docs/founderos/openapi/upstream.yaml` set). Everything else isn't mounted, on `/api` or `/api/v1`. Removes F-02, F-03, F-05, F-07, F-08, F-11, F-25 and the OSA and sync groups. The Svelte BusinessOS desktop (§13) gets its routes back only after they pass SEC-04 | `TestMountedRoutesMatchAllowList`: walks gin's route table, fails on any route not in the list and any list entry not mounted; ZAP baseline shows 404 for a probe list of removed paths |
| **SEC-02** | **Exposure.** Bind `127.0.0.1` unless `FOS_HOST` is set; refuse a non-loopback bind without TLS termination configured and `ENVIRONMENT=production`; invite-only sign-up after the first owner; `docker-compose.yml` maps to `127.0.0.1` with no default passwords; one trusted-proxy config (F-17) | test on the listener address; `POST /auth/sign-up/email` 403 without an invite; compose lint |
| **SEC-03** | **Postgres roles.** Migrator owns tables; FounderOS pool logs in as `fos_app` (NOINHERIT, not a member of any owner); upstream logs in as `bos_app` with table grants; `app.workspace_id` defaults to `''`; `fos_app` loses table-wide `SELECT` on `"user"` and `workspace_members` in favour of member-filtered views | catalog test (no superuser, no BYPASSRLS, no membership path to the owner); escape test: `RESET ROLE; SELECT count(*) FROM fos_threads` as the app user returns 0 or errors; tenancy suite green on the new pools |
| **SEC-04** | **Upstream tenancy suite and fixes.** Every upstream route that survives SEC-01 is called as a user of workspace B with A's ids and must 404 or 403; fix F-14 (admin to owner) and F-08 if CRM stays | the suite, discovered from the route table like `TestTenancyCoversRouteTable`, so a new upstream route without a case fails |
| **SEC-05** | **Electron hardening.** Delete the `window.electron` bridge; `sandbox: true`; CSP on `app://` responses and the dev server (`default-src 'self'; connect-src <api> ; frame-src <MIOSA viewer origins>; object-src 'none'`); `will-attach-webview` strips `preload` and forces safe prefs; permission handler deny-by-default; sender checks on every `ipcMain` handler; `openExternal` only `https:` and `mailto:`; deep-link sign-in with `state` and PKCE (F-10); desktop client on a keychain-stored bearer token; Electron fuses; signed and notarised build; update feed baked and `https` | Electron smoke asserts `typeof window.electron === 'undefined'`, the CSP header, and that an IPC call from a webview is refused; an unsolicited `founderos://auth/callback` doesn't change the session; `electronegativity` scan clean; `codesign --verify --deep --strict` and `spctl -a` in the packaging test |
| SEC-06 | **Auth hardening.** Redis-backed limits (per IP, per account, global) with progressive delay; MFA required for owner and admin; hashed session and reset tokens (F-15); `APP_URL` required (F-16); re-auth for sensitive actions; enumeration-safe sign-up (F-29) | unit tests on the limiter across two instances; Playwright MFA flow; DB check that `session.token` holds no raw token |
| SEC-07 | **Terminal, IDE and files sandbox decision built** (§4.14): local operator mode with loopback, owner-only and a per-launch secret; hosted mode proxies to the workspace's MIOSA sandbox; production WebSocket Origin list without the localhost range; no header logging; owner check on `changes` | test: a second account gets 403 on `/terminal/ws` in operator mode; hosted build has no host PTY code path (build tag); log scan for `Cookie` |
| SEC-08 | **Dependency gate covers everything.** `security-scan` adds `services/content-lab` and OE (`mix hex.audit`); bump otel to v1.47.0, gorilla/websocket to the fixed revision, grpc to v1.83.2; Content Lab to Nest 12 or documented allow entries with reasons | `scripts/fos/security-scan` green in the phase gate |
| SEC-09 | **Agent egress controls** (§4.13): taint per run, `egress` arguments on approval cards, `compute_exec` in a never-auto class, role floors for spend and send | red-team suite with stub trigger tokens: injected content causes an approval, never an execution |
| SEC-10 | **Demo workspace guard** (§4.12), before the demo workspace ships | Playwright in demo with the egress-deny proxy; Go test that every service client resolves to a fake for a demo scope |
| SEC-11 | **Secrets hygiene now:** `key_id` and AAD columns on `fos_workspace_secrets` (migration while tables are small); `.env*` mode check; split `SECRET_KEY` into cookie and media keys with ids | gate check on file modes; unit test that a sealed value fails to open under another workspace's AAD |
| SEC-12 | **MIOSA hooks and import** (F-13): full-UUID tags only, signed timestamp window, import for the install operator only; receiver stays off until MIOSA documents the scheme | tests: prefix-only names are dropped; replay outside the window refused; non-operator owner gets 403 on `/compute/import` |
| SEC-13 | **Security docs:** FounderOS `SECURITY.md` (replaces upstream's, which describes Cloud Run and hashed Postgres sessions that don't exist), `docs/security/THREAT-MODEL.md` (this §4, kept current), `docs/security/INCIDENT-RUNBOOK.md`, a disclosure address | docs exist and the phase gate checks they were touched when a SEC item changes |
| SEC-14 | **Outside penetration test** (scope in §5.4) on the production build after SEC-01 to SEC-13; criticals and highs fixed and retested before the first outside user | the tester's report and retest letter in `docs/security/` (not in git if it holds exploit detail) |
| SEC-15 | **Automated gate checks** (§5.3) | each check runs in every phase gate |
| SEC-16 | **Security event log, minimal:** sign-in, failed sign-in, MFA change, role change, key create, replace and delete, approval decisions, exports | test that each event writes one row and fos_app can't update or delete it |

**The five that block the first outside user** are SEC-01, SEC-02, SEC-03, SEC-05 and SEC-07: they close every critical and most highs. The pentest (SEC-14) is the exit check for Gate A and runs after they land, together with SEC-04, SEC-06 and SEC-08 to SEC-16.

### 5.2 Gate B: before scale

| ID | Item | Proof |
|---|---|---|
| SEC-17 | KMS envelope encryption per workspace, rotation job, crypto-erasure on delete (§4.6) | rotation test re-wraps every data key with zero failed reads; delete test proves secrets are unreadable |
| SEC-18 | pgbouncer readiness: no session-level state (F-23), pooling CI job with pgbouncer in transaction mode, per-role timeouts | the tenancy suite and the fuzzer pass through pgbouncer |
| SEC-19 | Noisy-neighbour quotas in Redis (§4.3) | load test: one workspace at its cap doesn't move another's p95 |
| SEC-20 | Backups with point-in-time restore, quarterly restore drill, per-workspace export and delete across Postgres, OE, Content Lab, storage, MIOSA (§4.9) | drill report with measured RPO and RTO; delete test finds no rows or objects for the workspace afterwards |
| SEC-21 | Supply chain: SBOM, pinned actions and images, Renovate, signed releases and provenance (§4.11) | release checklist artifact per version |
| SEC-22 | Content Lab per-call workspace tokens (F-19); OE per-workspace key rotation job | tests: a token for A can't act as B; expired token refused |
| SEC-23 | Worker tokens with expiry and rotation, signed watcher binary, `https` only (F-24) | tests on expiry and rotation; install script refuses `http` for non-loopback |
| SEC-24 | Security event log shipped off-box to write-once storage with a hash chain, 1-year retention, owner export (§4.8) | chain verification job; export test |
| SEC-25 | Incident drills twice a year; on-call rota; status page | drill notes |
| SEC-26 | Continuous testing: a yearly pentest and after any auth or tenancy change; a private bug bounty once there are paying customers | reports on file |

### 5.3 Automated gate checks to add (SEC-15)

| Check | What it catches | Tool |
|---|---|---|
| Route firewall diff | any new upstream route (SEC-01) | Go test |
| Upstream tenancy suite | IDORs like F-02, F-07, F-08 (SEC-04) | Go test, two users, two workspaces |
| Tenancy fuzzer | setting bleed under concurrency and pooling (§4.2) | Go test over a tiny pool, and through pgbouncer in Gate B |
| ZAP baseline | missing headers, exposed paths, cookie flags, reflected input | `zap-baseline.py` against the production build on loopback |
| CSP and Electron check | missing or weakened CSP; `sandbox`, `webviewTag`, IPC sender checks | Playwright Electron smoke plus `electronegativity` |
| semgrep custom rules | `exec.Command` with `os.Environ()`; `c.File`/`os.ReadFile` on a request value; `pool.Query`/`Exec` in `internal/handlers` without a user or workspace argument; `ipcMain.handle` without a `senderFrame` check; `shell.openExternal` without a scheme check; `slog` of `Request.Header`; `Sprintf` building SQL from request values | semgrep in CI (not installed on this Mac today) |
| Listener and exposure | non-loopback bind without production TLS; compose ports without `127.0.0.1:` | Go test plus a YAML lint |
| Secrets file modes | any `.env*` with a key and mode wider than 0600 | shell check in `security-scan` |
| Dependency scans | govulncheck, npm audit in all three packages, `mix hex.audit` | `scripts/fos/security-scan` |
| gitleaks | secrets in history | as today |
| Prompt-injection red team | egress without approval after untrusted content (SEC-09) | Go test with the stub provider |
| Demo egress | any real call from a demo workspace (SEC-10) | Playwright with an egress-deny proxy |

### 5.4 Pre-customer penetration test scope (SEC-14)

- **Targets:** the production build of the Go API (hosted configuration, TLS, behind the real proxy), web/ on its hosted origin, the signed Electron app for macOS, Content Lab and OE as reachable from the API, the Studio watcher and its install path, the Stripe and MIOSA hooks.
- **Accounts given:** two workspaces with owner, admin, manager and member each; one registered worker Mac; seeded data in every module; a demo workspace.
- **In scope:**
  - tenant isolation: every route with cross-workspace ids, `X-Workspace-ID` tampering, invite redeem, SSE resume (`Last-Event-ID`), media links, signed OAuth `done` links;
  - authentication: sign-up, sign-in, reset, Google OAuth, MFA, session fixation (deep links), CSRF, cookie scope;
  - authorization: role escalation inside a workspace, approval decisions by low roles, worker token scope and revocation;
  - agents: prompt injection through every untrusted source into every egress tool, approval card fidelity;
  - Electron: renderer to main escalation, IPC, webviews, deep links, update channel, local files the app writes;
  - SSRF from every URL-taking feature (brain ingest, Content Lab sources, Funnel tools, webhook registration);
  - money: spend gate bypass, idempotency replay, budget races;
  - the demo workspace's no-side-effects guarantee;
  - upload and media handling (content types, Range, path traversal).
- **Out of scope:** MIOSA's, Anthropic's and Stripe's own infrastructure; denial of service beyond rate-limit checks; social engineering.
- **Exit:** no open critical or high; mediums have dated owners.

### 5.5 Security docs to write (SEC-13)

- `SECURITY.md` (FounderOS): supported versions, disclosure address, what's encrypted and how, honest limits.
- `docs/security/THREAT-MODEL.md`: §1 and §4 of this file, owned by the security workstream, reviewed at each phase gate.
- `docs/security/INCIDENT-RUNBOOK.md`: §4.10.
- `docs/security/KEYS.md`: every key, where it lives, who can read it, how to rotate it (§4.6 table).
- `docs/security/DATA-MAP.md`: what data lives in which store, per workspace, and how export and delete reach each one.

---

## 6. Open questions for Brody

1. **Hosting (SPEC Q1).** Gate A assumes a hosted server is how the first outside user arrives. If the first outside user instead runs their own local install, SEC-02 and SEC-05 matter more and SEC-03's hosted parts can wait. Which comes first?
2. **The BusinessOS desktop and Terminal (§13).** Bringing Roberto's Svelte desktop in means bringing back upstream routes SEC-01 removes. Default: it comes back only route by route, each behind SEC-04, with the terminal on the MIOSA sandbox for anyone but you.
3. **LLM in the demo workspace.** Fake replies (zero risk, less convincing on camera) or real model calls with spend recorded against a demo budget but no other egress? Default: stub, with a recorded-conversation library for filming.
4. **MFA for everyone or for owners and admins only?** Default: required for owners and admins, offered to everyone.
5. **Who runs the pentest, and the budget.** Not decided anywhere in the repo.

---

## 7. What this audit didn't cover

- Dynamic testing of any kind; every chain above is from code (VERIFIED in code, not executed).
- The full 393 unscoped upstream queries (§3.4 sampled 10).
- OptimalEngine's own HTTP API beyond its bootstrap and key model; CINTEL's upstream `/api/v1` routes in Content Lab; the Svelte `frontend/`.
- The Stripe hook and the signed OAuth `done` route beyond their registration.
- `SortBy` allow-listing in `background_jobs_service.go:421` (UNVERIFIED).
- macOS-level exposure of `ps` environment for the PTY's sibling processes (UNVERIFIED).
