# W04 Home and usage

Version 1.0, written 2026-11-23. Part of FounderOS 2.1 (`spec/v2/SPEC.md`). Phase P5. Migrations 230–234. Decisions D13 and D28; layout parity per master §3.2; empty states per §3.3.

Builds on M01 Home and M11 Usage (`spec/modules/M01-home.md`, `M11-usage.md`). Everything those specs built stays unless this file says otherwise.

---

## 1. Purpose

Home shows the business at a glance, and Usage shows how hard the machines are working. Both gain GladOS's signature "data" look: the year usage heatmap and dot-digit numbers.

**Brody's intent, in his words** (`spec/NEXT-SPEC-NOTES.md` §3, §4):
- Home: "Show the business: usage graphs, revenue, and the like."
- "The actual Claude Code usage graph, with the dotted usage marks on a grid. He likes the grid."
- "Model usage."
- "MIOSA compute usage."
- These belong on Home and Usage, not Settings. Settings stays as it is.

**What this workstream delivers:**
1. **The burn reader.** Claude Code and Codex token counts, read from local transcripts and from pushes by other machines, folded into a per-day table. Parsers read only token counts, never transcript content.
2. **The year heatmap** (D13, D28). 53 weeks by 7 days, 10 px squares on Home and 17 px full-width on Usage, with dot-digit totals beside it.
3. **Usage Overview in GladOS's layout**, with model usage from the 2.0 ledger and MIOSA compute usage beside the burn.
4. **Home in GladOS's layout**, with revenue and inbound from M04, spend and credits from M11, and every 2.0 Home card kept.
5. **Parity:** Home (1440 and 390) and Usage (1440) are parity screens.

---

## 2. What W04 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `desktop/backend-go/internal/founderos/burn/**` | New package: store, fold, year grid, summaries, routes, local reader, push handlers, GladOS history import |
| `desktop/backend-go/internal/founderos/burn/parse/**` | Pure parsers: bytes in, token counts out. Standard library only |
| `desktop/backend-go/cmd/fos-usage-push/**` | The pusher for other machines |
| `desktop/backend-go/internal/founderos/home/**` | Home aggregate: new sections, contracts, merge |
| `<provider>/home_source_w04.go` in `funnel`, `contentlab`, `brain`, `agents`, `usage` | New files only. Each adapts the provider's existing service methods to a Home contract. No other file in those packages is edited |
| `desktop/backend-go/internal/database/migrations/230_*.sql` to `234_*.sql` | Burn tables (230, 231); 232 to 234 held in reserve |
| `web/src/modules/home/**` | Home screen |
| `web/src/modules/usage/**` | Usage screens (the Overview rework and the Spend tab additions) |
| `web/src/modules/burn/**` | Heatmap card, burn hooks and view models shared by Home and Usage |
| `web/tests/e2e/mocks/home.ts`, `mocks/usage.ts`, new `mocks/burn.ts` | Mock states, including ready, empty and not set up |
| `web/tests/e2e/home-*.spec.ts`, `usage*.spec.ts`, new `burn-*.spec.ts` | Playwright specs |
| `docs/founderos/openapi/home.yaml`, `usage.yaml` | Contract fragments |

**Must not touch:**
- The kit (run rule 5). The year grid is a library request (§5).
- The ledger itself: `fos_usage_events`, `fos_usage_rollups` and `usage.Record`. Burn is not spend, and never writes ledger rows.
- Other modules' tables and screens. Home reads through contracts only (M01 §4.2).
- The frozen GladOS repo. GladOS facts here come from research 01 and from `git show origin/main:<path>` reads.
- The layout records and the harness (W16). W04 tags its regions with `data-layout` and asks W16 to amend a record when needed.
- The avatar component (W05). Home uses `<AgentAvatar>` as W05 ships it.

---

## 3. Design

### 3.1 Burn: what counts and where it comes from

**Burn is input + output + cache writes.** Cache reads are stored but never counted, as in GladOS (`lib/usage.ts`).

**Sources.**

| Source | Where | What the parser reads |
|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` | Lines whose JSON has `message.usage`: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`; `message.model`; `timestamp`; `message.id` and `requestId` as a dedupe key (one API call can be written on several lines); `entrypoint` and `cwd` for the lane |
| Codex | `~/.codex/sessions/**/*.jsonl` | `event_msg` lines with `payload.type = token_count`: `info.total_token_usage` is cumulative per session, so daily burn is the delta between consecutive readings. `input_tokens` includes `cached_input_tokens`, which is subtracted. `rate_limits` gives the official session and weekly windows. `session_meta` gives `cwd`, `originator` and `source` for the lane |
| Other machines | `POST /api/v1/fos-worker/usage/readings` | Readings already folded on that machine by `fos-usage-push`, using the same parser package |
| GladOS history | `usage_daily` and `usage_readings` in a GladOS `.backup` snapshot | Day totals and per-model rows, imported once through `fos-import-glados --only usage` (D12) |

