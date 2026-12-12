# W07 Skills

Version 1.0, written 2026-11-23. Phase P3, after W06's P2 tag. Binding: `spec/v2/SPEC.md` §0, §3.2 to §3.5, §6, §7. Where this file and the master disagree, the master wins.

Inputs: `spec/NEXT-SPEC-NOTES.md` §7 and §15, `research/v2/03-brain-and-canopy.md` §3.8, `research/v2/01-gladOS-layouts.md` §12 (captures `skills.png` and `skills--full.png`), GladOS's `components/SkillHierarchy.tsx` read with `git show origin/main:` (Brody's own code, so its geometry may be reused), 2.0's `spec/modules/M08-skills.md`, and `W06-brain.md`, whose engine this runs on.

---

## 1. Purpose and intent

`/skills` shows the actual skill tree, growing as skills land. It is laid out the way Brody's GladOS skill hierarchy was (core, domain, group, skill), and drawn on W06's engine, so it gets the Brain's glass, glow and motion. The page takes his GladOS Skills layout: a full-width 540 px tree card, domain tabs, then a browsable grid of skill cards below. Everything M08 built (registry, versions, list, skill page, builder, import, agent links, OE indexing) stays.

**In Brody's words** (notes §7): "Skills is boring. Show the actual skill tree as skills are added, in the same or a similar design to his GladOS one, but better."

**Where it's better than the GladOS original:**
- the Brain's engine: glow, drift, particles and GPU transitions
- skills visibly growing in as they are added, live
- "Watch it grow", a replay of the library's history
- a column layout once the library passes 200 skills
- no overlapping leaves, guaranteed by test
- grouping by domain, department or agent

---

## 2. What it owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/graph/layout/skills-radial.ts`, `skills-columns.ts`, `skills-group.ts` and their tests (new) | Pure layouts |
| `web/src/graph/layout/skills.ts`, `skills-layout.test.ts` | 2.0's ring layout. Deleted by W07-19 |
| `web/src/modules/skills/**` | Page, tree, grid, reader, replay, list, skill page, builder, import, agent-sheet section |
| `web/src/app/routes/skills/**` | Routes |
| `web/tests/e2e/skills-*.spec.ts`, `skill-*.spec.ts`, `skills-data.ts`, `skills-honesty.ts`, `mocks/skills.ts`, `web/tests/e2e/gl/skills-*.gl.spec.ts`, `web/tests/e2e/layout/skills.spec.ts` | Specs |
| `web/tests/fixtures/skills/**`, including `make-skills-fixtures.mjs` (new) | Fixtures |
| `desktop/backend-go/internal/founderos/skills/**` | Registry, timeline, prefs, graph view. The two contributor lines W06 added for the `brain` views stay as W06 wrote them |
| `desktop/backend-go/internal/database/migrations/243_*.sql`, `244_*.sql` | Data |
| `docs/founderos/openapi/skills.yaml` | Contract |

**Declared touches:** `web/src/graph/scene/**`, additive only (for example a ring-burst flag on the node program). W06's `brain-perf.gl.spec.ts` and `brain-spike-perf.gl.spec.ts` must stay green after every W07 change there.

**Must not touch:**
- W06's Brain module, `graph/layout/brain-*` and `internal/founderos/brain`.
- Studio's skills mirror `fos_studio_skills` and the GladOS importer `fos-import-glados`: both are W09's (D12, D22). The registry this workstream owns is M08's `fos_skills`, a different table.
- Kit files in `web/src/components/ui/**`, the glass library repo, and `~/projects/glados` (read with `git show` only).

---

## 3. Items

