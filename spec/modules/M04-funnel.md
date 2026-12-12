# M04 Funnel

Version 1, 2026-11-22. Phase P8, library wave W6. Depends on: platform (§6, §7.1), M10 Connections (Attio, GoHighLevel, Trakyo keys and states).

Binding: SPEC §6, §8 template, §9 P8. Default is GladOS behaviour (research/03 §13): a **read-only** journeys and attribution dashboard on third-party tools. A native funnel builder is out of scope (§10).

---

## 1. Purpose and done

Show where every lead is between first touch and customer, which ones need a push or a save today, which content made the money, and which lead magnets are live and capturing. FounderOS stores no journeys: it reads the CRMs live, keeps only daily stage counts (no personal data) for trends, and owns one small register (lead magnets).

**Done means:**
- With Attio or GoHighLevel keyed, `/funnel` shows live journeys mapped onto the five stages, with decay, stall and the Push now / Save now queues computed by the ported rules (§6.2), each reproduced in a unit test.
- With Trakyo keyed, `/funnel/attribution` shows content to cash, first and last touch, and leads by warmth; CRM journeys merge with Trakyo leads by email, then name, then deal name.
- With no key, every view shows Not set up with Set up links and a "Preview with sample data" action; `?sample=1` renders the badged sample world through the same parsers and writes nothing.
- The Lead magnets register is real CRUD with https-only URLs; captures come from Trakyo or read "Not tracked", never 0.
- No number renders where its source is missing; non-USD values are never converted.

---

## 2. Sources

| Source | Use |
|---|---|
| `research/03-glados-modules.md` §13 | Funnel views, stage model, sources, lead magnets |
| GladOS `lib/funnel.ts`, `lib/funnel-live.ts`, `lib/funnel-ghl.ts`, `lib/funnel-trakyo.ts`, `lib/lead-magnets.ts`, `docs/projects/funnel-attribution/SPEC.md` (2026-10-24) | Constants, stage maps, attention rules, Trakyo reads (behaviour and numbers only) |
| `research/01-businessos.md` §5.14 | No funnel upstream; CRM tables (`deals`, `pipelines`, `crm_*`) exist |
| `research/01-businessos.md` §5.7 | Upstream connectors (no Attio, GHL or Trakyo provider upstream; M10 adds them as key connectors) |
| Glass library `SPEC.md` v2.3 §11.0, §14.2, §18 | Item names and waves |

---

## 3. Screens

### 3.1 Routes

Sidebar: Make > Funnel `/funnel`. Tabs inside the module:

| Route | Tab | Answers |
|---|---|---|
| `/funnel` | Overview | where leads are, what moved, who needs a push or a save |
| `/funnel/attribution` | Attribution | which content and channels made the money (Trakyo) |
| `/funnel/journeys` | Journeys | every active journey, filterable |
| `/funnel/archive` | Archive | journeys decayed past 90 quiet days |
| `/funnel/lead-magnets` | Lead magnets | the register of pages and magnets |

URL params (typed search params): `period` (`30d`, `90d`, `365d`, `all`; Attribution `7d`, `30d`, `90d`), `grain` (`weekly`, `monthly`), `compare` (`previous`, `year`, `none`), `lane` (`organic`, `ads`, `crm`, `all`), `stage`, `source`, `state`, `touch` (`first`, `last`), `content=<id>` (pinned attribution item), `lead=<id>` (journey sheet), `magnet=<id|new>` (register sheet), `focus=push|save` (Overview rail focus, replaces GladOS `?view=push|save`), `sample=1`.

### 3.2 Library items used

| Wave | Items |
|---|---|
| W1 | `button` `card` |
| W2 | `page` `tabs` `breadcrumb` `badge` `sample-badge` `alert` `empty` `skeleton` `error-line` `item` `table` `sheet` `alert-dialog` `dropdown-menu` `toast` `select` `input` `input-group` `textarea` `field` `label` `radio-group` `toggle-group` `tooltip` `collapsible` `typography` |
| W3 | `stat` `delta` `chip` `hover-card` |
| W4 | `data-table` `timeline-strip` |
| W5 | `line-chart` `bar-chart` `stacked-bar` `share-bar` |
| W6 | `funnel-step` `heatmap` `treemap` |

