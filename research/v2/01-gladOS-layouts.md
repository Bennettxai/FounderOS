# 01. GladOS layouts: the screens FounderOS must match

Research for the next spec (`spec/NEXT-SPEC-NOTES.md` §3, §4, §6 to §11, §15). It records the layouts of Brody's original app, GladOS, screen by screen, from a running copy of `brodyautomates/glados-private` at `origin/main` 35231b1b2 (2026-11-23 16:28). Captures are in `captures/gladOS/`. Each "FounderOS today" line comes from reading `web/src/modules/<module>`. No FounderOS server was run.

## 0. How this was captured

- **Source.** `git archive origin/main` of `~/projects/glados` went into a scratch folder. The frozen checkout was not touched: no checkout, no fetch, no install. The copy had its own `npm ci`, `next build` and `next start` (`scripts/serve.mjs start`) on ports 6131 and 6132. Both servers were stopped afterwards.
- **Data.** Two instances, both with `HOME` pointed at an empty scratch folder, so nothing under Brody's home was read:
  - **Film instance (6131).** `DEMO_MODE=1` is GladOS's own film mode: the demo world restored from `filming/demo-data/`, and `GLADOS_DB` pointed at a scratch copy of its `glados.db`. Studio has no demo rows, so the repo's own dev fixture (`scripts/glassjaw-fixture.ts`, plus `--live` for the Queue) filled it through the worker API with ffmpeg test-pattern media.
  - **Empty instance (6132).** A fresh empty DB and data dir. Used for the Funnel's not-set-up state and for Usage, which film mode switches off.
- **Safety.**
  - There were no API keys, and `PATH` was cut down to `node`, so the `claude`, `codex` and `miosa` CLIs could not be spawned.
  - `FOOTAGE_SERVE_URL` and `OLLAMA_HOST` pointed at dead ports.
  - All modules were switched on in the copy's `.glados-modules.json`.
- **Look.** Dark, the default fresh-install appearance (`glass.ice.auto`, which resolves to the grey ground in dark), brand `glados`, 1440 × 900 at device scale 1. Phones are 390 × 844.
- **File names.**
  - `<route>.png` is the first screen at 1440 × 900.
  - `<route>--full.png` is the whole page: the viewport is grown to the page height, so the fixed sidebar and ground paint the full length. `brain--full` and `knowledge--full` are true full-page shots, because their canvases grow with the viewport.
  - `<route>@390.png` is the phone capture.
  - `--x` names a state.

### The shell (every screen)

- **Sidebar.** Fixed, 232 px, full height. Logo mark on top, then grouped nav: Revenue, Content, Growth, Workforce, Knowledge, System. The active item is a glass pill.
- **Top bar.** 52 px: a breadcrumb (`glados / route`) on the left, search and Wizard buttons on the right.
- **Main.** `px-8 pt-7`, max 1280 px, so the content box is **x 264 to 1408, 1144 px wide** at 1440.
- **Wizard button.** A floating round glass button bottom right on every page.
- **Phones.** At 390 the sidebar becomes a **~48 px icon rail, not a drawer**. The content box is only ~260 to 300 px wide. GladOS has no phone-first layout; it squeezes.

---

## 1. Home `/`

- **Source:** `app/page.tsx` → `components/Home6Console.tsx`, `components/Home6Chart.tsx`, `components/usage/UsageHeatmap.tsx` + `heatmap.css`, `lib/home-summary.ts`. Grid CSS is `.h6-grid` in `app/globals.css`, around line 8356.
- **Captures:** `home.png`, `home--full.png`, `home@390.png` (film); `home--usage-heatmap.png` (empty instance with usage history).
- **Grid.** Three columns, `'left main right'` from a 1184 px container: CSS `320px minmax(440px,1fr) 312px`, measured **300 | 508 | 296**, gap 20. Below 1184 it becomes `main main / left right`; below 640, one column (main, left, right).
- **Top to bottom:**
  - **Header.** Greeting ("Good afternoon, Brody", ~44 px light) and a row of status pills: health dot ("All nominal" or "1 needs attention"), "22 inbound · 24h", "14/17 agents live".
  - **Left column:** Agents (runs list, a dot and a 91d age per row), Brain freshness (dot-digit "100%", bar, Fresh, Aging and Stale rows), Audience (one row per platform with a sparkline and a value).
  - **Main column:**
    - Two square-ish **hero glass tiles**: Revenue YTD as dot-digit "$631K" with a split bar, and Inbound 24h as dot-digit "22" with a tick-bar strip.
    - A row of 4 small **dot-digit KPIs** with pill captions (of 17 systems, agents live, runs 7d, brain pages).
    - A full-width **command input** ("Tell an agent, add a task or note…").
    - Needs you and Done today, two-up.
    - Inbound comms: a stacked daily bar chart with a legend.
    - By category: income YTD numbers plus soft rounded bars.
    - **Claude and Codex usage**: the heatmap card, 508 × 294.
  - **Right column:** Agents live (list plus "+10 more") and Now (the roadmap quarter).
