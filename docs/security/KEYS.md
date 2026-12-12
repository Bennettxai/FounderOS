# Keys

FounderOS 2.1, W01-SEC-13 (research 06 §4.6). Every key the system holds: where it lives, who can read it, and how to rotate it. Values never appear in git, logs or the web app; `security-scan gitleaks` and the log tests (`TestNoRequestHeaderLogging`, `TestTerminalInputNeverLogged`, `TestMediaTokenNotLogged`) hold that.

Where "env" is written: `desktop/backend-go/.env` and the repo root's `.env.fos` on the local stack (mode 0600, `scripts/fos/env-modes.mjs` refuses a wider mode at `dev.sh` start); `~/Library/Application Support/FounderOS/server/.env` for the packaged app's local server; the one box's env file (`deploy/onebox`, mode 0600) when hosted.

## Install keys

| Key | Protects | Who reads it | Rotate | When rotated, what breaks |
|---|---|---|---|---|
| `SECRET_KEY` | session cookie signatures (HMAC of the token) | the Go server | new value, restart | every signed-in session (people sign in again) |
| `FOS_MEDIA_KEY`, `FOS_MEDIA_KEY_PREVIOUS` | signed media links (`v2.<key id>...`) | the Go server | move the current value to `_PREVIOUS`, set a new one, restart; drop `_PREVIOUS` after 15 minutes (one link lifetime) | nothing, if `_PREVIOUS` is kept for one lifetime (`TestMediaLinkKeyRotation`) |
| `TOKEN_ENCRYPTION_KEY` | workspace service keys (`fos_workspace_secrets`, AES-256-GCM, AAD `workspace/slug/name`, `key_id`), MFA secrets (`fos_auth_factors`), upstream OAuth tokens | the Go server | not yet: rows carry `key_id = v1`, and a re-seal job for a second key id is Gate B (SEC-17, KMS envelope). Today a change makes every sealed value unreadable | every saved provider key and every MFA factor (people re-enter keys and set up two-step sign-in again) |
| `REDIS_KEY_HMAC_SECRET` | Redis session-cache keys (HMAC of the token) | the Go server | new value, restart | the session cache refills from Postgres; nobody is signed out |
| `MIGRATE_DATABASE_URL`, `DATABASE_URL`, `FOS_DATABASE_URL` | the migrator, `bos_app` and `fos_app` logins | the Go server (the migrator only at boot) | `scripts/fos/db-roles` (new passwords, env files rewritten at 0600), restart | nothing once restarted |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | the compose stack's services | compose, the Go server | change in the env file and in the service, restart both | nothing once both restart |
| `FOS_OPERATOR_SECRET` | local operator mode (host shell) | Electron main and the Go server only; never the renderer | generated per launch (`dev.sh` into `.run/` at 0600; Electron main for the packaged app) | nothing: a new launch, a new secret |
| `CANOPY_SHARED_SECRET` | the Canopy sidecar's link to the Go server | Electron main, the Go server, Canopy | generated per install; delete and restart to make a new one | Canopy restarts |
| `OPTIMAL_BOOTSTRAP_KEY` (`OPTIMAL_ENGINE_API_KEY`) | OptimalEngine's root key; mints per-workspace keys | the Go server, OptimalEngine | set a new token: OptimalEngine registers it and revokes the old one | nothing once both restart |
| `CINTEL_INTERNAL_KEY` | the Content Lab fork's `/internal/v1` | the Go server, Content Lab | new value in both env files, restart both | nothing once both restart; per-call signed tokens are Gate B (SEC-22) |
| `STRIPE_WEBHOOK_SECRET`, `FOS_MIOSA_WEBHOOK_SECRET` | webhook signatures | the Go server | the provider's dashboard, then the env | deliveries signed with the old secret fail until the env is updated |
| `FOS_PWA_PUSH_*` (mapped to upstream's `VAPID_*`) | Web Push | the Go server | `make fos-push-keys` rotates only on request | every phone's push subscription (they opt in again) |
| `GOOGLE_CLIENT_SECRET` and other OAuth client secrets | sign-in with Google, connection OAuth | the Go server | the provider's console, then the env | nothing once restarted |
| Install-wide provider keys (`ANTHROPIC_API_KEY`, `LLM_GATEWAY_KEY`, `FOS_MIOSA_API_KEY`, `APIFY_TOKEN`, ...) | the install's default accounts | the Go server; the Content Lab fork for its own | the provider's console, then the env or Connections | calls fail until replaced |
| `CLAUDE_CODE_OAUTH_TOKEN` | Studio's Claude access on a worker | the worker | `claude setup-token` on the worker | Studio runs until replaced; flagged not for distribution |

## Workspace keys

| Key | Where | Who reads it | Rotate |
|---|---|---|---|
| Provider keys saved in Connections | `fos_workspace_secrets`, sealed, only `last4` and metadata ever leave | the Go server inside the workspace's transaction (RLS) | replace in Connections (FreshAuth: a sign-in in the last 10 minutes); every save and delete is a security event |
| The workspace's OptimalEngine key | `fos_workspace_secrets` (`oe/workspace_key`), minted by the links job | the Go server | the links repair mints a new one; minting is a security event |
| Studio worker tokens | `fos_worker_tokens`, `sha256` only; the Mac's `worker.json` (0600) | the worker; the server compares hashes | remove and re-register the Mac; expiry and rotation are Gate B (SEC-23) |

## Account secrets

| Secret | Where | Notes |
|---|---|---|
| Passwords | upstream's `account.password`, bcrypt | reset by link (built from `APP_URL` only) |
| Session tokens | the cookie; `session.token` holds `sha256:<hex>` | sign out everywhere: Settings, Security |
| Password-reset tokens | the link; `verification.value` holds `sha256:<hex>`, one hour, one use | |
| MFA secrets | `fos_auth_factors`, sealed with `TOKEN_ENCRYPTION_KEY` and bound to the user id; no app role reads the table | turn off and set up again (FreshAuth) |
| Recovery codes | `fos_auth_recovery_codes`, `sha256` only, each once | new codes replace all ten (FreshAuth) |

## Release signing

Apple Developer ID signing and notarisation are blocked on credentials (BLOCKERS.md, X32). When they exist: hardware-backed, used only in CI, never on a laptop.
