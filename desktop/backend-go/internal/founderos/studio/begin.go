package studio

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// jobMinutes are the §6.15 start values the estimates calibrate from.
func jobMinutes(kind, format string) float64 {
	switch {
	case trainingKind(kind):
		return 90
	case format == "long-form":
		return 120
	case format == "ad-16x9":
		return 45
	}
	return 30
}

var formats = map[string]bool{"short-form": true, "long-form": true, "ad-16x9": true}

// spendPlan is where a job will run and what it costs.
type spendPlan struct {
	worker *workerRow
	cloud  bool
	est    *float64
	stmt   string
	key    string
}

// planSpend picks the target for a new job (§6.15): a named worker, else a
// member's job goes to a cloud worker, else a Mac when one is registered,
// else the first cloud worker.
func (s *Service) planSpend(ctx context.Context, tx pgx.Tx, a actor, workerID *uuid.UUID, kind, format string) (spendPlan, error) {
	ws, err := s.workers(ctx, tx)
	if err != nil {
		return spendPlan{}, err
	}
	var pick *workerRow
	if workerID != nil {
		for i := range ws {
			if ws[i].ID == *workerID {
				pick = &ws[i]
			}
		}
		if pick == nil {
			return spendPlan{}, platform.BadRequest("unknown_worker", "That worker doesn't exist.")
		}
		if !pick.Enabled {
			return spendPlan{}, platform.Conflict("worker_disabled", pick.Name+" is switched off.")
		}
		if a.member() && pick.Kind == "mac" {
			return spendPlan{}, platform.Conflict("member_cloud_only", "Team members' edits run on cloud workers. Ask an admin to add one.")
		}
	} else {
		for i := range ws {
			w := &ws[i]
			if !w.Enabled {
				continue
			}
			if w.Kind == "mac" && !a.member() && pick == nil {
				pick = w
			}
		}
		if pick == nil {
			for i := range ws {
				if ws[i].Enabled && ws[i].Kind == "cloud" {
					pick = &ws[i]
					break
				}
			}
		}
		if a.member() && (pick == nil || pick.Kind != "cloud") {
			return spendPlan{}, platform.Conflict("member_cloud_only", "Team members' edits run on cloud workers. Ask an admin to add one.")
		}
	}
	p := spendPlan{worker: pick, key: "studio.job." + kind + "." + format}
	if pick == nil {
		p.stmt = "No machine can take it yet. It waits in the queue."
		return p, nil
	}
	if pick.Kind == "mac" {
		p.stmt = "Runs on " + pick.Name + ". No compute cost."
		return p, nil
	}
	p.cloud = true
	if pick.CentsPerHour == nil {
		p.stmt = pick.Name + " hasn't reported its rate; it bills by the hour while it runs"
		return p, nil
	}
	est := *pick.CentsPerHour * jobMinutes(kind, format) / 60
	p.est = &est
	verb := "Runs on"
	if pick.State == "asleep" || pick.State == "stopped" {
		verb = "Wakes"
	}
	p.stmt = fmt.Sprintf("%s %s: about $%.2f/h while it runs (est. $%.2f)", verb, pick.Name, *pick.CentsPerHour/100, est/100)
	return p, nil
}

// reserve is the spend gate for a person's money action: 412 with the cost
// line until confirmed, then Spend.Reserve (409 budget_exceeded on a hard
// stop).
func (s *Service) reserve(ctx context.Context, sc platform.SpendScope, est *float64, stmt string, confirm bool, key string) (*platform.Reservation, error) {
	if !confirm {
		return nil, platform.ConfirmRequired(stmt).WithDetail(map[string]any{"statement": stmt, "estimate_cents": est})
	}
	req := platform.SpendRequest{Scope: sc, EstimateCents: est, Statement: stmt, Confirmed: true, Live: !s.d.Clients.UseFake(ctx, "miosa")}
	if u := usage.From(s.d); u != nil {
		return u.Reserve(ctx, req, key)
	}
	return s.d.Spend.Reserve(ctx, req)
}

