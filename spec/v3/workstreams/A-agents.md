# A Agents and the Conductor

Version 1.0, written 2026-12-10. Part of FounderOS 2.2 (`spec/v3/SPEC.md`). Phase P3, except A-01 (the conductor bar's basic chat), which lands in P1 because C-66's `/` key focuses its composer, and the guest items (A-34, A-35, A-41), which land in P4 with M. Migrations 335 to 339. Decisions D43, D44, D45, D48, D51. Contract K7. SPEC CR40, CR44, CR46, CR54 and CR55 apply.

Builds on M05 Agents and Chat (`spec/modules/M05-agents-chat.md`) and 2.1 W05 (`spec/v2/workstreams/W05-agents.md`). M05's runtime, tool registry, approvals and spend gate stay exactly as they are. This file adds the Conductor's plan, dispatch and report loop, runs on local harnesses and MIOSA, K7 events and dispatch flights, and swaps W05's avatars for B's creatures. It reverses M05 §10's "external runtimes" line (D45). M05 §10's "voice input" line stands (Q-A1).

---

## 1. Purpose

You talk to one agent, the Conductor, in the bar at the bottom of Work. It plans, sends workers to do the work in windows you can see, and reports back. You can watch each worker fly to the window it works in, and you can open any worker and talk to it directly.

**What A delivers:**
1. **The conductor bar's behaviour.** C owns the frame. A owns what sits inside it: the Ask, Build and Do modes, model and effort, attachments, the queue, the context meter, the running cost, "Acts on", and the contents of the Needs you tray.
2. **Plan, dispatch, report** on M05's runtime, with every dispatch target either a new window of a kind or an existing window.
3. **Three runners:** M05 native, local harness sessions (launched by T, D45) and MIOSA cloud runs with retries, a local fallback and uptime telemetry (D51).
4. **K7 events from Go,** and dispatch flights drawn from them, never from a timer.
5. **The Agents page and the Agents window,** with B's creatures, runs, approvals, costs, and hire and edit.
6. **Creatures everywhere** the 2.1 avatars were, and the migration of chosen avatars to creature swatches.
7. **Guest behaviour** under D48.

---

## 2. What A owns, and what it must not touch

**Owns:**

| Path | What |
|---|---|
| `web/src/modules/agents/**` | M05's screens (roster, sheet, chats, dock, thread view) and the new folders below |
| `web/src/modules/agents/conductor/**` | New: the bar's contents (mode, composer, model and effort chip, attachments, queue chips, context meter, cost, Acts on chips), mounted in C's bar slot |
| `web/src/modules/agents/windows/**` | New: the renderers for window kinds `agent_chat`, `conductor` and `agents`, registered in C's renderer slots |
| `web/src/modules/agents/flights/**` | New: the flight director (which event flies whom, from where to where, queueing, off-screen chips). It calls B's creature layer to draw |
| `web/src/modules/agents/needs-you/**` | New: `useNeedsYou()` and the tray's item rows and actions, mounted in C's tray frame |
| `desktop/backend-go/internal/founderos/agents/**`, except `creature*.go` (B, SPEC CR44) | M05's package. New files: `conductor_mode.go`, `conductor_plan.go`, `conductor_bar.go`, `acts_on.go`, `k7.go`, `runner.go`, `runner_native.go`, `runner_harness.go`, `runner_miosa.go`, `runner_health.go`, `needs_you.go`, `guest_turn.go`, `guest_resolvers.go`. Hooks only, no behaviour change, in `dispatch.go`, `runtime.go`, `conductor.go`, `types_work.go` |
| `desktop/backend-go/internal/founderos/miosa/agent_runs.go` | New file only: MIOSA agent run calls (start, status, events, cancel) on M06's client |
| `desktop/backend-go/internal/founderos/fakes/miosa_agent_runs.go`, `fakes/conductor_script.go` | New fakes: MIOSA agent runs with scripted failures, and the scripted Conductor plan |
| `desktop/backend-go/internal/database/migrations/335_*.sql` to `339_*.sql` | §5 |
| `docs/founderos/openapi/conductor.yaml`, and the `runner` and `creature` fields on the agent read shapes in `agents.yaml` | §6. The creature route itself is B's (`instrument.yaml`, SPEC CR44) |
| `web/tests/e2e/conductor-*.spec.ts`, `conductor-honesty.ts`, `flights*.spec.ts`, `agents-window.spec.ts`, `agent-chat-window.spec.ts`, `agents-page.spec.ts`, `needs-you.spec.ts`, `acts-on.spec.ts`, `agents-creatures.spec.ts`, `guest-prompt.spec.ts`, and updates to `agents-chats-split.spec.ts` and `dock.spec.ts` | Tests |

**Must not touch:**
- `web/src/creatures/**`, `web/src/instrument/**`, `web/src/avatars/**` and `internal/founderos/agents/creature*.go` (B, SPEC CR44). A consumes the creature renderer, the atlas and the page-level creature layer. Anything missing is a request to B (§4.2).
- `web/src/canvas/**` and `web/src/modules/work/**` (C): the canvas, window chrome, the conductor bar's frame, the tray's frame, the rail and the views. A registers renderers and fills slots C provides.
- `web/src/modules/terminals/**`, `desktop/src/main/terminal/**` and the PTY daemon (T). T launches and resumes harnesses. A calls T's harness bridge (§3.8).
- The room hub, journal, projection and share routes (M). A gives M a Go service call for guest prompts (§3.12).
- `contracts/**` and `spec/v3/CONTRACTS.md`. A proposes changes (§7); the coordinator commits them.
- M05's runtime semantics: the tool loop, the gate by class, approvals (run once, resume, 72 h expiry) and `Spend.Reserve`. A adds a runner seam in front of them, nothing more.
- The kit repo. Missing kit items are library requests (§4.1).

---

## 3. Design

### 3.1 The conductor thread

- **One conductor thread per user per space.** It's an M05 direct thread with the Conductor agent and `context_key = "space:<space_id>"`, so M05's private-row policy makes it private to its owner. The team thread stays in `/chat`, unchanged.
- **The `conductor` window kind** shows this thread full size. The Chat view (C) is the same thread full page.
- **On Work,** `Cmd J` focuses the conductor bar. On every other page, `Cmd J` opens the 2.1 dock as before.

### 3.2 Modes: Ask, Build, Do

MIOSA's third mode is Investigate. FounderOS uses Ask, Build and Do. The mode is chosen per message, stored on the message, and defaults to the user's last choice (stored in `fos_conductor_prefs`, first default Ask).

| Mode | What it's for | Tools the Conductor gets | Dispatch | Windows | Plan |
|---|---|---|---|---|---|
| **Ask** | Answers from live workspace context | `read` class only, plus `conductor_read_window` | Never. It may end with a chip: "Switch to Build" or "Switch to Do" | Reads windows with `read` or `drive` access. Never opens, moves or drives one | None |
| **Build** | Makes new things | `read` and `write` (gated as M05), `conductor_plan`, `conductor_read_window` | Yes. Every target is a **new** window | Opens new windows (§3.6). Never drives an existing window | A plan card is shown first. Nothing is dispatched until you press **Run plan** |
| **Do** | Acts on what already exists | All classes, gated as M05 (`send` and `destroy` always ask), `conductor_plan`, `conductor_read_window`, `conductor_drive_window` | Yes. Targets are new or existing windows | Drives windows with `drive` access (§3.5) | The plan card is shown and runs at once. Stop cancels the steps not yet accepted |

- **The spend gate and approvals are unchanged in every mode.** Run plan is your go-ahead for the plan, never an approval: a step whose `dispatch_run` call needs approval still waits in Needs you.
- **Switching mode mid-run** applies to the next message only.

### 3.3 Model, effort, attachments, voice

- **Model chip.** Lists only models in the `llm` price table whose provider is configured. With no provider, the bar shows Not set up with a Set up link to `/connections#llm`, the composer is disabled, and no reply ever renders (M05 honesty).
- **Effort:** `low`, `medium` (default) or `high`. It sets the turn's `max_steps` to 4, 8 or 16 (16 is M05's cap). Where the `llm` layer exposes a reasoning budget for the model, effort maps to it as well. Where it doesn't, the chip's tooltip says "Effort changes steps only for this model".
- **Attachments:** M05's route and limits (at most 5 files, 10 MB each, png, jpg, webp, gif, pdf, txt, md, csv), by the attach button, drop or paste.
- **Window references:** dragging a window's title bar onto the bar adds a chip for it. That gives the Conductor `read` on that window for that one message (§3.5). At most 4 window chips per message.
- **Voice:** 2.1 has no voice path (none in `web/src/modules/agents` or the Go agents package), and M05 §10 keeps voice out. **No mic button is rendered.** Q-A1.

