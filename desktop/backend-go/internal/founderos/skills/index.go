package skills

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// The OE indexing job, fos-skill-index (§6.4). On create and on every new
// version, SKILL.md (only SKILL.md) goes to POST /api/ingest with source_id
// fos-skill:<slug>@<sha12>. Success stores the signal id and the indexed
// sha; a failure keeps OE's real error and retries after 1, 5 and 30 min,
// then stays failed. With no OptimalEngine the skill is not_configured.
// Older versions stay in OE (nothing is deleted in this run).

// JobIndex names the job in logs and activity.
const JobIndex = "fos-skill-index"

func utf8Valid(b []byte) bool { return utf8.Valid(b) }

func (s *Service) oeConfigured(ctx context.Context) bool {
	o := oe.From(s.d)
	return o != nil && o.ConfiguredFor(ctx)
}

func (s *Service) initialOEState(ctx context.Context) string {
	if s.oeConfigured(ctx) {
		return OEPending
	}
	return OENotConfigured
}

// SourceID is a version's OE source_id.
func SourceID(slug, sha string) string { return "fos-skill:" + slug + "@" + Short(sha) }

// enqueueIndex indexes a skill in the background once the caller's
// transaction (if any) has committed.
func (s *Service) enqueueIndex(ctx context.Context, id uuid.UUID) {
	if !s.oeConfigured(ctx) {
		return
	}
	jctx := context.WithoutCancel(ctx)
	run := func() {
		if s.syncIndex {
			_ = s.IndexOne(jctx, id)
			return
		}
		s.jobs.Add(1)
		go func() {
			defer s.jobs.Done()
			_ = s.IndexOne(jctx, id)
		}()
	}
	platform.AfterCommit(ctx, run)
}

// SweepIndex retries the scope's workspace skills whose retry time came,
// and picks up pending ones a restart cut off.
func (s *Service) SweepIndex(ctx context.Context) {
	var ids []uuid.UUID
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ids, err = dueForIndex(ctx, tx, s.now())
		return err
	})
	if err != nil {
		s.d.Log.Warn("fos skills: index sweep", "err", err)
		return
	}
	for _, id := range ids {
		if err := s.IndexOne(ctx, id); err != nil {
			s.d.Log.Warn("fos skills: index", "skill", id, "err", err)
		}
	}
}

// IndexOne sends a skill's current SKILL.md to OE and records the outcome.
func (s *Service) IndexOne(ctx context.Context, id uuid.UUID) error {
	var x row
	var v versionRow
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if x, err = getByID(ctx, tx, id); err != nil {
			return err
		}
		v, err = getVersion(ctx, tx, x.ID, x.CurrentSHA)
		return err
	}); err != nil {
		return err
	}
	if x.Status == StatusArchived || (x.OEState == OEIndexed && x.OEIndexedSHA != nil && *x.OEIndexedSHA == x.CurrentSHA) {
		return nil
	}
	if !s.oeConfigured(ctx) {
		return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return setIndexState(ctx, tx, x.ID, OENotConfigured) })
	}
	signal, cause := s.ingest(ctx, x, v)
	if cause != nil {
		if pe := platform.AsError(cause); pe.Status == 503 && pe.Code == "not_configured" {
			return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return setIndexState(ctx, tx, x.ID, OENotConfigured) })
		}
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getByID(ctx, tx, x.ID)
		if err != nil {
			return err
		}
		if cur.CurrentSHA != x.CurrentSHA {
			return nil // a newer version landed; its own job indexes it
		}
		if cause == nil {
			if err := setIndexed(ctx, tx, x.ID, x.CurrentSHA, signal); err != nil {
				return err
			}
			return s.activity(ctx, tx, platform.TopicSkills, "skills.indexed", cur, "Skill "+x.Slug+" is in the brain ("+Short(x.CurrentSHA)+").",
				map[string]any{"version": Short(x.CurrentSHA), "signal_id": signal})
		}
		msg := errText(cause)
		attempts := cur.OEAttempts + 1
		var retry *time.Time
		if attempts <= len(retryAfter) {
			t := s.now().Add(retryAfter[attempts-1])
			retry = &t
		}
		if err := setIndexFailed(ctx, tx, x.ID, x.CurrentSHA, msg, attempts, retry); err != nil {
			return err
		}
		summary := "Indexing skill " + x.Slug + " failed: " + clip(msg, 200)
		if retry == nil {
			summary += " (no more retries)"
		}
		return s.activity(ctx, tx, platform.TopicSkills, "skills.index_failed", cur, summary, map[string]any{"attempts": attempts, "error": clip(msg, 500)})
	})
}

func errText(err error) string {
	pe := platform.AsError(err)
	m := strings.TrimSpace(pe.Message)
	if m == "" || pe.Status == 500 {
		m = err.Error()
	}
	return m
}

// ingest calls OE for one version and meters the call (kind oe, cost null).
func (s *Service) ingest(ctx context.Context, x row, v versionRow) (string, error) {
	l := links.From(s.d)
	if l == nil {
		return "", platform.NotConfigured("OptimalEngine", SetupOE)
	}
	api, ws, err := l.OE(ctx)
	if err != nil {
		return "", err
	}
	c, cancel := context.WithTimeout(ctx, IndexTimeout)
	defer cancel()
	res, err := api.Ingest(c, ws, oe.IngestInput{Text: v.Body, Title: "Skill: " + x.Name, SourceID: SourceID(x.Slug, x.CurrentSHA)})
	s.meterOE(ctx)
	if err != nil {
		return "", err
	}
	if res.SignalID == "" {
		return "", platform.UpstreamFailed("OptimalEngine", fmt.Errorf("ingest answered without a signal_id"))
	}
	return res.SignalID, nil
}

func (s *Service) meterOE(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	sc := scopeOf(ctx)
	e := platform.UsageEvent{Kind: platform.UsageOE, Quantity: 1, Unit: "call", Module: Module, UserID: sc.UserID, Provider: "optimalengine", ProviderRef: "ingest"}
	var err error
	if u := usage.From(s.d); u != nil {
		_, err = u.Record(ctx, e)
	} else {
		_, err = s.d.Spend.Record(ctx, e)
	}
	if err != nil {
		s.d.Log.Warn("fos skills: oe usage row", "err", err)
	}
}

// Reindex is POST /skills/:slug/reindex: 202, or 503 with no OptimalEngine.
func (s *Service) Reindex(ctx context.Context, slug string) error {
	if err := requireRole(ctx, platform.RoleManager, "Reindexing a skill"); err != nil {
		return err
	}
	var id uuid.UUID
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, true)
		if err != nil {
			return err
		}
		if !s.oeConfigured(ctx) {
			return platform.NotConfigured("The brain (OptimalEngine)", SetupOE)
		}
		if x.Status == StatusArchived {
			return archivedErr()
		}
		id = x.ID
		if _, err := tx.Exec(ctx, `UPDATE fos_skills SET oe_state = 'pending', oe_error = NULL, oe_attempts = 0, oe_retry_at = NULL, oe_indexed_sha = NULL WHERE id = $1`, x.ID); err != nil {
			return err
		}
		return s.activity(ctx, tx, platform.TopicSkills, "skills.reindex", x, "Skill "+x.Slug+" was sent to the brain again.", nil)
	})
	if err != nil {
		return err
	}
	s.enqueueIndex(ctx, id)
	return nil
}
