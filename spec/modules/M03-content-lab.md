# M03 Content Lab

> Read with `SPEC.md` §8.1: the cross-module rulings there override this file where they conflict (2026-11-22).

Version 1, 2026-11-22. Phase P7, library wave W6. Depends on: platform (§6, §7.1), X14 `cintel` client, X16 service links, M10 Connections, M11 ledger, M05 (agent tools, chat dock), M02 (Send to Studio target).

Binding: SPEC §6 platform rules, §8 template, §9 P7. Decision D6: Content Lab runs on the CINTEL backend, forked into `services/content-lab/` (NestJS + Supabase) and completed there. Where this file and `SPEC.md` disagree, `SPEC.md` wins.

---

## 1. Purpose and done

Content intelligence for the workspace's own accounts and the creators it tracks. It answers four questions, one per screen group (ported from GladOS Content Lab v2, research/03 §14):

| Q | Question | Screen |
|---|---|---|
| Q1 | What should I make now? | Today, Radar, Ideas |
| Q2 | How are my posts really doing against my own normal? | Today, Breakouts |
| Q3 | What do breakouts share? | Breakouts, Playbook |
| Q4 | Is any of this right? | Ledger |

**Engine split.** CINTEL (forked) owns ingestion, storage, analysis, every measure and every view model, in TypeScript. Go owns users, roles, the spend gate, the usage ledger, approvals, LLM calls for generation, activity and events. The React app talks only to Go. Go talks to the fork only through the allow-listed `internal/v1` API.

**Done means:**
- `services/content-lab/` runs locally on its own Supabase (Docker), bound to loopback, and passes its own tests plus the new ones in §9.
- Go reaches it only through `internal/v1` with `X-Internal-Key` and a mapped workspace; a member of workspace A gets 404 on every B id, in Go and in the fork.
- The analysis pipeline has a producer, matching queue names and a live trigger; scrape leads to analysis leads to measures with no manual step.
- The measures CINTEL lacks exist in the fork, in the priority order of §6.4, each reproducing the GladOS worked numbers in a unit test.
- Every cost runs through `platform.Spend.Reserve` first and lands in `fos_usage_events` exactly once. CINTEL's own credits never move for a FounderOS workspace.
- The six screens and seven sheets render from the library, with every state of §3.11. No number prints with n under 5; no pre-publish virality score exists anywhere.
- Send to Studio turns a Lab idea into a Studio idea exactly once.
- With `FOS_FAKES` including `cintel`, or with the fork unable to start, Go and the screens run on the fake and `BLOCKERS.md` names the cause.

---

## 2. Sources

| Source | Use | Rule |
|---|---|---|
| `research/05-services.md` §2 | CINTEL facts: 12 routes, unreachable analysis and insights, 9 dead frontend routes, Supabase tie-in, auth bridge option A, workspace mapping, two-ledger risk, integration contract §2.11 | The fork's defect list (§6.3) is built from it |
| `research/03-glados-modules.md` §14 | Lab v2: six routes, seven sheets, honesty and n-gates, jobs, spend caps, `lab_*` tables | Behaviour and numbers only |
| CINTEL `brodyautomates/contentintel` at `1b6e146` | The fork base: `backend/`, `supabase/migrations` (112 files), `backend/src/config/constants.ts` | Forked; CINTEL code may move inside the fork |
| GladOS `docs/projects/content-lab/v2/spec/04-measures.md`, `06-ledger.md`, `07-generation.md`, `09-cost-confidence-progress-schedule.md`, `SPEC.md` §3 | Formulas, constants, worked examples, gates, line caps | Ported as numbers and rules, never code |
| Brain audit `~/Desktop/brain/Knowledge/content-intel/cintel/` (2026-09-19) | Data model, known gaps 1 to 16 | Gap ids cited as `G<n>` |
| Glass library `SPEC.md` v2.3 §11.0, §14.2, §18 | Item names and waves | Exact names only |

---

## 3. Screens

### 3.1 Routes and sheets

The six routes follow GladOS Lab v2. The fifth is `/lab/ideas` (GladOS `/lab/studio`), because Studio is M02 in FounderOS. Sidebar: Make > Content Lab `/lab`.

| Route | Tab label | Answers | View model (built in the fork) |
|---|---|---|---|
| `/lab` | Today | Q1, Q2, one line of Q4 | `TodayPageView` |
| `/lab/radar` | Radar | Q1 | `RadarPageView` |
| `/lab/breakouts` | Breakouts | Q2, Q3 | `BreakoutsPageView` |
| `/lab/playbook` | Playbook | Q3 | `PlaybookPageView` |
| `/lab/ideas` | Ideas | Q1 into action | `IdeasPageView` |
| `/lab/ledger` | Ledger | Q4 | `LedgerPageView` |

Sheets are URL params, one open at a time. Precedence when several are present: `script`, `test`, `event`, `idea`, `post`, `ask`, `setup`. Opening pushes history; Back closes. Inner tab `st` and version `ver` replace history.

| Param | Sheet | Width at 1440 | View model |
|---|---|---|---|
| `?post=<id>` | Post: specimen, checkpoints, measures, outside-push flag | 560 | `PostSheetView` |
| `?event=<id>` | Launch event | 560 | `EventSheetView` |
| `?idea=<id>` | Idea (on `/lab/ideas` it selects the right pane instead of opening a sheet) | 560 | `IdeaSheetView` |
| `?script=<id>` | Script editor, centred | max 1200 | `ScriptSheetView` |
| `?test=<id>` or `new` | Test | 560 | `TestSheetView` |
| `?ask=<q>` | Ask the Lab | 720 | `AskView` |
| `?setup=checklist\|sources\|schedule\|spend\|keys` | Setup | 560 | `SetupView` |

**View-model rule (GladOS D13).** The UI computes nothing. Every page and sheet arrives as one view model from `GET /api/v1/fos/lab/pages/:page` or `/sheets/:kind/:id`. Every number is a `Num`:

```ts
type Num = { value: number | null; n: number | null; text: string; lo?: number | null; hi?: number | null };
// value is null and text is "not enough yet" when n < 5 (fork-side, LAB_COPY.notEnough)
// unknown sources give value null and text "Not reported", never 0
```

The web renders `text`. A web test fails if any component formats a `Num.value` itself.

### 3.2 Library items used

| Wave | Items |
|---|---|
| W1 | `button` `card` |
| W2 | `page` `tabs` `breadcrumb` `badge` `sample-badge` `alert` `empty` `skeleton` `spinner` `error-line` `item` `table` `sheet` `dialog` `alert-dialog` `dropdown-menu` `toast` `select` `input` `input-group` `textarea` `field` `label` `switch` `checkbox` `radio-group` `toggle-group` `tooltip` `popover` `collapsible` `scroll-area` `typography` `kbd` `separator` |
| W3 | `hero-card` `delta` `stat` `chip` `progress` `tick-strip` `hover-card` `number-field` `ask` `suggestion` `chart` |
| W4 | `timeline-strip` `data-table` `resizable` `button-group` `aspect-ratio` |
| W5 | `dot-number` `sparkline` `line-chart` `area-chart` `stacked-bar` `ruler` `inline-citation` |
| W6 | `dot-matrix` `funnel-step` `heatmap` `driver-bars` `radar` `dot-cloud` `diff` |

Not in the catalogue: a point scatter. The Breakouts Field (GladOS: depth log against breakout ratio log, owned posts ringed) is drawn as a binned `heatmap` (§3.6), and `BLOCKERS.md` logs `library request: scatter (not in catalogue)` as a non-blocking note. No custom chart is drawn in its place.

### 3.3 Lab frame (every Lab route)

| Region | Content | Items |
|---|---|---|
| Header | Title "Content Lab", breadcrumb, "Synced 2h ago" (from `frame.synced_at`) | `page` `breadcrumb` `typography` |
| Tabs | Today / Radar / Breakouts / Playbook / Ideas / Ledger; badge on Radar = open windows count | `tabs` `badge` |
| Search pill | "Ask the Lab" opens `?ask=`; `/` focuses it on Lab routes (`Cmd K` stays global, M07) | `input-group` `kbd` |
| Quick actions | Add source, New idea, Log a test, **Run now**; create menu: Add source, New idea, Generate ideas, Log a test, Log an outside score | `button` `dropdown-menu` |
| Setup button | opens `?setup=checklist` until the first-run checklist completes, then `?setup=sources` | `button` |
| Mode chips | `Sample` (sample world), `Fakes on` (shell, §6.13), `Dry` when `LAB_DRY=1` | `sample-badge` `badge` |
| Mode banner | one line per `frame.mode.state` (§3.10) | `alert` |
| Run progress | active batch: per-row ticks, cost so far, Stop | `progress` `tick-strip` `button` |
| Run dialog | plan estimate (low, point, high), the line and its month-to-date use, confirm | `alert-dialog` `stat` `ruler` |

Run progress polls `GET /lab/runs/:id` at 4 s, 8 s after 2 minutes, 15 s after 10 minutes, paused while the tab is hidden, and also listens to the run stream (§5.3). Progress survives navigation between Lab routes.

### 3.4 Today `/lab`

| Region | Content | Items |
|---|---|---|
| Hero A: Your posts vs your normal | median breakout ratio of owned posts judged in the last 30 days; delta against the 30 days before (both n at least 5, else hidden); 30 daily dots; platform cycler | `hero-card` `dot-number` `delta` `dot-matrix` `chip` |
| Hero B: Breakouts in your niche | count of tracked posts in 7 days with `is_breakout`; signed count delta against the prior 7 days; 7 + 7 daily dots; sub "of {n} tracked posts" | `hero-card` `dot-number` `delta` `dot-matrix` |
| Brief card | the daily brief (wired `daily-report` worker, §6.3 W4) | `card` `typography` `item` |
| Window card | the most urgent open launch window: name, closes in, recommended angle, Make this | `card` `progress` `button` |
| Your posts | owned posts newest first: thumb, ratio `Num`, read state (too new, judged at 24h, ...), growth sparkline | `card` `aspect-ratio` `sparkline` `badge` |
| Launch radar row | open and closing events | `timeline-strip` |
| Next to make | top ideas: title, window text, "grounded in {n}", Write script | `item` `button` |
| Pipeline | sources, posts read, analysed, measured, judged, with step conversion | `funnel-step` |
| Ledger line | "Predictions this month: {graded} graded, pairwise {pct}% (n {n}, at chance until n 20)" | `typography` |
| Period | 7 / 30 / 90 days | `toggle-group` |

