# Notes for the next spec

Brody's notes from his first real use of FounderOS 2.0, which ran as the Electron app on the local stack with fakes on. Recorded 2026-11-23 over two passes. Each note keeps his intent. Where his wording was ambiguous, "Reading:" gives the interpretation, for him to confirm. These notes are the input for the next spec; the build spec (`SPEC.md` v1.2) is finished.

The things he called important:
- the Brain redesign
- a mobile version
- the BusinessOS desktop, its IDE and availability
- Canopy
- OptimalEngine working
- a security audit at scale
- Studio matching his original
- Content Lab redesigned, keeping its creator graph and breakouts widgets
- importing his GladOS library and assets

## 1. App window and branding (Electron, macOS)

- **Sign-up logo:** the FounderOS logo above Sign in on the sign-up page doesn't load. It shows a blue square.
- **The top bar doesn't drag the window.** It needs to be a drag region; buttons and inputs inside it stay clickable.
- **Traffic lights:**
  - The top bar doesn't line up with the macOS close, minimize and zoom buttons in the top left, which get cut off.
  - Give them more top padding, and put the FounderOS logo below them, not beside them.
- **Logo:** use the proper FounderOS mark, icon only (the white icon asset), never the full wordmark.
- **App icon:**
  - The Dock, menu bar and app switcher show a plain "F".
  - Ship a proper app icon (`.icns`) and favicon from the real asset, for both the Electron app and the web build.
  - The packaged app's icon (Finder, Dock, DMG) uses the same asset.
- **Assets:** pull the best brand and UI assets from his GladOS version (logo icon, app icon, imagery). Don't redraw them.
- **Minimum window size:**
  - Narrowing the window a little, or zooming in, makes widgets overlap and run off screen. He saw it first on the setup page.
  - Set a minimum window width and height that every screen fits.
  - Make every screen hold its layout down to that size, at 100% to 150% zoom.

## 2. Flicker and rendering

- **Flicker:**
  - Moving things around in the Electron app flickers a lot: dragging, resizing the window, moving widgets. The cause isn't known yet, so find it first.
  - Scrolling after sign-in sometimes flickers.
  - Opening Notifications, and some widgets, makes widget outlines flicker and sometimes the whole page.
- **White mode:**
  - Several widgets render wrongly, and some flicker.
  - On Connections, scrolling down cuts shadows off harshly and clips widgets, worse the further down you go.
- **Test requirement:**
  - Click every button and open every popover, sheet, menu and tab, in both dark and white modes. Scroll each page, and resize and drag the window, in the packaged Electron app as well as the browser.
  - Fail on any visible flicker: outline or opacity flashes, layout shift, or a frame repaint across the page.
  - Clipped shadows and clipped widgets on long scrolling pages also fail.

## 3. Home

- **Show the business:** usage graphs (see §4), revenue, and the like.

## 4. Usage graphs

- **The graphs:**
  - The actual Claude Code usage graph, with the dotted usage marks on a grid. He likes the grid.
  - Model usage.
  - MIOSA compute usage.
- **Reading:** these belong on Home and Usage, not Settings. He withdrew his Settings recommendation ("the settings actually do look really nice"), so Settings stays as it is.

## 5. Agents and Chats

- **Agents** is where agents are managed and viewed. **Chats** is where you talk to them, by starting a new chat. Keep that split. He withdrew his first idea of a chat in the middle of Agents with the agent list on the left.
- **Agent avatars:** agents get fun, personified avatars, animated and moving, not a letter ("C"). The owner can choose each agent's avatar.

## 6. Brain: a complete redesign (important)

- **The focal point:** the node tree. It is the most beautifully designed and best animated thing in the whole OS.
- **No clutter:** no panels crowding the screen and no scrolling around a canvas. The graph sits in the centre; scroll down for everything else.
- **Inspiration:** skilltreeos.io's brain graph.
- **Look:** very simple, clean and glassmorphic. The current design is too basic.
- **Layout:** the centralised context in the middle, with the trees around it.
- **OptimalEngine must work** under it: search, files, ingest and ask, live, in the dev stack and in the packaged app.

## 7. Skills

- **Skills is boring.** Show the actual skill tree as skills are added, in the same or a similar design to his GladOS one, but better.

## 8. Blueprint

- **It drifted from his original design.** Keep everything it does now, but make it look like his GladOS Blueprint.

## 9. Studio (match his GladOS Studio)

- **Overall:** Studio reflects what he built in GladOS. Some changes are expected, such as chat.
- **Chat:** the chat window sits in the middle of the screen, exactly as in his private repo. He likes that exact design.
- **Calendar:** keep the new FounderOS calendar. He likes it: cleaner and easier to read than before.
- **Ideas:** store ideas as efficiently as possible. Design the best way to capture, find and reuse them.
- **Footage:** keep it.
- **Queue:**
  - Use his GladOS Queue page's visual design and layout, refined to be very clean.
  - The same goes for each computer's view: what each machine holds and is doing, as in his version.
