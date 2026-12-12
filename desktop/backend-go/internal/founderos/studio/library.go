package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"unicode"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// sourceHosts is §6.8's training link allow-list.
var sourceHosts = []string{"instagram.com", "tiktok.com", "youtube.com", "youtu.be", "x.com", "twitter.com", "vimeo.com", "drive.google.com"}

func hostAllowed(raw string, hosts []string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	for _, a := range hosts {
		if h == a || strings.HasSuffix(h, "."+a) {
			return true
		}
	}
	return false
}

var slugClean = regexp.MustCompile(`[^a-z0-9]+`)

func slugify(s string) string {
	s = strings.Trim(slugClean.ReplaceAllString(strings.ToLower(s), "-"), "-")
	if len(s) > 40 {
		s = strings.Trim(s[:40], "-")
	}
	if s == "" {
		s = "style"
	}
	return s
}

func (s *Service) uniqueSlug(ctx context.Context, tx pgx.Tx, base string) string {
	slug := slugify(base)
	for i := 2; ; i++ {
		n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_styles WHERE slug = $1`, slug)
		if n == 0 {
			return slug
		}
		slug = fmt.Sprintf("%s-%d", slugify(base), i)
	}
}

func (s *Service) styleFull(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Style, error) {
	st, err := getStyle(ctx, tx, id)
	if err != nil {
		return st, err
	}
	if st.Versions, err = styleVersions(ctx, tx, id); err != nil {
		return st, err
	}
	if st.Sources, err = styleSources(ctx, tx, id); err != nil {
		return st, err
	}
	s.signStyle(&st)
	return st, nil
}

func (s *Service) signStyle(st *Style) {
	st.PosterURL, st.LoopURL, st.PickerURL, st.ThumbURL = s.sign(st.PosterKey), s.sign(st.LoopKey), s.sign(st.PickerKey), s.sign(st.ThumbKey)
	st.PosterKey, st.LoopKey, st.PickerKey, st.ThumbKey = nil, nil, nil, nil
	for i := range st.Versions {
		v := &st.Versions[i]
		v.PosterURL, v.LoopURL, v.PickerURL, v.DemoURL = s.sign(v.PosterKey), s.sign(v.LoopKey), s.sign(v.PickerKey), s.sign(v.DemoKey)
		v.DemoLinked = isDriveKey(v.DemoKey)
		v.PosterKey, v.LoopKey, v.PickerKey, v.DemoKey = nil, nil, nil, nil
		if v.RejectLines == nil {
			v.RejectLines = []string{}
		}
	}
	for i := range st.Sources {
		src := &st.Sources[i]
		src.MediaURL, src.Linked = s.sign(src.StorageKey), isDriveKey(src.StorageKey)
		src.StorageKey = nil
	}
	if st.Skills == nil {
		st.Skills = []SkillPin{}
	}
	if st.Inspiration == nil {
		st.Inspiration = []string{}
	}
}

// signAsset turns an asset's keys into signed URLs.
func (s *Service) signAsset(a *Asset) {
	a.URL, a.PreviewURL = s.sign(&a.StorageKey), s.sign(a.PreviewKey)
	a.Linked = isDriveKey(&a.StorageKey)
	a.StorageKey, a.PreviewKey = "", nil
	if a.UsedIn == nil {
		a.UsedIn = []uuid.UUID{}
	}
}

// isDriveKey reports a <ws>/drive/<fileId>/<name> key: the file is linked to
// Drive, not copied, and plays through the Drive connection (W09-44).
func isDriveKey(k *string) bool {
	if k == nil {
		return false
	}
	p, err := storage.ParseKey(*k)
	return err == nil && p.Module == "drive"
}

// pinSkills pins each named skill at its synced version.
func pinSkills(ctx context.Context, tx pgx.Tx, in []SkillPin) ([]SkillPin, error) {
	if len(in) > 12 {
		return nil, platform.BadRequest("too_many_skills", "A style takes at most 12 skills.")
	}
	m, err := skillManifest(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := []SkillPin{}
	for _, p := range in {
		v, ok := m[p.Slug]
		if !ok {
			return nil, platform.BadRequest("unknown_skill", p.Slug+" isn't a synced skill.")
		}
		out = append(out, SkillPin{Slug: p.Slug, Version: v})
	}
	return out, nil
}

// CreateStyle is POST /styles: a written recipe, ready at once.
func (s *Service) CreateStyle(ctx context.Context, in StyleInput) (Style, error) {
	name := strings.TrimSpace(deref(in.Name))
	if name == "" || len([]rune(name)) > 60 {
		return Style{}, platform.BadRequest("invalid_name", "A style name is 1 to 60 characters.")
	}
	format := deref(in.Format)
	if !formats[format] {
		return Style{}, platform.BadRequest("invalid_format", "format is short-form, long-form or ad-16x9.")
	}
	if len([]rune(deref(in.Notes))) > 4000 || len(in.Inspiration) > 20 {
		return Style{}, platform.BadRequest("too_long", "Notes are at most 4,000 characters and 20 inspiration links.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Style
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		skills, err := pinSkills(ctx, tx, in.Skills)
		if err != nil {
			return err
		}
		id, err := insertStyle(ctx, tx, sc.WorkspaceID, newStyle{Slug: s.uniqueSlug(ctx, tx, name), Name: name, Format: format, Status: "ready",
			Notes: deref(in.Notes), Description: deref(in.Description), Skills: skills, Graded: in.Graded, Inspiration: in.Inspiration, By: ptr(sc.UserID)})
		if err != nil {
			return err
		}
		if err := s.event(ctx, tx, "style.status", "style", id.String(), "Style "+name+" is ready.", map[string]any{"style_id": id, "status": "ready"}); err != nil {
			return err
		}
		out, err = s.styleFull(ctx, tx, id)
		return err
	})
	return out, err
}

// PatchStyle is PATCH /styles/:id.
func (s *Service) PatchStyle(ctx context.Context, id uuid.UUID, in StyleInput) (Style, error) {
	if in.Format != nil && !formats[*in.Format] {
		return Style{}, platform.BadRequest("invalid_format", "format is short-form, long-form or ad-16x9.")
	}
	if in.Position != nil && (*in.Position < 0 || *in.Position > 1000) {
		return Style{}, platform.BadRequest("invalid_position", "position is 0 to 1,000.")
	}
	var out Style
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if in.Skills != nil {
			pins, err := pinSkills(ctx, tx, in.Skills)
			if err != nil {
				return err
			}
			in.Skills = pins
		}
		if err := patchStyleRow(ctx, tx, id, in); err != nil {
			return err
		}
		var err error
		if out, err = s.styleFull(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "style.status", "style", id.String(), out.Name+" was edited.", map[string]any{"style_id": id, "status": out.Status})
	})
	return out, err
}

// sourceDuration is a training source's known length (an edit's latest
// version; links are unknown until fetched).
func sourceDuration(ctx context.Context, tx pgx.Tx, in SourceInput) (*float64, error) {
	if in.Kind != "edit" || in.EditID == nil {
		return nil, nil
	}
	v, err := scalar[*float64](ctx, tx, `SELECT duration_s::float8 FROM fos_studio_versions WHERE edit_id = $1 ORDER BY number DESC LIMIT 1`, *in.EditID)
	if err != nil {
		return nil, platform.BadRequest("unknown_edit", "A source edit doesn't exist or has no version.")
	}
	return v, nil
}

// addSources validates and stores training sources (≤ 40, hosts on the
// allow-list, ≤ 15 min each, ≤ 3 h per style).
func (s *Service) addSources(ctx context.Context, tx pgx.Tx, style uuid.UUID, in []SourceInput) error {
	have, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_style_sources WHERE style_id = $1`, style)
	if err != nil {
		return err
	}
	if have+len(in) > 40 || len(in) == 0 {
		return platform.BadRequest("invalid_sources", "A style takes 1 to 40 sources.")
	}
	total, err := scalar[float64](ctx, tx, `SELECT coalesce(sum(duration_s), 0)::float8 FROM fos_studio_style_sources WHERE style_id = $1`, style)
	if err != nil {
		return err
	}
	ws, _ := ScopeWS(ctx)
	for _, src := range in {
		switch src.Kind {
		case "link":
			if !hostAllowed(src.URL, sourceHosts) {
				return platform.BadRequest("source_host_not_allowed", "Links can come from Instagram, TikTok, YouTube, X, Vimeo or Google Drive.")
			}
		case "edit":
			if src.EditID == nil {
				return platform.BadRequest("invalid_source", "An edit source needs edit_id.")
			}
		case "upload":
			if src.UploadID == nil {
				return platform.BadRequest("invalid_source", "An upload source needs upload_id.")
			}
			if _, err := getUpload(ctx, tx, *src.UploadID); err != nil {
				return platform.BadRequest("invalid_source", "That upload doesn't exist.")
			}
		default:
			return platform.BadRequest("invalid_source", "A source is a link, an edit or an upload.")
		}
		dur, err := sourceDuration(ctx, tx, src)
		if err != nil {
			return err
		}
		if dur != nil {
			if *dur > 900 {
				return platform.Conflict("source_too_long", "A source is at most 15 minutes.")
			}
			total += *dur
		}
		if total > 3*3600 {
			return platform.Conflict("style_over_3h", "A style trains on at most 3 hours of sources.")
		}
		if err := insertStyleSource(ctx, tx, ws, style, src, dur); err != nil {
			return err
		}
	}
	return nil
}