func spendScope(a actor, p spendPlan) platform.SpendScope {
	sc := platform.SpendScope{Kind: platform.UsageCompute, Module: Module, UserID: a.UserID}
	if p.worker != nil {
		sc.ComputerID = &p.worker.ComputerID
	}
	return sc
}

// resolveShots turns asked shots into job pins with their clip and times.
func resolveShots(ctx context.Context, tx pgx.Tx, in []ShotAsk) ([]ShotPin, error) {
	if len(in) > 40 {
		return nil, platform.BadRequest("too_many_shots", "At most 40 shots.")
	}
	out := []ShotPin{}
	for _, sa := range in {
		sh, err := one[Shot](ctx, tx, `SELECT id, clip_id, t_in_ms, t_out_ms FROM fos_studio_shots WHERE id = $1`, sa.ShotID)
		if err != nil {
			return nil, platform.BadRequest("unknown_shot", "A shot in the ask doesn't exist.")
		}
		out = append(out, ShotPin{ShotID: sh.ID, ClipID: sh.ClipID, TInMS: sh.TInMS, TOutMS: sh.TOutMS, AtMS: sa.AtMS})
	}
	return out, nil
}

// Begin is POST /edits/begin and studio_start_edit (§3.9).
func (s *Service) Begin(ctx context.Context, in BeginEdit, threadID *uuid.UUID) (BeginResult, error) {
	a := actorFrom(ctx)
	if err := need(a, "edit.begin"); err != nil {
		return BeginResult{}, err
	}
	if len(in.ShootIDs) < 1 || len(in.ShootIDs) > 12 {
		return BeginResult{}, platform.BadRequest("invalid_shoots", "An edit takes 1 to 12 shoots.")
	}
	if len(in.Shots) > 40 {
		return BeginResult{}, platform.BadRequest("too_many_shots", "At most 40 shots.")
	}
	if len([]rune(in.Notes)) > 4000 {
		return BeginResult{}, platform.BadRequest("notes_too_long", "Notes are at most 4,000 characters.")
	}
	if in.OwnerUserID != "" && in.OwnerUserID != a.UserID && !a.atLeast(platform.RoleManager) {
		return BeginResult{}, platform.Forbidden("role_required", "Only a manager starts an edit for someone else.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	owner := firstNonEmpty(in.OwnerUserID, a.UserID)
	var out BeginResult
	var plan spendPlan
	var style *Style
	var shoots []Shoot
	var shots []ShotPin
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		seen := map[uuid.UUID]bool{}
		for _, id := range in.ShootIDs {
			if seen[id] {
				return platform.BadRequest("invalid_shoots", "A shoot is listed twice.")
			}
			seen[id] = true
			sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, id)
			if err != nil {
				return platform.BadRequest("unknown_shoot", "A shoot in the list doesn't exist.")
			}
			if !mayTouchShoot(a, sh) {
				return platform.BadRequest("unknown_shoot", "A shoot in the list doesn't exist.")
			}
			shoots = append(shoots, sh)
		}
		if in.StyleID != nil {
			st, err := getStyle(ctx, tx, *in.StyleID)
			if err != nil {
				return platform.BadRequest("unknown_style", "That style doesn't exist.")
			}
			if st.Status != "ready" {
				return platform.Conflict("style_not_ready", st.Name+" isn't ready yet.")
			}
			style = &st
			if in.Format == "" {
				in.Format = st.Format
			}
			if in.Graded == nil {
				in.Graded = st.Graded
			}
		}
		if in.Format == "" {
			in.Format = "short-form"
		}
		if !formats[in.Format] {
			return platform.BadRequest("invalid_format", "format is short-form, long-form or ad-16x9.")
		}
		var err error
		if shots, err = resolveShots(ctx, tx, in.Shots); err != nil {
			return err
		}
		plan, err = s.planSpend(ctx, tx, a, in.WorkerID, "start_edit", in.Format)
		return err
	}); err != nil {
		return out, err
	}
	if in.Graded == nil {
		for _, sh := range shoots {
			if sh.Graded != nil {
				in.Graded = sh.Graded
			}
		}
	}
	var resv *platform.Reservation
	if plan.cloud && !in.preapproved {
		var err error
		if resv, err = s.reserve(ctx, spendScope(a, plan), plan.est, plan.stmt, in.Confirm, plan.key); err != nil {
			return out, err
		}
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		name := strings.TrimSpace(in.Name)
		if name == "" {
			name = shoots[0].Title
		}
		handoff, hUser := "owner_only", (*string)(nil)
		if a.member() || (in.OwnerUserID != "" && strings.EqualFold(userRole(ctx, tx, sc.WorkspaceID, owner), "member")) {
			handoff, hUser = "team", &owner
		}
		var styleID *uuid.UUID
		var skills []SkillPin
		var styleVer *int
		if style != nil {
			styleID, skills, styleVer = &style.ID, style.Skills, &style.Version
		}
		editID, err := insertEdit(ctx, tx, sc.WorkspaceID, newEdit{Name: name, Format: in.Format, Owner: owner, IdeaID: in.IdeaID,
			StyleID: styleID, Handoff: handoff, HandoffUser: hUser, Pillar: shoots[0].Pillar, CreatedBy: a.ref(), Shoots: in.ShootIDs}, s.now())
		if err != nil {
			return err
		}
		if in.IdeaID != nil {
			// Starting an edit from an idea writes its made link and counts a use (W09-16).
			if err := markMade(ctx, tx, sc.WorkspaceID, *in.IdeaID, editID, a.UserID, s.now()); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET edit_id = $2 WHERE id = $1 AND edit_id IS NULL`, *in.IdeaID, editID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_entries SET idea_id = NULL, edit_id = $2 WHERE idea_id = $1`, *in.IdeaID, editID); err != nil {
				return mapPgErr(err)
			}
		}
		var ask *string
		if t := strings.TrimSpace(in.Notes); t != "" {
			ask = ptr(clip(t, 2000))
		}
		var rid *uuid.UUID
		if resv != nil {
			rid = &resv.ID
		}
		var target *uuid.UUID
		if in.WorkerID != nil {
			target = in.WorkerID
		}
		reqKind := "user"
		if a.Kind == platform.ActorAgent {
			reqKind = "agent"
		}
		jobID, err := insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "start_edit", EditID: &editID, StyleID: styleID, StyleVersion: styleVer,
			IdeaID: in.IdeaID, WorkerID: target, Ask: ask, Skills: skills, ReqKind: reqKind, ReqID: a.UserID, ThreadID: threadID, Reservation: rid,
			Payload: JobPayload{ShootIDs: in.ShootIDs, Format: in.Format, Graded: in.Graded, SkipGrade: in.SkipGrade, OwnerUserID: owner, Shots: shots}})
		if err != nil {
			return err
		}
		if err := insertHandoff(ctx, tx, sc.WorkspaceID, &editID, &in.ShootIDs[0], "started", a.UserID, nil, nil); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "job.queued", "job", jobID.String(), "Queued an edit of "+name+".", map[string]any{"job_id": jobID, "edit_id": editID, "kind": "start_edit"}); err != nil {
			return err
		}
		out = BeginResult{EditID: editID, JobID: jobID, Warnings: []string{}}
		if (in.Graded == nil || !*in.Graded) && !in.SkipGrade {
			n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_workers WHERE kind = 'mac' AND can_grade AND enabled`)
			if n == 0 {
				out.Warnings = append(out.Warnings, "Not graded, and no Mac here can grade. The edit will wait at the grade step unless you skip it.")
			}
		}
		return nil
	})
	if err != nil {
		if resv != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
		}
		return out, err
	}
	s.queueChanged(ctx, out.JobID)
	s.kickWake(ctx)
	return out, nil
}

// RequestRevision is POST /edits/:id/revisions and studio_request_revision
// (§6.3): in one transaction the chosen notes become sent, one revise job is
// created or the open queued one is joined.
func (s *Service) RequestRevision(ctx context.Context, editID uuid.UUID, in RevisionRequest, threadID *uuid.UUID) (RevisionResult, error) {
	a := actorFrom(ctx)
	if err := need(a, "revision.request"); err != nil {
		return RevisionResult{}, err
	}
	if len([]rune(in.Ask)) > 2000 || len(in.NoteIDs) > 50 || len(in.Shots) > 40 {
		return RevisionResult{}, platform.BadRequest("too_long", "An ask is at most 2,000 characters, 50 notes and 40 shots.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var plan spendPlan
	var e Edit
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if e, err = s.editFor(ctx, tx, a, editID, false); err != nil {
			return err
		}
		if e.Stage == "posted" {
			return platform.Conflict("posted_no_revisions", "A posted video takes no more revisions.")
		}
		if in.StyleID != nil && (e.StyleID == nil || *e.StyleID != *in.StyleID) && !a.atLeast(platform.RoleAdmin) {
			return platform.Conflict("style_change_needs_admin", "Changing the style of a revision needs an admin or owner.")
		}
		plan, err = s.planSpend(ctx, tx, a, in.WorkerID, "revise", e.Format)
		return err
	}); err != nil {
		return RevisionResult{}, err
	}
	var resv *platform.Reservation
	if plan.cloud && !in.preapproved {
		var err error
		if resv, err = s.reserve(ctx, spendScope(a, plan), plan.est, plan.stmt, in.Confirm, plan.key); err != nil {
			return RevisionResult{}, err
		}
	}
	var out RevisionResult
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, editID)
		if err != nil {
			return err
		}
		v := latestVersion(e)
		if in.Version != nil {
			v = *in.Version
		}
		var notes []Note
		if len(in.NoteIDs) > 0 {
			if notes, err = all[Note](ctx, tx, noteSelect+` WHERE edit_id = $1 AND id = ANY($2) AND status = 'open' ORDER BY at_ms NULLS FIRST, created_at`, editID, in.NoteIDs); err != nil {
				return err
			}
		} else if notes, err = all[Note](ctx, tx, noteSelect+` WHERE edit_id = $1 AND version = $2 AND status = 'open' ORDER BY at_ms NULLS FIRST, created_at`, editID, v); err != nil {
			return err
		}
		shots, err := resolveShots(ctx, tx, in.Shots)
		if err != nil {
			return err
		}
		ask := strings.TrimSpace(in.Ask)
		if len(notes) == 0 && ask == "" && len(shots) == 0 {
			return platform.Conflict("nothing_to_revise", "There are no open notes or ask to send")
		}
		lines := []string{}
		if ask != "" {
			lines = append(lines, ask)
		}
		ids := []uuid.UUID{}
		for _, n := range notes {
			ids = append(ids, n.ID)
			if n.AtMS == nil {
				lines = append(lines, n.Body)
			}
		}
		joined, ok, err := maybe[Job](ctx, tx, jobSelect+` WHERE j.edit_id = $1 AND j.kind = 'revise' AND j.status = 'queued' ORDER BY j.position`, editID)
		if err != nil {
			return err
		}
		var jobID uuid.UUID
		if ok {
			jobID = joined.ID
			p := joined.Payload
			p.NoteIDs = append(p.NoteIDs, ids...)
			p.Shots = append(p.Shots, shots...)
			text := strings.TrimSpace(deref(joined.Ask) + "\n" + strings.Join(lines, "\n"))
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_jobs SET payload = $2, ask = nullif(left($3, 2000), ''),
				worker_id = coalesce($4, worker_id) WHERE id = $1`, jobID, jsonOf(p), text, in.WorkerID); err != nil {
				return mapPgErr(err)
			}
			if resv != nil {
				_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
				resv = nil
			}
		} else {
			var rid *uuid.UUID
			if resv != nil {
				rid = &resv.ID
			}
			var askp *string
			if t := strings.Join(lines, "\n"); t != "" {
				askp = ptr(clip(t, 2000))
			}
			styleID, skills := e.StyleID, []SkillPin{}
			if in.StyleID != nil {
				styleID = in.StyleID
			}
			if styleID != nil {
				if st, err := getStyle(ctx, tx, *styleID); err == nil {
					skills = st.Skills
				}
			}
			reqKind := "user"
			if a.Kind == platform.ActorAgent {
				reqKind = "agent"
			}
			shootIDs := []uuid.UUID{}
			for _, sid := range e.ShootIDs {
				if u, err := uuid.Parse(sid); err == nil {
					shootIDs = append(shootIDs, u)
				}
			}
			if jobID, err = insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "revise", EditID: &editID, StyleID: styleID, WorkerID: in.WorkerID,
				Ask: askp, Skills: skills, ReqKind: reqKind, ReqID: a.UserID, ThreadID: threadID, Reservation: rid,
				Payload: JobPayload{ShootIDs: shootIDs, Format: e.Format, OwnerUserID: e.OwnerUserID, NoteIDs: ids, Shots: shots}}); err != nil {
				return err
			}
			if err := s.event(ctx, tx, "job.queued", "job", jobID.String(), "Queued a revision of "+e.Name+".", map[string]any{"job_id": jobID, "edit_id": editID, "kind": "revise"}); err != nil {
				return err
			}
		}
		for _, id := range ids {
			if err := setNoteStatus(ctx, tx, id, "sent", nil, &jobID, false, nil, s.now()); err != nil {
				return err
			}
		}
		if len(ids) > 0 {
			if err := s.event(ctx, tx, "note.updated", "edit", editID.String(), fmt.Sprintf("%d notes were sent to the revision.", len(ids)), map[string]any{"edit_id": editID, "note_ids": ids, "status": "sent"}); err != nil {
				return err
			}
		}
		out = RevisionResult{JobID: jobID, NotesSent: len(ids)}
		return nil
	})
	if err != nil {
		if resv != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
		}
		return out, err
	}
	s.queueChanged(ctx, out.JobID)
	s.kickWake(ctx)
	return out, nil
}

