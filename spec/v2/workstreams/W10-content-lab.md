# W10 Content Lab

Version 1.0, written 2026-11-23. Phase P4 (master §5). Migrations 255 to 259, none planned (§6). Read with `spec/v2/SPEC.md`; where the two disagree the master wins, and where the master and `spec/NEXT-SPEC-NOTES.md` disagree, the notes win.

**Inputs:** `spec/NEXT-SPEC-NOTES.md` §10 (the 2026-11-23 update); `research/v2/01-gladOS-layouts.md` §9 and key fact 5, with captures `lab.png`, `lab--full.png`, `lab-breakouts.png`, `lab-creatorverse.png`; GladOS `components/lab/v2/shared/HeroGraphs.tsx`, `graph3d.ts` and `lib/lab/view/hero-graphs.ts` at `origin/main` (read with `git show` only); `spec/modules/M03-content-lab.md`; `web/src/modules/lab/**`.

**Decisions this workstream carries:** D2 (the redesign keeps only the creator network and the breakouts chart from his original main page) and D6 (empty and not-set-up states keep the layout).

---

## 1. Purpose

Content Lab keeps its idea (four questions: what to make now, how my posts are really doing, what breakouts share, is any of this right) and every piece of 2.0's data and function. Its pages are redesigned in the kit's look, so the Lab reads like the rest of FounderOS rather than like a separate app.

Two widgets carry over from GladOS's Today page unchanged in behaviour, and are **parity items**:
1. **The creator network:** a slowly turning 3D graph of the creators he tracks, sized by their breakouts, linked when they covered the same launch or share a topic.
2. **The breakouts chart:** every judged post from the last 14 days, plotted as a multiple of its creator's normal on a log scale against its age, with the open window (the last 7 days) shaded and this week's breakouts glowing.

Everything else on every Lab page is new layout in the kit's look.

## 2. Brody's intent, in his words

As recorded in `spec/NEXT-SPEC-NOTES.md` §10 (2026-11-23):

> "The general idea of Content Lab stays."
>
> "The page is redesigned to fit FounderOS's aesthetic. His original didn't match the UI changes that came before it, and this version fixes that."
>
> "What to keep from his original main page: only two widgets, the creator graph and the breakouts widget. Everything else on the page is open to redesign."

And among the things he called important: "Content Lab redesigned, keeping its creator graph and breakouts widgets."

---

## 3. What W10 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/modules/lab/**` | every Lab page, sheet and hook |
| `web/src/app/routes/lab/**` | Lab routes |
| `desktop/backend-go/internal/founderos/contentlab/**` | the Go side: page passthrough, the not-configured page shell (W10-21) |
| `desktop/backend-go/internal/founderos/cintel/**` fake fixtures | the Go fake's sample and fixture pages, with hero graphs |
| `services/content-lab/**` view-model builders | the Today view's `hero_graphs`, Breakouts' `creator` filter, hero A's previous-period dots |
| `services/content-lab/openapi.internal.yaml` | the internal contract |
| `docs/founderos/openapi/contentlab.yaml` | the Go contract fragment |
| `web/tests/e2e/lab-*.spec.ts`, `web/tests/e2e/lab-honesty.ts`, `web/tests/e2e/lab-helpers.ts`, `web/tests/e2e/mocks/lab.ts` | Lab e2e, honesty cases and mocks |
| `web/tests/e2e/layout/lab-*.spec.ts` | Lab layout tests (on W16's harness) |
| `research/v2/parity/lab-*.png` | Lab screenshot pairs |
| migrations 255 to 259 | reserved; none planned |

**Must not touch:**
- `~/projects/glados`: frozen. The two widgets are ported by reading GladOS with `git show origin/main:<path>` only.
- `~/projects/glassmorphic-components-founderos` and `web/src/components/ui/**`: the widgets are library requests (§5.3), not FounderOS canvas code (run rule 5).
- `web/src/graph/**` and W06's engine, unless the coordinator rules the fallback in Q-W10-1.
- Studio's side of Send to Studio (`studio.CreateIdeaTx`, W09). The Lab still calls `POST /lab/ideas/:id/send-to-studio` exactly as in 2.0.
- CINTEL's applied migrations (M03 §4.2), the fork's measures and their worked numbers (M03 §6.4), the spend lines and the run gate (M03 §6.6).
- `web/tests/e2e/honesty.spec.ts` and `web/tests/e2e/layout-kept.ts` (W11), `web/tests/e2e/layout/harness*` (W16).
- `desktop/backend-go/internal/founderos/contentlab/home_source_w04.go`: W04's new adapter file. W10 supplies the method it calls (W10-29).
- **Shared in P6:** W12 turns the fake switch in `cintel/cintel.go` into a resolver call and adds `services/content-lab/src/modules/internal/demo-*.ts`; W10 reviews the fork's scraping and AI client construction there (W12's ask) and keeps those points where they are.

