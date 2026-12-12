# V Video window

Version 1.0, written 2026-12-10. Part of FounderOS 2.2 (`spec/v3/SPEC.md`). Phase P5, with two P0 items (the licence emails and the K9 fixtures). Migrations 340 to 344. Decisions D50, D54 and D60; SPEC CR43 and CR45; contract K9, plus V's side of K2 (`video`), K4 (`play`) and K5 (the `video` guest resolver). Where this file and the SPEC or `CONTRACTS.md` disagree, those win and this file gets fixed. Brody's rulings beat both.

**Inputs:** `research/v3-canvas/04-video-widget.md` (the source for almost everything here), `spec/v3/SCAFFOLD.md` §7, `research/v3-canvas/README.md`, `spec/modules/M02-studio.md` (§3.11 Watch, §4 tables 187 and 188, §5.4 worker routes, §6.1 to §6.3 jobs and note rules, §6.17 the worker adapter), `spec/v2/workstreams/W09-studio.md` (§6.4 storage keys), `spec/v3/workstreams/M-multiplayer.md` (the `play` relay, the guest resolver registry, Q-M-7).

---

## 1. Purpose

A video being worked on opens as a window on the canvas. It plays a rendered proxy, shows a mini timeline under the player for quick cuts, opens Studio's timecoded notes beside it, and expands into a read-only full timeline of every layer. A cut is an intent op that a worker applies to the project's source and re-renders. Five parts:

1. **The player window** for C's `video` kind: proxy MP4 (HLS past 10 minutes), versions, scrub, storyboard strip, waveform, the poster as its level-of-detail snapshot, and a decode budget of at most 2 playing videos per canvas.
2. **Notes and revision requests** from Studio, in a side panel of the same window (§3.2).
3. **The mini timeline:** a word strip for narration-timed kits, a shot strip for footage, instant preview by skipping cut ranges ("Preview of cut, not rendered"), and snapping to word or shot boundaries with the snapped range shown before Apply.
4. **Apply:** edit ops (`fos_studio_edit_ops`, K9) on the note lifecycle, sent as one Studio `revise` job with `payload.ops[]`, resolved on the worker by a per-project adapter, under the D50 licence gate.
5. **The full timeline, read-only,** from the `timeline.json` each kit writes, virtualised, with chapters collapsed, click-to-seek and notes pinned to items. Plus synced playback for guests over K4.

**Out of scope (SPEC §10):** manual editing in the full timeline, two people editing one timeline live, live Remotion players on the canvas, chunked cloud renders, and any render of a customer's own Remotion project (D50).

## 2. Owns, and must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/video/**` (new, public; SPEC CR43) | `VideoWindow.tsx`, `MiniTimeline.tsx`, `FullTimeline.tsx`, `Snapshot.tsx`, `budget.ts`, `preview.ts` (skip ranges), `snap.ts`, `sync.ts`, `props.ts`, `api.ts`, `player.tsx` and `notes-panel.tsx` (below), and their `*.test.ts(x)`. Under SPEC CR43 the window lives in the public `web/src/video/`. Studio's worker adapters stay private |
| `web/src/video/player.tsx`, `web/src/video/notes-panel.tsx` (moved, CR43) | The player and the note list Studio shares with the window. `StudioPlayer` moves from `web/src/modules/studio/player.tsx` and gains skip ranges and media URL refresh. `NoteRow` and the composer move out of `watch.tsx` into `notes-panel.tsx`, so Watch and the window share one component |
| `web/src/modules/studio/watch.tsx`, `player.tsx` | Only the move above: both import the moved code back from `web/src/video/`. Watch's regions don't change |
| `desktop/backend-go/internal/founderos/video/**` (new) | `routes.go`, `media.go`, `hls.go`, `timeline.go`, `snap.go`, `ops.go`, `apply.go`, `adapters.go`, `licence.go`, `guest.go`, `editor_link.go`, and tests |
| `desktop/backend-go/internal/founderos/studio/ops_revise.go`, `ladder.go` (new) | The op half of Request revision, and the ladder job. Hooks, a few lines each, in `begin.go` (`RequestRevision` takes ops), `jobs.go` (`ClaimPayload.ops`, `project`), `edits.go` (`POST /versions` takes the ladder and project; `WorkerNote` syncs a note-backed op), `kinds.go` (job kind `ladder`) |
| `desktop/backend-go/internal/database/migrations/340_*.sql` to `344_*.sql` | §6 |
| `docs/founderos/openapi/video.yaml` (new); the worker routes and `ClaimPayload` in `studio.yaml` | §7 |
| `workers/studio/fos_worker/ladder.py`, `wordcut.py`, `hyperframes.py`, `kitmanifest.py`, `adapters/**` (new); changes in `run.py`, `brief.py`, `doctor.py`, `protocol.py` | The worker side of §5 |
| `workers/studio/hyperframes/` (new) | `package.json`, lockfile and a render wrapper pinning the HyperFrames CLI (Apache-2.0) |
| `workers/studio/fixtures/video/**`, `workers/studio/tests/test_{ladder,wordcut,hyperframes,adapters_*}.py`, `workers/studio/e2e/apply_roundtrip_test.go` | Fixtures and tests |
| `contracts/video/**`, `contracts/canvas/props/video.json`, `contracts/conformance/src/k9.ts` | K9 schemas and fixtures and the `video` props schema, changed only through the coordinator (run rule 3) |
| `web/tests/e2e/video-*.spec.ts` (the `*-perf.spec.ts` ones run in the existing `perf` project), `web/tests/e2e/mocks/video.ts`, `desktop/tests/electron/video-*.spec.ts` | E2e, perf and Electron tests |
| `web/tests/mp/video-sync.mp.spec.ts` | Shared with M by agreement: the file sits in M's `web/tests/mp/` folder and runs on M's harness, and V writes it. M's ownership of `web/tests/mp/**` must carve it out (reported) |
| `scripts/video/make-stress-timeline.mjs`, `scripts/video/kit-changes-check.mjs` and its test | The VSL v4-shaped stress fixture generator (V-02), and the check for the kit change plan (V-55) |
| `docs/founderos/video/KIT-CHANGES.md`, `docs/founderos/licences/remotion-*.md` | **Private-only.** They name Brody's private repos and company details |

**Must not touch:**
- `web/src/canvas/**` and `web/src/modules/work/**` (C): the frame, the LOD switch, the kind registry, Focus. C registers V's renderer and snapshot by import path; V asks, C adds the line.
- `contracts/canvas/kinds.json` (C) and `CONTRACTS.md` (coordinator). V's changes are proposals (§8).
- `web/src/sync/**`, `internal/founderos/share/**` (M): the `play` relay, comments routes, the projection and `fos_share`. V registers `share.RegisterGuestResolver("video", …)` from its own package.
- `web/src/components/ui/**`: library requests only (§9).
- **AnimationSuite** (`~/.paradev/projects/AnimationSuite`) and the glassjaw pipeline at its pinned SHA. The build never commits there. Kit changes are cross-repo items that need Brody's go-ahead (§5.6), made in AnimationSuite on `main` after reading its `docs/ONBOARDING.md`, never in a skill's frozen copy.
- Studio's Chat, Library, Calendar, Footage and Queue screens. Queue only labels the new `ladder` jobs "Proxy and storyboard".
- M06 compute, machine tokens and the heartbeat.

---

## 3. Design

### 3.1 The window