Numbers (ported, GladOS 01 §7.3): Hero A worked example, ratios [0.6, 0.9, 1.1, 1.4, 1.4, 1.8, 2.3] give `1.4x`; previous median 1.19 gives `+18%`, tone up above +2 %, down below -2 %. Under n 5 the hero prints "not enough yet". When the age-matched layer has not run yet, both heroes use the mature-baseline ratio and the label gains "(not age-matched yet)", delta hidden.

Screen context (§7.5): each route passes its view model's `context` field to M05's `useScreenContext`. Today: period, platform, both hero texts, top 5 breakout post ids, window event id.

### 3.5 Radar `/lab/radar`

| Region | Content | Items |
|---|---|---|
| Filters | class Spike / Adopted / Not classed; state Open / Closing / Closed | `toggle-group` |
| Launch timeline | one lane per event; window open, closing, closed; click opens `?event=` | `timeline-strip` |
| Ping density | pings per source per day for the selected event (HN, Hugging Face, GitHub, Vendor, X, Product Hunt, TikTok) | `dot-matrix` `tooltip` |
| Watching | single-source events, count plus list | `badge` `popover` `item` |
| Topic tide | 12-week stacked topic volume (CINTEL `scoring` trends, wired) | `area-chart` |
| Rising topics | topic, velocity, 8-week sparkline | `item` `sparkline` `delta` |
| Lead-time ledger | how early the Lab saw past launches, collapsed | `collapsible` `table` |

Screen context: filters, visible event ids, selected event.

### 3.6 Breakouts `/lab/breakouts`

| Region | Content | Items |
|---|---|---|
| Filter bar | platform, format, quadrant (Loyal / Ideal / Dud / Clickbait), 7 / 30 / 90 days, Dual-High only, Mine only | `select` `toggle-group` `switch` |
| Field | 8 x 8 log bins: depth ((likes + comments + saves) / views) against breakout ratio, cell = post count; quadrant split at niche medians; quadrant labels on the axes | `heatmap` `chart` |
| Card grid | 4 columns: thumb, creator, ratio with 90 % interval in tooltip, Dual-High, owned, volatility class (steady / normal / swingy); Show more (cursor) | `card` `aspect-ratio` `stat` `badge` `tooltip` `button` |

"Dual-High only" shows "not enough yet" while the niche baseline has under 20 posts. Card opens `?post=`. Screen context: filters, first 20 post ids with ratios.

### 3.7 Playbook `/lab/playbook`

| Region | Content | Items |
|---|---|---|
| Format switcher | format families with at least one breakout (AI tool tutorials, News recap, Screen recording, ...) | `toggle-group` (up to 5), `select` above 5 |
| Beat shape | breakouts against yours: share of duration per beat; wpm and duration with n | `stacked-bar` `stat` |
| What lifts breakouts | feature, value, lift with 90 % interval (log lift around 0), n cases and controls, Confirmed mark | `table` `driver-bars` `badge` |
| Hidden line | "4 more hidden: interval crosses 1 or failed the check" | `typography` |
| Your DNA | your feature profile against the breakout profile; gaps as sentences | `radar` `item` |
| Script rules | rule, source, "your data agrees?", n | `table` `badge` |

Gates (ported, GladOS 09 §GateId): a family carries a profile only with at least 8 cases and 8 controls; a feature row shows only with at least 8 cases having the value, at least 3 controls having it, and a 90 % interval excluding 1. Under the family gate the page shows the gate with its readiness date (`GateEta`), not an empty table.

### 3.8 Ideas `/lab/ideas`

| Region | Content | Items |
|---|---|---|
| Ideas list | spread line "ideas are 31% alike" (31 of 100 dots lit); groups Window open / Early / No window / Scripts / Used / Dismissed | `scroll-area` `collapsible` `item` `dot-cloud` |
| Selected idea | tension (false belief to reframe), target shape, prediction chip or the reason it is hidden, hook recommendations, variants, grounding posts with hover previews | `card` `typography` `chip` `badge` `tabs` `item` `hover-card` `inline-citation` |
| Actions | Write script, **Send to Studio**, Ask in chat (opens the M05 dock with the idea as context), Dismiss | `button-group` `button` |
| Generate ideas | "Writes 24, keeps the 10 most different." with the estimate; spend confirm | `button` `alert-dialog` |
| New idea | title, angle, event (optional), notes; the grounding rule answers inline | `dialog` `field` `input` `select` `textarea` `error-line` |
| Layout | two panes, list 360 to 520 px | `resizable` |

Send to Studio states: Not sent, Sent (link to the Studio idea), Studio switched off (disabled: "Studio is switched off in Settings."). Screen context: group, selected idea id, title, angle, grounding ids.

### 3.9 Ledger `/lab/ledger`

| Region | Content | Items |
|---|---|---|
| Calibration sentence | "When your pick said Above your normal, it landed there 6 of 9 times (n 9, at chance until n 20)" | `typography` |
| Reliability by band | below / normal / above / breakout: predicted, landed, n | `table` |
| Predictors | Your normal (`creator_median`, never hidden, never called a forecast), Your pick (`brody`), 24-hour forecast (`sh_24h`), others; verdict beats / at_chance / worse / not_enough; hidden ones with the reason line | `table` `badge` `tooltip` |
| Predictions | post, predictor, said, happened, result, frozen at | `data-table` `badge` |
| Tests | hypothesis, arms, state; Inconclusive shown calmly | `table` `badge` |
| The Lab's own forecasts | run cost and month cost forecasts against actuals | `card` `stat` |

Display rules (GladOS 06 §5.7): under n 5 "not enough yet"; under n 20 the value plus "at chance until n 20". Hidden predictor copy: "Hidden: {label} has {n} graded posts. It shows once it beats your normal on 20."

### 3.10 Sheets

| Sheet | Regions | Items |
|---|---|---|
| Post | thumb and caption; ratio with interval, z text ("3.4x their normal, inside their usual swing (n 6)"), confidence; checkpoint curve (views by age, baseline band as reference lines); volatility chip; platform note (X action score proxy, LinkedIn reactions, old Shorts rule); Mark an outside push (owned only: collab, newsletter, paid boost, big account share, other) | `sheet` `aspect-ratio` `stat` `line-chart` `badge` `item` `dropdown-menu` `dialog` |
| Event | lanes, pings per source, coverage breakouts per angle, recommended angle, Make this | `sheet` `timeline-strip` `dot-matrix` `item` `select` `button` |
| Idea | as the Ideas right pane | as §3.8 |
| Script editor | sections (hook, body beats, payoff, CTA), versions, rule pack results, version diff, hook judge lean, freeze form (band, your pick) | `dialog` `tabs` `textarea` `item` `badge` `diff` `stat` `radio-group` `button` |
| Test | hypothesis, arms, posts, stop | `sheet` `field` `input` `select` `button` |
| Ask the Lab | question box, suggested questions, deterministic answer with cited posts | `sheet` `ask` `suggestion` `item` `inline-citation` |
| Setup | tabs Checklist (self-ticking), Sources (add, bulk paste, pause, owned or tracked), Schedule (free jobs on or off), Spend (lines, caps, month use, thinned note), Keys (Apify, Gemini, STT and service states with Set up links to `/connections#apify` and `/connections#contentlab`) | `sheet` `tabs` `item` `checkbox` `data-table` `input` `select` `switch` `table` `ruler` `number-field` `badge` |

The script editor guards unsaved edits (closing asks to discard). A stale save answers 409 and offers reload.

### 3.11 States

Every page and sheet handles the §6.6 states plus the Lab modes. `frame.mode.state` decides the banner.

| State | When | Shows |
|---|---|---|
| `loading` | query pending | frame skeleton and page skeleton at loaded sizes (layout shift under 0.05) |
| `error` | Go 502 from the fork | `error-line` with the fork's real error and Retry |
| `not_configured` | `CINTEL_URL` or `CINTEL_INTERNAL_KEY` unset, or no Apify key at install or workspace level | one `empty` card "Content Lab needs an Apify key", body "It reads public posts from your accounts and the creators you track through Apify.", Set up link `/connections#apify`; quick actions disabled except Add source ("Add an Apify key in Connections first.") |
| `empty` | configured, no sources | banner "Add your accounts to start. The first run reads your last 30 posts per account." with Add accounts to `?setup=sources`; Today shows the first-run checklist |
| `thin` | sources exist, most numbers under their n gate | warn banner "Thin data: numbers with fewer than 5 posts behind them say "not enough yet" until more are read." |
| `ready` | otherwise | no banner |
| `running` | an active batch | run progress strip; Run now becomes Stop |
| `degraded` | fork healthy, a provider key in `error` | banner naming the provider and a Set up link; affected actions disabled with the reason |
| `sample` | `?sample=1` | the Go fake's sample world with `sample-badge`; every write disabled: "Sample data is a read-only preview. Connect Apify to work on real data."; writes answer 409 |
| `fakes` | any fake on | shell `Fakes on` badge; Lab data is fixture data and never shows Live |

---

## 4. Data

### 4.1 Go tables (migrations 203 to 205, all RLS per §6.2)

| Migration | Table | Columns and constraints |
|---|---|---|
| `203_fos_contentlab_lines.sql` | `fos_lab_lines` | workspace_id, line text, provider_kind (`apify`, `stt`, `llm`), cap_cents int not null check (cap_cents >= 0), enabled bool default true, thin_at_pct int default 80, updated_by, updated_at; PK (workspace_id, line). Rows are created from code defaults (§6.6) on first read, never by a seed |
| `203_fos_contentlab_lines.sql` | `fos_lab_sync` | workspace_id PK, usage_cursor bigint not null default 0, last_pull_at, last_health jsonb, health_at |
| `204_fos_contentlab_runs.sql` | `fos_lab_runs` | id uuid PK, workspace_id, cintel_run_id uuid null, line, kind, scheduled bool, reservation_id null references `fos_spend_reservations`, approval_id null references `fos_approvals`, estimate_cents int, settled_cents int null, cost_unknown bool default false, state (`planned`, `queued`, `running`, `done`, `failed`, `stopped`, `refused`), refused_reason text null, requested_by_kind (`user`, `agent`, `system`), requested_by_id, idempotency_key, started_at, finished_at, error text; unique (workspace_id, cintel_run_id); unique (workspace_id, idempotency_key); index (workspace_id, line, started_at), (workspace_id, state) |
| `205_fos_contentlab_handoffs.sql` | `fos_lab_handoffs` | id, workspace_id, cintel_idea_id uuid, studio_idea_id uuid, sent_by, sent_at; unique (workspace_id, cintel_idea_id) |

