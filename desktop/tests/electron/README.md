# Electron smoke test

`npm run test:electron` (in `desktop/`) builds the dev bundle (`npm run build:dev`)
and launches it with Playwright's `_electron.launch`. Two tests:

1. **Dev server.** The window opens on the web app over http. Checks the URL, the
   `FounderOS` title, `#root`, the app name, the default API URL
   (`http://127.0.0.1:8801` through `window.fos.apiUrl`), that
   `better-sqlite3` and `node-pty` load in the main process, and the 2.1
   hardening (W01-SEC-05): no `window.electron`, exactly the registry's IPC
   handlers, each refusing a subframe or another origin, sandboxed renderers,
   no `<webview>`, and a dev OAuth relay that refuses an unsolicited `?token=`.
2. **app://.** With `FOS_RENDERER_DIR`, the shell serves a web build over
   `app://localhost/` the same way the packaged app does. Checks the SPA
   fallback on `/connections`, a `206` byte-range response, that `%2e%2e`
   cannot read outside the build, and the CSP on the response (the build's
   inline-script hashes, no violations, an injected inline script refused).

The 2.1 specs: `permissions.spec.ts` (W01-SEC-05d), `deeplink-auth.spec.ts`
(05g), `shell.spec.ts` (W02-06 `data-shell`, W02-23 global shortcuts, W02-24
the input watchdog and the drag-then-click checks), and the opt-in
`shell-capture.spec.ts` (`FOS_CAPTURE_SHELL=1 FOS_CAPTURE_WEB_DIST=<web
build>`), which writes `research/v2/parity/shell-topleft.png`. They share
`helpers.ts`.

## What the window loads: `FOS_SMOKE_TARGET`

| Value | Dev-server test | app:// test |
|---|---|---|
| `auto` (default) | the real web app at `http://127.0.0.1:5300` if it answers, else `fixture/` on a throwaway local server | `fixture/` |
| `web` | `http://127.0.0.1:5300` only; fails if it is not serving | a copy of `../web/dist`; fails if it is missing |
| `fixture` | `fixture/` | `fixture/` |

The test records the target it used as a Playwright annotation. `fixture/` is a
static stand-in shaped like `web/dist` (an `index.html` titled FounderOS with a
`#root` and an absolute `/assets/` script). It exists because `web/` is built
separately; it never replaces the real app outside this test.

## Isolation

Each launch gets a temporary profile (`FOUNDEROS_USER_DATA_DIR`) and home folder
(`FOUNDEROS_HOME`), `FOUNDEROS_NO_GLOBAL_SHORTCUTS=1` (the W02-23 test turns it
off to check what the app registers), and its dev OAuth relay on a free port
(`FOS_DEV_OAUTH_RELAY_PORT=0`), so a run does not touch your FounderOS data,
write `~/FounderOS`, grab a shortcut, or reach a running dev app's relay on
43821.

## Packaged app (`packaged/`, X32)

`npm run test:packaged` launches the app `npm run make` built
(`out/FounderOS-<platform>-<arch>/FounderOS.app`, or `FOS_PACKAGED_APP`) with
`FOS_HIDE_WINDOW=1`. The shipped binary's fuses turn Node's inspector off
(W01-SEC-05h), and Playwright needs it, so the tests drive an APFS clone with
only that fuse back on (`packaged/test-copy.ts`); `packaged/fuses.spec.ts`
reads the shipped binary itself. `npm run test:electron` leaves this folder out. It checks
the bundle's contents, the web app over `app://` against a stub API at
`FOUNDEROS_API_URL`, the SPA fallback, native modules from the asar, the
bundled engine with auth on plus the local server's honest "no Postgres"
reason, and the real dev API across origins (skipped when `:8801` is down).
`FOS_PACKAGED_DATABASE_URL` (a disposable database) adds a run of the bundled
Go server itself. See `docs/founderos/PACKAGING.md`.
