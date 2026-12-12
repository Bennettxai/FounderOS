# B Brain (Instrument) and creatures

Version 1.0, written 2026-12-10. Phases P0 (look-dev and shader prototype), P3 (everything else) and P4 (the `brain` guest resolver, B-75, which needs M's registry). Migrations 330 to 334. SPEC CR44 (creatures are B's end to end), CR46 and CR55 apply. Binding: `spec/v3/SPEC.md` §0 (run rules), D40 to D58, §3.3, §3.4, §3.5, §5, §6, §7, and `spec/v3/CONTRACTS.md` K2, K5.6, K6 and K7. Where this file and the master disagree, the master wins and this file gets fixed.

Inputs: `research/v3-canvas/README.md` (the brief and rulings), `research/v3-canvas/06-skilltree-design.md` §1 to §4 and its frames in `06-skilltree/`, `research/v3-canvas/05-brain-and-creatures.md` §3 to §6, and 2.1's `spec/v2/workstreams/W06-brain.md` (the engine, its gate and the page) and `W05-agents.md` (the avatars this replaces).

---

## 1. Purpose and intent

The Brain becomes an instrument. It is the OptimalEngine company database drawn as a precision bearing dial, with the agents living inside it as small coloured spheres with `^^` eyes. It has to be tactical, professional, extremely clean and memorable, and it has to show only what is really happening.

**In Brody's words:**
- "i want to double down on making the node tree look 10x better and get much more grok bot like looking spherical creatures maybe do the ^^ eyes on coloured perfectly spherical creatures for them and the conductor agent will have one and all agents"
- "i want this node tree to look much much better and unique and interesting with better animations. go hard here."
- After the SkillTree teardown: "i don't want cute, i want tactical and professional and extremely clean and memorable"
- Rulings: the Brain is **Instrument** (D43); agents are the **`^^` sphere creatures** (D44), chosen over the sensor-slit spheres, so the slit is never re-proposed.

**How the two rulings fit together.** The Instrument is cold: ink on a near-black ground, 1 px strokes, geometry for meaning, one signal accent. The creatures are the one warm element inside it (SPEC §3.3). Everything around them stays measured and quiet, so the creatures read at a glance as "the AI that works here".

**What B delivers:**
1. **P0, for Brody's approval (D58):** the look-dev sheet (§9) and the creature shader prototype. B can't build past the prototype until the sheet is approved, and any change Brody asks for lands before the P3 gate.
2. **The Instrument Brain** on the 2.1 WebGL2 engine: three levels (dial, department tree, document field), rotate-to-six, breadth-first grow, lock-on, the sweep, document density bands and the honest cap.
3. **The creature renderer**, `web/src/creatures/**`: one instanced ray-cast sphere shader, the eye rig, gaze, the 8 K7 states, zoom levels, the sprite atlas for every DOM surface, and the canvas creature layer that A drives for flights. It replaces `web/src/avatars/**` and migrates every 2.1 avatar choice to a creature seed.
4. **K6 Brain events from Go.** Go is the only OptimalEngine caller, so B emits `knowledge.read`, `knowledge.write`, `ingest.*` and `node.*` there, from real operations only.
5. **The Brain as a full page (`/brain`) and as a window,** plus the `brain` and `agents` window renderers for C's kinds, Replay the week, Calm, the named flicker stage, and the perf-gl rows.

**Reference rule.** SkillTree (`skilltreeos.ai`) is studied for structure only. No code, CSS, SVG, sprites, labels, product names or constants from it go into FounderOS (2.1 D16, run rule 2). Every number below is FounderOS's own.

---

## 2. What B owns, and what it must not touch

**Owns** (paths from the repo root; every file public-safe unless marked):

| Path | What |
|---|---|
| `web/src/instrument/**` (new) | Instrument tokens (`tokens.css`), layouts (`layout/dial.ts`, `layout/tree.ts`, `layout/field.ts`), level controller, camera, lock-on, sweep, bands, label plates, skill card, the page stage, the window renderers, Replay, Calm |
| `web/src/creatures/**` (new) | `glsl.ts`, `rig.ts`, `state.ts`, `palette.ts`, `gaze.ts`, `lod.ts`, `bake.ts`, `bake.worker.ts`, `creature.tsx`, `creature-svg.tsx`, `layer.ts`, `picker.tsx`, `vectors.json`, and their tests |
| `web/src/avatars/**` | Replaced. P3 turns it into a compatibility shim over `creatures/`, then deletes it (B-54) |
| `web/src/graph/scene/**` | Steward, as W06 was. B adds the shape, stroke, band and creature programs and keeps every W06 test green |
| `web/src/graph/layout/brain-*.ts` | Kept for the 2.1 tests and `treeLayout`; only additive changes |
| `web/src/modules/brain/**`, `web/src/app/routes/brain/**` | The page: the stage swaps to Instrument, the sections below stay |
| `desktop/backend-go/internal/founderos/brainevents/**` (new) | K6: the OE client decorator, ingest hooks, refresh diff, coalescer, SSE endpoint, event log, Replay API |
| `desktop/backend-go/internal/founderos/brain/**`, `.../graph/**` | Steward. Additive fields only; `view=knowledge`, `brain` and `brain_core` keep their 2.1 contracts |
| `desktop/backend-go/internal/founderos/agents/creature*.go` (new) | Creature seed store, service, routes, and the Go half of the shared default rule |
| `desktop/backend-go/internal/database/migrations/330_*.sql` to `334_*.sql` | Data (§12) |
| `docs/founderos/openapi/instrument.yaml` (new) | Contract (§13) |
| `web/tests/e2e/gl/instrument-*.gl.spec.ts`, `web/tests/e2e/gl/creature-*.gl.spec.ts`, `web/tests/e2e/gl/instrument-fallback.spec.ts`, `web/tests/e2e/instrument-*.spec.ts`, `web/tests/e2e/creature-*.spec.ts`, `web/tests/e2e/layout/instrument.spec.ts`, `web/tests/e2e/mocks/instrument.ts` | Specs. The perf-gl project already matches `tests/e2e/gl/*.gl.spec.ts`; the gl-fallback project needs the one-line change below |
| `web/tests/fixtures/graph/instrument-*.json`, `creatures-*.json`, `k6-*.ndjson`, `make-instrument-fixtures.mjs`, `instrument-fixtures.test.ts` (new) | Deterministic fixtures |
| `desktop/tests/electron/packaged/instrument-*.spec.ts` (new) | Packaged-app GPU check |
| `scripts/fos/instrument/**` (new) | The look-dev sheet render, the approval check, the creature vector sync |
| `research/v3-canvas/lookdev/**` (new) | The sheet, the originality review and Brody's approval record |

**Declared touches outside its folders** (each one small, named here so parallel agents can see them):

| File | The change, and nothing else |
|---|---|
| `desktop/backend-go/internal/founderos/founderos.go` | One wiring line: wrap the OE client in `brainevents.Observe(...)` and mount the K6 route |
| `desktop/backend-go/internal/founderos/agent_tools.go` | Two lines: `brainevents.WithActor(ctx, agentID, runID)` where agent tool calls are dispatched, so reads carry their agent |
| `web/tests/visual/budgets.ts`, `budgets.json`, `routes.ts`, `probes/idle.test.ts` | Let a route's stage be a selector matching several elements (union of boxes), add the `/brain` stage row, and add the Instrument stage and the creature layer to C's `/work` row (C-88 writes that row in P1; B-68 extends it in P3) |
| `web/src/graph/scene/easing.ts` | Bake `--ease-instrument` into the LUT (B-26) |
| `web/playwright.config.ts` | Widen the `gl-fallback` project's `testMatch` from `brain-fallback` to `(brain\|instrument)-fallback` (B-13). C and M also touch this file for their own projects |
| Files outside A's folders that import `web/src/avatars` (2.1 callers in Home, notifications and Chat) | The import path changes to `web/src/creatures`, and nothing else (B-54). A moves its own callers |

**Must not touch:**
- `web/src/canvas/**` and `web/src/modules/work/**` (C; B registers renderers through C's renderer-slot API only), and `web/src/modules/agents/**`, the Conductor and dispatch code (A; A composes B's components and drives the creature layer through its public API).
- `web/src/components/ui/**` and the glass library repo (requests only, §11); `contracts/**` and `spec/v3/CONTRACTS.md` (the coordinator; B proposes in §14).
- `web/src/graph/engine/**` and `web/src/graph/layout/{skills-*,blueprint,team}.ts` (still used by Skills, Blueprint and Home), the M07 Ask prompt and citation rules, the OE client's interface in `internal/founderos/oe`, and every upstream file.

---

## 3. What stays from 2.1, what goes

**Kept:** the WebGL2 engine and its gate (W06-01 to W06-12): the scene model, the CPU hit grid, the one-byte state buffer, the easing LUT, the Canvas 2D fallback, the test hooks, the layout worker, `observeTokens`, `useReducedMotionNow`. The Go graph service, the `brain` and `brain_core` views, the department mapping (D17), files placement (D18), Recently learned, Coverage and Engine health. The page's sections below the stage, `Cmd K`, and the screen-reader table.