// TrainStyle is POST /styles/train: a training style and its skill_train job.
func (s *Service) TrainStyle(ctx context.Context, in TrainStyle) (TrainResult, error) {
	a := actorFrom(ctx)
	if n := len([]rune(strings.TrimSpace(in.Purpose))); n < 10 || n > 300 {
		return TrainResult{}, platform.BadRequest("invalid_purpose", "Say what the style is for in 10 to 300 characters.")
	}
	switch in.TestFootage {
	case "faceless", "talking", "both", "clips":
	default:
		return TrainResult{}, platform.BadRequest("invalid_test_footage", "test_footage is faceless, talking, both or clips.")
	}
	if len(in.Sources) < 1 || len(in.Sources) > 40 {
		return TrainResult{}, platform.BadRequest("invalid_sources", "A style takes 1 to 40 sources.")
	}
	for _, src := range in.Sources {
		if src.Kind == "link" && !hostAllowed(src.URL, sourceHosts) {
			return TrainResult{}, platform.BadRequest("source_host_not_allowed", "Links can come from Instagram, TikTok, YouTube, X, Vimeo or Google Drive.")
		}
	}
	if in.Format == "" {
		in.Format = "short-form"
	}
	if !formats[in.Format] {
		return TrainResult{}, platform.BadRequest("invalid_format", "format is short-form, long-form or ad-16x9.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var plan spendPlan
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if in.WorkerID == nil {
			return platform.BadRequest("worker_required", "Pick a worker that passed the train check.")
		}
		w, err := s.loadWorker(ctx, tx, *in.WorkerID)
		if err != nil {
			return platform.BadRequest("unknown_worker", "That worker doesn't exist.")
		}
		if len(missing([]string{"train"}, w.Caps)) > 0 {
			return platform.Conflict("worker_cannot_train", w.Name+" hasn't passed the train check.")
		}
		plan, err = s.planSpend(ctx, tx, a, in.WorkerID, "skill_train", in.Format)
		return err
	}); err != nil {
		return TrainResult{}, err
	}
	var resv *platform.Reservation
	if plan.cloud {
		var err error
		if resv, err = s.reserve(ctx, spendScope(a, plan), plan.est, plan.stmt, in.Confirm, plan.key); err != nil {
			return TrainResult{}, err
		}
	}
	var out TrainResult
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		name, setBy := strings.TrimSpace(in.Name), "user"
		if name == "" {
			name, setBy = "New style", "training"
		}
		if len([]rune(name)) > 60 {
			return platform.BadRequest("invalid_name", "A style name is 1 to 60 characters.")
		}
		purpose := strings.TrimSpace(in.Purpose)
		id, err := insertStyle(ctx, tx, sc.WorkspaceID, newStyle{Slug: s.uniqueSlug(ctx, tx, name), Name: name, NameSetBy: setBy, Format: in.Format,
			Status: "training", Purpose: &purpose, TestFootage: &in.TestFootage, TrainWorker: in.WorkerID, By: ptr(sc.UserID)})
		if err != nil {
			return err
		}
		if err := s.addSources(ctx, tx, id, in.Sources); err != nil {
			return err
		}
		// The demo edit the trainer renders into (kind style_demo: hidden from
		// search, the brief, Tracker and Calendar).
		demo, err := insertEdit(ctx, tx, sc.WorkspaceID, newEdit{Kind: "style_demo", Name: name + " demo", Format: in.Format, Owner: a.UserID,
			StyleID: &id, CreatedBy: ptr(sc.UserID)}, s.now())
		if err != nil {
			return err
		}
		var rid *uuid.UUID
		if resv != nil {
			rid = &resv.ID
		}
		jobID, err := insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "skill_train", EditID: &demo, StyleID: &id, StyleVersion: ptr(1), WorkerID: in.WorkerID,
			Ask: &purpose, ReqID: a.UserID, Reservation: rid, Payload: JobPayload{Format: in.Format, TestFootage: &in.TestFootage, OwnerUserID: a.UserID}})
		if err != nil {
			return err
		}
		out = TrainResult{StyleID: id, JobID: jobID}
		if err := s.event(ctx, tx, "style.status", "style", id.String(), "Training style "+name+".", map[string]any{"style_id": id, "status": "training"}); err != nil {
			return err
		}
		return s.event(ctx, tx, "job.queued", "job", jobID.String(), "Queued style training for "+name+".", map[string]any{"job_id": jobID, "kind": "skill_train"})
	})
	if err != nil && resv != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
	}
	return out, err
}