**Content never leaves the parser.**
- `burn/parse` takes a line's bytes and returns a `Reading` holding only numbers, a model name, a timestamp and a lane. It imports only `bytes`, `encoding/json`, `strings` and `time`.
- A line is decoded only if it passes a substring prefilter (`"usage"`, `token_count`, `session_meta`). It is decoded into a struct that names only the fields above, so message text, tool inputs and tool results are skipped, never kept.
- `cwd` is classified into a lane in memory and then dropped. It is never stored, logged or pushed. The dedupe key is hashed in memory and never stored.
- File paths are never stored or returned. A machine reports only whether each source folder exists.

**Lanes** (GladOS `classifyClaude`, `classifyCodex`; labels kept for parity):

| Lane | Label | Rule, first match wins |
|---|---|---|
| `board` | Agent board | `cwd` contains `/.paperclip/` |
| `sessions` | My sessions | `cwd` matches `/.superset/(worktrees\|projects)/` or `/.paradev/(worktrees\|projects)/` (Superset is now Paradev) |
| `automation` | Crons and headless | Claude `entrypoint` starts with `sdk`; Codex `originator = codex_exec` or `source = exec` |
| `terminal` | Terminal | anything else |
| `unknown` | Not split | imported GladOS day totals and GladOS-shape pushes, which carry no lane |

**Reading files.**
- Files are read in 32 MB chunks from the last offset. Only complete lines advance the offset; a partial last line waits for the next pass. A single session has reached 598 MB (GladOS note, 2026-11-04), so a file is never read whole.
- A file that got shorter is re-read from the start.
- A missing source folder is "not found", never 0.

**Days.** A reading's day is its timestamp's date in the workspace timezone (M12; UTC until set). The bucket is fixed when folded; a later timezone change affects only new folds and files still on disk.

**Fold.** Each pass produces per-day totals for the files present, and upserts them into `fos_burn_daily` with `GREATEST` per column. Claude Code deletes transcripts after about 30 days, so a later pass can only see less; the max keeps what was seen.

**When it runs.**
- A backfill of all files once per server process, in the background.
- Then an incremental pass every 5 minutes, and on opening Usage (at most once a minute).

### 3.2 Who reads what, and where