**Dropped on purpose:** W06's glass core orb, radial glow, seat washes, node glow, idle particles and `?kgBloom` (Instrument has no gradients, haze or glow); `--ease-spring` and `--ease-enter` inside the Brain and creatures (one curve, SPEC §3.4); W05's 12 SVG characters, accessories and 64-sprite cap; and `05`'s "colony" look (nebula, glass marble finish, halos, glowing motes, glow beads). `05`'s engine plan, real-event pulses, Replay, Calm and perf budget stay.

---

## 4. The Instrument visual system

### 4.1 Ground, ink and colour
- **Ground** `--in-ground`, a near-black alias of the kit's darkest ground, in both app themes (Q-B-5). **Ink** at three opacities: `--in-ink-100`, `--in-ink-56`, `--in-ink-24`, from the kit's light ink.
- **One signal accent,** `--in-signal`, used only for: the sweep arm, `needs_you`, the lock-on leader line's end dot, and live numerals while ingest runs.
- **Alert,** `--in-alert`, an alias of the kit's error token, used only for an `error` ring (Q-B-1).
- **Department colour** appears only as a 2 px stroke: the sector arc on the dial, the department root ring, and the tick segment in the Conductor's ring. Never a fill, never a glow.
- **No gradients, no haze, no glow, no `backdrop-filter` on the stage.** The creature's sphere shading is the one exception (D44).
- **Type:** the app's monospace face with tabular numerals for every numeral and bearing; tracked uppercase (0.18em) for departments and groups; sentence case for skills and documents.

### 4.2 Strokes and marks
- Every line is 1 px at device pixel ratio, pixel-snapped, except department strokes (2 px). **Dial ticks:** every 5°, 4 px long, `--in-ink-24`; every 45°, 10 px long, `--in-ink-56`, with a mono bearing numeral (`000`, `045` ... `315`) 8 px outside.
- **Orbit rings:** dashed 4 on, 4 off, `--in-ink-24`, with a 3 px tick every 15°.
- **Registration crosses:** at the four stage corners, inset 16 px, arms 12 px, `--in-ink-24`. They share FounderOS Blueprint's mark (Q-B-2).

### 4.3 Node shapes and states

Shape tells the type. Fill tells the state. All strokes are 1 px `--in-ink-100`.

| Shape | Type | Size at rest |
|---|---|---|
| circle | skill | 7 px |
| diamond | agent, only below the creature's smallest zoom level (§6.6) | 6 px |
| square | document | 3 to 5 px by degree |
| hexagon | source or connection | 9 px |

| Fill | State | Skill | Document | Source |
|---|---|---|---|---|
| hollow | idle | no run in flight | indexed | connected, not syncing |
| sweeping arc | running | a run in flight; real progress when the run reports it, else a 90° arc turning once per 1,200 ms | being ingested (`ingest.progress` done/total) | syncing (done/total) |
| solid | done | last run finished ok within 24 h | written in the last 7 days | synced within 24 h |
| notched | needs you | a run waiting on approval; the notch is a 60° gap at 12 o'clock, `--in-signal` | ingest failed with a real error | needs reauth |
| dashed | disabled | draft or disabled | excluded from the index | not configured (Set up link on lock-on) |

---

## 5. The three levels

All geometry is relative to `R = 0.42 · min(stageW, stageH)`, centred, as W06 tested. Phones use `R = 0.40 · w`.

### 5.1 Level 1: the dial (rest)

| Ring | Radius | Contents |
|---|---|---|
| Core ring | 0.16R | A 1 px ring with 72 inner ticks. The Conductor creature sits in it (52 px at 1440×900). Under the Conductor: the live document count, mono 13 px ("5,887"), and "DOCUMENTS" tracked 10 px |
| Sources | 0.26R | Source hexagons, evenly spaced from bearing 000, each with a mono count on lock-on |
| Agent orbit | 0.40R | Dashed ring. Each department's creatures sit in its sector: 20 px, the lead 28 px, two staggered rows (0.38R and 0.43R) when there are more than 3 |
| Skill orbit | 0.56R | Dashed ring. Skills as circles, at most 8 per department at rest, then a "+N" numeral |
| Document band | 0.64R to 0.86R | Density bands (§5.3) |
| Dial | 0.92R to 1.00R | The bearing ring, 5° and 45° ticks, department sectors as 2 px arcs at 0.96R with 1 px hairline separators |
| Labels | 1.05R | "SALES" tracked uppercase 12 px, then a mono line "045 · 042 SKILLS · 1,204 DOCS", always upright |

- **Sectors** are equal: `360° / N`, the first centred on bearing 180 (6 o'clock), clockwise by department `position`. Each sector's centre bearing is its numeral.
- **Edges at rest:** agent to skill only, 1 px `--in-ink-24`. No document edges at rest. Read edges appear on lock-on.
- **Node budget at rest:** about 8 × (6 + 8) agents and skills, plus 8 × 12 bands, plus sources, about 230 instances; the band field adds no per-document instances until zoom.

### 5.2 Level 2: the department tree

Reached by clicking a sector, a department label, or a creature's department with Enter. The structure is SkillTree's, drawn as Instrument (frames `02` and `04`):
- **Root** at bottom centre, 0.10 · stageH above the bottom edge: a 2 px ring in the department colour, 32 px, with the bearing numeral inside.
- **Depth 1:** the department's agents as creatures (28 px). **Depth 2:** skill groups (2.1 W07's groups), each a tracked uppercase label with "4 SKILLS" in mono. **Depth 3:** skills as circles with sentence-case labels. Layout is M07's `treeLayout` with bands `[0.86, 0.76, 0.50, 0.28]`, sibling gap at least 48 px, every hop within 45°.
- **Ghost watermark:** the department name in the display face, uppercase, `clamp(96px, 12vw, 180px)`, drawn as a 1 px outline at `--in-ink-24`, centred at 0.45 · stageH. Outline only, never a fill.
- **Orbit rings:** three dashed rings centred on the root at the band radii, with 3 px ticks every 10°.
- **Neighbours peek at the edges:** the previous and next departments by bearing, their roots and creatures at alpha 0.24, clipped 40% off-stage, each with a chevron (12 px) and a vertical tracked label. A chevron, ← or → rotates to that neighbour (§7.6).
- **Back:** an "All departments" plate top left, and Esc.
- **Skill card** from the left (§7.7).

### 5.3 Level 3: the document field

Reached by clicking the core ring. Documents sit **on the same dial:** bearing = the document's department sector (unmapped documents take the core's own narrow sector at bearing 000, labelled "UNMAPPED"); radius = age, newer further out.
- **Radius:** `r = 0.20R + 0.72R · (1 − clamp(ln(1 + age_days) / ln(366), 0, 1))`. A document modified today sits at 0.92R; one a year old or more at 0.20R.
- **Bearing within a sector:** a seeded hash of the id spread over 84% of the sector width.
- **Density bands:** each sector is split into 24 radial bins. A bin draws as an arc segment whose stroke is 1, 2, 3 or 4 px by count quartile across the workspace, in `--in-ink-24`, `56` or `100` by the share of documents written in 7 days. Bands, not dots, until zoom.
- **Zoom** (L3 only): pinch or Ctrl+wheel, 1× to 8×, and + and − plates. Plain wheel still scrolls the page (W06-28 holds). A bin resolves into squares when its arc length per document reaches 4 px on screen, with a 2 px crossfade band so nothing pops.
- **The honest cap:** a plate bottom left, "1,000 most linked of 8,169 · Show all". Show all draws every document as bands and resolves squares only inside the viewport, at most 1,000 squares at once; the plate then reads "All 8,169 · Show most linked". Never a rounded or invented number.
- **Creatures and skills** stay in place at alpha 0.24. The Conductor stays in the core.

---

## 6. Creatures

### 6.1 One shader, three outputs
`web/src/creatures/glsl.ts` is the one source of truth (`05` §4.1, option A):
1. **Live in the Brain,** as an engine program reading the existing state buffer.
2. **Live in the creature layer** (§6.9) for the Agents hero, bench, perches and flights.
3. **Baked** to an ImageBitmap atlas for every DOM surface and the Canvas 2D fallback.

### 6.2 Shading
Per fragment, inside one instanced quad (`05` §4.2): discard beyond the unit disc with `fwidth` antialiasing; normal `n = (p, sqrt(1 − p·p))`; wrap diffuse from a fixed upper-left key light; a two-tone ambient (the body hue above, 0.06 darker below); fake occlusion `0.85 + 0.15·n.y`; a rim `pow(1 − n.z, 3)` at 0.35 in the body hue; the **rounded-rectangle window highlight** upper left. Finish: satin only (Q-B-4). No halo, no glow, no bloom.

### 6.3 Eyes
- Two stroke SDFs at yaw ±0.32 rad, pitch +0.12 rad, stroke `0.055r`, half-width `0.16r`, drawn in `--in-ink-100` as flat light. No glow.
- Curvature `k`: positive is `^`, zero a flat line, negative `◡`. `open` morphs the stroke into a dot.
- Eyes slide over the surface and foreshorten with gaze; the sphere never rotates, squashes or stretches (`05` Q5, strict). Only a uniform breathing scale and translation hops.

### 6.4 The 8 states (K7 `AgentState`)

Body colour is the department hue and **never** changes with state (K7, D44). State lives in the eyes and the ring under the creature. The ring is a 1 px ellipse at 0.30r below the body, using §4.3's fill language.