- **Ref and props.** `ref = {type: "media_edit", id: <edit_id>}` (K2): the versioned video, not one version (CP-V-1). Props, at most 64 bytes in practice: `{version: int | null, view: "player" | "notes"}`. `null` follows the latest version. The playhead, the notes toggle and Expand are personal and never ops (research §4.6).
- **Layout.** Title bar (C's chrome); a header row with the version select ("v3 · 2026-11-12", unseen marked), a ladder chip when the proxy isn't ready, and Notes, Expand and More; the player; the mini timeline (96 px); the Apply bar when open ops or notes exist. The window's default size is 640 × 520 for 16:9 and 420 × 900 for 9:16, min 360 × 300 (CP-V-1). C's `kinds.json` holds the kind's min, default and max, and CR69 makes these the sizes in `kinds.json` (C's table now matches).
- **Versions.** A member's pick sets `props.version` for everyone (one `win.set`). A viewer without edit can peek another version locally: "Viewing v2 · Back to v3". A new version raises a toast "v4 is ready · Open" unless `props.version` is null, which switches at once.
- **Playback ladder.** Proxy MP4 when the ladder is ready. HLS through hls.js (Apache-2.0, listed in `THIRD_PARTY_NOTICES.md`) when the version runs over 600 s. Otherwise the master `video_key`, with the chip "Proxy not made yet · playing the original".
- **Signed URLs** last 15 minutes (K5.5). On a 403 or a network error the window fetches fresh URLs, restores the time and the play state, and retries once. HLS segments go through a loader that refetches the signed playlist on 403.
- **Scrub.** Hovering the storyboard shows the tile for that time from the WebVTT. Dragging the playhead seeks at most every 100 ms, and once more on release. The proxy has a keyframe every second, so a seek lands within 250 ms at p95 on a local file.
- **Level of detail.** When C switches the window to its snapshot (off screen, or under C's size threshold), the window unmounts its `<video>` and shows the storyboard tile at the viewer's last position, else `poster_key`, with the duration and a version chip. The snapshot holds no decoder.
- **Decode budget,** per canvas per viewer (`budget.ts`), from C's compiled budgets (SPEC §3.4 counts 2 videos):
  - At most **2 playing.** Starting a third pauses the one started longest ago, with the chip "Paused so two videos can play".
  - Only the focused window plays with sound. A second playing window is muted.
  - At most **6 mounted** `<video>` elements. Past that, the least recently used goes to its snapshot.
- **Resume position:** per viewer per window in `localStorage`, read and written in try/catch. It's never a prop.
- **Honest or absent:**
  - an edit with no version: "Studio is still cutting this. Progress shows in Queue."
  - a deleted edit: "This video was deleted."
  - a failed ladder: "Proxy failed: {reason}", with Retry
  - no audio: the waveform lane says "No audio track"
  - no timeline: the word strip says "Words show here when the project writes a timeline"

### 3.2 Notes: a side panel, not the `notes` kind

**Decision (Q-V-1).** K2's `notes` kind is a block document with last-writer-wins per block and guest `edit_block`. Studio notes are timecoded rows with a lifecycle (open, sent, fixing, fixed, can't do, resolved) that drive revision jobs. They are different things, so V doesn't reuse `notes`.
- **Notes** opens a 320 px panel on the window's right, `notes-panel.tsx`, the same component Watch uses: the list in time order, timecode chips that seek, statuses, "Type a note at {clock}. Enter saves it.", Undo for 10 minutes, and resolve and reopen for managers. All M02 §6.3 rules hold.
- **Pop out** creates a second `video` window with the same ref and `view: "notes"`, placed to the right (a member `win.create`). For that viewer, a chip in the notes window seeks the player window with the same ref in the same space.
- **Revision requests** are M02's request bar, merged into the Apply bar (§3.4). There is one button: "Apply {n} cuts and send {m} notes".

### 3.3 The mini timeline

Under the player, 96 px. From the top:
1. a 6 px overview of the whole film (only when windowed)
2. the storyboard strip, 40 px
3. the waveform, 24 px, from peaks on a 2D canvas, drawn in tokens
4. the strip, 20 px: **words** when the version's timeline has `words` (narration-timed kits, and footage with a transcript), otherwise **shots** (footage clips, or the camera lane)
5. note dots and cut ranges (hatched)

- **Windowing:** the whole film shows when every word gets at least 24 px. Otherwise it shows a window around the playhead, from 10 s up to the full length, zoomed with Ctrl+wheel or a pinch.
- **Making a cut:** drag across the strip, or I and O, then X. The client snaps live with `snap.ts` and draws the asked range dashed and the snapped range solid. On release it calls `POST /ops` and shows the server's range, which wins. The readout says "Cut 3.7 s · words 112 to 130 · 'and that is why'". When the snap moves either edge by more than 2,000 ms, it adds "Snapped 2.4 s to the nearest word".
- **Affects:** the server lists the timeline items the cut removes, shortens, or whose cue word it removes (`anchor_lost`). They show under the readout before Apply.
- **Trim:** for footage and HTML compositions only, dragging a clip edge on the shot strip makes a `trim` op on that item.
- **Instant preview** (`preview.ts`) uses `requestVideoFrameCallback`. When the position enters an open cut range on this version, it seeks to the range's end. While any open cut exists and Preview is on (P toggles it), the badge **"Preview of cut, not rendered"** shows over the player, along with "4:12 to 3:58 after cuts". Removals are exact. Joins are approximate: no re-timed SFX or captions.
- **Keys,** only while the window has focus and no field has it: Space, Left and Right (5 s), I, O, X, Backspace (deletes the selected open op), P.

### 3.4 Edit ops and Apply

**Ops follow the note lifecycle (M02 §6.3):**

| Move | Actor |
|---|---|
| create `open` | member (own edit) or manager; an agent on a user's turn (T1, Undo 10 min) |
| `open>sent` (Apply) | the same |
| `sent>applied`, `sent>cant_do` (reason ≤ 200) | worker |
| `cant_do>open` (reopen; `job_id` cleared) | manager |
| edit or delete | only while `open` |

- A job that finishes without reporting an op sets it to `cant_do` "The worker didn't report this cut".
- A note-backed op (§3.5) follows its note: `fixed` makes the op `applied`, and `cant_do` copies the reason.

**Snapping** (`snap.go`, the same rules in `snap.ts`, one golden file for both):
- **Words:** a word is in the cut when at least half its length lies inside the asked range. The range becomes `[t0(i0), t0(i1+1))`, or `[t0(i0), t1(i1))` at the last word, so the gap before the cut stays and the gap after it goes (Q-V-7). If no word qualifies, the cut takes the one word nearest the range's centre.
- **Shots,** when there are no words: each edge moves to the nearest shot boundary. If both land on the same boundary, the cut takes the shot that holds the range's centre.
- **Items** (trim): the edge moves to the nearest frame at the timeline's fps, keeping at least 1 frame.
- **Frame,** otherwise: both edges round to the nearest frame.

**Conflicts (K9).** `fos_studio_edits.timeline_rev` rises by 1 on every op create, change or delete, and on every new version. Each op stores the `rev` it was last changed at.
- A write carries `base_timeline_rev`. If it's behind, the server looks at ops changed after it. Any that overlap the new op (the snapped ranges intersect, or the anchors share a word, shot or item) answer `409` with K9's body `{error: {code: "conflict", ...}, current_rev, clashing_op_ids}`. Ops that don't overlap are accepted, which is the rebase.
- The window refetches and says "Someone changed these cuts. Yours wasn't saved." Ops exist only on the latest version, so an older one answers `409 version_not_latest`.

