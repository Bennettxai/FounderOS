# FounderOS 2.2: portable contracts

Version 1.2, written 2026-12-10 and revised 2026-12-11. It's part of `spec/v3/SPEC.md` (§3.2, D42).

**Version 1.2** folds the contract proposals accepted in the coordinator pass into their sections, plus the review fixes of 2026-12-11 (marked CR60 to CR66). Each change carries its proposal id in brackets, for example (CP-C-1), so the workstream spec that asked for it can be traced. Proposals that were rejected have their reasons in SPEC §12.

**Why this file exists.** 2.2 is the open-source platform. Muhammad's platform, whose stack is unknown, is the hosted product that will be built on it (D40). This file defines every shape another server or client must speak to be compatible, independent of Go, React or Postgres.

**Rules:**
- **The machine copy wins.** Each section has a JSON Schema (2020-12) in `contracts/`. If this prose and a schema disagree, the schema is the contract, and the coordinator fixes the prose.
- **Four rules plain JSON Schema can't express** use custom keywords, defined in `contracts/common.json`: `x-fos-maxBytes` (the 8 KB props and 16 KB frame caps), `x-fos-lte` and `x-fos-lt` (end at or after start, from before to), and `x-fos-maxTotal` (at most 5,000 timeline items in all). Every validator, Go's included, implements them.
- **Ids:** UUID v7 applies to ids of things these contracts define. A reference to an existing row (workspace, agent, thread, run, machine, edit) accepts any UUID. User ids are text up to 255 characters, as upstream stores them.
- **Changes go through the coordinator** (SPEC run rule 3). A workstream that needs a change writes it as a proposal in its own spec, under "Contract proposals".
- **Versioning:**
  - Each section carries `v`.
  - An additive change bumps the minor version: a new optional field, a new event type, or a new enum value that clients must tolerate.
  - Anything else is a new major version, and servers must serve both versions for one release.
- **Unknown fields are ignored** by readers, and unknown event and message types are dropped by clients. The exception is the server's guest projection, which denies unknown types (K5.6).
- **Encoding:**
  - JSON, UTF-8.
  - Ids are UUID v7 strings unless stated otherwise.
  - Times are RFC 3339 UTC strings in HTTP bodies, and integer milliseconds since the epoch on sockets.
  - Coordinates are finite doubles in world units, clamped to ±1,000,000.
- **Errors (HTTP):** the body is `{error: {code, message, reason?}}` (CP-M-9).
  - `code` is one of `not_found`, `forbidden`, `unauthenticated`, `conflict`, `invalid`, `rate_limited`, `gone` or `unavailable`.
  - `reason` is an optional, machine-readable detail within a code: for example `share_reach`, `spend_cap` or `space_full`.
  - A resource outside the caller's scope answers `not_found`, never `forbidden`, so its existence never leaks.

---

## K0. Conformance suite

- **What it is:** `contracts/conformance/`, a standalone TypeScript package (Node 22+, with no dependency on `web/` or Go). It runs as `npx fos-conformance --base <url> --member <token> --profile <file>`.
- **The profile** names the K sections a server claims. FounderOS claims all of them. Another server may claim a subset, and the report says which ones it claimed.
- **The checks:**
  - schema validation of every response and socket frame
  - the behavioural checks listed under "Conformance:" in each section
  - the security checks marked **[sec]**, which must pass for any server that claims K5
- **The report** is written as `conformance-report.json`. The SPEC §7 gate runs the suite against a freshly started local FounderOS from P1 on.

---

## K1. Canvas model (`v: 1`)

Schemas: `contracts/canvas/space.json`, `window.json`, `group.json`, `layout.json` and `viewport.json`.

**Space**
```
{ id, workspace_id, name ≤ 120, seq: int64,        // last committed op
  settings: { grid: 8..64, snap: bool, background: "dots"|"plain"|"grid" },
  limits: { max_windows: 250 },                    // (CP-C-2)
  default: bool,                                   // the member's default "Work" space (CP-C-2, C Q-C-2)
  created_at, updated_at }
```
- A `win.create` over `limits.max_windows` is rejected with `code: conflict, reason: space_full` (CP-C-2).