| K7 state | Eyes | Ring | Motion | Still pose (Calm, reduced motion) |
|---|---|---|---|---|
| `idle` | `^ ^` (k +0.5) | hollow, `--in-ink-24` | breathe ±2% over 4,200 ms, blink every 3 to 7 s (90 ms), gaze | `^ ^` centred |
| `asleep` | `◡ ◡` (k −0.4) | hollow, `--in-ink-24` | breathe over 7,000 ms, no blink, no gaze | `◡ ◡` |
| `talking` | `^ ^` hopping 1 to 2 px at the token cadence | hollow `--in-ink-100`, one 1 px echo ring expanding 1.0 to 1.4r every 600 ms | eye hop, echo | `^ ^` raised 1 px, one static echo |
| `working` | flat lines (k 0), low, on the work | sweeping arc, real progress where known | arc turns, gaze on the target | flat lines, arc parked at 45° |
| `needs_you` | `• •` open dots, at the viewer (the only open eyes) | notched, `--in-signal` | a 4 px hop every 2,400 ms | `• •` facing forward |
| `error` | `> <` (k +0.8, tilt ±35°) | solid, `--in-alert` | eyes snap in 120 ms, then still. No shake | `> <` |
| `done` | `^ ^` deep (k +0.8) | solid, `--in-ink-100` | one 6 px hop up and down over 240 ms | `^ ^` deep |
| `disabled` | flat lines, centred | dashed, `--in-ink-24` | none | the same |

- **2.1's `needs_setup`** maps to `disabled` with the reason on the plate and a Set up link (CP-B-4). **`archived`** agents are not drawn on the dial; they stay in lists as `disabled`.
- **Morphs** between states take 160 ms on the one curve. A state change is one byte in the state buffer.
- **No idle behaviour borrows another state's signature:** idle never dozes and never shows an arc.

### 6.5 Gaze

| Situation | The creature looks at |
|---|---|
| Default | Outward along its sector bearing, 0.1 rad up |
| A `knowledge.read` or `.write` in flight | The document or band the pulse runs to |
| Called by the Conductor (K7 `dispatch.proposed` to it) | The core |
| Pointer within 120 px | The pointer (at most 16 creatures updated per frame, nearest first) |
| A sibling locked on | That sibling, so the department turns to look |
| Conductor, idle | The viewer |

Gaze clamps to ±0.45 rad and eases over 180 ms on the one curve, computed in the vertex shader from `(from, to, t0)`. The CPU writes only when a target changes.

### 6.6 Zoom levels

Chosen per instance in the vertex shader from `radius × camera scale × dpr`, with a 2 px crossfade band on each threshold.

| On-screen radius | Drawn |
|---|---|
| under 3 px | the agent diamond (§4.3), 1 px stroke in the department colour. No sphere |
| 3 to 6 px | the sphere shading, no eyes |
| 6 to 10 px | the sphere and eyes as plain arcs; no gaze, no blink |
| 10 to 20 px (rest) | the full rig: gaze, blink, state eyes, ring |
| over 20 px (lock-on, L2, hero) | plus the window highlight at full strength and the name in a plate |

### 6.7 Colour
- **Hue anchor:** the department's `--kg-dept-N` token (D17 mapping, `colour_token`).
- **Body:** OKLCH from the anchor, L 0.74 to 0.82 and C 0.10 to 0.15 on the Instrument ground; hue ±10° and L ±0.04 from the creature seed (`fnv1a32`). Siblings, not twins.
- **Override:** the owner picks one of 6 swatches in the department family. No free picker.
- **The Conductor:** a pearl body (L 0.93, C 0.015), circled by a ring of ticks at 1.25r. The ticks in each department's arc of bearing are that department's colour, 2 px, so the Conductor carries every department on the dial's own bearings. The ring is static. This replaces `05`'s iridescent rim (Q-B-11).
- **Built-in agents** (Studio and others) use the kit's neutral `--g-cat-*` tokens.
- **Contrast:** eye against body at least 3:1, ring against ground at least 3:1, for every department token.

### 6.8 Originality guardrails (`05` §4.7, kept)
- No dark or black bodies (L never below 0.60). No vertical bar or oval eyes. No two-tone hemisphere or visor (the adjacent product's mascot).
- No blob, no colour change with state, no accessories. No limbs, feet, blush, mouth, tongue, fur, hair, skirt, band or teardrop point. Never pink by default; never star-shaped.
- Signature traits, all three always present: the window highlight, the light stroke eyes, the ring.
- Humans are never creatures (Q-B-10). A creature always means AI.

### 6.9 The creature layer and DOM surfaces
- **`creatures/layer.ts`:** one page-level WebGL2 canvas (pointer-events none) that draws every live creature outside the Brain: the Agents hero (A), the bench (A), perches and flights (A drives them from K7). It tracks host rects with ResizeObserver, reads them once per frame, and sits above window content and below popovers, sheets, modals and toasts (W03 layer scale).
- **Public API for A:** `mount(host, agent, size)`, `setState(agentId, state)`, `setGaze(agentId, target)`, `fly(agentId, fromRect, toRect, opts) → Promise`, `perch(agentId, windowId)`, `release(agentId)`. `perch` lines several creatures on one window up leftward along its top edge, 4 px apart. Flights use the one curve, a cubic arc with apex 18% of the chord, 650 to 900 ms by distance, at most 3 at once. Calm and reduced motion replace a flight with an instant cut (SPEC §3.4). **B draws; A decides when.** A flight is started only by A on `dispatch.accepted` (K7).
- **Test hook** (test builds only, stripped like `__kgStats`): `__creatureLayer.stats() → {flights, perches}`, the live counts, for A's flight tests (A-19, A-29).
- **Proxies:** an invisible `<button>` per creature with the accessible name ("Ledger, working") and `data-agent-avatar`, for clicks, focus and CR12's avatar exclusion. **`<Creature agent size state />`** for DOM: draws the baked atlas frame (4 frames per state at 64 px and 128 px). At most 40 animate at once on a page (W05's `MAX_IDLE_LOOPS`); the rest hold frame 0. Sizes follow the kit `avatar` frame: 24, 32, 40, 48, 64, plus a 128 px picker preview.
- **`<CreatureSvg>`:** the no-GPU and test fallback.

---

## 7. Motion

### 7.1 Rules
**One curve,** `--ease-instrument: cubic-bezier(.2,.7,.2,1)`, for every transition, with no springs, bounce or overshoot. **Durations:** UI 120 to 180 ms, camera 600 ms, rotation 900 ms, grow 40 ms per depth. **Calm and reduced motion:** every move is an instant cut (SPEC §3.4), ambient motion stops, and pulses become a 600 ms static highlight.

### 7.2 Hover: the crosshair
After a 40 ms intent delay: two 1 px hairlines through the node, each 2 × (node radius + 10 px) long with a 4 px gap at the centre, plus four 2 px ticks, `--in-ink-56`, fading in over 120 ms. The node's chain (core, sector, agent, skill) goes to full ink and the rest to alpha 0.24 in 150 ms. No scale change, no glow.

### 7.3 Lock-on: selection

| t (ms) | What happens |
|---|---|
| 0 to 120 | Four corner brackets (L shapes, 6 px arms, 1 px `--in-ink-100`) snap from 1.6× to 1.15× the node's box |
| 120 to 240 | A leader line draws from the top-right bracket: 16 px at 45°, then horizontal to the plate. Its end dot is `--in-signal` |
| 240 to 360 | The label plate fades in: a 1 px `--in-ink-56` outline on the ground, mono. Name, state ("WORKING · 63%"), last run ("LAST RUN 4D AGO") |

The plate flips to the left of the node when it would leave the stage. Lock-on replaces every glow halo. Esc or a click on empty ground releases it in 120 ms.

### 7.4 The sweep: live ingest only
- **Starts on `ingest.started`** and **stops on `ingest.finished`.** No other trigger exists. **The arm:** a 1 px `--in-signal` line from the core ring to the dial, with three trailing hairlines at −4°, −8° and −12° in `--in-ink-56`, `--in-ink-24` and `--in-ink-24`. Stepped, never a gradient.
- **Speed:** one turn per 3,000 ms, linear (a constant rotation, not a transition). **Ticks:** a node or band the arm passes gets a 4 px radial tick outside it for 240 ms.
- **Progress:** "INGEST 042 / 120 · UPLOADS" in mono under the document count, from `done` and `total`.
- **Stop:** the arm fades out at its bearing over 120 ms. Concurrent ingests share one arm and sum their counts.

### 7.5 Pulses: reads and writes
- A pulse is a **dash** 6 px long and 1 px wide in `--in-ink-100`, travelling the edge in 500 ms. Never a bead or a glow.
- `knowledge.read`: document (or band, or core) to creature. The creature looks at the source, then back. `knowledge.write`: creature to document; the square turns solid (written in 7 days) and a new document appears at its age radius.
- **Target:** the document square if drawn, else the department's band at its age radius, else the core ring.
- At most 32 at once; past 32 the queue collapses into the count numeral. OE `down` or `none`: no pulses. `snapshot`: no pulses, and the core shows the snapshot's age.

### 7.6 Rotate, dive and grow (L1 to L2)

