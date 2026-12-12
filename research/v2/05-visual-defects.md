# 05 Visual defects: flicker, white-mode clipping, narrow windows, window chrome

Research for the next spec, covering NEXT-SPEC-NOTES §1 (app window and branding) and §2 (flicker and rendering). Written 2026-11-23.

**Method.** A detached worktree of `f624265`, a production build of `web/` (`vite build`, the same kind of build Brody runs under `vite preview` on 5300), served by `vite preview` on 5390. The API was the e2e stand-in (`web/tests/e2e/mock-api.ts` and its `mocks/`), pointed at a dead port (8899) so no request could reach the stack on 8801. Headless Chromium 159 through Playwright 1.65, 1400 × 900 CSS px at device scale 2 (a Retina window), mocked fresh-install data unless stated. Signals: Chrome DevTools Protocol tracing (`PipelineReporter` frame states, the display compositor's damage rect and render passes per frame, raster, style, layout and paint), the `LayerTree` domain (layer counts and compositing reasons), a `layout-shift` observer, `requestAnimationFrame` intervals, and CDP screencast frames with animations slowed by `Animation.setPlaybackRate`. Every A/B ran in the worktree only, by injecting CSS or switching the app's own preferences. No FounderOS source in the main tree was edited, and the servers on 5300 and 8801 were not touched. The probes are summarised in Appendix A.

**The limit of this method.** Headless Chromium composites in software. Absolute milliseconds are larger than on Brody's GPU, so read the **ratios** between variants, not the raw times. Electron's native resize path (the NSWindow, `backgroundColor`, the GPU process) can't be exercised in a hidden window, so §1.3 is from code and Chromium's documented behaviour, and §6 lists what to confirm on the Mac.

Paths are relative to `~/projects/FounderOS-2.0`.

---

## Root causes, ranked by impact

| # | Defect Brody saw | Root cause | Proof | Fix |
|---|---|---|---|---|
| 1 | Flicker when dragging, resizing, moving widgets, hovering; jank on scroll | **Every widget is frosted.** `glass-face` puts `backdrop-filter: blur(3px) saturate(150%)` on every card (`web/src/styles/glass-base.css` §10). Connections has 75 frosted elements and 85 composited layers, 75 of them composited for `BackdropFilter`. Each frosted element on screen is one extra offscreen render pass per frame. | Scroll on Connections: 16.9 render passes and 29.8 ms of compositor draw per frame, 85 frames dropped, rAF median 33 ms (30 fps). With frost off: 1.9 passes, 3.9 ms, **0 dropped**, 60 fps. The same 7 to 8 times gap on Home, in resize (19.2 vs 4.1 ms, 109 vs 34 dropped) and in hover (25.4 vs 0.9 ms). Main thread work is small in every case (resize: about 5 ms per step). | Frost only where content passes underneath: the top bar, the dock and floats (popovers, sheets, dialogs). Cards and the sidebar get a fill token instead. Measured: frost off on cards only already halves the draw cost (§1.1). |
| 2 | "Moving things around" flickers even when nothing animates | **A breathing dot keeps the whole window redrawing.** The unread dot on the bell (`glass-breathe`, an infinite `filter: brightness` animation) sits inside the frosted top bar. | Idle for 2 s on Connections: with no unread, 1 frame drawn. With 3 unread, **92 frames drawn, each a full-window redraw** (root damage = the viewport), 6.6 render passes and 21 ms each. Whenever anything is unread, the window never rests and every other frame competes with that loop. | No infinite animation inside frosted chrome. Breathe 3 times then rest, or a static glow. Same rule for the other 19 `glass-breathe` / `glass-sweep` uses. |
| 3 | Resizing the window flickers; worse in white mode | **The window background is a fixed `#0a0a0a`** (`desktop/src/main/window.ts`), which matches none of the grounds: grey `#18191d`, black and dots `#030304`, white `#e8e8eb`. While a resize frame is late (cause 1), macOS shows the window background in the newly exposed strip. In white mode that strip is near black. | From code and colours, plus the late frames measured in cause 1. Can't be rendered headless (§6). | Send the resolved `--g-bg` to the main process on every ground change and call `win.setBackgroundColor`; store it in `userData` so the next launch opens on the right colour. |
| 4 | Opening Notifications (and any sheet or dialog) makes widget outlines and sometimes the whole page flicker | **The scrim lock** (`glass-base.css` §13): while a scrim exists, `backdrop-filter: none !important` on every page widget. It switches at the scrim's first frame, while the scrim is still transparent, and switches back at unmount, after the scrim has faded. Every widget changes look twice and 69 compositing layers are torn down and rebuilt. | Opening the Notifications sheet on Connections changes the frost of **69 widgets** outside the sheet (harness frost probe). On the dots ground the page pixels that flash: 0.12 % with the lock, 0.01 % without (12 times); the change lands on the mount frame (frame 1 vs frame 3) and again at the very end of close (frame 77 vs 26). Raster during one open and close roughly doubles (176–197 ms with the lock, 66–110 without, grey, two runs). On grey and white the frost change itself is under 4 luminance levels in software raster, so there the visible part on the Mac is more likely the layer rebuild than the frost (§1.4). | Once cause 1 is fixed the lock has nothing to do: delete it. If cards keep frost, apply the lock only once the scrim is opaque and release it when the scrim starts to close. |
| 5 | Widgets jump when opening tabs and some widgets | **Arrival replays on remount.** `PageBody` adds `glass-arrive` (rise 14 px over 560 ms, `backwards` fill) to every child (`web/src/components/ui/page.tsx`). A Settings tab is a route, so each tab switch remounts the body and the unchanged tab bar drops 14 px and rises again. | Tab list top, sampled every frame after clicking People: 187 → 201 → 187 px over 500 ms; the page title stays at 96. The harness flags every Settings tab switch for this (`bounce`, 14 px). | Animate a module's arrival once, on first entry, not on in-module route or tab changes: keep the Settings frame in a layout route and only animate the outlet's new content, or gate `glass-arrive` on a "first visit this session" flag. |
| 6 | Connections in white mode: shadows cut off harshly and widgets clipped, worse further down | **`glass-collapse` is `overflow: hidden` permanently** (`glass-motion.css` §4), and `CollapsibleContent` uses it. The "Browse by category" sections at the bottom of Connections are collapsibles, so their card shadows and edge rings are cut at the panel's sides and bottom. Only that lower half uses collapsibles, so it gets worse as you scroll. White makes it obvious because the drop shadow is dark on light. | 58 of the 70 widgets on Connections have that panel as their only clipping ancestor (census of every ancestor's overflow, contain, clip-path, mask). Screenshot crop shows the card shadow ending on a hard horizontal line. No other route clips widgets this way in the fresh-install data. | `overflow: hidden` only while the panel animates (`[data-starting-style]`, `[data-ending-style]`), `overflow: visible` when settled; or `overflow: clip` with `overflow-clip-margin: 24px`. 18 other components use the same panel (§2). |
| 7 | "Scrolling after sign-in sometimes flickers"; a whole-page flash after load | **A Ground Shift runs on every load and every sign-in, even when nothing changed,** and its timer is broken. `useAppearanceSync` always calls `setPrefs` with the server copy, which makes a new prefs object, so `AppearanceProvider` runs `apply(…, shift = true)`. The shift puts `transition-property: … !important` on every element. It's meant to last 550 ms, but `--dur-ground` computes to `.5s` in the minified build, `parseFloat` reads 0.5, and the attribute comes off after **50 ms**, which cancels any colour transition mid-way. | Attribute timeline: `data-ground-shift` set 200 ms after load and 1.7 s after sign-in, in both the "server matches" and "server differs" cases; removed 40 to 86 ms later; the computed `--dur-ground` is `.5s`. Setting it restyles all 1,233 elements (5.9 ms, forced, measured once), and removing it does so again. When the server copy differs, the page flips ground with no transition. | Compare before calling `setPrefs`; skip `apply` when the resolved values are equal; read the duration with a parser that handles `s` and `ms` (or hard-code it). |

