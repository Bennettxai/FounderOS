# MIOSA's Space canvas ("Build" / "Work"): every documented capability

Internal research, 2026-12-10. Read only. The supplier name stays out of anything that ships.

**Source paths** are relative to `research/v3-miosa/`. `ui/_raw/*.md` are accessibility trees of the real MIOSA desktop app (Electron, 0.1.x) captured 2026-12-10 13:41 to 14:02; `ui/_raw/*.png` are the matching screenshots; `docs/*.md` are condensed public docs pages; `CL <month>` is a changelog entry in `docs/_root/changelog.md`.

**Read this first: what kind of evidence this is.**
- The public docs (436 pages) contain **no page about the Build / Work / Space canvas**. There is no Spaces API, no tiles API and no CLI command for Spaces, layouts or widgets (`docs/INDEX.md`, `cli/TREE.md`, `api/ENDPOINTS.md`: grep for space, canvas, tile, layout, widget, presence returns nothing canvas-related). The marketing home page gives it one line (`docs/_site/home.md`).
- So the canvas facts below come from one walk of the app: control labels, tooltips and screenshots. Anything about behaviour beyond a label (how Arrange works, what Share opens, how sync works) is **not documented**. I mark my inferences as *(inference)*.
- The docs do document the pieces the canvas is built from: Optimal (the conductor), harness chats, approvals, team chats, machines, desktop streaming, the live browser, terminals, run groups. Those facts are solid and cited to docs.

---

## 0. The screen, as it looks (from `ui/_raw/30-add-card.png`, `ui/_raw/05-command-center.png`)

- **Top bar, left:** back, forward, reload, sidebar toggle, `Layouts ▾` dropdown, then a segmented control `Chat | Space [1] | Grid`.
- **Top bar, right:** `Simple | Pro` toggle. On Command Center a `+` (new tab) and a `▾` (tab options) sit beside it.
- **Left:** module rail (Build, Terminals, Missions, Code, Releases, Customize; Command Center, MIOSA console, Settings at the bottom) and a resizable Chat list (workspace picker, sidebar presets, New chat, Search, destinations, NEEDS YOU, SPACES tree).
- **Canvas, top right, two floating pills:** `(avatar) ● Live  Share` and `− 100% +  Arrange  Fit`.
- **Cards:** floating glass windows with a title bar (icon, title, runtime badge such as `● Local`, expand ↗, `···`, ×).
- **Bottom centre:** the conductor bar: Optimal mascot avatar, `Talk to Optimal` field, model chip `GPT-6.1 Terra · Low ▾`, attach, voice history, a purple voice button. To its right a round button that adds a card (shows × while the Add card popover is open).
- **Command Center** has a dark dot-grid background (`ui/_raw/05-command-center.png`).

---

## 1. Canvas capabilities (one row each)

