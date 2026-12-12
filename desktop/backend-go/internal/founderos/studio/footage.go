package studio

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var videoExt = map[string]bool{".mp4": true, ".mov": true, ".mxf": true, ".mts": true, ".m4v": true, ".avi": true, ".mkv": true, ".insv": true}

// ---- sources ----

// CreateSource is POST /sources (Drive folder or the dump folder).
func (s *Service) CreateSource(ctx context.Context, in SourceCreate) (Source, error) {
	if in.Kind != "drive_folder" && in.Kind != "dump_folder" {
		return Source{}, platform.BadRequest("invalid_kind", "kind is drive_folder or dump_folder.")
	}
	if !driveIDRe.MatchString(in.DriveFolderID) {
		return Source{}, platform.BadRequest("invalid_folder", "That isn't a Drive folder id.")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len([]rune(name)) > 120 {
		return Source{}, platform.BadRequest("invalid_name", "A source name is 1 to 120 characters.")
	}
	if !s.driveFor(ctx).Configured(ctx) {
		return Source{}, platform.NotConfigured("Google Drive", "/connections#google_drive")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Source
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
			sc.WorkspaceID, in.Kind, name, in.DriveFolderID, sc.UserID).Scan(&id)
		if isUnique(err, "") {
			return platform.Conflict("source_exists", "That folder is already a source.")
		}
		if err != nil {
			return mapPgErr(err)
		}
		if err := s.event(ctx, tx, "source.created", "source", id.String(), "Added source "+name+".", map[string]any{"source_id": id}); err != nil {
			return err
		}
		out, err = getSource(ctx, tx, id)
		return err
	})
	if err == nil {
		s.fillLevels(ctx, []*Source{&out})
	}
	return out, err
}

// ScanSource is fos-studio-drive-scan for one source (§6.7): new files make
// clips, still images make photo clips, a dump file is stable when its size
// and md5 hold across two scans 10 minutes apart, removed files go.
func (s *Service) ScanSource(ctx context.Context, id uuid.UUID) (ScanStarted, error) {
	out := ScanStarted{ScanID: uuid.New()}
	var src Source
	var files []DriveFile
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		src, err = getSource(ctx, tx, id)
		return err
	}); err != nil {
		return out, err
	}
	if src.Kind == "upload" {
		return out, nil
	}
	if !s.driveFor(ctx).Configured(ctx) {
		return out, platform.NotConfigured("Google Drive", "/connections#google_drive")
	}
	ws, _ := ScopeWS(ctx)
	files, err := s.driveFor(ctx).List(ctx, ws, deref(src.DriveFolderID))
	now := s.now()
	if err != nil {
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, e := tx.Exec(ctx, `UPDATE fos_studio_sources SET state = 'error', error = left($2, 1000), last_scan_at = $3 WHERE id = $1`, id, err.Error(), now)
			return e
		})
		return out, platform.UpstreamFailed("Google Drive", err)
	}
	dump := src.Kind == "dump_folder"
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		have, err := driveClips(ctx, tx, id)
		if err != nil {
			return err
		}
		byID := map[string]driveClip{}
		for _, c := range have {
			byID[c.DriveFileID] = c
		}
		seen := map[string]bool{}
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		for _, f := range files {
			ext := strings.ToLower(path.Ext(f.Name))
			if !videoExt[ext] && !photoExt[ext] {
				continue
			}
			seen[f.ID] = true
			var md5 *string
			if f.MD5 != "" {
				md5 = ptr(f.MD5)
			}
			c, ok := byID[f.ID]
			if !ok {
				var ds *string
				if dump {
					ds = ptr("waiting")
				}
				fid, mime := f.ID, f.MimeType
				created := f.CreatedTime
				cid, err := insertClip(ctx, tx, ws, newClip{SourceID: id, Media: mediaOf(f.Name), Origin: "drive", DriveFileID: &fid, Filename: f.Name,
					Path: strings.Trim(f.Folder+"/"+f.Name, "/"), Size: f.Size, MD5: md5, Mime: &mime, CapturedAt: &created, DumpState: ds, Now: now})
				if err != nil {
					return err
				}
				out.Added++
				if !dump && st.IndexFootage {
					if err := s.queueIndex(ctx, tx, cid); err != nil {
						return err
					}
				}
				continue
			}
			changed := c.SizeBytes != f.Size || deref(c.MD5) != f.MD5
			if changed {
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET size_bytes = $2, md5 = $3, stable_at = NULL,
					dump_state = CASE WHEN dump_state = 'gone' THEN 'waiting' ELSE dump_state END WHERE id = $1`, c.ID, f.Size, md5); err != nil {
					return err
				}
				continue
			}
			if dump && c.StableAt == nil && f.MD5 != "" && now.Sub(c.UpdatedAt) >= StableGap {
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET stable_at = $2 WHERE id = $1`, c.ID, now); err != nil {
					return err
				}
				out.Stable++
			}
		}
		for _, c := range have {
			if seen[c.DriveFileID] {
				continue
			}
			if dump {
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET dump_state = 'gone' WHERE id = $1 AND dump_state IS DISTINCT FROM 'gone'`, c.ID); err != nil {
					return err
				}
			} else if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_clips WHERE id = $1`, c.ID); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_sources SET state = 'active', error = NULL, last_scan_at = $2 WHERE id = $1`, id, now); err != nil {
			return err
		}
		return s.event(ctx, tx, "footage.indexed", "source", id.String(), fmt.Sprintf("Scanned %s: %d new, %d now stable.", src.Name, out.Added, out.Stable),
			map[string]any{"source_id": id, "added": out.Added, "stable": out.Stable})
	})
	return out, err
}

// ScanAllOnce scans every active Drive source in every workspace.
func (s *Service) ScanAllOnce(ctx context.Context) {
	s.eachWorkspace(ctx, "fos-studio-drive-scan", func(ctx context.Context) error {
		var ids []uuid.UUID
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			srcs, err := listSources(ctx, tx)
			for _, x := range srcs {
				if x.Kind != "upload" && x.State != "paused" {
					ids = append(ids, x.ID)
				}
			}
			return err
		}); err != nil {
			return err
		}
		for _, id := range ids {
			if _, err := s.ScanSource(ctx, id); err != nil {
				s.d.Log.Warn("studio: drive scan", "source", id, "err", err)
			}
		}
		return nil
	})
}

// fillLevels sets each source's footage level (§6.7): Index when indexing
// is on and it has a tagged clip, else Files.
func (s *Service) fillLevels(ctx context.Context, srcs []*Source) {
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		for _, x := range srcs {
			x.Level = "files"
			if st.IndexFootage {
				n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_clips WHERE source_id = $1 AND index_state = 'tagged'`, x.ID)
				if n > 0 {
					x.Level = "index"
				}
			}
		}
		return nil
	})
}

