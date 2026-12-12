# 03. Brain graph redesign (SkillTree study) and Canopy

Research for the next spec, covering `spec/NEXT-SPEC-NOTES.md` §6 (Brain), §7 (Skills) and §13 (Canopy). Done 2026-11-23.
Tags: **[V]** verified (read in code, measured, or seen in a capture), **[I]** inferred.
Method: public pages and app bundles fetched with curl; captures taken with headless Playwright 1.65.1 from `web/node_modules` (headless Chrome, never a visible window); Canopy read with `gh` and a shallow clone in a scratch folder, nothing executed.

## 0. The answers

1. **The reference site is `skilltreeos.ai`, not `.io`.** `skilltreeos.io` does not resolve (NXDOMAIN on 2026-11-23). `skilltreeos.ai` is "SkillTree by Altari", an AI-workforce SaaS. `skilltreeos.com` is a Squarespace "Coming Soon" page. [V]
2. **What Brody described is SkillTree's Map, not its Brain view.** The Map is a radial wheel with the "Company Brain" constellation in the centre and eight department trees around it. It matches "centralised context in the middle, trees around it". SkillTree's actual Brain view is a pannable deck.gl hairball with a file panel, which is the opposite of "no clutter, no panning". Copy the Map's composition and restraint. Don't copy the Brain view. [V]
3. **FounderOS already has the right concept.** M07's wheel (core in the middle, department sectors, focus turns the wheel, click the core to dive) is the same idea as SkillTree's Map. The redesign changes four things and keeps the interaction model:
   - the stage: one full-bleed graph, no side panels, the rest of the page below it on scroll
   - the visual language: haze, washes, glow, restraint
   - the renderer: WebGL2 for the field, the DOM for glass and labels
   - the choreography
4. **Rendering: WebGL2 for the node, edge and particle field, plus a thin DOM overlay for the core orb, labels and cards.** Idle motion runs in the vertex shader from one time uniform, so an idle frame costs about 6 uniform writes and 5 draw calls whether there are 230 nodes or 1,000.
   - SVG is ruled out at this size: M07 itself caps the dense layer at 400 elements.
   - Canvas 2D is the fallback.
   - deck.gl works, as SkillTree proves, but it is heavy and built for pan and zoom.
5. **Perf tests need real GPU headless Chrome.** Playwright's bundled headless shell renders WebGL with SwiftShader, which is software. `channel: 'chrome'` in headless mode gets the Metal GPU ("ANGLE Metal Renderer: Apple M4 Pro") with timer queries. The current `perf` project uses the bundled browser, so WebGL numbers from it would be meaningless. [V measured]
6. **Canopy** (`Miosa-osa/canopy`):
   - What it is: an Apache-2.0 desktop workspace for terminal sessions, agent runtimes (Claude Code, Codex, Gemini) and git worktrees. Elixir/Phoenix backend, SvelteKit SPA, Tauri shell, Postgres with pgvector. Roberto Luna's, in the same MIOSA org as BusinessOS and OptimalEngine.
   - Auth: **none.** The HTTP API and the terminal WebSocket accept every caller and rely on binding to loopback. The SPA hardcodes `http://localhost:9190`.
   - Recommendation: run it as a loopback sidecar and reach it only through an authenticated FounderOS Go reverse proxy. Serve its SPA build under `/canopy` with a small patch that makes the API base configurable. Add a shared-secret plug upstream as defence in depth. When hosted, run one instance per workspace, never shared, because it has no tenancy.

---

# Part 1. SkillTree (skilltreeos.ai), studied

## 1.1 What was captured

| File in `captures/skilltree/` | What it is |
|---|---|
| `map-01-t0.0s.jpg` … `map-10-t4.5s.jpg` | **The frame sequence:** 10 frames over 5 s (every 0.5 s) at 1440 px wide, from their tour recording of the Map. Idle wheel to 1.5 s, hover, click Sales, the fan unfolds. |
| `brain-01-t0.5s.jpg` … `brain-10-t5.0s.jpg` | 10 frames over 5 s of the tour's Brain recording: from the Map into the Company Brain view |
| `brain-late-01-t9.5s.jpg`, `brain-late-10-t14.0s.jpg` | The Brain view later in the clip (source chips, file tree open) |
| `sheet-map-10f.jpg`, `sheet-brain-10f.jpg` | The same sequences as contact sheets, taken live on the tour page with real playback |
| `map-core-detail.jpg` | Native-resolution crop of the wheel and its core |
| `home-hero-1440.jpg`, `tour-hero-1440.jpg`, `home-full-720w.jpg`, `usecases-tree-card.jpg` | The marketing pages at 1440 px; the full home page downscaled |

Limits on the evidence:
- The app sits behind sign-in, and no account was created. The live graph was studied through their own published recordings, played and seeked in headless Chrome, and through the app's public JS and CSS bundles.
- The recordings are 30 fps H.264 at 1600×900, so sub-frame motion detail is lost. [V]
- These are reference captures of a proprietary product, for internal research only (§1.9).

![SkillTree Map at rest](captures/skilltree/map-02-t0.5s.jpg)
![SkillTree Map, Sales fan unfolded](captures/skilltree/map-08-t3.5s.jpg)
![SkillTree Company Brain view](captures/skilltree/brain-late-10-t14.0s.jpg)

## 1.2 Two graphs, two technologies

| | **Map ("Skill Tree")** | **Company Brain** |
|---|---|---|
| Purpose | the company: departments, teams, jobs; the brain as the core | the knowledge graph: people, companies, notes, emails, calls |
| Layout | deterministic radial wheel, computed client-side | precomputed positions (`x`, `y` per node, "Build Map / Update Map" rebuilds server-side) [I from UI strings] |
| Renderer | DOM, inline SVG and CSS: a "world" div with CSS `rotate: var(--wheel)`, `translate` and `scale`; particles as `<span>`s on CSS `offset-path` | **deck.gl 9 on luma.gl (WebGL2)**, `OrthographicView`; layers `brain-nodes` (ScatterplotLayer), `brain-edges` (LineLayer), `brain-labels` (TextLayer, SDF) |
| Navigation | fixed stage; click to focus a department; arrows step; wheel input steps the wheel [I] | free pan and zoom (min fit − 1.5, max 6), +/−/fit buttons |
| Chrome | two buttons top right (New Workflow, Edit Tree), Radial/Line toggle bottom right, ask bar bottom centre | breadcrumb, source chips, search, Update Map, a 270 px file-tree panel, a counts pill, zoom controls |

Sources: chunk names `BrainViews`, `TreeSkyBackground`, `homeCamera`, `webgl-device`; layer ids; class names `stree-*`. [V]
The app is React and Vite (`app.skilltreeos.ai`); the marketing site is static HTML with one vanilla-JS script. [V]

## 1.3 Map: layout geometry [V from `homeCamera` and the stylesheet unless tagged]

