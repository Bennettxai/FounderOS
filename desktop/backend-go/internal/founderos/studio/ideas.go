package studio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Ideas storage (W09 §6.2, research 02 §5.2). Postgres is the truth: one
// idea table for the calendar and the bank, tags, full-text and trigram
// search that always work, a fingerprint for exact duplicates, links for
// provenance and reuse. OptimalEngine is an optional, rebuildable index
// (fos_studio_idea_oe) that semantic search fuses in by reciprocal rank.

const (
	maxIdeaBody   = 8000
	maxIdeaNotes  = 4000
	maxTags       = 20
	maxTagLen     = 40
	rrfK          = 60.0
	looksLikeMax  = 3
	capturedAhead = 5 * time.Minute
	oeSetupHref   = "/connections#optimal_engine"
	ideaOENode    = "studio/ideas"
)

var ideaMarker = regexp.MustCompile(`\[idea ([0-9a-fA-F-]{36})\]`)

// looksLikeMin is the trigram similarity on the title that makes a "Looks
// like" suggestion (FOS_IDEAS_LOOKS_LIKE, default 0.6).
func looksLikeMin() float64 {
	if v, err := strconv.ParseFloat(strings.TrimSpace(os.Getenv("FOS_IDEAS_LOOKS_LIKE")), 64); err == nil && v > 0 && v <= 1 {
		return v
	}
	return 0.6
}

// oeLooksLikeMin is the OptimalEngine score that also makes one
// (FOS_IDEAS_OE_MIN). Unset means OE hits show only in semantic search.
func oeLooksLikeMin() (float64, bool) {
	v, err := strconv.ParseFloat(strings.TrimSpace(os.Getenv("FOS_IDEAS_OE_MIN")), 64)
	return v, err == nil
}

// NormalizeIdeaText is the fingerprint's normalization: lowercase, every
// rune that isn't a letter, a digit or a space dropped, runs of spaces
// collapsed. Migration 251's fos_studio_idea_norm is the same rule in SQL,
// which is what the database uses; this copy is for tests and tools.
func NormalizeIdeaText(s string) string {
	var b strings.Builder
	space := false
	for _, r := range strings.ToLower(s) {
		switch {
		case unicode.IsSpace(r):
			space = true
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			space = false
			b.WriteRune(r)
		}
	}
	return b.String()
}

// normalizeTags lowercases, trims and dedupes tags, keeping their order.
func normalizeTags(in []string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for _, t := range in {
		t = strings.Join(strings.Fields(strings.ToLower(t)), " ")
		if t == "" || seen[t] {
			continue
		}
		if len([]rune(t)) > maxTagLen {
			return nil, platform.BadRequest("tag_too_long", fmt.Sprintf("A tag is at most %d characters.", maxTagLen))
		}
		seen[t] = true
		out = append(out, t)
	}
	if len(out) > maxTags {
		return nil, platform.BadRequest("too_many_tags", fmt.Sprintf("An idea has at most %d tags.", maxTags))
	}
	return out, nil
}

var captureSources = map[string]bool{"manual": true, "chat": true, "voice": true, "call": true}

// capture is how an idea is being captured beyond the input.
type capture struct {
	Source       string
	CapturedFrom any
	Links        []IdeaLinkInput // written on the new idea in the same transaction
}

