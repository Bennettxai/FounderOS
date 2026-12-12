package studio

import (
	"context"
	"encoding/json"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// FootageQuery is a shot search (§6.7 Search).
type FootageQuery struct {
	Q           string
	TimeOfDay   string
	Setting     string
	Energy      string
	Activity    string
	ShotType    string
	Orientation string
	SourceID    *uuid.UUID
	ShootID     *uuid.UUID
	HasSpeech   *bool
	From, To    string
	Semantic    bool
	Limit       int
	Offset      int
	People      *int
	Trip        string
}

var shotMarker = regexp.MustCompile(`\[shot ([0-9a-f-]{36})`)

// rrf fuses ranked lists by reciprocal rank fusion (k = 60).
func rrf(lists ...[]uuid.UUID) map[uuid.UUID]float64 {
	score := map[uuid.UUID]float64{}
	for _, l := range lists {
		for i, id := range l {
			score[id] += 1.0 / float64(60+i+1)
		}
	}
	return score
}

// SearchFootage is GET /footage/search: facets as exact SQL, free text as
// websearch_to_tsquery ranked by ts_rank_cd, OE fused by RRF when asked
// and live; mode says which ran.
func (s *Service) SearchFootage(ctx context.Context, q FootageQuery) (ShotSearch, error) {
	if q.Limit <= 0 || q.Limit > 50 {
		q.Limit = 50
	}
	out := ShotSearch{Items: []ShotHit{}, Mode: "keyword", Suggested: []string{}}
	type row struct {
		ShotHit
		Rank       float64 `json:"rank"`
		Transcript *string `json:"transcript"`
	}
	var rows []row
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = all[row](ctx, tx, `SELECT sh.id AS shot_id, sh.clip_id, c.shoot_id, sh.t_in_ms, sh.t_out_ms, sh.thumb_key, sh.caption, sh.tags,
			sh.time_of_day, sh.setting, s.title AS shoot_title, c.filename, sh.transcript,
			CASE WHEN $1 = '' THEN 0 ELSE ts_rank_cd(sh.search, websearch_to_tsquery('english', $1)) END::float8 AS rank
			FROM fos_studio_shots sh JOIN fos_studio_clips c ON c.id = sh.clip_id LEFT JOIN fos_studio_shoots s ON s.id = c.shoot_id
			WHERE NOT c.ignored
			AND ($1 = '' OR sh.search @@ websearch_to_tsquery('english', $1) OR s.title ILIKE '%' || $1 || '%' OR sh.caption ILIKE '%' || $1 || '%')
			AND ($2 = '' OR sh.time_of_day = $2) AND ($3 = '' OR sh.setting = $3) AND ($4 = '' OR sh.energy = $4)
			AND ($5 = '' OR $5 = ANY(sh.activity)) AND ($6 = '' OR $6 = ANY(sh.shot_type)) AND ($7 = '' OR sh.orientation = $7)
			AND ($8::uuid IS NULL OR c.source_id = $8) AND ($9::uuid IS NULL OR c.shoot_id = $9)
			AND ($10::boolean IS NULL OR (sh.transcript IS NOT NULL) = $10)
			AND ($11 = '' OR coalesce(c.captured_at, c.first_seen_at) >= $11::date) AND ($12 = '' OR coalesce(c.captured_at, c.first_seen_at) < $12::date + 1)
			AND ($13::int IS NULL OR sh.people_count = $13) AND ($14 = '' OR s.title ILIKE '%' || $14 || '%' OR sh.caption ILIKE '%' || $14 || '%')
			ORDER BY rank DESC, c.captured_at DESC NULLS LAST, sh.t_in_ms LIMIT 500`,
			q.Q, q.TimeOfDay, q.Setting, q.Energy, q.Activity, q.ShotType, q.Orientation, q.SourceID, q.ShootID, q.HasSpeech, q.From, q.To, q.People, q.Trip)
		return err
	})
	if err != nil {
		return out, err
	}
	byID := map[uuid.UUID]row{}
	keyword := []uuid.UUID{}
	for _, r := range rows {
		byID[r.ShotID] = r
		keyword = append(keyword, r.ShotID)
	}
	ranked := keyword
	if q.Semantic && q.Q != "" {
		if sem, ok := s.semanticShots(ctx, q.Q); ok {
			out.Mode = "hybrid"
			extra := []uuid.UUID{}
			for _, id := range sem {
				if _, ok := byID[id]; !ok {
					extra = append(extra, id)
				}
			}
			if len(extra) > 0 {
				_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
					more, err := all[row](ctx, tx, `SELECT sh.id AS shot_id, sh.clip_id, c.shoot_id, sh.t_in_ms, sh.t_out_ms, sh.thumb_key, sh.caption, sh.tags,
						sh.time_of_day, sh.setting, s.title AS shoot_title, c.filename, sh.transcript, 0::float8 AS rank
						FROM fos_studio_shots sh JOIN fos_studio_clips c ON c.id = sh.clip_id LEFT JOIN fos_studio_shoots s ON s.id = c.shoot_id
						WHERE sh.id = ANY($1) AND NOT c.ignored`, extra)
					for _, r := range more {
						byID[r.ShotID] = r
					}
					return err
				})
			}
			score := rrf(keyword, sem)
			ranked = []uuid.UUID{}
			for id := range byID {
				ranked = append(ranked, id)
			}
			sort.SliceStable(ranked, func(i, j int) bool {
				if score[ranked[i]] != score[ranked[j]] {
					return score[ranked[i]] > score[ranked[j]]
				}
				return ranked[i].String() < ranked[j].String()
			})
		}
	}
	words := strings.Fields(strings.ToLower(q.Q))
	for facet := range taxonomy {
		for _, v := range taxonomy[facet] {
			for _, w := range words {
				if strings.EqualFold(v, w) {
					out.Suggested = append(out.Suggested, facet+":"+v)
				}
			}
		}
	}
	end := q.Offset + q.Limit
	if end > len(ranked) {
		end = len(ranked)
	}
	for i := q.Offset; i < end; i++ {
		r := byID[ranked[i]]
		h := r.ShotHit
		h.Score = r.Rank
		h.ThumbURL = s.sign(h.ThumbKey)
		h.ThumbKey = nil
		h.EDLClip = EDLClip{Src: h.ClipID.String(), In: float64(h.TInMS) / 1000, Out: float64(h.TOutMS) / 1000}
		if r.Transcript != nil {
			h.TranscriptSnippet = ptr(clip(*r.Transcript, 160))
		}
		h.Why = []string{}
		for _, f := range []struct{ name, v string }{{"time_of_day", q.TimeOfDay}, {"setting", q.Setting}, {"energy", q.Energy}, {"activity", q.Activity}, {"shot_type", q.ShotType}} {
			if f.v != "" {
				h.Why = append(h.Why, f.name+": "+f.v)
			}
		}
		if q.Q != "" {
			h.Why = append(h.Why, "matches \""+q.Q+"\"")
		}
		if h.Tags == nil {
			h.Tags = map[string][]string{}
		}
		out.Items = append(out.Items, h)
	}
	if end < len(ranked) {
		out.NextCursor = ptr(strconv.Itoa(end))
	}
	return out, nil
}

