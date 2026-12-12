package studio

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// peopleNotConfigured is the §3.3 people card (no face code, SPEC Q7).
func peopleNotConfigured() toolOut {
	o := refused("not_configured", "People aren't indexed. Faces are off in this build.")
	o.Card = card("not_configured", "capability", "people", "message", "People aren't indexed. Faces are off in this build.", "setup", nil)
	return o
}

func (s *Service) toolSearchFootage(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsFootage](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	if a.Person != "" {
		return peopleNotConfigured(), nil
	}
	facets := a.Tod != "" || a.Setting != "" || a.Energy != "" || a.Activity != "" || a.ShotType != "" || a.People != nil || a.Orientation != ""
	var src *uuid.UUID
	level := "files"
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		levels, _, err := s.Levels(ctx, tx)
		for _, l := range levels {
			if a.Source != "" && (l.SourceID.String() == a.Source || strings.EqualFold(l.Name, a.Source)) {
				id := l.SourceID
				src, level = &id, l.Level
			} else if a.Source == "" && l.Level == "index" {
				level = "index"
			}
		}
		return err
	}); err != nil {
		return toolOut{}, err
	}
	if level != "index" && (facets || a.Q != "" || a.Place != "") {
		if a.Trip == "" {
			o := refused("not_configured", "That needs the footage index, and this footage is listed by shoot, date and file name only.")
			o.Card = card("not_configured", "capability", "footage_index", "message", "Footage index is not set up for this source.", "setup", "/studio/footage?tab=ingest")
			return o, nil
		}
	}
	lim := a.Limit
	if lim <= 0 || lim > 24 {
		lim = 24
	}
	if level != "index" {
		return s.inTx(ctx, func(ctx context.Context, tx pgx.Tx) (toolOut, error) {
			clips, err := all[Clip](ctx, tx, clipSelect+` WHERE NOT ignored AND ($1 = '' OR shoot_id IN (SELECT id FROM fos_studio_shoots WHERE title ILIKE '%' || $1 || '%'))
				AND ($2::uuid IS NULL OR source_id = $2) AND ($3 = '' OR coalesce(captured_at, first_seen_at) >= $3::date) AND ($4 = '' OR coalesce(captured_at, first_seen_at) < $4::date + 1)
				ORDER BY captured_at DESC NULLS LAST, filename LIMIT $5`, a.Trip, src, a.From, a.To, lim)
			if err != nil {
				return toolOut{}, err
			}
			for i := range clips {
				s.signClip(ctx, &clips[i])
			}
			return toolOut{Summary: fmt.Sprintf("%d clips (listed by shoot and date; this source isn't indexed).", len(clips)), Card: card("files", "level", "files", "versions", []Version{}, "clips", clips)}, nil
		})
	}
	res, err := s.SearchFootage(ctx, FootageQuery{Q: strings.TrimSpace(a.Q + " " + a.Place), Trip: a.Trip, TimeOfDay: a.Tod, Setting: a.Setting, Energy: a.Energy,
		Activity: a.Activity, ShotType: a.ShotType, Orientation: a.Orientation, SourceID: src, People: a.People, From: a.From, To: a.To, Limit: lim, Semantic: a.Q != ""})
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: fmt.Sprintf("%d shots (%s search).", len(res.Items), res.Mode), Card: card("shots", "items", res.Items, "mode", res.Mode, "suggested", res.Suggested)}, nil
}

// dockedVersion is the version the thread's player has docked.
func dockedVersion(ctx context.Context, tx pgx.Tx, thread *uuid.UUID, edit uuid.UUID) *int {
	if thread == nil {
		return nil
	}
	st, ok, _ := getStudioThread(ctx, tx, *thread)
	if !ok {
		return nil
	}
	var p struct {
		EditID  uuid.UUID `json:"edit_id"`
		Version int       `json:"version"`
	}
	if jsonUnmarshal(st.Player, &p) == nil && p.EditID == edit && p.Version > 0 {
		return &p.Version
	}
	return nil
}

