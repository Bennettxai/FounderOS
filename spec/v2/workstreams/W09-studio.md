# W09 Studio

Version 1.0, written 2026-11-23. Phase P4 (master §5). Migrations 245 to 254 (master §6). Read with `spec/v2/SPEC.md`; where the two disagree the master wins, and where the master and `spec/NEXT-SPEC-NOTES.md` disagree, the notes win.

**Inputs:** `spec/NEXT-SPEC-NOTES.md` §9 and §12; `research/v2/01-gladOS-layouts.md` §2 to §8 and the five key facts, with captures `research/v2/captures/gladOS/studio*.png`; `research/v2/02-library-import.md` (all); `spec/modules/M02-studio.md`; `web/src/modules/studio/**`; `desktop/backend-go/internal/founderos/studio/**`.

**Decisions this workstream carries:** D3 (Studio returns to the GladOS layouts, the Calendar stays), D6 (empty states keep the layout), D12 (the GladOS import), D21 and D22 (§11 below), and D23 (no real styles in the demo workspace).

---

## 1. Purpose

Studio goes back to the layouts Brody built in GladOS, in FounderOS's own look, and keeps every function 2.0 built. Five parts:

1. **Chat parity.** One centred 760 px column, history closed by default (248 px when open), the empty page showing only "What do you need?" and the composer a little above centre, videos playing inline in the column.
2. **The Calendar stays** exactly as 2.0 built it. Its only change is the idea sheet, which gains the new ideas storage.
3. **Ideas storage** (research 02 §5): tags, keyword search that always works, OptimalEngine as an optional semantic layer, a duplicate check at capture, "Looks like" suggestions, a links table for provenance and reuse, and an 8,000-character body.
4. **Queue and computers parity:** a summary row, then the machines as 221 × 60 device tiles with an online glow and a 480 px detail window, then the running job as a hero card with step bars and a filmstrip, then Up next, then waiting for review.
5. **The Library with his real work in it:** `fos-import-glados` (D12) reads a `.backup` snapshot read-only, keeps fixed ids, is a dry run unless given `--apply`, copies the Library in, links Finals to Drive, reports every missing file, and lands on a schema that no longer drops his licenses, rule checks, version card media, or style families and variants (migrations 245 to 254).

## 2. Brody's intent, in his words

As recorded in `spec/NEXT-SPEC-NOTES.md` §9 (2026-11-23):

> "Studio reflects what he built in GladOS. Some changes are expected, such as chat."
>
> "the chat window sits in the middle of the screen, exactly as in his private repo. He likes that exact design."
>
> "keep the new FounderOS calendar. He likes it: cleaner and easier to read than before."
>
> "store ideas as efficiently as possible. Design the best way to capture, find and reuse them."
>
> "Footage: keep it."
>
> "Use his GladOS Queue page's visual design and layout, refined to be very clean. The same goes for each computer's view: what each machine holds and is doing, as in his version."
>
> "Import his real GladOS library into FounderOS, so it shows his actual work: assets, styles and their versions. It's a read-only import from a copy of `glados-private`'s data and files, so the frozen repo is never touched."

And from GladOS (research 01 §6): "the machine shows as its picture on the card" (Brody, 2026-11-04).

---

