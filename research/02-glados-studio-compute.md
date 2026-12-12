# 02. GladOS Studio cluster and Compute: research for the FounderOS 2.0 Studio spec

Source: shallow clone of `brodyautomates/glados-private` (main, 2026-11-20), read only. Paths below are relative to that clone (call it `GP/`). Tags: VERIFIED = read in the code or a doc at the cited path; INFERRED = my reading of what the evidence implies. Researched 2026-11-22.

## 0. Findings that change the spec

1. **The render pipeline is not in this repo.** GladOS holds the tracker, queue, library and worker API. Cutting and rendering live in a separate private repo, `brodyautomates/glassjaw-pipeline` (Python CLI `glassjaw`, Remotion in `motion/`, whisper, rclone, Claude Code sessions, DaVinci Resolve on the MacBook). VERIFIED: `docs/projects/content-calendar/SPEC-v2.md` (D14, §8.4, §8.5), `docs/projects/content-calendar/SPEC-intake.md` §5.4. FounderOS 2.0 must either port that pipeline or rebuild it; this research can only describe its contract with GladOS.
2. **There is no Studio chat agent in GladOS.** No chat component or route in `components/glassjaw/`, `components/content-hub/`, `app/studio/`, `lib/glassjaw/` (rg for "chat" hits only ManyChat). Today the "chat" is Brody typing into a Claude Code terminal on a Mac ("organize the dump" runs the same command as the button, SPEC-intake §4.5). VERIFIED: `docs/projects/content-calendar/SPEC-intake.md` lines 56, 295-303. GladOS has only a generic read-only per-agent chat with a spend-confirm gate (`lib/agents/chat.ts`, `app/api/agents/[id]/chat/route.ts`), unrelated to Studio. The Studio chat is a new build for 2.0.
3. **Skills are not hidden in GladOS.** The Library > Skills tab shows each SKILL.md read only, to Brody and team members. VERIFIED: `docs/projects/content-calendar/SPEC-intake.md` §7, `app/studio/library/page.tsx`, `lib/glassjaw/manifest.ts` (team may GET `/api/glassjaw/skills`). What is hidden is the machinery: skills ship to each editor machine inside `bundle.tgz` and the user never signs in on a box. VERIFIED: `lib/glassjaw/editor-boot.ts` header. "Skills run inside the sandbox, user sees only chat" is a 2.0 design decision, not a GladOS behaviour.
4. **No spec in the clone contains "pull any footage from my camera roll".** `rg 'pull any footage|camera roll'` over the whole clone hits only `docs/PROJECTS.md` and the three `docs/projects/footage-library/` files. There the camera roll is a future import source: "camera roll when it arrives" (`docs/projects/footage-library/TASKS.md:50`, `INTEGRATION.md:132`, `SPEC.md:23`). Shots already carry `source: 'drive' | 'takeout'` (Google Photos) in `lib/footage/schemas.ts:13`. The phrase probably comes from a call or spec outside this repo. INFERRED that it means "agent searches the Footage library and pulls B-roll"; the Footage spec already says "The Glassjaw editor asks the same index for B-roll and gets timecodes" (`docs/projects/footage-library/SPEC.md:7`).
5. **Computers: GladOS cannot create a computer, only sandboxes.** Computers (desktops) are list, start, stop, restart, live embed. Sandboxes are list, create, pause, resume, stop, extend, destroy, resize, exec, write file. VERIFIED: `lib/compute/miosa.ts`, `docs/projects/miosa-compute/TASKS.md` ("Create a computer from GladOS" is open). The user's own Mac (OpenComputers) is unbuilt for Compute; the MacBook works only as a pull-based Studio Editor.
6. **Credits in Studio means MIOSA credits only.** `/usage` is Claude/Codex token accounting, not Studio (`app/api/usage/route.ts`, `app/api/usage/push/route.ts`).
7. **Private vs public.** Private-only (excluded from the public `glados` repo): `app/studio/`, `app/api/glassjaw/`, `app/api/webhooks/glassjaw/`, `components/glassjaw/`, `lib/glassjaw/`, `app/footage/`, `app/api/footage/`, `lib/footage/`, `workers/footage/`, `app/editor/`, `app/api/editor/`, `lib/editor/`, `components/editor/`, team users and invites. VERIFIED: `publish/exclusions.json`. NOT excluded, so public: `app/compute/`, `lib/compute/`, `app/content-calendar/`, `app/media-tracker/`, `lib/content-hub/`, `components/content-hub/` (same file; the client repo keeps Content Calendar and Media Tracker, `docs/PROJECTS.md` S7).

## 1. Module map (what "Studio" is in code)

| Name in UI | Route | Code | Private-only |
|---|---|---|---|
| Studio, tab Board | `/studio` | `app/studio/page.tsx`, `components/glassjaw/Board.tsx` | yes |
| Studio, tab Library | `/studio/library` | `app/studio/library/page.tsx`, `components/glassjaw/Styles.tsx`, `Assets.tsx`, `Rules.tsx` | yes |
| Studio, tab Queue | `/studio/queue` | `app/studio/queue/page.tsx`, `components/glassjaw/Queue.tsx`, `Editors.tsx` | yes |
| Studio, tab Team | `/studio/team` | `app/studio/team/page.tsx`, `components/glassjaw/Team.tsx`, `Handoff.tsx` | yes |
| Calendar | `/content-calendar` | `app/content-calendar/page.tsx`, `components/content-hub/Calendar.tsx` | no (public repo has it) |
| Media Tracker | `/media-tracker` | `components/content-hub/Tracker.tsx` | no |
| Watch screen | `/studio/edit/[id]` | `components/glassjaw/Watch.tsx` | yes |
| Raw shoot | `/studio/shoot/[id]` | `components/glassjaw/Shoot.tsx` | yes |
| Folder matrix | `/studio/folder/[name]` | `components/glassjaw/FolderMatrix.tsx` | yes |
| Style page | `/studio/library/styles/[id]` | `components/glassjaw/StylePage.tsx` | yes |
| Footage | `/footage` | `app/footage/page.tsx`, `components/footage/FootageApp.tsx` | yes |
| Editor panel (human freelancers) | `/editor/*` | `app/editor/**`, `components/editor/**`, `lib/editor/**` | yes |
| Compute | `/compute` | `app/compute/page.tsx`, `components/compute/*`, `lib/compute/*` | no |

All VERIFIED at the paths shown. Sidebar: one item "Studio" at `/studio`; Calendar and Media Tracker are absorbed as tabs since 2026-11-01 (`lib/glassjaw/manifest.ts`, `docs/PROJECTS.md` S7). Old `/studio/styles` redirects to `/studio/library` (`app/studio/styles/page.tsx`). The hub switcher in `lib/glassjaw/manifest.ts` lists tabs Library (order -1), Board, Queue, Team; Calendar and Media Tracker tabs come from `lib/content-hub/tabs.ts` (INFERRED from `HubShell.tsx` doc comment "Board, Calendar, Media Tracker and Queue ... keys 1 to 4").

Naming trap for the spec: "editor" means three things. (a) **Studio Editor** = a machine that runs edits (MacBook or MIOSA sandbox), table `glassjaw_editors`. (b) **Editor panel** `/editor` = management of human freelance editors via Telegram bots, table prefix `ep_`. (c) **Team member** = a person with role `studio` (Monika) who signs in. VERIFIED: `lib/glassjaw/store.ts:135`, `lib/editor/schema/tables.ts`, `lib/team/users.ts`.

## 2. Screens

### 2.1 Studio > Board (`/studio`)

**Purpose.** Every video by folder and status; the place where videos are approved, sent for revision, planned and logged. The original 5-bucket Glassjaw page (Raw, In progress, Review, Finished, Posted) became "Board v2": folder swimlanes by status columns. VERIFIED: `components/glassjaw/Board.tsx` header, `docs/projects/glassjaw/SPEC.md`, `docs/PROJECTS.md` S8.

