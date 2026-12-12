package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func jsonUnmarshal(b []byte, v any) error {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	return json.Unmarshal(b, v)
}

// ScopeWS is the workspace in ctx.
func ScopeWS(ctx context.Context) (uuid.UUID, bool) {
	sc, ok := platform.ScopeFrom(ctx)
	return sc.WorkspaceID, ok
}

// claimPayload builds the §5.4 ClaimPayload: only the job's own notes,
// shots with timecodes, the style, pinned skills, the compiled brief, the
// idea, footage inputs with fresh signed URLs, the grade handoff, and the
// unbanned assets.
func (s *Service) claimPayload(ctx context.Context, tx pgx.Tx, j Job, runID uuid.UUID) (ClaimPayload, error) {
	cj := ClaimJob{ID: j.ID, Ref: j.Ref, Kind: j.Kind, EditID: j.EditID, EditName: j.EditName, Graded: j.Payload.Graded,
		SkipGrade: j.Payload.SkipGrade, Ask: j.Ask, Shots: j.Payload.Shots, Skills: j.Skills, ParentID: j.ParentJobID, RunID: runID,
		Notes: []ClaimNote{}, Inputs: []ClaimInput{}, Assets: []ClaimAsset{}, Sources: []ClaimSource{}}
	if trainingKind(j.Kind) && j.StyleID != nil {
		cj.StyleVersion = j.StyleVersion
		srcs, err := s.claimSources(ctx, tx, *j.StyleID)
		if err != nil {
			return ClaimPayload{}, err
		}
		cj.Sources = srcs
	}
	if cj.Shots == nil {
		cj.Shots = []ShotPin{}
	}
	if cj.Skills == nil {
		cj.Skills = []SkillPin{}
	}
	if j.Payload.Format != "" {
		cj.Format = &j.Payload.Format
	}
	if j.EditID != nil {
		v, err := scalar[*int](ctx, tx, `SELECT max(number) FROM fos_studio_versions WHERE edit_id = $1`, *j.EditID)
		if err != nil {
			return ClaimPayload{}, err
		}
		cj.LatestVersion = v
	}
	if j.Payload.OwnerUserID != "" {
		cj.Owner = ptr(j.Payload.OwnerUserID)
	}
	if len(j.Payload.NoteIDs) > 0 {
		notes, err := all[Note](ctx, tx, noteSelect+` WHERE id = ANY($1) ORDER BY at_ms NULLS FIRST, created_at`, j.Payload.NoteIDs)
		if err != nil {
			return ClaimPayload{}, err
		}
		for _, n := range notes {
			cj.Notes = append(cj.Notes, ClaimNote{ID: n.ID, AtMS: n.AtMS, Body: n.Body})
		}
	}
	if j.StyleID != nil {
		if st, err := getStyle(ctx, tx, *j.StyleID); err == nil {
			cj.Style = &ClaimStyle{ID: st.ID, Name: st.Name, Notes: st.Notes, Graded: st.Graded}
		}
	}
	if j.IdeaID != nil {
		if id, err := getIdea(ctx, tx, *j.IdeaID); err == nil {
			cj.Idea = &ClaimIdea{Title: id.Title, Hook: id.Hook, Body: id.Body, CTA: id.CTA}
		}
	}
	inputs, err := s.jobInputs(ctx, tx, j)
	if err != nil {
		return ClaimPayload{}, err
	}
	cj.Inputs = inputs
	if j.Kind == "grade" {
		h, err := s.gradeHandoff(ctx, tx, j)
		if err != nil {
			return ClaimPayload{}, err
		}
		cj.Handoff = h
	}
	assets, err := all[Asset](ctx, tx, assetSelect+` WHERE NOT banned ORDER BY kind, name LIMIT 500`)
	if err != nil {
		return ClaimPayload{}, err
	}
	for _, a := range assets {
		cj.Assets = append(cj.Assets, ClaimAsset{ID: a.ID, Kind: a.Kind, Name: a.Name, Tags: a.Tags, URL: s.sign(&a.StorageKey)})
	}
	brief, err := s.compileBrief(ctx, tx, j, cj)
	if err != nil {
		return ClaimPayload{}, err
	}
	cj.Brief = brief
	return ClaimPayload{Job: cj}, nil
}