## 3. What W09 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/modules/studio/**` | every Studio screen, card, sheet and hook, including the new `library/` and `queue/` folders |
| `web/src/app/routes/studio/**` | Studio routes, including the new `/studio/library` routes |
| `desktop/backend-go/internal/founderos/studio/**` | the Studio service: ideas, queue view, library gap fields, chat tools |
| `desktop/backend-go/internal/founderos/studio/importglados/**` | new: the importer's logic and tests |
| `desktop/backend-go/cmd/fos-import-glados/**` | new: the importer's command |
| `desktop/backend-go/internal/database/migrations/245_*.sql` to `254_*.sql` | the W09 migrations |
| `docs/founderos/openapi/studio.yaml` | the Studio contract fragment |
| `docs/founderos/IMPORT-GLADOS.md` | new: the D21 runbook |
| `web/tests/e2e/studio-*.spec.ts`, `web/tests/e2e/studio-honesty.ts`, `web/tests/e2e/mocks/studio.ts` | Studio e2e, honesty cases and mocks |
| `web/tests/e2e/layout/studio-*.spec.ts` | Studio layout tests (on W16's harness) |
| `research/v2/parity/studio-*.png` | Studio screenshot pairs |

**Must not touch:**
- `~/projects/glados` (`glados-private`): frozen. Read it only with `git show origin/main:<path>`, `git grep … origin/main` or a `git archive` copy in scratchpad (run rule 2).
- The Mac mini's live database or `GladOS-Backups` folders. The importer never opens a live file (D21).
- The Content Library on Drive: the importer stats, reads xattrs and reads bytes there, and never writes under `--library`.
- `~/projects/glassmorphic-components-founderos` and `web/src/components/ui/**`: kit files change only by reinstalling from the library's registry. Missing pieces are library requests (§5.4).
- `web/src/modules/lab/**`, `internal/founderos/contentlab/**`, `services/content-lab/**` (W10). Send to Studio's Studio side is `studio.CreateIdeaTx`, which W09 owns; the Lab side does not change.
- `internal/founderos/compute/**` and the M06 machine registry. Studio reads machines through M06 as in 2.0; tokens, rotation and the heartbeat stay M06's.
- `internal/founderos/burn/**` (W04). The GladOS usage import's logic is W04's; W09 only gives it the guarded source (W09-63).
- **Shared in P6:** W12 turns the boot-time fake switches in `studio/service.go`, `begin.go`, `tools.go` and `integrations.go` into per-workspace resolver calls. W09 keeps those switch points where they are and doesn't restructure them.
- `web/tests/e2e/honesty.spec.ts` and `web/tests/e2e/layout-kept.ts` (W11), `web/tests/e2e/layout/harness*` (W16), the demo generator (W12), phone-first layouts (W14).
- Watch (`/studio/videos/:id`), Footage's tabs other than the Search empty state, and the Team, Tracker, Settings and Threads sheets: unchanged.

---

## 4. Items

Every item is done when its named test passes in the P4 gate and `BUILD-LOG.md` has a row (run rule 9). "Layout test" means a W16 harness spec in `web/tests/e2e/layout/`, checking region boxes against the layout record in research 01 within the stated tolerance. Go tests run in `desktop/backend-go/internal/founderos/studio/...` unless a path is given.

### 4.1 Frame and chat parity

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-01 | **Studio hub frame.** "Studio" (22 px semibold) with a `pill-nav` of Chat · Library · Calendar · Footage · Queue, filtered by role as in 2.0. Keys 1 to 5 switch tabs when no field has focus. Queue carries the count of running plus queued jobs, or a warning dot when work waits on an offline machine. Page actions sit at the right end of the same row. Team, Tracker and Settings stay in the overflow menu as sheets | `web/tests/e2e/studio-frame.spec.ts` "tabs, order, number keys, queue badge" | P4 | W16 harness |
| W09-02 | **Queue bar.** A thin full-width master progress bar (about 28 px) under the tabs on Library, Calendar and Footage, showing the session's done of total; absent on Chat; the Queue page replaces it with the summary row (W09-19) | `studio-frame.spec.ts` "queue bar on library, calendar, footage; not on chat or queue" | P4 | |
| W09-03 | **Chat grid.** The history column is closed by default (grid `0 \| 1fr`) and opens to `248px 1fr` from a "Show chats" icon button at the top left of the chat area. The open state is a per-viewer preference in `localStorage`, read and written in try/catch. Below 900 px the history is a 300 px slide-over `sheet` | layout test `layout/studio-chat-history.spec.ts` (closed 0 ± 0, open 248 ± 2, slide-over 300 ± 2 below 900) | P4 | W16 harness |
| W09-04 | **Empty chat page.** Main holds only the tabs, the Show chats button and one centred block, max width 760: "What do you need?" (28 px semibold, centred), the hero composer (760 × about 172; textarea min 76 px, 15 px text; a tool row with **+** on the left and mic, voice and send on the right; a soft under-glow), and one status row (model picker, engine state, "Not configured · Set up" when no model). The block's centre sits above the viewport's centre (bottom padding 12vh). No checklist, brief or recent list on the page | layout test `layout/studio-chat-empty.spec.ts` (block 760 ± 4, centred in the chat area ± 4, composer top between 30% and 50% of the viewport height, no other region in main) | P4 | L-W09-1 (`ask` hero) |
| W09-05 | **2.0 landing functions kept, relocated.** The Needs-you brief (M02 §3.7) moves to the top section of the history column and stays one click away as the "What needs me?" suggestion, which posts the `brief` card. The fresh-install checklist becomes one "Setup {n} of 3" link in the status row, until done, opening a popover with the three lines and their Set up links. Recent threads live in the history column, grouped Today, Yesterday, 7 days, 30 days, Older, with search, scrolling inside their own card (`calc(100vh - 230px)`). `?about=edit:<id>` puts an "About: <video>" chip inside the composer. A member still gets My work (SC6) | `web/tests/e2e/studio-chat.spec.ts` "brief reachable from history and suggestion; checklist link until done; about chip; member sees My work" | P4 | |
| W09-06 | **Thread column.** One 760 px column, centred. User bubbles align right, max `min(80%, 620px)`; agent turns take the full column. `edit_list` cards are a 3-up grid of 238 px tiles. The thread title sits top left. The composer is sticky at the bottom of the same column with a gradient fade behind it | layout test `layout/studio-chat-thread.spec.ts` (column 760 ± 4, centred ± 4, tiles 238 ± 4, composer bottom-sticky inside the column) | P4 | W16 harness |
| W09-07 | **Videos inline.** The right-hand player dock (M02 §3.6) is removed. A video plays inline under the card it was played from, at most 46vh, in the kit's `video-player` with note dots as markers. One active inline player per thread: opening another collapses the first to its poster. Note at {clock} works against the active inline player. `fos_studio_threads.player` restores it under its card on reload; timestamp chips seek it | `web/tests/e2e/studio-chat-player.spec.ts` "plays under its card, height ≤ 46vh, nothing in a right column, note mode saves at the paused time, reload restores" | P4 | |
| W09-08 | **Idea cards in chat.** New cards `idea` (title, tags, pillar, day, made count, Open, Make again) and `idea_list` (up to 12 ideas, the filter as editable chips, the index that answered), drawn through M05's `registerToolRenderer` | `web/tests/e2e/chat-renderers.spec.ts` "idea and idea_list cards" | P4 | W09-17 |

### 4.2 Calendar and ideas storage

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-09 | **Calendar kept as 2.0 built it.** No layout change to the month, left list, toolbar or entry popover. Before W09 starts, W16 records the 2.0 Calendar as this screen's baseline | layout test `layout/studio-calendar.spec.ts` against the 2.0 baseline; the existing Calendar e2e specs pass unchanged | P4 | W16 baseline capture |
| W09-10 | **Idea sheet upgrades** (the only Calendar change): a tags `combobox` (creatable, multiple), the body counter at 8,000, "Looks like" chips after save, the duplicate answer "You already have this one" with Open, Merge and Keep both, a Links list (origin, made, reused, related), and Make again | `web/tests/e2e/studio-ideas.spec.ts` "tags, 8,000 counter, looks like, duplicate choices, links, make again" | P4 | W09-11 to W09-16 |
| W09-11 | **Ideas schema** (migrations 251 and 252, §6.2): tags with a GIN index, `source`, `captured_from`, `search_text` plus a generated `tsvector` with GIN, a trigram index on `title`, `fingerprint` with a partial index over live ideas, `merged_into`, `used_count`, `last_used_at`, `archived_at`, body raised to 8,000; new `fos_studio_idea_links` and `fos_studio_idea_oe`; angle-run gap columns | `ideas_search_test.go` `TestIdeaSchema`; `platform/x30_rls_test.go` `TestEveryFosTableHasForcedRLSAndPolicy`; the 2.0 tenancy suite over the new routes | P4 | |
| W09-12 | **Capture with a duplicate check.** Only a title is required. The service lowercases and dedupes tags (≤ 20, each ≤ 40), builds `search_text`, and computes `fingerprint` = sha256 of the normalized title plus hook (lowercase, punctuation stripped, whitespace collapsed). An exact match among live ideas answers 409 `idea_exists` with the existing idea. Near matches (trigram similarity on the title ≥ `FOS_IDEAS_LOOKS_LIKE`, default 0.6; or an OE hit above `FOS_IDEAS_OE_MIN` when Brody sets it) come back as `looks_like[]` (≤ 3) on the 201. Nothing is ever merged automatically | `TestIdeaCaptureDuplicate`, `TestIdeaLooksLike` | P4 | W09-11 |
| W09-13 | **Find, one query path.** `GET /studio/ideas?q&tags&pillar&unscheduled&made&mode=keyword\|semantic`. Postgres answers first (`websearch_to_tsquery` over `search`, plus trigram on `title`) and always works. `mode=semantic` adds OptimalEngine hybrid hits, mapped back by `source_id` and merged by reciprocal rank fusion (k = 60). The response names the index that answered (`postgres` or `postgres+optimal_engine`); with OE not configured it says so with a Set up link, never silently degraded | `TestIdeaSearchKeyword`, `TestIdeaSearchSemanticRRF` (fake OE); `studio-ideas.spec.ts` "keyword badge and Set up when OE is off" | P4 | W09-11 |
| W09-14 | **OE as an optional layer.** A sweep keeps `fos_studio_idea_oe` in step, as `fos_studio_oe_docs` does for footage: ideas whose content sha changed are ingested with Genre `idea`, Node `studio/ideas`, SourceID `studio:idea:<uuid>`; archived and merged ideas are removed. OE down marks rows failed with the real error and never blocks capture or keyword search | `TestIdeaOESweep` (fake OE: ingest, change, archive, OE down) | P4 | W06 (OE in the dev stack) for the live run only |
| W09-15 | **Merge with Undo.** `POST /studio/ideas/:id/merge {into}` keeps the older idea, appends the newer one's hook and body to its notes, moves its links, and sets `merged_into`. A merge that would push notes past 4,000 answers 409 `merge_too_long` naming the field; nothing is cut. Links to the merged idea resolve to the survivor. Undo within 10 minutes through `fos_studio_actions` | `TestIdeaMergeUndo` | P4 | W09-11 |
| W09-16 | **Reuse.** `POST /studio/ideas/:id/again` makes a new idea with a `reused` link to the original. Starting an edit from an idea writes a `made` link; starting an edit, placing on the Calendar, or making again bumps `used_count` and `last_used_at`, which rank the bank. "What have I already made about X" is `made=true&q=X` | `TestIdeaReuseMade` | P4 | W09-11 |
| W09-17 | **Chat tools.** `studio_capture_idea` (T1: saves at once, receipt with Undo for 10 minutes; a 409 gives "You already have this one" with Open, Merge, Keep both) and `studio_search_ideas` (read; returns `idea_list`). Both call the same service methods as the routes | `tools_ideas_test.go` `TestToolCaptureIdea`, `TestToolSearchIdeas` | P4 | |
| W09-18 | **Send to Studio provenance.** `CreateIdeaTx` writes a `lab_idea` link with role `origin` in the same transaction as `fos_lab_handoffs`. A fingerprint collision on this path returns the existing idea's id and links the Lab idea to it (no 409, so the Lab's 201 or 200 contract holds). The 8,000 body removes M03's 2,000 cut | `TestSendToStudioOriginLink`, `TestSendToStudioDuplicateLinksExisting` | P4 | |