// ReviseStyle is POST /styles/:id/revise: a skill_revise job and a new version.
func (s *Service) ReviseStyle(ctx context.Context, id uuid.UUID, in StyleRevise) (JobCreated, error) {
	a := actorFrom(ctx)
	if strings.TrimSpace(in.Ask) == "" || len([]rune(in.Ask)) > 2000 || len(in.Notes) > 50 {
		return JobCreated{}, platform.BadRequest("invalid_ask", "Say what to change (at most 2,000 characters and 50 notes).")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var st Style
	var plan spendPlan
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if st, err = getStyle(ctx, tx, id); err != nil {
			return err
		}
		if st.Status == "archived" || st.Status == "training" {
			return platform.Conflict("style_not_in_review", st.Name+" is "+st.Status+".")
		}
		plan, err = s.planSpend(ctx, tx, a, st.TrainWorkerID, "skill_revise", st.Format)
		return err
	}); err != nil {
		return JobCreated{}, err
	}
	var resv *platform.Reservation
	if plan.cloud {
		var err error
		if resv, err = s.reserve(ctx, spendScope(a, plan), plan.est, plan.stmt, in.Confirm, plan.key); err != nil {
			return JobCreated{}, err
		}
	}
	var out JobCreated
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		lines := []string{strings.TrimSpace(in.Ask)}
		for _, n := range in.Notes {
			at := "general"
			if n.AtMS != nil {
				at = "at " + msClock(*n.AtMS)
			}
			lines = append(lines, at+": "+n.Body)
		}
		var rid *uuid.UUID
		if resv != nil {
			rid = &resv.ID
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET version = version + 1, status = 'training' WHERE id = $1`, id); err != nil {
			return err
		}
		// The revision renders into the style's demo edit as its next version.
		demo := st.DemoEditID
		if demo == nil {
			d, err := insertEdit(ctx, tx, sc.WorkspaceID, newEdit{Kind: "style_demo", Name: st.Name + " demo", Format: st.Format, Owner: a.UserID,
				StyleID: &id, CreatedBy: ptr(sc.UserID)}, s.now())
			if err != nil {
				return err
			}
			demo = &d
		}
		jid, err := insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "skill_revise", EditID: demo, StyleID: &id, StyleVersion: ptr(st.Version + 1), WorkerID: st.TrainWorkerID,
			Ask: ptr(clip(strings.Join(lines, "\n"), 2000)), Skills: st.Skills, ReqID: a.UserID, Reservation: rid, Payload: JobPayload{Format: st.Format, TestFootage: st.TestFootage}})
		if err != nil {
			return err
		}
		out.JobID = jid
		return s.event(ctx, tx, "style.status", "style", id.String(), st.Name+" went back to training.", map[string]any{"style_id": id, "status": "training"})
	})
	if err != nil && resv != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
	}
	return out, err
}

// styleMove changes a style's status with the §6.8 checks.
func (s *Service) styleMove(ctx context.Context, id uuid.UUID, fn func(ctx context.Context, tx pgx.Tx, st Style) (string, error)) (Style, error) {
	var out Style
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := lockStyle(ctx, tx, id)
		if err != nil {
			return err
		}
		to, err := fn(ctx, tx, st)
		if err != nil {
			return err
		}
		if to != "" && to != st.Status {
			if err := setStyleStatus(ctx, tx, id, to); err != nil {
				return err
			}
			if err := s.event(ctx, tx, "style.status", "style", id.String(), fmt.Sprintf("%s is %s.", st.Name, to), map[string]any{"style_id": id, "status": to, "was": st.Status}); err != nil {
				return err
			}
		}
		out, err = s.styleFull(ctx, tx, id)
		return err
	})
	return out, err
}

// ApproveStyle is POST /styles/:id/approve (review to ready).
func (s *Service) ApproveStyle(ctx context.Context, id uuid.UUID) (Style, error) {
	a := actorFrom(ctx)
	return s.styleMove(ctx, id, func(ctx context.Context, tx pgx.Tx, st Style) (string, error) {
		if st.Status != "review" {
			return "", platform.Conflict("style_not_in_review", st.Name+" isn't waiting for review.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET approved_at = $2, approved_by = $3 WHERE id = $1`, id, s.now(), a.UserID); err != nil {
			return "", err
		}
		// The version that was approved keeps its own time (W09-35).
		_, err := tx.Exec(ctx, `UPDATE fos_studio_style_versions SET approved_at = $2 WHERE style_id = $1 AND number = $3`, id, s.now(), st.Version)
		return "ready", err
	})
}

