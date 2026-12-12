# W14 Mobile

Version 1.0, written 2026-11-23. Phase P8. Read with `spec/v2/SPEC.md`: where this file and the master disagree, the master wins, and where the master and `spec/NEXT-SPEC-NOTES.md` disagree, the notes win. Format follows `spec/modules/M06-compute.md`.

Paths are relative to `~/projects/FounderOS-2.0`. `bgo/` is `desktop/backend-go/`. Research references: R01 is `research/v2/01-gladOS-layouts.md` (phone captures `research/v2/captures/gladOS/*@390.png`), R04 is `research/v2/04-desktop-mobile-hosting.md`, R06 is `research/v2/06-security.md`.

---

## 1. Purpose and done

FounderOS on Brody's phone, as an installable web app on the same React app and kit (master D10):
- **Phone-first screens** for what a phone is for: approvals, chats, notifications, Home at a glance, Studio Watch and review, capturing ideas, the calendar and Compute status.
- **Everything else** reads well at phone width and is view-only.
- **The PWA:** an installable app with a service worker, offline reads, an offline queue for idea capture only, and Web Push through upstream's push service. Approvals finally create notifications.
- **Reach:** his phone reaches his Mac through Tailscale Serve until there's hosting (D14).

**Done when:**
- Every phone-first screen passes its layout, flicker and touch-target tests at 390 and 430 px, in both modes.
- Every other route renders at those widths with no horizontal scroll and sends no write request.
- The production build has zero Chromium installability errors, and Brody has installed it from Safari on his iPhone (a `BUILD-LOG.md` row).
- An approval requested on the Mac arrives as a push on the installed phone app. One tap opens it with its cost line, and one tap decides it.
- An idea captured offline sends exactly once on reconnect.
- No FounderOS code calls `/api/mobile/v1`.

### Brody's intent, in his words (NEXT-SPEC-NOTES §16, "important")

> - **Design for the phone first, not a squeezed desktop.** Every screen gets a phone layout made for one hand, touch and short sessions.
> - **What the phone is for.** Reading: these lead, and desktop-only work (Blueprint editing, big tables) can be view-only on a phone:
>   - approvals (one tap, with the cost line)
>   - chats with agents
>   - notifications
>   - Home at a glance (revenue, usage, what needs you)
>   - Studio review: Watch with notes at the playhead, as GladOS already did on phones (video on top, notes below, input pinned under the video)
>   - capturing ideas
>   - the calendar
>   - Compute status
> - **Form.** Recommendation: an installable web app (PWA) on the same React app and kit, with phone layouts, offline-tolerant reads and push notifications. A native app only if push or camera access needs it later. Upstream already has `/api/mobile/v1` routes to check first.
> - **Prerequisite:** a phone can't reach a server on Brody's Mac (`127.0.0.1`), so mobile needs the hosting decision (SPEC Q1), or a secure tunnel for personal use.
> - **Tests:** every phone layout is checked at 390 px and 430 px wide, in both modes, with the flicker test (§2) and touch targets of at least 44 px.

---

## 2. Sources