**Window**
```
{ id,                                  // client-generated UUID v7
  space_id, kind: WindowKind,          // K2
  ref: { type: string, id: string } | null,   // the resource; set at create, immutable
  rect: { x, y, w, h },                // world units; w,h within the kind's min/max (K2)
  z: string,                           // fractional index, ≤ 64 chars, compared bytewise
  state: "normal"|"minimized"|"docked",
  group_id: id | null, title: string ≤ 200, locked: bool,
  props: object,                       // kind-specific, ≤ 8 KB, validated by the kind's schema
  version: int64,                      // seq of the last change
  created_by: ActorRef,                // set by the server; leads video playback (CP-V-5)
  origin?: { dispatch_id, agent_id },  // set by the server when the Conductor opens it (CP-A6)
  updated_by: ActorRef, updated_at }
```
- **`shareable` isn't stored on the wire.** The server derives it from `kind` through K2, together with the loopback rule in K2.
- **`created_by` and `origin` are read-only.** A client that sends them is ignored.
- **Maximize and Focus are camera moves,** so they're personal and never ops.
- **Closing a window** sets `state: "docked"` and keeps its session (MIOSA's behaviour). On the wire, `docked` means *closed*. The UI's dock strip shows `minimized` windows. These names stay until v2 (CP-C-8).
- **Deleting** is a separate op, and a deleted window can be restored for 30 days.
- **Props** (CP-C-6, P-T-5):
  - Every kind's props share a base, `{content_zoom?: 0.5..2}`.
  - Terminal props hold session ids only. They never hold a path, a cwd or a command line, because props and titles sync to every member.

**Group:** `{ id, space_id, name ≤ 80, z, version }`. A window joins a group by `group_id`, and moving a group is one op batch.

**Layout** (a saved arrangement):
```
{ id, space_id, name, windows: [{window_id, rect, state, z}], created_by, updated_at }   // (CP-C-5)
```
- **It holds positions only,** never content.
- **Applying a layout** moves the windows it names and packs any others to the right. It never closes a window, and it skips windows that no longer exist (CP-C-5).

**Viewport** (personal, not an op): `{ space_id, user_id, x, y, zoom: 0.1..2.0 }`. It's read and written with `GET` and `PUT /api/v1/fos/canvas/{space_id}/viewport` (CP-C-7).

**ActorRef:** `{ kind: "member"|"guest"|"agent"|"system", id }`.

**Conformance:**
- Create a space and windows of every kind the profile claims, and read them back unchanged.
- A change to `ref` is rejected with `invalid`.
- Oversized `props` (over 8 KB of compact JSON text), a non-finite rect, or a width or height outside the kind's min and max is rejected. `x` and `y` are clamped to ±1,000,000, not rejected.
- A deleted window can be restored.
- The 251st window is rejected with `space_full`.

---

## K2. Window-kind registry (`v: 1`)

Schema: `contracts/canvas/kinds.json`. That file is the registry itself, with one entry per kind, served at `GET /api/v1/fos/canvas/kinds`.

```
{ kind, label, ref_type | null, min: {w,h}, max: {w,h}, default: {w,h},
  aspect?: number, purpose?: "talk"|"build"|"make"|"see",                 // used by smart arrange (CP-C-3)
  shareable: bool, guest: { view: bool, comment: bool, edit: string[] },   // edit = allowed guest actions
  guest_props: string[],                                                   // props keys a guest may receive (CP-S-1)
  live_cost: "none"|"iframe"|"webgl"|"video"|"stream"|"native",            // what the LOD budget counts (CP-C-4)
  available: "yes"|"needs_setup"|"operator_only"|"reserved",
  props_schema: "<path to the kind's props schema>" }
```

**The 2.2 kinds:**

| kind | ref_type | shareable | guest edit | live_cost | available |
|---|---|---|---|---|---|
| `agent_chat` | `thread` | yes | `send`, only if the link allows prompting | none | yes |
| `conductor` | `thread` | yes | none | none | yes |
| `terminal_local` | `pty_session` | **no** | none | webgl | operator_only |
| `terminal_cloud` | `exec_session` | yes (a view mirror) | none | webgl | needs_setup |
| `browser_embed` | none (the URL is in props) | yes, except loopback and private URLs (below) | `navigate` (http and https only) | iframe | yes |
| `browser_local` | `webcontents` | **no** | none | native | operator_only |
| `browser_cloud` | `miosa_browser` | yes (view), under K5.5's token rule | none | stream | needs_setup |
| `computer` | `miosa_computer` | yes (view), under K5.5's token rule | none | stream | needs_setup |
| `canvas_board` | `board` | yes | `draw`, `comment` | none | yes |
| `video` | `media_edit` (the version is in `props.version`, CP-V-1) | yes | `play`, `comment` | video | yes |
| `notes` | `notes_doc` | yes | `edit_block`, `comment` | none | yes |
| `table` | `table_view` | only when its source is marked `guest_safe` (CR63) | `edit_cell` where writable | none | yes |
| `module` | `module_page` | per the module's manifest (K8) | per the manifest | per the manifest (K8 `windows[].live_cost`) | yes |
| `widget` | `widget` | per the widget | none | none | yes |
| `brain` | `brain` | yes (view) | none | webgl | yes |
| `agents` | `agents` | yes (view) | none | webgl | yes |
| `whatsapp` | `chat_bridge` | **no** | none | none | reserved |
| `user_module` | `module_page` | **no** | none | iframe | reserved |

**Sizes** live in `kinds.json` for every kind. `video` is min 360×300, default 640×520 and max 4000×3000 (CP-V-1).

**Props schemas named here** (the rest are in each owning workstream; CP-B-6, CP-P3):
- **`brain`:** `{level: "dial"|"department"|"documents", department_id?}`
- **`agents`:** `{}`
- **`module`:** `{path ≤ 512}`, with `ref.id = "<module>:<page>"`. The server checks `path` against the module's routes.

**Rules:**
- **Settings, Connections, secrets and Compute admin are never window kinds.** They open as pages.
- **A non-shareable window is omitted** from a guest's view entirely, title and position included (K5.6).
- **Loopback embeds aren't shareable.** A `browser_embed` whose URL resolves to a loopback, link-local or private address isn't shareable, whatever its kind entry says, so local port previews never reach a guest (P-T-3).
- **The projection strips every props key a guest can't have.** Only the keys in `guest_props` reach a guest (CP-S-1).
- **Creating a window of a `reserved` kind** is rejected with `invalid` (CP-P5).

**Conformance:**
- The registry validates, and each kind's `props_schema` resolves.
- A guest never receives a window whose kind is `shareable: false`, or a loopback embed **[sec]**.
- A guest never receives a props key outside `guest_props` **[sec]**.
- Creating a reserved kind is rejected.

---

## K3. Sync protocol (`v: 1`)

Schemas: `contracts/ws/canvas-client.json` and `contracts/ws/canvas-server.json`.

**Endpoints:**
- **Members:** `GET /api/v1/fos/canvas/{space_id}/ws`, upgraded to a WebSocket and authenticated by the member session.
- **Guests:** `GET /api/v1/fos-share/ws` (K5).
- **REST** (CP-C-1):
  - `POST /api/v1/fos/canvas/{space_id}/ops` takes `{op_id, base_seq, ops}` and answers `200 {op_id, seq}` or an error, with the same semantics as the socket.
  - `GET /api/v1/fos/canvas/{space_id}/ops?after=<seq>` returns the journal.
  - REST is for single-user mode, agents and the conformance suite.
- **The `Origin` header must be present and match an allowed origin,** or the server refuses the upgrade (CP-S-5) **[sec]**.

**Frames** (JSON text):
- **Client to server:** at most 16 KB each, so one op with 8 KB of props always fits. The client splits a larger batch (CR60).
- **Server to client:** at most 256 KB each. A larger snapshot is sent as `welcome` followed by `snap` frames (CP-M-1).
```
C→S  {t:"hello", space, last_seq, client_id}
S→C  {t:"welcome", seq, server_now, snapshot?: {windows, groups}, replay?: [Ops], you:{cid, role, scope}}
S→C  {t:"snap", part, of, windows}
C→S  {t:"op", op_id, base_seq, ops:[Op ≤ 100]}
S→C  {t:"ack", op_id, seq} | {t:"reject", op_id, code, message, reason?}
S→C  {t:"ops", seq, op_id, actor: ActorRef, ops:[Op]}
S→C  {t:"comment", window_id, comment}                    // projected like ops (CP-M-5)
S→C  {t:"event", type, data}                              // K6 and K7 events, guest socket only (CR61)
S→C  {t:"close", code}                                     // then the socket closes
```
- **Pending ops** are re-sent as ordinary `op` frames after `welcome`, and deduplicated by `op_id` (CP-M-2).
- **`server_now`** lets clients compute their clock offset (CP-V-5).
- **`event` frames** carry K6 and K7 events to guests, who have no SSE stream. They go only on the guest socket, after the projection's K5.5 and K7 rules. Members receive the same events on the workspace SSE stream (CR61).

**Ops:**
```
{k:"win.create", window}                {k:"win.set", id, p:{rect?, z?, state?, title?, locked?, group_id?, props?}}
{k:"win.delete", id}                    {k:"win.restore", id}
{k:"group.create", group}  {k:"group.set", id, p}  {k:"group.delete", id}
{k:"space.set", p:{name?, settings?}}
```

**Semantics:**
- **One authority per space** decides the order. Each committed batch gets the next `seq`, and a batch is atomic.
- **Last writer wins per property,** in server order.
- **`op_id` makes ops idempotent.** A repeated `op_id` returns the original `ack`.
- **Clients apply their own ops at once.**
  - While a client's own op on a property is waiting for its `ack`, the client ignores incoming values for that property (Figma's rule).
  - On `reject`, it rolls back.
