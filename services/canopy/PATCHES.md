# FounderOS patches to Canopy

Canopy is vendored at the commit in `UPSTREAM`, unmodified in its own commit, with these patches on top. Each changed file carries a `FounderOS patch (x)` comment at the change, and `scripts/fos/canopy-verify` checks that every file listed under a patch still has its marker. The patches stay in this build. Offering them to Roberto as pull requests waits on Brody's word (D20, W13 §4.4); each section ends with the note for upstream.

Why FounderOS needs them: FounderOS serves the SPA at `/canopy/` from its own server and reaches the backend only through its own proxy, after its sign-in and local operator checks (W13 §4.4). Canopy's terminals and agent runtimes run as the host user, so reaching Canopy is reaching a host shell.

## Patch (a): one configurable base (W13-22)

SvelteKit `paths.base` is `/canopy`. One `API_BASE` (`/canopy/api/v1`) and one `WS_BASE` (`/canopy/socket`) in `desktop/src/lib/api/base.ts`, relative to the page's origin, replace the eight hardcoded absolute backend URLs (port 9190). The socket URL follows the page's scheme (`ws:` or `wss:`) and host. Root-absolute app paths (`goto('/sessions/...')`, `<a href="/...">`) get the base too: a Vite transform points every `$app/navigation` import at a small wrapper, and the root layout starts an observer that prefixes root-absolute anchors. Active-route checks compare the path without the base.

Files:
- `desktop/svelte.config.js`
- `desktop/vite.config.ts`
- `desktop/src/lib/api/base.ts`
- `desktop/src/lib/api/base.test.ts`
- `desktop/src/lib/fos/navigation.ts`
- `desktop/src/lib/fos/navigation.test.ts`
- `desktop/src/lib/fos/links.ts`
- `desktop/src/lib/fos/links.test.ts`
- `desktop/src/lib/api/client.ts`
- `desktop/src/lib/api/realtime.ts`
- `desktop/src/lib/api/queries/scrollback.ts`
- `desktop/src/lib/api/queries/sessions.ts`
- `desktop/src/lib/api/queries/live-runs.ts`
- `desktop/src/lib/stores/terminal-harness.svelte.ts`
- `desktop/src/lib/design/patterns/TerminalSession.svelte`
- `desktop/src/lib/design/patterns/command-center/CommandTile.svelte`
- `desktop/src/lib/design/patterns/diff/CommitModal.svelte`
- `desktop/src/lib/design/patterns/Sidebar.svelte`
- `desktop/src/routes/+layout.svelte`
- `desktop/src/routes/settings/+layout.svelte`
- `desktop/src/routes/agent-control/+page.svelte`

Note for upstream: `CANOPY_BASE_PATH=''` at build time gives the root-served SPA back, now talking to its own origin, so the Tauri shell, a browser and a reverse proxy all work from one build setting instead of a fixed port.

## Patch (b): RequireSharedSecret (W13-23)

`CanopyWeb.Plugs.RequireSharedSecret` runs in `CanopyWeb.Endpoint` before the body parser and the router, so it covers the `:api` pipeline and every other route (the dev dashboard, Swagger). `UserSocket.connect/3` reads the same header from `x_headers` connect info. Both compare `x-canopy-secret` with `CANOPY_SHARED_SECRET` using `Plug.Crypto.secure_compare`. A missing or wrong secret is a 401 (the socket refuses the connection), and with no secret configured everything is refused. `config/test.exs` sets `:require_shared_secret` to false so upstream's suite runs unchanged; `require_shared_secret_test.exs` switches it on.

Files:
- `backend/lib/canopy_web/plugs/require_shared_secret.ex`
- `backend/lib/canopy_web/endpoint.ex`
- `backend/lib/canopy_web/channels/user_socket.ex`
- `backend/lib/canopy_web/router.ex`
- `backend/config/runtime.exs`
- `backend/config/test.exs`
- `backend/test/canopy_web/plugs/require_shared_secret_test.exs`

Note for upstream: this closes the open API and terminal socket (any local process, or a web page through the socket, could open terminals and start runtimes) with the smallest change. The `TODO(auth)` per-user token in `UserSocket` would replace it.

## Patch (c): check_origin on in dev (W13-24)

`config/dev.exs` set `check_origin: false`. It now checks against `CANOPY_ALLOWED_ORIGINS` (comma-separated), defaulting to FounderOS's API origin (`http://127.0.0.1:8801`, `http://localhost:8801`). In a release, `config/runtime.exs` uses the same variable when it is set; unset keeps upstream's `PHX_HOST` check.

