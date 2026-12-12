# W03 Visual quality

Version 1.0, written 2026-11-23. Phase P1, except the gap-closing probes, the hidden-window frame trial and the GPU runs (P2). Binding: `spec/v2/SPEC.md` §0 (run rules 2, 4, 5 and 9 above all), §3.4, §5, §7 step 4, §12 CR12. Where this file and the master disagree, the master wins and this file gets fixed.

Inputs: `spec/NEXT-SPEC-NOTES.md` §2, all of `research/v2/05-visual-defects.md` (root causes with their A/B numbers, the clip census, the narrow-window sweep, the harness prototype in Appendix A). Aligned with `W02-shell.md` (window background, the six layout fixes, minimum size), `W05-agents.md` (avatar marker), `W06-brain.md` (perf-gl, the Brain stage), `W10-content-lab.md` and `W12-demo.md` (users of the harness).

Paths are from the repo root. Line numbers are from `8b08ac6`. "Headless" numbers are from research 05: headless Chromium 159 on this Mac, software compositing, 1400 × 900 at device scale 2, grey ground unless stated. Read their ratios, not their milliseconds, as GPU truth; W03-32 and W03-31 measure the GPU.

---

## 1. Purpose and intent

FounderOS stops flickering, stops clipping, and gets a test that proves it on every route, in both modes, in the browser and the packaged app, in every phase gate from P1. The seven causes research 05 found are fixed at their root, most of them in the kit, so the build files exact library requests and fixes only what is FounderOS's own. The harness turns the research prototype into CI with measured budgets, a self-test that proves each probe can see a defect, and a list of what it still can't see.

**In Brody's words** (`spec/NEXT-SPEC-NOTES.md` §2, as recorded):
- "Moving things around in the Electron app flickers a lot: dragging, resizing the window, moving widgets. The cause isn't known yet, so find it first."
- "Scrolling after sign-in sometimes flickers."
- "Opening Notifications, and some widgets, makes widget outlines flicker and sometimes the whole page."
- White mode: "Several widgets render wrongly, and some flicker. On Connections, scrolling down cuts shadows off harshly and clips widgets, worse the further down you go."
- The test: "Click every button and open every popover, sheet, menu and tab, in both dark and white modes. Scroll each page, and resize and drag the window, in the packaged Electron app as well as the browser. Fail on any visible flicker: outline or opacity flashes, layout shift, or a frame repaint across the page. Clipped shadows and clipped widgets on long scrolling pages also fail."

**What is fact and what is inferred.** Causes 1, 2 and 4 to 7 are measured with A/B runs. Cause 3 (the window background) is from code and colours plus cause 1's late frames, because a hidden window can't show it. That the scrim lock's visible flicker on grey and white is a layer rebuild, not the frost itself, is inferred (research 05 §1.4). M-01 and M-02 (§6) confirm both on the Mac.

---

## 2. What it owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/tests/visual/**` (new) | The harness: `visual.config.ts`, `routes.ts`, `crawl.ts`, `probes/*.ts`, the `*.vis.ts` specs, `budgets.json`, `known-failures.json`, `collapsibles.expected.json`, `serve-dist.mjs`, `report.ts`, `gpu/*.gl.spec.ts` (P2) |
| `desktop/tests/electron/packaged/visual.spec.ts` (new, FounderOS-added in an upstream area) | The packaged run |
| `scripts/fos/visual-repeat` (new) | Two runs, one verdict diff |
| `web/src/lib/appearance-sync.ts` | W03-07's FounderOS half |
| `web/tests/unit/{appearance-sync,pagebody-children,known-failures,exclusions}.test.ts` (new) | Unit proofs and the ratchet |
| `web/tests/e2e/connections-select.spec.ts` (new) | W03-08 |
| `web/package.json` | One script, `test:visual` |

**Declared touches outside those folders:**

