package studio

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// displayStage is the chat's five names, derived, never typed (§6.2).
func displayStage(e Edit) string {
	switch {
	case e.Stage == "posted":
		return "posted"
	case e.Stage == "approved":
		return "finished"
	case e.Stage == "in_edit" || e.OpenJobs > 0:
		return "in_progress"
	}
	return "review"
}

// stageMoves is the §6.2 table: from>to -> who may move it.
var stageMoves = map[string]string{
	"in_edit>in_edit":   "worker",
	"in_edit>review":    "worker",
	"review>review":     "worker",
	"review>in_edit":    "worker",
	"review>approved":   "user",
	"approved>posted":   "user",
	"approved>review":   "user",
	"posted>approved":   "undo",
	"posted>posted":     "user",
	"approved>approved": "user",
}

func stageWord(s string) string { return strings.ReplaceAll(s, "_", " ") }

// checkStage refuses a move the table doesn't allow, or a mover it doesn't
// name ("go" may make the user's moves: post runs, member publish).
func checkStage(from, to, who string) error {
	need, ok := stageMoves[from+">"+to]
	if !ok {
		return platform.Conflict("stage_move", fmt.Sprintf("an edit can't move from %s to %s", stageWord(from), stageWord(to)))
	}
	if need == who || (need == "user" && who == "go") {
		return nil
	}
	return platform.Conflict("stage_move", fmt.Sprintf("only the %s moves an edit from %s to %s", need, stageWord(from), stageWord(to)))
}

func (s *Service) moveStage(ctx context.Context, tx pgx.Tx, e Edit, to, who string) error {
	if err := checkStage(e.Stage, to, who); err != nil {
		return err
	}
	if e.Stage == to {
		return nil
	}
	if err := setStage(ctx, tx, e.ID, to, s.now()); err != nil {
		return err
	}
	return s.event(ctx, tx, "edit.stage", "edit", e.ID.String(), fmt.Sprintf("%s moved to %s.", e.Name, stageWord(to)),
		map[string]any{"edit_id": e.ID, "from": e.Stage, "to": to})
}

func (s *Service) signEdit(e *Edit) {
	e.PosterURL, e.PreviewURL = s.sign(e.PosterKey), s.sign(e.PreviewKey)
	e.PosterKey, e.PreviewKey = nil, nil
	if e.ShootIDs == nil {
		e.ShootIDs = []string{}
	}
}

// editFor loads an edit the actor may see (a member's foreign edit is 404).
func (s *Service) editFor(ctx context.Context, tx pgx.Tx, a actor, id uuid.UUID, lock bool) (Edit, error) {
	var e Edit
	var err error
	if lock {
		e, err = lockEdit(ctx, tx, id)
	} else {
		e, err = getEdit(ctx, tx, id)
	}
	if err != nil {
		return e, err
	}
	if !mayTouchEdit(a, e) || (e.Kind == "style_demo" && a.member()) {
		return e, platform.NotFound()
	}
	return e, nil
}

// EditDetail is GET /edits/:id.
func (s *Service) EditDetail(ctx context.Context, id uuid.UUID) (EditDetail, error) {
	a := actorFrom(ctx)
	var out EditDetail
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.editFor(ctx, tx, a, id, false)
		if err != nil {
			return err
		}
		s.signEdit(&e)
		out.Edit = e
		if out.Versions, err = s.versions(ctx, tx, id); err != nil {
			return err
		}
		if out.Notes, err = notesFor(ctx, tx, id); err != nil {
			return err
		}
		if out.Handoff, err = latestHandoff(ctx, tx, id); err != nil {
			return err
		}
		if out.Posts, err = postsFor(ctx, tx, id); err != nil {
			return err
		}
		if out.Jobs, err = jobsWhere(ctx, tx, `j.edit_id = $1 ORDER BY j.created_at DESC LIMIT 20`, id); err != nil {
			return err
		}
		if pr, ok, err := maybe[PostRun](ctx, tx, postRunSelect+` WHERE edit_id = $1 ORDER BY created_at DESC`, id); err != nil {
			return err
		} else if ok {
			out.PostRun = &pr
		}
		if a.atLeast(platform.RoleManager) {
			if out.Chats, err = chatsAbout(ctx, tx, "edit", id.String(), 10); err != nil {
				return err
			}
		}
		if out.Chats == nil {
			out.Chats = []ChatRef{}
		}
		return nil
	})
	return out, err
}

