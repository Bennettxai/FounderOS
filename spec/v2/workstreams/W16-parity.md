# W16 Parity tooling

Version 1.0, written 2026-11-23. Part of FounderOS 2.1 (`spec/v2/SPEC.md`). Phase P1. No migrations. Master §3.2 (layout parity) and §3.3 (empty states keep the layout).

---

## 1. Purpose

Make "it looks like my GladOS screen" a test that passes or fails, instead of a judgement made after the fact. W16 builds the layout harness every parity screen is checked with, the pipeline that captures and measures GladOS without touching the frozen repo, and the side-by-side pairs Brody approves.

**Brody's intent, in his words** (`spec/NEXT-SPEC-NOTES.md` §15):
- "The screens use GladOS's design language through the kit, but not its layouts. The build spec recorded features, not layouts."
- "Capture every GladOS screen from a copy of `glados-private`. Write a layout spec per screen. Rebuild each screen against its capture, with a screenshot comparison test."
- Priority: Brain, Studio, Content Lab, Blueprint, Skills and the Funnel empty state.
- "Keep: the new Calendar and Settings stay as they are."

**How the master spec reads that** (§3.2): the gate checks layout, not pixels, because the two apps use different design systems. The goal is the same layout in FounderOS's own look. The screenshot pair is required evidence for Brody, not a gate (§9 Q1).

---

## 2. What W16 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/tests/e2e/layout/harness/**` | The harness: record loader, assertions, failure report |
| `web/tests/e2e/layout/records/**` | One record per parity screen, plus `records.schema.json` |
| `web/tests/e2e/layout/<screen>.spec.ts` | One thin spec per parity screen, generated from its record |
| `web/tests/e2e/layout/selftest/**` | The harness self-test and its fixture pages |
| The `layout` project and its `vite preview` server entry in `web/playwright.config.ts` | One project block; the rest of the file is untouched |
| `scripts/fos/parity/**` | GladOS capture and measure, record generation, FounderOS capture, pairs, the enforcement check |
| `research/v2/layout-measures/**` | Measured GladOS boxes, machine-written |
| `research/v2/parity/**` | The pairs, `INDEX.md`, `APPROVALS.md` |
| `research/v2/captures/gladOS/CAPTURE-LOG.md` | One row per capture run |
| `docs/founderos/PARITY.md` | How to tag regions, read a failure, change a record, refresh captures |

**Must not touch:**
- **Screen code.** Owners add `data-layout="<region>"` to their own screens. W16 never edits a module.
- **Module mocks** (`web/tests/e2e/mocks/<module>.ts`). Owners add the states their screens need.
- **The frozen repo** `~/projects/glados`: only `git rev-parse` and `git archive`, never fetch, checkout, install or write (run rule 2).
- **The kit repo.**

---

## 3. Design

### 3.1 The record

One JSON file per parity screen in `web/tests/e2e/layout/records/`. Numbers come from DOM measurements of a running GladOS copy (§3.7), never typed by hand. Annotations (region ids, order, scroll rules) are typed by hand and reviewed.

```json
{
  "screen": "home",
  "owner": "W04",
  "route": "/",
  "phase": "P5",
  "status": "pending",
  "source": { "glados_sha": "35231b1b2", "measured": "2026-11-23", "captures": ["home.png", "home--full.png"],
              "measures": "research/v2/layout-measures/gladOS/home.json" },
  "viewport": { "w": 1440, "h": 900 },
  "content": { "w": 1144 },
  "states": { "ready": "homeMock:ready", "not_set_up": "homeMock:not_set_up" },
  "regions": [
    { "id": "home.header" },
    { "id": "home.left",  "w": 300, "row": "cols" },
    { "id": "home.main",  "w": 508, "row": "cols" },
    { "id": "home.right", "w": 296, "row": "cols" },
    { "id": "home.heroes", "parent": "home.main" },
    { "id": "home.kpis", "parent": "home.main" },
    { "id": "home.usage", "parent": "home.main", "w": 508, "h": 294 }
  ],
  "order": [["home.header"], ["home.left", "home.main", "home.right"]],
  "children_order": { "home.main": ["home.heroes", "home.kpis", "home.command", "home.needs-done",
                                    "home.inbound", "home.by-category", "home.usage"] },
  "gaps": { "cols": 20 },
  "scroll": { "page": true, "inner": [] },
  "tolerance": { "w_pts": 2.5, "h_pct": 6, "gap_px": 8, "align_px": 12, "fixed_px": 8 },
  "overrides": [],
  "at390": null
}
```

