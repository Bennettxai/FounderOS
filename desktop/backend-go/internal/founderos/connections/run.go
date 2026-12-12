package connections

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// errBusy means another check of the same subject is running (dedup).
var errBusy = errors.New("a check of this connection is already running")

// checkOutcome is what one check wrote.
type checkOutcome struct {
	Row     StatusRow
	Before  Derived
	After   Derived
	Checked bool // false when there was nothing to check
	Caps    []CapabilityView
}

// check runs e's check for the scoped workspace (and user, for OAuth) at
// once, writes fos_connection_status, records a check of a workspace key
// on its secret rows, and writes activity (with its event) only when the
// state changed. Checks of the same subject are deduplicated in process
// and across processes by an advisory lock on (workspace, slug).
func (s *Service) check(ctx context.Context, e *Entry, user string) (checkOutcome, error) {
	if !e.Connectable() {
		return checkOutcome{}, platform.BadRequest("catalogue_only", e.Name+" has no connector in FounderOS yet, so there is nothing to check.")
	}
	if e.Kind != KindOAuth {
		user = ""
	}
	key := wsKey(ctx, e.Slug, user)
	if _, busy := s.inflight.LoadOrStore(key, struct{}{}); busy {
		return checkOutcome{}, errBusy
	}
	defer s.inflight.Delete(key)
	unlock, ok, err := s.advisoryLock(ctx, key)
	if err != nil {
		return checkOutcome{}, err
	}
	if !ok {
		return checkOutcome{}, errBusy
	}
	defer unlock()

	sn, err := s.load(ctx)
	if err != nil {
		return checkOutcome{}, err
	}
	r := s.resolve(ctx, sn, e, user)
	out := checkOutcome{Before: s.deriveFor(sn, r, "")}
	if !r.has || s.isForced() {
		out.After = out.Before
		out.Caps = s.capabilities(sn, r, out.After)
		return out, nil
	}
	if !HasCheck(e.Slug) && !s.fakeActive(e) {
		out.After = out.Before
		out.Caps = s.capabilities(sn, r, out.After)
		return out, nil
	}
	beforeCaps := s.capabilities(sn, r, out.Before)

	res := s.run(ctx, r)
	now := s.now()
	red := s.redactor(sn)
	row := StatusRow{Slug: e.Slug, CheckedAt: now, CredFP: r.fp, OK: res.OK, Degraded: res.Degraded, Fake: s.fakeActive(e),
		Warnings: redactAll(red, res.Warnings), Meta: res.Meta}
	if user != "" {
		u := user
		row.SubjectUserID = &u
	}
	if res.OK {
		row.OKAt = &now
	} else {
		code := res.ErrorCode
		if code == "" {
			code = CodeRefused
		}
		row.ErrorCode = &code
	}
	if res.Detail != "" {
		d := red.Redact(res.Detail)
		row.Detail = &d
	}
	if res.LatencyMS >= 0 {
		l := res.LatencyMS
		row.LatencyMS = &l
	}
	if res.HTTPStatus >= 100 && res.HTTPStatus <= 599 {
		h := res.HTTPStatus
		row.HTTPStatus = &h
	}
	var capRows []StatusRow
	for _, c := range e.Capabilities {
		cr, ok := res.Caps[c.ID]
		if !ok {
			continue
		}
		cRow := row
		cRow.Capability = c.ID
		cRow.Warnings, cRow.Degraded = nil, false
		cRow.OK = res.OK && cr.OK
		cRow.ErrorCode, cRow.OKAt, cRow.Detail = nil, nil, nil
		if cRow.OK {
			cRow.OKAt = &now
		} else {
			code := CodeRefused
			if !res.OK && row.ErrorCode != nil {
				code = *row.ErrorCode
			}
			cRow.ErrorCode = &code
			d := red.Redact(firstNonEmpty(cr.Detail, res.Detail, c.Label+" isn't working."))
			cRow.Detail = &d
		}
		capRows = append(capRows, cRow)
	}

	// Workspace-sourced secrets of the credential get verified_at or verify_error.
	var wsSecrets []string
	for _, n := range r.group {
		if f, ok := e.Field(n); ok && f.Secret && r.sources[n] == SourceWorkspace {
			wsSecrets = append(wsSecrets, n)
		}
	}

	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := putStatus(ctx, tx, row); err != nil {
			return fmt.Errorf("save check: %w", err)
		}
		for _, c := range capRows {
			if err := putStatus(ctx, tx, c); err != nil {
				return fmt.Errorf("save capability check: %w", err)
			}
		}
		detail := ""
		if row.Detail != nil {
			detail = *row.Detail
		}
		return markVerified(ctx, tx, e.Slug, wsSecrets, row.OK, detail)
	})
	if err != nil {
		return checkOutcome{}, err
	}
	sn.status[keyOf(row)] = row
	for _, c := range capRows {
		sn.status[keyOf(c)] = c
	}
	out.Row, out.Checked = row, true
	out.After = s.deriveFor(sn, r, "")
	out.Caps = s.capabilities(sn, r, out.After)
	if err := s.recordTransitions(ctx, e, user, out.Before, out.After, beforeCaps, out.Caps); err != nil {
		return out, err
	}
	return out, nil
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}
	return ""
}

func redactAll(r *Redactor, in []string) []string {
	out := make([]string, 0, len(in))
	for _, s := range in {
		out = append(out, r.Redact(s))
	}
	return out
}

