# C Canvas and Work

Version 1.1, written 2026-12-10 and revised 2026-12-11 against SPEC §12 (CR40 to CR59) and CONTRACTS v1.1. Part of FounderOS 2.2 (`spec/v3/SPEC.md`, §4 row C). Phases P0 (benchmark harness and live-window prototype), P1 (everything else) and P4 (C's guest resolvers, C-90). Migrations 300 to 309. Decisions D40 to D52, D47 above all; K1, K2 and K3 in `spec/v3/CONTRACTS.md`. Where this file and SPEC or CONTRACTS disagree, they win and this file gets fixed.

Inputs: `research/v3-canvas/README.md` (brief and rulings), `01-miosa-canvas.md` (all), `03-multiplayer-and-canvas.md` §2 and §5.2, `research/v3-miosa/ui/work-app.md`, `spec/v3/SCAFFOLD.md` §1 and §2.

---

## 1. Purpose

**Brody's intent, in his words** (brief, 2026-12-10):
- "The main page which is Work ... should be the same concept as the miosa canvas where it's a massive infinite canvas with the conductor agent at the bottom you can chat with and dispatch agents to go do stuff."
- "The key is to have the desktops accessible like this and smart arranging and snapping windows that are movable and resizable to anywhere you want."
- "On the top bar you can have different views similar to miosa."

**What C delivers:**
1. **A custom canvas engine** in `web/src/canvas/**`: one transformed DOM plane, a camera, window frames, snapping, smart arrange, groups, lock, z-order, undo, and a level of detail (LOD) controller that keeps 30 live windows at 60 fps.
2. **The budgets, measured.** A P0 benchmark fixes how many iframes, GPU terminals, videos and streams may be live at once. The numbers are compiled in and then defended by perf scenarios A and B in every gate.
3. **A frame and a renderer slot for every K2 kind.** C draws every frame. T, A, B, V and P plug their renderers in. C writes the renderers for notes, tables, boards, computers and the three browser tiers, and the widget frame (P renders the Home widget bodies, CR42).
4. **Work at `/work`** (P owns `/` and the landing redirect, CR42): the top bar (views, Simple and Pro, layouts, the Share slot, search or ask, notifications), the left rail, the conductor bar's frame and the Needs you tray's frame.
5. **Persistence of K1 over REST** in single-user mode, through M's `canvassync.Commit` (CR40). M later swaps the transport for its socket. The ops, the validator and the tables stay the same.

What C copies from MIOSA is structure only (D43): canvas, conductor bar, rail, views, Arrange and Fit. Where C goes further: snapping, equal gaps, groups, lock, undo, keyboard control, saved layouts with apply, and 250 windows a space against MIOSA's 10 tiles.

---

## 2. What C owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/canvas/**` (new) | The engine: `camera/`, `plane/`, `frame/`, `snap/`, `arrange/`, `z/`, `lod/`, `history.ts`, `select/`, `keys/`, `sync/` (transport interface and `RestTransport`), `kinds/` (registry, slot contract and C's own renderers), `tokens.css`, test hooks |
| `web/src/modules/work/**` (new) | The Work page: top bar, views, layouts menu, space picker, dock strip, Add window menu, conductor bar frame, Needs you tray frame, empty states, the widget catalog |
| `web/src/app/routes/work.tsx`, `web/src/app/routes/work/**` (new) | `/work`, `/work/$spaceId`. `/` and `FOS_LANDING` belong to P (SPEC CR42) |
| `desktop/src/main/browser-view/**` (new) | The Electron `WebContentsView` host for `browser_local`. Its session and preferences come from S's `desktop/src/main/security/browser-local.ts` (S-E-01) |
| `desktop/backend-go/internal/founderos/canvas/**` (new) | Store for spaces, layouts, viewports, notes and boards; REST routes (which call M's `canvassync.Commit`, CR40, and write no window or group rows themselves); kinds registry copy; free-slot placement (`PlaceNew`); embed check; config; C's guest resolvers (C-90) |
| `desktop/backend-go/internal/database/migrations/300_*.sql` to `309_*.sql` | 300 and 302 to 304 used; 301 reserved (CR40: the journal is M's 310); 305 to 309 reserved |
| `docs/founderos/openapi/canvas.yaml` (new) | The REST paths. M adds its `x-ws-messages` and the comments paths to the same file in P4 |
| `web/tests/e2e/canvas/**`, `web/tests/e2e/work-*.spec.ts`, `web/tests/e2e/layout/work.spec.ts`, `web/tests/e2e/phone/work.spec.ts`, `web/tests/e2e/mocks/canvas.ts`, `web/tests/visual/drag.vis.ts` (new) | Specs and mocks |
| `web/tests/fixtures/canvas/**`, `web/tests/bench/canvas-proto/**` (P0, deleted by C-35) | Fixtures, generator, throwaway prototype |
| `desktop/tests/electron/canvas-*.spec.ts` | Electron specs, window hidden |

**Declared touches outside those folders** (each one small, named so parallel agents can see them):

| File | The change, and nothing else |
|---|---|
| `web/src/app/nav.ts`, `web/src/app/nav.test.ts` | The rail items of §3.11. 2.1 module items move to P's Apps drawer |
| `web/src/app/frame/app-frame.tsx` | Mount the rail and top bar; hide the 2.1 chat dock on Work, where the conductor bar replaces it |
| `web/playwright.config.ts` | The `perf-canvas` project (C-01) |
| `web/tests/visual/routes.ts`, `web/tests/visual/budgets.json` | The `/work` route row and its named stage `[data-canvas-stage]` (C-88). B-68 extends the same row's stage selector with `[data-fos-stage="instrument"]` |
| `web/tests/e2e/mock-api.ts` | Canvas mocks. The 2.1 Home specs move to `/home` under P-18 (CR42), so the mock carries no landing flag |
| `desktop/src/main/ipc/registry.ts`, `desktop/src/preload/desktop.ts` | Register and expose the five `fos:browser-view:*` channels (C-52) |
| `desktop/backend-go/internal/founderos/founderos.go` | Mount the canvas routes. They sit under `/api/v1/fos/`, which the firewall allows by prefix, so no firewall file changes (S §7.2) |
| `desktop/backend-go/internal/founderos/fostest/seed.go` | Tenancy seed rows for the C tables |

**Must not touch:**
- `web/src/components/ui/**` (the kit: requests only, §5), and the glass library repo.
- `web/src/graph/**`, `web/src/instrument/**`, `web/src/creatures/**` (B), `web/src/modules/terminals/**` and `desktop/src/main/terminal/**` (T), `web/src/modules/agents/**` (A; C imports `ThreadView` from `thread-view.tsx` and changes nothing).
- `web/src/modules/home/**`, `web/src/modules/apps/**`, `web/src/app/routes/index.tsx` and `/home` (P, CR42). C draws the widget frame; P's widget bodies plug in through `registerWidget` (§3.9).
- M's `canvassync` package (the one commit path, CR40), room hub, presence, share code and `share.yaml`. C's REST handler calls `canvassync.Commit`; C exposes the `Transport` interface, and M builds on it.
- `desktop/src/main/security/**` and `desktop/backend-go/internal/founderos/firewall/**` (S). C-52 calls S's `browser-local.ts`.
- `spec/v3/CONTRACTS.md` and `contracts/**` (coordinator; proposals in §8).
- Upstream `workspace_desktop_spaces` and `internal/handlers/desktop_*` (D47, `03` risk 6). Not read, not written, not wired.

---

## 3. Design

### 3.1 The page

| Region | What C builds | Behaviour owner |
|---|---|---|
| Top bar (48 px) | Space menu, views (Space, Grid, Focus, Chat; Space shows the window count), Simple/Pro, Layouts, Share slot, search or ask (`Cmd K`), notifications | Share: M. Ask: A |
| Left rail (56 px, 200 px expanded) | Work, Terminals, Brain, Agents, Apps, then Settings pinned at the bottom | Apps drawer: P |
| Canvas stage | The plane, frames, guides, selection, marquee, dock strip (bottom left), zoom pill (top right: −, %, +, Arrange, Fit) | C |
| Conductor bar | Frame, bottom centre, `clamp(480px, 50vw, 760px)` wide; Add window button to its right | Composer, creature, modes: A |
| Needs you tray | A pill left of the bar with a count; a 360 px tray opens upward | Items and actions: A |

The stage reserves a bottom safe area of 96 px. Fit and arrange never place a window under the bar.

### 3.2 Engine

- **Plane.** One world `<div data-canvas-world>` carries `transform: translate3d(x, y, 0) scale(zoom)`. Windows are absolutely positioned children in world units (1 unit = 1 CSS px at zoom 1). Guides, selection, marquee and remote cursors (M) draw in a screen-space overlay so they stay crisp.
- **Camera.** A non-React store (`camera/store.ts`) and one rAF loop. Plain wheel and two-finger scroll pan. `Ctrl` or `Cmd` with the wheel, and pinch (which arrives as `ctrlKey` wheel), zoom about the pointer. Background drag, middle drag and `Space` with drag pan. Zoom is clamped to 0.1 to 2.0 (K1), the camera to ±1,000,000. Button steps: 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2. `will-change: transform` is set only while moving and removed 150 ms after the camera settles, so text re-rasterises crisp.
- **Frames.** A 32 px title bar: kind icon, title (double-click to rename, 200 chars), a runtime badge slot (Local, Cloud), a status slot, then Focus, Minimize, Close and a `···` menu (Lock, Group, Content zoom, Delete window, then any items other workstreams add through `registerWindowMenuItem`, such as M's "Share this window" and A's Acts on grants). The focused window gets the focus ring token. Content zoom is 50% to 200% in 10% steps, stored as `props.content_zoom`.
- **Resize.** Eight handles: edges 6 px, corners 12 px. Min and max come from K2. A renderer may declare an aspect (computer 16:9, video from its media); `Shift` keeps any window's aspect. Dragging a left or top handle moves the origin.
- **Drag and resize write straight to the DOM** (`style.transform`, `width`, `height`) inside rAF. React state and the op are written once, at pointer-up. A gesture is one op batch.
- **Pointer shield.** While any drag, resize, pan or marquee runs, the stage root carries `.is-interacting`, and one CSS rule sets `pointer-events: none` on every iframe and native view. The handle holds pointer capture. An unfocused window's content sits under an inert layer, so the wheel over it pans the canvas and the first click focuses the window. `Esc` gives focus back to the canvas.
- **z-order.** Fractional index keys (`z/fractional.ts`, base-62, compared bytewise, at most 64 chars). Bring to front on pointerdown assigns a key after the current maximum. A key longer than 48 chars triggers one renumbering batch for the space. The DOM order never changes: z maps to `z-index` by rank. Moving a node would reload its iframe and drop focus (`03` §2.3).
- **Space cap.** 250 windows a space, closed ones included, deleted ones not (K1 `limits.max_windows`, CR52). The 251st `win.create` is rejected by `canvassync.Commit` with `code: conflict, reason: space_full`, and the Add menu says "This space holds 250 windows. Close or delete some to add more."

### 3.3 Snapping (pure functions, `snap/*.ts`)

- **Candidates:** the left, right, top and bottom edges and both centres of every other visible, non-minimized window; the viewport edges; the grid (`space.settings.grid`, 8 to 64, default 16).
- **Threshold:** 8 screen px, so `8 / zoom` world units.
- **Priority:** window edges, then centres, then equal gaps, then the grid. Ties go to the nearest; equal distances to the lower id.
- **Equal gaps (second pass):** when the moving window lines up in a row or column with two or more windows, it snaps to the gap they already share, and both gaps show a measured guide.
- **Resize** snaps only the edges being dragged.
- **Holding `Cmd` (Mac) or `Ctrl`** disables snapping for that gesture. `space.settings.snap: false` disables it for the space.
- **Speed:** candidates come from a uniform spatial hash (cell 512 world units) and are capped at the 50 nearest, so one call costs at most 0.05 ms at 200 windows.

### 3.4 Smart arrange (pure, `arrange/*.ts`)

Every arrange is `(windows, target, obstacles) -> rects`, committed as one op batch, so it is one undo step and, later, one multiplayer change. Moves animate 240 ms on `cubic-bezier(.2,.7,.2,1)`; reduced motion and Calm make it an instant cut.
- **Arrange all** (`Shift A`, the zoom pill's Arrange): windows are grouped by purpose, left to right: **talk** (`agent_chat`, `conductor`, `whatsapp`), **build** (terminals, browsers, `computer`), **make** (`video`, `canvas_board`, `notes`), **see** (`table`, `module`, `widget`, `brain`, `agents`, `user_module`). Each group is shelf-packed in its current reading order (y, then x). Eight shelf widths are tried and the one whose bounding box is closest to the viewport's aspect wins. Gap 24 units.
- **Tile selection:** rows and columns chosen to leave the fewest empty cells, then the least aspect error; each window takes its cell's size, clamped to its kind's min and max, and centred.
- **Cascade:** 32-unit steps from the viewport's top left, z in the same order.
- **Rules for all three:** locked windows stay put and are obstacles; minimized and closed windows are skipped; no two results overlap; the same input always gives the same output.
- **Free-slot placement** for one new window (`arrange/place.ts`, mirrored in Go as `canvas.PlaceNew` from the member's stored viewport): the window takes its kind's default size and the first spot, searched outward from the viewport centre in 24-unit rings, that overlaps no visible window and stays out of the bottom safe area. The Add menu, `openWindow` without a point (§3.9), and A's dispatch `win.create` (A §3.6) use it.

### 3.5 Groups, lock, dock, close, delete, undo

- **Groups** (`Cmd G`, `Cmd Shift G`): a labelled outline behind the members. Dragging the label moves every member in one batch. A group has its own z below its members.
- **Lock** (`Cmd Shift L`, or the menu): no move, resize or close by pointer or key. A lock glyph shows in the title bar.
- **Minimize** (`M`): `state: "minimized"`. The window leaves the plane and appears as a chip in the dock strip (bottom left, above the safe area). It is always cold. Clicking the chip restores it to its last rect.
- **Close** (`Delete` or `Backspace`, or ×): `state: "docked"` in K1, which the UI calls **closed**. The renderer unmounts and its session stays as it was: no call ever ends the referenced resource. The space menu's "Closed windows" list reopens it at its last rect.
- **Delete** (the menu's "Delete window", with a confirm): `win.delete`, a soft delete. Space menu, Trash, restores it for 30 days (`win.restore`); a nightly job purges older rows.
- **Undo and redo** (`Cmd Z`, `Cmd Shift Z`): a per-user stack of inverse op batches, at most 100 entries, covering create, move, resize, z, state, group, lock, title and props. An entry whose window someone else deleted is skipped. Camera moves, views and Focus are never undoable, because they're never ops.

### 3.6 Keyboard map

Window keys work when the canvas (not a window's content) has focus.

| Keys | Action |
|---|---|
| `=` / `-` | Zoom in or out a step about the viewport centre |
| `Shift 0` / `Shift 1` / `Shift 2` | Fit all; 100%; zoom to selection (SPEC CR53) |
| `Tab` / `Shift Tab` | Next or previous window in reading order |
| `Enter` / `Esc` | Enter the window's content / leave it, then clear the selection |
| Arrows / `Shift` arrows | Nudge by the grid / by 4 grid steps |
| `Alt` arrows | Resize by the grid from the bottom right |
| `Cmd A`, `Shift` click, `Shift` drag on the background | Select all, add to selection, marquee |
| `Cmd G` / `Cmd Shift G` / `Cmd Shift L` | Group, ungroup, lock |
| `M` / `Delete` / `Cmd Enter` | Minimize, close (session kept), Focus view on the selection |
| `Shift A` / `N` | Arrange all; open the Add window menu |
| `Cmd Z` / `Cmd Shift Z` | Undo, redo |
| `/` / `Cmd K` / `?` | Focus the conductor composer; search or ask; the shortcut sheet |
| `Cmd 1` to `Cmd 6` (desktop app), `Alt 1` to `Alt 6` (browser tab) | Rail items, top to bottom. A browser keeps `Cmd 1` to `Cmd 8` for its tabs |

### 3.7 Level of detail and budgets

One controller, `lod/controller.ts`, pure: `assignLod(windows, camera, viewport, focusedId, budgets) -> Map<id, Level>`.

| Level | When | The renderer must |
|---|---|---|
| hot | focused, or on screen at zoom ≥ 0.6 and inside its budget | run live |
| warm | on screen at zoom 0.3 to 0.6, or over the hot budget | drop WebGL (terminals use the DOM renderer), pause video, keep an iframe mounted with pointer events off |
| cold | off screen, zoom < 0.3, under 64×64 screen px, or minimized | unmount live content and show its `Snapshot` |
| frozen | an iframe past the mount cap | unmount the iframe; show the snapshot card and Reload (page state is lost, and the card says so) |

- **Hysteresis:** hot is left below 0.55 and warm below 0.27. A promotion waits 150 ms after the camera settles; a demotion is immediate.
- **Priority inside a budget:** focused, then selected, then larger on-screen area, then most recently used, then id.
- **Budgets are per `live_cost`** (K2). Starting values, replaced by P0's measurements: `iframe` 6 hot and 12 mounted, `webgl` 8, `video` 2 playing, `stream` 2, native 1.
- **Where they live:** `web/src/canvas/lod/budgets.json`, compiled in. `FOS_CANVAS_BUDGETS` (SPEC §8) overrides them for tests only and reaches the client through `/canvas/config`. An invalid override is ignored and logged once.
- **Snapshots are honest.** Terminals keep their last screen as text, videos their current frame, streams their last frame, and `browser_local` a `capturePage` image. A cross-origin embed can't be pictured, so its snapshot is a card with favicon, title and host, never a fake screenshot.

### 3.8 The P0 benchmark

**Aim:** write SPEC §3.4's budgets down from measurements before the engine exists. A throwaway prototype (`web/tests/bench/canvas-proto/`: plane, camera, frames, LOD toggles, nothing else) runs the fixtures:
- **Scenario A:** 30 windows. 6 cross-site iframes (served from `localhost:5393` against the app's `127.0.0.1:5394`, so each is its own renderer process), 8 xterm.js WebGL terminals streaming 5 KB/s of seeded ANSI, 2 local 1080p30 H.264 videos, 1 fake desktop stream (JPEG over a local WebSocket, about 2 Mbps; `03` §5.6, see CP-C-9), and 13 static chats, notes and widgets.
- **Scenario B:** 200 windows in the same mix, at zoom 0.15.
- **One scripted 20 s interaction,** shared by the prototype and later the engine: pan four ways, pinch 0.3 to 1.5, drag a window across 3 iframes, resize one.

**The sweep** varies hot iframes (2 to 12, step 2), WebGL terminals (4 to 16, step 4), playing videos (1 to 4) and live streams (1 to 3), 3 runs a point. A point passes when every run holds a p95 frame ≤ 20 ms and no long task over 50 ms. The budget is the largest passing value minus one step. The WebGL context cap is measured too (open contexts until one is lost); the terminal budget is at most the cap minus 4, leaving room for Brain and Agents. If the starting values fail, the rows go to `BLOCKERS.md` and the coordinator: live counts may drop, the fps budget may not.

### 3.9 Window kinds: frame and renderer slot

C fetches K2 from `GET /api/v1/fos/canvas/kinds`. Every kind's renderer plugs into one slot:

```ts
// web/src/canvas/kinds/contract.ts
type Level = 'hot' | 'warm' | 'cold' | 'frozen';
type KindRenderer<P> = {
  kind: WindowKind;                                       // K2
  Live: ComponentType<{ win: CanvasWindow<P>; level: 'hot' | 'warm'; active: boolean }>;
  Snapshot: ComponentType<{ win: CanvasWindow<P> }>;      // no timers, at most one fetch
  aspect?: (win: CanvasWindow<P>) => number | null;
  badge?: (win: CanvasWindow<P>) => { label: string; tone: 'neutral' | 'ok' | 'warn' | 'err' } | null;
  capture?: () => Promise<SnapshotData>;                  // called on demotion
  onLevel?: (from: Level, to: Level) => void;             // e.g. T pauses the stream server-side
  create?: (params: unknown) => Promise<{ ref: Ref; props: P; title: string }>;  // for the Add menu
};
registerRenderer(renderer);
```

**The public client API** (`web/src/canvas/index.ts`), the one surface other workstreams call:
- `registerRenderer(renderer)` (above) and `registerWidget(key, Body)`: a widget body that C's `widget` renderer draws inside its frame (P's Home widgets, C's Space activity).
- `openWindow(spec, at?)`, where `spec` is `{kind, ref, props, title}` and `at` a world point (without one, the free-slot rule of §3.4); `findWindow(ref, match?)`; `focusWindow(id)`.
- `beginExternalDrag(payload, pointerEvent)`: a drag from outside the canvas (P's drawer) that opens the window with its top left at the drop point.
- `registerWindowMenuItem(item)`, `registerOverlay(Component)` (screen-space overlay, M's cursors), and the top-bar Share slot (§3.11).
- `getWindowScreenRect(id)` (A's flight director), `onDrag(cb)` (a drag's in-flight rect each frame, for M's drag presence, M-21) and the camera store (`camera/store.ts`, for M's follow).

**Availability before any renderer mounts:**
- `needs_setup`: the frame plus Not configured and a `SetupLink` (`setupHrefFor`).
- `operator_only` outside local operator mode: the frame plus "Runs only in the desktop app on the owner's Mac".
- `reserved` (D52): the frame plus P's reserved body (P-22), which reads "Not available yet".

**What the Add menu offers:** only kinds with a registered renderer, plus the reserved kinds, shown disabled. A window of a kind whose renderer hasn't shipped keeps its frame and says "Not available yet". Nothing pretends.

| Kind | Renderer owner | P1 state | min / default / max (proposed for `kinds.json`) |
|---|---|---|---|
| `agent_chat`, `conductor` | A (C mounts M05 `ThreadView` in P1; A replaces it in P3) | live | 320×360 / 440×600 / 1400×1600 |
| `terminal_local`, `terminal_cloud` | T | "Not available yet" until P2 | 360×200 / 720×440 / 2400×1600 |
| `browser_embed`, `browser_local`, `browser_cloud` | C | live (§3.10) | 400×300 / 1024×720 / 2560×1600 |
| `computer` | C (M06's desktop view) | live or `needs_setup` | 480×270 / 960×540 (16:9) / 2560×1440 |
| `canvas_board` | C | live | 320×240 / 800×600 / 4000×4000 |
| `video` | V (C ships a poster snapshot from the edit's latest Studio version in P1) | snapshot | 360×300 / 640×520 / 4000×3000 (V's CP-V-1) |
| `notes` | C | live | 240×200 / 400×480 / 1200×2000 |
| `table` | C | live, read only | 400×240 / 900×520 / 2400×1600 |
| `module` | P (C mounts the manifest's page) | live | 480×360 / 1100×760 / 2560×1600 |
| `widget` | C draws the frame; P renders the Home widget bodies through `registerWidget` (CR42) | live | 200×120 / per widget / 1200×900 |
| `brain` | B | "Not available yet" until P3 | 480×480 / 800×800 / 2000×2000 |
| `agents` | A, composing B's Instrument frame (B-66, CR44) | "Not available yet" until P3 | 480×480 / 800×800 / 2000×2000 |
| `whatsapp`, `user_module` | P's reserved body (P-22, D52) | reserved | as chat, as module |

**C's own renderers:**
- **`widget`:** the frame, plus the body registered for `props.widget`. `GET /canvas/widgets` serves the catalog: the `widgets` entries of P's K8 manifests (P's 12 Home widgets, P-19, keys like `home.spend`) plus C's own Space activity (key `canvas.activity`), read from the op journal (who changed what, newest first). Each Home widget keeps its 2.1 not-set-up state. No widget is shareable in 2.2 (P §8).
- **`notes`:** a document of blocks (paragraph, heading, to-do, bullet, code). Each block is last-writer-wins in server order, and an edit autosaves after 500 ms. Co-editing is out (SPEC §10).
- **`table`:** a read-only view over a registry of 2.1 list endpoints: Funnel leads, Content Lab ideas, Studio tracker, Usage spend. Rows are virtualised, and a column picker is kept in `props`. There are no writable sources in 2.2, so K2's `edit_cell` grants nothing yet.
- **`canvas_board`:** pen strokes (at most 2,000 points each), sticky notes and text, each item last-writer-wins, at most 2,000 items a board.
- **`computer`:** M06's existing desktop view with an owner token. It is `needs_setup` without MIOSA.

### 3.10 Browser windows: R-C2 resolved

Research item R-C2 (SCAFFOLD §2) asked how a browser window can work when most sites refuse to be framed. The resolution is three tiers.

1. **`browser_embed`, anywhere.** The iframe has `sandbox="allow-scripts allow-forms allow-popups"` (never `allow-same-origin`), `allow=""`, `referrerpolicy="no-referrer"` and `credentialless`; the address bar accepts `http:` and `https:` only. Before loading, `GET /canvas/embed-check?url=` has the Go server send one GET through M07's ingest URL guard (no private, loopback or link-local addresses, at most 3 redirects, 5 s) and read `X-Frame-Options` and CSP `frame-ancestors`. It answers `embeddable: yes | no | unknown`, cached 10 minutes per origin. On `no` the window says "This site can't be shown in an embedded window" and offers the desktop view (operator only) or a cloud browser (needs setup).
2. **`browser_local`, Electron only, operator only, never shareable.** A `WebContentsView` owned by `desktop/src/main/browser-view/` on S's partition `persist:fos-local-browser`, apart from the app's session, with the preferences and request rules from S's `browser-local.ts` (S §6, S-E-01 to S-E-03): sandboxed, context isolation on, no preload, no node integration, `http:` and `https:` only, requests to FounderOS's own origins and ports cancelled, popups in the same view or the system browser. It is native, so it can't scale with the plane: it is live only when its window is focused, the zoom is exactly 1 and nothing is dragging, and then the main process sets its bounds from the frame's screen rect each frame. Otherwise it is hidden and the frame shows a `capturePage` snapshot, at most one every 2 s. One native view is live at a time. IPC: `fos:browser-view:open`, `:bounds`, `:hide`, `:capture`, `:close`.
3. **`browser_cloud`.** Without a MIOSA connection it is `needs_setup` with a Set up link to `/connections#miosa`. With one it is MIOSA's live viewer, its owner token re-minted before the hour runs out. A guest sees it only under CR57: a view-only token that expires within 300 s, and until MIOSA confirms it can mint one, `browser_cloud` and `computer` are omitted from guests. `browser_local` never reaches a guest; `browser_embed` does, except loopback and private URLs (K2).

### 3.11 Views, modes, layouts, top bar, rail, landing

**Views are personal render modes, never ops.** The plane stays mounted through every switch, so no iframe reloads. The view is in the URL as `?view=`.
- **Space:** the freeform canvas.
- **Grid:** every non-minimized, non-closed window placed in an even grid in screen space, by per-window transforms with the camera held at identity. No DOM moves.
- **Focus:** one window fills the stage above the safe area. The others go cold.
- **Chat:** A's conductor thread, full width. The plane is hidden and every window is cold.

**Simple and Pro.** Simple is the Chat view with no rail and no view switcher, for non-technical users. Pro is everything. The choice is stored per device (`localStorage`, read in try and catch); the default is Pro.

**Saved layouts.**
- **Store:** positions only: `{window_id, rect, state, z}` per window, at most 50 layouts a space, names unique per space. They are shared with the space's members.
- **Apply** is one op batch and one undo step. Windows the layout names take its rects. Windows it doesn't name are shelf-packed to the right of its bounding box. Named windows that no longer exist are skipped.
- **The Layouts menu** offers save current, apply, rename and delete.

**The top bar,** left to right: the space menu (switch, new, rename, Closed windows, Trash), the view switcher, Simple and Pro, Layouts; on the right, search or ask (the existing `search-dialog.tsx`, ask handed to A's conductor), notifications (the existing `notifications-inbox.tsx`) and the **Share slot**, which renders nothing until M fills it, because a Share button that doesn't share would be dishonest (SPEC §3.5).

**The rail:** Work (`/work`), Terminals (`/terminals`, T), Brain (`/brain`, B), Agents (`/agents`, A), Apps (opens P's `<AppsDrawer />`; P's pinned modules from `useAppPins()`, at most 6, sit under it), then Settings pinned at the bottom. It collapses to icons. The 2.1 grouped sidebar is removed. Its modules move to Apps (D49). Until T's `/terminals` route lands in P2, the Terminals item is disabled with "Not available yet".

**Landing:** P owns `/`, `/home`, `FOS_LANDING` and the redirect, served by `GET /api/v1/fos/apps/state` (CR42, P-16). `/work` is always Work.

**First visit:** the member's default space is created, named "Work" and empty. The empty state reads "Talk to the conductor, or add a window", with the Add window menu and one button, "Add your Home widgets", which places the widgets P's `defaultHomeWidgets(prefs, role)` returns (P-20, at most 12) with the shelf packing of §3.4.

**Phones:** below 600 px, Work is the Chat view plus a Windows list, and the canvas isn't drawn.

### 3.12 Persistence before M (single user)

- **Writes.** `POST /canvas/{space_id}/ops` takes the K3 op frame without `t` (`{op_id, base_seq, ops[≤100]}`) and answers `200 {op_id, seq}` (ack) or `4xx {error}` (reject). It calls M's `canvassync.Commit` (M-02, CR40), the function M's hub also calls from P4: one transaction validates every op by K3's list, takes `seq = seq + 1` on the space row, applies the rows and writes the journal. `op_id` is unique per space, so a repeat returns the original seq.
- **Reads.** `GET /canvas/{space_id}/state` returns the K3 `welcome` snapshot; `GET /canvas/{space_id}/ops?after=<seq>` returns up to 1,000 journal entries. A second tab hears of new ops through a `canvas` event (`{space_id, seq}`) on the existing workspace SSE stream, then fetches `ops?after`.
- **The client** (`sync/transport.ts`) has one interface: `send(batch) -> Promise<Ack | Reject>`, `onRemote(cb)`, `resume(lastSeq)`. `RestTransport` (P1) applies ops locally first, rolls back on a reject, and queues failures in memory with backoff from 0.5 s doubling to 30 s with full jitter; the top bar shows "Saving", then "Not saved, retrying". M's `SocketTransport` (P4) implements the same interface, and the shared transport contract test proves the swap changes nothing.
- **Viewports.** `PUT /canvas/{space_id}/viewport` (debounced 1 s) and `GET` keep the camera, view and focus window per user. They are never ops.

### 3.13 Accessibility and motion

- **Windows** are `role="group"` with their title as the accessible name. The stage is a labelled region.
- **The live region** announces moves, resizes, arranges and state changes ("Terminal moved to 320, 140").
- **For screen readers,** the space menu's Windows list names every window with its kind, state and LOD level.
- **Focus order** follows reading order. `Enter` and `Esc` move into and out of content.
- **One curve,** `cubic-bezier(.2,.7,.2,1)`. Camera glides take 240 ms, Focus 200 ms. Reduced motion and Calm make every move an instant cut.
- **Chrome is Glass:** frost pre-baked, no `backdrop-filter` anywhere in `web/src/canvas/**` or `web/src/modules/work/**`, every colour a token (canvas tokens aliased in `canvas/tokens.css` until L-C-1 lands).

---

## 4. Items

"perf-canvas" is the Playwright project from C-01. Go tests run in `desktop/backend-go`, in `./internal/founderos/canvas` unless a package is named. Every e2e spec runs headless; Electron specs set `FOS_HIDE_WINDOW=1`.

### 4.1 P0: benchmark and budgets

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-01 | `perf-canvas` project: the `dist-perf` production build with `VITE_FOS_TEST_HOOKS=1`, `vite preview` on port 5394 (`FOS_E2E_CANVAS_PORT`), a second origin on `localhost:5393` for iframe fixtures, headless Google Chrome, 1 worker, W06-01's GPU guard. It fails, never skips, without Chrome | `web/tests/e2e/canvas/perf/guard.canvas.spec.ts`: a hardware GPU renderer, and each fixture iframe is an out-of-process frame (CDP `Target.getTargets`) | P0 |
| C-02 | Seeded fixture generator `web/tests/fixtures/canvas/make-canvas-fixtures.mjs`: `scenario-a.json` (30 windows, §3.8 mix), `scenario-b.json` (200), two 20 s 1080p30 clips | vitest `web/tests/fixtures/canvas/canvas-fixtures.test.ts`: exact counts per kind, two runs byte-identical | P0 |
| C-03 | Load fakes: the terminal ANSI stream (5 KB/s each) and the fake desktop stream (JPEG over a local WebSocket, about 2 Mbps) | vitest `web/tests/bench/stream-fakes.test.ts`: each rate within ±5% over 10 s | P0 |
| C-04 | The shared 20 s interaction script (`web/tests/e2e/canvas/perf/script.ts`) | vitest `web/tests/e2e/canvas/perf/script.test.ts`: fixed step count and duration; the prototype and engine specs import the same module | P0 |
| C-05 | Metrics collector: rAF frame times, long tasks, renderer process count and memory per process (CDP `SystemInfo.getProcessInfo`), WebGL context-loss warnings, iframe `load` counts; writes `test-results/canvas-perf.json` | vitest `web/tests/e2e/canvas/perf/summary.test.ts`: p95 and fps maths against known vectors | P0 |
| C-06 | Throwaway prototype in `web/tests/bench/canvas-proto/`, never imported by `web/src` | vitest `web/tests/bench/proto-isolation.test.ts`: no import edge into or out of `web/src`; no prototype symbol in `web/dist` | P0 |
| C-07 | WebGL context cap measured; terminal budget ≤ cap − 4 | `web/tests/e2e/canvas/perf/webgl-cap.canvas.spec.ts` records the cap in `canvas-perf.json` | P0 |
| C-08 | The budget sweep (§3.8) writes `web/src/canvas/lod/budgets.json` with the machine, Chrome version and date, and a `BUILD-LOG.md` row. The P0 gate: SPEC §3.4 budgets written from measurements | `web/tests/e2e/canvas/perf/budget-sweep.canvas.spec.ts`; vitest `web/src/canvas/lod/budgets.test.ts` validates the file against `budgets.schema.json` | P0 |

### 4.2 P1: engine

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-10 | Camera store and loop (§3.2): pan, zoom about the pointer, clamps, steps, `will-change` only while moving | vitest `web/src/canvas/camera/camera.test.ts`: the world point under the pointer moves < 0.01 px across a zoom; zoom and world clamps. `web/tests/e2e/canvas/camera.spec.ts`: wheel, pinch, background drag; 0 React commits during a 2 s pan (Profiler) | P1 |
| C-11 | Frame chrome: title bar, icon, rename, badge and status slots, buttons, `···` menu, focus ring, content zoom 50% to 200% | `web/tests/e2e/canvas/frame.spec.ts` | P1 |
| C-12 | Eight resize handles, K2 min and max, renderer aspect, `Shift` aspect, origin moves on left and top | vitest `web/src/canvas/frame/resize.test.ts` (8 handles × min, max, aspect); `web/tests/e2e/canvas/resize.spec.ts` | P1 |
| C-13 | Drag and resize write the DOM in rAF; one op batch at pointer-up | `web/tests/e2e/canvas/drag.spec.ts`: 0 React commits during a drag; exactly 1 `ops` request after pointer-up | P1 |
| C-14 | Pointer shield and the inert layer | `web/tests/e2e/canvas/shield.spec.ts`: a drag across 3 cross-site iframes ends within 1 px of the pointer; the wheel over an unfocused embed pans the canvas; once focused, the embed scrolls | P1 |
| C-15 | Fractional z, bring to front, renumbering at 48 chars, z-index by rank | vitest `web/src/canvas/z/fractional.test.ts`: 10,000 random inserts keep order; keys ≤ 64 after renumbering. `web/tests/e2e/canvas/z.spec.ts`: over 50 bring-to-front clicks a MutationObserver sees 0 `childList` moves of `[data-window]`, and iframe `load` counts don't change | P1 |
| C-16 | Snapping (§3.3), guides, `Cmd`/`Ctrl` to disable, space setting | vitest `web/src/canvas/snap/snap.test.ts` (table of edge, centre, grid, viewport and priority cases), `snap-gaps.test.ts`, `snap-perf.test.ts` (1,000 calls at 200 windows ≤ 50 ms total). `web/tests/e2e/canvas/snap.spec.ts` | P1 |
| C-17 | Smart arrange: all by purpose, tile, cascade, and free-slot placement (§3.4) | vitest `web/src/canvas/arrange/arrange.property.test.ts` (random 1 to 200 windows: no overlap with the 24 gap, locked windows unmoved, deterministic), `purpose.test.ts`, `place.test.ts` (the new window overlaps nothing and clears the safe area); `go test -run TestPlaceNewMatchesClient` (Go and TS give the same rect on `web/tests/fixtures/canvas/place-cases.json`). `web/tests/e2e/canvas/arrange.spec.ts`: one request, one undo restores every rect | P1 |
| C-18 | Fit all, zoom to selection, 100%, the zoom pill; Fit clears the conductor bar's safe area | `web/tests/e2e/canvas/camera.spec.ts › fit avoids the conductor bar` | P1 |
| C-19 | Selection: click, `Shift` click, marquee, `Cmd A`, multi-move as one batch | vitest `web/src/canvas/select/marquee.test.ts`; `web/tests/e2e/canvas/select.spec.ts` | P1 |
| C-20 | Groups: create, ungroup, outline and label, move as one batch | `go test ./internal/founderos/canvas -run TestGroupMoveOneBatch`; `web/tests/e2e/canvas/groups.spec.ts` | P1 |
| C-21 | Lock | `web/tests/e2e/canvas/lock.spec.ts`: no move, resize or close by pointer or key; arrange leaves it put | P1 |
| C-22 | Minimize and the dock strip | `web/tests/e2e/canvas/dock.spec.ts`: the chip appears; restore returns the last rect; a minimized window's renderer is cold | P1 |
| C-23 | Close keeps the session; Closed windows; delete, Trash and restore for 30 days; purge | `go test -run 'TestCloseKeepsRef\|TestDeleteRestore\|TestPurgeAfter30Days'`; `web/tests/e2e/canvas/close.spec.ts`: the mock records no session-ending call | P1 |
| C-24 | Undo and redo per user (§3.5) | vitest `web/src/canvas/history.test.ts` (inverse of every op kind; cap 100; skipping deleted windows); `web/tests/e2e/canvas/undo.spec.ts` | P1 |
| C-25 | The keyboard map (§3.6) and the `?` sheet | `web/tests/e2e/canvas/keys.spec.ts`, one test per row | P1 |
| C-26 | Accessibility (§3.13) | `web/tests/e2e/canvas/a11y.spec.ts`: names, order, announcements, the Windows list; axe on `/work` with 0 serious or critical | P1 |
| C-27 | Motion: one curve; reduced motion and Calm cut instantly | `web/tests/e2e/canvas/motion.spec.ts`: with reduced motion emulated, `getAnimations()` on the stage is empty and an arrange lands in one frame | P1 |
| C-28 | Glass rules: no `backdrop-filter`, no raw colour, motion tokens only | vitest `web/src/canvas/tokens.test.ts` scans `web/src/canvas/**` and `web/src/modules/work/**` | P1 |
| C-29 | The 250-window cap and its message | `go test -run TestRESTSpaceCap250` (the 251st `win.create` through the REST path answers `409` with `reason: space_full`); `web/tests/e2e/canvas/cap.spec.ts` | P1 |

### 4.3 P1: LOD and performance

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-30 | `assignLod`: levels, hysteresis, delayed promotion, priority, per-`live_cost` budgets, the mount cap | vitest `web/src/canvas/lod/lod.test.ts` (the §3.7 table), `lod-budget.property.test.ts` (random cameras and windows: never over any budget) | P1 |
| C-31 | Renderer obligations per level, `capture` on demotion, honest snapshots | `web/tests/e2e/canvas/lod.spec.ts` with stub renderers: the recorded transitions match; the embed snapshot is a card | P1 |
| C-32 | Budgets compiled in; the `FOS_CANVAS_BUDGETS` override through `/canvas/config` | `go test -run TestCanvasConfigBudgetsOverride`; vitest `web/src/canvas/lod/budgets-load.test.ts` | P1 |
| C-33 | Scenario A on the engine: 60 fps, p95 ≤ 20 ms, no long task over 50 ms, process count and memory recorded; a regression over 10% fails | `web/tests/e2e/canvas/perf/scenario-a.canvas.spec.ts` (CR27 quiet-machine rule) | P1 |
| C-34 | Scenario B: 200 windows at 0.15, ≥ 55 fps panning, every window cold, no context-loss warning | `web/tests/e2e/canvas/perf/scenario-b.canvas.spec.ts` | P1 |
| C-35 | The sweep re-run on the engine agrees with `budgets.json` within one step; the prototype is deleted | `web/tests/e2e/canvas/perf/budget-sweep.canvas.spec.ts --engine`; `web/tests/bench/proto-isolation.test.ts` asserts that `web/tests/bench/canvas-proto/` is gone | P1 |

### 4.4 P1: kinds and browsers

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-40 | Kinds registry, the slot contract and the public client API (§3.9); the Add window menu (tabs Chats, Terminals, Browser, Widgets, Apps) lists registered kinds and shows reserved ones disabled | vitest `web/src/canvas/kinds/registry.test.ts` (also `openWindow`, `findWindow`, `focusWindow`, `registerWidget`, `registerWindowMenuItem`, `getWindowScreenRect`); `web/tests/e2e/canvas/kinds.spec.ts` opens a window of every K2 kind from the fixture and checks its frame | P1 |
| C-41 | `needs_setup`, `operator_only` and `reserved` states | `web/tests/e2e/canvas/kinds.spec.ts › states`; `web/tests/e2e/canvas/honesty.ts` joins the honesty runner for `/work`; `tests/setup-links.test.ts` covers the canvas | P1 |
| C-42 | Interim renderers: `agent_chat` and `conductor` through `ThreadView`, `module` through P's page, the `video` poster snapshot | `web/tests/e2e/canvas/interim.spec.ts`: a message sent in a chat window streams; a module window renders its page; the video window shows the poster with no `<video>` element | P1 |
| C-43 | `widget`: the frame, `registerWidget`, the catalog `GET /canvas/widgets` (P's manifest widgets plus Space activity), "Add your Home widgets" | `go test -run TestWidgetCatalog` (the catalog equals the `widgets` of every served K8 manifest plus `canvas.activity`); `web/tests/e2e/canvas/widgets.spec.ts`: each widget renders with its 2.1 mock and keeps its layout when not set up | P1 |
| C-44 | `notes`: blocks, last writer wins per block, 500 ms autosave | `go test -run 'TestNotesBlockLWW\|TestNotesBlockCaps'`; `web/tests/e2e/canvas/notes.spec.ts` | P1 |
| C-45 | `table`: read-only source registry, virtualised rows, column picker | `go test -run TestTableSourcesReadOnly`; `web/tests/e2e/canvas/table.spec.ts` (10,000 rows scroll with no long task) | P1 |
| C-46 | `canvas_board`: strokes, sticky notes, text, caps | `go test -run 'TestBoardItemCap\|TestBoardStrokePoints'`; `web/tests/e2e/canvas/board.spec.ts` | P1 |
| C-47 | `computer`: M06's desktop view, or `needs_setup` | `web/tests/e2e/canvas/computer.spec.ts` against the MIOSA fake, both states | P1 |
| C-50 | R-C2 resolved, part 1: `GET /canvas/embed-check` through the ingest URL guard | `go test -run 'TestEmbedCheckXFO\|TestEmbedCheckFrameAncestors\|TestEmbedCheckSSRFGuard\|TestEmbedCheckCache'` | P1 |
| C-51 | `browser_embed`: exact sandbox attributes, `http:` and `https:` only, the blocked fallback | `web/tests/e2e/canvas/browser-embed.spec.ts`: the attribute string is exact; `javascript:` and `data:` are refused; a frame-blocked fixture shows the fallback | P1 |
| C-52 | `browser_local`: the `WebContentsView` host on S's partition and preferences (`browser-local.ts`, S-E-01, which lands in P1 for this item), live only when focused at zoom 1, snapshots otherwise, one live at a time | `desktop/tests/electron/canvas-browser-local.spec.ts`; vitest `desktop/src/main/browser-view/bounds.test.ts` (screen rect from the camera and frame) and `guard.test.ts` (scheme and popup rules) | P1 |
| C-53 | `browser_cloud`: `needs_setup`, or MIOSA's viewer with a re-minted owner token | `web/tests/e2e/canvas/browser-cloud.spec.ts` against the MIOSA fake | P1 |

### 4.5 P1: Work page, views and persistence

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-60 | Views as personal render modes; no reloads across switches | `web/tests/e2e/canvas/views.spec.ts`: Space, Grid, Focus, Chat and back with 0 extra iframe `load` events and 0 `childList` moves | P1 |
| C-61 | Simple and Pro per device | `web/tests/e2e/work-simple.spec.ts` | P1 |
| C-62 | Saved layouts: CRUD, apply as one batch, unnamed windows packed to the right, cap 50 | `go test -run 'TestLayoutsCRUD\|TestLayoutApplyOneBatch\|TestLayoutCap50'`; `web/tests/e2e/canvas/layouts.spec.ts` | P1 |
| C-63 | Top bar (§3.11); the Share slot is empty until M | `web/tests/e2e/layout/work.spec.ts` at 1440×900 and 1280×800; `web/tests/e2e/work-topbar.spec.ts › no share control before M` | P1 |
| C-64 | The rail; P's drawer and pins in it; Terminals disabled until P2; the 2.1 sidebar removed; rail keys | vitest `web/src/app/nav.test.ts` (updated); `web/tests/e2e/work-rail.spec.ts` (`apps opens the drawer`, `pins listed in order`, `terminals disabled before T`) | P1 |
| C-65 | `/work` is always Work. Under SPEC CR42, `/` and `FOS_LANDING` are P-16's, and this item tests only `/work` | `web/tests/e2e/work-landing.spec.ts › /work renders Work` | P1 |
| C-66 | Conductor bar frame, safe area, `/` to focus, the Add window button | `web/tests/e2e/canvas/conductor-frame.spec.ts` | P1 |
| C-67 | Needs you tray frame: pill, count, empty state "Nothing needs you", A's item slot | `web/tests/e2e/canvas/needs-you.spec.ts` with a stub provider | P1 |
| C-68 | First visit and empty states | `web/tests/e2e/work-empty.spec.ts`: the default space is created once; the empty state shows; "Add your Home widgets" places exactly the widgets `defaultHomeWidgets` returns for the fixture member, in its order, with no overlap | P1 |
| C-69 | Phones: the Chat view and a Windows list below 600 px | `web/tests/e2e/phone/work.spec.ts` | P1 |
| C-70 | Spaces: list, create, rename, delete (owner and admin), last opened remembered | `go test -run 'TestSpacesCRUD\|TestSpaceDeleteRole\|TestDefaultSpacePerMember'`; `web/tests/e2e/canvas/spaces.spec.ts` | P1 |
| C-80 | Migrations 300, 302, 303 and 304 (301 reserved, CR40), RLS forced, the immutability trigger, tenancy seed | `go test -run 'TestCanvasMigrations\|TestWindowImmutableColumns'`; the tenancy suite covers every C table | P1 |
| C-81 | **The commit itself moved to M-02 to M-06 (SPEC CR40).** C's REST handler calls `canvassync.Commit` and writes no window or group rows itself; its answers have K3's shapes. M's tests cover the validation; socket parity is checked by C-82's transport contract test once M's `SocketTransport` lands in P4 | `go test -run 'TestRESTOpsCallsCommit\|TestRESTOpsAckShape\|TestRESTOpsRejectShape\|TestRESTOpsDuplicateOpID'`; M-06's `TestNoDirectWindowWrites` | P1 |
| C-82 | REST transport, `canvas` SSE topic, retry queue, Saving indicator, the transport contract | vitest `web/src/canvas/sync/transport-contract.test.ts` runs one suite against `RestTransport` and a mock socket; `go test -run 'TestOpsAfterSeq\|TestCanvasTopicEvent'` | P1 |
| C-83 | Viewports per user | `go test -run TestViewportPersonal` (A's viewport never reaches B); `web/tests/e2e/canvas/viewport.spec.ts` (reload restores the camera and view) | P1 |
| C-84 | Window state survives a restart | `go test -run TestStateSurvivesRestart`; `desktop/tests/electron/canvas-restart.spec.ts`: identical rects, z and states after quit and relaunch | P1 |
| C-85 | `kinds.json` copy in Go stays in sync; conformance K1 and K2 pass | `go test -run TestKindsInSync`; the gate runs `npx fos-conformance --base <url> --member <token> --profile contracts/conformance/profiles/founderos.json` (K0) against a fresh local server, and its K1 and K2 groups pass in `conformance-report.json` | P1 |
| C-86 | `canvas.yaml` bundled and generated with no drift | `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff | P1 |
| C-87 | Route firewall and tenancy: ids from another workspace answer `not_found` | `go test -run TestCanvasTenancy` (extends the tenancy suite over every `/canvas/**` route) | P1 |
| C-88 | Flicker harness: `/work` with the canvas fixture; named stage `[data-canvas-stage]` (2.1 CR12); `web/tests/visual/drag.vis.ts` covers a window drag over an iframe | `web/tests/visual/compositor.vis.ts` and `web/tests/visual/drag.vis.ts` on `/work` in both modes, in the browser and the packaged app: no idle frames outside the stage, no flicker while dragging or switching views | P1 |

### 4.6 P4: guest resolvers

| ID | Item | Proof: named test or artifact | Phase |
|---|---|---|---|
| C-90 | C's guest resolvers, registered with M's `share.RegisterGuestResolver` (M §5.4): content per K5.5 for `browser_embed` (the URL only), `notes` and `canvas_board` (the document), `table` (the rows), and `computer` and `browser_cloud` (a view-only MIOSA token expiring within 300 s, CR57; until MIOSA confirms it can mint one, these kinds are omitted from guests and their resolvers answer `not_found`). Actions per K2 and K5.5: `navigate` (http and https only), `edit_block`, `draw`, `comment`; `edit_cell` grants nothing (no writable table source in 2.2). Interact tokens are never minted for a guest | `go test -run 'TestGuestResolverEmbedURLOnly\|TestGuestResolverNotesBoardTable\|TestGuestResolverActionsByKind\|TestGuestResolverMiosaViewOnlyShort\|TestGuestResolverMiosaOmittedUntilConfirmed'`; S-SH-15 and S-SH-21 attack them | P4 |

---

## 5. UI regions and kit items

| Region | Kit items |
|---|---|
| Top bar | `toggle-group` (views, Simple and Pro), `dropdown-menu` (space, layouts), `badge`, `kbd`, `button`, `tooltip` |
| Rail | `sidebar` (collapsed icon rail), `tooltip` |
| Zoom pill, dock strip | `button-group`, `button`, `chip` |
| Add window menu | `popover`, `tabs`, `command`, `item` |
| Needs you tray | `popover`, `badge`, `empty` |
| Dialogs and sheets | `dialog` (delete), `alert-dialog`, `sheet` (shortcuts, Trash), `toast` |
| Renderers | `data-table` (table), `textarea` and `checkbox` (notes), `empty` and `error-line` (states) |

Window chrome, guides, selection and the plane are FounderOS code (SPEC run rule 5) and draw only with kit tokens.

**Library requests** (in `BLOCKERS.md` until they land):
- **L-C-1** Canvas tokens: `--canvas-ground`, `--canvas-dot`, `--canvas-guide`, `--canvas-selection`, `--window-chrome`, `--window-chrome-focused`, `--window-shadow`, `--window-shadow-focused`, both modes. Until then, aliases of existing kit tokens in `web/src/canvas/tokens.css`.
- **L-C-2** `toggle-group` items with a count badge, for "Space 12". Until then a `badge` sits beside the item.
- **L-C-3** `sidebar` icon-rail mode with a bottom-pinned group and an item that opens a drawer, if the kit lacks them. Until then the rail composes `button` and `tooltip`.
- **L-C-4** `chip` with a close action and a leading kind icon, for the dock strip. Until then `button` and `badge`.

---

## 6. Data and migrations

Every table has RLS forced through `fos_apply_tenancy`, `workspace_id` first in every key and index, and a tenancy seed row. The RESTRICTIVE `TO fos_share` policies are M and S's: M's migration 315 (P4) puts them on the canvas tables and on the content tables C's resolvers read (`fos_canvas_notes`, `fos_canvas_note_blocks`, `fos_canvas_boards`, `fos_canvas_board_items`), because the `fos_share` role doesn't exist before P4.

**300 `300_fos_canvas_core.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_canvas_spaces` | `id uuid pk`, `workspace_id`, `name text` (1 to 120), `owner_user_id text`, `is_default bool`, `seq bigint not null default 0`, `settings jsonb` (grid 8 to 64, snap, background), `created_at`, `updated_at`, `deleted_at`. Unique `(workspace_id, owner_user_id) where is_default` |
| `fos_canvas_windows` | `id uuid pk` (client v7), `workspace_id`, `space_id` → spaces cascade, `kind text` check in the K2 list, `shareable bool not null` (set from K2 or the K8 manifest at insert), `ref_type text`, `ref_id text`, `x y w h double precision` each `between -1e6 and 1e6` (which also rejects NaN and infinities), `z text collate "C"` (1 to 64), `state` in (`normal`, `minimized`, `docked`), `group_id` → groups set null, `title` (≤ 200), `locked bool`, `props jsonb` with `pg_column_size(props) <= 8192`, `version bigint`, `created_by_kind`, `created_by_id` (K1 `created_by`, an ActorRef), `origin jsonb null` (K1 `origin`, `{dispatch_id, agent_id}`, set on a system-actor create, CP-A6), `updated_by_kind`, `updated_by_id`, `updated_at`, `deleted_at`. Index `(workspace_id, space_id) where deleted_at is null` |
| `fos_canvas_groups` | `id`, `workspace_id`, `space_id`, `name` (≤ 80), `z text collate "C"`, `version`, `deleted_at` |

The trigger `fos_canvas_windows_immutable` rejects any update to `kind`, `ref_type`, `ref_id`, `shareable`, `space_id`, `workspace_id`, `created_by_kind`, `created_by_id` or `origin`. `shareable` stores the kind's (or the manifest page's) value; the loopback rule for `browser_embed` (K2) depends on the current URL, so the projection applies it at read time.

**301:** reserved. The `fos_canvas_ops` journal is M's migration 310 (SPEC CR40), which lands in P1 before C's REST save.

| Migration | Tables |
|---|---|
| 302 `302_fos_canvas_layouts_viewports.sql` | `fos_canvas_layouts(id, workspace_id, space_id, name 1 to 80, windows jsonb ≤ 250 entries, created_by, created_at, updated_at)`, unique `(space_id, lower(name))`. `fos_canvas_viewports(workspace_id, space_id, user_id, x, y, zoom check 0.1 to 2.0, view in (space, grid, focus, chat), focus_window_id null, updated_at)`, pk `(workspace_id, space_id, user_id)` |
| 303 `303_fos_canvas_notes.sql` | `fos_canvas_notes(id, workspace_id, title, created_at)`. `fos_canvas_note_blocks(id, workspace_id, doc_id cascade, ord text collate "C", kind in (p, h1, h2, todo, bullet, code), text ≤ 8,000, checked, version, updated_by, updated_at, deleted_at)`; at most 2,000 blocks a document (service check) |
| 304 `304_fos_canvas_boards.sql` | `fos_canvas_boards(id, workspace_id, title)`. `fos_canvas_board_items(id, workspace_id, board_id cascade, kind in (stroke, sticky, text), data jsonb ≤ 16 KB, z text collate "C", version, updated_by, deleted_at)` |

**305 to 309:** reserved for C fixes.

**Not stored:** snapshots (memory only), the view and the Simple/Pro choice (per device), presence (M). `props` holds small settings only; content lives in its own tables, reached through `ref` by the server.

**Env:** `FOS_CANVAS_BUDGETS` (SPEC §8), plus `FOS_E2E_CANVAS_PORT` (tests only). Both go into `.env.example` and `SETUP.md` in the item that reads them. `FOS_LANDING` is P's (CR42).

---

## 7. Contract

**K sections:**
- C implements K1 and K2 in full.
- C implements K3's REST endpoints (CP-C-1) on M's `canvassync.Commit`, which holds K3's op semantics (CR40) and which both transports use.
- C reads K8 (P's manifest) for `module` windows and for the widget catalog.
- A K7 dispatch's `win.create` is A's call to `canvassync.Commit` as the system actor (CR40). C supplies the placement (`canvas.PlaceNew`, §3.4).
- C implements K5.5's content and actions for its own kinds (C-90).

**`docs/founderos/openapi/canvas.yaml`** (paths under `/api/v1/fos`; member session; tenancy by workspace):

```yaml
/canvas/config:                 get: {200: {budgets: Budgets, max_windows: 250}}   # the landing is P's GET /apps/state (CR42)
/canvas/kinds:                  get: {200: KindsRegistry}                  # K2, the kinds.json copy
/canvas/widgets:                get: {200: {widgets: [{key, label, default: {w,h}, needs: [string]}]}}
/canvas/spaces:                 get: {200: {spaces: [Space]}}
                                post: {x-action-class: write, body: {name}, 201: Space}
/canvas/spaces/default:         get: {200: Space}                          # creates the member's default once
/canvas/{space_id}:             patch: {x-action-class: write, body: {name?, settings?}, 200: Space}   # a space.set op through canvassync.Commit
                                delete: {x-action-class: write, x-min-role: admin, 204}
/canvas/{space_id}/state:       get: {200: {seq, windows: [Window], groups: [Group]}}
/canvas/{space_id}/ops:         post: {x-action-class: write, body: {op_id, base_seq, ops: [Op]},
                                       200: {op_id, seq}, 400: invalid, 409: conflict}
                                get:  {query: {after: int64, limit: <=1000}, 200: {ops: [{seq, op_id, actor, ops}]}, 410: gone}
/canvas/{space_id}/trash:       get: {200: {windows: [Window]}}            # deleted within 30 days
/canvas/{space_id}/layouts:     get, post: {x-action-class: write, body: {name, windows?}}
/canvas/{space_id}/layouts/{id}: patch, delete
/canvas/{space_id}/layouts/{id}/apply: post: {x-action-class: write, 200: {op_id, seq}}
/canvas/{space_id}/viewport:    get: {200: Viewport}, put: {body: Viewport, 204}
/canvas/embed-check:            get: {query: {url}, 200: {embeddable: yes|no|unknown, reason?}}
/canvas/notes/{id}:             get: {200: {doc, blocks: [Block]}}
/canvas/notes/{id}/blocks/{block_id}: put, delete      # last writer wins
/canvas/boards/{id}/items:      get, post; /canvas/boards/{id}/items/{item_id}: put, delete
/canvas/tables/sources:         get: {200: {sources: [{key, label, columns}]}}
```

**Events:** `x-sse-events` gains `canvas: {space_id, seq}` on the workspace stream. M adds `x-ws-messages` in P4.

---

## 8. Contract proposals (outcomes)

- **CP-C-1** K3: a **REST op endpoint** with frame semantics: `POST /canvas/{space_id}/ops` (ack or reject) and `GET /canvas/{space_id}/ops?after=`. **Accepted, merged in CONTRACTS v1.1 K3.**
- **CP-C-2** K1 Space: read-only `limits: {max_windows: 250}` and `default: bool` (one default per member); a create over the cap is rejected with `conflict`. **Accepted in part, merged in CONTRACTS v1.1 K1:** `limits` and `code: conflict, reason: space_full`. `default: bool` is in K1 (CR73), and `GET /canvas/spaces/default` stays as a convenience route.
- **CP-C-3** K2: optional `aspect: number | null` and `purpose: "talk"|"build"|"make"|"see"`. **Accepted, merged in CONTRACTS v1.1 K2.**
- **CP-C-4** K2 `live_cost`: the enum value `"native"` for `browser_local`. **Accepted, merged in CONTRACTS v1.1 K2.**
- **CP-C-5** K1 Layout: `created_by`, `updated_at` and the apply rule. **Accepted, merged in CONTRACTS v1.1 K1.**
- **CP-C-6** K1: a common props base, `{content_zoom?: 0.5..2}`, that every kind's props schema extends. **Accepted, merged in CONTRACTS v1.1 K1.** C's own props schemas, which K2 leaves to the owning workstream:
  - `widget {widget, settings}`
  - `browser_embed {url, history?}` and `browser_local {url}`
  - `notes {}`
  - `table {source, columns}`
  - `canvas_board {}`
  - `computer {}`
- **CP-C-7** K1: the viewport routes (`GET` and `PUT /canvas/{space_id}/viewport`) in the contract. **Accepted, merged in CONTRACTS v1.1 K1.**
- **CP-C-8** K1 naming: `state: "docked"` means closed; the UI's dock strip holds `minimized` windows. **Accepted, merged in CONTRACTS v1.1 K1.**
- **CP-C-9** SPEC §3.4 scenario A: name the one fake desktop stream. **Accepted, merged in SPEC §3.4.**

---

## 9. Risks

1. **Budgets on a weaker machine.** The P0 numbers come from Brody's Mac. Mitigation: `FOS_CANVAS_BUDGETS` for tests, LOD priority that always keeps the focused window live, and the rule that live counts drop before fps does.
2. **Embeds that look broken.** Most sites refuse framing. The embed check answers before loading, and the fallback names the two tiers that work.
3. **Native view drift.** A `WebContentsView` can't follow a moving plane. It is live only when focused at zoom 1 and still, and hidden otherwise, so there is never a frame where it sits in the wrong place.
4. **The 2.1 chat dock and the conductor bar** would both sit at the bottom. The dock is hidden on Work (declared touch on `app-frame.tsx`).
5. **Landing change breaks 2.1 specs.** Under CR42 the 2.1 Home specs visit `/home` (P-18), P-16 covers both `FOS_LANDING` values, and `work-landing.spec.ts` covers `/work`.

---

## 10. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q-C-1 | The scaffold proposes 20 windows a space (§0) and 20 live windows (§2); SPEC §3.4 tests 200 | **250 windows a space; live windows limited by the measured LOD budgets, not a count.** Settled by CR52 |
| Q-C-2 | Is the default space per member or per workspace? | Per member ("Work"), visible to every member of the workspace |
| Q-C-3 | Applying a layout to a space with windows it doesn't name | Pack them to the right of the layout; never close or move them under it |
| Q-C-4 | Are layouts personal or shared? | Shared with the space's members; never shown to guests |
| Q-C-5 | Custom widgets built by the conductor (MIOSA's "Build custom widget") | Not in 2.2. They need sandboxed code, the same research as user modules (P, D52) |
| Q-C-6 | Writable table sources | None in 2.2; read only |
| Q-C-7 | How much of a whiteboard is `canvas_board`? | Strokes, sticky notes and text; no shape library, no connectors |
| Q-C-8 | `browser_local` cookies: import the owner's desktop browser sign-ins? | No. Its own persistent partition; signing in happens inside it |
| Q-C-9 | Phones | The Chat view and a Windows list; no canvas below 600 px |
| Q-C-10 | The key that disables snapping | `Cmd` on a Mac, `Ctrl` elsewhere, held during the gesture |
| Q-C-11 | Does `Delete` close or delete? | Close, which keeps the session and can be undone. Deleting is only in the menu, with a confirm |
