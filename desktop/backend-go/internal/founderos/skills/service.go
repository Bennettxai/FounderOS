package skills

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Limits (§5.2, §6.5, §6.7).
const (
	MaxFileBytes      = 1 << 20
	MaxFilesPerSkill  = 100
	MaxImportBytes    = 25 << 20
	MaxImportSkills   = 500
	MaxImportParts    = 40_000 // files plus paths fields
	LoadMaxChars      = 40_000
	ReadFileMaxBytes  = 100 << 10
	PromptMaxSkills   = 50
	PromptMaxChars    = 8_000
	ImportTTL         = time.Hour
	StaleVersionMsg   = "Someone saved a newer version; reload to see it."
	IndexTimeout      = 20 * time.Second
	sweepEvery        = 30 * time.Second
	observedWindow    = 30 * 24 * time.Hour
	observedTopFolder = 5
)

// retryAfter is the index job's backoff (§6.4): 1, 5 and 30 min, then the
// skill stays failed.
var retryAfter = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute}

// Service is M08's backend.
type Service struct {
	d    *platform.Deps
	jobs sync.WaitGroup
	// syncIndex runs indexing inline instead of in the background (tests).
	syncIndex bool
}

type depKey struct{}

// Attach builds the service on d (founderos.Build calls it), registers the
// skills view and the knowledge contributor, and wires M05's skills bridge.
func Attach(d *platform.Deps) *Service {
	s := &Service{d: d}
	d.Provide(depKey{}, s)
	registerGraph(d, s)
	agents.UseSkills(d, s)
	return s
}

// From returns the attached service (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// Wait blocks until background indexing finishes (tests, shutdown).
func (s *Service) Wait() { s.jobs.Wait() }

// Start runs the sweep: index retries and observed reads (§6.4, §6.6).
func (s *Service) Start(ctx context.Context) {
	if s.d.DB == nil {
		return
	}
	go func() {
		t := time.NewTicker(sweepEvery)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.Sweep(ctx)
			}
		}
	}()
}

// Sweep is one pass of the background work over every workspace.
func (s *Service) Sweep(ctx context.Context) {
	ids, err := workspaceIDs(ctx, s.d.DB)
	if err != nil {
		s.d.Log.Warn("fos skills: sweep", "err", err)
		return
	}
	for _, ws := range ids {
		sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorSystem, ActorID: "skills.sweep"})
		s.SweepIndex(sc)
		s.RefreshReadNodes(sc)
	}
	s.Wait()
}

// ---- small helpers ----

func scopeOf(ctx context.Context) platform.Scope {
	sc, _ := platform.ScopeFrom(ctx)
	return sc
}

func actor(ctx context.Context) *string {
	sc := scopeOf(ctx)
	if sc.UserID != "" && sc.Actor == platform.ActorUser {
		u := sc.UserID
		return &u
	}
	_, id := sc.ActorRef()
	if id == "" {
		return nil
	}
	if sc.Actor == platform.ActorAgent {
		id = "agent:" + id
	}
	return &id
}

// requireRole checks a person's role; agents act through approvals (§6.10).
func requireRole(ctx context.Context, min platform.Role, what string) error {
	sc := scopeOf(ctx)
	if sc.Actor != platform.ActorUser || sc.Role.AtLeast(min) {
		return nil
	}
	return platform.Forbidden("role_required", fmt.Sprintf("%s needs the %s role or higher.", what, min))
}

func (s *Service) store() (*storage.Store, error) {
	st := storage.From(s.d)
	if st == nil {
		return nil, platform.NotConfigured("File storage (FOS_STORAGE_DIR)", "")
	}
	return st, nil
}

func (s *Service) now() time.Time { return s.d.Now().UTC() }

func isUnique(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505"
}

func (s *Service) activity(ctx context.Context, tx pgx.Tx, topic platform.Topic, typ string, x row, summary string, data map[string]any) error {
	if data == nil {
		data = map[string]any{}
	}
	data["slug"] = x.Slug
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: topic, Type: typ, SubjectKind: "skill", SubjectID: x.ID.String(), Summary: summary, Data: data})
	return err
}

// ---- drafts of a version ----

// draft is a parsed set of files for one version.
type draft struct {
	files map[string][]byte
	fm    Frontmatter
	doc   string
	place Placement
	sha   string
	list  []File
	// lenientDeps drops a builds_on edge that would close a cycle (import)
	// instead of refusing the save.
	lenientDeps bool
}

