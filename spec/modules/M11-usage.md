# M11 Usage

Version 1, 2026-11-22. Phase P2 for items marked `ledger` (events written, the spend gate live, no screens), P6 for the rest. Library wave W5. Depends on platform metering (SPEC §6.12, X11, X12), M06 (registry and the MIOSA client), M05 (agent names and owners) and M10 (connection states). M01 Home reads §5.6.

## 1. Purpose and done

One ledger of what the workspace spends, in money and credits: by agent, computer, module, person and kind, over a day, week or month, with drilldown to the single event. Budgets turn into soft alerts and hard stops that the spend gate enforces. MIOSA credits and LLM tokens show next to money. Billing shows the workspace's FounderOS plan through Stripe.

GladOS has no precedent. Its Usage is local token burn (research/03 §9). The design ports only Content Lab's spend ledger: reserve, settle, caps, estimates that calibrate.

Done when:
- every paid action in every module reserves through the gate, and a hard-stop budget refuses with a plain sentence (409);
- every `fos_usage_events` row lands in the rollups in the same transaction, and every view's totals equal the sum of their events;
- unknown costs stay null end to end and show as "Not reported", never 0;
- MIOSA credits and session spend arrive in the ledger within 15 min, attributed to the computer's assignee;
- alerts fire once per budget per period through upstream notifications;
- Billing is live with `STRIPE_SECRET_KEY` and Not set up without it;
- Home's owner view reads one route.

## 2. Sources

| What | Where | Used for |
|---|---|---|
| Platform metering | SPEC §6.9, §6.10, §6.12, §7.1 | `fos_usage_events`, `fos_budgets`, `fos_spend_reservations`, `Spend.Reserve`, `Settle`, `Release` |
| GladOS spend ledger | research/03 §9, §14.5 | caps per provider and line, reserve then settle, estimates grading themselves against real charges |
| GladOS Studio spend | research/02 §2.4 (spend card), Q3, Q5 | "about $X/h", credits left, "unknown" when MIOSA gives no rate |
| MIOSA credits and usage | research/05 §3.3 | `credits.balance()`, `credits.usage()`, `usage.sessions()`, 1 credit = 1 cent (GladOS, 2026-10-25) |
| BusinessOS billing and usage | research/01 §5.6, §2.1 | `stripe_service.go` (real, unwired), stripe-go v82; upstream usage tables are per user and aren't read |
| M05 | `spec/modules/M05-agents-chat.md` §7.1, §11 Q6 | tool gate; the auto-approve budget is the agent's budget soft limit |
| Glass library | library SPEC §11.0, §14.2, §18 | exact item names and waves |

## 3. Screens (P6, library W5)

The sidebar item Usage (`/usage`) holds six route tabs (`tabs` W2): Overview, Spend, Budgets, Credits, Models, Billing.

A period bar sits on every tab except Billing:
- Day, Week (starting Monday), Month: `toggle-group` (W2);
- previous and next: `button` (W1);
- a date: `date-picker` (W4).

Search params: `?period=&at=`.

Charts take `null` for unknown values: the chart contract (library §14.2) draws a gap, never 0.

