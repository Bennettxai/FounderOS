# FounderOS 2.0 setup

Sections are added by the module that reads each setting. Values go in the
install's `.env` (never committed); `.env.example` lists every name.

## Connections

The Connections screen (`/connections`) shows each tool as Live, Key saved,
Error or Not set up. Live only ever means a free health check passed against the
key in use within the last 15 minutes. A key that is only present reads Key
saved. A fake (`FOS_FAKES`) never reads Live.

Where keys come from:

- **Install keys** (OptimalEngine, Cloud computers, the Content Lab engine) are
  read from the install's `.env` only. Set them there and restart.
- **Workspace keys** (models, Zernio, Apify, Trakyo, Attio, GoHighLevel,
  Stripe, ManyChat) can be saved per workspace by an admin in Connections; a
  saved key wins over the install's `.env`. Saved keys are sealed with
  `TOKEN_ENCRYPTION_KEY`, shown only as "Saved, ends a1b2" (no ending under 12
  characters, and only to managers and up), and never sent back.
- **Sign-ins** (Gmail, Google Calendar, Outlook, Slack, Notion, Linear, HubSpot,
  ClickUp, Airtable) are per person. The install needs the provider's OAuth app.

Settings:

| Variable | What |
|---|---|
| `FOS_CONNECTIONS_CHECK_INTERVAL` | Seconds between background checks (default 600). Reads also recheck after 60 s, without waiting |
| `FOS_TEST_FORCE_CONNECTIONS` | Test only. `not_set_up` forces every connection to Not set up; the server refuses to start with it unless `ENVIRONMENT=test` |
| `BASE_URL` | The API's own address, used for the packaged app's OAuth hand-off (default `http://localhost:8001`) |

<a id="connections-optimalengine"></a>
### OptimalEngine

`OPTIMAL_ENGINE_URL` and `OPTIMAL_BOOTSTRAP_KEY` (auth is always on). Each
workspace gets its own scoped key, made by FounderOS; the check calls
`GET /api/health` with it. A degraded engine stays Live with its warnings
shown ("Embedder down. Search is keyword only."). Repair re-makes a broken link.

<a id="connections-cloud-computers"></a>
### Cloud computers

`FOS_MIOSA_API_KEY` and `MIOSA_BASE_URL`. Leave upstream's `MIOSA_API_KEY`
unset. The check reads the credits balance.

Compute (M06) polls FounderOS Compute; webhooks are off by default. To turn
them on, set `FOS_MIOSA_WEBHOOK_SECRET` and `FOS_MIOSA_WEBHOOK_SCHEME=hmac-sha256`
with a public https `BASE_URL`: FounderOS then registers
`POST /api/v1/fos-hooks/miosa` once, and polling slows to every 5 minutes while
deliveries arrive. MIOSA's event names and signature scheme aren't documented
yet, so the check is a stub until the first live delivery. `MIOSA_CENTS_PER_CREDIT`
overrides 1 credit = 1 cent for the rates and the Credits screen.

<a id="connections-content-lab"></a>
### Content Lab engine

`CINTEL_URL` and `CINTEL_INTERNAL_KEY`. The check calls `/api/v1/health`, then
`/api/v1/health/details` with the internal key; Apify and Gemini show as their
own capabilities.

<a id="connections-model-provider"></a>
### Model provider

`ANTHROPIC_API_KEY`, or a gateway with `LLM_GATEWAY_URL` and `LLM_GATEWAY_KEY`.
The check lists models, which spends no tokens.

<a id="connections-zernio"></a>
### Zernio

`ZERNIO_API_KEY`. Its read-only check isn't pinned yet, so it reads Key saved.

<a id="connections-apify"></a>
### Apify

`APIFY_TOKEN`. The check calls `GET /v2/users/me`.

<a id="connections-trakyo"></a>
### Trakyo

`TRAKYO_API_KEY` and `TRAKYO_ACCOUNT_ID`. Its read-only check isn't pinned yet,
so it reads Key saved.
Funnel (M04) reads seven Trakyo endpoints with the scopes `metrics:read` and
`leads:read`; a missing scope shows by name. `TRAKYO_BASE_URL` is optional
(default `https://api.trakyo.io/v1`). `FOS_FAKES=attio,gohighlevel,trakyo`
serves Funnel's sample world through the real clients instead.

<a id="connections-attio"></a>
### Attio

`ATTIO_API_KEY`. The check calls `GET /v2/self` and needs the token active.

<a id="connections-gohighlevel"></a>
### GoHighLevel

`GHL_API_KEY` and `GHL_LOCATION_ID`. The check reads the location.