func (s *Service) toolAddNote(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsAddNote](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	var e Edit
	var v *int
	var ref *toolOut
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		e, v, ref, err = s.resolveEdit(ctx, tx, c, a.Edit, true, "studio_add_note")
		if err == nil && ref == nil && a.Version == nil && v == nil {
			v = dockedVersion(ctx, tx, c.ThreadID, e.ID)
		}
		return err
	}); err != nil || ref != nil {
		return deref(ref), err
	}
	if a.Version != nil {
		v = a.Version
	}
	kind := "agent"
	if c.Via == "note_mode" || c.Via == "watch" || c.Via == "card" || c.Via == "command" {
		kind = "user"
	}
	n, err := s.AddNote(ctx, e.ID, NoteInput{Version: v, AtMS: a.AtMS, Body: a.Body}, kind)
	if err != nil {
		return toolOut{}, err
	}
	at := "general"
	if n.AtMS != nil {
		at = "at " + msClock(*n.AtMS)
	}
	return toolOut{Summary: fmt.Sprintf("Note saved on %s v%d %s.", e.Name, n.Version, at), Result: n,
		Card:    card("notes", "ref", Ref{Kind: "edit", ID: e.ID.String(), Version: &n.Version}, "notes", []Note{n}),
		Targets: []Ref{{Kind: "edit", ID: e.ID.String(), Version: &n.Version, AtMS: n.AtMS}, {Kind: "note", ID: n.ID.String()}},
		Undo:    &undoSpec{Tool: "studio_add_note", Args: map[string]any{"note_id": n.ID}}}, nil
}

func (s *Service) toolNoteMove(ctx context.Context, c toolCall, resolve bool) (toolOut, error) {
	a, err := decode[argsID](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	id := uuidOr(a.ID)
	if id == nil {
		return refused("not_found", "That note doesn't exist."), nil
	}
	var before Note
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		before, err = getNote(ctx, tx, *id)
		return err
	}); err != nil {
		return refused("not_found", "That note no longer exists."), nil
	}
	var n Note
	if resolve {
		n, err = s.ResolveNote(ctx, *id)
	} else {
		n, err = s.ReopenNote(ctx, *id)
	}
	if err != nil {
		return toolOut{}, err
	}
	verb := map[bool]string{true: "resolved", false: "reopened"}[resolve]
	tool := map[bool]string{true: "studio_resolve_note", false: "studio_reopen_note"}[resolve]
	return toolOut{Summary: "Note " + verb + ".", Result: n, Card: card("notes", "ref", Ref{Kind: "edit", ID: n.EditID.String()}, "notes", []Note{n}),
		Targets: []Ref{{Kind: "note", ID: id.String()}, {Kind: "edit", ID: n.EditID.String()}},
		Undo:    &undoSpec{Tool: tool, Args: map[string]any{"note_id": id, "status": before.Status, "job_id": before.JobID}}}, nil
}

func (s *Service) toolMarkPosted(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsMarkPosted](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	var e Edit
	var ref *toolOut
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		e, _, ref, err = s.resolveEdit(ctx, tx, c, a.Edit, true, "studio_mark_posted")
		return err
	}); err != nil || ref != nil {
		return deref(ref), err
	}
	p, err := s.MarkPosted(ctx, e.ID, MarkPosted{Platform: a.Platform, URL: a.URL, Account: a.Account, PostType: a.PostType, PostedOn: a.PostedOn})
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: fmt.Sprintf("%s marked posted on %s.", e.Name, p.Platform), Result: p,
		Targets: []Ref{{Kind: "edit", ID: e.ID.String()}, {Kind: "post", ID: p.ID.String()}},
		Undo:    &undoSpec{Tool: "studio_mark_posted", Args: map[string]any{"post_id": p.ID}}}, nil
}

// ---- T2 ----

// targetsOf resolves a single edit or a batch (at most 12).
func (s *Service) targetsOf(ctx context.Context, c toolCall, single string, batch []string, tool string) ([]Edit, *int, *toolOut, error) {
	if len(batch) > 12 {
		o := refused("too_many_targets", "At most 12 videos at once.")
		return nil, nil, &o, nil
	}
	var out []Edit
	var ver *int
	var ref *toolOut
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if len(batch) > 0 {
			for _, t := range batch {
				e, _, r, err := s.resolveEdit(ctx, tx, toolCall{RunID: c.RunID, ThreadID: c.ThreadID}, t, true, "")
				if err != nil || r != nil {
					ref = r
					return err
				}
				out = append(out, e)
			}
			return nil
		}
		e, v, r, err := s.resolveEdit(ctx, tx, c, single, true, tool)
		if err != nil || r != nil {
			ref = r
			return err
		}
		out, ver = []Edit{e}, v
		return nil
	})
	return out, ver, ref, err
}

