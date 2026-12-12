# W15 Hosting readiness

Version 1, 2026-11-23. Release FounderOS 2.1, phase P8, except W15-04, which is needed in P1 (§10). Migrations 280 to 284 (none used). New Go packages `internal/founderos/webserve` and `internal/founderos/hosting`. Nothing is deployed: going live waits on Brody (master §10, §11 D14).

Paths are relative to the repo root. `bgo/` is short for `desktop/backend-go/`.

---

## 1. Purpose and done

Today FounderOS runs only on Brody's Mac. A phone can't reach `127.0.0.1`, a second user can't reach it at all, and the code has eight gaps that make a hosted server unsafe or unworkable (research 04 §5.2). W15 closes those gaps (W01 builds the security ones; W15 proves them in the hosted configuration), writes a one-box deploy recipe, and tests the recipe on loopback, so going live becomes a decision and a DNS record, not a project.

**Brody's intent, in his words as the notes record them** (`spec/NEXT-SPEC-NOTES.md`):
- §16: "A phone can't reach a server on Brody's Mac (`127.0.0.1`), so mobile needs the hosting decision (SPEC Q1), or a secure tunnel for personal use."
- §13: "They work wherever FounderOS runs, in the dev stack and the packaged app, with the same sign-in."
- §14: "What security looks like at scale, with many workspaces, many users and hosted servers."

**Done when:**
- the eight code changes of research 04 §5.2 each have a passing proof in the hosted configuration;
- `deploy/onebox/` holds a recipe that the lint passes and that the loopback smoke runs end to end: TLS proxy, Go serving the web build, OptimalEngine, Postgres with pgvector, an S3 bucket, Content Lab as an optional profile;
- `docs/founderos/HOSTING.md` tells Brody exactly what to do on the day he decides;
- nothing is deployed, no domain is bought, nothing is pushed.

## 2. Sources

| Fact | Where (read 2026-11-23) |
|---|---|
| The one-box shape, the hosted config, the eight code changes, the minimum setup | `research/v2/04-desktop-mobile-hosting.md` §5.1 to §5.3 |
| Go serving `web/dist` makes the packaged app same-site with the API | research 04 §1.4, §3.3; master D9 |
| Production ignores `.env`; `Validate()` requires `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, `REDIS_KEY_HMAC_SECRET`, `INTERNAL_API_SECRET`, `WEBHOOK_SIGNING_SECRET`, explicit `ALLOWED_ORIGINS` without `*`, and a `DATABASE_URL` without "localhost" or placeholders | `bgo/internal/config/config_load.go:199-221`; `config_helpers.go:60-130` |
| Bind default `127.0.0.1` through `SERVER_HOST`; compose files set `0.0.0.0` inside their containers | commit `e3be2af` |
| Upstream API image: `golang:1.26.4-alpine` builder, `alpine:3.19` runtime, non-root, `SERVER_PORT=8080`, `/health` check, no `SERVER_HOST`, binary only (no web build) | `bgo/Dockerfile:8-63` |
| `go.mod` asks for `toolchain go1.26.11` for the reachable stdlib fixes | `bgo/go.mod:3-7` |
| Migrations are embedded in the binary and run at boot | `bgo/internal/database/migrate.go:5-21`; `bgo/cmd/server/bootstrap.go:162-170` |
| OptimalEngine image: non-root, port 4200, health check needs the API key, `CMD /app/bin/optimal start` | `optimal-engine/deploy/Dockerfile.engine:182-268` |
| OptimalEngine store: SQLite by default, `OPTIMAL_STORE=postgres` exists | `optimal-engine/config/runtime.exs:64-72` (research 04 §3.1) |
| Content Lab image: Node 20, non-root, port 3001, health `/api/v1/health` | `services/content-lab/Dockerfile:11-59` |
| Content Lab needs a CINTEL schema dump to run live | `BLOCKERS.md` (M03 service run) |
| S3 storage settings `FOS_STORAGE=s3`, `FOS_S3_ENDPOINT`, `_BUCKET`, `_KEY`, `_SECRET`; tested against gofakes3 | `bgo/internal/founderos/platform/config.go:24-27, 88-91`; `bgo/internal/founderos/storage/s3_test.go:31` |
| Media served only through the signed route | `bgo/internal/founderos/storage/routes.go:30-37` |
| Profile logo upload (a real write to storage through a session route) | `bgo/internal/founderos/settings/routes.go:31`; `settings/handlers.go:81` |
| OptimalEngine connection test route | `bgo/internal/founderos/connections/routes.go:42` |
| API responses get `COEP: require-corp`, `Cache-Control: no-store`, HSTS in production, and an API CSP | `bgo/internal/middleware/security_headers.go:30-67` |
| `web/index.html` has one inline script, `fos-appearance-init` | `web/index.html:17` |
| The Compute viewer is an iframe on a MIOSA URL | `web/src/modules/compute/detail.tsx:151` |
| The root handler `GET /` and `router.Static("/uploads")` | `bgo/cmd/server/routes.go:88-105` |
| Electron reads the API only from `FOUNDEROS_API_URL`, default `http://127.0.0.1:8801` | `desktop/src/main/api-url.ts:1-28` |
| The packaged app carries a copy of `web/dist` served over `app://` | `desktop/src/main/web-target.ts:1-30` |
| On this Mac: caddy, postgres (18, with pgvector), openssl and gitleaks are installed; Docker, age and minio are not | `which`, `scripts/dev-local.sh:361`, 2026-11-23 |

