# FounderOS 2.0 checklist

Copied from SPEC.md §12 on 2026-11-22. Ticked on 2026-11-23 after the final gate at `3555819`; each tick names its proof.

- [x] P0 to P10 gates green, tags `fos-p0` to `fos-p10` present. The final gate ran on a clean worktree at `3555819`: Go 25 packages, vitest 373/373, Playwright 560/560, gitleaks clean. Tags `fos-p6` to `fos-p10` are on `3555819`.
- [x] `make fos-dev` starts the whole stack; the desktop app opens on Home. X04: `scripts/fos/dev-verify` passes every check. X05 and X32: the dev and packaged apps load the web app; the packaged smoke passes 6/6; `test:electron` passes 5/5 with the window hidden.
- [x] Every one of the 12 modules has its backend, contract, tests and smoke green. `BUILD-LOG.md` has a row per item; the contract check, route smoke and every module's specs are in the final gate.
- [x] The tenancy suite covers every FounderOS route; every `fos_*` table has RLS. `TestTenancyCoversRouteTable` discovers routes from gin, and `TestPlatformTablesHaveRLS` plus each module's RLS tests pass in the final gate.
- [x] The honesty test covers every route. `honesty.spec.ts` runs every route plus each module's cases (Not set up, Key saved, Error, Fake) in the final gate.
- [x] Every screen is built from the glass library, or is listed in `BLOCKERS.md` with the missing item. All 148 kit items are at v1.0.0 (`8428a19`); 16 have no screen yet and are listed in `BUILD-LOG.md` with reasons. Lint blocks raw colours, emojis and raw Set up links.
- [x] Every integration is live where its key exists, or Not set up with a Set up link where it doesn't. OptimalEngine is the one key present, and it's live. Every other service runs on its fake (badged `Fakes on`), and with fakes off it shows Not set up with a Set up link (honesty specs).
- [x] No live spend above `FOS_LIVE_SPEND_CAP_USD`. The cap stayed at its default 0 and `FOS_LIVE_SPEND_OK` was never set, so no live spend happened. Radar's free endpoints were called once, keyless and at no cost, to record fixtures.
- [x] Unsigned macOS build launches. X32: `npm run make` gives `FounderOS.app`, a dmg and a zip; `test:packaged` passes 6/6, twice.
- [x] `SETUP.md` and `BUILD-REPORT.md` written. `docs/founderos/SETUP.md` (X34, updated 2026-11-23) and `BUILD-REPORT.md` (X35).
- [x] Nothing pushed; `git remote -v` shows only `upstream`, whose push URL is `DISABLED-founderos-never-pushes`; there is no `origin`.
