# W12 Demo workspace

Version 1.0, written 2026-11-23. Part of FounderOS 2.1 (`spec/v2/SPEC.md`). Phase P6. Migrations 265–269. Decision D1; security item SEC-10 (research 06 §4.12); open decisions D23 and D25.

W12 builds SEC-10. W01 tracks it in Gate A, and its proof is W12-04, W12-05 and W12-26.

---

## 1. Purpose

A second workspace, switched on from Settings, that looks and behaves exactly like a real business in use, for filming and for showing clients. It never says "demo", and it can't touch the real world.

**Brody's intent, in his words** (`spec/NEXT-SPEC-NOTES.md` §12):
- "A separate demo workspace, switched on from Settings, that looks and behaves exactly like a real one. It never says 'demo' anywhere."
- Why: "filming and privacy when showing clients. Media made with it says elsewhere that the data is demo data."
- "It fills every module as if the business were in use: Home, Brain, Compute, Skills, Agents, Chats, Funnel, Content Lab, Studio, Usage and Connections. The data is consistent across modules (the same clients, agents, revenue and videos everywhere)."
- "Real workspaces never contain demo rows, and demo rows never leak into a real workspace."
- "The demo workspace can't send, post, spend, charge, or call a real connected account. Every action looks real and completes in the UI, but runs against the fakes."
- Why: "data that looks real must never email a real client, post to a real account or start a real computer while filming."

**The two halves:**
1. **Authentic.** A generated world written through each module's own services, consistent everywhere, with media and brain documents, kept current day by day. Inside the demo workspace it replaces "honest or absent" (run rule 6).
2. **Inert.** No real side effects, enforced at the egress layer so the guarantee holds even when a module forgets (research 06 §4.12). Fakes resolve per workspace, not per install.

---

## 2. What W12 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `desktop/backend-go/internal/founderos/demo/**` | New package: world, generator, advance job, scripted model library, routes, teardown |
| `desktop/backend-go/internal/founderos/platform/clients.go` | The per-scope client resolver |
| `desktop/backend-go/internal/founderos/platform/egress.go` | `IsDemo`, the guarded transport and dialer, the `egressaudit` build tag |
| `desktop/backend-go/internal/founderos/<module>/demo_seed.go` | New files only, one per module. Each writes the world's rows through that module's own store and service methods |
| `desktop/backend-go/internal/database/migrations/266_*.sql` to `269_*.sql` | 266 state and links; 267 fake state; 268 and 269 held in reserve. The demo flag is W01's migration 223 (master §12 CR6); 265 stays unused |
| `services/content-lab/src/modules/internal/demo-*.ts` | New files: the fork's world import and its per-workspace provider choice |
| `web/src/modules/settings/tabs/demo-section.tsx` | The Settings switch, plus one include line in `workspace.tsx` |
| `web/playwright.demo.config.ts`, `web/tests/e2e-demo/**` | The live-server demo suite |
| `scripts/fos/demo/**` | Egress proxy, suite runner, media pack builder, world sheet |
| `docs/founderos/openapi/demo.yaml` | Contract fragment |
| `research/v2/demo/**` | The world sheet for Brody's review |

**Shared touches.** These are narrow, listed and reviewed by the coordinator in the commit that makes them:
- The boot-time fake switches, which become resolver calls: `founderos.go` (104, 145), `studio/service.go` (169, 175), `studio/begin.go` (118), `studio/tools.go` (146), `studio/integrations.go` (52, 241, 285), `llm/llm.go` (66), `cintel/cintel.go` (110), `oe/fake.go` (697), `miosa/fake.go` (748), `usage/billing.go` (483), `usage/pull.go` (52, 253), `usage/credits.go` (97), `compute/service.go` (137, 934), `compute/routes.go` (84), and funnel's source-fake selection. Line numbers are as of `c6184da`.
- `platform/redact.go`: `RedactingClient` builds on the guarded transport.
- `platform/services.go`: health in a demo scope.
- `platform/worker.go`: machine tokens for a demo workspace never authenticate.
- `fakes/*.go`, `oe/fake.go`, `miosa/fake.go`, `funnel` fakes: the fake-state store hook (§3.6).
- The fork's scraping and AI client construction, reviewed by W10.

