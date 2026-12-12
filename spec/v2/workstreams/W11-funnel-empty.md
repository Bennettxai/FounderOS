# W11 Funnel and empty states

Version 1.0, written 2026-11-23. Phase P4 (master §5). Migrations 260 to 264, none planned (§7). Read with `spec/v2/SPEC.md`; where the two disagree the master wins, and where the master and `spec/NEXT-SPEC-NOTES.md` disagree, the notes win.

**Inputs:** `spec/NEXT-SPEC-NOTES.md` §11; master §3.3 and D6; `research/v2/01-gladOS-layouts.md` §10 and key fact 2, with captures `funnel.png`, `funnel--full.png`, `funnel--not-set-up.png`; `spec/modules/M04-funnel.md`; `web/src/modules/funnel/**`; a read of every module in `web/src/modules/**` for screens that replace themselves with one block (§6); `web/tests/e2e/honesty.spec.ts`.

**Decisions this workstream carries:** D6 (empty and not-set-up states keep the full layout everywhere), and master run rule 6 (honest or absent).

---

## 1. Purpose

Two jobs.

1. **Funnel parity.** The Funnel takes GladOS's card grid: a two-row header, then Touches, New leads and Converted, and Revenue at 1 : 2 : 1, then Pipeline beside the insight hero, then Links and Channels half and half, then a footer of source chips. Every 2.0 number and function finds a home in that grid. When nothing is set up, **the grid stays exactly as it is**: each card shows its own Not configured chip with Set up inside it, number slots show the dot-digit dash, and Preview with sample data stays in the footer.
2. **Master §3.3 everywhere.** Every module's routes keep their layout when empty or not set up. W11 adds the honesty runner's "layout kept" assertion for every route, and lists the 2.0 screens that still replace the page, with the workstream that fixes each.

## 2. Brody's intent, in his words

As recorded in `spec/NEXT-SPEC-NOTES.md` §11 (2026-11-23):

> "Close to right: Funnel is almost exactly what he wants."
>
> "Before setup: it shows the same layout as his GladOS Funnel, blank, even when nothing is set up yet. No different empty-state layout."

And master §3.3, which generalises it: "A screen with no data, or with a service that isn't set up, keeps its full layout. Each card shows its own state … A screen is never replaced by a single empty block."

One consequence follows from the two together: the not-set-up Funnel must match the ready Funnel, so the ready Funnel must take the GladOS grid too. 2.0's ready sections (stage funnel, lanes, stats, trend, attention rail, decay map) are re-homed in that grid, none dropped (W11-08).

---