- **A client that sees a gap in `seq`** asks again with `hello{last_seq}`.
- **Replay:**
  - The server keeps the journal for at least 7 days or 10,000 ops per space.
  - An older `last_seq` gets a `snapshot`.
- **`ack` means durable.** It's never sent before the commit.
- **Validation per op:**
  - the role allows it, and the scope allows the window
  - the numbers are finite and clamped
  - the rect is within the kind's min and max
  - `z` is at most 64 chars
  - `props` passes the kind's schema
  - `win.set` never changes `ref`
  - the space isn't full (K1)
- **Who may do what:**
  - Only members create, delete or restore windows. `ref` and `kind` never change, for anyone.
  - Space-scoped guests with `edit` may send `win.set` with `rect`, `z` and `state` on shareable windows.
  - Window-scoped guests never send `win.set`. They edit content only, through the K5.5 actions (CP-M-7) **[sec]**.

**Close codes:**

| Code | Meaning |
|---|---|
| 4001 | The server is restarting. Reconnect after a random 0 to 5 s |
| 4003 | Forbidden: the link was revoked or has expired |
| 4008 | Resync: the client fell too far behind. Reconnect with `last_seq` |
| 4009 | Rate limited |
| 4400 | Bad frame |

**Rates:**
- 60 frames a second per connection, and 20 ops a second, with bursts up to ×2.
- At most 25 participants per space.
- Reconnect backoff starts at 0.5 s and doubles up to 30 s, with full jitter.

