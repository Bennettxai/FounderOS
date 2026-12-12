# 06 SkillTree (skilltreeos.ai): design and motion teardown, and a tactical direction for the Brain

Research, 2026-12-10. Closes SCAFFOLD R-B1 and `05` Q1 (the right domain is `.ai`, not `.io`).

**Sources.** Everything here comes from public material on 2026-12-10:
- The landing page `https://skilltreeos.ai/`, rendered headless at 1440×900. Headless used the light theme; the product videos are dark.
- Its stylesheet `/assets/st-landing.css`.
- The five product videos the page plays: `map.mp4`, `brain.mp4`, `tour.mp4`, `sales.mp4` and `proposal.mp4`, each 12 s or less, 30 fps, read frame by frame.

The app at `app.skilltreeos.ai` needs sign-in and wasn't opened, so anything past those videos is unknown. SkillTree is made by Altari ("SkillTree by Altari").

Frames are in `06-skilltree/`:
- `01` to `03`: the three screens
- `04` and `05`: timestamped animation sheets
- `06`: the Brain transition
- `07`: the tour (node card and chat)
- `08`: the landing page's agents section

---

## 1. What their map is

There are three levels, and each one dives into the next:

| Level | What you see | Frame |
|---|---|---|
| **Radial (home)** | 8 departments in a ring around a "Company Brain" core ("5,887 documents mapped"). Each department has a coloured glyph node, a fan of white skill dots, a tracked uppercase name and a lowercase descriptor with middots ("targeting · outreach · sequencing"). A Radial / Line toggle sits bottom right. | `01` |
| **Department tree** | One department's skill tree grows up from its root at the bottom centre. Skills are grouped into named clusters ("LEAD SOURCING, 4 WORKFLOWS"). The department's name sits huge behind the tree as a ghost watermark, with faint concentric orbit rings. The neighbouring departments peek in at the left and right edges, dimmed, with chevrons and vertical labels (DEALS ‹ › FINANCE). An "All Departments" back pill sits top left. | `02` |
| **Company Brain** | Click the core and you get a force graph of documents: "1,500 most linked of 8,169 · Show All". It has source chips with counts (Uploads 5,887, Gmail 1,840, Fireflies 412), a folder tree split By Type or By Source, a search box, zoom controls and Update Map. | `03` |

Clicking a skill node pans the camera to it and slides a card in from the left. The card shows the breadcrumb (Marketing › Creation), the skill name and a one-line job. It also has the chips "Runs on your brain" and "You've run this", the team's history ("Run 63 times by your team · last run 4 days ago"), Edit Skill and a full-width **Start** button. Start opens a chat that's already scoped to that skill (`07`).

The conductor bar ("Ask anything, or type / for an agent or workflow") stays pinned at the bottom on every level.

## 2. The animations, timed

All timings are measured from the videos at 15 fps (about ±67 ms).

**A. Rotate to six o'clock** (`05`, tour.mp4 0.8 to 2.0 s). Click a department that isn't at the bottom and the whole wheel turns until that department is at six o'clock.
- Labels stay upright while the wheel turns.
- The turn takes about **1.0 s** with an ease-out and no overshoot. In the sample it turned about 135°.
- Sales starts at six o'clock, so clicking Sales skips this step.

**B. Drill in and grow** (`04`, map.mp4 2.0 to 3.3 s):

| t | What happens |
|---|---|
| 0 to 200 ms | The wheel holds. A small ring forms around the cursor as click feedback. |
| ~267 ms | The wheel is gone, a fade of about 70 ms to an empty dark field. For about 130 ms the screen is blank. |
| 400 ms | The root node pops in at the bottom centre. At the same moment the ghost watermark, the orbit rings and the dimmed neighbours at the edges fade in. |
| 467 to 600 ms | Spokes draw outward from the root, with small accent "fuse" dots along each one. |
| 667 to 800 ms | The first ring of skills fades in, dim grey and small, then brightens to ivory as its labels appear. |
| 800 to 1,267 ms | The outer rings appear **breadth-first, depth by depth, about 65 ms apart**. Each edge draws before its node. |

