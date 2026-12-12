package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/threads"
)

const actionSelect = `SELECT id, tool, args, targets, via, thread_id, message_id, approval_id, run_id, actor_user_id, ok, result, error,
	undo, undo_until, undone_at, undone_by, undo_action_id, created_at FROM fos_studio_actions`

func getAction(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Action, error) {
	return one[Action](ctx, tx, actionSelect+` WHERE id = $1`, id)
}

func viaOf(ctx context.Context, c toolCall) string {
	if v, ok := ctx.Value(viaKey{}).(string); ok && v != "" {
		return v
	}
	return firstNonEmpty(c.Via, "auto")
}

// recordAction writes the receipt of record (fos_studio_actions), its
// fos_activity row, and, from a thread, one M05 receipt message (§7.3).
func (s *Service) recordAction(ctx context.Context, t studioTool, c toolCall, o toolOut, ok bool) (*Action, *uuid.UUID) {
	a := actorFrom(ctx)
	ws, _ := ScopeWS(ctx)
	via := viaOf(ctx, c)
	var undo []byte
	var undoUntil *time.Time
	if ok && t.Tier == T1 && o.Undo != nil {
		undo = jsonOf(o.Undo)
		undoUntil = ptr(s.now().Add(UndoWindow))
	}
	var errText *string
	if !ok {
		errText = ptr(clip(fmt.Sprint(o.Data["message"]), 1000))
	}
	result := jsonOf(o.Result)
	if len(result) > 16000 {
		result = jsonOf(map[string]any{"truncated": true})
	}
	targets := o.Targets
	if targets == nil {
		targets = []Ref{}
	}
	var runID *uuid.UUID
	if id, err := uuid.Parse(c.RunID); err == nil {
		runID = &id
	}
	var act Action
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO fos_studio_actions (workspace_id, tool, args, targets, via, thread_id, run_id, actor_user_id, ok, result, error, undo, undo_until)
			VALUES ($1, $2, coalesce($3, '{}'::jsonb), $4, $5, $6, $7, nullif($8, ''), $9, $10, $11, $12, $13) RETURNING id`,
			ws, t.Name, nullJSON(c.Args), jsonOf(targets), via, c.ThreadID, runID, a.UserID, ok, result, errText, undo, undoUntil).Scan(&id); err != nil {
			return mapPgErr(err)
		}
		if err := s.event(ctx, tx, "action."+t.Name, "action", id.String(), clip(o.Summary, 400),
			map[string]any{"tool": t.Name, "args": json.RawMessage(nullJSON(c.Args)), "ok": ok, "thread_id": c.ThreadID, "via": via, "targets": targets}); err != nil {
			return err
		}
		var err error
		act, err = getAction(ctx, tx, id)
		return err
	})
	if err != nil {
		s.d.Log.Warn("studio: action row", "tool", t.Name, "err", err)
		return nil, nil
	}
	if c.ThreadID == nil {
		return &act, nil
	}
	part := map[string]any{"type": "receipt", "action_id": act.ID, "tool": t.Name, "ok": ok, "summary": o.Summary}
	if errText != nil {
		part["error"] = *errText
	}
	if undoUntil != nil {
		part["undo_until"] = undoUntil
	}
	parts := []map[string]any{part}
	if o.Card != nil {
		parts = append(parts, map[string]any{"type": "tool", "tool": t.Name, "status": "ok", "summary": o.Summary, "card": o.Card})
	}
	m, err := threads.From(s.d).AppendSystemMessage(ctx, *c.ThreadID, threads.SystemMessage{Role: "receipt", Content: o.Summary, Parts: parts, ForUserID: a.UserID})
	if err != nil {
		s.d.Log.Warn("studio: receipt", "tool", t.Name, "err", err)
		return &act, nil
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_actions SET message_id = $2 WHERE id = $1`, act.ID, m.ID)
		return err
	})
	act.MessageID = &m.ID
	return &act, &m.ID
}

func nullJSON(b json.RawMessage) []byte {
	if len(b) == 0 {
		return nil
	}
	return b
}