| File | The change, and nothing else | Phase |
|---|---|---|
| `web/src/modules/settings/frame.tsx` | The keyed `SettingsBlock` moves inside a stable wrapper (W03-05). Lands before W02-12's `className` on the same file | P1 |
| `web/src/modules/connections/board.tsx` | The category select's label (W03-08); the collapsible interim `className` on `ConnectionsBlock` (W03-06) | P1 |
| Any module file where `pagebody-children.test.ts` finds a keyed or swapped direct child of `PageBody` | One wrapper element, nothing else (W03-05) | P1 |
| `web/playwright.config.ts` (W06's `perf-gl` project) | `testMatch` gains `tests/visual/gpu/**/*.gl.spec.ts` (W03-32), after W06-01 lands | P2 |
| `BLOCKERS.md`, `BUILD-LOG.md`, `research/v2/parity/visual/` | Library-request rows; gate rows; the Dots before and after pair (W03-01) | P1 |

**Must not touch:**
- The glass library repo (requests only, run rule 2) and every kit file here: `web/src/components/ui/**`, every file in `web/src/components/`, `web/src/hooks/` and `web/src/lib/` that carries the library's copyright line (`app-shell.tsx`, `notifications.tsx`, `connections.tsx`, `settings.tsx`, `use-scrim-lock.ts`, `utils.ts` among them), `web/src/styles/glass-base.css`, `glass-motion.css`. `fos.css` holds tokens only and isn't a back door: the face sets `--gl-frost` and `--gl-sat` on the element itself (`glass-base.css:503-508`), so no `:root` token can turn its frost off.
- W02's shell (`shell.css`, `web/src/app/shell/**`, Electron main and preload), W16's layout harness (`web/tests/e2e/layout/harness/**`), W06's engine (`web/src/graph/scene/**`), module screens beyond the declared touches, and `~/projects/glados`.

---

## 3. Root causes: who fixes what, and the measured proof

Ranked by impact, as research 05 ranks them. Every "today" number is research 05's; every budget is a measured "after" row from the same research, so nothing here is a guess unless marked provisional.

| # | Cause | Fixed by | Owner | Proof |
|---|---|---|---|---|
| 1 | Frost (`backdrop-filter`) on every widget: 75 frosted layers on Connections, one offscreen render pass each per frame | L-W03-1 | kit | W03-01, W03-02 |
| 2 | The bell's breathing unread dot keeps the whole window redrawing at rest | L-W03-2 | kit | W03-03 |
| 3 | The window background is a fixed `#0a0a0a` that matches no ground | **W02-18** (specified once, there) | FounderOS | W02-18's tests; M-01 on the Mac |
| 4 | The scrim lock re-frosts 69 widgets twice per modal open and close | L-W03-3 (after L-W03-1) | kit | W03-04 |
| 5 | `PageBody`'s arrival replays when a child remounts (Settings tabs jump 14 px) | W03-05 now, L-W03-5 for the general case | both | W03-05 |
| 6 | `glass-collapse` is `overflow: hidden` for good, cutting shadows (58 of 70 widgets on Connections) | L-W03-4; interim on Connections | kit, interim FounderOS | W03-06 |
| 7 | Ground Shift runs on every load and sign-in, and its timer reads `.5s` as 0.5 | W03-07's sync half now; L-W03-6 for the provider | both | W03-07 |
| (§1.8) | Connections' category select shows `__all` | W03-08 | FounderOS | W03-08 |
| (§1.7) | Checkerboarding on very fast scroll, not attributed | budgets only | measured | W03-15, W03-32 |
| (§3) | Six layout failures at narrow widths and zoom | **W02-10 to W02-15** | mostly FounderOS | W03-17 gates every route |

**The ratchet.** A failure that waits on a library request is listed in `web/tests/visual/known-failures.json` (probe, route, ground, trigger, request id, `BLOCKERS.md` row). The gate tolerates exactly those entries. Any other failure fails the gate, and an entry that no longer fails also fails the gate until it's deleted (W03-21). So waiting on the kit never hides a new defect.

**Stopgap for Brody today.** Settings → Appearance → Reduce transparency is the "all off" variant research 05 measured (0 dropped frames on scroll, resize, hover and the sheet). It is an honest user setting, available now, while L-W03-1 is with the library.

---

## 4. Items

The harness's terms: a **route** is every route in the route tree (24 today); **both modes** is the grey and white grounds; an **overlay trigger** is one whose result is a new element matching the popup selector (dialog, alertdialog, menu, listbox, popover, sheet, select, dropdown, tooltip, toast, scrim); **at rest** is after every finite animation has finished (`document.getAnimations()`, at most 3 s) plus 500 ms. "Min sizes" are W02's: 1024 × 700, 931 × 636, 819 × 560 and 683 × 467 CSS px.

### 4.1 Root-cause fixes

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W03-01 | **Frost only on floating layers** (cause 1). When L-W03-1 lands, install the kit at its tag. Real `backdrop-filter` remains only on the top bar (`[data-slot=app-topbar]`), the dock (`[data-slot=dock]`), sticky `data-glass="chrome"` bars, everything inside a popup, the scrim, and elements carrying the kit's opt-in for content that really moves underneath (W06's orb and pills over the Brain canvas) | `web/tests/visual/frost-scope.vis.ts`, every route, grey, white, black and dots, at rest: every element whose computed `backdrop-filter` isn't `none` is in that set; the count at rest is ≤ 3, or the route's `budgets.json` entry where its workstream names each element (W06 §5: `/brain` ≤ 6). Connections: frosted elements 75 → ≤ 3, layers composited for `BackdropFilter` 75 → ≤ 3 (`LayerTree`); Home: 13 → ≤ 3. On the Dots ground, the luminance standard deviation inside each card's empty area is ≤ the value measured on today's frosted cards (baseline stored before the install), so the dots stay hidden. Screenshot pair `research/v2/parity/visual/dots-card--before.png` and `--after.png` for Brody | P1 | L-W03-1 |
| W03-02 | **Compositor budgets once frost is scoped.** Gate on render passes per frame and dropped frames (counts, which don't depend on the machine); report milliseconds. The budget is research 05's "cards off" row, measured with frost still on the sidebar, top bar and dock, so the fix (which also drops the sidebar's) must beat it; the target is the "all off" row | `web/tests/visual/motion.vis.ts`, grey and white, each pass as research 05 defines it. Gate values in §5.3 (Connections scroll: 16.9 → ≤ 4.9 passes per frame and 85 → ≤ 7 dropped; Home scroll: 9.2 → ≤ 4.7 and 99 → ≤ 18; resize: 10.0 → ≤ 5.3 and 109 → ≤ 75; hover and the sheet provisional). Numbers to `test-results/visual/motion.json` and a `BUILD-LOG.md` row per gate | P1 | W03-01 |
| W03-03 | **No infinite loop at rest, and none inside frosted chrome** (cause 2). When L-W03-2 lands, the bell dot breathes 3 times (3 × 2.4 s) and rests | `web/tests/visual/idle.vis.ts`: Connections with 3 unread (mock), at rest plus 7.5 s: frames drawn in 2 s 92 → ≤ 1, and no frame whose damage is the whole viewport. Every route, 0 unread and 3 unread: ≤ 1 frame in 2 s at rest, except damage inside an avatar (W03-20) or inside a budgeted stage (§5.4) | P1 | L-W03-2 |
| W03-04 | **The scrim lock goes** (cause 4). With cards unfrosted it has nothing to do; L-W03-3 deletes it and `use-scrim-lock.ts` | Frost-change probe on the Notifications sheet on Connections: widgets outside the sheet whose `backdrop-filter` changes 69 → 0. `overlay.vis.ts`: raster during one open and close 176–197 ms → ≤ 110 ms (the no-lock run measured 66–110); on the Dots ground, pixels that leave and come back 0.12 % → ≤ 0.01 % | P1 | L-W03-3 |
| W03-05 | **Arrival once per module visit** (cause 5). FounderOS half, now: in `modules/settings/frame.tsx` the keyed `<SettingsBlock key={active}>` is `PageBody`'s direct child, so every tab switch remounts it and the kit re-applies `glass-arrive`; it moves inside a stable `<div>`, which takes the arrival once. The same wrapper goes wherever the audit finds a keyed or conditionally swapped direct child of `PageBody` (Connections' loading grid giving way to the board, by code reading). Kit half: L-W03-5 makes `PageBody` animate only children present at its first mount | vitest `pagebody-children.test.ts` parses every `.tsx` under `web/src` with the TypeScript compiler: 0 direct children of `<PageBody>` with a `key` prop or a conditional expression (today ≥ 1: `settings/frame.tsx:35`). Bounce probe (W03-12): the tab list on every Settings tab switch, 187 → 201 → 187 px today, moves ≤ 1 px over 1.4 s, on both grounds (14 failures today → 0) | P1 | L-W03-5 for the general case only |
| W03-06 | **Shadows and widgets stop being clipped by collapsibles** (cause 6). L-W03-4 makes `glass-collapse` clip only while it animates. Interim on Connections, the one route research measured: a `className` on `ConnectionsBlock` that makes its open, settled collapsible panels `overflow: visible`, if the kit's cascade lets it win; if it doesn't, no interim, and the cases sit in the ratchet | `web/tests/visual/collapsibles.vis.ts` opens every closed collapsible and accordion panel on every route, then runs the clip probe: Connections in white 58 → 0 widgets with a cut shadow box; across the 19 users listed in `collapsibles.expected.json` (§5.6), 0 cuts in both modes; the test fails if a listed user isn't found, so coverage can't drop silently. During the height transition the panel still computes `overflow: hidden` (sampled at the midpoint) | P1 | L-W03-4 |
| W03-07 | **Ground Shift only on a real change, for its full length** (cause 7). FounderOS half: `useAppearanceSync` doesn't call `setPrefs` when the server copy equals the current prefs (compared field by field after `normalisePrefs`). Kit half, L-W03-6: `apply()` skips unchanged attributes and reads `--dur-ground` as a CSS time | vitest `appearance-sync.test.ts`: an equal server copy makes 0 `setPrefs` calls; a different one makes 1. Mode probe (W03-19): load `/connections` and sign in, server copy equal: `data-ground-shift` is never set over 3 s (today set at 237 ms and 1,672 ms). Server copy different: set once, removed after 550 ± 60 ms (today 40 to 86 ms; this half waits on L-W03-6 and sits in the ratchet until then) | P1 | L-W03-6 for the timer |
| W03-08 | **Connections' category select shows its label.** `board.tsx` renders `SelectValue` without a label lookup, so it shows `__all`. It passes the item label (the kit `Select`'s own API) | `web/tests/e2e/connections-select.spec.ts`: on load the trigger reads "Every category"; after picking a category it reads that category's name; `__` never appears in any select trigger's text on any route (checked by the crawler, W03-10) | P1 | |

