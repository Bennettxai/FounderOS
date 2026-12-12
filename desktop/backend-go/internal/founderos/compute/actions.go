package compute

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// mayOperate is the §5.6 matrix per machine. "Own" is assigned_kind person
// with the caller's id. Agents act only on machines assigned to them (or to
// Studio, for Studio's built-in agent).
func (s *Service) mayOperate(a Actor, c *Computer, act Action) error {
	switch a.Kind {
	case platform.ActorSystem, platform.ActorMachine:
		return nil
	case platform.ActorAgent:
		switch act {
		case ActResize, ActDelete, actAssign:
			// No agent tool resizes, deletes or assigns (§7).
			return platform.Forbidden("role_required", "Agents can't resize, delete or assign computers; a person does that.")
		case ActCreate:
			return nil // compute_create assigns the new machine to the calling agent
		}
		if c.AssignedKind == AssignAgent && c.AssignedID != nil && *c.AssignedID == a.ID {
			return nil
		}
		if c.AssignedKind == AssignStudio && a.Module == "studio" {
			return nil
		}
		return platform.Forbidden("not_assigned", "This computer isn't assigned to this agent.")
	}
	own := c.AssignedKind == AssignPerson && c.AssignedID != nil && *c.AssignedID == a.ID
	switch act {
	case ActOpen, ActStart, ActStop, ActRestart, ActPause, ActResume, ActWake:
		if own || a.Role.AtLeast(platform.RoleManager) {
			return nil
		}
		return platform.Forbidden("role_required", "This computer isn't yours, so this needs the manager role or higher.")
	case ActExtend, ActResize, ActCreate, ActDelete:
		if a.Role.AtLeast(platform.RoleAdmin) {
			return nil
		}
		return platform.Forbidden("role_required", "This needs the admin role or higher.")
	}
	if a.Role.AtLeast(platform.RoleManager) {
		return nil
	}
	return platform.Forbidden("role_required", "This needs the manager role or higher.")
}

// providerAction is what an action does on FounderOS Compute.
func providerAction(c *Computer, act Action) Action {
	switch act {
	case ActWake:
		if c.Kind == KindSandbox {
			return ActResume
		}
		return ActStart
	case ActSleep:
		if c.Kind == KindSandbox {
			return ActPause
		}
		return ActStop
	case ActKeepalive:
		return ActExtend
	}
	return act
}

func (s *Service) spendScope(c *Computer, a Actor) platform.SpendScope {
	sc := platform.SpendScope{Kind: platform.UsageCompute, Module: "compute"}
	if c != nil {
		if c.ID != uuid.Nil {
			id := c.ID
			sc.ComputerID = &id
		}
		switch c.AssignedKind {
		case AssignStudio:
			sc.Module = "studio"
		case AssignAgent:
			if c.AssignedID != nil {
				if id, err := uuid.Parse(*c.AssignedID); err == nil {
					sc.AgentID = &id
				}
			}
		case AssignPerson:
			if c.AssignedID != nil {
				sc.UserID = *c.AssignedID
			}
		}
		if c.Role == RoleStudioWorker && c.AssignedKind == AssignNone {
			sc.Module = "studio"
		}
	}
	if a.Kind == platform.ActorAgent && sc.AgentID == nil {
		if id, err := uuid.Parse(a.ID); err == nil {
			sc.AgentID = &id
		}
	}
	if a.Kind == platform.ActorUser && sc.UserID == "" {
		sc.UserID = a.ID
	}
	return sc
}