**Features and actions** (VERIFIED: `components/glassjaw/Board.tsx`, `lib/content-hub/status.ts`, `lib/content-hub/schemas.ts:134`):
- Card = one video file: poster, 250 ms hover preview, version, open-note count, platform dots, live progress bar while a run works on it.
- Statuses derived from evidence, never typed: Raw, In edit, Review, Revisions, Approved, Scheduled, Posted.
- Drag a card (or multi-select) into a column. The column's action runs, or the drop is refused with the reason; nothing moves until the server says so. Actions via `POST /api/content-hub/move` and `/act`: `approve`, `revise` (ask text), `rerender`, `start_edit` (shootId, ideaId, editor), `new_variant` (folder, hook N, body N, trial flag, ask).
- Folder swimlanes link to the Folder matrix: hook x body grid, each cell a variant with thumbnail and status colour; an empty cell's "make" queues exactly that hook and body; trial reels list under their parent. VERIFIED: `components/glassjaw/FolderMatrix.tsx`, `lib/content-hub/group.ts` (parses `CAMPAIGN-H1B2-T1`).
- Toolbar button "Unassigned footage . N" opens a panel: per shoot, Machine picker, Style picker, Begin edit (defaults: owner = operator, style format, no notes, graded from the shoot), Ignore. VERIFIED: `components/content-hub/Unassigned.tsx`.
- Search matches video name, edit name and note text (original SPEC).

**States.** Empty bucket says "Nothing in Review" only; fresh install shows empty buckets and a line that glassjaw has sent nothing (`docs/projects/glassjaw/SPEC.md`, VERIFIED). Media not configured: players replaced by "Media not connected" with a Set up link to `/setup` (`components/glassjaw/Shoot.tsx:68`, `Watch.tsx:279`, VERIFIED). Rendering: bar fills along the card, `done/total`, `412 / 1260 frames . 33% . ~2 min`, time left shown after 10 s of samples (`docs/projects/content-calendar/SPEC.md` §5.3, VERIFIED). Live updates by SSE (`/api/glassjaw/events`, `/api/content-hub/events`, VERIFIED). No loading skeleton or error state is specified for the Board; pages are server-rendered then live (INFERRED).

**Entities.** `glassjaw_shoots`, `glassjaw_clips`, `glassjaw_edits`, `glassjaw_versions`, `glassjaw_notes`, `glassjaw_posts`, `glassjaw_requests` (`lib/glassjaw/store.ts:28-103`), `cc_pieces`, `cc_posts`, `cc_folders`, `cc_ideas`, `cc_entries`, `cc_revisions` (`lib/content-hub/store.ts:24-196`). Zod: `ShootInputSchema`, `EditInputSchema`, `VersionInputSchema`, `StageInputSchema`, `NotePatchSchema`, `StartEditSchema`, `OperatorRequestSchema`, `PostInputSchema` (`lib/glassjaw/schemas.ts`); `ActSchema`, `MoveSchema`, `PieceCreateSchema`, `PiecePatchSchema` (`lib/content-hub/schemas.ts`). All VERIFIED. A live revision counter table (`glassjaw_rev`) bumped by triggers drives the SSE stream (`lib/glassjaw/store.ts:103-130`).

**API.** `GET /api/glassjaw/board`; `GET /api/content-hub/board` (all hub data); `POST /api/content-hub/act`; `POST /api/content-hub/move`; `GET/POST /api/glassjaw/shoots...`; `GET /api/glassjaw/shoots/unassigned` (operator only); `POST /api/glassjaw/begin` (Begin edit); `POST /api/glassjaw/start`; `POST /api/glassjaw/approve`; `POST /api/glassjaw/post`; `POST /api/glassjaw/views`; `POST /api/glassjaw/seen`; `GET /api/glassjaw/events`; `GET /api/glassjaw/media/[...path]` (Range). Full list from `app/api/glassjaw/**/route.ts` and `app/api/content-hub/**/route.ts`, VERIFIED.

**Connectors.** Media from `GLASSJAW_MEDIA_URL` (loopback HTTP server, rclone serving the Google Drive "Content Library") or `GLASSJAW_MEDIA_ROOT` (folder). VERIFIED: `lib/glassjaw/media.ts`. Drive link-outs need `CONTENT_LIBRARY_RCLONE` (`.env.example:160`).

**Stage rules** (`lib/glassjaw/rules.ts`, VERIFIED): `in_progress>review` worker (a version registered); `review>in_progress` worker (fixing notes); `review>finished` operator (Approve); `finished>posted` operator (Mark posted, link required); `finished>review` operator (Unapprove). Anything else answers 409. Approve is refused while draft revisions exist or a revise is open (`docs/projects/content-calendar/SPEC-team.md` §1 table, citing `store.approve()`), then queues an `approved` request so the worker copies the final to the export folder.

### 2.2 Watch screen (`/studio/edit/[id]`): revisions by timestamp

(VERIFIED: `components/glassjaw/Watch.tsx` header, `components/glassjaw/Player.tsx`, `lib/glassjaw/rules.ts`, `docs/projects/content-calendar/SPEC-v2.md` §2.5, §4.3.)
- Player with its own bar: notes appear as dots on the progress bar (a new one pops on), click or drag seeks, arrow keys step 5 s, Space plays and pauses except while typing.
- Pause anywhere, type, Enter: a **draft revision** is saved at that exact playhead (`at_ms`, milliseconds). A box also writes a **general** revision (`at_ms` null) for the whole video.
- Drafts are editable and deletable by the operator only. The worker cannot see drafts (asserted by test, SPEC-v2 §4.3).
- **Send revisions** (Add to queue, `POST /api/content-hub/pieces/[id]/revisions/queue {editor}`): in one transaction every draft flips to `new`, and one `revise` request is created or joined; its `ask` is the general revisions joined in order; `editor_id` is the chosen machine or null for any. Refusals: 409 no drafts; 409 posted videos take no more revisions; 409 made outside Glassjaw; 409 editor disabled.
- Per-note status the worker drives: `new > fixing > fixed`, or `cant_do` with a one-line reason. Display words: new, fixing, fixed, can't do. A new version moves the card back to Review and the screen opens on it by itself (SSE). Notes carry over with status.
- Notes also carry a lesson and scope (`edit | style | universal`) that feed the Rules tab (`NoteLessonSchema`, `NoteScopeSchema`, `lib/glassjaw/library-schemas.ts:22-34`).
- Other actions: Approve (the one big button in Review), Mark posted (Instagram link plus trial or main), views entered by hand once Posted, rename until the first approval (`POST /api/glassjaw/edits/[id]/name`), main cut (`/main-cut`), handoff moves (`/handoff`), timeline `GET /api/glassjaw/edits/[id]/timeline`.
- Phone layout: video on top, notes below, note input pinned under the video (original SPEC).
- Notes in the drawer tab "Notes" are the operator's own private notes and never leave GladOS (`components/content-hub/PieceDrawer.tsx` header, VERIFIED).

### 2.3 Studio > Library (`/studio/library`; tabs Styles, Skills, Assets, Rules)

