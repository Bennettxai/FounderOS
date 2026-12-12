# S Security

Version 1.1, 2026-12-10, revised 2026-12-11 against SPEC §12 (CR40 to CR59) and CONTRACTS v1.1. Release FounderOS 2.2. Phases P0 (threat models), P1 (the local browser view's session, S-E-01 to S-E-03, which C-52 needs), P2 (harness and importer suites), P3 (the two dispatch suites, S-H-11 and S-H-12, which need A's dispatch), P4 (sharing suites), P6 (pen-test scope and docs). Migrations 350 to 354. Extends 2.1's W01 (`spec/v2/workstreams/W01-security.md`), `docs/security/THREAT-MODEL.md` and `SECURITY.md`; it changes none of W01's controls except where §13 says so.

Paths are relative to the repo root. `bgo/` is short for `desktop/backend-go/`. "S owns" a test means S writes it and the gate fails on it; the feature it tests belongs to C, M, T or A.

---

## 1. Purpose and done

2.2 adds three things that run code or show data to someone new:
1. **Local agent harnesses** (D45): Claude Code, Codex, OpenCode and the rest run in terminals on the owner's Mac, on the owner's own subscriptions. This reverses M05 §10 and the 2.1 "no local agent runner" line, so it needs its own threat model.
2. **The importer** (T): it reads other tools' state on the owner's Mac, and some of those files hold session cookies, tokens and account emails.
3. **Sharing** (M, D41, D48): a stranger with a link sees a space or one window, with live cursors, comments and some edits. No control.

S writes the threat model for each, owns the cross-cutting suites that prove them, extends the route firewall, the tenancy suites and the dependency gate to every 2.2 surface, and writes the pen-test scope that Muhammad's platform runs before sharing leaves one machine.

**Done when:**
- the three threat-model sections in `THREAT-MODEL.md` exist, and each row names a control and a test that passes in its phase gate;
- every S item below has its named test green in its phase gate, or a `BLOCKERS.md` row saying what it waits on;
- no `/api/v1/fos-share/**` route answers for a member cookie alone, and no member route answers for a guest cookie alone;
- no guest receives a non-shareable window, an operator-only local path, or a frame about a window outside its scope, under 10,000 random streams per gate;
- no share token, harness prompt, PTY byte or importer canary string appears in any log, record or frame captured by the gate;
- `docs/security/PENTEST-SCOPE-2.2.md` is written for Muhammad's platform (D41).

## 2. Owns and must not touch

**Owns (new unless marked):**

