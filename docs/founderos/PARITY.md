# Layout parity (W16)

FounderOS 2.1 rebuilds Brody's priority screens with GladOS's layouts in FounderOS's own look (master spec §3.2, workstream spec `spec/v2/workstreams/W16-parity.md`). This page is the how-to for the builders who land those screens: tagging regions, running the tests, reading a failure, changing a record, refreshing the GladOS captures, and the pairs Brody approves.

The gate checks **layout, not pixels**: region boxes, order, column shares, gaps, what scrolls, and what keeps its layout when empty. The side-by-side pairs are evidence for Brody, not a gate.

## The parity screens

One record per screen in `web/tests/e2e/layout/records/<screen>.json`, one generated spec beside it (`web/tests/e2e/layout/<screen>.spec.ts`).

| Record | Route | States | 390 | Owner | Due |
|---|---|---|---|---|---|
| `home` | `/` | ready, not_set_up | no (CR7: below 600 px Home is W14's glance screen) | W04 | P5 |
| `usage` | `/usage` | ready, empty | no | W04 | P5 |
| `brain` | `/brain` | ready | no | W06 | P2 |
| `skills` | `/skills` | ready | no | W07 | P3 |
| `blueprint` | `/blueprint` | ready | no | W08 | P3 |
| `studio-chat` | `/studio` | empty, history_open, thread | empty, thread | W09 | P4 |
| `studio-library` | `/studio/library` | styles, assets, rules, style | no | W09 | P4 |
| `studio-queue` | `/studio/queue` | ready, editor (the machine modal) | no | W09 | P4 |
| `studio-watch` | `/studio/videos/e-ready` | ready | ready | W09 | P4 |
| `lab-top` | `/lab` (top band only) | ready | no | W10 | P4 |
| `funnel` | `/funnel` | ready, not_set_up | no | W11 | P4 |

Every record starts `"status": "pending"`: its spec runs, writes its report and is marked skipped with a `layout-pending` annotation, so it never fails the gate. The owner flips it to `"enforced"` in the commit that lands the screen (see *Flipping a record to enforced*). `scripts/fos/parity/check-enforced.mjs --phase pN` fails the gate when a record due by phase N is still pending.

## Tagging regions

Put `data-layout="<screen>.<region>"` on the element whose box **is** the region, once per page. The ids are the record's (`home.left`, `funnel.pipeline`, `studio-chat.composer`). Read the record for the list; each region names its kind:

| Field | Meaning |
|---|---|
| (no kind) | Fluid: the width is checked as a share of the content box |
| `"fixed": true`, `"w"` or `"h"` | GladOS's CSS fixes that size: checked in px |
| `"bleed": "content"` | Spans the content box edge to edge |
| `"bleed": "right-of-sidebar"` | Spans everything right of the sidebar (the `main` landmark), to the window's bottom |
| `"align": "center"` | Equal left and right margins in its parent (or the content box); `viewport-center` for a modal |
| `"valign": "above-center"` | Its vertical centre sits above its parent's |
| `"row": "<name>"` | Sits in a row with the others of that name, left to right in record order, tops aligned (`row_align` can align centres) |
| `"cols": N` | Its direct children form N columns |
| `"parent": "<id>"` | Sits inside that region |
| `"pans": true` | Pans, never scrolls: its content is clipped (overflow hidden, or a covering canvas or svg) and nothing inside it scrolls |
| `"sticky": true` | It, or an ancestor, is `position: sticky` or `fixed` |
| `"floats": true` | Floating chrome: may sit over its siblings (no overlap check; order compares tops) |
| `"states": [...]` | Only expected in those states |

The **content box** is the innermost `main` landmark less its padding. A full-bleed screen that wants another declares it with `data-layout-content` on the element. Fluid shares are measured against the content box, so FounderOS's own sidebar and max width don't fail a correct layout.

The harness waits for `document.fonts.ready`, then for no `[data-state="loading"]` inside any region, so mark loading placeholders with that attribute.

## The states: owners add them to their mocks

A record names each state's mock as `"<module>Mock:<state>"`. The module's owner exports `layoutStates` from `web/tests/e2e/mocks/<module>.ts` (W16 never edits a module mock):

```ts
import type { LayoutState } from '../layout/harness/states';

export const layoutStates: Record<string, LayoutState> = {
  ready: { api: withFunnel({ /* ... */ }) },
  not_set_up: { api: { connections: 'not_set_up' } },
  // A sub-page or an action: path and setup.
  history_open: { api: { /* ... */ }, path: '/studio', setup: async (page) => page.getByRole('button', { name: 'Show chats' }).click() },
};
```

`api` goes to `mockApi` (module mocks read their own keys), `path` replaces the record's route, `setup` runs after the page loads. Until a state exists, a pending spec runs on the mock API's defaults and its report says so; an enforced record fails without it.

## Running the tests

```sh
cd web
npx playwright test --project=layout                        # every parity spec and the harness self-test
npx playwright test --project=layout tests/e2e/layout/funnel.spec.ts
npx playwright test --project=layout tests/e2e/layout/selftest
npx vitest run tests/e2e/layout                             # the records' tests
```

The `layout` project builds the web app with `vite build` into `node_modules/.cache/fos-layout-dist` (never `web/dist`) and serves it with `vite preview` on `FOS_E2E_LAYOUT_PORT` (default 5398), so what's measured is what ships. Chromium, headless, 1440 × 900 at scale 1, dark, reduced motion, the sidebar expanded and the chat dock closed. A run on a shared machine sets its own ports and output: `FOS_E2E_PORT=5393 FOS_E2E_LAYOUT_PORT=5394 npx playwright test --project=layout --output=<dir>`.

Inside any Playwright test, the harness is one call:

```ts
import { expectLayout, loadRecord, measureLayout } from './layout/harness';

const record = loadRecord('funnel');
const ready = await measureLayout(page, record);            // the ready run, for a state that keeps it
await expectLayout(page, record, 'not_set_up', { ready });  // throws with every failure when enforced
```

`layoutReport(page, record, state, opts)` does the same without throwing, for tests that inspect results.

## The checks

Every check runs and every failure is reported at once, each naming the region, what was expected and what was found.

| # | Check | Rule |
|---|---|---|
| 1 | Presence | Each region of the state exists once and is visible |
| 2 | Width | Fluid: share of the content box within ± `w_pts` points of GladOS's share. Fixed: ± `fixed_px` |
| 3 | Height | Only where the record gives `h`: ± `h_pct` percent (fixed: ± `fixed_px`); `h_min` is a floor |
| 4 | Rows | Tops (or centres) within `align_px`, left to right in record order, gaps within ± `gap_px`; `cols` counts columns |
| 5 | Order | `order` groups run top to bottom; `children_order` runs top to bottom inside its parent |
| 6 | Containment | A child's box is inside its parent's (1 px slack) |
| 7 | Overlap | Sibling regions don't intersect (1 px slack); floating regions are exempt |
| 8 | Placement | Bleed (edges within `fixed_px`), centring (margins within `align_px`), above centre |
| 9 | Scroll | A page taller than the window scrolls (the document or the `main` landmark); only `scroll.inner` regions have an active inner scroller; panning regions are clipped and don't scroll; sticky regions stick |
| 10 | Sideways | `document.scrollingElement.scrollWidth <= innerWidth` |
| 11 | Order at 390 | The `at390.order` regions run top to bottom |
| 12 | One column at 390 | Their left edges sit within `align_px` of the content box's left edge |

**Empty and not-set-up states keep the layout** (master §3.3). A state with `"keeps": "ready"` runs every check above, and also matches the ready run: the same regions (a page replaced by one block fails check 1 for each), each width within tolerance of its ready width, and each height at least `keep_h_pct` percent of its ready height (a collapsed card fails).

**At 390** the harness checks presence of the listed regions, their order, one column and no sideways scroll. It never checks widths: GladOS squeezed beside a 48 px icon rail, and W14 designs FounderOS's phone layouts (Q4).

## Reading a failure

A failed (or pending) run writes `<output>/layout/<screen>[@390]--<state>.html` and attaches it to the test: the page's full screenshot with the content box (dotted), the expected boxes (dashed blue: GladOS's box, from the record's `gladOS` hint, scaled to this content box and drawn at the actual top) and the actual boxes (solid green, red when failing), then a table of every check with its result, expected and actual values. The test's error lists the same failures, one line each:

```
funnel › not_set_up: 2 of 121 layout checks failed
  [1 presence] funnel.pipeline: missing (no [data-layout="funnel.pipeline"] on the page)
  [3 height] funnel.links: height 60 px in not_set_up is 13.3% of its ready height 450 px, expected at least 50% (a collapsed card)
```

## The tolerance policy

| Tolerance | Default | Why |
|---|---|---|
| `w_pts` | ± 2.5 points of the content box | Same layout, different design system; a column a few px off is fine, a 1:2:1 grid becoming 1:1:1 is not |
| `h_pct` | ± 6% | Only where the record fixes a height |
| `fixed_px` | ± 8 px | Sizes GladOS fixes in CSS (760 column, 248 history, 221 × 60 tiles, 302 × 420 cards, 480 modal) |
| `gap_px` | ± 8 px | Row gaps |
| `align_px` | 12 px | Row tops, centring, the 390 column |
| `keep_h_pct` | at least 50% of the ready height | Heights are data-dependent: GladOS's own not-set-up Funnel keeps 65% of its ready row 3 |

A region marked `"estimated": true` (a size read off a PNG, not the DOM) gets double tolerance until a DOM measure replaces it. Every record also passes GladOS's own measures (`records.test.ts › GladOS's own measures pass each record`), which keeps the tolerances honest.

**Overrides** change one check for one region (optionally one state or width): `{ "region": "funnel.links", "check": "height", "state": "not_set_up", "tolerance": 40, "reason": "..." }` or `"skip": true`. An override without a reason of at least ten characters fails the schema, and the coordinator reviews every one.

## Changing a record

Records are generated, never edited by hand:

1. Edit the annotations in `web/tests/e2e/layout/records/<screen>.src.json`: region ids, kinds, order, states, owner, phase, status, overrides, and which sizes to take from the measures (`"measure": ["w", "h"]`, gaps `"measure"`).
2. If GladOS's selectors changed, edit `scripts/fos/parity/gladOS-regions.json` and re-measure (below).
3. Run `node scripts/fos/parity/gen-records.mjs`. It merges the annotations with `research/v2/layout-measures/gladOS/<screen>.json` and writes the record, its spec and `records.schema.json`. `--check` exits 1 when anything differs; `records.test.ts › record matches its measure file` runs it.

A record change needs a new measure file or a reason, reviewed by the coordinator. When a workstream's spec marks its screen differently, the coordinator updates W16 §3.6 and the annotation in the same commit.

### Flipping a record to enforced

In the commit that lands the screen: set `"status": "enforced"` in `<screen>.src.json`, run `gen-records.mjs`, make sure `npx playwright test --project=layout tests/e2e/layout/<screen>.spec.ts` passes, then run the pairs (below) so Brody has the evidence.

## Refreshing the GladOS captures

The 44 captures in `research/v2/captures/gladOS/` are the baseline: research 01's 43, plus `skills--empty` (the empty instance's Skills page, `GEmpty` in the grid's place), added on 2026-11-25 at the baseline's sha with `--only skills--empty --sha 35231b1b2`. They are refreshed only when Brody has fetched a newer GladOS himself and asks (Q5). The frozen repo `~/projects/glados` is only ever read with `git rev-parse` and `git archive`: never fetch, checkout, install or write.

```sh
node scripts/fos/parity/capture-gladOS.mjs --check          # manifest, selectors, ports, environment, headless; starts nothing
node scripts/fos/parity/capture-gladOS.mjs                  # the full refresh
node scripts/fos/parity/capture-gladOS.mjs --measure-only   # re-measure, no new captures
node scripts/fos/parity/capture-gladOS.mjs --out <dir>      # captures to <dir>: a dry refresh, dimensions compared with the baseline
node scripts/fos/parity/capture-gladOS.mjs --reuse-copy <dir>   # an existing archive copy with its install and build
node scripts/fos/parity/capture-gladOS.mjs --only <id> --sha <rev>  # add a capture at the baseline's commit; --only refuses to mix shas in a measure file
```

A run:

1. reads the sha with `GIT_OPTIONAL_LOCKS=0 git -C ~/projects/glados rev-parse origin/main`, and hashes `.git/HEAD`, `index`, `packed-refs` and `refs/`;
2. archives `origin/main` into `$SCRATCH/glados-<sha>` (`--scratch`, default `$TMPDIR/fos-parity`) and runs `npm ci --prefer-offline` and `next build` there (the npm registry is the one outside fetch). `--reuse-copy` skips this for an existing copy, after checking every archived file against the copy byte for byte;
3. starts the two instances on `127.0.0.1`: **film** (6131: `DEMO_MODE=1`, a scratch copy of `filming/demo-data/glados.db`, Studio filled by the copy's `scripts/glassjaw-fixture.ts`, one thread from `setup/seed-chat.ts`, `--live` for the Queue) and **empty** (6132: a fresh database, Usage rows from the app's own sample generator via `setup/seed-usage.ts`). Each gets an environment rebuilt from an allow-list: an empty `HOME`, `PATH` cut to `node`, no keys, dead footage and Ollama ports, every module on;
4. captures every entry of `scripts/fos/parity/captures.json` with headless Chromium (dark, `glass.ice.auto`, 1440 × 900 or 390 × 844 at scale 1) and measures every record's regions with the selectors in `gladOS-regions.json`, using the same `measure.ts` the FounderOS tests use;
5. stops both servers, deletes its scratch folder, checks the `.git` hashes are unchanged (a change fails loudly), appends a row to `research/v2/captures/gladOS/CAPTURE-LOG.md` and prints whether the records still match the new measures.

It refuses to run with a scratch path inside the frozen repo, a port in use, any `*_KEY`, `*_TOKEN` or `*_SECRET` in the rebuilt environment (the copy's fixed loopback `GLASSJAW_WORKER_TOKEN=dev` is the one exception), `claude`, `codex` or `miosa` on the copy's `PATH`, or a headed browser.

Names: `<route>.png` is the first screen, `--<state>` a state, `--full` (or a state ending `-full`) the whole page, `@390` a phone (last: `studio--thread@390`).

## The pairs Brody approves

```sh
node scripts/fos/parity/capture-founderos.mjs [--only funnel,home]   # the layout project with FOS_PARITY_CAPTURE, on 127.0.0.1:5397
node scripts/fos/parity/pairs.mjs                                    # <name>.gladOS.png, <name>.pair.png and INDEX.md
node scripts/fos/parity/pairs.mjs --report                           # enforced records without a current pair (a gate warning)
```

Everything lands in `research/v2/parity/`: `<screen>[@390][--<state>].founderos.png`, the matching GladOS capture as `.gladOS.png`, the side-by-side `.pair.png` with a label strip (GladOS sha and capture date | FounderOS commit and date), and `INDEX.md`. Brody's verdict per pair goes in `research/v2/parity/APPROVALS.md`.

## Kept screens: the 2.0 baselines

Brody kept the 2.0 Calendar as it is (W16 §3.6, W09-09), so its baseline is the 2.0 build, not GladOS.

| Record | Route | States | Owner | Due | Baseline |
|---|---|---|---|---|---|
| `studio-calendar` | `/studio/calendar?month=2026-11` | ready | W09 | P4 | the 2.0 build at `fos-p10` |

- **Selectors, not tags.** The kept code has no `data-layout` tags. `scripts/fos/parity/founderos-2.0-regions.json` names each region's selector, the route, the fixture (the tag's own `studioLibrary()`), the clock and the element to wait for. The same selectors measure both builds.
- **Records** live in `web/tests/e2e/layout/records/kept/` (`<screen>.src.json` annotations, `<screen>.json` generated by `gen-records.mjs` like the others). They are enforced from the start, with no overrides. No spec is generated: the screen's own spec (`layout/studio-calendar.spec.ts`, `layout: studio-calendar`) measures with the kept selectors and runs the harness's checks.
- **Refreshing the baseline** (only if 2.0's tag moves, which it shouldn't):

```sh
node scripts/fos/parity/capture-founderos-2.0.mjs --check                      # regions, tags, port, scratch path; starts nothing
FOS_BASELINE_PORT=5393 node scripts/fos/parity/capture-founderos-2.0.mjs --scratch <dir outside the checkout>
node scripts/fos/parity/gen-records.mjs
```

A run makes a `git worktree add` of the tag inside `--scratch` (refused inside this checkout), runs `npm ci` and a production build there, serves it with `vite preview`, and measures and captures each screen with headless Playwright on that tag's own e2e mocks, with a dead API address so nothing reaches a running server. It writes `research/v2/layout-measures/founderos-2.0/<screen>.json` and `research/v2/captures/founderos-2.0/<screen>.png`, appends a row to that folder's `CAPTURE-LOG.md`, then removes the worktree and the build (`--keep` keeps them).
- **Pairs.** `pairs.mjs` pairs a kept screen with its 2.0 capture: `<screen>.founderos-2.0.png` beside `<screen>.founderos.png`, labelled with the tag and commit.

## In the gate

Master §7 step 4 runs, from P1:

```sh
cd web && npx playwright test --project=layout
node scripts/fos/parity/check-enforced.mjs --phase pN
node scripts/fos/parity/pairs.mjs --report        # warnings only
```

plus the scripts' own tests: `node --test scripts/fos/parity/*.test.mjs` and the vitest files (`web/tests/e2e/layout/harness/records.test.ts`, `scripts/fos/parity/gen-records.test.ts`), which web's `vitest run` includes.
