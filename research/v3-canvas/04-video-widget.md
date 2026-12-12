# 04 Video widget on the infinite canvas (2026-12-10)

**Question.** Can FounderOS 2.2 put a video widget on the infinite canvas that opens a video being worked on (made with Remotion, HyperFrames, Blender), shows a mini timeline under the player for quick cuts, opens a content window for revision notes, and expands to a full timeline of every layer and track, without breaking at scale?

**Short answer.** Yes for the player, the notes window and quick cuts, if the widget plays a **rendered proxy** (MP4, HLS for long videos) and every edit is an **intent op that a worker applies to the project's source and re-renders**. A full timeline is Easy to show when each project kit emits a `timeline.json` manifest, and Hard to make editable, because write-back has to be built per kit. Live multi-user co-editing of a timeline (CRDT style) is Not advisable. Running customers' own Remotion code on FounderOS's cloud needs Remotion's written approval first.

**Read first (local).** `spec/modules/M02-studio.md` (§3.11 Watch, §4 tables 187 and 188, §6.1 to 6.3), `spec/v2/workstreams/W09-studio.md` (§1 to 3), `AnimationSuite/docs/GUIDE.md`, `AnimationSuite/styles/blueprint-3d/projects/vsl-repo/build_world.py`, `run.sh` and `finish.py`, `styles/blueprint-3d/engine/vsl/Root.tsx`, `docs/procedures/blender-studio.md`, `research/v3-miosa/PRICING-LIMITS.md`. Web sources are listed in §9, all read 2026-12-10.

---

## 1. What the "composition" actually is in Brody's projects (this decides the design)

**A video is a pipeline, not one Remotion composition.** The VSL-REPO run (`run.sh`) goes:

`make_script.py` > `voice.py` > `assemble.py` > `timing.py` (Whisper words) > `build_world.py` > `remotion render VslWorld3 --props=world.json` > `finish.py` (dissolve to `logo.mp4`, voice, music, library SFX placed from world events, ASS captions from Whisper words, -14 LUFS) > `qa.py`.

**The Remotion part has no Sequences.** `engine/vsl/Root.tsx` registers one `<Composition id="VslWorld3">` whose component is `<World3View w={world} t={frame}/>` (a three.js scene). Its length comes from `calculateMetadata` reading `world.len`. Every object's lifetime is a field in the JSON, not a `<Sequence>`.

**The world JSON** (`{"world": {len, colourway, groups, labels, planes, packets, shots, fadeIn, fadeOut}}`) is a frame-indexed scene graph:

| Collection | Timing fields | What it is | VSL-REPO count |
|---|---|---|---|
| `groups` | `t0`, `until`, `draw`, `heat[[on, off]]`, `move[{f0, f1}]` | line-art boxes (agents, racks, laptops, people) | 219 |
| `planes` | `t0`, `until`, `fade`, `move`, plus `cursor[{t}]` and `lines[{t}]` inside `content` | screens, cards, pages, terminals | 25 |
| `labels` | `t0`, `until` | tags, titles, chapter cards | 36 |
| `packets` | `t0`, `dur` | travelling dots | 9 |
| `shots` | `f`, `dur`, `move` (CUT, TRACK, LEAN, SNAP, EST) | the camera | 34 |

`len` is 3,873 frames at 24 fps, and the file is 162 KB. The older VSL v4 world has 3,515 frames, 524 groups and 204 packets in 750 KB.

**Every frame number is derived from words.** `build_world.py` finds each beat with `find("browser")` and `sq("of", "its", "own")` over `timing.json` (455 words, each with `t0` and `t1`). Its header says: "Every beat is found by its words (sq / find), never by index, so a new read re-times the film by re-running this." The Blender studio works the same way: shots are "cued to word indices" in `specs/vNN.py`, and it renders `renders/NN/f_####.png`.

**What follows:**
1. **A frame edit on `world.json` is overwritten** by the next `build_world.py` run, and it desyncs the voice, SFX and captions. The source of truth is `script.json`, `timing.json` and the builder, not the JSON and not the MP4.
2. **The natural "cut" for generated films is a word cut.** Remove words 112 to 130 from the narration: splice `vo.wav` at word boundaries (the GUIDE forbids regenerating a take for one word), drop the words from `timing.json`, then re-run build, render and finish. Everything downstream re-times itself.
3. **The full timeline must show the assembled film,** not the Remotion composition. That means world shots and objects, voice sections, music, SFX, captions, and the appended `show`, `logo` and end segments. Only the kit that assembles the film knows all of that, so **the kit must emit the timeline** (§4.3).
4. **Footage edits (talking head, glassjaw) are different.** There, a cut is a classic EDL operation on source clip ranges. M02 already carries it as `payload.shots[≤40]{shot_id, clip_id, t_in_ms, t_out_ms, at_ms}`.

---

## 2. Remotion

### 2.1 `@remotion/player`: embedding, seeking, performance