### 4.3 Queue and computers parity

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-19 | **Summary row,** two cards at 2 : 1, 144 px tall. Queue card: "Queue · {pct}% of the queue done", the On/Off `switch` (manager+), a progress bar, then four dot-digit numbers: In queue, Running, Waiting, Time left ("Not reported" until 10 s of samples exist). Spend card: "$x.xx/h" large, then Per day, Running and Credits left ("Rate not given" when unknown; MIOSA's Not configured chip and Set up inside the card when MIOSA isn't set up). "Machine online" with a live dot (or "No machine online") at the right of the tab row | layout test `layout/studio-queue.spec.ts` (ratio 2 : 1 ± 0.1, height 144 ± 8); `studio-queue.spec.ts` "summary numbers, spend, not configured inside the card" | P4 | |
| W09-20 | **Machines first.** Directly under the summary: a caps label "MACHINES" with Presets, Register a Mac and Add cloud workers on the right, then a row of 221 × 60 device tiles: the device picture, the name, the state ("Ready", "Busy", "Offline 2 h"), a live dot, and a green inner glow only while online. A click opens the machine window. With no machines the row shows one "Add a machine" tile, replacing 2.0's no-workers block (§3.3) | layout test `layout/studio-queue.spec.ts` (tiles 221 × 60 ± 4, the row second in order); `studio-queue.spec.ts` "glow only when online, add-a-machine tile when none" | P4 | L-W09-2, L-W09-3 |
| W09-21 | **Device kind.** Migration 253 adds `fos_studio_workers.device`. MIOSA sandboxes default to `cloud`; Macs are null (a generic Mac picture) until the owner picks MacBook, iMac, Mac mini, Mac Studio or Mac Pro in the machine window | `queue_view_test.go` `TestWorkerDevice`; `studio-queue.spec.ts` "pick a device" | P4 | |
| W09-22 | **Machine window,** a 480 px `dialog`: the device picture; a 2 × 2 of Status ("busy with {video}"), Last seen, Rate ("free (your machine)", "about $x/h" or "Rate not given") and Grades; the Takes work `switch`; for cloud machines preset, size, Pause/Resume, Resize, Delete (an `alert-dialog` stating the loss), the boot log on failure and the 7 setup steps. Every 2.0 worker-tile field stays: missing caps, the version line, the Fake worker badge, and a link to the Compute machine page for its token | layout test `layout/studio-queue-machine.spec.ts` (width 480 ± 4); `studio-queue.spec.ts` "machine window keeps every 2.0 control" | P4 | |
| W09-23 | **Now running hero card,** one full-width card per running job: a tall 9:16 poster; the title plus the device picture of the machine running it; kind and elapsed ("Re-render · 8s"); Stop (manager+, states the loss); the phase line ("Render 20% · 120 / 600 frames", "Step 3 of 4") over one segmented step bar per phase; a Steps disclosure with the step history; a filmstrip 48 px tall, in colour up to the rendered frame and greyscale after; Talk about this. A run question shows inside the card with Approve and Decline | layout test `layout/studio-queue.spec.ts` (filmstrip 48 ± 2, step bars = `phase_count`); `studio-queue.spec.ts` "filmstrip fills with progress, question in the card" | P4 | L-W09-4 |
| W09-24 | **Up next,** "{n}, drag to reorder": rows about 55 px with a drag handle, position, title, "kind · origin · ask" and cancel ×. Waiting on a machine (the reason, Move to) and Held follow as row groups | `studio-queue.spec.ts` "reorder, cancel, waiting reasons, move to, held" | P4 | |
| W09-25 | **Waiting for your review,** "{count} · {new} new": rows about 52 px with an unread dot (latest version unseen), poster, title, "v{n} · {when}" and a chevron to Watch; then Failed today with Retry. `GET /queue` gains `review[]` and `summary` (§7) | `queue_view_test.go` `TestQueueSummaryAndReview`; `studio-queue.spec.ts` "review rows open Watch" | P4 | |
| W09-26 | **Order and scroll.** Summary, machines, now running, up next (with waiting and held), review, failed today. The page scrolls; no inner scrollers | layout test `layout/studio-queue.spec.ts` (region order) | P4 | W16 harness |

