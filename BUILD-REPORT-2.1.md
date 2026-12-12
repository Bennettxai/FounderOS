# FounderOS 2.1 build report

Written 2026-11-28 at the end of the build of `spec/v2/SPEC.md` (2.1). Every claim here points at `BUILD-LOG.md` (one row per item, with its proof) or at `BLOCKERS.md`. To run the app, see `docs/founderos/SETUP.md`; for the phone, `docs/founderos/PHONE.md`; for security, `SECURITY.md` and `docs/security/THREAT-MODEL.md`.

## Where it stands

- **The build:** 421 commits on top of the 2.1 spec seed (`c6184da8`) up to the gated `899f16d1`, then three test-only fixes and this report. 27 new FounderOS migrations (220 to 285), every new table with forced RLS through `fos_apply_tenancy`. 37 coordinator rulings (CR1 to CR37, SPEC.md §12).
- **Items:** 553 items in W01 to W16. 10 of them are Gate B (W01-SEC-17 to 26), which the spec specifies but doesn't build in 2.1, which leaves 543 in scope:

  | | Items |
  |---|---|
  | Done, named test passing | 528 |
  | Done, one part waiting (SEC-09d's decision, W02-21's live run on Brody's stack) | 2 |
  | Blocked, with the reason in `BLOCKERS.md` | 8 |
  | Partial (waiting on Brody's devices, MIOSA, Docker or the CINTEL dump) | 4 |
  | Not needed (W01-SEC-04c: CRM isn't remounted) | 1 |

- **The final gate:** P9 at `899f16d1` (BUILD-LOG, "2.1 P9 gate"). Every step passed except two tests, both fixed in the tests and each verified alone: the Studio flow's Calendar drag near a month's start (`c69fec08`) and the Electron deep-link test reading the dev relay's address too early (`6490a5b9`). The flicker harness passed every gating phase with 0 unlisted failures, twice on one build (W03-24); perf-gl and gl-fallback 111 passed with the load under 8 for the whole run (CR27). serial and perf (12), which depend on chromium and so were skipped by its one failure, ran alone: 12/12. Two earlier full runs (`6c58f536`, `fbd42c78`) were spoiled by video jobs on the same Mac (load 24 to 97); each still found real test bugs, all fixed.
- **Tags:** `fos21-p0` to `fos21-p2` from earlier gates; `fos21-p3` to `fos21-p9` on the commit that adds this report, all pushed to `origin`.
- **GitHub:** `origin` (`brodyautomates/FounderOS-2.0`, private) is current with `main` and every `fos21-*` tag. gitleaks ran before every push. Nothing has gone to `upstream` (`Miosa-osa/BusinessOS`); its push URL stays disabled.
- **Fakes and live services:** as in 2.0, every paid or external service runs on its fake or shows Not set up, and the live-spend cap is 0. The live services are OptimalEngine (auth on, a scoped key per workspace) and the free Radar sources.

## Workstreams

| WS | Built | What it changes | Still waiting |
|---|---|---|---|
| W01 Security, Gate A | 68 of 70 in-scope items (SEC-01 to SEC-16, MOB-01) | Route firewall and allow-list, tenancy harness over every upstream route, MFA for owners and admins (TOTP, recovery codes, fresh-auth), desktop sign-in with PKCE, session tokens hashed at rest, sealed keys, a demo egress guard, the hosted build without host PTY or files (`fos_hosted`), media tokens out of logs, the operator-only import, security-scan (firewall, exposure, tenancy, semgrep, gitleaks, govulncheck, npm and mix audits, electronegativity and the Electron specs, ZAP, docs), `SECURITY.md`, the threat model and the pentest scope (SEC-14) | SEC-05i signing (Apple credentials); SEC-09d's one open decision (who approves a member's own agent in a private chat); the disclosure address (D33) |
| W02 Shell | 24 of 24 | The packaged app loads the page from its server (D9), so it signs in and stays signed in; window background, traffic lights, the input watchdog, the dock reserve at every page's foot | W02-21's recorded live run needs Brody's stack restarted |
| W03 No flicker | 30 of 32 | The flicker harness: DOM probes on every route and trigger (click, hover, menus to depth 3, Tab, Enter and Esc, drags), frame and pixel phases, GPU perf-gl rows, the packaged run (CR31), the known-failures ratchet (library only, CR20) | W03-01 to 04 are done, with the kit's leftovers in the ratchet (L-W03-1 to 3); W03-31 on Brody's Mac checks; W03-25's 30 minute budget (47 min 49 s and 47 min 52 s in two quiet runs), Brody's call |
| W04 Home and Usage | 33 of 33 | The owner view and Usage on real data; token burn with reporter tokens (CR11's `usage_reporter` role); the kit year grid and capsule chart | Nothing |
| W05 Agents | 19 of 19 | Agent avatars on every screen (the 128 px preview, subagent and notification slots included), the picker, the roster, the atlas in the graph engine | Nothing |
| W06 Brain | 53 of 54 | The GPU graph engine (stage, hover chips with 0 commits, perf at 230, 530 and 1,000 nodes, green in two full CR27 runs), Files, ingest, Ask on the live engine, the kit orb face | W06-52 the bundled engine (no bundled Postgres in 2.1, CR9) |
| W07 Skills | 24 of 24 | The Skills tree on W06's engine, with the kit orb face and department tints 7 and 8 | Nothing |
| W08 Blueprint | 25 of 26 | The map on the engine, idle at rest, perf rows | W08-21: the cold focus change, 30 to 37 ms against 30 (BLOCKERS, CR36, CR37) |
| W09 Studio | 63 of 64 | Chat first Studio, queue, calendar, footage, assets, the GladOS importer with every guard | W09-54 the first real import (Brody's GladOS snapshot) |
| W10 Content Lab | 29 of 29 | The Lab redesign with the creator graph and breakouts (the kit narrative card and scatter) | The cards' cut shadows and drifting mesh are the kit's (L-W10-4, L-W03-1), in the ratchet |
| W11 Funnel and empty states | 27 of 27 | The Funnel's layouts, the Pipeline in kit columns; an empty data mode in every module; every §6 route enforced in layout-kept | Nothing |
| W12 Demo workspace | 29 of 29 | Pinecrest: every module filled and connected (CR28) and never labelled, 11 actions on fakes, 0 egress attempts (keyed and keyless passes), the filming media pack (`build-media.mjs`), no terminal, push, desktop or Canopy in demo | Renders in demo queue but never finish (no demo Studio worker) |
| W13 Desktop and Canopy | 40 of 41 | BusinessOS's own desktop from FounderOS with the same sign-in; Canopy vendored with its patches and advisories bumped (CR29); the local terminal for the local operator only, refused everywhere else | W13-33 packaged Canopy (CR9) |
| W14 Phone | 30 of 32 | Layouts at 390 and 430 px, the PWA, offline, Web Push, MFA at phone width | W14-18 and 32: the iPhone install over Brody's tailnet |
| W15 Hosting | 19 of 22 | One box recipe, the MIOSA plan from public docs, the hosted build, the web served by Go with its CSP | W15-00 MIOSA domain and key; W15-15 and 21 need Docker (and the CINTEL dump) |
| W16 Parity | 17 of 17 | Screenshot pairs and layout records for every parity screen | Brody's approval of the pairs |

## The 2.1 done list (SPEC.md §9)

| Line | State |
|---|---|
| P0 to P9 green, tagged `fos21-p0` to `fos21-p9` | Yes: `fos21-p0` to `fos21-p9`, on `origin` |
| Every item tested or in `BLOCKERS.md` | Yes (the table above) |
| Security Gate A passed, pentest scope written | SEC-01 to 16 done except SEC-05i (signing credentials) and SEC-09d's one decision; `docs/security/PENTEST-SCOPE.md` is ready for Brody to commission |
| No flicker, clipping or overlap on every route, browser and packaged | Passes through the ratchet; the entries left in it are all open library requests (L-W03-1 to 3, L-W10-4). Mac-only checks wait on Brody |
| Every parity screen passes its layout test, pairs in `research/v2/parity/` | Yes; pairs wait on Brody's approval |
| The Brain's GPU budget at 230 and 1,000 nodes | Met: every brain-perf and brain-spike-perf row at 230, 530 and 1,000 nodes is green in two full perf-gl runs with the load under 8 throughout (W06-46) |
| Demo fills every module, never says demo, no side effects | Yes (W12) |
| Packaged app signs in, keeps its session, real icon, opens on Home | Yes (`test:packaged`) |
| BusinessOS desktop and Canopy from FounderOS | Yes, Canopy in local operator mode in Electron; elsewhere it says why |
| Phone at 390 and 430 px, the PWA installs | Yes in Chromium and WebKit; the iPhone install waits on Brody |
| SETUP, SECURITY, THREAT-MODEL and this report | Written |
| `origin` current, private, nothing to `upstream` | Yes |

## Waiting on Brody

1. **The library's next kit release.** Kit v1.1.0 and v1.2.0 are installed. The requests still open with the library session are L-W03-1 to 3 and L-W10-4; they hold all 66 entries left in the known-failures ratchet (6 of them flaky, CR33): kit narrative-card's mesh that drifts for ever (L-W03-1, L-W03-2), a 0.018 % flash beside the Connections sheet on Dots (L-W03-3), and narrative-card cutting its own shadow (L-W10-4). L-W09-3 (GladOS's device PNGs) won't ship; item 8 covers its replacement.
2. **Mac checks M-01 to M-07** (`docs/founderos/MAC-CHECKS.md`), with a visible window.
3. **The GladOS snapshot** at `.import/glados.db` (from `~/GladOS-Backups/<date>/`), for W09-54's first real import.
4. **The iPhone install:** `docs/founderos/PHONE.md` (MagicDNS and HTTPS in the tailnet console, `make fos-push-keys`, restart).
5. **MIOSA:** the static domain and `FOS_MIOSA_API_KEY` (W15-00), then the disclosure address on that domain (D33).
6. **SEC-09d:** who decides a send or spend call by a member's own agent in their private chat. Today it fails closed after 72 hours.
7. **Apple signing:** `APPLE_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`.
8. **Reviews:** the parity pairs, the avatar sheet, WORLD.md and the Pinecrest media pack before filming; Q-W11-1; the device pictures (L-W09-3 won't ship GladOS's PNGs).
9. **Docker and the CINTEL schema dump**, for the container smoke (the only Postgres 16 run) and the Content Lab live run.

## Where the build differs from the spec

Each of these is a coordinator ruling in `spec/v2/SPEC.md` §12, with its reason there.

- **No bundled Postgres in 2.1 (CR9).** The packaged app runs against the local stack or hosting. W06-52 (the bundled engine) and W13-33 (packaged Canopy) are in `BLOCKERS.md`.
- **The Brain keeps at most 6 frosted layers at rest (CR14),** and its section cards are unfrosted.
- **Boot frames aren't the engine's (CR18).** A long frame that ends before the graph engine starts is recorded but counted against the app's first-paint budget, not W06's rows.
- **GPU rows count only on a quiet machine (CR27).** A perf-gl or harness run is valid only at a 1-minute load under 8. The gate waits up to 90 minutes for it and says when it didn't get it.
- **The harness's 30 minute budget covers the gating phases (CR20, CR30).** The pixel phase is report-only and timed on its own, and shared-frame triggers are probed once per module. W03-25 is still over budget on this machine (47 min 49 s at the final gate, at a load of 3 to 10.7) and stays blocked for Brody's call.
- **The packaged app gates on DOM probes (CR31, CR35).** Its frame numbers are compared with perf-gl's GPU rows. A frame flagged only `needs_record`, with every tile ready, is written down but not counted.
- **W09-28's portrait card is 216 x 453, not 216 x 349 (CR32),** because a 9:16 thumb at 216 px wide is 384 px tall on its own.
- **Flaky rows (CR33, CR34).** A known-failures entry that both passed and failed on a quiet machine is listed as flaky, never stale and never failing, on its own report line. A perf-gl test that misses by one frame and passes its rerun is flaky, and every flaky test is named in the gate row and below.
- **The Blueprint's top bar is unfrosted (CR34).**
- **W08-21's cold focus is measured after Chrome's one-time first hover recompute (CR36).** That 30 to 40 ms is paid once per renderer on any page, at any commit, so the spec pays it first and then loads the Blueprint fresh. It is still timed, as a report-only row. No threshold changed.
- **W08-21's cold focus click comes after a real pointer approach (CR37).** At least 10 pointer moves, one per frame, then the click; the span starts at the click's task, the 30 ms budget is unchanged and no test-only warm-up is allowed. The parked-pointer click is still timed, as a report-only row. The row stays blocked at 30 to 37 ms.

## What Brody's running stack needs

His running stack hasn't been stopped, restarted or migrated, and `web/dist` (what his server serves) is untouched. One exception: the dompurify pin ran `npm install` in `web/` on 2026-11-28, so `web/node_modules` is already current. To see 2.1:

0. Install the new packages in `desktop/`: `npm ci`, then `npm run rebuild:native` (Electron 45.4.1). `dev.sh` only installs when `node_modules` is missing, and that copy predates 2.1.
1. Restart the Go server (`make fos-stop`, then `make fos-app`). Migrations 220 to 285 run, including the session-token hashing, so he is signed out once and signs in again with MFA set-up (owners and admins). Keys are resealed, so an older binary can't read them afterwards.
2. `make fos-app` builds `web/dist` and starts Electron on it; `make fos-desktop` builds the BusinessOS desktop's FounderOS build, which the Desktop launcher opens.
3. In an existing demo workspace, turn it off and on again (or Regenerate), so the new world marks and media pack are used.
4. Optional: `make fos-push-keys` for Web Push, then the phone steps in `PHONE.md`.
5. Canopy refreshes its dependencies on its next start (`make fos-canopy-dev`).
