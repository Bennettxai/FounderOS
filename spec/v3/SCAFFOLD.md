# FounderOS 2.2 scaffold: Work, the multiplayer canvas (2026-12-10)

**Status:** superseded on 2026-12-10 by `spec/v3/SPEC.md`, `CONTRACTS.md` and `workstreams/`. It's kept as a record. Where the two differ, the spec wins (hosting D40, look D43). Original status: scaffold for Brody's review. It isn't the spec yet. Once Brody rules on §9, this becomes `spec/v3/SPEC.md` plus one workstream file per section. Nothing is built before that approval.

**Research behind it** (all in `research/`):

| Topic | File |
|---|---|
| MIOSA's canvas, cards and conductor | `v3-canvas/01-miosa-canvas.md` |
| Paradev: licence, architecture and import | `v3-canvas/02-terminals-paradev.md` |
| Multiplayer, sharing, the canvas engine | `v3-canvas/03-multiplayer-and-canvas.md` |
| The video widget | `v3-canvas/04-video-widget.md` |
| The Brain node tree and creatures | `v3-canvas/05-brain-and-creatures.md` |
| The whole MIOSA platform | `v3-miosa/MODEL.md` |
| The MIOSA pick list | `v3-miosa/FEATURES.md` |
| The walk of MIOSA's app | `v3-miosa/ui/` |

## 0. The idea, and the real problem it solves

Brody's brief: the main page becomes **Work**, an infinite canvas in the style of MIOSA's Space.
- A **conductor agent** sits in a chat bar at the bottom. You talk to it, and it dispatches agents.
- **Windows** hold anything in a working day: agent chats, terminals, browsers, canvases, videos being edited, WhatsApp chats, cloud computers and sandboxes, tables and databases, and app modules.
- Windows are **movable, resizable and snapping**, with smart arrange.
- A **left rail** holds Terminals (a Paradev-class build with "Import from Paradev / Orca"), the **Brain** (Optimal Engine as a redesigned node tree), **Agents** (spherical `^^` creatures, led by the conductor) and **Apps** (Studio and every other module, plus modules people add).
- **The top bar** has views, as MIOSA's does.
- **Multiplayer:** a share link puts a guest in your workspace with their cursor live, and any single window can be shared on its own.
- **A video widget** has a mini timeline, a notes window, and an expandable full timeline.

**The real problem.** A founder's work is scattered across a dozen apps, and agents work in places the founder can't see. Work puts all of it, agents included, on one surface you can see, arrange and share. The parts that make it worth paying for are the conductor's **dispatch**, which you watch happen, and **sharing**, which brings a client or teammate into the room.

**What we copy from MIOSA, and what we don't.**
- **Copied:** the structure. One canvas, a conductor bar, a module rail, views, and per-card compute.
- **Not copied:** MIOSA's visual design. It's drawn in **FounderOS Glass**. MIOSA is a supplier and Roberto is a partner, so copying their pixels is a relationship and IP risk, and it would make FounderOS look like a reskin.
- **Where we go further than MIOSA:**
  - **Snapping:** MIOSA has none, only Arrange and Fit.
  - **Live cursors:** MIOSA shows no evidence of them, only "Team can edit" and a "Live" marker.
  - **Sharing a single window.**
  - **Video, table and person-to-person chat windows:** MIOSA has no card for any of them.
  - **A cap of 20 windows per space,** against MIOSA's 10 tiles.

## 1. The page and its regions

| Region | What's there | MIOSA reference |
|---|---|---|
| Top bar | View switcher (Space, Grid, Focus, Chat; §1.1), Simple/Pro, saved layouts, **Share** (avatars, live, the link), search or ask, notifications | `01-miosa-canvas.md` §4 and §5 |
| Left rail | Work (the canvas), Terminals, Brain, Agents, Apps (opens a drawer of modules), then Settings at the bottom | `01` §2; `ui/work-app.md` |
| Canvas | An infinite, pan-and-zoom surface of windows | `01` §1 |
| Conductor bar | Pinned at the bottom: chat with the conductor in Ask, Build or Do modes; model and effort; attachments; voice; a queue; a context meter; running cost | `01` §3 |
| Needs you | Approvals and waiting sessions, as a tray beside the conductor bar | `01` §3 |

