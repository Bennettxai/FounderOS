package connections

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/connections/secret"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
	"github.com/rhl/businessos-backend/internal/services"
)

// Limits (§5.3).
const (
	secretMinLen     = 1
	secretMaxLen     = 4096
	configMaxLen     = 500
	secretWritesPer  = 10 // per workspace per minute
	testEvery        = 10 * time.Second
	last4MinLen      = 12 // no last 4 for a value under 12 characters
	maxFieldsPerSave = 4
)

func (s *Service) connectable(slug string) (*Entry, error) {
	e, ok := Resolve(slug)
	if !ok {
		return nil, platform.NotFound()
	}
	if !e.Connectable() {
		return nil, platform.BadRequest("catalogue_only", "No connector in FounderOS yet, so there is nothing to connect.")
	}
	return e, nil
}

// PutSecrets is PUT /connections/:slug/secrets: seals each declared secret
// field, applies the last 4 rule, writes activity without values, and
// checks the entry at once in the background.
func (s *Service) PutSecrets(ctx context.Context, slug string, values map[string]string) (EntryDetail, error) {
	e, err := s.connectable(slug)
	if err != nil {
		return EntryDetail{}, err
	}
	switch e.Scope {
	case ScopeInstall:
		return EntryDetail{}, platform.Conflict("install_scope", "Set in the install's .env. "+e.Name+" keys can't be saved per workspace.")
	case ScopeUser:
		return EntryDetail{}, platform.BadRequest("oauth_entry", e.Name+" connects with OAuth; there is no key to save.")
	}
	if len(values) == 0 || len(values) > maxFieldsPerSave {
		return EntryDetail{}, platform.BadRequest("invalid_values", "Send 1 to 4 secret fields in values.")
	}
	for name, v := range values {
		f, ok := e.Field(name)
		if !ok || !f.Secret || f.Managed {
			return EntryDetail{}, platform.BadRequest("unknown_field", name+" is not a secret field of "+e.Name+".")
		}
		if len(v) < secretMinLen || len(v) > secretMaxLen || strings.TrimSpace(v) == "" {
			return EntryDetail{}, platform.BadRequest("invalid_value", f.Label+" must be 1 to 4,096 characters.")
		}
		if f.Pattern != "" && !regexp.MustCompile(f.Pattern).MatchString(v) {
			return EntryDetail{}, platform.BadRequest("invalid_value", f.Label+" doesn't look right for "+e.Name+".")
		}
	}
	if err := s.d.Secrets.Ready(); err != nil {
		return EntryDetail{}, err
	}
	if !s.limits.allow(wsKey(ctx, "secrets"), secretWritesPer, time.Minute, s.now()) {
		return EntryDetail{}, platform.RateLimited("Too many key saves. Try again in a minute.")
	}
	names := sortedKeys(values)
	sn, err := s.load(ctx)
	if err != nil {
		return EntryDetail{}, err
	}
	for _, name := range names {
		v := values[name]
		_, existed := sn.secrets[e.Slug][name]
		if _, err := s.d.Secrets.Put(ctx, e.Slug, name, v); err != nil {
			return EntryDetail{}, err
		}
		// W01-SEC-16a: a key created or replaced is a security event.
		act := security.ActKeyCreated
		if existed {
			act = security.ActKeyReplaced
		}
		s.d.SecurityEvent(ctx, security.Event{Action: act, TargetKind: "secret", TargetID: e.Slug + "/" + name})
		short := len(v) < last4MinLen
		f, _ := e.Field(name)
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			if short {
				if err := clearLast4(ctx, tx, e.Slug, name); err != nil {
					return err
				}
			}
			_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
				Topic: platform.TopicConnections, Type: "connections.secret_set", SubjectKind: "connection", SubjectID: e.Slug,
				Summary: f.Label + " saved for " + e.Name + ".", Data: map[string]string{"slug": e.Slug, "field": name},
			})
			return err
		})
		if err != nil {
			return EntryDetail{}, err
		}
	}
	s.checkSoon(ctx, e)
	d, err := s.Get(ctx, e.Slug)
	if err != nil {
		return EntryDetail{}, err
	}
	q := "queued"
	d.CheckNote = &q
	return d, nil
}

