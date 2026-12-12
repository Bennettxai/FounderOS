package studio

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

//go:embed taxonomy.json
var taxonomyJSON []byte

// Taxonomy is the footage vocabulary (taxonomy.json).
type Taxonomy map[string][]string

var taxonomy = func() Taxonomy {
	var raw map[string]any
	if err := json.Unmarshal(taxonomyJSON, &raw); err != nil {
		panic("studio: taxonomy.json: " + err.Error())
	}
	t := Taxonomy{}
	for k, v := range raw {
		if arr, ok := v.([]any); ok {
			for _, x := range arr {
				t[k] = append(t[k], fmt.Sprint(x))
			}
		}
	}
	return t
}()

// TaxonomyValues returns a facet's allowed values.
func TaxonomyValues(facet string) []string { return taxonomy[facet] }

func inTaxonomy(facet, v string) (string, bool) {
	for _, x := range taxonomy[facet] {
		if strings.EqualFold(x, strings.TrimSpace(v)) {
			return x, true
		}
	}
	return "", false
}

// TagResult is the model's answer for one shot (§6.7).
type TagResult struct {
	ShotID      uuid.UUID `json:"shot_id"`
	Caption     string    `json:"caption"`
	Activity    []string  `json:"activity"`
	Setting     string    `json:"setting"`
	TimeOfDay   string    `json:"time_of_day"`
	ShotType    []string  `json:"shot_type"`
	PeopleCount *int      `json:"people_count"`
	Energy      string    `json:"energy"`
	Quality     []string  `json:"quality"`
	Suggested   []string  `json:"suggested"`
	Unclear     bool      `json:"unclear"`
}

// Tagger tags a batch of shots (at most 4 sheets, 36 shots, a call).
type Tagger interface {
	Tag(ctx context.Context, shots []Shot, retry bool) ([]TagResult, error)
}

// SetTagger replaces the tagger (tests use a fixture tagger).
func (s *Service) SetTagger(t Tagger) { s.tagger = t }

// llmTagger runs llm.Run with the cheap role: the batch's contact sheets
// (sheet_keys) go as image blocks before a text list of the shots, their
// times, transcripts and where each sits on a sheet. A sheet that can't be
// read is left out, and its shots are tagged from the text alone.
type llmTagger struct{ s *Service }

// tagTool is the tagging call's structured output: the model records every
// shot's tags through this one tool, whose input is checked strictly.
const tagTool = "record_shot_tags"

var tagSchema = func() map[string]any {
	str := map[string]any{"type": "string"}
	enum := func(facet string) map[string]any { return map[string]any{"type": "string", "enum": taxonomy[facet]} }
	list := func(facet string) map[string]any { return map[string]any{"type": "array", "items": enum(facet)} }
	shot := map[string]any{"type": "object", "additionalProperties": false,
		"required": []string{"shot_id", "caption", "activity", "setting", "time_of_day", "shot_type", "people_count", "energy", "quality", "suggested", "unclear"},
		"properties": map[string]any{
			"shot_id": str, "caption": map[string]any{"type": "string", "description": "At most 15 words: who, what, where; no quality adjectives."},
			"activity": list("activity"), "setting": enum("setting"), "time_of_day": enum("time_of_day"), "shot_type": list("shot_type"),
			"people_count": map[string]any{"type": "integer", "minimum": 0}, "energy": enum("energy"), "quality": list("quality"),
			"suggested": map[string]any{"type": "array", "items": str, "description": "facet:value for anything off the lists"},
			"unclear":   map[string]any{"type": "boolean"},
		}}
	return map[string]any{"type": "object", "additionalProperties": false, "required": []string{"shots"},
		"properties": map[string]any{"shots": map[string]any{"type": "array", "items": shot}}}
}()

// errTagsUnreadable parks a clip when the model's tags can't be used.
func errTagsUnreadable(why string, cause error) error {
	return &platform.Error{Status: http.StatusBadGateway, Code: "tags_unreadable", Message: "The model's tags weren't readable (" + why + "), so the shots stay untagged.", Cause: cause}
}

