# FounderOS 2.2: the build spec

Version 1.0, written 2026-12-10. It builds on FounderOS 2.1, which `spec/v2/SPEC.md` specified and `BUILD-REPORT-2.1.md` describes (gated at `899f16d1`, tagged `fos21-p9`). Everything here is either a change to that product or something new.

**What 2.2 is.** The landing page becomes **Work**: an infinite canvas of windows with the Conductor pinned at the bottom. You talk to the Conductor, it dispatches agents, and you watch them work in windows you can move, resize, snap, arrange and share.
- **Down the left:** Terminals, Brain, Agents and Apps.
- **Along the top:** views, saved layouts and Share.

**Inputs:**
- Brody's brief of 2026-12-10, quoted in `research/v3-canvas/README.md`.
- The scaffold, `spec/v3/SCAFFOLD.md`, and Brody's rulings on it (§1).
- Six research reports in `research/v3-canvas/`:
  - `01-miosa-canvas.md`: MIOSA's Space, cards and conductor
  - `02-terminals-paradev.md`: the Paradev licence, architecture and import
  - `03-multiplayer-and-canvas.md`: sync, sharing and the canvas engine
  - `04-video-widget.md`: the video window and timeline
  - `05-brain-and-creatures.md`: the creature system and the Brain engine
  - `06-skilltree-design.md`: the SkillTree teardown and the Instrument direction
- The MIOSA platform research in `research/v3-miosa/`: `MODEL.md`, `FEATURES.md` and `ui/`.

Where this spec and Brody's rulings disagree, the rulings win, and the spec gets fixed.

**Files:**
- **This file** holds what is shared: run rules, decisions, order, gates and the done list.
- **`spec/v3/CONTRACTS.md`** holds the portable contracts (§3.2). Every workstream builds to it, and so will Muhammad's platform.
- **`spec/v3/workstreams/*.md`** holds one spec per workstream (§4), listing its items with IDs, the test that proves each one, the files it owns, and its data and contract changes.

---

## 0. Run rules

The 2.1 run rules (`spec/v2/SPEC.md` §0) all hold. These are added or changed:

1. **GitHub is the backup.**
   - Unchanged from 2.1: `origin` (`brodyautomates/FounderOS-2.0`) stays private, the coordinator pushes `main` and the `fos22-*` tags after each commit batch, gitleaks runs before every push, and `upstream` stays push-disabled.
   - 2.2 is meant to become the open-source platform (D40). Publishing is a separate one-way step that this build doesn't do (§10, D53).
2. **Open-source hygiene from the first commit.**
   - Every new file is public-safe unless its workstream lists it as private-only in its "Owns" table.
   - Ported third-party code keeps its licence header and gets a row in `THIRD_PARTY_NOTICES.md` in the same commit. This applies to Paradev and Orca code (MIT, Paradev pinned at `0d1dedac`).
   - Other products' names appear in UI copy only as plain-text descriptive labels: an import source ("Import from Paradev"), a harness a user launches ("Claude Code", "Codex"), or a provider a window runs on ("MIOSA"). They never get logos, and they're never our branding. Paradev, Superset, Remotion and SkillTree are never used as feature names (CR45).
3. **Contracts first.**
   - A workstream changes `CONTRACTS.md` only through the coordinator, and changes its JSON Schemas in `contracts/` in the same commit.
   - The conformance suite (K0 in CONTRACTS) must pass against FounderOS in every gate from P1.
4. **Nothing visible during tests,** as in 2.1: Playwright is headless, Electron sets `FOS_HIDE_WINDOW=1`, and previews come from production builds. Multiplayer tests open several **headless** browser contexts on one machine, never a visible browser.
5. **The kit is still the only UI.** The exceptions are the same two as in 2.1, plus one:
   - the graph engine (now the Instrument Brain, workstream B)
   - the creature renderer (B, replacing the 2.1 avatars)
   - the canvas engine and its window chrome (C)

   All three are FounderOS code, and they draw only with kit tokens and motion curves.
6. **Local multiplayer only.**
   - Share links and guests are proved on one machine (D41).
   - By default the server refuses to redeem a share link from a non-loopback address (§8, `FOS_SHARE_REACH`). Opening sharing beyond the machine needs two settings at once, because it hasn't had a pen test.
   - If `FOS_SHARE_REACH` is `lan` or `any` without `FOS_SHARE_UNREVIEWED_OK=1`, the server refuses to start (CR47).
7. **Operator-only for anything that runs on the owner's Mac.** Local terminals, agent harnesses, the importer and local browser views run only in local operator mode (2.1 CR4: Electron on the owner's Mac), and are never projected to a guest.
8. **Your instructions come first.** Brody's `CLAUDE.md` and memory apply: plain language, no emojis, no em dashes in copy, and production-build previews only.