// checkSoon runs a check in the background (secret saved, config saved).
func (s *Service) checkSoon(ctx context.Context, e *Entry) {
	if s.inDemo(ctx) {
		// A key saved in the demo workspace connects at once; nothing is
		// called (W12 §3.4: connect a service completes against the fakes).
		if err := s.demoConnect(ctx, e); err != nil {
			s.d.Log.Warn("fos connections: demo connect", "slug", e.Slug, "err", err)
		}
		return
	}
	if !HasCheck(e.Slug) && !s.fakeActive(e) {
		return
	}
	sc := scope(ctx)
	base := platform.WithScope(context.WithoutCancel(ctx), sc)
	s.bg.Add(1)
	go func() {
		defer s.bg.Done()
		if _, err := s.check(base, e, sc.UserID); err != nil && !errors.Is(err, errBusy) {
			s.d.Log.Warn("fos connections: check after save", "slug", e.Slug, "err", err)
		}
	}()
}

// RemoveSecret is DELETE /connections/:slug/secrets/:field: a 412 with the
// loss sentence first, then the removal on {confirm: true}.
func (s *Service) RemoveSecret(ctx context.Context, slug, field string, confirm bool) error {
	e, err := s.connectable(slug)
	if err != nil {
		return err
	}
	f, ok := e.Field(field)
	if !ok || !f.Secret || f.Managed || e.Scope != ScopeWorkspaceOrInstall {
		return platform.NotFound()
	}
	sn, err := s.load(ctx)
	if err != nil {
		return err
	}
	if _, ok := sn.secrets[e.Slug][field]; !ok {
		return platform.NotFound()
	}
	if !confirm {
		return platform.ConfirmRequired(lossOf(e) + " Remove the " + f.Label + "?").WithDetail(map[string]string{"loss": lossOf(e), "slug": e.Slug, "field": field})
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		gone, err := deleteSecret(ctx, tx, e.Slug, field)
		if err != nil {
			return err
		}
		if !gone {
			return platform.NotFound()
		}
		// W01-SEC-16a: a key deleted is a security event.
		if err := platform.RecordSecurityEvent(ctx, s.d.DB, security.Event{Action: security.ActKeyDeleted, TargetKind: "secret", TargetID: e.Slug + "/" + field}); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicConnections, Type: "connections.secret_removed", SubjectKind: "connection", SubjectID: e.Slug,
			Summary: f.Label + " removed from " + e.Name + ".", Data: map[string]string{"slug": e.Slug, "field": field},
		})
		return err
	})
}

// PutConfig is PUT /connections/:slug/config: non-secret fields only; an
// empty value clears the field.
func (s *Service) PutConfig(ctx context.Context, slug string, values map[string]string) (EntryDetail, error) {
	e, err := s.connectable(slug)
	if err != nil {
		return EntryDetail{}, err
	}
	if e.Scope != ScopeWorkspaceOrInstall {
		if e.Scope == ScopeInstall {
			return EntryDetail{}, platform.Conflict("install_scope", "Set in the install's .env. "+e.Name+" settings can't be saved per workspace.")
		}
		return EntryDetail{}, platform.BadRequest("unknown_field", e.Name+" has no settings to save.")
	}
	if len(values) == 0 || len(values) > maxFieldsPerSave {
		return EntryDetail{}, platform.BadRequest("invalid_values", "Send 1 to 4 fields in values.")
	}
	for name, v := range values {
		f, ok := e.Field(name)
		if !ok {
			return EntryDetail{}, platform.BadRequest("unknown_field", name+" is not a field of "+e.Name+".")
		}
		if f.Secret {
			return EntryDetail{}, platform.BadRequest("secret_field", f.Label+" is a secret; save it through the secrets route.")
		}
		if len(v) > configMaxLen {
			return EntryDetail{}, platform.BadRequest("invalid_value", f.Label+" must be at most 500 characters.")
		}
		if v != "" && f.Pattern != "" && !regexp.MustCompile(f.Pattern).MatchString(v) {
			return EntryDetail{}, platform.BadRequest("invalid_value", f.Label+" doesn't look right for "+e.Name+".")
		}
	}
	by := ""
	if k, id := scope(ctx).ActorRef(); id != "" {
		by = string(k) + ":" + id
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, name := range sortedKeys(values) {
			v := strings.TrimSpace(values[name])
			var err error
			if v == "" {
				err = deleteConfig(ctx, tx, e.Slug, name)
			} else {
				err = putConfig(ctx, tx, e.Slug, name, v, by)
			}
			if err != nil {
				return err
			}
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicConnections, Type: "connections.config_set", SubjectKind: "connection", SubjectID: e.Slug,
			Summary: e.Name + " settings saved.", Data: map[string]any{"slug": e.Slug, "fields": sortedKeys(values)},
		})
		return err
	})
	if err != nil {
		return EntryDetail{}, err
	}
	s.checkSoon(ctx, e)
	return s.Get(ctx, e.Slug)
}