// CaptureIdea saves an idea with the duplicate check (W09-12): an exact
// fingerprint match among live ideas is a 409 idea_exists naming it, unless
// the caller keeps both; near matches come back as looks_like. Nothing is
// ever merged automatically.
func (s *Service) CaptureIdea(ctx context.Context, in IdeaInput, cp capture) (IdeaCreated, error) {
	if err := validateIdea(in, true); err != nil {
		return IdeaCreated{}, err
	}
	tags, err := normalizeTags(in.Tags)
	if err != nil {
		return IdeaCreated{}, err
	}
	src := cp.Source
	if src == "" {
		src = "manual"
		if in.Source != nil {
			if !captureSources[*in.Source] {
				return IdeaCreated{}, platform.BadRequest("invalid_source", "source is manual, chat, voice or call.")
			}
			src = *in.Source
		}
	}
	created := s.now()
	if in.CapturedAt != nil {
		if in.CapturedAt.After(created.Add(capturedAhead)) {
			return IdeaCreated{}, platform.BadRequest("captured_at_future", "captured_at is more than 5 minutes ahead of the server clock.")
		}
		created = in.CapturedAt.UTC()
	}
	ws, _ := ScopeWS(ctx)
	a := actorFrom(ctx)
	title := strings.TrimSpace(deref(in.Title))
	var out IdeaCreated
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		dup, found, err := liveDuplicate(ctx, tx, title, deref(in.Hook), uuid.Nil)
		if err != nil {
			return err
		}
		if found && !in.KeepBoth {
			return &platform.Error{Status: 409, Code: "idea_exists", Message: "You already have this one.", Detail: map[string]any{"idea": dup}}
		}
		id := uuid.New()
		var from []byte
		if cp.CapturedFrom != nil {
			from = jsonOf(cp.CapturedFrom)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_ideas (id, workspace_id, title, tags, source, captured_from, created_by, created_at, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`, id, ws, title, tags, src, from, nullIfEmpty(a.UserID), created); err != nil {
			return mapPgErr(err)
		}
		if err := s.patchIdeaRow(ctx, tx, id, in); err != nil {
			return err
		}
		if found {
			cp.Links = append(cp.Links, IdeaLinkInput{Kind: "idea", Ref: dup.ID.String(), Role: "duplicate_of"})
		}
		for _, l := range cp.Links {
			if err := addLink(ctx, tx, ws, id, l, a.UserID); err != nil {
				return err
			}
		}
		if out.Idea, err = getIdea(ctx, tx, id); err != nil {
			return err
		}
		out.LooksLike, err = trigramLooksLike(ctx, tx, id, title)
		if err != nil {
			return err
		}
		return s.event(ctx, tx, "idea.saved", "idea", id.String(), "Idea saved: "+clip(title, 200), map[string]any{"idea_id": id, "source": src})
	})
	if err != nil {
		return IdeaCreated{}, err
	}
	out.LooksLike = s.withOELooksLike(ctx, out.Idea, out.LooksLike)
	return out, nil
}

// liveDuplicate finds a live idea (not archived, not merged) with the same
// fingerprint, other than skip.
func liveDuplicate(ctx context.Context, tx pgx.Tx, title, hook string, skip uuid.UUID) (Idea, bool, error) {
	return maybe[Idea](ctx, tx, ideaSelect+` WHERE i.fingerprint = fos_studio_idea_fingerprint($1, $2)
		AND NOT i.archived AND i.merged_into IS NULL AND i.id <> $3 ORDER BY i.created_at LIMIT 1`, title, hook, skip)
}

func trigramLooksLike(ctx context.Context, tx pgx.Tx, id uuid.UUID, title string) ([]LooksLike, error) {
	return all[LooksLike](ctx, tx, `SELECT i.id, i.title, round(similarity(i.title, $2)::numeric, 3)::float8 AS similarity, 'trigram' AS via
		FROM fos_studio_ideas i WHERE i.id <> $1 AND NOT i.archived AND i.merged_into IS NULL AND similarity(i.title, $2) >= $3
		ORDER BY similarity(i.title, $2) DESC, i.created_at LIMIT $4`, id, title, looksLikeMin(), looksLikeMax)
}

// withOELooksLike adds OptimalEngine near matches above FOS_IDEAS_OE_MIN,
// when Brody has set it and OE answers. OE down changes nothing.
func (s *Service) withOELooksLike(ctx context.Context, it Idea, have []LooksLike) []LooksLike {
	min, ok := oeLooksLikeMin()
	if !ok || len(have) >= looksLikeMax {
		return have
	}
	hits, _, err := s.oeIdeaHits(ctx, it.Title, 10)
	if err != nil || len(hits) == 0 {
		return have
	}
	seen := map[uuid.UUID]bool{it.ID: true}
	for _, l := range have {
		seen[l.ID] = true
	}
	var cand []uuid.UUID
	score := map[uuid.UUID]float64{}
	for _, h := range hits {
		if h.score >= min && !seen[h.id] {
			seen[h.id] = true
			cand = append(cand, h.id)
			score[h.id] = h.score
		}
	}
	if len(cand) == 0 {
		return have
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := all[Idea](ctx, tx, ideaSelect+` WHERE i.id = ANY($1) AND NOT i.archived AND i.merged_into IS NULL`, cand)
		if err != nil {
			return err
		}
		by := map[uuid.UUID]Idea{}
		for _, r := range rows {
			by[r.ID] = r
		}
		for _, id := range cand {
			if r, ok := by[id]; ok && len(have) < looksLikeMax {
				have = append(have, LooksLike{ID: id, Title: r.Title, Similarity: score[id], Via: "optimal_engine"})
			}
		}
		return nil
	})
	return have
}

// patchIdeaRow applies the optional fields of in to idea id.
func (s *Service) patchIdeaRow(ctx context.Context, tx pgx.Tx, id uuid.UUID, in IdeaInput) error {
	var edit *uuid.UUID
	if in.EditID != nil && *in.EditID != "" {
		edit = uuidOr(*in.EditID)
		if edit == nil {
			return platform.BadRequest("unknown_edit", "That edit doesn't exist.")
		}
		if _, err := getEdit(ctx, tx, *edit); err != nil {
			return platform.BadRequest("unknown_edit", "That edit doesn't exist.")
		}
	}
	if in.Title != nil {
		t := strings.TrimSpace(*in.Title)
		in.Title = &t
	}
	var tags []string
	if in.Tags != nil {
		var err error
		if tags, err = normalizeTags(in.Tags); err != nil {
			return err
		}
	}
	if _, err := exec(ctx, tx, `UPDATE fos_studio_ideas SET title = coalesce($2, title), day = CASE WHEN $3::text IS NULL THEN day WHEN $3 = '' THEN NULL ELSE $3::date END,
		pillar = coalesce($4, pillar), hook = coalesce($5, hook), body = coalesce($6, body), format = coalesce($7, format), cta = coalesce($8, cta),
		tam = coalesce($9, tam), type = coalesce($10, type), length_s = coalesce($11, length_s), platforms = coalesce($12, platforms),
		notes = coalesce($13, notes), footage_url = coalesce($14, footage_url), edit_id = coalesce($15, edit_id), tags = coalesce($16, tags) WHERE id = $1`,
		id, in.Title, in.Day, in.Pillar, in.Hook, in.Body, in.Format, in.CTA, in.TAM, in.Type, in.LengthS, nilIfEmpty(in.Platforms), in.Notes, in.FootageURL, edit, tags); err != nil {
		return err
	}
	if edit != nil {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_entries SET idea_id = NULL, edit_id = $2 WHERE idea_id = $1
			AND NOT EXISTS (SELECT 1 FROM fos_studio_entries x WHERE x.edit_id = $2)`, id, *edit); err != nil {
			return mapPgErr(err)
		}
		ws, _ := ScopeWS(ctx)
		if err := markMade(ctx, tx, ws, id, *edit, actorFrom(ctx).UserID, time.Now().UTC()); err != nil {
			return err
		}
	}
	return nil
}