| t (ms) | What happens |
|---|---|
| 0 to 120 | Lock-on brackets on the clicked sector (click feedback) |
| 0 to 900 | The dial turns the shortest way until the sector sits at 6 o'clock. Labels and numerals stay upright. Skipped when it is within 2° already |
| 600 to 1,200 | The camera dives to the department root at bottom centre (scale and translate together) |
| 900 to 1,200 | The dial, other sectors and bands fade to 0; the watermark, L2 orbit rings and neighbours fade in. The root and the clicked department's creatures stay visible throughout, so **no frame is blank** |
| from 1,020 | Grow: depth d starts at `1,020 + 40·d`. Each edge draws as a 1 px stroke over 120 ms, then its node's shape appears over 120 ms. Labels follow their node by 60 ms |

Without rotation, the dive runs 0 to 600 and growth starts at 420. Back to L1 reverses it: the tree folds depth-last at 40 ms per depth over 120 ms each, then the camera pulls out over 600 ms. The dial keeps its new bearing for the session. Moving to a neighbour in L2 pans sideways 600 ms, then grows.

### 7.7 The skill card (L2)
Clicking a skill: the camera pans to centre it 600 ms; at the same moment the card slides in from the left edge (translate −24 px to 0 and opacity, 180 ms). 360 px wide, inset 16 px; a bottom sheet below 1,000 px of stage width. Contents:
- breadcrumb (Sales › Lead sourcing), the skill name, its one-line job
- chips "Reads your brain" (when it reads OE) and "You've run this"
- "Run 63 times by your team · last run 4 days ago", from `fos_skill_runs`
- the last 5 runs, each with its state shape, agent creature (24 px atlas) and age
- Edit skill (a link to Skills), and a full-width **Start**

**Start** opens a chat scoped to that skill: in a canvas it asks C to open an `agent_chat` window with `props.skill_id` (A §3.11 reads it); on the page it goes to `/chat?skill=`. A owns the chat; B only hands off. The C call is `openWindow`, the name P §6.5 proposes; C's spec doesn't name it yet (reported).

### 7.8 Dive to the document field (L1 to L3)
Click the core ring: the core ring scales to 0.20R and becomes the field's inner edge over 600 ms; bands move from their L1 radii (0.64R to 0.86R) to their L3 radii (0.20R to 0.92R) with a delay of 0 to 120 ms by bin; creatures and skills fade to alpha 0.24 over 180 ms; the cap plate arrives at +420 ms. Back reverses in 600 ms.

### 7.9 Entrance and idle
- **Entrance** (first visit per session): the dial ring draws clockwise from bearing 180 over 600 ms; ticks follow; sectors' 2 px arcs draw at +300 ms; creatures and shapes appear breadth-first from the core at 40 ms per ring; settled by 1,200 ms. A repeat visit is a 180 ms crossfade.
- **Idle,** the only things that move: creatures breathe and blink (and gaze when the pointer is near), working arcs turn, and the sweep turns during real ingest. Nothing else drifts. Shapes, ticks and bands are still.

### 7.10 Replay the week
A Replay plate on the stage (L1 and L3) plays the last 7 days in 20,000 ms: documents appear at their age radius by `modified_at`, agents by hire date, and logged K6 events (§12, migration 332) replay as pulses at 30,000× real time with the date in mono top left ("TUE 08 DEC"). Pause, scrub and Esc. It reads only stored history. Calm plays it as 7 still frames, one per day.

---

## 8. Surfaces

