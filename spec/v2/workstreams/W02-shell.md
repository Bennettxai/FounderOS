# W02 App shell and Electron

Version 1.0, written 2026-11-23. Phases P0 (shell basics, icons, `make fos-app` phase 1) and P1 (minimum size and the six layout fixes, zoom, window background, D9 packaged sign-in, a refreshed packaged build). Binding: `spec/v2/SPEC.md` §0 (run rules 4, 5, 8 and 10 above all), D9, D29, §3.4, §5, §7, §12 CR2 and CR9. Where this file and the master disagree, the master wins and this file gets fixed.

Inputs: `spec/NEXT-SPEC-NOTES.md` §1, `research/v2/05-visual-defects.md` §1.3, §3 and §4, `research/v2/04-desktop-mobile-hosting.md` §3.3 and §3.4. Aligned with `W01-security.md` (SEC-05, same Electron files), `W15-hosting.md` (W15-04, W15-08) and `W14-mobile.md` (icons, phone layout below 600 px).

Paths are from the repo root. Line numbers are from `8b08ac6`.

---

## 1. Purpose and intent

The window becomes a proper Mac app window: it drags by its top bar, the traffic lights sit clear of everything and line up with the top bar, the real FounderOS mark is in the sidebar and on sign-in, the Dock, Finder and DMG show the real app icon, and the browser tab shows the real favicon. Every screen holds its layout down to a minimum window size at 100% to 150% zoom. The packaged app signs in and stays signed in, because it loads the web app from the server it talks to (D9). Brody gets one command, `make fos-app`, that runs the real app on a production build.

**In Brody's words** (`spec/NEXT-SPEC-NOTES.md` §1, as recorded):
- "The FounderOS logo above Sign in on the sign-up page doesn't load. It shows a blue square."
- "The top bar doesn't drag the window. It needs to be a drag region; buttons and inputs inside it stay clickable."
- "The top bar doesn't line up with the macOS close, minimize and zoom buttons in the top left, which get cut off. Give them more top padding, and put the FounderOS logo below them, not beside them."
- "Use the proper FounderOS mark, icon only (the white icon asset), never the full wordmark."
- "The Dock, menu bar and app switcher show a plain 'F'. Ship a proper app icon (`.icns`) and favicon from the real asset, for both the Electron app and the web build. The packaged app's icon (Finder, Dock, DMG) uses the same asset."
- "Pull the best brand and UI assets from his GladOS version. Don't redraw them."
- "Narrowing the window a little, or zooming in, makes widgets overlap and run off screen. Set a minimum window width and height that every screen fits. Make every screen hold its layout down to that size, at 100% to 150% zoom."

**What is fact and what is inferred.** The geometry, the six layout failures and the colours are measured (research 05 §3, §4.1). That the traffic lights look cut off because `y: 5` puts them in the window's rounded corner is inferred (research 05 §4.1); W03-31 checks it on the Mac.

---

## 2. What it owns, and what it must not touch

**Owns** (creates or edits):

| Path | What |
|---|---|
| `desktop/resources/brand/**` (new) | The copied source assets and `sources.json` (provenance and sha256) |
| `desktop/resources/icons/**`, `desktop/resources/dmg-background.png`, `dmg-background@2x.png` | Generated outputs of the icon script |
| `desktop/scripts/generate-icons.js` | Rewritten: composites the real asset, deterministic |
| `desktop/tests/brand-sources.test.ts`, `desktop/tests/icons.test.ts` (new) | Asset and icon proofs |
| `desktop/src/main/window-chrome.ts`, `zoom.ts`, `window-background.ts`, `ipc/shell.ts` and their `*.test.ts` (new, FounderOS-added) | Traffic-light maths, zoom steps, background colour store, the shell's IPC handlers |
| `desktop/src/main/window.ts`, `desktop/src/main/index.ts`, `desktop/src/preload/index.ts` (upstream, shared with W01) | Only the changes in §3 |
| `desktop/src/main/web-target.ts` (FounderOS-added, shared with W15) | D9 loading (W02-19) |
| `desktop/src/main/backend/sidecar.ts` (FounderOS-added) | `FOS_WEB_DIR` for the packaged app's own server (W02-19) |
| `desktop/tests/electron/{shell,zoom,window-background}.spec.ts`, `desktop/tests/electron/packaged/{signin,d9,icon}.spec.ts`, `desktop/tests/electron/packaged/server.ts` (new) | Electron proofs |
| `web/public/**` (new) | Favicons, the apple-touch icon, the PWA icon set (W14 consumes them), `brand/founderos-mark.png`, `brand/founderos-mark-dark.png` |
| `web/index.html` | Icon links; one line in the pre-paint script (`data-shell`) |
| `web/src/styles/shell.css` (new) | Shell rules only: drag regions, the traffic-light inset, which mark shows on which ground. No colours, no component rules |
| `web/src/app/shell/**` (new) | `brand-mark.tsx`, `window-background.ts`, `dock-frame.tsx` |
| `web/src/app/frame/app-frame.tsx` | Brand mark, breadcrumb fix (W02-14), mounting the window-background hook |
| `web/src/app/routes/login.tsx`, `web/src/modules/settings/join.tsx` | Brand mark |
| `web/src/app/routes/connect.tsx` (new in P1) | The "can't reach your server" page (W02-19). W15-08 adds the address form in P8 |
| `web/tests/e2e/shell/**` (new) | `brand-mark`, `favicon`, `drag-region`, `traffic-lights`, `min-size` specs |
| `Makefile` (upstream) | `fos-app`, `fos-app-packaged` |
| `scripts/fos/dev.sh` | `start_web`, `start_electron_fos`'s URL, `fos_status`. W06 owns the engine functions |
| `scripts/fos/dev-verify`, `scripts/fos/dev-sh.test.sh` (new here, W06 adds its own cases) | The web mode line and its tests |

**Declared touches outside those folders** (small, named so parallel agents can see them):

