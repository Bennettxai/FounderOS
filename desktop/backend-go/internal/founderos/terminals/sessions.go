package terminals

import (
	"context"
	"encoding/json"
	"net/http"
	"path"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Status values (§3.9, K7 terminal.status).
var (
	reDaemonID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	reReason   = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
)

var statuses = map[string]bool{"idle": true, "working": true, "needs_attention": true, "finished": true, "exited": true}

// sessionVisible is the list rule: a local session only to the operator, a
// cloud one to its owner, or to every member once shared with the workspace.
const sessionVisible = `((transport = 'local' AND $1) OR (transport = 'cloud' AND (created_by = $2 OR visibility = 'workspace')))`

func (h *handlers) listSessions(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	out := []Session{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+sessionCols+` FROM fos_term_sessions WHERE `+sessionVisible+`
			AND (ended_at IS NULL OR ended_at > now() - interval '1 day') ORDER BY created_at DESC LIMIT 500`, cl.operator, cl.userID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			s, err := scanSession(rows)
			if err != nil {
				return err
			}
			out = append(out, s)
		}
		return rows.Err()
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

type sessionBody struct {
	Transport        string     `json:"transport"`
	TermWorkspaceID  *uuid.UUID `json:"term_workspace_id"`
	ComputerID       *uuid.UUID `json:"computer_id"`
	DaemonSessionID  *string    `json:"daemon_session_id"`
	Title            string     `json:"title"`
	PresetID         *uuid.UUID `json:"preset_id"`
	HarnessSessionID *uuid.UUID `json:"harness_session_id"`
}

func (h *handlers) createSession(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	var b sessionBody
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	if b.Title == "" {
		b.Title = "Terminal"
	}
	if !plainText(b.Title, 120) || (b.DaemonSessionID != nil && !reDaemonID.MatchString(*b.DaemonSessionID)) {
		platform.Fail(c, invalid("A session has a title of at most 120 characters."))
		return
	}
	s, err := h.s.CreateSession(c.Request.Context(), cl, b)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, s)
}

// CreateSession writes a session row: local ones only for the operator on
// this Mac, in a workspace on this Mac; cloud ones for a manager or above,
// on a cloud computer of this workspace (M06's roles).
func (s *Service) CreateSession(ctx context.Context, cl caller, b sessionBody) (Session, error) {
	var out Session
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		switch b.Transport {
		case "local":
			if err := cl.needLocal(); err != nil {
				return err
			}
			if b.ComputerID != nil {
				return invalid("A local session runs on this Mac, not a computer.")
			}
			if b.TermWorkspaceID != nil {
				var machine uuid.UUID
				if err := tx.QueryRow(ctx, `SELECT machine_id FROM fos_term_workspaces WHERE id = $1`, *b.TermWorkspaceID).Scan(&machine); err != nil {
					return notFoundIf(err)
				}
				if machine != cl.machine {
					return platform.Forbidden("other_machine", "This workspace lives on another Mac.")
				}
			}
			var err error
			out, err = scanSession(tx.QueryRow(ctx, `INSERT INTO fos_term_sessions (id, workspace_id, term_workspace_id, transport, machine_id, daemon_session_id, title, preset_id, harness_session_id, created_by)
				VALUES ($1, current_setting('app.workspace_id')::uuid, $2, 'local', $3, $4, $5, $6, $7, $8) RETURNING `+sessionCols,
				newID(), b.TermWorkspaceID, cl.machine, b.DaemonSessionID, strings.TrimSpace(b.Title), b.PresetID, b.HarnessSessionID, cl.userID))
			return err
		case "cloud":
			if !cl.role.AtLeast(platform.RoleManager) {
				return platform.Forbidden("role", "Cloud terminals open for managers and above.")
			}
			if b.ComputerID == nil {
				return invalid("A cloud session names its computer.")
			}
			var kind string
			if err := tx.QueryRow(ctx, `SELECT kind FROM fos_computers WHERE id = $1 AND deleted_at IS NULL`, *b.ComputerID).Scan(&kind); err != nil {
				return notFoundIf(err)
			}
			if kind == "own_machine" {
				return invalid("A cloud session runs on a cloud computer.")
			}
			var err error
			out, err = scanSession(tx.QueryRow(ctx, `INSERT INTO fos_term_sessions (id, workspace_id, term_workspace_id, transport, computer_id, title, preset_id, harness_session_id, created_by)
				VALUES ($1, current_setting('app.workspace_id')::uuid, $2, 'cloud', $3, $4, $5, $6, $7) RETURNING `+sessionCols,
				newID(), b.TermWorkspaceID, *b.ComputerID, strings.TrimSpace(b.Title), b.PresetID, b.HarnessSessionID, cl.userID))
			return notFoundIf(err)
		default:
			return invalid("transport is local or cloud.")
		}
	})
	return out, err
}

