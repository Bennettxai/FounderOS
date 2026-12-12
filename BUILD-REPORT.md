# FounderOS 2.0 build report

Written 2026-11-23 at the end of the single-go build of `SPEC.md` v1.2. Every claim here points at `BUILD-LOG.md` (one row per item, with its proof) or at `BLOCKERS.md`. To run the app, see `docs/founderos/SETUP.md`.

## Where it stands

- **The build:** all 12 modules are built and committed: 218 commits on top of the spec seed (`a7a398d`) up to the gated `3555819`, tagged `fos-p6` to `fos-p10`. There are 46 FounderOS migrations (165 to 211) and 101 `fos_*` tables, every one with RLS forced.
- **The final gate:** green on a clean worktree at `3555819`. Phases P0 to P10 are tagged `fos-p0` to `fos-p10`. The gate covers gofmt, vet, every Go package, the contract bundle, `api:gen` with no diff, typecheck, lint, unit, build, all Playwright specs and gitleaks over the git history (totals below).
- **Fakes and live services:** every paid or external service runs on its fake, or shows Not set up where it has none. The app says so with the `Fakes on` badge, and a service with no key shows Not set up with a Set up link. The one live service is OptimalEngine, with auth on and a scoped key per workspace.
- **Pushing:** nothing has been pushed. `git remote -v` shows only `upstream`, and its push URL is `DISABLED-founderos-never-pushes`. There is no `origin`.

## Modules

| Module | Built | Works live today | Runs on a fake until a key or decision lands |
|---|---|---|---|
| M01 Home (owner view) | All B, A and U items | Agent team map, Done today, checklist, approvals, from the other modules' real data. First paint about 290 ms | The billing card follows M11 (Stripe fake) |
| M02 Studio (chat first, R11) | Backend B01 to B23; chat C01 to C17, including Studio's own approval card; UI U01 to U11; worker W01 to W10 | Worker protocol end to end against the real Go server and Postgres (`workers/studio/e2e`). Footage indexing runs locally: shots, keyframes, contact sheets, and a transcript when `whisper-cli` is installed. glassjaw-pipeline is pinned at `974cc95`, and its bundle was built live | Studio's chat agent (needs an LLM key); renders (need `CLAUDE_CODE_OAUTH_TOKEN` on the worker Mac); Zernio publishing, Drive and Apify. Zernio and Apify have real clients and health checks, so a saved key makes them live |
| M03 Content Lab (CINTEL fork) | Service S01 to S17 (Radar included); Go B01 to B12; UI U01 to U10 | The fork boots on local Postgres without Docker (`make fos-lab-dev`, 127.0.0.1:3001). Radar's free sources (HN, Hugging Face, GitHub, vendor feeds, Wikipedia with `LAB_CONTACT_URL`) need no key; they answered live once when their fixtures were recorded. Send to Studio creates a real Studio idea | Everything that scrapes or analyses: needs Docker, a CINTEL schema dump and `APIFY_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY` |
| M04 Funnel | All items except B07 | Stage funnel, decay map, content to cash, content share on stored data | Attio, GoHighLevel and Trakyo aren't in the default fakes, so they show Not set up until `ATTIO_API_KEY`, `GHL_API_KEY`, `TRAKYO_API_KEY` are saved. Their fakes and `?sample=1` exist for tests and demos |
| M05 Agents and Chat | B01 to B15, B20, A01 to A03, U01 to U08, U20 | Tool registry, approvals (run once), grants, spend gate, threads, dock, receipts with Undo | Model replies run on the stub model until `ANTHROPIC_API_KEY` (or the gateway vars) is set |
| M06 Compute | B01 to B19, A01 to A04, U01 to U11 | Machine registry, "This Mac" install through the Electron bridge, worker tokens | MIOSA cloud computers (`FOS_MIOSA_API_KEY`); the webhook signature is unverified |
| M07 Brain | Every item | Search, files and ingest on the live OptimalEngine; Cmd K brain hits | Ask needs an LLM key. Without `OPTIMAL_OLLAMA_URL`, search is keyword only and says so |
| M08 Skills | B01 to B11, A01, A02, U01 to U07 | Skills tree, versions and the version diff; 200-skill perf inside budget | Nothing external |
| M09 Blueprint | B01 to B10, A01, U01 to U06 | The 303-node canvas, inspector and states | Blueprint Ask needs an LLM key |
| M10 Connections | B01 to B09, A01, A02, U01 to U06 | The board on the kit's `connections` block; OE health live (11 ms); secrets never echoed | Each service stays Not set up until its key is saved |
| M11 Usage | B01 to B11, A01 to A04, U01 to U08 | Ledger, LLM views, credits, owner view, CSV export | Stripe billing (`STRIPE_SECRET_KEY`) |
| M12 Settings | B01 to B13, A01, A02, U01 to U12 | Members, roles, modules on and off, appearance, onboarding | Nothing external |

