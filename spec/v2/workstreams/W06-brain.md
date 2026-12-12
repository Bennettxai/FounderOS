# W06 Brain

Version 1.0, written 2026-11-23. Phase P2. Binding: `spec/v2/SPEC.md` §0 (run rules), D5, §3.2, §3.3, §3.4, §3.5, §6, §7. Where this file and the master disagree, the master wins and this file gets fixed.

Inputs: `spec/NEXT-SPEC-NOTES.md` §6, `research/v2/03-brain-and-canopy.md` Parts 1 to 3, `research/v2/01-gladOS-layouts.md` §13, `research/v2/04-desktop-mobile-hosting.md` §3, and 2.0's `spec/modules/M07-brain.md`, whose API, Ask pipeline, ingest guard and OE state model all stay.

---

## 1. Purpose and intent

The Brain becomes the most beautiful, best-animated screen in FounderOS (D5). It is one page, `/brain`. The first screen is the graph and nothing else: a glass core orb in the centre (the workspace's context, held by OptimalEngine), the departments seated round it, each with its agents, skills and files growing outward. The page never pans or zooms. Scrolling down reveals everything else: Ask, Recently learned, Files, Coverage and Engine health. Underneath, OptimalEngine has to work for real (search, files, ingest and ask) in the dev stack and in the packaged app.

**In Brody's words:**
- "the visual prowess is basically going to be the extremely aesthetic-looking node tree. i want this to be the most well-designed, most well-animated thing in the entire os"
- "no clutter"; the graph sits "in the center"; "when you scroll down, you get all the other information"
- From the notes (§6): "very simple, clean and glassmorphic. The current design is too basic." "The centralised context in the middle, with the trees around it." "OptimalEngine must work under it: search, files, ingest and ask, live, in the dev stack and in the packaged app."

**How this is built, in order:**
1. **Engine prototype first.** An in-house WebGL2 renderer (with a Canvas 2D fallback) is built on a 1,000-node fixture and must pass the perf gate (W06-12) before any page work starts. This is the riskiest piece in the release, so it is proven before anything depends on it (master §5, P2).
2. **The page**, on that engine.
3. **OptimalEngine end to end**, diagnosed first, then proven live in both environments.

**Reference.** The composition idea (a context core in the middle, departments round it, restraint in idle motion) comes from studying SkillTree's Map at `skilltreeos.ai` (D16). SkillTree is proprietary: no code, CSS, SVG, sprites, product names, labels or constants from it go into FounderOS (research 03 §1.9). Every number in this file is FounderOS's own, from the kit's tokens, from 2.0's M07, or set here.

---

## 2. What it owns, and what it must not touch

**Owns** (paths from the repo root):

| Path | What |
|---|---|
| `web/src/graph/scene/**` (new) | The WebGL2 engine and its Canvas 2D fallback: scene model, renderer, shaders, easing lookup, hit grid, state buffer, particles, test hooks. W06 is its steward; W07 builds on it from P3 and may add to it, keeping W06's tests green |
| `web/src/graph/layout/brain-radial.ts`, `brain-focus.ts`, `brain-core.ts` and their tests (new) | Pure layouts for rest, focus and the core dive |
| `web/src/graph/layout/knowledge.ts` | M07's layout. Kept for `treeLayout` and the wheel-step maths, which focus reuses. Only additive changes |
| `web/src/modules/brain/**` | The page, its sections, the stage overlay, mapping editor, states |
| `web/src/app/routes/brain/**` | `/brain`, plus redirects and deep links |
| `web/tests/e2e/brain-*.spec.ts`, `web/tests/e2e/gl/**` (new), `web/tests/e2e/mocks/brain.ts`, `web/tests/e2e/layout/brain.spec.ts` | Specs. The layout spec runs on W16's harness |
| `web/tests/fixtures/graph/brain-*.json`, `web/tests/fixtures/graph/make-brain-fixtures.mjs` (new) | Deterministic fixtures |
| `desktop/backend-go/internal/founderos/brain/**` | Views, routes, mapping, learned feed, coverage, state |
| `desktop/backend-go/internal/founderos/graph/**` | The shared graph service. W06 is its steward and changes nothing in its contract |
| `desktop/backend-go/internal/database/migrations/240_*.sql` (241 and 242 reserved for W06) | Data |
| `docs/founderos/openapi/brain.yaml` | Contract (it also holds `/graph`) |
| `scripts/fos/oe-live-check.mjs` (new) | The live OE check |
| `desktop/tests/electron/packaged/brain-*.spec.ts` (new) | Packaged-app checks |

**Declared touches outside its folders** (each one small, named here so parallel agents can see them):

| File | The change, and nothing else |
|---|---|
| `web/playwright.config.ts` | Add the `perf-gl` project and its production-build web server (W06-01) |
| `web/src/app/nav.ts` | Remove `BRAIN_TABS`; Brain stays one nav item |
| `web/src/styles/fos.css` | The `--kg-*` block only: `--kg-dept-1` to `--kg-dept-8`, `--kg-dur-turn`, `--kg-dur-pulse` |
| `desktop/backend-go/internal/founderos/skills/graph.go` | Two lines: register M08's existing knowledge contributor on the `brain` and `brain_core` views too (W06-16). W07 owns the file from P3 |
| `web/src/modules/settings/tabs/workspace.tsx` | Mount the mapping editor (`modules/brain/mapping.tsx`) as one section (D17) |
| `scripts/fos/dev.sh` | The engine functions only (`start_engine`, `sync_fos_backend_env`). W02 owns `start_web` and `fos-app` |
| `desktop/src/main/engine/**`, `desktop/src/main/backend/sidecar.ts` | Only if W06-48 needs it, and only together with W02, which owns the packaged app |

**Must not touch:**
- `~/projects/glados` (frozen; `git show origin/main:` only) and the glass library repo (requests only, §7).
- `web/src/components/ui/**`: kit files are installed from the library and never edited.
- `web/src/graph/engine/**` and `web/src/graph/layout/{skills,blueprint,team}.ts`: still used by Skills (until W07), Blueprint (W08) and Home's team view.
- Other modules' code, the route firewall (W01), the shell and Electron main (W02), and the M07 Ask pipeline's model prompt and citation rules, which stay as 2.0 built them.

---

## 3. What 2.0 code is reused, and what is removed

**Reused as is:**
- **The Go graph service** (`internal/founderos/graph`): `RegisterView`, `RegisterContributor`, the per-workspace and per-view cache, single-flight, topic invalidation, validation, serving the last good payload, and `content_key`. The two new views are registered on it, and nothing in it changes.
- **The OE client and fake** (`internal/founderos/oe`), the state resolver and snapshot store (`brain/state.go`, M07 §6.2), search, read, the Ask pipeline and stream (M07 §6.5), ingest with the URL guard (M07 §6.6), the brain agent tools (M07 §7), and `Cmd K` (`modules/brain/palette.tsx`).
- **Web pieces:**
  - `graph/engine/tokens.ts`: `observeTokens` and `readTokens`
  - `graph/engine/reduced-motion.ts`: `useReducedMotionNow`
  - `graph/layout/knowledge.ts`: `treeLayout`, its bands and the shortest-way wheel step
  - `modules/brain/tree/sr-table.tsx`
  - the Ask, Files, Add, Ingest log and Preview components (`ask.tsx`, `files.tsx`, `add.tsx`, `ingest-log.tsx`, `preview.tsx`), which become page sections
  - `state.tsx` (the OE badge)
- **Test patterns:** the rAF and long-task instrumentation in `knowledge-perf.spec.ts`, and the fixture generator pattern in `make-knowledge-230.mjs`.

**Removed by D5** (2.0 functions the redesign drops on purpose):
- the three-pane stage: the card column, the directory aside and the filter row
- the satellites, the sticky node card and the vault search panel
- fullscreen mode
- wheel zoom and drag pan (Bennett's 2026-08-07 addition)
- node drag
- d3-force physics on this page: layouts here are deterministic and pure

Where those functions went:
- Finding any node: `Cmd K`, the Files section and the screen-reader table.
- The lenses: the focus filter that drives the sections (W06-31).

---

## 4. Items

Phase P2 throughout. Items W06-01 to W06-12 are the engine spike, and W06-12 is the go or no-go: no page item (W06-13 onward) starts until W06-12 is green in a gate.

"perf-gl" means the Playwright project from W06-01. "Fixture" names are files in `web/tests/fixtures/graph/`. Go tests run in `desktop/backend-go`.

### 4.1 Engine spike and perf gate

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-01 | `perf-gl` Playwright project. `channel: 'chrome'`, headless, never visible, workers 1. It serves its own production build (`VITE_FOS_TEST_HOOKS=1 vite build --outDir dist-perf`, then `vite preview --port 5395`; the port is `FOS_E2E_GL_PORT`, because 5398 is the W16 layout project's), never the dev server. Two passes: uncapped (`--disable-frame-rate-limit --disable-gpu-vsync`) and vsync on (60 Hz). If Google Chrome is missing, the project fails with "perf-gl needs Google Chrome"; it never skips | `web/tests/e2e/gl/gpu-guard.gl.spec.ts`. It asserts that `WEBGL_debug_renderer_info` `UNMASKED_RENDERER_WEBGL` does not match `/SwiftShader\|llvmpipe\|Software\|Basic Render/i`, and that `EXT_disjoint_timer_query_webgl2` exists. `gpu-guard-negative.gl.spec.ts` runs the same guard in the bundled headless shell and expects it to fail, so the detection itself is tested. Chrome's version is logged in `BUILD-LOG.md` | P2 | Chrome on the gate machine |
| W06-02 | Fixtures from one deterministic generator, `make-brain-fixtures.mjs` (seeded): `brain-230.json` (the 2.0 `knowledge-230` shape on the new views), `brain-530.json` (the rest set: 8 departments, caps applied) and `brain-1000.json` (the core dive) | vitest `brain-fixtures.test.ts`: node counts are exactly 230, 530 and 1,000; two runs give byte-identical files | P2 | |
| W06-03 | Scene model (`graph/scene/model.ts`, pure TS). It builds per-instance typed arrays from a layout: from and to positions, transition start and duration, radius, palette index, kind and state flags, phase hash, delay. Edges are quadratic curves of 8 segments, built once per layout. A state-only change never reallocates | vitest `scene-model.test.ts`. 1,000 nodes and 1,500 edges build in ≤ 8 ms in Node (median of 20 runs). Buffer lengths are exact. A hover or focus update keeps every buffer's identity | P2 | |
| W06-04 | WebGL2 renderer (`graph/scene/gl/*`), dependency-free. 4 programs: edges as instanced thick lines; nodes as instanced SDF disc or ring with glow falloff `exp(−d²/σ²)`, σ = 1.6·r, premultiplied; the core constellation (the node program plus a rotation uniform); particles along polylines in the vertex shader. Per frame it writes only `uTime`, `uTransitionT`, `uDim`, `uViewport`, `uDpr` and `uRot`. Other settings: ≤ 5 draw calls, device pixel ratio capped at 2, ResizeObserver, `premultipliedAlpha: true`, no `preserveDrawingBuffer`, and it renders only when dirty or animating | `scene-renderer.gl.spec.ts`: `__kgStats.drawCalls` ≤ 5 and uniform writes ≤ 8 per idle frame. At `deviceScaleFactor: 3`, the backing store is ≤ 2× the canvas's CSS size. A resize draws in the same frame (no blank frame: the W03 flicker harness passes on `/brain`) | P2 | W03 harness (P1) |
| W06-05 | Easing lookup. A 64-sample texture baked from the CSS tokens `--ease`, `--ease-enter`, `--ease-spring` and `--ease-drawer`. Both the `cubic-bezier()` and `linear()` forms are parsed. It re-bakes when the tokens change, so the GL and the DOM share one set of curves | vitest `easing-lut.test.ts`: maximum error ≤ 0.002 against a reference evaluator at all 64 points for each token, and a token change triggers one re-bake | P2 | |
| W06-06 | Hit testing on the CPU: a 32 px uniform grid over target positions, ignoring drift (≤ 1.2 px). O(1) per pointermove, never `readPixels` | vitest `hit-grid.test.ts`. On 1,000 nodes, every node hits at its centre, and a point 2 px outside its radius misses. 10,000 lookups take ≤ 5 ms. `scene-renderer.gl.spec.ts` spies `readPixels` and expects 0 calls | P2 | |
| W06-07 | State buffer. One byte per node (hover, chain, dim, selected, focus, recent), written with `bufferSubData`, 1 KB at 1,000 nodes. Hover and focus never cause a React render | `brain-spike-perf.gl.spec.ts`: a 20-node hover sweep makes 0 React Profiler commits | P2 | |
| W06-08 | Canvas 2D fallback with the same scene interface: pre-rendered glow sprites and no drift. It is chosen when WebGL2 is missing, on `webglcontextlost`, or with `?kgRenderer=2d`, and it keeps hover, focus and selection when it takes over | vitest (happy-dom) `scene-2d.test.ts` draws `brain-530` through a mock context. Playwright `brain-fallback.spec.ts` (bundled Chromium, `--disable-webgl`) shows the stage with `data-renderer="2d"`. In perf-gl, `WEBGL_lose_context.loseContext()` switches to 2D within 1 frame and the focused department stays focused | P2 | |
| W06-09 | Test hooks, built in only with `VITE_FOS_TEST_HOOKS=1`. `window.__kgStats` gives per-frame CPU ms, GPU ms (timer query), draw calls, instances, frames, and edge counts by kind. `?kgTime=<ms>` freezes `uTime`. `?kgRenderer=` forces a renderer | vitest `test-hooks-stripped.test.ts` builds without the flag and finds 0 occurrences of `__kgStats` and `kgTime` in `dist` | P2 | |
| W06-10 | Layout in a worker when needed. Any layout measured over 5 ms on the main thread moves to a Web Worker, so main-thread layout time is ≤ 5 ms at every size | `brain-spike-perf.gl.spec.ts`: the longest main-thread layout span during load, focus and core open is ≤ 5 ms (User Timing marks `kg:layout`) | P2 | |
| W06-11 | Spike page `/__kg-spike` (test builds only, behind `VITE_FOS_TEST_HOOKS`). It renders fixtures on the engine with the motion of §6, with no product chrome | Route absent from a production build (`route-smoke` checks it returns the not-found page without the flag) | P2 | |
| W06-12 | **The perf gate (go or no-go).** Every row of the §8 budget on `brain-230`, `brain-530` and `brain-1000` in the spike, plus the 4× CPU throttle pass. The 530 set must meet the 1,000 column | `brain-spike-perf.gl.spec.ts` is green; numbers go to `test-results/brain-perf.json` and a `BUILD-LOG.md` row. A red result stops page work and is logged in `BLOCKERS.md` with the failing rows | P2 | W06-01 to W06-11 |

### 4.2 Layout and data

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-13 | `brain-radial.ts`, the rest layout (pure, deterministic), to the geometry in §6.1 | vitest `brain-radial.test.ts`. Run at N = 0, 1, 2, 8, 12 and 16 departments, at 1440×900, 1280×800 and 390×844: seat angles are equal within 0.001 rad, and the first seat is at −π/2. No two nodes overlap (distance ≥ r₁ + r₂ + 3 px). Every node stays in its department's wedge (84% of `360°/N`). Caps hold: 6 agents and then a "+N" node, 4 skills per agent, 24 files per department. Shuffled input gives the same positions to 2 decimals. Visible labels never overlap. The label orbit stays inside the stage with ≥ 8 px to spare at the 560 px minimum height | P2 | W06-12 |
| W06-14 | `brain-focus.ts`. The wheel turns the shortest way until the department sits at 6 o'clock, then its fan unfolds upright through M07's `treeLayout`: bands `[0.86, 0.76, 0.50, 0.28, 0.09]`, `MIN_BAND_GAP 48`, every hop within 45°. It shows up to 12 agents, all their skills, and up to 60 files | vitest `brain-focus.test.ts`. The ported M07 assertions hold: sibling gap ≥ 48 and every hop ≤ 45°. Stepping from seat 7 to seat 0 of 8 goes 1 step, not 7. The caps hold | P2 | |
| W06-15 | `brain-core.ts`, the dive. At most 1,000 pages. Topology folders sit on a ring at 0.55R; pages spiral round their folder (a seeded sunflower spiral, highest degree innermost). `related` and `cites` edges are drawn at alpha 0.06 and lit on hover. The org layer dims to 0.06 | vitest `brain-core.test.ts`: 1,000 pages lay out in ≤ 8 ms in Node; no page sits beyond 0.95R; the result is deterministic by id | P2 | |
| W06-16 | Go: `view=brain` (the rest set, caps applied server-side) and `view=brain_core` (at most 1,000 pages), registered on the shared graph service. View names follow its `[a-z_]` rule, so it is `brain_core`, not `brain-core`. One OE read per workspace per 60 s TTL is shared by `knowledge`, `brain` and `brain_core`. Each page carries `degree`, `modified_at`, `department_id` and `placement`. M08's knowledge contributor is also registered on both new views, so skills sit on ring 3. `view=knowledge` keeps its 2.0 contract | `go test ./internal/founderos/brain -run 'TestBrainViewCaps\|TestBrainCoreCap1000\|TestOneOEReadForThreeViews\|TestBrainViewValidates\|TestPageDegreeAndModified\|TestBrainViewOrgWhenOEDown\|TestBrainViewHasSkillRing'` | P2 | |
| W06-17 | **Department to OE mapping (D17).** Migration 240 `fos_brain_dept_map`. The resolver tries, in order: the owner's override; a case-insensitive exact name match against a top-level OE topology node; the department slug equal to the node slug; else unmapped. A node maps to at most one department. A department's files are its node's whole subtree. The editor is `modules/brain/mapping.tsx`, mounted in Settings → Workspace (D17) and inline in the Coverage section. Owner edits; admins see it read-only | Go: `TestDeptMapResolution` (table: override, name, slug, none, override to none); `TestDeptMapUniqueNode409`; `TestDeptMapOwnerOnly`; the tenancy seed for the table. Playwright `brain-mapping.spec.ts`: the owner maps Sales to `sales-playbooks`, and Sales's canopy files change after the `brain` event; an admin sees no edit control | P2 | W01 route firewall allow-list |
| W06-18 | **Files placement (D18).** Up to 24 files per mapped department sit in the outer canopy band, most-linked first (degree descending, then `modified_at` descending, then id). The rest, and every file in an unmapped folder, live inside the core | Go `TestFilesPlacementD18`: a department with 30 files has 24 `placement=canopy` and 6 `placement=core`, and an unmapped folder's files are only `core`. vitest `brain-radial.test.ts`: every canopy dot lies between 0.76R and 0.90R | P2 | |
| W06-19 | Focus extras: `GET /brain/focus/{department_id}`, built from the cached source with no extra OE call | `TestFocusExtrasCaps` (12 agents, 60 files, `files_total` is the true count); `TestFocusUsesCachedSource` (the OE fake's call count is unchanged) | P2 | |
| W06-20 | Recently learned and the live pulse. `GET /brain/learned` merges FounderOS ingests (`fos_brain_ingests`, including `sending` and `failed`) with engine contexts by `modified_at`. A `brain.learned` event goes out on the `brain` topic: (a) when a FounderOS ingest reaches `indexed`; (b) when the 60 s OE refresh finds contexts it hasn't seen before. At most 20 items per event | `TestLearnedMergesIngestsAndEngine`, `TestLearnedEventOnIndexed`, `TestLearnedEventOnRefreshDiff`, `TestLearnedEventCap20`, `TestLearnedFailedKeepsRealError` | P2 | |
| W06-21 | Coverage: `GET /brain/coverage`. Per department: mapped node and mapping source, files total, files changed in 7 days, agents, skills, and the top 5 OE folders its skills read over 30 days (M08's `fos_skill_runs.read_nodes`, plus frontmatter `reads`). A failed read is `null`, never 0 | `TestCoverageShape`, `TestCoverageUnmapped`, `TestCoverageNullOnFailedRead` | P2 | |
| W06-22 | Engine identity on `/brain/state`, as additive fields: `engine.kind` (`fake`, `dev`, `bundled` or `external`), `engine.version`, and `probe.latency_ms_p50` over the last 20 probes with `probe.last_at` | `TestStateReportsEngineKind` (fake, dev URL, bundled flag, external URL); `TestProbeLatencyWindow20` | P2 | |

### 4.3 The page

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-23 | **One route.** `/brain` is the page. `/brain/tree` redirects to `/brain`. `/brain/files` and `/brain/ask` render `/brain` scrolled to that section, with focus on its heading. Tabs removed | Playwright `brain-page.spec.ts`: each deep link lands with its section heading within the top 120 px of the viewport; `route-smoke` updated; back and forward keep the scroll position | P2 | W06-12 |
| W06-24 | **The stage, parity screen `brain`.** It is the first region of the page and spans the full width of the shell's main region, with nothing beside it. Height `clamp(560px, 100dvh − shell top bar, 1040px)`. The graph is centred. At rest only four things sit over it: the core orb, department labels, the ask pill (bottom centre) and the OE chip (bottom left) | Layout test `web/tests/e2e/layout/brain.spec.ts` at 1440×900 and 1280×800 checks the stage box and asserts no sibling to its left or right. A clutter probe samples `document.elementsFromPoint` on a 9×9 grid over the stage at rest and finds only the canvas, the orb, labels, the pill and the chip. Screenshot pair `research/v2/parity/brain--gladOS.png` and `brain--founderos.png` | P2 | W16 harness |
| W06-25 | **The clutter rule.** At rest: no file edges (`reads` appear only on hover and focus); at most 40 DOM labels; only department labels always on; agent labels only in focus; files never labelled (a glass hover chip instead); no panel over the stage except the detail card (W06-29) | `brain-clutter.gl.spec.ts` at rest on `brain-530`: `__kgStats.edgesByKind.reads` is 0; label count ≤ 40; at the `brain-1000` dive, labels are still ≤ 40 | P2 | |
| W06-26 | **The core orb.** A DOM glass orb over the WebGL constellation, 0.40R across, with frost, rim light and a nucleus in `--kg-accent`. Under it, the caption: workspace name (display font, uppercase, 13 px, tracked 0.22em) and a count line (11 px, muted, "5,887 files · live") with `CountUp` on first arrival. The OE states follow M07 §3.5 inside the orb: `down` shows the real error and Retry; `none` shows Not set up and a Set up link via `setupHrefFor`. The org rings always draw | Playwright `brain-states.spec.ts`: one test per OE state (live, keyword only, snapshot, down, none), checking copy, badge and link; the honesty runner covers `/brain` | P2 | L-W06-1 (`orb`) |
| W06-27 | **The visual spec** (§6.2): grounds, glyphs, edges and colour, from tokens only. A 16-entry palette uniform is read through `observeTokens` | vitest `scene-palette.test.ts`: every palette entry traces to a token, and the no-raw-colour lint covers GLSL source strings. `brain-visual.gl.spec.ts`: deterministic pixel snapshots at `kgTime` 0, 2,000 and 4,000 on the white, grey, black and dots grounds; glyph-to-ground contrast ≥ 3:1 (M07-U05's check) | P2 | L-W06-2 |
| W06-28 | **No pan, no zoom.** The canvas registers no wheel listener: wheel and trackpad scroll the page. Ctrl+wheel (pinch) and dragging the canvas leave the graph unchanged | `brain-scroll.gl.spec.ts`: a 600 px wheel over the stage moves `scrollY` by ≥ 540 px; after ctrl+wheel and a 200 px drag, the position hash from `__kgStats` is unchanged | P2 | |
| W06-29 | **Interaction**, to the table in §6.3 | Playwright `brain-interact.spec.ts`, one test per row of §6.3 | P2 | |
| W06-30 | **Keyboard and screen readers.** The canvas is one tab stop; M07 §3.2.12's key model; the canvas has `role="img"` with a one-line summary; `sr-table.tsx` lists every drawn node and follows focus | `brain-interact.spec.ts` (keys); axe on `/brain` with 0 serious or critical | P2 | |
| W06-31 | **The graph drives the page.** With a department focused, Recently learned, Files and Coverage filter to it under a removable chip ("Sales ×"). Removing the chip or pressing Esc on the graph clears it | `brain-page.spec.ts`: focus Sales, and Files lists only its mapped subtree; removing the chip restores all | P2 | W06-17 |
| W06-32 | **The ask pill and the Ask section.** The pill is the kit's `ask`, 480 px wide, centred 24 px above the stage bottom, with typed placeholders from the focused department. Submitting scrolls to Ask and streams there through M07's pipeline, unchanged | `brain-ask.spec.ts` updated: submitting from the pill brings the Ask section into view, and the stream order is retrieval, sources, token, citations, done. The no-model-key state shows Not set up with a Set up link to `/connections#llm` | P2 | |
| W06-33 | **The sections below**, in this fixed order: Ask, Recently learned, Files, Coverage, Engine health (§7). Each is a glass face that arrives with `glass-arrive` and Stagger when it comes into view. They keep their layout when empty or not set up (§3.3) | Layout test: section order and widths. The honesty runner's "layout kept" assertion with OE `none` and with an empty brain. `brain-files.spec.ts` (M07-U07) passes inside the section | P2 | |
| W06-34 | **Scroll exit and the docked pill.** As the stage goes from fully visible to 50% out, the graph layer scales 1 to 0.9, moves up 8% and fades 1 to 0.55, by `animation-timeline: view()` (compositor only; a static fallback where it's unsupported). Fully off screen, the render loop stops. A 40 px sticky row then shows a glass pill ("Brain · Live · 5,887 files"); clicking it scrolls to the top | `brain-scroll.gl.spec.ts`: with the stage off screen, `__kgStats.frames` is unchanged over 2 s; the pill is visible; clicking it gives `scrollY` 0 | P2 | |
| W06-35 | **Engine health section:** state, engine kind and version, keyword-only, probe latency (a tick strip of the last 20), last probe, signals, contexts, entities, edges, memories, claims awaiting review. Each failed read shows "Not reported" | `brain-health.spec.ts`; `TestStatsNullOnFailure` (M07) still passes | P2 | W06-22 |
| W06-36 | **Phone hook for W14.** Below 600 px the stage is full width, the graph is a circle of 0.94·w, the canopy file band is hidden, labels are 11 px without sub-lines, and tapping a seat focuses it. W14 owns the rest of the phone layout | Layout test at 390×844 and 430×932 | P2 | |
| W06-37 | **Screen context for the chat dock** (SPEC §7.5) on the one page: `selected_ids` is the selected node, else the focused department. The summary covers the OE state, counts, the focused department's agents, skills and files, the section in view and the open card | `brain-context.spec.ts` | P2 | |
| W06-38 | **Remove the 2.0 tree.** Delete `modules/brain/tree/{canvas,directory,satellites,node-card,controller}.tsx` and the filter row. No `d3-force` in the Brain chunk. `scripts/fos/no-gbrain` still passes | vitest `brain-chunk.test.ts`: the lazy Brain graph chunk is ≤ 60 KB gzip and imports no `d3-force`; `no-gbrain` passes | P2 | W06-24 to W06-34 |

### 4.4 Motion

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-39 | **Entrance** (first visit per session), §6.4 table | `brain-motion.gl.spec.ts` steps `kgTime` through the marks in §6.4 and checks instance alpha and scale against the table within 0.02. Everything settles by 1,500 ms. A repeat visit is a 300 ms crossfade | P2 | |
| W06-40 | **Idle**, §6.4 | vitest `idle-motion.test.ts` (the shader maths mirrored in TS): displacement ≤ 1.2 px over 60 s for every node; particles ≤ 24 at N = 16. `brain-visual.gl.spec.ts`: frames 500 ms apart while idle score PSNR ≥ 45 dB, so idle reads as calm | P2 | |
| W06-41 | **Live-update pulses**, §6.4 | `brain-motion.gl.spec.ts`: 15 `brain.learned` events produce at most 3 concurrent sparks, the count line ends 15 higher, and there are 0 long tasks | P2 | W06-20 |
| W06-42 | **Hover, focus, core open, detail card and scroll** timings, §6.4 | `brain-motion.gl.spec.ts` samples each transition at its listed marks | P2 | |
| W06-43 | **Reduced motion**, §6.5, following `data-motion` first and then the OS | `brain-reduced.gl.spec.ts`, with `data-motion="reduced"` and again with `prefers-reduced-motion` emulated: 0 rAF callbacks after settle, an instant hover, a 2 s static highlight ring instead of a pulse, and the scroll exit off | P2 | |
| W06-44 | **Pausing.** The loop runs only while the stage is visible, the document is visible and motion is allowed, or while a transition runs. Otherwise it draws one final frame and stops | `brain-scroll.gl.spec.ts`: with a hidden document (`visibilitychange`), `__kgStats.frames` is constant over 2 s | P2 | |
| W06-45 | **Visual review set for Brody.** 10 frames over 5 s at 1440 px for each of entrance, idle, focus and core open, through `kgTime` | Artifacts in `research/v2/parity/brain/` and a `BUILD-LOG.md` row | P2 | |

### 4.5 Perf on the page, and the packaged app

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-46 | **Page perf**: the full §8 budget on the real `/brain` page with mocks returning `brain-230`, `brain-530` and `brain-1000`, plus the 4× CPU throttle pass. It runs in every gate from P2 (master §7 step 8) | `brain-perf.gl.spec.ts` green; `test-results/brain-perf.json`; `BUILD-LOG.md` row | P2 | W06-12 |
| W06-47 | **GPU in the packaged app.** In Electron (`test:packaged`, `FOS_HIDE_WINDOW=1`), the Brain uses WebGL2 on a hardware renderer and draws a frozen frame (`kgTime`). No fps is measured there, because hidden windows throttle rAF | `desktop/tests/electron/packaged/brain-gpu.spec.ts` | P2 | W02 packaged build |

### 4.6 OptimalEngine working, in the dev stack and the packaged app

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-48 | **Diagnose first.** On `make fos-app` and in the packaged app, record search, files, text ingest, file ingest, URL ingest and ask as pass or fail with the real error, before fixing anything. Also record `FOS_FAKES`, `engine.kind` and whether an embedder is present | `BUILD-LOG.md` rows, one per function and environment | P2 | W02 `make fos-app` |
| W06-49 | **Live check script** `scripts/fos/oe-live-check.mjs`: health; ingest a text note with a unique marker; see `indexed`; search finds the marker within 10 s; Files lists it under its node; read returns its content; then ask. With a model key and `FOS_LIVE_SPEND_OK=1`, the answer cites the note. Otherwise Ask returns 503 `not_configured` with its Set up link. It never spends unless spend is allowed (run rule 3) | Its output against the dev stack, recorded in `BUILD-LOG.md` | P2 | local OE; Ask: `ANTHROPIC_API_KEY` and spend allowed |
| W06-50 | **Dev stack.** The engine always runs with auth on (2.0). New: when Ollama answers on `127.0.0.1:11434` with an embedding model, `dev.sh` sets `OPTIMAL_OLLAMA_URL`; otherwise the Brain says Keyword search, honestly. `oe` is never in the default `FOS_FAKES` | `scripts/fos/dev-verify` prints the engine kind, the version and the embedder state; `TestKeywordOnlyBadge` (M07) passes; `dev-sh.test.sh` asserts the default fakes exclude `oe` | P2 | |
| W06-51 | **The packaged app against the local stack** (research 04 §3.4, phase 2): sign in, open `/brain`, state `live`, ingest a text note, see it in Recently learned within 10 s, and find it by search | `desktop/tests/electron/packaged/brain-oe.spec.ts` | P2 | W02 D9 (same-origin sign-in) |
| W06-52 | **The packaged app's bundled engine** (`FOUNDEROS_ENABLE_LOCAL_BACKEND=1`). The per-install key is handed only to the local Go server, Go's OE client reaches the bundled engine, and the state is `live`. Bundled Postgres (research 04 §3.2) is not W06's; if it isn't there, this item goes to `BLOCKERS.md` with that reason | `brain-oe-bundled.spec.ts` in `test:packaged`, or the `BLOCKERS.md` row | P2 | W02; bundled Postgres |

### 4.7 Contract, roles and tenancy

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W06-53 | The openapi fragments in §10, then `scripts/fos/api-bundle.mjs`, then `npm run api:gen` | `TestW06Shapes`; gate step 2 with no drift | P2 | |
| W06-54 | Roles and tenancy. Every new route is in the tenancy suite and on W01's route-firewall allow-list. Mapping writes are owner only; every other new route is member read | `TestW06RoleMatrix`; the tenancy suite (a member of workspace A never sees B's mapping, learned items or coverage); the route-firewall diff test | P2 | W01 |

**Count:** 54 items, W06-01 to W06-54. W06-01 to W06-12 are the spike and its gate.

---

## 5. UI regions and kit items

FounderOS Glass at v1.0.0 (`8428a19`). The canvas is FounderOS engine code (run rule 5), drawing only with kit tokens and motion curves.

| Region | Contents | Kit items |
|---|---|---|
| Stage canvas | The WebGL field: constellation, seats' rings, agents, skills, files, edges, particles | none (the engine) |
| Seats | DOM, 44 px, for the lead agent's avatar. Until W05's avatars land (P5), a monogram, so nothing is faked (D4) | `avatar` |
| Core orb | Glass orb, nucleus, caption, count line, OE state copy, Retry or Set up | **L-W06-1 `orb`**; `count-up`, `typography`, `button`, `error-line` |
| Department labels | Name and a 3-word sub-line (the tagline's first 3 words, else "4 agents · 112 files") | `typography` styles |
| Hover chip | Name and kind beside the pointer | `hover-card` (anchored to a virtual rect, as Blueprint 2.0 does) |
| Ask pill | Bottom centre | `ask` |
| OE chip | Bottom left | `badge`, `blob` |
| Detail card | Agent, skill or file card docked at the stage's right edge, 360 px wide, inset 16 px. Below 1,000 px of stage width it becomes a bottom sheet | `card`, `item`, `badge`, `button`, `sheet` |
| Focus filter chip | "Sales ×" above the sections | `chip` (with `onRemove`) |
| Docked pill | The sticky 40 px row once the stage has left | `chip`, `blob`, `button` |
| Ask section | M07's Ask: composer and type-ahead, retrieval trace, answer, sources, history | `ask`, `command`, `chain-of-thought`, `message`, `inline-citation`, `sources`, `sheet`, `item`, `badge` |
| Recently learned | Items: title, department, source (FounderOS or engine), state, when; Show more | `item`, `badge`, `scroll-area`, `button`, `empty` |
| Files | M07's Files: node tree, files, what's indexed, Add, ingest log, preview | `file-tree`, `stat`, `dot-number`, `attachment`, `dialog`, `field`, `input`, `textarea`, `button`, `data-table`, `progress`, `sheet`, `code-block` |
| Coverage | One row per department: mapped node (owner edits), files, changed in 7 days, agents, skills, reads | `data-table`, `combobox`, `badge`, `bar` |
| Engine health | State, engine kind, version, keyword-only, latency strip, counts, claims | `stat`, `dot-number`, `tick-strip`, `badge`, `blob`, `item` |
| Section faces | Arrival on in-view | `card`, `stagger`, `in-view`, `glow` |
| Screen-reader table | Every drawn node | `table` (visually hidden) |

**Library requests** (logged in `BLOCKERS.md` until they land; they block only the items named):
- **L-W06-1 `orb`.** A round thick-glass face with:
  - rim light and frost that honour `--gl-frost` (animatable: the core open thins it from 3 px to 1 px)
  - a size set by a CSS variable that can transition
  - a `breathe` prop driven by kit keyframes
  - a centred nucleus slot and a caption slot below

  `card` is rectangular and can't hold the rim light on a circle. Blocks W06-26.
- **L-W06-2 `--chart-7` and `--chart-8`.** The kit has 6 chart tokens. Up to 8 departments need 8 distinct tints that pass the 3:1 contrast check on all four grounds. Until they land, tints repeat after 6 and the repeat is logged. Blocks W06-27's 8-department snapshot only.

**Blurred layers.** At most 12, as the library's T9 sets: the orb, pill, chip, detail card, hover chip, docked pill and the section faces in view. `brain-clutter.gl.spec.ts` counts the computed `backdrop-filter` layers with everything open.

---

## 6. Design

### 6.1 Geometry (`brain-radial.ts`)

Everything is relative to `R = 0.42 · min(stageW, stageH)`, centred in the stage.
- Research 03 proposed 0.46. At the 560 px minimum stage height, 0.46 pushes the label orbit off the stage. 0.42 keeps 8 px or more to spare, and W06-13 tests it.
- Phones use `R = 0.40 · w`.

**Seats** are evenly spaced (Brody's "perfect circle at rest" from Bennett's work), with the first at −π/2. Each department's fan uses 84% of its wedge (M07's `SECTOR_FILL`). Busy departments page through their content; they never get a bigger wedge.

| Ring | Radius | Node | Source | Glyph at rest |
|---|---|---|---|---|
| 0 | 0 to 0.20R | core | OE workspace, stats and graph. The constellation is the OE topology folders, each a cluster of dots sized by its context count, plus the core-placed files: at most 96 dots at rest | DOM orb 0.40R across, over the WebGL constellation |
| 0.5 | 0.62 · ring 1 | support agents (no department, such as Conductor) | graph payload | 6 px discs on a faint inner orbit |
| 1 | 0.34R | department seats | FounderOS departments, by `position` | 44 px DOM seat, 1.5 px ring in the department tint |
| 2 | 0.50R | agents, at most 6 then "+N" | `member_of` | 8 px solid disc, glow 22% |
| 3 | 0.64R | skills, at most 4 per agent. A shared skill sits once, at its primary owner | `uses_skill` (M08 contributor) | 5 px hollow ring, glow 10%. Drafts are dashed at 0.7 ink |
| 4 | 0.76R to 0.90R, the canopy band | files, at most 24 per department (D18) | OE contexts in the mapped node's subtree (D17), most-linked first | dots of radius `min(4.5, 1.6 + 0.6·log2(degree + 1))` px. Glow is 0, or 18% when modified within 7 days |
| labels | 1.04R | department name and sub-line | | DOM |

**Edges at rest:**
- trunks, core to seat: the department tint at 0.35
- limbs, seat to agent: curved (bow 0.12), at 0.18
- twigs, agent to skill: 0.12
- no file edges

**The node budget at rest** is about 8 × (6 + 24 + 24) + 96 + support, which is about 530.

### 6.2 Visual spec

**Ground**
- The page's `--g-bg`.
- Behind the stage, two static CSS layers, with no per-frame cost:
  - a radial glow at the centre: `--kg-accent` at 10%, transparent by 55%
  - one wash per seat: a 0.9R radial gradient at the seat's angle, in the department tint at 7%, `mix-blend-mode: screen` on dark grounds and `multiply` on light ones
- No stars, no grid.

**Glyphs.** Every node is an instanced quad with a signed-distance disc or ring.
- **Agents** are solid and glowing.
- **Skills** are hollow rings, meaning capability.
- **Files** are tiny, quiet dots that brighten with recency.

There is no post-processing pass in v1. An optional quarter-resolution bloom pass sits behind `?kgBloom=1` for review only.

**Core orb**
- The only always-on glass on the stage.
- The nucleus in `--kg-accent`: 10 px, glowing 14 px at 60% and 34 px at 25%.

**Colour.** Tokens only: `--kg-*`, plus `--kg-dept-1` to `--kg-dept-8`, which map to the department's `colour_token` when set and to `--chart-*` otherwise.

### 6.3 Interaction

| Input | Result |
|---|---|
| Hover a node (40 ms intent delay) | Its chain lights: core, seat, agent, skill and file. Everything else dims to 0.25. The `reads` edges of a hovered skill or file appear. A glass chip shows the name and kind |
| Click a seat, or ← and → | Focus: the wheel turns, the fan unfolds, the sections filter |
| Click the core | Opens the brain (the dive, at most 1,000 pages) |
| Click an agent, skill or file | The detail card docks at the stage's right edge, the only panel that ever covers the stage. A file's card has Open (preview sheet) and "Ask about this" |
| Click "+N" or "All 412 in Files" | Scrolls to Files, filtered to that department |
| Esc | Closes, in order: card, then focus, then the open core, then home (M07's ladder) |
| Wheel, trackpad, drag, pinch | Page scroll only. No pan, no zoom |
| Tab, arrows, Enter | M07 §3.2.12's key model |

### 6.4 Motion choreography

Every duration and curve is a kit token unless it is a new `--kg-*` token, which lives in `fos.css`.

| Moment | Choreography | Duration and curve |
|---|---|---|
| **Entrance** (first visit per session; t0 is the first frame) | t0: the orb materialises (scale 0.92 to 1, rim and glow up) | `--dur-arrive` 420 ms, `--ease-enter` |
| | +80 ms: trunks draw outward from the core | `--dur-draw` 600 ms, `--ease` |
| | +160 ms: seats pop in clockwise | `--stagger-tight` 40 ms, capped at `--stagger-cap` 300 ms; `--dur-arrive` 420 ms; `--ease-spring` |
| | +360 ms: agents. Per-instance delay `ring · 120 ms + hash · 80 ms` | 420 ms, `--ease-spring` |
| | +520 ms: skills, the same way | 420 ms, `--ease-spring` |
| | +680 ms: files fade and scale from 0.6 | 320 ms, `--ease-enter` |
| | +1,200 ms: particles start | |
| | Settled | by 1,500 ms |
| Repeat visit | The whole stage crossfades | 300 ms, `--ease` |
| **Idle** | Every node drifts in the vertex shader: 0.8 px for agents, 1.0 px for skills, 1.2 px for files. The period is 7 to 13 s, with the phase from the id hash | constant |
| (idle) core | The constellation turns once per 150 s (M07's value). The orb breathes over 8 s (scale 1 to 1.02, with `gl-breathe` brightness). The nucleus pulses every 3.2 s | |
| (idle) glow | Node glow breathes ±10% over 4 to 6 s, in 3 phase groups | |
| (idle) particles | 2 per trunk: out in the accent, in in ink, 3.5 to 4.5 px. Each crossing takes 3.0 to 4.8 s, linear, fading in over the first 10% and out over the last 15%, staggered by index. **At most 24.** Past 12 departments, only the 12 most recently active trunks carry them | |
| **Ingest pulse** (`brain.learned`) | A spark travels from the core to the file's department (to the constellation when unmapped). The file's dot pops (scale 1.8 to 1). The count line ticks with `CountUp`. At most 3 run at once, with up to 12 queued; past that, the queue collapses into the count tick | new `--kg-dur-pulse` 900 ms, `--ease-enter` |
| **Hover** | The node scales 1 to 1.35. The chain goes to 100% and the rest to 0.25. Chain edges go to 0.6, and one pulse travels from the root out to the node | scale: `--dur-lift` 180 ms, `--ease-spring`. Alpha: `--dur-colour` 150 ms. Pulse: 300 ms |
| **Focus** | The wheel turns the shortest way to 6 o'clock. The other fans fold toward their seats (scale 0.35, alpha 0.25). The focused fan lays out upright, with positions interpolated on the GPU and ring delays of 0, 60, 120 and 180 ms. Labels fade in after 450 ms | new `--kg-dur-turn` 720 ms, `--ease` |
| (focus) unfocus | The same in reverse | 600 ms, `--ease` |
| **Open the core** | The orb grows to 0.9R and its frost thins (`--gl-frost` 3 px to 1 px). The org layer dims to 0.06. Pages fly from the centre to their slots, delayed by distance (0 to 240 ms). Folder labels arrive at +400 ms | `--dur-page` 560 ms, `--ease-enter` |
| (open) close | | 420 ms, `--ease` |
| **Detail card** | Docks from the right edge | `--dur-arrive` 420 ms, `--ease-drawer` |
| (card) leaving tree | Crossfades | 240 ms (M07's `EXIT_FADE_MS`) |
| **Scroll exit** | Scale, translate and opacity tied to scroll (W06-34) | scroll-linked, no duration |

**What moves at idle.** Every node drifts, by at most 1.2 px. The motion you notice is only the core and at most 24 particles. Drift costs nothing, because it runs in the shader. It keeps the graph from looking static without making it busy.

### 6.5 Reduced motion

`useReducedMotionNow`: `data-motion` first, then the OS.
- **Entrance:** a 200 ms opacity crossfade of the stage. The canvas is a leaf, not a glass face, so it may fade.
- **Idle:** none. Time is frozen and the loop stops.
- **Transitions:** positions snap, with a 120 ms crossfade.
- **Hover:** instant.
- **Ingest pulse:** a static highlight ring for 2 s.
- **Scroll exit:** off.

---

## 7. Sections below the stage

All of them filter to the focused department (W06-31). All of them keep their layout when empty, or when OE is `none` or `down` (§3.3).

| # | Section | What it shows | Data |
|---|---|---|---|
| 1 | Ask | M07 §3.4, unchanged in behaviour | `/brain/asks`, `/brain/search` |
| 2 | Recently learned | The 20 newest items, then Show more (20 a page): title, department or "Unmapped", source (FounderOS or Engine), state (`sending`, `indexed`, or `failed` with the real error and Retry), when | `/brain/learned` |
| 3 | Files | M07 §3.3, filtered by the mapped subtree when focused | `/brain/nodes`, `/brain/nodes/:slug/files`, `/brain/ingest/*`, `/brain/ingests` |
| 4 | Coverage | W06-21's rows; the owner maps or remaps a department inline | `/brain/coverage`, `/brain/mapping` |
| 5 | Engine health | W06-35 | `/brain/state`, `/brain/stats` |

---

## 8. Performance budget

This is the budget W06 sets. It meets master §3.5 (60 fps at 230 and 1,000 nodes on a MacBook GPU, no long tasks, no React renders while idle) and research 03 §3.7.
- **Where it's measured:** in perf-gl on this Mac's Apple GPU, on a production build.
- **The CPU proxy:** a 4× throttle pass stands in for an older MacBook's CPU. The GPU can't be throttled, which is a limit of the proxy.
- **Sizes:** the 530 rest set must meet the 1,000 column.

| Measure | 230 nodes | 1,000 nodes |
|---|---|---|
| Frame time p95, vsync on (60 Hz), idle and during every transition | ≤ 16.7 ms | ≤ 16.7 ms |
| Dropped frames over 5 s idle at 60 Hz | ≤ 1% | ≤ 1% |
| Uncapped rAF rate, idle | ≥ 120 fps | ≥ 100 fps |
| Uncapped rAF rate during focus, core open, a hover sweep and scroll | ≥ 90 fps | ≥ 60 fps |
| Main-thread JS per frame, p95, idle | ≤ 1 ms | ≤ 2 ms |
| Main-thread JS per frame, p95, transition | ≤ 3 ms | ≤ 4 ms |
| GPU time per frame (timer query), 1440×900 at DPR 2 | ≤ 3 ms | ≤ 5 ms |
| Draw calls per frame | ≤ 5 | ≤ 5 |
| Long tasks and long animation frames > 50 ms during load, entrance, focus, open, hover sweep, scroll and resize | 0 | 0 |
| React commits during 5 s idle and during a 20-node hover sweep | 0 | 0 |
| Layout compute in Node | ≤ 3 ms | ≤ 8 ms |
| Longest main-thread layout span on the page (else it moves to the worker) | ≤ 5 ms | ≤ 5 ms |
| Payload received to first frame | ≤ 150 ms | ≤ 250 ms |
| Entrance settled after the first frame | ≤ 1,500 ms | ≤ 1,500 ms |
| JS heap growth over 60 s idle | ≤ 0.5 MB | ≤ 1 MB |
| Frames while off screen, hidden, or reduced-motion and settled | 0 | 0 |
| 4× CPU throttle: frame p95 at 60 Hz, idle and focus | ≤ 16.7 ms | ≤ 16.7 ms |
| 4× CPU throttle: long tasks > 50 ms | 0 | 0 |

**Bundle and API:**
- The lazy graph chunk (engine plus Brain layouts) is ≤ 60 KB gzip.
- `GET /graph?view=brain`: p95 ≤ 150 ms on a cache hit, ≤ 2 s cold with the fake OE, payload ≤ 120 KB gzip at 530 nodes.
- `view=brain_core`: p95 ≤ 250 ms on a hit, payload ≤ 250 KB gzip at 1,000 pages.

**The Canvas 2D fallback.** It runs in the bundled-Chromium `perf` project, where software rendering is acceptable, because 2D doesn't need the GPU. On `brain-530`:
- 0 frames at idle (it has no drift)
- a transition frame's main-thread time p95 ≤ 12 ms
- 0 long tasks

---

## 9. Data and migrations

**Range:** 240 to 244 is shared with W07. W06 uses 240 and reserves 241 and 242; W07 has 243 and 244. Every new `fos_*` table has RLS forced through `fos_apply_tenancy`, a `workspace_id`-led key, and a row in the tenancy suite's seed map.

`240_fos_brain_dept_map.sql`:

```sql
-- W06 (D17): the owner's department to OptimalEngine node mapping.
-- No row means "match by name, then by slug". A row with mode 'none' means
-- "never map this department".
CREATE TABLE IF NOT EXISTS fos_brain_dept_map (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    department_id  uuid NOT NULL REFERENCES fos_departments(id) ON DELETE CASCADE,
    mode           text NOT NULL CHECK (mode IN ('node', 'none')),
    oe_node_slug   text CHECK (oe_node_slug IS NULL OR length(oe_node_slug) BETWEEN 1 AND 200),
    set_by         text NOT NULL CHECK (length(set_by) BETWEEN 1 AND 128),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, department_id),
    CHECK ((mode = 'node') = (oe_node_slug IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_brain_dept_map_node
    ON fos_brain_dept_map (workspace_id, oe_node_slug) WHERE oe_node_slug IS NOT NULL;
SELECT fos_apply_tenancy('fos_brain_dept_map');
```

**No other new tables:**
- Recently learned merges `fos_brain_ingests` (M07) with engine contexts read through the cached source.
- The refresh diff that drives `brain.learned` keeps its last-seen set in process memory, beside the graph cache. After a restart, the first refresh sets the baseline and emits nothing.

**Env.** One new build-time variable, `VITE_FOS_TEST_HOOKS` (default off; only test builds set it). `OPTIMAL_OLLAMA_URL` is unchanged, and `dev.sh` now sets it when an embedder answers (W06-50). Both go into `.env.example` and `SETUP.md` in the item that reads them.

---

## 10. Contract fragments (`docs/founderos/openapi/brain.yaml`)

```yaml
/api/v1/fos/graph:            # view enum gains: brain, brain_core
  get:
    parameters:
      - { name: view, in: query, required: true, schema: { enum: [knowledge, skills, team, blueprint, brain, brain_core] } }
# GraphMeta additions for view=brain:
#   departments: [{ id, oe_node: string|null, mapping: owner|name|slug|none, files_total: int, files_shown: int }]
#   caps: { agents_per_department: 6, skills_per_agent: 4, files_per_department: 24 }
#   core: { pages_total: int, pages_in_core: int }
# GraphMeta additions for view=brain_core: { pages_total: int, pages_drawn: int }   # pages_drawn <= 1000
# Node.data additions on knowledge_page: { degree: int, modified_at: date-time, department_id: uuid|null, placement: canopy|core }

/api/v1/fos/brain/focus/{department_id}:
  get: # member, read
    200: { department_id, agents: Node[<=12], skills: Node[], files: Node[<=60], files_total: int, edges: Edge[] }
    404: unknown department

/api/v1/fos/brain/learned:
  get: # member, read; ?department_id=&cursor=&limit=20 (max 50)
    200: { items: [{ id, title, uri: string|null, department_id: uuid|null, source: founderos|engine,
                     ingest_id: uuid|null, status: sending|indexed|failed, error: string|null, learned_at }],
           next_cursor: string|null }

/api/v1/fos/brain/coverage:
  get: # member, read
    200: { items: [{ department_id, name, oe_node: string|null, mapping: owner|name|slug|none,
                     files_total: int|null, files_recent_7d: int|null, agents: int, skills: int,
                     reads: [{ oe_node, runs_30d: int }] }] }

/api/v1/fos/brain/mapping:
  get: # member, read
    200: { items: [{ department_id, mode: auto|node|none, oe_node: string|null, resolved: string|null, source: owner|name|slug|none }],
           nodes: [{ slug, name }] }
/api/v1/fos/brain/mapping/{department_id}:
  put:    # owner, write; Idempotency-Key
    body: { mode: node|none, oe_node?: string }
    200: mapping row; 400 unknown_node; 409 node_taken (names the department that holds it)
  delete: # owner, write: back to automatic matching
    204

/api/v1/fos/brain/state:   # additive fields
  engine: { kind: fake|dev|bundled|external, version: string|null }
  probe:  { latency_ms_p50: int|null, last_at: date-time|null }
```

**Event,** on topic `brain` in the §6.5 stream (documented in `platform.yaml`'s event list by the coordinator, from this fragment):

```yaml
brain.learned: { items: [{ id: "kp:<context id>", department_id: uuid|null, title }],   # at most 20
                 total_new: int }
```

**Web query keys:**
- `['graph', 'brain']`, `['graph', 'brain_core']`, `['brain', 'focus', id]`, `['brain', 'learned', dept]`, `['brain', 'coverage']`, `['brain', 'mapping']`.
- The `brain` topic invalidates all of them.
- `brain.learned` also feeds the pulse queue directly, with no refetch needed to animate.

---

## 11. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **The orb's `backdrop-filter` over a canvas that changes every frame** | The compositor re-blurs under the orb every idle frame. The GPU timer query doesn't see that cost | The 60 Hz frame-time and dropped-frame rows catch it. If they fail, the engine draws a pre-blurred copy of the constellation under the orb, and the orb drops `backdrop-filter` (the frost still reads, from the texture) |
| **The perf gate fails at 1,000 nodes** | Page work can't start | The spike is first by design (W06-12). Fallback levers, in order: drop the per-node glow breathe; draw edges at half resolution; cap the dive at 800 pages and log the change for Brody. The budget is never loosened without his word |
| **Headless Chrome is missing, or changes GPU behaviour** | The perf numbers become meaningless | W06-01 fails rather than skips, and its negative test proves the SwiftShader guard works. The Chrome version is logged |
| **Electron's hidden windows throttle rAF** | Packaged perf can't be measured hidden | W06-47 checks only the renderer and a frozen frame. Perf numbers come from perf-gl |
| **Scroll-driven animations aren't in Safari** | No parallax exit on Safari | A static fallback. Chromium and Electron, the targets, support it |
| **OE has no push stream for out-of-band ingests** | The pulse arrives up to 60 s late for those | The refresh diff (W06-20). FounderOS's own ingests publish at once |
| **`oe` faked in someone's `.env`** | The Brain looks "not working" while on fakes | Engine health names the engine kind (W06-22), and W06-48 records it before any fix |
| **Bundled Postgres isn't owned by any workstream** | W06-52 may not be able to pass | Logged in `BLOCKERS.md` with that reason. W06-51 covers the packaged app against the local stack meanwhile |
| **Parallel edits to shared files** | Merge conflicts in P2 and P3 | §2's declared touches are small and named. W07 starts after the P2 tag |

---

## 12. Open questions, mapped to master §11

| Question | Master | The default this spec builds on |
|---|---|---|
| Is skilltreeos.ai the reference site? | D16 | Yes. Its Map is the composition reference, described and never copied |
| How do departments map to OptimalEngine folders? | D17 | By name, then slug, with an owner override. The editor is mounted in Settings → Workspace, as D17 says, and also inline in Coverage, so the owner can fix a mapping where the problem shows |
| Files around the outside of the graph, or only inside the core? | D18 | Around the outside, up to 24 per department; the rest inside the core |
| What do seats show before W05's avatars land in P5? | D4 | A monogram in the department tint. It swaps to the lead agent's animated avatar when W05 ships |
| Do out-of-band ingests (connectors, other clients) need OE to push events? | new, for the coordinator to number | No. The 60 s refresh diff covers them. A push stream would be an upstream OE change, and none is planned |
| The stage radius: research said 0.46R, this spec uses 0.42R | none (a spec choice) | 0.42R, so labels fit at the 560 px minimum height (§6.1). Logged here so Brody can see the change from the research |
