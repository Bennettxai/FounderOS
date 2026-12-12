# P Apps and modules

Version 1.1, written 2026-12-10 and revised 2026-12-11 against SPEC §12 (CR40 to CR59) and CONTRACTS v1.1. Phase P1 for the drawer, the registry, every manifest, module windows, routing and the Home widgets. P4 for the two shareable module pages (they need M's guest routes). The research items R-P1 and R-C3 may run in any phase, and their write-ups are due by P6. Binding: `spec/v3/SPEC.md` §0, §3, §6, §8, D49, D52 and D53; `spec/v3/CONTRACTS.md` K2, K5.5 and K8. Where this file and the master disagree, the master wins and this file gets fixed.

Inputs: Brody's brief (`research/v3-canvas/README.md`: "apps, which will have a drop down into the pre existing modules like studio … all future additional modules will go here and people can add their own"), `spec/v3/SCAFFOLD.md` §8 and §10, `research/v3-canvas/01-miosa-canvas.md` §2.1 and §2.2 (MIOSA's 23 module tiles, "one screen of a module … that can open directly or inside a tile"), `research/v3-miosa/ui/work-app.md` §0.1 and §1.2, and the 2.1 code: `web/src/app/nav.ts`, `web/src/app/routes/**`, `web/src/modules/home/home.tsx`, `desktop/backend-go/internal/founderos/platform/modules.go`.

Paths are from the repo root. Code facts are from `4abd823d`'s tree as read on 2026-12-10.

---

## 1. Purpose

Apps is where every module lives once Work replaces Home (D49). One rail entry opens a drawer that lists the modules, finds them by name, pins them to the rail, and opens each one as a page or as a window on the canvas, or by dragging it there. Behind the drawer sits a module registry: one checked-in manifest per module (K8), served by Go, with a static check that a manifest grants nothing its module doesn't use. That registry is also the plug for modules people add later (D52), which 2.2 researches but doesn't build.

**What is fact and what is inferred.** The module list, routes and Home sections below are read from the code. The memory and connection arguments in §6 are standard browser behaviour (6 HTTP/1.1 connections per host; a same-origin iframe boots its own copy of the app); P-15 measures the real numbers.

---

## 2. What it owns, and what it must not touch

**Owns** (creates or edits). Every path here is public-safe (SPEC run rule 2). The private modules are marked in their manifests (§4.3), not here.

| Path | What |
|---|---|
| `desktop/backend-go/internal/founderos/modules/**` (new) | `registry.go`, `handlers.go`, `available.go`, `pins.go`, `props.go`, `guest_content.go`, `manifests/*.json` (15 files, embedded with `go:embed`) and their tests |
| `desktop/backend-go/internal/database/migrations/345_fos_app_pins.sql` (new) | Pins (§12) |
| `docs/founderos/openapi/modules.yaml` (new) | The HTTP contract (§13) |
| `web/src/modules/apps/**` (new) | `drawer.tsx`, `drawer-model.ts`, `search.ts`, `api.ts`, `pins.ts`, `drag.ts`, `apps-page.tsx`, `window/module-window.tsx`, `window/environment.tsx`, `window/cover.tsx`, `reserved.tsx`, `widgets/home-widgets.tsx`, `widgets/map.ts` |
| `web/src/app/routes/home.tsx`, `web/src/app/routes/apps.tsx` (new) | Home moved to `/home`; the Apps list as a page |
| `web/src/app/routes/index.tsx` | Becomes the `/` redirect to the landing (§7) |
| `web/src/modules/home/**` | A `variant="widget"` on the cards and `SectionCard` (§8). No other change |
| `web/tests/e2e/apps/**`, `web/tests/unit/apps-*.test.ts(x)`, `web/tests/unit/module-permissions.test.ts`, `web/tests/fixtures/apps/**` (new) | Proofs |
| `contracts/conformance/src/k8.ts`, `contracts/conformance/test/k8.test.ts` (new) | The K8 checks for the runner (the coordinator owns the runner itself) |
| `research/v3-canvas/07-user-modules.md`, `research/v3-canvas/08-whatsapp.md` (new) | R-P1 and R-C3 |

**Declared touches outside those folders** (one condition or one line each):

| File | The change, and nothing else | Phase |
|---|---|---|
| `web/src/app/routes/__root.tsx` | Inside a module window (`useWindowEnv()` set) the root renders only `<Outlet />`, never the frame | P1 |
| `web/src/app/frame/phone/use-phone.ts` | `usePhone()` and `isPhoneNow()` return false inside a module window | P1 |
| `web/tests/e2e/home-*.spec.ts` (14 files), `web/tests/e2e/route-smoke.spec.ts` | Visit `/home` instead of `/` | P1 |
| `desktop/tests/electron/packaged/signin.spec.ts` (W02-20) | "Relaunch lands on Home (`/`)" becomes "lands on the configured landing" | P1 |
| `desktop/backend-go/internal/founderos/founderos.go` | One line mounting `modules.Routes`, as C, M, T and B mount theirs. The routes sit under `/api/v1/fos/`, which the firewall allows by prefix, so no firewall file changes (S §7.2) | P1 |
| `.env.example` | `FOS_LANDING` and `FOS_MODULES_USER` with their defaults | P1 |