// Levels is the level per source (status, footage_status, the chat).
func (s *Service) Levels(ctx context.Context, tx pgx.Tx) ([]SourceLevel, bool, error) {
	st, err := s.SettingsNow(ctx, tx)
	if err != nil {
		return nil, false, err
	}
	rows, err := all[SourceLevel](ctx, tx, `SELECT s.id AS source_id, s.name,
		(SELECT count(*) FROM fos_studio_clips c WHERE c.source_id = s.id) AS clips,
		(SELECT count(*) FROM fos_studio_clips c WHERE c.source_id = s.id AND c.index_state IN ('indexed', 'tagged')) AS indexed,
		(SELECT count(*) FROM fos_studio_clips c WHERE c.source_id = s.id AND c.index_state = 'tagged') AS tagged
		FROM fos_studio_sources s ORDER BY s.name`)
	for i := range rows {
		rows[i].Level = "files"
		if st.IndexFootage && rows[i].Tagged > 0 {
			rows[i].Level = "index"
		}
	}
	return rows, st.IndexFootage, err
}

// ---- dump plans (§6.7, intake spec §4) ----

var cameraFamilies = []struct {
	re     *regexp.Regexp
	family string
}{
	{regexp.MustCompile(`^C\d{4}`), "Sony"},
	{regexp.MustCompile(`^IMG_\d{4}`), "Phone"},
	{regexp.MustCompile(`^DJI_\d{4}`), "DJI"},
	{regexp.MustCompile(`^GX\d{6}`), "GoPro"},
	{regexp.MustCompile(`^PXL_`), "Pixel"},
}

func familyOf(name string) string {
	for _, f := range cameraFamilies {
		if f.re.MatchString(strings.ToUpper(name)) || f.re.MatchString(name) {
			return f.family
		}
	}
	return "other"
}