<a id="connections-stripe"></a>
### Stripe

`STRIPE_SECRET_KEY` (and `STRIPE_WEBHOOK_SECRET`, stored but not checked). The
check reads the balance; a test key shows "Test mode".

Usage → Billing (M11) reads the install's `STRIPE_SECRET_KEY` and sells three
plans whose Stripe Price ids go in `STRIPE_PRICE_PRO`, `STRIPE_PRICE_GROWTH` and
`STRIPE_PRICE_BUSINESS`. Without the key every billing route answers Not set
up. With a live key (`sk_live_`), Choose a plan refuses until
`FOS_LIVE_SPEND_OK=1`; the portal and invoices still read. Stripe can reach the
webhook (`POST /api/v1/fos-hooks/stripe`, signed with `STRIPE_WEBHOOK_SECRET`)
only when `BASE_URL` is public; otherwise Billing reads Stripe when it opens and
every 6 hours.

<a id="connections-manychat"></a>
### ManyChat

`MANYCHAT_API_KEY`. The check calls `GET /fb/page/getInfo`.

<a id="connections-google"></a>
### Gmail and Google Calendar

One Google OAuth app (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, its redirect
URI pointing at the backend's `/api/integrations/google/callback`). Each person
connects their own account; disconnecting one disconnects both.

<a id="connections-microsoft"></a>
### Outlook

`MICROSOFT_CLIENT_ID` and its secret and redirect URI.

<a id="connections-slack"></a>
<a id="connections-notion"></a>
<a id="connections-linear"></a>
<a id="connections-hubspot"></a>
<a id="connections-clickup"></a>
<a id="connections-airtable"></a>
### Slack, Notion, Linear, HubSpot, ClickUp, Airtable

Each needs its OAuth app: `SLACK_CLIENT_ID`, `NOTION_CLIENT_ID`,
`LINEAR_CLIENT_ID`, `HUBSPOT_CLIENT_ID`, `CLICKUP_CLIENT_ID`,
`AIRTABLE_CLIENT_ID`, each with its secret and redirect URI.

<a id="connections-fathom"></a>
### Fathom

Fathom signs in with an API key per person; it has no free identity call, so a
connected account reads Key saved ("Signed in, not checked").

### The packaged app and OAuth

Upstream's OAuth callback redirects only to http origins and its own scheme, so
the packaged app's sign-in lands on `/api/v1/fos/connections/oauth/done/<token>`
(a slug signed with `SECRET_KEY`), which opens `founderos://connections/<slug>`.
For Google, the callback must allow the API's origin: set
`PRODUCTION_FRONTEND_URL` to `BASE_URL` on packaged installs.

## Brain

The Brain (`/brain`) reads OptimalEngine through Go only; the app never sees
the engine's URL or a key. It shows the engine's state honestly: Live,
Snapshot (Go's own last good read, used for up to 24 hours while the engine is
unreachable), Down (with the real error) or Not set up. "Keyword search" shows
when the engine's embedder is down.

| Variable | What |
|---|---|
| `FOS_BRAIN_UPLOAD_MAX_MB` | The largest file Brain files accepts, per file (default 20; at most 10 files at a time). Text files are sent as text and capped at 1 MB |
| `FOS_BRAIN_URL_FETCH_MAX_MB` | The largest web page "Add a website" fetches (default 5). One page, no crawl, no JavaScript; private and local addresses are refused |
| `FOS_BRAIN_EVENTS` | `on` (default) or `off`. Live Brain events (reads, writes, ingests and graph changes, from real operations only) and the 7-day log Replay plays. `off` sends and keeps nothing, and the Brain shows "Live events off" |
| `FOS_INSTRUMENT` | `off` (default) or `on`. The Instrument Brain and the creatures; while off the app keeps 2.1's Brain and avatars. It turns on once the look-dev sheet is approved |

Ask needs a model provider (see Model provider above); search works without one.

## Work (the canvas)

Work (`/work`) needs nothing set up. Each member gets an empty "Work" space on
first visit. Window kinds whose service isn't connected keep their frame and
show Not configured with a Set up link (cloud browsers and computers need
MIOSA). How many windows run live at once comes from budgets measured on the
build machine and compiled in; it isn't a setting.

| Variable | What |
|---|---|
| `FOS_CANVAS_BUDGETS` | Tests only. A JSON object that overrides the live-window budgets, for example `{"iframe":2,"webgl":4}`. Leave it unset; an invalid value is ignored and logged once |
| `FOS_E2E_CANVAS_PORT` | Tests only. The port of the canvas perf build's preview (default 5394) |
