# FounderOS 2.0 changes to BusinessOS

FounderOS 2.0 is a modified version of BusinessOS (Apache License 2.0, see `LICENSE` and `NOTICE`). This file is how the fork marks its changes, as the licence's section 4(b) asks.

## Areas that are entirely FounderOS's own (added)

- `web/`: the FounderOS app
- `services/content-lab/`: the CINTEL fork (Brody's own repo)
- `workers/studio/`: the Studio worker and adapter
- `desktop/backend-go/internal/founderos/`: every FounderOS Go package
- `desktop/backend-go/internal/database/migrations/1[6-9][5-9]_fos_*`, `2[0-1][0-9]_fos_*`: FounderOS migrations (165 onward)
- `spec/`, `research/`, `docs/founderos/`, `SPEC.md`, `ARCHITECTURE.md`, `BUILD-LOG.md`, `BLOCKERS.md`, `CHECKLIST.md`

## Upstream files FounderOS changed

Generated on 2026-11-23 from `git diff --name-status upstream/main..HEAD`. Regenerate it with the same command after merging upstream.

- `.env.example`
- `.github/workflows/desktop-release.yml`
- `.gitignore`
- `.gitleaksignore`
- `AGENTS.md`
- `Makefile`: `make fos-app`, the stack on a production build of `web/` (2.1 W02-09)
- `NOTICE`
- `README.md`
- `SYSTEM.md`
- `desktop/.gitignore`
- `desktop/backend-go/cmd/server/bootstrap.go`
- `desktop/backend-go/cmd/server/main.go`: binds to `SERVER_HOST` (default `127.0.0.1`) through `listen.go`, so a developer machine isn't reachable from its network
- `desktop/backend-go/internal/config/config_types.go`, `config_load.go`: `SERVER_HOST`
- `docker-compose.yml`, `docker-compose.production.yml`: `SERVER_HOST: "0.0.0.0"` inside the containers
- `desktop/backend-go/cmd/server/routes_security_test.go`
- `desktop/backend-go/go.mod`
- `desktop/backend-go/go.sum`
- `desktop/backend-go/internal/handlers/routes.go`
- `desktop/backend-go/internal/middleware/cors.go`
- `desktop/backend-go/internal/terminal/agent.go`
- `desktop/forge.config.ts`: Electron fuses through `@electron-forge/plugin-fuses` (RunAsNode, NODE_OPTIONS and `--inspect` off; app code only from the checked `app.asar`) (2.1 W01-SEC-05h)
- `desktop/package-lock.json`, `desktop/package.json`: `@electron-forge/plugin-fuses` 8.0.1 and `@electron/fuses` 2.1.3, pinned (2.1 W01-SEC-05h)
- `desktop/resources/Info.plist`
- `desktop/resources/dmg-background.png`: regenerated, plain, no text or monogram (2.1 W02-02)
- `desktop/resources/icons/icon.icns`, `icon.ico`, `icon.png`, `tray-icon.png`, `tray-icon@2x.png`: regenerated from Brody's FounderOS assets, replacing the drawn "F" (2.1 W02-02)
- `desktop/scripts/build-backend.sh`
- `desktop/scripts/build-frontend.sh`
- `desktop/scripts/generate-icons.js`: rewritten to composite `resources/brand/` deterministically into every icon, the web set included (2.1 W02-02, CR15)
- `desktop/scripts/generate-updater-metadata.mjs`
- `desktop/scripts/stage-engine.sh`
- `desktop/scripts/upload-updater-metadata.mjs`
- `desktop/src/main/agents/runner.test.ts`
- `desktop/src/main/agents/runner.ts`
- `desktop/src/main/auth/development-oauth-relay.ts`: installs nothing itself; the query goes to the state check, an unsolicited callback is a 403, and `FOS_DEV_OAUTH_RELAY_PORT` moves it (2.1 W01-SEC-05g)
- `desktop/src/main/backend/manager.ts`
- `desktop/src/main/database/sqlite.ts`
- `desktop/src/main/engine/credential-key.test.ts`
- `desktop/src/main/engine/credential-key.ts`
- `desktop/src/main/engine/manager.ts`
- `desktop/src/main/index.ts`: deep-link sign-in only for a state the app issued, never `?token=` (W01-SEC-05g); permissions deny by default (05d); the CSP on app:// (05c); no meeting recorder or upstream IPC (05a); the Quick Chat Shortcut menu item (W02-23); main-process diagnostics for the Electron tests (2.1)
- `desktop/src/main/ipc/index.ts`: upstream's ~120 `window.electron` handlers removed; only `ipc/registry.ts`'s channels, each through the sender check (2.1 W01-SEC-05a, 05e); the sync start comes from `sync/start.ts` (2.1 W01-SEC-15c)
- `desktop/src/main/popup/chat-popup.ts`: sandboxed, navigation-locked popup (W01-SEC-05b); no `popup:*` or `shortcuts:*` IPC (05a); only Quick Chat on Cmd+Shift+Space, never Cmd+Space, Cmd+D or Option+Space, and no Accessibility prompt (2.1 W02-23)
- `desktop/src/main/scaffold.ts`
- `desktop/src/main/sync/engine.ts`
- `desktop/src/main/updater/auto-update.ts`: no `updates:get-version` handler (2.1 W01-SEC-05a)
- `desktop/src/main/utils/dev-user-data.ts`
- `desktop/src/main/utils/safe-console.ts`
- `desktop/src/main/window.ts`: options from `window-options.ts` (sandbox, no `<webview>`, lights at {18, 21}); `<webview>` never attaches; navigation lock and `openExternal` through the scheme check; the input watchdog (2.1 W01-SEC-05b, 05f, W02-08, W02-24)
- `desktop/src/preload/index.ts`: rewritten; upstream's `window.electron` bridge deleted, `window.fos` only (`apiUrl`, `platform`, `worker`), plus the watchdog's input counter (2.1 W01-SEC-05a, W02-06, W02-24)
- `desktop/tsconfig.json`
- `desktop/vite.main.config.ts`
- `desktop/vite.preload.config.ts`
- `frontend/src/lib/components/terminal/TerminalApp.svelte`
- `frontend/src/lib/services/agentSession.ts`
- `optimal-engine/**`: the vendored engine replaced wholesale with `Miosa-osa/OptimalEngine` `fa0668e` (see `optimal-engine/UPSTREAM`)
- `scripts/dev-local.sh`
- `scripts/smoke-packaged-primitives.sh`

## Files FounderOS added in upstream areas

- `ARCHITECTURE.md`
- `BLOCKERS.md`
- `BUILD-LOG.md`
- `CHECKLIST.md`
- `SETUP.md`
- `SPEC.md`
- `desktop/backend-go/cmd/fos-catalog-gen/main.go`
- `desktop/backend-go/internal/config/desktop_origin_test.go`
- `desktop/backend-go/internal/database/migrations/165_fos_blank_install.sql`
- `desktop/backend-go/internal/database/migrations/166_fos_platform_core.sql`
- `desktop/backend-go/internal/database/migrations/167_fos_platform_activity.sql`
- `desktop/backend-go/internal/database/migrations/168_fos_platform_approvals.sql`
- `desktop/backend-go/internal/database/migrations/169_fos_platform_metering.sql`
- `desktop/backend-go/internal/database/migrations/170_fos_settings_profile.sql`
- `desktop/backend-go/internal/database/migrations/171_fos_settings_access.sql`
- `desktop/backend-go/internal/database/migrations/172_fos_connections_status.sql`
- `desktop/backend-go/internal/database/migrations/173_fos_connections_config.sql`
- `desktop/backend-go/internal/database/migrations/174_fos_compute_computers.sql`
- `desktop/backend-go/internal/database/migrations/175_fos_compute_worker_tokens.sql`
- `desktop/backend-go/internal/database/migrations/176_fos_compute_status_log.sql`
- `desktop/backend-go/internal/database/migrations/177_fos_compute_actions.sql`
- `desktop/backend-go/internal/database/migrations/178_fos_compute_webhook_inbox.sql`
- `desktop/backend-go/internal/database/migrations/180_fos_agents_core.sql`
- `desktop/backend-go/internal/database/migrations/181_fos_agents_threads.sql`
- `desktop/backend-go/internal/database/migrations/182_fos_agents_runs.sql`
- `desktop/backend-go/internal/database/migrations/183_fos_agents_runs_interrupted.sql`
- `desktop/backend-go/internal/database/migrations/184_fos_agents_work.sql`
- `desktop/backend-go/internal/database/migrations/185_fos_studio_core.sql`
- `desktop/backend-go/internal/database/migrations/186_fos_studio_footage.sql`
- `desktop/backend-go/internal/database/migrations/187_fos_studio_edits.sql`
- `desktop/backend-go/internal/database/migrations/188_fos_studio_jobs.sql`
- `desktop/backend-go/internal/database/migrations/189_fos_studio_library.sql`
- `desktop/backend-go/internal/database/migrations/190_fos_studio_rules_assets.sql`
- `desktop/backend-go/internal/database/migrations/191_fos_studio_calendar.sql`
- `desktop/backend-go/internal/database/migrations/192_fos_studio_posting.sql`
- `desktop/backend-go/internal/database/migrations/193_fos_studio_chat.sql`
- `desktop/backend-go/internal/database/migrations/194_fos_studio_upload_open.sql`
- `desktop/backend-go/internal/database/migrations/195_fos_brain_snapshots.sql`
- `desktop/backend-go/internal/database/migrations/196_fos_brain_ingests.sql`
- `desktop/backend-go/internal/database/migrations/197_fos_brain_asks.sql`
- `desktop/backend-go/internal/database/migrations/198_fos_skills_registry.sql`
- `desktop/backend-go/internal/database/migrations/199_fos_skills_links.sql`
- `desktop/backend-go/internal/database/migrations/200_fos_usage_ledger.sql`
- `desktop/backend-go/internal/database/migrations/201_fos_usage_credits_billing.sql`
- `desktop/backend-go/internal/database/migrations/202_fos_home_prefs.sql`
- `desktop/backend-go/internal/database/migrations/206_fos_funnel_settings.sql`
- `desktop/backend-go/internal/database/migrations/207_fos_lead_magnets.sql`
- `desktop/backend-go/internal/database/migrations/208_fos_funnel_daily.sql`
- `desktop/backend-go/internal/database/migrations/209_fos_blueprint.sql`
- `desktop/backend-go/internal/database/migrations/210_fos_studio_clip_sheet_keys.sql`
- `desktop/backend-go/internal/database/migrations/211_fos_x30_upstream_grants.sql`
- `desktop/backend-go/internal/middleware/cors_desktop_test.go`
- `desktop/resources/brand/founderos-app-icon.png`, `founderos-mark.png`, `founderos-mark-dark.png`, `sources.json`: byte copies of Brody's brand assets and their provenance (2.1 W02-01)
- `desktop/resources/dmg-background@2x.png`
- `desktop/resources/icons/ICONS.sha256` (2.1 W02-02)
- `desktop/scripts/check-native.cjs`
- `desktop/scripts/mac-signing.ts`
- `desktop/scripts/package-resources.ts`
- `desktop/src/main/api-url.test.ts`
- `desktop/src/main/api-url.ts`
- `desktop/src/main/app-protocol.test.ts`
- `desktop/src/main/app-protocol.ts`: every response carries the CSP from `web/csp.ts` (2.1 W01-SEC-05c)
- `desktop/src/main/auth/desktop-sign-in.ts`, `.test.ts` (2.1 W01-SEC-05g)
- `desktop/src/main/backend/sidecar.test.ts`
- `desktop/src/main/backend/sidecar.ts`
- `desktop/src/main/engine/policy.ts`
- `desktop/src/main/input-watchdog.ts`, `.test.ts` (2.1 W02-24)
- `desktop/src/main/ipc/open-external.ts`, `registry.ts`, `sender.ts` and their `.test.ts` (2.1 W01-SEC-05a, 05e, 05f)
- `desktop/src/main/permissions.ts`, `.test.ts` (2.1 W01-SEC-05d)
- `desktop/src/main/popup/shortcuts.ts`, `.test.ts` (2.1 W02-23)
- `desktop/src/main/web-target.test.ts`
- `desktop/src/main/web-target.ts`: `webAppOrigin()`, the origin the sender check and the navigation lock trust (2.1 CR17)
- `desktop/src/main/window-chrome.ts`, `window-options.ts`, `window-chrome.test.ts`, `window.test.ts` (2.1 W01-SEC-05b, W02-08)
- `desktop/src/main/worker/ipc.ts`: registered through the sender check (2.1 W01-SEC-05e)
- `desktop/src/main/worker/local.test.ts`
- `desktop/src/main/worker/local.ts`
- `desktop/tests/brand-sources.test.ts`, `icons.test.ts` (2.1 W02-01, W02-02)
- `desktop/tests/brand-strings.test.ts`
- `desktop/tests/electron/README.md`
- `desktop/tests/electron/deeplink-auth.spec.ts`, `helpers.ts`, `permissions.spec.ts`, `shell.spec.ts`, `shell-capture.spec.ts` (2.1 W01-SEC-05d, 05g, W02-06, W02-08, W02-23, W02-24)
- `desktop/tests/electron/fixture/assets/fixture.js`
- `desktop/tests/electron/fixture/index.html`
- `desktop/tests/electron/packaged/fuses.spec.ts`, `test-copy.ts` (2.1 W01-SEC-05h)
- `desktop/tests/electron/packaged/visual.spec.ts` (2.1 W03-23, the packaged visual run), `checkerboard.ts`, `checkerboard.test.ts` (2.1 CR35, which checkerboarded frames CR31 counts)
- `desktop/tests/electron/packaged/packaged.spec.ts`: runs a clone with only the inspect fuse back on (Playwright needs it); no `window.electron` (2.1)
- `desktop/tests/electron/packaged/playwright.config.ts`
- `desktop/tests/electron/playwright.config.ts`
- `desktop/tests/electron/smoke.spec.ts`
- `desktop/tests/electron/worker.spec.ts`
- `desktop/tests/mac-signing.test.ts`
- `desktop/tests/package-resources.test.ts`
- `optimal-engine/**`: the vendored engine replaced wholesale with `Miosa-osa/OptimalEngine` `fa0668e` (see `optimal-engine/UPSTREAM`)
- `scripts/fos/_scan.mjs`
- `scripts/fos/api-bundle.mjs`
- `scripts/fos/catalog-gen.mjs`
- `scripts/fos/contract-check`
- `scripts/fos/dev-verify`
- `scripts/fos/dev.sh`
- `scripts/fos/no-emoji`
- `scripts/fos/no-gbrain`
- `scripts/fos/no-raw-colour`
- `scripts/fos/no-raw-setup-href`
- `scripts/fos/security-scan`

- `desktop/backend-go/cmd/server/listen.go`, `listen_test.go`: the bind address

## Upstream files FounderOS removed

- `desktop/src/main/agents/ipc.ts`: upstream's `agents:*` IPC handlers (`setupAgentHandlers`), no sender check, never registered since W01-SEC-05a (2.1 W01-SEC-15c)
- `desktop/src/main/audio/meeting-recorder.ts`: upstream's `meeting:*` IPC handlers and screen capture (`initializeMeetingRecorder`), no sender check, never registered since W01-SEC-05a (2.1 W01-SEC-15c)
- `desktop/src/main/ipc/database.ts`: upstream's raw `db:*` IPC handlers (`setupDatabaseHandlers`, `db:query` among them), no sender check, never registered since W01-SEC-05a; the three functions main does call (`initializeDatabaseSystem`, `startSync`, `stopSync`) moved to `desktop/src/main/sync/start.ts` (2.1 W01-SEC-15c)
- `desktop/src/renderer/Cloudpngosa.png`
- `desktop/src/renderer/OSAFinalNOBG.mp4`
- `desktop/src/renderer/app-logos/airtable.ico`
- `desktop/src/renderer/app-logos/airtable.webp`
- `desktop/src/renderer/app-logos/asana.ico`
- `desktop/src/renderer/app-logos/beehiiv.png`
- `desktop/src/renderer/app-logos/calendly.ico`
- `desktop/src/renderer/app-logos/canva.ico`
- `desktop/src/renderer/app-logos/capcut.ico`
- `desktop/src/renderer/app-logos/chatgpt.svg`
- `desktop/src/renderer/app-logos/claude.ico`
- `desktop/src/renderer/app-logos/claude.svg`
- `desktop/src/renderer/app-logos/clickup.ico`
- `desktop/src/renderer/app-logos/clickup.svg`
- `desktop/src/renderer/app-logos/descript.png`
- `desktop/src/renderer/app-logos/discord.svg`
- `desktop/src/renderer/app-logos/elevenlabs.ico`
- `desktop/src/renderer/app-logos/fathom.ico`
- `desktop/src/renderer/app-logos/figma.svg`
- `desktop/src/renderer/app-logos/fireflies.ico`
- `desktop/src/renderer/app-logos/github.ico`
- `desktop/src/renderer/app-logos/gmail.ico`
- `desktop/src/renderer/app-logos/gohighlevel.ico`
- `desktop/src/renderer/app-logos/google-calendar.svg`
- `desktop/src/renderer/app-logos/google-drive.ico`
- `desktop/src/renderer/app-logos/google-meet.ico`
- `desktop/src/renderer/app-logos/google.svg`
- `desktop/src/renderer/app-logos/higgsfield.ico`
- `desktop/src/renderer/app-logos/hubspot.ico`
- `desktop/src/renderer/app-logos/linear.ico`
- `desktop/src/renderer/app-logos/mailchimp.ico`
- `desktop/src/renderer/app-logos/make.ico`
- `desktop/src/renderer/app-logos/meta-business.ico`
- `desktop/src/renderer/app-logos/midjourney.png`
- `desktop/src/renderer/app-logos/n8n.ico`
- `desktop/src/renderer/app-logos/netlify.ico`
- `desktop/src/renderer/app-logos/notion.svg`
- `desktop/src/renderer/app-logos/openai.svg`
- `desktop/src/renderer/app-logos/perplexity.svg`
- `desktop/src/renderer/app-logos/render.svg`
- `desktop/src/renderer/app-logos/replit.svg`
- `desktop/src/renderer/app-logos/runway.png`
- `desktop/src/renderer/app-logos/shopify.ico`
- `desktop/src/renderer/app-logos/slack.ico`
- `desktop/src/renderer/app-logos/stripe.ico`
- `desktop/src/renderer/app-logos/supabase.svg`
- `desktop/src/renderer/app-logos/tiktok-ads.svg`
- `desktop/src/renderer/app-logos/trello.ico`
- `desktop/src/renderer/app-logos/typeform.svg`
- `desktop/src/renderer/app-logos/vercel.ico`
- `desktop/src/renderer/app-logos/webflow.ico`
- `desktop/src/renderer/app-logos/zapier.ico`
- `desktop/src/renderer/app-logos/zoom.ico`
- `desktop/src/renderer/apple-touch-icon.png`
- `desktop/src/renderer/favicon-16.png`
- `desktop/src/renderer/favicon-32.png`
- `desktop/src/renderer/icon-192.png`
- `desktop/src/renderer/icon-512.png`
- `desktop/src/renderer/index.html`
- `desktop/src/renderer/instagram-owner-insights-import-template.csv`
- `desktop/src/renderer/logo-large.png`
- `desktop/src/renderer/logo.png`
- `desktop/src/renderer/logos/integrations/MIOSABRANDBackround.png`
- `desktop/src/renderer/logos/integrations/airtable.webp`
- `desktop/src/renderer/logos/integrations/calendar.svg`
- `desktop/src/renderer/logos/integrations/claude.svg`
- `desktop/src/renderer/logos/integrations/fathom.svg`
- `desktop/src/renderer/logos/integrations/fireflies.svg`
- `desktop/src/renderer/logos/integrations/gmail.svg`
- `desktop/src/renderer/logos/integrations/hubspot.svg`
- `desktop/src/renderer/logos/integrations/notion.svg`
- `desktop/src/renderer/logos/integrations/openai.svg`
- `desktop/src/renderer/logos/integrations/slack.svg`
- `desktop/src/renderer/og-image.jpg`
- `desktop/src/renderer/og-image.png`
- `desktop/src/renderer/osa-logo.png`
- `desktop/src/renderer/robots.txt`
- `desktop/src/renderer/sw.js`
- `desktop/vite.renderer.config.ts`
- `optimal-engine/**`: the vendored engine replaced wholesale with `Miosa-osa/OptimalEngine` `fa0668e` (see `optimal-engine/UPSTREAM`)

## What changed in the upstream core (SPEC §4.2)

The five touch points are: `internal/handlers/routes.go` (one line); `cmd/server/bootstrap.go` (the FounderOS block and one line in the job worker loop); FounderOS config read by its own package; `internal/middleware/cors.go` (allowed headers). Other upstream changes are listed above. They include the Electron upgrade and FounderOS branding in `desktop/`, the vendored OptimalEngine update (`optimal-engine/UPSTREAM`), the removal of permission-bypass flags from agent launchers, and dependency bumps from the security pass.

## FounderOS 2.1, W01 security (spec/v2/workstreams/W01-security.md §10)

Each upstream file W01 changes, with the item. FounderOS-added files in upstream areas are marked "added".

- `desktop/backend-go/internal/terminal/websocket.go`: no keystroke logging; the input path is one function, `handleInputMessage` (LOG-01); the Origin rule comes from `internal/founderos/security/origins` instead of a hardcoded list and a localhost 3000 to 5999 range (SEC-07b); the client IP is gin's trusted-proxy `ClientIP`, passed in by the handler, never a raw `X-Forwarded-For` (SEC-02d); the client message names the typo guard (LOG-03)
- `desktop/backend-go/internal/terminal/sanitizer.go`: documented as a typo guard, not a security control (LOG-03); `logBlocked` logs the rule and length, never the input (LOG-01)
- `desktop/backend-go/internal/terminal/manager.go`: `GetSandboxChanges(sessionID, userID)` answers only the session's owner (SEC-07c)
- `desktop/backend-go/internal/terminal/w01_terminal_test.go` (added): LOG-01, LOG-03, SEC-07c tests
- `desktop/src/main/ipc/database.ts`, `agents/ipc.ts`, `audio/meeting-recorder.ts` (deleted, listed under "Upstream files FounderOS removed"); `desktop/src/main/sync/start.ts` (added): the sync start main calls; `ipc/registry.test.ts` fails if any of the three comes back or any file under `main/` calls `ipcMain` directly (SEC-15c)
- `desktop/backend-go/internal/handlers/terminal.go`: no request-header or name logging on connect, masked IP and user id only (LOG-02); `TerminalOriginPolicy` from config (SEC-07b); `changes` passes the user (SEC-07c)
- `desktop/backend-go/internal/handlers/routes_infra.go`: the terminal handler gets the config (SEC-07b)
- `desktop/backend-go/internal/handlers/w01_terminal_test.go` (added): SEC-07b, LOG-02 tests
- `desktop/backend-go/internal/logging/sanitizer.go`: `SetOutput`, so tests can capture what is logged (LOG-01)
- `desktop/backend-go/internal/middleware/rate_limiter.go`, `rate_limiter_test.go`: the limiter keys on gin's `ClientIP` (trusted proxies only, rightmost untrusted hop) instead of the leftmost `X-Forwarded-For` (SEC-02d)
- `desktop/backend-go/go.mod`, `go.sum`: grpc v1.83.2 (SEC-08c)
- `services/content-lab/package.json`, `package-lock.json`, `src/shared/utils/rss-parser.ts`: Nest 12 and Fastify 5 (SEC-08a)
- `desktop/backend-go/cmd/server/bootstrap.go`: the route firewall first, right after `gin.Default()` (SEC-01a); `SetTrustedProxies` from `FOS_TRUSTED_PROXIES` (SEC-02d); the bind check (SEC-02a); migrations, auth tables and the schema check on the migrator login, FounderOS on its own `fos_app` login, upstream's login checked once the logins are split (SEC-03a); the sign-up gate and operator mode installed after `founderos.Boot` (SEC-02b, SEC-07a)
- `desktop/backend-go/cmd/server/main.go`: closes the FounderOS pool on shutdown (SEC-03a)
- `desktop/backend-go/cmd/server/listen.go` (added in 2.1 by `e3be2af`): `checkBind`, `applyTrustedProxies` (SEC-02a, SEC-02d)
- `desktop/backend-go/cmd/server/dbroles.go` (added): the three logins at boot (SEC-03a)
- `desktop/backend-go/cmd/server/firewall_test.go`, `w01_exposure_test.go` (added): SEC-01a, 01b, 02a, 02d, 03a and LOG-02 tests
- `desktop/backend-go/internal/config/config_types.go`, `config_load.go`: `FOS_DATABASE_URL`, `MIGRATE_DATABASE_URL`, `FOS_TRUSTED_PROXIES`, `FOS_BIND_ANY_OK`, `FOS_SIGNUP` (SEC-02, SEC-03a)
- `desktop/backend-go/internal/database/postgres.go`: `ConnectDSN` for the extra logins, logging a migration's `RAISE NOTICE` (SEC-03a)
- `desktop/backend-go/internal/handlers/auth_email.go`: `SignUp` takes an optional `invite` and asks `security.SignupAllowed` before creating anything; refusal is one 403 `cannot_sign_up` body (SEC-02b)
- `desktop/backend-go/internal/handlers/auth_google.go`: a Google sign-in that would create an account asks the same gate (SEC-02b)
- `desktop/backend-go/internal/handlers/routes_infra.go`: `/terminal` registers only where operator mode can exist or the container manager is up, `/filesystem` only where operator mode can exist; both behind `hostShellGate` (SEC-07a)
- `desktop/backend-go/internal/handlers/host_shell.go`, `w01_host_shell_test.go` (added): SEC-07a and the upstream sign-up test (SEC-02b)
- `desktop/backend-go/internal/database/migrations/220_fos_sec_roles.sql` (added): `bos_app`, `fos_app` as a login, role defaults, grants, the member and user policies, the install operator and the three definer functions; it also enables RLS (not forced) on upstream's `workspace_members` and `"user"`, adds the `fos_bind_install_operator` trigger on `"user"`, and redefines `fos_apply_tenancy` to keep `bos_app` off new fos tables (SEC-02b, SEC-03a to 03d)
- `scripts/dev-local.sh`: the local Postgres check creates the database with `MIGRATE_DATABASE_URL` when set (SEC-03a)
- `docker-compose.yml`, `docker-compose.production.yml`: every published port on `127.0.0.1`; no default for any password or key (`${VAR:?set VAR}`); `FOS_BIND_ANY_OK: "1"` for the in-container `0.0.0.0` bind; production also requires `FOS_TRUSTED_PROXIES`, `MIGRATE_DATABASE_URL` and `FOS_DATABASE_URL` (SEC-02a, 02c, 03a)
- `.env.example`, `desktop/backend-go/.env.example`: `MIGRATE_DATABASE_URL`, `FOS_DATABASE_URL`, `FOS_SIGNUP`, `FOS_TRUSTED_PROXIES`, `FOS_BIND_ANY_OK`, `FOS_DESKTOP_PORT`, and where `FOS_OPERATOR_SECRET` comes from (SEC-02, SEC-03a, SEC-07)
- `desktop/backend-go/internal/handlers/auth_google.go`: a desktop sign-in (`redirect=founderos://auth/callback` or the dev relay) must start with `desktop_state` and an S256 `code_challenge`; the callback issues a one-time code bound to them (`security.IssueDesktopCode`) and returns `founderos://auth/callback?code=&state=`, with no browser session; upstream's `businessos://` and relay `?token=` hand-offs are gone; Google's userinfo URL is a var for the test (SEC-05g)
- `desktop/backend-go/internal/handlers/routes_auth.go`: `installDesktopSessionIssuer`, so the exchange makes the same session and cookie a sign-in does (SEC-05g)
- `desktop/backend-go/internal/handlers/w01_desktop_signin_test.go` (added): the start, callback and exchange end to end against a fake Google (SEC-05g)
- `desktop/backend-go/internal/database/migrations/225_fos_auth_challenges.sql` (added): `fos_auth_challenges` (sha256 of the code and state, the S256 challenge, 60 s, single use) and the two definer functions (SEC-05g)

## FounderOS 2.1, W02 shell and W15-04 (P1: spec/v2/workstreams/W02-shell.md §7, W15-hosting.md §8)

Each upstream file P1's shell work changes, with the item. FounderOS-added files in upstream areas are marked "added".

- `desktop/backend-go/cmd/server/routes.go`: with `FOS_WEB_DIR` set, no JSON root is registered and `mountWebBuild` hands every unmatched path to `internal/founderos/webserve` through gin's `NoRoute` (W15-04). The route firewall's allow-list is unchanged: it keys on matched routes, and the web build only ever sees unmatched ones
- `desktop/backend-go/cmd/server/web_build.go`, `web_build_test.go` (added): `mountWebBuild`, and the route-table tests (every web route reaches the build, no API route captures one; without `FOS_WEB_DIR`, `/` stays 404) (W15-04)
- `desktop/backend-go/internal/middleware/rate_limiter.go`: an `ExcludePaths` entry ending in `/` excludes everything under it, and `/assets/` (the web build's hashed files) is excluded, so a cold first load from the Go server doesn't spend the per-IP burst before the page renders (W15-04, D9)
- `desktop/backend-go/internal/middleware/fos_rate_limit_assets_test.go` (added): `/assets/` unlimited, API paths still limited (W15-04)
- `.env.example`, `desktop/backend-go/.env.example`: `FOS_WEB_DIR` (W15-04)
- `desktop/src/main/window.ts`: minimum size 1024 x 700 through `window-options.ts` (W02-16); bounded zoom and the lights following it (W02-17); the creation colour from `window-background.ts` and the `shell:set-window-background` setter (W02-18); D9 loading: the start-up check, the `/connect` fallback, `loadWebApp` for Retry and the local server, and `currentWebOrigin()` for the sender check (W02-19)
- `desktop/src/main/index.ts`: the View menu's Actual Size, Zoom In and Zoom Out call `zoom.ts` instead of the unbounded roles (W02-17); in server mode app:// serves only `/connect` (W02-19); the local server gets the package's web build as `FOS_WEB_DIR` (W02-19); the window opens on `/connect`'s "starting" with the local server and loads the server's page once it answers, or says why it failed (W02-19); diagnostics for zoom, the web target and the creation colour (2.1 tests)
- `desktop/src/main/ipc/index.ts`: the sender check trusts `currentWebOrigin()`; registers `ipc/shell.ts` (W02-18, W02-19)
- `desktop/src/preload/index.ts`: `window.fos.setWindowBackground`, `window.fos.server.retry` (W02-18, W02-19)
- `desktop/src/main/window-options.ts`, `window.test.ts`: 1024 x 700, no `#0a0a0a` (W02-16, W02-18)
- `desktop/src/main/zoom.ts`, `zoom.test.ts`, `window-background.ts`, `window-background.test.ts`, `ipc/shell.ts`, `ipc/shell.test.ts` (added): W02-17, W02-18, W02-19
- `desktop/src/main/web-target.ts`, `web-target.test.ts`: the `server` target (packaged, D9), `checkWebServer`, `connectUrl`, `isConnectPageRequest` (W02-19)
- `desktop/src/main/ipc/registry.ts`, `ipc/sender.test.ts`: the two shell channels; the server-origin case of W01-SEC-05e (W02-19, CR17)
- `desktop/src/main/backend/sidecar.ts`, `sidecar.test.ts`: `sidecarWebEnv` copies the package's web build out of the asar for the local server's `FOS_WEB_DIR` (W02-19)
- `desktop/tests/electron/zoom.spec.ts`, `window-background.spec.ts`, `packaged/{d9,signin,icon}.spec.ts`, `packaged/launch.ts`, `packaged/server.ts` (added); `shell.spec.ts` (minimum size), `packaged/packaged.spec.ts` (D9) changed (W02-16 to W02-22)
- `Makefile`: `fos-app` serves `web/dist` from the Go server; `fos-app-packaged` (W02-21)
- `desktop/scripts/build-frontend.sh`: with `FOS_WEB_DIST` set, the web app builds there (the folder `forge.config.ts` copies from), so packaging never rewrites the `web/dist` a running `make fos-app` serves (W02-22)

## FounderOS 2.1, W13 desktop, IDE and Canopy (spec/v2/workstreams/W13-desktop-canopy.md §8)

Each upstream file W13 changes, with the item. FounderOS-added files in upstream areas are marked "added". `services/canopy/` is a vendored Apache-2.0 component (Miosa-osa/canopy at the commit in `services/canopy/UPSTREAM`, with its own `LICENSE` and `NOTICE.md`; FounderOS's patches are listed in `services/canopy/PATCHES.md`).

- `desktop/backend-go/cmd/server/main.go`: one call, `startDesktop(app.router)`, starts the BusinessOS desktop's listener on `SERVER_HOST:FOS_DESKTOP_PORT` beside the API (off without a build in `FOS_DESKTOP_DIR`), and shuts it down with the server (W13-03)
- `desktop/backend-go/cmd/server/routes.go`: `founderos.RegisterRoot(router, auth, founderos.Current())` last, for `/canopy` and `/canopy/*path` outside `/api/v1`, which also records the finished route table for the desktop's app list (W13-06, W13-28, §3.2)
- `desktop/backend-go/cmd/server/desktop_local.go`, `desktop_hosted.go` (added): the desktop listener in the local build, nothing under `-tags fos_hosted` (W13-03, W13-34)
- `desktop/backend-go/cmd/server/firewall_test.go`: `TestMountedRoutesMatchAllowList` lets `/canopy` and `/canopy/*path` sit outside `/api/v1` and checks the Canopy passthrough and the desktop's boot set are on the list (W13-28, W13-41)
- `desktop/backend-go/cmd/server/w13_test.go` (added): the desktop's app list on the real route table, and the boot set's upstream tenancy case (W13-06, W13-41)
- `desktop/backend-go/internal/database/migrations/270_fos_canopy_instances.sql` (added): `fos_canopy_instances`, one local Canopy per install, and `desktop` and `canopy` in `fos_modules`' check (W13-27)
- `frontend/src/lib/config/runtime.ts`: same-origin API, WebSocket and terminal bases when `VITE_FOS_SAME_ORIGIN=1` (W13-02)
- `frontend/src/lib/auth-client.ts`: in that build, auth calls stay on the page's origin and use `/api/v1/auth/*` (the firewall 404s legacy `/api`) (W13-02)
- `frontend/src/routes/(app)/+layout.ts`: in that build, the session check uses `/api/v1/auth/session` (W13-02)
- `frontend/src/routes/window/+page.svelte`: `?open=` and `?app=` deep links; hides apps `/fos/desktop/apps` marks not shown and skips polling their routes (W13-05, W13-06)
- `frontend/src/lib/components/desktop/Dock.svelte`: hidden apps leave the dock (W13-06)
- `frontend/src/lib/components/desktop/spotlight/spotlightSearch.ts`: hidden apps aren't offered (W13-06)
- `frontend/src/lib/components/terminal/TerminalShell.svelte`: the browser fallback is an Open Compute panel, not `/api/terminal/ws` (W13-07)
- `frontend/src/lib/services/terminal.service.ts`: the FounderOS build never builds a terminal socket URL (W13-07)
- `frontend/src/lib/fos/**`, `frontend/src/**/*.fos.test.ts` (added): the desktop app list and its tests (W13-02, W13-05 to W13-07)
- `desktop/src/main/terminal/pty-manager.ts`: upstream's `terminal:*` handlers removed; only the PTY core stays, exported for `fos:local-pty:*` (W13-10)
- `desktop/src/preload/index.ts`: `window.fos.openDesktop`, `openCanopy`, `local.pty`, `local.fs` (W13-09, W13-18)
- `desktop/src/main/index.ts`: registers the desktop and Canopy windows, the operator header, This Mac's PTY and files, and the Canopy manager; passes `FOS_OPERATOR_SECRET`, `FOS_DESKTOP_DIR` and Canopy's env to the local server (W13-08 to W13-12, W13-33)
- `desktop/src/main/window.ts`: `webviewEmbedders`, so only the desktop window's hardened `<webview>`s attach (W13-08)
- `desktop/vite.preload.config.ts`, `desktop/forge.config.ts`: second preload entry (`desktop.ts`); `resources/canopy` packaged when staged (W13-09, W13-33)
- `desktop/package.json`: `build:dev` builds both preloads; `desktop/scripts/package-resources.ts`: prunes `canopy` per target; `desktop/.gitignore`: `resources/canopy/` (W13-09, W13-33)
- `desktop/src/main/desktop-window.ts`, `desktop-urls.ts`, `terminal/local-pty.ts`, `local-fs/**`, `operator/**`, `canopy/**`, `desktop/src/preload/desktop.ts`, `fos-types.ts`, `desktop/scripts/stage-canopy.sh`, `desktop/tests/electron/{desktop-window,this-mac}.spec.ts`, `w13-stubs.ts` (added): W13-08 to W13-12, W13-18, W13-19, W13-33
- `desktop/tests/brand-strings.test.ts`, `desktop/tests/electron/smoke.spec.ts`: two allowed `MIOSA_API_*` env names with reasons; the new channels and `window.fos` keys (W13-09)
- `Makefile`: `fos-desktop`, `fos-canopy-dev`, `fos-canopy-verify` (W13-01, W13-26)
- `.env.example`: `FOS_DESKTOP_DIR`, `FOS_CANOPY`, `CANOPY_URL`, `CANOPY_SHARED_SECRET`, `FOS_CANOPY_SPA_DIR` (W13 §9)
- `desktop/backend-go/internal/middleware/cors.go`: `If-Match` allowed in and `ETag` exposed, for the Editor's save from a web app on another origin (W13-17)
- `desktop/backend-go/internal/middleware/rate_limiter.go`: `/canopy/_app/` (Canopy's SPA chunks, about 60 on a cold load, still behind Canopy's session and operator gate) isn't counted against the per-IP limit; `fos_rate_limit_canopy_test.go` (added) (W13-29)

## FounderOS 2.1, W14 mobile (spec/v2/workstreams/W14-mobile.md §8)

W14 changes no upstream Go handler, service or middleware: push from FounderOS events goes through upstream's exported `SetWebPushService` on FounderOS's own dispatcher, `scripts/fos/dev.sh` maps `FOS_PWA_PUSH_*` to upstream's `VAPID_*`, and the service worker sets its own tag and opens `/n/<id>`.

- `desktop/backend-go/cmd/server/firewall_test.go`: `TestMountedRoutesMatchAllowList` lists `POST /api/v1/notifications/push/subscribe` and `unsubscribe` as registered only with VAPID keys, as `vapid-public-key` already was (W14-25)
- `desktop/tests/electron/smoke.spec.ts`: `no service worker`: the web app's service worker never registers inside the FounderOS app (W14-16)
- `Makefile`: `fos-push-keys` (W14-23) and `fos-phone-check` (W14-32)
- `.env.example`: `FOS_PWA_PUSH_VAPID_PUBLIC_KEY`, `FOS_PWA_PUSH_VAPID_PRIVATE_KEY`, `FOS_PWA_PUSH_CONTACT` and when to add the `ts.net` origin to `ALLOWED_ORIGINS` (W14 §9)

## FounderOS 2.1, W15 hosting readiness (P8: spec/v2/workstreams/W15-hosting.md §8)

Each upstream file W15's P8 work changes, with the item. FounderOS-added files in upstream areas are marked "added". The one box itself (`deploy/onebox/**`) is new and FounderOS's own; upstream's `desktop/backend-go/Dockerfile`, `docker-compose.yml` and `docker-compose.production.yml` are unchanged.

- `desktop/backend-go/internal/services/notification_dispatcher.go`: the in-app, push and email "sent" log lines name the notification's type, never its title, which carries people's names ("Welcome to BusinessOS, <name>!"); found by `TestOneBoxLoopback/log_scan` (W15-06)
- `desktop/backend-go/internal/services/fos_w15_log_test.go` (added): `TestDispatcherLogsNoNotificationText`, no logger call in the dispatcher is given a notification's title, body or message (W15-06)
- `desktop/backend-go/cmd/server/w15_hosted_test.go` (added): `TestHostedProfileHasNoHostShell`, the real route table built with the one-box env has no terminal or files route (W15-01)
- `desktop/src/main/api-url.ts` (FounderOS-added): `resolveApiUrl` takes the address saved from `/connect` after `FOUNDEROS_API_URL` and before the default; `useStoredServerAddress` hands it in, because the sandboxed preload bundles this file and can't read one (W15-08)
- `desktop/src/main/server-address.ts`, `server-address.test.ts` (added): the address rules (https, or http on a loopback host only; no credentials, query or fragment), `<userData>/server.json` at mode 0600, the order env, file, default, and the main-process test (`/health`, then the web app) (W15-08)
- `desktop/src/main/index.ts`: installs the saved-address reader before `API_URL` is read; the desktop sign-in exchange calls `resolveApiUrl()` so it follows a newly saved address (W15-08)
- `desktop/src/main/web-target.ts`: in a development build, `FOS_WEB_MODE=server` with `FOS_RENDERER_DIR` behaves as the packaged app (D9), for the Electron spec (W15-08)
- `desktop/src/main/window.ts`: `resetWebTarget`, `reopenOnServer` (a new main window on the saved address, then the old one closed), `serverFetch` exported; the closed handler clears only its own window (W15-08)
- `desktop/src/main/ipc/registry.ts`, `ipc/shell.ts`, `ipc/shell.test.ts`, `ipc/index.ts`: `shell:server-get`, `shell:server-set`, `shell:server-test` behind the sender check (W15-08, W01-SEC-05e)
- `desktop/src/preload/index.ts`: `window.fos.server.get`, `set`, `test` beside `retry` (W15-08)
- `desktop/tests/electron/server-address.spec.ts` (added); `smoke.spec.ts` lists the three new channels (W15-08)

## FounderOS 2.1, W01 security, Gate A P7 and P9: platform and tenancy (spec/v2/workstreams/W01-security.md §5.4, §5.5, §10)

Each upstream file this part of W01 changes, with the item. FounderOS-added files in upstream areas are marked "added".

- `desktop/backend-go/internal/handlers/mobile_chat.go`: chat history and send check `conversations.user_id` (sqlc's existing `GetConversation`) first; another user's conversation answers 404 like a missing one (MOB-01, research 06 F-07)
- `desktop/backend-go/internal/handlers/w01_mobile_chat_test.go` (added): `TestMobileChatOwnerOnly` (MOB-01)
- `desktop/backend-go/internal/handlers/workspace.go`, `workspace_invites.go`: member role change, direct add and invite creation ask `CheckRoleGrant` first and answer 403 `role_ceiling` (SEC-04b, F-14)
- `desktop/backend-go/internal/services/workspace_role_ceiling.go`, `internal/handlers/workspace_role_ceiling.go` (added): `CheckRoleGrant`: owner is never granted; the new role and the target's current role must both rank below the caller's; the caller counts as owner only by `workspaces.owner_id`, and a member row naming owner counts as admin (SEC-04b)
- `desktop/backend-go/internal/handlers/w01_role_ceiling_test.go` (added): `TestAdminCannotGrantOwnerOrAbove` (SEC-04b)
- `desktop/backend-go/internal/terminal/pty.go`: split; the host shell start (`startPTY`, the shell, home directory and environment helpers) moves to `pty_host.go` (added, `!fos_hosted`); `pty_hosted.go` (added, `fos_hosted`) answers `ErrNoHostPTY`, so the hosted build has no code that starts a host shell (SEC-07d)
- `desktop/backend-go/internal/terminal/w01_hosted_build_test.go`, `w01_hosted_build_hosted_test.go` (added): `TestHostedBuildExcludesHostPTY`, `TestHostedBuildRefusesHostPTY` (SEC-07d)
- `desktop/backend-go/internal/handlers/filesystem.go`, `filesystem_delete.go`, `filesystem_directory.go`, `filesystem_files.go`: `//go:build !fos_hosted`, so the hosted build has no host files handlers (SEC-07d)
- `desktop/backend-go/internal/handlers/filesystem_security.go`: `!fos_hosted` (SEC-07d); `validatePathSafety` resolves symlinks (the deepest existing ancestor for a path that doesn't exist yet) and checks the real path against the real base; both checks and `validateContainerPath` compare with a trailing separator (SEC-07f, F-30)
- `desktop/backend-go/internal/handlers/routes_infra.go`: the `/filesystem` block moves to `registerHostFilesRoutes` in `routes_host_files.go` (added, `!fos_hosted`); `routes_host_files_hosted.go` (added) mounts nothing (SEC-07d)
- `desktop/backend-go/internal/handlers/w01_host_shell_test.go`: skips the operator-mode case in the hosted build, which has no host shell to reach (SEC-07d)
- `desktop/backend-go/internal/handlers/w01_filesystem_paths_test.go` (added): `TestFilesystemRefusesSymlinkEscape`, `TestContainerPathNeedsSeparator` (SEC-07f)
- `desktop/backend-go/internal/container/container.go`: the terminal and files containers' host configs come from `network.go` (added): network mode `none` by default, `bridge` only with `FOS_CONTAINER_NETWORK=bridge`, never `host.docker.internal` mapped to the host gateway, no host or shared namespace (SEC-07g, research 04 §2.2)
- `desktop/backend-go/internal/container/manager.go`: reads `FOS_CONTAINER_NETWORK` at start and refuses anything but `none` or `bridge` (SEC-07g)
- `desktop/backend-go/internal/container/w01_network_test.go` (added): `TestWorkspaceContainerHasNoHostGateway` against a fake Docker API (SEC-07g)
- `desktop/backend-go/internal/database/migrations/222_fos_secrets_key_id.sql` (added): `fos_workspace_secrets.key_id` (default `v1`, TOKEN_ENCRYPTION_KEY) and `aad_version` (0 sealed without AAD, 1 bound to `<workspace>/<slug>/<name>`); `platform.Secrets` seals with the AAD and reseals older rows once at boot (SEC-11a)
- `desktop/backend-go/cmd/server/bootstrap.go`: `newRouter()` instead of `gin.Default()`: the same logger and recovery, with media link tokens redacted from the access log (SEC-11c, F-27)
- `desktop/backend-go/cmd/server/access_log.go`, `w01_media_log_test.go` (added): the redacting formatter (gin's default line, path through `platform.RedactLogPath`) and `TestMediaTokenNotLogged` (SEC-11c)
- `desktop/backend-go/cmd/server/w01_hosted_shell_test.go` (added): `TestHostedShellOnlyThroughSandbox`: on the one-box route table, the only shell or file routes past the firewall are M06's exec, exec stream and files on the workspace's own MIOSA machine and reviewed workspace-data file lists; another workspace's machine is 404, a member 403, a stopped machine 409 with no wake, a run is in the activity log; no host terminal, host files or Canopy (SEC-07e)
- `desktop/backend-go/internal/integrations/oauth.go`: the user OAuth state is signed (HMAC-SHA256 under a key derived from `SECRET_KEY`, a random per-process key without one) and accepted for 15 minutes; `ExtractUserIDFromState` and `ExtractRedirectFromState` read only a state that verifies. Before, it was plain JSON, so a state naming another user attached the caller's provider tokens to that user on all eight M10 callbacks (SEC-04a; found by the upstream tenancy suite)
- `desktop/backend-go/internal/handlers/notifications.go`: marking another user's (or a missing) notification read answers 404, not a 500 naming the database error (SEC-04a)
- `desktop/backend-go/cmd/server/w01_upstream_tenancy_test.go` (added): `TestUpstreamTenancyCoversAllowList`, `TestUpstreamTenancySuiteCatchesMissingCase`: one case per allow-listed upstream route, called as workspace B with A's ids; W13-41's boot set is folded in (SEC-04a)

## FounderOS 2.1, W01 security, Gate A P9: accounts and agents (spec/v2/workstreams/W01-security.md §5.5, §10)

Each upstream file this part of W01 changes, with the item. FounderOS-added files in upstream areas are marked "added".

- `desktop/backend-go/internal/middleware/auth.go`: `HashToken` and `HashTokens` (`sha256:<hex>`); `AuthMiddleware` and `OptionalAuthMiddleware` look sessions up by the hash of the cookie's token (SEC-06c, F-15)
- `desktop/backend-go/internal/middleware/redis_auth.go`: the cached middlewares' database lookups use the hash too (SEC-06c)
- `desktop/backend-go/internal/middleware/auth_limiter.go`, `auth_limiter_test.go` (added): the auth limiter (per account and address, per address, per account, install-wide; Redis when `REDIS_URL` is set, per process otherwise; waits that grow and always end, with `Retry-After`) and `TestAuthLimiterSharedAcrossInstances`, `TestNoHardLockoutByEmail` (SEC-06a)
- `desktop/backend-go/internal/handlers/auth_email.go`: upstream's 5-failure email lockout is replaced by the auth limiter; an unknown email costs the same bcrypt work as a wrong password; with a verified MFA factor `SignIn` answers `{mfa_required, challenge}` and sets no session (`security.BeforeSession`); sign-ins and failures are security events; `SignUp` hashes the password first and answers an existing email with the same 403 `cannot_sign_up` as a refused invite, never 409; sessions are stored hashed (SEC-06a, 06b, 06c, 06f, 16a)
- `desktop/backend-go/internal/handlers/auth_google.go`: sessions stored and deleted by hash; the browser login callback asks `security.BeforeSession` and, with a factor, redirects to the app's `/login?challenge=` with no session; a Google sign-in is a security event (SEC-06b, 06c, 16a)
- `desktop/backend-go/internal/handlers/auth_password_reset.go`: reset tokens stored and looked up by hash; the link is built only from `APP_URL` (absolute, no query, https in production), and without it every request is the same 503 before any lookup; the mailer is a var for the test; a completed reset is a security event (SEC-06c, 06d, 16a)
- `desktop/backend-go/internal/handlers/routes_auth.go`: installs the auth limiter (`AuthLimiterFromEnv`), shares it with FounderOS's MFA routes, and installs the session issuer and the re-auth password checker through `InstallFounderOSAuthHooks` (SEC-06a, 06b, 06e)
- `desktop/backend-go/internal/handlers/fos_auth_hooks.go` (added): `InstallFounderOSAuthHooks`; `UseFakeGoogle` and `SignUpHashCount` for the security suite (SEC-06b, 06e, 06f)
- `desktop/backend-go/internal/handlers/w01_token_hash_test.go` (added): `TestSessionTokenStoredHashed`, `TestResetRefusesWithoutAppURL` (SEC-06c, 06d)
- `desktop/backend-go/internal/database/migrations/221_fos_security_events.sql` (added): `fos_security_events` (workspace rows under the workspace policy, install rows only through `fos_record_install_event`, append-only for every role) (SEC-16a, 16b)
- `desktop/backend-go/internal/database/migrations/224_fos_auth_token_hashes.sql` (added): converts upstream's `session.token` and `verification.value` rows to `sha256:<hex>`; `fos_my_session_for_tokens` compares hashes (SEC-06c)
- `desktop/backend-go/internal/database/migrations/226_fos_auth_factors.sql` (added): `fos_auth_factors`, `fos_auth_recovery_codes`, `fos_auth_reauth`, the MFA challenge attempts on `fos_auth_challenges`, and their definer functions (SEC-06b, 06e)
- `desktop/src/main/auth/desktop-sign-in.ts`, `desktop-sign-in.test.ts` (FounderOS-added, 2.1 SEC-05g): the exchange's 200 `{mfa_required, challenge}` is passed on (a malformed challenge never is) (SEC-06b)
- `desktop/src/main/index.ts`: after an exchange that answers a challenge, the window opens the web sign-in page's code step (`/login?challenge=`) instead of Home (SEC-06b)
- `SECURITY.md` (root): rewritten for FounderOS: supported versions, how to report (no published address yet, D33), what is in place with the test that proves each, honest limits; upstream's Cloud Run text and its claim that session tokens were stored hashed are gone (SEC-13)

## FounderOS 2.1, W01 security, 2026-11-25: cookies (BLOCKERS "Finding (low, W01): upstream's CSRF token cookie", "W01-SEC-15a note")

Each upstream file this part of W01 changes, with the item. FounderOS-added files in upstream areas are marked "added".

- `desktop/backend-go/internal/middleware/csrf.go`: `CSRFTokenEndpoint` (`GET /api/v1/auth/csrf`) sets `csrf_token` Secure exactly when `ENVIRONMENT=production`, the session cookie's signal, instead of when `gin.Mode()` is release; a production server without `GIN_MODE=release` set it without Secure (found by `TestOneBoxLoopback/cookies_secure`)
- `desktop/backend-go/internal/middleware/w01_csrf_secure_test.go` (added): `TestCSRFTokenCookieSecureFollowsEnvironment` (production in debug, test and release mode; development and unset in release and debug mode)
- `desktop/backend-go/internal/handlers/auth_cookie.go`: the session cookie is `SameSite=Lax` in production too (was `None`, for the pre-D9 `app://` renderer); under D9 every client that sends it is same-site with the API (W01-SEC-15a)
- `desktop/backend-go/internal/handlers/auth_cookie_test.go`: `TestSessionCookieSameSiteLaxInEveryEnvironment` (renamed from `TestSessionCookieSameSiteSupportsPackagedDesktop`); `TestSetSessionCookieIssuesSignedProductionCookie` expects Lax (W01-SEC-15a)
- `desktop/backend-go/cmd/server/routes.go`: `buildCSRFConfig` no longer sets `SameSite=None` in production; it keeps the default Secure, Strict cookie, the attributes the token route sets (W01-SEC-15a)
- `desktop/backend-go/cmd/server/routes_security_test.go`: `TestProductionCSRFCookieIsSecureAndStrict` (renamed from `TestProductionCSRFCookieSupportsPackagedDesktop`) (W01-SEC-15a)