// PatchEdit is PATCH /edits/:id.
func (s *Service) PatchEdit(ctx context.Context, id uuid.UUID, p EditPatch) (Edit, error) {
	a := actorFrom(ctx)
	if (p.Pillar != nil || p.SetAside != nil || p.DueOn != nil) && !a.atLeast(platform.RoleManager) {
		return Edit{}, platform.Forbidden("role_required", "Only a manager changes the pillar, due date or set-aside.")
	}
	if p.Name != nil {
		n := strings.TrimSpace(*p.Name)
		if n == "" || len([]rune(n)) > 80 {
			return Edit{}, platform.BadRequest("invalid_name", "A name is 1 to 80 characters.")
		}
		p.Name = &n
	}
	if p.DueOn != nil && *p.DueOn != "" {
		if _, err := time.Parse("2006-01-02", *p.DueOn); err != nil {
			return Edit{}, platform.BadRequest("invalid_due_on", "due_on is YYYY-MM-DD.")
		}
	}
	var out Edit
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.editFor(ctx, tx, a, id, true)
		if err != nil {
			return err
		}
		if p.Name != nil && e.NameState == "final" && *p.Name != e.Name {
			return platform.Conflict("name_locked", "The name is final after the first approval")
		}
		if err := patchEditRow(ctx, tx, id, p); err != nil {
			return err
		}
		if out, err = getEdit(ctx, tx, id); err != nil {
			return err
		}
		s.signEdit(&out)
		return s.event(ctx, tx, "edit.updated", "edit", id.String(), out.Name+" was updated.", p)
	})
	return out, err
}

// latestVersion is the edit's newest version number (0 with none).
func latestVersion(e Edit) int { return deref(e.LatestVersion) }

// Approve is POST /edits/:id/approve (§6.2): the latest version, no open,
// sent or fixing note on it, no open revise job.
func (s *Service) Approve(ctx context.Context, id uuid.UUID, version *int) (Edit, error) {
	a := actorFrom(ctx)
	if err := need(a, "edit.review"); err != nil {
		return Edit{}, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	var out Edit
	var export bool
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, id)
		if err != nil {
			return err
		}
		if e.Stage != "review" {
			return checkStage(e.Stage, "approved", "user")
		}
		v := latestVersion(e)
		if version != nil && *version != v {
			return platform.Conflict("version_not_latest", fmt.Sprintf("Only the latest version (v%d) can be approved.", v))
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_notes WHERE edit_id = $1 AND version = $2 AND status IN ('open', 'sent', 'fixing')`, id, v)
		if err != nil {
			return err
		}
		if n > 0 {
			return platform.Conflict("notes_open", "Approve is refused while notes are open. Request the revision or resolve them first")
		}
		r, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_jobs WHERE edit_id = $1 AND kind = 'revise' AND status IN ('queued', 'running')`, id)
		if err != nil {
			return err
		}
		if r > 0 {
			return platform.Conflict("revisions_open", "Approve is refused while revisions are open")
		}
		if err := approveEditRow(ctx, tx, id, v, a.UserID, s.now()); err != nil {
			return err
		}
		if err := insertHandoff(ctx, tx, sc.WorkspaceID, &id, nil, "approved", a.UserID, &v, nil); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "edit.stage", "edit", id.String(), fmt.Sprintf("%s v%d was approved.", e.Name, v),
			map[string]any{"edit_id": id, "from": "review", "to": "approved", "version": v}); err != nil {
			return err
		}
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		export = st.ExportDriveFolderID != nil
		if out, err = getEdit(ctx, tx, id); err != nil {
			return err
		}
		s.signEdit(&out)
		return nil
	})
	if err == nil && export {
		if s.WakeSync {
			_ = s.exportFinal(ctx, id)
		} else {
			go s.exportFinal(context.WithoutCancel(ctx), id)
		}
	}
	return out, err
}