// rateFor returns a machine's billing rate, reading a sandbox's /usage when
// the registry has none yet (the first rate source, §6.7).
func (s *Service) rateFor(ctx context.Context, c *Computer) *float64 {
	if c.CostCents != nil || c.Kind != KindSandbox || c.ProviderID == nil || !s.configured(ctx) {
		return c.CostCents
	}
	u, err := s.client().SandboxUsage(ctx, *c.ProviderID)
	if err != nil || u.BillingRateCentsHour == nil {
		return nil
	}
	now := s.now()
	src := "sandbox_usage"
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_computers SET cost_cents_per_hour = $2, paused_cents_per_hour = $3,
			rate_source = $4, rate_at = $5 WHERE id = $1`, c.ID, u.BillingRateCentsHour, u.PausedRateCentsHour, src, now)
		return err
	})
	c.CostCents, c.PausedCents, c.RateSource, c.RateAt = u.BillingRateCentsHour, u.PausedRateCentsHour, &src, &now
	return c.CostCents
}

// estimateFor is the hold (§6.7): rate x 1 h, or x the TTL when shorter.
func estimateFor(act Action, p ActionParams, rate *float64) *float64 {
	if !act.AddsMoney() || rate == nil {
		return nil
	}
	hours := 1.0
	if p.TTLSec > 0 && p.TTLSec < 3600 {
		hours = float64(p.TTLSec) / 3600
	}
	v := *rate * hours
	return &v
}

func (s *Service) budgetLine(ctx context.Context, sc platform.SpendScope) *string {
	s.mu.Lock()
	f := s.budgetFor
	s.mu.Unlock()
	if f == nil {
		return nil
	}
	if bl := f(s.d); bl != nil {
		if line, ok := bl.BudgetLine(ctx, sc); ok {
			return &line
		}
	}
	return nil
}

func (s *Service) confirmRequired(title string, lines []string, label string, danger bool, est, rate *float64, budget *string, subj confirmSubject) error {
	tok, exp := s.signer.mint(subj, s.now())
	d := ConfirmDetail{Title: title, Lines: lines, ConfirmLabel: label, Danger: danger, EstimateCents: est,
		RateCentsPerHour: rate, RateText: RateText(rate), BudgetLine: budget, ConfirmToken: tok, ExpiresAt: exp}
	return platform.ConfirmRequired(strings.Join(lines, " ")).WithDetail(d)
}

var liveSpendOff = platform.Conflict("live_spend_off", "Live spend is off for this install, so FounderOS Compute won't start anything that bills. Set FOS_LIVE_SPEND_OK=1 and FOS_LIVE_SPEND_CAP_USD to allow it.")

// gate asks the spend gate before a person confirms: a hard stop answers
// 409 now (the person isn't asked to confirm something that will be
// refused), and a soft cap adds its sentence to the statement.
func (s *Service) gate(ctx context.Context, sc platform.SpendScope, est *float64, stmt string) ([]string, error) {
	_, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: sc, EstimateCents: est, Statement: stmt, RequireConfirm: true, Live: s.live(ctx)})
	var pe *platform.Error
	if errors.As(err, &pe) && pe.Status == 412 {
		extra := strings.TrimSpace(strings.TrimPrefix(pe.Message, stmt))
		var out []string
		for _, sentence := range splitSentences(extra) {
			if !strings.HasPrefix(sentence, "That takes the") {
				out = append(out, sentence)
			}
		}
		return out, nil
	}
	if err == nil {
		return nil, fmt.Errorf("compute: the spend gate held money without a confirm")
	}
	return nil, err
}

var sentenceEnd = regexp.MustCompile(`([.!?])\s+`)

func splitSentences(s string) []string {
	if s == "" {
		return nil
	}
	var out []string
	for _, p := range strings.Split(sentenceEnd.ReplaceAllString(s, "$1\n"), "\n") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// Do runs one lifecycle action (§6.7), the same path the API takes: role,
// kind and state checks, the estimate, 412 without a valid confirm, the
// spend gate, the action row, the MIOSA call, then the activity row and SSE.
func (s *Service) Do(ctx context.Context, a Actor, id uuid.UUID, act Action, p ActionParams, cf Confirm, idemKey string) (ActionResult, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return ActionResult{}, err
	}
	if act == ActResize {
		return s.resize(ctx, a, c, p, cf, idemKey)
	}
	return s.run(ctx, a, c, act, p, cf, idemKey)
}

func (s *Service) run(ctx context.Context, a Actor, c *Computer, act Action, p ActionParams, cf Confirm, key string) (ActionResult, error) {
	if err := s.mayOperate(a, c, act); err != nil {
		return ActionResult{}, err
	}
	if key != "" {
		// A repeated Idempotency-Key replays the first result, before any
		// state check (the first call may already have changed the state).
		if row, ok, err := s.priorAction(ctx, act, key); err != nil {
			return ActionResult{}, err
		} else if ok {
			return s.replay(ctx, row, c.ID)
		}
	}
	pact := providerAction(c, act)
	if r := refusal(c, pact, s.configured(ctx)); r != nil {
		return ActionResult{}, refusalError(r)
	}
	if pact == ActExtend {
		if p.TTLSec == 0 {
			p.TTLSec = TTLDefaultSec
		}
		if p.TTLSec < TTLMinSec || p.TTLSec > TTLMaxSec {
			return ActionResult{}, platform.BadRequest("invalid_ttl", "A sandbox lives 1 minute to 1 day (60 to 86,400 seconds).")
		}
	} else {
		p.TTLSec = 0
	}
	p.Size, p.AllowRecreate = "", false
	if act.AddsMoney() && s.live(ctx) && !s.d.Config.LiveSpendOK {
		return ActionResult{}, liveSpendOff
	}
	rate := s.rateFor(ctx, c)
	est := estimateFor(act, p, rate)
	sc := s.spendScope(c, a)
	title, lines, label, danger := statement(c, act, p, rate)
	stmt := strings.Join(lines, " ")
	subj := confirmSubject{Workspace: c.WorkspaceID, Computer: c.ID.String(), Action: act, Params: p, Estimate: est, Rate: rate}
	now := s.now()
	confirmed := a.Kind == platform.ActorSystem || cf.Approved ||
		(a.Kind == platform.ActorUser && cf.Token != "" && s.signer.valid(cf.Token, subj, now))
	if !confirmed {
		if act.AddsMoney() {
			extra, err := s.gate(ctx, sc, est, stmt)
			if err != nil {
				return ActionResult{}, err
			}
			lines = append(lines, extra...)
		}
		return ActionResult{}, s.confirmRequired(title, lines, label, danger, est, rate, s.budgetLine(ctx, sc), subj)
	}
	if key == "" {
		if a.Kind == platform.ActorUser {
			return ActionResult{}, platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with every action.")
		}
		key = fmt.Sprintf("fos-%s-%s-%d", act, c.ID, now.Truncate(time.Minute).Unix())
	}

	var row actionRow
	var replayed bool
	cid := c.ID
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		row, replayed, err = insertAction(ctx, tx, c.WorkspaceID, &cid, act, p, a, stmt, key, est, now)
		return err
	}); err != nil {
		return ActionResult{}, err
	}
	if replayed {
		return s.replay(ctx, row, c.ID)
	}

	var res *platform.Reservation
	if act.AddsMoney() {
		var err error
		res, err = s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: sc, EstimateCents: est, Statement: stmt, Confirmed: true, Live: s.live(ctx), TTL: meterHold})
		if err != nil {
			s.fail(ctx, c, row.ID, act, err)
			return ActionResult{}, err
		}
	}
	var resID *uuid.UUID
	if res != nil {
		resID = &res.ID
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return markAction(ctx, tx, row.ID, "sent", resID, "", "", "", s.now())
	}); err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		return ActionResult{}, err
	}

	if err := s.callProvider(ctx, c, pact, p, key); err != nil {
		perr := providerError(err)
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), res)
		s.fail(ctx, c, row.ID, act, perr)
		return ActionResult{}, perr
	}
	if pact == ActStop || pact == ActPause {
		s.releaseHolds(ctx, c.ID)
	}
	to, prov := s.readBack(ctx, c, pact)
	err := s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getComputer(ctx, tx, c.ID, true)
		if err != nil {
			return err
		}
		from := cur.Status
		changed, err := setStatus(ctx, tx, cur, to, prov, nil, "action", s.now())
		if err != nil {
			return err
		}
		if pact == ActExtend {
			if _, err := tx.Exec(ctx, `UPDATE fos_computers SET ttl_expires_at = $2 WHERE id = $1`, c.ID, s.now().Add(time.Duration(p.TTLSec)*time.Second)); err != nil {
				return err
			}
		}
		if act == ActWake {
			if _, err := tx.Exec(ctx, `UPDATE fos_computers SET auto_off_since = $2, idle_since = $2 WHERE id = $1`, c.ID, s.now()); err != nil {
				return err
			}
		}
		if act == ActSleep || pact == ActStop {
			if _, err := tx.Exec(ctx, `UPDATE fos_computers SET auto_off_since = NULL WHERE id = $1`, c.ID); err != nil {
				return err
			}
		}
		if changed {
			if err := s.writeStatus(ctx, tx, cur, from, "action"); err != nil {
				return err
			}
		}
		if err := markAction(ctx, tx, row.ID, "done", nil, "", "", "", s.now()); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "action.finished",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("%s: %s done.", c.Name, act),
			Data: map[string]any{"action_id": row.ID, "computer_id": c.ID, "action": act, "state": "done"}})
		return err
	})
	if err != nil {
		return ActionResult{}, err
	}
	cur, err := s.load(ctx, c.ID)
	if err != nil {
		return ActionResult{}, err
	}
	return ActionResult{ActionID: row.ID, Computer: *cur}, nil
}

func (s *Service) priorAction(ctx context.Context, act Action, key string) (actionRow, bool, error) {
	var row actionRow
	found := false
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT id, computer_id, state, error_code, error_message FROM fos_compute_actions
			WHERE action = $1 AND idempotency_key = $2`, act, key).Scan(&row.ID, &row.ComputerID, &row.State, &row.ErrorCode, &row.ErrorMsg)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		found = err == nil
		return err
	})
	return row, found, err
}

