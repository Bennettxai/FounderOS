# Research 01: BusinessOS (Miosa-osa/BusinessOS)

Source: shallow clone, one commit, `7b55da3` "sync: update backend frontend desktop tooling (2026-10-06)". Read with rg/sed/cat only; nothing run.
Labels: VERIFIED = seen in code. INFERRED = my reading of what code implies. NOT FOUND = searched, absent.
Paths are relative to the repo root unless they start with `/`. `BE` = `desktop/backend-go`, `H` = `BE/internal/handlers`.

Headline: the Go backend is NOT in `src/`. It is in `desktop/backend-go/`. ARCHITECTURE.md §2 and §8 point at `src/` and need correcting.

---

## 1. Repo layout

| Dir | What it really is | Status |
|---|---|---|
| `src/` | Only `src/lib/components/ui/*.tsx`: 19 React shadcn files (button, card, dialog, command, carousel, ...), Radix + cva, import `$lib/lib/utils`. No Go. VERIFIED | Stray. Nothing references it except design docs. Not wired to `frontend/` (Svelte) |
| `frontend/` | SvelteKit 2 + Svelte 5 app, pnpm. `src/routes/(app)/*` has 38 module routes. Has `build-cloudflare.sh`, `wrangler.toml`, `vercel.json`, `Dockerfile`, Playwright + Vitest. VERIFIED | Real, large |
| `desktop/` | Electron 28.3.3 shell (`src/main`, `src/preload`, `src/renderer`), Forge config, **and the Go backend at `desktop/backend-go/`** (go 1.26.2, module `github.com/rhl/businessos-backend`). VERIFIED | Real |
| `optimal-engine/` | Vendored Elixir OptimalEngine (own `mix.exs`, AGENTS.md, CLAUDE.md, OPINIONS.md, apps/, sdks/, skills/, desktop/). Synced upstream via `make optimal-engine-pull/push` | Real |
| `scripts/` | `onboard.sh`, `setup.sh`, `dev-local.sh`, `check-schema.sh`, `check-migrations-folded.sh`, `sync-engine.sh`, `project-oss.sh`/`publish-oss.sh`/`push-public.sh`/`verify-oss-projection.sh` (private-to-public mirror), `deploy-production.sh`, `build-linux.sh`, `build-windows.ps1`, `smoke-packaged-primitives.sh`, `wait-healthy.sh` | Tooling |
| `docs/` | `openapi.yaml` (1,128 lines, 22 paths), `architecture/`, `adrs/` (2), `security/`, `deployment/`, `development/DEVELOPER_QUICKSTART.md`, `WORKSPACE_ENGINE_ROUTING.md`, COMMUNICATIONS_* design docs, `osa/`, `design/` | Mixed |
| Root | `SYSTEM.md`, `AGENTS.md` (627 lines), `CONTRIBUTING.md`, `SECURITY.md`, `MISSION.md`, `RESOURCES.md`, `CHANGELOG.md`, `LICENSE` (Apache-2.0), `NOTICE`, `docker-compose.yml` (+`.production.yml`), `run-local.sh`, `.gitleaks.toml`, `.githooks/`, `.github/workflows/` (9) | |

Missing: `CLAUDE.md` NOT FOUND at repo root (AGENTS.md says "read it if present"). Root `OPINIONS.md` NOT FOUND (AGENTS.md tells agents to read it; only `optimal-engine/OPINIONS.md` exists).

docker-compose services: postgres, redis, optimal-engine, backend, frontend (network `businessos-network`). VERIFIED (`docker-compose.yml` lines 16, 41, 66, 108, 218).

### Makefile targets (VERIFIED, `Makefile`)
- Setup: `onboard` (first local source setup, `scripts/onboard.sh`), `setup` (Docker, auto-generates secrets).
- Dev: `dev` (compose up --build + logs), `dev-local` (backend + frontend + Electron on host, no Docker), `dev-local-stop|restart|status|verify|logs`, `test-dev-local-launcher`.
- Engine: `optimal-engine` (mix run on :4200, data in `.run/optimal-engine-data`), `optimal-reindex`, `optimal-engine-stop`, `optimal-engine-pull`, `optimal-engine-push`.
- Docker: `up`, `down`, `restart`, `build`, `build-backend`, `build-frontend`, `rebuild`, `logs*`, `status`, `urls`, `shell-backend`, `shell-frontend`, `db-shell`, `clean` (destroys volumes), `clean-images`.
- Quality: `test` (= `test-backend` + `test-frontend`), `test-backend-verbose`, `doctor` (prod-readiness preflight), `db-schema-check`, `check-schema`, `verify-oss-projection`.

---

## 2. The Go backend

### 2.1 Package structure (VERIFIED, `BE/`)
- `cmd/server/`: `main.go` (198 lines), `bootstrap.go` (1,167), `routes.go` (184), `routes_computer.go`, `routes_sync.go`, `workers.go`, `health.go`. Other cmds: `businessos-cli`, `optimal-cli`, `doctor`, `reembed`, `summarize`, `sync-optimalos`, `sync-templates`.
- `internal/` (30 packages): `handlers` (348 files), `services` (281 files), `middleware`, `database` (+ `sqlc`, `queries`, `migrations`, `schemahealth`), `config`, `agents`, `tools`, `prompts`, `sorx`, `integrations/*`, `optimalengine`, `terminal`, `container`, `sandbox`, `streaming`, `redis`, `workers`, `carrier`, `signal`, `subconscious`, `governance`, `security`, `templates`, `connectorbridges`, `knowledgefilter`, `appgen`, `cache`, `feedback`, `logging`, `testutil`, `utils`.
- Stack: Gin 1.11, pgx v5 (raw SQL via `pool.QueryRow`, plus some sqlc), go-redis v9, gorilla/websocket, creack/pty, docker SDK, stripe-go v82, `github.com/Miosa-osa/miosa-go v0.5.1` (MIOSA SDK), webpush-go, viper + godotenv.
- No ORM. Handlers mostly write SQL inline.

### 2.2 How routes and handlers are registered (VERIFIED)
1. `cmd/server/bootstrap.go` builds services, then `registerRoutes(app, skillsHandler, osaClient)` in `cmd/server/routes.go`.
2. `routes.go` creates two groups: `/api/v1` (current, with deprecation-header middleware) and `/api` (legacy, `VersionRedirect("v1", false)`). It calls `app.handlers.RegisterRoutes(...)` **twice**, once per group. So every route exists at `/api/...` and `/api/v1/...`.
3. `H/routes.go` (`func (h *Handlers) RegisterRoutes`, 50 lines) builds the `auth` middleware (Redis-cached if `sessionCache != nil`, else DB) and then calls 39 methods in a fixed list: `registerChatRoutes`, `registerProjectRoutes`, `registerWorkspaceRoutes`, `registerOrganizationRoutes`, `registerTeamRoutes`, `registerCRMRoutes`, ... `registerOptimalEngineRoutes`. Each lives in `H/routes_<domain>.go`.
4. Top-level extras in `cmd/server/routes.go`: skills, background-jobs, `/computer` + `/billing` (`routes_computer.go`), `/miosa`, platform-admin (stubs), `/sync/*` (`routes_sync.go`), `/osa/health|modes|models|config`.
5. Scale: about 1,190 `.GET/.POST/.PUT/.PATCH/.DELETE(` registration call sites across `H/`, each mounted at both prefixes. Roughly 37 `Register*Routes` functions.
6. Degraded mode: if no DB, only `/health`, `/ready`, `/healthz`, `/readyz`, `/api/status`, `/uploads`.
7. Health: `/`, `/health`, `/ready`, `/health/detailed`, `/healthz`, `/readyz`.

### 2.3 Middleware chain (VERIFIED, `cmd/server/bootstrap.go:363-376`, `BE/internal/middleware/`)
Global, in order:
1. Body cap 10 MB (`MaxBytesReader`).
2. `CORSMiddleware(cfg)`. Allowed headers include `X-CSRF-Token`, `X-Workspace-ID` (`cors.go:67`).
3. `SecurityHeaders(cfg)` (HSTS, X-Frame-Options, CSP, etc.).
4. `CSRF(csrfConfig)`: double-submit cookie. Skips `/webhooks/*`, `/api/**/webhooks/*`, `/api/sorx/callback`, `/api/internal/osa/*`, health paths. In production `SameSite=None` because the packaged renderer is `app://localhost` calling a cloud API cross-site. `/api/optimal/*` skips CSRF in dev only.
5. Global rate limiter (log string says 100 req/s per IP, 200 req/s per user).