// BuildPlan is POST /dump/plans: stable waiting files grouped by camera
// family, then capture day; duplicates by md5.
func (s *Service) BuildPlan(ctx context.Context, source uuid.UUID) (DumpPlan, error) {
	a := actorFrom(ctx)
	ws, _ := ScopeWS(ctx)
	var out DumpPlan
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := getSource(ctx, tx, source); err != nil {
			return platform.BadRequest("unknown_source", "That source doesn't exist.")
		}
		clips, err := all[Clip](ctx, tx, clipSelect+` WHERE source_id = $1 AND dump_state = 'waiting' AND stable_at IS NOT NULL ORDER BY filename`, source)
		if err != nil {
			return err
		}
		if len(clips) == 0 {
			return platform.Conflict("dump_nothing_stable", "Nothing has finished uploading yet")
		}
		body := DumpBody{Duplicates: map[string][]uuid.UUID{}, LeftInDump: []uuid.UUID{}}
		byMD5 := map[string]uuid.UUID{}
		groups := map[string]*DumpGroup{}
		keys := []string{}
		ids := []uuid.UUID{}
		for _, c := range clips {
			if c.MD5 != nil {
				if first, ok := byMD5[*c.MD5]; ok {
					body.Duplicates[first.String()] = append(body.Duplicates[first.String()], c.ID)
					if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET dump_state = 'duplicate' WHERE id = $1`, c.ID); err != nil {
						return err
					}
					continue
				}
				byMD5[*c.MD5] = c.ID
			}
			fam := familyOf(c.Filename)
			day, timeKind := c.FirstSeenAt.UTC().Format("2006-01-02"), "guessed"
			if c.CapturedAt != nil {
				day = c.CapturedAt.UTC().Format("2006-01-02")
				if deref(c.CapturedTime) == "exact" {
					timeKind = "exact"
				}
			}
			k := fam + "|" + day
			g, ok := groups[k]
			if !ok {
				label := fmt.Sprintf("%s %s", fam, day)
				g = &DumpGroup{Key: k, Family: fam, Camera: fam, Days: []string{day}, Time: timeKind, Label: label, TargetTitle: label, ClipIDs: []uuid.UUID{}}
				groups[k] = g
				keys = append(keys, k)
			}
			g.ClipIDs = append(g.ClipIDs, c.ID)
			g.SizeBytes += c.SizeBytes
			if c.DurationMS != nil {
				g.DurationS += float64(*c.DurationMS) / 1000
			}
			ids = append(ids, c.ID)
		}
		sort.Strings(keys)
		for _, k := range keys {
			g := groups[k]
			g.Summary = fmt.Sprintf("%d clips from the %s camera on %s.", len(g.ClipIDs), g.Camera, strings.Join(g.Days, ", "))
			body.Groups = append(body.Groups, *g)
		}
		if body.Groups == nil {
			body.Groups = []DumpGroup{}
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO fos_studio_dump_plans (workspace_id, source_id, status, body, created_by) VALUES ($1, $2, 'proposed', $3, $4) RETURNING id`,
			ws, source, jsonOf(body), a.UserID).Scan(&id)
		if isUnique(err, "uq_fos_studio_dump_plans_open") {
			return platform.Conflict("plan_open", "This dump already has a plan waiting. Apply or discard it first.")
		}
		if err != nil {
			return mapPgErr(err)
		}
		if err := setClipsDump(ctx, tx, ids, "planned", nil, false); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "dump.plan", "plan", id.String(), fmt.Sprintf("Planned %d groups from the dump.", len(body.Groups)), map[string]any{"plan_id": id}); err != nil {
			return err
		}
		out, err = planByID(ctx, tx, id)
		return err
	})
	return out, err
}

// EditPlan is PATCH /dump/plans/:id.
func (s *Service) EditPlan(ctx context.Context, id uuid.UUID, in PlanEdit) (DumpPlan, error) {
	var out DumpPlan
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, err := planByID(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.Status != "proposed" {
			return platform.Conflict("plan_not_proposed", "Only a proposed plan can change.")
		}
		idx := -1
		for i, g := range p.Body.Groups {
			if g.Key == in.Key {
				idx = i
			}
		}
		if idx < 0 {
			return platform.BadRequest("unknown_group", "That group isn't in the plan.")
		}
		g := &p.Body.Groups[idx]
		switch in.Op {
		case "retarget":
			t := strings.TrimSpace(in.Title)
			if t == "" || len([]rune(t)) > 160 {
				return platform.BadRequest("invalid_title", "A shoot title is 1 to 160 characters.")
			}
			g.TargetTitle = t
		case "ignore":
			g.Ignored = deref(in.Ignored)
		case "merge":
			to := -1
			for i, x := range p.Body.Groups {
				if x.Key == in.Into {
					to = i
				}
			}
			if to < 0 || to == idx {
				return platform.BadRequest("unknown_group", "Merge needs another group in this plan (into).")
			}
			dst := &p.Body.Groups[to]
			dst.ClipIDs = append(dst.ClipIDs, g.ClipIDs...)
			dst.Days = append(dst.Days, g.Days...)
			dst.SizeBytes += g.SizeBytes
			dst.DurationS += g.DurationS
			p.Body.Groups = append(p.Body.Groups[:idx], p.Body.Groups[idx+1:]...)
		case "split":
			if len(g.ClipIDs) < 2 {
				return platform.Conflict("cannot_split", "A group of one clip can't be split.")
			}
			half := len(g.ClipIDs) / 2
			ng := *g
			ng.Key, ng.ClipIDs, ng.Label, ng.TargetTitle = g.Key+"-2", append([]uuid.UUID{}, g.ClipIDs[half:]...), g.Label+" (2)", g.TargetTitle+" (2)"
			g.ClipIDs = g.ClipIDs[:half]
			p.Body.Groups = append(p.Body.Groups, ng)
		default:
			return platform.BadRequest("invalid_op", "op is retarget, ignore, merge or split.")
		}
		if err := savePlanBody(ctx, tx, id, p.Body); err != nil {
			return err
		}
		out, err = planByID(ctx, tx, id)
		return err
	})
	return out, err
}