The whole dive takes about 1.3 s, so it reads as the tree being "grown", not loaded.

**C. Diving into the Brain** (`06`, brain.mp4 0 to 1.5 s). The camera zooms into the core while the wheel dissolves. The background becomes a soft coloured wash, and the force graph fades in already settled, without a physics wobble.

**D. Selecting a skill** (`07`). The camera pans and zooms to the node, and the card slides in from the left at the same time, in about 300 to 400 ms.

**E. The landing page's CSS.**
- **One easing curve for everything:** `--ease: cubic-bezier(.2,.7,.2,1)`. It's a fast ease-out with no bounce anywhere.
- **Durations:**
  - 150 to 200 ms for colour and border changes
  - 220 to 350 ms for transforms
  - 500 to 800 ms for scroll reveals
- **Small keyframes:** `tIn` (6 px rise and fade), `ping` (scale to 2.8 and fade, used for live dots), `caret` blink, `marquee` and `spin`.
- **Typography:** one family, Plus Jakarta Sans. The map labels in the videos use a wide-tracked serif-like small caps that the landing CSS doesn't define, so the app ships its own font. I couldn't identify it.

## 3. Verdict: what to take, what to drop

**Take: the structure.** It's the best part, and none of it is cute.
1. **Three levels connected by camera moves:** the department ring around the brain core, then a department's tree, then the document graph. This maps exactly onto Optimal Engine: departments, then skills and agents, then documents.
2. **Rotate to six o'clock before diving.** You always know where you came from.
3. **Breadth-first growth from the root,** with each edge drawn before its node. It's the most memorable motion on the site, and it costs nothing at runtime.
4. **The ghost watermark, orbit rings and neighbours peeking at the edges.** You can tell where you are without reading anything.
5. **A skill card with run history and one Start button,** handing off to a chat scoped to that skill.
6. **The honest cap:** "1,500 most linked of 8,169 · Show All". This is already house style: honest or absent.
7. **One easing curve and short durations.** That restraint is a big part of why it feels clean.

**Drop: the parts that make it cute or soft.**
1. **The pixel-art mascots** (Belfort, Cicero, Picasso and the rest: voxel space-invader critters, one per department, also on the chat screen; `08`). This is the "cute" you don't want.
2. **The rainbow nebula** under the wheel, and the pastel wash behind the Brain graph. They read as consumer and decorative, and they lower contrast.
3. **The blank cut** between the wheel and the tree (about 130 ms of empty screen). A continuous camera dive is cleaner and keeps you oriented.
4. **The hairball Brain.** 1,500 white dots with colliding labels is texture, not information.

## 4. Proposed direction: "Instrument"

**Aim:** tactical, professional, very clean and memorable. Keep SkillTree's structure, but draw it like a precision instrument instead of a game. This is the same language as FounderOS Blueprint (measurement marks, angle fans, registration crosses), so the Brain becomes part of the brand, not a one-off.

**Ground and colour**
- **Near-black ground, with ink at three opacities** (100 / 56 / 24%) and **one signal accent.**
- **Department colour appears only as a 2 px tick or glyph stroke,** never as a fill or glow.
- **No gradients and no haze.** Every value is a token in `globals.css`.

**The dial (the radial level)**
- **The ring becomes a bearing dial.**
  - The outer ring has a tick every 5° and a longer tick every 45°.
  - Departments are arc sectors with hairline separators, each with a mono bearing numeral and its count ("SALES · 042 skills · 1,204 docs").
- **Orbit rings are dashed, with tick marks.**
- **Registration crosses sit at the canvas corners.**
- **The core is a precise ring with a live document count,** not a sparkle cluster.