// semanticShots asks OE (mode auto) and maps hits to shots: by source_id
// studio:clip:<id> (fallback: title), and [shot <id>] markers in the text.
func (s *Service) semanticShots(ctx context.Context, q string) ([]uuid.UUID, bool) {
	l := links.From(s.d)
	if l == nil {
		return nil, false
	}
	api, ws, err := l.OE(ctx)
	if err != nil {
		return nil, false
	}
	res, err := api.Search(ctx, ws, oe.SearchQuery{Q: q, Limit: 50, Mode: "auto"})
	if err != nil {
		return nil, false
	}
	out := []uuid.UUID{}
	for _, h := range res.Results {
		for _, m := range shotMarker.FindAllStringSubmatch(h.Content+" "+h.L0Abstract, -1) {
			if id, err := uuid.Parse(m[1]); err == nil {
				out = append(out, id)
			}
		}
		_ = metadataSource(h)
	}
	return out, true
}

func metadataSource(h oe.Hit) string {
	var m map[string]any
	_ = json.Unmarshal(h.Metadata, &m)
	if v, ok := m["source_id"].(string); ok {
		return v
	}
	return ""
}

// SearchPhotos is GET /photos/search.
func (s *Service) SearchPhotos(ctx context.Context, c *gin.Context) (PhotoSearch, error) {
	out := PhotoSearch{Items: []PhotoHit{}, Mode: "keyword"}
	shoot, ok := quuid(c, "shoot_id")
	if !ok {
		return out, errHandled
	}
	limit := qint(c, "limit", 50, 50)
	off, _ := strconv.Atoi(c.Query("cursor"))
	q := c.Query("q")
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out.Items, err = all[PhotoHit](ctx, tx, `SELECT p.id AS photo_id, p.clip_id, p.thumb_key, p.caption, p.tags,
			CASE WHEN $1 = '' THEN 0 ELSE ts_rank_cd(p.search, websearch_to_tsquery('english', $1)) END::float8 AS score
			FROM fos_studio_photos p JOIN fos_studio_clips c ON c.id = p.clip_id
			WHERE NOT c.ignored AND ($1 = '' OR p.search @@ websearch_to_tsquery('english', $1) OR p.caption ILIKE '%' || $1 || '%')
			AND ($2 = '' OR p.time_of_day = $2) AND ($3 = '' OR p.setting = $3) AND ($4::uuid IS NULL OR c.shoot_id = $4)
			AND ($5 = '' OR coalesce(c.captured_at, c.first_seen_at) >= $5::date) AND ($6 = '' OR coalesce(c.captured_at, c.first_seen_at) < $6::date + 1)
			ORDER BY score DESC, c.captured_at DESC NULLS LAST LIMIT $7 OFFSET $8`,
			q, c.Query("time_of_day"), c.Query("setting"), shoot, c.Query("from"), c.Query("to"), limit+1, off)
		return err
	})
	if len(out.Items) > limit {
		out.Items = out.Items[:limit]
		out.NextCursor = ptr(strconv.Itoa(off + limit))
	}
	for i := range out.Items {
		out.Items[i].ThumbURL = s.sign(out.Items[i].ThumbKey)
		out.Items[i].ThumbKey = nil
		if out.Items[i].Tags == nil {
			out.Items[i].Tags = map[string][]string{}
		}
	}
	return out, err
}