// DoAction is POST /actions: the user's own action from a card, a write
// command, Note mode or Watch. It runs directly with a receipt; a gated
// class also records its approval as decided by the user (SPEC §6.10).
func (s *Service) DoAction(ctx context.Context, in ActionBody) (ActionResult, error) {
	switch in.Via {
	case "card", "note_mode", "command", "watch":
	default:
		return ActionResult{}, platform.BadRequest("invalid_via", "via is card, note_mode, command or watch.")
	}
	t, ok := studioToolByName(in.Tool)
	if !ok {
		return ActionResult{}, platform.BadRequest("unknown_tool", "That isn't a Studio tool.")
	}
	if t.Tier == T0 && in.Via != "command" {
		return ActionResult{}, platform.BadRequest("read_needs_command", "A read runs as a / command (via command).")
	}
	if in.ThreadID != nil {
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, ok, err := getStudioThread(ctx, tx, *in.ThreadID)
			if err == nil && !ok {
				return platform.NotFound()
			}
			return err
		}); err != nil {
			return ActionResult{}, err
		}
	}
	c := toolCall{Args: in.Args, ThreadID: in.ThreadID, Via: in.Via, Confirm: in.Confirm}
	if err := need(actorFrom(ctx), t.Role); err != nil {
		return ActionResult{}, err
	}
	if t.Class == platform.ClassDestroy && !in.Confirm {
		loss, err := t.Loss(s, ctx, c)
		if err != nil {
			return ActionResult{}, err
		}
		return ActionResult{}, platform.ConfirmRequired(loss).WithDetail(map[string]any{"statement": loss})
	}
	if t.Tier == T0 {
		return s.readCommand(ctx, t, c)
	}
	o, err := t.Run(s, withVia(ctx, in.Via), c)
	if err != nil {
		return ActionResult{}, err
	}
	if okv, _ := o.Data["ok"].(bool); o.Data != nil && !okv {
		code, _ := o.Data["code"].(string)
		msg, _ := o.Data["message"].(string)
		if code == "ambiguous" || code == "no_match" || code == "not_found" {
			return ActionResult{}, platform.Conflict(code, msg)
		}
	}
	if o.Data == nil {
		o.Data = map[string]any{"ok": true}
	}
	act, msg := s.recordAction(withVia(ctx, in.Via), t, c, o, true)
	if act == nil {
		return ActionResult{}, platform.Internal(fmt.Errorf("the action row wasn't written"))
	}
	if t.Tier == T2 {
		kind := kindDirect[t.Class]
		ap, err := s.d.Approvals.Direct(ctx, platform.ApprovalRequest{Kind: kind, SubjectKind: "studio_action", SubjectID: act.ID.String(),
			Summary: clip(o.Summary, 400), Statement: "Confirmed in the dialog", Payload: map[string]any{"tool": t.Name, "args": in.Args, "action_id": act.ID}})
		if err == nil {
			_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				_, e := tx.Exec(ctx, `UPDATE fos_studio_actions SET approval_id = $2 WHERE id = $1 AND approval_id IS NULL`, act.ID, ap.ID)
				return e
			})
			act.ApprovalID = &ap.ID
		}
	}
	return ActionResult{Action: act, ReceiptMessageID: msg}, nil
}

// readCommand runs a read / command with no model call and posts its card
// into the thread as a system message (§3.8); nothing is written.
func (s *Service) readCommand(ctx context.Context, t studioTool, c toolCall) (ActionResult, error) {
	o, err := t.Run(s, ctx, c)
	if err != nil {
		return ActionResult{}, err
	}
	if okv, _ := o.Data["ok"].(bool); o.Data != nil && !okv && o.Card == nil {
		code, _ := o.Data["code"].(string)
		msg, _ := o.Data["message"].(string)
		return ActionResult{}, platform.Conflict(firstNonEmpty(code, "refused"), msg)
	}
	out := ActionResult{Card: o.Card}
	if c.ThreadID != nil {
		a := actorFrom(ctx)
		parts := []map[string]any{{"type": "tool", "tool": t.Name, "status": "ok", "summary": o.Summary, "card": o.Card}}
		m, err := threads.From(s.d).AppendSystemMessage(ctx, *c.ThreadID, threads.SystemMessage{Role: "system", Content: firstNonEmpty(o.Summary, "Done."), Parts: parts, ForUserID: a.UserID})
		if err != nil {
			return out, err
		}
		out.ReceiptMessageID = &m.ID
	}
	return out, nil
}