The CINTEL workspace link is `fos_service_links.cintel_workspace_id` (§7.1); M03 adds no link table.

### 4.2 Service tables (the fork's own migrations)

New files in `services/content-lab/supabase/migrations/`, named `20261122<seq>_fos_<what>.sql`, after CINTEL's 112. CINTEL's applied migrations are never edited. Every new table has `workspace_id uuid not null references workspaces(id) on delete cascade`, RLS for `authenticated` (CINTEL style) and a second policy for role `fos_internal` on `current_setting('app.workspace_id', true)::uuid` (built in M03-S03).

| File | Adds |
|---|---|
| `_fos_00_blank_install` | deletes the bootstrap workspace `00000000-0000-0000-0000-000000000001` and any rows seeded by earlier migrations (idempotent); plan row `fos_internal` (unlimited, never decremented) |
| `_fos_01_tenancy` | role `fos_internal` (LOGIN, NOBYPASSRLS, grants on read and write paths only); `creators` unique (workspace_id, handle, platform) replacing global (handle, platform); `posts` unique (workspace_id, post_url) replacing global post_url; unique index on `workspaces ((settings->>'founderos_workspace_id'))` |
| `_fos_02_measure` | `post_metrics` (id, workspace_id, post_id, captured_at, age_h, target_age_h null, read_kind `sync`, `snapshot`, `single`, views, likes, comments, shares, saves null, quotes null, basis `views`, `x_action`, `li_reactions`, basis_value null); `creator_snapshots` (workspace_id, creator_id, captured_at, followers, following, total_posts); `lab_measures` (post_id PK, workspace_id, measure_version, judge_age_h, ratio, ratio_lo, ratio_hi, robust_z, confidence `high`, `ok`, `low`, baseline_source `matched`, `projected`, baseline_n, volatility, volatility_class, max_over_median, niche_ratio, dual_high, is_breakout, depth, shares_per_view, saves_per_view, trajectory_class, exo_auto, quadrant, ages_json, computed_at); `lab_priors` (workspace_id, key, value jsonb, fit_at; PK (workspace_id, key)); `posts` adds surface, epoch, exo_reason, exo_note, exo_at; `posts.saves` stays nullable and writers stop writing 0 (W10); `content_analysis` adds prompt_version, word_count, beats_json, format, hook_form, emotional_trigger and drops the `'gpt-4o'` default (W9) |
| `_fos_03_transcripts` | `lab_transcripts` (post_id PK, workspace_id, provider, model, language, words int, duration_s, cost_usd null, created_at); text is also written to `posts.transcript` so CINTEL analysis reads it |
| `_fos_04_generation` | `lab_gen_batches` (id, workspace_id, kind `ideas`, `script`, `judge`, prompt_version, state, created_at); `lab_ideas` (id, workspace_id, batch_id, source `generate`, `from_event`, `create`, title, angle, event_id null, hook_form, hook_trigger, vs_probability, mmr_rank, grounding_json, notes, state `open`, `used`, `dismissed`, prompt_version, model, created_at); `lab_scripts` (id, workspace_id, idea_id, platform, duration_s, current_version); `lab_script_versions` (script_id, version, sections_json, rules_json, model, created_by, created_at; PK (script_id, version)); `lab_embeddings` (workspace_id, subject_kind, subject_id, embedder, vector float4[], created_at) |
| `_fos_05_radar` | `lab_events` (id, workspace_id, name, novelty, class, window_state, window_opens_at, window_closes_at, first_seen_at, merged_into null); `lab_event_pings` (event_id, workspace_id, source, at, url, weight); `lab_event_coverage` (event_id, workspace_id, post_id, angle, is_breakout, is_owned, confidence, confirmed); `lab_brief` (workspace_id, day, body_json) |
| `_fos_06_ledger` | `lab_predictions` (id, workspace_id, predictor, subject_kind `post`, `script`, subject_id, kind `pre`, `early`, band, score, inputs jsonb, ref_age_h, baseline_7d_views, frozen_at); trigger `lab_predictions_lock` refusing UPDATE and DELETE; `lab_prediction_voids` (prediction_id, reason, at); `lab_evals` (workspace_id, predictor, platform, scope `live`, `backtest`, window, metric, value, lo, hi, n, verdict, computed_at); `lab_tests` (id, workspace_id, hypothesis, arms_json, state, verdict, created_at, closed_at); `lab_forecasts` (id, workspace_id, kind `run_cost`, `month_cost`, `gate_eta`, said jsonb, frozen_at) with lock trigger `lab_forecasts_lock` |
| `_fos_07_playbook` | `lab_profiles` (workspace_id, family, feature, value, cases, controls, lift, lo, hi, confirmed, method, computed_at); `lab_controls` (workspace_id, family, post_id, sampling_p) |
| `_fos_08_ops` | `lab_runs` (id, workspace_id, fos_run_id, batch_id, line, kind, reservation_id, max_usd, state, progress_json, est_usd, actual_usd null, actual_source `apify_run`, `tokens`, `minutes`, `unknown`, apify_run_ids text[], started_at, finished_at, error); `usage_outbox` (id bigserial, workspace_id, run_id, kind `apify`, `llm`, `stt`, provider, model null, quantity, unit, cost_usd numeric null, tokens_in null, tokens_out null, provider_ref, created_at, acked_at null); `lab_pricing` (actor_id, event, tier, usd_per_unit, source_url, read_at; PK (actor_id, event, tier)) |

Retention: posts and metrics are kept; `usage_outbox` rows older than 30 days and acked are deleted by a free job.

---

## 5. API

### 5.1 Go routes `/api/v1/fos/lab/**`

All behind `platform.RequireWorkspace`. `?sample=1` on any GET returns the fake's sample world with `sample: true`; any write with `sample=1` answers 409. Lists use `?limit=&cursor=` (§6.3). Role minimums: member < manager < admin < owner.

| Method and path | Role | Class | Body or query | Returns | Errors |
|---|---|---|---|---|---|
| GET `/lab/status` | member | read | | `{service: {state, version, source_sha}, capabilities: {apify, gemini, stt}: state, mode, fakes, links_ok}` | |
| GET `/lab/pages/:page` | member | read | page in `today`, `radar`, `breakouts`, `playbook`, `ideas`, `ledger`; page filters | page view model | 404 bad page, 502, 503 |
| GET `/lab/sheets/:kind/:id` | member | read | kind in `post`, `event`, `idea`, `script`, `test` | sheet view model | 404 |
| GET `/lab/ask` | member | read | `q` (3 to 300 chars) | `AskView` | 400 |
| GET `/lab/setup` | member | read | | Go key states + spend lines + the fork's `SetupView` | |
| GET `/lab/sources` | member | read | `kind`, `platform` | `{items, next_cursor}` | |
| POST `/lab/sources` | manager | write | `{platform, handle, kind}` | 201 source | 409 exists |
| POST `/lab/sources/bulk` | manager | write | `{text}` | `{added, skipped}` | |
| PATCH `/lab/sources/:id` | manager | write | `{kind?, paused?, label?}` | source | |
| DELETE `/lab/sources/:id` | manager | destroy | `?keep_posts=true` (default) | 204 | 412 when `keep_posts=false` without confirm: "Deletes {n} posts and their measures." |
| POST `/lab/runs/plan` | manager | read | `{line, kind, scope?}` | `PlanEstimate` plus `line_used_cents`, `line_cap_cents` | 409 line off |
| POST `/lab/runs` | manager | spend | `{line, kind, scope?, confirm?}` + `Idempotency-Key` | 202 `{run_id}` | 412 `confirm_required`, 409 `budget_exceeded`, 409 `line_capped`, 503 |
| GET `/lab/runs` | member | read | `state` | `{items, next_cursor}` | |
| GET `/lab/runs/:id` | member | read | | run progress | |
| GET `/lab/runs/:id/stream` | member | read | SSE | events §5.3 | |
| POST `/lab/runs/:id/stop` | manager | write | | `{state}` | 409 not running |
| POST `/lab/posts/:id/exogenous` | manager | write | `{reason, note?}` | 200 | 409 not owned |
| DELETE `/lab/posts/:id/exogenous` | manager | write | | 200 | |
| POST `/lab/ideas` | manager | spend for `generate` and `from_event`; write for `create` | `{action, event_id?, angle?, title?, notes?, confirm?}` | `generate`: 202 `{run_id}`; others 201 `{idea_id, existing}` | 422 grounding: "Found 1 breakout on this angle. An idea needs 2 to be grounded." |
| POST `/lab/ideas/:id/state` | manager | write | `{state}` | 200 | |
| POST `/lab/ideas/:id/send-to-studio` | manager | write | `Idempotency-Key` | 201 `{studio_idea_id}`; 200 with the same id when already sent | 409 `module_off` "Studio is switched off in Settings." |
| POST `/lab/scripts` | manager | spend | `{idea_id, platform, duration_s, confirm?}` | 202 `{run_id}` | 412, 409 |
| PATCH `/lab/scripts/:id` | manager | write | `{sections, base_version}` | `{version}` | 409 stale |
| POST `/lab/scripts/:id/restore` | manager | write | `{version}` | `{version}` | |
| POST `/lab/scripts/:id/judge` | manager | spend | `{variants, confirm?}` | 202 `{run_id}` | |
| POST `/lab/predictions` | manager | write | `{action: freeze \| log_external, ...}` | 201 | 409 already frozen |
| POST `/lab/predictions/:id/void` | manager | write | `{reason}` (required) | 200 | 400 no reason |
| POST `/lab/tests` | manager | write | test body | 201 | |
| PATCH `/lab/tests/:id` | manager | write | `{state, ...}` | 200 | |
| POST `/lab/radar/events/:id` | manager | write | `{action: dismiss \| merge \| rename, into?, name?}` | 200 | |
| GET `/lab/spend` | member | read | | lines with cap, month use, reserved, thinned | |
| PUT `/lab/spend/lines/:line` | admin | write | `{cap_cents, enabled}` | line | 400 negative |
| GET `/lab/schedule` | member | read | | jobs (free in the fork, money in Go) | |
| PUT `/lab/schedule/:job` | admin | write | `{enabled, cron?}` | row | |