func editRefs(es []Edit, v *int) []Ref {
	out := []Ref{}
	for _, e := range es {
		ver := v
		if ver == nil {
			ver = e.LatestVersion
		}
		out = append(out, Ref{Kind: "edit", ID: e.ID.String(), Version: ver})
	}
	return out
}

func names(es []Edit) string {
	n := []string{}
	for _, e := range es {
		n = append(n, e.Name)
	}
	return strings.Join(n, ", ")
}

func (s *Service) workerName(ctx context.Context, id *uuid.UUID) string {
	if id == nil {
		return "any free worker"
	}
	var n string
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		w, err := s.loadWorker(ctx, tx, *id)
		n = w.Name
		return err
	})
	return firstNonEmpty(n, "that worker")
}

func (s *Service) proposeRevise(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	a, err := decode[argsRevise](c.Args)
	if err != nil {
		return "", nil, nil, err
	}
	es, v, ref, err := s.targetsOf(ctx, c, a.Edit, a.Targets, "studio_request_revision")
	if err != nil {
		return "", nil, nil, err
	}
	if ref != nil {
		return "", nil, nil, dataError(*ref)
	}
	if strings.TrimSpace(a.Ask) == "" && len(a.NoteIDs) == 0 && len(a.Shots) == 0 {
		open := 0
		for _, e := range es {
			open += e.OpenNotes
		}
		if open == 0 {
			return "", nil, nil, dataError(refused("nothing_to_revise", "There are no open notes or ask to send"))
		}
	}
	vs := ""
	if len(es) == 1 {
		vs = fmt.Sprintf(" v%d", deref(firstNonNil(v, es[0].LatestVersion)))
	}
	effects := []string{"Starts a render on " + s.workerName(ctx, uuidOr(a.Worker)), "The edit goes back to In progress"}
	for _, sh := range a.Shots {
		effects = append(effects, "Brings in "+s.shotLine(ctx, sh.ShotID, sh.AtMS))
	}
	if a.Style != "" {
		effects = append(effects, "Changes the style (an admin or owner must confirm)")
	}
	return "Request a revision of " + names(es) + vs, effects, editRefs(es, v), nil
}

func firstNonNil(xs ...*int) *int {
	for _, x := range xs {
		if x != nil {
			return x
		}
	}
	return nil
}

func (s *Service) estimateRevise(ctx context.Context, c toolCall) (*float64, string, error) {
	a, err := decode[argsRevise](c.Args)
	if err != nil {
		return nil, "", err
	}
	var plan spendPlan
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		plan, err = s.planSpend(ctx, tx, actorFrom(ctx), uuidOr(a.Worker), "revise", "short-form")
		return err
	})
	return plan.est, plan.stmt, err
}

func (s *Service) toolRevise(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsRevise](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	es, v, ref, err := s.targetsOf(ctx, c, a.Edit, a.Targets, "studio_request_revision")
	if err != nil || ref != nil {
		return deref(ref), err
	}
	v = firstNonNil(a.Version, v)
	notes := []uuid.UUID{}
	for _, n := range a.NoteIDs {
		if id := uuidOr(n); id != nil {
			notes = append(notes, *id)
		}
	}
	shots := []ShotAsk{}
	for _, sh := range a.Shots {
		if id := uuidOr(sh.ShotID); id != nil {
			shots = append(shots, ShotAsk{ShotID: *id, AtMS: sh.AtMS})
		}
	}
	results := []map[string]any{}
	var jobs []Ref
	for _, e := range es {
		if v != nil && len(es) == 1 && latestVersion(e) != *v {
			results = append(results, map[string]any{"edit_id": e.ID, "ok": false, "error": fmt.Sprintf("%s is now at v%d.", e.Name, latestVersion(e))})
			continue
		}
		in := RevisionRequest{Version: v, Ask: a.Ask, NoteIDs: notes, Shots: shots, WorkerID: uuidOr(a.Worker), StyleID: uuidOr(a.Style), Confirm: c.Confirm, preapproved: c.Via == "proposal"}
		r, err := s.RequestRevision(ctx, e.ID, in, c.ThreadID)
		if err != nil {
			if len(es) == 1 {
				return toolOut{}, err
			}
			results = append(results, map[string]any{"edit_id": e.ID, "ok": false, "error": platform.AsError(err).Message})
			continue
		}
		jobs = append(jobs, Ref{Kind: "request", ID: r.JobID.String()})
		results = append(results, map[string]any{"edit_id": e.ID, "ok": true, "job_id": r.JobID, "notes_sent": r.NotesSent})
	}
	return toolOut{Summary: fmt.Sprintf("Revision requested for %s.", names(es)), Result: results, Targets: append(editRefs(es, v), jobs...),
		Data: map[string]any{"ok": len(jobs) > 0, "results": results}}, nil
}