// buildDraft parses files (SKILL.md required) and computes the sha.
func buildDraft(files map[string][]byte) (draft, error) {
	doc, ok := files[SkillFile]
	if !ok {
		return draft{}, invalid("there is no SKILL.md")
	}
	if len(doc) > MaxBodyBytes {
		return draft{}, invalid("SKILL.md is over 200 KB")
	}
	fm, _, err := ParseSkill(string(doc))
	if err != nil {
		return draft{}, err
	}
	var gf *string
	if g, ok := files[GroupFile]; ok {
		v := string(g)
		gf = &v
	}
	place, err := ResolvePlacement(gf, fm)
	if err != nil {
		return draft{}, err
	}
	d := draft{files: files, fm: fm, doc: string(doc), place: place}
	var hashes []FileHash
	paths := make([]string, 0, len(files))
	for p := range files {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	for _, p := range paths {
		h := HashBytes(files[p])
		hashes = append(hashes, FileHash{Path: p, SHA256: h})
		d.list = append(d.list, File{Path: p, Size: int64(len(files[p])), SHA256: h})
	}
	d.sha = VersionSHA(hashes)
	return d, nil
}

// fileKey is a version file's storage key. Storage keys are
// <ws>/<module>/<id>/<name> with a flat name, so a file's name is the
// version sha's first 16 chars plus a hash of its path (the path itself is
// in the version's files list). It always resolves under <ws>/skills/.
func fileKey(ws, skill uuid.UUID, sha, p string) (string, error) {
	if _, err := CleanPath(p); err != nil {
		return "", err
	}
	k, err := storage.Key(ws, Module, skill.String(), Short(sha)+"x"+sha[12:16]+"-"+HashBytes([]byte(p))[:40])
	if err != nil || !strings.HasPrefix(k, ws.String()+"/"+Module+"/") {
		return "", invalid("a file key would leave the workspace's skills folder")
	}
	return k, nil
}

// saveFiles writes a draft's files to storage and fills their keys; on an
// error it removes what it wrote.
func (s *Service) saveFiles(ctx context.Context, ws, skill uuid.UUID, d *draft) ([]string, error) {
	st, err := s.store()
	if err != nil {
		return nil, err
	}
	var keys []string
	for i, f := range d.list {
		k, err := fileKey(ws, skill, d.sha, f.Path)
		if err != nil {
			s.dropFiles(ctx, keys)
			return nil, platform.BadRequest("invalid_path", err.Error())
		}
		if _, err := st.Put(ctx, k, bytes.NewReader(d.files[f.Path]), storage.PutOptions{ContentType: storage.ContentTypeFor(f.Path)}); err != nil {
			s.dropFiles(ctx, keys)
			return nil, err
		}
		keys = append(keys, k)
		d.list[i].StorageKey = k
	}
	return keys, nil
}

func (s *Service) dropFiles(ctx context.Context, keys []string) {
	st := storage.From(s.d)
	if st == nil {
		return
	}
	for _, k := range keys {
		_ = st.Delete(context.WithoutCancel(ctx), k)
	}
}

// readFile loads one stored file of a version.
func (s *Service) readFile(ctx context.Context, f File, max int64) ([]byte, error) {
	st, err := s.store()
	if err != nil {
		return nil, err
	}
	rc, _, err := st.Get(ctx, f.StorageKey, nil)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, max+1))
}

// currentFiles loads every file of a version (to carry them into the next).
func (s *Service) versionFiles(ctx context.Context, v versionRow) (map[string][]byte, error) {
	out := map[string][]byte{}
	for _, f := range v.Files {
		if f.Path == SkillFile {
			out[f.Path] = []byte(v.Body)
			continue
		}
		b, err := s.readFile(ctx, f, MaxFileBytes)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", f.Path, err)
		}
		out[f.Path] = b
	}
	return out, nil
}

// ---- create (§6.2) ----

func badInvalid(code string, err error) error {
	var e *ErrInvalid
	if errors.As(err, &e) {
		return platform.BadRequest(code, upperFirst(e.Reason)+".")
	}
	return err
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func existsMsg(slug string) error {
	return platform.Conflict("skill_exists", fmt.Sprintf("a skill named %q already exists", slug))
}

// Create is POST /skills: the one write (§6.2). It checks the name (kebab
// after toKebabCase), the description and the placement, refuses a slug in
// use, writes the skill, its first version, the draft SKILL.md and the
// GROUP file in one transaction, then queues indexing.
func (s *Service) Create(ctx context.Context, in CreateInput, source string) (Skill, error) {
	if err := requireRole(ctx, platform.RoleManager, "Creating a skill"); err != nil {
		return Skill{}, err
	}
	slug := ToKebabCase(in.Name)
	if !IsKebab(slug) {
		return Skill{}, platform.BadRequest("invalid_name", "Give the skill a name with letters or numbers (it becomes a kebab-case slug of up to 60 characters).")
	}
	desc := strings.TrimSpace(in.Description)
	if desc == "" {
		return Skill{}, platform.BadRequest("description_required", "Describe what the skill does.")
	}
	if len([]rune(desc)) > MaxDescription {
		return Skill{}, platform.BadRequest("description_required", "Keep the description to 1,024 characters.")
	}
	if strings.TrimSpace(in.Domain) == "" || strings.TrimSpace(in.Group) == "" {
		return Skill{}, platform.BadRequest("placement_required", "Choose a Domain and a Group for the skill.")
	}
	place, err := ParsePlacement(in.Domain + "/" + in.Group)
	if err != nil || strings.Contains(in.Domain, "/") || strings.Contains(in.Group, "/") {
		if err == nil {
			err = invalid("a Domain or Group can't contain /")
		}
		return Skill{}, badInvalid("placement_required", err)
	}
	if source == "" {
		source = SourceBuilder
	}
	d, err := buildDraft(map[string][]byte{SkillFile: []byte(DraftSkill(slug, desc)), GroupFile: []byte(GroupLine(place))})
	if err != nil {
		return Skill{}, badInvalid("invalid_frontmatter", err)
	}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		taken, err := slugTaken(ctx, tx, slug)
		if err == nil && taken {
			err = existsMsg(slug)
		}
		return err
	}); err != nil {
		return Skill{}, err
	}
	x, err := s.insertNew(ctx, slug, d, source, StatusDraft, nil)
	if err != nil {
		return Skill{}, err
	}
	return s.Get(ctx, x.Slug)
}

