package canvas

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"

	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type handlers struct{ s *Service }

// maxFrameBytes is K3's client frame cap (CR60): one op with 8 KB of props
// always fits. A REST op body is a frame without t.
const maxFrameBytes = 16 << 10

func (h *handlers) tx(c *gin.Context, fn platform.TxFunc) error {
	return platform.WithWorkspaceTx(c.Request.Context(), h.s.d.DB, fn)
}

// mustExist answers not_found before a body is read, so an id from another
// workspace (or none) is not_found whatever the body says (the tenancy
// suite's "B's ids from A" probe sends any body).
func (h *handlers) mustExist(c *gin.Context, sql string, args ...any) error {
	return h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var one int
		err := tx.QueryRow(ctx, sql, args...).Scan(&one)
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotFound()
		}
		return err
	})
}

const (
	existsSpace  = `SELECT 1 FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL`
	existsLayout = `SELECT 1 FROM fos_canvas_layouts l JOIN fos_canvas_spaces s ON s.id = l.space_id AND s.deleted_at IS NULL WHERE l.space_id = $1 AND l.id = $2`
	existsNote   = `SELECT 1 FROM fos_canvas_notes WHERE id = $1`
	existsBoard  = `SELECT 1 FROM fos_canvas_boards WHERE id = $1`
)

func uuidParam(c *gin.Context, name string) (uuid.UUID, error) {
	id, err := uuid.Parse(c.Param(name))
	if err != nil {
		return uuid.Nil, errNotFound()
	}
	return id, nil
}

func bindJSON(c *gin.Context, limit int64, v any) error {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, limit+1))
	if err != nil {
		return errInvalid("The body couldn't be read.")
	}
	if int64(len(body)) > limit {
		return &apiError{Status: http.StatusRequestEntityTooLarge, Code: "invalid", Reason: "too_large", Message: "The body is too large."}
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	if err := dec.Decode(v); err != nil {
		return errInvalid("The body must be JSON of the documented shape.")
	}
	return nil
}

func finite(vs ...float64) bool {
	for _, v := range vs {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < -1e6 || v > 1e6 {
			return false
		}
	}
	return true
}

// ---- registry, config, catalogs ----

func (h *handlers) config(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, h.s.Config)
}

func (h *handlers) kinds(c *gin.Context) {
	c.Header("Cache-Control", "private, max-age=60")
	c.Data(http.StatusOK, "application/json; charset=utf-8", KindsJSON())
}

func (h *handlers) widgets(c *gin.Context) {
	ws, err := h.s.Widgets(c.Request.Context())
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"widgets": ws})
}

func (h *handlers) tableSources(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"sources": TableSources})
}

func (h *handlers) embedCheck(c *gin.Context) {
	res, err := h.s.EmbedCheck(c.Request.Context(), c.Query("url"))
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, res)
}

// ---- spaces ----

func (h *handlers) listSpaces(c *gin.Context) {
	var out []Space
	err := h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listSpaces(ctx, tx)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"spaces": out})
}

type spaceInput struct {
	Name     *string          `json:"name"`
	Settings *json.RawMessage `json:"settings"`
}

func cleanName(s string, max int) (string, error) {
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s))
	if s == "" || utf8.RuneCountInString(s) > max {
		return "", errInvalid("name must be 1 to " + strconv.Itoa(max) + " characters.")
	}
	return s, nil
}