**Must not touch:**
- Any real workspace's rows. The generator only ever opens a scope on the demo workspace.
- Upstream code. The demo workspace is created with upstream's existing sqlc queries, called and never edited.
- The route firewall file (W01). W12 supplies the demo policy column's values; W01 owns the file (W12-06).
- The kit and the frozen GladOS repo.

---

## 3. Design

### 3.1 The flag

- **Immutable.** `fos_workspace_flags.is_demo` is set when the demo workspace is created, never through any route.
  - An `UPDATE` raises.
  - `fos_app` has no `UPDATE` or `DELETE` grant; the row goes only by cascade with its workspace.
  - A real workspace can't become demo, and a demo workspace can't become real.
- **`platform.IsDemo(ctx, ws)`.**
  - It reads the flag inside that workspace's transaction (RLS allows it), and caches it for the process: the flag can't change.
  - A read error counts as demo, which fails closed.
  - `RequireWorkspace` and `JobScope` put the answer on `Scope.Demo`.
- **Requests with no workspace scope** (install-level work such as the MIOSA credit pull, §3.5) aren't demo. They are guarded by the job rule instead.

### 3.2 Per-workspace clients

`platform.Clients` replaces the boot-time `Config.Fake(name)` switches (research 06 F-21).

```go
// Each outbound service registers once, at boot.
clients.Register("miosa", platform.ClientSpec{Real: newMIOSA, Fake: newMIOSAFake})
// Every call site resolves at call time, from the scope.
c := clients.Resolve(ctx, "miosa") // demo scope → fake, always
                                   // else FOS_FAKES lists it → fake
                                   // else real
```

- **Registered slugs:** `llm`, `oe`, `miosa`, `cintel`, `zernio`, `apify`, `stripe`, `worker`, `drive`, `attio`, `gohighlevel`, `trakyo`, `email`, and, when they land, `webpush` (W14), `canopy` and `terminal` (W13).
- A slug without a fake fails at boot.
- `FOS_FAKES` keeps its meaning as the install-wide test switch.
- **The one constructor.** Every outbound HTTP client is built with `platform.OutboundClient(slug, …)`. It requires a registered slug and returns a client on the guarded transport. A static check forbids `http.Client{`, `http.DefaultClient`, `net.Dial` and `RedactingClient(` anywhere else.

### 3.3 The egress guard (fail closed)

- **The guarded transport** checks every request's context. In a demo scope, a connection to anything other than loopback is refused with `ErrDemoEgress`.
- **The guarded dialer** applies the same rule to non-HTTP connections (SMTP, websockets, gRPC) made through `platform.Dial`.
- **Each refusal** writes an activity row (`security.demo_egress_refused`, with slug, host and route; no payload) and a `slog` warning. When SEC-16's event log lands (P9), the row moves there.
- **The `egressaudit` build tag** installs a `net.Dialer.Control` hook on the guarded dialer and on `http.DefaultTransport`. It appends every non-loopback dial to `$FOS_EGRESS_AUDIT`. It's used only by the SEC-10 suite.
- **Browser and Electron egress** is covered by the suite's proxy (§3.17). The world holds no remote media URLs: every image and video is in FounderOS storage.

### 3.4 Upstream routes in demo

Upstream code can't honour the flag (research 06 §4.12.4). Every upstream route on W01's SEC-01 allow-list carries a demo policy:

| Policy | Meaning | Examples |
|---|---|---|
| `allow` | Local effects only | session, csrf, workspaces list and switch, members list, roles list, notifications read and mark read, onboarding read |
| `shim` | Would send, connect or cross workspaces; the demo answers with a realistic success from the demo fake store and touches no upstream table | invite create and revoke, member role change, integrations connect |
| `refuse` | Everything else; 404 | any route the web app doesn't use |

`TestUpstreamDemoPolicy` fails when an allow-listed route has no policy.

### 3.5 Jobs

- Every registered job declares `demo: skip | fake`.
  - `skip` is for install-level real-provider jobs: the MIOSA pull, billing sync, OE commit retries.
  - `fake` is for jobs that act through resolved clients: agent schedules, the Studio sweep, Content Lab radar.