**Local reading** (the server reads its own host's folders) runs only when all of these hold:
- the server is in local operator mode: a loopback `SERVER_HOST` and not `ENVIRONMENT=production`;
- `FOS_USAGE_SOURCES` isn't `off`.

Readings attach to one workspace only: `FOS_USAGE_WORKSPACE` if set, else the oldest non-demo workspace owned by the install operator (the first owner). They never attach to a demo workspace (W12). A hosted server never reads its own home folder.

**Pushes** come from other machines that have a reporter token:
- `fos-usage-push` runs on each machine (a LaunchAgent every 15 minutes). It reads the same folders with `burn/parse` and sends the last 35 days of folded readings.
- **Auth.** A worker machine token (`fosw_…`, research 06 §1.4) whose role is `usage_reporter` or `studio_worker`. Every registered Studio Mac can push without a second token.
- **Config** lives in `~/.config/founderos/usage-push.json`, mode 0600. The pusher refuses `http` for anything but loopback.
- **A GladOS-shape route** accepts `{machine, readings: [{plan, day, model, input, output, cacheWrite}]}` with the same token. A machine that pushed to GladOS needs only a new URL and token. Ollama rows are dropped and counted in the reply.

### 3.3 The year grid

- **Shape.** 53 columns (weeks) by 7 rows (days), Monday first. Row labels Mon, Wed, Fri; month labels above. The last column is the current week; days after today are hidden.
- **Recorded or not.**
  - A day is recorded when it falls between the earliest `covered_from` of any machine and today.
  - Unrecorded days draw as hollow outlined squares.
  - A recorded day with no burn is level 0.
- **Levels 1 to 4** use quartile thresholds of the active days' burn in the 53-week window, as in GladOS.
- **Stats** (dot digits, D28):
  - Last year tokens: the sum of burn over the window, shown short ("48.2M");
  - Active days;
  - Current streak: consecutive active days ending today, or yesterday when today has none yet;
  - Longest streak;
  - Busiest day: its date and burn.
- **Footnote.** "Claude Code and Codex on 2 machines. Input, output and cache writes. Read 2 min ago." It's built from real sources only.
- **Interaction.**
  - The grid is one tab stop; the arrows move between cells.
  - The tooltip reads "Tue 18 Nov 2026 · 4.2M tokens" or "Not recorded".
  - A screen-reader table ships with it.
  - Narrow cards scroll the grid sideways, with the newest week in view on mount.

### 3.4 Usage `/usage` (parity screen at 1440)

The six 2.0 route tabs stay (Overview, Spend, Budgets, Credits, Models, Billing). Overview takes GladOS's layout. On Overview, GladOS's `7 d · 30 d` control replaces the period bar; the other tabs keep it.

| Order | Region (`data-layout`) | Size at 1440 (GladOS, measured) | Content | Source |
|---|---|---|---|---|
| 1 | `usage.header` | full width | "Usage" (~44 px light); subline "Claude Code · Codex · local transcripts and pushes · no paid calls"; right: `7 d · 30 d`, Raw reading | burn |
| 2 | `usage.activity` | 1144 × 345, full width | The year grid at 17 px, stats above it, legend and footnote below it | burn |
| 3 | `usage.hero` and `usage.token-burn` | 468 and 656 | "Tokens burned · last 7 days" as dot digits with a sparkline; daily stacked capsule bars per plan | burn |
| 4 | `usage.lanes`, `usage.models`, `usage.limits` | 3 × 368 | Burn volume (driver bars by lane); burn by model; plan limits (ring gauges, official windows only, else "Not reported") | burn |
| 5 | `usage.plans` | 3 cards | Claude Code, Codex, and **FounderOS models**: dot-digit totals and sparklines. The third card replaces GladOS's Ollama card with the ledger's metered model tokens and cost this month (M11 `/usage/llm`) | burn, M11 |
| 6 | `usage.compute` and `usage.spend` | ½ and ½ | **Compute (MIOSA):** credits used this month as daily bars, balance, hours left, top 3 machines. **Spend this month:** M11's hero, budget ring, share by kind and budgets at risk | M11 |
| 7 | `usage.footnote` | full width | Sources, machines and read times | burn |

- **Moved, not removed.** 2.0 Overview's "Over time" and "Top spenders" move to the top of the Spend tab, above its table.
- **Raw reading** opens a `sheet` with the per-day table: machine, plan, day, model, lane, input, output, cache writes, cache reads and burn for the last 35 days. It also lists Sources checked: Claude Code transcripts found, Codex sessions found, each reporter machine with its last push and a stale badge after 1 h, and reporter tokens (§3.6).
- **Empty or not set up keeps the layout** (§3.3).
  - The grid draws every day hollow; stats show the no-data dash.
  - Each burn card shows Not configured with a Set up link to Raw reading → Sources.
  - M11 cards keep their own states.
  - GladOS's empty Usage, two cards replacing the page, is not copied: §3.3 overrides it.

### 3.5 Home `/` (parity screen at 1440 and 390)

The 2.0 container grid stays (M01 §3.1) and takes GladOS's ratios and order. At 1440 the content box is 1144 wide, and the columns measure **300 | 508 | 296**, gap 20.

| Column | Regions in order (`data-layout`) | Content | Source |
|---|---|---|---|
| Header | `home.header` | Greeting (~44 px light). Status pills: health ("All nominal" or "2 need attention": connection errors, failing machines, a budget over cap), "22 inbound · 24h", "14/17 agents live". A pill is dropped when its section isn't ready. The pills replace 2.0's text status line | M10, M06, M11, M04, M05 |
| Left | `home.checklist` (while open), `home.agents`, `home.brain`, `home.audience` | Checklist (2.0). Agents: recent runs with avatar, summary, dot and age. Brain freshness: dot-digit % fresh, a bar, Fresh, Aging and Stale rows. Audience: one row per owned account with a sparkline and followers | M12, M05, W06, W10 |
| Main | `home.heroes` | Two hero tiles. **Revenue YTD:** dot digits ("$631K") and a split bar by source. **Inbound 24h:** dot digits and an hourly tick strip | M04 |
| | `home.kpis` | 4 dot-digit KPIs with pill captions: connections live (of N), agents live, runs 7d, brain pages | M10, M05, W06 |
| | `home.command` | Full-width input, "Tell an agent, add a task or note…". Plain text goes to the team thread and opens the dock on it; `/task` makes a task; `/note` saves to the brain. A receipt line shows under it | M05, M07 |
| | `home.needs-done` | Needs you and Done today, two-up (2.0 cards, moved from the left column) | 2.0 |
| | `home.inbound` | Inbound: stacked daily bars by channel for 14 days, with a legend | M04 |
| | `home.by-category` | Revenue YTD by source: numbers plus soft rounded bars | M04 |
| | `home.usage` | Usage, 508 × ~294: the year grid at 10 px (about 35 weeks visible, newest in view), "Last year" in dot digits in the header, and a strip under it: FounderOS models (tokens and cost this month) and Compute (credits this month) | burn, M11 |
| | `home.team`, `home.outputs` | Team map and Latest outputs (2.0), below the parity regions | 2.0 |
| Right | `home.agents-live`, then `home.spend`, `home.computers`, `home.quick-actions` | Agents live: avatars, name, state, "+N more" to `/agents`. Then the 2.0 Spend, Computers and Quick actions cards | M05, M11, M06 |

- **Breakpoints** (GladOS): below a 1184 px container, `main main / left right`; below 640, one column ordered main, left, right.
- **Not in 2.1.** GladOS's "Now" (the roadmap quarter) has no FounderOS source, so it isn't built (§9 Q4).
- **Revenue and inbound** come only from M04. With no CRM or Trakyo keyed, each tile keeps its face: the no-data dash, Not configured and Set up to `/connections#<slug>`. Never $0 unless M04 reports a real 0.
- **Every new section** follows M01's `Section<T>`: an 800 ms budget each, isolated failure, honest states, omitted when its module is off or the viewer's role can't see it.

### 3.6 Roles

| What | member | manager | admin | owner |
|---|---|---|---|---|
| Burn: Home usage card, the Usage burn regions, Raw reading | | | yes | yes |
| Mint and revoke reporter tokens | | | yes | yes |
| Revenue, inbound, by category on Home | | yes | yes | yes |
| Other new Home sections | yes | yes | yes | yes |

Burn is the operator's machines' activity, so it stays with owners and admins (§9 Q1). For lower roles the region is omitted, as M01 omits Spend for members.

### 3.7 Demo and hosted behaviour

- **Demo workspace (W12).** The local reader and pushes never write to it. W12 writes generated history through `burn.Store.Generate`, which refuses any scope that isn't a demo workspace.
- **Hosted.** No local reading. Pushes only.

### 3.8 Environment

| Variable | Default | Meaning |
|---|---|---|
| `FOS_USAGE_SOURCES` | `claude=~/.claude/projects,codex=~/.codex/sessions` | Folders the local reader reads; `off` turns it off. Master §8 lists the two paths |
| `FOS_USAGE_MACHINE` | host name without `.local` | The name this machine's readings carry |
| `FOS_USAGE_WORKSPACE` | the operator's oldest non-demo workspace | Where local readings attach |

---

## 4. UI regions and kit items

| Region | Kit items |
|---|---|
| Heatmap card (Home and Usage) | `card`, **`activity-grid` (library request)**, `dot-number`, `tooltip`, `skeleton`, `empty`, `error-line` |
| Usage hero | `hero-card`, `dot-number`, `sparkline` |
| Token burn | `stacked-bar` (**capsule variant: library request**), `chart` legend |
| Burn volume | `driver-bars` |
| Burn by model | `share-bar`, `table` |
| Plan limits | `ring-gauge`, `badge` (Not reported) |
| Plans row | `card`, `dot-number`, `sparkline` |
| Compute | `card`, `bar-chart`, `stat`, `item` |
| Spend this month | `hero-card`, `big-number`, `ring-gauge`, `share-bar`, `ruler`, `badge` |
| Raw reading | `sheet`, `data-table`, `badge`, `button`, `dialog` (mint a token), `code-block` (the token, shown once, with copy) |
| Home header pills | `chip`, `badge` |
| Hero tiles | `hero-card`, `dot-number`, `share-bar`, `tick-strip` |
| KPIs | `stat`, `dot-number`, `chip` |
| Command | `ask`, `suggestion` |
| Inbound | `stacked-bar`, `chart` |
| By category | `bar`, `typography` |
| Agents, Agents live | `item`, W05 `<AgentAvatar>`, `badge` |
| Brain freshness | `dot-number`, `progress`, `item` |
| Audience | `item`, `sparkline` |

**Library requests** (logged in `BLOCKERS.md` until they land):
1. **`activity-grid`.** A year contribution grid:
   - 53 × 7 cells, Monday-first rows, fixed cell size (`cell={10|17}`), 3 px gap, 2 px radius;
   - month labels on top; Mon, Wed and Fri labels;
   - `levels` 0 to 4 mixed from one colour token into the surface token;
   - `null` draws a hollow outlined cell; `undefined` (future) draws nothing;
   - scrolls sideways with the last column in view on mount;
   - one-tab-stop ARIA grid with arrows, a tooltip, a screen-reader table and a Less to More legend;
   - the chart states (`loading`, `empty`, `not_configured` with `setupHref`, `error`).

   The kit's `heatmap` doesn't fit: no fixed cell size, no hollow and future cells, no calendar labels.
2. **`stacked-bar` `variant="capsule"`.** Fully rounded stacks, as in GladOS's token burn chart, if the kit lacks it.

Until a request lands, its region renders the card frame with `skeleton` and the test is marked blocked, per 2.0 SPEC §0.

---

## 5. Data and migrations

Every table has `workspace_id uuid not null references workspaces(id) on delete cascade`, and RLS enabled and forced through `fos_apply_tenancy`. Each is in the tenancy suite and has a tenancy seed.

**230 `230_fos_burn.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_burn_machines` | `id uuid pk`, `name text` (1 to 120), `source text` check `local\|push\|import`, `machine_id uuid null` (the worker machine, for pushes), `sources jsonb` (`{claude: bool, codex: bool}`, never paths), `covered_from date null`, `last_read_at`, `last_error text null` (≤ 300, no paths), `created_at`; unique `(workspace_id, source, name)` |
| `fos_burn_daily` (the per-day table) | `machine_ref uuid` → `fos_burn_machines` cascade, `plan text` check `claude\|codex`, `day date`, `model text` (≤ 120, `^[A-Za-z0-9._:/-]*$`, default `''`), `lane text` check `board\|sessions\|terminal\|automation\|unknown`, `input_tokens bigint null`, `output_tokens bigint null`, `cache_write_tokens bigint null`, `cache_read_tokens bigint null`, `burn bigint not null`, `first_read_at`, `last_read_at`; every count ≥ 0; check: the three burn parts are all null (imported day totals) or `burn = input + output + cache_write`; pk `(workspace_id, machine_ref, plan, day, model, lane)`; index `(workspace_id, day)` |

**231 `231_fos_burn_limits.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_burn_limits` | `machine_ref` → cascade, `plan text`, `window text` check `session\|weekly`, `used_pct numeric(5,2)` 0 to 100, `window_minutes int`, `resets_at timestamptz null`, `read_at`; pk `(workspace_id, machine_ref, plan, window)`. Official gauges only (Codex `rate_limits`); a window that has already reset is dropped, as GladOS does |

**232 to 234:** reserved for W04 fixes.

**Write rules.**
- Only `burn.Store.Fold` (GREATEST upsert), `Import` and `Generate` (demo only) write `fos_burn_daily`.
- `fos_app` has `SELECT`, `INSERT` and `UPDATE`, and no `DELETE` except by cascade.
- No retention job: a year of rows is small, and the history is the point.

---

## 6. Contract fragments

`docs/founderos/openapi/usage.yaml` (all `x-action-class: read` unless stated):

```yaml
/usage/burn/year:            # admin
  get: {parameters: [end?: date], responses: {200: BurnYear}}
/usage/burn:                 # admin
  get: {parameters: [window: 7d|30d], responses: {200: BurnSummary}}
/usage/burn/raw:             # admin
  get: {parameters: [days?: 1..35], responses: {200: {rows: BurnRow[]}}}
/usage/burn/sources:         # admin
  get: {responses: {200: BurnSources}}
/usage/burn/reporters:       # admin
  get:  {responses: {200: {items: Reporter[]}}}
  post: {x-action-class: write, body: {name}, responses: {201: {reporter: Reporter, token: string}}}   # token shown once
/usage/burn/reporters/{id}:
  delete: {x-action-class: destroy, responses: {204}}
/fos-worker/usage/config:    # machine role usage_reporter|studio_worker
  get: {responses: {200: {timezone, keep_days: 35, min_interval_s: 60}}}
/fos-worker/usage/readings:
  post: {body: PushBody, responses: {200: {stored, skipped}, 400, 401, 403, 413, 429}}
/fos-worker/usage/push:      # GladOS shape
  post: {body: {machine, readings: [{plan, day, model, input, output, cacheWrite}]}, responses: {200: {stored, skipped}}}

BurnYear: {end, week_start: monday, days: [{day, burn: int64|null, level: 0..4|null}],   # 53*7 minus future days
           thresholds: [int64, int64, int64]|null,
           stats: {last_year_tokens: int64|null, active_days, current_streak, longest_streak,
                   busiest: {day, burn}|null},
           machines: int, plans: [claude|codex], read_at|null, state: ready|empty|not_configured}
BurnSummary: {window, total: int64|null, series: [{day, burn|null}],
              by_plan_daily: [{day, claude|null, codex|null}],
              by_lane: [{lane, label, burn}], by_model: [{plan, model, burn, share_pct|null}],
              limits: [{machine, plan, window, used_pct, window_minutes, resets_at}],
              plans: [{plan, reported: bool, burn|null, sparkline: (int64|null)[]}]}
PushBody: {machine (1..120), sources: {claude: bool, codex: bool}, read_at,
           readings: [{plan, day, model, lane, input, output, cache_write, cache_read|null}] (<= 5000),
           limits: [{plan, window, used_pct, window_minutes, resets_at|null}]}       # <= 1 MB
```

**Push limits.**
- Days within the last 400 and not after tomorrow in the workspace timezone.
- Counts ≤ 10^12.
- One push per machine per 60 s (429 with `Retry-After`).

`docs/founderos/openapi/home.yaml` adds to `HomePayload`:

```yaml
status_pills: [{kind: health|inbound|agents, text, tone: ok|warn|bad}]
sections:
  revenue?:     Section<{ytd_cents: int|null, currency, by_source: [{source: organic|ads|crm_inbound, cents: int|null}], delta_pct: number|null}>
  inbound?:     Section<{last_24h: int|null, hourly: (int|null)[24], daily: [{day, by_channel: {<channel>: int|null}}]}>
  by_category?: Section<{rows: [{source, label, cents: int|null}]}>
  kpis?:        Section<{connections_live: int|null, connections_total: int|null, agents_live: int|null, runs_7d: int|null, brain_pages: int|null}>
  agents?:      Section<{rows: [{agent_id, name, avatar, summary, ok, at, href}]}>
  agents_live?: Section<{live, total, rows: [{agent_id, name, avatar, state, href}], more: int}>
  brain?:       Section<{fresh_pct: number|null, fresh, aging, stale, pages: int|null}>
  audience?:    Section<{rows: [{platform, handle, followers: int|null, series: (int|null)[30], delta_pct: number|null}]}>
  usage?:       Section<{year: BurnYear, models_month: {tokens: int|null, cents: int|null}, compute_month: {credits: number|null}}>
```

**Home contracts** (`home/contract`, types only):
- `Business.Revenue(ctx, from, to)` and `Business.Inbound(ctx, from, to)`: from `funnel/home_source_w04.go`.
- `Audience.Accounts(ctx)`: from `contentlab/home_source_w04.go`.
- `Brain.Freshness(ctx)` and `Brain.Pages(ctx)`: from `brain/home_source_w04.go`.
- `Agents.Live(ctx)` and `Agents.RecentRuns(ctx, n)`: from `agents/home_source_w04.go`.
- `Burn.Year(ctx)`: from `burn`.
- `Usage.LLMMonth(ctx)` and `Usage.ComputeMonth(ctx)`: from `usage/home_source_w04.go`.

---

## 7. Items

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W04-01 | Claude parser: burn = input + output + cache writes; cache reads stored, not burned; one API call counted once by `message.id\|requestId`; malformed and usage-less lines skipped | `go test ./internal/founderos/burn/parse -run 'TestClaudeBurnFields\|TestClaudeCacheReadNotBurn\|TestClaudeDuplicateCountedOnce\|TestClaudeMalformedSkipped'` on fixture transcripts in `burn/parse/testdata/claude/` | P5 | |
| W04-02 | Codex parser: cumulative `token_count` to daily deltas, cached input subtracted, official windows read, session lane from `session_meta` | `-run 'TestCodexCumulativeDeltas\|TestCodexCachedInputSubtracted\|TestCodexOfficialWindows\|TestCodexSessionLane'` on `testdata/codex/2026/11/20/rollout-*.jsonl` | P5 | |
| W04-03 | Streaming reader: 32 MB chunks, only complete lines advance, a shorter file restarts, bounded memory, a missing folder is "not found" | `go test ./internal/founderos/burn -run 'TestTailCompleteLinesOnly\|TestRewrittenShorterRestarts\|TestHugeLineBoundedMemory\|TestMissingFolderNotZero'` (a 100 MB fixture generated in the test, with one 40 MB line; heap growth under 96 MB) | P5 | |
| W04-04 | Content never escapes: canary strings in message text, tool input, tool result, summary, `cwd` and file names never reach readings, rows, logs or responses; `burn/parse` imports only the allowed standard packages | `-run 'TestNoTranscriptContentEscapes\|TestParsePackageImports'` (canaries checked in readings, every `fos_burn_*` row, a capturing `slog` handler and every `/usage/burn*` response) | P5 | |
| W04-05 | Lane rules, including `.paradev` | `go test ./internal/founderos/burn/parse -run TestLaneRules` (table test) | P5 | |
| W04-06 | Migrations 230 and 231 with RLS forced, write grants and checks | `go test ./internal/founderos/burn -run 'TestBurnMigrations\|TestBurnRLS\|TestBurnNoDeleteGrant'`; the tenancy suite covers the three tables | P5 | |
| W04-07 | Fold: GREATEST per column, days in the workspace timezone (DST), backfill once per process, idempotent | `-run 'TestFoldKeepsMaxPerDay\|TestDayBucketsWorkspaceTZ\|TestBackfillOncePerProcess\|TestFoldIdempotent'` | P5 | |
| W04-08 | Local reading rules: operator mode only, attaches to one workspace, never a demo workspace, `FOS_USAGE_SOURCES` parsing and `off` | `-run 'TestLocalReaderOffWhenHosted\|TestLocalReaderOffForDemo\|TestLocalReadingsOnlyOperatorWorkspace\|TestUsageSourcesEnv'` | P5 | W12-01 for the demo flag (until then, the test seeds the flag table directly) |
| W04-09 | Push routes: role check, limits, rate limit, tenancy, GladOS shape | `-run 'TestPushNeedsReporterRole\|TestPushLimits\|TestPushRateLimited\|TestPushTokenForANeverWritesB\|TestPushGladOSShape\|TestPushDropsOllama\|TestPushLocalNameRefused'`; the tenancy suite covers `/fos-worker/usage/*` | P5 | W01 SEC-01 allow-list entry for `/fos-worker/usage/*` |
| W04-10 | Reporter tokens and `cmd/fos-usage-push`: mint (shown once), revoke, `--once`, LaunchAgent install, 0600 config, `https` unless loopback | `go test ./internal/founderos/burn -run 'TestReporterMintRevoke'`; `go test ./cmd/fos-usage-push -run 'TestPushOnceSendsReadings\|TestRefusesHTTPNonLoopback\|TestConfigMode0600\|TestPusherSendsNoPaths'` | P5 | A `usage_reporter` machine role in compute's token minting (coordinator; one line). Until then, pushes use `studio_worker` tokens |
| W04-11 | GladOS history import: `usage_daily` and `usage_readings` into `fos_burn_daily` (`source = import`, lane `unknown` for day totals) | `-run 'TestImportGladOSUsageIdempotent\|TestImportKeepsMaxAgainstLocal\|TestImportRefusesLiveFile'` on a fixture SQLite | P5 | W09: `fos-import-glados --only usage` calls `burn.ImportGladOS` |
| W04-12 | Year grid model: 53 × 7 ending this week, Monday rows, recorded vs unrecorded, quartile levels, no future days, stats | `-run 'TestYearGrid53x7\|TestUnrecordedVsZero\|TestQuartileLevels\|TestStreaks\|TestBusiestDay\|TestNoFutureDays'` | P5 | |
| W04-13 | Burn summaries: 7 d and 30 d, per-plan daily, by lane, by model, official limits only, plans, raw rows, sources | `-run 'TestBurnWindow7d30d\|TestByLaneByModel\|TestPlanLimitsOfficialOnly\|TestNotReportedNeverZero\|TestRawRowsNoPaths\|TestSourcesChecked'` | P5 | |
| W04-14 | Burn routes, role matrix (§3.6) and contract | `-run 'TestBurnRoleMatrix\|TestBurnRoutesMatchContract'`; `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff | P5 | |
| W04-15 | Heatmap card on Usage: full width, 17 px, stats in dot digits, hollow unrecorded cells, legend, footnote, tooltip, keyboard, screen-reader table | `web/tests/e2e/burn-heatmap.spec.ts › usage full width 17px`, `› unrecorded hollow, future hidden`, `› arrows and tooltip`, `› screen reader table` | P5 | Library `activity-grid` |
| W04-16 | Usage Overview burn regions: hero and token burn, lanes, models, limits, plans with the FounderOS models card; `7 d · 30 d` | `web/tests/e2e/usage-burn.spec.ts › window switch`, `› limits not reported for claude`, `› plans third card from ledger` | P5 | Library `stacked-bar` capsule |
| W04-17 | Compute (MIOSA) and Spend this month cards; Over time and Top spenders moved to the Spend tab; 2.0 Usage specs still pass | `usage-burn.spec.ts › compute credits and hours left`, `› spend ring and budgets at risk`; `usage.spec.ts › spend tab over time and top spenders`; the existing `usage.spec.ts` stays green | P5 | |
| W04-18 | Raw reading sheet: the per-day table, Sources checked, reporter mint and revoke, stale badge | `usage-burn.spec.ts › raw reading per-day table`, `› sources checked`, `› mint shows token once` | P5 | |
| W04-19 | Usage empty and not set up keep the layout | `usage-burn.spec.ts › empty keeps layout`; `honesty.spec.ts` covers every new region; the W16 layout test in the empty state | P5 | W16-04 |
| W04-20 | Usage parity at 1440 | `web/tests/e2e/layout/usage.spec.ts` (W16 harness; record `usage`) enforced | P5 | W16-03, W16-10 |
| W04-21 | Home contracts and providers: new `home_source_w04.go` files; section isolation holds with the new sections | `go test ./internal/founderos/home -run 'TestEveryHomeSourceProvided\|TestBusinessSectionsIsolated\|TestModuleOffOmitsSection'` | P5 | |
| W04-22 | Revenue YTD with split, inbound 24h with hourly ticks, daily inbound by channel, revenue by source, all from M04; not configured without a CRM or Trakyo | `-run 'TestRevenueYTDFromFunnel\|TestRevenueNotConfiguredWithoutSource\|TestRevenueRealZeroShowsZero\|TestInbound24h\|TestRevenueBySource'` | P5 | W11: funnel service methods for a YTD revenue split and inbound by channel over a range |
| W04-23 | KPI row and status pills: values only from ready sources, absent never 0 | `-run 'TestKPIsAbsentNotZero\|TestStatusPillsReadyOnly\|TestHealthPillCounts'` | P5 | W06: `Brain.Pages` |
| W04-24 | Agents (recent runs), Agents live, Brain freshness, Audience | `-run 'TestAgentsLiveCount\|TestRecentRunsNewestFirst\|TestBrainFreshnessNotConfigured\|TestAudienceFromOwnedAccounts'`; `web/tests/e2e/home-business.spec.ts › agents rows show avatars` | P5 | W05-12 `<AgentAvatar>`; W06 `Brain.Freshness`; W10 an audience read on the fork |
| W04-25 | Home usage card: 10 px grid, about 35 weeks visible with the newest in view, "Last year" dot digits, models and compute strip; keeps its layout with no history | `burn-heatmap.spec.ts › home compact 10px newest in view`, `› home no history keeps card`; omitted below admin: `home-business.spec.ts › usage omitted for manager` | P5 | W04-15 |
| W04-26 | Home grid parity: 300 \| 508 \| 296 ratios, order, header pills, breakpoints at 1184 and 640 | `web/tests/e2e/layout/home.spec.ts` at 1440 (W16 record `home`); below 600 px Home is W14's glance screen, not a parity screen (master §12 CR7); `home-layout.spec.ts` updated for the new order at 1440, 1024 and 768 and with the dock at 760 | P5 | W16-03, W16-05 |
| W04-27 | Command input: team thread and dock, `/task`, `/note`, receipt; Not configured with no model | `web/tests/e2e/home-command.spec.ts › plain text opens dock on team thread`, `› /task creates a task`, `› /note without brain shows not configured` | P5 | |
| W04-28 | Home not set up keeps the layout; honesty | `home-business.spec.ts › nothing keyed keeps every region`; `honesty.spec.ts` on `/` with `staticData.connections` gaining the funnel, Content Lab and OE slugs; the W16 layout test in the empty state | P5 | W16-04 |
| W04-29 | Performance: first paint under 1.5 s and aggregate p95 under 300 ms with fakes, with the new sections | `home-first-paint.spec.ts`; `go test ./internal/founderos/home -run TestHomeAggregateP95` | P5 | |
| W04-30 | Live updates and screen context for the new sections (topics `funnel`, `usage`, `contentlab`, `brain`, `agents`) | vitest `web/src/modules/home/invalidation.test.ts`, `screen-context.test.ts` (new sections summarised; at most 4,000 chars; unready left out) | P5 | |
| W04-31 | `burn.Store.Generate` for W12: writes generated history and refuses any non-demo scope | `go test ./internal/founderos/burn -run 'TestGenerateOnlyDemoScope\|TestGenerateMachinesNamedLikeReal'` | P5 | W12-01 |
| W04-32 | Parity pairs for Home (1440) and Usage (1440) | Artifacts `research/v2/parity/home.pair.png`, `usage.pair.png`, and a row in `research/v2/parity/APPROVALS.md` (evidence, not a gate) | P5 | W16-15 |
| W04-33 | Env and docs: the `FOS_USAGE_*` variables in `.env.example` and `docs/founderos/SETUP.md`, with the reporter setup steps | `go test ./internal/founderos/burn -run TestUsageEnvDocumented` (every `FOS_USAGE_*` read in code appears in both files) | P5 | |

---

## 8. Risks

1. **Transcript formats change without notice.** Claude Code and Codex aren't versioned APIs.
   - Unknown shapes are skipped and counted.
   - Sources checked shows "Last line understood: date".
   - A day with transcripts but 0 parsed lines shows a warning badge, not a 0.
2. **Privacy.** Transcripts hold everything Brody has typed and every tool result. The guard is structural: a pure parser, a narrow struct, the canary test, and no paths stored. A regression shows up as a failing W04-04, not as a review comment.
3. **Two numbers called "model usage".** Burn by model is subscription tokens from transcripts; FounderOS models is the metered ledger. Labels say which, and the Models tab note (M11 §3.5) stays.
4. **Double counting.** The same Mac could be read locally and also push. Pushes whose machine name equals `FOS_USAGE_MACHINE` on the operator workspace are refused with 409 `machine_is_local`.
5. **Home gets long.** 2.0's cards plus GladOS's regions make a tall page. Parity covers the GladOS regions; 2.0's extra cards sit below them, and 2.0 prefs can hide Team map, Latest outputs and Quick actions.
6. **Cross-workstream reads.** Revenue, freshness and audience depend on W11, W06 and W10 methods. Until each lands, its section is `not_configured` with a `BLOCKERS.md` row, never invented.

## 9. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Who sees burn? | Owner and admin. It is the operator's machines' activity |
| Q2 | Should Ollama show, as in GladOS's third plan card? | No. The third card is FounderOS's metered models; Ollama rows from GladOS-shape pushes are dropped and counted |
| Q3 | Which revenue is "revenue" on Home? | M04's: CRM won deals and Trakyo-attributed bookings, YTD in the workspace timezone, split Organic, Ads and CRM inbound |
| Q4 | GladOS's "Now" (roadmap quarter) card | Not built; no FounderOS source. A future module can add it through the Home contract |
| Q5 | Should his GladOS usage history be imported? | Yes, through `fos-import-glados --only usage`, so the grid shows his real year on day one |
| Q6 | Week start for the grid | Monday, matching M11's week |