func (h *handlers) createSpace(c *gin.Context) {
	var in spaceInput
	if err := bindJSON(c, 4<<10, &in); err != nil {
		fail(c, err)
		return
	}
	if in.Name == nil {
		fail(c, errInvalid("name is required."))
		return
	}
	name, err := cleanName(*in.Name, 120)
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var out Space
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = insertSpace(ctx, tx, sc.WorkspaceID, sc.UserID, name, false)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) defaultSpace(c *gin.Context) {
	sc := platform.MustScope(c)
	var out Space
	err := h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, _, err = defaultSpace(ctx, tx, sc.WorkspaceID, sc.UserID)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// patchSpace renames a space or changes its settings: a space.set op
// through the one commit path (CR40).
func (h *handlers) patchSpace(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsSpace, id); err != nil {
		fail(c, err)
		return
	}
	var in spaceInput
	if err := bindJSON(c, 4<<10, &in); err != nil {
		fail(c, err)
		return
	}
	p := map[string]any{}
	if in.Name != nil {
		name, err := cleanName(*in.Name, 120)
		if err != nil {
			fail(c, err)
			return
		}
		p["name"] = name
	}
	if in.Settings != nil {
		var st map[string]any
		if err := json.Unmarshal(*in.Settings, &st); err != nil || len(st) == 0 {
			fail(c, errInvalid("settings must be an object with grid, snap or background."))
			return
		}
		p["settings"] = st
	}
	if len(p) == 0 {
		fail(c, errInvalid("Send name or settings."))
		return
	}
	sp, err := h.space(c, id)
	if err != nil {
		fail(c, err)
		return
	}
	op, _ := json.Marshal(map[string]any{"k": "space.set", "p": p})
	if _, _, err := h.s.Commit(c.Request.Context(), sp, memberActor(c), []json.RawMessage{op}); err != nil {
		fail(c, err)
		return
	}
	out, err := h.space(c, id)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// deleteSpace soft-deletes a space: its owner or an admin (C-70). A
// member's default space can't be deleted, since Work would make it again.
func (h *handlers) deleteSpace(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		sp, err := loadSpace(ctx, tx, id)
		if err != nil {
			return err
		}
		if sp.Owner != sc.UserID && !sc.Role.AtLeast(platform.RoleAdmin) {
			return errForbidden("Only the space's owner or an admin can delete it.")
		}
		if sp.Default {
			return errConflict("default_space", "A member's Work space can't be deleted.")
		}
		return softDeleteSpace(ctx, tx, id)
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) space(c *gin.Context, id uuid.UUID) (Space, error) {
	var sp Space
	err := h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		sp, err = loadSpace(ctx, tx, id)
		return err
	})
	return sp, err
}

func memberActor(c *gin.Context) Actor {
	return Actor{Kind: "member", ID: platform.MustScope(c).UserID}
}

// ---- state, ops, trash ----

// State is GET /canvas/{space_id}/state: K3's welcome snapshot.
type State struct {
	Seq     int64    `json:"seq"`
	Windows []Window `json:"windows"`
	Groups  []Group  `json:"groups"`
}

func readState(ctx context.Context, tx pgx.Tx, id uuid.UUID) (State, error) {
	var st State
	// FOR SHARE waits for a commit in flight (it holds the space row from
	// its seq update to its commit), so the seq and the rows agree.
	err := tx.QueryRow(ctx, `SELECT seq FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL FOR SHARE`, id).Scan(&st.Seq)
	if errors.Is(err, pgx.ErrNoRows) {
		return State{}, errNotFound()
	}
	if err != nil {
		return State{}, err
	}
	if st.Windows, err = liveWindows(ctx, tx, id); err != nil {
		return State{}, err
	}
	st.Groups, err = liveGroups(ctx, tx, id)
	return st, err
}

func (h *handlers) state(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	var st State
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		st, err = readState(ctx, tx, id)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, st)
}

// Ack is K3's ack over REST.
type Ack struct {
	OpID uuid.UUID `json:"op_id"`
	Seq  int64     `json:"seq"`
}

// Commit hands one batch to the one commit path and, once it is durable,
// tells the workspace's other tabs (the canvas SSE event, C-82).
func (s *Service) Commit(ctx context.Context, sp Space, actor Actor, ops []json.RawMessage) (uuid.UUID, int64, error) {
	opID, err := uuid.NewV7()
	if err != nil {
		return uuid.Nil, 0, err
	}
	seq, err := s.commitBatch(ctx, sp, actor, Batch{OpID: opID, BaseSeq: sp.Seq, Ops: ops})
	return opID, seq, err
}

func (s *Service) commitBatch(ctx context.Context, sp Space, actor Actor, b Batch) (int64, error) {
	commit := s.committer()
	if commit == nil {
		return 0, errUnavailable("commit_unavailable", "Saving canvas changes isn't available yet on this server.")
	}
	// The canvas event goes out from canvassync.OnCommitted (publishOnCommit),
	// so a batch A's dispatch commits tells the other tabs too.
	return commit(ctx, sp.ID, actor, b)
}

func (h *handlers) postOps(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsSpace, id); err != nil {
		fail(c, err)
		return
	}
	var b Batch
	if err := bindJSON(c, maxFrameBytes, &b); err != nil {
		fail(c, err)
		return
	}
	if b.OpID == uuid.Nil || b.OpID.Version() != 7 {
		fail(c, errInvalid("op_id must be a UUID v7."))
		return
	}
	if b.BaseSeq < 0 {
		fail(c, errInvalid("base_seq must be zero or more."))
		return
	}
	if len(b.Ops) < 1 || len(b.Ops) > 100 {
		fail(c, errInvalid("A batch holds 1 to 100 ops."))
		return
	}
	sp, err := h.space(c, id)
	if err != nil {
		fail(c, err)
		return
	}
	seq, err := h.s.commitBatch(c.Request.Context(), sp, memberActor(c), b)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, Ack{OpID: b.OpID, Seq: seq})
}