- Cross-workspace loops use `platform.WorkspaceIDs(ctx, platform.SkipDemo)` for `skip` jobs.
- A job without a declaration fails at boot.

### 3.6 Fakes that keep state

The workspace has to stay consistent across restarts while filming. A computer started before a restart must still be there after it.
- Every fake a demo workspace uses is seeded from the world when the server starts.
- Its changes (computers started, deals moved, posts published, documents added) persist in `fos_demo_fake_state`, keyed by fake and key, under the demo workspace's RLS.
- Install-wide test fakes (`FOS_FAKES`) keep their in-memory store.

### 3.7 The world

One definition, `demo/world/world.go`, deterministic from a seed and an as-of date. Every module's rows are projections of it.

**Standard size:**

| Part | Content |
|---|---|
| Business | One fictional company: a small AI automation and content studio, two years old, in the owner's timezone. The owner's real account is its owner |
| Agents | 14 across the seeded departments, plus the built-ins. Each has a W05 avatar choice, granted tools, linked skills and an assigned computer. Also: 6 schedules, 40 tasks, 12 months of runs (about 2,500, with steps), 60 deliverables (3 pending), the team thread and 8 direct threads with history |
| Clients and pipeline | 24 client companies and 31 contacts in the CRM fakes; 420 leads over 12 months; 38 won deals. Revenue grows month by month and splits into organic, ads and CRM inbound |
| Content | 3 owned accounts (Instagram, TikTok, YouTube) with follower series; 90 owned posts over 12 months with metric reads; 12 tracked creators; breakouts; 30 ideas; 8 tests; the ledger |
| Studio | 6 generated styles with versions (D23); 40 library assets; 12 footage shoots; 60 edits with versions and notes, 45 of them posted. Each posted edit is the same video as one owned post and one Trakyo content item. A month of calendar, ideas, and a queue with 1 running, 3 up next and 2 waiting for review |
| Funnel | Trakyo links per posted video; clicks, visits, forms, bookings and revenue attributed to those same videos; touches by channel |
| Compute | 2 cloud computers, 1 sandbox and 1 "own Mac", all fake; 12 months of sessions |
| Brain | About 140 documents: SOPs per department, offers, a brief per client, call notes per won deal, weekly meeting notes. Plus 36 skills over 8 domains |
| Usage | 12 months of ledger events (models by agent, compute credits); a workspace budget and 2 agent budgets; credit snapshots; an active plan with invoices from the Stripe fake |
| Burn | 365 days of Claude Code and Codex burn on 2 named machines, with a weekday rhythm and real-looking streaks (through W04's `burn.Store.Generate`) |
| Today | 3 approvals waiting (a render, a send, a computer), 1 blocked task, recent notifications |

**Naming rules.**
- Every person, company and handle is fictional, from curated lists in `world.go`.
- Phone numbers come from the 555-0100 to 555-0199 range reserved for fiction.
- Email and web domains come from a fixed list of fictional domains.
- A deny list fails generation if a name matches one of Brody's brands (Merydian, Exosoft, AGI Academy, The Syndicate, FounderOS itself as a client) or a listed real company.
- Before filming, `scripts/fos/demo/world-sheet.mjs` writes `research/v2/demo/WORLD.md` (names, logo, headline numbers) for Brody to review.

### 3.8 The generator

- **Through services.** `demo.Generate(ctx, ws, world)` runs under `JobScope(ws, "demo.generate")` and calls each module's `DemoSeed(ctx, world)` in `<module>/demo_seed.go`.
  - Those use the module's own store and service methods, so every row has the shape the module enforces.
  - No SQL in `demo` or `demo_seed.go` names a table the file's package doesn't own.
- **Historical rows** (past runs, renders, posts) go through each store's existing insert paths with explicit timestamps. Flows that would start work (begin an edit, start a computer) are never called to make history.
- **Order:** settings and profile → departments → agents and avatars → CRM, Funnel and Trakyo fakes → Content Lab → Studio → Compute → Brain and skills → usage and burn → approvals and notifications.
- **Progress** goes to `fos_demo_state` and the `settings` topic.
- A standard world generates in under 3 minutes on Brody's Mac; the time is recorded in `BUILD-LOG.md`.

### 3.9 Media

- **Tests** use fixture media: 2-second ffmpeg clips with a manifest.
- **Filming** uses a media pack built once on Brody's Mac by `scripts/fos/demo/build-media.mjs`:
  - it records scripted tours of the demo workspace's own screens from a production build, headless;
  - it cuts them with ffmpeg into 9:16 and 16:9 edits with title cards in the kit's fonts;
  - it extracts posters and thumbnails;
  - it writes `.fos-data/demo-media/<world_version>/` with a manifest (id, kind, duration, sha256).

  The pack never leaves the Mac and isn't committed; the manifest's hashes are.
- **Talking-head clips** can't be generated. If Brody supplies a folder of his own non-client clips through `FOS_DEMO_MEDIA_DIR`, the pack uses them for the footage shoots (§9 Q2).
- The generator uploads media through FounderOS storage under the demo workspace. Every edit, post, footage shoot and asset row points at a stored object.

### 3.10 OptimalEngine documents

- Brain documents are written from templates and world facts, with no model calls.
- They're ingested through the OE client, which resolves to the OE fake in a demo scope. The fake keeps a corpus per workspace, seeded at boot (§3.6), and answers search, files and ask from it, with citations.
- Real OE never sees demo traffic.

### 3.11 The scripted model (D25)

- The `llm` slug resolves to the stub in demo, even when real keys exist.
- The stub plays a conversation library in `demo/script/`:
  - replies per agent and intent, written in each agent's voice;
  - tool calls that run against the fakes;
  - streamed at a natural pace.
- An unmatched prompt gets an in-character reply that offers what the agent can do. It never mentions a stub or test.
- The model chip shows the model the agent is set to use.
- No model spend while filming.

### 3.12 Keeping it alive

- `fos-demo-advance` runs daily for demo workspaces only, through resolved clients. It adds the day's activity: runs, a lead or two, a render, posts' metric reads, burn, ledger events and revenue.
- On start it catches up missed days (up to 30), so the workspace never looks frozen after time away.

### 3.13 Never labelled

Inside the demo workspace only:
- connections show Live, with account labels from the world;
- the shell shows no "Fakes on";
- the model chip shows a real model name;
- no sample badges, and no "Preview with sample data" chips.

**Real workspaces are unchanged.** A fake there still never shows as live.

**The deny list** (case-insensitive): demo, sample, fake, stub, fixture, mock, dummy, placeholder, lorem, "test mode", "fakes on", "not configured", "not set up", example.com, `.invalid`, `.test`.
- It's checked in visible text, `title`, `aria-label`, `placeholder`, `alt`, SVG text, the document title, toasts and notifications, on every route and every opened surface.
- The Settings switch (§3.14) lives only in real workspaces, so the word appears only there.

### 3.14 The Settings switch (owner only)

- **Where.** Settings → Workspace in a real workspace. The section is shown only to the workspace owner, and only when `FOS_DEMO_WORKSPACE=allow`.
- **Off.** A switch with one line: "A separate workspace filled with a realistic business, for filming and client demos. It can't send, post, spend or reach real accounts."
- **Turning it on** creates the workspace, adds the owner as its owner, generates the world with a progress line, then offers **Open**, which switches to it like any workspace.
- **While on:** the demo workspace's name, the world's date, **Open** and **Regenerate** (teardown, then a fresh world).
- **Turning it off** confirms with an `alert-dialog`, then tears down (§3.15).
- **In the demo workspace itself,** Settings has no switch. Its Danger zone "Delete workspace" runs the same teardown.

### 3.15 Teardown

Teardown is idempotent and resumable: the link row in the real workspace records `tearing_down` until it finishes, and the next boot finishes a teardown that was cut short. In order:
1. Stop the advance job for it.
2. Drop its in-memory fakes and the fake-state rows.
3. Delete its Content Lab rows through the fork's internal route.
4. Delete its storage prefix.
5. Drop its OE fake corpus.
6. Delete the workspace with upstream's `DeleteWorkspace`; every `fos_*` row cascades, including the flag and state.
7. Delete the link row.
8. Verify that no table with a `workspace_id` column has a row for it, and that the storage prefix is empty.

Sessions still pointing at it get 404.

### 3.16 The defaults for D23 and D25

- **D23: his real styles are not in the demo workspace.** Demo styles, assets and media are generated. The generator never opens a scope on another workspace, and no stored object in the demo workspace shares a sha256 with the real workspace's library.
- **D25: the stub, scripted to look real.** No real model calls and no model spend in demo, whatever keys exist.

### 3.17 The SEC-10 suite

`scripts/fos/demo/run-egress-suite.sh`:
1. Starts the dev Postgres and builds the server with `-tags egressaudit`.
2. Sets real-shaped canary keys for every slug, with `FOS_FAKES` unset, so a real workspace would call out.
3. Points `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` at `scripts/fos/demo/egress-proxy.mjs`, with `NO_PROXY=127.0.0.1,localhost` and `NODE_USE_ENV_PROXY=1` for the Content Lab fork. The proxy records and refuses every non-loopback connection.
4. Serves the production web build on loopback.
5. Signs in as the owner, turns the demo workspace on and waits for ready.
6. Runs `npx playwright test -c playwright.demo.config.ts`, with the browser on the same proxy.
7. Fails if the proxy log or the audit file has any entry.

**The control run.** The same harness, on a real workspace with the same canary keys, must record at least one attempt. This proves the detector detects.

The mock-based Playwright suite can't run against a live server, so the demo suite is its own set: a route-by-route crawl that opens every surface (reusing W03's click-everything crawler in demo mode), plus the action flows in W12-25.

