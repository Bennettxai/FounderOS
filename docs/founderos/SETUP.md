# FounderOS 2.0 setup

How to install, run, configure, test, package and maintain FounderOS 2.0 on a Mac. Written 2026-11-23 (SPEC X34) from the scripts, `BUILD-LOG.md`, `BLOCKERS.md` and the module specs. Commands and defaults were checked against the scripts and code that run them. Where something is planned but not built, this file says so.

Sections: [Prerequisites](#prerequisites) · [First run](#first-run) · [Environment variables](#environment-variables) · [Fakes and live mode](#fakes-and-live-mode) · [Services](#services) · [Tests and gates](#tests-and-gates) · [Desktop app](#desktop-app) · [Component library](#component-library) · [Upstream](#upstream) · [Troubleshooting](#troubleshooting)

## State of the build on 2026-11-23

| | |
|---|---|
| Runs for real | Postgres, Redis, the Go API with every FounderOS route, OptimalEngine (auth on), the web app, dev Electron, an unsigned packaged app, the Content Lab fork on local Postgres (`make fos-lab-dev`), media storage on local disk or any S3-compatible bucket |
| Runs on fakes only | models, MIOSA computers, the Content Lab service's scraping and analysis, Zernio, Apify, Stripe, Studio workers, Google Drive. No live key was present, and live spend was capped at 0 |
| Not set up (no key, no default fake) | Funnel's Attio, GoHighLevel and Trakyo |
| Waiting | see `BLOCKERS.md`: Docker and a schema dump for a live CINTEL, Apple signing credentials, live keys plus live spend, a production backend for packaged sign-in, MIOSA's webhook docs |

`BUILD-REPORT.md` at the repo root says what works live, what runs on fakes, what is blocked and why, and the test totals.

Phase gates P0 to P5 are green and tagged `fos-p0` to `fos-p5`; `BUILD-REPORT.md` has the final gate.

## Prerequisites

Versions on the build Mac (macOS on Apple silicon) during the run, 2026-11-22 and 2026-11-23:

| Tool | Version | What needs it |
|---|---|---|
| Xcode Command Line Tools | 26.3 | native modules, the OptimalEngine NIFs, Electron |
| Go | 1.26.4 on `PATH`. `desktop/backend-go/go.mod`, `workers/studio/go.mod` and `workers/studio/e2e/go.mod` pin `toolchain go1.26.12`, which Go downloads and uses there by itself (`GOTOOLCHAIN=auto`) | the API, the Studio watcher |
| Node | 24.14.0 (npm 11.21.1), through fnm. `.nvmrc` says 22; `desktop/` needs 22 or newer | `web/`, `desktop/`, the Content Lab service |
| PostgreSQL | 18.7 (`postgresql@18`) with pgvector 0.8.7 | the API's database |
| Redis | 8.12.0 | sessions, the event hub |
| Elixir and Erlang/OTP | Elixir 1.20.5 on OTP 29 (erlang 29.1.2); OptimalEngine needs Elixir 1.17 or newer | OptimalEngine |
| CMake | 4.4.5 | OptimalEngine's `rocksdb` dependency compiles with it |
| uv and Python | uv 0.11.7; the Studio adapter's venv is uv's CPython 3.12.13 (it needs 3.11 or newer). The system `python3` (3.15.2 here) runs the dev script's process launcher | the Studio adapter (`workers/studio`) |
| gitleaks | 8.30.1 | the gate's secret scan |
| govulncheck | v1.10.0, installed 2026-11-23 | the security pass |
| semgrep | 1.186.0 (Homebrew, pinned), installed 2026-11-24 | `security-scan semgrep` (W01-SEC-15c) |
| OWASP ZAP | 2.17.0, the cross-platform package in `~/.fos-tools/ZAP_2.17.0`, installed 2026-11-24 | `security-scan zap` (W01-SEC-15a) |
| OpenJDK | 25.0.5.1 (`openjdk@25`, keg-only; already on the Mac) | runs ZAP |
| electronegativity | 1.10.3 (npm, in `~/.fos-tools/electronegativity-1.10.3`), installed 2026-11-24 | `security-scan electron` (W01-SEC-15b) |
| age | v1.3.2 (Homebrew), installed 2026-11-24 | W15-17's backup encryption (P8); nothing in P1 uses it |
| gh | 2.67.0, signed in with read access to `brodyautomates/glassjaw-pipeline` | building the Studio worker bundle |
| Docker and the Supabase CLI | not installed | optional; only CINTEL's local Supabase needs them |

**Why Postgres 18, not 16.** BusinessOS needs 14 or newer, but Homebrew's `pgvector` builds only for 18 and 19 (found 2026-11-22). `postgresql@16` (16.16) is also installed and unused. The dev script defaults `BUSINESSOS_PG_BIN` to `/opt/homebrew/opt/postgresql@18/bin`.

Install:

```sh
brew install go postgresql@18 pgvector redis elixir cmake gitleaks gh
fnm install 24                                        # or any Node 22+
curl -LsSf https://astral.sh/uv/install.sh | sh       # uv
go install golang.org/x/vuln/cmd/govulncheck@latest
gh auth login                                         # only to build the Studio bundle
```

A machine that renders Studio jobs also needs ffmpeg, `whisper-cli` (whisper.cpp), yt-dlp, rclone and a signed-in Claude Code (`fos-worker doctor` names what's missing). On the build Mac: whisper.cpp 1.9.4, yt-dlp 2026.8.19, rclone 1.75.1, Claude Code 2.1.330.

## First run

From a fresh clone (the repo is local only; there is no hosted copy):

```sh
git clone /Users/brodyglanville/projects/FounderOS-2.0 <folder> && cd <folder>
(cd web && npm ci && npx playwright install chromium)    # the gate scripts load js-yaml from web/
(cd optimal-engine && mix deps.get && mix compile)       # see the note below
FOS_HEADLESS=1 make fos-dev                              # or make fos-dev to open Electron too
scripts/fos/dev-verify
```

- **One stack per Mac.** The ports are fixed, so stop any other checkout's stack first (`make fos-stop` there). Otherwise this one reuses that Postgres, and restarts that checkout's engine because it doesn't accept this checkout's key.
- **Compile OptimalEngine first.** `make fos-dev` waits 90 s for the engine to answer, and a first compile of its `rocksdb` dependency is slower than that. If it times out, the engine keeps compiling; run `make fos-dev` again once `.run/optimal-engine.log` shows it's up.
- **Electron.** Run `make fos-dev` once without `FOS_HEADLESS` before the desktop tests: it installs `desktop/` deps (`npm install --ignore-scripts`, then an Electron rebuild of `better-sqlite3`) and downloads the Electron binary.

### Or run the server in containers (`make fos-box`)

`deploy/local/` runs the whole server stack in Docker: the Go API (which serves the web build), OptimalEngine, Postgres 16 with pgvector and Redis. Nothing but Docker and Node goes on the Mac: no Homebrew Postgres, Redis, Go or Elixir. Only the FounderOS app (Electron) runs on the host, so Terminals, the agent harnesses (Claude Code, Codex, on your own sign-in) and the Usage reader keep working.

```sh
make fos-box           # build and start the containers, then open the app
make fos-box-server    # the containers only; open http://127.0.0.1:8801 in a browser
make fos-box-status    # containers and app
make fos-box-logs      # follow the containers' logs
make fos-box-stop      # close the app, stop the containers; data stays in the volumes
```

- **The env file** is `.env.box` at the repo root (mode 600, gitignored), made from `deploy/local/box.env.example` on the first start with every key generated. Model keys, `FOS_FAKES` and live spend go there; run `make fos-box` again to apply them.
- **Sign-in is on.** Requests reach the container from Docker's gateway, never from loopback, so the install without sign-in can't apply. The first account you create at `/register` becomes the install operator.
- **The app and the server share the operator secret** through `.run/operator-secret`, rewritten on each start of the api, as with `make fos-dev`.
- **Usage** reads `~/.claude/projects` and `~/.codex/sessions`, mounted read-only.
- **OptimalEngine's embedder** is Ollama on the Mac at `host.docker.internal:11434` when it runs; otherwise search is keyword only.
- **One stack per Mac.** The box publishes `127.0.0.1:8801`, the same port as `make fos-dev`; stop one before starting the other. `FOS_BOX_PORT` in `.env.box` moves it (change the four addresses under it too).
- **Reset** (deletes the box's data): `docker compose --env-file .env.box -f deploy/local/compose.yml down -v`.
- The hosted recipe is `deploy/onebox/` (HOSTING.md); `deploy/local/` is never for a hosted box.

### What `make fos-dev` does

`scripts/fos/dev.sh start`, in order:
1. Creates `.env.fos` (mode 600) with a fresh `OPTIMAL_BOOTSTRAP_KEY` (`oe_<id>_<secret>`) and `CONNECTOR_KEY`, once.
2. Creates `desktop/backend-go/.env` from `desktop/backend-go/.env.example` if it doesn't exist, with a local `DATABASE_URL` and `REDIS_URL` and generated `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY` and `REDIS_KEY_HMAC_SECRET` (mode 600).
3. Syncs ports from `.env.dev` into the backend env (`SERVER_PORT`, `ALLOWED_ORIGINS` gains `http://localhost:5300`, `http://127.0.0.1:5300` and `app://localhost`), points it at the auth-on engine (`OPTIMAL_ENGINE_URL`, `OPTIMAL_AUTH_REQUIRED=true`, `OPTIMAL_BOOTSTRAP_KEY`, `OPTIMAL_ENGINE_API_KEY`), writes `FOS_WEB_PORT`, writes `FOS_FAKES=llm,miosa,cintel,zernio,apify,stripe,worker,drive` only when the line is absent, and clears `MIOSA_API_KEY` if it's set.
4. Starts Postgres (initialises `.run/pgdata` and creates `businessos_dev` the first time) and Redis.
5. Builds the Go server to `.run/backend` when any `.go`, `.sql`, `go.mod` or `go.sum` is newer than the binary. The server runs every migration at boot.
6. Starts OptimalEngine with auth on (it fetches `mix` deps if missing). An engine already on :4200 is reused only if it refuses anonymous calls, accepts this stack's key and runs the bundled version; anything else there is restarted.
7. Starts the backend, restarting it when step 3 changed the env or step 5 rebuilt it.
8. Starts `web/` on Vite (`npm ci` first if `web/node_modules` is missing).
9. Without `FOS_HEADLESS=1` (or `BUSINESSOS_HEADLESS=1`): installs `desktop/` deps if missing, builds the Electron bundles if stale, and launches Electron on the web app.

| Command | Does |
|---|---|
| `make fos-dev` | start (above) |
| `make fos-stop` | stops web, Electron, the backend, OptimalEngine, Redis and Postgres |
| `make fos-status` | each service's port, state and pid, plus `OptimalEngine auth: on`. The `frontend 5273` row is upstream's Svelte app, which `fos-dev` doesn't start |
| `bash scripts/fos/dev.sh restart` | stop, then start. Use it after editing the backend env by hand: `make fos-dev` alone restarts the backend only for a new binary or its own env changes |
| `scripts/fos/dev-verify` | checks `MIOSA_API_KEY` is unset in the shell; Postgres `pg_isready`; Redis `PING`; OE refuses an anonymous `/api/health` and answers with the key; `/healthz` and `/readyz`; `/api/v1/fos/system` answers 401 without a session; web on :5300; the Electron process (skipped with `FOS_HEADLESS=1`). `FOS_VERIFY_LIVE_OE=1` also runs the OE client's live tests. CINTEL is skipped |

Logs: `.run/backend.log`, `optimal-engine.log`, `web.log`, `electron.log`, `pgdev.log`, `redis.log`. Local data: `.run/` (Postgres, Redis, engine) and `.fos-data/storage` (media). Both are gitignored.

### Ports

| Port | Service |
|---|---|
| 25432 | Postgres |
| 26379 | Redis |
| 4200 | OptimalEngine |
| 8801 | Go API |
| 5300 | `web/` (Vite) |
| 3001 | CINTEL (Content Lab service), when it runs; it doesn't yet |
| 5273 | upstream Svelte app (`make dev-local` only) |
| 5399 | Playwright's own Vite server |
| 54421 to 54423 | CINTEL's local Supabase (planned, needs Docker) |
| 4400 | the glass library's dev server (library repo) |

Change ports in `.env.dev`, then `bash scripts/fos/dev.sh restart`.

### Env files

All of these are gitignored. Only the `.env.example` files are tracked.

| File | Made by | Holds | Read by |
|---|---|---|---|
| `.env.dev` | `scripts/dev-local.sh`, first run | ports | both dev scripts (sourced, so it can also carry `OPTIMAL_OLLAMA_URL`) |
| `.env.fos` | `scripts/fos/dev.sh`, first run | `OPTIMAL_BOOTSTRAP_KEY`, `CONNECTOR_KEY` | `dev.sh`, `dev-verify` |
| `desktop/backend-go/.env` | `dev.sh`, first run | **every backend setting and key** | the Go server (from its working folder), which also takes the process env; the shell wins over the file |
| `.env.local` (root) | you, optional | `VITE_*` overrides for `web/` (Vite's `envDir` is the repo root; only `VITE_*` reach the browser) | Vite only. The Go server never reads it |
| `services/content-lab/.env` | by hand from `services/content-lab/.env.example` (`make fos-lab-dev` prints what it needs: the two database URLs from `npm run db:local`, `INTERNAL_API_KEY` of 32+ characters, placeholder `SUPABASE_*` values); `npm --prefix services/content-lab run bootstrap` on the Supabase path | the CINTEL fork's settings | the Content Lab service |
| `~/Library/Application Support/FounderOS/server/.env` | you | the packaged app's local server settings | the packaged app's `founderos-server` |
| `~/Library/Application Support/FounderOS/worker.json` | M06's install script or the app's This Mac bridge (mode 600) | a worker's API URL and machine token | the Studio watcher and adapter |

The FounderOS block of the root `.env.example` lists every name with its default and says real values go in `.env.local`. For backend keys that's wrong: put them in `desktop/backend-go/.env`.

### The first account and workspace

1. Open `http://127.0.0.1:5300`. Use `127.0.0.1`, not `localhost`: the API is on `127.0.0.1:8801`, and a page on `localhost` is another site, so the session cookie isn't sent.
2. **No sign-in on a local install** (the default). The app opens on Home with no sign-in, register or join screen; the desktop app does the same. The first visit makes the install's owner, **Owner** (`owner@localhost`, no password), the way sign-up makes the first account: it becomes the install operator and owns a default workspace. On an install that already has accounts, it's the earliest one (the operator). How it works and what it trusts:
   - The web app reads `GET /api/v1/auth/config` (`sign_in: false`) and posts `POST /api/v1/auth/local`, which sets the same session cookie a sign-in does. Sign out is hidden.
   - Only a request from this machine gets it: the socket's peer is loopback, no proxy headers (`X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`, `Forwarded`), `Host` is `127.0.0.1`, `localhost` or `[::1]` on any port, and an `Origin`, when sent, is in `ALLOWED_ORIGINS` or is the server's own. Anything else (another machine, the phone through Tailscale Serve, a proxy, a DNS rebinding page) signs in as before.
   - Two-step sign-in and fresh sign-in (re-auth) don't apply to this machine's requests, and invites don't apply: there's one person.
   - **Any process on this Mac can get the owner's session.** On a Mac shared between people, and on every hosted install, set `FOS_SIGN_IN=1`. The phone (PHONE.md) also needs it: its requests come through Tailscale Serve, so they sign in, and the local owner has no password.
3. **Accounts instead** (`FOS_SIGN_IN=1` in `desktop/backend-go/.env`, then restart the backend): everything below works as it always has. **Create account** (`/register`, upstream auth): name, email, password, 72 bytes or fewer (bcrypt reads only 72, and Settings refuses a longer new password). The test harnesses that boot their own server (`scripts/fos/test-server.mjs` and what uses it, the ZAP scan, the one-box tests and smoke) and the hosted env templates set it.
4. The app shows **Create your first workspace** if there is none. Name it. You're its owner.
5. An owner with unfinished onboarding goes to `/welcome` once per session. Finish or leave it, and Home (`/`) opens.
6. The top bar shows **Fakes on** while any fake is active.

### Database logins and sign-up (2.1, W01)

- **Three logins.** `make fos-dev` runs `scripts/fos/db-roles` before the backend starts: it creates `bos_app` and makes `fos_app` a login, generates their passwords once, and writes `MIGRATE_DATABASE_URL` (the table owner, today's `postgres@` login), `DATABASE_URL` (`bos_app`) and `FOS_DATABASE_URL` (`fos_app`) into `desktop/backend-go/.env` at mode 0600. A rerun changes nothing. `scripts/fos/db-roles --print` shows which role each DSN logs in as, and `scripts/fos/dev-verify` fails if FounderOS isn't on `fos_app` or upstream isn't on `bos_app`. Migration 220 applies the grants and policies when the backend next boots. Roles are cluster-wide, so every database on the dev cluster (the test databases too) shares them.
- **The first account is the install operator.** On an empty install the first sign-up needs no invite and becomes the operator (local operator mode, the MIOSA import). On an install that already has accounts, migration 220 makes the earliest account the operator and logs `FounderOS: install operator set to the earliest account, <email>` once: check it is the owner. Every later account needs an invite link (`FOS_SIGNUP=invite`).
- **Legacy `/api/...` paths answer 404.** The route firewall (W01-SEC-01a) keeps only FounderOS's routes and the upstream routes the web app's contract declares, all under `/api/v1/`.

### The dev Postgres takes passwords (2.2, S-H-19)

Agent harnesses run as you (D45), so the dev cluster can't let any local process in without a password. Until 2.2 it trusted every loopback login, which let anything on the Mac open `psql` as the table owner and read every workspace (SPEC D59).

- **What changes.** `make fos-dev` runs `scripts/fos/pg-scram` right after `db-roles`. On its first run it sets `password_encryption` to `scram-sha-256`, gives the table owner (`postgres`) a generated password and writes it into `MIGRATE_DATABASE_URL` in `desktop/backend-go/.env` (0600), re-hashes `bos_app` and `fos_app` if they were still md5, copies `.run/pgdata/pg_hba.conf` to `pg_hba.conf.fos-trust.bak`, turns every `trust` rule into `scram-sha-256` and reloads Postgres. Postgres itself isn't restarted. Canopy's `canopy_app` gets its own password (`CANOPY_DB_PASSWORD` in `.env.fos`). Every later run changes nothing. It refuses a cluster that isn't on this Mac.
- **Apply it to a running install** (once, from the repo root):
  1. `make fos-dev` (or `make fos-app`, whichever you run). It does the move, sees the changed `.env`, restarts the Go backend, and restarts Canopy if it was running. Nothing else needs a restart.
  2. Check it: `scripts/fos/pg-scram --check` prints `0 trust rule(s)` and `a passwordless login over 127.0.0.1 is refused`. The test does the same check on the live cluster without changing it: `S22_PG_DATA=.run/pgdata S22_PG_PORT=25432 node --test scripts/fos/s22-pg-auth.test.mjs`. Then `scripts/fos/dev-verify`.
- **Your own tools after the move.** Anything that logs in needs the password. `psql` by hand: `PGPASSWORD=<the password in MIGRATE_DATABASE_URL> psql -h 127.0.0.1 -p 25432 -U postgres`. The Go test helper (`fostest`), `scripts/fos/test-server.mjs` and the phase gate read the passwords from `desktop/backend-go/.env` themselves, and pass them to tests through the environment. `scripts/check-schema.sh`, the schema pre-commit hook and `run-local.sh` take `PGPASSWORD`. Content Lab's database tests outside the gate need `LAB_TEST_DATABASE_URL` with the password. The packaged app's Canopy (`CANOPY_DATABASE_URL`) needs `canopy_app`'s password from `.env.fos` in the URL.
- **Roll back.** `scripts/fos/pg-scram --rollback` puts `pg_hba.conf.fos-trust.bak` back and reloads; the passwords stay set and work as before. Start the stack with `FOS_PG_SCRAM=off make fos-dev` until the cause is fixed, or the next `make fos-dev` moves it again.

### Two-step sign-in and fresh sign-in (2.1, W01-SEC-06)

- **Owners and admins set up two-step sign-in first** (master D26). Signed in as an owner or admin without it, the app opens `/mfa`: Set up, add FounderOS to an authenticator app (Open in your authenticator app on a phone, or type the setup key), type the 6-digit code, then keep the ten recovery codes (Copy or Download; they're shown once). Until then every workspace route answers 403 `mfa_required`. It needs `TOKEN_ENCRYPTION_KEY`; without it `/mfa` says so. Everyone who signs up owns a default workspace, so in practice everyone is asked for theirs.
- **Signing in** with it on: the password, then the code (or a recovery code, each once). Google sign-in and the desktop app land on the same code step.
- **Sensitive actions** (owner transfer, workspace delete, role changes, connection keys, exports, turning two-step sign-in off, new recovery codes) need a sign-in in the last 10 minutes; otherwise a Confirm it's you dialog asks for the password and a code.
- **Sign-in limits.** Wrong passwords or codes make the next try wait (1 s, 2 s, 4 s ... up to 15 minutes from one address, 30 s at most for an account across addresses); nothing locks. With `REDIS_URL` set, every server instance shares the counts.
- **Password reset** mails a link built from `APP_URL` (for example `http://127.0.0.1:5300` on the dev stack); without it, or with an `http` one in production, Forgot password answers that reset isn't set up. Without `RESEND_API_KEY` no mail leaves the server.
- **Session tokens are stored hashed** (migration 224 converted existing rows at the first boot of a server that has it; existing cookies keep working).

## Environment variables

Every name the Go server reads goes in `desktop/backend-go/.env` unless the row says otherwise. Groups follow SPEC §11, then the module additions. "Not set up" names the screen that shows the Not set up badge and Set up link when the value is missing.

### Core

| Var | Default | Required | What it does |
|---|---|---|---|
| `ENVIRONMENT` | `development` (written by `dev.sh`) | yes | `production` makes session cookies `SameSite=None; Secure` and applies `COOKIE_DOMAIN`. It also skips loading `.env` into the process env, so every FounderOS setting must then be a real environment variable. `test` is the only mode that accepts `FOS_TEST_FORCE_CONNECTIONS` |
| `DATABASE_URL` | `postgres://bos_app:<generated>@127.0.0.1:25432/businessos_dev?sslmode=disable` (`scripts/fos/db-roles`) | yes | upstream's login, `bos_app` (2.1 W01-SEC-03a): grants on every upstream table, none on any `fos_` table, no superuser or RLS bypass. Before `db-roles` runs it is the table owner (`postgres@...`); `db-roles` moves that to `MIGRATE_DATABASE_URL` |
| `MIGRATE_DATABASE_URL` | the owner login (`db-roles`) | yes, for Gate A | the migrator: owns the tables; auth tables, migrations and the schema check run on it at boot, then it closes. Unset: migrations run on `DATABASE_URL` with a warning, and `TestRoleCatalog` fails the gate |
| `FOS_DATABASE_URL` | `postgres://fos_app:<generated>@...` (`db-roles`) | yes in production | FounderOS's own login, `fos_app`: NOINHERIT, a member of no role, so `RESET ROLE` can't climb to the owner. The server refuses to boot if it logs in as a role with superuser, BYPASSRLS, CREATEROLE, CREATEDB or a membership. Unset in development: FounderOS shares `DATABASE_URL` with a warning |
| `REDIS_URL` | `redis://127.0.0.1:26379/0` (generated) | yes | sessions, the event hub. `/readyz` fails without it |
| `SECRET_KEY` | generated, 64 chars | yes | upstream sessions; signs FounderOS media URLs and the OAuth hand-off slug |
| `TOKEN_ENCRYPTION_KEY` | generated, base64 of 32 bytes | yes | seals keys saved in Connections. Missing or invalid: "Workspace key storage (TOKEN_ENCRYPTION_KEY)" is Not configured and no workspace key can be saved |
| `REDIS_KEY_HMAC_SECRET` | generated, 32 chars | recommended | without it a revoked session stays in upstream's session cache until it expires (up to 15 min), and the server logs a warning |
| `BASE_URL` | `http://localhost:8001` (upstream default) | for OAuth and webhooks | the API's own address: the packaged app's OAuth hand-off, the Stripe and MIOSA webhooks. The dev API is on 8801, so set it to match before testing a sign-in (read from the code, not tried). Webhooks need a public https address |
| `ALLOWED_ORIGINS` | upstream's list plus the three web origins above (`dev.sh`) | yes | CORS. Must include `app://localhost` for the packaged app |
| `FOUNDEROS_API_URL` | `http://127.0.0.1:8801` | no | the API the desktop app calls (dev and packaged); Studio gives it to a Mac worker |
| `SERVER_PORT` | 8801 (from `.env.dev`) | yes | the API's port |
| `SERVER_HOST` | `127.0.0.1` | no | the address the API binds to. Keep loopback on a laptop. A non-loopback bind is refused at boot unless `ENVIRONMENT=production`, `BASE_URL` is `https://` and `FOS_TRUSTED_PROXIES` is set (a hosted server behind its TLS proxy), or `FOS_BIND_ANY_OK=1` (2.1 W01-SEC-02a) |
| `FOS_BIND_ANY_OK` | unset | no | `1` allows a non-loopback `SERVER_HOST` without the hosted triple, for container development where the compose file publishes the port on `127.0.0.1` only (`scripts/fos/compose-lint.mjs`). Logs a warning. Outside production it also counts as "only this Mac reaches the server" (`security.MachineOnly`), so local operator mode, the Usage reader and Canopy work in the local box; operator mode still needs `FOS_OPERATOR_SECRET` and the install operator |
| `FOS_TRUSTED_PROXIES` | empty (trust none) | for a hosted server | comma-separated IPs or CIDRs of the proxies in front of the API. gin's `ClientIP()` (the rightmost hop that isn't a trusted proxy) is the only client IP: the rate limiter and the terminal use it, and nothing reads `X-Forwarded-For` directly (W01-SEC-02d) |
| `FOS_SIGNUP` | `invite` | no | `invite`: the first account on an empty install signs up freely and becomes the install operator; every later account needs a live invite link (`/register?invite=` or `/join/<token>`) whose email, when the invite names one, matches. `closed`: no sign-up. `open`: anyone; development and tests only, refused at boot in production. A Google sign-in that would create an account passes the same gate (W01-SEC-02b) |
| `FOS_SIGN_IN` | unset (no sign-in) | no | `1`: accounts and sign-in as before, everywhere. Unset: a request from this machine (loopback peer, no proxy headers, loopback `Host`, an allowed or same `Origin`) is the install's owner with no sign-in, two-step or fresh sign-in, and any process on the machine can get that session; every other request signs in as before. Set it for tests, hosted installs and shared Macs |
| `FOS_OPERATOR_SECRET` | generated per backend start by `dev.sh` into `.run/operator-secret` (0600) | no | local operator mode (W01-SEC-07a): with a loopback bind and not production, the install operator's requests carrying `X-FOS-Operator` equal to it may use the host terminal and file routes. In 2.1 the route firewall keeps those routes 404 anyway (CR3). Never put it in a file of your own |
| `FOS_MEDIA_KEY` | unset (derived from `SECRET_KEY`) | no | signs media links (W01-SEC-11b), so `SECRET_KEY` (session cookies) and the media key rotate apart. Tokens name their key by id. Generate with `openssl rand -base64 48` |
| `FOS_MEDIA_KEY_PREVIOUS` | unset | no | the media key before a rotation: it still verifies, never signs. A link lives at most 15 minutes, so clear it 15 minutes after the restart that rotated the key |
| `FOS_CONTAINER_NETWORK` | `none` | no | a workspace terminal container's network when the container manager is on (W01-SEC-07g): `none`, or `bridge` for outbound npm, git and curl. The host's network, another container's and the host gateway are refused at start-up |
| `FOS_DESKTOP_PORT` | 5273 | no | the BusinessOS desktop build's port; with `FOS_WEB_PORT` the only loopback ports a terminal or exec-stream WebSocket accepts as an Origin in development (W01-SEC-07b). Production accepts `ALLOWED_ORIGINS` and the API's own host only, so add `app://localhost` there while old packaged builds exist |
| `COOKIE_DOMAIN` | empty | no | session cookie domain, production only |

### FounderOS

| Var | Default | Required | What it does |
|---|---|---|---|
| `FOS_FAKES` | `llm,miosa,cintel,zernio,apify,stripe,worker,drive` (`dev.sh`) | no | which services run on Go fakes. Names: `llm`, `miosa`, `cintel`, `zernio`, `apify`, `oe`, `stripe`, `worker`, `drive`, plus Funnel's `attio`, `gohighlevel`, `trakyo`. A present but empty line turns every fake off |
| `FOS_FAKE_SCENARIO`, `FOS_FAKE_SCENARIO_<NAME>` | `ok` | no | `ok`, `slow`, `error`, `not_configured`, `rate_limited`. Extra modes: OE `embedder_down`, `empty_rag`; MIOSA `no_rate`, `credits_low`, `resize_restart`, `embed_bad_host`, `list_data_shape`; Stripe `no_customer`, `past_due` |
| `FOS_LIVE_SPEND_OK` | `0` | for live money | `1` allows live spend |
| `FOS_LIVE_SPEND_CAP_USD` | `0` | with the above | the install's live spend cap in dollars. `0` means no live spend at all |
| `FOS_STORAGE` | `local` | no | `local` keeps media under `FOS_STORAGE_DIR`. `s3` uses any S3-compatible bucket (AWS S3, MinIO and others; tested against an in-process S3 server) through the four `FOS_S3_*` settings; with any of them empty the server logs "media storage not available" and media routes fail |
| `FOS_STORAGE_DIR` | `<repo>/.fos-data/storage` | no | the local media root |
| `FOS_S3_ENDPOINT`, `FOS_S3_BUCKET`, `FOS_S3_KEY`, `FOS_S3_SECRET` | empty | with `FOS_STORAGE=s3` | The endpoint is a URL with no path (`https://s3.us-east-1.amazonaws.com`, or `http://127.0.0.1:9000` for a local MinIO); a bare host means https. The bucket must already exist. Media still streams through Go's signed media route; no bucket URL is handed out |
| `FOS_WEB_PORT` | 5300 | no | `web/`'s port; dev Electron loads it |
| `VITE_FOS_API_URL` | `http://127.0.0.1:8801` (the code's default) | no | `web/`'s API base in a browser build. Root `.env` or `.env.local` |

### Models

| Var | Default | Required | What it does |
|---|---|---|---|
| `LLM_PROVIDER` | empty | no | `anthropic`, `openai_compat` or `stub`. Empty picks `anthropic` when `ANTHROPIC_API_KEY` is set, else `openai_compat` when both gateway vars are set, else Not set up (SPEC Q4). The `llm` fake forces the stub ("Stub model (Fakes on)") |
| `ANTHROPIC_API_KEY` | empty | for live models | the install key. A workspace key saved in Connections wins. Without any provider: Model provider is Not set up, and agents, the chat dock, Studio chat, Brain Ask, Blueprint Ask and the skill tools can't run live |
| `LLM_GATEWAY_URL`, `LLM_GATEWAY_KEY` | empty | no | an OpenAI-compatible gateway. Images go as data URLs; PDFs get an honest "unsupported" line |
| `LLM_MODEL_AGENT` | `claude-sonnet-5-5` | no | the `agent` model role (agents, chat, Studio's angles) |
| `LLM_MODEL_ROUTER` | `claude-haiku-5-5` | no | the `router` role |
| `LLM_MODEL_DEEP` | `claude-opus-5-5` | no | the `deep` role |
| `LLM_MODEL_CHEAP` | `claude-haiku-5-5` | no | the `cheap` role (Studio's shot tags and labels) |

### OptimalEngine

| Var | Default | Required | What it does |
|---|---|---|---|
| `OPTIMAL_ENGINE_URL` | `http://127.0.0.1:4200` | yes | Brain, search, memory, knowledge. Without it OptimalEngine and Brain show Not set up |
| `OPTIMAL_BOOTSTRAP_KEY` | generated into `.env.fos`, copied by `dev.sh` | yes | the install key (see Services) |
| `OPTIMAL_AUTH_REQUIRED` | `true` | no | anything but `false` keeps it on. `dev.sh` always starts the engine with auth on |
| `OPTIMAL_OLLAMA_URL` | empty | no | the embedder. `dev.sh` passes it to the engine as `OLLAMA_HOST` and reads it from the shell or `.env.dev`, not from the backend env. Unset, the engine tries its own default `http://localhost:11434`; with no embedder answering, search is keyword only and Brain says "Keyword search" |
| `OPTIMAL_ENGINE_API_KEY` | the bootstrap key (`dev.sh`) | no | upstream's engine sync and `/api/optimal/*` proxy; FounderOS doesn't use it |
| `CONNECTOR_KEY` | generated into `.env.fos` | set by `dev.sh` | passed to the engine |
| `OPTIMAL_ENGINE_ROOT`, `OPTIMAL_ENGINE_DB`, `OPTIMAL_ENGINE_CACHE` | `.run/optimal-engine-data`, `.run/optimal-engine-data/.optimal/index.db`, `.run/optimal-engine-cache` | no | engine data paths (shell, read by `dev.sh`) |

### MIOSA

| Var | Default | Required | What it does |
|---|---|---|---|
| `FOS_MIOSA_API_KEY` | empty | for cloud computers | the install key. Without it: Cloud computers is Not set up; Compute's cloud section and Studio's cloud workers are off |
| `MIOSA_BASE_URL` | `https://api.miosa.ai/api/v1` | no | |
| `MIOSA_API_KEY` | **must stay empty** | | upstream's key. It switches on upstream's `/api/computer` and `/api/miosa` routes, which skip FounderOS roles and the spend gate (SPEC R5) |
| `FOS_COMPUTE_EMBED_HOSTS` | `*.founderos.sh,*.miosa.ai` | no | hosts the desktop viewer may frame, https only; `*.` matches one or more labels |
| `FOS_MIOSA_WEBHOOK_SECRET`, `FOS_MIOSA_WEBHOOK_SCHEME` | empty | no | the webhook receiver, off unless both are set and `BASE_URL` is public https. The scheme is unverified; the stub takes `hmac-sha256`. Without it, computer status comes from polling |
| `MIOSA_CENTS_PER_CREDIT` | 1 | no | credit price for rates and the Credits screen (read 2026-10-25) |

### CINTEL

Go side:

| Var | Default | Required | What it does |
|---|---|---|---|
| `CINTEL_URL` | `http://127.0.0.1:3001` | for Content Lab | the service's base URL. Without it the Content Lab engine is Not set up |
| `CINTEL_INTERNAL_KEY` | empty | for Content Lab | sent as `X-Internal-Key`; equals the service's `INTERNAL_API_KEY` (32 chars or more) |
| `LAB_RUN_MAX_USD`, `LAB_LINE_<LINE>_CAP_USD` | 3, empty | | planned in M03 §6.9; not read yet |

The service's own settings go in `services/content-lab/.env` (schema: `src/config/env.validation.ts`):

| Var | Default | Required |
|---|---|---|
| `NODE_ENV`, `PORT`, `CONTENT_LAB_HOST`, `FOS_MODE`, `LAB_TZ`, `LAB_DRY`, `CORS_ORIGIN` | `development`, 3001, `127.0.0.1`, `1` (CINTEL's own money schedules off), `UTC`, off, empty | no |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `DATABASE_URL`, `FOS_INTERNAL_DB_URL` | from `supabase status -o env`; the last is the `fos_internal` login | yes |
| `INTERNAL_API_KEY` | none, 32 chars or more | yes |
| `APIFY_TOKEN` | empty; the workspace key Go passes per run wins | no |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | empty, `gemini-2.0-flash` | no; analysis is Not set up without the key |
| `OPENAI_API_KEY`, `LAB_STT_PROVIDER`, `LAB_STT_PRICE_PER_MIN_USD` | empty, empty (`openai` or `gemini`), 0.006 | no; speech to text |
| `RSSHUB_URL`, `RAPIDAPI_KEY`, `GITHUB_TOKEN`, `PRODUCTHUNT_TOKEN`, `LAB_CONTACT_URL` | empty | no; optional sources. No public RSSHub fallback |

### Studio

| Var | Default | Required | What it does |
|---|---|---|---|
| `GLASSJAW_PIPELINE_REPO` | `brodyautomates/glassjaw-pipeline` | no | the render pipeline's repo |
| `GLASSJAW_PIPELINE_SHA` | the code falls back to `974cc95987ff8533642b01f9bc22a92f0285b297`, but only a set value counts | for real renders | the pinned commit (the newest pushed commit on 2026-11-22). Unset: the render pipeline is Not set up ("GLASSJAW_PIPELINE_SHA is not set.") unless the `worker` fake is on. Set: it reads Key saved until a worker passes its self-check, and it arms the release gate. The root `.env.example` has `974cc95`, but nothing reads that file, so copy the line into the backend env |
| `CLAUDE_CODE_OAUTH_TOKEN` | empty | for cloud workers | written to each cloud worker's `secrets.env` at every boot; never sent to a Mac (a Mac uses its own Claude Code sign-in). Fine for Brody's own use, not for distribution (SPEC Q5) |
| `FOS_WORKER_PUBLIC_URL` | empty | for cloud workers | the address a cloud worker reaches the API on. Unset: Add cloud workers is disabled ("Cloud workers need an address they can reach FounderOS on."). A Mac uses `FOUNDEROS_API_URL` |
| `FOS_STUDIO_BUNDLE_DIR` | `$FOS_STORAGE_DIR/_bundles`, so `<repo>/.fos-data/storage/_bundles` by default | for workers | where `GET /api/v1/fos-worker/studio/bundle` finds `<sha7>-<adapter version>.tgz` |
| `ZERNIO_API_KEY` | empty | for posting | install fallback for the workspace's Zernio key. Its check isn't pinned, so it reads Key saved. `ZERNIO_API_URL` overrides `https://zernio.com/api/v1` (unverified) |
| `TS_AUTHKEY` | empty | no | cloud workers join the tailnet (ephemeral, tag `tag:fos-worker`) when `FOS_WORKER_PUBLIC_URL` is a tailnet address |
| `FOS_IDEAS_LOOKS_LIKE` | `0.6` | no | (2.1, W09-12) the trigram similarity on an idea's title that makes a "Looks like" suggestion when an idea is captured. Nothing is ever merged automatically |
| `FOS_IDEAS_OE_MIN` | unset | no | (2.1, W09-12) the OptimalEngine score that also makes a "Looks like" suggestion. Unset: OptimalEngine's matches show only in semantic search, until Brody picks a number from real use (Q-W09-5) |

The GladOS library import (`fos-import-glados`, W09) has its own runbook: `docs/founderos/IMPORT-GLADOS.md`.

### Funnel

| Var | Default | Required | What it does |
|---|---|---|---|
| `ATTIO_API_KEY` | empty | no | Attio source. Without it Attio is Not set up on Funnel and Connections |
| `GHL_API_KEY`, `GHL_LOCATION_ID` | empty | no, both or neither | GoHighLevel source |
| `TRAKYO_API_KEY`, `TRAKYO_ACCOUNT_ID` | empty | no | Trakyo source (scopes `metrics:read`, `leads:read`; a missing scope shows by name) |
| `TRAKYO_BASE_URL` | `https://api.trakyo.io/v1` (pinned 2026-11-23) | no | |

`FOS_FAKES=attio,gohighlevel,trakyo` serves Funnel's sample world through the real clients. Upstream's `deals` table has no `workspace_id`, so the BusinessOS CRM tie-in (M04-B07) was skipped.

### Usage burn (W04)

| Var | Default | Required | What it does |
|---|---|---|---|
| `FOS_USAGE_SOURCES` | `claude=~/.claude/projects,codex=~/.codex/sessions` | no | The folders this Mac's Claude Code and Codex transcripts live in, read for token counts only. `off` turns the local reader off. Read only in local operator mode: a loopback `SERVER_HOST` and not `ENVIRONMENT=production`. A hosted server never reads its own home folder |
| `FOS_USAGE_MACHINE` | the host name without `.local` | no | The name this Mac's readings carry. A push from another machine with the same name into the same workspace is refused (409 `machine_is_local`), so a day is never counted twice |
| `FOS_USAGE_WORKSPACE` | the install operator's oldest workspace that isn't the demo | no | The one workspace local readings attach to. They never attach to a demo workspace |

The reader backfills every transcript once per server start, in the background, then reads new lines every 5 minutes and when Usage opens (at most once a minute). Files are read in 32 MB chunks, so a 600 MB session never sits in memory. Burn is input + output + cache writes; cache reads are kept but never counted. Burn is never spend: it writes no ledger row.

**Other Macs** push their readings with `fos-usage-push` (`desktop/backend-go/cmd/fos-usage-push`):
1. Mint a reporter token in Usage → Raw reading → Sources checked (owner or admin). It's shown once. Until the `usage_reporter` machine role lands in M06 (CR11), a registered Studio Mac's worker token (`fosw_…`) works instead.
2. On the other Mac: `go build -o ~/bin/fos-usage-push ./cmd/fos-usage-push`, then `fos-usage-push init --api https://<server> --machine <name>`. It asks for the token with echo off and writes `~/.config/founderos/usage-push.json` with mode 0600. It refuses `http://` for anything but loopback.
3. `fos-usage-push --once` sends the last 35 days. `fos-usage-push install` writes and loads the LaunchAgent `com.founderos.usage-push`, which runs it every 15 minutes.

The pusher sends only folded numbers: plan, day, model, lane and token counts. A machine that pushed to GladOS can keep its old shape at `POST /api/v1/fos-worker/usage/push` (Ollama rows are dropped). His GladOS history comes in once with `fos-import-glados --only usage` (D12).

### Billing

| Var | Default | Required | What it does |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | empty | for billing | `sk_` or `rk_`, test or live. Without it every Usage → Billing route is Not set up. A test key shows "Test mode". With a live key, Choose a plan refuses until `FOS_LIVE_SPEND_OK=1` |
| `STRIPE_WEBHOOK_SECRET` | empty | no | `whsec_`; stored, not checked. Stripe reaches `POST /api/v1/fos-hooks/stripe` only when `BASE_URL` is public; otherwise Billing reads Stripe when it opens and every 6 hours |
| `STRIPE_PRICE_PRO`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_BUSINESS` | empty | for plans | the three plans' recurring Price ids |

<a id="connections"></a>
### Connections

Connections (`/connections`) shows each tool as Live, Key saved, Error or Not set up. Live means a free health check passed against the key in use within the last 15 minutes. A key that's present but unchecked reads Key saved. A fake never reads Live.

- **Install keys** (OptimalEngine, Cloud computers, the Content Lab engine) come from the backend env only. Set them there and restart.
- **Workspace keys** (models, Zernio, Apify, Trakyo, Attio, GoHighLevel, Stripe, ManyChat) can be saved per workspace by an admin; a saved key wins over the env. They're sealed with `TOKEN_ENCRYPTION_KEY`, shown only as "Saved, ends a1b2" (no ending under 12 characters, managers and up only) and never sent back.
- **Sign-ins** (Gmail, Google Calendar, Outlook, Slack, Notion, Linear, HubSpot, ClickUp, Airtable) are per person. The install needs the provider's OAuth app; without it, Connect answers "This install has no … OAuth app. Set <VAR> in the install's .env." Fathom is per person too, with an API key instead of an app.

| Var | Default | What it does |
|---|---|---|
| `FOS_CONNECTIONS_CHECK_INTERVAL` | 600 (minimum 60) | seconds between background checks; reads also recheck after 60 s |
| `FOS_TEST_FORCE_CONNECTIONS` | empty | test only: `not_set_up` forces every connection to Not set up; the server refuses to start with it unless `ENVIRONMENT=test` |
| `APIFY_TOKEN` | empty | Apify, for Content Lab's scrapes and Studio's Apify step (M02-B18) |
| `MANYCHAT_API_KEY` | empty | ManyChat |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | empty | one Google app for Gmail, Calendar and the Drive footage resolver; the redirect points at the backend's `/api/v1/integrations/google/callback` |
| `MICROSOFT_*`, `SLACK_*`, `NOTION_*`, `LINEAR_*`, `HUBSPOT_*`, `CLICKUP_*`, `AIRTABLE_*` (`_CLIENT_ID`, `_CLIENT_SECRET`, `_REDIRECT_URI`) | empty | each provider's OAuth app |

Every `*_REDIRECT_URI` must use the `/api/v1/...` form (for example `http://127.0.0.1:8801/api/v1/integrations/slack/callback`). Since 2.1 the route firewall (W01-SEC-01a) answers 404 on every legacy `/api/...` path; upstream's example values still show `/api/auth/<provider>/callback` and `/api/integrations/<provider>/callback`, which no longer answer. The allowed callbacks are listed in `desktop/backend-go/internal/founderos/firewall/extras.go`.
| `PRODUCTION_FRONTEND_URL` | empty | set it to `BASE_URL` on packaged installs so Google's callback allows the API's origin |

Per connection (the app's docs links point at these anchors):

- <a id="connections-optimalengine"></a>**OptimalEngine**: `OPTIMAL_ENGINE_URL`, `OPTIMAL_BOOTSTRAP_KEY`. Each workspace gets its own scoped key; the check is `GET /api/health` with it. A degraded engine stays Live with its warnings shown ("Embedder down. Search is keyword only."). Repair re-makes a broken link.
- <a id="connections-cloud-computers"></a>**Cloud computers**: `FOS_MIOSA_API_KEY`, `MIOSA_BASE_URL`. The check reads the credits balance. Webhooks: see MIOSA above.
- <a id="connections-content-lab"></a>**Content Lab engine**: `CINTEL_URL`, `CINTEL_INTERNAL_KEY`. The check is `/api/v1/health`, then `/api/v1/health/details` with the key; Apify and Gemini show as capabilities.
- <a id="connections-model-provider"></a>**Model provider**: `ANTHROPIC_API_KEY`, or `LLM_GATEWAY_URL` plus `LLM_GATEWAY_KEY`. The check lists models, which spends no tokens.
- <a id="connections-zernio"></a>**Zernio**: `ZERNIO_API_KEY`. No pinned check, so Key saved.
- <a id="connections-apify"></a>**Apify**: `APIFY_TOKEN`. Check: `GET /v2/users/me`.
- <a id="connections-trakyo"></a>**Trakyo**: `TRAKYO_API_KEY`, `TRAKYO_ACCOUNT_ID`. No pinned check, so Key saved.
- <a id="connections-attio"></a>**Attio**: `ATTIO_API_KEY`. Check: `GET /v2/self` (the token must be active).
- <a id="connections-gohighlevel"></a>**GoHighLevel**: `GHL_API_KEY`, `GHL_LOCATION_ID`. The check reads the location.
- <a id="connections-stripe"></a>**Stripe**: `STRIPE_SECRET_KEY`. The check reads the balance.
- <a id="connections-manychat"></a>**ManyChat**: `MANYCHAT_API_KEY`. Check: `GET /fb/page/getInfo`.
- <a id="connections-google"></a>**Gmail and Google Calendar**: the Google app. Each person connects their own account; disconnecting one disconnects both.
- <a id="connections-microsoft"></a>**Outlook**: the Microsoft app.
- <a id="connections-slack"></a><a id="connections-notion"></a><a id="connections-linear"></a><a id="connections-hubspot"></a><a id="connections-clickup"></a><a id="connections-airtable"></a>**Slack, Notion, Linear, HubSpot, ClickUp, Airtable**: each provider's app.
- <a id="connections-fathom"></a>**Fathom**: an API key per person, with no free identity call, so a connected account reads Key saved ("Signed in, not checked").

### Brain

| Var | Default | What it does |
|---|---|---|
| `FOS_BRAIN_UPLOAD_MAX_MB` | 20 | the largest file Brain accepts (10 files at a time; text files go as text, capped at 1 MB) |
| `FOS_BRAIN_URL_FETCH_MAX_MB` | 5 | the largest page "Add a website" fetches: one page, no crawl, no JavaScript; private and local addresses are refused |

Brain reads OptimalEngine through Go only; the app never sees the engine's URL or a key. It shows Live, Snapshot (Go's last good read, for up to 24 hours while the engine is unreachable), Down (with the real error) or Not set up. Ask needs a model provider; search doesn't.

### Settings and Web push

| Var | Default | What it does |
|---|---|---|
| `FOS_INVITE_TTL_DAYS` | 7 (1 to 30) | how long an invite link lasts |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_CONTACT` | empty | web push. Without the keys, Settings → Notifications shows push as Not configured. Make a pair with `npx web-push generate-vapid-keys` |

### Desktop app settings

Read by Electron, from the shell that starts it.

| Var | Default | What it does |
|---|---|---|
| `FOUNDEROS_API_URL` | `http://127.0.0.1:8801` | the API the app calls, read at start and handed to the web app as `window.fos.apiUrl`. No hosted default |
| `FOS_WEB_PORT`, `FOS_WEB_URL` | 5300, empty | dev only: what the window loads (`FOS_WEB_URL` overrides the whole URL) |
| `FOS_HIDE_WINDOW` | empty | `1` keeps every window hidden (tests) |
| `FOUNDEROS_ENABLE_LOCAL_BACKEND` | empty | `1` starts the bundled Go server in the packaged app |
| `FOUNDEROS_BUNDLED_ENGINE` | empty | `1` starts the bundled engine alone; `0` keeps it off |
| `FOUNDEROS_UPDATE_URL` | empty | the update feed; updates are off without it |
| `FOUNDEROS_USER_DATA_DIR`, `FOUNDEROS_HOME`, `FOUNDEROS_NO_GLOBAL_SHORTCUTS` | empty | profile and home overrides; the tests set all three |
| `APPLE_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | empty | signing and notarization at `npm run make` |
| `FOUNDEROS_RELEASE_OWNER`, `FOUNDEROS_RELEASE_REPO` | empty | `npm run release:upload-metadata`; no default repository |

### Tests and dev scripts

| Var | Default | What it does |
|---|---|---|
| `FOS_TEST_DATABASE_URL` | `postgres://postgres@127.0.0.1:25432/postgres` | the cluster Go tests make their databases on. A URL with no password on the dev cluster gets the one `desktop/backend-go/.env` holds for that login (S-H-19) |
| `FOS_TEST_DB_PREFIX` | `fos_test` | the template and clone name prefix (see Tests) |
| `FOS_TEST_FOS_APP_PASSWORD`, `FOS_TEST_BOS_APP_PASSWORD` | empty | the `fos_app` and `bos_app` passwords on a test cluster that asks for one. Unset, the dev cluster's come from `desktop/backend-go/.env` (S-H-19) |
| `FOS_PG_SCRAM` | `on` | `off` makes `make fos-dev` skip `scripts/fos/pg-scram` (only after a rollback; S-H-19) |
| `S22_PG_DATA`, `S22_PG_PORT` | unset | point `scripts/fos/s22-pg-auth.test.mjs` at an existing cluster (read-only check); unset, it starts its own scratch cluster |
| `FOS_TEST_SKIP_DB` | empty | `1` skips database tests on purpose; an unreachable database otherwise fails them |
| `FOS_TEST_REQUIRE_OE` | empty | `1` fails, instead of skipping, the live OE tests when no engine answers |
| `FOS_VERIFY_LIVE_OE` | empty | `1` makes `dev-verify` run the OE live tests |
| `FOS_PERF_STRICT` | empty | `1` holds Home's Go timing test to under 1 s |
| `FOS_WRITE_CONTRACT` | empty | `1` rewrites Studio's generated contract fragment |
| `FOS_E2E_PORT`, `FOS_E2E_API_URL`, `FOS_E2E_PROD` | 5399, `http://127.0.0.1:8801`, empty | Playwright's web port, the API it mocks, production-build assertions |
| `FOS_E2E_LAYOUT_PORT`, `FOS_E2E_GL_PORT` | 5398, 5395 | The production previews the `layout` (W16) and `perf-gl` / `gl-fallback` (W06) projects serve |
| `FOS_SMOKE_TARGET` | `auto` | Electron smoke: `auto`, `web` or `fixture` |
| `FOS_PACKAGED_DATABASE_URL` | empty | a throwaway database for the packaged server test |
| `BUSINESSOS_PG_BIN`, `BUSINESSOS_PGDATA`, `BUSINESSOS_RUN_DIR` | `/opt/homebrew/opt/postgresql@18/bin`, `.run/pgdata`, `.run` | dev script paths |
| `FOS_HEADLESS` (or `BUSINESSOS_HEADLESS`) | empty | `1`: `make fos-dev` and `dev-verify` skip Electron |

Worker machines also read `FOS_WORKER_CONFIG`, `FOS_WORKER_STATE` (default `~/.fos-worker`), `FOS_WORK_ROOT` (default `~/fos-work`), and, for the fake worker, `FOS_WORKER_TOKEN`.

## Fakes and live mode

### Fakes

`FOS_FAKES` swaps Go fakes in behind the same interfaces as the real clients (SPEC §6.13). OE and MIOSA fakes are HTTP handlers, so the real client code runs against them. Each fake has recorded fixtures, a scenario switch and an honest health line: its state describes the real connection (Key saved when a real key is present but unused, Not set up when it isn't), always with `fake: true`. The dev default fakes everything except OptimalEngine, which runs for real.

**The Fakes on badge.** The top bar shows `Fakes on` whenever `GET /api/v1/fos/system` reports any fake; its label lists them ("Fakes on: llm, miosa, …"). It's hidden when that route answers 404. No fake ever shows as Live.

### The spend gate

Every money action calls `Spend.Reserve` first (SPEC §6.12). In order:
1. **Install guard.** Live spend needs `FOS_LIVE_SPEND_OK=1` and `FOS_LIVE_SPEND_CAP_USD` above 0, else 409 `live_spend_off` ("Live spend is off for this install, so only fakes run."). Past the cap: 409 `live_spend_cap`.
2. **Hard-stop budgets** (Usage): 409 `budget_exceeded`.
3. **Confirm**: 412 `confirm_required` for a person's money action or a soft budget passed.

With the defaults (`0`, `0`) nothing costs money. The cap is counted in the API process's memory, so restarting the backend starts it at zero again: keep it small. Free checks (Connections health) don't need live spend. Log every live spend in `BUILD-LOG.md` (SPEC §6.12).

### Turning a service live

1. In `desktop/backend-go/.env`, set the service's key and remove its name from `FOS_FAKES` (keep the line; an empty `FOS_FAKES=` turns every fake off).
2. For anything that costs money: `FOS_LIVE_SPEND_OK=1` and `FOS_LIVE_SPEND_CAP_USD=<dollars>`.
3. `bash scripts/fos/dev.sh restart`.
4. Open Connections: the card reads Live once its free check passes.
5. Run the service's live checks below and record each answer, dated, in `BUILD-LOG.md`. If a shape differs, fix the client (SPEC §13.1).

| Service | Fake | Keys | Costs money | Live checks still open on 2026-11-23 |
|---|---|---|---|---|
| Model provider | `llm` | `ANTHROPIC_API_KEY`, or the gateway pair | every model call | M05's live tool loop; Brain Ask (M07); the skill tools (M08-B06); Blueprint Ask (M09 LB-1); Studio's chat (M02-T03); image and PDF input (X36) |
| OptimalEngine | `oe` (not in the default list) | already live locally; `OPTIMAL_OLLAMA_URL` for the embedder | no | search latency with and without an embedder, the asset upload size limit, the edge names on typed links, what `stats.skills` counts, whether search returns `source_id`. `FOS_VERIFY_LIVE_OE=1 scripts/fos/dev-verify` runs the client's live tests |
| MIOSA | `miosa` | `FOS_MIOSA_API_KEY` | creating, resizing and running computers | which viewer link (`embed`, `streamToken` or `desktop_url`) loads in an Electron frame and whether embeds are limited by origin; webhook event names and signature scheme (needs a public `BASE_URL`, M06-B17); per-computer hourly rates; sandbox metadata tags; whether sandboxes appear in `usage.sessions` |
| CINTEL | `cintel` | the running fork (`make fos-lab-dev` without Docker, or `make fos-lab-up`), then `CINTEL_URL`, `CINTEL_INTERNAL_KEY`; live scraping also needs `APIFY_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY` and a CINTEL schema dump | Apify runs | that analysis runs after a real scrape (the producer is wired and tested on fixtures); Apify's charge field, read as `usageTotalUsd` and null when absent |
| Apify | `apify` | `APIFY_TOKEN` | every run | the free `GET /v2/users/me` check |
| Zernio | `zernio` | `ZERNIO_API_KEY` | | a health call (none pinned yet) |
| Attio, GoHighLevel, Trakyo | none by default | their keys | no | each tool's request paths and a health call |
| Stripe | `stripe` | `STRIPE_SECRET_KEY` (start with a test key), the price ids | a plan bought with a live key | |
| Studio workers | `worker` | a registered worker, `GLASSJAW_PIPELINE_SHA`, the bundle; cloud workers also need live MIOSA | cloud jobs | the pipeline's `build-editor-bundle.sh`, `editor/manifest.yaml` and self-check heartbeat aren't on any pushed branch; the adapter supplies its own until they are |
| Google Drive | `drive` | the Google app and a connected Google account | no | |
| Upstream | | | | whether upstream's encryption helper takes extra data to bind a secret to its workspace. Answered: the OAuth callback refuses `founderos://` (2026-11-22, so M10 added a signed hand-off); `deals` isn't scoped per workspace (2026-11-23, so M04-B07 was skipped) |

## Services

### OptimalEngine

- **Bundled** in `optimal-engine/`: a plain copy of `Miosa-osa/OptimalEngine` at `fa0668e80dab330b2bae0a48be229ed197ec602e` (0.3.14, committed 2026-11-10, vendored 2026-11-22), pinned in `optimal-engine/UPSTREAM`. It replaced BusinessOS's older copy, which lacked bootstrap auth, `external_id`, `/api/read` and `/api/sessions/commit`. The pre-upgrade engine database is backed up at `.run/optimal-engine-data/.optimal/index.db.pre-fa0668e.bak`.
- **To update:** rsync a checkout of the new commit over `optimal-engine/` with `--delete`, excluding `/_build`, `/deps`, `.git` and `node_modules`, then update `optimal-engine/UPSTREAM`. `dev.sh` restarts a running engine whose version differs from `optimal-engine/mix.exs`.
- **Auth is always on.** `dev.sh` starts it with `mix run --no-halt` and `OPTIMAL_AUTH_REQUIRED=true`, `OPTIMAL_BOOTSTRAP_KEY`, `OPTIMAL_BOOTSTRAP_SCOPES=*` and `OPTIMAL_BOOTSTRAP_WORKSPACES=*`, and refuses an engine that answers without a key. Plain upstream `make dev-local` starts it with auth off; `make fos-dev` replaces that engine.
- **The bootstrap key** is the install key, generated once into `.env.fos`. It holds every scope on every workspace and is used only to create one engine workspace per FounderOS workspace (slug `fos-<id>`, `external_id = <id>`) and mint that workspace's scoped key. Request-path calls use the scoped keys. The browser never sees the engine's URL or a key.
- **The embedder is optional:** `OPTIMAL_OLLAMA_URL` (see the env table). Without one, search is keyword only and the UI says so.
- Data: `.run/optimal-engine-data/`. Log: `.run/optimal-engine.log`.

### CINTEL (Content Lab service)

- **The fork:** `services/content-lab/` is CINTEL (`brodyautomates/contentintel` at `1b6e146`, 2026-02-22), forked 2026-11-23: its NestJS 10 backend on Fastify with pg-boss and vitest, `supabase/config.toml` and its 112 migrations, unchanged. FounderOS migrations are new files named `20261122<seq>_fos_<what>.sql`. Details in `services/content-lab/UPSTREAM.md`.
- **Built:** every M03 item, S01 to S17 (Radar's free and priced sources included), the Go `contentlab` module (B01 to B12, A01, A02) and the screens (U01 to U10). The fork's tests: `cd services/content-lab && npm ci && npm test && npm run typecheck && npm run lint`.
- **Run it without Docker:** `make fos-lab-dev` builds a `fos_cintel_dev` database on the local Postgres (:25432) and serves the fork on 127.0.0.1:3001. `make fos-lab-verify` (or `scripts/fos/lab-verify`) checks health, details, the loopback bind and the internal key. `make fos-lab-down` stops it, and `make fos-lab-reset` rebuilds the database (local only). The service's settings are in `services/content-lab/.env.example`.
- **Run it on Supabase:** `make fos-lab-up` (needs Docker and the Supabase CLI: Kong on 54421, Postgres on 54422, Studio on 54423). A live run also needs a dump of CINTEL's schema, because its 112 migrations don't replay from scratch, plus the keys in the env table (`BLOCKERS.md`).
- **Fakes:** with `cintel` in `FOS_FAKES` (the default), the Go side uses the `cintel` fake and the fork doesn't need to run. `make fos-dev` and `dev-verify` don't start the fork.
- **Bind address:** the fork listens on `CONTENT_LAB_HOST`, default `127.0.0.1`. Leave it on loopback; only the Go server talks to it, with `CINTEL_INTERNAL_KEY`.

### MIOSA

- FounderOS reads `FOS_MIOSA_API_KEY` and `MIOSA_BASE_URL` only.
- **Why `MIOSA_API_KEY` stays unset:** upstream reads that name, and it switches on upstream's `/api/computer` and `/api/miosa` routes, which act on the key without FounderOS roles or the spend gate (SPEC R5, M06 §6.9). `dev.sh` clears it in the backend env with a warning, and `dev-verify` fails while it's set in the shell.
- One MIOSA tenant per install. Every resource carries `fos_workspace_id` in its metadata.
- Status comes from polling. The webhook route `POST /api/v1/fos-hooks/miosa` exists, but its signature check is unverified until MIOSA documents its events (`BLOCKERS.md`, M06-B17).

### Studio workers

Workers pull work from the API (heartbeat, poll, claim, progress, register); the API never calls them. The routes are in `docs/founderos/STUDIO-PROTOCOL.md`. A machine can use them only when it's an M06 machine with role `studio_worker` **and** has a Studio profile; otherwise every worker route answers 404 `not_a_studio_worker`.

**Register a Mac** (admin):
1. Studio's queue → Register a Mac (or Compute → Add a Mac with role Studio worker, at `/compute?add=mac&role=studio_worker`) registers the machine and shows its token (`fosw_<workspace>_<secret>`) once, with the install command.
2. On the Mac, from a checkout: `workers/studio/scripts/install-mac.sh --api http://127.0.0.1:8801`. It builds `fos-watcher` into `~/Library/Application Support/FounderOS/bin/`, then runs `GET /api/v1/fos-worker/install.sh`, which asks for the token with echo off, writes `worker.json` (mode 600) and loads the LaunchAgent `com.founderos.watcher`. The desktop app's This Mac option (`window.fos.worker.installLocal`) does the same from the app.
3. Studio's dialog then asks whether the Mac can grade, which creates the Studio profile (`POST /api/v1/fos/studio/workers`). A Mac added from Compute needs that profile too.
4. A Mac uses its own Claude Code sign-in (`claude` must be signed in), never `CLAUDE_CODE_OAUTH_TOKEN`. Grading needs macOS with DaVinci Resolve scripting; grade jobs wait for such a Mac and say so (SPEC Q6). The Mac needs `uv` and the render tools from Prerequisites.

**Add cloud workers** (admin) needs live MIOSA (`FOS_MIOSA_API_KEY`, `miosa` out of `FOS_FAKES`, live spend on), `FOS_WORKER_PUBLIC_URL`, `CLAUDE_CODE_OAUTH_TOKEN` and a built bundle. Studio → Add cloud workers takes a count (1 to 20), a preset and idle minutes (5 to 240). At every boot and wake, Go writes `/workspace/.fos/secrets.env` (`FOS_API_URL`, `FOS_WORKER_TOKEN`, `FOS_RELEASE`, `CLAUDE_CODE_OAUTH_TOKEN`, `TS_AUTHKEY`), unpacks the bundle into `/workspace/fos` and runs `boot.sh` through MIOSA exec. `boot.sh` is idempotent: it installs ffmpeg, rclone, uv, Node 24 and Claude Code, the adapter and the pipeline's dependencies, joins Tailscale only with `TS_AUTHKEY`, runs `fos-worker doctor` and `fos-worker smoke`, then keeps the watcher running. A team member's edits run only on cloud workers.

**The bundle.** One `.tgz` holds `RELEASE`, `manifest.json`, the pipeline at the pinned commit (`glassjaw/`), the adapter (`fos-worker/`), `boot.sh` and the watcher for linux and darwin on amd64 and arm64. Build it into the folder Go serves from:

```sh
FOS_STUDIO_BUNDLE_DIR="$PWD/.fos-data/storage/_bundles" workers/studio/scripts/build-bundle.sh
# -> .fos-data/storage/_bundles/974cc95-0.1.0.tgz
```

It reads `brodyautomates/glassjaw-pipeline` at `GLASSJAW_PIPELINE_SHA` (default `974cc95`) through `gh api`, so `gh` must be signed in with access. `--from-repo <local checkout>` builds offline; `--no-watcher` skips cross-compiling the watcher. The script needs `FOS_STUDIO_BUNDLE_DIR` or `FOS_STORAGE_DIR` set; it doesn't know Go's default folder.

**On a worker** the watcher fetches the bundle (`GET /api/v1/fos-worker/studio/bundle`), runs `uv tool install` on the adapter, then `fos-worker setup --bundle <dir>` (`uv sync --frozen` in the pipeline, `npm ci` in `motion/`, `npx remotion browser ensure`). It updates the bundle between jobs. By hand:

| Command | Does |
|---|---|
| `fos-worker setup [--bundle <dir>]` | installs the pipeline's own dependencies inside the bundle (idempotent) |
| `fos-worker doctor [--json] [--caps edit,render]` | the self-check. Caps: `edit` (Claude Code signed in, glassjaw imports, skills present), `render` (ffmpeg, ffprobe, Node with the Remotion browser, a whisper model), `grade` (macOS, Resolve scripting), `train` (yt-dlp) |
| `fos-worker smoke` | the tools answer and `glassjaw.cli formats` runs |
| `fos-worker version` | adapter and bundle release |
| `fos-worker sync-skills` | sends the bundle's skills manifest |
| `fos-worker fake --api http://127.0.0.1:8801 --scenario ok` | the fake worker: beats, polls, claims and walks every phase. With `--api` it takes the machine token from an exported `FOS_WORKER_TOKEN` (never from the command line); without it, from `worker.json` |

The pinned pipeline commit is `974cc95` (the newest pushed commit on 2026-11-22). With `GLASSJAW_PIPELINE_SHA` set, a worker on another release updates before it takes work.

## Tests and gates

Go tests need the dev Postgres on :25432 (`make fos-dev` starts it). The live OE tests need the engine on :4200 and skip without it. Web tests need `web/node_modules` and Playwright's Chromium.

### The phase gate (SPEC §10)

The 2.2 gate (`spec/v3/SPEC.md` §7, which runs the 2.1 gate with CR19, CR23, CR27, CR30, CR33 and CR34) is one script:

```sh
GATE22_DIR=<a folder outside the repo> scripts/fos/gate22 <commit> <phase> [--skip-perf] [--only <step>[,<step>...]]
node --test scripts/fos/gate22.test.mjs            # its argument parsing
```

- **Where it runs.** A clean git worktree at `<commit>` under `$GATE22_DIR/wt` (default `$TMPDIR/fos-gate22`; it refuses a folder inside the repo), reset with `git clean -ffdx` and installed from the lockfiles on every full run. It never runs in the checkout it is started from, so builders committing to `main` meanwhile don't change what it tests.
- **The phase.** `<phase>` is `P0` to `P7` and becomes `FOS22_PHASE` (SPEC §7 step 0).
- **Steps, in order:** `setup` (worktree, `npm ci` in `web`, `desktop`, `contracts/conformance` and `services/content-lab`, the Electron binary and the rebuild of better-sqlite3, pnpm for `frontend/` with the OptimalEngine SDKs it links and for Canopy, mix deps, `uv sync`), `go` (gofmt over `internal/founderos` and `cmd/server`, since `internal/terminal` keeps upstream's formatting; vet and `go test ./internal/founderos/... ./internal/terminal/... ./cmd/server/...`, with and without `-tags fos_hosted`), `api` (`api-bundle.mjs --check`, `api:gen` with no diff), `contracts` (`contracts-check` and the runner's tests), `conformance` (from P1), `web` (typecheck, lint, vitest, build), `e2e` (Playwright chromium, then serial and perf with `--no-deps`), `layout` (the layout project, `check-enforced --phase p9`, `pairs --report`), `visual` (the flicker harness, 8 DOM and 3 frames workers, retried once), `desktop` (tsc, unit, `test:electron` hidden on the fixture, CR23), `packaged` (a fresh `npm run make`, then `test:packaged`, retried once), `contentlab`, `studio` (pytest, `go test`, the e2e module with `-tags=integration`), `security` (`security-scan`, every check), `gitleaks` (`gitleaks git .`), `terminals` (from P2), `multiplayer` (from P4), and `perf`. A step not due at the phase prints as `skip`; `conformance`, `terminals` and `multiplayer` fail as "not wired" once due, until the gate runs their suites.
- **Perf.** `perf-gl` and `gl-fallback` alone with one worker and one retry (CR19, CR34: the flaky count and names print), then `perf-canvas` alone. The 1-minute load is sampled every 10 s through each run; a run is judged only if it stays under 8 throughout (CR27), otherwise it is rerun (`GATE22_PERF_TRIES`, default 5) after waiting for the load to drop. `--skip-perf` leaves the step out when its evidence comes from CR27-valid runs logged elsewhere.
- **Isolation.** `FOS_TEST_DB_PREFIX=fos_gate22`; the web previews on the first block of seven free ports from 5481 (other builders serve previews too, and Playwright reuses whatever answers on its port, so each Playwright step checks its port is still free first; `GATE22_PORT_BASE` pins the block; the specs' mocked API stays `127.0.0.1:8801`, answered inside the page and never listened on); nothing it starts uses 5300, 5273, 8801, 4200, 25432 or 26379. The Go and Content Lab tests use the dev Postgres on :25432 when it answers (`GATE22_PG=auto`); when it doesn't, or with `GATE22_PG=scratch`, the gate starts a throwaway cluster on `GATE22_PG_PORT` (25480) and stops it at the end. `web/tests/e2e/canopy.spec.ts` names :25432 itself, so it needs the dev cluster.
- **Output.** Each step logs to `$GATE22_DIR/results/<phase>-<commit>-<time>/<step>.log` (Playwright's JSON reports and the load samples sit beside them), and the run ends with a table of step, result, time and key numbers, also in `summary.md` there. Exit 0 when every step that ran passed.
- **Reruns.** `--only <step>` runs just that step in the worktree a previous run set up at the same commit (no clean, no install).

Then `BUILD-LOG.md` gets a line per item, `CHECKLIST.md` is ticked, and the phase is committed as `P<N>: <summary>` and tagged `fos-p<N>`. `scripts/fos/contract-check` runs `TestContract` alone. `scripts/fos/security-scan` runs gitleaks, govulncheck (0 reachable; its checked list is empty), `npm audit --omit=dev` in `web/`, `desktop/` and `services/content-lab/` (one reasoned entry: Content Lab's zod), and `mix hex.audit` in `optimal-engine/` (four reasoned entries until the vendored engine's lock is refreshed). 2.1 adds `node scripts/fos/firewall-gen.mjs --check` (the route firewall's contract list) and `node --test scripts/fos/compose-lint.test.mjs` (compose exposure). From 2.1 P1, `security-scan` with no arguments also runs the SEC-15 checks (`tools`, `firewall`, `tenancy`, `exposure`, `envmodes`, `zap`, `electron`, `semgrep`); see "Security scanners" below.

Never scan the working tree with gitleaks: it holds gitignored env files with real keys. Checked false positives go in `.gitleaksignore` with a reason.

### Security scanners (D30, W01-SEC-15)

Brody approved installing semgrep, OWASP ZAP, electronegativity and age on 2026-11-23 (SPEC D30). Each is pinned, and `scripts/fos/security-scan tools` fails when one is missing or at another version. The installs are the only network fetches: every scan runs offline (semgrep with `--metrics=off` and only the rules in `scripts/fos/semgrep/`, ZAP with `-silent`, electronegativity behind `scripts/fos/scan-offline.cjs`).

```sh
HOMEBREW_NO_AUTO_UPDATE=1 brew install semgrep age     # semgrep 1.186.0, age 1.3.2
brew pin semgrep age                                    # keep the pinned versions
brew install openjdk@25                                 # Java for ZAP (25.0.5.1 here)

# ZAP 2.17.0. The Homebrew cask `zap` was disabled on 2026-09-01 (it fails
# Gatekeeper), so this is the release's cross-platform package, checked
# against the SHA-256 GitHub publishes for it.
mkdir -p ~/.fos-tools/downloads && cd ~/.fos-tools/downloads
curl -fsSLO https://github.com/zaproxy/zaproxy/releases/download/v2.17.0/ZAP_2.17.0_Crossplatform.zip
echo "94c8f767b1c2e94f0db66b3ae56514d5e3f5a728ee1b6c798e0c8fe2d61fbff0  ZAP_2.17.0_Crossplatform.zip" | shasum -a 256 -c -
unzip -q ZAP_2.17.0_Crossplatform.zip -d ~/.fos-tools/     # ~/.fos-tools/ZAP_2.17.0/zap.sh

# electronegativity 1.10.3, in its own folder so it doesn't follow fnm's Node.
npm install --prefix ~/.fos-tools/electronegativity-1.10.3 --no-fund --no-audit @doyensec/electronegativity@1.10.3
```

Other locations: `FOS_ZAP_HOME`, `FOS_ZAP_JAVA_HOME`, `FOS_ELECTRONEGATIVITY`, `FOS_SEMGREP`. ZAP uses only the add-ons the 2.17.0 package bundles (passive rules `pscanrules-release-70`); no add-on is fetched.

What each SEC-15 check runs, all on loopback and thrown away after (`scripts/fos/security-scan <check>`):

| Check | What it does | Ports and data |
|---|---|---|
| `firewall` | `TestMountedRoutesMatchAllowList`, `TestRemovedUpstreamPathsAre404`, `TestFirewallReachableHandlers`, `TestParseHandlerName`; `firewall-gen.mjs --check` | the Go test database (`FOS_TEST_DB_PREFIX`, default `fos_secscan`) |
| `tenancy` | the upstream tenancy suite (W01-SEC-04a); "pending" until it lands in P7, and a failure if `fos21-p7` is tagged without it | as above |
| `exposure` | `TestNonLoopbackBindRefused`, `TestTrustedProxyConfig`, the compose lint's fixtures and both compose files | as above |
| `envmodes` | `env-modes.test.mjs`, then every key-bearing `.env*` in the tree must be 0600 (dev.sh refuses to start otherwise) | none |
| `zap` | a scratch Postgres cluster (initdb, the three logins from `db-roles`), a throwaway Redis, the Go server built from the tree in production mode, the web production build (served by Go once W15-04 lands, by `vite preview` until then), ZAP as a daemon; the contract's GET paths signed out and signed in, the spider; the BusinessOS desktop listener on the same server (`FOS_DESKTOP_DIR`, `FOS_DESKTOP_PORT`; its build made from a copy of `frontend/` in the temp folder, or `FOS_ZAP_DESKTOP_DIR`) with its pages, assets, API paths and spider; Canopy's `/canopy/` SPA on a second, local-mode server on the same database as the install operator (W13-04); then the passive alerts against `ZAP_ALLOW` | API 8897, web 8896, ZAP 8898, Postgres 25497, Redis 26397, desktop 8894, local-mode server 8893, a closed Canopy address 8892 (`FOS_ZAP_*_PORT`); never 5300, 5273, 8801, 4200, 25432 or 26379. `FOS_ZAP_KEEP=1` keeps the temp folder and logs |
| `electron` | electronegativity over `desktop/src` against `ELECTRON_ALLOW`; `npm run build:dev`; the Electron specs `smoke`, `permissions`, `deeplink-auth`, `security-prefs`, hidden, on the fixture, with the API on a closed port | none; Playwright output in `.run/security-scan/electron` (`FOS_SCAN_OUT`; gitignored) |
| `semgrep` | `semgrep --test scripts/fos/semgrep`, then the rules over `desktop/backend-go`, `desktop/src`, `web/src`, `services/content-lab/src` against `SEMGREP_IGNORE`; upstream handler findings only where the firewall lets a request reach them | the Go test database, for the reachable-handler split |

Gates run from a clean worktree at the commit under test, with their own `FOS_TEST_DB_PREFIX`. Commit with explicit paths (`git commit -m "…" -- <paths>`), never a plain `git commit` in a shared work tree.

### Go test databases

`fostest` builds a template database (`fos_test`) on the cluster with upstream's own boot path and every migration, and gives each test package a fresh clone (`fos_test_<package>`). Since 2.1 (W01-SEC-03f) tests use the three logins like the server: `fostest.DB` is the owner (seeding, catalog reads), `fostest.App` logs in as `fos_app` (every FounderOS `Deps`), `fostest.Upstream` as `bos_app` (upstream's auth middleware). Roles are cluster-wide: migration 220 makes `fos_app` a login and creates `bos_app` for every database on the cluster. The template is rebuilt when `schema.sql`, `auth_tables.go` or any migration changes. `FOS_TEST_DB_PREFIX` (pattern `^[a-z_][a-z0-9_]{0,30}$`) renames both, so two concurrent runs never drop each other's databases: a gate worktree used `fos_gate`, the worker e2e uses `fos_worker`. An unreachable database fails the tests; `FOS_TEST_SKIP_DB=1` skips them on purpose.

### Playwright

`npm run test:e2e` starts its own Vite on 5399 and mocks the API (`tests/e2e/mock-api.ts`). An unmocked call or a console error fails a test. Three projects run in order:
- `chromium`: everything else, in parallel (6 workers gave 491/491 three times running on 2026-11-23).
- `serial`: `knowledge-tree` and `home-first-paint`, one at a time.
- `perf`: every `*-perf.spec.ts`, one at a time, with the frame-rate limit off.

Dependencies always run first, so run one serial or perf file alone with `--no-deps`, for example `npx playwright test tests/e2e/knowledge-perf.spec.ts --no-deps`.

`FOS_E2E_PROD=1` asserts the budgets that hold only on a production build (Blueprint's long tasks; the dev build shows about three 90 ms tasks from React dev mode):

```sh
cd web && npm run build
FOS_WEB_PORT=5399 npx vite preview          # Playwright reuses a server already on its port
FOS_E2E_PROD=1 npx playwright test tests/e2e/blueprint-perf.spec.ts --no-deps
```

### Nothing visible

Brody's rule (2026-11-22): tests never show a window. Playwright runs headless. The Electron tests set `FOS_HIDE_WINDOW=1`, a temporary profile and home, and no global shortcuts. Never drive a visible browser or window to test. To show Brody the app, serve a production build (`cd web && npm run build && npx vite preview`), never the hot-reload dev server.

### Other suites

| Suite | Command |
|---|---|
| Desktop unit tests and types | `cd desktop && npm test && npm run lint` |
| Electron smoke | `cd desktop && npm run test:electron` (`FOS_SMOKE_TARGET=auto` loads the real web app on :5300 when it answers, else a fixture) |
| Packaged app | `cd desktop && npm run test:packaged`, after `npm run make`. With `FOS_PACKAGED_DATABASE_URL` set to a throwaway database it also runs the bundled server |
| Studio adapter | `cd workers/studio && uv run pytest` |
| Studio watcher | `cd workers/studio && go test ./...` |
| Worker end to end, against the real API and Postgres | `cd workers/studio/e2e && FOS_TEST_DB_PREFIX=fos_worker go test -tags=integration ./...` |
| Content Lab service | `cd services/content-lab && npm test` |

## Demo workspace

A separate workspace filled with a realistic business (Pinecrest), for filming and showing clients. It looks and behaves like a real business in use and never says what it is. It can't send, post, spend, charge or reach a real account. Media made with it should say elsewhere that the data is demo data. (W12, `spec/v2/workstreams/W12-demo.md`; the guarantee is in `docs/security/THREAT-MODEL.md`, "The demo workspace can't touch the real world".)

### Turning it on

1. The install must allow it: `FOS_DEMO_WORKSPACE=allow` in the server's environment (the packaged app's local env and `.env.example` set it; hosted installs keep it off). Without it the switch and its routes don't exist (404).
2. Sign in as the **owner** of a real workspace and open **Settings, Workspace**. The **Demo workspace** card is shown only to the owner, only in a real workspace.
3. Turn the switch on. A progress line shows each step; a standard world takes a few seconds (3.8 s on the test database).
4. When it says **Ready**, press **Open**. It switches to the Pinecrest workspace like any other workspace (the workspace switcher lists it too).

While it's on, the card shows its name, the world's date, **Open** and **Regenerate** (a fresh world). Turning the switch off asks first, then deletes the demo workspace and everything in it; real workspaces are not touched. Inside the demo workspace, Settings has no switch; its own Danger zone delete removes it the same way. The world moves on by itself: each day adds runs, leads, posts' views, burn and spend, and a server that was off catches up on up to 30 missed days.

### Settings

| Variable | Default | Meaning |
|---|---|---|
| `FOS_DEMO_WORKSPACE` | `off` | `allow` shows the switch to owners and mounts `/fos/settings/demo` |
| `FOS_DEMO_SEED` | random at creation, then stored | A fixed seed, for the same world every time |
| `FOS_DEMO_MEDIA_DIR` | unset | A folder of your own non-client clips (`.mp4`, `.mov`, `.m4v`) that the filming media pack cuts into the footage shoots; unset, the pack is screen tours only |
| `FOS_DEMO_MEDIA_PACK` | `.fos-data/demo-media/<world_version>` | Where the server looks for the filming media pack |

Before filming, review the names, domains and handles in `research/v2/demo/WORLD.md` (`node scripts/fos/demo/world-sheet.mjs --seed <seed>`).

### The filming media pack

`node scripts/fos/demo/build-media.mjs` (W12-14) records scripted tours of the demo workspace's own screens (Home, Studio, the library, Content Lab, Funnel, Agents, Brain, Usage, Compute) in headless Chromium from a production build, on a throwaway server of its own (its own test database, Redis and storage; `--port`, default 8958). It cuts each into a 1920 x 1080 and a 1080 x 1920 edit behind a title card drawn in the kit's fonts and colours, takes a poster and a thumbnail from each, and writes `.fos-data/demo-media/<world_version>/` with `manifest.json` (each item's id, kind, duration and sha256). ffmpeg runs one encode at a time at nice 15. The pack stays on this Mac and is never committed; its manifest is, at `desktop/backend-go/internal/founderos/demo/media/manifests/v<N>.json`. A demo workspace created after that uses the pack's clips and posters for its edits, styles and shoots, but only when every file hashes to the committed manifest; otherwise it keeps its generated fixture media. Rebuild the pack, and commit the new manifest, whenever the screens change before a shoot.

Inside the demo workspace every service the world uses shows Live under the world's own account names, whatever this install has set up, because they are all fakes there. Two things still come from the install itself: web push (Settings, Notifications shows Push only when `make fos-push-keys` has been run, as in a real workspace) and the Desktop and Canopy entries, which are hidden in the demo workspace.

### What it can't do

Every service client resolves per workspace: in the demo workspace each one is its fake, whatever keys the install has, and a guard in the one HTTP constructor refuses any connection outside this Mac from a demo scope. Machine tokens for it never authenticate. Upstream routes that would send or connect answer a realistic success without running. The Content Lab service holds the same line on its own: a workspace marked as the demo (by its world import, `npm run demo:import` in `services/content-lab`) never reaches Apify, Gemini, speech to text or the Radar's public sources.

### Proving it

`scripts/fos/demo/run-egress-suite.sh` (SEC-10) builds the server with a dial audit, gives every service a real-shaped canary key (and web push keys) with no fakes, puts the server, the Content Lab fork and the browser behind a proxy that records and refuses every outside connection, turns the demo workspace on, and runs `web/playwright.demo.config.ts`: the actions first (a chat, a spend approved, a render, a video posted, a computer started, Funnel's Push now, a Lab source, a brain dump, an invite, a connection), then the crawl of every route (`never-labelled.spec.ts`, `fills-every-module.spec.ts`). Then a second, bare pass: a server with no service keys at all (as the filming media pack's server runs) and the crawl alone, because the demo workspace must read the same with or without the install's keys (master §12 CR28). It fails on any recorded attempt from the demo workspace or any failed test, in either pass. `--control` runs it on a real workspace, which must record at least one attempt (no bare pass). `--bare` runs only the bare pass. `--hold` sets it all up, prints the suite's environment and serves until Ctrl-C, for working on the specs (with `--bare`, the bare server).

It never touches the running stack: its own database (prefix from `FOS_TEST_DB_PREFIX`), its own Redis, a web build in a temporary folder and the port in `FOS_DEMO_SUITE_PORT` (default 8874). `FOS_TEST_SERVER_BIN` and `FOS_GO_WEB_DIR` reuse a server build and a web build.

## Desktop app

- **Dev:** `make fos-dev` (without `FOS_HEADLESS`) builds Electron's main and preload bundles when stale and opens the app on `http://127.0.0.1:5300` against `http://127.0.0.1:8801`. Electron 45.4.1, Forge 8.0.1. The app runs no agent of its own: upstream's runner was never wired after W01-SEC-05a. Its unused 2.1 file, `desktop/src/main/agents/runner.ts`, was removed by S-H-18 in 2.2 P2 (SPEC CR50). Agent harnesses run only in Terminals, started by the install operator (see Terminals (2.2)).
- **Packaged:** `cd desktop && npm run make`. `premake` builds `web/` for production, the Go server for the host (`resources/bin/<platform>-<arch>/founderos-server`, CGO off) and an OptimalEngine release (`MIX_ENV=prod mix release optimal`, staged into `resources/engine/`), then Forge packages an **unsigned** macOS arm64 build: `desktop/out/FounderOS-darwin-arm64/FounderOS.app` (525 MB on 2026-11-23), a dmg (204 MB) and a zip (206 MB). None of it is committed. It needs Node 22+, Go, Elixir/Erlang and the Xcode tools. Full details: `docs/founderos/PACKAGING.md`.
- **Which API:** `FOUNDEROS_API_URL`, default the dev stack. With nothing answering, the app says "FounderOS can't reach its server at …".
- **Its own server is off by default**, because the server needs Postgres and the app doesn't bundle it. `FOUNDEROS_ENABLE_LOCAL_BACKEND=1` starts the bundled engine and `founderos-server`; put `DATABASE_URL` and the other server settings in `~/Library/Application Support/FounderOS/server/.env` (an app opened from Finder gets no shell env). A missing Postgres shows a dialog with the reason. The bundled engine always runs with auth on, with a per-install bootstrap key at `<userData>/optimal-engine/bootstrap_key`.
- **Packaged sign-in limit:** the app's origin `app://localhost` is cross-site to the API, so the browser sends the session cookie only when it's `SameSite=None; Secure`, which the backend sets only with `ENVIRONMENT=production`. Against the dev backend (`SameSite=Lax`) the packaged app reaches Sign in but can't stay signed in. Dev Electron isn't affected. It wasn't patched, because it's upstream core auth; it waits on a production-mode backend (SPEC Q1) or an approved change to upstream's cookie handling.
- **Signing and updates:** signing needs `APPLE_IDENTITY` (a Developer ID Application identity in the keychain); notarization also needs `APPLE_ID`, `APPLE_PASSWORD` (app-specific) and `APPLE_TEAM_ID`. Without them the build is unsigned and says so. An unsigned app runs on the Mac that built it; Gatekeeper blocks a downloaded copy elsewhere. Auto-update is off until `FOUNDEROS_UPDATE_URL` names a feed; `npm run release:metadata` writes `latest-mac.yml`. Signing waits on Apple credentials and updates on a feed (`BLOCKERS.md`, X32).
- **Icons** are neutral placeholders from `npm run generate:icons`; swap in the real logo when there is one.

## The BusinessOS desktop, the IDE and Canopy (W13)

Three things open from FounderOS with the same sign-in. Only the install operator (the first account on this install), in the FounderOS app on this Mac, gets a shell on this Mac: a browser tab, the phone or any other account never does (master D8, CR4). "Local operator" means all of: the server binds loopback, `ENVIRONMENT` isn't production, the request carries `X-FOS-Operator` equal to this launch's `FOS_OPERATOR_SECRET` (Electron main adds it; the page never holds it; `dev.sh` writes it to `.run/operator-secret` at 0600 each backend start), and the signed-in user is the install operator. The source address never counts, because Tailscale Serve's requests also arrive from `127.0.0.1`. `GET /api/v1/fos/local/operator` answers `{operator, reason}`.

### The desktop

- **Build:** `make fos-desktop` builds `frontend/` with `ELECTRON_BUILD=true VITE_FOS_SAME_ORIGIN=1` into `frontend/build`, then runs `scripts/fos/desktop-build-check` (fresh, no `localhost:8801`, `localhost:9190` or `/api/terminal/ws` in the bundle). Use `npx vite build`, not `npm run build` (its `prebuild` runs `npm ci` elsewhere). Stop upstream's Svelte dev server first: `vite build` writes the `frontend/.svelte-kit` it uses, and it holds port 5273.
- **Serve:** the Go server starts a second listener on `SERVER_HOST:FOS_DESKTOP_PORT` (`127.0.0.1:5273`) when `FOS_DESKTOP_DIR` holds the build. `make fos-dev` and `make fos-app` set it to `frontend/build` and rebuild it when a file under `frontend/src` is newer, unless `FOS_DESKTOP=off`, `frontend/` has no `node_modules`, or another program holds the port (`fos-status` says which). API paths on that port go to the same router (session, CSRF, the route firewall); the rest is the static build, which may frame itself (`X-Frame-Options: SAMEORIGIN`).
- **Open:** the sidebar's Desktop launcher, the command palette (Open Desktop), or `http://127.0.0.1:5273/window?open=terminal`. In the FounderOS app it opens its own window; in a browser, a tab.
- **What shows:** `GET /api/v1/fos/desktop/apps` lists the desktop's apps and shows one only when every upstream route it calls is mounted through the route firewall. In 2.1 that's the Terminal and Notes: the module windows that duplicate FounderOS (CRM, Tasks, Projects and the rest) are hidden, not shown broken (D24, CR5). The desktop's boot set (`GET /api/v1/osa/health`, `/osa/modes`) is remounted in `firewall/extras.go`.
- **Its Terminal:** in the FounderOS app's desktop window, Electron's PTY on this Mac (operator only). In a browser tab it says "This terminal runs in Compute." with an Open Compute link; it never opens upstream's `/api/terminal/ws`, which stays 404.
- **Switch it off:** Settings, modules, Desktop (the launcher), and `FOS_DESKTOP=off` (no build, no listener).

### The IDE (Compute's Terminal and Editor)

- `/compute/<id>` has Terminal and Editor tabs for every running cloud computer and sandbox (manager and up), on M06's exec stream and files routes; a stopped one offers Start (the spend gate and its confirm). Up to 5 terminal tabs. Saves send the file's `ETag` as `If-Match`; a file changed underneath answers 409 `file_changed` and the editor offers Reload or Overwrite.
- `/compute/this-mac` is the local operator's own Mac: Electron's PTY (the login shell if it's zsh, bash, sh or fish; `cwd` inside the home folder) and an editor rooted at the FounderOS home folder (2 MB text files, no delete). Absent everywhere else.
- The interactive terminal is the kit's `TerminalSession` (xterm, loaded lazily) and the editor is the kit's `CodeEditor` (Monaco, loaded lazily), both from kit v1.2.0 (L-W13-1 and L-W13-2, cleared 2026-11-25).

### Canopy

- **What it is:** `Miosa-osa/canopy` (Apache-2.0), vendored at a pinned commit in `services/canopy/` (`UPSTREAM`, `PATCHES.md`). A Phoenix backend on `127.0.0.1:9190` with its own database and login, reached only through the Go server at `/canopy`, its SPA served at `/canopy/`. Its terminals and agent runtimes run as you, on this Mac, so it's operator only.
- **Database:** `scripts/fos/canopy-db.sh` (idempotent) makes the `canopy_app` login (no superuser, no BYPASSRLS, member of nothing) and the `canopy` database with `vector`, on the dev Postgres (`:25432`), and takes CONNECT on FounderOS's database away from it. `--reset` drops Canopy's sessions; `--check` reports.
- **Run:** `make fos-canopy-dev` (database, build, backend on `127.0.0.1:9190` with `CANOPY_SHARED_SECRET` from `.env.fos`, and Canopy's own MIOSA path off); `make fos-canopy-verify` (`scripts/fos/canopy-verify`: the vendored tree, the patches, loopback only, 401 without the secret). The Go server needs `CANOPY_URL` and `CANOPY_SHARED_SECRET` in its environment (dev.sh passes them), and restarts to pick them up.
- **Set up:** in the FounderOS app, as the owner, Compute, Canopy, "Set up Canopy here". One workspace holds this Mac's Canopy; moving it means `canopy-db.sh --reset`.
- **The proxy:** a FounderOS session, local operator mode, the workspace that holds the instance, `Origin` and `Sec-Fetch-Site: same-origin` on every write and the socket, then Canopy's persistence core only (health, workspaces, sessions, runtimes, scrollback, live runs; the engine bridge, agents, issues, goals, governance, MIOSA and pushes to a remote answer 404). FounderOS's cookies and headers are stripped and the shared secret added.
- **Keys:** FounderOS Connections owns the runtime keys (the Anthropic key from the model provider connection; `OPENAI_API_KEY` and `GEMINI_API_KEY` from the server's environment) and pushes them to Canopy on start and when they change. Writing keys from Canopy's own screens answers "Keys are set in FounderOS Connections." Device-code sign-ins pass.
- **Switch it off:** Settings, modules, Canopy (the launcher), and `FOS_CANOPY=off`. A production or non-loopback server answers 404 on every `/canopy` path, and the hosted build (`-tags fos_hosted`) has none of it.

## Terminals (2.2)

The Terminals page and terminal windows on the canvas (`spec/v3/workstreams/T-terminals.md`). Local terminals, agent harnesses and the importer run only in local operator mode, in the FounderOS app on this Mac (SPEC run rule 7); a browser tab, the phone and a guest get cloud terminals at most.

- **The PTY daemon.** Electron main starts it on first need, after the operator check, on a pinned Node 22 runtime staged with the app (CR51; the Electron fuses don't change). Its socket is `FOS_PTY_DAEMON_SOCKET` (default `~/FounderOS/run/pty.sock`, mode 0600, in a 0700 folder; a symlinked or foreign-owned socket is refused), its token `~/FounderOS/run/pty.token` (0600) and its log `~/FounderOS/run/pty-daemon.log` (message types, session ids and exit codes only, never terminal bytes). It opens no TCP port.
- **Sessions outlive windows and the app.** Closing a terminal window docks it and the shell keeps running; quitting FounderOS leaves the daemon running, and the next launch reattaches every pane. An update hands each terminal to the new daemon with its shell's pid unchanged. A daemon with no sessions exits after 10 minutes.
- **Quit completely** (the app menu, and the Terminals More menu) ends every terminal, then the daemon.
- **Projects and workspaces.** A project is a git repo inside your home folder, tied to this Mac. Worktree workspaces go in `FOS_WORKTREES_DIR` (default `~/FounderOS/worktrees`, `<project>/<branch>`; it must be inside your home folder), scratch sessions in its `_sessions/` folder. Paths are shown only in the FounderOS app on the Mac they belong to.
- **Scripts.** A project's setup, teardown and run commands come from `.paradev/config.toml`, `.paradev/config.json` (with `config.local.json`), `.superset/config.json`, `orca.yaml` or `.paradev/setup.sh`, `teardown.sh` and `run.sh`, in that order. The Set up sheet lists every command with the file it came from; nothing runs until you approve it, and any change to the commands asks again.
- **Import from other tools.** Set up, Import from other tools reads Paradev (its CLI when signed in, `host.db`, `local.db`, `app-state.json`), Orca and other tools' worktree folders, read-only and by reference: nothing is copied, moved or deleted, and no script runs. `FOS_IMPORT_SOURCES` (default `paradev,orca,detector`) picks the sources. Token files, logs, cookies, `.env` files and Orca's settings are never opened. `scripts/fos/terminals/import-dry-run [--audit]` prints what the import would find on this Mac and every file it opened; keep its output in `.run/`, never commit it.
- **Agent harnesses.** `FOS_HARNESSES` is on in local operator mode and can only turn them off; it is forced off in the hosted build, on a non-loopback bind and in production. Claude Code, Codex and the rest run on your own sign-in, launched with their arguments as argv (never typed into a shell) and never with a flag that loosens their own permission checks. FounderOS never writes to their config folders.
- **Cloud terminals** run on a cloud computer over the exec stream, inside `tmux` when the machine has it so a dropped connection reattaches. Move to cloud needs the branch pushed and continues on it; it never moves a running process.

## Component library

Screens are drawn only with the FounderOS Glass library. It lives at `/Users/brodyglanville/projects/glassmorphic-components-founderos`; FounderOS never edits that repo. FounderOS is on `v1.2.0` (commit `e80c829`, 2026-11-25), 155 items, installed from its `public/r/` folder (the committed registry build) over v1.1.0 (`d20a7c8`, the same day) and v1.0.0 (`8428a19`, 2026-11-23). `web/fos-library.json` is the pin.

To install an item, from `web/`:

```sh
npx shadcn@latest add /Users/brodyglanville/projects/glassmorphic-components-founderos/public/r/<item>.json
```

`web/components.json` also maps `@glass` to that folder. While the library's `npm run dev` runs, `"@glass": "http://localhost:4400/r/{name}.json"` works with `npx shadcn add @glass/<item>`. Components land in `web/src/components/ui/<name>`, blocks in `web/src/components/<name>`.

- Answer no when the CLI offers to overwrite an installed shared item, unless you're upgrading it on purpose: v1.0.0 changed shared foundations (for example `use-reduced-motion`), and their dependants move together.
- Record every install in `web/fos-library.json` (tag, commit, date, items, files). `no-raw-colour` exempts only the library files listed there, `src/components/ui/**` and generated files.
- The pin: every item at v1.2.0 (`e80c829`), one version across the app since X33 step B (2026-11-23). An upgrade renders every item from the tag's `public/r` the way `shadcn add` writes them and records it in `fos-library.json`; kit files carry no FounderOS edits.
- v1.2.0 adds npm dependencies the kit items need: `@xterm/xterm`, `@xterm/addon-fit` (terminal-session), `monaco-editor` (code-editor) and `uqr` (qr-code). Monaco and xterm load lazily, never in the entry chunk.
- Behaviour changes by version and the props FounderOS asked for are in `docs/founderos/LIBRARY-NOTES.md`.

## Upstream

- **The remote:** `upstream` is `https://github.com/Miosa-osa/BusinessOS.git` with its push URL set to `DISABLED-founderos-never-pushes`. There's no `origin`, and nothing is pushed until Brody says so. The fork was seeded on 2026-11-22 from `upstream/main` `7b55da3` (BusinessOS's 2026-10-06 sync). A `git clone` of this repo gets an `origin` pointing at the source folder; to merge upstream from a clone, add the remote the same way:

  ```sh
  git remote add upstream https://github.com/Miosa-osa/BusinessOS.git
  git remote set-url --push upstream DISABLED-founderos-never-pushes
  ```

- **The 5 touch points in upstream core** (4 files, SPEC §4.2):
  1. `desktop/backend-go/internal/handlers/routes.go`: `founderos.RegisterRoutes(api, auth, founderos.Current())`.
  2. `desktop/backend-go/cmd/server/bootstrap.go`: one block, `founderos.Boot(...)` and the CSRF skipper.
  3. `internal/config`: untouched. FounderOS reads its settings in `internal/founderos/platform/config.go`.
  4. `desktop/backend-go/internal/middleware/cors.go`: `Idempotency-Key` and `Last-Event-ID` in the allowed headers.
  5. `desktop/backend-go/cmd/server/bootstrap.go` again: `founderos.RegisterJobs(worker.RegisterHandler)` in the job worker loop.
- **Other upstream files the fork changed,** where a merge can conflict: `.env.example`, `.gitignore`, `.gitleaksignore`, `AGENTS.md`, `SYSTEM.md`, `NOTICE`, `Makefile` (the `fos-*` targets), `scripts/dev-local.sh` (web origins, `FOS_WEB_PORT`), `scripts/smoke-packaged-primitives.sh`, `.github/workflows/desktop-release.yml`, `desktop/` (the Electron 45 upgrade, Forge config, main process, icons), `desktop/backend-go/go.mod` and `go.sum` (security bumps), `cmd/server/routes_security_test.go`, `internal/terminal/agent.go` and the Svelte terminal (permission-bypass flags removed), and all of `optimal-engine/`.
- **Merging upstream later:**

  ```sh
  git fetch upstream
  git log --oneline HEAD..upstream/main            # what's new
  git switch -c upstream-merge-<YYYY-MM-DD>
  git merge --no-ff upstream/main
  ```

  Keep each touch point to its one line or block. For `optimal-engine/`, keep the copy pinned in `optimal-engine/UPSTREAM` and update it from OptimalEngine's own repo, not from BusinessOS's older copy. Migrations are tracked by file name in `schema_migrations`, so an upstream migration numbered 165 or above doesn't collide with a `fos_` one by key, but check that the order still works; never edit or renumber an applied migration. Then run the whole phase gate and `scripts/fos/security-scan`, and commit on Brody's go. Never push.
- **Apache 2.0 obligations** (BusinessOS and OptimalEngine are both Apache 2.0; `LICENSE`, `NOTICE`, `optimal-engine/LICENSE`):
  - Give every recipient a copy of the licence.
  - Modified files carry a prominent notice that they were changed.
  - Keep every copyright, patent, trademark and attribution notice from the source.
  - Ship the `NOTICE` text with any distribution (a `NOTICE` file, the docs, or an about screen). Your own attribution lines may be added, as `NOTICE` already has ("FounderOS modifications copyright the FounderOS authors", SPEC Q10, and the CINTEL line).
  - The licence grants no right to BusinessOS's or MIOSA's names or marks beyond describing where the code came from.
  - Open on 2026-11-23: `NOTICE` says changed files are listed in `docs/founderos/CHANGES.md`, which doesn't exist; and the packaged app doesn't include `LICENSE` or `NOTICE` (Forge's `extraResource` lists only `bin`, `engine`, `icons` and migrations). Fix both before handing the app to anyone.
- Commits keep the session's attribution trailer (SPEC Q9); CONTRIBUTING's ban on agent co-author lines applies only to PRs sent upstream.

## Troubleshooting

Issues met during the build (from `BUILD-LOG.md`) and what the scripts do about them.

| Symptom | Cause | Fix |
|---|---|---|
| No `vector` extension, or the hint says `brew install postgresql@16` | Homebrew's pgvector builds only for Postgres 18 and 19; the hint is upstream's | `brew install postgresql@18 pgvector`; `BUSINESSOS_PG_BIN=/opt/homebrew/opt/postgresql@18/bin` (the `dev.sh` default) |
| "PostgreSQL data is version N but tools are …" | `.run/pgdata` was made by another major version | point `BUSINESSOS_PG_BIN` at the matching version, or move `.run/pgdata` aside to start blank |
| `make fos-status` shows `OptimalEngine auth: OFF`, or `dev-verify` fails "anonymous /api/health refused" | the engine was started by plain `make dev-local`, which runs it with auth off | `make fos-dev`; it restarts the engine with auth on |
| OE calls fail on `external_id`, `/api/read` or the bootstrap key | an engine older than `fa0668e` (BusinessOS's bundled copy was) | the vendor update is in; `dev.sh` restarts an engine whose version differs from `mix.exs` |
| "OptimalEngine did not become ready in 90s" | first compile, mostly `rocksdb` | `cd optimal-engine && mix deps.get && mix compile`, check `.run/optimal-engine.log`, rerun `make fos-dev` |
| A key or setting isn't picked up | it went in `.env.local` (Go never reads it), or the backend wasn't restarted | put it in `desktop/backend-go/.env`, then `bash scripts/fos/dev.sh restart` |
| `dev-verify` fails "MIOSA_API_KEY is unset (R5)" | the shell exports `MIOSA_API_KEY` | `unset MIOSA_API_KEY`; use `FOS_MIOSA_API_KEY` |
| Sign-in doesn't stick in the browser | the page is on `localhost` and the API on `127.0.0.1`, so the `SameSite=Lax` session cookie isn't sent | open `http://127.0.0.1:5300` |
| Packaged app can't stay signed in | dev cookies are `SameSite=Lax` and `app://localhost` is cross-site | known limit; use dev Electron, or a production-mode backend |
| An OAuth sign-in from the packaged app fails to return | upstream's callback refuses `founderos://` | M10's signed hand-off `/api/v1/fos/connections/oauth/done/<token>` opens `founderos://connections/<slug>`; for Google set `PRODUCTION_FRONTEND_URL` to `BASE_URL` |
| e2e specs fail only under parallel load (knowledge-tree, knowledge-perf, agent-sheet) | load-sensitive timing | they now run in the `serial` and `perf` projects with deterministic waits; rerun a file alone with `--no-deps` |
| Two Go test runs break each other's databases | same template name | a distinct `FOS_TEST_DB_PREFIX` per concurrent run (worker e2e: one per run) |
| A commit picked up someone else's staged files (`4c149d5`) | plain `git commit` in a shared index | commit with explicit paths: `git commit -m "…" -- <paths>` |
| HEAD didn't build for minutes during parallel commits (M07) | half-committed work from another builder | run gates from a clean worktree at a known commit |
| A committed migration was edited (194) | a builder changed it after commit | restore its committed text; put the change in a new migration from the coordinator range 210 to 219 |
| The build breaks on a temporary build tag | M08 hid unfinished files behind `//go:build m08wip` | `grep -rn "go:build m08wip" desktop/backend-go` must find nothing |
| `node scripts/fos/api-bundle.mjs` can't load `js-yaml` | it loads it from `web/node_modules` | `cd web && npm ci` |
| The first Go build in `desktop/backend-go` or `workers/studio` downloads a toolchain | `go.mod` pins `toolchain go1.26.12` | expected; offline machines need it fetched once |
| Media routes fail and the log says "media storage not available" | `FOS_STORAGE=s3` with a `FOS_S3_*` setting empty, or an endpoint with a path | Fill all four `FOS_S3_*` settings, or use `FOS_STORAGE=local` |
| Studio says the render pipeline is Not set up | `GLASSJAW_PIPELINE_SHA` isn't in the backend env | add `GLASSJAW_PIPELINE_SHA=974cc95` there |
| `build-bundle.sh`: "set FOS_STUDIO_BUNDLE_DIR (or FOS_STORAGE_DIR)" or "can't read … with gh" | no output folder, or `gh` lacks access to the private pipeline | pass the folder as above; `gh auth login` with access, or `--from-repo` |
| Worker routes answer 404 `not_a_studio_worker` | the machine lacks role `studio_worker` or a Studio profile | register it from Studio (both steps) |
| A revoked session still works for a few minutes | `REDIS_KEY_HMAC_SECRET` unset, so upstream's session cache isn't cleared | set it (the dev script generates one) |
| Settings refuses a new password ("at most 72 bytes") | bcrypt reads only 72 bytes, so M12 refuses rather than truncating | 72 bytes or fewer |
| A cloud action answers 409 `live_spend_off` | live spend is off (the default) | `FOS_LIVE_SPEND_OK=1` and a cap, only when you mean to spend |
| Dispatch to a sleeping computer answers 409 `not_live` | M05 doesn't wake computers yet | wake it in Compute first |
| A MIOSA webhook delivery is refused | the signature scheme is unverified | leave webhooks off; polling works |
| govulncheck reports GO-2026-4887 and GO-2026-4883 | Docker daemon advisories in `github.com/docker/docker` with no fixed version; this code is only a client | on `security-scan`'s checked list |