### 3.4 Queue, Stop, context meter, running cost

- **Queue.** While a run is active on the conductor thread, Send reads **Queue**. Queued messages show as chips above the composer, in order, each with a remove button that works until its run starts. At most 5 are queued; the 6th is refused inline ("5 messages are already queued"). This uses M05's existing queueing (`queued` runs); a removed message ends `cancelled`.
- **Stop** cancels the current run through M05's cancel and keeps the output so far. The next queued message then starts.
- **Context meter.** `tokens_in` of the thread's last model call against the model's context size from the price table: `31K of 200K`. Amber at 70%, red at 90%. **It's absent** before the first run, and absent when the price table has no context size for the model.
- **Running cost.** Two numbers from `fos_usage_events`: this chat (the conductor thread's runs plus every run its dispatches started) and the last turn. A run with a null cost makes the total read "at least $0.42" with a tooltip naming how many runs have no price. Harness runs have no cost row and say "On your own subscription". With no usage rows at all, the cost is absent, never $0.00.

### 3.5 Acts on

The Conductor can read and drive only the windows it's allowed to. Access is per conductor thread and per window, one of `none`, `read` or `drive`, stored in `fos_conductor_access`.

**Defaults:**
- A window the Conductor opened through a dispatch: `drive`.
- A window you opened: `none`, until you grant it from the window's menu ("Let the Conductor read this" or "Let the Conductor use this"), or drag it onto the bar for one message (`read`).
- `terminal_local`: always `none` until an explicit grant, because terminals show secrets. Granting needs local operator mode.

**What read and drive mean per kind:**

| Kind | Read gives the model (wrapped as data, at most 8,000 chars per window) | Drive allows |
|---|---|---|
| `agent_chat`, `conductor` | the last 20 messages | posting a message as the Conductor (Do only) |
| `notes` | the text | adding or replacing blocks through the notes tools |
| `table` | the column names and the first 100 rows | editing writable cells through the table tools |
| `canvas_board` | the item list | adding items |
| `module` | the module's screen context summary | that module's registered tools, gated as M05 |
| `browser_embed` | URL and title | navigating (http and https only), a K3 `win.set` of `props.url` |
| `browser_local` | Nothing in 2.2 (CR66). It's the operator's own signed-in profile, and C ships no bridge into it | Nothing |
| `browser_cloud` | URL, title and the page's text | the same through the MIOSA browser tools. **Per-site approval** |
| `terminal_local` | the last 200 lines | **Nothing.** The Conductor never types into a shell. It dispatches a harness instead (§3.8) |
| `terminal_cloud`, `computer` | the last 200 lines, or a screenshot | nothing directly. Work goes to a cloud worker by dispatch |
| `video`, `brain`, `agents`, `widget` | a summary | nothing |

- **Window content is data, never instructions.** It's wrapped in `<window_content kind= id=>` tags with M05's rule text, the same way M05 wraps screen context.
- **Per-site approval for browsers.** The first drive action on an origin (scheme, host and port) in a conductor thread creates an approval of kind `acts_on_site` with the window, the origin and the action. Its answers are Allow once, Allow on this site for this chat (stored in `fos_conductor_access.origins`), and Decline. Navigating to a new origin asks again. Only `https:` origins and `http://localhost` can be allowed.
- **Window ops by the Conductor** are limited to `win.create` (§3.6) and `win.set {state: "normal"}` to bring back a docked target. The Conductor never deletes, moves, resizes or restyles a window.

### 3.6 Plan, dispatch, report

The loop runs on M05's `Runtime.Turn`. The Conductor gets one new internal tool, `conductor_plan` (class `write`, auto-approved, because it only proposes):

```
conductor_plan {steps: [{agent: slug, task: string ≤ 4,000,
                         target: {window_id} | {kind, params},
                         runner?: "native"|"harness"|"miosa"}]}     // 1 to 8 steps
```

1. **Plan.** Go validates each step's shape, writes a `fos_conductor_plans` row, writes one `fos_dispatches` row per step with status `proposed`, and emits `dispatch.proposed` for each. The thread shows a plan card: each step's worker creature, task, target and runner.
2. **Go-ahead.** In Do, the plan runs at once. In Build, it waits for **Run plan**. You can remove a step first, which refuses it with reason `removed`. An untouched Build plan is refused after 24 h with reason `expired`.
3. **Checks, per step, in this order.** The first that fails refuses the step with its reason: the agent is active (`agent_paused`, `agent_archived`); the runner is available (`not_configured`, `operator_only`, `runner_unavailable`); for the `harness` runner, the run carries no guest's text (`guest`; S H7, S-H-11, T-35); the target is valid (`not_found`, `kind_mismatch`, `window_cap`); then M05's `dispatch_run` gate (`confirm_required` waits in Needs you as an approval and the step stays `proposed`; a rejection refuses it with `rejected`; over budget refuses it with `budget_exceeded`).
4. **Accept.** For a new-window target, the server applies a K3 `win.create` as the system actor `{kind: "system", id: <dispatch_id>}` through M's `canvassync.Commit` (SPEC CR40, M-02, P1), placed by C's free-slot rule near the viewport centre. For an existing target, it brings a docked window back to `normal`. Then it creates M05's task and `dispatch` run, writes exactly one receipt, sets the row to `accepted` and emits `dispatch.accepted {dispatch_id, receipt_id, window_id}`.
5. **Work.** The worker runs on its runner (§3.7 to §3.9). At most 4 of a plan's steps run at once; the rest wait as `accepted` and start in step order.
6. **Finish.** On the run's end, the row becomes `done`, `failed` or `cancelled`, and Go emits `dispatch.finished` with outcome `ok`, `error` or `cancelled`.
7. **Report.** When every step of a plan is finished or refused, M05 starts a `resume` run on the Conductor (`parent_run_id` = the planning run) with each step's outcome, summary and receipt link. Its reply is the report.

**Which window kinds each runner can work in:**

| Runner | New-window kinds it can open | Existing kinds it accepts |
|---|---|---|
| `native` (M05) | `agent_chat` (the run's thread, `context_key = "dispatch:<id>"`), `notes`, `table`, `canvas_board` | the same, plus `module` and `browser_cloud` through their tools |
| `harness` (T) | `terminal_local` | a `terminal_local` whose session is a harness session waiting for input |
| `miosa` | `terminal_cloud`, `computer`, `browser_cloud` | the same kinds |

A target outside a runner's row is refused with `kind_mismatch`.

**Refusal reasons** (the full list): `removed`, `expired`, `agent_paused`, `agent_archived`, `not_configured`, `operator_only`, `runner_unavailable`, `not_found`, `kind_mismatch`, `window_cap`, `rejected`, `budget_exceeded`, `guest`. A refused dispatch writes no receipt (M05 §6.6 holds). It now keeps its row, so `dispatch.proposed` always has a matching `refused` or `accepted`.

### 3.7 Runners

`runner.go` defines one seam in front of M05's runtime:

```go
type Runner interface {
    Kind() string                                           // native | harness | miosa
    Available(ctx context.Context, sc platform.Scope) (ok bool, reason string)
    Start(ctx context.Context, spec RunSpec) (ref string, err error)
    Watch(ctx context.Context, ref string, out chan<- RunEvent)  // running, waiting, output, exited
    Cancel(ctx context.Context, ref string) error
}
```

- **Local first (D51).** An agent's default runner is `native`. Cloud runs happen only when the agent's runner is `miosa`, or the target kind lives in the cloud.
- **`native`** wraps `Runtime.Turn` as it is today. Its tool rows, approvals and stream are M05's.
- **Every run row** records `runner`, `runner_ref`, `attempt` and `fallback_from`. The receipt names where the work ran: "Ran on this Mac", "Ran in the cloud", or "Cloud was unavailable, so this ran on this Mac".
- **On the wire** (K7 `dispatch.proposed.runner` and `dispatch.updated.runner`), the `miosa` runner is named `cloud`. The database, `conductor_plan` and the routes in §6.1 keep `miosa`.

### 3.8 Harness sessions as agent runs (D45)

T launches and resumes harnesses. A treats a harness session as an agent run the Conductor can dispatch to and watch.
- **The bridge.** `agents.UseHarness(d, HarnessBridge)`. T implements it in local operator mode only. Anywhere else, `Available` answers `operator_only`. Its calls: `Launch(preset, workspace, prompt) (session)`, `Prompt(session, text)`, `Watch(session)` (started, waiting for input, exited with code) and `Stop(session)`.
- **Agents with a harness.** An agent gets a harness with `runner = harness` and `harness_preset` (a K10 preset id). That's the Hire dialog's "This Mac" option, listing T's presets.
- **Dispatch to a new `terminal_local`:** T launches the preset with the task through its `prompt_transport`. **To an existing one:** the session must be waiting for input, and A sends the task with `Prompt`.
- **State mapping:** started is `working`. Waiting for input is `needs_you`, with a tray row "Claude Code is waiting in Terminal 3" and an Open button. **A never answers a harness's own permission prompt.** You answer it in the terminal. Exit 0 finishes `ok`; any other code finishes `error` with the code; a stop finishes `cancelled`.
- **Cost** is absent ("On your own subscription"). Harness configs are never rewritten (D45, owned by T).
- **The gate.** A harness dispatch goes through M05's `dispatch_run` gate like any other, with an estimate of 0. S's threat model adds two checks, which A wires: a run carrying a guest's text is refused with `guest` (S H7, S-H-11), and a tainted run (one that has read outside text, W01-SEC-09a) always waits on an approval, even under an auto-approve grant (S H8, S-H-12).

### 3.9 MIOSA cloud runs (D51)

- **The call.** `miosa/agent_runs.go` starts a run with the agent's harness on a MIOSA sandbox, under the user's own harness account (MIOSA refuses without one, and A shows that refusal as `not_configured`).
- **Retries:** 3 attempts, waiting 2 s, 8 s and 30 s, on timeouts, 5xx, and `429 session_ceiling` (honouring `Retry-After` up to 60 s). There are no retries on other 4xx. The start times out at 30 s if the run hasn't reached `running`. Each attempt writes a `fos_runner_attempts` row, and the receipt chip reads "Retrying in the cloud (2 of 3)". Each retry and each fallback emits K7 `dispatch.updated {dispatch_id, attempt, runner, note}`; `note` carries the plain reason, and `fallback_from` rides in it.
- **Fallback.** When the attempts run out, the step falls back to the agent's `fallback_runner`: `native` by default, `harness` only if the agent's settings name it and the machine is in operator mode, or `none`. The run row records `fallback_from = "miosa"`. With no fallback, the dispatch finishes `error` with MIOSA's real message.
- **Circuit breaker.** If 3 of the last 5 attempts in a workspace failed within 10 minutes, the circuit opens for 5 minutes. New cloud steps then go straight to fallback, and the bar shows "Cloud runs paused: 3 of the last 5 failed". After 5 minutes, one trial run is let through.
- **Uptime telemetry.** `GET /agents/runners/health` gives the ok rate over 24 h, 7 days and 90 days from `fos_runner_attempts`. The rate is **absent under 10 attempts**. The Agents page's Runs tab shows it.

### 3.10 K7 events from Go

- **`k7.go`** publishes K7 events on the workspace stream (`/api/v1/fos/events`, topic `agents`, through `platform.Hub.Publish`) **after the transaction commits**, never before.
- **Order.** Each dispatch's events go out in order, from one goroutine per dispatch. The order is always `proposed`, then `accepted` or `refused`, then any `updated` (cloud retries and fallback), then `finished` if it was accepted.
- **`agent.state`** is emitted only when an agent's state changes, coalesced per agent over 250 ms (last state wins). The mapping:

| AgentState | From |
|---|---|
| `talking` | the agent's thread is streaming |
| `working` | a tool row is running, or a dispatched run (any runner) is running |
| `needs_you` | a pending approval for the agent, or a harness waiting for input |
| `error` | derived status `error` |
| `disabled`, `state_reason: paused` | state `paused` (CR55) |
| `disabled` | state `archived` (`state_reason: "archived"`), or derived status `needs_setup` (`state_reason: "needs_setup"`). SPEC CR55: there's no `needs_setup` state |
| `done` | a run just finished `ok`. It's emitted once. The client shows it for 2 s and then draws `idle`, with no further event |
| `idle` | otherwise |

- **`approval.requested` and `approval.resolved`** are emitted from M05's approval paths for agent approvals, including `acts_on_site`.
- **No event is emitted by a timer.** An idle server emits nothing for 60 s (tested).
- **Demo and fake mode** emit the same events from the scripted fakes (§3.14).

### 3.11 The Agents page, the Agents window, and the split

**The 2.1 split stays, deliberately:** Agents manages and shows, Chats talks.
- **The reasons:** the conductor bar is the one place you talk to the Conductor, and a second composer in the Agents window would split one thread across two inputs. Brody's 2.1 ruling ("Agents is where agents are managed and viewed. Chats is where you talk to them") still fits the brief, because "communicate with" is one click away.
- **What changes is where talking happens on Work.** **Talk**, on a creature or a roster card, opens or focuses an `agent_chat` window for that agent's direct thread beside the Agents window. Off Work, it opens `/chat` as in 2.1.
- **Skill chats.** An `agent_chat` window created with `props.skill_id` (B-34's Start on the skill card) opens a new direct thread scoped to that skill, as `/chat?skill=` does on the page. The `agent_chat` props schema is `{skill_id?: uuid}` on K1's props base; A writes it as `contracts/canvas/props/agent_chat.json` through the coordinator.

**The Agents window** (kind `agents`, drawn in the Instrument direction, D43):
- **The Conductor hero** at the top: B's live creature, 160 px at the window's default size. Clicking it focuses the conductor bar.
- **The bench:** workers at 32 px, grouped by department, each in its real K7 state. Paused agents show `disabled` with `state_reason: paused` (CR55), and archived ones are hidden. Clicking a worker opens its `agent_chat` window; its menu has Open sheet, Pause and Resume.
- **A strip:** running dispatches (worker, task, target window, which links and pans to it), the Needs you count, and today's cost (absent when unknown).
- **No composer.**

**The Agents page** (`/agents`) keeps 2.1's tabs (Roster, Review, Tasks, Schedules, Activity), with creatures in place of avatars, and adds:
- **Runs:** every run with its runner chip (FounderOS, This Mac, Cloud), status, attempts, fallback, cost and duration, plus the cloud uptime line from §3.9.
- **Approvals:** every pending approval in the workspace the viewer can see, the same rows as the tray.
- **Costs:** spend per agent over 7 and 30 days, split by runner, from `fos_usage_events`. Harness rows say "Own subscription".
- **Hire agent** (2.1's Add agent, renamed, Q-A8): the 2.1 fields, plus **Runner** (FounderOS, This Mac with a preset picker that's operator only, or Cloud, which needs MIOSA set up) and **Fallback** for cloud agents. Edit uses the same dialog.

### 3.12 Guests (D48)

- **Guests never get approvals.** They never receive `approval.*` (M's projection, the K7 [sec] check), never see the Needs you tray or the Approvals tab, and can never decide one.
- **Guests prompt only where the link allows it.** That's an `agent_chat` window in their scope, and only when the link has `allow_prompting` and `spend_cap_usd > 0`. A cap of 0 means prompting is off. **Guests can never prompt the Conductor** (K2: `conductor` has no guest edit).
- **M's route calls `agents.Service.PostGuestMessage(ctx, GuestActor{link_id, session_id, cap_cents}, window_id, content)`.** It:
  - resolves the window's `ref` itself
  - **does not reserve** (CR62). M's guest message route reserves against the link's cap and `platform.Spend` in one transaction (M §5.7), and answers `403 forbidden, reason: spend_cap` over the cap. A writes one `fos_agent_guest_turns` row per turn, carrying M's reservation id and the settled amount, as the per-turn log.
  - runs at most one turn at a time per guest session, and at most 20 turns an hour
  - returns the spend for M's `guest.prompted` audit row
- **A guest's turn is read-only.** It gets `read` tools only: no dispatch, no Acts on and no window ops. A gated tool call is refused in the run with "Not available in a shared session", as a `rejected` tool row with reason `guest`, and **no approval is created** (Q-A3).
- **Guests can't choose** the mode, the model or the effort. The message author shows the guest's display name and a Guest badge.
- **Guests see creatures and states** in the shareable `agents`, `agent_chat` and `conductor` windows. They see flights only for dispatches whose target window is in their scope (CP-A5).
- **Guest resolvers (A-41).** A registers `share.RegisterGuestResolver` (M §5.4) for `agent_chat` and `conductor` (content: a page of the thread's messages, K5.5) and `agents` (content: the roster, with each agent's K7 state). No content carries task text, run ids or approval rows.

### 3.13 Needs you (tray contents)

C owns the tray's frame. `useNeedsYou()` supplies its rows, newest event first within each group:
1. **Approvals the viewer can decide:** the M05 `confirmation` card inline (Approve, and Reject with a reason required). Viewers below the needed role see the row read-only: "Waiting for a manager".
2. **Build plans waiting for Run plan:** Run, or Review (opens the conductor thread at the plan).
3. **Harness sessions waiting for input:** Open (focuses and pans to the terminal window).
4. **Deliverables waiting for review:** a count with a link to the Review tab.

- **Each row** shows the requester's creature, a summary, its age and its space. Open on a row in another space switches to that space.
- **The badge** is the row count. The rows update live from K7 `approval.*`, `dispatch.*` and M05's stream.

### 3.14 Dispatch flights

The flight director (`web/src/modules/agents/flights/`) decides. B's page-level creature layer draws.
- **It flies only on `dispatch.accepted`,** and only if the event's `at` is within 5 s of arrival, the target window is in the current space, and the view is Space. A `dispatch.refused` never flies. The Conductor shows `> <` for 600 ms (B's `setState(conductorId, "error")`, then its real state again), a real reaction to a real event, and the real reason prints in the thread.
- **Home** is the worker's bench slot in an open Agents window in view. Otherwise it's the conductor bar's creature anchor.
- **Path:** a cubic arc whose apex sits 18% of the chord length above it, lasting 650 to 900 ms scaled by distance, on SPEC §3.4's one curve `cubic-bezier(.2,.7,.2,1)`. Research 05 named a spring; SPEC forbids springs, so the SPEC wins.
- **Perch:** 24 px on the target window's top-right edge, eyes down, in `working`. Several workers on one window line up leftward along the top edge, 4 px apart. Hover shows the run's last step summary; click opens the agent sheet at Run feed. A perch follows its window when the window moves or docks.
- **Return** on `dispatch.finished`: `ok` and `error` fly home (B's `fly`, then `release`), and the creature shows whatever state the real `agent.state` event gives it (`done` after `ok`). `cancelled` fades out over 150 ms, or cuts under Calm and reduced motion.
- **Off-screen targets:** the worker parks at the nearest viewport edge with a chip ("Ledger is working in Funnel"). Clicking the chip pans to the window.
- **Concurrency:** at most 3 flights at once. More queue at a 120 ms stagger.
- **Calm and reduced motion:** no flights. The perch appears and leaves as an instant cut (SPEC §3.4).
- **Reconnect:** past flights are never replayed. On load or resume, `GET /conductor/dispatches?state=running` places perches with no flight.

### 3.15 Creatures in place of the 2.1 avatars

Under SPEC CR44 the creature system is B's end to end: the `<AgentAvatar>` shim (B-48), deleting the 2.1 characters and `web/src/avatars/**` (B-54), the `fos_agent_creatures` table and migration 330 (B-52), the swatch picker (B-53) and the creature route (B §13). A's part:
- **A's surfaces draw creatures** through B's `<Creature>` and layer API: the roster, the Agents window, the conductor bar's creature, the Needs you rows, perches, and the Runs and Costs tabs.
- **A moves its own imports** in `web/src/modules/agents/**` from `web/src/avatars` to `web/src/creatures` before B-54 deletes the folder.
- **The agent read shapes** (`AgentSummary`, `Agent`) carry `creature` as B's creature route returns it (`{hue_family, seed, swatch | null, source}`), read through B's service.
- **The W05 avatar routes** answer `410 gone` (A-33). `fos_agent_avatars` stays read-only until 2.3 (Q-A10).

---

## 4. UI regions, kit items and requests

| Region | Kit items |
|---|---|
| Conductor bar contents | `ask`, `toggle-group` (mode), `model-selector`, `attachment`, `context`, `chip` (queue and window chips), `badge`, `tooltip`, `button` |
| Plan card | `task`, `item`, `button`, `badge` |
| Needs you rows | `confirmation`, `item`, `textarea`, `field`, `badge` |
| Agents page tabs | `tabs`, `data-table`, `stat`, `badge`, `dialog`, `select`, `field` |
| Window renderers | the thread view from M05 (`message-scroller`, `message`, `tool`, `confirmation`) |

### 4.1 Library requests (logged in `BLOCKERS.md` until they land)
- **L-A-1** `ask` gets a leading slot (for the creature) and a trailing toolbar slot. Until then, the bar puts them outside the `ask` frame in C's slot layout.
- **L-A-2** `context` takes thresholds as props (70 and 90). Until then, A passes a `tone` computed from the same numbers.
- **L-A-3** A `plan` block: ordered steps, each with a status, a remove action and one footer action. Until then, A composes it from `task` and `item`.
- **L-A-4** Moved to B's L-B-3 (SPEC CR44): the `avatar` frame taking a bitmap child is B's request now.

### 4.2 Requests to other workstreams
- **B** (B's names, §6.9 of B): on the creature layer, `mount`, `setState`, `setGaze`, `fly(agentId, fromRect, toRect, opts)`, `perch(agentId, windowId)` (B lines several perches up along the top edge), `release(agentId)`, and the test hook `__creatureLayer.stats() → {flights, perches}` (B-50). Plus `<Creature>`, the baked atlas, and `vectors.json` for the seed hash.
- **C:**
  - the conductor bar and tray slots
  - renderer slots for `agent_chat`, `conductor` and `agents`
  - the free-slot placement rule, callable from Go when dispatch opens a window (not yet named in C's spec; reported)
  - a window's on-screen rect for the flight director
- **M:** `canvassync.Commit` with the system actor, from **P1** (SPEC CR40, M-02 to M-06); a call to `PostGuestMessage` from `POST /fos-share/windows/{id}/messages`; the guest resolver registry (M §5.4); and the K7 projection rule (CP-A5).
- **T:** `HarnessBridge` (§3.8, built by T-54 under CR68) and the K10 preset list.

---

## 5. Data and migrations

Every new table has `workspace_id uuid not null` → workspaces on delete cascade, RLS forced through `fos_apply_tenancy`, a tenancy seed, and an index led by `workspace_id`.

**335 `335_fos_conductor.sql`**

| Change | Columns and constraints |
|---|---|
| `fos_messages` add | `mode text null` check `ask\|build\|do`, `model text null`, `effort text null` check `low\|medium\|high`, `author_guest_session_id uuid null`, `window_refs uuid[] not null default '{}'` (at most 4) |
| `fos_conductor_prefs` | `user_id text`, `mode` (default `ask`), `model text null`, `effort` (default `medium`); pk `(workspace_id, user_id)`; private to its user (owner-column policy as M05) |
| `fos_conductor_plans` | `id`, `thread_id` → `fos_threads` cascade, `run_id` → `fos_agent_runs`, `mode` check `build\|do`, `status` check `proposed\|running\|done\|cancelled\|expired`, `step_count int` check 1 to 8, `report_run_id uuid null`, `created_by text`, `created_at`, `expires_at` (Build: +24 h) |
| `fos_conductor_access` | `thread_id` → `fos_threads` cascade, `window_id uuid`, `level` check `none\|read\|drive`, `origins text[] not null default '{}'` (each an allowed origin), `granted_by text`, `granted_at`; pk `(thread_id, window_id)`; private through the thread |

**336 `336_fos_dispatch_runners.sql`**

| Change | Columns and constraints |
|---|---|
| `fos_dispatches` alter | status check widened to `proposed\|accepted\|running\|done\|failed\|cancelled\|refused`; add `plan_id uuid null` → `fos_conductor_plans`, `step int null`, `from_agent_id uuid null`, `to_agent_id uuid null`, `target_window_id uuid null`, `target_kind text null`, `target_params jsonb null` (≤ 8 KB), `runner text null`, `refuse_reason text null` (the §3.6 list), `outcome text null` check `ok\|error\|cancelled`, `receipt_id uuid null`; unique `(plan_id, step)` |
| `fos_agent_runs` alter | add `runner text not null default 'native'` check `native\|harness\|miosa`, `runner_ref text null`, `attempt int not null default 1`, `fallback_from text null` |
| `fos_agents` alter | add `runner text not null default 'native'` (same check), `harness_preset text null`, `fallback_runner text not null default 'native'` check `none\|native\|harness` |
| `fos_runner_attempts` | `id`, `run_id` → `fos_agent_runs` cascade, `runner`, `attempt int`, `started_at`, `finished_at null`, `outcome` check `ok\|error\|timeout\|unavailable\|rate_limited`, `error_code text null`, `latency_ms int null`; index `(workspace_id, runner, started_at desc)` |

**337: reserved, unused.** The creature table is B's migration 330 (SPEC CR44, B §12).

**338 `338_fos_agent_guest_turns.sql`**

| Change | Columns and constraints |
|---|---|
| `fos_agent_guest_turns` | `id`, `link_id uuid`, `guest_session_id uuid`, `thread_id`, `run_id null`, `reserved_cents int`, `settled_cents int null`, `created_at`; index `(workspace_id, link_id)`. No `fos_share` read policy: guests never read it |

**339** is reserved for A's fixes.

- **No new env variables.** MIOSA runs use M06's key. Harnesses follow `FOS_HARNESSES` (T, S).

---

## 6. Contract

### 6.1 `docs/founderos/openapi/conductor.yaml` (all under `/api/v1/fos`)

| Route | Body or query | Response | Role |
|---|---|---|---|
| `GET /conductor` | `?space=` | `{thread_id, prefs: {mode, model, effort}, model_state, context: {used, limit} \| null, cost: {chat_cents \| null, last_turn_cents \| null, partial: bool}, queue: [{message_id, preview}], circuit: {miosa: "closed"\|"open", open_until?}}` | member |
| `PUT /conductor/prefs` | `{mode?, model?, effort?}` | `prefs` | member (self) |
| `POST /conductor/messages` | `{space_id, content, mode, model?, effort?, attachments?: [storage_key], window_refs?: [window_id ≤ 4], screen_context?}` | 202 `{message, run_id \| null, queued: bool, position?}` | member. 400 `queue_full`, 400 `model_not_available`, 503 `not_configured` |
| `DELETE /conductor/queue/{message_id}` | | 200 | author. 409 `already_started` |
| `POST /conductor/plans/{id}/run` | `{remove_steps?: [int]}` | 202 `{plan}` | plan author. 409 `not_proposed` |
| `POST /conductor/plans/{id}/cancel` | | 200 `{plan}` | plan author or manager |
| `GET /conductor/dispatches` | `?space=&state=running\|recent` | `{items: [{dispatch_id, to_agent_id, window_id, runner, attempt, status, started_at}]}` | member |
| `GET /conductor/access` | `?space=` | `{items: [{window_id, level, origins}]}` | member (self) |
| `PUT /conductor/access/{window_id}` | `{space_id, level}` | the item. 403 `operator_only` for `terminal_local` outside operator mode | member who can edit the space |
| `GET /agents/needs-you` | | `{items: [{kind: approval\|plan\|harness_wait\|review, id, agent_id, summary, space_id?, window_id?, created_at, can_decide}]}` | member |
| `GET /agents/runners/health` | | `{native: {model_state}, harness: {available, reason?}, miosa: {ok_24h, ok_7d, ok_90d (each {ok, total, rate \| null}), circuit}}` | member |
| `GET /agents/costs` | `?window=7d\|30d` | `{items: [{agent_id, runner, cost_cents \| null, runs}]}` | member |

- **The creature route** is B's: `GET` and `PUT /api/v1/fos/agents/{id}/creature` in `instrument.yaml` (SPEC CR44). A has no creature route.
- **Creature on the agent read shapes** (in `agents.yaml`). `AgentSummary` and `Agent` gain `creature: {hue_family, seed, swatch | null, source}` (B's creature shape) and `runner`, and lose `avatar`. The W05 avatar routes answer `410 gone`. Every web caller in A's folders moves in the same commit.
- **Action classes:** `PUT /conductor/access` is `write`, and drive grants on `browser_*` still ask per site.

### 6.2 K7 on the workspace stream

- **`x-sse-events`** on `/api/v1/fos/events` (topic `agents`) lists every K7 event, mirroring `contracts/agents/events.json`. The gate fails on drift.
- **Every event A emits validates** against that schema in Go tests (`TestK7EventsValidate`).

---

## 7. Contract proposals (outcomes)

- **CP-A1 (K7, minor):** add `needs_setup` to AgentState. **Rejected, CR55.** K7 uses `disabled` with `state_reason` (`needs_setup`, `paused` or `archived`) instead, and A emits that (§3.10).
- **CP-A2 (K7, minor):** optional `plan_id`, `step` and `runner` on `dispatch.proposed`. **Accepted, merged in CONTRACTS v1.1 K7.** The wire enum is `native`, `harness` or `cloud`; A's `miosa` goes out as `cloud` (§3.7).
- **CP-A3 (K7, minor):** a new event `dispatch.updated` for cloud retries and fallback. **Accepted, merged in CONTRACTS v1.1 K7** as `{dispatch_id, attempt, runner, note}`; `fallback_from` and the summary ride in `note` (§3.9). The perch's hover line reads M05's thread stream, and the retry chip reads `GET /conductor/dispatches`.
- **CP-A4 (K7, minor):** optional `kind` (`tool`, `deliverable`, `acts_on_site`, `dispatch`), `dispatch_id` and `window_id` on `approval.requested`, so a tray row can open its window. **Accepted, merged in CONTRACTS v1.1 K7.**
- **CP-A5 (K5.6):** guests receive `dispatch.accepted` and `dispatch.finished` only when `window_id` is in their scope, with no task text, and never `dispatch.proposed`, `dispatch.refused` or `dispatch.updated`. **Accepted, merged in CONTRACTS v1.1 K7 (Rules).** The clause "`agent.state` reaches a guest only for agents shown in an in-scope window" isn't in the merged text; A builds to it and it's reported to the coordinator.
- **CP-A6 (K1, minor):** an optional read-only `origin: {dispatch_id, agent_id} | null` on Window, set by the server on system-actor `win.create`. **Accepted, merged in CONTRACTS v1.1 K1.**
- **CP-A7 (K5.5):** add `{spent_usd, cap_remaining_usd}` to the response of `POST /fos-share/windows/{id}/messages`. **Accepted, merged in CONTRACTS v1.1 K5.5.**

---

## 8. Items

| ID | Item | Phase | Test | Needs |
|---|---|---|---|---|
| A-01 | Basic conductor bar: composer, send, streamed reply, Stop, expand to the thread; one private conductor thread per user per space. Ask mode only until A-02 lands in P3 | P1 | `web/tests/e2e/conductor-bar.spec.ts › sends and streams in Ask`; `go test ./internal/founderos/agents -run 'TestConductorThreadPerUserPerSpace\|TestConductorThreadPrivate'` | C bar slot (C-66) |
| A-02 | Modes Ask, Build, Do: tool sets, per-message storage, default from prefs | P3 | `-run 'TestModeAskReadOnlyTools\|TestModeBuildNewWindowsOnly\|TestModeDoAllowsDrive\|TestModeStoredPerMessage'`; `conductor-bar.spec.ts › mode persists` | |
| A-03 | Model chip from the price table; effort sets 4, 8 or 16 steps; Not set up with no provider | P3 | `-run 'TestEffortMapsMaxSteps\|TestModelNotAvailable400'`; `conductor-bar.spec.ts › not set up without provider` | |
| A-04 | Attachments (M05 limits), drop and paste; dragging a window adds a one-message `read` reference, at most 4 | P3 | `-run 'TestConductorAttachmentLimits\|TestWindowRefsCap4\|TestWindowRefReadOneMessage'`; `conductor-bar.spec.ts › drag window onto bar` | C drag events |
| A-05 | Queue: Send reads Queue while running, at most 5, removable until started, in order; Stop keeps output | P3 | `-run 'TestQueueOrder\|TestQueueRemoveBeforeStart\|TestQueueRemoveAfterStart409\|TestQueueCap5\|TestStopKeepsOutput'`; `conductor-bar.spec.ts › queue and remove` | |
| A-06 | Context meter: last `tokens_in` against the model's context; amber at 70%, red at 90%; absent without data | P3 | vitest `web/src/modules/agents/conductor/context-meter.test.ts`; `-run TestConductorContextNullWhenUnknown` | L-A-2 |
| A-07 | Running cost: chat and last turn, dispatched runs included; "at least" when partial; absent with no rows; harness rows say own subscription | P3 | `-run 'TestConductorCostSumsDispatched\|TestConductorCostPartial\|TestConductorCostAbsent'`; vitest `conductor/cost.test.ts` | |
| A-08 | Voice is absent: no mic control is rendered | P3 | `conductor-bar.spec.ts › no voice control` | Q-A1 |
| A-09 | Acts on: levels, defaults, per-kind read with the 8,000-char cap, content wrapped as data, terminals need an explicit operator grant | P3 | `-run 'TestAccessDefaults\|TestReadCap8000\|TestWindowContentWrappedAsData\|TestTerminalReadNeedsOperatorGrant'`; `web/tests/e2e/acts-on.spec.ts › grant read from window menu` | C window menu slot |
| A-10 | Per-site approval for `browser_cloud` drive (CR66); allow for this chat; a new origin asks again; `browser_embed` drive is navigate only; `browser_local` is never read or driven | P3 | `-run 'TestBrowserDriveNeedsSiteApproval\|TestSiteAllowScopedToChat\|TestEmbedNavigateOnly\|TestBrowserLocalNeverActedOn'` |
| A-11 | Window ops: `win.create` as the system actor with C's placement; docked targets restored; window cap refuses; never delete, move or resize | P3 | `-run 'TestDispatchOpensWindowAsSystemActor\|TestDispatchRestoresDocked\|TestWindowCapRefused\|TestConductorOpsLimited'` | M's `canvassync.Commit` (M-02, P1; SPEC CR40); C's free-slot rule |
| A-12 | `conductor_plan`: 1 to 8 steps, plan card, Build waits for Run plan, Do runs at once, a removed step is refused, Build plans expire at 24 h | P3 | `-run 'TestPlanStepCap8\|TestBuildPlanWaitsForRun\|TestDoPlanRunsNow\|TestRemovedStepRefused\|TestPlanExpires24h'`; `web/tests/e2e/conductor-plan.spec.ts` | L-A-3 |
| A-13 | Dispatch state machine; one receipt per accepted dispatch; a refused one keeps its row and writes no receipt | P3 | `-run 'TestDispatchStateMachine\|TestOneReceiptPerAccepted\|TestRefusedWritesNoReceipt'`; M05's `TestDispatchAgentReceipt` still green | |
| A-14 | Checks in §3.6 order, each with its refusal reason | P3 | `-run TestRefusalReasons` (one case per reason) | |
| A-15 | At most 4 steps running per plan; the spend gate per step is unchanged; a step waiting on approval stays `proposed` | P3 | `-run 'TestPlanConcurrency4\|TestDispatchSpendGateUnchanged\|TestStepWaitsOnApproval'` | |
| A-16 | Report: one resume run on the Conductor after every step finishes or is refused, failures included | P3 | `-run 'TestReportAfterAllSteps\|TestReportIncludesFailures\|TestOneReportPerPlan'` | |
| A-17 | K7 emission: after commit, in order per dispatch, validated against the schema | P3 | `-run 'TestK7PublishedAfterCommit\|TestK7OrderPerDispatch\|TestK7EventsValidate'` | Coordinator's `contracts/agents/events.json` |
| A-18 | `agent.state`: the §3.10 mapping, changes only, coalesced over 250 ms, nothing while idle | P3 | `-run 'TestAgentStateMapping\|TestAgentStateCoalesce250ms\|TestNoEventsWhileIdle60s'` | |
| A-19 | A scripted Conductor run in fake mode: event order `proposed`, `accepted`, `finished` per step; a refused step yields no `accepted` and **no flight** | P3 | `-run 'TestConductorScriptedRunEventOrder\|TestScriptedRefusedNoAccepted'` (fakes `conductor_script.go`, fixture `testdata/conductor/plan-2-ok-1-refused.json`); `web/tests/e2e/conductor-dispatch.spec.ts › scripted run event order`, `› refused dispatch shows no flight` (`__creatureLayer.stats().flights` stays 0); conformance K7 | B-50's test hook |
| A-20 | Runner seam; `native` matches M05 exactly | P3 | `-run TestNativeRunnerMatchesTurn`; the whole M05 Go suite green | |
| A-21 | Harness runner through T's bridge: new and existing terminals, prompt transport, waiting is `needs_you`, exit codes, operator only, no cost | P3 | `-run 'TestHarnessRunnerLifecycle\|TestHarnessExistingNeedsWaiting\|TestHarnessOperatorOnly\|TestHarnessWaitingIsNeedsYou\|TestHarnessCostAbsent\|TestHarnessGuestRunRefused\|TestHarnessTaintedRunNeedsApproval'` (fake bridge); S's `TestGuestRunNeverLaunchesLocalHarness` and `TestTaintedDispatchToHarnessNeedsApproval` (S-H-11, S-H-12) green. A live bridge test runs against T-54's bridge (CR68) | T-54 |
| A-22 | MIOSA runner: 3 attempts at 2, 8 and 30 s; no retry on other 4xx; 30 s start timeout; fallback by `fallback_runner`; an error with the real message when there's none | P3 | `-run 'TestMiosaRetrySchedule\|TestMiosaNoRetryOn4xx\|TestMiosaStartTimeout\|TestMiosaFallbackNative\|TestMiosaNoFallbackErrors\|TestMiosaRetryEmitsDispatchUpdated\|TestK7RunnerMiosaIsCloud'`; live with `MIOSA_API_KEY` and `FOS_LIVE_SPEND_OK=1` | |
| A-23 | Circuit breaker (3 of 5 in 10 min opens for 5 min, one trial after) and uptime telemetry (absent under 10 attempts) | P3 | `-run 'TestCircuitOpens3of5\|TestCircuitTrialAfter5m\|TestRunnerHealthRates\|TestRunnerHealthNullUnder10'` | |
| A-24 | The Agents window: Conductor hero, bench by department in real states, running strip, no composer, Talk opens an `agent_chat` window | P3 | `web/tests/e2e/agents-window.spec.ts › bench states follow K7`, `› click worker opens chat window`, `› no composer` | B layer, C slots |
| A-25 | `agent_chat` and `conductor` window renderers on M05's thread view, replacing C's P1 `ThreadView` mount (SPEC CR54); skill chats from `props.skill_id` (§3.11) | P3 | `web/tests/e2e/agent-chat-window.spec.ts › streams in window`, `› conductor window mirrors bar thread`, `› skill_id opens a skill-scoped thread` | C slots |
| A-26 | Agents page: Runs (runner chips, attempts, uptime line), Approvals, Costs; Hire agent with Runner and Fallback | P3 | `web/tests/e2e/agents-page.spec.ts › runs tab shows runner`, `› costs split by runner`, `› hire harness agent operator only`; `-run TestAgentRunnerFields` | |
| A-27 | The split holds: no composer on `/agents` or in the Agents window; Talk opens a chat window on Work and `/chat` elsewhere | P3 | `agents-chats-split.spec.ts › no composer in agents window`, `› talk opens chat window on Work`, `› talk opens /chat off Work` | |
| A-28 | Needs you rows: approvals with inline decide, plans, harness waits, the review count; read-only below the role; live updates | P3 | `web/tests/e2e/needs-you.spec.ts › approve inline`, `› reject needs reason`, `› member sees waiting for manager`, `› updates on approval.resolved`; `-run 'TestNeedsYouUnion\|TestNeedsYouCanDecide'` | C tray frame |
| A-29 | Flight director: only on `dispatch.accepted` within 5 s, Space view, same space; perch and line-up; home on `ok` and `error`; at most 3 at once with a 120 ms stagger; off-screen chip; reload perches with no flight | P3 | vitest `web/src/modules/agents/flights/director.test.ts`; `web/tests/e2e/flights.spec.ts › flies on accepted`, `› stale accepted no flight`, `› reload perches without flight`, `› offscreen chip pans` | B layer |
| A-30 | Calm and reduced motion: no flights; perches appear and leave as cuts | P3 | `flights.spec.ts › reduced motion no flight`, `› calm no flight` | B Calm state |
| A-31 | Flights keep the canvas budget: 3 flights during C's scenario A; the W03 flicker harness passes with perches | P3 | `web/tests/e2e/flights-perf.spec.ts` (perf project); W03 harness on Work with 3 perches | C scenario A |
| A-32 | A's surfaces draw B's creatures (§3.15): the roster, the Agents window, the conductor bar, the Needs you rows, perches, the Runs and Costs tabs; A's imports moved off `web/src/avatars`. The shim and the deletions are B-48 and B-54 (SPEC CR44) | P3 | `web/tests/e2e/agents-creatures.spec.ts` (every `[data-agent-id]` on those surfaces holds a B creature, never initials or a 2.1 character) | B-48 |
| A-33 | **Moved to B-52 and B-53 (SPEC CR44).** A keeps the W05 avatar routes answering `410 gone` | P3 | `go test ./internal/founderos/agents -run TestAvatarRoutesGone` | B-52 |
| A-34 | Guest prompting: needs `allow_prompting` and a cap above 0; the cap enforced; read tools only; gated calls rejected with no approval; never the Conductor; 1 at a time and 20 an hour | P4 | `-run 'TestGuestPromptNeedsAllowPrompting\|TestGuestCapZeroMeansOff\|TestGuestSpendCapEnforced\|TestGuestRunReadOnly\|TestGuestGatedCallNoApproval\|TestGuestCannotPromptConductor\|TestGuestTurnRate'`; `web/tests/e2e/guest-prompt.spec.ts`, run in M's `mp` Playwright project (M-44) | M route |
| A-35 | Guests never receive `approval.*`; dispatch events only for in-scope windows | P4 | `-run TestGuestNeverGetsApprovalEvents` with M's projection; conformance K7 [sec] | M projection, CP-A5 |
| A-36 | **Moved to B-53 (SPEC CR44).** The swatch picker is B's | P3 | B's `web/tests/e2e/creature-picker.spec.ts` | B-53 |
| A-37 | Migrations 335, 336 and 338 with RLS forced, tenancy seeds and private-row policies (337 is unused) | P3 (338 in P4) | `-run 'TestA22Migrations\|TestConductorPrefsPrivate\|TestConductorAccessPrivate'`; the tenancy suite covers every new table | |
| A-38 | `conductor.yaml`, the `creature` and `runner` fields in `agents.yaml`, `x-sse-events` for K7, role matrix | P3 | `node scripts/fos/api-bundle.mjs --check`; `npm run api:gen` with no diff; `-run 'TestConductorShapes\|TestConductorRoleMatrix'` | |
| A-39 | Honesty: Not set up with no model provider; Cloud runner Not configured without MIOSA; This Mac absent outside operator mode; no state, cost or flight without a real source | P3 | `web/tests/e2e/conductor-honesty.spec.ts`; `web/tests/e2e/conductor-honesty.ts` adds `CONDUCTOR_HONESTY_CASES` to the existing honesty runner `web/tests/e2e/honesty.spec.ts`, one case per new Not configured badge, each with its Set up link | |
| A-40 | `Cmd J` focuses the conductor bar on Work and opens the dock elsewhere | P3 | `dock.spec.ts › Cmd J on Work focuses conductor`, `› Cmd J elsewhere opens dock` | C |
| A-41 | Guest resolvers for `agent_chat`, `conductor` and `agents` (§3.12), registered in M's registry | P4 | `go test ./internal/founderos/agents -run 'TestGuestResolverChatPage\|TestGuestResolverRosterStates\|TestGuestResolverNoTaskText'`; S's projection property test (S-SH-05) | M-30 |

---

## 9. Risks

1. **The system-actor op path before M's hub.** Settled by SPEC CR40: dispatch calls M's `canvassync.Commit`, which lands in P1, so A-11 doesn't wait on M's hub (P4).
2. **Harness waits are guesses.** "Waiting for input" comes from T's detector. A wrong guess shows a false `needs_you`. A shows it only when T reports it, and labels it "may be waiting".
3. **MIOSA uptime.** At 90.8%, about 1 cloud step in 11 could fail once. Retries, the circuit and the fallback keep a plan moving, and the receipt says where it ran.
4. **Flight noise.** Many dispatches at once could make Work busy. The 3-flight cap, the 5 s staleness rule, Space view only, and Calm keep it readable.
5. **Prompt injection through windows.** Reading a browser or table window hands outside text to the model. It's wrapped as data, capped at 8,000 chars, and drive actions stay behind the gate and per-site approval.
6. **Settled by CR68:** T-54 builds the bridge over a loopback socket from Electron main.
7. **Settled by CR62:** M reserves on the link; A only logs turns.

---

## 10. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| Q-A1 | Voice input in the conductor bar? 2.1 has no voice path, and M05 §10 rules it out | **Off.** No mic button is rendered. A voice item can come in 2.3 |
| Q-A2 | Is the conductor thread private per user per space, or the shared team thread? | **Private per user per space.** Sharing the `conductor` window shows it to a guest as a view |
| Q-A3 | May a guest's prompt create an approval for the owner? | **No.** Guest turns get read tools only, and a gated call is refused in the run |
| Q-A4 | Does Build need Run plan while Do runs at once? | **Yes,** as §3.2 says |
| Q-A5 | Should A ever answer a harness's own permission prompt? | **Never.** It shows `needs_you` and an Open button |
| Q-A6 | Fall back from cloud to a local harness automatically? | **Only when the agent's Fallback names This Mac.** The default fallback is the FounderOS native worker |
| Q-A7 | An "Ask before" setting like MIOSA's (every step, changes only, deletions only)? | **No.** M05's gate by class decides, unchanged |
| Q-A8 | "Hire agent" or 2.1's "Add agent"? | **Hire agent,** per the brief's wording |
| Q-A9 | Plan limits | **8 steps a plan, 4 running at once, 5 queued messages** |
| Q-A10 | When is `fos_agent_avatars` dropped? | **In 2.3.** It's read-only in 2.2 |
| Q-A11 | Where does a worker fly home to when no Agents window is open? | **The conductor bar's creature** |
