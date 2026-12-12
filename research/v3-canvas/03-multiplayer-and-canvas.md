# 03. Multiplayer, share links and the canvas engine (FounderOS 2.2)

Research, 2026-12-10. Read only; nothing in the repo was changed. Web facts carry a source number (list at the end). Anything not confirmed by a source is marked **unverified** or **estimate**. Repo facts cite the file.

## 0. The answer in one screen

**Recommendation.**
- **Canvas engine:** a custom DOM canvas (one transformed world plane, windows are absolutely positioned DOM nodes), built like the existing graph engine (§7.4 of `SPEC.md`: headless pure-function core plus a single rAF camera loop). Not tldraw (commercial licence, JS-only sync server that sends the whole document to every client, so per-window sharing fights it) and not React Flow (a node-graph library; you would still write the window manager yourself).
- **Sync:** Figma's model, in Go. One authoritative room per space inside the existing Go API, ops are per-property last-writer-wins in server order, client-generated ids, fractional z-index, a per-space sequence number (Linear's `lastSyncId` idea) so a client can resume from where it left off. Durable state is rows in Postgres plus an op journal; presence (cursors, viewports, drags in flight) never touches Postgres.
- **Transport:** one WebSocket per tab per space through the Go server (gorilla/websocket is already a dependency). On one box, an in-process bus. At two or more API instances, Redis pub/sub fans out, Postgres stays the ordering authority, gaps are filled from the journal because pub/sub is at-most-once [R4].
- **Sharing:** share links are capability tokens (256-bit, SHA-256 at rest, in the URL fragment so they never hit logs or `Referer`), exchanged once for a scoped guest session. Every guest byte goes through a server-side projection that is deny by default, plus a dedicated Postgres role with RESTRICTIVE RLS policies so a Go bug still cannot read outside the shared window. Control of a live terminal or desktop is never granted by a link alone.
- **Not E2E.** The server must filter per window, run agents and stream terminals. Excalidraw-style E2E (key in the fragment) [E1] cannot coexist with server-enforced scope or revocation.

**Biggest single correction to existing plans.** `SPEC.md` §4.5 says "`?embed=true` support is not needed (no window model)", and upstream's `docs/architecture/BUSINESSOS-DESKTOPS-IMPLEMENTATION-PLAN.md` evolves one JSONB `config` blob per desktop space with a whole-blob `PUT` (last writer wins on the entire layout; `internal/handlers/desktop_spaces.go`). Both are wrong for 2.2: a whole-blob save loses concurrent edits, and per-window sharing needs per-window rows the database can filter. Reuse upstream's presence hub hygiene (origin check, 4 KB message cap, coordinate clamping, label sanitising in `internal/handlers/desktop_presence.go`), not its storage.

---

## 1. Best-in-class teardown

### 1.1 Figma (multiplayer + LiveGraph)

| Aspect | What they do |
|---|---|
| Data model | A document is a tree of objects; conceptually `Map<ObjectID, Map<Property, Value>>` [F1]. Parent link and position are one property, so a move is atomic [F1]. |
| Transport | WebSockets to a cluster; **one multiplayer process per document** that every editor connects to [F1]. Opening a file downloads a full copy, then syncs both ways [F1]. |
| Conflicts | Server is the final arbiter; **last-writer-wins per property** in server order, no timestamps needed [F1]. Rejected OT ("combinatorial explosion of possible states") and full CRDTs (overhead a central server makes unnecessary) [F1]. Clients apply their own edits instantly and **drop incoming server values that conflict with their own unacknowledged edits**, which stops flicker [F1]. |
| Ids, ordering, trees | Ids embed a per-client id so clients create objects offline [F1]. Children ordered by **fractional indexing** [F1]. Server rejects parent changes that would make a cycle [F1]. |
| Undo | "Undo a lot, copy, redo back to the present" must leave the document unchanged; undo rewrites redo history and vice versa [F1]. |
| Offline | Reconnect = fetch fresh copy, reapply local offline edits, open a new socket [F1]. |
| Durability | In-memory state + checkpoints to S3; added a journal written about every 0.5 s with per-file sequence numbers. "95% of edits to a Figma file get saved within 600ms"; p99 under 1 s during deploys; 2.2B changes/day; a DynamoDB lock table assigns each file to one instance [F2]. Validated by replaying checkpoint + journal to byte-identical files, about 400K times, before rollout [F2]. |
| Server perf | The TypeScript server was single-threaded per worker, so one large file stalled every file on it; the hot path moved to a Rust child process per document; serialization "over 10x faster" [F3]. |
| Non-document data | LiveGraph: a live query layer on Postgres that tails the replication stream (milliseconds), splits views into join-free subqueries, shares identical subqueries across users, and **filters by permission on the server**: "the server will not send the client any instances of data that fail the permission checks"; about 10,000 writes/s per instance; reconnect thundering herds after deploys are a named problem [F4]. |
| Presence | Cursors ride the same socket; not detailed in these posts. |
| Sharing | Link access: anyone / org / invited, view or edit; password on paid plans; **link expiry only on Enterprise** [F5]. |
| Licence/cost | Proprietary; not a component you can buy. |

**Steal:** per-property LWW in server order, client ids, fractional z, drop-conflicting-echo rule, one authority per document, the journal + sequence number, replay validation, server-side permission filtering (LiveGraph), jittered reconnects after deploys.

### 1.2 tldraw (SDK + tldraw sync)

| Aspect | What they do |
|---|---|
| Data model | Shapes are JSON records in a reactive store; each shape type has a `ShapeUtil` that renders it as React (`HTMLContainer`) [T3]. |
| Transport | `TLSocketRoom` per document: "stores the authoritative copy of the document, relays changes between sync clients over WebSockets"; **exactly one room instance globally per document**; Cloudflare Durable Objects template, or any JS server [T1]. |
| Conflicts | Server-authoritative record store (rebase on the server). |
| Persistence | `InMemorySyncStorage` loses data on restart; `SQLiteSyncStorage` recommended for production; assets stored separately (R2 in the template) [T1]. |
| Presence | Built in (cursors, selection, follow); idle sessions removed after a 20 s `clientTimeout` [T1]. |
| Culling | Off-screen shapes stay mounted with `display: none` [T2]. |
| Auth | **You build** auth, authorization, upload limits, history and room listing yourself [T1]. Client and server versions must match exactly [T1]. Per-session access exists only for a separate comments lane (`objectAccess` read/write) [T1]; the document itself goes to every client in the room. |
| Licence/cost | Production use needs a licence key; default terms are development only; free 100-day trial; hobby licence (non-commercial, watermark) by application [T4]. Commercial price is not on the official pages ("value-based") [T5]; **$6,000/year for teams under ten is the widely reported figure, unverified** [T6]. Internal tools count as commercial use [T7]. |

