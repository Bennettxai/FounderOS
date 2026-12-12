package skills

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// Import of a folder of SKILL.md files (§6.7). A skill is a directory
// holding SKILL.md; its files are everything under it except subdirectories
// that hold their own SKILL.md. The dry run parses everything, resolves
// builds_on across the set and the registry, compares shas and keeps the
// upload for 1 h; the commit creates new skills, adds versions to changed
// ones only when asked, one transaction per skill, and a second commit
// returns the stored result.

// Import results per skill.
const (
	ResultNew       = "new"
	ResultUpdate    = "update"
	ResultUnchanged = "unchanged"
	ResultInvalid   = "invalid"
	ResultSkipped   = "skipped"
)

// UploadFile is one file of an import, with its path relative to the
// chosen folder and, when the browser sent it, its File.lastModified in ms
// since the epoch (W07-13).
type UploadFile struct {
	Path         string
	Data         []byte
	LastModified *int64
}

// ReportSkill is one row of the dry run report.
type ReportSkill struct {
	Slug     string   `json:"slug"`
	Name     string   `json:"name"`
	Group    string   `json:"group"`
	Dir      string   `json:"dir"`
	Result   string   `json:"result"`
	Reason   *string  `json:"reason"`
	Files    int      `json:"files"`
	Size     int64    `json:"size"`
	SHA      string   `json:"sha"`
	BuildsOn []string `json:"builds_on"`
	Warnings []string `json:"warnings"`

	Stored []File `json:"stored,omitempty"` // server side only
	// OriginMS is the earliest last_modified of the skill's files (ms since
	// the epoch, never after the dry run), kept for the commit (W07-13).
	// Server side only.
	OriginMS *int64 `json:"origin_ms,omitempty"`
}

// Report is the dry run report.
type Report struct {
	Skills       []ReportSkill  `json:"skills"`
	Counts       map[string]int `json:"counts"`
	TotalFiles   int            `json:"total_files"`
	TotalSize    int64          `json:"total_size"`
	IgnoredFiles int            `json:"ignored_files"`
	Limits       map[string]any `json:"limits"`
}

// ImportCreated is POST /skills/import.
type ImportCreated struct {
	ImportID  uuid.UUID `json:"import_id"`
	Report    Report    `json:"report"`
	ExpiresAt time.Time `json:"expires_at"`
}

// CommitInput is POST /skills/import/:id/commit.
type CommitInput struct {
	UpdateChanged bool     `json:"update_changed"`
	Skip          []string `json:"skip"`
}

// Failed is one skill a commit couldn't import.
type Failed struct {
	Slug   string `json:"slug"`
	Reason string `json:"reason"`
}

// CommitResult is the commit's counts.
type CommitResult struct {
	Created   int      `json:"created"`
	Updated   int      `json:"updated"`
	Unchanged int      `json:"unchanged"`
	Skipped   int      `json:"skipped"`
	Failed    []Failed `json:"failed"`
}

func limitsInfo() map[string]any {
	return map[string]any{"skills": MaxImportSkills, "files_per_skill": MaxFilesPerSkill, "file_bytes": MaxFileBytes, "total_bytes": MaxImportBytes}
}

func publicReport(r Report) Report {
	out := r
	out.Skills = make([]ReportSkill, len(r.Skills))
	for i, s := range r.Skills {
		s.Stored, s.OriginMS = nil, nil
		out.Skills[i] = s
	}
	return out
}

// ignored reports whether an import path is skipped silently.
func ignored(p string) bool {
	for _, seg := range strings.Split(p, "/") {
		if seg == ".git" || seg == "node_modules" || seg == ".DS_Store" {
			return true
		}
	}
	return false
}

func strp(s string) *string { return &s }

type importSkill struct {
	dir   string
	files map[string][]byte // relative to dir
	// earliest is the smallest last_modified among the files (ms), nil when
	// none was sent.
	earliest *int64
}