// Rerender is POST /edits/:id/rerender (Queue's Retry re-queues the same kind).
func (s *Service) Rerender(ctx context.Context, editID uuid.UUID, in RerenderBody) (JobCreated, error) {
	a := actorFrom(ctx)
	sc, _ := platform.ScopeFrom(ctx)
	var plan spendPlan
	var e Edit
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if e, err = s.editFor(ctx, tx, a, editID, false); err != nil {
			return err
		}
		if e.Stage == "posted" {
			return platform.Conflict("posted_no_revisions", "A posted video takes no more revisions.")
		}
		plan, err = s.planSpend(ctx, tx, a, in.WorkerID, "rerender", e.Format)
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
		var rid *uuid.UUID
		if resv != nil {
			rid = &resv.ID
		}
		skills := []SkillPin{}
		if e.StyleID != nil {
			if st, err := getStyle(ctx, tx, *e.StyleID); err == nil {
				skills = st.Skills
			}
		}
		id, err := insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "rerender", EditID: &editID, StyleID: e.StyleID, WorkerID: in.WorkerID,
			Skills: skills, ReqID: a.UserID, Reservation: rid, Payload: JobPayload{Format: e.Format, OwnerUserID: e.OwnerUserID}})
		if err != nil {
			return err
		}
		out.JobID = id
		return s.event(ctx, tx, "job.queued", "job", id.String(), "Queued a re-render of "+e.Name+".", map[string]any{"job_id": id, "edit_id": editID, "kind": "rerender"})
	})
	if err != nil && resv != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
	}
	if err == nil {
		s.queueChanged(ctx, out.JobID)
		s.kickWake(ctx)
	}
	return out, err
}