// markMade writes the made link for an edit started from an idea and bumps
// the idea's reuse rank (W09-16).
func markMade(ctx context.Context, tx pgx.Tx, ws, idea, edit uuid.UUID, by string, now time.Time) error {
	if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role, created_by)
		VALUES ($1, $2, 'edit', $3, 'made', nullif($4, '')) ON CONFLICT DO NOTHING`, ws, idea, edit.String(), by); err != nil {
		return mapPgErr(err)
	}
	return bumpUsed(ctx, tx, idea, now)
}

// bumpUsed counts one use of an idea (an edit started, a calendar place, a make again).
func bumpUsed(ctx context.Context, tx pgx.Tx, idea uuid.UUID, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET used_count = used_count + 1, last_used_at = $2 WHERE id = $1`, idea, now)
	return err
}

var linkKinds = map[string]bool{"lab_idea": true, "angle_run": true, "edit": true, "thread": true, "message": true, "post": true, "idea": true}
var linkRoles = map[string]bool{"origin": true, "made": true, "reused": true, "related": true, "duplicate_of": true}

func validLink(l IdeaLinkInput) error {
	if !linkKinds[l.Kind] {
		return platform.BadRequest("invalid_kind", "kind is lab_idea, angle_run, edit, thread, message, post or idea.")
	}
	if !linkRoles[l.Role] {
		return platform.BadRequest("invalid_role", "role is origin, made, reused, related or duplicate_of.")
	}
	if r := strings.TrimSpace(l.Ref); r == "" || len(r) > 200 {
		return platform.BadRequest("invalid_ref", "ref is 1 to 200 characters.")
	}
	return nil
}

