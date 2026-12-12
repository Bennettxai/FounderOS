package terminals

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type handlers struct{ s *Service }

func invalid(msg string) *platform.Error { return platform.BadRequest("invalid", msg) }

func idParam(c *gin.Context) (uuid.UUID, error) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return uuid.Nil, platform.NotFound()
	}
	return id, nil
}

// bind decodes a JSON body of at most max bytes, refusing unknown fields.
func bind(c *gin.Context, max int64, v any) error {
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, max+1))
	if err != nil {
		return invalid("The body couldn't be read.")
	}
	if int64(len(raw)) > max {
		return &platform.Error{Status: http.StatusRequestEntityTooLarge, Code: "invalid", Reason: "too_large", Message: "The body is too large."}
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return invalid("The body isn't the shape this route takes.")
	}
	return nil
}

func (h *handlers) caller(c *gin.Context) (caller, bool) {
	cl, err := h.s.callerOf(c)
	if err != nil {
		platform.Fail(c, err)
		return cl, false
	}
	return cl, true
}

// ---- field rules ----

var (
	reBranch = regexp.MustCompile(`^[A-Za-z0-9._/@+-]{1,255}$`)
	reKitTok = regexp.MustCompile(`^#?[A-Za-z0-9-]{1,31}$`)
)

func plainText(v string, max int) bool {
	v = strings.TrimSpace(v)
	return v != "" && utf8.ValidString(v) && utf8.RuneCountInString(v) <= max && !strings.ContainsAny(v, "\x00\r\n")
}

// absPath is an absolute, clean path with no NUL: the server can't realpath
// another machine's folder, so Electron main checks home and git (T-24); the
// server holds the shape.
func absPath(v string) bool {
	return len(v) >= 2 && len(v) <= 1024 && strings.HasPrefix(v, "/") && path.Clean(v) == v && !strings.ContainsAny(v, "\x00\r\n")
}

func optBranch(v *string) bool { return v == nil || reBranch.MatchString(*v) }

func optRemote(v *string) bool { return v == nil || (len(*v) <= 1024 && reRemote.MatchString(*v)) }

// ---- projects (T-24) ----

func (h *handlers) listProjects(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	out := []Project{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+projectCols+` FROM fos_term_projects WHERE deleted_at IS NULL OR $1 ORDER BY lower(name), id`, c.Query("deleted") == "true")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			p, err := scanProject(rows)
			if err != nil {
				return err
			}
			p.localView(cl)
			out = append(out, p)
		}
		return rows.Err()
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type projectBody struct {
	Name          string  `json:"name"`
	RepoPath      string  `json:"repo_path"`
	Color         *string `json:"color"`
	RemoteURL     *string `json:"remote_url"`
	DefaultBranch *string `json:"default_branch"`
}

func (b projectBody) check(create bool) error {
	switch {
	case (create || b.Name != "") && !plainText(b.Name, 200):
		return invalid("A project needs a name of at most 200 characters.")
	case (create || b.RepoPath != "") && !absPath(b.RepoPath):
		return invalid("The folder must be an absolute path on this Mac.")
	case b.Color != nil && !reKitTok.MatchString(*b.Color):
		return invalid("The colour is a kit token name.")
	case !optRemote(b.RemoteURL):
		return invalid("The remote is an https URL without credentials.")
	case !optBranch(b.DefaultBranch):
		return invalid("The default branch isn't a branch name.")
	}
	return nil
}