// originOf is a new skill's origin_created_at from the dry run's file
// times; nil when the upload carried none.
func originOf(rs ReportSkill) *time.Time {
	if rs.OriginMS == nil {
		return nil
	}
	t := time.UnixMilli(*rs.OriginMS).UTC()
	return &t
}

// ImportDryRun is POST /skills/import.
func (s *Service) ImportDryRun(ctx context.Context, files []UploadFile) (ImportCreated, error) {
	if err := requireRole(ctx, platform.RoleManager, "Importing skills"); err != nil {
		return ImportCreated{}, err
	}
	var total int64
	clean := make([]UploadFile, 0, len(files))
	ignoredN := 0
	for _, f := range files {
		total += int64(len(f.Data))
		p, err := CleanPath(f.Path)
		if err != nil {
			return ImportCreated{}, badInvalid("invalid_path", err)
		}
		if ignored(p) {
			ignoredN++
			continue
		}
		clean = append(clean, UploadFile{Path: p, Data: f.Data, LastModified: f.LastModified})
	}
	if total > MaxImportBytes {
		return ImportCreated{}, &platform.Error{Status: 413, Code: "too_large", Message: "An import is capped at 25 MB in all."}
	}
	// Skill directories: every directory holding a SKILL.md.
	dirs := map[string]*importSkill{}
	for _, f := range clean {
		if path.Base(f.Path) == SkillFile {
			d := path.Dir(f.Path)
			if d == "." {
				d = ""
			}
			dirs[d] = &importSkill{dir: d, files: map[string][]byte{}}
		}
	}
	if len(dirs) == 0 {
		return ImportCreated{}, platform.BadRequest("nothing_to_import", "No SKILL.md was found in that folder.")
	}
	if len(dirs) > MaxImportSkills {
		return ImportCreated{}, platform.BadRequest("too_many_skills", fmt.Sprintf("An import holds at most %d skills; this folder has %d.", MaxImportSkills, len(dirs)))
	}
	// Each file belongs to the deepest skill directory above it.
	for _, f := range clean {
		best := ""
		found := false
		for d := range dirs {
			if (d == "" || strings.HasPrefix(f.Path, d+"/")) && (!found || len(d) > len(best)) {
				best, found = d, true
			}
		}
		if !found {
			ignoredN++
			continue
		}
		rel := f.Path
		if best != "" {
			rel = strings.TrimPrefix(f.Path, best+"/")
		}
		sk := dirs[best]
		sk.files[rel] = f.Data
		if lm := f.LastModified; lm != nil && *lm > 0 && (sk.earliest == nil || *lm < *sk.earliest) {
			v := *lm
			sk.earliest = &v
		}
	}
	keys := make([]string, 0, len(dirs))
	for d := range dirs {
		keys = append(keys, d)
	}
	sort.Strings(keys)

	var registry map[string]row
	var regDeps []depRow
	var slugOf map[uuid.UUID]string
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		rows, err := listSkills(ctx, tx, ListFilter{Status: "all"}, s.since30(), "", 0)
		if err != nil {
			return err
		}
		registry = map[string]row{}
		for _, r := range rows {
			registry[r.Slug] = r.row
		}
		if regDeps, err = allDeps(ctx, tx); err != nil {
			return err
		}
		_, slugOf, err = slugIDs(ctx, tx)
		return err
	}); err != nil {
		return ImportCreated{}, err
	}

	rep := Report{Skills: []ReportSkill{}, Counts: map[string]int{}, Limits: limitsInfo(), IgnoredFiles: ignoredN}
	drafts := map[string]draft{}
	seen := map[string]bool{}
	for _, d := range keys {
		sk := dirs[d]
		base := path.Base(d)
		if d == "" {
			base = ""
		}
		rs := ReportSkill{Dir: d, Slug: ToKebabCase(base), Files: len(sk.files), BuildsOn: []string{}, Warnings: []string{}}
		if sk.earliest != nil {
			// A clock ahead of the server's can't put a skill in the future.
			v := min(*sk.earliest, s.now().UnixMilli())
			rs.OriginMS = &v
		}
		for _, b := range sk.files {
			rs.Size += int64(len(b))
		}
		rep.TotalFiles += rs.Files
		rep.TotalSize += rs.Size
		fail := func(reason string) {
			rs.Result, rs.Reason = ResultInvalid, strp(reason)
		}
		switch {
		case d == "":
			fail("SKILL.md sits at the top of the folder; each skill needs its own folder (its name is the slug)")
		case !IsKebab(rs.Slug):
			fail("the folder name doesn't make a kebab-case slug of up to 60 characters")
		case rs.Files > MaxFilesPerSkill:
			fail(fmt.Sprintf("it has %d files; a skill holds at most %d", rs.Files, MaxFilesPerSkill))
		}
		if rs.Result == "" {
			for p, b := range sk.files {
				if len(b) > MaxFileBytes {
					fail(p + " is over 1 MB")
					break
				}
			}
		}
		if rs.Result == "" && seen[rs.Slug] {
			rs.Result, rs.Reason = ResultSkipped, strp("another folder in this upload is also "+rs.Slug)
		}
		if rs.Result == "" {
			dr, err := buildDraft(sk.files)
			if err != nil {
				fail(err.Error())
			} else {
				rs.Name, rs.Group, rs.SHA = dr.fm.Name, dr.place.Key(), dr.sha
				if ToKebabCase(dr.fm.Name) != rs.Slug {
					rs.Warnings = append(rs.Warnings, fmt.Sprintf("frontmatter name %q differs from the folder; the slug is %s", dr.fm.Name, rs.Slug))
				}
				seen[rs.Slug] = true
				switch cur, ok := registry[rs.Slug]; {
				case !ok:
					rs.Result = ResultNew
				case cur.Status == StatusArchived:
					rs.Result, rs.Reason = ResultSkipped, strp(rs.Slug+" is archived in the registry; restore it first")
				case cur.CurrentSHA == dr.sha:
					rs.Result = ResultUnchanged
				default:
					rs.Result = ResultUpdate
				}
				drafts[rs.Slug] = dr
				rs.BuildsOn = append(rs.BuildsOn, dr.fm.BuildsOn...)
			}
		}
		rep.Skills = append(rep.Skills, rs)
	}
	// builds_on across the set and the registry; an edge that would close a
	// cycle is dropped with a warning (§6.7).
	ids := map[string]uuid.UUID{}
	for slug, r := range registry {
		ids[slug] = r.ID
	}
	inSet := map[string]bool{}
	for _, rs := range rep.Skills {
		if rs.Result == ResultNew || rs.Result == ResultUpdate || rs.Result == ResultUnchanged {
			inSet[rs.Slug] = true
			if _, ok := ids[rs.Slug]; !ok {
				ids[rs.Slug] = uuid.NewSHA1(uuid.NameSpaceURL, []byte("import:"+rs.Slug))
			}
		}
	}
	g := &depGraph{out: map[uuid.UUID][]uuid.UUID{}}
	for _, d := range regDeps {
		// frontmatter deps of skills this import rewrites are replaced
		if inSet[slugOf[d.Skill]] && d.Source == "frontmatter" {
			continue
		}
		g.add(d.Skill, d.BuildsOn)
	}
	names := map[uuid.UUID]string{}
	for slug, id := range ids {
		names[id] = slug
	}
	for i := range rep.Skills {
		rs := &rep.Skills[i]
		if !inSet[rs.Slug] {
			continue
		}
		var keep []string
		for _, b := range rs.BuildsOn {
			to, ok := ids[b]
			if !ok || b == rs.Slug {
				rs.Warnings = append(rs.Warnings, "builds_on names "+b+", which isn't in this folder or the registry")
				continue
			}
			if p := g.path(to, ids[rs.Slug]); p != nil {
				rs.Warnings = append(rs.Warnings, "dropped builds_on "+b+": it would close the cycle "+cycleNames(append([]uuid.UUID{ids[rs.Slug]}, p...), names))
				continue
			}
			g.add(ids[rs.Slug], to)
			keep = append(keep, b)
		}
		if keep == nil {
			keep = []string{}
		}
		rs.BuildsOn = keep
	}
	for _, rs := range rep.Skills {
		rep.Counts[rs.Result]++
	}

	// Keep the upload for the commit: <ws>/skills/import-<id>/<path hash>.
	sc := scopeOf(ctx)
	st, err := s.store()
	if err != nil {
		return ImportCreated{}, err
	}
	id := uuid.New()
	prefix := sc.WorkspaceID.String() + "/" + Module + "/import-" + id.String() + "/"
	var written []string
	for i := range rep.Skills {
		rs := &rep.Skills[i]
		if rs.Result != ResultNew && rs.Result != ResultUpdate {
			continue
		}
		sk := dirs[rs.Dir]
		paths := make([]string, 0, len(sk.files))
		for p := range sk.files {
			paths = append(paths, p)
		}
		sort.Strings(paths)
		for _, p := range paths {
			k, err := storage.Key(sc.WorkspaceID, Module, "import-"+id.String(), HashBytes([]byte(rs.Dir + "/" + p))[:48])
			if err != nil {
				s.dropFiles(ctx, written)
				return ImportCreated{}, err
			}
			if _, err := st.Put(ctx, k, bytes.NewReader(sk.files[p]), storage.PutOptions{}); err != nil {
				s.dropFiles(ctx, written)
				return ImportCreated{}, err
			}
			written = append(written, k)
			rs.Stored = append(rs.Stored, File{Path: p, Size: int64(len(sk.files[p])), SHA256: HashBytes(sk.files[p]), StorageKey: k})
		}
	}
	raw, err := json.Marshal(rep)
	if err != nil {
		return ImportCreated{}, err
	}
	im := importRow{ID: id, CreatedBy: actor(ctx), Prefix: prefix, Report: raw, ExpiresAt: s.now().Add(ImportTTL), CreatedAt: s.now()}
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := insertImport(ctx, tx, sc.WorkspaceID, im); err != nil {
			return err
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicSkills, Type: "skills.import_checked", SubjectKind: "skill_import", SubjectID: id.String(),
			Summary: fmt.Sprintf("Checked a folder of %d skills for import.", len(rep.Skills)), Data: map[string]any{"counts": rep.Counts}})
		return err
	}); err != nil {
		s.dropFiles(ctx, written)
		return ImportCreated{}, err
	}
	return ImportCreated{ImportID: id, Report: publicReport(rep), ExpiresAt: im.ExpiresAt}, nil
}

