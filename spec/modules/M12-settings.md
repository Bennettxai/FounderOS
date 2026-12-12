# M12 Settings

Version 1, 2026-11-22. Phase P1, library wave W2. Depends on platform (X06 to X17). Migrations 170 to 171.
Go package `desktop/backend-go/internal/founderos/settings`, web `web/src/modules/settings/`.

---

## 1. Purpose and done

Settings is where the owner runs the workspace: its profile, people and roles, invite links, personal security and
appearance, which modules are on, departments, the model setup, the first-run onboarding and its bring-up checklist,
and the danger zone. It also owns the **permission model** every module uses (§5.1).

Done when:
- every route in §5 is in `docs/founderos/openapi.yaml`, guarded by `RequireWorkspace` and a declared minimum role,
  and covered by the tenancy suite;
- a fresh install has zero departments, zero profile rows and an open checklist;
- an owner can go from register to a completed checklist with fakes on, and a profile is built from Gmail when a live
  Google account and model key exist;
- invite tokens exist in the database only as SHA-256, redeem once, and expire;
- appearance is on `<html>` before React mounts;
- the honesty test covers every Settings route.

## 2. Sources

| Fact | Where (read 2026-11-22) |
|---|---|
| Roles `owner > admin > manager > member`, `RequireRole`, RLS, error codes, 412 confirm | SPEC §6.2, §6.3 |
| Honesty wording, Set up links | SPEC §6.7; M10 §5.6 |
| Secrets, password and token handling | SPEC §6.8 |
| Model roles and provider override | SPEC §6.9, §13 Q4 |
| `fos_modules`, `fos_departments`, `fos_activity` | SPEC §7.1 |
| Upstream `workspace_members` (`role`, `role_name`, `role_id` duplicates), seeded roles, app-layer isolation | research/01 §4.2, §4.3 |
| Upstream routes: `/api/workspaces/:id/members/:userId` PUT/DELETE (admin), `/invites` (manager create, admin list), `DELETE /api/workspaces/:id` (owner), `POST /api/auth/logout-all`; no session list, no password change | `internal/handlers/workspace.go`, `routes_auth.go` |
| Upstream `session` (`id`, `"userId"`, `token`, `"expiresAt"`, `"ipAddress"`, `"userAgent"`), `account.password` | `internal/database/auth_tables.go` |
| Upstream `workspace_invites.token` is stored in plain text and bound to an email | `internal/database/schema.sql:3968` |
| Upstream `user_settings.custom_settings jsonb` (per user) | `schema.sql:441` |
| Upstream onboarding: Gmail scan to `onboarding_email_metadata`; `ProfileAnalyzerAgent` hard-wired to Groq `llama-3.3-70b-versatile` | research/01 §5.4; `services/onboarding_profile_analyzer.go:50` |
| Bring-up model: steps `verified` (code checked live) or `marked` (human tick) or `open`; phases | research/03 §11; glados-private `lib/system-setup.ts` |
| Team invites: one-time link, SHA-256, expiry; default-deny allow-list | research/03 §12 |
| Appearance axes, cookie mirror, pre-paint script | research/03 §3; library SPEC §4.3, §14.1.14 |
| Library items and wave | library SPEC §11.0 (W2), §15.2.3 `login`, §15.2.4 `settings` |

## 3. Screens

All Settings screens sit in `app-shell` and use the `settings` block as their frame: its Tabs become the tab list
below (each tab is a typed route), and its sticky save bar and confirming Toast serve every form. Only W1 and W2 items
are used, so every screen is buildable in P1.

| Tab | Route | Who sees it |
|---|---|---|
| Workspace | `/settings` | member+ (edit admin+) |
| People | `/settings/people` | member+ (actions by role) |
| Models | `/settings/models` | member+ (edit admin+) |
| Appearance | `/settings/appearance` | everyone, own settings |
| Notifications | `/settings/notifications` | everyone, own settings |
| Security | `/settings/security` | everyone, own account |
| Setup | `/settings/setup` | member+ (marks admin+) |
| Danger zone | `/settings/danger` | everyone (owner actions owner only) |

Two screens sit outside the tabs: `/welcome` (onboarding) and `/join/:token` (invite accept).

**Common states** on every tab: `loading` (`skeleton` rows in the form layout), `error` (`error-line` with retry,
form disabled), `ready`. Controls below the viewer's role render disabled with a `tooltip` giving the reason ("Admins
change this"). Not configured states always use the M10 `SetupLink`.

### 3.1 Workspace `/settings`