// RejectVersion stores the lines and makes a style rule from each (source reject).
func (s *Service) RejectVersion(ctx context.Context, id uuid.UUID, n int, lines []string, reject bool) (Style, error) {
	a := actorFrom(ctx)
	if reject && (len(lines) < 1 || len(lines) > 20) {
		return Style{}, platform.BadRequest("invalid_lines", "Give 1 to 20 lines.")
	}
	ws, _ := ScopeWS(ctx)
	return s.styleMove(ctx, id, func(ctx context.Context, tx pgx.Tx, st Style) (string, error) {
		clean := []string{}
		for _, l := range lines {
			if t := strings.TrimSpace(l); t != "" {
				clean = append(clean, clip(t, 300))
			}
		}
		if !reject {
			clean = []string{}
		}
		var at any
		if reject {
			at = s.now()
		}
		tag, err := tx.Exec(ctx, `UPDATE fos_studio_style_versions SET rejected = $3, reject_lines = $4, rejected_at = $5 WHERE style_id = $1 AND number = $2`, id, n, reject, clean, at)
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() == 0 {
			return "", platform.NotFound()
		}
		for _, l := range clean {
			if _, err := insertRule(ctx, tx, ws, newRule{Scope: "style", StyleID: &id, Body: clip(l, 500), Source: "reject", By: a.UserID,
				Origin: &RuleOrigin{StyleID: id, Version: &n}}); err != nil {
				return "", err
			}
		}
		return "", nil
	})
}

// ---- rules ----

var ruleCategories = map[string]bool{"cutting": true, "captions": true, "sfx": true, "music": true, "overlays": true, "motion": true,
	"framing": true, "colour": true, "pacing": true, "screen": true, "other": true}

// SaveRule is POST /rules and studio_save_rule. The chat's "global" is universal.
func (s *Service) SaveRule(ctx context.Context, in RuleInput, source string) (Rule, error) {
	a := actorFrom(ctx)
	scope := deref(in.Scope)
	if scope == "global" {
		scope = "universal"
	}
	body := strings.TrimSpace(deref(in.Body))
	switch {
	case body == "" || len([]rune(body)) > 500:
		return Rule{}, platform.BadRequest("invalid_body", "A rule is 1 to 500 characters.")
	case in.Why != nil && len([]rune(*in.Why)) > 300:
		return Rule{}, platform.BadRequest("invalid_why", "Why is at most 300 characters.")
	case scope == "edit" && in.EditID == nil, scope == "style" && in.StyleID == nil, scope == "skill" && deref(in.SkillSlug) == "":
		return Rule{}, platform.BadRequest("scope_target", "A rule scoped to an edit, style or skill names it.")
	case scope != "edit" && scope != "style" && scope != "skill" && scope != "universal":
		return Rule{}, platform.BadRequest("invalid_scope", "scope is edit, style, skill or universal.")
	case in.Category != nil && !ruleCategories[*in.Category]:
		return Rule{}, platform.BadRequest("invalid_category", "That isn't a rule category.")
	}
	if scope == "universal" && !a.atLeast(platform.RoleAdmin) {
		return Rule{}, platform.Forbidden("role_required", "Only an admin or owner saves a rule for every edit.")
	}
	if err := need(a, "rules.scoped"); err != nil {
		return Rule{}, err
	}
	kind := deref(in.Kind)
	if kind != "" && kind != "prose" && kind != "check" {
		return Rule{}, platform.BadRequest("invalid_kind", "kind is prose or check.")
	}
	if kind == "check" && !hasJSONObject(in.Check) {
		return Rule{}, platform.BadRequest("check_required", "A check rule needs its check.")
	}
	ws, _ := ScopeWS(ctx)
	var out Rule
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if in.EditID != nil {
			if _, err := s.editFor(ctx, tx, a, *in.EditID, false); err != nil {
				return platform.BadRequest("unknown_edit", "That edit doesn't exist.")
			}
		}
		if in.StyleID != nil {
			if _, err := getStyle(ctx, tx, *in.StyleID); err != nil {
				return platform.BadRequest("unknown_style", "That style doesn't exist.")
			}
		}
		id, err := insertRule(ctx, tx, ws, newRule{Scope: scope, StyleID: in.StyleID, EditID: in.EditID, SkillSlug: in.SkillSlug,
			Category: deref(in.Category), Kind: kind, Hard: deref(in.Hard), Why: in.Why, Body: body, Source: source, By: a.UserID, Check: in.Check})
		if err != nil {
			return err
		}
		if err := s.event(ctx, tx, "rule.saved", "rule", id.String(), "Rule saved: "+clip(body, 120), map[string]any{"rule_id": id, "scope": scope}); err != nil {
			return err
		}
		out, err = getRule(ctx, tx, id)
		return err
	})
	return out, err
}

func (s *Service) ruleMove(ctx context.Context, id uuid.UUID, to, action string) (Rule, error) {
	a := actorFrom(ctx)
	ws, _ := ScopeWS(ctx)
	var out Rule
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRule(ctx, tx, id)
		if err != nil {
			return err
		}
		if action == "promoted" && r.Status != "suggested" {
			return platform.Conflict("rule_not_suggested", "Only a suggested rule is promoted.")
		}
		if err := setRuleStatusRow(ctx, tx, id, to); err != nil {
			return err
		}
		if err := ruleEventDiff(ctx, tx, ws, id, action, a.UserID, map[string]any{"status": r.Status}, map[string]any{"status": to}); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "rule.saved", "rule", id.String(), "Rule "+action+".", map[string]any{"rule_id": id, "status": to}); err != nil {
			return err
		}
		out, err = getRule(ctx, tx, id)
		return err
	})
	return out, err
}