**Conformance:**
- Concurrent writers converge.
- A duplicate `op_id` gets the same `ack`, over both the socket and REST.
- A gap is refilled after a reconnect.
- A guest's `win.create` is rejected **[sec]**.
- A window-scoped guest's `win.set` is rejected **[sec]**.
- A client frame over 16 KB closes the socket with 4400.
- A foreign `Origin` is refused, and so is a missing one **[sec]**.
- Killing the server after an `ack` loses nothing.

---

## K4. Presence (`v: 1`)

Presence runs on the same socket as K3. It's never stored and never replayed.

```
C→S  {t:"pr", x, y, vp?:{x,y,w,h,zoom}, sel?:[window_id], drag?:{id, rect}, focus?:window_id, typing?:bool}
     // world coords for space scope; for window scope x,y are window-local u,v in 0..1
S→C  {t:"pr", peers:[{cid, actor: ActorRef, name, color, x?, y?, vp?, sel?, drag?, focus?, away?:bool, hidden?:bool}]}
S→C  {t:"left", cid}
C→S / S→C  {t:"play", window_id, version, playing, pos_ms, rate, at}     // video sync (CP-M-4, CP-V-5)
```

**Rates:**
- Clients send at most 20 Hz, and send `vp` at most 10 Hz (CP-M-11).
- The server sends one combined frame per tick, at 30 Hz, carrying only the peers that changed.

**Away:** a peer is marked `away` after 30 s without a frame. The client sends a heartbeat every 15 s, and hides an idle cursor after 3 s (CP-M-11).

**Drags:** a drag in progress travels as presence. Only the final position is committed, as a K3 op.

**Clipping by scope is done by the server** **[sec]**:
- **A peer outside the receiver's scope** goes out as `hidden: true`, with no coordinates (CP-M-3).
- **A window-scoped guest** receives other people's cursors only while they're inside that window, as `u` and `v`.
- **Every guest, at any scope,** has `sel`, `focus`, `drag` and `vp` stripped when they name a window the guest can't see (CP-S-3).