---

## 4. Items

Every item is done when its named test passes in the P4 gate and `BUILD-LOG.md` has a row. "Layout test" means a W16 harness spec in `web/tests/e2e/layout/`. For the two parity widgets, the layout record is research 01 §9 and `lab.png`; for the redesigned pages, it is §5 of this spec. Fork tests run with the fork's vitest; Go tests run in `desktop/backend-go/internal/founderos/contentlab`.

### 4.1 Frame and Today

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W10-01 | **Lab frame in the kit's look.** One title row: "Content Lab" (22 px semibold) and a `pill-nav` of Today · Radar {open windows} · Breakouts · Playbook · Ideas {open ideas} · Ledger {graded this month}, counts only when a source gives them; at the right end "Synced {age}", the Ask the Lab pill (`/` focuses it) and the setup menu. A second row: Add source, New idea, Log a test, Run now (Stop while running) and the create menu, with the Sample, Fakes on and Dry chips on the right. The mode banner, run progress strip and run dialog keep 2.0's behaviour (M03 §3.3). No custom gradient band: the page sits on the kit's ground | `web/tests/e2e/lab-frame.spec.ts` (updated); layout test `layout/lab-frame.spec.ts` | P4 | W16 harness |
| W10-02 | **Today's layout** (§5.1): the signature row (hero pair, creator network, breakouts), the setup bar until the checklist is done, the Brief and Ask band, Your posts, Launch radar, Next to make, then Pipeline and Ledger at 1 : 1. The page scrolls; only the launch radar row scrolls sideways | layout test `layout/lab-today.spec.ts` (band order; signature row height 420 ± 8) | P4 | W16 harness |
| W10-03 | **The hero pair,** two hero metrics side by side in the signature row's left column: Your posts vs your normal and Breakouts in your niche, each a `dot-number` figure, a `delta` chip, and a two-cloud comparison (last period, this period) with its n. A platform pager ("‹ All platforms ›") under them replaces 2.0's platform chips. Hero A's worked example still prints `1.4x` and `+18%`; under n 5 it prints "not enough yet"; "(not age-matched yet)" still hides the delta. The fork adds `hero_a.dots_prev` | `lab-today.spec.ts` "hero numbers, gates, pager"; fork vitest `today.view.spec.ts` "hero_a.dots_prev" | P4 | |
| W10-04 | **Creator network widget (parity).** A 302 × 420 card titled "Creator network", drawn by `network-3d` from the view model (§5.2). Nodes are tracked creators sized by breakouts in the last 30 days, hot ones (a breakout posted in the last 7 days) glowing, the top 3 labelled by handle; the 3 strongest links per creator are drawn, weighted. It turns slowly (yaw 0.00011 rad/ms, about one turn a minute) and pauses on hover, drag, keyboard focus, offscreen, or a hidden tab; drag rotates; reduced motion draws one still frame. One tab stop: arrows move through creators by breakouts, Enter opens `/lab/breakouts?creator=<id>&days=30`. Its caption is "Brief" plus the daily brief's lead finding as a link to the Brief band. Colours come from tokens and are re-read on a mode or theme change | layout test `layout/lab-today.spec.ts` (card 302 × 420 ± 4); `web/tests/e2e/lab-widgets.spec.ts` "network: turns, pauses on hover and focus, arrow keys, Enter opens breakouts by creator, still under reduced motion, both modes" | P4 | L-W10-1, L-W10-3 |
| W10-05 | **Creator network view model** in the fork: `today.hero_graphs.network` (§7). Links follow GladOS's rule: two creators link when they covered the same launch (`kind: event`), or when their topic vectors are close (cosine ≥ 0.6, each creator's two nearest, `kind: topic`, weight scaled into 0 to 0.3); each creator keeps its 3 strongest links. Positions come from a 3D force layout on the unit sphere, seeded from the sorted creator ids so the same creators give the same picture on every load. Without post embeddings only launch links draw, and the summary says so. Over 150 creators, the 150 with most breakouts are drawn and the summary says how many | fork vitest `hero-graphs.network.spec.ts` (link rule, k = 3, deterministic layout, no-embeddings summary, 150 cap) | P4 | |
| W10-06 | **Breakouts widget (parity).** A 302 × 420 card titled "Breakouts", drawn by `scatter` with the additions in L-W10-2. x is post age from "14d ago" on the left to "now" on the right, with "7d" marked. y is the multiple of the creator's normal on a log scale over the view's domain (0.1 to 10, extended to 30 when a point passes 10), with guides at 0.1, 0.3, 1, 3, 10 and 30 inside the domain; 1x and 3x are emphasized and 3x, the breakout bar, is dashed. The last 7 days are shaded as the open window. Points draw in three passes: the field small and dim, breakouts on top, this week's breakouts as big glowing dots. One tab stop: Left and Right move through breakouts by age, Enter opens `?post=<id>`; hover reads "{handle}: {ratio} at {age}" | layout test `layout/lab-today.spec.ts` (card 302 × 420 ± 4); `lab-widgets.spec.ts` "breakouts: log guides, 7-day band, glow on this week's breakouts, keys, Enter opens the post, both modes" | P4 | L-W10-2, L-W10-3 |
| W10-07 | **Breakouts chart view model** in the fork: `today.hero_graphs.chart` (§7). Points are judged tracked and owned posts from the last 14 days, `ratio` from `lab_measures` (age-matched where it ran), `breakout = is_breakout` (3x), `this_week = breakout and posted ≤ 7 days ago`. Posts with no ratio are not drawn and are counted ("{k} not drawn: not judged yet") | fork vitest `hero-graphs.chart.spec.ts` (threshold 3, domain, this-week rule, not-drawn count) | P4 | |
| W10-08 | **The Window card folds into the Breakouts caption.** The caption is "Window" plus the most urgent open launch window (name, "closes in {t}", the recommended angle) as a link to `?event=<id>`, and a white **Make this** button that does what 2.0's Make this did. With no open window: "No launch window is open." and no button. 2.0's separate Window card is removed; its progress bar moves to that event's card in Launch radar | `lab-today.spec.ts` "Make this opens the event; no window, no button" | P4 | W10-06 |
| W10-09 | **Brief and Ask band.** A `toggle-group` Brief · Ask the Lab. Brief: the daily brief's lead line large, then its other lines as rows with cited posts. Ask: the ask box and the deterministic answer inline (the `?ask=` sheet still opens from the frame). The 7 / 30 / 90 period sits at the band's right and filters what 2.0's period filtered | `lab-today.spec.ts` "brief lines, ask inline, period" | P4 | |
| W10-10 | **Your posts.** Post tiles, 4 across, up to 8: 9:16 thumb, the ratio `Num` text, the read state ("judged at 24h", "too new"), the growth sparkline. "Show all {n}" opens Breakouts with Mine only | `lab-today.spec.ts` "your posts tiles and show all" | P4 | |
| W10-11 | **Launch radar row, always present.** A row of 190 px event cards (name, class chip, "closes in {t}", the window's progress as a `timeline-strip`), scrolling sideways when they overflow. With no events it shows "No launch windows open." inside the row, never hides (2.0 hid it, §3.3) | `lab-today.spec.ts` "launch radar row present when empty"; W11's layout-kept assertion | P4 | |
| W10-12 | **Next to make.** Full-width rows: title, window text, "grounded in {n}", Write script, and the Send to Studio state (Not sent, Sent with a link to the Studio idea, Studio switched off) | `lab-today.spec.ts` "next to make, send to studio state" | P4 | |
| W10-13 | **Pipeline and Ledger,** 1 : 1. Pipeline is 2.0's `funnel-step` (sources, read, analysed, measured, judged). Ledger turns 2.0's one line into a card: "Predictions this month" as a dot digit, pairwise percent with n, and "at chance until n 20" | `lab-today.spec.ts` "pipeline and ledger card" | P4 | |
| W10-14 | **Setup bar.** "Setup: {n} of 9 done" with a progress bar and Open the checklist (`?setup=checklist`), shown until the first-run checklist completes | `lab-today.spec.ts` "setup bar until done" | P4 | |

### 4.2 The other pages

Each keeps every region, number, gate, filter, URL param and action of M03 §3.5 to §3.10, in the layouts of §5.4.

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W10-15 | **Radar** (§5.4.1) | layout test `layout/lab-radar.spec.ts`; `lab-radar.spec.ts` green | P4 | |
| W10-16 | **Breakouts** (§5.4.2), plus `creator` and `days` params, so the network's Enter lands on that creator's breakouts. The creator shows as a removable chip in the filter bar | layout test `layout/lab-breakouts.spec.ts`; `lab-breakouts.spec.ts` "creator filter from the network"; fork vitest `breakouts.view.spec.ts` "creator filter" | P4 | W10-04 |
| W10-17 | **Playbook** (§5.4.3). Under the family gate, each card shows the gate and its readiness date inside it; the page no longer collapses to one gate card | layout test `layout/lab-playbook.spec.ts`; `lab-playbook.spec.ts` green | P4 | |
| W10-18 | **Ideas** (§5.4.4). The Sent state links to the Studio idea (`/studio/calendar?idea=<id>`) | layout test `layout/lab-ideas.spec.ts`; `lab-ideas.spec.ts` green | P4 | |
| W10-19 | **Ledger** (§5.4.5) | layout test `layout/lab-ledger.spec.ts`; `lab-ledger.spec.ts` green | P4 | |
| W10-20 | **Sheets unchanged.** Post, Event, Idea, Script, Test, Ask and Setup keep their 2.0 regions and behaviour | `lab-sheets.spec.ts` green | P4 | |

### 4.3 States, contract and gates

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W10-21 | **Layout kept in every Lab state.** `LabPage` stops replacing the page with one card (`lab/common.tsx` lines 83, 87, 96). When the service or the Apify key is missing, Go answers `GET /lab/pages/:page` with 200 and a page shell (§7): every section present with `state: not_configured` and its `setup` slug, every `Num` null with text "Not configured". The frame, the six tabs and every region render, each card with its own Not configured chip and Set up link. `empty`, `thin`, `sample` and `degraded` render inside the same regions. Error (502) still shows the error line with Retry | Go `TestPageShellWhenNotConfigured`; `honesty.spec.ts` (Lab cases, layout-kept assertion); `lab-honesty.ts` updated | P4 | W11-20, W11-21 |
| W10-22 | **Every 2.0 function kept.** One spec walks every action in M03 §3 on the fixture: quick actions, run dialog, Stop, every sheet, Send to Studio, Generate ideas, New idea, freeze and void a prediction, a test, mark an outside push, sources, spend lines, schedule | `web/tests/e2e/lab-functions.spec.ts` | P4 | |
| W10-23 | **The view-model rule holds for the widgets.** The UI computes nothing: positions, sizes, labels, summaries and every number come from the view model; the web formats no `Num.value` | `web/src/modules/lab/lab.test.ts` (the 2.0 "no Num.value formatting" test, extended to the widget props) | P4 | |
| W10-24 | **Contract.** `contentlab.yaml` and `openapi.internal.yaml` carry §7; the Go client types, the Go fake's fixtures and the Nest controllers are checked against them (M03 §9); `api-bundle --check` and `api:gen` show no drift | gate step 2; the fork's contract test; Go `TestLabContract` | P4 | |
| W10-25 | **Mocks.** `web/tests/e2e/mocks/lab.ts` serves hero graphs and exports an `empty` fixture for W11's `data: 'empty'` mode | used by every W10 e2e and the honesty run | P4 | W11-22 |
| W10-26 | **Widget performance.** At 150 nodes the network spends ≤ 4 ms of script per frame at p95 with no long task; no React render per frame; its animation loop stops while paused, offscreen or hidden; the Today page's layout shift stays under 0.05 | `web/tests/e2e/lab-widgets-perf.spec.ts` (headless Chrome with the GPU, as W06's perf tests) | P4 | |
| W10-27 | **Screenshot pairs:** each widget beside its GladOS crop from `lab.png`, and each redesigned page, for Brody to approve | artifacts `research/v2/parity/lab-*.png` | P4 | W16 capture pipeline |
| W10-28 | **Quality bar.** Every Lab route passes the flicker harness in both modes, browser and packaged app, with the two widgets declared as animated regions so their own repaint inside their box is not counted as page flicker | W03 flicker harness over Lab routes | P4 | W03 animated-region allowance |