### 4.4 Library and the GladOS import

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-27 | **The Library is a page.** `/studio/library?tab=styles\|skills\|assets\|rules` and `/studio/library/styles/:id`, with a sub-tab pill group (Styles · Skills · Assets · Rules). `?sheet=library…` and `?sheet=style:<id>` redirect to the routes. Every 2.0 Library action stays: train, recipe, archive and restore, approve, reject and unreject, fork, set thumbnail, promote, dismiss and retire rules, ban, unban, rename, retag and move assets | `web/tests/e2e/studio-library.spec.ts` "routes, sheet redirects, every 2.0 action" | P4 | |
| W09-28 | **Styles grid.** 216 px columns of portrait cards about 216 × 349: a 9:16 thumb (its loop plays on hover; reduced motion shows the poster), the name, "{format} · {n} skills" and a status chip. Lettered variants group under their family (one family header, variant chips A, B, C). Imported rows carry a "From GladOS" chip | layout test `layout/studio-library-styles.spec.ts` (columns 216 ± 4, card 216 × 349 ± 8); `studio-library.spec.ts` "families group variants, From GladOS chip" | P4 | L-W09-5 |
| W09-29 | **Style page.** Name, status chip and "Version N"; the description; a 360 px portrait demo player on the left and Notes on the right; a version list where each version shows its own poster, loop and picker, its pinned skill version, gate report, and rejected or approved time; the lineage line "Forked from {parent} v{N}" | layout test `layout/studio-style.spec.ts` (player 360 ± 4, left of notes); `studio-library.spec.ts` "per-version media and lineage" | P4 | W09-35 |
| W09-30 | **Assets tab.** Filter chips (All, Music, SFX, Overlays, Logos, Fonts, Images, B-roll, Banned), search on the right, a dashed drop zone. Each asset shows its license ("licensed (paid)"), source and source link, preview, duration and size, its processing or failed state, and where it was used | layout test `layout/studio-library-assets.spec.ts`; `studio-library.spec.ts` "license and source shown, used in" | P4 | W09-37, L-W09-6 |
| W09-31 | **Rules tab.** Suggested, Universal and Per style sections. A `check` rule shows its check (read-only `code-block`) and "fired {n}". Reject-born rules show "From {style} v{N}". Rule history shows before and after | `studio-library.spec.ts` "rule sections, checks, origin, history" | P4 | W09-38 |
| W09-32 | **Skills tab.** When the mirror came from the import, a chip reads "Imported from GladOS. The first worker sync replaces it." (D22) | `studio-library.spec.ts` "imported mirror chip" | P4 | W09-34 |
| W09-33 | **Migration 245, import core:** `fos_import_runs`, `fos_import_items` (§6.1) | `importglados/schema_test.go` `TestImportSchema`; `TestEveryFosTableHasForcedRLSAndPolicy`; tenancy seeds | P4 | |
| W09-34 | **Migration 246, styles lineage and the skills origin:** families and variants, fork source, skill branch, promote fields, archive time; `fos_studio_skills.origin` | `library_gaps_test.go` `TestStyleLineage`, `TestSkillsOrigin` | P4 | |
| W09-35 | **Migration 247, version card media:** per-version poster, loop, picker, skill version, rejected and approved times | `TestStyleVersionMedia` | P4 | |
| W09-36 | **Migration 248, training sources:** trims, sha256, the version that added a source, analysis keys, an upload kind that needs only a storage key, the `analysed` state | `TestStyleSourcesImportShape` | P4 | |
| W09-37 | **Migration 249, asset license and details,** plus `fos_studio_asset_uses` | `TestAssetLicense` | P4 | |
| W09-38 | **Migration 250, rule checks:** `check`, `fired_count`, `suggested`, `origin` on rules; before and after on rule events; `category`, `same_as`, `rule_id` on notes | `TestRuleChecks`; 2.0's `TestRuleEventsAppendOnly` still green | P4 | |
| W09-39 | **Storage keys follow the code.** Every key Studio and the importer write is the 4-segment form `storage.ParseKey` accepts (§6.4), and M02 §6.14's 5-segment table is superseded by §6.4 here | `keys_test.go` `TestStudioKeysParse` | P4 | |
| W09-40 | **The importer command.** `desktop/backend-go/cmd/fos-import-glados` with the flags in §7.1; logic in `internal/founderos/studio/importglados`. `--as` must be an owner or admin of `--workspace` | `importglados/flags_test.go` `TestFlagsAndRole` | P4 | |
| W09-41 | **Read-only guarantees.** The source opens as `file:<path>?mode=ro` with `PRAGMA query_only = 1`; a statement guard allows only `SELECT` and `pragma_table_info`. It refuses a file with a non-empty `-wal` beside it, a path inside any git work tree or under `~/projects/glados`, and never writes under `--library`. The source's sha256 is recorded | `importglados/guards_test.go` `TestReadOnlyGuards` (subtests: ro and query_only, statement guard, WAL refusal, git tree refusal, library untouched) | P4 | |
| W09-42 | **Idempotent, with fixed ids.** `id = uuidv5(NS_GLADOS, workspace_id + "/" + entity + "/" + glados_id)`; `fos_import_items` keeps every source id. A re-run with an unchanged source makes zero writes and bumps no `updated_at`. A changed source with an untouched target updates it. Both changed is a `conflict`, kept as FounderOS has it unless `--prefer source` | `TestRerunZeroWrites`, `TestConflictPolicy`, `TestDeterministicIDs` | P4 | W09-33 |
| W09-43 | **Dry run unless `--apply`.** Without `--apply` the run writes only its `fos_import_runs` row (mode `dry`) and nothing to storage | `TestDryRunWritesOnlyRunRow` | P4 | |
| W09-44 | **The Library copied in, Finals linked to Drive.** Style media, per-version media, training sources, assets and previews are copied into FounderOS storage (local or S3), each write recording a `fos_usage_events` storage row; re-runs copy only new or changed files (`Store.Stat` plus size). Finals (`04 Finals`, 80.5 GB) are never copied: they get `<ws>/drive/<fileId>/<name>` keys from the `com.google.drivefs.item-id#S` xattr. A linked Final plays once M10's Google connection backs the Drive resolver; until then its player shows Not configured with Set up | `importglados/media_test.go` `TestMediaCopyAndLink` (temp library tree with xattrs); `studio-library.spec.ts` "linked final shows Not configured" | P4 | M10 Google for live play only |
| W09-45 | **Missing files reported, never faked.** Each case of §7.4 behaves as stated: required media missing skips the row (`missing_file` with every path tried); optional media missing imports the row with a null key (`missing_optional`); `07 Assets` falls back to `08 Assets` (`remapped`); the `Styles/<slug>/v<N>/` convention fills null paths (`found_by_convention`); `--media none` reports `skipped_no_media` and never writes a placeholder key | `TestMissingFiles` (table test, one row per case) | P4 | |
| W09-46 | **The dry-run report.** Per entity: new, update, same, conflict and skipped by reason; every limit breach (field, length, limit); values outside an enum; dropped links; missing and remapped files; bytes to copy and files to link; Drive ids found. Written as JSON and markdown and stored in `fos_import_runs.report`. The exit code is non-zero when anything blocks an apply | `TestReportGolden` (golden JSON and markdown from the fixture) | P4 | |
| W09-47 | **Tenancy.** Every write runs in `platform.WithWorkspaceTx` under `platform.JobScope(ctx, ws, "import:glados")` as `fos_app`, with FORCE RLS, in batches of 200 in dependency order; media copies run outside transactions and a row commits only after its key resolves. Workspace B can't read workspace A's imported rows | `TestImportTenancy` | P4 | |
| W09-48 | **No demo workspaces** (D23): the importer refuses a workspace whose `fos_workspace_flags.is_demo` is true | `TestRefusesDemoWorkspace` | P6 | W12's `fos_workspace_flags` (migration 266) |
| W09-49 | **Skills mirror, once** (D22): the importer always writes `fos_studio_skill_versions` (the mirror plus the 31 per-version snapshots), and writes `fos_studio_skills` only when the workspace has no worker-synced mirror, with `origin = 'import'`. The first `POST /fos-worker/studio/skills` replaces it and sets `origin = 'worker'` | `TestSkillsMirrorOnce` | P4 | W09-34 |
| W09-50 | **Open pages refresh.** An applied run emits one `studio.library.imported` event on the `studio` topic with its counts, and Library pages refetch. Admins see "From GladOS, imported {date}" with the run's counts and its report in the Library header | `TestImportEmitsEvent`; `studio-library.spec.ts` "refetch on import event, admin sees the run" | P4 | |
| W09-51 | **Edits, opt-in.** `--with edits` imports edits, versions and notes with research 02 §3.7's stage and status maps; their Finals link to Drive. The dry run says how many would land in Needs you, and `--set-aside-older-than` (default 14 days) sets aside imported edits in `in_edit` or `review` untouched for longer | `TestEditsImport` | P4 | |
| W09-52 | **Ideas import.** `cc_ideas` become ideas with `source = 'import'` and `captured_from = {kind: glados_idea, id}`; fingerprint collisions are reported, not merged; angle runs come with `angle_run` links; calendar entry collisions are reported and never overwrite; bodies over 8,000 are reported, never cut | `TestIdeasImport` | P4 | W09-11 |
| W09-53 | **The D21 runbook,** `docs/founderos/IMPORT-GLADOS.md`: the exact command Brody runs on the mini, how the file reaches this Mac, the sha check, the dry run, the apply, and deleting the snapshot afterwards (§7.6) | artifact `docs/founderos/IMPORT-GLADOS.md`; its commands are the ones `TestReadOnlyGuards` accepts | P4 | |
| W09-54 | **The first real dry run** on Brody's snapshot, with the counts (not the report, which names his work) logged in `BUILD-LOG.md` | `BUILD-LOG.md` row with counts per entity and the blocking reasons | P4 | D21 snapshot from Brody |

