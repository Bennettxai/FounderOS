// Package links keeps each FounderOS workspace's links to its services
// (SPEC §4.4, X16): an OptimalEngine workspace (slug fos-<id>, external_id
// = <id>) with a workspace-scoped key sealed in fos_workspace_secrets, the
// CINTEL workspace (once that service exists, P7), and the MIOSA tag. They
// live in fos_service_links.
//
// When links are made: lazily, on the first FounderOS request for a
// workspace (a platform first-seen hook, run in the background), and again
// on demand when a module asks for the workspace's OE client. Upstream
// creates workspaces in several places (the workspace service, onboarding,
// usernames), so hooking one of them would miss the others; the lazy ensure
// sees every workspace that is used, needs no upstream change, and survives
// OE being down when the workspace was made. The fos-links-repair job on
// upstream's background job queue (every 15 minutes) re-checks every
// workspace: it recreates a missing row, OE workspace or key, and mints a
// new key when OE refuses the stored one.
package links

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// JobType is the repair job on upstream's queue.
const JobType = "fos-links-repair"

// RepairCron is how often the repair job runs.
const RepairCron = "*/15 * * * *"

// The OE key's place in fos_workspace_secrets.
const (
	SecretSlug = "oe"
	SecretName = "workspace_key"
)

// Link states (fos_service_links.state).
const (
	StatePending  = "pending"
	StateOK       = "ok"
	StateDegraded = "degraded" // a service isn't set up yet; nothing is broken
	StateError    = "error"
)

// Link is one fos_service_links row.
type Link struct {
	WorkspaceID       uuid.UUID  `json:"workspace_id"`
	OEWorkspaceID     *string    `json:"oe_workspace_id"`
	OEKeyRef          *string    `json:"oe_key_ref"`
	CintelWorkspaceID *string    `json:"cintel_workspace_id"`
	MiosaTag          *string    `json:"miosa_tag"`
	State             string     `json:"state"`
	LastError         *string    `json:"last_error"`
	RepairedAt        *time.Time `json:"repaired_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
}

// Service makes and repairs links.
type Service struct {
	d      *platform.Deps
	oe     *oe.Service
	cintel cintel.Client
	locks  sync.Map // workspace -> *sync.Mutex
}

// New builds the service.
func New(d *platform.Deps, o *oe.Service, c cintel.Client) *Service {
	return &Service{d: d, oe: o, cintel: c}
}

type depKey struct{}

// Attach puts the service on d and registers the first-seen hook.
func Attach(d *platform.Deps, s *Service) {
	d.Provide(depKey{}, s)
	d.OnWorkspaceSeen("links.ensure", func(ctx context.Context, ws uuid.UUID) {
		if _, err := s.Ensure(ctx, false); err != nil {
			d.Log.Warn("fos links: ensure", "workspace", ws, "err", err)
		}
	})
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

func (s *Service) lock(ws uuid.UUID) func() {
	m, _ := s.locks.LoadOrStore(ws, &sync.Mutex{})
	mu := m.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// Get reads the workspace's link row (ok false when there is none).
func (s *Service) Get(ctx context.Context) (Link, bool, error) {
	var l Link
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT workspace_id, oe_workspace_id, oe_key_ref, cintel_workspace_id, miosa_tag, state, last_error, repaired_at, updated_at
			FROM fos_service_links`).Scan(&l.WorkspaceID, &l.OEWorkspaceID, &l.OEKeyRef, &l.CintelWorkspaceID, &l.MiosaTag, &l.State, &l.LastError, &l.RepairedAt, &l.UpdatedAt)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Link{}, false, nil
	}
	return l, err == nil, err
}