### 4.2 The harness

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W03-09 | **Its own Playwright config**, `web/tests/visual/visual.config.ts`, two projects: `visual-dom` (frost, bounce, layout shift, clip, fit, mode timing; 4 workers) and `visual-frames` (pixels, compositor, idle, resize; 1 worker, because it measures frames). It builds its own production bundle (`vite build --outDir dist-visual`, then `vite preview --port 5390 --strictPort --host 127.0.0.1`), never the dev server. The API points at a dead port (`FOS_E2E_API_URL=http://127.0.0.1:8899`) and is answered by the e2e mocks in `web/tests/e2e/mocks/`. Headless bundled Chromium, 1400 × 900, device scale 2. `npm run test:visual` runs both, after the e2e run and never beside it. `routes.ts` lists every route with its mock params | vitest `web/tests/visual/routes.test.ts`: the route list equals the route tree minus test-only routes (`/__kg-spike`), so a new route can't be skipped. `npm run test:visual -- --list` shows one test per route × mode × probe | P1 | |
| W03-10 | **The trigger crawler**, `crawl.ts`, exported so W12's live-server crawl (W12-23) uses the same code. Per route and mode: every visible `button`, `[role=tab]`, `[role=combobox]`, `[role=switch]`, `[aria-haspopup]`, `summary` and `[data-slot$=trigger]` in the top bar, sidebar, dock and `main`, found on the first screen and after each viewport-height scroll step. No cap (the prototype stopped at 12). Triggers are keyed by role, accessible name and landmark, so the bell and Settings' Notifications tab don't collide. Names matching `/delete\|remove\|revoke\|disconnect\|sign out\|reset\|archive\|deactivate\|cancel subscription/i` or marked `data-destructive` are skipped and listed. **The route reloads before every trigger**, so no state leaks (the prototype's first version carried a collapsed sidebar and an open dock into every later trigger) | vitest `crawl.test.ts` on a fixture page: finds every planted trigger, skips the destructive ones, keys two same-named triggers apart. `report.json` per route: triggers enumerated, exercised, skipped (with names); gate requires exercised + skipped = enumerated | P1 | W03-09 |
| W03-11 | **Frost-change probe** (exact, DOM). Each `.glass-face`, `.glass-hero` and `[data-glass]` element's computed `backdrop-filter`, before the click and 1.4 s after, outside the opened popup | Fails when any one changed. Prototype: 69 of 69 Notifications changes found, 0 false positives across 68 triggers once causes were removed. Gated in both modes on every overlay trigger | P1 | W03-10 |
| W03-12 | **Bounce probe** (exact, DOM). Top and left of the landmarks (`main h1`, `[data-slot=page-header]`, `[data-slot=tabs-list]`, `[role=tablist]`, `[data-slot=breadcrumb]`, `[data-slot=app-topbar]`) every animation frame for 1.4 s, re-queried by selector so a remount still counts | Fails when a landmark ends within 1 px of where it started but went more than 4 px away on the way. Prototype: 7 Settings tab switches per mode caught at 14 px, identical across two runs | P1 | W03-10 |
| W03-13 | **Layout-shift probe.** `layout-shift` entries for 1.4 s after the click, including those flagged as after input | Fails when the sum exceeds 0.01 on an overlay trigger (overlays must not move the page). Not scored on in-flow triggers (tabs, collapsibles, the sidebar toggle), which move layout by design; the bounce probe still scores them | P1 | W03-10 |
| W03-14 | **Pixel probe.** CDP screencast at CSS resolution with animations slowed to 0.25 (`Animation.setPlaybackRate`). Per pixel: total luminance change minus net change; a 1.2 s idle recording masks pixels that move on their own (by measurement, not by marking; the idle probe separately fails a route with unexpected motion, so the mask can't hide one). Excluded: the popup plus 56 px, the trigger plus 8 px, avatars (W03-20) | Fails when more than **0.2 %** of the considered pixels change by more than **2 × 24 = 48 levels** and come back. Scored on non-modal overlay triggers opened with no layout change, and on mode switches (W03-19); not on modal scrims, which legitimately reverse dark text on light. Report-only from P1; gated from the first gate after two consecutive full runs show 0 unexplained flags (expected P2) | P1 | W03-10 |
| W03-15 | **Compositor probe** (trace: `PipelineReporter`, `DirectRenderer::DrawFrame` damage, render passes). Scroll pass: top to bottom and back in 120 px wheel steps 16 ms apart (about 7,500 px/s). Idle pass: 2 s at rest. Fast fling (140 px every 12 ms, about 11,700 px/s): report-only in software raster | Scroll fails when frames presented with missing content exceed the route's budget (§5.4: default 8, the worst the prototype saw on the base build). Idle fails at more than 1 frame drawn in 2 s, or any frame whose damage is the whole viewport, except damage inside an avatar or a budgeted stage (§5.4) | P1 | W03-09 |
| W03-16 | **Clip probe** (exact, DOM), at load, after every trigger and at every scroll step. For each widget, every ancestor with `overflow` other than visible, `contain: paint`, `clip-path` or `mask`. The widget's shadow extents come from its computed `box-shadow` (offset, blur and spread per side; the face drop `0 8px 18px -8px` reaches about 18 px below, 10 px to the sides, 2 px above; the groove 1 px) | Fails when (a) the widget's border box is inside the ancestor's clip rect but its shadow box is cut by more than 1 px, or (b) its border box is cut by more than 1 px by an ancestor that is not a scroll container, with no transformed element between them. Scrolled-off content passes (a scroll container), and so do pan and zoom stages (a transformed layer), so Blueprint's `.bp-sr` canvas passes by rule, not by name (W08-24) | P1 | W03-10 |
| W03-17 | **Fit probe** (exact, DOM), every route, both modes, at the min sizes; shared helpers in `probes/fit.ts` that W02's `min-size.spec.ts` imports | Fails on any of: document `scrollWidth − clientWidth` > 0; an element past the right edge by > 1 px outside a scroll container; two widgets overlapping by > 1 px (neither containing the other, neither in a popup); content past its widget's padding box by > 1 px; a top-bar child outside the bar; dock ∩ sidebar > 0 px²; a nav item that can't be scrolled into view. Research 05 §3's failures (dock below 1184, Settings 950, Lab 940, Funnel 855, breadcrumb 810/800, badge 800, Brain 780, sidebar height 780) must all pass after W02-10 to W02-15 | P1 | W02-10 to W02-15 for green |
| W03-18 | **Resize probe.** Viewport 1400 → 1024 → 1400 wide at 20 px a frame (`setViewportSize` per frame), traced and screencast | Fails when dropped frames or render passes exceed §5.3's resize row, or any `<canvas>` shows a blank frame: its region ≥ 98 % one colour in a frame while the frames before and after aren't (the check W06-04 relies on for `/brain`) | P1 | W03-15 |
| W03-19 | **Mode-switch probe.** Grey ↔ white through the app's own appearance setting, and the load and sign-in timelines of W03-07 | DOM: `data-ground-shift` never set when nothing changes; on a real change, present for 550 ± 60 ms. Pixels: leave-and-return score ≤ 0.2 % over the whole page during the shift (a smooth shift scores about 0; a card that lags and flashes doesn't) | P1 | W03-14 |
| W03-20 | **Avatar exclusion, exactly as CR12 says.** Elements matching `[data-agent-avatar]` (W05's marker) and their descendants: masked from the pixel probe (box + 2 px); their damage ignored by the idle check; never landmarks. Nothing else in the harness is excluded by marking | vitest `exclusions.test.ts` scans `web/tests/visual/**` and finds exactly one selector passed to any mask or ignore function: `[data-agent-avatar]`. The self-test (W03-22) proves a loop inside the marker passes and the same loop outside it fails | P1 | W05 marker (P5) for real avatars |
| W03-21 | **The ratchet**, `known-failures.json`: each entry names its probe, route, mode, trigger, library request and `BLOCKERS.md` row | vitest `known-failures.test.ts`: every entry cites a request id and a `BLOCKERS.md` row that exists. The gate fails on a failure not in the file, and on an entry that didn't fail in this run (stale) | P1 | |
| W03-22 | **Self-test with planted defects** (`selftest.vis.ts`). Each plant is injected by the test (`page.addStyleTag` or `addInitScript`), never built into the app. Table in §5.5: a flash, a frost pop, a bounce, a shift, a clipped shadow, an idle loop, an overflow, a blank canvas frame, and the avatar controls. Plus the negative control: the unplanted build | Each probe catches its plant on 100 % of the planted cases; the pixel plant scores ≥ 0.3 % on every one (the prototype caught 8 of 8 at 0.33 % to 1.27 %, so 0.2 % is about as high as the threshold can go); the unplanted run has 0 failures outside `known-failures.json`. Runs in every gate, before the real routes | P1 | W03-11 to W03-20 |
| W03-23 | **The packaged run** (`desktop/tests/electron/packaged/visual.spec.ts`): Playwright `_electron.launch` of the packaged app, `FOS_HIDE_WINDOW=1`, `webContents.setBackgroundThrottling(false)` set from the test. Under D9 the page comes from its server, so the test starts `serve-dist.mjs` (`web/dist` plus `/health`) on a free loopback port as `FOUNDEROS_API_URL`, and answers `/api/**` with the e2e mocks through `context.route`. DOM probes (frost change and scope, bounce, layout shift, clip) on every route, both modes; the fit probe at the real zoom factors 1.0, 1.1, 1.25 and 1.5 on a 1024 × 700 content size. Pixels and the compositor stay in the browser until W03-30 says otherwise. The window-background check is W02-18's | The spec's own guard: `requestAnimationFrame` fires ≥ 50 times a second in the hidden window, else the bounce probe falls back to 16 ms polling and the report says so. Verdicts per route in `test-results/visual/packaged.json`; the same verdicts as the browser for every DOM probe on every route (differences are listed and fail) | P1 (built); gated from P2 with §7 step 5 | W02-19, W02-22 |
| W03-24 | **Repeatability.** `scripts/fos/visual-repeat` runs `test:visual` twice on one build and diffs the two `report.json` files | DOM verdicts identical trigger by trigger (the prototype: 68 of 68); pixel verdicts identical, scores within ± 0.05 percentage points; both runs' checkerboard counts within budget; idle verdicts identical. A `BUILD-LOG.md` row at P1, and again whenever a file under `web/tests/visual/probes/` changes; the coordinator's phase check looks for a row newer than the last probe change | P1 | W03-09 to W03-22 |
| W03-25 | **In the gate.** §7 step 4 runs `npm --prefix web run test:visual` after the e2e run, in a clean worktree; the self-test first, then every route. Failures save every 4th frame and the flagged-pixel mask under `test-results/visual/` | Wall time on the gate machine ≤ 30 min for the browser harness and ≤ 15 min for the packaged run, recorded per gate in `BUILD-LOG.md` with the counts (routes, triggers, failures, known failures). Above budget, the item isn't done until it's back under | P1 | W03-24 |

### 4.3 Closing the prototype's gaps

| Gap | Closed by |
|---|---|
| Only the first 12 triggers, first screen only; names colliding | W03-10 |
| Hover-only surfaces (tooltips, hover cards) | W03-26 |
| Nested menus | W03-27 |
| Keyboard paths | W03-28 |
| Drags of widgets inside the page | W03-29 |
| Pixels and compositor in the packaged app | W03-30 (a trial; until it passes, DOM probes only there) |
| GPU raster (checkerboarding, real frame times) | W03-32, and M-03 on the Mac |
| Dragging and live-resizing the native window, the window background, the traffic lights | Not testable headless or hidden: M-01 and M-04 on the Mac |

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W03-26 | **Hover-only surfaces.** Every `[data-slot=tooltip-trigger]` and `[data-slot=hover-card-trigger]` is hovered for 700 ms, then left, under the same probes as a click | `hover.vis.ts`: frost change 0, bounce 0, layout shift ≤ 0.01, pixels ≤ 0.2 % (once gated). Coverage in `report.json`: hovered = enumerated per route | P2 | W03-10 |
| W03-27 | **Nested menus.** Every `[role=menuitem][aria-haspopup]` inside an open menu is opened, to depth 3 | `menus.vis.ts`: the same probes on each submenu open; coverage opened = enumerated | P2 | W03-10 |
| W03-28 | **Keyboard paths.** Tab through every focusable on each route (up to 200 stops), Enter or Space on each tab and popup trigger, Esc on each open popup | `keyboard.vis.ts`: the probes on every Enter, Space and Esc; every stop shows a focus indicator (computed `outline` or `box-shadow` not `none`); Esc closes every popup it opened (0 left open) | P2 | W03-10 |
| W03-29 | **Drags inside the page.** Every `[draggable=true]`, `[data-slot=resizable-handle]` and the kit's draggable items (Blueprint nodes, calendar events, the sidebar's width handle) dragged 120 px over 30 frames, then dropped | `drag.vis.ts`: bounce 0 on landmarks that aren't dragged; dropped frames ≤ 2 of 30; pixels outside the dragged item ≤ 0.2 %; coverage dragged = enumerated | P2 | W03-10 |
| W03-30 | **Hidden-window frame trial.** In the packaged app, CDP screencast and tracing on the hidden window, on Connections, Settings and Agents in both modes, the same triggers as the browser | Pass: pixel verdicts match the browser's 100 % with scores within ± 0.05 pp, and frames presented ≥ 90 % of the browser's for the same pass. Then pixels and the compositor join W03-23. Fail: the result and why go in `BUILD-LOG.md`, and the packaged app keeps DOM probes only (research 05 §5.1's limit) | P2 | W03-23 |

### 4.4 The Mac and the GPU

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W03-31 | **Brody's Mac checks** M-01 to M-06 (§6): the window background on live resize, the outline flicker on grey and white, frame rates on the real GPU, the traffic lights and the drag, the app icon, hover and scroll on grey and white. Each needs a visible window, so Brody runs them, on his word, never an agent | One `BUILD-LOG.md` row per check: date, macOS version, build (commit), pass or fail, the measured numbers each check asks for. A failed check reopens its item (W02-08, W02-18, W03-01 to W03-04) | P1 | W02-22, W03-01 to W03-07 |
| W03-32 | **The perf checks on the GPU**, hosted by W06's `perf-gl` project (Chrome with the GPU, W06-01's SwiftShader guard): `web/tests/visual/gpu/{scroll,resize,hover,sheet}.gl.spec.ts` replay W03-02's passes with vsync on (60 Hz) | Connections and Home scroll, resize, hover across 12 cards, the Notifications sheet open and close: frame time p95 ≤ 16.7 ms; dropped frames ≤ 1 %; render passes per frame within §5.3's gate values; checkerboard frames at 7,500 px/s = 0 (research 05: gate at zero once on GPU raster); the 11,700 px/s fling reported, with a budget set from the first GPU run. Results in `test-results/visual/gpu.json` and a `BUILD-LOG.md` row per gate from P2 | P2 | W06-01 |