// ImportCommit is POST /skills/import/:id/commit.
func (s *Service) ImportCommit(ctx context.Context, id uuid.UUID, in CommitInput) (CommitResult, error) {
	if err := requireRole(ctx, platform.RoleManager, "Importing skills"); err != nil {
		return CommitResult{}, err
	}
	var im importRow
	var stored *CommitResult
	expired := false
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if im, err = getImport(ctx, tx, id); err != nil {
			return err
		}
		switch {
		case im.Status == "committed":
			var r CommitResult
			if err := json.Unmarshal(im.Result, &r); err != nil {
				return err
			}
			stored = &r
		case im.Status == "expired" || !s.now().Before(im.ExpiresAt):
			expired = true
			return expireImport(ctx, tx, id)
		}
		return nil
	}); err != nil {
		return CommitResult{}, err
	}
	if stored != nil {
		return *stored, nil
	}
	var rep Report
	_ = json.Unmarshal(im.Report, &rep)
	if expired {
		s.dropStored(ctx, rep)
		return CommitResult{}, &platform.Error{Status: 410, Code: "import_expired", Message: "This import's report expired after 1 h. Run the import again."}
	}
	skip := map[string]bool{}
	for _, sl := range in.Skip {
		skip[strings.TrimSpace(sl)] = true
	}
	res := CommitResult{Failed: []Failed{}}
	var withDeps []ReportSkill
	for _, rs := range rep.Skills {
		switch {
		case rs.Result == ResultInvalid:
			reason := "invalid"
			if rs.Reason != nil {
				reason = *rs.Reason
			}
			res.Failed = append(res.Failed, Failed{Slug: orDir(rs), Reason: reason})
			continue
		case rs.Result == ResultUnchanged:
			res.Unchanged++
			continue
		case rs.Result == ResultSkipped, skip[rs.Slug], rs.Result == ResultUpdate && !in.UpdateChanged:
			res.Skipped++
			continue
		}
		if err := s.commitOne(ctx, rs); err != nil {
			res.Failed = append(res.Failed, Failed{Slug: rs.Slug, Reason: platform.AsError(err).Message})
			continue
		}
		if rs.Result == ResultNew {
			res.Created++
		} else {
			res.Updated++
		}
		if len(rs.BuildsOn) > 0 {
			withDeps = append(withDeps, rs)
		}
	}
	// Dependencies once every skill exists (a skill may build on one this
	// import created after it).
	for _, rs := range withDeps {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			x, err := getBySlug(ctx, tx, rs.Slug, true)
			if err != nil {
				return err
			}
			_, err = s.replaceFrontmatterDeps(ctx, tx, x, rs.BuildsOn, false)
			return err
		})
		if err != nil {
			s.d.Log.Warn("fos skills: import deps", "slug", rs.Slug, "err", err)
		}
	}
	raw, _ := json.Marshal(res)
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := finishImport(ctx, tx, id, raw); err != nil {
			return err
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicSkills, Type: "skills.imported", SubjectKind: "skill_import", SubjectID: id.String(),
			Summary: fmt.Sprintf("Imported skills: %d created, %d updated, %d unchanged, %d skipped, %d failed.", res.Created, res.Updated, res.Unchanged, res.Skipped, len(res.Failed)),
			Data:    map[string]any{"created": res.Created, "updated": res.Updated, "unchanged": res.Unchanged, "skipped": res.Skipped, "failed": len(res.Failed)}})
		return err
	}); err != nil {
		return CommitResult{}, err
	}
	s.dropStored(ctx, rep)
	return res, nil
}