// ---- edit search (studio_search_edits, GET /edits/search) ----

// EditQuery is an edit search.
type EditQuery struct {
	Q                    string
	Stages               []string // display stages: raw, in_progress, review, finished, posted
	Format               string
	StyleID, ShootID     *uuid.UUID
	DueFrom, DueTo       string
	PostedFrom, PostedTo string
	Limit                int
	Offset               int
	IncludeAside         bool
}

// SearchEdits ranks edits by name similarity (pg_trgm) and shoot titles;
// "raw" adds shoots without an edit.
func (s *Service) SearchEdits(ctx context.Context, q EditQuery) ([]EditSearchItem, *string, error) {
	a := actorFrom(ctx)
	if q.Limit <= 0 || q.Limit > 50 {
		q.Limit = 50
	}
	want := map[string]bool{}
	for _, st := range q.Stages {
		want[st] = true
	}
	items := []EditSearchItem{}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		es, err := editsWhere(ctx, tx, `e.kind = 'video' AND ($1 OR NOT e.set_aside)
			AND ($2 = '' OR e.name ILIKE '%' || $2 || '%' OR similarity(e.name, $2) > 0.2
				OR EXISTS (SELECT 1 FROM fos_studio_edit_shoots es JOIN fos_studio_shoots sh ON sh.id = es.shoot_id WHERE es.edit_id = e.id AND sh.title ILIKE '%' || $2 || '%'))
			AND ($3 = '' OR e.format = $3) AND ($4::uuid IS NULL OR e.style_id = $4)
			AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM fos_studio_edit_shoots es WHERE es.edit_id = e.id AND es.shoot_id = $5))
			AND ($6 = '' OR e.due_on >= $6::date) AND ($7 = '' OR e.due_on <= $7::date)
			AND ($8 = '' OR EXISTS (SELECT 1 FROM fos_studio_posts p WHERE p.edit_id = e.id AND p.posted_on >= $8::date))
			AND ($9 = '' OR EXISTS (SELECT 1 FROM fos_studio_posts p WHERE p.edit_id = e.id AND p.posted_on <= $9::date))
			AND ($10 = '' OR e.owner_user_id = $10 OR e.handoff_user_id = $10)
			ORDER BY CASE WHEN $2 = '' THEN 0 ELSE similarity(e.name, $2) END DESC, e.stage_changed_at DESC LIMIT 400`,
			q.IncludeAside, q.Q, q.Format, q.StyleID, q.ShootID, q.DueFrom, q.DueTo, q.PostedFrom, q.PostedTo, memberFilter(a))
		if err != nil {
			return err
		}
		for _, e := range es {
			if len(want) > 0 && !want[e.DisplayStage] {
				continue
			}
			it := EditSearchItem{Kind: "edit", ID: e.ID, Name: e.Name, Stage: e.DisplayStage, Version: e.LatestVersion, OpenNotes: e.OpenNotes,
				DueOn: e.DueOn, PosterKey: e.PosterKey, PreviewKey: e.PreviewKey, Why: []string{}}
			if q.Q != "" {
				it.Score = trigram(e.Name, q.Q)
				it.Why = append(it.Why, "name or shoot matches \""+q.Q+"\"")
			}
			if len(want) > 0 {
				it.Why = append(it.Why, "stage "+e.DisplayStage)
			}
			items = append(items, it)
		}
		if want["raw"] {
			shoots, err := all[Shoot](ctx, tx, shootSelect+` WHERE NOT s.ignored AND NOT EXISTS (SELECT 1 FROM fos_studio_edit_shoots es WHERE es.shoot_id = s.id)
				AND ($1 = '' OR s.title ILIKE '%' || $1 || '%') AND ($2 = '' OR s.assignee_user_id = $2) ORDER BY s.shot_on DESC NULLS LAST LIMIT 200`, q.Q, memberFilter(a))
			if err != nil {
				return err
			}
			for _, sh := range shoots {
				items = append(items, EditSearchItem{Kind: "shoot", ID: sh.ID, Name: sh.Title, Stage: "raw", PosterKey: sh.PosterKey, Why: []string{"a shoot with no edit yet"}})
			}
		}
		return nil
	})
	if q.Q != "" {
		sort.SliceStable(items, func(i, j int) bool { return items[i].Score > items[j].Score })
	}
	var next *string
	end := q.Offset + q.Limit
	if end < len(items) {
		next = ptr(strconv.Itoa(end))
	} else {
		end = len(items)
	}
	if q.Offset > len(items) {
		q.Offset = len(items)
	}
	page := items[q.Offset:end]
	for i := range page {
		page[i].PosterURL, page[i].PreviewURL = s.sign(page[i].PosterKey), s.sign(page[i].PreviewKey)
		page[i].PosterKey, page[i].PreviewKey = nil, nil
	}
	return page, next, err
}