// insertNew writes a new skill from a draft (create and import). origin,
// when set, is the earliest file time an import sent (W07-13): it becomes
// origin_created_at with origin_approx, so the replay shows when the skill
// really first existed.
func (s *Service) insertNew(ctx context.Context, slug string, d draft, source, status string, origin *time.Time) (row, error) {
	sc := scopeOf(ctx)
	x := row{ID: uuid.New(), Slug: slug, Name: d.fm.Name, Description: d.fm.Description, Domain: d.place.Domain, Group: d.place.Group,
		Status: status, CurrentSHA: d.sha, Source: source, OEState: s.initialOEState(ctx), CreatedBy: actor(ctx), CreatedAt: s.now()}
	if origin != nil {
		o := origin.UTC()
		x.OriginCreatedAt, x.OriginApprox = &o, true
	}
	keys, err := s.saveFiles(ctx, sc.WorkspaceID, x.ID, &d)
	if err != nil {
		return row{}, err
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := insertSkill(ctx, tx, sc.WorkspaceID, x); err != nil {
			if isUnique(err) {
				return existsMsg(slug)
			}
			return err
		}
		if _, err := insertVersion(ctx, tx, sc.WorkspaceID, x.ID, d.sha, d.doc, d.fm.Raw, d.list, x.CreatedBy, x.CreatedAt); err != nil {
			return err
		}
		if _, err := s.replaceFrontmatterDeps(ctx, tx, x, d.fm.BuildsOn, false); err != nil {
			return err
		}
		verb := "was created"
		if source == SourceImport {
			verb = "was imported"
		}
		return s.activity(ctx, tx, platform.TopicSkills, "skills.created", x, "Skill "+x.Slug+" "+verb+".",
			map[string]any{"source": source, "version": Short(d.sha), "domain": x.Domain, "group": x.Group})
	})
	if err != nil {
		s.dropFiles(ctx, keys)
		return row{}, err
	}
	s.enqueueIndex(ctx, x.ID)
	return x, nil
}

// ---- reads ----

func (s *Service) since30() time.Time { return s.now().Add(-30 * 24 * time.Hour) }

func summaryOf(x summaryRow) SkillSummary {
	return SkillSummary{Slug: x.Slug, Name: x.Name, Description: x.Description, Domain: x.Domain, Group: x.Group, Status: x.Status,
		Version: Short(x.CurrentSHA), AgentsCount: x.agents, Runs30d: x.runs30, LastRunAt: x.lastRun, OEState: x.OEState}
}

// List is GET /skills.
func (s *Service) List(ctx context.Context, f ListFilter, p platform.Page) ([]SkillSummary, *string, error) {
	var after struct {
		Slug string `json:"s"`
	}
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &after); err != nil {
			return nil, nil, err
		}
	}
	switch f.Status {
	case "", "draft", "live", "archived", "all":
	default:
		return nil, nil, platform.BadRequest("invalid_status", "status is draft, live, archived or all.")
	}
	var rows []summaryRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = listSkills(ctx, tx, f, s.since30(), after.Slug, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	out := make([]SkillSummary, 0, len(rows))
	for _, x := range rows {
		out = append(out, summaryOf(x))
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		c := platform.EncodeCursor(map[string]string{"s": out[len(out)-1].Slug})
		next = &c
	}
	return out, next, nil
}

// Groups is GET /skills/groups.
func (s *Service) Groups(ctx context.Context) ([]Group, error) {
	var out []Group
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listGroups(ctx, tx)
		return err
	})
	return out, err
}