## 3. What W11 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/modules/funnel/**` | every Funnel screen and sheet |
| `web/src/app/routes/funnel/**` | Funnel routes |
| `desktop/backend-go/internal/founderos/funnel/**` | the card computations and the not-configured shapes |
| `docs/founderos/openapi/funnel.yaml` | the Funnel contract fragment |
| `web/tests/e2e/funnel-*.spec.ts`, `web/tests/e2e/funnel-honesty.ts`, `web/tests/e2e/mocks/funnel.ts` | Funnel e2e, honesty cases and mocks |
| `web/tests/e2e/layout/funnel-*.spec.ts` | Funnel layout tests (on W16's harness) |
| `web/tests/e2e/honesty.spec.ts` | the layout-kept assertion and the aria-label number check |
| `web/tests/e2e/layout-kept.ts` | new: the region registry and the exceptions list |
| `web/tests/e2e/mock-api.ts` | only the `data: 'empty'` switch |
| `data-region` tags on Compute, Connections and Settings routes | the modules no other 2.1 workstream rebuilds |
| `research/v2/parity/funnel*.png` | Funnel screenshot pairs |
| migrations 260 to 264 | reserved; none planned |

**Must not touch:**
- Other modules' screens. Where a route on the §6 list belongs to another workstream, that workstream fixes it; W11 supplies the assertion that proves the fix.
- Other modules' mocks, except to ask each owner (through the coordinator) for its `empty` fixture.
- `web/tests/e2e/layout/harness*` (W16), the flicker harness (W03), the kit and the library repo, `~/projects/glados`.
- The Funnel's stage model, attention rules, source merging and lead magnet rules (M04 §6.2): ported numbers stay exactly as they are.
- `desktop/backend-go/internal/founderos/funnel/home_source_w04.go`: W04's new adapter file. W11 supplies the methods it calls (W11-27).
- **Shared:** W12 hooks the Funnel fakes into its fake-state store in P6; W13 rebuilds Compute's Terminal and Editor tabs in P7. W11 only adds `data-region` attributes to `compute/list.tsx` and `compute/detail.tsx` and to the Settings and Connections route roots, committed by explicit path, and W06's Settings section (`settings/tabs/workspace.tsx`) is left to W06.

---

## 4. Items

Every item is done when its named test passes in the P4 gate and `BUILD-LOG.md` has a row. "Layout test" means a W16 harness spec in `web/tests/e2e/layout/`, checking region boxes against research 01 §10 within the stated tolerance. Go tests run in `desktop/backend-go/internal/founderos/funnel`.

### 4.1 Funnel parity

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W11-01 | **Two-row header.** Row 1: a `pill-nav` of Overview · Attribution · Push now {n} · Save now {n} · Journeys {n} · Archive {n} · Lead magnets, counts shown only when a CRM is live; on the right a round Refresh (manager+) and "Connect a CRM" while no CRM is live (to `/connections#attio`). Row 2: "Funnel" (about 48 px, light) with a copy-link icon button; on the right the period pill ("Last 90 days"), the words "compared to", and the compare range pill (the computed date range for previous or year, or "No comparison") | layout test `layout/funnel-overview.spec.ts` (header rows and order); `funnel-frame.spec.ts` "tabs, counts only when live, connect a CRM, copy link" | P4 | W16 harness |
| W11-02 | **Row 1, 1 : 2 : 1, 392 px.** Touches: a step-line chart over the last 6 months, Monthly or Weekly (2.0's `grain`), with a Touches · Stages switch that shows 2.0's stage trend from `fos_funnel_daily`. New leads and Converted stacked (186 px each): a dot-digit count, a 7-column weekday dot matrix (M to S), a peak chip, a vs-previous chip (2.0's delta; "Not recorded" before the first daily row), and an arrow to Journeys filtered to that stage. Revenue: the converted value for the period, its delta, bars for Organic, Ads and CRM inbound, and "{n} closed in the period, split by how each deal entered." Non-USD values show in their own currency, never converted | layout test `layout/funnel-overview.spec.ts` (ratio 1 : 2 : 1 ± 0.05, row 392 ± 8, stacked 186 ± 6); `funnel-overview.spec.ts` "row 1 cards" | P4 | L-W11-1 |
| W11-03 | **Row 2, Pipeline beside the insight hero, 459 px** (853 : 271 at 1144). Pipeline: five stage columns (First touch, Engaged, Nurtured, Opted in, Converted) with the count and the conversion from the previous stage, rounded bars joined by dotted connectors, the leak stage (lowest conversion) in the accent; the lane `select` (2.0's lanes) and "{n} active · {m} stalled" in its header; at the bottom a "Type / to jump to a stage or a view" field that jumps to Journeys by stage or to any tab. Insight hero: "Converted, all active journeys" as a dot-digit percent, then a callout naming the leak ("The leak is Nurtured → Opted in: {pct} convert. {n} journeys are waiting there.") with two chips, Push now ({n}) and Save now ({n}) | layout test `layout/funnel-overview.spec.ts` (ratio 853 : 271 ± 0.05, row 459 ± 8); `funnel-overview.spec.ts` "leak highlighted, jump field, push and save chips" | P4 | L-W11-2 |
| W11-04 | **Row 3, Links and Channels, half and half.** Links: the top 5 tracked content items by clicks (Trakyo), each with clicks, bookings and revenue. Channels: leads, bookings and revenue by first-touch channel (Trakyo); with only a CRM live, leads by first-touch channel from the journeys, with bookings and revenue reading "Not tracked" | layout test `layout/funnel-overview.spec.ts` (½ + ½ ± 4); `funnel-overview.spec.ts` "links and channels" | P4 | |
| W11-05 | **Footer chip row.** The source state ("Attio and GoHighLevel, read live", or "CRM not keyed"), Set up, Preview with sample data, and a chip per connector (Attio, GoHighLevel, Trakyo, BusinessOS CRM once M04-B07 exists) with its state | `funnel-frame.spec.ts` "footer chips in every state" | P4 | |
| W11-06 | **Push now and Save now are tabs again,** as in GladOS. Each opens its full attention list (name, stage, days quiet, likelihood, open in the CRM), sorted by the 2.0 rule, paged. `?focus=push\|save` stays the URL | `funnel-overview.spec.ts` "push and save tabs list the full queue"; Go `TestAttentionPaged` | P4 | |
| W11-07 | **The decay map moves to Journeys,** at the top of the table: stage rows by quiet buckets (0 to 7, 8 to 21, 22 to 45, 46 to 90 days), and a click on a cell filters the table to that stage and bucket | `funnel-journeys.spec.ts` "decay map filters the table" | P4 | |
| W11-08 | **Every 2.0 number has a home.** Active journeys and stalled now (Pipeline header), converted in period (Converted), median days to convert (Converted subline), stage counts and conversions (Pipeline), lanes (Pipeline's lane select and Revenue's bars), the trend (Touches · Stages), Push now and Save now (tabs and insight chips), the decay map (Journeys), Closed Lost (Archive and a Pipeline footnote) | `funnel-overview.spec.ts` "every 2.0 overview field rendered" (walks the 2.0 `FunnelOverview` fields against the fixture) | P4 | |
| W11-09 | **Not set up keeps the grid.** With no source keyed, every region of the ready Overview is present at the same box within 4 px | layout test `layout/funnel-not-set-up.spec.ts` (each region box equal to the ready run's ± 4) | P4 | W16 harness |
| W11-10 | **Each card carries its own state.** With no source keyed, every card keeps its title and caption. Number slots show the dot-digit dash (`DotNumber value={null}`), money shows the dash mark, weekday dots are all unlit, bars are empty tracks, and charts show empty axes. Each card that needs a source shows its own Not configured chip, one sentence and Set up to that source: CRM cards to `/connections#attio` and `/connections#gohighlevel`, Links and Channels to `/connections#trakyo`. Pipeline reads "No journeys yet. Connect a CRM and the funnel fills itself." The insight hero shows its dots, "Nothing to read yet" and the callout "Connect Attio or GoHighLevel and this card starts reading the pipeline." Tab counts are hidden | `honesty.spec.ts` (Funnel cases: a Set up link inside each dependent card, no digits, no digit in any aria label); `funnel-overview.spec.ts` "not set up cards" | P4 | W11-21, W11-24 |
| W11-11 | **A real zero is a zero.** With a CRM live and nothing in range: dot-digit 0, "None in this range", "No touches in the last 6 months", and "+0 vs previous period" when the previous period was recorded | `funnel-overview.spec.ts` "live zero" | P4 | |
| W11-12 | **Partial.** A CRM live with Trakyo not set up: Links and Channels show Trakyo's Not configured inside their cards while the rest is live. A source that errors shows the error line with Retry inside its own cards, and the partial banner names it | `funnel-overview.spec.ts` "partial: one source missing, one source erroring" | P4 | |
| W11-13 | **Attribution keeps its layout** without Trakyo: controls, headline stats (dash), content to cash (empty steps), content share, leaderboard (header with an in-table Not configured row), channels, timeseries axes and leads by warmth, each with Trakyo's Set up inside, plus Preview with sample data | `funnel-attribution.spec.ts` "not set up keeps the layout"; layout-kept assertion | P4 | W11-21 |
| W11-14 | **Journeys and Archive keep their layout** without a CRM: the filter bar, the decay map, the table header and one in-table row with Not configured and Set up | `funnel-journeys.spec.ts`, `funnel-archive.spec.ts` "not set up keeps the layout" | P4 | W11-21 |
| W11-15 | **Lead magnets with none registered** keep the charts (empty axes), the status filter and the table, with "No lead magnets registered yet." and Register inside the table | `funnel-lead-magnets.spec.ts` "empty register keeps the layout" | P4 | |
| W11-16 | **The API answers with shapes, not 503.** `GET /funnel/overview`, `/funnel/journeys`, `/funnel/archive` and `/funnel/attribution` answer 200 when their source isn't keyed, with each card's `state` and `setup` and null numbers (§8). `GET /funnel/status` adds `counts`, null when no CRM is live. `GET /funnel/attention` serves the Push now and Save now tabs | Go `TestOverviewShapeNotConfigured`, `TestOverviewShapePartial`, `TestStatusCounts`, `TestJourneysShapeNotConfigured`, `TestAttributionShapeNotConfigured` | P4 | |
| W11-17 | **The new card numbers are computed in Go,** from the same live reads and daily counts as 2.0: weekday counts and the peak, the touches series, the leak stage, the converted percent, Links and Channels | Go `cards_test.go`: `TestWeekdayCounts`, `TestPeakDay`, `TestTouchesSeries`, `TestLeakStage`, `TestInsightConverted`, `TestLinksTopFive`, `TestChannelsCRMOnly` | P4 | |
| W11-18 | **Sample preview unchanged.** `?sample=1` renders the badged sample world in the same grid and writes nothing (409 on writes) | `funnel-frame.spec.ts` "sample in the new grid, writes refused" | P4 | |
| W11-19 | **Screenshot pairs:** ready and not set up, each beside its GladOS capture | artifacts `research/v2/parity/funnel.png`, `research/v2/parity/funnel--not-set-up.png` | P4 | W16 capture pipeline |

### 4.2 The §3.3 rule on every route

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W11-20 | **Region registry.** Every route's top-level regions carry `data-region="<id>"`, and `web/tests/e2e/layout-kept.ts` lists them per route in order, taken from the ready layout. W11 tags Funnel, Compute, Connections and Settings; each other module's owner tags its routes in its own workstream (W04 Home and Usage, W05 Agents and Chats, W06 Brain, W07 Skills, W08 Blueprint, W09 Studio, W10 Lab) | `web/tests/e2e/layout-kept.spec.ts` "every route in ROUTES has a registry entry, and every listed region exists in the ready run" | P4 | owners' tags |
| W11-21 | **The "layout kept" assertion** in the honesty runner (§5.2), run twice per route: with every connection not set up, and with the empty data fixture | `honesty.spec.ts` "layout kept" (one test per route and mode) | P4 | W11-20, W11-22 |
| W11-22 | **An empty data mode.** `mock-api.ts` gains `data: 'empty'`, which asks each module's mock for its `empty` fixture (zero rows, sources live). W11 writes the Funnel's; each owner writes its module's | `layout-kept.spec.ts` "empty mode reaches every module mock" | P4 | owners' fixtures |
| W11-23 | **Exceptions, each with its reason** (§5.3). The runner fails on an exception with no reason, or on an exception whose route no longer exists | `layout-kept.spec.ts` "exceptions are reasoned and current" | P4 | |
| W11-24 | **A dot digit can't hide a number.** `DotNumber` draws digits as SVG and names them in `aria-label`, so the 2.0 runner's `innerText` check can't see a dot-digit 0. Number-free regions now also fail on a digit in any `aria-label` or `[role="img"]` name inside them | `honesty.spec.ts` "aria labels in number-free regions"; a planted `DotNumber value={0}` fixture that must fail it | P4 | |
| W11-25 | **Every route on the §6 list passes.** W11 fixes the Funnel rows; the other rows are fixed by their owners, and W11 records each route's result in `BUILD-LOG.md` | the layout-kept run green on every §6 route | P4 | W04, W06, W07, W09, W10 |
| W11-26 | **Quality bar.** Every Funnel route passes the flicker harness in both modes, browser and packaged app, with no clipping at the minimum window size from 100% to 150% zoom | W03 flicker harness over Funnel routes | P4 | W03 |

### 4.3 Asks from other workstreams

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W11-27 | **Service methods for Home** (W04's ask). `funnel.Service.RevenueSplit(ctx, from, to)` returns cents by source (Organic, Ads, CRM inbound, and Trakyo-attributed bookings), each null when its source isn't live, never 0. `funnel.Service.InboundByChannel(ctx, from, to, bucket)` returns new first touches by channel per hour or day. W04 writes its own adapter, `funnel/home_source_w04.go` | Go `TestRevenueSplitRange`, `TestInboundByChannelRange`, `TestHomeMethodsNullWhenNotConfigured` | P4 | |

**Count:** 27 items.

---

## 5. Screens and the rule

### 5.1 Funnel Overview `/funnel`, **parity** (`funnel.png`, `funnel--full.png`, `funnel--not-set-up.png`)

Widths at 1440 for a 1144 px content box (research 01 §10); the layout tests check ratios, heights and order inside FounderOS's content box.

| Region | Size | Ready | Not set up | Kit items |
|---|---|---|---|---|
| Header row 1 | full | tabs with counts; Refresh; Connect a CRM | tabs without counts; Connect a CRM | `pill-nav`, `badge`, `button` |
| Header row 2 | full | "Funnel", copy link; period · "compared to" · range | same | `typography`, `button`, `select` |
| Touches | 1 of 1 : 2 : 1, 392 tall | step line; Monthly · Weekly; Touches · Stages | empty axes; Not configured (CRM) + Set up | `card`, `line-chart` (step, L-W11-1), `toggle-group`, `badge`, `button` |
| New leads / Converted | 2, stacked 186 + 186 | dot digit, weekday matrix, peak, vs previous, arrow | dot-digit dash, unlit matrix; Not configured + Set up | `card`, `dot-number`, `dot-matrix`, `chip`, `delta`, `button` |
| Revenue | 1 | money, delta, three lane bars, footnote | dash, empty tracks; Not configured + Set up | `card`, `typography`, `delta`, `bar` |
| Pipeline | 853 of 1144, 459 tall | stage columns, dotted connectors, leak in accent, lane select, jump field | chip, "No journeys yet.", sentence, Set up, centred; the jump field stays | `card`, `funnel-step` (columns, L-W11-2), `select`, `command` |
| Insight hero | 271 | dot-digit percent, leak callout, Push and Save chips | dots, "Nothing to read yet", the connect callout | `card`, `dot-number`, `card` (nested callout), `chip` |
| Links · Channels | ½ + ½ | top 5 items; channels | Not configured (Trakyo) + sentence + Set up in each | `card`, `table`, `item`, `badge`, `button` |
| Footer | full | source chip, Set up, Preview with sample data, connector chips | same | `chip`, `button`, `sample-badge` |

**Library requests** (logged in `BLOCKERS.md` as "library request: <name> (W11)"):

| ID | Item | What it needs |
|---|---|---|
| L-W11-1 | `line-chart`, `curve="step"` | a step interpolation for the Touches card |
| L-W11-2 | `funnel-step`, columns layout | stage columns with the big number and conversion above rounded bars, dotted connectors between the bars, and a `leak` index drawn in the accent |

Attribution, Journeys, Archive and Lead magnets keep their 2.0 regions (M04 §3.5 to §3.8), each keeping its layout when not set up (W11-13 to W11-15). Journeys gains the decay map at the top (W11-07).

### 5.2 The "layout kept" assertion

For every route in `ROUTES` that isn't an exception, the honesty runner renders the route twice, once with every connection `not_set_up` and once with `data: 'empty'`, and checks:

1. **Every region is there.** Each `data-region` id that `layout-kept.ts` lists for the route is present and visible, with a box of at least 48 × 48 px.
2. **In the same order.** The regions appear in the registry's order in the DOM.
3. **No single block stands in for the page.** No element with `data-kind="empty"` or `data-kind="unconfigured"` (the kit `empty` item) covers more than half of `main`'s area.
4. **Each card says its own state.** In the not-set-up run, every `[data-depends]` region whose sources are all not set up holds its own `a[href*="/connections#"]` Set up link.
5. **No number without a source** (the 2.0 rule, with W11-24): no digit in the `innerText` or the aria names of number-free regions.

A real zero (a source live, nothing in range) is checked by each module's own e2e, not by this run, because the honesty run has no live source.

### 5.3 Exceptions (`LAYOUT_KEPT_EXCEPTIONS`)

| Route or view | Why it may replace its area |
|---|---|
| `/welcome` (`settings/welcome.tsx`) | the first-run Set up screen; master §3.3's one exception |
| Compute's per-computer Viewer, Files and Terminal tabs while the computer is stopped (`compute/detail.tsx` line 103, `compute/tabs.tsx` lines 104 and 210) | nothing can run on a stopped computer; the tab frame stays and Start is the action |
| Not-found views (`studio/thread.tsx` 141, `studio/watch.tsx` 67, `compute/detail.tsx` 365, `agents/agent-thread.tsx` 60, `settings/join.tsx` 66) | the object doesn't exist; there is no layout to keep |
| Role views (`studio/states.tsx` 99, the Usage billing and credits role lines) | the viewer may not see the screen |

---

## 6. 2.0 screens that replace the page today, and must change

Found by reading `web/src/modules/**` at `c6184da` (2026-11-23) for early returns and ternaries that render an empty or not-configured block in place of a screen or a whole region. The layout-kept run (W11-21) is the check of record; it will catch anything this read missed.

| # | Route | Where in 2.0 | What replaces it | Fixed by |
|---|---|---|---|---|
| 1 | `/funnel` | `funnel/overview.tsx` lines 187 and 191 | `CRMNotConfigured`: one not-configured block for the whole page | W11 (W11-09, W11-10) |
| 2 | `/funnel/journeys` | `funnel/journeys.tsx` lines 117 and 138 | `CRMNotConfigured` | W11 (W11-14) |
| 3 | `/funnel/archive` | `funnel/journeys.tsx` line 173 | `CRMNotConfigured` | W11 (W11-14) |
| 4 | `/funnel/attribution` | `funnel/attribution.tsx` lines 218 and 224 | `TrakyoNotConfigured` | W11 (W11-13) |
| 5 | `/lab`, `/lab/radar`, `/lab/breakouts`, `/lab/playbook`, `/lab/ideas`, `/lab/ledger` | `lab/common.tsx` lines 83, 87 and 96 (`LabPage`) | `NotConfiguredCard`: one card for the whole page, below the frame | W10 (W10-21) |
| 6 | `/lab` Launch radar | `lab/today.tsx` line 115 | the region vanishes when there are no launches | W10 (W10-11) |
| 7 | `/skills` | `skills/tree/screen.tsx` line 174 | `SkillsEmpty` when the registry has no skills | W07 |
| 8 | `/brain` (knowledge tree) | `brain/tree/screen.tsx` lines 127 to 129 | `kg-empty` in place of the whole stage | W06 (the redesigned Brain page must pass) |
| 9 | `/studio/footage` (Search) | `studio/footage.tsx` lines 138 to 151 | `footage-empty` in place of the search, facets and grid | W09 (W09-55) |
| 10 | `/studio/queue` (workers) | `studio/queue.tsx` lines 196 to 205 | the no-workers block in place of the workers section | W09 (W09-20) |
| 11 | `/usage/billing` | `usage/billing.tsx` lines 66 to 71 | one Stripe NotSetUp card for the tab | W04 |
| 12 | `/usage/credits` | `usage/credits.tsx` lines 48 to 53 | one MIOSA NotSetUp card for the tab | W04 |
| 13 | `/usage/models` | `usage/models.tsx` lines 45 to 46 | the empty block in place of the chart and table | W04 |

Checked and fine (the state sits inside its own card or region, and the layout stays): Home's cards (`home/*.tsx`, all `inline`), `usage/spend.tsx` 109, `usage/budgets.tsx` 262, `compute/list.tsx` 426, `brain/files.tsx` 67, `agents/roster.tsx` 227, `blueprint/screen.tsx` 481 (a card floating on the canvas), `usage/overview.tsx` 92 (a line above the full layout).

---

## 7. Data and migrations

**No migrations are needed.** The new cards are computed from what 2.0 already reads: live CRM journeys and their touches (weekday counts, the touches series, the leak, the converted percent), `fos_funnel_daily` (the stage trend, revenue by lane), and Trakyo's live reads (Links, Channels). Journeys, touches and contacts are still never written to Postgres (M04 §4). The layout-kept work is web-side. Range 260 to 264 stays reserved for W11 fixes; if one is used, the new table has `enable` and `force row level security`, the SPEC §6.2 policy and a tenancy seed, and `TestEveryFosTableHasForcedRLSAndPolicy` covers it.

---

## 8. Contract fragments (`docs/founderos/openapi/funnel.yaml`)

```yaml
CardState: { type: string, enum: [ready, empty, not_configured, partial, error] }
CardMeta:  { state: CardState, setup: string|null, error: string|null }   # setup is "/connections#<slug>"

FunnelOverview:            # 200 in every state but a total failure; 503 not_configured is retired
  state: CardState
  sources: [FunnelSourceStatus]
  period, grain, compare, lane
  cards:
    touches:   { meta: CardMeta, series: touches|stages, grain, recorded: boolean,
                 points: [{ at, count: integer|null }],
                 stage_points: [{ at, counts: { first_touch, engaged, nurtured, opted_in, converted } }] }
    new_leads: { meta: CardMeta, count: integer|null, by_weekday: [integer|null] (7, Mon first),
                 peak: { weekday, count }|null, vs_previous: { value: number|null, recorded: boolean } }
    converted: { meta: CardMeta, count: integer|null, by_weekday: [integer|null], peak: …|null,
                 vs_previous: …, median_days_to_convert: number|null }
    revenue:   { meta: CardMeta, total: { amount_cents: integer|null, currency: string },
                 other_currencies: [{ currency, amount_cents }], delta: number|null,
                 lanes: { organic: integer|null, ads: integer|null, crm_inbound: integer|null },
                 closed_count: integer|null }
    pipeline:  { meta: CardMeta, lane, active: integer|null, stalled: integer|null,
                 stages: [{ stage, label, count: integer|null, conv_from_prev: number|null }],
                 leak_stage: string|null, closed_lost: integer|null }
    insight:   { meta: CardMeta, converted_pct: number|null, leak_text: string|null,
                 push_total: integer|null, save_total: integer|null }
    links:     { meta: CardMeta, items: [{ label, url, clicks, bookings, revenue_cents: integer|null }] }
    channels:  { meta: CardMeta, items: [{ channel, leads, bookings: integer|null, revenue_cents: integer|null }] }
  # kept from 2.0 for screen context and the assistant: stages, stats, trend, attention, decay_map, closed_lost

FunnelStatus:              # adds
  counts: { push_now: integer|null, save_now: integer|null, journeys: integer|null, archive: integer|null }

/funnel/attention:         # new; member; read
  get: { parameters: [kind (push|save), limit, cursor],
         200: { items: [FunnelAttentionItem], next_cursor, total: integer|null, meta: CardMeta } }

/funnel/journeys, /funnel/archive:   # 200 with { items: [], meta: { state: not_configured, setup } } when no CRM
/funnel/attribution:                 # 200 with each region's meta and null numbers when no Trakyo key
```

Events and writes are unchanged (M04 §5).

---

## 9. Risks

1. **The "zeros in dot digits" reading conflicts with honest-or-absent.** GladOS's not-set-up Funnel drew a dot-digit 0 and "$0". In FounderOS a zero claims a real count, and with no source keyed the count is unknown (run rule 6, master §3.3). This spec draws the dot-digit dash instead and keeps the dot digit's place, size and look, and shows a real 0 the moment a live source reports zero. Brody decides (Q-W11-1).
2. **Retiring 503 `not_configured` changes four routes' contracts.** Mitigation: the Go shape tests (W11-16) and the honesty run pin the new answers; the web switches in the same commit as `api:gen`.
3. **The registry needs upkeep.** A layout change must update `layout-kept.ts`, or the run fails. That is the intent; owners update their own entries.
4. **Other owners' rows on the §6 list** can slip. Mitigation: W11-25 makes the list a gate item and records each route in `BUILD-LOG.md`.
5. **Links depends on what Trakyo exposes.** GladOS's card said "tracked short links"; whether Trakyo's API returns links as objects is unverified, so the card reads content items by clicks (2.0's attribution data) until it is (Q-W11-4).

---

## 10. Open questions, mapped to master §11

Each default lets the build continue.

| # | Question | Default | Master §11 |
|---|---|---|---|
| D6 | Do empty and not-set-up states keep the layout everywhere? | Yes, decided | D6 (decision) |
| Q-W11-1 | Not set up: a dot-digit 0 (as GladOS drew it) or the dot-digit dash? | The dash, because no source means no count (run rule 6, §3.3). A real 0 shows as soon as a live source reports zero. If Brody wants the literal 0 back, it needs his explicit exception to honest-or-absent | new row for §11 |
| Q-W11-2 | Push now and Save now: tabs (GladOS) or the 2.0 rail on Overview | Tabs, with full paged lists, and the insight hero's chips as shortcuts | new row for §11 |
| Q-W11-3 | Where the 2.0 decay map lives in the GladOS grid | At the top of Journeys, as a filter | new row for §11 |
| Q-W11-4 | Links: Trakyo short links, or content items by clicks | Content items by clicks until Trakyo's link objects are verified | new row for §11 |
| Q-W11-5 | Is a module that can do nothing without a key (the Lab, the Funnel) a "first-run Set up screen" under §3.3? | No. Only `/welcome` is; the Funnel and the Lab keep their layouts with Set up inside each card | §3.3 and D6; for the coordinator to confirm |