Phase P3 throughout. "perf-gl" is W06-01's project.

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W07-01 | **Radial layout** `skills-radial.ts`, pure, from his GladOS hierarchy (§5.1) | vitest `skills-radial.test.ts`: every skill appears exactly once; domains sorted by count then name, the first at −π/2; group fans within `min(2.2, 0.46·G)` rad; deterministic (shuffled input gives the same positions to 2 decimals). No leaf overlap: pairwise distance ≥ 2r + 3 px at the card's scale, on the 79, 200 and 400 fixtures. The whole tree fits inside the 1,144 × 540 card with 24 px padding at every size. Layout of 400 skills takes ≤ 4 ms in Node | P3 | W06 P2 tag |
| W07-02 | **Column layout** `skills-columns.ts` (§5.2). Picked automatically above 200 skills; the user can override it | vitest `skills-columns.test.ts`: at 400 skills (one domain holding 300), every dot sits inside the card; leaf pitch ≥ 10 px; deterministic; ≤ 3 ms in Node. In `auto`, 200 skills gives radial and 201 gives columns | P3 | |
| W07-03 | **Group by** Domain (the default), Department or Agent, on the same two layouts (§5.3) | vitest `skills-group.test.ts`: in department mode, a skill linked in two departments appears once in each and the core caption counts links; in agent mode, the 16 agents with the most skills get seats and the rest share "Other agents" | P3 | |
| W07-04 | **Fixtures** from `make-skills-fixtures.mjs` (seeded): `skills-tree-79.json` (79 skills, 9 domains, matching the GladOS capture), `skills-tree-200.json` and `skills-tree-400.json`, with `appeared_at` spread over 18 months | vitest `skills-fixtures.test.ts`: exact counts; byte-identical on a second run | P3 | |
| W07-05 | **The tree on W06's engine** (§5.4): core orb, domain pearls, groups, leaves, edges, particles; tokens only | `skills-tree.gl.spec.ts`: `data-renderer="webgl2"`, and the instance count is 1 + D + G + S. Pixel snapshots at `kgTime` 0 and 3,000 on the four grounds; glyph-to-ground contrast ≥ 3:1; the Canvas 2D fallback renders with `?kgRenderer=2d` | P3 | L-W06-1 `orb` |
| W07-06 | **Page layout, parity screen `skills`** (§6): header, a 520 px search, the full-width 540 px tree card, domain tabs, then the 5-column grid grouped under "Domain · N" heads. The page scrolls; the tree never does | Layout test `web/tests/e2e/layout/skills.spec.ts` at 1440×900 and 1280×800 with `skills-tree-79`, against §6's record. Screenshot pair `research/v2/parity/skills--gladOS.png` and `skills--founderos.png` | P3 | W16 harness |
| W07-07 | **Reader sheet** `?skill=<slug>`: name, `Domain / Group`, description, status, version (12 chars), used by, builds on, runs 30d, the first 2,000 chars of the body, and Open skill page (`/skills/:slug`). It opens from a leaf or a grid card; closing it clears the param | `skills-reader.spec.ts`: from a leaf and from a card; a deep link opens it; Esc closes it and restores focus | P3 | |
| W07-08 | **Interaction** (§5.5): hover chain and lean, click domain, group or leaf, domain tabs kept in step both ways, search dims, Esc ladder, keyboard. No pan, no zoom: wheel scrolls the page | `skills-tree.spec.ts`, rewritten with one test per row of §5.5. A 600 px wheel over the card moves `scrollY` by ≥ 540 px and leaves the scene's position hash unchanged | P3 | |
| W07-09 | **Growth, live** (§5.6). A new skill draws in from its group: the twig draws, the leaf pops, a ring bursts and the count ticks. It is driven by diffing the `view=skills` payload after a `skills` topic event, so no event payload is trusted for geometry | `skills-growth.gl.spec.ts`: the mock emits `skills.created` and serves one more skill, and `kgTime` sampling matches §5.6 within 0.02. 15 additions in 1 s run at most 3 at once and settle within 4 s; 0 long tasks | P3 | |
| W07-10 | **Archive, restore and move** (§5.6): the leaf shrinks out, grows back, or travels to its new group. `skills.moved` is emitted when a PATCH changes the domain or group | Go `TestSkillsMovedEvent`; `skills-growth.gl.spec.ts` covers archive, restore and move | P3 | |
| W07-11 | **"Watch it grow" replay** (§5.7): play, pause, a scrubber, and 1×, 2× and 4× speeds | vitest `skills-replay.test.ts`: the frame at time t shows exactly the skills with `appeared_at ≤ t < archived_at`; the union layout never moves a visible node during play; the duration follows §5.7. Playwright `skills-replay.spec.ts`: Play runs to the end and returns to live; scrubbing snaps; `?replay=1&t=` opens at that date | P3 | W07-12 |
| W07-12 | **Timeline data.** Migration 243 adds `origin_created_at`, `origin_approx` and `archived_at` to `fos_skills`, with a backfill. Archive sets `archived_at` and restore clears it, in the same transaction. `GET /skills/timeline` returns at most 5,000 items | `go test ./internal/founderos/skills -run 'TestM243Migration\|TestArchiveSetsArchivedAt\|TestRestoreClearsArchivedAt\|TestTimelineOrderAndCap\|TestTimelineApproxFlag\|TestTimelineTenancy'` | P3 | |
| W07-13 | **Import keeps when skills first existed.** `/skills/import` sends each file's `lastModified`. `origin_created_at` becomes the skill's earliest file time, with `origin_approx = true`, so an import of 79 skills replays as their real history, not one burst | `TestImportOriginCreatedAt`; `skill-import.spec.ts` asserts the form carries `last_modified` per file | P3 | |
| W07-14 | **View prefs.** Migration 244 `fos_skills_view_prefs` (layout `auto`, `radial` or `columns`; group by `domain`, `department` or `agent`); `GET` and `PUT /skills/view-prefs`; the controls live in the search field's filter popover | `TestSkillsViewPrefsOwnRow` (a second user can't read the first's row); `skills-tree.spec.ts`: a pref survives a reload | P3 | |
| W07-15 | **Empty and not-set-up states keep the layout** (§3.3). With no skills, the card stays 540 px: the orb shows a dot-digit 0 and "skills", New skill and Import sit inside the card, the tabs read "All 0", and the grid area is one full-width `empty` card with the same two actions. With OE `none`, the tree works and the subline says "Not indexed: brain not set up" with a Set up link | Honesty runner "layout kept" on `/skills` (empty, OE `none`); `skills-honesty.ts` updated; the layout test passes on the empty fixture | P3 | |
| W07-16 | **Reduced motion** (§5.8) | `skills-reduced.gl.spec.ts` with `data-motion="reduced"` and with the OS emulation: 0 rAF callbacks after settle; growth shows a 2 s static highlight ring; the replay steps without tweening | P3 | |
| W07-17 | **Perf** (§7) | `skills-perf.gl.spec.ts` (perf-gl) green, with results in `test-results/skills-perf.json` and a `BUILD-LOG.md` row. Runs in every gate from P3 | P3 | W06-01 |
| W07-18 | **Keep every 2.0 Skills function.** The list view (`?view=list`), skill page, builder, import, the M05 agent sheet's skills section, and the skills ring on the Brain (now `view=brain`, W06-16). The 2.0 tree's functions map as §8 lists | `skills-list.spec.ts`, `skill-page.spec.ts`, `skill-builder.spec.ts`, `skill-import.spec.ts` and M08-U07's spec pass, with selector updates only; every M08 Go test passes | P3 | |
| W07-19 | **Remove 2.0's tree.** The three-column stage (directory, canvas, card), the stats row, `graph/layout/skills.ts` and the SVG `modules/skills/tree/canvas.tsx`. Skills no longer imports `graph/engine/sim.ts` | A guard test (`skills-imports.test.ts`) finds no import of `graph/engine/sim` or `graph/layout/skills` under `modules/skills`; route smoke passes | P3 | W07-05 to W07-08 |
| W07-20 | **Screen context** (SPEC §7.5): `selected_ids` is the open skill, else the focused domain. The summary covers counts (total, domains, unused, drafts), the focused domain's groups, whether the replay is playing and its date, and the open reader's fields | `skills-context.spec.ts` | P3 | |
| W07-21 | **Phone hook for W14.** Below 600 px the tree card is 360 px tall, the layout is columns, the tabs scroll horizontally, and the grid is 1 column | Layout test at 390×844 and 430×932 | P3 | |
| W07-22 | **Visual review set for Brody:** 10 frames over 5 s of a live growth, and 10 frames of a full replay at 2×, on `skills-tree-79` | Artifacts in `research/v2/parity/skills/` and a `BUILD-LOG.md` row | P3 | |
| W07-23 | **Contract** (§10), then `api-bundle`, then `api:gen` | `TestW07Shapes`; gate step 2 with no drift | P3 | |
| W07-24 | **Roles and tenancy.** Timeline and prefs are member reads; prefs writes touch only the caller's own row. Both are in the tenancy suite and on W01's route-firewall allow-list | `TestW07RoleMatrix`; tenancy suite; route-firewall diff test | P3 | W01 |