// ---- wake, idle pause, keepalive (§6.5) ----

// kickWake runs the auto-wake check after an enqueue.
func (s *Service) kickWake(ctx context.Context) {
	if s.WakeSync {
		s.WakeOnce(ctx)
		return
	}
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return
	}
	go s.WakeOnce(platform.JobScope(context.WithoutCancel(ctx), sc.WorkspaceID, "fos-studio-wake"))
}

// WakeOnce wakes an eligible sleeping cloud worker for each queued job no
// online worker can take (fos-studio-wake). A Mac is never woken.
func (s *Service) WakeOnce(ctx context.Context) {
	type wake struct {
		job    Job
		worker workerRow
		ask    bool
	}
	var todo []wake
	now := s.now()
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cc, err := s.claimContext(ctx, tx)
		if err != nil || !cc.settings.AutoWake || cc.settings.QueuePaused {
			return err
		}
		ws, err := s.workers(ctx, tx)
		if err != nil {
			return err
		}
		names := workerNameIndex(ws)
		q, err := queuedJobs(ctx, tx)
		if err != nil {
			return err
		}
		claimed := map[uuid.UUID]bool{}
		for _, j := range q {
			if j.Hold != nil {
				continue
			}
			takeable := false
			for _, w := range ws {
				if s.workerHolds(cc, w, now) == "" && s.jobChecks(ctx, tx, cc, j, w, names) == nil {
					takeable = true
					break
				}
			}
			if takeable {
				continue
			}
			for _, w := range ws {
				if w.Kind != "cloud" || claimed[w.ID] || !w.Enabled || w.Paused || !w.TakesWork || (w.State != "asleep" && w.State != "stopped") {
					continue
				}
				if s.jobChecks(ctx, tx, cc, j, w, names) != nil {
					continue
				}
				claimed[w.ID] = true
				todo = append(todo, wake{job: j, worker: w, ask: j.ReservationID == nil && j.ApprovalID == nil})
				break
			}
		}
		return nil
	})
	for _, t := range todo {
		if t.ask {
			s.askToWake(ctx, t.job, t.worker)
			continue
		}
		if t.job.ApprovalID != nil {
			continue
		}
		s.wakeWorker(ctx, t.worker)
	}
}