// parseTags reads the tool input strictly: no unknown fields, and every
// result names a shot of the batch.
func parseTags(raw json.RawMessage, batch []Shot) ([]TagResult, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var in struct {
		Shots []TagResult `json:"shots"`
	}
	if err := dec.Decode(&in); err != nil {
		return nil, errTagsUnreadable("not the tag shape", err)
	}
	want := map[uuid.UUID]bool{}
	for _, sh := range batch {
		want[sh.ID] = true
	}
	if len(in.Shots) == 0 {
		return nil, errTagsUnreadable("no shots", nil)
	}
	for _, r := range in.Shots {
		if !want[r.ShotID] {
			return nil, errTagsUnreadable("a shot that isn't in the batch", fmt.Errorf("shot %s", r.ShotID))
		}
	}
	return in.Shots, nil
}

func (t llmTagger) Tag(ctx context.Context, shots []Shot, retry bool) ([]TagResult, error) {
	l := llm.From(t.s.d)
	if l == nil || l.ProviderFor(ctx) == "" {
		return nil, platform.NotConfigured("The model", "/connections#llm")
	}
	sheets, where := t.sheetsFor(ctx, l, shots)
	var b strings.Builder
	b.WriteString("Tag each shot below, then call " + tagTool + " once with every shot. Use only the listed values; put anything else in suggested as facet:value. Mark a shot unclear when you can't tell.\n")
	if len(sheets) > 0 {
		b.WriteString("The images are the clip's contact sheets: keyframes of 9 shots a sheet in a 3x3 grid, read left to right, top to bottom. A shot line names its sheet and cell.\n")
	}
	b.WriteString("Shots:\n")
	for _, sh := range shots {
		cell := ""
		if w, ok := where[sh.ID]; ok {
			cell = fmt.Sprintf(" [sheet %d cell %d]", w[0], w[1])
		}
		fmt.Fprintf(&b, "- %s %s-%s%s %s\n", sh.ID, msClock(sh.TInMS), msClock(sh.TOutMS), cell, deref(sh.Transcript))
	}
	content := append(sheets, llm.Block{Type: llm.BlockText, Text: b.String()})
	var recorded json.RawMessage
	tool := llm.Tool{Name: tagTool, Description: "Record the tags for every shot in this batch.", Schema: tagSchema, Class: platform.ClassRead,
		Run: func(_ context.Context, in json.RawMessage) (string, error) {
			if recorded == nil {
				recorded = append(json.RawMessage(nil), in...)
			}
			return "Recorded.", nil
		}}
	if _, err := l.Run(ctx, llm.Request{Role: llm.RoleCheap, MaxSteps: 2, Messages: []llm.Message{{Role: "user", Content: content}},
		Tools: []llm.Tool{tool}, Source: llm.Source{Module: Module}}); err != nil {
		return nil, err
	}
	if recorded == nil {
		return nil, errTagsUnreadable("the model recorded none", nil)
	}
	return parseTags(recorded, shots)
}

