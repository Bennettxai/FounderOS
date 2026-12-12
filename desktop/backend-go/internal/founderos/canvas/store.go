package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// SQL for C's tables. Everything runs inside platform.WithWorkspaceTx, so
// RLS scopes every statement to the caller's workspace. Window and group
// rows are only read here: their writes go through the Committer (CR40).

// Settings is a space's K1 settings.
type Settings struct {
	Grid       int    `json:"grid"`
	Snap       bool   `json:"snap"`
	Background string `json:"background"`
}

// DefaultSettings for a new space.
var DefaultSettings = Settings{Grid: 16, Snap: true, Background: "dots"}

// Limits is K1 limits.
type Limits struct {
	MaxWindows int `json:"max_windows"`
}

// Space is K1 Space.
type Space struct {
	ID          uuid.UUID `json:"id"`
	WorkspaceID uuid.UUID `json:"workspace_id"`
	Name        string    `json:"name"`
	Seq         int64     `json:"seq"`
	Settings    Settings  `json:"settings"`
	Limits      Limits    `json:"limits"`
	Default     bool      `json:"default"`
	Owner       string    `json:"owner_user_id"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// Ref is a window's resource.
type Ref struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// Window is K1 Window as served over HTTP.
type Window struct {
	ID        uuid.UUID       `json:"id"`
	SpaceID   uuid.UUID       `json:"space_id"`
	Kind      string          `json:"kind"`
	Ref       *Ref            `json:"ref"`
	Rect      Rect            `json:"rect"`
	Z         string          `json:"z"`
	State     string          `json:"state"`
	GroupID   *uuid.UUID      `json:"group_id"`
	Title     string          `json:"title"`
	Locked    bool            `json:"locked"`
	Props     json.RawMessage `json:"props"`
	Version   int64           `json:"version"`
	CreatedBy Actor           `json:"created_by"`
	Origin    json.RawMessage `json:"origin,omitempty"`
	UpdatedBy Actor           `json:"updated_by"`
	UpdatedAt time.Time       `json:"updated_at"`
	DeletedAt *time.Time      `json:"deleted_at,omitempty"`
}

// Group is K1 Group.
type Group struct {
	ID      uuid.UUID `json:"id"`
	SpaceID uuid.UUID `json:"space_id"`
	Name    string    `json:"name"`
	Z       string    `json:"z"`
	Version int64     `json:"version"`
}

// LayoutWindow is one entry of a layout.
type LayoutWindow struct {
	WindowID uuid.UUID `json:"window_id"`
	Rect     Rect      `json:"rect"`
	State    string    `json:"state"`
	Z        string    `json:"z"`
}

// Layout is K1 Layout.
type Layout struct {
	ID        uuid.UUID      `json:"id"`
	SpaceID   uuid.UUID      `json:"space_id"`
	Name      string         `json:"name"`
	Windows   []LayoutWindow `json:"windows"`
	CreatedBy Actor          `json:"created_by"`
	UpdatedAt time.Time      `json:"updated_at"`
}

// Viewport is K1 Viewport plus C's view and focus window (C §3.12).
type Viewport struct {
	SpaceID       uuid.UUID  `json:"space_id"`
	UserID        string     `json:"user_id"`
	X             float64    `json:"x"`
	Y             float64    `json:"y"`
	Zoom          float64    `json:"zoom"`
	View          string     `json:"view"`
	FocusWindowID *uuid.UUID `json:"focus_window_id"`
	UpdatedAt     *time.Time `json:"updated_at,omitempty"`
}

// JournalEntry is one committed batch (M's fos_canvas_ops).
type JournalEntry struct {
	Seq   int64           `json:"seq"`
	OpID  uuid.UUID       `json:"op_id"`
	Actor Actor           `json:"actor"`
	Ops   json.RawMessage `json:"ops"`
	At    time.Time       `json:"at"`
}

func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

func isCheckViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && (pg.Code == "23514" || pg.Code == "22P02" || pg.Code == "22001")
}

// ---- spaces ----

const spaceCols = `id, workspace_id, name, seq, settings, is_default, owner_user_id, created_at, updated_at`

func scanSpace(row pgx.Row) (Space, error) {
	var s Space
	var settings []byte
	if err := row.Scan(&s.ID, &s.WorkspaceID, &s.Name, &s.Seq, &settings, &s.Default, &s.Owner, &s.CreatedAt, &s.UpdatedAt); err != nil {
		return Space{}, err
	}
	s.Settings = DefaultSettings
	_ = json.Unmarshal(settings, &s.Settings)
	s.Limits = Limits{MaxWindows: MaxWindows}
	s.CreatedAt, s.UpdatedAt = s.CreatedAt.UTC(), s.UpdatedAt.UTC()
	return s, nil
}

func loadSpace(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Space, error) {
	s, err := scanSpace(tx.QueryRow(ctx, `SELECT `+spaceCols+` FROM fos_canvas_spaces WHERE id = $1 AND deleted_at IS NULL`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Space{}, errNotFound()
	}
	return s, err
}

func listSpaces(ctx context.Context, tx pgx.Tx) ([]Space, error) {
	rows, err := tx.Query(ctx, `SELECT `+spaceCols+` FROM fos_canvas_spaces WHERE deleted_at IS NULL ORDER BY created_at, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Space{}
	for rows.Next() {
		s, err := scanSpace(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func insertSpace(ctx context.Context, tx pgx.Tx, ws uuid.UUID, owner, name string, isDefault bool) (Space, error) {
	id, err := uuid.NewV7()
	if err != nil {
		return Space{}, err
	}
	settings, _ := json.Marshal(DefaultSettings)
	return scanSpace(tx.QueryRow(ctx, `INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id, is_default, settings)
		VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+spaceCols, id, ws, name, owner, isDefault, settings))
}

// defaultSpace returns the member's default space, creating it once (C-68).
// Two first visits at once meet the unique index; the loser reads the
// winner's row.
func defaultSpace(ctx context.Context, tx pgx.Tx, ws uuid.UUID, user string) (Space, bool, error) {
	load := func() (Space, error) {
		return scanSpace(tx.QueryRow(ctx, `SELECT `+spaceCols+` FROM fos_canvas_spaces
			WHERE owner_user_id = $1 AND is_default AND deleted_at IS NULL`, user))
	}
	s, err := load()
	if err == nil {
		return s, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Space{}, false, err
	}
	if _, err := tx.Exec(ctx, `SAVEPOINT canvas_default`); err != nil {
		return Space{}, false, err
	}
	s, err = insertSpace(ctx, tx, ws, user, "Work", true)
	if isUniqueViolation(err) {
		if _, err := tx.Exec(ctx, `ROLLBACK TO SAVEPOINT canvas_default`); err != nil {
			return Space{}, false, err
		}
		s, err = load()
		return s, false, err
	}
	return s, err == nil, err
}

func softDeleteSpace(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	_, err := tx.Exec(ctx, `UPDATE fos_canvas_spaces SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, id)
	return err
}

// ---- windows and groups (read only) ----

const windowCols = `id, space_id, kind, ref_type, ref_id, x, y, w, h, z, state, group_id, title, locked, props, version,
	created_by_kind, created_by_id, origin, updated_by_kind, updated_by_id, updated_at, deleted_at`

func scanWindow(row pgx.Row) (Window, error) {
	var w Window
	var refType, refID *string
	var props, origin []byte
	if err := row.Scan(&w.ID, &w.SpaceID, &w.Kind, &refType, &refID, &w.Rect.X, &w.Rect.Y, &w.Rect.W, &w.Rect.H,
		&w.Z, &w.State, &w.GroupID, &w.Title, &w.Locked, &props, &w.Version,
		&w.CreatedBy.Kind, &w.CreatedBy.ID, &origin, &w.UpdatedBy.Kind, &w.UpdatedBy.ID, &w.UpdatedAt, &w.DeletedAt); err != nil {
		return Window{}, err
	}
	if refType != nil && refID != nil {
		w.Ref = &Ref{Type: *refType, ID: *refID}
	}
	w.Props = json.RawMessage(props)
	if len(origin) > 0 && string(origin) != "null" {
		w.Origin = json.RawMessage(origin)
	}
	w.UpdatedAt = w.UpdatedAt.UTC()
	return w, nil
}

func queryWindows(ctx context.Context, tx pgx.Tx, sql string, args ...any) ([]Window, error) {
	rows, err := tx.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Window{}
	for rows.Next() {
		w, err := scanWindow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// liveWindows are a space's windows that aren't deleted (closed and
// minimized included), in z order then id.
func liveWindows(ctx context.Context, tx pgx.Tx, space uuid.UUID) ([]Window, error) {
	return queryWindows(ctx, tx, `SELECT `+windowCols+` FROM fos_canvas_windows
		WHERE space_id = $1 AND deleted_at IS NULL ORDER BY z, id`, space)
}

// trashWindows are the space's windows deleted within TrashDays.
func trashWindows(ctx context.Context, tx pgx.Tx, space uuid.UUID, now time.Time) ([]Window, error) {
	return queryWindows(ctx, tx, `SELECT `+windowCols+` FROM fos_canvas_windows
		WHERE space_id = $1 AND deleted_at IS NOT NULL AND deleted_at > $2 ORDER BY deleted_at DESC, id`,
		space, now.Add(-TrashDays*24*time.Hour))
}

func liveGroups(ctx context.Context, tx pgx.Tx, space uuid.UUID) ([]Group, error) {
	rows, err := tx.Query(ctx, `SELECT id, space_id, name, z, version FROM fos_canvas_groups
		WHERE space_id = $1 AND deleted_at IS NULL ORDER BY z, id`, space)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Group{}
	for rows.Next() {
		var g Group
		if err := rows.Scan(&g.ID, &g.SpaceID, &g.Name, &g.Z, &g.Version); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// purgeTrash hard-deletes windows deleted more than TrashDays ago (C-23).
// A DELETE of rows already gone from every view, never an INSERT or UPDATE,
// so it is not a second write path for live windows (CR40, M-06).
func purgeTrash(ctx context.Context, tx pgx.Tx, now time.Time) (int64, error) {
	tag, err := tx.Exec(ctx, `DELETE FROM fos_canvas_windows WHERE deleted_at IS NOT NULL AND deleted_at <= $1`,
		now.Add(-TrashDays*24*time.Hour))
	return tag.RowsAffected(), err
}

// ---- layouts ----

const layoutCols = `id, space_id, name, windows, created_by, updated_at`

func scanLayout(row pgx.Row) (Layout, error) {
	var l Layout
	var wins []byte
	if err := row.Scan(&l.ID, &l.SpaceID, &l.Name, &wins, &l.CreatedBy.ID, &l.UpdatedAt); err != nil {
		return Layout{}, err
	}
	l.CreatedBy.Kind = "member"
	l.Windows = []LayoutWindow{}
	_ = json.Unmarshal(wins, &l.Windows)
	l.UpdatedAt = l.UpdatedAt.UTC()
	return l, nil
}

func listLayouts(ctx context.Context, tx pgx.Tx, space uuid.UUID) ([]Layout, error) {
	rows, err := tx.Query(ctx, `SELECT `+layoutCols+` FROM fos_canvas_layouts WHERE space_id = $1 ORDER BY lower(name), id`, space)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Layout{}
	for rows.Next() {
		l, err := scanLayout(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func loadLayout(ctx context.Context, tx pgx.Tx, space, id uuid.UUID) (Layout, error) {
	l, err := scanLayout(tx.QueryRow(ctx, `SELECT `+layoutCols+` FROM fos_canvas_layouts WHERE space_id = $1 AND id = $2`, space, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Layout{}, errNotFound()
	}
	return l, err
}

// ---- viewports ----

func loadViewport(ctx context.Context, tx pgx.Tx, space uuid.UUID, user string) (Viewport, bool, error) {
	v := Viewport{SpaceID: space, UserID: user}
	var at time.Time
	err := tx.QueryRow(ctx, `SELECT x, y, zoom, view, focus_window_id, updated_at FROM fos_canvas_viewports
		WHERE space_id = $1 AND user_id = $2`, space, user).Scan(&v.X, &v.Y, &v.Zoom, &v.View, &v.FocusWindowID, &at)
	if errors.Is(err, pgx.ErrNoRows) {
		v.Zoom, v.View = 1, "space"
		return v, false, nil
	}
	if err != nil {
		return Viewport{}, false, err
	}
	at = at.UTC()
	v.UpdatedAt = &at
	return v, true, nil
}

func saveViewport(ctx context.Context, tx pgx.Tx, ws uuid.UUID, v Viewport) error {
	_, err := tx.Exec(ctx, `INSERT INTO fos_canvas_viewports (workspace_id, space_id, user_id, x, y, zoom, view, focus_window_id, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
		ON CONFLICT (workspace_id, space_id, user_id) DO UPDATE SET
			x = EXCLUDED.x, y = EXCLUDED.y, zoom = EXCLUDED.zoom, view = EXCLUDED.view,
			focus_window_id = EXCLUDED.focus_window_id, updated_at = now()`,
		ws, v.SpaceID, v.UserID, v.X, v.Y, v.Zoom, v.View, v.FocusWindowID)
	return err
}