GladOS's journey "space" (radial orbit) and the attribution share river are custom SVG, not library items. They are replaced by `heatmap` (decay map) and `funnel-step` plus `treemap` (content share). No custom chart is drawn.

### 3.3 Module frame

| Region | Content | Items |
|---|---|---|
| Header | "Funnel", period and compare controls, Refresh (busts the read cache) | `page` `breadcrumb` `toggle-group` `select` `button` |
| Source chips | Attio, GoHighLevel, Trakyo, BusinessOS CRM (only when M04-B07 is built): Live, Key saved, Error, Not set up, each with a Set up link to `/connections#<slug>` | `chip` `badge` `tooltip` |
| Tabs | Overview / Attribution / Journeys / Archive / Lead magnets | `tabs` |
| Banners | partial (one source failed, others live), sample (read-only) | `alert` `sample-badge` |

### 3.4 Overview `/funnel`

| Region | Content | Items |
|---|---|---|
| Stage funnel | first touch, engaged, nurtured, opted in, converted: counts and conversion from the previous stage | `funnel-step` |
| Lane split | organic, ads, CRM per stage | `stacked-bar` |
| Stats | active journeys, converted in period, stalled now, median days to convert; deltas against `compare` from daily counts, "Not recorded" before the first daily row | `stat` `delta` |
| Trend | stage counts per week or month from `fos_funnel_daily` | `line-chart` |
| Attention rail | Push now (at most 4) and Save now (at most 4): name, stage, days quiet, likelihood, open in the CRM | `item` `badge` `button` |
| Decay map | stage rows by quiet buckets 0 to 7, 8 to 21, 22 to 45, 46 to 90 days; cell = journeys | `heatmap` |

Screen context (SPEC §7.5): period, lane, stage counts text, Push now and Save now journey ids.

### 3.5 Attribution `/funnel/attribution`

| Region | Content | Items |
|---|---|---|
| Controls | 7d / 30d / 90d; First touch / Last touch | `toggle-group` |
| Headline | dollars per click, days to book, days to close | `stat` |
| Content to cash | Clicks, Visits, Forms, Bookings, Revenue with the rate between each (`low_sample` rate reads "low sample", never a number) | `funnel-step` `badge` |
| Content share | revenue share of the top 7 content items, then "Everything else, N more" or "Untracked"; click pins `?content=` | `treemap` `tooltip` |
| Leaderboard | content item, channel, per-stage values for the active touch model | `table` |
| Channels | revenue by channel; booked rate and dollars per click | `bar-chart` `table` |
| Timeseries | zero-filled daily or weekly series per metric | `line-chart` |
| Leads by warmth | hot, warm, cold leads with the content they touched; click opens `?lead=` | `item` `badge` |

States: no Trakyo key gives `empty` "Key Trakyo to see which content makes the money" with Set up link and "Preview with sample data"; keyed with zero clicks gives the frame with "No clicks in this period"; a 403 names the missing scope (`metrics:read` or `leads:read`).

### 3.6 Journeys `/funnel/journeys` and the journey sheet

| Region | Content | Items |
|---|---|---|
| Filters | stage, state (active, stalled, converted), lane, source, search by name or email | `select` `toggle-group` `input-group` |
| Table | person or company, stage, state, days quiet, likelihood ("Not scored" when no fields are mapped), relationship (hot, warm, cold), value (USD; other currencies shown in their own code, never converted), source, first touch channel, last touch | `data-table` `badge` `tooltip` |
| Journey sheet `?lead=` (560) | touches on a time axis by stage; contact facts; Trakyo events newest first (clicks, visits, forms with answers folded, bookings, payments with amounts) when merged; link to the CRM record | `sheet` `timeline-strip` `item` `collapsible` `button` |

