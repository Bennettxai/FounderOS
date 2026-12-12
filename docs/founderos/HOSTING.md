# Hosting FounderOS

Nothing is deployed. Going live is Brody's call (SPEC D14), and this is the runbook for that day. D14 picked MIOSA, on the static MIOSA domain in his plan, so live desktops work inside FounderOS: `docs/founderos/HOSTING-MIOSA.md` is that recipe. This file is the one it adapts: **the one box**, FounderOS on any VM with Docker. Both use the same API image, the same env file and the same checks.

Everything here was built and proven on loopback (W15, `BUILD-LOG.md`). What still waits on you is at the end.

## What runs

One VM of about 2 vCPU and 4 GB (research 04 §5.3) runs `deploy/onebox/compose.yml`:

| Service | What it is | Reachable from |
|---|---|---|
| `proxy` | Caddy, TLS from Let's Encrypt (`deploy/onebox/Caddyfile`) | the internet, ports 80 and 443 only |
| `api` | the Go server built with `-tags fos_hosted`, serving the web app itself (`deploy/onebox/Dockerfile.api`) | the proxy |
| `oe` | OptimalEngine, auth on, SQLite on a volume | the API only |
| `postgres` | Postgres 16 with pgvector, three logins (the migrator `fos_migrator`, an ordinary owner, plus `bos_app` and `fos_app`), SCRAM | the API only, on an internal network |
| `redis` (profile, off) | shared rate limits and session cache | the API only |
| `contentlab` (profile, off) | Content Lab on its own database and login | the API only |

Media goes to an S3 bucket you bring (Cloudflare R2, S3 or B2). Backups are encrypted with `age` and go to the same bucket. Brody's Mac keeps running the Studio workers, which pull work from the hosted API.

## Before the day

You need, and only you can get:
- a domain, with `app.<domain>` free for FounderOS;
- a VM (any provider; Ubuntu 24.04 LTS is what these steps use);
- a bucket and an access key pair for it;
- an `age` key pair for backups (step 4 makes it);
- an Anthropic key and, for live desktops, a MIOSA key (each optional: without one the screen says Not configured).

## Day one

### 1. The VM

```sh
sudo apt-get update && sudo apt-get install -y ca-certificates curl git age nodejs
curl -fsSL https://get.docker.com | sudo sh       # Docker Engine with compose v2
sudo git clone https://github.com/brodyautomates/FounderOS-2.0 /opt/founderos
```

The repo is private: clone it with a deploy key or a fine-grained token that can only read it. `/opt/founderos` is where `deploy/onebox/backup/fos-backup.service` expects it.

### 2. DNS

Point `app.<domain>` at the VM: an A record (and AAAA if it has IPv6). Caddy gets the certificate on first start, so DNS must resolve before step 8.

### 3. The host firewall

Only 80 and 443 are open to the world, and SSH only from you:

```sh
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow from <your IP> to any port 22 proto tcp
sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
sudo ufw enable
```

Docker writes its own rules for published ports, so the compose file is the real gate: only `proxy` publishes anything (`scripts/fos/onebox-lint.mjs`, rule `only-proxy-publishes`). Also close every other port in the provider's own firewall.

### 4. The env file

It lives outside the repo, readable by root only:

```sh
sudo install -d -m 700 /etc/founderos
sudo install -m 600 /opt/founderos/deploy/onebox/onebox.env.example /etc/founderos/onebox.env
sudo nano /etc/founderos/onebox.env
```

Fill it as `deploy/onebox/onebox.env.example` says:
- `FOS_DOMAIN` is `app.<domain>`; `FOS_TLS` is the email Let's Encrypt writes to.
- `BASE_URL`, `APP_URL`, `FOUNDEROS_API_URL` and `FOS_WORKER_PUBLIC_URL` are all `https://app.<domain>`. `ALLOWED_ORIGINS` is exactly that origin. Add `,app://localhost` only while someone still uses a packaged app older than 2.1.
- `SECRET_KEY`, `REDIS_KEY_HMAC_SECRET`, `INTERNAL_API_SECRET`, `WEBHOOK_SIGNING_SECRET`, `OE_CONNECTOR_KEY`: `openssl rand -hex 32` each. `TOKEN_ENCRYPTION_KEY`: `openssl rand -base64 32`. Never reuse one, and keep `TOKEN_ENCRYPTION_KEY` in the password manager: without it the stored integration tokens can't be read.
- `POSTGRES_PASSWORD`: `openssl rand -hex 24`, the superuser's, used only by the init scripts and `backup.sh` over the container's socket. The three database URLs use the host `postgres` and the database `founderos`: `MIGRATE_DATABASE_URL` logs in as `fos_migrator`, `DATABASE_URL` as `bos_app` and `FOS_DATABASE_URL` as `fos_app`, each with its own `openssl rand -hex 24` (never `POSTGRES_PASSWORD`). When the database is first created, `deploy/onebox/postgres/init/02-roles.sh` (the one step that runs as the superuser) makes the three logins with the passwords in these URLs and gives `fos_migrator` the database; the server then migrates as that ordinary owner, never as a superuser.
- `OPTIMAL_BOOTSTRAP_KEY`: `echo "oe_$(openssl rand -hex 12)_$(openssl rand -hex 24)"`.
- `FOS_STORAGE=s3` and the bucket's `FOS_S3_ENDPOINT` (an https origin, no path), `FOS_S3_BUCKET`, `FOS_S3_KEY`, `FOS_S3_SECRET`, plus `FOS_S3_REGION` (`auto` for R2).
- Backups: on your Mac, `age-keygen -o founderos-backup.key`. Put the private key file in the password manager and delete it from the Mac (Q-W15-4). Put its public line (`age1...`) in `FOS_BACKUP_AGE_RECIPIENT`. The private key never goes on the box, except for a restore (step 12).
- Leave `FOS_FAKES` and upstream's `MIOSA_API_KEY` out. FounderOS reads `FOS_MIOSA_API_KEY`.

