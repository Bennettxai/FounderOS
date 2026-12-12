# Data map

FounderOS 2.1, W01-SEC-13 (research 06 §4.9). What data lives in which store, how it is tied to a workspace, and how export and delete reach it. "Gate B" marks what W01 §5.6 designs and 2.1 doesn't build.

## Stores

| Store | What it holds | Scoped by | Encrypted at rest |
|---|---|---|---|
| Postgres, `fos_*` tables | every FounderOS module's rows: agents, threads and messages, approvals, activity, Studio edits and footage index, Funnel, Content Lab lines and runs, usage ledger, budgets, departments, skills, Blueprint, demo flags | `workspace_id` under forced RLS on `fos_app` (`TestEveryFosTableHasForcedRLSAndPolicy`) | disk only; service keys and MFA secrets sealed with `TOKEN_ENCRYPTION_KEY` |
| Postgres, `fos_auth_*`, `fos_install_operator` | MFA factors and recovery codes, sign-in challenges, fresh sign-ins, the install operator | the user id, through definer functions; no app role reads them | MFA secrets sealed; codes and challenges as `sha256` |
| Postgres, `fos_security_events` | the security event log | workspace rows under RLS; account rows readable by no app role | disk only; append-only |
| Postgres, upstream tables | users, accounts (bcrypt), sessions (`sha256`), workspaces, members, invites, notifications, upstream OAuth tokens | upstream's own queries; only the allow-listed routes reach them | OAuth tokens sealed; others disk only |
| OptimalEngine (its data directory) | the Brain: ingested pages, notes, files, embeddings | one OptimalEngine workspace per FounderOS workspace, reached only with that workspace's scoped key | disk only |
| Content Lab (its Postgres) | scraped posts, creators, ideas, scripts, predictions | `settings.founderos_workspace_id` under RLS as `fos_internal` | disk only |
| Media storage (`FOS_STORAGE_DIR` locally, S3-compatible when hosted) | uploads, footage proxies, renders, posters, logos | key prefix `<workspace_id>/`; served only by signed, expiring links | disk or bucket encryption |
| MIOSA | cloud computers and sandboxes, their disks | tagged with the full workspace UUID (`fos-<uuid>-...`) | MIOSA's |
| Redis | session cache (HMAC'd keys), event fan-out, the auth limiter's counts | keys hashed; no workspace data at rest beyond events in flight | none; no persistence needed |
| Studio workers (Macs) | footage, renders in progress, `worker.json` (0600) | one workspace per token | the Mac's FileVault |
| Browser storage (web, phone) | persisted reads for offline use (IndexedDB, per user and workspace), the idea outbox, the workspace id, appearance | per user and workspace key; cleared on sign-out (`clearPersisted`) | the device's |
| Logs (Go server, Caddy) | requests without headers, cookies, tokens, keystrokes or media links | none | the host's |

## Export

| Data | Export today |
|---|---|
| Usage ledger | `GET /fos/usage/export` (CSV, admin, FreshAuth, a security event) |
| Studio tracker | `GET /fos/studio/tracker/export` (CSV or xlsx, FreshAuth, a security event) |
| Everything else per workspace | not built: a logical per-workspace export across Postgres, OptimalEngine, Content Lab and storage is Gate B (SEC-20). RLS makes the Postgres part a workspace-scoped dump |

## Delete

| When | What goes | What stays |
|---|---|---|
| Workspace delete (owner, FreshAuth) | its `fos_*` rows (cascade from `workspaces`), its demo workspace | `fos_security_events` rows (no cascade on purpose; unreadable once no one is a member); OptimalEngine, Content Lab, storage and MIOSA resources until Gate B's delete reaches them (SEC-20) |
| Demo teardown | every row of the demo workspace, its storage prefix and fake state (`TestDemoTeardownLeavesNothing`) | its security events |
| Account sessions | Settings, Security: one session, the others, or every one | |
| Password reset | every session of the account | |
| Backups | not built: continuous WAL archiving with point-in-time restore, quarterly drills and crypto-erasure by deleting a workspace's data key are Gate B (SEC-17, SEC-20). The one box ships `backup.sh` and `restore.sh` (age-encrypted dumps, `TestOneBoxBackupRestore`) | |