**Count:** 32 items, W03-01 to W03-32. P1: W03-01 to W03-25 and W03-31 (26 items). P2: W03-26 to W03-30 and W03-32 (6 items). Six root-cause items wait on a library request (W03-01, 02, 03, 04, 06 and the timer half of 07), with their failures held in the ratchet meanwhile.

---

## 5. Design

### 5.1 One harness run, per route and mode

1. Load the route (mocks, fresh install unless the route's fixture says otherwise), wait until at rest.
2. Idle pass: trace 2 s (W03-15). Record the 1.2 s idle mask (W03-14).
3. Frost scope (W03-01), clip census (W03-16).
4. For each trigger from the crawler: reload, wait until at rest, arm the DOM probes, start the screencast (frames project only), click, wait 1.4 s, read and score.
5. Scroll pass under trace, with the clip census at each step.
6. Resize pass (frames project), fit sweep (dom project), mode switch.

Grey and white run everything. Black and dots run frost scope and clip only (DOM, cheap): dots is where frost shows, and black is the darkest drop shadow.

### 5.2 Signals and thresholds

| Probe | Signal | Fails when | Gated |
|---|---|---|---|
| Frost change | computed `backdrop-filter` outside the popup, before and 1.4 s after | any widget changed | P1 |
| Frost scope | every element with `backdrop-filter` at rest | outside the allowed set, or above the route's count (3 by default) | P1, ratchet until L-W03-1 |
| Bounce | landmark top and left per frame, 1.4 s | net ≤ 1 px and excursion > 4 px | P1 |
| Layout shift | `layout-shift` sum, 1.4 s | > 0.01 on an overlay trigger | P1 |
| Pixels | per-pixel total minus net luminance change, playback 0.25 | > 0.2 % of considered pixels beyond 48 levels | report P1; gate after two clean runs |
| Scroll checkerboard | frames presented with missing content | above the route's budget (§5.4) | P1 |
| Idle | frames drawn in 2 s at rest; damage rects | > 1 frame, or any full-viewport damage, outside avatars and budgeted stages | P1 |
| Clip | shadow box and border box against clipping ancestors | a cut > 1 px (rules in W03-16) | P1 |
| Fit | the min-size sweep | any of W03-17's checks | P1 |
| Resize | trace and screencast while the viewport steps | above §5.3's resize row, or a blank canvas frame | P1 |
| Mode switch | `data-ground-shift` timeline; pixels | set on a no-op; on a change outside 550 ± 60 ms; pixels > 0.2 % | P1 (timer half in the ratchet until L-W03-6) |

### 5.3 Compositor budgets (headless, this Mac, 1400 × 900 at scale 2)

Gate on the counts; milliseconds are reported. "Today" is research 05's base build; the gate is its "cards off" row; the target is its "all off" row.

| Pass | Measure | Today | Gate (≤) | Target |
|---|---|---|---|---|
| Scroll, Connections | render passes / frame | 16.9 | 4.9 | 1.9 |
| | frames dropped | 85 of 183 | 7 | 0 |
| | rAF median | 33.3 ms | 16.8 ms | 16.7 ms |
| Scroll, Home | render passes / frame | 9.2 | 4.7 | 1.0 |
| | frames dropped | 99 of 189 | 18 | 0 |
| Resize 1400 → 900 → 1400, 20 px a frame, Connections | render passes / frame | 10.0 | 5.3 | 2.0 |
| | frames dropped | 109 | 75 | 34 |
| Hover across 12 cards, Connections (provisional: research has no "cards off" row) | render passes / frame | 6.3 | 4.0 | 2.0 |
| | frames dropped | 5 | 2 | 0 |
| Notifications sheet open and close, Connections (provisional, same reason) | render passes / frame | 5.9 | 5.0 | 1.9 |
| | frames dropped | 22 | 11 | 0 |

Provisional rows become measured × 1.25 after the first P1 run with W03-01 in, and never looser than the values above. The GPU versions are W03-32's.

### 5.4 Per-route budgets (`budgets.json`)

| Budget | Default | Set how |
|---|---|---|
| Scroll checkerboard frames, 7,500 px/s pass | 8 per route | From two P1 runs per route: max × 1.5, rounded up, never above 8. Research saw 8 and 2 on Connections in white on the base build, and 0 on the fixed run |
| Frosted elements at rest | 3 | Raised only where a workstream spec names each frosted element: `/brain` ≤ 6 (W06 §5: orb, ask pill, OE chip, plus top bar, dock and the docked pill) |
| Idle frames at rest | ≤ 1 in 2 s | Exception by stage (see below), never by element |

**Stages with intended idle motion.** W06's Brain stage drifts and breathes at rest by design (D5, W06-40), W07's Skills tree runs on the same engine, and W10's creator network moves (W10-28). For those routes only, `budgets.json` names the stage element from that workstream (`/brain` and `/skills`: the engine's stage; `/lab`: the network card), and idle frames are allowed when every frame's damage lies inside that stage's box plus 2 px and no frame's damage is the whole viewport. Every other probe applies inside the stage unchanged. This is a damage budget, not an exclusion; CR12 needs the coordinator's word that it fits (§10 note 1). Changes to `budgets.json` go in the gate's `BUILD-LOG.md` row.