The desktop app is Electron 45. `npm run make` produces an unsigned `FounderOS.app`, a dmg and a zip, and the packaged smoke test passes 6/6.

## What is blocked, and on what

| Item | Waiting on | Until then |
|---|---|---|
| Live checks (SPEC §13.1) | Keys in `desktop/backend-go/.env`, plus `FOS_LIVE_SPEND_OK=1` and `FOS_LIVE_SPEND_CAP_USD` (default 0) | Fakes everywhere except OptimalEngine |
| Content Lab live run | Docker and the supabase CLI, a CINTEL schema dump (its 112 migrations don't replay from scratch), and the keys above | Go side and screens on the CINTEL fake |
| macOS signing and updates | `APPLE_IDENTITY`; for notarization, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`; an update feed at `FOUNDEROS_UPDATE_URL` | Unsigned build; signing and auto-update are skipped cleanly |
| Packaged app sign-in | A hosting decision (SPEC Q1) or an approved change to upstream's cookie `SameSite` | The packaged app can't stay signed in against the dev backend. The dev Electron app is unaffected |
| MIOSA webhooks (M06-B17) | MIOSA's webhook event names, its signature scheme and a public URL | Status comes from polling; the route's signature check is marked unverified |
| Funnel CRM tie-in (M04-B07) | Skipped: upstream `deals` has no `workspace_id`, so it can't be scoped safely | Funnel reads its own sources only |

## Where the build differs from the spec

- **S3 storage:** `FOS_STORAGE=s3` was a stub until the final pass. It is now built on `minio-go` and tested against an in-process S3 server (gofakes3): put, multipart, Range reads across a part boundary, delete, bad keys and the media route's 206. It hasn't been run against a real bucket.

- **Content Lab:**
  - The e2e specs live in `web/tests/e2e/lab-*.spec.ts`, not `web/tests/lab/`.
  - Today's period uses `?days=`, because Usage owns `?period=`.
  - Radar doesn't name pings with a model: a ping whose name can't be parsed matches events only by URL or repo. Two GladOS rules that contradicted their own examples (launch detection, one angle rule) were narrowed.
  - To build Radar's test fixtures, the free public endpoints (HN, Hugging Face, GitHub, Wikipedia) were called live once, with no keys. Tests replay the recordings.
- **Send to Studio:** it goes through `studio.Service.CreateIdeaTx`, with `contentlab.StudioIdeaInput` as an alias of `studio.NewIdea`. As first built, it could never reach Studio.
- **Cmd K:** it now runs on the kit's `command-palette` block, with three behaviour changes:
  - The "Searching" row is announced to screen readers only.
  - Typing in the top bar opens the palette without carrying that character into it.
  - The block owns the Cmd K shortcut.
- **Tabs:** the Studio and Usage route tabs keep manual activation, so arrowing through them doesn't load every page.
- **Postgres:** the stack runs on Postgres 18, not 16, because Homebrew's pgvector builds only for 18 and 19.
- **Studio chat limits:**
  - The kit's `Ask` composer is a plain textarea, so an `@` chip sits in the chip row just above the text, not between words.
  - "Pause at 0:14" is reached by setting the playhead, because the seek bar's keys step 5 seconds.
- **Found and fixed in the final sweep:** a check of every test the module specs name against the code found real gaps that the builders had reported done. All are now built, with their tests:
  - the S3 backend
  - Studio's live Apify client
  - Zernio and Apify health checks
  - Radar's sources
  - twelve Studio chat acceptance specs, and the behaviour they exposed
  - Studio's approval card
  - the default approval card rounding $0.40 to $0

## Outside the spec: GladOS layouts

The screens use GladOS's design language through the kit, but not its layouts. The research recorded what each GladOS screen does, not how it is arranged, and the builders worked from the spec and the kit only. A layout-parity pass needs Brody's go-ahead:
1. Capture every GladOS screen from a copy of `glados-private`.
2. Write a layout spec per screen.
3. Rebuild the screens, each with a screenshot comparison test.

## The glass kit

- **Version:** all 148 items of FounderOS Glass are installed at v1.0.0 (`8428a19`), pinned in `web/fos-library.json`. Each file keeps the library's copyright line.
- **No hand-built UI:** every screen is built from the kit.
- **Installed but not wired (16):** these have no screen yet. Each has a row in `BUILD-LOG.md` (`kit: <name>`) giving the reason.
  - agent-chat, dashboard, data-table-page
  - plan, reasoning, pagination, input-otp
  - context-menu, menubar, native-select, navigation-menu, pill-nav, rings
  - spring, toggle, use-scrim-lock

## Security

- **Tenancy suite:**
  - It discovers every route from gin and checks each one as a second workspace, with exemptions reasoned and source-checked.
  - `TestTenancySuiteCatchesUnguardedRoute` proves an unguarded route fails.
  - Every `fos_*` table has RLS forced. Requests run as `fos_app` inside `WithWorkspaceTx`.
- **Secrets:**
  - Provider errors go through `platform.RedactingClient` (OE, MIOSA, LLM, CINTEL), so a key echoed back is redacted.
  - Migration 211 hides `workspaces.settings` from `fos_app`.
  - Secrets are never echoed by the Connections API.
  - gitleaks scans the git history in every gate, and checked false positives are listed in `.gitleaksignore` with reasons.
- **No permission bypass:**
  - The Electron agent runner uses `--permission-mode default` (Claude) and `--sandbox read-only` (Codex), and it refuses to start unless `FOS_LOCAL_AGENT_RUNNER=1`.
  - The bypass flags in upstream's terminal code were removed.
- **Open limits:**
  - SQL inside a transaction could still `SET ROLE` back; a source scan is the guard.
  - govulncheck reports 2 Docker daemon issues with no fixed release.

## Test totals (2026-11-23)

| Suite | Result | Where it ran |
|---|---|---|
| Go, `internal/founderos/...` | 25 packages pass (758 test functions), including tenancy over every route and the contract check | final gate, clean worktree at `3555819` |
| Web unit (vitest) | 41 files, 373/373 | final gate |
| Web e2e (Playwright, chromium, headless) | 560/560, parallel plus the serial perf project | final gate |
| Typecheck, lint (no raw colour, no emoji, no raw Set up links, no G-brain) | clean | final gate |
| Contract | `openapi.yaml` up to date; `api:gen` no diff | final gate |
| gitleaks over git history | no leaks | final gate |
| Content Lab fork (vitest) | 54 files, 286/286 | main tree at `7b9e4f4` |
| Studio worker, Python adapter (pytest) | 102 passed, 1 skipped (`test_glassjaw_pinned` needs a synced glassjaw checkout) | main tree |
| Studio worker, Go watcher | passes | main tree |
| Studio worker e2e against the real Go server and Postgres (`-tags=integration`) | passes (90 s) | main tree |
| Desktop unit (`npm test`) | 51/51 | main tree |
| Desktop Electron (`test:electron`, window hidden) | 5/5 | main tree |
| Desktop packaged smoke (`test:packaged`) | 6/6, twice | X32, 2026-11-23 |

## What Brody does next

1. **Turn on live services:**
   - Put the keys in `desktop/backend-go/.env`; the "Environment variables" section of `docs/founderos/SETUP.md` lists them.
   - Set `FOS_LIVE_SPEND_OK=1` and a `FOS_LIVE_SPEND_CAP_USD`.
   - The build then runs the §13.1 live checks the first time each key is present.
2. **Content Lab live:** install Docker and the supabase CLI, and supply a CINTEL schema dump.
3. **Signing:** add Apple credentials to sign and notarize.
4. **Hosting:** pick hosting (SPEC Q1). That also fixes packaged sign-in.
5. **GitHub:** decide on a private, standalone GitHub repo for backup. It must not be a fork of BusinessOS, because forks of public repos are public. Nothing is pushed until Brody says so.
6. **Layouts:** decide on the GladOS layout-parity pass above.