func (h *handlers) createProject(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b projectBody
	if err := bind(c, 8<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if err := b.check(true); err != nil {
		platform.Fail(c, err)
		return
	}
	var p Project
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = scanProject(tx.QueryRow(ctx, `INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, color, repo_path, remote_url, default_branch, created_by)
			VALUES ($1, current_setting('app.workspace_id')::uuid, $2, $3, $4, $5, $6, $7, $8) RETURNING `+projectCols,
			newID(), cl.machine, strings.TrimSpace(b.Name), b.Color, b.RepoPath, b.RemoteURL, b.DefaultBranch, cl.userID))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	p.localView(cl)
	c.JSON(http.StatusCreated, p)
}

// projectForWrite finds a live project (not_found across workspaces), then
// checks the caller is the operator on its machine.
func (h *handlers) projectForWrite(c *gin.Context, cl caller) (Project, bool) {
	var pp Project
	id, err := idParam(c)
	if err == nil {
		err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
			p, err := scanProject(tx.QueryRow(ctx, `SELECT `+projectCols+` FROM fos_term_projects WHERE id = $1`, id))
			if err != nil {
				return notFoundIf(err)
			}
			if cl.demo {
				return errDemo
			}
			if !cl.operator {
				return errOperator
			}
			if !cl.onMachine(p.MachineID) {
				return platform.Forbidden("other_machine", "This project lives on another Mac. Change it in the FounderOS app there.")
			}
			pp = p
			return nil
		})
	}
	if err != nil {
		platform.Fail(c, err)
		return Project{}, false
	}
	return pp, true
}

func (h *handlers) patchProject(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	p, ok := h.projectForWrite(c, cl)
	if !ok {
		return
	}
	var b projectBody
	if err := bind(c, 8<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if b.RepoPath != "" {
		platform.Fail(c, invalid("A project's folder doesn't change; add the new folder as its own project."))
		return
	}
	if err := b.check(false); err != nil {
		platform.Fail(c, err)
		return
	}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = scanProject(tx.QueryRow(ctx, `UPDATE fos_term_projects SET
			name = coalesce(nullif($2, ''), name), color = coalesce($3, color),
			remote_url = coalesce($4, remote_url), default_branch = coalesce($5, default_branch)
			WHERE id = $1 RETURNING `+projectCols, p.ID, strings.TrimSpace(b.Name), b.Color, b.RemoteURL, b.DefaultBranch))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	p.localView(cl)
	c.JSON(http.StatusOK, p)
}

// deleteProject archives: nothing on disk is touched, and the row stays so
// a restore (or a re-import) finds it.
func (h *handlers) deleteProject(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	p, ok := h.projectForWrite(c, cl)
	if !ok {
		return
	}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		p, err = scanProject(tx.QueryRow(ctx, `UPDATE fos_term_projects SET deleted_at = coalesce(deleted_at, now()) WHERE id = $1 RETURNING `+projectCols, p.ID))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	p.localView(cl)
	c.JSON(http.StatusOK, p)
}

// ---- config approvals (T-27) ----

var reSHA = regexp.MustCompile(`^[0-9a-f]{64}$`)
var reSourceName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}(/[A-Za-z0-9._-]{1,64})?$`)

type approvalBody struct {
	ConfigSHA256 string   `json:"config_sha256"`
	Sources      []string `json:"sources"`
}

// Approval is the config-approval answer.
type Approval struct {
	ConfigSHA256 string     `json:"config_sha256"`
	Approved     bool       `json:"approved"`
	ApprovedAt   *time.Time `json:"approved_at"`
}

func (h *handlers) approve(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	p, ok := h.projectForWrite(c, cl)
	if !ok {
		return
	}
	var b approvalBody
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if !reSHA.MatchString(b.ConfigSHA256) || len(b.Sources) > 8 {
		platform.Fail(c, invalid("An approval names the SHA-256 of the commands and at most 8 file names."))
		return
	}
	for _, n := range b.Sources {
		if !reSourceName.MatchString(n) || strings.Contains("/"+n+"/", "/../") || strings.Contains("/"+n+"/", "/./") {
			platform.Fail(c, invalid("Sources are file names inside the project, never paths."))
			return
		}
	}
	if b.Sources == nil {
		b.Sources = []string{}
	}
	var at time.Time
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, sources, approved_by)
			VALUES (current_setting('app.workspace_id')::uuid, $1, $2, $3, $4)
			ON CONFLICT (workspace_id, project_id, config_sha256) DO UPDATE SET sources = EXCLUDED.sources
			RETURNING approved_at`, p.ID, b.ConfigSHA256, b.Sources, cl.userID).Scan(&at)
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, Approval{ConfigSHA256: b.ConfigSHA256, Approved: true, ApprovedAt: &at})
}

