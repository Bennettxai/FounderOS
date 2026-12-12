# Packaging the desktop app (X32)

`npm run make` in `desktop/` builds an unsigned macOS arm64 FounderOS:

| Output | Path |
|---|---|
| App | `desktop/out/FounderOS-darwin-arm64/FounderOS.app` |
| DMG | `desktop/out/make/dmg/arm64/FounderOS-<version>-arm64.dmg` |
| ZIP | `desktop/out/make/zip/darwin/arm64/FounderOS-darwin-arm64-<version>.zip` |

None of these are committed (`desktop/.gitignore` covers `out/`, `resources/bin/`, `resources/engine/`).

## What `npm run make` does

`premake` runs `npm run build:all` first, so the package always matches the source:

1. `build:frontend` builds `web/` for production (`web/dist`). The packaging hook copies it into the app, where the `app://` handler serves it at `app://localhost/`.
2. `build:backend` builds `desktop/backend-go/cmd/server` for the host as `resources/bin/<platform>-<arch>/founderos-server` (CGO off, so `build:backend -- all` cross-compiles every target).
3. `build:engine` runs `MIX_ENV=prod mix release optimal` in `optimal-engine/` and stages the release into `resources/engine/<platform>-<arch>/` (`scripts/stage-engine.sh`). Homebrew libraries the NIFs link to are copied beside them and signed again, ad hoc, because arm64 macOS refuses a library whose signature was broken by `install_name_tool`.

Then Forge packages. Its `prePackage` hook refuses to package without all three for the target (`scripts/package-resources.ts`), and an `afterCopyExtraResources` hook drops other platforms' builds from the app.

Toolchains: Node 22+, Go, Elixir/Erlang (for the engine), Xcode command line tools. `npx electron-forge make` skips the prebuild when the three are already built.

## Which API the app talks to

The packaged app calls `FOUNDEROS_API_URL`, default `http://127.0.0.1:8801` (the dev stack, `make fos-dev`). The URL is read when the app starts and handed to the web app as `window.fos.apiUrl`, so the same build can point at another server without rebuilding `web/`. There is no hosted default (SPEC §13 Q1).

When nothing answers there, the web app says so: "FounderOS can't reach its server at ...".

## The local Go server: off by default

The bundled `founderos-server` is the same Go backend, and it needs Postgres 14+. It has no SQLite mode: upstream's `DATABASE_MODE=sqlite` and `DATABASE_PATH` were never read by any Go code, and the app no longer passes them. The app does not bundle Postgres, so it does not start the server by default.

`FOUNDEROS_ENABLE_LOCAL_BACKEND=1` turns it on. The app then:

1. starts the bundled OptimalEngine (below);
2. checks the binary is there, that `DATABASE_URL` is set (in the environment or in `<userData>/server/.env`, the server's working folder), and that Postgres answers at its host and port;
3. starts `founderos-server` on the port of `FOUNDEROS_API_URL`, with the engine's URL and key, and waits for `/health`. The server migrates its database at boot.

Every failure keeps its reason in `window.electron.backend.getStatus()` (`mode`, `state`, `reason`) and shows it in a dialog on the main window. Test runs (`FOS_HIDE_WINDOW=1`) keep it in the status and the log only. An app opened from Finder gets no shell environment, so put `DATABASE_URL` and the server's other settings in `~/Library/Application Support/FounderOS/server/.env`.

## OptimalEngine in the package

The release is bundled. FounderOS reaches OE only through the Go backend, so the packaged app starts the bundled engine only for the local server, or alone with `FOUNDEROS_BUNDLED_ENGINE=1` (`=0` keeps it off). An external API brings its own engine.

The bundled engine always runs with `OPTIMAL_AUTH_REQUIRED=true` (SPEC §6.8). Its first key is a per-install bootstrap key (`<userData>/optimal-engine/bootstrap_key`, mode 600, every scope), which creates workspaces and mints their scoped keys, as `scripts/fos/dev.sh` does. The key goes to the local server's process only, never into the app's environment. The app refuses an engine that answers without a key. Data lives in `<userData>/optimal-engine`, on the first free port from 4200.

Quitting stops both processes: quit waits for cleanup (up to 10 s).

## CORS

The renderer's origin is `app://localhost`. The Go config's default `ALLOWED_ORIGINS` includes it, `desktop/backend-go/.env.example` lists it, and `scripts/dev-local.sh` adds it to a dev `.env` that lacks it. `internal/config/desktop_origin_test.go` and `internal/middleware/cors_desktop_test.go` cover it.

## Signing, notarization, updates

- **Signing** needs `APPLE_IDENTITY` (a Developer ID Application identity in the keychain). Without it the build is unsigned and the log says so (`scripts/mac-signing.ts`). Blocked on Apple credentials (`BLOCKERS.md`, X32 signing).
- **Notarization** needs a signed build plus `APPLE_ID`, `APPLE_PASSWORD` (app-specific) and `APPLE_TEAM_ID`.
- **Auto-update** is off until `FOUNDEROS_UPDATE_URL` names a feed. `npm run release:metadata` writes `latest-mac.yml`; `npm run release:upload-metadata` needs `FOUNDEROS_RELEASE_OWNER` and `FOUNDEROS_RELEASE_REPO` and has no default repository.

An unsigned app runs on the Mac that built it. On another Mac, Gatekeeper blocks a downloaded copy until it is signed and notarized.

## Signing in from the packaged app

The renderer (`app://localhost`) calls the API cross-site, so the browser only sends the session cookie when it is `SameSite=None; Secure`. The Go backend sets that only with `ENVIRONMENT=production`; in development it sets `SameSite=Lax`. A packaged app against the dev stack, or against a local server in development mode, therefore reaches Sign in but cannot keep a session. A hosted or production-mode backend can. The X32 smoke tests stop at Sign in for this reason.

## Icons and DMG art

`npm run generate:icons` (`scripts/generate-icons.js`) draws neutral FounderOS placeholders: an "F" monogram app icon (`icon.icns`, `icon.ico`, `icon.png`), the menu-bar template icon, and the DMG background. They replace upstream's BusinessOS and MIOSA artwork. Swap in the real logo when there is one.

## Tests

- `npm run test:packaged` runs `tests/electron/packaged/` against the built app, with the window hidden. It checks that the app opens the web app over `app://` against a stub API at `FOUNDEROS_API_URL`, that the SPA fallback serves client routes, that `better-sqlite3` and `node-pty` load from the asar, that the bundled engine runs with auth on and a missing Postgres is reported with its reason, and that the real dev API answers the packaged app across origins (skipped when the dev stack is down).
- With `FOS_PACKAGED_DATABASE_URL` set to a disposable database, it also runs the bundled Go server for real (migrations, `/health`, the web app on it, clean shutdown).