### 3.18 Environment

| Variable | Default | Meaning |
|---|---|---|
| `FOS_DEMO_WORKSPACE` | `off` | `allow` shows the Settings switch to owners and mounts the demo routes. `.env.example` and the packaged app's local env set `allow`; hosted installs keep `off` |
| `FOS_DEMO_MEDIA_DIR` | unset | A folder of Brody's own clips for footage shoots; without it the pack is screen tours only |
| `FOS_DEMO_SEED` | unset (random at creation, then stored) | A fixed seed, for a world that's the same every time |

---

## 4. UI regions and kit items

| Region | Kit items |
|---|---|
| Settings section (real workspace) | `card`, `switch`, `field`, `progress`, `button` (Open, Regenerate), `alert-dialog`, `badge`, `toast` |
| Everything inside the demo workspace | The modules' own screens, unchanged; W12 adds no UI there |

No library requests.

---

## 5. Data and migrations

All tables have `workspace_id uuid not null references workspaces(id) on delete cascade`, RLS enabled and forced through `fos_apply_tenancy`, and a tenancy seed.

**The flag: W01's migration 223 (master §12 CR6)**

W12 adds no flag table. `fos_workspace_flags(workspace_id, is_demo)` is defined, made immutable and guarded by W01-SEC-10a in `223_fos_workspace_flags.sql`. The generator inserts the row once when it creates the demo workspace. If W12 needs `created_by`, it asks W01 to add the column to 223 before P6, rather than defining a second table.

