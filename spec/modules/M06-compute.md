# M06 Compute

> Read with `SPEC.md` §8.1: the cross-module rulings there override this file where they conflict (2026-11-22).

Version 1, 2026-11-22. Phase P2 for items marked `thin`, P6 for the rest. Library waves W3 (thin screens) and W5 (full screens). Depends on platform (SPEC §6, §7.1), M10 (the Compute connection state), M11 `ledger` (budgets inside the spend gate) and M05 `core` (tool registry). M02 Studio (P3) builds on the thin Go interface in §5.4.

## 1. Purpose and done

One registry of every machine a workspace can put work on: cloud computers (full Linux desktops), cloud sandboxes (headless VMs) and the owner's own Macs. People and agents make, start, stop, resize, view and assign them. Every action that costs money states its cost first, passes the spend gate and runs exactly once. Go is the only caller of MIOSA (SPEC §4.1); Macs call Go, never the other way round.

Done when:
- every registry row matches MIOSA within one poll cycle, in FounderOS status words (§4.1);
- every lifecycle action answers `412 confirm_required` with a cost or loss statement before it runs, takes an `Idempotency-Key`, runs once, and is refused at a hard-stop budget;
- the desktop viewer shows a running computer inside the app and renews its link before expiry without a reload;
- a Mac added from the app sends its first heartbeat within 30 s and shows Running; revoking its token takes it offline on its next beat;
- M02 can create, wake, run commands on, copy files to, and put to sleep a studio worker through §5.4;
- with no key, cloud parts show Not set up with a Set up link while Macs keep working; with `FOS_FAKES=miosa` every test passes and nothing shows as live.

**UI wording.** X02 bans "MIOSA" in UI text. The UI says FounderOS Compute, Cloud computer, Cloud sandbox and Mac. A provider error is shown in MIOSA's own words with the vendor name replaced by "FounderOS Compute", as GladOS does (`gp:lib/compute/miosa.ts`).

## 2. Sources

| What | Where | Used for |
|---|---|---|
| MIOSA API and SDK | research/05 §3.1 to §3.9; SDK `src/resources/{computers,computer,sandboxes,exec,files,desktop,computer-auto-stop}.ts`, `open-computers/{index,hosts,types}.ts` | paths, statuses, sizes, TTL, exec, files, embed, auto-stop, BYOC |
| GladOS Compute | research/02 §2.9, Q3; `gp:lib/compute/controls.ts`, `miosa.ts` | controls, confirm copy, honest rate text, embed renewal, resize id change, states |
| GladOS Studio Editors | research/02 §2.4, Q1 (wake, idle pause, keepalive), §5 items 10, 11, 21 to 23 | presets, wake and idle rules, spend card, heartbeat |
| BusinessOS compute | research/01 §5.11, §2.5 | `miosa-go` v0.5.1 method set; upstream `/computer` is one computer per install and is not used |
| Glass library | library SPEC §11.0, §14.2, §17, §18 | exact item names and waves |

## 3. Screens

Thin screens use W1 to W3 items only. P6 upgrades them with W4 and W5 items. A missing library item follows SPEC §0 (build hooks and routes, log `waiting on library item <name> (wave Wn)`).

### 3.1 `/compute` list (`thin`, upgraded in P6)

| Region | Content | Library items |
|---|---|---|
| Header | title Compute; actions Add a Mac (`thin`, member+), Make a computer (P6, admin+) | `page` (W2), `button` (W1) |
| Summary | Running, Burn now (`$1.20/h`, or "Rate not given for 2"), Asleep, Macs online | `stat` (W3), `hover-card` (W3) explains each number's source |
| Source line | FounderOS Compute state: Live, Fake, Not set up plus Set up, or Error with the reason; "Read 12 s ago" | `badge` (W2), `error-line` (W2), `tooltip` (W2) |
| Filters | All, Cloud computers, Cloud sandboxes, Macs; status. P6 adds tags and assigned-to | `toggle-group` (W2), `select` (W2); P6 `chip` (W3), `combobox` (W4) |
| List | name (plus "Studio worker" tag), kind, status (raw status and reason in a tooltip), size, assigned to, rate, time left (sandboxes), last seen (Macs), row menu | thin `table` (W2), `avatar` (W2), `dropdown-menu` (W2); P6 `data-table` (W4) |
| Row menu | Open, Start, Stop, Restart, Pause, Resume, Extend; P6 Resize, Assign, Delete. Disabled items show the server's reason (`actions_allowed`) | `dropdown-menu` (W2), `tooltip` (W2) |
| Confirm | the 412 statement (§3.7) | `alert-dialog` (W2) |

States:
- `loading` (`skeleton` rows); `ready`; `empty`: "No computers yet. A new one shows here as soon as it's made." with Add a Mac and Make a computer.
- `not_configured`: the cloud part shows Not set up plus a Set up link to `/connections#compute`; Macs still list and work.
- `error`: `error-line` "FounderOS Compute didn't answer: <reason>" with Retry; rows from the last good poll stay, marked "Last read 4 min ago". `partial`: a failed sandbox list puts the `error-line` over the sandbox rows only (GladOS `sandboxesError`).
- Fakes on: the source badge reads Fake, never Live.

### 3.2 `/compute/$computerId` computer (`thin`, tabs added in P6)

| Region | Content | Library items |
|---|---|---|
| Header | name, kind, status, rate line, assigned to, actions | `typography` (W2), `badge` (W2), `glow` (W3) on running; thin `button` (W1); P6 `button-group` (W4) |
| Tabs | Desktop (cloud computers), Details; P6 adds Activity, Files, Terminal | `tabs` (W2) |
| Desktop | the live viewer frame with Reconnect, Full screen and Open in a window. Renewal is silent (§6.3) | `card` (W1), `spinner` (W2); P6 `aspect-ratio` (W4) |
| Details | size and resources, template, region, made by and when, provider id (copy), rate with its source, TTL left with Extend, preview URLs (sandboxes) | `item` (W2), `hover-card` (W3), `progress` (W3) for TTL left |
| Assignment | thin: read only. P6: edit | thin `item` (W2); P6 `combobox` (W4) |
| Auto-stop | idle minutes; Always on (admin+) | `number-field` (W3), `switch` (W2) |
| Worker (Macs and studio workers) | token "ending 4f2a, made 2026-11-22", Rotate, Revoke; the last 40 heartbeats; caps; failing self-checks; bundle version | `item` (W2), `tick-strip` (W3), `chip` (W3), `alert-dialog` (W2) |
| Tags (P6) | add or remove | `chip` (W3), `input` (W2) |
| Activity (P6) | status changes and actions: who, when, result, the provider's reason | `timeline-strip` (W4), `table` (W2) |
| Files (P6) | browse `/workspace`; download; upload | `file-tree` (W5), `button` (W1), `progress` (W3) |
| Terminal (P6, manager+) | interactive shell over the exec relay (§5.2) | `terminal` (W5) |

