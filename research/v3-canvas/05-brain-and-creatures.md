# 05 Brain redesign and the creature system (FounderOS 2.2)

Research and scaffold, 2026-12-10. Input for the 2.2 spec. Read-only research: nothing in the codebase changed.

**The ask (Brody):** the Brain widget (the OptimalEngine company database as a node tree) should look 10x better and more unique, and a character system should arrive with it. Every agent, the Conductor included, is a perfectly spherical coloured creature with `^^` happy eyes and no mouth: cute, in the spirit of the Grok companions. Creatures live in the Brain tree and in an Agents widget, where you talk to the Conductor and it orchestrates the others.

**Read for this:** `spec/modules/M07-brain.md`, `spec/modules/M05-agents-chat.md`, `spec/v2/workstreams/W06-brain.md` (2.1 engine and design), `spec/v2/workstreams/W05-agents.md` (avatars and atlas), `spec/NEXT-SPEC-NOTES.md` §6, `web/src/avatars/*`, `web/src/graph/scene/*`, the 2.1 screenshot `research/v2/parity/brain.founderos.png`, the 2.1 avatar sheet `research/v2/avatars/sheet-dark.png`, and the sibling `research/v3-canvas/01-miosa-canvas.md` §3 (MIOSA's conductor, Optimal).

**Not available:**
- The earlier 48-bot render folder (`/private/tmp/claude-501/.../b9ab26d1-.../scratchpad/bots/`) is gone. Only `started/` and `tasks/` remain in that session folder, so `library-dark.png` was not reviewed. Nothing below depends on it.
- `skilltreeos.io`, Brody's named inspiration in NEXT-SPEC-NOTES §6, does not resolve (DNS `ENOTFOUND`, 2026-12-10), and web search finds nothing under that name. Open question Q1.

---

## 0. The answer in brief

**Rendering stack.** Keep the in-house WebGL2 graph engine from 2.1 (W06), which already passes its perf gate, and add one instanced program: a ray-cast sphere impostor that draws every creature in a single draw call, with the `^^` eyes as signed-distance strokes in the same fragment shader. That one GLSL creature module is the only source of truth: it draws live in the Brain, live in the Agents widget hero, and is baked to an ImageBitmap atlas for every DOM surface and for the Canvas 2D fallback. No three.js, no WebGPU and no new graph library.

**Top 8 design ideas.**
1. **The Conductor lives in the brain.** The pearl Conductor creature sits inside the glass knowledge core at the centre. Its rim shimmers through every department's hue, because it orchestrates them all. Workers perch on their department's branches.
2. **Gaze is the signature.** Every creature looks at what it is working on: the file it reads, the Conductor when it is called, your cursor when you come near. Gaze costs one vec2 per creature on the GPU, and it makes the whole tree feel alive.
3. **Knowledge pulses are real events.** A read sends light inward from a file mote to the creature. A write sends it outward, and the file blooms. Go emits these events from real brain tool calls and ingests (Go is the only OE caller), so the graph never shows fake activity.
4. **Expression replaces badges.** The 8 states are told by eye shape (`^^`, `– –`, `• •`, `> <`, `◡◡`, hollow, stone) plus a ground ring of light. No mouths, no status dots, and every state has a distinct still pose for reduced motion.
5. **Department colour families.** Each department owns a hue. Its creatures are siblings in that hue, varying in lightness by a hash, so you read colour as department at a glance and eyes as state.
6. **Dispatch is a flight.** When the Conductor routes work, it glances at the chosen worker, a light arc fires, and the worker flies across the 2.2 canvas to perch on the target widget's top edge while it works, then flies home with a receipt glint. The flight fires only on an accepted dispatch.
7. **Semantic zoom.** Far away, creatures are glowing coloured dots. Mid range, they are shaded spheres with eyes. Up close, they get full expressions, the gaze, skill satellites and names. Skills stop being a separate ring and orbit their agent as tiny satellites, which removes a whole ring of clutter.
8. **Replay the week and Calm.** A time-lapse (after Obsidian's Animate) regrows the company brain from OE `modified_at` and agent hire dates. A Calm toggle pauses all ambient motion, which meets WCAG 2.2.2 and gives Brody a still mode for filming.

---

## 1. What 2.1 does now, and why it reads as "too basic"

**Engine (W06).** The Brain is a dependency-free WebGL2 renderer with a Canvas 2D fallback (`web/src/graph/scene/`). It has 4 programs (edges, SDF nodes, the core constellation and particles), uses at most 5 draw calls, and writes at most 8 uniforms per idle frame. Hit testing runs on a CPU grid, and a one-byte-per-node state buffer means a hover never causes a React render. The budget holds 60 fps at 230 and 1,000 nodes on a MacBook GPU, with a 530-node rest set (W06 §6.1, §8). The engine is not what holds the Brain back, and it is worth keeping.

**Layout.** The layout is radial. The core sits at 0 to 0.20R, support agents (the Conductor) on a faint inner orbit at 0.62 × ring 1, department seats at 0.34R, agents at 0.50R (8 px discs), skills at 0.64R (5 px rings), the file canopy at 0.76R to 0.90R, and labels at 1.04R.

**Avatars (W05).** There are 12 original SVG animal and bot characters (Pip, Juno, Bolt, ...), 5 palettes (`--g-cat-7` to `--g-cat-11`), 5 accessories and the 8 states (`idle, talking, working, waiting, asleep, error, needs_setup, archived`), derived from M05 status by `deriveState()`. They are CSS-animated, with at most 40 idle loops per page. Graph engines get a sprite atlas, and at most 64 sprites animate. The sheet's status was still "Waiting on Brody" (`research/v2/avatars/APPROVALS.md`).

**What the screenshot shows (`brain.founderos.png`):**
- **No hierarchy.** Agents, skills and files are all small dots of near-identical weight. The eye has nowhere to land, and the agents (the most important nodes) are the hardest to find.
- **Departments are letters in circles** ("S", "F", "C"), which reads as a placeholder.
- **The rainbow fan is the only colour story,** and the core is a faint haze labelled "NORTHWIND 402 files · live".
- **Nothing is alive.** Nothing shows that agents are working, reading or talking. The graph is a static diagram of an org chart.
- **The labels float far out at 1.04R,** detached from what they name.

The fix is design, not engine. Every library surveyed in §2 can draw 530 dots, but none of them draws characters with intent. That intent is the "10x" and the "unique".

---

## 2. Best-in-class knowledge-graph visualisation

| Product | Rendering | Smooth at | Layout | Focus / cluster / search / time | Take for FounderOS |
|---|---|---|---|---|---|
| **Obsidian graph view** | Canvas. Staff said the graph got "magnitudes" faster moving from SVG to canvas. PixiJS is often claimed but unconfirmed | Degrades with note count, with no hard limit. A 130k-note vault is reported as too large. Community WebGL and worker-layout plugins exist for 5k to 50k notes | Force: center, repel, link force, link distance | Local graph with a **depth** slider. **Groups** colour notes by search query. Filters for tags, attachments and orphans. **Animate** replays notes "in chronological order based on their creation time" | Animate becomes Replay the week (idea 8). Depth stepping goes on Up and Down. Group colouring by query becomes the lenses |
| **Kumu** | Choice of Canvas ("slower, but more varied decorations") or WebGL ("faster, less visual variety"). A "fast" mode draws squares and straight lines | Comfortable by hand under about 50 elements. The SNA template is for "1000+ elements". No hard limit | Fixed, floating (force-like), snap-to circle or line, grids and guides | **Focus**: click and hold, `+`/`-` to widen or narrow by degree, `0`–`9` for an exact degree, `esc` to clear. **Showcase**: non-selected items go translucent instead of hidden. **Clustering** by field. Presentations | Showcase (fade, never hide) for lenses and chips. Degree stepping with `+`/`-` |
| **Neo4j Bloom / NVL** | NVL (the engine behind Bloom) has Canvas, SVG and WebGL renderers. Canvas is full fidelity under about 1,000 nodes. WebGL scales to 100k+ but drops captions. The default changed from WebGL to Canvas in 0.3.5, and you can switch at runtime | Under about 1k in Canvas, 100k+ in WebGL (vendor figures) | Force (GPU-accelerated "Layout 1" and a CPU "Layout 2"), hierarchical, coordinate, circular | Expand neighbours (capped by a node query limit), dismiss, Inspector, **rule-based styling** in the legend, **search phrases** (natural language mapped to saved Cypher), histogram and temporal filters | Renderer by scale (live shader near, atlas far). Search phrases map onto Ask's quick actions. Rule-based styling is the lens model |
| **cosmos.gl / Cosmograph** | WebGL. Force simulation and drawing run entirely in shaders. v3 ported to luma.gl on WebGL2, and v3.4 added on-demand rendering | About 1M nodes and several million links (project claims). CPU force layouts "hit performance walls around 50,000 nodes" | GPU force layout on a square grid, which limits the simulation space | Cosmograph adds Arrow, DuckDB-Wasm and Mosaic for crossfiltering | Proof that WebGL2 is enough at any FounderOS scale, so WebGPU is not needed. On-demand rendering matches W06's "render only when dirty". Overkill to adopt: we have at most about 1,000 nodes |
| **Sigma.js (+ graphology)** | WebGL | "Thousands" (v3 README), "tens of thousands" (v4 docs). The v2 release claimed tens of thousands of nodes and hundreds of thousands of edges | ForceAtlas2 in a web worker (`graphology-layout-forceatlas2/worker`) | Edge picking redraws every edge into a picking buffer. Semi-transparent edges are slower than solid ones | Our CPU hit grid already avoids picking buffers (W06-06). Keep edge alpha low-count. Not adopted: it draws discs, not characters |
| **react-force-graph (2D/3D/VR)** | 2D Canvas, 3D three.js WebGL, VR/AR | No published benchmark found. Custom `nodeThreeObject` meshes are per-node objects, so cost scales per node (inference) | d3-force-3d | Camera fly-to, node and link hover, a custom object per node | The fastest way to prototype a 3D "galaxy" brain, but per-node meshes and a second engine are wrong for a 60 fps gate. Not adopted |
| **Gephi / Gephi Lite** | Gephi desktop is Java with OpenGL. Gephi Lite (web) is sigma.js plus graphology, TypeScript, React and Vite | Desktop handles large research graphs. Lite inherits sigma's limits | ForceAtlas2, the continuous layout designed for Gephi | Data tables, node images, an SDK and broadcast control | ForceAtlas2's "continuous" idea: the layout keeps settling as data arrives. We keep d3-force, but nodes should glide in, never pop |
| **Linear / Notion relation views** | DOM | n/a | None. Linear has project **dependencies** on a timeline (2024-08). Notion relations are database properties with no native graph (IVGraph is a third-party plugin) | Lists, timelines, backlinks | The best tools avoid the hairball. The graph is for orientation and life, and the detail lives in lists. 2.1's "scroll down for everything else" is right |
| **Living-graph references** | GitHub globe: three.js, antialias off, about 12,000 five-sided circles, five layers, arcs for merged PRs. Shopify BFCM 2023 globe: instanced arcs in **one draw call**, each with its own start-time attribute, "tens of thousands" of arcs, about 1M benchmarked on an M1. collective[i] (Awwwards SOTD 2016): a WebGL "network of shared intelligence" | | | Real events animate as arcs and pulses | The pulse and dispatch-arc technique: instanced, a per-instance start time, one draw call, driven by real events |
| **Sphere impostors (molecular viewers)** | WebGL ray-cast impostors: one quad per sphere, with the fragment shader computing the sphere surface and depth (PyMOL, NGL, 3Dmol, MegaMol) | Millions of atoms in real time (MegaMol). Few large arrays, one draw call per set | n/a | n/a | **The rendering technique for the creatures.** A perfect sphere at any size, a few fragments each, one draw call for all of them |

**What this means:**
- At FounderOS scale (at most 1,000 nodes and about 60 agents), every option renders fast enough. None of them ships character nodes, focus choreography or event-driven life, so differentiation has to come from design.
- Adopting a library would throw away the W06 gate work and add a second engine. Extending W06 keeps the gate and its tests.
- No single Dribbble or Awwwards "living knowledge graph" stood out with a verifiable source. The strongest verified motion references are the GitHub and Shopify globes, which animate real events over a calm base. That is the posture to copy.

---

## 3. Design direction: "the colony around the brain"

### 3.1 Concept
The Brain stops being a diagram of the company and becomes a picture of it at work. Knowledge sits in the middle as a glass core. The Conductor lives inside it. Each department is a tree growing out of the core, its agents are creatures perched on the branches, and its knowledge is a canopy of motes. Everything you see moving is something that is really happening: a read, a write, a dispatch, a reply.

This answers Brody's notes directly (NEXT-SPEC-NOTES §6). It keeps "centralised context in the middle, with the trees around it". It stays "simple, clean and glassmorphic": one glass core, crisp creatures, no panels on the stage. And it makes the node tree "the most beautifully designed and best animated thing in the OS".

### 3.2 Layout (keeps W06's R-relative geometry, changes what sits where)

| Ring | Radius | 2.1 | 2.2 |
|---|---|---|---|
| Core | 0 to 0.20R | DOM glass orb over a dot constellation | Glass core (the only stage glass, as in W06). The constellation becomes OE topology folders as soft clusters. **The Conductor creature sits in the core's lower third, at 0.11R across** |
| Support | 0.62 × ring 1 | 6 px discs (Conductor, built-ins) | Built-in module agents (Studio and others) as small creatures on a slow inner orbit, 30 to 40 s per revolution. The Conductor leaves this ring for the core |
| Seats | 0.34R | 44 px DOM ring with a letter | A **department seat**: a 44 px glass lozenge with the department's line icon and name inside it (no letters). A tinted trunk runs from the core |
| Agents | 0.46R to 0.56R | 8 px discs | **Creatures**, 20 px at rest (28 px for the department lead), perched at branch tips with a tapered `branchPath` (W06 `branchWidth` 2.8 → 1.2). Two rows are allowed per department (staggered radii) so 6 creatures never touch |
| Skills | 0.64R | 5 px rings, a whole ring | **Removed as a ring.** Skills become satellites: 3 px rings on a 1.6 × creature-radius orbit around their agent. They are visible from the mid LOD up and labelled in focus. A shared skill shows on every owner, and hover draws a faint link between them |
| Canopy | 0.72R to 0.90R | File dots | **Knowledge motes**: dots sized by degree that brighten for 7 days after a change (W06 rule kept). Motes drift ±1.5 px, Brownian and seeded |
| Labels | 1.04R | Department name far out | Department names sit **inside the seat lozenge**. Agent names appear on hover and in focus, under the creature |

The node budget barely moves: skills become satellites drawn by the creature program, so the rest set stays at about 530 and the creature count is the agent count (at most 6 per department, plus support).

### 3.3 How creatures sit in the graph
- **The creature is the node.** Its hit radius is the sphere radius plus 4 px (W06 hit grid). It has no disc behind it.
- **A ground ring** is a thin ellipse of light under each creature, in the state colour. It replaces the W05 status dot. On light grounds it doubles as a soft contact shadow.
- **Edges attach to the creature's base,** not its centre, so creatures read as standing on branches.
- **Gaze targets** come from the scene:

  | Situation | The creature looks at |
  |---|---|
  | Default | Outward and up, toward its canopy |
  | A read or write in flight | The file mote |
  | Called by the Conductor | The core |
  | Pointer within 120 px | The cursor |
  | Hovering a sibling creature | That sibling, so the department turns to look |

### 3.4 Animation ideas, and what each one means

| Behaviour | Trigger (real data) | Motion | Meaning |
|---|---|---|---|
| Breathe | always (idle, asleep) | uniform scale ±2% over 4.2 s (asleep 7 s); department phase-locked with a ±0.4 s hash offset, so each department has a heartbeat | alive, calm |
| Blink | idle | the `^` arc flattens to `–` for 90 ms, every 3 to 7 s (seeded) | alive |
| Look | §3.3 gaze targets | eyes slide over the sphere surface (yaw and pitch ±25°), with a critically damped ease of about 180 ms | attention, intent |
| Read pulse | `knowledge.read` event (§6.2) | a light bead travels the edge from mote to creature in 500 ms; the mote flashes; the creature's eyes look at it, then back | "Ledger is reading the Q3 invoices" |
| Write pulse | `knowledge.write` event | the bead travels creature → canopy; the mote blooms (scale 1 → 1.6 → 1) and enters the 7-day bright state; a new file fades in at its seeded spot | knowledge was added |
| Talk | the thread is streaming | eyes hop 1 to 2 px in rhythm with the token rate (from SSE token cadence), plus a faint ripple ring every 600 ms; the body is never squashed | speaking without a mouth |
| Work | a tool row is running | eyes become focused `– –` low on the sphere; one spark orbits at 1.4R | busy |
| Finish | a run ends `ok` | a single 6 px hop (translation), and the eyes get extra-curved `^^` for 2 s | done, pleased |
| Conductor routing | team-thread `routed_to` | the Conductor's gaze snaps to the chosen worker; an arc fires core → worker (instanced, one draw call); the worker answers with a hop | orchestration made visible |
| Hire | a new agent | the creature drops into its perch from 0.9R with a soft bounce, and the branch grows (W06 draw-in) | team grew |

**Guardrail on idle behaviour:** no idle behaviour may borrow another state's signature. Idle creatures never doze, because dozing would read as paused, and they never show sparks, because sparks read as working.

### 3.5 The 8 states (eye rig, body, ring, motion, still pose)

The eye parameters are curvature `k` (+ is `^`, 0 is `–`, − is `◡`), tilt, width, stroke and `open` (morphing the stroke to a filled dot).

| State | Eyes | Body | Ground ring | Motion | Still pose (reduced motion) |
|---|---|---|---|---|---|
| idle | `^ ^` (k +0.5) | full colour | ok tone, faint | breathe, blink, gaze | `^ ^` centred |
| talking | `^ ^` hopping | full colour | accent, live | eye hop to token rate, ripple ring | `^ ^` raised 1 px, one static ripple ring |
| working | `– –` low and focused (k 0) | full colour | accent, live | orbiting spark, gaze on the work | `– –` low, spark parked at 45° |
| waiting (approval) | `• •` open dots, looking at the viewer: the only state with open eyes, so "it needs you" | full colour | warn, pulsing | a small hop every 2.4 s | `• •` facing forward, warn ring |
| asleep (paused) | `◡ ◡` (k −0.4) | colour −30% chroma | idle grey | slow breathe, a "z" glyph rising | `◡ ◡`, one "z" |
| error (last run failed) | `> <` wince (k +0.8, tilt ±35°) | full colour, err-tinted rim | err | one 3-frame shake on entry, then still | `> <`, err rim, "!" chip |
| needs_setup | `· ·` small | hollow: glass shell outline, unfilled, dotted ring | warn, dotted | none | hollow shell, dotted ring |
| archived | `– –` flat | stone: desaturated, 45% opacity | none | none | stone |

Meaning never relies on motion or colour alone: every state has a unique eye shape, and the screen-reader table and tooltip carry `STATE_LABEL` ("Ledger, waiting on approval"). The mapping from M05 stays exactly `deriveState()` in `web/src/avatars/state.ts`. Only the drawing changes.

### 3.6 Zoom levels (LOD) by on-screen creature radius

| On-screen radius | Drawn |
|---|---|
| under 6 px | a coloured glowing dot (the W06 node program). No eyes |
| 6 to 10 px | the sphere shading. Eyes as plain arcs, no gaze, no blink |
| 10 to 20 px (rest) | the full rig: gaze, blink, state glyph, ground ring |
| over 20 px (focus, hero) | plus the specular "window" highlight, skill satellites with labels, and the name |

LOD is chosen per instance in the vertex shader from `radius × camera scale × dpr`, so it costs no CPU and has no pop: a 2 px cross-fade band sits on each threshold.

### 3.7 Grounds and theming (FounderOS Glass)
- **Dark grounds (`black`, `grey`, dark `dots`):**
  - the eyes emit light: drawn in `--g-ink` (light) with a 1.5 px glow
  - the rim light is in the department tint
  - each creature has a soft halo at 12%
- **Light grounds (`white`, light `dots`):**
  - the eyes are deep `--g-ink`
  - no glow; a contact shadow sits under each creature
  - the body is 6 to 8 points lower in lightness, for contrast against `#e8e8eb`-class grounds
- **Glass** stays on the chrome and the one core, as W06 rules: no `backdrop-filter` inside the canvas. The creatures are crisp and solid, so the glass around them reads as glass.
- **Colours** are tokens only (house rule): a new `--fos-creature-*` set in `fos.css` derives from `--kg-dept-1` to `--kg-dept-8`. The shader reads them through the existing `palette.ts` once per ground or accent change.

---

## 4. Creature system spec

### 4.1 Geometry and shading: the options

| Approach | Look | Cost | Verdict |
|---|---|---|---|
| **A. GLSL sphere impostor in the W06 engine** (one instanced quad per creature; the fragment shader computes the normal `n = (x, y, √(1−x²−y²))`, lighting and the eye SDFs) | A true perfect sphere at any size, real 3D eye wraparound, per-pixel light | one draw call for all creatures; fragments ≈ covered pixels; no textures | **Recommended** for the Brain and the Agents hero |
| B. three.js meshes (`SphereGeometry` or `InstancedMesh` plus a decal or shader for the eyes) | True 3D, PBR available | a second engine and context, about 150 KB+ of dependency, eye decals awkward, tessellated silhouette at small sizes | No, unless Brody wants a 3D orbiting camera (Q9) |
| C. Pre-rendered sprites (bake A into an atlas) | Identical to A, frozen frames | the cheapest possible draw; the W05 atlas pipeline already exists | **Yes, for DOM surfaces** (roster, chat, notifications, mobile lists) and the Canvas 2D fallback |
| D. CSS radial gradients plus SVG eyes | Flat-ish sphere, crisp eyes | the DOM cost per avatar, CSS loops (W05's 40-loop cap) | Only as the no-GPU and test fallback (`<CreatureSvg>`) |
| E. Rive state machine | Beautiful hand-authored motion | one WebGL context per GPU canvas; browsers cap active contexts (16 is the commonly cited figure, not confirmed for current Chrome); a second runtime | No. Maybe later for one hero only |

**Decision:** one creature shader module, three outputs:
1. **Live in the Brain:** engine program #5.
2. **Live in the Agents widget hero:** the same GLSL on a small canvas, or the canvas-wide creature layer in §5.3.
3. **Baked atlas:** an OffscreenCanvas WebGL2 pass writes an ImageBitmap per (agent, state, frame), replacing W05's SVG-rasterised atlas.

### 4.2 Shading recipe (per fragment, inside the quad)
1. `p` is the quad coordinate in [−1, 1]². Discard beyond `|p| > 1 + aa`, and antialias the silhouette with `fwidth`. Under 10 px, render without discard (alpha only) to keep early-Z irrelevant: the impostor caveat from the WebXR MiniMol notes is close-up fill rate, which our sizes never hit.
2. **Normal:** `n = vec3(p, sqrt(1 − dot(p,p)))`.
3. **Light:**
   - wrap diffuse `(dot(n,L) + 0.35) / 1.35` from a fixed key light at the upper left
   - ambient from a two-tone hemisphere: the department tint above, a darker hue-shifted tint below
   - fake ambient occlusion: `0.85 + 0.15·n.y`
   - a **rim** `pow(1 − n.z, 3)` in the tint, brighter on dark grounds
4. **Clearcoat highlight:** a soft rounded-rectangle "window" reflection, a smoothstep box in reflected direction, at the upper left. It is the signature highlight: it echoes FounderOS Glass's "shaped by light" and differs from the round glint dot every cartoon sphere uses.
5. **Eyes:** two stroke SDFs placed on the sphere (§4.3), composited last.
6. **State tint:** desaturate for asleep and archived; hollow for needs_setup (draw only the rim band `0.86 < |p| < 1` plus the eyes); the err rim for error.

```glsl
// creature.frag (GLSL ES 3.00), sketch: per-instance inputs arrive as flat varyings.
// vEye: x curvature k, y tilt, z open (0 stroke .. 1 dot), w eye spacing (yaw)
// vGaze: yaw, pitch in radians (eased on the GPU from the last target and its change time)
float eyeSdf(vec2 q, float k, float tilt, float open, float w, float t) {
  q = mat2(cos(tilt), -sin(tilt), sin(tilt), cos(tilt)) * q;
  float u = clamp(q.x, -w, w);
  float y = k * (1.0 - (u*u)/(w*w)) * w;          // parabola: k>0 ^, k=0 -, k<0 ◡
  float stroke = length(vec2(q.x - u, q.y - y)) - t;
  float dot_ = length(q) - w * 0.55;              // open eye: filled dot
  return mix(stroke, dot_, open);
}
vec2 eyeOnSphere(float yaw, float pitch) {        // project a surface point to the quad
  return vec2(sin(yaw) * cos(pitch), sin(pitch));
}
// for each eye: c = eyeOnSphere(vGaze.x ± vEye.w, vGaze.y + 0.12);
// foreshorten: q = (p - c) / vec2(cos(vGaze.x ± vEye.w), 1.0);  hide when cos(...) < 0.25
```

### 4.3 The `^^` eye rig
- **Placement:** two eyes at yaw ±0.32 rad and pitch +0.12 rad (slightly above the equator), stroke `t = 0.055R` and half-width `w = 0.16R`. The eyes sit a touch wider and higher than a human face, which keeps the creature cute and not uncanny.
- **Gaze:**
  - the eye yaw and pitch add the gaze, clamped to ±0.45 rad
  - the eyes slide over the surface and foreshorten, so the creature reads as turning its head, while the sphere itself never rotates or deforms
  - a 2-axis damped spring runs in the vertex shader from `(gazeFrom, gazeTo, gazeT0)`
  - the CPU writes only when a target changes, through `bufferSubData` into the existing state texture
- **Blink:** `k` goes 0.5 → 0 → 0.5 over 90 ms on a seeded schedule, computed from `uTime` and the phase hash. No CPU cost.
- **Look at cursor:** within 120 px, the target is the pointer (W06 already tracks the pointer for hover, with a 40 ms intent). Pointer moves update at most 16 creatures per frame, nearest first.
- **Sleep, error and talking:** parameter targets per §3.5, morphed over 160 ms with `--ease-spring`, so a state change is one byte in the state buffer (W06-07). Talking amplitude is a per-instance float written at most 10 times a second from the SSE token cadence.

### 4.4 Colour palette per department and agent
- **Hue anchors:** each department takes the hue of its `--kg-dept-N` token (which follows `fos_departments.colour_token`, W06 §6.2).
- **Agent bodies** are generated in OKLCH from the anchor:
  - dark grounds: L 0.74 to 0.82, C 0.10 to 0.15
  - light grounds: L 0.64 to 0.72
  - per agent, hue ±10° and lightness ±0.04 by `fnv1a32(agent_id)` (the same hash as W05's default rule)
  - this gives siblings, not twins
- **The Conductor** has a pearl body (L 0.93, C 0.015) with an iridescent rim whose hue sweeps through the department anchors around its circumference, rotating once per 40 s (static under reduced motion). It is the only creature that is multi-hued, because it is the only one that serves every department.
- **Built-in agents** (Studio and others) use the neutral `--g-cat-*` tokens W05 already defined.
- **Contrast rule:** the eye stroke against the body must be at least 3:1 (WCAG 1.4.11 non-text contrast). The ground ring against the ground must also be at least 3:1. `contrast.test.ts` extends to every department token on every ground.
- **Override:** the owner can pick a body colour from the department's family of 6 swatches in the agent form. No free picker, so departments stay legible.

### 4.5 Accessibility
- **Reduced motion** (`prefers-reduced-motion: reduce`, WCAG technique C39/SCR40):
  - no breathing, blinking, gaze tracking, orbiting sparks, ripples, iridescent rotation or Replay
  - state changes cross-fade in 120 ms or snap
  - read and write pulses become a 600 ms static highlight of the edge plus the mote
  - dispatch has no flight: the worker appears perched on the target with a fade (§5.2)
  - each state keeps its unique still pose (§3.5), the same contract as `STILL_POSE` in W05
- **Calm toggle:** ambient motion is page-initiated and runs over 5 s, so WCAG 2.2.2 (Pause, Stop, Hide) wants a control. The Brain chrome gets a Calm switch (persisted per user) that freezes ambient motion and keeps event pulses. W06-34's off-screen stop and the hidden-tab pause stay as they are.
- **Screen readers and keyboard:** creature nodes carry the agent's name, department and state in the screen-reader table (`data-agent-avatar` kept). The canvas creature layer (§5.3) exposes each creature as an invisible positioned `<button>` with the same accessible name, so creatures are tabbable and clickable through the DOM.
- **Colour independence:** state reads from eye shape and glyph, department from position and seat name. Colour is never the only channel.

### 4.6 Performance budget
**How the cost works:** fragment cost scales with the pixels covered.

| Case | Pixels covered |
|---|---|
| Brain at rest: 60 creatures at 20 px CSS, dpr 2 | 60 × 40² ≈ 96k fragments |
| Stress: 1,000 creatures at 20 px | about 1.6M fragments |
| Agents hero: the Conductor at 200 px | about 160k |

Each of these is small next to one retina frame (about 5M pixels).

| Measure | Budget |
|---|---|
| Animated creatures at 60 fps, MacBook Air M1 class, dpr 2 | **200 live-shaded creatures with every ambient behaviour on**, plus the 1,000-node Brain, at the W06 §8 thresholds (uncapped idle ≥ 100 fps at 1,000) |
| Stress target (no regression gate, logged) | 1,000 creatures at ≥ 60 fps uncapped |
| Draw calls per frame (Brain) | ≤ 6: W06's 5 plus the creature program. Pulses and dispatch arcs reuse the particle program |
| Uniform writes per idle frame | ≤ 8 (unchanged). Creature animation is all `uTime`-derived |
| CPU writes on events | gaze and state through `bufferSubData`, ≤ 64 creatures per frame; pointer-gaze ≤ 16 per frame |
| GPU time (`__kgStats`, timer query) | ≤ 4 ms per frame at rest with 200 creatures; ≤ 1 ms for the Agents hero |
| Live pulses | ≤ 32 concurrent; events coalesce per agent per 250 ms |
| Dispatch flights | ≤ 3 concurrent, then queued at a 120 ms stagger |
| Shader compile | parallel (`KHR_parallel_shader_compile`), off the main thread where supported; the engine's existing `skipped` frame covers the gap |
| Atlas bake | all agents × 8 states × 4 frames at 64 px in ≤ 120 ms, in a worker with OffscreenCanvas; 1,000 agents fit one 4096 px texture (W05-14 rule kept) |
| WebGL contexts per page | ≤ 3: the Brain, the creature layer and a transient bake. Comfortably under the commonly cited cap of 16 |
| DOM avatars (roster, chat, notifications) | baked frames only; at most 40 animated (W05's `MAX_IDLE_LOOPS` kept) |

**The 64-animated-sprite cap goes away:** W05's cap existed because SVG sprites step frames on the CPU, and shader creatures animate on the GPU from `uTime`.

### 4.7 Originality guardrails
**What must not happen:** the creature must never be mistaken for an existing character, and above all never for another AI product's assistant.

| Lookalike | Its traits | Our rule |
|---|---|---|
| **MIOSA's Optimal mascot** (the conductor in the sibling canvas product; `research/v3-miosa/ui/_raw/00-home.png`, composer, bottom left) | a dark glossy sphere, two small vertical white bar eyes, a grey lower hemisphere like a visor | **Highest risk, because it is the adjacent product.** No dark or black bodies. No vertical bar or oval eyes. No two-tone hemisphere split or visor. Our Conductor is pearl with `^^` strokes |
| **Microsoft Copilot's Mico** (Oct 2025) | a floating abstract blob or flame face that **changes colour** with the conversation, wears glasses in study mode, and turns into Clippy as an easter egg | Hard sphere, never a blob. **Body colour never changes with mood or state:** state lives in the eyes and the ground ring. No accessories on creatures (W05's glasses, caps and headsets retire) |
| **Grok companions** (Ani, an anime character; Rudi, a red panda; Valentine) | anime and animal characters | No anime features, no animal ears or tails. Take only the "cute, alive, reactive" spirit |
| **Kirby** | a pink sphere with tall oval eyes (blue lower shading), blush, stubby arms and red feet | No limbs, feet or blush. No tall oval eyes. Pink is never the default or the Conductor's colour |
| **Super Star (Mario)** | a yellow five-point star with two tall black oval eyes | Never star-shaped. No tall black oval eyes on yellow |
| **Pac-Man ghosts** | a dome with a wavy skirt, white sclera and blue pupils | No skirt or hem. No sclera-and-pupil eyes: ours are strokes |
| **Susuwatari (Ghibli soot sprites)** | black fuzzy balls with white dot eyes | No fuzz, no black, no white dot eyes on dark bodies (the `• •` waiting eyes are ink-coloured on a coloured body, and only in that state) |
| **Voltorb / Poké Ball, Boo, Puffles, Dragon Quest Slime, Jigglypuff** | a banded two-tone sphere; a white ghost sphere with a tongue; fluffy balls; a teardrop with a smile; a pink sphere with a hair curl | No horizontal band, no tongue or mouth, no fur, no teardrop point, no hair |

**Signature traits** (keep all three, so any single render reads as FounderOS):
1. the rounded-rectangle window highlight
2. light-emitting stroke eyes on dark grounds
3. the ground ring of light

**Process:**
- the look-dev sheet (P0) goes through a reverse image search (Google Lens) on 6 renders before approval
- character and agent names get a quick trademark check when they ship as product names
- `^^` itself is a kaomoji convention and free to use

---

## 5. The Conductor and worker agents

### 5.1 Visual hierarchy

| Trait | Conductor | Workers |
|---|---|---|
| Size | 2.6× a worker (52 px in the Brain core at rest; 160 to 200 px as the Agents hero) | 20 px (lead 28 px) |
| Place | inside the brain core; the hero position of the Agents widget | perched on their department's branches; the worker bench in the Agents widget |
| Body | pearl with a rotating iridescent rim in all department hues | the department family colour |
| Gaze | at the viewer when idle (it is the one you talk to); at a worker while routing | at their work |
| Ground ring | a double ring | a single ring |

### 5.2 The Agents widget and dispatch choreography
**Widget layout:**
- the Conductor hero sits top centre
- a "bench" of worker creatures (32 px, grouped by department, state visible) sits below it
- the thread sits under the bench, with the composer pinned at the bottom
- the bench is honest: only active agents, with paused ones asleep and archived ones hidden

**Talking.** You type to the Conductor, and its eyes hop with the token stream. When it routes (M05 §6.2: `routed_to`, `route_reason`):
1. Its gaze snaps to the chosen worker on the bench (120 ms).
2. A light arc fires Conductor → worker (400 ms).
3. The worker hops and switches to talking or working.
4. The route reason prints under the reply in small text ("Sent to Ledger · keyword match"). A bad `@name` gets the Conductor's `> <` for 600 ms and the M05 fallback text.

**Dispatch to a widget on the 2.2 canvas** (M05 §6.6, and the MIOSA "lead chat directs the Space" pattern in `01-miosa-canvas.md` §3.3):
1. **Trigger:** only on the accepted-dispatch event, when M05 has written the receipt. A refused dispatch fires no flight: the Conductor winces, and the real error shows ("a receipt always means a change").
2. **Flight:** the worker lifts off the bench and flies a cubic arc (apex 18% of the distance above the chord, 650 to 900 ms by distance, `--ease-spring`). Six fading ghosts trail it, all in one instanced draw.
3. **Perch:** the worker lands on the target widget's top-right border, 24 px, eyes looking down into the widget, in the working state. Hover shows the run's progress line, and a click opens the agent sheet at Run feed.
4. **Return:** when the run finishes, the worker does a happy hop and flies home with a small glint (the receipt), and the glint drops into the thread as the receipt line.
5. **Off-screen target:** the worker flies to the nearest viewport edge and parks there with a chip ("Ledger is working in Funnel"). Clicking the chip pans the canvas to the widget.
6. **Concurrency:** at most 3 flights at a time. Several workers perched on one widget line up along its top edge.
7. **Reduced motion or Calm:** no flight. The worker fades out of the bench and into the perch in 150 ms.

### 5.3 The canvas creature layer (2.2 canvas)
- **One page-level `<canvas>`** (pointer-events none) draws every live creature that is not inside the Brain: the Agents hero, the bench, perched workers and flights. It is one WebGL2 context running the same creature program, positioned from the widgets' DOM rects (ResizeObserver and scroll listeners, read once per frame, no layout thrash).
- **Z-order:** above widget content, below floating layers (popovers, sheets, modals, toasts). It follows W03's layer scale.
- **Clicks and focus:** invisible positioned `<button>` proxies at each creature give clicks, focus and accessible names.
- **Risks:** z-order fights with widget-internal overlays (dropdowns), and the Electron flicker class of bugs (NEXT-SPEC-NOTES §1, W03). **Fallback:** each widget draws its own creatures from the baked atlas, and flights are skipped. The W03 flicker harness must pass with the layer on.

---

## 6. Tech plan

### 6.1 Libraries
- **Nothing new for rendering.** The W06 engine (WebGL2 plus Canvas 2D) and `d3-force` (already a dependency) stay.
- **WebGPU is not needed:**
  - WebGPU now ships in Chrome, Edge, Firefox and Safari 26, and Electron 45.4.1 (the FounderOS desktop's pinned version) bundles a Chromium far past 113, so it is available if a later need appears (GPU force layout above about 10k nodes)
  - an Electron 42 issue reports a crash in `requestAdapter()` in a packaged app, so a WebGPU path would need its own packaged-app test first
  - cosmos.gl shows WebGL2 handles 1M-node layouts, so nothing at FounderOS scale requires WebGPU
- **New code, all FounderOS-owned** (SPEC §2: the graph engine and avatars are the two allowed exceptions to "kit only"):

| Path | What |
|---|---|
| `web/src/creatures/glsl.ts` | The shared creature GLSL chunk: impostor, lighting, eye SDF, LOD |
| `web/src/creatures/rig.ts` | Pure: state → eye parameters, gaze springs, blink schedule. vitest |
| `web/src/creatures/palette.ts` | OKLCH families from department tokens; the hash rule; contrast checks |
| `web/src/creatures/bake.ts` | OffscreenCanvas WebGL2 → ImageBitmap atlas; replaces `avatars/atlas.ts` |
| `web/src/creatures/creature-svg.tsx` | The static SVG fallback and test renderer (gradients plus stroke eyes) |
| `web/src/creatures/layer.ts` | The canvas creature layer (§5.3): DOM-rect tracking, proxies, flights |
| `web/src/graph/scene/gl/creatures.ts` | Engine program #5, instanced; reads the existing state texture |
| `web/src/graph/layout/brain-radial.ts` | Changes: skills → satellites, Conductor in the core, staggered agent rows |
| `web/src/avatars/*` | `<AgentAvatar>` keeps its API and `deriveState()`; it draws baked creatures instead of the 12 SVG characters; `catalog.json` v2 drops characters and accessories |

### 6.2 Data feed from OptimalEngine and the runtime

| Feed | Source | Status |
|---|---|---|
| Topology, files, degree, `modified_at`, department mapping | `GET /api/v1/fos/graph?view=brain` and `view=brain_core` (W06-16; one OE read per workspace per 60 s TTL) | exists |
| Agent status | M05 `AgentSummary.status` | exists |
| Live agent state | the thread SSE: tokens, tool rows, pending approvals → `deriveState()` | exists |
| Routing | team-thread messages `routed_to`, `route_reason` | exists |
| Dispatch | M05 §6.6 accepted dispatch plus receipt | exists; emit as an SSE event on the workspace stream |
| **Knowledge reads and writes** | **new** workspace SSE `GET /api/v1/fos/brain/events`, with `knowledge.read {agent_id, run_id, target: {uri or node_slug}, at}` and `knowledge.write {agent_id, run_id, target, kind: ingest or session_commit, at}`. Go emits them when an agent's brain tool call (M07 §7: search, read, ask) completes or an ingest or `sessions/commit` succeeds. Go is the only OE caller (D5), so this needs no OE change and is honest by construction | new |
| Mapping a target to a node | an exact file node if drawn; else the department's canopy band (a pulse to the band centre); else the core | new, pure client function |
| OE states (`live`, `snapshot`, `down`, `none`, `keyword_only`) | `meta` on the graph payload | exists |

**What each OE state looks like:**
- `down` or `none`: the core dims and shows the state chip. Creatures still draw (org rings draw even when OE is down, M07 §1), and no pulses fire.
- `snapshot`: pulses are off, and the chip shows the snapshot's age.

**Demo workspace (NEXT-SPEC-NOTES §12):** the fakes emit the same events, so filming shows a living brain with no real side effects.

### 6.3 Performance and quality tests
- **`brain-perf.gl.spec.ts`**, extended:
  - fixtures `brain-530` + 60 creatures, `brain-1000` + 200 creatures, and a 1,000-creature stress (logged, not gating)
  - runs with ambient motion on, 32 concurrent pulses, and the 4× CPU throttle pass
  - asserts draw calls ≤ 6, uniform writes ≤ 8 per idle frame, GPU ms ≤ 4, 0 long tasks, 0 React commits during a hover sweep
  - fails on software rendering (SPEC §3.5)
- **`creature-layer.gl.spec.ts`:** 3 flights while the Brain idles stay inside the W06 thresholds. The W03 flicker harness passes on a canvas with 6 widgets, the layer on, and dragging and resizing.
- **`rig.test.ts` (vitest, pure):** each state's eye parameters; blink schedule determinism by seed; gaze clamp; the LOD thresholds.
- **`bake.test.ts`:**
  - the same input gives the same bitmap hash (W05-14 rule)
  - 1,000 agents fit 4096 px
  - each state's frame 0 matches its still pose
- **Pixel snapshots:** 8 states × 8 department families × dark and light, at `kgTime` frozen. These double as Brody's review sheet.
- **Contrast:** eye against body ≥ 3:1 and ring against ground ≥ 3:1, for every token on every ground.
- **Reduced motion:** with `reduce` emulated, `__kgStats.frames` is unchanged over 2 s at rest, and each state shows its still pose. Calm does the same with motion allowed.
- **Fallback:** a lost context switches to 2D (atlas creatures) within one frame, with the focus kept (W06-08 pattern).
- **Electron packaged:** the W06-47 pattern runs with the creature program compiled on a hardware renderer.

### 6.4 Phased build

| Phase | Work | Gate |
|---|---|---|
| **P0 Look dev** (first, small) | A spike page (`graph/scene/spike/`) with the creature shader, sliders for light, colour and the eye parameters, both body finishes (§7 Q4), and the sheet bake. The lookalike review in §4.7 | **Brody approves the sheet** (as W05-19). Nothing else starts until he does |
| P1 Rig and bake | `rig.ts`, `palette.ts`, `bake.ts`, `creature-svg.tsx`; `<AgentAvatar>` swaps to baked creatures behind a flag | vitest green; avatars everywhere spec (W05-15) green |
| P2 Engine program | program #5, gaze and state morph, LOD; the perf gate with creatures | the §4.6 budget green on all fixtures |
| P3 Brain redesign | layout changes (§3.2), seat lozenges, satellites, canopy motes, the Go `brain/events` SSE and pulses, lens showcase fade, Calm, Replay | page perf green; the Brain parity screenshot to Brody |
| P4 Agents widget and dispatch | the hero, bench, routing glance, creature layer, flights and perches on the 2.2 canvas | the creature-layer spec and flicker harness green |
| P5 Polish | idle choreography tuning, mobile (atlas only, except the hero), an a11y audit, removal of the old 12 characters | audit clean; W05 sheet retired |

---

## 7. Open questions for Brody (defaults taken)

| # | Question | Default |
|---|---|---|
| Q1 | `skilltreeos.io` doesn't resolve. Can you send a screenshot or screen recording of the brain graph you liked? | Build to §3; adjust after seeing it |
| Q2 | Do creatures replace the 12 animal avatars everywhere (roster, chat, notifications), or only in the Brain and the Agents widget? | **Everywhere.** One character system. The 2.1 animal sheet was never approved |
| Q3 | Who picks an agent's colour? | Hash within the department family; the owner can pick from 6 family swatches |
| Q4 | Body finish: **Satin** (opaque, soft light, window highlight) or **Glass marble** (a tinted glass shell with a glowing coloured nucleus, closer to FounderOS Glass, costlier)? | Satin; Glass marble shown on the P0 sheet for comparison |
| Q5 | Is "perfectly spherical" strict: never squash or stretch? | Strict. Only uniform breathing scale (±2%) and translation hops |
| Q6 | The Conductor: pearl and iridescent, or your brand accent? | Pearl and iridescent (it holds every department's colour) |
| Q7 | Do humans in the graph also become creatures? | No. Humans stay photo or initials discs, so a creature always means AI (honest) |
| Q8 | Skills as satellites around their agent instead of their own ring? | Yes |
| Q9 | Stay 2D (top-down wheel with 3D-shaded creatures), or tilt the Brain into a real 3D orbit camera? | 2D. 3D would need three.js and a new perf gate |
| Q10 | Should workers physically fly across the canvas to the widget they work in? | Yes, with Calm and reduced motion turning flights off |
| Q11 | Sound (soft chirps on dispatch and finish)? | None |
| Q12 | Do creatures get their own names, separate from the agent's name? | No. The agent's name is the creature's name |
| Q13 | Should the FounderOS Conductor deliberately differ from MIOSA's Optimal mascot, or share its look as one family? | Differ (§4.7). Confirm, since the products sit side by side |

---

## Sources

**Local**
- `spec/modules/M07-brain.md`; `spec/modules/M05-agents-chat.md` §3.4 to §3.5, §6.2 to §6.6
- `spec/v2/SPEC.md` §3.5; `spec/v2/workstreams/W06-brain.md` §4, §6, §8; `spec/v2/workstreams/W05-agents.md` §3.3, W05-14 to W05-16
- `spec/NEXT-SPEC-NOTES.md` §1, §6, §12
- `web/src/avatars/catalog.json`, `state.ts`, `rig.tsx`, `characters.tsx`, `budget.ts`, `avatars.css`; `web/src/graph/scene/renderer.ts`, `sprites.ts`, `gl/shaders.ts`
- `web/src/styles/glass-base.css`, `fos.css`; `desktop/package.json` (Electron 45.4.1)
- `research/v2/parity/brain.founderos.png`; `research/v2/avatars/sheet-dark.png`, `APPROVALS.md`
- `research/v3-canvas/01-miosa-canvas.md` §3; `research/v3-miosa/ui/_raw/00-home.png` (the Optimal mascot)

**Web**
- Obsidian graph view: [Obsidian Help, Graph view](https://obsidian.md/help/plugins/graph); [forum, large vault](https://forum.obsidian.md/t/obsidian-graph-view-doesnt-work-for-a-large-vault/106287); [forum, editor responsiveness (canvas switch)](https://forum.obsidian.md/t/loss-of-editor-responsiveness-when-graph-panel-is-open/4804?page=2); [Fast Graph View plugin](https://community.obsidian.md/plugins/fast-graph-view); [Advanced Graph View](https://github.com/n23eos/advanced_graph_view); [PixiJS claim, unverified](https://www.github.com/turtton/volglass/issues/24)
- Kumu: [How much data can Kumu handle](https://docs.kumu.io/frequently-asked-questions/how-much-data-can-kumu-handle); [Kumu docs, full text](https://docs.kumu.io/llms-full.txt)
- Neo4j: [NVL core library](https://neo4j.com/docs/nvl/current/core-library/); [NVL options (renderer)](https://neo4j.com/docs/api/nvl/current/interfaces/_neo4j-nvl_base.NvlOptions.html); [NVL React changelog](https://cdn.jsdelivr.net/npm/@neo4j-nvl/react@1.2.0/CHANGELOG.md); [Bloom scene interactions](https://neo4j.com/docs/bloom-user-guide/current/bloom-visual-tour/bloom-scene-interactions/); [About Bloom](https://neo4j.com/docs/bloom-user-guide/current/about-bloom/); [Bloom perspectives](https://www.neo4j.com/docs/bloom-user-guide/current/bloom-perspectives/perspective-creation/)
- cosmos.gl / Cosmograph: [cosmosgl/graph](https://github.com/cosmosgl/graph); [README v2.6.4](https://cdn.jsdelivr.net/npm/@cosmos.gl/graph@2.6.4/README.md); [OpenJS: introducing cosmos.gl](https://openjsf.org/blog/introducing-cosmos-gl); [Cosmograph concept and stack](https://cosmograph.app/docs-general/concept/); [Nightingale, a graph with a million nodes](https://nightingaledvs.com/how-to-visualize-a-graph-with-a-million-nodes/); [IIB award entry](https://www.informationisbeautifulawards.com/showcase/5231-cosmograph)
- Sigma.js: [sigma v3 README](https://unpkg.com/sigma@3.0.3/README.md); [v4 performance guide](https://v4.sigmajs.org/how-to/technical/performance/); [v4 rendering](https://v4.sigmajs.org/concepts/rendering/); [v2 release (médialab)](https://medialab.sciences-po.fr/actu/sigmajs-version-2-finally-released); [FA2 worker cookbook](https://v4.sigmajs.org/embed/cookbook/layouts/)
- Gephi: [Gephi Lite](https://gephi.org/lite/); [differences with Gephi](https://docs.gephi.org/lite/user-manual/differences-with-gephi); [ForceAtlas2 paper (PLoS One)](https://journals.plos.org/plosone/article%3Fid=10.1371/journal.pone.0098679)
- react-force-graph: [react-force-graph](https://github.com/vasturiano/react-force-graph); [three-forcegraph](https://www.github.com/vasturiano/three-forcegraph)
- Linear and Notion: [Linear project dependencies (2024-08-08)](https://linear.app/changelog/2024-08-08-project-dependencies); [Notion relations release](https://www.notion.com/releases/2022-05-03); [ClickUp request comparing graph views](https://clickup.canny.io/feature-requests/p/relationship-visualize)
- Living graphs: [How we built the GitHub globe](https://github.blog/engineering/engineering-principles/how-we-built-the-github-globe/); [Shopify BFCM 2023 globe](https://shopify.engineering/how-we-built-shopifys-bfcm-2023-globe); [collective[i] on Awwwards](https://awwwards.com/sites/collective-i)
- Sphere impostors: [WebGL molecular graphics (PMC)](https://pmc.ncbi.nlm.nih.gov/articles/PMC4489237); [PyMOL sphere.vs](https://sources.debian.org/src/pymol/2.4.0%2Bdfsg-2/data/shaders/sphere.vs); [bnsView / MegaMol](https://www.sci.utah.edu/~knolla/bnsview.pdf); [MiniMol impostor notes](https://ibiblio.org/e-notes/webxr/mini-features.htm)
- WebGPU, Electron and WebGL limits: [web.dev, WebGPU in major browsers](https://web.dev/blog/webgpu-supported-major-browsers); [New in WebGPU 146](https://developer.chrome.com/blog/new-in-webgpu-146); [Electron PR 53174 (Electron 42 WebGPU crash)](https://releases.electronjs.org/pr/53174); [Chromium graphics-dev on context limits](https://groups.google.com/a/chromium.org/g/graphics-dev/c/fmNedEEAYpA); [WebKit context-limit commit (16 elsewhere)](https://webkit.googlesource.com/WebKit/+/70e10861eb2fbd9d0862fd8702874c25ae5d8bfd%5E%21)
- Rive: [Canvas vs WebGL](https://rive.app/docs/runtimes/web/canvas-vs-webgl); [best practices](https://rive.app/docs/getting-started/best-practices)
- Accessibility: [Understanding SC 2.3.3](https://w3.org/WAI/WCAG21/Understanding/animation-from-interactions); [C39 prefers-reduced-motion](https://www.w3.org/WAI/WCAG22/Techniques/css/C39.html); [SCR40](https://www.w3.org/WAI/WCAG22/Techniques/client-side-script/SCR40)
- Lookalikes:
  - Microsoft Mico: [TechCrunch](https://techcrunch.com/2025/10/23/microsofts-mico-is-a-clippy-for-the-ai-era), [Engadget](https://www.engadget.com/ai/mico-is-microsofts-clippy-for-the-ai-age-174524597.html), [Fast Company](https://www.fastcompany.com/91427839/microsoft-mico-copilot-ai-assistant)
  - Grok companions: [NBC News](https://www.nbcnews.com/tech/internet/grok-companions-include-flirty-anime-waifu-anti-religion-panda-rcna218797), [Engadget](https://www.engadget.com/ai/groks-ai-chatbot-now-includes-companions-for-you-to-romance-133017601.html)
  - Kirby: [WiKirby](https://www.wikirby.com/wiki/Kirby), [Kotaku](https://kotaku.com/even-for-an-amorphous-pink-blob-kirby-has-changed-1684102629)
  - Super Star, Pac-Man ghosts, Susuwatari, Voltorb, Boo, Puffles, Slime and Jigglypuff are described from general knowledge; no source was retrieved for them (unverified)
