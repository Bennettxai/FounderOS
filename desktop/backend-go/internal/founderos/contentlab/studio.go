package contentlab

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

// M02's field limits (studio.validateIdea).
const (
	maxTitle = 200
	maxHook  = 500
	maxBody  = 2000
	maxFmt   = 80
	maxCTA   = 120
	maxNotes = 4000
)

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:n]))
}

// MapHandoff is the §6.10 field map, truncated at M02's limits.
func MapHandoff(h Handoff) StudioIdeaInput {
	in := StudioIdeaInput{Title: clip(h.Title, maxTitle), Type: "other"}
	if len(h.HookRecs) > 0 {
		in.Hook = h.HookRecs[0]
	}
	var body []string
	if h.Script != nil {
		for _, sec := range h.Script.Sections {
			switch sec.Type {
			case "hook":
				if in.Hook == "" || h.Script != nil {
					in.Hook = sec.Spoken
				}
			case "cta":
				in.CTA = sec.Spoken
			default:
				body = append(body, sec.Spoken)
			}
		}
	}
	if len(body) > 0 {
		in.Body = strings.Join(body, "\n\n")
	} else if h.Tension != nil {
		in.Body = h.Tension.Belief + ", then " + h.Tension.Reframe
	}
	in.Hook, in.Body, in.CTA = clip(in.Hook, maxHook), clip(in.Body, maxBody), clip(in.CTA, maxCTA)
	if h.Format != nil {
		in.Format = clip(*h.Format, maxFmt)
	}
	if h.DurationS != nil && *h.DurationS >= 1 && *h.DurationS <= 7200 {
		v := *h.DurationS
		in.LengthS = &v
	}
	if h.Platform != nil && *h.Platform != "" && *h.Platform != "multi" {
		in.Platforms = []string{*h.Platform}
	}
	var g []string
	for _, x := range h.Grounding {
		if x.PostURL != nil {
			g = append(g, fmt.Sprintf("%s (%s)", *x.PostURL, x.RatioText))
		}
	}
	notes := fmt.Sprintf("From Content Lab: %s. Angle: %s.", h.LabURL, h.Angle)
	if len(g) > 0 {
		notes += " Grounded in: " + strings.Join(g, ", ") + "."
	}
	in.Notes = clip(notes, maxNotes)
	return in
}

// studioWriter is M02's writer: the injected one (tests), else Studio's own
// service when Studio is mounted on this server.
func (s *Service) studioWriter() StudioIdeas {
	s.mu.Lock()
	w := s.studio
	s.mu.Unlock()
	if w != nil {
		return w
	}
	if st := studio.From(s.d); st != nil {
		return st
	}
	return nil
}

// SendToStudio is POST /lab/ideas/:id/send-to-studio (§6.10): once per Lab
// idea; a second call returns the first Studio idea with 200.
func (s *Service) SendToStudio(ctx context.Context, ideaID uuid.UUID) (Sent, int, error) {
	if on, err := s.d.ModuleEnabled(ctx, "studio"); err != nil {
		return Sent{}, 0, err
	} else if !on {
		return Sent{}, 0, platform.Conflict("module_off", "Studio is switched off in Settings.")
	}
	var prior uuid.UUID
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT studio_idea_id FROM fos_lab_handoffs WHERE cintel_idea_id = $1`, ideaID).Scan(&prior)
	})
	if err == nil {
		return Sent{StudioIdeaID: prior, Existing: true}, http.StatusOK, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Sent{}, 0, err
	}
	w := s.studioWriter()
	if w == nil {
		return Sent{}, 0, &platform.Error{Status: http.StatusServiceUnavailable, Code: "not_configured", Message: "Studio isn't running on this server, so the idea can't be sent."}
	}
	var h Handoff
	if err := s.json(ctx, http.MethodGet, "/internal/v1/ideas/"+ideaID.String()+"/handoff", url.Values{"lab_url": {s.webBase}}, nil, &h); err != nil {
		return Sent{}, 0, err
	}
	in := MapHandoff(h)
	sc, _ := platform.ScopeFrom(ctx)
	var out Sent
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		// One row per Lab idea: a concurrent second send waits here, then finds it.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('fos_lab_handoff'), hashtext($1))`, ideaID.String()); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT studio_idea_id FROM fos_lab_handoffs WHERE cintel_idea_id = $1`, ideaID).Scan(&out.StudioIdeaID); err == nil {
			out.Existing = true
			return nil
		}
		id, err := w.CreateIdeaTx(ctx, tx, in)
		if err != nil {
			return err
		}
		out.StudioIdeaID = id
		if _, err := tx.Exec(ctx, `INSERT INTO fos_lab_handoffs (workspace_id, cintel_idea_id, studio_idea_id, sent_by) VALUES ($1, $2, $3, $4)`, sc.WorkspaceID, ideaID, id, nullable(sc.UserID)); err != nil {
			return err
		}
		if err := s.emit(ctx, tx, "handoff.sent", "idea", ideaID.String(), "Sent to Studio: "+trunc(in.Title, 200), map[string]any{"idea_id": ideaID, "studio_idea_id": id}); err != nil {
			return err
		}
		ak, aid := sc.ActorRef()
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicStudio, Type: "idea.from_lab", SubjectKind: "idea", SubjectID: id.String(), Summary: "A Content Lab idea arrived: " + trunc(in.Title, 200), Data: map[string]any{"cintel_idea_id": ideaID, "studio_idea_id": id}, ActorKind: ak, ActorID: aid})
		return err
	})
	if err != nil {
		return Sent{}, 0, err
	}
	if out.Existing {
		return out, http.StatusOK, nil
	}
	// Mark the Lab idea used (after the Studio idea exists; a failure here is logged).
	if _, err := s.call(ctx, http.MethodPost, "/internal/v1/ideas/"+ideaID.String()+"/state", nil, map[string]any{"state": "used"}); err != nil {
		s.d.Log.Warn("contentlab: mark idea used", "idea", ideaID, "err", err)
	}
	return out, http.StatusCreated, nil
}

// Handoffs maps sent Lab ideas to their Studio ideas (for the Ideas page).
func (s *Service) Handoffs(ctx context.Context) (map[string]string, error) {
	out := map[string]string{}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT cintel_idea_id::text, studio_idea_id::text FROM fos_lab_handoffs`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var a, b string
			if err := rows.Scan(&a, &b); err != nil {
				return err
			}
			out[a] = b
		}
		return rows.Err()
	})
	return out, err
}