**Nodes: geometry, not faces**
- **Shape tells you the type,** all drawn with 1 px strokes:
  - circle = skill
  - diamond = agent
  - square = document
  - hexagon = connection or source
- **Fill tells you the state:**
  - hollow = idle
  - a sweeping arc = running, showing real progress where it's known
  - solid = done
  - notched = needs you
  - dashed = disabled
- **Numerals use the app's monospace face.** Labels are tracked uppercase for groups and sentence case for skills.

**Agents** (superseded on 2026-12-10: Brody kept the `^^` creatures, SPEC D44; the slit below is kept only as a record). An agent is a matte sphere with a single thin **sensor slit** in place of eyes.
- **The slit turns to face what the agent is working on,** so the "gaze" idea from `05` survives without being cute.
- **The Conductor is a larger sphere inside the core,** circled by a thin ring of tick marks.
- **This reuses `05`'s one-shader sphere plan as is.** Only the eye term changes.

**Signature motion: three moves, each used for one thing only**
1. **Lock-on, for selection.** Four corner brackets snap in around the node in 120 ms. A leader line then draws out to a label plate showing the node's name, its state and its last run.
   - Hover shows a fine crosshair reticle.
   - This replaces the glow halo.
2. **Sweep, for live indexing.** A radar arm turns on the dial only while Optimal Engine is actually ingesting. Nodes it passes get a short tick, and when ingestion stops, the arm stops.
3. **Grow, for drilling in.** SkillTree's breadth-first growth, at **40 ms per depth level** and with no blank frame:
   - the camera dives in about 600 ms
   - the dial turns to six o'clock in about 900 ms, ease-out, with no overshoot
   - edges draw as 1 px strokes before each node's shape appears

**Read and write pulses** are short dashes travelling along edges, not glowing blobs. They fire on real events only, as `05` already specifies.

**Easing and timing**
- **One curve for everything:** `cubic-bezier(.2,.7,.2,1)`, as SkillTree does, with no springs and no bounce.
- **UI changes take 120 to 180 ms,** camera moves 600 ms and the rotation 900 ms.
- **Calm mode** turns all of it into instant cuts.

**The Brain level, without the hairball**
- **Documents sit on the same dial:** each one's bearing is its department, and its distance from the centre is its age (newer is further out).
- **Clusters render as density bands** until you zoom in.
- **Keep the honest cap and Show All.**

**Why it's memorable:** you can recognise it from a thumbnail by the dial, the lock-on brackets and the sweep. All three are rare in AI products, which lean on soft glows and mascots.

## 5. What this changes in the 2.2 scaffold

- **SCAFFOLD §5 and `05` §3 to §4 ("colony around the brain", `^^` creatures, the 8 eye expressions) are replaced by §4 above,** if Brody confirms. The engine plan, the single-call sphere shader, the real-event pulses, the zoom levels, Calm and the performance budget all stay.
- **SCAFFOLD decision 6 changes** from "replace the 2.1 animal avatars with `^^` creatures" to "replace them with sensor-slit spheres and geometric node glyphs".
- **The look-dev sheet in phase 0** should show: the dial, all four node shapes in all five states, the lock-on, the sweep, and one frame from the middle of a dive.

## 6. Open questions

1. **Settled 2026-12-10: no.** Brody kept the `^^` creatures (SPEC D44). The original question was: does "not cute" also cover the agents? The default above replaces the `^^` eyes with a sensor slit. Brody asked for the `^^` eyes earlier the same day, so this needs a yes.
2. **Should the dial share FounderOS Blueprint's mark set** (the same tick spacing and registration crosses) or have its own? The default is to share it.
3. **Font:** use the app's existing monospace face for numerals, or license a dedicated one? The default is the existing face.
4. **Their app beyond the videos wasn't seen.** A free signup would show the Line view, Edit Tree and the real interaction timings. Doing it needs Brody's OK, because it creates an account.