No Lab route accepts a key. The workspace Apify key lives in M10 (`apify` entry, `fos_workspace_secrets`); Go resolves it per run (workspace key, else none so the fork uses its install `APIFY_TOKEN`) and passes it in the run request (§5.2). The fork never stores it. Gemini and STT keys are install-level env in the fork only; M10 shows them as capabilities of its `contentlab` entry.

### 5.2 Internal API (the fork, `services/content-lab`)

Mounted at `/internal/v1/**`, outside the `api/v1` global prefix (`setGlobalPrefix('api/v1', {exclude: ['internal/(.*)']})`). The contract is `services/content-lab/openapi.internal.yaml` (OpenAPI 3.1). The Go client types, the Go fake's fixtures and the Nest controllers are all checked against it (§9).

**Headers:** `X-Internal-Key` (compared in constant time with `INTERNAL_API_KEY`, at least 32 chars), `X-Acting-Workspace` (CINTEL workspace uuid), `X-FOS-Workspace` (FounderOS workspace uuid; must equal `workspaces.settings.founderos_workspace_id` of the acting workspace, else 404), `X-Request-Id` (logged), `Idempotency-Key` on writes. Error body is the platform shape `{error: {code, message, detail?, ref}}` so Go passes it through.

**Guards:** `ServiceRoleGuard` (existing) then `ActingWorkspaceGuard` (new). Handlers in the internal module never use the service-role Supabase client: they run in `WorkspaceTx` (node-postgres as `fos_internal`, `SET LOCAL app.workspace_id`), so RLS protects every internal read and write.

| Method and path | Body or query | Returns |
|---|---|---|
| POST `/internal/v1/workspaces` | `{fos_workspace_id, name}` (no acting header) | 201 or 200 `{cintel_workspace_id}`; idempotent on the FounderOS id; slug `fos-<id>`, owner = service owner user, plan `fos_internal` |
| DELETE `/internal/v1/workspaces/:id` | | 204, cascades |
| GET `/api/v1/health/details` (existing CINTEL route, `ServiceRoleGuard`, no acting header) | | extended to `{ok, version, source_sha, db, pgboss, queues: {<name>: {queued, active, failed_24h}}, capabilities: {apify, gemini, stt}: {state, checked_at, error?}}`; install-level keys checked with free calls (Apify `GET /v2/users/me`, model list endpoints), cached 10 min. M10's `contentlab` check reads this |
| GET, POST `/internal/v1/sources`; POST `/sources/bulk`; PATCH, DELETE `/sources/:id` | as §5.1 | source rows (`creators` plus kind owned, tracked, watch) |
| POST `/internal/v1/runs/plan` | `{line, kind, scope?}` | `PlanEstimate {line, kind, items, est_usd: {low, point, high}, thinned, skipped[{reason, platform}], price_source}`; no side effects |
| POST `/internal/v1/runs` | `{fos_run_id, line, kind, scope?, reservation_id, max_usd, credentials?: {apify_token?}}` | 202 `{run_id, batch_id}`; 409 `no_reservation` for any costed kind without one. `credentials` is used for this run only, never stored or logged |
| GET `/internal/v1/runs`, `/runs/:id`; POST `/runs/:id/stop` | | run rows and `RunProgress {state, rows[{kind, platform, state, done, total, cost_usd}], est_usd, actual_usd, error}` |
| GET `/internal/v1/schedule`; PUT `/schedule/:job` | | jobs; money jobs answer 409 `scheduled_by_founderos` on PUT |
| GET `/internal/v1/schedule/due` | `?now=` | `[{job, line, kind, plan}]` for money jobs due now (plan only) |
| GET `/internal/v1/pages/:page`; GET `/sheets/:kind/:id`; GET `/ask`; GET `/setup` | as §5.1 | view models, each with `context` (screen context, at most 4,000 chars) |
| POST, DELETE `/internal/v1/posts/:id/exogenous` | | 200 |
| POST `/internal/v1/ideas/prepare` | `{action: generate \| from_event, event_id?, angle?}` | `{batch_id, calls: [{round, system, user, json_schema}], grounding_n}` or 422 grounding |
| POST `/internal/v1/ideas/commit` | `{batch_id, model, results: [{round, json}]}` | `{kept: [ids], dropped: [{title, reason}], spread_pct}` |
| POST `/internal/v1/ideas` | `{action: create, title, angle, event_id?, notes?}` | 201 or 422 |
| POST `/internal/v1/ideas/:id/state`; GET `/ideas/:id/handoff` | | 200; `StudioHandoff` (§6.10) |
| POST `/internal/v1/scripts/prepare`, `/scripts/commit` | `{idea_id, platform, duration_s}`; `{draft_id, model, json}` | `{draft_id, calls}`; `{script_id, version, rules, regenerate: bool}` |
| PATCH `/internal/v1/scripts/:id`; POST `/scripts/:id/restore` | | `{version}`; 409 stale |
| POST `/internal/v1/scripts/:id/judge/prepare`, `/judge/commit` | | pairwise hook judge, 2 calls per pair |
| POST `/internal/v1/predictions`; POST `/predictions/:id/void` | | 201; 200 |
| POST `/internal/v1/tests`; PATCH `/tests/:id` | | 201; 200 |
| POST `/internal/v1/radar/events/:id` | `{action, into?, name?}` | 200 |
| GET `/internal/v1/usage` | `?after=<id>&limit=500` | `{items: [UsageRow], last_id}` |
| POST `/internal/v1/usage/ack` | `{through_id}` | 204 |

CINTEL's 12 public routes stay mounted and bound to loopback; FounderOS never calls them.

### 5.3 Events

`contentlab` topic on `/api/v1/fos/events` (§6.5), and per-run SSE on `/lab/runs/:id/stream`. Documented in `openapi.yaml` `x-sse-events`.

| Event type | Data |
|---|---|
| `run.queued`, `run.started` | `{run_id, line, kind, estimate_cents}` |
| `run.progress` | `{run_id, rows, cost_so_far_cents}` |
| `run.finished`, `run.failed`, `run.stopped` | `{run_id, settled_cents, cost_unknown, error?}` |
| `run.refused` | `{line, reason}` (scheduled run skipped at a cap or awaiting approval) |
| `measures.updated` | `{posts, breakouts}` |
| `ideas.created` | `{batch_id, kept}` |
| `script.saved` | `{script_id, version}` |
| `prediction.frozen` | `{prediction_id, predictor}` |
| `source.changed` | `{source_id, change}` |
| `spend.line_thinned`, `spend.line_capped` | `{line, used_cents, cap_cents}` |
| `service.state_changed` | `{from, to, error?}` |
| `handoff.sent` | `{idea_id, studio_idea_id}` |

Every event also writes a `fos_activity` row (§6.11).

---

## 6. Jobs, integrations, env, metering and spend

### 6.1 The service fork layout

```
services/content-lab/
  UPSTREAM.md                 source repo, SHA 1b6e146, date forked, what was dropped
  package.json nest-cli.json tsconfig*.json vitest.config.ts   from CINTEL backend/
  openapi.internal.yaml       the internal contract (§5.2)
  .env.example                every var of §6.8, empty values
  scripts/
    fos-bootstrap.ts          writes .env from `supabase status -o env`, creates the service owner user and the fos_internal password
    queue-graph.ts            static check: every queue has a producer and a consumer
  supabase/
    config.toml               project_id "founderos-content-lab", ports §6.2, unused services off
    migrations/               CINTEL's 112 unchanged + 20261122*_fos_*.sql (§4.2)
  src/
    main.ts                   Fastify, host CONTENT_LAB_HOST (127.0.0.1), port 3001, prefix api/v1 with internal excluded
    config/constants.ts       QUEUE_NAMES, CRON_SCHEDULES (fixed, W1)
    config/env.validation.ts  one zod schema; `.env.example` passes it with fakes
    modules/                  CINTEL modules kept: health, auth, supabase, jobs, scraping, scoring, ai, creators, import, rss
    modules/internal/         InternalModule: guards, WorkspaceTx, controllers per §5.2
    modules/lab/
      measure/                age, baseline, eb, breakout, platform, volatility, exogenous, dualhigh, trajectory, compute (pure, explicit asOf)
      snapshots/              due rule, planner (plan only; Go triggers)
      transcribe/             SttProvider (openai, gemini), youtube transcripts (moved from the edge function)
      gen/                    ideas prepare and commit, diversity, grounding, embedder (local-hash-v1), scripts, rules, judge
      radar/                  sources, events, windows, angles, coverage
      ledger/                 freeze, grade at 7 d, verdicts, display rules
      playbook/               case-control profile, lifts, gates, DNA
      view/                   page and sheet builders, LAB_COPY, format (the only place numbers become text)
      spend/                  pricing, estimate, calibration, outbox
      fakes/                  Apify, Gemini, STT fakes and fixture worlds for the fork's own tests
```

Dropped from the fork: `frontend/`, `api/` (Vercel handlers), `vercel.json`, `railway.toml`, the Stripe and chat edge functions, every other edge function (edge runtime is off), the `export` and `suggestions` modules' public routes are kept but unused. `/chat/stream` is kept and unused (FounderOS chat is M05).

### 6.2 Running locally

| Piece | Port (loopback) | Started by |
|---|---|---|
| NestJS service | 3001 | `npm --prefix services/content-lab run start:dev` |
| Supabase API (Kong) | 54421 | `supabase start --workdir services/content-lab` |
| Supabase Postgres | 54422 | same |
| Supabase Studio | 54423 (dev only) | same |
| Inbucket, Realtime, Storage, Edge runtime, Analytics | off | `config.toml` `enabled = false` |

Ports are offset from Supabase's defaults (54321 to 54324) so another local Supabase project cannot collide. Auth stays on because CINTEL's RLS and `workspaces.owner_id` need `auth.users`.

Make targets (added to X04 from P7):

| Target | Does |
|---|---|
| `make fos-lab-up` | checks Docker and the Supabase CLI, `supabase start`, `fos-bootstrap`, start the service, wait for `GET /api/v1/health` |
| `make fos-lab-down` | stop the service, `supabase stop` |
| `make fos-lab-reset` | `supabase db reset` (local only), then `fos-bootstrap` |
| `make fos-dev` | includes `fos-lab-up` from P7 |

`scripts/fos/dev-verify` adds `GET http://127.0.0.1:3001/api/v1/health` and `GET /api/v1/health/details` with the key.