func (s *Service) replay(ctx context.Context, row actionRow, id uuid.UUID) (ActionResult, error) {
	if row.ComputerID != nil {
		id = *row.ComputerID
	}
	cur, err := s.load(ctx, id)
	if err != nil {
		return ActionResult{}, err
	}
	if row.State == "failed" && row.ErrorMsg != nil {
		code := "state_conflict"
		if row.ErrorCode != nil {
			code = *row.ErrorCode
		}
		return ActionResult{ActionID: row.ID, Computer: *cur}, platform.Conflict(code, *row.ErrorMsg)
	}
	return ActionResult{ActionID: row.ID, Computer: *cur}, nil
}

func (s *Service) fail(ctx context.Context, c *Computer, actionID uuid.UUID, act Action, err error) {
	pe := platform.AsError(err)
	_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		if err := markAction(ctx, tx, actionID, "failed", nil, pe.Code, pe.Message, requestID(err), s.now()); err != nil {
			return err
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicCompute, Type: "action.finished",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: fmt.Sprintf("%s: %s failed. %s", c.Name, act, pe.Message),
			Data: map[string]any{"action_id": actionID, "computer_id": c.ID, "action": act, "state": "failed", "error": map[string]string{"code": pe.Code, "message": pe.Message}}})
		return err
	})
}