**Apply** (`POST /video/{edit_id}/apply`) is one transaction:
1. It checks that the version is the latest, and applies the licence gate (§3.6).
2. The chosen ops (default: every open op on the version) become `sent` with `job_id`. The chosen notes (default: every open note) become `sent`.
3. One `revise` job is created, or the queued one is joined (M02 §6.3), with `payload.ops: [op_id ≤ 100]` beside `note_ids` and `shots`.
4. The machine picker defaults to the owner's local Macs (§5.7). The spend gate and cost line are M02's.

The worker sees only its job's ops (`ClaimPayload.ops`). `PATCH /fos-worker/studio/ops/{id}` on any other op answers 404.

### 3.5 Project kinds and adapters

The worker reads `fos-kit.json` in the project folder when it registers a version, and reports `project: {kind, kit_version}`. A version without one is `unknown`.

| Kind (UI label) | Op kinds | How an op lands | Where it runs |
|---|---|---|---|
| `ffmpeg_edl` ("Footage edit") | cut, trim, swap_clip | FounderOS's own EDL renderer: rewrite `edl.json` clip ranges, then ffmpeg concat and re-encode | any worker with `ffmpeg_edl` |
| `glassjaw` ("Footage edit") | cut, trim, swap_clip | structured brief lines ("Cut 0:14.200 to 0:17.900 (words 112 to 130)") plus `ops.json` in the job folder. The session reports each op through `PATCH /ops/{id}` | Macs with `edit, render` (M02) |
| `blueprint_3d`, `what_would_happen` ("Narration-timed world") | cut | word cut: splice `vo.wav` at word boundaries, drop the words from `timing.json`, shift `sections.json`, then the kit's build, render and finish from `fos-kit.json`. A builder `KeyError` becomes `cant_do` naming the beat word | Macs with `kit:<id>` (GPU, `--gl=angle`) |
| `blender_studio` ("3D studio render") | cut | word cut on word-id-cued shots; the kit re-renders only the shots whose input hash changed, then re-concats | Macs with `kit:blender_studio` |
| `hyperframes` ("HTML composition") | cut, trim, move, retime | attribute edits on `data-start` and `data-duration`. Relative starts reflow. Then lint, then the pinned render | any worker with `hyperframes` |
| `remotion` ("Code project") | none while `FOS_VIDEO_APPLY=kits` | refused, `409 apply_not_allowed` (§3.6) | |
| `unknown` | cut, trim | each op becomes a plain timecoded note ("Cut 0:14.2 to 0:17.9"), linked by `op_id`, and is sent in the same job | the edit's pipeline |

- **Byte safety:** before an adapter changes a source file, it copies it to `<project>/.fos/backup/<job_id>/` and lists every changed file in the job's status. It never commits or pushes.
- **UI copy** never names Remotion, HyperFrames or Blender (run rule 2). The labels are in brackets above.

### 3.6 The licence gate (D50, D54)

