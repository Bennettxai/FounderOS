package terminals

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Project is a TermProject (§6.1). RepoPath is null unless the caller is the
// operator on the row's own machine (SPEC §6).
type Project struct {
	ID            uuid.UUID  `json:"id"`
	MachineID     uuid.UUID  `json:"machine_id"`
	Name          string     `json:"name"`
	Color         *string    `json:"color"`
	RepoPath      *string    `json:"repo_path"`
	RemoteURL     *string    `json:"remote_url"`
	DefaultBranch *string    `json:"default_branch"`
	Source        string     `json:"source"`
	SourceID      *string    `json:"source_id"`
	Tool          *string    `json:"tool,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	DeletedAt     *time.Time `json:"deleted_at"`
}

// Workspace is a TermWorkspace (§6.1). Path follows Project.RepoPath's rule.
type Workspace struct {
	ID             uuid.UUID  `json:"id"`
	ProjectID      uuid.UUID  `json:"project_id"`
	MachineID      uuid.UUID  `json:"machine_id"`
	Kind           string     `json:"kind"`
	Path           *string    `json:"path"`
	Branch         *string    `json:"branch"`
	BaseBranch     *string    `json:"base_branch"`
	Name           string     `json:"name"`
	Source         string     `json:"source"`
	SourceID       *string    `json:"source_id"`
	ArchivedAt     *time.Time `json:"archived_at"`
	LastActivityAt *time.Time `json:"last_activity_at"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
}

// Session is a TermSession (§6.1). It never carries bytes.
type Session struct {
	ID               uuid.UUID  `json:"id"`
	TermWorkspaceID  *uuid.UUID `json:"term_workspace_id"`
	Transport        string     `json:"transport"`
	MachineID        *uuid.UUID `json:"machine_id"`
	ComputerID       *uuid.UUID `json:"computer_id"`
	DaemonSessionID  *string    `json:"daemon_session_id"`
	Title            string     `json:"title"`
	PresetID         *uuid.UUID `json:"preset_id"`
	HarnessSessionID *uuid.UUID `json:"harness_session_id"`
	Status           string     `json:"status"`
	ExitCode         *int       `json:"exit_code"`
	EndedReason      *string    `json:"ended_reason"`
	Visibility       string     `json:"visibility"`
	CreatedBy        string     `json:"created_by"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
	EndedAt          *time.Time `json:"ended_at"`
}

// ImportRun is GET /imports: counts only.
type ImportRun struct {
	ID         uuid.UUID      `json:"id"`
	MachineID  uuid.UUID      `json:"machine_id"`
	StartedAt  time.Time      `json:"started_at"`
	FinishedAt *time.Time     `json:"finished_at"`
	Counts     map[string]any `json:"counts"`
}

const projectCols = `id, machine_id, name, color, repo_path, remote_url, default_branch, source, source_id, tool, created_at, updated_at, deleted_at`

func scanProject(r pgx.Row) (Project, error) {
	var p Project
	var path string
	err := r.Scan(&p.ID, &p.MachineID, &p.Name, &p.Color, &path, &p.RemoteURL, &p.DefaultBranch, &p.Source, &p.SourceID, &p.Tool, &p.CreatedAt, &p.UpdatedAt, &p.DeletedAt)
	p.RepoPath = &path
	return p, err
}

const workspaceCols = `id, project_id, machine_id, kind, path, branch, base_branch, name, source, source_id, archived_at, last_activity_at, created_at, updated_at`

func scanWorkspace(r pgx.Row) (Workspace, error) {
	var w Workspace
	var path string
	err := r.Scan(&w.ID, &w.ProjectID, &w.MachineID, &w.Kind, &path, &w.Branch, &w.BaseBranch, &w.Name, &w.Source, &w.SourceID, &w.ArchivedAt, &w.LastActivityAt, &w.CreatedAt, &w.UpdatedAt)
	w.Path = &path
	return w, err
}

const sessionCols = `id, term_workspace_id, transport, machine_id, computer_id, daemon_session_id, title, preset_id, harness_session_id, status, exit_code, ended_reason, visibility, created_by, created_at, updated_at, ended_at`

func scanSession(r pgx.Row) (Session, error) {
	var s Session
	err := r.Scan(&s.ID, &s.TermWorkspaceID, &s.Transport, &s.MachineID, &s.ComputerID, &s.DaemonSessionID, &s.Title, &s.PresetID, &s.HarnessSessionID, &s.Status, &s.ExitCode, &s.EndedReason, &s.Visibility, &s.CreatedBy, &s.CreatedAt, &s.UpdatedAt, &s.EndedAt)
	return s, err
}

// localView hides machine-local paths unless the caller is the operator on
// that machine (§3.7, §5 "Local-only data").
func (p *Project) localView(c caller) {
	if !c.onMachine(p.MachineID) {
		p.RepoPath = nil
	}
}

func (w *Workspace) localView(c caller) {
	if !c.onMachine(w.MachineID) {
		w.Path = nil
	}
}

var errNoRow = errors.New("no row")

func notFoundIf(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return platform.NotFound()
	}
	return err
}

func (s *Service) tx(ctx context.Context, fn platform.TxFunc) error {
	return platform.WithWorkspaceTx(ctx, s.d.DB, fn)
}

// ownMachine reports whether id is a live own_machine row in the scope's
// workspace (M06 §6.4, Q-T-8).
func ownMachine(ctx context.Context, tx pgx.Tx, id uuid.UUID) (bool, error) {
	if id == uuid.Nil {
		return false, nil
	}
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_computers WHERE id = $1 AND kind = 'own_machine' AND deleted_at IS NULL)`, id).Scan(&ok)
	return ok, err
}

func newID() uuid.UUID {
	id, err := uuid.NewV7()
	if err != nil {
		return uuid.New()
	}
	return id
}
