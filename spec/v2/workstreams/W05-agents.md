# W05 Agents

Version 1.0, written 2026-11-23. Part of FounderOS 2.1 (`spec/v2/SPEC.md`). Phase P5. Migrations 235–239. Decision D4; the avatars are one of the two FounderOS-code exceptions to run rule 5.

Builds on M05 Agents and Chat (`spec/modules/M05-agents-chat.md`). Everything M05 built stays; this file replaces M05 §11 Q5 ("Initials in `avatar`; image upload later").

---

## 1. Purpose

Agents stop being letters. Each agent gets a personified, animated character the owner chooses, and that character is the agent wherever it appears. The split 2.0 built between managing agents and talking to them stays as it is.

**Brody's intent, in his words** (`spec/NEXT-SPEC-NOTES.md` §5):
- "Agents is where agents are managed and viewed. Chats is where you talk to them, by starting a new chat. Keep that split."
- He withdrew his first idea of a chat in the middle of Agents with the agent list on the left.
- "Agents get fun, personified avatars, animated and moving, not a letter ('C'). The owner can choose each agent's avatar."

**What this workstream delivers:**
1. **An avatar set built as FounderOS code.** Twelve characters drawn as SVG from shared parts, coloured only with kit tokens, moved only with kit motion tokens.
2. **Life.** An idle animation, talking and working states driven by what the agent is really doing, and still poses under reduced motion.
3. **Choice and storage.** A picker, a stored choice per agent, and a stable default for agents nobody has chosen for.
4. **Everywhere.** The roster, the agent sheet, Chats, the dock, the Home team map and agent lists, Brain departments, and every other place an agent is named. Graph engines get a sprite atlas.
5. **The split kept.** `/agents` manages; `/chat` talks. Tests hold the line.

---

## 2. What W05 owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/avatars/**` | New folder: the catalog, the rig, the characters, states, motion CSS, the picker, `<AgentAvatar>`, the atlas builder |
| `web/src/modules/agents/**` | M05's screens: roster, sheet, chats, dock, thread view, dialogs. Avatar integration and the split tests |
| `desktop/backend-go/internal/founderos/agents/avatar*.go` | New files: store, service, routes, catalog check, default mapping |
| `desktop/backend-go/internal/founderos/agents/avatar_catalog.json` | Generated copy of the web catalog |
| `desktop/backend-go/internal/database/migrations/235_*.sql` to `239_*.sql` | 235 avatars; 236 to 239 held in reserve |
| `docs/founderos/openapi/agents.yaml` | Avatar paths and schemas |
| `scripts/fos/avatars/**` | Catalog sync and the avatar sheet render |
| `web/tests/e2e/agent-avatar*.spec.ts`, `avatars*.spec.ts`, `agents-chats-split.spec.ts`, `web/tests/e2e/mocks/agents.ts` | Tests and mock states |
| `research/v2/avatars/**` | The avatar sheet for Brody's approval |