`at390` is `null` for Home: below 600 px, Home is W14's glance screen and not a parity screen (master §12 CR7). Other records set `at390` only where W14 keeps the screen's own phone layout, and then check order and one column only (Q4).

**Region kinds:**
- **Fluid** (the default). Width is checked as a share of the content box.
- **`"fixed": true`.** Width and height are checked in px, where GladOS's CSS fixes a size (Studio chat's 760 column, the 248 history, 221 × 60 Queue tiles, 302 × 420 Lab cards, the 480 modal).
- **`"bleed": "content" | "right-of-sidebar"`.** The region spans the content box, or everything right of the sidebar (Blueprint).
- **`"align": "center"`.** Left and right margins are equal within `align_px`.

**Rules for records:**
- An override needs a `reason`.
- A value research 01 marks "estimated" carries `"estimated": true` and a doubled tolerance until a DOM measure replaces it.
- A record change needs a new measure file or a reason, reviewed by the coordinator.

### 3.2 The harness

`expectLayout(page, record, state)` runs these checks and reports every failure at once, not just the first:

| # | Check | Rule |
|---|---|---|
| 1 | Presence | Each region `[data-layout="<id>"]` exists once and is visible |
| 2 | Width | Fluid: `region.w / content.w` within ± `w_pts` percentage points of the record's share. Fixed: within ± `fixed_px` |
| 3 | Height | Only where the record gives `h`: within ± `h_pct` (fixed: ± `fixed_px`) |
| 4 | Rows | Regions sharing a `row` have tops within `align_px`, run left to right in record order, and keep gaps within ± `gap_px` |
| 5 | Order | `order` groups run top to bottom; `children_order` runs top to bottom inside the parent |
| 6 | Containment | A child's box is inside its parent's |
| 7 | Overlap | Sibling regions don't intersect (1 px allowed) |
| 8 | Bleed and centring | As the region kind says |
| 9 | Scroll | When `page` is true and the page is taller than the viewport, the document scrolls. Only regions listed in `inner` have an active vertical scroller. A region marked `"pans": true` has `overflow: hidden` |
| 10 | No sideways scroll | `document.scrollingElement.scrollWidth <= innerWidth` |

- **The content box** is the `main` landmark's box less its padding, or `[data-layout-content]` when a full-bleed screen declares its own. Fluid shares are measured against it, so a different sidebar or max width in FounderOS doesn't fail a correct layout.
- **On failure** the harness writes `test-results/layout/<screen>--<state>.html`: the screenshot with the expected boxes (dashed) and actual boxes (solid) drawn over it, and a table of every check.

### 3.3 Empty and not-set-up states keep the layout

Each state in the record runs the same checks. A non-ready state also has to match the ready run: the same regions, each box within tolerance of its ready box.
- A page replaced by one block fails check 1 for every missing region.
- A collapsed card fails checks 2 and 3.

This is master §3.3 as a test. The honesty runner's "layout kept" assertion covers routes that aren't parity screens.

### 3.4 Phones (390 × 844)

Where GladOS was captured at 390, the record's `at390` lists the single-column order. The harness checks:
- that order;
- one column (every listed region's left edge within `align_px` of the content box's left edge);
- no sideways scroll.

It doesn't check widths: GladOS squeezes beside a 48 px icon rail, while W14 designs FounderOS's phone layouts phone-first.

### 3.5 Pending and enforced

