package studio

import (
	"context"
	"errors"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// NewIdea is an idea another module creates inside its own transaction.
// Content Lab's Send to Studio (M03 §6.10) is the caller today; its
// contentlab.StudioIdeaInput is an alias of this type, so Studio never
// imports Content Lab.
type NewIdea struct {
	Title     string
	Hook      string
	Body      string
	Format    string
	CTA       string
	LengthS   *int
	Platforms []string
	Type      string
	Notes     string
}

// CreateIdeaTx inserts an idea in the caller's workspace transaction, under
// the same limits as POST /studio/ideas, and returns its id. The caller's tx
// carries the workspace (RLS), and ctx carries the scope the row is stamped with.
//
// Send to Studio (W09-18): the idea's source is content_lab, the body takes
// up to 8,000 characters, and a fingerprint collision with a live idea
// returns that idea's id instead of a 409, so the Lab's 201 or 200 contract
// holds. The Lab's call doesn't carry the Lab idea's id, so the lab_idea
// origin link is written in this same transaction by migration 252's
// trigger on fos_lab_handoffs (on the new idea, or the existing one).
func (s *Service) CreateIdeaTx(ctx context.Context, tx pgx.Tx, in NewIdea) (uuid.UUID, error) {
	title := strings.TrimSpace(in.Title)
	ii := IdeaInput{Title: &title, Hook: &in.Hook, Body: &in.Body, Format: &in.Format, CTA: &in.CTA, LengthS: in.LengthS, Platforms: in.Platforms, Notes: &in.Notes}
	if in.Type != "" {
		ii.Type = &in.Type
	}
	if err := validateIdea(ii, true); err != nil {
		return uuid.Nil, err
	}
	if len([]rune(in.Format)) > 80 {
		return uuid.Nil, errors.New("studio: idea format is over 80 characters")
	}
	ws, ok := ScopeWS(ctx)
	if !ok || ws == uuid.Nil {
		return uuid.Nil, errors.New("studio: CreateIdeaTx needs a workspace scope")
	}
	if dup, found, err := liveDuplicate(ctx, tx, title, in.Hook, uuid.Nil); err != nil {
		return uuid.Nil, err
	} else if found {
		return dup.ID, nil
	}
	typ := in.Type
	if typ == "" {
		typ = "other"
	}
	platforms := in.Platforms
	if platforms == nil {
		platforms = []string{}
	}
	id := uuid.New()
	if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_ideas (id, workspace_id, title, hook, body, format, cta, type, length_s, platforms, notes, created_by, source, captured_from)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'content_lab', '{"kind":"content_lab"}'::jsonb)`,
		id, ws, title, in.Hook, in.Body, in.Format, in.CTA, typ, in.LengthS, platforms, in.Notes, nullIfEmpty(actorFrom(ctx).UserID)); err != nil {
		return uuid.Nil, mapPgErr(err)
	}
	return id, nil
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