### 4.4 Asks from other workstreams

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W10-29 | **Audience read for Home** (W04's ask). The fork serves `GET /internal/v1/audience`: one row per owned account with platform, handle, followers, a 30-day followers series from `creator_snapshots`, and the change in percent, each null when not read, never 0. The Go client gains `Audience(ctx, ws)`. W04 writes its own adapter, `contentlab/home_source_w04.go` | fork vitest `audience.view.spec.ts`; Go `TestAudienceClient` (fake and not-configured) | P4 | |

**Count:** 29 items.

---

## 5. Screens: regions and kit items

Widths are at 1440 × 900 for a 1144 px content box; the layout tests check widths, ratios and order inside FounderOS's content box.

### 5.1 Today `/lab`

| Band | Regions (left to right) | Size | Kit items |
|---|---|---|---|
| Signature row | Hero pair · Creator network · Breakouts | 420 px tall; widgets 302 × 420 each; the hero pair takes the rest (≥ 440); gap 20. Below a 1100 px content box the widgets move to a second row, side by side | `hero-card`, `dot-number`, `delta`, `dot-cloud`, `button` (pager); `narrative-card` + `network-3d`; `narrative-card` + `scatter` |
| Setup bar | "Setup: {n} of 9 done" · Open the checklist | full width, until done | `progress`, `button` |
| Brief and Ask | segmented control and period at the top; brief lines or the inline ask below | full width | `toggle-group`, `typography`, `item`, `inline-citation`, `ask`, `suggestion` |
| Your posts | up to 8 tiles, 4 across; Show all | full width | `card`, `aspect-ratio`, `sparkline`, `badge`, `button` |
| Launch radar | 190 px event cards in a sideways row | full width | `card`, `chip`, `timeline-strip`, `scroll-area` |
| Next to make | rows | full width | `item`, `button`, `badge` |
| Pipeline · Ledger | two cards | 1 : 1 | `funnel-step`; `dot-number`, `stat`, `typography` |

### 5.2 The two parity widgets

| | Creator network | Breakouts |
|---|---|---|
| Baseline | `lab.png` (right of the hero pair), `lab-creatorverse.png` for the graph's look | `lab.png`, `lab-breakouts.png` |
| Card | 302 × 420, title top left, caption at the bottom ("Brief" + finding link) | 302 × 420, title top left, caption at the bottom ("Window" + window link + **Make this**) |
| Marks | nodes sized by breakouts (30 days), hot nodes glow, top 3 labelled; weighted links | field, breakouts, this week's breakouts glowing; log guides; 7-day band |
| Motion | yaw 0.00011 rad/ms; pauses on hover, drag, focus, offscreen, hidden tab | none, apart from hover |
| Keys | one tab stop; arrows move by breakouts; Enter opens Breakouts by creator | one tab stop; Left and Right move by age; Enter opens the post |
| Text | aria label carries the summary: "{n} tracked creators, {b} with breakouts in the last 30 days. Linked when they covered the same launch or share a topic; the {e} strongest links are drawn. Most breakouts: {handle} ({k})." | "{n} posts from the last 14 days by age and ratio to their creator's normal. {w} broke out this week, {o} the week before. Highest: {name} at {ratio}." |
| States inside the card | no tracked creators: "No tracked creators yet." + Add creators (`?setup=sources`); not configured: chip + Set up; loading: a skeleton of the card's size | no judged posts: "No judged posts from your creators in the last 14 days." + Schedule runs (`?setup=schedule`); not configured: chip + Set up; loading: skeleton |
| Reduced motion | one still frame | unchanged |

### 5.3 Library requests

Each is asked of the library session and logged in `BLOCKERS.md` as "library request: <name> (W10)" until it lands. Until then the widget slots build their hooks, loaders and tests and render no custom UI (run rule 5).

| ID | Item | What it needs |
|---|---|---|
| L-W10-1 | `network-3d` | Ported from GladOS's `CreatorNetworkGraph` and `graph3d.ts`: canvas, nodes `{id, label, size 0..1, hot, x, y, z}` on the unit sphere, edges `{a, b, w}`; a yaw speed prop; pauses on hover, drag, focus, offscreen, hidden tab and a `paused` prop; drag rotates; reduced motion draws one frame; arrows and Enter with `onSelect`; an aria summary; tokens re-read on a theme or mode change; labels for the top k; no React render per frame |
| L-W10-2 | `scatter` additions | `band` (an x range shaded), per-point `level` (field, emphasized, glow), `guides` (y values, emphasized ones, one dashed), custom x tick labels ("14d ago", "7d", "now"), a `compact` mode for a 302 px card (no legend, no table toggle in view), keys through emphasized points with Enter calling `onSelect` |
| L-W10-3 | `narrative-card` | a 302 × 420 card with a slowly drifting mesh-gradient underlay drawn from tokens (pre-baked, no `backdrop-filter`); title, body slot, caption with a tag, a link and an action slot; the drift stops under reduced motion and when paused |

### 5.4 The other pages

#### 5.4.1 Radar `/lab/radar`

| Row | Regions | Ratio | Kit items |
|---|---|---|---|
| Filters | class (Spike, Adopted, Not classed), state (Open, Closing, Closed) | full | `toggle-group` |
| 1 | Open windows (dot-digit count, up to 3 closing soonest with countdowns) · Launch timeline (one lane per event; click opens `?event=`) | 1 : 2 | `dot-number`, `item`; `timeline-strip` |
| 2 | Ping density (sources × days) · Watching (count and list) | 2 : 1 | `dot-matrix`, `tooltip`; `badge`, `popover`, `item` |
| 3 | Topic tide, 12 weeks | full | `area-chart` |
| 4 | Rising topics · Lead-time ledger (collapsed) | 1 : 1 | `item`, `sparkline`, `delta`; `collapsible`, `table` |
| Sources line | the sources Radar reads, with Set up for missing ones | full | `chip`, `button` |

#### 5.4.2 Breakouts `/lab/breakouts`

| Row | Regions | Ratio | Kit items |
|---|---|---|---|
| Filter bar | platform, format, quadrant, 7 / 30 / 90, Dual-High only, Mine only, the creator chip | full | `select`, `toggle-group`, `switch`, `chip` |
| The Field | depth against breakout ratio, both log; quadrant split at niche medians with labels; owned posts ringed; the not-drawn counts under it | full, 480 px tall | `scatter`, `card` |
| Card grid | thumb, creator, ratio (interval in a tooltip), Dual-High, owned, volatility class; Show more | 4 columns | `card`, `aspect-ratio`, `stat`, `badge`, `tooltip`, `button` |

#### 5.4.3 Playbook `/lab/playbook`

| Row | Regions | Ratio | Kit items |
|---|---|---|---|
| Families | format families with a breakout | full | `pill-nav` (≤ 5), `select` above 5 |
| 1 | Beat shape (breakouts against yours) · wpm and duration with n | 2 : 1 | `stacked-bar`; `stat` |
| 2 | What lifts breakouts, then the hidden line | full | `driver-bars`, `table`, `badge`, `typography` |
| 3 | Your DNA · the gaps as sentences | 1 : 1 | `radar`; `item` |
| 4 | Script rules | full | `table`, `badge` |

Each card under the family gate shows the gate and its readiness date (`GateEta`) inside it.

#### 5.4.4 Ideas `/lab/ideas`

| Region | Contents | Size | Kit items |
|---|---|---|---|
| List pane | the spread as a dot-digit percent with a 100-dot cloud; Generate ideas, New idea; groups Window open, Early, No window, Scripts, Used, Dismissed | 360 to 520, resizable | `resizable`, `dot-number`, `dot-cloud`, `button`, `collapsible`, `item`, `scroll-area` |
| Detail pane | title (28 px) and the Send to Studio chip; tension (false belief to reframe); target shape; the prediction chip or why it is hidden; hook recommendations; variants; grounding posts with hover previews; Write script, Send to Studio, Ask in chat, Dismiss | the rest | `typography`, `chip`, `card`, `badge`, `tabs`, `item`, `hover-card`, `inline-citation`, `button-group` |
| No idea picked | "Pick an idea" inside the detail pane | | `empty` (inline) |

#### 5.4.5 Ledger `/lab/ledger`

| Row | Regions | Ratio | Kit items |
|---|---|---|---|
| 1 | Calibration (dot-digit "6 of 9", the sentence, "at chance until n 20") · Reliability by band | 1 : 1 | `dot-number`, `typography`; `table`, `bar` |
| 2 | Predictors (verdicts, hidden ones with the reason line) | full | `table`, `badge`, `tooltip` |
| 3 | Predictions | full | `data-table`, `badge` |
| 4 | Tests · The Lab's own forecasts | 1 : 1 | `table`, `badge`; `card`, `stat` |

---

## 6. Data and migrations

**No Go migrations are needed.** The two widgets read data the fork already holds: `creators`, `posts`, `lab_measures` (ratio, `is_breakout`), `lab_event_coverage` (launch links) and `lab_embeddings` (topic links). The 3D layout is computed when the view model is built, seeded so it is stable, so nothing is stored. The not-configured page shell (W10-21) is built in Go from the page's section list, with no table. Range 255 to 259 stays reserved for W10 fixes; if one is used, the new table has `enable` and `force row level security`, the SPEC §6.2 policy, and a tenancy seed, and `TestEveryFosTableHasForcedRLSAndPolicy` covers it.

**No fork migrations are needed either** (`services/content-lab/supabase/migrations/` is untouched).

---

## 7. Contract fragments

### 7.1 Internal (`services/content-lab/openapi.internal.yaml`), carried through Go unchanged

```yaml
TodayPageView:            # adds
  hero_a: { dots_prev: [{ day, lit }] }           # the previous period's dots
  hero_graphs: { network: CreatorNetworkView, chart: BreakoutChartView }
CreatorNetworkView:
  state: SectionState                             # ready | empty | not_configured | thin
  label: "Creator network"
  nodes: [{ id, handle, name, platform, breakouts: integer, hot: boolean,
            topic: string|null, href: string, title: string,
            x: number, y: number, z: number }]    # unit sphere, each in [-1, 1]
  edges: [{ a: integer, b: integer, kind: event|topic, w: number }]   # w in 0..1
  max_breakouts: integer
  drawn: integer
  total: integer                                  # drawn < total when capped at 150
  summary: string
  brief_finding: { text, href }|null              # the caption link
BreakoutChartView:
  state: SectionState
  label: "Breakouts"
  window_days: 14
  points: [{ post_id, href, handle, age_d: number, ratio: number,
             breakout: boolean, this_week: boolean, title }]
  y_domain: [number, number]                      # 0.1..10, or 0.1..30
  threshold: 3
  this_week: integer
  last_week: integer
  not_drawn: integer
  summary: string
  window: { event_id, name, closes_in, angle_copy }|null    # the caption
BreakoutsPageView:        # filters add creator (source id) and days (7|30|90)
AudienceView:             # GET /internal/v1/audience (W10-29)
  rows: [{ platform, handle, followers: integer|null,
           series: [integer|null] (30, oldest first), delta_pct: number|null }]
```

### 7.2 Go (`docs/founderos/openapi/contentlab.yaml`)

```yaml
/lab/pages/{page}:
  get:
    parameters: [..., creator (breakouts only)]
    200: PageView        # also when the service or Apify key is missing:
                         # frame.mode.state = not_configured, each section
                         # { state: not_configured, setup: "/connections#apify"|"/connections#contentlab" },
                         # every Num { value: null, n: null, text: "Not configured" }
    502: { the fork's real error }
    # 503 not_configured is no longer returned by this route (W10-21)
```

Writes keep answering 409 under `sample=1`, and 503 `not_configured` where they need the service (M03 §5.1 unchanged).

---

## 8. Risks

1. **The network needs a kit item that doesn't exist yet.** If `network-3d` hasn't landed by P4, the widget slot stays empty (run rule 5) and the item is blocked. Q-W10-1 names the fallback.
2. **Two animated canvases on one page** could fail the flicker harness or the perf budget. Mitigation: the network is the only thing that moves, it stops offscreen and when paused, and W10-26 and W10-28 test it. The harness needs an animated-region allowance from W03.
3. **Topic links need embeddings.** A workspace without post embeddings gets launch links only. The summary says so; nothing is invented.
4. **The not-configured shell changes a 2.0 contract** (`GET /lab/pages/:page` no longer answers 503). Mitigation: one Go test and the honesty run pin the new shape; the client stops special-casing 503 for pages.
5. **The redesign can drop a 2.0 function by accident.** Mitigation: W10-22 walks every action in M03 §3.
6. **Parity drift on the widgets.** Mitigation: the library ports GladOS's own drawing code (Brody's), and the screenshot pairs go to Brody.