- **Seats.** N departments (8 in the demo) sit evenly round the circle. Seat i's angle is `(180° + i·360°/N) mod 360`, with 0° pointing up, so the first seat is at the bottom. They are not density-weighted.
- **Seat radius.** At least 310 world units. It grows until every department's fan fits its wedge: it uses `tan(π/N − margin)` against each leaf's distance from the fan's centre line. Department labels sit at seat radius + 380.
- **Scale to the screen.** The backdrop's default scale is `min(w′, h) / 1500`, where `w′ = w − 264` on windows at least 880 px wide. The 264 px is probably room for a side panel [I]. The camera frames focused views with its own fit.
- **Overview fan ("mini").**
  - Each seat grows an outward fan of at most 6 teams; a seventh slot means overflow.
  - The fan's angular span is 140°, minus 10° for every department past 5, with a floor of 80°.
  - Rings run from radius 146 to 314.
  - Each team is a chain of up to 3 leaves, at most 9 per department, with a small alternating angular jitter.
- **Focused fan.** 4 leaves per twig, at most 24 per page, with a pager. The first ring is at 410, with steps of 214. Faint concentric guide arcs sit behind it (capture). Hidden leaves leave a short "trail" of points at 0.45, 0.75 and 1.0 of a step past the last leaf. A large ghosted department title sits behind, and the neighbouring departments stay visible at the screen edges with ‹ › arrows.
- **Core.**
  - A 240 px button at the centre. A radial "haze" extends 110 px past it.
  - Inside is a 310 px spinning layer holding three SVG layers of the brain's clusters (coloured dots, strands to each cluster centre, bridges between clusters), a dashed rim at r = 136, and faint links from the centre.
  - An 11 px copper "nucleus" sits at the centre.
  - Caption: "COMPANY BRAIN / 5,887 documents mapped".
- **Spokes.** Dashed hairlines from r = 115 out to each seat (1.5 px, opacity 0.14, dash 2/6), with junction dots. Two faint dashed guide rings (opacity 0.07).
- **Backdrops (user-selectable).**
  - *Night:* a 2,600 px radial glow (core colour at 0%, glow colour at 14%, clear by 50%), one 1,000 px department-tinted wash at radius 430 along each seat's angle with a blend mode, and 120 static SVG stars.
  - *Chart:* a polar grid with rings every 120 units, rays every 15° and ticks every 5°.
  - *Nebula:* the brain's clusters as 36 px-blurred colour clouds, each `300 + √size·90` px across.

  The capture uses Night.

## 1.4 Map: node, edge and label styling [V]

| Element | Treatment |
|---|---|
| Department seat | 64 px circle, ground fill, 1.5 px ring in department colour at 80%, 6 px halo in department colour at 8%; a pixel-art agent sprite inside |
| Seat hover | scale 1.15, halo 7 px at 12% plus a 28 px glow at 42%; other seats dim to 0.3; spokes and core dim to 0.45 |
| Department label | display font, uppercase, 18 px, letter-spacing 0.24em; sub-line 12 px, 0.04em, muted ("targeting · outreach · sequencing") |
| Overview leaves | about 4 px white dots with hairline connectors; dots in the department colour near the seat (capture) |
| Jobs (fan) | 30 px circles with an icon, popping in; states `ready`, `needs_setup`, `needs_app` (outlined), `off` and `roadmap` (18% ink, faint) |
| Particles | per seat, one copper "out" particle (4.8 px, 6 px glow) and one ink "in" particle (3.4 px) |
| Core | three cluster layers; copper nucleus with 12 px and 30 px glows |

Colour comes from tokens such as `--tree-ink`, `--tree-copper`, `--tree-ground` and `--tree-glow-core`, with 15 palettes and light and dark modes.

## 1.5 Map: motion [V from keyframes, delays and camera code; measured where noted]

**Idle**

What moves:
- the core spins once per 170 s (linear) and breathes over 7 s (scale 1 to 1.035)
- the core's 3 layers glimmer (opacity 1 to 0.5 over 3.2 s, offset by −1.1 s and −2.2 s)
- the nucleus pulses every 2.6 s (opacity 0.7, scale 1.35)
- the 2 particles per seat travel along the spoke on `offset-path`, linear, fading in by 12% and out from 88%:
  - out: 2.6 to 4.0 s, delayed `i·0.43 s`
  - in: 3.5 to 4.4 s, delayed `i·0.61 + 1.3 s`

What doesn't: leaves, edges and labels are still. That is **about 2N + 5 animated elements, so 21 with 8 departments.**

Measured on their recording, frames 0.5 s apart while idle score PSNR ≈ 52 dB, so they are almost identical. The restraint is deliberate: idle motion lives only in the core and the spokes.

**Pausing.** Particles and core animations pause (`animation-play-state: paused`) while zoomed, while paused, or in fan mode.

**Entrance**
- Departments fade in over 0.9 s on `cubic-bezier(.2,.75,.25,1)`, staggered `0.12 s · i + 0.12 s`.
- The fan's timeline (seconds after open):
  - root 0
  - stem 0.15
  - hub 0.30
  - title 0.40
  - arcs `0.10 + 0.07·i`
  - branches `0.32 + 0.12·min(i, 7)`
  - jobs `0.50 + 0.12·min(i, 7)`
  - teams `0.55 + 0.07·i`
- Per element:
  - branches draw over 0.55 s (stroke-dashoffset)
  - hubs fade over 0.3 s
  - roots pop over 0.5 s on `cubic-bezier(.2,.9,.3,1.3)`, scaling from 0.3
  - jobs pop over 0.45 s on `cubic-bezier(.2,.9,.3,1.4)`

**Camera**
- The world transitions over 0.75 s on `cubic-bezier(.2,.7,.2,1)` across translate, the `--wheel` rotation and scale.
- A rAF follower smooths frame-rate-independently: `k = 1 − (1 − 0.11)^(dt / 16.67 ms)`.
- A wheel turn takes `min(800, 180 + 5·|Δ|)` ms.
- Wheel and trackpad deltas are normalised by `deltaMode` (×1, ×33.3, ×800) and accumulate to a ±50 threshold for one step. [I: reading of minified code]

**Stage swaps (Map to Brain).** They use the View Transitions API:
- the old stage leaves over 0.45 s on `cubic-bezier(.4,0,.2,1)`, going to opacity 0, 8 px blur and scale 0.78
- the new stage arrives over 0.55 s on `cubic-bezier(.2,.75,.25,1)` from the same values

**Reduced motion.**
- View transitions run in 0 s.
- Particles get `display: none`.
- Every tree animation and transition is off.

## 1.6 Density management [V]

**Map**
- At most 6 teams per department plus overflow.
- Leaf caps: 9 per department on the overview; 24 per page in the fan, with a pager.
- The fan's span shrinks as departments are added.
- At overview, only departments carry labels.

**Brain**

Caps and sizing:
- Draws the **1,500 "most linked" of 8,169** by default, with a Show All toggle.
- Node radius is `min(7, 1.8 + 0.7·log2(degree + 1))` px. It is multiplied by a density factor, `clamp(√(area · 0.6 · 4^Δzoom / n) / 26, 0.5, 1)`, so nodes shrink as more are drawn.