func hasJSONObject(raw json.RawMessage) bool {
	var m map[string]any
	return len(raw) > 0 && json.Unmarshal(raw, &m) == nil && len(m) > 0
}

// foldLesson folds case and punctuation (§6.8 suggestion rule).
func foldLesson(s string) string {
	var b strings.Builder
	space := false
	for _, r := range strings.ToLower(s) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
			space = false
		case !space:
			b.WriteByte(' ')
			space = true
		}
	}
	return strings.TrimSpace(b.String())
}

// suggestFromLesson raises a suggested rule when the same lesson is seen on
// two or more distinct edits.
func (s *Service) suggestFromLesson(ctx context.Context, tx pgx.Tx, lesson string, edit, note uuid.UUID) error {
	f := foldLesson(lesson)
	if f == "" {
		return nil
	}
	type hit struct {
		ID     uuid.UUID `json:"id"`
		EditID uuid.UUID `json:"edit_id"`
		Lesson string    `json:"lesson"`
	}
	hits, err := all[hit](ctx, tx, `SELECT id, edit_id, lesson FROM fos_studio_notes WHERE lesson IS NOT NULL`)
	if err != nil {
		return err
	}
	edits := map[uuid.UUID]bool{}
	ids := []uuid.UUID{}
	for _, h := range hits {
		if foldLesson(h.Lesson) == f {
			edits[h.EditID] = true
			ids = append(ids, h.ID)
		}
	}
	if len(edits) < 2 {
		return nil
	}
	rules, err := all[Rule](ctx, tx, ruleSelect+` WHERE source = 'note'`)
	if err != nil {
		return err
	}
	for _, r := range rules {
		if foldLesson(r.Body) == f {
			_, err := tx.Exec(ctx, `UPDATE fos_studio_rules SET seen_count = $2, evidence = $3 WHERE id = $1`, r.ID, len(edits), jsonOf(ids))
			return err
		}
	}
	ws, _ := ScopeWS(ctx)
	id, err := insertRule(ctx, tx, ws, newRule{Scope: "universal", Body: clip(strings.TrimSpace(lesson), 500), Source: "note", Status: "suggested", Evidence: ids})
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE fos_studio_rules SET seen_count = $2 WHERE id = $1`, id, len(edits))
	return err
}

// ---- assets ----

var assetKinds = map[string]bool{"music": true, "sfx": true, "overlay": true, "logo": true, "font": true, "image": true, "broll": true, "other": true}

// CreateAsset is POST /assets from a completed asset upload.
func (s *Service) CreateAsset(ctx context.Context, in AssetInput) (Asset, error) {
	if !assetKinds[in.Kind] {
		return Asset{}, platform.BadRequest("invalid_kind", "That isn't an asset kind.")
	}
	if n := strings.TrimSpace(in.Name); n == "" || len([]rune(n)) > 120 || len(in.Tags) > 20 {
		return Asset{}, platform.BadRequest("invalid_asset", "A name is 1 to 120 characters, at most 20 tags.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Asset
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		u, err := s.completeFor(ctx, tx, in.UploadID)
		if err != nil {
			return err
		}
		if u.Purpose != "asset" {
			return platform.Conflict("upload_incomplete", "That upload isn't a library asset.")
		}
		id, err := insertAsset(ctx, tx, sc.WorkspaceID, in.Kind, strings.TrimSpace(in.Name), in.Tags, u.Key, u.SizeBytes, u.ContentType, sc.UserID)
		if err != nil {
			return err
		}
		if out, err = getAsset(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "asset.created", "asset", id.String(), "Asset "+out.Name+" was added.", map[string]any{"asset_id": id})
	})
	s.signAsset(&out)
	return out, err
}

// BanAsset is POST /assets/:id/ban: this one, or every asset with the tag
// plus a universal rule.
func (s *Service) BanAsset(ctx context.Context, id uuid.UUID, in BanBody) (Asset, error) {
	a := actorFrom(ctx)
	ws, _ := ScopeWS(ctx)
	var out Asset
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		as, err := getAsset(ctx, tx, id)
		if err != nil {
			return err
		}
		reason := nilIfBlank(clip(in.Reason, 300))
		switch in.Scope {
		case "", "one":
			if _, err := banAssets(ctx, tx, `id = $3`, reason, s.now(), id); err != nil {
				return err
			}
			if in.AddRule {
				rid, err := insertRule(ctx, tx, ws, newRule{Scope: "universal", Body: clip("Never use the asset "+as.Name+".", 500), Source: "ban", Hard: true, By: a.UserID})
				if err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_assets SET ban_rule_id = $2 WHERE id = $1`, id, rid); err != nil {
					return err
				}
			}
		case "tag":
			tag := strings.TrimSpace(in.Tag)
			if tag == "" {
				return platform.BadRequest("tag_required", "Name the tag to ban.")
			}
			if _, err := banAssets(ctx, tx, `$3 = ANY(tags)`, reason, s.now(), tag); err != nil {
				return err
			}
			rid, err := insertRule(ctx, tx, ws, newRule{Scope: "universal", Body: clip("Never use assets tagged "+tag+".", 500), Source: "ban", Hard: true, By: a.UserID})
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_assets SET ban_rule_id = $2 WHERE $1 = ANY(tags) AND banned`, tag, rid); err != nil {
				return err
			}
		default:
			return platform.BadRequest("invalid_scope", "scope is one or tag.")
		}
		if err := s.event(ctx, tx, "asset.banned", "asset", id.String(), as.Name+" was banned.", map[string]any{"asset_id": id, "scope": in.Scope}); err != nil {
			return err
		}
		out, err = getAsset(ctx, tx, id)
		return err
	})
	s.signAsset(&out)
	return out, err
}

// ---- skills sync (worker) ----

var skillSlugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,79}$`)
var hex12 = regexp.MustCompile(`^[0-9a-f]{12}$`)