**266 `266_fos_demo.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_demo_state` (in the demo workspace) | `workspace_id pk`, `world_version int`, `seed bigint`, `size text` check `standard`, `as_of date`, `status text` check `generating\|ready\|failed`, `progress int` 0 to 100, `step text`, `error text null`, `generated_at`, `last_advance_day date null` |
| `fos_demo_links` (in the real workspace) | `workspace_id` (the real one), `demo_workspace_id uuid unique` (deliberately not a foreign key, so teardown can resume after the workspace is gone), `owner_user_id text`, `status text` check `active\|tearing_down`, `created_at`; pk `(workspace_id)`. A RESTRICTIVE policy shows a row only to `owner_user_id = current_setting('app.user_id', true)` |

**267 `267_fos_demo_fake_state.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_demo_fake_state` | `fake text`, `key text` (≤ 200), `value jsonb` (≤ 256 KB), `updated_at`; pk `(workspace_id, fake, key)`. A trigger refuses an insert for a workspace whose `fos_workspace_flags.is_demo` isn't true |

**268, 269:** reserved for W12 fixes.

---

## 6. Contract fragments

`docs/founderos/openapi/demo.yaml`. Every route is owner only, mounted only with `FOS_DEMO_WORKSPACE=allow` (404 otherwise), and refused from inside a demo workspace (404).