**1.1 Views:**
- **Space:** the freeform canvas.
- **Grid:** every live window tiled, for watching.
- **Focus:** one window full-screen, with the conductor bar still there.
- **Chat:** the conductor as a full-page chat with no canvas, the Simple mode for non-technical users.
- **Saved layouts:** named arrangements of windows. They store positions and never copy anything a window contains.

## 2. Canvas and window manager (workstream C)

**Engine.** Our own DOM-on-a-transformed-plane canvas, built the way the 2.1 graph engine is (SPEC §7.4).
- **Not tldraw:** it needs a commercial licence, its sync server is JavaScript, and it sends the whole document to every peer, which breaks per-window sharing.
- **Not React Flow:** it's built for node graphs and has no window manager.
- Source: `03` §2.

**What windows do:**
- Move by the title bar, resize from any edge or corner.
- **Snap** to the edges of other windows, to a grid, and to equal gaps between windows.
- **Smart arrange** packs the windows with no overlaps, grouped by what they're for.
- Fit-all, z-order and focus, minimize to the dock, expand to fill (then restore), group and ungroup, and lock a window in place.
- Close hides the window and **keeps its session** (as MIOSA does).

**Level of detail.** Below a zoom threshold, a live window becomes a **snapshot**: a terminal shows its last screen, a video its poster frame, a browser a thumbnail. It goes live again when you zoom back in. This is what keeps a busy canvas smooth (`03` §2 and §4).

**Hard limits** (set by benchmark, before multiplayer work starts):
- live windows per space, with 20 proposed
- live embedded web pages at once, with 6 proposed
- GPU-drawn terminals live at once
- videos decoding at once

**Data model.** One row per window: `fos_canvas_windows` with space, kind, `resource_ref`, rect, z, state, created_by and `rev`, plus `fos_canvas_spaces` and `fos_canvas_layouts`.
- `resource_ref` is set by the server at creation and **can't be changed afterwards**. This matters for sharing (§3).
- **Decision D-C1:** this replaces upstream BusinessOS's `workspace_desktop_spaces`, which saves the whole desktop as one blob that's overwritten every time. That loses edits when two people move things at once, and a blob can't be filtered per window. We leave upstream's table alone and don't use it (`03` risk 6).

**Window kinds, with their source and route:**