### 3.7 Archive `/funnel/archive`

Decayed journeys (`data-table`), plus the line "Closed Lost: {n} excluded" (`typography`). Read-only.

### 3.8 Lead magnets `/funnel/lead-magnets`

| Region | Content | Items |
|---|---|---|
| Charts | pages that went live per week over 12 weeks; where leads land (email or booking) | `bar-chart` `share-bar` |
| Status filter | All, Draft, Live, Paused, Archived (`?status=`) | `toggle-group` |
| Table | Name, What they get, Link (with copy), Lands, Captures, Status (inline select), Went live, row menu Edit / Delete | `data-table` `button` `badge` `select` `dropdown-menu` |
| Register sheet `?magnet=new\|<id>` | name (1 to 120), offer, live URL, destination email or booking, campaign, status, notes | `sheet` `field` `label` `input` `textarea` `radio-group` `select` `error-line` `button` |
| Delete | "Deletes the register entry. The page itself is not touched." | `alert-dialog` |

Captures: the count of Trakyo events in the period whose landing URL host plus path equals the magnet's (trailing slash ignored, query ignored), for `live` magnets. Without a live Trakyo connection the cell reads "Not tracked" with a Set up link (GladOS LM-3: never 0).

### 3.9 States

| State | When | Shows |
|---|---|---|
| `loading` | query pending | skeletons at loaded sizes |
| `not_configured` | no CRM source keyed (Overview, Journeys, Archive) or no Trakyo key (Attribution) | `empty` "Connect Attio or GoHighLevel to see your journeys." with Set up links and "Preview with sample data" |
| `empty` | keyed, zero journeys in the period | "No journeys in this period." |
| `partial` | one source errors while another is live | banner naming the source and its real error; that chip shows Error |
| `error` | every keyed source fails | `error-line` with the provider's message and Retry |
| `rate_limited` | provider 429 | "Attio is rate limiting. Retrying in {s} s." |
| `ready` | | |
| `sample` | `?sample=1` | sample world with `sample-badge`; writes disabled and answer 409 |

Lead magnets has `loading`, `empty` ("No lead magnets registered yet." with Register), `error`, `ready`; it never needs a key.

---

## 4. Data (migrations 206 to 208, all RLS per SPEC §6.2)

| Migration | Table | Columns and constraints |
|---|---|---|
| `206_fos_funnel_settings.sql` | `fos_funnel_settings` | workspace_id PK, source_order text[] default `{attio,gohighlevel,businessos_crm}`, likelihood_fields jsonb (per source: field slug, weight), updated_by, updated_at |
| `206_fos_funnel_settings.sql` | `fos_funnel_stage_maps` | workspace_id, source (`attio`, `gohighlevel`, `businessos_crm`), external_stage text, stage (`first_touch`, `engaged`, `nurtured`, `opted_in`, `converted`, `excluded`); PK (workspace_id, source, external_stage). Rows exist only when an admin saves a map; absent rows use the default rules (§6.2) |
| `207_fos_lead_magnets.sql` | `fos_lead_magnets` | id uuid, workspace_id, name text check (char_length between 1 and 120), offer text not null, live_url text null check (live_url ~ '^https://[^/@]+(/\|$)'), destination (`email`, `booking`), campaign text null, status (`draft`, `live`, `paused`, `archived`) default `draft`, went_live_at null, notes text null, created_by, created_at, updated_at; index (workspace_id, status) |
| `208_fos_funnel_daily.sql` | `fos_funnel_daily` | workspace_id, day date, source, stage, lane (`organic`, `ads`, `crm`), count int, converted_value_cents bigint null (USD only); PK (workspace_id, day, source, stage, lane). No names, emails or record ids |

Journeys, touches, contacts and Trakyo events are never written to Postgres. They are read live and cached in process (60 s fresh, 10 min stale, keyed by workspace, source and params), in Redis when present.

---

## 5. API