**Count:** 24 items, W07-01 to W07-24.

---

## 4. UI regions and kit items

| Region | Contents | Kit items |
|---|---|---|
| Header | "Skills"; the subline "{n} skills · {d} domains · {u} unused · indexed {i}" (the indexed part becomes "Not indexed: brain not set up" with a Set up link when OE is `none`); right: New skill, Import, Tree or List | `page`, `typography`, `button`, `toggle-group` |
| Search | 520 px; dims non-matches in the tree and filters the grid live; a trailing Filter button opens Layout (Auto, Radial, Columns), Group by (Domain, Department, Agent), Status, and Unused only | `input-group`, `popover`, `radio-group`, `switch`, `chip`, `kbd` |
| Tree card | Full width, 540 px, overflow hidden; the engine canvas | `card`; engine |
| Core orb | "79 skills · 9 domains", plus the newest skill's name and when | **L-W06-1 `orb`**, `count-up`, `dot-number` (for the empty 0), `typography` |
| Domain and group labels | Domain name with a count chip; group names in focus | `typography`, `badge` |
| Hover chip | Name, `Domain / Group`, owners, first seen ("about" when approximate) | `hover-card` |
| Replay bar | Floating glass pill at the card's bottom left: Play or Pause, scrubber with month marks, a date readout, and the speed | `button`, `slider` (with `marks` and `formatValue`), `toggle-group`, `typography` |
| Domain tabs | "All 79 · Client work 7 · …": alphabetical, with General last, as GladOS has them | `pill-nav` |
| Grid | Group heads "Domain · N"; cards with the name and a 2-line description | `card`, `typography` |
| Reader | `?skill=` | `sheet`, `typography`, `badge`, `item`, `code-block`, `button` |
| List view (`?view=list`) | M08 §3.2, unchanged | `data-table`, `badge`, `chip`, `switch`, `input-group`, `button` |
| Empty | Inside the card and the grid area | `empty`, `button`, `dot-number` |
| Screen-reader table | Every drawn node | `table` (visually hidden) |