// Unapprove is POST /edits/:id/unapprove.
func (s *Service) Unapprove(ctx context.Context, id uuid.UUID) (Edit, error) {
	var out Edit
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, id)
		if err != nil {
			return err
		}
		if e.Stage == "posted" {
			return platform.Conflict("already_posted", "A posted video can't be unapproved.")
		}
		if err := s.moveStage(ctx, tx, e, "review", "user"); err != nil {
			return err
		}
		if out, err = getEdit(ctx, tx, id); err != nil {
			return err
		}
		s.signEdit(&out)
		return nil
	})
	return out, err
}

// MarkPosted is POST /edits/:id/posts and studio_mark_posted: a post made by
// hand; the edit moves to posted. Its Undo is §6.2's only way back.
func (s *Service) MarkPosted(ctx context.Context, id uuid.UUID, in MarkPosted) (Post, error) {
	a := actorFrom(ctx)
	if err := need(a, "posts.write"); err != nil {
		return Post{}, err
	}
	if in.Platform == "" {
		in.Platform = "instagram"
	}
	if !validPlatform(in.Platform) {
		return Post{}, platform.BadRequest("invalid_platform", in.Platform+" isn't a platform.")
	}
	u, err := url.Parse(strings.TrimSpace(in.URL))
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return Post{}, platform.BadRequest("bad_url", "The post URL must be an https link.")
	}
	in.URL = u.String()
	if in.Account == "" {
		in.Account = "main"
	}
	if in.PostType == "" {
		in.PostType = "main"
		if in.Account == "trial" {
			in.PostType = "trial"
		}
	}
	if in.PostType != "main" && in.PostType != "trial" && in.PostType != "story" {
		return Post{}, platform.BadRequest("invalid_post_type", "post_type is main, trial or story.")
	}
	if in.PostedOn == "" {
		in.PostedOn = s.now().Format("2006-01-02")
	} else if _, err := time.Parse("2006-01-02", in.PostedOn); err != nil {
		return Post{}, platform.BadRequest("invalid_posted_on", "posted_on is YYYY-MM-DD.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var p Post
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, id)
		if err != nil {
			return err
		}
		if e.Stage != "approved" && e.Stage != "posted" {
			return checkStage(e.Stage, "posted", "user")
		}
		pid, err := insertPost(ctx, tx, sc.WorkspaceID, id, in.Platform, in.Account, in.PostType, &in.URL, in.PostedOn, "hand", nil, a.ref())
		if err != nil {
			return err
		}
		if err := s.moveStage(ctx, tx, e, "posted", "user"); err != nil {
			return err
		}
		v := latestVersion(e)
		if err := insertHandoff(ctx, tx, sc.WorkspaceID, &id, nil, "posted", a.UserID, &v, nil); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "post.created", "edit", id.String(), e.Name+" was marked posted on "+in.Platform+".", map[string]any{"edit_id": id, "post_id": pid}); err != nil {
			return err
		}
		p, err = getPost(ctx, tx, pid)
		return err
	})
	return p, err
}