---

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| D40 | **2.2 is the open-source platform and isn't hosted by us yet.** What Muhammad built is the hosting, and the long-term base everything gets built on. 2.2 doesn't deploy anywhere | Brody, 2026-12-10 |
| D41 | **Multiplayer and per-window sharing are built in full and proved locally,** with several browsers on one machine. Production hardening, the multi-instance work and the pen test happen on Muhammad's platform | Brody, 2026-12-10 |
| D42 | **Portable contracts.** Muhammad's stack is unknown, so the canvas, sync, presence, sharing, Brain events, dispatch events, module manifest, timeline and import shapes are language-neutral contracts. They come with JSON Schemas and a black-box conformance suite that any server can run (`CONTRACTS.md`) | Brody, 2026-12-10 ("not sure" of the stack) |
| D43 | **The look.** MIOSA's structure (canvas, conductor bar, rail, views) is drawn in FounderOS Glass, never MIOSA's pixels. The Brain and the Agents widget use the **Instrument** direction (`06` §4): a bearing dial, geometric node shapes, lock-on brackets and the sweep | Brody, 2026-12-10 |
| D44 | **Agents are the `^^` sphere creatures** (`05` §3 and §4), drawn inside the Instrument Brain. Brody chose them over the sensor-slit spheres, so the slit isn't re-proposed | Brody, 2026-12-10 |
| D45 | **Local agent harnesses return.** Claude Code, Codex, OpenCode and the rest run in terminals, operator-only, on the user's own subscriptions. Their configs are never rewritten. This reverses M05 §10 and W01-SEC-15c, so it needs its own threat model (S) | Brody, 2026-12-10 |
| D46 | **One terminal engine: the ported Paradev PTY daemon** (MIT, `0d1dedac`). Canopy stays as 2.1 left it, but owns no canvas terminal | The scaffold default, not objected to on 2026-12-10 |
| D47 | **A custom canvas engine,** not tldraw or React Flow. `fos_canvas_*` rows replace upstream's `workspace_desktop_spaces` in FounderOS's web app, and upstream's table stays untouched | `03` §2 and risk 6 |
| D48 | **What guests can do in 2.2:** live cursors, clicking around the canvas, opening the windows they're allowed to see, commenting, and editing layout or content where their role allows it. **No guest control of terminals, desktops or browsers.** Control waits for the pen test on Muhammad's platform | Brody's "see their mouse clicking around"; scaffold D-M1 |
| D49 | **Work replaces Home** as the landing page. The 2.1 modules move under Apps, and Home's widgets become canvas widgets | Brief |
| D50 | **Remotion:** buy the Company License, and email hi@remotion.dev before any customer's own Remotion project is rendered by FounderOS. Until the licence is settled, the video window's "Apply" path runs only for ffmpeg and HyperFrames projects and for Brody's own kits | `04` §licences |
| D51 | **Agent runs are local first.** MIOSA cloud runs come with retries and a local fallback, because MIOSA's agent service showed 90.8% uptime | `v3-miosa/FEATURES.md` |
| D52 | **WhatsApp and user-added modules are research only in 2.2.** The window kinds are reserved in the registry and render "Not available yet" | Scaffold R-C3 and R-P1 |

---

## 2. Already done before 2.2

These shipped in 2.0 and 2.1 and are built on, not rebuilt:
- **The WebGL2 graph engine and its perf harness:** `web/src/graph/**`, 2.1 W06 and W07.
- **The terminal security gate and session layer:**
  - `desktop/src/main/terminal/pty-manager.ts`, `local-pty.ts`, `env.ts`
  - `web/src/modules/compute/ide/term.ts`
  - M06's cloud exec stream
- **Local operator mode** (2.1 CR3 and CR4), and Canopy at `/canopy` (W13).
- **The route firewall, tenancy suites and `fos_apply_tenancy`** (W01).
- **The flicker harness** (W03), the parity harness (W16) and perf-gl (W06).
- **The 2.1 avatars:** `web/src/avatars/**`, never approved. The creatures replace them (B).
- **Studio:** the Watch page, versions and timecoded notes, which the video window reuses (V).

---

## 3. Shared rules for this release

### 3.1 Release and versions
- **The release** is FounderOS 2.2, with phase tags `fos22-p0` to `fos22-p7`.
- **Migrations** use 300 to 399, allotted in §6.
- **New Go packages** go in `internal/founderos/<name>`. New web areas go in:
  - `web/src/canvas/**` (C)
  - `web/src/instrument/**` (B)
  - `web/src/creatures/**` (B)
  - `web/src/modules/work/**` (C)
  - `web/src/modules/terminals/**` (T)
  - `web/src/sync/**`, `web/src/share/**` and `web/src/guest/**` (M)
  - `web/src/video/**` (V, public; CR43)
- **Upstream touch points:** every change to upstream files is listed in `docs/founderos/CHANGES.md` in the same commit. The 2.2 plan touches none. If a workstream finds it needs one, it goes to the coordinator first.

### 3.2 Portable contracts (D42)
- **`spec/v3/CONTRACTS.md`** defines every shape another platform must speak:
  - K1 the canvas model
  - K2 the window-kind registry
  - K3 the sync protocol
  - K4 presence
  - K5 sharing and guests
  - K6 Brain events
  - K7 agent and dispatch events
  - K8 the module manifest
  - K9 the timeline and edit operations
  - K10 the import records
- **The machine-readable copies** live in `contracts/` at the repo root:
  - JSON Schema 2020-12 files, one per shape
  - `contracts/ws/*.json` for the socket messages
  - fixture files of valid and invalid examples
