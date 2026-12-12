package contentlab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

var runKinds = map[string]bool{"sync": true, "snapshots": true, "x": true, "verify": true, "radar_x": true, "radar_tiktok": true, "radar_producthunt": true, "transcribe": true}

func validRun(b RunBody) error {
	if !runKinds[b.Kind] {
		return platform.BadRequest("invalid_kind", "kind is sync, snapshots, x, verify, radar_x, radar_tiktok, radar_producthunt or transcribe.")
	}
	if b.Line == "" {
		b.Line = LineForKind[b.Kind]
	}
	if LineForKind[b.Kind] != b.Line {
		return platform.BadRequest("invalid_line", fmt.Sprintf("A %s run spends on the %s line.", b.Kind, LineForKind[b.Kind]))
	}
	return nil
}

// Plan is POST /lab/runs/plan: the fork's estimate plus the line's month use. No side effects.
func (s *Service) Plan(ctx context.Context, b RunBody) (Plan, error) {
	if b.Line == "" {
		b.Line = LineForKind[b.Kind]
	}
	if err := validRun(b); err != nil {
		return Plan{}, err
	}
	var line Line
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureLines(ctx, tx, s.getenv); err != nil {
			return err
		}
		var err error
		line, err = getLine(ctx, tx, b.Line, s.now())
		return err
	}); err != nil {
		return Plan{}, err
	}
	if !line.Enabled {
		return Plan{}, platform.Conflict("line_off", fmt.Sprintf("The %s line is off. An admin can switch it on in Setup, Spend.", b.Line))
	}
	var p Plan
	body := map[string]any{"line": b.Line, "kind": b.Kind, "scope": b.Scope, "line_used_cents": line.UsedCents + line.ReservedCts, "line_cap_cents": line.CapCents}
	if err := s.json(ctx, http.MethodPost, "/internal/v1/runs/plan", nil, body, &p); err != nil {
		return Plan{}, err
	}
	p.LineUsed, p.LineCap, p.RunMaxUSD = line.UsedCents+line.ReservedCts, line.CapCents, s.runMax
	p.Statement = costSentence(p.Items, p.EstUSD, b.Kind)
	p.MonthUseText = line.Text
	return p, nil
}

