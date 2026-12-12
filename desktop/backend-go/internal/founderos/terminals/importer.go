package terminals

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// The import commit (T-46, K10): Electron main's importer sends the rows the
// operator ticked as K10 records, and this writes them by reference. Every
// record is validated against K10 first (records.go), so an env value, an
// email, a token or a URL anywhere answers invalid and nothing is written.
// Re-import is idempotent on (machine_id, source, source_id): a changed name
// or branch updates the row, and nothing is deleted because it vanished
// from the source. The run's row and the activity entry carry counts only.
//
// CR82: a ticked project the owner removed from Terminals (deleted_at set,
// DELETE /projects/{id}) is restored by its re-import: deleted_at is cleared
// and it counts as restored, as do its existing workspaces, which come back
// into view with it. Nothing else restores a removed project.

// MaxImportBytes caps the body: Brody's install is 18 projects, 98
// workspaces and 19 presets, far under this.
const MaxImportBytes = 2 << 20

type importBody struct {
	MachineID  uuid.UUID         `json:"machine_id"`
	Projects   []json.RawMessage `json:"projects"`
	Workspaces []json.RawMessage `json:"workspaces"`
	Presets    []json.RawMessage `json:"presets"`
	// Counts is the preview's tally per source, numbers only (§5, 326).
	Counts map[string]SourceCounts `json:"counts"`
}

// SourceCounts is one source's tally.
type SourceCounts struct {
	Projects   int            `json:"projects"`
	Workspaces int            `json:"workspaces"`
	Presets    int            `json:"presets"`
	Skipped    map[string]int `json:"skipped,omitempty"`
}

// ImportResult is the commit's answer. Restored counts projects whose
// removal the import undid, and their existing workspaces (CR82); they are
// in neither Created nor Updated.
type ImportResult struct {
	Created  ImportTally  `json:"created"`
	Updated  ImportTally  `json:"updated"`
	Restored ImportTally  `json:"restored"`
	Skipped  []ImportSkip `json:"skipped"`
}

type ImportTally struct {
	Projects   int `json:"projects"`
	Workspaces int `json:"workspaces"`
	Presets    int `json:"presets"`
}

// ImportSkip names a record by its position and kind, with a K10 reason.
type ImportSkip struct {
	Kind   string `json:"kind"`
	Index  int    `json:"index"`
	Reason string `json:"reason"`
}

// RejectArg reports whether a preset argument is on S's one bypass-flag
// list (S-H-04, CR65): security.IsBypassFlag, Go's mirror of
// bypass-flags.ts, held equal to it by TestBypassFlagListsAgree.
var RejectArg = security.IsBypassFlag