func (s *Service) proposeApprove(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	a, err := decode[argsApprove](c.Args)
	if err != nil {
		return "", nil, nil, err
	}
	es, v, ref, err := s.targetsOf(ctx, c, a.Edit, a.Targets, "studio_approve")
	if err != nil {
		return "", nil, nil, err
	}
	if ref != nil {
		return "", nil, nil, dataError(*ref)
	}
	effects := []string{"Moves to Finished"}
	var export bool
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := s.SettingsNow(ctx, tx)
		export = st.ExportDriveFolderID != nil
		return err
	})
	if export {
		effects = append(effects, "Queues the export of the final to Drive")
	}
	return "Approve " + names(es), effects, editRefs(es, v), nil
}

func (s *Service) toolApprove(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsApprove](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	es, v, ref, err := s.targetsOf(ctx, c, a.Edit, a.Targets, "studio_approve")
	if err != nil || ref != nil {
		return deref(ref), err
	}
	results := []map[string]any{}
	okN := 0
	for _, e := range es {
		_, err := s.Approve(ctx, e.ID, firstNonNil(a.Version, v))
		if err != nil {
			if len(es) == 1 {
				return toolOut{}, err
			}
			results = append(results, map[string]any{"edit_id": e.ID, "ok": false, "error": platform.AsError(err).Message})
			continue
		}
		okN++
		results = append(results, map[string]any{"edit_id": e.ID, "ok": true})
	}
	return toolOut{Summary: fmt.Sprintf("Approved %d of %d.", okN, len(es)), Result: results, Targets: editRefs(es, v), Data: map[string]any{"ok": okN > 0, "results": results}}, nil
}

func (s *Service) startArgs(ctx context.Context, c toolCall) (BeginEdit, error) {
	a, err := decode[argsStart](c.Args)
	if err != nil {
		return BeginEdit{}, err
	}
	in := BeginEdit{Format: a.Format, Graded: a.Graded, SkipGrade: a.SkipGrade, Notes: a.Ask, WorkerID: uuidOr(a.Worker), StyleID: uuidOr(a.Style)}
	for _, sh := range a.Shoots {
		if id := uuidOr(sh); id != nil {
			in.ShootIDs = append(in.ShootIDs, *id)
		}
	}
	for _, sh := range a.Shots {
		if id := uuidOr(sh.ShotID); id != nil {
			in.Shots = append(in.Shots, ShotAsk{ShotID: *id, AtMS: sh.AtMS})
		}
	}
	if len(in.ShootIDs) == 0 {
		return in, platform.BadRequest("invalid_shoots", "Name 1 to 12 shoots by id.")
	}
	return in, nil
}

func (s *Service) proposeStart(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	in, err := s.startArgs(ctx, c)
	if err != nil {
		return "", nil, nil, err
	}
	refs := []Ref{}
	titles := []string{}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, id := range in.ShootIDs {
			sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, id)
			if err != nil {
				return platform.BadRequest("unknown_shoot", "A shoot in the ask doesn't exist.")
			}
			titles = append(titles, sh.Title)
			refs = append(refs, Ref{Kind: "shoot", ID: id.String()})
		}
		if in.StyleID != nil {
			st, err := getStyle(ctx, tx, *in.StyleID)
			if err != nil || st.Status != "ready" {
				return platform.Conflict("style_not_ready", "That style isn't ready.")
			}
		}
		return nil
	})
	if err != nil {
		return "", nil, nil, err
	}
	effects := []string{"Creates the edit and its start_edit job on " + s.workerName(ctx, in.WorkerID)}
	for _, sh := range in.Shots {
		effects = append(effects, "Uses "+s.shotLine(ctx, sh.ShotID.String(), sh.AtMS))
	}
	return "Start an edit from " + strings.Join(titles, ", "), effects, refs, nil
}