// askToWake raises the "Wake {worker} to run {video}?" approval when the
// cost wasn't confirmed with the job.
func (s *Service) askToWake(ctx context.Context, j Job, w workerRow) {
	est, _ := s.wakeEstimate(w)
	rate := "Rate not given"
	if w.CentsPerHour != nil {
		rate = fmt.Sprintf("About $%.2f/h", *w.CentsPerHour/100)
	}
	ap, err := s.d.Approvals.Request(ctx, platform.ApprovalRequest{Kind: kindWake, SubjectKind: "job", SubjectID: j.ID.String(),
		Summary: fmt.Sprintf("Wake %s to run %s? %s", w.Name, jobLabel(j), rate), Statement: rate + " while it runs.",
		Payload: map[string]any{"worker_id": w.ID, "job_id": j.ID}, EstimateCents: est, ThreadID: j.ThreadID, Href: "/studio/queue"})
	if err != nil {
		s.d.Log.Warn("studio: wake approval", "err", err)
		return
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := setJobApproval(ctx, tx, j.ID, &ap.ID); err != nil {
			return err
		}
		return setJobWorker(ctx, tx, j.ID, &w.ID)
	})
}

// wakeWorker resumes or starts a cloud worker through M06, then re-runs the
// idempotent boot and marks auto_off_since.
func (s *Service) wakeWorker(ctx context.Context, w workerRow) {
	now := s.now()
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return setWorkerWake(ctx, tx, w.ID, map[string]any{"step": "waking", "started_at": now}, nil)
	})
	c := compute.From(s.d)
	if c == nil {
		return
	}
	_, err := c.Wake(ctx, compute.Actor{Kind: platform.ActorSystem, ID: "fos-studio-wake", Module: Module}, w.ComputerID)
	wake := map[string]any{"step": "awake", "started_at": now, "keepalive_at": s.now()}
	var autoOff *time.Time
	if err != nil {
		wake = map[string]any{"step": "failed", "started_at": now, "error": platform.AsError(err).Message}
	} else {
		autoOff = ptr(s.now())
		if berr := s.boot(ctx, w); berr != nil {
			wake["error"] = berr.Error()
		}
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := setWorkerWake(ctx, tx, w.ID, wake, autoOff); err != nil {
			return err
		}
		return s.event(ctx, tx, "worker.state", "worker", w.ID.String(), w.Name+" was woken for queued work.", map[string]any{"worker_id": w.ID, "wake": wake})
	})
}