### 6.3 Wiring fixes (CINTEL defects, research/05 §2.2 to §2.12)

| # | Defect | Fix | Proving test |
|---|---|---|---|
| W1 | `QUEUE_NAMES.AI_ANALYZE = "ai-analyze"` while the worker listens on `"analysis"`; `insights` and `daily-report` are string literals | one `QUEUE_NAMES`: `ANALYSIS: "analysis"`, `INSIGHTS: "insights"`, `DAILY_REPORT: "daily-report"`, plus `LAB_MEASURE`, `LAB_STT`, `LAB_RADAR`, `LAB_LEDGER`, `LAB_PLAYBOOK`, `LAB_HOUSEKEEP`; `AI_ANALYZE` removed; workers import the constants | `queue-graph.test.ts`: every `boss.work(q)` has a `boss.send(q)` or `boss.schedule(q)`, and every send has a worker |
| W2 | nothing enqueues `analysis` | `ScrapeWorker`, after upserting posts, sends `analysis` jobs in batches of 25 post ids without a `content_analysis` row, carrying `{workspace_id, run_id}`; a sweep every 15 min picks stragglers older than 30 min (still inside a reserved run, §6.6) | `scrape-to-analysis.e2e.test.ts`: fake Apify scrape gives `content_analysis` rows and a `lab_measures` recompute with no manual step |
| W3 | nothing enqueues `insights` | after each measures recompute with at least 5 new analyses, send `insights` for the workspace; output feeds Playbook | same file, insights row asserted |
| W4 | pg_cron jobs unscheduled (commit `1b6e146`); the edge analyse stage has no trigger; `daily-report` only at 06:00 UTC | free jobs scheduled with `boss.schedule` in Nest (§6.5); money jobs triggered only by Go (§6.5); `FOS_MODE=1` removes CINTEL's own 6-hourly `scrape` schedule | `schedule.test.ts`: with `FOS_MODE=1` the pg-boss schedule table holds no money queue |
| W5 | the frontend calls 9 routes that do not exist | the frontend is not shipped; each capability is mapped below | `internal-contract.test.ts`: yaml paths equal controller routes |
| W6 | `.env.example` omits `INTERNAL_API_KEY`, `SUPABASE_ANON_KEY`, `CORS_ORIGIN`, `DATABASE_URL`, `APIFY_TOKEN`; `GEMINI_API_KEY` optional in zod but `getOrThrow` | one env schema (§6.8); a missing Gemini key makes analysis report `not_configured` instead of throwing | `env.test.ts`: `.env.example` plus fakes boots |
| W7 | `app.listen(port, "0.0.0.0")` | `CONTENT_LAB_HOST` default `127.0.0.1` | `listen.test.ts` |
| W8 | `ServiceRoleGuard` guards only `GET /health/details` | `internal/v1` guarded by it plus `ActingWorkspaceGuard` | `internal-guard.test.ts`: no key, short key, wrong key give 401; unknown workspace 404 |
| W9 | `analyzed_by` defaults to `'gpt-4o'` while Gemini runs | write the real model id and `prompt_version` on every analysis | `analysis-provenance.test.ts` |
| W10 | `saves` written as 0 when absent; IG `likesCount: -1` | `nonNegative()` on every metric; absent becomes null | `normalize.test.ts` (GladOS AC-04-2 cases) |
| W11 | `creators (handle, platform)` and `posts.post_url` unique across all workspaces | per-workspace unique (§4.2 `_fos_01`) | two workspaces track the same handle |
| W12 | `creators.follower_count` overwritten each scrape (G5) | `creator_snapshots` row written before the overwrite | `creator-snapshots.test.ts` |
| W13 | 3 of 5 actor inputs disagree with current Apify schemas | GladOS v2 inputs: YouTube without `downloadSubtitles`; X `{searchTerms: ['from:h -filter:replies'], maxItems >= 50}`; LinkedIn `targetUrls`; TikTok `shouldDownloadCovers: false`; Instagram `dataDetailLevel: 'detailedData'` | `apify-input.test.ts` (GladOS AC-04-3) |
| W14 | CINTEL meters credits per workspace (two ledgers) | `fos_internal` plan: `credit-utils` allows and writes nothing; cost goes to `usage_outbox` | `usage-outbox.test.ts`: zero `credit_transactions` and `usage_records` rows after a run |
| W15 | Apify token named `APIFY_TOKEN` (backend) and `APIFY_API_TOKEN` (edge) | one name `APIFY_TOKEN` (install), overridden per run by the workspace key Go passes | `env.test.ts` |
| W16 | YouTube transcripts live only in the `fetch-transcript` edge function | moved into a Nest `TranscriptWorker` (youtubei.js, then RapidAPI if `RAPIDAPI_KEY`) | `yt-transcript.test.ts` with recorded fixtures |
| W17 | seeds: bootstrap workspace and a named person's email in `_get_roberto_workspace_id()` | `_fos_00_blank_install` | `fresh-install.test.ts`: after `supabase db reset`, zero rows in workspaces, creators, posts, content_analysis |
| W18 | `config.toml` `project_id` is the cloud project ref | `founderos-content-lab`; no remote link | file check in `lab-verify` |

Dead frontend routes:

| Route | Fate |
|---|---|
| `/api/v1/analyze` | replaced by the W2 producer |
| `/api/v1/enrich` | enrichment runs inside the sync run |
| `/api/v1/transcript` | `POST /internal/v1/runs` kind `transcribe` (§6.4 M3) |
| `/api/v1/reports/daily` | `daily-report` worker output in the Today brief |
| `/api/v1/insights` | `insights` worker output in Playbook |
| `/api/v1/rss/fetch` | not exposed; Radar vendor feeds use the RSS fetcher internally |
| `/api/v1/scores/signals`, `/api/v1/scores/bundle` | dropped (signals and bundles are not Content Lab screens) |
| `/api/v1/import/bulk` | `POST /internal/v1/sources/bulk` on the existing `/import/parse` parser |
| `/api/v1/ai/report` (edge proxy target) | dropped with the edge functions |

### 6.4 Measures added to the fork (priority order)

TypeScript in `src/modules/lab/`, pure functions with an explicit `asOf` (no clock reads), ported from GladOS Lab v2 behaviour. Numbers below are binding and each has a unit test reproducing it.

| Order | Measure | Rule and numbers | Test |
|---|---|---|---|
| M1 | Breakout against the creator's own baseline | Ages: owned non-X targets 3, 6, 12, 24, 48, 72, 168, 336 h; X 0.5, 1, 1.5, 2, 3, 6, 12, 24, 48 h; judge ages 6, 24, 72, 168 (X 6, 24); mature 336 h (X 48). `valueAtAge`: interpolate log views in log age when bracketed with s2 at most 3 x s1 and s2 - s1 at most 168 h; else nearest within max(0.5, 0.25 x target); never extrapolate. Baseline cell = source, surface, epoch; sample = same cell, earlier posts in 90 days, newest 30. Matched route needs n at least 5 at that age; projected route uses the mature sample shifted by the platform growth offset when that offset has n at least 20. EB: m = median, s = 1.4826 x MAD, S2 pooled (default 0.06 until 3 cells), shrunk s~2 = (n s2 + 5 S2) / (n + 5), se2 = 1.5708 s~2 / n, tau2 floored at 0.01, B = se2 / (se2 + tau2), b = B prior + (1 - B) m, V = B tau2, ratio = 10^(y - b), 90 % interval with 1.645 sqrt(V), z = (y - b) / s~. Breakout: ratio at least 3, z at least 2, confidence not low (high n >= 30; ok n >= 10, or 5 to 9 with a fitted prior), judged age at least 24 h. Platform: YouTube Shorts epoch split at 2025-03-31; X basis `x_action` = 0.5 likes + 1 reposts + 5 replies + 5 quotes when views are absent; LinkedIn basis likes + comments + shares; TikTok shares and saves per view. Volatility classes: steady s~ under 0.15, normal 0.15 to 0.35, swingy over 0.35. Exogenous step jump: intervals starting at 48 h or later, rate at least 3 x the previous, at least +20 % and at least +500. Dual-High: creator ratio and niche ratio both at least 3, niche needs n 20. Quadrants split at niche medians. | `measure-age.test.ts` (17 h 21,000 and 41 h 33,000 give 25,067 at 24 h); `measure-eb.test.ts` (example 1: ratio 4.44x, interval 3.39x to 5.82x, z 3.76, breakout; example 2: ratio 3.39x, z 1.35, not a breakout; MAD 0 finite; n 4 null); `measure-breakout.test.ts`; `measure-platform.test.ts` (x_action 90 for likes 100, shares 10, replies 4, quotes 2); `measure-exo.test.ts` (48 h 10,000, 72 h 11,000, 96 h 16,000 flagged at 96 h) |
| M2 | Follower snapshots | `creator_snapshots` per scrape (W12); followers as of posting time feed the EB prior: prior = alpha + beta log10(F) by OLS over at least 8 cells, flat median over 3 to 7 cells, none under 3 (B = 0) | `measure-prior.test.ts`: 8 cells give B above 0; 2 cells give b = m |
| M3 | Short-form transcription | `SttProvider`: `openai` (`whisper-1`) when `OPENAI_API_KEY` is set, else `gemini` audio input on the existing Gemini key, else `not_configured`. Media: Instagram reels from detailed data video URLs; TikTok needs the downloads line above 0 (off by default, so TikTok transcription is off by default and says so); YouTube via W16 transcripts first, STT only when none. Cost per minute from `LAB_STT_PRICE_PER_MIN_USD` | `stt.test.ts` (fake provider: words, duration, outbox row); live check LC-4 |
| M4 | Ideas and scripts | Generate: 3 rounds x 8 = 24 candidates, grounded (unknown cluster, event or post ids dropped), exhausted angles dropped, embedded (`local-hash-v1`, dedupe cosine 0.82 against kept and last 30 days), MMR lambda 0.6 keeps K = 10 with quotas (at most 2 per hook form x trigger, at most 3 per topic, soft minimums 4 hook forms, 4 untaken angles, 2 tail ideas under p 0.10). Grounding rule: an idea needs 2 distinct breakout posts (event coverage on that angle, or retrieved exemplars, owned excluded), else 422 with "Found {g} breakout(s) on this angle. An idea needs 2 to be grounded." and nothing written. Scripts: deterministic rule pack (hook concreteness, one referent and one withheld fact, loops and payoff ledger, originality guard, per-platform negative-risk linter), one regeneration on gate failure, versions immutable, pairwise hook judge 2 calls per pair. LLM calls go through Go (§6.7) | `ideas-mmr.test.ts`, `ideas-grounding.test.ts` (g 1 gives 422 and zero rows), `script-rules.test.ts`, `script-versions.test.ts` |
| M5 | Radar | Free sources: HN, Hugging Face models and spaces, GitHub, vendor RSS, Wikipedia (needs `LAB_CONTACT_URL` for its User-Agent, else that source is Not set up). Priced: X watch list, TikTok Creative Center, Product Hunt through Apify lines. Events: novelty (new category, new flagship, new surface, point release, ecosystem), class (spike, adopted, unknown), window (open, closing, closed); window progress 0 to 1 from open to `window_closes_at`; crowd rule closes a window only with at least 5 active tracked creators; angles first look, real examples, hours spent, comparison, how to, money, drama, other; `recommendAngle` never null | `radar-window.test.ts`, `radar-angles.test.ts` |
| M6 | Ledger | Predictions frozen and immutable (trigger); graded at 7 days against `creator_median`; metrics within-creator pairwise accuracy, Spearman, log MAE, interval coverage, PR-AUC against base rate, bootstrap intervals; verdict beats when the paired bootstrap 90 % lower bound is above 0 on 20 or more graded posts; window 12 weeks; a predictor is shown outside the Ledger only when it beats | `ledger-immutable.test.ts` (UPDATE and DELETE refused), `ledger-grade.test.ts`, `ledger-display.test.ts` (n 4, n 9, n 20 copy) |
| M7 | Playbook | Case-control profile per format family: cases = breakouts at verdict age, controls sampled with recorded probability; lift with 90 % interval; gates of §3.7; clickbait (high ratio, low depth) and exogenous posts excluded from mining but counted in heroes | `playbook-profile.test.ts`, `playbook-gates.test.ts` |