// StartRun is the §6.6 gate for a costed run, manual or scheduled:
// plan, line check (thin, cap), Reserve(high) with the confirm, the
// live-spend guard, then POST /internal/v1/runs with max_usd and the
// workspace's own Apify key for this run only.
func (s *Service) StartRun(ctx context.Context, b RunBody, idem string, scheduled bool) (Run, error) {
	if b.Line == "" {
		b.Line = LineForKind[b.Kind]
	}
	if err := validRun(b); err != nil {
		return Run{}, err
	}
	if idem != "" {
		var prior Run
		var found bool
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			prior, found, err = runByIdem(ctx, tx, idem)
			return err
		}); err != nil {
			return Run{}, err
		}
		if found {
			return prior, nil
		}
	}
	sc, _ := platform.ScopeFrom(ctx)
	byKind := map[platform.ActorKind]string{platform.ActorUser: "user", platform.ActorAgent: "agent"}[sc.Actor]
	if byKind == "" {
		byKind = "system"
	}
	_, byID := sc.ActorRef()
	refuse := func(reason string, err error) (Run, error) {
		if !scheduled {
			return Run{}, err
		}
		// A refused scheduled run is recorded and announced; it never asks for a confirm.
		var r Run
		txErr := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var e error
			r, e = insertRun(ctx, tx, newRun{Line: b.Line, Kind: b.Kind, State: "refused", Scope: b.Scope, Scheduled: true, Refused: &reason, ByKind: byKind, ByID: byID})
			if e != nil {
				return e
			}
			return s.emit(ctx, tx, "run.refused", "run", r.ID.String(), "A scheduled "+b.Kind+" run was skipped: "+reason, map[string]any{"line": b.Line, "reason": reason})
		})
		if txErr != nil {
			return Run{}, txErr
		}
		return r, nil
	}
	plan, err := s.Plan(ctx, b)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "line_off" {
			return refuse(pe.Message, err)
		}
		return Run{}, err
	}
	point := centsCeil(plan.EstUSD.Point)
	high := centsCeil(plan.EstUSD.High)
	if plan.LineUsed+point > plan.LineCap {
		msg := fmt.Sprintf("The %s line has %s left of %s this month.", b.Line, platform.Money(float64(max(0, plan.LineCap-plan.LineUsed))), platform.Money(float64(plan.LineCap)))
		err := platform.Conflict("line_capped", msg).WithDetail(map[string]any{"line": b.Line, "used_cents": plan.LineUsed, "cap_cents": plan.LineCap})
		s.emitNow(ctx, "spend.line_capped", "line", b.Line, msg, map[string]any{"line": b.Line, "used_cents": plan.LineUsed, "cap_cents": plan.LineCap})
		return refuse(msg, err)
	}
	if plan.Thinned {
		s.emitNow(ctx, "spend.line_thinned", "line", b.Line, fmt.Sprintf("The %s line is thinned to stay under its cap.", b.Line), map[string]any{"line": b.Line, "used_cents": plan.LineUsed, "cap_cents": plan.LineCap})
	}
	estimate := float64(high)
	live := !cintel.IsFake(ctx, s.client())
	resv, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{
		Scope:         platform.SpendScope{Kind: kindOf(b.Line), Module: Module, UserID: sc.UserID},
		EstimateCents: &estimate,
		Statement:     plan.Statement,
		// A person's money action confirms once in the UI (M11 rule 6); a
		// scheduled run never asks (it is refused at a cap instead).
		RequireConfirm: !scheduled && sc.Actor == platform.ActorUser,
		Confirmed:      b.Confirm || scheduled,
		Live:           live,
	})
	if err != nil {
		var pe *platform.Error
		if scheduled && errors.As(err, &pe) {
			return refuse(pe.Message, err)
		}
		return Run{}, err
	}
	maxUSD := math.Min(plan.EstUSD.High, s.runMax)
	if maxUSD <= 0 {
		maxUSD = s.runMax
	}
	var run Run
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var e error
		var ik *string
		if idem != "" {
			ik = &idem
		}
		run, e = insertRun(ctx, tx, newRun{Line: b.Line, Kind: b.Kind, State: "queued", Scope: b.Scope, Scheduled: scheduled, Reservation: &resv.ID, EstimateCents: high, ByKind: byKind, ByID: byID, Idem: ik})
		return e
	})
	if err != nil {
		_ = s.d.Spend.Release(ctx, resv)
		return Run{}, err
	}
	body := map[string]any{"fos_run_id": run.ID.String(), "line": b.Line, "kind": b.Kind, "scope": b.Scope, "reservation_id": resv.ID.String(), "max_usd": math.Round(maxUSD*100) / 100}
	key := s.workspaceApifyKey(ctx)
	if key != "" {
		body["credentials"] = map[string]any{"apify_token": key}
	}
	res, err := s.call(ctx, http.MethodPost, "/internal/v1/runs", nil, body, key)
	if err == nil && res.Status >= 400 {
		err = forkErr(res.Status, res.Body)
	}
	if err != nil {
		_ = s.d.Spend.Release(ctx, resv)
		msg := err.Error()
		_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, e := tx.Exec(ctx, `UPDATE fos_lab_runs SET state = 'failed', error = $2, finished_at = now() WHERE id = $1`, run.ID, trunc(msg, 500))
			return e
		})
		return Run{}, err
	}
	var started struct {
		RunID string `json:"run_id"`
	}
	_ = json.Unmarshal(res.Body, &started)
	cid, _ := uuid.Parse(started.RunID)
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, e := tx.Exec(ctx, `UPDATE fos_lab_runs SET cintel_run_id = $2 WHERE id = $1`, run.ID, cid); e != nil {
			return e
		}
		run.CintelRunID = &cid
		return s.emit(ctx, tx, "run.queued", "run", run.ID.String(), fmt.Sprintf("A %s run is queued (%s).", b.Kind, plan.Statement), map[string]any{"run_id": run.ID, "line": b.Line, "kind": b.Kind, "estimate_cents": high})
	})
	return run, err
}

func kindOf(line string) platform.UsageKind {
	for _, l := range LineDefaults {
		if l.Line == line {
			switch l.Kind {
			case "stt":
				return platform.UsageSTT
			case "llm":
				return platform.UsageLLM
			}
		}
	}
	return platform.UsageApify
}

func trunc(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func forkErr(status int, body []byte) error {
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &e) == nil && e.Error.Code != "" {
		return &platform.Error{Status: status, Code: e.Error.Code, Message: e.Error.Message}
	}
	return &platform.Error{Status: status, Code: "content_lab_error", Message: "The Content Lab service refused the request."}
}

type forkProgress struct {
	State     string          `json:"state"`
	Rows      json.RawMessage `json:"rows"`
	ActualUSD *float64        `json:"actual_usd"`
	Error     *string         `json:"error"`
}