**Follow:** a client may set `follow: cid` and mirror that peer's `vp`. Following is entirely client-side.

**Video sync:**
- `play` frames come only from the window's `created_by`.
- The projection filters `play` frames by window.
- Followers seek when the drift is over 250 ms.

**Conformance:**
- The cursor round trip is within 150 ms at p95, with a 40 ms round trip injected.
- A window guest gets no coordinates from outside its window, and no `play` frame for another window **[sec]**.
- A peer is marked `away` after 30 s.

---

## K5. Sharing and guests (`v: 1`)

Schemas: `contracts/share/link.json`, `session.json`, `redeem.json` and `audit.json`.

**K5.1 Link**
```
{ id, space_id, window_id | null, scope: "space"|"window",
  role: "view"|"comment"|"edit",            // "control" is reserved: minting it is rejected with invalid
  label?: string ≤ 60, max_guests: int (default 10),            // (CP-M-8)
  expires_at (required, ≤ 30 days), max_uses | null, use_count,
  require_identity: bool, allowed_emails: string[], allow_prompting: bool, spend_cap_usd: number | 0,
  created_by, created_at, revoked_at | null, last_used_at | null }
```

**Defaults** (the server applies them when a request leaves a field out):

| Link | Identity | Expiry | Uses |
|---|---|---|---|
| A window with view | Anonymous allowed | 7 days | Reusable |
| A space with view | Email code required | 7 days | Reusable |
| A `comment` role | As for view at the same scope | 7 days | Reusable |
| Any `edit` role | Email code required | 24 h | Reusable |

**K5.2 Token**
- **Format:** `fos_sh_` followed by 32 random bytes in base64url.
- **The server stores only its SHA-256,** and compares in constant time.
- **The token is shown once,** when it's created.
- **The URL is `<origin>/s#<token>`.** The token sits after the `#`, so it never reaches a server, a log or a `Referer` **[sec]**.

**K5.3 Redeem**
```
POST /api/v1/fos-share/redeem {token} → 200 {session:{id, needs_identity: bool, name_required: bool}} + Set-Cookie fos_guest
POST /api/v1/fos-share/identity {email} → 202 ; POST /api/v1/fos-share/identity/verify {code} → 200
POST /api/v1/fos-share/name {display_name ≤ 40}
GET  /api/v1/fos-share/session → 200 {session} | 401      // resume after a reload, no token needed (CP-M-12)
```
- **Expired, revoked, unknown and used-up tokens** all answer `404 not_found`, with the same body and the same timing class **[sec]**. Two outcomes are in the same timing class when their medians are within 3 ms over 200 tries each (CP-S-2).
- **Single use is checked atomically.** Two concurrent redeems of a single-use link give exactly one success.
- **Email codes** are 6 digits, valid for 10 minutes, with 5 tries.
- **Rate limits:** 5 email codes an hour per email, and 10 redeems a minute per IP and 30 a minute per link.
- **A link over its `max_guests`** answers `409 conflict`.

**K5.4 Guest session**
- **The cookie `fos_guest`** is HttpOnly, Secure (except on loopback) and `SameSite=Lax`, with the paths `/api/v1/fos-share` and `/s`.
- **It lives for the shorter** of 12 hours sliding and the link's expiry.
- **It never satisfies a member route.** A member route given only a guest cookie answers `401` **[sec]**.

**K5.5 Guest routes.** Guests use only `/api/v1/fos-share/**`:
- `GET  /space`: the projected space (K5.6).
- `GET  /windows/{id}/content`: the window's content, in the shape set for its kind below.
- `POST /windows/{id}/actions {action, args}`: the K2 guest edit actions `navigate`, `edit_block`, `edit_cell`, `draw`, `play` and `comment`, each allowed only by the kind and the role (CP-M-6).
- `GET|POST /windows/{id}/comments`
- `POST /windows/{id}/messages`: only when `allow_prompting` is set, and under the spend cap. The response carries `spent_usd` and `cap_remaining_usd` (CP-A7). Over the cap, it answers `403` with `code: forbidden, reason: spend_cap`.
- `WS   /ws`

**A guest names a window id and nothing else.** The server resolves the window's `ref` itself, and never accepts a resource id from a guest **[sec]**.

**Content for each kind:**