func (h *handlers) importCommit(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if err := cl.needLocal(); err != nil {
		platform.Fail(c, err)
		return
	}
	var b importBody
	if err := bind(c, MaxImportBytes, &b); err != nil {
		platform.Fail(c, err)
		return
	}
	res, err := h.s.Import(c.Request.Context(), cl, b)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// Import validates every record, then writes them in one transaction.
func (s *Service) Import(ctx context.Context, cl caller, b importBody) (ImportResult, error) {
	res := ImportResult{Skipped: []ImportSkip{}}
	if b.MachineID != cl.machine {
		return res, platform.Forbidden("other_machine", "An import is committed from the Mac it was read on.")
	}
	if len(b.Projects) > 1000 || len(b.Workspaces) > 5000 || len(b.Presets) > 200 || len(b.Counts) > 16 {
		return res, invalid("That import is larger than one install holds.")
	}
	for src, n := range b.Counts {
		if !k10Sources[src] || n.Projects < 0 || n.Workspaces < 0 || n.Presets < 0 || len(n.Skipped) > len(SkipReasons) {
			return res, invalid("counts are per K10 source, numbers only.")
		}
		for r, k := range n.Skipped {
			if !SkipReasons[r] || k < 0 {
				return res, invalid("skip reasons are K10's.")
			}
		}
	}
	projects := make([]ProjectRecord, 0, len(b.Projects))
	for i, raw := range b.Projects {
		p, err := ParseProject(raw)
		if err != nil {
			return res, invalid(fmt.Sprintf("projects[%d] isn't a K10 project (%s).", i, err))
		}
		if p.MachineID != cl.machine.String() {
			return res, invalid(fmt.Sprintf("projects[%d] names another machine.", i))
		}
		projects = append(projects, p)
	}
	workspaces := make([]WorkspaceRecord, 0, len(b.Workspaces))
	for i, raw := range b.Workspaces {
		w, err := ParseWorkspace(raw)
		if err != nil {
			return res, invalid(fmt.Sprintf("workspaces[%d] isn't a K10 workspace (%s).", i, err))
		}
		workspaces = append(workspaces, w)
	}
	presets := make([]PresetRecord, 0, len(b.Presets))
	for i, raw := range b.Presets {
		p, err := ParsePreset(raw)
		if err != nil {
			return res, invalid(fmt.Sprintf("presets[%d] isn't a K10 preset (%s).", i, err))
		}
		presets = append(presets, p)
	}

	started := s.Now().UTC()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		// Record id -> row id, so a workspace finds its project by the
		// project record it names in this batch.
		rowOf := map[string]uuid.UUID{}
		restoredRow := map[uuid.UUID]bool{}
		for _, p := range projects {
			var id uuid.UUID
			var inserted, restored bool
			// prior reads the row as it was before this statement (one
			// snapshot), so restored is true only for a removed row.
			err := tx.QueryRow(ctx, `WITH prior AS (
					SELECT deleted_at IS NOT NULL AS was_deleted FROM fos_term_projects
					WHERE workspace_id = current_setting('app.workspace_id')::uuid AND machine_id = $2 AND source = $8 AND source_id = $9)
				INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, color, repo_path, remote_url, default_branch, source, source_id, tool, created_by)
				VALUES ($1, current_setting('app.workspace_id')::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
				ON CONFLICT (workspace_id, machine_id, source, source_id) DO UPDATE SET
					name = EXCLUDED.name, color = coalesce(EXCLUDED.color, fos_term_projects.color),
					repo_path = EXCLUDED.repo_path, remote_url = coalesce(EXCLUDED.remote_url, fos_term_projects.remote_url),
					default_branch = coalesce(EXCLUDED.default_branch, fos_term_projects.default_branch), tool = EXCLUDED.tool,
					deleted_at = NULL
				RETURNING id, (xmax = 0), coalesce((SELECT was_deleted FROM prior), false)`,
				mustUUID(p.ID), cl.machine, p.Name, kitColor(p.Color), p.RepoPath, p.RemoteURL, p.DefaultBranch, p.Source, p.SourceID, p.Tool, cl.userID).Scan(&id, &inserted, &restored)
			if err != nil {
				return err
			}
			rowOf[p.ID] = id
			if !inserted && restored {
				restoredRow[id] = true
				res.Restored.Projects++
				continue
			}
			tally(&res, inserted).Projects++
		}
		for i, w := range workspaces {
			pid, ok := rowOf[w.ProjectID]
			if !ok {
				return invalid(fmt.Sprintf("workspaces[%d] names a project that isn't in this import.", i))
			}
			name := path.Base(w.Path)
			if w.Branch != nil && *w.Branch != "" {
				name = *w.Branch
			}
			if r := []rune(name); len(r) > 200 {
				name = string(r[:200])
			}
			archived := w.Archived != nil && *w.Archived
			var inserted bool
			err := tx.QueryRow(ctx, `INSERT INTO fos_term_workspaces (id, workspace_id, project_id, machine_id, kind, path, branch, name, source, source_id, archived_at, created_by)
				VALUES ($1, current_setting('app.workspace_id')::uuid, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10 THEN now() END, $11)
				ON CONFLICT (workspace_id, machine_id, source, source_id) DO UPDATE SET
					project_id = EXCLUDED.project_id, kind = EXCLUDED.kind, path = EXCLUDED.path,
					branch = EXCLUDED.branch, name = EXCLUDED.name
				RETURNING (xmax = 0)`,
				mustUUID(w.ID), pid, cl.machine, w.Kind, w.Path, w.Branch, name, w.Source, w.SourceID, archived, cl.userID).Scan(&inserted)
			if err != nil {
				return err
			}
			if !inserted && restoredRow[pid] {
				res.Restored.Workspaces++
				continue
			}
			tally(&res, inserted).Workspaces++
		}
		for i, p := range presets {
			if presetRefused(p) {
				res.Skipped = append(res.Skipped, ImportSkip{Kind: "preset", Index: i, Reason: "bypass_flag"})
				continue
			}
			if p.Source == "detector" || p.Source == "disk" {
				res.Skipped = append(res.Skipped, ImportSkip{Kind: "preset", Index: i, Reason: "parse_error"})
				continue
			}
			args, _ := json.Marshal(p.Args)
			var inserted bool
			err := tx.QueryRow(ctx, `INSERT INTO fos_term_presets (id, workspace_id, machine_id, source, source_id, label, command, args, prompt_transport, prompt_args, resume_args, fork_args, session_id_args, created_by)
				VALUES ($1, current_setting('app.workspace_id')::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
				ON CONFLICT (workspace_id, machine_id, source, source_id) WHERE machine_id IS NOT NULL DO UPDATE SET
					label = EXCLUDED.label, command = EXCLUDED.command, args = EXCLUDED.args,
					prompt_transport = EXCLUDED.prompt_transport, prompt_args = EXCLUDED.prompt_args,
					resume_args = EXCLUDED.resume_args, fork_args = EXCLUDED.fork_args, session_id_args = EXCLUDED.session_id_args
				RETURNING (xmax = 0)`,
				mustUUID(p.ID), cl.machine, p.Source, PresetSourceID(p), p.Label, p.Command, args, p.PromptTransport,
				jsonList(p.PromptArgs), jsonList(p.ResumeArgs), jsonList(p.ForkArgs), jsonList(p.SessionIDArgs), cl.userID).Scan(&inserted)
			if err != nil {
				return err
			}
			tally(&res, inserted).Presets++
		}
		counts, _ := json.Marshal(b.Counts)
		if b.Counts == nil {
			counts = []byte("{}")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_term_imports (workspace_id, machine_id, started_at, finished_at, counts, created_by)
			VALUES (current_setting('app.workspace_id')::uuid, $1, $2, now(), $3, $4)`, cl.machine, started, counts, cl.userID); err != nil {
			return err
		}
		// The activity log gets counts, never a path or a name (§3.12).
		total := res.Created.Projects + res.Updated.Projects + res.Restored.Projects
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{
			Topic: platform.TopicActivity, Type: "terminals.imported", SubjectKind: "terminals",
			Summary: fmt.Sprintf("Imported %d projects, %d workspaces and %d presets from other tools.", total,
				res.Created.Workspaces+res.Updated.Workspaces+res.Restored.Workspaces, res.Created.Presets+res.Updated.Presets),
			Data: map[string]any{"created": res.Created, "updated": res.Updated, "restored": res.Restored, "skipped": len(res.Skipped), "sources": b.Counts},
		})
		return err
	})
	return res, err
}

func tally(r *ImportResult, inserted bool) *ImportTally {
	if inserted {
		return &r.Created
	}
	return &r.Updated
}

func mustUUID(s string) uuid.UUID {
	id, err := uuid.Parse(s)
	if err != nil {
		return newID()
	}
	return id
}

// kitColor keeps a colour only when it fits the kit-token column; an
// imported hex colour is dropped rather than drawn raw (every colour is a
// token).
func kitColor(c *string) *string {
	if c == nil || !reKitTok.MatchString(*c) || strings.HasPrefix(*c, "#") {
		return nil
	}
	return c
}

func jsonList(v []string) any {
	if v == nil {
		return nil
	}
	b, _ := json.Marshal(v)
	return b
}

func presetRefused(p PresetRecord) bool {
	for _, l := range [][]string{{p.Command}, p.Args, p.PromptArgs, p.ResumeArgs, p.ForkArgs, p.SessionIDArgs} {
		for _, a := range l {
			if RejectArg(a) {
				return true
			}
		}
	}
	return false
}

// PresetSourceID is an imported preset's stable key. K10's Preset has no
// source_id, so the key is derived from what identifies a harness config at
// its source: the command and the label. The same config re-imported gets
// the same key; a renamed one is a new row.
func PresetSourceID(p PresetRecord) string {
	sum := sha256.Sum256([]byte(p.Source + "\x00" + p.Command + "\x00" + p.Label))
	return "cfg:" + hex.EncodeToString(sum[:12])
}

func (h *handlers) listImports(c *gin.Context) {
	cl, ok := h.caller(c)
	if !ok {
		return
	}
	if !cl.operator {
		platform.Fail(c, errOperator)
		return
	}
	out := []ImportRun{}
	err := h.s.tx(c.Request.Context(), func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id, machine_id, started_at, finished_at, counts FROM fos_term_imports ORDER BY started_at DESC LIMIT 50`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r ImportRun
			var raw []byte
			if err := rows.Scan(&r.ID, &r.MachineID, &r.StartedAt, &r.FinishedAt, &raw); err != nil {
				return err
			}
			_ = json.Unmarshal(raw, &r.Counts)
			out = append(out, r)
		}
		return rows.Err()
	})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

var _ = time.Second
