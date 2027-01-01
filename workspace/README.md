# FounderOS desktop workspace

The FounderOS desktop workspace connects to a FounderOS operator server.
The **main sidebar** holds six screens, the MIOSA balance, Usage and Settings.
Click Build, Terminal or Apps again to fold or reopen its list. Agents,
Memory and Computers use the full panel.

| Screen | ⌘ | What it is |
| --- | --- | --- |
| **BUILD** | ⌘1 | Arrange chat, terminals, machines, FounderOS pages and the agent map on the canvas. The bar at the bottom talks to Claude. |
| **TERMINAL** | ⌘2 | Paradev's workspace screen, on Paradev's own pane engine: a workspaces sidebar, tabs of real login shells or plain `claude` / `codex` sessions, each tab splittable into panes, and a side panel with the workspace's changes and files. |
| **APPS** | ⌘3 | FounderOS itself (Home, Comms, Funnel, Finances, …), page by page, inside the app. |
| **AGENTS** | ⌘4 | See active projects, expand departments, open Skills and Org Chart, or jump to Memory. |
| **MEMORY** | ⌘6 | Explore Company Brain in Atlas or List. |
| **COMPUTERS** | ⌘5 | Watch live machines, create and resize macOS VMs, place them on the canvas and check MIOSA usage. |

The whole app wears **FounderOS Glass**, the glass component kit from
FounderOS 2.0 (vendored in `workspace/src/vendor/founderos-glass/`, see
Licensing), and on macOS the
window is see-through: the desktop behind it shows, blurred, under a dark
veil. Its icon is the FounderOS mark.

The app lives in `workspace/` with its own `package.json`, lockfile,
`node_modules`, TypeScript config and tests. Run its checks from this directory.
The FounderOS 2.0 desktop app lives separately in `desktop/`.

**What it connects to.** Build, Terminal, Memory, Computers, Usage and Theme
run on this Mac. Apps and the agent data in Build and Agents read from a
FounderOS operator server at `FOUNDEROS_URL`: the open-source Next.js operator
app (tag `v3-nextjs` of this repository, port 4100) serves those pages and
the `/api/departments`, `/api/agents` and `/api/agents/activity` reads. With
no server there, those screens say they could not reach it and show nothing
made up. FounderOS 2.0's web UI uses different routes and is not wired to
Apps yet.

## Run it

```bash
cd workspace
npm install        # also rebuilds node-pty for Electron (needs Xcode command line tools)
npm start          # Electron Forge + Vite, with hot reload of the window
```

Node 22.13 or newer. The first `npm start` downloads the Electron binary.

### The app itself

```bash
npm run package          # builds "workspace/out/FounderOS Workspace-darwin-arm64/FounderOS Workspace.app"
npm run smoke:packaged   # packages, then runs the smoke test against that .app
open "out/FounderOS Workspace-darwin-arm64/FounderOS Workspace.app"
```

`npm run package` makes a real `FounderOS Workspace.app` for this Mac, with the FounderOS
mark as its icon. To keep it, copy it into Applications:
`cp -R "out/FounderOS Workspace-darwin-arm64/FounderOS Workspace.app" /Applications/`. It is not
signed with a Developer ID. On macOS, Forge signs and verifies the app after
copying the icon and terminal helpers: with this Mac's own signing identity
when there is one, with an ad hoc signature otherwise. Distribution to other
Macs still needs a Developer ID and notarization.

**Signing identity, once per Mac:** `workspace/scripts/make-signing-identity.sh`.
An ad hoc signature is different on every build, so macOS treats each rebuild
as a new app: it asks again for Desktop and Documents, and a Full Disk Access
switch stays on but stops working. With the identity ("FounderOS Local
Signing", a self-signed certificate in
`~/.founderos-workspace/signing/desktop-signing.keychain-db`) every build is the same
app to macOS and keeps its permissions. The script asks macOS to trust the
certificate for code signing (Touch ID or the Mac password, once) and adds the
keychain to the keychain search list, which `codesign` needs even when the
keychain is named. The keychain has an empty password so a build never shows
a prompt; anything running as this user could sign with it. Full Disk Access
for FounderOS is one switch in System Settings, Privacy & Security, made once
against a signed build; terminals inside the app then reach what Paradev's do.
`codesign -d -r- FounderOS Workspace.app` shows `certificate leaf` for a build signed
this way and `cdhash` for an ad hoc one.

Old copies count too. macOS finds the app by its bundle id, and on
December 13, 2026 it recorded a Desktop approval against the fingerprint of a
stale ad hoc copy in `workspace/out/`, not the app that was running, so the
approval never matched and it asked again on every launch. Every copy on the
Mac must carry the same signature: after setting up the identity, re-sign the
old folders in `workspace/out/` (or delete them), then clear what macOS recorded
with `tccutil reset SystemPolicyDesktopFolder com.founderos.workspace`
(and `SystemPolicyDocumentsFolder`).