// SyncSkills is POST /fos-worker/studio/skills: replaces the mirror; a new
// version keeps the old body; a missing slug gets removed_at.
func (s *Service) SyncSkills(ctx context.Context, in SkillSync) (SkillSyncResult, error) {
	if len(in.Skills) > 200 {
		return SkillSyncResult{}, platform.BadRequest("too_many_skills", "At most 200 skills a sync.")
	}
	seen := map[string]bool{}
	for _, k := range in.Skills {
		if !skillSlugRe.MatchString(k.Slug) || !hex12.MatchString(k.Version) || len(k.Body) > 262144 || len([]rune(k.Name)) > 120 || len([]rune(k.Description)) > 1000 {
			return SkillSyncResult{}, platform.BadRequest("invalid_skill", "Each skill needs a slug, a 12-hex version and a body under 256 KB: "+k.Slug)
		}
		if seen[k.Slug] {
			return SkillSyncResult{}, platform.BadRequest("invalid_skill", k.Slug+" is listed twice.")
		}
		seen[k.Slug] = true
	}
	ws, _ := ScopeWS(ctx)
	var out SkillSyncResult
	now := s.now()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := skillManifest(ctx, tx)
		if err != nil {
			return err
		}
		for _, k := range in.Skills {
			old, had := cur[k.Slug]
			switch {
			case !had:
				out.Added++
			case old != k.Version:
				out.Changed++
			}
			// The worker's sync owns the mirror: it replaces an imported one (D22).
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_skills (workspace_id, slug, name, description, version, body, synced_at, origin)
				VALUES ($1, $2, $3, $4, $5, $6, $7, 'worker') ON CONFLICT (workspace_id, slug) DO UPDATE SET name = EXCLUDED.name,
				description = EXCLUDED.description, version = EXCLUDED.version, body = EXCLUDED.body, removed_at = NULL, synced_at = EXCLUDED.synced_at, origin = 'worker'`,
				ws, k.Slug, k.Name, k.Description, k.Version, k.Body, now); err != nil {
				return mapPgErr(err)
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_skill_versions (workspace_id, slug, version, body) VALUES ($1, $2, $3, $4)
				ON CONFLICT DO NOTHING`, ws, k.Slug, k.Version, k.Body); err != nil {
				return err
			}
		}
		for slug := range cur {
			if !seen[slug] {
				out.Removed++
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_skills SET removed_at = $2, origin = 'worker' WHERE slug = $1`, slug, now); err != nil {
					return err
				}
			}
		}
		return s.event(ctx, tx, "skills.synced", "skills", "", fmt.Sprintf("Skills synced: %d added, %d changed, %d removed.", out.Added, out.Changed, out.Removed), out)
	})
	return out, err
}

// ---- handlers ----

func (s *Service) hStyles(c *gin.Context) {
	var out []Style
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		q := styleSelect + ` WHERE ($1 = '' OR status = $1) ORDER BY position, name`
		var err error
		out, err = all[Style](ctx, tx, q, c.Query("status"))
		for i := range out {
			s.signStyle(&out[i])
		}
		return err
	})
	if act(c).member() {
		kept := []Style{}
		for _, st := range out {
			if st.Status == "ready" || st.Status == "review" {
				kept = append(kept, st)
			}
		}
		out = kept
	}
	v := List[Style]{Items: out}
	if v.Items == nil {
		v.Items = []Style{}
	}
	out2(c, v, err)
}

func out2(c *gin.Context, v any, err error) { out(c, 200, v, err) }

func (s *Service) hStyle(c *gin.Context) {
	id, _ := pid(c, "id")
	var v Style
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = s.styleFull(ctx, tx, id)
		return err
	})
	out2(c, v, err)
}

func (s *Service) hStyleCreate(c *gin.Context) {
	in, ok := body[StyleInput](c)
	if !ok {
		return
	}
	v, err := s.CreateStyle(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hStylePatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleInput](c)
	if !ok {
		return
	}
	v, err := s.PatchStyle(ctxOf(c), id, in)
	out2(c, v, err)
}

func (s *Service) hStyleTrain(c *gin.Context) {
	in, ok := body[TrainStyle](c)
	if !ok {
		return
	}
	v, err := s.TrainStyle(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hStyleSources(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleSources](c)
	if !ok {
		return
	}
	var v Style
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if err := s.addSources(ctx, tx, id, in.Sources); err != nil {
			return err
		}
		var err error
		v, err = s.styleFull(ctx, tx, id)
		return err
	})
	out2(c, v, err)
}

func (s *Service) hStyleRevise(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleRevise](c)
	if !ok {
		return
	}
	v, err := s.ReviseStyle(ctxOf(c), id, in)
	out(c, 201, v, err)
}

func (s *Service) hStyleApprove(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ApproveStyle(ctxOf(c), id)
	out2(c, v, err)
}

func (s *Service) hStyleReject(c *gin.Context) {
	id, _ := pid(c, "id")
	n, ok := parseIntParam(c, "n")
	if !ok {
		return
	}
	in, ok := body[RejectBody](c)
	if !ok {
		return
	}
	v, err := s.RejectVersion(ctxOf(c), id, n, in.Lines, true)
	out2(c, v, err)
}

func (s *Service) hStyleUnreject(c *gin.Context) {
	id, _ := pid(c, "id")
	n, ok := parseIntParam(c, "n")
	if !ok {
		return
	}
	v, err := s.RejectVersion(ctxOf(c), id, n, nil, false)
	out2(c, v, err)
}

func (s *Service) hStyleArchive(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.styleMove(ctxOf(c), id, func(ctx context.Context, tx pgx.Tx, st Style) (string, error) {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET archived_at = coalesce(archived_at, $2) WHERE id = $1`, id, s.now())
		return "archived", err
	})
	out2(c, v, err)
}