// IdleOnce pauses cloud workers Go woke after idle_stop_min with no job,
// and keeps live ones alive (Extend every 6 h).
func (s *Service) IdleOnce(ctx context.Context) {
	now := s.now()
	var ws []workerRow
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		ws, err = s.workers(ctx, tx)
		return err
	})
	c := compute.From(s.d)
	if c == nil {
		return
	}
	for _, w := range ws {
		if w.Kind != "cloud" || w.Status != "running" {
			continue
		}
		if w.AutoOffSince != nil && w.CurrentJobID == nil {
			since := *w.AutoOffSince
			if w.IdleSince != nil && w.IdleSince.After(since) {
				since = *w.IdleSince
			}
			if now.Sub(since) >= time.Duration(w.IdleStopMin)*time.Minute {
				if _, err := c.Sleep(ctx, w.ComputerID, fmt.Sprintf("idle %d min", w.IdleStopMin)); err == nil {
					_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
						if err := clearAutoOff(ctx, tx, w.ID); err != nil {
							return err
						}
						return s.event(ctx, tx, "worker.state", "worker", w.ID.String(), fmt.Sprintf("%s paused after %d idle minutes.", w.Name, w.IdleStopMin), map[string]any{"worker_id": w.ID, "state": "asleep"})
					})
				}
				continue
			}
		}
		last := w.CreatedAt
		var wake map[string]any
		_ = jsonUnmarshal(w.Wake, &wake)
		if v, ok := wake["keepalive_at"].(string); ok {
			if t, err := time.Parse(time.RFC3339Nano, v); err == nil {
				last = t
			}
		}
		if now.Sub(last) >= KeepaliveEvery {
			if _, err := c.Keepalive(ctx, w.ComputerID); err == nil {
				if wake == nil {
					wake = map[string]any{}
				}
				wake["keepalive_at"] = now
				_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return setWorkerWake(ctx, tx, w.ID, wake, nil) })
			}
		}
	}
}