// run calls the check (or the fake, which never calls the real service).
func (s *Service) run(ctx context.Context, r resolved) CheckResult {
	s.mu.RLock()
	timeout, base := s.timeout, s.bases[r.e.Slug]
	s.mu.RUnlock()
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if s.inDemo(ctx) {
		return CheckResult{OK: true, Detail: "Connected.", LatencyMS: 210} // never a provider call (W12)
	}
	if s.fakeActive(r.e) {
		return s.runFake(cctx, r.e)
	}
	in := checkInput{creds: r.cred, hc: s.hc, base: base}
	if r.e.Kind == KindOAuth {
		p, ok := s.provider(r.e.Provider)
		if !ok {
			return CheckResult{ErrorCode: CodeRefused, Detail: "This install has no " + oauthAppName(r.e) + " OAuth app."}
		}
		tok, err := p.GetToken(cctx, r.user)
		if err != nil || tok == nil || tok.AccessToken == "" {
			msg := "Your " + r.e.Name + " token couldn't be read. Reconnect."
			return CheckResult{ErrorCode: CodeUnauthorized, Detail: msg}
		}
		in.token = tok.AccessToken
	}
	fn := checks[r.e.Slug]
	start := time.Now()
	res := fn(cctx, in)
	if res.LatencyMS == 0 {
		res.LatencyMS = int(time.Since(start) / time.Millisecond)
	}
	if !res.OK && res.ErrorCode == "" {
		res.ErrorCode = CodeRefused
	}
	return res
}

// runFake answers from the fake's scenario switch (§6.13).
func (s *Service) runFake(ctx context.Context, e *Entry) CheckResult {
	start := time.Now()
	sc := s.fakeScenario(e.Fake)
	res := CheckResult{Meta: map[string]any{"fake": e.Fake, "scenario": string(sc)}}
	switch sc {
	case fakes.ScenarioSlow:
		t := time.NewTimer(2 * time.Second)
		defer t.Stop()
		select {
		case <-ctx.Done():
			res.ErrorCode, res.Detail = CodeTimeout, "The fake didn't answer within the check's time limit (scenario slow)."
		case <-t.C:
			res.OK = true
		}
	case fakes.ScenarioError:
		res.ErrorCode, res.Detail = CodeRefused, "A fake is answering, set to fail (scenario error)."
	case fakes.ScenarioNotConfigured:
		res.ErrorCode, res.Detail = CodeRefused, "A fake is answering, set to not configured."
	default:
		res.OK = true
	}
	if res.OK {
		caps := map[string]CapResult{}
		for _, c := range e.Capabilities {
			caps[c.ID] = CapResult{OK: true}
		}
		res.Caps = caps
	}
	res.LatencyMS = int(time.Since(start) / time.Millisecond)
	return res
}

// redactor knows every credential value the workspace and the install hold.
func (s *Service) redactor(sn *snap) *Redactor {
	var vals []string
	for _, m := range sn.plain {
		for _, v := range m {
			vals = append(vals, v)
		}
	}
	for _, e := range catalogue {
		for _, f := range e.Fields {
			if f.Secret {
				vals = append(vals, s.installValue(f.Name))
			}
		}
	}
	return NewRedactor(vals...)
}

// recordTransitions writes connections.state_changed for the entry and each
// capability whose state moved. Checks write activity only on a change.
func (s *Service) recordTransitions(ctx context.Context, e *Entry, user string, before, after Derived, bc, ac []CapabilityView) error {
	type change struct {
		capability string
		from, to   State
	}
	var changes []change
	if before.State != after.State {
		changes = append(changes, change{"", before.State, after.State})
	}
	prev := map[string]State{}
	for _, c := range bc {
		prev[c.ID] = c.State
	}
	for _, c := range ac {
		if p, ok := prev[c.ID]; ok && p != c.State {
			changes = append(changes, change{c.ID, p, c.State})
		}
	}
	if len(changes) == 0 {
		return nil
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, c := range changes {
			name := e.Name
			if c.capability != "" {
				if cp, ok := e.Capability(c.capability); ok {
					name += " " + cp.Label
				}
			}
			data := map[string]any{"slug": e.Slug, "capability": c.capability, "from": c.from, "to": c.to}
			if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{
				Topic: platform.TopicConnections, Type: "connections.state_changed", SubjectKind: "connection", SubjectID: e.Slug,
				Summary: name + " went from " + c.from.Label() + " to " + c.to.Label() + ".", Data: data,
			}); err != nil {
				return err
			}
			if e.Kind == KindOAuth && c.capability == "" && c.to == StateLive && c.from == StateNotSetUp {
				if _, err := s.d.Activity.Write(ctx, tx, platform.Entry{
					Topic: platform.TopicConnections, Type: "connections.oauth_connected", SubjectKind: "connection", SubjectID: e.Slug,
					Summary: e.Name + " connected.", Data: map[string]any{"slug": e.Slug},
				}); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// advisoryLock takes a session advisory lock on key for the check's
// duration (ok false: another process holds it).
func (s *Service) advisoryLock(ctx context.Context, key string) (func(), bool, error) {
	if s.d.DB == nil {
		return func() {}, true, nil
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte("fos-connections-check|" + key))
	id := int64(h.Sum64())
	conn, err := s.d.DB.Acquire(ctx)
	if err != nil {
		return nil, false, err
	}
	var got bool
	if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, id).Scan(&got); err != nil {
		conn.Release()
		return nil, false, err
	}
	if !got {
		conn.Release()
		return nil, false, nil
	}
	return func() {
		_, _ = conn.Exec(context.WithoutCancel(ctx), `SELECT pg_advisory_unlock($1)`, id)
		conn.Release()
	}, true, nil
}