Ruled out, with evidence: `transition: all` (none in `web/src`), `will-change` (none), SVG filters (none), Electron `transparent` or `vibrancy` on the main window (only the chat popup uses them), main-thread repaint while scrolling (0 paint events during scroll: scrolling is composited), layout shift when opening sheets and popovers (CLS 0), and a scrollbar-width jump from Base UI's scroll lock (it uses `scrollbar-gutter: stable` in Chromium; CLS 0).

**Minimum window size.** Today the window minimum is 800 × 600 (`window.ts`), so "no minimum" isn't quite right: it exists but is far too small. With the current CSS the honest minimum at 100 % zoom is **1200 × 800**, and no window size makes 125 % or 150 % safe. Fix the six CSS issues in §3, then set **`minWidth: 1024, minHeight: 700`** and clamp page zoom to 100–150 %.

---

## 1. Flicker

### 1.1 Frost on every widget

The recipe frosts every face: cards (`glass-face`, 3 px), the hero, the top bar, tab bars and dock (`glass-chrome`, 28 px), the sidebar (`glass-sidebar`, 28 px), floats (`glass-float`, 32 px) and the scrim (10 px). A `backdrop-filter` element must be composited, and on every frame where anything under or inside it changes, the compositor copies the pixels behind it into a texture, blurs and saturates them, then draws the element on top. That's one offscreen render pass per frosted element on screen, every frame of a scroll, drag, resize, hover lift or animation.

Census at 1400 × 900, grey ground:

| Route | Frosted elements (all / on screen) | Frosted share of the viewport | Composited layers | Layers composited for `BackdropFilter` | Layer pixels / viewport |
|---|---|---|---|---|---|
| Connections | 75 / 11 | 0.59 | 85 | 75 | 18.0 |
| Home (fresh install) | 13 / 7 | 0.85 | 20 | 13 | 7.3 |
| Connections, transparency reduced | 0 / 0 | 0 | 14 | 0 | 13.8 |

Measurements (Connections and Home, grey; white follows the same pattern). `base` is the build. `cards off` removes frost from cards only (chrome, sidebar and floats keep it). `all off` is the app's own *Reduce transparency* setting.

| Action | Variant | Render passes / frame | Compositor draw / frame | Frames presented / dropped | rAF median / p95 |
|---|---|---|---|---|---|
| Scroll, Connections | base | 16.9 | 29.8 ms | 98 / 85 | 33.3 / 49.9 ms |
| | cards off | 4.9 | 16.8 ms | 123 / 7 | 16.7 / 16.8 ms |
| | all off | 1.9 | 3.9 ms | 138 / 0 | 16.7 / 16.8 ms |
| Scroll, Home | base | 9.2 | 33.5 ms | 90 / 99 | 33.3 / 50 ms |
| | cards off | 4.7 | 17.8 ms | 137 / 18 | 16.7 / 33.3 ms |
| | all off | 1.0 | 4.4 ms | 151 / 0 | 16.7 / 16.8 ms |
| Resize 1400 → 900 → 1400, 20 px a frame, Connections | base | 10.0 | 19.2 ms | 85 / 109 | 16.7 / 33.4 ms |
| | cards off | 5.3 | 11.7 ms | 82 / 75 | 16.7 / 33.3 ms |
| | all off | 2.0 | 4.1 ms | 104 / 34 | 16.7 / 16.7 ms |
| Hover across 12 cards, Connections | base | 6.3 | 25.4 ms | 12 / 5 | 16.7 / 33.3 ms |
| | all off | 2.0 | 0.9 ms | 5 / 0 | 16.7 / 16.7 ms |
| Open and close Notifications sheet, Connections | base | 5.9 | 26.7 ms | 56 / 22 | 16.7 / 50 ms |
| | all off | 1.9 | 4.2 ms | 51 / 0 | 16.7 / 16.7 ms |