| Surface | What B provides |
|---|---|
| `/brain` page | The Instrument stage as the first region (W06-24's box, minimum 560 px high), the ask pill and OE chip, and the 2.1 sections below (Ask, Recently learned, Files, Coverage, Engine health) unchanged. Levels deep-link as `/brain?level=department&d=<id>` and `/brain?level=documents` |
| `brain` window (K2) | `instrument/window/brain-window.tsx`, registered in C's renderer slot. Fills the window, no sections, an "Open page" plate. Props `{level, department_id}` (CP-B-6). Below 320 × 320 px it shows L1 with labels hidden and counts kept; below 200 px a frozen frame |
| `agents` window (K2) | `instrument/window/agents-instrument.tsx`: the Instrument frame of the Agents widget (the Conductor hero in a core ring with its department tick ring, the bench as creatures on a dashed orbit, state rings). A composes it with the thread and composer and owns their data |
| One live Brain per canvas | The focused or most recently focused `brain` window draws live; others draw their last frame as an ImageBitmap until focused. B's own WebGL contexts per page stay at 3 or fewer: one Brain, the creature layer, a transient bake. Terminals' contexts are C's `webgl` budget, which leaves room for B's (C-07) |
| Snapshot for C's LOD | The renderer's `capture()` hook in C's slot contract (C §3.9) returns the last drawn frame as an ImageBitmap, for when C downgrades a `webgl` window; the `Snapshot` component draws it |
| Guests (view) | A guest render mode with no run history, run ids or URIs on plates; the payload comes from `brain.GuestPayload`, served by B's `brain` guest resolver in M's registry (B-75; K5.5, CP-B-5) |

---

## 9. The look-dev sheet (P0, D58)

Rendered by `scripts/fos/instrument/lookdev.mjs` from the prototype page `/__instrument-lookdev` (test builds only), headless, frozen with `kgTime`, at 1440 × 900 and DPR 2, into `research/v3-canvas/lookdev/`:

| # | Frame |
|---|---|
| 1 | The dial at rest: 8 departments, 60 creatures, bands, Conductor in the core, registration crosses |
| 2 | Node shapes: 4 shapes × 5 states, at 1× and 3× |
| 3 | Lock-on at 0, 60, 120 and 360 ms, and the hover crosshair |
| 4 | The sweep at 0, 1,000 and 2,000 ms of a real fixture ingest |
| 5 | Mid-dive: rotation at 450 ms, dive at 900 ms, grow at 1,100 ms |
| 6 | L2 settled: watermark, orbit rings, neighbours with chevrons; and the skill card open |
| 7 | L3: bands with the honest cap, and the same field zoomed 4× with squares |
| 8 | Creatures: 8 K7 states × 8 department families, at 64 px |
| 9 | Creatures inside the dial at each zoom level (under 3, 5, 8, 16 and 40 px radius), and the Conductor at 52 px and at 200 px |
| 10 | Read and write pulses as dashes |
| 11 | Calm: the dial as a still |

Plus `sheet.png` (all of them on one page) and a 60 fps clip of frame 5's full sequence. The originality review (§6.8: a reverse image search on 6 creature renders) is recorded in `ORIGINALITY.md`; Brody's decision in `APPROVALS.md`.

---

## 10. Items

"perf-gl" is the 2.1 Playwright project (`tests/e2e/gl/*.gl.spec.ts`, headless Google Chrome on the real GPU, production build). Go tests run in `desktop/backend-go`. Fixtures are in `web/tests/fixtures/graph/`.

| ID | Item | Phase | Test that proves it |
|---|---|---|---|
| B-01 | Instrument tokens in `web/src/instrument/tokens.css` as aliases of kit tokens (§4.1, L-B-1), never raw hex; the no-raw-colour lint covers GLSL strings in `instrument/` and `creatures/` | P0 | vitest `web/src/instrument/tokens.test.ts`: every `--in-*` resolves to a kit token; the lint finds 0 raw colours |
| B-02 | Creature shader prototype: `creatures/glsl.ts`, `rig.ts`, and the `/__instrument-lookdev` page with sliders for light, hue and eye parameters (test builds only) | P0 | `web/tests/e2e/gl/creature-prototype.gl.spec.ts`: 200 creatures in 1 draw call, all 8 states render, GPU ≤ 2 ms; `web/tests/e2e/route-smoke.spec.ts` finds the page absent from a production build |
| B-03 | Fixtures from one seeded generator `make-instrument-fixtures.mjs`: `instrument-530.json` (+60 creatures), `instrument-1000.json` (+200), `creatures-1000.json` (stress), `docs-8169.json` (the cap), `k6-ingest.ndjson`, `k6-week.ndjson` | P0 | vitest `web/tests/fixtures/graph/instrument-fixtures.test.ts`: exact counts; two runs byte-identical |
| B-04 | The look-dev sheet, all 11 frames of §9, plus `sheet.png` and the clip | P0 | `web/tests/e2e/gl/lookdev-sheet.gl.spec.ts` renders every frame twice with identical hashes; files present in `research/v3-canvas/lookdev/` |
| B-05 | Originality review on 6 creature renders (§6.8) | P0 | `research/v3-canvas/lookdev/ORIGINALITY.md` with the 6 searches and results |
| B-06 | Approval gate: P3 Instrument work merges only with `APPROVALS.md` showing Brody's approval; prototype work continues meanwhile (D58) | P0 | `scripts/fos/instrument/approval-check.mjs` in the P3 gate; its vitest `approval-check.test.ts` fails on a missing or pending record |
| B-07 | Prototype perf read: the 1,000-node dial plus 200 creatures in the spike | P0 | `web/tests/e2e/gl/instrument-proto-perf.gl.spec.ts`; numbers to `test-results/instrument-proto.json` and a `BUILD-LOG.md` row (informs §15, not gating in P0) |
| B-08 | Shape program: instanced SDF circle, diamond, square and hexagon with the 5 state fills (§4.3), 1 px strokes at any DPR | P3 | vitest `web/src/graph/scene/gl/shapes-sdf.test.ts` (TS mirror: stroke width 1 px ± 0.1 at DPR 1, 2, 3); `web/tests/e2e/gl/instrument-shapes.gl.spec.ts` pixel snapshot of the 20-cell sheet |
| B-09 | Stroke program: ticks, dashed rings, arcs, separators, brackets, leader lines and the sweep as instanced pixel-snapped segments | P3 | `web/tests/e2e/gl/instrument-strokes.gl.spec.ts`: 1 px lines cover exactly 1 device pixel column at DPR 2; dashes 4 on, 4 off |
| B-10 | Band program: density arcs by quartile (§5.3) | P3 | vitest `web/src/instrument/layout/field.test.ts` (bins and quartiles); `instrument-bands.gl.spec.ts` snapshot on `docs-8169` |
| B-11 | Creature program in the engine, reading the state buffer; gaze and blink from `uTime` | P3 | `web/tests/e2e/gl/creature-engine.gl.spec.ts`: 200 creatures, 1 draw call, uniform writes ≤ 8 per idle frame |
| B-12 | Draw calls ≤ 7 per frame across strokes, shapes, bands, creatures, pulses and the sweep | P3 | `web/tests/e2e/gl/instrument-1000.gl.spec.ts` reads `__kgStats.drawCalls` ≤ 7 in every level |
| B-13 | Canvas 2D fallback for Instrument: shapes and strokes in 2D, creatures from the atlas; lost context switches within 1 frame, keeping the level and lock-on | P3 | vitest `web/src/instrument/canvas2d.test.ts`; `web/tests/e2e/gl/instrument-fallback.spec.ts` (gl-fallback project, once its `testMatch` is widened, §2) shows `data-renderer="2d"` |
| B-14 | Test hooks extended: `__kgStats.level`, `sweepActive`, `creatures`, `pulses`, `blankFrames`; `?kgLevel=` | P3 | vitest `web/src/graph/scene/test-hooks-stripped.test.ts` still finds 0 hook strings in a production `dist` |
| B-15 | `instrument/layout/dial.ts`: §5.1 geometry, pure | P3 | vitest `dial.test.ts`: N = 1, 2, 8, 12, 16 at 1440×900, 1280×800, 390×844; sectors equal within 0.001 rad, first centred on 180°; labels upright with ≥ 8 px to spare at 560 px height; no overlaps (gap ≥ 3 px) |
| B-16 | `instrument/layout/tree.ts`: §5.2 on `treeLayout` | P3 | vitest `tree.test.ts`: sibling gap ≥ 48 px, hops ≤ 45°, root at bottom centre, deterministic by id |
| B-17 | `instrument/layout/field.ts`: bearing by sector, radius by age (§5.3) | P3 | vitest `field.test.ts`: age 0 at 0.92R, 365 days at 0.20R, unmapped at bearing 000, 1,000 documents in ≤ 8 ms in Node |
| B-18 | The honest cap plate and Show all (§5.3) with the true total from `brain_core` meta | P3 | `web/tests/e2e/instrument-cap.spec.ts`: "1,000 most linked of 8,169"; Show all flips the copy and squares stay ≤ 1,000 |
| B-19 | Dial visuals: ticks, 45° numerals, sector arcs, separators, mono labels with counts | P3 | `web/tests/e2e/gl/instrument-visual.gl.spec.ts` snapshots at `kgTime` 0 and 4,000 |
| B-20 | Core ring with the live document count and the Conductor seated (§5.1, §6.7) | P3 | `web/tests/e2e/instrument-core.spec.ts`: the count equals `pages_total` and ticks up by `CountUp` on `knowledge.write`; each OE state shows its 2.1 copy and Set up link |
| B-21 | Orbit rings, registration crosses and source hexagons | P3 | `instrument-visual.gl.spec.ts` (same file, crosses case) |
| B-22 | State fills from real data for skills, documents and sources (§4.3) | P3 | vitest `web/src/instrument/state-fill.test.ts`: one case per cell of the table |
| B-23 | No gradients, haze or glow: GLSL lint forbids `exp(` falloff and gradient helpers outside `creatures/glsl.ts`; ground pixels are flat | P3 | vitest `web/src/instrument/no-glow.test.ts`; `instrument-visual.gl.spec.ts` asserts ground variance 0 outside drawn strokes |
| B-24 | Department colour only as a 2 px stroke | P3 | `instrument-visual.gl.spec.ts` samples every pixel in a department hue and finds no run wider than 2 device px × DPR outside creatures |
| B-25 | Phone: below 600 px, numerals only on labels, no neighbours in L2, card as a bottom sheet | P3 | layout test `web/tests/e2e/layout/instrument.spec.ts` at 390×844 and 430×932 |
| B-26 | One curve: `--ease-instrument` baked into the LUT; `instrument/` and `creatures/` reference no other easing token | P3 | vitest `web/src/graph/scene/easing-lut.test.ts` (new case, max error ≤ 0.002); vitest `web/src/instrument/one-curve.test.ts` greps sources |
| B-27 | Hover crosshair (§7.2) | P3 | `web/tests/e2e/gl/instrument-motion.gl.spec.ts` hover case: hairlines present at 120 ms, chain alpha 1.0, others 0.24 ± 0.02 |
| B-28 | Lock-on: brackets 120 ms, leader, plate (§7.3) | P3 | `instrument-motion.gl.spec.ts` lock-on case samples 0, 60, 120, 240, 360 ms; bracket scale 1.15 ± 0.01 at 120 ms |
| B-29 | Rotate-to-six: 900 ms, shortest way, upright labels, no overshoot | P3 | `instrument-motion.gl.spec.ts`: seat 7 of 8 to 6 o'clock turns 45° not 315°; the angle never passes its target; label rotation stays 0 |
| B-30 | Camera dive 600 ms (L1 to L2, L1 to L3) | P3 | `instrument-motion.gl.spec.ts` samples camera scale at 0, 300, 600 ms against the curve within 0.02 |
| B-31 | Breadth-first grow, 40 ms per depth, each edge before its node | P3 | `instrument-motion.gl.spec.ts`: depth d's first node alpha > 0 only after its edge is fully drawn, and its start is `t0 + 40·d` ± 16 ms |
| B-32 | No blank frame in any level change | P3 | `web/tests/e2e/gl/instrument-no-blank.gl.spec.ts` steps `kgTime` by 16 ms through every transition; `__kgStats.blankFrames` is 0 and every frame has ≥ 1 instance at alpha ≥ 0.24 |
| B-33 | L2 extras: outline watermark, orbit rings, neighbours with chevrons, ← and → | P3 | `web/tests/e2e/instrument-levels.spec.ts`: chevron and arrow keys move to the right neighbour; Esc returns to L1 |
| B-34 | Skill card with run history and Start (§7.7) | P3 | `web/tests/e2e/instrument-card.spec.ts`: history matches `fos_skill_runs` from the mock; Start calls C's `openWindow` with `agent_chat` and `skill_id` in a canvas, and routes to `/chat?skill=` on the page |
| B-35 | L3 dive, zoom 1× to 8×, bands resolving to squares | P3 | `instrument-levels.spec.ts` L3 case; `instrument-motion.gl.spec.ts` checks no square pops (crossfade band) |
| B-36 | The sweep runs only between `ingest.started` and `ingest.finished` | P3 | `web/tests/e2e/gl/instrument-sweep.gl.spec.ts`: replaying `k6-ingest.ndjson` sets `sweepActive` only inside the window; 60 s idle with no events keeps it false |
| B-37 | Read and write pulses as dashes, mapped to document, band or core | P3 | vitest `web/src/instrument/pulse-target.test.ts`; `instrument-motion.gl.spec.ts`: 40 events give ≤ 32 concurrent, 0 long tasks |
| B-38 | Calm and reduced motion: instant cuts, no ambient motion, pulses as 600 ms highlights; Calm persisted per user (migration 331) | P3 | `web/tests/e2e/gl/instrument-calm.gl.spec.ts`: after settle, `__kgStats.frames` constant over 2 s, each creature in its still pose, both with Calm and with `prefers-reduced-motion` |
| B-39 | Replay the week (§7.10) from the event log and `modified_at` | P3 | `web/tests/e2e/instrument-replay.spec.ts`: 20,000 ms run, the date plate steps through 7 days, pause and scrub work; Calm shows 7 stills |
| B-40 | Entrance and repeat-visit crossfade (§7.9) | P3 | `instrument-motion.gl.spec.ts` entrance case: settled by 1,200 ms |
| B-41 | Idle restraint: only creatures, working arcs and an active sweep move | P3 | `instrument-visual.gl.spec.ts`: two idle frames 500 ms apart differ only inside creature and arc boxes |
| B-42 | `creatures/rig.ts` and `state.ts`: K7 state to eye and ring parameters (§6.4), blink schedule by seed, morph 160 ms | P3 | vitest `web/src/creatures/rig.test.ts`: one case per state; blink deterministic by seed; no state shares another's eyes and ring pair |
| B-43 | Gaze rules (§6.5), clamped ±0.45 rad, 180 ms | P3 | vitest `web/src/creatures/gaze.test.ts`; `creature-engine.gl.spec.ts` pointer case updates ≤ 16 creatures per frame |
| B-44 | `creatures/palette.ts`: OKLCH families, seed variance, swatches, Conductor pearl; body never depends on state | P3 | vitest `palette.test.ts` (same body for all 8 states, L ≥ 0.60); `contrast.test.ts` (eye/body ≥ 3:1, ring/ground ≥ 3:1, every token) |
| B-45 | Zoom levels with crossfade bands (§6.6) | P3 | vitest `web/src/creatures/lod.test.ts`; `creature-engine.gl.spec.ts` snapshots at 2, 5, 8, 16, 40 px |
| B-46 | The Conductor in the core with its department tick ring | P3 | `instrument-visual.gl.spec.ts` Conductor case: each tick arc's hue equals its department token |
| B-47 | Atlas bake in a worker with OffscreenCanvas | P3 | vitest `web/src/creatures/bake.test.ts`: same input same hash; 1,000 agents fit 4096 px; frame 0 equals the still pose; all agents × 8 states × 4 frames at 64 px in ≤ 120 ms (`creature-bake.gl.spec.ts`) |
| B-48 | `<Creature>` and the `<AgentAvatar>` shim in `web/src/avatars/index.ts` re-exporting creature-backed versions with the 2.1 API | P3 | `web/tests/e2e/creature-everywhere.spec.ts`: roster, chat, notifications and Home show creatures, never initials or 2.1 characters |
| B-49 | `<CreatureSvg>` fallback | P3 | vitest `web/src/creatures/creature-svg.test.tsx` renders all 8 states |
| B-50 | The creature layer, its API for A and the `__creatureLayer.stats()` hook (§6.9) | P3 | `web/tests/e2e/gl/creature-layer.gl.spec.ts`: 3 flights while the Brain idles stay inside §15; proxies are tabbable with names; a flight never starts without a `dispatch.accepted` in the mock stream; under Calm a flight is a cut; `stats()` counts match the drawn flights and perches; vitest `web/src/graph/scene/test-hooks-stripped.test.ts` finds no `__creatureLayer` in a production `dist` |
| B-51 | Originality checks in code: no body L below 0.60, no open eyes outside `needs_you`, no accessories, eyes are strokes | P3 | vitest `web/src/creatures/originality.test.ts` over every family and seed in `vectors.json` |
| B-52 | Migration 330: creature seeds from 2.1 avatar choices; the default rule shared by Go and TS | P3 | Go `go test ./internal/founderos/agents -run 'TestCreatureSeedFromAvatar\|TestCreatureDefaultVectors\|TestCreatureSwatchRange'`; vitest `web/src/creatures/vectors.test.ts` on the same vectors |
| B-53 | Swatch picker (6 per family, plus Reset) replacing `AvatarPicker` (SPEC CR44; A-36 moved here); manager and up write, as 2.1 W05's picker did; members read; a 390 px drawer on phones | P3 | `web/tests/e2e/creature-picker.spec.ts › choose and persist`, `› reset`, `› member sees no edit`, `› 390 drawer`; `go test ./internal/founderos/agents -run TestCreatureRoleMatrix` |
| B-54 | Delete `web/src/avatars/**` once no import remains | P3 | vitest `web/src/creatures/no-avatars.test.ts`: 0 imports of `avatars/` outside the shim, then the folder is gone |
| B-55 | K6 endpoint `GET /api/v1/fos/brain/events`: SSE, workspace-scoped, heartbeat every 15 s, no replay on reconnect | P3 | `go test ./internal/founderos/brainevents -run 'TestSSEShape\|TestSSEWorkspaceScoped\|TestSSENoReplay\|TestSSEHeartbeat'`; tenancy suite row |
| B-56 | OE client decorator: `knowledge.read` when a brain tool call by an agent completes (search, read, ask, with `op` and `count`); actor from `WithActor` | P3 | `go test ./internal/founderos/brainevents -run 'TestReadOnToolCallComplete\|TestReadCarriesAgentAndRun\|TestNoReadOnFailedCall\|TestAllOECallsDecorated'` |
| B-57 | `ingest.started`, `.progress`, `.finished` (with `ingest_id`) and `knowledge.write` (`ingest`, `session_commit`) from the real pipeline, in order | P3 | `go test ./internal/founderos/brainevents -run 'TestIngestEventOrder\|TestWriteOnIndexedOnly\|TestSessionCommitWrite'` |
| B-58 | `node.added` and `node.removed` from the 60 s refresh diff and from FounderOS's own ingests; one `graph.changed {added, removed}` instead when a diff changes more than 50 nodes (K6, CP-B-3); the first refresh after a restart sets the baseline and emits nothing | P3 | `go test ./internal/founderos/brainevents -run 'TestNodeEventsFromDiff\|TestGraphChangedOver50\|TestNoNodeEventsOnBaseline'` |
| B-59 | Coalescing: `knowledge.*` per agent per 250 ms, `ingest.progress` per `ingest_id` per 250 ms (K6, CP-B-1); honest: no event without a real operation | P3 | `go test ./internal/founderos/brainevents -run 'TestCoalesce250\|TestProgressCoalescePerIngest\|TestIdleSixtySecondsSilent'` |
| B-60 | Demo workspaces emit the same types from their fakes | P3 | `go test ./internal/founderos/brainevents -run TestDemoFakesEmitK6` |
| B-61 | Event log (migration 332): every emitted K6 event stored 7 days, at most 50,000 rows per workspace, pruned hourly; `GET /api/v1/fos/brain/replay` | P3 | `go test ./internal/founderos/brainevents -run 'TestEventLogRetention\|TestReplayWindowSevenDays\|TestReplayTenancy'` |
| B-62 | `FOS_BRAIN_EVENTS=off`: the endpoint answers `503 unavailable`, the stage shows "Live events off" and draws no pulses or sweep | P3 | `go test ./internal/founderos/brainevents -run TestBrainEventsOff`; `web/tests/e2e/instrument-events-off.spec.ts` |
| B-63 | K6 conformance: one fixture ingest gives `ingest.*` then `knowledge.write`; 60 s idle gives nothing; a refresh of 60 nodes gives one `graph.changed` | P3 | `contracts/conformance` K6 checks pass against a fresh server in the P3 gate (`conformance-report.json`) |
| B-64 | `/brain` page with the Instrument stage and the 2.1 sections; level deep links | P3 | `web/tests/e2e/instrument-page.spec.ts`; layout test `web/tests/e2e/layout/instrument.spec.ts` at 1440×900 and 1280×800 |
| B-65 | `brain` window renderer in C's slot, with size steps and "Open page" | P3 | `web/tests/e2e/instrument-window.spec.ts` at 320×320, 199×199 and 900×700 |
| B-66 | `agents` window Instrument frame for A to compose | P3 | `web/tests/e2e/instrument-agents-window.spec.ts`: Conductor hero, bench orbit, state rings from a K7 mock |
| B-67 | One live Brain per canvas, frozen frames for the rest, `capture()` for C's LOD, B's contexts ≤ 3 | P3 | `web/tests/e2e/gl/instrument-canvas.gl.spec.ts`: 3 brain windows give 1 live renderer and `getContextCount()` ≤ 3 |
| B-68 | Flicker harness named stage (2.1 CR12, CR24): `[data-fos-stage="instrument"]` on the page stage and on `brain` and `agents` windows; a route's stage may match several elements; creature proxies carry `data-agent-avatar` | P3 | `web/tests/visual/compositor.vis.ts` passes on `/brain` and on `/work` with both windows and the layer on; `web/tests/visual/probes/idle.test.ts` new case for a multi-element stage |
| B-69 | Keyboard and screen readers: one tab stop per stage; arrows move between sectors and nodes; Enter dives; Esc ladder (lock-on, card, level, home); the screen-reader table follows the level | P3 | `web/tests/e2e/instrument-keys.spec.ts`; axe on `/brain` with 0 serious or critical |
| B-70 | The full §15 budget in perf-gl on the page and in a canvas window | P3 | `web/tests/e2e/gl/instrument-1000.gl.spec.ts`, `instrument-530.gl.spec.ts`, `creature-stress.gl.spec.ts` (logged); `test-results/instrument-perf.json` and a `BUILD-LOG.md` row |
| B-71 | Packaged app: WebGL2 on a hardware renderer, creature program compiled, a frozen frame drawn | P3 | `desktop/tests/electron/packaged/instrument-gpu.spec.ts` with `FOS_HIDE_WINDOW=1` |
| B-72 | Contract: `instrument.yaml`, bundle, `api:gen`; every new route on the route firewall and in the tenancy suite | P3 | `go test ./internal/founderos/brainevents -run 'TestInstrumentShapes\|TestBInstrumentRoleMatrix'`; `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff |
| B-73 | Prefs (migration 331): Calm, Show all, last level per user per workspace | P3 | `go test ./internal/founderos/brainevents -run TestInstrumentPrefsPerUser`; `instrument-calm.gl.spec.ts` reload case |
| B-74 | Visual review set for Brody after P3: 10 frames over the full L1 to L2 to L3 path, idle, sweep and Replay, at 1440 px | P3 | `web/tests/e2e/gl/instrument-review.gl.spec.ts` writes `research/v3-canvas/lookdev/p3/`; `BUILD-LOG.md` row |
| B-75 | The `brain` guest resolver (`share.RegisterGuestResolver("brain", …)`, M §5.4): content is `brain.GuestPayload` (the current graph, no run history, run ids or URIs); live events reduced per K5.5 (CP-B-5) | P4 | `go test ./internal/founderos/brainevents -run 'TestBrainGuestPayloadStripsRunsAndURIs\|TestBrainGuestEventsReduced'`; S's projection property test (S-SH-05) includes K6 frames | M-30 |

**Count:** 75 items, B-01 to B-75. B-01 to B-07 are P0. B-75 is P4. Every other item is P3 and waits on B-06.

---

## 11. Kit items and library requests

Kit items used: `card`, `item`, `badge`, `button` and `sheet` for the skill card; `radio-group` and `popover` for the swatch picker; `typography` mono styles for numerals. The Ask pill, OE chip and sections are unchanged from W06. The stage itself is engine code.

**Requests** (logged in `BLOCKERS.md` until they land; each blocks only the items named):
- **L-B-1 Instrument tokens.** `--in-ground`, `--in-ink-100`, `--in-ink-56`, `--in-ink-24`, `--in-signal`, `--in-alert`, `--in-stroke` (1 px), `--in-stroke-dept` (2 px), `--ease-instrument` (`cubic-bezier(.2,.7,.2,1)`), `--in-dur-ui` (150 ms), `--in-dur-lock` (120 ms), `--in-dur-camera` (600 ms), `--in-dur-rotate` (900 ms), `--in-step-grow` (40 ms). Until they land, `instrument/tokens.css` aliases kit tokens (SPEC §3.3). Blocks nothing.
- **L-B-2 `plate`.** A 1 px outlined label face on the ground: no frost, no radius above 2 px, mono slot, optional leader anchor. `card` carries frost and radius that Instrument forbids. Blocks B-28's final look; a local engine-drawn plate stands in.
- **L-B-3 `avatar` with a bitmap child.** The kit frame accepts an `<img>` today; the atlas hands an ImageBitmap. Blocks B-48's frame-stepping only; a blob URL stands in.
- **L-B-4 `--chart-7` and `--chart-8`** (2.1's L-W06-2), if still open. Blocks the 8-family row of frame 8 only.
- **L-B-5 Instrument department families.** Eight `--in-dept-1` to `--in-dept-8` tokens with hues spaced evenly (45°), the same in every accent, with dark-ground values on every ground (the stage is always dark, Q-B-5), and none pink. Until they land, `instrument/tokens.css` aliases the kit tokens Q-B-15 lists. Blocks nothing.

---

## 12. Data and migrations

Range 330 to 334. Every new `fos_*` table has RLS forced through `fos_apply_tenancy`, a `workspace_id`-led key or index (330's primary key is `agent_id`, with a `workspace_id` index) and a tenancy seed row. None of these tables is guest-readable, so none gets a `fos_share` policy.

`330_fos_agent_creatures.sql`:

```sql
-- B (spec/v3/workstreams/B-brain.md §6.7, B-52): an agent's creature.
-- No row means the default: seed from fnv1a32(agent_id), swatch null.
-- 2.1 avatar choices are carried over once; fos_agent_avatars stays, read-only, through 2.2.
CREATE TABLE IF NOT EXISTS fos_agent_creatures (
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    agent_id       uuid PRIMARY KEY REFERENCES fos_agents(id) ON DELETE CASCADE,
    seed           bigint NOT NULL CHECK (seed BETWEEN 0 AND 4294967295),
    swatch         smallint CHECK (swatch IS NULL OR swatch BETWEEN 0 AND 5),
    migrated_from  text CHECK (migrated_from IS NULL OR length(migrated_from) <= 80),
    chosen_by      text NOT NULL CHECK (length(chosen_by) BETWEEN 1 AND 128),
    chosen_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_agent_creatures_workspace ON fos_agent_creatures (workspace_id);
SELECT fos_apply_tenancy('fos_agent_creatures');
-- Carry over: Go computes the seed at first boot (one fnv1a32 shared with TS).
INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, swatch, migrated_from, chosen_by, chosen_at)
SELECT workspace_id, agent_id, 0,
       (substring(palette from '[0-9]+')::int % 6)::smallint,
       'avatar:' || "character" || ':' || palette || ':' || coalesce(accessory, ''),
       chosen_by, chosen_at
FROM fos_agent_avatars
ON CONFLICT (agent_id) DO NOTHING;
```

Go's `creature.Backfill` sets `seed` for rows with `migrated_from LIKE 'avatar:%' AND seed = 0`, once, idempotently (`TestCreatureSeedFromAvatar`).

`331_fos_instrument_prefs.sql`: `(workspace_id, user_id, calm bool NOT NULL DEFAULT false, show_all_docs bool NOT NULL DEFAULT false, last_level text CHECK (last_level IN ('dial','department','documents')), updated_at)`, primary key `(workspace_id, user_id)`.

`332_fos_brain_events.sql`: `(workspace_id, id uuid, type text CHECK (type ~ '^(knowledge|ingest|node)\.[a-z_]+$'), at timestamptz, agent_id uuid NULL, run_id uuid NULL, body jsonb CHECK (pg_column_size(body) <= 2048))`, primary key `(workspace_id, at, id)`. Pruned hourly to 7 days and 50,000 rows per workspace. It stores targets as node ids and URIs, never document content.

333 and 334 are reserved for B.

**Env:** `FOS_BRAIN_EVENTS` (`on` by default; `off` per B-62). `VITE_FOS_TEST_HOOKS` is unchanged. Both go in `.env.example` and `SETUP.md` in the item that reads them.

---

## 13. Contract (`docs/founderos/openapi/instrument.yaml`)

```yaml
/api/v1/fos/brain/events:              # K6, member read
  get:
    description: SSE on the workspace stream. Heartbeat 15 s. No replay; reconnecting clients refetch the graph.
    responses: { 200: text/event-stream, 503: { code: unavailable, reason: brain_events_off } }
    x-sse-events:
      - { event: knowledge.read,  schema: { $ref: contracts/brain/events.json#/$defs/knowledge_read } }
      - { event: knowledge.write, schema: { $ref: contracts/brain/events.json#/$defs/knowledge_write } }
      - { event: ingest.started,  schema: { $ref: contracts/brain/events.json#/$defs/ingest } }
      - { event: ingest.progress, schema: { $ref: contracts/brain/events.json#/$defs/ingest } }
      - { event: ingest.finished, schema: { $ref: contracts/brain/events.json#/$defs/ingest } }
      - { event: node.added,      schema: { $ref: contracts/brain/events.json#/$defs/node } }
      - { event: node.removed,    schema: { $ref: contracts/brain/events.json#/$defs/node } }
      - { event: graph.changed,   schema: { $ref: contracts/brain/events.json#/$defs/graph_changed } }

/api/v1/fos/brain/replay:              # member read; ?from=&to= within the last 7 days
  get:
    200: { events: [K6 event], nodes: [{ id, kind, department_id, modified_at }],
           agents: [{ id, department_id, hired_at }], truncated: bool }

/api/v1/fos/instrument/prefs:          # the caller's own row
  get: 200: { calm: bool, show_all_docs: bool, last_level: dial|department|documents|null }
  put: body: same, all optional; 200: the row

/api/v1/fos/agents/{id}/creature:      # member read; manager and up write (as 2.1 W05); SPEC CR44
  get: 200: { seed: int, swatch: 0..5|null, hue_family: string, source: default|chosen|migrated }
  put: body: { swatch: 0..5|null }; Idempotency-Key; 200: as get
```

**K6 emission (Go is the only caller of OptimalEngine):**
- `knowledge.read`: the decorator, after a successful search, read or ask made under an actor context. System reads (the 60 s graph refresh, Coverage) carry no actor and emit nothing, because nothing read on an agent's behalf.
- `knowledge.write`: on `indexed` for an ingest, and on a successful session commit.
- `ingest.*`: from `brain/ingest.go` and the connector ingest jobs; `total` is the number of items in the job.
- `node.*`: from the refresh diff and FounderOS's own ingests; `graph.changed` instead when one diff changes more than 50 nodes.
- Coalescing: `knowledge.*` per agent per 250 ms, `ingest.progress` per `ingest_id` per 250 ms (K6). Events carry K6's shape exactly; the schema check runs on every emitted frame in tests.

**Web:** `node.*` and `graph.changed` invalidate `['graph', 'brain']` and `['graph', 'brain_core']`; `knowledge.*` and `ingest.*` feed the pulse queue and the sweep directly, with no refetch.

---

## 14. Contract proposals (outcomes)

| # | Section | Proposal | Why | Outcome |
|---|---|---|---|---|
| CP-B-1 | K6 | Add optional `ingest_id` to `ingest.*`, and coalesce `ingest.progress` per `ingest_id` per 250 ms | K6 coalesces "per agent", and most ingests have no agent, so progress events are unbounded today | Accepted, merged in CONTRACTS v1.1 K6 |
| CP-B-2 | K6 | Add optional `op: "search"\|"read"\|"ask"` and `count` (reads merged by coalescing) to `knowledge.read` | The plate shows "read 4 documents"; without `count` a coalesced read looks like one | Accepted, merged in CONTRACTS v1.1 K6 |
| CP-B-3 | K6 | Add an event `graph.changed {added, removed}` sent instead of `node.*` when one refresh diff exceeds 50 nodes; clients refetch | A first connector sync can add thousands of nodes in one diff | Accepted, merged in CONTRACTS v1.1 K6 |
| CP-B-4 | K7 | Add optional `state_reason: "needs_setup"\|"paused"\|"archived"\|null` to `agent.state` and the summary | K7 dropped 2.1's `needs_setup`; `disabled` alone can't show the Set up link honestly | Accepted, merged in CONTRACTS v1.1 K7 (SPEC CR55) |
| CP-B-5 | K5.6 and K6 | For a `brain` window guest, the projection passes `node.*` and `ingest.*` and reduces `knowledge.*` to `{type, at, target: {node}}`, without `agent_id`, `run_id` or `uri` | Guests see the Brain live without learning run ids or document paths | Accepted, merged in CONTRACTS v1.1 K5.5 (`brain` content: `node.*`, `graph.changed`, `ingest.*`, and `knowledge.*` with `agent_id`, `run_id` and `uri` stripped). B-75 builds it |
| CP-B-6 | K2 | Props schemas: `brain` `{level: dial\|department\|documents, department_id?: uuid}`; `agents` `{}` | Lets a saved layout and a shared window open at the same level | Accepted, merged in CONTRACTS v1.1 K2 |

---

## 15. Performance budget

Measured in perf-gl on the gate machine's Apple GPU, production build, 1440 × 900 at DPR 2, with ambient motion on. The CPU proxy is the 4× throttle pass, as in 2.1. The bar is SPEC §3.4: 200 animated creatures plus the 1,000-node dial at 60 fps on an M1 MacBook Air-class GPU.

| Measure | 530 + 60 creatures | 1,000 + 200 creatures |
|---|---|---|
| Frame time p95, vsync on, idle and during every transition (hover, lock-on, rotate, dive, grow, L3 zoom, sweep, 32 pulses) | ≤ 16.7 ms | ≤ 16.7 ms |
| Dropped frames over 5 s idle | ≤ 1% | ≤ 1% |
| Uncapped rAF, idle | ≥ 120 fps | ≥ 100 fps |
| Uncapped rAF, transitions | ≥ 90 fps | ≥ 60 fps |
| GPU time per frame (timer query) | ≤ 4 ms | ≤ 5 ms |
| Main-thread JS per frame p95, idle / transition | ≤ 1 / 3 ms | ≤ 2 / 4 ms |
| Draw calls per frame | ≤ 7 | ≤ 7 |
| Uniform writes per idle frame | ≤ 8 | ≤ 8 |
| CPU state writes on events | ≤ 64 creatures per frame; pointer gaze ≤ 16 | same |
| Long tasks and long animation frames > 50 ms | 0 | 0 |
| React commits during 5 s idle and a 20-node hover sweep | 0 | 0 |
| Blank frames in any level change | 0 | 0 |
| Payload to first frame | ≤ 150 ms | ≤ 250 ms |
| Frames while off screen, hidden, Calm or reduced motion and settled | 0 | 0 |
| JS heap growth over 60 s idle | ≤ 0.5 MB | ≤ 1 MB |
| 4× CPU throttle: frame p95 idle and dive / long tasks | ≤ 16.7 ms / 0 | ≤ 16.7 ms / 0 |

**Also:** a stress run of 1,000 creatures at ≥ 60 fps uncapped (logged, not gating). A `brain` window, an `agents` window and 3 concurrent flights inside C's scenario A keep C's budget (60 fps, p95 ≤ 20 ms). The atlas bakes in ≤ 120 ms in a worker; B's WebGL contexts per page ≤ 3. The lazy Instrument chunk (engine, layouts, creatures) is ≤ 80 KB gzip. A K6 event reaches a connected client within 250 ms p95 of its operation, on loopback.

**Levers if a row fails, in order,** each logged for Brody: drop blink below the 10 px level; cap creature rows at 4 per department; draw bands at half resolution. The budget is never loosened without his word.

---

## 16. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| The look-dev sheet isn't approved before P3 | P3 Instrument work can't merge | D58: prototype work continues on its branch; B-06 blocks only the merge; changes land before the P3 gate |
| Creatures read as cute inside a tactical instrument | Brody rejects the mix | The sheet shows them inside the dial at every zoom; no glow, satin finish, light stroke eyes; the diamond takes over below 3 px |
| A page-level creature layer makes `/work` fail the flicker harness | Gate red | Multi-element named stage (B-68) and `data-agent-avatar` proxies; fallback: per-window atlas creatures with flights skipped (`05` §5.3) |
| The OE decorator misses a caller that bypasses it | Reads that never pulse | Go is the only caller; `TestAllOECallsDecorated` asserts the client is constructed only through `brainevents.Observe` |
| An event storm on a first connector sync | Jank, a queue that never drains | Coalescing, the 32-pulse cap, CP-B-3 |

---

## 17. Open questions (each with the default the build takes)

| # | Question | Default |
|---|---|---|
| Q-B-1 | Does `error` get its own colour, breaking "one signal accent"? | Yes, `--in-alert` from the kit's error token, used only for the error ring |
| Q-B-2 | Should the dial share FounderOS Blueprint's mark set? | Yes: the same registration cross and tick rhythm (`06` Q2) |
| Q-B-3 | Which face for numerals? | The app's existing monospace with tabular figures (`06` Q3) |
| Q-B-4 | Creature finish: satin or glass marble? | Satin only. Glass marble's glowing nucleus breaks "no glow", so it isn't on the sheet |
| Q-B-5 | Does the stage follow the app's light theme? | No. The Instrument always draws on its near-black ground, in both themes, like a scope; a light variant waits for Brody |
| Q-B-6 | Do guests in a shared `brain` window see live events? | Yes, reduced per K5.5 (CP-B-5, accepted), from P4 (B-75) |
| Q-B-7 | Replay length and speed? | The last 7 days in 20 s |
| Q-B-8 | Zoom inside the Brain? | Only in L3, by pinch, Ctrl+wheel or the plates; plain wheel scrolls the page |
| Q-B-9 | Several `brain` windows on one canvas: all live? | One live, the rest frozen frames until focused |
| Q-B-10 | Do humans become creatures? | No. A creature always means AI (`05` Q7) |
| Q-B-11 | The Conductor's rim: `05`'s iridescent sweep or a static ring of department ticks? | Static ticks, each department's colour at its own bearing (Instrument: department colour only as a stroke) |
| Q-B-12 | Sound on pulses, dispatch or finish? | None |
| Q-B-13 | When is `fos_agent_avatars` dropped? | Not in 2.2. It stays read-only; a later release drops it |
| Q-B-14 | How far can Show all go? | Every document as bands, with at most 1,000 squares resolved in view at once |
| Q-B-15 | Which 8 hues are the department families? `--kg-dept-N` collapses under the Ice accent (Sales, Marketing, Tech and Communications all fall at 255° to 261°), so the families read as one blue | Coordinator ruling, 2026-12-11: families must be visually distinct. Default: `--in-dept-1` to `-8` in dial order (department position 0 to 7) alias `--g-cat-11` (59°), `--g-ok` (150°), `--chart-1` (258°), `--g-cat-7` (80°), `--g-cat-8` (176°), `--chart-3` (294°), `--g-cat-10` (113°), `--chart-2` (213°), hues in OKLCH on the default dark ground and Ice accent. The closest pair is 21° (positions 0 and 3), neighbouring sectors differ by 91° or more, and none is pink. A department whose `colour_token` is `chart-N` takes `--in-dept-N`. The `--chart-*` three follow the accent (under Ember `--chart-1` lands at 21°, coral), and `--g-cat-*` is also the built-in agents' family (§6.7), so L-B-5 asks for 8 dedicated tokens |

---

## 18. Conflicts found while writing, and how they were settled

- **Springs and Calm.** Settled by CR46. `05` uses `--ease-spring` for morphs, gaze and flights, a 3-frame error shake, and keeps pulses moving under Calm. All of it uses the one curve, the shake is gone, Calm pulses are static highlights, and under Calm a flight is a cut.
- **Body colour and states.** Settled by CR46 and CR55. Body colour never changes with state, so `asleep` and `archived` show only in eyes and ring. K7 has no `needs_setup` state; `disabled` with `state_reason` keeps Set up honest.
- **Agent shape.** Settled by D44. `06` §4 makes agents diamonds; creatures wherever they are big enough; the diamond only below 3 px on screen.
- **Test paths.** Settled, checked against `web/playwright.config.ts`: perf-gl matches only `tests/(e2e/gl|visual/gpu)/*.gl.spec.ts`, so B's perf specs live in `tests/e2e/gl/`. The gl-fallback project matches only `brain-fallback.spec.ts`, so B widens it (§2).
- **Creature ownership.** Settled by CR44: the table, picker, route and the avatar deletion are B's; A keeps its surfaces.
- **Creature picker role.** A's draft said manager and up (2.1 W05); B's said owner and admin. B now uses manager and up, so 2.1 behaviour doesn't change (B-53, §13).
