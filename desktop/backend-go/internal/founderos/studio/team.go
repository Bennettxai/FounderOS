package studio

import (
	"context"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// teamState derives the Team sheet's state for an edit (§3.16).
func teamState(e Edit) string {
	switch {
	case e.Stage == "posted":
		return "posted"
	case e.Stage == "approved":
		return "ready_to_post"
	case e.Handoff == "reviewer":
		return "with_reviewer"
	}
	return "editing"
}

// Team is GET /team (a member gets their own rows: My work).
func (s *Service) Team(ctx context.Context, state, member string) (TeamView, error) {
	a := actorFrom(ctx)
	out := TeamView{Rows: []TeamRow{}, Members: []TeamMember{}, Log: []Handoff{}}
	if a.member() {
		member = a.UserID
	}
	ws, _ := ScopeWS(ctx)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		es, err := editsWhere(ctx, tx, `e.kind = 'video' AND e.handoff <> 'owner_only' AND ($1 = '' OR e.handoff_user_id = $1) ORDER BY e.handoff_at DESC NULLS LAST`, member)
		if err != nil {
			return err
		}
		for _, e := range es {
			r := TeamRow{EditID: ptr(e.ID), Name: e.Name, State: teamState(e), Member: e.HandoffUserID, Since: e.UpdatedAt, Version: e.LatestVersion}
			if e.HandoffAt != nil {
				r.Since = *e.HandoffAt
			}
			if state == "" || state == r.State {
				out.Rows = append(out.Rows, r)
			}
		}
		shoots, err := all[Shoot](ctx, tx, shootSelect+` WHERE s.assignee_user_id IS NOT NULL AND ($1 = '' OR s.assignee_user_id = $1)
			AND NOT EXISTS (SELECT 1 FROM fos_studio_edit_shoots es WHERE es.shoot_id = s.id)`, member)
		if err != nil {
			return err
		}
		for _, sh := range shoots {
			if state == "" || state == "passed" {
				out.Rows = append(out.Rows, TeamRow{ShootID: ptr(sh.ID), Name: sh.Title, State: "passed", Member: sh.AssigneeUserID, Since: sh.UpdatedAt})
			}
		}
		if !a.member() {
			if out.Members, err = all[TeamMember](ctx, tx, `SELECT wm.user_id, coalesce(u.name, u.email, wm.user_id) AS name, wm.role,
				(SELECT count(*) FROM fos_studio_jobs j WHERE j.status IN ('queued', 'running') AND j.payload->>'owner_user_id' = wm.user_id) AS active_jobs
				FROM workspace_members wm LEFT JOIN "user" u ON u.id = wm.user_id WHERE wm.workspace_id = $1 AND coalesce(wm.status, 'active') = 'active' ORDER BY 2`, ws); err != nil {
				return err
			}
			out.Log, err = all[Handoff](ctx, tx, `SELECT * FROM fos_studio_handoffs ORDER BY id DESC LIMIT 50`)
		}
		return err
	})
	return out, err
}

// Handoff is POST /edits/:id/handoff (§6.10): every move appends one row.
func (s *Service) Handoff(ctx context.Context, id uuid.UUID, in HandoffBody) (Edit, error) {
	a := actorFrom(ctx)
	ws, _ := ScopeWS(ctx)
	note := strings.TrimSpace(in.Note)
	if len([]rune(note)) > 1000 {
		return Edit{}, platform.BadRequest("note_too_long", "A note is at most 1,000 characters.")
	}
	var out Edit
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.editFor(ctx, tx, a, id, true)
		if err != nil {
			return err
		}
		mine := e.HandoffUserID != nil && *e.HandoffUserID == a.UserID
		v := e.LatestVersion
		var row string
		switch in.Action {
		case "send_for_approval":
			if !mine && a.member() {
				return platform.Forbidden("role_required", "Only the member editing it can send it for approval.")
			}
			if e.Handoff != "team" || e.Stage != "review" {
				return platform.Conflict("handoff_move", "Only an edit in review with its member can be sent for approval.")
			}
			if err := setHandoff(ctx, tx, id, "reviewer", e.HandoffUserID, s.now()); err != nil {
				return err
			}
			row = "sent_for_approval"
		case "send_back":
			if !a.atLeast(platform.RoleManager) {
				return platform.Forbidden("role_required", "Only a reviewer sends an edit back.")
			}
			if note == "" {
				return platform.BadRequest("note_required", "Say what to change.")
			}
			if e.Handoff != "reviewer" {
				return platform.Conflict("handoff_move", "Only an edit waiting for review can be sent back.")
			}
			if err := setHandoff(ctx, tx, id, "team", e.HandoffUserID, s.now()); err != nil {
				return err
			}
			row = "sent_back"
		case "take_over":
			if !a.atLeast(platform.RoleManager) {
				return platform.Forbidden("role_required", "Only a reviewer takes an edit over.")
			}
			if e.Handoff == "owner_only" {
				return platform.Conflict("handoff_move", "That edit isn't with a member.")
			}
			if err := setHandoff(ctx, tx, id, "owner_only", nil, s.now()); err != nil {
				return err
			}
			row = "taken_over"
		case "release":
			if !mine && a.member() {
				return platform.Forbidden("role_required", "Only the member holding it can release it.")
			}
			if err := setHandoff(ctx, tx, id, "owner_only", nil, s.now()); err != nil {
				return err
			}
			row = "released"
		case "keep":
			if !mine {
				return platform.Conflict("handoff_move", "Only the member holding it can keep it.")
			}
			row = "kept"
		default:
			return platform.BadRequest("invalid_action", "action is send_for_approval, send_back, take_over, release or keep.")
		}
		var np *string
		if note != "" {
			np = &note
		}
		if err := insertHandoff(ctx, tx, ws, &id, nil, row, a.UserID, v, np); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "handoff."+row, "edit", id.String(), e.Name+": "+strings.ReplaceAll(row, "_", " ")+".", map[string]any{"edit_id": id, "action": row}); err != nil {
			return err
		}
		out, err = getEdit(ctx, tx, id)
		s.signEdit(&out)
		return err
	})
	return out, err
}

func (s *Service) hTeam(c *gin.Context) {
	v, err := s.Team(ctxOf(c), c.Query("state"), c.Query("member"))
	out(c, 200, v, err)
}

func (s *Service) hHandoff(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[HandoffBody](c)
	if !ok {
		return
	}
	v, err := s.Handoff(ctxOf(c), id, in)
	out(c, 200, v, err)
}
