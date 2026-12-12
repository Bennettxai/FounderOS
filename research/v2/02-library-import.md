# 02. GladOS Studio library import: research for the next FounderOS spec

Input for `spec/NEXT-SPEC-NOTES.md` §9 (Library import, Ideas) and §12 (demo workspace separation). Researched 2026-11-23.

**Sources.**
- GladOS: `brodyautomates/glados-private` at `origin/main` = `35231b1b2` (2026-11-23), read with `git show` and `git grep` only. Paths below are relative to that tree.
- FounderOS: `~/projects/FounderOS-2.0` at `f624265`: `spec/modules/M02-studio.md` §4, §6.8, §6.14; `SPEC.md` §6.2, §6.14; migrations `185` to `194` and `210`; `internal/founderos/{storage,studio,oe,platform}`.
- This Mac: a read-only survey of SQLite files (copies only) and of the Content Library folders, metadata only (names, counts, logical sizes; no file was opened or downloaded).

**Tags.** VERIFIED means read in code, a doc or on disk at the cited place. INFERRED means my reading of the evidence. UNVERIFIED means a claim I couldn't check.

---

## 0. Findings that change the spec

1. **His live Studio rows aren't on this Mac.** GladOS's always-on instance runs on the Mac mini. Its launchd job pins `GLADOS_DATA_DIR=~/projects/glados/data` (`docs/MINI-DEPLOY.md:99`), so the database is the mini's `~/projects/glados/data/glados.db`. Nightly `.backup` snapshots go to the mini's `~/GladOS-Backups/<date>/`, mirrored to `/Volumes/GLADOS SERVER/GladOS-Backups` (`scripts/mini-backup.sh:15-19`). Neither is mounted here. VERIFIED: I surveyed 19 SQLite files on this MacBook (dev checkouts, audit states, filming copies, the 2026-10-09 backup). Four had a non-empty WAL, so I copied them with their WAL and recounted. None has `glassjaw_styles`, `glassjaw_assets`, `glassjaw_skills` or `glassjaw_rules`, and the four Studio-era dev databases hold 0 edits, versions, notes and ideas. **Row counts are unknown until the importer's first dry run reads a mini snapshot.**
2. **His media is on this Mac.** The Content Library is the BrodyAutomates shared drive, streamed by Google Drive for desktop at `~/Library/CloudStorage/GoogleDrive-<account>/Shared drives/BrodyAutomates/Content Library`. That folder holds every style folder, asset, training source and final (§2). GladOS stores only paths relative to this root (`lib/glassjaw/media.ts:4-14`).
3. **GladOS has no style-versions table.** A style's versions are the versions of its demo edit: `glassjaw_versions` rows where `edit_id = glassjaw_styles.demo_edit_id`, plus `rejected_at` and `rejected_note` (`lib/glassjaw/training-store.ts:94-96, 301`; `library-store.ts:142-145`). The style row keeps only a counter, `version`, and the latest `gate_report`. Each version's gates, skill snapshot and card media live on disk in `Styles/<slug>/v<N>/`. FounderOS has the same shape (a `style_demo` edit plus `fos_studio_style_versions`), so versions map, but per-version media and skill pins need new columns.
4. **Asset rows carry a license claim that FounderOS can't hold.** For example, every song Brody drops is stamped `"<operator>: licensed (paid)"` (`library-store.ts:33`). `fos_studio_assets` has no license, source or source URL column. Importing as-is drops a legal claim, so assets need a `license` column before they import.
5. **Rules of kind `check` lose their check.** GladOS stores the check in `check_json`; `fos_studio_rules` has `kind = 'check'` but no column for it.
6. **The spec and the code disagree on Studio storage keys.** M02 §6.14 lists 5-segment keys (`<ws>/studio/versions/<edit_id>/v<n>.mp4`). `storage.ParseKey` accepts exactly 4 segments (`internal/founderos/storage/types.go:107-130`), and Studio code flattens to `<ws>/studio/<prefix>-<id>/<name>` (`studio/uploads.go:50`). The importer follows the code; the next spec should fix §6.14.
7. **Media can be linked to Drive instead of copied, with no network.** Drive for desktop exposes each file's Drive id as the extended attribute `com.google.drivefs.item-id#S` (checked on one asset: 33 chars, which matches FounderOS's id pattern). The importer can write `<ws>/drive/<fileId>/<name>` keys, the form Studio already uses for Drive clips (`studio/uploads_store.go:171-177`). They play once M10's Google connection backs the Drive resolver; until then the resolver is `NotConfiguredDrive` and the UI says Not configured.
8. **Neither system stores ideas well.** GladOS searches ideas with an in-memory substring match (`lib/studio-chat/tools-calendar.ts:576-598`), and FounderOS searches with `title ILIKE` (`studio/calendar.go:612`). Neither has tags, full-text search, near-duplicate detection or a reuse history. §5 proposes a design.

---

## 1. GladOS's library model

All stores open the same SQLite file, `resolveDbPath()`: `GLADOS_DB`, otherwise `<data dir>/glados.db` (`lib/db-path.ts`; `lib/paths.ts`). Studio uses `getGlassjaw()` (`lib/glassjaw/store.ts:2200-2210`) and the calendar uses `getHub()` (`lib/content-hub/store.ts:1187-1196`). WAL mode is on. Every migration is additive (`ALTER TABLE … ADD COLUMN` behind `pragma_table_info` checks), so a column list is the `CREATE` plus the added lists cited.

### 1.1 Tables