// jobInputs are the footage clips with fresh signed URLs: the edit's shoots,
// the indexed clip, or a grade's parent footage.
func (s *Service) jobInputs(ctx context.Context, tx pgx.Tx, j Job) ([]ClaimInput, error) {
	var clips []Clip
	var err error
	switch {
	case j.ClipID != nil:
		clips, err = all[Clip](ctx, tx, clipSelect+` WHERE id = $1`, *j.ClipID)
	case len(j.Payload.ShootIDs) > 0:
		clips, err = all[Clip](ctx, tx, clipSelect+` WHERE shoot_id = ANY($1) AND NOT ignored AND media = 'video' ORDER BY shoot_id, position, filename`, j.Payload.ShootIDs)
	case j.EditID != nil:
		clips, err = clipsForEdit(ctx, tx, *j.EditID)
	}
	if err != nil {
		return nil, err
	}
	ws, _ := ScopeWS(ctx)
	out := []ClaimInput{}
	for _, c := range clips {
		out = append(out, ClaimInput{ClipID: c.ID, Filename: c.Filename, SHA256: c.SHA256, SizeBytes: c.SizeBytes, ShootID: c.ShootID,
			CapturedAt: c.CapturedAt, URL: s.sign(clipKey(ws, c))})
	}
	return out, nil
}

// claimSources are a style's sources for its trainer: every one that hasn't
// failed, links as they are, uploads and past edits as signed file links.
func (s *Service) claimSources(ctx context.Context, tx pgx.Tx, style uuid.UUID) ([]ClaimSource, error) {
	type row struct {
		ID        uuid.UUID `json:"id"`
		Kind      string    `json:"kind"`
		URL       *string   `json:"url"`
		State     string    `json:"state"`
		DurationS *float64  `json:"duration_s"`
		Key       *string   `json:"key"`
		Name      *string   `json:"name"`
	}
	rows, err := all[row](ctx, tx, `SELECT ss.id, ss.kind, ss.url, ss.state, ss.duration_s::float8 AS duration_s,
		CASE ss.kind WHEN 'upload' THEN coalesce(ss.storage_key, CASE WHEN u.state = 'complete' THEN u.storage_key END)
			WHEN 'edit' THEN (SELECT v.video_key FROM fos_studio_versions v WHERE v.edit_id = ss.edit_id
				ORDER BY (v.number = e.approved_version) DESC NULLS LAST, v.number DESC LIMIT 1) END AS key,
		CASE ss.kind WHEN 'upload' THEN u.name WHEN 'edit' THEN e.name ELSE ss.url END AS name
		FROM fos_studio_style_sources ss LEFT JOIN fos_studio_uploads u ON u.id = ss.upload_id LEFT JOIN fos_studio_edits e ON e.id = ss.edit_id
		WHERE ss.style_id = $1 AND ss.state <> 'failed' ORDER BY ss.created_at, ss.id`, style)
	if err != nil {
		return nil, err
	}
	out := make([]ClaimSource, 0, len(rows))
	for _, r := range rows {
		c := ClaimSource{ID: r.ID, Kind: r.Kind, Name: deref(r.Name), URL: r.URL, State: r.State, DurationS: r.DurationS}
		if r.Kind != "link" {
			c.FileURL = s.sign(r.Key)
		}
		out = append(out, c)
	}
	return out, nil
}