- Records are written in P1. Each starts `"status": "pending"`, so its spec runs, reports and doesn't fail the gate.
- The owning workstream flips it to `"enforced"` in the commit that lands the screen.
- `scripts/fos/parity/check-enforced.mjs --phase pN` fails the gate when a record due by phase N is still pending.

### 3.6 The parity screens

From research 01 and the master phases. Each owning workstream's spec is the authority for its screen. When it marks a screen differently, the coordinator updates this table and the record in the same commit.

| Record | Route and states | Owner | Phase | 390 | Captures | What it asserts |
|---|---|---|---|---|---|---|
| `home` | `/`: ready, not set up | W04 | P5 | yes | `home.png`, `home--full.png`, `home@390.png` (reference only, CR7), `home--usage-heatmap.png` | 300 \| 508 \| 296 with gap 20; the main column's order; the usage card 508 × ~294 |
| `usage` | `/usage` Overview: ready, empty | W04 | P5 | no | `usage--sample.png` | Activity 1144 × 345 at full width; 468 \| 656; 3 × 368; plans 3-up. The empty state keeps this layout: `usage--empty.png` is not the target (§3.3) |
| `brain` | `/brain` | W06 | P2 | no | `brain.png`, `brain--full.png` | The graph first, the full content width, at least 720 tall, no card chrome, nothing beside it; sections below it; the page scrolls and the graph pans (D5) |
| `skills` | `/skills` | W07 | P3 | no | `skills.png`, `skills--full.png` | Search 520; the tree card at full width, 540 tall, panning; domain tabs; a 5-column grid (~219) below |
| `blueprint` | `/blueprint` | W08 | P3 | no | `blueprint.png`, `blueprint--everything.png` | The canvas bleeds right of the sidebar. Floating chrome: title top left, segmented control and search top centre, Fit and Trace top right, legend row under the header, zoom bottom left, ask bar bottom centre |
| `studio-chat` | `/studio`: empty, history open, thread | W09 | P4 | empty, thread | `studio.png`, `studio--chats-open.png`, `studio--thread.png`, `studio--thread-full.png`, `studio@390.png`, `studio--thread@390.png` | One 760 column, centred; history 0, opening to 248; the empty block above vertical centre; the composer sticky in the column; videos inline |
| `studio-library` | `/studio/library`: styles, assets, rules, a style page | W09 | P4 | no | `studio-library.png`, `studio-library--assets.png`, `studio-library--rules.png`, `studio-library-styles-talking-head-reel.png` | The sub-tab pill group; 216 px columns, 5 across; the style page's 360 px player on the left |
| `studio-queue` | `/studio/queue`, and the computer modal | W09 | P4 | no | `studio-queue.png`, `studio-queue--editor.png` | Summary 755 \| 377 (about 2:1); 221 × 60 machine tiles right under it; the running job as a hero with a 48 px filmstrip; Up next; review rows; the modal at 480 |
| `studio-watch` | `/studio/edit/:id` | W09 | P4 | yes | `studio-edit-DEMO-H2B1.png`, `studio-edit-DEMO-H2B1@390.png` | 689 \| 431 (1.6fr \| 1fr), gap 24; at 390 the video and controls first, then the notes card |
| `lab-top` | `/lab`, top band only | W10 | P4 | no | `lab.png` | Hero pair 468 \| widgets 620; the creator network and breakouts cards side by side, 302 × 420 each. The rest of the page is D2's redesign and isn't checked |
| `funnel` | `/funnel`: ready, not set up | W11 | P4 | no | `funnel.png`, `funnel--full.png`, `funnel--not-set-up.png` | Row 1: 271 \| 562 \| 271. Row 2: 853 \| 271. Row 3: ½ \| ½. The not-set-up grid is identical |