### 4.5 Footage, evidence and gates

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-55 | **Footage kept,** as a tab. Its Search tab no longer swaps itself for one block when nothing is indexed: the search field, facet chips and grid stay, and the grid holds "No footage indexed yet. Add a source." with Sources (§3.3) | `web/tests/e2e/studio-footage.spec.ts` "empty index keeps the search layout"; W11's layout-kept assertion | P4 | W11-21 |
| W09-56 | **Regions tagged.** Every Studio route marks its regions with `data-region` and lists them in W11's registry; Studio passes the layout-kept assertion with every dependency not set up and with the empty fixture | `honesty.spec.ts` (Studio cases) | P4 | W11-20, W11-21 |
| W09-57 | **Mocks.** `web/tests/e2e/mocks/studio.ts` serves the new routes and exports an `empty` fixture for W11's `data: 'empty'` mode | used by every W09 e2e and the honesty run | P4 | W11-22 |
| W09-58 | **Contract.** The fragments in §8 land in `docs/founderos/openapi/studio.yaml`; `node scripts/fos/api-bundle.mjs --check` and `npm run api:gen` show no drift | gate step 2; `internal/founderos/studio/contract_test.go` | P4 | |
| W09-59 | **Screenshot pairs** for chat empty, thread, history open, Queue, the machine window, the Library tabs and the style page | artifacts `research/v2/parity/studio-*.png` | P4 | W16 capture pipeline |
| W09-60 | **Quality bar.** Every new and changed Studio route passes the flicker harness in both modes, in the browser and the packaged app, with no clipping at the minimum window size from 100% to 150% zoom | W03 flicker harness run over Studio routes | P4 | W03 |

