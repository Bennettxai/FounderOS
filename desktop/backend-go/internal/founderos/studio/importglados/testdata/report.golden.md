# GladOS import: dry run

- Snapshot sha256: `fixture`
- Media: copy. Entities: skills, styles, assets, rules, ideas, usage. With: edits. Conflicts keep FounderOS's row.

## Blocking

- styles Bad Slug!: the slug doesn't fit FounderOS's ^[a-z0-9-]{1,48}$
- styles long-name: name is 70 characters, over the 60 limit
- ideas 2: body is 9000 characters, over the 8000 limit

## Counts

| Entity | New | Update | Same | Conflict | Skipped |
|---|---|---|---|---|---|
| skills | 2 | 0 | 0 | 0 | 0 |
| skill_versions | 3 | 0 | 0 | 0 | 0 |
| demo_edits | 2 | 0 | 0 | 0 | 0 |
| styles | 3 | 0 | 0 | 0 | 1 invalid |
| demo_versions | 2 | 0 | 0 | 0 | 1 missing_file |
| style_versions | 3 | 0 | 0 | 0 | 0 |
| edits | 3 | 0 | 0 | 0 | 0 |
| versions | 1 | 0 | 0 | 0 | 1 missing_file |
| sources | 3 | 0 | 0 | 0 | 1 missing_file |
| rules | 7 | 0 | 0 | 0 | 0 |
| rule_events | 4 | 0 | 0 | 0 | 0 |
| assets | 5 | 0 | 0 | 0 | 1 missing_file |
| ideas | 5 | 0 | 0 | 0 | 1 invalid |
| angle_runs | 1 | 0 | 0 | 0 | 1 idea_not_imported |
| entries | 3 | 0 | 0 | 0 | 0 |
| notes | 3 | 0 | 0 | 0 | 0 |
| idea_edits | 1 | 0 | 0 | 0 | 0 |
| asset_uses | 1 | 0 | 0 | 0 | 1 edit_not_imported |
| usage | 0 | 0 | 0 | 0 | 0 |

## Files

- To copy: 21 files, 219 bytes.
- Already there: 0 files.
- To link on Drive: 2 files (2 Drive ids found, 1 missing).

## Edits

- 3 edits import; 1 would land in Needs you; 1 are set aside (untouched for more than 14 days).

## Plug-ins

- usage: ran

## styles

- long-name: version 0 became 1 (FounderOS counts from 1)
- vlog: version 0 became 1 (FounderOS counts from 1)

Over a limit (reported, never cut):

| Row | Field | Length | Limit |
|---|---|---|---|
| long-name | name | 70 | 60 |

Values outside FounderOS's set:

| Row | Field | Value | Used |
|---|---|---|---|
| Bad Slug! | id | Bad Slug! | - |

Dropped:

| Row | What | Why |
|---|---|---|
| talking-head-reel | machine macbook | GladOS editors have no FounderOS worker; set to none |
| vlog | skill brody-vlog-edit | not in the skills mirror, so there's no version to pin |

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| long-name | thumb_path | missing_optional | - | 01 Brands/Brody Automates/Styles/long-name/poster.jpg; Styles/long-name/poster.jpg |
| long-name | preview_path | missing_optional | - | 01 Brands/Brody Automates/Styles/long-name/preview.mp4; Styles/long-name/preview.mp4 |
| talking-head-punchy | thumb_path | missing_optional | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/poster.jpg | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/poster.jpg |
| talking-head-punchy | preview_path | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-punchy/preview.mp4; Styles/talking-head-punchy/preview.mp4 |
| vlog | thumb_path | found_by_convention | 01 Brands/Brody Automates/Styles/vlog/poster.jpg | 01 Brands/Brody Automates/Styles/vlog/poster.jpg |
| vlog | preview_path | found_by_convention | 01 Brands/Brody Automates/Styles/vlog/preview.mp4 | 01 Brands/Brody Automates/Styles/vlog/preview.mp4 |

## demo_versions

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| demo-th@v1 | video_path | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/demo.mp4 | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/demo.mp4 |
| demo-th@v1 | poster_path | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/poster.jpg | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/poster.jpg |
| demo-thp@v1 | video_path | missing_file | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/demo.mp4 | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/demo.mp4; Styles/talking-head-punchy/v1/demo.mp4 |