func addLink(ctx context.Context, tx pgx.Tx, ws, idea uuid.UUID, l IdeaLinkInput, by string) error {
	if err := validLink(l); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role, created_by)
		VALUES ($1, $2, $3, $4, $5, nullif($6, '')) ON CONFLICT DO NOTHING`, ws, idea, l.Kind, strings.TrimSpace(l.Ref), l.Role, by)
	return mapPgErr(err)
}

const linkSelect = `SELECT l.idea_id, l.kind, l.ref, l.role, l.created_by, l.created_at,
	CASE WHEN l.kind = 'idea' THEN (SELECT x.merged_into::text FROM fos_studio_ideas x WHERE x.id::text = l.ref AND x.merged_into IS NOT NULL) END AS resolved_ref,
	CASE WHEN l.kind = 'idea' THEN (SELECT coalesce(m.title, x.title) FROM fos_studio_ideas x LEFT JOIN fos_studio_ideas m ON m.id = x.merged_into WHERE x.id::text = l.ref)
	     WHEN l.kind = 'edit' THEN (SELECT e.name FROM fos_studio_edits e WHERE e.id::text = l.ref) END AS title
	FROM fos_studio_idea_links l`

// IdeaLinks lists an idea's links, origin first.
func (s *Service) IdeaLinks(ctx context.Context, id uuid.UUID) ([]IdeaLink, error) {
	var v []IdeaLink
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = all[IdeaLink](ctx, tx, linkSelect+` WHERE l.idea_id = $1
			ORDER BY array_position(ARRAY['origin','made','reused','related','duplicate_of'], l.role), l.created_at`, id)
		return err
	})
	return v, err
}

// ---- find (W09-13) ----

// IdeaQuery is GET /ideas.
type IdeaQuery struct {
	Q           string
	Tags        []string
	Pillar      string
	Unscheduled *bool
	Made        *bool
	Archived    *bool
	Mode        string // keyword | semantic
	Offset      int
	Limit       int
}

const ideaFilter = ` AND i.merged_into IS NULL AND i.archived = coalesce($2::bool, false)
	AND ($3::text[] IS NULL OR i.tags @> $3::text[])
	AND ($4 = '' OR lower(i.pillar) = lower($4))
	AND ($5::bool IS NULL OR $5 = (i.day IS NULL AND NOT EXISTS (SELECT 1 FROM fos_studio_entries en WHERE en.idea_id = i.id
		OR (i.edit_id IS NOT NULL AND en.edit_id = i.edit_id))))
	AND ($6::bool IS NULL OR $6 = (i.edit_id IS NOT NULL OR EXISTS (SELECT 1 FROM fos_studio_idea_links ml WHERE ml.idea_id = i.id AND ml.role = 'made')))`

// SearchIdeas is the one query path for ideas: the routes, the chat tools
// and the calendar all call it. Postgres answers first and always works;
// semantic mode fuses OptimalEngine's hits in by reciprocal rank (k = 60)
// and says which index answered.
func (s *Service) SearchIdeas(ctx context.Context, q IdeaQuery) (IdeaSearch, error) {
	if q.Limit <= 0 || q.Limit > 200 {
		q.Limit = 50
	}
	if q.Mode != "" && q.Mode != "keyword" && q.Mode != "semantic" {
		return IdeaSearch{}, platform.BadRequest("invalid_mode", "mode is keyword or semantic.")
	}
	tags, err := normalizeTags(q.Tags)
	if err != nil {
		return IdeaSearch{}, err
	}
	var tagArg any
	if len(tags) > 0 {
		tagArg = tags
	}
	text := strings.TrimSpace(q.Q)
	out := IdeaSearch{Items: []Idea{}, Index: "postgres"}
	semantic := q.Mode == "semantic" && text != ""
	fetch := q.Limit + 1
	off := q.Offset
	if semantic {
		fetch, off = 200, 0
	}
	var kw []Idea
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		kw, err = all[Idea](ctx, tx, `SELECT x.* FROM (SELECT `+ideaCols+`,
			CASE WHEN $1 = '' THEN NULL ELSE (ts_rank_cd(i.search, websearch_to_tsquery('english', $1)) + similarity(i.title, $1))::float8 END AS score
			FROM fos_studio_ideas i WHERE ($1 = '' OR i.search @@ websearch_to_tsquery('english', $1) OR similarity(i.title, $1) >= 0.3 OR i.title ILIKE '%' || $1 || '%')`+ideaFilter+`) x
			ORDER BY x.score DESC NULLS LAST, (x.day IS NULL), x.day, x.used_count DESC, x.last_used_at DESC NULLS LAST, x.created_at DESC
			LIMIT $7 OFFSET $8`,
			text, q.Archived, tagArg, q.Pillar, q.Unscheduled, q.Made, fetch, off)
		return err
	})
	if err != nil {
		return out, err
	}
	if !semantic {
		if len(kw) > q.Limit {
			kw, out.NextCursor = kw[:q.Limit], ptr(strconv.Itoa(q.Offset+q.Limit))
		}
		out.Items = kw
		if q.Mode == "semantic" || !s.oeConfigured() {
			out.OE = s.oeStateQuiet()
		}
		return out, nil
	}
	hits, st, herr := s.oeIdeaHits(ctx, text, 50)
	out.OE = st
	if herr != nil {
		// Keyword still answers; the response says OE didn't.
		if len(kw) > q.Limit+q.Offset {
			out.NextCursor = ptr(strconv.Itoa(q.Offset + q.Limit))
		}
		out.Items = page(kw, q.Offset, q.Limit)
		return out, nil
	}
	out.Index = "postgres+optimal_engine"
	fused := map[uuid.UUID]float64{}
	by := map[uuid.UUID]Idea{}
	for i, it := range kw {
		fused[it.ID] += 1 / (rrfK + float64(i+1))
		by[it.ID] = it
	}
	var extra []uuid.UUID
	for i, h := range hits {
		fused[h.id] += 1 / (rrfK + float64(i+1))
		if _, ok := by[h.id]; !ok {
			extra = append(extra, h.id)
		}
	}
	if len(extra) > 0 {
		err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			rows, err := all[Idea](ctx, tx, `SELECT `+ideaCols+` FROM fos_studio_ideas i WHERE i.id = ANY($1)`+ideaFilter,
				extra, q.Archived, tagArg, q.Pillar, q.Unscheduled, q.Made)
			for _, r := range rows {
				by[r.ID] = r
			}
			return err
		})
		if err != nil {
			return out, err
		}
	}
	ids := make([]uuid.UUID, 0, len(by))
	for id := range by {
		ids = append(ids, id)
	}
	sort.SliceStable(ids, func(a, b int) bool {
		if fused[ids[a]] != fused[ids[b]] {
			return fused[ids[a]] > fused[ids[b]]
		}
		return by[ids[a]].CreatedAt.After(by[ids[b]].CreatedAt)
	})
	all := make([]Idea, 0, len(ids))
	for _, id := range ids {
		it := by[id]
		sc := fused[id]
		it.Score = &sc
		all = append(all, it)
	}
	if len(all) > q.Offset+q.Limit {
		out.NextCursor = ptr(strconv.Itoa(q.Offset + q.Limit))
	}
	out.Items = page(all, q.Offset, q.Limit)
	return out, nil
}

func page[T any](xs []T, off, limit int) []T {
	if off >= len(xs) {
		return []T{}
	}
	end := off + limit
	if end > len(xs) {
		end = len(xs)
	}
	return xs[off:end]
}

type oeIdeaHit struct {
	id    uuid.UUID
	score float64
}

func (s *Service) oeConfigured() bool {
	l := links.From(s.d)
	o := oe.From(s.d)
	return l != nil && o != nil && o.Configured()
}

// oeStateQuiet reports OE's state without calling it: not configured, or
// nothing (keyword mode doesn't ask OE, so it claims nothing about it).
func (s *Service) oeStateQuiet() *IdeaOEState {
	if !s.oeConfigured() {
		return &IdeaOEState{State: "not_configured", Setup: ptr(oeSetupHref)}
	}
	return nil
}

// oeIdeaHits asks OptimalEngine (hybrid) and maps its hits back to ideas by
// source_id studio:idea:<uuid>, else the [idea <uuid>] line in the text.
func (s *Service) oeIdeaHits(ctx context.Context, q string, limit int) ([]oeIdeaHit, *IdeaOEState, error) {
	if !s.oeConfigured() {
		return nil, &IdeaOEState{State: "not_configured", Setup: ptr(oeSetupHref)}, platform.NotConfigured("OptimalEngine", oeSetupHref)
	}
	api, ws, err := links.From(s.d).OE(ctx)
	if err != nil {
		pe := platform.AsError(err)
		if pe.Code == "not_configured" {
			return nil, &IdeaOEState{State: "not_configured", Setup: ptr(oeSetupHref)}, err
		}
		return nil, &IdeaOEState{State: "error", Error: ptr(clip(pe.Message, 300))}, err
	}
	res, err := api.Search(ctx, ws, oe.SearchQuery{Q: q, Limit: limit, Mode: "hybrid"})
	if err != nil {
		return nil, &IdeaOEState{State: "error", Error: ptr(clip(err.Error(), 300))}, err
	}
	out := []oeIdeaHit{}
	seen := map[uuid.UUID]bool{}
	for _, h := range res.Results {
		id, ok := ideaFromHit(h)
		if !ok || seen[id] {
			continue
		}
		seen[id] = true
		sc := 0.0
		if h.Score != nil {
			sc = *h.Score
		}
		out = append(out, oeIdeaHit{id: id, score: sc})
	}
	return out, &IdeaOEState{State: "live"}, nil
}

func ideaFromHit(h oe.Hit) (uuid.UUID, bool) {
	if src := metadataSource(h); strings.HasPrefix(src, "studio:idea:") {
		if id, err := uuid.Parse(strings.TrimPrefix(src, "studio:idea:")); err == nil {
			return id, true
		}
	}
	if m := ideaMarker.FindStringSubmatch(h.Content + " " + h.L0Abstract); m != nil {
		if id, err := uuid.Parse(m[1]); err == nil {
			return id, true
		}
	}
	return uuid.Nil, false
}

// ---- the OE mirror (W09-14) ----

// ideaOEText is the document OptimalEngine indexes for an idea; its sha
// decides whether the idea needs ingesting again.
const ideaOEText = `'[idea ' || i.id::text || E']\n' || i.title || E'\n' || i.hook || E'\n' || i.body || E'\n' || i.notes ||
	CASE WHEN cardinality(i.tags) > 0 THEN E'\nTags: ' || array_to_string(i.tags, ', ') ELSE '' END ||
	CASE WHEN i.pillar IS NOT NULL THEN E'\nPillar: ' || i.pillar ELSE '' END`

// SyncIdeasOE keeps fos_studio_idea_oe in step (run by the sweep): ideas
// whose content changed are ingested with Genre idea, Node studio/ideas and
// SourceID studio:idea:<uuid>; archived and merged ideas leave the mirror
// (OptimalEngine has no delete, so semantic search also drops their hits).
// OE down marks rows failed with the real error and blocks nothing.
func (s *Service) SyncIdeasOE(ctx context.Context) (int, error) {
	if !s.oeConfigured() {
		return 0, nil
	}
	ws, _ := ScopeWS(ctx)
	type row struct {
		ID    uuid.UUID `json:"id"`
		Title string    `json:"title"`
		Text  string    `json:"text"`
		SHA   string    `json:"sha"`
	}
	var todo []row
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_idea_oe o USING fos_studio_ideas i WHERE i.id = o.idea_id AND (i.archived OR i.merged_into IS NOT NULL)`); err != nil {
			return err
		}
		var err error
		todo, err = all[row](ctx, tx, `SELECT x.id, x.title, x.text, encode(sha256(convert_to(x.text, 'UTF8')), 'hex') AS sha FROM (
			SELECT i.id, i.title, `+ideaOEText+` AS text, i.updated_at FROM fos_studio_ideas i WHERE NOT i.archived AND i.merged_into IS NULL) x
			LEFT JOIN fos_studio_idea_oe o ON o.idea_id = x.id
			WHERE o.idea_id IS NULL OR o.state <> 'ingested' OR o.content_sha <> encode(sha256(convert_to(x.text, 'UTF8')), 'hex')
			ORDER BY x.updated_at LIMIT 50`)
		if err != nil {
			return err
		}
		for _, r := range todo {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_oe (workspace_id, idea_id, content_sha, state) VALUES ($1, $2, $3, 'pending')
				ON CONFLICT (workspace_id, idea_id) DO UPDATE SET content_sha = EXCLUDED.content_sha, state = 'pending'`, ws, r.ID, r.SHA); err != nil {
				return err
			}
		}
		return nil
	}); err != nil || len(todo) == 0 {
		return 0, err
	}
	api, oeWS, err := links.From(s.d).OE(ctx)
	if err != nil {
		msg := platform.AsError(err).Message
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE fos_studio_idea_oe SET state = 'failed', error = left($1, 500) WHERE state = 'pending'`, msg)
			return err
		})
		return 0, nil
	}
	sent := 0
	for _, r := range todo {
		res, ierr := api.Ingest(ctx, oeWS, oe.IngestInput{Title: r.Title, Node: ideaOENode, Genre: "idea", SourceID: "studio:idea:" + r.ID.String(), Text: r.Text})
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			if ierr != nil {
				_, err := tx.Exec(ctx, `UPDATE fos_studio_idea_oe SET state = 'failed', error = left($2, 500) WHERE idea_id = $1`, r.ID, ierr.Error())
				return err
			}
			_, err := tx.Exec(ctx, `UPDATE fos_studio_idea_oe SET state = 'ingested', oe_signal_id = $2, ingested_at = $3, error = NULL WHERE idea_id = $1 AND content_sha = $4`,
				r.ID, res.SignalID, s.now(), r.SHA)
			return err
		}); err != nil {
			return sent, err
		}
		if ierr == nil {
			sent++
		}
	}
	return sent, nil
}