// Undo is POST /actions/:id/undo: within 10 min, the stored inverse runs as
// a new action with its own receipt ("Undone").
func (s *Service) Undo(ctx context.Context, id uuid.UUID) (ActionResult, error) {
	a := actorFrom(ctx)
	var act Action
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		act, err = getAction(ctx, tx, id)
		return err
	}); err != nil {
		return ActionResult{}, err
	}
	if deref(act.ActorUserID) != a.UserID && !a.atLeast(platform.RoleManager) {
		return ActionResult{}, platform.Forbidden("role_required", "Only who did it, or a manager, can undo it.")
	}
	if act.UndoneAt != nil {
		return ActionResult{}, platform.Conflict("undo_used", "That was already undone.")
	}
	if len(act.Undo) == 0 || act.UndoUntil == nil {
		return ActionResult{}, platform.Conflict("undo_blocked", "That action has no undo.")
	}
	if !s.now().Before(*act.UndoUntil) {
		return ActionResult{}, platform.Conflict("undo_expired", "Undo ran out at "+act.UndoUntil.UTC().Format("15:04")+" UTC")
	}
	var u undoSpec
	_ = json.Unmarshal(act.Undo, &u)
	if err := s.runUndo(ctx, u); err != nil {
		return ActionResult{}, err
	}
	t := studioTool{Name: act.Tool + "_undo", Tier: T2}
	o := toolOut{Summary: "Undone", Targets: act.Targets, Result: map[string]any{"undid": act.ID}}
	inv, msg := s.recordAction(ctx, t, toolCall{Args: act.Undo, ThreadID: act.ThreadID, Via: act.Via}, o, true)
	if inv == nil {
		return ActionResult{}, platform.Internal(fmt.Errorf("the undo row wasn't written"))
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_actions SET undone_at = $2, undone_by = $3, undo_action_id = $4 WHERE id = $1`, id, s.now(), a.UserID, inv.ID)
		return err
	})
	return ActionResult{Action: inv, ReceiptMessageID: msg}, err
}

func undoUUID(u undoSpec, key string) uuid.UUID {
	id, _ := uuid.Parse(fmt.Sprint(u.Args[key]))
	return id
}

func (s *Service) runUndo(ctx context.Context, u undoSpec) error {
	switch u.Tool {
	case "studio_add_note":
		id := undoUUID(u, "note_id")
		return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			n, err := lockNote(ctx, tx, id)
			if err != nil {
				return platform.Conflict("undo_blocked", "The note no longer exists.")
			}
			if n.Status != "open" {
				return platform.Conflict("undo_blocked", "The note was already sent to the revision")
			}
			if err := deleteNoteRow(ctx, tx, id); err != nil {
				return err
			}
			return s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note was undone.", map[string]any{"note_id": id, "deleted": true})
		})
	case "studio_resolve_note", "studio_reopen_note":
		id := undoUUID(u, "note_id")
		prior := fmt.Sprint(u.Args["status"])
		var job *uuid.UUID
		if j, err := uuid.Parse(fmt.Sprint(u.Args["job_id"])); err == nil {
			job = &j
		}
		return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			n, err := lockNote(ctx, tx, id)
			if err != nil {
				return platform.Conflict("undo_blocked", "The note no longer exists.")
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_notes SET status = $2, job_id = $3,
				resolved_by = CASE WHEN $2 = 'resolved' THEN resolved_by ELSE NULL END, resolved_at = CASE WHEN $2 = 'resolved' THEN resolved_at ELSE NULL END WHERE id = $1`,
				id, prior, job); err != nil {
				return mapPgErr(err)
			}
			return s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note change was undone.", map[string]any{"note_id": id, "status": prior})
		})
	case "studio_mark_posted":
		return s.undoMarkPosted(ctx, undoUUID(u, "post_id"))
	case "studio_merge_ideas":
		return s.undoMerge(ctx, u.Args["merge"])
	case "studio_capture_idea":
		return s.undoCapture(ctx, undoUUID(u, "idea_id"))
	}
	return platform.Conflict("undo_blocked", "That action has no undo.")
}

// ---- handlers ----

func (s *Service) hAction(c *gin.Context) {
	in, ok := body[ActionBody](c)
	if !ok {
		return
	}
	v, err := s.DoAction(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hUndo(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Undo(ctxOf(c), id)
	out(c, 201, v, err)
}

func (s *Service) hActions(c *gin.Context) {
	limit := qint(c, "limit", 50, 200)
	off, _ := strconv.Atoi(c.Query("cursor"))
	tid, ok := quuid(c, "thread_id")
	if !ok {
		return
	}
	var rows []Action
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = all[Action](ctx, tx, actionSelect+` WHERE ($1::uuid IS NULL OR thread_id = $1) AND ($2 = '' OR tool = $2)
			AND ($3 = '' OR created_at >= $3::timestamptz) ORDER BY created_at DESC LIMIT $4 OFFSET $5`, tid, c.Query("tool"), c.Query("since"), limit+1, off)
		return err
	})
	var next *string
	if len(rows) > limit {
		rows, next = rows[:limit], ptr(strconv.Itoa(off+limit))
	}
	out(c, 200, List[Action]{Items: rows, NextCursor: next}, err)
}