// gradeHandoff gives the Mac the job.tgz link and an upload for graded.tgz.
func (s *Service) gradeHandoff(ctx context.Context, tx pgx.Tx, j Job) (*ClaimHandoff, error) {
	if j.ParentJobID == nil {
		return nil, nil
	}
	h := &ClaimHandoff{ParentJobID: *j.ParentJobID}
	refs := j.Payload.Handoff
	if refs == nil {
		refs = &HandoffRefs{}
	}
	if refs.JobUploadID != nil {
		if u, err := getUpload(ctx, tx, *refs.JobUploadID); err == nil && u.State == "complete" {
			h.JobURL = s.sign(&u.Key)
			h.JobUploadID = refs.JobUploadID
		}
	}
	if refs.GradedUploadID == nil {
		w, _ := ctx.Value(workerKey{}).(Worker)
		sc, _ := platform.ScopeFrom(ctx)
		id := uuid.New()
		key := handoffKey(sc.WorkspaceID, *j.ParentJobID, "graded.tgz")
		// The Mac doesn't know graded.tgz's size yet: an open-ended upload
		// (parts of chunk_bytes, a shorter last one) settles it on complete.
		maxParts := int(uploadLimit["worker_output"] / ChunkBytes)
		if err := insertOpenUpload(ctx, tx, sc.WorkspaceID, id, "worker_output", "graded.tgz", "application/gzip", maxParts, key, "worker", w.ID.String(), s.now().Add(GradeTimeout)); err != nil {
			return nil, err
		}
		refs.GradedUploadID = &id
		p := j.Payload
		p.Handoff = refs
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET payload = $2 WHERE id = $1`, j.ID, jsonOf(p)); err != nil {
			return nil, err
		}
	}
	h.GradedPutUploadID = refs.GradedUploadID
	return h, nil
}

// Inputs is GET /fos-worker/studio/jobs/:id/inputs: fresh URLs, and for a
// parent whose grade is done, the graded.tgz link.
func (s *Service) Inputs(ctx context.Context, w Worker, id uuid.UUID) (InputsReply, error) {
	var out InputsReply
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		j, err := getJob(ctx, tx, id)
		if err != nil {
			return err
		}
		if j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
			return platform.Conflict("job_not_yours", jobLabel(j)+" isn't running on this worker.")
		}
		if out.Inputs, err = s.jobInputs(ctx, tx, j); err != nil {
			return err
		}
		if j.Kind == "grade" {
			out.Handoff, err = s.gradeHandoff(ctx, tx, j)
			return err
		}
		g, ok, err := maybe[Job](ctx, tx, jobSelect+` WHERE j.parent_job_id = $1 AND j.kind = 'grade' ORDER BY j.created_at DESC`, id)
		if err != nil || !ok {
			return err
		}
		h := &ClaimHandoff{ParentJobID: id}
		if g.Status == "done" && g.Payload.Handoff != nil && g.Payload.Handoff.GradedUploadID != nil {
			if u, err := getUpload(ctx, tx, *g.Payload.Handoff.GradedUploadID); err == nil && u.State == "complete" {
				h.GradedURL = s.sign(&u.Key)
			}
		}
		out.Handoff = h
		return nil
	})
	return out, err
}

func msClock(ms int) string {
	s := ms / 1000
	if s >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", s/3600, (s/60)%60, s%60)
	}
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

// compileBrief is §6.8's brief: every active universal rule plus the
// style's, the edit's and those scoped to a pinned skill; hard rules under
// Must, soft under Prefer; Owner, Format, Style, Graded, Footage, the idea
// block and the editing notes. At most 12,000 characters; notes are cut first.
func (s *Service) compileBrief(ctx context.Context, tx pgx.Tx, j Job, cj ClaimJob) (string, error) {
	slugs := []string{}
	for _, p := range j.Skills {
		slugs = append(slugs, p.Slug)
	}
	rules, err := all[Rule](ctx, tx, ruleSelect+` WHERE status = 'active' AND (scope = 'universal'
		OR (scope = 'style' AND style_id = $1) OR (scope = 'edit' AND edit_id = $2) OR (scope = 'skill' AND skill_slug = ANY($3)))
		ORDER BY hard DESC, scope, created_at`, j.StyleID, j.EditID, slugs)
	if err != nil {
		return "", err
	}
	var head strings.Builder
	fmt.Fprintf(&head, "Kind: %s\n", j.Kind)
	if cj.EditName != nil {
		fmt.Fprintf(&head, "Edit: %s\n", *cj.EditName)
	}
	fmt.Fprintf(&head, "Owner: %s\n", firstNonEmpty(deref(cj.Owner), "not set"))
	fmt.Fprintf(&head, "Format: %s\n", firstNonEmpty(deref(cj.Format), "not set"))
	if cj.Style != nil {
		fmt.Fprintf(&head, "Style: %s\n", cj.Style.Name)
		if cj.Style.Notes != "" {
			fmt.Fprintf(&head, "Style notes: %s\n", cj.Style.Notes)
		}
	} else {
		head.WriteString("Style: none (the pipeline's defaults apply)\n")
	}
	graded := "unknown"
	if cj.Graded != nil {
		graded = map[bool]string{true: "yes", false: "no"}[*cj.Graded]
	}
	if cj.SkipGrade {
		graded += " (skip the grade)"
	}
	fmt.Fprintf(&head, "Graded: %s\n", graded)
	titles, _ := all[struct {
		Title string `json:"title"`
	}](ctx, tx, `SELECT title FROM fos_studio_shoots WHERE id = ANY($1)`, j.Payload.ShootIDs)
	if len(titles) > 0 {
		names := []string{}
		for _, t := range titles {
			names = append(names, t.Title)
		}
		fmt.Fprintf(&head, "Footage: %s (%d clips)\n", strings.Join(names, ", "), len(cj.Inputs))
	}
	if cj.Idea != nil {
		fmt.Fprintf(&head, "Idea: %s\nHook: %s\nBody: %s\nCTA: %s\n", cj.Idea.Title, cj.Idea.Hook, cj.Idea.Body, cj.Idea.CTA)
	}
	var must, prefer []string
	for _, r := range rules {
		if r.Hard {
			must = append(must, "- "+r.Body)
		} else {
			prefer = append(prefer, "- "+r.Body)
		}
	}
	if len(must) > 0 {
		head.WriteString("Must:\n" + strings.Join(must, "\n") + "\n")
	}
	if len(prefer) > 0 {
		head.WriteString("Prefer:\n" + strings.Join(prefer, "\n") + "\n")
	}
	if cj.Ask != nil {
		head.WriteString("Ask: " + *cj.Ask + "\n")
	}
	if len(cj.Shots) > 0 {
		head.WriteString("Shots:\n")
		for _, sh := range cj.Shots {
			at := "anywhere"
			if sh.AtMS != nil {
				at = msClock(*sh.AtMS)
			}
			fmt.Fprintf(&head, "- Use shot %s (%s %s-%s) at %s\n", sh.ShotID, sh.ClipID, msClock(sh.TInMS), msClock(sh.TOutMS), at)
		}
	}
	notes := []string{}
	for _, n := range cj.Notes {
		where := "general"
		if n.AtMS != nil {
			where = "at " + msClock(*n.AtMS)
		}
		notes = append(notes, fmt.Sprintf("- [%s] %s: %s", n.ID, where, n.Body))
	}
	return fitBrief(head.String(), notes, BriefCap), nil
}

// fitBrief keeps the head and as many notes as fit under limit (notes are
// cut first), then cuts the text itself.
func fitBrief(head string, notes []string, limit int) string {
	for len(notes) >= 0 {
		body := head
		if len(notes) > 0 {
			body += "Editing notes:\n" + strings.Join(notes, "\n") + "\n"
		}
		if len([]rune(body)) <= limit || len(notes) == 0 {
			r := []rune(body)
			if len(r) > limit {
				r = r[:limit]
			}
			return string(r)
		}
		notes = notes[:len(notes)-1]
	}
	return head
}

func (s *Service) wInputs(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Inputs(ctxOf(c), workerOf(c), id)
	out(c, 200, v, err)
}