func requestID(err error) string {
	var me *miosa.Error
	if errors.As(err, &me) {
		return me.RequestID
	}
	return ""
}

func (s *Service) releaseHolds(ctx context.Context, id uuid.UUID) {
	var ids []uuid.UUID
	_ = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ids, err = heldFor(ctx, tx, id)
		return err
	})
	for _, rid := range ids {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), &platform.Reservation{ID: rid})
	}
}

func (s *Service) callProvider(ctx context.Context, c *Computer, act Action, p ActionParams, key string) error {
	cl := s.client()
	pid := ""
	if c.ProviderID != nil {
		pid = *c.ProviderID
	}
	if c.Kind == KindSandbox {
		switch act {
		case ActStop:
			return cl.StopSandbox(ctx, pid)
		case ActPause:
			return cl.PauseSandbox(ctx, pid)
		case ActResume:
			return cl.ResumeSandbox(ctx, pid, key)
		case ActExtend:
			return cl.ExtendSandbox(ctx, pid, p.TTLSec, key)
		}
		return platform.Conflict("wrong_kind", "Cloud sandboxes can't do that.")
	}
	switch act {
	case ActStart:
		return cl.StartComputer(ctx, pid, key)
	case ActStop:
		return cl.StopComputer(ctx, pid)
	case ActRestart:
		return cl.RestartComputer(ctx, pid, key)
	}
	return platform.Conflict("wrong_kind", "Cloud computers can't do that.")
}

// readBack reads the machine's status after an action. If the read fails,
// it takes the transitional word and the track job settles it.
func (s *Service) readBack(ctx context.Context, c *Computer, act Action) (Status, *string) {
	raw, err := s.providerStatus(ctx, c)
	if err == nil {
		return MapProvider(c.Kind, raw), &raw
	}
	switch act {
	case ActStart, ActRestart:
		return StatusStarting, c.ProviderStatus
	case ActResume:
		return StatusRunning, c.ProviderStatus
	case ActStop:
		if c.Kind == KindComputer {
			return StatusStopping, c.ProviderStatus
		}
		return StatusStopped, c.ProviderStatus
	case ActPause:
		return StatusAsleep, c.ProviderStatus
	}
	return c.Status, c.ProviderStatus
}

func (s *Service) providerStatus(ctx context.Context, c *Computer) (string, error) {
	if c.ProviderID == nil {
		return "", errors.New("no provider id")
	}
	if c.Kind == KindSandbox {
		sb, err := s.client().GetSandbox(ctx, *c.ProviderID)
		return sb.Status, err
	}
	cm, err := s.client().GetComputer(ctx, *c.ProviderID)
	return cm.Status, err
}

// ---- Go interface for M02 and M05 (§5.4) ----

var slugRe = regexp.MustCompile(`[^a-z0-9]+`)