- **The conformance suite** is a standalone TypeScript runner, `contracts/conformance/`. It takes a base URL and credentials and checks any server, black-box, over HTTP and WebSocket. It depends on nothing in `web/` or the Go code, so Muhammad's platform can run it as is.
- **The Go server and the web client** validate against the same schemas (Go by generated types, with a drift check; web through the existing `api:gen` plus a schema check for socket messages).

### 3.3 Glass and Instrument
- **Glass is the app:** the canvas ground, window chrome, conductor bar, rail, drawers, sheets and dialogs. 2.1's rules hold: frost is pre-baked, there's no `backdrop-filter` on window chrome, and every colour is a token.
- **Instrument is the Brain and the Agents widget:** ink at three opacities, one signal accent, department colour only as a 2 px tick or stroke, no gradients and no haze. Its tokens are added to the kit through a library request (B). Until they land, B defines them in `web/src/instrument/tokens.css` as aliases of kit tokens, never raw hex.
- **The creatures** are the one warm element inside Instrument. The phase 0 look-dev sheet shows them in the dial at every zoom level, for Brody's approval before B builds past the prototype.

### 3.4 Quality bar
- **2.1 §3.3 to §3.5 hold:** keep the layout when empty, no flicker, clipping or overlap, and the 2.0 and 2.1 performance budgets.
- **Canvas budgets** (C), set by the phase 0 benchmark and then fixed:
  - 60 fps with a p95 frame of at most 20 ms while panning, zooming and dragging with 30 windows (6 iframes, 8 streaming terminals, 2 videos, 1 fake desktop stream)
  - at least 55 fps panning with 200 windows zoomed out to 0.15
  - no long task over 50 ms during interaction
- **Multiplayer targets** (M), measured locally:
  - cursor glass-to-glass p95 at most 150 ms on loopback with an injected 40 ms round trip
  - an op acknowledged, and so durable, within 250 ms at p95
  - after a disconnect, a resume that loses nothing
  - revocation closes the socket within 1 s
- **The Brain** (B) keeps 2.1's budgets, and adds 200 animated creatures plus the 1,000-node dial at 60 fps on an M1 MacBook Air-class GPU (perf-gl).
- **Motion:** one curve, `cubic-bezier(.2,.7,.2,1)`, for every canvas and Instrument transition. No springs, no bounce. Calm mode and reduced motion turn every move into an instant cut.

### 3.5 Honest or absent
- **No fake activity.** A window whose source isn't set up keeps its frame and shows Not configured with a Set up link.
- **Brain pulses, creature states and dispatch flights** come from real events (K6, K7), never from a timer.
- **Reserved window kinds** (WhatsApp, user modules) say "Not available yet" and never pretend to work.

---

## 4. Workstreams

