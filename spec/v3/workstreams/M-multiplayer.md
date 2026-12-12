# M Multiplayer and sharing

Version 1.1, written 2026-12-10 and revised 2026-12-11 against SPEC §12 (CR40 to CR59) and CONTRACTS v1.1. Part of FounderOS 2.2 (`spec/v3/SPEC.md`). Phases P1 (the commit core only), P4 (everything else) and P6 (the long runs and the handoff). Migrations 310 to 319. Decisions D40, D41, D42, D47, D48, D55; contracts K3, K4 and K5. Where this file and the SPEC or `CONTRACTS.md` disagree, those win and this file gets fixed.

Inputs: `research/v3-canvas/03-multiplayer-and-canvas.md` (the source for almost everything here), `spec/v3/SCAFFOLD.md` §3, `research/v3-miosa/ui/work-app.md` (MIOSA's "Share Space · Team can edit · 1 active" control), and the upstream presence hub `desktop/backend-go/internal/handlers/desktop_presence.go`, whose hygiene (4 KB cap, coordinate clamp, `sanitizePresenceLabel`) is ported and whose storage is not.

---

## 1. Purpose

**Brody's intent, in his words** (`research/v3-canvas/README.md`):
- "once this is hosted properly we need to make it so same as miosa there's a share link at the top so someone can be in my multiplayer workspace and i can see their mouse live clicking around."
- "it's a simple share link but we need to make sure it works is secure and doesn't break or isn't laggy."
- "each individual window i can also share so they can only see inside that window if i so choose."
- Ruling, 2026-12-10: build multiplayer in full, prove it locally (D41). 2.2 is not hosted (D40).

**What this workstream delivers:**
1. **Sync.** One authority per space inside the Go server. Ops get a sequence number and a journal row in the same transaction as the window rows, so an `ack` means durable and a reconnect resumes with nothing lost.
2. **Presence.** Live cursors, viewports, drags in flight, follow and away, at 20 Hz in and a 30 Hz tick out, clipped on the server to what each person may see.
3. **Share links.** A space or one window, with view, comment or edit. Capability tokens in the URL fragment, swapped once for a guest session. No guest control of terminals, desktops or browsers (D48).
4. **Isolation the client can't undo.** Separate guest routes, resolve-not-accept, a deny-by-default projection on every outbound byte, and a `fos_share` Postgres role under RESTRICTIVE RLS.
5. **The owner's controls.** A Share button in the top bar, Share in every window menu, and a Sharing panel with the live guest list, join source, Remove, Revoke and Revoke all.
6. **Proof on one machine.** A harness that drives 2 to 10 headless Chromium contexts through a local latency proxy and measures the SPEC §3.4 targets, plus a Go load test, a convergence fuzz, a byte-identical replay test, crash tests and a restart-jitter test.

**What it does not deliver:** hosting, multi-instance runs (the Redis bus is unit-tested only), the pen test, guest control, co-edited text, and sharing beyond loopback by default (`FOS_SHARE_REACH`, SPEC §8).

---

## 2. What M owns, and what it must not touch

**Owns** (paths from the repo root):

| Path | What |
|---|---|
| `desktop/backend-go/internal/founderos/canvassync/**` (new) | Op validation, the pure apply function, commit (seq, rows, journal in one tx), idempotency, resume, snapshot, retention job. The one commit path, landing in P1 (CR40) |
| `desktop/backend-go/internal/founderos/rooms/**` (new) | The room hub, connections and pumps, presence tick, clipping, the `Bus` interface with the in-process and Redis implementations, the `Limiter` interface, `rooms/loadtest/` (build tag `loadtest`) |
| `desktop/backend-go/internal/founderos/share/**` (new) | Links, tokens, redeem, identity by email code, guest sessions and `RequireShareSession`, the reach guard, the projection, guest routes and the kind resolver registry, comments, guest prompting, audit, share rate limits |
| `desktop/backend-go/internal/database/migrations/310_*.sql` to `319_*.sql` | 310 to 315 used, 316 to 319 held in reserve |
| `docs/founderos/openapi/share.yaml` (new) | Every `/api/v1/fos-share/**` and `/api/v1/fos/share/**` route, and the guest socket's `x-ws-messages` |
| `docs/founderos/openapi/canvas.yaml`, the `x-ws-messages` block and the comments paths only | The member socket's messages. C owns the REST paths in the same file |
| `web/src/sync/**` (new) | The sync client, the offline queue, the presence client, the cursor layer, follow, the video-sync relay API |
| `web/src/share/**` (new) | Share button, Share dialog, Sharing panel, comments drawer |
| `web/src/guest/**`, `web/s.html` (new) | The `/s` guest app: its own Vite entry |
| `web/tests/mp/**` (new, except V's `video-sync.mp.spec.ts`), `web/tests/e2e/share-*.spec.ts`, `web/tests/e2e/sharing-panel.spec.ts`, `web/tests/unit/share-bundle.test.ts` | The multi-browser harness, its specs and the bundle check. The `mp` project runs every `web/tests/**/*.mp.spec.ts`, so other workstreams keep their multi-browser specs in their own folders |
| `scripts/fos/mp/**` (new) | `latency-proxy.mjs` (Node `net`, no dependencies) and `run-mp.sh` |
| `contracts/conformance/src/k3-sync.ts`, `k4-presence.ts`, `k5-share.ts` | The behavioural K3, K4 and K5 checks. S writes `k5-share-sec.ts` (CR56) |

S's `s22_*_test.go` files inside `canvassync`, `rooms` and `share` are S's (CR56).

**Declared touches outside these folders** (each small, named so parallel agents can see them):

| File | The change, and nothing else |
|---|---|
| `web/vite.config.ts` | Add `s: 's.html'` to `build.rollupOptions.input` (M-41) |
| `web/playwright.config.ts` | Add the `mp` project: production build served by the Go server, headless, workers 1, `testMatch: **/*.mp.spec.ts` (M-44) |
| `desktop/backend-go/internal/founderos/webserve/**` | Serve `/s` from `s.html` with `Referrer-Policy: no-referrer` and the existing CSP |
| `desktop/backend-go/internal/founderos/founderos.go` | Mount the `rooms`, `canvassync` and `share` routes and the retention job |
| `scripts/fos/db-roles` | Create the `fos_share` NOLOGIN role and grant it to `fos_app` with SET and without INHERIT (SPEC CR48) |
| `.env.example`, `SETUP.md` | `FOS_SHARE_REACH`, `FOS_SHARE_UNREVIEWED_OK`, `FOS_SHARE_EMAIL` |

**Must not touch:**
- `web/src/canvas/**` and `internal/founderos/canvas/**` (C). M plugs in through C's public client API (C §3.9): `registerOverlay`, the top-bar Share slot, `registerWindowMenuItem`, `onDrag` and the camera store. A missing slot is a request to C, not a local edit.
- Upstream `internal/handlers/desktop_presence.go`, `desktop_spaces.go` and the `workspace_desktop_spaces` table (D47). Read only.
- `contracts/**/*.json` schemas and `CONTRACTS.md` (coordinator; changes go through §8 below).
- `internal/founderos/platform/**`. M calls `WithWorkspaceTx`, `Spend.Reserve`, `Spend.Settle` and the job policies as they are.
- V's player, timecoded notes and drift logic. M only relays `play` frames.
- S's suites (§7.2). The kit files in `web/src/components/ui/**`.

---

## 3. Sync design

### 3.1 The commit path (one path for everyone)
- **`canvassync.Commit(ctx, space, actor, op_id, base_seq, ops) (seq, error)`** is the only writer of `fos_canvas_windows`, `fos_canvas_groups` and `fos_canvas_spaces.name/settings`. C's single-user REST save (P1), the room (P4) and A's dispatch `win.create` by the system actor (P3) all call it. Two write paths would drift, so this lands in P1.
- **In one transaction:** validate every op (§3.2), `UPDATE fos_canvas_spaces SET seq = seq + 1 WHERE id = $1 RETURNING seq`, apply the ops through the pure `Apply` function, write each touched row with `version = seq`, insert one `fos_canvas_ops` row, commit. The batch is atomic: one bad op rejects the whole batch and writes nothing.
- **`ack` after commit, never before.** Fan-out to the bus runs in `platform.AfterCommit`.
- **Group commit** in the room: batches that arrive within 5 ms, up to 32, share one transaction. Each still gets its own seq, in arrival order.
- **Idempotency:** `unique (space_id, op_id)` on the journal. A repeat inside retention returns the original `{ack, op_id, seq}`. Concurrent duplicates serialise on the unique index; the loser reads the winner's row.

### 3.2 Validation (K3)
| Check | Rule |
|---|---|
| Batch | 1 to 100 ops, frame ≤ 16 KB (CR60) (C→S) |
| Role | `view`: no ops. `comment`: no ops. `edit` guest: `win.set` with `rect`, `z`, `state` only, on shareable windows in a space scope (Q-M-11). Members: all |
| Create, delete, restore, groups, `space.set` | Members and the system actor only |
| `ref`, `kind` | Never changed by `win.set`. `ref` set once at create |
| Numbers | Finite, clamped to ±1,000,000; `w`, `h` within the kind's min and max from C's registry (K2) |
| `z` | ≤ 64 chars, fractional-index alphabet only |
| `props` | ≤ 8 KB, valid against the kind's `props_schema` |
| `title` | ≤ 200 chars, control characters stripped |
| Scope | The window belongs to the space; for a guest, it is in their projection |
| Space full | A `win.create` over K1 `limits.max_windows` (250, CR52) is `conflict` with reason `space_full` |
| Kind | A `win.create` of a kind P's `modules.Reserved(kind)` reports reserved is `invalid` (K2, CP-P5); a `module` window's `ref` and `props.path` must pass P's `modules.ValidateWindow(ref, props)` |

Reject codes are `forbidden`, `invalid`, `not_found` and `conflict`, with the optional `reason` of the CONTRACTS error rules. A guest never learns whether an out-of-scope id exists: it gets `not_found`.

### 3.3 The room hub
- **One actor goroutine per active space** on this instance: `map[space_id]*Room` under a mutex. A room starts on the first join and stops 60 s after the last connection leaves.
- **The room's inbox** is a channel of capacity 1,024. Only the room goroutine touches room state: connections, presence, the dirty set.
- **Each connection** has a read pump and a write pump. The read pump enforces the 16 KB cap (CR60) (close 4400), schema validation of the frame type, and the token buckets (60 frames/s, 20 ops/s, burst ×2; over that, close 4009). The write pump drains a bounded queue of 256 durable frames plus one latest-only presence slot. A full durable queue closes the socket with 4008, and the client resumes from `last_seq`. The room never blocks on a slow socket.
- **Liveness:** ping every 15 s, pong deadline 30 s, write deadline 10 s. RTT from ping and pong is kept per connection and shown in the Sharing panel.
- **Shutdown:** on SIGTERM every socket gets close 4001. Clients reconnect after a uniform random 0 to 5 s.

### 3.4 Resume, snapshot, retention
- **`hello{last_seq}`.** If `last_seq` is within the journal and the gap is ≤ 2,000 ops, the server replays from the journal. Otherwise it sends a snapshot: the `welcome` carries the groups and the first windows, and `{t:"snap", part, of, windows}` frames carry the rest, each frame ≤ 256 KB (K3, CP-M-1).
- **Pending ops** are sent as ordinary `op` frames right after `welcome`, deduplicated by `op_id` (CP-M-2).
- **Gap detection:** a client that receives `ops` with `seq > last_seq + 1` sends `hello` again.
- **Retention job** (hourly, declared through `platform.JobPolicies`): deletes a journal row only when it is older than 7 days **and** outside the newest 10,000 for its space. It also purges email codes after 24 h and guest sessions 7 days after they end, and writes `link.expired` once per link that has passed `expires_at`.

### 3.5 The bus
```go
type Bus interface {
    PublishOps(ctx context.Context, space uuid.UUID, m OpsMsg) error
    PublishPresence(ctx context.Context, space uuid.UUID, m PresenceMsg) error
    PublishControl(ctx context.Context, m ControlMsg) error   // revoke, kick, expire
    Subscribe(space uuid.UUID, h Handler) (cancel func(), err error)
}
```
- **`inproc`** is the 2.2 implementation and the one every gate runs.
- **`redis`** (`github.com/redis/go-redis/v9`, already in `go.mod`) uses channels `fos:canvas:<space>`, `fos:presence:<space>` and `fos:share:control`. It is unit-tested against `miniredis` only, never run across instances (SPEC §10). Postgres stays the ordering authority, and a lost message is repaired by the gap rule in §3.4.
- **`Limiter`** follows the same shape: in-process token buckets in 2.2, a Redis version unit-tested only.

### 3.6 The web client (`web/src/sync/`)
- **Optimistic:** own ops apply in the same frame. While an op on `(window, property)` waits for its `ack`, incoming values for that property are ignored (Figma's rule). A `reject` rolls that property back and shows a toast with the reason.
- **Backoff:** 0.5 s doubling to 30 s with full jitter. Close 4001 waits a random 0 to 5 s; 4003 shows "Your access to this ended" and never reconnects; 4008 resumes at once.
- **Offline queue (members only):** IndexedDB database `fos-sync`, one store per space. Queued `win.set` ops coalesce per `(window, property)`, so the latest value wins. Caps: 1,000 ops or 7 days. Live windows show an honest "Offline" chip. The guest app never opens IndexedDB.
- **Drag as presence:** C's `onDrag` hook feeds the in-flight rect into `pr.drag` at the cursor rate, and C's engine commits one op on pointer-up.

---

## 4. Presence design (K4)

- **In:** clients send `pr` at most 20 Hz (50 ms throttle, coalesced) and a heartbeat every 15 s. The server drops presence frames over 20 Hz without closing, up to the 60 frames/s cap.
- **Out:** every 33 ms (30 Hz) the room builds one frame per recipient with only the peers that changed, after projection. A peer with no frame for 30 s is `away`; a closed connection sends `left`.
- **`vp`** rides in at most 10 frames a second (Q-M-6), enough for smooth follow. `sel`, `drag`, `focus` and `typing` ride as they change.
- **Clipping (server side, K4):**
  - A window-scoped guest sends `x,y` as `u,v` in 0..1. The server converts them to world coordinates through the window's current rect before members see them.
  - A member's cursor reaches a window-scoped guest only while it is inside that window, converted to `u,v`. Outside it, the guest gets `hidden: true` for that peer (CP-M-3) and nothing else. `vp`, `sel` and `drag` for other windows are never sent.
  - A space-scoped guest gets world coordinates, but `sel`, `drag` and `focus` naming a non-shareable window are stripped, and a cursor over a non-shareable window's rect is sent as `hidden: true`.
- **Drawing** (in C's overlay layer, under C's engine exception): cursors interpolate on a spline with one update of delay, hide after 3 s idle, and show the name in the peer's colour. Colours come from the peer tokens (L-M-3) by a hash of `cid`.
- **Follow:** click a face in the avatar stack. The camera mirrors that peer's `vp` with the motion curve, any pan or `Esc` stops it. Follow is client-side only.
- **Video sync:** the window's leader (its K1 `created_by`) sends `{t:"play", window_id, version, playing, pos_ms, rate, at}` frames (K4). `play` frames from anyone else are dropped. The server relays them to everyone whose scope includes that window and drops them for anyone else. V owns the player, the 250 ms drift rule and the `playbackRate` nudge.

---

## 5. Sharing design (K5)

### 5.1 Links
- **Mint** (`POST /api/v1/fos/share/links`, owner or admin): the server fills the defaults, checks them, stores `SHA-256(token)` only, and returns the token once.

  | Link | Identity | Expiry | Uses |
  |---|---|---|---|
  | Window, view or comment | Anonymous allowed | 7 days | Reusable |
  | Space, view or comment | Email code required | 7 days | Reusable |
  | Any `edit` | Email code required | 24 h | Reusable |

  - `expires_at` is required and at most 30 days out. There is no "never".
  - `role: "control"` is rejected with `invalid` (D48).
  - Downgrading a space or edit link to anonymous is allowed only with an explicit `require_identity: false` and writes a `link.created` audit row that says so.
  - `allow_prompting: true` needs `spend_cap_usd` between 0.01 and 25 (Q-M-5), else `invalid`.
  - A window link on a non-shareable kind is `invalid` ("Local terminals can't be shared"). So is one on `computer` or `browser_cloud` while CR57's token question is open.
- **Token:** `fos_sh_` plus 32 random bytes in base64url, from `crypto/rand`. Compared with `subtle.ConstantTimeCompare` on the hash.
- **URL:** `<origin>/s#<token>`.
- **List, revoke, revoke all:** `GET /links?space=`, `DELETE /links/{id}`, `POST /revoke-all {space_id}`. Revoking a link ends every session that came from it.

### 5.2 Redeem, identity, session
- **Redeem** runs the atomic `UPDATE ... SET use_count = use_count + 1 WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR use_count < max_uses) RETURNING ...`. Unknown, expired, revoked and used-up tokens all answer the same `404 not_found` body, and the handler pads to a fixed 50 ms floor so the timing class matches.
- **Email code:** 6 digits from `crypto/rand`, valid 10 minutes, 5 tries, at most 5 an hour per email. `allowed_emails` is checked before a code is made, and a refused email gets the same `202` as an allowed one.
  - `FOS_SHARE_EMAIL=log` (default, development only) writes one slog line with message `share.email_code` and the masked email and code (`a***@example.com`, `123456`). That is the one line S-SH-12's log scan allows under `log`, and it fails the scan under `smtp` (CR59). The guest page says "Ask the person who shared this for your code", which is the truth in this mode.
  - `FOS_SHARE_EMAIL=smtp` sends through a `Mailer` interface backed by upstream's SMTP settings. It is tested with a fake and never run in a 2.2 gate (CR59).
- **Name:** ≤ 40 chars after the ported `sanitizePresenceLabel` rules.
- **Cookie `fos_guest`:** 32 random bytes, hash stored; HttpOnly, `SameSite=Lax`, Secure except on loopback, paths `/api/v1/fos-share` and `/s`; lives the shorter of 12 h sliding and the link's expiry.
- **`RequireShareSession`** loads the session and its link on **every** HTTP request, with no cache (K5.6 says the next request is refused). It sets `ws_id` from the link row, never from a header, plus `share_id`, `scope`, `window_id` and `role`. A guest cookie on any member route gets `401` because member middleware never reads `fos_guest`.

### 5.3 Reach (`FOS_SHARE_REACH`, SPEC §8)
| `FOS_SHARE_REACH` | Allowed peers | Needs `FOS_SHARE_UNREVIEWED_OK=1` |
|---|---|---|
| `loopback` (default) | `127.0.0.0/8`, `::1` | no |
| `lan` | loopback, RFC 1918, `fc00::/7`, link-local | yes |
| `any` | all | yes |

- The guard runs on every `/s` and `/api/v1/fos-share/**` request and upgrade, not only redeem. A refusal is `403` with `code: forbidden, reason: share_reach` (K5.9).
- It reads the TCP peer (`r.RemoteAddr`) only. `X-Forwarded-For` and `Forwarded` are ignored, because 2.2 has no trusted proxy.
- In `loopback` mode the `Host` header must be `localhost`, `127.0.0.1` or `[::1]` with the server's port, which stops DNS rebinding.
- `lan` or `any` without `FOS_SHARE_UNREVIEWED_OK=1` stops the server at boot with a message naming both variables (CR47, run rule 6).
- The Share dialog states the reach in plain words: "This link works only on this computer."

### 5.4 Guest routes: resolve, never accept
- Guests use only `/api/v1/fos-share/**`: `GET /session` (CP-M-12), `GET /space`, `GET /windows/{id}/content`, `GET|POST /windows/{id}/comments`, `POST /windows/{id}/messages`, `POST /windows/{id}/actions` (CP-M-6), `WS /windows/{id}/term` (the `terminal_cloud` mirror, K5.5, P-T-4), `WS /ws`.
- A guest names a window id and nothing else. The server loads the window row, checks it is the scoped window (or shareable and in the scoped space, and not deleted), then reads `ref` itself.
- **The resolver registry:** `share.RegisterGuestResolver(kind, r GuestResolver)`, where `GuestResolver` has `Content(ctx, tx, win) (any, error)` and `Action(ctx, tx, win, action, args) error`, and, for a kind whose content is a socket, `Stream(ctx, win, conn) error`. The kind's owner registers it from its own package, so `share` imports none of them (S-SH-20):
  - C: `browser_embed`, `browser_cloud`, `computer`, `canvas_board`, `table`, `notes` (C-90)
  - B: `brain`, through `brain.GuestPayload` (CP-B-5)
  - A: `agent_chat`, `conductor`, `agents`
  - T: `terminal_cloud`, whose `Stream` serves `WS /windows/{id}/term` (T-40)
  - V: `video` (V-49)
  - P: `module` (P-24)
  - `widget`: none, because no widget is shareable in 2.2 (P §8)

  A kind without a resolver answers `not_found`. MIOSA view tokens are re-minted every 5 minutes (D55) and each expires within 300 s of minting (CR57); until MIOSA confirms it can mint one, `computer` and `browser_cloud` are omitted from guests.
- **Actions** are checked against the kind's `guest.edit` list (K2) and the link's role before the resolver runs.

### 5.5 Projection (deny by default)
- `share.Project(frame, scope) (out, ok)` is a pure function. Every outbound socket frame and every guest HTTP body passes it.
- Known frame types: `welcome`, `snap`, `ack`, `reject`, `ops`, `pr`, `left`, `play`, `comment`, `close`. Anything else returns `ok=false`.
- K6 and K7 events reach guests as `{t:"event", type, data}` frames on the guest socket, after the projection (CR61). M sends them; B and A register which events their windows allow (K5.5, K7).
- `ops`: drops every op whose subject is outside scope. A batch left empty is still delivered as `ops` with `ops: []`, so the guest's seq stays gap-free without learning what happened.
- A window-scoped guest sees the one window with `rect.x = rect.y = 0`, no `group_id`, and no other id, title or rect.
- Non-shareable windows are omitted entirely, never drawn blank.

### 5.6 The database role
- Guest transactions run through `share.WithShareTx`, which wraps `platform.WithWorkspaceTx` and adds `SET LOCAL ROLE fos_share`, `SET LOCAL app.share_space_id` and `SET LOCAL app.share_window_id` (empty for a space scope).
- `fos_share` gets `SELECT` on the canvas tables, `fos_canvas_comments`, and the content tables a resolver reads; `INSERT` on `fos_canvas_comments` only, for the guest comment route. Nothing else.
- Each of those tables gets a **RESTRICTIVE** policy `TO fos_share`. On canvas tables it limits rows to the scoped space and window and to `shareable` kinds. On content tables it allows a row only when a non-deleted, shareable window in scope has `ref_id` equal to that row's id. RLS applies inside the subquery too, so it is also limited.
- Writes a guest is allowed (an `edit` op, a comment, a message) run through the member-side services as the `guest` actor, after the role, scope and limit checks.

### 5.7 Comments and guest prompting
- **Comments:** a `comment` or `edit` guest, or any member, posts a comment on a window: body ≤ 2,000 chars, an optional anchor `{u,v}`. It reaches others as a `comment` frame (CP-M-5). On a `video` window the comment goes to V's timecoded notes through V's resolver, with anchor `{t_ms}` (Q-M-7).
- **Prompting** (`agent_chat` only), off unless the link has `allow_prompting`:
  - The route calls A's `agents.Service.PostGuestMessage` (A §3.12) after M's checks below, and answers with `spent_usd` and `cap_remaining_usd` (K5.5, CP-A7).
  - Needs an identified guest (Q-M-4), the `comment` role or higher, and at most 6 messages a minute per session.
  - In one transaction: `platform.Spend.Reserve` with the workspace's usual budgets, plus a check that `spent_cents + held_cents + estimate ≤ spend_cap_usd × 100` on the link. On settle, the link's `spent_cents` grows.
  - A message over the cap answers `403 forbidden` with reason `spend_cap`, and the chat says "This link's spending limit is used up."
  - Every prompt writes `guest.prompted` with its spend.

### 5.8 Audit and limits
- **Audit:** one `fos_share_audit` row per K5.8 event. `guest.edited` coalesces per guest per window per 60 s. `guest.left` fires 60 s after the last socket of a session closes. `ip_hash` is HMAC-SHA256 of the IP with a per-install key, truncated to 16 bytes. Owners and admins read it; it is append-only.
- **Limits:**

  | What | Limit |
  |---|---|
  | Redeem | 10 a minute per IP, 30 a minute per link; failed redeems per IP back off 1 s doubling to 60 s |
  | Email code | 5 an hour per email |
  | Socket | 60 frames/s, 20 ops/s, burst ×2, frame ≤ 16 KB (CR60) |
  | Room | 25 participants per space, 10 guests per link (CP-M-8) |
  | Guest messages | 6 a minute per session |

### 5.9 The `/s` guest app
- **Its own entry,** `web/s.html` to `web/src/guest/main.tsx`. Initial JS ≤ 120 KB gzip. Each kind renderer is a lazy chunk.
- **Allowed imports:** `web/src/canvas/**` (C's engine, frames and renderer slot; `web/src/modules/work/**` is not allowed), `web/src/sync/**`, the guest resolvers' renderers, and the kit. Any import from `web/src/modules/**` outside the renderer allowlist, or from `settings`, `connections`, `terminals`, `compute` or the harness code, fails the build check.
- **Order on load:**
  1. Read `location.hash`, then `history.replaceState(null, '', '/s')` before any network request.
  2. `POST /redeem`, then identity and name if needed.
  3. `GET /space`, then open `/ws`.
- A reload with no hash uses the existing cookie through `GET /session`. The page has `<meta name="referrer" content="no-referrer">`.

### 5.10 Owner UI
- **Share button** (C's top-bar slot), MIOSA's pattern drawn in Glass: "Share", an avatar stack of everyone present, a "Live" dot while any guest is connected, and "N active".
- **Share dialog:** scope (this space, or the window it was opened from), role, expiry, identity, allowed emails, max uses, prompting with its cap, an optional label, and the reach line. Create shows the link once with Copy and "You won't see this link again".
- **Window menu** (C's slot): "Share this window". On a non-shareable kind it is disabled with the reason.
- **Sharing panel** (a sheet from the Share button):
  - **Links:** label, scope, role, expiry, uses, last used, Revoke. Then Revoke all.
  - **People now:** face, name, identity (email or "Anonymous"), join source (the link's label, scope and role), joined, RTT, away, Remove, Remove and revoke link.
  - **Activity:** the newest 50 audit rows.
  - Empty states keep the layout.

---

## 6. Items

Go tests run in `desktop/backend-go`. A Go test named without a package is in `./internal/founderos/canvassync` for M-01 to M-06 and M-13, in `./internal/founderos/rooms` for M-07 to M-12, M-16 to M-19, M-22 and M-50 to M-52, and in `./internal/founderos/share` for M-23 to M-40, M-55 and M-56. "mp" is the Playwright project from M-44: production build, headless Chromium contexts, never a visible browser, never a dev server.

| ID | Item | Proof: named test | Phase |
|---|---|---|---|
| M-01 | Migration 310: `fos_canvas_ops` journal, `fos_canvas_spaces.seq` if C's 300 lacks it, tenancy seed | `TestMigration310Journal`; tenancy suite seed row | P1 |
| M-02 | `canvassync.Commit`: validate, next seq, rows, journal, one tx; ack only after commit; batch atomic | `go test ./internal/founderos/canvassync -run 'TestCommitAssignsNextSeq\|TestCommitBatchAtomic\|TestCommitJournalSameTx\|TestAckAfterCommit'` | P1 |
| M-03 | Validation table of §3.2 | `TestValidateOpMatrix` (role × op × scope, non-finite, clamp, min and max, `z` 65 chars, props 8 KB + 1, `ref` change, `kind` change, 101 ops, the 251st window with `space_full`, a reserved kind, a `module` path outside its module) | P1 |
| M-04 | Idempotent `op_id`, including concurrent duplicates | `TestDuplicateOpIDReturnsOriginalAck`, `TestConcurrentDuplicateOpID` (20 goroutines, one journal row) | P1 |
| M-05 | Pure `Apply(rows, ops)` shared by commit and replay | `TestReplayByteIdentical`: rows at seq S plus the journal to N equal the live rows at N as canonical JSON, over 1,000 seeded op streams | P1 |
| M-06 | C's REST save and A's system `win.create` go through `Commit` (no second writer) | `TestNoDirectWindowWrites`: a static scan finds no `INSERT\|UPDATE fos_canvas_windows` outside `canvassync` | P1 |
| M-07 | Room hub: one actor per active space, stops 60 s after the last leave | `TestHubOneRoomPerSpace`, `TestRoomStopsAfterIdle` (fake clock), `TestHubNoGoroutineLeak` (`runtime.NumGoroutine` back to baseline after 1,000 joins and leaves) | P4 |
| M-08 | Pumps: 16 KB cap (CR60), frame schema, token buckets, ping 15 s, pong 30 s, write deadline 10 s | `TestFrameOver16KBCloses4400`, `TestUnknownClientFrameCloses4400`, `TestFrameRate4009`, `TestOpRate4009`, `TestPongTimeout` | P4 |
| M-09 | Slow consumer: queue 256, presence latest-only, overflow 4008, room unaffected | `TestSlowConsumer4008`: one client stops reading; the other 9 clients' fan-out p95 stays within 10% of the baseline run; the slow client resumes with no lost op | P4 |
| M-10 | Member socket `GET /api/v1/fos/canvas/{space_id}/ws`: session auth, origin check | `TestMemberWSRequiresSession`, `TestMemberWSForeignOriginRefused`, `TestMemberWSOtherWorkspace404` | P4 |
| M-11 | Group commit: ≤ 32 batches or 5 ms per tx, contiguous seqs, acks in order | `TestGroupCommitOrder`; `BenchmarkCommitGroup` logged to `BUILD-LOG.md` | P4 |
| M-12 | Resume: replay ≤ 2,000 ops, else chunked snapshot; pending after welcome; gap refill | `TestResumeReplay`, `TestResumeSnapshotWhenTrimmed`, `TestSnapshotPartsUnder256KB` (200 windows with 8 KB props), `TestPendingDedupedAfterWelcome`, `TestGapRefillAfterDroppedOps` | P4 |
| M-13 | Retention job: 7 days and 10,000 rule, code and session purge, `link.expired` once | `TestRetentionKeepsSevenDaysOrTenThousand`, `TestRetentionPurgesCodesAndSessions`, `TestLinkExpiredAuditOnce` | P4 |
| M-14 | Web sync client: optimistic, pending-property ignore, rollback, backoff, close codes | vitest `web/src/sync/client.test.ts` (`ignores echo while pending`, `rolls back on reject`, `gap sends hello`, `4001 waits 0 to 5 s`, `4003 never reconnects`, `backoff full jitter caps at 30 s`) | P4 |
| M-15 | Offline queue in IndexedDB, members only, coalesced, 1,000 ops or 7 days, honest Offline chip | `web/tests/mp/offline-queue.mp.spec.ts` (go offline, 50 moves, back online, server rows match, one op per window property); `web/tests/mp/guest-no-offline.mp.spec.ts` (`indexedDB.databases()` is empty in the guest context) | P4 |
| M-16 | `Bus` interface and the in-process bus | `TestInprocBusFanout`, `TestInprocBusControlKill` | P4 |
| M-17 | Redis bus, unit-tested only | `TestRedisBusPublishSubscribe` and `TestRedisBusLostMessageGapFill` on `miniredis` | P4 |
| M-18 | Presence: 20 Hz in, 30 Hz tick, changed peers only, away 30 s, `left`, `vp` ≤ 10 Hz | `TestPresenceInboundCap20Hz`, `TestPresenceTick30Hz`, `TestPresenceChangedOnly`, `TestAwayAfter30s`, `TestLeftOnClose` | P4 |
| M-19 | Presence clipping by scope, `u,v` conversion both ways, `hidden` | `TestPresenceClipWindowScope`, `TestPresenceClipSpaceGuestNonShareable`, `TestGuestUVToWorld` | P4 |
| M-20 | Cursor layer, spline, 3 s idle hide, follow, `Esc` stops | vitest `web/src/sync/presence/spline.test.ts`; `web/tests/mp/presence.mp.spec.ts` (`follow mirrors viewport`, `Esc stops follow`, `away shows after 30 s` with a clock hook) | P4 |
| M-21 | Drag travels as presence; one op on pointer-up | `web/tests/mp/drag-presence.mp.spec.ts`: the remote sees ≥ 15 intermediate positions in a 1 s drag; the journal gains exactly 1 row | P4 |
| M-22 | Video `play` relay from the leader only, clipped by scope | `TestPlayOnlyFromLeader`, `TestPlayClippedToScope` | P4 |
| M-23 | Migrations 311 to 313: links, sessions and codes, audit; tenancy seeds | `TestMigrations311To313`; tenancy suite seed rows | P4 |
| M-24 | Mint with the defaults table and its checks; token shown once | `go test ./internal/founderos/share -run 'TestMintDefaults\|TestMintRejectsControl\|TestMintExpiryMax30Days\|TestMintPromptingNeedsCap\|TestMintNonShareableKind\|TestTokenFormatAndHashOnly'` | P4 |
| M-25 | List, revoke one, revoke all; revoking ends sessions | `TestListLinks`, `TestRevokeLinkEndsSessions`, `TestRevokeAll` | P4 |
| M-26 | Redeem: uniform 404 and timing floor; single use atomic | `TestRedeemUniform404` (4 failure kinds, identical bodies, every duration ≥ 50 ms), `TestRedeemSingleUseConcurrent` (50 goroutines, exactly 1 success) | P4 |
| M-27 | Email code: 6 digits, 10 min, 5 tries, 5 an hour, `allowed_emails`, `log` and `smtp` modes | `TestEmailCodeLifecycle`, `TestEmailCodeLogModeMasksEmail`, `TestAllowedEmailsSame202`, `TestSMTPModeUsesMailer` (fake) | P4 |
| M-28 | Display name sanitised, ≤ 40 | `TestGuestNameSanitised` (the upstream label cases plus bidi overrides and zero-width runs) | P4 |
| M-29 | `fos_guest` cookie and `RequireShareSession` on every request | `TestGuestCookieAttributes` (loopback and non-loopback), `TestGuestSessionSliding12hCappedByLink`, `TestRevokedSessionRefusedNextRequest` | P4 |
| M-30 | Guest routes resolve-not-accept; the resolver registry; no resolver means `not_found`; `WS /windows/{id}/term` hands off to the kind's `Stream` | `TestGuestContentResolvesRef`, `TestGuestKindWithoutResolver404`, `TestGuestTermRouteUsesStream` (a fake `terminal_cloud` resolver), `TestGuestRoutesTakeOnlyWindowID` (walks the gin table and `share.yaml`: no guest path or body has an id field other than the window id) | P4 |
| M-31 | `share.Project`, deny by default | `TestProjectUnknownTypeDropped`, `TestProjectWindowScopeAtOrigin`, `TestProjectEmptyOpsKeepsSeq`, `TestProjectOmitsNonShareable` | P4 |
| M-32 | Guest socket `/api/v1/fos-share/ws` joins the room with its scope | `TestGuestWSJoinsWithScope`, `TestGuestWSForeignOriginRefused` | P4 |
| M-33 | Revocation: bus kill ≤ 1 s, 5 s safety poll per room, expiry timers | `TestRevokeClosesSocketWithin1s`, `TestRevokePollWhenBusDrops` (≤ 5 s), `TestExpiryClosesSocket` | P4 |
| M-34 | Migration 315: `fos_share` grants and RESTRICTIVE policies; `WithShareTx` | `TestWithShareTxSetsRoleAndScope`, `TestShareRolePoliciesExist` (lists `pg_policies` for each table in §7.1). The attack suite is S's | P4 |
| M-35 | Reach guard with the `FOS_SHARE_REACH` matrix, header refusal, Host check, boot refusal | `TestShareReachMatrix` (3 modes × 6 peer addresses × unreviewed on and off), `TestShareReachIgnoresForwardedFor`, `TestShareReachHostAllowlist`, `TestShareReachBootRefusal` | P4 |
| M-36 | Guest edit ops (space scope: `rect`, `z`, `state`) and `actions` checked against K2 | `TestGuestEditOpsSpaceScope`, `TestGuestWindowScopeNoWinSet`, `TestGuestActionNotInKindList403` | P4 |
| M-37 | Migration 314 and comments: routes, role matrix, `comment` frame, video goes to V | `TestCommentsRoleMatrix`, `TestCommentFrameProjected`, `TestVideoCommentDelegates` (against a fake `video` resolver in P4; V-50 runs it against V's real resolver in P5); `web/tests/mp/comments.mp.spec.ts` | P4 |
| M-38 | Guest prompting: off by default, identified only, 6 a minute, per-link cap through the spend gate, the call to A's `PostGuestMessage` (a fake in these Go tests; A-34 tests the real one) | `TestGuestPromptOffByDefault`, `TestGuestPromptNeedsIdentity`, `TestGuestPromptSpendCap` (the cap is never exceeded across 20 concurrent prompts), `TestGuestPromptAudit` | P4 |
| M-39 | Audit rows for every K5.8 event, coalescing, `ip_hash` keyed | `TestAuditEveryEvent` (a scripted session emits each of the 10 types once, in order), `TestGuestEditedCoalesced60s`, `TestIPHashKeyed` | P4 |
| M-40 | Rate limits of §5.8 through `Limiter` | `TestShareRateLimits`, `TestFailedRedeemBackoff`, `TestParticipantCap25`, `TestGuestsPerLinkCap10` | P4 |
| M-41 | `/s` app: own entry, ≤ 120 KB gzip initial, import allowlist, fragment stripped first, no-referrer | vitest `web/tests/unit/share-bundle.test.ts` (reads the Rollup manifest); `web/tests/mp/guest-entry.mp.spec.ts` (the request log of the guest context contains no `fos_sh_`, and the URL is `/s` before the first request) | P4 |
| M-42 | Share button, Share dialog, window-menu Share with the disabled reason | `web/tests/e2e/share-dialog.spec.ts` (`defaults per scope`, `link shown once`, `control not offered`, `local terminal disabled with reason`, `reach line`) | P4 |
| M-43 | Sharing panel: links, people now with join source and RTT, Remove, Revoke, Revoke all, activity | `web/tests/e2e/sharing-panel.spec.ts` (`guest appears within 1 s`, `remove ends session`, `revoke all`, `empty keeps layout`) | P4 |
| M-44 | The harness: `latency-proxy.mjs` (20 ms each way, ±5 ms jitter), the `mp` project, N contexts, `window.__mpStats` (test builds only) | `web/tests/mp/harness.mp.spec.ts` (measured proxy RTT is 40 ± 6 ms at p50); `share-bundle.test.ts` also asserts `__mpStats` is absent from a build without `VITE_FOS_TEST_HOOKS` | P4 |
| M-45 | Cursor glass-to-glass p95 ≤ 150 ms at N = 2, 5 and 10 | `web/tests/mp/cursor-latency.mp.spec.ts`: the sender moves along a path with unique coordinates; latency is from the sender's `pointermove` timestamp to the receiver's rAF that paints that point (one machine, one clock) | P4 |
| M-46 | Op ack p95 ≤ 250 ms; remote visible p95 ≤ 300 ms | `web/tests/mp/op-ack.mp.spec.ts` (10 contexts, 2 ops/s each, 60 s) | P4 |
| M-47 | Browser convergence | `web/tests/mp/convergence.mp.spec.ts`: 10 contexts, random ops for 60 s, two contexts dropped and reconnected; at quiescence every store equals the server rows | P4 |
| M-48 | Revocation ≤ 1 s in the browser, space and window guests | `web/tests/mp/revocation.mp.spec.ts`: from the `DELETE` response to the guest's `close` event (4003), p95 over 20 runs ≤ 1,000 ms | P4 |
| M-49 | Window share end to end | `web/tests/mp/window-share.mp.spec.ts`: the guest DOM has one window at the origin; the owner's cursor appears only while inside it; no other window id is in any frame the guest received | P4 |
| M-50 | Go convergence fuzz | `FuzzConvergence` plus `TestConvergenceSeeds` (500 seeded runs in the gate: 3 to 12 clients, latency 0 to 200 ms, 5% drops, reconnects, offline spells, at quiescence all equal the rows) | P4 |
| M-51 | Crash tests on a subprocess server | `TestCrashAfterCommitBeforeFanout` (acked op present after restart), `TestCrashBeforeCommit` (unacked op retried once by `op_id`, one journal row) | P4 |
| M-52 | Restart jitter | `TestRestartJitter`: 200 clients get 4001; all back within 10 s; no 500 ms bucket holds more than 20% of reconnects | P4 |
| M-53 | Go load test at the design point | `go test -tags loadtest ./internal/founderos/rooms/loadtest -run TestDesignPoint -args -duration=10m` with `GOMAXPROCS=2`: 50 spaces × 10 clients × 20 Hz cursors + 2 ops/s each; fan-out p95 ≤ 30 ms, ack p95 ≤ 250 ms, CPU ≤ 60% of 2 cores, goroutines and heap flat over the last 5 minutes | P4 |
| M-54 | Conformance K3, K4, K5 behavioural modules | `contracts/conformance/src/k3-sync.ts`, `k4-presence.ts`, `k5-share.ts` green against a fresh local server in `conformance-report.json` | P4 |
| M-55 | Contract fragments and drift | `TestMShapes`; `scripts/fos/contract-check` with no drift between `share.yaml`/`canvas.yaml` `x-ws-messages` and `contracts/ws/*.json` | P4 |
| M-56 | Roles, tenancy, route firewall for every M route | `TestMRoleMatrix` (owner and admin mint and revoke, members read links, guests only `fos-share`); `go test ./cmd/server -run TestMountedRoutesMatchAllowList` (every M route on the allow-list, S-SH-01) | P4 |
| M-57 | The long runs: the load test for 30 minutes, and one 2-hour browser soak with 10 guests and 20 windows | M-53 with `-duration=30m`; `web/tests/mp/soak.mp.spec.ts` (`FOS_MP_SOAK=2h`), with heap, goroutines and p95s written to `BUILD-REPORT-2.2.md` | P6 |
| M-58 | Handoff: the multiplayer section of `HANDOFF-2.2.md` (adoption order, env, close codes, how to run K3 to K5), and M's input to S's pen-test scope | `scripts/fos/mp/handoff-check.mjs`: every M env var, route, close code and conformance command named in this file appears in the handoff | P6 |

**Count:** 58 items, M-01 to M-58. M-01 to M-06 land in P1. M-57 and M-58 are P6. The rest are P4.

---

## 7. Data and migrations

### 7.1 Tables
Every table: RLS forced through `fos_apply_tenancy`, `workspace_id` first in every key, a tenancy seed row.

**310 `310_fos_canvas_ops.sql`** (P1)
```sql
ALTER TABLE fos_canvas_spaces ADD COLUMN IF NOT EXISTS seq bigint NOT NULL DEFAULT 0;   -- no-op if C's 300 has it
CREATE TABLE IF NOT EXISTS fos_canvas_ops (
    workspace_id uuid   NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    space_id     uuid   NOT NULL REFERENCES fos_canvas_spaces(id) ON DELETE CASCADE,
    seq          bigint NOT NULL,
    op_id        uuid   NOT NULL,
    actor_kind   text   NOT NULL CHECK (actor_kind IN ('member','guest','agent','system')),
    actor_id     text   NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    ops          jsonb  NOT NULL,                       -- the validated, clamped batch
    at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, space_id, seq),
    UNIQUE (space_id, op_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_canvas_ops_at ON fos_canvas_ops (workspace_id, space_id, at);
SELECT fos_apply_tenancy('fos_canvas_ops');
```

**311 `311_fos_share_links.sql`**: `fos_share_links(id, workspace_id, space_id, window_id NULL, scope CHECK (space|window), role CHECK (view|comment|edit), label ≤ 60, token_hash bytea UNIQUE, expires_at NOT NULL CHECK (expires_at <= created_at + interval '30 days'), max_uses NULL, use_count, max_guests DEFAULT 10, require_identity, allowed_emails text[], allow_prompting, spend_cap_cents CHECK (allow_prompting = false OR spend_cap_cents BETWEEN 1 AND 2500), spent_cents, held_cents, created_by, created_at, revoked_at, last_used_at)`, plus `CHECK ((scope = 'window') = (window_id IS NOT NULL))`.

**312 `312_fos_share_sessions.sql`**: `fos_share_sessions(id, workspace_id, link_id, cookie_hash UNIQUE, identity_kind CHECK (anon|email|user), identity, display_name ≤ 40, color_index, ip_hash, user_agent ≤ 300, created_at, last_seen_at, expires_at, ended_at, end_reason CHECK (left|removed|revoked|expired))` and `fos_share_email_codes(id, workspace_id, session_id, email, code_hash, tries, expires_at, used_at, created_at)`.

**313 `313_fos_share_audit.sql`**: `fos_share_audit(id bigserial, workspace_id, at, space_id, link_id NULL, session_id NULL, type CHECK (the 10 K5.8 types), identity, ip_hash, user_agent, detail jsonb ≤ 4 KB)`, append-only by trigger, as `fos_activity` is. It is its own table because `fos_activity`'s `actor_kind` and `topic` checks (migration 167) allow no guest and no share topic. A summary still goes to the workspace stream (CP-M-10).

**314 `314_fos_canvas_comments.sql`**: `fos_canvas_comments(id, workspace_id, space_id, window_id, anchor jsonb NULL, body CHECK (length BETWEEN 1 AND 2000), author_kind, author_id, author_name, created_at, resolved_at, deleted_at)`.

**315 `315_fos_share_role.sql`**: creates `fos_share` NOLOGIN if missing (or fails with "run scripts/fos/db-roles"); `GRANT fos_share TO fos_app WITH INHERIT FALSE, SET TRUE`; `GRANT SELECT` as in §5.6; RESTRICTIVE policies `TO fos_share` on `fos_canvas_spaces`, `fos_canvas_windows`, `fos_canvas_groups`, `fos_canvas_comments`, and on C's content tables (`fos_canvas_notes`, `fos_canvas_note_blocks`, `fos_canvas_boards`, `fos_canvas_board_items`; C §6). A workstream whose migration lands after 315 adds its own on this template (V's 343). Other content tables a resolver reads are named by their owning workstream (S checks the list).

**316 to 319:** reserved.

### 7.2 Who writes which security test
| Test | Writer |
|---|---|
| Protocol: validation, idempotency, seq, resume, close codes, rates, slow consumer, crash, jitter, fuzz, replay | M |
| Link lifecycle, defaults, uniform 404, single-use atomic, email code, cookie attributes, reach matrix | M |
| Revocation timing (Go and browser), presence clipping (functional), window-share end to end | M |
| The multi-browser harness and the Go load test | M |
| Tenancy suite for canvas and share routes (gin-table discovery, A versus B, sibling windows, view guest on edit routes, guest cookie on member routes) | S |
| Projection property test (random streams × random scopes) over `share.Project` | S |
| `fos_share` database test (raw `SELECT *` per table as the role; permission denied elsewhere; `RESET ROLE` lands on `fos_app`) | S |
| Token hash at rest, constant-time compare, log scan for `fos_sh_` | S |
| XSS corpus on names, titles, comments, chat, cells, URLs; origin refusal for both sockets; spend abuse; reach spoofing | S |
| Conformance: `k3-sync.ts`, `k4-presence.ts`, `k5-share.ts` (M); `k5-share-sec.ts` (S) | both |

---

## 8. Contract

### 8.1 Fragments
`docs/founderos/openapi/share.yaml`:
```yaml
/api/v1/fos/share/links:            { post: mint (owner|admin) -> {link, token, url}, get: list ?space= (member) }
/api/v1/fos/share/links/{id}:       { delete: revoke (owner|admin) -> 204 }
/api/v1/fos/share/revoke-all:       { post: {space_id} (owner|admin) -> {revoked: int} }
/api/v1/fos/share/guests:           { get: ?space= (member) -> [{session_id, name, identity, link:{id,label,scope,role}, joined_at, last_seen_at, rtt_ms, away}] }
/api/v1/fos/share/guests/{session_id}: { delete: remove (owner|admin) ?revoke_link=bool -> 204 }
/api/v1/fos/share/audit:            { get: ?space=&cursor=&limit=50 (owner|admin) }
/api/v1/fos-share/redeem:           { post: {token} -> {session:{id, needs_identity, name_required}} + Set-Cookie }
/api/v1/fos-share/identity:         { post: {email} -> 202 }
/api/v1/fos-share/identity/verify:  { post: {code} -> 200 }
/api/v1/fos-share/name:             { post: {display_name} -> 200 }
/api/v1/fos-share/session:          { get: -> {session, scope, role, allow_prompting} }          # CP-M-12
/api/v1/fos-share/space:            { get: projected K1 space }
/api/v1/fos-share/windows/{id}/content:  { get: per kind }
/api/v1/fos-share/windows/{id}/comments: { get, post }
/api/v1/fos-share/windows/{id}/messages: { post: allow_prompting only -> {message, spent_usd, cap_remaining_usd} }   # CP-A7
/api/v1/fos-share/windows/{id}/actions:  { post: {action, args} }                              # CP-M-6
/api/v1/fos-share/windows/{id}/term:     { get: upgrade; server frames snapshot, output, exit; any client frame but ping closes 4400 }   # P-T-4
/api/v1/fos-share/ws:               { get: upgrade; x-ws-messages mirror contracts/ws/canvas-*.json }
```
`canvas.yaml` gains the member socket's `x-ws-messages` and `GET|POST /api/v1/fos/canvas/{space_id}/windows/{id}/comments`.

### 8.2 K sections M builds to
K3 (all), K4 (all), K5 (all), K1 (the op targets) and K2 (`shareable`, `guest`, min and max) as read from C.

### 8.3 Contract proposals (outcomes)
| # | Proposal | Outcome |
|---|---|---|
| CP-M-1 | K3: the 4 KB cap is C→S only; S→C frames ≤ 256 KB; a large snapshot splits across frames | Accepted, merged in CONTRACTS v1.1 K3, as `welcome` followed by `{t:"snap", part, of, windows}` frames. Build to K3's shape, not the proposal's |
| CP-M-2 | K3: pending batches go as `op` frames after `welcome`, deduplicated by `op_id` | Accepted, merged in CONTRACTS v1.1 K3 |
| CP-M-3 | K4: optional peer field `hidden: true` outside the recipient's scope | Accepted, merged in CONTRACTS v1.1 K4 |
| CP-M-4 | K4: video sync as its own `play` frame, filtered by window id | Accepted, merged in CONTRACTS v1.1 K4 (with `version`, CP-V-5) |
| CP-M-5 | K3/K5: S→C `{t:"comment", window_id, comment}`, projected like `ops` | Accepted, merged in CONTRACTS v1.1 K3 |
| CP-M-6 | K5.5: `POST /windows/{id}/actions {action, args}` for K2 guest edit actions | Accepted, merged in CONTRACTS v1.1 K5.5 |
| CP-M-7 | K3: window-scoped guests never send `win.set` | Accepted, merged in CONTRACTS v1.1 K3 |
| CP-M-8 | K5.1: optional `label ≤ 60` and `max_guests` (default 10) | Accepted, merged in CONTRACTS v1.1 K5.1 and K5.3 (a link over `max_guests` answers `409 conflict`) |
| CP-M-9 | Errors: optional `reason`; `share_reach` becomes `code: forbidden, reason: share_reach` | Accepted, merged in the CONTRACTS v1.1 error rules and K5.9 |
| CP-M-10 | Platform (not K): topic `canvas` on the workspace stream for coarse events (`share.revoked`, `space.renamed`) | Not a contract section, so not in CONTRACTS. C's `canvas` event (C-82, P1) is that topic, and M adds its coarse events to it in P4 |
| CP-M-11 | K4: the `vp` rate (≤ 10 Hz) and the client-side 3 s idle hide | Accepted, merged in CONTRACTS v1.1 K4 |
| CP-M-12 | K5.3: `GET /api/v1/fos-share/session` | Accepted, merged in CONTRACTS v1.1 K5.3 |

---

## 9. Library requests (FounderOS Glass)

Logged in `BLOCKERS.md` until they land. Each blocks only the item named, and each has a fallback that keeps the item testable.
- **L-M-1 `avatar-stack`.** Overlapping avatars with a live ring, a "+N" overflow, and a click target per face (for follow). Fallback: a row of kit `avatar` at `xs` with a text count. Blocks M-42's snapshot only.
- **L-M-2 `copy-once-field`.** A read-only value with Copy and a "You won't see this again" line, in the kit's field style. Fallback: `input` read-only plus `button`. Blocks M-42's snapshot only.
- **L-M-3 Peer colours.** 12 categorical tokens, `--g-peer-1` to `--g-peer-12`, each at least 3:1 against the canvas ground in both modes, for cursors and faces. Fallback: the kit's `--g-cat-*` tokens repeating, with the repeat logged. Blocks M-20's 12-peer snapshot only.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| A side door leaks a sibling window (a content route taking a resource id, a rebind, a cursor outside the window) | Resolve-not-accept with M-30's route scan, immutable `ref`, members-only create, server-side clipping, `fos_share` RESTRICTIVE RLS, S's property test |
| The per-space seq row is a hot spot | Group commit (M-11); the load test (M-53) measures it at the design point before anyone scales out |
| Local proof hides network effects (loss, reordering, real RTT spread) | The proxy injects delay and jitter; the Go fuzz injects drops and reconnects; real-network behaviour is Muhammad's platform's job (D41) |
| Redis bus untested across instances | Unit tests on `miniredis`, the gap rule, and the 5 s revocation poll. Multi-instance is listed for Muhammad's platform in M-58 |
| MIOSA view streams can't be cut on revoke | View tokens re-minted every 5 minutes (D55), each expiring within 300 s; without such tokens the kinds aren't shared at all (CR57). The Sharing panel says "Desktop views end within 5 minutes" |
| The `/s` bundle grows by accident | M-41's size and import checks fail the build |

---

## 11. Open questions, with the defaults the build takes

| # | Question | Default |
|---|---|---|
| Q-M-1 | Who adds `fos_canvas_spaces.seq`? | C's 300 creates it; M's 310 adds it `IF NOT EXISTS`, so either order works |
| Q-M-2 | SPEC §3.1 names no web area for M | `web/src/sync/**`, `web/src/share/**`, `web/src/guest/**`, as in §2 |
| Q-M-3 | `scripts/fos/db-roles` says `fos_app` is "a member of no role". `SET LOCAL ROLE fos_share` needs membership | Grant `fos_share` to `fos_app` `WITH INHERIT FALSE, SET TRUE` (PostgreSQL 16+). `fos_share` has fewer rights than `fos_app`, so nothing climbs. Settled by CR48; S amends `TestRoleCatalog` |
| Q-M-4 | May anonymous guests prompt agents? | No. Prompting needs a verified email |
| Q-M-5 | The highest per-link spend cap | $25 |
| Q-M-6 | `vp` rate (the research said 2 Hz) | 10 Hz, so follow is smooth; it rides inside the 20 Hz `pr` budget |
| Q-M-7 | Where video comments live | V's timecoded notes, through V's resolver. Every other kind uses `fos_canvas_comments` |
| Q-M-8 | An anonymous guest who is removed can redeem the link again | Remove ends the session only. The panel also offers "Remove and revoke link" and says why |
| Q-M-9 | `FOS_SHARE_REACH=lan` or `any` without `FOS_SHARE_UNREVIEWED_OK=1` | The server refuses to start, naming both variables. Settled by CR47 |
| Q-M-10 | `FOS_SHARE_EMAIL=smtp`: no FounderOS mailer exists; only upstream's SMTP provider (`internal/services/background_jobs_worker.go`) | A `Mailer` interface over upstream's settings, tested with a fake, never run in a 2.2 gate. Settled by CR59 |
| Q-M-11 | Rect edits from window-scoped `edit` guests | Rejected (CP-M-7); they edit content only |
| Q-M-12 | When `guest.left` fires | 60 s after the session's last socket closes, so a reload isn't a leave |