// Get is GET /skills/:slug.
func (s *Service) Get(ctx context.Context, slug string) (Skill, error) {
	var out Skill
	var reads []string
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, false)
		if err != nil {
			return err
		}
		v, err := getVersion(ctx, tx, x.ID, x.CurrentSHA)
		if err != nil {
			return err
		}
		rows, err := listSkills(ctx, tx, ListFilter{Status: "all", Q: ""}, s.since30(), "", 0)
		if err != nil {
			return err
		}
		var sum summaryRow
		for _, r := range rows {
			if r.ID == x.ID {
				sum = r
			}
		}
		sum.row = x
		out = Skill{SkillSummary: summaryOf(sum), ID: x.ID, CurrentSHA: x.CurrentSHA, Body: v.Body, Frontmatter: v.Frontmatter, Files: publicFiles(v.Files),
			Source: x.Source, CreatedBy: x.CreatedBy, CreatedAt: x.CreatedAt, UpdatedAt: x.UpdatedAt, Warnings: []string{}, Reads: []ReadRef{},
			OE: OEInfo{State: x.OEState, IndexedSHA: x.OEIndexedSHA, SignalID: x.OESignalID, Error: x.OEError, Attempts: x.OEAttempts, RetryAt: x.OERetryAt}}
		if out.UsedBy, err = usedBy(ctx, tx, x.ID); err != nil {
			return err
		}
		if out.BuildsOn, out.UsedIn, err = depSlugs(ctx, tx, x.ID); err != nil {
			return err
		}
		if fm, _, perr := ParseSkill(v.Body); perr == nil {
			reads = fm.Reads
			if len(fm.BuildsOn) > 0 {
				ids, _, err := slugIDs(ctx, tx)
				if err != nil {
					return err
				}
				for _, b := range fm.BuildsOn {
					if _, ok := ids[b]; !ok {
						out.Warnings = append(out.Warnings, fmt.Sprintf("builds_on names %s, which isn't in the registry.", b))
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return Skill{}, err
	}
	if len(reads) > 0 {
		out.Reads, out.Warnings = s.checkReads(ctx, reads, out.Warnings)
	}
	return out, nil
}

// checkReads marks each declared reads slug known or unknown against the
// brain's nodes; when the brain can't be asked, known stays null.
func (s *Service) checkReads(ctx context.Context, reads []string, warnings []string) ([]ReadRef, []string) {
	var have map[string]bool
	if b := brain.From(s.d); b != nil {
		c, cancel := context.WithTimeout(ctx, 3*time.Second)
		nodes, err := b.Nodes(c)
		cancel()
		if err == nil {
			have = map[string]bool{}
			for _, n := range nodes {
				have[n.Slug] = true
			}
		}
	}
	out := make([]ReadRef, 0, len(reads))
	for _, r := range reads {
		ref := ReadRef{Slug: r}
		if have != nil {
			k := have[r]
			ref.Known = &k
			if !k {
				warnings = append(warnings, fmt.Sprintf("reads names %s, which isn't a folder in the brain.", r))
			}
		}
		out = append(out, ref)
	}
	return out, warnings
}

func publicFiles(fs []File) []File {
	out := make([]File, 0, len(fs))
	for _, f := range fs {
		f.StorageKey = ""
		out = append(out, f)
	}
	return out
}

// Files is GET /skills/:slug/files (sha empty: the current version).
func (s *Service) Files(ctx context.Context, slug, sha string) ([]File, error) {
	v, _, err := s.version(ctx, slug, sha)
	if err != nil {
		return nil, err
	}
	return publicFiles(v.Files), nil
}

func (s *Service) version(ctx context.Context, slug, sha string) (versionRow, row, error) {
	var v versionRow
	var x row
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if x, err = getBySlug(ctx, tx, slug, false); err != nil {
			return err
		}
		if sha == "" {
			sha = x.CurrentSHA
		}
		v, err = getVersion(ctx, tx, x.ID, sha)
		return err
	})
	return v, x, err
}

// FileContent is GET /skills/:slug/files/content: text up to 1 MB inline,
// anything else as a signed URL.
func (s *Service) FileContent(ctx context.Context, slug, p, sha string) (map[string]any, error) {
	v, _, err := s.version(ctx, slug, sha)
	if err != nil {
		return nil, err
	}
	if p == "" {
		return nil, platform.BadRequest("path_required", "Name the file with path.")
	}
	for _, f := range v.Files {
		if f.Path != p {
			continue
		}
		if f.Path == SkillFile {
			return map[string]any{"path": f.Path, "content": v.Body}, nil
		}
		if f.Size <= MaxFileBytes {
			b, err := s.readFile(ctx, f, MaxFileBytes)
			if err != nil {
				return nil, err
			}
			if isText(b) {
				return map[string]any{"path": f.Path, "content": string(b)}, nil
			}
		}
		st, err := s.store()
		if err != nil {
			return nil, err
		}
		u, exp, err := st.SignedURL(f.StorageKey, 15*time.Minute)
		if err != nil {
			return nil, err
		}
		return map[string]any{"path": f.Path, "signed_url": u, "expires_at": exp}, nil
	}
	return nil, platform.NotFound()
}

func isText(b []byte) bool {
	if bytes.IndexByte(b, 0) >= 0 {
		return false
	}
	return utf8Valid(b)
}

// Versions is GET /skills/:slug/versions.
func (s *Service) Versions(ctx context.Context, slug string) ([]Version, error) {
	var out []Version
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, false)
		if err != nil {
			return err
		}
		vs, err := listVersions(ctx, tx, x.ID)
		if err != nil {
			return err
		}
		out = make([]Version, 0, len(vs))
		for _, v := range vs {
			out = append(out, Version{SHA: v.SHA, CreatedAt: v.CreatedAt, CreatedBy: v.CreatedBy, Files: publicFiles(v.Files)})
		}
		return nil
	})
	return out, err
}

// VersionBody is GET /skills/:slug/versions/:sha.
func (s *Service) VersionBody(ctx context.Context, slug, sha string) (VersionBody, error) {
	v, _, err := s.version(ctx, slug, sha)
	if err != nil {
		return VersionBody{}, err
	}
	return VersionBody{SHA: v.SHA, Body: v.Body, Frontmatter: v.Frontmatter, Files: publicFiles(v.Files), CreatedAt: v.CreatedAt, CreatedBy: v.CreatedBy}, nil
}

