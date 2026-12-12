package importglados

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// BatchSize is rows per transaction (W09 §7.2).
const BatchSize = 200

// Importer is one run.
type Importer struct {
	d     *platform.Deps
	src   *Source
	o     Options
	rep   *Report
	ctx   context.Context
	runID uuid.UUID
	lib   library
	store *storage.Store
	ws    uuid.UUID

	// What this run imports or finds, for the links between entities.
	styles     map[string]uuid.UUID // GladOS slug → FounderOS id (imported or written)
	styleNames map[string]string
	demoEdits  map[string]string    // GladOS edit id → style slug
	edits      map[string]uuid.UUID // GladOS edit id → FounderOS id (imported this run or before)
	rules      map[int64]uuid.UUID
	ideas      map[int64]uuid.UUID
	notes      map[int64]uuid.UUID
	skillVer   map[string]string // slug → mirror version (for style pins)
	mirrorHeld bool              // a worker-synced mirror exists: the import doesn't write fos_studio_skills (D22)
}

// ErrBlocked is an apply refused because the dry run's plan has a blocking item.
var ErrBlocked = errors.New("blocked")

// Run imports (or, without --apply, plans) one snapshot into one workspace.
// It returns the report; refusals are ErrRefused, flag problems ErrUsage.
func Run(ctx context.Context, d *platform.Deps, o Options) (*Report, error) {
	if d == nil || d.DB == nil {
		return nil, refused("no database: set FOS_DATABASE_URL to the fos_app login")
	}
	mode := "dry"
	if o.Apply {
		mode = "apply"
	}
	if len(o.Only) == 0 {
		o.Only = DefaultOnly()
	}
	rep := newReport(mode, o)
	rep.StartedAt = d.Now().UTC()
	if err := checkRole(ctx, d, o.Workspace, o.As); err != nil {
		return rep, err
	}
	src, err := Open(o.SQLite)
	if err != nil {
		return rep, err
	}
	defer src.Close()
	rep.SourceSHA = src.SHA256()
	if o.Library != "" {
		st, err := statDir(o.Library)
		if err != nil {
			return rep, refused("the Library %q isn't a folder: %v", o.Library, err)
		}
		o.Library = st
	}
	im := &Importer{d: d, src: src, o: o, rep: rep, ws: o.Workspace, lib: library{root: o.Library}, store: storage.From(d),
		ctx:    platform.JobScope(context.WithoutCancel(ctx), o.Workspace, "import:glados"),
		styles: map[string]uuid.UUID{}, styleNames: map[string]string{}, demoEdits: map[string]string{}, edits: map[string]uuid.UUID{},
		rules: map[int64]uuid.UUID{}, ideas: map[int64]uuid.UUID{}, notes: map[int64]uuid.UUID{}, skillVer: map[string]string{}}
	if err := im.refuseDemo(); err != nil {
		return rep, err
	}
	if err := im.openRun(mode); err != nil {
		return rep, err
	}
	if err := im.steps(); err != nil {
		return rep, err
	}
	rep.FinishedAt = d.Now().UTC()
	if err := im.closeRun(); err != nil {
		return rep, err
	}
	return rep, nil
}

func (im *Importer) tx(fn func(ctx context.Context, tx pgx.Tx) error) error {
	return platform.WithWorkspaceTx(im.ctx, im.d.DB, fn)
}

// checkRole: --as must be an active owner or admin of --workspace (W09-40).
func checkRole(ctx context.Context, d *platform.Deps, ws uuid.UUID, as string) error {
	var isOwner *bool
	var isMember bool
	var role, roleName, status *string
	// Inside the run's workspace transaction (FORCE RLS as fos_app); fos_member_role answers for this one pair.
	err := platform.WithWorkspaceTx(platform.JobScope(ctx, ws, "import:glados"), d.DB, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT is_owner, is_member, role, role_name, status FROM fos_member_role($1, $2)`, ws, as).Scan(&isOwner, &isMember, &role, &roleName, &status)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return refused("workspace %s doesn't exist", ws)
	}
	if err != nil {
		return err
	}
	if isOwner != nil && *isOwner {
		return nil
	}
	r := max(platform.ParseRole(deref(role)), platform.ParseRole(deref(roleName)))
	if isMember && (status == nil || *status == "active") && r.AtLeast(platform.RoleAdmin) {
		return nil
	}
	return refused("--as %s isn't an owner or admin of workspace %s", as, ws)
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// refuseDemo (W09-48, D23): real rows never enter a demo workspace. The flag
// is W01's immutable fos_workspace_flags.is_demo (migration 223, CR6), read
// in the import's own scope; a failed read refuses the import.
func (im *Importer) refuseDemo() error {
	var demo bool
	err := im.tx(func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT coalesce(bool_or(is_demo), false) FROM fos_workspace_flags WHERE workspace_id = $1`, im.ws).Scan(&demo)
	})
	if err != nil {
		return err
	}
	if demo {
		return refused("workspace %s is a demo workspace; Brody's real styles never go there (D23)", im.ws)
	}
	return nil
}