// Test is POST /connections/:slug/test: the check now, one per 10 s per
// slug.
func (s *Service) Test(ctx context.Context, slug string) (TestResult, error) {
	e, ok := Resolve(slug)
	if !ok || !e.Connectable() {
		return TestResult{}, platform.NotFound()
	}
	if !s.limits.allow(wsKey(ctx, "test", e.Slug), 1, testEvery, s.now()) {
		return TestResult{}, platform.RateLimited("One test every 10 seconds. Try again shortly.")
	}
	if s.inDemo(ctx) {
		return s.demoTest(ctx, e), nil
	}
	out, err := s.check(ctx, e, scope(ctx).UserID)
	if errors.Is(err, errBusy) {
		return TestResult{}, platform.Conflict("check_running", "A check of "+e.Name+" is already running.")
	}
	if err != nil {
		return TestResult{}, err
	}
	res := TestResult{State: out.After.State, OK: out.After.State == StateLive, Detail: out.After.Detail, Capabilities: out.Caps}
	if out.Checked {
		at := out.Row.CheckedAt
		res.CheckedAt, res.LatencyMS = &at, out.Row.LatencyMS
		res.OK = out.Row.OK
		if out.Row.Detail != nil && !out.Row.OK {
			res.Detail = *out.Row.Detail
		}
	} else if !out.Before.Usable || out.After.State == StateNotSetUp {
		res.Detail = "Nothing to check: no key is saved."
		if e.Kind == KindOAuth {
			res.Detail = "Nothing to check: you haven't connected " + e.Name + "."
		}
	}
	return res, nil
}

// Repair is POST /connections/optimalengine/repair: enqueue fos-links-repair
// for this workspace on upstream's job queue.
func (s *Service) Repair(ctx context.Context) error {
	if s.d.DB == nil {
		return platform.NotConfigured("The database", "")
	}
	ws := scope(ctx).WorkspaceID
	if _, err := services.NewBackgroundJobsService(s.d.DB).EnqueueJob(ctx, links.JobType, map[string]interface{}{"workspace_id": ws.String()}, 5, 3, nil); err != nil {
		return platform.Internal(err)
	}
	_, err := s.d.Activity.Record(ctx, s.d.DB, platform.Entry{
		Topic: platform.TopicConnections, Type: "connections.repair_queued", SubjectKind: "connection", SubjectID: "optimalengine",
		Summary: "OptimalEngine link repair queued.", Data: map[string]string{"slug": "optimalengine"},
	})
	return err
}

// ---- Go API for modules: credentials (§5.2) ----

// Credential is one field's value for the scoped workspace: the workspace
// secret (or config), then the install env, as the entry's scope allows.
// Only service clients call Reveal on it.
func (s *Service) Credential(ctx context.Context, slug, field string) (secret.Value, error) {
	e, ok := Resolve(slug)
	if !ok || !e.Connectable() {
		return secret.Value{}, platform.NotFound()
	}
	f, ok := e.Field(field)
	if !ok {
		return secret.Value{}, platform.NotFound()
	}
	if s.isForced() {
		return secret.Value{}, platform.NotConfigured(e.Name, SetupHref(e.Slug))
	}
	sn, err := s.load(ctx)
	if err != nil {
		return secret.Value{}, err
	}
	v, _ := s.fieldValue(sn, e, f)
	if v == "" {
		return secret.Value{}, platform.NotConfigured(e.Name, SetupHref(e.Slug))
	}
	return secret.New(v), nil
}

// OAuthToken is a user's access token for an OAuth entry (agents pass the
// user who started the thread). Tokens stay per user.
func (s *Service) OAuthToken(ctx context.Context, slug, userID string) (secret.Value, error) {
	e, ok := Resolve(slug)
	if !ok || e.Kind != KindOAuth {
		return secret.Value{}, platform.NotFound()
	}
	if s.isForced() || userID == "" {
		return secret.Value{}, platform.NotConfigured(e.Name, SetupHref(e.Slug))
	}
	p, ok := s.provider(e.Provider)
	if !ok {
		return secret.Value{}, platform.NotConfigured(e.Name, SetupHref(e.Slug))
	}
	tok, err := p.GetToken(ctx, userID)
	if err != nil || tok == nil || tok.AccessToken == "" {
		return secret.Value{}, platform.NotConfigured(e.Name, SetupHref(e.Slug))
	}
	return secret.New(tok.AccessToken), nil
}