| ID | Workstream | Spec file | What it covers |
|---|---|---|---|
| C | Canvas and Work | `C-canvas.md` | The custom canvas engine (camera, frames, snapping, smart arrange, z, groups, level of detail), the window manager, every window kind's frame and renderer slot, the views (Space, Grid, Focus, Chat), saved layouts, the rail and the top bar, Work as the landing page, Home's widgets as canvas widgets, browser windows (embed, Electron local view, MIOSA cloud browser), the conductor bar's frame, and the Needs you tray. Data: `fos_canvas_*` |
| M | Multiplayer and sharing | `M-multiplayer.md` | The room hub in Go, ops with sequence numbers and the journal, resume and the offline queue, presence and cursors, follow, share links (space and window; view, comment and edit), guest sessions, identity by email code, the projection, the `fos_share` role with restrictive RLS, the Sharing panel, audit and rate limits, the `/s` guest bundle, and the local multi-browser proof harness |
| T | Terminals | `T-terminals.md` | The ported PTY daemon (survives close, quit and update), split panes, projects and worktree workspaces, project-config scripts, the port scanner and previews, agent presets and harness launch and resume (D45), cloud terminals over M06, "Move to cloud", and "Import from other tools" (Paradev, Orca and Paradev's 8-source detector) |
| B | Brain (Instrument) and creatures | `B-brain.md` | The Instrument Brain on the 2.1 WebGL engine (the dial, three levels, rotate-to-six, breadth-first grow, lock-on, the sweep, document bands, the honest cap), the creature renderer (one shader, `^^` states, gaze, zoom levels, the sprite atlas for every other screen), K6 Brain events from the Go backend, Replay the week, Calm, and the look-dev sheet |
| A | Agents and the Conductor | `A-agents.md` | The Agents widget and page, the Conductor (plan, dispatch, report) in the conductor bar, the Ask, Build and Do modes, dispatch to windows with flights (K7), runs on local harnesses and MIOSA (D51), approvals and the spend gate, and creatures replacing the 2.1 avatars everywhere |
| V | Video window | `V-video.md` | The proxy player window (versions, scrub, storyboard, waveform), the notes window from Studio, the mini timeline with instant preview of cuts, word cuts for narration-timed kits, Apply through a worker (K9), the read-only full timeline from `timeline.json`, synced playback for guests, and the licence gate (D50) |
| P | Apps and modules | `P-apps.md` | The Apps drawer, the module manifest (K8) for every 2.1 module, opening a module as a page or a window, the module registry, and the research for user-added modules (sandbox, permissions, review). The WhatsApp research (R-C3) is also here |
| S | Security | `S-security.md` | The threat models for harnesses (D45), sharing (D48) and the importer. The cross-cutting suites: tenancy for canvas and share routes, the projection property test, the `fos_share` database test, token and log tests, the XSS corpus, origin checks, and spend abuse. The `FOS_SHARE_REACH` guard, and the pen-test scope written for Muhammad's platform |

---

## 5. Order and phases

Each phase ends with the gate in §7, in a clean worktree, and a tag.

| Phase | What | Gate adds |
|---|---|---|
| P0 | **Contracts:** `CONTRACTS.md`, the schemas, the fixtures and the conformance runner's skeleton. **S:** threat models for harnesses, sharing and the importer. **C:** the canvas benchmark harness, and a throwaway prototype to measure live-window budgets. **B:** the look-dev sheet (dial, node shapes in every state, lock-on, sweep, a mid-dive frame, creatures at every zoom) and the creature shader prototype. **V:** the licence emails drafted for Brody to send, and the timeline fixtures. **M:** nothing yet; its P1 items are in P1 | The budgets in §3.4 are written down from measurements. Brody approves the look-dev sheet (B can't pass its prototype without it) |
| P1 | **M (M-01 to M-06):** the one commit path, `canvassync.Commit`, and its journal (CR40). **A (A-01):** the conductor bar's basic chat, which C's `/` key focuses. **C:** the canvas engine and window manager, single-user; every window kind's frame, with chats, modules and widgets live and the rest as snapshots; views; saved layouts; Work as the landing page; the rail and top bar. **P:** the Apps drawer, the module manifest for every 2.1 module, modules as pages or windows. **S:** the local browser view's isolation (S-E-01 to S-E-03), since C ships `browser_local` in P1 | Canvas perf scenarios A and B. Window state survives a restart. Conformance K1, K2 and K8 pass |
| P2 | **T:** the PTY daemon, splits, worktree workspaces, config scripts, ports, presets and harnesses, cloud terminals, and the importer. Terminal windows go live on the canvas | Agents survive window close, app quit and app update. The import preview on Brody's Mac finds all 18 projects and 98 workspaces read-only (the deleted project and the archived workspaces are listed unchecked), and the secret-file canary is untouched. The harness threat-model tests pass. Conformance K10 passes |
| P3 | **B:** the Instrument Brain, the creature renderer, K6 events, Replay, Calm. **A:** the Agents widget, the Conductor, dispatch and flights, runs, and creatures everywhere. **S:** the dispatch-to-harness rules (S-H-11, S-H-12) | 200 creatures plus 1,000 nodes at 60 fps. Pulses and flights come only from real events. Conformance K6 and K7 pass |
| P4 | **Guest resolvers and `fos_share` grants from every owner:** B-75, A-41, C-90, T's migration 327 and the guest parts of T-39 and T-40, V's 343 and P's 346 (CR64). **M:** the room hub, ops, journal, resume, offline queue, presence, share links for space and window (view, comment, edit), guests, the projection, `fos_share`, the Sharing panel, audit, limits, and the `/s` bundle. **S:** the sharing suites | The local multi-browser harness passes the latency, convergence, crash, slow-consumer and revocation tests. Every S sharing suite passes. Conformance K3, K4 and K5 pass |
| P5 | **V:** the proxy player, notes, the mini timeline with instant preview, word cuts, Apply through the worker for allowed kits, the read-only full timeline, synced playback | The Apply round trip works on one Blueprint 3D project and one HyperFrames project. Conformance K9 passes |
| P6 | **Polish and handoff:** the conformance suite runs complete and documented for Muhammad's platform; `docs/founderos/HANDOFF-2.2.md` explains what to adopt and in what order; the S pen-test scope for sharing is written; `SETUP.md` and `SECURITY.md` are updated; `BUILD-REPORT-2.2.md` is written | The full gate, run twice on one build |
| P7 | **Reserved** for items that `BLOCKERS.md` holds at P6 and that clear before Brody calls the release | As P6 |

**Parallel work:** inside a phase, workstreams run in parallel when they touch different files. Each workstream spec names the files it owns. Across phases, B's prototype and T's daemon port may start in P1 on their own branches, but they merge in their own phase.

**Blockers:** a blocked item goes in `BLOCKERS.md` with exactly what it waits on, and the run continues.

---

## 6. Data, migrations, contract

- **Migration ranges:**

  | Range | Owner |
  |---|---|
  | 300–309 | C |
  | 310–319 | M |
  | 320–329 | T |
  | 330–334 | B |
  | 335–339 | A |
  | 340–344 | V |
  | 345–349 | P |
  | 350–354 | S |
  | 355–399 | the coordinator |

- **Migration rules:**
  - Every new `fos_*` table has RLS forced through `fos_apply_tenancy` and a tenancy seed.
  - Tables a guest may read also get a RESTRICTIVE policy `TO fos_share` (M, S).
- **The HTTP contract:** changes go in `docs/founderos/openapi/*.yaml`, then `scripts/fos/api-bundle.mjs`, then `npm run api:gen`. The gate fails on drift. New fragments are `canvas.yaml` (C, M), `share.yaml` (M), `terminals.yaml` (T), `instrument.yaml` (B), `conductor.yaml` (A), `video.yaml` (V) and `modules.yaml` (P).
- **Socket messages** go in the same fragments as `x-ws-messages`, the pattern `x-sse-events` already uses. They mirror `contracts/ws/*.json`, and the gate fails if the two drift.
- **Local-only data:** T's terminal state (the daemon's sessions, worktree paths, import records) lives in Postgres rows tied to the machine's `own_machine` row (M06 §6.4). Machine-specific paths are never shown to a guest or to another machine.