// ---- merge, reuse (W09-15, W09-16) ----

type mergeUndo struct {
	Survivor    uuid.UUID       `json:"survivor"`
	Merged      uuid.UUID       `json:"merged"`
	NotesBefore string          `json:"notes_before"`
	EditSet     bool            `json:"edit_set"`
	Moved       []IdeaLinkInput `json:"moved"`
	MovedEntry  *uuid.UUID      `json:"moved_entry"`
	MovedEdits  []uuid.UUID     `json:"moved_edits"`
}

// MergeIdea merges two ideas (W09-15): the older one is kept, the newer
// one's hook and body are appended to its notes, its links, calendar place
// and edits move over, and it points at the survivor (merged_into). Notes
// that would pass 4,000 characters are a 409 merge_too_long naming the
// field; nothing is cut. Undo runs within 10 minutes (fos_studio_actions).
func (s *Service) MergeIdea(ctx context.Context, id, into uuid.UUID) (IdeaMerged, error) {
	if id == into {
		return IdeaMerged{}, platform.BadRequest("same_idea", "An idea can't merge into itself.")
	}
	ws, _ := ScopeWS(ctx)
	a := actorFrom(ctx)
	var u mergeUndo
	var kept Idea
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT 1 FROM fos_studio_ideas WHERE id = ANY($1) ORDER BY id FOR UPDATE`, []uuid.UUID{id, into}); err != nil {
			return err
		}
		x, err := getIdea(ctx, tx, id)
		if err != nil {
			return err
		}
		y, err := getIdea(ctx, tx, into)
		if err != nil {
			return platform.BadRequest("unknown_idea", "The idea to merge into doesn't exist.")
		}
		if x.MergedInto != nil || y.MergedInto != nil {
			return platform.Conflict("already_merged", "One of these ideas was already merged.")
		}
		older, newer := x, y
		if y.CreatedAt.Before(x.CreatedAt) || (y.CreatedAt.Equal(x.CreatedAt) && y.ID.String() < x.ID.String()) {
			older, newer = y, x
		}
		add := "Merged from \"" + newer.Title + "\"."
		if strings.TrimSpace(newer.Hook) != "" {
			add += "\nHook: " + newer.Hook
		}
		if strings.TrimSpace(newer.Body) != "" {
			add += "\n" + newer.Body
		}
		notes := add
		if strings.TrimSpace(older.Notes) != "" {
			notes = older.Notes + "\n\n" + add
		}
		if n := len([]rune(notes)); n > maxIdeaNotes {
			return &platform.Error{Status: 409, Code: "merge_too_long", Message: fmt.Sprintf("The merged notes would be %d characters, over the %d limit. Shorten one idea first.", n, maxIdeaNotes),
				Detail: map[string]any{"field": "notes", "length": n, "limit": maxIdeaNotes}}
		}
		u = mergeUndo{Survivor: older.ID, Merged: newer.ID, NotesBefore: older.Notes}
		moved, err := all[IdeaLinkInput](ctx, tx, `SELECT kind, ref, role FROM fos_studio_idea_links l WHERE l.idea_id = $1
			AND NOT EXISTS (SELECT 1 FROM fos_studio_idea_links k WHERE k.idea_id = $2 AND k.kind = l.kind AND k.ref = l.ref AND k.role = l.role)`, newer.ID, older.ID)
		if err != nil {
			return err
		}
		u.Moved = moved
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_idea_links l SET idea_id = $2 WHERE l.idea_id = $1
			AND NOT EXISTS (SELECT 1 FROM fos_studio_idea_links k WHERE k.idea_id = $2 AND k.kind = l.kind AND k.ref = l.ref AND k.role = l.role)`, newer.ID, older.ID); err != nil {
			return mapPgErr(err)
		}
		if err := addLink(ctx, tx, ws, older.ID, IdeaLinkInput{Kind: "idea", Ref: newer.ID.String(), Role: "related"}, a.UserID); err != nil {
			return err
		}
		if newer.EditID != nil && older.EditID == nil {
			u.EditSet = true
		}
		if entry, ok, err := maybe[struct {
			ID uuid.UUID `json:"id"`
		}](ctx, tx, `SELECT id FROM fos_studio_entries WHERE idea_id = $1 AND NOT EXISTS (SELECT 1 FROM fos_studio_entries WHERE idea_id = $2)`, newer.ID, older.ID); err != nil {
			return err
		} else if ok {
			u.MovedEntry = &entry.ID
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_entries SET idea_id = $2 WHERE id = $1`, entry.ID, older.ID); err != nil {
				return mapPgErr(err)
			}
		}
		var edits []uuid.UUID
		rows, err := tx.Query(ctx, `UPDATE fos_studio_edits SET idea_id = $2 WHERE idea_id = $1 RETURNING id`, newer.ID, older.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var e uuid.UUID
			if err := rows.Scan(&e); err != nil {
				rows.Close()
				return err
			}
			edits = append(edits, e)
		}
		rows.Close()
		u.MovedEdits = edits
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET notes = $2, edit_id = coalesce(edit_id, $3), used_count = used_count + $4,
			last_used_at = GREATEST(last_used_at, $5) WHERE id = $1`, older.ID, notes, newer.EditID, newer.UsedCount, newer.LastUsedAt); err != nil {
			return mapPgErr(err)
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET merged_into = $2 WHERE id = $1`, newer.ID, older.ID); err != nil {
			return mapPgErr(err)
		}
		if kept, err = getIdea(ctx, tx, older.ID); err != nil {
			return err
		}
		return s.event(ctx, tx, "idea.saved", "idea", older.ID.String(), "Ideas merged into "+clip(older.Title, 200), map[string]any{"idea_id": older.ID, "merged": newer.ID})
	})
	if err != nil {
		return IdeaMerged{}, err
	}
	t := studioTool{Name: "studio_merge_ideas", Tier: T1, Class: write}
	o := toolOut{Summary: "Ideas merged into " + kept.Title + ".", Result: map[string]any{"idea_id": kept.ID, "merged": u.Merged},
		Targets: []Ref{{Kind: "idea", ID: kept.ID.String()}, {Kind: "idea", ID: u.Merged.String()}},
		Undo:    &undoSpec{Tool: "studio_merge_ideas", Args: map[string]any{"merge": u}}}
	act, _ := s.recordAction(ctx, t, toolCall{Args: jsonOf(map[string]any{"id": id, "into": into}), Via: "card"}, o, true)
	if act == nil || act.UndoUntil == nil {
		return IdeaMerged{}, platform.Internal(errors.New("the merge's undo row wasn't written"))
	}
	return IdeaMerged{Idea: kept, Merged: u.Merged, ActionID: act.ID, UndoUntil: *act.UndoUntil}, nil
}

func (s *Service) undoMerge(ctx context.Context, raw any) error {
	var u mergeUndo
	if err := json.Unmarshal(jsonOf(raw), &u); err != nil || u.Survivor == uuid.Nil {
		return platform.Conflict("undo_blocked", "That merge can't be undone.")
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		m, err := getIdea(ctx, tx, u.Merged)
		if err != nil || m.MergedInto == nil || *m.MergedInto != u.Survivor {
			return platform.Conflict("undo_blocked", "The merged idea changed since.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET merged_into = NULL WHERE id = $1`, u.Merged); err != nil {
			return err
		}
		for _, l := range u.Moved {
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_idea_links SET idea_id = $2 WHERE idea_id = $1 AND kind = $3 AND ref = $4 AND role = $5`,
				u.Survivor, u.Merged, l.Kind, l.Ref, l.Role); err != nil {
				return mapPgErr(err)
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = 'idea' AND ref = $2 AND role = 'related'`, u.Survivor, u.Merged.String()); err != nil {
			return err
		}
		if u.MovedEntry != nil {
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_entries SET idea_id = $2 WHERE id = $1 AND idea_id = $3`, *u.MovedEntry, u.Merged, u.Survivor); err != nil {
				return mapPgErr(err)
			}
		}
		if len(u.MovedEdits) > 0 {
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_edits SET idea_id = $2 WHERE id = ANY($1) AND idea_id = $3`, u.MovedEdits, u.Merged, u.Survivor); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET notes = $2, edit_id = CASE WHEN $3 THEN NULL ELSE edit_id END,
			used_count = GREATEST(used_count - $4, 0) WHERE id = $1`, u.Survivor, u.NotesBefore, u.EditSet, m.UsedCount); err != nil {
			return mapPgErr(err)
		}
		return s.event(ctx, tx, "idea.saved", "idea", u.Survivor.String(), "A merge was undone.", map[string]any{"idea_id": u.Survivor, "unmerged": u.Merged})
	})
}

// AgainIdea is Make again (W09-16): a new idea from the original's words,
// with a reused link back to it; the original's reuse rank goes up.
func (s *Service) AgainIdea(ctx context.Context, id uuid.UUID) (Idea, error) {
	ws, _ := ScopeWS(ctx)
	a := actorFrom(ctx)
	var v Idea
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		orig, err := getIdea(ctx, tx, id)
		if err != nil {
			return err
		}
		if orig.MergedInto != nil {
			if orig, err = getIdea(ctx, tx, *orig.MergedInto); err != nil {
				return err
			}
		}
		nid := uuid.New()
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_ideas (id, workspace_id, title, pillar, hook, body, format, cta, tam, type, length_s, platforms,
			notes, tags, source, captured_from, created_by)
			SELECT $2, $3, title, pillar, hook, body, format, cta, tam, type, length_s, platforms, notes, tags, 'manual',
				jsonb_build_object('kind', 'idea', 'id', id::text), nullif($4, '') FROM fos_studio_ideas WHERE id = $1`, orig.ID, nid, ws, a.UserID); err != nil {
			return mapPgErr(err)
		}
		if err := addLink(ctx, tx, ws, nid, IdeaLinkInput{Kind: "idea", Ref: orig.ID.String(), Role: "reused"}, a.UserID); err != nil {
			return err
		}
		if err := bumpUsed(ctx, tx, orig.ID, s.now()); err != nil {
			return err
		}
		if v, err = getIdea(ctx, tx, nid); err != nil {
			return err
		}
		return s.event(ctx, tx, "idea.saved", "idea", nid.String(), "Made again: "+clip(orig.Title, 200), map[string]any{"idea_id": nid, "from": orig.ID})
	})
	return v, err
}