func orDir(rs ReportSkill) string {
	if rs.Slug != "" {
		return rs.Slug
	}
	if rs.Dir != "" {
		return rs.Dir
	}
	return "(top of the folder)"
}

func (s *Service) dropStored(ctx context.Context, rep Report) {
	var keys []string
	for _, rs := range rep.Skills {
		for _, f := range rs.Stored {
			keys = append(keys, f.StorageKey)
		}
	}
	s.dropFiles(ctx, keys)
}

// commitOne imports one skill in its own transaction.
func (s *Service) commitOne(ctx context.Context, rs ReportSkill) error {
	files := map[string][]byte{}
	for _, f := range rs.Stored {
		b, err := s.readFile(ctx, f, MaxFileBytes)
		if err != nil {
			return err
		}
		files[f.Path] = b
	}
	d, err := buildDraft(files)
	if err != nil {
		return badInvalid("invalid_frontmatter", err)
	}
	d.lenientDeps = true
	d.fm.BuildsOn = nil // dependencies land in the second pass
	if rs.Result == ResultNew {
		_, err := s.insertNew(ctx, rs.Slug, d, SourceImport, StatusLive, originOf(rs))
		return err
	}
	var x row
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		x, err = getBySlug(ctx, tx, rs.Slug, false)
		return err
	}); err != nil {
		return err
	}
	if x.Status == StatusArchived {
		return archivedErr()
	}
	return s.saveVersion(ctx, x, d, x.CurrentSHA)
}
