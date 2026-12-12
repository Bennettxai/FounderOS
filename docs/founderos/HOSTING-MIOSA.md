# Hosting FounderOS on MIOSA

D14 (settled 2026-11-23): FounderOS is hosted on MIOSA, on the static MIOSA domain in Brody's plan, so the live MIOSA desktops work inside it. This is the one box (`docs/founderos/HOSTING.md`) adapted to MIOSA. Nothing is deployed, and no MIOSA API was called with a real key: every fact below is from MIOSA's public docs, read on 2026-11-25, with the page it came from. Where the docs don't answer, the step says so, and `BLOCKERS.md` holds it until MIOSA or Brody does.

Waiting on Brody: the MIOSA plan's domain and `FOS_MIOSA_API_KEY` (`BLOCKERS.md`, W15-00).

## The shape

| One box | On MIOSA | Source |
|---|---|---|
| `proxy` (Caddy, Let's Encrypt) | MIOSA's own edge: it issues the certificate and terminates TLS | miosa.ai/docs/docker-host/domains ("Certificates are provisioned automatically once DNS propagates"); miosa.ai/docs/api-reference/custom-domains (Caddy on-demand TLS) |
| `api` (`deploy/onebox/Dockerfile.api`) | a Docker Host deployment: a server app artifact with a command, a port and a health check | miosa.ai/docs/docker-host/deployment-model; miosa.ai/docs/docker-host/overview |
| `postgres` | MIOSA managed Postgres, on a private address only the organization's deployments reach | miosa.ai/docs/data/postgres |
| the S3 bucket | the project's S3-compatible bucket, or one you bring | miosa.ai/docs/data/storage |
| `oe` | a second Docker Host deployment from `optimal-engine/deploy/Dockerfile.engine` | as `api` |
| the env file | the deployment's variables | miosa.ai/docs/data/postgres (`deployments.env.set`); miosa.ai/docs/services/variables |

## Steps

### 1. The domain

A deployment always answers on the managed name `https://<deployment_slug>.<organization_slug>.miosa.app`, and can add a custom domain (a CNAME for a subdomain; Developer plans include 3 exact custom domains) with the certificate issued automatically (miosa.ai/docs/docker-host/domains). Use the managed `miosa.app` name: MIOSA's desktop stream lets `*.miosa.app` and `*.miosa.ai` embed it by default, and a custom domain needs MIOSA's tenant config first (miosa.ai/docs/computers/embedding). That is why D14 picked the static domain. `TestMIOSARecipeDryRun` checks both halves.

### 2. The API deployment

Build the image from `deploy/onebox/Dockerfile.api` (the hosted build, the web app inside, non-root) and publish it as a Docker Host release: command `/app/server`, port `8080`, health check `/health` (miosa.ai/docs/docker-host/deployment-model). Releases run as containers on the workspace's Docker Host (same page). The public docs don't say which ports a release may expose or how a prebuilt image is pushed rather than built from a sandbox (`BLOCKERS.md`, W15-00).

### 3. Trusted proxy

MIOSA's edge sits in front of the deployment, so the API binds `0.0.0.0` in production and needs `FOS_TRUSTED_PROXIES` set to the edge's address range (W01-SEC-02a refuses to start otherwise). The public docs don't give that range. Until MIOSA does, set it to the container network's gateway once the deployment runs, so the per-IP limits key on the real client and a spoofed `X-Forwarded-For` is ignored (`BLOCKERS.md`).

### 4. Variables and secrets

Every name in `deploy/miosa/miosa.env.example` goes on the deployment with MIOSA's deployment env call (`miosa.deployments.env.set(deploymentId, {environment, vars})`, miosa.ai/docs/data/postgres). MIOSA keeps service variables sealed and shows only a masked preview (miosa.ai/docs/services/variables); a change marks the release for redeploy rather than changing it live (same page). Generate the keys exactly as `docs/founderos/HOSTING.md` step 4 says, and check a local copy first: `node scripts/fos/onebox-preflight <copy>` (mode 600, deleted after). The recipe fixes `FOS_CSP_FRAME_SRC=https://*.computer.miosa.ai`, the host MIOSA's embedding docs show for `desktop_url`.

### 5. Postgres

Create a managed database (`POST /api/v1/databases` with `"engine": "postgresql"`, then `GET /api/v1/databases/<id>/credentials` for the URL; miosa.ai/docs/data/postgres). Its address is private to the organization (same page). The docs list `vector` among the extensions allowed and refuse any other (same page), but don't name `pg_trgm` or `pgcrypto`, which the migrations need, and don't say whether the login may create roles, which the three logins of W01-SEC-03a need (`scripts/fos/db-roles` or `deploy/onebox/postgres/init/02-roles.sh`). Both are `BLOCKERS.md` rows. If either is missing, run the one box's Postgres 16 container on the Docker Host with a volume instead.

### 6. Media

The project bucket is S3-compatible, at `https://storage.miosa.app`, and MIOSA injects its name, endpoint and key pair as its own STORAGE_BUCKET, STORAGE_ENDPOINT, STORAGE_KEY_ID and STORAGE_KEY_SECRET (miosa.ai/docs/data/storage). FounderOS doesn't read those: copy them into `FOS_S3_BUCKET`, `FOS_S3_ENDPOINT`, `FOS_S3_KEY` and `FOS_S3_SECRET`. The same page records direct uploads of 5 MB working and 8 and 10 MB failing in its June 2026 smoke test, and a 1 GB default per project. Studio footage is larger than that, so until MIOSA confirms multipart uploads through its endpoint, bring your own bucket (R2), which the page also allows.

### 7. OptimalEngine

A second deployment from `optimal-engine/deploy/Dockerfile.engine` with auth on and `OPTIMAL_BOOTSTRAP_KEY`, reachable only from the API. Its SQLite store needs a disk that outlives a release. MIOSA's volumes are host-bound block devices attached to computers (miosa.ai/docs/data/volumes), and the docs don't say whether a Docker Host deployment can mount one. If it can't, run the engine with `OPTIMAL_STORE=postgres` on the managed database (`optimal-engine/config/runtime.exs`, Q-W15-3).

### 8. Live desktops

FounderOS mints the stream URL on its server (MIOSA: "Mint stream tickets on your backend", never a key in the page), and the page shows `desktop_url` in an iframe; URLs expire after an hour by default (miosa.ai/docs/computers/embedding). With the static domain, MIOSA's gateway already lets the page embed it (step 1), and the page's CSP lets only `*.computer.miosa.ai` frame in (step 4). The live checks of 2.0 §13.1 (the viewer origin and the embed) run once `FOS_MIOSA_API_KEY` exists, and their results go in `BUILD-LOG.md`.

### 9. Webhooks

MIOSA's two webhook pages disagree on the event names and the signature (`X-Miosa-Signature: sha256=<hex>` over the body on miosa.ai/docs/api-reference/webhooks; `Miosa-Signature: t=<unix>,v1=<hex>` over `<t>.<body>` with a 300 s window on miosa.ai/docs/integrations/webhooks). FounderOS's receiver stays marked unverified (M06-B17) and computer status keeps coming from polling until MIOSA confirms one. A hosted `BASE_URL` gives the receiver its public address.

### 10. Backups

Managed Postgres has on-demand backups and a restore that replaces the database's contents (miosa.ai/docs/data/postgres). Run one nightly, and keep the one box's encrypted dump as well (`deploy/onebox/backup/backup.sh`, pointed at the managed URL from a MIOSA computer), so a copy sits outside MIOSA under your own `age` key. Prove a restore monthly into a new database, as `docs/founderos/HOSTING.md` step 12 does.

### 11. Cost

Developer is $20 a month, and each plan's price comes back as usage; egress is $0.054 per GB with no free allowance; managed database disk is $0.162 per GiB-month; apps cost $21.915 per vCPU-month busy and $10.953 per GiB-month of memory used (miosa.ai/docs/pricing, prices as published). FounderOS spends nothing on MIOSA until `FOS_LIVE_SPEND_OK` and a cap allow it (SPEC run rule 3).

## The dry run

`go test ./internal/founderos/hosting -run TestMIOSARecipeDryRun` runs the recipe against FounderOS's MIOSA fake, in process, with no key and no network: it creates a computer, takes its embed URL, and checks that the page's CSP from `deploy/miosa/miosa.env.example` lets it frame in, that a foreign host is refused, that MIOSA's documented default embed origins cover the static `miosa.app` domain but not a custom one, and that the recipe's settings pass the production boot checks. The deployment, database and storage calls above aren't in the fake (FounderOS doesn't call them; Brody or a deploy script does), so they're checked against the docs only.

## What the public docs don't answer

Each is a `BLOCKERS.md` row under W15-00: the edge's address range for `FOS_TRUSTED_PROXIES`; the ports a release may expose and how a prebuilt image is published; `pg_trgm`, `pgcrypto` and role creation on managed Postgres; uploads over 5 MB to project storage; volumes on a Docker Host deployment; the webhook scheme; and, from Brody, the domain and `FOS_MIOSA_API_KEY`.