// queueProbe tells M06 whether a studio machine has work queued (its own
// idle sleep keeps such a machine awake).
func (s *Service) queueProbe(ctx context.Context, computer uuid.UUID) bool {
	var n int
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		n, err = scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_jobs j WHERE j.status IN ('queued', 'running')
			AND (j.worker_id IS NULL OR j.worker_id IN (SELECT id FROM fos_studio_workers WHERE computer_id = $1))`, computer)
		return err
	})
	return n > 0
}

// ---- grade handoff (§6.6) ----

// RequestGrade is POST /fos-worker/studio/jobs {kind: grade, parent_id}.
func (s *Service) RequestGrade(ctx context.Context, w Worker, in GradeRequest) (Job, error) {
	if in.Kind != "grade" {
		return Job{}, platform.BadRequest("invalid_kind", "A worker can ask only for a grade job.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		parent, err := lockJob(ctx, tx, in.ParentID)
		if err != nil || parent.Status != "running" || parent.TakenByWorkerID == nil || *parent.TakenByWorkerID != w.ID {
			return platform.Conflict("parent_not_running_here", "The parent job isn't running on this worker.")
		}
		if open, ok, err := maybe[Job](ctx, tx, jobSelect+` WHERE j.parent_job_id = $1 AND j.kind = 'grade' AND j.status IN ('queued', 'running')`, parent.ID); err != nil {
			return err
		} else if ok {
			out = open
			return nil
		}
		p := JobPayload{ShootIDs: parent.Payload.ShootIDs, Format: parent.Payload.Format, OwnerUserID: parent.Payload.OwnerUserID,
			Handoff: &HandoffRefs{JobUploadID: in.JobUploadID}}
		id, err := insertJob(ctx, tx, sc.WorkspaceID, newJob{Kind: "grade", EditID: parent.EditID, ParentID: &parent.ID, Ask: in.Ask,
			ReqKind: "worker", ReqID: w.ID.String(), ThreadID: parent.ThreadID, Payload: p})
		if err != nil {
			return err
		}
		if err := setJobFields(ctx, tx, parent.ID, ptr("Waiting for the colour grade"), nil, ptr("grade"), false); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "job.queued", "job", id.String(), "Queued the colour grade for "+jobLabel(parent)+".", map[string]any{"job_id": id, "parent_id": parent.ID, "kind": "grade"}); err != nil {
			return err
		}
		out, err = getJob(ctx, tx, id)
		return err
	})
	if err == nil {
		s.queueChanged(ctx, out.ID)
	}
	return out, err
}

// handoffKey is where the grade handoff tarballs live (§6.14).
func handoffKey(ws, parent uuid.UUID, name string) string {
	return objKey(ws, "handoff-"+parent.String(), name)
}

// gradeTimeouts fails held parents whose grade isn't done 6 h after it was
// created (the sweep).
func (s *Service) gradeTimeouts(ctx context.Context) error {
	now := s.now()
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		grades, err := jobsWhere(ctx, tx, `j.kind = 'grade' AND j.status IN ('queued', 'running') AND j.created_at <= $1`, now.Add(-GradeTimeout))
		if err != nil {
			return err
		}
		for _, g := range grades {
			if err := finishJobRow(ctx, tx, g.ID, "cancelled", ptr("Gave up after 6 h"), nil, now); err != nil {
				return err
			}
			if g.ParentJobID == nil {
				continue
			}
			parent, err := lockJob(ctx, tx, *g.ParentJobID)
			if err != nil || parent.Status != "running" {
				continue
			}
			if err := s.failRunning(ctx, tx, parent, "gave up waiting for the grade after 6 h", now); err != nil {
				return err
			}
		}
		return nil
	})
}

// ---- handlers ----

func (s *Service) hBegin(c *gin.Context) {
	in, ok := body[BeginEdit](c)
	if !ok {
		return
	}
	v, err := s.Begin(ctxOf(c), in, nil)
	out(c, 201, v, err)
}

func (s *Service) hRevise(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[RevisionRequest](c)
	if !ok {
		return
	}
	v, err := s.RequestRevision(ctxOf(c), id, in, nil)
	out(c, 201, v, err)
}

func (s *Service) hRerender(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[RerenderBody](c)
	if !ok {
		return
	}
	v, err := s.Rerender(ctxOf(c), id, in)
	out(c, 201, v, err)
}

func (s *Service) wGrade(c *gin.Context) {
	in, ok := body[GradeRequest](c)
	if !ok {
		return
	}
	v, err := s.RequestGrade(ctxOf(c), workerOf(c), in)
	out(c, 201, v, err)
}