// undoMarkPosted deletes the post and restores approved when it was the
// edit's only post (the §6.2 posted>approved move).
func (s *Service) undoMarkPosted(ctx context.Context, postID uuid.UUID) error {
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		p, err := getPost(ctx, tx, postID)
		if err != nil {
			return platform.Conflict("undo_blocked", "That post no longer exists.")
		}
		e, err := lockEdit(ctx, tx, p.EditID)
		if err != nil {
			return err
		}
		if err := deletePostRow(ctx, tx, postID); err != nil {
			return err
		}
		left, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1`, p.EditID)
		if err != nil {
			return err
		}
		if left == 0 && e.Stage == "posted" {
			if err := s.moveStage(ctx, tx, e, "approved", "undo"); err != nil {
				return err
			}
		}
		return s.event(ctx, tx, "post.deleted", "edit", p.EditID.String(), "A hand-marked post on "+e.Name+" was undone.", map[string]any{"post_id": postID})
	})
}

// PatchPost is PATCH /posts/:id (views typed by hand stamp views_at).
func (s *Service) PatchPost(ctx context.Context, id uuid.UUID, p PostPatch) (Post, error) {
	if p.Views != nil && *p.Views < 0 {
		return Post{}, platform.BadRequest("invalid_views", "Views can't be negative.")
	}
	if p.URL != nil {
		u, err := url.Parse(*p.URL)
		if err != nil || u.Scheme != "https" {
			return Post{}, platform.BadRequest("bad_url", "The post URL must be an https link.")
		}
	}
	var out Post
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := patchPostRow(ctx, tx, id, p, s.now()); err != nil {
			return err
		}
		var err error
		if out, err = getPost(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "post.updated", "post", id.String(), "A post was updated.", p)
	})
	return out, err
}

// ---- notes (§6.3) ----

// AddNote is POST /edits/:id/notes and studio_add_note: saved at once as
// open (SC5).
func (s *Service) AddNote(ctx context.Context, editID uuid.UUID, in NoteInput, authorKind string) (Note, error) {
	a := actorFrom(ctx)
	body := strings.TrimSpace(in.Body)
	if body == "" || len([]rune(body)) > 1000 {
		return Note{}, platform.BadRequest("invalid_body", "A note is 1 to 1,000 characters.")
	}
	if in.AtMS != nil && (*in.AtMS < 0 || *in.AtMS > 86400000) {
		return Note{}, platform.BadRequest("invalid_at_ms", "at_ms is 0 to 86,400,000.")
	}
	if in.Lesson != nil && len([]rune(*in.Lesson)) > 300 {
		return Note{}, platform.BadRequest("invalid_lesson", "A lesson is at most 300 characters.")
	}
	if in.Scope != nil && *in.Scope != "edit" && *in.Scope != "style" && *in.Scope != "universal" {
		return Note{}, platform.BadRequest("invalid_scope", "scope is edit, style or universal.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var n Note
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.editFor(ctx, tx, a, editID, true)
		if err != nil {
			return err
		}
		if e.Stage == "posted" {
			return platform.Conflict("posted_no_revisions", "A posted video takes no more revisions.")
		}
		v := latestVersion(e)
		if in.Version != nil {
			v = *in.Version
		}
		if v < 1 {
			return platform.Conflict("no_version", "There's no version to note yet.")
		}
		if _, err := s.version(ctx, tx, editID, v); err != nil {
			return platform.BadRequest("unknown_version", fmt.Sprintf("%s has no v%d.", e.Name, v))
		}
		id, err := insertNote(ctx, tx, sc.WorkspaceID, editID, v, in.AtMS, body, in.Lesson, in.Scope, authorKind, a.UserID)
		if err != nil {
			return err
		}
		if err := s.event(ctx, tx, "note.created", "edit", editID.String(), "A note was added to "+e.Name+".", map[string]any{"edit_id": editID, "note_id": id, "version": v}); err != nil {
			return err
		}
		if in.Lesson != nil {
			if err := s.suggestFromLesson(ctx, tx, *in.Lesson, editID, id); err != nil {
				return err
			}
		}
		n, err = getNote(ctx, tx, id)
		return err
	})
	return n, err
}

func (s *Service) noteFor(ctx context.Context, tx pgx.Tx, a actor, id uuid.UUID) (Note, Edit, error) {
	n, err := lockNote(ctx, tx, id)
	if err != nil {
		return n, Edit{}, err
	}
	e, err := s.editFor(ctx, tx, a, n.EditID, false)
	return n, e, err
}

// PatchNote is PATCH /notes/:id (open notes only; author or manager).
func (s *Service) PatchNote(ctx context.Context, id uuid.UUID, p NotePatch) (Note, error) {
	a := actorFrom(ctx)
	if p.Body != nil {
		b := strings.TrimSpace(*p.Body)
		if b == "" || len([]rune(b)) > 1000 {
			return Note{}, platform.BadRequest("invalid_body", "A note is 1 to 1,000 characters.")
		}
		p.Body = &b
	}
	var out Note
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		n, _, err := s.noteFor(ctx, tx, a, id)
		if err != nil {
			return err
		}
		if !a.atLeast(platform.RoleManager) && deref(n.AuthorUserID) != a.UserID {
			return platform.Forbidden("role_required", "Only the note's author or a manager can change it.")
		}
		if n.Status != "open" {
			return platform.Conflict("note_not_open", "Only an open note can be changed")
		}
		if err := patchNoteRow(ctx, tx, id, p); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note was edited.", map[string]any{"note_id": id}); err != nil {
			return err
		}
		out, err = getNote(ctx, tx, id)
		return err
	})
	return out, err
}

// DeleteNote is DELETE /notes/:id (open notes only).
func (s *Service) DeleteNote(ctx context.Context, id uuid.UUID) error {
	a := actorFrom(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		n, _, err := s.noteFor(ctx, tx, a, id)
		if err != nil {
			return err
		}
		if !a.atLeast(platform.RoleManager) && deref(n.AuthorUserID) != a.UserID && a.Kind == platform.ActorUser {
			return platform.Forbidden("role_required", "Only the note's author or a manager can delete it.")
		}
		if n.Status != "open" {
			return platform.Conflict("note_not_open", "Only an open note can be changed")
		}
		if err := deleteNoteRow(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note was deleted.", map[string]any{"note_id": id, "deleted": true})
	})
}

// ResolveNote and ReopenNote are the §6.3 user moves (manager+).
func (s *Service) ResolveNote(ctx context.Context, id uuid.UUID) (Note, error) {
	return s.noteMove(ctx, id, "resolved", map[string]bool{"open": true, "fixed": true, "cant_do": true})
}

// ReopenNote moves resolved or fixed back to open, clearing its job.
func (s *Service) ReopenNote(ctx context.Context, id uuid.UUID) (Note, error) {
	return s.noteMove(ctx, id, "open", map[string]bool{"resolved": true, "fixed": true})
}

func (s *Service) noteMove(ctx context.Context, id uuid.UUID, to string, from map[string]bool) (Note, error) {
	a := actorFrom(ctx)
	if err := need(a, "edit.review"); err != nil {
		return Note{}, err
	}
	var out Note
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		n, _, err := s.noteFor(ctx, tx, a, id)
		if err != nil {
			return err
		}
		if !from[n.Status] {
			return platform.Conflict("note_move", fmt.Sprintf("A %s note can't become %s.", stageWord(n.Status), to))
		}
		if err := setNoteStatus(ctx, tx, id, to, nil, nil, to == "open", a.ref(), s.now()); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note is now "+to+".", map[string]any{"note_id": id, "status": to, "was": n.Status}); err != nil {
			return err
		}
		out, err = getNote(ctx, tx, id)
		return err
	})
	return out, err
}

// workerNoteMoves are the worker's §6.3 moves.
var workerNoteMoves = map[string]bool{"sent>fixing": true, "fixing>fixed": true, "sent>fixed": true, "sent>cant_do": true, "fixing>cant_do": true}

// WorkerNote is PATCH /fos-worker/studio/revisions/:id: only notes the
// worker's job carries (TestWorkerSeesOnlyJobNotes).
func (s *Service) WorkerNote(ctx context.Context, w Worker, id uuid.UUID, in RevisionPatch) (Note, error) {
	if in.Status == "cant_do" && strings.TrimSpace(in.Reason) == "" {
		return Note{}, platform.BadRequest("cant_do_reason", "Say in one line why it can't be done.")
	}
	var out Note
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		n, err := lockNote(ctx, tx, id)
		if err != nil {
			return err
		}
		if n.JobID == nil {
			return platform.NotFound()
		}
		j, err := getJob(ctx, tx, *n.JobID)
		if err != nil || j.TakenByWorkerID == nil || *j.TakenByWorkerID != w.ID {
			return platform.NotFound()
		}
		if !workerNoteMoves[n.Status+">"+in.Status] {
			return platform.Conflict("note_move", fmt.Sprintf("A %s note can't become %s.", stageWord(n.Status), stageWord(in.Status)))
		}
		var reason *string
		if in.Status == "cant_do" {
			reason = ptr(clip(strings.TrimSpace(in.Reason), 200))
		}
		if err := setNoteStatus(ctx, tx, id, in.Status, reason, nil, false, nil, s.now()); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "note.updated", "edit", n.EditID.String(), "A note is "+stageWord(in.Status)+".", map[string]any{"note_id": id, "status": in.Status}); err != nil {
			return err
		}
		out, err = getNote(ctx, tx, id)
		return err
	})
	return out, err
}

// WorkerEdit is PATCH /fos-worker/studio/edits/:id.
func (s *Service) WorkerEdit(ctx context.Context, id uuid.UUID, in WorkerEditPatch) (Edit, error) {
	if in.Progress != nil && (*in.Progress < 0 || *in.Progress > 1) {
		return Edit{}, platform.BadRequest("invalid_progress", "progress is 0 to 1.")
	}
	var out Edit
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, id)
		if err != nil {
			return err
		}
		if in.Name != nil && e.NameState == "final" && *in.Name != e.Name {
			return platform.Conflict("name_locked", "The name is final after the first approval")
		}
		if in.Stage != nil {
			if *in.Stage != "in_edit" {
				return platform.Conflict("stage_move", "only the user moves an edit to "+stageWord(*in.Stage))
			}
			if err := s.moveStage(ctx, tx, e, "in_edit", "worker"); err != nil {
				return err
			}
		}
		if err := setEditProgress(ctx, tx, id, in.Progress, in.Name); err != nil {
			return err
		}
		out, err = getEdit(ctx, tx, id)
		s.signEdit(&out)
		return err
	})
	return out, err
}

// ---- reads ----

// Files is GET /edits/:id/files.
func (s *Service) Files(ctx context.Context, id uuid.UUID) (FilesView, error) {
	a := actorFrom(ctx)
	out := FilesView{Clips: []FileRow{}}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := s.editFor(ctx, tx, a, id, false); err != nil {
			return err
		}
		var err error
		if out.Versions, err = s.versions(ctx, tx, id); err != nil {
			return err
		}
		clips, err := clipsForEdit(ctx, tx, id)
		if err != nil {
			return err
		}
		ws, _ := ScopeWS(ctx)
		for _, c := range clips {
			out.Clips = append(out.Clips, FileRow{ClipID: c.ID, ShootID: c.ShootID, Filename: c.Filename, Path: c.Path, DurationMS: c.DurationMS,
				SizeBytes: c.SizeBytes, Media: c.Media, URL: s.sign(clipKey(ws, c))})
		}
		return nil
	})
	return out, err
}

// Compare is GET /edits/:id/compare?a=&b=.
func (s *Service) Compare(ctx context.Context, id uuid.UUID, va, vb int) (CompareView, error) {
	a := actorFrom(ctx)
	out := CompareView{ResolvedBetween: []Note{}}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.editFor(ctx, tx, a, id, false)
		if err != nil {
			return err
		}
		if vb == 0 {
			vb = latestVersion(e)
		}
		if va == 0 {
			va = vb - 1
		}
		if va > vb {
			va, vb = vb, va
		}
		if v, err := s.version(ctx, tx, id, va); err == nil {
			out.A = &v
		}
		if v, err := s.version(ctx, tx, id, vb); err == nil {
			out.B = &v
		}
		out.ResolvedBetween, err = all[Note](ctx, tx, noteSelect+` WHERE edit_id = $1 AND version >= $2 AND version < $3
			AND status IN ('fixed', 'resolved') ORDER BY at_ms NULLS FIRST`, id, va, vb)
		return err
	})
	return out, err
}

// Timeline is GET /edits/:id/timeline.
func (s *Service) Timeline(ctx context.Context, id uuid.UUID) (Timeline, error) {
	a := actorFrom(ctx)
	out := Timeline{Events: []TimelineEvent{}}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := s.editFor(ctx, tx, a, id, false); err != nil {
			return err
		}
		var err error
		out.Events, err = all[TimelineEvent](ctx, tx, `
			SELECT created_at AS at, 'handoff' AS kind, actor_user_id AS actor, action AS summary, to_jsonb(h) AS data FROM fos_studio_handoffs h WHERE edit_id = $1
			UNION ALL SELECT created_at, 'version', NULL, 'v' || number || ' landed', jsonb_build_object('number', number) FROM fos_studio_versions WHERE edit_id = $1
			UNION ALL SELECT created_at, 'job', requested_by_id, kind || ' ' || status, jsonb_build_object('job_id', id, 'status', status, 'reason', reason) FROM fos_studio_jobs WHERE edit_id = $1
			UNION ALL SELECT created_at, 'note', author_user_id, left(body, 120), jsonb_build_object('note_id', id, 'status', status, 'at_ms', at_ms) FROM fos_studio_notes WHERE edit_id = $1
			UNION ALL SELECT created_at, 'action', actor_user_id, tool, jsonb_build_object('action_id', id, 'ok', ok, 'via', via) FROM fos_studio_actions
				WHERE targets @> jsonb_build_array(jsonb_build_object('kind', 'edit', 'id', $1::text))
			ORDER BY 1`, id)
		return err
	})
	return out, err
}

// ---- handlers ----

func (s *Service) hEdit(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.EditDetail(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hEditPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[EditPatch](c)
	if !ok {
		return
	}
	v, err := s.PatchEdit(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hFiles(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Files(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hCompare(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Compare(ctxOf(c), id, qint(c, "a", 0, 100000), qint(c, "b", 0, 100000))
	out(c, 200, v, err)
}

func (s *Service) hApprove(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[VersionBody](c)
	if !ok {
		return
	}
	v, err := s.Approve(ctxOf(c), id, in.Version)
	out(c, 200, v, err)
}

func (s *Service) hUnapprove(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Unapprove(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hSeen(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[VersionBody](c)
	if !ok {
		return
	}
	a := act(c)
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := s.editFor(ctx, tx, a, id, false); err != nil {
			return err
		}
		return markSeen(ctx, tx, id, in.Version, s.now())
	})
	out(c, http.StatusNoContent, nil, err)
}

func (s *Service) hMarkPosted(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[MarkPosted](c)
	if !ok {
		return
	}
	v, err := s.MarkPosted(ctxOf(c), id, in)
	out(c, 201, v, err)
}

func (s *Service) hPostPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PostPatch](c)
	if !ok {
		return
	}
	v, err := s.PatchPost(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hNoteAdd(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[NoteInput](c)
	if !ok {
		return
	}
	v, err := s.AddNote(ctxOf(c), id, in, "user")
	out(c, 201, v, err)
}

func (s *Service) hNotePatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[NotePatch](c)
	if !ok {
		return
	}
	v, err := s.PatchNote(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hNoteDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	out(c, http.StatusNoContent, nil, s.DeleteNote(ctxOf(c), id))
}

func (s *Service) hNoteResolve(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ResolveNote(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hNoteReopen(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.ReopenNote(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) hTimeline(c *gin.Context) {
	id, _ := pid(c, "id")
	v, err := s.Timeline(ctxOf(c), id)
	out(c, 200, v, err)
}

func (s *Service) wRevision(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[RevisionPatch](c)
	if !ok {
		return
	}
	v, err := s.WorkerNote(ctxOf(c), workerOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) wEditPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[WorkerEditPatch](c)
	if !ok {
		return
	}
	v, err := s.WorkerEdit(ctxOf(c), id, in)
	out(c, 200, v, err)
}