### 5.5 Self-test plants (W03-22)

| Plant (test-injected) | Probe | Must |
|---|---|---|
| Cards outside an opened menu or popover dim to 55 % and back over 240 ms | pixels | catch 100 % of non-modal overlay opens on Connections and Agents, both modes, each ≥ 0.3 % |
| Every `.glass-face` drops its frost while a popup is open | frost change | catch 100 % of overlay triggers |
| The tab list replays a 14 px rise on every tab switch | bounce | catch all Settings tab switches |
| A 40 px block inserted above `main` when a popup opens | layout shift | catch 100 % of overlay triggers |
| `overflow: hidden` on every card's parent | clip | ≥ 1 failure per affected card |
| An infinite `filter: brightness()` loop on a 6 px dot in the top bar | idle | fail the route (≥ 40 frames in 2 s, full-viewport damage) |
| An element 1,100 px wide in `main` | fit | fail at every min size |
| A canvas cleared for one frame during the resize pass | resize | fail |
| The idle-loop dot inside `[data-agent-avatar]` | idle, pixels | pass |
| The same dot on an element without the marker | idle | fail |
| No plant, on the build with every available fix | all | 0 failures outside `known-failures.json` |

### 5.6 The 19 users of `glass-collapse` (W03-06)

Kit components: `accordion`, `collapsible`, `reasoning`, `tool`, `subagent`, `chain-of-thought`, and the `connections` block's "Browse by category" sections. FounderOS screens: Settings Setup and People; Studio footage, watch and approval cards; Lab ideas and radar; Agents chats and sheet; the Brain directory (deleted by W06-38 in P2, and removed from the list in that commit); the Funnel journey sheet; the Blueprint inspector. `collapsibles.expected.json` records each with its route and selector.