**Library requests:** none new. The orb is W06's L-W06-1, and domain tints use W06's L-W06-2 tokens. The replay bar is composed from `button`, `slider` and `toggle-group`.

---

## 5. Design

### 5.1 Radial layout (from GladOS's `SkillHierarchy`)

Positions are computed in a 1,200-unit square scene, then the whole tree's bounding box is fitted uniformly into the card's inner box (the card minus 24 px), centred. On screen, a leaf's radius is never below 2.5 px.

- **Domains.** Sorted by skill count (descending), then by name. Domain i sits at angle `(i/N)·2π − π/2` on an ellipse with rx 236 and ry 150, because the card is wider than it is tall.
- **Groups.** Within a domain, sorted by count then name. They fan outward from the domain across `min(2.2, 0.46·G)` rad, centred on the domain's angle. Group k sits at radius `112 + (k mod 2)·22` from its domain, with y scaled by 0.82.
- **Leaves.** Concentric rings round their group, starting at radius 54 and stepping 42, with at least 36 units between neighbours. Each ring spreads at most 2.4 rad, centred on the group's outward angle, with y scaled by 0.82.
- **Fixed in this version.** GladOS didn't guarantee that leaves never overlap. When two leaves of neighbouring groups come within 2r + 3 px, the later group's ring start grows by 12 units until they clear. W07-01 tests this.
- **Dependency depth** (M08: `2 + min(depth, 2)`) pushes a leaf one ring outward per level of depth within its group.

### 5.2 Column layout (above 200 skills)

- **Columns.** One per domain, in the radial's order. Column width is `(cardW − 48 − (D − 1)·12) / D`, at least 96 px.
- **More than 10 domains.** The columns form two bands of 246 px each.
- **Inside a column:** the domain header (name and count, 20 px); then group blocks, each with a 14 px label and leaf dots in rows at a 12 px pitch, wrapping to the column width, 8 px between groups.
- **When a column overflows,** the pitch drops to 10 px. If it still overflows, the column ends in "+N more", which filters the grid to that domain.
- **Switching** between radial and columns interpolates positions over `--dur-page` (560 ms) on `--ease-enter`.

### 5.3 Group by

| Mode | Seats | Groups | Leaves |
|---|---|---|---|
| Domain (default) | domains, from `Domain/Group` | groups | skills |
| Department | departments, by `position` | agents in the department | skills linked to those agents. Deduped per department, as M08's `skill:<slug>@<sector>` |
| Agent | the 16 agents with the most skills, plus "Other agents" | domains | the agent's skills |

In Department and Agent modes, clicking a department or agent seat opens the M05 agent sheet or the department's agents, as the 2.0 tree's agent card did.