**Not parity screens:**
- Calendar and Settings (kept as they are, §15).
- Chats (2.0's split kept, D4).
- Compute, Footage, Media Tracker and Board (only offline or not-configured states were captured, or no longer a tab).
- The Knowledge visualizer.
- Content Lab below the top band, Breakouts and Creatorverse (D2).

### 3.7 The capture pipeline

**How the 43 captures were made** (research 01 §0, the baseline this pipeline reproduces):
- **Source.** `git archive origin/main` of `~/projects/glados` at `35231b1b2` (2026-11-23) went into a scratch folder. The copy had its own `npm ci`, `next build` and `next start` (`scripts/serve.mjs start`) on ports 6131 and 6132.
- **Film instance (6131).**
  - `DEMO_MODE=1` (GladOS's own film mode), with the demo world restored from `filming/demo-data/` and `GLADOS_DB` pointed at a scratch copy of its `glados.db`.
  - Studio filled by `scripts/glassjaw-fixture.ts`, plus `--live` for the Queue.
- **Empty instance (6132).** A fresh database and data folder, for Funnel not set up and for Usage. The heatmap capture used synthetic `usage_daily` rows from the app's own sample generator.
- **Isolation.**
  - `HOME` was an empty scratch folder.
  - `PATH` was cut down to `node`, so `claude`, `codex` and `miosa` couldn't run.
  - There were no API keys.
  - `FOOTAGE_SERVE_URL` and `OLLAMA_HOST` pointed at dead ports.
  - Every module was on in the copy's `.glados-modules.json`.
- **Look.** Dark, the default `glass.ice.auto`, brand `glados`, 1440 × 900 at scale 1; phones 390 × 844.
- **Names.**
  - `<route>.png` is the first screen.
  - `--full` is the whole page.
  - `@390` is a phone.
  - `--<state>` names a state.

**Refreshing them:** `node scripts/fos/parity/capture-gladOS.mjs [--only <ids>] [--measure-only]`
1. Reads the sha with `GIT_OPTIONAL_LOCKS=0 git -C ~/projects/glados rev-parse origin/main`. It never fetches: a newer GladOS means Brody fetched it himself.
2. Hashes `~/projects/glados/.git/{HEAD,index,packed-refs}` and the `refs/` tree.
3. Archives into `$SCRATCH/glados-<sha>` with `git archive origin/main | tar -x`.
4. Installs and builds in the copy with `npm ci --prefer-offline` and `next build`. The npm registry download is the one outside fetch this workstream names (run rule 1).
5. Starts both instances bound to `127.0.0.1`, with a cleared environment rebuilt from an allow-list, and the isolation above.
6. Captures every entry in `scripts/fos/parity/captures.json` (id, instance, route, setup steps, viewport, full page or not, file name) with headless Playwright, into `research/v2/captures/gladOS/`.
7. Measures every parity record's regions with the GladOS selectors in `scripts/fos/parity/gladOS-regions.json` (for example `.h6-grid` children, `.sc-app`, `.gj-watch`, `.lab2-today-top`, `.us-top`, `.us-mid`, `fn-g-*`), into `research/v2/layout-measures/gladOS/<screen>.json`.
8. Stops both servers, deletes the scratch copy, and checks the step 2 hashes are unchanged. A change fails the run loudly.
9. Appends a row to `CAPTURE-LOG.md` (sha, date, instance settings, capture and measure counts) and prints the measure diff against the current records.

**Refusals.**
- The script refuses to run if the scratch path is inside the frozen repo, if a port is taken, if any `*_KEY`, `*_TOKEN` or `*_SECRET` variable survives the environment rebuild, or if the browser isn't headless.

**From measures to records.** `node scripts/fos/parity/gen-records.mjs` merges each measure file with its annotation file (`records/<screen>.src.json`: region ids, order, kinds, states, owner, phase) and writes the record. Records are never edited by hand.

### 3.8 FounderOS captures and the pairs

- `node scripts/fos/parity/capture-founderos.mjs [--only <ids>]` builds the web app and serves it with `vite preview` on `127.0.0.1:5397`. It uses the record's mock states, viewport and appearance, and writes `research/v2/parity/<id>[@390][--<state>].founderos.png`.
- `node scripts/fos/parity/pairs.mjs`:
  - copies the matching GladOS capture as `.gladOS.png`;
  - composes `.pair.png` side by side, with a label strip (GladOS sha and date | FounderOS commit and date), by rendering a local HTML page in headless Playwright;
  - writes `research/v2/parity/INDEX.md`.
- **Approval.** Brody's verdict per pair goes in `research/v2/parity/APPROVALS.md` (screen, pair date, approved or not, notes).
- **Not a gate.** `pairs.mjs --report` lists enforced records without a current pair as a warning in the gate output.

### 3.9 The Playwright `layout` project

- **Browser:** Chromium, headless, 1440 × 900 at scale 1.
- **Appearance:** `colorScheme: 'dark'` and `reducedMotion: 'reduce'`.
- **Shell:** the chat dock closed, the sidebar expanded.
- **Data:** the module mock API.
- **Build:** it runs against a **production build** served by `vite preview` (a second `webServer` entry on 5398), not the dev server, so what's measured is what ships.
- **Waits:** `document.fonts.ready`, then no `[data-state="loading"]` inside any region.

The master gate's step 4 runs it, with `check-enforced`, from P1.

---

## 4. UI regions and kit items

None: W16 is tooling. Screens declare regions with `data-layout="<record>.<region>"` on the element that is the region's box. The full list per screen is in its record, and `docs/founderos/PARITY.md` explains the convention.

No library requests.

## 5. Data and migrations

None. W16 has no tables and no migrations.

## 6. Contract fragments

None. W16 adds no API. The FounderOS captures use the existing mock API.

---

## 7. Items

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W16-01 | Record schema and loader: kinds, overrides need reasons, estimated values flagged | vitest `web/tests/e2e/layout/harness/records.test.ts › schema`, `› override without reason fails`, `› estimated doubles tolerance` | P1 | |
| W16-02 | Records for all 11 parity screens, generated from GladOS measures and annotations | `records.test.ts › every parity screen has a record` (the §3.6 list), `› record matches its measure file` (`gen-records --check` gives no diff) | P1 | W16-14 |
| W16-03 | Harness checks 1 to 10 against the content box, every failure reported at once | `web/tests/e2e/layout/selftest/harness.selftest.spec.ts` (W16-08) | P1 | |
| W16-04 | Empty and not-set-up states must match the ready layout | `harness.selftest.spec.ts › empty collapsed to one block fails`, `› empty with the same regions passes` | P1 | |
| W16-05 | 390 checks: order, one column, no sideways scroll; no width checks | `harness.selftest.spec.ts › 390 wrong order fails`, `› 390 sideways scroll fails` | P1 | |
| W16-06 | Fixed, centred, bleed and panning region kinds | `harness.selftest.spec.ts › fixed out of tolerance fails`, `› off-centre fails`, `› bleed short of edge fails`, `› panning region with scroller fails` | P1 | |
| W16-07 | Failure report: overlay of expected and actual boxes, plus the check table | `harness.selftest.spec.ts › report written with both boxes` | P1 | |
| W16-08 | Harness self-test: fixture pages through `page.setContent`; a matching page passes; each violation fails with a message naming the region, expected and actual; tolerance edges (2.4 points passes, 2.6 fails) | `npx playwright test --project=layout web/tests/e2e/layout/selftest` (at least 18 cases: the ones above, plus missing, duplicate, swapped order, row misalignment, a disallowed inner scroller, an allowed inner scroller, overlap, containment) | P1 | |
| W16-09 | The `layout` project on a production build (`vite preview`), with fixed viewport, appearance, waits and dock state | `npx playwright test --project=layout` runs in the P1 gate; `records.test.ts › layout project uses preview server` | P1 | |
| W16-10 | One spec per parity screen, generated; `pending` reports only; `check-enforced` per phase | `node scripts/fos/parity/check-enforced.mjs --phase p1` passes; its own test `scripts/fos/parity/check-enforced.test.mjs` (a record due in P4 that's still pending fails `--phase p4`) | P1 | |
| W16-11 | The GladOS capture pipeline with isolation and refusals | `node scripts/fos/parity/capture-gladOS.mjs --check` (validates the manifest, selectors, ports and environment without starting anything); `scripts/fos/parity/capture-gladOS.test.mjs` (refuses a scratch path inside the frozen repo, a surviving `*_KEY`, a taken port, a headed browser; runs only `rev-parse` and `archive` against the frozen repo) | P1 | |
| W16-12 | The frozen repo is unchanged by a run | The script's post-check (hashes of `.git/HEAD`, `index`, `packed-refs`, `refs/`) passes on a real run; the run is logged in `CAPTURE-LOG.md` and `BUILD-LOG.md` | P1 | |
| W16-13 | The capture manifest covers all 43 existing captures and reproduces them | `capture-manifest.test.mjs` (43 entries, one per file in `research/v2/captures/gladOS/`, names follow the rules); one full refresh run whose new captures match the old ones' dimensions | P1 | |
| W16-14 | DOM measures for every parity record, and the record generator | Artifacts `research/v2/layout-measures/gladOS/<screen>.json` for the 11 records; vitest `scripts/fos/parity/gen-records.test.ts` on a fixture measure | P1 | |
| W16-15 | FounderOS captures, pairs, `INDEX.md`, `APPROVALS.md`, and the missing-pair report | `node scripts/fos/parity/pairs.mjs --report` runs in the gate; artifacts `research/v2/parity/<id>.pair.png` per enforced record (evidence, not a gate) | P1, then each owner's phase | Owners flip their records to enforced |
| W16-16 | `docs/founderos/PARITY.md`: tagging regions, reading a failure, changing a record, refreshing captures, the tolerance policy | The doc exists, and `records.test.ts › doc lists every parity screen` | P1 | |
| W16-17 | Gate wiring: master §7 step 4 runs the `layout` project and `check-enforced`; pairs report as warnings | The phase gate script calls both; the P1 gate log shows them | P1 | Coordinator (gate script) |

---

## 8. Risks

1. **Different frames, same layout.** FounderOS's sidebar, top bar and max width differ from GladOS's (232 px sidebar, 52 px top bar, 1144 content box). Fluid regions are checked as shares of the content box; only sizes GladOS fixes in CSS are checked in px.
2. **Estimated numbers.** Some research 01 values were read off PNGs (the Brain knowledge graph widths are marked "estimated from the capture"). Measures from the DOM replace them in W16-14; until then the doubled tolerance applies.
3. **Over-constraining a redesign.** Brain (D5) and Content Lab (D2) are redesigns. Their records assert only the facts Brody named (the graph first and full width with nothing beside it; the two Lab widgets side by side), not every box.
4. **Data-dependent heights.** Long names wrap and cards grow. Heights are asserted only where the record fixes them, and fixtures come from each module's stable mock states.
5. **The GladOS build ages.** `npm ci` against an old lockfile can fail later. The existing captures and measures stay the baseline, and `--measure-only` re-measures without new captures when a build works.
6. **Shell overlap on full-bleed screens.** Blueprint's canvas bleeds right of the sidebar, while W02's top bar is a drag region. The record asserts the canvas, not the chrome above it; W08 and W02 settle the overlap.

## 9. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Brody asked for "a screenshot comparison test". Pixel diffs, or layout? | Layout, per master §3.2, because the design systems differ on purpose. The pairs are the visual comparison, for his approval |
| Q2 | Tolerances | Widths ± 2.5 points of the content box, heights ± 6%, fixed sizes ± 8 px, gaps ± 8 px, row alignment 12 px; overrides need a reason |
| Q3 | His own appearance (he may use the dots ground) | It doesn't affect layout checks. Pairs use the default dark appearance unless he names another |
| Q4 | Should 390 check widths? | No. Order and one column only; W14 owns phone design |
| Q5 | When are captures refreshed? | Only when Brody has fetched a newer GladOS and asks; the pipeline never fetches |
