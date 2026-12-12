# M01 Home

Version 1, 2026-11-22. Phase P6, library wave W5 (uses items from W1 to W5). Depends on everything built before P6:
platform approvals (X13), M02 Studio, M05 Agents and Chat, M06 Compute, M07 graph engine, M10 Connections, M11 Usage,
M12 Settings. Migration 202. Go package `desktop/backend-go/internal/founderos/home`, web `web/src/modules/home/`.

---

## 1. Purpose and done

Home is the owner view at `/`: what the agent team looks like, what is waiting on you, what got done today, what this
month costs against the budget, which computers are running and at what rate, the latest outputs, three quick
actions, and the bring-up checklist until it is complete. Home reads; it owns almost no data. One aggregate endpoint
serves it, and each card is honest about its own source.

Done when:
- `GET /api/v1/fos/home` returns every section in one call, and a failing or slow source degrades only its own
  section;
- every card renders `loading`, `empty`, `not_configured` (with a Set up link), `error` and `ready`, and the honesty
  test passes on `/`;
- the layout follows the three container breakpoints of §3.1, with the chat dock open or closed;
- the Electron smoke reaches Home and first paint is under 1.5 s on the dev build with fakes (X31).

## 2. Sources

| Fact | Where (read 2026-11-22) |
|---|---|
| Home's widgets in this product: team map, Needs you, spend and billing, computers running, latest outputs, quick actions, first-run checklist | SPEC §1, §8 |
| Approvals show in Home Needs you | SPEC §6.10 |
| Unknown numbers absent, never 0; sample only behind `?sample=1`; honesty test | SPEC §6.7 |
| Graph `view=team`, node and edge kinds, performance budget, screen-reader table | SPEC §7.4, §6.6 |
| Chat dock width 300 to 760; `screen_context` at most 4,000 chars | SPEC §7.5 |
| First paint target | SPEC X31 |
| Container-query grid: wide at 1184 px and up is 320, fluid, 312; medium 640 to 1183; narrow one column; every card its own container | research/03 §4.1 |
| Needs you: blocked items, max 5, high priority first then longest waiting; Done today: finished since local midnight, max 3, caption "2 tasks · 1 run since midnight"; empty copy | glados-private `lib/home-today.ts` |
| Honest fixes: no static Live pill; counts from the real set, not a slice | research/03 §4.1 |
| GladOS Home has no team map, computers or month cost; these are new | research/03 §4.1, Risks |
| Library items and waves; `dashboard` and `first-run` blocks | library SPEC §11.0, §15.2.2, §15.2.7, §14.2 |

## 3. Screens

### 3.1 Route and layout

Route `/`, inside `app-shell`. The page content box is a container (`@container home`), so the layout follows the
space left by the sidebar and the chat dock, not the viewport. The `dashboard` block supplies the page header and grid
frame; its sample contents are replaced by the cards below.

| Container width | Grid | Order |
|---|---|---|
| 1184 px and up | 3 columns: 320, fluid, 312 | Left: Checklist (while open), Needs you, Done today. Centre: Team map, Latest outputs. Right: Spend, Computers, Quick actions |
| 640 to 1183 px | 2 equal columns | Checklist (span 2, while open); Needs you, Spend; Team map (span 2); Done today, Computers; Latest outputs (span 2); Quick actions |
| Under 640 px | 1 column | Checklist (while open), Needs you, Quick actions, Spend, Computers, Done today, Team (list form), Latest outputs |

Gaps and padding use library spacing tokens. Cards keep their height when empty, so the grid doesn't jump between
states.

**Header.** Greeting from the workspace timezone ("Good morning, Brody") and a status line built only from sections
that are `ready`: "3 need you · 2 computers running · $41.20 this month". A clause is dropped when its section isn't
ready. There is no fixed "All live" pill.

### 3.2 Cards

Library items and their waves: `page` W2, `card` W1, `typography` W2, `item` W2, `badge` W2, `button` W1, `tooltip`
W2, `empty` W2, `skeleton` W2, `error-line` W2, `sample-badge` W2, `dialog` W2, `textarea` W2, `toast` W2, `avatar`
W2, `scroll-area` W2, `hero-card` W3, `stat` W3, `big-number` W3, `progress` W3, `chip` W3, `hover-card` W3,
`count-up` W3, `in-view` W3, `stagger` W3, `aspect-ratio` W4, `ring-gauge` W5, `share-bar` W5, `dot-number` W5,
`spotlight` W5; blocks `app-shell` W2, `dashboard` W5, `first-run` W5. Set up affordances use M10's `SetupLink` and
`setupHrefFor`.