| Kind | `content` |
|---|---|
| `agent_chat`, `conductor` | A page of the thread's messages |
| `table` | The rows of the table view, only for a `guest_safe` source (CR63) |
| `video` | `{version, media_url, expires_at, poster_url, storyboard_url?, waveform_url?, timeline?}`. Every URL is signed for 15 minutes, and the client fetches again on a 403 (CP-V-6, CR71) |
| `computer`, `browser_cloud` | A view-only MIOSA token with `expires_at` at most 300 s after minting. If the provider can't issue a token that short, these kinds aren't shareable at all (CP-S-4, SPEC D55, CR57) |
| `terminal_cloud` | The URL of a view-only socket that sends `snapshot`, `output` and `exit`. Any client frame other than `ping` closes it with 4400 (P-T-4) |
| `module` | `{module, page, payload}`, with one guest schema per page. A page without a guest schema isn't shareable (CP-P4) |
| `brain` | The current graph. Its live events are K6's `node.*`, `graph.changed` and `ingest.*`, plus `knowledge.*` with `agent_id`, `run_id` and `uri` stripped (CP-B-5) |
| `agents` | The roster, with each agent's state |
| `notes`, `canvas_board` | The document |
| `browser_embed` | The URL only. The guest's own browser loads it |

**K5.6 Projection (deny by default)** **[sec]**
- **Every outbound frame and response passes through the projection.** Unknown frame types are dropped.
- **A space-scoped guest** sees shareable windows only.
- **A window-scoped guest** sees that one window, at the origin, and no other window's id, title or rect.
- **Non-shareable windows are omitted,** not drawn blank.
- **Props are cut to `guest_props`** (K2).
- **Presence is clipped** as K4 says.
- **Agent events are filtered** as K7 says.
- **Revocation** closes the guest's sockets within 1 s and refuses their next HTTP request. The session is checked on every request, with no cache.

**K5.7 Member routes for sharing**
- `POST /api/v1/fos/share/links` creates a link and returns the token once.
- `GET /api/v1/fos/share/links` lists links, and `DELETE /api/v1/fos/share/links/{id}` revokes one.
- `GET /api/v1/fos/share/guests?space=` lists guests with their join source, and `DELETE /api/v1/fos/share/guests/{session_id}` removes one.
- `POST /api/v1/fos/share/revoke-all {space_id}` revokes every link for a space.

**K5.8 Audit** (one row per event, readable by owners):
- **Link events:** `link.created`, `link.redeemed`, `link.denied`, `link.revoked` and `link.expired`.
- **Guest events:** `guest.joined`, `guest.left`, `guest.kicked`, `guest.prompted` (with its spend) and `guest.edited`.

Each row is `{at, space_id, link_id, session_id, identity, ip_hash, user_agent, detail}`.

**K5.9 Reach.** A server may refuse to redeem a link from a non-local address. If it does, it answers `403` with `code: forbidden, reason: share_reach`. That's FounderOS's default (SPEC §8, `FOS_SHARE_REACH`).

**Conformance** (every item is **[sec]**):
- A token never appears in the logs captured during the run.
- A link from workspace A gives `not_found` on every id in workspace B.
- A window guest gets `not_found` on sibling windows.
- A view guest gets `forbidden` on every edit route and every edit action.
- A guest cookie on a member route gets `401`.
- Concurrent single-use redeems give exactly one success.
- The four 404 outcomes are in the same timing class.
- A revoked guest's socket closes within 1 s.
- Minting a link with `role: control` is rejected.
- The projection property test: random streams × random scopes leak no id from outside the scope.

---

## K6. Brain events (`v: 1`)

Schema: `contracts/brain/events.json`.

**Endpoint:** `GET /api/v1/fos/brain/events`, served as SSE on the workspace stream. Each event looks like:
```
{ type, at, agent_id | null, run_id | null, ... }
```

| type | fields | Emitted when |
|---|---|---|
| `knowledge.read` | `target: {uri} \| {node}`, `op?: "search"\|"read"\|"ask"`, `count?` (CP-B-2) | A brain tool call by an agent completes |
| `knowledge.write` | `target`, `kind: "ingest"\|"session_commit"`, `count?` (merged writes) | An ingest or a session commit succeeds |
| `ingest.started` / `ingest.progress` / `ingest.finished` | `ingest_id`, `source`, `done`, `total` (CP-B-1) | Real ingestion runs. This drives the sweep |
| `node.added` / `node.removed` | `node: {id, kind, department}` | The graph changes |
| `graph.changed` | `added`, `removed` (counts) (CP-B-3) | One refresh changes more than 50 nodes. It's sent instead of single `node.*` events, and clients then refetch |