| What | Where | Used for |
|---|---|---|
| GladOS on phones | R01 §0 "Phones": at 390 the sidebar becomes a ~48 px icon rail, the content box is ~260 to 300 px, "GladOS has no phone-first layout; it squeezes". `home@390.png` (one long column, ~3,900 px); `chats@390.png` (the list fills the column, R01 §15); `studio-edit-DEMO-H2B1@390.png` (R01 §7: video, then the Revisions card with its add-note field above the list) | what not to copy, and the Watch order |
| Upstream mobile API | R04 §4.1; `bgo/internal/handlers/mobile*.go`; R06 F-07 (`mobile_chat.go:46-104, 108-138`) | why it isn't used |
| The PWA plan | R04 §4.2 | plugin, manifest, SW scope, offline reads and writes, push, iOS |
| Push today | `bgo/internal/services/webpush_service.go` (VAPID; `SendNotification` builds `url` from task, project and client entities only, `:197-213`, and sets `tag` to the notification type, `:183`); `notification_dispatcher.go:39` (`SetWebPushService`), `:72-74` (push respects per-type settings and quiet hours); `routes_notifications.go:30-36` (push routes mount only with VAPID keys); `config_load.go:123-125` (`VAPID_*`); `bgo/internal/founderos/usage/notify.go:27-35` (FounderOS's dispatcher is built with no push service, so FounderOS events never push today); `usage/service.go:539-560` (FounderOS writes `notifications` rows with `metadata.href`) | the push design |
| Approvals | `bgo/internal/founderos/platform/approvals.go:69-86` (`summary`, `estimate_cents`, `min_role`, `expires_at`), `:198` `Request`, `:278` `decide`, `:519` `PendingFor`, `:545` `Sweep`; `platform/handlers.go:17-21` (decide routes take `Idempotency-Key`); R04 §4.2 ("approvals don't create notifications today") | notify on request, clear on decision |
| Reach | R04 §4.3 (Tailscale Serve, Cloudflare Tunnel, hosted) | the recipe |
| Web today | `web/vite.config.ts` (no PWA; Vite `^7.3.8`); `web/src/modules/settings/api.ts:310-321` (push "set up" means upstream serves its VAPID key); `web/src/app/nav.ts`; `web/src/modules/studio/watch.tsx:58-59` ("a narrow window puts the video on top and the notes below, the composer under the video"); `desktop/src/preload/index.ts:641` (`window.fos`, present only in Electron) | starting points |

---

## 3. Ownership

### 3.1 W14 owns (creates or edits)

- **Web, new:**
  - `web/src/pwa/**`: SW registration, persister, outbox, push opt-in, manifest build;
  - `web/src/sw.ts`: the service worker;
  - `web/src/app/frame/phone/**`: the phone shell;
  - routes `web/src/app/routes/approvals/{index,$approvalId}.tsx`, `notifications.tsx`, `capture.tsx`, `n.$notificationId.tsx`;
  - `web/public/` icons from W02's asset (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `badge-72.png`).
- **Web, edits (P8, after the module screens are final):**
  - `web/vite.config.ts` (the plugin), `web/index.html` (manifest link, `theme-color`, `viewport-fit=cover`, apple-touch-icon);
  - a `phone/` folder inside each phone-first module (`web/src/modules/{home,chat,studio,compute}/phone/**`) and the one-line layout switch in those routes;
  - `data-fos-write` marks on write controls across modules (§4.2);
  - the push switches in `web/src/app/routes/settings/notifications.tsx`.
- **Go, new:**
  - `bgo/internal/founderos/notify/**`: one FounderOS notifier with push, approval notices and the notification target route;
  - `bgo/internal/founderos/notify/cmd/fos-vapid/main.go`;
  - `bgo/internal/founderos/phone/**`: the glance route.
- **Go, edits:**
  - `bgo/internal/founderos/usage/notify.go` (delegates to `notify`);
  - `bgo/internal/founderos/platform/approvals.go` (two hooks: on request, on settle);
  - `bgo/internal/founderos/founderos.go` (register).
- **Migrations:** `bgo/internal/database/migrations/275_fos_approval_notices.sql`. 276 to 279 stay reserved for W14.
- **Contract:** `docs/founderos/openapi/phone.yaml` (new).
- **Scripts and docs:** the push-key sync in `scripts/fos/dev.sh`; `scripts/fos/phone-check` (new); `Makefile` targets `fos-push-keys`, `fos-phone-check`; `.env.example`; `docs/founderos/PHONE.md` (new).
- **Tests:** `web/tests/e2e/phone/**`, `web/tests/e2e/pwa.spec.ts`, `web/tests/e2e/approvals.spec.ts`, `web/tests/e2e/mocks/w14.ts`, and the phone projects in `web/playwright.config.ts` (shared with W16; each adds its own projects).

### 3.2 W14 must not touch

- Upstream Go: `webpush_service.go`, `notification_dispatcher.go`, `mobile*.go`, `routes_infra.go`, `routes_notifications.go`, cookie and CSRF code. W14 changes no upstream file (§8).
- `desktop/**` (Electron). The PWA never runs there.
- Module behaviour owned elsewhere: W05's chat logic, W09's Watch, calendar and ideas API, W04's Home data, M06's actions. W14 adds phone layouts over them and asks for what it needs in "Needs".
- The kit (`web/src/components/ui/**`), the glass library repo, `glados-private`.

---

## 4. Design

### 4.1 What the phone does, and what it doesn't

| Phone-first (full use, layouts made for one hand) | Route at phone width |
|---|---|
| Home at a glance | `/` |
| Approvals | `/approvals`, `/approvals/$approvalId` (new; also used at desktop width as list plus detail) |
| Chats with agents | `/chat` (W05 keeps it as the place you talk to agents): list, then thread |
| Notifications | `/notifications` (new; desktop keeps the bell popover and gains this page) |
| Studio review and Watch | `/studio` leads with To review; `/studio/videos/$id` |
| Idea capture | `/capture` and the Capture sheet |
| Calendar | `/studio/calendar` as an agenda |
| Compute status | `/compute`, `/compute/$computerId` |

**Everything else is view-only** below 600 px: Blueprint, Brain, Skills, Content Lab, Funnel, Agents management, Connections, Usage, Settings except Notifications and Security, and the Studio Library, Queue and Footage.
- Each reads cleanly at phone width: tables become stacked cards, and wide canvases fit the width.
- Write controls aren't rendered, and one line says "Editing is on a larger screen."
- Compute's Desktop viewer, Terminal, Files and Editor (W13) are in this group.
- **Phone hooks other specs already define stay theirs:** the Brain graph below 600 px (W06-36) and the Skills tree (W07-21). W14 adds only the shell and the view-only rule around them.
- **One write stays on the phone:** W05's avatar picker, which W05 built as a 390 px drawer (W05-13). It is small, touch-first and owner-only.

### 4.2 The phone shell

**When it applies.** The viewport is under 600 CSS px and the page isn't in Electron (`window.fos` absent). Electron's minimum window size (W02) never reaches it, and tablets keep the desktop layout with W03's responsive fixes.

**Top bar.** It holds:
- the page title, with a back chevron on detail screens;
- the bell with its unread count, which opens `/notifications`.

It respects `env(safe-area-inset-top)`.

**Bottom bar.** Five items: **Home**, **Approvals** (pending count badge), **Capture** (centre, opens the Capture sheet), **Chats**, **More**.
- More opens a sheet: Notifications, Studio, Calendar and Compute first, then a View only group with every other sidebar item.
- Each target is at least 44 × 44 px, and the bar sits above `env(safe-area-inset-bottom)`.
- Detail screens (a thread, Watch, an approval) hide the bar and show the back chevron.
- It is built from the kit's `dock`. If `dock` lacks a phone variant with 44 px targets and safe-area padding, W14 asks the library session for one and logs it in `BLOCKERS.md` (master rule 5).

**Rules on every route at phone width:**
- **Targets:** every interactive element is at least 44 × 44 px. The only exception is an inline link inside running text.
- **Inputs:** a computed font size of 16 px or more, so iOS doesn't zoom on focus.
- **Width:** no horizontal scroll.
- **Touch:** no control that only works on hover. Popovers and dropdowns become bottom sheets (kit `sheet` or `drawer`).
- **Empty and not set up:** cards keep the master §3.3 rule. Each card shows its own zero, dash or Not configured with a Set up link, and the layout stays.
- **Sign-in:** sign-in, MFA (SEC-06) and the workspace switcher work at phone width, because nothing else does without them.

**View-only, enforced twice:**
1. Write controls carry `data-fos-write` and aren't rendered on view-only routes at phone width.
2. A mutation guard in the query client refuses any write from a view-only route at phone width, so a control that was missed still can't write.

### 4.3 Phone-first screens

**Home at a glance (`/`).**
- **Content:** one lean read, `GET /api/v1/fos/phone/glance` (§6):
  - revenue today and this month;
  - usage today, with a 7-day strip taken from the year grid (D13);
  - **Needs you:** pending approvals, edits waiting for review and failed agent runs, each a tappable row;
  - Compute running count and burn rate.
- **Layout:** the first 390 × 844 viewport holds revenue and Needs you. The page is at most 2 viewports tall. GladOS's phone Home ran to about 3,900 px (R01 §1), and this is the fix.
- **States:** each card keeps its own state (§3.3).
- **Push card:** a one-time "Get approvals as notifications" card appears when push is available and not yet on for this phone.

**Approvals (`/approvals`, `/approvals/$approvalId`).**
- **List:** pending first, then today's decided ones.
- **Detail:**
  - the summary, who or which agent asked, and what it touches;
  - **the cost line**: `estimate_cents` as "About $0.42", or "Cost not given" when null (no guessed number, master rule 6);
  - when it expires;
  - **Approve** and **Reject**, full width and at least 48 px tall. Reject takes an optional reason. Each decide call sends an `Idempotency-Key` (`handlers.go:19-21`).
- **Decisions are live only.** Offline, or when the approval's data is older than the last poll, both buttons are disabled with "Decisions need a live connection." Nothing is ever queued (R04 §4.2).
- **Settled:** opening an approval that someone already settled shows "Approved by Bennett at 14:02" and nothing to press.

**Chats.**
- The list fills the column (as GladOS does at 390, R01 §15). Tapping a conversation opens the thread full screen.
- The composer is pinned to the bottom, above the keyboard and the safe area.
- The SSE stream (`/api/v1/fos/threads/{id}/stream`) reconnects on `visibilitychange`, because iOS drops it in the background.
- Data and behaviour are W05's.

**Notifications (`/notifications`).**
- Upstream's list (`/api/v1/notifications`), newest first, with mark read and mark all read.
- Tapping a notification goes to its target through `/n/<id>` (§4.5).

**Studio review and Watch.**
- **`/studio` at phone width** leads with **To review** (edits waiting for review, from W09), then the Studio chat.
- **`/studio/videos/$id`, top to bottom:**
  1. the video, sticky at the top, 16:9;
  2. the scrubber, with a dot at each note's time;
  3. **the note input, pinned directly under the video**, prefilled with the playhead time ("At 0:12");
  4. the notes list, scrolling beneath.
- **Actions:** Approve and Send revisions sit in a bottom action row.
- **Source:** this follows Brody's note ("input pinned under the video"). GladOS instead put the add-note field at the top of the notes card, unpinned (R01 §7). The notes win (§11 conflict 1). `watch.tsx` already puts the composer under the video in a narrow window, and W14 pins it.

**Capture (`/capture` and the Capture sheet).**
- Fields: title (required), note, and day (optional). Dictation is the keyboard's own.
- Save posts to `POST /api/v1/fos/studio/ideas` (W09-12) with an `Idempotency-Key` created at capture time.
- W09's exact-duplicate answer, 409 `idea_exists`, shows "You already have this one" with Open, and never counts as a failure.
- Offline, the idea goes to the outbox (§4.4) and shows "Saved on this phone. It sends when you're back online."
- The manifest shortcut "New idea" opens `/capture`.

**Calendar (`/studio/calendar`).**
- An agenda: days as sections starting today, items as cards with type and status, two weeks loaded.
- "Add an idea for this day" opens Capture with the day set.
- No month grid and no drag on the phone. The desktop calendar is unchanged (D3).

**Compute status (`/compute`, `/compute/$computerId`).**
- **List:** a summary row (Running, Burn now, Macs online), then one card per machine with status, rate (or "Rate not given") and time left.
- **Actions:** Start, Stop, Pause and Resume go through M06's 412 confirm as a bottom sheet with the cost or loss statement. They are live only, like approvals.
- **Detail:** status and details. Desktop viewer, Terminal, Files and Editor show "Open on a larger screen."

### 4.4 The PWA

**Plugin.**
- `vite-plugin-pwa` with `strategies: 'injectManifest'` (our own `src/sw.ts`, so we control push) and `registerType: 'prompt'`.
- A new build never reloads the page by itself (flicker, master §3.4). It shows "A new version is ready." with Reload.
- Compatibility with Vite 7 is unverified (R04 §4.2). The first item proves it or logs the blocker.

**Registration.**
- The SW registers only on `https:` origins and `http://127.0.0.1`, and never in Electron (`window.fos` present). The `app://` scheme has no service workers and doesn't need them (R04 §4.2).
- Scope `/`.

**Service worker.**
- **Precache:** the app shell only.
- **Navigation fallback:** `index.html`, with a deny-list of `/api/`, `/canopy/` (W13's Canopy SPA lives on the same origin), `/fos-worker/`, `/fos-hooks/` and `/uploads/`.
- **No API caching:** authenticated API responses never go into Cache Storage (R04 §4.2).
- **Served by Go:** W15-04's `webserve` serves `/sw.js` and `/manifest.webmanifest` with `Cache-Control: no-cache` and their own types (never the immutable asset rule). W01-SEC-05c's CSP allows `worker-src 'self'` and `manifest-src 'self'`.

**Manifest (generated at build by `web/src/pwa/manifest.ts`):**
- `id: "/"`, `name: "FounderOS"`, `short_name: "FounderOS"`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`.
- Icons 192, 512 and maskable 512 from W02's real app icon asset.
- `theme_color` and `background_color` resolved from the kit's tokens at build time, so no colour is hand-typed.
- `shortcuts`: New idea (`/capture`) and Approvals (`/approvals`).
- `index.html` adds `apple-touch-icon` (180), `theme-color` and `viewport-fit=cover`.
- `/icon-192.png` and `/badge-72.png` are served at the root, because upstream's push payload names those paths (`webpush_service.go:179-180`).

**Offline reads.**
- TanStack Query `persistQueryClient` with an IndexedDB persister.
- **What persists:** only queries marked `meta: {persist: true}`: the glance, the approvals list (read-only offline), the chats list and the last 50 messages of the 10 most recent threads, notifications, two weeks of calendar, the Compute summary and list, and the To review list.
- **Rules:**
  - keyed by user and workspace;
  - max age 24 hours;
  - the buster is the build id;
  - cleared on sign-out and on workspace switch.
- Offline, each screen shows "Last updated 14:02" in the card's own state line (the 2.0 honesty contract).

**Offline writes.**
- **Idea capture only.** An IndexedDB outbox, per user and workspace. Each item carries its `Idempotency-Key` from capture time.
- **When it flushes:** on the `online` event, on app open and on `visibilitychange`. Background Sync isn't on iOS (R04 §4.2).
- **Exactly once:** a replay of the same key returns the stored response, so double flushes create one idea (2.0 platform idempotency, `bgo/internal/founderos/platform/idempotency.go`).
- **Sign-out:** with unsent ideas, sign-out warns first: "2 ideas haven't sent yet."

### 4.5 Web Push

**Keys.**
- `make fos-push-keys` runs `fos-vapid` (upstream's `services.GenerateVAPIDKeys`, `webpush_service.go:215`). It writes `FOS_PWA_PUSH_VAPID_PUBLIC_KEY`, `FOS_PWA_PUSH_VAPID_PRIVATE_KEY` and `FOS_PWA_PUSH_CONTACT` into `.env.fos` (mode 600), and never prints the private key.
- `scripts/fos/dev.sh` copies them into `bgo/.env` as upstream's `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_CONTACT`, as it already does for the engine key. Upstream's push routes then mount (`routes_notifications.go:30-36`), and Settings' existing check sees them (`settings/api.ts:310-321`).
- With the keys unset, push is off: master §8 default. Settings shows Not configured with a Set up link to the `PHONE.md` steps.

**Sending.**
- `notify.Service` is FounderOS's one notifier. It replaces the two in `usage/notify.go` and `usage/service.go`.
- It writes the `notifications` row (with `metadata.href`, as today), then dispatches through upstream's `NotificationDispatcher` with `SetWebPushService(services.NewWebPushService(pool, cfg))` attached.
- Push therefore follows each person's per-type settings and quiet hours (`notification_dispatcher.go:72-74`). FounderOS's own types are `fos.approval.requested`, `fos.chat.reply`, `fos.studio.review_ready` and the existing usage and compute types.
- Usage alerts and Compute notices (already routed through the usage notifier) start pushing with no other change.

**What the service worker does.**
- **`push`:** it shows the payload's title, body, icon and badge with **its own tag**, `fos:<notification_id>`. Upstream tags by type (`:183`), which would collapse every approval into one notification.
- **`notificationclick`:** it focuses or opens `/n/<notification_id>`. That route calls `GET /api/v1/fos/notifications/{id}/target` and replaces the location with the target.
- **Why `/n/<id>`:** upstream's payload `url` is `/` for every FounderOS notification (`:197-213`).
- **Target rules:**
  - the target route reads the row with upstream's owner-scoped `GetNotification(id, user_id)` (`queries/notifications.sql:12-14`);
  - it answers only same-origin paths (starting with `/`, not `//`);
  - it marks the notification read.
- **No upstream change** is needed for any of this.

**Turning it on.**
- Permission is asked only from a tap: Settings, then Notifications, then "Turn on for this phone", or the Home card.
- On iOS this works only from the Home Screen app (iOS 16.4 or later, R04 §4.2). In Safari's tab, the button explains how to add the app to the Home Screen first.
- Settings, then Notifications, gains push switches for Approvals, Chat replies, Ready for review and Usage alerts.

**Approvals create notifications.**
- **On request:** `Approvals.Request` calls the notifier's hook. Everyone in the workspace at or above `min_role` gets one notice, up to 25 people, highest role first, excluding a human requester.
  - **Title:** "Approval needed".
  - **Body:** the summary and the cost line.
  - **href:** `/approvals/<id>`.
- **On settle:** when the approval is approved, rejected, cancelled, withdrawn or expired (`decide`, `Withdraw`, `Sweep`), the other notices are marked read and `cleared_at` is set.
- **Already delivered:** a push already on a lock screen can't be silently removed on iOS. Tapping it shows who settled it (§4.3).

**Other notifications.**
- An agent run that finishes in a thread you started, while you aren't viewing it (needs W05's hook).
- An edit that enters review (needs W09's hook).

**Demo workspace (D1, SEC-10).** Notifications in the demo workspace are in-app only. Push is an outbound call to Apple's or Google's push service, so it never happens from a demo scope.

### 4.6 Why upstream's `/api/mobile/v1` isn't used

- **It serves the wrong data.** It covers upstream tasks, daily log, upstream notifications and upstream chat (`conversations`, `messages`). None of the phone's jobs are there: no approvals, agent threads, Home, Studio review, Compute or FounderOS calendar (R04 §4.1).
- **Its chat send doesn't work.** It stores a message and streams nothing.
- **Its push registration stores tokens nothing ever sends to.** No APNs or FCM sender exists (R04 §4.1).
- **It has an IDOR.** `GET /chat/history/:id` reads any conversation and `POST /chat/message` writes into any conversation, a prompt-injection path into someone else's agent (R04 §0 #4; R06 F-07).
- **What the phone uses instead:** the same `/api/v1/fos/**` routes as `web/` (one contract, RLS, roles). It adds one lean read where a phone screen needs one (the glance), and upstream's notifications and push routes, which SEC-01 keeps mounted.
- **The one idea kept** from `/api/mobile/v1` is its lean, cursor-paged payloads.
- SEC-01 unmounts `/api/mobile/v1`. W14 adds a test that no FounderOS code or contract path names it.

### 4.7 Reaching the Mac: the Tailscale Serve recipe (D10, D14)

A phone can't reach `127.0.0.1`, and service workers and push need `https`. The recipe goes in `docs/founderos/PHONE.md`.

**Before you start:**
- Go serves `web/dist` at `/` on the API port (D9, W15-04 in P1), so the app and API share one origin. `make fos-app` is running.
- Tailscale is installed and signed in on the Mac and the iPhone, in the same tailnet.
- MagicDNS and HTTPS certificates are on in the tailnet's admin console. The `ts.net` certificate needs both.

**On the Mac:**
1. `tailscale serve --bg http://127.0.0.1:8801`. This serves `https://<mac-name>.<tailnet>.ts.net/` to tailnet members only. R04 §4.3 wrote the older `tailscale serve https / <target>` form, so check `tailscale version` and `tailscale serve --help` first.
2. `tailscale serve status` shows exactly one handler, pointing at `127.0.0.1:8801`.
3. **Never `tailscale funnel`.** Funnel makes it public. `tailscale funnel status` must show nothing.
4. `make fos-phone-check` (`scripts/fos/phone-check`) checks:
   - the API is bound to loopback;
   - Serve points only at the API port;
   - Funnel is off;
   - the manifest and `sw.js` answer over the `ts.net` name with the right types;
   - a signed-in POST passes CSRF through Serve. If it doesn't, add the `ts.net` origin to `ALLOWED_ORIGINS` in `.env.fos` and rerun.

**On the iPhone:**
1. With Tailscale connected, open `https://<mac-name>.<tailnet>.ts.net` in Safari and sign in.
2. Share, then Add to Home Screen, then open FounderOS from the Home Screen.
3. Settings, then Notifications, then "Turn on for this phone".
4. Ask an agent for something that needs approval on the Mac, and approve it from the push.

**Turning it off:** `tailscale serve reset`.

**What it means:**
- The Mac must be awake and online.
- The phone needs Tailscale on to load pages, but a push still arrives without it.
- TLS ends at Tailscale on the Mac, and the last hop to `127.0.0.1:8801` is local.
- **Hosting:** anyone other than Brody waits on hosting (W15, D14).

### 4.8 Security items this depends on

| SEC item (W01) | What W14 needs from it |
|---|---|
| SEC-01 route firewall | `/api/mobile/v1` unmounted (F-07). Upstream notifications, preferences and push routes stay on the allow-list |
| SEC-02 exposure | The loopback bind that Serve relies on; invite-only sign-up |
| SEC-06 auth hardening | MFA and re-auth flows that work at phone width (W14-29 tests them at 390) |
| SEC-07 sandbox | The phone never gets a terminal (Compute is status only). Serve's requests arrive from `127.0.0.1`, so operator mode must never trust the source address (W13 §4.2, W13-11) |
| SEC-10 demo guard | No push from a demo scope (W14-28) |
| SEC-16 event log | Approval decisions made on the phone log as they do on the desktop (same route) |

---

## 5. Data model and migrations (range 275 to 279)

**Server side.** Push subscriptions stay in upstream's `push_subscriptions` (per user, written by upstream's subscribe route), and per-type push settings stay in upstream's notification preferences. So W14 needs one table.

**275 `fos_approval_notices`**, which ends with `SELECT fos_apply_tenancy('fos_approval_notices');` (RLS enabled and forced):

| Column | Type and rule |
|---|---|
| `id` | `uuid pk default gen_random_uuid()` |
| `workspace_id` | `uuid not null references workspaces(id) on delete cascade` |
| `approval_id` | `uuid not null references fos_approvals(id) on delete cascade` |
| `user_id` | `text not null` |
| `notification_id` | `uuid not null` (upstream `notifications.id`; no foreign key across owners) |
| `created_at` | `timestamptz not null default now()` |
| `cleared_at` | `timestamptz null` |
| `cleared_reason` | `text null check (cleared_reason in ('approved','rejected','cancelled','withdrawn','expired'))` |

Indexes: `unique (approval_id, user_id)`; `(workspace_id, approval_id)`. The tenancy seed gets one notice per test workspace.

276 to 279 are reserved for W14.

**Client side (IndexedDB, not a migration):**
- `fos-query-cache`: the persisted queries, keyed `<user>:<workspace>`.
- `fos-outbox`: idea items `{key, workspace_id, body, captured_at, tries, last_error}`.

Both are cleared on sign-out (the outbox only after the warning) and versioned by the build id.

**Asked of W09:** the ideas create route takes `Idempotency-Key` (`RouteOpt.Idempotent`) and an optional `captured_at`, so an idea sent late keeps the time it was written.

---

## 6. Contract fragments

**`docs/founderos/openapi/phone.yaml` (new):**

| Route | Role | Response | Class |
|---|---|---|---|
| `GET /api/v1/fos/phone/glance` | member | `Glance` | read |
| `GET /api/v1/fos/notifications/{id}/target` | member; the caller's own notification only (404 otherwise) | `{href: string}` (a same-origin path); marks it read | read |

```yaml
Glance:
  as_of: date-time
  revenue:  {state: ok|not_set_up|error, today_cents: int|null, month_cents: int|null, currency: string|null}
  usage:    {state: ok|not_set_up|error, today_cost_cents: int|null, today_tokens: int|null, week: [int|null] (7)}
  needs_you: {approvals: int, reviews: int|null, failed_runs: int|null}
  compute:  {state: ok|not_set_up|error, running: int, burn_cents_per_hour: int|null, unknown_rate_count: int}
```

Typical size is under 4 KB. Every number is null rather than guessed when its source isn't set up (master rule 6).

**Unchanged routes the phone uses:**
- `/api/v1/fos/approvals/**` (platform);
- `/api/v1/fos/threads/**` (W05);
- W09's Studio and calendar routes, and `POST /api/v1/fos/studio/ideas` (W09-12);
- `/api/v1/fos/compute/{computers,summary}` and actions (M06);
- upstream `/api/v1/notifications`, `/unread-count`, `/stream`, `/{id}/read`, `/read-all`, `/preferences`;
- `/push/{vapid-public-key,subscribe,unsubscribe}`.

**Service worker message contract (`web/src/pwa/types.ts`):**
```ts
type PushData = { notification_id: string; type: string; url: string } // from upstream's payload; url is ignored
// SW -> page: {kind: 'update-ready'} ; page -> SW: {kind: 'skip-waiting'}
```

---

## 7. Items

All items are phase P8. Phone specs run at 390 × 844 and 430 × 932, in both modes, in Chromium and WebKit (W14-31).

| ID | Item | Proof: named test or artifact | Phase | Needs |
|---|---|---|---|---|
| W14-01 | Phone shell: under 600 px and not Electron; top bar with back and bell count; bottom bar Home, Approvals, Capture, Chats, More; safe areas; detail screens hide the bar | `web/tests/e2e/phone/shell.spec.ts › bar items and badges`, `› more sheet lists view only group`, `› detail hides bar`, `› electron never gets phone shell` | P8 | W02; library `dock` phone variant |
| W14-02 | Phone rules on every route: targets at least 44 × 44 (inline text links excepted), inputs at least 16 px, no horizontal scroll, no hover-only control | `phone/targets.spec.ts` (crawls every route in `routeTree.gen.ts` at both widths) | P8 | W16 crawler |
| W14-03 | View-only for the rest: `data-fos-write` controls not rendered, the "Editing is on a larger screen" line, and the mutation guard | `phone/view-only.spec.ts › no write control on view-only routes`, `› clicking every button sends no write request` (asserts no POST, PUT, PATCH or DELETE except mark-read and W05-13's avatar picker), `› guard refuses an unmarked write` | P8 | |
| W14-04 | Flicker and layout-kept at phone width on every phone-first route | the W03 flicker harness and the §3.3 honesty runner with the phone projects | P8 | W03, W11 |
| W14-05 | Home at a glance: revenue, usage with 7-day strip, Needs you rows, Compute; first viewport holds revenue and Needs you; at most 2 viewports; card states | `phone/home.spec.ts › first viewport`, `› not set up keeps layout`, `› height at most two viewports` | P8 | W04 (drops its 390 parity, §11.1 conflict 4) |
| W14-06 | `GET /api/v1/fos/phone/glance` | `go test ./internal/founderos/phone -run 'TestGlanceShape\|TestGlanceNullsNotGuesses\|TestGlanceTenancy\|TestGlanceUnder4KB'`; `TestRoutesMatchContract` | P8 | W04, W05, W09, M06 |
| W14-07 | Approvals list and detail with the cost line, one-tap Approve and Reject, optional reason, settled state; list plus detail at desktop width | `web/tests/e2e/approvals.spec.ts › one tap approve with cost line`, `› cost not given when null`, `› reject with reason`, `› settled shows who and when` (at 390, 430 and 1440) | P8 | |
| W14-08 | Decisions are live only: offline or stale disables both buttons; nothing queued | `approvals.spec.ts › offline disables decide`, `› outbox stays empty` | P8 | W14-21 |
| W14-09 | Chats: list fills the column, full-screen thread, composer pinned above keyboard and safe area, stream resumes after background | `phone/chats.spec.ts › list then thread`, `› composer pinned`, `› stream resumes on visibility` | P8 | W05 |
| W14-10 | Notifications page: list, mark read, mark all read, tap to target; bell count | `phone/notifications.spec.ts` | P8 | |
| W14-11 | Watch: video sticky on top, scrubber with note dots, note input pinned under the video at the playhead, notes below, bottom action row | `phone/watch.spec.ts › input pinned under the video while notes scroll`, `› note takes the playhead time`, `› approve and send revisions reachable` | P8 | W09 |
| W14-12 | Studio at phone width leads with To review, then the chat | `phone/studio.spec.ts › to review first`, `› empty to review keeps layout` | P8 | W09 |
| W14-13 | Capture route and sheet (bottom bar and manifest shortcut); posts with an `Idempotency-Key` | `phone/capture.spec.ts › online capture creates one idea`, `› shortcut opens capture` | P8 | W09-12 (idempotent create) |
| W14-14 | Calendar agenda: days from today, cards, "Add an idea for this day"; no grid, no drag | `phone/calendar.spec.ts › agenda from today`, `› add idea sets the day` | P8 | W09 |
| W14-15 | Compute status: summary row, machine cards, 412 confirm sheet for actions (live only), detail with "Open on a larger screen" for viewer, terminal, files and editor | `phone/compute.spec.ts › start states cost then starts`, `› offline disables actions`, `› ide tabs say larger screen` (fakes) | P8 | M06, W13 |
| W14-16 | `vite-plugin-pwa` (`injectManifest`, `prompt`); SW only on https or 127.0.0.1 and never in Electron; shell-only precache; navigation deny-list | `web/tests/e2e/pwa.spec.ts › sw registers on 127.0.0.1`, `› no api response in cache storage`, `› canopy path not intercepted`, `› sw.js served no-cache`; `desktop/tests/electron/smoke.spec.ts › no service worker` | P8 | W13 (`/canopy/` path), W15-04, W01-SEC-05c |
| W14-17 | Manifest and icons: fields in §4.4, colours from kit tokens, shortcuts, apple-touch-icon, `/icon-192.png` and `/badge-72.png` at the root | vitest `web/src/pwa/manifest.test.ts › colours equal tokens`, `› required fields`; `pwa.spec.ts › manifest served with its type` | P8 | W02 icon asset |
| W14-18 | Installable: zero installability errors on the production build; installed on Brody's iPhone | `pwa.spec.ts › installable` (CDP `Page.getInstallabilityErrors` returns none); `BUILD-LOG.md` row for the iPhone install | P8 | W14-16, W14-17 |
| W14-19 | Update prompt: a new build shows "A new version is ready." with Reload; never reloads by itself | `pwa.spec.ts › new build prompts, no auto reload` | P8 | |
| W14-20 | Offline reads: persisted queries per §4.4, keyed by user and workspace, 24 hours, build-id buster, cleared on sign-out and switch, "Last updated" line | `phone/offline.spec.ts › offline reload shows last data with time`, `› sign-out clears the cache`, `› other workspace never shown`; vitest `web/src/pwa/persist.test.ts` | P8 | |
| W14-21 | Offline idea outbox: per user and workspace, key at capture, flush on online, open and visibility, once only, sign-out warning | `phone/offline.spec.ts › capture offline then sends once`, `› double flush makes one idea`, `› sign-out warns about unsent ideas`, `› idea_exists clears the item and says so`; vitest `web/src/pwa/outbox.test.ts` | P8 | W09-12 (idempotent create, `captured_at`) |
| W14-22 | One FounderOS notifier with upstream's push service attached; usage and compute notices go through it | `go test ./internal/founderos/notify -run 'TestPushSentWhenKeysSet\|TestNoPushWithoutKeys\|TestQuietHoursRespected\|TestUsageAlertPushes'` (httptest push endpoint) | P8 | |
| W14-23 | `make fos-push-keys` writes `FOS_PWA_PUSH_*` (mode 600), never printed; `dev.sh` maps them to upstream's `VAPID_*` | `scripts/fos/phone-check --keys` (mode 600, valid P-256 pair, mapped into `bgo/.env`); gitleaks clean in the gate | P8 | |
| W14-24 | SW `push` with tag `fos:<id>`; `notificationclick` opens `/n/<id>`; the target route is owner-only, same-origin only, and marks read | `pwa.spec.ts › push click opens the approval` (CDP `ServiceWorker.deliverPushMessage`), `› two approvals show two notifications`; `go test ./internal/founderos/notify -run 'TestTargetOwnerOnly\|TestTargetRejectsOffsitePath\|TestTargetMarksRead'` | P8 | |
| W14-25 | Push opt-in from a tap (Settings and the Home card); iOS Home Screen explanation; per-kind push switches | `phone/push-optin.spec.ts › permission asked only after a tap`, `› safari tab explains add to home screen`, `› switches save to preferences` | P8 | |
| W14-26 | Approvals notify deciders (at or above `min_role`, up to 25, highest role first, not the human requester) and clear on settle; migration 275 | `go test ./internal/founderos/notify -run 'TestApprovalNotifiesDeciders\|TestApprovalNoticeRoleFloor\|TestApprovalNoticeCap25\|TestSettleClearsNotices\|TestExpiryClearsNotices\|TestMigration275\|TestApprovalNoticesRLS'`; tenancy suite | P8 | |
| W14-27 | Chat reply and ready-for-review notifications | `go test ./internal/founderos/notify -run 'TestRunFinishedNotifiesStarter\|TestNoNoticeWhileViewing\|TestReviewReadyNotifies'` | P8 | W05, W09 hooks |
| W14-28 | Demo workspace never pushes | `go test ./internal/founderos/notify -run TestDemoScopeNoPush`; the SEC-10 egress-deny run | P8 | W12, W01 SEC-10 |
| W14-29 | Sign-in, MFA and the workspace switcher at phone width | `phone/auth.spec.ts › sign in`, `› mfa`, `› switch workspace clears the cache` | P8 | W01 SEC-06 |
| W14-30 | `/api/mobile/v1` is not used | vitest `web/src/pwa/no-mobile-v1.test.ts` (scans `web/src` and the bundled contract); W01 `TestMountedRoutesMatchAllowList` | P8 | W01 SEC-01 |
| W14-31 | Phone test projects: 390 × 844 and 430 × 932, `isMobile`, `hasTouch`, light and dark, Chromium and WebKit; installability on Chromium only | `web/playwright.config.ts` projects `phone-{chromium,webkit}-{390,430}`; gate output lists them | P8 | W16 |
| W14-32 | Tailscale Serve recipe in `docs/founderos/PHONE.md` and `make fos-phone-check` | `scripts/fos/phone-check` passes on Brody's Mac; `BUILD-LOG.md` row from his phone: install, sign-in, a pushed approval decided | P8 | W15-04 (D9), D14 |

**Count: 32 items** (W14-01 to W14-32).

---

## 8. Upstream files touched

**None.** Each place that looked like it needed an upstream change has a FounderOS-side answer:

| Need | FounderOS-side answer |
|---|---|
| Push from FounderOS events | `notify` calls upstream's exported `SetWebPushService` on its own dispatcher |
| Keys named `FOS_PWA_PUSH_*` (master §8) while upstream reads `VAPID_*` | `scripts/fos/dev.sh` maps them |
| Push `url` is `/` for FounderOS notifications | the SW opens `/n/<id>`, and the target route resolves it |
| Push `tag` groups by type | the SW sets its own tag |
| Approvals hooks | `platform/approvals.go` is FounderOS's own |

**Limit:** the packaged app's own local server gets its env from `desktop/src/main/backend/sidecar.ts` (R04 §3.2 #3), an upstream file W14 doesn't touch. So push there stays Not configured until W02 or W15 pass the variables (§11.3 Q4). The dev stack and `make fos-app` have push.

---

## 9. Environment

| Variable | Default | Notes |
|---|---|---|
| `FOS_PWA_PUSH_VAPID_PUBLIC_KEY` | unset (push off) | written by `make fos-push-keys` |
| `FOS_PWA_PUSH_VAPID_PRIVATE_KEY` | unset | mode 600 in `.env.fos`; never printed or logged |
| `FOS_PWA_PUSH_CONTACT` | unset | a `mailto:` Brody chooses |
| `ALLOWED_ORIGINS` | as today | add the `ts.net` origin only if `phone-check` shows CSRF refusing it behind Serve |

---

## 10. Tests (summary)

- **Phone layouts:** `web/tests/e2e/phone/*.spec.ts` at 390 and 430, light and dark, Chromium and WebKit, `isMobile` and `hasTouch`.
- **Touch targets:** a 44 px target check and the 16 px input check on every route (W14-02).
- **Flicker and layout-kept:** the W03 flicker harness and the §3.3 runner in the phone projects (W14-04).
- **Installability:** Chromium CDP `Page.getInstallabilityErrors` on the production build (`vite preview` on `127.0.0.1`, a trustworthy origin). The real iPhone install is a `BUILD-LOG.md` row, because no headless engine is iOS Safari.
- **Offline:** Playwright `context.setOffline(true)` for reads, the outbox and live-only decisions.
- **Push:** a CDP `ServiceWorker.deliverPushMessage` click-through in the browser, and Go tests against an httptest push endpoint. No real push service is called in tests (master rule 3).
- **Go:** `go test ./internal/founderos/notify/... ./internal/founderos/phone/...` plus the tenancy suite on the new routes and on `fos_approval_notices`.

---

## 11. Risks, conflicts and open questions

### 11.1 Conflicts found, and how this spec resolves them

1. **Notes versus R01 on Watch.** The notes say "input pinned under the video". R01 §7 records that GladOS put the add-note field at the top of the notes card, not pinned. The master says the notes win, so the input is pinned (W14-11).
2. **Master §8 names `FOS_PWA_PUSH_*`; upstream reads `VAPID_*`** (`config_load.go:123-125`). Resolved by mapping in `dev.sh`, with no upstream change.
3. **The master done list says "the PWA installs".** On iOS, installing is a manual Add to Home Screen that no headless engine can run. The gate proves installability on Chromium (W14-18), and the iPhone install is a `BUILD-LOG.md` row, not a gate test.
4. **W04 makes Home a parity screen at 390** (W04-26, W04-32): GladOS's phone Home, one column in the order main, left, right, about 3,900 px long (R01 §1). That is the squeezed desktop that NEXT-SPEC-NOTES §16 rules out ("design for the phone first, not a squeezed desktop"). D10 says phone-first, and Home isn't in the notes' §15 parity list. The notes win.
   - **Resolution:** below 600 px, Home is W14's glance (W14-05). W04's 390 parity test and pair should be dropped, while its 1440 parity and its 1024, 768 and 640 breakpoints stay.
   - **For the coordinator:** this needs W04's agreement before P5 builds the 390 layout.
5. **R04 §4.3's Tailscale command** is the pre-1.52 syntax. The recipe uses the current form and tells Brody to check his installed version.

### 11.2 Risks

- **`vite-plugin-pwa` on Vite 7** is unverified (R04 §4.2; `web/package.json` has `vite ^7.3.8`). W14-16 is the first item. If the plugin fails, the fallback is a hand-written `sw.ts` built with Workbox's `injectManifest` CLI, with the same behaviour.
- **iOS limits.** Push works only for Home Screen apps on iOS 16.4 or later, with permission from a tap. There is no Background Sync, and SSE drops in the background. Each limit has a design answer (§4.3 to §4.5), and the real check is the phone row.
- **Delivered pushes can't be recalled** on iOS. A stale approval push opens a "settled by" screen, never a second decision.
- **Data at rest on the phone.** Persisted queries live in IndexedDB for up to 24 hours. A lost phone exposes at most that. Signing out, or revoking the session from another device, clears it on next open. No secret or key is ever in query data.
- **Reach.** The Mac must be awake and on Tailscale. Anyone else needs hosting (D14).
- **The session cookie isn't `Secure` in dev mode** (R04 §4.3). Over Serve, the only plaintext hop is loopback on the Mac.
- **CSRF and CORS behind Serve** are unverified (the Host header Serve forwards is untested). `phone-check` does a real signed-in POST.
- **Breadth.** "View-only" touches every module's write controls. The mutation guard (W14-03) means a missed mark can't write, and the crawl catches it.

### 11.3 Open questions, mapped to master §11, with the defaults taken

| # | Question | Default |
|---|---|---|
| D14 | Hosting: when and where | Tailscale Serve for Brody's phone now (§4.7). Nobody else gets a phone login before hosting (W15) |
| D10 | Native app | No. The PWA, until push or camera needs a native wrapper (which would also want R04 §3.3's token-header auth) |
| New, Q1 | What an approval push shows on the lock screen | The summary and the cost line. The alternative is a generic "An approval needs you" |
| New, Q2 | The bottom bar | Home, Approvals, Capture, Chats, More |
| New, Q3 | How long the phone keeps data offline | 24 hours |
| New, Q4 | Push for the packaged app's own local server | Off until W02 or W15 pass the push variables through `sidecar.ts`. The dev stack and `make fos-app` have push |

The coordinator assigns master numbers to the new questions, to avoid collisions with other workstream specs written in parallel.
