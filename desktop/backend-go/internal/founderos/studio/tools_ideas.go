package studio

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The ideas chat tools (W09-17). Both call the same service methods as the
// routes: studio_capture_idea saves at once with a 10-minute Undo, and an
// exact duplicate answers "You already have this one" with Open, Merge and
// Keep both; studio_search_ideas returns an idea_list card.

type argsCaptureIdea struct {
	Title    string   `json:"title"`
	Hook     string   `json:"hook,omitempty"`
	Body     string   `json:"body,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	Pillar   string   `json:"pillar,omitempty"`
	Day      string   `json:"day,omitempty"`
	KeepBoth bool     `json:"keep_both,omitempty"`
}

type argsSearchIdeas struct {
	Q           string   `json:"q,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Made        *bool    `json:"made,omitempty"`
	Unscheduled *bool    `json:"unscheduled,omitempty"`
	Mode        string   `json:"mode,omitempty"`
	Limit       int      `json:"limit,omitempty"`
}

const maxIdeaCards = 12

func ideaTools() []studioTool {
	return []studioTool{
		{Name: "studio_search_ideas", Tier: T0, Class: read, Role: "chat", Args: argsSearchIdeas{},
			Desc: "Find ideas in the bank and on the calendar: text, tags, made (a video was started from it), unscheduled, mode keyword or semantic. \"What have I already made about X\" is made true with q X. Returns an idea_list card (at most 12).",
			Run:  (*Service).toolSearchIdeas},
		{Name: "studio_capture_idea", Tier: T1, Class: write, Role: "posts.write", Args: argsCaptureIdea{},
			Desc: "Save an idea at once (only a title is needed; hook, body, tags, pillar and day are optional), with Undo. If the same idea exists, says so and offers Open, Merge or Keep both (keep_both saves it anyway).",
			Run:  (*Service).toolCaptureIdea},
	}
}

func (s *Service) toolSearchIdeas(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsSearchIdeas](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	limit := a.Limit
	if limit <= 0 || limit > maxIdeaCards {
		limit = maxIdeaCards
	}
	res, err := s.SearchIdeas(ctx, IdeaQuery{Q: a.Q, Tags: a.Tags, Made: a.Made, Unscheduled: a.Unscheduled, Mode: a.Mode, Limit: limit})
	if err != nil {
		return refusedErr(err), nil
	}
	filter := map[string]any{}
	if a.Q != "" {
		filter["q"] = a.Q
	}
	if len(a.Tags) > 0 {
		filter["tags"] = a.Tags
	}
	if a.Made != nil {
		filter["made"] = *a.Made
	}
	if a.Unscheduled != nil {
		filter["unscheduled"] = *a.Unscheduled
	}
	sum := fmt.Sprintf("%d ideas.", len(res.Items))
	if len(res.Items) == 1 {
		sum = "1 idea."
	}
	return toolOut{Summary: sum, Card: card("idea_list", "filter", filter, "items", res.Items, "index", res.Index, "oe", res.OE, "more", res.NextCursor != nil)}, nil
}

func (s *Service) toolCaptureIdea(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsCaptureIdea](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	in := IdeaInput{Title: &a.Title, KeepBoth: a.KeepBoth}
	if a.Hook != "" {
		in.Hook = &a.Hook
	}
	if a.Body != "" {
		in.Body = &a.Body
	}
	if a.Pillar != "" {
		in.Pillar = &a.Pillar
	}
	if a.Day != "" {
		in.Day = &a.Day
	}
	in.Tags = a.Tags
	cp := capture{Source: "chat"}
	if c.ThreadID != nil {
		cp.CapturedFrom = map[string]any{"kind": "thread", "id": c.ThreadID.String()}
		cp.Links = []IdeaLinkInput{{Kind: "thread", Ref: c.ThreadID.String(), Role: "origin"}}
	}
	res, err := s.CaptureIdea(ctx, in, cp)
	if err != nil {
		var pe *platform.Error
		if errors.As(err, &pe) && pe.Code == "idea_exists" {
			var dup Idea
			if d, ok := pe.Detail.(map[string]any); ok {
				dup, _ = d["idea"].(Idea)
			}
			msg := "You already have this one."
			return toolOut{Summary: msg, Card: card("idea", "idea", dup, "duplicate", true, "choices", []string{"open", "merge", "keep_both"}, "title", strings.TrimSpace(a.Title)),
				Data: map[string]any{"ok": false, "code": "idea_exists", "message": msg, "idea_id": dup.ID}}, nil
		}
		return refusedErr(err), nil
	}
	it := res.Idea
	return toolOut{Summary: "Idea saved: " + it.Title + ".", Result: res,
		Card:    card("idea", "idea", it, "looks_like", res.LooksLike),
		Targets: []Ref{{Kind: "idea", ID: it.ID.String()}},
		Undo:    &undoSpec{Tool: "studio_capture_idea", Args: map[string]any{"idea_id": it.ID}}}, nil
}

// undoCapture removes an idea captured from chat, unless it was used since
// (a calendar place, a video, or a link someone else made).
func (s *Service) undoCapture(ctx context.Context, id uuid.UUID) error {
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		it, err := getIdea(ctx, tx, id)
		if err != nil {
			return platform.Conflict("undo_blocked", "The idea no longer exists.")
		}
		if it.EditID != nil || it.UsedCount > 0 || it.MergedInto != nil {
			return platform.Conflict("undo_blocked", "The idea was used since, so it stays. Archive it instead.")
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_entries WHERE idea_id = $1`, id)
		if err != nil {
			return err
		}
		if n > 0 {
			return platform.Conflict("undo_blocked", "The idea is on the calendar, so it stays.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET merged_into = NULL WHERE merged_into = $1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_ideas WHERE id = $1`, id); err != nil {
			return mapPgErr(err)
		}
		return s.event(ctx, tx, "idea.saved", "idea", id.String(), "An idea was undone.", map[string]any{"idea_id": id, "deleted": true})
	})
}