func (im *Importer) openRun(mode string) error {
	im.runID = uuid.New()
	im.rep.RunID = im.runID.String()
	return im.tx(func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fos_import_runs (id, workspace_id, source, source_sha256, mode, options, actor, started_at)
			VALUES ($1, $2, 'glados', $3, $4, $5, $6, $7)`, im.runID, im.ws, im.src.SHA256(), mode, mustJSON(im.rep.Options), im.o.As, im.rep.StartedAt)
		return err
	})
}

func (im *Importer) closeRun() error {
	counts := im.rep.Counts()
	return im.tx(func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_import_runs SET counts = $2, report = $3, finished_at = $4 WHERE id = $1`,
			im.runID, mustJSON(counts), im.rep.JSON(), im.rep.FinishedAt); err != nil {
			return err
		}
		if !im.o.Apply {
			return nil
		}
		// One event for open Library pages to refetch (W09-50).
		_, err := im.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicStudio, Type: "library.imported", SubjectKind: "import",
			SubjectID: im.runID.String(), Summary: "The GladOS library was imported.", Data: map[string]any{"run_id": im.runID, "counts": counts}})
		return err
	})
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// ---- the write engine ----

// write is one target row the run wants.
type write struct {
	entity, sourceID, table, targetID string
	sourceSHA                         string
	// sel selects the columns the import owns for the row ($1 = targetID).
	sel        string
	exec       func(ctx context.Context, tx pgx.Tx) error
	media      []mediaPlan
	meta       map[string]any
	appendOnly bool
	after      func() // runs once the row is written (or known to exist)
}

type item struct {
	SourceSHA string `json:"source_sha"`
	TargetSHA string `json:"target_sha"`
}

// rowSHA is the source row's hash, with its files' sizes and Drive ids.
func rowSHA(r Row, media []mediaPlan, extra ...any) string {
	parts := []any{r}
	for _, m := range media {
		parts = append(parts, map[string]any{"f": m.Field, "size": m.Src.Size, "key": m.Key})
	}
	parts = append(parts, extra...)
	sum := sha256.Sum256(mustJSON(parts))
	return hex.EncodeToString(sum[:])
}

func targetSHA(ctx context.Context, tx pgx.Tx, w write) (string, bool, error) {
	if w.sel == "" {
		return "", false, nil
	}
	var sha string
	err := tx.QueryRow(ctx, `SELECT encode(sha256(convert_to(to_jsonb(x)::text, 'UTF8')), 'hex') FROM (`+w.sel+`) x`, w.targetID).Scan(&sha)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return sha, err == nil, err
}