// getApproval answers whether the commands with this SHA-256 were approved
// for the project. Electron main asks before any script runs (T-27, S-I-09).
func (h *handlers) getApproval(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	p, ok := h.projectForWrite(c, cl)
	if !ok {
		return
	}
	sha := c.Query("sha256")
	if !reSHA.MatchString(sha) {
		platform.Fail(c, invalid("sha256 is the hex SHA-256 of the resolved commands."))
		return
	}
	out := Approval{ConfigSHA256: sha}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var at time.Time
		err := tx.QueryRow(ctx, `SELECT approved_at FROM fos_term_config_approvals WHERE project_id = $1 AND config_sha256 = $2`, p.ID, sha).Scan(&at)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		out.Approved, out.ApprovedAt = err == nil, &at
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// ---- workspaces (T-25) ----

func (h *handlers) listWorkspaces(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	var project *uuid.UUID
	if q := c.Query("project"); q != "" {
		id, err := uuid.Parse(q)
		if err != nil {
			platform.Fail(c, invalid("project is a project id."))
			return
		}
		project = &id
	}
	out := []Workspace{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+workspaceCols+` FROM fos_term_workspaces WHERE ($1::uuid IS NULL OR project_id = $1)
			AND (archived_at IS NULL OR $2) ORDER BY last_activity_at DESC NULLS LAST, created_at DESC`, project, c.Query("archived") == "true")
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			w, err := scanWorkspace(rows)
			if err != nil {
				return err
			}
			w.localView(cl)
			out = append(out, w)
		}
		return rows.Err()
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type workspaceBody struct {
	ProjectID  uuid.UUID `json:"project_id"`
	Kind       string    `json:"kind"`
	Path       string    `json:"path"`
	Branch     *string   `json:"branch"`
	BaseBranch *string   `json:"base_branch"`
	Name       string    `json:"name"`
}

func (h *handlers) createWorkspace(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b workspaceBody
	if err := bind(c, 8<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	switch {
	case !k10Kinds[b.Kind]:
		platform.Fail(c, invalid("kind is worktree, session or local."))
		return
	case !absPath(b.Path):
		platform.Fail(c, invalid("The folder must be an absolute path on this Mac."))
		return
	case !plainText(b.Name, 200):
		platform.Fail(c, invalid("A workspace needs a name of at most 200 characters."))
		return
	case !optBranch(b.Branch) || !optBranch(b.BaseBranch):
		platform.Fail(c, invalid("That isn't a branch name."))
		return
	}
	var w Workspace
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var machine uuid.UUID
		err := tx.QueryRow(ctx, `SELECT machine_id FROM fos_term_projects WHERE id = $1 AND deleted_at IS NULL`, b.ProjectID).Scan(&machine)
		if err != nil {
			return notFoundIf(err)
		}
		if !cl.onMachine(machine) {
			return platform.Forbidden("other_machine", "This project lives on another Mac.")
		}
		w, err = scanWorkspace(tx.QueryRow(ctx, `INSERT INTO fos_term_workspaces (id, workspace_id, project_id, machine_id, kind, path, branch, base_branch, name, last_activity_at, created_by)
			VALUES ($1, current_setting('app.workspace_id')::uuid, $2, $3, $4, $5, $6, $7, $8, now(), $9) RETURNING `+workspaceCols,
			newID(), b.ProjectID, machine, b.Kind, b.Path, b.Branch, b.BaseBranch, strings.TrimSpace(b.Name), cl.userID))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	w.localView(cl)
	c.JSON(http.StatusCreated, w)
}

// workspaceForWrite finds the row, then checks operator and machine.
func (h *handlers) workspaceForWrite(c *gin.Context, cl caller) (Workspace, bool) {
	var w Workspace
	id, err := idParam(c)
	if err == nil {
		err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
			var err error
			w, err = scanWorkspace(tx.QueryRow(ctx, `SELECT `+workspaceCols+` FROM fos_term_workspaces WHERE id = $1`, id))
			if err != nil {
				return notFoundIf(err)
			}
			if cl.demo {
				return errDemo
			}
			if !cl.operator {
				return errOperator
			}
			if !cl.onMachine(w.MachineID) {
				return platform.Forbidden("other_machine", "This workspace lives on another Mac.")
			}
			return nil
		})
	}
	if err != nil {
		platform.Fail(c, err)
		return w, false
	}
	return w, true
}