All under `/api/v1/fos/funnel/**`, behind `platform.RequireWorkspace`. `?sample=1` on any GET returns the sample world with `sample: true`; writes with it answer 409.

| Method and path | Role | Class | Body or query | Returns | Errors |
|---|---|---|---|---|---|
| GET `/funnel/status` | member | read | | `{sources: [{slug, state, error?, checked_at}], sample_available: true}` | |
| GET `/funnel/overview` | member | read | `period, grain, compare, lane` | `{stages: [{stage, count, organic, ads, crm, conv_from_prev}], stats, trend, attention: {push_now, save_now}, decay_map, closed_lost, sources}` | 503 `not_configured` |
| GET `/funnel/journeys` | member | read | `stage, state, lane, source, q, period, limit, cursor` | `{items: [Journey], next_cursor}` | |
| GET `/funnel/journeys/:id` | member | read | id = `<source>:<record id>` | `Journey` with touches and merged Trakyo events | 404 |
| GET `/funnel/archive` | member | read | `limit, cursor` | `{items, next_cursor, closed_lost}` | |
| GET `/funnel/attribution` | member | read | `period (7d, 30d, 90d), touch` | `{headline, steps, content, channels, timeseries}` | 503, 502 (403 scope named in `detail`) |
| GET `/funnel/attribution/leads` | member | read | `sort=warmth, limit, cursor` | `{items, next_cursor}` | |
| GET `/funnel/attribution/leads/:id/events` | member | read | | `{events}` newest first | |
| POST `/funnel/refresh` | manager | read | | 202; busts the workspace cache | |
| GET `/funnel/settings` | member | read | | settings plus stage maps with the default rule shown for unmapped stages | |
| PUT `/funnel/settings` | admin | write | `{source_order?, likelihood_fields?, stage_maps?: [{source, external_stage, stage}]}` | settings | 400 unknown stage |
| GET `/funnel/lead-magnets` | member | read | `status, limit, cursor` | `{items: [LeadMagnet + captures], next_cursor}` | |
| GET `/funnel/lead-magnets/charts` | member | read | | `{went_live_by_week[12], lands: {email, booking}}` | |
| POST `/funnel/lead-magnets` | manager | write | `LeadMagnetInput` + `Idempotency-Key` | 201 | 400 `invalid_url` "Use an https link with no username or password in it." |
| PATCH `/funnel/lead-magnets/:id` | manager | write | partial `LeadMagnetInput` | 200 | 400, 404 |
| DELETE `/funnel/lead-magnets/:id` | manager | destroy | `confirm=1` | 204 | 412 `confirm_required` with the loss sentence |

**Shapes.**
- `Journey {id, source, stage, state (active, stalled, decayed, converted), days_quiet, decay (0 to 1), likelihood (20 to 100 or null), relationship (hot, warm, cold or null), value {amount, currency} or null, person, company, role, email, phone, linkedin, crm_url, created_at, touches: [{seq, stage, channel, label, source, at}]}`. Channels: `organic`, `ads`, `dm`, `email`, `webinar`, `call`, `checkout`, `crm`.
- `LeadMagnetInput {name, offer, live_url?, destination, campaign?, status, notes?}`. This schema is also the input of the `lead_magnet_register` tool, so a skill that registers pages posts the same shape. `went_live_at` is set by the server the first time status becomes `live` and never cleared.
- Captures: `{state: tracked, count}` or `{state: not_tracked, setup: "/connections#trakyo"}`.

**Events** (topic `funnel`, SPEC §6.5; each also writes `fos_activity`): `lead_magnet.created`, `lead_magnet.updated`, `lead_magnet.deleted`, `sources.state_changed`, `daily.written`.

---

## 6. Jobs, integrations, env, metering and spend

### 6.1 Sources