// ---- handlers ----

func ideaQueryOf(c *gin.Context) IdeaQuery {
	q := IdeaQuery{Q: c.Query("q"), Pillar: c.Query("pillar"), Unscheduled: qbool(c, "unscheduled"), Made: qbool(c, "made"),
		Archived: qbool(c, "archived"), Mode: c.Query("mode"), Limit: qint(c, "limit", 50, 200)}
	for _, t := range strings.Split(c.Query("tags"), ",") {
		if strings.TrimSpace(t) != "" {
			q.Tags = append(q.Tags, t)
		}
	}
	q.Offset, _ = strconv.Atoi(c.Query("cursor"))
	if q.Offset < 0 {
		q.Offset = 0
	}
	return q
}

func (s *Service) hIdeas(c *gin.Context) {
	v, err := s.SearchIdeas(ctxOf(c), ideaQueryOf(c))
	out(c, 200, v, err)
}

func (s *Service) hIdeaCreate(c *gin.Context) {
	in, ok := body[IdeaInput](c)
	if !ok {
		return
	}
	v, err := s.CaptureIdea(ctxOf(c), in, capture{})
	out(c, 201, v, err)
}

func (s *Service) hIdeaMerge(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[MergeBody](c)
	if !ok {
		return
	}
	if in.Into == uuid.Nil {
		platform.Fail(c, platform.BadRequest("invalid_into", "into names the idea to merge with."))
		return
	}
	v, err := s.MergeIdea(ctxOf(c), id, in.Into)
	out(c, 200, v, err)
}