- **Scroll.** The whole page; nothing scrolls inside it. At 1440 the page is ~1755 px tall in film mode.
- **Density.** Big radius glass cards (~24 px), 20 to 24 px padding, titles ~22 px light, captions 12 px muted. Lots of air: cards differ in height and columns don't align at the bottom.
- **Phone (`home@390.png`).** Icon rail, then one column in the order main, left, right. Hero tiles stack, KPIs go 2 × 2, ~3900 px long.

### The usage graph Brody likes (§4)

- **What it is.** "The dotted usage marks on a grid" is **`UsageHeatmap`**, a GitHub-style year grid: 53 week columns × 7 day rows of small rounded squares (2 px radius), month labels on top, Mon/Wed/Fri on the left. Above it are stat pairs (Last year tokens, Active days, Current streak, Longest streak, Busiest day). Below it are a footnote and a Less to More legend.
- **Colour.** Levels 0 to 4 mix `--cat-1` into `--surface-2`, using quartile thresholds of the active days. Unrecorded days are hollow outlined squares; future days are hidden.
- **Sizes.**
  - Home: `compact`, **10 px cells**, a 3 px gap, in the main column.
  - `/usage`: an "Activity" card the full 1144 px width, cells ~17 px, plus "Busiest day".
  - Narrow screens scroll the grid sideways, with the newest week kept in view.
- **Where the data comes from** (`lib/usage.ts`, `lib/usage-history.ts`, `lib/db-ext/usage.ts`):
  - It reads **local Claude Code transcripts, `~/.claude/projects/**/*.jsonl`** (`CLAUDE_PROJECTS_DIR` overrides), and **Codex sessions, `~/.codex/sessions`** (`CODEX_SESSIONS_DIR` overrides).
  - **Burn = input + output + cache writes.** Cache reads are not counted.
  - Each read is folded into SQLite `usage_daily` (machine, plan, day, burn), keeping the max per day, because Claude Code deletes transcripts after ~30 days. A background backfill runs once per process.
  - Other machines push readings to `POST /api/usage/push` (`USAGE_PUSH_TOKEN`) into `usage_readings`. The heatmap sums this machine's `usage_daily` with the other machines' pushes.
  - It is **off** under `DEMO_GATE=1` and in film mode (`usage.unavailable`), so it never reads the home folder there.
  - Home shows the card only once any history exists (`since` is not null).
- **The other "dotted" signature is `GDotNumber`:** numbers drawn as dot-matrix digits. It is used for the Home KPIs, Revenue and Inbound, Brain freshness, Funnel New leads and Converted and the insight hero, and the Usage hero and plan cards. Brody's "dotted marks on a grid" most likely means the heatmap; the dot digits sit next to it everywhere. (Inferred from his wording; not confirmed with him.)
- **Capture note.** For `home--usage-heatmap.png`, 286 days of synthetic `usage_daily` rows were written to the scratch DB with the app's own sample generator. Home shows nothing until history exists.

**FounderOS today** (`web/src/modules/home/home.tsx`, `home.css`): the same 3-column frame (`320px minmax(0,1fr) 312px`), but different sections: checklist, Needs you and Done today | team map and outputs | spend, computers and quick actions. There are **no revenue tiles, no dot-digit KPIs, no command input and no usage heatmap.** `components/ui/heatmap.tsx` exists, but only Funnel uses it.

---

## 2. Studio: the hub frame

- **Source:** `components/content-hub/HubShell.tsx` (tabs and queue bar), `HubRoot.tsx`, `app/studio/glassjaw.css`, `glass-layers.css`.
- **Tabs.** Every Studio page opens with **"Studio" (22 px semibold) plus a pill segmented switcher**, ~494 px at x 345, y 80: **Chat · Library · Calendar · Media Tracker · Queue · Team**. Number keys switch tabs when no field has focus. Queue shows a count or a warning dot. Page actions sit at the right end of the same row ("New style", "Add files", month nav, "Editor online").
- **Queue bar.** Under the tabs, a thin full-width "Queue" master progress bar (1144 × 28) on Library, Calendar, Media Tracker and Board. The Queue page swaps it for the full strip.
- **Footage** is its own sidebar item, not a tab. The Board still exists at `/studio/board` but is no longer a tab.

## 3. Studio Chat `/studio` (§9: "the chat window sits in the middle")

- **Source:** `app/studio/page.tsx` → `components/studio-chat/StudioChat.tsx`, `Composer.tsx`, `Cards.tsx`, `app/studio/studio-chat.css`.
- **Captures:** `studio.png`, `studio@390.png` (empty), `studio--thread.png`, `studio--thread-full.png`, `studio--thread@390.png` (a thread), `studio--chats-open.png` (history open).
- **Grid.** `.sc-app` is `grid-template-columns: 0 1fr`: the history column is **closed by default, width 0**. Opened, it is **`248px 1fr`**. Below 900 px the history becomes a fixed slide-over (300 px).
- **Empty state.**
  - The page is nothing but the hub tabs, a small "Show chats" icon button (top left of the chat area) and **one centred block, max-width 760 px** (x 456 to 1216 at 1440).
  - "What do you need?" is 28 px semibold, centred. Under it is the **composer card, 760 × ~172**: a textarea (min 76 px, 15 px text) and a tool row (**+** on the left; mic, voice and send on the right) with a soft blue under-glow. Below sits the model picker ("Opus 5.5") with engine status ("Not configured" · Set up).
  - The block sits **slightly above vertical centre** (`padding-bottom: 12vh`). No checklist, no brief, no recent list.
  - `?about=edit:<id>` adds an "About: <video>" chip inside the composer.
