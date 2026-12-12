# FounderOS Glass library: notes for the FounderOS build

Recorded 2026-11-22 from the library session's messages. The library lives at `~/projects/glassmorphic-components-founderos`. Its `SPEC.md` is the source of truth: §11.0 for the waves, §18 for the catalogue.

## Tags

| Tag | Wave | State on 2026-11-22 |
|---|---|---|
| v0.1.0 | W1, foundations plus `button` and `card` | tagged |
| v0.2.0 | W2, app frame, Settings and Connections (56 items) | tagged at commit `ec71b93` |
| v0.3.0 | W3, thin Compute and the Studio chat agent (83 items in all) | tagged at commit `4e47ca9` |
| v0.4.0 | W4, Studio | tagged |
| v0.5.0 | W5 | tagged |
| v1.0.0 | W6, plus D21 connections, D22 video-player, D23 content-calendar moves (148 items) | tagged 2026-11-23 at `c8937ec`, then moved to `8428a19`. The move adds only a copyright comment to each registry file, plus `"license": "UNLICENSED"`, and commits `public/r`. No API or behaviour changes. |
| v1.1.0 | FounderOS 2.1 fixes and small requests (L-W02-1 to -3, L-W03-1 to -7, L-W05-1 to -3, L-W06-1, -2, L-W08-1, L-W13-3): 148 items, `orb` new, `use-scrim-lock` deleted | tagged 2026-11-25 at `d20a7c8`; installed `f5bed452` |
| v1.2.0 | FounderOS 2.1 components (L-W01-1, L-W04-1, -2, L-W09-1, -2, -4 to -6, L-W10-1 to -3, L-W11-2, L-W13-1, -2, L-W14-1): 155 items | tagged 2026-11-25 at `e80c829`; installed `e9a9ee1e`, the version FounderOS is on |

## Installing

- Build the registry in the library repo with `npm run registry:build`, then run `npx shadcn@latest add <lib>/public/r/<item>.json`.
- Or, while `npm run dev` runs in the library repo, map `"@glass": "http://localhost:4400/r/{name}.json"` in `web/components.json` and run `npx shadcn add @glass/<item>`.
- From the private GitHub repo, for team machines without the local checkout:
  - Map `"@glass"` in `web/components.json` to `https://raw.githubusercontent.com/brodyautomates/glassmorphic-components-founderos/v1.2.0/public/r/{name}.json`.
  - Send `"Authorization": "Bearer ${GLASS_TOKEN}"` as a header.
  - Put `GLASS_TOKEN`, a GitHub token that can read the repo, in `web/.env`. Never commit it.
  - The library README has the full snippet.
- This build installs from the local checkout's `public/r`, so it needs no token and no network.
- Every installed file keeps the library's copyright comment, which sits after `'use client'` or the first import. Don't strip it.
- Components install to `@/components/ui/<name>`. Blocks install to `@/components/<name>`.

## APIs FounderOS asked for (library D20)

- **ConnectionsBlock** (`@glass/connections`):
  - `connections: { id, name, description?, icon?, state, detail? }[]`
  - `states: Record<S, { label, tone: 'neutral'|'accent'|'ok'|'warn'|'err', live?, action }>`. This is required, and nothing in it is hardcoded.
  - `onAction(connection)`, and an optional `filterOrder`.
  - FounderOS's states: `live` is Live (`ok`, breathing), `key_saved` is Key saved (`accent`), `error` is Error (`err`), `not_set_up` is Not set up (outline, with the primary "Set up" action).
- **SheetPanel** (in `@glass/sheet`): the docked right panel.
  - Props: `open`, `onOpenChange`, `size: 'sm'|'md'|'lg'|number` (360, 480 or 640 px), `side`, `title`.
  - Place it as a flex sibling of the main content. It narrows the page instead of covering it.
  - Escape closes it while focus is inside.
- **AppShell** (`@glass/app-shell`, installs to `@/components/app-shell`):
  - Props: `brand`, `nav: { label?, items: { id, label, icon, href?, badge? }[] }[]`, `footerNav`, `activeId`, `onNavigate(id, href)`, `user`, `onSignOut`, `search`, `notifications: { count }`, `topbarStart`.
  - The current item's face slides between items. ⌘B collapses the nav to icons. Under 768 px it becomes a sheet.