type workspacePatch struct {
	Action string  `json:"action"` // archive, restore, or empty for a rename
	Name   string  `json:"name"`
	Branch *string `json:"branch"`
}

func (h *handlers) patchWorkspace(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	w, ok := h.workspaceForWrite(c, cl)
	if !ok {
		return
	}
	var b workspacePatch
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if (b.Name != "" && !plainText(b.Name, 200)) || !optBranch(b.Branch) || (b.Action != "" && b.Action != "archive" && b.Action != "restore") {
		platform.Fail(c, invalid("A workspace change is archive, restore, a name or a branch."))
		return
	}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = scanWorkspace(tx.QueryRow(ctx, `UPDATE fos_term_workspaces SET
			name = coalesce(nullif($2, ''), name), branch = coalesce($3, branch),
			archived_at = CASE $4 WHEN 'archive' THEN coalesce(archived_at, now()) WHEN 'restore' THEN NULL ELSE archived_at END
			WHERE id = $1 RETURNING `+workspaceCols, w.ID, strings.TrimSpace(b.Name), b.Branch, b.Action))
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	w.localView(cl)
	c.JSON(http.StatusOK, w)
}

// ---- layouts (T-17's store; the pane tree is the renderer's) ----

// MaxLayoutBytes is the WorkspaceState cap (§3.4).
const MaxLayoutBytes = 64 << 10

var emptyLayout = json.RawMessage(`{"version":1,"tabs":[],"activeTabId":null}`)

func (h *handlers) getLayout(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	w, ok := h.workspaceForWrite(c, cl)
	if !ok {
		return
	}
	state := emptyLayout
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var raw []byte
		err := tx.QueryRow(ctx, `SELECT state FROM fos_term_layouts WHERE term_workspace_id = $1`, w.ID).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		state = raw
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", state)
}

func (h *handlers) putLayout(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	w, ok := h.workspaceForWrite(c, cl)
	if !ok {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(c.Request.Body, MaxLayoutBytes+1))
	if err != nil {
		platform.Fail(c, invalid("The body couldn't be read."))
		return
	}
	if len(raw) > MaxLayoutBytes {
		platform.Fail(c, &platform.Error{Status: http.StatusRequestEntityTooLarge, Code: "invalid", Reason: "too_large", Message: "A layout is at most 64 KB."})
		return
	}
	var st struct {
		Version int               `json:"version"`
		Tabs    []json.RawMessage `json:"tabs"`
	}
	if json.Unmarshal(raw, &st) != nil || st.Version != 1 || st.Tabs == nil || len(st.Tabs) > 32 {
		platform.Fail(c, invalid("A layout is a WorkspaceState v1 with at most 32 tabs."))
		return
	}
	err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_term_layouts (workspace_id, term_workspace_id, state, created_by)
			VALUES (current_setting('app.workspace_id')::uuid, $1, $2, $3)
			ON CONFLICT (term_workspace_id) DO UPDATE SET state = EXCLUDED.state`, w.ID, raw, cl.userID)
		return err
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", raw)
}