- **Thread.**
  - One **760 px column, centred**.
  - User bubbles align right (max `min(80%, 620px)`, a card-2 fill with a 1 px line). Agent turns are full column width: text, then cards (`edit_list` as a 3-up grid of 238 px video tiles, an `edit` card with Play, Approve, Revise, Pin and Open edit, a `notes` card with time pills).
  - A video plays **inline under the card it was played from**, at most 46vh. There is no side player.
  - The composer is `position: sticky; bottom: 0`, in the same 760 column, with a gradient fade behind it. A thread title sits top left ("Product video edits").
- **Scroll.** The page scrolls; the composer sticks. The history list scrolls inside its own card (`calc(100vh - 230px)`), grouped by Today, Yesterday, 7 days, 30 days and Older.
- **Phone.** Same column, full width beside the icon rail; the composer is sticky at the bottom.
- **Signature to keep.** Nothing competes with the input. On a fresh page it is the only object on the screen, centred, at 760 px.
- **Capture note.** No model was called. The thread was written into the scratch DB by a capture-only script, using cards built from the fixture edits.

**FounderOS today** (`studio/landing.tsx`, `thread.tsx`):
- The landing is a top-aligned stack: **Checklist → Needs you card → composer → Recent chats (8)**. The composer is not alone or centred.
- The thread uses M05 `<AgentThread>` with a **player dock as a resizable right column at ≥1024 px**. GladOS plays inline in the single column.

## 4. Studio Library `/studio/library` (styles, skills, assets, rules)

- **Source:** `app/studio/library/page.tsx` → `components/glassjaw/Styles.tsx`, `Assets.tsx`, `Rules.tsx`, `StylePage.tsx`; `lib/glassjaw/library*.ts`.
- **Captures:** `studio-library.png` (Styles), `studio-library--assets.png`, `studio-library--rules.png`, `studio-library-styles-talking-head-reel.png`.
- **Layout.**
  - Hub tabs, queue bar, then a **sub-tab pill group** (Styles · Skills · Assets · Rules, 284 px).
  - **Styles** is a card grid of **216 px columns** (5 across at 1440). Each card is ~216 × 349 portrait: a 9:16-ish thumb (a trained style plays its loop) with the name and "short-form · 2 skills" under it.
  - **Assets:** filter chips (All, Music, SFX, Overlays, Logos, Fonts, Images, B-roll, Banned), a search on the right, and a dashed drop zone ("Drop music, sound effects… anywhere on this tab").
  - **Rules:** Suggested / Universal / Per style sections.
  - **Style page:** name, Ready chip and "Version N"; the description; a **360 px portrait demo player on the left**; Notes on the right.
- **Versions.** A style carries a version number (Version 0 here). Edits carry v1, v2, v3 (see Watch).
- **What could not be shown.** The demo world has no Studio library: 4 built-in styles with blank thumbs, no assets, no skills. Brody's real library is his data and was not read (the frozen-repo rule; §9 plans a read-only import).

**FounderOS today** (`studio/sheets/library.tsx`): the Library is a **side sheet** (`SheetContent side="right"`, 560 px or wide) opened from Studio, not a tabbed page with a card grid.

## 5. Studio Calendar `/content-calendar` and Ideas

- **Source:** `components/content-hub/Calendar.tsx`, `CalendarDnd.tsx`, `Ideas.tsx` (`IdeaDialog`, `PillarsDialog`), `Unassigned.tsx`, `hub.css`.
- **Captures:** `content-calendar.png`, `content-calendar--new-idea.png`.
- **Grid.** A **left tray of ~300 px** (x 264 to 562) and a **month grid of 824 px** (x 584 to 1408): 7 columns of ~111 px, rows of ~146 px, weekday pill headers, and month nav (‹ November 2026 › Today) in the tab row.
- **The tray.** Search, "+ New idea", Unassigned footage (shoot cards), then folder groups (DEMO, Prompt packs, SAMPLE) of edit cards with a poster, a stage ("Approved"), a star count and a green progress bar. Footer: "Auto-fill month".
- **Ideas in GladOS.** An idea is a calendar item made before footage exists. "New idea" opens a dialog: Title, Day, Pillar, Type, Format, Length, Caption keyword/CTA, Hook, Body, TAM, Notes. Weekday pillars tint the grid. There is no separate Ideas page; the Content Lab has its own ideas ("Next to make").

**FounderOS today** (`studio/calendar.tsx`): Brody keeps the new FounderOS calendar (§9). Ideas there are part of the calendar (28 mentions in `calendar.tsx`) plus `lab/ideas.tsx`. No layout change asked.

## 6. Studio Queue `/studio/queue` and each computer's view (§9)