## 3. What W15 owns

**May change:**
- new: `deploy/onebox/**`, `bgo/internal/founderos/webserve/**`, `bgo/internal/founderos/hosting/**`, `scripts/fos/onebox-lint*`, `scripts/fos/onebox-preflight*`, `docs/founderos/HOSTING.md`, `desktop/src/main/server-address.ts` and its test, `web/src/app/routes/connect.tsx`, `web/tests/e2e/go-served.spec.ts`, `desktop/tests/electron/server-address.spec.ts`;
- `bgo/internal/founderos/founderos.go` (one call to `hosting.CheckProduction` in `Boot`);
- `bgo/cmd/server/routes.go` (upstream: `/` and `NoRoute` hand off to `webserve` when `FOS_WEB_DIR` is set);
- `desktop/src/main/api-url.ts` (FounderOS-added: the stored address after the env).

**Shared (coordinate in the same phase):**
- `bgo/internal/founderos/firewall/extras.go` with W01: W15 adds `GET /` and `HEAD /` with the reason "the web build (W15-04)".
- `desktop/src/preload/index.ts` with W01 (which deletes `window.electron`) and W02: W15 adds `window.fos.server.{get, set, test}` behind W01's sender check.
- `desktop/src/main/web-target.ts` with W02, which owns loading the page from the server (D9). W15's `/connect` page is the same page W02 shows when the server can't be reached.
- `webserve` with W13, which serves the desktop build (`FOS_DESKTOP_DIR`, master §3.1) through the same package.

**Must not touch:** upstream's `bgo/Dockerfile`, `docker-compose.yml` and `docker-compose.production.yml` beyond W01's changes (the one box has its own files); upstream's cookie code (master D9); any real host, domain, DNS or cloud account.

## 4. Items

The first eight are research 04 §5.2's code changes, in its order. Where W01 builds the change, W15's item is the proof in the hosted configuration and the setting that turns it on, so nothing is built twice.