// ApplyPlan creates the shoots in Postgres only; Drive files never move.
func (s *Service) ApplyPlan(ctx context.Context, id uuid.UUID) (DumpPlan, error) {
	ws, _ := ScopeWS(ctx)
	now := s.now()
	var out DumpPlan
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, err := planByID(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.Status != "proposed" {
			return platform.Conflict("plan_not_proposed", "Only a proposed plan can be applied.")
		}
		p.Body.ShootIDs = []uuid.UUID{}
		for _, g := range p.Body.Groups {
			if g.Ignored {
				if err := setClipsDump(ctx, tx, g.ClipIDs, "ignored", nil, false); err != nil {
					return err
				}
				continue
			}
			var day *string
			if len(g.Days) > 0 {
				day = &g.Days[0]
			}
			cam := g.Camera
			sid, err := insertShoot(ctx, tx, ws, g.TargetTitle, day, &p.SourceID, &cam, g.Graded, &id)
			if err != nil {
				return err
			}
			p.Body.ShootIDs = append(p.Body.ShootIDs, sid)
			if err := setClipsDump(ctx, tx, g.ClipIDs, "organized", &sid, true); err != nil {
				return err
			}
		}
		if err := savePlanBody(ctx, tx, id, p.Body); err != nil {
			return err
		}
		if err := setPlanStatus(ctx, tx, id, "applied", &now, ptr(now.Add(DumpUndoWindow))); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "dump.plan", "plan", id.String(), fmt.Sprintf("Organized the dump into %d shoots.", len(p.Body.ShootIDs)), map[string]any{"plan_id": id, "status": "applied"}); err != nil {
			return err
		}
		out, err = planByID(ctx, tx, id)
		return err
	})
	return out, err
}

// UndoPlan undoes an applied plan within 24 h, unless a shoot has an edit.
func (s *Service) UndoPlan(ctx context.Context, id uuid.UUID) (DumpPlan, error) {
	var out DumpPlan
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, err := planByID(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.Status != "applied" {
			return platform.Conflict("plan_not_applied", "Only an applied plan can be undone.")
		}
		if p.UndoUntil == nil || !s.now().Before(*p.UndoUntil) {
			return platform.Conflict("undo_expired", "Undo ran out at "+p.UndoUntil.UTC().Format("2006-01-02 15:04")+" UTC")
		}
		for _, sid := range p.Body.ShootIDs {
			sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, sid)
			if err != nil {
				continue
			}
			if sh.EditCount > 0 {
				return platform.Conflict("undo_blocked", sh.Title+" already has an edit")
			}
		}
		ids := []uuid.UUID{}
		for _, g := range p.Body.Groups {
			ids = append(ids, g.ClipIDs...)
		}
		if err := setClipsDump(ctx, tx, ids, "waiting", nil, true); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_shoots WHERE id = ANY($1)`, p.Body.ShootIDs); err != nil {
			return err
		}
		if err := setPlanStatus(ctx, tx, id, "undone", nil, nil); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "dump.plan", "plan", id.String(), "The dump plan was undone.", map[string]any{"plan_id": id, "status": "undone"}); err != nil {
			return err
		}
		out, err = planByID(ctx, tx, id)
		return err
	})
	return out, err
}

// DiscardPlan drops a proposed plan; its files go back to waiting.
func (s *Service) DiscardPlan(ctx context.Context, id uuid.UUID) (DumpPlan, error) {
	var out DumpPlan
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, err := planByID(ctx, tx, id)
		if err != nil {
			return err
		}
		if p.Status != "proposed" {
			return platform.Conflict("plan_not_proposed", "Only a proposed plan can be discarded.")
		}
		ids := []uuid.UUID{}
		for _, g := range p.Body.Groups {
			ids = append(ids, g.ClipIDs...)
		}
		if err := setClipsDump(ctx, tx, ids, "waiting", nil, false); err != nil {
			return err
		}
		if err := setPlanStatus(ctx, tx, id, "discarded", nil, nil); err != nil {
			return err
		}
		out, err = planByID(ctx, tx, id)
		return err
	})
	return out, err
}

// AssignFootage is POST /shoots/:id/clips and studio_assign_footage.
func (s *Service) AssignFootage(ctx context.Context, shoot uuid.UUID, clips []uuid.UUID) (AssignResult, error) {
	if len(clips) < 1 || len(clips) > 500 {
		return AssignResult{}, platform.BadRequest("invalid_clips", "Assign 1 to 500 clips.")
	}
	a := actorFrom(ctx)
	if err := need(a, "footage"); err != nil {
		return AssignResult{}, err
	}
	var out AssignResult
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, shoot)
		if err != nil {
			return err
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_clips WHERE id = ANY($1) AND dump_state = 'planned'`, clips)
		if err != nil {
			return err
		}
		if n > 0 {
			return platform.Conflict("clip_in_open_plan", "Some of those files are in a dump plan. Apply or discard it first.")
		}
		moved, err := exec(ctx, tx, `UPDATE fos_studio_clips SET shoot_id = $2, dump_state = CASE WHEN dump_state IS NULL THEN NULL ELSE 'organized' END
			WHERE id = ANY($1)`, clips, shoot)
		if err != nil {
			return err
		}
		out.Moved = int(moved)
		if err := s.event(ctx, tx, "footage.assigned", "shoot", shoot.String(), fmt.Sprintf("%d clips moved into %s.", moved, sh.Title), map[string]any{"shoot_id": shoot, "clip_ids": clips}); err != nil {
			return err
		}
		out.Shoot, err = s.shootFull(ctx, tx, shoot)
		return err
	})
	return out, err
}