- **API.** `<Player component|lazyComponent inputProps durationInFrames fps compositionWidth compositionHeight>`. The ref exposes `seekTo(frame)`, `getCurrentFrame()`, `play(e)`, `pause()` and `toggle(e)`. Events include `seeked`, `timeupdate` and `frameupdate`. `inFrame` and `outFrame` limit playback to a range, and `renderPoster` with `showPosterWhenPaused` draws a poster. There is a separate `<Thumbnail>` for a single frame. `acknowledgeRemotionLicense` silences the console notice (it does not license anything).
- **Seeking.** `seekTo()`: "If the video is playing, it will pause for a brief moment, then start playing again after the seek is completed." `<Video>` from `@remotion/media` decodes the exact frame with Mediabunny (WebCodecs) into a `<canvas>`. Remote media "must be CORS-enabled". A `maxSize`-style option caps decoded frame size for previews. Native buffer state (since 4.0.111) pauses playback while media loads.
- **Performance rules from the docs.**
  - Keep the `<Player>` from re-rendering on time updates: controls go in a sibling that holds a ref.
  - Memoize `inputProps`: "Not memoizing the `inputProps` can cause the whole tree to re-render too many times and create a bottleneck."
- **A trap for Brody's engine.** `delayRender()` "has no effect when you are in a preview environment (e.g. Studio or Player)". The osa3 engine (`world3.tsx`) loads its models and its mat texture behind `delayRender`. In a Player, those frames draw before the assets arrive (pop-in) unless the engine also calls `useBufferState()`. **Inferred** from the docs plus the code; not tested in a Player.
- **Where it runs.** The Player renders the composition inside the host page's React tree, on the main thread. A three.js composition adds one WebGL context per mounted Player. Chromium drops the oldest context past 16 active contexts per renderer process. The 2013 code review set 16, and in 2021 a Chromium graphics engineer said there were no plans to raise it. So more than about 16 live Blueprint Players on one canvas is a hard break, and a few heavy ones already compete with the canvas for the main thread.

### 2.2 Studio timeline internals, and whether a custom UI can drive them

- **How Studio builds its timeline.** It builds it at runtime. Every mounted `<Sequence>`, `<Series.Sequence>`, `<Video>`, `<Audio>` and `<Img>` registers a `TSequence` with an internal sequence manager. Fields (from `packages/core/src/CompositionManager.tsx`, `main` = 4.0.549): `from`, `duration`, `trimBefore`, `parent`, `displayName`, `showInTimeline`, `timelineOrder`, `type` (`sequence | audio | video | image`), `src`, `playbackRate`, `premountDisplay` and more.
- **No public API.** This lives in `Internals`, and its shape changes between patch releases (the file has grown into a "visual mode" with drag overrides). A custom UI that reads it would break on upgrades.
- **What the public surface gives a timeline UI:**
  - `name` on `<Sequence>` ("shown as the label of the sequence in the timeline of the Remotion Studio") and `showInTimeline`. Both are cosmetic.
  - Studio "interactivity": visual edits written back to source code, with undo. It is single-user, local, and needs a dev server.
  - **OpenTimelineIO** (`.otio`). Export since 4.0.544, but "using a skill": an agent produces it, and "some elements may need to be prerendered". Import since 4.0.542 (Studio, `npx remotion open-timeline import`, and experimental `@remotion/codemods`).
- **For Brody's projects none of this applies**, because there are no Sequences (§1). Their tracks are in the world JSON and the kit.

### 2.3 Remotion's own editor building blocks

| Product | What | Price | Fit |
|---|---|---|---|
| `<Timeline>` component | "A paid customizable timeline component that integrates seamlessly with Remotion Player": tracks, drag and drop, zoom, `CanvasComposition` | one-time purchase on the Remotion Store for free-licence users; larger companies also need the Company License (price not on the docs pages read) | a lane UI only |
| Editor Starter | a full editor template: `UndoableState {tracks, items, assets, fps, …}`; "Items in a track may not overlap"; state in `localStorage` by default; Lambda and client-side rendering | $600, or included in Enterprise ($500/month and up) | an NLE for clip-based editing; wrong model for word-cued 3D worlds |

Both assume the video **is** a tracks, items and assets JSON rendered by a generic composition. That fits footage edits and does not fit the world engine.

### 2.4 Rendering at scale

- **Lambda.** The recommended distributed renderer: it splits the frame range into chunks, runs them on many Lambdas, and concatenates the results.
  - Limits: 1,000 concurrent executions per region by default, 10 GB RAM, 10 GB disk, 15 minutes per function.
  - Docs cost examples: "10 minute Remote HD Video: $0.103 to $0.108", Hello World $0.001.
  - Requires AWS. FounderOS runs on MIOSA, so Lambda means a second cloud.