// sheetsFor loads the contact sheets that cover a batch as image blocks
// (sheet i holds the clip's shots 9i to 9i+8 in shot order) and says which
// sheet and cell (1 to 9) each shot is on. A sheet that can't be read (gone,
// not an image, over the model's cap) is skipped.
func (t llmTagger) sheetsFor(ctx context.Context, l *llm.Service, shots []Shot) ([]llm.Block, map[uuid.UUID][2]int) {
	if len(shots) == 0 {
		return nil, nil
	}
	var keys []string
	var order []uuid.UUID
	if err := t.s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT sheet_keys FROM fos_studio_clips WHERE id = $1`, shots[0].ClipID).Scan(&keys); err != nil || len(keys) == 0 {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id FROM fos_studio_shots WHERE clip_id = $1 ORDER BY t_in_ms, id`, shots[0].ClipID)
		if err != nil {
			return err
		}
		order, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		return err
	}); err != nil || len(keys) == 0 {
		return nil, nil
	}
	pos := make(map[uuid.UUID]int, len(order))
	for i, id := range order {
		pos[id] = i
	}
	var idx []int
	seen := map[int]bool{}
	for _, sh := range shots {
		if p, ok := pos[sh.ID]; ok && p/9 < len(keys) && !seen[p/9] {
			seen[p/9] = true
			idx = append(idx, p/9)
		}
	}
	sort.Ints(idx)
	var blocks []llm.Block
	loaded := map[int]bool{}
	for _, i := range idx {
		b, err := l.Media(ctx, llm.ImageKey(keys[i], fmt.Sprintf("contact sheet %d", i+1)))
		if err != nil {
			continue
		}
		blocks = append(blocks, b)
		loaded[i] = true
	}
	where := map[uuid.UUID][2]int{}
	for _, sh := range shots {
		if p, ok := pos[sh.ID]; ok && loaded[p/9] {
			where[sh.ID] = [2]int{p/9 + 1, p%9 + 1}
		}
	}
	return blocks, where
}

//go:embed stub_tags.json
var stubTagsJSON []byte

var shotLine = regexp.MustCompile(`(?m)^- ([0-9a-f-]{36}) `)

// stubTags is the stub's deterministic answer to the tagging call: shot N
// gets fixture set N mod 4 (stub_tags.json).
func stubTags(t llm.Turn) json.RawMessage {
	var fx struct {
		Sets []map[string]any `json:"sets"`
	}
	if err := json.Unmarshal(stubTagsJSON, &fx); err != nil || len(fx.Sets) == 0 {
		return nil
	}
	text := ""
	if n := len(t.Messages); n > 0 {
		text = t.Messages[n-1].Text()
	}
	out := []map[string]any{}
	for i, m := range shotLine.FindAllStringSubmatch(text, -1) {
		r := map[string]any{"shot_id": m[1]}
		for k, v := range fx.Sets[i%len(fx.Sets)] {
			r[k] = v
		}
		out = append(out, r)
	}
	b, _ := json.Marshal(map[string]any{"shots": out})
	return b
}

func init() { llm.RegisterStubAnswer(tagTool, stubTags) }

// applyTags validates one result against the taxonomy: off-list values go
// to suggested; fps of 100 or more adds slow motion from metadata.
func applyTags(r TagResult, fps *float64) (cols map[string]any, sources map[string]any) {
	suggested := append([]string{}, r.Suggested...)
	one := func(facet, v string) *string {
		if v == "" {
			return nil
		}
		if x, ok := inTaxonomy(facet, v); ok {
			return &x
		}
		suggested = append(suggested, facet+":"+v)
		return nil
	}
	many := func(facet string, vs []string) []string {
		out := []string{}
		for _, v := range vs {
			if x, ok := inTaxonomy(facet, v); ok {
				out = append(out, x)
			} else if strings.TrimSpace(v) != "" {
				suggested = append(suggested, facet+":"+v)
			}
		}
		return out
	}
	words := strings.Fields(r.Caption)
	if len(words) > 15 {
		words = words[:15]
	}
	shotType := many("shot_type", r.ShotType)
	src := map[string]any{}
	for _, f := range []string{"caption", "activity", "setting", "time_of_day", "shot_type", "energy", "quality", "people_count"} {
		src[f] = map[string]any{"source": "vision", "confidence": 0.7}
	}
	if fps != nil && *fps >= 100 {
		has := false
		for _, x := range shotType {
			if x == "slow motion" {
				has = true
			}
		}
		if !has {
			shotType = append(shotType, "slow motion")
		}
		src["shot_type"] = map[string]any{"source": "meta", "confidence": 1}
	}
	cols = map[string]any{
		"caption": clip(strings.Join(words, " "), 200), "activity": many("activity", r.Activity), "setting": one("setting", r.Setting),
		"time_of_day": one("time_of_day", r.TimeOfDay), "shot_type": shotType, "energy": one("energy", r.Energy),
		"quality": many("quality", r.Quality), "people_count": r.PeopleCount, "suggested": suggested,
	}
	return cols, src
}