---

## 7. The gate (every phase)

The 2.1 gate (`spec/v2/SPEC.md` §7, including CR19, CR23 and CR27) runs, plus:
0. **The phase:** the gate of phase Pn runs with `FOS22_PHASE=Pn`, so the checks that hold items to their phase (S-TM-01, the security map) know which gate they're in.
1. **Contracts:** schema validation of every fixture, the Go and web drift checks, and from P1 the conformance suite against a freshly started local server for each K section built so far.
2. **Canvas perf** (from P1): scenarios A and B on the production build, headless GPU, judged by CR27's quiet-machine rule.
3. **Terminals** (from P2): the daemon survival tests (close, quit, the update handoff) and the importer's read-only canary, all in Electron with the window hidden.
4. **Multiplayer** (from P4): the local multi-browser harness, the Go load test at the design point (50 spaces × 10 clients × 20 Hz for 10 minutes in the gate, 30 minutes in P6), the convergence fuzz, and the crash, slow-consumer and revocation tests.
5. **Security** (from P2 for harnesses and the importer, from P4 for sharing): every S suite.

---

## 8. Environment (new or changed)

Each variable's details are in its workstream spec.

| Variable | Default | Workstream |
|---|---|---|
| `FOS_LANDING` | `work` (`home` restores 2.1's Home) | P (CR42) |
| `FOS_CANVAS_BUDGETS` | unset; the benchmark's numbers are compiled in, and this overrides them for testing | C |
| `FOS_SHARE_REACH` | `loopback`: share links redeem only from 127.0.0.1 and ::1. `lan` and `any` need `FOS_SHARE_UNREVIEWED_OK=1` as well, because sharing hasn't had a pen test | M, S |
| `FOS_SHARE_UNREVIEWED_OK` | unset | M, S |
| `FOS_SHARE_EMAIL` | `log`: the email code goes to the server log in development, because 2.2 sends no mail. `smtp` uses the 2.0 mail settings | M |
| `FOS_PTY_DAEMON_SOCKET` | `~/FounderOS/run/pty.sock`, mode 0600 | T |
| `FOS_WORKTREES_DIR` | `~/FounderOS/worktrees` | T |
| `FOS_HARNESSES` | `on` in local operator mode, and impossible to turn on anywhere else | T, S |
| `FOS_IMPORT_SOURCES` | `paradev,orca,detector` | T |
| `FOS_BRAIN_EVENTS` | `on` (K6 from the Go backend) | B |
| `FOS_INSTRUMENT` | `off` until Brody approves the look-dev sheet, then `on` (CR83) | B, A |
| `FOS_VIDEO_APPLY` | `kits`: Brody's kits plus ffmpeg and HyperFrames. `all` once D50 is settled | V |
| `FOS_MODULES_USER` | `off` (D52) | P |

---

## 9. Done list (2.2)

- [ ] Phases P0 to P6 have green gates and the tags `fos22-p0` to `fos22-p6`.
- [ ] Every item in C, M, T, B, A, V, P and S has its named test passing, or is in `BLOCKERS.md` with its reason.
- [ ] Work is the landing page. Every window kind opens, moves, resizes, snaps and arranges, and the canvas meets its budgets.
- [ ] Terminals survive close, quit and update. Brody's Paradev projects import read-only, with no secret file opened.
- [ ] The Instrument Brain and the creatures are approved on the look-dev sheet and meet their perf budget. Pulses and flights come only from real events.
- [ ] Two to ten headless browsers on one machine share a space and a single window. They meet the latency targets and converge, and a revoked guest is gone within 1 s.
- [ ] The conformance suite passes against FounderOS, and `HANDOFF-2.2.md` tells Muhammad's platform how to run it.
- [ ] The threat models, `SECURITY.md`, `SETUP.md` and `BUILD-REPORT-2.2.md` are written, and so is the sharing pen-test scope.
- [ ] `origin` is current with `main` and every `fos22-*` tag, the repo is still private, and nothing has gone to `upstream`.

---

## 10. Out of scope for 2.2

- **Hosting and deploying** (D40). Sharing beyond one machine stays behind `FOS_SHARE_REACH` until Muhammad's platform has been pen tested.
- **Multi-instance scale-out** (`03` phase C5): the Redis bus is built behind an interface and unit-tested, but it isn't run across instances.
- **Guest control** of terminals, desktops and browsers (D48).
- **Manual editing in the full timeline,** and two people editing one timeline (V).
- **User-added modules and the WhatsApp window** (D52): research only.
- **Co-edited text** (Yjs) in notes windows. Notes are last-writer-wins per block in 2.2 (`03` D-C6).
- **Publishing the open-source repo** (D53).
- **The 2.1 blockers** (`BUILD-REPORT-2.1.md`, "Waiting on Brody"). They stay where they are, and 2.2 doesn't depend on them.

---

## 11. Open decisions for Brody, with the defaults the build takes

Each default lets the build go on. Brody can overrule any of them before or during the build.

| # | Question | Default |
|---|---|---|
| D53 | **Open-source release.** 2.1's repo is private partly because the FounderOS Glass kit is proprietary and confidential (2.1 run rule 1). An open-source 2.2 needs either the kit released under an open licence, or a public build that swaps in an open kit. It also needs a decision on what stays private-only (as GladOS keeps Footage and Studio private) | **Build privately as now.** Every new 2.2 path is public-safe unless listed private. The publish step (a one-way, `publish-oss`-style copy) and the kit's licence are a separate project after 2.2 |
| D54 | FounderOS's headcount, for the Remotion licence | **Assume the licence applies** (D50). Apply runs only for allowed kits until it's settled |
| D55 | **Roberto:** a way to revoke a MIOSA stream token, and whether the "576 customer workspaces" listing is a partner view or a leak | **Guests see MIOSA desktops only through view tokens re-minted every 5 minutes,** so revocation takes effect within 5 minutes. The listing goes in `BLOCKERS.md` as a supplier security question |
| D56 | Muhammad's stack | **Contracts and conformance** (D42). `HANDOFF-2.2.md` is written for any stack |
| D57 | May the build sign up for a free SkillTree account, to see the Line view and Edit Tree? | **No.** B builds from `06` |
| D58 | The creature look-dev sheet | Brody approves it in P0. If he asks for changes, B's prototype work goes on, and the change is made before P3's gate |
| D59 | **The dev Postgres moves from `trust` to `scram-sha-256`** before harnesses ship (S Q-S-5, item S-H-19). An agent running in a harness runs as you, and today any local process can read every workspace's data. This changes your running install's connection settings | **Yes, in P2.** `make fos-dev` writes the new password into the local `.env`. Brody's running stack needs one restart, and `SETUP.md` gives the steps |
| D60 | **The AnimationSuite kit changes** that word cuts and `timeline.json` need (V K-1 to K-8, for example `fr()` returning a word index). They live in AnimationSuite on `main`, not in this repo | **Not made without Brody's go-ahead.** Until then, cuts on those projects become timecoded notes |

Each workstream spec also has its own `Q-` questions, each with a default the build takes. Only the questions above need Brody personally.

---

## 12. Coordinator rulings

These settle the conflicts the workstream writers found (2026-12-10). Where a ruling and a workstream spec disagree, the ruling wins and the spec gets fixed. Numbering starts at CR40 to stay clear of 2.1's CR1 to CR37.

| # | Ruling | Specs affected |
|---|---|---|
| CR40 | **One commit path, owned by M, landing in P1.** `canvassync.Commit` (M-02 to M-06) validates, takes the next seq, writes rows and the journal in one transaction, and is idempotent on `op_id`. C's REST save, A's system `win.create` for dispatch, and M's socket all call it. Nothing else writes `fos_canvas_windows` (M-06's static scan). The journal is M's migration 310, which lands in P1. C's 301 is reserved, and C-81 moves to M. This also settles A's worry that dispatch couldn't open windows before P4 | C, M, A |
| CR41 | **The PTY environment:** T-10 builds it (`desktop/src/main/terminals/env.ts`, an allowlist plus a strip list) for every daemon session, This Mac included. S-H-01 is the adversarial test of that module. There's one module, not two | T, S |
| CR42 | **The landing:** P owns `/`, `/home`, `FOS_LANDING` and the redirect (P-16, P-17), served by `GET /api/v1/fos/apps/state`. C owns `/work`, the rail and the widget frames. 2.1's Home specs visit `/home` | C, P |
| CR43 | **The video window is public code** in `web/src/video/**`. The player and note list it shares with Studio move there, and Studio imports them back. Studio's worker adapters and anything else Studio keeps private stay in Studio. With that, the video window works with any media version plus `timeline.json`, and the open-source build keeps it (D53, P's Q-P-4) | V, P |
| CR44 | **Creatures are B's, end to end:** `web/src/creatures/**`, the shader, the atlas, the seed vectors, the creature layer's API (`fly`, `perch`, `setState`), the `fos_agent_creatures` table (migration 330, B-52), the swatch picker (B-53) and deleting `web/src/avatars/**` (B-54). A owns the Agents widget, the roster and the conductor bar's creature, and the decision of when a flight starts (only on `dispatch.accepted`). A's migration 337 and item A-33 move to B. `fos_agent_avatars` stays read-only through 2.2 | A, B |
| CR45 | **Product names in UI copy:** see run rule 2. Harness names are plain-text labels, with no logos (T Q-T-11). V's "Open in Studio" button reads "Open project editor" | T, V, all |
| CR46 | **No springs and no shake.** Research `05`'s spring easing, error shake and Calm-mode pulses lose to SPEC §3.4. One curve everywhere, and under Calm, pulses become static highlights. Body colour never changes with state (D44), so `asleep` and `archived` show only in the eyes and ring | B, A |
| CR47 | **Reach at boot:** M's Q-M-9 is adopted. Unreviewed reach stops the server at boot, not only at redeem (run rule 6) | M, S |
| CR48 | **Roles:** `fos_app` may be granted `fos_share` with SET and without INHERIT, the one exception to W01's "member of no role". `TestRoleCatalog` is amended to allow exactly that membership | M, S, W01 |
| CR49 | **Share audit:** M keeps its own append-only `fos_share_audit` table, because `fos_activity`'s actor and topic checks have no guest or share values. The owner's Sharing panel reads it | M |
| CR50 | **The 2.1 runner was never deleted.** `desktop/src/main/agents/runner.ts` (unused) is deleted by S-H-18 in P2, before harnesses ship. T-52 corrects `SETUP.md`'s wrong sentence about W01-SEC-15c | S, T |
| CR51 | **The daemon's runtime:** it runs on a pinned Node 22 binary shipped with the app, because the Electron fuse `RunAsNode` is off and `utilityProcess` children die with the app (T Q-T-1). The fuses stay as they are | T, S |
| CR52 | **Space size:** 250 windows per space (K1 `limits`). How many are live is set by the measured budgets, not by a count (C Q-C-1). The scaffold's 20 is retired | C |
| CR53 | **Shortcuts:** fit all, 100% and zoom to selection are `Shift 0`, `Shift 1` and `Shift 2`, because `Cmd 0` and `Cmd 1` clash with app zoom and the rail keys | C |
| CR54 | **Chat windows in P1:** C mounts 2.1's existing `ThreadView` as the `agent_chat` renderer in P1, and A replaces it in P3 | C, A |
| CR55 | **K7 states:** A's CP-A1 (a separate `needs_setup` state) is rejected in favour of B's `state_reason` on `disabled`. It's one field instead of a ninth state, and it covers `paused` and `archived` too | A, B |
| CR56 | **Test ownership:** S writes the cross-cutting and attack tests (tenancy, projection property, the `fos_share` database test, token timing and races, log scans, XSS, origin refusal, spend abuse, reach spoofing, the secret canary, `k5-share-sec.ts`). M writes protocol, lifecycle, revocation timing, harness, load, fuzz, crash and the K3, K4 and K5 conformance. T writes daemon and importer unit tests, and bundles its threat-model tests for S (T-53) | M, S, T |
| CR57 | **MIOSA in a guest's view:** `computer` and `browser_cloud` windows are shareable only if MIOSA can mint a view-only token that expires within 300 s. Until that's confirmed, they're omitted from guests, and `BLOCKERS.md` holds the question for Roberto (D55, S Q-S-7) | S, M, C |
| CR58 | **Load and soak durations:** the gates run SPEC §7's 10-minute load test, and P6 runs the 30-minute one once. M's 2-hour soak is a P6 report item. The research's 24-hour soak belongs to Muhammad's platform, as part of production hardening (D41) | M |
| CR59 | **Email codes:** `FOS_SHARE_EMAIL=log` writes the code to the server log in development only. S-SH-12's log scan allows exactly that line under `log`, and fails on it under `smtp`. `smtp` goes through a `Mailer` interface over upstream's SMTP settings, tested with a fake and never run in a gate | M, S |
| CR60 | **Client frames are up to 16 KB,** so one op with 8 KB of props always fits on the socket (K1 against K3). Server frames stay at 256 KB | M, C, CONTRACTS |
| CR61 | **Guests get K6 and K7 events as `{t:"event", type, data}` frames on the guest socket,** after the projection. They have no SSE stream. M sends them. B and A register which events their windows allow (K5.5, K7) | M, B, A, CONTRACTS |
| CR62 | **Guest spend is reserved once, by M,** on the link (`spent_cents` and `held_cents`) together with `platform.Spend.Reserve`, in one transaction. A's `fos_agent_guest_turns` is the per-turn log only. It carries M's reservation id and never reserves | M, A |
| CR63 | **A `table` window is shareable only if its source is marked `guest_safe`.** Funnel leads and any other source with people's personal data aren't `guest_safe`, so those tables are omitted for guests, as P already does for Funnel journeys | C, M, P, CONTRACTS |
| CR64 | **`fos_share` policies belong to whoever registers the guest resolver,** in their own migration range, landing in P4 after M's 315 creates the role. That's T 327 (moved out of 322), V 343, P 346 (the Funnel overview and Content Lab Breakouts tables P-24 shares), and A and B for their kinds. Every such migration updates `s22-share-grants.json` in the same commit. S-I-12 runs T-47's dry-run script with `--audit`, so there's one import audit script, not two | T, V, P, A, B, S |
| CR65 | **No spec, test or doc spells a permission-bypass flag out in full.** There's one list, S's `bypass-flags.ts`, and one never-read list, S's `never-read.json`. T imports both, and the importer reads only through S's `read-guard.ts` | T, S |
| CR66 | **The Conductor and browsers in 2.2:** it drives `browser_cloud` through MIOSA, with per-site approval. On `browser_embed` it only navigates. It never reads or drives `browser_local`, which is the operator's own signed-in profile with no bridge into it. Dragging a window onto the conductor bar uses C's `beginExternalDrag` and `onDrag` | A, C |
| CR67 | **A harness is launched in S's H4 form,** never typed into a shell: `<shell> -l -c '"$@"; exec "$SHELL" -l' fos-harness <abs-bin> <args…>`. The script is a constant. The login profile loads, the prompt arrives as argv bytes, and the pane becomes a login shell when the harness exits. T-31 and S-H-06 test the same corpus | T, S |
| CR68 | **`HarnessBridge` transport:** Electron main dials Go at `/api/v1/fos/local/harness/ws` on loopback, authenticated with `FOS_OPERATOR_SECRET`. Go's `terminals.Bridge` implements A's `HarnessBridge` over it, and T-54 builds it in P3. Without Electron, `Available` answers `operator_only`. The route is local-only, isn't part of CONTRACTS, and is absent from the hosted build | T, A, S |
| CR69 | **Video window sizes are V's:** min 360×300, default 640×520 (420×900 for a 9:16 version), max 4000×3000 | C, V |
| CR70 | **K9 `affects`** lists each affected item with its effect (`removed`, `shortened` or `anchor_lost`), so V can warn before Apply | V, CONTRACTS |
| CR71 | **A guest's video content** includes signed `storyboard_url` and `waveform_url` when they exist, so guests get hover tiles and the waveform | V, M, CONTRACTS |
| CR72 | **Public video code never imports private Studio.** The public `video` package defines `Versions`, `Notes` and `ReviseJobs`. Studio implements them and registers at boot, so P-23's private-import ratchet doesn't grow. Without Studio, Apply answers `unavailable` | V, P |
| CR73 | **Small confirmations:** <ul><li>The daemon token is T's (T-03), and S-H-15 tests it.</li><li>The creature picker is manager and up, as in 2.1 D34.</li><li>A's internal `miosa` runner goes out as K7's `cloud`.</li><li>A paused agent is `disabled` with `state_reason: paused`, never `asleep`.</li><li>`terminal.status` carries `session_id`.</li><li>K10 adds the skip reasons `cli_unavailable`, `locked` and `unreadable`.</li><li>K1 Space gains `default`.</li><li>The review added C-90, C's client API and free-slot placement (`canvas.PlaceNew`), M's guest `/term` route, S-H-19 and T-54. They're confirmed.</li></ul> | all |
| CR74 | **Files several workstreams touch:** `internal/founderos/founderos.go` (route mounts), `web/playwright.config.ts` (test projects) and `docs/founderos/openapi/canvas.yaml` (C's REST paths, M's socket messages). Each workstream edits only its own block in them and commits by explicit path. On a merge conflict, the coordinator merges and reruns the gate. None of them is owned by one workstream | B, C, M, P |
| CR75 | **Keys in module windows:** P adds a shared scoped-keys hook (keys act only when the window is focused), and the three 2.1 screens that listen on the whole window (`blueprint/screen.tsx`, `funnel/overview.tsx`, `lab/frame.tsx`) each change one line to use it. Those three lines are the only edits to module screens P may make | P |
| CR76 | **Import preview:** worktrees found only by the disk source (not tracked by Paradev or Orca) start unticked. Everything imports by reference anyway, but untracked folders shouldn't come in without a look | T |
| CR77 | **"your Paradev sessions"** on the 2.1 Usage page is a descriptive data-source label under run rule 2; the branding check allows it | T |
| CR78 | **`TestNoPermissionBypassFlags` covers every form in S's bypass list** (other harnesses' allow-everything switches too), read from the list rather than copied | S, T |
| CR79 | **Threat-mapped changes without a threat-model edit:** S reviews each flagged commit. A "2.2 build review" table in THREAT-MODEL.md records the commit and the section that covers it, or the section is updated; then `security-docs-check --since-map` passes | S, all |
| CR80 | **The rail replaces the 2.1 sidebar across the whole app,** built from existing kit components now. The kit's icon rail (L-C-3) stays a library request for polish, not a blocker. The 2.1 chat dock is hidden on /work, because the conductor bar holds the bottom centre (2.1 CR21's rule) | C |
| CR81 | **Move to cloud doesn't move a running agent session.** The cloud pane starts fresh on the pushed branch, with no Resume offer: a local agent's session can't resume on another machine (T Q-T-9) | T |
| CR82 | **Re-import restores a removed project:** ticking it again in the import sheet clears its removal, and the result counts it as "restored". Nothing else restores one | T |
| CR83 | **P3 builds on main behind `FOS_INSTRUMENT`,** which defaults to off until Brody approves the look-dev sheet (B-06, D58). With it off, the shipped app keeps 2.1's Brain and avatars. Approval flips the default, and any change Brody asks for is made before P3's gate. P3's gate requires the approval and the flipped default | B, A |
| CR84 | **Tab leaves the canvas:** Tab moves between windows, and past the last window it leaves the stage for the conductor bar (Shift Tab before the first goes to the top bar). The stage is one keyboard region, never a trap, as W03's keyboard rule requires. This amends C §3.6 | C |
| CR85 | **Embeds can load https sites:** the CSP's `frame-src` adds `https:` (never `http:`), because a `browser_embed` that can only frame our own origin is useless. Embeds keep the exact sandbox (no `allow-same-origin`), `credentialless`, no referrer and http(s) navigation only. S reviews the change and records it in THREAT-MODEL.md | C, S |
| CR86 | **Monaco stays at 0.55.1 with a reasoned allow entry.** No Monaco release bundles a DOMPurify with GHSA-hrxw's fix, and the advisory applies only with `SAFE_FOR_TEMPLATES`, which Monaco's one caller never sets. Moving to 0.58.0 changes 28 import lines in the kit's `code-editor.tsx`, so it goes to the library as a request (patch ready in the scratchpad) rather than as a FounderOS edit to a kit file | security |