// Progress is GET /lab/runs/:id. It reads the fork's progress, moves the
// local state, and on a finish pulls usage and settles the hold (§6.6 step 6).
func (s *Service) Progress(ctx context.Context, id uuid.UUID) (RunProgress, error) {
	var run Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = getRun(ctx, tx, id)
		return err
	}); err != nil {
		return RunProgress{}, err
	}
	out := RunProgress{RunID: run.ID, Line: run.Line, Kind: run.Kind, State: run.State, Rows: json.RawMessage(`[]`), EstimateCents: run.EstimateCents, SettledCents: run.SettledCents, CostUnknown: run.CostUnknown, Error: run.Error, StartedAt: run.StartedAt, FinishedAt: run.FinishedAt}
	var prog map[string]json.RawMessage
	if json.Unmarshal(run.Progress, &prog) == nil && prog["rows"] != nil {
		out.Rows = prog["rows"]
	}
	if run.CintelRunID == nil || (run.State != "queued" && run.State != "running") {
		return out, nil
	}
	var fp forkProgress
	if err := s.json(ctx, http.MethodGet, "/internal/v1/runs/"+run.CintelRunID.String(), nil, nil, &fp); err != nil {
		return out, err
	}
	out.Rows = fp.Rows
	if fp.ActualUSD != nil {
		c := int(math.Round(*fp.ActualUSD * 100))
		out.CostSoFarCents = &c
	}
	if fp.State == run.State {
		return out, nil
	}
	prev := run.State
	progJSON, _ := json.Marshal(map[string]any{"rows": fp.Rows})
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_lab_runs SET state = $2, progress = $3, error = coalesce($4, error) WHERE id = $1`, run.ID, fp.State, progJSON, fp.Error); err != nil {
			return err
		}
		if fp.State == "running" && prev == "queued" {
			return s.emit(ctx, tx, "run.started", "run", run.ID.String(), "A "+run.Kind+" run started.", map[string]any{"run_id": run.ID, "line": run.Line, "kind": run.Kind, "estimate_cents": run.EstimateCents})
		}
		return s.emit(ctx, tx, "run.progress", "run", run.ID.String(), "A "+run.Kind+" run moved on.", map[string]any{"run_id": run.ID, "rows": fp.Rows, "cost_so_far_cents": out.CostSoFarCents})
	}); err != nil {
		return out, err
	}
	out.State = fp.State
	switch fp.State {
	case "done", "failed", "stopped":
		if err := s.finish(ctx, run, fp); err != nil {
			return out, err
		}
		return s.Progress(ctx, id)
	}
	return out, nil
}

// finish pulls usage, then settles at the outbox actual, or settles at the
// estimate with cost_unknown when the actual is unknown, or releases a run
// that charged nothing.
func (s *Service) finish(ctx context.Context, run Run, fp forkProgress) error {
	if _, err := s.SyncUsage(ctx); err != nil {
		s.d.Log.Warn("contentlab: usage pull on finish", "run", run.ID, "err", err)
	}
	var known float64
	var rows, nulls int
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT coalesce(sum(cost_cents), 0)::float8, count(*)::int, count(*) FILTER (WHERE cost_cents IS NULL)::int FROM fos_usage_events WHERE module = $1 AND job_id = $2`, Module, run.ID.String()).Scan(&known, &rows, &nulls)
	}); err != nil {
		return err
	}
	_ = rows
	unknown := nulls > 0
	var settled *int
	var resv *platform.Reservation
	if run.ReservationID != nil {
		resv = &platform.Reservation{ID: *run.ReservationID}
	}
	var serr error
	switch {
	case unknown:
		serr = s.d.Spend.Settle(ctx, resv, nil, nil)
		v := run.EstimateCents
		settled = &v
	case known <= 0:
		serr = s.d.Spend.Release(ctx, resv)
		z := 0
		settled = &z
	default:
		serr = s.d.Spend.Settle(ctx, resv, &known, nil)
		v := int(math.Round(known))
		settled = &v
	}
	if serr != nil && !errors.Is(serr, platform.ErrReservationClosed) {
		return serr
	}
	typ := "run.finished"
	if fp.State == "failed" {
		typ = "run.failed"
	} else if fp.State == "stopped" {
		typ = "run.stopped"
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_lab_runs SET settled_cents = $2, cost_unknown = $3, finished_at = coalesce(finished_at, now()) WHERE id = $1`, run.ID, settled, unknown); err != nil {
			return err
		}
		data := map[string]any{"run_id": run.ID, "settled_cents": settled, "cost_unknown": unknown}
		if fp.Error != nil {
			data["error"] = *fp.Error
		}
		return s.emit(ctx, tx, typ, "run", run.ID.String(), fmt.Sprintf("A %s run is %s.", run.Kind, fp.State), data)
	})
}

// Stop is POST /lab/runs/:id/stop.
func (s *Service) Stop(ctx context.Context, id uuid.UUID) (string, error) {
	var run Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = getRun(ctx, tx, id)
		return err
	}); err != nil {
		return "", err
	}
	if run.State != "queued" && run.State != "running" {
		return "", platform.Conflict("not_running", "This run is not running.")
	}
	if run.CintelRunID != nil {
		var out struct {
			State string `json:"state"`
		}
		if err := s.json(ctx, http.MethodPost, "/internal/v1/runs/"+run.CintelRunID.String()+"/stop", nil, nil, &out); err != nil {
			return "", err
		}
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_lab_runs SET state = 'stopped' WHERE id = $1`, id)
		return err
	}); err != nil {
		return "", err
	}
	return "stopped", s.finish(ctx, run, forkProgress{State: "stopped"})
}