// Runs is GET /skills/:slug/runs.
func (s *Service) Runs(ctx context.Context, slug, cursor string, limit int) (Runs, error) {
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	var c struct {
		At time.Time `json:"a"`
		ID uuid.UUID `json:"i"`
	}
	var before *time.Time
	var beforeID *uuid.UUID
	if cursor != "" {
		if err := platform.DecodeCursor(cursor, &c); err != nil {
			return Runs{}, err
		}
		before, beforeID = &c.At, &c.ID
	}
	var out Runs
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, false)
		if err != nil {
			return err
		}
		if out.Stats, err = runStats(ctx, tx, x.ID, s.now()); err != nil {
			return err
		}
		out.Items, err = listRuns(ctx, tx, x.ID, before, beforeID, limit+1)
		return err
	})
	if err != nil {
		return Runs{}, err
	}
	if len(out.Items) > limit {
		out.Items = out.Items[:limit]
		last := out.Items[len(out.Items)-1]
		n := platform.EncodeCursor(map[string]any{"a": last.At, "i": last.RunID})
		out.NextCursor = &n
	}
	return out, nil
}

// ---- propose (§6.2): reads only ----

// Propose is POST /skills/propose. It reads the catalogue and writes
// nothing: no rows, no storage, no OE call, no activity.
func (s *Service) Propose(ctx context.Context, description string) (ProposeResult, error) {
	desc := strings.TrimSpace(description)
	if desc == "" {
		return ProposeResult{}, platform.BadRequest("description_required", "Describe the new skill first.")
	}
	if len([]rune(desc)) > MaxDescription {
		return ProposeResult{}, platform.BadRequest("description_required", "Keep the description to 1,024 characters.")
	}
	var out ProposeResult
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cat, err := catalog(ctx, tx)
		if err != nil {
			return err
		}
		ps := ProposePlacement(desc, cat)
		name := DeriveSkillName(desc)
		for i := range ps {
			ps[i].Path = ps[i].Domain + "/" + ps[i].Group + "/" + name
		}
		out = ProposeResult{Proposed: ps[0], Alternates: append([]Placement{}, ps[1:]...), Name: name}
		taken, err := slugTaken(ctx, tx, name)
		if err != nil || !taken {
			return err
		}
		out.Collision = true
		for n := 2; n < 1000; n++ {
			suffix := "-" + strconv.Itoa(n)
			cand := cutKebab(name, MaxSlug-len(suffix)) + suffix
			t, err := slugTaken(ctx, tx, cand)
			if err != nil {
				return err
			}
			if !t {
				out.Suggestion = &cand
				return nil
			}
		}
		return nil
	})
	return out, err
}

// ---- versions (§6.3) ----

func trimETag(v string) string {
	v = strings.TrimSpace(v)
	v = strings.TrimPrefix(v, "W/")
	return strings.ToLower(strings.Trim(v, `"`))
}

// PutBody is PUT /skills/:slug/body: a new version when the sha differs.
// If-Match must equal current_sha; files, when sent, replace every file but
// SKILL.md (GROUP carries over unless it is in the list).
func (s *Service) PutBody(ctx context.Context, slug string, in BodyInput, ifMatch string) (Skill, error) {
	if err := requireRole(ctx, platform.RoleManager, "Editing a skill"); err != nil {
		return Skill{}, err
	}
	x, v, err := s.current(ctx, slug)
	if err != nil {
		return Skill{}, err
	}
	ifMatch = trimETag(ifMatch)
	if ifMatch == "" {
		return Skill{}, platform.BadRequest("if_match_required", "Send If-Match with the version you edited.")
	}
	if len(in.Body) > MaxBodyBytes {
		return Skill{}, &platform.Error{Status: 413, Code: "too_large", Message: "SKILL.md is capped at 200 KB."}
	}
	if x.Status == StatusArchived {
		return Skill{}, archivedErr()
	}
	if ifMatch != x.CurrentSHA {
		return Skill{}, platform.Conflict("stale_version", StaleVersionMsg)
	}
	files := map[string][]byte{SkillFile: []byte(in.Body)}
	if in.Files == nil {
		old, err := s.versionFiles(ctx, v)
		if err != nil {
			return Skill{}, err
		}
		for p, b := range old {
			if p != SkillFile {
				files[p] = b
			}
		}
	} else {
		if len(*in.Files) > MaxFilesPerSkill {
			return Skill{}, platform.BadRequest("too_many_files", "A skill holds at most 100 files.")
		}
		for _, f := range *in.Files {
			p, err := CleanPath(f.Path)
			if err != nil {
				return Skill{}, badInvalid("invalid_path", err)
			}
			if p == SkillFile {
				continue
			}
			b, err := base64.StdEncoding.DecodeString(f.ContentBase64)
			if err != nil {
				return Skill{}, platform.BadRequest("invalid_file", "A file's content_base64 isn't valid base64: "+p)
			}
			if len(b) > MaxFileBytes {
				return Skill{}, &platform.Error{Status: 413, Code: "too_large", Message: "A file is capped at 1 MB: " + p}
			}
			files[p] = b
		}
		if _, ok := files[GroupFile]; !ok {
			if old, err := s.versionFiles(ctx, v); err == nil {
				if g, ok := old[GroupFile]; ok {
					files[GroupFile] = g
				}
			}
		}
	}
	d, err := buildDraft(files)
	if err != nil {
		return Skill{}, badInvalid("invalid_frontmatter", err)
	}
	if ToKebabCase(d.fm.Name) != x.Slug {
		return Skill{}, platform.BadRequest("invalid_frontmatter", fmt.Sprintf("The frontmatter name must stay %s (a skill's slug can't change; a rename is a new skill).", x.Slug))
	}
	if err := s.saveVersion(ctx, x, d, ifMatch); err != nil {
		return Skill{}, err
	}
	return s.Get(ctx, slug)
}