| Region | Library items | Content |
|---|---|---|
| Profile | `card`, `field`, `input`, `textarea`, `avatar`, `button`, `popover` + `command` (timezone picker), `typography` | Name (upstream `workspaces.name`), tagline, description, website (https only), timezone, logo upload. Business profile summary with source line ("Built from Gmail on 2026-11-22" or "Written by hand") and Edit |
| Modules | `card`, `item`, `switch`, `badge`, `tooltip` | One row per module (§7.3 order). Home, Settings and Connections show a `badge` "Always on" and no switch. Turning one off says "Its data is kept" |
| Departments | `card`, `item`, `input`, `radio-group` (colour), `button`, `dropdown-menu` (rename, move up, move down, delete), `alert-dialog`, `empty` | List in `position` order. Empty: "No departments yet. Name the first one." with an Add button. Never prefilled |

Actions: save profile (save bar), upload logo, toggle module, add, rename, reorder and delete a department.
Delete with references answers 409 and the `alert-dialog` shows the reason ("Move its 3 agents first").

### 3.2 People `/settings/people`

| Region | Library items | Content |
|---|---|---|
| Members | `table`, `avatar`, `badge`, `select` (role), `dropdown-menu` (change role, remove, view activity), `alert-dialog` | Name, email (manager+), role, joined, last active (admin+). Role select limited by §5.1 rules |
| Member activity | `sheet`, `item`, `empty` | Last 100 `fos_activity` rows where the member is the actor |
| Invite links | `card`, `table`, `button`, `badge` (`open`, `used`, `expired`, `revoked`) | Role, email binding, note, created by, expires, state. Revoke per row |
| New invite | `dialog`, `field`, `select` (role, expiry 1 / 7 / 14 / 30 days), `input` (optional email), `input-group` (link + copy `button`), `alert` | The link is shown once with "Copy it now. It can't be shown again." and the reachability note of §11 Q3 |
| Roles | `collapsible`, `table`, `badge` | The permission matrix from `GET /settings/roles/matrix`, read only |

### 3.3 Models `/settings/models`

| Region | Library items | Content |
|---|---|---|
| Provider | `card`, `radio-group` (cards: Install default, Anthropic, OpenAI-compatible gateway), `badge` (M10 state), `SetupLink` | Effective provider and where it comes from ("Install default: Anthropic"). Choosing a provider without a usable key shows Not set up with `SetupLink slug="llm"` |
| Roles | `table`, `select` or `input`, `typography` | Rows `agent`, `router`, `deep`, `cheap`: model, effective model, source (workspace, install env, default), price per million tokens in and out from `llm/prices.go`, or "Rate not given" |
| Fakes | `alert` | When `FOS_FAKES` includes `llm`: "Fake model on. No model is called." |

Model choice is a `select` of the provider's live model list when the provider is Live, otherwise an `input`
validated by pattern.

### 3.4 Appearance `/settings/appearance`

`appearance-picker` (inline variant): ground (White, Grey, Black, Dots, System), accent (Ice, Lime, Ember, Mint),
transparency, motion. Changes apply instantly (Ground Shift) and save without the save bar. States: `ready` only (the
picker works from the cookie even when the API is down; a failed save shows `error-line` and keeps the local value).

### 3.5 Notifications `/settings/notifications`

`card`, `switch`, `field`, `select` over the upstream notification preferences (channels, quiet hours). Push needs
the upstream VAPID setup; without it, the push row shows Not configured with a Set up link to `docs/founderos/SETUP.md`
text (there is no connection slug for it).

### 3.6 Security `/settings/security`

| Region | Library items | Content |
|---|---|---|
| Password | `card`, `field`, `input` (password), `button`, `error-line` | Current, new, confirm. Google-only accounts see "This account signs in with Google. Use Forgot password to set one." |
| Sessions | `table`, `badge` ("This device"), `button`, `alert-dialog` | Device and browser from the user agent, IP, signed in, last active, expires. Revoke per row (not the current one), "Sign out other sessions", "Sign out everywhere" |

### 3.7 Setup `/settings/setup`

| Region | Library items | Content |
|---|---|---|
| Header | `typography`, `badge` | "6 of 11 steps", split "4 checked by FounderOS, 2 marked by you". Complete: `badge` "Complete" with the date |
| Phases | `collapsible` per phase, `item` per step, `badge` (`Checked`, `Marked`, `Open`), `checkbox` (manual steps only), `SetupLink` | Each step: title, detail, why it matters, its Set up link or route, required or optional |
| Onboarding | `button` | "Run onboarding again" (owner) |