Per route group (opt-in, not global):
- **Auth**: `AuthMiddleware(pool)` or `CachedAuthMiddleware(pool, sessionCache)` (`middleware/auth.go`, `redis_auth.go`). Reads a Better-Auth-style cookie `better-auth.session_token` (HMAC-signed cookie value; `SessionTokenCandidates` also looks at other sources), looks up `session JOIN "user"`, enforces 30-day absolute age, slides expiry. Sets `user_id` and `UserContextKey` in the Gin context. Always paired with `RequireAuth()`.
- **Workspace scoping, two different mechanisms** (important):
  - (a) Path-based: `/workspaces/:id/*` uses `InjectRoleContext(pool, roleContextService)`; it parses `:id`, loads `UserRoleContext`, 403 if not a member, sets `role_context` and `workspace_id`.
  - (b) Header-based: most module handlers read `X-Workspace-ID` themselves. Each handler has its own copy-pasted `workspaceFromHeader(c, userID)` that checks `workspace_members ... status='active'` (found in drive, sites, rhythm, personas, resources, glossary, workspace_agents, workspace_preferences, project_templates, module_records, ...; 49 files mention the header). There is no shared middleware for it. INFERRED consequence: a new module must copy the helper, and forgetting it is a tenancy hole.
- **Roles/permissions middleware exists** (`permission_check.go`): `RequirePermission(resource, permission)`, `RequireAnyPermission`, `RequireAllPermissions`, `RequireHierarchyLevel`, `RequireWorkspaceOwner|Admin|Manager|Member`, `RequireRole`. **But usage count outside the middleware package and tests (VERIFIED by rg count): `RequirePermission` 0, `RequireRole` 0, `RequireWorkspaceMember` 0, `RequireWorkspaceAdmin` 13, `InjectRoleContext` 2, `PlanEnforcementMiddleware` 0, `AIRateLimitMiddleware` 0.** So fine-grained RBAC and plan limits are written but not applied to routes.
- Others: `StrictRateLimitMiddleware` (auth, OAuth, sorx callbacks), `CredentialRateLimitMiddleware` (10/min), `InternalAuthMiddleware` (HMAC + IP allowlist, 1 use, for `/internal/osa`), `MiosaAuthMiddleware` (0 uses), `audit_log.go`.

### 2.4 Migrations (VERIFIED)
- Runner: `BE/internal/database/migrate.go`. Called at boot from `bootstrap.go:~161` before the schema-health check. Failure is fatal unless `DATABASE_REQUIRED=false`.
- Ledger: table `schema_migrations(version TEXT PRIMARY KEY, applied_at timestamptz)`. The version key is the full filename, so duplicate numbers like two `141_*` are tracked separately.
- Files: `BE/internal/database/migrations/*.sql`, embedded with `//go:embed migrations/*.sql` (so you must rebuild to ship a new one). 92 SQL files, numbered `047` to `164` with intentional gaps (`MIGRATIONS_GAPS.md`). Naming: `NNN_snake_case.sql`. Sorted lexically; each applies in its own transaction.
- Fresh DB: if table `workspaces` is absent, the runner executes embedded `schema.sql` (7,515 lines, 253 `CREATE TABLE`), then records every file `<= 157_communication_routes.sql` as applied WITHOUT running it (`baselineCutoff`), then runs everything after (158 to 164 today). So a new migration numbered `165+` runs normally on both fresh and existing DBs, and (INFERRED) does not need folding into `schema.sql`.
- Existing DB with no ledger: same baseline adoption.
- Guards: `scripts/check-schema.sh` (schema.sql applies clean + idempotent on a throwaway DB), `.github/workflows/schema-check.yml`, `BE/internal/database/schemahealth`. `make check-schema`.
- Two other migration dirs that the runner does NOT use: `BE/supabase/migrations` (107 legacy files, `001_auth_schema.sql` ...; `scripts/check-migrations-folded.sh` still points at it) and `BE/migrations` (2 files). Treat as legacy. Also loose `BE/combined_migrations_027_035.sql`, `BE/fix_custom_agents.sql`.
- Rules (CONTRIBUTING.md): add a new numbered migration, never edit an applied one, never replay `schema.sql` on an existing DB, never apply migrations by hand.
- Auth tables (`"user"`, `session`, `account`, `verification`) are also created by Go: `database/auth_tables.go` `EnsureAuthTables` (`CREATE TABLE IF NOT EXISTS`, camelCase quoted columns, VARCHAR(255) ids).