// commit classifies and (with --apply) writes an entity's rows in batches
// of 200 (W09-42): an unchanged source makes no write at all; a changed
// source over an untouched target updates it; both changed is a conflict
// that keeps FounderOS's row unless --prefer source.
func (im *Importer) commit(entity string, all []write) error {
	ent := im.rep.entity(entity)
	seen := map[string]bool{}
	ws := make([]write, 0, len(all))
	for _, w := range all {
		if !seen[w.sourceID] {
			seen[w.sourceID] = true
			ws = append(ws, w)
		}
	}
	items := map[string]item{}
	if err := im.tx(func(ctx context.Context, tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT source_id, source_sha, coalesce(target_sha, '') FROM fos_import_items WHERE source = 'glados' AND entity = $1`, entity)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var it item
			if err := rows.Scan(&id, &it.SourceSHA, &it.TargetSHA); err != nil {
				return err
			}
			items[id] = it
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	for start := 0; start < len(ws); start += BatchSize {
		end := min(start+BatchSize, len(ws))
		batch := ws[start:end]
		todo := make([]write, 0, len(batch))
		if err := im.tx(func(ctx context.Context, tx pgx.Tx) error {
			for _, w := range batch {
				it, had := items[w.sourceID]
				cur, exists, err := targetSHA(ctx, tx, w)
				if err != nil {
					return fmt.Errorf("%s %s: %w", entity, w.sourceID, err)
				}
				switch {
				case w.appendOnly && had:
					ent.Same++
				case w.appendOnly:
					ent.New++
					todo = append(todo, w)
				case !had && !exists:
					ent.New++
					todo = append(todo, w)
				case !had && exists:
					// FounderOS already holds this row and the import never wrote it.
					ent.Conflict++
					if im.o.Prefer == "source" {
						todo = append(todo, w)
					} else {
						ent.Notes = append(ent.Notes, fmt.Sprintf("%s: FounderOS already has this row; kept as it is", w.sourceID))
					}
				case it.SourceSHA == w.sourceSHA:
					ent.Same++
				case !exists:
					ent.Skipped["deleted_in_founderos"]++
				case cur == it.TargetSHA:
					ent.Update++
					todo = append(todo, w)
				default:
					ent.Conflict++
					if im.o.Prefer == "source" {
						todo = append(todo, w)
					} else {
						ent.Notes = append(ent.Notes, fmt.Sprintf("%s: changed in both GladOS and FounderOS; kept as FounderOS has it (--prefer source takes GladOS's)", w.sourceID))
					}
				}
				if w.after != nil && (exists || !im.o.Apply) {
					w.after()
				}
			}
			return nil
		}); err != nil {
			return err
		}
		if !im.o.Apply || len(todo) == 0 {
			continue
		}
		// Media first, outside any transaction: a row commits only after its keys resolve.
		for _, w := range todo {
			if err := copyFiles(im.ctx, im.d, im.store, im.rep, w.media); err != nil {
				return fmt.Errorf("%s %s: copying %w", entity, w.sourceID, err)
			}
		}
		if err := im.tx(func(ctx context.Context, tx pgx.Tx) error {
			for _, w := range todo {
				if err := w.exec(ctx, tx); err != nil {
					return fmt.Errorf("%s %s: %w", entity, w.sourceID, err)
				}
				var tsha *string
				if w.sel != "" {
					s, ok, err := targetSHA(ctx, tx, w)
					if err != nil {
						return err
					}
					if ok {
						tsha = &s
					}
				}
				if _, err := tx.Exec(ctx, `INSERT INTO fos_import_items (workspace_id, source, entity, source_id, target_table, target_id, source_sha, target_sha, run_id, meta, imported_at)
					VALUES ($1, 'glados', $2, $3, $4, $5, $6, $7, $8, $9, $10)
					ON CONFLICT (workspace_id, source, entity, source_id) DO UPDATE SET target_table = EXCLUDED.target_table, target_id = EXCLUDED.target_id,
					source_sha = EXCLUDED.source_sha, target_sha = EXCLUDED.target_sha, run_id = EXCLUDED.run_id, meta = EXCLUDED.meta, imported_at = EXCLUDED.imported_at`,
					im.ws, entity, w.sourceID, w.table, w.targetID, w.sourceSHA, tsha, im.runID, nilJSON(w.meta), im.d.Now().UTC()); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return err
		}
		for _, w := range todo {
			if w.after != nil {
				w.after()
			}
		}
	}
	return nil
}

func nilJSON(m map[string]any) []byte {
	if len(m) == 0 {
		return nil
	}
	return mustJSON(m)
}

// ---- the row context: limits and value sets, reported, never cut ----

type rc struct {
	ent  *Entity
	rep  *Report
	row  string
	ok   bool
	name string
}

func (im *Importer) row(entity, id string) *rc {
	return &rc{ent: im.rep.entity(entity), rep: im.rep, row: id, ok: true, name: entity}
}

// max checks a length limit: over it, the row is skipped and the apply is
// blocked (never cut).
func (c *rc) max(field, v string, n int) string {
	if l := len([]rune(v)); l > n {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: c.row, Field: field, Length: l, Limit: n})
		c.rep.block("%s %s: %s is %d characters, over the %d limit", c.name, c.row, field, l, n)
		c.ok = false
	}
	return v
}

// between checks a required text's length.
func (c *rc) between(field, v string, lo, hi int) string {
	if l := len([]rune(v)); l < lo {
		c.ent.Limits = append(c.ent.Limits, Limit{Row: c.row, Field: field, Length: l, Limit: lo})
		c.rep.block("%s %s: %s is empty", c.name, c.row, field)
		c.ok = false
		return v
	}
	return c.max(field, v, hi)
}

// oneOf checks a value set; a fallback is used and reported, else the row
// is skipped and the apply blocked.
func (c *rc) oneOf(field, v string, set []string, fallback string) string {
	for _, x := range set {
		if x == v {
			return v
		}
	}
	c.ent.Enums = append(c.ent.Enums, Enum{Row: c.row, Field: field, Value: v, Used: fallback})
	if fallback == "" {
		c.rep.block("%s %s: %s %q isn't one of %s", c.name, c.row, field, v, strings.Join(set, ", "))
		c.ok = false
	}
	return fallback
}

func (c *rc) drop(what, reason string) {
	c.ent.Dropped = append(c.ent.Dropped, Dropped{Row: c.row, What: what, Reason: reason})
}

func (c *rc) note(format string, args ...any) {
	c.ent.Notes = append(c.ent.Notes, c.row+": "+fmt.Sprintf(format, args...))
}

func (c *rc) skip(reason string) {
	c.ent.Skipped[reason]++
	c.ok = false
}

func (im *Importer) media(c *rc) mediaCtx {
	var st *storage.Store
	if im.store != nil {
		st = im.store
	}
	return mediaCtx{ws: im.ws, mode: im.o.Media, lib: im.lib, store: st, rep: im.rep, ent: c.ent, row: c.row, ctx: im.ctx}
}

// ---- source row values ----

func (r Row) str(k string) string {
	switch v := r[k].(type) {
	case nil:
		return ""
	case string:
		return v
	default:
		return fmt.Sprint(v)
	}
}

func (r Row) nstr(k string) *string {
	if r[k] == nil {
		return nil
	}
	s := r.str(k)
	return &s
}

// nz is a nullable text that treats "" as null.
func (r Row) nz(k string) *string {
	if s := strings.TrimSpace(r.str(k)); s != "" {
		return &s
	}
	return nil
}

func (r Row) int(k string) (int64, bool) {
	switch v := r[k].(type) {
	case int64:
		return v, true
	case float64:
		return int64(v), true
	case string:
		var n int64
		_, err := fmt.Sscan(v, &n)
		return n, err == nil
	}
	return 0, false
}

func (r Row) nint(k string) *int64 {
	if n, ok := r.int(k); ok {
		return &n
	}
	return nil
}

func (r Row) float(k string) (float64, bool) {
	switch v := r[k].(type) {
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case string:
		var f float64
		_, err := fmt.Sscan(v, &f)
		return f, err == nil
	}
	return 0, false
}

func (r Row) nfloat(k string) *float64 {
	if f, ok := r.float(k); ok {
		return &f
	}
	return nil
}

func (r Row) bool(k string) *bool {
	n, ok := r.int(k)
	if !ok {
		return nil
	}
	b := n != 0
	return &b
}

func (r Row) time(k string) *time.Time {
	s := strings.TrimSpace(r.str(k))
	if s == "" {
		return nil
	}
	for _, f := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02T15:04:05", "2006-01-02"} {
		if t, err := time.Parse(f, s); err == nil {
			t = t.UTC()
			return &t
		}
	}
	return nil
}

// tm is a time with a fallback.
func (r Row) tm(k string, def time.Time) time.Time {
	if t := r.time(k); t != nil {
		return *t
	}
	return def
}

// json parses a JSON text column (nil when null or not JSON).
func (r Row) json(k string) json.RawMessage {
	s := strings.TrimSpace(r.str(k))
	if s == "" || !json.Valid([]byte(s)) || s == "null" {
		return nil
	}
	return json.RawMessage(s)
}

func (r Row) strings(k string) []string {
	var out []string
	if raw := r.json(k); raw != nil {
		_ = json.Unmarshal(raw, &out)
	}
	return out
}