---

## 6. What needs Brody's Mac (W03-31)

Headless Chromium composites in software, and a hidden Electron window is never presented by macOS, so these can't be measured by the build. Each check needs a visible window, so Brody runs it when he chooses. Use the P1 packaged build (W02-22), started against the local stack with `make fos-app-packaged` (W02-21), unless the check says `make fos-app`. Record each result as a `BUILD-LOG.md` row.

**M-01 Window background on live resize** (cause 3, W02-18)
1. Run `make fos-app-packaged`.
2. Settings → Appearance → Ground: White.
3. Drag the window's bottom-right corner in fast circles for 5 s, out to nearly full screen and back to the smallest size the window allows.
4. Pass: no dark strip ever appears at the right or bottom edge. Repeat on Grey: any strip is the ground's own colour, never black or white.
5. Quit with the ground on White. Reopen: the window is white from the first frame, never black.
Record: pass or fail per ground, macOS version.

**M-02 Notifications outline flicker** (causes 2 and 4)
1. Have at least 3 unread notifications (the bell shows its dot). If there are none, run the check anyway and record "0 unread".
2. Go to Connections on Grey. Click the bell, wait for the sheet, press Esc. Do it 5 times, watching the cards to the left of the sheet.
3. Pass: no card outline or ring blinks, dims and returns, or redraws; the page only dims smoothly under the sheet.
4. Repeat on White.
5. Close the sheet and leave the window untouched for 10 s, watching the bell's dot: it breathes 3 times and then rests (after L-W03-2).
Record: pass or fail per ground, unread count.

**M-03 Frame rate on the real GPU** (causes 1 and 4)
1. `make fos-app`. In the window, press Cmd+Option+I, then Cmd+Shift+P, type "Show Rendering", press Enter, and tick **Frame Rendering Stats**.
2. Go to Connections. Scroll top to bottom with the trackpad at a normal speed for 5 s, then note the meter's frame rate and the share of dropped or partial frames.
3. Drag the window's corner for 5 s and note the same two numbers.
4. Open and close Notifications 3 times and note them again.
5. Pass: during the scroll and the sheet, the frame rate is at least 95 % of the display's refresh rate (57 on a 60 Hz screen, 114 on a 120 Hz ProMotion screen) with no more than 3 % dropped or partial; during the resize at least 85 %.
Record: the six numbers and the display's refresh rate. If an older build is at hand, record the same numbers from it for comparison.

**M-04 Traffic lights, the logo and the drag** (W02-07, W02-08, W02-17)
1. Packaged app, sidebar expanded, zoom at 100 % (Cmd+0).
2. Take a screenshot of the top-left corner (Cmd+Shift+4, drag over it). In Preview, with the Inspector, measure: the lights' vertical centre and the top bar's vertical centre (half its height). Pass: within 2 screenshot px (1 point) of each other; all three buttons fully inside the window's rounded corner; the FounderOS mark below the buttons with visible space between them.
3. Measure one button's height in points and record it. If it isn't 14, W02-08's `buttonHeight` changes to it.
4. Drag the window by empty space in the top bar, then by the top strip of the sidebar: it moves both times. Click each top-bar control (sidebar toggle, chat dock toggle, bell, search): each works on the first click.
5. Cmd+= three times: the zoom stops at 150 % and the lights stay on the top bar's centre line at each step. Cmd+- three times: it stops at 100 %.
6. Collapse the sidebar: the breadcrumb starts clear of the lights.
Record: pass or fail per step, the button height.

**M-05 The app icon** (W02-02, W02-05, W02-22)
1. Open the P1 DMG from `desktop/out/make/`, drag FounderOS to Applications, and start it from there with the stack up. Look at its icon in the DMG's window, Finder's Applications folder (and Get Info), the Dock, the Cmd+Tab switcher, and the menu-bar item.
2. Pass: the real FounderOS mark everywhere, never the "F"; in the Dock, switcher and Finder it fills the standard rounded tile and isn't shown shrunk inside a grey fallback tile; the menu-bar mark follows the menu bar's light or dark appearance.
Record: pass or fail per place, macOS version. A grey fallback tile triggers W02's Q-W02-2.

**M-06 Hover and scroll on grey and white** (causes 1 and 6)
1. Packaged app, Connections, Grey. Move the pointer slowly across 12 cards, then scroll to the bottom of the page and back.
2. Pass: no card ring or outline flashes on hover or scroll; the shadows under the cards in "Browse by category" are soft all the way round, with no straight cut-off line.
3. Repeat on White, where a cut shadow shows most.
Record: pass or fail per ground.

---

## 7. Library requests

Logged in `BLOCKERS.md` while they wait, each with the items it blocks. The text in quotes is what goes to the library session.