### 5. Check it

```sh
sudo node /opt/founderos/scripts/fos/onebox-preflight /etc/founderos/onebox.env
```

It refuses a file wider than mode 600, a missing or short key, a placeholder, a URL that isn't https on `FOS_DOMAIN`, a second allowed origin, sign-up other than `invite`, fakes, upstream's MIOSA key, the container manager, and a bad database URL, and it never prints a value. Fix what it names; run it until it says ok. The server checks the same things again at boot (`hosting.CheckProduction`) and refuses to start on them.

On your Mac, `node scripts/fos/onebox-lint.mjs` checks the recipe itself (it needs `cd web && npm ci` once, for its YAML reader, and Caddy for `caddy validate`).

### 6. The container smoke, on the box

```sh
cd /opt/founderos && sudo deploy/onebox/smoke.sh
```

It builds the images, starts the whole stack bound to 127.0.0.1 with Caddy's own local CA and a throwaway bucket, and runs the loopback probes: health, the page's CSP, one HSTS header, Secure cookies, the invite-only sign-up, the per-IP limit under a spoofed `X-Forwarded-For`, a foreign WebSocket origin refused, the removed and mobile routes 404, the event stream unbuffered, OptimalEngine refusing anonymous calls, Postgres 16 with its extensions, and no secret in the logs. It removes everything it made. This is the first run on Postgres 16 (this Mac's is 18), so run it before the first user and after every image update. It must exit 0.

### 7. Start it

```sh
cd /opt/founderos
sudo docker compose --env-file /etc/founderos/onebox.env -f deploy/onebox/compose.yml up -d --build
sudo docker compose -f deploy/onebox/compose.yml ps          # every service healthy
curl -sI https://app.<domain>/health                          # HTTP/2 200
```

The first boot runs every migration (about a minute). Content Lab and Redis stay off; see "Profiles".

### 8. The first owner, then invites

Open `https://app.<domain>` and create your account. The first account on an empty install signs up freely and becomes the install operator; every later one needs an invite (`FOS_SIGNUP=invite`). Invite people from Settings, People: each link is shown once, works once, and can be tied to an email.

### 9. The packaged app

Open FounderOS. With no server on this Mac it shows "FounderOS can't reach your server". Under "Connect to another server", enter `https://app.<domain>`, press Test, then Save and connect. The address is kept in the app's `server.json` (mode 600) and used on every launch. `FOUNDEROS_API_URL`, when set, wins over it. Plain http is refused for anything but this Mac.

### 10. The phone

Open `https://app.<domain>` in Safari, sign in, then Share, Add to Home Screen (the PWA, W14). Until the domain is live, the phone reaches Brody's Mac over Tailscale Serve (D10, W14).

### 11. Studio workers

On each Mac that renders, set the worker's `FOUNDEROS_API_URL` to `https://app.<domain>` and give it a worker token from Compute, Add a Mac. The workers pull work, so nothing calls into the Mac. `FOS_WORKER_PUBLIC_URL` on the box (step 4) is the address cloud workers are told to reach FounderOS on.

### 12. Backups and a restore test

Install the nightly timer (03:30 UTC):

```sh
sudo cp /opt/founderos/deploy/onebox/backup/fos-backup.service /opt/founderos/deploy/onebox/backup/fos-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now fos-backup.timer
sudo systemctl start fos-backup.service && journalctl -u fos-backup.service -n 20
```

`deploy/onebox/backup/backup.sh` dumps `founderos` (and `fos_cintel` with Content Lab on), encrypts it with `age` to `FOS_BACKUP_AGE_RECIPIENT` and uploads it under `backups/` in the bucket. In the bucket's settings, add a lifecycle rule that deletes objects under `backups/` after 30 days.

OptimalEngine's volume isn't in the dump: turn on the provider's nightly volume snapshots for the VM (Q-W15-3).

Once a month, prove a restore. Copy the age key from the password manager to the box, then:

```sh
sudo FOS_ENV_FILE=/etc/founderos/onebox.env /opt/founderos/deploy/onebox/backup/restore.sh --identity /root/founderos-backup.key --into founderos_restore_test
sudo docker compose -f /opt/founderos/deploy/onebox/compose.yml exec -u postgres postgres psql -c 'DROP DATABASE founderos_restore_test'
sudo shred -u /root/founderos-backup.key
```

`restore.sh` restores into a new database and never touches the live one; it gives the new database to `fos_migrator`, as the live one is, and prints the migration count it restored. To recover for real: stop `api`, restore into a new name, rename the live database aside and the restored one to `founderos`, start `api`.

### Profiles

- `redis`: at one API instance the limits hold per process, so the box runs without it. To turn it on, add `REDIS_PASSWORD` and `REDIS_URL=redis://:<password>@redis:6379/0` to the env file and add `--profile redis` to `up`.
- `contentlab`: off until its schema dump exists (`BLOCKERS.md`, M03) and its advisories are clear (W01-SEC-08a). Then set `CINTEL_URL`, `CINTEL_INTERNAL_KEY`, `CINTEL_DATABASE_URL` and `CINTEL_INTERNAL_DB_URL` (the env template shows their shape) and add `--profile contentlab`. On a database that already exists, run `deploy/onebox/postgres/init/02-roles.sh` once by hand for the `fos_cintel` login.

### Updating the images

Every base image is pinned by digest. To update one: look up the new tag's digest, change it in `deploy/onebox/compose.yml` or `deploy/onebox/Dockerfile.api`, run `node scripts/fos/onebox-lint.mjs`, run `smoke.sh` on the box, then `up -d --build`. Automated image scanning and update PRs are Gate B (W01-SEC-21).

## How it's checked

| Check | What it proves |
|---|---|
| `node --test scripts/fos/onebox-lint.test.mjs` | the recipe keeps 20 rules (only the proxy publishes, images pinned by digest, no secret default, data network internal, OptimalEngine unpublished, production and release mode, the hosted bind, profiles off, health checks, env file outside the repo, the Go builder at the toolchain, the hosted tag, non-root, no env file copied, Caddy validates, one site, no second HSTS, media tokens redacted, these docs' variables and files real); each rule fails its own fixture |
| `node --test scripts/fos/onebox-preflight.test.mjs` | the preflight's 14 rules, each failing its own fixture |
| `go test ./internal/founderos/hosting -run TestProductionBootChecks` | the server refuses an unsafe production config at boot |
| `go test ./cmd/server -run TestHostedProfileHasNoHostShell` (also with `-tags fos_hosted`) | the real route table with the one-box env has no host shell or files |
| `go test -tags onebox ./internal/founderos/hosting -run 'TestOneBoxLoopback\|TestOneBoxBackupRestore'` | the whole topology on loopback, behind Caddy with this Caddyfile, and a backup restored |
| `go test ./internal/founderos/hosting -run TestMIOSARecipeDryRun` | live desktops embed under the MIOSA recipe's CSP (with MIOSA's fake) |
| `deploy/onebox/smoke.sh` | the same in containers, on Postgres 16 (needs Docker; not run yet) |

## What Gate A still needs before a customer

The box is fit for Brody and invited people he trusts. Before a paying customer:
- the pen test (W01-SEC-16, scope written in P9);
- the API's own access log redacting `/media/<token>` (W01-SEC-11c, P9; the proxy's log already does);
- shared auth limits in Redis for more than one instance (W01-SEC-06a, P9);
- the container smoke passing on the box (step 6);
- a consistent OptimalEngine backup (Q-W15-3);
- point-in-time restore and image scanning are Gate B (W01-SEC-20, SEC-21).

## Open questions

| # | Question | Default |
|---|---|---|
| Q-W15-1 (D14) | Where to host | MIOSA, on the static MIOSA domain (`docs/founderos/HOSTING-MIOSA.md`); the one box runs on any VM with Docker |
| Q-W15-2 | Managed Postgres instead of the container | the container on one box; managed at the first second instance or first customer |
| Q-W15-3 | A consistent OptimalEngine backup | the provider's volume snapshots; unverified |
| Q-W15-4 | Where the backup key lives | the password manager, never the box |
| Q-W15-5 | Content Lab's database | the same Postgres, its own database and login, once the schema dump exists |