- **Also in W2:** `login`, `settings` (its save bar appears only when something changed), and `toast()`, callable anywhere. Mount one `<Toaster />` at the root.
- **Coming later:** the ground value `auto` stays stable (FounderOS stores `system`), and a `scatter` chart lands in W6.

## W3 APIs (v0.3.0)

- **Prompt:**
  - `ask`: Enter sends. Slots for attachments, actions and suggestions. Busy and error states.
  - `dock`: a chrome bar. `position="fixed"|"static"`, `hideOnScroll`, `actions`. Pair it with `SheetPanel` for the expanded chat (SPEC §7.5).
- **Chat items:**
  - `message`
  - `message-scroller`: sticks to the bottom, with a jump chip.
  - `attachment`
  - `suggestion`
  - `tool`: states queued, running, done and error; `statusLabels` can be overridden.
  - `task`
  - `confirmation`: Promise-aware approve and deny; `cost: null` renders nothing.
  - `code-block`
- **Blocks:**
  - `agent-chat`:
    - `agent: { name, initials, status: { label, tone, live } }`
    - `items`: a union of message, tool, tasks and confirmation
    - `onSend(text, files)`, `onApprove`, `onDeny`, `suggestions`
  - `computer-picker`:
    - `computers: { id, name, kind: cloud|mac|server, status: running|starting|stopped|error, cost: string|null }`
    - `value`, `onValueChange`, `onCreate`, `statusLabels`
- **Data widgets:**
  - `stat`: its source is required; honest states.
  - `hero-card`, `big-number`
  - `delta`: GladOS rules, plus `invert`.
  - `progress`: also `Meter` and `ProgressDot`.
  - `tick-strip`, `rings`, the `chart` frame, `chip`, `number-field`, `hover-card`
  - Motion helpers: `count-up`, `stagger`, `glow`, `in-view`.
- **Next, W4 (Studio):** calendar, date picker, data table, carousel, resizable, slider, drawer, context menu and more, plus the `render-queue`, `media-library` and `content-calendar` blocks.

## Planned for v1.0.0 (library D22, D23); swap in during the P10 sweep (X33)

- **`@glass/video-player`** (D22):
  - Props:
    - `ref`, `src` or `sources=[{src, type}]`, `poster`, `title`
    - `markers=[{id, t, label, tone?: 'neutral'|'accent'|'ok'|'warn'|'err'}]` (default accent; the accessible name is "1:23: label", so put the note's status in the label), `onMarkerClick`
    - `onTimeUpdate(t, duration)`, `defaultTime`, `step={5}`
    - `keyboard="focus"|"global"|false`, `autoPlay`, `muted`
  - Ref: `{seek(t), play(), pause(), toggle(), video}`.
  - Native `<video preload="metadata">`, so Range (206) streams.
  - Honest states: waiting, "This video couldn't load" with Retry, and the absent state when `src={null}`.
  - Use it in Studio Watch with `keyboard="global"` and in the dock with `keyboard="focus"`.
- **`content-calendar` additions** (D23):
  - `unplaced?: CalendarItem[]`, shown as a "Not placed" tray.
  - `onMove(item, to: {date, slot} | null) => Promise`: optimistic move with rollback on reject.
  - Default wording: `full`, `already_placed`, `platform not connected: <p>`; override with `moveErrorText(...)`.
  - A keyboard and touch pick-and-place mode (M picks, Escape cancels).
  - `onUnplacedClick(item)` for tray clicks when there's no `onMove`.
  - Past days and posted entries are fixed in place.
- **`connections` block additions** (D21 for v1.0.0): a per-card anchor (`id = slug`) with hash scroll and focus plus `onAnchor(connection)`, `fake?: boolean | string`, `action?: null`, and `sections`.

## v1.0.0 behaviour changes (library audit, 2026-11-23)

These may touch FounderOS screens or tests:
- `tabs`: `activateOnFocus` now defaults to true.
- `separator`: decorative by default.
- Motion "Full" overrides the OS reduced-motion setting, and the ground shift runs only under `data-motion='full'`.
- `funnel-step`: steps into or out of a `noBar` stage show no conversion chip.
- `media-library`: new `label` prop. Give each library on a page its own.
- `connections`: the `anchor` prop is for pushState routers that fire no `hashchange`; `#slug` links work on their own.
- `video-player`: adds a `tracks` prop.
- `content-calendar`: adds an `unplacedTitle` prop. Update `entries` and `unplaced` once the server agrees; a settled move stays until they change.
