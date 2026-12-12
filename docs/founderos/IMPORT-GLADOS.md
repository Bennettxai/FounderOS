# Importing the GladOS library (D21, W09)

`fos-import-glados` copies Brody's GladOS Studio library into one FounderOS workspace: styles and their versions (with each version's poster, loop and picker), training sources, the skills mirror, assets with their licenses, rules with their checks and history, ideas with their angle research and calendar places, and, on request, edits with their versions and notes. It never writes to GladOS: it reads a copy of the database and reads the Content Library on Drive.

Written 2026-11-24. Spec: `spec/v2/workstreams/W09-studio.md` §7. Decisions: D12, D21, D22, D23.

## What it guarantees

- **Read only.** The snapshot opens as `mode=ro` with `PRAGMA query_only = 1`, and every read passes a guard that lets through one `SELECT` and nothing else. It reads only the Studio tables (research 02 §1.1), never the CRM, finances or brand deals in the same file. It never writes under `--library`.
- **No live database.** A file with a non-empty `-wal` beside it is refused, so it can't read a torn copy of a running GladOS.
- **Never the frozen repo.** Anything under `~/projects/glados` is refused, and so is a file inside any git work tree unless that repo ignores it. FounderOS ignores `.import/`, which is where D21 puts the snapshot.
- **A dry run first.** Without `--apply` it writes only its own run row, with the report.
- **Re-runs are safe.** Every row gets a fixed id from its GladOS id. Running again with nothing changed writes nothing. A row changed only in GladOS is updated; a row changed in both is a conflict, kept as FounderOS has it unless `--prefer source`. A row deleted in FounderOS stays deleted.
- **Honest about files.** A row whose required file is missing is skipped and named, with every path tried. A missing poster or preview leaves the key empty, and the Library shows its "No preview" state. Nothing gets a placeholder.
- **Finals stay on Drive.** `04 Finals` (about 80 GB) is never copied: those files are linked by their Drive id and play once Google is connected in Connections. The rest of the Library (about 1.7 GB) is copied into FounderOS storage.
- **Only your workspace.** `--as` must be an owner or admin of `--workspace`. It logs in as `fos_app`, so row-level security applies to every write. A demo workspace is refused (D23).

## 1. Make the snapshot (on the Mac mini)

The snapshot is your whole GladOS database. Copy only the database file, never a backup folder: each `~/GladOS-Backups/<date>/` folder also holds `env.local.bak`, your credentials.

Either take last night's backup (it is already a `.backup` copy):

```sh
ls ~/GladOS-Backups/                       # the newest <date>
cp ~/GladOS-Backups/<date>/glados.db ~/glados-snapshot.db
```

or make a fresh one while GladOS runs (SQLite's backup API is consistent):

```sh
sqlite3 ~/projects/glados/data/glados.db ".backup '$HOME/glados-snapshot.db'"
```

Then note its checksum:

```sh
shasum -a 256 ~/glados-snapshot.db
```

## 2. Bring it to this Mac

Send `~/glados-snapshot.db` by AirDrop or a USB drive. On this Mac:

```sh
cd ~/projects/FounderOS-2.0
mkdir -p .import && chmod 700 .import
mv ~/Downloads/glados-snapshot.db .import/glados.db
chmod 600 .import/glados.db
shasum -a 256 .import/glados.db          # must match the mini's
git check-ignore -v .import/glados.db    # must print the .gitignore line
```

## 3. Find the workspace and your user id

With the local stack running (`make fos-dev`), the backend env has the logins:

```sh
cd ~/projects/FounderOS-2.0/desktop/backend-go
set -a; . ./.env; set +a                 # MIGRATE_DATABASE_URL, FOS_DATABASE_URL
psql "$MIGRATE_DATABASE_URL" -c "SELECT w.id, w.name FROM workspaces w ORDER BY w.created_at"
psql "$MIGRATE_DATABASE_URL" -c "SELECT id, email FROM \"user\" ORDER BY \"createdAt\""
```

Use your real workspace, not the demo one.

## 4. Build the command

```sh
cd ~/projects/FounderOS-2.0/desktop/backend-go
go build -o ../.import/fos-import-glados ./cmd/fos-import-glados
```

## 5. Dry run

`LIB` is the Content Library on Drive for desktop:

```sh
cd ~/projects/FounderOS-2.0
LIB="$HOME/Library/CloudStorage/GoogleDrive-<account>/Shared drives/BrodyAutomates/Content Library"
FOS_DATABASE_URL="$FOS_DATABASE_URL" .import/fos-import-glados \
  --sqlite .import/glados.db \
  --library "$LIB" \
  --workspace <workspace id> --as <your user id> \
  --report .import/report.json
```

Read `.import/report.md`. It lists, per entity, what is new, updated, the same, in conflict and skipped (and why); every value over a FounderOS limit (never cut); values outside FounderOS's sets; links FounderOS can't keep; missing, remapped and linked files; how much would be copied; and which Drive ids were found. It names your GladOS ids and Library paths, so it stays in `.import/`.

Exit codes: 0 nothing blocks an apply; 1 something does (the report's Blocking list: a value over a limit, an id FounderOS can't take), or the run failed; 2 it was refused (a live file, a path in a repo, a role, a demo workspace) or a flag is wrong. A blocked row is skipped by an apply and the rest imports; fix it in GladOS and run again to bring it in.

Edits are opt-in. Add `--with edits` to see how many would land in Needs you; edits in review or in edit that nobody touched for 14 days are set aside (`--set-aside-older-than 30d` to change it).

## 6. Apply

The same command with `--apply`:

```sh
FOS_DATABASE_URL="$FOS_DATABASE_URL" .import/fos-import-glados \
  --sqlite .import/glados.db --library "$LIB" \
  --workspace <workspace id> --as <your user id> \
  --report .import/report.json --apply
```

Open Library pages refresh by themselves. Admins see "From GladOS, imported {date}" in the Library header with the run's counts. The first worker skills sync replaces the imported skills mirror (D22).

## 7. Delete the snapshot

Once the Library looks right:

```sh
rm ~/projects/FounderOS-2.0/.import/glados.db ~/projects/FounderOS-2.0/.import/report.*
```

and on the mini, `rm ~/glados-snapshot.db`. The import keeps every GladOS id in FounderOS (`fos_import_items`), so a later re-run with a new snapshot still lines up.

## Flags

| Flag | Default | What |
|---|---|---|
| `--sqlite` | required | the snapshot |
| `--library` | none | the Content Library; without it `--media none` |
| `--workspace`, `--as` | required | the workspace, and an owner or admin of it |
| `--media` | `copy` | `copy` the Library and link `04 Finals`; `link` everything to Drive; `none` rows only (rows that need a file are skipped) |
| `--only` | `skills,styles,assets,rules,ideas` | the entities; `usage` joins once W04 registers it |
| `--with` | none | `edits` |
| `--set-aside-older-than` | `14d` | with `--with edits` |
| `--prefer` | `founderos` | who wins when a row changed in both |
| `--report` | none | writes the JSON report here and markdown beside it |
| `--apply` | off | without it, a dry run |