// Runs is GET /lab/runs.
func (s *Service) Runs(ctx context.Context, state string, limit int) ([]Run, error) {
	var out []Run
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listRuns(ctx, tx, state, limit)
		return err
	})
	return out, err
}

// ---- the usage pull (§6.8, B06) ----

type usageRow struct {
	ID          int64    `json:"id"`
	RunID       *string  `json:"run_id"`
	Kind        string   `json:"kind"`
	Provider    string   `json:"provider"`
	Model       *string  `json:"model"`
	Quantity    float64  `json:"quantity"`
	Unit        string   `json:"unit"`
	CostUSD     *float64 `json:"cost_usd"`
	TokensIn    *int64   `json:"tokens_in"`
	TokensOut   *int64   `json:"tokens_out"`
	ProviderRef *string  `json:"provider_ref"`
}

// SyncUsage pulls outbox rows after the cursor into fos_usage_events through
// M11's Record (one Go transaction), advances the cursor, then acks. A row
// already recorded (a crash before the ack) is skipped on the unique
// (workspace, provider, provider_ref): exactly once.
func (s *Service) SyncUsage(ctx context.Context) (int, error) {
	if err := s.configured(ctx); err != nil {
		return 0, nil
	}
	var cursor int64
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		cursor, err = usageCursor(ctx, tx)
		return err
	}); err != nil {
		return 0, err
	}
	var page struct {
		Items  []usageRow `json:"items"`
		LastID int64      `json:"last_id"`
	}
	q := url.Values{"after": {strconv.FormatInt(cursor, 10)}, "limit": {"500"}}
	if err := s.json(ctx, http.MethodGet, "/internal/v1/usage", q, nil, &page); err != nil {
		return 0, err
	}
	if len(page.Items) == 0 {
		return 0, nil
	}
	recorded := 0
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, r := range page.Items {
			e := platform.UsageEvent{Kind: platform.UsageKind(r.Kind), Quantity: r.Quantity, Unit: r.Unit, Module: Module, Provider: r.Provider, ProviderRef: fmt.Sprintf("cintel:%d", r.ID), TokensIn: r.TokensIn, TokensOut: r.TokensOut}
			if r.Model != nil {
				e.Model = *r.Model
			}
			if r.CostUSD != nil {
				c := *r.CostUSD * 100
				e.CostCents = &c
			}
			if r.RunID != nil {
				if cid, err := uuid.Parse(*r.RunID); err == nil {
					if fid, ok, err := runByCintel(ctx, tx, cid); err == nil && ok {
						e.JobID = fid.String()
					}
				}
			}
			if !e.Kind.Valid() {
				e.Kind = platform.UsageOther
			}
			// A savepoint per row: a duplicate never aborts the batch.
			if _, err := tx.Exec(ctx, "SAVEPOINT lab_usage"); err != nil {
				return err
			}
			if _, err := usage.From(s.d).Record(ctx, e); err != nil {
				if _, rerr := tx.Exec(ctx, "ROLLBACK TO SAVEPOINT lab_usage"); rerr != nil {
					return rerr
				}
				if errors.Is(err, usage.ErrDuplicate) {
					continue
				}
				return err
			}
			if _, err := tx.Exec(ctx, "RELEASE SAVEPOINT lab_usage"); err != nil {
				return err
			}
			recorded++
		}
		_, err := tx.Exec(ctx, `UPDATE fos_lab_sync SET usage_cursor = greatest(usage_cursor, $1), last_pull_at = now()`, page.LastID)
		return err
	})
	if err != nil {
		return recorded, err
	}
	res, err := s.call(ctx, http.MethodPost, "/internal/v1/usage/ack", nil, map[string]any{"through_id": page.LastID})
	if err == nil && res.Status >= 400 {
		err = forkErr(res.Status, res.Body)
	}
	return recorded, err
}