- **Library (important):**
  - Import his real GladOS library into FounderOS, so it shows his actual work: assets, styles and their versions.
  - It's a read-only import from a copy of `glados-private`'s data and files, so the frozen repo is never touched.

## 10. Content Lab: redesign (2026-11-23 update)

- **Concept:** the general idea of Content Lab stays.
- **The redesign:** the page is redesigned to fit FounderOS's aesthetic. His original didn't match the UI changes that came before it, and this version fixes that.
- **What to keep from his original main page:** only two widgets, the creator graph and the breakouts widget. Everything else on the page is open to redesign.

## 11. Funnel

- **Close to right:** Funnel is almost exactly what he wants.
- **Before setup:** it shows the same layout as his GladOS Funnel, blank, even when nothing is set up yet. No different empty-state layout.

## 12. Demo workspace (new, for filming and client demos)

- **The decision:** a separate demo workspace, switched on from Settings, that looks and behaves exactly like a real one. It never says "demo" anywhere.
  - **Why:** filming and privacy when showing clients. Media made with it says elsewhere that the data is demo data.
  - **The house rule:** this replaces the "honest or absent" rule inside the demo workspace only.
- **Coverage:** it fills every module as if the business were in use: Home, Brain, Compute, Skills, Agents, Chats, Funnel, Content Lab, Studio, Usage and Connections. The data is consistent across modules (the same clients, agents, revenue and videos everywhere).
- **Separation:** real workspaces never contain demo rows, and demo rows never leak into a real workspace.
- **No real side effects:**
  - The demo workspace can't send, post, spend, charge, or call a real connected account.
  - Every action looks real and completes in the UI, but runs against the fakes.
  - Why: data that looks real must never email a real client, post to a real account or start a real computer while filming.

## 13. BusinessOS desktop, IDE and Canopy inside FounderOS (important)

- **Reaching them:** the next version has a way to get to:
  - BusinessOS's own desktop: Roberto's Svelte app at `/window`, today on :5273 and not started by `make fos-dev`, with its windowed apps and Terminal.
  - The IDE.
  - Canopy (`Miosa-osa/canopy`). It was in the original brief but never made it into the spec, so research it first.
- **Availability:** they work wherever FounderOS runs, in the dev stack and the packaged app, with the same sign-in.
- **Terminal:** without Docker, BusinessOS's Terminal is a real shell on the host Mac, running as the user. The spec decides how it is sandboxed (container, VM or MIOSA computer) before it ships to anyone but Brody.

## 14. Security at scale (important)

A full security workstream, not a pass at the end:
- **Audit:** an audit of the whole system covering auth, sessions and CSRF, RLS and tenancy, the worker and machine tokens, the agent tool grants and approvals, the terminal and IDE, the Electron app, secrets, dependencies and the supply chain.
- **Threat model:** what security looks like at scale, with many workspaces, many users and hosted servers. It covers tenant isolation under load, rate limits, abuse, key rotation, audit logs and incident response.
- **Proof:** an outside penetration test before any customer use. Automated checks stay in every gate: tenancy, gitleaks, govulncheck, npm audit.

## 15. Layout parity with GladOS

- **The gap:** the screens use GladOS's design language through the kit, but not its layouts. The build spec recorded features, not layouts.
- **The pass:**
  1. Capture every GladOS screen from a copy of `glados-private`.
  2. Write a layout spec per screen.
  3. Rebuild each screen against its capture, with a screenshot comparison test.
- **Priority:** Brain (§6), Studio (§9), Content Lab (§10), Blueprint (§8), Skills (§7) and the Funnel empty state (§11).
- **Keep:** the new Calendar and Settings stay as they are.

## 16. Mobile version (new)

- **Design for the phone first, not a squeezed desktop.** Every screen gets a phone layout made for one hand, touch and short sessions.
- **What the phone is for.** Reading: these lead, and desktop-only work (Blueprint editing, big tables) can be view-only on a phone:
  - approvals (one tap, with the cost line)
  - chats with agents
  - notifications
  - Home at a glance (revenue, usage, what needs you)
  - Studio review: Watch with notes at the playhead, as GladOS already did on phones (video on top, notes below, input pinned under the video)
  - capturing ideas
  - the calendar
  - Compute status
- **Form.**
  - Recommendation: an installable web app (PWA) on the same React app and kit, with phone layouts, offline-tolerant reads and push notifications.
  - A native app only if push or camera access needs it later.
  - Upstream already has `/api/mobile/v1` routes to check first.
- **Prerequisite:** a phone can't reach a server on Brody's Mac (`127.0.0.1`), so mobile needs the hosting decision (SPEC Q1), or a secure tunnel for personal use.
- **Tests:** every phone layout is checked at 390 px and 430 px wide, in both modes, with the flicker test (§2) and touch targets of at least 44 px.