func archivedErr() error {
	return platform.Conflict("archived", "This skill is archived, so it's read only. An admin can restore it.")
}

func (s *Service) current(ctx context.Context, slug string) (row, versionRow, error) {
	var x row
	var v versionRow
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if x, err = getBySlug(ctx, tx, slug, false); err != nil {
			return err
		}
		v, err = getVersion(ctx, tx, x.ID, x.CurrentSHA)
		return err
	})
	return x, v, err
}

// saveVersion stores a draft as the skill's new current version (nothing
// when the sha is the current one). The row lock re-checks If-Match.
func (s *Service) saveVersion(ctx context.Context, x row, d draft, ifMatch string) error {
	if d.sha == x.CurrentSHA {
		return nil
	}
	sc := scopeOf(ctx)
	keys, err := s.saveFiles(ctx, sc.WorkspaceID, x.ID, &d)
	if err != nil {
		return err
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getBySlug(ctx, tx, x.Slug, true)
		if err != nil {
			return err
		}
		if cur.CurrentSHA != ifMatch {
			return platform.Conflict("stale_version", StaleVersionMsg)
		}
		if cur.Status == StatusArchived {
			return archivedErr()
		}
		if _, err := insertVersion(ctx, tx, sc.WorkspaceID, x.ID, d.sha, d.doc, d.fm.Raw, d.list, actor(ctx), s.now()); err != nil {
			return err
		}
		if err := setCurrent(ctx, tx, x.ID, d.sha, d.fm.Name, d.fm.Description, d.place, s.initialOEState(ctx)); err != nil {
			return err
		}
		if _, err := s.replaceFrontmatterDeps(ctx, tx, cur, d.fm.BuildsOn, !d.lenientDeps); err != nil {
			return err
		}
		if err := s.activity(ctx, tx, platform.TopicSkills, "skills.version_added", cur, "Skill "+x.Slug+" has a new version "+Short(d.sha)+".",
			map[string]any{"version": Short(d.sha), "previous": Short(x.CurrentSHA)}); err != nil {
			return err
		}
		// W07-10: a new Domain or Group is a move (the tree's leaf travels).
		if from, to := (PlacementRef{Domain: cur.Domain, Group: cur.Group}), (PlacementRef{Domain: d.place.Domain, Group: d.place.Group}); from != to {
			return s.activity(ctx, tx, platform.TopicSkills, "skills.moved", cur,
				"Skill "+x.Slug+" moved from "+from.Domain+"/"+from.Group+" to "+to.Domain+"/"+to.Group+".",
				map[string]any{"from": from, "to": to})
		}
		return nil
	})
	if err != nil {
		s.dropFiles(ctx, keys)
		return err
	}
	s.enqueueIndex(ctx, x.ID)
	return nil
}

// replaceFrontmatterDeps makes the skill's frontmatter dependencies match
// builds_on (§6.3); manual ones are kept. Unknown slugs are skipped (the
// skill page lists them). strict refuses an edge that closes a cycle;
// otherwise it is dropped and named in the returned warnings.
func (s *Service) replaceFrontmatterDeps(ctx context.Context, tx pgx.Tx, x row, buildsOn []string, strict bool) ([]string, error) {
	if err := deleteFrontmatterDeps(ctx, tx, x.ID); err != nil {
		return nil, err
	}
	if len(buildsOn) == 0 {
		return nil, nil
	}
	ids, slugs, err := slugIDs(ctx, tx)
	if err != nil {
		return nil, err
	}
	deps, err := allDeps(ctx, tx)
	if err != nil {
		return nil, err
	}
	g := newDepGraph(deps)
	var warnings []string
	sc := scopeOf(ctx)
	for _, b := range buildsOn {
		to, ok := ids[b]
		if !ok || to == x.ID {
			if ok {
				warnings = append(warnings, "a skill can't build on itself")
			}
			continue
		}
		if path := g.path(to, x.ID); path != nil {
			names := cycleNames(append([]uuid.UUID{x.ID}, path...), slugs)
			if strict {
				return nil, cycleErr(names)
			}
			warnings = append(warnings, "dropped builds_on "+b+": it would close the cycle "+names)
			continue
		}
		if _, err := insertDep(ctx, tx, sc.WorkspaceID, x.ID, to, "frontmatter"); err != nil {
			return nil, err
		}
		g.add(x.ID, to)
	}
	return warnings, nil
}

// ---- patch, archive ----