**Fit:** excellent single-user canvas and presence UX, but the sync server is JavaScript (a second authority beside Go, against SPEC §4.1 "Go is the only caller"), whole-document rooms make per-window guests awkward, and it is a recurring licence on the core screen.

### 1.3 Excalidraw (collab + E2E rooms)

| Aspect | What they do |
|---|---|
| Data model | Flat list of elements, each with `version` and random `versionNonce` [E2]. |
| Transport | Socket.IO rooms; "a central server relays end-to-end encrypted messages to all the peers in the room, but does no centralized coordination"; nothing stored server-side for live rooms [E2]. |
| Conflicts | Union by id, higher version wins, tie broken by lower `versionNonce`, deletes are tombstones (`isDeleted`) pruned on save [E2]. Multiplayer undo unsolved: they clear the undo stack on remote updates [E2]. |
| E2E | AES-GCM key generated in the browser and kept in the URL fragment: "Anything that's added after the `#` doesn't get sent to the server" [E1]. Key distribution is "the biggest challenge"; anyone with the full link can decrypt; no revocation [E1]. |
| Presence | Cursors over the same relay (details not in the posts read). |
| Licence | MIT (the editor). |

**Steal:** the URL-fragment trick, but for the *share token*, not an encryption key. **Do not copy** E2E or peer-merge: FounderOS needs server-side scope checks.

### 1.4 Miro

Miro has published almost nothing on its multiplayer design. The one first-party mention found names "board servers" as a load-tested tier [M1]; everything else in search results is third-party interview prep and not evidence. **Treat Miro as unknown;** it adds nothing actionable beyond Figma.

### 1.5 Linear sync engine

Source is a reverse-engineering write-up that Linear's CTO called "probably the best documentation that exists" (quote taken from the write-up's README, not independently verified) [L1]. Linear's own post is a talk with no transcript [L2].

| Aspect | What they do |
|---|---|
| Data model | Object pool of models keyed by UUID, MobX observables, a full IndexedDB copy per workspace [L1]. |
| Transport | Transactions batched and sent to the server; server broadcasts **delta packets** ordered by a global increasing `lastSyncId`; clients detect missed packets by sync id and fetch them [L1]. |
| Conflicts | Server's total order decides; rejected transactions roll back; local DB only stores server-confirmed state [L1]. |
| Offline | Pending transactions cached in IndexedDB and resent on reconnect; rare double-apply risk for non-idempotent ones [L1]. |
| Bootstrap | Full, partial (by sync group), or local from IndexedDB; lazy hydration [L1]. |

**Steal:** the monotonic sequence number for resume and gap detection, idempotent ops (client op id), offline queue in IndexedDB.

### 1.6 Liveblocks

| Aspect | What they do |
|---|---|
| Data model | `LiveObject` / `LiveMap` / `LiveList` storage that "merges simultaneous changes without losing unrelated edits", plus Yjs support [LB1]. Presence is separate and temporary [LB1]. |
| Transport | WebSocket; client throttles outgoing messages to **one per 100 ms by default** (range 16 to 1000 ms); lost-connection timeout 5 s [LB2]. |
| Scale limits | Simultaneous connections per room: 10 (Free/Pro), 50 (Team), 100 (Enterprise) [LB3]. |
| Cost | Free; Pro $30/mo; Team from $600/mo; metered realtime minutes at $0.002 per user-minute when 2+ share a room [LB3]. Self-hosting only as an Enterprise add-on [LB3]. |
| Open source | Server stack open-sourced Feb 2026 under **AGPL-3.0**, clients Apache-2.0; production self-hosting "Not quite yet" [LB4][LB5]. |

**Fit:** fastest route to cursors, but a third party sees all room traffic, per-room caps are low for "invite the team", and AGPL server code would be risky inside a commercial product. **Steal:** the 100 ms default throttle as a sanity bound; presence vs storage split.

### 1.7 Yjs (y-websocket, awareness)

| Aspect | What they do |
|---|---|
| Data model | CRDT shared types (maps, arrays, text). MIT [Y2]. |
| Transport | y-websocket: server "distributes awareness information and document updates among clients"; the bundled server is in-memory and "can't be scaled easily"; server code moved to `@y/websocket-server` [Y2]. Scalable backend `@y/hub` (Redis streams + S3/Postgres workers) is **beta** and **dual AGPL/commercial** [Y3]. |
| Presence | Awareness protocol: per-client increasing clock + JSON state; peers marked offline after **30 s** without updates, so clients re-broadcast periodically; `null` state = offline [Y1]. |
| Auth | Your cookie/header auth; per-document read/write masks in `@y/hub` [Y2][Y3]. |

**Fit:** right tool for collaborative *text* (a notes window), wrong tool for window layout (CRDT overhead, no Go implementation I could verify, and a CRDT doc is all-or-nothing per guest). **Steal:** the awareness semantics (clocked state, heartbeat, 30 s offline).

### 1.8 Automerge

CRDT with full history; Rust core compiled to WASM; MIT [A2]. Automerge 3 cut memory "by over 10x" (Moby Dick: 700 MB to 1.3 MB) [A1]. Built for local-first and peer-to-peer. **Fit:** none for a server-authoritative, permission-filtered canvas.

### 1.9 PartyKit / Cloudflare Durable Objects

PartyKit began as a friendlier layer over Durable Objects and joined Cloudflare on 2024-04-05 [P1]. A Durable Object is a single-threaded stateful actor (the "one room, one authority" pattern as a service): soft limit about 1,000 requests/s per object, 10 GB SQLite per object on paid plans, 32 MiB max received WebSocket message [P2]; "thousands of clients per instance" with WebSocket hibernation, which stops duration billing while idle [P3]. **Fit:** a great host for the room pattern, but it is a second runtime outside the Go server and outside Postgres RLS; FounderOS's hosting is one VM or MIOSA (`docs/founderos/HOSTING.md`). **Steal:** the actor model: one serialised loop per room.

### 1.10 Comparison and the pattern that wins

| | Authority | Conflict rule | Presence | Per-object permission | Fits Go + Postgres RLS |
|---|---|---|---|---|---|
| Figma | server per doc | LWW per property | same socket | LiveGraph filters server-side | **pattern yes** |
| tldraw sync | JS room per doc | server rebase | built in | no (comments lane only) | no |
| Excalidraw | none (relay) | version + nonce | relay | no (E2E) | no |
| Linear | server, global seq | server order + rollback | n/a | sync groups | **pattern yes** |
| Liveblocks | vendor | CRDT-ish storage | built in | room-level tokens | no (vendor/AGPL) |
| Yjs | none or relay | CRDT | awareness | per doc | partly (text only) |
| Automerge | none | CRDT | n/a | per doc | no |
| Durable Objects | actor per room | yours | yours | yours | runtime mismatch |

Every product that needs permissions per object (Figma's LiveGraph, Linear's sync groups) keeps a central authority and filters on the server. Window layout is small, coarse-grained data (a few numbers per window), which is exactly where Figma says CRDTs are unnecessary [F1].