## style_versions

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| talking-head-reel@v1 | poster | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/poster.jpg | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/poster.jpg |
| talking-head-reel@v1 | loop | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/preview.mp4; Styles/talking-head-reel/v1/preview.mp4 |
| talking-head-reel@v1 | picker | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-reel/v1/picker.mp4; Styles/talking-head-reel/v1/picker.mp4 |
| talking-head-reel@v2 | poster | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/poster.jpg | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/poster.jpg |
| talking-head-reel@v2 | loop | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/preview.mp4 | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/preview.mp4 |
| talking-head-reel@v2 | picker | found_by_convention | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/picker.mp4 | 01 Brands/Brody Automates/Styles/talking-head-reel/v2/picker.mp4 |
| talking-head-punchy@v1 | poster | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/poster.jpg; Styles/talking-head-punchy/v1/poster.jpg |
| talking-head-punchy@v1 | loop | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/preview.mp4; Styles/talking-head-punchy/v1/preview.mp4 |
| talking-head-punchy@v1 | picker | missing_optional | - | 01 Brands/Brody Automates/Styles/talking-head-punchy/v1/picker.mp4; Styles/talking-head-punchy/v1/picker.mp4 |

## edits

- e-old: format was empty; short-form used

Dropped:

| Row | What | Why |
|---|---|---|
| e-old | video | FounderOS has no column for it (kept in the import map) |
| e-posted | video | FounderOS has no column for it (kept in the import map) |
| e-reel | brand | FounderOS has no column for it (kept in the import map) |
| e-reel | video | FounderOS has no column for it (kept in the import map) |

## versions

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| e-old@v1 | video_path | missing_file | 04 Finals/Old/old-v1.mp4 | no_drive_id |

## sources

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| 1 | measures_path | missing_optional | 07 Skill Training/talking-head-reel/sources/missing.measures.json | 07 Skill Training/talking-head-reel/sources/missing.measures.json |
| 3 | path | missing_optional | 07 Skill Training/talking-head-reel/sources/gone.mp4 | 07 Skill Training/talking-head-reel/sources/gone.mp4 |

## rules

- 4: has skill "brody-dialogue-cut", so it imports scoped to that skill
- 6: a check rule without its check (imported; FounderOS needs one before it runs)

## rule_events

Values outside FounderOS's set:

| Row | Field | Value | Used |
|---|---|---|---|
| 3 | action | shuffle | edited |

## assets

- a1: size 999 in GladOS, 11 on disk; the disk wins

Files:

| Row | Field | Code | Path | Tried |
|---|---|---|---|---|
| a2 | drive_path | remapped | 08 Assets/SFX/whoosh.wav | 07 Assets/SFX/whoosh.wav; 08 Assets/SFX/whoosh.wav |
| a2 | preview | missing_optional | - | 08 Assets/SFX/_previews/a2.png; 08 Assets/SFX/_previews/a2.mp4; 08 Assets/SFX/_previews/a2.jpg |
| a3 | preview | missing_optional | - | 08 Assets/Overlays/_previews/a3.png; 08 Assets/Overlays/_previews/a3.mp4; 08 Assets/Overlays/_previews/a3.jpg |
| a4 | drive_path | missing_file | 08 Assets/SFX/lost.wav | 08 Assets/SFX/lost.wav |
| a5 | preview | missing_optional | - | 08 Assets/Images/_previews/a5.png; 08 Assets/Images/_previews/a5.mp4; 08 Assets/Images/_previews/a5.jpg |
| a6 | preview | missing_optional | 08 Assets/Fonts/_previews/a6.png | 08 Assets/Fonts/_previews/a6.png |

## ideas

Over a limit (reported, never cut):

| Row | Field | Length | Limit |
|---|---|---|---|
| 2 | body | 9000 | 8000 |

Values outside FounderOS's set:

| Row | Field | Value | Used |
|---|---|---|---|
| 6 | type | weird | other |

Dropped:

| Row | What | Why |
|---|---|---|
| * | 1 idea shoot links | shoots need the Footage import, which is out of scope |
| 1 | platform myspace | not one of FounderOS's six |
| 6 | shoot sh-1 | shoots need the Footage import |

## notes

- 2: can't do without a reason; one was written
- 3: no version; v1 used

## usage

- The snapshot has no usage_daily table.
- 0 machines' usage history.
