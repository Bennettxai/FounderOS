# M07 Brain

Version 1, 2026-11-22. Phase P4. Library wave W5 (plus W2 to W4 items already installed). Depends on the `oe` client (X14), `graph` package (SPEC §7.4), the llm layer (§6.9), storage (§6.14), M05 agents (for org rings) and M10 (OE connection state). M08 adds the skills layer to this view in P5.

---

## 1. Purpose and done

The Brain page is OptimalEngine seen through Go: a Knowledge tree (Bennett's `/brain` rebuilt on FounderOS data, plus a skills layer), brain files (browse, upload, ingest text and websites, see what's indexed), Ask (type-ahead search and streamed, cited answers), and global `Cmd K`. Go owns the graph service and is the only caller of OE (D5).

**Done means:**
- `GET /api/v1/fos/graph?view=knowledge` returns BusinessOS records joined with OE topology, cached, with the OE state model (`live`, `snapshot`, `down`, `none`, plus `keyword_only`) in `meta`.
- The Knowledge tree matches the geometry and interaction numbers in §3.2, its pure layout functions pass the ported determinism, symmetry and spacing tests, and it meets the performance budgets in §9.2 on the 230-node fixture.
- Files: browse OE nodes and files, upload (base64 to OE assets), ingest text, ingest a website URL (Go fetches and cleans), and see each ingest's real state.
- Ask: type-ahead from OE `/api/search`; answers via OE `/api/rag/stream` then a Go model call, streamed, with citation chips that open through `/api/read`.
- The org rings draw even when OE is down; every OE state renders honestly; nothing from GladOS's G-brain exists in the codebase.

## 2. Sources

| Source | What we take | What we leave |
|---|---|---|
| Bennett-OS `/brain` (research/04 §1 to §7; `lib/tree-layout.ts`, `lib/memory-core.ts`, `components/KnowledgeGraph.tsx` read 2026-11-22) | every geometry, physics, camera and interaction number in §3.2; the OE core mechanic; the satellites; memo isolation | Neural tab, Paperclip board seats, Stripe roster (fetched but never drawn), `BrainDump` and the brain-store, MacBook snapshot push, literal hex, the SOP monogamy invariant |
| OE API (research/05 §1.3 to §1.10) | `/api/health`, `/api/workspace`, `/api/graph`, `/api/stats`, `/api/memory-core/claim-review`, `/api/optimal/nodes/:slug/files`, `/api/search`, `/api/read`, `/api/rag/stream`, `/api/ingest`, `/api/assets`; citation contract; no URL ingest and no multipart in OE | the other ~300 routes; `/api/optimal/graph` (untyped `related_to` only); `/api/grep` |
| BusinessOS (research/01 §6) | the one-workspace-to-one-engine-workspace invariant | the `/api/optimal/*` reverse proxy (open in dev), client-side engine mirroring, `engine_sync` |
| GladOS (research/03 §1) | `Cmd K` over nav plus keywords | G-brain (`/brain` radial), Brain Files (`/database`), Knowledge Visualizer (`/knowledge`), Drift, `gbrain` CLI, brain doctor, freshness by page mtime: removed entirely |

## 3. Screens

`/brain` has three tabs, one route each: `/brain/tree` (default, `/brain` redirects), `/brain/files`, `/brain/ask`. Tabs use `tabs` (W2). Every view has `loading` (`skeleton`), `empty` (`empty`), `error` (`error-line`), `not_configured` (Set up link to `/connections#optimal-engine`), `ready`, plus the OE states in §3.5.

### 3.1 Tree: regions and library items

| Region | Contents | Library items |
|---|---|---|
| Canvas | the graph: module code on the shared engine (`web/src/graph/`), SVG, not a library item | none (D2) |
| Filter row (above the wheel) | department chips; lens select; fullscreen button | `chip` (W3), `select` (W2), `button` (W1) |
| Directory (right aside) | §3.2.10 | `scroll-area` (W2), `item` (W2), `input-group` (W2), `collapsible` (W2), `typography` (W2) |
| Detail card (left column) | department, agent, human, skill, tool, knowledge note cards | `card` (W1), `badge` (W2), `item` (W2), `button` (W1), `tick-strip` (W3) |
| Node card (sticky bottom left) | name, kind, Open, "Search the brain for {label}" | `card` (W1), `button` (W1) |
| Satellites | identity block (OE state, counts), notes counter, ask bar, legend | `badge` (W2), `stat` (W3), `dot-number` (W5), `ask` (W3), `item` (W2) |
| Vault search (core open) | note search, top left | `input-group` (W2) |
| Fullscreen | switcher, arrows, overlay detail panel; bottom sheet below 820 px | `toggle-group` (W2), `tooltip` (W2), `button` (W1), `drawer` (W4) |
| Below 1024 px | directory opens in a sheet | `sheet` (W2) |
| Screen-reader table | every drawn node: kind, label, department, status, connections | `table` (W2), visually hidden |

### 3.2 Knowledge tree: geometry and interactions

All numbers are Bennett's code values (code wins over his specs, research/04 §7). Units are viewBox units unless marked px.

#### 3.2.1 Canvas
- One SVG, `viewBox 0 0 880 600`, centre `(440, 300)`. Fills `100dvh` minus the page header (min 560 px tall); 680 px tall when not filling.
- A drifting grid layer sits behind the SVG on grounds `white`, `grey`, `black`; on `dots` the ground's own dot grid shows and the drift layer is off.
- Orbital rings are a memoised static backdrop.

#### 3.2.2 Rings (rest state, concentric sunburst)
`RING_FRAC = [0, 105, 152, 200, 248] / 600 × min(W, H)`; at 880 × 600 the radii are 0 / 105 / 152 / 200 / 248.