### 4.6 Asks from other workstreams

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W09-61 | **Ideas create for the phone** (W14's ask). `POST /ideas` replays its first answer for a repeated `Idempotency-Key`, and takes an optional `captured_at` (no more than 5 minutes ahead of the server clock) that becomes the idea's `created_at`, so an idea sent late keeps the time it was written | `TestIdeaCreateIdempotentCapturedAt` | P4 | |
| W09-62 | **Review-ready hook** (W14's ask). When a new version puts an edit at `review`, Studio publishes `edit.review_ready {edit_id, version, owner_user_id, handoff_user_id}` on the `studio` topic, once per version, for W14's notifier. `GET /queue`'s `review[]` (W09-25) is the To review list W14's phone Studio leads with | `TestReviewReadyOncePerVersion` | P4 | |
| W09-63 | **Importer plug-ins** (W04's ask). The importer's entity list is a registry. W04's `burn` package registers `usage`, and `--only usage` calls `burn.ImportGladOS` with the importer's guarded read-only source, the run's scope and its report section. A plug-in gets no other handle on the file, so the statement guard covers it too. `usage` joins the default set once registered; before that the report lists it as "not in this build" | `TestPluginGetsGuardedSource` (a fake plug-in's write attempt is refused) | P4 | W04-11 (P5) wires `usage` |
| W09-64 | **Agent avatars in Studio** (W05's ask). The Studio agent's turns in chat and the Team sheet draw W05's `<AgentAvatar>` | W05's `agent-avatars-everywhere.spec.ts › /studio/team`; `studio-chat.spec.ts` "agent turns show the avatar" | P5 | W05 `<AgentAvatar>` |

**Count:** 64 items.

---

## 5. Screens: regions and kit items

Parity screens are marked **parity**; their baseline is the named capture and research 01's layout record. Widths are at 1440 × 900 unless stated. The FounderOS shell differs from GladOS's, so the layout tests check widths, ratios, centring and order inside the content box, not absolute x positions.

### 5.1 Studio hub frame (every Studio route)

| Region | Contents | Kit items |
|---|---|---|
| Title row | "Studio", the tabs, page actions at the right end | `typography`, `pill-nav`, `badge`, `button`, `dropdown-menu` |
| Queue bar | done of total this session, under the tabs on Library, Calendar, Footage | `progress` |

### 5.2 Chat **parity** (`studio.png`, `studio--thread.png`, `studio--chats-open.png`)

| Region | Contents | Kit items |
|---|---|---|
| Show chats | icon button, top left of the chat area | `button`, `tooltip` |
| History column (closed by default) | Needs you lines, then threads by Today, Yesterday, 7 days, 30 days, Older; search; its own scroll | `scroll-area`, `item`, `input-group`, `collapsible`, `chip`; `sheet` below 900 px |
| Empty block (max 760) | "What do you need?", the hero composer, the status row, suggestions | `typography`, `ask` (hero), `model-selector`, `badge`, `button`, `suggestion`, `popover` (setup lines) |
| Thread column (760) | title, messages, cards, the inline player, the sticky composer | `message`, `message-scroller`, `tool`, `confirmation`, `task`, `card`, `aspect-ratio`, `video-player`, `toggle-group` (Note or Ask), `ask` |

### 5.3 Queue **parity** (`studio-queue.png`, `studio-queue--editor.png`)

| Region | Contents | Kit items |
|---|---|---|
| Summary row (2 : 1, 144 px) | Queue card; Spend card | `card`, `switch`, `progress`, `dot-number`, `stat`, `badge`, `button` |
| Machines | caps label, actions, 221 × 60 device tiles | `device-tile` (L-W09-2), device pictures (L-W09-3), `glow`, `button` |
| Machine window (480) | as W09-22 | `dialog`, `select`, `switch`, `alert-dialog`, `code-block`, `progress`, `badge`, `tooltip` |
| Now running | the hero job card | `render-queue` hero (L-W09-4) |
| Up next, waiting, held | rows | `render-queue` rows, `badge`, `select`, `button` |
| Waiting for your review, failed today | rows | `item`, `aspect-ratio`, `badge`, `button` |

### 5.4 Library **parity** (`studio-library.png`, `studio-library--assets.png`, `studio-library--rules.png`, `studio-library-styles-talking-head-reel.png`)

| Region | Contents | Kit items |
|---|---|---|
| Sub-tabs | Styles · Skills · Assets · Rules | `pill-nav` |
| Styles grid | 216 px portrait cards, family groups | `media-library` portrait (L-W09-5), `chip`, `badge`, `dialog` (train, recipe) |
| Style page | 360 px demo player, notes, versions, sources, gates | `video-player`, `item`, `table`, `badge`, `alert-dialog`, `slider`, `combobox` |
| Assets | chips, search, drop zone, grid | `chip`, `input-group`, drop zone (L-W09-6), `media-library`, `alert-dialog` |
| Rules | three sections, checks, history | `data-table`, `code-block`, `collapsible`, `dialog` |
| Skills | table, SKILL.md reader | `table`, `code-block`, `scroll-area`, `chip` |

The Calendar (`/studio/calendar`) and Watch keep their 2.0 regions; the idea sheet adds `combobox` (tags), `chip` (looks like), `alert-dialog` (merge) and `item` (links).

### 5.5 Library requests

Each is asked of the library session and logged in `BLOCKERS.md` as "library request: <name> (W09)" until it lands. Until then the screen builds its hooks, routes, loaders and tests and renders no custom UI in that slot (run rule 5).

| ID | Item | What it needs |
|---|---|---|
| L-W09-1 | `ask`, size `hero` | max width 760; textarea min 76 px at 15 px; a tool row under the field with leading (**+**) and trailing (mic, voice, send) slots; a persistent soft under-glow drawn from tokens |
| L-W09-2 | `device-tile` | 221 × 60; a device-picture slot, name, state line, live dot, an inner glow only while online; button semantics, selected and focus states, both modes |
| L-W09-3 | device pictures | MacBook, iMac, Mac mini, Mac Studio, Mac Pro, generic Mac and cloud, taken from GladOS's own device renders (`components/glassjaw/device-icon.tsx` and its assets), not redrawn (notes §1 "Assets") |
| L-W09-4 | `render-queue` hero | a tall poster slot, a device-picture slot, one segmented step bar per phase with "Step k of n", a Steps disclosure, `filmstripHeight` (48), a question slot; Up next rows with a "kind · origin · ask" line |
| L-W09-5 | `media-library` portrait | 216 px portrait cards (9:16 thumb, hover loop, two caption lines, chip slot) and a group header for families |
| L-W09-6 | drop zone | the dashed "Drop music, sound effects… anywhere on this tab" zone, if `media-library` has none |

---

## 6. Data and migrations

All in `desktop/backend-go/internal/database/migrations/`, named `<NNN>_fos_<what>.sql`. Every new table has `workspace_id uuid not null references workspaces(id) on delete cascade`, `enable` and `force row level security`, the SPEC §6.2 policy (`workspace_id = current_setting('app.workspace_id', true)::uuid`), an index led by `workspace_id`, and a tenancy seed in `internal/founderos/fostest`. New columns on existing tables inherit their table's forced RLS. Applied migrations are never edited.

### 6.1 Migrations

| # | File | Changes |
|---|---|---|
| 245 | `245_fos_import_core.sql` | **`fos_import_runs`:** `id uuid`; `source text` check `glados`; `source_sha256 char(64)`; `mode` check `dry\|apply`; `options jsonb`; `counts jsonb`; `report jsonb`; `actor text`; `started_at`, `finished_at null`. **`fos_import_items`:** pk `(workspace_id, source, entity, source_id)`; `target_table text`; `target_id text`; `source_sha char(64)` (normalized source row plus file sizes); `target_sha char(64)`; `run_id` → runs; `imported_at` |
| 246 | `246_fos_studio_styles_lineage.sql` | `fos_studio_styles` adds `family text null` (≤ 48), `variant text null` (`^[A-Z]$`), `forked_from jsonb null` `{style_id, version}`, `skill_branch text null` (≤ 120), `promoted_at null`, `promote_note text null` (≤ 300), `archived_at null`; index `(workspace_id, family)`. `fos_studio_skills` adds `origin text not null default 'worker'` check `worker\|import` (D22) |
| 247 | `247_fos_studio_style_versions_media.sql` | `fos_studio_style_versions` adds `poster_key`, `loop_key`, `picker_key text null`, `skill_version char(12) null`, `rejected_at null`, `approved_at null` |
| 248 | `248_fos_studio_style_sources_import.sql` | `fos_studio_style_sources` adds `in_s`, `out_s numeric null` (check `out_s > in_s` when both set), `sha256 char(64) null`, `version_added int null`, `analysis jsonb null` `{breakdown_key, measures_key}`; the kind check accepts `upload` with `storage_key` set and `upload_id` null; `state` adds `analysed` |
| 249 | `249_fos_studio_assets_license.sql` | `fos_studio_assets` adds `license text null` (≤ 300), `source text null` check `drop\|note\|import`, `source_url text null` (≤ 500), `md5 char(32) null`, `duration_s numeric null`, `width`, `height int null`, `alpha bool null`, `blend text null` (≤ 40), `preview_key text null`, `ban_rule_id uuid null`, `state text not null default 'active'` check `processing\|active\|failed`, `updated_at`; index `(workspace_id, md5)`. New **`fos_studio_asset_uses`:** pk `(asset_id, edit_id)`, `used_at` |
| 250 | `250_fos_studio_rules_checks.sql` | `fos_studio_rules` adds `check jsonb null` (required when `kind = 'check'` for new rows; imported rows report when absent), `fired_count int not null default 0`, `suggested jsonb null` `{scope, style_id, dismissed_edits[]}`, `origin jsonb null` `{style_id, version}`. `fos_studio_rule_events` adds `before jsonb null`, `after jsonb null` (still append-only). `fos_studio_notes` adds `category text null` (the rules' 11 values), `same_as uuid null`, `rule_id uuid null` |
| 251 | `251_fos_studio_ideas_search.sql` | `fos_studio_ideas` adds `tags text[] not null default '{}'` (≤ 20, each ≤ 40, lowercase; GIN), `source text not null default 'manual'` check `manual\|chat\|content_lab\|angle\|call\|voice\|import`, `captured_from jsonb null` (a Ref), `search_text text`, `search tsvector generated always as (to_tsvector('english', coalesce(search_text,''))) stored` (GIN), a `pg_trgm` GIN index on `title`, `fingerprint char(64)` with index `(workspace_id, fingerprint) where not archived and merged_into is null`, `merged_into uuid null`, `used_count int not null default 0`, `last_used_at null`, `archived_at null`; the `body` check becomes ≤ 8,000 |
| 252 | `252_fos_studio_idea_links.sql` | New **`fos_studio_idea_links`:** `idea_id` cascade; `kind` check `lab_idea\|angle_run\|edit\|thread\|message\|post\|idea`; `ref text`; `role` check `origin\|made\|reused\|related\|duplicate_of`; `created_by`; `created_at`; pk `(idea_id, kind, ref, role)`. New **`fos_studio_idea_oe`:** pk `(workspace_id, idea_id)`, `oe_signal_id text null`, `content_sha char(64)`, `state` check `pending\|ingested\|failed`, `error`, `ingested_at`. `fos_studio_angle_runs` adds `dropped jsonb null`, `pool text null`, `searched jsonb null`, `hook_index int null`, `step_note text null` (≤ 200) |
| 253 | `253_fos_studio_workers_device.sql` | `fos_studio_workers` adds `device text null` check `macbook\|imac\|mac_mini\|mac_studio\|mac_pro\|cloud` |
| 254 | (reserved) | W09 fixes after any of 245 to 253 is applied |

This closes research 02 §3.10's gaps 1 to 8: the import tables (1), families and variants (2), version card media (3), training sources (4), license and asset details (5), rule checks (6), note fields (7) and ideas (8). Gap 9, the storage-key table, is §6.4.

### 6.2 Ideas: how the parts fit

- **Postgres is the truth.** One Studio idea table holds calendar and bank ideas; Content Lab ideas stay in CINTEL and arrive by Send to Studio (W09-18). RLS, transactions, calendar foreign keys and the undo log all stay in one place.
- **OptimalEngine is a rebuildable index** (`fos_studio_idea_oe`). It can be Not configured or down, and capture and keyword find still work.
- **The fingerprint makes exact duplicates cheap and certain** at capture: one index lookup. Trigram and OE catch the fuzzy ones without blocking.
- **Links, not more foreign keys on the row,** give many edits per idea, Lab origin, the chat thread an idea came from, and reuse history.

### 6.3 Queue view

`GET /queue` adds `summary {pct, in_queue, running, waiting, eta_s | null}` and `review[] {edit_id, name, poster_url, version, created_at, unseen}` (edits at `review`, not set aside, oldest `stage_changed_at` first, as the brief's Review line). No table changes beyond 253.

### 6.4 Storage keys (supersedes M02 §6.14)

The 4-segment form `<ws>/<module>/<id>/<name>` that `storage.ParseKey` accepts (`internal/founderos/storage/types.go`), with `<prefix>-<uuid>` as the id segment, as `studio/uploads.go` writes it:

| Object | Key |
|---|---|
| Style poster, loop, picker | `<ws>/studio/style-<style_id>/{poster.jpg, loop.mp4, picker.mp4}` |
| Per-version card media | `<ws>/studio/style-<style_id>/v<N>-{poster.jpg, loop.mp4, picker.mp4}` |
| Demo and edit versions | `<ws>/studio/version-<edit_id>/v<N>.mp4`, `v<N>.jpg` |
| Training sources | `<ws>/studio/source-<source_id>/<sha>.mp4` |
| Assets and previews | `<ws>/studio/asset-<asset_id>/<file>`, `…/preview.<ext>` |
| Linked Drive files (Finals) | `<ws>/drive/<fileId>/<name>` |

Every byte written records a `fos_usage_events` row (`kind = storage`, `unit = bytes`, `cost_cents` null).

---

## 7. The importer: `fos-import-glados`

The design is research 02 §4, adopted here; this section fixes the choices it left open.

### 7.1 Shape

```
fos-import-glados
  --sqlite    /path/to/snapshot.db       # a .backup copy, never the live file
  --library   "/…/Content Library"       # optional; without it --media none
  --workspace <uuid>  --as <user id>     # required; owner or admin of that workspace
  --media     copy | link | none         # default: copy the Library, link 04 Finals
  --only      skills,styles,assets,rules,ideas   # the default set; usage once W04 registers it (W09-63)
  --with      edits                      # opt-in (W09-51)
  --set-aside-older-than 14d             # with --with edits
  --apply                                # without it, a dry run
  --prefer    founderos | source         # conflict policy, default founderos
  --report    out.json                   # also writes out.md beside it
```

Reads SQLite with `modernc.org/sqlite` (pure Go, already in `go.mod`); writes Postgres through `pgxpool` from `DATABASE_URL`. `NS_GLADOS` is a constant committed in code: `uuid.NewSHA1(uuid.NameSpaceURL, []byte("founderos:import:glados"))`.

### 7.2 Order

One transaction per batch of 200 rows per entity, in this order: skills, styles, demo edits and their versions, style versions, sources, rules and rule events, assets and asset uses, ideas, angle runs, calendar entries, then (with `--with edits`) edits, versions and notes. Bigserial tables (rule events) skip re-runs through `fos_import_items`.

### 7.3 Mapping

Research 02 §3.1 to §3.8 is the field map, with these rulings:
- `glassjaw_styles.version = 0` becomes 1 (FounderOS checks ≥ 1), reported.
- `archived_at`, `rejected_at`, `approved_at`, `promoted_at` now land in their new columns instead of being lost.
- `machine` has no FounderOS worker and is set null, reported.
- `glassjaw_rules.skill` set means scope `skill` with `skill_slug` (research 02 §3.6, unverified; the dry run lists every such row so Brody can see them before an apply).
- `preview_path` (the card montage) maps to `loop_key` whatever its length; M02's "3 s" for `loop_key` is a description, not a check.
- `demo-src/` and `demo-work/` are not imported; the Remotion source stays in Drive.
- Created and approved by: the `--as` user. GladOS team names are kept in `fos_import_items` for provenance.

### 7.4 Rows whose files are missing

| Case | Behaviour | Report code |
|---|---|---|
| A required key (`fos_studio_assets.storage_key`, `fos_studio_versions.video_key`) has no file | skip the row; a re-run after the file appears imports it | `missing_file` (relative path and every path tried) |
| An optional key (poster, loop, picker, preview, source `storage_key`) has no file | import the row with the key null; the UI shows its "No preview" state | `missing_optional` |
| A style whose media is all missing | import the row with its status and metadata; the card shows no media | `missing_optional` per key |
| `07 Assets/…` not found | try `08 Assets/…` | `remapped` |
| A null path, but `Styles/<slug>/v<N>/demo.mp4` exists | use it | `found_by_convention` |
| `--media none` | rows that need media are not written | `skipped_no_media` |
| A Final has no Drive id xattr | the version is skipped (its `video_key` is required) | `missing_file` with reason `no_drive_id` |

### 7.5 Media

- **Copy** uses `storage.Store.Put` or `PutMultipart` (50 MB parts) and checks `Store.Stat` and size first, so a re-run copies only what is new or changed. About 1.7 GB for the Library (styles 1.27 GB, assets 0.31 GB, training 0.14 GB, research 02 §2). Reading them from a streamed Drive downloads that much.
- **Link** reads `com.google.drivefs.item-id#S` and copies nothing. A changed Drive id updates the key on a re-run.
- Linked files play through M10's Drive resolver. With fakes on, or before Google is connected, the resolver is `NotConfiguredDrive` and the player says Not configured with Set up.

### 7.6 D21: the snapshot, and how it reaches this Mac

`docs/founderos/IMPORT-GLADOS.md` (W09-53) holds these steps:

1. **On the Mac mini**, Brody runs:
   ```
   sqlite3 ~/projects/glados/data/glados.db ".backup '$HOME/glados-snapshot-$(date +%F).db'"
   shasum -a 256 ~/glados-snapshot-*.db
   ```
   SQLite's `.backup` uses the backup API, so it is consistent while GladOS runs. Last night's file from `~/GladOS-Backups/<date>/` works too, because it is already a `.backup` snapshot.
2. **He copies the file** to this Mac by AirDrop or USB, into `~/FounderOS-import/` (outside any git work tree), runs `shasum -a 256` there, and checks it matches. `chmod 600` the file: it is his whole database, including CRM, finances and brand deals.
3. **Dry run:** `fos-import-glados --sqlite ~/FounderOS-import/glados-snapshot-<date>.db --library "<Content Library path>" --workspace <id> --as <user>`. He reads the markdown report.
4. **Apply:** the same command with `--apply`.
5. **Delete the snapshot** once he's happy. The importer prints this reminder at the end of an applied run.

The importer reads only the tables in research 02 §1.1. It refuses the live file (a non-empty `-wal` beside it), any path inside a git work tree, and anything under `~/projects/glados`.

---

## 8. Contract fragments (`docs/founderos/openapi/studio.yaml`)

New and changed routes under `/api/v1/fos/studio`. Role minimums follow M02 §5.2.

```yaml
/ideas:
  get:   # member; x-action-class: read
    parameters: [q, tags (csv), pillar, unscheduled (bool), made (bool), archived (bool),
                 mode (keyword|semantic, default keyword), cursor, limit]
    200: { items: [Idea], next_cursor, index: postgres|postgres+optimal_engine,
           oe: { state: live|not_configured|error, setup?: "/connections#optimal_engine", error? } }
  post:  # manager; write; Idempotency-Key (a replay returns the first answer)
    body: IdeaInput  # title required; tags[≤20]; body ≤ 8000;
                     # captured_at? (≤ server now + 5 min) becomes created_at
    201: { idea: Idea, looks_like: [{ id, title, similarity, via: trigram|optimal_engine }] }
    409: { code: idea_exists, idea: Idea }
/ideas/{id}/merge:   # manager; write
  post: { body: { into: uuid }, 200: { idea: Idea, undo_until }, 409: [merge_too_long, already_merged] }
/ideas/{id}/again:   # manager; write
  post: { 201: { idea: Idea } }     # writes a `reused` link
/ideas/{id}/links:   # member read; manager write
  get:    { 200: { items: [IdeaLink] } }
  post:   { body: { kind, ref, role }, 201: IdeaLink }
  delete: { parameters: [kind, ref, role], 204 }
/queue:
  get: # adds:
    200: { summary: { pct, in_queue, running, waiting, eta_s: integer|null },
           review: [{ edit_id, name, poster_url, version, created_at, unseen }] }
/workers/{id}:
  patch: { body: { device?: macbook|imac|mac_mini|mac_studio|mac_pro|cloud|null } }
/styles, /styles/{id}:   # Style gains
  Style: { family, variant, forked_from: { style_id, version }|null, skill_branch,
           promoted_at, promote_note, archived_at, imported: bool,
           versions: [{ number, poster_url, loop_url, picker_url, skill_version,
                        gate_report, rejected, reject_lines, rejected_at, approved_at }] }
/assets:  # Asset gains
  Asset: { license, source, source_url, md5, duration_s, width, height, alpha, blend,
           preview_url, ban_rule_id, state: processing|active|failed, used_in: [edit_id] }
/rules:   # Rule gains
  Rule: { check: object|null, fired_count, suggested: object|null, origin: { style_id, version }|null }
/skills:  # gains origin: worker|import
/imports:        # admin; read
  get: { 200: { items: [{ id, source, mode, counts, started_at, finished_at }] } }
/imports/{id}:   # admin; read
  get: { 200: { id, source, source_sha256, mode, options, counts, report } }
```

**Agent tools** (M05 registry, Studio agent): `studio_capture_idea` (class write, tier T1, args `{title, hook?, body?, tags?, pillar?, day?}`) and `studio_search_ideas` (class read, args `{q?, tags?, made?, unscheduled?, mode?, limit ≤ 12}`, card `idea_list`).

**Streams** (`x-sse-events` on the `studio` topic): `library.imported {run_id, counts}`; `edit.review_ready {edit_id, version, owner_user_id, handoff_user_id}`, once per version.

**Worker route change:** `POST /fos-worker/studio/skills` sets `origin = 'worker'` on every row it writes.

---

## 9. Env

| Variable | Default | What |
|---|---|---|
| `FOS_IDEAS_LOOKS_LIKE` | `0.6` | trigram similarity on the title that makes a "Looks like" suggestion |
| `FOS_IDEAS_OE_MIN` | unset | the OptimalEngine score that also makes one. Unset means OE hits show only in semantic search, until Brody tunes a number |

Both go in `.env.example` and `SETUP.md` with the item that reads them (W09-12).

---

## 10. Risks

1. **The snapshot is sensitive at rest.** It is his whole GladOS database. Mitigation: the runbook's `chmod 600`, a folder outside any git tree, the importer reading only the §1.1 tables, and the deletion reminder.
2. **Row counts are unknown** until the first dry run (research 02 §0.1). Item W09-54 is blocked on D21; every other import item is proven on the golden fixture built from GladOS's DDL.
3. **Copying 1.7 GB from a streamed Drive** downloads that much and can stall on a slow link. Mitigation: re-runs copy only what changed; the report gives bytes to copy before any apply.
4. **Linked Finals don't play until M10's Google connection is live.** The Library says so honestly; nothing pretends to play.
5. **Imported edits could flood Needs you.** Mitigation: edits are opt-in, the dry run counts them, and stale ones are set aside (W09-51).
6. **Removing the player dock** changes how note mode finds "the" player. Mitigation: exactly one active inline player per thread, and the player tests in W09-07.
7. **Moving the Needs-you brief off the landing** could hide work. Mitigation: two paths to it (history column, suggestion), and the Queue tab badge. Brody can overrule (Q-W09-1).
8. **Library items arrive late.** The screens build behind them and log the request, as in 2.0.

---

## 11. Open questions, mapped to master §11

Each default lets the build continue.

| # | Question | Default | Master §11 |
|---|---|---|---|
| D21 | Who runs `.backup` on the mini, and how the file gets here | Brody runs the command in §7.6 (or copies last night's backup) and moves the file by AirDrop or USB. The importer refuses the live file | D21 |
| D22 | May the import write the skills mirror once? | Yes, once, with `origin = 'import'`; the first worker sync replaces it | D22 |
| D23 | His real styles in the demo workspace? | No. The importer refuses demo workspaces | D23 |
| Q-W09-1 | Where the Needs-you brief lives once the landing is only the composer | The top of the history column, plus the "What needs me?" suggestion | new row for §11 |
| Q-W09-2 | Should edits import by default? | No: `--with edits`, with stale ones set aside after 14 days | new row for §11 |
| Q-W09-3 | Library as a page or a sheet | A page at `/studio/library`, as in GladOS; the old sheet links redirect | new row for §11 |
| Q-W09-4 | Does `glassjaw_rules.skill` mean skill scope? | Yes; the dry run lists every such rule before an apply | new row for §11 (research 02 §6.9) |
| Q-W09-5 | The OE score that makes a "Looks like" suggestion | Unset until Brody picks one from real use; trigram 0.6 meanwhile | new row for §11 |