### 5.4 Look (W06's visual language)

**Core orb:** about 96 px at 1440×900, with the caption under it.

**Glyphs:**
- **Domain pearls:** 12 px solid discs in the domain's tint (W06's `--kg-dept-1` to `--kg-dept-8`, assigned in tree order), glowing 22%.
- **Groups:** 7 px discs in the tint at 70%.
- **Leaves:** 3.9 px dots. A draft is a dashed ring at 0.7 ink (M08). Needs setup is an outline. Archived skills aren't drawn, except while the replay plays them.

**Edges:**
- core to domain: trunks at 0.35, with W06's particles (at most 2 per trunk and 24 in all)
- domain to group: limbs at 0.18
- group to leaf: twigs at 0.12
- `builds_on` dependencies: only on hover and focus, at 0.6

**Labels:** at most 40 visible. Domain labels are always on; group labels show in focus; leaf labels show in a group's isolate view.

**Idle:** W06's drift (≤ 1.2 px), glow breathe and particles. Nothing else moves.

### 5.5 Interaction

| Input | Result |
|---|---|
| Hover a leaf (40 ms intent) | Its chain lights (core, domain, group, leaf) and its `builds_on` and used-in edges light. Everything else goes to 0.25. The scene leans up to 6 px toward the pointer, eased over `--dur-lift` 180 ms, as GladOS's did |
| Click a domain, or its tab | Focus: that domain's subtree is refitted to the card, and the other domains fold toward the core (scale 0.35, alpha 0.25). The grid filters to the domain. `--kg-dur-turn` 720 ms, `--ease` |
| Click a group | Isolate: its leaves bloom into a labelled fan (spread 2.8 rad, 16 px label rows, as GladOS did); the rest go to 0.25 |
| Click a leaf or a grid card | The reader sheet, `?skill=` |
| Type in search | Non-matches dim to 0.15 live; the grid and tab counts filter |
| Esc | Closes, in order: the reader, then the isolate, then focus, then the search text |
| Wheel, trackpad, pinch, drag | Page scroll only. No pan, no zoom |
| Tab, ← →, ↓, Enter | One tab stop into the card; ← and → move between domains; ↓ enters groups; Enter opens |

### 5.6 Growth (the motion signature)

The trigger is the `view=skills` payload diff after a `skills` topic event: ids added grow, ids removed shrink, and changed placements travel.

| Moment | Choreography | Duration and curve |
|---|---|---|
| New domain | Every domain re-seats to the new spacing; the new pearl pops at +360 ms | re-seat `--kg-dur-turn` 720 ms, `--ease`; pop `--dur-arrive` 420 ms, `--ease-spring` |
| New group | The limb draws from the domain, then the group pops | draw `--dur-draw` 600 ms, `--ease`; pop 420 ms, `--ease-spring` at +300 ms |
| New leaf | The twig draws from the group to the leaf's slot. At +360 ms the leaf pops (scale 0 to 1, with spring overshoot) and a ring bursts (radius r to 5r, alpha 0.6 to 0). The core count ticks, and the caption's "newest" line updates. Sibling leaves slide to their new ring slots | draw 600 ms, `--ease`; pop 420 ms, `--ease-spring`; burst 700 ms, `--ease-enter`; count `--dur-count` 750 ms; siblings 420 ms, `--ease` |
| Several at once | At most 3 run together, 250 ms apart. Past 12 pending, the rest settle at once with one count tick | |
| Archive | The leaf shrinks out and its twig retracts | 320 ms, `--ease` |
| Restore | The same as a new leaf, without the ring burst | |
| Move | The leaf travels to its new group | 720 ms, `--ease` |

### 5.7 "Watch it grow"

- **Data.** `GET /skills/timeline`. A skill appears at `coalesce(origin_created_at, created_at)` and leaves at `archived_at`.
- **Layout.** The union of every skill in the timeline is laid out once, in the current mode and placement, so nothing visible moves while the replay plays.
- **Duration at 1×:** `clamp(skills × 150 ms, 6 s, 40 s)`. 2× and 4× divide it.
- **Per appearance:**
  - Each appearance plays the §5.6 "new leaf" choreography with its durations divided by the speed, never under 120 ms.
  - When more than 6 appearances fall within 250 ms of replay time, they pop without the draw.