// trigram is a cheap similarity for ranking in Go (Postgres ranks first).
func trigram(a, b string) float64 {
	grams := func(s string) map[string]bool {
		s = "  " + strings.ToLower(s) + " "
		m := map[string]bool{}
		r := []rune(s)
		for i := 0; i+3 <= len(r); i++ {
			m[string(r[i:i+3])] = true
		}
		return m
	}
	ga, gb := grams(a), grams(b)
	inter := 0
	for g := range ga {
		if gb[g] {
			inter++
		}
	}
	union := len(ga) + len(gb) - inter
	if union == 0 {
		return 0
	}
	return float64(inter) / float64(union)
}

// ---- handlers ----

func footageQueryFrom(c *gin.Context) (FootageQuery, bool) {
	q := FootageQuery{Q: strings.TrimSpace(c.Query("q")), TimeOfDay: c.Query("time_of_day"), Setting: c.Query("setting"), Energy: c.Query("energy"),
		Activity: c.Query("activity"), ShotType: c.Query("shot_type"), Orientation: c.Query("orientation"), HasSpeech: qbool(c, "has_speech"),
		From: c.Query("from"), To: c.Query("to"), Semantic: c.Query("semantic") == "1", Limit: qint(c, "limit", 50, 50)}
	q.Offset, _ = strconv.Atoi(c.Query("cursor"))
	var ok bool
	if q.SourceID, ok = quuid(c, "source_id"); !ok {
		return q, false
	}
	if q.ShootID, ok = quuid(c, "shoot_id"); !ok {
		return q, false
	}
	return q, true
}

