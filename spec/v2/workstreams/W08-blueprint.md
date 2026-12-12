# W08 Blueprint

Version 1.0, written 2026-11-23. Phase P3. Binding: `spec/v2/SPEC.md` §0, §3.2 to §3.5, §6, §7. Where this file and the master disagree, the master wins.

Inputs: `spec/NEXT-SPEC-NOTES.md` §8 and §15, `research/v2/01-gladOS-layouts.md` §11 (captures `blueprint.png` and `blueprint--everything.png`), GladOS's `components/blueprint/*`, `lib/blueprint/hierarchy-layout.ts` and the `.bh-*` rules in `app/globals.css` read with `git show origin/main:` (Brody's own code, so its numbers may be reused), and 2.0's `spec/modules/M09-blueprint.md`, whose compiler, contributors, validation, Ask and agent tools all stay.

---

## 1. Purpose and intent

`/blueprint` goes back to the look of Brody's GladOS Blueprint:
- a full-bleed canvas on a dot grid
- the chrome floating on it
- a top-down org tree of glass cards inside containers
- focus that blurs everything unrelated
- "Trace the chain", which runs a flare down the command spine

Every function 2.0 built stays (§7). The canvas still compiles from the live registries, so it can't drift from what runs.

**In Brody's words** (notes §8): "It drifted from his original design. Keep everything it does now, but make it look like his GladOS Blueprint."

---

## 2. What it owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/modules/blueprint/**` | Screen, canvas, inspector, ask bar, model, CSS |
| `web/src/app/routes/blueprint/**` | Route |
| `web/src/graph/layout/blueprint.ts`, `blueprint-layout.test.ts` | The hierarchy layout (rewritten top-down) |
| `web/tests/e2e/blueprint-*.spec.ts`, `blueprint-data.ts`, `blueprint-honesty.ts`, `mocks/blueprint.ts`, `web/tests/e2e/layout/blueprint.spec.ts`, `web/tests/e2e/gl/blueprint-*.gl.spec.ts` | Specs |
| `desktop/backend-go/internal/founderos/blueprint/**` | Compiler (`meta` additions only), routes, Ask, tools |
| `docs/founderos/openapi/blueprint.yaml` | Contract |

**Declared touches:** `web/src/graph/engine/camera.ts`, additively. It gets an `onFrame` callback for the dot grid and the % readout. W06 and W07 stop using it during P2 and P3, and Home's team view must keep passing `home-team.spec.ts`.

**Must not touch:**
- **Other modules' contributors** (M09-B02: each lives in its owning package). If the canvas needs more data, the compiler adds it to `meta`.
- **`web/src/graph/scene/**`.** Blueprint stays on HTML and SVG (§4.2). It doesn't need the WebGL engine at 300 nodes, as GladOS proved.
- **Kit files, the glass library repo, and `~/projects/glados`.**

**No migration.** §6 of the master gives W08 no range, and none is needed: `fos_blueprint_prefs` (209) already holds the level, hidden kinds and inspector state. If one ever becomes necessary, it is asked of the coordinator (212 to 219, or 285 to 299).

---

## 3. Items