type sessionPatch struct {
	Status          *string `json:"status"`
	ExitCode        *int    `json:"exit_code"`
	EndedReason     *string `json:"ended_reason"`
	Title           *string `json:"title"`
	Visibility      *string `json:"visibility"`
	DaemonSessionID *string `json:"daemon_session_id"`
	WindowID        *string `json:"window_id"`
}

// sessionForWrite: local sessions change only for the operator on their
// Mac; cloud ones for their owner or a manager and above.
func (s *Service) sessionForWrite(ctx context.Context, tx pgx.Tx, cl caller, id uuid.UUID) (Session, error) {
	row, err := scanSession(tx.QueryRow(ctx, `SELECT `+sessionCols+` FROM fos_term_sessions WHERE id = $1`, id))
	if err != nil {
		return row, notFoundIf(err)
	}
	if row.Transport == "local" {
		if !cl.operator {
			// A local session is invisible to anyone but the operator.
			return row, platform.NotFound()
		}
		if row.MachineID == nil || !cl.onMachine(*row.MachineID) {
			return row, platform.Forbidden("other_machine", "This terminal runs on another Mac.")
		}
		return row, nil
	}
	if row.CreatedBy != cl.userID && row.Visibility != "workspace" {
		return row, platform.NotFound()
	}
	if row.CreatedBy != cl.userID && !cl.role.AtLeast(platform.RoleManager) {
		return row, platform.Forbidden("role", "Only the person who opened this terminal, or a manager, can change it.")
	}
	return row, nil
}

func (h *handlers) patchSession(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	id, err := idParam(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	var b sessionPatch
	var prev Session
	if err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		prev, err = h.s.sessionForWrite(ctx, tx, cl, id)
		return err
	}); err != nil {
		platform.Fail(c, err)
		return
	}
	if err := bind(c, 4<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	switch {
	case b.Status != nil && !statuses[*b.Status]:
		platform.Fail(c, invalid("status is idle, working, needs_attention, finished or exited."))
		return
	case b.Title != nil && !plainText(*b.Title, 120):
		platform.Fail(c, invalid("A title is at most 120 characters."))
		return
	case b.EndedReason != nil && !reReason.MatchString(*b.EndedReason):
		platform.Fail(c, invalid("ended_reason is a short snake_case word."))
		return
	case b.DaemonSessionID != nil && !reDaemonID.MatchString(*b.DaemonSessionID):
		platform.Fail(c, invalid("That isn't a daemon session id."))
		return
	case b.WindowID != nil && !reUUID.MatchString(*b.WindowID):
		platform.Fail(c, invalid("window_id is a window id."))
		return
	case b.Visibility != nil && *b.Visibility != "private" && *b.Visibility != "workspace":
		platform.Fail(c, invalid("visibility is private or workspace."))
		return
	case b.Visibility != nil && *b.Visibility == "workspace" && prev.Transport != "cloud":
		// K2: terminal_local is never shareable (T-39).
		platform.Fail(c, platform.Forbidden("not_shareable", "A terminal on this Mac is never shared. Only cloud terminals can be."))
		return
	}
	s, err := h.s.UpdateSession(c.Request.Context(), id, b)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, s)
}

// UpdateSession applies a patch and, when the status changed, sends
// terminal.status to the workspace's members (T-36, K7).
func (s *Service) UpdateSession(ctx context.Context, id uuid.UUID, b sessionPatch) (Session, error) {
	var out Session
	var changed bool
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var prevStatus string
		if err := tx.QueryRow(ctx, `SELECT status FROM fos_term_sessions WHERE id = $1 FOR UPDATE`, id).Scan(&prevStatus); err != nil {
			return notFoundIf(err)
		}
		var err error
		out, err = scanSession(tx.QueryRow(ctx, `UPDATE fos_term_sessions SET
			status = coalesce($2, status),
			exit_code = coalesce($3, exit_code),
			ended_reason = coalesce($4, ended_reason),
			title = coalesce($5, title),
			visibility = coalesce($6, visibility),
			daemon_session_id = coalesce($7, daemon_session_id),
			ended_at = CASE WHEN coalesce($2, status) = 'exited' THEN coalesce(ended_at, now()) ELSE NULL END
			WHERE id = $1 RETURNING `+sessionCols, id, b.Status, b.ExitCode, b.EndedReason, b.Title, b.Visibility, b.DaemonSessionID))
		if err != nil {
			return err
		}
		changed = out.Status != prevStatus
		return nil
	})
	if err == nil && changed {
		var win *string
		if b.WindowID != nil {
			win = b.WindowID
		}
		s.PublishStatus(ctx, out.ID, win, out.Status)
	}
	return out, err
}

// StatusEvent is K7's terminal.status (P-T-2, CR73).
type StatusEvent struct {
	SessionID uuid.UUID `json:"session_id"`
	WindowID  *string   `json:"window_id,omitempty"`
	Status    string    `json:"status"`
	At        int64     `json:"at"`
}