// TagClip is fos-studio-tag for one clip: batches of 36 shots (4 sheets of
// 9), unclear shots retried once, spend-gated through llm.Run. A refusal
// (budget, no model) parks the clip at indexed with the reason.
func (s *Service) TagClip(ctx context.Context, clipID uuid.UUID) error {
	var shots []Shot
	var c Clip
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if c, err = s.getClip(ctx, tx, clipID); err != nil {
			return err
		}
		shots, err = all[Shot](ctx, tx, shotSelect+` WHERE clip_id = $1 AND tagged_at IS NULL ORDER BY t_in_ms`, clipID)
		return err
	}); err != nil {
		return err
	}
	if s.tagger == nil {
		s.tagger = llmTagger{s: s}
	}
	park := func(err error) error {
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, e := tx.Exec(ctx, `UPDATE fos_studio_clips SET index_error = left($2, 1000) WHERE id = $1`, clipID, "Tagging parked: "+platform.AsError(err).Message)
			return e
		})
		return err
	}
	for i := 0; i < len(shots); i += 36 {
		end := i + 36
		if end > len(shots) {
			end = len(shots)
		}
		batch := shots[i:end]
		res, err := s.tagger.Tag(ctx, batch, false)
		if err != nil {
			return park(err)
		}
		unclear := []Shot{}
		for _, r := range res {
			if r.Unclear {
				for _, sh := range batch {
					if sh.ID == r.ShotID {
						unclear = append(unclear, sh)
					}
				}
			}
		}
		if len(unclear) > 0 {
			if again, err := s.tagger.Tag(ctx, unclear, true); err == nil {
				res = append(res, again...)
			}
		}
		if err := s.saveTags(ctx, batch, res, c.FPS); err != nil {
			return err
		}
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET index_state = 'tagged', index_error = NULL WHERE id = $1`, clipID); err != nil {
			return err
		}
		return s.event(ctx, tx, "footage.indexed", "clip", clipID.String(), c.Filename+" was tagged.", map[string]any{"clip_id": clipID, "tagged": true})
	})
	if err == nil {
		_, _ = s.IngestOE(ctx, clipID)
	}
	return err
}

func (s *Service) saveTags(ctx context.Context, batch []Shot, res []TagResult, fps *float64) error {
	ids := map[uuid.UUID]bool{}
	for _, sh := range batch {
		ids[sh.ID] = true
	}
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, r := range res {
			if !ids[r.ShotID] || r.Unclear {
				continue
			}
			cols, src := applyTags(r, fps)
			tags := map[string]any{"activity": cols["activity"], "shot_type": cols["shot_type"], "quality": cols["quality"]}
			for _, k := range []string{"setting", "time_of_day", "energy"} {
				if v, ok := cols[k].(*string); ok && v != nil {
					tags[k] = []string{*v}
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_shots SET caption = nullif($2::text, ''), activity = $3::text[], setting = $4::text, time_of_day = $5::text,
				shot_type = $6::text[], energy = $7::text, quality = $8::text[], people_count = $9::int, suggested = $10::text[], tags = $11, tag_sources = $12, tagged_at = $13,
				search_text = concat_ws(' ', nullif($2::text, ''), array_to_string($3::text[], ' '), $4::text, $5::text, array_to_string($6::text[], ' '), $7::text, transcript) WHERE id = $1`,
				r.ShotID, cols["caption"], cols["activity"], cols["setting"], cols["time_of_day"], cols["shot_type"], cols["energy"],
				cols["quality"], cols["people_count"], cols["suggested"], jsonOf(tags), jsonOf(src), s.now()); err != nil {
				return mapPgErr(err)
			}
		}
		return nil
	})
}