func (s *Service) hStyleRestore(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.styleMove(ctxOf(c), id, func(ctx context.Context, tx pgx.Tx, st Style) (string, error) {
		if st.Status != "archived" {
			return "", platform.Conflict("style_not_archived", st.Name+" isn't archived.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET archived_at = NULL WHERE id = $1`, id); err != nil {
			return "", err
		}
		if st.ApprovedAt != nil {
			return "ready", nil
		}
		return "review", nil
	})
	out2(c, v, err)
}

func (s *Service) hStyleFork(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ForkBody](c)
	if !ok {
		return
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len([]rune(name)) > 60 {
		platform.Fail(c, platform.BadRequest("invalid_name", "A style name is 1 to 60 characters."))
		return
	}
	sc := platform.MustScope(c)
	var v Style
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		st, err := getStyle(ctx, tx, id)
		if err != nil {
			return err
		}
		if st.ApprovedAt == nil {
			return platform.Conflict("style_not_approved", "Only an approved style can be forked.")
		}
		nid, err := insertStyle(ctx, tx, sc.WorkspaceID, newStyle{Slug: s.uniqueSlug(ctx, tx, name), Name: name, Format: st.Format, Status: "training",
			Notes: st.Notes, Description: st.Description, Purpose: st.Purpose, TestFootage: st.TestFootage, Skills: st.Skills, Graded: st.Graded,
			Inspiration: st.Inspiration, TrainWorker: st.TrainWorkerID, By: ptr(sc.UserID)})
		if err != nil {
			return err
		}
		// Lineage (W09-34): a fork joins its parent's family under the next free letter.
		family := deref(st.Family)
		if family == "" {
			family = clip(st.Slug, 48)
			if st.Variant == nil {
				if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET family = $2, variant = 'A' WHERE id = $1 AND family IS NULL`, id, family); err != nil {
					return mapPgErr(err)
				}
			}
		}
		letter, err := scalar[string](ctx, tx, `SELECT coalesce(chr(max(ascii(variant)) + 1), 'B') FROM fos_studio_styles WHERE family = $1 AND variant IS NOT NULL`, family)
		if err != nil {
			return err
		}
		var variant *string
		if letter >= "A" && letter <= "Z" {
			variant = &letter
		}
		from := in.FromVersion
		if from <= 0 {
			from = st.Version
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET family = $2, variant = $3, forked_from = $4 WHERE id = $1`,
			nid, family, variant, jsonOf(StyleFork{StyleID: id, Version: from})); err != nil {
			return mapPgErr(err)
		}
		if err := s.event(ctx, tx, "style.status", "style", nid.String(), "Forked "+st.Name+" into "+name+".", map[string]any{"style_id": nid, "from": id, "from_version": in.FromVersion}); err != nil {
			return err
		}
		v, err = s.styleFull(ctx, tx, nid)
		return err
	})
	out(c, 201, v, err)
}

func (s *Service) hStyleMedia(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleMedia](c)
	if !ok {
		return
	}
	var v Style
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		ver, err := one[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, in.FromEditID, in.Version)
		if err != nil {
			return platform.BadRequest("unknown_version", "That version doesn't exist.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET poster_key = coalesce($2, poster_key) WHERE id = $1`, id, ver.PosterKey); err != nil {
			return err
		}
		v, err = s.styleFull(ctx, tx, id)
		return err
	})
	out2(c, v, err)
}

func (s *Service) hSkills(c *gin.Context) {
	var v []Skill
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = listSkills(ctx, tx)
		return err
	})
	out2(c, List[Skill]{Items: v}, err)
}

func (s *Service) hSkill(c *gin.Context) {
	var v Skill
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = getSkill(ctx, tx, c.Param("slug"))
		return err
	})
	out2(c, v, err)
}

func (s *Service) hRules(c *gin.Context) {
	var v []Rule
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = all[Rule](ctx, tx, ruleSelect+` WHERE ($1 = '' OR scope = $1) AND ($2 = '' OR status = $2) AND ($3 = '' OR category = $3)
			ORDER BY status, scope, created_at DESC`, c.Query("scope"), c.Query("status"), c.Query("category"))
		if err != nil || len(v) == 0 {
			return err
		}
		ids := make([]uuid.UUID, len(v))
		for i := range v {
			ids[i] = v[i].ID
		}
		hist, err := ruleHistory(ctx, tx, ids)
		for i := range v {
			v[i].History = hist[v[i].ID]
			if v[i].History == nil {
				v[i].History = []RuleEvent{}
			}
		}
		return err
	})
	out2(c, List[Rule]{Items: v}, err)
}

func (s *Service) hRuleCreate(c *gin.Context) {
	in, ok := body[RuleInput](c)
	if !ok {
		return
	}
	v, err := s.SaveRule(ctxOf(c), in, "manual")
	out(c, 201, v, err)
}

func (s *Service) hRulePatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[RuleInput](c)
	if !ok {
		return
	}
	a := act(c)
	ws := platform.MustScope(c).WorkspaceID
	var v Rule
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRule(ctx, tx, id)
		if err != nil {
			return err
		}
		if r.Scope == "universal" && !a.atLeast(platform.RoleAdmin) {
			return platform.Forbidden("role_required", "Only an admin edits a rule for every edit.")
		}
		if in.Body != nil && (strings.TrimSpace(*in.Body) == "" || len([]rune(*in.Body)) > 500) {
			return platform.BadRequest("invalid_body", "A rule is 1 to 500 characters.")
		}
		if err := patchRuleRow(ctx, tx, id, in); err != nil {
			return err
		}
		if v, err = getRule(ctx, tx, id); err != nil {
			return err
		}
		before, after := ruleDiff(r, v)
		if err := ruleEventDiff(ctx, tx, ws, id, "edited", a.UserID, before, after); err != nil {
			return err
		}
		return nil
	})
	out2(c, v, err)
}

// ruleDiff is the fields an edit changed, before and after (W09-38).
func ruleDiff(a, b Rule) (map[string]any, map[string]any) {
	before, after := map[string]any{}, map[string]any{}
	add := func(k string, x, y any) {
		if string(jsonOf(x)) != string(jsonOf(y)) {
			before[k], after[k] = x, y
		}
	}
	add("body", a.Body, b.Body)
	add("why", a.Why, b.Why)
	add("category", a.Category, b.Category)
	add("kind", a.Kind, b.Kind)
	add("hard", a.Hard, b.Hard)
	add("check", a.Check, b.Check)
	return before, after
}

func (s *Service) hRulePromote(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ruleMove(ctxOf(c), id, "active", "promoted")
	out2(c, v, err)
}

