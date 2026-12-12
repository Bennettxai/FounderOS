package contentlab

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The generation bridge (§6.7, D11): the fork grounds and writes the
// prompts, Go runs them through the one llm layer under a spend
// reservation (usage rows with module contentlab and the run's job id), and
// the fork validates, grounds, dedupes, ranks and stores the results.

type llmCall struct {
	Round      int            `json:"round"`
	System     string         `json:"system"`
	User       string         `json:"user"`
	JSONSchema map[string]any `json:"json_schema"`
	Pair       []int          `json:"pair,omitempty"`
}

// perCallCents is the reserve per model call: the llm layer meters the real
// cost; this only holds room under the llm.generation line.
const perCallCents = 2

// bridge reserves for n calls on llm.generation, runs each call, and
// returns the replies. A 422 from prepare never gets here (no model call).
func (s *Service) bridge(ctx context.Context, kind string, calls []llmCall, confirm bool) (Run, []map[string]any, string, error) {
	sc, _ := platform.ScopeFrom(ctx)
	line := "llm.generation"
	var l Line
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := ensureLines(ctx, tx, s.getenv); err != nil {
			return err
		}
		var err error
		l, err = getLine(ctx, tx, line, s.now())
		return err
	}); err != nil {
		return Run{}, nil, "", err
	}
	est := len(calls) * perCallCents
	if !l.Enabled {
		return Run{}, nil, "", platform.Conflict("line_off", "The llm.generation line is off. An admin can switch it on in Setup, Spend.")
	}
	if l.UsedCents+l.ReservedCts+est > l.CapCents {
		return Run{}, nil, "", platform.Conflict("line_capped", fmt.Sprintf("The llm.generation line has %s left of %s this month.", platform.Money(float64(max(0, l.CapCents-l.UsedCents-l.ReservedCts))), platform.Money(float64(l.CapCents))))
	}
	byKind := map[platform.ActorKind]string{platform.ActorUser: "user", platform.ActorAgent: "agent"}[sc.Actor]
	if byKind == "" {
		byKind = "system"
	}
	_, byID := sc.ActorRef()
	var run Run
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		run, err = insertRun(ctx, tx, newRun{Line: line, Kind: kind, State: "running", EstimateCents: est, ByKind: byKind, ByID: byID})
		if err != nil {
			return err
		}
		return s.emit(ctx, tx, "run.queued", "run", run.ID.String(), fmt.Sprintf("A %s batch is running (%d model calls).", kind, len(calls)), map[string]any{"run_id": run.ID, "line": line, "kind": kind, "estimate_cents": est})
	}); err != nil {
		return Run{}, nil, "", err
	}
	svc := llm.From(s.d)
	if svc == nil {
		return run, nil, "", platform.NotConfigured("The model provider", "/connections#llm")
	}
	var results []map[string]any
	model := ""
	for _, c := range calls {
		res, err := svc.Run(ctx, llm.Request{
			Role:     llm.RoleAgent,
			System:   c.System + "\nReply with JSON only, matching this schema: " + compactSchema(c.JSONSchema),
			Messages: []llm.Message{llm.UserText(c.User)},
			MaxSteps: 1,
			Source:   llm.Source{Module: Module, JobID: run.ID.String()},
			// A person confirmed the batch once; scheduled and agent calls follow the gate.
			Confirmed: confirm,
		})
		if err != nil {
			s.failRun(ctx, run, err)
			return run, nil, "", err
		}
		model = res.Model
		text := ""
		if n := len(res.Messages); n > 0 {
			text = res.Messages[n-1].Text()
		}
		var parsed any = text
		var js any
		if json.Unmarshal([]byte(stripFence(text)), &js) == nil {
			parsed = js
		}
		results = append(results, map[string]any{"round": c.Round, "json": parsed})
	}
	return run, results, model, nil
}

func compactSchema(m map[string]any) string {
	b, _ := json.Marshal(m)
	if len(b) > 6000 {
		b = b[:6000]
	}
	return string(b)
}

func stripFence(s string) string {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(s, "```json")
	s = strings.TrimPrefix(s, "```")
	return strings.TrimSpace(strings.TrimSuffix(s, "```"))
}

func (s *Service) failRun(ctx context.Context, run Run, err error) {
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, e := tx.Exec(ctx, `UPDATE fos_lab_runs SET state = 'failed', error = $2, finished_at = now() WHERE id = $1`, run.ID, trunc(err.Error(), 500))
		if e != nil {
			return e
		}
		return s.emit(ctx, tx, "run.failed", "run", run.ID.String(), "A "+run.Kind+" batch failed.", map[string]any{"run_id": run.ID, "settled_cents": nil, "cost_unknown": false, "error": trunc(err.Error(), 300)})
	})
}

// closeBatch settles the batch run at what the llm layer metered.
func (s *Service) closeBatch(ctx context.Context, run Run) {
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var cents float64
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(cost_cents), 0)::float8 FROM fos_usage_events WHERE module = $1 AND job_id = $2`, Module, run.ID.String()).Scan(&cents); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_lab_runs SET state = 'done', settled_cents = $2, finished_at = now() WHERE id = $1`, run.ID, int(cents+0.5)); err != nil {
			return err
		}
		return s.emit(ctx, tx, "run.finished", "run", run.ID.String(), "A "+run.Kind+" batch finished.", map[string]any{"run_id": run.ID, "settled_cents": int(cents + 0.5), "cost_unknown": false})
	})
}