---

## 9. Open questions, mapped to master §11

Each default lets the build continue.

| # | Question | Default | Master §11 |
|---|---|---|---|
| D2 | What stays from his original Lab page | Only the creator network and the breakouts chart, as parity items; everything else redesigned | D2 (decision) |
| Q-W10-1 | How the network is drawn if the library hasn't shipped `network-3d` by P4 | Wait for the library (the slot stays empty, logged). The fallback, W06's engine in a compact card preset, widens run rule 5's exception and needs the coordinator's ruling | new row for §11 |
| Q-W10-2 | Node size: GladOS's code sizes nodes by breakouts in 30 days; research 01's text says "by audience" | By breakouts, as the code does | new row for §11 |
| Q-W10-3 | The shaded band: GladOS's code shades the last 7 days; the brief described it as the launch window | The last 7 days, as the code does, with the open launch window named in the caption | new row for §11 |
| Q-W10-4 | GladOS's full-page Creatorverse | Out of scope for 2.1 (it isn't in 2.0); a node's Enter opens Breakouts filtered to that creator | new row for §11 |
| Q-W10-5 | Is a Lab without its service or Apify key a "first-run Set up screen" (master §3.3's exception)? | No. The Lab keeps its layout with a Set up link in each card, as the Funnel does (W11), and Preview with sample data stays | §3.3 and D6; for the coordinator to confirm |
| Q-W10-6 | The cap on drawn creators | 150, the ones with most breakouts; the summary says how many are drawn | new row for §11 |
