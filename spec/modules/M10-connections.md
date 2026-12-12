# M10 Connections

Version 1, 2026-11-22. Phase P1, library wave W2. Depends on platform (X06 to X17) and M12 (permission registry,
bring-up registry). Migrations 172 to 173. Go package `desktop/backend-go/internal/founderos/connections`, web
`web/src/modules/connections/`.

---

## 1. Purpose and done

Connections is the one place that knows what FounderOS can reach and whether it really works. It merges the upstream
OAuth providers, the FounderOS service connections and the catalogue-only tools into one catalogue; derives an
honest state for each from a live health call; stores workspace keys encrypted, masked and never echoed; runs the
connect flows; and gives every other module the `SetupLink` contract and the Go `Require` gate.

Done when:
- the catalogue has 69 entries (10 OAuth, 11 service, 48 catalogue-only) generated from one Go source;
- no entry is ever Live without a successful health call made against its current credential in the last 15 minutes,
  and no fake is ever Live;
- no API response, log line, activity row or idempotency record contains a secret;
- `/connections#<slug>` opens that entry from anywhere, and every module's Set up link is built by `setupHrefFor`;
- the honesty test (§9) passes over every route with every connection forced to Not set up.

## 2. Sources

| Fact | Where (read 2026-11-22) |
|---|---|
| Four states and their wording; "Connected" never shown for a key alone; honesty test | SPEC §6.7 |
| Secrets in `fos_workspace_secrets` (id, workspace_id, slug, name, ciphertext, nonce, last4, verified_at, verify_error, created_by), AES-256-GCM with `TOKEN_ENCRYPTION_KEY`; install keys from env | SPEC §6.8, §7.1 |
| 503 `not_configured` with a `setup` href | SPEC §6.3 |
| Fakes never Live; `Fakes on` badge | SPEC §6.13 |
| No "BusinessOS" or "MIOSA" text in the UI | SPEC X02 |
| `capabilityStatus()`: Live, Key saved (`unverified`), Error, Not set up; per-capability states | glados-private `lib/connectors/types.ts` |
| 69-entry catalogue, 11 categories, `connectorId`, `envKeys`; catalogue-only tiles can't claim Connected or hold a made-up key; `setupHrefFor` returns `/integrations#<slug>` or the board | glados-private `lib/integrations-catalog.ts`; research/03 §10 |
| SWR checks (60 s fresh, 10 min stale); a thrown check becomes `error` | research/03 §10 |
| Upstream provider interface (`GetAuthURL`, `ExchangeCode`, `RefreshToken`, `GetConnectionStatus`, `Disconnect`, `SaveToken`, `GetToken`); OAuth state with user id and redirect; tokens per user in `credential_vault` | `internal/integrations/types.go`, `oauth.go`; research/01 §5.7 |
| Registered OAuth providers: google (calendar, gmail), microsoft (calendar, mail), notion, slack, linear, hubspot, fathom, clickup, airtable | `internal/integrations/providers/register.go` |
| Upstream routes `GET /api/integrations/oauth/:provider/start`, `/callback`, `GET /api/integrations`, `GET /:provider/status`, `DELETE /:provider` | `internal/integrations/handler.go:82-94` |
| Health calls: OE `GET /api/health` (needs a key when auth is on; `degraded`, `warnings`), CINTEL `GET /api/v1/health` and `/health/details` (`X-Internal-Key`), MIOSA `credits.balance()` | research/05 §1.3, §1.10, §2.2, §2.11, §3.8, cross-service notes |
| Library items and wave; `connections` block (new in W2) | library SPEC §11.0 |

## 3. Screens

Library items are W1 and W2 only. The card is the W2 `connections` block's card; everything else composes W2 items.

### 3.1 Board `/connections`

| Region | Library items | Content |
|---|---|---|
| Header | `typography`, `badge` | "Connections". Summary "12 live · 3 key saved · 1 error · 53 not set up". `badge` "Fakes on: llm, miosa" when any fake is active |
| Filters | `input-group` (search), `toggle-group` (All, Live, Key saved, Error, Not set up), `select` (category) | Filters are typed search params |
| Core | `connections` block cards | Model provider, OptimalEngine, Cloud computers, Content Lab engine. Always first |
| Your tools | cards | Every other entry with a credential (Live, Key saved, Error) |
| Popular, not set up yet | cards | Popular entries in Not set up; hidden when empty |
| Browse by category | `collapsible` per category, cards | 12 categories (§4.3), skipping empty ones |
| Card | block card: `avatar` (lettermark), name, tagline, state `badge`, `badge` "Fake" when faked, detail line, one action `button` | Anchor `id=<slug>`. Action is Set up, Test, Connect or Reconnect by kind and state. Catalogue-only cards say "No connector yet" and have no action |