---

## 2. Canvas engine

### 2.1 Why the windows must be DOM

Windows hold live iframes, xterm.js terminals, `<video>` and MIOSA desktop streams. None of those can be drawn into a `<canvas>`/WebGL scene; they must be real DOM. So the canvas is a **transformed DOM plane**: one world `<div>` with `transform: translate(x,y) scale(z)`, windows absolutely positioned in world coordinates, chrome (selection, snap guides, remote cursors) in a separate overlay layer drawn in screen space so it stays crisp.

### 2.2 Options

| | tldraw SDK | React Flow (`@xyflow/react`) | Custom |
|---|---|---|---|
| Licence | commercial key for production [T4] | MIT; attribution or a Pro subscription is asked, not required [RF2] | ours |
| Model | shapes + its own sync | graph nodes + edges | windows, groups, layout |
| Window manager features | selection, snapping, undo, camera, culling all built in | viewport, drag, `NodeResizer`, snap to grid; edges/handles you won't use | write all of it |
| Multiplayer | tldraw sync only (JS room) | none | ours (Go) |
| Perf notes | culled shapes stay mounted, `display: none` [T2] | re-renders when components read the full nodes array during drag [RF1] | write transforms straight to the DOM during drag |
| Per-window guest view | hard: room sends whole doc | easy (it's just React) | designed in |
| Matches house style | no | partly | yes (§7.4 graph engine is already custom) |

**Pick custom.** tldraw would save perhaps 2 to 4 weeks of window-manager work (estimate) but costs a recurring licence, a second sync authority in Node, and fights per-window scope. React Flow gives a viewport and little else this app needs. The custom engine is bounded work, and the pieces are pure functions you can unit-test.

### 2.3 Engine shape (`web/src/canvas/`)

- **Camera:** `{x, y, zoom}` in a non-React store; wheel/pinch/trackpad pan-zoom on a single rAF loop; zoom clamped 0.1 to 2.0; world coordinates clamped to ±1,000,000 (upstream already clamps presence to ±100,000; widen consistently). Persist canvas coordinates, never screen pixels (the upstream plan's own lesson).
- **Window frame:** title bar, resize handles (8), state `normal | minimized | maximized | docked`, focus ring. Drag and resize write `style.transform` / `width` / `height` directly in rAF; React state updates only on pointer-up (React Flow's own docs name drag-time re-renders as the main cost [RF1]).
- **Pointer shield:** during any drag, resize or pan, set `pointer-events: none` on every iframe, or the iframe under the cursor swallows `pointermove` and the drag sticks. Use pointer capture on the handle.
- **z-order:** fractional index strings (Figma [F1]); bring-to-front = key after the current max. Implement with `z-index`, **never by reordering DOM nodes**: a remove-and-insert move reloads an iframe and resets focus; `moveBefore()` (Chrome 133+) preserves state but is not universal [D1].
- **Snapping (pure functions, unit-tested):** candidate lines from other visible windows' edges and centres, the viewport edges and the grid; snap when within 8 screen px (threshold divided by zoom in world units); show guides; hold a modifier to disable. Equal-gap snapping (like Figma's) as a second pass.
- **Smart arrange:** (1) tile selected windows into a grid sized to their aspect ratios, (2) shelf-pack all windows into the current viewport, (3) cascade. All pure `(windows, rect) -> positions`; one op batch so it is one undo step and one multiplayer change.
- **Groups:** a group is a frame record with child windows (`group_id` on the window). Move the group moves children in one op batch.
- **Focus and keyboard:** focus follows click; `Cmd ~` cycles windows; `Cmd Enter` maximizes (animate camera to fit the window rather than changing layout, so maximize is personal and costs no op); `Cmd M` minimizes to a dock strip; `Cmd 0` fit all; `Cmd 1` 100%.
- **Undo:** per-user stack of inverse ops, Figma's rule for redo [F1].

### 2.4 Performance limits and level of detail (LOD)

What costs what (measure; the numbers here are not from a source unless cited):
- **Cross-site iframes** each get their own renderer process under site isolation; Chrome measured about 10 to 13% total memory overhead for isolation on desktop in 2018, more recent figures not published [D2]. In practice each live cross-site iframe is a process with its own JS heap: **budget it like a browser tab.**
- **xterm.js WebGL renderer** uses a WebGL context per terminal; browsers cap active contexts and drop the oldest with a "Too many active WebGL contexts" warning; the exact cap is implementation-dependent (around 16 is commonly reported, **unverified**) [D3]. The addon exposes `onContextLoss` for fallback [D3].
- **`<video>`** decoding continues while scaled down unless paused.
- **Glass:** the house recipe already bans `backdrop-filter` (frost pre-baked). Keep it banned on window chrome: a backdrop blur over moving iframes forces recomposition every frame.

LOD rules (one controller, driven by camera zoom and on-screen area of each window):

| Level | When | Live content | Instead |
|---|---|---|---|
| Hot | focused, or on screen at zoom ≥ 0.6 and within the hot budget | yes | |
| Warm | on screen, zoom 0.3 to 0.6, or over the hot budget | terminal keeps buffer, DOM renderer, no WebGL; video paused; iframe kept mounted with `content-visibility` / pointer-events off | last frame snapshot overlaid |
| Cold | off screen or zoom < 0.3 | terminal stream paused at the server (backpressure), video unloaded, MIOSA stream disconnected | snapshot image + title + status chip |
| Frozen browser | iframe past the cap | unmounted (reload on wake, state lost) | snapshot + "Reload" |

Default budgets to start (tune with the benchmark in §5.6): hot iframes ≤ 6, WebGL terminals ≤ 8 (rest DOM renderer), playing videos ≤ 2, live MIOSA streams ≤ 2. Snapshots: terminals render text cheaply; videos use the poster or last frame; desktops use MIOSA's thumbnail if the API has one (**unverified**), else the last captured frame.

### 2.5 Browser windows are the hard case

Most real sites refuse to be framed (`X-Frame-Options` / CSP `frame-ancestors`) [D4], so an iframe "browser window" only works for frame-friendly pages. Three tiers:
1. **Embed:** iframe, `sandbox` without `allow-same-origin` when the URL could be same-origin, empty `allow`, `referrerpolicy="no-referrer"`. MDN: `allow-scripts` + `allow-same-origin` on same-origin content lets it remove its own sandbox [D5].
2. **Cloud browser:** a MIOSA live sandbox browser streamed into the window (`research/v3-miosa/FEATURES.md` M8). Works for any site, and it is the only browser kind a guest can see, because the session lives on a server. Costs machine time.
3. **Local browser (Electron only):** a `WebContentsView` with the owner's cookies. It is not DOM and must be positioned by the main process [D6], so it cannot be scaled with the plane: show it live only when maximized/focused at zoom 1, a snapshot otherwise. Electron advises against `<webview>` [D6]. **Never shareable.**

---

## 3. Security model for sharing

### 3.1 Window kinds and what a guest can ever get

The server decides shareability from the kind, not the client.

| Kind | Content lives in | Guest view | Guest edit | Guest control |
|---|---|---|---|---|
| Agent chat | `fos` threads | messages of that one thread | send a message only if the owner ticks "guests can prompt", under a spend cap (§6.12 spend gate) | n/a |
| Table | server-defined query | rows of that query | edit cells if role is edit and table is writable | n/a |
| Video | storage | per-guest signed URL (15 min, §6.8) + synced playback | play/pause/seek | n/a |
| Cloud desktop (MIOSA) | MIOSA | `view_only` stream token minted per guest | | interact token, §3.5 rules |
| Cloud terminal (MIOSA exec relay) | Go relay | read-only output mirror | | input, §3.5 rules |
| Cloud browser (MIOSA) | MIOSA | view-only stream | | interact, §3.5 rules |
| Web embed | third party | the URL only; guest's browser loads it itself | change URL (http/https only) | n/a |
| Local terminal (owner's Mac) | Electron/local | **never** | never | never |
| Local browser (Electron) | local profile | **never** | never | never |
| Settings, Connections, secrets, Compute admin | Go | **never** | never | never |

A never-shareable window is **omitted** from a guest's projection (position, title and all), not drawn blank: titles leak ("Stripe dashboard", a terminal's cwd). The hosted profile already has no host shell (`TestHostedProfileHasNoHostShell`, HOSTING.md); keep a matching test that the share routes cannot reach `internal/terminal`.

### 3.2 Link tokens

- **Format:** `fos_sh_` + 32 random bytes base64url. Store `SHA-256(token)` only, compare in constant time (the worker-token rule, SPEC §6.8). Shown once, copyable again only by minting a new one.
- **In the fragment:** `https://app.<domain>/s#fos_sh_...`. The fragment never goes to the server [E1], so it stays out of access logs, proxies and `Referer`. The `/s` page POSTs it to `/api/v1/fos-share/redeem`, gets a guest session cookie, then `history.replaceState` removes it. This closes most W3C capability-URL leaks (Referer, logs) [W1]; history and screenshots remain, which is why expiry matters.
- **Row:** `fos_share_links(id, workspace_id, space_id, window_id NULL, scope space|window, role view|edit|control, token_hash, created_by, created_at, expires_at NOT NULL, max_uses NULL, use_count, require_identity bool, allowed_emails text[], owner_present_required bool, revoked_at, last_used_at)`.
- **Defaults (hold these):** window + view: anonymous allowed, 7 days, reusable. Space + view: identity required (email code), 7 days. Any edit: identity required, 24 h. Control: never on a link alone (§3.5). Maximum expiry 30 days; no "never expires" (Figma restricts expiry to Enterprise [F5]; FounderOS should make it mandatory, because a capability URL in someone's history is a standing risk [W1]).
- **Single use:** `UPDATE fos_share_links SET use_count = use_count + 1 WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR use_count < max_uses) RETURNING ...` so two concurrent redeems cannot both win.
- **Revocation:** per link, per guest session, and "revoke all for this space". Many links per space so one leak is revoked alone [W1]. Expired or revoked answers 404 (no existence leak, matching §6.2), with a plain "This link no longer works" page.

### 3.3 Guest identity

FounderOS sign-up is invite-only (`FOS_SIGNUP=invite`, HOSTING step 8), so a guest is **not** a workspace member and never gets a `workspace_members` row.
- **Anonymous guest:** a `fos_share_sessions` row bound to the link, a display name they type (sanitised like upstream's `sanitizePresenceLabel`), a random colour.
- **Identified guest:** same row plus a verified email (6-digit code by email, 10 min, 5 tries), or an existing FounderOS account if signed in. Required when the link says so or the allowed-emails list is set.
- **Session:** HttpOnly, Secure, `SameSite=Lax` cookie `fos_guest`, path `/api/v1/fos-share` and `/s`, lifetime min(12 h sliding, link expiry). It is a different cookie from the member session, so a guest session can never satisfy `RequireWorkspace`.

### 3.4 Server-side isolation (never trust the client to hide anything)

Four layers, each enough on its own to stop a leak:
1. **Separate routes.** Guests use only `/api/v1/fos-share/**` and `/api/v1/fos-share/ws`. Middleware `RequireShareSession` loads session + link, checks revoked/expired on **every** request and socket message batch (an indexed lookup; at most a 5 s cache, and revocation also pushes a kill), and sets context `ws_id` (from the link row, never from a header), `share_id`, `scope`, `window_id`, `role`.
2. **Resolve, don't accept.** Guest calls name a window id only. The server reads the window row, checks it equals the scoped window (or belongs to the scoped space and is shareable), then resolves the underlying resource (`ref_type`, `ref_id`) itself. A guest never sends a thread id, table id or computer id, which removes IDOR by construction. `ref_type`/`ref_id` are immutable after create, and guests can never create or rebind windows; otherwise an edit guest could point a new window at the owner's private thread and then read it.
3. **Projection, deny by default.** Every outbound socket message passes `project(event, scope) (event, ok)`. Unknown event types return `ok=false`. Window-scoped guests get only events whose subject is their window; space-scoped guests get events for shareable windows. Presence from other people is clipped too (§4.4): a window guest sees the owner's cursor only while it is inside that window, in window-local coordinates, so they learn nothing about the rest of the canvas.
4. **Database role.** Guest transactions run `SET LOCAL ROLE fos_share` inside `WithWorkspaceTx`, plus `SET LOCAL app.share_window_id` / `app.share_space_id`. `fos_share` has `SELECT` on the canvas tables and the few content tables a guest can read, nothing else (no secrets, no vault, no usage). Each of those tables gets an extra **RESTRICTIVE** policy `TO fos_share` limiting rows to the scoped window/space; restrictive policies are ANDed with the workspace policy [PG1]. A Go bug that forgets a `WHERE` still returns only the shared window's rows.

### 3.5 Live control (terminal, desktop, browser)

Control means a stranger types into a machine. Rules:
- Only identified guests, only on cloud machines (never the owner's Mac), only after the owner approves a live request in the app (the §6.10 approvals mechanism), time-boxed (default 30 min), and only while the owner is connected (auto-ends 60 s after the owner leaves).
- Cloud machines that can be controlled by guests get **no workspace secrets injected** unless the owner opts in per machine; show a warning listing what is in its env.
- Persistent banner on both sides: who is in control; one-click Take back (and `Esc Esc`).
- Terminal input passes the existing `internal/terminal` input guard and rate limiter; every guest keystroke batch goes to the audit log.
- MIOSA desktop: view uses a `view_only` stream token; control mints an interact token (`research/v3-miosa/MODEL.md` §1.6). The stream goes browser to MIOSA directly, so **FounderOS cannot cut it on revoke**; MIOSA lists the stream at 1 h, and I did not find per-token revocation (**unverified**). Until confirmed, desktop control waits, and view tokens are re-minted on a short heartbeat so revocation bites at the next renewal.

### 3.6 Threats and mitigations

| Threat | Mitigation | Test |
|---|---|---|
| Link leakage (chat paste, history, screenshot, forwarded email) | fragment token, mandatory expiry, identity-required defaults for space/edit, per-link revoke, owner sees live guest list with join source, "owner present" option | redeem after expiry/revoke = 404; token never appears in server/proxy logs (extend the smoke's log scan) |
| Privilege escalation (view to edit, edit to control, guest to member) | role checked per op server-side; separate cookie and route prefix; control needs approval; guests cannot create/rebind windows or mint links | route-table discovery: every `fos-share` route has a view-role guest test that edit ops return 403 |
| Cross-tenant leak | `ws_id` from link row; RLS as today; `fos_share` restrictive policies | tenancy suite: link from workspace A gets 404 on every B id; window guest gets 404 on sibling window ids |
| Sibling-window leak in window share | projection deny-by-default; resolve-not-accept; DB restrictive policy | property test: random event streams x random scopes, assert no event about a non-scoped window reaches the guest |
| XSS through shared content (titles, names, chat markdown, table cells, URLs) | render as text; markdown through a sanitiser; URLs http/https only; iframes sandboxed; strict CSP (already on the page, HOSTING smoke); `frame-src` allowlist (`FOS_CSP_FRAME_SRC`) | XSS corpus on every guest-writable field; CSP report-only alarms in staging |
| Cross-site WebSocket hijacking | existing origin check (`checkWebSocketOrigin`); guest cookie SameSite; reject unknown origins (smoke already tests a foreign origin) | keep the smoke check; add one for `/fos-share/ws` |
| Spend abuse (guest prompts agents, wakes desktops) | guest prompting off by default; per-link spend cap through the §6.12 spend gate; guests cannot start machines | spend gate test with a guest actor |
| Denial of service from a guest | per-connection limits (below); slow consumers dropped, never block the room | load test with a deliberately stalled client |
| Live control abuse | §3.5 | approval and auto-end tests; audit row per control session |

**Rate limits (start here):** redeem 10/min per IP and 30/min per link; email codes 5/hour per email; WebSocket: max frame 4 KB (upstream presence uses 4096), 60 messages/s per connection, 20 durable ops/s, burst 2x; max 10 guests per link, 25 participants per space; failed redeems counted per IP with backoff. Shared limits go in Redis once there are two instances (HOSTING Gate A item W01-SEC-06a already says so).

**Audit** (`fos_activity`, §6.11): link created/redeemed/denied/expired/revoked, guest joined/left (with link id, identity, IP hash, user agent), role changes, control requested/granted/ended, guest prompts and their spend. Owner sees a per-space "Sharing" panel built from this.

### 3.7 What is E2E and what is server-visible

| Data | Visibility | Why |
|---|---|---|
| Layout, window metadata, ops | server-visible, TLS in transit, DB/disk at rest | server must filter per window and validate ops |
| Presence | server-visible, never stored | server clips it per scope |
| Window content (chat, tables, terminal output) | server-visible | agents, search and per-window scope need it |
| Share token | server sees only its hash after redeem | capability |
| Desktop/browser pixels | MIOSA to browser, not through Go | MIOSA tokens |

E2E is not recommended: it breaks revocation (a holder of the key keeps reading cached ciphertext) and server-side scope, which are the two properties this feature is sold on.

---

## 4. Latency and reliability

### 4.1 Durable state vs presence

| | Durable state | Presence |
|---|---|---|
| Examples | window create/delete, final position after a drag, resize, z, group, title, minimize | cursor, viewport, selection, "dragging window W to (x,y)", typing, follow |
| Storage | Postgres rows + op journal | memory only (Redis pub/sub across instances) |
| Delivery | ordered, gap-detected, resumable | latest-value-wins, droppable, no replay |
| Rate | event-driven, low | throttled stream |

Live drags go out as **presence** at the cursor rate, so others see the window move smoothly; the single durable op is committed on pointer-up. This keeps the journal tiny and Postgres out of the hot path. (Liveblocks makes the same split: Storage persists, Presence is temporary [LB1].)

### 4.2 Targets

Human anchors: 0.1 s feels instantaneous, 1 s keeps flow [N1].

| Metric | Target |
|---|---|
| Local drag/resize/pan/zoom | 60 fps; p95 frame ≤ 20 ms; no long task > 50 ms during interaction (the graph engine's budget style, §7.4) |
| Local op applied on screen | same frame (optimistic) |
| Cursor send rate | 20 Hz (50 ms), coalesced; perfect-cursors assumes 50 to 80 ms [C1]; Liveblocks default is 100 ms [LB2] |
| Server fan-out tick | 30 Hz, one frame per client per tick with all changed peers |
| Cursor glass-to-glass, same continent | p50 ≤ 120 ms, p95 ≤ 200 ms (throttle ≤ 50 + network + one-update spline delay [C1]) |
| Durable op ack (committed in Postgres) | p95 ≤ 250 ms; acked means durable (stricter than Figma's async 600 ms p95 [F2], affordable at these rates) |
| Remote op visible to others | p95 ≤ 300 ms |
| Presence heartbeat / offline | heartbeat 15 s (matches §6.5 SSE); peer shown away after 30 s (Yjs awareness [Y1]) |
| Reconnect | backoff 0.5 s doubling to 30 s with full jitter; resume p95 ≤ 2 s after network returns |
| Deploy | server sends close code 4001 "restart", clients reconnect after a random 0 to 5 s (the LiveGraph thundering herd lesson [F4]) |
| Revocation | socket closed ≤ 1 s; HTTP refused on the next request |

### 4.3 Reconnect, resume, offline

- Client keeps `last_seq` per space. On reconnect: `hello{space, last_seq, pending_ops}`. Server replies with ops `> last_seq` from the journal, or a full snapshot if `last_seq` is older than retention (7 days or 10,000 ops per space), then acks or rejects pending ops by `op_id` (idempotent, Linear [L1]).
- **Offline (members only):** layout ops queue in IndexedDB and replay on reconnect, like Figma and Linear [F1][L1]. Live windows show "Offline" honestly (house rule: honest or absent). Guests have no offline mode.
- **Slow consumer:** each connection has a bounded outbound queue (256 frames). Presence frames are overwritten (latest only). If durable frames overflow, the server closes with 4008 "resync" and the client resumes from `last_seq`. One slow guest never stalls the room.

### 4.4 Cursors by scope

- Whole-space: world coordinates, plus viewport rectangle at 2 Hz (for "follow" and the minimap).
- Window share: guest cursor is sent as window-local `(u, v)` in 0..1; the owner's client draws it inside that window. The owner's cursor goes to the window guest only while it is inside the window, as `(u, v)`. The server does this clipping, not the client.
- Interpolate remote cursors on a spline (perfect-cursors pattern [C1]); hide after 3 s idle.
- Video playback sync: leader (owner) state `{playing, position, rate, server_ts}`; followers compute target position and seek when drift > 250 ms, nudge `playbackRate` below that.

### 4.5 Load numbers (design point, then test at 2x)

| | Design point |
|---|---|
| Participants per space | 25 (Liveblocks caps at 10 to 50 per room on its plans [LB3]) |
| Windows per space | 200 (LOD keeps the client bounded) |
| Active spaces per box (2 vCPU / 4 GB, HOSTING) | 50 |
| Cursor traffic, one full room | 25 x 20 Hz = 500 messages/s in; with the 30 Hz tick 25 x 30 = 750 frames/s out (without batching it would be 25 x 24 x 20 = 12,000/s) |
| Durable ops | under 5/s per active user (commit on pointer-up) |
| WebSocket memory | tens of KB per connection (two goroutines + buffers), so 1,000 sockets is roughly 50 to 100 MB (**estimate**, measure) |
| Per-space seq serialisation | one row lock per op; fine for tens of ops/s per space (**estimate**, benchmark) |

---

## 5. Recommended architecture for FounderOS

### 5.1 Topology

```
web/ (React 19)                      Go API (gin, gorilla/websocket)
  canvas engine (custom)               internal/founderos/canvas
  sync client (ops, seq, presence)  ->   ws /api/v1/fos/canvas/:space/ws        (members: RequireWorkspace)
  /s guest page (small bundle)      ->   ws /api/v1/fos-share/ws                (guests: RequireShareSession)
                                         room hub: one actor goroutine per active space
                                           - validates + applies ops, assigns seq (Postgres tx)
                                           - presence tick 30 Hz, per-scope projection
                                         bus interface: in-process (one box) | Redis pub/sub (N instances)
                                       Postgres (RLS): fos_canvas_* rows + fos_canvas_ops journal
                                       Redis (profile): presence + op fan-out channels, shared rate limits
                                       MIOSA: desktop/browser stream tokens (view_only | interact)
```

- **No sidecar.** Everything runs in the Go API. A sidecar is only justified later for Yjs text (a notes window with character-level co-editing). If that day comes, run `@y/websocket-server` (MIT) behind Go-minted per-document tokens; avoid `@y/hub` (AGPL/commercial, beta) [Y3].
- **Room hub:** a map `space_id -> room`; a room is one goroutine reading from a channel (the actor pattern Durable Objects and Figma's per-document process use [P2][F1]). It owns the space's connections on this instance. Each connection has a read pump and a write pump with the bounded queue from §4.3.
- **Ordering:** in a single transaction the room validates the op, does `UPDATE fos_canvas_spaces SET seq = seq + 1 WHERE id = $1 RETURNING seq`, writes the window row change and the journal row, commits, then publishes `{seq, op_id, actor, change}` on the bus. With one box the bus is in-process. With two or more instances, every instance with members of that space subscribes to `fos:canvas:<space>`; Postgres is the single ordering authority, so no room lease is needed. Because Redis pub/sub is at-most-once [R4], a client that sees a seq gap asks for the missing range from the journal.
- **Presence across instances:** Redis pub/sub on `fos:presence:<space>`, latest value per client, never persisted. Losing a message costs one cursor frame.
- **Existing SSE (§6.5)** stays for module events; add topic `canvas` only for coarse events (space created/renamed, share revoked) so other screens update.
- **Upstream presence route** (`/workspaces/:id/desktop-spaces/:id/presence/ws`) is left alone; FounderOS gets its own route under `/api/v1/fos/` so it inherits `RequireWorkspace`, the tenancy suite and the contract check.

### 5.2 Data model (Postgres, RLS on every table, `workspace_id` first in every index)

Migration numbers: the 165 to 219 ranges are assigned (SPEC §4.2); the coordinator assigns a new range for 2.2.

```sql
fos_canvas_spaces(
  id uuid pk, workspace_id uuid not null, name text, owner_user_id text,
  seq bigint not null default 0,              -- last committed op
  settings jsonb not null default '{}',       -- grid size, snap on, background (small, validated)
  created_at, updated_at, deleted_at)

fos_canvas_windows(
  id uuid pk,                                 -- client-generated (uuid v7)
  workspace_id uuid not null, space_id uuid not null,
  kind text not null check (kind in (...)),   -- §3.1 kinds
  shareable boolean generated always as (kind not in ('local_terminal','local_browser','settings',...)) stored,
  ref_type text, ref_id text,                 -- underlying resource; immutable after insert (trigger)
  x double precision, y double precision, w double precision, h double precision,
  z text not null,                            -- fractional index
  state text not null default 'normal',       -- normal | minimized | docked
  group_id uuid null, title text,
  props jsonb not null default '{}',          -- kind-specific, size-capped, schema-validated
  version bigint not null,                    -- seq of last change
  updated_by text, updated_at, deleted_at)    -- soft delete for undo/restore, purged after 30 days

fos_canvas_groups(id, workspace_id, space_id, name, z, version, ...)

fos_canvas_ops(
  workspace_id, space_id, seq bigint, op_id uuid, actor_kind text, actor_id text,
  change jsonb, at timestamptz,
  primary key (workspace_id, space_id, seq), unique (space_id, op_id))   -- idempotent replay

fos_canvas_viewports(workspace_id, space_id, user_id, x, y, zoom, updated_at)  -- personal, not an op

fos_share_links(...)       -- §3.2
fos_share_sessions(id, workspace_id, link_id, identity_kind anon|email|user, identity, display_name,
                   color, ip_hash, user_agent, created_at, last_seen_at, expires_at, revoked_at)
```

- Rows are the snapshot; the journal is for resume and audit, trimmed by a job (keep 7 days / 10,000 per space).
- Maximize is a camera move, so it is personal and not stored as layout.
- `props` holds only small kind settings (terminal font size, table view id, video id). Content lives in its own module tables, reached through `ref_type/ref_id` by the server.

### 5.3 Op protocol

```
client -> server   {t:"op", op_id, space, base_seq, ops:[{k:"win.set", id, p:{x,y}} | {k:"win.create", ...} | ...]}
server -> client   {t:"ack", op_id, seq}  |  {t:"reject", op_id, code, message}
server -> clients  {t:"ops", seq, op_id, actor, ops:[...]}
client -> server   {t:"pr", x, y, vp?, sel?, drag?:{id,x,y}}       // presence, throttled 20 Hz
server -> client   {t:"pr", peers:[{cid, name, color, x, y, ...}]}  // 30 Hz tick, changed peers only
```

- Validation per op: role allows the kind (`viewer` none; `edit` set/move/resize/z/state/group; create/delete/rebind members only), scope allows the window, numbers finite and clamped, sizes within min/max, `z` length capped, `props` against the kind's schema, batch ≤ 100 ops.
- Client keeps pending values per `(window, property)`; incoming server values for a property with a pending local value are ignored until that op is acked or rejected (Figma [F1]). On reject, roll back that property.
- Contract: these messages go in `docs/founderos/openapi/canvas.yaml` as `x-ws-messages` (same pattern as `x-sse-events`), so the contract check covers them.

### 5.4 Share flow

1. Owner clicks Share (top bar) or a window's Share. Picks scope, role, expiry, identity. Server mints, returns the link once.
2. Guest opens `/s#token`. The page (its own small bundle: canvas engine + allowed window renderers only, no owner modules) POSTs the token, gets `fos_guest`, strips the fragment, asks for a name or email code if required.
3. Guest socket joins the room through `/api/v1/fos-share/ws`; the room registers it with its scope; projection applies to every frame.
4. Owner sees the guest's avatar and cursor; Sharing panel lists guests with Kick and Revoke.
5. Window content loads through `/api/v1/fos-share/windows/:wid/<kind-specific>` (thread messages, table rows, a signed video URL, a MIOSA view token), each resolved from the window row.

### 5.5 Phases

| Phase | Builds | Gate (must pass to move on) |
|---|---|---|
| C0 single-player canvas | engine (camera, frames, snapping, arrange, z, groups, LOD), window kinds rendering, REST save of ops, viewports | perf bench §5.6 at 30 and 200 windows; snapping/arrange unit tests |
| C1 member multiplayer | Go room hub, ops + seq + journal, presence, resume, offline queue, Redis bus behind an interface | convergence fuzz; kill-and-restart durability test; load test at design point |
| C2 share: view, whole-space | tokens, redeem, guest sessions, identity by email code, projection, `fos_share` role + restrictive RLS, Sharing panel, audit, rate limits | tenancy + scope suites green; token never in logs; revoke ≤ 1 s |
| C3 share: per-window + edit | window rooms/clipping, window-local cursors, per-kind guest content APIs (chat, table, video, desktop `view_only`, terminal mirror), edit role | sibling-window property test; XSS corpus; spend-gate guest test |
| C4 control | identified guests, approval, time box, owner-present rule, terminal input and desktop interact, keystroke audit | MIOSA revocation answered; control tests; **external pen test (Gate A W01-SEC-16) before any customer uses sharing** |
| C5 scale-out | two API instances, Redis on, shared limits | multi-instance load + chaos (Redis restart, instance kill, Postgres failover) |

### 5.6 Tests and benchmarks that prove "secure, not laggy, doesn't break"

**Secure**
- `tenancy_test.go` extended: `fos-share` routes discovered from the gin table; link from A gets 404 on B; window guest gets 404 on every sibling window id; view guest gets 403 on every edit op; guest cookie on a member route gets 401.
- Projection property test (Go `testing/quick` or rapid): random op/presence streams x random scopes; assert no frame mentions a non-scoped window id, title or ref, and no unknown event type passes.
- DB test: as `fos_share` with `app.share_window_id` set, raw `SELECT *` on each readable table returns only that window's rows; on every other table, permission denied.
- Token tests: hash at rest, constant-time compare, concurrent single-use redeem gives exactly one success, expired and revoked give 404, revoke closes sockets within 1 s.
- Log scan in `smoke.sh`: no `fos_sh_` string in API or Caddy logs after a scripted share session.
- XSS corpus on names, titles, chat, table cells, URLs; CSP violations fail the e2e test.
- WebSocket origin refusal for both canvas sockets (the smoke already does one).
- Control: no interact token without an approval row; auto-end on owner leave; audit row per keystroke batch.

**Not laggy** (production build, headless browser only; never a dev server, never a visible test browser)
- Playwright + Chrome trace scenario A: 30 windows (6 iframes, 8 terminals streaming 5 KB/s each, 2 videos, 1 MIOSA fake stream). Pan, zoom and drag for 20 s. Pass: p95 frame ≤ 20 ms, zero long tasks > 50 ms during interaction, renderer process count and memory recorded per build (regressions over 10% fail).
- Scenario B: 200 windows zoomed out to 0.15. Pass: ≥ 55 fps pan, LOD levels correct, no WebGL context-loss warnings.
- Go load test (custom Go client): 50 spaces x 10 clients x 20 Hz cursors + 2 ops/s each for 30 min on a 2 vCPU / 4 GB box. Pass: server-side fan-out p95 ≤ 30 ms, op ack p95 ≤ 250 ms, CPU ≤ 60%, no goroutine growth; 24 h soak with no memory growth.
- Latency telemetry in the app: socket ping RTT and cursor age (sender ts adjusted by measured clock offset) reported p50/p95 per session, so the targets in §4.2 are measured in real use.

**Doesn't break**
- Convergence fuzz: N simulated clients, random ops, random latency, drops, reconnects and offline periods; at quiescence every client equals the server rows. Replay test: rows rebuilt from an older snapshot + journal equal the live rows byte for byte (Figma's validation [F2]).
- Crash test: kill the API between op commit and fan-out, and between receive and commit; acked ops survive, unacked are retried idempotently by `op_id`.
- Slow consumer test: one client stops reading; others' latency unchanged; the slow one gets 4008 and resumes.
- Deploy test: restart during load; all clients back within 10 s, reconnects spread by jitter.
- Chaos at C5: Redis restart (presence blips, ops gap-filled), instance kill, Postgres restart.

---

## 6. Top risks

1. **Per-window leak through a side door.** The likely bug is not the socket but a content endpoint that accepts a resource id, a guest creating/rebinding a window, or presence revealing the owner's cursor outside the window. Mitigated by resolve-not-accept, immutable `ref_id`, members-only create, server-side cursor clipping, and the `fos_share` restrictive RLS role.
2. **Live control of machines.** A controlling guest can read anything in that machine's env and act as the owner there; MIOSA stream tokens go browser to MIOSA and may not be revocable before expiry (unverified). Control stays behind identity + approval + time box + no injected secrets, and waits on MIOSA's revocation answer.
3. **Client performance with many live surfaces.** Each cross-site iframe is roughly a tab's cost, WebGL contexts are capped, videos decode while tiny. Without the LOD controller and budgets the canvas will lag on an ordinary laptop; benchmark gates in C0 are the defence.
4. **Browser windows mostly can't be iframes.** Frame-blocking headers make "a browser on the canvas" either a paid MIOSA cloud browser (reliability: MIOSA's Agents & AI uptime was 90.8% over 90 days, `research/v3-miosa/FEATURES.md`) or an Electron-only local view that can't scale with the plane and can't be shared.
5. **Link leakage and over-broad defaults.** Whole-space links show a lot. Identity-required defaults, mandatory expiry, fragment tokens and a visible guest list are the controls; letting the owner downgrade to anonymous must be explicit and audited.
6. **Two desktop models drifting.** Upstream BusinessOS has its own `workspace_desktop_spaces` blob, presence hub and plan; FounderOS adding `fos_canvas_*` creates a second model. Decide once that FounderOS's canvas is `fos_canvas_*` and upstream's stays untouched (an upstream merge must not wire both into the web app).

Also watch: guest spend through agent prompts (off by default, spend gate), Redis pub/sub loss at scale-out (gap fill from the journal must be tested, not assumed), and the per-space sequence row as a hot spot if a space ever sees hundreds of ops per second (benchmark before C5).

## 7. Open decisions (defaults proposed)

| # | Question | Default |
|---|---|---|
| D-C1 | Custom engine vs tldraw licence | custom |
| D-C2 | Default identity for whole-space links | email code required |
| D-C3 | Can guests prompt agents | off; per-link opt-in with spend cap |
| D-C4 | Max link expiry | 30 days, no "never" |
| D-C5 | Desktop control for guests | after MIOSA confirms token revocation |
| D-C6 | Co-edited text windows (Yjs) | out of 2.2; plain LWW notes first |
| D-C7 | Migration range for canvas + sharing | coordinator assigns |
| D-C8 | Fate of upstream `workspace_desktop_spaces` in FounderOS | untouched, unused by `web/` |

---

## Sources

- [F1] Figma, "How Figma's multiplayer technology works": https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
- [F2] Figma, "Making multiplayer more reliable": https://www.figma.com/blog/making-multiplayer-more-reliable/
- [F3] Figma, "Rust in production at Figma": https://www.figma.com/blog/rust-in-production-at-figma/
- [F4] Figma, "LiveGraph: real-time data fetching at Figma": https://www.figma.com/blog/livegraph-real-time-data-fetching-at-figma/
- [F5] Figma Help, "Share files and prototypes": https://help.figma.com/hc/en-us/articles/360040531773-Share-files-and-prototypes
- [T1] tldraw, "tldraw sync": https://tldraw.dev/docs/sync
- [T2] tldraw, "Culling": https://tldraw.dev/sdk-features/culling
- [T3] tldraw, "Shapes": https://tldraw.dev/docs/shapes
- [T4] tldraw, "License": https://tldraw.dev/community/license
- [T5] tldraw, "Pricing": https://tldraw.dev/pricing
- [T6] Search summary citing tldraw's plans page and third-party reviews for the $6,000/year figure (not shown on the official page when fetched 2026-12-10): https://tldraw.dev/get-a-license/plans , https://www.doolpa.com/article/tldraw
- [T7] tldraw, "License update for the tldraw SDK" (2023, marked out of date): https://tldraw.dev/blog/license-update-for-the-tldraw-sdk
- [E1] Excalidraw, "End-to-end encryption in the browser": https://plus.excalidraw.com/blog/end-to-end-encryption
- [E2] Excalidraw, "Building Excalidraw's P2P collaboration feature": https://plus.excalidraw.com/blog/building-excalidraw-p2p-collaboration-feature
- [M1] Miro Engineering, "Reliable load testing with regards to unexpected nuances": https://medium.com/miro-engineering/reliable-load-testing-with-regards-to-unexpected-nuances-6f38c82196a5
- [L1] wzhudev, "Reverse engineering Linear's sync engine": https://github.com/wzhudev/reverse-linear-sync-engine
- [L2] Linear, "Scaling the Linear Sync Engine" (talk): https://linear.app/now/scaling-the-linear-sync-engine
- [LB1] Liveblocks, "Liveblocks Storage": https://liveblocks.io/docs/ready-made-features/multiplayer/sync-engine/liveblocks-storage
- [LB2] Liveblocks, `createClient` options (throttle, lostConnectionTimeout): https://liveblocks.io/docs/api-reference/liveblocks-client
- [LB3] Liveblocks, "Pricing": https://liveblocks.io/pricing
- [LB4] Liveblocks, "Open sourcing the Liveblocks sync engine and dev server": https://liveblocks.io/blog/open-sourcing-the-liveblocks-sync-engine-and-dev-server
- [LB5] Liveblocks changelog, week 8 2026: https://liveblocks.io/changelog/week-8-2026
- [Y1] Yjs docs, "Awareness": https://docs.yjs.dev/api/about-awareness
- [Y2] yjs/y-websocket: https://github.com/yjs/y-websocket
- [Y3] yjs/y-redis, now y/hub: https://github.com/yjs/y-redis
- [A1] Automerge, "Automerge 3": https://automerge.org/blog/automerge-3/
- [A2] automerge/automerge: https://github.com/automerge/automerge
- [P1] Cloudflare, "Cloudflare acquires PartyKit": https://blog.cloudflare.com/cloudflare-acquires-partykit
- [P2] Cloudflare, Durable Objects limits: https://developers.cloudflare.com/durable-objects/platform/limits/
- [P3] Cloudflare, Durable Objects WebSockets best practices: https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- [RF1] React Flow, "Performance": https://reactflow.dev/learn/advanced-use/performance
- [RF2] xyflow/xyflow: https://github.com/xyflow/xyflow
- [D1] Chrome for Developers, "Preserve state during DOM mutations with moveBefore()": https://developer.chrome.com/blog/movebefore-api
- [D2] Chromium, "Site Isolation": https://chromium.org/Home/chromium-security/site-isolation
- [D3] `@xterm/addon-webgl` README (context loss) and WebKit change on recycling contexts: https://www.npmjs.com/package/@xterm/addon-webgl , https://webkit.googlesource.com/WebKit/+/70e10861eb2fbd9d0862fd8702874c25ae5d8bfd%5E%21
- [D4] MDN, CSP `frame-ancestors`: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors
- [D5] MDN, `<iframe>`: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
- [D6] Electron, "Web embeds": https://www.electronjs.org/docs/latest/tutorial/web-embeds
- [W1] W3C, "Good practices for capability URLs": https://www.w3.org/TR/capability-urls/
- [PG1] PostgreSQL 16, `CREATE POLICY`: https://www.postgresql.org/docs/16/sql-createpolicy.html
- [R4] Redis, "Pub/Sub" (delivery semantics): https://redis.io/docs/latest/develop/pubsub/
- [C1] steveruizok/perfect-cursors: https://github.com/steveruizok/perfect-cursors
- [N1] Nielsen Norman Group, "Response Times: The 3 Important Limits": https://www.nngroup.com/articles/response-times-3-important-limits/

Repo files read: `SPEC.md` (§4, §6.2 to §6.8, §7.4), `docs/founderos/HOSTING.md`, `docs/founderos/HOSTING-MIOSA.md` (grep), `docs/architecture/BUSINESSOS-DESKTOPS-IMPLEMENTATION-PLAN.md`, `desktop/backend-go/internal/handlers/desktop_presence.go`, `desktop_spaces.go`, `routes_workspaces.go`, migration `138_workspace_desktop_spaces.sql`, `internal/terminal/websocket.go` (grep), `research/v3-miosa/MODEL.md` §1.6 and `FEATURES.md`.