Leakage guards (GladOS 04 §6): every measure reads an as-of view; followers are as of posting; outcome cues never enter the analysis prompt. `measure-leakage.test.ts`.

### 6.5 Jobs

Free jobs run on the fork's pg-boss schedule. Money jobs are planned by the fork and started only by Go after a reservation.

| Job | Where scheduled | Cron | Cost line |
|---|---|---|---|
| `lab-measure` recompute | fork | every 30 min and after every run | free |
| `analysis` sweep | fork | every 15 min (only stragglers inside a reserved run) | inside the run's `llm.analysis` reservation |
| `insights` | fork | after recompute (W3) | `llm.analysis` (reserved with the run) |
| `daily-report` brief | fork | 06:00 in `LAB_TZ` (default UTC) | free (deterministic text) |
| `scoring` (CINTEL) | fork | every 30 min | free |
| `lab-radar` free sources | fork | HN, HF, GitHub, vendor hourly; Wikipedia daily | free |
| `lab-ledger` grade and backtest | fork | 03:30 `LAB_TZ`, plus `ledger.early` hourly | free |
| `lab-housekeep` | fork | daily | free |
| `sync` (owned and tracked posts) | Go `fos-lab-scheduler` | daily per workspace | `apify.sync` |
| `snapshots` (fixed-age owned reads) | Go | every 30 min; tolerance per GladOS 04 §4.2 | `apify.snapshots` |
| `x` (owned X dense reads) | Go | hourly 07:00 to 23:00 | `apify.x` |
| `radar.x`, `radar.tiktok_cc`, `radar.producthunt` | Go | hourly, daily, daily | `apify.radar_*` |
| `transcribe` | Go | after sync when new short-form posts lack text | `stt` |
| `verify` actors | manual | on demand | `apify.verify` |

`fos-lab-scheduler` is a BusinessOS background job (payload carries `workspace_id`) ticking every 15 min. Per workspace with Content Lab on and a link: `GET /internal/v1/schedule/due`, then the spend flow of §6.6 for each due job with `scheduled=true`. A refused scheduled run writes `fos_lab_runs` state `refused` with the reason and emits `run.refused`; it never asks for a 412 confirm.

### 6.6 Spend lines and the gate

Line defaults (USD per month), materialized into `fos_lab_lines` on first read. The Apify and STT numbers are GladOS's (decision C21, 2026-10-11). The two `llm.*` lines are new because generation is no longer a free local CLI (§11 Q2).

| Line | Kind | Default cap | Note |
|---|---|---|---|
| `apify.sync` | apify | 46 | 25 tracked creators plus owned accounts funded for a month |
| `apify.snapshots` | apify | 22 | thins at 80 % to 6, 24, 72, 168, 336 h (X 1, 6, 24, 48 h); stops at 100 % |
| `apify.x` | apify | 10 | |
| `apify.verify` | apify | 1 | |
| `apify.radar_x` | apify | 15 | |
| `apify.radar_tiktok` | apify | 3 | |
| `apify.radar_producthunt` | apify | 1 | |
| `stt` | stt | 13 | includes 3 for controls |
| `llm.analysis` | llm | 10 | Gemini per-post analysis and insights |
| `llm.generation` | llm | 10 | ideas, scripts, judge (Go llm, role `agent`) |
| `apify.comments`, `apify.downloads`, `embed` | apify, apify, llm | 0 (off) | |

Per run cap: `LAB_RUN_MAX_USD` = 3, sent to Apify as `maxTotalChargeUsd`.

**Gate sequence** (every costed run, manual or scheduled):
1. `POST /internal/v1/runs/plan` gives `est_usd {low, point, high}` from `lab_pricing` (Apify published event prices per tier; Instagram posts are 2 events: $2.70 per 1,000 Free, $2.30 Starter), the token price table (§6.9) or STT minutes, then multiplied by the line's calibration factor (`lab_priors` `calib:<line>`, EWMA of actual over estimate).
2. Line check in Go: month-to-date settled plus reserved plus `point` at most the line cap. At `thin_at_pct` the plan is thinned (`spend.line_thinned`); over the cap gives 409 `line_capped`: "The apify.snapshots line has $0.40 left of $22 this month."
3. `platform.Spend.Reserve(scope {module: contentlab, kind}, high)`: 412 `confirm_required` with the cost sentence ("This run reads about 40 posts for $0.11 to $0.18."), or 409 `budget_exceeded`.
4. Live-spend guard: with `apify` or `cintel` not faked, a costed run needs `FOS_LIVE_SPEND_OK=1` and stays under `FOS_LIVE_SPEND_CAP_USD`; otherwise 409 `live_spend_off` and the fork is never called.
5. `POST /internal/v1/runs` with `reservation_id` and `max_usd = min(high, LAB_RUN_MAX_USD)`.
6. On `run.finished`: usage pull (§6.7), then `Settle(actual)`. When the actual is unknown, the ledger row keeps `cost_cents` null, the reservation settles at the reserved estimate, and the run is flagged `cost_unknown`. `Release()` on a run that charged nothing.

Agent-started costed runs go through `fos_approvals` (class `spend`) when over the workspace auto-approve budget.

### 6.7 Generation bridge (D11: one Go llm layer)

New generation never calls a model from the fork:
1. Go `POST /internal/v1/ideas/prepare` (or `scripts/prepare`, `judge/prepare`) gets the grounded prompts and JSON schemas; the grounding rule runs here and 422 stops before any model call.
2. Go runs `llm.Run` (role `agent`, `max_steps` 1, JSON output) per call under the run's reservation, which writes `fos_usage_events` with `module = contentlab` and the run's `job_id`.
3. Go posts the results to `/commit`, where the fork validates against the schema, grounds, dedupes, ranks and stores.

The fork's existing Gemini analysis (per post, bulk) stays in the fork on `GEMINI_API_KEY`, inside the run's reservation, and reports tokens through the outbox (§11 Q1).

### 6.8 Metering (one ledger)

- The fork writes one `usage_outbox` row per cost: each Apify run (cost from the Apify run record, `actual_source apify_run`), each Gemini call (tokens in and out, model), each STT file (minutes). Rows are written in the same transaction as the work they describe.
- Go job `fos-lab-usage-sync` runs every 60 s and on every `run.finished`. Per workspace, in one Go transaction: read `GET /internal/v1/usage?after=<usage_cursor>`, record `fos_usage_events` through M11's `Record` (kind `apify` unit `item`, `llm` unit `token` with model and tokens, `stt` unit `minute`; `module` `contentlab`; `job_id` = the `fos_lab_runs` id; `provider` `apify`, `gemini` or `openai`; `provider_ref` `cintel:<outbox id>`; `cost_cents` from `cost_usd`, null when null), advance `fos_lab_sync.usage_cursor`. Then `POST /usage/ack`. A crash before the ack re-reads rows the cursor already passed and skips them; M11's unique `(workspace_id, provider, provider_ref)` is the second guard: exactly once.
- CINTEL's `credit_transactions` and `usage_records` never change for a `fos_internal` workspace (W14). The Go ledger is the truth.

### 6.9 Integrations, env and connection states

Go env (in `.env.example` and `SETUP.md`):

| Var | Default | Use |
|---|---|---|
| `CINTEL_URL` | `http://127.0.0.1:3001` | fork base |
| `CINTEL_INTERNAL_KEY` | empty | equals the fork's `INTERNAL_API_KEY` |
| `LAB_RUN_MAX_USD` | 3 | per-run Apify cap |
| `LAB_LINE_<LINE>_CAP_USD` | empty | install-level override of a line default (dots become underscores) |

Fork env (`services/content-lab/.env`, written by `fos-bootstrap` except keys):