| Card | Library items | Content | Empty | Not configured |
|---|---|---|---|---|
| Needs you | `card`, `item` group, `badge` (priority, kind), `button` (Approve, Reject, Open), `dialog` + `textarea` (reject reason), `toast` | Up to 5 rows: pending approvals, blocked tasks, failing machines. Ordered high priority first, then longest waiting. Title, who it belongs to, age, estimate when an approval costs money. Total and "View all" per kind | `empty` "Nothing waiting on you." | none (all sources are local) |
| Done today | `card`, `item` group, `badge` (ok, failed), `typography` | Up to 3 rows: finished tasks, agent runs and renders since local midnight in the workspace timezone. Count with caption "2 tasks · 1 run · 1 render since midnight", failed count | `empty` "Nothing finished yet today." | none |
| Spend this month | `card`, `hero-card` with `dot-number`, `ring-gauge`, `share-bar`, `stat` | Known spend this budget period; "14 events have no price yet" when some are unpriced (never added as 0); budget ring with the alert tick and state (Under, Alert, Over, Hard stop); split by kind; `stat` Cloud credits (source "from Cloud computers"); `stat` Next invoice (source "from Stripe") | Ledger with no events: "$0.00" and "No spend recorded this month". No budget: inline `empty` "No monthly budget" with a button to `/usage` | Credits `stat` with `state="unconfigured"` and `setupHref={setupHrefFor('miosa')}`; invoice `stat` the same with `stripe` |
| Computers running | `card`, `item` group, `badge` (kind, state), `big-number`, `typography` | Each running machine: name, kind (Cloud computer, Sandbox, Your Mac), size, cost per hour or "Rate not given", running for, assigned to. Total per hour over known rates plus "1 without a rate" | `empty` "No computers running." with Make a computer | No cloud key and no registered Mac: `empty kind="unconfigured"` with `setupHref={setupHrefFor('miosa')}` and a "Register your Mac" link. Own Mac only: its rows plus a `SetupLink slug="miosa"` row |
| Team map | `card`, graph canvas (§3.3), `chip` (legend, status), `hover-card`, `empty`, `skeleton` | Compact map of departments and agents with live status dots; counts line "4 departments · 11 agents · 3 running" | No departments: `empty` "No departments yet." with a button to `/settings`. No agents: `empty` "No agents yet." with Add an agent | none (built from local records) |
| Latest outputs | `card`, `item` group with `aspect-ratio` thumbnails, `badge` (module, status) | Up to 6 renders and deliverables, newest first: thumbnail (signed 15-minute URL), title, module, status, age | `empty` "No renders or deliverables yet." with Start an edit | none. A storage failure drops the thumbnail, never the row |
| Quick actions | `card`, `button` x3, `tooltip` (disabled reason), `SetupLink` | Make a computer, Add an agent, Start an edit. Each is a link into its module's flow | none | per action: disabled with the provider's reason, plus a `SetupLink` when a connection is the cause (for example `llm` under Add an agent: "Agents need a model key to run") |
| Checklist | `first-run` block's checklist `item` group (Check draw), `progress`, `badge`, `button`, `SetupLink` | "6 of 11 steps", the next 3 open required steps with their Set up link or a Mark button for manual steps, "Open Setup" to `/settings/setup` | not shown once complete | each step's own Set up link |