| ID | Item | Proof | Phase | Needs |
|---|---|---|---|---|
| W15-00 | **MIOSA hosting (D14, settled 2026-11-23):** find, from MIOSA's docs and API, how an app is served on the static MIOSA domain in Brody's plan: deploy unit, TLS, the domain, env and secrets, Postgres and storage, the viewer origins that make live desktops embed. Then adapt the one-box recipe into a MIOSA recipe. The domain and `FOS_MIOSA_API_KEY` are logged in `BLOCKERS.md` until Brody provides them | `docs/founderos/HOSTING-MIOSA.md` with each step cited; a dry run against MIOSA's API with the fake (no spend); the live checks from 2.0 §13.1 (viewer origin, embed) recorded once the key exists | P8 | MIOSA key, domain |
| W15-01 | **Host PTY and host files fail closed** (§5.2 #1). W01 builds the code; the one-box API image is built with `-tags fos_hosted` | `go test ./internal/founderos/hosting -run TestHostedProfileHasNoHostShell`: the router built with the one-box env answers 404 on `/api/v1/terminal/ws` and `/api/v1/filesystem/list`; the lint rule `api-build-tag` passes | P8 | W01-SEC-07a, 07d |
| W15-02 | **WebSocket origins from `ALLOWED_ORIGINS`** (#2). W01 builds it for the upstream terminal and the compute exec stream; the env template sets `ALLOWED_ORIGINS` to the public origin only (plus `app://localhost` while old packaged builds exist) | `TestOneBoxLoopback/exec_stream_foreign_origin_refused`: a WebSocket upgrade with `Origin: https://evil.example` through the proxy is refused before the upgrade | P8 | W01-SEC-07b |
| W15-03 | **Trusted-proxy client IP** (#3). W01 builds it; the one box sets `FOS_TRUSTED_PROXIES` to the proxy's network | `TestOneBoxLoopback/spoofed_xff_ignored`: 30 requests in a second through the proxy, each with a different `X-Forwarded-For`, still hit the per-IP limit (429), so the spoofed header didn't change the key | P8 | W01-SEC-02d |
| W15-04 | **Go serves `web/dist` with its own headers** (#4). `webserve` reads `FOS_WEB_DIR`; `/` and `NoRoute` (GET and HEAD only, never under `/api/`) serve files or `index.html` for app routes. `index.html` gets W01-SEC-05c's CSP, with the `fos-appearance-init` hash computed from the file at startup, plus `frame-ancestors 'none'` and `Cache-Control: no-cache`. Hashed `/assets/*` get `Cache-Control: public, max-age=31536000, immutable`. The handler overrides the API middleware's `Cache-Control: no-store` and `COEP: require-corp`: the first would disable asset caching, the second would block the MIOSA viewer iframe (`compute/detail.tsx:151`). Traversal and dotfiles are refused | `go test ./internal/founderos/webserve -run 'TestIndexHasCSPWithInlineHash\|TestAssetsCachedImmutable\|TestAppRouteFallsBackToIndex\|TestAPIPathNeverFallsBack\|TestNoTraversalOrDotfiles\|TestHeaderOverrides'`; `web/tests/e2e/go-served.spec.ts`: every route in the route tree renders from the Go-served build with no `securitypolicyviolation` and no console error | **P1** (§10) | |
| W15-05 | **Sign-up gate** (#5). W01 builds it; the env template sets `FOS_SIGNUP=invite` | `TestOneBoxLoopback/second_signup_needs_invite`: the first account signs up; a second without an invite gets 403; with an invite it succeeds | P8 | W01-SEC-02b |
| W15-06 | **Mobile IDOR and logging leaks** (#6). W01 builds them; the hosted proof is that the mobile routes are unreachable and the logs are clean | `TestOneBoxLoopback/mobile_routes_404` and `TestOneBoxLoopback/log_scan`: after the run, the API's and the proxy's logs contain no cookie value, session token, password, marker typed into a form, or `/media/` capability (the API half of the last joins when W01-SEC-11c lands) | P8 | W01-SEC-01a, LOG-01, LOG-02 |
| W15-07 | **Bind address** (#7). Done in `e3be2af`. On the one box, the API binds `0.0.0.0` only inside its private network, which W01-SEC-02a allows because the env is production with an `https` `BASE_URL` and trusted proxies. Only the proxy publishes host ports | `scripts/fos/onebox-lint` rules `only-proxy-publishes` and `api-hosted-bind`; `TestNonLoopbackBindRefused` has a one-box case (W01) | P8 | W01-SEC-02a |
| W15-08 | **First-run server address in Electron** (#8). An app opened from Finder gets no env (`PACKAGING.md`), so `FOUNDEROS_API_URL` alone can't point it at a hosted server. Order: env, then `<userData>/server.json` (mode 0600), then the default. With nothing reachable, the app opens `app://localhost/connect`, a kit-built web route, which calls `window.fos.server.{get,set,test}`. `test` fetches `<url>/health` from the main process; `set` refuses non-`http(s)` and refuses `http` for a non-loopback host | `desktop/src/main/server-address.test.ts` (order, mode 0600, scheme and loopback rules); `desktop/tests/electron/server-address.spec.ts` (no env and no file shows `/connect`; saving a test server's loopback URL loads it; `http://example.com` is refused; the env wins over the file) | P8 | W02 (D9 loading), W01-SEC-05e |
| W15-09 | **`deploy/onebox/compose.yml`.** Services: `proxy` (Caddy, the only published ports, 80 and 443), `api` (W15-11 image, `env_file` outside the repo), `oe` (W15-13), `postgres` (W15-12), and two profiles that are off by default: `contentlab` (W15-15) and `redis` (shared limits and session cache, W01-SEC-06a; research 04 §5.1 says Redis isn't needed at one instance). Networks: `edge` (proxy, api), `app` (api, oe, contentlab; egress allowed), `data` (api, postgres, redis; `internal: true`, no egress). Volumes: `pg-data`, `oe-data`, `proxy-data`. Every service has a health check; `api` waits for healthy `postgres` and `oe` | `node --test scripts/fos/onebox-lint.test.mjs`: the recipe passes every rule (only the proxy publishes; images pinned by digest; no `:-` default for any secret; postgres and redis only on `data`; oe has no ports; api env has `ENVIRONMENT=production`; profiles off by default; health checks present), and each rule fails its own fixture in `scripts/fos/testdata/onebox-lint/` | P8 | |
| W15-10 | **`deploy/onebox/Caddyfile`.** One site, `{$FOS_DOMAIN}`, with `tls {$FOS_TLS}` (`internal` for the loopback tests, an ACME email when live), `reverse_proxy api:8080`, JSON access logs with a filter that replaces the `/media/<token>` path segment. Go sets HSTS in production (`security_headers.go:38-40`), so Caddy doesn't add a second one. Caddy redacts `Cookie` and `Authorization` in logs by default; the smoke's log scan checks that rather than trusting it | `caddy validate --adapter caddyfile --config deploy/onebox/Caddyfile` run by the lint with test env values; `TestOneBoxLoopback/single_hsts_header` and `log_scan` | P8 | |
| W15-11 | **`deploy/onebox/Dockerfile.api`.** A Node stage builds `web/dist` (`npm ci`, `npm run build`); a Go stage on `golang:1.26.11-alpine` or later builds `CGO_ENABLED=0 go build -tags fos_hosted ./cmd/server` (upstream's image pins 1.26.4, below the `go.mod` toolchain, so a `GOTOOLCHAIN=local` build would miss the stdlib fixes); the runtime is non-root with `/app/server`, `/app/web`, `FOS_WEB_DIR=/app/web`, `SERVER_PORT=8080` and a `/health` check. No `.env` is copied. Upstream's `bgo/Dockerfile` is left alone | lint rules `go-builder-matches-toolchain` (reads `go.mod`), `api-build-tag`, `non-root`, `no-env-copied`; the image build itself runs in W15-21 | P8 | |
| W15-12 | **Postgres 16 with pgvector.** `pgvector/pgvector:pg16` pinned by digest; `deploy/onebox/postgres/init/01-extensions.sql` creates `vector`, `pg_trgm`, `pgcrypto`; `02-roles.sh` creates the migrator, `bos_app` and `fos_app` logins of W01-SEC-03a with passwords from the env file; SCRAM only; no published port; nightly dump (W15-17) | `TestOneBoxLoopback/extensions_present`; W01's `TestRoleCatalog` run against the smoke database | P8 | W01-SEC-03a |
| W15-13 | **OptimalEngine.** `optimal-engine/deploy/Dockerfile.engine` unchanged; SQLite store on `oe-data`; `OPTIMAL_BOOTSTRAP_KEY` from the env file; auth required; no published port; only the API calls it (master 2.0 §4.1) | `TestOneBoxLoopback/oe_refuses_anonymous` (a call without a key is refused); `TestOneBoxLoopback/oe_through_api` (`POST /api/v1/fos/connections/optimalengine/test` as an admin returns `ok: true`) | P8 | |
| W15-14 | **Media on S3.** `FOS_STORAGE=s3` and the four `FOS_S3_*` settings, any S3-compatible bucket (R2, S3, B2) | `TestOneBoxLoopback/media_via_signed_route`: with gofakes3 on loopback as the bucket, a profile logo upload (`settings/routes.go:31`) lands in the bucket, reads back through `/api/v1/fos/media/:token`, and no response body contains the bucket endpoint | P8 | |
| W15-15 | **Content Lab, optional.** Profile `contentlab`: `services/content-lab/Dockerfile`, a separate `fos_cintel` database on the same Postgres with its own NOBYPASSRLS `fos_internal` login (research 06 §1.7), `CINTEL_INTERNAL_KEY` from the env file, on `app` and `data`, no published port | lint rule `contentlab-profile-off-by-default`; a live run of the profile | P8 | CINTEL schema dump (`BLOCKERS.md`, M03) for the live run |
| W15-16 | **Env template and preflight.** `deploy/onebox/onebox.env.example` lists names only. `scripts/fos/onebox-preflight <file>` refuses: mode wider than 0600; any `Validate()` key missing or short; placeholder or `CHANGE_ME` values; `BASE_URL`, `APP_URL`, `FOUNDEROS_API_URL` or `FOS_WORKER_PUBLIC_URL` not `https`; `ALLOWED_ORIGINS` not exactly the public origin (plus `app://localhost`); `FOS_SIGNUP` not `invite`; `FOS_FAKES` set; upstream `MIOSA_API_KEY` set; `CONTAINER_MANAGER_ENABLED` true; any of the three DSNs missing | `node --test scripts/fos/onebox-preflight.test.mjs` (a good fixture passes; one bad fixture per rule fails) | P8 | |
| W15-17 | **Backups.** `deploy/onebox/backup/backup.sh`, run nightly by a host timer: `pg_dump -Fc` of the main database (and `fos_cintel` when on), encrypted with `age` to a recipient whose private key stays off the box, uploaded under `backups/` in the bucket with a lifecycle rule; `restore.sh` reverses it. The OptimalEngine volume relies on the provider's nightly volume snapshot (Q-W15-3). Point-in-time restore is Gate B (W01-SEC-20) | `go test -tags onebox ./internal/founderos/hosting -run TestOneBoxBackupRestore`: back up the smoke database, restore into a fresh one, and match the migration version and every `fos_` table's row count | P8 | `age` installed (Q-W01-4) |
| W15-18 | **Production boot checks.** `hosting.CheckProduction`, called from `founderos.Boot` when `ENVIRONMENT=production`, refuses to start on: `FOS_FAKES` set; `http` `BASE_URL` or `APP_URL`; `CONTAINER_MANAGER_ENABLED=true` in a `fos_hosted` build; `OPTIMAL_ENGINE_URL` set without `OPTIMAL_BOOTSTRAP_KEY`; `FOS_STORAGE=local` with the default `FOS_STORAGE_DIR` under the repo root (`platform/config.go:129-130`), which in a container is the image's own filesystem. Upstream `MIOSA_API_KEY` set gives a warning (its routes are behind the firewall) | `go test ./internal/founderos/hosting -run TestProductionBootChecks` (one case per rule) | P8 | |
| W15-19 | **`docs/founderos/HOSTING.md`.** The day-one runbook: a VM of about 2 vCPU and 4 GB (research 04 §5.3), DNS, a host firewall with only 80 and 443 open, generating the env file and the age key, `docker compose up`, the first owner's sign-up and invites, pointing the packaged app (W15-08) and the phone (W14) at `https://app.<domain>`, Studio workers' `FOUNDEROS_API_URL` and `FOS_WORKER_PUBLIC_URL`, backups and a restore test, and what Gate A still needs before a customer | lint rule `docs-env-real`: every variable the doc names is read by code, compose or the preflight; every file it names exists | P8 | |
| W15-20 | **Loopback smoke, process mode.** The recipe's topology as local processes, because Docker isn't installed: Caddy with the one-box Caddyfile (`FOS_DOMAIN=127.0.0.1`, `FOS_TLS=internal`) on a free loopback port; the server built with `-tags fos_hosted` in production mode, serving `web/dist`; a test database from `FOS_TEST_DB_PREFIX` on the local Postgres with the W01 roles; an OptimalEngine started the way `scripts/fos/dev.sh` starts it, on a free port with its own data directory and key; gofakes3 in the test as the bucket. Probes go over HTTPS with Caddy's local CA. It skips, and says why, when caddy or Postgres is missing | `go test -tags onebox ./internal/founderos/hosting -run TestOneBoxLoopback`, with the subtests named in W15-02 to W15-14 plus `health_through_proxy`, `web_index_has_csp`, `sse_through_proxy` (`/api/v1/notifications/stream` answers `text/event-stream` through the proxy and delivers the server's next frame without buffering; the builder pins the frame timing from the handler), `firewall_probe_404` (W01-SEC-01b's list through the proxy), `cookies_secure` | P8 | W01 P0 items |
| W15-21 | **Container smoke.** `deploy/onebox/smoke.sh` runs `docker compose -f compose.yml -f compose.loopback.yml up` (the override binds the proxy to `127.0.0.1` and uses `tls internal`) and points the same probes at it. This is also the only run on Postgres 16, since the local cluster is 18 | `deploy/onebox/smoke.sh` exits 0; result row in `BUILD-LOG.md` | P8 | Docker (`BLOCKERS.md`) |

**Counts:** 21 items, all P8 except W15-04 (P1). Two are blocked today: W15-15's live run (CINTEL schema dump) and W15-21 (Docker). W15-17 waits on installing `age`.

**Excluded on purpose:** research 04 §5.2's optional `SESSION_COOKIE_SAMESITE` override. D9 keeps upstream's cookie code unchanged, and a same-origin page works with the production cookie as it is. Tailscale Serve for Brody's phone is W14's.

## 5. Data model and migrations

None. W15 adds no table, and 280 to 284 stay free. Everything it stores is configuration (`server.json` on the desktop, the env file on the box) or files (dumps in the bucket).

## 6. Contract changes

None. The web build's paths (`/`, `/assets/*`, app routes) are static files outside the API contract. The firewall's extras list gains `GET /` and `HEAD /` (W01's file). No openapi fragment changes, so `api-bundle --check` and `api:gen` are unaffected.

## 7. Environment

| Variable | Default | Item |
|---|---|---|
| `FOS_WEB_DIR` | unset (no web serving; `make fos-dev` keeps Vite) | W15-04 |
| `FOS_DOMAIN`, `FOS_TLS` | none; read by the Caddyfile only | W15-10 |
| everything in research 04 §5.2's config list | set in the one-box env file, checked by W15-16 | W15-16 |

`FOS_WEB_DIR` is new to master §8, which should list it. The rest are existing variables or the proxy's.

## 8. Upstream files touched (each listed in `docs/founderos/CHANGES.md` in the same commit)

| File | Change | Item |
|---|---|---|
| `bgo/cmd/server/routes.go` | when `FOS_WEB_DIR` is set, `/` and `NoRoute` hand off to `webserve` instead of the JSON root handler | W15-04 |
| `desktop/src/preload/index.ts` | `window.fos.server` | W15-08 |

FounderOS-added files in upstream areas, also listed: `desktop/src/main/api-url.ts`, `desktop/src/main/server-address.ts`.

## 9. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| The loopback smoke runs on Postgres 18, the recipe on 16 | a migration that works on 18 fails on 16 | W15-21 is the 16 run; until Docker exists it's a `BLOCKERS.md` row, and HOSTING.md tells Brody to run `smoke.sh` on the box before the first user |
| The smoke needs a second OptimalEngine | port or data clashes with the dev stack | free port, own data directory, own key; never touches `:4200` or `.run/` |
| CSP hash drifts when `index.html`'s inline script changes | the page breaks only under the Go server | the hash is computed at startup from the served file, and `go-served.spec.ts` fails on any violation |
| `COEP` override weakens isolation on the HTML page | Spectre-style isolation lost for the page | the page needs the MIOSA iframe; API responses keep `require-corp`; revisit with `credentialless` once the viewer origin is known (M06-B17) |
| Image digests go stale | known vulnerabilities in the base images | Gate B SEC-21 (Renovate, scanning); HOSTING.md has an update step |
| Content Lab's 3 critical npm advisories (research 06 §3.1) | the optional profile ships known holes | the profile stays off until W01-SEC-08a is green |

## 10. Notes for the coordinator: where this spec departs from the master

1. **W15-04 is needed in P1, not P8.** D9 (W02, from P0 to P1) loads the packaged app's page from the Go server, and W01-SEC-05c (P0) puts the CSP on that page. Both need Go serving `web/dist`, which master §5 places with W15 in P8. Proposal: W15-04 lands in P1 (it touches no other W15 file), or W02 builds it to this item's spec. Until then, 05c's proof covers the `app://` page only.
2. **Master §3.1's upstream touch points** list W13's desktop build serving but not the web build serving (`cmd/server/routes.go`, W15-04). Add it.
3. **Redis.** Research 04 §5.3 says the one box has no Redis; W01-SEC-06a wants shared limits. The recipe carries Redis as an optional profile; without it the limits are per process, which holds at one instance.
4. **Five of the eight code changes are built by W01** (#1, #2, #3, #5, #6) and one is done (#7). W15 owns #4 and #8 and proves the rest in the hosted configuration, so the master's "the eight code changes" for W15 means "proven", not "built twice".
5. **A test-tool install (`age`) and Docker** are outside what's on this Mac; see Q-W01-4 and `BLOCKERS.md`.

## 11. Open questions

Master §11 items this spec relies on: D14 (when and where to host: nothing is deployed; the recipe is provider-neutral), D10 (Tailscale Serve for the phone now, W14), D15 (nothing pushed).

| # | Question | Default |
|---|---|---|
| Q-W15-1 (D14) | Hosting provider and domain | None chosen. The recipe runs on any VM with Docker; HOSTING.md uses `app.<domain>` |
| Q-W15-2 | Managed Postgres instead of the container? | The container on one box; managed (Neon, Supabase, RDS, Cloud SQL all have pgvector, research 04 §5.1) at the first second instance or first customer |
| Q-W15-3 (new) | A consistent OptimalEngine backup: the engine's own backup command, or a stop-and-copy, or `OPTIMAL_STORE=postgres` so the nightly dump covers it? | Provider volume snapshots for now; research didn't check OE's backup path, so this is unverified |
| Q-W15-4 (new) | Where the `age` private key for backups lives | Off the box, in Brody's password manager; HOSTING.md says so |
| Q-W15-5 (new) | Does Content Lab share the one box's Postgres or keep Supabase? | Same server, separate database and role, once the schema dump exists |