Auto steps have no checkbox. A regression after completion (a required key goes to Error) shows the step Open with
an `alert` at the top; completion stays recorded.

### 3.8 Danger zone `/settings/danger`

`card` per action, `button` (destructive), `alert-dialog` with the 412 loss statement and a typed confirmation
(`input`). Actions: leave workspace (anyone; refused for the last owner), transfer ownership (owner, to an admin),
delete workspace (owner). Delete shows what goes: counts of agents, threads, renders, files, computers that will be
stopped and deleted, and the OE and Content Lab workspaces.

### 3.9 Onboarding `/welcome`

Full-height `page` without the sidebar. Left: step rail (`item` group with `badge` state). Right: one `card` per
step. Shown to the owner on first sign-in while `fos_onboarding.completed_at` is null (once per session; "Skip for
now" goes to Home, where the checklist card stays).

| Step | Library items | Behaviour |
|---|---|---|
| 0 Workspace | `field`, `input`, `popover` + `command` | Name and timezone (prefilled from the browser). Creates the workspace through upstream when the user has none. Not skippable |
| 1 Learn the business | `card`, `button`, `alert`, `spinner`, `typography`, `textarea`, `SetupLink` | "Build my profile from Gmail": needs Gmail usable for this user and `llm` usable. Shows the spend estimate before running. Progress lines stream from SSE ("Read 214 emails", "Building your profile"). The draft profile is editable and saved only on Confirm. Without Google or a model key: both Set up links plus "Write it by hand" |
| 2 Departments | `input`, `button`, `item`, `badge` | Owner types names. When a profile exists, up to 8 suggestions show as buttons labelled "Suggested from your Gmail profile"; nothing is created until clicked |
| 3 Connections | the M10 connection card (`connections` block) for `llm`, `optimalengine`, `miosa`, plus tools detected in the profile | Inline key form and Test, from M10 |
| 4 Team | the New invite dialog of §3.2 | Optional |
| 5 Done | `item` list, `button` | The checklist summary and "Go to Home" |

States per step: `ready`, `running` (scan), `failed` (`error-line` with the real error and "Write it by hand"),
`not_configured` (Set up links). The rail shows skipped steps as Open.

### 3.10 Invite accept `/join/:token`

The `login` block with an invite summary `card` above it: workspace name, role, invited by, expiry. The page reads
the token, then replaces the URL with `/join` so the token leaves history. Signed in: an "Accept" `button`. Signed
out: sign in or register, then redeem. Invalid, used, expired or revoked: one `empty` ("This invite link doesn't
work. Ask for a new one."). Email mismatch: `error-line` with the masked address.

## 4. Data

### 4.1 Tables used, not owned

| Table | Owner | Use |
|---|---|---|
| `workspaces` | upstream | `name` read and written; delete through the owner flow |
| `workspace_members` | upstream | read; role change and removal write `role`, `role_name` and `role_id` in one statement |
| `"user"`, `session`, `account` | upstream | profile names; session list and revoke; password hash |
| `user_settings.custom_settings` | upstream | key `fos_appearance` per user |
| `onboarding_sessions`, `onboarding_email_metadata` | upstream | written by the upstream Gmail scan, read by the profile builder |
| `fos_modules`, `fos_departments`, `fos_activity` | platform | modules, departments, member activity |
| `fos_workspace_secrets`, `fos_connection_*` | platform, M10 | through the M10 Go API only |

### 4.2 Migration 170 `170_fos_settings_profile.sql`

**`fos_workspace_profile`** (one row per workspace, created on first save)

| Column | Type | Rule |
|---|---|---|
| workspace_id | uuid PK | references workspaces on delete cascade |
| tagline | text null | at most 120 chars |
| description | text null | at most 2,000 chars |
| website | text null | `https://` only, at most 200 chars |
| timezone | text not null | IANA name, validated against Go tzdata |
| logo_key | text null | storage key `<ws>/settings/logo/<name>` |
| business_profile | jsonb null | schema in §5.4 |
| profile_source | text null | `gmail` or `manual` |
| profile_confirmed_at | timestamptz null | |
| updated_by, updated_at | text, timestamptz | |

**`fos_model_settings`**

| Column | Type | Rule |
|---|---|---|
| workspace_id | uuid PK | cascade |
| provider | text not null default `install` | `install`, `anthropic`, `openai_compat` |
| model_agent, model_router, model_deep, model_cheap | text null | null means install env, then the SPEC §6.9 default |
| updated_by, updated_at | text, timestamptz | |

### 4.3 Migration 171 `171_fos_settings_access.sql`

**`fos_invites`**

| Column | Type | Rule |
|---|---|---|
| id | uuid PK | |
| workspace_id | uuid not null | cascade |
| token_sha256 | bytea not null unique | `octet_length = 32` |
| role | text not null | `admin`, `manager`, `member` (never `owner`) |
| email | citext null | optional binding |
| note | text null | at most 200 chars |
| created_by, created_at | text, timestamptz | |
| expires_at | timestamptz not null | check `expires_at <= created_at + interval '30 days'` |
| used_at, used_by | timestamptz, text | set once |
| revoked_at, revoked_by | timestamptz, text | check not both used and revoked |

Index `(workspace_id, created_at desc)`.

**`fos_setup_checks`**: workspace_id, step_id text, marked_by, marked_at; PK `(workspace_id, step_id)`. Manual
ticks only.

**`fos_onboarding`**: workspace_id PK; step (`workspace`, `profile`, `departments`, `connections`, `team`, `done`);
skipped text[]; upstream_session_id uuid null; scan_state (`idle`, `running`, `ready`, `failed`); scan_error text;
scan_job_id uuid null; profile_draft jsonb null; started_by, started_at, completed_at, checklist_completed_at.

All five tables in 170 and 171: RLS enabled and forced, the §6.2 policy, index on `(workspace_id, ...)`.

## 5. API

### 5.1 Permission model (every module uses it)

- **One registry.** Every FounderOS route is registered with `platform.Route(g, platform.R{Method, Path, Perm, Min,
  Class}, handler)`. `Perm` is a stable id `<module>.<resource>.<verb>`; `Min` is the minimum role; `Class` is the
  §6.10 action class. Registering a route without `Min` panics at boot, and the tenancy suite fails on any gin route
  under `/api/v1/fos/` that bypassed the registry. That is the default-deny allow-list. If X06 shipped no such helper,
  M12-B01 adds it to `platform`.
- **Roles.** `owner > admin > manager > member`, read from `workspace_members.role`. Custom roles, upstream
  `role_permissions` and `workspace_roles.permissions` are not used in this run.
- **Agents** act with the role of the user who started the thread, plus their tool's class gate (§6.10).
- **User actions in class `destroy` or `spend`** answer 412 `confirm_required` with the loss or cost sentence first,
  and run when resent with `confirm: true`. Agent-initiated ones go to `fos_approvals`.
- **Role-change rules** (M12 enforces, not upstream): nobody grants above their own role; `owner` is granted only by
  transfer; the last owner can't be demoted, removed or leave (409 "A workspace needs an owner"); admins can't change
  owners.
- `GET /api/v1/fos/settings/roles/matrix` returns every registered route and agent tool: `{perm, module, method, path,
  min, class}` plus `{tool, module, class}`.

### 5.2 Settings routes (`/api/v1/fos/settings/...`)

| Method and path | Min | Class | Body, then response | Errors |
|---|---|---|---|---|
| GET `/profile` | member | read | `{name, tagline, description, website, timezone, logo_url, business_profile, profile_source, profile_confirmed_at}` (logo signed 15 min) | |
| PUT `/profile` | admin | write | same fields except logo | 400 |
| POST `/profile/logo` | admin | write | multipart, at most 2 MB, png, jpg or webp by sniffed type, then `{logo_url}` | 400, 413 |
| GET `/members` | member | read | `{items: [{user_id, name, email?, role, status, joined_at, last_active_at?}], next_cursor}`; email manager+, last active admin+ | |
| PATCH `/members/:userId` | admin | write | `{role}`, then member | 403, 404, 409 rules of §5.1 |
| DELETE `/members/:userId` | admin | destroy | 412 then `{confirm: true}`, then 204 | 404, 409 |
| GET `/members/:userId/activity` | admin | read | `{items: ActivityRow[], next_cursor}` | 404 |
| GET `/roles/matrix` | member | read | §5.1 | |
| POST `/invites` | manager | write | `{role, email?, expires_in_days: 1..30 (7), note?}`, then 201 `{id, link, expires_at}`; `link` appears only here | 403 role above own |
| GET `/invites` | manager | read | `{items: [{id, role, email_masked, note, created_by_name, created_at, expires_at, state}]}`; managers see their own | |
| DELETE `/invites/:id` | admin, or the creator | write | 204 | 404, 409 used |
| GET `/security/sessions` | member | read | `{items: [{id, current, device, browser, ip, created_at, last_active_at, expires_at}]}`; never `token` | |
| DELETE `/security/sessions/:id` | member | write | own sessions only, not the current one; 204 | 404, 409 current |
| POST `/security/sessions/revoke-others` | member | write | 200 `{revoked}` | |
| POST `/security/sign-out-everywhere` | member | write | calls upstream logout-all; 204, then the client goes to sign-in | |
| POST `/security/password` | member | write | `{current_password, new_password}` (12 to 128 chars); bcrypt cost 12; revokes other sessions; 204 | 400, 401 wrong current, 409 Google-only, 429 (5 per 15 min) |
| GET `/appearance` | member | read | `{ground, accent, transparency, motion}` | |
| PUT `/appearance` | member | write | enums of SPEC §6.6 plus `full` and `reduced`; sets the mirror cookie | 400 |
| GET `/modules` | member | read | `{items: [{module, enabled, locked}]}` | |
| PUT `/modules/:module` | admin | write | `{enabled}` | 404, 409 locked |
| GET `/departments` | member | read | `{items: [{id, name, slug, tagline, colour_token, position, refs}]}` | |
| POST `/departments` | admin | write | `{name, tagline?, colour_token}`, then 201; slug from name, unique, never changes; at most 24 | 400, 409 slug or limit |
| PATCH `/departments/:id` | admin | write | `{name?, tagline?, colour_token?}` | 404 |
| POST `/departments/reorder` | admin | write | `{ids}` (every id once) | 400 |
| DELETE `/departments/:id` | admin | destroy | 412 then confirm; 204 | 409 referenced ("Move its 3 agents first") |
| GET `/models` | member | read | `{provider: {selected, effective, source, state}, roles: {agent, router, deep, cheap: {model, effective, source, price_in, price_out}}, available: string[] or null}` | |
| PUT `/models` | admin | write | `{provider, model_agent?, ...}` | 422 `model_unknown` with the live list |
| GET `/onboarding` | member | read | `{step, skipped, scan_state, scan_error, profile_draft?, needs: {gmail, llm}}` | |
| POST `/onboarding/step` | owner | write | `{step, skip?}` | 409 order |
| POST `/onboarding/scan` | owner | spend | `Idempotency-Key`; 412 with estimate, then 202 `{job_id}` | 503 `not_configured` (`setup` href), 409 running |
| GET `/onboarding/scan/stream` | owner | read | SSE `scan.progress {read, total?}`, `scan.profile_ready {draft}`, `scan.failed {code, message}` | |
| PUT `/onboarding/profile` | owner | write | `{business_profile}` confirms the draft | 400 schema |
| POST `/onboarding/complete` | owner | write | 204 | |
| GET `/setup` | member | read | `{phases: [{n, title, steps: [{id, title, detail, kind, status, required, module, href?, setup_slug?}]}], totals: {verified, marked, open, total, required_open}, completed_at}` | |
| POST `/setup/steps/:id/mark` | admin | write | 204 | 404, 409 auto step ("This step checks itself") |
| DELETE `/setup/steps/:id/mark` | admin | write | 204 | 404 |
| POST `/danger/leave` | member | destroy | 412 then confirm | 409 last owner |
| POST `/danger/transfer-ownership` | owner | destroy | `{user_id, confirm_name}`; the target must be an admin; the old owner becomes admin | 412, 400, 409 |
| POST `/danger/delete-workspace` | owner | destroy | `{confirm_slug}`; 412 lists counts and external resources; then 202 `{job_id}` | 409 open spend reservations ("Wait for 2 running jobs or cancel them") |

### 5.3 Public invite routes (no `X-Workspace-ID`)

Tokens are `<workspace_id>.<secret>`, where secret is 32 random bytes base64url. Only `sha256(secret)` is stored.
The handler opens `WithWorkspaceTx` on the claimed workspace id, so RLS still applies and no bypass path exists.
Both routes are on the tenancy suite's explicit public list, use the upstream strict rate limit and CSRF, and take the
token in the body so it never lands in a URL log.

| Method and path | Auth | Body, then response | Errors |
|---|---|---|---|
| POST `/api/v1/fos/invites/peek` | none | `{token}`, then `{workspace_name, role, invited_by_name, expires_at, email_hint?}` | 404 for every bad case (no oracle) |
| POST `/api/v1/fos/invites/redeem` | session | `{token}`, then `{workspace_id}`; `SELECT ... FOR UPDATE`, sets `used_at`, inserts the member | 404, 409 already a member, 409 `invite_email_mismatch` with the masked email |

### 5.4 Shapes

- `business_profile`: `{summary, industry, offers[], audience, tools_detected[], suggested_departments[] (at most 8
  names), confidence: low|medium|high}`. Validated by zod on web and a Go schema; unknown keys are dropped.
- `ActivityRow`: the `fos_activity` columns minus `data`.

### 5.5 Upstream routes wrapped or used

| Upstream | How |
|---|---|
| `PUT /api/workspaces/:id`, `DELETE /api/workspaces/:id` | M12 store writes `workspaces.name` and runs the delete after teardown; parity tests against the upstream handler's effect |
| `PUT` and `DELETE /api/workspaces/:id/members/:userId` | replaced by `/settings/members/:userId`, with §5.1 rules |
| `POST /api/workspaces/:id/invites`, `/invites/accept` | not used by `web/` (plain-text tokens); left for the Svelte app |
| `POST /api/auth/logout-all` | called by `sign-out-everywhere` |
| `POST /api/auth/forget-password`, `/reset-password` | used directly by `web/` (login block) |
| `GET` and `PUT /api/notifications/preferences` | used directly by the Notifications tab |
| `POST /api/workspaces` | used by onboarding step 0 and the shell switcher |
| `EmailAnalyzerService.AnalyzeAndSaveRecentEmails` | called in process by the scan job, for the owner's user id |
| `POST /api/users/me/complete-onboarding` | called on `/onboarding/complete` so upstream state agrees |

### 5.6 Events

M12 writes `fos_activity` rows with topic `activity` and type `settings.<what>` (`profile_updated`, `role_changed`,
`member_removed`, `invite_created`, `invite_redeemed`, `invite_revoked`, `module_toggled`, `department_*`,
`models_updated`, `step_marked`, `bringup_complete`, `onboarding_complete`, `workspace_deleting`). The §6.5 stream
carries them. No secret, token or password ever appears in `summary` or `data`.

## 6. Jobs, integrations, env, metering and spend

| Job | Trigger | What it does |
|---|---|---|
| `fos-onboarding-scan` | POST `/onboarding/scan` | Runs the upstream Gmail scan for the owner, then `llm.Run(role: cheap, module: settings, max_steps: 1)` over aggregates only (sender domains, detected tools, topic counts, activity pattern), never raw bodies. Schema-checked output; one retry on invalid JSON, then `failed`. Writes `profile_draft` |
| `fos-bringup-eval` | on read (60 s cache) and on topics `connections`, `agents`, `compute`, `usage`, `activity` | Re-evaluates auto steps; sets `checklist_completed_at` once all required steps are verified or marked |
| `fos-workspace-teardown` | delete-workspace | Marks the workspace deleting, then in order: stop and delete MIOSA resources tagged with it, delete the CINTEL workspace (from P7), delete the OE workspace through the allow-listed client, delete the storage prefix `<ws>/`, then the upstream workspace row (cascades `fos_*`). Idempotent; each step logs to activity and retries 3 times |

**Bring-up step registry.** `settings.RegisterStep(Step{ID, Phase, Title, Detail, Kind: auto|manual, Required,
Module, Href, SetupSlug, Verify func(ctx) (ok bool, detail string, err error)})`. Modules register their own steps in
their `Register`, so later phases add steps without editing M12. M12's own steps:

| Id | Phase | Kind | Required | Verified when |
|---|---|---|---|---|
| `foundation.encryption` | 1 Foundation | auto | yes | `TOKEN_ENCRYPTION_KEY` set and an encrypt and decrypt round trip passes |
| `foundation.storage` | 1 | auto | yes | storage Put, Stat and Delete on `<ws>/settings/probe` pass |
| `foundation.links` | 1 | auto | yes | `fos_service_links.state = ok` for the workspace |
| `foundation.profile` | 1 | auto | yes | `profile_confirmed_at` set |
| `foundation.departments` | 1 | auto | yes | at least one department |
| `keys.<slug>` | 2 Keys and connectors | auto | `llm`, `optimalengine` yes; others no | M10 state is `live` (Key saved doesn't count). Registered by M10 from its catalogue |
| `team.second_member` | 3 Team | auto | no | at least two active members |
| `manual.recovery` | 4 Hands-on | manual | yes | owner ticks: "TOKEN_ENCRYPTION_KEY is stored somewhere safe. Losing it makes every saved key unreadable" |
| `manual.backup` | 4 | manual | no | owner ticks: Postgres data and `FOS_STORAGE_DIR` are backed up |
| `manual.oauth_apps` | 4 | manual | no | owner ticks: OAuth apps exist for the providers used, with redirect URIs set |

Expected registrations from later modules: M05 `team.first_agent`, M06 `team.first_computer`, M11 `team.budget`.

**Env.** `FOS_INVITE_TTL_DAYS` (default 7). Upstream Google OAuth client vars are needed for the Gmail scan; their
names come from upstream `internal/config` and go into `SETUP.md`.

**Spend.** Only the scan spends: `Spend.Reserve(scope workspace, estimate)` from the token count of the aggregates
times the `cheap` price, settled from the `fos_usage_events` row that `llm.Run` writes. Live spend follows
`FOS_LIVE_SPEND_OK` and the cap (§6.12).

## 7. Agent tools

| Tool | Class | Args | Returns |
|---|---|---|---|
| `settings.get_profile` | read | none | name, timezone, business profile |
| `settings.list_departments` | read | none | id, name, slug, tagline |
| `settings.list_members` | read | none | name and role only |
| `settings.setup_status` | read | none | totals and the open required steps |
| `settings.propose_department` | write | `{name, tagline?}` | an approval request; creates on approve |

Not offered to agents, by design: roles, invites, sessions, passwords, modules, models, danger zone and anything that
reads or changes a secret. A registry test asserts this list.

## 8. Build items

Keys column: `fakes` means fully testable with `FOS_FAKES`; `live` names the key a one-off live check needs.

| Id | Item | Done when | Keys |
|---|---|---|---|
| M12-B01 | Permission registry (`platform.Route`), matrix builder, role-order helper, public route list | `go test ./internal/founderos/platform -run 'TestRouteNeedsMinRole\|TestUnregisteredFosRouteFails'` | fakes |
| M12-B02 | Migrations 170 and 171 with RLS | migration test plus the tenancy suite on the 5 tables; `TestFreshInstallSettingsBlank` (no profile, departments or invites rows) | fakes |
| M12-B03 | Profile service, logo upload, upstream name write | `go test ./internal/founderos/settings -run 'TestProfileValidation\|TestLogoSniffedType\|TestWorkspaceNameParity'` | fakes |
| M12-B04 | Members: list, role change, removal, member activity | `-run 'TestRoleChangeRules\|TestLastOwnerProtected\|TestRoleColumnsAgree'` | fakes |
| M12-B05 | Invite links: create, peek, redeem, revoke | `-run 'TestInviteStoredAsSHA256\|TestInviteRedeemOnceConcurrent\|TestInviteExpired404\|TestInviteRoleCeiling\|TestInviteEmailBinding\|TestInvitePeekNoOracle'` | fakes |
| M12-B06 | Security: sessions, revoke, revoke others, sign out everywhere, password change | `-run 'TestSessionListNoToken\|TestRevokeOtherUsersSession404\|TestPasswordChangeRevokesOthers\|TestPasswordRateLimit\|TestGoogleOnlyPassword409'` | fakes |
| M12-B07 | Appearance store in `user_settings.custom_settings`, cookie mirror on PUT | `-run TestAppearanceRoundTrip` | fakes |
| M12-B08 | Modules: `fos_modules`, `platform.RequireModule` (404 when off), locked set `home`, `settings`, `connections` | `-run 'TestModuleOffRoutes404\|TestLockedModule409\|TestModuleOffHidesAgentTools'` | fakes |
| M12-B09 | Departments CRUD, reorder, colour enum, delete with references | `-run 'TestDepartmentSlugUnique\|TestDepartmentDeleteReferenced409\|TestNoDepartmentSeed'` | fakes |
| M12-B10 | Model settings and `llm` resolution hook (workspace, then install env, then default) | `-run 'TestModelResolutionOrder\|TestModelUnknown422'` | fakes; live `ANTHROPIC_API_KEY` for the model list |
| M12-B11 | Onboarding state machine and the scan job | `-run 'TestOnboardingOrder\|TestScanProfileFromGmailFixture\|TestScanNeverSendsBodies\|TestScanMetered\|TestScanNotConfigured503'` | fakes; live Google account, OAuth client and `ANTHROPIC_API_KEY` |
| M12-B12 | Bring-up registry, evaluation, marks, sticky completion | `-run 'TestChecklistTicksItself\|TestAutoStepCannotBeMarked\|TestCompletionSticky'` | fakes |
| M12-B13 | Danger zone: leave, transfer, delete with teardown job | `-run 'TestDeleteNeeds412\|TestTeardownOrderAndIdempotent\|TestDeleteBlockedByReservation'` | fakes (MIOSA, OE, CINTEL fakes record calls) |
| M12-A01 | Contract for §5.2 and §5.3 plus the upstream routes of §5.5 | `scripts/fos/contract-check` green; `npm run api:gen` clean diff | fakes |
| M12-A02 | Agent tools of §7 | `-run TestSettingsToolsClassesAndDenyList` | fakes |
| M12-U01 | Settings frame on the `settings` block, tab routes, role-disabled controls | `web/tests/e2e/settings-frame.spec.ts` (each tab route renders; member sees disabled controls with reasons) | fakes |
| M12-U02 | Workspace tab | `settings-workspace.spec.ts` (save bar survives tab switch; module off removes sidebar item and its route 404s; empty departments state) | fakes |
| M12-U03 | People tab and New invite dialog | `settings-people.spec.ts` (link shown once; second load has no link; revoke) | fakes |
| M12-U04 | Models tab | `settings-models.spec.ts` (Not set up with Set up link when `llm` is forced off) | fakes |
| M12-U05 | Appearance tab and the pre-paint script in `web/index.html` | `appearance-prepaint.spec.ts`: with the main bundle request aborted, `<html data-ground data-accent>` match the cookie | fakes |
| M12-U06 | Notifications tab | `settings-notifications.spec.ts` | fakes |
| M12-U07 | Security tab | `settings-security.spec.ts` (revoke a second browser context's session; it is signed out) | fakes |
| M12-U08 | Setup tab | `settings-setup.spec.ts` (fake `llm` key goes live, step flips to Checked without a reload) | fakes |
| M12-U09 | Danger zone | `settings-danger.spec.ts` (412 dialog text names the counts; typed confirm required) | fakes |
| M12-U10 | `/welcome` onboarding | `onboarding.spec.ts` (register, workspace, Gmail fixture scan, confirm profile, department from a suggestion, keys, done) | fakes |
| M12-U11 | `/join/:token` | `invite-accept.spec.ts` (second user accepts once; reuse shows the dead-link empty state; token gone from history) | fakes |
| M12-U12 | Honesty coverage for Settings routes | `honesty.spec.ts` covers every `/settings/*` route, `/welcome` and `/join` | fakes |

## 9. Tests

- Go: `internal/founderos/settings/*_test.go` (names above), plus the tenancy suite on every §5.2 route and the
  public-list check for §5.3.
- Contract: response-shape samples for every route; `token` and `password` absent from every schema except request
  bodies.
- Security checks: a log-capture test runs invite create, redeem and password change and asserts no token, secret or
  password text appears in slog output or `fos_idempotency.response_body`.
- Web: vitest for the zod schemas, the step-rail state and role-gating helpers; the Playwright files above.
- Smoke: every Settings route renders on a fresh workspace with no console errors.

## 10. Out of scope

- Custom roles, per-resource ACLs, org-level roles, teams.
- MFA (upstream has none), SSO, SCIM.
- Upstream conversational onboarding (OSA), its starter-app generation and its Groq profile agent.
- Writing the business profile into the brain (M07 reads `GET /settings/profile` if it wants it).
- Currencies other than USD, workspace export, encryption-key rotation.

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Upstream's profile agent is hard-wired to Groq and bypasses metering | Reuse only the Gmail scan; the profile runs through `llm.Run` (§6.9) |
| Q2 | Upstream invites store plain-text tokens | `fos_invites` with SHA-256 link tokens; upstream invite routes stay for the Svelte app only |
| Q3 | Invites on a local-only stack (SPEC Q1) | The link is `founderos://join/<token>` and works only for an app pointed at this install's API (`FOUNDEROS_API_URL`). The dialog says so |
| Q4 | Open sign-up after the first user | Upstream behaviour kept (changing it would touch a fourth upstream file); logged in `BLOCKERS.md` as a security follow-up |
| Q5 | Can Connections be switched off | No. Every Set up link points at it, so it is locked on with Home and Settings |
| Q6 | Ground value name | Stored as `system` (SPEC §6.6); mapped to the library's `auto` at the `AppearanceProvider` boundary |
| Q7 | bcrypt cost | 12 for new hashes (SECURITY.md); upstream sign-in verifies any cost |
| Q8 | Department colours | `colour_token` is one of the library's `chart-1` to `chart-5`; colours repeat past five |