Electron Forge's Vite plugin packages only the built bundles, so a hook in
`forge.config.ts` copies node-pty's runtime files into the app
(`scripts/package-native.ts`: its JavaScript and the two binaries built for
Electron, kept outside `app.asar` so the terminal helper can run).
`npm run smoke:packaged` is the proof: it opens a real shell inside the
packaged app, and kills the app at a deadline if it ever sits on a crash
dialog. The icon comes from `scripts/make-icon.py` (Pillow and `iconutil`),
which cuts `workspace/assets/brand/founderos-app-icon.png` (a byte copy of
FounderOS-2.0's app-icon art: the white mark on near-black) to Apple's
squircle and writes `icon.png` and `icon.icns` into `workspace/assets/`; rerun
it only when the art changes. The Finder and Stage Manager icon comes from
`FounderOS.icns`. The running app also sets its Dock icon from the matching
PNG. Packaged smoke tests check both files against the source art.

To build while the app is open, name another output folder and swap
afterwards: `FOUNDEROS_WORKSPACE_OUT="$PWD/out/next" npm run smoke:packaged`.

```bash
npm test           # vitest: every pure module (live claude test skipped)
npm run typecheck  # tsc --noEmit, strict
npm run build      # main, preload and renderer bundles into workspace/.vite/
npm run smoke      # build, then drive all six tabs and screenshot them
```

### Smoke test

`npm run smoke` (or `electron . --smoke=<dir>` after a build) opens the app,
visits each tab, saves `build.png`, `build-space.png`, `build-cards.png`,
`build-streaming.png`, `terminal.png`,
`terminal-panel.png`, `terminal-panel-split.png`, `terminal-panel-files.png`
and `apps.png` (with `apps-customize.png` taken during the APPS step) plus
`summary.json` into `workspace/smoke-out/`, and exits
non-zero if a step fails:

- **AGENTS** and **COMPUTERS** run during the Build step. The checks cover
  expansion along the same SVG paths, the shared roster, Memory, Studio,
  the MIOSA meter, list and Live controls, power confirmation and the idle
  switch. Machine inventory, power, billing, account quotas, daily token
  counts and the local graph use fixtures.
  A temporary image tests the shared wallpaper and color on the canvas and
  in an open app. See `theme-photo.png` and `apps-photo.png`.
- **BUILD** opens Board and checks that each agent has a card, then
  checks the Space (`src/main/smoke-space.ts`). A new Space holds the agent
  map and the chat, the status dot shows a live connection, the page paints nothing of
  its own under the veil (so the see-through window shows), the chat card
  fills the Space and goes back, a message sent from the bar lands in the same
  conversation as the chat card, the main sidebar folds BUILD's layer and brings
  it back, and no FounderOS page is listed anywhere. It removes a terminal
  from the canvas, drags the same shell back, checks full screen, the zoom slider, hold to zoom
  and card navigation, stacks three terminals from two workspaces, switches
  to the side pane and back, tests the compact view,
  shares a screen with the recorded chat and confirms End in the sidebar. With the chat card
  expanded it sends a chat message twice. The chat plays back a recorded run
  (`tests/fixtures/chat-stream-partial.jsonl`) in timed pieces instead of
  starting `claude`. The step checks that the answer grew in steps, showed the
  caret, ended as Markdown (a list item and a code block with COPY, no raw
  marks at any moment), and that the log held still for a reader who scrolled
  up. Usage checks cover quota visibility, daily totals, pausing and sorting
  live readings, inspecting a process and removing an offline test machine.
- **TERMINAL** checks that Paradev's tab bar, presets bar, pane header and
  sidebar are drawn, that Paradev's theme stays inside TERMINAL and reaches a
  menu on `<body>`, then runs `echo smoke-ok` in a login shell, splits the pane
  to the right, runs `echo split-ok` in the new pane, and waits for both on
  screen. It then checks the keyboard follows Previous/Next Pane, that a
  round trip through Build, a workspace switch, a hidden tab and the side panel leave both terminals
  running at their size, that tabs reorder by dragging, and that closing a
  pane or a tab ends its shells. It then opens the side panel on the repo
  workspace (`src/main/smoke-right-panel.ts`): the Changes tab draws its
  header and either rows or No changes; a changed file opens in a diff pane,
  unified then split; the list groups by folder and back; the scope switches
  and back; the Files tab lists the root, lists a folder when it is opened,
  and `package.json` opens in a file pane with line numbers and colours; the
  last tab is saved; neither viewer library was loaded before it was needed;
  and Home's terminals are still running. Counts only reach the log. It ends
  with the sidebar and toolbar
  (`src/main/smoke-sidebar.ts`): the two built-ins come first; when Paradev
  answered, every project and workspace of the list is drawn in the list's
  order, and a listed workspace whose folder is there gets its own shell that
  starts in that folder (`pwd` on screen) while Home's terminals run on; the
  toolbar names it; Open is refused in a smoke run and says so in a notice;
  the search field, a folded project, the collapsed sidebar and both menus are
  checked. When the list came from the git fallback or from nowhere the step
  still passes and the log says which. Names, ids and folders never reach the
  log. `FOUNDEROS_SMOKE_SIDEBAR_SHOTS=1` saves a picture of each state in
  between; `FOUNDEROS_SMOKE_SIDEBAR_RELOAD=1` loads the page again at the end to
  check what is remembered between launches.
- **APPS** opens `/finances`, waits for the page to load (HTTP status checked)
  and checks the page's own sidebar is hidden, that its old emblem draws the
  FounderOS mark, that internal brain links open Memory, and that the Apps
  settings popover fits beside the sidebar at the minimum
  window size, hides Trading and renames Finances, and that full Settings
  reflects those choices. Reset puts both back. It checks saved zoom and
  the glass surfaces on Social and the command palette. It also checks that
  System opens Connections, the guest stays hidden behind Settings, and a row's card
  button puts the page on the Space once, however often it is asked.

It never starts `claude` or `codex` (main refuses both terminal presets, and in
smoke mode the chat is wired to the recording; `tests/chat-wiring.test.ts` pins
that), never takes focus (the window is shown inactive, cannot be focused, and
the app has no Dock icon during the run), uses a throwaway browser profile in
`smoke-out/profile`. Besides loading the `/finances` page, it reads departments,
agents, agent activity and the usage board. The smoke test skips local
account discovery, GitHub downloads and the quota CLI. It can sample this
Mac but rejects hardware connections to other hosts.

The packaged app carries no test data, so `npm run smoke:packaged` tells it
where the recording is (`FOUNDEROS_SMOKE_CHAT_RECORDING`, an absolute path that
only a smoke run reads).

### Live chat check (opt-in)

`FOUNDEROS_WORKSPACE_LIVE_CLAUDE=1 npx vitest run tests/live-claude.test.ts` runs
four tiny real `claude -p` runs in a temp folder over three tests: a message
and a resumed follow-up, a message that starts with `--` (answered as a
Markdown list), and a cancel that lands mid-stream. It also checks that the
streamed pieces add up to each complete text and the transcript shows it once.
Off by default.

## Configuration

| Variable | Default | Used for |
| --- | --- | --- |
| `FOUNDEROS_URL` | `http://127.0.0.1:4100` | Where FounderOS is: BUILD's agent data and the APPS pages. Must be a plain http(s) URL; anything else falls back to the default, with a warning. |
| `FOUNDEROS_REPO` | `~/Projects/FounderOS` | TERMINAL's FounderOS workspace and the chat's default folder. |
| `FOUNDEROS_CHAT_CWD` | the repo, else home | The chat's REPO folder, if it should be somewhere else. |
| `FOUNDEROS_WORKSPACE_DEVTOOLS` | off | `1` adds Toggle Developer Tools to the View menu outside `npm start`. |

## Architecture

```
workspace/src/
  shared/    pure, used by both sides: URLs and navigation rules, the APPS
             route list, org model + zod schemas, IPC schemas, stream-json
             parser, status → dot tone, presets, channel names
  main/      Electron main: window, menu, IPC handlers, node-pty sessions,
             the claude runner, FounderOS reads, the workspace data layer
             (Paradev list, read-only git, files), webview guard, smoke driver
  preload/   window.founderos: the narrow typed API, nothing else
  renderer/  React 19: main sidebar (shell/), BUILD (space/: the canvas, its cards,
             the bar; build/: the chat), TERMINAL (Paradev's pane engine +
             xterm.js), APPS (rail + <webview>)
  vendor/    paradev/: Paradev's pane engine and UI kit, copied as is (MIT)
             founderos-glass/: the FounderOS Glass kit, copied as is
             (keeps its own terms; see Licensing)
```

**Security.** The window runs sandboxed with context isolation on and Node off
(in the page, its subframes and workers). The built page has a strict CSP. The
page reaches main only through `window.founderos`; main checks every IPC call
comes from the app's own top-level page and validates the payload with zod
(strict objects, so nothing extra rides along). The page never sends a
command: it picks a preset (Shell, Claude, Codex) and a folder, which is Home,
the repo, or a workspace root main itself listed (any other root is refused,
and so is a path that leaves its root; see the workspace data layer below).
External links open in the default browser, and only `http`, `https` and
`mailto` ever do. The diff and file viewers and the file tree run under the
same policy: no WebAssembly, no worker, nothing fetched from elsewhere.

**Look.** FounderOS Glass: the kit's two stylesheets (tokens, the `glass-*`
recipes, motion) and 22 of its React components, on Tailwind v4, black ground,
Ice accent. `src/renderer/index.css` is the one stylesheet and orders the
cascade layers `theme, base, founderos, components, utilities`: resets and
tokens in `base` (Tailwind's preflight, the kit's document rules, Paradev's
tokens under its `.paradev` scope, our own in `glass.css`), our class-named
styles in `founderos` (`styles.css`, `build/chat.css`; class selectors only, so
nothing reaches into Paradev's UI), Tailwind's classes and the kit's recipes
in `utilities`. The kit's files are never edited; what the app changes goes
in `src/renderer/glass.css`, which also points Paradev's colour tokens at the
glass ones so TERMINAL matches. Only the kit's own token blocks and motion
switches sit outside the layers. `tests/css-layers.test.ts` holds all of it.
Code and terminals keep JetBrains Mono; the UI uses the kit's sans (Geist if
installed, else the system font).