func (h *handlers) getOps(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	after, err := strconv.ParseInt(c.DefaultQuery("after", "0"), 10, 64)
	if err != nil || after < 0 {
		fail(c, errInvalid("after must be a seq, zero or more."))
		return
	}
	limit, err := strconv.Atoi(c.DefaultQuery("limit", strconv.Itoa(JournalPageLimit)))
	if err != nil || limit < 1 || limit > JournalPageLimit {
		fail(c, errInvalid("limit must be 1 to 1000."))
		return
	}
	out, gone, err := mJournal(c.Request.Context(), h.s.d, id, after, limit)
	if err != nil {
		fail(c, err)
		return
	}
	// The journal keeps 7 days or 10,000 ops (K3): an older seq is gone, and
	// the client reloads the state.
	if gone {
		fail(c, errGone("Those changes are no longer in the journal. Reload the space."))
		return
	}
	if out == nil {
		out = []JournalEntry{}
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"ops": out})
}

func (h *handlers) trash(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	var out []Window
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, id); err != nil {
			return err
		}
		var err error
		out, err = trashWindows(ctx, tx, id, h.s.Now())
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"windows": out})
}

// ---- layouts ----

type layoutInput struct {
	Name    *string         `json:"name"`
	Windows *[]LayoutWindow `json:"windows"`
}

var states = map[string]bool{"normal": true, "minimized": true, "docked": true}

func validLayoutWindows(ws []LayoutWindow) error {
	if len(ws) > MaxWindows {
		return errInvalid("A layout holds at most 250 windows.")
	}
	seen := map[uuid.UUID]bool{}
	for _, w := range ws {
		if w.WindowID == uuid.Nil || seen[w.WindowID] {
			return errInvalid("Each layout window needs a distinct window_id.")
		}
		seen[w.WindowID] = true
		if !finite(w.Rect.X, w.Rect.Y, w.Rect.W, w.Rect.H) || w.Rect.W <= 0 || w.Rect.H <= 0 {
			return errInvalid("Each layout rect is finite, within 1,000,000, with a positive size.")
		}
		if !states[w.State] {
			return errInvalid("state must be normal, minimized or docked.")
		}
		if err := validOrd(w.Z); err != nil {
			return errInvalid("z must be 1 to 64 characters of 0-9, A-Z and a-z.")
		}
	}
	return nil
}

func snapshotLayout(ws []Window) []LayoutWindow {
	out := make([]LayoutWindow, 0, len(ws))
	for _, w := range ws {
		out = append(out, LayoutWindow{WindowID: w.ID, Rect: w.Rect, State: w.State, Z: w.Z})
	}
	return out
}

func (h *handlers) listLayouts(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	var out []Layout
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, id); err != nil {
			return err
		}
		var err error
		out, err = listLayouts(ctx, tx, id)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"layouts": out})
}

func (h *handlers) createLayout(c *gin.Context) {
	id, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsSpace, id); err != nil {
		fail(c, err)
		return
	}
	var in layoutInput
	if err := bindJSON(c, 256<<10, &in); err != nil {
		fail(c, err)
		return
	}
	if in.Name == nil {
		fail(c, errInvalid("name is required."))
		return
	}
	name, err := cleanName(*in.Name, 80)
	if err != nil {
		fail(c, err)
		return
	}
	if in.Windows != nil {
		if err := validLayoutWindows(*in.Windows); err != nil {
			fail(c, err)
			return
		}
	}
	sc := platform.MustScope(c)
	var out Layout
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, id); err != nil {
			return err
		}
		if _, err := loadSpace(ctx, tx, id); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM fos_canvas_layouts WHERE space_id = $1`, id).Scan(&n); err != nil {
			return err
		}
		if n >= MaxLayouts {
			return errConflict("layout_cap", "A space holds at most 50 layouts. Delete one to save another.")
		}
		wins := []LayoutWindow{}
		if in.Windows != nil {
			wins = *in.Windows
		} else {
			live, err := liveWindows(ctx, tx, id)
			if err != nil {
				return err
			}
			wins = snapshotLayout(live)
		}
		lid, err := uuid.NewV7()
		if err != nil {
			return err
		}
		raw, _ := json.Marshal(wins)
		if _, err := tx.Exec(ctx, `SAVEPOINT canvas_layout`); err != nil {
			return err
		}
		out, err = scanLayout(tx.QueryRow(ctx, `INSERT INTO fos_canvas_layouts (id, workspace_id, space_id, name, windows, created_by)
			VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+layoutCols, lid, sc.WorkspaceID, id, name, raw, sc.UserID))
		if isUniqueViolation(err) {
			_, _ = tx.Exec(ctx, `ROLLBACK TO SAVEPOINT canvas_layout`)
			return errConflict("name_taken", "This space already has a layout with that name.")
		}
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, out)
}