// StatusTopic is the SSE event name on the workspace stream. It goes to
// members only: the guest projection (M) drops it, and K7 says a guest never
// receives it.
const StatusTopic = "terminal.status"

// StreamTopic is the workspace stream topic terminal.status rides on: the SSE
// event name, and the web's `terminals` topic (web/src/api/events.ts), whose
// listeners read the event's type.
const StreamTopic = "terminals"

// PublishStatus sends terminal.status on the scope's workspace stream.
func (s *Service) PublishStatus(ctx context.Context, session uuid.UUID, window *string, status string) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || s.d.Events == nil {
		return
	}
	at := s.Now().UTC()
	data, _ := json.Marshal(StatusEvent{SessionID: session, WindowID: window, Status: status, At: at.UnixMilli()})
	id := session.String()
	s.d.Events.Publish(context.WithoutCancel(ctx), platform.Event{
		Topic: StreamTopic, Type: StatusTopic, SubjectID: &id, At: at, Data: data, WorkspaceID: sc.WorkspaceID,
	})
}

// ---- Move to cloud (T-38, Q-T-9) ----

type moveBody struct {
	ComputerID      uuid.UUID `json:"computer_id"`
	UnpushedCommits int       `json:"unpushed_commits"`
	Dirty           int       `json:"dirty_files"`
}

// MoveResult is POST /sessions/{id}/move-to-cloud: the new cloud session and
// the exact lines its pane types to continue on the branch.
type MoveResult struct {
	CloudSession Session    `json:"cloud_session"`
	Commands     []string   `json:"commands"`
	Branch       string     `json:"branch"`
	ResumePreset *uuid.UUID `json:"resume_preset_id"`
}

// moveToCloud continues the work on a cloud machine at the pushed branch. It
// never moves a process (Q-T-9): with unpushed commits it answers 409 with
// the count and the exact push line, and the local session stays.
func (h *handlers) moveToCloud(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	id, err := idParam(c)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	var local Session
	var w Workspace
	var remote *string
	err = h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		local, err = h.s.sessionForWrite(ctx, tx, cl, id)
		if err != nil {
			return err
		}
		if local.Transport != "local" || local.TermWorkspaceID == nil {
			return invalid("Move to cloud takes a terminal in a workspace on this Mac.")
		}
		w, err = scanWorkspace(tx.QueryRow(ctx, `SELECT `+workspaceCols+` FROM fos_term_workspaces WHERE id = $1`, *local.TermWorkspaceID))
		if err != nil {
			return notFoundIf(err)
		}
		return tx.QueryRow(ctx, `SELECT remote_url FROM fos_term_projects WHERE id = $1`, w.ProjectID).Scan(&remote)
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if !cl.role.AtLeast(platform.RoleManager) {
		platform.Fail(c, platform.Forbidden("role", "Cloud terminals open for managers and above."))
		return
	}
	var b moveBody
	if err := bind(c, 1<<10, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	branch := ""
	if w.Branch != nil {
		branch = *w.Branch
	}
	switch {
	case remote == nil:
		platform.Fail(c, platform.Conflict("conflict", "This project has no https remote, so a cloud machine can't fetch it.").WithReason("no_remote"))
		return
	case branch == "":
		platform.Fail(c, platform.Conflict("conflict", "This workspace has no branch to continue on.").WithReason("no_branch"))
		return
	case b.UnpushedCommits > 0:
		platform.Fail(c, platform.Conflict("conflict", "Push this branch first, then move it to the cloud.").WithReason("unpushed").
			WithDetail(map[string]any{"commits": b.UnpushedCommits, "push": "git push -u origin " + shellQuote(branch)}))
		return
	}
	title := local.Title
	if r := []rune(title); len(r) > 110 {
		title = string(r[:110])
	}
	cloud, err := h.s.CreateSession(c.Request.Context(), cl, sessionBody{
		Transport: "cloud", TermWorkspaceID: local.TermWorkspaceID, ComputerID: &b.ComputerID,
		Title: title + " (cloud)", PresetID: local.PresetID,
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, MoveResult{CloudSession: cloud, Commands: MoveCommands(*remote, branch), Branch: branch, ResumePreset: local.PresetID})
}

// MoveCommands are the lines a cloud pane runs to continue on branch: clone
// or fetch the remote, then check out the branch. Every value is quoted.
func MoveCommands(remote, branch string) []string {
	name := strings.TrimSuffix(path.Base(strings.TrimRight(remote, "/")), ".git")
	if name == "" || name == "." || name == "/" {
		name = "repo"
	}
	dir := "$HOME/work/" + shellQuote(name)
	return []string{
		"mkdir -p \"$HOME/work\"",
		"if [ -d " + dir + "/.git ]; then git -C " + dir + " fetch origin " + shellQuote(branch) + "; else git clone " + shellQuote(remote) + " " + dir + "; fi",
		"cd " + dir + " && git checkout " + shellQuote(branch) + " && git pull --ff-only origin " + shellQuote(branch),
	}
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