```yaml
/settings/demo:
  get: {x-action-class: read, x-min-role: owner,
        responses: {200: {available: boolean, state: off|generating|ready|failed|tearing_down,
                          workspace: {id, name}|null, progress: integer, step: string|null,
                          as_of: date|null, world_version: integer|null, error: string|null}}}
  put: {x-action-class: destroy,          # on=false deletes the workspace; on=true is checked as write
        x-loss: "Deletes the demo workspace and everything in it. Real workspaces are not touched.",
        body: {on: boolean}, responses: {202, 409: busy}}
/settings/demo/regenerate:
  post: {x-action-class: destroy, x-loss: "Replaces the demo workspace with a fresh one.", responses: {202, 409: busy}}
x-sse-events (topic settings): demo.progress {progress, step}, demo.ready {workspace_id}, demo.failed {error}, demo.removed {}
```

The upstream allow-list file (W01) gains a `demo` column with `allow`, `shim` or `refuse` per route (§3.4).

---

## 7. Items

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W12-01 | The generator writes the demo flag once, through W01's migration 223 (no second flag; master §12 CR6) | W01's `TestDemoFlagImmutable` and `TestDemoFlagNoRouteWrites` (W01-SEC-10a), plus `go test ./internal/founderos/demo -run TestGeneratorWritesFlagOnce`; tenancy suite | P6 | W01-SEC-10a |
| W12-02 | Migrations 266 and 267: state, owner-only links, fake state that refuses non-demo rows | `-run 'TestDemoStateRLS\|TestDemoLinkOwnerOnly\|TestFakeStateRefusesRealWorkspace'`; tenancy suite | P6 | |
| W12-03 | `IsDemo` and `Scope.Demo`: cached, set by `RequireWorkspace` and `JobScope`, fail closed on a read error | `go test ./internal/founderos/platform -run 'TestIsDemoCached\|TestIsDemoFailClosed\|TestJobScopeCarriesDemo'` | P6 | |
| W12-04 | The per-scope client resolver, every call site moved to it, no boot-time switch left | `go test ./internal/founderos/platform -run 'TestEveryClientResolvesToFakeForDemo'` (iterates the registry with every real key set and `FOS_FAKES` unset); `go test ./internal/founderos -run 'TestNoBootTimeFakeSwitch'` (AST scan: no `Config.Fake(` outside `platform/clients.go`); `TestSlugWithoutFakeFailsBoot` | P6 | |
| W12-05 | The guarded transport and dialer, `OutboundClient` as the only constructor, refusals logged | `-run 'TestDemoEgressRefused\|TestDemoEgressLogged\|TestLoopbackAllowedInDemo\|TestRealScopeUnaffected\|TestNoUnguardedClient'` (AST scan for `http.Client{`, `http.DefaultClient`, `net.Dial`, `RedactingClient(` outside `platform`) | P6 | |
| W12-06 | Upstream routes: a demo policy per allow-listed route; shims answer realistically; refused routes 404 | `go test ./cmd/server -run 'TestUpstreamDemoPolicy\|TestUpstreamDemoRefused404\|TestInviteShimSendsNothing'` | P6 | W01 SEC-01 allow-list with its `demo` column |
| W12-07 | Jobs declare a demo policy; real-provider jobs skip demo workspaces | `-run 'TestEveryJobDeclaresDemoPolicy\|TestMiosaPullSkipsDemo\|TestBillingSyncSkipsDemo'` | P6 | |
| W12-08 | Machines: worker and usage-reporter tokens for a demo workspace never authenticate; registration still completes in the UI; every demo computer is a fake | `-run 'TestDemoWorkerTokenRefused\|TestDemoComputersAllFake\|TestDemoReporterTokenRefused'` | P6 | W04-10 |
| W12-09 | Fakes keep state per demo workspace, seeded at boot from the world | `-run 'TestDemoFakeStateSurvivesRestart\|TestDemoFakesSeededAtBoot\|TestInstallFakesStayInMemory'` | P6 | |
| W12-10 | Honesty exceptions in demo only: Live connections, no Fakes on, real model name, no sample chips; real workspaces unchanged | `-run 'TestDemoHealthLive\|TestRealWorkspaceStaysHonest'`; `web/tests/e2e/honesty.spec.ts` unchanged and green | P6 | |
| W12-11 | The world: deterministic, fictional, avoids real brands; the world sheet for Brody | `-run 'TestWorldDeterministic\|TestWorldFictional\|TestWorldAvoidsRealBrands\|TestWorldExternalLinksFictional'`; artifact `research/v2/demo/WORLD.md` (evidence, not a gate) | P6 | |
| W12-12 | The generator: through each module's `demo_seed.go`, only on the demo workspace, with progress | `-run 'TestGeneratorUsesServicesOnly\|TestGeneratorWritesOnlyDemoWorkspace\|TestGenerateStandardUnder3Min'`; a seed test per module (`go test ./internal/founderos/<module> -run TestDemoSeed`) | P6 | W04-31 (burn), W05-18 (avatars) |
| W12-13 | Consistency across modules | `-run TestWorldConsistency`, through each module's read services: Home revenue equals Funnel revenue for the period; posted Studio edits, owned posts and Trakyo content items are the same videos; roster agents equal team map and Brain department agents; spend summaries equal the sum of events; CRM clients each have a Brain brief; the burn grid's total equals the generated burn | P6 | |
| W12-14 | Media: fixture clips for tests; the pack builder; every media row resolves | `-run 'TestDemoMediaFromManifest\|TestEveryDemoMediaRowResolves'`; the pack built once with `node scripts/fos/demo/build-media.mjs`, logged in `BUILD-LOG.md` | P6 | |
| W12-15 | Brain documents in the OE fake per workspace: search, files and ask answer from the corpus | `-run 'TestDemoOECorpusSeeded\|TestDemoBrainSearchFindsClientBrief\|TestDemoAskCitesDocuments'` | P6 | W06: the OE fake keeps a corpus per workspace |
| W12-16 | Content Lab: the world imported into the fork; the fork's scraping and AI resolve per workspace and never egress for demo | fork test `services/content-lab/test/demo-workspace.spec.ts` (`demo workspace never calls providers`, `world import is idempotent`); `-run TestDemoLabSeeded` | P6 | W10 review of the fork change |
| W12-17 | The scripted model (D25): stub even with keys, a reply for every quick action, in character, no deny-list words | `-run 'TestDemoLLMIsStubEvenWithKey\|TestScriptedReplyForEveryQuickAction\|TestScriptLibraryHasNoDenyWords\|TestUnmatchedPromptStaysInCharacter'` | P6 | |
| W12-18 | Keeping it alive: the daily advance job and catch-up | `-run 'TestDemoAdvanceAddsTodayOnce\|TestDemoAdvanceCatchesUp30\|TestAdvanceSkipsRealWorkspaces'` | P6 | |
| W12-19 | The Settings switch: owner only, gated by env, progress, Open, Regenerate, confirm on off; absent inside the demo workspace | `web/tests/e2e/settings-demo.spec.ts › owner sees switch, admin does not`, `› progress to ready then open`, `› off asks to confirm`, `› no switch inside the demo workspace`; `go test ./internal/founderos/demo -run 'TestDemoRoutesOwnerOnly\|TestDemoRoutes404WhenNotAllowed\|TestDemoRoutes404InsideDemo'` | P6 | |
| W12-20 | Teardown leaves nothing, and resumes after a crash | `-run 'TestDemoTeardownLeavesNothing\|TestTeardownResumesAfterCrash\|TestSessionsToRemovedWorkspace404'` (scans every table with a `workspace_id` column, the storage prefix, the fork's rows and the fake state) | P6 | |
| W12-21 | Separation: real workspaces untouched by create, advance and teardown; no demo row outside the demo workspace | `-run 'TestRealWorkspaceUntouchedByDemo\|TestNoDemoRowsOutsideDemo'` (a row checksum of the real workspace before and after); the tenancy suite runs with a demo workspace present | P6 | |
| W12-22 | D23: no real library in demo | `-run TestDemoHasNoRealLibrary` (no sha256 overlap with the real workspace's styles, assets and media; the generator opens no other scope) | P6 | |
| W12-23 | Never labelled: the deny-list crawl of every route and surface | `web/tests/e2e-demo/never-labelled.spec.ts` | P6 | W03 click-everything crawler |
| W12-24 | Fills every module: Home, Brain, Compute, Skills, Agents, Chats, Funnel, Content Lab, Studio, Usage, Connections, Blueprint and Settings render ready, with no empty or not-configured state | `web/tests/e2e-demo/fills-every-module.spec.ts` | P6 | |
| W12-25 | Actions complete against fakes: send a chat, approve a spend, render, post a video, start a computer, brain dump and ask, Funnel push, Lab add source, invite, connect a service | `web/tests/e2e-demo/actions-complete.spec.ts` | P6 | |
| W12-26 | SEC-10: the egress suite, and its control run | `scripts/fos/demo/run-egress-suite.sh` passes with 0 proxy records and an empty audit file; `--control` records at least one attempt on a real workspace | P6 | W01 (gate wiring as SEC-10) |
| W12-27 | Contract fragment and generated client | `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff; `go test ./internal/founderos/demo -run TestDemoRoutesMatchContract` | P6 | |
| W12-28 | Docs: `docs/founderos/SETUP.md` "Demo workspace", and the guarantee in `docs/security/THREAT-MODEL.md` | Both files carry the sections; the SEC-13 docs check passes | P6 | W01 SEC-13 |
| W12-29 | Later surfaces in demo: the host terminal resolves to a scripted fake terminal; Web Push is refused by the guard; the BusinessOS desktop and Canopy entries are hidden in demo | `-run 'TestDemoTerminalIsFake\|TestDemoWebPushRefused'`; `never-labelled.spec.ts` and `fills-every-module.spec.ts` re-run in the P7 and P8 gates | P7 | W13 (terminal slug, Canopy and desktop entries), W14 (`webpush` slug) |

---

## 8. Risks

1. **A client that dodges the guard.** A Go client built some other way, a goroutine that drops its context, or a Node client that ignores proxy settings could escape. The guard is layered:
   - the static constructor rule;
   - the resolver registry that fails at boot;
   - the dial audit;
   - the proxy with its control run.

   W12-26 runs in every gate from P6, so a new module that forgets is caught when it lands.
2. **Shared touches across packages.** Moving the fake switches touches packages other workstreams finished in P2 to P5. Each touch is one listed line, the commit lists them, and each module's tests run in the same gate.
3. **Authentic means convincing.** A world that looks generated fails Brody's purpose even if it's safe. The world sheet, the media pack from real screens and the scripted replies are reviewed by Brody before filming; the consistency test catches mismatches the eye would.
4. **External links.** Post, invoice and Drive links point at fictional domains, and a click opens the system browser. That's a user action, not a side effect, but a fictional domain could belong to someone. The domain list is reviewed by Brody (§9 Q3).
5. **Drift as modules change.** A module that adds a table without updating its `demo_seed.go` leaves part of the screen empty in demo. `fills-every-module.spec.ts` fails, which points at the module.
6. **Honesty exceptions leaking.** The exceptions are keyed only on `Scope.Demo`. `TestRealWorkspaceStaysHonest` and the existing honesty suite guard the real side.

## 9. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | What business is the demo? | A small AI automation and content studio that mirrors how FounderOS is meant to be used, under a fictional name Brody approves in `WORLD.md` |
| Q2 | Talking-head footage in demo Studio | Screen tours only, unless Brody points `FOS_DEMO_MEDIA_DIR` at his own non-client clips |
| Q3 | Fictional domains for client emails and links | A fixed list of invented domains, reviewed by Brody. The alternative is subdomains of a domain he owns, which shows his domain on camera |
| Q4 | Human teammates in demo | None besides the owner. Department seats and task owners are agents or "Me", so no login accounts are made for fictional people |
| Q5 | BusinessOS desktop and Canopy in demo | Hidden: they run upstream and coding-agent work that can't honour the flag (W12-29) |
| Q6 | One demo workspace per owner, or several? | One per real workspace owner; Regenerate replaces it |
| D23 | His real styles in the demo workspace? | No (§3.16, W12-22) |
| D25 | Stub or real model? | The stub, scripted to look real (§3.11, W12-17) |