**Must not touch:** the kit (`web/src/components/ui/**` and the library's files, as 2.1 rule); `web/src/canvas/**`, `web/src/modules/work/**`, the rail and the top bar (C); `web/src/modules/agents/**` (A; a per-window screen context is a request to A, §6.5); M's op validator in `canvassync` (CR40), which calls P's two registry hooks (§6.5); the `/s` guest bundle (M) beyond exporting the read-only page renderers (P-24); `platform/modules.go` and the `fos_modules` table (read only); every module's own screens, except through `variant="widget"` on Home cards.

---

## 3. The Apps drawer

**Where.** C's rail has an Apps entry. Clicking it opens P's drawer, the "drop down" in Brody's brief: kit `Sheet side="left" modal={false}`, 360 px wide, starting at the rail's right edge, full height under the top bar. Non-modal means no scrim and no focus trap, so the canvas stays live and a row can be dragged out onto it. Esc, the Apps entry again, or a click on the canvas closes it.

**Rows, in 2.1's sidebar order** (so nothing moves for Brody): Home, Chat; Make: Studio, Content Lab, Funnel; Workforce: Agents, Skills, Compute, Desktop, Canopy; Knowledge: Brain; System: Connections, Usage, Blueprint, Settings. Then **Coming later**: WhatsApp chats and Your own modules (§9). Switched-off modules (Settings → Modules, `fos_modules.enabled = false`) are left out, as the 2.1 sidebar does.

**Each row:** icon, name, a state badge, and actions:
- **Open** (the row itself, Enter): goes to the module's first route as a page. Leaves Work.
- **Open as window** (`⌘Enter`, or the row's window button): only on modules that offer windows. A module with more than one window page expands to list them (Studio: Chat, Queue, Calendar). On a page other than Work, it goes to Work first, then opens the window.
- **Pin** / **Unpin**: adds the module to the rail under Apps, in pin order, at most 6 (Q-P-6).
- **Drag**: pointer-down on a row with a window and a move of 4 px or more starts C's external drag (§6.5). Dropping on the canvas opens the window with its top-left at the drop point. Dropping anywhere else cancels. Rows without a window don't drag.

**States** (from the registry's `available`, never guessed by the client):
- `yes`: no badge.
- `needs_setup`: kit `Badge` "Not configured" and a `SetupLink` (`setupHrefFor`). Open still works; the page shows its own Not configured state.
- `reserved`: "Not available yet", no actions, no drag, no network call when shown.

**Search.** A field at the top, focused on open. Case-insensitive match on the module name, its route titles and its window page titles, by substring and by word prefix. Results keep the group order. Arrow keys move, Enter opens, `⌘Enter` opens as a window. Empty result: "No app called '<query>'".

**Speed.** Manifests and pins load once at app start (`staleTime` 5 minutes, refetched on a module switch or pin change). The drawer is visible within 100 ms of the click at p95.

**`/apps`.** The same list as a page, for the phone and for links. Same model, same states, no drag.

---

## 4. The module registry and the manifests

### 4.1 Files

One JSON file per module in `desktop/backend-go/internal/founderos/modules/manifests/<id>.json`, embedded in the binary. Each is a K8 manifest plus one FounderOS-only block, `x_fos`, which the registry strips before serving:

```
"x_fos": { "fos_module": "contentlab",          // the fos_modules id (switch state)
           "setup": ["contentlab"],             // connection slugs whose absence makes it needs_setup
           "private": true,                     // excluded by the later publish step (D53)
           "private_paths": ["services/content-lab/**", "web/src/modules/lab/**", ...] }
```

Go can't embed files outside its module, so the manifests live in the Go tree; web tests read them from disk.

### 4.2 Registry behaviour

- **Loaded once at start.** Each file is validated against `contracts/modules/manifest.json`. An invalid file stops the server with the file name and the schema error.
- **Publisher.** Any manifest whose `publisher` isn't `founderos` is refused (D52). `FOS_MODULES_USER` defaults to `off`; any other value logs one warning ("User modules aren't available in 2.2") and still behaves as `off`.
- **`available`:** `reserved` for reserved kinds; else `needs_setup` when any slug in `x_fos.setup` is not configured in M10's connection state; else `yes`.
- **Per workspace:** modules switched off in `fos_modules` are omitted from the list.
- **Hooks for M's op validator** in `canvassync` (§6.5, CR40): `modules.ValidateWindow(ref, props) error` and `modules.Reserved(kind) bool`.

### 4.3 Permissions, data and the static check

- **Vocabulary.** `read:<area>`, `write:<area>`, `net:<origin>`. `<area>` is the owning module of an API path, computed the way `platform.moduleForPath` does (`/api/v1/fos/lab/**` is `contentlab`, `/threads/**` is `chat`, `/events`, `/approvals` and `/media` are `platform`).
- **The static check** (`web/tests/unit/module-permissions.test.ts`) scans each module's web sources for `api.GET|POST|PUT|PATCH|DELETE('/api/v1/fos/<seg>…` and any other `/api/v1/fos/` literal. `GET` gives `read`, every other method (or an unknown one) gives `write`. Every external `https://` origin literal gives `net:`. The declared set must equal the used set: nothing missing, nothing extra. `data` must be a subset of the read areas.
- **Private marks (D53).** Studio and Content Lab are private; the other 13 are public. A ratchet test lists every public file that imports a private path. At spec time that's 0 web files and 8 Go files (`founderos.go`, `components.go`, `demo/seeders.go`, `demo/render_test.go`, `home/providers.go`, `links/links.go`, `links/links_test.go`, `phone/glance.go`). The list may shrink and never grow, so the later publish step has an honest map of what breaks.

---

## 5. A manifest for every 2.1 module

The 2.1 code has **15** `fos_modules` ids (`platform.Modules`), not the scaffold's 12: it adds Chat, Desktop and Canopy. Each gets one manifest, with 50 routes in all. "Window" lists module pages as `id path default min`. "Native" means the module's window is another K2 kind owned by another workstream (CP-P1).

| Manifest | Routes | Windows | Shareable, and why | Private |
|---|---|---|---|---|
| `home` | `/home` | None. Its parts become 12 widgets (§8) | n/a | no |
| `chat` | `/chat` | Native `agent_chat` (A) | per K2 | no |
| `studio` | `/studio` and 7 more (`/t/$threadId`, `/queue`, `/calendar`, `/footage`, `/library`, `/library/styles/$id`, `/videos/$id`) | `chat /studio 720×760 480×520`; `queue /studio/queue 640×560 480×400`; `calendar /studio/calendar 960×680 720×520`. Watch is V's `video` kind. Footage is page only | **No.** The chat carries proposals that spend; the queue names machines; the calendar posts | **yes** (D53: GladOS keeps Studio and Footage private; the worker reaches the private pipeline) |
| `contentlab` | `/lab` and 5 more (`/ideas`, `/breakouts`, `/ledger`, `/playbook`, `/radar`) | `today /lab 960×680 720×520`; `ideas /lab/ideas 720×640 480×480`; `breakouts /lab/breakouts 900×600 640×440`; `radar /lab/radar 720×600 520×440` | **Breakouts only, view.** A read-only chart of public creators' posts, with actions stripped. The rest hold the owner's ideas and playbook | **yes** (scaffold D-S1, Q-P-3) |
| `funnel` | `/funnel` and 4 more (`/journeys`, `/attribution`, `/lead-magnets`, `/archive`) | `overview /funnel 960×640 720×480`; `journeys /funnel/journeys 900×640 640×480`; `attribution /funnel/attribution 900×600 640×480` | **Overview only, view.** Aggregates with no person in them. Journeys and attribution name leads (personal data) | no |
| `agents` | `/agents` | Native `agents` (A, B) | per K2 | no |
| `skills` | `/skills`, `/skills/$slug`, `/skills/new`, `/skills/import` | `list /skills 900×640 640×480`, `live_cost: webgl` (2.1 tree on the graph engine; P-15 checks it) | **No.** Skill text is the business's own know-how, one click from the list | no |
| `compute` | `/compute`, `/compute/$computerId`, `/compute/this-mac` | None. Compute admin is never a window (K2); terminals are T's | n/a | no |
| `desktop` | none | None. `launch: "desktop"` (CP-P1): BusinessOS's desktop, as the 2.1 launcher | n/a | no |
| `canopy` | none | None. `launch: "canopy"` | n/a | no |
| `brain` | `/brain`, `/brain/files`, `/brain/ask`, `/brain/tree` | Native `brain` (B); `files /brain/files 820×620 560×440`; `ask /brain/ask 720×640 480×480` | **No** for both. Files are the company's documents; answers quote them | no |
| `connections` | `/connections` | None (K2: never a window) | n/a | no |
| `usage` | `/usage` and 6 more (`/models`, `/spend`, `/spend/$by/$key`, `/budgets`, `/credits`, `/billing`) | `overview /usage 900×620 640×480` | **No.** Spend, credits and billing are account data | no |
| `blueprint` | `/blueprint` | `map /blueprint 1100×720 640×480` (2D canvas, `live_cost: none`) | **No.** It maps every agent, tool and connected service: an attack-surface map | no |
| `settings` | `/settings` and 7 more (`/appearance`, `/danger`, `/models`, `/notifications`, `/people`, `/security`, `/setup`) | None (K2: never a window) | n/a | no |

**Totals:** 15 manifests, 50 routes, 15 module window pages, 3 native windows, 2 shareable pages (both view, `guest_edit: []`). Every module window page is `shareable: false` unless named above.

**Not modules.** `/`, `/work` (C), `/apps`, `/login`, `/register`, `/mfa`, `/join`, `/join/$token`, `/welcome`, `/capture`, `/connect`, `/notifications`, `/n/$notificationId`, `/approvals`, `/approvals/$approvalId`. These are platform routes. P-06 checks that every route file belongs to exactly one manifest or to this list.

---

## 6. Module windows

### 6.1 Decision: same-document React mount for first-party modules

| | Same-document mount | Same-origin iframe |
|---|---|---|
| Security | First-party modules are trusted code from this repo | **None gained.** A same-origin iframe can reach `parent.document` and the session cookie. Without `allow-same-origin` it loses the cookie and can't call the API at all |
| Connections | Shares the page's one events stream | Each iframe opens its own events stream. Browsers allow 6 HTTP/1.1 connections per host, so 6 module windows would starve every other request on loopback |
| Memory and start | One React, one kit, one Query cache; a window costs its page's components | Each boots the whole app (React, kit, router, Query) and fetches its data again |
| Canvas budget | `live_cost: none`, unless the page mounts WebGL | Counts against C's live-iframe cap (6 proposed) |
| Isolation | Per-window error boundary; CSS is already global tokens | Full isolation |

The iframe buys isolation from code we already trust, at a cost that breaks the canvas budget. So module windows mount in the same document, and the iframe is kept for `user_module` (§9), where isolation is the point.

### 6.2 How a window mounts

- **Ref and props.** `ref: {type: "module_page", id: "<module>:<page>"}`, for example `studio:chat`, set at create and never changed (K1). `props: {path}`: the current path inside the module, at most 512 chars.
- **One router per window.** `createAppRouter(queryClient, {history: createMemoryHistory({initialEntries: [props.path]})})` inside a `WindowEnvProvider`. The route tree and lazy chunks are shared, and so is the Query cache.
- **The root renders only `<Outlet />`** in a window, so no frame or sidebar appears inside a window.
- **Error boundary per window.** A throw shows "This window stopped" with Reload, and every other window keeps running.
- **Suspense per window.** The skeleton stays inside the frame.
- **Mount in a transition**, so opening a window never makes a long task during canvas interaction (SPEC §3.4).

### 6.3 Navigation inside a window

- **A link inside the module's own route prefixes** navigates the window. `props.path` is written with `win.set` 500 ms after the last change. That's an op, so the path survives a restart and syncs.
- **A link to another module** opens that page as a new window if it offers one, otherwise as a page.
- **The server rejects any `props.path`** outside the module's prefixes with `invalid` (`modules.ValidateWindow`).

### 6.4 Environment, focus and level of detail

- **`useWindowEnv()`** gives `{windowId, focused, readOnly}`. Under it, `usePhone()` is false, so a narrow window never switches to the phone layout.
- **Each window has its own screen context** for the conductor, once A's `screen-context.ts` accepts a window-scoped provider (a request to A, §6.5). Until then the conductor sees the page's screen context.
- **Module keyboard shortcuts fire only while focus is inside their window.**
- **Kit popovers and menus** portal to the body and anchor through floating-ui, so they track the trigger at any canvas zoom. Sheets and dialogs open over the whole canvas, as modals.
- **When C's LOD controller sets the window cold** (C §3.7: off screen, zoomed out, too small, minimized) or it's closed, the window unmounts its router and C mounts P's `Snapshot`, a cover: the module icon, the page title and the path. Nothing is captured or faked. Zooming back in remounts from `props.path` and a warm Query cache.

### 6.5 What P needs from C, M and A (the names C's and M's specs define)

| From | Interface | Used for |
|---|---|---|
| C | `registerRenderer({kind, Live, Snapshot})` (C §3.9) | `module` (`Live` is the page, `Snapshot` the cover), and the reserved bodies for `whatsapp` and `user_module` |
| C | `registerWidget(key, Body)` (C §3.9), with C drawing the widget frame (CR42) | The 12 Home widgets |
| C | `openWindow(spec, at?)`, `findWindow(ref, match?)`, `focusWindow(id)` (C §3.9) | Open, and the duplicate rule (Q-P-9) |
| C | `beginExternalDrag(payload, pointerEvent)` (C §3.9); the drop opens the window at the world point | Drawer drag |
| C | The rail's Apps item opens `<AppsDrawer />`, and the pins under it come from `useAppPins()` (C §3.11) | Drawer and pins |
| M (Go) | M's op validator in `canvassync` (CR40, M §3.2) calls `modules.ValidateWindow` for `module` and `modules.Reserved(kind)` for every `win.create` | Path rule; reserved kinds refused (CP-P5) |
| M | `share.RegisterGuestResolver("module", r)`, with `Content` and `Action` (M §5.4), behind `GET /api/v1/fos-share/windows/{id}/content` | P-24 |
| A | `web/src/modules/agents/screen-context.ts` accepts a window-scoped provider (A owns the file) | Per-window screen context (§6.4) |

---

## 7. Routing and the landing

- **Module URLs don't change.** "Under Apps" is a navigation change, not a URL change, so every 2.1 deep link keeps working (Q-P-1).
- **`/` is a redirect to the landing,** and keeps its search string:
  - `FOS_LANDING=work` (the default) goes to `/work` (C's route).
  - `FOS_LANDING=home` goes to `/home`, which is 2.1's Home inside the 2.2 shell.
  - Any other value goes to `/work`, and the server logs one warning.
  - Go reads the variable, and the web learns it from `GET /api/v1/fos/apps/state`.
- **Old Home links:**
  - `/?sample=1` always goes to `/home?sample=1`, because `sample` is a Home-only parameter.
  - Notification links that point at `/` follow the landing.
  - On a phone (below 600 px), `/` goes to `/home`, W14's phone glance (Q-P-2).
- **Home stays locked** in `platform.LockedModules` (Q-P-8), so `/home` always answers.

---

## 8. Home widgets become canvas widgets (D49)

C draws the widget frame. P decides which Home parts become widgets, writes their manifests (`home.json` → `widgets`, CP-P1), and renders their bodies.

- **Bodies** reuse the Home cards with `variant="widget"`, which drops the card chrome because the frame carries the title.
- **Data** comes from the existing `GET /api/v1/fos/home?sections=<name>`, one section per widget.
- **A section the API omits for this role** isn't offered in C's Add menu, and an already placed widget says "Not available for your role".
- **Not configured** keeps the frame, with a Set up link.
- **The catalog:** C serves P's widgets, with its own Space activity, at `GET /api/v1/fos/canvas/widgets` (C-43). The section a widget reads is its id's suffix (`home.spend` reads `spend`).
- **No widget is shareable in 2.2.** Each reads the owner's aggregate, which has no guest projection, and most of it is money.

| Home section (`SectionName`) | Becomes | Default size (w×h) |
|---|---|---|
| `done_today` | Widget `home.done_today` "Done today" | 360×320 |
| `spend` | Widget `home.spend` "Spend" | 360×240 |
| `computers` | Widget `home.computers` "Computers running" | 360×280 |
| `outputs` | Widget `home.outputs` "Latest outputs" | 480×320 |
| `checklist` | Widget `home.checklist` "Set up your workspace" (gone once complete, as on Home) | 420×360 |
| `revenue` (the heroes) | Widget `home.revenue` "Revenue" | 480×200 |
| `kpis` | Widget `home.kpis` "KPIs" | 480×160 |
| `inbound` | Widget `home.inbound` "Inbound" | 420×280 |
| `by_category` | Widget `home.by_category` "Revenue by source" | 420×300 |
| `brain` | Widget `home.brain` "Brain freshness" | 360×220 |
| `audience` | Widget `home.audience` "Audience" | 360×240 |
| `usage` | Widget `home.usage` "Claude Code and Codex usage" | 420×160 |
| `needs_you` | C's Needs you tray, not a widget | n/a |
| `team`, `agents`, `agents_live` | The `agents` window (A, B). Two agent maps would disagree | n/a |
| `quick_actions`, the command input | Dropped: the conductor bar and the Apps drawer do both jobs (Q-P-10) | n/a |
| Status pills, the Tour | Dropped: C's top bar and Work have no place for them in 2.2 | n/a |

**First Work seed.** `defaultHomeWidgets(prefs, role)` returns the widgets for the sections this member saw on Home, minus the cards they hid (`HomePrefs`), in Home's order. When the member presses "Add your Home widgets" on Work's empty state, C places them with its shelf packing (C §3.11, C-68).

---

## 9. Reserved kinds and user modules (D52)

- **`whatsapp` and `user_module` have renderers** that show the kind's icon, "Not available yet" and one plain line ("WhatsApp chats in a window are being researched."). They have no actions and make no network request.
- **The drawer shows both** under Coming later, disabled (Q-P-7).
- **The server refuses `win.create`** for any kind with `available: reserved`, with `invalid` (CP-P5). The renderers exist so a layout written by a later version still draws.
- **No manifest from another publisher loads** (§4.2).

---

## 10. Research deliverables (written, not built)

**R-P1, `research/v3-canvas/07-user-modules.md`.** Must cover:
1. **The sandbox:** an iframe with `sandbox="allow-scripts"` and no `allow-same-origin`, served from a separate origin or `srcdoc`, with a CSP of `connect-src 'none'`, so the module has no network of its own.
2. **A typed postMessage capability bridge:** every call checked against the granted permissions, with a measured round trip from a throwaway headless spike that isn't merged.
3. **The install-time permission prompt and its wording.**
4. **Review and signing:** a publisher key, the manifest hash, revocation.
5. **What can never be granted:** other windows' content, secrets, Connections and their tokens, Settings, terminals, guest sessions, and spend without the 2.1 spend gate.
6. **How MIOSA's custom widgets and three other app platforms do it.** Every claim is sourced or marked unverified.
7. **A recommendation, with the 2.3 work it implies.**

**R-C3, `research/v3-canvas/08-whatsapp.md`.** Compare three routes: an unofficial bridge (a whatsmeow-style multi-device client, as the WhatsApp Bridge is), Composio's WhatsApp toolkit, and Meta's official WhatsApp Business Cloud API. For each, the write-up gives 8 headings:
1. **The terms of service,** quoted with a link.
2. **The ban risk** for a personal number.
3. **What is stored and where:** message history, session keys, media.
4. **Whether personal chats can be read at all.**
5. **The 24-hour window and template rules.**
6. **Reliability,** including relinking and protocol changes.
7. **Cost.**
8. **A recommendation** for 2.3.

Nothing in this spec assumes the answer.

---

## 11. Items

In the tests below, `modules/` means `desktop/backend-go/internal/founderos/modules/`, and Go tests run there from `desktop/backend-go`.

| ID | Item | Phase | Test |
|---|---|---|---|
| P-01 | **15 manifests checked in**, one per `platform.Modules` id. Each validates against `contracts/modules/manifest.json`, ids are unique, and each window page's `default` is at least its `min` | P1 | `desktop/backend-go/internal/founderos/modules/manifests_test.go`: 15 files; every file validates; every `platform.Modules` id has exactly one manifest; a fixture with a bad `kind` fails |
| P-02 | **The `x_fos` block** is stripped when served. Private marks: Studio and Content Lab are private, the 13 others public. Every `private_paths` glob matches at least one file | P1 | `manifests_test.go › x_fos`: no served body contains `x_fos`; exactly `studio` and `contentlab` are private; each glob matches ≥ 1 file |
| P-03 | **The registry:** loads at start, stops on an invalid file, refuses a non-`founderos` publisher, and treats any `FOS_MODULES_USER` value as `off` with one warning | P1 | `modules/registry_test.go`: an invalid fixture stops start-up with its file name; a `publisher: "acme"` fixture is refused; `FOS_MODULES_USER=on` logs once and serves 15 |
| P-04 | **`GET /api/v1/fos/modules` and `/{id}`:** member only; switched-off modules omitted; `available` from `x_fos.setup` and M10 | P1 | `modules/handlers_test.go`: a guest cookie gets 401; switching Funnel off removes it; with Content Lab's service unset, `contentlab` is `needs_setup`; an unknown id is `not_found`. `npm run api:gen` has no drift |
| P-05 | **The static permission check:** declared `read`, `write` and `net` permissions equal the used ones; `data` is a subset of the read areas | P1 | `web/tests/unit/module-permissions.test.ts`: passes for all 15. A fixture module that calls `POST /api/v1/fos/funnel/x` without `write:funnel` fails, and so does one that declares an unused `write:usage` |
| P-06 | **Route parity:** every manifest route exists in `routeTree.gen.ts`; every 2.1 `NAV_ITEMS` href is a manifest route; every route file belongs to exactly one manifest or the platform list (§5) | P1 | `web/tests/unit/apps-routes.test.ts`: 50 manifest routes found; 0 orphan route files; 0 lost `NAV_ITEMS` |
| P-07 | **Every manifest route answers** on the production build with fakes on. Param routes use ids from the demo workspace (W12) | P1 | `web/tests/e2e/apps/manifest-routes.spec.ts`: 50 routes; each shows `[data-module]`, with no `RouteError` and no `NotFound` |
| P-08 | **The drawer:** non-modal kit `Sheet` at the rail edge; rows in 2.1's order; search; keyboard; visible within 100 ms | P1 | `web/tests/e2e/apps/drawer.spec.ts`: row order equals `NAV` plus Coming later; typing "fun" leaves Funnel; Enter opens `/funnel`; Esc closes; the canvas takes a click while the drawer is open; p95 open time ≤ 100 ms over 20 opens |
| P-09 | **Drawer states:** Not configured with a Set up link; switched-off modules omitted; reserved rows disabled with no request | P1 | `web/tests/e2e/apps/drawer-states.spec.ts`: Content Lab unset shows the badge and a link to `setupHrefFor('contentlab')`; Usage switched off is absent; the WhatsApp row has no enabled control, and 0 requests fire on hover or click |
| P-10 | **Pins:** migration 345; `GET /api/v1/fos/apps/state` and `PUT /api/v1/fos/apps/pins`; at most 6; per member; shown in C's rail in order | P1 | `modules/pins_db_test.go`: member B never reads A's pins; workspace B gets `not_found`; a 7th pin is `invalid`; an unknown module is `invalid`. `web/tests/e2e/apps/pins.spec.ts`: pin Studio, reload, and it's in the rail; unpin removes it |
| P-11 | **Open as page, open as window, drag:** the window opens at the viewport centre at its default size, or at the drop point; the same ref and path focuses the existing window | P1 | `web/tests/e2e/apps/open.spec.ts`: Open gives `/studio`; Open as window gives one `module` window with ref `studio:chat` and rect w,h 720×760; a drag to (400, 300) on screen puts the top-left within 1 world unit of that point; a second Open as window leaves the window count unchanged and focuses the first |
| P-12 | **The module window renderer:** a router per window, root outlet only, error boundary, Suspense, mount in a transition, and a cover at LOD | P1 | `web/tests/unit/apps-module-window.test.tsx`: two Funnel windows hold different paths; a page that throws shows "This window stopped" and the sibling still renders; no `[data-slot=sidebar]` inside a window. `web/tests/e2e/apps/window-pages.spec.ts`: each of the 15 pages mounts at its `min` size with 0 elements past the window's edge (W03's fit helpers) |
| P-13 | **Paths inside windows:** `props.path` synced 500 ms after the last change; limited to the module's prefixes; out-of-module links open a window or a page | P1 | `modules/props_test.go`: `/settings` in a `studio:chat` window is `invalid`, `/studio/queue` passes. `web/tests/e2e/apps/window-nav.spec.ts`: navigate to Studio Queue inside a window, restart the server and reload, and the window is still on `/studio/queue`; a link to `/usage` opens a Usage window |
| P-14 | **Window environment:** `usePhone()` false; hotkeys scoped to the focused window; screen context per window; menus anchored at any zoom | P1 | `web/tests/e2e/apps/window-env.spec.ts`: a 480 px window shows the desktop layout; a Blueprint key does nothing while a Funnel window has focus; at canvas zoom 0.5, 1 and 1.5 a dropdown opens within 2 px of its trigger |
| P-15 | **Budgets:** 15 module windows open (one per page) keep C's perf scenario A; JS heap grows ≤ 80 MB over the empty canvas; a window paints ≤ 300 ms p95 with its chunk cached; declared `live_cost` matches whether the page creates a WebGL context. C's P0 numbers win if they're tighter | P1 | `web/tests/e2e/apps/module-window-perf.spec.ts` (production build, headless GPU, CR27's quiet-machine rule) |
| P-16 | **The landing:** `/` redirects per `FOS_LANDING`; `/home` is Home; unknown values fall back to `work`; a phone goes to `/home` | P1 | `web/tests/e2e/apps/landing.spec.ts` against two servers (`work`, `home`) and a 390 px viewport. `modules/landing_test.go`: `banana` gives `work` and one warning |
| P-17 | **Old deep links:** every 2.1 route resolves; `/?sample=1` goes to `/home?sample=1`; the Electron relaunch follows the landing | P1 | `web/tests/e2e/apps/deep-links.spec.ts` over `web/tests/fixtures/apps/routes-2.1.json` (generated once from `fos21-p9`'s `routeTree.gen.ts`): 0 `NotFound`. `desktop/tests/electron/packaged/signin.spec.ts`, as amended |
| P-18 | **The 2.1 Home tests move to `/home`** and pass unchanged otherwise | P1 | `web/tests/e2e/home-*.spec.ts` (14) and `route-smoke.spec.ts` green |
| P-19 | **12 Home widgets:** manifests in `home.json`; bodies are Home cards with `variant="widget"`; one section each; role and Not configured rules | P1 | `web/tests/unit/apps-home-widgets.test.tsx`: each widget requests exactly `sections=<its name>`. `web/tests/e2e/apps/home-widgets.spec.ts`: with fakes, each widget's numbers equal `/home`'s for the same fixture; a member without revenue access isn't offered `home.revenue`; MIOSA unset shows Not configured on `home.computers` |
| P-20 | **The first Work seed** from Home prefs | P1 | `web/tests/unit/apps-home-widgets.test.tsx › seed`: hiding `outputs` on Home leaves it out of the seed; the order follows Home's |
| P-21 | **No Home section is lost:** every `SectionName` maps to exactly one of widget, tray, agents window, conductor, or dropped with a reason | P1 | `web/tests/unit/apps-home-map.test.ts`: fails on an unmapped section, so a new one can't vanish silently |
| P-22 | **Reserved kinds:** renderers, drawer rows, and the server refusing `win.create` | P1 | `web/tests/unit/apps-reserved.test.tsx`: the text is "Not available yet" and the network spy counts 0. `modules/registry_test.go › reserved`: `Reserved("whatsapp")` and `Reserved("user_module")` are true, `Reserved("module")` is false; M's `TestValidateOpMatrix` (M-03) refuses a `win.create` of both kinds with `invalid` |
| P-23 | **The private-import ratchet** (D53): public files importing private paths may only shrink | P1 | `web/tests/unit/apps-private-imports.test.ts` (web and Go sources): the list equals `web/tests/fixtures/apps/private-imports.json` (8 Go files at spec time) or is a subset of it |
| P-24 | **The two shareable pages:** the `module` guest resolver (`share.RegisterGuestResolver("module", …)`, M §5.4) with content for `funnel:overview` and `contentlab:breakouts`; a read-only mode with actions stripped; renderers exported for `/s` | P4 | `modules/guest_content_test.go`: the guest payload equals the member payload minus action fields; another window id is `not_found`. `web/tests/e2e/apps/share-module-window.mp.spec.ts` on M's `mp` project (M-44): a window-scoped view guest sees the Funnel overview with 0 buttons, and gets 404 on `/funnel/journeys` content |
| P-25 | **Fixtures for S's projection test:** one window per module page with its `shareable` value | P4 | `web/tests/fixtures/apps/module-windows.json`, loaded by S-SH-05's `TestProjectionProperty`, which asserts that 13 of the 15 pages never reach a guest |
| P-26 | **The K8 conformance checks:** schema, every route answering `200 text/html`, and every window page resolving through `/modules/{id}` | P1 | `contracts/conformance/test/k8.test.ts`: passes on a fresh local FounderOS; a stub server with a manifest whose route answers 404 fails |
| P-27 | **R-P1 write-up** (§10) | any, due P6 | `web/tests/unit/apps-research-docs.test.ts`: the file exists with the 7 sections named in §10, ends with a Recommendation, and every table row has a source or "unverified" |
| P-28 | **R-C3 write-up** (§10) | any, due P6 | Same test: the 8 headings, three routes compared, and each ToS claim has a link |

**Count:** 28 items. P1: 24 (P-01 to P-23, P-26). P4: 2 (P-24, P-25). Research: 2 (P-27, P-28).

---

## 12. Data and migrations

P holds migrations 345 to 349. It uses one of them, 345. Numbers 346 to 349 stay reserved for P and are unused.

```sql
-- 345_fos_app_pins.sql
CREATE TABLE IF NOT EXISTS fos_app_pins (
    workspace_id uuid     NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      text     NOT NULL,
    module       text     NOT NULL,            -- checked against the registry in Go, not a CHECK, so new modules need no migration
    position     smallint NOT NULL CHECK (position BETWEEN 0 AND 5),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, module),
    UNIQUE (workspace_id, user_id, position)
);
SELECT fos_apply_tenancy('fos_app_pins');
```

- **Tenancy seed** for the tenancy suite. Handlers filter by the session user as well, and P-10 proves it.
- **No `fos_share` policy:** guests never read pins.
- **A pin to a switched-off module** is hidden, not deleted.
- **No other tables.** Manifests are files; switch state stays in `fos_modules`; window state is C's `fos_canvas_*`.

---

## 13. Contract

**`docs/founderos/openapi/modules.yaml`** (bundled by `scripts/fos/api-bundle.mjs`, then `npm run api:gen`):

| Route | Role | Body |
|---|---|---|
| `GET /api/v1/fos/modules` | member, read | `{v: 1.1, modules: [Manifest]}` (K8 v1.1) |
| `GET /api/v1/fos/modules/{id}` | member, read | `Manifest`; `not_found` if unknown or switched off |
| `GET /api/v1/fos/apps/state` | member, read | `{landing: "work"\|"home", pins: [{module, position}]}` |
| `PUT /api/v1/fos/apps/pins` | member, write | `{pins: [module]}`, at most 6, replaces the list; returns the state |

**K8** (`contracts/modules/manifest.json`) is used as written in CONTRACTS v1.1, which merged CP-P1 and CP-P2. The guest content for module windows rides M's `GET /api/v1/fos-share/windows/{id}/content` (CP-P4). There are no new socket messages.

---

## 14. Contract proposals (outcomes)

- **CP-P1. K8 v1.1, additive.** `widgets`; `windows[].min`; `windows[].live_cost`; `windows[].kind` naming a native K2 kind; `launch`; `group` and `order`. **Accepted, merged in CONTRACTS v1.1 K8.** The merged `widgets` entries carry `{id, title, default}` only: a widget's minimum comes from K2's `widget` kind, no widget is shareable in 2.2 (§8), and the section is the id's suffix.
- **CP-P2. K8 conformance wording.** The permission check is FounderOS's static test (P-05); the black-box check is the schema, every route answering `200 text/html`, and every window page resolving; the list is `{v, modules}`. **Accepted, merged in CONTRACTS v1.1 K8.**
- **CP-P3. The `module` window's props schema** `{path ≤ 512}`, with `ref.id = "<module>:<page>"` and the prefix checked against the manifest. **Accepted, merged in CONTRACTS v1.1 K2.**
- **CP-P4. K5.5 for module windows:** `{module, page, payload}`, one guest schema per page, and a page without one isn't shareable. **Accepted, merged in CONTRACTS v1.1 K5.5.**
- **CP-P5. Reserved kinds can't be created:** `invalid`. **Accepted, merged in CONTRACTS v1.1 K2.**

---

## 15. Library requests

- **L-P-1 Sheet offset.** "`Sheet side='left'` takes an `inset` prop (a CSS length), so a non-modal sheet can open beside a rail instead of over it. Acceptance: with `inset='64px' modal={false}`, the sheet's left edge is at 64 px, the 64 px strip stays clickable, and the sheet's height and motion are unchanged." Interim: a `className` setting `inset-inline-start: var(--rail-width)`, if the kit's cascade lets it win.
- **L-P-2 Command rows with secondary actions.** "`CommandItem` takes an `actions` slot: buttons that the right arrow key reaches and Enter triggers, without changing the item's own Enter. Acceptance: in a list of 15 items with 2 actions each, every action can be reached and triggered from the keyboard alone, and screen readers name each one." Interim: a kit `dropdown-menu` on each row, opened with the right arrow key.

---

## 16. Open questions, with the defaults this spec builds on

| # | Question | Default |
|---|---|---|
| Q-P-1 | Move module URLs under `/apps/<id>`? | **No.** Keep the 2.1 paths; no deep link breaks |
| Q-P-2 | Where does `/` go on a phone? | `/home`, W14's glance. A canvas isn't usable at 390 px |
| Q-P-3 | Is Content Lab public (scaffold D-S1)? | **Private** until Roberto answers |
| Q-P-4 | Is all of Studio private, or only the worker and Footage? | **The whole module** (D53's example). Narrowing it later is one manifest edit |
| Q-P-5 | Which module pages are shareable? | Only Funnel overview and Content Lab Breakouts, view only |
| Q-P-6 | How many pins? | 6 |
| Q-P-7 | Show the reserved rows in the drawer? | Yes, disabled, under Coming later |
| Q-P-8 | Can Home be switched off now that Work is the landing? | No. It stays locked, so `FOS_LANDING=home` always works |
| Q-P-9 | Opening the same page twice | Focus the existing window when ref and path match; otherwise open a new one |
| Q-P-10 | Keep Home's Quick actions and command input as widgets? | No. The conductor bar and the drawer replace them |

---

## 17. Notes for the coordinator: conflicts and overlaps

1. **Landing ownership.** C owns `/work`, the rail and the widget frames; P owns `/`, `/home`, `FOS_LANDING`, the redirect, and the widget list and manifests. **Settled by CR42** (SPEC §8 now lists `FOS_LANDING` under P).
2. **Studio private and V.** The video window would pull private Studio code into a public kind. **Settled by CR43:** the window is public code in `web/src/video/**`, and Studio's private parts stay in Studio.
3. **K8 as written can't express** native kinds and launchers, and its permission clause can't run black-box. **Settled by CP-P1 and CP-P2, merged in CONTRACTS v1.1 K8.**
4. **Module count.** The scaffold says 12 modules; the code has 15 `fos_modules` ids. **Settled: CONTRACTS v1.1 K8 says P lists all 15.**
5. **K2's `live_cost`** for `module`. **Settled:** CONTRACTS v1.1 K2 takes it per the manifest (K8 `windows[].live_cost`, CP-P1).
6. **W02-20's packaged test** expects a relaunch to land on `/`. Not a conflict: P-17 amends that one assertion.