Labels:
- Budget: at most 160 labels, culled for collisions with a 64 px grid hash.
- Priority: focus, then selected, then neighbour, then hub.
- Hubs labelled: `36 · 4^Δzoom`.
- Type: 11.5 px, weight 500, with a 3 px outline in the background colour so labels read over edges.

Focus:
- Non-neighbours dim to alpha 38/255.
- Edges dim to 35%.
- Focus edges become 1.2 px.

The result reads as a grey hairball (see `brain-late-10`): density management without hierarchy.

## 1.7 Scroll [V unless tagged]

- **Marketing pages:** sections fade in once through IntersectionObserver, and videos load and play when in view. Nothing is scroll-linked.
- **The app:** the Map is a full-viewport stage with no page scroll, and wheel input steps the wheel [I]. In the Brain view, the wheel zooms and dragging pans (deck.gl's controller).

FounderOS has to diverge here, because Brody wants scroll to reveal the page below.

## 1.8 What to take and what to leave

**Take (as ideas, in our own implementation):**
- the core as a living constellation of the knowledge itself
- even seats round a circle, with a label orbit outside
- fans that shrink as departments are added
- a hard leaf cap with paging instead of drawing everything
- **idle motion only in the core and on the spokes**
- stage swaps through scale and blur, not slides
- an entrance choreographed by ring
- a pause whenever the user is reading (zoomed, focused)

**Leave:**
- the Brain view's pan and zoom hairball and its side panel
- the pixel-art sprites (theirs, and not our look)
- the dashed "chart" aesthetic, which reads as blueprint, not glass
- stars, which read as space, not glass
- CSS offset-path particles: fine at 16, but they would not survive 1,000 nodes

## 1.9 Licence: what must not be reused [V]

- The site footer reads "© 2026 Altari. All rights reserved."
- SkillTree's Terms (effective 20 Nov 2026, Altari AI LLC):
  - §12: the Service's "software, design … belong to Altari".
  - §8 (acceptable use): users may not "copy its design or code".
- No code, CSS, constants verbatim, SVG art, agent sprites, product names ("Skill Tree", "Company Brain" as labels) or captures go into FounderOS. The captures here are internal research only.
- The numbers quoted above describe how it works. The proposal below uses its own values.
- deck.gl and luma.gl (vis.gl) are MIT, so using those libraries is fine.

---

# Part 2. The current FounderOS Brain and graph engine

## 2.1 What is there [V]

**Page.** `BrainPage` (`web/src/modules/brain/layout.tsx`) has a header with the OE state badge and three route tabs: Tree, Files, Ask.

**The Tree screen** (`modules/brain/tree/screen.tsx`) carries, around the canvas:
- filter chips
- a card column (300 px, widening to 420)
- a directory aside (18 rem, or a rail)
- floating "satellites"
- a sticky node card
- a vault search panel
- a full-screen mode with a switcher and arrows

That is the clutter §6 objects to.

**Engine** (`web/src/graph/`):
- **SVG plus `d3-force` plus React.** One simulation per payload, never rebuilt on focus. Layouts are glide targets.
- Painting is coalesced with `rafThrottle`, writing attributes on the elements React rendered.
- One camera rAF eases the `viewBox` (`CAM_EASE 0.075`, `CAM_HOME 0.3`).
- The constellation is memoised; hover and selection draw in an overlay layer.

**Geometry** (`graph/layout/knowledge.ts`, Bennett's numbers, research/04):
- `VIEW 880×600`
- rings at `[0, 105, 152, 200, 248]/600` of `min(W, H)`
- `R_CORE 52`
- density-weighted sectors with `SECTOR_FILL 0.84`
- the focused tree in bands `[0.86, 0.76, 0.50, 0.28, 0.09]`
- `MIN_BAND_GAP 48`
- branches within 45° of vertical
- `DISTIL_MAX_PAGES 120`
- `ROTATION_S 150`
- `EXIT_FADE_MS 240`
- `DRAW_IN_MS 1100`

Pure functions, unit-tested.

**Node kinds** (`graph/types.ts`): core, department, agent, person, task, skill, tool, knowledge_folder, knowledge_page, and others. Rings: core 0, department 1, worker 2, skill 3, tool 4.

**Perf budgets (M07 §9.2)** on `tests/fixtures/graph/knowledge-230.json`:
- rest at least 100 fps
- hover sweep at least 50 fps
- department step at least 60 fps
- 0 long tasks over 50 ms
- dense layer at most 400 elements, "else that layer moves to canvas"

`tests/e2e/knowledge-perf.spec.ts` measures fps from rAF intervals and long tasks from PerformanceObserver. Its `perf` project in `playwright.config.ts` runs the bundled Chromium with `--disable-frame-rate-limit --disable-gpu-vsync`.

**Skills** (`graph/layout/skills.ts`, `modules/skills/tree/`): the same rings, sectors, camera and bands as M07; skills sit on rings 2 to 4 by dependency depth (M08).

## 2.2 Glass motion primitives available [V]

**Tokens** (`web/src/styles/glass-motion.css`):

| Durations | Easings |
|---|---|
| `--dur-colour` 150 ms | `--ease` `cubic-bezier(.32,.72,0,1)` |
| `--dur-lift` 180 ms | `--ease-enter` `cubic-bezier(.16,1,.3,1)` |
| `--dur-overlay` 240 ms | `--ease-spring` and `--ease-drawer` (`linear()` springs with overshoot) |
| `--dur-arrive` 420 ms | |
| `--dur-page` 560 ms | |
| `--dur-draw` 600 ms | |
| `--dur-count` 750 ms | |
| `--dur-ground` 500 ms | |

Staggers: `--stagger` 50 ms (capped at 300 ms) and `--stagger-tight` 40 ms.

**Registered light knobs** (`@property`): `--gl-rim-a`, `--gl-pool-a`, `--gl-frost`, `--gl-tint`, and others. Light itself animates.

**Keyframes:** `gl-breathe`, `gl-sweep`, `gl-orbit`, `gl-rise`, `gl-pop`, `gl-spread`, `gl-fade`, `gl-draw`, `gl-ring`, `gl-materialise`.

**Components** (`web/src/components/ui`): `count-up` (with `use-count-up`), `glow` (a glow behind a face, as a sibling layer), `stagger` (sets `--i` for `glass-arrive`, `glass-pop` and `glass-materialise`), `blob` (a state dot: live breathes, running orbits), `spotlight`, `rim-draw`, `ring-gauge`.

**Hooks:** `use-in-view`, `use-reduced-motion`.

**Rules the graph must respect:**
- Glass faces never fade; they materialise and melt. Only leaves fade.
- Reduced motion follows `data-motion` on `<html>` first, then the OS (`useReducedMotionNow`).
- Every colour is a token. The graph reads `--kg-*` once per ground or accent change (`observeTokens`).

## 2.3 Gaps against the brief

| Brief (§6) | Today |
|---|---|
| The graph is the focal point, no clutter | the graph shares the screen with up to five panels |
| No scrolling around a canvas | manual wheel zoom and pan exist (Bennett's 2026-08-07 addition) |
| Scroll down for everything else | Files and Ask are separate tabs |
| Best animated thing in the OS | SVG CSS keyframes; drift via three layer animations; no glow pipeline |
| Holds up at 230 to 1,000 nodes | SVG per-node DOM; 120-page distil cap; M07's own 400-element ceiling |

---

# Part 3. Proposal

## 3.1 Page structure and scroll

**One route, `/brain`.** Tree, Files and Ask become sections of one page. `/brain/files` and `/brain/ask` stay as deep links that scroll to their section.

1. **Stage** (first screen): `height: calc(100dvh − header)`, clamped between 560 and 1,040 px.
   - The graph is fitted to a square of side `0.92 · min(stageW, stageH)`, centred. Nothing overlays it at rest except:
     - the core orb
     - department labels
     - one ask pill at the bottom centre (glass; it focuses the Ask section)
     - one OE state chip at the bottom left
2. **Below the stage, revealed by scrolling** (glass faces, `glass-arrive` with Stagger on in-view):
   1. Ask (stream plus citations, today's `ask.tsx`)
   2. Recently learned (ingest log)
   3. Files (OE folders and files, today's `files.tsx`)
   4. Coverage (departments, agents and skills, with what each reads)
   5. Engine health (OE state, counts, claims)

**Scroll rules:**
- The canvas never captures the wheel. Wheel and trackpad scroll the page.
- `ctrl+wheel` (pinch) is ignored.
- Dragging the canvas does nothing.
- Arrow keys step departments when the canvas has focus.

**Scroll-linked exit:**
- As the stage moves from fully visible to 50% out, the graph layer scales from 1 to 0.9, translates up 8% (parallax: it moves slower than the page), and its opacity goes from 1 to 0.55.
- This is compositor-only: CSS scroll-driven animation on the canvas wrapper (`animation-timeline: view()`). Chromium, and so Electron, supports it. Safari support is unverified, so the fallback is static.
- When the stage is fully off screen, the render loop stops (IntersectionObserver), and so does the cost.

**A compact header returns.** Once the stage has left the viewport, a 40 px glass pill ("Brain · live · 5,887 files") docks in the page header. Clicking it scrolls back to the top.

**The graph drives the page.** With a department focused, the Files, Coverage and Recently-learned sections filter to that department, under a removable chip ("Sales ✕"). Esc on the graph clears the focus.

**Mobile (§16).**
- The stage is the full width, and the graph is a circle of width 0.94·w.
- The overview drops the outer file leaves.
- Tapping a seat focuses it; scrolling works as on desktop.

## 3.2 Layout spec, mapped to OptimalEngine data

**Geometry.** One radial stage, everything relative to `R = 0.46 · min(stageW, stageH)`, deterministic and pure, from a new `graph/layout/brain-radial.ts`:
- **Seats are evenly spaced, not density-weighted.** Brody's "perfect circle at rest" was a locked decision in Bennett's work, and even spacing keeps the symmetry.
- The first seat sits at −π/2 (12 o'clock).
- Each department's fan uses 84% of its wedge (`360°/N`).
- Busy departments page through their content; they don't get bigger wedges.

| Ring (radius) | Node kind | What it shows | Source (OE and FounderOS) | Glyph at rest |
|---|---|---|---|---|
| 0 (0 to 0.20R) | `core` | **The context core.** The workspace's centralised context: name, file count, entity count, state. Inside it, the brain's topology as a slowly turning constellation | OE `/api/workspace`, `/api/stats` and `/api/graph`; the constellation is the OE topology nodes (`knowledge_folder`), each a cluster of dots sized by its context count, at most 96 dots | DOM glass orb, 0.40R across, over a WebGL constellation layer |
| 0.62 · ring 1 | `agent` (support) | agents with no department (Conductor, and others) | graph payload, `isSupportAgent` | 6 px discs on a faint inner orbit |
| 1 (0.34R) | `department` | **the seats**; the department lead's animated avatar (§5) | FounderOS departments | 40 to 48 px seat (DOM, for the avatar) with a tinted ring |
| 2 (0.50R) | `agent` | the department's agents, spread across its fan | `member_of` edges | 8 px disc, department-tint ring |
| 3 (0.64R) | `skill` | each agent's skills; a shared skill sits once, at its primary owner | `uses_skill` edges, the M08 registry | 5 px hollow ring; draft dashed at 0.7 ink |
| 4 (0.76R to 0.90R, a "canopy" band) | `knowledge_page` | **the files the department knows:** OE contexts in the department's OE topology node, most-linked first | OE `/api/graph` contexts, `member_of` their folder; folder mapped to department | 2 to 4.5 px dots: `r = min(4.5, 1.6 + 0.6·log2(deg + 1))`; recency (modified within 7 days) raises brightness |
| beyond 1.0R | labels | department name and a 3-word sub-line | | DOM text |

**Caps at rest** (density by caps and paging, as SkillTree does it, not by shrinking everything):
- at most 6 agents per department, then a "+N" chip
- at most 4 skills per agent
- at most 24 files per department

That gives about 8 × (6 + 24 + 24) + 96 + support ≈ **530 nodes at rest**.

**Focused department:**
- The wheel turns until the department sits at 6 o'clock, then it unfolds upright. Reuse M07's tree bands and the 45° rule (`treeLayout`), with the overview fan as the start pose.
- It shows up to 12 agents, all their skills, and up to 60 files with "All 412 in Files ↓" (scrolls to the filtered section).

**Core open ("Open the brain"):**
- The OE graph, distilled to **at most 1,000 pages** (up from 120).
- Topology folders sit on a ring at 0.55R. Pages cluster round their folder (seeded sunflower spiral by degree). `related` and `cites` edges are drawn at alpha 0.06 and lit on hover.
- The org layer dims to 0.06, as M07's `DIM` does today.

This is the 1,000-node case.

**How files, skills and agents read apart:**
- **Agents** are solid and glowing.
- **Skills** are hollow rings, meaning capability.
- **Files** are tiny star-like dots that stay quiet, brightening with recency.

Edges at rest:
- core to seat: trunks in the department tint at 0.35, with particles
- seat to agent: limbs, curved (bow 0.12), at 0.18
- agent to skill: twigs at 0.12
- **no file edges at rest**: files hang in their department's canopy band. `reads` edges appear only on hover and focus.

That one rule removes most of the clutter.

**Data contract changes** (Go graph service, `internal/founderos/graph`):
- Department ↔ OE node mapping: `department.data.oe_node`, set in Settings; defaulted by name match and shown in the UI when unmapped.
- Per page: `degree` and `modified_at`.
- A `view=brain` that returns the rest set (caps applied server-side) and a `view=brain-core&max=1000` for the dive.
- The `content_key` contract unchanged.

## 3.3 Visual spec

**Ground**
- the page's `--g-bg`
- behind the stage, two static CSS layers (zero per-frame cost):
  - a radial glow at the centre: `--kg-accent` at 10% to transparent by 55%
  - one soft wash per seat: a 0.9R radial gradient at the seat's angle, in the department tint at 7%, `mix-blend-mode: screen` (dark grounds) or `multiply` (light)
- no stars, no grid

**Core orb**

The only always-on glass in the stage:
- the thick-glass recipe, `backdrop-filter` frost over the canvas, and a rim light
- a nucleus in `--kg-accent` (11 px, glows 12 px at 70% and 30 px at 30%)
- caption under it: workspace name in the display font (uppercase, tracked 0.22em, 13 px), and the count line (11 px, muted) using `CountUp` on first arrival

**Nodes**

Drawn in WebGL as one instanced quad each, with a signed-distance disc or ring and a built-in glow falloff (`exp(−d²/σ²)`, σ = 1.6·r) in premultiplied alpha. Agents glow at 22%, skills at 10%, files at 0 (rest) or 18% (recent or lit).

No post-processing pass in v1. An optional quarter-resolution bloom pass sits behind a quality flag.

**Labels**
- DOM, at most 40 visible.
- Collision-culled with a grid hash at priority focus > selected > neighbour > seat.
- Department labels are always on. Agent labels show only in focus. Files are never labelled at rest; they get a glass hover chip.

**Colour**
- Tokens only: `--kg-*` plus a new `--kg-dept-1` to `--kg-dept-8`, mapped to `--chart-*`.
- WebGL reads them once per ground or accent change (`observeTokens`) into a 16-entry palette uniform.

## 3.4 Interaction

| Input | Result |
|---|---|
| Hover a node (40 ms intent delay) | its chain lights: core, seat, agent, skill and file; everything else dims to 0.3; a glass chip shows the name and kind |
| Click a seat, or ←/→ | focus: the wheel turns, the tree unfolds, the sections below filter |
| Click the core | open the brain (the 1,000-node constellation) |
| Click an agent, skill or file | a glass detail card docks on the stage's right edge (drawer spring), the only panel that ever covers the stage |
| Esc | card, then focus, then core, then home (M07's ladder, kept) |
| Wheel, trackpad, drag | page scroll only. **No pan, no zoom.** |
| Tab | one tab stop into the canvas; the keyboard model as M07 §3.2; the screen-reader table (`sr-table.tsx`) kept |

## 3.5 Motion spec

All durations come from the Glass tokens unless named. `kg-*` tokens are new and live in the Motion lab.

| Moment | Choreography | Duration and easing |
|---|---|---|
| **Entrance** (first visit per session) | t0: core materialises (scale 0.92 to 1, rim and glow up), then the following, each relative to t0 | about 1.5 s in all |
| (entrance) +80 ms | trunks draw out from the core | `--dur-draw` 600 ms, `--ease` |
| (entrance) +160 ms | seats pop in clockwise | 40 ms stagger, cap 300 ms, `--dur-arrive` 420 ms, `--ease-spring` |
| (entrance) +360 ms | agents | per-instance delay `ring·120 ms + hash·80 ms`, 420 ms, spring |
| (entrance) +520 ms | skills | as agents |
| (entrance) +680 ms | files | 320 ms; files fade and scale from 0.6 |
| (entrance) +1,200 ms | particles start | |
| Repeat visit | 300 ms crossfade of the whole stage | `--ease` |
| **Idle** | every node drifts (amplitude 0.8 px for agents, 1.2 px for files; period 7 to 13 s, phase from the id hash), all in the vertex shader | constant |
| (idle) core | constellation turns once per 150 s (M07's value); orb breathes over 7 s (scale 1 to 1.025, `gl-breathe` brightness); nucleus over 2.6 s | |
| (idle) glow | node glow breathes ±10% over 4 to 6 s in 3 phase groups | |
| (idle) particles | 2 per trunk (out in the accent, in in ink, 3.5 to 4.5 px), each crossing in 2.6 to 4.4 s, linear, fading in to 12% and out from 88%, staggered by index; **at most 24 particles** | |
| **Ingest pulse** (live OE event) | a spark travels from the core to the file's department, the file's dot pops (scale 1.8 to 1), the count line ticks with `CountUp`; at most 3 at once | 900 ms, `--ease-enter` |
| **Hover** | node scales 1 to 1.35; chain to 100% and others to 0.3; chain edges to 0.6 with one pulse travelling from the root out to the node | scale: `--dur-lift` 180 ms, `--ease-spring`. Alpha: `--dur-colour` 150 ms. Pulse: 300 ms |
| **Focus a department** | the wheel turns the shortest way to 6 o'clock; the other fans fold toward their seats (scale 0.35, alpha 0.25); the focused fan lays out into the upright tree, with positions interpolated on the GPU and ring delays 0, 60, 120 and 180 ms; labels fade in after 450 ms | new `--kg-dur-turn` 750 ms, `cubic-bezier(.2,.7,.2,1)` |
| (focus) unfocus | the same in reverse | 600 ms |
| **Open the core** | the orb grows to 0.9R and its frost thins (`--gl-frost` 3 px to 1 px); the org layer dims to 0.06; pages fly from the core's centre to their slots, delayed by distance (0 to 240 ms); folder labels at +400 ms | `--dur-page` 560 ms, `--ease-enter` |
| (open) close | | 420 ms |
| **Card** | docks from the right | `--ease-drawer`, 420 ms |
| (card) leaving tree | crossfades | 240 ms (M07's `EXIT_FADE_MS`) |
| **Scroll exit** | scale, translate and opacity tied to scroll position | scroll-linked; no time |

**What moves at idle.** Every node drifts, but by at most 1.2 px. The readable motion is SkillTree's restraint: the core plus at most 24 particles.

Drift costs nothing because it runs in the shader. It stops looking static without making the graph busy.

**Pausing.** The loop renders only while one of these is true:
- the stage is visible, the document is visible and motion is not reduced (idle)
- a transition is running

Otherwise it draws one final frame and stops.

**Reduced motion** (`useReducedMotionNow`: `data-motion` first, then the OS):
- Entrance: a 200 ms opacity crossfade of the stage. The canvas is a leaf, not a glass face, so it may fade.
- Idle: none. Time is frozen, so there is no drift, breathing, spin or particles, and the loop stops.
- Transitions snap position, with a 120 ms crossfade.
- Hover is instant.
- The ingest pulse becomes a static highlight ring for 2 s.
- The scroll-linked exit is off.

## 3.6 Rendering approach: WebGL2 field plus DOM overlay

**Decision:** a fully owned, dependency-free WebGL2 renderer (about 600 to 900 lines [I]). If helpers are wanted, use `ogl` (Unlicense) instead of raw calls. Canvas 2D is the fallback.

**Why not SVG**
- M07 already caps the dense layer at 400 elements.
- Bennett found that 400 individual SVG animations lagged (research/04 §5).
- The rest state proposed here is about 530 nodes, all glowing and drifting.
- SVG glow means filters, the slowest path.

**Why not Canvas 2D as the primary**
- No retained mode: an idle frame redraws about 530 to 1,000 sprites and about 1,500 edges on the main thread. Estimated at 3 to 8 ms at DPR 2 [I], against a 4 ms budget, competing with React.
- Every transition interpolates every node on the CPU.

**Why not deck.gl**
- It works, as SkillTree proves, and it is MIT.
- Their brain chunk is 519 KB plus a 192 KB WebGL device chunk, minified [V].
- Its controller and view model are built for pan and zoom.
- Our glow and drift would need custom layers anyway.

**Pixi.js v8** is MIT and capable, but it is a general 2D engine with a bigger footprint than this needs.

**Architecture** (`web/src/graph/scene/`, shared with Skills):

1. **The scene model** (pure TS) builds per-instance typed arrays from a layout:
   - `from` and `to` positions
   - transition start and duration
   - radius
   - palette index
   - kind and state flags
   - phase hash
   - delay

   Edges are tessellated quadratic curves, 8 segments, built once per layout. The layout runs in a Web Worker when it takes more than 5 ms; 1,000 nodes is expected to take under 8 ms in the main thread [I, to measure].
2. **The renderer** draws 5 programs:
   - edges (instanced thick lines)
   - nodes (instanced SDF disc or ring with glow)
   - the core constellation (the node program with a rotation uniform)
   - particles (instanced, positioned along polylines in the vertex shader)
   - the hit buffer: none. Hit testing is CPU-side; see 4.

   Per frame, it sets `uTime`, `uTransitionT`, `uDim`, `uViewport` and `uDpr`, then makes 4 or 5 draw calls.
3. **Transitions are GPU attribute interpolation.**
   - On a layout change, write the current position into `from`, the target into `to`, and set start and duration.
   - The shader evaluates easing from a 64-sample lookup texture baked from the CSS token (`--ease`, `--ease-enter`, `--ease-spring`), so the GL and the DOM share the same curves.
   - The DOM overlay moves labels with CSS transitions of the same duration and easing.
4. **Hit testing** uses a 32 px uniform grid over the target positions. Drift under 1.2 px is ignored. This is O(1) per pointermove, with no GPU readback, so there is no picking stall.
5. **Hover and focus state** is a 1-byte-per-node state buffer, updated with `bufferSubData` (1 KB at 1,000 nodes), never a React render.
6. **Canvas settings:**
   - device pixel ratio capped at 2
   - sized with ResizeObserver
   - `premultipliedAlpha`, no `preserveDrawingBuffer`
   - handles `webglcontextlost` by falling back to Canvas 2D

   In Electron, render only when dirty or animating; this also addresses the §2 flicker concerns. [I]
7. **The Canvas 2D fallback** implements the same scene interface (pre-rendered glow sprites, no drift). It also runs in happy-dom unit tests.

React renders the page, the overlay and the cards. React never renders per frame.

## 3.7 Performance budget and the tests that prove it

**Budget** (the MacBook baseline is an M1 Air; measured on the M4 Pro here and with 4× CPU throttle as a proxy, see Tests):

| Measure | 230 nodes | 1,000 nodes |
|---|---|---|
| Frame time p95, idle and during transitions, at 60 Hz | ≤ 16.7 ms | ≤ 16.7 ms |
| Uncapped rAF rate, idle (perf project, vsync off) | ≥ 120 fps | ≥ 100 fps |
| Uncapped rAF rate, focus, core open, hover sweep, scroll | ≥ 90 fps | ≥ 60 fps |
| Dropped frames over 5 s idle at 60 Hz | ≤ 1% | ≤ 1% |
| Main-thread JS per frame, p95: idle | ≤ 1 ms | ≤ 2 ms |
| Main-thread JS per frame, p95: transition | ≤ 3 ms | ≤ 4 ms |
| GPU time per frame (`EXT_disjoint_timer_query_webgl2`), 1440×900 at DPR 2 | ≤ 3 ms | ≤ 5 ms |
| Long tasks > 50 ms and long animation frames > 50 ms, during load, entrance, focus, open, hover sweep and scroll | 0 | 0 |
| React commits during 5 s idle and during a 20-node hover sweep | 0 | 0 |
| Layout compute | ≤ 3 ms | ≤ 8 ms (else in the worker) |
| Payload to first frame | ≤ 150 ms | ≤ 250 ms |
| JS heap growth over 60 s idle | ≤ 0.5 MB | ≤ 1 MB |
| Graph chunk (lazy, gzip) | ≤ 60 KB | ≤ 60 KB |
| CPU and GPU when the stage is off screen, or motion is reduced and nothing is changing | 0 frames | 0 frames |

**Tests**

1. **Harness.** A new `perf-gl` Playwright project that runs `channel: 'chrome'` headless, never visible.
   - Verified here: headless Chrome reports "ANGLE Metal Renderer: Apple M4 Pro" with timer queries; the bundled headless shell reports SwiftShader.
   - Each WebGL spec first asserts that the renderer string does not match `/SwiftShader/`, so software numbers can't pass silently.
   - Keep `--disable-frame-rate-limit --disable-gpu-vsync` for the uncapped rows; run a second pass with vsync on for the 60 Hz frame-time and dropped-frame rows.
2. **Fixtures.** `knowledge-230.json` (existing), plus `brain-530.json` (the rest set) and `brain-1000.json` (the core dive), generated by a deterministic script like `make-knowledge-230.mjs`.
3. **Scenarios:**
   - idle for 5 s
   - hover sweep across 20 nodes in 2 s
   - 5 department steps
   - core open and close, 3 times
   - wheel-scroll the page from top to bottom and back
   - resize
   - reduced motion: assert 0 rAF callbacks after settle
4. **Instrumentation**, test build only:
   - `window.__kgStats` exposes per-frame CPU ms (`performance.now()` round the render), GPU ms (timer query), draw calls and the instance count.
   - A React Profiler `onRender` counter.
   - PerformanceObserver for `longtask` and `long-animation-frame`.
   - rAF interval histograms (p50, p95, p99).
   - Results are written to `test-results/brain-perf.json`, as the existing spec does.
5. **The throttled pass.** Repeat idle and focus with `Emulation.setCPUThrottlingRate` 4× over CDP. This is a proxy for an older MacBook's CPU; the GPU can't be throttled, which is a limit of this proxy.
6. **Visual review without a browser.** A spec captures 10 frames over 5 s at 1440 px, as this research did, through a `?kgTime=` test hook that freezes `uTime`. It saves them as artifacts for Brody to review, plus deterministic pixel snapshots at frozen times.
7. **Unit tests (vitest), pure layout:**
   - seat symmetry
   - no overlap (pairwise distance ≥ r₁ + r₂ + 3)
   - wedge containment
   - caps honoured
   - determinism by id
   - label collision
   - a 1,000-node layout under 8 ms in Node

## 3.8 Skills tree (§7): same engine, different tree

**Reuse, all of `graph/scene/`:**
- the renderer and shaders
- particles
- transitions and the easing lookup
- hit testing
- tokens
- the motion choreography and the reduced-motion rules
- the stage and scroll pattern
- the perf harness

**Diverge on layout and meaning:**

| | Brain | Skills |
|---|---|---|
| Core | the context core (OE) | the skill library: count, "added this week", the newest skill's name |
| Seats | departments | **skill domains**, from the `Domain/Group` path in each SKILL.md, as in Brody's GladOS `SkillHierarchy` (core, domain, group, skill), with a toggle to group by department or agent instead |
| Rings | agents, skills, files | groups, then skills; dependency depth (M08: `2 + min(depth, 2)`) as an outward offset within the fan |
| Edges | ownership | `builds_on` and `depends_on` dependencies (lit on hover); ownership shown as agent avatars on the leaf |
| States | live, recent | ready, draft (dashed, 0.7 ink, M08), needs setup, off |
| Motion signature | ingest pulses | **growth**: a new skill's branch draws from its group and the leaf pops with a ring burst, live over SSE as skills are added; a "Watch it grow" scrubber replays the library's history from `created_at` (good for content too) |
| Scale | rest about 530, dive 1,000 | 100 to 400 skills; past 200, offer the **Line** layout (domains as columns) |

Build the Brain first, because the engine comes from it. The Skills layout is a second pure module (`graph/layout/skills-radial.ts`) on the same scene.

## 3.9 Build order and open questions

**Build order:**
1. **Spike:** the WebGL2 scene on `brain-1000.json`, measured in the `perf-gl` project against §3.7. Go or no-go before any page work.
2. `brain-radial.ts` and its tests, plus the Go `view=brain` and `view=brain-core` contracts.
3. The page: stage, scroll sections, filters driven by focus.
4. Choreography and reduced motion.
5. Skills on the same engine.

**Open questions for Brody:**
1. Is `skilltreeos.ai` (SkillTree by Altari) the site he meant?
2. Department ↔ OE node mapping: by name match with a manual override (the default here), or something explicit?
3. Files on the overview as an outer band (the default, at most 24 per department), or only inside the core?
4. Seats show the lead agent's animated avatar (§5). Until avatars exist, a monogram, so nothing is faked.

---

# Part 4. Canopy (`Miosa-osa/canopy`)

## 4.1 What it is [V: README, `docs/current-product-contract.md` effective 2026-09-08]

GitHub tagline: "Open-source workspace protocol for AI agent systems. If OSA / Claude Code is the employee, Canopy is the office."

The README today is narrower: **a desktop workspace for terminal sessions, agent runtimes, and git worktrees, focused on session continuity across restarts.**

Implemented:
- named sessions, with a JSON snapshot and guarded restore
- scrollback storage
- PTY terminals
- git worktree status, diff and commit per session
- workspace layout state
- runtime adapters for **Claude Code, Codex and Gemini CLIs** (local subprocesses, with credentials in an encrypted Vault)
- a workspace-local OptimalEngine task bridge
- MIOSA cloud sandboxes (Firecracker VMs) when `MIOSA_API_URL` and `MIOSA_API_KEY` are set

The broader module vision (issues, goals, budgets, governance, docs, drive, chat, knowledge bases) "remains in source but is parked in navigation" since a 2026-08-16 commit narrowed it to a "persistence core".

Its own contract says native packaging, authentication, terminal-screen fidelity and provider-specific resume lack end-to-end evidence.

## 4.2 Stack, licence and how it runs [V]

**Stack**
- **Backend:** Elixir 1.19.5 on OTP 28, Phoenix, Ecto, PostgreSQL **with pgvector**, OpenApiSpex. Port 9190, bound to `127.0.0.1` by default; `PHX_BIND_IP` opts in to network exposure.
- **Frontend:** SvelteKit with Svelte 5, built with `adapter-static` as an SPA. Tailwind 4, TanStack Svelte Query, xterm.js, Tiptap, pdf.js. Dev on port 5280. It copies 27 MIOSA Foundation Svelte components.
- **Shell:** Tauri 2 (Rust 1.94).
- **Toolchain:** Node 24, pnpm 9.15.

**Languages by bytes:** Elixir 3.9 MB, Svelte 3.0 MB, TypeScript 2.4 MB, Python 0.14 MB.

**Licence:** **Apache-2.0** (the LICENSE text), "© 2026 Roberto H. Luna / MIOSA" in NOTICE. GitHub's detector reports "Other", probably because a copyright block is appended to the licence text [I]. Apache-2.0 allows modifying and embedding it; keep the NOTICE file.

**Running it:**
1. `make doctor`, then `make setup`: dependencies, create, migrate and seed the database, generate OpenAPI types.
2. `cd backend && mix phx.server`.
3. `cd desktop && pnpm dev`, or the Tauri native app.

There is no production Dockerfile; the only Dockerfile is CI's control-plane container.

## 4.3 APIs [V: `backend/lib/canopy_web/router.ex` and channels]

**REST.** About 370 routes under `/api/v1`. The largest areas:
- workspaces 38
- sessions 30 (create, messages, inject, pause, resume, stop, scrollback, ports, lifecycle, worktree status, diff and commit, SSE `/sessions/:id/events`)
- channels 16
- schedule 14
- runtimes 13 (detect, test, models, credentials, auth device-code flows)
- agents 13 (create, hire, persona, workspace sync)
- issues 12
- governance 12
- knowledge-bases 11
- skills and the skill curator 14

There are also routes for MIOSA (`/miosa`, `/settings/miosa`) and MCP (`/mcp/servers`, `/mcp/tool-calls`), and an OpenAPI document plus Swagger.

**Real time:**
- a Phoenix socket at `/socket` with channels `terminal:session:*` (PTY I/O) and `live_runs:*`
- LiveView at `/live`

**MCP.** A stdio JSON-RPC server (`mix canopy.mcp`).

**Engine bridge.** Per workspace:
- `GET /api/v1/workspaces/:slug/engine/health`
- `GET /api/v1/workspaces/:slug/engine/commands`
- `POST /api/v1/workspaces/:slug/engine/run`

It runs only allowlisted `mix optimal.*` tasks from a workspace-local `engine/` git checkout, pinned by `.canopy/engine.yaml` and `engine-contract.json`. This is not OE over HTTP, which is how FounderOS uses OE.

## 4.4 Maturity [V on 2026-11-23]

| Signal | Value |
|---|---|
| Created | 2026-03-19 |
| Last push | 2026-10-06 ("Make Roberto the sole code owner"); last substantive work 2026-09-08/09 |
| Commits | 30, all by `robertohluna` (single maintainer, sole code owner) |
| Stars / forks / open issues | 232 / 54 / 6 |
| Issues | 4 from March about `/auth/register` and organisations; those routes no longer exist, so they look stale [I]. One "How to run it locally" (April); one dependency-automation proposal (May) |
| Tests | 173 ExUnit files; NOTES records 3,239 passing at 67.71% coverage on 2026-09-08 with an explicit 67.5% floor; 72 desktop Vitest files; Rust tests, clippy and rustfmt in CI |
| CI | `CI` and `Agent control plane` green on `main` (2026-10-06) |
| Governance | `agent-authority.json` plus a Python validator; branch protection with code-owner review |

**Verdict:** young, single-maintainer, tested and honest about its limits, scope-narrowed, idle since early October. Treat it as a beta component to integrate behind FounderOS's guard. Don't treat it as a hardened service.

## 4.5 Auth and security [V]

- **No authentication on the HTTP API.** The `:api` pipeline is JSON accepts, a rate limiter (100 per minute), OpenApiSpex and `RunIdAudit`, and nothing else.
- **No authentication on the WebSocket.** `UserSocket.connect/3` accepts every connection: "TODO(auth): … verify params["token"] via Guardian … safe because the server only runs locally".
- **Safety rests on the loopback bind.** Any local process, or anything that can reach the port, can spawn agent runtimes, open terminals and commit to worktrees.
- **The dev config sets `check_origin: false`.** Combined with the unauthenticated terminal socket, any web page the user visits might open `ws://localhost:9190/socket` while the dev server runs (cross-site WebSocket hijacking) [I: plausible, to verify in the §14 audit]. The production config checks origins against `PHX_HOST`.
- **Runtime API keys** are stored encrypted in Canopy's Vault (HKDF). `GET …/credentials` returns field names only.
- **The SPA hardcodes `http://localhost:9190/api/v1` and `ws://localhost:9190/socket/websocket`** in at least 8 places (`lib/api/client.ts`, `scrollback.ts`, `sessions.ts`, `live-runs.ts`, `terminal-harness.svelte.ts`, `TerminalSession.svelte`, `CommandTile.svelte`, `CommitModal.svelte`).
- **Terminal and runtime processes run as the host user.** This is the same sandboxing question §13 raises for BusinessOS's Terminal.

## 4.6 Relationship to BusinessOS, OptimalEngine and MIOSA [V]

All are in the **Miosa-osa** GitHub org (MIOSA, Roberto H. Luna). The org includes:
- BusinessOS (Apache-2.0, 141 stars, pushed 2026-10-06; FounderOS 2.0 is built on it)
- OptimalEngine (Apache-2.0, Elixir, pushed 2026-11-11)
- OSA (the terminal agent)
- `foundation` (the Svelte 5 design system Canopy copies)
- SOMA and OpenComputers
- the MIOSA SDKs (Go, TS, Python, Elixir, Java)

The shared pieces:
- **OptimalEngine:** BusinessOS bundles OE for knowledge, Canopy bridges to a workspace-local OE, and FounderOS reads OE over HTTP.
- **MIOSA compute:** BusinessOS's Go backend imports `miosa-go` for `/computer` (research/01 §5.11), and Canopy has MIOSA sandboxes.
- **The Svelte lineage:** Canopy is from the same author as BusinessOS's Svelte desktop at `/window` (§13).

Canopy's sessions, worktrees and terminal overlap with BusinessOS's Terminal and "the IDE" in §13.

## 4.7 How to reach it from FounderOS

**Recommended: a sidecar behind an authenticated proxy, with its SPA served same-origin.**

1. **Run it.**
   - Dev stack: add Canopy to `make fos-dev` and `docker-compose`. Phoenix on 127.0.0.1:9190, with its own `canopy` database and role on the existing `pgvector/pgvector:pg16` Postgres; it already needs pgvector, so there is no new database server.
   - Packaged app: Electron's main process starts a `mix release` of the backend as a sidecar on loopback with a random port. The OTP release adds to the app size; the amount needs measuring.
   - Hosted: **one Canopy per workspace**, in its own container or MIOSA computer, never shared. It has no users or tenancy.
2. **Guard it.**
   - The FounderOS Go backend adds `/api/v1/fos/canopy/*` and a WebSocket upgrade route that proxy to Canopy only after the FounderOS session check, an owner or admin role, an Origin check and CSRF on mutating calls.
   - An allow-list of route groups: sessions, runtimes, workspaces, worktree, scrollback, health. The parked modules stay unreachable.
   - The proxy injects a per-launch shared secret.
3. **Patch upstream** (small, Apache-2.0, offered as PRs to Roberto):
   - **(a)** One configurable `API_BASE` and `WS_BASE` (relative by default), replacing the 8+ hardcoded `localhost:9190` sites.
   - **(b)** A `RequireSharedSecret` plug on `:api` and in `UserSocket.connect`, so Canopy refuses callers other than FounderOS even on loopback.
   - **(c)** `check_origin` on in dev.
4. **Show it.** Build the SPA (`adapter-static`) and serve it under `/canopy/` from the Go server.
   - Same origin and same cookie, so **the same sign-in** in the dev stack and the packaged app.
   - In Electron, "Canopy" is a dock item that opens the route full-window in FounderOS chrome.
5. **Credentials.** Decide one owner for runtime API keys: Canopy's Vault or FounderOS `creds`. The default is FounderOS, pushing keys to Canopy through the proxy, so there are not two stores.
6. **Sandboxing (§13, §14).** Canopy's PTYs and agent runtimes inherit the decision made for BusinessOS's Terminal. Canopy's own MIOSA sandbox path (Firecracker) is the natural first candidate for anyone but Brody.

**Not recommended:**
- **An iframe to Canopy's own origin:** auth and cookie mismatch, and a second set of chrome.
- **Launching the Tauri app:** it sits outside FounderOS and has no hosted or mobile path.
- **Linking OE through the Engine bridge:** it needs a local OE git checkout pinned by a contract file; leave it off and let FounderOS keep OE over HTTP.

**Later: native.** Rebuild Canopy's sessions, terminal and worktree views in FounderOS React against its OpenAPI types (`packages/types`), in Glass. That gives the best UX parity and the most work. It is worth it only if Canopy becomes "the IDE" of §13.

**Open questions for Brody:**
1. Is Canopy the IDE §13 means, or a separate surface next to BusinessOS's Terminal?
2. Contribute the patches upstream to Roberto's repo (preferred), or carry a fork?

---

## Sources

- SkillTree public pages and bundles (fetched 2026-11-23):
  - https://skilltreeos.ai/, `/tour/`, `/use-cases/`, `/pricing/`, `/terms/`
  - `https://app.skilltreeos.ai/` shell and `/assets/*` chunks: `BrainViews`, `TreeSkyBackground`, `homeCamera`, `webgl-device`, `index-*.css`, `TreeSkyBackground-*.css`
  - recordings `/tour/media/map.mp4` and `/tour/media/brain.mp4`
- Canopy: https://github.com/Miosa-osa/canopy (README, LICENSE, NOTICE, CLAUDE.md, NOTES.md, `docs/current-product-contract.md`, `docs/24-workspace-engine.md`, `backend/lib/canopy_web/router.ex`, `channels/user_socket.ex`, `config/*.exs`, `desktop/src/lib/api/client.ts`); `gh api` for commits, contributors, issues and CI runs; `gh repo list Miosa-osa`
- FounderOS:
  - `spec/NEXT-SPEC-NOTES.md` §6, §7, §13
  - `spec/modules/M07-brain.md` §9.2
  - `research/04-knowledge-tree-and-agents.md`
  - `research/01-businessos.md` §5.11
  - `web/src/graph/**`, `web/src/modules/brain/**`, `web/src/modules/skills/tree/*`
  - `web/src/styles/glass-motion.css`, `web/src/components/ui/{count-up,glow,stagger,blob}.tsx`
  - `web/tests/e2e/knowledge-perf.spec.ts`, `web/playwright.config.ts`
- GladOS: `components/SkillHierarchy.tsx` (header notes only)
- Library licences from the npm registry: deck.gl, luma.gl, pixi.js, regl, twgl.js are MIT; ogl is Unlicense