| Source | Reads | Keys (workspace secret wins over env) | Mapping |
|---|---|---|---|
| Attio | deals with stage status and `active_from`, value, qualification fields; people and companies joined | `ATTIO_API_KEY` | default stage map (§6.2); Closed Lost excluded but counted; unknown stages skipped, never fatal |
| GoHighLevel | pipelines with stages and positions; opportunities | `GHL_API_KEY`, `GHL_LOCATION_ID` | position rule (§6.2); `won` is converted regardless of stage |
| Trakyo | `GET /v1/funnel`, `/v1/content`, `/v1/sources`, `/v1/metrics?compare=previous`, `/v1/metrics/timeseries`, `/v1/leads?sort=warmth&include_touchpoints=true`, `/v1/leads/{id}/events` (7 of its 41 endpoints) | `TRAKYO_API_KEY`, `TRAKYO_ACCOUNT_ID`; scopes `metrics:read`, `leads:read` | replaces each journey's first touch; merges by email, then person name, then deal name |
| BusinessOS CRM (optional, M04-B07) | upstream `deals` and `pipelines` for the workspace | none | position rule, as GHL |

Request paths and response fields for Attio and GHL are pinned by recorded fixtures at build time, taken from the providers' public API docs; GladOS's connector shapes are the reference. Reads run in parallel per source with a 10 s timeout. A failing source never blocks the others (state `partial`).

### 6.2 Stage model (ported, binding)

| Rule | Value |
|---|---|
| Stages, in order | `first_touch`, `engaged`, `nurtured`, `opted_in`, `converted` |
| `STALL_DAYS` | 7: a journey past `first_touch` and not converted, quiet more than 7 days, is `stalled` |
| `DECAY_FADE_START` | 21 |
| `DECAY_DAYS` | 90: quiet more than 90 days is `decayed` (Archive) |
| `decayFactor(days, stage)` | 0 when converted; else clamp((days - 21) / (90 - 21), 0, 1) |
| Days quiet | whole days from the last touch (else created date) to now, UTC |
| `first_touch` | never stalls; still decays after 90 quiet days |
| Push now | active, not converted, likelihood at least 70, decay exactly 0; sort days quiet ascending then likelihood descending; at most 4 |
| Save now | not decayed, not converted, decay above 0; sort likelihood descending then days quiet descending; at most 4 |
| Attio default map | New Lead to first_touch; Contacted to engaged; Nurture to nurtured; Discovery, Technical Scoping, Generating Proposal, Proposal Sent to opted_in; Onboarding, Closed Won to converted; Closed Lost excluded. Names not in the map fall back to the position rule on Attio's status order |
| Position rule (GHL, BusinessOS CRM, unmapped Attio) | first stage `first_touch`; fraction = index / (count - 1); under 0.4 `engaged`; under 0.75 `nurtured`; else `opted_in`; a stage name matching `/nurtur/i` is `nurtured`; won is `converted` |
| Likelihood | 20 + the weights of mapped qualification fields that are filled, capped at 100. Attio default fields: budget range 20, pain points 20, timeline 15, project description 10, deal value above 0: 15. With no fields mapped, likelihood is null ("Not scored") and the journey never enters Push now |
| Relationship | hot at 70 or more, warm at 40 or more, else cold; null when likelihood is null |
| Touches | one touch per stage reached, labelled with the source stage name; Trakyo touchpoints replace the first touch when merged |

### 6.3 Jobs

| Job | When | Does |
|---|---|---|
| `fos-funnel-daily` | 00:10 UTC, loops workspaces | per live source: stage by lane counts and USD converted value into `fos_funnel_daily`; a source not live writes nothing (the gap stays a gap) |

### 6.4 Env, metering, spend