- **Own machines.** The docs describe the same blueprint for doing it yourself (`selectComposition`, equal `frameRange` chunks, the same options per chunk, `compositionStart`, `enforceAudioTrack`, then concat), and warn about its cost. Cloud Run and `renderMediaOnVercel` also exist.
- **Client side.** `@remotion/web-renderer` (`renderMediaOnWeb`, stable from 4.0.491) uses WebCodecs, needs Chrome 94+, Firefox 130+ or Safari 26+, supports only a subset of elements, and "always sends a telemetry event for every render".
- **GPU and three.js.**
  - "On a machine with no GPU, `swangle` is recommended. Rendering might be slow."
  - "Memory leaks are a known problem with `angle` … split up long renders into multiple parts."
  - MIOSA offers **no GPU** ("native GPU sandboxes planned for early 2027", `research/v3-miosa/PRICING-LIMITS.md`). So cloud renders of the three.js world are CPU `swangle` renders. Brody's MacBook and Mac mini (`--gl=angle`) stay the fast path.
- **MIOSA sizes** (same file):
  - Largest sandbox: 4 vCPU / 8 GiB on the two lower plans, 8 / 16 and 16 / 32 above.
  - Egress caps: 5 GB to 5 TB a month, $0.054/GB.
  - File upload: 500 MB per write.
  - Proxies must be served from platform object storage (X15), never streamed out of a sandbox.

### 2.5 The Remotion licence (quoted from remotion.dev, read 2026-12-10)

**Free licence.** From the pricing page:

> "For individuals and companies of up to 3 people. Create and automate, all features included, unlimited commercial use."

The FAQ adds non-profits and evaluation, and counts contractors: "their headcount aggregates with yours for the 4-person threshold."

**Company licence.** From the pricing page:

> "**Remotion for Automators**: $0.01 per render, charged in increments of 1000 renders ($10), with a minimum of $100 per month. For batch rendering and automated video products, such as video editors, prompt-to-video apps, and embedding the Remotion Player."
>
> "**Remotion for Creators**: $25 per month per seat. For low volume manual video creations … (including using AI agents and Remotion Studio)."
>
> "Enterprise License: Starting at $500 per month … and the Editor Starter."

**The Player and renders.** From the terms (Renders):

> "Displaying a Remotion composition using the Remotion Player does not constitute a render, and therefore no per-render fee applies. For Company License Users, embedding the Remotion Player on a website to display compositions (e.g., as product showcases, personalized previews, or other automated visual content) is considered automation and requires the Company License under the Remotion for Automators option at the Minimum Spend. Free License Users may embed the Remotion Player without purchasing Renders."

From the FAQ:

> "1 render is the successful generation of a video, audio file, GIF or image sequence. An image sequence counts as one render, regardless of the number of frames. Still renders don't count as renders (new as of November 2026)."

**What a SaaS may and may not do.** From the terms (Remotion Software used for a rendering service):

> "It is acceptable to allow third parties to render videos through a service if those third-party users modify parameters of hosted Remotion code (i.e., an abstraction layer on top of the Remotion Software is given)."
>
> "It is also acceptable for services to generate Remotion code through artificial intelligence and render it."
>
> "It is not acceptable for services to allow end-users to bring/upload their own Remotion code … Any such rendering service requires prior explicit and written approval from Remotion."
>
> "It is allowed to build a video editor that enables end-users to edit their video through a drag-and-drop user interface since end-users don't edit/upload Remotion code."
>
> "It is not allowed to offer a cloud rendering service that enables end-users to upload their own Remotion projects and render media out of them."

From the FAQ, on AI-generated code: "Your customers can be other companies and they don't need to have a Company License … it is **not allowed to let users bring or upload their own Remotion code** to your service for rendering."

**Telemetry.**

> "For client-side rendering, there is telemetry enabled by default which cannot be disabled."
>
> "we are making a change to our license and terms in Remotion 5.0 to make telemetry mandatory for 'Remotion for Automators' customers."

`main` is 4.0.549 today, so 5.0 has not shipped.

**What this means for FounderOS:**