States: `loading` (12 `skeleton` cards), `error` (`error-line` with retry), `ready`, empty search (`empty` "No tools
match"). Members see states but no forms ("Admins save keys"). The board itself has no Not configured state.

### 3.2 Connection sheet (opened by a card or by the hash)

| Region | Library items | Content |
|---|---|---|
| Header | `typography`, state `badge`, `badge` "Fake" | Name; source line: "Workspace key", "Set by the install", or "Signed in as b***@domain.com" |
| Capabilities | `item` group, `badge` per capability | For example Content Lab engine: Service, Apify, Gemini; Gmail: Read, Send |
| Key form (workspace scope, admin+) | `field`, `label`, `input` (`type=password`, always empty), `button` Save, `button` Remove per field, `alert-dialog` | Placeholder "Saved, ends a1b2" or "Saved" (no last 4 under 12 chars) or "Not saved". Last 4 only for manager+. The value typed is never re-shown after save |
| Install scope | `typography`, `kbd` | Env var names and "Set these in the install's .env and restart. See SETUP.md, Connections." No form |
| OAuth | `button` Connect or Reconnect, `button` Disconnect, `alert-dialog`, `typography` | "3 members connected". Install without the provider's OAuth app: Not set up, "This install has no Google OAuth app" |
| Last check | `typography`, `error-line`, `alert` (warnings) | "Checked 2 min ago in 184 ms", or the real error. OE degraded: "Embedder down. Search is keyword only." Stripe test key: `badge` "Test mode" |
| Test | `button` with `spinner` | manager+; 10 s timeout |
| Return | `button` | With `?return=/studio`: "Back to Studio" once the entry is Live or Key saved |
| Catalogue-only | `empty` | "No connector in FounderOS yet, so there is nothing to connect." |

States: `loading`, `saving`, `testing`, `ready`, `error`. Remove asks through the 412 round trip and the
`alert-dialog` shows the loss sentence ("Studio stops posting through Zernio").

### 3.3 Deep links

- `/connections#<slug>` scrolls the card into view, focuses it and opens its sheet when the entry isn't Live. Aliases
  resolve first (§5.6).
- `?return=<path>` is kept through the flow. It must start with `/` and not `//`; anything else is dropped.
- OAuth on desktop opens the system browser. The upstream callback redirects to `founderos://connections/<slug>`
  (packaged) or `http://localhost:5300/connections#<slug>` (dev); Electron routes the deep link to the sheet and the
  board refetches. Any other redirect target is refused.

## 4. Data

### 4.1 Tables used, not owned

| Table | Owner | Use |
|---|---|---|
| `fos_workspace_secrets` | platform | ciphertext per `(workspace_id, slug, name)`; `last4`; `verified_at` and `verify_error` updated by every check of a workspace-sourced key |
| `fos_service_links` | platform | OE link state and `oe_key_ref` (the scoped key is a secrets row with slug `optimalengine`, name `scoped_key`, shown as "Managed by FounderOS") |
| `credential_vault`, `*_oauth_tokens`, `user_integrations` | upstream | per-user OAuth tokens, read through the provider interface only |

### 4.2 Migrations 172 and 173

**`172_fos_connections_status.sql`: `fos_connection_status`** (latest check per subject)

| Column | Type | Rule |
|---|---|---|
| id | uuid PK | |
| workspace_id | uuid not null | cascade |
| slug | text not null | catalogue slug |
| capability | text not null default `''` | `''` is the entry's main check |
| subject_user_id | text null | OAuth checks are per user |
| ok | boolean not null | |
| checked_at | timestamptz not null | |
| ok_at | timestamptz null | last success |
| cred_fp | bytea not null | first 16 bytes of HMAC-SHA256(`TOKEN_ENCRYPTION_KEY`, credential) at check time |
| latency_ms, http_status | int null | |
| error_code | text null | stable code (`unauthorized`, `timeout`, `unreachable`, `refused`, `bad_response`) |
| detail | text null | at most 500 chars, passed through the redactor |
| degraded | boolean default false | |
| warnings | jsonb default `[]` | |
| meta | jsonb default `{}` | non-secret facts (account name, `livemode`) |
| fake | boolean not null | |

Unique index on `(workspace_id, slug, capability, coalesce(subject_user_id, ''))`.

**`173_fos_connections_config.sql`: `fos_connection_config`** (non-secret fields only)

workspace_id, slug, name, value (text, at most 500), updated_by, updated_at; PK `(workspace_id, slug, name)`. The Go
layer refuses any field the catalogue marks secret.

Both tables: RLS enabled and forced, the §6.2 policy, workspace index.

### 4.3 The catalogue (code, `connections/catalog.go`)

Entry fields: `slug`, `name`, `tagline`, `category`, `kind` (`oauth`, `service`, `catalogue`), `provider` (upstream
name, OAuth only), `scope` (`user`, `install`, `workspace_or_install`, `none`), `fields[] {name, label, secret,
required, pattern}`, `capabilities[]`, `check`, `fake` (the `FOS_FAKES` key), `popular`, `aliases[]`, `bringup`
(`required`, `optional`, none), `docs` (SETUP.md anchor). Categories: GladOS's 11 plus `Core`.

**Service entries (11).** Workspace keys win over install env where scope allows.

| Slug | Name in UI | Category | Scope | Fields (* secret) | Fake | Check | Live when |
|---|---|---|---|---|---|---|---|
| `optimalengine` | OptimalEngine | Core | install | `OPTIMAL_ENGINE_URL`, `OPTIMAL_BOOTSTRAP_KEY`*; scoped key managed | `oe` | `GET /api/health` with the workspace's scoped key | 200 and `ok`; `degraded` stays Live with warnings shown |
| `miosa` | Cloud computers | Core | install | `MIOSA_API_KEY`*, `MIOSA_BASE_URL` | `miosa` | the client's credits balance call | 200 with a balance |
| `contentlab` | Content Lab engine | Core | install | `CINTEL_URL`, `CINTEL_INTERNAL_KEY`* | `cintel` | `GET /api/v1/health`, then `/api/v1/health/details` with `X-Internal-Key` | both 200; capabilities `apify` and `gemini` from details |
| `llm` | Model provider | Core | workspace_or_install | Anthropic: `ANTHROPIC_API_KEY`*; gateway: `LLM_GATEWAY_URL`, `LLM_GATEWAY_KEY`* | `llm` | Anthropic `GET /v1/models`; gateway `GET <url>/models` | 200 (no tokens spent) |
| `zernio` | Zernio | Marketing | workspace_or_install | `ZERNIO_API_KEY`* | `zernio` | read-only account call, path pinned by the M02 fixture | 200 |
| `apify` | Apify | Marketing | workspace_or_install | `APIFY_TOKEN`* | `apify` | `GET https://api.apify.com/v2/users/me` | 200 |
| `trakyo` | Trakyo | Marketing | workspace_or_install | `TRAKYO_API_KEY`*, `TRAKYO_ACCOUNT_ID` | none | read-only account call, path pinned by the M04 fixture | 200 |
| `attio` | Attio | CRM & Sales | workspace_or_install | `ATTIO_API_KEY`* | none | `GET https://api.attio.com/v2/self` | 200 and token active |
| `gohighlevel` | GoHighLevel | CRM & Sales | workspace_or_install | `GHL_API_KEY`*, `GHL_LOCATION_ID` | none | `GET /locations/{GHL_LOCATION_ID}` | 200 |
| `stripe` | Stripe | Finance | workspace_or_install | `STRIPE_SECRET_KEY`*, `STRIPE_WEBHOOK_SECRET`* (not checked) | none | `GET https://api.stripe.com/v1/balance` | 200; `livemode` in meta |
| `manychat` | ManyChat | Communication | workspace_or_install | `MANYCHAT_API_KEY`* | none | `GET https://api.manychat.com/fb/page/getInfo` | 200 with `status: success` |

**OAuth entries (10, over the 9 registered upstream providers).** Live needs the upstream status connected plus a
free identity call with the user's token.

| Slug | Provider | Capabilities | Identity call |
|---|---|---|---|
| `gmail` | google | read, send | Gmail `users/me/profile` |
| `googlecalendar` | google | events | Calendar `users/me/calendarList?maxResults=1` |
| `microsoft` (Outlook) | microsoft | mail, calendar | Graph `/v1.0/me` |
| `slack` | slack | | `auth.test` |
| `notion` | notion | | `/v1/users/me` |
| `linear` | linear | | GraphQL `viewer { id }` |
| `hubspot` | hubspot | | `/account-info/v3/details` |
| `fathom` | fathom | | none defined: stays Key saved ("Signed in, not checked") |
| `clickup` | clickup | | `/api/v2/user` |
| `airtable` | airtable | | `/v0/meta/whoami` |

**Catalogue-only (48), kind `catalogue`, scope `none`, no fields:** whatsapp, discord, telegram, zoom, plaud,
googlesheets, googledocs, trello, coda, salesforce, zendesk, intercom, github, jira, vercel, sentry, gitlab, calendly,
caldotcom, googlemeet, quickbooks, xero, paypal, wise, plaid, mailchimp, googleanalytics, meta, beehiiv, buffer,
hootsuite, webinarjam, vidalytics, googledrive, dropbox, box, onedrive, obsidian, openai, zapier, make, n8n, figma,
canva, miro, loom, typeform, arcads. Dropped from GladOS as personal or GladOS-only: robinhood, phantom, footage,
superset. GladOS `anthropic` is merged into `llm`.

**Aliases:** `anthropic` and `openai_compat` to `llm`, `email` to `gmail`, `calendar` to `googlecalendar`,
`payments` to `stripe`, `ghl` to `gohighlevel`, `cintel` to `contentlab`, `oe` to `optimalengine`, `outlook` to
`microsoft`.

Every endpoint in the two check tables outside research/05 comes from vendor docs and was not called while writing this
spec. M10-B04 pins each one with a recorded fixture and calls it live once when its key exists.

## 5. API

### 5.1 State model (one pure function, `derive`)

For each entry, capability and subject, in order:

1. No credential from any allowed source, or a catalogue-only entry: `not_set_up`.
2. The latest check failed and its `cred_fp` matches the current credential: `error`, with the real (redacted)
   error.
3. The latest check succeeded, its `cred_fp` matches, `ok_at` is under 15 minutes old, and no fake is active: `live`.
4. Anything else: `key_saved` ("Not checked yet" or "Not checked since 14:02").

Plus: `fake = true` when `FOS_FAKES` covers the entry. A fake caps the state at `key_saved`, and its absence of a
credential still reads `not_set_up`. `usable = fake or state in (live, key_saved)`; modules gate on `usable`.
`FOS_TEST_FORCE_CONNECTIONS=not_set_up` forces every entry to `not_set_up` with `usable = false`; the server refuses
to boot with it set unless `ENVIRONMENT=test`.

Wording comes only from `connectionStatus(state)`: Live (ok), Key saved (warn), Error (err), Not set up (off).

### 5.2 Go API for other modules (in process)

| Call | Returns |
|---|---|
| `connections.Status(ctx, slug)` | `{State, Usable, Fake, Detail, CheckedAt, Href}`; `slug` may be `entry.capability` |
| `connections.Require(ctx, slug)` | nil, or the 503 error `{error: {code: "not_configured", message: "Zernio is not set up", detail: {slug}, ref}, setup: "/connections#zernio"}` |
| `connections.Credential(ctx, slug, field)` | `secret.Value`: workspace secret, then install env, as the entry's scope allows |
| `connections.OAuthToken(ctx, slug, userID)` | `secret.Value` for that user's token (agents pass the user who started the thread) |

`secret.Value` prints `[redacted]` through `String`, `GoString`, `MarshalJSON`, `MarshalText` and `slog.LogValuer`.
Only `Reveal()` returns the plain text, and only service clients call it.

### 5.3 Routes (`/api/v1/fos/connections/...`)

| Method and path | Min | Class | Body, then response | Errors |
|---|---|---|---|---|
| GET `/connections` | member | read | `?q=&category=&state=&kind=`, then `{items: EntryView[], summary, next_cursor: null}` (bounded list) | |
| GET `/connections/summary` | member | read | `{live, key_saved, error, not_set_up, connectable, fakes: []}` | |
| GET `/connections/:slug` | member | read | `EntryDetail` | 404 |
| PUT `/connections/:slug/secrets` | admin | write | `{values: {FIELD: value}}` (declared secret fields, 1 to 4,096 chars), then `EntryDetail` with `state: key_saved, check: "queued"` | 400 unknown field or empty value, 400 catalogue-only, 409 install scope ("Set in the install's .env"), 429 (10 per minute) |
| DELETE `/connections/:slug/secrets/:field` | admin | destroy | 412 with the loss sentence, then `{confirm: true}`, then 204 | 404 |
| PUT `/connections/:slug/config` | admin | write | `{values: {FIELD: value}}` non-secret fields | 400 secret field |
| POST `/connections/:slug/test` | manager | read | none, then `{state, ok, latency_ms, detail, checked_at, capabilities}` | 404, 429 (one per 10 s per slug) |
| POST `/connections/:slug/oauth/start` | member | write | `{return_to?}`, then `{auth_url}` | 404 not OAuth, 409 install has no OAuth app |
| DELETE `/connections/:slug/oauth` | member | destroy | own tokens; 412, then confirm, then 204 | 404 |
| POST `/connections/optimalengine/repair` | manager | write | enqueues `fos-links-repair` for this workspace, then 202 | |

`EntryView`: `{slug, name, tagline, category, kind, scope, popular, state, label, tone, usable, fake, detail,
checked_at, source (workspace, install, user or null), capabilities: [{id, label, state, detail}],
connected_members?, setup_href}`.

`EntryDetail` adds `fields: [{name, label, secret, required, set, last4?, source, updated_at, updated_by_name}]`
(`last4` for manager+, null under 12 chars), `last_check: {ok, at, latency_ms, http_status, error_code, detail,
degraded, warnings}`, `oauth?: {connected_for_me, account_hint, scopes}`, `docs`.

The secrets routes are registered `Sensitive: true`: no body logging and no `fos_idempotency.response_body` capture.

### 5.4 Upstream wrapped

| Upstream | How |
|---|---|
| `integrations.Registry` providers | in process: `GetAuthURL(state)` with `GenerateUserStateWithRedirect(userID, redirect)`, `GetConnectionStatus`, `GetToken`, `Disconnect` |
| `GET /api/integrations/oauth/:provider/callback` | stays upstream; saves the token per user and redirects to the allowed target of §3.3 |
| `GET /api/integrations/providers` | read by a parity test only (every registered provider has an entry) |
| Upstream `/mcp/connectors`, webhook receivers | not used |

### 5.5 Events

Topic `connections`: `state_changed {slug, capability, from, to}`, `secret_set {slug, field}`, `secret_removed
{slug, field}`, `oauth_connected {slug}`, `oauth_disconnected {slug}`. Each also writes `fos_activity`; checks write
activity only on a state change. No value or last 4 appears in any event or activity row.

### 5.6 SetupLink contract (every module uses it)

`web/src/modules/connections/public.ts` is the only import other modules use:

| Export | Contract |
|---|---|
| `ConnectionSlug`, `ConnectionAlias` | generated unions from `web/src/api/catalog.gen.ts` |
| `setupHrefFor(slug, {returnTo?})` | `/connections?return=<path>#<slug>` after alias resolution; unknown slug returns `/connections` and warns in dev |
| `connectionStatus(state)` | `{label, tone}`, the only wording function |
| `useConnection(slug)` | `{state, usable, fake, detail, href, isLoading}` from one cached `GET /connections` query, invalidated by the `connections` topic |
| `<SetupLink slug hint? label? returnTo?>` | library `button` (outline, sm) rendered as a router link to `setupHrefFor`, with `tooltip` holding `hint` (the raw diagnostic). Default label "Set up" |
| `<ConnectionBadge slug>` | library `badge` with `connectionStatus` label and tone, plus "Fake" when faked |

Rules:
- Library items with their own setup slot get `state="unconfigured"` and `setupHref={setupHrefFor(slug)}`: `empty`,
  `hero-card`, `stat`, every chart.
- The region of a view that depends on a connection carries `data-depends="<slug>"` on its card root.
- Every route declares `staticData.connections: ConnectionSlug[]` (`[]` allowed).
- `scripts/fos/no-raw-setup-href` fails on a `/connections#` or `"/connections"` literal outside
  `web/src/modules/connections/`.
- Go handlers call `connections.Require(ctx, slug)` before any service call.

## 6. Jobs, integrations, env, metering and spend

| Job | Trigger | What it does |
|---|---|---|
| `fos-connections-check` | upstream scheduled job, every `FOS_CONNECTIONS_CHECK_INTERVAL` (600 s) | Loops workspaces. Checks entries with a credential whose `checked_at` is over 10 min old; 4 at a time per workspace, 10 s timeout each. Writes status; emits `state_changed` on transitions only |
| on read | `GET /connections` or `/summary` with a check over 60 s old | Enqueues a check, deduplicated by an advisory lock on `(workspace, slug)`; never blocks the response |
| on change | secret saved, OAuth callback, Test | Checks at once |

- **Checks never spend.** Only free read calls are allowed; an entry without one stays Key saved.
- **Encryption.** Upstream's AES-256-GCM helper with a fresh nonce per write. AAD `workspace_id|slug|name` when the
  helper accepts it; M10-B03 records which in `BUILD-LOG.md`.
- **Redactor.** Check errors pass through a redactor that replaces every known credential value of the workspace
  before storing or returning `detail`.
- **Env added:** `MANYCHAT_API_KEY`, `APIFY_TOKEN` (Go side), `FOS_CONNECTIONS_CHECK_INTERVAL`,
  `FOS_TEST_FORCE_CONNECTIONS` (test only). Each goes into `.env.example` and `SETUP.md` in M10-B01.
- **Bring-up.** M10 registers `keys.<slug>` steps with M12 (`llm` and `optimalengine` required; `miosa`, `gmail`,
  `stripe`, `zernio` optional).

## 7. Agent tools

| Tool | Class | Args | Returns |
|---|---|---|---|
| `connections.list` | read | `{category?, state?}` | slug, name, category, state, usable, detail |
| `connections.get` | read | `{slug}` | the entry with capabilities and its Set up href; no fields, no last 4 |
| `connections.test` | read | `{slug}` | the check result; same rate limit as the route |

Nothing that sets, rotates, removes or reads a secret, starts or ends OAuth, or writes config. A registry test pins
this.

## 8. Build items

| Id | Item | Done when | Keys |
|---|---|---|---|
| M10-B01 | Catalogue, aliases, categories, `catalog-gen` into `web/src/api/catalog.gen.ts` (run by `npm run api:gen`), env additions | `go test ./internal/founderos/connections -run 'TestCatalogueCounts\|TestEveryUpstreamProviderListed\|TestSlugsAndAliasesUnique\|TestCatalogueOnlyHasNoFields'` | fakes |
| M10-B02 | Migrations 172 and 173 with RLS | migration test plus the tenancy suite on both tables | fakes |
| M10-B03 | Secrets service: encrypt, upsert, last 4 rule, remove, `secret.Value`, sensitive routes, redactor | `-run 'TestSecretRoundTrip\|TestLast4Rule\|TestValueRedactsEverywhere\|TestRedactorStripsCredential\|TestConfigRefusesSecretField'` | fakes |
| M10-B04 | Check functions for the 11 services and 9 providers, recorded fixtures `testdata/checks/<slug>/{ok,unauthorized,timeout}.json`, fake mapping | `-run 'TestCheckFixtures'` (one subtest per slug); live once per key present, logged in `BUILD-LOG.md` | fakes; live: each service key, OAuth apps |
| M10-B05 | `derive`, `cred_fp`, status store, SWR, freshness | `-run 'TestKeyPresentIsNeverLive\|TestStaleCheckIsKeySaved\|TestFakeNeverLive\|TestForceFlagRefusedOutsideTest'` | fakes |
| M10-B06 | OAuth: start, redirect allow-list, disconnect, identity calls, per-user status, member count | `-run 'TestOAuthStartState\|TestOAuthRedirectAllowList\|TestOAuthPerUser\|TestFathomCapsAtKeySaved'` against an `httptest` OAuth server | fakes; live: Google OAuth client and an account |
| M10-B07 | `fos-connections-check` job, events, activity on transitions | `-run 'TestCheckJobTransitionsOnly\|TestCheckDedup'` | fakes |
| M10-B08 | Go API for modules: `Status`, `Require`, `Credential`, `OAuthToken` | `-run 'TestRequire503Shape\|TestCredentialPrecedence\|TestCapabilitySlug'` | fakes |
| M10-B09 | `keys.<slug>` bring-up steps | `-run TestKeysStepsRegistered`; M12 `TestChecklistTicksItself` passes with them | fakes |
| M10-A01 | Contract for §5.3 with schemas that have no secret value field in any response | `scripts/fos/contract-check` green; `-run TestNoSecretInResponseSchemas` | fakes |
| M10-A02 | Agent tools of §7 | `-run TestConnectionsToolsReadOnly` | fakes |
| M10-U01 | Board `/connections` on the `connections` block | `web/tests/e2e/connections-board.spec.ts` (filters, sections, member view without forms) | fakes |
| M10-U02 | Sheet: key form, remove with 412, Test, last check, install scope, catalogue-only | `connections-sheet.spec.ts` (save a fake key: Key saved, then the check flips it; value never in the DOM after save) | fakes |
| M10-U03 | Deep links, aliases, return path | `connections-deeplink.spec.ts` (`/connections#anthropic` opens Model provider; `?return=//evil` is dropped) | fakes |
| M10-U04 | Desktop OAuth deep link | Electron smoke: `founderos://connections/gmail` opens the Gmail sheet | fakes |
| M10-U05 | `public.ts` contract and the lint | `web/src/modules/connections/setup-link.test.tsx`; `scripts/fos/no-raw-setup-href` in the phase gate | fakes |
| M10-U06 | The honesty test (§9), covering Connections and Settings in P1 | `npm run test:e2e -- honesty` green | fakes |

## 9. Tests

**The honesty test M10 owns** (`web/tests/honesty.spec.ts` on the X17 runner, plus Go `connections/honesty_test.go`):
1. Go is started with `FOS_TEST_FORCE_CONNECTIONS=not_set_up` and all fakes on.
2. Every route in the TanStack route tree is visited. A route without `staticData.connections` fails the test.
3. For each declared slug, the page has a `[data-depends=<slug>]` region whose text contains "Not set up" or "Not
   configured", a link matching `^/connections(\?[^#]*)?#<slug>$`, and no digit outside that link's tooltip.
4. `/connections` shows every connectable entry as Not set up and no entry as Live.
5. Go side: `TestKeyPresentIsNeverLive` runs a table over all 21 connectable entries (no check, stale fingerprint,
   fresh ok, ok older than 15 min, failed); `TestFakeNeverLive` covers every fake in every scenario (`ok`, `slow`,
   `error`, `not_configured`).

**Secret tests:** `TestSecretsNeverEchoed` saves a marker value through every write path, then scans every
connections response, the captured slog output, `fos_activity`, `fos_idempotency` and `fos_connection_status.detail`
for it. None may contain it.

**Other tests:** the tenancy suite on every route; the contract samples; vitest for `derive` parity on the client
labels and for `setupHrefFor`; the route smoke.

## 10. Out of scope

- Brand logos (lettermark `avatar` only; no logo pack in the library).
- Connectors for catalogue-only entries; upstream MCP connectors; webhook receiver setup; OE `/api/connectors`.
- Workspace-shared OAuth (tokens stay per user); writing install `.env` from the UI; key rotation reminders.

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | research/01 counts 11 upstream providers; `register.go` registers 9 (Instagram has a package but isn't registered) | The catalogue maps the 9 registered ones; Instagram is not listed |
| Q2 | The W2 `connections` block is described as "Connected or Not configured" | The four SPEC §6.7 labels from `connectionStatus`. If the block hard-codes "Connected", log `waiting on library item connections (wave W2): needs state labels` |
| Q3 | Install-scope keys (OE, MIOSA, CINTEL) | Env only. MIOSA is one tenant per install (SPEC §4.4) |
| Q4 | Zernio, Trakyo and GoHighLevel check paths aren't in research | Pinned by the M02 and M04 fixtures; Key saved until a fixture exists |
| Q5 | Upstream callback redirect to `founderos://` is unverified | If refused, add `GET /api/v1/fos/connections/oauth/done` that hands off to the deep link |
| Q6 | Which Apify key CINTEL uses | M03 decides; M10 only stores the workspace key |
| Q7 | Freshness | Recheck after 60 s on read, background every 10 min, Live valid for 15 min after the last success |
| Q8 | X02 bans "MIOSA" text in the UI | The entry is named "Cloud computers" |