Phase P3 throughout.

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W08-01 | **Full bleed.** No `Page` padding, no page header, no fixed-height box. The canvas fills the shell's main region edge to edge, and every control floats on it | Layout test `web/tests/e2e/layout/blueprint.spec.ts`: the canvas box equals the main region's box within ±1 px at 1440×900, 1280×800 and the minimum window size (W02) | P3 | W16 harness; W02 minimum size |
| W08-02 | **Floating chrome placement, parity screens `blueprint` (Overview) and `blueprint--everything` (Everything)**, to the record in §5 | The same layout test, checking every §5 region at each size, plus: no two chrome boxes intersect, and all sit inside the canvas. Screenshot pairs `research/v2/parity/blueprint--gladOS.png` and `blueprint--founderos.png`, and the same pair for `--everything` | P3 | W16 |
| W08-03 | **Dot-grid ground in screen space.** A 24-unit grid; the on-screen pitch doubles while it is under 18 px. Dots have a 1.1 px radius in `--g-line` at 10%. The pitch and offset follow the camera through CSS variables written by the camera's frame callback (no React render), so dots stay crisp at every zoom | vitest `dot-grid.test.ts`: the pitch is in [18, 36) px for every zoom from 0.1 to 4. `blueprint-canvas.spec.ts`: a 200 px pan changes `--gox` by 200 mod pitch, and the React Profiler records 0 commits during the pan | P3 | |
| W08-04 | **Canvas light.** A soft radial lift centred at 50% 30% (`--g-accent` at 4% to transparent by 60%, over `--g-bg`), and a 320 px pointer glow spot at 6% that follows the pointer by transform only. The spot is off under reduced motion | `blueprint-canvas.spec.ts`: the spot moves with `pointermove` and doesn't exist under reduced motion; the no-raw-colour lint passes | P3 | |
| W08-05 | **Top-down hierarchy layout** (`graph/layout/blueprint.ts`), replacing 2.0's left-to-right one. Order from the top: the operator; the workspace container (Conductor as the routing diamond, then the departments on one bus row, then a second row of groups: Skills by domain, People, Unassigned agents); then each machine container (This install, then M06 computers by name); then Cloud. Everything snaps to the 24-unit grid. Sizes and gaps are in §4.1. 2.0's invariants stay: deterministic, no overlaps, container order kept, adding one node moves no other group | vitest `blueprint-layout.test.ts`, rewritten: determinism; no box overlaps; containers in that order, top to bottom; adding a thing to one group leaves every other group's rectangle unchanged; every box sits on the 24-unit grid; rows never exceed 2,600 units | P3 | |
| W08-06 | **Glyphs and edges** (§4.2): glass cards; Conductor as a diamond; the operator tile; dashed machine containers; orthogonal edges with rounded corners and bus lines; small edge labels | `blueprint-canvas.spec.ts`. Per kind, the right glyph class. The agent with a `pillar` edge from `core` has `data-shape="diamond"`. Machine containers have a dashed border. Edge labels are ≤ 24 at level 3 and absent below 0.6 zoom. Pixel snapshots at level 1 on the four grounds | P3 | |
| W08-07 | **Operator and spine.** The compiler adds `meta.operator_id` (the owner's person node) and `meta.spine` (an ordered list of edges from the operator down through core and Conductor to each department). The operator draws above the workspace and is left out of the People group, so every node still appears exactly once | Go `TestBlueprintOperatorAndSpine`, and `TestContributorsComplete` (M09-B02) still passes. `blueprint-canvas.spec.ts`: the owner appears once, at the top | P3 | |
| W08-08 | **Focus blurs** (GladOS), in place of 2.0's dim-only (M09 Q4). Clicking a node or group: unrelated cards get `blur(3px) saturate(0.6)` and opacity 0.22, and unrelated edges go to 0.25, over 350 ms on `--ease`. Its relations light in their kind's colour in the top SVG layer. While the camera moves, blur and `backdrop-filter` are dropped. At most 2 elements carry a CSS `filter` at any time (it is applied per layer, not per card). Under reduced motion or reduced transparency, it dims only | `blueprint-canvas.spec.ts`: the computed `filter` on the dim layer, none on related cards, none while panning, and the count of filtered elements ≤ 2. `?focus=` still survives a reload | P3 | |
| W08-09 | **Trace the chain**, the top-right primary button. With nothing selected: fit all, wait 400 ms, then for each spine edge light its source, wait 180 ms, run a flare along it for 560 ms and light its targets; hold for 1,800 ms, then clear. With a selection: 2.0's trace to the top, drawn with the same flare. Reduced motion: a static highlight for 2 s | `blueprint-trace.spec.ts` with Playwright's clock: each step's timing within ±50 ms; the button is busy and disabled while tracing; Esc cancels | P3 | |
| W08-10 | **Levels:** a segmented Overview · Systems · Everything with icons, bound to 2.0's `level` param and prefs | 2.0's level tests in `blueprint-canvas.spec.ts` (count of nodes per level) pass | P3 | |
| W08-11 | **Search** in a floating field beside the levels: live dimming, at most 16 hits with their path, Enter flies to the first hit and focuses it, `/` focuses the field, Esc clears. `Cmd K` stays global search (M09 Q3) | 2.0's search test passes from the new field | P3 | |
| W08-12 | **Legend chip row** under the header: a chip per kind with its dot and count, then status chips. A click hides or shows the kind and its edges. One row, scrolling horizontally with a faded right edge, its right side aligned with the search field's | `blueprint-canvas.spec.ts`: hiding a kind removes its edges and keeps the chip's count; the row never wraps | P3 | |
| W08-13 | **Camera, as in GladOS.** Two-finger scroll pans; pinch or ctrl+wheel zooms about the cursor; dragging the background pans; double-click resets. The bottom-left zoom stack has + (×1.25), − (×0.8) and a % readout, each a 260 ms tween; clicking the readout fits the top. Fit (top right) fits all. Keys `f`, `t`, `+` and `-` still work. Flies to search hits and breadcrumb clicks | `blueprint-canvas.spec.ts`: a wheel without ctrl pans and keeps the zoom; ctrl+wheel zooms and keeps the point under the cursor within 2 px; the readout tracks the zoom; each key works | P3 | W08 declared touch on `camera.ts` |
| W08-14 | **Ask bar**, floating at the bottom centre (§5): a scope chip ("Whole system", or the focused item's name), the input and Send; the scope kind's 2.0 suggestions as three chips under it; the answer in a glass message face above the bar (at most 320 px, scrolling); and recent asks in a popover. The not-configured and error states are kept | `blueprint-ask.spec.ts`: suggestions change with the scope; the stub's answer shows its scope and model; with no provider, Not set up and a Set up link to `/connections#llm` | P3 | |
| W08-15 | **Inspector**, 352 px, floating at the right edge from under the header to above the ask bar. While it is open, the camera's usable area shrinks by 352 px (over 380 ms on `--ease`), so the focused node is never hidden behind it. `i` toggles it. Its contents are 2.0's | `blueprint-inspector.spec.ts`: `i` toggles; clicking a relation refocuses; each kind's owning-page link; the focused node's box doesn't intersect the inspector | P3 | |
| W08-16 | **Path breadcrumb**, floating under the legend row while something is focused; every step is clickable | `blueprint-canvas.spec.ts` (breadcrumb clicks fly and refocus) | P3 | |
| W08-17 | **Title block:** "Blueprint" and the subline "{N} components · {A} agents · {D} daemons · {M} machines · compiled {relative time}", a problems badge when there are any, and a small Recompile icon button at the subline's end | `blueprint-states.spec.ts`: the subline's counts match the fixture; the problems badge; Recompile sends `POST /blueprint/recompile` | P3 | |
| W08-18 | **States in full bleed** (§3.3; every state keeps the layout). *Loading:* dot grid, title skeleton, legend skeleton chips and a container-shaped skeleton. *Empty:* the workspace and This install containers drawn, with the empty card floating centred above the ask bar. *Partial:* "Source unavailable" inside the affected group. *Problems:* the subline badge plus inspector entries. *Error:* the error line with Retry in a floating card, canvas kept. *Ask not configured.* *Dense:* the edges move to a 2D canvas above 400 elements | `blueprint-states.spec.ts`, one test per state; the honesty runner's "layout kept" on `/blueprint` | P3 | |
| W08-19 | **Entrance.** On the first compile of a session, cards rise and fade in with a stagger of `min(i · 12 ms, 600 ms)` (GladOS's), using `--dur-arrive` and `--ease-enter`. Containers don't fade: they are glass, so they materialise (kit rule). Later recompiles crossfade over 240 ms | `blueprint-motion.spec.ts` with the clock: the last card's delay is ≤ 600 ms; containers use the materialise class | P3 | |
| W08-20 | **Reduced motion and transparency.** No stagger, no flare (a static highlight instead), instant level changes, no glow spot, and dim in place of blur | `blueprint-reduced.spec.ts` with `data-motion="reduced"`, and with `prefers-reduced-transparency` emulated over CDP (`Emulation.setEmulatedMedia`) | P3 | |
| W08-21 | **Perf** (§6) | `blueprint-perf.spec.ts` (`perf` project, 2.0's rows) and `blueprint-perf.gl.spec.ts` (perf-gl, the new rows) are green; numbers in `test-results/blueprint-perf.json` and `BUILD-LOG.md` | P3 | W06-01 |
| W08-22 | **Every 2.0 function kept** (§7) | Every 2.0 Blueprint spec passes, with selector updates only: `blueprint-canvas`, `-inspector`, `-ask`, `-states`, `-perf` and honesty. Every M09 Go test passes unchanged | P3 | |
| W08-23 | **Remove the 2.0 chrome:** `PageHeader`, the toolbar row, the 62vh box and the status-dot circle glyphs (`bp-node circle.bp-dot`) | A guard test (`blueprint-guard.test.ts`) finds 0 hits for `bp-dot` and `h-[62vh]` under `modules/blueprint` | P3 | |
| W08-24 | **The chrome reflows without overlap.** When the centred levels and search group would come within 12 px of the title block or of the Fit and Trace buttons, it moves to a second row (top 64 px), and the legend moves down to 106 px | Layout test at the minimum window size and at zoom 100%, 125% and 150%; W03's clipping harness passes on `/blueprint` | P3 | W03 harness |
| W08-25 | **Contract:** `meta.operator_id` and `meta.spine` (§9), then `api-bundle`, then `api:gen` | `TestW08Shapes`; gate step 2 with no drift | P3 | |
| W08-26 | **Fixture** `blueprint130()` in `blueprint-data.ts`: 130 components, 16 agents, 4 daemons and 2 machines, matching the GladOS capture's counts, for the parity runs | Used by the W08-02 layout test; deterministic (two calls are deep-equal) | P3 | |

**Count:** 26 items, W08-01 to W08-26.

---

## 4. Design

### 4.1 Layout sizes (`blueprint.ts`)

These are GladOS's own values from `hierarchy-layout.ts`, in world units on a 24-unit grid.

| Thing | Size | Spacing |
|---|---|---|
| Card (agent, skill, connector, model, store, daemon, person) | 264 × 80 | cells 16 apart across and 14 down |
| Compact card (inside a dense group) | 216 × 60 | as above |
| Hero card (the workspace's own header) | 400 × 108 | |
| Operator tile | 112 × 112 | centred above the workspace |
| Diamond (Conductor) | 92 × 92 | centred under the workspace header |
| Group frame | at least 312 × 84 | padding 24, header 52; an empty frame's inner width is 216 |
| Container | | padding 32, header 84, 96 between containers |
| Rows | | 48 between rows; at most 2,600 wide, then they wrap |

### 4.2 Glyphs, edges and layers

**Rendering**, as GladOS did it:
- Cards, frames and containers are HTML, positioned inside one world element that the camera transforms. That is one transform write per frame, with `will-change` on the world only.
- Structural edges are drawn in an SVG layer below.
- The focused item's relations are drawn in an SVG layer above.
- The dot grid lives in screen space on the canvas.
- Above 400 drawn edges, the structural edges move to a 2D canvas (2.0's dense rule).

**Glyphs:**
- **Card:** a glass face (frost is pre-baked, with no `backdrop-filter` per card), radius 12. Inside it:
  - a 28 px icon tile in the kind's tint
  - the name (12 px)
  - one sub-line (10 px, muted)
  - on the right, up to 4 status pips (`--bp-live`, `--bp-configured`, `--bp-error`, `--bp-not_set_up`, `--bp-off`) and a count
- **Containers:** a large glass panel. Its header has an icon tile, the name, one line of what it is, and count chips at the top right ("agents 16 · departments 6"). The workspace container is solid. Machine containers (This install and computers) are dashed (4 and 4).
- **Diamond:** the agent with a `pillar` edge from `core` (Conductor, the router). This is a glyph rule, not a new node kind (M09 §10 still holds).
- **Operator:** the owner's person node, as a 112 px tile at the top, linked to the workspace by a "commands" edge.

**Edges:**
- Orthogonal, with 8-unit rounded corners. Departments hang off one horizontal bus.
- Labels are 9 px, at the bus midpoints: `pillar` "routes", `uses_skill` "agents use", `runs_on` "runs on". At most 24, only at level 2 and above and at zoom 0.6 and above, and culled for collisions.

**Kind tints.** New `--bp-k-<kind>` aliases in `blueprint.css`, each pointing at an existing token (`--chart-*`, `--g-series-*` or `--kg-*`). No new colour values.

### 4.3 Motion summary

| Moment | Numbers |
|---|---|
| Entrance | stagger `min(i·12, 600)` ms; `--dur-arrive` 420 ms; `--ease-enter`; containers materialise |
| Focus on and off | blur, saturation and opacity over 350 ms on `--ease`; edges over 300 ms |
| Level change | boxes glide to their new rectangles over `--dur-page` 560 ms on `--ease` |
| Zoom buttons, fly-to | 260 ms tween |
| Inspector open | the camera's usable area eases over 380 ms on `--ease` |
| Trace the chain | 400 ms after the fit; per spine edge 180 ms, then a 560 ms flare; hold 1,800 ms |
| Recompile | 240 ms crossfade |

---

## 5. Parity layout record

**Baseline:** `research/v2/captures/gladOS/blueprint.png` (Overview) and `blueprint--everything.png` (Everything), at 1440×900, with the canvas at x 232 to 1440 and y 0 to 900 (1,208 × 900).

The FounderOS canvas is the shell's main region (W08-01), so the test checks each box relative to the canvas box:
- insets: ±4 px
- sizes: ±10%
- centring: within ±8 px of the canvas's centre line
- order and rows: exact

| Region | GladOS box, relative to the canvas | Rule for the test |
|---|---|---|
| Title block | left 18, top 6. "Blueprint" at 22 px; subline 12 px over at most 2 lines, about 260 wide | left and top insets |
| Levels and search | one group, centred on the canvas: levels 300 × 34, an 18 px gap, search 278 × 34, top 18 | group centred; levels before search; top inset |
| Fit, Trace the chain | right inset 18, top 21; Fit 60 × 28, then a 10 px gap, then Trace 128 × 28 (the primary, white) | right inset; Trace is right-most |
| Legend row | top 76, 24 tall, left 18; its right edge at the search field's right edge; one row | top, left, right alignment; height of one row |
| Zoom stack | left 18, bottom 15; 28 wide, about 90 tall; +, −, % from top to bottom | insets; vertical order |
| Ask bar | 758 × 92, centred, bottom inset 18; the input row with suggestion chips under it | centred; bottom inset; width `min(758, canvasW − 360)` |
| Inspector (when open) | right 0, 352 wide | right edge; width ±4 px |
| Canvas content | Overview fits the workspace container's top to the view, with the operator above it | first frame: the operator's top within the upper 25% of the canvas |

---

## 6. Performance budget

These rows stay from 2.0 (M09-U06), in the `perf` project on the 300-node fixture at level 3:

| Measure | Budget |
|---|---|
| Rest, uncapped | ≥ 100 fps |
| Hover sweep, uncapped | ≥ 50 fps |
| Long tasks > 50 ms on open and close | 0 |
| Dense layer | the edges move to canvas above 400 elements |

These are new, in perf-gl. Real GPU compositing is needed, because CSS blur on software rendering measures nothing.

| Measure | Budget |
|---|---|
| Focus on and off, 5 times, 300 nodes: uncapped rAF during the 350 ms transition | ≥ 60 fps |
| Focus on and off, 5 times, 300 nodes: long tasks > 50 ms | 0 |
| Focus on and off, 5 times, 300 nodes: main-thread time of the focus change | ≤ 30 ms |
| Pan 1,000 px, and zoom 0.5 to 2, at level 3: uncapped rAF | ≥ 60 fps |
| Pan 1,000 px, and zoom 0.5 to 2, at level 3: React commits during the gesture | 0 |
| Pan 1,000 px, and zoom 0.5 to 2, at level 3: blur during the gesture | none (dropped) |
| One full "Trace the chain": uncapped rAF | ≥ 60 fps |
| One full "Trace the chain": long tasks | 0 |
| Level 1 to 3 change: uncapped rAF | ≥ 60 fps |
| Level 1 to 3 change: long tasks | 0 |
| Frame time p95 at 60 Hz (vsync on), in every scenario above | ≤ 16.7 ms |
| Elements carrying a CSS `filter` at once | ≤ 2 |
| Blurred (`backdrop-filter`) layers with everything open (the library's T9) | ≤ 12 |

---

## 7. Every 2.0 function, and where it lives now

| 2.0 function (M09 §3.3 to §3.5) | 2.1 |
|---|---|
| Levels 1, 2, 3 and `?level=` | Segmented control, top centre (W08-10) |
| Focus mode, `?focus=`, Esc or an empty click clears | Kept; blur in place of dim (W08-08) |
| Search: live dimming, 16 hits with path, Enter flies, `/`, Esc | Floating field (W08-11) |
| Legend: kind chips with counts, status chips, hide or show | Floating row (W08-12) |
| Camera: fit all, fit top, zoom in and out, the keys, double-click reset, fly-to | Fit top right; zoom stack bottom left; the keys (W08-13) |
| Recompile | Icon button in the subline (W08-17) |
| Path breadcrumb | Floating under the legend (W08-16) |
| Hover card: name, kind, status, one fact | Kept (`hover-card`) |
| Inspector, everything in it, `i` | Floating right panel (W08-15) |
| Trace to the top | Trace the chain, with a selection (W08-09) |
| Ask bar: suggestions per scope, answer with scope and model, recent asks, not configured, error | Floating bottom centre (W08-14) |
| Screen-reader table, keyboard model | Kept |
| States (loading, empty, partial, problems, error, ask not configured, dense, ready) | Kept, in full bleed (W08-18) |
| Prefs (level, hidden kinds, inspector) | Kept (209) |
| Screen context for the chat dock | Kept (level, focus and its scope text, hidden kinds, problems) |
| Compiler, contributors, validation, `describeScope`, Ask grounding, agent tools | Unchanged (Go) |

---

## 8. UI regions and kit items

| Region | Kit items |
|---|---|
| Canvas, cards, containers, edges, dot grid, flare | none: module code on the §7.4 engine, drawing with tokens only (run rule 5) |
| Title block and subline | `typography`, `badge`, `button` (icon), `tooltip` |
| Levels | `toggle-group` |
| Search and hits | `input-group`, `kbd`, `popover`, `item` |
| Fit, Trace the chain | `button` (outline, and the primary), `tooltip` |
| Legend row | `chip`, `badge`, `scroll-area` (horizontal) |
| Zoom stack | `button-group` (vertical), `button`, `tooltip` |
| Path | `breadcrumb` |
| Hover | `hover-card` |
| Inspector | `card`, `scroll-area`, `badge`, `blob`, `item`, `collapsible`, `button`, `error-line` |
| Ask bar | `ask` (with `actions` for the scope chip and `suggestions`), `chip`, `suggestion`, `message`, `spinner`, `popover`, `item` |
| States | `skeleton`, `empty`, `error-line`, `card`, `button` |
| Screen-reader table | `table` (visually hidden) |

**Library requests:** none.

---

## 9. Data and contract

**Data:** no migration (§2). The graph is still compiled per request, cached and never stored (M09 §4).

**Contract fragment** (`docs/founderos/openapi/blueprint.yaml`, additive to `GET /graph?view=blueprint`'s meta):

```yaml
# view=blueprint meta additions
operator_id: string|null       # the workspace owner's person node id; null when the owner has no person node
spine:                         # ordered top to bottom; "Trace the chain" walks it
  type: array
  items: { from: string, to: [string] }   # e.g. { from: "person:<owner>", to: ["core"] }, { from: "core", to: ["agent:<conductor>"] }, { from: "agent:<conductor>", to: ["department:<id>", ...] }
```

**Routes:** none new. `/blueprint/summary`, `/nodes/:id`, `/recompile`, `/ask`, `/asks` and `/prefs` are unchanged.

**Roles and tenancy:** unchanged from M09. The two meta fields are covered by the existing tenancy assertion that a member of workspace A never sees a B node.

---

## 10. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **CSS blur costs GPU time at 300 nodes** | Jank on focus | The filter is applied per layer, not per card (≤ 2 filtered elements), and dropped while the camera moves. It's measured in perf-gl (§6) |
| **HTML cards replace 2.0's SVG nodes** | Selectors and hit testing change | W08-22 keeps every 2.0 spec green with selector updates only |
| **The owner has no person node** (a fresh workspace) | No operator tile | `operator_id` is null; the operator tile is absent and the spine starts at `core` |
| **Changes to `camera.ts`** | Could break Home's team view | Additive callback only; `home-team.spec.ts` must pass |
| **GladOS's router diamonds and page nodes don't exist in FounderOS** | The parity look differs where GladOS had them | Conductor takes the diamond. Surface and page nodes stay out (M09 §10). Parity is checked on layout, not on node kinds (master §3.2) |

---

## 11. Open questions, mapped to master §11

| Question | Master | The default this spec builds on |
|---|---|---|
| Focus: blur (GladOS) or dim (2.0, M09 Q4)? | new, for the coordinator to number | Blur, because Brody asked for his GladOS look. It falls back to dim under reduced motion or reduced transparency, and while the camera moves |
| Wheel gesture: zoom (2.0) or pan (GladOS)? | new, for the coordinator to number | Pan with two-finger scroll, and zoom with pinch or ctrl+wheel, as in GladOS. Zoom stays available on the stack and the keys |
| Is the owner the "operator" at the top? | new, for the coordinator to number | Yes, the owner's person node, moved out of the People group so it appears once |
| Draw Conductor as the routing diamond? | none (a glyph rule inside M09 §10) | Yes |