// Patch is PATCH /skills/:slug. A description or placement change writes a
// new version (frontmatter or GROUP); status is a row change. Archiving and
// restoring need admin.
func (s *Service) Patch(ctx context.Context, slug string, in PatchInput) (Skill, error) {
	if err := requireRole(ctx, platform.RoleManager, "Changing a skill"); err != nil {
		return Skill{}, err
	}
	x, v, err := s.current(ctx, slug)
	if err != nil {
		return Skill{}, err
	}
	if in.Status != nil {
		st := strings.TrimSpace(*in.Status)
		switch st {
		case StatusDraft, StatusLive, StatusArchived:
		default:
			return Skill{}, platform.BadRequest("invalid_status", "status is draft, live or archived.")
		}
		if (st == StatusArchived || x.Status == StatusArchived) && st != x.Status {
			if err := requireRole(ctx, platform.RoleAdmin, "Archiving or restoring a skill"); err != nil {
				return Skill{}, err
			}
		}
		in.Status = &st
	}
	editing := in.Description != nil || in.Domain != nil || in.Group != nil
	if x.Status == StatusArchived && editing && (in.Status == nil || *in.Status == StatusArchived) {
		return Skill{}, archivedErr()
	}
	if editing {
		doc := v.Body
		if in.Description != nil {
			desc := strings.TrimSpace(*in.Description)
			if desc == "" || len([]rune(desc)) > MaxDescription {
				return Skill{}, platform.BadRequest("description_required", "Describe the skill in 1 to 1,024 characters.")
			}
			if doc, err = SetDescription(doc, desc); err != nil {
				return Skill{}, badInvalid("invalid_frontmatter", err)
			}
		}
		files, err := s.versionFiles(ctx, v)
		if err != nil {
			return Skill{}, err
		}
		files[SkillFile] = []byte(doc)
		if in.Domain != nil || in.Group != nil {
			dom, grp := x.Domain, x.Group
			if in.Domain != nil {
				dom = *in.Domain
			}
			if in.Group != nil {
				grp = *in.Group
			}
			if strings.Contains(dom, "/") || strings.Contains(grp, "/") {
				return Skill{}, platform.BadRequest("placement_required", "A Domain or Group can't contain /.")
			}
			p, err := ParsePlacement(dom + "/" + grp)
			if err != nil {
				return Skill{}, badInvalid("placement_required", err)
			}
			files[GroupFile] = []byte(GroupLine(p))
		}
		d, err := buildDraft(files)
		if err != nil {
			return Skill{}, badInvalid("invalid_frontmatter", err)
		}
		if err := s.saveVersion(ctx, x, d, x.CurrentSHA); err != nil {
			return Skill{}, err
		}
	}
	if in.Status != nil && *in.Status != x.Status {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			cur, err := getBySlug(ctx, tx, slug, true)
			if err != nil {
				return err
			}
			if err := setStatus(ctx, tx, cur.ID, *in.Status, s.now()); err != nil {
				return err
			}
			typ, summary := "skills.status_changed", "Skill "+slug+" is now "+*in.Status+"."
			switch {
			case *in.Status == StatusArchived:
				typ, summary = "skills.archived", "Skill "+slug+" was archived."
			case cur.Status == StatusArchived:
				typ, summary = "skills.restored", "Skill "+slug+" was restored."
			}
			return s.activity(ctx, tx, platform.TopicSkills, typ, cur, summary,
				map[string]any{"status": *in.Status, "previous": cur.Status, "domain": cur.Domain, "group": cur.Group})
		})
		if err != nil {
			return Skill{}, err
		}
	}
	return s.Get(ctx, slug)
}

// ---- links (§5.2) ----

// LinkAgent is POST /skills/:slug/agents.
func (s *Service) LinkAgent(ctx context.Context, slug string, in LinkInput) (Link, error) {
	if err := requireRole(ctx, platform.RoleManager, "Linking a skill to an agent"); err != nil {
		return Link{}, err
	}
	var out Link
	sc := scopeOf(ctx)
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, true)
		if err != nil {
			return err
		}
		if x.Status == StatusArchived {
			return archivedErr()
		}
		agentID, err := findAgent(ctx, tx, in.AgentID)
		if err != nil {
			return err
		}
		name, _, err := agentExists(ctx, tx, agentID)
		if err != nil {
			return err
		}
		var pinned *string
		if in.PinnedSHA != nil && strings.TrimSpace(*in.PinnedSHA) != "" && strings.TrimSpace(*in.PinnedSHA) != "latest" {
			v, err := getVersion(ctx, tx, x.ID, *in.PinnedSHA)
			if err != nil {
				return platform.BadRequest("unknown_version", "That version isn't one of this skill's versions.")
			}
			pinned = &v.SHA
		}
		ok, err := insertLink(ctx, tx, sc.WorkspaceID, agentID, x.ID, pinned, actor(ctx))
		if err != nil {
			return err
		}
		if !ok {
			return platform.Conflict("already_linked", fmt.Sprintf("%s already uses %s.", name, slug))
		}
		out = Link{AgentID: agentID, Skill: slug, PinnedSHA: pinned}
		data := map[string]any{"agent_id": agentID.String(), "pinned_sha": pinned}
		if err := s.activity(ctx, tx, platform.TopicSkills, "skills.linked", x, name+" now uses skill "+slug+".", data); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "agents.skill_linked", SubjectKind: "agent",
			SubjectID: agentID.String(), Summary: name + " now uses skill " + slug + ".", Data: map[string]any{"skill": slug}})
		return err
	})
	return out, err
}