func (s *Service) shootFull(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Shoot, error) {
	sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, id)
	if err != nil {
		return sh, err
	}
	sh.PosterURL = s.sign(sh.PosterKey)
	sh.PosterKey = nil
	clips, err := all[Clip](ctx, tx, clipSelect+` WHERE shoot_id = $1 ORDER BY position, filename`, id)
	for i := range clips {
		s.signClip(ctx, &clips[i])
	}
	sh.Clips = clips
	return sh, err
}

// ---- indexing (§6.7) ----

// queueIndex queues a footage_index job for a new clip (skipped while
// index_footage is off).
func (s *Service) queueIndex(ctx context.Context, tx pgx.Tx, clip uuid.UUID) error {
	st, err := s.SettingsNow(ctx, tx)
	if err != nil || !st.IndexFootage {
		return err
	}
	ws, _ := ScopeWS(ctx)
	id, err := insertJob(ctx, tx, ws, newJob{Kind: "footage_index", ClipID: &clip, ReqKind: "worker", ReqID: "studio"})
	if err != nil {
		return err
	}
	return s.event(ctx, tx, "job.queued", "job", id.String(), "Queued footage indexing.", map[string]any{"job_id": id, "clip_id": clip, "kind": "footage_index"})
}

// LandIndex is POST /fos-worker/studio/footage/:clip_id/index.
func (s *Service) LandIndex(ctx context.Context, clipID uuid.UUID, in IndexInput) (IndexResult, error) {
	if len(in.Shots) > 5000 {
		return IndexResult{}, platform.BadRequest("too_many_shots", "At most 5,000 shots a clip.")
	}
	if len(in.SheetUploadIDs) > 600 {
		return IndexResult{}, platform.BadRequest("too_many_sheets", "At most 600 contact sheets a clip.")
	}
	for _, sh := range in.Shots {
		if sh.TOutMS <= sh.TInMS || sh.TOutMS-sh.TInMS > 20000 {
			return IndexResult{}, platform.BadRequest("shot_too_long", "A shot is over 20 s (or ends before it starts); split it.")
		}
		if len(sh.KeyframeUploadIDs) > 3 {
			return IndexResult{}, platform.BadRequest("invalid_keyframes", "A shot has at most 3 keyframes.")
		}
	}
	ws, _ := ScopeWS(ctx)
	var out IndexResult
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		c, err := s.getClip(ctx, tx, clipID)
		if err != nil {
			return err
		}
		p := in.Probe
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET duration_ms = coalesce($2, duration_ms), width = coalesce($3, width),
			height = coalesce($4, height), fps = coalesce($5, fps), vcodec = coalesce($6, vcodec), has_audio = coalesce($7, has_audio),
			camera = coalesce($8, camera), captured_at = coalesce($9, captured_at), captured_time = CASE WHEN $9::timestamptz IS NULL THEN captured_time ELSE 'exact' END,
			sha256 = coalesce($10, sha256), index_state = 'indexed', index_error = NULL WHERE id = $1`,
			clipID, p.DurationMS, p.Width, p.Height, p.FPS, p.VCodec, p.HasAudio, p.Camera, p.CapturedAt, p.SHA256); err != nil {
			return mapPgErr(err)
		}
		orient := orientation(p.Width, p.Height)
		if len(in.SheetUploadIDs) > 0 {
			sheets := make([]string, 0, len(in.SheetUploadIDs))
			for _, u := range in.SheetUploadIDs {
				up, err := s.completeFor(ctx, tx, u)
				if err != nil {
					return err
				}
				sheets = append(sheets, up.Key)
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET sheet_keys = $2 WHERE id = $1`, clipID, sheets); err != nil {
				return err
			}
		}
		if in.Photo != nil || c.Media == "photo" {
			var thumb *string
			if in.Photo != nil {
				u, err := s.completeFor(ctx, tx, in.Photo.ThumbUploadID)
				if err != nil {
					return err
				}
				thumb = &u.Key
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_photos (workspace_id, clip_id, thumb_key, orientation, search_text) VALUES ($1, $2, $3, $4, $5)
				ON CONFLICT (clip_id) DO UPDATE SET thumb_key = coalesce(EXCLUDED.thumb_key, fos_studio_photos.thumb_key), orientation = EXCLUDED.orientation`,
				ws, clipID, thumb, orient, c.Filename); err != nil {
				return mapPgErr(err)
			}
		} else {
			if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_shots WHERE clip_id = $1`, clipID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_transcripts WHERE clip_id = $1`, clipID); err != nil {
				return err
			}
			for _, t := range in.Transcript {
				if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_transcripts (workspace_id, clip_id, t_in_ms, t_out_ms, text) VALUES ($1, $2, $3, $4, left($5, 4000))`,
					ws, clipID, t.TInMS, t.TOutMS, t.Text); err != nil {
					return mapPgErr(err)
				}
			}
			for _, sh := range in.Shots {
				keys := []string{}
				for _, u := range sh.KeyframeUploadIDs {
					up, err := s.completeFor(ctx, tx, u)
					if err != nil {
						return err
					}
					keys = append(keys, up.Key)
				}
				var thumb *string
				if len(keys) > 0 {
					thumb = &keys[len(keys)/2]
				}
				words := transcriptIn(in.Transcript, sh.TInMS, sh.TOutMS)
				if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, keyframe_keys, thumb_key, orientation, transcript, search_text)
					VALUES ($1, $2, $3, $4, $5, $6, $7, nullif($8, ''), $9)`, ws, clipID, sh.TInMS, sh.TOutMS, keys, thumb, orient, words, c.Filename+" "+words); err != nil {
					return mapPgErr(err)
				}
			}
		}
		if err := s.event(ctx, tx, "footage.indexed", "clip", clipID.String(), c.Filename+" was indexed.", map[string]any{"clip_id": clipID, "shots": len(in.Shots)}); err != nil {
			return err
		}
		if out.Clip, err = s.getClip(ctx, tx, clipID); err != nil {
			return err
		}
		out.Shots, err = shotsForClip(ctx, tx, clipID)
		for i := range out.Shots {
			out.Shots[i].ThumbURL = s.sign(out.Shots[i].ThumbKey)
			out.Shots[i].ThumbKey, out.Shots[i].KeyframeKeys = nil, nil
		}
		if c.Media == "photo" {
			ph, err := one[PhotoHit](ctx, tx, `SELECT id AS photo_id, clip_id, thumb_key, caption, tags FROM fos_studio_photos WHERE clip_id = $1`, clipID)
			if err == nil {
				ph.ThumbURL = s.sign(ph.ThumbKey)
				ph.ThumbKey = nil
				out.Photo = &ph
			}
		}
		return err
	})
	if err == nil && s.d.DB != nil && !s.WakeSync {
		go s.TagClip(platform.JobScope(context.WithoutCancel(ctx), ws, "fos-studio-tag"), clipID)
	}
	return out, err
}

func orientation(w, h *int) *string {
	if w == nil || h == nil || *w == 0 || *h == 0 {
		return nil
	}
	switch {
	case *w > *h:
		return ptr("landscape")
	case *h > *w:
		return ptr("portrait")
	}
	return ptr("square")
}

func transcriptIn(ts []struct {
	TInMS  int    `json:"t_in_ms"`
	TOutMS int    `json:"t_out_ms"`
	Text   string `json:"text"`
}, from, to int) string {
	var parts []string
	for _, t := range ts {
		if t.TOutMS > from && t.TInMS < to {
			parts = append(parts, t.Text)
		}
	}
	return clip(strings.Join(parts, " "), 2000)
}

// oeText is one clip's OE document: a line per shot (§6.7).
func oeText(shots []Shot) string {
	var b strings.Builder
	for _, sh := range shots {
		tags := []string{}
		for _, v := range [][]string{sh.Activity, sh.ShotType} {
			tags = append(tags, v...)
		}
		for _, v := range []*string{sh.TimeOfDay, sh.Setting, sh.Energy} {
			if v != nil {
				tags = append(tags, *v)
			}
		}
		fmt.Fprintf(&b, "[shot %s %s-%s] %s. %s. %s\n", sh.ID, msTenths(sh.TInMS), msTenths(sh.TOutMS), deref(sh.Caption), strings.Join(tags, ", "), deref(sh.Transcript))
	}
	return b.String()
}

func msTenths(ms int) string { return fmt.Sprintf("%d:%04.1f", ms/60000, float64(ms%60000)/1000) }

// IngestOE sends a tagged clip to OptimalEngine once per content sha
// (fos-studio-oe-ingest). OE down leaves the row pending for the sweep.
func (s *Service) IngestOE(ctx context.Context, clipID uuid.UUID) (bool, error) {
	ws, _ := ScopeWS(ctx)
	var shots []Shot
	var c Clip
	var title, node, sha string
	var prev string
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if c, err = s.getClip(ctx, tx, clipID); err != nil {
			return err
		}
		if shots, err = shotsForClip(ctx, tx, clipID); err != nil {
			return err
		}
		shoot := "unsorted"
		if c.ShootID != nil {
			if sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, *c.ShootID); err == nil {
				shoot = sh.Title
			}
		}
		title, node = shoot+" / "+c.Filename, "studio/footage/"+slugify(shoot)
		sum := sha256.Sum256([]byte(title + "\n" + oeText(shots)))
		sha = hex.EncodeToString(sum[:])
		prev, _ = scalar[string](ctx, tx, `SELECT content_sha FROM fos_studio_oe_docs WHERE clip_id = $1 AND state = 'ingested'`, clipID)
		if prev == sha {
			return nil
		}
		_, err = tx.Exec(ctx, `INSERT INTO fos_studio_oe_docs (workspace_id, clip_id, content_sha, state) VALUES ($1, $2, $3, 'pending')
			ON CONFLICT (workspace_id, clip_id) DO UPDATE SET content_sha = EXCLUDED.content_sha, state = 'pending', error = NULL`, ws, clipID, sha)
		return err
	}); err != nil {
		return false, err
	}
	if prev == sha {
		return false, nil
	}
	l := links.From(s.d)
	if l == nil {
		return false, platform.NotConfigured("OptimalEngine", "/connections#optimal_engine")
	}
	api, oeWS, err := l.OE(ctx)
	if err != nil {
		return false, err
	}
	occurred := ""
	if c.CapturedAt != nil {
		occurred = c.CapturedAt.UTC().Format(time.RFC3339)
	}
	res, ierr := api.Ingest(ctx, oeWS, oe.IngestInput{Title: title, Node: node, Genre: "transcript", SourceID: "studio:clip:" + clipID.String(),
		OccurredAt: occurred, Text: oeText(shots)})
	return true, s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if ierr != nil {
			_, err := tx.Exec(ctx, `UPDATE fos_studio_oe_docs SET state = 'pending', error = left($2, 500) WHERE clip_id = $1`, clipID, ierr.Error())
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE fos_studio_oe_docs SET state = 'ingested', oe_signal_id = $2, ingested_at = $3, error = NULL WHERE clip_id = $1`, clipID, res.SignalID, s.now())
		return err
	})
}