func (h *handlers) patchLayout(c *gin.Context) {
	sid, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	lid, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsLayout, sid, lid); err != nil {
		fail(c, err)
		return
	}
	var in layoutInput
	if err := bindJSON(c, 256<<10, &in); err != nil {
		fail(c, err)
		return
	}
	if in.Name == nil && in.Windows == nil {
		fail(c, errInvalid("Send name or windows."))
		return
	}
	var name *string
	if in.Name != nil {
		n, err := cleanName(*in.Name, 80)
		if err != nil {
			fail(c, err)
			return
		}
		name = &n
	}
	var raw []byte
	if in.Windows != nil {
		if err := validLayoutWindows(*in.Windows); err != nil {
			fail(c, err)
			return
		}
		raw, _ = json.Marshal(*in.Windows)
	}
	var out Layout
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, sid); err != nil {
			return err
		}
		if _, err := loadLayout(ctx, tx, sid, lid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SAVEPOINT canvas_layout`); err != nil {
			return err
		}
		var err error
		out, err = scanLayout(tx.QueryRow(ctx, `UPDATE fos_canvas_layouts SET name = coalesce($3, name), windows = coalesce($4, windows)
			WHERE space_id = $1 AND id = $2 RETURNING `+layoutCols, sid, lid, name, raw))
		if isUniqueViolation(err) {
			_, _ = tx.Exec(ctx, `ROLLBACK TO SAVEPOINT canvas_layout`)
			return errConflict("name_taken", "This space already has a layout with that name.")
		}
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

func (h *handlers) deleteLayout(c *gin.Context) {
	sid, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	lid, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, sid); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM fos_canvas_layouts WHERE space_id = $1 AND id = $2`, sid, lid)
		if err == nil && tag.RowsAffected() == 0 {
			return errNotFound()
		}
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *handlers) applyLayout(c *gin.Context) {
	sid, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	lid, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	var sp Space
	var l Layout
	var live []Window
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if sp, err = loadSpace(ctx, tx, sid); err != nil {
			return err
		}
		if l, err = loadLayout(ctx, tx, sid, lid); err != nil {
			return err
		}
		live, err = liveWindows(ctx, tx, sid)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	ops := ApplyLayoutOps(l, live)
	if len(ops) == 0 {
		c.JSON(http.StatusOK, Ack{Seq: sp.Seq})
		return
	}
	ack, err := h.s.commitChunks(c.Request.Context(), sp, memberActor(c), ops)
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, ack)
}

// commitChunks commits ops in batches of at most 100 (K3). A layout of 101
// to 250 windows is more than one batch, so more than one seq.
func (s *Service) commitChunks(ctx context.Context, sp Space, actor Actor, ops []json.RawMessage) (Ack, error) {
	var ack Ack
	base := sp.Seq
	for i := 0; i < len(ops); i += 100 {
		end := min(i+100, len(ops))
		opID, err := uuid.NewV7()
		if err != nil {
			return Ack{}, err
		}
		seq, err := s.commitBatch(ctx, sp, actor, Batch{OpID: opID, BaseSeq: base, Ops: ops[i:end]})
		if err != nil {
			return Ack{}, err
		}
		base, ack = seq, Ack{OpID: opID, Seq: seq}
	}
	return ack, nil
}

// ---- viewports ----

func (h *handlers) getViewport(c *gin.Context) {
	sid, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var v Viewport
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, sid); err != nil {
			return err
		}
		var err error
		v, _, err = loadViewport(ctx, tx, sid, sc.UserID)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, v)
}

type viewportInput struct {
	X             *float64   `json:"x"`
	Y             *float64   `json:"y"`
	Zoom          *float64   `json:"zoom"`
	View          *string    `json:"view"`
	FocusWindowID *uuid.UUID `json:"focus_window_id"`
}

var views = map[string]bool{"space": true, "grid": true, "focus": true, "chat": true}