func (s *Service) hIdeaAgain(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.AgainIdea(ctxOf(c), id)
	out(c, 201, IdeaAgain{Idea: v}, err)
}

func (s *Service) hIdeaLinks(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.IdeaLinks(ctxOf(c), id)
	out(c, 200, List[IdeaLink]{Items: v}, err)
}

func (s *Service) hIdeaLinkAdd(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[IdeaLinkInput](c)
	if !ok {
		return
	}
	ctx := ctxOf(c)
	ws, _ := ScopeWS(ctx)
	var v IdeaLink
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := addLink(ctx, tx, ws, id, in, actorFrom(ctx).UserID); err != nil {
			return err
		}
		if in.Kind == "edit" && in.Role == "made" {
			if err := bumpUsed(ctx, tx, id, s.now()); err != nil {
				return err
			}
		}
		var err error
		v, err = one[IdeaLink](ctx, tx, linkSelect+` WHERE l.idea_id = $1 AND l.kind = $2 AND l.ref = $3 AND l.role = $4`, id, in.Kind, strings.TrimSpace(in.Ref), in.Role)
		return err
	})
	out(c, 201, v, err)
}

func (s *Service) hIdeaLinkDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	l := IdeaLinkInput{Kind: c.Query("kind"), Ref: c.Query("ref"), Role: c.Query("role")}
	if err := validLink(l); err != nil {
		platform.Fail(c, err)
		return
	}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		n, err := exec(ctx, tx, `DELETE FROM fos_studio_idea_links WHERE idea_id = $1 AND kind = $2 AND ref = $3 AND role = $4`, id, l.Kind, strings.TrimSpace(l.Ref), l.Role)
		if err == nil && n == 0 {
			return platform.NotFound()
		}
		return err
	})
	out(c, 204, nil, err)
}