| Kind | Source | Route |
|---|---|---|
| Agent chat | Conductor or harness chats | Native, plus MIOSA runs (A1) |
| Terminal | §4 | Native, plus cloud exec |
| Browser | A MIOSA cloud browser, or an Electron webview (desktop only, can't zoom with the canvas or be shared) | **Research R-C2:** most sites refuse to be embedded |
| Computer or sandbox desktop | MIOSA desktop streaming | Embed (`*.miosa.ai`) |
| Canvas or whiteboard | Native | Native |
| Video | §6 | Native |
| Table or database | MIOSA managed data (S3), or Optimal Engine views | API |
| WhatsApp or chat | The WhatsApp Bridge or Composio (canon) | **Research R-C3:** terms and data |
| Module | Any App (§8) opens as a window | Native |
| Widget | Notes, checklist, space activity, or a custom widget the conductor builds | Native |

## 3. Multiplayer and sharing (workstream M). The hardest part

**Sync** (`03` §5):
- Each space has **one authority in the Go server**, with no sidecar process.
- Each window property is settled by **last writer wins**, and every change gets a **sequence number**, so a client that drops reconnects and resumes exactly where it left off (Figma's model).
- **Saved state** goes in Postgres: the window rows plus a change log.
- **Live state** (cursors, drags in progress, selection) stays in memory only.
- **Redis** spreads updates between servers once there are two or more.

**Presence:**
- Live cursors with names and colours, at a target of at least 20 updates a second.
- Follow a person's view, see who's looking at a window, and a live guest list.

**Share links** (`03` §3):
- **The token sits after the `#` in the URL,** so it never reaches server logs. Only its hash is stored.
- **Opening the link swaps it once for a separate guest login.**
- **Scopes:** the whole space, or **one window**.
- **Roles:** view, comment, edit, control.
- **Expiry is required** (30 days at most), and links are revocable and can be single-use.
- **Whole-space and edit links require the guest's email.**
- **Every share and every guest action goes in the audit log.**

**Isolation is enforced by the server, never by the client hiding things.** The server works out what each guest may see and sends nothing else:
- A dedicated database role adds row-level rules on top.
- `resource_ref` can't be changed, and only members can create windows.
- **Cursors are clipped on the server** to the window a guest was given.
- What a guest must never get:
  - the owner's local terminals
  - secrets
  - any other window's content
  - another workspace's anything

**Live control of terminals and desktops is the top risk** (`03` risk 2):
- **Control needs a signed-in guest, the owner's approval each time, and a time limit.**
- **A revoked guest may keep watching a MIOSA desktop stream for up to an hour.** Their streams go straight from MIOSA to the guest's browser, and we found no way to cut one off. **Research R-M1:** ask Roberto for a way to revoke a stream token.

**The bar for "secure, not laggy, doesn't break"** (set in the spec as pass/fail gates):
- **Cursor latency:** at most 150 ms at the 95th percentile within a region.
- **Reconnect** resumes with nothing lost.
- **A 2-hour soak test** with 10 guests and 20 windows.
- **A cross-tenant test suite** extended to canvas windows, cursors and share tokens.
- **A security review and a pen test of sharing before any customer uses it.**

**Depends on D1:** hosting. Multiplayer needs the hosted server, not a single Mac.

## 4. Terminals (workstream T): a Paradev-class build

**The licence allows it.** Paradev is MIT and so is Orca. We copy code from a **fixed commit**, keep their copyright notices, and never use the Paradev or Superset names (`02` §1).

**Build** (`02` §5): keep 2.1's terminal security gate and session layer (`pty-manager.ts`, `ide/term.ts`, the M06 cloud exec stream), and port four MIT pieces:
1. **The PTY daemon,** so agents keep running when you close the window, quit or update. **This is the gap that matters:** today a 2.1 terminal dies with its window.
2. **The split-pane model.**
3. **The port scanner.**
4. **The external-worktree importer and project-config parser.**

**Not ported:** Paradev's agent wrappers that rewrite `~/.claude` and `~/.codex`, and its relay and cloud parts.

**Features:**
- Projects and workspaces, each on a git worktree.
- Tabs and splits.
- Local or cloud (MIOSA) per terminal, with "Move to cloud".
- Launch an agent harness (Claude Code, Codex, OpenCode and others) on **the user's own subscription**, unmodified (canon: never pool or resell).
- Ports and previews.
- Sharing per terminal: off by default, view or control.

**Import** (`02` §3):
- **One "Import from other tools" button.** Paradev's MIT detector covers 8 tools, including **Paradev** (its real data is in `~/.paradev/host/<org>/host.db`: 18 projects and 98 workspaces on this Mac) and **Orca** (`orca-data.json`).
- **Read only named fields, never settings.** Orca's file holds a session cookie and account emails.
- **Import by reference, with no copying and no setup scripts run.**
- **It runs in Electron's main process, for the install operator only.**
- **Don't copy MIOSA's buttons:** they read the wrong file and import nothing.

**Two settled 2.1 decisions this reverses** (D-T1 and D-T2, §9):
- **The M05 spec puts running Claude Code, Codex and Superset out of scope.**
- **The local agent runner was deleted** for security (W01-SEC-15c).

This needs Brody's explicit yes and its own threat model. It also needs **one terminal engine, either Canopy or the ported daemon, never both.**

## 5. Brain (workstream B): the Optimal Engine node tree, 10x better

Source: `05`.
- **Engine:** keep 2.1's WebGL2 graph engine, which already passes its speed tests. **Add one shader that draws every creature in a single GPU call:** a perfect sphere with the `^^` eyes drawn in.
- **The Conductor lives inside the glass knowledge core.** Worker creatures perch on their department's branches, and skills become small satellites orbiting their agent.
- **Gaze:** a creature looks at what it's working on, at the Conductor when called, or at your cursor when it comes near.
- **Read and write pulses are real events only.** A new event stream from the Go backend, which is the one thing that calls Optimal Engine, drives them, so the graph never shows fake activity.
- **Zoom levels:** a glowing dot, then a shaded creature, then the full creature with its name and skills.
- **"Replay the week"** is a time-lapse of the brain growing.
- **Calm** turns off all motion, for reduced-motion users and for filming.
- **Budget:** 200 animated creatures plus the 1,000-node brain at 60 fps on an M1 MacBook Air. This replaces 2.1's budget of 5 GPU calls and 64 animated avatars.

## 6. Agents and the conductor (workstream A)

**The creature system** (`05` §3) is one shader, used everywhere: live in the Brain and the Agents widget, and as still images on every other screen.
- **The 8 states show in the eyes:** `^^` happy, `– –` asleep, `• •` needs you, `> <` error, `◡◡`, hollow, stone, plus a ring of light underneath.
- **There's no mouth.**
- **Body colour is the department's hue and never changes with state.** That's the guard against Copilot's Mico, which changes colour with mood.
- **Originality guardrails:** no lookalike of MIOSA's mascot (a dark sphere with bar eyes), Kirby, the Super Star, Pac-Man ghosts, soot sprites or the Grok companions.

**The Agents widget:**
- You talk mainly to the conductor, which plans, dispatches and reports back.
- You can open any worker to talk to it directly.
- It shows runs, approvals and costs.

**Dispatch:** the conductor glances at a worker, which **flies across the canvas, perches on the target window while it works, then flies home with a receipt glint**. It fires only once the dispatch is actually accepted.

**Runs:** local harnesses (§4) and MIOSA agent runs (FEATURES A1), with approvals (A3) and the 2.1 spend gate.
- **Risk:** MIOSA's agent service showed **90.8% uptime** over 90 days, so cloud runs need retries and a local fallback.

## 7. Video widget (workstream V)

Source: `04`.
- **The window plays a rendered proxy** (MP4, or HLS for long videos), with versions, scrubbing, a storyboard strip and a waveform.
- **A notes window** holds Studio's existing timecoded notes and revision requests.
- **The mini timeline previews cuts instantly** by skipping the cut ranges, with no render. **"Apply"** sends an edit operation to a worker, which changes the project's source and re-renders.
- **Brody's Blueprint and What Would Happen videos time every frame from the narration's words,** so a cut on them is a **word cut**.
- **The full timeline** reads a `timeline.json` each project kit writes (in the OpenTimelineIO shape). It's read-only first; manual editing comes later.
- **Rendering** runs on MIOSA sandboxes. That's easy for footage, ffmpeg and HyperFrames, but hard for three.js and Blender until MIOSA has GPUs in early 2027.
- **Not doing:**
  - reading timelines out of arbitrary Remotion code
  - two people editing a timeline live (we take turns, and the server rejects clashing edits with a 409)
  - live Remotion players on the canvas (browsers cap WebGL at about 16 contexts per page)

**Licences** (§9 D-V1):
- **HyperFrames:** Apache-2.0, free.
- **Remotion:**
  - **The Company License is needed** if FounderOS has more than 3 people: $0.01 per render, $100 a month minimum.
  - **Rendering customers' own Remotion projects in our cloud is banned** without Remotion's written approval. Email hi@remotion.dev before that phase.
  - Brody's studio may need its own licence already.

## 8. Apps (workstream P)

- **The rail entry opens a drawer:** Studio, Content Lab (if it's cleared), Funnel, Skills, Blueprint, Usage, Connections, plus modules people add.
- **A module runs as a full page or as a window on the canvas.**
- **A module manifest** names its routes, the window kinds it offers, the permissions it needs and the data it reads. That's how third-party and user modules plug in.
- **Research R-P1:** the sandbox for user-added modules (iframe isolation, a permission prompt, review), so a module can't read other windows or secrets.
- **The current 12 modules move under Apps,** and Work replaces Home as the landing page. The Home widgets become canvas widgets.

## 9. Decisions for Brody (with my default)

| # | Decision | Default |
|---|---|---|
| D1 | Host 2.1/2.2 as the platform, or keep Muhammad's V1 | **Host 2.2.** Multiplayer, sharing and cloud terminals all need a hosted server |
| D-C1 | Replace upstream's `workspace_desktop_spaces` with `fos_canvas_*` | Yes |
| D-L1 | Copy MIOSA's look, or its structure in Glass | **Structure in Glass** |
| D-T1 | Bring back local agent harnesses (reverses M05 §10 and W01-SEC-15c) | Yes, with a threat model, the user's own subscriptions, and operator-only |
| D-T2 | One terminal engine: Canopy or the ported Paradev daemon | **The ported daemon.** Canopy stays only if it adds something the daemon doesn't |
| D-M1 | Guests allowed to control terminals and desktops | Not in the first release. View and comment only; control comes after the pen test |
| D-V1 | Buy the Remotion Company License and email Remotion about customer projects | Yes to both, before the video phase |
| D-B1 | Creatures everywhere, replacing the 2.1 animal avatars (never approved) | Yes, after the look-dev sheet |
| D-B2 | Creatures that look related to MIOSA's mascot, or distinct | Distinct |
| D-A1 | MIOSA cloud agent runs, given 90.8% uptime | Local first; cloud runs behind retries |
| D-W1 | WhatsApp in a window (Bridge or Composio) | After research R-C3 |
| D-S1 | Content Lab in the public repo | Waits on Roberto |

## 10. Research the spec still needs

- **R-C2 Browser windows:** cloud browser against a desktop webview, the cost per hour, and the embed rules.
- **R-C3 WhatsApp:** the terms, the Bridge's reliability, and what gets stored.
- **R-M1:** revoking MIOSA stream tokens, from Roberto.
- **R-M2:** load tests of the Go presence path, with 10 guests, 20 windows and 2 regions.
- **R-P1:** the sandbox for user-added modules.
- **R-B1:** a screenshot of `skilltreeos.io`, Brody's named inspiration. The site doesn't resolve.
- **R-V1:** FounderOS's headcount, and Remotion's written answer.
- **Verify in MIOSA:**
  - the 576 "customer workspaces" listing on Sandboxes → Workspaces: whether it's a partner view or a leak
  - the webhook signature format
  - the concurrency caps
- **Whether Computers are generally available.**

## 11. Build order and gates

| Phase | What | Gate |
|---|---|---|
| 0 | Decisions (§9); the creature look-dev sheet; canvas benchmarks (live windows, terminals, video) | Brody approves the sheet; the benchmarks set the limits |
| 1 | The canvas and window manager, local and single-user. Every window kind as a snapshot, with terminals, chats and modules live. Work becomes the landing page. Apps drawer | The perf gate (60 fps at 20 windows), and window state survives a restart |
| 2 | Terminals: the daemon, splits, worktrees, import | Agents survive quit and update; import brings in 18 projects with no secrets read |
| 3 | The Brain redesign and creatures, the Agents widget, the conductor's dispatch flights | 200 creatures at 60 fps; pulses only from real events |
| 4 | Hosting (D1) and multiplayer (view and comment): share links, cursors, window scope | Cross-tenant suite, soak test, latency target, security review |
| 5 | The video widget, phases 1 to 3 (proxy player, notes, quick cuts, read-only timeline) | The Remotion licence is settled |
| 6 | Guest control of terminals and desktops; manual timeline editing; module sandbox | Pen test passed |