func (h *handlers) putViewport(c *gin.Context) {
	sid, err := uuidParam(c, "space_id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsSpace, sid); err != nil {
		fail(c, err)
		return
	}
	var in viewportInput
	if err := bindJSON(c, 2<<10, &in); err != nil {
		fail(c, err)
		return
	}
	if in.X == nil || in.Y == nil || in.Zoom == nil || !finite(*in.X, *in.Y) || !(*in.Zoom >= 0.1 && *in.Zoom <= 2) {
		fail(c, errInvalid("x and y are finite within 1,000,000 and zoom is 0.1 to 2."))
		return
	}
	view := "space"
	if in.View != nil {
		if !views[*in.View] {
			fail(c, errInvalid("view must be space, grid, focus or chat."))
			return
		}
		view = *in.View
	}
	sc := platform.MustScope(c)
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := loadSpace(ctx, tx, sid); err != nil {
			return err
		}
		return saveViewport(ctx, tx, sc.WorkspaceID, Viewport{SpaceID: sid, UserID: sc.UserID, X: *in.X, Y: *in.Y, Zoom: *in.Zoom, View: view, FocusWindowID: in.FocusWindowID})
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- notes ----

type titleInput struct {
	Title string `json:"title"`
}

func (h *handlers) createNote(c *gin.Context) {
	var in titleInput
	if c.Request.ContentLength != 0 {
		if err := bindJSON(c, 2<<10, &in); err != nil {
			fail(c, err)
			return
		}
	}
	title, err := cleanTitle(in.Title)
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var d NoteDoc
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		d, err = createNote(ctx, tx, sc.WorkspaceID, sc.UserID, title)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"doc": d})
}

func (h *handlers) getNote(c *gin.Context) {
	id, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	var d NoteDoc
	var blocks []Block
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		d, blocks, err = loadNote(ctx, tx, id)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"doc": d, "blocks": blocks})
}

func (h *handlers) putBlock(c *gin.Context) {
	doc, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	bid, err := uuidParam(c, "block_id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsNote, doc); err != nil {
		fail(c, err)
		return
	}
	var in BlockInput
	if err := bindJSON(c, 40<<10, &in); err != nil {
		fail(c, err)
		return
	}
	if err := in.validate(); err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var b Block
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		b, err = putBlock(ctx, tx, sc.WorkspaceID, doc, bid, sc.UserID, in)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusOK, b)
}

func (h *handlers) deleteBlock(c *gin.Context) {
	doc, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	bid, err := uuidParam(c, "block_id")
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		return deleteBlock(ctx, tx, doc, bid, sc.UserID)
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// ---- boards ----

func (h *handlers) createBoard(c *gin.Context) {
	var in titleInput
	if c.Request.ContentLength != 0 {
		if err := bindJSON(c, 2<<10, &in); err != nil {
			fail(c, err)
			return
		}
	}
	title, err := cleanTitle(in.Title)
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var b Board
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		b, err = createBoard(ctx, tx, sc.WorkspaceID, sc.UserID, title)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"board": b})
}

func (h *handlers) getBoard(c *gin.Context) {
	id, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	var b Board
	var items []Item
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		b, items, err = loadBoard(ctx, tx, id)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"board": b, "items": items})
}

func (h *handlers) writeItem(c *gin.Context, idFromPath bool) {
	board, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	if err := h.mustExist(c, existsBoard, board); err != nil {
		fail(c, err)
		return
	}
	var in ItemInput
	if err := bindJSON(c, maxItemBytes+4<<10, &in); err != nil {
		fail(c, err)
		return
	}
	var iid uuid.UUID
	switch {
	case idFromPath:
		if iid, err = uuidParam(c, "item_id"); err != nil {
			fail(c, err)
			return
		}
	case in.ID != nil:
		iid = *in.ID
	default:
		if iid, err = uuid.NewV7(); err != nil {
			fail(c, err)
			return
		}
	}
	if err := in.validate(); err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	var it Item
	var created bool
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		it, created, err = putItem(ctx, tx, sc.WorkspaceID, board, iid, sc.UserID, in)
		return err
	})
	if err != nil {
		fail(c, err)
		return
	}
	status := http.StatusOK
	if created && !idFromPath {
		status = http.StatusCreated
	}
	c.JSON(status, it)
}

func (h *handlers) deleteItem(c *gin.Context) {
	board, err := uuidParam(c, "id")
	if err != nil {
		fail(c, err)
		return
	}
	iid, err := uuidParam(c, "item_id")
	if err != nil {
		fail(c, err)
		return
	}
	sc := platform.MustScope(c)
	err = h.tx(c, func(ctx context.Context, tx pgx.Tx) error {
		return deleteItem(ctx, tx, board, iid, sc.UserID)
	})
	if err != nil {
		fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