// ---- footage status ----

// FootageStatusNow is GET /footage/status.
func (s *Service) FootageStatusNow(ctx context.Context) (FootageStatus, error) {
	var out FootageStatus
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		type counts struct {
			Clips, Photos, Indexed, Shots, Tagged, Transcribed, Waiting int
			Bytes                                                       int64
		}
		var c counts
		if err := tx.QueryRow(ctx, `SELECT
			(SELECT count(*) FROM fos_studio_clips WHERE media = 'video'),
			(SELECT count(*) FROM fos_studio_clips WHERE media = 'photo'),
			(SELECT count(*) FROM fos_studio_clips WHERE index_state IN ('indexed', 'tagged')),
			(SELECT count(*) FROM fos_studio_shots),
			(SELECT count(*) FROM fos_studio_shots WHERE tagged_at IS NOT NULL),
			(SELECT count(DISTINCT clip_id) FROM fos_studio_transcripts),
			(SELECT count(*) FROM fos_studio_jobs WHERE kind = 'footage_index' AND status = 'queued'),
			(SELECT coalesce(sum(size_bytes), 0) FROM fos_studio_clips)`).Scan(&c.Clips, &c.Photos, &c.Indexed, &c.Shots, &c.Tagged, &c.Transcribed, &c.Waiting, &c.Bytes); err != nil {
			return err
		}
		out = FootageStatus{Clips: c.Clips, Photos: c.Photos, Shots: c.Shots, Tagged: c.Tagged, Transcribed: c.Transcribed, JobsWaiting: c.Waiting, Bytes: c.Bytes}
		if total := c.Clips + c.Photos; total > 0 {
			out.IndexedPct = ptr(float64(c.Indexed*1000/total) / 10)
		}
		var err error
		if out.BySource, out.IndexOn, err = s.Levels(ctx, tx); err != nil {
			return err
		}
		out.Errors, err = all[FootageError](ctx, tx, `SELECT id AS clip_id, filename, index_error AS error, updated_at AS at FROM fos_studio_clips
			WHERE index_state = 'failed' AND index_error IS NOT NULL ORDER BY updated_at DESC LIMIT 20`)
		return err
	})
	return out, err
}