**What a style is.** A named recipe that Begin edit starts from: `format` (formats/*.yaml name: `short-form`, `long-form`, `ad-16x9`), aspect (9:16 or 16:9), `skills` (slugs), default `notes`, `graded` default, `inspiration` paths, card media (poster, 3 s loop, picker loop), position, archive flag. Status machine `training > review > ready | archived`; only `ready` styles appear in pickers. Four seeded: `talking-head-reel`, `split-screen-demo`, `vlog`, `youtube-long`. VERIFIED: `lib/glassjaw/styles-store.ts:16-130`, `docs/projects/content-calendar/SPEC-intake.md` D12 and §2.7. A **skill** is a SKILL.md the editing Claude session loads (e.g. `brody-dialogue-cut`, `brody-video-feel`, `brody-vlog-edit`); a mirror table `glassjaw_skills(slug, name, description, version = sha256 of folder first 12 hex, body, removed_at)` is written only by the pipeline's sync (`POST /api/webhooks/glassjaw/skills`). VERIFIED.

**Styles tab features** (VERIFIED: `components/glassjaw/Styles.tsx`, `TrainForm.tsx`, `StylePage.tsx`, `lib/glassjaw/training-store.ts`): grid with poster and hover loop; New style (training): name optional, purpose (10-300 chars), sources up to 40 (a link from instagram/tiktok/youtube/youtu.be/x/twitter/vimeo/drive hosts only, one of Brody's own edits, or an upload in 50 MB chunks), test footage `faceless|talking|both|clips`, machine (only machines whose doctor passed `train`); a hand-made recipe link; open a style page (demo player with timecoded notes and an ask, gate report, sources and fetch state, version history); Send for revision (`skill_revise` request, new version); Approve; Reject a version with lines that become hard rules; Delete (archive) and Restore; fork a variant of an approved demo; set thumbnail from a final. Limits: 15 min per source, 3 h per style. Training jobs wait until the Mac mini has fetched sources into Drive `07 Skill Training/<slug>/sources`.
**Skills tab:** list with name, description, version, "Used by N styles", read-only SKILL.md; drafts of new skills as pull requests on the pipeline repo (`skill_draft` request, `GET/POST /api/glassjaw/skills/draft`).
**Assets tab** (`components/glassjaw/Assets.tsx`, `lib/glassjaw/library.ts:38`): whole tab takes a drop, chunked upload, sorted into kind folders on the Mac mini: `music, sfx, overlay, logo, font, image, broll, other`; songs linked in notes appear too; Delete means Ban (never offered again, Drive file kept; ban one or ban a tag plus a universal rule); Unban; rename, retag, move kind.
**Rules tab** (`components/glassjaw/Rules.tsx`, `lib/glassjaw/library.ts:7-15`): rules compiled into every brief; scopes `edit|style|universal`; categories cutting, captions, sfx, music, overlays, motion, framing, colour, pacing, screen, other; kind `prose|check`; sources note, import, ban, manual, reject; statuses active, suggested, dismissed, retired. Suggested rules appear when a lesson is seen on 2 or more edits; Promote, Not now, Edit, Retire, Add rule are operator-only.
**Team read access:** team members see Styles, Skills, Assets, Rules read only (`lib/glassjaw/manifest.ts` teamMedia). Deny: ban/unban, promote/dismiss, train, uploads (VERIFIED).

**Tables:** `glassjaw_skills`, `glassjaw_styles` (+ columns `status, version, gate_report, loop_path, thumb_path, preview_path, picker_path, approved_at, name_set_by ...`), `glassjaw_style_sources`, `glassjaw_rules`, `glassjaw_rule_events`, `glassjaw_assets`, `glassjaw_uploads`. Zod: `StyleCreateSchema`, `StylePatchSchema`, `TrainSchema`, `AddSourcesSchema`, `StyleReviseSchema`, `StyleForkSchema`, `StyleReportSchema`, `RuleCreateSchema`, `RulePatchSchema`, `RulePromoteSchema`, `AssetCreateSchema`, `AssetBanSchema`, `UploadCreateSchema`. VERIFIED.

**API.** Operator: `GET/POST /api/glassjaw/styles`, `GET/PATCH /styles/[id]`, `POST /styles/train`, `/styles/[id]/{approve,revise,archive,restore,thumbnail,sources,versions/[n]/reject|unreject,poster,loop,picker}`; `GET /skills`, `/skills/[slug]`; `GET/POST /assets`, `PATCH /assets/[id]`, `POST /assets/[id]/ban|unban`; `GET/POST /rules`, `GET/PATCH /rules/[id]`, `POST /rules/[id]/promote|dismiss`; `POST /uploads`, `GET/PUT/POST /uploads/[id]`. Worker: `/api/webhooks/glassjaw/{skills,styles,styles/[id],style-sources/[id],assets,assets/[id],assets/[id]/used,rules,rules/compiled,rules/import,uploads/[id],uploads/[id]/file}`. VERIFIED from the route listing.

**Not done / waiting.** `docs/PROJECTS.md` S10: Library built 2026-11-09 on local branch `feat/library`, "L4 (frozen card loops on the real page), deploy, live smoke test" waiting on deploy (VERIFIED). The spec docs `SPEC-library-2026-11-09.md` and `SPEC-skill-training.md` live in the pipeline repo, not the clone (INFERRED from code comments citing them and their absence under `docs/`).

### 2.4 Studio > Queue (`/studio/queue`)

(VERIFIED: `components/glassjaw/Queue.tsx`, `Editors.tsx`, `lib/glassjaw/module.ts`, `docs/projects/content-calendar/SPEC-v2.md` §5.8.)
- One render at a time per editor. Sections: Now running (real step timeline, filmstrip filling to the rendered frame: one poster per EDL segment), Up next (drag to reorder, cancel), Waiting on an editing machine ("Waiting for MacBook (offline 2 h)", Move to ...), Failed today, every edited video waiting for review with unopened ones highlighted.
- Request kinds shown: Edit, Start edit, Revisions, New variant, Re-render, Copy final, Colour grade, Skill draft, Skill training, Skill revision (`KIND` map in `Queue.tsx`). `REQUEST_KINDS` also has `dump_plan|dump_apply|dump_undo` (`lib/glassjaw/rules.ts:42`).
- Queue pause/resume (`POST /api/glassjaw/queue/pause`), cancel a waiting request or ask a running one to stop at its next safe point (`POST /requests/[id]/cancel`), move a waiting request to another editor (`PATCH /requests/[id]`), reorder (`PATCH /api/glassjaw/queue`, `QueueOrderSchema`), answer a run's question Approve or Decline (`POST /runs/[id]/answer`), delete a run (`DELETE /runs/[id]`).
- Editors panel (tiles, one per machine): state pill (offline, starting, idle, busy, stopping, stopped, failed), current job with progress, last seen, "about $X/h" from MIOSA, setup progress bar with 7 steps (Starting the machine, Uploading tools and skills, Installing tools, Connecting Drive, Joining the network, Test edit, Ready; `SETUP_STEPS` in `lib/glassjaw/editor-boot.ts`), "takes work" toggle (`POST /editors/[id]/takes-work`), pause/resume, resize (confirm-gated, shows new hourly rate), change preset, disable, delete, boot log on failure, device icons per kind (`GET/PUT /api/glassjaw/device-icons`).
- **Create Studio Editors**: dialog "Set up Studio Editors" (count 1-20 default 10) from a preset or explicit size; `confirm: true` only after the hourly rate is shown; tokens return once, GladOS keeps SHA-256 only (`app/api/glassjaw/editors/provision/route.ts`). Presets: Light (small), Standard (medium), Heavy render (large), Grade (large, can grade); editable, not deletable; custom allowed (`lib/glassjaw/store.ts:165-190`, `app/api/glassjaw/editor-presets*`).
- Spend card "Editor spend": sum of running sandboxes' cents/hour, about daily cost, count on, MIOSA credits left; "unknown" when MIOSA reports no rate (`Editors.tsx:249-290`).
- Queue bar on every hub page; the status strip with figures (In edit, To review, Revisions, Approved, planned vs capacity, Open places, Runway) and library and editor health only on Queue (`HubShell.tsx`, `lib/content-hub/capacity.ts`).
- States: not configured when `GLASSJAW_EDITOR_SECRETS_DIR` unset ("is not set on this host", `editor-boot.ts:33`); editor failed shows boot log; "unknown" rate; worker API 503 when no token configured (`lib/glassjaw/auth.ts`).

### 2.5 Studio > Team (`/studio/team`) and roles

(VERIFIED: `components/glassjaw/Team.tsx`, `Handoff.tsx`, `lib/glassjaw/handoff.ts`, `lib/glassjaw/team.ts`, `docs/projects/content-calendar/SPEC-team.md`.)
- Roles: `operator` (Brody, the one password) and `studio` (a team member with email and password). Server enforces by `lib/role-policy.ts` plus each module's `teamMedia` allow and deny lists in `lib/glassjaw/manifest.ts`. Team users and invites: `/users` page, `POST /api/team/invites` (one-time link, 72 h, SHA-256 stored), `/api/team/users/[id]` (+ `/activity`, `/reset`); accounts are made from the machine GladOS runs on (`lib/team/users.ts`).
- Handoff loop: shoot passed to a member > member (or Brody) begins edit > worker version lands > member revises > **Send to Brody** > Brody Approve or Send back or own revisions > member posts. `glassjaw_edits.handoff` in `team | brody | brody_only` plus `handoff_user`; append-only log `glassjaw_handoffs` (actions passed, kept, started, sent_to_brody, approved, sent_back, taken_over, released, posted; UPDATE and DELETE blocked by triggers, `store.ts:650-668`). Columns on the Team tab: footage passed on, editing, with Brody, ready to post, posted; buttons not drag.
- Team never: approves, pauses the queue, cancels, answers run questions, touches editors, passes footage, sees `/footage`, the Content Dump, unassigned footage, training, uploads (`manifest.ts` deny).
- Team members' edits run only on sandbox editors, never the MacBook or mini (`store.ts:1141` `teamRequest`; SPEC-team D4).
- Posting by a member: `POST /api/glassjaw/team/publish`, Zernio, Instagram and Facebook only; two-step (preview names the Zernio accounts, publish must confirm exactly those); limits 6/hour, 20/day, caption 2200 chars, allowed link hosts `founderos.sh, exosoft.io, merydian.ai, miosa.ai, instagram.com, youtube.com, youtu.be`; one post per video per platform via a claim table `glassjaw_team_publishes` (`lib/glassjaw/team-publish.ts`). YouTube Shorts, TikTok, X, LinkedIn are posted by hand and ticked (SPEC-team D1).
- Telegram pings for team handoffs: deferred, not built (SPEC-team §9).

### 2.6 Calendar and Media Tracker (`/content-calendar`, `/media-tracker`)

(VERIFIED: `components/content-hub/Calendar.tsx`, `Tracker.tsx`, `Ideas.tsx`, `AnglesPanel.tsx`, `PieceDrawer.tsx`, `lib/content-hub/*`, `docs/projects/content-calendar/SPEC-v2.md`.)
- Calendar: one month view, 2 posts a day, each entry has platforms (default Instagram + Facebook; all six: instagram, facebook, tiktok, youtube, linkedin, x) and optional time. Left list holds everything not yet placed (ideas and videos at any stage). Weekday headers carry a pillar colour (name on hover). Drag cards between days and to or from the list with optimistic move and rollback (`@dnd-kit`); 409 reasons `full`, `already_placed`, `platform not connected: <p>`. Autofill places items whose pillar matches the day as drafts; Confirm or Discard (`/api/content-hub/entries/{autofill,confirm,discard}`). Pillars set by hand (`PUT /api/content-hub/pillars`); per-platform targets (`/targets`).
- Ideas (posts planned before footage): fields title, day, pillar, hook, body, format, CTA, TAM, type, length, platforms, notes, shoot link, footage URL; many-to-many with shoots (`cc_idea_shoots`); replaced by the finished video on link. **Find angles** in the idea dialog: Lab research via Apify Instagram search and Claude produces 3 angles then writes a body for the picked one, in the background (`lib/content-hub/angles-job.ts`, routes `/ideas/[id]/angles*`).
- Piece drawer: player, progress, the one next step for the stage (Link footage, Start edit with editor picker, Approve, Revisions tab, Post, View posts), Revisions tab and private Notes tab, pillar, posts logged, links, set aside (superseded) and Separate (variants).
- Media Tracker: the Google Sheet rebuilt as a grid (arrow keys, paste, sort, filter, frozen header, export CSV or xlsx via `/api/content-hub/export`; cell writes `PATCH /api/content-hub/cells`). 123 videos and 112 links imported 2026-10-27 (`docs/PROJECTS.md` S8).
- **Post button (post run).** Operator-only, approved videos. Dialog asks caption, comment keyword, lead magnet (make, use link, none), platforms (Instagram, Facebook), "Post without review", when (now or planned day, starting 08:00 the day before). Seven steps shown as a bar: lead magnet (PDF from the video's transcript, public Drive link), ManyChat automations built on a MIOSA computer (left off), your review (Post now or Fix with a note), post through Zernio with idempotency key `glados-post:<piece>:v<version>`, select the post in ManyChat and switch on, verify, computer off (runs on failure too). `cc_post_runs` states queued, running, review, posted, failed, cancelled. Dry run exists. Runner runs on the MacBook, not the mini (the mini lacks access to My Drive `Shared Finals`). VERIFIED: `lib/content-hub/post-run.ts`, `post-service.ts`, `docs/projects/content-calendar/SPEC-set-aside-variants.md` §4 and build notes lines 321, 370-376.
- Entities: `cc_pieces`, `cc_links`, `cc_slots` (legacy, answers 410), `cc_entries`, `cc_posts`, `cc_targets`, `cc_folders`, `cc_pillars`, `cc_ideas`, `cc_idea_shoots`, `cc_revisions`, `cc_angle_runs`, `cc_post_runs`, `cc_meta`, `cc_migration_log`, `cc_rev` (`lib/content-hub/store.ts`).

### 2.7 Footage (`/footage`)

(VERIFIED: `app/footage/page.tsx`, `components/footage/FootageApp.tsx`, `lib/footage/*`, `app/api/footage/**`, `docs/projects/footage-library/SPEC.md`.)
- Tabs: Search, Photos, People, Ingest. Search: free text over captions, tags and transcripts plus filters (`q, trip, place, tod, setting, energy, activity, shot_type, person, people, orientation, source, from, to, limit, offset`); results grid with thumb, duration, caption, chips; shot drawer with keyframes, playable clip, tag sources and confidence, neighbouring shots. Photos: story-ready vertical trip photos (`trip, tod, text_space, min`). People: unnamed face groups, name a group, yes or no on review-band faces (`POST /api/footage/faces/[id]/decision`, `GET/POST /api/footage/people`). Ingest: processed percent, GB, files, shots tagged, photos read, nights left, per-trip bars.
- Data lives not in GladOS but in `footage.db` behind a local gateway `footage serve` (default `http://127.0.0.1:4220`, env `FOOTAGE_SERVE_URL`); GladOS proxies read-only through `lib/footage/client.ts` with Zod-validated answers and never throws.
- States: gateway offline or error shows "Footage service offline / error" with Retry (never an empty library); faces off shows "Not set up"; keyword-only badge when the embedder is down; "Not tagged yet" per shot. Zero results: "No shots match".
- Shot schema key fields: id, assetId, source (`drive|takeout`), path, driveFileId, tIn, tOut, w, h, fps, caption, timeOfDay, setting, energy, peopleCount, quality, tags (record of arrays), trip, place, capturedAt, thumb, keyframes, playable, score (`lib/footage/schemas.ts:10-35`).
- Worker (`workers/footage`, Python uv project): Pass A probe, Pass B one-download extract (PySceneDetect shots <= 20 s, 3 keyframes of 480 px, SigLIP 2 embeddings into sqlite-vec, InsightFace faces, whisper-cli transcripts, contact sheets), Pass C tag via `claude -p` (sonnet) 4 contact sheets per call, Pass D faces (HDBSCAN; auto-tag at cosine >= 0.55, review band 0.40-0.55, ignore below), Pass E trip and time. Nightly LaunchAgent 00:30. Cost: none beyond subscription. Status: P0 and P1 mostly done, embeddings, faces, whisper and Pass E not ticked in `TASKS.md` (VERIFIED), PROJECTS says "worker live on the mini, Takeout import at 99.9%; /footage page on private main (2026-11-02)" (line 393).
- Env: `FOOTAGE_SERVE_URL`, `FOOTAGE_FACES` (off in the client build for biometric law), `GLADOS_FOOTAGE_OWNER` (page opens only for that Cloudflare Access login). Team members are denied the page entirely (`lib/footage/manifest.ts`).
- Route: `GET /api/footage/{status,search,photos,story,shots/[id],media/[...path]}`, `GET/POST /people`, `POST /faces/[id]/decision`.

### 2.8 Editor panel (`/editor/*`): human freelance editors, jobs and money

Status first: off by default since 2026-10-26 (Settings > Modules); "Glassjaw is where edits are tracked now" (`docs/projects/glassjaw/BUILD-REPORT.md`, VERIFIED). Built against fakes: every integration port has a fake and a real adapter; live mode with no credentials reports `not_configured` and never falls back to the fake (`lib/editor/integrations.ts` header, VERIFIED). `docs/projects/editor-pipeline/TASKS.md` shows Phases 9-10 (connect real accounts, real-footage dry run, shadow week, go live) unticked (VERIFIED); that file's early phases are also unticked even though code exists, so treat it as stale (INFERRED). Spec: `docs/projects/editor-pipeline/SPEC.md`, calm redesign `docs/projects/editor-calm/SPEC.md`. FounderOS 2.0 Studio likely does not need all of this; list it as an optional "marketplace" module.

Screens after the calm pass (7 items plus Settings; `docs/projects/editor-calm/SPEC.md` §5.1, VERIFIED):

| Screen | Route | Purpose and actions |
|---|---|---|
| Today | `/editor` | One big answer ("3 things need you"); Approve hero (briefs, grades, combo selection); Up next list; runway card (days of posts queued); Everything else sheet |
| Review | `/editor/review`, `/editor/review/[jobId]` | Queue of cuts to watch; player with timeline; revisions typed, voiced or clicked on the timeline become a timestamped checklist the editor must tick; 2 included rounds, extra by grant; one-tap rating on approval |
| Footage | `/editor/drops`, `/editor/drops/[shootId]`, `/editor/briefs/[shootId]` | Shoots waiting (Ready to approve, Grading n of m), New shoot, drop rules, briefs and per-camera grade stills approval, voice-adjust ("warmer, less contrast"), hook/body/CTA combination sheet (default "cover" selection) |
| Jobs | `/editor/jobs`, `/editor/listings/[jobId]` | List (Needs you, Offering, Being edited, With you, Done) or Board; New cutdown; listing form with dry-run ranking; quotes, price uplift, unfilled actions; per-job actions (assign, release, cancel, deadline, message, extra round, approve all, close short, return incomplete) via `/api/editor/jobs/[id]/*` |
| Calendar | `/editor/calendar` (tabs Calendar, Library) | Month and week, AI planner (two short-form a day on Instagram, YouTube Mondays), pins and locks, repost guard, captions, Zernio posting, manual posts over 90 s, metrics at +1 h, +24 h, +72 h, +7 d, +30 d; library with per-hook and per-body performance, backfill confirm queue |
| Editors | `/editor/editors`, `/editor/editors/[editorId]` | Roster (invite by Telegram link, pause, remove, reinstate, cap override, reverify Google, skills and prices, availability, scorecard, flags, history) |
| Money | `/editor/money` | To check (invoice mismatches), To pay (this month), Statements by month; Mark paid, Send preview, Nudge, invoice drawer, terms and contracts |
| Settings, Setup | `/editor/settings`, `/editor/settings/setup` | Pipeline mode Setup/Shadow/Live with a readiness gate, Pause, video types, rates, posting, one row per integration (Live toggle), impact and revert history; 23-step setup checklist |

**Roles and money (VERIFIED: `docs/projects/editor-pipeline/sections/06-editors-pricing.md`, `15-documents.md`, `lib/editor/schema/tables.ts`).**
- Editor profile: display name, Telegram identity, verified Google email (footage shared only to it), timezone, quiet hours (default 23:00-08:00), skills per video type at level `trial|proven` (auto-promote after 3 approved jobs with mean rating >= 4, proposed), software, availability, tier `tier_1..tier_4` computed from scorecards and setting the concurrent-job cap, currency (one per editor), terms version signed.
- Video types (proposed defaults): `yt_long`, `ig_talking_head`, `ig_vlog`, `ig_screen_tutorial`, `short_combo_set` (per_combo pricing), `ad_vsl`, `short_cutdown`; default deadlines 24-168 h; 2 revision rounds.
- Assignment: normal listings offered to eligible editors one at a time in ranked order (scorecard, load, tier) with a response window; urgent listings go to all and the first to accept wins; eligibility checks state, terms, named, skill, price, availability, cap. Offer price = the editor's own preset price at offer time (`ep_editor_prices`, latest `effective_from`), optional `price_uplift_pct`; price copied to the job on accept. Custom quotes only when enabled.
- Payout: jobs count in the month of `approved_at`; statement lines `job`, `per_combo`, `adjustment` (Brody only, reason mandatory); preview the last day of the month, final on the 1st at 00:05; editors send invoices (parsed and matched against the statement; mismatch raises a flag); **GladOS never moves money**, Brody pays outside and presses Mark paid; dropped jobs pay nothing. Tables `ep_statements`, `ep_documents`, `ep_terms_versions`, `ep_editor_prices`, `ep_jobs`, `ep_offers`, `ep_ratings`, `ep_score_snapshots`, plus 80+ others (`lib/editor/schema/tables.ts`).
- Credentials (`lib/editor/creds.ts:66-77`): `EP_EDITOR_BOT_TOKEN`, `EP_APPROVALS_BOT_TOKEN` (two Telegram bots), `EP_ANTHROPIC_API_KEY`, `EP_OPENAI_API_KEY`, `EP_GOOGLE_CLIENT_ID`/`SECRET`, Google refresh token for management@ in `~/.config/glados/google-management.json`, `EP_DIGEST_TOKEN`, `EP_HEALTHCHECKS_ALIVE_URL`/`GREEN_URL`, `ZERNIO_API_KEY`. Grading via DaVinci Resolve Studio scripting on the mini or MacBook; transcription whisper.cpp; Frame.io links accepted for review only.
- API: about 90 route files under `app/api/editor/**` (overview, board, jobs, listings, review, shoots, drops, versions, rounds, items, grades, editors, invites, statements, invoices, documents, calendar, slots, posts, bank, library, planner, settings, setup, google OAuth, health, events). Listed in `app/api/editor/` tree; per-screen endpoint lists in `docs/projects/editor-pipeline/pages/*.md`.

### 2.9 Compute (`/compute`)

(VERIFIED: `app/compute/page.tsx`, `components/compute/*`, `lib/compute/miosa.ts`, `lib/compute/controls.ts`, `app/api/compute/**`, `docs/projects/miosa-compute/TASKS.md`.)
- **Purpose:** list MIOSA cloud computers (desktops) and sandboxes (code-only microVMs), live desktop view, gated controls, credit balance.
- **Features:** computers list with status dot (statuses live, stopped, etc.), size, template, resolution, region; Start, Stop, Restart; Reconnect, Fullscreen, Open in new tab for the live desktop iframe; the embed link lasts about an hour and is re-minted 5 minutes before expiry (30 s floor); sandboxes list with state, size, vCPU, memory, disk, preview URL, time left, always-on, live rate in credits/h, paused rate; Pause, Resume, Stop, Extend (1 h, 4 h, 1 day; MIOSA max 86 400 s), Destroy (danger); Create sandbox (name, template `miosa-sandbox|nextjs|nextjs-postgres|fastapi-auth|static-html`, size `micro|tiny|xs|small|quad|medium|large|xl`, TTL). Every control opens a confirm naming cost or loss; the route refuses without `confirm: true` (409).
- **Not built:** create a computer, computer resize, checkpoints, logs, agents running on Compute with the run shown live, credits and burn panel, OpenComputers for the user's own machines, own embed domain, per-account external workspaces (`docs/projects/miosa-compute/TASKS.md` Next list).
- **States:** not configured: badge "Not configured" plus "No FounderOS Compute key on this machine" and Set up link `/setup` with hint "Set MIOSA_API_KEY (create one with: miosa auth token create)"; error: "FounderOS Compute did not answer: <reason>"; empty: "No FounderOS computers yet. A new one appears here as soon as it is created."; embed states idle, loading ("Opening the desktop..."), ready, error; a computer not live shows "This computer is <status>. Start it to see its desktop here."; sandbox list failure shows `sandboxesError` while computers still render.
- **Entities:** none stored; read from MIOSA on every visit, cached with stale-while-revalidate: fresh 30 s, stale up to 5 min (`lib/swr.ts` `TTL.compute`, referenced in `lib/compute/miosa.ts:146-150`).
- **API:** `GET /api/compute/sandboxes` (list with rates, fresh); `POST /api/compute/sandboxes {name?, template, size, timeoutSec, confirm:true}` (201); `POST /api/compute/sandboxes/[id] {action: pause|resume|stop|extend, timeoutSec?, confirm:true}`; `DELETE /api/compute/sandboxes/[id]?confirm=1`; `POST /api/compute/computers/[id] {action: start|stop|restart, confirm:true}`; `GET /api/compute/embed?id=` (desktop link, never cached). No `GET /computers` route exists (the snapshot is read server-side).
- **MIOSA calls:** REST `https://api.miosa.ai/api/v1` (`MIOSA_BASE_URL` overrides) with `Authorization: Bearer <MIOSA_API_KEY>`: `GET /computers`, `POST /computers/:id/{start,stop,restart}`, `GET /sandboxes?limit=50`, `GET /sandboxes/:id/usage` (rate in cents per hour; GladOS treats 1 credit = 1 cent), `POST /sandboxes` body `{template_id, size, timeout_sec, name}`, `POST /sandboxes/:id/{pause,resume,stop,extend}`, `DELETE /sandboxes/:id`, `PATCH /sandboxes/:id/resources {cpu_count, memory_mb, restart?}`, `POST /sandboxes/:id/exec {command, timeout}`, `POST /sandboxes/:id/files/write {path, content_base64}` (only under `/workspace`, 8 MB per write). SDK `@miosa/sdk` 3.2.5 used only for `credits.balance()` and `computers.get(id).embed()`; its `computers.list()` is broken (expects `data`, API returns `computers`) so listing is raw REST. The embed URL must match `*.founderos.sh` or `*.miosa.ai`. Idempotency-Key header on resume.
- **Sizes known to MIOSA docs (used by Studio Editors):** xs 1 vCPU/2 GB, small 2/4, medium 4/8, large 8/16, xl 16/32 (`lib/glassjaw/editor-sizes.ts`); micro, tiny, quad exist in the size list but their resources are unknown, so editors never use them.
- **Public:** Compute ships in the public repo (not in `publish/exclusions.json`). Dev server must run on port 4000 because MIOSA only allows embeds from certain origins (`docs/projects/miosa-compute/TASKS.md`).

## 3. Connectors and keys

| Service | Used by | Keys and env | Evidence |
|---|---|---|---|
| MIOSA computers and sandboxes | Compute, Studio Editors, post runs | `MIOSA_API_KEY`, `MIOSA_BASE_URL` | `lib/compute/miosa.ts` |
| Studio worker API (machines call GladOS) | all editors | `GLASSJAW_WORKER_TOKEN` (MacBook = editor `macbook`), `GLASSJAW_EDITOR_TOKENS` (`id:sha256` pairs, legacy), per-sandbox token hash on `glassjaw_editors.token_hash` | `lib/glassjaw/auth.ts` |
| Media | player, posters | `GLASSJAW_MEDIA_URL` or `GLASSJAW_MEDIA_ROOT`; `CONTENT_LIBRARY_ROOT/URL/RCLONE`; `FFMPEG_BIN`, `RCLONE_BIN` | `lib/glassjaw/media.ts`, `.env.example:158-160`, `lib/content-hub/library.ts:158` |
| Editor box bootstrap | sandbox provisioning | `GLASSJAW_EDITOR_SECRETS_DIR` holding `bundle.tgz`, `shared.env` (`CLAUDE_CODE_OAUTH_TOKEN`, `TS_AUTHKEY`, `GLADOS_SSH`), `id_editor`, `rclone.conf` | `lib/glassjaw/editor-boot.ts` |
| Uploads staging | style training sources | `GLASSJAW_UPLOAD_DIR` | `lib/glassjaw/uploads.ts` |
| Dump machine | Content Dump jobs | `GLASSJAW_DUMP_EDITOR` | `lib/glassjaw/intake.ts` |
| Google Drive "Content Library" | footage store, finals, handoffs | rclone remote `gdrive` (drive.readonly, pinned to the shared drive; the shared rclone client ID is being retired in 2026) | footage SPEC R7 |
| Zernio | posting Instagram and Facebook | `ZERNIO_API_KEY` | `lib/social-zernio.ts`, `lib/connectors/zernio.ts` |
| ManyChat | comment-to-DM automations in post runs | `MANYCHAT_API_KEY` (connector); the post runner drives the web UI on a MIOSA computer | `.env.example:103-111`, SPEC-set-aside §4.2 |
| Claude Code / Claude API | cuts, training, tagging, angles | `CLAUDE_CODE_OAUTH_TOKEN` in sandboxes (from `claude setup-token`); `LLM_MODEL` default `anthropic/claude-sonnet-4-6` for GladOS chat | `lib/glassjaw/editor-boot.ts`, `.env.example:96` |
| Apify | Find angles Instagram search | token via `resolveApifyToken` | `lib/content-hub/angles-job.ts` |
| Tailscale | machines reach GladOS | `TS_AUTHKEY` (ephemeral, tag `tag:glassjaw-editor`, ACL only to mini:22) | SPEC-v2 §8.4, `editor-boot.ts` |
| Cloudflare Tunnel and Access | public access to the mini | route exposure `tunnel_ok` vs `private` | `lib/glassjaw/manifest.ts` routes |
| Telegram, Google OAuth, OpenAI, Healthchecks | Editor panel | see 2.8 | `lib/editor/creds.ts` |
| ElevenLabs | not used by Studio (Creative Engine only) | n/a | rg shows `lib/creative-engine`, `lib/statements.ts` |
| Remotion, ffmpeg, whisper, Resolve | the pipeline (outside the clone) | none in GladOS; `FFMPEG_BIN` for posters | SPEC-v2 §8.4 |
| Blender | not used by Studio | rg finds only demo skill files under `filming/demo-data/skills/` | VERIFIED by rg |

## 4. Cross-cutting questions

### Q1. The render pipeline end to end

**Create.** Sources of a job (all become rows in `glassjaw_requests`, kinds in `lib/glassjaw/rules.ts:42`): Begin edit or Start edit (`POST /api/glassjaw/begin` or `/start`; Begin edit body: shootIds up to 12, ideaId, owner `brody` or a team user, styleId, skills, format, brief up to 4000 chars, graded boolean, editor, `BeginEditSchema` in `lib/glassjaw/intake-schemas.ts:82`), Board drag (`/act`, `/move`), revisions (`/revise`, Add to queue), new variant, rerender, `approved` (copy final), `grade`, `skill_train|skill_revise|skill_draft`, `dump_*`. The request stores `editor_id` (null = any free editor), `skills` JSON with versions, `graded`, `idea_id`, `parent_id`, `taken_by`, `phase_hold`, `position` (`SPEC-intake.md` §2.6, `SPEC-v2.md` §2.6, `store.ts:350-351`). VERIFIED.
**Queue and assignment: pull, not push.** Each machine runs a watcher that heartbeats every 15 s (`POST /api/webhooks/glassjaw/heartbeat`, online = beat within 45 s in spec, `WORKER_ONLINE_MS` = 120 s in code) and polls `GET /api/webhooks/glassjaw/requests?queue=1`, then claims with `PATCH .../requests/[id] {status:'picked_up'}`. The store refuses the claim (409) unless: queue not paused; editor enabled and not paused; the request is for it or for any; `grade` only if `can_grade`; `claimBlock` passes (bundle version and capability gate); training only if it passed the `train` check and sources are fetched; team requests only on sandbox editors; no other job running on that editor; nothing ahead in queue order. VERIFIED: `lib/glassjaw/store.ts:1120-1152`. Stale: editor silent for 2 min while busy puts its request back to `new` (`STALE_EDITOR_MS = 120_000`, store.ts:204). VERIFIED.
**Waking a MIOSA box.** `wake()` resumes a paused sandbox through `sandboxAction('resume')`, falls back to `sandboxExec('true')` to start a stopped one, waits for running (240 s default), then reruns the idempotent boot; a box GladOS woke is marked auto-off and paused again by `pauseIfIdle` after `idle_stop_min` (default 15). A keepalive extends the 1-day TTL every 6 hours. VERIFIED: `lib/glassjaw/editors.ts`.
**Run.** On the box the pipeline runs: ingest and copy (rclone), transcribe (whisper-cli), plan cut and cut QA (Claude Code session with the job's skills and the compiled rules), grade plan, conform and encode (ffmpeg), motion render (Remotion), colour grade (DaVinci Resolve), audio master (loudnorm two pass), upload (rclone), register version. Phase list is 10 phases (`phaseIndex 6 of 10` = render in the contract example, `SPEC.md` §5.2). Steps resumable with `--from <step>` and `--until <step>` (SPEC-v2 §8.5). VERIFIED for the list, INFERRED that it is exactly these 10.
**Grade handoff.** Grading exists only on the MacBook (Resolve, local footage `HYPERDRIVE1`). A sandbox runs `until=preview`, uploads `edl.json`, the grade plan and preview to Drive `03 Projects/<edit>/handoff/`, posts a `grade` request with `parent_id`, sets its own `phase_hold='grade'`, releases its lock; the MacBook runs Resolve and uploads graded intermediates to `handoff/graded/`; the sandbox polls every 15 s then runs `--from conform` through final, master and upload. If footage is already graded (`graded=1`) the job skips Resolve (`--no-resolve`). VERIFIED: SPEC-v2 §8.5, SPEC-intake §5.4.
**Track.** The pipeline posts progress events (`POST /api/webhooks/glassjaw/progress`, `ProgressInputSchema`: runId, editId, requestId, origin `terminal|glados`, phase, phaseIndex, phaseCount, unit `frames|seconds|bytes|percent|steps`, done, total, message, segments for the filmstrip, `ask` question, outcome `done|failed|cancelled`, error), throttled to 2 per second; GladOS keeps one `glassjaw_runs` row per run with a step history and pushes it over SSE. A terminal run and a GladOS run look identical. Numbers are real: ffmpeg `-progress`, Remotion `onProgress`, rclone `--use-json-log`, Resolve `CompletionPercentage`. VERIFIED: `docs/projects/content-calendar/SPEC.md` §5, `lib/glassjaw/schemas.ts:95-120`.
**Result back.** The box uploads the render to Drive (`04 Finals/...`), then `POST /api/webhooks/glassjaw/versions {editId, number, videoPath, posterPath, durationS}` (paths relative to the media root). The edit moves to Review and the Watch screen opens on it. GladOS plays it through `/api/glassjaw/media/[...path]` (session-checked, Range 206, path traversal refused) from `GLASSJAW_MEDIA_URL`. Worker registers shoots (`POST /shoots` with clips), edits (`POST /edits`, idempotent on the pipeline's job id) and stage moves (`POST /stage` with progress 0-1). Provisional name then final: first approval locks the title (`name_state`). VERIFIED: `docs/projects/glassjaw/BUILD-REPORT.md`, `SPEC-intake.md` §5.4.
**Approve.** `POST /api/glassjaw/approve` moves Review to Finished and queues `approved`; the worker copies the final to the export folder. Posting is separate (2.6).
**Machines.** (a) `macbook`, kind `mac`, `can_grade=1`, seeded, token = `GLASSJAW_WORKER_TOKEN`, reaches GladOS over Tailscale (not the public domain, because Cloudflare Access blocks token-only calls); (b) Studio Editor sandboxes on MIOSA, preset sizes, no grading; (c) the Mac mini hosts GladOS and runs Content Dump, skill-source fetching, footage index and (when its Drive login allows) post runs. VERIFIED: `lib/glassjaw/store.ts:135`, SPEC-v2 §2.6, `SPEC-set-aside-variants.md:321`.
**"Your own Mac".** Today that means the MacBook running the `glassjaw` watcher under launchd (`com.brody.glassjaw-watch`, SPEC-v2 §9). There is no in-app way to register a new Mac; `POST /api/glassjaw/editors` creates sandboxes only (`editor-provision.ts`, `editors/route.ts`). INFERRED: FounderOS 2.0 needs a "register this Mac" flow that installs the watcher, because GladOS has none.
**Editor parity gate.** Spec 4A: one manifest (`editor/manifest.yaml`), one installer, one doctor, one gate; an editor claims a job only if its bundle version equals the release, its self-check passed, and its capabilities (`edit, train, render, grade, post`) cover the job; a parity fixture (10 s) is rendered on each editor and compared to MacBook reference frames. The Queue tile states what it lacks. Heartbeat carries `ready`, `selfCheck {ok, failing[]}`, `caps`, `running`. VERIFIED design (`SPEC-set-aside-variants.md` §4A) and code (`HeartbeatSchema`, `claimBlock`); full parity-test completion not verified.

**What a style is** (answer): a style is a named bundle (format, skills with pinned versions, default editing notes, graded default, inspiration references, card media). Begin edit copies it into the request; the worker prints it in the brief (`Owner, Format, Style, Skills, Graded, Footage, idea block, Editing notes`, capped at 12 000 chars, notes cut first) and copies `.claude/skills/<slug>/` from the pipeline repo at the recorded sha. A style is "trained" by a `skill_train` job that reads references and produces a demo edit (`style-<slug>`, kind `style_demo`) that Brody approves. The 2.0 equivalent in the spec: a Style entity plus Skill entity plus Rules compiled into briefs. VERIFIED.

### Q2. The Studio chat agent

- **In GladOS:** does not exist (Finding 2). What GladOS offers that is close: (a) Claude Code in a terminal on the MacBook or mini is the de facto conversational control ("organize the dump", "start the edit"); (b) `lib/agents/chat.ts` per-agent chat: system prompt "operator agent ... READ-ONLY", the agent's read-only tools, a spend-confirm card for tools that spend credits (`SPEND_ASK`; re-send with `confirmSpend: true`; cancel with `cancelCall`), screen context up to 4000 chars, model chosen by `chatModelFor`, LLM via `lib/connectors/llm` (stub provider for tests). VERIFIED.
- **Studio actions an agent could trigger today** are exactly the operator routes: begin edit, start, revise, queue revisions, approve, post (a post run), dump organize, train style, move to editor. All are session-gated, `confirm`-gated where they cost money. INFERRED mapping to tools.
- **Skills hidden in the sandbox (2.0 design):** the mechanism GladOS already has is `bundle.tgz` built by the pipeline's `scripts/build-editor-bundle.sh` (pipeline, Brody's editing skills and rules laid out under the box's home), written to `/workspace/editor-bundle.NNN` in 6 MB pieces (one MIOSA file write is 8 MB base64), unpacked into `~`, then `editor-boot.sh` installs tools and starts the watcher; shared secrets re-sent on every boot; "Nobody signs in on a box". VERIFIED: `lib/glassjaw/editor-boot.ts`. The chat UI never needs to show a skill; skills ride on the job, selected by style or by the agent. INFERRED.

### Q3. Computers

- **Create:** sandboxes `createSandbox()` (`POST /sandboxes`, TTL 60 s to 1 day; confirm required). Computers: not creatable from GladOS. Studio Editors are created as sandboxes by `provisionEditors()` (count, preset or size, name), which creates the MIOSA sandbox from template `miosa-sandbox`, inserts the editor row, uploads the bundle in chunks, runs the boot command via `exec`, and returns the token once. VERIFIED: `lib/glassjaw/editors.ts`, `editor-boot.ts`.
- **Start, stop, list:** computers via `computerAction` (`start|stop|restart`), sandboxes via `sandboxAction` (`pause|resume|stop|extend|destroy`). Listing is a snapshot (computers, sandboxes with `/usage` per sandbox, credits) behind SWR. Stop keeps the disk and kills processes; pause keeps memory and bills a small storage rate; a stopped box is restarted by any `exec`. VERIFIED.
- **Status and cost:** status string from MIOSA; rate in cents per hour from `/sandboxes/:id/usage`, shown as "X credits/h (about $Y/h)"; never guessed ("FounderOS bills it by the hour while it runs; it has not reported this one's rate"); credit balance and expiry from `credits.balance()` (`balance_credits`, `credit_expiry_at`). 99,310 credits read as $993.10 (1 credit = 1 cent, 2026-10-25). Confirm dialogs name the cost before charging actions (`resume, extend, start, restart, create`) and the loss before `destroy` (`lib/compute/controls.ts`). VERIFIED.
- **Assign computers to people or agents:** not built (TASKS Next: "hand an agent a computer or sandbox"). The only assignment is a job's `editor_id` (the picker). INFERRED gap for the Compute module spec.
- **Branding:** the account is white-labelled "FounderOS"; copy says "FounderOS Compute" and embed hosts `*.founderos.sh` (`lib/compute/miosa.ts:200`, `app/compute/page.tsx`). VERIFIED.

### Q4. Team, editors and money

See 2.5 (Team tab, roles studio and operator, handoff loop, team posting) and 2.8 (human editors, assignment, payouts). Summary: Studio-side, "money" is MIOSA spend only; there are no per-person payouts in the Studio tabs. Payouts exist only in the dormant Editor panel (`ep_statements`, invoices, mark paid), and GladOS never sends money. VERIFIED.

### Q5. Credits and usage as they relate to Studio

- MIOSA credits: balance in the Compute header (`GDotNumber`, tooltip with expiry) and in the Queue spend card (`creditsLeft()` in `lib/glassjaw/editors.ts`); per-box rate; spend card shows $/h and about $/day for boxes currently on. No ledger, history, cap, budget, alert or per-edit cost exists (TASKS Next: "Credits and usage panel: balance, burn per computer/sandbox, low-credit warning" is open). VERIFIED.
- Claude usage inside editors: not metered by GladOS. Boxes use a shared `CLAUDE_CODE_OAUTH_TOKEN` (subscription), so "usage caps are the limit, not cost" (`docs/projects/footage-library/SPEC.md`). INFERRED: no per-job token accounting in the clone.
- `/usage` page: Claude, Codex, Ollama token readings per machine, 7 or 30 days, pushed by other machines with `USAGE_PUSH_TOKEN` (`app/api/usage/push/route.ts`). Not Studio. VERIFIED.
- Lab spend gate and Apify spend are tracked separately (`lib/content-hub/angles-job.ts` "Lab's spend gate"). VERIFIED.

### Q6. Real, stub, not configured

| Area | State | Evidence |
|---|---|---|
| Board, Calendar, Media Tracker, Queue, live progress | Real: built, deployed to the mini 2026-10-27, tracker imported 123 videos | `docs/PROJECTS.md` S8 |
| Glassjaw worker API, media route, Watch, Raw grid | Real on private main 2026-10-26 | S7, BUILD-REPORT |
| Studio Editor sandboxes | Real: provisioning, boot, heartbeat, wake, idle pause, resize, presets built; fixed bugs documented 2026-11-05 to 11-11 | `lib/glassjaw/editors.ts`, SPEC-set-aside build notes |
| Intake (Content Dump, Begin edit, styles, skills, multi-shoot, skill drafts) | Built, PRs not merged and GladOS branches local until the deploy; live runs "waiting" | `docs/PROJECTS.md` S9 |
| Library (styles training, assets, rules) | Built on `feat/library`, deploy and smoke test waiting | S10 |
| Post button and post runs | Built; MacBook runs them; mini cannot until its Drive login is the owner | SPEC-set-aside build notes |
| Team tab and posting | Built (Monika started 2026-11-05); Telegram pings deferred | SPEC-team |
| Footage | Page real on private main; worker live; Pass B embeddings, faces, whisper and Pass E unticked | `TASKS.md`, S9 |
| Compute | Real for list, sandbox CRUD, computer start/stop/restart, embed; "no live mutation run" recorded for the first controls | `docs/PROJECTS.md` B00 step 3 |
| Compute: create computer, agents on Compute, OpenComputers, credits panel | Not built | TASKS Next |
| Editor panel (`/editor`) | Built against fakes, off by default; real accounts and bots not connected | BUILD-REPORT, `lib/editor/integrations.ts` |
| Studio chat | Does not exist | Finding 2 |
| Not configured badges | `MIOSA_API_KEY`, `GLASSJAW_MEDIA_URL|ROOT`, `GLASSJAW_WORKER_TOKEN` (503), `GLASSJAW_EDITOR_SECRETS_DIR`, `ZERNIO_API_KEY` ("Zernio is not configured. Add ZERNIO_API_KEY to publish from the queue."), footage gateway offline | files cited above |

Honest-or-absent rule is enforced by test (`tests/setup-links.test.ts` per `CLAUDE.md`, VERIFIED in the project instructions, not re-read in the clone).

## 5. What FounderOS 2.0 Studio must have

**A. Studio chat (new, nothing to port)**
1. Per-workspace chat agent in Studio that can: list and search footage, begin an edit (footage, idea, style, format, notes, graded, computer), queue revisions from timestamps, approve, post, organize new footage, train a style, report queue and spend.
2. Spend confirm card for any action that costs credits (port the `SPEND_ASK` pattern, `lib/agents/chat.ts`).
3. Skills invisible in the UI: selected by style or by the agent, shipped to the machine as a versioned bundle; keep a read-only Skills view only if wanted.
4. Streaming progress of the run into the chat, from the same progress events as the Queue.

**B. Footage**
5. Library with Drive and camera-roll (Takeout or phone dump) sources, shot-level search (facets plus free text), thumbnails, playable clips, tag provenance, People review queue with confidence bands, Ingest progress, honest offline state.
6. Unassigned footage inbox with Begin edit, Link to idea, Ignore; Content Dump auto-organize with Undo for 24 h.
7. Agent-callable "find B-roll" returning timecodes.

**C. Edit jobs and render pipeline**
8. Job model: request kinds start_edit, revise, new_variant, rerender, grade, approved (copy final), skill_train, skill_revise.
9. Queue with reorder, pause, cancel, move to another computer, one job per machine, stale-take recovery, real progress (phase, unit, done/total, segments filmstrip), run questions the user answers.
10. Machine picker: Any free, a Mac, a cloud computer; per-job gating on capability and bundle version; auto-wake and auto-pause with idle minutes.
11. Pull-based worker protocol (heartbeat, claim, progress, register version) with per-machine tokens stored hashed; works for a MIOSA box and for the user's own Mac.
12. Own-Mac registration flow (install watcher) and grade-on-Mac capability (Resolve), with sandbox-to-Mac grade handoff.
13. Versions, notes carried across versions, approve and unapprove, rename until first approval, main cut per folder.

**D. Styles, skills, rules, assets**
14. Styles (recipe: format, skills, notes, graded default, inspiration, card media) with Begin-edit picker showing a playing loop; train a style from links, uploads and past edits with a demo, gate report, revise, approve, reject, fork.
15. Rules compiled into every brief with scope and suggestions from repeated notes; Assets with ban; chunked uploads of 50 MB.

**E. Review and revisions**
16. Watch screen: timestamped and general revisions as drafts, dots on the bar, send as one request, status words per note, auto-open new version, phone layout.

**F. Calendar and posting**
17. Month calendar, 2 posts per day, per-platform toggles, pillars, ideas, autofill drafts, drag with server-checked drops, Media Tracker grid with CSV and xlsx export.
18. Find angles on an idea (research then hook and body).
19. Post run: lead magnet, DM automation, review gate, cross-post, verify, with idempotency per video and version, dry run, resume from failed step. Needs a computer-use runner.
20. Views entry by hand until a reader exists.

**G. Compute**
21. Computers and sandboxes: list, create (including computers, new), start, stop, restart, resize, extend, destroy, live desktop embed with renewal, confirm with cost on every charging action, rate and credits shown only when real.
22. Credits and spend: balance, burn per computer, per job, budget and low-credit alert (new; GladOS never built it).
23. Assign a computer to Studio, an agent or a team member (new).

**H. Team**
24. Roles operator and studio member, invite links, handoff loop with append-only log, Send to Brody, member posting with preview-confirm, rate limits, claim-once.
25. Per-role access lists enforced server-side; media never public.

**I. Optional marketplace of human editors (defer)**
26. The `/editor` panel (listings, offers, scorecards, statements, invoices) as a later module; GladOS never moved money and only tracked payables.

**J. Platform rules carried over**
27. Honest or absent states with Set up links; no emojis; tokens only; fresh install blank.

## 6. Risks

1. **The pipeline is not in the source.** Without `glassjaw-pipeline` there is no render, only a contract. Decide to fork it, rebuild it, or run it unchanged; its Python, Remotion, whisper and Resolve dependencies are the real cost. (VERIFIED absence; INFERRED size.)
2. **Resolve grading needs a Mac with a GUI session.** MIOSA Linux boxes cannot grade. A 2.0 user without a Mac has no colour grade path.
3. **Shared Claude Code OAuth token across many boxes** is a licensing and rate-limit exposure and not metered per workspace; multi-tenant billing needs a gateway (ARCHITECTURE D5).
4. **Single-operator model.** GladOS is one workspace, one operator password, two roles, SQLite with trigger-based live counters. BusinessOS is multi-tenant Go and Postgres: SSE revision counters, per-workspace tokens and role policy need redesign.
5. **Media topology.** GladOS reads Drive through an rclone HTTP server on a Mac mini. A 2.0 desktop app needs its own storage story (Drive, local, S3) and Range proxying; no macOS privacy prompt can block it (comment in `lib/glassjaw/media.ts`).
6. **Cost surprises.** Boxes bill per hour; idle logic depends on heartbeats; sandboxes expire after 1 day without keepalive; a stopped box loses processes; rates are only known after a box of that size has run.
7. **Post runs automate a third-party web UI (ManyChat) on a MIOSA computer.** Fragile selectors, an irreversible public post, and a profile copy of a signed-in Chrome on the computer. The code mitigates with idempotency keys, a review gate and computer-off on failure.
8. **Biometrics.** Face tagging is off in the client build for BIPA and GDPR; 2.0 must default faces off with consent.
9. **Stale and unmerged work.** Intake and Library features were local branches awaiting deploy; `TASKS.md` files are stale (editor-pipeline). Treat the specs as intent and the code as truth; re-verify before reuse.
10. **Large stores.** `lib/glassjaw/store.ts` is 2,210 lines and `lib/content-hub/store.ts` 1,196: port behaviour (stage rules, claim rules), not code.
11. **"Camera roll" is unspecified in the repo.** Confirm with Brody what source and permissions (phone dump folder, iCloud, Google Photos Takeout) the agent is allowed to pull from.
12. **Zernio and Instagram limits.** Instagram posts over 90 s become manual posts in the Editor panel; Facebook and Instagram are the only automated platforms.