func (s *Service) hFootageSearch(c *gin.Context) {
	q, ok := footageQueryFrom(c)
	if !ok {
		return
	}
	v, err := s.SearchFootage(ctxOf(c), q)
	out(c, 200, v, err)
}

func (s *Service) hPhotoSearch(c *gin.Context) {
	v, err := s.SearchPhotos(ctxOf(c), c)
	if err == errHandled {
		return
	}
	out(c, 200, v, err)
}

func (s *Service) hShot(c *gin.Context) {
	id, _ := pid(c, "id")
	var v ShotDetail
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		sh, err := one[Shot](ctx, tx, shotSelect+` WHERE id = $1`, id)
		if err != nil {
			return err
		}
		v.KeyframeURLs = []string{}
		for _, k := range sh.KeyframeKeys {
			if u := s.sign(&k); u != nil {
				v.KeyframeURLs = append(v.KeyframeURLs, *u)
			}
		}
		sh.ThumbURL = s.sign(sh.ThumbKey)
		sh.ThumbKey, sh.KeyframeKeys = nil, nil
		v.Shot, v.TagSources, v.Transcript = sh, sh.TagSources, sh.Transcript
		if v.Clip, err = s.getClip(ctx, tx, sh.ClipID); err != nil {
			return err
		}
		v.ClipURL = v.Clip.URL
		v.Neighbours, err = all[Shot](ctx, tx, shotSelect+` WHERE clip_id = $1 AND id <> $2 ORDER BY abs(t_in_ms - $3) LIMIT 6`, sh.ClipID, id, sh.TInMS)
		for i := range v.Neighbours {
			v.Neighbours[i].ThumbURL = s.sign(v.Neighbours[i].ThumbKey)
			v.Neighbours[i].ThumbKey, v.Neighbours[i].KeyframeKeys = nil, nil
		}
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hPhoto(c *gin.Context) {
	id, _ := pid(c, "id")
	var v PhotoDetail
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		ph, err := one[struct {
			PhotoHit
			TagSources json.RawMessage `json:"tag_sources"`
		}](ctx, tx, `SELECT id AS photo_id, clip_id, thumb_key, caption, tags, tag_sources FROM fos_studio_photos WHERE id = $1`, id)
		if err != nil {
			return err
		}
		c, err := s.getClip(ctx, tx, ph.ClipID)
		if err != nil {
			return err
		}
		ph.ThumbURL = s.sign(ph.ThumbKey)
		ph.ThumbKey = nil
		v = PhotoDetail{Photo: ph.PhotoHit, URL: c.URL, TagSources: ph.TagSources}
		return nil
	})
	out(c, 200, v, err)
}

func (s *Service) hEditSearch(c *gin.Context) {
	q := EditQuery{Q: strings.TrimSpace(c.Query("q")), Format: c.Query("format"), DueFrom: c.Query("due_from"), DueTo: c.Query("due_to"),
		PostedFrom: c.Query("posted_from"), PostedTo: c.Query("posted_to"), Limit: qint(c, "limit", 50, 50)}
	if st := c.Query("stage"); st != "" {
		q.Stages = strings.Split(st, ",")
	}
	q.Offset, _ = strconv.Atoi(c.Query("cursor"))
	var ok bool
	if q.StyleID, ok = quuid(c, "style_id"); !ok {
		return
	}
	if q.ShootID, ok = quuid(c, "shoot_id"); !ok {
		return
	}
	items, next, err := s.SearchEdits(ctxOf(c), q)
	out(c, 200, List[EditSearchItem]{Items: items, NextCursor: next}, err)
}

var _ = platform.NotFound