**L-W03-1 Frost only where content passes underneath.** Blocks W03-01, W03-02, and in practice W03-04.
"Today every face is frosted. `glass-face` sets `backdrop-filter: blur(var(--gl-frost)) saturate(var(--gl-sat))` with `--gl-frost: 3px` on the element itself (`glass-base.css:503-508`), and `glass-sidebar` uses `--gl-blur-strong` (`:715-718`). On a page of 75 cards that is 75 layers composited for BackdropFilter and one offscreen render pass per frosted element on every frame of a scroll, resize, hover or animation (research 05 §1.1: 16.9 render passes per scroll frame and 85 of 183 frames dropped; with frost off, 1.9 and 0). Please:
1. Stop setting `backdrop-filter` on `glass-face`, `glass-hero`, `glass-sidebar`, and on `glass-chrome` when the element is neither sticky nor fixed (in-flow tab bars and toolbars). Keep their rim, groove, drop, shade and pool light exactly as they are.
2. Pre-bake their frost, as the FounderOS Glass video pack does ('frost pre-baked, never backdrop-filter'). On the grey, black and white grounds the face draws no frost layer at all: a 3 px blur of those smooth grounds changes under 4 luminance levels (research 05 §1.4). On the dots ground the face hides the dots inside it with a static layer that costs no render pass per frame: a pre-blurred dot texture aligned with the ground, or a dots-only `--g-card` fill. Which one is your call; show Brody the before and after pair, since it touches the recipe's 'no fill' rule.
3. Keep real `backdrop-filter` on: the sticky top bar (`app-topbar`), the fixed `dock`, sticky chrome bars (the settings save bar), every float (popover, menu, select, combobox list, tooltip, hover card, sheet, dialog, alert dialog, drawer, toast) and the scrim.
4. Add an explicit opt-in for a face that really sits over moving content (a `glass-frost` utility and a `frost` prop on `Card`). FounderOS's Brain orb and pills over the WebGL canvas will use it.
5. Keep `data-transparency='reduced'` and `prefers-reduced-transparency` working as today.
Acceptance, on your preview pages (FounderOS rechecks it in W03-01 and W03-02): every element with a computed `backdrop-filter` other than `none` is one of item 3's surfaces, inside a float, or carries item 4's opt-in; a page of 75 cards at rest has at most 3 layers composited for BackdropFilter; the new face differs from today's frosted face by at most 2 % mean absolute pixel difference on grey, black and white (the video pack measured 0.87 % for its pre-baked frost); the hover lift (`glass-interactive`) re-blurs nothing."
**Interim: none.** No token can switch the face's frost off (it is set on the element, `:503-508`), and per-card classes can't reach the cards inside kit blocks (Connections' 70 widgets are inside `ConnectionsBlock`). Hand-patching hundreds of call sites would be a fork by another name (run rule 5). Until it lands, the failures sit in the ratchet and Brody has Reduce transparency (§3).

**L-W03-2 Finite loops at rest.** Blocks W03-03.
"`glass-breathe` (`gl-breathe`, `--loop-breathe` 2.4 s, `infinite`, `glass-motion.css:252-254`) and `glass-sweep` (`:216-228`) run forever. The bell's unread dot (`app-shell.tsx:210`, `notifications.tsx:139`) sits inside the frosted top bar and makes the compositor redraw the whole window 46 times a second at rest: 92 frames in 2 s idle with 3 unread, 1 with none (research 05 §1.2). Please:
1. Add a finite form, `glass-breathe-3`: 3 cycles, then rest on the keyframes' end state, as `glass-sweep-once` already does for the sweep. It runs again when its element's state changes (a new unread).
2. Use it, or a static glow, wherever a loop runs at rest: the bell dot (`app-shell.tsx:210`, `notifications.tsx:139`), the unread row dot (`notifications.tsx:104`), `badge`, `blob`, `rings`, `tick-strip` and `timeline-strip`. (`avatar` is left alone: CR12 treats avatar motion as intended.)
3. Keep an infinite loop only while the process it shows is running (`skeleton` while loading, indeterminate `progress`, a running `tool` or `subagent` step), and never inside `data-glass='chrome'` or `data-glass='float'`.
Acceptance: the shell preview with 3 unread, idle for 2 s after 7.5 s, draws at most 1 frame and no frame whose damage is the whole viewport."
Interim: none (the dots are kit markup).

**L-W03-3 Remove the scrim lock.** Blocks W03-04. Do it after L-W03-1.
"`glass-base.css` §13 (`:root:is([data-scrim], :has(.glass-scrim)) :is(.glass-face, .glass-hero):not(…)` with `backdrop-filter: none !important`, around lines 880-887) and `hooks/use-scrim-lock.ts` turn every page widget's frost off at the scrim's first frame, while the scrim is still transparent, and back on after it unmounts. Every modal open and close changes every widget's look twice and rebuilds 69 composited layers on a 70-card page; raster during one open and close roughly doubles (176–197 ms with the lock, 66–110 without; research 05 §1.4). With L-W03-1 in, cards aren't frosted and the lock does nothing, so please delete both. If L-W03-1 can't come first: key the lock on a 'scrim is opaque' attribute set on the scrim's `transitionend`, and clear it when the scrim gets `data-ending-style`, so both changes happen under an opaque scrim. Acceptance: opening and closing a modal sheet over 69 cards changes no card's computed `backdrop-filter`."
Interim: none.

**L-W03-4 Collapsibles clip only while they animate.** Blocks W03-06 outside Connections.
"`glass-collapse` keeps `overflow: hidden` for good (`glass-motion.css:177-186`), so every shadow and groove ring inside an open collapsible or accordion panel is cut on its sides and bottom: 58 of the 70 widgets on a connections page (research 05 §2). Please make it `overflow: visible` when open and settled, and `overflow: hidden` only on `[data-starting-style]`, `[data-ending-style]` and when closed; or `overflow: clip` with `overflow-clip-margin: 24px` (the face drop reaches 18 px below and 10 px to the sides). It covers `accordion`, `collapsible`, `reasoning`, `tool`, `subagent`, `chain-of-thought` and the `connections` block's category sections. Acceptance: an open panel holding cards flush with its edges cuts no card's shadow box (drop `0 8px 18px -8px`, groove 1 px) in white or dark, and the panel still clips during its height transition."
Interim: W03-06's `className` on Connections, if the cascade lets it win.

**L-W03-5 `PageBody` arrives once.** General case of W03-05; FounderOS's wrapper covers the measured case meanwhile.
"`PageBody` clones every direct child with `glass-arrive` (`page.tsx:59-63`; `gl-rise`, 14 px over 560 ms, `backwards`), so a child that remounts later (a keyed child, a loading grid swapped for the loaded content) rises again while its neighbours stay put. Please animate only the children present at the `PageBody`'s first mount; children mounted later appear without the rise (or with at most a 150 ms opacity fade), unless the caller asks with an `arrive` prop. Acceptance: in a preview where a keyed `PageBody` child changes key, no element's top moves more than 1 px over the next 1.4 s."

**L-W03-6 `AppearanceProvider`: no shift when nothing changes, and the full shift when something does.** Blocks the timer half of W03-07.
"In `components/ui/appearance.tsx:83-90`: (1) `apply()` does nothing, and sets no `data-ground-shift`, when the resolved attributes equal the ones already on `<html>`; (2) the shift's length reads `--dur-ground` as a CSS time, so `.5s` and `500ms` both mean 500 ms. The minified build turns `500ms` into `.5s`, `parseFloat` reads 0.5, and the attribute comes off after about 50 ms, cutting every colour transition mid-way; using the token's value directly also works; (3) `setPrefs` with values equal to the current ones keeps the same object, so dependants don't re-run. Acceptance: loading a page whose stored prefs equal the server's never sets `data-ground-shift`; a real ground change keeps it for 550 ± 50 ms."

W02's requests (L-W02-1 to L-W02-4: the dock, tab overflow, Connections badges, possibly the sidebar) are in `W02-shell.md` §6.

---

## 8. Upstream and Electron files touched

W03 changes no upstream file. One FounderOS-added file lands in an upstream area and goes into `docs/founderos/CHANGES.md`'s "Files FounderOS added in upstream areas" in the same commit: `desktop/tests/electron/packaged/visual.spec.ts`. Everything else is under `web/` and `scripts/fos/`, FounderOS's own areas.

---

## 9. Environment

| Variable | Default | Item |
|---|---|---|
| `FOS_VISUAL_PORT` | 5390 (e2e uses 5399, `layout` 5398, `perf-gl` 5395) | W03-09 |
| `FOS_E2E_API_URL` | `http://127.0.0.1:8899` in the visual config, a dead port | W03-09 (existing variable) |

No secrets, and no paid service: everything runs on mocks (run rule 3).

---

## 10. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| **The biggest fix is in another session's hands** (L-W03-1) | Flicker stays in the build until the kit ships it | Exact acceptance in the request; failures held in the ratchet, not hidden; Brody has Reduce transparency now. The P1 tag can go out with W03-01 in `BLOCKERS.md` (master §5, "the run continues") |
| **Frost removal changes the look on Dots** | The recipe's "no fill" rule bends on one ground | The library's choice, a before and after pair for Brody (W03-01), and the luminance check that dots stay hidden |
| **Headless numbers are software compositing** | Budgets don't map one to one to the GPU | Gate on counts (render passes, frames dropped), report milliseconds; W03-32 and M-03 measure the GPU |
| **Removing frost raises checkerboarding in software raster** (research 05 §1.7: 4 frames with frost, 26 to 55 without, at 11,700 px/s) | The fast fling would fail a strict budget after the fix | The fling is report-only in software; the gated pass is 7,500 px/s, where the fixed prototype run had 0; GPU raster gates it at 0 (W03-32) |
| **Pixel-probe false positives** on routes the prototype never scored | Spurious gate failures | Report-only until two clean full runs; the self-test pins the 0.2 % threshold from both sides |
| **Run time** (about 1 min per route and mode at 12 triggers in the prototype; full enumeration is more) | Slow gates | DOM probes on 4 workers, frames on 1; pixels only on non-modal overlays; the 30 min budget is an item (W03-25), not a hope |
| **Hidden Electron windows throttle `requestAnimationFrame`** | The bounce probe misses frames in the packaged run | `setBackgroundThrottling(false)` from the test, a rAF-rate guard, and a polling fallback named in the report (W03-23) |
| **The ratchet becomes a dumping ground** | Real failures parked indefinitely | Every entry needs a library request and a `BLOCKERS.md` row; stale entries fail the gate (W03-21) |
| **Engine canvases (Brain, Skills, Lab) move at rest** | The idle check would fail them, or an exclusion would weaken it | Stage damage budgets named by their own specs (§5.4), pending the coordinator's word on CR12 |

---

## 11. Open questions, with the defaults this spec builds on

| # | Question | Default |
|---|---|---|
| Q-W03-1 | On the Dots ground, cards without frost: a pre-blurred dot texture or a dots-only fill? | The library's call, shown to Brody as a pair; the build accepts either if W03-01's checks hold |
| Q-W03-2 | An interim for L-W03-1? | None (§7 gives the reasons). Brody can use Reduce transparency meanwhile |
| Q-W03-3 | Idle motion on the Brain, Skills and Lab stages against CR12's "avatars only" | Stage damage budgets named by each workstream (§5.4); the coordinator confirms or rules otherwise |
| Q-W03-4 | When the pixel probe starts gating | After two consecutive full runs with no unexplained flag, expected P2. If not clean by P3, the coordinator decides, with a `BLOCKERS.md` row |
| Q-W03-5 | Which grounds run which probes | Grey and white everything; black and dots frost scope and clip only |
| Q-W03-6 | Which trigger names count as destructive | W03-10's list; anything else is clicked, against mocks only |
| Q-W03-7 | When Brody runs M-01 to M-06 | After the P1 packaged build. Until then the P1 gate row lists them as pending, which doesn't block the tag |
| Q-W03-8 | Harness time budget | 30 min for the browser harness, 15 min for the packaged run, on the gate machine |

---

## 12. Notes for the coordinator: conflicts found

1. **CR12 against the engine canvases.** CR12 says the harness excludes avatars, and only those. W10-28 asks for an "animated-region allowance" for the creator network and breakouts chart, and W06's Brain moves at rest by design (drift, the 8 s orb breathe, particles: W06 §6.4, W06-40), as will W07's Skills tree. Research 05's idle rule ("any route at rest draws 0 frames") would fail all three. This spec keeps CR12 literally for exclusions (W03-20) and handles the stages with per-route damage budgets (§5.4) that every other probe still runs inside. It needs a ruling: either that budgets of this kind fit CR12, or that W06, W07 and W10 stop their idle loops, which contradicts D5.
2. **W06's frosted layers.** W06 §5 counts up to 12 blurred layers on `/brain`, including "the section faces in view". After L-W03-1, section faces (cards) aren't frosted, so W06's number drops; the orb, ask pill and OE chip over the canvas use L-W03-1's opt-in. W06 §5 should name its at-rest frosted elements so `budgets.json` can hold `/brain` ≤ 6.
3. **Master §4's W03 row** lists "responsive fixes down to the minimum size". Master §5 and W02 build them in W02 (W02-10 to W02-15); W03-17 gates them on every route. The master's row should drop the phrase (W02 note 1 says the same).
4. **The packaged app's "no visible flicker"** (master §3.4, done list) is proven in the packaged run by DOM probes plus the Mac checks, not by pixels, until W03-30's trial passes. Dragging and live-resizing the native window can't be tested by any automated run; M-01 and M-04 are the proof.
5. **W12-23** reuses "W03's click-everything crawler" against a live server. W03-10 exports `crawl.ts` with no dependency on the mocks.
6. **W05-08** asks for "transform-only loops inside `[data-agent-avatar]`" to count as motion. CR12 and W03-20 exclude any motion inside the marker, which covers it.
7. **W06-04** relies on "the W03 flicker harness passes on `/brain`" for no blank frame on resize. W03-18's blank-canvas check is what makes that testable.
8. **Window background** is specified once, in W02-18, as the brief asked.