| Entity | Table | Columns (type as declared) | Source |
|---|---|---|---|
| Style | `glassjaw_styles` | `id` TEXT pk (the slug); `name`; `description`; `format`; `aspect`; `skills` JSON `[slug]`; `notes`; `graded` 0/1/null; `inspiration` JSON `[]`; `thumb_path`, `preview_path`; `sample_edit`; `position`; `archived_at`; `created_at`, `updated_at`. Added: `status` (default `ready`), `version` (default 0), `demo_edit_id`, `loop_path`, `picker_path`, `gate_report` JSON, `test_footage`, `machine`, `skill_version`, `skill_branch`, `family`, `variant`, `forked_from` (`<parent>@v<N>`), `approved_at`, `promoted_at`, `promote_note`, `name_set_by` (`pipeline`\|`operator`\|null) | `lib/glassjaw/styles-store.ts:25-41, 62-80, 330, 420`; `library-store.ts:125` |
| Style seed | `glassjaw_styles_meta` | 4 starter styles seeded once: `talking-head-reel`, `split-screen-demo`, `vlog`, `youtube-long` | `styles-store.ts:50-56, 120-125` |
| Style source | `glassjaw_style_sources` | `id` INTEGER; `style_id`; `kind` `link\|upload\|edit`; `ref`; `in_s`, `out_s`; `path` (`07 Skill Training/<slug>/sources/<sha>.mp4`, or a final); `sha256`; `duration_s`; `status` `queued\|fetched\|analysed\|failed`; `reason`; `breakdown_path`, `measures_path`; `added_at`; `version_added` | `styles-store.ts:86-103, 130-135, 147`; `training-store.ts:29` |
| Skill (pipeline mirror) | `glassjaw_skills` | `slug` pk; `name`; `description`; `version` (sha256 of the folder, 12 hex); `body` (SKILL.md); `synced_at`; `removed_at`. Current version only; there's no history table | `styles-store.ts:16-24` |
| Edit | `glassjaw_edits` | `id` TEXT; `shoot_id`; `video` (≤160); `name`; `format` null; `brand` (≤80); `due_on`; `stage`; `progress`; `stage_changed_at`; timestamps. Added: `handoff`, `handoff_user`, `handoff_at`, `main_cut`, `kind` (`style_demo` for a style's demo), `style_id` | `store.ts:47-60, 680-686`; `library-store.ts:123`; `schemas.ts:54-57` |
| Version | `glassjaw_versions` | pk `(edit_id, number)`; `video_path`; `poster_path`; `duration_s`; `created_at`. Added: `seen_at`, `rejected_at`, `rejected_note` | `store.ts:61-69, 720-725`; `library-store.ts:142-145` |
| Note | `glassjaw_notes` | `id` INTEGER; `edit_id`; `version`; `at_ms`; `body`; `status` `draft\|new\|fixing\|fixed\|cant_do`; `reason`; `request_id`; timestamps. Added: `scope` (default `edit`), `lesson`, `category`, `suggested_scope`, `same_as`, `rule_id` | `store.ts:70-81`; `rules.ts:24`; `library-store.ts:115-122` |
| Asset | `glassjaw_assets` | `id` TEXT; `name`; `kind` (8 kinds); `tags` JSON; `drive_path`; `md5`; `size`; `duration_s`; `width`, `height`; `alpha`; `blend`; `source` `drop\|note\|import`; `source_url`; `note_id`; `license`; `preview`; `status` `processing\|active\|banned\|failed`; `reason`; `used_in` JSON; timestamps. Added: `upload_id`, `kind_hint`, `ban_rule_id`, `matched_title` | `library-store.ts:77-100, 146-151`; `library.ts:38-43` |
| Rule | `glassjaw_rules` | `id` INTEGER; `text`; `why`; `scope` `edit\|style\|universal`; `edit_id`, `style_id`, `skill`; `category` (11, the same list as FounderOS); `kind` `prose\|check`; `check_json`; `hard`; `status` `active\|suggested\|dismissed\|retired`; `source` `note\|import\|ban\|manual\|reject`; `evidence` JSON note ids; `fired`; `created_by`; timestamps. Added: `suggested_scope`, `suggested_style_id`, `dismissed_edits`, `origin_style_id`, `origin_version` | `library-store.ts:46-66, 133-140`; `library.ts:7-16, 149` |
| Rule history | `glassjaw_rule_events` | `id` INTEGER; `rule_id`; `at`; `actor`; `action`; `before_json`, `after_json` | `library-store.ts:67-75` |
| Calendar idea | `cc_ideas` | `id` INTEGER; `title`; `day`; `pillar`; `hook`; `body`; `format`; `cta`; `tam`; `type` (default `main`; one of `main\|trial\|prompt_pack\|ad\|other`); `length_s`; `platforms` JSON; `notes`; `shoot_id`; `footage_url`; `piece_id`; timestamps; `archived_at`. No length limits in the table | `lib/content-hub/store.ts:106-126`; `types.ts:3` |
| Idea footage | `cc_idea_shoots` | pk `(idea_id, shoot_id)`; `created_at` | `lib/glassjaw/intake-store.ts:72-77` |
| Angle research | `cc_angle_runs` | `id`; `idea_id`; `status` (`writing`, `ready`, …); `step_note`; `pool`; `searched`; `angles_json` (3 angles, each with a Content Lab `labIdeaId` and hooks); `dropped_json`; `picked` (the `labIdeaId`); `hook_index`; `error`; timestamps | `content-hub/store.ts:155-170`; `angles-job.ts:76-108` |
| Calendar slot | `cc_entries` | `day`; `position`; `piece_id` or `idea_id`; `platforms` JSON; `time`; `draft` | `content-hub/store.ts:128-143` |
| Content Lab idea | `lab_ideas` (+ `lab_scripts`, `lab_script_versions`) | `id` TEXT; `title`; `cluster_id`; `angle`; `tension_json`; `format_family`; `strand_json`; `hook_recs_json`; `evidence_json`; `timing`; `fit`; `thin`; `status`; `dismiss_reason`; `acted_on_at` | `lib/db.ts:1053-1087` |

Out of scope for this import:
- **Footage index.** Shots, tags and transcripts aren't in `glados.db`. They sit on the mini's external drive behind the `footage serve` gateway (`lib/footage/client.ts:16-28`).
- **The generic `skills` table** (`lib/db.ts:302`). It's the agent-skill registry, not Studio.

### 1.2 Files on disk (all relative to the Content Library root)

| What | Path | Source |
|---|---|---|
| Trained style, per version | `01 Brands/Brody Automates/Styles/<slug>/v<N>/{demo.mp4, poster.jpg, picker.mp4, preview.mp4, gates.json, skill/<slug>/…, demo-src/ or demo-work/}` | test fixtures `loopPath`/`pickerPath`/`posterPath`/`previewPath`; on-disk tree (§2) |
| Hand-made style | `Styles/<slug>/{poster.jpg, preview.mp4, preview.gif}` | on disk |
| Style card media columns | `thumb_path` = poster, `preview_path` = card montage (served as the card "loop"), `picker_path` = dropdown loop, `loop_path` = demo loop | `lib/glassjaw/style-media.ts:28-34`; `styles-store.ts:57-61` |
| Training sources | `07 Skill Training/<slug>/sources/<sha>.mp4` | `training-store.ts:29` |
| Assets | `08 Assets/<Kind>/<file>`; previews `08 Assets/<Kind>/_previews/<id>.(png\|mp4\|jpg)`. Kind folders: Music, SFX, Overlays, Logos, Fonts, Images, B-roll, Other | `lib/glassjaw/library.ts:59-71` |
| Finals and posters | `04 Finals/…`, `04 Finals/_posters/` | `lib/content-hub/library.ts:25`; fixtures |
| Uploads in flight | `<data dir>/glassjaw-uploads` on the mini (`GLASSJAW_UPLOAD_DIR`) | `lib/glassjaw/uploads.ts:53` |
| Skill bodies (source of truth) | `skills/<slug>/SKILL.md` in `glassjaw-pipeline` | `styles-store.ts:4-8` |

Path drift: test fixtures use `07 Assets/…` (`drivePath: '07 Assets/Music/a.m4a'`), but the real folder and `ASSETS_ROOT` are `08 Assets`. Older rows may carry either. UNVERIFIED which.

### 1.3 Versions and approval states

- **Style lifecycle.** `training → review → ready | archived` (`styles-store.ts:128`). Every style made before training is `ready`. Each training run bumps `version` and renders the demo edit's version N. The gate report of version N is written onto the style row (latest only); version N's own `gates.json` stays on disk.
- **Approve and promote.** Approve sets `approved_at`; promote sets `promoted_at` and `promote_note`.
- **Reject.** Reject sets `rejected_at` and `rejected_note` on that version, which is then never a revision base (`training-store.ts:452`). The typed lines become rules with `source = 'reject'`, `origin_style_id` and `origin_version` (`library-store.ts:133-140`).
- **Revise.** Revise adds timecoded notes on the newest non-rejected version and reruns as N+1 (`training-store.ts:442-470`).
- **Fork (round 2).** Fork makes a new style from version N of another. It shares a `family`, takes a letter `variant`, sets `forked_from = <parent>@v<N>`, and reuses the parent's analysed sources (`training-store.ts:368-433`).
- **Sources.** `queued → fetched → analysed | failed`.
- **Edits.** Stages `in_progress → review → finished → posted` (`rules.ts:8`). Notes go `draft → new → fixing → fixed | cant_do`, and `cant_do` needs a reason (`rules.ts:24, 124`).
- **Assets.** `processing → active | failed`, plus `banned`. A ban writes a rule (`ban_rule_id`).
- **Skills.** One current version per slug, a 12-hex sha256 of the folder, the same scheme FounderOS uses (M02 §6.8). `removed_at` marks a slug gone from the pipeline. Older bodies exist only as per-version snapshots in style folders.

---

## 2. What exists on this Mac

| Kind | Where | Count | Size (logical) | State |
|---|---|---|---|---|
| Studio rows (styles, versions, assets, rules, skills mirror, ideas) | the mini's `~/projects/glados/data/glados.db` | **unknown** | n/a | **Not on this Mac.** 19 local databases checked; none has the library tables (§0.1) |
| Style folders | `Styles/` | 33: 25 trained, 8 hand-made | 1.27 GB (2.35 GB including the `_testbench` folder, 1.08 GB, which is not a style) | present |
| Style versions on disk | `Styles/<slug>/v<N>/` | 42 version folders across 25 styles; numbering has gaps (for example v1, v3, v4, v5: rejected or failed runs leave no folder, INFERRED) | in the above | present |
| Per-version files | same | `demo.mp4` 42, `poster.jpg` 42, `gates.json` 36, `picker.mp4` 34, `preview.mp4` 34, skill snapshots 31, demo sources 30 | in the above | present; the oldest versions predate picker and preview |
| Hand-made style media | `Styles/<slug>/` | 8 each of `poster.jpg`, `preview.mp4`, `preview.gif` | in the above | present. The seeded `vlog` and `youtube-long` have no folder (INFERRED: rows without media) |
| Assets | `08 Assets/<Kind>/` | 315 files: SFX 299, Music 9, B-roll 2, Images 2, Fonts 1, Logos 1, Overlays 1 | 305 MB (SFX 241, Music 64) | present |
| Asset previews | `08 Assets/<Kind>/_previews/` | 317 | 1.3 MB | present |
| Training sources and reports | `07 Skill Training/` | 40 files across 6 slugs: 7 mp4, 13 json, 10 jpg, 10 md | 140 MB | present |
| Finals (edit versions, posters) | `04 Finals/` | 1,868 files: 892 mp4, 897 jpg (708 in `_posters`) | 80.5 GB | present; which ones rows reference is unknown |
| Pipeline skills | local `glassjaw-pipeline` worktree `skills/` (`655f3ea`, 2026-11-19) | 11 skill folders | 1.5 MB | present; trained-style skills live on pipeline branches (`skill_branch`) and in the per-version snapshots |

**Whether files referenced by rows are present** can't be answered without the rows. Folder by folder:
- Every folder the importer needs exists here.
- 25 of 33 styles have demo, poster and gates per version.
- 8 trained versions lack a picker and preview.
- The asset count (315) is the ceiling for active asset rows that have files.

The importer's dry run gives the per-row answer (§4.6).

---

## 3. Mapping onto FounderOS

Conventions for every row:
- `workspace_id` is the target workspace.
- `id` is a deterministic UUIDv5 of `(workspace_id, entity, glados_id)` (§4.3).
- `created_by`, `approved_by` and `owner_user_id` are the importing user (`--as`), because GladOS users don't exist in FounderOS.
- Times are copied. Text over a FounderOS limit is reported in the dry run, never silently cut.

### 3.1 Styles: `glassjaw_styles` → `fos_studio_styles` (189)

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| `id` (slug) | `slug`; `id` = UUIDv5 | slug must match `^[a-z0-9-]{1,48}$`; report misses |
| `name` | `name` (1..60) | report over 60 |
| `name_set_by` `pipeline`/`operator`/null | `name_set_by` `training`/`user`/`user` | |
| `description` | `description` (≤300) | null → `''` |
| `format`, `aspect` | `format`, `aspect` | same value sets |
| `skills` `[slug]` | `skills` `[{slug, version}]` (≤12) | version = `skill_version` for the style's own trained skill, else the mirror's current version at import. **Gap:** a hand-made style never pinned a version |
| `notes` | `notes` (≤4,000) | |
| `graded` | `graded` | |
| `inspiration` | `inspiration` (≤20, each ≤400) | |
| `thumb_path` | `poster_key` | `thumb_key` stays null (INFERRED: FounderOS's thumb is a smaller poster, absent in GladOS) |
| `preview_path` (card montage) | `loop_key` | M02 defines `loop_key` as 3 s; the montage's length is UNVERIFIED |
| `picker_path` | `picker_key` | |
| `loop_path` (demo loop) | the demo edit's version `video_key` (§3.2) | |
| `sample_edit` | dropped | equals `demo_edit_id` after training (`training-store.ts:358`) |
| `position` | `position` (0..1000) | clamp and report |
| `status`, `archived_at` | `status`; `archived_at` set → `archived` | **gap:** the archive timestamp is lost |
| `version` | `version` | GladOS default 0 for untrained styles; FounderOS checks ≥1, so 0 → 1 |
| `demo_edit_id` | `demo_edit_id` | the imported `style_demo` edit |
| `gate_report` | `gate_report` | |
| `test_footage` | `test_footage` | same set (`training-store.ts:26`) |
| `machine` | `train_worker_id` | **gap:** GladOS editor ids (`macbook`, `glassjaw-editor-N`) have no FounderOS worker; set null |
| `approved_at` | `approved_at` | |
| `family`, `variant`, `forked_from` | none | **new columns needed.** The Library groups lettered variants by family; without these his variants show as unrelated styles |
| `skill_version`, `skill_branch`, `promoted_at`, `promote_note` | none | **new columns needed** (or one `source_meta jsonb`) |
| none | `purpose` | null |

### 3.2 Style versions → `fos_studio_style_versions` (189) + the demo edit in 187

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| demo edit `glassjaw_edits` (`kind = 'style_demo'`) | `fos_studio_edits` `kind = 'style_demo'`; `name` = the style name (≤80); `format` = the style's; `stage` mapped (§3.7); `owner_user_id` = `--as` | hidden from search, the brief and the Calendar, as in M02 §6.8 |
| `glassjaw_versions.number` | `fos_studio_style_versions.number` and `fos_studio_versions.number` | gaps in numbering are allowed by both PKs |
| `video_path` | `fos_studio_versions.video_key` (NOT NULL) | a missing file skips the version (§4.5) |
| `poster_path` | `fos_studio_versions.poster_key` | |
| `duration_s` | `duration_s` (>0) | |
| `seen_at`, `created_at` | `seen_at`, `created_at` | |
| `rejected_at`, `rejected_note` | `rejected = true`; `reject_lines` = the note split into lines (≤20 × 300) | **gap:** the rejection time is lost |
| disk `v<N>/gates.json` | `fos_studio_style_versions.gate_report` | |
| disk `v<N>/demo.mp4`, `poster.jpg` | fallback for `video_key` and `poster_key` when the row's path is null or missing (reported as "found by convention") | |
| disk `v<N>/picker.mp4`, `preview.mp4` | none | **new columns needed** on `fos_studio_style_versions`: `poster_key`, `loop_key`, `picker_key`. Without them the Library can show only the latest version's card media. `fos_studio_versions.preview_key` is a muted hover clip, a different thing |
| disk `v<N>/skill/<slug>/` | a `fos_studio_skill_versions` row (version = folder hash, M02 §6.8) | **new column needed:** `fos_studio_style_versions.skill_version char(12)` |
| disk `v<N>/demo-src/`, `demo-work/` | none | not imported; the Remotion source stays in Drive. Open question 6.9 |

### 3.3 Training sources: `glassjaw_style_sources` → `fos_studio_style_sources` (189)

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| `kind = 'link'`, `ref` | `url` (≤400) | M02 §6.8's host allow-list is a service rule, not a check. Import anyway and report off-list hosts |
| `kind = 'edit'`, `ref` = `<editId>@v<N>` | `edit_id` | only when that edit is imported; otherwise drop and report |
| `kind = 'upload'` | `upload_id` (the check requires it) | **gap:** needs a synthetic `fos_studio_uploads` row (`state = 'complete'`, `purpose = 'style_source'`), or the check relaxed to accept `storage_key` |
| `path` | `storage_key` | copy or link (§3.9) |
| `status` `queued/fetched/analysed/failed` | `state` `waiting/fetched/fetched/failed` | **gap:** `analysed` is lost |
| `reason` | `error` | |
| `duration_s` | `duration_s` (≤900) | |
| `in_s`, `out_s`, `sha256`, `breakdown_path`, `measures_path`, `version_added` | none | **gap.** Trims and which version added a source matter for revise and fork. Add `in_s`, `out_s`, `sha256`, `version_added` and `analysis jsonb {breakdown_key, measures_key}` |

### 3.4 Skills: `glassjaw_skills` → `fos_studio_skills` + `fos_studio_skill_versions` (189)

- **Field mapping.** Same shape: slug (FounderOS pattern `^[a-z0-9][a-z0-9._-]{0,79}$`), name, description, 12-hex version, body (≤256 KB) and `removed_at`.
- **Policy conflict.** M02 §6.8 says the mirror is written only by `POST /fos-worker/studio/skills`. Recommendation:
  - The importer always writes `fos_studio_skill_versions`, the history from the mirror plus the 31 per-version snapshots.
  - It writes `fos_studio_skills` only when the workspace has no synced mirror yet.
  - The first worker sync then replaces the mirror, as designed, and nothing is lost because old bodies stay in versions.

### 3.5 Assets: `glassjaw_assets` → `fos_studio_assets` (190)

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| `name`, `kind`, `tags` | `name` (1..120), `kind` (same 8), `tags` (≤20) | |
| `drive_path` | `storage_key` (NOT NULL) | fall back from `07 Assets/` to `08 Assets/`, reported; a missing file skips the row (§4.5) |
| `size` | `size_bytes` | the on-disk size wins when they differ, reported |
| none | `mime` | from the extension (`storage.ContentTypeFor`) |
| `status = 'banned'`, `reason` | `banned`, `ban_reason` (≤300), `banned_at` = `updated_at` (INFERRED) | |
| `status = 'processing'` or `'failed'` | none | **gap:** no state column. Default: skip and report |
| `used_in` JSON | `used_count` = its length | **gap:** the list itself. Add `fos_studio_asset_uses (asset_id, edit_id, used_at)` |
| `license`, `source`, `source_url`, `note_id`, `matched_title` | none | **new columns needed.** `license` and `source_url` are required for music: the license is his payment claim |
| `md5`, `duration_s`, `width`, `height`, `alpha`, `blend` | none | **new columns needed** (`md5` for dedupe; the others are what the editor reads when it places an overlay) |
| `preview` | none | **new column** `preview_key`; 317 previews exist |
| `ban_rule_id` | none | **new column** `ban_rule_id uuid` |
| `upload_id`, `kind_hint`, `updated_at` | none | drop; `updated_at` lands in the import map |

### 3.6 Rules: `glassjaw_rules` → `fos_studio_rules`, `glassjaw_rule_events` → `fos_studio_rule_events` (190)

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| `text`, `why` | `body` (1..500), `why` (≤300) | |
| `scope` + `skill` | `scope`. When `skill` is set, scope `skill` with `skill_slug` (UNVERIFIED that GladOS's `skill` column means skill scope) | edit-scoped rules need their edit imported, else drop and report |
| `category`, `kind`, `hard`, `status`, `source` | same columns | identical value sets; FounderOS adds `chat` |
| `check_json` | none | **new column** `check jsonb`; without it a `check` rule is inert |
| `evidence` (note ids) | `evidence` (mapped note UUIDs) | the ids resolve only if notes are imported |
| `fired` | none | `seen_count` means something else; **new column** `fired_count` |
| `suggested_scope`, `suggested_style_id`, `dismissed_edits`, `origin_style_id`, `origin_version` | none | **new columns** `suggested jsonb`, `origin jsonb {style_id, version}` |
| rule events | `fos_studio_rule_events` (append-only, `bigserial` id) | `before_json` and `after_json` are lost (**gap**). The UUIDv5 trick doesn't apply to a bigserial table, so re-runs skip by the import map |

### 3.7 Edits, versions, notes (opt-in, `--with edits`)

- **Edit fields.**
  - Stage: `in_progress → in_edit`, `review → review`, `finished → approved`, `posted → posted`.
  - `format` null → the style's format, else `short-form` (reported).
  - `name` ≤80.
  - `brand`, `video`, `main_cut`, `shoot_id` have no column. The Board's main cut is out of scope (M02 §10). Shoots need the Footage import, which is out of scope.
  - `handoff` `brody_only` → `owner_only`.
- **Notes.**
  - Status: `draft → open`, `new → sent`, `fixing → fixing`, `fixed → fixed`, `cant_do → cant_do`.
  - `body` 1..1,000 (reported when longer).
  - `author_kind = 'user'`.
  - `scope` and `lesson` map directly.
  - `category`, `suggested_scope`, `same_as`, `rule_id` are a **gap**.
- **Versions.** Version media for ordinary edits live in `04 Finals` (80.5 GB). Default `--media link` for them, never copy.

### 3.8 Ideas: `cc_ideas` and friends → 191

| GladOS | FounderOS | Rule or gap |
|---|---|---|
| `title` | `title` (1..200) | |
| `day`, `pillar`, `format`, `cta`, `tam` | same columns (pillar ≤80, format ≤80, cta ≤120, tam ≤500) | |
| `hook`, `body`, `notes` | `hook` (≤500), `body` (≤2,000), `notes` (≤4,000) | GladOS has no limits, and angle-written bodies are full scripts. Expect `body` overflow; §5 proposes raising it |
| `type` | `type` | same 5 values; GladOS defaults to `main`, FounderOS to `other` |
| `length_s`, `platforms` | `length_s` (1..7,200), `platforms` (the six) | drop unknown platforms, reported |
| `footage_url` | `footage_url` (≤500) | |
| `piece_id` | `edit_id` | only via the `cc_links` row from piece to glassjaw edit, and only with `--with edits` |
| `archived_at` | `archived = true` | timestamp lost (**gap**) |
| `shoot_id`, `cc_idea_shoots` | `fos_studio_idea_shoots` | needs shoots, which are out of scope; drop and report |
| `cc_angle_runs` | `fos_studio_angle_runs` | `angles_json` → `angles` (3 × `{title, hook, why, sources}`); `picked` (a lab idea id) → the 1-based index of that angle. **Gap:** `dropped_json`, `pool`, `searched`, `hook_index`, `step_note` and the `labIdeaId` link |
| `cc_entries` (idea rows) | `fos_studio_entries` | unique `(day, position)` collides with entries already in FounderOS; report a conflict and never overwrite |
| `lab_ideas` | not Studio | live in the CINTEL service (M03), linked by `fos_lab_handoffs`; a Content Lab import is a separate job |

### 3.9 Media through FounderOS storage

Keys follow the code's 4-segment form, `<ws>/<module>/<id>/<name>` (`storage/types.go:88-130`), with module `studio` and `<prefix>-<uuid>` as the id segment, as `objKey` does (`studio/uploads.go:50`). They are served only through `GET /api/v1/fos/media/:token` via `Service.sign` (SPEC §6.14).

| Object | Copy mode key | Link mode key |
|---|---|---|
| Style poster, loop, picker | `<ws>/studio/style-<style_id>/{poster.jpg, loop.mp4, picker.mp4}` | `<ws>/drive/<fileId>/<name>` |
| Per-version card media | `<ws>/studio/style-<style_id>/v<N>-{poster.jpg, loop.mp4, picker.mp4}` | same |
| Demo versions | `<ws>/studio/version-<edit_id>/v<N>.mp4`, `v<N>.jpg` | same |
| Training sources | `<ws>/studio/source-<source_id>/<sha>.mp4` | same |
| Assets and previews | `<ws>/studio/asset-<asset_id>/<file>`, `…/preview.<ext>` | same |

- **Copy.** Uses `storage.Store.Put` / `PutMultipart` (50 MB parts), local or S3. Each write records a `fos_usage_events` row (`kind = storage`), as M02 §6.14 requires.
- **Link.** Reads the Drive id from the `com.google.drivefs.item-id#S` xattr and copies nothing. It needs M10 Google access to the shared drive.
- **None.** Rows only. Optional media keys stay null; rows whose required media is missing are skipped (§4.5).

### 3.10 Consolidated schema gaps (for the next spec's migrations)

1. `fos_import_runs`, `fos_import_items` (§4.3). New.
2. `fos_studio_styles`: `family`, `variant`, `forked_from jsonb`, `skill_branch`, `promoted_at`, `promote_note`, `archived_at`.
3. `fos_studio_style_versions`: `poster_key`, `loop_key`, `picker_key`, `skill_version`, `rejected_at`, `approved_at`.
4. `fos_studio_style_sources`: `in_s`, `out_s`, `sha256`, `version_added`, `analysis jsonb`; allow `kind = 'upload'` with only `storage_key`; add an `analysed` state.
5. `fos_studio_assets`: `license`, `source`, `source_url`, `md5`, `duration_s`, `width`, `height`, `alpha`, `blend`, `preview_key`, `ban_rule_id`, `state` (`processing|active|failed`), `updated_at`; plus a new `fos_studio_asset_uses`.
6. `fos_studio_rules`: `check jsonb`, `fired_count`, `suggested jsonb`, `origin jsonb`.
7. `fos_studio_notes`: `category`, `same_as`, `rule_id`.
8. Ideas: §5.
9. M02 §6.14's key table: rewrite to the 4-segment form the code uses.

---

## 4. The import tool: `fos-import-glados`

### 4.1 Shape

- **Location.** `desktop/backend-go/cmd/fos-import-glados/main.go`, beside `cmd/fos-catalog-gen` and `cmd/reembed`. The logic lives in `internal/founderos/studio/importglados/` so tests can drive it.
- **Reading SQLite.** `modernc.org/sqlite` (pure Go, already in `go.mod`).
- **Writing Postgres.** `pgxpool` from `DATABASE_URL`, as `cmd/sync-optimalos` does.
- **Usage:**

```
fos-import-glados
  --sqlite   /path/to/snapshot.db          # a .backup copy, never the live file
  --library  "/…/Content Library"          # optional; without it: --media none
  --workspace <uuid>  --as <user id>       # required; must be an owner or admin of that workspace
  --media    copy | link | none            # default link for 04 Finals, copy for the rest
  --only     skills,styles,assets,rules,ideas[,edits]
  --apply                                  # without it the run is a dry run
  --prefer   founderos | source            # conflict policy, default founderos
  --report   out.json  (+ out.md)
```

### 4.2 Read-only guarantees

1. **Read only.** It opens the source as `file:<path>?mode=ro`, sets `PRAGMA query_only = 1`, and runs no statement other than `SELECT` and `pragma_table_info`.
2. **Consistent snapshots only.** It refuses a file with a non-empty `-wal` beside it: copying a live WAL database can produce a torn copy (`docs/MINI-DEPLOY.md`, Backups). The input is a `sqlite3 glados.db ".backup x.db"` snapshot or one of the mini's nightly backups. It records the file's sha256 in the run.
3. **No writes to GladOS.** It never writes under `--library` (stat, xattr and read only) and never touches a glados-private checkout. It refuses a `--sqlite` path inside any git work tree.
4. **Table by table.** It reads only the tables in §1.1. Each is detected with `pragma_table_info`; a missing table is reported, not fatal, so older snapshots work.
5. **No demo workspaces.** It refuses a demo workspace (§12: real rows never enter a demo workspace). The flag check lands with the demo workspace build.

### 4.3 Idempotency and source ids

- **Deterministic ids.** `id = uuidv5(NS_GLADOS, workspace_id + "/" + entity + "/" + glados_id)`. Re-runs hit the same primary key, so writes are `INSERT … ON CONFLICT (id) DO UPDATE`. Composite-key tables (versions, skill versions) use their natural keys. Bigserial tables (rule events) go through the map.
- **New `fos_import_runs`.** Columns: `id`, `workspace_id`, `source` (`glados`), `source_sha256`, `mode` (`dry|apply`), `options jsonb`, `counts jsonb`, `report jsonb`, `actor`, `started_at`, `finished_at`. RLS as in SPEC §6.2.
- **New `fos_import_items`.** Primary key `(workspace_id, source, entity, source_id)`, plus `target_table`, `target_id text`, `source_sha` (hash of the normalized source row plus file sizes), `target_sha`, `imported_at` and `run_id`. This keeps every GladOS id, and it's the provenance a "From GladOS" badge or a later Content Lab import can use.
- **Re-run rules.**
  - Unchanged `source_sha`: skip, so no write and no `updated_at` bump. `fos_touch_updated_at` would otherwise stamp every re-run.
  - Changed source with the target untouched since import (`target_sha` matches): update.
  - Both changed: report a `conflict`. Keep FounderOS's row unless `--prefer source`.
- **Media.** Before a copy it checks `Store.Stat(key)` and size, so a re-run copies only what's new or changed. A link re-reads the xattr; a changed Drive id updates the key.

### 4.4 Tenancy and RLS

- **Scope.** Every write runs in `platform.WithWorkspaceTx` under `platform.JobScope(ctx, ws, "import:glados")` (`platform/tx.go:41`, `types.go:165`): the `fos_app` role with `SET LOCAL app.workspace_id`, and FORCE RLS applies. There is no bypass path, matching SPEC §6.2's rule for workers and system jobs.
- **Batches.** One transaction per entity batch of 200 rows, in dependency order: skills, styles, demo edits and versions, style versions, sources, rules, assets, ideas, angle runs, entries.
- **Media outside transactions.** File copies run outside transactions; a row commits only after its media key resolves.
- **Tests.**
  - A golden SQLite fixture built from the GladOS DDL strings: run twice and expect zero writes the second time.
  - Workspace B can't read workspace A's imported rows.
  - A missing-file case.
  - A conflict case.
  - A demo-workspace refusal.

### 4.5 Rows whose files are missing

| Case | Behaviour |
|---|---|
| A required key (`fos_studio_assets.storage_key`, `fos_studio_versions.video_key`) has no file | skip the row; report `missing_file` with the relative path and the paths tried. A re-run after the file appears imports it |
| An optional key (poster, loop, picker, preview, source `storage_key`) has no file | import the row with the key null; report `missing_optional`. The UI then shows its honest "No preview" state |
| A style whose media is all missing | import the row anyway, with status and metadata; the card shows no media |
| `07 Assets/…` not found | try `08 Assets/…`; report `remapped` |
| A path is null but the folder convention has the file (`Styles/<slug>/v<N>/demo.mp4`) | use it; report `found_by_convention` |
| `--media none` | required media can't resolve, so those rows are reported `skipped_no_media`, never written with placeholder keys (house rule: honest or absent) |

### 4.6 Dry-run report

Per entity:
- counts of `new`, `update`, `same`, `conflict` and `skipped` (by reason);
- each limit breach, with field, length and limit (for example `cc_ideas.body` over 2,000);
- values outside an enum;
- dropped links (shoots, edits not imported, off-list source hosts);
- missing and remapped files;
- bytes to copy and files to link;
- whether each Drive id was found.

The report is written as JSON and as markdown, also stored in `fos_import_runs.report`. The exit code is non-zero when anything blocks an apply.

---

## 5. Ideas storage

### 5.1 What exists

| | GladOS | FounderOS 2.0 now |
|---|---|---|
| Stores | `cc_ideas` (calendar and bank) and `lab_ideas` (Content Lab candidates), linked only through angle runs | `fos_studio_ideas` and CINTEL ideas, linked by `fos_lab_handoffs` (one per Lab idea) |
| Capture | Calendar dialog; chat calendar tools | `POST /studio/ideas`; Send to Studio (M03 §6.10) |
| Find | substring of every word over title, hook, body, notes and format, in memory (`tools-calendar.ts:586-597`) | `title ILIKE` (`calendar.go:612`) |
| Tags | none (pillar only) | none (pillar only) |
| Dedupe | none | Send to Studio is idempotent per Lab idea; nothing else |
| Reuse | one `piece_id`, one shoot plus `cc_idea_shoots`; angle runs | one `edit_id`; `fos_studio_idea_shoots`; angle runs |
| Provenance | none | `fos_lab_handoffs`; Lab angle and grounding flattened into `notes` text |
| Semantic | none | none (OE indexes footage only: `fos_studio_oe_docs`) |

### 5.2 Proposed design

**Keep one Studio idea table and keep Content Lab ideas separate, linked.** A calendar idea and a bank idea are the same object at different stages, so splitting them forces copies and duplicates. Content Lab ideas are machine candidates at much higher volume, with fit, evidence and dismissals; they stay in CINTEL and are promoted by Send to Studio.

Changes to `fos_studio_ideas` (one migration):

| Column | Why |
|---|---|
| `tags text[]` (≤20, each ≤40, lowercased and deduped by the service) + GIN index | find and reuse across pillars ("hooks", "founderos", "client-proof"); free tags, not a taxonomy, because ideas are open-ended |
| `source text` check `manual\|chat\|content_lab\|angle\|call\|voice\|import`; `captured_from jsonb` (a Ref, M02 §7.2) | provenance as data, not prose in `notes` |
| `search_text text` (title, hook, body, notes, tags, pillar, format; set by the service) + `search tsvector generated always as (to_tsvector('english', coalesce(search_text,''))) stored` + GIN | the pattern `fos_studio_shots` already uses. Full-text search works with no OE |
| trigram index on `title` (`pg_trgm`, already used for `fos_studio_edits.name`) | typo-tolerant find and near-duplicate checks |
| `fingerprint text` = sha256 of the normalized title + hook (lowercase, punctuation stripped, whitespace collapsed); index `(workspace_id, fingerprint) where not archived and merged_into is null` | exact-duplicate check at capture in one index lookup |
| `merged_into uuid null` | merges keep history, and links to the merged idea redirect |
| `used_count int`, `last_used_at` | reuse ranking: bumped when an idea starts an edit, is scheduled, or is made again |
| raise `body` to 8,000 | GladOS bodies have no limit, and angle and Lab script bodies already hit M03's 2,000 truncation |

New tables:
- **`fos_studio_idea_links`.** Columns: `idea_id`, `kind` (`lab_idea|angle_run|edit|thread|message|post|idea`), `ref text`, `role` (`origin|made|reused|related|duplicate_of`), `created_by`, `created_at`; pk `(idea_id, kind, ref, role)`. It records many edits per idea ("made", "made again") without widening the row, Content Lab origin as a link (Send to Studio writes it in the same transaction as `fos_lab_handoffs`), and the chat thread where an idea was captured.
- **`fos_studio_idea_oe`.** Pk `(workspace_id, idea_id)`, `oe_signal_id`, `content_sha`, `state`, `error`, `ingested_at`. It mirrors `fos_studio_oe_docs`. The sweep ingests changed ideas through `oe.Ingest` with `Genre: "idea"`, `Node: "studio/ideas"` and `SourceID: "studio:idea:<uuid>"` (`internal/founderos/oe/client.go:157-164`).

**Capture.**
- Only a title is required.
- Entry points:
  - the composer;
  - a Studio chat tool `capture_idea` (T1, saves at once with a 10-minute Undo, like notes under SC5);
  - Send to Studio;
  - a call or meeting import;
  - mobile.
- The service normalizes tags, computes the fingerprint and runs the duplicate check before insert.

**Find.**
- One query path, `GET /studio/ideas?q=&tags=&pillar=&unscheduled=&made=`, which the chat's `search_ideas` also calls.
- Postgres answers first (`websearch_to_tsquery` plus trigram on the title); it always works.
- When OE is set up, `mode=semantic` adds `oe.Search(mode: hybrid)` hits, mapped back by `source_id` and merged by reciprocal rank fusion.
- The response says which index answered. When OE isn't configured it says so, with a Set up link: honest, never silently degraded.

**Dedupe.**
1. An exact fingerprint match among live ideas returns `409 idea_exists` with the existing idea. The chat replies "You already have this one" and offers Open, Merge or Keep both.
2. Near matches (trigram similarity on the title ≥ 0.6, or a top OE hit above a threshold Brody tunes) appear as "Looks like" chips on the capture receipt. They are never merged automatically, because a false merge loses an idea and a false "looks like" costs one glance.
3. Merge keeps the older idea, appends the newer one's text to its notes, moves its links, and sets `merged_into`. It can be undone within 10 minutes.

**Reuse.**
- "Make again" creates a new idea with a `reused` link to the original.
- Ideas that became videos stay findable (`made` links), so "what have I already made about X" is one query.
- `used_count` and `last_used_at` rank the bank.
- Angle runs and Lab ideas stay attached as links, so research done once is reused.

Why this design:
- **Postgres stays the truth.** It has RLS, transactions, calendar foreign keys and the undo log.
- **OE is a rebuildable index.** It can be Not configured or down, and finding ideas must still work.
- **The fingerprint makes exact dupes cheap and certain at capture.** Trigram and OE catch the fuzzy ones without blocking.
- **Links instead of more foreign keys on the row.** They give many-to-many reuse and provenance without widening the row.

**GladOS ideas under this design.**
- `source = 'import'`; `captured_from = {kind: 'glados_idea', id}` (the id is also in `fos_import_items`).
- Tags start empty.
- Fingerprint collisions with existing FounderOS ideas are reported, not merged.
- Angle runs come with `angle_run` links.
- A picked `labIdeaId` becomes a `lab_idea` link only after a Content Lab import maps it to a CINTEL id. Until then it stays in the import map.

---

## 6. Risks and open questions

1. **Brody has to supply a snapshot from the mini.** I can't reach it: there are no network calls in this research, and it isn't mounted. The snapshot is a full `glados.db` (brand deals, CRM, finances as well as Studio), so it's sensitive at rest. The importer reads only the §1.1 tables, but the file should live in a scratch folder and be deleted after the run. *Open: who runs `.backup` on the mini, and how does the file reach this Mac (USB, AirDrop)?*
2. **Row counts are unknown,** so effort and duration estimates are provisional until the first dry run.
3. **Copy or link by default.** Copying styles, assets and training sources is about 1.7 GB (styles 1.27 GB without `_testbench`, assets 0.31 GB, training 0.14 GB). Reading them from a streamed Drive downloads that much. Finals are 80.5 GB, so link only. Link needs M10's Google connection to the BrodyAutomates shared drive; with fakes on, the resolver is Not configured. *Recommendation: copy the Library (styles, assets, sources); link Finals.*
4. **Assets must wait for the `license` column.** Importing music without it drops his paid-license claims. Recommendation: block the assets step until the column exists.
5. **Skills mirror authority** (§3.4). Writing `fos_studio_skills` from an import is an exception to M02 §6.8. *Open: allow it once, or wait for the first worker sync?*
6. **Owner mapping.** All `created_by`, `approved_by` and `owner_user_id` values become the importing user. GladOS team members (`handoff_user`, rule `created_by`) have no FounderOS identity, so their names are lost unless kept in the import map.
7. **Demo workspace (§12).** The importer refuses demo workspaces. *Open: for filming, does Brody want his real styles in the demo workspace? If so, that needs a deliberate "copy into demo" path that strips licenses, notes and rules, not this importer.*
8. **Path drift** between `07 Assets` and `08 Assets`, and old rows whose paths predate the `Styles/<slug>/v<N>/` layout, are handled by fallbacks. Every one is reported, so none is silent.
9. **Unverified readings.** Whether the GladOS card montage is ≤3 s (FounderOS `loop_key`); whether `glassjaw_rules.skill` means skill scope; whether `demo-src/` (Remotion source per version) should be imported or linked. *Open.*
10. **Live UI.** The importer writes rows directly, so no Studio SSE events fire and open pages won't refresh. *Open: emit one workspace event (`studio.library.imported`) at the end of an applied run?*
11. **Content Lab ids.** Angle runs point at GladOS `lab_ideas` ids that don't exist in CINTEL. They link only after a Content Lab import, a separate job tied to the §10 redesign.
12. **Migration numbers.** The new tables and columns in §3.10 and §5.2 need numbers from the next spec's coordinator range. `210` and `211` are taken; `194` is closed.