// OE returns the workspace's OE client (authenticated with its scoped key)
// and its OE workspace id, making the links first when they're missing.
func (s *Service) OE(ctx context.Context) (oe.API, string, error) {
	if s.oe == nil || !s.oe.ConfiguredFor(ctx) {
		return nil, "", platform.NotConfigured("OptimalEngine", "/connections#oe")
	}
	l, ok, err := s.Get(ctx)
	if err != nil {
		return nil, "", err
	}
	if !ok || l.OEWorkspaceID == nil || l.State == StateError {
		if l, err = s.Ensure(ctx, false); err != nil {
			return nil, "", err
		}
	}
	if l.OEWorkspaceID == nil {
		msg := "The brain link for this workspace isn't ready."
		if l.LastError != nil {
			msg += " " + *l.LastError
		}
		return nil, "", &platform.Error{Status: 503, Code: "not_configured", Message: msg, Setup: "/connections#oe"}
	}
	key, _, err := s.d.Secrets.Get(ctx, SecretSlug, SecretName)
	if err != nil {
		return nil, "", err
	}
	return s.oe.Install.WithKey(key), *l.OEWorkspaceID, nil
}

// Ensure makes the workspace's links (the workspace comes from ctx's
// scope). With repair it also re-checks links that look fine: the OE
// workspace must exist and the stored key must still work.
func (s *Service) Ensure(ctx context.Context, repair bool) (Link, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return Link{}, platform.ErrNoScope
	}
	ws := sc.WorkspaceID
	defer s.lock(ws)()

	prev, had, err := s.Get(ctx)
	if err != nil {
		return Link{}, err
	}
	next := prev
	next.WorkspaceID = ws
	tag := "fos_workspace_id=" + ws.String()
	next.MiosaTag = &tag
	var problems []string
	state := StateOK

	// OptimalEngine.
	switch {
	case s.oe == nil || !s.oe.ConfiguredFor(ctx):
		state = StateDegraded
		problems = append(problems, "OptimalEngine is not set up.")
	case s.d.Secrets.Ready() != nil:
		state = StateError
		problems = append(problems, "Workspace key storage is not set up (TOKEN_ENCRYPTION_KEY).")
	default:
		oeWS, ref, err := s.ensureOE(ctx, ws, prev, repair)
		if err != nil {
			state = StateError
			problems = append(problems, "OptimalEngine: "+err.Error())
		} else {
			next.OEWorkspaceID, next.OEKeyRef = &oeWS, &ref
		}
	}

	// CINTEL (a real client arrives in P7; the fake answers before that).
	if s.cintel != nil {
		_, notYet := s.cintel.(cintel.NotConfigured)
		if sc, ok := s.cintel.(*cintel.Scoped); ok {
			notYet = !sc.Configured(ctx) // the scope's client: the fake in a demo workspace (W12)
		}
		if !notYet {
			cw, err := s.cintel.EnsureWorkspace(ctx, ws)
			if err != nil {
				if state == StateOK {
					state = StateDegraded
				}
				problems = append(problems, "Content Lab: "+err.Error())
			} else {
				next.CintelWorkspaceID = &cw.ID
			}
		}
	}

	next.State = state
	next.LastError = nil
	if len(problems) > 0 {
		msg := strings.Join(problems, " ")
		if len(msg) > 1000 {
			msg = msg[:1000]
		}
		next.LastError = &msg
	}
	changed := !had || prev.State != next.State || deref(prev.OEWorkspaceID) != deref(next.OEWorkspaceID) ||
		deref(prev.OEKeyRef) != deref(next.OEKeyRef) || deref(prev.CintelWorkspaceID) != deref(next.CintelWorkspaceID)
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			INSERT INTO fos_service_links (workspace_id, oe_workspace_id, oe_key_ref, cintel_workspace_id, miosa_tag, state, last_error, repaired_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8 THEN now() END)
			ON CONFLICT (workspace_id) DO UPDATE SET
				oe_workspace_id = EXCLUDED.oe_workspace_id, oe_key_ref = EXCLUDED.oe_key_ref,
				cintel_workspace_id = EXCLUDED.cintel_workspace_id, miosa_tag = EXCLUDED.miosa_tag,
				state = EXCLUDED.state, last_error = EXCLUDED.last_error,
				repaired_at = CASE WHEN $8 THEN now() ELSE fos_service_links.repaired_at END
			RETURNING repaired_at, updated_at`,
			ws, next.OEWorkspaceID, next.OEKeyRef, next.CintelWorkspaceID, next.MiosaTag, next.State, next.LastError, repair,
		).Scan(&next.RepairedAt, &next.UpdatedAt); err != nil {
			return fmt.Errorf("save links: %w", err)
		}
		if !changed {
			return nil
		}
		typ, summary := "links.ready", "Service links are ready."
		switch {
		case next.State == StateDegraded:
			typ, summary = "links.degraded", "Service links are waiting on a service that isn't set up."
		case next.State == StateError:
			typ, summary = "links.failed", "Service links failed; the repair job will retry."
		case had && repair:
			typ, summary = "links.repaired", "Service links were repaired."
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicConnections, Type: typ, SubjectKind: "service_links", SubjectID: ws.String(), Summary: summary,
			Data: map[string]any{"state": next.State, "oe_workspace_id": next.OEWorkspaceID, "cintel_workspace_id": next.CintelWorkspaceID},
		})
		return err
	})
	if err != nil {
		return Link{}, err
	}
	return next, nil
}

// ensureOE returns the OE workspace id and the secret ref of a working
// scoped key, creating or minting what's missing.
func (s *Service) ensureOE(ctx context.Context, ws uuid.UUID, prev Link, repair bool) (string, string, error) {
	install := s.oe.Install
	key, meta, kerr := s.d.Secrets.Get(ctx, SecretSlug, SecretName)
	if kerr != nil && !errors.Is(kerr, platform.ErrSecretNotFound) {
		return "", "", kerr
	}
	haveKey := kerr == nil
	oeWS := deref(prev.OEWorkspaceID)

	if oeWS != "" && haveKey && !repair {
		return oeWS, "secret:" + meta.ID.String(), nil
	}

	// Check what we have: the workspace must exist and the key must open it.
	if oeWS != "" && haveKey {
		_, err := install.WithKey(key).Workspace(ctx, oeWS)
		switch oe.StatusOf(err) {
		case 0:
			if err != nil {
				return "", "", err
			}
			_ = s.d.Secrets.MarkVerified(ctx, SecretSlug, SecretName, nil)
			return oeWS, "secret:" + meta.ID.String(), nil
		case 401, 403:
			_ = s.d.Secrets.MarkVerified(ctx, SecretSlug, SecretName, err)
			haveKey = false // revoked, or not scoped to this workspace: mint a new one
		case 404:
			oeWS, haveKey = "", false // the OE workspace is gone
		default:
			return "", "", err
		}
	}

	// Find the OE workspace by external_id (never make a second one), or create it.
	slug := "fos-" + ws.String()
	if oeWS == "" {
		found, err := install.FindWorkspace(ctx, ws.String(), slug)
		if err != nil {
			return "", "", err
		}
		if found != nil {
			oeWS = found.ID
		} else {
			name, err := s.workspaceName(ctx)
			if err != nil {
				return "", "", err
			}
			created, err := install.CreateWorkspace(ctx, oe.CreateWorkspaceInput{Slug: slug, Name: name, ExternalID: ws.String(),
				Description: "FounderOS workspace " + ws.String()})
			if err != nil {
				return "", "", err
			}
			oeWS = created.ID
		}
		haveKey = false // a key minted for another OE workspace id won't open this one
	}

	if !haveKey {
		minted, err := install.MintKey(ctx, oe.MintKeyInput{
			Name: "FounderOS " + slug, Scopes: []string{"read", "write"}, WorkspaceScope: []string{oeWS},
		})
		if err != nil {
			return "", "", err
		}
		if meta, err = s.d.Secrets.Put(ctx, SecretSlug, SecretName, minted.Key); err != nil {
			return "", "", err
		}
		// W01-SEC-16a: a minted OE key is a key created (or replaced).
		act := security.ActKeyCreated
		if meta.CreatedAt.Before(meta.UpdatedAt) {
			act = security.ActKeyReplaced
		}
		s.d.SecurityEvent(ctx, security.Event{Action: act, TargetKind: "secret", TargetID: SecretSlug + "/" + SecretName, Detail: map[string]any{"by": "links.repair"}})
		key = minted.Key
	}
	if _, err := install.WithKey(key).Workspace(ctx, oeWS); err != nil {
		_ = s.d.Secrets.MarkVerified(ctx, SecretSlug, SecretName, err)
		return "", "", fmt.Errorf("the new key doesn't open the workspace: %w", err)
	}
	_ = s.d.Secrets.MarkVerified(ctx, SecretSlug, SecretName, nil)
	return oeWS, "secret:" + meta.ID.String(), nil
}

func (s *Service) workspaceName(ctx context.Context) (string, error) {
	var name string
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT name FROM workspaces WHERE id = nullif(current_setting('app.workspace_id', true), '')::uuid`).Scan(&name)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", platform.NotFound()
	}
	if name == "" {
		name = "FounderOS workspace"
	}
	return name, err
}