| Var | Note |
|---|---|
| `NODE_ENV`, `PORT` (3001), `CONTENT_LAB_HOST` (127.0.0.1), `FOS_MODE` (1), `LAB_TZ` (UTC), `LAB_DRY` | runtime |
| `SUPABASE_URL` (`http://127.0.0.1:54421`), `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL` (`postgresql://postgres:postgres@127.0.0.1:54422/postgres`), `FOS_INTERNAL_DB_URL` | from `supabase status -o env`; the last is the `fos_internal` login |
| `INTERNAL_API_KEY` | at least 32 random chars, generated by bootstrap, copied to Go's `CINTEL_INTERNAL_KEY` |
| `APIFY_TOKEN` | install-level; the workspace key passed per run wins |
| `GEMINI_API_KEY`, `GEMINI_MODEL` (`gemini-2.0-flash`, CINTEL's default) | analysis (install-level only) |
| `OPENAI_API_KEY`, `LAB_STT_PROVIDER`, `LAB_STT_PRICE_PER_MIN_USD` | STT (install-level only) |
| `RSSHUB_URL` | optional; unset means vendor feeds that need RSSHub are Not set up (no public fallback) |
| `RAPIDAPI_KEY`, `GITHUB_TOKEN`, `PRODUCTHUNT_TOKEN`, `LAB_CONTACT_URL` | optional sources |

Connections (M10 owns the catalogue): `contentlab` (Content Lab engine; Live only when `GET /api/v1/health` and `/api/v1/health/details` pass; capabilities Service, Apify, Gemini, STT from the details block) and `apify` (the workspace key). Capability states follow §6.7: `live` after a passing free check, `key_saved` when present and unchecked, `error` with the provider's message, `not_set_up` when absent. A workspace Apify key in M10 makes the Apify capability Live for that workspace even when the fork has no install key. The service health is polled every 60 s into `fos_lab_sync.last_health`, emitting `service.state_changed` on change.

### 6.10 Send to Studio

`POST /lab/ideas/:id/send-to-studio` (manager, class `write`, idempotent). The target is M02's `fos_studio_ideas`, created through M02's ideas service in process (the same path as its `POST /ideas`):
1. Go reads `GET /internal/v1/ideas/:id/handoff`: `StudioHandoff {cintel_idea_id, title, angle, tension {belief, reframe}, hook_recs[], format, platform, duration_s, grounding [{post_url, creator, ratio_text}], script? {script_id, version, sections}, lab_url}`.
2. Field map (truncated at M02's limits): title to `title` (200); first hook recommendation, or the script hook, to `hook` (500); script body sections joined, else "belief, then reframe", to `body` (2,000); format family to `format` (80); script CTA to `cta` (120); `duration_s` to `length_s`; `[platform]` to `platforms`; `type` `other`; `notes` (4,000) = "From Content Lab: {lab_url}. Angle: {angle}. Grounded in: {post_url (ratio_text)}, ...".
3. Insert `fos_lab_handoffs` (unique per idea) in the same transaction as the M02 create; a second call returns the existing `studio_idea_id` with 200. Mark the Lab idea `used`. Emit `handoff.sent` and one activity row on each module.
4. Studio switched off (`fos_modules`) gives 409 `module_off`.

### 6.11 Fallback when local Supabase cannot run

| Condition | What the run does |
|---|---|
| Docker or the Supabase CLI missing, or `supabase start` fails | `M03-S02` logs `blocked: supabase start failed: <first error line>` in `BLOCKERS.md`; every S item needing the DB is logged blocked with the same cause |
| Pure fork code (measures, rules, MMR, formatting, view builders) | still built and unit-tested in the fork with vitest; these tests need no DB |
| Go side and screens | built and tested with `FOS_FAKES` including `cintel`; the fake serves every `internal/v1` shape from fixtures validated against `openapi.internal.yaml`; screens show the shell `Fakes on` badge and never Live |
| `contentlab` connection state | `error` with "Content Lab service is not running" and a Set up link to `/connections#contentlab` (whose card points at `SETUP.md`) |

### 6.12 Fakes

`FOS_FAKES=cintel` swaps the Go `cintel.Client` for the fake. Scenarios (§6.13): `ok`, `slow`, `error`, `not_configured`, plus the Lab fixture worlds ported from GladOS `LAB_FIXTURE_SCENARIO`: `full`, `thin`, `fresh`, `quiet`, `blocked`, `running`, `degraded`. The `?sample=1` world is the `full` fixture. The fake's usage endpoint returns zero-cost rows so the metering path is exercised without spend. Fork-side fakes cover Apify, Gemini and STT for the fork's own tests.

---

## 7. Agent tools

M03 registers a built-in agent with `agents.RegisterBuiltin` (`builtin_key=contentlab`, name "Content Lab", no department until the owner sets one), created when the module is enabled (M05 §4), granted the tools below. Tools read through the same Go service as the screens, never the fork directly.

| Tool | Class | Args | Returns |
|---|---|---|---|
| `lab_today` | read | `{period?: 7 \| 30 \| 90, platform?}` | hero texts, brief, top windows, next ideas |
| `lab_breakouts` | read | `{platform?, format?, days?, dual_high?, mine?, limit? (20)}` | posts with ratio text and n |
| `lab_post` | read | `{post_id}` | post sheet view |
| `lab_radar` | read | `{state?, class?}` | events with windows and angles |
| `lab_playbook` | read | `{format}` | shown lifts, hidden count, rules |
| `lab_ledger` | read | `{}` | predictor verdicts and calibration sentence |
| `lab_ask` | read | `{q}` | deterministic Ask the Lab answer with post citations |
| `lab_add_source` | write | `{platform, handle, kind}` | source |
| `lab_plan_run` | read | `{line, kind, scope?}` | estimate and line use |
| `lab_run` | spend | `{line, kind, scope?}` | run id (approval when over auto-approve) |
| `lab_generate_ideas` | spend | `{event_id?, angle?}` | run id |
| `lab_create_idea` | write | `{title, angle, event_id?, notes?}` | idea id or the grounding refusal |
| `lab_write_script` | spend | `{idea_id, platform, duration_s}` | run id |
| `lab_freeze_prediction` | write | `{script_id, version, band}` | prediction id |
| `lab_dismiss_idea` | write | `{idea_id}` | ok |
| `lab_send_to_studio` | write | `{idea_id}` | studio idea id |
| `lab_remove_source` | destroy | `{source_id, keep_posts: bool}` | ok; the approval states "Stops tracking {handle}; {n} posts kept" or "deleted" |

No tool posts, messages or publishes (no `send` class).

---

## 8. Build items

Order follows the design order: fork, internal API, wiring, measures, metering, then Go, contract and UI. "Keys" says what an item needs: `none`, `docker` (local Supabase), or `live: <KEY>` (a live check that is logged as a blocker when the key or `FOS_LIVE_SPEND_OK` is absent; the item is still done on fakes).

| Id | Item | Keys | Done when |
|---|---|---|---|
| M03-S01 | Fork: copy CINTEL `backend/` and `supabase/` at `1b6e146` into `services/content-lab/`; drop §6.1's list; `UPSTREAM.md`; NOTICE line for the fork | none | `npm ci && npm run build && npm test` green in `services/content-lab` (CINTEL's own vitest suite) |
| M03-S02 | Local stack: `config.toml` (project id, ports 54421 to 54423, services off), `fos-bootstrap`, `_fos_00_blank_install`, loopback bind (W7, W17, W18), make targets | docker | `scripts/fos/lab-verify` green: `supabase start`, `db reset`, health 200; `fresh-install.test.ts`; `listen.test.ts` |
| M03-S03 | Tenancy: `_fos_01_tenancy`, `fos_internal` role, GUC policies on every table the internal module touches, `WorkspaceTx` (W11) | docker | `internal-tenancy.test.ts`: two workspaces, every internal route with a B id gives 404; a raw `fos_internal` query without the setting returns 0 rows; same handle tracked in both |
| M03-S04 | InternalModule: guards, workspaces, extended `/health/details`, per-run credentials, `openapi.internal.yaml` (W8) | docker | `internal-guard.test.ts`; `internal-contract.test.ts` (yaml paths equal controller routes; response samples validate) |
| M03-S05 | Wiring: W1 to W6, W9, W10, W12 to W16; dead-route map | docker | `queue-graph.test.ts`; `scrape-to-analysis.e2e.test.ts` (fake Apify and Gemini); `schedule.test.ts`; `normalize.test.ts`; `apify-input.test.ts`; `env.test.ts`; `yt-transcript.test.ts` |
| M03-S06 | Sources and runs: sources CRUD and bulk; runs plan, start, stop, progress; `lab_runs`; refuse costed runs without a reservation; `maxTotalChargeUsd` | docker | `runs.test.ts`: plan has no side effects; start without reservation 409; stop aborts the fake Apify run; progress rows advance |
| M03-S07 | Measures M1: `_fos_02_measure`, `post_metrics` written by every read, age, EB, breakout, platform, volatility, exogenous, Dual-High, quadrants, recompute job, leakage guards | none (pure) + docker (job) | `measure-age`, `measure-eb`, `measure-breakout`, `measure-platform`, `measure-exo`, `measure-leakage` tests reproduce §6.4 numbers to 3 decimals |
| M03-S08 | Measures M2: follower snapshots and the EB prior fit | docker | `creator-snapshots.test.ts`; `measure-prior.test.ts` |
| M03-S09 | Snapshot planner: due rule, tolerances, thinning, X dense reads (plan only) | none | `snapshot-scheduler.test.ts`: IG post at 10:00, tick 13:10 gives target 3 due; read at 13:05 then tick 13:40 gives nothing; tick 12:20 gives nothing; X reads at 10:30, 11:00, 11:30, 12:00 and none after 48 h; at 80 % no 3 h or 12 h target |
| M03-S10 | Measures M3: `_fos_03_transcripts`, `SttProvider`, `transcribe` run kind | docker; live: `OPENAI_API_KEY` (LC-4) | `stt.test.ts` with the fake provider writes text, words, duration and one outbox row |
| M03-S11 | Measures M4a: ideas prepare and commit, grounding rule, `local-hash-v1`, dedupe, MMR with quotas, `from_event`, `create` | none (pure) + docker | `ideas-mmr.test.ts` (24 in, 10 out, quotas hold); `ideas-grounding.test.ts` (g 1: 422, zero rows, no prepare calls) |
| M03-S12 | Measures M4b: scripts prepare and commit, rule pack, versions, judge | none + docker | `script-rules.test.ts`; `script-versions.test.ts` (PATCH with stale base 409) |
| M03-S13 | Measures M5: Radar (`_fos_05_radar`), free sources, priced plans, windows, angles, coverage, topic tide from CINTEL trends | docker | `radar-window.test.ts`; `radar-angles.test.ts` (`recommendAngle` never null) |
| M03-S14 | Measures M6: Ledger (`_fos_06_ledger`), freeze, lock triggers, grading at 7 days, verdicts, display rules | docker | `ledger-immutable.test.ts`; `ledger-grade.test.ts`; `ledger-display.test.ts` |
| M03-S15 | Measures M7: Playbook (`_fos_07_playbook`), profile, lifts, gates, DNA | docker | `playbook-profile.test.ts`; `playbook-gates.test.ts` (7 cases: gate shown, no rows) |
| M03-S16 | View models: six pages, five sheets, Ask, Setup, `LAB_COPY`, `format`, screen context | none + docker | `views-ngate.test.ts` (every `Num` with n under 5 has value null and text "not enough yet"); `views-states.test.ts` (each page in `not_configured`, `empty`, `thin`, `ready`); `views-context.test.ts` (context at most 4,000 chars) |
| M03-S17 | Metering: `_fos_08_ops` outbox, pricing, calibration, `fos_internal` plan bypass (W14), usage endpoints | docker | `usage-outbox.test.ts`: fake run writes outbox rows; ack marks them; zero `credit_transactions` |
| M03-B01 | `cintel` client (completes X14) from `openapi.internal.yaml`, plus the fake with scenarios and fixture worlds | none | `go test ./internal/founderos/cintel -run 'TestClient\|TestFake'`; `TestFakeFixturesMatchContract` validates every fixture against the yaml |
| M03-B02 | Service link (completes X16): workspace create calls `POST /internal/v1/workspaces`; `fos-links-repair` re-creates a missing CINTEL workspace | none (fake) | `TestLabLinkCreateAndRepair` |
| M03-B03 | Migrations 203 to 205, `store.go` | none | migration test; tenancy suite covers the three tables |
| M03-B04 | `contentlab` package: routes, allow-listed proxy, workspace mapping, error mapping (fork 404, 409, 422 pass through; fork 5xx or refused connection gives 502 with the real error; unset URL or key gives 503 `not_configured` with `setup: /connections#contentlab`), sample world | none | `TestProxyAllowList` (an unlisted path is never forwarded); `TestErrorMapping`; `TestSampleReadOnly` (write with `sample=1` gives 409) |
| M03-B05 | Spend: lines, gate sequence, thinning, live-spend guard, settle and release | none | `TestRunSpendFlow`: 412 then confirm runs once; 409 at line cap; settle uses the outbox actual; unknown actual settles at the estimate with null cost; `FOS_LIVE_SPEND_OK` unset never calls the fork |
| M03-B06 | `fos-lab-usage-sync` | none | `TestUsageSyncExactlyOnce`: duplicate pull and a crash before ack leave one ledger row per outbox row |
| M03-B07 | `fos-lab-scheduler` | none | `TestSchedulerReservesBeforeRun`; `TestSchedulerRefusesAtCap` (state `refused`, event emitted, no 412) |
| M03-B08 | Generation bridge (§6.7) on the stub provider | none | `TestGenerateIdeasBridge`: prepare, 3 stub calls, commit, 3 usage rows with `module contentlab`; 422 grounding makes no llm call |
| M03-B09 | Send to Studio (§6.10) | none | `TestSendToStudioOnce` (second call returns the same `fos_studio_ideas` id); `TestSendToStudioMapping` (every field within M02's limits, long text truncated at them); `TestSendToStudioModuleOff` (409 `module_off`) |
| M03-B10 | Events, activity, run stream | none | `TestRunStreamEvents` (queued, progress, finished in order, `Last-Event-ID` resumes) |
| M03-B11 | Agent tools (§7) | none | `TestLabToolClasses`; `TestLabRunToolNeedsApproval` over the auto-approve budget |
| M03-B12 | Capability states for M10's `contentlab` entry, per-run Apify key resolution, health poll | none; live: `APIFY_TOKEN`, `GEMINI_API_KEY` (LC-1) | `TestLabCapabilities`: details ok gives Live; failed check gives Error with the message; `TestApifyKeyPerRun` (workspace key passed, never in the fork's DB or logs) |
| M03-A01 | `openapi.yaml`: every `/fos/lab/**` route and schema; `npm run api:gen` | none | `scripts/fos/contract-check` green; generated types compile |
| M03-A02 | `x-sse-events` for topic `contentlab` and the run stream | none | contract check lists every §5.3 event |
| M03-U01 | Lab frame: tabs, search pill, quick and create actions, Setup button, mode chips, banner, run dialog, run progress | none | `web/tests/lab/frame.spec.ts`: each mode banner; Run now shows the estimate, 412 confirm runs once; progress survives route change |
| M03-U02 | Today | none | `lab/today.spec.ts`: fixture `full` shows `1.4x` and `+18%`; fixture `thin` shows "not enough yet" and no delta |
| M03-U03 | Radar | none | `lab/radar.spec.ts`: filters change lanes; lane click opens `?event=` |
| M03-U04 | Breakouts | none | `lab/breakouts.spec.ts`: Dual-High only on fixture `thin` shows "not enough yet"; card opens `?post=` |
| M03-U05 | Playbook | none | `lab/playbook.spec.ts`: family under gate shows the gate and readiness date, no table rows |
| M03-U06 | Ideas | none | `lab/ideas.spec.ts`: Generate confirm then 10 ideas; New idea with g 1 shows the 422 sentence; Send to Studio twice gives one Studio idea |
| M03-U07 | Ledger | none | `lab/ledger.spec.ts`: hidden predictor shows its reason line; n 9 shows "at chance until n 20" |
| M03-U08 | Sheets: post, event, script, test, ask, setup; precedence; Back closes | none | `lab/sheets.spec.ts`: two params open only the higher one; script editor unsaved guard; stale save 409 offers reload |
| M03-U09 | Honesty and n-gates | none | `web/tests/honesty.spec.ts` covers `/lab/**` (Not set up plus Set up link for each slug); `lab/ngate.spec.ts`: no digit renders inside any element bound to a `Num` with value null |
| M03-U10 | Screen context per route (§7.5) | none | `lab/context.spec.ts`: dock message carries route, selected ids and a summary of at most 4,000 chars |
| M03-L01 | Live check pass: LC-1 to LC-6 (§9.4) | live: `APIFY_TOKEN`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `FOS_LIVE_SPEND_OK=1` | results recorded in `BUILD-LOG.md`; each missing key logged in `BLOCKERS.md` |

Screens whose library items are missing at P7 follow §0: hooks, routes, loaders and tests are built; the screen logs `waiting on library item <name> (wave W<n>)`.

---

## 9. Tests

### 9.1 Fork (`services/content-lab`, vitest)

| File | Asserts |
|---|---|
| CINTEL's existing suite | still green after the fork changes |
| `internal-guard`, `internal-tenancy`, `internal-contract` | §8 S03, S04 |
| `queue-graph`, `scrape-to-analysis.e2e`, `schedule`, `env`, `listen`, `fresh-install` | wiring and stack |
| `normalize`, `apify-input`, `yt-transcript`, `analysis-provenance`, `creator-snapshots` | ingestion fixes |
| `measure-*`, `snapshot-scheduler` | §6.4 numbers |
| `stt`, `ideas-*`, `script-*`, `radar-*`, `ledger-*`, `playbook-*` | M3 to M7 |
| `views-ngate`, `views-states`, `views-context` | view models |
| `runs`, `usage-outbox` | runs and metering |

### 9.2 Go (`go test ./internal/founderos/contentlab ./internal/founderos/cintel -count=1`)

Every `Test*` named in §8, plus: the tenancy suite over all `/fos/lab/**` routes (A member of A gets 404 on B ids; member gets 403 on manager routes); the contract check; the fake-fixture contract test.

### 9.3 Web

vitest for hooks (`useLabPage`, `useRunProgress` polling cadence 4, 8, 15 s, `useLabSheet` precedence) and the "no formatting of `Num.value`" lint (`scripts/fos/no-num-format` greps `web/src/modules/lab` for `.value` passed to a formatter). Playwright specs of §8 U items on fakes. Route smoke covers all six routes and each sheet param; API smoke covers every GET.

### 9.4 Live checks (logged, never block the gate)

| Id | Check | Cost bound |
|---|---|---|
| LC-1 | first live sync of one owned account, 30 posts, analysis on | at most $0.50 |
| LC-2 | `verify` actors: each actor's current input fields and one output item per platform | `apify.verify`, at most $1 |
| LC-3 | the Apify run record field that carries the run's charge; calibration factor written | from LC-1 |
| LC-4 | STT price per minute and a 60 s reel transcribed | at most $0.05 |
| LC-5 | Gemini analysis tokens reach `fos_usage_events` with model and cost | from LC-1 |
| LC-6 | dedupe threshold: pairwise cosines of one live Generate batch | `llm.generation`, at most $0.20 |

---

## 10. Out of scope

- `/lab/creatorverse` (3D creator network) and `/creative-engine`: listed in `ARCHITECTURE.md`, not in SPEC §1's six screens.
- Retention cards (YouTube Analytics and Instagram insights OAuth), the comments layer, frame contact sheets (ffmpeg), sponsor radar, morning brief delivery to Telegram. The Ledger omits the retention region rather than showing it empty.
- CINTEL's frontend, Vercel handlers, Stripe, signals, bundles, collections, content drops, deck configs, export, the Gemini research chat (`/chat/stream`).
- Squashing or trimming CINTEL's 112 migrations (unused tables stay; editing applied history costs more than it saves).
- Hosted deploy of the fork, Supabase cloud, Realtime push to Go.
- Any pre-publish virality score.

---

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q1 | Should the fork's per-post Gemini analysis also move to the Go llm layer (D11)? | No for this run. SPEC §11 puts `GEMINI_API_KEY` in the fork's env, analysis is bulk and existing, and it is metered through the outbox. New generation goes through Go (§6.7) |
| Q2 | Caps for the two new `llm.*` lines | $10 each per month, editable by admins. GladOS had no LLM line (local CLI at $0) |
| Q3 | STT provider | `openai` `whisper-1` when its key exists, else Gemini audio, else Not set up. Price per minute is config, verified by LC-4 |
| Q4 | M02's ideas have no origin column | `fos_lab_handoffs` is the origin record; the Studio idea's notes carry the Lab link. M02 needs no change |
| Q5 | Route name for GladOS's Lab Studio | `/lab/ideas`, tab "Ideas" |
| Q6 | Field scatter | binned `heatmap` until the library has a scatter |
| Q7 | Who schedules money jobs | Go (`fos-lab-scheduler`), so no spend bypasses the gate; the fork schedules only free jobs |
| Q8 | Usage push or pull | pull with a cursor, so Go stays the only caller (§4.1) and needs no inbound credential |
| Q9 | Supabase CLI version | the version installed at build time, recorded in `SETUP.md` and `UPSTREAM.md` |