| State | Shown as |
|---|---|
| `loading` | `skeleton` (W2) per region |
| `empty` | `empty` (W2): "No spend recorded yet. Usage shows here as soon as an agent, computer or job spends." |
| `error` | `error-line` (W2) with the reason and Retry |
| `not_configured` | per source: Not set up `badge` (W2) plus a Set up link (Credits: `/connections#compute`; Models: M10's model slug; Billing: `/connections#stripe`) |
| `partial` | totals with "+ 3 not reported" (`hover-card` W3 lists them); all unknown: "Not reported" |
| `sample` | `?sample=1` serves fixtures with `sample-badge` (W2); nothing is written (SPEC §6.7) |
| `stale` | "Read 2 h ago" `badge` when a pulled source is over 1 h old |
| member view | the same screens filtered to the caller, headed "Your spend" |

### 3.1 `/usage` Overview

| Region | Content | Library items |
|---|---|---|
| Hero | spend this period, plus the delta against the previous period of the same length; workspace budget gauge (value used, max cap, reference at the alert level) only when a workspace budget exists | `hero-card` (W3), `big-number` (W3), `count-up` (W3), `delta` (W3), `ring-gauge` (W5) |
| Stats | Models, Compute, Other kinds, Credits left (with "shared" in its hover card) | `stat` (W3), `hover-card` (W3) |
| Over time | spend per bucket, stacked by kind (hour buckets for Day, day buckets for Week and Month) | `chart` (W3), `stacked-bar` (W5) |
| Split | share by kind | `share-bar` (W5) |
| Top spenders | top 5 across agents, computers and people; each opens its drilldown | `item` (W2), `avatar` (W2) |
| Budgets at risk | each budget at or over its alert level, tone `warn` or `over` | `ruler` (W5), `badge` (W2) |

### 3.2 `/usage/spend` and the drilldown `/usage/spend/$by/$key`

| Region | Content | Library items |
|---|---|---|
| Dimension | Agent, Computer, Module, Person, Kind (`?by=`) | `toggle-group` (W2) |
| Table | name, cost, share, daily trend, not-reported count, quantity and unit, credits; sortable | `data-table` (W4), `bar` (W4), `sparkline` (W5), `badge` (W2) |
| Drilldown | a `sheet` (W2) over the table | see below |

The drilldown sheet holds:
- the daily line;
- a sub-split: an agent by kind and computer, a computer by kind, a module by agent, a person by agent and kind, a kind by provider and model;
- the events table (paged, with time, kind, quantity, cost, provider ref and the source link);
- Back for nested drills.

Its items: `line-chart` (W5), `share-bar` (W5), `data-table` (W4).

### 3.3 `/usage/budgets`

| Region | Content | Library items |
|---|---|---|
| List | scope label, cap, used against cap, held, alert %, hard stop, last alert, calibration note ("Estimates for small cloud sandboxes run 12% high, from 9 runs") | `data-table` (W4), `ruler` (W5), `badge` (W2) |
| New and edit | `dialog` (W2); validation inline from the API's 400 | see below |
| Delete | confirm | `alert-dialog` (W2) |

The new and edit dialog's fields:
- scope kind (Workspace, Module, Agent, Computer, Person, Kind): `select` (W2);
- target: `combobox` (W4);
- monthly cap in USD: `number-field` (W3);
- alert %: `number-field`, default 80;
- hard stop: `switch` (W2), default on, with the line "At the cap, paid actions are refused and running cloud machines in this scope are stopped."

Empty state: "No budgets yet. Without one, FounderOS asks before each paid action but never stops one." with New budget. Admin+ edits; managers read.

### 3.4 `/usage/credits`

| Region | Content | Library items |
|---|---|---|
| Balance | credits, "about $X", expiry, "Read 3 min ago", Refresh | `hero-card` (W3), `dot-number` (W5), `button` (W1) |
| Hours left | balance against current known burn; absent when burn is unknown | `stat` (W3) |
| This period | compute credits against AI credits | `bar-chart` (W5) |
| By computer | credits this period per machine | `data-table` (W4) |
| Shared note | "These credits are shared by every workspace on this FounderOS install." | `alert` (W2) |
| Outside FounderOS (owner only) | credits used by machines in no workspace | `item` (W2) |
| Rate | "1 credit = 1 cent (read 2026-10-25)" or the override | `item` (W2) |

States: Not set up plus Set up; error with the provider's reason; stale.

### 3.5 `/usage/models`

| Region | Content | Library items |
|---|---|---|
| Tokens over time | tokens in, out and cached | `stacked-bar` (W5) |
| By model | cost share; calls, tokens and cost per model; "Price not set" for unpriced models | `donut` (W5), `table` (W2) |
| By agent | tokens and cost | `data-table` (W4) |
| Note | "Studio workers use a Claude subscription. Their tokens aren't counted here." | `item` (W2) |

### 3.6 `/usage/billing` (admin reads, owner acts)

| Region | Content | Library items |
|---|---|---|
| Plan | plan, price, status, renews or ends on; "Test mode" for a test key | `card` (W1), `badge` (W2) |
| Actions | Manage billing (portal, opened in the system browser); Choose a plan when there's no subscription (Checkout) | `button` (W1), `toggle-group` (W2) |
| Invoices | number, date, amount, status, Open | `table` (W2), `badge` (W2) |

States:
- Not set up: no `STRIPE_SECRET_KEY`.
- No subscription.
- `past_due`: an `alert` (W2) with Manage billing.
- Error with Stripe's message.
- "Read from Stripe 3 min ago".

### 3.7 Screen context (SPEC §7.5)

`{tab, period, at, by, key, totals: {cents|null, unknown_count}, budgets_at_risk[]}`, capped at 4,000 chars.

## 4. Data

### 4.1 Platform tables M11 builds on (not redefined)

| Table | What M11 relies on or adds |
|---|---|
| `fos_usage_events` | append-only; `cost_cents` and `credits` null when unknown. §6.9 says every llm row carries model and tokens, while §7.1 lists key columns only. Migration 200 adds `model text`, `tokens_in`, `tokens_out`, `tokens_cached bigint` (all nullable) with `add column if not exists`. It also adds the index `(workspace_id, at)` and unique partial `(workspace_id, provider, provider_ref) where provider_ref is not null` if missing. Units: `token`, `call`, `hour`, `minute`, `item`, `gb_month` |
| `fos_budgets` | `scope_id` text: module id (§7.3), agent id, computer id, user id or usage kind; null for `workspace`. Migration 200 adds unique `(workspace_id, scope_kind, coalesce(scope_id, ''))` and checks `alert_pct between 1 and 99`, `cap_cents >= 100`, `period = 'month'` |
| `fos_spend_reservations` | `scope` read as jsonb `{kind, module, agent_id, computer_id, user_id}`; `state` in `held`, `settled`, `released`, `expired`; adds `key text null` (the calibration key) if missing |

### 4.2 New tables (every one has `workspace_id` with cascade, RLS enabled and forced, the SPEC §6.2 policy, and an index led by `workspace_id`)

| Migration and table | Columns and constraints |
|---|---|
| 200 `fos_usage_rollups` | `hour timestamptz` (UTC, truncated), `kind`, `module null`, `agent_id uuid null`, `computer_id uuid null`, `user_id text null`, `provider null`, `model null`, `unit`, `dim_key text` (md5 of the nullable dimensions), `known_cents bigint default 0`, `unknown_count int default 0`, `event_count int`, `quantity numeric`, `credits numeric null`, `tokens_in`, `tokens_out`, `tokens_cached bigint null`; unique `(workspace_id, hour, dim_key)`. Kept by the trigger `fos_usage_rollup_ins` (after insert on `fos_usage_events`, same transaction) |
| 200 `fos_budget_alerts` | `id`, `budget_id` → `fos_budgets` cascade, `period_start date`, `level` check `alert|cap`, `spent_cents`, `cap_cents`, `fired_at`, `notification_ids text[]`; unique `(budget_id, period_start, level)` |
| 200 `fos_spend_estimates` | `key text` (`compute:<kind>:<size>:hour`, `llm:<model>:call`, `apify:<line>`, `stt:<provider>`), `samples int`, `ratio numeric(8,4)` (EMA of actual over estimate, α 0.3, starts at 1), `last_estimate_cents`, `last_actual_cents`, `updated_at`; pk `(workspace_id, key)` |
| 201 `fos_credit_snapshots` | `id`, `polled_at`, `state` check `live|error|not_set_up`, `balance_credits numeric null`, `expires_at null`, `period_start`, `period_end`, `compute_credits`, `ai_credits`, `total_credits` (null when not given), `unmapped_credits numeric null`, `error text null`, `request_id null`; index `(workspace_id, polled_at desc)`; kept 90 days |
| 201 `fos_usage_provider_marks` | `provider`, `ref` (`session:<id>`, or `mode:<kind>`), `computer_id`, `agent_id`, `module`, `user_id` (attribution frozen at first sight), `recorded_credits numeric`, `seq int`, `closed bool`, `first_seen_at`, `last_seen_at`; pk `(workspace_id, provider, ref)` |
| 201 `fos_billing_accounts` | `workspace_id pk`, `stripe_customer_id`, `subscription_id`, `price_id`, `plan` check `pro|growth|business` null, `status` check `none|trialing|active|past_due|canceled|unpaid|incomplete`, `current_period_end`, `cancel_at_period_end bool`, `livemode bool`, `synced_at`, `sync_error` |
| 201 `fos_billing_invoices` | `stripe_invoice_id`, `number`, `status`, `amount_due`, `amount_paid`, `currency`, `created_at`, `hosted_invoice_url`, `invoice_pdf`, `synced_at`; pk `(workspace_id, stripe_invoice_id)` |

## 5. API

Everything is under `/api/v1/fos/usage`, behind `RequireWorkspace`, with errors per SPEC §6.3.

**Types:**
- `Money` is `{cents|null, known_cents, unknown_count, credits|null}`. `cents` is null only when every event in it is unknown.
- Periods are `?period=day|week|month&at=YYYY-MM-DD`, in the workspace timezone.

### 5.1 Roles

| Action | member | manager | admin | owner |
|---|---|---|---|---|
| Ledger views, models | own spend only (`scope: "you"`) | yes | yes | yes |
| Read budgets | budgets on themselves | yes | yes | yes |
| Create, edit, delete budgets | | | yes | yes |
| Credits, refresh | | yes | yes | yes |
| Read billing, invoices | | | yes | yes |
| Billing portal, checkout | | | | yes |
| Export | | | yes | yes |
| Owner view | | spend parts | yes | yes |

### 5.2 Ledger (P6)

| Route | Query | Response | Role |
|---|---|---|---|
| `GET /summary` | period | `{period: {start, end, tz, label}, scope, total: Money, previous: Money, by_kind: [{kind, ...Money, quantity, unit}], budgets_at_risk: BudgetStatus[]}` | member |
| `GET /breakdown` | period, `by=agent|computer|module|person|kind|provider|model`, `filter[<dim>]=<id>` | `{rows: [{key, label, deleted, ...Money, share_pct|null, quantity, unit, daily: (cents|null)[]}], total: Money}` | member |
| `GET /series` | period, `by=kind|module`, `bucket=hour|day` | `{buckets: [{start, values: {<key>: cents|null}}]}` | member |
| `GET /events` | period, any dimension filter, `limit`, `cursor` | `{items: UsageEvent[], next_cursor}` | member |
| `GET /llm` | period, `by=model|agent|module|person` | `{rows: [{key, label, calls, tokens_in, tokens_out, tokens_cached, cents|null}], unpriced_models[]}` | member |
| `GET /export` | period, `format=csv` | `text/csv` stream, one line per event | admin |

`share_pct` is null when the total is unknown.

### 5.3 Budgets (`ledger`)

| Route | Body | Response | Role | Errors |
|---|---|---|---|---|
| `GET /budgets` | | `{items: BudgetStatus[]}` | manager (member: own) | |
| `POST /budgets` | `{scope_kind, scope_id?, cap_cents, alert_pct? = 80, hard_stop? = true}` | 201 `BudgetStatus` | admin | 400, 404 target, 409 `budget_exists` |
| `PATCH /budgets/:id` | `{cap_cents?, alert_pct?, hard_stop?}` | `BudgetStatus` | admin | 400 |
| `DELETE /budgets/:id` | | 204 | admin | |

`BudgetStatus`: `{id, scope_kind, scope_id, label, cap_cents, alert_pct, hard_stop, period_start, spent: Money, held_cents, pct|null, level: ok|alert|over, last_alert_at, calibration: {key, ratio, samples}|null}`.

### 5.4 Credits (P6)

| Route | Response | Role |
|---|---|---|
| `GET /credits` | `{state, balance_credits|null, approx_cents|null, expires_at, period: {start, end, compute_credits, ai_credits, total_credits}, hours_left|null, by_computer: [{computer_id, label, credits}], unmapped_credits|null (owner only), cents_per_credit, cents_per_credit_source, polled_at, shared: true}` | manager |
| `POST /credits/refresh` | 202; 429 within 60 s of the last refresh; 503 `not_configured` | manager |

### 5.5 Billing (P6)

| Route | Body | Response | Role | Errors |
|---|---|---|---|---|
| `GET /billing` | | `{state: live|not_set_up|error, livemode, plan|null, price: {amount, currency, interval}|null, status, current_period_end, cancel_at_period_end, synced_at, plans: [{plan, amount, currency, interval}]}` | admin | |
| `GET /billing/invoices` | `?limit=&cursor=` | `{items: [{id, number, status, amount_due, amount_paid, currency, created_at, hosted_invoice_url, invoice_pdf}], next_cursor}` | admin | 503 |
| `POST /billing/portal` | `{return_to?}` | `{url}` | owner | 409 `no_customer`, 502 Stripe's message, 503 |
| `POST /billing/checkout` | `{plan}` with an `Idempotency-Key` | `{url}` | owner | 409 `already_subscribed`, 409 `live_spend_off`, 502, 503 |
| `POST /api/v1/fos-hooks/stripe` | the Stripe event (`Stripe-Signature`) | 204; 400 bad signature; deduplicated by event id in `fos_idempotency` | signature | |

`checkout` is class `write`: it makes a Checkout session, and the payment is confirmed on Stripe's own page.

### 5.6 Owner view (P6, M01 reads it)

`GET /owner` (manager+) answers:

| Field | Shape |
|---|---|
| `month` | `{start, end, tz, spent: Money, last_month_to_date: Money}` |
| `top` | `{agents: Row[3], computers: Row[3], people: Row[3], modules: Row[3]}`, where `Row` is `{id, label, ...Money}` |
| `budgets` | only those at `alert` or `over` |
| `credits` | `{state, balance_credits|null, hours_left|null, expires_at}` |
| `billing` | `{state, plan, status, current_period_end}`, or null below admin |

### 5.7 Go interface (`usage.Service`, `ledger`)

| Method | Use |
|---|---|
| `Record(ctx, Event) (id, error)` | the one writer for `fos_usage_events`; X11's llm insert switches to it |
| `BudgetSource` (`Match`, `Decide`) | plugged into `platform.Spend` (§6.1) |
| `BudgetLine(ctx, scope) (string, bool)` | the budget sentence for module 412 statements (M06 §3.7) |
| `Estimate(ctx, key, baseCents)`, `Calibrate(ctx, key, estimate, actual)` | the calibrated estimates of §6.4 |
| `MonthSpend(ctx, scope) Money` | M01, M05 agent sheet, M06 header |

### 5.8 SSE events (topic `usage`)

| Type | Data |
|---|---|
| `usage.recorded` | `{kinds[], at}`, at most one per 2 s per workspace |
| `budget.alert` | `{budget_id, level, spent_cents, cap_cents}` |
| `budget.changed` | `{budget_id}` |
| `credits.updated` | `{state, balance_credits, polled_at}` |
| `billing.updated` | `{status}` |

## 6. Jobs, integrations, env, metering and spend

### 6.1 Spend gate rules (`ledger`)

`platform.Spend` (X12) calls M11's `BudgetSource` on every `Reserve(scope, estimate)`:
1. **Matching budgets:** `workspace`, plus `module` = scope.module, `agent` = scope.agent_id, `computer` = scope.computer_id, `person` = scope.user_id, `kind` = scope.kind.
2. **Used** = month-to-date known cents in the budget's scope (rollups) + held reservations whose scope matches + this estimate.
3. **Hard stop:** a matching `hard_stop` budget with used over its cap answers 409 `budget_exceeded` with "This would pass the <label>: $48.20 of $50.00 used this month." Labels: workspace budget, Studio budget, budget for <agent>, budget for <computer>, budget for <person>, LLM budget.
4. **Soft cap:** a budget without a hard stop that's over its cap allows the action, with "This passes the <label> ($50.00). It isn't a hard stop." on the confirm. For an agent it forces approval.
5. **Agents.** The auto-approve budget is the agent budget's alert level (cap × alert_pct), as M05 §11 Q6 says. A spend that keeps the agent's month under it runs inline; anything else needs approval. With no agent budget, every agent spend asks.
6. **People.** Money actions always 412 in the owning module (M06). `BudgetLine` adds the budget sentence at or above the alert level.
7. **Unknown estimate.** A null estimate is allowed only while every matching hard-stop budget's used (without it) is under its cap. The statement adds "Its cost isn't known ahead, so the cap is checked after it runs." Unknown costs never count as 0: `unknown_count` travels with every used figure.
8. **Install guard.** X12's `FOS_LIVE_SPEND_OK` and `FOS_LIVE_SPEND_CAP_USD` apply before all of the above.
9. **Reservations.**
   - A reservation is `held` until `Settle(actual)` makes it `settled` (with `settled_cents`) or `Release` makes it `released`.
   - After 24 h `held`, it becomes `expired`.
   - `Settle` writes no event (the owning module's event carries the cost). It feeds calibration.

Month means the calendar month in the workspace timezone (the M12 workspace setting; UTC until set). Rollups are UTC hours, so a timezone with a non-whole-hour offset reads its two edge hours from raw events.

### 6.2 Writer and attribution (`ledger`)

- **One writer.** Every module writes through `usage.Record`. The rollup trigger also covers any direct insert.
- **Kinds:** `llm`, `compute`, `apify`, `stt`, `storage`, `oe`, `other` (SPEC §6.12).
- **Attribution.** An event with a `computer_id` and no agent, module or person takes them from M06's assignment at write time. The module is `studio` when the machine is assigned to Studio, else `compute`.
- **Costs** come only from the provider's own number, or from `llm/prices.go` for models. A missing price → `cost_cents` null ("Price not set"). Never estimated.
- **Labels** resolve at read: M05 agents, M06 computers, upstream users, §7.3 module names. Deleted rows read "Deleted agent" or "Deleted computer", with the id in the hover card.

### 6.3 Alerts (`ledger`)

- **Trigger:** after each `Record`, and on a 5 min sweep. A matching budget at or over cap × alert_pct fires `alert` once per period; at or over cap it fires `cap` once per period (unique on `fos_budget_alerts`).
- **Delivery,** through upstream notifications (`notification_dispatcher`, which applies each user's quiet hours and email preferences):
  - to owners and admins;
  - plus the person, on a person budget;
  - plus the agent's `owner_user_id` (M05), on an agent budget.

  Types `fos.budget.alert` and `fos.budget.cap`, linking `/usage/budgets?id=<id>`. Each also sends `budget.alert` on SSE and writes an activity row.
- **Credits:** low when the balance covers under 24 h of current known burn (M06 `/summary`), once a day; expiry within 7 days, once. Same delivery to owners and admins.

### 6.4 Estimates that calibrate (`ledger`, GladOS Lab pattern)

- **Estimate.** `Estimate(key, base)` returns base × ratio once `samples` reaches 5, else base.
- **Calibrate.** `Settle(actual)` on a reservation with a `key` updates the EMA ratio.
- **Display.** The Budgets screen shows the ratio once samples reach 5, and not before (GladOS shows no number below n = 5).

### 6.5 MIOSA credits and usage pull (`ledger`)

1. **When:** `fos-usage-miosa-pull` every 15 min, plus Refresh. Each cycle makes one set of reads per install with M06's client: `CreditsBalance`, `CreditsUsage`, and `UsageSessions` paged from the last cursor.
2. **Per workspace with cloud rows,** inside `WithWorkspaceTx`:
   - Write a `fos_credit_snapshots` row. The balance is the same for every workspace, and the UI says it's shared.
   - **Sessions.** For each session whose `computer_id` matches a registry `provider_id` or `provider_prev_ids`:
     - delta = `credits_used` − the mark's `recorded_credits`;
     - if the delta is positive, `Record` one event: kind `compute`, the hours covered (null when the start or end isn't given), unit `hour`, `credits` = delta, `cost_cents` = delta × `MIOSA_CENTS_PER_CREDIT`, attribution from the mark, provider `miosa`, `provider_ref` `session:<id>:<seq>`;
     - bump the mark;
     - on `ended_at`, close the mark and `Settle` that computer's hold with the session total.
3. **Unmatched sessions** are summed into `unmapped_credits`, shown to the owner only.
4. **Fallback (live check).** It's UNVERIFIED whether sandboxes appear in `usage.sessions`.
   - If a running mapped machine has no session row for over 1 h, it gets one event per hour from M06's status log × its MIOSA-reported rate, with `provider_ref = derived:<computer>:<hour>`.
   - With no rate, the event carries the hours and a null cost ("Not reported").
   - The mode is fixed per machine kind at the first live pull (mark `mode:<kind>`), so the two sources never count the same hour.
5. **Rate.** 1 credit = 1 cent comes from GladOS: 99,310 credits read as $993.10 on 2026-10-25. `MIOSA_CENTS_PER_CREDIT` overrides it, and the Credits screen shows the rate and its source.
6. **Not configured:** nothing is written except one `not_set_up` snapshot a day, so the screen can say since when.

### 6.6 LLM tokens

- **Source.** Rows come from the llm layer (SPEC §6.9) with the model and tokens; prices from `llm/prices.go`. An unpriced model is listed in `unpriced_models`.
- **Studio workers** run on `CLAUDE_CODE_OAUTH_TOKEN` (SPEC Q5), which is a subscription: no metering exists for it, and the Models screen says so.
- **Upstream** `ai_usage_logs` and `usage_daily_summary` are keyed per user and aren't read.

### 6.7 Billing (P6)

- **Wrapping upstream.** Wrap upstream `services/stripe_service.go` from `internal/founderos/usage/billing.go` without editing it (D3). It gives Checkout, billing portal, subscription lookup and webhook verify, with plans pro, growth and business, and its constructor takes the key and price ids.
- **Invoices** aren't in that service: they come from `invoice.List` through stripe-go v82 with the same key.
- **Customer.** One Stripe customer per workspace (`metadata.fos_workspace_id`), made on the first checkout and kept in `fos_billing_accounts`.
- **Sync:**
  - when Billing opens (at most once a minute) and every 6 h;
  - through the webhook when it's reachable: `customer.subscription.created|updated|deleted`, `invoice.paid`, `invoice.payment_failed`.
- **States:**
  - no key: every billing route answers 503 `not_configured` with setup `/connections#stripe`;
  - a `sk_test_` key: Test mode;
  - a live key with `FOS_LIVE_SPEND_OK` unset: checkout refuses 409 `live_spend_off`, while the portal and invoices still read.
- **Upstream** `/billing/*` stubs stay untouched and unused.

### 6.8 Jobs

| Job | When | Does |
|---|---|---|
| `fos-usage-miosa-pull` (`ledger`) | every 15 min and on Refresh | §6.5 |
| `fos-usage-reservations-expire` (`ledger`) | every 10 min | `held` older than 24 h → `expired`, with a `Release` |
| `fos-usage-alerts` (`ledger`) | every 5 min | the alert sweep (§6.3) |
| `fos-usage-billing-sync` (P6) | every 6 h, and when Billing opens | subscription and invoices into the cache tables |
| `fos-usage-rollup-repair` (P6) | daily 03:00 UTC | recomputes the previous day's rollups from events and logs any drift |
| `fos-usage-retention` (P6) | daily | credit snapshots older than 90 days |

Every job runs per workspace inside `WithWorkspaceTx`, with no bypass (SPEC §6.2).

### 6.9 Fakes and env

- **Fakes:**
  - the `llm` stub writes priced and unpriced events;
  - the `miosa` fake (M06 §6.8) gives credits and sessions;
  - a new `stripe` fake has scenarios `ok` (active pro, 3 invoices), `no_customer`, `past_due`, `error` and `not_configured`. `FOS_FAKES` gains `stripe`.
- **Env** (each added to `.env.example` and `SETUP.md`):
  - `MIOSA_CENTS_PER_CREDIT` (default 1);
  - `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`;
  - `STRIPE_PRICE_PRO`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_BUSINESS` (the price ids SPEC §11 names).

## 7. Agent tools (P6, registered through M05 §7.1)

| Name | Class | Args | Returns |
|---|---|---|---|
| `usage_summary` | read | `{period?: day|week|month, by?: agent|computer|module|kind}` | totals and rows, with "Not reported" counts |
| `budget_status` | read | `{scope_kind?, scope_id?}` | budgets with used, held, cap and level |

No write tools: people set budgets.

## 8. Build items

"Fakes" means fully proven with `FOS_FAKES`. "Live" names the key a live check needs. Live checks run only with the key present and `FOS_LIVE_SPEND_OK=1`.

| Id | Item | Done when | Live keys / fakes |
|---|---|---|---|
| M11-B01 `ledger` | Migrations 200 and 201 with RLS; the platform column, index and check additions of §4.1 | `go test ./internal/founderos/usage -run 'TestM11Migrations|TestUsageRLS'`; the tenancy suite covers the new tables | fakes |
| M11-B02 `ledger` | `usage.Record`, attribution, rollup trigger; X11's llm insert switched to `Record` | `TestRecordNullCostStaysNull`, `TestRecordFillsComputerAssignment`, `TestRollupEqualsEvents` (random events, sums compared), `TestLLMRowHasModelAndTokens` | fakes |
| M11-B03 `ledger` | `BudgetSource` and the gate rules (§6.1) | `TestGateChecksEveryMatchingBudget`, `TestHeldCountsTowardCap`, `TestHardStop409Sentence`, `TestSoftCapForcesAgentApproval`, `TestAgentAutoApproveAtAlertLevel`, `TestNoAgentBudgetAlwaysAsks`, `TestNullEstimateRule`, `TestMonthInWorkspaceTZ` | fakes |
| M11-B04 `ledger` | Reservation expiry; settle feeds calibration | `TestExpireHeldAfter24h`, `TestCalibrationEMA`, `TestEstimateIgnoresRatioUnder5Samples` | fakes |
| M11-B05 `ledger` | Alerts and credit warnings (§6.3) | `TestAlertOncePerPeriod`, `TestCapNotifiesOwnersAdminsAndAgentOwner`, `TestCreditsLowUses24hBurn` | fakes |
| M11-B06 `ledger` | MIOSA pull (§6.5) | `TestPullWritesSessionDeltasOnce`, `TestPullFollowsResizedIds`, `TestPullSettlesHoldOnSessionEnd`, `TestDerivedNeedsRateElseNull`, `TestModeStopsDoubleCount`, `TestNotConfiguredWritesNothing` | live: `FOS_MIOSA_API_KEY` (read only: balance, usage, sessions) |
| M11-B07 | Ledger queries: summary, breakdown, series, events, drilldown filters; the member scope | `TestPeriodBoundsDayWeekMonth`, `TestHalfHourTZEdges`, `TestBreakdownUnknownCounted`, `TestShareNullWhenTotalUnknown`, `TestMemberSeesOwnOnly` | fakes |
| M11-B08 | LLM token views | `TestLLMByModelAndAgent`, `TestUnpricedModelsListed` | fakes |
| M11-B09 | Owner view (§5.6) | `TestOwnerViewShape`, `TestOwnerViewBillingNullBelowAdmin`, `TestOwnerViewEmptyWorkspace` | fakes |
| M11-B10 | Billing: wrapper, stripe fake, sync job, webhook | `TestBillingNotSetUp503`, `TestBillingFakeScenarios`, `TestStripeWebhookSignatureAndDedupe`, `TestCheckoutLiveSpendOff` | live: `STRIPE_SECRET_KEY` (a test-mode key: subscription read, portal link) |
| M11-B11 | CSV export, rollup repair, retention | `TestExportCSVMatchesEvents`, `TestRollupRepairFixesDrift`, `TestSnapshotRetention90d` | fakes |
| M11-A01 `ledger` | Budgets API, `usage` SSE events, contract | `scripts/fos/contract-check`; `go test ./internal/founderos/usage -run 'TestBudgetRoutes|TestUsageSSE'` | fakes |
| M11-A02 `ledger` | Permission matrix (§5.1) and tenancy over the `ledger` routes | `TestUsagePermissionMatrix` (every route by every role); tenancy suite | fakes |
| M11-A03 | Contract for the ledger, models, credits, owner and export routes | contract check; `TestUsageRoutesMatchContract` | fakes |
| M11-A04 | Contract for the billing routes and the Stripe hook | contract check; `TestBillingRoutesMatchContract` | fakes |
| M11-U01 | `web/src/modules/usage/` hooks (`useUsageSummary`, `useBreakdown`, `useSeries`, `useEvents`, `useBudgets`, `useCredits`, `useLLM`, `useBilling`); period search params; SSE invalidation on `usage`, `compute` | `vitest run src/modules/usage` (money formatter: null → "Not reported", partial → "+ N not reported") | fakes |
| M11-U02 | `/usage` Overview (§3.1) | Playwright `usage.spec.ts › overview states` (loading, empty, partial, error, ready) | fakes |
| M11-U03 | Spend and the drilldown sheet (§3.2) | `usage.spec.ts › agent drilldown to events`, `› nested drill back` | fakes |
| M11-U04 | Budgets (§3.3) | `usage.spec.ts › create budget then hard stop refuses start` (an M06 start returns the 409 sentence) | fakes |
| M11-U05 | Credits (§3.4) | `usage.spec.ts › credits shared note and stale badge`, `› not set up shows set up link` | fakes |
| M11-U06 | Models (§3.5) | `usage.spec.ts › price not set shown for unpriced model` | fakes |
| M11-U07 | Billing (§3.6) | `usage.spec.ts › billing not set up`, `› past due alert`, `› invoices list` (stripe fake) | fakes |
| M11-U08 | Honesty and sample | `web/tests/honesty.spec.ts` covers every `/usage` route; `usage.spec.ts › sample badge and nothing written` | fakes |

## 9. Tests

- **Go,** `go test ./internal/founderos/usage/... -count=1`: every test in §8, plus `TestNoZeroForUnknown` (no route returns `0` where every source event is null) and `TestAppendOnly` (an update or delete on `fos_usage_events` fails).
- **Tenancy:** the SPEC §6.2 suite on every `/api/v1/fos/usage/**` route; the hook route is checked for signature-only access.
- **Web:** vitest for hooks and formatters; Playwright `web/tests/e2e/usage.spec.ts` with all fakes; the API smoke `GET`s every usage route on a fresh workspace (200, empty, totals null with `unknown_count` 0).
- **Honesty:** with Compute, models and Stripe forced to `not_set_up`, each affected view shows Not set up plus a Set up link, and no number renders without a source.

## 10. Out of scope

- Plan enforcement and feature limits by plan (upstream `PlanEnforcementMiddleware` stays unused).
- Charging customers for metered usage (Stripe usage records), multi-currency (USD and cents only) and tax.
- Paying people. GladOS never moves money; editor payouts are out of FounderOS.
- GladOS-style local token burn read from Claude Code and Codex transcripts on each machine.
- Budgets on periods other than a calendar month.

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| 1 | Is 1 credit always 1 cent? | Yes, per GladOS (2026-10-25); `MIOSA_CENTS_PER_CREDIT` overrides it; the source is shown |
| 2 | Where do LLM model and token counts live? | Nullable columns on `fos_usage_events` (§4.1), because SPEC §6.9 needs them and §7.1 lists key columns only |
| 3 | Agent auto-approve budget | The agent budget's alert level; none means every spend asks (M05 Q6) |
| 4 | Hard stop default | On, and it stops running cloud machines in scope at the cap (M06 meter, after a 10 min notice) |
| 5 | What members see | Their own spend and their own person budget only |
| 6 | Credits on an install with several workspaces | Each workspace shows the shared balance, marked as shared; unmatched use goes to owners only |
| 7 | Week start and timezone | Monday; the M12 workspace timezone, UTC until set |
| 8 | Do sandboxes appear in `usage.sessions`? | Unknown: the derived fallback with the mode lock (§6.5) until the first live pull |
| 9 | Stripe price env names | `STRIPE_PRICE_PRO`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_BUSINESS`, passed to upstream's constructor |
| 10 | The `stripe` fake | Added to `FOS_FAKES` (SPEC §6.13 lists no billing fake) |