| Ring | Radius | FounderOS contents | Bennett's contents |
|---|---|---|---|
| 0 | 0 | core: the brain constellation; disc `R_CORE = 52`, drawn at `R_CORE + 10` | same |
| support | `ring1 × 0.68` = 71 | agents with no department (the Conductor, built-in module agents) | Paperclip board seats |
| 1 | 105 | departments (pillars), from `fos_departments` by `position`; only those with at least one worker are drawn | same |
| lead spot | `(ring1 + ring2) / 2` at the sector centre | the department's `lead`-tier agent, if any | the head seat |
| 2 | 152 | workers: agents and humans (`fos_department_people`) | SOP tasks |
| 3 | 200 | skills, one copy per department (`skill:<slug>@<dept>`); empty until M08 (P5) | workers |
| 4 | 248 | tools granted to the department's agents, one copy per department (`tool:<name>@<dept>`) | tools |

FounderOS has no SOP table: an agent's charter and instructions are its SOP, so Bennett's task ring becomes the worker ring and the monogamy invariant (one worker per task) is dropped.

#### 3.2.3 Sector rule
- Each department's angular span is proportional to `max(1, workers + skills + tools)` in it.
- `SECTOR_FILL = 0.84` of each span is used; nodes on a ring spread symmetrically across `±(span / 2) × 0.84` about the sector centre; a single node sits at the centre.
- The first department is pinned to `startAngle = −π/2` (12 o'clock). With equal weights this reproduces an evenly spaced sunburst exactly.
- Department order is `fos_departments.position`, set by the owner (Bennett put Finances beside Sales; FounderOS makes the order data).
- The resting layout is deterministic and symmetric; nodes start at rest positions (no fly-in).

#### 3.2.4 Nodes

| Kind | Radius | Rest opacity | Label at rest |
|---|---|---|---|
| `core` glyph | 18 | 1 | "Brain" |
| `department` | 15 | 1 | yes |
| support `agent` | 10 | 0.98 | yes |
| `agent`, `person` | 10 | 0.98 | yes |
| `skill` | 7 | 0.94 | no; in focus, labels over 20 chars cut to 18 plus "…" |
| `tool` | 7.5 | 0.94 | no; yes in focus |

Radii are fixed per kind (Bennett's code has no degree scaling). Everything reads lit at rest.

#### 3.2.5 Edges

| Kind | From → to | Ink token |
|---|---|---|
| `pillar` | core → department | `--kg-ink` |
| `member_of` | worker → department; page → folder | `--kg-muted` |
| `reports_to` | agent → agent | `--kg-accent` |
| `uses_skill` | agent → skill (M08) | `--kg-skill` |
| `uses_tool` | agent → tool | `--kg-tool` |
| `reads` | skill → knowledge folder (M08); drawn only on hover or selection, in the overlay layer | `--kg-mem` |
| `related` | page ↔ page (OE shared entity) | `--kg-mem` |
| `cites` | page → page (OE edge with a link relation) | `--kg-mem` |

- Unfocused org edges wear their department's tint at 0.08; hover raises incident edges to 0.6.
- Memory edges inside the core: `cites` 0.15, `related` 0.10, `member_of` 0.2.
- Unfocused edges use `edgeArc`, a quadratic bow with `bow = 0.12`.

#### 3.2.6 The core constellation
- **Distil** (server, §6.3): keep every folder; keep at most 120 pages by degree, then word count, then id.
- **Rest tier** (client, `pickRestTier(nodes, 96)`): every folder hub, up to 96 linked pages sampled round-robin across 12 angular sectors (best-linked first in each sector), plus every 3rd orphan as a rim halo. Radial spread uses a power curve of 0.52.
- **Shapes:** pages are pointy-top hexagons, radius 0.45 to 1.4 by links and words; folders are circles, radius 2.4; orphans 0.45 (core-local units, scaled by `R_CORE × coreScale`).
- **Scales:** `coreScale` 1 at rest, `38 / 52` while a department is focused, `96 / 52` when open.
- **Motion:** 14 synapse sparks travel along links (`--kg-synapse`); three CSS-animated layers (notes partitioned by id hash) drift and breathe; one stir layer runs only while the pointer is over the core; the whole constellation turns once per 150 s, driven from the camera loop, frozen while open.
- **Balance contract:** centre of mass within 0.15 of the disc radius from the centre; every quadrant holds at least 8 % of drawn notes.
- **Open (click the core):** the full distilled set draws; the camera dives (`ZOOM_CORE`); org nodes dim to 0.06 and org edges to 0.02; department spokes become tinted rays into each department; department gateways drift outward ×1.6; vault search appears top left; hovering a note lights its direct neighbours (cap 14); clicking a note opens its card and zooms (`ZOOM_NOTE`). Clicking a department from inside exits straight into that department.

#### 3.2.7 Focused department: a tree on a wheel
Click a department: the wheel turns so its sector faces the viewer, the wheel enlarges with its hub sunk below the canvas, and the department unfolds into an upright tree.

| Rule | Value |
|---|---|
| Depth bands, y as a fraction of H (`DEPTH_FRAC`) | core 0.86, department 0.76, workers 0.50, skills 0.28, tools 0.09 |
| Horizontal margin | `MARGIN = 78` |
| Min sibling spacing in a band | `MIN_BAND_GAP = 48` px (layout targets 49) |
| Labels | staggered in two rows per band |
| Tools and skills | one centred shelf per band, ordered by owner x to minimise crossings; a shared item is one node over a deterministic primary owner (first owner by slug) |
| Branch angle | at most 45° from vertical on every hop; a single child stays centred |
| Branch shape | `branchPath` cubic bezier, control points proportional to dx and dy, length adaptive |
| Branch width (`branchWidth(depth)`) | 2.8, 2.0, 1.2 (trunk to leaf) |
| Focus wheel (`focusWheel`) | hub `(W/2, 1.3 × H)`, `scale = (hub.y − H × 0.76) / ring1`, stage angle `−π/2`, squeeze 0.45 (neighbour sectors hold at the canvas sides, so a turn sweeps along the top arc) |
| Rim stepping (`wheelStageGeom`) | `dx = W/2 − 76`, `dy = 0.13 × H`, rim radius `R = (dx² + dy²) / (2 × dy)`, hub at `(W/2, 0.76 × H + R)`, one step turns `asin(dx / R)` |
| Stepping | Left and Right arrows (inline and fullscreen); infinite, direction aware, shortest way round |
| Draw-in | branches grow over 1.1 s (stroke dash offset); energy pulses travel branches, desynchronised by index; tool and skill leaves pop (scale plus fade); a soft department-tinted radial glow sits behind the tree |
| Exit | the leaving tree is drawn from live node positions and cross-fades out over 240 ms while the wheel fades in |

One tree layout per department is computed up front (the wheel carries every tree on its rim); the simulation is never rebuilt on focus.

#### 3.2.8 Camera
- One rAF loop eases the `viewBox` with pure `cameraRect` and `lerpRect`: ease 0.075, 0.3 when returning home. Per-frame writes are change guarded; no interval-driven animation.
- Zoom widths as a fraction of the canvas (aspect kept, clamped inside the canvas): `ZOOM_NODE 0.62` (node click on the home wheel), `ZOOM_NODE_SOFT 0.8` (node click inside a focused tree: no pan, held on the screen centre), `ZOOM_CORE 0.667`, `ZOOM_NOTE 0.22`, `ZOOM_OUT_PAD 0.06` (rest and tree frames breathe out past the canvas).
- Priority: selected note, then core dive, then an org selection, then the rest or tree frame. The camera tracks the selected node live.
- Labels counter-scale with `--kg-cam-k`, so text keeps one screen size at every zoom.
- Wheel scroll zooms about the cursor and dragging the background pans (non-passive listener); the next click hands control back to auto framing.
- Reduced motion: the camera snaps (`lerpRect` with t = 1) and every animation in §3.2.6 and §3.2.7 is off.

#### 3.2.9 Physics
- d3-force v3, one simulation per graph payload (`content_key`), never rebuilt on focus or selection.
- Forces: `forceLink`; `forceManyBody` strength −150; `forceRadial` to each node's ring radius; `forceX` and `forceY` strength 0.32; `forceCollide` radius r + 3 (r + 4 for a targeted node; 0.5 for non-targets while a tree is focused).
- `velocityDecay 0.62`, `alphaDecay 0.015`; reheat to alpha 0.14 on drag release and 0.2 on focus.
- Layout results are glide targets, never snaps. "Reset" snaps every node to its resting sunburst.
- Ticks are coalesced to one React render per frame (`rafThrottle`); physics ticks freely.

#### 3.2.10 Interactions

| Gesture | Result |
|---|---|
| Hover a node | lights its department chain (department, workers, skills, tools); incident edges raised; sticky node card bottom left |
| Click a department | focus (§3.2.7); department card: name, tagline, lead agent with status and Run (spend gated, M05), agents, people |
| Click an agent | agent card: charter, instructions, tier, model, reports to and reports (click through), tools, skills, computer, last run, Chat (opens the M05 agent sheet) |
| Click a human, skill, tool | human card (title, department, agents owned); skill card (description, group, version, used by, runs, Open skill page); tool card (module, class, connection state with Set up, used by) |
| Click a note | note card: title, abstract, `uri`, modified, Open (via `/brain/read`), "Ask about this" |
| Click the core | open the constellation (§3.2.6) |
| Esc (inline) | walks out one layer: card, then focus or open core, then home. Ignored while typing in an input |
| Esc (fullscreen) | open core, then card, then leaves fullscreen |
| Drag a node | follows the pointer (fixed in the sim), rejoins on release; a drag never counts as a click; pointer capture wrapped in try/catch |
| Directory | right aside 18 rem plus a 0.75 rem gap, collapsible to a slim right-edge rail; alphabetised groups Agents, Humans, Skills, Tools; click jumps (camera plus card); hover pre-lights the chain; skill and tool rows carry the slug and resolve to the copy in the focused department |
| Department chips | dim the other departments' nodes and drop their directory rows |
| Detail card | pops in a left column, expandable to 420 px; it pushes the graph narrower and never covers it |
| Lenses | Entity (Agents, Humans, Skills, Tools, Departments, Knowledge), Status (Running, Needs setup, Error, Idle), Skill group (one per `Domain/Group`, from M08). An armed lens dims everything else to the open-core values (0.06, 0.02); focus and hover outrank it |
| Fullscreen | the same SVG in a fixed overlay plus the Fullscreen API; opens straight into the department wheel; left-docked department switcher with 24 px hit dots; fixed-position Left and Right arrows (repeatable without chasing); detail panel overlaid absolutely, so opening it never resizes the graph; heavily dimmed backdrop; below 820 px the detail panel is a bottom sheet |
| Satellites | identity block (OE state with age, signals, entities, claims awaiting review), drawn-notes counter, ask bar (opens `/brain/ask?q=`), legend (core kept off the legend). They fade out whenever a department is focused or a card is open, and sit in an overlay box that avoids every graph overlay |

#### 3.2.11 Grounds, tokens and glass
- Graph tokens live in `web/src/styles/fos.css` as aliases of library tokens, per ground (`white`, `grey`, `black`, `dots`; `system` resolves to one of them): `--kg-ink` (`--g-ink`), `--kg-muted` (`--g-muted`), `--kg-edge` (`--g-viz-ink`), `--kg-accent` and `--kg-mem` (`--g-accent`), `--kg-synapse` (`--g-accent-2`), `--kg-person` (`--g-warn`), `--kg-agent` (`--g-ink`), `--kg-skill` (`--chart-3`), `--kg-tool` (`--g-muted`). Department tints come from `fos_departments.colour_token`, which must name a library token.
- The renderer reads computed token values once per change of `data-ground` or `data-accent` on `<html>` (MutationObserver), not per frame.
- Glass is on the chrome only: filter row, directory, cards, node card, satellites, lens select, fullscreen switcher, legend. Node glyphs and edges stay crisp: no `backdrop-filter` and no glass inside the SVG. With everything open (except modals), the page holds at most 12 blurred layers (library T9).

#### 3.2.12 Keyboard and accessibility
- Tab moves focus into the canvas (one tab stop); Left and Right move between departments at rest and step the wheel when focused; Up and Down move along the focused chain (department, worker, skill, tool); Enter opens the focused node's card; Escape follows §3.2.10.
- The focused node shows the library focus ring drawn in the overlay layer; its label and kind are announced politely.
- The screen-reader table lists every drawn node (kind, label, department, status, connection count) and updates with the lens and chips.
- Pointer-only gestures (drag, wheel zoom) have no keyboard equivalent requirement; every result they reach is reachable through the directory.

#### 3.2.13 Screen context sent to the chat dock (SPEC §7.5)

| Screen | `selected_ids` | Summary (≤ 4,000 chars) | Quick actions |
|---|---|---|---|
| Tree | the selected node id, else the focused department | OE state and age; counts by kind; the focused department with its workers, skills and tools; the open card's fields | "What does this department do?", "Which skills does {agent} use?", "Search the brain for {label}" |
| Files | the selected OE node slug | node name and kind, file count, last 5 ingests with state | "Summarise this folder", "What was added this week?" |
| Ask | the current ask id | the question, the numbered sources (title and `uri`), the answer's first 1,000 chars | "Explain source {n}", "Turn this answer into a task" |

### 3.3 Files (`/brain/files`)

| Region | Contents | Library items |
|---|---|---|
| Node tree | OE node forest from `/api/workspace` (name, kind, signal count), built from `parent_id` | `file-tree` (W5) |
| Files of the selected node | `/api/optimal/nodes/:slug/files` (name, path, folder, size) | `file-tree` (W5) |
| What's indexed | signals, contexts, entities, edges, memories, claims awaiting review; a failed read shows "Not reported", never 0 | `stat` (W3), `dot-number` (W5) |
| Add | Upload files, Add text, Add a website | `attachment` (W3), `dialog` (W2), `field` (W2), `input` (W2), `textarea` (W2), `button` (W1) |
| Ingest log | kind, title, source, status (`sending`, `indexed`, `failed` with the real error), by, when; Retry on failed | `data-table` (W4), `badge` (W2), `progress` (W3) |
| Preview | a context opened through `/brain/read?tier=full` | `sheet` (W2), `typography` (W2), `code-block` (W3) |

States: empty brain ("Nothing in the brain yet. Upload a file, paste text or add a website."), OE snapshot (browse disabled: "Files need a live brain; showing counts from {age}"), keyword only (no effect here), upload too large (inline error), URL refused (the reason, §6.6).

### 3.4 Ask (`/brain/ask`)

| Region | Contents | Library items |
|---|---|---|
| Composer | question; type-ahead result list under it (debounce 150 ms, min 2 chars, 8 hits, in-flight request cancelled on each keystroke); each hit is a citation row (title, abstract, score); Enter on a hit opens it, Enter in the box asks | `ask` (W3), `command` (W2) |
| Retrieval trace | OE stages as they arrive: intent, wiki hit, chunks, composing | `chain-of-thought` (W5) |
| Answer | streamed text with inline numbered chips | `message` (W3), `inline-citation` (W5) |
| Sources | numbered list: title, abstract, `uri`; click opens the preview sheet | `sources` (W5), `sheet` (W2) |
| History | the user's recent asks | `item` (W2), `scroll-area` (W2) |
| Badges | "Keyword search" when the embedder is down; model chip | `badge` (W2) |

States: `streaming`, `empty` ("Nothing in the brain matches that yet.", no model call, no spend), `cancelled`, `error` (OE or provider message), no model provider (search works; Ask shows Not set up plus Set up `/connections#llm`), OE `snapshot` or `down` (search and ask disabled with the reason).

### 3.5 OE states (what every Brain view shows)

| State | Condition | Tree core | Files and Ask | Badge |
|---|---|---|---|---|
| `live` | health readable with the key and reads succeed within the TTL | constellation | everything | Live |
| `live` + `keyword_only` | `degraded` contains `embedder` | as live | search is lexical; hybrid never requested | Live, Keyword search |
| `snapshot` | live read failed; Go's own last good read is under 24 h old, its status wasn't down, and some workspace held over 0 signals | constellation from the snapshot | disabled with "The brain is unreachable; showing a snapshot from {age}" | Snapshot, {age} old |
| `down` | OE configured, unreachable or erroring, no usable snapshot (including one over 24 h old) | disc reads "Brain is down" with the real error and Retry; org rings still draw | `error-line` with the real error; ingest returns 502 | Down |
| `none` | no OE link or key for the workspace | disc reads "Not set up" with a Set up link | `not_configured` with Set up | Not set up |

A per-call read that fails stays `null` in `meta.stats`, never 0.

### 3.6 Global search (`Cmd K`)

`command-palette` (W5 block, on `command` W2), from every page:
- **Navigation:** sidebar items (§7.3) with their digit shortcuts, matched on label, group and keywords.
- **Actions:** module-registered actions (`registerCommand({id, label, keywords, run})`), for example Add agent (M05), New skill (M08), Upload to brain.
- **Brain:** live `/brain/search` hits (async loading state, 6 hits); Enter opens the preview sheet; last row "Ask the brain: {q}" opens `/brain/ask?q=`.
- **Recent:** the last 8 opened items, per user.
- Escape returns focus to where it was. OE `none` or `down`: the Brain group shows one row with the state and the Set up link or reason.

## 4. Data

Migrations `195` to `197`, all with `workspace_id`, forced RLS, the §6.2 policy and a `workspace_id`-led index.

| Migration | Table | Columns and constraints |
|---|---|---|
| 195 `fos_brain_snapshots` | `fos_oe_snapshots` | `workspace_id uuid pk`, `captured_at`, `oe_status text` check `up|degraded`, `degraded text[]`, `warnings text[]`, `release jsonb`, `stats jsonb`, `graph jsonb` (the distilled knowledge part, ≤ 2 MB), `signals int null`, `content_key text`. One row per workspace, replaced on each good live read |
| 196 `fos_brain_ingests` | `fos_brain_ingests` | `id`, `kind` check `text|file|url`, `title` (≤ 300), `source_url text null`, `filename text null`, `mime text null`, `bytes bigint null`, `storage_key text null`, `oe_node text null`, `oe_signal_id text null`, `status` check `sending|indexed|failed`, `error_code`, `error_message`, `created_by text`, `created_at`, `finished_at`; index `(workspace_id, created_at desc)` |
| 197 `fos_brain_asks` | `fos_brain_asks` | `id`, `user_id text`, `question` (≤ 2,000), `answer text`, `rag_source text` (`wiki|chunks|memory|empty|context_package`), `sources jsonb` (citations), `used jsonb` (marker numbers kept and dropped), `model text`, `status` check `streaming|done|empty|failed|cancelled`, `usage_event_id null`, `elapsed_ms int`, `created_at`. Extra policy: `user_id = current_setting('app.user_id', true)` (asks are private) |

The graph cache is in process memory (Redis when present), not a table.

## 5. API

All under `/api/v1/fos`, behind `RequireWorkspace`. Errors per SPEC §6.3; OE failures map to 502 `oe_failed` with OE's message and ref; no OE link maps to 503 `not_configured` with `setup: "/connections#optimal-engine"`.

### 5.1 Roles

| Action | member | manager | admin | owner |
|---|---|---|---|---|
| Graph, search, read, ask, files, stats, own asks | yes | yes | yes | yes |
| Ingest text, file, URL | yes | yes | yes | yes |
| Retry someone else's failed ingest | | yes | yes | yes |

### 5.2 Routes

| Route | Body or query | Response |
|---|---|---|
| `GET /graph` | `?view=knowledge` (M07), `skills` (M08), `team` (M01), `blueprint` (M09) | `{nodes: Node[], edges: Edge[], meta}`; 400 `unknown_view` |
| `GET /brain/state` | | `{state, age_s, captured_at, keyword_only, degraded[], warnings[], release}` |
| `GET /brain/stats` | | `{signals, contexts, entities, edges, memories, claims_pending}` (each nullable) |
| `GET /brain/nodes` | | `{items: [{id, slug, name, kind, parent_id, signal_count}]}` |
| `GET /brain/nodes/:slug/files` | | `{files: [{name, path, is_dir, size, children?}]}` |
| `GET /brain/search` | `?q=&limit=8 (max 25)` | `{query, results: Citation[], total, keyword_only, inherited_hidden}` |
| `GET /brain/read` | `?uri=&tier=l0|l1|full` (default `full`) | `{uri, title, content, served_tier, requested_tier, genre, node, modified_at}` |
| `POST /brain/asks` | `{question}` | 201 `{ask_id, stream: "/api/v1/fos/brain/asks/:id/stream"}`; 412, 409 from the spend gate; 503 |
| `GET /brain/asks/:id/stream` | SSE, `Last-Event-ID` | events §5.3 |
| `POST /brain/asks/:id/cancel` | | `Ask` |
| `GET /brain/asks` | `?cursor` | the caller's asks, newest first |
| `GET /brain/asks/:id` | | `Ask` |
| `POST /brain/ingest/text` | `{title, text (≤ 1 MB), node?}` | 201 `Ingest` |
| `POST /brain/ingest/file` | multipart, ≤ 10 files, ≤ 20 MB each | 201 `{items: Ingest[]}`; 413, 415 |
| `POST /brain/ingest/url` | `{url, node?}` | 201 `Ingest`; 400 `url_refused`, 415, 422 `no_readable_text`, 502 |
| `GET /brain/ingests` | `?status=&cursor=` | `{items: Ingest[], next_cursor}` |
| `POST /brain/ingests/:id/retry` | | 202 `Ingest` |

- `Node`: `{id, kind, label, parent_id?, ring?, status, data}`; `Edge`: `{source, target, kind}` (SPEC §7.4).
- `meta`: `{view, built_at, content_key, oe: {state, age_s, captured_at, keyword_only, degraded[], warnings[]}, counts: {<kind>: n}, caps_hit: {contexts, edges, entities}, stats}`.
- `Citation`: `{uri, title, l0_abstract, score, workspace_id, inherited}` (research/05 §1.10). Hits with `inherited: true` are dropped (no org sections in this run) and counted in `inherited_hidden`.
- Every POST accepts `Idempotency-Key`.

### 5.3 Ask stream events (`x-sse-events`)

| Event | Data |
|---|---|
| `retrieval` | `{stage: intent|wiki_hit|chunks|composing, data}` (forwarded from OE) |
| `sources` | `{sources: [{n, uri, title, l0_abstract}]}` |
| `token` | `{text}` |
| `citations` | `{used: [n], dropped: [n]}` |
| `empty` | `{message}` |
| `done` | `{ask_id, elapsed_ms, rag_source, usage: {tokens_in, tokens_out, cost_cents|null}}` |
| `error` | `{code, message, ref}` |

Heartbeat every 15 s. Ingest state changes publish on the §6.5 `brain` topic.

## 6. Jobs, integrations, env, metering and spend

### 6.1 OE calls (allow-list used by M07)

`GET /api/health`, `GET /api/workspace`, `GET /api/graph`, `GET /api/stats`, `GET /api/memory-core/claim-review?limit=1`, `GET /api/optimal/nodes/:slug/files`, `GET /api/search`, `GET /api/read`, `GET /api/rag/stream`, `POST /api/ingest`, `POST /api/assets`. Every call goes through the X14 client with the workspace's scoped key and `workspace=<oe id>`, 5 s timeout (30 s for ingest and assets, none on the rag stream beyond 120 s total).

### 6.2 OE state resolver (`brain/state.go`)
- Probe `/api/health` with the key; then the reads. A good read writes `fos_oe_snapshots` and returns `live`.
- View TTL 60 s; after a failed probe, re-probe after 10 s, not on every request.
- On failure: a usable snapshot (§3.5) gives `snapshot`; else `down`. No service link or key gives `none`.
- `keyword_only` is true when `degraded` contains `embedder`.
- `/api/version` is read at boot and on each re-probe and compared with the pinned client version; a 426 `client_incompatible` resolves to `down` with OE's message (research/05 §1.11, version drift). Test: `TestClientIncompatibleIsDown`.

### 6.3 Graph service (`internal/founderos/graph`)
- **Registry:** `graph.RegisterView(name, Builder)`; M07 registers `knowledge`. Unknown view: 400. `graph.RegisterContributor(view, Contributor)` lets another module add nodes and edges to a view after its builder runs (M08 adds the skill ring in P5); contributors run in registration order and their output goes through the same validation.
- **Cache:** key `(workspace, view)`; single-flight build; the org part is invalidated by §6.5 topics `agents`, `skills`, `compute`, `brain`; the OE part expires on the 60 s TTL. `content_key` hashes the org version, OE host, counts and latest `modified_at`, so the client re-lays out only when it changes.
- **Validation:** ids unique; every edge lands on a node; node kinds and edge kinds from SPEC §7.4 only. A violation fails the build and is logged; the last good payload is served.
- **Knowledge view, org part** (Postgres, `WithWorkspaceTx`): `core`; `department:<id>`; `agent:<id>` (support ring when `department_id` is null; archived agents excluded); `person:<user_id>@<dept>`; `tool:<name>@<dept>` with `status` from `Configured()` and M10; `pillar`, `member_of`, `reports_to`, `uses_tool` edges. Skills (`skill:<slug>@<dept>`, `uses_skill`, `reads`) are added by M08 in P5.
- **Knowledge view, OE part:** `/api/workspace` nodes become `knowledge_folder` (`kf:<id>`, `parent_id` kept); `/api/graph` contexts become `knowledge_page` (`kp:<id>`, data: title, uri, genre, abstract, modified_at); page to folder `member_of` by the context's `node`; OE edges become `related` (shared entity, `data.entity`) or `cites` when the edge's relation names a link. Caps 5,000 contexts, 20,000 edges, 200 entities (flagged in `caps_hit`); then distil to 120 pages (§3.2.6).

### 6.4 Search and read
- `/brain/search` calls `/api/search?q=&workspace=&content=snippet&limit=&mode=auto`. Empty `q` returns no results without calling OE. OE 503 `busy` is retried once after its `Retry-After`.
- `/brain/read` calls `/api/read?uri=&tier=` and reports `served_tier` honestly when OE fell back.

### 6.5 Ask pipeline
1. `POST /brain/asks` writes the row (`streaming`); the stream runs on a worker with the workspace job context.
2. Call `/api/rag/stream?query=&workspace=&format=markdown&bandwidth=medium`; forward stages as `retrieval`.
3. On `envelope`: if `source` is `empty` or the body is blank, emit `empty`, store `status=empty`, stop. No model call and no spend.
4. Take `envelope.sources` (cap 10); resolve titles and abstracts with `/api/read?tier=l0` in parallel (5 s); a failed lookup keeps the `uri` and uses its last path segment as the title. Emit `sources`.
5. `llm.Run` (role `agent`, no tools), spend gate first. System prompt: answer only from the context; cite inline as `[n]` from the numbered list; say plainly when the context doesn't hold the answer. Context: `envelope.body` plus the numbered list. Stream `token`.
6. Parse `[n]` markers; keep `n` in range, remove out-of-range markers from the stored answer, emit `citations` with both lists, then `done`.
7. OE `error` events and provider errors end the stream with `error` carrying the real message.

### 6.6 Ingest
- **Text:** `/api/ingest {text, workspace, title, node?}`; `indexed` when OE returns a `signal_id`.
- **Files:** Go receives multipart, stores the original (`<ws>/brain/<ingest_id>/<name>`, §6.14), then routes by type. Text types (`.md`, `.txt`, `.csv`, `.json`, `.html`) up to 1 MB go to `/api/ingest` as text. PDF, audio (`.mp3`, `.m4a`, `.wav`) and images (`.png`, `.jpg`, `.webp`) go to `/api/assets {filename, content_base64, workspace}`. Anything else: 415. Over 20 MB: 413.
- **Website URL** (Go fetch, then OE ingest; one page, no crawl, no JavaScript):
  - `http` or `https` only. Every resolved IP is checked at dial time (DNS rebinding safe): loopback, RFC 1918 private, link-local (including 169.254.169.254), CGNAT `100.64/10`, unique-local `fc00::/7`, unspecified and multicast are refused with 400 `url_refused`.
  - At most 5 redirects, each re-checked; 10 s total; body cap 5 MB; `text/html`, `application/xhtml+xml` or `text/plain` only (else 415 "Only web pages can be added by URL; upload files instead").
  - User agent `FounderOS-Ingest/1`.
  - Clean with `go-shiori/go-readability`: title from `og:title`, then `<title>`, then the host; under 200 chars of text gives 422 `no_readable_text`.
  - Ingest with `title`, `source_id` = the final URL, and the cleaned text.
  - Tests inject a resolver policy that allows the `httptest` loopback server; production code has no loopback allowance.
- Every ingest writes `fos_brain_ingests`, `fos_activity` (topic `brain`) and an event.

### 6.7 Web data flow
- Query keys: `['graph', view]`, `['brain', 'state']`, `['brain', 'stats']`, `['brain', 'nodes']`, `['brain', 'files', slug]`, `['brain', 'ingests']`, `['brain', 'asks']`.
- The §6.5 event stream invalidates `['graph', *]` on topics `agents`, `skills`, `compute`, `brain`, and the `['brain', *]` keys on `brain`.
- The tree re-runs layout only when `meta.content_key` changes; a refetch with the same key keeps node positions and the camera.
- The layout module and renderer load as a lazy route chunk behind a skeleton with the canvas's dimensions (Bennett's dynamic import pattern), so d3-force isn't in the shell bundle.

### 6.8 Env, metering, spend
- Env: `OPTIMAL_ENGINE_URL`, `OPTIMAL_BOOTSTRAP_KEY`, `OPTIMAL_AUTH_REQUIRED=true`, `OPTIMAL_OLLAMA_URL` (SPEC §11). New: `FOS_BRAIN_UPLOAD_MAX_MB` (default 20), `FOS_BRAIN_URL_FETCH_MAX_MB` (default 5). Both go into `.env.example` and `SETUP.md` in the item that reads them.
- Ask model calls write `fos_usage_events` (`kind=llm`, `module=brain`). OE calls write `kind=oe` rows with `cost_cents` null (no price known).
- Fakes: the `oe` fake covers every route above with scenarios `ok`, `slow`, `error`, `not_configured`, plus `embedder_down` and `empty_rag`; the `llm` stub covers answers with markers.

## 7. Agent tools

| Name | Class | Args | Notes |
|---|---|---|---|
| `brain_search` | read | `{q, limit? (≤ 10)}` | returns citations; M05 renders them with `sources` and `inline-citation` |
| `brain_read` | read | `{uri, tier? (l0|l1|full)}` | content capped at 20,000 chars in the tool result |
| `brain_ask` | read | `{question}` | runs §6.5 without streaming; metered |
| `brain_files` | read | `{node_slug?}` | nodes, or one node's files |
| `brain_ingest_text` | write | `{title, text}` | |
| `brain_ingest_url` | write | `{url}` | same guard as §6.6 |

All declare `Configured()` false when the OE state is `none`, so agents never see them unconfigured.

## 8. Build items

| Id | Item | Done when | Live keys / fakes |
|---|---|---|---|
| M07-B01 | Migrations 195 to 197 with RLS (asks private) | `go test ./internal/founderos/brain -run 'TestM07Migrations|TestAsksPrivate'`; tenancy suite | fakes |
| M07-B02 | OE state resolver and snapshot store (§6.2, §3.5) | `TestOEStateResolution` (table: ok, error with fresh snapshot, error with 25 h snapshot, error with zero-signal snapshot, no link, embedder down); `TestReprobeAfter10s`; `TestFailedReadIsNull` | local OE |
| M07-B03 | Graph package: registry, cache, single-flight, topic invalidation, validation | `go test ./internal/founderos/graph -run 'TestUnknownView400|TestSingleFlight|TestInvalidatedByTopic|TestValidateEdgesLand|TestServesLastGoodOnInvalid'` | fakes |
| M07-B04 | Knowledge view builder (§6.3) | `TestKnowledgeViewShape` (fixture), `TestDistilCap120`, `TestCapsFlagged`, `TestSupportRingAgents`, `TestOrgRingsWhenOEDown`, `TestToolCopiesPerDepartment` | local OE |
| M07-B05 | Search and read | `TestSearchCitationShape`, `TestInheritedHidden`, `TestEmptyQueryNoCall`, `TestReadReportsServedTier`, `TestBusyRetriedOnce` | local OE |
| M07-B06 | Ask pipeline and stream (§6.5) | `TestAskEmptyNoModelCall`, `TestAskStreamOrder` (retrieval, sources, token, citations, done), `TestAskDropsOutOfRangeMarkers`, `TestAskMetered`, `TestAskCancel` | live: `ANTHROPIC_API_KEY` plus local OE with one ingested note |
| M07-B07 | Nodes, files, stats | `TestNodesForest`, `TestNodeFiles`, `TestStatsNullOnFailure` | local OE |
| M07-B08 | Ingest text and files (storage, then text or base64 assets) | `TestIngestTextIndexed`, `TestUploadPdfGoesToAssetsBase64`, `TestUploadMdGoesToIngest`, `TestUpload413And415`, `TestIngestFailedKeepsRealError` | local OE |
| M07-B09 | Ingest URL with the guard (§6.6) | `TestURLRefusesPrivateRanges` (each range), `TestURLRedirectToPrivateRefused`, `TestURLDialTimeRecheck`, `TestURLCleansHTML`, `TestURLNoReadableText422`, `TestURLNonHTML415` | fakes (`httptest`); live: internet access for one public page |
| M07-B10 | Brain agent tools (§7) | `TestToolRegistryContract` includes them; `TestBrainToolsHiddenWhenNone`; `TestIngestToolNeedsApproval` | fakes |
| M07-B11 | G-brain removal guard | `scripts/fos/no-gbrain`: zero hits for `gbrain`, `g-brain`, `G-Brain`, `brain-store` in `web/src` and `internal/founderos`; route table has no `/database`, `/knowledge`, `/drift` | none |
| M07-A01 | openapi for `/graph` and `/brain/**`, with `x-sse-events` and `x-action-class` | contract check green; `TestM07Shapes` | fakes |
| M07-A02 | Role matrix §5.1 | `TestM07RoleMatrix` | fakes |
| M07-U01 | Headless layout module `web/src/graph/layout/knowledge.ts` (§3.2.2 to §3.2.8 as pure functions) | vitest `knowledge-layout.test.ts`, §9.1 | none |
| M07-U02 | Renderer: SVG, one camera loop, sim once per `content_key`, rAF-throttled ticks, overlay layer for hover and selection, memoised backdrop and constellation, label counter-scale, reduced motion | vitest `renderer-memo.test.tsx` (hover over 20 notes: constellation layer renders 0 times); `reduced-motion.test.tsx` | none |
| M07-U03 | Interactions (§3.2.10): hover chain, cards, focus and wheel, core open, Esc layering, arrows, drag without click, wheel zoom and pan | Playwright `knowledge-tree.spec.ts`: one test per row of §3.2.10 | fakes |
| M07-U04 | Chrome: filter row, directory, lenses, legend, satellites (fade rules), fullscreen, screen-reader table | Playwright `knowledge-chrome.spec.ts`; axe on the page; blurred layers ≤ 12 with everything open | fakes |
| M07-U05 | Grounds and tokens (§3.2.11) | vitest `ground-recolor.test.tsx` (switching `data-ground` re-reads tokens once); Playwright contrast check: glyph vs ground ≥ 3:1 on all four grounds; no-raw-colour passes | none |
| M07-U06 | Performance acceptance (§9.2) | Playwright `knowledge-perf.spec.ts` green; numbers written to `BUILD-LOG.md` | fakes |
| M07-U07 | Files tab | Playwright `brain-files.spec.ts`: upload a PDF fixture, log shows `indexed`; private URL shows the refusal; stats show "Not reported" on failure | fakes |
| M07-U08 | Ask tab | Playwright `brain-ask.spec.ts`: type-ahead within 150 ms debounce, answer streams, chips open the preview, empty path shows no model chip usage | fakes |
| M07-U09 | `Cmd K` palette | Playwright `cmdk.spec.ts`: opens on 3 routes, Brain group loads async, "Ask the brain" lands on `/brain/ask?q=`, Escape restores focus | fakes |
| M07-U10 | OE states in every view | honesty spec: each §3.5 state renders its badge and copy; the tree draws org rings in `down` and `none` | fakes |

## 9. Tests

### 9.1 Layout unit tests (vitest, pure, deterministic)
- Same input gives the same positions to 2 decimals.
- Balanced weights reproduce an evenly spaced sunburst; first department at −π/2.
- Spacing: core disc edge (`R_CORE + 10`) to the nearest department icon edge (`ring1 − 14`) ≥ 10 at 880 × 600 and 640 × 480; min pairwise distance on rings 2 and 3 ≥ 17 px on the crowded fixture.
- Tree: band y equals `H × DEPTH_FRAC`; sibling gap ≥ 48; every hop ≤ 45°; a single child is centred; a shared tool or skill is one node over its primary owner.
- Wheel: `focusWheel` and `wheelStageGeom` values at 880 × 600 match hand-computed numbers; stepping goes the shortest way and wraps.
- Constellation: centre of mass < 0.15; each quadrant ≥ 8 %; `pickRestTier` keeps every folder, at most 96 pages, round-robin over 12 sectors, every 3rd orphan.
- Camera: `cameraRect` priority order and clamping; `lerpRect(t = 1)` snaps.

### 9.2 Performance budgets (acceptance)
Fixture `web/tests/fixtures/graph/knowledge-230.json`: about 110 org nodes and 120 knowledge nodes. Chromium runs with `--disable-frame-rate-limit --disable-gpu-vsync` so rAF isn't capped at the display rate; fps comes from rAF intervals.

| Measure | Budget | Bennett measured (2026-07-04) |
|---|---|---|
| Rest, 5 s idle | ≥ 100 fps | ~121 |
| Hover sweep across 20 nodes in 2 s | ≥ 50 fps | 50 |
| Department step, 5 arrow presses | ≥ 60 fps | 93 |
| Card open and close, 5 times | ≥ 60 fps | 96 |
| Core open, steady after the dive | ≥ 100 fps | ~121 |
| Long tasks over 50 ms during open, close, step and dive | 0 | 0 |
| Constellation layer renders during a hover sweep | 0 | n/a |
| Drawn elements in the dense layer | ≤ 400, else that layer moves to canvas (SPEC §7.4) | 520 accepted |
| `GET /graph?view=knowledge` | p95 ≤ 150 ms on a cache hit; ≤ 2 s cold with the fake OE | n/a |

### 9.3 Other
- Go: every test in §8, tenancy suite, contract check.
- Honesty: OE forced to `none` shows Not set up with a Set up link on all three tabs and in `Cmd K`; no count renders as 0 when its read failed.
- Smoke: `/brain/tree`, `/brain/files`, `/brain/ask` render on a fresh install (org rings empty, core shows the OE state).

## 10. Out of scope

- The Neural tab, voice and file capture into a brain-store (`BrainDump`), the MacBook snapshot push, Paperclip board seats, the Stripe client roster.
- OE connectors (M10 maps them), claim review screens (counts only), wiki curation, deleting knowledge from OE.
- Multi-page crawling, JavaScript rendering, authenticated pages.
- OE org sections and federation (inherited hits are hidden).
- Anything from GladOS's G-brain.
- Committing chat transcripts to OE: M05 owns `/api/sessions/commit` (M05 §6.4).

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| 1 | Core label | "Brain" (avoids an upstream product name in the UI, X02) |
| 2 | Draw departments with no workers? | No; they are listed in the directory as "No agents yet" |
| 3 | Upload cap | 20 MB per file; OE's JSON body limit for base64 assets is unverified, so the first live upload over 5 MB is logged |
| 4 | Ask model role | `agent` (Sonnet), overridable per workspace |
| 5 | Ask history visibility | Private to the asker |
| 6 | Lens dim values | The open-core values (nodes 0.06, edges 0.02); Bennett's lens dim value wasn't found in code |
| 7 | OE edge relation names for `cites` | Treated as `cites` when the relation names a link; unverified against live OE, so `related` is the fallback |