- Env: `ATTIO_API_KEY`, `GHL_API_KEY`, `GHL_LOCATION_ID`, `TRAKYO_API_KEY`, `TRAKYO_ACCOUNT_ID` (SPEC §11), plus `TRAKYO_BASE_URL` (default from Trakyo's API docs, pinned at build). Workspace values come from M10 `fos_workspace_secrets`.
- Connection entries are M10's `attio`, `gohighlevel` (alias `ghl`) and `trakyo`; M04 reads their states and keys and never stores keys itself. M04 supplies the recorded Trakyo check fixture that M10 Q4 waits on (a metrics read with a 1-day window). States per SPEC §6.7.
- No module spends money: these reads are covered by the customer's own plans. No `fos_usage_events` rows; no spend gate calls.

### 6.5 Fakes and sample

`FOS_FAKES` gains `attio`, `gohighlevel`, `trakyo`: source fakes behind M04's own source interfaces (M10's catalogue lists no connection fake for these three; these do not change M10's checks), with scenarios `ok`, `slow`, `error`, `not_configured`, plus `rate_limited`). The sample world is deterministic raw replies shaped exactly like the provider APIs (7d, 30d, 90d for Trakyo) run through the same parsers, so keying a source swaps data and nothing else. Sample data is never cached under live keys and never written.

---

## 7. Agent tools

| Tool | Class | Args | Returns |
|---|---|---|---|
| `funnel_overview` | read | `{period?, lane?}` | stage counts, conversion, stats |
| `funnel_attention` | read | `{}` | Push now and Save now with reasons ("likelihood 80, 2 days quiet") |
| `funnel_journeys` | read | `{stage?, state?, source?, q?, limit? (20)}` | journeys |
| `funnel_journey` | read | `{id}` | one journey with touches and Trakyo events |
| `funnel_attribution` | read | `{period?, touch?}` | content and channel attribution |
| `lead_magnets_list` | read | `{status?}` | register rows with captures |
| `lead_magnet_register` | write | `LeadMagnetInput` | new row |
| `lead_magnet_update` | write | `{id, ...partial}` | row |
| `lead_magnet_delete` | destroy | `{id}` | approval states "Deletes the register entry for {name}. The page itself is not touched." |

---

## 8. Build items

"Keys": `none` means fakes only; `live: <KEY>` is a live check logged as a blocker when the key is absent (the item is still done on fakes).

| Id | Item | Keys | Done when |
|---|---|---|---|
| M04-B01 | Migrations 206 to 208, `store.go` | none | migration test; tenancy suite covers the four tables; `TestLeadMagnetURLCheck` (http, userinfo and empty host refused at the DB) |
| M04-B02 | Stage model: `decayFactor`, `journeyMeta`, `attentionQueue`, Attio map, position rule, likelihood, relationship | none | `TestDecayFactor` (21 d gives 0, 55.5 d gives 0.5, 90 d gives 1, converted gives 0); `TestJourneyMeta` (first touch at 30 d active, engaged at 8 d stalled, 91 d decayed); `TestAttentionQueue` (cap 4, both sort orders, a fading hot lead is a save, not a push); `TestPositionRule` (5 stages give first_touch, engaged, nurtured, opted_in, opted_in; "Nurture 2 Weeks" last gives nurtured; won gives converted); `TestLikelihood` (all Attio fields 100, none 20, unmapped null) |
| M04-B03 | Attio source: deals, people and companies join, Closed Lost count | none; live: `ATTIO_API_KEY` | `TestAttioMap` on recorded fixtures |
| M04-B04 | GoHighLevel source | none; live: `GHL_API_KEY`, `GHL_LOCATION_ID` | `TestGHLMap` on recorded fixtures |
| M04-B05 | Trakyo attribution: the 7 reads, parsers (unknown fields ignored, money strings parsed once), first and last touch, top 7 plus remainder, `low_sample`, merge by email then name then deal name | none; live: `TRAKYO_API_KEY` | `TestTrakyoAttribution` (remainder never negative; "Untracked" when only unattributed traffic is left); `TestTrakyoMerge` |
| M04-B06 | Lead magnets CRUD, URL validation, `went_live_at`, captures | none | `TestLeadMagnetCRUD`; `TestCapturesNotTracked` (no Trakyo: `not_tracked`, never 0); `TestCapturesHostPath` |
| M04-B07 | BusinessOS CRM source, built only if upstream `deals` and `pipelines` carry `workspace_id` (checked from `schema.sql` at build time); otherwise skipped and logged | none | `TestUpstreamCRMMap` with two deals in workspace A and none leaking from B |
| M04-B08 | `fos-funnel-daily` | none | `TestDailyWritesNoPII` (columns only); `TestDailySkipsDeadSource` |
| M04-B09 | Read cache and error mapping (429 with retry seconds, 403 scope named, timeouts to 502) | none | `TestFunnelCacheSWR`; `TestPartialSources` |
| M04-B10 | Fakes and sample world | none | `TestSampleSameParsers`; `TestSampleReadOnly` (writes 409) |
| M04-B11 | Agent tools | none | `TestFunnelToolClasses`; `TestLeadMagnetDeleteNeedsApproval` |
| M04-B12 | Events and activity | none | `TestFunnelEvents` |
| M04-A01 | `openapi.yaml` for `/fos/funnel/**`, `LeadMagnetInput` shared with the tool schema | none | `scripts/fos/contract-check` green; `npm run api:gen` clean |
| M04-A02 | `x-sse-events` for topic `funnel` | none | contract check |
| M04-U01 | Module frame, tabs, source chips with Set up links | none | `web/tests/funnel/frame.spec.ts` |
| M04-U02 | Overview | none | `funnel/overview.spec.ts`: sample shows five steps and a 4-item Push now; no key shows Not set up and the preview button |
| M04-U03 | Attribution | none | `funnel/attribution.spec.ts`: touch toggle re-ranks the leaderboard; `low_sample` shows "low sample" |
| M04-U04 | Journeys and the journey sheet | none | `funnel/journeys.spec.ts`: non-USD value shows its own currency; `?lead=` opens the sheet with events newest first |
| M04-U05 | Archive | none | `funnel/archive.spec.ts`: Closed Lost line |
| M04-U06 | Lead magnets | none | `funnel/lead-magnets.spec.ts`: http URL rejected with the sentence; delete confirm; Captures "Not tracked" with Set up link |
| M04-U07 | Honesty | none | `web/tests/honesty.spec.ts` covers `/funnel/**`: every source `not_set_up` gives Not set up plus Set up link and no stage numbers |

---

## 9. Tests

- **Go:** every `Test*` in §8, the tenancy suite over `/fos/funnel/**` (404 on other workspaces' magnet ids; member gets 403 on writes), contract check.
- **Web:** vitest for `useFunnelParams` (typed params, defaults `period=90d`, `compare=previous`), Playwright specs of §8 U items on fakes, route smoke for the five routes and both sheet params, API smoke for every GET.
- **Live checks (logged, never gate):** LF-1 Attio map on Brody's pipeline (counts per stage match Attio's own view); LF-2 GHL map on one location; LF-3 Trakyo seven reads answer 200 with the key's scopes.

---

## 10. Out of scope

- **A native funnel builder:** pages, forms, hosting, email sequences, checkout. FounderOS registers lead magnets; it does not build or host them.
- Writing to any CRM (stage moves, notes, tasks) and Trakyo writes (lead notes, link and QR management, which GladOS ran behind `GLADOS_WRITES`).
- Meta Ads as a source, ventures, currency conversion, the GladOS radial space and share river visuals, local seed journeys (`funnel_contacts`, `funnel_touches`).
- Storing journeys or contact data.

---

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Upstream CRM tie-in | Built only if cheap: a read-only fourth source when upstream `deals` and `pipelines` are workspace-scoped (M04-B07); otherwise skipped and logged |
| Q2 | Attio stage names are one operator's pipeline | They are the default map only; any workspace can override per stage in Settings, and unknown names fall back to the position rule |
| Q3 | Where Lead magnets lives | `/funnel/lead-magnets` tab; SPEC §7.3 has no separate sidebar item |
| Q4 | Trakyo writes (notes, links) | Out of scope for this run; a later item would use `write` and `destroy` classes through approvals |
| Q5 | Trend history before the first daily job | "Not recorded"; no backfill from CRM history in this run |