- **Source:** `app/studio/queue/page.tsx` → `components/glassjaw/Queue.tsx`, `Editors.tsx` (`EditorsPanel`, `EditorSpend`, dialogs), `device-icon.tsx`, `queue-running.css`, `run-status.ts`.
- **Captures:** `studio-queue.png` (a render running, from the live fixture) and `studio-queue--editor.png` (one machine's detail).
- **Top to bottom at 1440:**
  1. **Summary row.** A Queue card (**~755 px**) next to an **Editor spend** card (**~377 px**), about 2:1, 144 px tall.
     - Queue card: "Queue · 28% of the queue done", an On/Off toggle, a green progress bar, then **4 big numbers**: In queue, Running, Waiting, Time left.
     - Spend card: "$0.00/h" large, then Per day, Running and Credits left.
     - Top right of the tab row: "● Editor online".
  2. **EDITORS.** A caps label, with Device icons, Presets and "Set up Studio Editors" on the right. Then a row of **compact machine tiles, 221 × 60**: a device picture (MacBook render), the name and the state ("Ready", "Busy"), a live dot, and a **green inner glow while online**.
  3. **NOW RUNNING.** A full-width card per job:
     - A tall poster, "DEMO · H2B1" plus the device icon of the machine running it, the kind and elapsed time ("Re-render · 8s"), and a stop button.
     - A phase line ("Render 20% · 120 / 600 frames", "Step 3 of 4") over **4 segmented step bars**, and a Steps disclosure.
     - A **filmstrip, 48 px tall**, made of the cut's segment posters. It fills in colour up to the rendered frame and stays greyscale after.
  4. **UP NEXT** ("1, drag to reorder"): rows ~55 px with a drag handle, position number, title, kind · origin · ask, and cancel ×.
  5. **WAITING FOR YOUR REVIEW** (count · new): rows ~52 px with an unread dot, poster, title, "v1 · today 5:37 PM" and a chevron. Below that, failed today.
- **Each computer's view.** Clicking a tile opens a **480 px modal**: the device picture, then a 2 × 2 of Status ("busy with DEMO · H2B1"), Last seen, Rate ("free (your machine)" or MIOSA $/h) and Grades, plus the "takes work" toggle. For sandboxes it adds preset, size, Pause/Resume, Resize and Delete, with a boot log on failure and 7 setup steps (`lib/glassjaw/editor-boot.ts`).
- **Scroll.** The page scrolls. Rows are lists, not inner scrollers.
- **Signature.** Machines are **pictures, not words** ("the machine shows as its picture on the card", Brody, 2026-11-04). The running job is the hero, with a filmstrip that fills as it renders. The summary is two cards at about 2:1.

**FounderOS today** (`studio/queue.tsx`):
- A kit `RenderQueue` for now and next, then sections **Waiting on a machine, Held, Failed today, and Workers last** (a `lg:grid-cols-2` grid of full `Card` worker tiles with title, description and action).
- A spend card with `grid-cols-2 sm:grid-cols-4`.
- **The machines sit at the bottom as text cards.** GladOS has them as compact picture tiles right under the summary.
- Per-computer detail lives in Compute (`compute/detail.tsx`, `ComputerScreen`), not in a Queue modal.

## 7. Studio Watch and Review `/studio/edit/[id]`

- **Source:** `app/studio/edit/[id]/page.tsx` → `components/glassjaw/Watch.tsx`, `Player.tsx`; `.gj-watch*` in `app/studio/glassjaw.css` (lines 359 and 596).
- **Captures:** `studio-edit-DEMO-H2B1.png` (review, 3 notes), `studio-edit-DEMO-H2B1@390.png`.
- **Grid.** `.gj-watch` is `minmax(0,1.6fr) minmax(280px,1fr)`, gap 24. Measured **689 | 431**.
- **Header.** A "← Studio" crumb. The H1 "Sample product video · H2B1 · version 2" is ~40 px light and wraps. The subline reads "Review · version 2 · 3 open notes". Actions on the right: Talk about this (opens a chat about this edit), a style picker, **Send revisions** and **Approve** (green).
- **Left.**
  - A 16:9 video with ~24 px radius.
  - A scrubber with **white note dots at each note's time**.
  - Version pills (v2 · v1), Download vN and Open vN in Drive, Make main cut.
  - When finished: an Instagram link, Main/Trial, and Mark posted.
  - A Timeline list (date · event).
- **Right.** A **Revisions card**, ~431 wide, with a count. Each note row has:
  - a time pill ("0:03"), the text, a status chip ("queued") and delete;
  - a scope line under it ("Applies to: this video ▾").
  At the bottom of the card are "At 0:00 / General" segmented buttons and an "Add a revision at 0:00…" field with Add.
- **Phone (≤760).** One column: video, controls and timeline first, then the Revisions card. In that card the head and the **add-note field move above the list** (`order: -2/-1`). The content is only **~262 px wide** beside the icon rail. The note box is not pinned to the video; it leads the notes card.

**FounderOS today** (`studio/watch.tsx`): "A narrow window puts the video on top and the notes below, the composer under the video". The phone order matches the spirit. Desktop structure (player, note dots, versions, notes, request bar, actions, Chats about this, timeline) matches GladOS's features. Layout ratios were not compared from code beyond that.

## 8. Studio Media Tracker, Board and Footage

- **Media Tracker** (`components/content-hub/Tracker.tsx`; `media-tracker.png`):
  - Search, a status filter, "Group by folder", "Show superseded", and CSV and Excel export.
  - A dense table: Thumbnail, Video, Pillar, Final video, Drive, My review, Edit status (coloured chips), Instagram, Facebook, Tik… Folder group rows carry "Set aside all".
- **Board** (`components/glassjaw/Board.tsx`, `FolderMatrix.tsx`; `studio-board.png`): status filter chips with counts (Raw, In edit, Review, Revisions, Approved, Scheduled, Posted), Raw footage shoot cards, then one row per folder with a hook × body variant matrix and posters.
- **Footage** `/footage` (`components/footage/FootageApp.tsx`; `footage.png`):
  - **Only the offline state was captured.** The library reads a separate `footage serve` process (default `127.0.0.1:4220`), which holds Brody's real index. It was pointed at a dead port on purpose.
  - What shows: the "Footage service offline" card, with Set up and Try again.

**FounderOS today:** `studio/footage.tsx` (757 lines) keeps Footage inside Studio as a tab (`frame.tsx` TABS: Chat, Queue, Footage, Calendar). Brody: keep it (§9).

---

## 9. Content Lab `/lab` (§10: keep the creator graph and breakouts widgets)

- **Source:**
  - `app/lab/page.tsx` → `app/lab/_render`, `components/lab/v2/g/TodayPage.tsx`, `PageShell.tsx`, `lab-g.css`.
  - The two widgets: **`components/lab/v2/shared/HeroGraphs.tsx`** (`CreatorNetworkGraph`, `BreakoutChartGraph`), in **`shared/NarrativeCard.tsx`**, with view models from `lib/lab/view/hero-graphs.ts`.
  - Hero metrics: `shared/HeroMetric.tsx` (`HeroPair`).
- **Captures:** `lab.png`, `lab--full.png`, `lab-breakouts.png`, `lab-creatorverse.png`.
- **Ground.** The Lab paints its **own blue-grey gradient band** behind the top ~880 px. The rest of the page sits on the normal dark ground.
- **Header.**
  - "Content Lab · Synced 17h ago" (small).
  - A **huge "Today"** title with the section nav inline on its baseline: Radar 6 · Breakouts · Playbook · Studio 8 · Ledger 9 · Creatorverse.
  - Right side: an "Ask the Lab /" search pill and a round menu button.
  - Below: an action chip row (Add source, New idea, Log a test, Running, +, "Filming · no charges").
- **Top band** (`.lab2-today-top`, grid **468px | 620px**, measured):
  - **Left, the hero pair:** "Your posts vs your normal" **1.2×** and "Breakouts in your niche" **17**. Each has a dot-cloud comparison (last 30d vs this 30d, last wk vs this wk) with a delta chip. A platform pager sits under them ("‹ All platforms ›").
  - **Right, two NarrativeCards side by side, each 302 × 420** with a mesh gradient (`::before` drifts):
    - **Creator network.** A slowly turning **3D creator graph** on canvas: white nodes sized by audience, thin links, handles labelled (@ilse.automates…). The card is captioned "Brief" with a one-sentence finding as a link.
    - **Breakouts.** A compact scatter: x = post age (14d ago → now), y = multiple of normal on a log scale (0.3x, 1x, 3x, 10x) with dashed guides. An **open-window band is highlighted** and its posts drawn as big glowing dots. Caption "Window · Sample Astra 2 shipped 9h ago…" with a white **Make this** button.
    - Both have one tab stop; Left and Right move between items, Enter opens one.
- **Below.**
  - A Setup bar ("Setup: 0 of 9 done", Open the checklist).
  - A Brief / Ask the Lab segmented control with a **period scrubber** ("‹ |||| This week |||| ›").
  - Your posts (post tiles with "judged from 6h"), Launch radar (a horizontal row of ~190 px cards with a countdown "9h, 20d" and a wave bar, overflowing to the right).
  - Next to make (full-width rows with Write script), then Pipeline | Ledger (two cards, about 1:1).
- **Breakouts page:** filters, period chips, then "The Field", a large scatter of breakout ratio vs depth (~4000 px tall page).
- **Creatorverse:** a full-height 3D network with filter chips (Your accounts, Tracked, Watch list, Suggested, platforms) and a "How to read it" legend card.

**FounderOS today** (`lab/today.tsx`, `lab/breakouts.tsx`):
- Today: two `HeroCard`s in `md:grid-cols-2`, then **Brief and Window as plain text Cards** (`CardTitle` + lines), Your posts (`grid-cols-2 md:grid-cols-4`) and Launch radar.
- **There is no creator network graph and no breakout chart on Today.** The scatter exists only on the Breakouts page (`components/ui/scatter`).

## 10. Funnel `/funnel`, including not set up (§11)

- **Source:** `app/funnel/page.tsx` → `components/funnel/FunnelDashboardG.tsx` (`fn-g-*` classes), `model.ts`, `sample.ts`.
- **Captures:** `funnel.png`, `funnel--full.png` (film data), **`funnel--not-set-up.png`** (empty instance, nothing keyed).
- **Header.**
  - Row 1: a left tab row (Overview · Attribution · Push now 0 · Save now 4 · Journeys 96 · Archive 31) and, on the right, refresh plus "Connect a CRM".
  - Row 2: **"Funnel" ~48 px light** with a copy-link icon. On the right, the period picker ("Last 90 days") · "compared to" · a range picker.
- **Grid** (measured at 1440):
  - **Row 1, 392 px:** Touches **271** (a step-line chart, Monthly/Weekly) | **New leads and Converted stacked, 562** (each 186 px: a dot-digit number, then a **7-column weekday dot matrix**, peak chip and vs-previous chip) | Revenue **271** (big "$171,379", delta, then bars for Organic, Ads and CRM inbound). About **1 : 2 : 1**.
  - **Row 2, 459 px:** Pipeline **853** | insight hero **271**.
    - Pipeline: 5 stage columns (First touch, Engaged, Nurtured, Opted in, Converted) with big numbers and % conversion. Under them are rounded bars with **dotted connectors** between bars; the leak stage is highlighted blue. At the bottom, a "Type / to jump to a stage or a view" command field.
    - Insight hero: "Converted, all active journeys" as a dot-digit %, then a glass callout ("The leak is Nurtured → Opted in…") with two action chips.
  - **Row 3:** Links | Channels, half and half.
  - **Footer:** a chip row with the source state ("Local snapshot · CRM not keyed"), Set up, Preview with sample data, and connector chips (Attio, GoHighLevel, Trakyo, Meta Ads).
- **Not set up.** **The identical grid**, every card in place:
  - Touches says "No touches in the last 6 months".
  - New leads and Converted show a dot-digit **0** and an empty dot matrix, "None in this range" and "+0 vs previous period".
  - Revenue reads **$0**, with empty bars.
  - Pipeline shows a "Not configured" chip, "No journeys yet.", "Connect a CRM and the funnel fills itself." and Set up, centred in the card.
  - The insight hero shows dots, "Nothing to read yet" and "Connect Attio or GHL and this card starts reading the pipeline."
  - Links and Channels each show a "Not configured" chip, a sentence and Set up.
  - The footer chips stay, including **Preview with sample data**.
- **Scroll.** The whole page.

**FounderOS today** (`funnel/overview.tsx`): when no CRM is keyed, `OverviewScreen` returns **`<CRMNotConfigured />`, one NotConfigured block that replaces the whole page**. That is the different empty-state layout Brody rejected in §11. Ready-state sections (Stage funnel, Lanes, Push now, Save now, Trend, Decay map) also differ from GladOS's card grid.

## 11. Blueprint `/blueprint` (§8)

- **Source:** `app/blueprint/page.tsx` → `components/blueprint/BlueprintCanvasLazy.tsx`, `HierarchyWorkspace.tsx`, `HierarchyCanvas.tsx`, `HierarchyNode.tsx`, `HierarchyInspector.tsx`, `HierarchySearch.tsx`, `AskBar.tsx`, `icons.ts`; graph from `compileBlueprint`.
- **Captures:** `blueprint.png` (Overview), `blueprint--everything.png`.
- **Layout.** **Full bleed**: no breadcrumb bar and no page padding. The canvas fills x 232 to 1440, top to bottom, with the chrome floating on it:
  - **Top left:** "Blueprint" (22 px) and the subline "130 components · 16 agents · 4 daemons · 2 machines · compiled just now".
  - **Top centre:** a segmented **Overview · Systems · Everything**, then a "Search the system ⌘K" field.
  - **Top right:** Fit, and **Trace the chain** (a white primary button).
  - **Under the header:** a **legend chip row** by kind (operator, router, agent, person, department, skill, connector, model, store, page, daemon), each with its coloured dot. A click filters.
  - **Bottom left:** a zoom stack (+, −, 48%).
  - **Bottom centre:** a floating glass **ask bar**: an "Ask GladOS" pill, an input and send, with three suggestion chips under it.
- **The look.**
  - A **screen-space dot grid** ground; the pitch doubles when dots would crowd.
  - A **top-down org tree**: the operator node → a large rounded **GladOS container** with a header and counts → Wizard + Claude engine → a **blue diamond router** ("Department routing") → a bus line to a row of department buckets (Sales, Marketing/Growth, TECH, Finances, Communications, Clients) → a second row (Connectors, Skills, Stores, Pages) → diamonds (Identity routing, Deal routing). A dashed "Always-on host" container sits below.
  - Small labels sit on the edges ("commands", "agents use").
  - Click focus **blurs everything unrelated**, and the selection's relations light up in its kind's colour.
  - "Trace the chain" runs a flare down the command spine.

**FounderOS today** (`blueprint/screen.tsx`, `canvas.tsx`, `blueprint.css`): the same three levels and an ask bar. Its renderer says **"Focus and search dim (15 %), never blur"**, where GladOS blurs. A grep found no dot-grid ground in the module (inferred from the grep). Nodes are status-dot circles (`bp-node circle.bp-dot`). Look at `blueprint.png` beside a FounderOS capture for the drift Brody means.

## 12. Skills `/skills` (§7)

- **Source:** `app/skills/page.tsx` → `components/skills/SkillsG.tsx`; the tree is **`components/SkillHierarchy.tsx`**, in the G-Brain radial's visual language, on the shared `useSvgCamera`.
- **Captures:** `skills.png`, `skills--full.png` (79 demo skills).
- **Top to bottom.**
  - "Skills" (~44 px), a subline (count · source folder) and "+ New skill" on the right.
  - A search field, **520 px**.
  - **The tree card**, full width, **1144 × 540**, overflow hidden, bounded height:
    - a radial tree: the **core "Skills"** at the centre ("79 skills · 9 domains");
    - **domain pearls** on the inner ring with name and count chips (Content 26, Engineering 11…);
    - group nodes;
    - a **leaf dot for every SKILL.md** spraying outward.
    - Hover leans, pinch zooms, scroll pans; clicking a domain focuses its branch.
  - **Domain tabs** (All 79 · Client work 7 · Content 26 …) that stay in step with tree clicks.
  - Card grid, **5 columns of ~219 px**, cards ~90 px (name plus a 2-line description), grouped under small "Domain · N" heads. A reader drawer opens via `?skill=`.
- **Scroll.** The page, ~3300 px at 79 skills. The tree does not scroll; it pans.

**FounderOS today** (`skills/tree/screen.tsx`, `canvas.tsx`):
- A stats row (`grid-cols-2 sm:grid-cols-3 lg:grid-cols-5`), then a **three-column stage `18rem | canvas | 16rem`** (directory, tree, card), min 520 px, on a ring/sector layout (`graph/layout/skills`).
- GladOS instead gives the tree a full-width card and puts the browsable grid under it.

## 13. Brain `/brain` and Knowledge Visualizer `/knowledge` (§6)

- **Source:** `app/brain/page.tsx` → `components/GBrainRadialLazy.tsx` → **`components/GBrainRadial.tsx`**, `components/brain/BrainG.tsx` (DoctorHero, PillarHealth, StorageLayers, FolderBars), `BrainGraphView.tsx`, `PillarRadar.tsx`. `/knowledge` → `components/knowledge/KnowledgeG.tsx`, `KnowledgeVisualizer.tsx`, `lib/knowledge-*.ts`.
- **Captures:** `brain.png`, `brain--full.png` (true full page; the fixed sidebar paints only the first 900 px), `knowledge.png`, `knowledge--full.png`.
- **Brain, top to bottom:**
  1. "G-Brain" (~44 px) and "Knowledge core · 286 pages · brain-store mounted".
  2. **The radial, a 1144 × 720 section with no card chrome.**
     - Brain-store folders are angular sectors, its pages are outer pearls with radiating labels, and each spoke carries a **context-health bar** (green over half, then amber, then red).
     - The core is a glowing pearl with folder satellites inside a dark disc.
     - Overlays: a "G-Brain · radial" chip card and an "Ask the brain a question…" input top left; "462 chunks" and Full screen top right; a "Dump into the brain" pill bottom centre.
     - Hover leans the ring; pinch and scroll zoom and pan; clicking a pearl or folder opens a fan view.
  3. **Knowledge graph** (header plus caption): a graph card **~840 px** (an orbit layout of department hubs with agent and SOP nodes) and a side card **~285 px** (Lens selects, Legend with counts, Directory list). The section is 1144 × 744; both widths are estimated from the capture.
  4. Doctor: dot-digit "96" with a tick strip, **~468** | **Pillar health** radar, **656 × 466**.
  5. Storage layers (live chips), **562** | Brain-store by folder (horizontal bars), **562**.
- **Knowledge Visualizer:**
  - Title, then **5 dot-digit stat tiles** (Records 548, Connections 1,890, In one network 70%, Orphans 152, Median age 0d).
  - Tabs: Network · Matrix · Timeline · Ranking · Findings, with search.
  - A full-width network canvas (curved edges, clustered nodes) with a left overlay legend (Colour by: Kind, Recency, Authority, Health; Groups; Connections) and Full screen.
  - In film mode, module switches had to be turned on to show it.
- **Signature Brody named.** The node tree is the focal point. GladOS gives the radial the whole content width with no card around it, then the rest scrolls below. That matches §6's "graph in the centre; scroll down for everything else".

**FounderOS today** (`brain/tree/screen.tsx`): a **three-pane stage**, each pane `h-[calc(100dvh-15rem)]` min 560: a card column (300 or 420 px) | `kg-stage` canvas | an 18 rem directory aside. That is the "panels crowding the screen" §6 rejects.

## 14. Usage `/usage` (§4)

- **Source:** `app/usage/page.tsx` → `components/usage/UsageG.tsx`, `UsageHeatmap.tsx`; payload `lib/usage-payload.ts`, view `lib/usage-view.ts`, sample `lib/fo-sample.ts`.
- **Captures:** `usage--sample.png` (the app's own badged `?sample=1`), `usage--empty.png` (no transcripts).
- **Layout** (measured):
  - **Header:** title (~44 px), subline "Claude · ChatGPT / Codex · Ollama · local files only · no paid calls". On the right: a Sample badge, a 7 d / 30 d segmented and Raw reading.
  - **Activity card, full width, 1144 × 345:** the year heatmap with ~17 px cells.
  - **`.us-top`, 468 | 656:** a hero "Tokens burned · last 7 days" (a dot-digit "11.5M" with a sparkline) | Token burn (daily stacked capsule bars per plan).
  - **`.us-mid`, 3 × 368:** Burn volume (driver bars by lane: Agent board, My sessions, Terminal, Crons and headless) · Burn by model · Plan limits (ring gauges; official gauges only).
  - **Plans:** 3 cards (Claude, ChatGPT / Codex, Ollama) with dot-digit totals and sparklines.
  - A footnote line.
- **Empty:** a "Not configured" card with Set up next to a "Sources checked" card (Claude Code transcripts, Codex sessions, Push token, Ollama, Push URL).
- **Film mode:** Usage is replaced by "Usage is not available on this instance".

**FounderOS today** (`usage/frame.tsx`, `overview.tsx`): six route tabs (Overview, Spend, Budgets, Credits, Models, Billing) with a period bar. Overview is a `HeroCard` + a `grid-cols-2 md:grid-cols-4` stats row + 2-column cards. **There is no year activity heatmap.**

## 15. Other captures

- `chats.png`, `chats@390.png`: `/chats`. A two-pane card: a Conversations list (~300 px, with search; Wizard is pinned) beside a thread with its composer at the bottom. At 390 the list fills the column. (`components/chats/`)
- `compute.png`: `/compute`, not configured (no MIOSA key): "No FounderOS Compute key on this machine" and Set up. Desktops and sandboxes could not be shown.

---

## 16. Not captured, and why

| What | Why |
|---|---|
| Footage library content | It is served by a separate `footage serve` process holding Brody's real index. It was pointed at a dead port by rule; only the offline state was captured. |
| Brody's real Studio library (assets, styles with media, versions) | His data; the frozen-repo rule. The demo world has 4 empty built-in styles and no assets. §9's import is a separate task. |
| Studio chat with real model replies | No model calls allowed. The thread was written to the scratch DB with sample cards. |
| Usage from real transcripts | It would read `~/.claude` and `~/.codex`. Used the app's `?sample=1` and synthetic `usage_daily` rows instead. |
| Compute desktops and sandboxes, Studio cloud editors | No MIOSA key; not-configured states only. The Queue shows the fixture's MacBook editor. |
| Studio Team tab, Media Tracker at 390, Blueprint "Systems" level, light mode | Out of scope or not asked. Team is reachable at `/studio/team` in the same copy. |
| Brody's own appearance choice | Unknown. Captured on the default `glass.ice.auto` (grey ground in dark); he may use the dots ground. |

## 17. The five layout facts that matter most for the spec

1. **Studio Chat is a single 760 px column, centred, with the history closed (grid `0 | 1fr`, opening to `248 | 1fr`).** The empty page is only "What do you need?" plus the composer, a little above centre. Videos play inline in the column. FounderOS's stacked landing and its right-hand player dock both break this.
2. **Empty states keep the layout.** Funnel not set up is the same 1 : 2 : 1 / 853 + 271 / ½ + ½ card grid, with dot-digit zeros and a "Not configured" chip plus Set up inside each card. FounderOS swaps the whole page for one NotConfigured block. Apply the same rule wherever a section can be empty.
3. **The Queue puts machines up front as pictures.** The order is a summary row at about 2 : 1 (Queue numbers | Editor spend), then 221 × 60 device-picture tiles with an online glow (click for a 480 px detail modal), then the running job as a hero card with 4 step bars and a 48 px filmstrip that fills as it renders, then Up next, then review rows. FounderOS has the workers last, as text cards.
4. **Big visual objects get the full width, with no panels beside them.** The Brain radial is 1144 × 720 with no card. The Skills tree is a 1144 × 540 card with the grid below. Blueprint is a full-bleed dot-grid canvas with floating chrome. The Usage heatmap card is 1144 wide. Everything else scrolls underneath. FounderOS's three-pane stages for Brain (`300 | canvas | 18rem`) and Skills (`18rem | canvas | 16rem`) are the opposite.
5. **Two signature widgets carry the "data" look: dot-matrix digits (`GDotNumber`) and the year heatmap.** The heatmap is 53 × 7 squares, 10 px on Home and 17 px on Usage, quartile shading of `--cat-1`, built from Claude Code and Codex transcripts folded into `usage_daily` plus pushes. On Content Lab Today, the creator network (a turning 3D canvas graph) and the breakouts scatter (log-y multiple of normal against age, with the open window highlighted) sit in two 302 × 420 mesh-gradient NarrativeCards beside the 468 px hero pair. Neither the heatmap nor these two widgets exist in FounderOS today.