| Path | What |
|---|---|
| `spec/v3/workstreams/S-security.md` | This file |
| `desktop/src/main/security/**` | `bypass-flags.ts`, `binary-resolve.ts`, `harness-policy.ts` (cwd, argv, operator checks), `read-guard.ts`, `never-read.json`, `import-allow.json`, `browser-local.ts` (the local browser view's session and preferences), and a `*.test.ts` beside each; plus `pty-env.test.ts`, S-H-01's adversarial test of T-10's env module. The env module itself is T's `desktop/src/main/terminals/env.ts` (CR41: one module, not two). T and C call these; they never copy them |
| `desktop/tests/electron/s22-*.spec.ts`, `desktop/tests/fixtures/s22/**` | Electron suites and fixture homes (built at test time by `desktop/tests/fixtures/s22/build.ts`; no binary database is committed) |
| Every `s22_*_test.go` under `bgo/internal/founderos/**` and `bgo/cmd/server/` | Go suites, in external test packages, beside the code they attack |
| `bgo/internal/founderos/platform/testdata/s22-*` | The `fos_share` grant allowlist and other fixtures |
| `bgo/internal/founderos/security/harnesses.go` (+ test) | `HarnessesAllowed(cfg)`: the one answer to "may harnesses run here" |
| `bgo/internal/founderos/firewall/**` (from W01) | Allow-list extras and the removed-paths list for 2.2 |
| `bgo/internal/database/migrations/350_fos_*` to `354_fos_*` | §9 |
| `contracts/conformance/src/k5-share-sec.ts` | The [sec] checks of K5 (M owns `k5-share.ts`) |
| `web/tests/e2e/s22-*.spec.ts`, `web/tests/security/**` | Sharing e2e suites, the XSS corpus, the bundle check |
| `scripts/fos/security-scan` (modes `licences`, `ported`, `s22`), `scripts/fos/scan/{licences,ported,s22}.mjs` and their tests, `scripts/fos/share-log-scan.mjs`, `scripts/fos/s22-*.mjs`, `scripts/fos/ported-paths.json`, new `scripts/fos/semgrep/fos-*` rules (§7.4), `scripts/fos/security-docs-map.json`, `scripts/fos/firewall-gen.mjs` | Gate tooling |
| `docs/security/THREAT-MODEL.md`, `KEYS.md`, `DATA-MAP.md`, `PENTEST-SCOPE-2.2.md` (new), root `SECURITY.md` | Docs |

**Shared (same phase, through the named owner):**
- `bgo/internal/founderos/x30_policy_test.go`: S adds `flagMentions` rows for its own files only.
- `bgo/internal/founderos/platform/w01_roles_test.go`: S changes `TestRoleCatalog` for the one `fos_app` to `fos_share` membership (Q-M-3, §13).
- `desktop/src/main/terminal/local-pty.ts` (T): its `SECRET_ENV` denylist is replaced by T-10's `desktop/src/main/terminals/env.ts` (CR41). T makes the edit.
- `scripts/fos/db-roles` and the dev cluster's auth settings (M also touches `db-roles`, for `fos_share`): S-H-19 moves the dev Postgres to `scram-sha-256` (D59).
- T's daemon spawn, harness launcher and importer, C's local browser view, and M's socket origin checks call S's modules. The call sites are theirs; the modules and the tests are S's.
- `docs/founderos/SETUP.md`: S writes the rows for `FOS_HARNESSES` and the reach variables' security notes.

**Must not touch:** `web/src/canvas/**` and `bgo/internal/founderos/canvas/**` (C); `bgo/internal/founderos/{share,rooms,canvassync}/**` except `s22_*_test.go` files (M); T's daemon, workspace and importer code; `contracts/**` schemas and `spec/v3/CONTRACTS.md` (proposals only, §10); openapi fragments other workstreams own; upstream files; `glados-private`; any `.env` file; Brody's real `~/.paradev`, `~/orca`, `~/.claude` and `~/.codex` (the real-Mac import audit reads them only through the guard, S-I-12).

## 3. Threat model: harnesses on the owner's Mac (D45)

**The asset.** The owner's Mac and everything the owner's account can reach: files, SSH keys, the login Keychain (with prompts), browser profiles, cloud CLIs, the local FounderOS stack (API, Postgres, data folder), and every other terminal in the PTY daemon.

**The actor.** An agent inside a harness that has been prompt-injected (by a web page, a repo file, an issue, a pasted log, or a Conductor dispatch carrying outside text), or a harness binary that isn't the one the owner meant to run.

**The plain truth.** A harness runs as the owner. On macOS a same-user process can do what the owner can. FounderOS can't contain a determined agent; it can make sure it adds no new reach, never weakens the harness's own guard, and never lets anyone but the operator start one. The controls:

| # | Control | Items |
|---|---|---|
| H1 | **No FounderOS secret in a harness's environment.** The PTY env is built from an allowlist, never from `process.env`. The login shell re-reads the owner's own profile, so the owner's own keys still work; what the app itself carries (`FOS_OPERATOR_SECRET`, DSNs, `SECRET_KEY`, `TOKEN_ENCRYPTION_KEY`, the daemon token, `NODE_OPTIONS`, `ELECTRON_*`) never arrives | S-H-01, S-H-02 |
| H2 | **cwd is a realpath inside a registered place:** `FOS_WORKTREES_DIR` or an imported project's path on this machine. Never `$HOME` itself, `/`, `~/FounderOS/run`, `~/.ssh`, `~/Library` or a symlink that resolves outside | S-H-03 |
| H3 | **FounderOS never passes a flag that loosens a harness's own guard.** This covers the skip-permissions flag, the approval-bypass flag and the full-access sandbox value (the list `bypassFlag` in `x30_policy_test.go` holds), and any yolo-style alias. Refused at spawn, at preset save, and at import. FounderOS-seeded presets use each harness's guarded default (Codex with its workspace-write sandbox and on-request approvals; Claude Code with no permission-mode flag). What the owner types by hand in a shell is the owner's own act | S-H-04, S-H-05, S-I-07 |
| H4 | **Prompts are never typed into a shell.** A preset launch passes the binary and its arguments as positional parameters (`<shell> -l -c '"$@"; exec "$SHELL" -l' fos-harness <abs-bin> <args…>`), so `$(…)`, backticks, `;` and newlines in a prompt reach the harness as bytes, never as shell code | S-H-06 |
| H5 | **The binary is resolved, shown and pinned by place.** An absolute path from a fixed list of directories (`terminalPath()` without relative entries), never inside any worktree, project or cwd (no `node_modules/.bin`, no direnv-added path), owned by the owner or root, not group- or world-writable. The launch sheet shows the realpath. A changed realpath asks again. The sha256 is recorded for forensics, not enforced, because harnesses update themselves often (Q-S-1) | S-H-07 |
| H6 | **Operator only.** The launch IPC needs the sender check (W01-SEC-05e) and local operator mode (2.1 CR4). A non-operator window, an iframe and a demo workspace are refused | S-H-08 |
| H7 | **Never in the hosted build, never for guests.** `FOS_HARNESSES` can't be on outside local operator mode. The hosted Go build and the `/s` guest bundle contain no harness, daemon or importer code. No `fos-share` route can reach T's packages. A run that carries a guest's text can never dispatch to a local harness: refused, not approved | S-H-09, S-H-10, S-H-11 |
| H8 | **A tainted Conductor run asks first.** Dispatch to a local harness from a run that has read outside text (W01-SEC-09a) creates an approval; it is never auto-approved. An untainted run launches, and the harness's own prompts apply (Q-S-4) | S-H-12 |
| H9 | **Configs are never rewritten** (D45). `~/.claude`, `~/.codex`, `~/.config/opencode` and the rest are byte-identical after launch, resume and fork. Paradev's wrappers and hooks (`packages/agent-setup`) are never ported (`02` §2.5): they write into those configs and put scripts first on `PATH` | S-H-13, S-H-17 |
| H10 | **The daemon is not a side door.** Unix socket only (no TCP), in a 0700 folder owned by the owner, socket 0600, a 32-byte token in the `hello` compared in constant time, and the token never in a child's env. The renderer never touches the socket | S-H-15 |
| H11 | **Audit, without content.** Each launch and refusal writes a security event with the preset, binary realpath and sha256, workspace, initiator (owner or dispatch) and approval id. Never the prompt, the env or PTY bytes. Daemon and main logs carry no PTY input or output | S-H-14, S-H-16 |

**What stays open (written in `THREAT-MODEL.md` as known limits):**
- A same-user process can read the daemon's token file and connect, so an agent in terminal A could type into terminal B. The token stops other users and stray clients, not the owner's own processes (Q-S-2).
- The dev Postgres cluster accepts `trust` on loopback (W01 §6.2), so an agent can open `psql` as the migrator and read every workspace. S-H-19 moves it to `scram-sha-256` in P2, before harnesses ship (SPEC D59, Q-S-5).
- Env files at 0600 are readable by the owner's processes, so an agent can read `TOKEN_ENCRYPTION_KEY`. Same root cause as above.
- The harness's own guard is the main control once it runs. FounderOS's job is never to weaken it.

## 4. Threat model: the importer (T)

**The asset.** Credentials and private content in other tools' state: Paradev's `auth-token.enc`, `terminal-host.token`, `host/*/manifest.json` (holds `authToken`), `chat.db`, `resources.jsonl`, logs, `host_agent_configs.env_json`, `settings.agent_custom_definitions`; Orca's `settings` (`opencodeSessionCookie`, `codexManagedAccounts[]` with emails, `httpProxyUrl`), `sshTargets`, `orca-e2ee-keypair.json`, `daemon/*.token`, `Cookies`, `codex-accounts/`, `codex-runtime-home/`, `terminal-history/*/output.log`; Cursor's `state.vscdb` (never opened in 2.2, T Q-T-7); every `.env*` in a checkout (`02` §3, §5.2).

**The actor.** A bug that reads one field too many, a parse error that prints a snippet, a log line, a telemetry call, or a hostile repo whose config runs code when FounderOS touches it.

| # | Control | Items |
|---|---|---|
| I1 | **One door.** Every importer read goes through `read-guard.ts`, which holds an exact allowlist of relative paths per source and refuses anything else before `open`. Importer modules can't import `fs` or a SQLite driver directly (a semgrep rule) | S-I-01 |
| I2 | **The never-read list wins.** `never-read.json` is data; a path on it is refused even if someone adds it to the allowlist by mistake | S-I-02 |
| I3 | **Pick fields, never drop them.** A JSON source is parsed inside one function that returns only the allowlisted fields; the raw object never leaves it. A parse error is reported as `parse_error` (K10) with no message text, because V8's `SyntaxError` quotes the text around the error | S-I-04 |
| I4 | **Read-only SQLite.** `file:<path>?mode=ro`, `PRAGMA query_only=1`, explicit column lists (never `*`, never `env_json`), no checkpoint. The database, `-wal` and `-shm` files are byte-identical afterwards, even with Paradev running | S-I-05 |
| I5 | **Git runs no repo code.** `-c core.fsmonitor= -c core.hooksPath=/dev/null -c protocol.allow=never`, `GIT_CONFIG_NOSYSTEM=1`, the env allowlist, and only `worktree list --porcelain` and `rev-parse` | S-I-06 |
| I6 | **Paths are checked.** Realpath inside home, exists, is a git worktree. Presets with a bypass flag are skipped with reason `bypass_flag` | S-I-07 |
| I7 | **Main only, operator only.** The renderer gets a preview list over IPC, never a file. The hosted build has no importer | S-I-08, S-H-10 |
| I8 | **Imported scripts never run on import.** A project's setup and run scripts run only after the owner has seen the full command; a changed script asks again | S-I-09 |
| I9 | **The server refuses secret shapes in records**, whatever the client sends (K10) | S-I-10 |
| I10 | **The canary proves it.** Fixture homes put a unique canary string in every never-read path; the run must leave no trace of any of them anywhere | S-I-03, S-I-12 |

## 5. Threat model: sharing (M, D41, D48)

The design is M's (`M-multiplayer.md` §5). S's job is to attack it.

| Threat | Control (owner) | S test |
|---|---|---|
| Link leakage (paste, history, screenshot, forwarded mail) | Fragment token, hash at rest, mandatory expiry, identity by default for space and edit links, per-link revoke, live guest list (M) | S-SH-09, S-SH-12, S-SH-13 |
| Probing links | Unknown, expired, revoked and used-up all answer the same 404 in the same timing class; denial audit is written off the request path for every class, so a dead link costs no extra write | S-SH-10, S-SH-11 |
| Escalation (view to edit, guest to member, guest creating or rebinding a window, guest minting links) | Role checked per op; separate cookie and prefix; members only create, delete and rebind; `ref` immutable (M, C) | S-SH-02, S-SH-03 |
| Cross-tenant | `ws_id` from the link row; forced RLS; `fos_share` RESTRICTIVE policies (M) | S-SH-03, S-SH-08 |
| Sibling-window leak in a window share | Resolve-not-accept; projection deny by default; clipped presence; restrictive RLS (M) | S-SH-05, S-SH-06 |
| Operator-only local data reaching a guest (run rule 7) | Non-shareable kinds omitted; props projected through K2's `guest_props` allowlist (CP-S-1); machine paths never leave the owner's own screens | S-SH-06, S-SH-07 |
| XSS through titles, names, comments, chat, cells, notes, board text, URLs | Text rendering, sanitised markdown, http and https only, sandboxed iframes, strict CSP on `/s` (M, C) | S-SH-14, S-SH-15 |
| Cross-site WebSocket hijacking | `security/origins` on both canvas sockets; missing and `null` origins refused | S-SH-16 |
| Spend abuse (guest prompts, waking machines) | Prompting off by default; per-link cap through the spend gate; guests never start machines (M, A) | S-SH-17 |
| Denial of service | Redeem, code and socket limits; participant caps; slow consumers dropped (M) | S-SH-18 |
| Reach beyond the machine before a pen test | `FOS_SHARE_REACH` loopback default; `lan` and `any` need `FOS_SHARE_UNREVIEWED_OK=1` too, and the server won't start otherwise; peer address only, never forwarded headers; `Host` check against DNS rebinding (M, run rule 6) | S-SH-19 |
| A share route reaching a local terminal | Separate packages; an import-graph check | S-SH-20 |
| Revocation lag on MIOSA streams (D55) | View-only tokens, re-minted every 5 minutes, each expiring within 300 s of mint; a revoked guest gets no new one; interact tokens never minted for a guest (C's resolvers, C-90); without such tokens the kinds aren't shared (CR57) | S-SH-21 |
| Revocation on FounderOS's own sockets | Socket closed within 1 s; next HTTP request refused (M owns the timing tests) | S-SH-03 (refused request) |

**D55 in plain words.** Re-minting alone revokes nothing: a token already handed out lives until its own expiry. The 5-minute bound holds only when every minted view token expires within 300 s. If MIOSA can't mint a token that short, `computer` and `browser_cloud` windows aren't offered to guests until it can (CR57, Q-S-7).

## 6. Electron decisions

**The daemon socket** (`FOS_PTY_DAEMON_SOCKET`, default `~/FounderOS/run/pty.sock`):
- Main creates `~/FounderOS/run` with mode 0700 and refuses to start the daemon if the folder is a symlink, is owned by another uid, or is wider than 0700.
- The socket is 0600. A stale socket is replaced only when it is owned by the owner and nothing answers on it.
- The `hello` carries a 32-byte token from `~/FounderOS/run/pty.token` (0600), compared in constant time. A wrong or missing token closes the connection with no reply.
- The daemon opens no TCP socket. Only Electron main talks to it; the renderer reaches terminals through main's IPC.

**The local browser view** (`browser_local`, a `WebContentsView`; `03` §2.5). Decision: **its own persistent partition**, `persist:fos-local-browser`, not the app's session. Reason: the app's default session holds the FounderOS session cookie and carries main's `X-FOS-Operator` header injector (W01-SEC-07a). A page in a view on that session could ask main to put the operator secret on a request to the terminal routes. With its own partition:
- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, no preload, `webSecurity: true`;
- permission request and check handlers deny by default on that session, as W01-SEC-05d does on the app's;
- `onBeforeRequest` on that session cancels any request to the API origin, the web origin and the FounderOS ports;
- the operator-header injector is registered only on the app's session;
- navigation is `http:` and `https:` only; `window.open` stays in the view or goes to the system browser through W01-SEC-05f's check; downloads need a native save dialog;
- cookies persist across restarts (owners stay signed in to sites), and Settings has "Clear local browser data" (Q-S-3).

**The importer runs only in main** (I7), behind the sender check and operator mode.

## 7. Cross-cutting suites

### 7.1 Who writes which test
| Area | Writer |
|---|---|
| Threat models; tenancy for canvas and share routes; projection property test; `fos_share` database test; token hash, timing class and 50-way single-use race; log scans; XSS corpus; socket origins; spend abuse; rate-limit abuse; reach spoofing; the share-cannot-reach-terminal check; non-shareable kinds; `k5-share-sec.ts` | S |
| Env allowlist, bypass flags, binary resolution, argv-only launch, configs untouched, daemon socket and log checks, importer canary, never-read list, read-only SQLite, git hardening | S |
| Sync protocol, close codes, convergence, resume, revocation timing, presence clipping (functional), link lifecycle, uniform 404 and single-use (functional), the reach matrix, the multi-browser harness, the load test | M |
| Daemon survival (close, quit, update handoff), split panes, worktrees, port scanner, importer mapping and idempotency, preset launch and resume | T |
| Conductor dispatch and approvals (functional) | A |

### 7.2 Route firewall and route-table discovery
- `/api/v1/fos/**` is already allowed by prefix, so C's canvas routes and T's terminals routes need no new entry. Each lands with its tenancy case in the same commit (2.1 master §0.7).
- `/api/v1/fos-share/**` is a new prefix. It joins `firewall.Prefixes` only through `firewall-gen.mjs` reading `share.yaml`, so a route the contract doesn't declare stays 404.
- Upstream's `/workspaces/:id/desktop-spaces/:id/presence/ws` joins the removed-paths list (D47: upstream's canvas stays untouched and unreachable).
- The tenancy suite discovers `fos-share` routes from the gin table, as `TestTenancyCoversRouteTable` does for `/fos/`. A route with no case fails the suite.

### 7.3 Dependency gate for ported code
- `scripts/fos/ported-paths.json` lists every directory holding code ported from Paradev (`0d1dedac`) or Orca.
- Each ported file starts with a header naming the source repo, commit, original path and MIT, and has a row in `THIRD_PARTY_NOTICES.md` (run rule 2).
- `security-scan licences` reads the licence of every installed package in `web/`, `desktop/`, `contracts/conformance/` and the daemon's package. Allowed: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense. Anything else, or unknown, fails unless listed in `LICENCE_ALLOW` with a reason.
- `security-scan npm` and `govulncheck` cover the new packages.

### 7.4 New semgrep rules
`fos-ts-importer-raw-fs` (an importer module importing `fs`, `node:fs` or a SQLite driver), `fos-ts-pty-env-spread` (`process.env` spread into a spawn env outside T's `desktop/src/main/terminals/env.ts`, CR41), `fos-ts-pty-typed-command` (launcher code writing a command string into PTY input), `fos-go-share-accepts-resource-id` (a `fos-share` handler reading `thread_id`, `ref_id`, `table_id` or `computer_id` from a request). Each has one positive and one negative fixture, as W01-SEC-15c's rules do.

## 8. Items

Go tests that need Postgres run under the X30 harness with `FOS_TEST_DB_PREFIX=s22`. Electron suites run with `FOS_HIDE_WINDOW=1` (run rule 4).

### 8.1 P0: threat models

| ID | Item | Phase | Test |
|---|---|---|---|
| S-TM-01 | Harness section in `THREAT-MODEL.md`: §3's asset, actor, controls H1 to H11, open risks | P0 | `node --test scripts/fos/s22-tm-check.test.mjs`: every row of the three new sections names a control and a test; a named test must exist in the repo from its phase's gate on (before that it reads "planned Pn") |
| S-TM-02 | Importer section: §4's assets, never-read list, I1 to I10 | P0 | same |
| S-TM-03 | Sharing section: §5's table, D55's bound, the reach rule | P0 | same |
| S-TM-04 | `security-docs-map.json` maps T's daemon, launcher and importer dirs, M's `share`, `rooms` and `canvassync`, C's browser view and S's own modules to `THREAT-MODEL.md`, so a change there without a threat-model edit fails | P0 | `node --test scripts/fos/security-docs-check.test.mjs` (new fixture diffs for each mapped dir) |

### 8.2 P2: harnesses

| ID | Item | Phase | Test |
|---|---|---|---|
| S-H-01 | **The adversarial test of T-10's env module** (`desktop/src/main/terminals/env.ts`; T builds it, SPEC CR41). The allowlist it must enforce: (`HOME`, `USER`, `LOGNAME`, `SHELL`, `PATH` from `terminalPath()`, `TERM`, `COLORTERM`, `LANG`, `LC_*`, `TMPDIR`, `SSH_AUTH_SOCK`, `__CF_USER_TEXT_ENCODING`, plus the workspace vars `FOUNDEROS_*`, `SUPERSET_*`, `PARADEV_*`). T-10 replaces `SECRET_ENV` in `local-pty.ts` | P2 | `desktop/src/main/security/pty-env.test.ts` (imports T-10's module): a parent env with 40 secret-shaped names (`DATABASE_URL`, `FOS_OPERATOR_SECRET`, `TOKEN_ENCRYPTION_KEY`, `AWS_SECRET_ACCESS_KEY`, `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE` and others) yields none of them; allowlisted names pass |
| S-H-02 | The daemon is spawned with the same allowlist, and its token is never in a child's env | P2 | `desktop/tests/electron/s22-harness.spec.ts › env`: a fake harness on the fixture `PATH` (`desktop/tests/fixtures/s22/bin/`) dumps its env; no canary value from main's env and no token appear |
| S-H-03 | cwd rule (H2) in `harness-policy.ts`, for daemon `open` and every launch | P2 | `harness-policy.test.ts › cwd`: home root, `/`, `~/FounderOS/run`, `~/.ssh`, `~/Library`, a symlink to `/etc` and an unregistered folder are refused; a worktree and an imported project path pass |
| S-H-04 | `bypass-flags.ts`: one list, refused at spawn and at preset save | P2 | `bypass-flags.test.ts` (every entry refused, in any argv position and as `--flag=value`); `go test ./internal/founderos -run TestBypassFlagListsAgree` (`s22_bypass_test.go`: the TS list and `x30_policy_test.go`'s regex match the same strings) |
| S-H-05 | FounderOS-seeded presets use each harness's guarded default | P2 | `harness-policy.test.ts › seeded presets` reads T's preset seed and checks each against a table of guarded defaults |
| S-H-06 | Argv-only launch (H4) | P2 | `s22-harness.spec.ts › prompt corpus`: 30 prompts with `$(…)`, backticks, `;`, `&&`, newlines, quotes and `\0` reach the fake harness byte-identical in argv; a marker file the payloads try to create never exists |
| S-H-07 | Binary resolution (H5); pins in migration 351 | P2 | `binary-resolve.test.ts`: a `claude` planted in a worktree's `node_modules/.bin`, in a relative `PATH` entry and in a world-writable folder is skipped; a changed realpath returns `needs_confirm`; `go test ./internal/founderos -run TestHarnessPinScopedToMachine` |
| S-H-08 | Operator gate on the launch IPC | P2 | `s22-harness.spec.ts › gate`: an iframe sender, a non-operator window and a demo workspace are refused, and no process starts |
| S-H-09 | `HarnessesAllowed`: off in production, under `fos_hosted`, on a non-loopback bind, or without operator mode; `FOS_HARNESSES=on` there logs a refusal and stays off | P2 | `go test ./internal/founderos/security -run TestHarnessesOffOutsideOperatorMode` (table of 6 cases) |
| S-H-10 | Hosted Go build and the `/s` bundle carry no harness, daemon or importer code | P2 | `go test ./internal/founderos -run TestHostedBuildHasNoHarnessOrImporter` (`s22_hosted_test.go`, `go list -tags fos_hosted -deps`, the pattern of `w13_hosted_test.go`); `web/tests/security/s22-bundles.test.ts` (the `/s` build's module graph has no `modules/terminals/**` and no `window.fos.local`) |
| S-H-11 | A run carrying a guest's text can't dispatch to a local harness. Needs A's dispatch, so it lands in P3; in P2, T-35 proves T's own boundary refuses a guest-rooted launch | P3 | `go test ./internal/founderos -run TestGuestRunNeverLaunchesLocalHarness` (`s22_harness_dispatch_test.go`: `dispatch.refused` with A's reason `guest` (A §3.6), no approval row, no launch request) |
| S-H-12 | A tainted Conductor run's dispatch to a local harness creates an approval. Needs A's dispatch, so it lands in P3 | P3 | same file, `TestTaintedDispatchToHarnessNeedsApproval` (auto-approve grant on; still an approval; nothing launches until decided) |
| S-H-13 | Configs untouched (H9) | P2 | `s22-harness.spec.ts › configs`: a fixture `HOME` with `.claude`, `.codex`, `.config/opencode`, `.gemini`; launch, resume and fork with fake harnesses; tree hashes equal; main's fs spy saw no write under them |
| S-H-14 | Audit (H11); actions added in migration 350 | P2 | `go test ./internal/founderos/security -run TestHarnessLaunchWritesSecurityEvent` (one row per launch and per refusal; `detail` has no `prompt`, `env` or `argv` key) |
| S-H-15 | Daemon socket (§6) | P2 | `desktop/tests/electron/s22-daemon.spec.ts`: folder 0700 and socket 0600 by `stat`; a symlinked or foreign-owned folder stops the daemon; no-token and wrong-token clients are closed; `lsof -a -p <pid> -iTCP` lists nothing |
| S-H-16 | No PTY bytes in logs | P2 | `s22-daemon.spec.ts › logs`: a marker typed in and printed out of a scripted session appears in no daemon, main or server log |
| S-H-17 | Paradev's wrappers, hooks, relay and tunnel are never ported | P2 | `node --test scripts/fos/scan/ported.test.mjs`: a ported-file header naming `packages/agent-setup`, `packages/host-service/src/tunnel` or `apps/relay` fails |
| S-H-18 | The unwired 2.1 print-mode runner (`desktop/src/main/agents/runner.ts`, imported by nothing) is deleted with its test and its `flagMentions` row (CR50, Q-S-8). T-52 corrects SETUP.md's sentence | P2 | `TestNoPermissionBypassFlags` green; `desktop/tests/s22-no-runner.test.ts` (no file under `desktop/src` spawns `claude` or `codex` outside T's launcher) |
| S-H-19 | The dev Postgres cluster moves from `trust` to `scram-sha-256` before harnesses ship (SPEC D59, Q-S-5): `make fos-dev` writes the new password into the local `.env`, and `SETUP.md` gives the one restart step | P2 | `node --test scripts/fos/s22-pg-auth.test.mjs` (the dev cluster's `pg_hba.conf` has no `trust` line, and a passwordless loopback connection as the migrator is refused) |

### 8.3 P2: importer

| ID | Item | Phase | Test |
|---|---|---|---|
| S-I-01 | `read-guard.ts` with per-source allowlists in `import-allow.json`; semgrep `fos-ts-importer-raw-fs` | P2 | `desktop/src/main/security/read-guard.test.ts`; `semgrep --test scripts/fos/semgrep/` |
| S-I-02 | `never-read.json` from `02` §3.1, §3.3, §5.2; it wins over the allowlist | P2 | `read-guard.test.ts › never-read wins` (each entry refused even when added to the allowlist; the two lists share no path) |
| S-I-03 | Canary homes: a unique canary in every never-read path and field (§4's list, including `env_json`, Orca's cookie, emails, proxy URL and SSH targets, a project's `.env.local`, Cursor's other keys) | P2 | `desktop/src/main/security/import-canary.test.ts` and `desktop/tests/electron/s22-import-canary.spec.ts`: after a full import no canary appears in records, preview IPC frames, Postgres rows, logs, telemetry or crash output, and the guard's audit lists no never-read path |
| S-I-04 | Field picking and silent parse errors (I3) | P2 | `desktop/src/main/security/import-canary.test.ts › corrupt json`: an `orca-data.json` with the canary next to the error offset yields `{reason: "parse_error"}` and no canary anywhere |
| S-I-05 | Read-only SQLite (I4) | P2 | `import-canary.test.ts › sqlite`: a fixture `host.db` with a live WAL keeps the sha256 of all three files; `desktop/src/main/security/import-sql.test.ts` checks every importer SQL string for explicit columns and no `env_json` |
| S-I-06 | Git hardening (I5) | P2 | `import-canary.test.ts › git`: a fixture repo whose `core.fsmonitor` and `post-checkout` hook write a marker; the marker never appears |
| S-I-07 | Path checks and bypass-flag presets skipped (I6) | P2 | `import-canary.test.ts › paths and presets`: a worktree symlinked outside home, a missing path and a non-worktree are skipped with reasons; a preset carrying a bypass flag is skipped with `bypass_flag` |
| S-I-08 | Import IPC: main only, sender check, operator only | P2 | `s22-import-canary.spec.ts › gate` (iframe, non-operator window and demo workspace refused) |
| S-I-09 | Imported scripts need a confirmed hash before first run | P2 | `desktop/tests/electron/s22-import-canary.spec.ts › scripts need a confirmed hash` (T's `window.fos.term.scripts.run` with no approval, or with an approval for a different SHA-256, is refused and starts no process; T-27) |
| S-I-10 | Server-side refusal of secret shapes in K10 records | P2 | same file, `TestImportRecordsRefuseSecretShapes` (an email, `sk-…`, `ghp_…`, a JWT, a URL with userinfo, `ssh://` in any string field answers `invalid`) |
| S-I-11 | The never-read list and canary build are reusable by T's unit tests, so T never keeps its own copy | P2 | `read-guard.test.ts › single source` (T's importer imports `never-read.json` from S's module; a static check finds no second copy) |
| S-I-12 | The real-Mac audit for the P2 gate: Brody's import with the guard's audit on; every opened path is in the allowlist; never-read files keep their size and mtime; 18 projects and 98 workspaces found | P2 | T-47's `scripts/fos/terminals/import-dry-run --audit` exits 0 (one script, CR64); its report goes to `.run/` (machine paths, never committed) |

### 8.4 P1: Electron (C-52's `browser_local` ships in P1 and needs these)

| ID | Item | Phase | Test |
|---|---|---|---|
| S-E-01 | `browser-local.ts`: the partition and preferences of §6 | P1 | `desktop/src/main/security/browser-local.test.ts` (preferences, partition name, deny-by-default handlers) |
| S-E-02 | The view can't reach FounderOS: requests to the API, the web origin and FounderOS ports cancelled; no operator header; no FounderOS cookie in its jar | P1 | `desktop/tests/electron/s22-browser-local.spec.ts`: a page in the view fetches `/api/v1/fos/…` and `/api/terminal/…` on loopback; both cancelled; the jar has no session cookie |
| S-E-03 | Navigation `http:` and `https:` only; `window.open` and downloads as §6 | P1 | same spec (`file:`, `javascript:`, `data:` and a custom scheme refused; a download without a dialog writes nothing) |

### 8.5 P4: sharing

| ID | Item | Phase | Test |
|---|---|---|---|
| S-SH-01 | Firewall: `/api/v1/fos-share/**` generated from `share.yaml`; upstream's presence socket in the removed list | P4 | `go test ./cmd/server -run 'TestMountedRoutesMatchAllowList\|TestRemovedUpstreamPathsAre404'`; `node scripts/fos/firewall-gen.mjs --check` |
| S-SH-02 | Every `fos-share` route except redeem runs `RequireShareSession`; the public ones are listed with reasons | P4 | `go test ./internal/founderos -run TestShareRoutesRequireShareSession` (`s22_share_routes_test.go`, gin-table discovery) |
| S-SH-03 | Tenancy for share routes: A's link answers `not_found` on every B id; a window guest answers `not_found` on every sibling id; a view guest gets `forbidden` on every edit route and op; a guest cookie gets 401 on every member route; a revoked guest's next request is refused | P4 | `go test ./internal/founderos -run 'TestTenancyCoversShareRoutes\|TestShareTenancySuiteCatchesMissingCase'` (`s22_share_tenancy_test.go`; the second mounts an unguarded fake route and expects the suite to fail) |
| S-SH-04 | Tenancy for canvas member routes and the member socket (B's member on A's space and windows) | P4 | `TestTenancyCoversRouteTable` (cases added by C and M per route); `go test ./internal/founderos -run TestCanvasSocketTenancy` |
| S-SH-05 | Projection property test over `share.Project`: random `ops`, `pr`, `play`, `comment`, K6, K7, `approval.*` and unknown types against random scopes, with windows drawn from every K2 kind and from P's `web/tests/fixtures/apps/module-windows.json` (P-25) | P4 | `go test ./internal/founderos/share -run TestProjectionProperty` (`s22_projection_test.go`, `testing/quick`, 10,000 cases, seed logged) and `FuzzProjection` (60 s in the gate): no out-of-scope id, title, rect, ref or non-allowlisted props key; no non-shareable kind; no unknown type; no `approval.*`; window-guest presence only `u,v` in 0..1 with no `vp`, `sel` or `drag` |
| S-SH-06 | Non-shareable kinds never reach a guest: a space with one window per K2 kind | P4 | `go test ./internal/founderos -run TestNonShareableKindsNeverReachGuest`; `web/tests/e2e/s22-share-kinds.spec.ts` (`GET /space`, the welcome snapshot, ops, presence `sel` and `focus`, K6 and K7 streams, and `/windows/{id}/content` never show `terminal_local`, `browser_local`, `whatsapp` or `user_module`) |
| S-SH-07 | Operator-only local data never projected (run rule 7): worktree and repo paths, import records, harness pins, daemon session ids, `own_machine` fields | P4 | `go test ./internal/founderos -run TestLocalOnlyDataNeverReachesGuest` (canary paths seeded in T's rows; absent from every guest response and frame) |
| S-SH-08 | `fos_share` database role: NOLOGIN, NOINHERIT, no BYPASSRLS, member of nothing; grants equal `testdata/s22-share-grants.json`, which every migration that adds a `fos_share` grant (M 315, T 327, V 343, P 346, A and B as they add guest resolvers) updates in the same commit (CR64); migration 352 | P4 | `go test ./internal/founderos/platform -run 'TestShareRoleCatalog\|TestShareRoleGrantsMatchAllowList\|TestShareRoleSeesOnlyScope\|TestShareRoleEmptyScopeSeesNothing'` (raw `SELECT *` per readable table returns only the scoped window's rows; every other table is permission denied; `RESET ROLE` lands on `fos_app`) |
| S-SH-09 | Token at rest: only a 32-byte SHA-256; list routes never return a token; format `^fos_sh_[A-Za-z0-9_-]{43}$` | P4 | `go test ./internal/founderos/share -run TestShareTokenStoredOnlyAsHash` |
| S-SH-10 | Denial parity: unknown, expired, revoked and used-up give the same status, body and headers (minus `Date`), and their medians over 200 tries each are within 3 ms of the unknown class on loopback | P4 | `go test ./internal/founderos/share -run TestShareRedeemDenialParity` |
| S-SH-11 | Single-use race: 50 goroutines redeem one `max_uses: 1` link; exactly one succeeds | P4 | `go test ./internal/founderos/share -run TestShareSingleUseRace` |
| S-SH-12 | Log scan after a scripted share session (mint, redeem, identity, socket, prompt, revoke): no `fos_sh_`, no token body, no raw guest IP, and no email code outside M's one development `share.email_code` line under `FOS_SHARE_EMAIL=log`; under `smtp` that line fails the scan too (CR59) | P4 | `web/tests/e2e/s22-share-logs.spec.ts`, then `node scripts/fos/share-log-scan.mjs` over the API log, access log and browser consoles; `go test ./internal/founderos/share -run TestShareTokenNeverLogged` (slog capture) |
| S-SH-13 | `/s` strips the fragment before its first request; no request carries the token in a URL or `Referer`; `/s` answers with `Referrer-Policy: no-referrer`, `Cache-Control: no-store` and the CSP | P4 | `web/tests/e2e/s22-share-page.spec.ts` (full request log) |
| S-SH-14 | XSS corpus (≥ 60 payloads, `web/tests/security/xss-corpus.json`) into every guest-writable field (display name, comment, chat message, notes block, table cell, board text, embed URL) and the member fields guests see (space name, window titles) | P4 | `web/tests/e2e/s22-share-xss.spec.ts`: one owner and two guest headless contexts; fails on any dialog, on `window.__fosXss` being set, or on any `securitypolicyviolation` event |
| S-SH-15 | URL rules: guest `navigate` allows `http:` and `https:` only; `javascript:`, `data:`, `file:`, `blob:`, `vbscript:` and userinfo URLs refused server-side; same-origin embeds sandboxed without `allow-same-origin`; `referrerpolicy="no-referrer"` | P4 | `go test ./internal/founderos -run TestGuestNavigateSchemes`; `s22-share-xss.spec.ts › iframe attributes` |
| S-SH-16 | Both canvas sockets refuse a foreign, `null` or missing `Origin`; production refuses loopback and `app://localhost` unless in `ALLOWED_ORIGINS` | P4 | `go test ./internal/founderos -run TestCanvasSocketsRefuseForeignOrigin` (`s22_origin_test.go`); `web/tests/e2e/s22-share-origin.spec.ts` |
| S-SH-17 | Spend abuse: a link with prompting and a $0.50 cap, a fake model at $0.20 a call: two prompts run, the third gets `403` with reason `spend_cap` and no model call; prompting off gives `forbidden` and zero calls; a guest's content request for a stopped `computer` starts nothing | P4 | `go test ./internal/founderos -run 'TestGuestPromptSpendCapped\|TestGuestCannotWakeMachines'` (`s22_share_spend_test.go`; LLM and MIOSA fakes count calls) |
| S-SH-18 | Abuse limits: the 11th redeem a minute from one IP and the 31st on one link get `rate_limited`; the 6th code an hour per email is refused; failed redeems back off per IP; the 26th participant and the 11th guest on a link are refused; a socket over 60 frames a second closes with 4009 | P4 | `go test ./internal/founderos -run TestShareAbuseLimits` (`s22_share_limits_test.go`) |
| S-SH-19 | Reach spoofing (M owns the matrix): `X-Forwarded-For: 127.0.0.1`, `Forwarded` and `X-Real-IP` from a LAN peer refused; `::ffff:192.168.1.5` treated as LAN; a guest cookie minted on loopback replayed from a LAN peer refused; a `Host` of `evil.test` on loopback refused | P4 | `go test ./internal/founderos/share -run TestShareReachSpoofing` |
| S-SH-20 | Share routes can't reach a local shell: `go list -deps` of `share`, `rooms` and `canvassync` excludes `internal/terminal`, `internal/founderos/terminal`, `desktophost`, `canopy` and T's packages; every `fos-share` handler lives in `share` | P4 | `go test ./internal/founderos -run TestShareCannotReachLocalShell` |
| S-SH-21 | MIOSA tokens for guests (D55): view-only, `expires_at` ≤ mint + 300 s, a revoked guest gets no new token, no interact token ever | P4 | `go test ./internal/founderos -run TestGuestMiosaTokensViewOnlyAndShort` (MIOSA fake records each mint's mode and expiry) |
| S-SH-22 | `k5-share-sec.ts`: every K5 [sec] conformance check, black-box | P4 | `npx fos-conformance --base http://127.0.0.1:<port> --member <token> --profile contracts/conformance/profiles/founderos.json` (K0) passes the K5 [sec] group |

### 8.6 Cross-cutting gates

| ID | Item | Phase | Test |
|---|---|---|---|
| S-X-01 | `security-scan licences` (§7.3) | P2 | `node --test scripts/fos/scan/licences.test.mjs` (an AGPL fixture fails, an MIT fixture passes); `scripts/fos/security-scan licences` |
| S-X-02 | `security-scan ported`: headers, pinned commit, notices rows | P2 | `node --test scripts/fos/scan/ported.test.mjs` (a missing header, a wrong commit and a missing notices row each fail) |
| S-X-03 | `npm audit` and `govulncheck` cover `contracts/conformance/` and the daemon's package | P2 | `scripts/fos/security-scan npm` lists both directories in its report |
| S-X-04 | The four semgrep rules of §7.4 | P2 | `semgrep --test scripts/fos/semgrep/`; `scripts/fos/security-scan semgrep` |
| S-X-05 | `security-scan s22` runs every S suite due by the current phase and fails if one is skipped or missing | P2 | `node --test scripts/fos/scan/s22.test.mjs` |

### 8.7 P6: docs and the pen-test scope

| ID | Item | Phase | Test |
|---|---|---|---|
| S-D-01 | `THREAT-MODEL.md` final: §3 to §5 with built controls and test names; 2.2 rows in "Known gaps" | P6 | `node --test scripts/fos/s22-tm-check.test.mjs` (no "planned" row left) |
| S-D-02 | `SECURITY.md` for 2.2: sharing is local only and why, the reach settings, harnesses and the importer, and honest limits (no pen test of sharing, the MIOSA window, same-user trust on the Mac) | P6 | `s22-tm-check` checks the four limits are named |
| S-D-03 | `docs/security/PENTEST-SCOPE-2.2.md` for Muhammad's platform (§8.8) | P6 | `node --test scripts/fos/s22-pentest-scope-check.test.mjs` (the required headings; every K5 [sec] check and every S-SH ID named) |
| S-D-04 | `KEYS.md` rows (share token hashing, guest cookie, daemon token, `ip_hash` key) and `DATA-MAP.md` rows (share tables, harness pins, import records, local-only data) | P6 | `s22-tm-check` checks each row exists |

### 8.8 The pen-test scope (outline of S-D-03)
- **Who and when:** Muhammad's platform commissions it, against his hosted platform speaking the 2.2 contracts. Sharing beyond one machine (`FOS_SHARE_REACH` other than `loopback`) waits for a clean retest (D41).
- **Precondition:** his server passes the conformance suite's K3, K4 and K5 groups, including `k5-share-sec.ts`.
- **In scope:** link minting and redeem (enumeration, timing, single-use races, expiry); guest sessions and cookie scope; escalation (view to edit, guest to member, window rebind, link minting); cross-tenant ids on every guest route; sibling-window leaks through content routes, presence, snapshots and resume; projection bypass with unknown and malformed frames; XSS and CSP on `/s` and the owner's canvas; CSWSH on both sockets; spend abuse through guest prompts; rate limits and slow consumers; revocation timing on sockets and on MIOSA view tokens; reach and DNS rebinding; logs and proxies for tokens.
- **Out of scope:** harnesses, the daemon and the importer (operator-only on the owner's Mac, never hosted); guest control (D48, not built); MIOSA's own infrastructure; denial of service beyond the limits.
- **Accounts:** two workspaces, each with owner, admin, member; links of every scope and role; one prompting link with a $1 cap; fake providers only.
- **Back:** findings with severity, steps and fix; a list of what was sound; a retest letter. **Exit:** no open critical or high finding.

## 9. Data and migrations (350 to 354)

| Migration | Contents | Items |
|---|---|---|
| `350_fos_sec_events_22.sql` | Extends `fos_security_events.action` (migration 221) with `harness.launch`, `harness.refused`, `harness.pin_confirmed`, `import.run`, `import.refused`, `share.reach_refused`. Append-only as before | S-H-14 |
| `351_fos_harness_pins.sql` | `fos_harness_pins(id, workspace_id, machine_id references the own_machine row, preset_id, realpath, sha256, confirmed_by, confirmed_at)`, unique on `(workspace_id, machine_id, preset_id)`; `fos_apply_tenancy`; no grant to `fos_share`; tenancy seed | S-H-07 |
| `352_fos_share_grant_guard.sql` | After M's 315: `ALTER DEFAULT PRIVILEGES … REVOKE ALL ON TABLES FROM fos_share`, so a future table grants a guest nothing; an explicit `REVOKE ALL` from `fos_share` on `fos_workspace_secrets`, `fos_security_events`, `fos_harness_pins`, `fos_share_links`, `fos_share_sessions`, `fos_share_email_codes` and `fos_share_audit` | S-SH-08 |
| 353, 354 | Free for S fixes | |

## 10. Contract proposals (outcomes)

| # | Proposal | Outcome |
|---|---|---|
| CP-S-1 | K2: each kind entry gains `guest_props: string[]`; the projection drops every other props key | Accepted, merged in CONTRACTS v1.1 K2 |
| CP-S-2 | K5.3: "same timing class" means medians within 3 ms over 200 tries per class | Accepted, merged in CONTRACTS v1.1 K5.3 |
| CP-S-3 | K4 and K7: for every guest, presence entries and `dispatch.*` targets naming a window outside the visible set are removed [sec] | Accepted, merged in CONTRACTS v1.1 K4 (`sel`, `focus`, `drag` and `vp`) and K7 (guests get dispatch events only for in-scope windows, with CP-A5) |
| CP-S-4 | K5.5: `computer` and `browser_cloud` content carries `expires_at` ≤ mint + 300 s, view mode only [sec] | Accepted, merged in CONTRACTS v1.1 K5.5, with SPEC CR57 |
| CP-S-5 | K3: a missing `Origin` is refused like a foreign one [sec] | Accepted, merged in CONTRACTS v1.1 K3 |
| CP-S-6 | K10: `Preview.skipped[].reason` is an enum | Accepted, merged in CONTRACTS v1.1 K10 together with T's P-T-1. The merged values are `deleted`, `archived`, `detached`, `outside_home`, `not_git`, `bypass_flag`, `never_read` and `parse_error`; S builds to those (I3 and S-I-04 use `parse_error`) |

CP-M-9 (`code: forbidden, reason: share_reach` instead of a new `code`) is merged in the CONTRACTS v1.1 error rules and K5.9, and S builds to it.

## 11. Environment

| Variable | Rule | Items |
|---|---|---|
| `FOS_HARNESSES` | `on` only in local operator mode; production, `fos_hosted` or a non-loopback bind keep it off and log a refusal | S-H-09 |
| `FOS_SHARE_REACH`, `FOS_SHARE_UNREVIEWED_OK` | M's guard and matrix; S attacks it (S-SH-19). `lan` or `any` without the second variable stops the server at boot (CR47, run rule 6) | S-SH-19 |
| `FOS_PTY_DAEMON_SOCKET` | Its folder must be 0700 and owned by the owner, or the daemon won't start | S-H-15 |
| `LICENCE_ALLOW` | Reasoned exceptions for `security-scan licences`, as `NPM_ALLOW` is | S-X-01 |

## 12. Open questions

| # | Question | Default |
|---|---|---|
| Q-S-1 | Pin harness binaries by content hash, or by place? | By place (realpath, owner, not writable by others). Harnesses update themselves often, so a hash pin would ask every week and teach people to click yes. The sha256 is recorded in each launch event |
| Q-S-2 | Where does the daemon token live? | A 0600 file in the 0700 run folder. Move it to a Keychain item with an app-only access list once the app is signed (X32). Same-user processes stay inside the trust boundary either way, and the threat model says so |
| Q-S-3 | Does the local browser's partition keep cookies across restarts? | Yes (`persist:`), with "Clear local browser data" in Settings |
| Q-S-4 | Should every dispatch to a local harness ask, even from an untainted run? | No. Tainted runs ask (S-H-12); guest-origin runs are refused (S-H-11); untainted runs launch, and the harness's own prompts apply |
| Q-S-5 | The dev Postgres cluster trusts loopback, so an agent can open `psql`. Switch it to `scram-sha-256` in P2? | Yes, before harnesses ship (SPEC D59, S-H-19). `db-roles` already writes passwords into the DSNs. It touches Brody's running install, so it goes in the P2 notes with the one command to run |
| Q-S-6 | Who runs the sharing pen test? | Muhammad's platform, from S-D-03's scope, before sharing leaves one machine. 2.2 runs none (D41) |
| Q-S-7 | If MIOSA can't mint a view token that expires within 300 s? | `computer` and `browser_cloud` aren't offered to guests (the Share dialog says why), and `BLOCKERS.md` holds the supplier question with D55's. Settled by CR57 |
| Q-S-8 | Delete the unwired 2.1 runner (`desktop/src/main/agents/runner.ts`)? | Yes, in P2 (S-H-18). Nothing imports it, it spawns `claude` and `codex` outside T's launcher, and D46 gives harnesses one path. Settled by CR50 |
| Q-S-9 | A property-test library (`rapid`) for S-SH-05? | No. `testing/quick` and Go's native fuzzing, so the dependency gate gains nothing |
| Q-S-10 | Where does the XSS corpus come from? | Written in-repo by S (≥ 60 payloads by context: HTML text, attribute, URL, markdown, SVG, CSS), so no third-party licence comes with it |

## 13. Notes for the coordinator: conflicts found

1. **The 2.1 runner wasn't deleted.** `desktop/src/main/agents/runner.ts` is still in the tree, imported by nothing, while `SETUP.md` says it was deleted in W01-SEC-15c. **Settled by CR50:** S-H-18 deletes it in P2, and T-52 corrects `SETUP.md`.
2. **`fos_app` "member of no role"** conflicts with `SET LOCAL ROLE fos_share`. **Settled by CR48:** `fos_app` is granted `fos_share` with SET and without INHERIT, and S amends `TestRoleCatalog` to allow exactly that membership.
3. **`share_reach` isn't in K0's error `code` enum.** **Settled by CP-M-9, merged in the CONTRACTS v1.1 error rules and K5.9:** `code: forbidden, reason: share_reach`.
4. **Run rule 6 and Q-M-9 differ on `lan` without `FOS_SHARE_UNREVIEWED_OK`.** **Settled by CR47:** the server refuses to start.
5. **D55's 5-minute bound needs short-lived tokens,** not only re-minting (§5). **Settled by CR57**, tested by S-SH-21.
6. **2.1's env scrub is a five-name denylist** (`local-pty.ts:34`) over the whole `process.env`. **Settled by CR41:** T-10 replaces it with an allowlist in `desktop/src/main/terminals/env.ts`, and S-H-01 attacks it.
7. **`TestNoPermissionBypassFlags` scans every tracked file.** Any 2.2 file that names a bypass flag literally (S's `bypass-flags.ts`, its tests, T's import fixtures) needs a `flagMentions` row with a reason, or the gate fails. This spec names no flag literally for that reason. **:** `T-terminals.md` §3.9 names the flags literally, so it needs a `flagMentions` row or a rewording. **Settled by CR65:** no spec or doc spells a flag. S's `bypass-flags.ts`, its tests and T's import fixtures each get one `flagMentions` row in the commit that adds them.
8. **Overlap with M's §7.2** on uniform 404 and single-use. **Settled by CR56:** S writes the attack versions (timing class, the 50-way race), M keeps its functional ones.
9. **`/api/v1/fos-share/` isn't a firewall prefix today** (`firewall.Prefixes` lists four). Not a conflict: S-SH-01 adds it, generated from `share.yaml`.
10. **`FOS_SHARE_EMAIL=log` writes codes to the server log by design.** **Settled by CR59:** S-SH-12's scan allows M's one `share.email_code` line under `log` and fails on it under `smtp`.