**Theme.** Open **Build > Theme** or **Settings > Appearance**. FounderOS is
the default. One theme applies to the desktop, open terminals, Apps and
pages on the canvas. Embedded FounderOS pages hide their theme picker.
Preferences for the standalone site stay separate.

- Use **Add photo** to match the glass to a picture. Choose a JPG, PNG,
  WebP or AVIF file up to 25 MB and 64 megapixels. A resized JPEG stays
  on this Mac. Embedded pages receive only colors and transparency levels.
- Use **Glass color** to override the sampled color. **Use photo color**
  restores it. **Reset theme** clears the picture and color and keeps both
  sliders where you left them.
- **Light to dark** adjusts the surfaces and text. **Window transparency**
  ranges from 0% for solid glass to 50% for the clearest view of the photo
  or Mac desktop. The default is 20%. Reduce Transparency in macOS takes
  precedence and hides the wallpaper.

**Build plugins.** In Build, open Plugins and pick Claude Code or Codex.
Discover shows Doop and other MCP connections alongside the agent's cached
marketplaces. Installed filters the local plugin records. Use Refresh after
adding a plugin or updating a marketplace. Setup links for MCP servers stay
separate from installed plugins and make no claim about sign-in status.

Set up Doop shows the agent's command and sign-in step. Copy & open shell
copies the command and opens a fresh Home terminal on this Mac, even with a
remote device selected. Review the command before pasting and running it.
Claude Code adds the server at user scope. See the
[Doop setup guide](https://doop.design/docs/get-started) for account access.
Brewser runs on your own server, so its setup asks for the address first.
The separate Terminal > Plugins section still opens Paradev organization settings.

**Main sidebar.** `src/renderer/shell/MainSidebar.tsx` holds the mark, the six
screens, and which FounderOS the app reads. It replaces the bar that ran
across the top, so the window is dragged by the sidebar's empty parts and by
the name at the top of each layer. The app keeps two facts (`shell/nav.ts`):
the screen that is open, and whether its layer shows. The menu shortcuts
⌘1 through ⌘6 change screens without changing the saved layer preference.
Build, Terminal and Apps share that preference in `localStorage` under
`founderos.nav.layer`.

**Build borders.** Drag a border to resize the main navigation, the workspace
list or the side terminals. Drag shut or double-click to fold, then pull or
double-click the remaining grip to reopen. The main navigation folds to icons.
Each border remembers its width. Focus a border and use the arrow keys to
resize, Home to fold, End for maximum width or Enter to toggle. When side
terminals cover the canvas, the upper grip controls workspaces and the lower
grip controls terminals.

**Usage.** Select Usage or a quota ring below the main navigation. The rings
show the most used current limit for each provider. An active CLI login
takes priority over a different default account for new agents. The cards
show when each source last reported a figure, if available.
If a quota is missing, a separate device reading can supply the
ring. Hover for the source and limit. The view
lists available session, weekly and model limits, time to reset and profiles
without readings. Emails start hidden each time you open it. Use Show quota
rings to change the sidebar. Refresh manually or let it refresh every five
minutes while visible.

**This Mac** shows 7, 30 or 90 days of local token history and estimated
API costs from Paradev. The estimates and cache savings are for comparison
and do not measure subscription charges. Select a day in the chart for its
provider breakdown. Select it again to return to the period totals. The
tables below the chart show estimated cost and tokens by model and
workspace over the selected period. Use **All** to see the complete lists.
**All devices** uses the calendar dates reported by each device. The two
views stay separate because the board can already include this Mac.

The app checks the running local Paradev service with `status --json` and
matches its process, organization and loopback address to its private
manifest. The quota and history requests are independent and redirects
are disabled. The usage chart gets aggregate figures without the host
credential, transcripts or session prompts. The app
also checks `cswap rings --json` for additional limits and lists local Claude
profile folders without opening their configuration. A fallback quota from
the FounderOS board comes from one device and cannot be assigned to a
specific account. With no Paradev service, the board and CLI still work.

**Machine resources.** Open Usage > Machine resources or choose the shortcut
under Settings > Hosts. Select a machine to inspect it. **Add hardware**
accepts an SSH alias or `user@host` for a Mac or Linux machine that already
accepts noninteractive SSH with a known host key. The first visit includes
the board when its short SSH alias names its full hostname in the local SSH
config. Removing a machine only forgets it in this monitor. Hardware
selection is independent of which device runs new terminals.

Readings refresh while the monitor is visible, roughly every two seconds
locally and four seconds over SSH. No remote software is installed. CPU
and process counters need two samples. Hover over a CPU core to see its
usage. Remote Macs without Node show aggregate CPU use. Apple GPUs report
device utilization, core count and rendering stages where available.
GPU share is a workload's fraction of the GPU activity attributable to
processes. Apple does not supply separate usage for each GPU core here.
The Linux reader supports NVIDIA counters when `nvidia-smi` is available.

Click a workload to see its processes. Pause freezes the current reading.
Sort by CPU, GPU share or resident memory, or search by project, program
or process ID. Local workspace groups use the app's shells and the verified
Paradev host's process and workspace IDs. Other workloads, including those
on SSH hosts, are grouped by app or executable. CPU percentages use the
whole machine's capacity. Multiple processes can share resident pages, so
their memory totals may exceed physical RAM.

**Project pictures.** Build, Terminal and Settings > Projects use the GitHub
owner of each linked repository. The main process requests the public
thumbnail with just the owner name and image size. Initials stand in when
offline or when a project has no GitHub owner.

**Devices.** Open **Device** below the main navigation in Build or Terminal.
The list shows this Mac and the machines registered with Paradev. To add
another Mac, sign into the same Paradev account on it, bring it online and
refresh the list. Offline devices stay visible. Each launch starts on this
Mac. A selection applies to both screens until you change it.

Switching devices changes the workspace list and where new terminals run.
It keeps cards in place, so you can stack a local shell beside a remote
session. Pick a workspace for a new remote Shell, Claude or Codex terminal,
or use + on its workspace row. Select an existing session to reconnect.
In remote Terminal, the split button on a session row places that session
beside the active pane. The split buttons in a pane header start a shell in
that pane's workspace. Closing a remote pane detaches the view. Use the
trash button and confirm End to stop the remote process.

The FounderOS chat, the Apps server and local Git, file and Finder tools
keep their original locations. The remote session picker never opens a
remote path on the local Mac. If a connection drops, use Refresh and
Reconnect. The app keeps the last known layout while a device is offline.

**Desktop motion.** The highlight on a control follows the pointer. Its
label and icon tilt on hover and dip on press. The click target stays put.
The desktop shell follows the Mac's Reduce Motion setting across Build,
Terminal and Apps. Each embedded page keeps its own interaction styles.

**Project canvases.** In Build, open **All projects** at the top of the
workspace sidebar. Search for a project to open its own canvas. The number
beside each project counts its live terminals. The first visit shows up to
three of them. Later visits keep your layout, including any cards you removed.
Use **All projects** for the original mixed layout across projects and devices.

Press **+** to name another canvas in the current project, or in All projects
for another mixed layout. The pencil and trash buttons in the picker edit
your named canvases. Removing a canvas leaves its workspace terminals running.
Each device remembers its own selection. Layouts and camera positions stay
on this Mac. A relaunch can reconnect to existing Paradev terminals.
Quitting FounderOS ends the login shells it runs itself.

**Build canvas.** Drag the background or scroll with two fingers to pan.
Choose the hand to pan over live cards. Press Escape or choose the arrow
to interact with the cards again. Drag a title bar to move a card and pull
an edge or corner to resize it. The magnet toggles alignment guides for
nearby edges and centers. Use the layers button to jump to an open card,
or the focus button to zoom to the selected card. Arrange lines up the
cards and Fit brings them into view. Hover over the status dot for the last
connection result.

Drag the always-visible slider at the top right from 20% to 250%. Click
minus or plus to step the zoom. Hold either button and drag left or right
for a wider slider. Click the percentage to reset to 100%
or focus it and use the arrow keys for 1% steps. Pinch or ⌘-scroll to zoom at
the pointer. Double-click a card or its bar to fill the work area. Use ⇧Esc,
the Back button or a double-click on the title bar to go back.

**Chat tabs.** Drag a session from Workspaces onto a terminal or its tab bar.
Drop between tabs to choose a position, or on the plus to append. Every
terminal has a tab, even when it is alone. Drag one chat or terminal by its
title bar onto another title bar to share a bubble. Press **Tabs** beside **Stack 3** to group
all the chats on the canvas. Click a tab to switch sessions. Drag a tab
onto the canvas to make it a separate bubble, or onto another group's
title bar to move it there. The arrow at the end of the strip separates
the selected tab without dragging. The X closes only the active view.
Sessions keep running in their workspaces.

Terminal mirrors the grouped terminal tabs. Pulling a tab out there
also creates a separate bubble in Build. Stack temporarily shows the
terminals side by side. Unstack brings their tabs back.

**Photos and videos.** In a local terminal, click the image-plus button, drop files or
paste a screenshot. The terminal inserts quoted paths into the current prompt.
Review them and press Enter yourself. The command running there determines
which formats it can read. Files already on disk stay in place. A clipboard
image or video without a path is limited to 32 MiB and saved privately until
normal quit. One attachment can include up to 32 files. Attachments are
disabled on remote devices and virtual machines. A manual SSH session in a
local shell still sees Mac paths.

**Stack 3.** Next to New terminal, press Stack 3 to put three terminals
side by side. It uses running sessions on the canvas first, then the side
pane and other sessions in the selected project. It starts fresh shells
only for empty slots. Hover to check the number of new shells and their
folder. Unstack brings the rest of the cards back.

Press ⌘2 to see the same live stack in Terminal. **Workspaces** takes you to
the usual ADE tabs and splits. **Canvas stack** brings the shared panes back.
Closing a shared view keeps the process in its workspace. The project
button on the right returns you to Build.

**Stack.** Press Stack to put terminals side by side on the canvas. Click or
drag sessions from multiple projects into this view. Three fit across one
row. Additional sessions wrap into rows. The headers show the workspace
and project. Other cards stay mounted in the background. Unstack or ⇧Esc
restores the freeform layout and its zoom. Opening the side pane temporarily
shows the freeform canvas beside it. Use Canvas to return, or Stack on canvas
to include any sessions that were only in the pane.

**Computers.** Open ⌘5 or select the MIOSA balance above Usage. Running
shows your active machines. All includes stopped ones. The organization
counts in the monthly panel can include other users. The machine list
excludes other users' MIOSA resources and the backing sandboxes for desktops.
Refresh checks the signed-in CLI profile, plan, inventory and AI usage since
the first of the month in UTC. When the plan reports a credit balance without
a token allowance, the token estimate assumes all remaining credits go to AI
at this month's average input plus output tokens per AI credit. Changes in
model mix, machine spend and other members' usage can change the estimate.

**Power.** Select Stop on the machine row, Live tile or canvas card and
confirm the machine name. All also includes paused sandboxes. Stop keeps
the disk but can close programs and lose unsaved work. Use Pause to keep a
sandbox suspended. Already stopped machines offer Start or Resume.

**Edit a VM.** Choose **Computers > All > Edit** or use the pencil on a VM
in Live, the VMs menu or a canvas card. **Save name** updates its label on
this Mac. You can search by either name and restore the provider name at
any time. Provider identifiers and guest disks stay unchanged. On a stopped
macOS desktop managed by FounderOS, **Edit RAM and CPU** opens the sliders
on the owning Mac or Mini. Check the allocation and apply the change there.

**Auto-stop after 30 min idle.** Computers saves this switch locally for
the selected MIOSA organization and user. Leave FounderOS open. The main
process checks every minute even when another tab is open. Only running
MIOSA desktops with full disk persistence and persistent sandboxes qualify.
Always-on machines, local Macs and other people's machines are excluded.

The countdown restarts on work, an attached console, a missed interval,
a failed check or an app restart. The monitor checks MIOSA jobs, readiness
and machine activity, then rechecks ownership and activity before stopping.
On a sandbox it needs a fresh process list. On a desktop it checks CPU and
uses a fixed, read-only Python probe for X11 input, processes and connections.
The probe cannot wake a stopped machine and returns only a status. A busy
or unfamiliar guest stays on. **Idle unverified** means there is insufficient
evidence to stop. **Stop unconfirmed** means check the machine manually.
You can turn the switch off even when MIOSA is offline.

**Sandboxes and VMs.** In Build or Terminal, open **Devices > Sandboxes**
or **Devices > VMs**. Click a machine to place it on Build, or drag it to a
spot on the canvas from Build. Search by name, provider or status. A check
marks a machine already on the canvas. Click its name in the sidebar to
find it again. Double-click the card to expand. The X removes the card
and disconnects its local console client. It never powers off the machine.

| Provider | What appears | Actions |
| --- | --- | --- |
| MIOSA | Your desktops and sandboxes in the signed-in organization | Start or stop a desktop, preview its screen or open it in the browser. Pause, stop or resume a sandbox and connect its console. |
| Docker | Containers in the current local Unix socket context | Start a stopped container, pause, resume or open a shell. Stop is omitted because it can delete an auto-remove container. |
| Lima and Colima | Existing instances and profiles on this Mac | Start, stop or open a console. |
| This Mac and Mac mini | macOS desktops created in FounderOS | Start, stop, connect a console or resize a stopped guest in Mac VMs. |

**Live view.** Go to **Computers > Live**. To open the grid directly on a
fresh launch, pass `--live-machines` to the desktop executable. Normal
launches open Build. Focus a single machine or use
the arrow to return to the grid. Running MIOSA computers show a fresh
desktop frame about every five seconds. Their internal backing sandboxes
appear only once, under the computer name. Running standalone MIOSA
sandboxes and local Docker containers show process activity. The view
labels old snapshots and missing measurements. It does not expose process
arguments. Only visible tiles request updates. Switching a sandbox
between **Live** and **Console** keeps its attached console connected.

**Mac VMs.** Open **Computers > Mac VMs** or choose **Create or resize a
Mac VM** in the VMs menu in Build or Terminal. Choose **This Mac** or
**Mac mini**. The Mini requires the configured SSH alias for the default
board host, an existing trusted connection and a signed-in desktop. The
web app URL override never changes the VM host.

- These are new macOS desktops on Apple silicon. Lima's
  [macOS guest support](https://lima-vm.io/docs/usage/guests/macos/) is
  experimental. Install Lima on the selected host with the Homebrew
  button if prompted. Creation downloads a compatible Apple restore
  image and prepares a stopped guest with a 64 GiB sparse disk. Allow at
  least 50 GiB of free disk space on the selected Mac. The separate VM RAM
  control starts at 4 GiB. Keep the host and app connected during
  installation. Interrupted installs keep their files in `~/.bos-macs`.
- Set the memory and virtual CPU allocation for each VM. The bar shows
  planned allocations on that host. It counts other active FounderOS
  guests and leaves at least 8 GiB and two CPU cores for the host. Other
  apps and external VMs also use this memory. See **Usage > Machine
  resources** for current utilization. Stopped guests keep their disk and
  settings. Choose **Resize** to change their allocation before starting.
- Add the VM to the canvas and choose **Start**. The graphical window
  opens on the host you chose. **Console** opens a shell in the guest.
  Lima puts the initial password in the guest's `~/password` file. Change
  it after signing in. The guest has no mount of the host's home folder.
  The Mini's screen stays on the Mini. The canvas supplies console and
  power controls for these VMs.

To provision a new MIOSA machine, choose **Create MIOSA VM** or **Create
MIOSA sandbox**, name it, choose a size and confirm. The MIOSA CLI must
already be signed in. Creation skips environment import. Provider compute
and storage charges can apply, including after closing the card or app.
Local tools are discovered on the Mac's login path, independently of the
device selected for Paradev sessions.

Status refreshes every 15 seconds while the picker or machine cards are in
use. A fresh ownership and status check precedes each operation. **Preview**
requests a new frame every five seconds while the card is visible. Use
**Open desktop** for an interactive view. The saved canvas contains a
machine reference and placement only. Screenshots, viewer links, terminal
contents and provider credentials stay out of the saved layout.

**Sessions.** Search by project, workspace, name or agent. Active filters
the list to workspaces with sessions. Use + beside a workspace for a new
Shell, Claude or Codex session there. Click a session to bring it into view
or drag it where you want it. Dragging it again moves its card. The canvas
holds up to 12 cards including machines, chat, the agent map and pages from Apps.

- × removes a view. Reopen it from the sidebar. To stop a process from
  Build, choose the trash button on its row and confirm End.
- A FounderOS shell has one pane ID shared by Terminal and Build. Closing
  its pane or tab in Terminal or quitting FounderOS ends that shell.
- Paradev owns its local and remote sessions. Main verifies the workspace,
  terminal ID and device before attaching or ending one. The client reads the
  current plain text screen on attach and streams new output. Removing the
  last view detaches the client. Quitting FounderOS leaves Paradev running.
  Paradev uses the smallest grid among connected clients. When FounderOS
  loses focus or parks a local pane, its bridge allows a full display of
  rows and columns. Returning to the pane fits it to the visible space.
- The validated layout in `founderos.space.v1` retains positions for Paradev
  sessions that are still available on relaunch. It contains no screen text.

**Terminal navigation.** Pinch or ⌘-scroll over a focused terminal, or use
its A buttons, to change just that terminal's text size. Open the side pane
with ⇧⌘S or the panel button. It holds up to three live terminals. Use
⌘[ and ⌘] to move between them, double-click one to expand it and use
⇧Esc or Canvas to return to the previous layout. In a narrow window the
stack fills the canvas.

**Talk to Claude.** The FounderOS bar and the chat card share a conversation.
Use the terminal count beside the prompt to jump to an open terminal or
attach up to three screen snapshots. Preview each selected screen before
sending. Redaction is best effort. Attachments are sent once and can remain
in Claude's conversation context. Changing folders or starting a new chat
clears pending snapshots. The answer links back to the selected terminals
and shows Claude's own shell activity. Sharing a snapshot gives Claude no
input connection to that terminal.

**Agent map.** Open Agents or add Agent map in Build.
In Orbit, the web behind Conductor shows how the visible agents
share tools, belong to departments and report to each other.
Each tool has one point in the web. Larger points have more connections.
Click a department to open its paths.
The department name appears behind its agents. Wide Board views also show
the names behind each column. Hover an agent to see its name and status.
Select it for tools and recent results. Each agent keeps the same glass
face across views. A green dot marks work in progress. Use the named arrows
to move between teams. In a large department, the arrows next to the page
number cycle through groups of nine agents.
Studio groups agents by team, Relay
lists roles and tools, and Board shows the roster. Escape closes details
first, then returns to the view that opened the department. On Build,
another Escape leaves the expanded card.

Click a project to find its session on Build. An amber prompt means the
session needs input and is excluded from the running count. The idle
count opens the idle list.

The desktop reads `/api/departments`, `/api/agents` and `/api/agents/activity`
from FounderOS every 15 seconds with a visible map and every minute
otherwise. The map samples local Paradev session states every five seconds.
A recent result pulses once. Sustained motion requires a working or running
state. A failed refresh marks stale data and leaves healthy sources visible.
Pause motion and the system's Reduce Motion preference stop animation.

**Memory.** Press ⌘6, choose Memory inside Agents or start with
`--agent-memory`. Company Brain opens to Atlas with all available
workspaces grouped by topic. Sectors are sized by record count.
The Agents sector groups the people, agents, tasks and tools linked
to teams in the company directory, along with unassigned agents.
Open the sector and choose a point to inspect its record and links.

Choose Conductor at the center or Ask above the map. Try “Show me”
followed by a workspace name, “Show connections” on a selected item,
or “Overview”. This local guide reads the current index and follows
its links. It does not send questions or document contents outside
the workspace. Click a result to open its details.

Hover a sector or choose its label to explore it. Click a topic or
use the topic menu to see individual records. The arrows move between
sections. Escape steps back. Overview or Home returns to the whole map.

Drag to pan. Orbit or Shift-drag turns the table and tilts it from
5 to 90 degrees. Scroll to zoom around the pointer. With the map focused,
use the arrow keys to pan, Shift and the arrows to turn, + and - to zoom
and 0 to fit. Reduced motion skips camera travel.

List opens a grid of folders. Follow the breadcrumb to move back up.
Spreadsheets lists tables under the selected folder, including its
subfolders. All items opens a sortable table. Browse returns to folders.
Search names and paths, or filter for isolated records and hubs with
at least ten links. Counts include folder membership.

The overview draws fewer lines for dense graphs. Hover a topic to trace
its connections, then click to pin it. Backlinks lead to topics that
reference it. Outgoing links lead to topics it references. Use Local
graph to explore one to three links away, and Previous topic to retrace
your path. Full graph restores your previous zoom and position. Switching
tabs keeps the selection in Memory.

The index combines the local engine at `127.0.0.1:4200`, the company
directory, `~/FounderOS`, `~/founderos-agent/brain-store`, the configured
FounderOS checkout and the locally mounted FounderOS folder in My Drive.
It reads local branch refs and remote refs already present in Git. It uses
Drive metadata without downloading file contents. Cloud-only notes keep
their place and incoming links. Memory reports when it could not read
their outgoing links. Local Markdown links are parsed from the first
2 MiB of each note. The interface receives
labels, relative paths, dates and relationships. Show in Finder checks
the selected file against the current index. Hidden files, credentials,
ignored code, caches and linked folders are excluded.

The index refreshes every minute while visible and on request. Incomplete
reads show source warnings. Each file tree stops at 15,000 items or 35,000
links. The local engine supplies up to 5,000 topics and 30,000 links across
up to 50 workspaces.

**Chat.** Each message runs `claude -p --output-format stream-json --verbose
--include-partial-messages` in the chosen folder (Repo by default, or Home).
The runner pipes the prompt and selected screen text through stdin. The answer appears token by token: main batches the text deltas
about once per frame and the panel grows the message as they arrive, with a
blinking caret where the next text lands; "Claude is working…" shows
only until the first text or tool line, and each tool call gets one line. A
block's complete text replaces what was streamed, so a CLI that sends no
partial messages still works. Claude's text renders as Markdown
(react-markdown + remark-gfm): headings, lists, tables, quotes, and code
blocks in a box with a COPY button. Raw HTML shows as text, images are never
loaded (alt text or a link instead), and links open in the default browser for
http, https and mailto only. Your own messages stay plain text. The log
follows new text only while you are at the bottom; scroll up and it holds
still and offers a ↓ LATEST button. Follow-ups pass
`--resume <session id>` so the conversation continues; NEW CHAT starts over,
and changing folder starts over too (Claude keeps conversations per folder).
CANCEL stops the run and anything it started (SIGTERM to its process group,
SIGKILL two seconds later). `claude` is whatever your login shell finds
first on its PATH (today that is Paradev's `~/.superset/bin/claude` wrapper,
which runs the real one). If none is found, the panel says so and where it
looked. No permission flags are passed, so tools that need approval are
refused in this headless mode; the panel lists them and points to TERMINAL.

**TERMINAL.** Paradev's workspace screen, built on Paradev's own pane engine
and UI kit, vendored under `src/vendor/paradev/` (MIT; its README lists every
file and the one edit). Three resizable regions: a sidebar of workspaces that
collapses to nothing, the centre, and a side panel that opens from the
toolbar. The centre is Paradev's `<Workspace>`: a tab bar (rename by double-click, close,
drag to reorder, "+" menu), a presets bar (Shell, claude, codex) and split
panes with a header each (title, split, close) and a right-click menu (split,
equalize, move to tab, close). Each workspace has its own tabs and panes;
switching workspace swaps the centre and leaves the other workspace's
terminals running. xterm.js in the page, node-pty in main, one process per
pane. The gear in the presets bar lets you reorder launchers by dragging or
using arrows, hide individual launchers or the bar, show icons only, and
choose **New tab** or **Split right**. The + menu keeps every launcher and
can restore the bar. Preferences apply to local and remote workspaces and
survive relaunch. With Usage or the preset settings open, ⌘W dismisses the
settings and keeps the shell running.

Open **Settings** from the main sidebar, the Terminal toolbar or with ⌘,
from any screen. It starts in the current tab's settings. Search works across
all four areas. Back and Escape return to the workspace and its live panes.

* **Apps** manages the Operator sidebar, using the same choices as its gear.
* **Terminal** keeps the launcher editor and the full searchable Terminal menu.
  **Open in Paradev** opens the page for settings Paradev manages, including
  accounts, billing and keys.
* **Build** includes Plugins, Theme and switches for the dot grid, card
  snapping and the orbiting chat light. The light setting applies to both
  the dock and the expanded prompt. The dock keeps a visible edge with the
  animation turned off.
* **System** has window transparency, appearance, native Usage, hardware,
  hosts, access controls, Connections and Analytics. Search for GPU or RAM to
  open Machine resources directly.

A local preset starts a login shell, or `claude` / `codex`
run plainly inside one (so PATH and aliases are yours, and closing the
agent leaves a shell), in the workspace's folder. Split Right (⌘D) and Split
Down (⇧⌘D), or a pane's split button, add a shell next to the focused pane in
that pane's folder. Click a pane or use ⌘] / ⌘[ to move between panes. Drag
the line between two panes to resize them, double-click it to even them out.
⌘T opens a shell tab; ⌘W closes the focused pane, and the tab with its last
pane. A tab reads "ended" once every pane in it has exited. Copy and paste
(⌘C/⌘V, with the Mac line-editing keys: ⌘←/→, ⌥←/→, ⌘⌫), clickable links and
the shell's own titles work in every pane. Closing a pane or tab hangs up its
process group and SIGKILLs whatever is still running a second later; quitting
the app does the same for every pane. The engine unmounts a pane whenever its
tab is hidden, it is moved or the workspace changes, so each terminal lives
outside React in `terminal-runtime.ts`, keyed by pane id, parked off screen at
its size while nothing shows it: a split, a resize, a move or a switch never
restarts one. Paradev's components (Tailwind v4 over its theme tokens) are
scoped to the `.paradev` root, where `glass.css` points those tokens at the
glass colours (see Look); its drag handling listens inside that root only.
Not built: resizing from the keyboard and saved layouts.

**Sidebar and toolbar.** The sidebar lists what `founderos.workspaces.list()`
answers: a This Mac group with Home and the repo, then one folding section per
project (thumbnail letter, name, count) with its workspaces in the list's
order. A row shows the kind of workspace (house, laptop for a project's main
checkout, branch for a worktree), a green dot while it has terminals running
in this app, its name, and its diff stat against the base branch
(`+530 −315`). Stats are asked for only for rows on show, three at a time,
kept five minutes, and refreshed for the workspace on show when it is picked
and on refresh. A workspace whose folder is missing is dimmed, says so and
cannot be opened; one the list drops stays, marked, while it has panes open.
Above the list are a refresh button, the collapse button and a search field
(workspace, project or branch; Escape clears it). Loading, a failed read and
the git fallback standing in for Paradev are said in words, and the foot names
how much is listed and by whom. The list is read again on refresh and, while
TERMINAL is on show, when the window regains focus and at most every 30 s
while it has it. Right-click a row for Reveal in Finder, Open in Paradev
(Paradev's workspaces only) and Copy Path; a failure shows as a brief notice.
The toolbar names the workspace on show, its branch (the list's, else
`git.summary`) and its folder with home as `~`, and has an Open split button
(Reveal in Finder; the menu adds Open in Paradev and Copy Path) beside the
side panel's toggle. Picking a workspace swaps the centre to its own tabs and
its terminals start in its folder (`cwd: { root }`; the built-ins keep `home`
and `repo`). The workspace on show, the folded projects and the sidebar's
width are remembered in localStorage (`founderos.terminal.sidebar.v1`), every
read and write guarded (whether the sidebar shows is the app's one fact
about the layer, see Main sidebar); a remembered
workspace is waited for at launch, so no shell is opened in Home first. Not
built: creating, deleting, renaming or reordering workspaces, Paradev's
automations, tasks, ports and pinned sections, drag and drop in the sidebar,
and a keyboard shortcut for the collapse button.

**Side panel.** Opened from the toolbar; it remembers its tab, width, scope,
list layout and diff layout in localStorage
(`founderos:terminal:right-panel`), every read and write guarded. *Changes*
shows the branch and what it is compared with, a scope (All changes,
Uncommitted), totals, and one row per changed file: folder dimmed, name, +/−
counts, status mark; a toggle groups rows by folder. It says so when the
folder is not a git repository, when nothing changed, when there is no base
branch, when the list was cut, when lines were not counted, and when a refresh
failed (with Retry). It refreshes when the panel opens, when the workspace or
scope changes, on the refresh button, when the window regains focus and every
10 s while it has it; one request per workspace at a time, and a late answer
for another workspace is dropped. *Files* is the workspace's folder as a tree,
one listing per opened folder, folders first, ignored entries dimmed, links
marked, changed files in their status colour. A click opens a file in the
centre as a preview that the next click reuses; a double click, or a click on
the pane's header or tab, keeps it. A diff pane (`@pierre/diffs`) shows a file
header with counts and a unified or split layout; a file pane is read-only
with line numbers and highlighting, up to 5,000 lines. Binary, too large and
failed reads say so. Both libraries load on first use. Read-only throughout:
no commit, stage, discard or edit. Not built: Paradev's Review tab, file
watching (the tree refreshes on the button), search in the tree, and a single
pane listing every changed file.

**Workspace data layer.** Main identifies devices with Paradev's `hosts list`
and `status`. Remote workspace and terminal calls use an explicit `--host`
and validated IDs. A remote terminal opens only through an attachment to
that device. Only the local list can supply file and Git roots.

`founderos.workspaces.list()` runs the local Paradev command
(`ws list --local --json`, 8 s limit, binary `paradev` or `superset` found on
the login shell PATH or in `~/.superset/bin`), parses it leniently, drops
archived rows and rows without a path, and returns projects sorted by name
with workspaces by latest activity. When the CLI is missing, fails or prints
nothing usable, it falls back to `git worktree list` in the FounderOS repo as
one project, and the result says which source answered and why the other did
not. Home and the repo are always included as built-ins. Main remembers every
root it has handed out; `git.*`, `files.*`, `workspaces.reveal` and a
terminal's `cwd: { root }` refuse any root not in that set, and any path that
is absolute, contains `..`, or resolves through symlinks outside its root. Git
runs through an allowlist of read-only subcommands with hooks and fsmonitor
disabled, `GIT_OPTIONAL_LOCKS=0`, a timeout and an output cap; it never writes
and never runs a hook. File reads never follow a symlink out of the root, and
large or binary content comes back flagged `truncated` or `binary` rather than
as an error. The renderer never passes a URL: "open in Paradev" takes an id
main listed and main builds the link. In a smoke run the layer reads but opens
nothing outside the app. `FOUNDEROS_WORKSPACE_LIVE_PARADEV=1 npx vitest run
tests/live-paradev.test.ts` checks it against the real list (counts only).

**APPS.** The desktop sidebar and editor contain 12 Operate pages.
The minus and plus buttons change the embedded page size in 5% steps from
70% to 130%. Click the percentage to reset to 90%. The app remembers the
chosen size. Skills and Org Chart live in Agents. Company Brain lives in
Memory. Connections and Analytics are under System. Saved page cards still work.

**Local Content OS.** Apps > Content and the Content card open the same local
calendar. To install or refresh its interface, run the following from `workspace/`
with Node 22 and the content pipeline's calendar dependencies installed.

```sh
node scripts/build-content.mjs "/path/to/content-pipeline/sites/content-calendar"
```

The built interface lives in `~/Library/Application Support/FounderOS/content-os`.
It stays outside the desktop package. Reload Content after rebuilding. The first
visit asks for your team calendar password. The desktop keeps the session in its
Apps partition, loads the interface from disk and uses the team's existing API
for data, edits, media and social actions. Edits need a connection. Your
teammates keep using the same website. Changing the local interface never
deploys a website update.

For a private acceptance test, pass a second, empty directory to the build
command and launch the built app with `--smoke=/path/to/that-directory --content-only`.
This uses a disposable profile and a loopback server for simulated calendar edits.

Choose the **gear beside Apps** to open the list of checkboxes to its right.
Uncheck a page to hide it, including its group when empty. The current page
and open cards stay open. The gear remains available when all pages are hidden.
Select a name to edit it. Escape restores the previous name. Clear the field
to use the default. **Reset** restores all checkboxes and original names.
**FounderOS settings** opens the same editor in the full panel.

Desktop choices are stored locally in `founderos:apps:rail`. The standalone web
sidebar has its own **App settings** with checkboxes and **Show all**. The web
browser saves those choices in `os.sidebar.hiddenTabs` and open tabs follow
changes. The 1 to 9 shortcuts follow visible order. Embedded pages in Apps and
Build use the desktop list, including when a page has keyboard focus.
Hidden apps remain searchable.

The chosen page loads in a `<webview>`
on its own persistent session (`persist:founderos`), with back, forward,
reload and open in browser. Main checks every webview before it attaches (only
that session, only FounderOS URLs), strips any preload or Node from it, keeps
it on FounderOS, and opens every other link in the default browser. The rail
follows the page as you click around inside it.

On each navigation or reload, Apps hides the embedded sidebar, drag handle
and theme picker. The desktop stylesheet in `src/renderer/apps/guest-theme.ts`
shares the palette with open Apps and page cards.
`guest-mark.ts` displays the FounderOS mark in the top bar of business
pages. These styles apply only in
the desktop app. The standalone site retains its sidebar, theme and emblem.

**Window.** The app reopens at the size and place it was left (saved to
`window-state.json` in its data folder), unless that display is gone.

## v0 now, next later

In v0:

- the six tabs above, the menu shortcuts, both smoke tests, the packaged app
- FounderOS shells end when their pane or tab closes or the app quits. Paradev sessions survive closing the app.

Next:

- **TERMINAL persistence.** A pty daemon (Paradev's `packages/pty-daemon`
  approach) so sessions survive restarts.
- **Space.** A browser card for any site (it needs its own guarded webview
  session, separate from the FounderOS one), lines between related cards,
  and selecting text in a terminal card
  while zoomed (xterm reads the pointer at 100%, so expand the card first).
- **Chat.** A way to approve tools from the panel.
- **Signing.** `npm run package` builds a working app for this Mac; a signed,
  notarized app for other Macs needs a Developer ID, and the npm dependencies'
  license notices collected. `npm run make` (zip) is wired but untested.

## Licensing

A few files are adapted from FounderOS 2.0's `desktop/` (Apache-2.0: the Forge and Vite
setup, the window options, the packaging hook) and Paradev (MIT: terminal env
handling, session kill, key translations, the xterm runtime approach, the
theme tokens, and the presets bar, menus, sidebar and toolbar modelled on its
own). One directory, `workspace/src/vendor/paradev/`, is Paradev's pane engine
and UI kit copied as is. Each adapted file says so in its header;
`workspace/THIRD_PARTY_NOTICES.md` lists them with their sources and licenses,
along with the npm packages the engine needs, and `workspace/licenses/` holds
the license texts. The side panel's diff and file viewers and its tree are
`@pierre/diffs` and `@pierre/trees` (Apache-2.0), unmodified; their NOTICE
files are in `workspace/licenses/`.

**FounderOS Glass keeps its own terms.** `workspace/src/vendor/founderos-glass/`
holds 27 files of the kit, copied byte for byte from this repository's
`web/src/`. Every one starts with "© 2026 Brody Glanville. All rights
reserved. Proprietary and confidential", and the kit's registry says
`UNLICENSED`; the copies are under the same terms as the files they were
copied from. The FounderOS mark (the app icon and the mark in the main
sidebar, the bar and the FounderOS pages) is likewise a byte copy of the
brand art in `desktop/resources/brand/`, never redrawn. The Space itself is original
code, written for this app. The floating tool strip, layers and alignment
guides take design cues from [Doop](https://github.com/doop-design/doop/tree/63b88f3c8cfa29e9a874e21472d65b8e7a886cdd).
The app bundles no Doop source or assets.