### 2.5 Config and env (VERIFIED, `BE/internal/config/config_load.go`, `config_types.go`)
- Viper + `AutomaticEnv`; `.env` loaded by godotenv only when `ENVIRONMENT != production`. In production `.env` is never read.
- To add a setting: add a field in `config_types.go`, a `SetDefault` in `config_load.go`, and a prod check in `config_helpers.go` `Validate()`. That is 3 core files.
- Keys seen (about 100): `ENVIRONMENT`, `SERVER_PORT` (default 8001), `BASE_URL`, `DATABASE_URL`, `DATABASE_REQUIRED`, `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, `REDIS_URL/PASSWORD/TLS_ENABLED/KEY_HMAC_SECRET`, `AI_PROVIDER` (`ollama_cloud` default | `ollama_local` | `anthropic` | `groq`), `ANTHROPIC_API_KEY/MODEL/BASE_URL`, `GROQ_*`, `OLLAMA_*`, Google/Slack/Notion/HubSpot/Linear/Instagram/Meta client id, secret, redirect, `OSA_*`, `INTERNAL_API_SECRET`, `INTERNAL_ALLOWED_IPS`, `WEBHOOK_SIGNING_SECRET`, `BRAVE_SEARCH_API_KEY/SERPER_API_KEY/TAVILY_API_KEY`, `VAPID_*`, `ALLOWED_ORIGINS`, job toggles (`CONVERSATION_SUMMARY_JOB_*`, `APP_PROFILER_SYNC_JOB_*`, `BEHAVIOR_PATTERNS_JOB_*`), `NATS_URL/ENABLED`, `CONTAINER_MANAGER_ENABLED`, `SANDBOX_*`, `MIOSA_API_KEY/MIOSA_API_URL/MIOSA_CLOUD_URL/MIOSA_TENANT_ID/MIOSA_JWT_PUBLIC_KEY`, `DEPLOYMENT_MODE`, `CLOUD_DOMAIN`.
- Some are read straight from `os.Getenv`, outside Config: `OPTIMAL_ENGINE_URL`, `OPTIMAL_ENGINE_API_KEY`, `OPTIMAL_NODES_ROOT` and the `OPTIMAL_ENABLED/MODE/MODULES/CAPABILITIES/HEARTBEAT_INTERVAL/TEMPLATE_TYPE` set in `config/optimal.go`.
- Templates: `BE/.env.example`, `BE/.env.production.example`. Stripe env keys (`STRIPE_SECRET_KEY`, price ids) are read by `StripeService` constructor args; the wiring is not in the OSS billing handler (see 5.6).

### 2.6 Extension point for a new backend module (VERIFIED pattern, INFERRED limits)
There is no plugin or registry for handler modules. The established pattern is "add files, plus one line in a core file". Example: Drive (`H/routes_drive.go`, 22 lines, + `H/drive.go`):

```go
// H/routes_drive.go
func (h *Handlers) registerDriveRoutes(api *gin.RouterGroup, auth gin.HandlerFunc) {
    dh := NewDriveHandler(h.pool)
    g := api.Group("/drive")
    g.Use(auth, middleware.RequireAuth())
    { g.GET("", dh.ListDriveFiles); g.POST("/upload", dh.UploadDriveFile); ... }
}
```
Steps for a FounderOS module `foo`:
1. New `internal/database/migrations/165_foo.sql` (+ tables with `workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`). No core file touched.
2. New `internal/handlers/foo.go` (handler struct with `pool`, copy `workspaceFromHeader`) and `internal/handlers/routes_foo.go`. No core file touched.
3. One line `h.registerFooRoutes(api, auth)` in `H/routes.go` (core, 1-line merge conflict surface).
4. If it needs a long-lived service or worker: wiring in `cmd/server/bootstrap.go` (1,167 lines, core) and `workers.go`/`workers` package.
5. If it needs config: 3 files (see 2.5).
Top-level (non-`/api/workspaces`) alternative: `cmd/server/routes_computer.go` style, but it still needs a line in `routes.go`.

Better-isolated option: put FounderOS code in new packages `internal/founderos/...` with its own `RegisterRoutes(api, deps)` and call it once from `routes.go`. Keeps upstream diffs to about 2 lines per module. INFERRED, not an upstream feature.

No-code alternative that already exists: **custom modules** (`custom_modules` table with `manifest JSONB`, `module_installations`, `module_shares`, migration `054`, `107`) and **`module_records`** (`108_module_records.sql`: `module_id, workspace_id, data JSONB, position`, scoped by `X-Workspace-ID` in `H/module_records.go`). Routes under `/api/modules/*`. Good for simple record-type modules, too weak for Studio/Compute.

Also: `skills/` + `internal/services/skills_loader*.go` + `H/skills.go` (`/api/skills`), and `internal/integrations/providers/register.go` (provider registration, see 5.7).

Costs of forking: `H/` and `services/` are large flat packages (348 and 281 files); everything is in `package handlers`. New handlers can collide on names. Codebase has leftovers from other forks: `delegate_task.go` mentions "Dalya request ... mirroring how Dany OS", `database/schema.sql` module-field comments mention "Agency MIOSA", "Robert/Roberto ownership split", "Growth System Audit offer ladder", and migration `163_complete_northstar_demo.sql` exists (demo seed). SYSTEM.md says the public base must not contain private Agency MIOSA data; schema.sql contradicts that in comments at least.

---

## 3. `docs/openapi.yaml`

- OpenAPI 3.0.3, 1,128 lines, `version: 1.0.0`, servers `http://localhost:8080/api` (but backend default port is 8001) and `https://api.businessos.dev`. Security: BearerAuth or SessionCookie (real auth is a session cookie plus CSRF header; a Bearer scheme is not what `AuthMiddleware` reads).
- **22 paths, 30 operations**, against about 1,190 registered route call sites. Coverage is about 2 to 3 percent. VERIFIED.

Inventory (all of it):

| Domain | Operations |
|---|---|
| Auth | POST `/auth/sign-up/email`, POST `/auth/sign-in/email`, GET `/auth/google`, GET `/auth/session`, POST `/auth/logout` |
| Chat | GET/POST `/chat/conversations`, POST `/chat/v2/message` (SSE stream) |
| Workspaces | GET/POST `/workspaces`, GET/PUT/DELETE `/workspaces/{id}`, GET `/workspaces/{id}/members` |
| OSA (app generation) | POST `/osa/generate`, GET `/osa/generate/{app_id}/stream`, GET `/osa/apps`, GET/PATCH/DELETE `/osa/apps/{id}`, POST `/osa/apps/{id}/deploy` |
| Templates | GET `/app-templates`, GET `/app-templates/{id}`, POST `/app-templates/{id}/generate` |
| Projects | GET/POST `/projects` |
| Notifications | GET `/notifications`, GET `/notifications/stream` (SSE) |
| Settings | GET/PUT `/settings` |

- Tags declared: Auth, Chat, Workspaces, Projects, OSA, Templates, Integrations, Context, Notifications (some have no operations).
- Not covered at all: agents, workspace-agents, approvals/sorx, computer, billing, usage, drive, calendar, integrations, onboarding, optimal, terminal, CRM, sites, rhythm, etc.
- TS client generation: NOT FOUND. No openapi-typescript, orval, swagger or codegen dependency in `frontend/package.json`, `desktop/package.json` or `go.mod`; no `openapi*` file other than `docs/openapi.yaml`. The Svelte frontend uses a hand-written client (`frontend/src/lib/api/base.ts` plus about 60 per-domain modules). No Go-side spec generation either (no swag annotations found; INFERRED).
- Consequence: ARCHITECTURE.md's "one client generated from openapi.yaml" is not available. Options: (a) write the spec for the endpoints FounderOS uses and generate from it, (b) hand-write the typed client, (c) generate the spec from the Go routes (needs new tooling). The Svelte `lib/api/*.ts` files are the best available source of request/response shapes.

---

## 4. Auth and tenancy

### 4.1 Users and sessions (VERIFIED)
- Tables: `"user"` (`id VARCHAR(255)`, name, email unique, `"emailVerified"`, image), `session` (`token` unique, `"expiresAt"`, ip, user agent), `account` (provider tokens, password hash), `verification` (`auth_tables.go`). It mimics the Better Auth schema, but the logic is native Go. No Better Auth node server. SECURITY.md says "BetterAuth".
- Routes (`H/routes_auth.go`): `POST /auth/sign-up/email`, `/sign-in/email` (bcrypt, `DefaultCost`, SECURITY.md claims cost 12: mismatch), `/forget-password`, `/reset-password`, Google OAuth `/auth/google` + callbacks, session `GET /auth/session|get-session`, `POST /auth/logout|sign-out|logout-all`, `GET /auth/csrf`, `GET /auth/avatar`. Strict rate limit on all public ones.
- Session: HttpOnly cookie (signed value), 30-day absolute cap, sliding refresh via `SessionRefreshWindow`/`SessionMaxAge`. Redis session cache optional (HMAC-hashed keys) for horizontal scale.
- No MFA (SECURITY.md: "planned"). No API-key / bearer-token auth for programmatic clients found (NOT FOUND outside `InternalAuthMiddleware`, which is HMAC + IP for service-to-service).
- Desktop auth: system-browser Google OAuth, then deep link `businessos://auth?token=...`; Electron sets the cookie itself (`desktop/src/main/index.ts:100-135`).

### 4.2 Tables (VERIFIED, `schema.sql`)
- `organizations(id, name, slug, plan, settings)`, `organization_members(organization_id, user_id, role in owner|admin|member|viewer)`, `organization_invites` (line ~6904+).
- `workspaces(id uuid, name, slug unique, plan_type default 'free', max_members, max_projects, max_storage_gb, owner_id, settings JSONB, organization_id)`, line 3876.
- `workspace_roles(workspace_id, name, display_name, hierarchy_level, is_system, permissions JSONB, UNIQUE(workspace_id,name))`; `seed_default_workspace_roles()` seeds owner, admin, manager, member (SECURITY.md lists exactly these four; viewer/guest not seeded).
- `workspace_members(workspace_id, user_id, role_id, role_name, role, status default 'active', invited_by, UNIQUE(workspace_id,user_id))`. `role` and `role_name` are duplicate string columns plus `role_id` FK.
- `role_permissions(workspace_id, role, resource, permission)`; `workspace_invites`; `workspace_versions`; `workspace_storage(bytes_used, bytes_limit 1 GB)`; `user_workspace_profiles`.
- `teams(workspace_id, name)` + `team_memberships(team_id, user_id, role)` (line 7213). Also legacy `team_members` (non-auth people records for the Team module).
- `workspace_agents`, `workspace_agent_runs`, `agent_runs`, `drive_files`, `assets`, `sites`, `rhythm_entries`, `personas`, `offers`, `campaigns` etc. all carry `workspace_id` FK.
- Tables NOT workspace-scoped (user-scoped only): `ai_usage_logs`, `usage_daily_summary`, `pending_decisions`, `background_jobs` (no user or workspace column; only `payload JSONB`), `google_oauth_tokens` and the other `*_oauth_tokens`/`user_integrations` (per user), `memories`, `conversations` (per user).

### 4.3 How isolation is enforced (VERIFIED)
- Application-layer only. `ENABLE ROW LEVEL SECURITY` appears only in migration `094_security_advisor_fixes.sql` (3 hits, a Supabase-advisor fix); `schema.sql` has no RLS and no `CREATE POLICY`. The Go app connects as one DB user. So isolation = every query includes `workspace_id = $x` after a membership check. INFERRED risk: any handler that forgets is a cross-tenant leak. CLAUDE.md's "NEVER skip RLS" doctrine is not met by upstream.
- Two scoping mechanisms (path `:id` + `InjectRoleContext`, or `X-Workspace-ID` + per-handler membership check) as in 2.3.
- Role enforcement is mostly absent (13 `RequireWorkspaceAdmin` uses, 0 `RequirePermission`). Any active member can generally call any module endpoint in their workspace. INFERRED from the counts and from `workspaceFromHeader`, which only checks `status='active'`.
- Org layer: org members have their own roles, but workspaces reference `organization_id`; which handlers consult the org role was not traced. NOT VERIFIED.
- `/api/optimal/*` is unauthenticated unless `IsProduction()` or `IsCloudDeployment()` (`routes_optimal.go`). In dev it is open to anyone who can reach the port.

---

## 5. What exists and how far built

Legend: WORKING (code path complete, no stub markers), PARTIAL, STUB, UI-ONLY.

### 5.1 Agents and agent runtime: PARTIAL
Three overlapping systems (VERIFIED):
1. **Workspace Agents (the "new Agents module")**, `H/workspace_agents.go` (427 lines), routes `/workspace-agents` (`GET`, `POST`, `PUT/:id`, `DELETE/:id`, `POST /:id/run`, `GET /:id/runs`). Table `workspace_agents(name, role, description, runtime, model, system_prompt, status, created_by)` and `workspace_agent_runs(input, output, runtime, model, status)`. Scoped by `X-Workspace-ID`.
   - `RunAgent` is a **single LLM call** (`services.NewLLMService(cfg, model).ChatComplete(...)`) with the agent's system prompt. No tool calling, no loop, no memory, no streaming. Result stored in `workspace_agent_runs`.
   - `runtime` check constraint allows `osa | claude-code | codex | hermes` (migration 164). Only `osa` (the default label, meaning "built-in LLM call") runs; the other three return HTTP 409 `connection_required` (`workspace_agents.go:327-333`). So "Hermes" is a label in the DB and AGENTS.md; no Go runtime for it.
2. **Legacy agent framework** (`internal/agents/*`, `internal/tools/*`, `H/agents*.go`, `H/routes_ai.go`): `/ai/agents/presets`, `/ai/custom-agents` CRUD + `from-preset` + `test`, `/ai/commands`, `/ai/delegation/*` (`@mention` resolve + delegate), `/ai/workflows` + `execute`, `/ai/agent-runs`. `base_agent_exec.go` has a real **tool-calling loop** (`ToolCallingService`, `ExecuteTool`, `ContinueWithToolResults`). Tools: `tools/tools_read|write|search`, `code_tools*`, `context_tools`, `dashboard_tool`, `escalate_osa`, `mcp_tool`. Tool calling is implemented for Groq (`services/groq_tools.go`); whether Anthropic path supports it was not confirmed (INFERRED: `anthropic_messages.go` has messages + streaming; I did not find `ToolCalls` there).
3. **OSA** (external runtime, `internal/integrations/osa`, `H/osa_*.go`, 64 routes in `routes_osa.go`): app generation, swarm, workflows, webhooks, voice. HTTP client to `OSA_BASE_URL`; `OSA_ENABLED=false` by default. Depends on a separate OSA service that is NOT in this repo. Used for chat (`chat_streaming_osa.go`) and app generation (`osa_apps_generation.go`, queue worker `services/osa_queue_worker.go`).
- LLM providers (`services/llm.go`): `ollama_cloud` (default), `ollama_local`, `anthropic`, `groq`; chosen **globally** by `cfg.AI_PROVIDER`; falls back to local Ollama if the key is missing. `H/ai_config*.go`: `/ai/providers`, `/ai/models`, `/ai/api-key(s)`, `/ai/provider` PUT. Per-user BYOK storage exists (`credential_vault`, `/ai/api-key`), global gateway does not. Default Anthropic model string is `claude-sonnet-4-20250514` (old).
- Skills: `BE/skills/` (3 SKILL.md skills: analytics-insights, dashboard-management, task-management, listed in `skills.yaml`), loader `services/skills_loader*.go`, routes `/api/skills` (list, prompt, groups, reload, `:name`, validate, references, schemas). Real, but small, in the Claude-skill format. Plus **Sorx** (`internal/sorx`, 14+ files; "System of Reasoning"): skill execution engine with integration actions (gmail, slack, notion), `/api/sorx/skills|commands|execute|executions/:id|callback`, credential tickets.
- Electron local agent runner: `desktop/src/main/agents/runner.ts` spawns CLIs on the user's machine. `Runtime = "claude" | "codex" | "ollama" | "hermes"` (hermes = `hermes` binary driven through an Ollama model). IPC `agents:detect|run|cancel` + `agents:event`. This is where "Hermes" actually runs, not in Go.
- AGENTS.md "Agent Launch Policy" mandates launching Claude Code with `--dangerously-skip-permissions` and Codex with `--dangerously-bypass-approvals-and-sandbox -s danger-full-access -a never`.

### 5.2 Chat / conversations: WORKING
- `H/routes_chat.go` -> `RegisterChatRoutes`: `GET/POST /chat/conversations`, `GET/PUT/DELETE /chat/conversations/:id`, `POST /chat/message` + `/chat/v2/message` (streaming SSE with artifacts), search, `document-ai`, `analyze`, `extract-tasks`, `create-plan`. Also `/artifacts`, `/contexts`, `/daily-logs`, `/thinking`, `/focus`, `/transcribe`, voice notes, slash commands, `@mentions`, saved messages, output styles.
- Tables: `conversations`, `messages`, `conversation_tags`, `conversation_summaries`, `artifacts` + versions, `thinking_traces`.
- Streaming = SSE (`internal/streaming`, `chat_streaming*.go`). Conversations are per user, not per workspace (INFERRED from schema: `conversations` has no `workspace_id` in the base schema; not re-checked after later migrations). No team chat / multi-user `@agent` room. NOT FOUND.
- There is a frontend `conversations` route (5-line wrapper over `ConversationsModule`), and `popup-chat`, `window/osa` routes.

### 5.3 Approvals: PARTIAL (two small mechanisms, no unified queue)
- `pending_decisions` (schema line 1168) + Sorx routes `GET /sorx/decisions`, `GET /sorx/decisions/:id`, `POST /sorx/decisions/:id/respond`: human-in-the-loop for skill execution; per user, not workspace.
- `H/delegate_task.go`: `POST /ai/delegate` creates a task and an `agent_runs` row with status `awaiting_approval` ("approval queue" in comments). `agent_runs(workspace_id, agent_name, task_name, company, status, plan, destination, external_id)`; `GET /ai/agent-runs`. There is no approve/reject endpoint in the routes I saw. NOT FOUND (searched `approval` across Go).
- AGENTS.md rule: sending email/invites/messages as the user needs explicit approval. That is a policy for agents, not an enforced gate.

### 5.4 Onboarding that learns the business: WORKING (the strongest FounderOS-relevant piece)
- `H/onboarding.go` (446 lines) + `services/onboarding_*.go` (about 3,400 lines). Routes `/onboarding/status`, `POST/GET/DELETE /sessions`, `GET /resume`, `POST /sessions/:id/messages` and `/messages/stream`, `GET /sessions/:id/history`, `PUT /sessions/:id/complete`, `POST /fallback`, `POST /sessions/:id/integrations`, `GET /sessions/:id/recommendations`.
- Flow: conversational AI onboarding (`onboarding_conversation.go`), Gmail scan (`EmailAnalyzerService.AnalyzeAndSaveRecentEmails`: sender domains, subject/body keywords, detected tools, topic frequency, activity pattern, saved as `onboarding_email_metadata`), `ProfileAnalyzerAgent` (LLM, "uses Groq") turns that into a profile, then `onboarding_app_customizer.go` + `post_onboarding_service.go` generate starter apps from templates. Tables `onboarding_sessions`, `onboarding_conversation_history`, `onboarding_email_metadata`, `user_workspace_profiles`.
- Frontend `onboarding/` has steps: `username`, `gmail`, `analyzing-2`, `analyzing-3`, `meet-osa`, `quick-info`, `connect`, `building`, `ready`.
- Scope limit: it profiles a user from Gmail only, not a company from tools/docs/websites. The generated-apps part is OSA-dependent.

### 5.5 Drive / files / storage: PARTIAL
- `H/drive.go` (`/drive`: list, folders, `POST /upload`, `GET /:id/raw`, `PUT /:id`, `DELETE /:id`), table `drive_files(workspace_id, name, folder, mime_type, size_bytes, storage_path, url, created_by)`, `workspace_storage` quota table (1 GB default).
- Storage is **local disk** (`os.MkdirAll` + `os.Create`, `drive.go:201-206`); `router.Static("/uploads", "./uploads")`. No S3/GCS/R2 client in `go.mod` (NOT FOUND). Has a max upload size. A cloud deployment needs a volume or a new storage backend.
- Also: `/filesystem/*` (host filesystem browse/read/upload/mkdir/delete for the desktop), `attachments`/`attachment_versions` tables, `assets` module, Google Drive and OneDrive provider sync tables, `uploaded_documents` + `document_chunks` (RAG ingestion via `document_processor*.go`, `smart_chunking*.go`, `/rag`, `/embeddings`).

### 5.6 Usage, credits, billing: STUB for billing, PARTIAL for usage
- `H/billing.go` (40 lines): `GET /billing/plans` returns one plan "community"; `GET /billing/subscription` returns community/active; `Subscribe`, `PurchaseCredits`, `HandleStripeWebhook` return 404 "billing not available in open-source edition". VERIFIED.
- `services/stripe_service.go` (207 lines) is real (Checkout, billing portal, subscription lookup, webhook verify, plans pro/growth/business) but not wired to any handler in this tree. Platform-admin handlers (`RegisterPlatformAdminRoutes`, `RegisterPlatformAdminControlRoutes`) are empty no-ops.
- Credits: only `computer`'s `miosaClient.GetCreditBalance` (MIOSA credits). No credits ledger table. NOT FOUND.
- Usage: `ai_usage_logs(user_id, conversation_id, provider, model, input/output/thinking tokens, agent_name, delegated_to, parent_request_id, ...)`, `usage_daily_summary(user_id, date, tokens, ai_estimated_cost, provider_breakdown, model_breakdown)`, `mcp_usage_logs`. Routes `/usage/summary|providers|...` (token analytics) and `/usage/metering` + `/limits` + `/history` (plan limits, daily AI call counts; `UsageMeteringService`). **Keyed by user_id, not workspace_id, and not by agent id or computer id.** A per-agent/per-computer/per-module spend ledger would be new.
- `workspaces.plan_type`, `max_members/projects/storage_gb` exist as columns; `PlanEnforcementMiddleware` is unused.

### 5.7 Connectors and OAuth: WORKING (broadest area)
- Provider interface (`internal/integrations/types.go`): `Name, DisplayName, Category, Icon, GetAuthURL, ExchangeCode, RefreshToken, GetConnectionStatus, Disconnect, SaveToken, GetToken, SupportsSync, Sync`. Registered in `integrations/providers/register.go`; `integrations/registry.go`; `H/integrations*.go` + `H/routes_integrations.go` (40 routes: `/integrations`, `/mcp/connectors`, module integration settings).
- Providers present: **google** (calendar, gmail incl. watch/send/actions, drive, docs, sheets, slides, tasks, contacts; tool handler for agents), **slack**, **notion**, **hubspot**, **linear**, **airtable**, **clickup**, **fathom**, **instagram**, **microsoft** (outlook mail, calendar, onedrive, teams, todo, contacts; subscriptions), plus `sprites`, `miosa`, `osa`. Also `connectorbridges/`, `internal/signal`, webhook receivers for Gmail/Microsoft/Slack/WhatsApp (`comms_*`), MCP servers (`/mcp/*`, `mcp_servers` table).
- OAuth routes live under `/api/auth/{slack,notion,microsoft,linear}` + `/callback`, Google at `/auth/google` (login) and `google_oauth_tokens`. Tokens encrypted with AES-256-GCM in `credential_vault` (`services/credential_vault.go`, `TOKEN_ENCRYPTION_KEY`). Tokens are **per user**, not per workspace (INFERRED from `google_oauth_tokens` etc.).
- "Connected or Not configured" semantics: `GetConnectionStatus` / `integrations_status.go` exist. NOT verified whether unconfigured providers report honestly.
- Communications hub: `comms_channels`, `comms_inbox`, `comms_routing` (routes inbound messages to workspaces), `comms_whatsapp`, `comms_stream`; `communication` frontend route is 2,933 lines.

### 5.8 Terminal (PTY): WORKING, in two forms
- Backend: `GET /terminal/ws` (WebSocket), `/terminal/sessions`, `DELETE /sessions/:id`, `/sessions/:id/changes` (`H/terminal.go`, `internal/terminal/*`). `terminal/pty.go` uses `creack/pty` for a local shell; `terminal/manager.go` can instead run each session in a **Docker container** (`container.ContainerManager`, seccomp profile `BE/docker/seccomp-terminal.json`). Rate limit, input sanitizer, pub/sub.
- Electron: `terminal:create|input|resize|kill|reconnect|list|onData|onExit` over IPC with **node-pty** (`desktop/src/main/terminal/pty-manager.ts`). This is the one FounderOS 2.0 should use for the local terminal.
- MIOSA remote terminal: `GET /computer/terminal-session` (`ComputeClient.CreateTerminalSession`) and `GET /computer/desktop-stream`.

### 5.9 Calendar: PARTIAL
- `H/calendar.go`, `calendar_events.go`, `calendar_engine_sync.go`: `/calendar/events` CRUD, `/calendar/stats|upcoming|today|task-suggestions`; table `calendar_events` (+ `110_calendar_events_workspace.sql` added workspace scoping), `calendar_event_colors`; Google Calendar via `integrations/google/calendar.go` (`GetEvents`, `CreateEvent`); Microsoft calendar tables.
- Frontend `calendar` route is 1,164 lines and merges calendar events with the `content` module's items (`ContentCalendarEditor`), i.e. a content calendar already exists conceptually. Two-way sync with Google was not traced.

### 5.10 Notifications: WORKING
- `H/notifications.go`: `/notifications` list, unread-count, `GET /stream` (SSE), preferences, read/read-all/delete, web push (`/push/vapid-public-key|subscribe|unsubscribe|test`), email send endpoints (`/email/...`). `services/notification_dispatcher.go` (quiet hours, email), `notification_batch_manager.go` + `workers/notification_batch_worker.go`, `webpush_service.go`, `SSEBroadcaster` (per-user connection cap). Mobile push (`/mobile/v1`, `mobile_push.go`). Tables `notifications`, `notification_preferences`, `notification_batches`, `push_subscriptions`, `push_devices`.

### 5.11 Compute / MIOSA computers and sandboxes: PARTIAL
- `internal/integrations/miosa/compute_client.go` wraps `miosa-go` SDK: `ListComputers`, `GetComputer`, `CreateComputer(name, template, size)`, `DeleteComputer`, `StartComputer`, `StopComputer`, `ExecInVM(id, command)`, `GetCreditBalance`, `GetCurrentUser`, `GetStreamToken`, `CreateTerminalSession`. VERIFIED. This answers part of the "MIOSA SDK lifecycle" question for §11.
- `H/computer.go` (672 lines), routes `/computer` GET/POST/DELETE, `PUT /upgrade`, `GET /metrics` (runs commands in the VM and parses output), `/runtimes` list, `/runtimes/:name/start|stop`, `/terminal-session`, `/desktop-stream`. Plans map to MIOSA sizes via `planSpecs`/`planToMIOSASize`.
- **Limits (VERIFIED):** the handler models ONE computer per caller: it calls `ListComputers` with the server's single `MIOSA_API_KEY` and picks "the BusinessOS template, else the active one". It is not scoped per user or workspace, not stored in a registry table, and has no assignment to agents, Studio or members, no per-computer cost. All users of one backend would see the same MIOSA account. Needs a rework for FounderOS's registry plus assignments.
- Also `/miosa` (`status`, `ping`, `sync`, `sandboxes` create; `miosa_workspace_links` table, `miosa_sandbox.go`) and a Docker-based sandbox system (`internal/sandbox`, `internal/container`, `services/sandbox_*`, `osa_modules`, `/sandbox`, `/sandbox/edit`) used for generated apps. Enabled only when Docker is reachable (`SANDBOX_ENABLED`, `CONTAINER_MANAGER_ENABLED`). `internal/integrations/sprites` is a third sandbox client (not read).
- `docs/architecture/CLOUD-PLATFORM-SPEC.md` and `docs/MIOSA_CLOUD_SYNC.md` exist, not read.

### 5.12 Realtime: WORKING (SSE + WebSocket, no shared event bus for the client)
- SSE: chat stream, `/notifications/stream`, OSA build streams (`osa_streaming.go`, `build_event_bus.go`), comms stream (`comms_stream.go`).
- WebSocket (gorilla): terminal, `/workspaces/:id/desktop-spaces/:id/presence/ws` (desktop presence), `realtime_transcription.go`.
- Optional NATS (`NATS_URL`, `NATS_ENABLED`) and "CARRIER" (`internal/carrier`) for sorx; Redis pub/sub (`internal/redis/pubsub.go`). No single "workspace event stream" endpoint. NOT FOUND.

### 5.13 Background jobs and queues: WORKING (Postgres-backed)
- Queue = `background_jobs` table (`job_type, payload, scheduled_at, priority, status pending|running|completed|failed|cancelled, locked_until, attempt_count, max_attempts, result`) + `scheduled_jobs`; `services/background_jobs_{service,scheduler,worker}.go`; handlers register by type via `JobWorker.RegisterHandler(jobType, handler)`; routes `/background-jobs` (enqueue, list, get, retry, cancel) and `/scheduled-jobs` CRUD/enable/disable. Stuck jobs released at shutdown. Multiple workers (`app.jobWorkers`).
- Redis is **optional**: session cache, rate limiting, pub/sub, `redis/worker_pool.go`; app runs without it (`app.redisConnected`). The core job queue does not need Redis.
- Other workers: OSA queue worker (`osa_queue_worker.go`), notification batch worker, image warmer, sandbox cleanup + health monitor, Sorx scheduler (`sorx_schedules`), Optimal proactive consumer, three ticker jobs in `cmd/server/workers.go` (conversation summaries, app profiler sync, behavior patterns).
- Jobs are not workspace/user scoped in the table; handlers would need to put `workspace_id` in `payload`.

### 5.14 Other things relevant to FounderOS modules
- Funnel / lead magnets: no module named funnel. Closest: `sites` (landing pages/funnels per SYSTEM.md), `campaigns`, `offers`, `personas`, `content`, `pipelines`, CRM (`crm_*`, `deals`, `pipelines`). NOT FOUND for lead-to-customer journeys.
- Studio / video / Remotion / render queue: NOT FOUND. (`content` and `deliverables` are text/asset records.)
- Knowledge graph: `H/nodes_graph.go`, `/context-tree`, `optimal_entities/edges` tables (cached copies of OE data), `knowledge*` handlers. Different from the FounderOS "one graph, four views"; no skills-agents-computers graph.

---

## 6. OptimalEngine integration

### 6.1 Go side (VERIFIED)
Five touchpoints:
1. **Typed client** `internal/optimalengine/client.go` (311 lines): `NewClient(baseURL)`, `SetAPIKey`, `Enabled()`. Endpoints: `POST /api/memory` (create), `GET /api/memory?...` (list), `DELETE /api/memory/{id}` (forget), `POST /api/rag` (`Ask`), `GET /api/recall/{actions,who,when,where,owns}`. Exposed by `H/optimal_engine_routes.go`: `POST /optimal/ask`, `GET /optimal/who|when|where|owns|actions`, memory GET/POST/forget, `GET /brief/morning|evening`.
2. **Reverse proxy** `H/optimal_proxy.go` (237 lines): `/api/optimal/*` and `/api/optimal-engine/*` forward to the engine, rewriting `/api/v1/optimal/x` to `/api/x`. Translates legacy `POST /optimal/search` to `GET /api/search?q=&workspace=&limit=`. Injects `workspace=<engine slug>` for scoped paths (`/api/search|grep|rag|wiki|memory|graph`, `/wiki/`, `/memory/`, `/recall/`). Adds `Authorization: Bearer <apiKey>` per target. 502 JSON on failure; 503 with hint when no engine is configured.
3. **Write path** `services/engine_sync.go` (638 lines): `EngineSync.Enqueue(entity)` called by modules after saves (tasks, projects, CRM, chats, daily logs, calendar, contexts...). POSTs memory over HTTP; optionally mirrors markdown into `OPTIMAL_NODES_ROOT/<node>/` and debounces `POST /api/reindex`. No-op silently when `OPTIMAL_ENGINE_URL` is unset.
4. **Workspace engine config** `H/workspace_engine.go` (+ UI under Settings > Optimal Engine): probes `/api/health`, lists/creates engine workspaces.
5. Frontend also mirrors writes to the engine client-side (`frontend/src/lib/api/base.ts`, `MIRRORED_CONTENT_ROOTS`, `$lib/optimal-engine/connect`). A React client would have to replicate this or move it fully server-side (the Go `engine_sync` already covers many modules; overlap/dupe risk).

### 6.2 Auth and workspace mapping (VERIFIED, `docs/WORKSPACE_ENGINE_ROUTING.md`)
- Invariant: one BusinessOS workspace maps to exactly one engine workspace. Stored in `workspaces.settings.optimal_engine = {enabled, base_url, api_key, workspace}` (JSONB). The proxy resolves the target from `X-Workspace-ID` after `workspace_members` active check. A selected but unconfigured workspace gets no engine (it deliberately does NOT fall back to the global engine). Without a header it falls back to global `OPTIMAL_ENGINE_URL` (+ `OPTIMAL_ENGINE_API_KEY`).
- Auth to the engine: a static Bearer API key per target (or none for localhost). The engine is not told which end user is calling. Engine-side workspace slug is the isolation unit.
- Caveat: `/api/optimal/*` is open in non-production (see 4.3).
- CLI contract: `optimal-engine/bin/optimal` (`doctor`, `boot`, `find`, `capture`, `aware`, `remember`, `close`, `--workspace default:businessos`). AGENTS.md says agents must use the CLI rather than hand-rolled HTTP.

### 6.3 How the bundled OE starts (VERIFIED)
- Web/dev: `make optimal-engine` = `mix run --no-halt` in `optimal-engine/` with `OPTIMAL_API_ENABLED=true`, db and root under `.run/optimal-engine-data`, port 4200. Compose runs it as a service.
- Desktop: `desktop/scripts/stage-engine.sh` copies a prebuilt Elixir release (`optimal-engine/_build/prod/rel/optimal`, architecture-locked, ERTS included, built with `MIX_ENV=prod mix release optimal`) into `resources/engine/<platform>-<arch>/`; Forge `extraResource` ships it. At app start (packaged only) `desktop/src/main/engine/manager.ts` spawns `<binary> start` on the first free port from 4200 with `OPTIMAL_API_ENABLED=true`, `OPTIMAL_API_PORT`, `OPTIMAL_API_INTERFACE=127.0.0.1`, `OPTIMAL_ENGINE_DB`, `OPTIMAL_ENGINE_ROOT`, `OPTIMAL_ENGINE_CACHE`, `OPTIMAL_KNOWLEDGE_BACKEND=rocksdb`; data in `userData/optimal-engine`. Then sets `process.env.OPTIMAL_ENGINE_URL` for the Go sidecar. IPC `engine:start|stop|status|test|workspaces|createWorkspace|setConfig|memory|setModelConfig|getModelConfig|reveal-data`.
- OE model config via IPC: provider `anthropic | openai | ollama`.
- The OE search/retrieval API FounderOS needs: `GET /api/search`, `POST /api/rag`, `/api/wiki`, `/api/graph`, `/api/grep`, `/api/memory`, `/api/recall/*`. Request/response shapes live in `optimal-engine/` (not read here; belongs in research file for OE).

---

## 7. Electron desktop shell (VERIFIED)

- Electron **28.3.3** (EOL; ARCHITECTURE.md already flags upgrade). Packaging: **Electron Forge 7** (`@electron-forge/cli`, `plugin-vite`, makers: squirrel, zip, deb, rpm, dmg; publisher github; `plugin-auto-unpack-natives`; `electron-updater` for updates). Not electron-builder. Node >= 22. Version 1.0.9, app id `com.businessos.desktop`, deep-link scheme `businessos://`. Native: `better-sqlite3`, `node-pty`, `canvas`; Forge hooks copy and `@electron/rebuild` them. macOS signing + notarisation via `APPLE_*` env. CI: `.github/workflows/desktop-release.yml` (matrix OS build).
- **Loading the frontend:**
  - Dev (`!app.isPackaged`): `mainWindow.loadURL(process.env.BUSINESSOS_DEV_URL || "http://localhost:5273")` with one retry (`src/main/window.ts:101-112`).
  - Packaged: registers a privileged custom protocol `app://` and `protocol.handle("app", ...)` (`src/main/index.ts:531-640`) serving `.vite/renderer/main_window/` from disk with SPA fallback (any path without a file extension returns `index.html`), byte-range support for media, traversal guard. Loads `app://localhost/`.
  - Build: `scripts/build-frontend.sh` builds SvelteKit static (`ELECTRON_BUILD=true`, `pnpm run build`), copies `build/*` into `desktop/src/renderer/`, and sed-rewrites `/_app/` to `./_app/` in `index.html`. `vite.renderer.config.ts` is a hack that "serves pre-built SvelteKit files without transformation" and copies `_app/` plus everything else in `closeBundle`.
- **Could it load a React/Vite build with minimal change? Yes for the loading mechanism, no for the build plumbing.**
  - Keep: `app://` handler (SPA fallback is framework-neutral), the dev URL env override, the window code, IPC, preload. Change the dev port default.
  - Replace: `vite.renderer.config.ts` (use a normal Vite React config or point `rendererRoot` at the React `dist/`), `build-frontend.sh` (drop SvelteKit flags and the sed fix; use `base: "./"` or absolute with the `app://` handler), the `_app` assumptions, and the hardcoded route strings `app://localhost/dashboard` and `/connectors` in `index.ts` (~lines 192-217) that are SvelteKit routes.
  - Estimated effort: small (INFERRED), plus the Electron upgrade.
- **Native features exposed** (`src/preload/index.ts`, `contextBridge.exposeInMainWorld("electron", ...)`): `app` (version, platform, paths, "BusinessOS home" dir), `backend` (status, url, restart), `diagnostics`, `network`, `engine` (see 6.3), `agents` (detect/run/cancel/onEvent: claude, codex, ollama, hermes CLIs), `auth.clearSession`, `sync` (SQLite sync queue status/trigger/pending/setWorkspace), `terminal` (node-pty), `db` (local SQLite CRUD), `updates`, `shell`, `dialog`, `window`, `meeting` (audio recorder, `main/audio/meeting-recorder.ts`), `popup`, `shortcuts`, `screenshot`. Window uses `contextIsolation: true`, `nodeIntegration: false`, `sandbox: false`, `webviewTag: true`.
- **How it talks to the backend:** packaged app defaults to **cloud mode**: `CLOUD_URL = BUSINESSOS_CLOUD_URL || https://app.businessos.dev`; the session cookie is set on `.businessos.dev` with `SameSite=None; Secure`. The local Go sidecar (`main/backend/manager.ts`, binary at `resources/bin/<platform>-<arch>/businessos-server`, port 8001) is started in dev, or when `BUSINESSOS_ENABLE_LOCAL_BACKEND=1`; failures are non-fatal.
- **Catch (VERIFIED):** the sidecar is launched with `DATABASE_MODE=sqlite` and `DATABASE_PATH=<userData>/businessos.db`, but no Go file reads `DATABASE_MODE` or `DATABASE_PATH` (rg over `BE/` returned nothing), and the server needs Postgres via pgx. So "local-first / offline mode" with SQLite is not implemented in this tree. The Go backend always needs Postgres (and in practice Redis optional). The Electron side keeps its own SQLite (`better-sqlite3`, `main/database`, `main/sync/*` queue + conflict) for a sync design that the Go `/sync/push|pull|status` (`cloud_sync.go`) is meant to serve.
- A desktop app for FounderOS therefore needs a hosted backend (or a bundled Postgres) from day one.

---

## 8. Svelte frontend routes by canonical module

Pages under `frontend/src/routes/(app)/<module>/+page.svelte` (VERIFIED existence and size; "wired" = imports `$lib/api/<x>` which calls the Go API; I did not run them, so "real" means code-complete-looking, not proven working).

| SYSTEM.md group | Module | Route lines | Wired to API | Backend present | Verdict |
|---|---|---|---|---|---|
| Operate | Command | `dashboard` 452 | `api/dashboard` | `/dashboard*` | Real |
| | Agents | `agents` 606 | `api/workspace` (workspace-agents) | `/workspace-agents` | Real UI, thin backend (5.1) |
| | Knowledge | `knowledge` 1,616 | `api/knowledge`, deliverables | `/knowledge`, `/optimal/*` | Real |
| | Intelligence | `intelligence` 240 | `api/intelligence` | 2 routes | Thin |
| | Inbox | `inbox` 207 | store | comms | Thin |
| | Calendar | `calendar` 1,164 | calendar + content | real | Real |
| Business | Relationships | `relationships` 1,501 | clients | CRM | Real |
| | Projects | `projects` 545 | `api/projects` | real | Real |
| | Tasks | `tasks` 544 | dashboard/team | real | Real |
| | Rhythm | `rhythm` 596 | `api/rhythm` | `/rhythm` | Real |
| | Pipelines | `pipelines` 497 | `api/pipelines` | CRM pipelines | Real |
| | Offers | `offers` 295 | `api/offers` | `/offers` | Real |
| Growth | Campaigns | 269 | yes | `/campaigns` (4 routes) | Real, small |
| | Sites | 267 | yes | `/sites` | Real, small |
| | Personas | 262 | yes | `/personas` | Real, small |
| | Content | 986 | yes | `/content` | Real |
| Build | Apps | 1,055 | yes | OSA + user apps | Real (needs OSA) |
| | Assets | 413 | yes | `/assets` | Real |
| | Deliverables | 701 | yes | `/deliverables` | Real |
| | Engines | 478 | yes | `/engines` (6) | Real, small |
| | Builders | 354 | yes | `/builders` (4) | Real, small |
| | Drive | 407 | yes | `/drive` | Real (local disk) |
| Manage | Finance | 349 | `api/finance` (calls `/crm/deals`) | no finance routes | Derived from CRM deals, not a finance module |
| | Analytics | 227 | yes | `/manage-analytics` (1) | Thin |
| | Data | 142 | yes | `/manage-data` (1), `tables_*` | Thin |
| | Team | 204 | yes | `/team`, `/teams` | Real |
| | Connectors | 243 | integrations | 40 routes | Real |
| | Admin | no `(app)/admin` route (only `api/admin*.ts`) | | platform admin = stubs | Placeholder |
| | Resources | 282 | yes | `/resources` | Real, small |
| | Notifications | 175 | store | real | Real |
| | Help | 158 | none | none | Static |
| Extra | `conversations` 5 (wraps `ConversationsModule`), `communication` 2,933, `crm` 3,867, `boards` 1,021, `clients` 910, `modules` 953, `sandbox` 438 (iframe URL form, no API), `settings` 360, `glossary` 231 |

Outside `(app)`: `login`, `register`, `forgot-password`, `reset-password`, `invite/[token]`, `invite/org`, `welcome`, `onboarding/*` (9 steps), `landing`, `docs`, `privacy`, `terms`, `popup-chat`, `window/osa`, `(embed)` (module routes support `?embed=true`).

Not present in the frontend (NOT FOUND): Studio, Content Lab, Funnel, Compute (as a module; only `lib/api/miosa`), Skills tree, Blueprint, Usage/billing page, approvals page, graph views beyond `knowledge`.

What this proves for FounderOS: backend features that are battle-tested through a real UI are auth, workspaces, CRM, projects/tasks, calendar, content, drive, connectors/OAuth, notifications, onboarding, chat, terminal, OE proxy. Agents, usage, billing, compute, approvals are the thin ones.

The Svelte app is also coupled to a "desktop OS" model (windows, dock, desktop icons, `desktop-spaces`, `windowModuleStore`, `iconPaths`). Per AGENTS.md, a canonical-module edit touches 7 frontend files. FounderOS React does not inherit that; the Go `desktop_spaces`/`desktop3d_layouts`/`desktop_presence` endpoints are irrelevant to us.

---

## 9. Rules a fork must follow

### SYSTEM.md (constitution; wins on product meaning)
- Two durable layers: BusinessOS owns app state (users, sessions, workspaces, memberships, modules, records); OptimalEngine owns knowledge and memory. "Do not collapse these layers." Matches ARCHITECTURE.md §4.
- Workspaces: each company/operating context is a workspace; modules and records are workspace-scoped unless global; "local-only work is not team-visible".
- Canonical modules (sidebar): Operate (Command, Agents, Knowledge, Intelligence, Inbox, Calendar), Business (Relationships, Projects, Tasks, Rhythm, Pipelines, Offers), Growth (Campaigns, Sites, Personas, Content), Build (Apps, Assets, Deliverables, Engines, Builders, Drive), Manage (Finance, Analytics, Data, Team, Connectors, Admin, Resources, Notifications, Help). Apps/sites/packages are artifacts, not modules. FounderOS's 12 modules (Studio, Content Lab, Funnel, Compute, Skills, Blueprint...) are not in this vocabulary; a fork must edit this file. SYSTEM.md rule: "Modules are the operating system".
- URL classes: `temporary_preview`, `always_on_preview`, `stable_sandbox_embed`, `durable_deployment`, `custom_domain`; every URL record carries `url, class, stable_for_embedding, lifecycle_state, recommended_next_action`. `miosa.app` only for published deployments; sandbox previews never default to it.
- Window model: routes must support `?embed=true`.
- Privacy boundary: public base must not contain private Agency MIOSA data.

### AGENTS.md (agent procedure)
- Boot sequence: read SYSTEM.md, AGENTS.md, CLAUDE.md, use the Optimal Engine CLI (`optimal-engine/bin/optimal`) for company context; run `git status --short` before edits; treat unrelated dirty files as others' work.
- Never build a side memory system in BusinessOS; send knowledge to the engine with explicit tenant/org/workspace scope. UI state stays in BusinessOS.
- Agent launch policy: Claude Code with `--dangerously-skip-permissions`, Codex with `--dangerously-bypass-approvals-and-sandbox -s danger-full-access -a never` ("Robert expects ... without repeated permission prompts"). Conflicts with the FounderOS approvals concept, and with Brody's CLAUDE.md. Decide before copying.
- Permission boundary: sending email/invites/messages as the user needs explicit approval; deletion needs explicit intent; when unsure, draft or preview.
- Classify requests (module vs mini-app vs site/package vs data vs infrastructure). Canonical-module edit protocol (8 steps, mostly Svelte files). Do not create fake live states or fake URLs. Verification: `go test ./internal/terminal ./internal/handlers ./internal/middleware`, `pnpm check`, embed route curl.
- Dirty-worktree rules: never revert unrelated files; stage only your files.

### CONTRIBUTING.md
- Use `make onboard`; no alternative local stack; no manual migrations. Focused branches; no generated output, env files, runtime data. Validation: `make test-dev-local-launcher|test-backend|test-frontend|check-schema|dev-local-verify`; `cd frontend && pnpm check|test|build`; `cd desktop/backend-go && go test ./... -count=1`; `cd desktop && npm test`.
- DB rules as in 2.4. Package managers: pnpm for `frontend/`, npm for `desktop/`.
- Commits: short imperative, `fix:`/`feat:`/`docs:` prefixes; **"Do not add automated agent co-author lines."** This conflicts with the Co-Authored-By trailer the current harness adds; any FounderOS fork that keeps this rule must drop the trailer.
- Never commit credentials, workspace data, dumps. Review `.oss-exclude` when adding private top-level data areas (a private-to-public mirror workflow exists; `.oss-exclude` file itself was not found in the checkout listing: NOT FOUND, only referenced).

### SECURITY.md
- Claims: bcrypt cost 12 (code uses `bcrypt.DefaultCost` = 10; mismatch), HttpOnly+Secure cookie, Redis session store with HMAC hashes, 7-day inactivity / 24 h sliding / 30-day absolute, OAuth tokens AES-256-GCM in vault, RBAC owner/admin/manager/member with per-request tenant check ("resource belongs to the user's workspace"), CORS restricted, rate limits 20 req/s default and 10/min on auth, CSRF double-submit, security headers. MFA planned. `govulncheck` and `npm audit` "planned, not wired". Report vulnerabilities via the process in section "Reporting a Vulnerability". Audit logging section exists (`middleware/audit_log.go`, `workspace_audit_service.go`).
- Several documented controls are weaker in code (RBAC mostly unenforced, CORS values in doc differ from code defaults). Do not inherit the doc as proof.

### LICENSE and NOTICE
- Apache License 2.0 for the repo; `optimal-engine/` also Apache 2.0 (own LICENSE and NOTICE). NOTICE: "Copyright 2026 MIOSA LLC and BusinessOS contributors". Obligations that matter: keep LICENSE and NOTICE, keep copyright and attribution notices in source, mark modified files as changed (Apache 2.0 section 4), no trademark grant (do not use "BusinessOS" or "MIOSA" names/logos as product branding). Patent grant included. Closed-source or private distribution is allowed; D8's "open source it later under Apache 2.0" is compatible. Per-file headers not required.
- Third-party deps carry their own licences (not audited). The `src/` shadcn files are MIT-origin code.
- Desktop `package.json` license Apache-2.0.

---

## 10. Tests and CI

- Go: 189 `*_test.go` files under `desktop/backend-go` (unit + some integration needing Postgres/Redis; helpers `internal/testutil`, `handlers/handler_test_helpers_test.go`; `miniredis` for Redis tests). Notable: `handlers/security_audit_test.go`, `middleware/*_test.go`, `cmd/server/routes_security_test.go` (route auth guard test), `workspace_routes_test.go`, `database/migrations_test.go`, `093_..._test.go`. Run: `make test-backend` or `go test ./... -count=1`. Go 1.26.2.
- Frontend: 60 Vitest `*.test.ts` files + Playwright e2e in `frontend/tests/e2e`. Scripts: `pnpm check` (svelte-check), `lint`, `test`, `test:e2e` (chromium/firefox/webkit). Node 22.
- Desktop: 3 test files (`credential-key.test.ts`, `runner.test.ts`, `development-oauth-relay.test.ts`), run with tsx; `smoke:primitives` packaged smoke script; `npm run lint` = `tsc --noEmit`.
- Workflows in `.github/workflows/`:
  - `backend-tests.yml`: Go unit tests on PR/push.
  - `backend-integration-tests.yml`: Postgres + `redis:7-alpine` service containers.
  - `frontend-tests.yml`: pnpm check, lint, tests, build.
  - `e2e-tests.yml`: Postgres + Redis, builds Go + frontend, Playwright.
  - `schema-check.yml`: schema drift guard against Postgres.
  - `security-scan.yml` (scheduled + PR) and `security-tests.yml` (scheduled + PR; Go and Node).
  - `performance-tests.yml` (scheduled; Postgres 15 + Redis 7).
  - `desktop-release.yml`: matrix build with Forge for release tags / manual dispatch.
- OE has its own tests and CI under `optimal-engine/` (not read).

---

## Surprises and risks for FounderOS 2.0

1. **The backend is in `desktop/backend-go/`, not `src/`.** `src/` is 19 stray React shadcn files. Fix §2 and §8 of ARCHITECTURE.md. The repo is a 4,141-file mono-tree with a Svelte app, the Go server and the Electron shell all under one roof.
2. **`docs/openapi.yaml` covers about 2 percent of the API (22 paths, 30 operations vs about 1,190 routes) and no TS client is generated anywhere.** "Contract-first, one generated client" is false today. Either FounderOS writes the spec for the endpoints it uses (and keeps it in CI), or hand-writes the typed client. The spec's server URL (`:8080`) and auth scheme (Bearer) are also wrong.
3. **Tenancy is application-level and uneven.** No Postgres RLS. Workspace scope comes from a header re-implemented in a dozen handlers; role checks exist but are unused (`RequirePermission` 0 uses, `RequireWorkspaceAdmin` 13). Usage, jobs, connector tokens, conversations and approvals are per user, not per workspace. CLAUDE.md says never skip RLS/auth. FounderOS modules need a shared workspace middleware and a decision on RLS before building on this, and a security review of any inherited handler we keep.
4. **Agents are thin.** `workspace_agents` run is one LLM call, no tools, no memory; non-`osa` runtimes (claude-code, codex, hermes) return 409. A real tool-calling loop exists in the legacy `internal/agents` (Groq-tested) and the Electron CLI runner is where Hermes/Claude/Codex actually run. D3 answer: BusinessOS has a runtime skeleton, FounderOS must build the real one (chat, `@agent`, Conductor, approvals). Approvals are a stub (`pending_decisions` for Sorx, `awaiting_approval` flag with no approve endpoint).
5. **Billing, credits and per-agent/computer cost do not exist in the OSS tree.** `billing.go` returns "community"/404; Stripe code is unwired; usage tables are per user and cost is only an estimate. The Usage module and spend caps are net-new, as is the MIOSA computers registry: `handlers/computer.go` assumes one computer on one server-wide MIOSA key. The MIOSA client (`ListComputers/Create/Start/Stop/Delete/ExecInVM/GetCreditBalance/terminal+stream tokens`) is reusable.
6. **The desktop is cloud-first and "local mode" is fiction.** Packaged Electron points at `https://app.businessos.dev`; the Go sidecar is launched with `DATABASE_MODE=sqlite` that Go never reads, so it needs Postgres. FounderOS needs a hosted API (Postgres, optional Redis) from the start. Electron 28 is EOL and Forge-based; swapping Svelte for React is a small change in loading (the `app://` SPA handler is framework neutral) and a larger one in the Vite/build scripts. node-pty terminal and the engine manager (spawns the bundled OE release) are directly reusable.
7. **Extension is "add files, edit `routes.go`", not a plugin system.** Migrations are clean (embedded, ledger, numbered, post-157 run on fresh installs), and a new module is about 3 new files + 1 line in `H/routes.go`, so upstream merges stay feasible if FounderOS code lives in its own package. But the flat `handlers` (348 files) and `services` (281) packages, the 1,167-line `bootstrap.go`, and 3-file config changes are merge-conflict magnets.
8. **OE integration is real but has holes.** Per-workspace routing via `workspaces.settings.optimal_engine` is well designed and tested. `/api/optimal/*` is unauthenticated outside production; the browser also mirrors writes client-side (a React client must not double-write); engine auth is a static bearer key, not per-user.
9. **Hygiene and licence.** Apache-2.0 allows private forks, but you must keep LICENSE/NOTICE and mark changes; no "BusinessOS"/"MIOSA" branding. CONTRIBUTING bans agent co-author lines. The tree still carries other-company residue (Agency MIOSA, "Robert/Roberto", "Dany OS", "Dalya", `163_complete_northstar_demo.sql`), which breaks the "fresh install is blank" rule and SYSTEM.md's own privacy boundary; audit the seed/demo data and comments before shipping. AGENTS.md's launch policy (bypass-permissions flags) and references to a missing root `OPINIONS.md`/`CLAUDE.md` need rewriting in the fork.
10. **Useful things FounderOS gets for free:** native email/Google auth + sessions + CSRF; workspaces/members/invites/orgs/teams; 11 connector providers with OAuth and encrypted token vault; Gmail-based onboarding that profiles the user; chat with SSE streaming and slash commands/mentions; notifications (SSE, web push, email); Postgres job queue with retries and cron; calendar; Sorx skill engine and a SKILL.md loader; MIOSA compute client; OE proxy and sync.