// RepairSummary is what one repair pass did.
type RepairSummary struct {
	Workspaces int `json:"workspaces"`
	OK         int `json:"ok"`
	Degraded   int `json:"degraded"`
	Errors     int `json:"errors"`
}

// RepairAll re-checks every workspace, each under its own job scope (there
// is no cross-workspace bypass).
func (s *Service) RepairAll(ctx context.Context, db *pgxpool.Pool) (RepairSummary, error) {
	var sum RepairSummary
	if db == nil {
		return sum, platform.NotConfigured("The database", "")
	}
	ids, err := platform.WorkspaceIDs(ctx, db)
	if err != nil {
		return sum, err
	}
	for _, ws := range ids {
		sum.Workspaces++
		l, err := s.Ensure(platform.JobScope(ctx, ws, JobType), true)
		switch {
		case err != nil || l.State == StateError:
			sum.Errors++
			if err != nil {
				s.d.Log.Warn("fos links repair", "workspace", ws, "err", err)
			}
		case l.State == StateDegraded:
			sum.Degraded++
		default:
			sum.OK++
		}
	}
	return sum, nil
}

// Handler is the fos-links-repair job for upstream's queue. A payload with
// "workspace_id" repairs that one workspace; otherwise every workspace.
func (s *Service) Handler() func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
	return func(ctx context.Context, payload map[string]interface{}) (interface{}, error) {
		if v, ok := payload["workspace_id"].(string); ok && v != "" {
			ws, err := uuid.Parse(v)
			if err != nil {
				return nil, fmt.Errorf("fos-links-repair: bad workspace_id %q", v)
			}
			l, err := s.Ensure(platform.JobScope(ctx, ws, JobType), true)
			if err != nil {
				return nil, err
			}
			return map[string]any{"workspace_id": ws, "state": l.State}, nil
		}
		return s.RepairAll(ctx, s.d.DB)
	}
}

// EnsureSchedule puts the repair job on upstream's scheduler (once).
func EnsureSchedule(ctx context.Context, db *pgxpool.Pool) error {
	if db == nil {
		return nil
	}
	_, err := db.Exec(ctx, `
		INSERT INTO scheduled_jobs (job_type, payload, cron_expression, timezone, next_run_at, name, description)
		SELECT $1::varchar, '{}'::jsonb, $2::varchar, 'UTC', now() + interval '1 minute', 'FounderOS service links repair',
		       'Re-checks every workspace''s OptimalEngine and Content Lab links (SPEC X16).'
		WHERE NOT EXISTS (SELECT 1 FROM scheduled_jobs WHERE job_type = $1::varchar)`, JobType, RepairCron)
	return err
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