What this says:
- The cost is in the compositor, not React or layout. A resize step costs about 1.4 ms of style, 2.2 ms of layout and 1.6 ms of paint on the main thread; raster is similar in every variant. Only the draw cost moves with frost.
- Frost multiplies the draw cost of every moving frame by about 7. Software compositing exaggerates the absolute numbers, but render passes per frame are the same on the GPU: 17 blurred readbacks per frame at Retina scale, three of them 28 px blurs over the top bar, sidebar and dock.
- In Electron this is what turns "moving things around" into flicker. During a live resize macOS shows the newest frame that's ready; a late frame means a stale or stretched frame, with the window background in the exposed strip (cause 3). During a drag or hover lift the frosted element re-blurs every frame.
- The hover lift (`glass-interactive`: `translate: 0 -1px` plus transitions of the registered light knobs) re-blurs the card for 180 ms per hover.

The frost buys little on most grounds. Cards sit over the fixed ground, never over other content, so the blur only softens the ground under them. On grey, black and white that ground is a smooth gradient: a 3 px blur of it is invisible (the step test in §1.4 measured under 4 luminance levels of change when frost is removed). It only shows on the Dots ground, where it hides the dots inside cards.

**Fix.**
- Cards (`glass-face`, `glass-hero`): no `backdrop-filter`. A translucent fill token (`--g-card` already exists for both modes) with the same rim, groove and drop. On Dots, a fill strong enough to hide the dots, or a ground that cuts the dots out under cards. Design call for Brody, since it changes the recipe's "no fill" rule.
- Sidebar: it sits beside the content, never over it, so its backdrop is the static ground. Drop its frost.
- Keep frost on the top bar, the dock, floats and the scrim: content does pass under those.
- Expected result from the A/B: about 3 frosted layers at rest instead of 13 to 75, and draw cost close to the `all off` row.

### 1.2 Infinite animations inside frosted chrome

`glass-breathe` animates `filter: brightness()` forever. On the bell's unread dot it sits inside the frosted top bar. Idle for 2 s on Connections:

| Unread | Frames drawn | Damage per frame | Render passes / frame | Draw / frame |
|---|---|---|---|---|
| 0 | 1 | n/a | 5 | 19 ms |
| 3 | 92 | the whole viewport | 6.6 | 21 ms |

A 6 px dot makes the compositor redraw the entire window at 46 fps while nothing happens. Every other frame (scroll, resize, hover) then shares the GPU with that loop, and the battery pays for it. There are 20 `glass-breathe` and `glass-sweep` uses in `web/src`.

**Fix.** No infinite animation inside or under a frosted element. Breathe three times and rest, or show a static glow. Add the idle check to the harness (§5): any route at rest must draw 0 frames per second.

### 1.3 Window background colour (Electron)

`createMainWindow()` sets `backgroundColor: "#0a0a0a"`. That's the colour macOS shows before the renderer's first frame and in any part of the window the renderer hasn't painted yet, which during a live resize is the strip a late frame leaves uncovered. None of the grounds match: grey is `#18191d`, black and dots `#030304`, white `#e8e8eb`. With cause 1 making resize frames late, a white-mode resize flashes near-black strips at the right and bottom edges, and a launch in white mode opens on black.

The other window flags are not involved: the main window has no `transparent` and no `vibrancy` (only `desktop/src/main/popup/chat-popup.ts` does).

**Fix.**
- Preload exposes `fos.setWindowBackground(hex)`; `AppearanceProvider.apply()` calls it with the resolved `--g-bg` whenever the ground changes; the main process calls `win.setBackgroundColor()`.
- The main process stores the last value in `userData` and passes it as `backgroundColor` at creation.

### 1.4 The scrim lock

`glass-base.css` §13:

```css
:root:is([data-scrim], :has(.glass-scrim))
  :is(.glass-face, .glass-hero):not(:is([data-glass='float'], [data-glass='float'] *, [data-glass='chrome'], [data-glass='chrome'] *)) {
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}
```

It came from GladOS, where about 200 frosted widgets under a frosted scrim dropped whole frames. The scrim (`.glass-scrim`) mounts with opacity 0 and fades in over 240 ms, so the lock lands while the page is still fully visible. On close, the scrim fades out over 160 ms, then unmounts, and only then does every widget get its frost back. So each modal open and close changes every widget's look twice: once while you can see it clearly, and once after the scrim is gone.