**Common card states:** `loading` (`skeleton` in the card's real layout; hero and stat keep their faces), `error`
(`error-line` with the real message and Retry, which refetches only that section), `timeout` (as error, "Took too
long"), `ready`. Charts use their own `state` prop.

**Who sees what:** Spend is shown to manager and up (it is omitted for members). Needs you lists approvals the viewer
can decide, plus their own requests. Checklist is shown to admin and up. Quick actions below the viewer's role are
omitted. Cards of a module switched off in Settings are omitted.

### 3.3 Team map (compact)

- **Data:** `GET /api/v1/fos/graph?view=team` from the shared engine (§7.4), fetched after first paint when the card
  enters the viewport (`in-view`), cached per workspace and invalidated by the `agents` and `compute` topics.
- **Layout:** `web/src/graph/layouts/team.ts`, pure and unit-tested, with `compact` and `full` modes. Compact puts
  `core` at the centre, departments on the first ring by `position`, and agents on a second ring inside their
  department's arc. `person` and `computer` nodes are counted, not drawn. Above 120 drawn nodes a department's agents
  collapse into one `chip` with a count.
- **Size:** 360 px tall at wide, 320 px at medium. Under 640 px there is no canvas: the card shows the counts line and
  an `item` list of departments with agent counts, plus "Open the full map" to `/agents`.
- **Interaction:** hover shows a `hover-card` (name, department, status, current task); click goes to the agent's
  sheet through `node.data.href`. Keyboard: Tab enters the map, arrows move between nodes, Enter opens. The
  screen-reader table of nodes ships with it. Glass on chrome only; glyphs and edges stay crisp in token colours.
- **States:** `loading` (skeleton stage), `empty` (above), `error` (`error-line` and the list form as fallback).

### 3.4 Actions on Home

| Action | Calls | Rule |
|---|---|---|
| Approve | `POST /api/v1/fos/approvals/:id/approve` (X13) | Runs once; a double click executes once. 409 shows a `toast` with the reason |
| Reject | `POST /api/v1/fos/approvals/:id/reject` with `{reason}` | Reason required (the dialog won't submit without it) |
| Open (task, machine, output, run) | `href` supplied by the provider | Home never builds another module's route |
| Mark a manual step | `POST /api/v1/fos/settings/setup/steps/:id/mark` | admin and up |
| Quick action | provider `href` | omitted or disabled per §3.2 |
| Hide a card | `PUT /api/v1/fos/home/prefs` | Only Team map, Latest outputs and Quick actions can be hidden; Needs you, Spend, Computers and Checklist can't |

### 3.5 Sample mode, tour and screen context

- `/?sample=1` requests `?sample=1`: Go returns invented fixtures from `home/sample.go`, every card shows
  `sample-badge`, every action is disabled ("Sample data"), and nothing is written.
- First visit after the checklist completes offers a `spotlight` tour of Needs you, the team map, the chat dock toggle
  and Settings. It can be skipped and runs once per user (`tour_done_at`).
- `screen_context` (§7.5): route `/`, the selected node or row id, and a summary built from the same payload ("Needs
  you: 3 (Approve render v2, ...). Done today: 4. Spend this month: $41.20 of $200. Computers running: 2 at $1.10 an
  hour."), at most 4,000 chars, leaving out sections that aren't ready.

## 4. Data

### 4.1 Migration 202 `202_fos_home_prefs.sql`

**`fos_home_prefs`**

| Column | Type | Rule |
|---|---|---|
| workspace_id | uuid not null | references workspaces on delete cascade |
| user_id | text not null | |
| hidden_cards | text[] not null default `{}` | subset of `team`, `outputs`, `quick_actions` |
| tour_done_at | timestamptz null | |
| updated_at | timestamptz not null | |

PK `(workspace_id, user_id)`. RLS enabled and forced, with the §6.2 workspace policy and a second condition
`user_id = current_setting('app.user_id', true)`, so one member can't read another's prefs.

### 4.2 Read contracts (what Home reads, and from whom)

Home never queries another module's tables. Each input is an interface in `internal/founderos/home/contract` (types
only, no imports from module packages). Each provider implements it in a `home_source.go` file inside its own package
and registers it in its `Register` through `d.Home.Provide(...)`. A provider that is switched off is not called and
its section is omitted.

| Section | Reads from | Contract (Go) | Fields Home needs |
|---|---|---|---|
| needs_you | platform approvals (X13) pending | `Approvals.PendingFor(ctx, role, limit)` | id, kind, action_class, summary, estimate_cents or null, requested_by {kind, id, name}, created_at, expires_at, min_role, href; total |
| needs_you | M05 tasks blocked on a person | `Tasks.BlockedOnPeople(ctx, limit)` | id, title, priority (`high`, `normal`, `low`), owner {kind, id, name}, blocked_since, href; total |
| needs_you | M06 failing machines | `Compute.Failing(ctx)` | id, name, kind, reason, failed_since, href |
| done_today | M05 tasks and agent runs | `Tasks.DoneSince(ctx, t)`, `Runs.FinishedSince(ctx, t, limit)` | id, title or agent and summary, ok, finished_at, href; counts |
| done_today, outputs | M02 renders | `Renders.FinishedSince(ctx, t)`, `Renders.Latest(ctx, limit)` | id, title, status, finished_at, ok, media_key or null, aspect, href |
| outputs | M05 deliverables | `Deliverables.Latest(ctx, limit)` | id, title, agent name, status, at, media_key or null, href |
| spend | M11 month spend | `Usage.CurrentPeriod(ctx)` | period_start, period_end, known_cents, unpriced_events, by_kind [{kind, cents}], budget {cap_cents, alert_pct, hard_stop, used_pct} or null, credits {balance, unit} or null with a state, billing {next_invoice_cents, next_invoice_at} or null with a state |
| computers | M06 computers | `Compute.Running(ctx)` | id, name, kind, size, state, cost_per_hour_cents or null, running_since, assigned_to {kind, id, name} or null, href; `cloud_usable`, `own_mac_registered` |
| team | graph `view=team` | `Graph.TeamCounts(ctx)` (the canvas fetches the graph itself) | departments, agents, people, running |
| quick_actions | M06, M05, M02 | `Actions.Quick(ctx, role)` per provider | id, label, href, enabled, disabled_reason, setup_slug, min_role |
| checklist, header | M12 bring-up and profile | `Setup.Summary(ctx)`, `Profile.Basics(ctx)` | totals, next open steps, completed_at; workspace name, timezone |
| all | M10 | `connections.Status(ctx, slug)` | state and usable, for every Not configured decision |

**Rules for the merge** (pure functions in `home/merge.go`, ported from GladOS `home-today.ts`):
- Needs you priority: approvals are `high` when the class is `destroy` or `spend` or they expire within 12 h, else
  `normal`; tasks keep their own priority; failing machines are always `high`. Sort by priority rank, then
  `waiting_since` ascending (longest first), then kind (machine, approval, task), then id. Show 5, report the total.
- Done today: from local midnight in the workspace timezone to now. Rows newest first, 3 shown. Failed counts runs not
  ok plus renders that failed.
- Spend: `known_cents` excludes unpriced events; when every event is unpriced the value is null ("Not reported"),
  never 0.
- Computers: the per-hour total sums known rates only and reports how many have none.

## 5. API

### 5.1 Routes

| Method and path | Min | Class | Request, then response | Errors |
|---|---|---|---|---|
| GET `/api/v1/fos/home` | member | read | `?sections=needs_you,spend,...` (default all), `?sample=1`, then `HomePayload` | 401, 404 (workspace) only; source failures live inside sections |
| GET `/api/v1/fos/home/prefs` | member | read | `{hidden_cards, tour_done_at}` (own) | |
| PUT `/api/v1/fos/home/prefs` | member | write | `{hidden_cards?, tour_done?}` | 400 card not hideable |

Used, not owned: `POST /api/v1/fos/approvals/:id/approve|reject` (X13), `GET /api/v1/fos/graph?view=team` (§7.4),
`GET /api/v1/fos/media/:token` (§6.14), `POST /api/v1/fos/settings/setup/steps/:id/mark` (M12).

### 5.2 Shapes

```
HomePayload = {
  as_of, sample: bool,
  workspace: {name, timezone, local_date},
  greeting: {name, part_of_day},
  status_line: string[],                       // clauses from ready sections only
  sections: {                                  // a key is absent when omitted (role, module off, hidden)
    needs_you?:     Section<{total, rows: NeedsRow[], view_all: {kind, href, total}[]}>,
    done_today?:    Section<{count, tasks, runs, renders, failed, caption, rows: DoneRow[]}>,
    spend?:         Section<SpendPeriod>,
    computers?:     Section<{rows: ComputerRow[], per_hour_cents: int|null, without_rate: int}>,
    team?:          Section<{departments, agents, people, running, graph_href}>,
    outputs?:       Section<{rows: OutputRow[]}>,
    quick_actions?: Section<{actions: QuickAction[]}>,
    checklist?:     Section<{verified, marked, open, total, required_open, next: Step[]}>
  }
}
Section<T> = {state: "ready"|"empty"|"not_configured"|"error"|"timeout",
              data?: T, setup?: {slug, href}, error?: {code, message, ref}, source, as_of}
NeedsRow    = {kind: "approval"|"task"|"machine", id, title, detail, priority, waiting_since, age,
               owner: {kind, id, name}, estimate_cents: int|null, actions: ("approve"|"reject")[], href}
DoneRow     = {kind: "task"|"run"|"render", id, title, ok, at, age, href}
ComputerRow = {id, name, kind, size, state, cost_per_hour_cents: int|null, running_since, assigned_to, href}
OutputRow   = {kind: "render"|"deliverable", id, title, module, status, at, thumb_url: string|null, aspect, href}
QuickAction = {id: "make_computer"|"add_agent"|"start_edit", label, href, enabled, disabled_reason?, setup?: {slug, href}}
```

`SpendPeriod` carries the M11 fields of §4.2, with `credits_state` and `billing_state` each one of `ready`,
`not_configured` (plus `setup`) or `error`.

### 5.3 Behaviour

- Sections run concurrently, each with its own context and an 800 ms budget. A panic or error becomes that section's
  `error` with a `ref`; an overrun becomes `timeout`. The response is always 200 for a member of the workspace.
- `not_configured` is decided only by `connections.Status(...).usable` and always carries `setup.href` from
  `setupHrefFor`.
- Thumbnails are signed media URLs (15 min). The client refetches `outputs` when one expires.
- Target: p95 under 300 ms with fakes, measured in X31.

### 5.4 Live updates

The web app's single §6.5 subscription invalidates Home sections by topic, debounced 500 ms, and refetches only those
through `?sections=`:

| Topic | Sections |
|---|---|
| `approvals` | needs_you |
| `agents`, `threads` | needs_you, done_today, team, quick_actions |
| `compute` | computers, needs_you, team |
| `usage` | spend |
| `studio` | outputs, done_today, quick_actions |
| `connections` | every section with a `setup` or a `not_configured` state, plus quick_actions |
| `activity` with type `settings.*` | checklist, team, the header |

## 6. Jobs, integrations, env, metering and spend

- No jobs, no env vars, no external calls of its own. Every external state comes through providers and M10.
- No spend and no metering rows.
- Performance: the team graph and thumbnails load after first paint; the aggregate is the only request on the
  critical path besides the shell.

## 7. Agent tools

| Tool | Class | Args | Returns |
|---|---|---|---|
| `home.summary` | read | none | needs you (total and top 5 titles with kind and age), done today (count and caption), computers (running, per-hour total), spend (known cents, budget cap, unpriced count) only when the acting user is manager or up |

## 8. Build items

All items are testable with fakes. The Keys column lists optional one-off live checks.

| Id | Item | Done when | Keys |
|---|---|---|---|
| M01-B01 | Migration 202 with RLS and the user condition | migration test, tenancy suite, `go test ./internal/founderos/home -run TestHomePrefsUserScoped` | fakes |
| M01-B02 | `home/contract` interfaces, `d.Home.Provide`, and a `home_source.go` adapter in each provider package (approvals, M02, M05, M06, M11, M12, graph) | `-run 'TestEveryHomeSourceProvided\|TestModuleOffOmitsSection'` | fakes |
| M01-B03 | Graph `view=team` builder in `internal/founderos/graph` (core, department, agent, person, computer; `pillar`, `member_of`, `reports_to`, `runs_on`), if not already built; otherwise only its tests | `go test ./internal/founderos/graph -run 'TestTeamView'` (kinds, edges, invalidation by `agents`) | fakes |
| M01-B04 | Needs you merge | `-run 'TestNeedsYouOrder\|TestNeedsYouApprovalPriority\|TestNeedsYouRoleFilter\|TestNeedsYouTotalNotSlice'` | fakes |
| M01-B05 | Done today | `-run 'TestDoneTodayWorkspaceMidnight\|TestDoneTodayDST'` (Europe/London, 2026-03-29) `\|TestDoneTodayCaption` | fakes |
| M01-B06 | Spend section | `-run 'TestSpendUnpricedNeverZero\|TestSpendAllUnpricedIsNull\|TestSpendOmittedForMember\|TestCreditsNotConfigured\|TestBillingNotConfigured'` | fakes; live `MIOSA_API_KEY`, `STRIPE_SECRET_KEY` optional |
| M01-B07 | Computers section | `-run 'TestRateNullIsAbsent\|TestPerHourKnownOnly\|TestComputersNotConfigured\|TestOwnMacWithoutCloud'` | fakes; live `MIOSA_API_KEY` optional |
| M01-B08 | Outputs, quick actions, checklist, header and status line | `-run 'TestOutputsMergedNewestFirst\|TestQuickActionDisabledReason\|TestChecklistOmittedWhenComplete\|TestStatusLineReadyClausesOnly'` | fakes |
| M01-B09 | Aggregate handler: concurrency, budgets, isolation, `?sections`, sample | `-run 'TestHomeSectionIsolation'` (one provider panics, one sleeps 2 s: 200 within 1 s, others ready) `\|TestHomeSectionsFilter\|TestHomeSampleNeverWritten` | fakes |
| M01-A01 | Contract for §5.1 and §5.2 | `scripts/fos/contract-check` green; shape sample test; `npm run api:gen` clean | fakes |
| M01-A02 | Topic map (§5.4) and `home.summary` | `-run TestHomeSummaryTool`; vitest `web/src/modules/home/invalidation.test.ts` | fakes |
| M01-U01 | Route `/`, container grid, header, card order | `web/tests/e2e/home-layout.spec.ts` at 1440, 1024, 768 and 390 px, and at 1440 with the dock at 760 px (order matches §3.1) | fakes |
| M01-U02 | Needs you card with inline decisions | `home-needs-you.spec.ts` (double click approves once; reject needs a reason; already decided shows the 409 reason) | fakes |
| M01-U03 | Done today card | `home-done-today.spec.ts` | fakes |
| M01-U04 | Spend card | `home-spend.spec.ts` (unpriced line, no budget, member doesn't see it, Over and Hard stop states) | fakes |
| M01-U05 | Computers card | `home-computers.spec.ts` ("Rate not given"; with `miosa` forced off, Set up links to `/connections#miosa`) | fakes |
| M01-U06 | Team map compact | vitest `web/src/graph/layouts/team.test.ts` (deterministic, symmetric, spacing, collapse above 120); `home-team.spec.ts` (click opens the agent sheet; screen-reader table present; list form under 640 px) | fakes |
| M01-U07 | Latest outputs card | `home-outputs.spec.ts` (thumbnail is a signed URL; expiry refetches; storage error keeps the row) | fakes |
| M01-U08 | Quick actions card | `home-actions.spec.ts` (module off omits the action; `llm` forced off shows the reason and Set up) | fakes |
| M01-U09 | Checklist card | `home-checklist.spec.ts` (a fake key going live updates the count without reload; completion hides the card) | fakes |
| M01-U10 | Sample mode, tour, screen context | `home-sample.spec.ts` (every card badged, actions disabled, DB unchanged); `home-tour.spec.ts`; vitest `screen-context.test.ts` (at most 4,000 chars, no unready sections) | fakes |
| M01-U11 | Honesty, Electron smoke, first paint | `honesty.spec.ts` covers `/` with all `data-depends` regions; Electron smoke reaches Home; first paint under 1.5 s recorded in `BUILD-LOG.md` (X31) | fakes |

## 9. Tests

- Go: `internal/founderos/home/*_test.go` (names above); the tenancy suite on `/home` and `/home/prefs`, including a
  member of workspace A getting 404 with B's `X-Workspace-ID`; the contract samples.
- Pure merge functions have table tests ported from GladOS `home-today.ts` behaviour (priority rank, longest wait,
  limits, midnight boundary, caption wording).
- Web: vitest for the layout function, the invalidation map and the screen-context builder; Playwright files above;
  the route smoke and empty fresh-install state (every card empty or not configured, no console errors).
- Honesty: `/` declares `staticData.connections: ['miosa', 'stripe', 'llm']`; with all connections forced to Not set
  up, each `data-depends` region shows Not set up or Not configured, a Set up link to its slug and no number.

## 10. Out of scope

- GladOS Home's revenue, inbound comms, audience, brain freshness and KPI row (no matching FounderOS modules or
  sources). A module can add a Home section later through the contract.
- Drag-and-drop layout and card resizing.
- Writing anything other than prefs; decisions go through the platform approval routes.

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Who sees spend and billing | Manager and up; omitted for members |
| Q2 | Who builds the `view=team` graph and its layout | M01 builds them if absent (M01-B03, M01-U06); M05 may reuse the `full` mode |
| Q3 | Which month the spend card shows | M11's current budget period |
| Q4 | The library `dashboard` block's fixed contents (3 heroes, 4 stats, charts) don't match Home | Use its page frame and grid only; compose the cards from items |
| Q5 | Should a budget hard stop or a connection error appear in Needs you | No: Needs you stays approvals, blocked tasks and failing machines; the Spend card and Connections show the rest |
| Q6 | What counts as a failing machine | M06's `Failing()` decides; Home only orders and shows it |
| Q7 | Timezone when a workspace has no profile yet | The client's `X-Timezone` header, and the caption names the zone used |