- **`FOS_VIDEO_APPLY=kits`** (the default) allows Apply for `ffmpeg_edl`, `glassjaw`, `blueprint_3d`, `what_would_happen`, `blender_studio`, `hyperframes` and `unknown` (which only makes notes for the edit's own pipeline). `remotion` is refused with "Applying cuts to code projects isn't available yet. Your cuts stay on this version." plus Copy as text.
- **`all`** is set by Brody once D50 is settled. The server logs at boot: "FOS_VIDEO_APPLY=all: the Remotion licence answer must be on file (D50)". Any other value fails the boot.
- **D54:** the headcount is unknown, so the build assumes the Company License applies. The P0 email drafts ask for the tier.
- **In 2.2 every workspace is the owner's own** (D40). Proving that a `blueprint_3d` claim in `fos-kit.json` really is Brody's kit on a hosted platform is a handoff item (Q-V-6).

### 3.7 The full timeline (read-only)

- **Opening it:** Expand opens the window in C's Focus view, which is personal and never an op. The player sits on top and the lanes go below.
- **Lanes:** the ruler; a notes lane; ops as hatched ranges across every lane; camera; object lanes grouped into chapters by id prefix (`s1-`, `s2-`, …) and collapsed to one span row each by default; then voice, music, sfx, caption and segment lanes.
- **Virtualised both ways:** only items inside the visible time range plus one viewport either side are mounted, and only visible rows. At most 400 item nodes are mounted at any time.
- **Seeking and notes:** clicking an item seeks to its start, and clicking the ruler seeks there. A note whose time falls inside an item shows a pin on that item, and the pin seeks.
- **No edit affordances** (SPEC §10).
- **Sources:** the kit's `timeline.json`; for HTML compositions, the parser (§5.5); for `ffmpeg_edl`, the EDL. With none, the view says "No timeline for this video. Projects that write a timeline show every layer here."

### 3.8 Open the project's editor (code projects)

- **What it does:** for `remotion` projects only, the More menu has "Open project editor". This is the Remotion Studio, unnamed in copy. The owner's local worker starts the project's own editor on 127.0.0.1 at a random port, in the project folder, and C opens a `browser_local` window (operator-only, never shared) at that URL.
- **Why that's within the licence:** it's the owner's own machine and their own licence, and FounderOS renders nothing.
- **Never cloud:** there's no MIOSA sandbox variant until D50 is settled (Q-V-2).

### 3.9 Synced playback and guests

- **Leader:** the window's `created_by` (K1, CP-V-5) sends a K4 `play` frame `{t: "play", window_id, version, playing, pos_ms, rate, at}`. It sends on play, pause, seek and rate change, and every 2 s while playing. M relays it clipped by scope (M-22).
- **Followers** compute the expected position from `at`, corrected by the clock offset from K3 `welcome.server_now`:
  - drift of 60 to 250 ms: `playbackRate` 1.05 or 0.95 for up to 2 s
  - drift over 250 ms: a seek
  - a frame for another version: the follower switches to that version
- **Autoplay:** a follower whose browser blocks autoplay with sound sees "Click to join playback" once. "Watch on my own" detaches. Guests never lead.
- **K2 guest `play`** means local playback only. V's resolver answers the `play` action with 200 and changes nothing.
- **The `video` guest resolver** (`guest.go`) returns K5.5's `video` content, `{version, media_url, expires_at, poster_url, timeline?}`:
  - `media_url`: the proxy, else the signed HLS playlist past 600 s, else the master, signed for 15 minutes
  - `timeline`: with every `source` and the project removed; its `words` give the word strip
  - never ops
- **Guest notes** (Q-V-3: guests see guest notes only) come through `GET /api/v1/fos-share/windows/{id}/comments`, which M delegates to V's resolver for `video` (Q-M-7).
- **Settled by CR71:** K5.5's video content carries signed `storyboard_url` and `waveform_url`, so guests get hover tiles and the waveform.
- **Comments** (M Q-M-7) become Studio notes with `author_kind = 'guest'`, `guest_session_id` and `at_ms` from the anchor `{t_ms}`, for `comment` and `edit` guests.

---

## 4. Items

Every item is done when its named test passes in its phase's gate and `BUILD-LOG.md` has a row. Go tests are in `desktop/backend-go/internal/founderos/video/` unless a path is given.

### 4.1 P0

| ID | Item | Phase | Test |
|---|---|---|---|
| V-01 | **Licence emails drafted, never sent.** `docs/founderos/licences/remotion-01-own-projects.md` to hi@remotion.dev asks four things: rendering a customer's own Remotion repo on FounderOS-run machines; the same on the customer's own Mac; loading a customer bundle into a Player; opening a customer's editor in a FounderOS sandbox. `remotion-02-company-licence.md` asks for the Company License tier for FounderOS and Brody's studio (Automators at the $100 monthly minimum against Creators at $25 a seat), with the headcount left for Brody (D54). Each file opens with "Status: draft. Brody sends it. The build never sends mail." | P0 | `licence_drafts_test.go` `TestLicenceDraftsAreDrafts` (the header line, the recipient, and no source file under `desktop/`, `web/src/` or `workers/` containing `remotion.dev`) |
| V-02 | **K9 fixtures** for the P0 contracts commit. Valid: `bp3d-mini`, `hf-mini`, `footage-edl`, `vsl-v4-shape` (written by `scripts/video/make-stress-timeline.mjs`, which this item adds in P0; V-46 reuses it in P5). Invalid: an end before its start, a word with `t1 < t0`, an unknown track kind, 5,001 items. Plus `snap-cases.json` (40 cases) | P0 | `contracts/conformance` fixture check: `npm --prefix contracts/conformance test -- k9-fixtures` |

### 4.2 Data and media ladder

| ID | Item | Phase | Test |
|---|---|---|---|
| V-03 | Migration 340: the media ladder columns, `fos_studio_versions.id`, and job kind `ladder` (§6) | P5 | `schema_test.go` `TestMediaLadderSchema`; `platform/x30_rls_test.go` `TestEveryFosTableHasForcedRLSAndPolicy` |
| V-04 | Migration 341: `project_kind`, `project` and `timeline_rev` on edits | P5 | `TestProjectKindSchema` |
| V-05 | Migration 342: `fos_studio_edit_ops` with forced RLS and a tenancy seed | P5 | `TestEditOpsSchema`; `TestEveryFosTableHasForcedRLSAndPolicy` |
| V-06 | Migration 343: guest notes, `op_id` on notes, and RESTRICTIVE `TO fos_share` policies on `fos_studio_edits` (`id` = an in-scope ref), `fos_studio_versions` and `fos_studio_notes` (`edit_id` = an in-scope ref), on M's template | P5 | `TestGuestNoteSchema`; M's `TestShareRolePoliciesExist` lists the three tables |
| V-07 | **The worker builds the ladder** (`ladder.py`), inside the render job when it has the `ladder` cap: <ul><li>a proxy: short edge 540, H.264, CRF 23, a keyframe every second (`-g fps -keyint_min fps -sc_threshold 0`), AAC 128 kb/s, `+faststart`</li><li>HLS over 600 s: 4 s fMP4 segments</li><li>a storyboard: tiles 160 px on the long edge, 10 × 10 per sheet, one a second up to 600 s and one every 2 s beyond, plus WebVTT `#xywh`</li><li>peaks: 8-bit min and max pairs, 100 a second up to 600 s, at most 60,000 pairs</li><li>`timeline.json` when the kit wrote one</li></ul> | P5 | `workers/studio/tests/test_ladder.py` (ffprobe: GOP ≤ fps frames, height 540, AAC, moov before mdat; tile and VTT counts; peaks length; HLS only past 600 s) |
| V-08 | **Ladder storage in Go.** `POST /fos-worker/studio/versions/{edit_id}/{n}/ladder` stores the keys and validates `timeline.json` against `contracts/video/timeline.json` (≤ 2 MB, ≤ 5,000 items, ≤ 200 tracks, ≤ 30,000 words). An invalid timeline is stored as null with its first error as `timeline_error`. Opening a 2.1 version with no ladder queues one `ladder` job, deduped per version | P5 | `ladder_test.go` `TestLadderStoreValidate`, `TestInvalidTimelineKeepsReason`, `TestBackfillOncePerVersion` |
| V-09 | **The media route** signs every key for 15 minutes. `hls.m3u8` is served with each segment line signed | P5 | `media_test.go` `TestSignedMedia`, `TestHLSPlaylistSigned` |

### 4.3 The window

| ID | Item | Phase | Test |
|---|---|---|---|
| V-10 | **Renderer for the `video` kind,** registered through C: the header, player, mini timeline and Apply bar (§3.1). Props validate against `contracts/canvas/props/video.json` | P5 | `web/tests/e2e/video-window.spec.ts` "opens from Studio, plays the proxy, props round-trip" |
| V-11 | **Versions:** a member's pick is one `win.set` seen by a second context; a viewer's peek stays local; the "v4 is ready" toast; `null` follows the latest | P5 | `video-window.spec.ts` "version shared, peek local, new version toast" |
| V-12 | **Playback ladder and refresh:** proxy, HLS past 600 s, master with its chip; a 403 at a 2 s test expiry refetches and keeps playing from the same time | P5 | `video-window.spec.ts` "ladder fallbacks", "expired URL refresh keeps time and play state" |
| V-13 | **Scrub:** hover tiles from the VTT, drag seeks throttled to 100 ms, seek p95 ≤ 250 ms on the fixture proxy | P5 | `web/tests/e2e/video-seek-perf.spec.ts` (the `perf` project matches `-perf.spec.ts`) |
| V-14 | **Waveform** lane from peaks; "No audio track" when there's none | P5 | `video-mini-timeline.spec.ts` "waveform drawn, no-audio state" |
| V-15 | **The snapshot as LOD:** the tile at the last position, else the poster, with the duration and version chips; zero `<video>` elements in a snapshot | P5 | `web/tests/e2e/video-lod.spec.ts` "zoom 0.15 unmounts every video; zoom back restores the time" |
| V-16 | **Decode budget:** ≤ 2 playing (the third pauses the oldest with its chip), sound only in the focused window, ≤ 6 mounted (LRU to snapshot) | P5 | `web/tests/e2e/video-budget.spec.ts` (8 windows, play 3, count playing, muted and mounted elements) |
| V-17 | **Personal resume position** in `localStorage` with try/catch; the page works with storage throwing | P5 | `video-window.spec.ts` "resume per viewer; storage blocked still renders" |
| V-18 | **Honest states** (§3.1 list); a project no machine can apply to shows "No machine can apply cuts to this project" with a Set up link to Queue's Register a Mac | P5 | `web/tests/e2e/video-honesty.spec.ts` (one case per state) |

### 4.4 Notes

| ID | Item | Phase | Test |
|---|---|---|---|
| V-19 | **`notes-panel.tsx` and the player moved to `web/src/video/`** (CR43); Watch imports them back and keeps every M02-U02 behaviour | P5 | `web/tests/e2e/studio-review.spec.ts` unchanged and green; vitest `web/src/video/notes-panel.test.tsx`; P's `web/tests/unit/apps-private-imports.test.ts` (P-23) still passes, since only private Studio imports the public video code |
| V-20 | **The notes side panel** in the window: 320 px, note at the playhead with Undo, chips seek, manager resolve and reopen | P5 | `web/tests/e2e/video-notes.spec.ts` "note at playhead, undo, seek, resolve" |
| V-21 | **Pop out** makes a `video` window with the same ref and `view: "notes"`; its chips seek the player window for that viewer | P5 | `video-notes.spec.ts` "pop out, chip seeks the player window" |

### 4.5 Mini timeline, ops and preview

| ID | Item | Phase | Test |
|---|---|---|---|
| V-22 | **Mini timeline** layout and windowing (§3.3): 96 ± 2 px; whole film when words get ≥ 24 px, else 10 s to full with Ctrl+wheel | P5 | `web/tests/e2e/video-mini-timeline.spec.ts` "rows and heights, windowing threshold" |
| V-23 | **Word strip and shot strip,** chosen as §3.3 says | P5 | `video-mini-timeline.spec.ts` "words for kits, shots for footage, camera lane fallback" |
| V-24 | **Snapping,** server and client, from one golden file | P5 | `snap_test.go` `TestSnapGolden`; `web/src/video/snap.test.ts` (both read `contracts/video/fixtures/snap-cases.json`) |
| V-25 | **Affects** (removed, shortened, `anchor_lost`) returned with every snap and shown before Apply | P5 | `snap_test.go` `TestSnapAffects`; `video-mini-timeline.spec.ts` "affects listed" |
| V-26 | **Instant preview:** skips cut ranges, shows the badge "Preview of cut, not rendered" and the new length; the position is never inside a cut range for more than 100 ms | P5 | `web/tests/e2e/video-preview-cut.spec.ts` (sampled with `requestVideoFrameCallback`) |
| V-27 | **Keys** I, O, X, Backspace, P, Space and the arrows, only with focus and never while typing | P5 | `video-mini-timeline.spec.ts` "keys" |
| V-28 | **The ops API:** create, change and delete with snapping; latest version only; op kinds per project kind (`400 invalid` with `op_not_supported`); ≤ 200 open ops per version; Undo 10 min through `fos_studio_actions` | P5 | `ops_test.go` `TestOpLifecycle`, `TestOpUndo`, `TestOpKindsPerProject`, `TestOpCap` |
| V-29 | **Conflicts:** a stale overlapping write answers 409 with clashes and rev; a stale non-overlapping one is accepted | P5 | `ops_test.go` `TestOpConflict409`, `TestOpRebaseNonOverlapping`; `video-mini-timeline.spec.ts` "two contexts, one 409 message" |
| V-30 | **Op rules mirror notes,** including an unreported op becoming `cant_do` and a note-backed op following its note | P5 | `ops_test.go` `TestOpRulesMirrorNotes`, `TestNoteBackedOpFollowsNote` |
| V-31 | **Apply:** one transaction, ops and notes `sent`, one job created or joined, `payload.ops`, spend gate | P5 | `apply_test.go` `TestApplyOneTransaction`, `TestApplyJoinsQueuedRevise`, `TestApplySpendGate` |
| V-32 | **The licence gate:** `kits` refuses `remotion` with 409 `apply_not_allowed`; `all` logs the boot line; any other value fails the boot | P5 | `licence_test.go` `TestApplyLicenceGate`, `TestApplyEnvValues`; `video-honesty.spec.ts` "code project apply refused" |
| V-33 | **Workers see only their job's ops;** a foreign op answers 404 | P5 | `studio/ops_revise_test.go` `TestWorkerSeesOnlyJobOps` |

### 4.6 Worker adapters

| ID | Item | Phase | Test |
|---|---|---|---|
| V-34 | **Kit manifest and adapter registry** (`kitmanifest.py`, `adapters/__init__.py`): read `fos-kit.json`, report `project`, pick the adapter, fall back to `unknown` | P5 | `workers/studio/tests/test_adapters_registry.py` |
| V-35 | **Reference word splicer** (`wordcut.py`): sample-accurate cuts at word boundaries with a 10 ms equal-power crossfade; later words and sections shift by the removed length; stable word ids kept; refuses mixed sample rates. A kit's own `splice` command overrides it | P5 | `test_wordcut.py` (output length = input minus removed ± 1 ms; audio outside the crossfades bit-identical) |
| V-36 | **Word-kit adapter** for `blueprint_3d` and `what_would_happen`: splice, the kit's build command, check the output, register the version with `timeline.json`, mark ops; a `KeyError` from a builder becomes `cant_do` naming the word | P5 | `test_adapters_wordkit.py` |
| V-37 | **Footage adapters:** the `ffmpeg_edl` renderer (cut, trim and swap math on clips) and `glassjaw` brief lines plus `ops.json` | P5 | `test_adapters_footage.py` (an EDL math table, one row per case); `test_brief.py` "ops as lines" |
| V-38 | **Blender studio adapter** through the kit's commands (K-7); until K-7 lands, the kind falls back to `unknown` | P5 | `test_adapters_blender.py` (a stub kit); live run blocked on K-7 |
| V-39 | **HTML composition parser** (`hyperframes.py`, stdlib `html.parser`, no new dependency): `class="clip"` with `data-start` (absolute, or relative like `intro + 0.5`), `data-duration`, `data-track-index`; nested `data-composition-src` offset by `data-playback-start`; a reference cycle is an error; a clip with a root-level GSAP tween gets `edit.move = false`. Output is a K9 timeline, used for lanes and snapping | P5 | `test_hyperframes.py` (golden timeline, relative chains, nested offsets, cycle error, tween flag) |
| V-40 | **HTML composition adapter:** edits change only the attribute values they touch (every other byte identical). A cut shifts absolute starts after the range, trims overlapping clips and removes clips wholly inside it. Then lint, then the pinned render | P5 | `test_adapters_hyperframes.py` (byte preservation, cut math table) |
| V-41 | **Unknown projects:** ops become timecoded notes linked by `op_id`, sent in the same job, shown in the brief | P5 | `apply_test.go` `TestApplyUnknownBecomesNotes`; `test_brief.py` "note-backed ops" |
| V-42 | **Apply round trip, Blueprint 3D fixture.** `workers/studio/fixtures/video/bp3d-mini/` has the real project layout (`script.json`, `timing.json` with 36 words, `sections.json`, a 12 s `vo.wav`, a `build_world.py` using `fr`, `find`, `sq` and `WordFrame`, `finish.py` making captions from words, `fos-kit.json`). A stand-in render step draws word-cued cards with ffmpeg, because the three.js engine lives in a private repo. Cut words 10 to 14, then Apply. A new version arrives that is shorter by the snapped range ± 1 frame, its captions lack the dropped words, its `timeline.json` words are reindexed with the ids kept, its ops are `applied`, and its ladder is present | P5 | `workers/studio/e2e/apply_roundtrip_test.go` `TestApplyRoundTripBlueprint3D` (the Go server and the real worker; fakes off for the worker) |
| V-43 | **Apply round trip, HyperFrames fixture.** `fixtures/video/hf-mini/` has 3 clips, one relative start and one nested composition. Cut 2.0 to 3.5 s with the real pinned render. The new version is 1.5 s shorter ± 1 frame and its timeline matches the parser | P5 | `apply_roundtrip_test.go` `TestApplyRoundTripHyperFrames` |
| V-44 | **Live proof** on a copy of a real Blueprint 3D project on Brody's Mac after K-1 to K-5: one word cut, with `qa.py` passing (voice, SFX and captions in sync) | P5 | `BUILD-LOG.md` row with the job id and the `qa.py` output; blocked until Brody's go-ahead on §5.6 |

### 4.7 Full timeline, editor link, sync, contract

| ID | Item | Phase | Test |
|---|---|---|---|
| V-45 | **Full timeline view** (§3.7): Focus, lanes, chapter collapse, click-to-seek, note pins, ops hatched, the no-timeline state | P5 | `web/tests/e2e/video-timeline.spec.ts` |
| V-46 | **Stress:** `scripts/video/make-stress-timeline.mjs` writes `vsl-v4-shape` (3,515 frames at 24 fps; 524 group items, 204 packets, 36 labels, 25 planes, 34 shots, about 800 items in all; synthetic labels). It opens in under 1 s from Expand to the first painted lanes (p95 of 5 runs, production build, headless); the p95 frame is ≤ 20 ms while scrolling; at most 400 item nodes are mounted | P5 | `web/tests/e2e/video-timeline-open-perf.spec.ts` (`perf` project) |
| V-47 | **Open project editor** for `remotion` projects: operator-only, local, opens `browser_local`; hidden from guests and non-operators | P5 | `editor_link_test.go` `TestEditorLinkOperatorOnly`; `desktop/tests/electron/video-editor-link.spec.ts` (Electron with `FOS_HIDE_WINDOW=1`, a fake worker URL) |
| V-48 | **Synced playback:** the leader's frames, the rate nudge, seeks past 250 ms, version follow, join and detach | P5 | `web/tests/mp/video-sync.mp.spec.ts` (an owner plus 2 headless guests over 30 s: drift p95 ≤ 250 ms; pause seen within 300 ms; seek seen within 300 ms) |
| V-49 | **The guest resolver for `video`:** K5.5's `{version, media_url, expires_at, poster_url, timeline?}`, the timeline stripped of sources and project, guest notes only through comments, no ops, `play` as a no-op | P5 | `guest_test.go` `TestGuestContentProjection` (the body validates against K5.5's `video` schema), `TestGuestNotesOnly`, `TestGuestPlayIsNoop`; S's projection property test registers `video` |
| V-50 | **Guest comments become notes** (`author_kind = 'guest'`) for `comment` and `edit` guests | P5 | `guest_test.go` `TestGuestCommentBecomesNote`; M's `TestVideoCommentDelegates` |
| V-51 | **Local first:** Apply targets the owner's Macs by default. `doctor.py` reports `ladder`, `ffmpeg_edl`, `hyperframes` and `kit:<id>`, and `kit:*` only on macOS with a GPU renderer. A cloud worker takes a job only when it's picked in the machine picker and has the cap | P5 | `test_doctor.py` "video caps"; `apply_test.go` `TestApplyTargetsCapableWorker` |
| V-52 | **Contract:** `video.yaml` and the `studio.yaml` changes; `node scripts/fos/api-bundle.mjs --check` and `npm run api:gen` show no drift | P5 | `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff; `contract_test.go` `TestVideoShapes` (every route's body matches `video.yaml`, and the Snap and 409 bodies match K9) |
| V-53 | **K9 conformance:** the fixtures validate; a cut inside a word snaps to the word's boundary; a stale overlapping op answers 409; a stale non-overlapping op is accepted | P5 | `contracts/conformance/src/k9.ts`, run by the SPEC §7 gate |
| V-54 | **Tenancy:** every V route is in the W01 tenancy suite; workspace B gets `not_found` on A's edits, ops and media | P5 | `tenancy_test.go` `TestVideoTenancy` |
| V-55 | **The kit change plan,** `docs/founderos/video/KIT-CHANGES.md` (K-1 to K-8 with exact files), with one `BLOCKERS.md` row per change until Brody's go-ahead (D60) | P5 | `node --test scripts/video/kit-changes-check.test.mjs`: `KIT-CHANGES.md` has K-1 to K-8, each naming at least one file, and `BLOCKERS.md` has a row for each K-n not marked approved by Brody |
| V-56 | **Quality bar:** the window and the Focus timeline pass the flicker harness in both modes; motion uses the one curve; reduced motion and Calm cut instantly | P5 | the W03 harness (`web/tests/visual/compositor.vis.ts`) on `/work` with two `video` windows open and on Focus with the full timeline, in both modes; `video-window.spec.ts` "reduced motion" |

**Count:** 56 items.

---

## 5. Worker side

### 5.1 `fos-kit.json` (written by each kit, read by `kitmanifest.py`)

```
{ "kit": "blueprint_3d"|"what_would_happen"|"blender_studio"|"hyperframes"|"ffmpeg_edl"|"glassjaw"|"remotion",
  "version": "<kit version>", "fps": 24,
  "voice": "vo.wav", "words": "timing.json", "sections": "sections.json"?,
  "splice": ["python", "assemble.py", "splice", "--ops", "{ops}"]?,      // optional; else wordcut.py
  "build": ["./run.sh", "--from", "build"],                               // rebuild, render, finish
  "output": "out/final.mp4", "timeline": "out/timeline.json" }