- **Events come only from real operations** **[honest]**.
- **Coalescing:** `knowledge.*` coalesces per agent per 250 ms, with `count` carrying how many were merged. `ingest.progress` coalesces per ingest per 250 ms (CP-B-1).
- **A client that reconnects** gets no replay, and fetches the current graph instead.
- **Demo workspaces** emit the same types from their fakes (2.1 W12).
- **Guests in a `brain` window** get the reduced set in K5.5.

**Conformance:**
- An ingest of one fixture file produces `ingest.*` and `knowledge.write`, in order.
- No event fires while the server is idle for 60 s.
- A refresh of 60 nodes produces one `graph.changed`.

---

## K7. Agents, the Conductor and dispatch (`v: 1`)

Schema: `contracts/agents/events.json`.

**Agent summary:**
```
{ id, name, department, role: "conductor"|"worker", creature: {hue_family, seed},
  state: AgentState, state_reason?: "needs_setup"|"paused"|"archived" }
```

**AgentState** is one of `idle`, `asleep`, `talking`, `working`, `needs_you`, `error`, `done` or `disabled`.
- `state_reason` goes only with `disabled`, so the creature can show Set up honestly (CP-B-4, CR55).
- The eyes and the ring show the state (B). Body colour never depends on state.

**Events on the workspace stream:**

| type | fields |
|---|---|
| `agent.state` | `agent_id`, `state`, `state_reason?`, `run_id?` |
| `dispatch.proposed` | `dispatch_id`, `from: conductor_id`, `to: agent_id`, `task`, `target: {window_id} \| {kind, params}`, `plan_id?`, `step?`, `runner?: "native"\|"harness"\|"cloud"` (CP-A2) |
| `dispatch.accepted` | `dispatch_id`, `receipt_id`, `window_id` |
| `dispatch.updated` | `dispatch_id`, `attempt`, `runner`, `note` (cloud retries and fallback, CP-A3) |
| `dispatch.refused` | `dispatch_id`, `reason` |
| `dispatch.finished` | `dispatch_id`, `outcome: "ok"\|"error"\|"cancelled"`, `receipt_id` |
| `approval.requested` / `approval.resolved` | `approval_id`, `agent_id`, `summary`, `decision?`, `kind?`, `dispatch_id?`, `window_id?` (CP-A4) |
| `terminal.status` | `session_id`, `window_id?`, `status: "idle"\|"working"\|"needs_attention"\|"finished"\|"exited"`, `at` (members only, P-T-2, CR73) |

**Rules:**
- **Flights start only on `dispatch.accepted`,** and end on `dispatch.finished` **[honest]**.
- **A dispatch's `target`** either opens a window or names an existing one. Opening one is a `win.create` by the system actor, through the same commit path as every other op (SPEC CR40).
- **Guests** receive only `dispatch.accepted` and `dispatch.finished`, only for windows in their scope, and never with `task` text (CP-A5). They receive `agent.state` only for agents shown in a window in their scope. They never receive `dispatch.proposed`, `dispatch.updated`, `dispatch.refused`, `approval.*` or `terminal.status` **[sec]**.

**Conformance:**
- A scripted Conductor request yields `proposed`, `accepted` and `finished`, in that order.
- A refused dispatch yields no `accepted`.
- A guest never receives `approval.*`, `dispatch.proposed` or `terminal.status` **[sec]**.

---

## K8. Module manifest (`v: 1.1`)

Schema: `contracts/modules/manifest.json`. The list is served at `GET /api/v1/fos/modules` as `{v, modules}` (CP-P2).

```
{ id, name, version, publisher: "founderos"|string, icon: <icon id>,
  group?, order?, launch?,                                                   // (CP-P1)
  routes: [{path, title}],
  windows: [{kind: "module"|<native kind>, page, title, default:{w,h}, min?:{w,h},
             live_cost?, shareable: bool, guest_edit:[]}],                    // (CP-P1)
  widgets?: [{id, title, default:{w,h}}],                                    // (CP-P1)
  permissions: [ "read:<area>" | "write:<area>" | "net:<origin>" ],
  data: [ "<table or api area it reads>" ],
  available: "yes"|"needs_setup"|"reserved" }
```
- **Every 2.1 module gets a FounderOS manifest:** Studio, Content Lab, Funnel, Skills, Blueprint, Usage, Brain, Agents, Compute, Connections, Chat, Desktop, Canopy and the rest. P lists all 15.
- **Native window kinds:** a module whose window is a native kind (Chat, Brain or Agents) names that kind in `windows[].kind`.
- **User modules** (any `publisher` other than `founderos`) are `reserved` in 2.2 (D52).