Measurements on Connections, Notifications sheet (a modal Sheet with a scrim, `web/src/app/frame/notifications-inbox.tsx`):
- **DOM:** 69 widgets outside the sheet change `backdrop-filter` when it opens (harness frost probe).
- **Pixels, Dots ground** (animations slowed 10 times, the page left of the sheet's travel): pixels that change and change back, 0.12 % with the lock vs 0.01 % without. The flagged pixels are exactly the dots inside every card: they go sharp, then the scrim blurs them again. The first change lands on the scrim's mount frame (frame 1) with the lock, frame 3 without. On close, the last change is at frame 77 with the lock (the re-frost after the fade) and frame 26 without.
- **Pixels, grey and white:** the frost change is under 4 luminance levels in software raster. On those grounds the lock's visible part on the Mac is more likely the layer rebuild than the frost itself: 69 composited layers, each holding a card's ring and text, are dropped and re-created twice, and raster during one open and close roughly doubles (176–197 ms with the lock, 66–110 without, two runs). A card ring that re-rasters a frame late would read as "widget outlines flicker". That part is inferred, not seen headless; §6 says how to confirm it.
- **What the lock buys:** without it the sheet drops a few more frames (23–27 vs 20–22 of about 75), because every card stays frosted under the scrim. With card frost removed (the `all off` row in §1.1) the sheet drops 0 and the lock has nothing left to do.

**Fix.** With cause 1 fixed, cards aren't frosted and the lock does nothing: delete it and `use-scrim-lock.ts`. If cards keep frost, key the lock on a "scrim is opaque" attribute set on `transitionend`, and clear it when the scrim starts closing (`data-ending-style`), so both changes happen under an opaque scrim.

### 1.5 Arrival replays on remount

`PageBody` clones every child with `glass-arrive` (`gl-rise`: from `translate: 0 14px`, 560 ms, `animation-fill-mode: backwards`). Any remount of a `PageBody` child replays it, even when the content is the same. Settings tabs are routes (`/settings/people`, …), so a tab switch remounts the body: the tab bar the user just clicked drops 14 px and rises back. Sampled every frame after clicking People: 187 → 201 → 187 px over 500 ms, title fixed at 96, 6 animations running. From the code, the same happens wherever a `PageBody` child switches between states, such as Connections' loading grid giving way to the loaded board (not measured: the mock answers too fast to show the loading grid).

**Fix.** Arrive once per module visit: put the module frame (header, tabs) in a layout route that stays mounted, and animate only the outlet's new content; or gate `glass-arrive` on a per-session "arrived" flag keyed by module.

### 1.6 Ground Shift on every load and sign-in

`web/src/lib/appearance-sync.ts` calls `setPrefs(fromFosAppearance(data))` whenever the server copy arrives. `setPrefs` always builds a new object, so `resolved` changes identity and `apply(resolved, true)` runs: `data-ground-shift` goes on `<html>`, and `glass-motion.css` §6 gives **every element** `transition-property: background-color, color, border-color, box-shadow, fill, stroke !important; transition-duration: 500ms !important`.

Timeline of `<html>` attributes:

| Flow | Server copy | `data-ground-shift` set | Removed after | Ground at the end |
|---|---|---|---|---|
| Load `/connections` | same as local | 237 ms | 50 ms | grey |
| Load `/connections` | differs | 209 ms | 52 ms | white |
| Sign in | same as local | 1,672 ms | 40 ms | grey |
| Sign in | differs | 1,761 ms | 86 ms | white |

Two bugs:
- It runs when nothing changed. Each run restyles every element twice (1,233 elements; 5.9 ms for the forced restyle when it's set).
- The timer reads `parseFloat(getComputedStyle(h).getPropertyValue('--dur-ground'))`. The minified CSS turns `500ms` into `.5s`, so this reads 0.5 and removes the attribute after about 50 ms instead of 550. Removing it cancels any colour transition already running, so a real ground change jumps instead of shifting. When the server copy differs from the local one, the page flips ground about 0.2 to 1.7 s after load or sign-in: a whole-page flash.

**Fix.** In `useAppearanceSync`, skip `setPrefs` when the server copy equals the current prefs. In `AppearanceProvider`, skip `apply` when the resolved attributes are unchanged. Parse the duration as a CSS time (`s` or `ms`) or use the token's known value.

### 1.7 Checkerboarding on very fast scroll (not attributed)

At 11,700 px/s (40 wheel steps of 140 px, 12 ms apart), every variant presented some frames with missing content (tiles not rastered yet): Connections 4 with frost, 26 with all frost off, 55 with card frost off. Faster compositing outruns the software rasterizer, so this can't be blamed on frost from headless data. It may be part of "occasional flicker when scrolling" on the Mac; the harness counts it (`framesWithMissingContent`) so it can be tracked on device.

### 1.8 Other defects seen on the way
- Connections' category select shows the raw value `__all` instead of "Every category" (`SelectValue` without a label lookup, `web/src/modules/connections/board.tsx`).
- The chat dock covers the sidebar's user menu below 1184 CSS px wide (§3).

---

## 2. White-mode clipping

Census of every ancestor of every widget for `overflow`, `contain: paint`, `clip-path`, `mask` and `content-visibility`:

| Route | Widgets | Clipped by |
|---|---|---|
| Connections | 70 | 58 by `div[data-slot=collapsible-content].glass-collapse` (overflow hidden / hidden) |
| Chat | 3 | 1 card with its own `overflow: hidden` |
| Blueprint | 3 | 1 by `.bp-sr` (overflow hidden + clip-path, the canvas, intended) |
| Home, Studio, Lab, Funnel, Agents, Skills, Compute, Brain, Usage, Settings | 1–9 each | nothing |

`glass-collapse` (`glass-motion.css` §4) is:

```css
@utility glass-collapse {
  overflow: hidden;
  height: var(--collapsible-panel-height, var(--accordion-panel-height, auto));
  transition: height var(--dur-overlay) var(--ease);
  ...
}
```

`overflow: hidden` is needed only while the height animates, but it stays on. The face drop shadow (`0 8px 18px -8px`) and the 1 px groove ring sit outside the card box, so the panel cuts them on the left, right and bottom. Connections puts "Core" and "Popular" in plain grids and everything in "Browse by category" in collapsibles, which is why it starts part way down and repeats for every category below. In white mode the drop is `rgba(16,16,24,0.22)` on `#e8e8eb`, so the cut is a visible hard line; in dark mode it's dark on dark and mostly hidden. Evidence: a crop of the white-mode screenshot (Appendix B) shows the shadow under the Zendesk and Intercom cards ending on a straight line at the panel's bottom edge.

The same panel is used by `accordion`, `collapsible`, `reasoning`, `tool`, `subagent`, `chain-of-thought`, Settings Setup and People, Studio footage, watch and approval cards, Lab ideas and radar, Agents chats and sheet, the Brain directory, the Funnel journey sheet and the Blueprint inspector. Each will clip shadows the same way once its content has frosted cards near the edge.

**Fix.** Clip only during the animation:

```css
@utility glass-collapse {
  overflow: visible;
  height: var(--collapsible-panel-height, var(--accordion-panel-height, auto));
  transition: height var(--dur-overlay) var(--ease);
  &[data-starting-style], &[data-ending-style] { height: 0; overflow: hidden; }
  &:not([data-open]) { overflow: hidden; }
}
```

or keep clipping but give shadows room with `overflow: clip; overflow-clip-margin: 24px`. Add the harness check "a widget's shadow box is clipped by an ancestor" (§5) so this can't come back.

---

## 3. Narrow windows and zoom

Page zoom `z` on a window `W` px wide lays the page out at `W / z` CSS px, so one sweep over CSS widths answers every zoom: a route that is clean down to `w` CSS px is clean down to `w × z` window px at zoom `z`. Every route was swept from 1400 to 480 CSS px in 40 px steps (5 px steps near the failures), checking: the page scrolling sideways, any element past the right edge (outside scroll containers), card overlap, content spilling out of its card, the top bar's contents leaving the bar, the dock over the sidebar, and the sidebar clipping when the height shrinks. Below 768 CSS px the app switches to its mobile layout (sidebar off-canvas).

| Route | First failure (CSS px) | What breaks |
|---|---|---|
| Every route | below 1184 | The chat dock is centred on the window, not the content column (`fixed inset-x-0 mx-auto`, 720 px wide, `web/src/components/ui/dock.tsx`), so it covers the sidebar's user menu |
| Settings, every tab | 950 | The 8-tab list doesn't wrap or scroll; the whole page scrolls sideways and the right side of every card runs off screen (35 px at 920) |
| Lab | 940 | The toolbar ("Add source / New idea / Log a test / …") doesn't wrap; page scrolls sideways |
| Funnel | 855 | The period segmented control and the "Against the previous period" select don't wrap |
| Brain files, Connections | 810, 800 | The breadcrumb wraps to three lines and leaves the 56 px top bar |
| Connections | 800 | The "Not set up" badge spills 10 px out of its card |
| Brain files | 780 | The upload strip and the Tree / Files / Ask tabs run past the edge |
| Settings and Lab (680 and below), Funnel (600), Brain files (520) | mobile layout | The same overflows come back in the mobile layout |
| Every route | height 780 and below | The sidebar is `overflow: hidden`; its contents need 780 CSS px, so nav items and the user menu are cut |

Apart from the dock and sidebar rows, routes with no failure down to 480 CSS px in the fresh-install data: Home (fresh and `?sample=1`), Chat, Studio, the other Funnel tabs, Agents, Skills, Compute, Brain ask and tree, Usage, Blueprint, Welcome and Login. Studio, Lab and Home with a full library weren't swept; the e2e `studio-widths.spec.ts` covers Studio separately.

What that means for the window today:
- At 100 % zoom the window must be at least **1184 px wide** (dock) and **790 px tall** (sidebar) for every screen to fit; 955 wide if the dock is fixed.
- At 125 % the same screens need 1480 × 990; at 150 %, 1776 × 1185. So no minimum window size can satisfy Brody's "100 % to 150 %" requirement without CSS fixes. The minimum size and the CSS have to change together.

**CSS fixes, in order of reach.**
1. Dock: centre it in the content column (`inset-inline-start: var(--sidebar-width)` when the sidebar is expanded) and cap its width at the column minus 32 px.
2. Sidebar: make the middle (nav) section scroll (`overflow-y: auto`, `min-height: 0`), keep the brand row and the user menu pinned.
3. Tab lists (Settings, Brain, Funnel): horizontal scroll with fade masks, or a "More" overflow menu, below the width that fits.
4. Toolbars and page-header actions (Lab, Funnel): `flex-wrap: wrap`, and move secondary actions into a menu below 960 CSS px.
5. Breadcrumb: one line, `min-width: 0`, truncate the workspace name with an ellipsis, hide the workspace crumb below 900 CSS px.
6. Card header badges: `min-width: 0` on the title, `flex-wrap` on the header so the badge drops under the title.

**Window size.** The fixes have to make every route hold down to 680 × 460 CSS px. Then:
- `minWidth: 1024`, `minHeight: 700` in `window.ts` (today 800 × 600). At 100 % that's 1024 × 700 CSS px with the sidebar; at 125 %, 819 × 560 (still the desktop layout); at 150 %, 683 × 467 (the mobile layout, which fix 3 to 6 make clean).
- Clamp zoom to 1.0–1.5 in the View menu's zoom handlers (`webContents.setZoomFactor`), since 175 % on a 1024 window is 585 CSS px.
- Add the sweep to CI (§5) at 1024 × 700 × {1, 1.25, 1.5}, every route, both modes.

---

## 4. Window chrome and icons

### 4.1 Top bar, traffic lights, drag

`desktop/src/main/window.ts`: `titleBarStyle: "hiddenInset"` on macOS, `trafficLightPosition: { x: 20, y: 5 }`. There is no `-webkit-app-region` anywhere in `web/src` (0 elements with a drag region, measured), so nothing drags the window: with a hidden title bar, only regions the page marks as draggable move it.

Geometry at 1400 × 900 (measured in the page; the light positions are from the Electron options, buttons about 12–14 px with 20 px spacing):

| Element | x | y | Size |
|---|---|---|---|
| Traffic lights (from options) | 20 … ~72 | 5 … ~19 | three buttons |
| Sidebar brand row | 12 | 12 | 208 × 35 |
| Brand mark (the blue square) | 22 | 19 | 20 × 20 |
| "FounderOS" text | 52 | 18 | 79 × 23 |
| Top bar (`header`, sticky) | 232 | 0 | 1168 × 56, centre line at y 28 |

The lights sit on top of the brand mark and the start of the wordmark, and their centre (about y 12) is 16 px above the top bar's centre line (y 28). At y = 5 they're also inside the window's rounded corner on recent macOS, which is the likely reason they look cut off (inferred).

**Fix.**
- `trafficLightPosition: { x: 18, y: 21 }`: the buttons' centre on the top bar's centre line (y 28). Check on the Mac: macOS 26 and later draws larger controls, so adjust y by their height.
- Tell the page it's in the Mac shell before first paint: the preload already exposes `window.fos`; add `platform`, and have the pre-paint script in `index.html` set `data-shell="desktop-darwin"` on `<html>`.
- Under that attribute: the sidebar gets 44 px of top padding so the FounderOS mark sits **below** the lights (Brody's request), and the top strip of the sidebar plus the whole `header` are `-webkit-app-region: drag`, with `button, a, input, select, textarea, [role=button], [role=combobox], [role=tab], [data-no-drag]` inside them set to `no-drag`.
- These are shell rules, so they belong in a new `web/src/styles/shell.css`, not in `fos.css` (tokens only).

### 4.2 The sign-in logo is a blue square

Nothing fails to load. The library's `LoginBlock` draws a placeholder when no mark is passed: `brand.mark ?? <span className="size-8 rounded-[10px] bg-g-accent …" />` (`web/src/components/login.tsx`). The route passes `brand={{ name: 'FounderOS' }}` with no `mark` (`web/src/app/routes/login.tsx`), so the accent colour (Ice, `rgb(159,198,255)` in dark mode) fills a rounded square. The sidebar does the same (`web/src/components/app-shell.tsx`, `brand.mark ?? … bg-g-accent`, called from `web/src/app/frame/app-frame.tsx`). There is also no `web/public/` folder, no favicon file and no `<link rel="icon">` in `web/index.html`.

**Fix.** One `BrandMark` component, the white mark used as a mask and filled with `var(--g-ink)` so it is white on dark grounds and graphite on white without a second asset (house rule: colours are tokens):

```tsx
<span aria-hidden className="block size-8 bg-g-ink [mask:url(/brand/founderos-mark.png)_center/contain_no-repeat]" />
```

Pass it as `brand.mark` in `login.tsx` and `app-frame.tsx`.

### 4.3 The app icon is a plain "F"

`desktop/scripts/generate-icons.js` (`npm run generate:icons`) draws placeholders with node-canvas: a bold Helvetica "F" on a `#111214` rounded tile for `icon.png`, `icon.icns` and `icon.ico`; the same "F" as the 22 / 44 px menu-bar template (`tray-icon.png`, used by `desktop/src/main/popup/chat-popup.ts`). Its header says so: "neutral FounderOS placeholders … Replace them when FounderOS has a real logo". `forge.config.ts` points `packagerConfig.icon` at `./resources/icons/icon`, MakerDMG at `icon.icns`, Squirrel at `icon.ico`, deb and rpm at `icon.png`. The packaged app in `desktop/out/FounderOS-darwin-arm64` carries the "F".

**Real assets found** (read only, nothing copied or written):

| Asset | Where | Size | What it is | Use for |
|---|---|---|---|---|
| `FounderOS app icon.png` | `~/Desktop/FOUNDEROS/Presentables/02 · Brand/current/` | 1254², opaque | The FounderOS mark in white on a full-bleed near-black square | Source for `.icns`, `.ico`, `icon.png`, favicons, apple-touch icon (mask it to Apple's tile: 1024 canvas, 824 tile, 10 % inset, about 22.4 % corner radius) |
| `founderos-mark.png` | same folder | 267², alpha | The mark in white on transparent (the "white icon asset") | Sign-in and sidebar mark, menu-bar template (alpha only) |
| `founderos-mark-dark.png` | same folder | 267², alpha | The mark in black | Not needed if the mark is a mask |
| `founderos-logo.png`, `-dark.png` | same folder | 1665 × 204 | Full wordmark | Not for the app (Brody: icon only) |
| `public/brand/founderos-mark.png` | GladOS `origin/main` | 268 × 201, alpha | The same white mark, trimmed | Same as the 267² mark; GladOS `lib/brand.ts` uses it as the FounderOS brand mark |
| `app/icon.png`, `app/apple-icon.png` | GladOS `origin/main` | 512², 180² | The mark on a rounded black tile, filling the canvas | Next.js favicon and apple-touch icon in GladOS; fine for favicons, too large for the Dock (no inset) |
| `kit/assets/founderos-mark.png` | `~/.claude/skills/founderos-story-sequences/` | 267² | A copy of the mark | none |

Nothing in `~/projects/glassmorphic-components-founderos`. `frontend/static/logo.png` and `osa-logo.png` in this repo are the old OSA sphere, not FounderOS.

**Fix.**
- Copy the two source files into the repo (`desktop/resources/brand/founderos-app-icon.png`, `web/public/brand/founderos-mark.png`). Don't redraw them.
- Rewrite `generate-icons.js` to composite the source instead of drawing an "F": the app tile from `FounderOS app icon.png` clipped to the Apple grid; the tray template from the mark's alpha in black at 22 and 44 px; and the web set (`web/public/favicon-16.png`, `favicon-32.png`, `apple-touch-icon.png` 180 px, `icon-512.png`).
- Add `<link rel="icon" sizes="32x32" href="/favicon-32.png">`, the 16 px one and `apple-touch-icon` to `web/index.html`. The packaged app serves `web/dist` under `app://`, so the same files reach Electron.
- `tests/brand-strings.test.ts` could also assert that `icon.icns` isn't the placeholder (a hash check against the generated file).

---

## 5. A flicker harness for CI

### 5.1 Design

Brody's test requirement (NEXT-SPEC-NOTES §2): click every button, open every popover, sheet, menu and tab in both modes, scroll each page, resize and drag the window, in the browser and the packaged app, and fail on any visible flicker, layout shift, a repaint across the page, or clipped shadows and widgets.

Pixels alone can't tell intended motion (a sheet sliding in, a panel narrowing the page, new tab content rising) from flicker, so the harness combines several probes and only asks pixels the question they can answer.

| Probe | Signal | Fails when | Catches |
|---|---|---|---|
| **Frost** (DOM, exact) | Each widget's computed `backdrop-filter`, before the click and 1.4 s after, outside the opened popup | any widget outside the popup changed | the scrim lock (cause 4) |
| **Bounce** (DOM, per frame) | Top and left of landmarks (page title, page header, tab lists, breadcrumb) every frame for 1.4 s, re-queried by selector so a remount still counts | a landmark ends where it started but went more than 4 px away on the way | arrival replays (cause 5), remount jumps, transient layout |
| **Layout shift** | `layout-shift` entries, including those right after input | sum over 0.01 when the trigger isn't meant to change layout | shifts on open |
| **Pixels** (screencast) | Animations slowed 4 times (`Animation.setPlaybackRate(0.25)`), frames at CSS resolution; per pixel, total luminance change minus the net change; a 1.2 s idle recording masks pixels that move on their own | more than 0.2 % of the page outside the popup (+56 px) and the trigger (+8 px) left and came back by more than 2 × 24 levels. Scored only for non-modal popups opened with no layout change: a modal scrim's blur and dim reverses dark text on light, and layout changes move pixels by design | outline and opacity flashes, frost pops, re-raster flashes |
| **Compositor** (trace) | `PipelineReporter` frames presented with missing content; frames drawn at rest | more checkerboard frames than the route's budget while scrolling; any frame drawn while idle | checkerboarding (§1.7), infinite animations (cause 2) |
| **Clip** (DOM) | For every widget, ancestors with `overflow` other than visible, `contain: paint`, `clip-path` or `mask`, and whether the widget's shadow box fits inside that ancestor (the face drop `0 8px 18px -8px` reaches about 18 px below, 10 px to the sides and 2 px above; the groove ring 1 px all round) | a shadow box is cut | white-mode clipping (cause 6) |
| **Fit** (DOM) | The narrow-window sweep of §3 at 1024 × 700 × zoom 1, 1.25, 1.5 | page scrolls sideways, an element past the edge, cards overlap, content spills out of a card, the top bar's contents leave it, the dock covers the sidebar, the sidebar cuts its items | narrow windows |

Per route and ground (grey and white, plus dots for frost): load, record the idle mask, enumerate triggers (`main` and `header` buttons, tabs, comboboxes; skip destructive names), and for each trigger **reload the route** (state from one click must not leak into the next: the first prototype didn't, and a collapsed sidebar and an open dock spoiled every later trigger), arm the DOM probes, click under the screencast, read the probes, score. Then a traced scroll pass, an idle trace, the clip census and the fit sweep. Failures save every fourth frame and a mask of the flagged pixels.

In the packaged app the same specs run through Playwright's `_electron.launch` with `FOS_HIDE_WINDOW=1`. A window that is never shown is never presented by macOS, so native resize and GPU presentation can't be observed there; run the DOM probes (frost, bounce, layout shift, clip, fit) in Electron, and keep the pixel and compositor probes in browser CI until a trial shows a hidden Electron window's frames are complete enough to score. The native resize flash (cause 3) needs a check that the window's background colour equals the resolved `--g-bg` (`win.getBackgroundColor()` against `getComputedStyle`), not pixels.

### 5.2 Prototype and how reliable it is

Prototype: `harness.vis.ts` with `probe.ts` and `flash.ts` (Appendix A). It covers the frost, bounce, layout-shift, pixel and scroll-checkerboard probes; the clip, fit and idle probes ran as their own specs (§2, §3, §1.2). It ran on Connections, Settings and Agents, grey and white, up to 12 triggers each, twice on the build as it is (`base`), once with every proposed fix applied as CSS (`fixed`: transparency reduced, so no card frost and no lock; `glass-arrive` off), and on the Dots ground with and without the scrim lock.

| Run | Routes × grounds | Triggers | Failed | What failed |
|---|---|---|---|---|
| `base`, run 1 | Connections, Settings, Agents × grey, white | 68 | 24 | Connections: the Notifications sheet (frost, 69 widgets). Settings: all 7 tab switches (bounce, the tab bar 14 px) and the "Write it by hand" dialog (frost, 3). Agents: Notifications, Broadcast and Add agent (frost, 7 each). The same on both grounds. |
| `base`, run 2 | the same | 68 | 24 | Identical, trigger by trigger and reason by reason |
| `base`, Dots | Connections, Settings | 23 | 9 | The same failures as on grey |
| scrim lock off only | Connections, Agents × grey, Dots | 44 | 0 | none: every frost failure on those routes was the lock |
| `fixed` (every proposed fix, as CSS) | Connections, Settings, Agents × grey, white | 68 | 0 | none |
| planted flash (positive control for the pixel probe: cards outside an opened menu dim to 55 % and back over 240 ms) | Connections, Agents × grey, white | 44 | 16 | All 8 menu and popover opens caught by the pixel probe (the planted flash), plus the 8 frost failures already known |

How reliable it is:
- **The DOM probes are exact and repeatable.** 68 of 68 verdicts matched between two runs, 0 false positives across 68 triggers once the causes were removed, and removing one cause (the lock) removes exactly its failures.
- **The pixel probe has no false positives where it is scored, and it sees a real flash.** It was scored on the 12 non-modal popups the routes have (the workspace menu, the Appearance and Timezone popovers): 0.0000 in every base and fixed run. The planted flash was caught on all 8 opens, at 0.33 % to 1.27 % of the page: 1.7 to 6 times the 0.2 % threshold. The margin is smallest on Agents in white (fewer cards, light on light), so 0.2 % is about as high as the threshold can go. The Dots-ground experiment in §1.4 separates the lock at 0.12 % vs 0.01 %.
- **Checkerboard counts are noisy.** Connections in white had 8 missing-content frames in run 1 and 2 in run 2 at the same scroll; the fixed run had 0. Gate it as a budget per route, not a zero, until it runs on GPU raster.
- **What the first version got wrong.** Without a reload between triggers, and with pixels scored on every trigger, it flagged 6 of 15 Connections triggers for intended motion (the sidebar toggle, the chat dock, the in-flow sheet panel, collapsibles) and carried a collapsed sidebar and an open dock into every later trigger. Hence the reload per trigger and pixels on overlays only.
- **What it doesn't cover yet.** Triggers are the first 12 visible buttons, tabs and comboboxes on the first screen. It doesn't open nested menus, hover-only surfaces (tooltips, hover cards), drags or keyboard paths, and names can collide (Settings' Notifications tab hides the bell). About 50 s per route and ground at 12 triggers; the reload per trigger dominates.

### 5.3 Turning it into CI

- Put it in `web/tests/visual/` as its own Playwright project (`workers: 1`, never in parallel with the e2e run: it measures frames).
- Gate on the DOM probes (frost, bounce, layout shift, clip, fit) and the idle check from day one: they are exact. Track checkerboard frames as a per-route budget.
- Run the pixel probe as a report for two weeks, then gate it at 0.2 % once its false positives on every route are known.
- Budget: about 1 minute per route and ground at 12 triggers; 24 routes × 2 grounds is about 50 minutes, so shard by route on CI.

---

## 6. What to confirm on the Mac

The headless runs can't show the native window. With a build that has the fixes, check on Brody's machine (a visible window, his call):
1. Live-resize a white-mode window by its corner: no dark strip at the edges (cause 3).
2. Open and close Notifications on Connections with three unread: no outline flash (causes 2 and 4).
3. Chrome's own counter: DevTools → Rendering → *Frame Rendering Stats*, then scroll Connections and resize the window. Compare today's build with the fixed one; expect close to 60 fps after cause 1.
4. Traffic lights centred on the top bar at the chosen `y`, logo below them, the top bar drags the window, its buttons still click.

---

## Appendix A. Probe files

The probe files lived in the worktree, which was removed after the run, so they are listed here with the condensed code the spec needs (Playwright specs, `web/tests/visual/`, config `visual.config.ts`: `testMatch: /.*\.vis\.ts$/`, `workers: 1`, baseURL 5390, 1400 × 900, device scale 2, API on a dead port through `FOS_E2E_API_URL`).

| File | What it does |
|---|---|
| `probe.ts` | `boot()` (mock API, workspace, appearance before first paint, layout-shift, rAF and `<html>` attribute observers), `frostCensus()`, `layerCensus()` (CDP `LayerTree` and compositing reasons), `traced()` and `summarise()` (PipelineReporter states, damage, render passes, draw, raster, style, layout, paint) |
| `flash.ts` | `screencast()` (CDP screencast at a slowed animation rate), `flicker()` (luminance leaves-and-returns score with idle mask, region and exclusions), `saveMask()` |
| `motion.vis.ts` | Census, scroll, resize, hover under trace × `base`, `reduced`, `noface` |
| `overlay.vis.ts` | Notifications sheet open and close under screencast and trace × `base`, `nolock`, `reduced` × grey, white, dots |
| `clip.vis.ts` | Clipping-ancestor census and scrolled screenshots |
| `layout.vis.ts`, `topbar.vis.ts`, `height.vis.ts` | Width and height sweeps |
| `gshift.vis.ts`, `tabs.vis.ts`, `idle.vis.ts`, `chrome.vis.ts` | Ground Shift timeline, tab bounce, idle redraw, chrome geometry and the sign-in mark |
| `harness.vis.ts` | The CI harness prototype (§5) |

Condensed from the prototype:

<details>
<summary>Slowed screencast and the pixel score</summary>

```ts
// Frames at CSS resolution while animations run 4x slower, so no state is shorter than a frame.
const cdp = await page.context().newCDPSession(page);
cdp.on('Page.screencastFrame', (f) => { frames.push(PNG.sync.read(Buffer.from(f.data, 'base64'))); cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); });
await cdp.send('Animation.enable');
await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.25 });
await cdp.send('Page.startScreencast', { format: 'png', maxWidth: viewport.width, everyNthFrame: 1 });
// ... click, wait 1.4 s ...
await cdp.send('Page.stopScreencast');

// Per pixel: total luminance variation minus net change. A fade or a slide scores ~0;
// something that leaves and comes back (a flash, a frost pop, a blinking ring) scores high.
const T = 24; // luminance levels
for (let k = 1; k < frames.length; k++)
  for (let p = 0; p < n; p++) { const l = lum(frames[k], p); tv[p] += Math.abs(l - prev[p]); prev[p] = l; }
for (let p = 0; p < n; p++) {
  if (outsideRegion(p) || inExcludedRect(p) || idleMask[p]) continue; // popup + 56 px, trigger + 8 px, idle movers
  considered++;
  if (tv[p] - Math.abs(prev[p] - first[p]) > 2 * T) flagged++;
}
const fail = flagged / considered > 0.002;
```
</details>

<details>
<summary>Frost and bounce probes (run in the page)</summary>

```ts
const POPUP = '[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-slot=popover-content], [data-slot=sheet-content], [data-slot=dialog-content], [data-slot=select-content], [data-slot=dropdown-menu-content], [data-slot=tooltip-content], [data-slot=toast], .glass-scrim';
const LANDMARKS = ['main h1', 'main [data-slot="page-header"]', 'main [data-slot="tabs-list"]', 'main [role="tablist"]', 'header [data-slot="breadcrumb"]'];

// arm, just before the click
const frost = new Map([...document.querySelectorAll('.glass-face, .glass-hero')].map((el) => [el, getComputedStyle(el).backdropFilter]));
const track = {};
(function tick() {
  for (const sel of LANDMARKS)
    document.querySelectorAll(sel).forEach((el, i) => {
      if (el.closest(POPUP)) return;
      const r = el.getBoundingClientRect();
      const t = (track[`${sel}#${i}`] ??= { ys: [], xs: [] }); // by selector: a remount is the same landmark
      t.ys.push(r.top); t.xs.push(r.left);
    });
  if (!done) requestAnimationFrame(tick);
})();

// read, 1.4 s after the click
const frostChanged = [...frost].filter(([el, before]) => el.isConnected && !el.closest(POPUP) && getComputedStyle(el).backdropFilter !== before).length;
const bounced = Object.values(track).filter(({ ys, xs }) => {
  const moved = Math.abs(ys.at(-1) - ys[0]) > 1 || Math.abs(xs.at(-1) - xs[0]) > 1; // moved for good: layout, not a bounce
  return !moved && Math.max(...ys.map((y) => Math.abs(y - ys[0])), ...xs.map((x) => Math.abs(x - xs[0]))) > 4;
}).length;
```
</details>

<details>
<summary>Compositor signals from a trace</summary>

```ts
await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'loading', 'cc', 'viz'] });
// ... scroll, resize, or idle ...
const { traceEvents } = JSON.parse((await browser.stopTracing()).toString());
const frames = traceEvents.filter((e) => e.name === 'PipelineReporter' && e.ph === 'b').map((e) => e.args.frame_reporter).filter((r) => r && r.state !== 'STATE_NO_UPDATE_DESIRED');
const dropped = frames.filter((r) => r.state === 'STATE_DROPPED').length;
const checkerboard = frames.filter((r) => r.state.startsWith('STATE_PRESENTED') && (r.has_missing_content || r.checkerboarded_needs_raster || r.checkerboarded_needs_record)).length;
const damage = traceEvents.filter((e) => e.name === 'DirectRenderer::DrawFrame ProcessForOverlays').map((e) => e.args.root_damage_rect); // "x,y WxH" per drawn frame
const passesPerFrame = traceEvents.filter((e) => e.name === 'DirectRenderer::DrawRenderPass').length / damage.length;
```
</details>

## Appendix B. Evidence images

Captured during the run (scratch, not committed): the Connections card shadows cut at the collapsible panel's bottom edge in white mode; the Dots-ground flicker masks with and without the scrim lock (the lock's mask lights up exactly the dots inside every card); the sign-in card with the accent square; Settings at 920 CSS px with the tab bar pushing the page off screen and the dock over the sidebar's user menu; the top bar breadcrumb wrapping out of the bar at 800 CSS px.