States:
- `loading`, `error`, `ready`; not found (404): "No computer here."
- `not_configured`: registry facts still show; cloud actions are disabled with "FounderOS Compute isn't set up" plus a Set up link.
- Viewer: `idle`, `loading` ("Opening the desktop..."), `ready`, `error` (the reason, plus Reconnect). Not live: "This computer is <status>. Start it to see its desktop here." with Start. Sandboxes have no Desktop tab.
- Macs and workers: "Waiting for its first heartbeat"; "Offline, last seen 2 h ago"; worker not answering (a cloud studio worker running with no beat for 45 s).
- Gone: "Deleted on 2026-11-22", read only. Superseded: "Replaced by <name> when it was resized on 2026-11-22", with a link.

### 3.3 Make a computer (P6, admin+): `dialog` at `/compute?make=1`

- **Form:** kind (Cloud computer or Cloud sandbox, `toggle-group` W2), name (`input` W2), template from the catalog (`select` W2), size with resources and a rate hint (`radio-group` W2), Studio worker preset (Light, Standard, Heavy render, `toggle-group`), TTL for sandboxes (1 hour, 4 hours, 1 day, `toggle-group`), idle auto-stop (`number-field` W3), assign to (`combobox` W4), tags (`chip` W3).
- **Confirm:** the 412 statement in an `alert-dialog`. **Making:** `progress` (W3) with "Making it, about 30 to 50 s", then the new computer's page.
- **States:** not configured (no dialog; the button becomes Set up); `budget_exceeded` (`alert` W2 with the server's sentence and a link to `/usage/budgets`); provider refused (`error-line`, e.g. "Not enough compute credits").

### 3.4 Add a Mac (`thin`, member+): `dialog` at `/compute?add=mac`

- **Tabs** (`tabs`): This Mac (Electron only, hidden in a plain browser) and Another Mac. Name in an `input`.
- **Make token** shows the token once in a `code-block` (W3) with copy and "You won't see this again". This Mac: Install runs the preload bridge (§6.4) under a `progress` (W3) bar. Another Mac: the install command in a `code-block`. Then a `spinner`, "Waiting for its first heartbeat", which turns into a Running `badge`.
- **States:** loopback-only API (the Another Mac tab shows an `alert`, "FounderOS only listens on this Mac, so another Mac can't reach it yet", linking to SETUP); no second showing of a token (re-opening offers Rotate); 20 machines reached (409 with the reason).

### 3.5 Import from the account (P6, owner): `sheet` at `/compute?import=1`

A `table` with a `checkbox` (W2) per cloud resource on the install's account that carries no `fos_workspace_id` tag. Columns: name, kind, status, size. Import tags each one and registers it. States: none found (`empty`), not configured, error.

### 3.6 Computer picker (`thin`): the `computer-picker` block (W3)

Used by Studio (Begin edit, queue Move to), the agent form (M05) and Make a computer. Data comes from `GET /compute/picker`, mapped to the block's props as its library item spec defines. "Any free machine" comes first. Each option shows name, status, the rate text (or "Your Mac, no FounderOS charge") and whether it takes work, or why not: "Offline 2 h", "Bundle out of date", "Can't grade", "Asleep, wakes on demand".

States: no machines (`empty` with Add a Mac); cloud not configured (Macs only, plus Set up); error.

### 3.7 Confirm statements (ported words, GladOS `controls.ts`)

The rate line: "Billed at <X credits/h (about $Y/h)> while it runs.", or without a rate, "FounderOS bills it by the hour while it runs; it hasn't reported this one's rate." The budget line appears when a matching budget is at or over its alert level: "Studio budget: $48.20 of $50.00 used this month."

| Action | Title | Lines | Danger |
|---|---|---|---|
| create | Make <name>? | "<template>, <size>, live for <TTL> unless extended." (sandbox) or "<template>, <size>." (computer); rate hint from a same-size machine on the account, else "No <size> machine on this account has reported a rate yet." | no |
| start | Start <name>? | rate line | no |
| restart | Restart <name>? | "Anything running on it is interrupted. It keeps billing while it runs." | no |
| stop | Stop <name>? | "It keeps its disk. Running processes and memory are lost. Billing stops until it's started again." Always on: "Anything it serves goes offline." | no |
| pause | Pause <name>? | "It keeps its disk and memory and can be resumed." plus the paused rate, or "Paused sandboxes bill a small storage rate." | no |
| resume | Resume <name>? | rate line | no |
| extend | Extend <name>? | "Its time to live is reset to <1 hour, 4 hours or 1 day> from now." plus the rate line | no |
| resize | Resize <name> to <size>? | "New rate: <X>, or Rate not given." If it may recreate: "If it can't change size live, FounderOS makes a new copy from its disk with a new id. The old copy stays paused and bills storage until you delete it." | no |
| delete | Delete <name>? | "It's deleted with its disk. This can't be undone." | yes |

### 3.8 Screen context (SPEC §7.5)

- `/compute`: counts by status, the filter, the selected ids.
- `/compute/$id`: `{id, name, kind, role, status, rate_text, assigned, ttl_left}`.

## 4. Data

### 4.1 Status words

| UI word | `status` | Cloud computer (raw) | Cloud sandbox (raw) | Mac |
|---|---|---|---|---|
| Making | `making` | `provisioning`, `creating` | `provisioning` | |
| Starting | `starting` | `starting` | | |
| Running | `running` | `active`, `running` | `running` | a heartbeat within 45 s |
| Stopping | `stopping` | `stopping` | | |
| Asleep | `asleep` | `paused` | `paused` | |
| Stopped | `stopped` | `stopped` | `stopped` | |
| Waiting for first heartbeat | `waiting` | | | registered, never beat |
| Offline | `offline` | | | last beat over 45 s ago |
| Error | `error` | `error` | `error` | |
| Gone | `gone` | `destroyed`, or missing from 2 polls and `GET` answers 404 | same | token revoked |
| Reported as <raw> | `unknown` | any other value | any other value | |

`making`, `starting` and `stopping` are transitional (§6.2 track job). `worker_online` is computed: a live token with a heartbeat within 45 s.

### 4.2 Kinds, sizes, templates, presets

- **Kinds:** `miosa_computer` (template `miosa-desktop` default, or `miosa-sandbox`); `miosa_sandbox` (templates `miosa-sandbox`, `nextjs`, `nextjs-postgres`, `fastapi-auth`, `static-html`, read live from the template list when it parses); `own_machine`. **Roles:** `general`, `studio_worker`.
- **Sizes:** `xs` 1 vCPU / 2 GB / 10 GB, `small` 2 / 4 / 10, `medium` 4 / 8 / 20, `large` 8 / 16 / 40, `xl` 16 / 32 / 80, from the SDK sandbox contract; sandbox resize sends `cpu_count` and `memory_mb` from it. For computers the mapping is UNVERIFIED, so the UI shows their resources only when `GET /compute/sizes` returns them. `micro`, `tiny` and `quad` aren't offered (resources unknown, GladOS `editor-sizes.ts`).
- **TTL:** 60 to 86,400 s (MIOSA answers 422 above 1 day). Choices 1 hour, 4 hours, 1 day; create default 4 hours.
- **Studio worker presets** (code constants, not rows): Light = `small`, Standard = `medium`, Heavy render = `large`. GladOS's Grade preset is dropped: SPEC Q6 gives grading only to a registered Mac with Resolve.
- **Names:** display name 1 to 60 characters. Provider name `fos-<first 8 hex of workspace id>-<slug>`, matching `^[a-z0-9][a-z0-9-]{0,62}$`; the prefix is the workspace tag fallback when sandbox `metadata` isn't accepted (UNVERIFIED).

### 4.3 Tables (migrations 174 to 178; 179 is held in reserve)

Every table has `workspace_id uuid not null references workspaces(id) on delete cascade`, RLS enabled and forced, the SPEC §6.2 policy, and an index led by `workspace_id`.

| Migration and table | Columns and constraints |
|---|---|
| 174 `fos_computers` | see the column table below |
| 175 `fos_worker_tokens` | `id uuid pk`, `computer_id uuid not null` → `fos_computers` cascade, `token_hash bytea not null` (SHA-256), `hint text` (last 4), `created_by text`, `created_at`, `last_used_at`, `revoked_at null`, `revoked_reason text null`; unique `(workspace_id, token_hash)`; unique partial `(computer_id) where revoked_at is null` (one live token per machine) |
| 176 `fos_computer_status_log` | `id bigserial`, `computer_id` → cascade, `at`, `from_status`, `to_status`, `provider_status`, `reason`, `source` check `poll|track|webhook|action|heartbeat|sweep`; index `(workspace_id, computer_id, at desc)`; rows older than 90 days are deleted daily |
| 177 `fos_compute_actions` | see the column table below |
| 178 `fos_compute_webhook_inbox` | `id bigserial`, `delivery_id text`, `event text`, `provider_id text`, `payload jsonb` (≤ 64 KB), `received_at`, `processed_at null`, `error null`; unique `(workspace_id, delivery_id)`. A delivery whose workspace can't be resolved is logged and dropped, never stored without a workspace |

`fos_computers` (174):

| Column | Type and rule |
|---|---|
| `id` | `uuid pk` |
| `kind` | check `miosa_computer|miosa_sandbox|own_machine` |
| `role` | check `general|studio_worker`, default `general` |
| `name` | text, 1 to 60 |
| `provider_id`, `provider_name` | text null (null for Macs) |
| `provider_prev_ids` | `text[]` default `{}` (ids before a resize recreate) |
| `superseded_by` | `uuid null` → `fos_computers` |
| `template`, `size`, `region` | text null; size check in §4.2 |
| `cpu_count`, `memory_mb`, `disk_gb` | int null, only when MIOSA or the heartbeat reports them |
| `status` | §4.1 words |
| `provider_status`, `status_reason` | text null (`status_reason` is MIOSA's words, scrubbed) |
| `status_at` | timestamptz |
| `assigned_kind` | check `none|agent|studio|person`, default `none` |
| `assigned_id` | text null; check: set for `agent` and `person`, null otherwise |
| `cost_cents_per_hour`, `paused_cents_per_hour` | `numeric(10,2) null` |
| `rate_source` | check `sandbox_usage|sessions|pricing` null |
| `rate_at` | timestamptz null |
| `ttl_expires_at` | timestamptz null |
| `always_on` | bool, default false |
| `idle_stop_min` | int, check 5 to 1,440; default 15 for studio workers, 30 otherwise |
| `auto_off_since` | timestamptz null (FounderOS woke it for work) |
| `last_seen_at` | timestamptz null |
| `caps` | `text[]` (`edit|train|render|grade|post`, from the heartbeat) |
| `bundle_version` | text null |
| `self_check` | jsonb null `{ok, failing[]}` |
| `running_job_id` | uuid null (M02 owns the job) |
| `platform`, `hostname` | text null (Macs) |
| `tags` | `text[]`, ≤ 20, each `^[a-z0-9][a-z0-9-]{0,31}$`, GIN index |
| `created_by_kind`, `created_by` | `user|agent|system`, plus the id |
| `created_at`, `updated_at`, `deleted_at` | timestamps |

Indexes: unique partial `(workspace_id, kind, provider_id) where provider_id is not null and deleted_at is null`; `(workspace_id, status)`; `(workspace_id, assigned_kind, assigned_id)`.

`fos_compute_actions` (177):

| Column | Type and rule |
|---|---|
| `id` | `uuid pk` |
| `computer_id` | `uuid null` (null on create until the row exists) |
| `action` | check `create|start|stop|restart|pause|resume|extend|resize|delete|wake|sleep|keepalive` |
| `params` | jsonb |
| `actor_kind`, `actor_id` | `user|agent|system`, plus the id |
| `confirmed_statement` | text (the 412 lines the person saw) |
| `approval_id` | uuid null → `fos_approvals` |
| `reservation_id` | uuid null → `fos_spend_reservations` |
| `idempotency_key` | text null |
| `estimate_cents` | int null |
| `state` | check `queued|sent|done|failed` |
| `provider_request_id`, `error_code`, `error_message` | text null |
| `created_at`, `sent_at`, `finished_at` | timestamps |

Indexes: unique partial `(workspace_id, action, idempotency_key) where idempotency_key is not null`.

**Agent assignment and M05.** Assigning to an agent sets `fos_computers.assigned_*`, and in the same transaction sets `fos_agents.computer_id` (M05) through M05's store interface. Unassigning clears it when it pointed here. One agent may hold several computers; `computer_id` is the latest.

## 5. API

Everything in §5.2 is under `/api/v1/fos/compute`, behind `RequireWorkspace`. Errors follow SPEC §6.3. `Idempotency-Key` is required (400 `idempotency_key_required`) on create, delete and every action. Every route declares `x-action-class`.

### 5.1 Confirm and errors

- **412 body:** a call without a valid `confirm_token` answers `{error: {code: "confirm_required", message, detail: {title, lines[], confirm_label, danger, estimate_cents|null, rate_cents_per_hour|null, rate_text, budget_line|null, confirm_token, expires_at}}}`.
- **Token:** HMAC-SHA256 (`SECRET_KEY`) over workspace, computer, action, params hash, estimate and rate, valid 10 min. A changed rate, estimate or param means a new 412, so a confirmation binds to the exact cost the person saw.
- **Who approves:** a person's confirmed call is its own approval (the action row keeps `confirmed_statement` and the actor). An agent's call goes through the M05 tool gate: a `fos_approvals` row (`kind=compute.<action>`) that runs once on approve (SPEC §6.10).
- **Error codes:**

| Code | Status | When |
|---|---|---|
| `budget_exceeded` | 409 | the gate's sentence, from M11 |
| `state_conflict` | 409 | e.g. "It's already running", or "FounderOS Compute can't pause a computer. Stop keeps its disk." |
| `not_live` | 409 | the action needs a running machine |
| `wrong_kind` | 409 | e.g. "Cloud sandboxes have no desktop"; "Macs take work by pulling it, so FounderOS can't run commands on one" |
| `live_spend_off` | 409 | a money action with `FOS_LIVE_SPEND_OK` unset while a real key is present |
| `not_assigned` | 403 | an agent acting on a computer not assigned to it |
| `provider_refused` | 422 | MIOSA 402 ("Not enough compute credits"), 422 (TTL) or other refusals, with MIOSA's words |
| `miosa_error` | 502 | `detail: {provider_status, provider_code, request_id}` |
| `viewer_host_refused` | 502 | the viewer link's host isn't allowed |
| `not_configured` | 503 | `setup: "/connections#compute"` |
| `path_refused` | 400 | traversal, or a path outside `/workspace` |

### 5.2 Routes

| Route | Body or query | Response | Role | Class, phase |
|---|---|---|---|---|
| `GET /computers` | `?kind=&status=&role=&assigned_kind=&assigned_id=&tag=&limit=&cursor=` | `{items: Computer[], next_cursor, source: Source}` | member | read, `thin` |
| `GET /computers/:id` | | `Computer` with `worker`, `preview_urls[]` | member | read, `thin` |
| `POST /computers` | `{kind, name, size, template?, ttl_sec?, idle_stop_min?, always_on?, role?, preset?, assign?: {kind, id?}, tags?, confirm_token?}` | 201 `Computer` (status `making`); 412 | admin | spend, P6 (Go `CreateSandbox` is `thin`, §5.4) |
| `PATCH /computers/:id` | `{name?, tags?, idle_stop_min?, always_on?}` | `Computer` | manager; `always_on` admin | write; idle and always-on `thin`, rest P6 |
| `POST /computers/:id/actions/:action` | `action` is `start|stop|restart|pause|resume|extend|resize`; body `{ttl_sec?, size?, allow_recreate?, confirm_token?}` | 202 `{action_id, computer}`; 412 | §5.6 | spend; `resize` P6, the rest `thin` |
| `DELETE /computers/:id` | `{confirm_token?}` | 202 `{action_id}`; 412 | admin | destroy, P6 |
| `PUT /computers/:id/assignment` | `{kind: none|agent|studio|person, id?}` | `Computer` | manager | write, P6 |
| `GET /computers/:id/viewer` | | `{url, host, expires_at, renew_at}`, never cached | §5.6 | read, `thin` |
| `GET /computers/:id/history` | `?limit=&cursor=` | `{items: (StatusChange|Action)[], next_cursor}` | member | read, P6 |
| `POST /computers/:id/exec` | `{command (≤ 4,000), timeout_sec (1 to 600)}` | `{exit_code, stdout, stderr, truncated, duration_ms}`; output capped at 1 MB | manager | write, P6 |
| `GET /computers/:id/exec/stream` | WebSocket; client frames `{type: stdin|resize|close, data?, rows?, cols?}` | frames `stdout`, `stderr`, `exit`, `error`, `close` | manager | write, P6 |
| `GET /computers/:id/files` | `?path=` | `{items: [{name, path, size, is_dir, modified_at}]}` | manager | read, P6 |
| `GET /computers/:id/files/content` | `?path=` | byte stream | manager | read, P6 |
| `PUT /computers/:id/files/content` | `?path=`, raw body ≤ 2 GB | 201 `{path, size}` | manager | write, P6 |
| `POST /machines` | `{name, platform: "macos"}` | 201 `{computer, token, install: {api_url, reachable, command}}`; the token is shown once | member (assigned to self) | write, `thin` |
| `POST /computers/:id/token` | | 201 `{token, hint}` (rotate; the old token is revoked) | admin or assignee | write, `thin` |
| `DELETE /computers/:id/token` | | 204 | admin or assignee | write, `thin` |
| `GET /picker` | `?for=studio|agent&agent_id=&needs=edit|render|grade|train|post` | `{options: PickerOption[], source}` | member | read, `thin` |
| `GET /summary` | | `{running, asleep, stopped, macs_online, macs_total, burn_cents_per_hour|null, unknown_rate_count, source}` | member | read, `thin` (M01 reads it) |
| `GET /catalog` | | `{sizes, templates: {computer, sandbox}, ttl_choices, presets, rates: {<kind>: {<size>: cents|null}}}` | member | read, P6 |
| `GET /import` | | `{items: [{provider_id, kind, name, status, size}]}` | owner | read, P6 |
| `POST /import` | `{provider_ids[] (≤ 50)}` | `{imported: Computer[]}` | owner | write, P6 |

**Shapes:**
- `Computer`: `{id, kind, role, name, status, status_text, provider_status, status_reason, status_at, size, resources|null, template, region, assigned: {kind, id, label}|null, rate: {cents_per_hour|null, paused_cents_per_hour|null, text, source, at}, ttl_expires_at, always_on, idle_stop_min, auto_off, last_seen_at, worker_online|null, caps[], bundle_version, self_check, tags[], superseded_by, created_by, created_at, actions_allowed: [{action, allowed, reason|null}]}`.
- `Source`: `{state: live|fake|not_set_up|error, error?: {message, request_id}, read_at}`. `PickerOption`: `{id|"any", name, kind, status, status_text, rate_text, takes_work, reason|null, caps[]}`.

### 5.3 Worker and hook routes (token or signature auth, no session)

SPEC §6.2 puts `RequireWorkspace` on every `/api/v1/fos/**` route, and these callers have no session. So they live in their own groups, registered by the same `founderos.RegisterRoutes`. The tenancy suite gets a token variant: a token for workspace A gets 401 on B's machines.

| Route | Auth | Body | Response | Phase |
|---|---|---|---|---|
| `POST /api/v1/fos-worker/heartbeat` | `Authorization: Bearer fosw_...` | `{hostname, platform, arch, watcher_version, bundle_version, self_check: {ok, failing[]}, caps[], running_job_id|null, resources: {cpu_count, memory_mb, disk_free_gb}}` | `{computer_id, status, next_beat_ms: 15000, server_time}`; 401 `token_invalid` or `token_revoked`; 429 above 1 request per second | `thin` |
| `GET /api/v1/fos-worker/install.sh` | none (static script, no secrets) | | shell script that reads the token from stdin | `thin` |
| `POST /api/v1/fos-hooks/miosa` | signature (§6.6) | MIOSA delivery | 204; 401 bad signature; 404 while disabled | P6 |

- **Token:** `fosw_<workspace id, 32 hex>_<32 random bytes, base64url>`. `compute.WorkerAuth` parses the workspace id, opens `WithWorkspaceTx` on it, then looks up the hash under RLS: no cross-workspace query, no bypass.
- **Shared with M02:** `WorkerAuth` is exported; M02 registers `claim`, `progress` and `versions` under `/api/v1/fos-worker/` with it.

### 5.4 Go interface for other modules (`compute.Service`, `thin`)

| Method | Use | Rules |
|---|---|---|
| `Get(ctx, id)`, `List(ctx, filter)`, `Picker(ctx, for, needs)` | M01, M02, M05, M09 | read |
| `CreateSandbox(ctx, Actor, SandboxSpec{Name, Size or Preset, TTL, Role, Assign})` | M02 Studio worker setup | spend gate, Idempotency-Key from the caller; metadata tag; non-public visibility |
| `MintWorkerToken(ctx, computerID)` | M02 boot of a cloud worker | returns the token once; M02 writes it into the box over `Files.Put` |
| `Wake(ctx, Actor, computerID)` | M02 when a job is queued | resume if asleep, start if stopped, wait up to 240 s for `running`, set `auto_off_since`; spend gate as the job's actor |
| `Sleep(ctx, computerID, reason)` | idle job, M02 | pause a sandbox or stop a computer; never when `always_on` |
| `Exec(ctx, Actor, computerID, cmd, timeout)` | M02 boot, M05 dispatch | cloud only (`wrong_kind` for Macs); output capped at 1 MB |
| `Files.Put(path, io.Reader)`, `Files.Get`, `Files.List` | M02 bundle upload and outputs | under `/workspace`; sandbox writes go in 6 MB pieces (the MIOSA limit is 8 MB base64 per write) |
| `Do(ctx, Actor, computerID, action, params, confirm)` | every action | the same path as the API (§6.7) |

### 5.5 SSE events (topic `compute`)

| Type | Data |
|---|---|
| `computer.created` | `{computer}` |
| `computer.updated` | `{id, fields[]}` |
| `computer.status` | `{id, from, to, provider_status, reason}` |
| `computer.id_changed` | `{id, old_provider_id, new_provider_id, left_behind_id}` |
| `computer.deleted` | `{id}` |
| `action.finished` | `{action_id, computer_id, action, state, error?}` |
| `worker.online`, `worker.offline` | `{id, last_seen_at}` (only on change, never per beat) |

### 5.6 Permission matrix

"Own" means `assigned_kind=person` and `assigned_id` is the caller.

| Action | member | manager | admin | owner |
|---|---|---|---|---|
| List, get, summary, picker, history | yes | yes | yes | yes |
| Viewer; start, stop, restart, pause, resume | own | yes | yes | yes |
| Extend, resize, create, delete, always on | | | yes | yes |
| Rename, tags, idle minutes, assign | | yes | yes | yes |
| Exec, files, terminal | | yes | yes | yes |
| Add a Mac | yes (assigned to self) | yes | yes | yes |
| Rotate or revoke a token | own Mac | | yes | yes |
| Import | | | | yes |

## 6. Jobs, integrations, env, metering and spend

### 6.1 MIOSA client (`internal/founderos/miosa`, X14 extended)

- REST, with shapes pinned by recorded fixtures (`testdata/miosa/*.json`). Method names follow upstream `miosa-go` where they overlap (`ListComputers`, `GetComputer`, `CreateComputer`, `DeleteComputer`, `StartComputer`, `StopComputer`, `ExecInVM`, `GetCreditBalance`, `GetStreamToken`), so a later switch is mechanical; one adapter holds every shape fix.
- Retries 429, 500, 502, 503 and 504 three times with backoff, honouring `Retry-After`; timeout 30 s; every request id logged; the first live call per endpoint goes into `BUILD-LOG.md` (SPEC §14 R3).

| Go method | MIOSA call | Notes |
|---|---|---|
| `ListComputers` | `GET /computers?page=&per_page=100` | accepts `{total, computers}` (live, 2026-10-07) and `{data}` (SDK 2.0.6) |
| `GetComputer` | `GET /computers/:id` | |
| `CreateComputer` | `POST /computers {template_type, name, size, visibility, metadata: {fos_workspace_id, fos_computer_id}}` | Idempotency-Key; `xlarge` is sent as `xl` |
| `UpdateComputer` | `PATCH /computers/:id {name, metadata}` | rename, import tagging |
| `DeleteComputer` | `DELETE /computers/:id` | |
| `StartComputer`, `StopComputer`, `RestartComputer` | `POST /computers/:id/{start,stop,restart}` | there's no computer pause in 2.0.6: 409 `state_conflict` |
| `ResizeComputer` | `POST /computers/:id/resize {size}` | if a new id comes back, handled as for sandboxes |
| `ComputerEmbed` **(live check)** | `GET /computers/:id/embed` → `embed_url|desktop_url|raw_desktop_url`, `expires_at`, `ttl_seconds` | primary |
| `GetStreamToken` **(live check)** | `POST /computers/:id/stream-token` | fallback if `embed` won't frame |
| `GetAutoStop`, `SetAutoStop` | `GET`/`PATCH /computers/:id/auto-stop {seconds}` | 0 disables |
| `ExecInVM` | `POST /computers/:id/exec {command, timeout}` | |
| `ExecStream` | WS `/computers/:id/exec/stream`, subprotocol `miosa-exec-v1`, Bearer in the header | the key never reaches the browser |
| `ComputerFiles` | `/computers/:id/files` (list, download, upload, write, mkdir) | |
| `ListSandboxes`, `GetSandbox` | `GET /sandboxes?limit=50`, `GET /sandboxes/:id` | |
| `SandboxUsage` | `GET /sandboxes/:id/usage` → `billing_rate_cents_per_hour`, `paused_rate_cents_per_hour` | |
| `CreateSandbox` | `POST /sandboxes {template_id, size, timeout_sec, name, metadata?}` | Idempotency-Key; `metadata` UNVERIFIED (name prefix fallback, §4.2) |
| `SandboxAction` | `POST /sandboxes/:id/{pause,resume,stop}` | Idempotency-Key on resume |
| `ExtendSandbox` | `POST /sandboxes/:id/extend {timeout_sec}` | 60 to 86,400 |
| `ResizeSandbox` | `PATCH /sandboxes/:id/resources {cpu_count, memory_mb, restart?}` | 409 `RESIZE_REQUIRES_RESTART`, or a body with `requires_restart`; with `allow_recreate`, re-sent with `restart: true` → 202 `{restarted, new_sandbox, source_sandbox}` |
| `DeleteSandbox` | `DELETE /sandboxes/:id` | |
| `SandboxExec` | `POST /sandboxes/:id/exec {command, timeout}` | |
| `SandboxWriteFile` | `POST /sandboxes/:id/files/write {path, content_base64}` | ≤ 8 MB per call; the sandbox read path is UNVERIFIED |
| `Sizes`, `Pricing`, `Templates` | `GET /compute/sizes`, `/compute/pricing`, `/templates` | untyped: parsed or ignored, never guessed |
| `CreditsBalance`, `CreditsUsage`, `UsageSessions` | `GET /credits/balance`, `/credits/usage`, `/usage/sessions?computer_id=&limit=&cursor=` | M11 and M10 use these |

- **Visibility:** non-public (`tenant`, value name UNVERIFIED) on every create (SPEC §6.8). **Error mapping:** MIOSA 402 → 422 `provider_refused`, 404 on a known id → `gone` after the track job confirms, 401 or 403 → the source state becomes `error` ("FounderOS Compute refused the key").

### 6.2 Jobs (upstream `background_jobs` and `scheduled_jobs`, `workspace_id` in the payload)

| Job | When | Does |
|---|---|---|
| `fos-compute-poll` (`thin`) | every 30 s while any client is subscribed to `compute` or Home, else every 5 min | one list of computers plus sandboxes per install per cycle. Then, per workspace with cloud rows, inside `WithWorkspaceTx`: update matching rows, write the status log, emit `computer.status`. Resources tagged for another workspace are skipped; untagged ones are only offered by Import |
| `fos-compute-track` (`thin`) | every 5 s per computer in a transitional state, for up to 10 min | `GET` one resource; after 10 min sets `error` with "Still <status> after 10 minutes" |
| `fos-compute-sweep` (`thin`) | every 15 s | Macs with no beat for 45 s → `offline`; cloud workers → `worker.offline` |
| `fos-compute-idle` (`thin`) | every 60 s | §6.5 idle sleep |
| `fos-compute-keepalive` (`thin`) | every 6 h | extends sandboxes to 1 day when `always_on`, or when they're studio workers with work queued (through the gate, system actor) |
| `fos-compute-rates` (P6) | every 10 min | sandbox `/usage` rates, then pricing; rates derived from sessions come from M11's pull |
| `fos-compute-meter` (P6) | every 15 min | renews the 1 h hold for each running cloud machine (§6.7); on `budget_exceeded` with a hard stop, sends a notice, then stops the machine 10 min later |
| `fos-compute-ttl-warn` (P6) | every 5 min | a sandbox within 30 min of its TTL → one notification to the assignee or creator |
| `fos-compute-retention` (P6) | daily | deletes status log rows older than 90 days |

### 6.3 Live desktop viewer (`thin`)

- **Minting:** Go mints the link on each `GET .../viewer` (`ComputerEmbed`; `GetStreamToken` only if the live check picks it). Never cached, never logged: the URL carries a credential.
- **Host check:** `https` only, host matching `FOS_COMPUTE_EMBED_HOSTS` (default `*.founderos.sh,*.miosa.ai`; `*.` matches one or more labels), else 502 `viewer_host_refused`.
- **Timing:** `expires_at` is MIOSA's, or now + 55 min; `renew_at = max(expires_at - 5 min, now + 30 s)` (GladOS). The web app fetches a fresh link at `renew_at` and swaps it in.
- **Frame:** `sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups"`, `allow="clipboard-read; clipboard-write; fullscreen"`, `referrerpolicy="no-referrer"`. Electron's CSP `frame-src` comes from the same host list; a `will-frame-navigate` guard refuses any other host.
- **Live check (M06-B07),** logged in `BLOCKERS.md` until done: (a) whether `embed`, `stream-token` or `desktop_url` loads in a frame under `app://localhost` and `http://localhost:5300`; (b) whether MIOSA limits embedding origins (GladOS had to run on port 4000). **Fallback:** Open in a window, a separate Electron `BrowserWindow` loading the URL top level (no framing), partition `fos-desktop`, same host guard.

### 6.4 Own Mac registration (`thin`)

**Decision:** FounderOS's own worker registration, shared with M02, not MIOSA `openComputers`, because (1) SPEC §4.1 makes workers pull from Go while `openComputers.jobs.run` has MIOSA push jobs to its own host agent, (2) a Mac must work with no MIOSA key, and (3) the `openComputers` flow is unverified live (research/05 §3.8). `openComputers` (`hosts.create` returns a `host_key` shown once; host status `pending|online|offline|error|revoked`; desktop `ticket`) stays the path for a live Mac view later (§11).

1. `POST /machines` creates an `own_machine` row (status `waiting`, assigned to the caller), mints a token (§5.3), stores its SHA-256 and returns it once.
2. **This Mac (Electron):** the preload exposes `window.fos.worker.installLocal({token, apiUrl})`; main writes `~/Library/Application Support/FounderOS/worker.json` (mode 0600) and `~/Library/LaunchAgents/com.founderos.watcher.plist`, then runs `launchctl bootstrap gui/<uid>`. The renderer holds the token in memory only.
3. **Another Mac:** `curl -fsSL <api>/api/v1/fos-worker/install.sh | sh`; the script asks for the token with `read -s`, so it never lands in shell history. A loopback API host is stated in the dialog (§3.4); Tailscale (`TS_AUTHKEY`) is set up in SETUP.
4. **Watcher** (`workers/studio/cmd/fos-watcher`, Go, darwin arm64 and amd64): M06 builds the heartbeat loop and self-check (every 15 s, backoff on 5xx, exit on 401); M02 adds claim, progress and run.
5. **Lifecycle:** Running while a beat arrives within 45 s, Offline after. Rotate revokes the old token. Revoke sets a Mac to `gone`; its watcher gets 401 and exits; the row stays for history. Limit 20 machines per workspace (GladOS editors: 1 to 20).

### 6.5 Auto-stop and idle rules

| Rule | Applies to | Behaviour |
|---|---|---|
| MIOSA auto-stop | cloud computers | set on create from `idle_stop_min` with `SetAutoStop(seconds)`, and again on change; 0 only when `always_on`. What MIOSA counts as idle is UNVERIFIED |
| TTL | cloud sandboxes | set on create; warned 30 min before the end; extended by keepalive for `always_on` and for studio workers with queued work |
| Wake | studio workers | `Wake` (§5.4); a machine woken this way is marked `auto_off_since` |
| Idle sleep | studio workers | no `running_job_id` for `idle_stop_min` (default 15) since `auto_off_since` or since idle → `Sleep` (system actor, activity row). A machine started by hand also sleeps after its idle limit. Never when `always_on`. "Nothing is left running unused" (Brody, 2026-11-07) |
| Hard cap | all cloud machines | the meter job stops them at a hard-stop budget, after a 10 min notice |
| Macs | own machines | FounderOS never stops one |

### 6.6 Webhook plan (P6)

- **Polling is the baseline.** This run is local (D9), so MIOSA can't reach a webhook unless `BASE_URL` is public.
- **Off by default:** the receiver is built behind `FOS_MIOSA_WEBHOOK_SECRET` and `FOS_MIOSA_WEBHOOK_SCHEME`; without both it answers 404 and is never registered. Registration is once per install: `POST /webhooks {url, events, secret, idempotencyKey}`.
- **On receipt:** verify the signature; resolve the workspace from `metadata.fos_workspace_id`, else `GET` the resource and read its metadata; insert into the inbox (deduplicated on delivery id); run the same update as a poll with source `webhook`. Polling slows to every 5 min while webhooks are healthy and never stops.
- **Unknown:** event names and the signature scheme (research/05 §3.6), logged in `BLOCKERS.md` as "MIOSA webhook docs".

### 6.7 Metering and spend

- **Action path:** role check, kind and state check, estimate; without a valid `confirm_token` 412, else `Spend.Reserve` and the action row goes `sent`; the MIOSA call; the row goes `done` or `failed` (`Release` on failure); activity row and `action.finished`.
- **Estimates:** money-adding actions (create, start, restart, resume, extend, resize) reserve the rate × 1 h, or × the TTL when shorter. Money-cutting actions (stop, pause, delete, sleep) release the machine's open hold. Scope `{kind: "compute", module, agent_id, computer_id, user_id}`: `module` is `studio` for Studio assignment, else `compute`; agent and person come from the assignment and the actor.
- **Rate sources, in order:** sandbox `/usage`; a rate derived from closed sessions of the same kind and size (M11 pull); `/compute/pricing` when it parses; none ("Rate not given"). Display "X credits/h (about $Y/h)" at 1 credit = 1 cent (M11 `MIOSA_CENTS_PER_CREDIT`); under 1 credit "under $0.01/h". A null estimate follows M11's null-estimate rule (M11 §6.1).
- **Ledger:** M06 writes no usage events; M11's pull writes compute spend from MIOSA's own numbers. Macs never enter the ledger.
- **Live spend guard:** with a real key and `FOS_LIVE_SPEND_OK` unset, money actions answer 409 `live_spend_off`; reads and the viewer still work.

### 6.8 The MIOSA fake (`internal/founderos/miosa/fake`, `thin`)

- **Model:** an in-memory tenant with a deterministic clock; fixtures from the research shapes, both list shapes included; provisioning reaches `active` after 3 track ticks; usage sessions accrue at fixture rates (xs 4, small 8, medium 16, large 32, xl 64 credits/h), fake numbers behind the Fakes on badge.
- **Scenarios:** `ok`, `slow` (2 s latency), `error` (502 with a request id), `not_configured` (SPEC §6.13), plus `no_rate`, `credits_low` (402 on start, create, resume), `resize_restart` (409 then 202 with a new id), `embed_bad_host`, `list_data_shape`, `gone` (the resource vanishes).
- **Embed** returns `http://127.0.0.1:<port>/api/v1/fos-fake/miosa/desktop/:id`, a host allowed only while `miosa` is in `FOS_FAKES`; the route serves a static test page reading "Fake desktop <id>". **Exec** echoes the command with exit 0 (a command starting `false` exits 1). **Files:** an in-memory file system.

### 6.9 Env

| Var | Use |
|---|---|
| `FOS_MIOSA_API_KEY` | the install key. Upstream reads `MIOSA_API_KEY` (research/01 §2.5), and its `/api/computer` and `/api/miosa` routes would act on that key without FounderOS roles or the spend gate. `scripts/fos/dev-verify` fails, and the API logs a warning, if `MIOSA_API_KEY` is set |
| `MIOSA_BASE_URL` | default `https://api.miosa.ai/api/v1` (upstream uses `MIOSA_API_URL`, so there's no clash) |
| `FOS_COMPUTE_EMBED_HOSTS` | viewer allow list |
| `FOS_MIOSA_WEBHOOK_SECRET`, `FOS_MIOSA_WEBHOOK_SCHEME` | webhooks; off when empty |
| `TS_AUTHKEY` | optional, so another Mac can reach the API (SPEC §11) |

## 7. Agent tools (P6, registered through M05's §7.1 contract)

| Name | Class | Args | Rules |
|---|---|---|---|
| `compute_list` | read | `{kind?, status?, mine?: bool}` | every computer, with status and rate text (`thin`) |
| `compute_start` | spend | `{computer_id}` | only computers assigned to the agent, or to Studio for Studio's built-in agent, else `not_assigned`; `Estimate` = rate × 1 h |
| `compute_stop` | spend | `{computer_id}` | same scope; estimate 0, releases the hold, never needs budget approval |
| `compute_create` | spend | `{kind: "sandbox"|"computer", name, size, template?, ttl_sec?}` | assigned to the calling agent; budget scope `agent`; Studio worker presets aren't available to agents |
| `compute_exec` | write | `{computer_id, command (≤ 4,000), timeout_sec (≤ 600)}` | same scope as start; the model sees at most 16 KB of output, with a truncation flag. M05's `dispatch_run` (spend) wraps it for dispatch |

No agent tool resizes, deletes or assigns.

## 8. Build items

"Fakes" means fully proven with `FOS_FAKES=miosa`. "Live" names the key a live check needs. Live checks run only with the key present and `FOS_LIVE_SPEND_OK=1`, under `FOS_LIVE_SPEND_CAP_USD`.

| Id | Item | Done when | Live keys / fakes |
|---|---|---|---|
| M06-B01 `thin` | Migrations 174 to 178 with RLS (§4.3) | `go test ./internal/founderos/compute -run 'TestM06Migrations|TestComputeRLS'`; the tenancy suite covers all five tables | fakes |
| M06-B02 `thin` | MIOSA client methods (§6.1), both list shapes, retries, vendor-name scrub, `FOS_MIOSA_API_KEY` | `go test ./internal/founderos/miosa -run 'TestClientFixtures|TestListBothShapes|TestRetryAfter|TestScrubVendorName'` | live: `FOS_MIOSA_API_KEY` (list plus credits balance, read only) |
| M06-B03 `thin` | MIOSA fake with every scenario (§6.8) | `TestFakeScenarios` (one subtest per scenario) | fakes |
| M06-B04 `thin` | Registry service, status map, `actions_allowed` | `TestStatusMapEveryRawValue` (legacy values and `unknown` included), `TestActionsAllowedReasons`, `TestRegistryCRUD` | fakes |
| M06-B05 `thin` | Poll, track and sweep jobs; status log; SSE | `TestPollUpdatesRowsAndLog`, `TestPollSkipsOtherWorkspaceTags`, `TestTrackTimesOutTo10Min`, `TestGoneNeedsTwoMissesAnd404` | fakes |
| M06-B06 `thin` | Confirm token and action runner for start, stop, restart, pause, resume and extend | `TestActionWithoutTokenIs412`, `TestTokenBindsRate` (rate change → new 412), `TestActionIdempotent`, `TestHardCapRefuses409`, `TestComputerPauseRefused`, `TestLiveSpendOff409` | live: one start and stop of a `small` sandbox |
| M06-B07 `thin` | Viewer link, host allow list, renew time | `TestViewerHostAllowList`, `TestViewerNotLive409`, `TestRenewAt30sFloor` | live: the frame check of §6.3 (logged in `BLOCKERS.md` until done) |
| M06-B08 `thin` | Worker tokens, `POST /machines`, heartbeat, `WorkerAuth`, `install.sh`, watcher heartbeat loop | `TestTokenShownOnce`, `TestTokenHashOnly`, `TestHeartbeatOtherWorkspace401`, `TestRevokedToken401`, `TestSweepOffline45s`; `go test ./workers/studio/...` | fakes |
| M06-B09 `thin` | `compute.Service` for other modules (§5.4) | `TestCreateSandboxTagsAndGates`, `TestWakeResumesThenMarksAutoOff`, `TestExecWrongKindForMac`, `TestFilesPut6MBPieces`, `TestPathRefused` | live: one exec on a running sandbox |
| M06-B10 `thin` | Idle sleep and keepalive | `TestIdleSleepsWokenWorker`, `TestAlwaysOnNeverSleeps`, `TestKeepaliveExtendsThroughGate` | fakes |
| M06-B11 | Create (computers and sandboxes) through the API; catalog; names; metadata tag | `TestCreateComputerMetadata`, `TestCreateSandboxTTLBounds`, `TestNamePrefixFallback`, `TestCatalogNeverGuessesRate` | live: create and delete one `xs` sandbox |
| M06-B12 | Resize, including the id change | `TestResizeRecreateFollowsId` (`resize_restart`), `TestResizeWithoutAllowRecreate409`, `TestLeftBehindRowAsleep` | fakes |
| M06-B13 | Delete | `TestDeleteNeeds412Loss`, `TestAgentDeleteHasNoTool`, `TestDeletedRowReadOnly` | fakes |
| M06-B14 | Assignment (with the M05 `computer_id` mirror), tags, rename | `TestAssignValidatesTarget`, `TestAssignMirrorsAgentComputer`, `TestTagRules` | fakes |
| M06-B15 | Rates job and meter job; hard stop of running machines | `TestRateSourceOrder`, `TestMeterRenewsHold`, `TestMeterStopsAtHardCapAfterNotice`, `TestUnknownRateNoHold` | fakes |
| M06-B16 | Import of untagged resources | `TestImportOwnerOnly`, `TestImportTagsMetadata` | live: list only |
| M06-B17 | Webhook receiver, inbox, registration (§6.6) | `TestWebhookDisabled404`, `TestWebhookDedupe`, `TestWebhookResolvesWorkspace` | blocked on MIOSA webhook docs and a public URL |
| M06-B18 | Agent tools (§7) | `TestComputeToolsContract`, `TestToolNotAssigned403`, `TestExecOutputCapped16KB` | fakes |
| M06-B19 | TTL warning and retention jobs | `TestTTLWarnOnce`, `TestStatusLogRetention90d` | fakes |
| M06-A01 `thin` | Contract for the `thin` routes, the worker routes and the `compute` SSE events | `scripts/fos/contract-check`; `go test ./internal/founderos/compute -run TestRoutesMatchContract` | fakes |
| M06-A02 `thin` | Permission matrix (§5.6) and tenancy, token variant included | `TestComputePermissionMatrix` (table test, every route by every role); tenancy suite green | fakes |
| M06-A03 | Contract for the P6 routes (create, resize, delete, assignment, history, catalog, import, hook) | contract check; `TestRoutesMatchContract` | fakes |
| M06-A04 | Exec REST, the WebSocket relay, file routes | `TestExecWSRelayFrames`, `TestFileDownloadStreams`, `TestUploadOver8MBChunked` | fakes |
| M06-U01 `thin` | `web/src/modules/compute/` hooks: `useComputers`, `useComputer`, `useComputeSummary`, `useComputerPicker`, `useViewer`; SSE invalidation on topic `compute` | `vitest run src/modules/compute` | fakes |
| M06-U02 `thin` | `/compute` list (§3.1) on W2 and W3 items | Playwright `compute.spec.ts › list states` (loading, empty, not configured, error, partial, ready) | fakes |
| M06-U03 `thin` | Row and header actions with the 412 dialog | `compute.spec.ts › start states cost then starts`, `› stop states loss`, `› budget refusal shows sentence` | fakes |
| M06-U04 `thin` | `/compute/$id` Details and Desktop with renewal | `compute.spec.ts › viewer renews before expiry` (fake TTL 70 s), `› not live offers start`, `› bad host shows error` | fakes |
| M06-U05 `thin` | Add a Mac dialog (both tabs) | `compute.spec.ts › token shown once then running` (a test client beats); Electron smoke `› this mac installs watcher` with launchctl stubbed | fakes |
| M06-U06 `thin` | `computer-picker` wiring | `compute.spec.ts › picker honest rates and reasons`; waiting on library item `computer-picker` (wave W3) until it exists | fakes |
| M06-U07 | List on `data-table` with tag and assignee filters; Resize, Assign and Delete in the row menu | `compute.spec.ts › resize recreate shows left-behind copy` | fakes |
| M06-U08 | Make a computer dialog (§3.3) | `compute.spec.ts › make sandbox confirm then making then running` | fakes |
| M06-U09 | Activity, Files and Terminal tabs | `compute.spec.ts › terminal runs echo`, `› files upload and download` | fakes |
| M06-U10 | Import sheet | `compute.spec.ts › owner imports untagged` | fakes |
| M06-U11 `thin` | Honesty coverage for `/compute` and `/compute/$id` | `web/tests/honesty.spec.ts` covers both routes: Not set up plus Set up, no rate number without a source | fakes |

## 9. Tests

- **Go,** `go test ./internal/founderos/compute/... ./internal/founderos/miosa/... -count=1`: every test named in §8, plus `TestNeverPublicVisibility` (every create carries non-public visibility), `TestKeyNeverInResponse` (no `msk_` in any response body or log line) and `TestOneLiveTokenPerMachine`.
- **Tenancy:** the SPEC §6.2 suite on every `/api/v1/fos/compute/**` route, plus the token variant for `/api/v1/fos-worker/**`.
- **Web:** vitest for the hooks and the rate-text formatter (GladOS `fmtRate` parity: null → absent, under 1 credit → "under $0.01/h"); Playwright `web/tests/e2e/compute.spec.ts` with fakes; the route and API smokes include `GET /compute/computers`, `/summary` and `/picker` on a fresh workspace (empty, 200).
- **Honesty:** with the Compute connection forced to `not_set_up`, cloud views show Not set up plus a Set up link, Macs still render, and no rate or burn number renders.

## 10. Out of scope

- Computer-use desktop control for agents (`/computers/:id/desktop/*`: click, type, screenshot). The M05 runtime decides that later.
- The Agent Runs API (`computer.run`, `sandbox.run`).
- Checkpoints, snapshots, clone, move, volumes, egress policy, custom preview domains, logs streaming, metrics charts.
- `openComputers` for Macs, and a live view of a Mac's screen.
- A MIOSA tenant per customer (SPEC §4.4: one tenant per install).
- Upstream `/api/computer` and `/api/miosa` routes. They stay untouched and unused, and stay dark because their key var is empty (§6.9).

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| 1 | Which MIOSA key var? | `FOS_MIOSA_API_KEY`, so upstream's unscoped compute routes stay unconfigured (§6.9). This differs from SPEC §11 (`MIOSA_API_KEY`) |
| 2 | Which viewer method works in an Electron frame, and does MIOSA limit embedding origins? | Try `embed` first, then `stream-token`; Open in a window as the fallback (§6.3). Live check |
| 3 | Computer pause | Refused with 409 until a MIOSA computer pause call is recorded in a fixture |
| 4 | Computer rate source | Derived from sessions, else pricing, else "Rate not given" |
| 5 | Sandbox `metadata` on create | Sent; if refused, the name prefix carries the workspace tag |
| 6 | Visibility value | `tenant` (research/05 §3.9 R8 names `tenant` or `key`) |
| 7 | `openComputers` versus FounderOS registration | FounderOS registration (§6.4); `openComputers` later, for a live Mac view |
| 8 | The online threshold: 45 s (GladOS spec) or 120 s (GladOS code)? | 45 s for Running and Offline; M02's stale-job recovery keeps 120 s |
| 9 | M10's slug for FounderOS Compute | `compute` (`/connections#compute`); M10 confirms |
| 10 | Thin scope versus SPEC §9 | Registration of Macs, worker tokens, heartbeat, wake, sleep, exec, files and `CreateSandbox` for studio workers are `thin`, because M02 (P3) and M05 dispatch need them. The create dialog, resize, assignment, import, meter and webhooks stay in P6 |
| 11 | Who may stop a computer an agent is using? | Managers and up, or the assignee; agents only their own |