func (s *Service) hRuleDismiss(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ruleMove(ctxOf(c), id, "dismissed", "dismissed")
	out2(c, v, err)
}

func (s *Service) hRuleRetire(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ruleMove(ctxOf(c), id, "retired", "retired")
	out2(c, v, err)
}

func (s *Service) hAssets(c *gin.Context) {
	var v []Asset
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = all[Asset](ctx, tx, assetSelect+` WHERE ($1 = '' OR kind = $1) AND ($2 = '' OR name ILIKE '%' || $2 || '%' OR $2 = ANY(tags))
			AND ($3::boolean IS NULL OR banned = $3) ORDER BY kind, name`, c.Query("kind"), c.Query("q"), qbool(c, "banned"))
		return err
	})
	for i := range v {
		s.signAsset(&v[i])
	}
	out2(c, List[Asset]{Items: v}, err)
}

func (s *Service) hAssetCreate(c *gin.Context) {
	in, ok := body[AssetInput](c)
	if !ok {
		return
	}
	v, err := s.CreateAsset(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hAssetPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[AssetPatch](c)
	if !ok {
		return
	}
	if in.Kind != nil && !assetKinds[*in.Kind] {
		platform.Fail(c, platform.BadRequest("invalid_kind", "That isn't an asset kind."))
		return
	}
	var v Asset
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if err := patchAssetRow(ctx, tx, id, in); err != nil {
			return err
		}
		var err error
		v, err = getAsset(ctx, tx, id)
		return err
	})
	s.signAsset(&v)
	out2(c, v, err)
}

func (s *Service) hAssetBan(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[BanBody](c)
	if !ok {
		return
	}
	v, err := s.BanAsset(ctxOf(c), id, in)
	out2(c, v, err)
}

func (s *Service) hAssetUnban(c *gin.Context) {
	id, _ := pid(c, "id")
	var v Asset
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_assets SET banned = false, banned_at = NULL, ban_reason = NULL WHERE id = $1`, id); err != nil {
			return err
		}
		var err error
		v, err = getAsset(ctx, tx, id)
		return err
	})
	s.signAsset(&v)
	out2(c, v, err)
}

func (s *Service) wSkills(c *gin.Context) {
	in, ok := body[SkillSync](c)
	if !ok {
		return
	}
	v, err := s.SyncSkills(ctxOf(c), in)
	out2(c, v, err)
}

func (s *Service) wStyleSource(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleSourcePatch](c)
	if !ok {
		return
	}
	switch in.State {
	case "waiting", "uploading", "fetching", "fetched", "failed":
	default:
		platform.Fail(c, platform.BadRequest("invalid_state", "state is waiting, uploading, fetching, fetched or failed."))
		return
	}
	var v StyleSource
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if in.DurationS != nil && *in.DurationS > 900 {
			_, _ = tx.Exec(ctx, `UPDATE fos_studio_style_sources SET state = 'failed', error = 'Over 15 minutes' WHERE id = $1`, id)
			return platform.Conflict("source_too_long", "A source is at most 15 minutes.")
		}
		var key *string
		if in.UploadID != nil {
			u, err := s.completeFor(ctx, tx, *in.UploadID)
			if err != nil {
				return err
			}
			key = &u.Key
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_style_sources SET state = $2, duration_s = coalesce($3, duration_s),
			storage_key = coalesce($4, storage_key), error = $5 WHERE id = $1`, id, in.State, in.DurationS, key, in.Error); err != nil {
			return mapPgErr(err)
		}
		var err error
		v, err = one[StyleSource](ctx, tx, styleSourceSelect+` WHERE id = $1`, id)
		return err
	})
	out2(c, v, err)
}

func (s *Service) wStyleDemo(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[StyleDemo](c)
	if !ok {
		return
	}
	ws := platform.MustScope(c).WorkspaceID
	v, err := s.styleMove(ctxOf(c), id, func(ctx context.Context, tx pgx.Tx, st Style) (string, error) {
		if st.Status != "training" {
			return "", platform.Conflict("style_not_training", st.Name+" isn't training.")
		}
		if _, err := getEdit(ctx, tx, in.EditID); err != nil {
			return "", platform.BadRequest("unknown_edit", "The demo edit doesn't exist.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_edits SET kind = 'style_demo' WHERE id = $1`, in.EditID); err != nil {
			return "", err
		}
		n := in.Version
		if n < 1 {
			n = st.Version
		}
		gate := in.GateReport
		if len(gate) == 0 {
			gate = []byte("null")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_style_versions (workspace_id, style_id, number, demo_edit_id, gate_report)
			VALUES ($1, $2, $3, $4, $5) ON CONFLICT (style_id, number) DO UPDATE SET demo_edit_id = EXCLUDED.demo_edit_id, gate_report = EXCLUDED.gate_report`,
			ws, id, n, in.EditID, gate); err != nil {
			return "", mapPgErr(err)
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_styles SET demo_edit_id = $2, gate_report = $3, version = greatest(version, $4) WHERE id = $1`, id, in.EditID, gate, n); err != nil {
			return "", err
		}
		return "review", nil
	})
	out2(c, v, err)
}

func (s *Service) wAssetUsed(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[AssetUsed](c)
	if !ok {
		return
	}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_assets SET used_count = used_count + 1, last_used_at = $2 WHERE id = $1`, id, s.now()); err != nil {
			return err
		}
		// Where it was used (W09-37): the job's edit, once per edit.
		if in.JobID == uuid.Nil {
			return nil
		}
		ws, _ := ScopeWS(ctx)
		_, err := tx.Exec(ctx, `INSERT INTO fos_studio_asset_uses (workspace_id, asset_id, edit_id, used_at)
			SELECT $1, $2, j.edit_id, $4 FROM fos_studio_jobs j WHERE j.id = $3 AND j.edit_id IS NOT NULL
			ON CONFLICT (asset_id, edit_id) DO UPDATE SET used_at = EXCLUDED.used_at`, ws, id, in.JobID, s.now())
		return err
	})
	out(c, 204, nil, err)
}