| File | The change, and nothing else | Phase |
|---|---|---|
| `web/src/app/routes/register.tsx` (shared with W01) | The brand mark above the page header. W01 adds the invite field and MFA step | P0 |
| `web/src/modules/agents/dock.tsx` (W05's from P5) | The chat dock renders kit `Dock` with `position="static"` inside `dock-frame.tsx` (W02-10) | P1 |
| `web/src/modules/settings/frame.tsx` | The `className` interim on `SettingsBlock` for scrolling tabs (W02-12). W03-05 changes the same file first (its keyed child), then this lands | P1 |
| `web/src/modules/lab/frame.tsx` (W10's from P4) | Toolbar wraps, secondary actions to a More menu (W02-13) | P1 |
| `web/src/modules/funnel/frame.tsx` (W11's from P4) | Period control and comparison select wrap (W02-13) | P1 |
| `web/src/modules/brain/layout.tsx` (W06's from P2) | Tabs and upload strip hold at 683 CSS px (W02-12, W02-13). W06-38 deletes the tabs in P2 | P1 |
| `web/src/main.tsx` | One import line for `shell.css`, after `fos.css` | P0 |

**Must not touch:**
- The glass library repo, and every kit file in this repo: `web/src/components/ui/**`, any file in `web/src/components/` or `web/src/hooks/` that carries the library's copyright line (`app-shell.tsx`, `login.tsx`, `settings.tsx`, `connections.tsx`, `notifications.tsx`, `use-scrim-lock.ts`), `web/src/styles/glass-base.css`, `glass-motion.css`. Kit changes are library requests (§6).
- `~/projects/glados` (frozen) and the Desktop brand folder (read and copy only).
- W01's parts of the shared Electron files (web preferences, CSP, permissions, sender checks, deep links, fuses, signing), `desktop/forge.config.ts` (W01 adds fuses; the icon paths there already point at the files W02 regenerates), `desktop/src/main/app-protocol.ts`.
- The flicker harness (W03), the layout harness (W16), any module's screens beyond the declared touches.

---

## 3. Alignment with W01-SEC-05

SEC-05 and W02 change the same three upstream files. W02 never re-specifies a SEC-05 control; it builds on them. Order inside P0: **SEC-05a, 05b and 05e land first**, then W02's P0 items rebase on them, so every handler W02 adds is born wrapped in `assertTrustedSender`.

| File | W02 change | SEC-05 change in the same file | Order |
|---|---|---|---|
| `desktop/src/main/window.ts` | `trafficLightPosition` and `setWindowButtonPosition` on zoom (W02-08, W02-17); `minWidth`/`minHeight` (W02-16); `backgroundColor` from the stored value (W02-18); D9 start URL and the `/connect` fallback (W02-19) | 05b: `sandbox: true`, `webviewTag: false`, `will-attach-webview`, navigation lock | After 05b (P0). W02 never edits `webPreferences` |
| `desktop/src/main/index.ts` | View menu: the `zoomIn`/`zoomOut`/`resetZoom` roles become clamped handlers (W02-17); registers `ipc/shell.ts` | 05a removes the `window.electron` handlers; 05d permissions; 05e wraps every handler; 05g deep links | After 05a and 05e |
| `desktop/src/preload/index.ts` | `window.fos.platform`; `window.fos.setWindowBackground(hex)`; `window.fos.server.retry()` | 05a deletes `window.electron`. W15-08 adds `window.fos.server.{get,set,test}` in P8 | After 05a. W02's channels join 05a's registry list (`ipc/registry.test.ts`) in the same commit |
| `desktop/src/main/ipc/shell.ts` (new) | Handlers `shell:set-window-background`, `shell:server-retry` | 05e's `assertTrustedSender` wraps both | After 05e |
| `desktop/src/main/web-target.ts` | D9: a `server` target and `webAppOrigin(target)` (W02-19, P1) | 05e's "web app's origin" must read `webAppOrigin()`, not a literal `app://localhost` | P1. W01's 05e test gains a case for the server origin in W02-19's commit |
| `web/index.html` | Icon links (W02-04); one line in `fos-appearance-init` (W02-06) | 05c hashes the inline script from the built file | Either order: the hash is computed, never typed. 05c's test reruns on W02-06's commit |
| `desktop/src/main/app-protocol.ts`, `desktop/forge.config.ts` | none | 05c CSP; 05h fuses; 05i signing | No W02 change |

---

## 4. Items

"Min sizes" below means the window at 1024 × 700 at zoom 1.0, 1.1, 1.25 and 1.5, which lays the page out at **1024 × 700, 931 × 636, 819 × 560 and 683 × 467 CSS px**. In Playwright these are emulated by the CSS viewport size (research 05 §3: zoom `z` on a window `W` wide lays out at `W / z`); in Electron (W03-23) by the real `setZoomFactor`. Below 768 CSS px the kit switches to its mobile layout (sidebar off canvas); W14's phone shell starts below 600 px and never in Electron, so Electron never reaches it.

### 4.1 P0: shell basics

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W02-01 | **Copy the brand sources, never redraw them.** `FounderOS app icon.png` → `desktop/resources/brand/founderos-app-icon.png`; `founderos-mark.png` and `founderos-mark-dark.png` → `desktop/resources/brand/` and `web/public/brand/`. Byte copies. `desktop/resources/brand/sources.json` records, per file: origin path, sha256, pixel size, alpha, copy date (values in §5.1) | `desktop/tests/brand-sources.test.ts`: every copy's sha256 equals `sources.json` and §5.1; `FounderOS app icon` is 1254 × 1254 with no alpha; both marks are 267 × 267 with alpha; the `web/public/brand/` copies equal the `desktop/resources/brand/` ones byte for byte; no file in `web/src` or `web/public` references `founderos-logo` (the wordmark) | P0 | |
| W02-02 | **Deterministic icon script.** `desktop/scripts/generate-icons.js` (`npm run generate:icons`) drops the drawn "F" and composites the copied sources into every output in §5.2: the macOS tile on Apple's grid, the `.icns` (10 iconset entries), `icon.png`, `icon.ico`, the tray template, the DMG background (plain, no monogram), and the web set (`favicon.ico`, `favicon-16.png`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `badge-72.png`). It writes `desktop/resources/icons/ICONS.sha256`. Downscaling halves step by step with high smoothing; no fonts, no timestamps, no random input | `desktop/tests/icons.test.ts` (macOS, needs `iconutil`): two runs into temp dirs are byte-identical, and equal the committed files and `ICONS.sha256`. No output's sha256 equals a placeholder hash in §5.3. The 1024 tile has alpha 0 outside the 824 × 824 tile at the 100 px inset (sampled every 8 px along all four margins) and a corner radius of 185 ± 2 px. `iconutil -c iconset` on `icon.icns` gives exactly the 10 expected entries. Tray files are 22 × 22 and 44 × 44, every pixel with alpha > 0 is black. `apple-touch-icon.png` is 180 × 180 and opaque. In `icon-maskable-512.png`, every pixel brighter than the background by more than 16 levels lies inside the central circle of radius 204.8 px | P0 | W02-01 |
| W02-03 | **The real mark in the sidebar and on sign-in, sign-up and join**, replacing the accent square. `web/src/app/shell/brand-mark.tsx` renders the two copied PNGs as `<img data-brand-mark="on-dark">` and `<img data-brand-mark="on-white">` (`alt=""`, `aria-hidden`, the name sits beside it); `shell.css` shows the white mark on the grey, black and dots grounds and the dark mark on the white ground (`:root[data-ground='white']`), so a ground change never reloads an image. Passed as `brand.mark` in `app-frame.tsx` (20 px) and `login.tsx` and `join.tsx` (32 px); placed above the heading in `register.tsx` (32 px) | `web/tests/e2e/shell/brand-mark.spec.ts`, on `/login`, `/register`, `/join/<fixture token>` and the shell sidebar, on the grey and white grounds: exactly one mark is visible; its `currentSrc` ends in `founderos-mark.png` on grey and `founderos-mark-dark.png` on white; `naturalWidth` is 267; its box is 20 × 20 (sidebar) or 32 × 32 (sign-in pages) ± 0.5 px; no element carries the kit placeholder's classes (`bg-g-accent` with `rounded-[6px]` or `rounded-[10px]`) | P0 | W02-01 |
| W02-04 | **Favicon and apple-touch icon in the web build.** `web/index.html` links `/favicon.ico` (16, 32, 48), `/favicon-32.png`, `/favicon-16.png` and `/apple-touch-icon.png`. Vite copies `web/public/` to the build root. W14 adds the manifest link, `theme-color` and `viewport-fit` in P8 | vitest `web/tests/unit/index-icons.test.ts` parses `index.html` (four links, exact paths and sizes); Playwright `shell/favicon.spec.ts` on the production build: each linked URL answers 200 with an `image/*` type and its body's sha256 equals the generated file's | P0 | W02-02 |
| W02-05 | **The app icon wired everywhere it shows.** `forge.config.ts` already points `packagerConfig.icon` at `resources/icons/icon`, MakerDMG at `icon.icns`, Squirrel at `icon.ico`, deb and rpm at `icon.png`; the tray loads `tray-icon.png` as a template (`chat-popup.ts:370-379`). W02 regenerates the files, not the config | `desktop/tests/package-resources.test.ts` gains: every icon path the forge config names exists, and its sha256 is in `ICONS.sha256`. The packaged checks are W02-22 | P0 | W02-02 |
| W02-06 | **The page knows it's in the Mac shell before first paint.** The preload exposes `window.fos.platform` (`process.platform`). One line in `fos-appearance-init` sets `<html data-shell="desktop-<platform>">` when `window.fos` exists; a browser gets no attribute | vitest `web/tests/unit/appearance-init.test.ts` (existing) gains: with `window.fos.platform = 'darwin'` the attribute is `desktop-darwin`; with no `window.fos` it is absent. `desktop/tests/electron/shell.spec.ts` (hidden window): `document.documentElement.dataset.shell === 'desktop-darwin'` at `DOMContentLoaded` | P0 | W01-SEC-05a |
| W02-07 | **The top bar drags the window; its controls stay clickable.** `web/src/styles/shell.css`, under `:root[data-shell='desktop-darwin']`: `[data-slot='app-topbar']` and a 44 px strip at the top of `[data-slot='sidebar-inner']` get `-webkit-app-region: drag`; inside them, `button, a, input, select, textarea, summary, [role=button], [role=combobox], [role=tab], [role=menuitem], [role=switch], [contenteditable], [data-no-drag]` get `no-drag`. Selectors use the kit's own `data-slot` hooks, so no kit file changes. The drag region is those boxes only, so a full-bleed canvas below the top bar (Blueprint, W16 note 6) keeps its own pointer events | Playwright `shell/drag-region.spec.ts` with `data-shell` set: computed `-webkit-app-region` is `drag` on the top bar and the sidebar strip; every interactive descendant of either (enumerated, typically 8 to 14) computes `no-drag`, with 0 exceptions; without `data-shell` nothing computes `drag`; on `/blueprint`, `elementFromPoint` 10 px below the top bar is the canvas and computes no `drag`. A vitest guard, `shell-hooks.test.ts`, fails if the installed kit stops rendering `data-slot="app-topbar"`, `"sidebar-inner"` or `"sidebar-header"`. The real drag is checked on the Mac (W03-31, M-04) | P0 | W02-06 |
| W02-08 | **Traffic lights clear of the logo, centred on the top bar.** `desktop/src/main/window-chrome.ts` exports `trafficLights(zoom, buttonHeight = 14)` = `{ x: 18, y: round(28 · zoom − buttonHeight / 2) }`: the buttons' centre on the 56 px top bar's centre line. `window.ts` uses it at creation (`y: 21` at 100%). In `shell.css` under `data-shell`: `[data-slot='sidebar-header']` gets 44 px of top padding, so the mark sits below the lights; when the sidebar is collapsed to icons or off canvas, the top bar's inline-start padding is 80 px, so the lights (x 18 to about 70) never sit on its controls | vitest `window-chrome.test.ts`: zoom 1, 1.1, 1.25, 1.5 give y 21, 24, 28, 35 and x 18; a 16 px button height gives y 20 at zoom 1. `desktop/src/main/window.test.ts` (shared with SEC-05b) asserts `titleBarStyle: 'hiddenInset'` and `trafficLightPosition` `{18, 21}`. Playwright `shell/traffic-lights.spec.ts` with `data-shell`: the mark's top ≥ 44 CSS px and left ≥ 12; with the sidebar collapsed, and again at 683 CSS px (off canvas), the first top-bar control's left edge ≥ 80 CSS px. The measured height on Brody's macOS is W03-31 M-04; a different height changes only the constant | P0 | W02-06 |
| W02-09 | **`make fos-app`, phase 1: Brody's app on a production build.** `fos-app` runs `FOS_WEB_MODE=build bash scripts/fos/dev.sh start`. `start_web` in build mode runs `npm run build` in `web/` when any file under `web/src`, `web/public`, `web/index.html` or `web/package-lock.json` is newer than `web/dist/index.html`, then serves `vite preview --port $FOS_WEB_PORT --strictPort --host 127.0.0.1`. The mode is written to `.run/web.mode`; a later start in the other mode restarts web (today any running web is kept, `dev.sh:173-176`). Electron opens on `http://127.0.0.1:5300` as today. `fos_status` and `dev-verify` print `web: build` or `web: dev`. `make fos-dev` is unchanged | `scripts/fos/dev-sh.test.sh`: `web_needs_build` true when a source is newer and false when `dist` is newest (temp dirs); a mode mismatch triggers a restart, a match doesn't (stubbed `spawn_detached`); `make -n fos-app` shows `FOS_WEB_MODE=build`. One run of `FOS_HIDE_WINDOW=1 make fos-app` recorded in `BUILD-LOG.md`: `curl -s 127.0.0.1:5300/` contains the built `/assets/index-*.js` (no `/@vite/client`), `dev-verify` prints `web: build` | P0 | |

### 4.2 P1: the six layout fixes, minimum size and zoom

Research 05 §3 found six CSS failures. They are fixed first; only then is the window minimum raised (W02-16). Every proof runs at the min sizes and in both modes (grey and white); W03's fit probe (W03-17) then gates every route, and W02's specs below are the targeted cases. The shared helpers (`overflowX`, `pastRightEdge`, `overlaps`, `spills`) come from `web/tests/visual/probes/fit.ts` (W03).

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W02-10 | **The chat dock centres in the content column, not the window.** Today the kit's `fixed inset-x-0 mx-auto` and `w-[min(720px,calc(100vw-32px))]` (`dock.tsx:43,48`) put the dock over the sidebar's user menu below 1184 CSS px. FounderOS renders the kit `Dock` with `position="static"` inside `web/src/app/shell/dock-frame.tsx`, a fixed frame spanning the content column (start at the sidebar's width: `--sidebar-width` expanded, `--sidebar-width-icon` as icons, 0 off canvas; end 0), centring the dock at `min(720px, column − 32px)`. Library request L-W02-1 asks the kit to do this itself; the frame is removed when it lands | `shell/min-size.spec.ts › dock never covers the sidebar`: at the min sizes and at 1184 × 800 and 1400 × 900, sidebar expanded and as icons: the dock's box and the sidebar's box intersect in 0 px²; the dock's centre is within 1 px of the column's centre; its width ≤ column − 32 px | P1 | W03-17's fit helpers |
| W02-11 | **The sidebar holds at short heights.** Research 05 measured the sidebar's contents needing 780 CSS px and being cut below that. The kit's `SidebarContent` already has `min-h-0 overflow-y-auto` outside icon mode (`sidebar.tsx:366`), so the first step is to name the element that clips, with the height sweep. Target: brand row and user menu pinned, nav section scrolls. FounderOS-side lever: `footerNav` items move into the nav groups, so the pinned footer holds only the user menu. If the clipping element is the kit's (icon mode's `overflow-hidden`, or a footer that won't shrink), it becomes library request L-W02-4 with the measured element, and the item waits on it | `shell/min-size.spec.ts › sidebar at short heights`: at 1024 × 700 and 819 × 560 (desktop layout), expanded and as icons, and in the off-canvas sheet at 683 × 467: every nav item can be scrolled into view inside the nav section and is then fully inside both the sidebar and the viewport; the user menu trigger is fully visible without scrolling; the brand row's top doesn't move | P1 | W03-17's fit helpers |
| W02-12 | **Tab lists scroll inside their own box instead of pushing the page.** Settings' 8 tabs (kit `SettingsBlock`) push the page sideways from 950 CSS px (35 px off at 920); Funnel and Brain tabs do the same lower down. FounderOS's own tab lists (Funnel, Brain) sit in kit `ScrollArea orientation="horizontal"`. `SettingsBlock` is a kit block, so its interim is a `className` on it: `[&_[data-slot=tabs-list]]:max-w-full [&_[data-slot=tabs-list]]:overflow-x-auto`. Library request L-W02-2 gives `TabsList` a native scroll mode; both interims go when it lands | `shell/min-size.spec.ts › tab lists`: on every Settings tab, `/funnel` and `/brain/files`, at the min sizes: document `scrollWidth − clientWidth` = 0; every card's right edge ≤ the viewport; every tab can be scrolled into view; the active tab is fully visible on load | P1 | W03-17's fit helpers |
| W02-13 | **Toolbars and page-header actions wrap.** Lab's toolbar (Add source, New idea, Log a test, …, `modules/lab/frame.tsx`) fails at 940 CSS px; Funnel's period control and "Against the previous period" select at 855 (`modules/funnel/frame.tsx`); Brain's upload strip at 780. Each gets `flex-wrap: wrap`; below 960 CSS px the secondary actions move into a kit `dropdown-menu` "More" | `shell/min-size.spec.ts › toolbars`: on `/lab`, `/funnel` and `/brain/files` at the min sizes: no element past the right edge; every action is either visible or an item in More (names compared with the 1400 px set); no two controls overlap | P1 | W03-17's fit helpers |
| W02-14 | **The breadcrumb stays on one line inside the top bar.** It wraps to three lines and leaves the 56 px bar at 810 (Brain files) and 800 (Connections). In `app-frame.tsx` (`TopbarStart`): every crumb `min-w-0` and truncating with an ellipsis; the workspace crumb hidden below 900 CSS px | `shell/min-size.spec.ts › breadcrumb`: on `/connections`, `/brain/files` and `/settings/people` at the min sizes and 800 × 600: the breadcrumb's box is ≤ 24 px tall; every top-bar child sits inside the bar's box; the workspace crumb is hidden below 900 and shown at 1024 | P1 | W03-17's fit helpers |
| W02-15 | **Card header badges stay inside their cards.** The "Not set up" badge spills 10 px out of its Connections card at 800 CSS px. The board is the kit's `ConnectionsBlock`, so this is library request L-W02-3 (title `min-width: 0`, header wraps, the badge drops under the name). Interim: a `className` on `ConnectionsBlock` in `modules/connections/board.tsx` with `[&_[data-slot=card-title]]:min-w-0 [&_[data-slot=card-header]]:flex-wrap`, if the kit's cascade lets it win; otherwise none, and the case is a known failure (W03-21's ratchet) until L-W02-3 lands | `shell/min-size.spec.ts › card badges`: on `/connections` from 683 to 1400 CSS px in 40 px steps: every badge's box is inside its card's padding box | P1 | W03-17's fit helpers |
| W02-16 | **Minimum window 1024 × 700**, raised from 800 × 600 (`window.ts:23-24`), after W02-10 to W02-15 pass | `window.test.ts`: `minWidth` 1024, `minHeight` 700. `desktop/tests/electron/shell.spec.ts › minimum size`: `setSize(800, 600)` leaves the window at 1024 × 700 | P1 | W02-10 to W02-15 |
| W02-17 | **Zoom limited to 100% to 150%, and the lights follow it.** The View menu's `zoomIn`, `zoomOut` and `resetZoom` roles (`index.ts:360-362`, which step by half a zoom level with no bounds) become handlers in `desktop/src/main/zoom.ts` stepping through 1.0, 1.1, 1.25, 1.5 with `setZoomFactor`. `zoom-changed` (Ctrl+wheel) is clamped to the same range, pinch is off (`setVisualZoomLevelLimits(1, 1)`), and a stored zoom outside the range is clamped on `did-finish-load`. On every change, `setWindowButtonPosition(trafficLights(zoom))` keeps the lights on the top bar's centre line | vitest `zoom.test.ts`: the step function from each factor, up and down, and clamping 0.5 and 3.0. `desktop/tests/electron/zoom.spec.ts` (hidden): 10 × zoom in ends at 1.5; 10 × zoom out ends at 1.0; reset gives 1.0; a `zoom-changed` to 2.0 ends at 1.5; `getWindowButtonPosition()` is `{18, 21}`, `{18, 24}`, `{18, 28}`, `{18, 35}` at the four steps | P1 | W02-08 |

### 4.3 P1: window background, D9, `make fos-app` phase 2, the packaged build

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W02-18 | **The window background follows the ground** (research 05 cause 3; W03 doesn't specify it again). Today `backgroundColor: "#0a0a0a"` (`window.ts:90`) matches no ground, so a late frame during a live resize shows a near-black strip, worst in white mode. `web/src/app/shell/window-background.ts`, mounted once in `app-frame.tsx` and on the sign-in routes, watches `<html data-ground>` with a `MutationObserver` and on each change sends the computed `--g-bg` through `window.fos.setWindowBackground`. The handler (`ipc/shell.ts`, behind 05e's sender check) accepts only `^#[0-9a-f]{6}$`, calls `win.setBackgroundColor`, and stores it in `<userData>/window.json` (mode 0600, debounced 500 ms). At creation `window.ts` uses the stored value; with none, it follows `nativeTheme.shouldUseDarkColors`: grey `#18191d` when dark, white `#e8e8eb` when light, matching the pre-paint script's `auto` rule. The kit's `AppearanceProvider` isn't touched | vitest `window-background.test.ts`: refuses `rgb(…)`, `#fff`, 8-digit hex, 100-character strings; the file is written at 0600; the two defaults equal the `--g-bg` values parsed from `glass-base.css` (grey `:root[data-ground]`, white `:root[data-ground='white']`), so they can't drift from the tokens. `desktop/tests/electron/window-background.spec.ts` (hidden): for each of white, grey, black and dots, set the ground through Settings → Appearance and read `getBackgroundColor()` within 200 ms: it equals the page's computed `--g-bg` (`#e8e8eb`, `#18191d`, `#030304`, `#030304`); quit on white and relaunch: the creation colour is `#e8e8eb`; a call from a subframe is refused | P1 | W01-SEC-05e |
| W02-19 | **D9: the packaged app loads the web app from its server.** `web-target.ts` gains `{ kind: "server", baseUrl }`: packaged, the start URL is `${resolveApiUrl()}/` (W15-08 later inserts the stored address into that order). Before loading, the main process checks `GET /health` (3 s timeout) and that `GET /` answers `text/html` (proof that Go serves `web/dist`, W15-04). On failure it loads `app://localhost/connect?reason=unreachable\|no_web&server=<url>`, a kit-built page (`web/src/app/routes/connect.tsx`) that shows the address, the reason in plain words, the real error, and Retry (`window.fos.server.retry()` reruns the check). `app://` keeps serving only that page. `isWebAppUrl` and the navigation lock compare against `webAppOrigin(target)`, which 05e's sender check also reads. `window.fos.apiUrl` equals the page's origin. The packaged app's own server (`FOUNDEROS_ENABLE_LOCAL_BACKEND=1`) gets `FOS_WEB_DIR` pointing at the package's copy of `web/dist` through `sidecar.ts`. `FOS_RENDERER_DIR` (development only) is unchanged | vitest `web-target.test.ts`: packaged gives the `server` kind with the env URL; `FOS_RENDERER_DIR` still gives `app-protocol`; `webAppOrigin` for each kind; `http://127.0.0.1:8801` doesn't match `http://127.0.0.1:88011`. `sidecar.test.ts`: `FOS_WEB_DIR` is in the sidecar env. `desktop/tests/electron/packaged/d9.spec.ts` (hidden): against a dead port, `/connect` shows the URL and `unreachable`; against a server without `FOS_WEB_DIR`, it shows `no_web`; Retry after the server starts loads `/` from the server | P1 | W15-04 (CR2), W01-SEC-05c, 05e |
| W02-20 | **Packaged sign-in works and stays signed in.** The proof of D9, with upstream's cookie code unchanged | `desktop/tests/electron/packaged/signin.spec.ts` (hidden). `server.ts` builds and starts the Go server on a free loopback port with `FOS_WEB_DIR=web/dist`, its own `FOS_TEST_DB_PREFIX` database and fakes on, and launches the packaged app with `FOUNDEROS_API_URL` set. The test: signs up the first owner, signs out, signs in; the `better-auth.session_token` cookie is set for the server's origin; a CSRF-protected write (the profile name) answers 200; `/api/v1/notifications/stream` opens as `text/event-stream`; the page logs no `securitypolicyviolation`; quit and relaunch: still signed in, landing on Home (`/`). `BLOCKERS.md`'s "Packaged app sign-in" row is marked cleared with this test's name | P1 | W02-19 |
| W02-21 | **`make fos-app`, phase 2, and `make fos-app-packaged`.** Once W15-04 is in: `fos-app` starts Go with `FOS_WEB_DIR=$ROOT/web/dist` (rebuilt when stale, as in W02-09), drops `vite preview`, and starts Electron with `FOS_WEB_URL=http://127.0.0.1:$BACKEND_PORT/`: the dev shell and the packaged app now use the same same-origin model. `fos-app-packaged` runs `desktop/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS` with `FOUNDEROS_API_URL=http://127.0.0.1:$BACKEND_PORT` against the same stack. Both open a visible window, so they're Brody's commands; tests set `FOS_HIDE_WINDOW=1` | `dev-sh.test.sh`: in build mode, `start_web` starts no Vite process and the backend env has `FOS_WEB_DIR`; `make -n fos-app-packaged` shows the app path and `FOUNDEROS_API_URL`. `BUILD-LOG.md` row from one `FOS_HIDE_WINDOW=1 make fos-app` run: `curl -sI 127.0.0.1:8801/` is `text/html` with W01-SEC-05c's CSP header; `.run/web.mode` is `build`; the Electron log says "Loading web app from http://127.0.0.1:8801/"; nothing listens on 5300 | P1 | W15-04, W02-09 |
| W02-22 | **A refreshed packaged build.** A fresh `npm run make` at the end of P1 with W02-01 to W02-21 in it. Still unsigned (X32, W01-SEC-05i) | `desktop/tests/electron/packaged/icon.spec.ts`: the `.app`'s icon file named by `Info.plist` `CFBundleIconFile` has the same sha256 as `resources/icons/icon.icns`; the DMG, attached read-only and hidden (`hdiutil attach -nobrowse -readonly`), has a `.VolumeIcon.icns` with that sha256; `Resources/icons/tray-icon.png` and `@2x` equal the generated files. `test:packaged` is green on this build. `BUILD-LOG.md` row: commit, Electron 45.4.1, the DMG's and zip's sha256 and size | P1 | W02-01 to W02-21 |
| W02-23 | **No global shortcuts that take over macOS:** remove upstream's `CommandOrControl+Space` (Spotlight) and `CommandOrControl+D` (voice) registrations in `popup/chat-popup.ts` and the voice module. Keep Quick Chat on `CommandOrControl+Shift+Space`, and only if Brody keeps Quick Chat at all | Electron test: after launch, `globalShortcut.isRegistered('CommandOrControl+Space')` and `('CommandOrControl+D')` are false; Quick Chat's shortcut is registered only when it's enabled in Settings | P0 | |
| W02-24 | **Input freeze after a window move:** on 2026-11-23 the dev Electron window stopped taking clicks after Brody tried to drag it. The log showed `macOS: Window move completed without beginning`, then `Message rejected by interface blink.mojom.WidgetInputHandler`, and the window never recovered without a relaunch. Reproduce it (drag attempts on the top bar with and without W02-07's drag region, in dev and packaged), find the cause, and fix it, or guard with a renderer-unresponsive watchdog that reloads the window and keeps its route | Mac check M-05 in W03 (drag the top bar 20 times, then click 20 targets, all register); Electron test: an injected input-handler fault triggers the watchdog's reload and the route survives | P0 | W02-07 |

**Count:** 22 items, W02-01 to W02-22. P0: W02-01 to W02-09 (9 items). P1: W02-10 to W02-22 (13 items). The Mac checks for the drag, the lights and the icon are W03-31 (M-04, M-05), so the instructions live in one place.

---

## 5. Design details

### 5.1 Source assets (read 2026-11-23, copied by W02-01)

All three from `~/Desktop/FOUNDEROS/Presentables/02 · Brand/current/`:

| File | sha256 | Size | Alpha | Copied to |
|---|---|---|---|---|
| `FounderOS app icon.png` | `e9fd4753b166bdba1e3ae2b1f286cfe9e06329850a7bcad00313c2b4d6e644bd` | 1254 × 1254, 1,136,585 bytes | no (the white mark on a full-bleed near-black square) | `desktop/resources/brand/founderos-app-icon.png` |
| `founderos-mark.png` | `a55d6d7ffbd6cb83824fc59e78dfb64e2bd2e8653f0c3168b4fcecf61bda5d3a` | 267 × 267, 7,064 bytes | yes (white mark) | `desktop/resources/brand/`, `web/public/brand/` |
| `founderos-mark-dark.png` | `8af9ca2b5705adf9623dc62230141f235c30554f4be6146edfe07eeee1f5805d` | 267 × 267, 7,623 bytes | yes (black mark) | `desktop/resources/brand/`, `web/public/brand/` |

Not used: `founderos-logo.png` and `-dark.png` (the wordmark; Brody: icon only). GladOS's `public/brand/founderos-mark.png` (268 × 201, trimmed) and `app/icon.png` are the same mark (research 05 §4.3); the Desktop files are the canonical sources, and GladOS is only a cross-check.

### 5.2 Icon outputs (W02-02)

| Output | Size | Made from | Used by |
|---|---|---|---|
| macOS tile (the iconset's master) | 1024 canvas, 824 × 824 tile at a 100 px inset, corner radius 185 px, transparent outside | app icon, scaled to 824 and clipped | `icon.icns` |
| `icon.icns` | `icon_16x16` … `icon_512x512@2x` (10 entries) | the tile, halved step by step | Packager, DMG volume icon |
| `icon.png` | 512 × 512 | the tile | deb, rpm, Linux window |
| `icon.ico` | PNG entries 16, 24, 32, 48, 64, 128, 256 | the tile | Squirrel |
| `tray-icon.png`, `tray-icon@2x.png` | 22, 44 | the mark's alpha, in black | menu-bar template |
| `dmg-background.png`, `@2x` | 720 × 540, 1440 × 1080 | drawn as today minus any monogram | MakerDMG |
| `web/public/favicon.ico` | 16, 32, 48 | the app icon, full bleed, corners rounded 22% | browsers |
| `favicon-16.png`, `favicon-32.png` | 16, 32 | same | `<link rel=icon>` |
| `apple-touch-icon.png` | 180, opaque | the app icon, full bleed (iOS rounds it) | iOS home screen |
| `icon-192.png`, `icon-512.png` | 192, 512 | the app icon, rounded 22% | PWA manifest (W14) |
| `icon-maskable-512.png` | 512, opaque | the app icon, with the mark kept inside the central 80% circle (padded with the source's own corner colour if needed) | PWA manifest `purpose: maskable` (W14) |
| `badge-72.png` | 72, alpha | the mark's alpha in white | Web Push badge (W14) |

### 5.3 Placeholder hashes (today's files, which no output may equal)

`icon.icns` `3f2c64268f5b0f6e71de4ef8acaf1bf1c6861f202a8b7a5b02f9954ca551983b`; `icon.png` `be9f5ed08f1c319e666715fbb64ae596d36955e444fd2f59146ab6a8e964d0e4`; `icon.ico` `8eb967fa6f2271236cffddf6416717211f939e28e449a1dbb883a664e68481eb`; `tray-icon.png` `6b7300c52237d12f159e96ca6233423503da67d7c2f0efbc20b033e0a140050f`; `tray-icon@2x.png` `e77933a5930c58ce65e96651b99a2fea240e3eeda769c9150819dfee6c06c518`.

### 5.4 Window chrome geometry

| Thing | Value | Why |
|---|---|---|
| Top bar | 56 CSS px tall, centre line at 28 | the kit's `h-14` |
| Traffic lights at 100% | x 18, y 21 (14 px buttons, centre at 28) | research 05 §4.1 |
| Lights at zoom z | y = round(28 · z − 7) | the top bar scales with zoom; the lights don't |
| Sidebar header top padding | 44 CSS px under `data-shell` | the mark sits below the lights (bottom ≈ 35 px) |
| Top bar inline-start padding, sidebar collapsed or off canvas | 80 CSS px under `data-shell` | the lights end at about x 70 |
| Drag regions | the top bar box; a 44 px strip at the top of the sidebar | only these; controls inside are `no-drag` |
| Minimum window | 1024 × 700 | research 05 §3, after the six fixes |
| Zoom steps | 1.0, 1.1, 1.25, 1.5 | Chrome's presets inside 100% to 150% |

### 5.5 D9 start-up, packaged

1. Resolve the server: `FOUNDEROS_API_URL`, else (from P8, W15-08) `<userData>/server.json`, else `http://127.0.0.1:8801`.
2. `GET /health` within 3 s, then `GET /` must be `text/html`.
3. Pass: `loadURL(<server>/)`. The page, the API, the cookies, SSE and WebSockets share one origin, so upstream's Lax cookies and the CSRF double submit work unchanged (research 04 §3.3).
4. Fail: `app://localhost/connect?reason=…&server=…`. Retry repeats steps 2 and 3.

---

## 6. Library requests

Logged in `BLOCKERS.md` only while an item waits on them. Each has a FounderOS-side interim that uses only the kit's public props, so none blocks P1 unless its interim fails its test.

- **L-W02-1 Dock in the content column.** "`Dock` with `position='fixed'` centres in the shell's content column, not the window. Its inline start follows the sidebar: `--sidebar-width` expanded, `--sidebar-width-icon` collapsed to icons, 0 off canvas and on mobile. Its width is `min(720px, column width − 32px)`. Today `fixed inset-x-0 mx-auto` with `w-[min(720px,calc(100vw-32px))]` (`dock.tsx:43,48`) covers the sidebar's user menu below 1184 CSS px. Acceptance: in the kit's shell preview at 1024, 1184 and 1400 px, sidebar expanded and collapsed, the dock's box and the sidebar's box don't intersect, and the dock's centre is within 1 px of the column's centre." Interim: `dock-frame.tsx` (W02-10).
- **L-W02-2 Scrolling tab lists.** "`TabsList` gets `overflow='scroll'`: when its triggers don't fit, the list scrolls sideways inside its own box with the kit's `ScrollArea` edge fades, keeps the active trigger in view, and never widens its parent. `SettingsBlock` (`settings.tsx:54`) uses it. Today `relative inline-flex w-fit` (`tabs.tsx:74`) with `whitespace-nowrap` triggers pushes the page sideways from 950 CSS px with Settings' 8 tabs. Acceptance: `SettingsBlock` with 8 sections at 680 CSS px: the document doesn't scroll sideways; every tab can be scrolled into view; the active one is fully visible on mount." Interim: W02-12's `className`.
- **L-W02-3 Connections card badges.** "In `ConnectionsBlock` cards (`components/connections.tsx`), the header lets the state badge drop under the name instead of overflowing: the title gets `min-width: 0` and truncates, the header wraps. Acceptance: from 680 to 1400 CSS px, every badge sits inside its card's padding box (today 'Not set up' spills 10 px at 800)." Interim: W02-15's `className`, if the cascade allows it.
- **L-W02-4 Sidebar at short heights** (only if W02-11 finds the clip in a kit element). Its text names the measured element and asks for the brand row and user menu pinned with the nav section scrolling down to 467 CSS px tall.

---

## 7. Upstream and Electron files touched

Each goes into `docs/founderos/CHANGES.md` in the commit that changes it.

**Upstream files changed** (already in its "Upstream files FounderOS changed" list; the entry gains W02's reason): `Makefile` (`fos-app`, `fos-app-packaged`); `desktop/src/main/window.ts` (lights, minimum size, background, D9 start URL); `desktop/src/main/index.ts` (zoom handlers, shell IPC registration); `desktop/src/preload/index.ts` (`platform`, `setWindowBackground`, `server.retry`); `desktop/scripts/generate-icons.js` (rewritten); `desktop/resources/icons/icon.icns`, `icon.ico`, `icon.png`, `tray-icon.png`, `tray-icon@2x.png`, `desktop/resources/dmg-background.png` (regenerated).

**FounderOS files added in upstream areas** (its "Files FounderOS added in upstream areas" list): `desktop/resources/brand/**`, `desktop/resources/icons/ICONS.sha256`, `desktop/resources/dmg-background@2x.png` if not yet listed, `desktop/src/main/{window-chrome,zoom,window-background}.ts` and tests, `desktop/src/main/ipc/shell.ts` and test, `desktop/tests/{brand-sources,icons}.test.ts`, `desktop/tests/electron/{shell,zoom,window-background}.spec.ts`, `desktop/tests/electron/packaged/{signin,d9,icon}.spec.ts`, `server.ts`. Already listed and now changed: `desktop/src/main/web-target.ts`, `desktop/src/main/backend/sidecar.ts`.

`web/` and `scripts/fos/` are FounderOS's own areas and need no entry.

---

## 8. Environment

| Variable | Default | Item |
|---|---|---|
| `FOS_WEB_MODE` | `dev` (`make fos-dev`); `build` from `make fos-app` | W02-09, W02-21. New to master §8 |
| `FOS_WEB_URL` | unset; `make fos-app` phase 2 sets `http://127.0.0.1:$BACKEND_PORT/` for dev Electron | W02-21 (existing variable, `web-target.ts`) |
| `FOS_WEB_DIR` | unset in `make fos-dev`; `web/dist` in `make fos-app`; the package's copy in the sidecar | W02-19, W02-21 (W15-04's variable) |
| `FOUNDEROS_API_URL` | `http://127.0.0.1:8801` | unchanged; under D9 it is also the page's origin |

No new secrets. `window.json` in `userData` holds only the last background colour.

---

## 9. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **macOS 26 and later may show an older-style icon inside a grey fallback tile** when it isn't built with Apple's newer icon tooling (unverified for this Electron and Forge) | The Dock shows the mark, but in a tile Brody didn't design | The tile follows Apple's grid exactly (W02-02). W03-31 M-05 checks the Dock, switcher and Finder. If it's jailed, Q-W02-2's fallback applies |
| **Traffic-light size differs by macOS version** | Lights off the top bar's centre line by a few px | One constant (`buttonHeight`), measured on Brody's Mac (M-04), with the maths tested |
| **A kit trigger with a role not in the `no-drag` list** | That control can't be clicked inside the top bar on the Mac | W02-07 enumerates every interactive descendant and fails on any that computes `drag`; `[data-no-drag]` is the escape hatch |
| **`shell.css` depends on kit `data-slot` names** | A kit upgrade silently drops the drag region | `shell-hooks.test.ts` fails on a renamed hook |
| **D9 start-up check adds latency** | Up to 3 s before the window loads when the server is down | Only when it's down; the healthy path is two loopback requests. `/connect` says exactly what failed |
| **Version skew between the package and its server** | Under D9 the page always comes from the server, so none for the app itself. The packaged `web/dist` serves only `/connect` | `/connect` uses nothing beyond the preload's `server.retry` |
| **W15-04 slips past P1** | W02-19 to W02-21 can't pass | They are logged in `BLOCKERS.md` against W15-04; P0's items and W02-10 to W02-18 don't depend on it |
| **Lab, Funnel and Brain are redesigned in P2 to P4** (W06, W10, W11) | W02-12 and W02-13's fixes there are partly rewritten | W03's fit probe gates every route from P1, so the redesigns inherit the bar; the declared touches stay one-line |
| **Interim `className`s on kit blocks lose the cascade to kit utilities** | W02-12 or W02-15's interim doesn't apply | The tests catch it; the case becomes a known failure tied to its library request (W03-21) |

---

## 10. Open questions, with the defaults this spec builds on

| # | Question | Default |
|---|---|---|
| Q-W02-1 | The mark on the white ground: the dark PNG (the coordinator's brief), or research 05's single white mark used as a mask filled with `--g-ink`? | The two real PNGs. The mask would recolour the mark to the ink token, which is a redraw by another name (Brody: "don't redraw them") |
| Q-W02-2 | If macOS shows the icon in a grey fallback tile (M-05 fails) | Brody makes an Icon Composer `.icon` from the same source (a GUI tool the build can't drive); W02 wires it into the package as a follow-up row in `BLOCKERS.md` |
| Q-W02-3 | Traffic-light `y` | 21 for 14 px buttons; M-04's measurement replaces the button height if it differs |
| Q-W02-4 | Zoom steps | 1.0, 1.1, 1.25, 1.5 |
| Q-W02-5 | D9 health-check timeout | 3 s |
| Q-W02-6 | DMG background | Plain, as today, minus any monogram. A branded background is a design ask for Brody, not part of this spec |
| Q-W02-7 | Version number of the refreshed P1 build | Unchanged (`1.0.9`); the update feed isn't live (X32), and `BUILD-LOG.md` records the commit |
| Q-W02-8 | First-launch window colour with nothing stored | Follow `nativeTheme`: white on a light Mac, grey on a dark one, as the pre-paint script's `auto` does |
| Q-W02-9 | Push variables for the packaged app's own server (W14 Q4) | Not passed in 2.1; `sidecar.ts` gains only `FOS_WEB_DIR`. W14's default (push off there) holds, since no phone can reach a packaged app's loopback server |

---

## 11. Notes for the coordinator: where this spec departs from, or meets, other specs

1. **Who builds the layout fixes.** Master §4 lists "responsive fixes down to the minimum size" under W03; master §5 (P1) and the brief give them to W02. This spec builds them in W02 (W02-10 to W02-15), and W03's fit probe (W03-17) gates every route. Master §4's W03 row should drop the phrase.
2. **Icons and W14.** W14 §3.1 claims `web/public/` icons (`icon-192`, `icon-512`, `icon-maskable-512`, `apple-touch-icon`, `badge-72`), and W14 §4.4 adds the apple-touch-icon link in P8. W02-02 generates every icon file from one source in P0, and W02-04 adds the apple-touch-icon link then. W14 should consume the files and own only the manifest (`web/src/pwa/manifest.ts`) and its own `index.html` lines (manifest link, `theme-color`, `viewport-fit`).
3. **`/connect` and W15.** W15 §3 owns `web/src/app/routes/connect.tsx` (P8), but D9 in P1 needs the "can't reach your server" page. W02-19 creates it in P1 (address, reason, error, Retry); W15-08 adds the address form and `window.fos.server.{get,set,test}` in P8.
4. **SEC-05e's trusted origin.** W01 writes the sender check in P0, when the page is `app://localhost` or the dev server. From P1 (D9) it is the server's origin. The check must read `webAppOrigin()` from `web-target.ts`; W02-19 adds the server-origin case to W01's test in its own commit.
5. **Window background is specified once, here** (W02-18). W03's root-cause table points to it.
6. **`FOS_WEB_MODE`** is new to master §8.
7. **Bundled Postgres** stays out (D29, CR9). W02-19 gives the sidecar `FOS_WEB_DIR` so D9 holds when a Postgres is present; nothing more.
