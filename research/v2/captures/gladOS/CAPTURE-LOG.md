# GladOS capture log

One row per run of `scripts/fos/parity/capture-gladOS.mjs` (W16 §3.7). The frozen repo is read only with `git rev-parse` and `git archive`; every run checks its `.git` hashes before and after.

Notes:
- The first row is the baseline: research 01 §0 made the 43 captures by hand, with the steps the script now reproduces.
- 2026-11-24: a dry refresh (captures to a scratch folder, the baseline untouched, per W16 Q5) on the research's own `git archive` copy of the same sha, after the script verified every one of its 4,244 archived files byte for byte. A fresh `npm ci` and `next build` was blocked that day by the disk (about 120 MB free; a copy with its install and build needs about 2.3 GB). 39 of the 43 came out at the baseline's size, every one-screen capture among them. The 4 that differ are whole-page captures whose height follows the data: `home@390` (3942 to 3909), `studio--thread-full` (1335 to 1215) and both Watch captures (1120 to 1026, 1693 to 1217), because the research's database had been through the Studio fixture several times and this run's had been through it once.
- 2026-11-24, second run: the full fresh path (a new `git archive`, `npm ci`, `next build`). The registry needed up to four tries for some tarballs, so the script now gives npm more retries, and `better-sqlite3` builds against the local node's headers because nodejs.org timed out. Again 39 of 43 at the baseline's size, every one-screen capture among them; the 4 whole-page differences were `studio--thread-full`, `studio-board` (1087 to 1067) and both Watch captures. The measures it wrote give records identical to the first run's.

| Date | GladOS sha | Mode | Instances | Captures | Measures | Dimensions vs baseline | Frozen repo |
|---|---|---|---|---|---|---|---|
| 2026-11-23 | `35231b1b2` | baseline (research 01 §0, by hand) | film :6131, empty :6132 | 43 | 0 (ad hoc probes only) | the baseline | untouched (archive copy only) |
| 2026-11-24 | `35231b1b2` | dry refresh (captures to scratch, compared with the baseline); reused archive copy, verified file by file | film :6131, empty :6132 | 43 | 11 | 39 of 43 match | unchanged |
| 2026-11-24 | `35231b1b2` | dry refresh (captures to scratch, compared with the baseline); fresh archive, npm ci, next build | film :6131, empty :6132 | 43 | 11 | 39 of 43 match | unchanged |
| 2026-11-25 | `35231b1b2` | refresh; fresh archive, npm ci, next build; only skills--empty; --sha 35231b1b2 | film :6131, empty :6132 | 1 | 1 | 0 of 1 match | unchanged |