// ---- handlers ----

func (s *Service) hSources(c *gin.Context) {
	var v []Source
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = listSources(ctx, tx)
		return err
	})
	ps := []*Source{}
	for i := range v {
		ps = append(ps, &v[i])
	}
	s.fillLevels(ctxOf(c), ps)
	out(c, 200, List[Source]{Items: v}, err)
}

func (s *Service) hSourceCreate(c *gin.Context) {
	in, ok := body[SourceCreate](c)
	if !ok {
		return
	}
	v, err := s.CreateSource(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hScan(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ScanSource(ctxOf(c), id)
	out(c, 202, v, err)
}

func (s *Service) hSourceDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	var src Source
	if err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		src, err = getSource(ctx, tx, id)
		return err
	}); err != nil {
		platform.Fail(c, err)
		return
	}
	loss := fmt.Sprintf("Removes %d clips and their index from Studio. Drive files are not touched.", src.Files+src.Photos)
	ap, err := s.d.Approvals.Request(ctxOf(c), platform.ApprovalRequest{Kind: kindSourceDelete, SubjectKind: "source", SubjectID: id.String(),
		Summary: "Remove the source " + src.Name, Statement: loss, Payload: map[string]any{"source_id": id}, Href: "/studio/footage?tab=sources"})
	out(c, 202, Approval202{ApprovalID: ap.ID}, err)
}