// Ideas is POST /lab/ideas: generate and from_event go through the bridge;
// create is a write the fork answers (the grounding rule's 422 inline).
func (s *Service) Ideas(ctx context.Context, b IdeaBody) (any, int, error) {
	switch b.Action {
	case "create":
		body := map[string]any{"action": "create", "title": deref(b.Title), "angle": deref(b.Angle), "event_id": b.EventID, "notes": b.Notes}
		var out IdeaCreated
		if err := s.json(ctx, http.MethodPost, "/internal/v1/ideas", nil, body, &out); err != nil {
			return nil, 0, err
		}
		s.emitNow(ctx, "ideas.created", "idea", out.IdeaID, "A new idea was added: "+trunc(deref(b.Title), 200), map[string]any{"batch_id": nil, "kept": 1})
		return out, http.StatusCreated, nil
	case "generate", "from_event":
	default:
		return nil, 0, platform.BadRequest("invalid_action", "action is generate, from_event or create.")
	}
	var prep struct {
		BatchID  *string   `json:"batch_id"`
		Calls    []llmCall `json:"calls"`
		Existing *string   `json:"existing"`
	}
	body := map[string]any{"action": b.Action, "event_id": b.EventID, "angle": b.Angle}
	if err := s.json(ctx, http.MethodPost, "/internal/v1/ideas/prepare", nil, body, &prep); err != nil {
		return nil, 0, err // a 422 grounding refusal stops here: no model call
	}
	if prep.Existing != nil {
		return IdeaCreated{IdeaID: *prep.Existing, Existing: true}, http.StatusOK, nil
	}
	run, results, model, err := s.bridge(ctx, "ideas", prep.Calls, b.Confirm)
	if err != nil {
		return nil, 0, err
	}
	var committed struct {
		Kept       []string        `json:"kept"`
		Dropped    json.RawMessage `json:"dropped"`
		SpreadPct  *float64        `json:"spread_pct"`
		Candidates int             `json:"candidates"`
	}
	if err := s.json(ctx, http.MethodPost, "/internal/v1/ideas/commit", nil, map[string]any{"batch_id": deref(prep.BatchID), "model": model, "results": results}, &committed); err != nil {
		s.failRun(ctx, run, err)
		return nil, 0, err
	}
	s.closeBatch(ctx, run)
	s.emitNow(ctx, "ideas.created", "batch", deref(prep.BatchID), fmt.Sprintf("Generate kept %d ideas of %d.", len(committed.Kept), committed.Candidates), map[string]any{"batch_id": prep.BatchID, "kept": len(committed.Kept)})
	if b.Action == "from_event" && len(committed.Kept) == 1 {
		return IdeaCreated{IdeaID: committed.Kept[0]}, http.StatusCreated, nil
	}
	return GenerateResult{RunID: run.ID, Kept: committed.Kept, Dropped: committed.Dropped, SpreadPct: committed.SpreadPct, Candidates: committed.Candidates}, http.StatusAccepted, nil
}

// WriteScript is POST /lab/scripts: prepare, one call, commit, one regeneration when a block rule fails.
func (s *Service) WriteScript(ctx context.Context, ideaID, platformName string, durationS int, confirm bool) (map[string]any, error) {
	var prep struct {
		DraftID string    `json:"draft_id"`
		Calls   []llmCall `json:"calls"`
	}
	in := map[string]any{"idea_id": ideaID, "platform": platformName, "duration_s": durationS}
	if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/prepare", nil, in, &prep); err != nil {
		return nil, err
	}
	run, results, model, err := s.bridge(ctx, "script", prep.Calls, confirm)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/commit", nil, map[string]any{"draft_id": prep.DraftID, "model": model, "json": results[0]["json"]}, &out); err != nil {
		s.failRun(ctx, run, err)
		return nil, err
	}
	if regen, _ := out["regenerate"].(bool); regen {
		in["regenerate_note"] = out["regenerate_note"]
		if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/prepare", nil, in, &prep); err != nil {
			return nil, err
		}
		_, results, model, err = s.bridge(ctx, "script", prep.Calls, confirm)
		if err != nil {
			return nil, err
		}
		if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/commit", nil, map[string]any{"draft_id": prep.DraftID, "model": model, "json": results[0]["json"], "regenerated": true}, &out); err != nil {
			return nil, err
		}
	}
	s.closeBatch(ctx, run)
	out["run_id"] = run.ID
	if id, ok := out["script_id"].(string); ok {
		s.emitNow(ctx, "script.saved", "script", id, "A script was written.", map[string]any{"script_id": id, "version": out["version"]})
	}
	return out, nil
}

// Judge is POST /lab/scripts/:id/judge.
func (s *Service) Judge(ctx context.Context, scriptID string, variants []string, confirm bool) (map[string]any, error) {
	var prep struct {
		BatchID string    `json:"batch_id"`
		Calls   []llmCall `json:"calls"`
	}
	if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/"+scriptID+"/judge/prepare", nil, map[string]any{"variants": variants}, &prep); err != nil {
		return nil, err
	}
	run, results, model, err := s.bridge(ctx, "judge", prep.Calls, confirm)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := s.json(ctx, http.MethodPost, "/internal/v1/scripts/"+scriptID+"/judge/commit", nil, map[string]any{"batch_id": prep.BatchID, "model": model, "results": results}, &out); err != nil {
		return nil, err
	}
	s.closeBatch(ctx, run)
	out["run_id"] = run.ID
	return out, nil
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