| Case | Verdict |
|---|---|
| FounderOS (the company) embeds the Player in its product for customers | Company License, **Remotion for Automators, $100/month minimum**. This assumes the FounderOS entity has more than 3 people (inferred from the team named in Brody's skills; confirm the headcount). Player previews are free of per-render fees. Each re-render a quick cut triggers through the product is a $0.01 render. |
| Tenants change parameters (props, cut lists, word cuts) of Remotion code that FounderOS hosts (its styles and templates), and FounderOS renders | Allowed ("abstraction layer"). |
| FounderOS's agent generates Remotion code for a tenant and renders it, and the tenant may then edit it | Allowed. |
| A tenant connects their **own** Remotion repo (as Brody's AnimationSuite is to the world) and FounderOS renders it on FounderOS-operated MIOSA machines, or loads its bundle into a FounderOS Player | **Prohibited without Remotion's prior written approval.** This is the case the widget most wants for power users. |
| The same repo rendered on the tenant's own worker (their Mac) under their own licence | Probably the tenant's own use, but **not stated in the terms**. Ask Remotion. |
| Brody's own studio (more than 3 people with Bennett and team) already rendering automated pipelines | Needs its own Company License today, independent of FounderOS. Inferred; check. |

**Action before P2:** write to hi@remotion.dev describing the BYO-repo case and get the answer in writing. Until then, BYO Remotion projects reach the widget **only as rendered MP4s produced on the tenant's own worker**, which needs no Player and no FounderOS-side Remotion.

---

## 3. HyperFrames (HeyGen) and Blender

### 3.1 HyperFrames

**What it is.** In the README's words: "a free, open-source framework (Apache 2.0) for turning HTML, CSS, JavaScript, media and seekable animations into deterministic MP4 videos … No React required." Repo `heygen-com/hyperframes`: about 98.4k stars, `@hyperframes/player` 0.10.33 published 2026-12-10, npm history from 2026-04-10.

**Packages:**

| Package | What |
|---|---|
| `hyperframes` | the CLI |
| `@hyperframes/core` | parsers, linter, runtime, frame adapters for GSAP, Lottie, Three.js, Anime.js and WAAPI |
| `@hyperframes/engine` | Puppeteer and FFmpeg capture |
| `@hyperframes/producer` | the full render pipeline (capture, encode, audio mix) |
| `@hyperframes/studio` | the browser editor UI |
| `@hyperframes/player` | the player web component |
| `@hyperframes/aws-lambda` | distributed rendering on Lambda |

Cloud render runs through `hyperframes cloud render`, a HeyGen service with credits. The hosted Studio has a free plan; Pro is $25 a month.

**Licence.** Apache 2.0, "no per-render fees or commercial-use thresholds". Obligations: keep the licence and NOTICE files, mark modified files. No trademark grant. HeyGen's hosted Studio, cloud render and models are separate services with their own terms.

**Timeline model: the best fit of the three for a timeline UI.** Timing is declarative HTML:
- `data-start`, `data-duration` and `data-track-index` on `class="clip"` elements.
- `data-start` may be relative: `"intro + 0.5"`, meaning start when clip `intro` ends.
- Nested compositions use `data-composition-src`, with `data-playback-start` and variables.
- Animation is a paused GSAP timeline registered on `window.__timelines`.
- "Tracks are not layers": `data-track-index` is "Which browser editor lane displays it (optional; the render ignores it)". Paint order is CSS `z-index`.

A custom timeline reads lanes by parsing the HTML: no runtime hooks, no licence question. Moving or trimming a clip is an attribute edit.

The catch (inferred, not tested): GSAP tweens on the root timeline are positioned in JS. Moving a root-level clip's `data-start` without moving its tweens desyncs them. Clips built as nested compositions carry their own timeline and move cleanly.

**Player.** `<hyperframes-player src=… controls>`:
- Loads the composition "in a sandboxed iframe".
- `seek(t)`, `currentTime`, `range-start` / `range-end`, `poster`.
- Also plays MP4s (`type="video/mp4"`) with the same API.
- `low-power-idle`: "While paused, check in once a second, not every 80 ms (many-player pages)".
- `sandbox-origin="opaque"` removes `allow-same-origin` for untrusted content. Opaque mode blocks `__timelines` access, so a trusted editor uses the default (same-origin) mode on a separate site.

This is the most canvas-friendly live player of the three.

### 3.2 Blender (preview and scrub only)

**What Brody's studio does today.** Blender 4.4.1 on the mini, Cycles at 72 samples. Jobs from `blender/queue/` are shared between the MacBook and the mini. Output is complete PNG frames in `renders/NN/f_####.png`. `preview.sh NN` renders one still per shot (20 samples, 40% scale) and a contact sheet. `glados.py` "pushes live render progress, and registers each finished cut as a version for review".

**Widget design.**
1. **Progressive filmstrip.** While a job runs, the worker uploads every Nth finished frame as a JPEG thumbnail. The widget shows a strip that fills left to right, with holes for frames not yet rendered. M02 `fos_studio_runs.segments` and `fos_studio_versions.segments` (≤ 400 `{poster_key, frames}`) already carry this.
2. **Draft animatic.** Per-shot stills from `preview.sh`, held for each shot's duration and muxed with the voice, give a scrubbable draft before the full render.
3. **Proxy.** Once frames are complete, ffmpeg encodes a 540p H.264 proxy (keyframe every second) plus the master. The widget plays the proxy.
4. **Quick cuts.** A cut maps to the spec's word-cued shots, as with the Blueprint world. Only shots whose content or timing changed need re-rendering. Cache frames by a hash of shot inputs, then re-concat.

**Cloud rendering.** Not on MIOSA for now: no GPU until early 2027. EEVEE needs a graphics context (OpenGL, or EGL headless). Cycles on CPU is possible but slow. Keep Blender rendering on Mac workers.

**Flamenco** (Blender's own render farm: manager, workers, frame-chunk tasks) is **GPLv3+**. Running it as a separate service is fine. Linking it into FounderOS code would pull GPL obligations, so treat it as a sidecar if it is used at all.

---

## 4. Architecture

### 4.1 Preview: rendered proxy by default, live player only for the focused widget

| | Proxy MP4 / HLS | Live Remotion Player | Live HyperFrames player |
|---|---|---|---|
| Fidelity | exact final (or 540p of it) | depends on client GPU and fonts; three.js worlds can pop in (`delayRender` no-op) | close, same engine as render |
| Cost per widget on canvas | one `<video>` or a poster image; decoders are shared hardware | main-thread React tree, plus one WebGL context for three.js | one iframe |
| Scale ceiling | many posters, a few playing at once | about 16 WebGL contexts per renderer process | iframe count and memory |
| Shows uncommitted edits | only as skip ranges (cuts) | yes, if the edit is just props | yes, for attribute edits |
| Licence | none | Automators for FounderOS-hosted code; BYO code needs approval | none |
| Works for Blender, ffmpeg-assembled films, footage | yes | no (it is only the world layer, not the assembled film) | no |

**Decision.** The widget is a proxy player everywhere. A live player is an optional "Live" toggle for the one focused widget, only for FounderOS-hosted templates or HyperFrames projects. It runs in an iframe on a separate site (a user-content domain), for isolation and so a crash cannot take the canvas with it. Whether Chrome gives a same-site iframe its own process depends on site isolation, so use a different registrable domain. Inferred; verify.

**Media ladder per version.** This is a worker job after every render, and it extends M02 `fos_studio_versions`:

| Field | Status in M02 |
|---|---|
| `video_key` (master) | exists |
| `preview_key` (muted, ≤ 360 px, hover) | exists |
| `poster_key` | exists |
| `segments` (≤ 400 filmstrip posters) | exists |
| `proxy_key` (540p H.264, 1 s GOP, AAC) | new |
| `hls_key` (for durations over about 10 min) | new |
| `storyboard_key` (sprite sheet + WebVTT, 1 tile per 1 to 2 s, for hover-scrub on the mini timeline) | new |
| `waveform_key` (peaks JSON) | new |
| `timeline_key` (§4.3) | new |

All of it is served from platform storage, never from a sandbox (egress caps, §2.4).

### 4.2 Quick cuts map back as intent ops, not frame edits

**The mini timeline under the player shows:**
- the storyboard strip
- the waveform
- note dots (exists in M02 §3.11)
- for generated films, the transcript words

**A quick cut is a row in a cut list**, the edit decision list:

```
fos_studio_edit_ops: id, edit_id, version, kind ('cut'|'trim'|'move'|'retime'|'swap_clip'),
  range {from_ms, to_ms} in output time of `version`, anchor {type:'words', i0, i1} | {type:'shot', shot_id} | {type:'item', item_id},
  args jsonb, status ('open'|'sent'|'applied'|'cant_do'), job_id, author_kind, author_user_id, timestamps
```

It reuses the note lifecycle exactly (M02 §6.3: open > sent > fixed or cant_do). An op is a machine-applicable note.

**Instant preview with no render.** The proxy plays with the cut ranges skipped: seek over them on `timeupdate`. For HyperFrames and Player-backed templates, apply the op to props or attributes live. This is how Frame.io-style review tools fake a cut. It is exact for removals, and approximate at the joins (no re-timed SFX or captions). The widget labels it "Preview of cut, not rendered".

**Apply** is M02's "Request revision" with `payload.ops[]` added next to `note_ids[]` and `shots[]`: one `revise` job, joined if one is already queued. The worker resolves each op through the project's **adapter**:

| Project kind | How an op lands |
|---|---|
| Footage edit (glassjaw, talking head) | the op maps to EDL changes on `shots[]` (`clip_id`, `t_in_ms`, `t_out_ms`), then re-render |
| Blueprint 3D, What Would Happen (word-cued worlds) | cut = splice `vo.wav` at word boundaries and drop the words from `timing.json`, then `build_world` > render > `finish`; everything re-times from words |
| Blender studio | cut, trim or move on word-cued shots in `specs/vNN.py`; re-render only the shots whose inputs changed (frame cache by input hash), then re-concat |
| HyperFrames | edit `data-start` and `data-duration` (relative starts reflow), lint, render |
| Unknown project | the op becomes a plain text note with a timecode; the agent or editor applies it by hand |

An op that lands in the middle of a word, or splits a camera move, snaps to the nearest word or shot boundary. The widget shows the snapped range before Apply.

### 4.3 Full timeline: read a manifest the kit writes, never introspect code

Each kit writes `timeline.json` next to its output on every build. The shape is OTIO-aligned: OpenTimelineIO (Academy Software Foundation) is what Remotion now imports and exports and what Resolve and Premiere read. FounderOS extends it with metadata.

```
{ fps, duration_frames, words:[{w,t0,t1}],
  tracks:[{ id, kind:'camera'|'object'|'screen'|'label'|'voice'|'music'|'sfx'|'caption'|'segment'|'clip',
            name, items:[{ id, start, end, label,
                           source:{file:'world.json', pointer:'/world/planes/12'} | {file:'specs/v41.py', line:88},
                           anchor:{type:'words', i0, i1} | {type:'frame'},
                           edit:{trim:bool, move:bool, delete:bool} }] }] }
```

**For the Blueprint world,** an adapter (about 100 lines, in the kit) maps:

| World field | Lane |
|---|---|
| `shots` | camera lane |
| `groups`, `planes`, `labels`, `packets` | object lanes, grouped by id prefix: `s1-`, `s2-`, … = station or chapter |
| `sections.json` | voice sections |
| `finish.py` events | music, SFX and captions lanes |
| world, `show`, `logo` | the appended segments |

The anchors come from the `find()` and `sq()` calls. To get them, the builder records which words each `t0` came from. That means a small change to `build_world.py` helpers so `fr()` returns the word index too.

**Lane counts.** 300 to 800 items is fine for a DOM lane view if it is virtualised by time window. The VSL v4 world (524 groups, 204 packets) is the stress case. Collapse each chapter into one row by default.

**Other sources:**
- **Generic Remotion projects using Sequences:** no public tree (§2.2). Either the project adopts a data-driven pattern (tracks in props, like Editor Starter), or the user opens the project's own **Remotion Studio** in its sandbox (an "Open in Studio" button on the widget, using a MIOSA preview URL). Studio has the full Sequence timeline and writes visual edits back to code. It is single-user and needs the licence answer from §2.5 for tenant code.
- **HyperFrames:** parse the HTML.
- **Footage:** the EDL.

**Manual control from the full timeline** (trim, move, delete, retime) writes the same `edit_ops` with `anchor.type = 'item'`, resolved by the kit adapter. Each kit has to say which item fields are safe to edit. A label's `t0` and `until` are safe. A camera shot's `f` is safe within its chapter. Anything derived from another item is not. That per-kit write-back is the real cost of the full timeline.

### 4.4 Rendering on cloud machines

- **Worker kinds.** Unchanged from M02 §6.1. Edit jobs stay one at a time per worker. A re-render after quick cuts is a `revise` job.
- **Where.**
  - Three.js worlds and Blender go to Mac workers first (`angle`, GPU).
  - MIOSA sandboxes take footage edits, ffmpeg finishing, HyperFrames, and CPU Remotion renders, which are slow for three.js (`swangle`).
  - The media ladder (§4.1) runs on any worker.
- **Long videos.** Chunked distributed rendering across N sandboxes follows Remotion's documented blueprint: equal frame ranges, the same options per chunk, concat. Use it only past about 10 minutes of output. Lambda is the off-the-shelf option, but it means AWS.
- **Partial re-render.** Re-render only the chunks an op touches. For word-cued worlds a cut shifts everything after it, so in practice the tail re-renders. Footage and Blender shot-level edits benefit most.

### 4.5 Collaboration: presence and serial edits, not CRDT

| Capability | Model |
|---|---|
| Presence | who has the widget open, each person's playhead, a hover cursor on the timeline. Ephemeral, over a presence channel (M02's SSE streams plus a small POST, or the canvas's own presence transport) |
| Playheads | each person has their own. "Follow <name>" mirrors someone's playhead (Figma's spotlight idea). No shared transport by default: two people scrubbing one shared playhead is unusable |
| Notes and ops | append-only rows with `at_ms` or a range. Concurrent adds never conflict. Existing M02 rules (edit and delete only while `open`, 10-minute Undo) stay |
| Timeline edits | intent ops against a revision of `timeline.json`. Server-authoritative with an optimistic check: each op carries `base_version` and `revision`; ops on non-overlapping anchors rebase; overlapping ops answer 409 and refresh. An optional soft lease ("Brody is editing the timeline") is shown, not enforced, for manager-level users |
| Apply | serial by construction: one `revise` job per edit, joined while queued (M02 §6.3) |

**Why not CRDT.**
1. The source of truth is files on a worker (`timing.json`, specs, builders), not a shared doc.
2. Merging concurrent word-cuts or retimes gives results that are structurally valid but semantically wrong. Example: two cuts that each re-time the tail.
3. Every apply costs a render, so throughput is bounded by the queue, not by typing speed.

Figma, the reference multiplayer canvas, also skips true CRDTs: "Figma isn't using true CRDTs though … our server is the central authority … similar to a last-writer-wins register".

### 4.6 Performance limits: what breaks at scale

| Limit | Number | Mitigation |
|---|---|---|
| WebGL contexts per renderer process (Chromium) | 16 (2013 code review; still the default per a Chromium engineer, 2021); the oldest context is lost past it | never mount more than 1 live three.js Player; everything else is a proxy or poster |
| Media elements per frame (Chromium intervention) | a cap exists; a forum report says it rose from 45 to 1000 around Chrome 92 (unverified) | virtualise: a widget off-screen or zoomed below about 200 px shows its poster and unmounts its `<video>` |
| Concurrent hardware video decodes | device-dependent, not documented (inferred limit) | play at most about 4 widgets at once; only the hovered or focused one plays with sound |
| Main-thread cost of a live Player | one React tree per Player, re-rendered per frame | iframe on a separate site; memoize `inputProps`; controls as siblings (Remotion's own rules) |
| Long timelines | M02 allows up to 86,400 s; `segments` ≤ 400 | HLS past about 10 min; storyboard sprites at 1 tile per 2 s with zoom-dependent density; lanes virtualised by time window |
| World JSON payload | 162 to 750 KB per film | fine to load on expand; never ship in canvas snapshot state |
| Egress | MIOSA 5 GB to 5 TB a month at $0.054/GB | proxies from object storage or CDN, never from sandboxes |
| GPU renders in cloud | none on MIOSA until early 2027 | three.js and Blender on Mac workers; CPU `swangle` fallback is slow |
| Remotion render billing | $0.01 per render, $100/month minimum | each Apply is one render; previews are free. 100 tenants × 20 applies = 2,000 renders = $20, so the minimum dominates |
| Canvas sync payload | widget state must be tiny | the canvas stores only `{edit_id, version, t_ms, expanded}`. Notes, ops and the timeline live in Studio tables, not in the canvas document |

---

## 5. Feasibility verdicts

| Capability | Verdict | Why |
|---|---|---|
| Player widget (open any version, scrub, poster, versions) | **Easy** | M02 Watch already has the player, versions, note dots and `preview_key`; the widget is Watch in a card plus a proxy ladder |
| Notes window (content window for revision notes) | **Easy** | M02 notes exist (`at_ms`, statuses, Request revision); open the same list as a side panel |
| Mini timeline: preview cuts | **Easy** | skip ranges on the proxy, with storyboard and waveform under it |
| Mini timeline: apply cuts | **Easy** for footage and HyperFrames; **Hard** for word-cued worlds and Blender until each kit has an op adapter (word splice plus re-time) | a cut must land in the source, not the MP4 |
| Full timeline, read-only (every layer and track) | **Easy** for kits that emit `timeline.json` (half a day per kit), HyperFrames and footage | the manifest is data the kit already has |
| Full timeline, read-only, for arbitrary Remotion code | **Not advisable** in our own UI (internal APIs); offer "Open in Studio" instead | `TSequence` registry is `Internals`; OTIO export is agent-driven |
| Full timeline, manual editing | **Hard** | per-kit write-back rules; derived items; re-render on every apply |
| Live Remotion Player in the widget | **Hard** for FounderOS-hosted templates (Automators licence, iframe isolation, `useBufferState` work in the engine); **Not advisable** for tenants' own Remotion code until Remotion approves in writing | §2.1, §2.5 |
| Multiplayer: presence, follow-playhead, concurrent notes | **Easy** | append-only rows plus ephemeral presence |
| Multiplayer: two people editing the timeline | **Hard but fine** with server-authoritative ops and 409 on overlap; **Not advisable** as CRDT real-time co-editing | §4.5 |
| Blender preview and scrub | **Easy** | progressive frames, per-shot animatic, then a proxy |
| Cloud rendering at scale on MIOSA | **Easy** for ffmpeg, footage and HyperFrames; **Hard** for three.js and Blender until GPUs arrive | CPU only |

---

## 6. Phased plan

| Phase | Scope | Exit |
|---|---|---|
| **P0 Decide** (1 week) | Ask Remotion about BYO repos and Player use; fix the FounderOS headcount and licence tier; freeze the `timeline.json` schema (OTIO-aligned) and the `edit_ops` table | written answer from Remotion; schema in the spec |
| **P1 Widget** | canvas card = proxy player + versions + notes panel + note dots; media ladder job (proxy, HLS, storyboard, waveform); virtualisation rules (§4.6); presence and follow | 50 widgets on one canvas, 4 playing, no dropped frames on an M-series Mac |
| **P2 Quick cuts** | mini timeline (storyboard, waveform, words); `edit_ops` with skip-range preview; Apply = `revise` with `ops[]`; adapters for footage (EDL) and the Blueprint and WWH kits (word splice and re-time) | a word cut on VSL-REPO re-renders and plays back with voice, SFX and captions in sync |
| **P3 Full timeline (read)** | kits emit `timeline.json`; expand view with virtualised lanes, chapter grouping, click-to-seek, notes pinned to items; HyperFrames HTML parser; Blender per-shot lanes and progressive filmstrip | VSL v4 (about 800 items) opens in under 1 s |
| **P4 Manual control** | per-kit editable fields; trim, move and delete ops with revision checks and 409s; optional "Live" toggle for FounderOS-hosted templates and HyperFrames in an isolated iframe; "Open in Studio" for Remotion projects (licence permitting) | two users editing one film: no lost op, one render per Apply |
| **P5 Scale rendering** | chunked renders across MIOSA sandboxes for long footage edits; shot-level frame cache for Blender; revisit GPU when MIOSA ships it (early 2027) | 30-minute edit re-renders inside the queue SLA |

**Not built:** a general-purpose NLE. Editor Starter's tracks and items model is the wrong shape for word-cued 3D films. Buying it ($600) only makes sense if FounderOS decides to edit raw footage like Premiere, which is out of scope.

---

## 7. Changes this implies in existing specs

- **M02 `fos_studio_versions`:** add `proxy_key`, `hls_key`, `storyboard_key`, `waveform_key`, `timeline_key`.
- **M02:** a new table, `fos_studio_edit_ops`, and `payload.ops[]` on `revise` jobs. Workers see only the ops their job carries, same rule as notes.
- **M02 §6.3:** note rules extend to ops (machine-applicable notes).
- **AnimationSuite kits:**
  - `fr()` and `fe()` in `build_world.py` record word anchors.
  - Every kit writes `timeline.json`.
  - `assemble.py` gains a word-splice entry point.
  - The Blender dispatcher caches frames by shot input hash.
- **Canvas document:** widget state is a reference only (§4.6).

## 8. Open questions

1. FounderOS entity headcount and current Remotion licence: not recorded.
2. What canvas engine 2.2 uses (tldraw-style DOM culling or a custom one): not recorded in this repo yet (`research/v3-canvas/` was empty when this was written). §4.6 assumes off-screen widgets can unmount their media.
3. Whether Brody wants "Open in Studio" for his own repos, which gives him Remotion's full timeline today at near-zero build cost.

## 9. Sources (all read 2026-12-10)

- Remotion pricing: https://www.remotion.dev/docs/license/pricing.md
- Remotion licence FAQ: https://www.remotion.dev/docs/license/faq.md
- Remotion terms (Renders, RenderingService, Company License): https://www.remotion.dev/docs/terms.md
- Player API: https://www.remotion.dev/docs/player/player.md; best practices: https://www.remotion.dev/docs/player/best-practices.md; buffer state: https://www.remotion.dev/docs/player/buffer-state.md
- `delayRender` (no-op in Player): https://www.remotion.dev/docs/delay-render.md
- `<Video>` (Mediabunny, CORS): https://www.remotion.dev/docs/media/video.md
- `<Sequence>` (`name`, `showInTimeline`): https://www.remotion.dev/docs/sequence.md
- Sequence registry source: https://github.com/remotion-dev/remotion/blob/main/packages/core/src/CompositionManager.tsx (`TSequence`), `SequenceManager.tsx`
- Studio code edits and interactivity: https://www.remotion.dev/docs/studio/code-edits, https://www.remotion.dev/docs/studio/interactivity
- OpenTimelineIO export and import: https://www.remotion.dev/docs/opentimeline/export.md, https://www.remotion.dev/docs/opentimeline/import.md
- Timeline component: https://www.remotion.dev/docs/timeline.md; Editor Starter: https://www.remotion.dev/docs/editor-starter.md, /buy.md, /tracks-items-assets.md, /state-management.md, /persistance.md
- Lambda limits and cost: https://www.remotion.dev/docs/lambda/limits.md, https://www.remotion.dev/docs/lambda/cost-example.md; distributed rendering: https://www.remotion.dev/docs/distributed-rendering.md
- Client-side rendering: https://www.remotion.dev/docs/client-side-rendering.md, https://www.remotion.dev/docs/web-renderer.md
- GL backends: https://www.remotion.dev/docs/gl-options.md
- HyperFrames: https://github.com/heygen-com/hyperframes (README, LICENSE), player: https://github.com/heygen-com/hyperframes/blob/main/packages/player/README.md, data attributes: https://github.com/heygen-com/hyperframes/blob/main/docs/concepts/data-attributes.mdx, compositions: https://github.com/heygen-com/hyperframes/blob/main/docs/concepts/compositions.mdx, npm `@hyperframes/player`
- Flamenco (GPLv3+): https://projects.blender.org/studio/flamenco
- EEVEE headless needs OpenGL or EGL (forum and bug reports; no official 4.x statement found): https://devtalk.blender.org/t/blender-2-8-unable-to-open-a-display-by-the-rendering-on-the-background-eevee/1436, https://projects.blender.org/blender/blender/issues/54638
- WebGL context cap: https://codereview.chromium.org/14217005/, https://groups.google.com/a/chromium.org/g/graphics-dev/c/fmNedEEAYpA
- WebMediaPlayer cap: https://groups.google.com/a/chromium.org/g/feature-media-reviews/c/ej_x3Ovqltw, https://forum.obsidian.md/t/blocked-attempt-to-create-a-webmediaplayer-as-there-are-too-many-webmediaplayers-already-in-existence/41631
- tldraw culling: https://tldraw.dev/sdk-features/culling
- Figma multiplayer: https://www.figma.com/blog/how-figmas-multiplayer-technology-works/ (Evan Wallace, 2019-10-16)
- MIOSA limits: `research/v3-miosa/PRICING-LIMITS.md` (read 2026-12-10)