```
Commands run with the project folder as the working directory, in a child process group, under the job's cancel. Paths can't leave the project folder.

### 5.2 Word cuts

- **The splicer:**
  - converts each op's range to sample positions in `vo.wav` (output time minus the kit's voice offset, read from `timeline.json`'s voice track)
  - crossfades 10 ms at each join
  - writes the new `vo.wav`
  - drops the words from `timing.json` and shifts later `t0` and `t1`, and the sections, by the removed length
- **Word ids are stable** (K-8). The world builder finds beats by words, so the whole film re-times itself on the rebuild.

### 5.3 Job flow (`run.py`)

`revise` with ops runs these steps:
1. fetch the project (local path for local workers)
2. back up the files it will touch
3. adapter `apply(ops)`
4. kit `build`
5. ladder
6. `POST /versions` with `project` and `timeline_upload_id`
7. `PATCH /ops/{id}` for each op
8. finish

A failure at any step marks the job's unreported ops `cant_do` with the step's error (≤ 200 chars).

### 5.4 Ladder job

The `ladder` kind needs cap `ladder` (ffmpeg and ffprobe). It's queued ahead of footage indexing and behind edit work, and touches no source.

### 5.5 HTML compositions

- **The parser** resolves `data-start` expressions of the form `<id> (+|-) <seconds>`, or a number. Anything else is an error that names the attribute.
- **Track kinds:** audio clips map to `voice` or `music` lanes by `data-role` when present, else `clip`.
- **Rendering** uses the CLI pinned in `workers/studio/hyperframes/package-lock.json`, recorded in `BUILD-LOG.md` on the day V-43 starts.

### 5.6 Kit changes (cross-repo, AnimationSuite on `main`, each needs Brody's go-ahead)

| # | Repo and file | Change |
|---|---|---|
| K-1 | AnimationSuite `styles/blueprint-3d/projects/*/`, `styles/what-would-happen/*/`, `styles/faceless-batch-01/blender/` | add `fos-kit.json` (§5.1) |
| K-2 | `styles/blueprint-3d/projects/vsl-repo/build_world.py` (and the template it's copied from) | `fr()` and `fe()` return `WordFrame(int)`, carrying the word index through `+` and `-` with an int; `stand`, `shot` and the group, label and packet helpers record `anchor: {type: "words", i0, i1}` when given a `WordFrame`, else `{type: "frame"}` |
| K-3 | the same project, new `timeline_out.py` (about 100 lines) | writes `out/timeline.json` (K9): `shots` to camera, `groups`, `planes`, `labels` and `packets` to object lanes by id prefix, `sections.json` to voice, finish events to music, SFX and captions, and world, `show` and `logo` to segments |
| K-4 | `finish.py` | writes the events it places (SFX, music, captions) to `out/finish-events.json` |
| K-5 | `run.sh`, `assemble.py` | `run.sh --from build` (skip script, voice and timing); `assemble.py splice --ops <file>` with the kit's own crossfade rule |
| K-6 | `styles/what-would-happen/*/spec.py` and its engine | K-2 and K-3 for the white world, cueing by words |
| K-7 | `styles/faceless-batch-01/blender/specs/vNN.py`, `dispatch.py`, `build.py` | cue shots by stable word id instead of list index; cache frames by shot input hash; re-concat |
| K-8 | `timing.py` in each kit | every word gets a stable `id` (its index at first transcription), kept through splices |

Until each change lands, its project kind falls back to `unknown` (notes), and its lanes show only what the ladder can see.

### 5.7 Where renders run (local first in 2.2)

- **Mac workers** (`--gl=angle`, GPU) take everything.
- **MIOSA cloud workers** have no GPU until early 2027, so they report only `ladder`, `ffmpeg_edl` and `hyperframes`, and take a job only when it's picked for them.
- **Proxies are always served from platform storage,** never from a sandbox.

---

## 6. Data and migrations

All in `desktop/backend-go/internal/database/migrations/`. Every new table has `workspace_id`, forced RLS through `fos_apply_tenancy`, an index led by `workspace_id`, and a tenancy seed. Applied migrations are never edited.

| # | File | Changes |
|---|---|---|
| 340 | `340_fos_studio_media_ladder.sql` | `fos_studio_versions` adds: <ul><li>`id uuid not null unique` (backfilled with UUID v7; K9 `version_id`)</li><li>`proxy_key`, `hls_key`, `storyboard_vtt_key`, `storyboard_keys text[]` (≤ 200), `waveform_key`, `timeline_key` (all null)</li><li>`timeline_sha char(64) null`, `timeline_error text null` (≤ 300)</li><li>`ladder_state text not null default 'none'` check `none\|pending\|ready\|failed`, `ladder_error text null` (≤ 300)</li></ul>`fos_studio_jobs.kind` check adds `ladder`; `fos_studio_jobs` adds `version int null` (the ladder's target) |
| 341 | `341_fos_studio_project_kind.sql` | `fos_studio_edits` adds: <ul><li>`project_kind text not null default 'unknown'` check `ffmpeg_edl\|glassjaw\|blueprint_3d\|what_would_happen\|blender_studio\|hyperframes\|remotion\|unknown`</li><li>`project jsonb null` `{kit_version, worker_id}` (no paths)</li><li>`timeline_rev bigint not null default 0`</li></ul> |
| 342 | `342_fos_studio_edit_ops.sql` | **`fos_studio_edit_ops`:** <ul><li>`id uuid`; `edit_id` cascade; `version int`, with an fk to `(edit_id, number)`</li><li>`base_timeline_rev bigint`; `rev bigint`</li><li>`kind` check `cut\|trim\|move\|retime\|swap_clip`</li><li>`from_ms`, `to_ms int` check `0 <= from_ms < to_ms <= 86400000`; `asked_from_ms`, `asked_to_ms int`</li><li>`anchor jsonb` (`words {i0,i1}`, `shot {shot_id}`, `item {item_id}` or `frame`); `args jsonb` (≤ 2 KB)</li><li>`status` check `open\|sent\|applied\|cant_do` default `open`; `reason text null` (≤ 200), check `status <> 'cant_do' or length(trim(reason)) > 0`</li><li>`job_id uuid null`; `note_id uuid null`</li><li>`author_kind` check `user\|agent`; `author_user_id`; `deleted_at null` (a tombstone for rebase); timestamps</li></ul>Indexes `(workspace_id, edit_id, version, status)` and `(workspace_id, edit_id, rev)` |
| 343 | `343_fos_studio_guest_notes.sql` | `fos_studio_notes`: <ul><li>`author_kind` check adds `guest`; `author_user_id` becomes nullable, with check `author_kind = 'guest' or author_user_id is not null`</li><li>adds `guest_session_id uuid null`, `guest_name text null` (≤ 40), `op_id uuid null`</li></ul>`GRANT SELECT` to `fos_share` on `fos_studio_edits`, `fos_studio_versions` and `fos_studio_notes`, and `GRANT INSERT` on `fos_studio_notes`, with RESTRICTIVE `TO fos_share` select policies on all three (M's §5.6 template) and an insert policy on `fos_studio_notes` limited to `author_kind = 'guest'`. The grants also go into S's `s22-share-grants.json` (S-SH-08). It runs after M's 315 (the role) and S's 352 (default privileges revoked), so the grants are explicit |
| 344 | (reserved) | V fixes after any of 340 to 343 is applied |

**Storage keys** use W09 §6.4's 4-segment form, under `<ws>/studio/version-<edit_id>/`: `v<N>-proxy.mp4`, `v<N>-hls.m3u8`, `v<N>-hls-init.mp4`, `v<N>-hls-<k>.m4s`, `v<N>-sb.vtt`, `v<N>-sb-<k>.jpg`, `v<N>-peaks.json` and `v<N>-timeline.json`. Every byte written records a `fos_usage_events` storage row.

**Canvas state** is only `ref` and `{version, view}`. Notes, ops and timelines live in Studio tables, never in the canvas document.

---

## 7. Contract

### 7.1 `docs/founderos/openapi/video.yaml` (`/api/v1/fos/video`, member routes)

```yaml
/{edit_id}:                        # member (own) or manager; read
  get: 200 { edit_id, name, format, project: { kind, kit_version|null, apply: allowed|licence|no_worker },
             versions: [{ number, id, created_at, duration_s, unseen, ladder_state }], latest, timeline_rev }
/{edit_id}/versions/{n}/media:     # read
  get: 200 { proxy_url|null, hls_url|null, master_url, poster_url|null,
             storyboard: { vtt_url, sprite_urls[] }|null, waveform_url|null, expires_at, ladder_state, ladder_error? }
/{edit_id}/versions/{n}/hls.m3u8:  # read; segment lines signed for 15 min
/{edit_id}/versions/{n}/timeline:  # read
  get: 200 { timeline: Timeline|null, source: kit|parser|edl|none, rev, timeline_error? }
/{edit_id}/ops:
  get:  { query: version, 200: { items: [EditOp], rev } }
  post: # write; body { version, kind, range{from_ms,to_ms}, base_timeline_rev, args? }
        201: { op: EditOp, snapped: Snap, rev }
        409: [conflict { current_rev, clashing_op_ids[] } (K9), version_not_latest]   400: [invalid (op_not_supported, out_of_range), op_cap]
/{edit_id}/ops/snap:               # read; body { version, kind, range } → 200 Snap  (no write)
/ops/{id}:
  patch:  { body: { range?, args?, base_timeline_rev }, 200: { op, snapped, rev }, 409: [conflict, op_not_open] }
  delete: { query: base_timeline_rev, 204, 409: [conflict, op_not_open] }
/ops/{id}/reopen:                  # manager; 200 EditOp; 409 op_move
/{edit_id}/apply:                  # member (own); spend
  post: body { version, op_ids?[≤100], note_ids?[≤50], ask?≤2000, worker_id?|null, confirm? }
        201 { job_id, ops_sent, notes_sent, ops_as_notes }  |  202 (spend gate)
        409: [apply_not_allowed, nothing_to_apply, version_not_latest, posted_no_revisions, worker_disabled]
/{edit_id}/editor:                 # operator only (local operator mode); 200 { url } ; 409 not_code_project
Snap:   { asked{from_ms,to_ms}, snapped{from_ms,to_ms}, anchor, far: bool,      # K9 names `snapped`
          affects: [{ item_id, track, label, effect: removed|shortened|anchor_lost }] }   # K9 as amended by CR70
EditOp: K9 edit op + { version, rev, asked{from_ms,to_ms}, reason?, note_id? }
```

**Streams** (`x-sse-events`, `studio` topic): `op.created` and `op.updated` `{edit_id, op_id, rev}`, and `ladder.ready` `{edit_id, version}`. The window refetches on them.

### 7.2 `studio.yaml` changes (worker routes, `/api/v1/fos-worker/studio`)

- `POST /versions` gains `project? {kind, kit_version}` and `timeline_upload_id?`.
- New `POST /versions/{edit_id}/{n}/ladder` `{proxy_upload_id, hls_upload_ids?[], storyboard_vtt_upload_id, storyboard_upload_ids[], waveform_upload_id?, timeline_upload_id?}` returns `Version`. Errors: 409 `upload_incomplete`, 400 `timeline_invalid` (stored with its reason).
- New `PATCH /ops/{id}` `{status: applied|cant_do, reason?}` returns `EditOp`. Errors: 404 outside the job, 409 `op_move`, 400 `cant_do_reason`.
- `ClaimPayload.job` gains `version`, `project {kind, kit_version}` and `ops [{id, kind, range, anchor, args}]`. These are the job's own ops only.

### 7.3 K9

V builds K9 as written:
- `timeline.json` is validated on every ladder upload.
- Edit ops follow §3.4.
- An op inside a word snaps to its boundary, and the snapped range is returned before Apply.
- A stale overlapping op answers 409.
- Apply makes a new media version through the project's adapter.

The `video` props schema and the `play` frame use are V's side of K2 and K4.

---

## 8. Contract proposals (outcomes)

| # | Proposal | Bump | Outcome |
|---|---|---|---|
| CP-V-1 | K2 `video`: `ref.id` is the **edit id** (the versioned video), and `props.version` picks the version. Without this, an immutable `ref` to one version makes the versions switcher impossible, and M's content-table rule (`ref_id` = row id) needs the edit id. Also set `min {360, 300}`, `default {640, 520}`, `max {4000, 3000}` and `props_schema: canvas/props/video.json` | K2 minor | Accepted, merged in CONTRACTS v1.1 K2 as `ref_type: media_edit` with the version in `props.version`. The sizes live in C's `kinds.json` and match V's (CR69) |
| CP-V-2 | K9 units: `words[].t0` and `t1` are seconds of output time; items' `start` and `end` are frames at `fps`; an op's `range` is ms in the output time of its version; `version_id` is `fos_studio_versions.id` | K9 minor (clarifying) | Accepted, merged in CONTRACTS v1.1 K9 (Units) |
| CP-V-3 | K9 additions, all optional: `words[].id` (stable word id), `kit: {id, version}` on the timeline, `rev` on the timeline, and the anchor variant `{type: "item", item_id}` for trims on clip edges (research §4.2 had it; K9 doesn't) | K9 minor | Accepted, merged in CONTRACTS v1.1 K9 |
| CP-V-4 | K9 snap and conflict shapes: `POST …/ops/snap` returns `{asked, range, anchor, far, affects[]}`; a 409 body carries `{clashes: [op_id], rev}` | K9 minor | Accepted with K9's names, merged in CONTRACTS v1.1 K9: the snapped range is `snapped`, and the 409 body is `{error, current_rev, clashing_op_ids}`. V uses those names (§3.4, §7.1). K9's `affects` carries each item's effect (CR70) |
| CP-V-5 | K4 `play` gains `version`. K1 window exposes `created_by` so clients know the leader (M names "its owner", but K1 has no owner field). K3 `welcome` gains `server_now` (ms) for the followers' clock offset | K4, K1 and K3 minor | Accepted, merged in CONTRACTS v1.1 K1, K3 and K4 |
| CP-V-6 | K5.5 `video` content: `{media: {proxy_url, hls_url?, poster_url, storyboard?, waveform_url?, expires_at}, words?, timeline? (no source), notes: [guest notes]}`, and HLS segments re-signed by refetching the playlist on 403 | K5 minor | Accepted in part, merged in CONTRACTS v1.1 K5.5 as `{version, media_url, expires_at, poster_url, timeline?}` with refetch on 403. Words ride in the timeline and guest notes in comments (§3.9). Storyboard and waveform for guests: added by CR71 |

---

## 9. Library requests

Each is logged in `BLOCKERS.md` as "library request: <name> (V)" until it lands. Until then, the screen builds its hooks, data and tests, and renders nothing custom in that slot (run rule 5).

| ID | Item | What it needs |
|---|---|---|
| L-V-1 | `video-player` additions | an HLS source through an attach hook (hls.js); `requestVideoFrameCallback` time events; a `skipRanges` prop with a badge slot; a source swap that keeps the time and play state; imperative pause and mute for the decode budget |
| L-V-2 | `media-timeline` (mini) | stacked rows (overview, storyboard sprite with VTT hover, waveform canvas, word or shot strip, markers); range select with a dashed asked range and a solid snapped range; hatched ranges; draggable clip edges; windowed zoom |
| L-V-3 | `timeline-lanes` (full, read-only) | ruler, lane headers, collapsible lane groups, items virtualised by time and rows, playhead, pins on items, hatched overlays; ≤ 400 mounted items |
| L-V-4 | `waveform` | min and max peaks drawn on a 2D canvas from tokens, at any width |

---

## 10. Open questions, each with the default the build takes

| # | Question | Default |
|---|---|---|
| Q-V-1 | Reuse K2's `notes` kind for Studio notes, or a panel in the video window? | **A panel,** plus Pop out as a second `video` window with `view: "notes"`. `notes` stays the block document |
| Q-V-2 | "Open project editor" for generic Remotion projects: where does it run? | **Local only,** operator-only, on the owner's Mac, in a `browser_local` window. No MIOSA variant until D50 is settled |
| Q-V-3 | Do guests see members' notes? | **No.** Guests see guest notes only. Internal notes stay internal |
| Q-V-4 | Is a version pick shared or personal? | **Shared** for members (`props.version`). A personal peek for everyone else |
| Q-V-5 | The decode budget: 2 playing (SPEC §3.4) or about 4 (research §4.6)? | **2 playing and 6 mounted,** re-set from C's P0 benchmark |
| Q-V-6 | How a hosted platform proves a project really is one of Brody's kits for the `kits` gate | **2.2 trusts `fos-kit.json`,** because every workspace is the owner's own (D40). Kit identity checks go in `HANDOFF-2.2.md` |
| Q-V-7 | Does a word cut remove the gap before the cut or the gap after it? | **After:** `[t0(i0), t0(i1+1))` |
| Q-V-8 | A cut that removes a beat's cue word: block Apply? | **No.** Warn with `anchor_lost` in the snap. If the build then fails, the op is `cant_do` naming the word |
| Q-V-9 | Can K-1 to K-8 be made in AnimationSuite? | **Not without Brody's go-ahead.** Until then, word kits and Blender fall back to notes, and V-44 stays blocked |
| Q-V-10 | May ops on a `remotion` project go to a worker as notes under `kits`? | **No.** They stay on the version, with Copy as text, until D50 is settled |

---

## 11. Conflicts found while writing, and how they were settled

1. **Decode budget:** research §4.6 plays about 4 at once. Settled by SPEC §3.4, which counts 2: this spec takes 2 (Q-V-5).
2. **K2 `video` ref:** `media_version` with an immutable ref can't switch versions. Settled: CP-V-1 accepted (K2 `media_edit`).
3. **The name "Open in Studio":** Settled by CR45: the label is "Open project editor".
4. **Signed URLs:** K5.5's 15-minute URLs expire during long playback. Settled: CP-V-6 accepted (refetch on 403).
5. **The video window leader:** K1 had no owner field. Settled: CP-V-5 accepted (K1 `created_by`).
6. **Where renders run:** scaffold §7 says renders run on MIOSA. Settled by D51's local-first rule: Macs are the default (§5.7).
7. **When the email goes:** research §2.5 says before P2. Settled by SPEC §5: P0.
8. **Where the web code lives:** Settled by CR43: the public `web/src/video/`, with the player and note list moved there.
9. **Settled by CR69:** V's sizes win: min 360×300, default 640×520 (420×900 for 9:16), max 4000×3000.
10. **Settled by CR70:** K9's `affects` lists each item with its effect.
11. **Settled by CR71:** guests get the signed storyboard and waveform URLs.
12. **Settled by CR72:** the public `video` package defines interfaces (`Versions`, `Notes`, `ReviseJobs`). Private Studio implements them and registers them at boot. `video/**` imports nothing from Studio, and P-23's private-import ratchet doesn't grow. Without Studio, the video window plays any media version with a `timeline.json`, and Apply answers `unavailable`.