func (s *Service) hFootageStatus(c *gin.Context) {
	v, err := s.FootageStatusNow(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hClipPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ClipPatch](c)
	if !ok {
		return
	}
	var v Clip
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_clips SET ignored = coalesce($2, ignored) WHERE id = $1`, id, in.Ignored); err != nil {
			return err
		}
		var err error
		v, err = s.getClip(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hDump(c *gin.Context) {
	src, ok := quuid(c, "source_id")
	if !ok {
		return
	}
	v := DumpView{Files: []Clip{}, Plans: []DumpPlan{}}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v.Files, err = all[Clip](ctx, tx, clipSelect+` WHERE dump_state IN ('waiting', 'planned') AND ($1::uuid IS NULL OR source_id = $1) ORDER BY filename LIMIT 2000`, src)
		if err != nil {
			return err
		}
		for i := range v.Files {
			s.signClip(ctx, &v.Files[i])
			if v.Files[i].StableAt != nil {
				v.Stable++
			}
		}
		v.Waiting = len(v.Files)
		v.Plans, err = all[DumpPlan](ctx, tx, `SELECT id, source_id, status, body, applied_at, undo_until, error, reason, created_by, created_at
			FROM fos_studio_dump_plans WHERE ($1::uuid IS NULL OR source_id = $1) ORDER BY created_at DESC LIMIT 20`, src)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hPlanCreate(c *gin.Context) {
	in, ok := body[PlanCreate](c)
	if !ok {
		return
	}
	v, err := s.BuildPlan(ctxOf(c), in.SourceID)
	out(c, 201, v, err)
}

func (s *Service) hPlanEdit(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PlanEdit](c)
	if !ok {
		return
	}
	v, err := s.EditPlan(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hPlanApply(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ApplyPlan(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hPlanUndo(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.UndoPlan(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hPlanDiscard(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.DiscardPlan(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hShoots(c *gin.Context) {
	a := act(c)
	var v []Shoot
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = all[Shoot](ctx, tx, shootSelect+` WHERE ($1 <> 'raw' OR NOT EXISTS (SELECT 1 FROM fos_studio_edit_shoots es WHERE es.shoot_id = s.id))
			AND ($2 = '' OR s.title ILIKE '%' || $2 || '%') AND ($3 = '' OR s.assignee_user_id = $3) AND NOT s.ignored
			ORDER BY s.shot_on DESC NULLS LAST, s.created_at DESC LIMIT $4`, c.Query("state"), c.Query("q"), memberFilter(a), qint(c, "limit", 50, 200))
		return err
	})
	for i := range v {
		v[i].PosterURL = s.sign(v[i].PosterKey)
		v[i].PosterKey = nil
	}
	out(c, 200, List[Shoot]{Items: v}, err)
}

func memberFilter(a actor) string {
	if a.member() {
		return a.UserID
	}
	return ""
}

func (s *Service) hShoot(c *gin.Context) {
	id, _ := pid(c, "id")
	a := act(c)
	var v Shoot
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if v, err = s.shootFull(ctx, tx, id); err != nil {
			return err
		}
		if !mayTouchShoot(a, v) {
			return platform.NotFound()
		}
		return nil
	})
	out(c, 200, v, err)
}

func (s *Service) hShootPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ShootPatch](c)
	if !ok {
		return
	}
	if in.Brief != nil && len([]rune(*in.Brief)) > 4000 {
		platform.Fail(c, platform.BadRequest("brief_too_long", "A brief is at most 4,000 characters."))
		return
	}
	var v Shoot
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if err := patchShootRow(ctx, tx, id, in); err != nil {
			return err
		}
		var err error
		v, err = s.shootFull(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hShootPass(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PassBody](c)
	if !ok {
		return
	}
	sc := platform.MustScope(c)
	var v Shoot
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if in.UserID != nil && *in.UserID != "" && userRole(ctx, tx, sc.WorkspaceID, *in.UserID) == "" {
			return platform.BadRequest("unknown_member", "That person isn't in this workspace.")
		}
		if in.UserID != nil && *in.UserID == "" {
			in.UserID = nil
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_shoots SET assignee_user_id = $2 WHERE id = $1`, id, in.UserID); err != nil {
			return err
		}
		action := "passed"
		if in.UserID == nil {
			action = "released"
		}
		if err := insertHandoff(ctx, tx, sc.WorkspaceID, nil, &id, action, sc.UserID, nil, nil); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "handoff."+action, "shoot", id.String(), "A shoot was "+action+".", map[string]any{"shoot_id": id, "user_id": in.UserID}); err != nil {
			return err
		}
		var err error
		v, err = s.shootFull(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hShootClips(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[AssignClips](c)
	if !ok {
		return
	}
	v, err := s.AssignFootage(ctxOf(c), id, in.ClipIDs)
	out(c, 200, v, err)
}

func (s *Service) wIndex(c *gin.Context) {
	id, _ := pid(c, "clip_id")
	in, ok := body[IndexInput](c)
	if !ok {
		return
	}
	v, err := s.LandIndex(ctxOf(c), id, in)
	out(c, http.StatusOK, v, err)
}