- **The scrubber.** Dragging it snaps state with no animation. Its value updates at most 10 times a second, so React commits stay ≤ 10 per second during play.
- **Live events during a replay** queue, and apply when it ends.
- **The end of the replay** hands back to the live state with a 300 ms crossfade.
- **Deep link:** `?replay=1&t=<ISO date>`.

### 5.8 Reduced motion

W06 §6.5's rules apply. In addition:
- Growth is a static highlight ring for 2 s.
- The hover lean is off.
- The replay steps without tweening: each appearance snaps in, with a 600 ms static ring.

---

## 6. Parity layout record (`skills`)

**Baseline:** `research/v2/captures/gladOS/skills.png` and `skills--full.png`, at 1440×900, with the content box at x 264 to 1408 (1,144 px). The layout test checks FounderOS's own content box, with these tolerances.

| Region | GladOS | FounderOS rule | Tolerance |
|---|---|---|---|
| Header | Title at the top left; subline under it; New skill right-aligned at the subline's height | The same, with Import and Tree or List to the left of New skill | order exact; right edge ±4 px |
| Search | 520 × 46, left-aligned, 24 px under the header | 520 × 46 at content widths ≥ 600, else full width | ±4 px |
| Tree card | Full content width × 540, 24 px under the search; overflow hidden; doesn't scroll | The same | width ±2%; height ±4 px |
| Domain tabs | One row of pills 24 px under the card: "All" first, then domains alphabetically, with General last | The same | order exact |
| Grid | Group heads "Domain · N", then cards about 219 × 88 in 5 columns with a 12 px gap; groups in the tabs' order | Columns = `clamp(floor((contentW + 12) / 231), 1, 5)`; cards at least 88 px tall; gap 12 px | columns exact; gap ±2 px |
| Scroll | The page scrolls (about 3,300 px at 79 skills); the tree card doesn't | The same; the card's position doesn't change on wheel | exact |
| Empty | (not captured in GladOS) | §3.3: every region keeps its box | boxes ±4 px of the 79-skill run |

---

## 7. Performance budget

This runs on W06's engine and harness (perf-gl, a production build, the GPU guard). Up to 200 skills must meet W06 §8's 230-node column; up to 400 skills must meet its 1,000-node column. In addition:

| Measure | Budget |
|---|---|
| A burst of 12 additions: long tasks > 50 ms | 0 |
| A burst of 12 additions: frame p95 at 60 Hz | ≤ 16.7 ms |
| Replay at 4× over `skills-tree-400`: uncapped rAF | ≥ 60 fps |
| Replay at 4× over `skills-tree-400`: React commits | ≤ 10 per second |
| Replay at 4× over `skills-tree-400`: long tasks | 0 |
| Radial to columns switch at 400 skills: uncapped rAF | ≥ 60 fps |
| Radial to columns switch at 400 skills: long tasks | 0 |
| Layout in Node: radial at 400 skills | ≤ 4 ms |
| Layout in Node: columns at 400 skills | ≤ 3 ms |
| Tree card scrolled off screen, hidden document, or reduced motion and settled | 0 frames |
| Skills layouts added to W06's shared graph chunk | ≤ 15 KB gzip |

---

## 8. 2.0 functions, and where each one lives now

| 2.0 (M08 §3.1 tree) | 2.1 |
|---|---|
| Header stats (registry, linked, unused, runs 30d, "Brain sees") | The subline (the runs total is in the list view) |
| Department chips | Group by Department |
| Lens: Skill group | Domain tabs |
| Lens: Status, Unused | The Filter popover |
| Search dims | Search dims, and also filters the grid |
| Directory | The grid |
| Skill card | The reader sheet |
| Agent card | Group by Agent, then the M05 agent sheet |
| Hover chain, Esc layering, stepping | Kept (§5.5) |
| Drag, zoom, fullscreen | Removed: no pan or zoom, as on the Brain |
| Screen-reader table | Kept |

The list view, skill page, builder, import, the agent sheet section, OE indexing, versions, dependencies and the agent tools are unchanged.

---

## 9. Data and migrations

**Range:** 243 and 244, inside W06 and W07's shared 240 to 244. `fos_skills` already has RLS forced (migration 198); the new table gets `fos_apply_tenancy` and a seed row in the tenancy suite.

`243_fos_skills_timeline.sql`:

```sql
-- W07: when each skill first existed and when it was archived, for the
-- "Watch it grow" replay. origin_created_at comes from an import's file
-- times (origin_approx = true); otherwise created_at is used.
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS origin_created_at timestamptz;
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS origin_approx boolean NOT NULL DEFAULT false;
ALTER TABLE fos_skills ADD COLUMN IF NOT EXISTS archived_at timestamptz;
-- Backfill: archived rows take updated_at, the closest record there is.
UPDATE fos_skills SET archived_at = updated_at WHERE status = 'archived' AND archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_skills_appeared
    ON fos_skills (workspace_id, (coalesce(origin_created_at, created_at)));
```

`244_fos_skills_view_prefs.sql`:

```sql
CREATE TABLE IF NOT EXISTS fos_skills_view_prefs (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id       text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    layout        text NOT NULL DEFAULT 'auto' CHECK (layout IN ('auto', 'radial', 'columns')),
    group_by      text NOT NULL DEFAULT 'domain' CHECK (group_by IN ('domain', 'department', 'agent')),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_skills_view_prefs');
DROP POLICY IF EXISTS fos_skills_view_prefs_own ON fos_skills_view_prefs;
CREATE POLICY fos_skills_view_prefs_own ON fos_skills_view_prefs AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));
```

**Env:** none new.

---

## 10. Contract fragments (`docs/founderos/openapi/skills.yaml`)

```yaml
/api/v1/fos/skills/timeline:
  get: # member, read; ?from=&to= (ISO dates, optional)
    200: { items: [{ slug, name, domain, group, appeared_at: date-time, approx: boolean,
                     archived_at: date-time|null }],          # at most 5000, ordered by appeared_at, slug
           first_at: date-time|null, now: date-time, truncated: boolean }

/api/v1/fos/skills/view-prefs:
  get: # member, read (own row; defaults when none)
    200: { layout: auto|radial|columns, group_by: domain|department|agent }
  put: # member, write (own row only)
    body: { layout?: auto|radial|columns, group_by?: domain|department|agent }
    200: prefs; 400 invalid value

/api/v1/fos/skills/import:      # multipart gains, per file part:
  # last_modified: integer, ms since the epoch (optional; the browser's File.lastModified)

# view=skills (GET /api/v1/fos/graph?view=skills) additions:
#   meta.domains: [{ name, count, groups: [{ name, count }] }]
#   skill node data: { domain, group, status, appeared_at: date-time, approx: boolean }
```

**Events** on topic `skills`:
- `skills.created`, `skills.archived` and `skills.restored` already exist; their data gains `{domain, group}`.
- New: `skills.moved` with data `{from: {domain, group}, to: {domain, group}}`.

**Web query keys:** `['skills', 'timeline']` and `['skills', 'view-prefs']`. The `skills` topic invalidates the timeline.

---

## 11. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **Imported skills all share one `created_at`** | The replay is a single burst | W07-13 keeps file times as `origin_created_at`, flagged as approximate, and the hover chip says "about" |
| **File `lastModified` is a modification time, not a creation time** | Replay dates can be later than the skill's real start | Shown as approximate. No better source exists in a browser folder pick |
| **Engine changes for Skills slow the Brain** | W06's budget regresses | W06's perf specs must stay green after every W07 change to `graph/scene/**` (§2) |
| **Very uneven domains** (one domain holding most skills) | A lopsided radial | The overlap rule (§5.1) and the column switch above 200 (§5.2); a 300-in-one-domain fixture in W07-02 |
| **GladOS geometry assumed GladOS's 1,280 × 740 frame** | A different fit inside a 1,144 × 540 card | The tree is fitted to the card's box (§5.1), and W07-01 tests containment at three sizes |

---

## 12. Open questions, mapped to master §11

| Question | Master | The default this spec builds on |
|---|---|---|
| Is skilltreeos.ai the reference? | D16 | Yes, for the engine's look, through W06. The Skills layout itself comes from Brody's own GladOS hierarchy, not from SkillTree |
| May the import write the skills mirror once? | D22 | Unaffected. The mirror (`fos_studio_skills`) is W09's. This workstream reads and writes only M08's registry |
| The column threshold | new, for the coordinator to number | Columns above 200 skills in `auto`; each user can pin Radial or Columns |
| The default grouping | new, for the coordinator to number | Domain, as GladOS had it; Department and Agent are one click away |
| Replay dates for imported skills | new, for the coordinator to number | The earliest file time, labelled approximate. If Brody wants exact dates, the GladOS importer (W09) would have to carry GladOS's own records, which it doesn't today |