**Conformance:**
- The list validates against the schema.
- Every route answers `200 text/html`.
- Every window page resolves.

The check that a manifest grants no permission its module doesn't use is FounderOS's own static test, not a black-box check (CP-P2).

---

## K9. Timeline and edit operations (`v: 1`)

Schemas: `contracts/video/timeline.json` and `edit-op.json`.

**Units** (CP-V-2):
- word times are in seconds
- timeline items are in frames
- op ranges are in milliseconds
- `version_id` is a media version id

**`timeline.json`** is written by each project kit next to its output, and aligned with OpenTimelineIO:
```
{ v:1, rev?, kit?:{id, version}, fps, duration_frames,                      // (CP-V-3)
  words?:[{id?, w, t0, t1}],
  tracks:[{ id, kind:"camera"|"object"|"screen"|"label"|"voice"|"music"|"sfx"|"caption"|"segment"|"clip",
            name, items:[{ id, start, end, label,
                           source?:{file, pointer?|line?},
                           anchor:{type:"words", i0, i1}|{type:"shot", shot_id}|{type:"item", item_id}|{type:"frame"},
                           edit:{trim, move, delete} }] }] }
```

**Edit op:**
```
{ id, version_id, base_timeline_rev, kind:"cut"|"trim"|"move"|"retime"|"swap_clip",
  range:{from_ms, to_ms}, anchor, args, status:"open"|"sent"|"applied"|"cant_do", job_id?, author: ActorRef }
```

**Rules:**
- **Snapping:** an op that falls inside a word or a shot snaps to the nearest boundary. Before Apply, the server returns `{snapped: {from_ms, to_ms}, affects: [{item_id, effect: "removed"|"shortened"|"anchor_lost"}]}` (CP-V-4, CR70).
- **Clashes:** ops on overlapping anchors with a stale `base_timeline_rev` answer `409 conflict`, with `{error, current_rev, clashing_op_ids}` (CP-V-4).
- **Apply** sends the ops to the project's worker adapter, and the result is a new media version.

**Conformance:**
- Every fixture timeline validates.
- A cut inside a word snaps to the word's boundary.
- A stale overlapping op answers 409, with the clashing op ids.
- A stale op that overlaps nothing is accepted.

---

## K10. Import records (`v: 1`)

Schema: `contracts/import/records.json`. The importer itself is local-only (T), but its records are portable, so a hosted platform can show what a machine imported.

```
Project   { id, machine_id, source: "paradev-v2"|"paradev-v1"|"orca"|"detector"|"disk", source_id,
            tool?,                                                          // detector records (P-T-1)
            name, color?, repo_path, remote_url?, default_branch? }
Workspace { id, project_id, source, source_id, kind:"worktree"|"session"|"local", path, branch?, archived: bool }
Preset    { id, source, label, command, args:[], prompt_transport:"argument"|"stdin",
            prompt_args?:[], session_id_args?:[], resume_args?:[], fork_args?:[] }   // (P-T-1)
Preview   { sources:[{source, found:{projects, workspaces, presets},
            skipped:[{reason: "deleted"|"archived"|"detached"|"outside_home"|"not_git"
                             |"bypass_flag"|"never_read"|"parse_error"
                             |"cli_unavailable"|"locked"|"unreadable"}]}] }   // (P-T-1, CP-S-6, CR73)
```
- **Paradev CLI records** use `source: "paradev-v2"`.
- **Never present, and never accepted by the schema:**
  - env values
  - tokens, cookies, emails or account data
  - proxy URLs or SSH targets
  - anything read from a file on T's never-read list **[sec]**
- **A preset carrying a permission-bypass flag** is skipped with `bypass_flag` **[sec]**.
- **Re-import is idempotent** on `(machine_id, source, source_id)`.

**Conformance:**
- The fixture importer, run against the fixture homes, yields the expected records.
- A record carrying an env value or an email is rejected by the schema **[sec]**.
- A fixture preset with a bypass flag is skipped with `bypass_flag` **[sec]**.