**Must not touch:**
- The kit repo. The avatar frame is the kit's `avatar`; anything the frame lacks is a library request (§4).
- The graph engines (W06's WebGL engine, the 2.0 `web/src/graph/**`). W05 ships the atlas; the engine owner draws it.
- Other workstreams' screens: Home (W04), Brain (W06), Blueprint (W08), Studio (W09). Each swaps in `<AgentAvatar>` itself; W05's everywhere test checks the result.
- The installed kit files (`web/src/components/agent-chat.tsx`, `web/src/components/ui/subagent.tsx` and the rest). W05 passes `<AgentAvatar>` through their existing avatar or author props; where a component has no such prop, that is a library request (§4), not a local edit.
- M05's runtime, threads and tool registry Go code, apart from the new `avatar*.go` files and one join in the agent read path that adds the `avatar` field.

---

## 3. Design

### 3.1 The set

Twelve characters. Each is an original FounderOS drawing (no third-party art), built from shared rig parts: body, eyes, brows, mouth, one optional accessory, and a ground shadow.

| Key | Character | Silhouette |
|---|---|---|
| `pip` | Pip | a round bot with one antenna bead |
| `juno` | Juno | an owl-like face with large round eyes and tufts |
| `bolt` | Bolt | a square bot with a visor band |
| `fern` | Fern | a sprout with a two-leaf top |
| `moss` | Moss | a soft blob that squashes when it breathes |
| `nova` | Nova | a helmet with a curved glass visor |
| `kit` | Kit | a bot with pointed ears |
| `drift` | Drift | a small cloud with a trailing wisp |
| `orbit` | Orbit | a sphere with a tilted ring |
| `quill` | Quill | an ink drop with a feather |
| `ember` | Ember | a small flame with a rounded base |
| `tock` | Tock | a round body with a dial face |

- **Palettes.** One per kit categorical token (`--g-cat-*`). Each character pairs a body palette with the kit's ink and surface tokens for features. Both modes come from the tokens' own light and dark values.
- **Accessories** (optional): headset, glasses, cap, scarf, badge. Each character lists the ones that fit it.
- **Built-ins:** the Conductor defaults to `orbit`, and M02's Studio agent to `quill`. Both can be changed like any agent's.
- **Default for everyone else:** a stable hash of the agent id picks the character and palette. The same mapping runs in Go and TypeScript, checked against shared test vectors. An agent is never shown as initials.
- **Sizes.** The rig follows the kit `avatar` sizes: `xs` 24, `sm` 32, `md` 40, `lg` 48, `xl` 64, plus a 128 px picker preview (§4).
  - Below 32 px, accessories drop and the mouth doesn't animate; only blink and breathe remain.

### 3.2 States and motion

| State | When (from M05) | Motion | Still pose (reduced motion) |
|---|---|---|---|
| `idle` | derived status `idle` | Breathe on `--loop-breathe` (a 2 to 3% scale on the body); blink every 3 to 6 s, phase-offset by agent id so a roster doesn't blink in unison | eyes open, neutral |
| `talking` | the agent's thread is `streaming` | Mouth cycles 4 shapes at about 8 Hz; slight head bob | mouth open, speech glyph |
| `working` | derived status `running` with a tool row `running` | Eyes look down and aside; a small spark orbits on `--loop-orbit` | eyes down, spark glyph |
| `waiting` | a tool row is `pending approval` | One raised hand with a slow pulse | hand up |
| `asleep` | derived status `paused` | Eyes closed; slower breathe; a small "z" leaf rises and fades | eyes closed |
| `error` | derived status `error` | Worried brows, no loop | worried brows, alert glyph |
| `needs_setup` | derived status `needs_setup` | Dimmed body with a dotted outline, no loop | the same |
| `archived` | state `archived` | None; desaturated | the same |

- **Kit motion only.** Durations come from `--dur-*` and `--loop-*`, easing from `--ease`, `--ease-enter` and `--ease-spring`.
  - Animation moves `transform` and `opacity` only, and opacity only on leaves (glyphs, the "z", the spark), as `glass-motion.css` requires.
  - State changes cross over on `--dur-arrive` with `--ease-spring`.
- **CSS, not JavaScript.** Idle, blink and breathe are CSS keyframes, so an idle page causes no React renders.
  - React changes the `data-state` attribute only when the state changes. That is at stream start and end and at tool start and end, never per token.
- **Budget.**
  - Off-screen avatars pause (`animation-play-state: paused` through one shared `IntersectionObserver`), and so does a hidden tab.
  - At most 40 idle loops run at once on a page. Beyond that, idle avatars hold their pose, while talking, working and waiting still animate.
- **Reduced motion.** Under `prefers-reduced-motion: reduce`, or the app's own reduced-motion appearance setting:
  - no animation runs;
  - each state shows its still pose and glyph;
  - the accessible name carries the state ("Ada, working"). State is never carried by motion or colour alone.
- **Accessibility.**
  - `<AgentAvatar>` is `role="img"` with the agent's name and state.
  - Where the name is already printed beside it, the avatar is `aria-hidden`.
  - Feature contrast against the body is at least 3:1 in both modes.

### 3.3 `<AgentAvatar>` and the atlas

```tsx
<AgentAvatar
  agent={{ id, name, avatar }}        // avatar from AgentSummary; absent → default mapping
  size="md"                           // xs | sm | md | lg | xl | preview
  state="idle"                        // §3.2; or derive={{ status, streaming, toolRunning, pendingApproval }}
  showStatus                          // the kit's AvatarStatus dot, from the same state
/>
```

- **Structure.** It renders the kit `Avatar` frame (glass rim, circle) with the character SVG as its content and the kit `AvatarStatus` for the status dot. It sets `data-agent-avatar="<character>"` and `data-agent-id`.
- **Atlas for graph engines.** `buildAvatarAtlas(entries, {px: 48 | 64, frames: {idle: 4, talking: 4, working: 4}})` returns an `ImageBitmap` and a UV map per agent and state.
  - It rasterises the same SVG through `OffscreenCanvas` and is deterministic for a given catalog version and entry list.
  - Graphs draw the first frame for every agent. Only the hovered, selected or focused department's agents (64 at most) step through frames, driven by the engine's clock, not React.
  - Under reduced motion it's frame 0 only.

### 3.4 Choosing an avatar

- **Where.** Click the avatar in the agent sheet header, or use the Avatar field in the Add and Edit agent dialog. A `dialog` opens with:
  - a grid of the twelve characters, each previewing live in the current palette;
  - palette swatches;
  - accessories that fit the chosen character;
  - a 128 px preview that cycles idle, talking and working;
  - Reset to default, and Save.
- **Saving** is optimistic, with rollback and a `toast` on failure.
- **Who.** Manager and up, the same as editing an agent (M05 §5.1; §8 Q1). Members see the avatar with no edit affordance.
- **Phones.** At 390 px the picker is a bottom `drawer` with the same contents.

### 3.5 Agents and Chats stay apart (D4)

As 2.0 built them:
- **`/agents` manages.** Roster, Review, Tasks, Schedules, Activity, and the agent sheet. It holds no thread pane and no composer.
- **`/chat` talks.** The Conversations rail and the thread.
- **The dock** (`Cmd J`) and the agent sheet's Chat tab stay, because 2.0 built them that way.
- **Added:** a **Message** action on each roster card and in the sheet header. It opens `/chat` on that agent's direct thread, made if it doesn't exist yet. This is the "start a new chat" path Brody described. `/chat`'s New chat picker shows avatars.

### 3.6 Where avatars appear

| Place | Owner | How |
|---|---|---|
| Roster cards, Review, Activity, agent sheet (header, Works with, Run feed), Add and Edit dialogs | W05 | `<AgentAvatar>` |
| `/chat` rail, New chat picker, thread author on every assistant message, dock thread picker, approval cards ("requested by"), subagent parts | W05 | `<AgentAvatar>`, `talking` while streaming |
| Home: Agents, Agents live, Needs you rows, team map | W04 | `<AgentAvatar>`; the team map draws the atlas |
| Brain departments | W06 | atlas |
| Usage Spend tab and top spenders | W04 | `<AgentAvatar>` |
| Studio team and the Studio agent in Studio chat | W09 | `<AgentAvatar>` |
| Blueprint agent nodes | W08 | atlas, or a DOM overlay at the node |
| Notifications that name an agent | W02 (the shell's notifications) | `<AgentAvatar size="sm">` |

---

## 4. UI regions and kit items

| Region | Kit items |
|---|---|
| Avatar frame and status | `avatar` (`Avatar`, `AvatarStatus`), `tooltip` |
| Picker | `dialog`, `drawer` (390 px), `radio-group` (characters), `swatch` (palettes), `toggle-group` (accessories), `button`, `toast` |
| Roster card | `card`, `badge`, `tick-strip`, `button` (Message) |
| Sheet header | `avatar`, `badge`, `dropdown-menu`, `button` (Message) |
| Chats rail and thread | `item`, `message`, `message-scroller`, `confirmation` |

**Library requests** (logged in `BLOCKERS.md` until they land):
1. `avatar` `size="2xl"` (128 px) for the picker preview. Until it lands, the preview renders at `xl` (64 px).
2. An avatar slot (a `ReactNode` prop for the author's avatar) on `agent-chat`, `message` and `subagent`, if any of them lacks one. Until it lands, that surface keeps the kit's frame with no character and W05-12 stays blocked for it.

---

## 5. Data and migrations

**235 `235_fos_agent_avatars.sql`**

| Table | Columns and constraints |
|---|---|
| `fos_agent_avatars` | `workspace_id uuid not null` → workspaces cascade, `agent_id uuid pk` → `fos_agents` on delete cascade, `character text not null` check `^[a-z][a-z0-9-]{1,30}$`, `palette text not null` check `^cat-[0-9]{1,2}$`, `accessory text null` (same pattern), `catalog_version int not null`, `chosen_by text not null`, `chosen_at timestamptz not null default now()`; index `(workspace_id)` |

- RLS is enabled and forced through `fos_apply_tenancy('fos_agent_avatars')`, with a tenancy seed.
- A row exists only once someone chooses. No row means the default mapping.
- Character, palette and accessory are validated against the catalog in the service, not by a database list, so adding a character needs no migration.
- **Catalog sync.** `web/src/avatars/catalog.json` is the source. `scripts/fos/avatars/sync-catalog.mjs` writes the Go copy, and `TestAvatarCatalogInSync` fails on drift.
- **236 to 239:** reserved for W05 fixes.

---

## 6. Contract fragments

`docs/founderos/openapi/agents.yaml`:

```yaml
AgentAvatar: {character: string, palette: string, accessory: string|null, chosen: boolean, catalog_version: integer}
AgentSummary: {..., avatar: AgentAvatar}          # always present; chosen=false for the default
Agent:        {..., avatar: AgentAvatar}

/agents/avatars/catalog:                           # member, read
  get: {responses: {200: {version, characters: [{key, name, accessories: [string]}], palettes: [string]}}}
/agents/{id}/avatar:
  put:    {x-action-class: write, x-min-role: manager, body: {character, palette, accessory?},
           responses: {200: AgentAvatar, 400: unknown_character|unknown_palette|accessory_not_for_character, 404}}
  delete: {x-action-class: write, x-min-role: manager, responses: {200: AgentAvatar}}   # back to the default
```

- A change writes an activity row (`agents.avatar_changed`) and publishes on the `agents` topic, so every open screen updates.
- The graph `view=team` payload is unchanged. Clients join avatars by agent id from the agents query they already hold.

---

## 7. Items

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W05-01 | Catalog: 12 characters, palettes from `--g-cat-*`, accessories per character, a version; web and Go copies in sync | vitest `web/src/avatars/catalog.test.ts` (12 unique keys, every palette names a defined token in both modes); `go test ./internal/founderos/agents -run TestAvatarCatalogInSync` | P5 | |
| W05-02 | Rig and the 12 characters in SVG, tokens only: no hex, rgb or hsl literals, no images, no fonts | vitest `web/src/avatars/tokens.test.ts` (scans `web/src/avatars/**`); `render.test.tsx` (each character renders at every size; under 32 px no accessory and no mouth loop) | P5 | |
| W05-03 | States and their mapping from M05 derived status and thread stream state | vitest `web/src/avatars/state.test.ts` (the §3.2 table); `web/tests/e2e/avatars.spec.ts › talking while streaming then idle after run.done`, `› working while a tool runs`, `› waiting on approval` | P5 | |
| W05-04 | Motion from kit tokens only: transform and opacity, opacity on leaves only, CSS keyframes, no per-token renders | vitest `web/src/avatars/motion.test.ts` (every keyframe and transition in `avatars.css` uses `var(--dur-*\|--loop-*)` and `var(--ease*)` and animates only allowed properties); `thread-state.test.ts` (one `data-state` change per stream start and end) | P5 | |
| W05-05 | Reduced motion: no running animations, distinct still poses, state in the accessible name | `avatars.spec.ts › reduced motion runs no animations` (OS emulation and the app setting; `getAnimations()` inside `[data-agent-avatar]` is empty; each state has its own `data-pose`) | P5 | |
| W05-06 | Budget: off-screen and hidden-tab pause, at most 40 idle loops at once, no React renders while idle | `web/tests/e2e/avatars-perf.spec.ts` (perf project): a 60-agent roster holds 60 fps while scrolling, no long task over 50 ms, 0 React commits over 5 s idle | P5 | |
| W05-07 | Accessibility: names with state, `aria-hidden` beside printed names, 3:1 feature contrast in both modes | `avatars.spec.ts › accessible names`; axe on `/agents` and `/chat` with no violations; vitest `contrast.test.ts` (token pairs in light and dark) | P5 | |
| W05-08 | No flicker: avatar loops pass the W03 harness on `/agents`, `/chat` and the sheet | The W03 flicker harness on those routes in both modes, browser and packaged app | P5 | W03 harness treats transform-only loops inside `[data-agent-avatar]` as motion, not flicker |
| W05-09 | Migration 235 with RLS forced; tenancy | `go test ./internal/founderos/agents -run 'TestAvatarMigration\|TestAvatarRLS'`; the tenancy suite covers `fos_agent_avatars` | P5 | |
| W05-10 | Default mapping: stable, identical in Go and TypeScript, built-ins fixed, never initials | `-run 'TestDefaultAvatarStable\|TestBuiltinAvatars\|TestDefaultAvatarVectors'`; vitest `default.test.ts` on the same `avatars/vectors.json` | P5 | |
| W05-11 | Routes: catalog, put, delete; `avatar` on `AgentSummary` and `Agent`; role matrix; activity row and topic event | `-run 'TestAvatarRoutes\|TestAvatarRoleMatrix\|TestAvatarUnknownCharacter400\|TestAccessoryNotForCharacter400\|TestAgentSummaryHasAvatar\|TestAvatarChangePublishes'`; `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff | P5 | |
| W05-12 | `<AgentAvatar>` with the kit frame and status; letter fallback removed from every M05 surface | `web/tests/e2e/agent-avatars-everywhere.spec.ts › agents module` (roster, sheet, Works with, Run feed, Review, Activity, `/chat` rail and thread, New chat, dock, approval cards, subagent: every `[data-agent-id]` holds a `[data-agent-avatar]`, and no agent's `avatar-fallback` holds text) | P5 | Library avatar slot on `agent-chat`, `message`, `subagent` where missing |
| W05-13 | Picker: grid, palettes, accessories, live preview, reset, optimistic save; members can't edit; 390 px drawer | `web/tests/e2e/agent-avatar-picker.spec.ts › choose and persist after reload`, `› reset to default`, `› member sees no edit`, `› 390 drawer`, `› save failure rolls back` | P5 | Library `avatar` `2xl` (preview falls back to `xl`) |
| W05-14 | Atlas for graph engines: deterministic, frames per state, size limits, frame 0 under reduced motion | vitest `web/src/avatars/atlas.test.ts` (UV map, the same bitmap hash for the same input, 1,000 agents fit one 4096 px texture at 48 px with 4 frames) | P5 | |
| W05-15 | Avatars in other workstreams' screens: Home, Brain departments, Usage, Studio, Blueprint, notifications | `agent-avatars-everywhere.spec.ts › every route` (`/`, `/brain`, `/usage/spend`, `/studio/team`, `/blueprint`, the notification sheet; canvases are checked through their screen-reader tables, whose agent rows carry `data-agent-avatar`) | P5 | W02, W04, W06, W08, W09 swap in the component or the atlas |
| W05-16 | Graph perf holds with avatars on | W06's `brain-perf.spec.ts` at 230 and 1,000 nodes with avatars enabled, inside the master §3.5 budget | P5 | W06 perf gate |
| W05-17 | The split: `/agents` has no thread or composer; Message opens `/chat` on the agent's direct thread (made if absent); New chat lists agents with avatars; `/chat` has no agent editing beyond opening the sheet | `web/tests/e2e/agents-chats-split.spec.ts › no composer on /agents`, `› message from roster opens chat`, `› message makes the thread once`, `› new chat picker shows avatars` | P5 | |
| W05-18 | Avatar service usable by the demo generator (W12) inside a job scope | `go test ./internal/founderos/agents -run TestAvatarSetInJobScope` | P5 | |
| W05-19 | The avatar sheet for Brody: every character, every state, both modes | Artifacts `research/v2/avatars/sheet-dark.png` and `sheet-light.png` from `node scripts/fos/avatars/sheet.mjs` (headless, production build); a row in `research/v2/avatars/APPROVALS.md` (evidence, not a gate) | P5 | |

---

## 8. Risks

1. **Taste.** "Fun, personified" is a judgement call. The sheet (W05-19) goes to Brody before W05-15 starts, so a redraw doesn't ripple through four workstreams.
2. **Motion vs the flicker gate.** Loops in many places can trip the W03 harness or read as noise. Mitigations:
   - transform-only loops;
   - the 40-loop cap;
   - pausing off screen;
   - W03 agreeing to classify `[data-agent-avatar]` loops as intended motion (W05-08).
3. **Graph performance.** Animating hundreds of sprites could cost the Brain its 60 fps. Only up to 64 sprites animate, the rest hold frame 0, and W06's perf gate runs with avatars on (W05-16).
4. **Kit drift.** If the library changes the `avatar` frame's size scale, the rig's thresholds move with it. The rig reads sizes from the kit's `SIZE` map, not its own copy.
5. **Light mode.** Token pairs that work in dark may wash out in light. The contrast test runs both modes on every character and palette.

## 9. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | "The owner can choose each agent's avatar": the workspace owner only, or anyone who can edit agents? | Anyone who can edit agents (manager and up), matching M05's role matrix |
| Q2 | Upload a custom image as an avatar? | No in 2.1. Characters only, so every avatar animates and stays in the kit's look |
| Q3 | Do humans (people seated in departments) get characters too? | No. People keep the kit avatar with their photo or initials, so agents and people read differently |
| Q4 | Keep the agent sheet's Chat tab, given "Chats is where you talk to them"? | Keep it, as 2.0 built it; Message is added as the main path to `/chat` |
| Q5 | Should avatars animate in the Brain graph at all? | Only the hovered, selected or focused department's agents, at most 64; the rest hold a still frame |