// UnlinkAgent is DELETE /skills/:slug/agents/:agent_id.
func (s *Service) UnlinkAgent(ctx context.Context, slug string, agentID uuid.UUID) error {
	if err := requireRole(ctx, platform.RoleManager, "Unlinking a skill"); err != nil {
		return err
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, true)
		if err != nil {
			return err
		}
		ok, err := deleteLink(ctx, tx, agentID, x.ID)
		if err != nil || !ok {
			return err
		}
		var name string
		_ = tx.QueryRow(ctx, `SELECT name FROM fos_agents WHERE id = $1`, agentID).Scan(&name)
		if err := s.activity(ctx, tx, platform.TopicSkills, "skills.unlinked", x, name+" no longer uses skill "+slug+".", map[string]any{"agent_id": agentID.String()}); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicAgents, Type: "agents.skill_unlinked", SubjectKind: "agent",
			SubjectID: agentID.String(), Summary: name + " no longer uses skill " + slug + ".", Data: map[string]any{"skill": slug}})
		return err
	})
}

// ---- dependencies ----

type depGraph struct{ out map[uuid.UUID][]uuid.UUID }

func newDepGraph(deps []depRow) *depGraph {
	g := &depGraph{out: map[uuid.UUID][]uuid.UUID{}}
	for _, d := range deps {
		g.add(d.Skill, d.BuildsOn)
	}
	return g
}

func (g *depGraph) add(a, b uuid.UUID) { g.out[a] = append(g.out[a], b) }

// path is a builds-on path from a to b (a included, b last), or nil.
func (g *depGraph) path(a, b uuid.UUID) []uuid.UUID {
	prev := map[uuid.UUID]uuid.UUID{}
	seen := map[uuid.UUID]bool{a: true}
	q := []uuid.UUID{a}
	for len(q) > 0 {
		n := q[0]
		q = q[1:]
		if n == b {
			var p []uuid.UUID
			for cur := b; ; cur = prev[cur] {
				p = append([]uuid.UUID{cur}, p...)
				if cur == a {
					return p
				}
			}
		}
		for _, m := range g.out[n] {
			if !seen[m] {
				seen[m] = true
				prev[m] = n
				q = append(q, m)
			}
		}
	}
	return nil
}

func cycleNames(ids []uuid.UUID, slugs map[uuid.UUID]string) string {
	parts := make([]string, len(ids))
	for i, id := range ids {
		parts[i] = slugs[id]
	}
	return strings.Join(parts, " → ")
}

func cycleErr(names string) error {
	return &platform.Error{Status: 409, Code: "dependency_cycle", Message: "That would make a cycle: " + names + ".", Detail: map[string]any{"cycle": names}}
}

// AddDep is POST /skills/:slug/deps: slug builds on builds_on. A cycle is
// refused with its path.
func (s *Service) AddDep(ctx context.Context, slug string, in DepInput) (Dep, error) {
	if err := requireRole(ctx, platform.RoleManager, "Changing a skill's dependencies"); err != nil {
		return Dep{}, err
	}
	target := ToKebabCase(in.BuildsOn)
	var out Dep
	sc := scopeOf(ctx)
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, true)
		if err != nil {
			return err
		}
		if x.Status == StatusArchived {
			return archivedErr()
		}
		to, err := getBySlug(ctx, tx, target, false)
		if err != nil {
			return platform.BadRequest("unknown_skill", fmt.Sprintf("There is no skill %q to build on.", target))
		}
		if to.ID == x.ID {
			return platform.BadRequest("self_dependency", "A skill can't build on itself.")
		}
		deps, err := allDeps(ctx, tx)
		if err != nil {
			return err
		}
		_, slugs, err := slugIDs(ctx, tx)
		if err != nil {
			return err
		}
		g := newDepGraph(deps)
		if p := g.path(to.ID, x.ID); p != nil {
			return cycleErr(cycleNames(append([]uuid.UUID{x.ID}, p...), slugs))
		}
		ok, err := insertDep(ctx, tx, sc.WorkspaceID, x.ID, to.ID, "manual")
		if err != nil {
			return err
		}
		if !ok {
			return platform.Conflict("dependency_exists", fmt.Sprintf("%s already builds on %s.", slug, to.Slug))
		}
		out = Dep{Skill: slug, BuildsOn: to.Slug, Source: "manual"}
		return s.activity(ctx, tx, platform.TopicSkills, "skills.dependency_added", x, slug+" now builds on "+to.Slug+".", map[string]any{"builds_on": to.Slug})
	})
	return out, err
}

// RemoveDep is DELETE /skills/:slug/deps/:builds_on.
func (s *Service) RemoveDep(ctx context.Context, slug, buildsOn string) error {
	if err := requireRole(ctx, platform.RoleManager, "Changing a skill's dependencies"); err != nil {
		return err
	}
	return s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		x, err := getBySlug(ctx, tx, slug, true)
		if err != nil {
			return err
		}
		to, err := getBySlug(ctx, tx, buildsOn, false)
		if err != nil {
			return err
		}
		ok, err := deleteDep(ctx, tx, x.ID, to.ID)
		if err != nil || !ok {
			return err
		}
		return s.activity(ctx, tx, platform.TopicSkills, "skills.dependency_removed", x, slug+" no longer builds on "+to.Slug+".", map[string]any{"builds_on": to.Slug})
	})
}