// shotLine names an asked shot for a proposal: its clip, its time in and
// out, and where it goes when the ask says ("C0007.MP4 0:03 to 0:09 at
// 0:14"), so the card shows exactly which seconds the confirm brings in.
func (s *Service) shotLine(ctx context.Context, shotID string, at *int) string {
	where := ""
	if at != nil {
		where = " at " + msClock(*at)
	}
	var name string
	var in, out int
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT c.filename, s.t_in_ms, s.t_out_ms FROM fos_studio_shots s JOIN fos_studio_clips c ON c.id = s.clip_id WHERE s.id::text = $1`, shotID).Scan(&name, &in, &out)
	})
	if err != nil {
		return "shot " + shotID + where
	}
	return fmt.Sprintf("%s %s to %s%s", name, msClock(in), msClock(out), where)
}

func (s *Service) estimateStart(ctx context.Context, c toolCall) (*float64, string, error) {
	in, err := s.startArgs(ctx, c)
	if err != nil {
		return nil, "", err
	}
	var plan spendPlan
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		plan, err = s.planSpend(ctx, tx, actorFrom(ctx), in.WorkerID, "start_edit", firstNonEmpty(in.Format, "short-form"))
		return err
	})
	return plan.est, plan.stmt, err
}

func (s *Service) toolStart(ctx context.Context, c toolCall) (toolOut, error) {
	in, err := s.startArgs(ctx, c)
	if err != nil {
		return toolOut{}, err
	}
	in.Confirm, in.preapproved = c.Confirm, c.Via == "proposal"
	r, err := s.Begin(ctx, in, c.ThreadID)
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: "Edit started.", Result: r, Targets: []Ref{{Kind: "edit", ID: r.EditID.String()}, {Kind: "request", ID: r.JobID.String()}},
		Data: map[string]any{"ok": true, "edit_id": r.EditID, "job_id": r.JobID, "warnings": r.Warnings}}, nil
}

func (s *Service) proposeAnswer(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	a, err := decode[argsAnswer](c.Args)
	if err != nil {
		return "", nil, nil, err
	}
	id := uuidOr(a.Run)
	if id == nil || (a.Answer != "approved" && a.Answer != "declined") {
		return "", nil, nil, platform.BadRequest("invalid_args", "Name the run and answer approved or declined.")
	}
	var q string
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		r, err := getRun(ctx, tx, *id)
		if err != nil || r.Question == nil {
			return platform.Conflict("no_question", "That run has no question.")
		}
		q = *r.Question
		return nil
	}); err != nil {
		return "", nil, nil, err
	}
	return fmt.Sprintf("Answer %s: %q", a.Answer, clip(q, 120)), []string{"Resumes the run"}, []Ref{{Kind: "run", ID: id.String()}}, nil
}

func (s *Service) toolAnswer(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsAnswer](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	id := uuidOr(a.Run)
	if id == nil {
		return refused("not_found", "That run doesn't exist."), nil
	}
	r, err := s.AnswerRun(ctx, *id, a.Answer)
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: "Answered " + a.Answer + ".", Result: r, Targets: []Ref{{Kind: "run", ID: id.String()}}}, nil
}

func ruleInputFrom(a argsRule) RuleInput {
	in := RuleInput{Scope: ptr(firstNonEmpty(a.Scope, "global")), Body: &a.Text, Hard: &a.Hard, EditID: uuidOr(a.Edit), StyleID: uuidOr(a.Style)}
	if a.Why != "" {
		in.Why = &a.Why
	}
	if a.Skill != "" {
		in.SkillSlug = &a.Skill
	}
	if a.Category != "" {
		in.Category = &a.Category
	}
	return in
}

func (s *Service) proposeSaveRule(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	a, err := decode[argsRule](c.Args)
	if err != nil {
		return "", nil, nil, err
	}
	if strings.TrimSpace(a.Text) == "" || len([]rune(a.Text)) > 500 {
		return "", nil, nil, platform.BadRequest("invalid_body", "A rule is 1 to 500 characters.")
	}
	scope := firstNonEmpty(a.Scope, "global")
	effects := []string{"Every future edit in scope (" + scope + ") follows it"}
	if scope == "global" || scope == "universal" {
		effects = append(effects, "Only an admin or owner can confirm a global rule")
	}
	return "Save the rule: " + clip(a.Text, 120), effects, []Ref{}, nil
}

func (s *Service) toolSaveRule(ctx context.Context, c toolCall) (toolOut, error) {
	a, err := decode[argsRule](c.Args)
	if err != nil {
		return toolOut{}, err
	}
	r, err := s.SaveRule(ctx, ruleInputFrom(a), "chat")
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: "Rule saved.", Result: r, Targets: []Ref{{Kind: "rule", ID: r.ID.String()}}}, nil
}

func (s *Service) cancelTarget(ctx context.Context, c toolCall) (Job, *Run, error) {
	a, err := decode[argsCancel](c.Args)
	if err != nil {
		return Job{}, nil, err
	}
	id := uuidOr(a.Request)
	if id == nil {
		return Job{}, nil, platform.BadRequest("invalid_args", "Name the request by id.")
	}
	var j Job
	var r *Run
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if j, err = getJob(ctx, tx, *id); err != nil {
			return err
		}
		if run, ok, _ := openRunForJob(ctx, tx, j.ID); ok {
			r = &run
		}
		return nil
	})
	return j, r, err
}

func (s *Service) lossCancel(ctx context.Context, c toolCall) (string, error) {
	j, r, err := s.cancelTarget(ctx, c)
	if err != nil {
		return "", err
	}
	if j.Status == "queued" {
		return "Removes " + jobLabel(j) + " from the queue.", nil
	}
	phase := "its current step"
	if r != nil && r.Phase != "" {
		phase = r.Phase
	}
	return fmt.Sprintf("Stops %s at %s. The work so far is lost.", jobLabel(j), phase), nil
}

func (s *Service) proposeCancel(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	j, _, err := s.cancelTarget(ctx, c)
	if err != nil {
		return "", nil, nil, err
	}
	if j.Status != "queued" && j.Status != "running" {
		return "", nil, nil, dataError(refused("job_closed", jobLabel(j)+" has already finished."))
	}
	loss, _ := s.lossCancel(ctx, c)
	return "Cancel " + jobLabel(j), []string{loss}, []Ref{{Kind: "request", ID: j.ID.String()}}, nil
}

func (s *Service) toolCancel(ctx context.Context, c toolCall) (toolOut, error) {
	j, _, err := s.cancelTarget(ctx, c)
	if err != nil {
		return toolOut{}, err
	}
	out, err := s.CancelJob(ctx, j.ID)
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: jobLabel(out) + " cancelled.", Result: out, Targets: []Ref{{Kind: "request", ID: j.ID.String()}}}, nil
}

func (s *Service) assignArgs(c toolCall) (uuid.UUID, []uuid.UUID, error) {
	a, err := decode[argsAssign](c.Args)
	if err != nil {
		return uuid.Nil, nil, err
	}
	shoot := uuidOr(a.Shoot)
	if shoot == nil {
		return uuid.Nil, nil, platform.BadRequest("invalid_args", "Name the shoot by id.")
	}
	clips := []uuid.UUID{}
	for _, x := range a.Clips {
		if id := uuidOr(x); id != nil {
			clips = append(clips, *id)
		}
	}
	return *shoot, clips, nil
}

func (s *Service) proposeAssign(ctx context.Context, c toolCall) (string, []string, []Ref, error) {
	shoot, clips, err := s.assignArgs(c)
	if err != nil {
		return "", nil, nil, err
	}
	var title string
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, shoot)
		title = sh.Title
		return err
	}); err != nil {
		return "", nil, nil, err
	}
	return fmt.Sprintf("Move %d clips into %s", len(clips), title), []string{"Moves the clips into the shoot and out of the dump"}, []Ref{{Kind: "shoot", ID: shoot.String()}}, nil
}

func (s *Service) toolAssign(ctx context.Context, c toolCall) (toolOut, error) {
	shoot, clips, err := s.assignArgs(c)
	if err != nil {
		return toolOut{}, err
	}
	r, err := s.AssignFootage(ctx, shoot, clips)
	if err != nil {
		return toolOut{}, err
	}
	return toolOut{Summary: fmt.Sprintf("Moved %d clips into %s.", r.Moved, r.Shoot.Title), Result: map[string]any{"moved": r.Moved, "shoot_id": shoot},
		Targets: []Ref{{Kind: "shoot", ID: shoot.String()}}}, nil
}