| # | Capability | What it does | Exact behaviour, limits, numbers | Source |
|---|---|---|---|---|
| 1 | Space | One working area in Build | "Holding a lead chat, its tiles, an optional goal and links to a task, mission or project" | `ui/_raw/06-37-what-these-words-mean.md` [147] |
| 2 | Tile cap | Max cards per Space | "One piece of content inside a space (up to 10)". What happens on the 11th is not documented | `ui/_raw/06-37-what-these-words-mean.md` [150] |
| 3 | Tile kinds (canonical list) | What a tile can be | "a chat, terminal, browser, canvas, computer, document, preview or module page" (8 kinds) | `ui/_raw/06-37-what-these-words-mean.md` [150] |
| 4 | Lead chat | The chat that runs the Space | "The chat that directs a space and coordinates any agents working alongside it" | `ui/_raw/06-37-what-these-words-mean.md` [152] |
| 5 | Acts on | Chat-to-tile control link | "The relation from a chat to another tile it can read and drive, with per-site approval for browsers" | `ui/_raw/06-37-what-these-words-mean.md` [154] |
| 6 | Many Spaces | Sidebar SPACES tree | Grouped by workspace, then by device or project (e.g. `Bennetts-MacBook-Pro.local`); `New space` (+), `All spaces`, `Spaces in other workspaces` toggle, `Workspaces shown` filter, search, `View and filters` ("Group, show and filter"), sort default "Sorted by recent activity" | `ui/_raw/00-home.md` [90]-[138] |
| 7 | Space row metadata | What each row shows | Status icon (Idle, Needs you, Ready for review), title (the first prompt), unread count, tile count `×5` / `×9`, age `19h`, and `Work chat · <harness> · <machine> · Workspace · Project`. Per-row `Session actions` menu (not opened) | `ui/_raw/00-home.md` [103]-[132]; `ui/work-app.md` §0.3 |
| 8 | Canvas zoom | Zoom the whole Space | Buttons `Zoom out`, `100%` ("Reset zoom to 100%"), `Zoom in`. **Zoom range and step are not documented.** Pinch or wheel zoom not documented | `ui/_raw/00-home.md` [144]-[146] |
| 9 | Pan | Move around the canvas | "Drag the background to move around" (Command Center hint; the Space canvas has no hint text) | `ui/_raw/05-command-center.md` [170] |
| 10 | Move a card | Reposition | "Drag a tile by its top bar" | `ui/_raw/05-command-center.md` [170] |
| 11 | Resize a card | Resize | "size it from its edges". Min and max sizes not documented | `ui/_raw/05-command-center.md` [170] |
| 12 | Arrange | Auto-layout | "Organize all cards cleanly without overlap". Algorithm not documented. The walker classed it as a persisted layout change *(walker's inference, not observed)* | `ui/_raw/00-home.md` [147]; `ui/work-app.md` §1 |
| 13 | Fit | Fit to view | "Fit all cards in view" (Space); "Fit every tile in view" (Command Center) | `ui/_raw/00-home.md` [148]; `ui/_raw/05-command-center.md` |
| 14 | Snapping | Snap to grid or to other cards | **Not documented and no control for it.** No snap toggle, grid size or guides appear in either canvas tree. The Command Center dot grid *suggests* a grid but nothing says cards snap to it | `ui/_raw/00-home.md`; `ui/_raw/05-command-center.md`; `.png` |
| 15 | Expand card | Maximise one card | Toggle "Expand to fill Space" | `ui/_raw/00-home.md` [155] |
| 16 | Close card | Remove from view | "Close card (hides from Space; session is kept)" | `ui/_raw/00-home.md` [157] |
| 17 | Per-card content zoom | Zoom inside one card | `Zoom out module`, "Reset module zoom to 100%", `Zoom in module`, separate from canvas zoom | `ui/_raw/00-home.md` [152]-[154] |
| 18 | Add card | The one way in | Button "Add chat, terminal, browser, widget, or MIOSA module"; popover with tabs GUI, Terminal, Widgets, Modules (section 2) | `ui/_raw/30-add-card*.md` |
| 19 | Open machine on Space | Put a cloud machine on the canvas | Settings > Machines: "Launch sandboxes or open cloud desktops right inside your Space"; per-row `Open on Space`; `Launch Cloud Sandbox` | `ui/_raw/06-31-machines.md`; `ui/work-settings.md` Machines |
| 20 | Start a Space from a task | Task to Space | Tasks table: `Open space` ("Start space for MIO-1"); `Run MIO-1 with Optimal` ("Hand this task to Optimal in your Space") | `ui/work-app.md` §7.4 |
| 21 | Boards | Spaces with a goal board | "The list of spaces that keep a lead board of goals, agents, tasks and decisions" (also a module card) | `ui/_raw/06-37-what-these-words-mean.md` [226] |
| 22 | Saved layouts | Reusable arrangement | "A named arrangement of tiles kept so you can reapply it to a space or Command Center". Top-bar `Layouts` menu: "Switch saved layouts or sidebar views". Command Center: `Saved layouts: Main` + `Rename saved layout`. Create, delete, share of layouts not captured | `ui/_raw/06-37-what-these-words-mean.md` [168]; `ui/_raw/00-home.md` [9]; `ui/_raw/05-command-center.md` [148]-[151] |
| 23 | Command Center: Freeform | Hand-arranged board of tiles | "Arrange tiles by hand in a freeform layout"; empty state "Put your work in one layout. Add a Chat, a terminal or a module as a tile"; `Add tile` menu and `Add: Chat / Terminal / Module` shortcuts; zoom −/100%/+, Fit | `ui/_raw/05-command-center.md` [145]-[170] |
| 24 | Command Center: Grid | Auto grid | "Every running terminal and Chat in a grid" (not opened) | `ui/_raw/05-command-center.md` [146] |
| 25 | Command Center: Agent factory | Status board | "Every local and cloud agent and all work by status" (not opened). Also a module card | `ui/_raw/05-command-center.md` [147]; `ui/_raw/30-add-card-Modules.md` [206] |
| 26 | Space view: Grid | Grid of the Space's tiles | Top-bar segment `Grid` (behaviour not captured) | `ui/_raw/00-home.md` [13] |
| 27 | Space view: Chat | Lead chat full width | Top-bar segment `Chat` (behaviour not captured) | `ui/_raw/00-home.md` [11] |
| 28 | Space tab badge | Count on the Space segment | Screenshot shows `Space [1]` while one card was open; the AX label is "Space 1". Whether 1 is the card count or the Space number is unverified | `ui/_raw/30-add-card.png`; `ui/_raw/00-home.md` [12] |
| 29 | Work tabs | Several tabs inside Work | `New tab`, `Work tab options` | `ui/work-app.md` §0.2; `ui/_raw/06-15-voice.md` |
| 30 | Share and presence pill | Multiplayer entry | Avatar, "Live", `Share`; tooltip "Share Space · Team can edit · 1 active" (section 5) | `ui/_raw/00-home.md` [140]-[142] |
| 31 | Omnibox | Top-level search and ask | "Search the web, enter a URL, jump to a module, or ask Optimal" | `ui/_raw/00-home.md` [4] |
| 32 | Canvas look | Background options | Themes Light, Dark, System, Glass, Glass dark; background colour per workspace or fixed; background effect None, ASCII waves, ASCII field, Fine grid ("respects reduced motion"); background image upload kept only in this browser | `ui/work-settings.md` Appearance |
| 33 | Keyboard | Shortcuts | ⌘K palette, ⌘B Chat list, ⌘1-9 rail module, ⌘J Terminal, ⌘⇧B Browser, ⌘⇧E Changes, ⌘⇧F Files, ⇧C focus message box, ⌥1-9 open item, J/K move. "They cannot be changed yet." **No canvas shortcuts** (zoom, fit, arrange, delete card) are listed | `ui/work-settings.md` Keyboard |
| 34 | Reset layout | Panel widths | "Puts the Chat list and the side panel back to their first widths" (sidebar, not the canvas) | `ui/_raw/06-17-general.md` |
| 35 | Precedent: console graph canvas | A second canvas in the same product | Console home is an org resource graph: `Auto arrange`, Zoom In/Out, `Fit View`, status filters (Critical, Changing, Unknown, Healthy), expandable group nodes | `ui/console-forge.md` (Console home) |
| 36 | Precedent: project canvas | Third canvas | Console project page is "a canvas of resource cards with node panel, staged changes, Deploy action" (CL Oct 2026); "Staged changes: queued canvas edits; Deploy applies together, Discard drops" | `docs/_root/changelog.md` l.82; `docs/_root/glossary.md` |

---

## 2. Card (tile) types and what each can do

### 2.1 Add card menu (bottom-right button)

| Tab | Options | Source |
|---|---|---|
| GUI | Claude, Codex, OSA, Antigravity, OpenCode (agent chats); "Agents & Threads · Live threads & compute"; Canvas; Browser | `ui/_raw/30-add-card.md` [193]-[202] |
| Terminal | **Not captured** | `ui/GAPS.md` |
| Widgets | Field "Ask Optimal for a custom widget..." + `Build custom widget`; BUILT-IN TILES: Space activity, Live notes, Checklist; note "Agent widgets start disposable. Click Save on any tile to keep it here." | `ui/_raw/30-add-card-Widgets.md` [193]-[199] |
| Modules | Search "Search MIOSA modules..." and **23** modules: Tasks, Missions, Projects, Artifacts, Automations, Workflows, Code, Pull requests, Changes, Files, Machines, Command Center, Agent factory, Releases, Knowledge, Connections, Agent usage, Usage, Agent setup, Boards, Roles, Glossary, Computer | `ui/_raw/30-add-card-Modules.md` [193]-[216] |

Correction: `ui/work-app.md` §1.2 says 22 modules and omits Tasks. The raw tree lists 23, Tasks first.

### 2.2 Each card type

| Card | What it does | Known controls and facts | Source |
|---|---|---|---|
| **Agent chat: Claude / Codex / OSA / Antigravity / OpenCode** | A chat with a coding-agent harness running on a machine under the user's own account | Harness runs on a sandbox, computer or this Mac; MIOSA never pays for its model and refuses without a connection (`OWN_CREDENTIALS_REQUIRED`). Claude Code, Codex, OSA are prebaked in machine images; OpenCode installs on first use. Each Chat gets its own git worktree ("MIOSA makes and removes for you"). Installed versions: Claude Code 2.1.341, Codex 0.163.0, OSA 1.0.204. The console lists 12 harnesses (adds pi, Prime, Kimi, Mistral Vibe, Hermes, Gemini CLI, Custom gateway). Sign-ins: Auto rotates accounts and switches at a quota threshold (default 90%) | `docs/agents/harnesses.md`; `ui/_raw/06-20` via `ui/work-settings.md`; `ui/work-settings.md` Updates, Agent sign-ins; `ui/console-agents.md` Harnesses |
| **Agents & Threads** | "Live threads & compute": a card that lists live agent threads and the compute they use *(inference from the label; not opened)* | Only the label was captured | `ui/_raw/30-add-card.md` [198] |
| **Canvas** | A canvas card (drawing or media surface) | Not opened. A real session titled "Open the Canvas module tool. We're going to edit a video. Find a video that I have in my files" suggests the Canvas card is where media work happens *(inference)*. Viewer role text: "reviews shared Spaces, Canvases, and reports" | `ui/_raw/30-add-card.md` [201]; `ui/_raw/00-home.md` [112]; `ui/_raw/06-27-teams.md` |
| **Browser** | The in-app web browser tile, with tabs | "The in-app web browser tile and its tabs inside Build". Import sign-ins (copy desktop-browser cookies in) and Keep in sync (mirror them continuously). Agent control needs per-site approval ("Acts on"). Settings page: "The in-app browser has no settings yet." ⌘⇧B | `ui/_raw/06-37-what-these-words-mean.md` [157], [172], [174], [154]; `ui/work-settings.md` |
| Browser (the cloud kind, from docs) | A live headed browser in a sandbox shared by agent and person | CDP endpoint; live view is JPEG frames + JSON events over `wss://…/browser/stream`; take control; view-only share links 60 s to 7 days; revoking bumps an epoch that kills every link; saved sign-ins entered only on their site, agent never sees the password | `docs/browser-use/live-viewer.md`; `MODEL.md` §2.12; CL Oct 2026 l.223 |
| **Terminal** | Tabbed, splittable shell on this Mac or a cloud machine | Title bar: `Compute runtime for Terminal: local` ("This computer"), module zoom, Expand, `Session options`, Close (session kept). Body: `Local / Cloud` tabs; working-folder button ("click to change"); `Move to cloud`; machine picker; `New worktree` checkbox; `Split by machine` (second machine in a split); tabs (drag to reorder, double-click to rename); New terminal ⌘T, Split right ⌘D, Split down ⇧⌘D; Attach image; input. Terminals page adds `Copy context` ("Copy terminal context for an agent"), `Share with workspace` ("Off: only you see this terminal"), Resume, "Launcher, details, guide, and shared terminals", 60 cloud machines listed. Terminals use the login shell; "tmux keeps them running when it is installed" | `ui/_raw/00-home.md` [149]-[179]; `ui/work-app.md` §1.1, §2; `ui/work-settings.md` placeholder pages |
| **Widgets: Space activity, Live notes, Checklist** | Built-in small tiles | Labels only; contents not captured | `ui/_raw/30-add-card-Widgets.md` [196]-[198] |
| **Custom widget (built by Optimal)** | Type what you want, Optimal builds a tile | "Ask Optimal for a custom widget..." + `Build custom widget`. Agent widgets are **disposable** until you press Save on the tile; saved ones then appear in the Widgets tab. Runtime, data access and sharing of these widgets are not documented | `ui/_raw/30-add-card-Widgets.md` [193]-[199] |
| **Module page** (23) | One screen of a module inside a tile | "Page: One screen of a module, such as Tasks, Projects or Releases, that can open directly or inside a tile." Module pages keep their own views, e.g. Tasks: List / Board / Flow, filters, "Ask Optimal to plan and delegate" | `ui/_raw/06-37-what-these-words-mean.md` [160]; `ui/work-app.md` §7 |
| **Computer** (module and tile kind) | A live cloud Linux desktop on the canvas | Stream: Voxl, 60 fps advertised, client-side cursor overlay, audio off by default, clipboard both ways when interactive, 500 Kbps to 2 Mbps; single 1920x1080 screen; stream URLs last 1 h then re-mint; several viewers see identical pixels; closing the viewer does not stop the computer. Watch-only vs interactive token (`view_only`); handoff = pause agent, mint interactive token, swap iframe `src` (window state kept). Warm desktop live in about 1 s; create 348 ms median, browser-ready 740 ms median | `docs/computers/embedding.md`; `docs/_root/known-limitations.md`; `MODEL.md` §2.11, §2.13; CL Sept 2026 l.616 |
| **Document, Preview** (tile kinds) | A document or a running app preview | Listed as tile kinds but not in the Add card menu; *(inference)* they arrive from agents (Artifacts: Design, Document, Slides, Chart, Diagram, Whiteboard, Spreadsheet, Data) and from sandbox previews (`https://<port>-<slug>.sandbox.miosa.ai`) | `ui/_raw/06-37` [150]; `ui/work-app.md` §7.2; `MODEL.md` §3.4 |
| Not offered | Video player, database/table card, human-to-human chat card | None of these is an Add card option. Tables exist only as the console's database table browser ("DB tables browser/SQL editor full canvas", CL July 2026); team chat exists only inside Optimal chats | `ui/_raw/30-add-card*.md`; `docs/_root/changelog.md` l.1197; `docs/optimal/team-chats.md` |

### 2.3 Card-level controls (seen on the Terminal card; *(inference)* the same chrome on every card)

| Control | Behaviour | Source |
|---|---|---|
| Title bar drag | Move the card | `ui/_raw/05-command-center.md` [170] |
| Edge drag | Resize | same |
| Runtime badge / `Compute runtime for <card>` | Shows where the card runs ("This computer" / local; cloud machine) | `ui/_raw/00-home.md` [151] |
| Module zoom −/100%/+ | Zoom the card's content only | [152]-[154] |
| Expand | "Expand to fill Space" | [155] |
| Session options (`···`) | Session menu (contents not captured) | [156] |
| Close (×) | "hides from Space; session is kept" | [157] |
| Move to cloud | Move the session to a cloud machine; home page also promises "Pull to local" | [163]; `docs/_site/home.md` |
| Local / Cloud tabs, machine picker, Split by machine | Choose and mix compute per card | [159]-[171] |
| Share with workspace | Per-terminal visibility toggle, default Off | `ui/work-app.md` §2 |
| Save (widgets) | Keeps an agent-made widget | `ui/_raw/30-add-card-Widgets.md` [199] |

---

## 3. The conductor (Optimal)

### 3.1 The bar on the canvas (`ui/_raw/00-home.md` [180]-[188], `ui/_raw/30-add-card.png`)

| Element | Label / tooltip | Notes |
|---|---|---|
| Composer | "Talk to Optimal" | Text area, bottom centre |
| Mascot / status | "Optimal, ready, Ask mode"; "Hover/pet Optimal · Click to open full thread" | Shows state and mode; click opens the full thread |
| Model + effort | "GPT-6.1 Terra · Low" ("low effort"); another page showed "GPT-6.2 Sol · Low" | A model and effort picker on the bar |
| Attach | "Attach images, screenshots, or files (or drop / paste)" | |
| Voice history | "Voice history (stored locally on this device)" | Local only |
| Voice | "Start voice with Optimal · Cedar" | Cedar is the voice name |
| Add card | Round button right of the bar | Opens the Add card popover |

### 3.2 How Optimal works (docs; written for the console's Optimal page, same agent)

| Topic | Fact | Source |
|---|---|---|
| Roles | Answer questions, build on a machine, investigate problems; workspace-changing steps wait for approval unless allowed | `docs/optimal/index.md` |
| Modes | **Ask** (answers from live workspace context, never touches a machine; default), **Build** (works on a sandbox or computer), **Investigate** (gathers evidence first; Optimal brain only). Mode can change between messages; after an Ask answer: "Switch to Build and run this" | `docs/optimal/chats.md` |
| Brains | Optimal (wallet credits, MIOSA's model), a harness (own account), or a saved agent. Chosen before the first message, then **locked**; changing brain starts a new chat | `docs/optimal/brains.md` |
| Model | Docs: "Single model, 1M-token context. No model selection." Price JSON: default `kimi-k2.6` (aliases `optimal`, `optimal-pro`, 262,144 context), plus `optimal-fast` | `docs/optimal/brains.md`; `PRICING-LIMITS.md` §4 |
| Composer controls (console) | `+` add files or MIOSA resources; mode menu; brain picker; machine menu (Build mode); Send becomes **Queue message** while working; Stop | `docs/optimal/chats.md` |
| Queue and stop | Queued messages run after the current reply and can be removed until they start; Stop keeps output so far | `docs/optimal/chats.md`; `docs/optimal/api.md` |
| Context | 1M tokens per chat; meter "312K of 1M context", amber at 70%, red at 90%; auto-compaction "Compacting context..." | `docs/optimal/chats.md` |
| Attachments | 10 MB per file, 25 MB per chat; images visible to the model, documents text-extracted, other files written to `/workspace/uploads` on the bound machine | `docs/optimal/chats.md` |
| Machines | One sandbox or computer per chat at a time; menu offers New sandbox (with hourly price), New computer, other machines in the workspace; new sandbox idle timeout 30 min; moving a busy chat asks "Move this chat to ...?" | `docs/optimal/machines.md`; `docs/optimal/api.md` |
| Side panel tabs | Preview, Browser, Desktop, Machine, Progress, Terminal, Files, Code, Artifacts, Deployments, Logs | `docs/optimal/machines.md` |
| Take over / hand back | On Desktop and Browser tabs: Take over pauses the agent ("You're in control"); Hand back resumes from current state; clicking while watching asks to confirm; "Keep watching" | `docs/optimal/machines.md` |
| Cost strip | "12 credits model · 7 credits machines · 19 credits so far · 4,180 left"; ~3 credits a typical message | `docs/optimal/pricing.md` |
| Isolation | Works only inside the user's org and workspace with the user's permissions; every tool call re-derives scope from the chat (IDs in arguments ignored); shell and file tools run only on the bound machine | `docs/optimal/isolation.md` |
| Memory | "Remember across chats" per user per workspace, list with Delete | `docs/optimal/workspace.md` |
| Shortcut | Ask Optimal beside any resource page, Alt+Shift+O | `docs/optimal/chats.md` |
| API | `https://optimal.miosa.ai/api/v1`; 10-minute tokens; sessions, messages (`client_message_id` dedupe), SSE stream with numbered events and `Last-Event-ID` replay (`turn_start`, `streaming_token`, `tool_call`, `permission_required`, `agent_response`, `turn_billed`, `replay_gap`); `429 session_ceiling` when too many chats run at once in the org | `docs/optimal/api.md` |

### 3.3 Dispatch (how the conductor hands work to other agents)

| Mechanism | Fact | Source |
|---|---|---|
| Lead chat directs the Space | The lead chat "coordinates any agents working alongside it"; "Acts on" lets a chat read and drive another tile | `ui/_raw/06-37` [152], [154] |
| Evidence of agent-spawned tiles | A Codex work chat prompted "I want you to open up 9 terminals: 3 of them with Codex, 3 with Claude Code…" shows `×9` tiles; others show `×5` *(inference: the lead chat created the tiles)* | `ui/_raw/00-home.md` [126]-[129] |
| Hand a task to Optimal | "Run MIO-1 with Optimal: Hand this task to Optimal in your Space"; "Ask Optimal to break down a goal into tasks and branch agents..." | `ui/work-app.md` §7.4 |
| Harness dispatch from Optimal | Optimal brain can dispatch harness runs; the run request carries no key, token or scope; the harness runs under the user's own account | `docs/optimal/isolation.md` |
| Race mode | Forge Home composer: "Race: send this to several agents at once and keep the best"; "Add to the message: files, goals, loops, a terminal, a sketch, Spec mode, plugins and apps" | `ui/console-forge.md` Forge Home |
| Crew | Missions have a crew; "Any harness (Claude Code, Codex, OSA), on this laptop, in a Miosa sandbox or on a Miosa computer, joins a Mission's crew as its own agent"; 5 crew roles; pause, stop or move an agent, set capacity | `ui/console-forge.md` Agent roles |
| Run groups (API) | Durable fan-out: max **100** child runs per dispatch call; sync or async with `concurrency_limit`; one SSE stream for the whole group; children carry `orchestration_role` and `parent_agent_run_id`; cancel stops the sandbox process | `docs/api-reference/agent-run-groups.md`; `docs/guides/agent-orchestration-patterns.md` |
| Steer / interrupt | `run steer` adds the next turn without stopping (≤ 64 KiB); `interrupt` stops a run or one chat's turn | `MODEL.md` §4.3 |

### 3.4 "Needs you" and approvals

| Item | Fact | Source |
|---|---|---|
| NEEDS YOU group | Sidebar group of sessions waiting on the user, with unread counts and age | `ui/_raw/00-home.md` [62]-[77] |
| Status markers | Idle, Needs you, Ready for review (Work rows); Shared, Working, Needs you, Read only (Optimal team list) | `ui/_raw/00-home.md`; `docs/optimal/team-chats.md` |
| Forge Home / Inbox | "What needs you now: answers, approvals, reviews and anything failing." Inbox sections: Needs you, Going ahead unless you steer, For your eyes. **Go ahead after 60 min**: agents wait, then go with their own call. Keys j/k, 1-4, a = approve. "Alert me" desktop notification | `ui/console-forge.md` |
| Approval card | Above the composer; pauses the chat; Approve / Decline / Allow for this chat; "N more waiting"; a pending approval **expires when its turn ends** | `docs/optimal/approvals.md` |
| Ask before | Every step / Changes only (default) / Deletions only; applies to all your Optimal chats in the workspace on every device | `docs/optimal/approvals.md` |
| Auto-approve | Header switch, Optimal brain only, scoped to the user | `docs/optimal/approvals.md`; CL Sept 2026 l.624 |
| Agent authority | One control plane: Approvals, Standing grants, Receipts, Capability catalog (288 versioned capabilities). Default authority for Work: Auto ("lets the agent run most commands without asking"). Saved agents can run with `--overdrive` (no approval prompts) | `ui/work-settings.md` Permissions, General; `docs/cli/agents.md` |
| Limit | Computer-use approval gating is a client convention only, not server-enforced | `docs/_root/known-limitations.md` |
| Notifications | Optimal preferences: "Needs your approval", "Work finished" | `docs/optimal/workspace.md` |

### 3.5 Voice

| Item | Fact | Source |
|---|---|---|
| Start | "Start voice with Optimal · Cedar" | `ui/_raw/00-home.md` [188] |
| History | Stored locally on the device | [187] |
| Engines | Voice machine: This computer / Cloud workspace. Cloud: "Connected provider (groq)", "Processed in MIOSA Cloud via your model provider connection", cloud voice `alloy`. On-device: Base EN 148 MB, Small EN 488 MB downloads (works offline). System fallback: OS voice "Albert (en_US)" | `ui/_raw/06-15-voice.md`; `ui/work-settings.md` Voice |
| Forge composer | "Dictate" toggle | `ui/console-forge.md` |
| Not documented | Turn-taking, barge-in, whether voice can drive cards, why the bar says Cedar while settings say alloy | |

---

## 4. Views and modes

| View / mode | Where | What | Source |
|---|---|---|---|
| Chat / Space / Grid | Top bar segment ("Space view mode") | Chat, the Space canvas, a grid of tiles | `ui/_raw/00-home.md` [10]-[13] |
| Simple / Pro | Top bar; default set in Settings > General ("on this device") | Simple: "clean chat without extra workspace chrome" / "keeps a calm chat window". Pro: "unlocks Spaces, Grid, Canvas, Terminals, and the module rail" | `ui/_raw/00-home.md` [14]-[15]; `ui/_raw/06-17-general.md` |
| Saved layouts | Top-bar `Layouts`; Command Center | Named tile arrangements reapplied to a Space or Command Center | `ui/_raw/06-37` [168] |
| Views (sidebar presets) | Sidebar toolbar: Standard, a user preset ("mew"), New preset | "A named bundle of sidebar and rail configurables switched on the view bar: blocks, rail order, style, appearance and default new-space layout." Standard "can be edited and reset, never deleted" | `ui/_raw/00-home.md` [33]-[37]; `ui/_raw/06-37` [163], [165] |
| Customize navigation | Rail menu | Rail order and visible modules | `ui/work-app.md` §0.1 |
| Command Center | Rail | Freeform / Grid / Agent factory, saved layouts, zoom, Add tile | `ui/_raw/05-command-center.md` |
| Module Display | Any module page | List / Board / Flow; "Changing Display keeps the same rows" | `ui/_raw/06-37` [170] |
| Knowledge views | Knowledge module | Map, Worlds, Lanes, Days, Ops and keys | `ui/work-app.md` §7.5 |
| Collapse / hide | Rail collapse; sidebar ⌘B; splitters | | `ui/work-app.md` §0 |
| Default agent / model | Settings > General | "The agent every New chat starts with" (default: the one used last) | `ui/_raw/06-17-general.md` |
| Remote / phone | Settings > Remote access | QR to open Work on a phone; deep link `miosa.ai/forge/<org>/-/build?workspace=default` | `ui/work-settings.md` Remote access |

---

## 5. Multiplayer

| Topic | What is documented | Source |
|---|---|---|
| Share Space button | Label "Share Space, live presence, and workspace collaborators"; tooltip "Share Space · Team can edit · 1 active"; shows avatars and "Live". The dialog was not opened, so its options are unknown. "Team can edit" implies at least one other level (e.g. view only) *(inference)* | `ui/_raw/00-home.md` [140]-[142] |
| Presence | Avatars of active collaborators + "Live" + an active count | same |
| Live cursors | **No evidence.** Nothing in the trees or docs mentions other people's cursors on the canvas. The only "cursor" documented is the desktop stream's client-side cursor overlay | `docs/computers/embedding.md` |
| Who can join | Space sharing is scoped to "workspace collaborators". Workspace visibility: "Private to invited workspace staff and organization admins." Invites grant access only to the named workspace; others stay private | `ui/_raw/00-home.md` [140]; `ui/_raw/06-28-workspace.md`; `ui/_raw/06-27-teams.md` |
| Roles (Build wording) | Owner (Full control); Admin (Full access · Staff): "manages Spaces, agents, settings, and members"; Member (Builder): "creates and runs Spaces, Canvas, terminals, and agents"; Viewer (Read-only): "reviews shared Spaces, Canvases, and reports" | `ui/_raw/06-27-teams.md`; `ui/work-settings.md` Teams |
| Per-person execution gate | "Can run Build and agents" toggle per member ("7 with Build & agents active") | `ui/work-settings.md` Teams |
| Roles (API) | Workspace `owner, admin, member, viewer`; project roles `owner, admin, developer, viewer` narrow one project; org invites exclude viewer | `docs/api-reference/members.md`; `docs/projects/members-and-usage.md`; `docs/api-reference/invites.md` |
| Invites | Email invites; workspace invite links `miosa.ai/workspace-invites/{token}` with public preview; accept needs matching email; "Workspace email invites (create, shareable link, public preview, accept)" | `docs/api-reference/invites.md`; CL June 2026 l.1647 |
| Seats | 1 / 1 / 10 / unlimited (Free / Developer / Business / Enterprise); plans-and-limits page says unlimited (conflict) | `PRICING-LIMITS.md` §2 (seats row), §9 item 1 |
| Per-card visibility: terminal | "Share with workspace: Off: only you see this terminal"; "shared terminals" in the More menu | `ui/work-app.md` §2 |
| Per-card visibility: chats | Chats are **personal by default**; "Share with team" / "Make personal" (owner only). In a shared chat anyone in the workspace can read and add a message; each message shows its author; non-creators can send text only (machine, brain and files stay as the creator set them); viewers read, cannot post | `docs/optimal/team-chats.md` |
| Admin oversight | Owners and admins can Read and Join a member's personal chat; reads and joins are recorded; creator is notified on join; "Who has opened my chats" / "Recorded views of members' chats" | `docs/optimal/team-chats.md` |
| Per-machine sharing | `miosa share` makes a sandbox usable by every org member (exec, terminal, files, SSH) and withholds the creator's personal logins; `org default-visibility` sets whether new sandboxes start shared or private | `MODEL.md` §3.5; `cli/TREE.md` org |
| Sign-in sharing | Agent sign-ins are Personal until shared with the workspace; workspace switch "Allow team sign-in sharing" | `ui/work-settings.md` Agent sign-ins, Workspace |
| Watch-only links for outsiders | Desktop `view_only` stream tokens; browser view-only share 60 s to 7 d (revoke = epoch bump); sandbox share `ms_` read-only link, immediate revoke; preview share `miosa_pv_` 60 s to 7 d | `docs/computers/embedding.md`; `docs/browser-use/live-viewer.md`; `docs/develop/sandbox-shares.md`; `MODEL.md` §1.6 |
| Same-screen co-viewing | "Multiple URLs per Computer; multiple viewers see identical pixels"; the live browser's CDP endpoint is "shared by agent and person" | `docs/computers/embedding.md`; CL Oct 2026 l.223 |
| Approvals across people | Approvals sidebar lists pending approvals across all chats in the workspace; deciding needs permission (`osa:approve` for API tokens) | `docs/optimal/approvals.md` |
| **Technology** | **Nothing documented for Space sync** (no WebSocket channel, CRDT, OT or presence protocol is named). What is documented for the parts: Optimal chat = SSE with numbered events and `Last-Event-ID` replay; platform events = SSE with single-use 60 s tickets and 15-min replay retention; terminals = PTY over the `miosa-terminal-v1` WebSocket (binary frames, JSON resize), xterm.js on the client; desktop = Voxl stream over WebSocket (websockify `ws_url`); live browser = JPEG frames + JSON over WSS; audit log UI streams over WebSocket. No GraphQL (REST + SSE only) | `docs/optimal/api.md`; `docs/api-reference/events.md`; `docs/develop/sandboxes-connect.md`; `docs/api-reference/exec.md`; `docs/ui-components/index.md`; `docs/computers/embedding.md`; `docs/browser-use/live-viewer.md`; `docs/security/audit-log.md`; `docs/_root/known-limitations.md` |

---

## 6. Persistence and sessions

| What | Survives | Source |
|---|---|---|
| Closing a card | Session kept; only hidden from the Space | `ui/_raw/00-home.md` [157] |
| Terminals | Login shell inside tmux ("tmux keeps them running when it is installed"); tmux sessions named `miosa-terminal-1-…`; a Resume menu; ended shells show "The program ended." + Open new shell | `ui/work-settings.md`; `ui/work-app.md` §2, §2.1 |
| Optimal chats | "Optimal chats persist across reloads"; "state survives page moves"; "answers recovered without live stream" (all CL July 2026); stream replays from `Last-Event-ID` and a new reader gets the in-flight turn from its start | `docs/_root/changelog.md` l.1220-1226; `docs/optimal/api.md` |
| Approvals across devices | Parked Approve/Deny card appears even if the live event was missed, across reconnect or another device (CL Sept 2026); Ask-before and Auto-approve apply on every device | `docs/_root/changelog.md` l.607; `docs/optimal/approvals.md` |
| Chat retention | 30 days, 90 days or 1 year; older chats cannot be resumed; delete is permanent and leaves machines alone | `docs/optimal/chats.md`; `docs/optimal/workspace.md` |
| Brain choice on machine chats | Stored per person, per workspace, per machine | `docs/agents/chat-on-a-machine.md` |
| Local-only state | Appearance ("Only you see these choices"), background images, voice history, plus "22 items kept locally" (settings, drafts, recovery files) cleared by Forget | `ui/work-settings.md` Appearance, Privacy & data |
| Workspace governance | "Saved automatically across open tabs for this workspace" | `ui/_raw/06-28-workspace.md` |
| Canvas layout itself | **Not documented** whether card positions are stored per user or shared, locally or in the cloud. Saved layouts exist as named objects | `ui/_raw/06-37` [168] |
| Device switch | Phone: Remote access QR; "Cloud chats open in your browser. To reply to chats on this computer, keep MIOSA running here and allow remote messages in Machines"; "Continue chats on this computer from your other devices" | `ui/_raw/06-35-remote-access.md`; `ui/_raw/06-31-machines.md` |
| Local vs cloud per card | Local / Cloud tabs, `Move to cloud`, "Pull to local"; default run target Smart / This computer / MIOSA Cloud; "Auto-switch to this computer when credits run out"; auto-sync local Claude, Codex and Antigravity sign-ins to cloud (synced accounts start Personal) | `ui/_raw/00-home.md`; `docs/_site/home.md`; `ui/_raw/06-28-workspace.md`; `ui/_raw/06-21-agent-sign-ins.md` |
| Cloud machine lifetime | Sandboxes persistent by default; pause keeps disk and memory; new accounts pause after 30 idle minutes; at $0 balance machines pause, nothing deleted; Optimal new sandbox idle 30 min; a deleted machine leaves the chat asking for another | `docs/_root/glossary.md`; `docs/_site/pricing-page.md`; `docs/optimal/machines.md` |
| Desktop stream | Stream URL lasts 1 h; closing the tab does not affect the computer; a computer keeps state when stopped | `docs/computers/embedding.md`; `docs/_root/glossary.md` |
| Worktrees | Each Chat gets its own git worktree, made and removed by MIOSA | `ui/work-settings.md` Git & worktrees |

---

## 7. Gaps: what the sources do not say, and FounderOS must decide

**Canvas mechanics**
1. Zoom range, zoom steps, wheel and pinch behaviour, zoom-to-card.
2. Snapping: to a grid, to other cards, alignment guides, gap size. MIOSA shows none.
3. Card min and max sizes, aspect locks (a desktop stream is 1920x1080 only), z-order and bring-to-front, overlap rules.
4. What Arrange does (packing order, which card leads) and whether it is undoable.
5. The 10-tile cap: why 10, what happens on the 11th, and whether closed-but-kept sessions count.
6. Undo/redo, multi-select, grouping, minimap, canvas keyboard shortcuts (MIOSA lists none).
7. Whether layout state is per user or shared in a shared Space, and whether it is stored locally or server-side.
8. Saved layouts: create, delete, share with the team, apply to a Space that has different cards.
9. Offscreen cards: do live streams (desktop 0.5 to 2 Mbps each, terminals, browsers) pause when off view or zoomed out.
10. Phone and narrow screens: MIOSA offers a phone link but documents no mobile canvas.

**Cards**
11. The Add card > Terminal tab, Agents & Threads, Canvas, Space activity, Live notes and Checklist cards were never opened: their contents are unknown.
12. Custom widgets built by the conductor: where the code runs (sandboxed iframe?), what data it may read, how Save works, whether saved widgets are personal or team-wide, versioning.
13. Card types FounderOS wants that MIOSA has no card for: video, tables/databases, human chat. Each needs its own design.
14. Session menu (`···`) and Session actions contents.

**Conductor**
15. How the lead chat creates, moves and closes cards (a tool API for the canvas) and how a dispatched agent's card links back to its parent.
16. Parallel limits for dispatched agents in one Space (run groups allow 100 per dispatch; the canvas allows 10 tiles).
17. Which model runs the conductor: the bar offers a model + effort picker while the docs say Optimal has one model and no selection. Context is 1M in the docs and 262,144 for `kimi-k2.6` in the price JSON. Price is $1.90/$8.00 per 1M vs 150/600 credits.
18. Voice: pipeline, interruption, whether voice can operate cards, and the Cedar vs alloy naming.
19. How "Needs you" aggregates across Spaces and people, and the go-ahead timer default (Forge uses 60 min).

**Multiplayer**
20. Transport and conflict model for the canvas (server-authoritative events vs a CRDT); MIOSA names none.
21. Live cursors and selection highlights: not evidenced at all.
22. Share dialog: permission levels, link sharing to people outside the workspace, expiry, revoke.
23. Mixed visibility: what a teammate sees when a shared Space holds a personal chat or a terminal with `Share with workspace` off.
24. Local cards in a shared Space: whether a teammate may see or type into a terminal running on the owner's Mac. This is a security call.
25. Who pays and whose model account runs when a collaborator prompts an agent card someone else created (MIOSA: non-creators may only send text; machine, brain and files stay the creator's).
26. Audit and replay of who moved, opened or drove which card.

---

## 8. Contradictions found while reading

| Item | Conflict | Sources |
|---|---|---|
| Module count | `ui/work-app.md` says 22 and omits Tasks; raw tree lists 23 | `ui/_raw/30-add-card-Modules.md` |
| Optimal model choice | Canvas bar has a model + effort picker (GPT-6.1 Terra, GPT-6.2 Sol); docs say no model selection | `ui/_raw/00-home.md` [183]; `docs/optimal/brains.md` |
| Optimal context | 1M (docs) vs 262,144 (`kimi-k2.6` in price JSON) | `docs/optimal/chats.md`; `PRICING-LIMITS.md` §4 |
| Optimal price | $1.90 / $8.00 per 1M vs 150 / 600 credits per 1M | `docs/optimal/api.md` |
| Voice name | Bar says Cedar; Voice settings cloud voice is alloy | `ui/_raw/00-home.md` [188]; `ui/_raw/06-15-voice.md` |
| Seats | 1/1/10/unlimited vs unlimited everywhere | `PRICING-LIMITS.md` §9 item 1 |
| Two "Command Centers" | Work rail Command Center = tile layouts; console "Command Center" = org resource graph and tenant event stream | `ui/_raw/05-command-center.md`; `ui/console-forge.md`; CL Oct 2026 l.377 |