// ProviderName is fos-<the workspace's full UUID, 32 hex>-<slug>; the name
// is the workspace tag fallback when metadata isn't accepted. W01-SEC-12a
// (research 06 F-13): the full UUID, never the 8-hex prefix §4.2 first used.
func ProviderName(ws uuid.UUID, name string) string {
	slug := strings.Trim(slugRe.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if slug == "" {
		slug = "machine"
	}
	out := "fos-" + strings.ReplaceAll(ws.String(), "-", "") + "-" + slug
	if len(out) > 63 {
		out = strings.TrimRight(out[:63], "-")
	}
	return out
}

// CreateSandbox makes a cloud sandbox (M02 Studio worker setup): spend gate,
// the caller's Idempotency-Key, the workspace metadata tag and non-public
// visibility. It returns the new row (status making or running). It is the
// sandbox case of Create with the Studio worker defaults.
func (s *Service) CreateSandbox(ctx context.Context, a Actor, spec SandboxSpec) (*Computer, error) {
	role := spec.Role
	if role == "" {
		role = RoleStudioWorker
	}
	size := spec.Size
	if size == "" && spec.Preset == "" {
		size = "small"
	}
	in := CreateInput{Kind: KindSandbox, Name: spec.Name, Size: size, Preset: spec.Preset, Template: spec.Template,
		TTLSec: spec.TTLSec, IdleStopMin: spec.IdleStopMin, Role: role}
	if spec.Assign != "" {
		in.Assign = &AssignInput{Kind: spec.Assign}
		if spec.AssignID != "" {
			id := spec.AssignID
			in.Assign.ID = &id
		}
	}
	return s.create(ctx, a, in, spec.Confirm, spec.IdempotencyKey, true)
}

// Wake makes a studio worker ready for a queued job (M02): resume if
// asleep, start if stopped, wait up to 240 s for running, and mark it
// auto_off_since. The spend gate runs as the job's actor (hard stops still
// refuse); the job's own confirm covered the cost.
func (s *Service) Wake(ctx context.Context, a Actor, id uuid.UUID) (*Computer, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if !c.Kind.Cloud() {
		return nil, platform.Conflict("wrong_kind", "Macs take work by pulling it, so FounderOS can't wake one.")
	}
	if err := s.mayOperate(a, c, ActWake); err != nil {
		return nil, err
	}
	if c.Status != StatusRunning {
		key := fmt.Sprintf("fos-wake-%s-%d", c.ID, s.now().Truncate(time.Minute).Unix())
		if _, err := s.run(ctx, a, c, ActWake, ActionParams{}, Confirm{Approved: true}, key); err != nil {
			return nil, err
		}
	}
	deadline := s.now().Add(WakeTimeout)
	for {
		cur, err := s.trackOne(ctx, id, "track")
		if err != nil {
			return nil, err
		}
		if cur.Status == StatusRunning {
			return cur, nil
		}
		if cur.Status == StatusError || cur.Status == StatusGone || !s.now().Before(deadline) {
			return cur, platform.Conflict("not_live", fmt.Sprintf("%s didn't come up: it's %s.", cur.Name, strings.ToLower(cur.StatusText)))
		}
		t := time.NewTimer(s.wakePoll)
		select {
		case <-ctx.Done():
			t.Stop()
			return nil, ctx.Err()
		case <-t.C:
		}
	}
}

// Sleep pauses a sandbox or stops a computer (the idle job, M02). It never
// sleeps an always-on machine.
func (s *Service) Sleep(ctx context.Context, id uuid.UUID, why string) (*Computer, error) {
	c, err := s.load(ctx, id)
	if err != nil {
		return nil, err
	}
	if !c.Kind.Cloud() {
		return nil, platform.Conflict("wrong_kind", "FounderOS never stops a Mac.")
	}
	if c.AlwaysOn {
		return nil, platform.Conflict("state_conflict", "It's always on, so FounderOS never puts it to sleep.")
	}
	if c.Status != StatusRunning {
		return c, nil
	}
	key := fmt.Sprintf("fos-sleep-%s-%d", c.ID, s.now().Truncate(time.Minute).Unix())
	res, err := s.run(ctx, SystemActor("compute.sleep"), c, ActSleep, ActionParams{}, Confirm{Approved: true}, key)
	if err != nil {
		return nil, err
	}
	if why != "" {
		_, _ = s.d.Activity.Record(ctx, s.d.DB, platform.Entry{Topic: platform.TopicCompute, Type: "computer.slept",
			SubjectKind: "computer", SubjectID: c.ID.String(), Summary: c.Name + " went to sleep: " + why,
			Data: map[string]any{"id": c.ID, "reason": why}})
	}
	return &res.Computer, nil
}