Files:
- `backend/config/dev.exs`
- `backend/config/runtime.exs`
- `backend/test/canopy_web/check_origin_config_test.exs`

Note for upstream: with the socket open and the origin check off, any page the user visited could open `ws://localhost:9190/socket` while Canopy ran (cross-site WebSocket hijacking).

## Patch (d): run settings FounderOS needs (W13-26)

- A release no longer requires `MIOSA_API_URL` and `MIOSA_API_KEY` (they were `raise` in `config/runtime.exs`); unset leaves MIOSA off, as in dev. FounderOS runs Canopy with both unset, so Canopy can't make billable sandboxes outside FounderOS's spend gate.
- `config/dev.exs` takes the database name from `CANOPY_DB_NAME` (default `canopy_dev`, upstream's), because `scripts/fos/canopy-db.sh` creates `canopy`, owned by `canopy_app`.

Files:
- `backend/config/runtime.exs`
- `backend/config/dev.exs`

Note for upstream: MIOSA is optional everywhere else in Canopy (`Canopy.Miosa.configured?/0`); only the release config made it mandatory.

## Patch (e): no permission-bypass flags (W13, master rule 7)

FounderOS never launches or configures an agent with a flag that skips its permission prompts or its sandbox (SPEC §0, `TestNoPermissionBypassFlags` scans every tracked file). Upstream defaulted Claude Code to skipping its permission prompts, offered a toggle for that and one for switching off Codex's approvals and sandbox, and suggested both flags in the terminal's ghost completions. All of that is gone: the spawn pipeline passes no such flag, no stored setting can add one, the toggles aren't in either runtime's config schema, and the suggestions are plain `claude` and `codex`.

Files:
- `backend/lib/canopy/agents/spawn_pipeline.ex`
- `backend/lib/canopy/runtimes/claude_local/args.ex`
- `backend/lib/canopy/runtimes/claude_local/config.ex`
- `backend/lib/canopy/runtimes/codex_local/args.ex`
- `backend/lib/canopy/runtimes/codex_local/config.ex`
- `backend/test/canopy/runtimes/codex_local/args_test.exs`
- `backend/test/canopy/runtimes/codex_local_test.exs`
- `desktop/src/lib/design/patterns/mosaic/panes/agent-conversation/useGhostSuggestion.svelte.ts`
- `docs/23-runtime-e2e-matrix.md`

Note for upstream: Canopy's agents can still run unattended through each CLI's own allow-lists and settings files; a bypass default makes a host shell of every prompt injection.

## Patch (f): dependency advisories (CR29)

`mix hex.audit` on the vendored lock found HIGH advisories in bandit, db_connection, ecto, guardian, hpax, jose, mint, phoenix, plug, postgrex and req (and medium or low ones in decimal, phoenix_html, phoenix_live_view and plug_crypto). Each is bumped to a fixed release: bandit 1.15.0, phoenix 1.8.17, ecto 3.14.3 with ecto_sql 3.14.0, which needs decimal 3.2.0 (a major version) and open_api_spex 3.22.4, and the rest by `mix deps.update`. `mix hex.audit` now reports only `erlexec` 2.2.4, retired (deprecated) with no successor Canopy can use; `security-scan mix` counts it and gates HIGH and CRITICAL for Canopy. Canopy's suite on the new lock: 3,251 of 3,257 pass; the 6 failures are `Canopy.Search.Backend.RipgrepTest`, which needs the `rg` binary (not installed on this Mac, `:ripgrep_not_available`), not the bump.

2026-12-11 (2.2 P0 gate): `mix hex.audit` found phoenix 1.8.17 (EEF-CVE-2026-121807, HIGH, socket message decoding memory) and, below the gate, phoenix_live_view 1.2.15 (EEF-CVE-2026-144442, MEDIUM) and yaml_elixir 2.12.1 (EEF-CVE-2026-140436, MEDIUM). Bumped by `mix deps.update`: phoenix 1.8.18 (which takes plug 1.20.5), phoenix_live_view 1.2.16, yaml_elixir 2.13.0. `mix hex.audit` again reports only `erlexec` 2.2.4, retired. Canopy's suite on the new lock, against a scratch Postgres 18 cluster: 3,251 of 3,257 pass, the same 6 `RipgrepTest` failures (no `rg`).

Files:
- `backend/mix.exs` (`ecto_sql ~> 3.14`)
- `backend/mix.lock`
