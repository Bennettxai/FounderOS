package studio

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const postRunSelect = `SELECT id, edit_id, version, status, step, steps, caption, keyword, platforms, when_mode, due_at, dry, approval_id,
	idempotency_key, zernio_post_id, zernio_media_url, ig_url, fb_url, error, fix_note, created_by, created_at, finished_at FROM fos_studio_post_runs`

// askIfMaybeLive asks for a confirm when any earlier post of the video on one
// of platforms failed in a way that may have left it live. A run keeps that
// warning whatever happens to it next. Its platforms may have changed since,
// so a warned run counts for all of them, and a dry run in between hides nothing.
func (s *Service) askIfMaybeLive(ctx context.Context, tx pgx.Tx, edit uuid.UUID, platforms []string) error {
	type attempt struct {
		Error string `json:"error"`
	}
	failed, err := all[attempt](ctx, tx, `SELECT error FROM (
			SELECT may_be_live AS error, finished_at FROM fos_studio_post_runs WHERE edit_id = $1
			UNION ALL
			SELECT error, finished_at FROM fos_studio_member_publishes WHERE edit_id = $1 AND platform = ANY ($2) AND status = 'failed'
		) f WHERE error IS NOT NULL ORDER BY finished_at DESC`, edit, platforms)
	if err != nil {
		return err
	}
	for _, f := range failed {
		if mayBeLiveRe.MatchString(f.Error) {
			return confirmMaybeLive(f.Error)
		}
	}
	return nil
}

func confirmMaybeLive(reason string) error {
	return platform.ConfirmRequired("The last post may already be live, and posting again could put the video up twice. Check the account first. " + reason)
}

const openClaims = `SELECT count(*) FROM fos_studio_member_publishes WHERE edit_id = $1 AND platform = ANY ($2) AND status = 'claimed'`

func getPostRun(ctx context.Context, tx pgx.Tx, id uuid.UUID) (PostRun, error) {
	return one[PostRun](ctx, tx, postRunSelect+` WHERE id = $1`, id)
}

var keywordRe = regexp.MustCompile(`^[A-Za-z0-9]*$`)

func freshSteps() []PostStep {
	out := []PostStep{}
	for _, s := range []string{"review", "upload", "post", "verify"} {
		out = append(out, PostStep{Step: s, State: "waiting"})
	}
	return out
}

func (s *Service) zernioReady(ctx context.Context) error {
	if s.zernioFor(ctx).State(ctx) == string(platform.StateNotSetUp) {
		return platform.NotConfigured("Zernio", "/connections#zernio")
	}
	return nil
}

// CreatePostRun is POST /edits/:id/post-runs: the run plus its review
// approval (kind studio.post, class send, the exact payload). A user who
// confirms in the dialog decides the approval there (SPEC §6.10).
func (s *Service) CreatePostRun(ctx context.Context, editID uuid.UUID, in PostRunCreate) (PostRunCreated, error) {
	a := actorFrom(ctx)
	if err := s.zernioReady(ctx); err != nil {
		return PostRunCreated{}, err
	}
	caption := strings.TrimSpace(in.Caption)
	if caption == "" || len([]rune(caption)) > 2200 {
		return PostRunCreated{}, platform.BadRequest("caption_too_long", "A caption is 1 to 2,200 characters.")
	}
	if len(in.Keyword) > 40 || !keywordRe.MatchString(in.Keyword) {
		return PostRunCreated{}, platform.BadRequest("invalid_keyword", "The keyword is one word of letters and digits.")
	}
	hasIG := false
	for _, p := range in.Platforms {
		if p != "instagram" && p != "facebook" {
			return PostRunCreated{}, platform.BadRequest("invalid_platform", "Posting runs to Instagram and Facebook.")
		}
		if p == "instagram" {
			hasIG = true
		}
	}
	if !hasIG {
		return PostRunCreated{}, platform.BadRequest("instagram_required", "Instagram is required.")
	}
	if in.WhenMode == "" {
		in.WhenMode = "now"
	}
	if in.WhenMode != "now" && in.WhenMode != "planned" {
		return PostRunCreated{}, platform.BadRequest("invalid_when", "when_mode is now or planned.")
	}
	if in.Dry && !a.atLeast(platform.RoleAdmin) {
		return PostRunCreated{}, platform.Forbidden("role_required", "Only an admin can dry-run a post.")
	}
	accounts, err := s.zernioFor(ctx).Accounts(ctx)
	if err != nil {
		return PostRunCreated{}, err
	}
	ids := map[string]string{}
	for _, p := range in.Platforms {
		if accounts[p].ID == "" {
			return PostRunCreated{}, platform.Conflict("zernio_account_missing", strings.Title(p)+" has no connected Zernio account")
		}
		ids[p] = accounts[p].ID
	}
	ws, _ := ScopeWS(ctx)
	var pr PostRun
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := lockEdit(ctx, tx, editID)
		if err != nil {
			return err
		}
		if n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_post_runs WHERE edit_id = $1 AND status IN ('queued', 'review', 'running')`, editID); n > 0 {
			return platform.Conflict("post_open_run", "this video is already being posted")
		}
		if n, _ := scalar[int](ctx, tx, openClaims, editID, in.Platforms); n > 0 {
			return platform.Conflict("post_open_run", "this video is already being posted")
		}
		if e.Stage != "approved" {
			return platform.Conflict("post_not_approved", "approve the video first")
		}
		v := deref(e.ApprovedVersion)
		if _, err := s.version(ctx, tx, editID, v); v == 0 || err != nil {
			return platform.Conflict("post_no_file", "this video has no finished file yet")
		}
		for _, p := range in.Platforms {
			if n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1 AND platform = $2`, editID, p); n > 0 {
				return platform.Conflict("post_already_posted", "this video is already up on "+strings.Title(p))
			}
		}
		if !in.PostAgain {
			if err := s.askIfMaybeLive(ctx, tx, editID, in.Platforms); err != nil {
				return err
			}
		}
		if e.SetAside {
			return platform.Conflict("post_superseded", "this video was set aside")
		}
		st, _ := s.SettingsNow(ctx, tx)
		var due *time.Time
		if in.WhenMode == "planned" {
			loc, err := time.LoadLocation(st.Timezone)
			if err != nil {
				loc = time.UTC
			}
			type ent struct {
				Day  string  `json:"day"`
				Time *string `json:"time"`
			}
			en, ok, _ := maybe[ent](ctx, tx, `SELECT day::text AS day, time::text AS time FROM fos_studio_entries WHERE edit_id = $1`, editID)
			if !ok {
				return platform.Conflict("post_not_planned", "Place the video on the calendar to plan its post.")
			}
			at := "12:00:00"
			if en.Time != nil {
				at = *en.Time
			}
			t, err := time.ParseInLocation("2006-01-02 15:04:05", en.Day+" "+at[:8], loc)
			if err != nil {
				return platform.BadRequest("invalid_time", "The calendar time isn't readable.")
			}
			due = &t
		}
		key := fmt.Sprintf("fos-post:%s:v%d", editID, v)
		var kw *string
		if in.Keyword != "" {
			kw = &in.Keyword
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO fos_studio_post_runs (workspace_id, edit_id, version, status, steps, caption, keyword, platforms, when_mode, due_at, dry, idempotency_key, created_by)
			VALUES ($1, $2, $3, 'review', $4, $5, $6, $7, $8, $9, $10, $11, $12)
			ON CONFLICT (workspace_id, idempotency_key) DO UPDATE SET status = 'review', step = 1, steps = EXCLUDED.steps, caption = EXCLUDED.caption,
				keyword = EXCLUDED.keyword, platforms = EXCLUDED.platforms, when_mode = EXCLUDED.when_mode, due_at = EXCLUDED.due_at, dry = EXCLUDED.dry,
				error = NULL, fix_note = NULL, finished_at = NULL, zernio_post_id = NULL, zernio_media_url = NULL WHERE fos_studio_post_runs.status IN ('cancelled', 'failed')
			RETURNING id`, ws, editID, v, jsonOf(freshSteps()), caption, kw, in.Platforms, in.WhenMode, due, in.Dry, key, a.UserID).Scan(&id)
		if err != nil {
			if err == pgx.ErrNoRows {
				return platform.Conflict("post_open_run", "this video is already being posted")
			}
			return mapPgErr(err)
		}
		pr, err = getPostRun(ctx, tx, id)
		return err
	})
	if err != nil {
		return PostRunCreated{}, err
	}
	req := platform.ApprovalRequest{Kind: kindPost, SubjectKind: "post_run", SubjectID: pr.ID.String(), Summary: "Post " + clip(caption, 80) + " to " + strings.Join(in.Platforms, " and "),
		Payload: map[string]any{"post_run_id": pr.ID, "edit_id": editID, "version": pr.Version, "caption": caption, "keyword": in.Keyword, "platforms": in.Platforms,
			"accounts": ids, "when": in.WhenMode, "due_at": pr.DueAt, "dry": in.Dry}, Href: "/studio/videos/" + editID.String()}
	var ap platform.Approval
	if in.Confirm && a.Kind == platform.ActorUser {
		ap, err = s.d.Approvals.Direct(ctx, req)
	} else {
		ap, err = s.d.Approvals.Request(ctx, req)
	}
	if err != nil {
		return PostRunCreated{}, err
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET approval_id = $2 WHERE id = $1`, pr.ID, ap.ID); err != nil {
			return err
		}
		var err error
		pr, err = getPostRun(ctx, tx, pr.ID)
		return err
	})
	return PostRunCreated{PostRun: pr, ApprovalID: ap.ID}, nil
}

// execPost is the studio.post executor: Your review passed; Uploading,
// Posting, Verifying run now (the sweep keeps verifying until Zernio settles the post).
func (s *Service) execPost(ctx context.Context, ap platform.Approval) (any, error) {
	id, err := payloadID(ap, "post_run_id")
	if err != nil {
		return nil, err
	}
	pr, err := s.runPost(ctx, id, true)
	return map[string]any{"post_run_id": id, "status": pr.Status}, err
}

func (s *Service) setStep(ctx context.Context, id uuid.UUID, steps []PostStep, i int, state string, note, link *string) []PostStep {
	now := s.now()
	steps[i].State, steps[i].Note, steps[i].Link = state, note, link
	if state == "running" {
		steps[i].StartedAt = &now
	} else {
		steps[i].FinishedAt = &now
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET steps = $2, step = $3 WHERE id = $1`, id, jsonOf(steps), i+1)
		if err == nil {
			err = s.event(ctx, tx, "post_run.step", "post_run", id.String(), fmt.Sprintf("Post step %s: %s.", steps[i].Step, state), map[string]any{"post_run_id": id, "step": steps[i].Step, "state": state})
		}
		return err
	})
	return steps
}

// failPost ends an open run, or gives a failed one its newest reason. A run
// that was posted meanwhile stays posted.
func (s *Service) failPost(ctx context.Context, id uuid.UUID, steps []PostStep, i int, err error) (PostRun, error) {
	msg := platform.AsError(err).Message
	var pr PostRun
	failed := false
	if e := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, e := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'failed', error = left($2, 1000), finished_at = $3,
			may_be_live = CASE WHEN $4 THEN left($2, 1000) ELSE may_be_live END WHERE id = $1 AND status IN ('queued', 'running', 'failed')`, id, msg, s.now(), mayBeLiveRe.MatchString(msg))
		if e != nil {
			return e
		}
		failed = tag.RowsAffected() > 0
		pr, e = getPostRun(ctx, tx, id)
		return e
	}); e != nil || !failed {
		return pr, e
	}
	pr.Steps = s.setStep(ctx, id, steps, i, "failed", &msg, nil)
	pr.Step = i + 1
	return pr, err
}

// runPost runs the steps from the first one not done. A retry restarts from
// the failed step, and the idempotency key finds a post already made.
func (s *Service) runPost(ctx context.Context, id uuid.UUID, approved bool) (PostRun, error) {
	ctx = context.WithoutCancel(ctx) // a closed browser tab must not stop a post halfway
	var pr PostRun
	var v Version
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if pr, err = getPostRun(ctx, tx, id); err != nil {
			return err
		}
		if pr.Status == "posted" || pr.Status == "cancelled" {
			return nil
		}
		row, err := one[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, pr.EditID, pr.Version)
		if err != nil {
			return platform.Conflict("post_no_file", "this video has no finished file yet")
		}
		v = row
		_, err = tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'running', error = NULL WHERE id = $1`, id)
		return err
	}); err != nil || pr.Status == "posted" || pr.Status == "cancelled" {
		return pr, err
	}
	steps := pr.Steps
	if len(steps) != 4 {
		steps = freshSteps()
	}
	if approved && steps[0].State != "done" {
		steps = s.setStep(ctx, id, steps, 0, "done", nil, nil)
	}
	if steps[1].State != "done" {
		steps = s.setStep(ctx, id, steps, 1, "running", nil, nil)
		if pr.Dry {
			steps = s.setStep(ctx, id, steps, 1, "skipped", ptr("Dry run: nothing uploaded"), nil)
		} else {
			st := s.store()
			rc, obj, err := st.Get(ctx, v.VideoKey, nil)
			if err != nil {
				return s.failPost(ctx, id, steps, 1, storageErr(err))
			}
			media, err := s.zernioFor(ctx).Upload(ctx, ZernioFile{Name: fmt.Sprintf("%s-v%d.mp4", pr.EditID, pr.Version), ContentType: "video/mp4", Size: obj.Size, Body: rc})
			rc.Close()
			if err != nil {
				return s.failPost(ctx, id, steps, 1, err)
			}
			if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET zernio_media_url = $2 WHERE id = $1`, id, media)
				return err
			}); err != nil {
				return s.failPost(ctx, id, steps, 1, err)
			}
			pr.ZernioMediaURL = &media
			steps = s.setStep(ctx, id, steps, 1, "done", nil, &media)
		}
	}
	if steps[2].State != "done" {
		steps = s.setStep(ctx, id, steps, 2, "running", nil, nil)
		var postID string
		if pr.Dry {
			postID = "dry-run"
		} else {
			accounts, err := s.zernioFor(ctx).Accounts(ctx)
			if err != nil {
				return s.failPost(ctx, id, steps, 2, err)
			}
			acc := map[string]string{}
			for _, p := range pr.Platforms {
				if accounts[p].ID == "" {
					return s.failPost(ctx, id, steps, 2, platform.Conflict("zernio_account_missing", strings.Title(p)+" has no connected Zernio account"))
				}
				acc[p] = accounts[p].ID
			}
			in := ZernioPostInput{Caption: pr.Caption, MediaURL: deref(pr.ZernioMediaURL), Accounts: acc, Platforms: pr.Platforms}
			if pr.WhenMode == "planned" && pr.DueAt != nil {
				in.ScheduledFor, in.Timezone = pr.DueAt.UTC().Format(time.RFC3339), "UTC"
			}
			postID, err = s.zernioFor(ctx).CreatePost(ctx, postKey(pr), in)
			if err != nil && !zernioRefused(err) {
				// The post may have been made: recoverRun looks for it.
				s.d.Log.Warn("studio: post create", "post_run", id, "err", err)
				pr.Status, pr.Steps = "running", steps
				return pr, nil
			}
			if err != nil {
				return s.failPost(ctx, id, steps, 2, err)
			}
		}
		if err := s.postMade(ctx, id, steps, postID); err != nil {
			return pr, err
		}
	}
	return s.verifyPost(ctx, id)
}

// postKey names the post of one attempt at Zernio. A new run of the same
// version uploads again, so it never finds the post of the run before it.
func postKey(pr PostRun) string {
	sum := sha256.Sum256([]byte(deref(pr.ZernioMediaURL)))
	return pr.IdempotencyKey + ":" + hex.EncodeToString(sum[:8])
}

// postMade records the post a run made, and ends its post step.
func (s *Service) postMade(ctx context.Context, id uuid.UUID, steps []PostStep, postID string) error {
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET zernio_post_id = $2, verify_until = $3 WHERE id = $1`, id, postID, s.now().Add(20*time.Minute))
		return err
	}); err != nil {
		return err
	}
	link := "dry-run://" + id.String()
	s.setStep(ctx, id, steps, 2, "done", nil, &link)
	return nil
}

// quietFor is how long a run has gone without starting or ending a step, and
// the step it was on.
func (s *Service) quietFor(pr PostRun) (step int, quiet time.Duration) {
	step, since := 1, pr.CreatedAt
	for j, st := range pr.Steps {
		for _, at := range []*time.Time{st.StartedAt, st.FinishedAt} {
			if at != nil && at.After(since) {
				step, since = max(j, 1), *at
			}
		}
	}
	return step, s.now().Sub(since)
}

// noteLocked shows on an open run that Zernio can't be read until someone
// fixes the connection, and takes it off when it can. The run stays open: its
// post may still go up, and nothing else can post with that key.
func (s *Service) noteLocked(ctx context.Context, pr PostRun, err error) {
	var note *string
	if zernioLocked(err) {
		note = ptr("Waiting for Zernio: " + platform.AsError(err).Message)
	}
	if deref(note) == deref(pr.Error) {
		return
	}
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET error = left($2, 1000) WHERE id = $1 AND status = 'running'`, pr.ID, note)
		return err
	})
}

// recoverRun picks up a run that stopped before it knew its post: the answer
// was lost, or the server went away. It follows the post when Zernio has it,
// and fails the run, ready for Retry, when it doesn't.
func (s *Service) recoverRun(ctx context.Context, pr PostRun) error {
	i, quiet := s.quietFor(pr)
	if len(pr.Steps) != 4 || quiet < zernioAnswerGrace || (pr.Steps[2].State != "running" && quiet < MemberClaimStale) {
		return nil
	}
	postID := ""
	if pr.ZernioMediaURL != nil {
		var err error
		postID, err = s.zernioFor(ctx).FindPost(ctx, postKey(pr))
		s.noteLocked(ctx, pr, err)
		if err != nil {
			return err
		}
	}
	if postID == "" {
		_, _ = s.failPost(ctx, pr.ID, pr.Steps, i, platform.UpstreamFailed("Zernio", errors.New("the post never got there, so nothing went up")))
		return nil
	}
	if err := s.postMade(ctx, pr.ID, pr.Steps, postID); err != nil {
		return err
	}
	_, err := s.verifyPost(ctx, pr.ID)
	return err
}

// retryPost is Retry. It asks Zernio how the post stands before it touches the
// run, so a run it can't ask about keeps its reason. A post Zernio has is sent
// again there, only on the platforms where it failed; anything else picks up
// at the failed step.
func (s *Service) retryPost(ctx context.Context, pr PostRun, confirm bool) (PostRun, error) {
	ctx = context.WithoutCancel(ctx)
	z := s.zernioFor(ctx)
	resend := false
	if !pr.Dry {
		if pr.ZernioPostID == nil && pr.ZernioMediaURL != nil {
			id, err := z.FindPost(ctx, postKey(pr))
			if err != nil {
				return PostRun{}, err
			}
			pr.ZernioPostID = nilIfBlank(id)
		}
		if pr.ZernioPostID != nil {
			st, err := z.GetPost(ctx, *pr.ZernioPostID)
			if err != nil {
				return PostRun{}, err
			}
			_, _, failed := st.settled(pr.Platforms)
			resend = failed != nil
			if resend && !confirm && mayBeLiveRe.MatchString(platform.AsError(failed).Message) {
				return PostRun{}, confirmMaybeLive(platform.AsError(failed).Message)
			}
		}
	}
	ask := !confirm && !pr.Dry && (resend || pr.ZernioPostID == nil)
	pr, err := s.takeRetry(ctx, pr, ask)
	if err != nil {
		return PostRun{}, err
	}
	if !resend {
		return s.runPost(ctx, pr.ID, false)
	}
	err = z.RetryPost(ctx, *pr.ZernioPostID)
	if zernioRefused(err) {
		return s.failPost(ctx, pr.ID, pr.Steps, 3, err)
	}
	if err != nil {
		// Zernio may take it yet: the step waits, so the sweep gives it time.
		s.d.Log.Warn("studio: post retry", "post_run", pr.ID, "err", err)
		return pr, nil
	}
	pr.Steps = s.setStep(ctx, pr.ID, pr.Steps, 3, "running", nil, nil)
	return pr, nil
}

// takeRetry opens a failed run again, unless the video went up, or is going
// up, some other way since it failed. Its next step waits from now on: the
// sweep leaves a run that is about to move alone. ask is false once someone
// confirmed, or when nothing is sent again.
func (s *Service) takeRetry(ctx context.Context, pr PostRun, ask bool) (PostRun, error) {
	now := s.now()
	steps := pr.Steps
	for i := range steps {
		if i == 2 && pr.ZernioPostID != nil && steps[i].State != "done" {
			steps[i].State, steps[i].Note, steps[i].FinishedAt = "done", nil, &now
		}
		if steps[i].State != "done" && steps[i].State != "skipped" {
			steps[i].State, steps[i].Note, steps[i].StartedAt, steps[i].FinishedAt = "waiting", nil, &now, nil
			break
		}
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := lockEdit(ctx, tx, pr.EditID); err != nil {
			return err
		}
		if n, err := scalar[int](ctx, tx, openClaims, pr.EditID, pr.Platforms); err != nil || n > 0 {
			if err != nil {
				return err
			}
			return platform.Conflict("post_open_run", "this video is already being posted")
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1 AND platform = ANY ($2) AND (zernio_post_id IS NULL OR zernio_post_id IS DISTINCT FROM $3)`, pr.EditID, pr.Platforms, pr.ZernioPostID)
		if err != nil {
			return err
		}
		if n > 0 && !pr.Dry {
			return platform.Conflict("post_already_posted", "this video is already up")
		}
		if ask {
			if err := s.askIfMaybeLive(ctx, tx, pr.EditID, pr.Platforms); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'running', error = NULL, finished_at = NULL, zernio_post_id = $2, steps = $3 WHERE id = $1 AND status = 'failed'`, pr.ID, pr.ZernioPostID, jsonOf(steps))
		if isUnique(err, "uq_fos_studio_post_runs_open") {
			return platform.Conflict("post_open_run", "this video is already being posted")
		}
		if err == nil && tag.RowsAffected() == 0 {
			return platform.Conflict("post_run_state", "Only a failed post run can be retried.")
		}
		if err != nil {
			return err
		}
		pr, err = getPostRun(ctx, tx, pr.ID)
		return err
	})
	return pr, err
}

// verifyPost asks GET /posts/:id once. Up everywhere writes the posts rows
// and moves the edit to posted; a platform that failed fails the run with its
// reason, and keeps a row for the ones that are up; anything else waits for
// the next sweep.
func (s *Service) verifyPost(ctx context.Context, id uuid.UUID) (PostRun, error) {
	var pr PostRun
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		pr, err = getPostRun(ctx, tx, id)
		return err
	}); err != nil {
		return pr, err
	}
	steps := pr.Steps
	if steps[3].State != "running" {
		steps = s.setStep(ctx, id, steps, 3, "running", nil, nil)
	}
	urls, up := map[string]string{}, pr.Platforms
	if pr.Dry {
		for _, p := range pr.Platforms {
			urls[p] = "https://example.invalid/dry-run/" + p
		}
	} else {
		st, err := s.zernioFor(ctx).GetPost(ctx, deref(pr.ZernioPostID))
		if zernioGone(err) {
			return s.failPost(ctx, id, steps, 3, postGone(err))
		}
		s.noteLocked(ctx, pr, err)
		if err != nil {
			s.d.Log.Warn("studio: post verify", "post_run", id, "err", err)
			return pr, nil
		}
		var done bool
		up, done, err = st.settled(pr.Platforms)
		if !done {
			return pr, nil
		}
		urls = st.urls()
		if err != nil {
			if e := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return s.recordPosts(ctx, tx, pr, up, urls) }); e != nil {
				return pr, e
			}
			return s.failPost(ctx, id, steps, 3, err)
		}
	}
	ws, _ := ScopeWS(ctx)
	posted := false
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'posted', error = NULL, ig_url = $2, fb_url = $3, finished_at = $4 WHERE id = $1 AND status = 'running'`,
			id, nilIfBlank(urls["instagram"]), nilIfBlank(urls["facebook"]), s.now())
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		posted = true
		if pr.Dry {
			return nil
		}
		if err := s.recordPosts(ctx, tx, pr, up, urls); err != nil {
			return err
		}
		e, err := lockEdit(ctx, tx, pr.EditID)
		if err != nil {
			return err
		}
		if e.Stage == "approved" {
			if err := s.moveStage(ctx, tx, e, "posted", "go"); err != nil {
				return err
			}
		}
		return insertHandoff(ctx, tx, ws, &pr.EditID, nil, "posted", deref(pr.CreatedBy), &pr.Version, nil)
	})
	if err != nil {
		return pr, err
	}
	if posted {
		link := urls["instagram"]
		s.setStep(ctx, id, steps, 3, "done", nil, &link)
	}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		pr, err = getPostRun(ctx, tx, id)
		return err
	})
	return pr, err
}

// recordPosts writes a posts row for each platform a run's post is up on,
// once: a run that failed on one platform already has the other's.
func (s *Service) recordPosts(ctx context.Context, tx pgx.Tx, pr PostRun, up []string, urls map[string]string) error {
	ws, _ := ScopeWS(ctx)
	if _, err := lockEdit(ctx, tx, pr.EditID); err != nil {
		return err
	}
	for _, p := range up {
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1 AND platform = $2 AND zernio_post_id = $3`, pr.EditID, p, pr.ZernioPostID)
		if err != nil {
			return err
		}
		if n > 0 {
			continue
		}
		u := urls[p]
		var link *string
		if strings.HasPrefix(u, "https://") {
			link = &u
		}
		if _, err := insertPost(ctx, tx, ws, pr.EditID, p, "main", "main", link, s.now().Format("2006-01-02"), "post_run", pr.ZernioPostID, pr.CreatedBy); err != nil {
			return err
		}
	}
	return nil
}

// postRunsOnce is the sweep's part: reviews rejected or expired become
// cancelled (Reject stores the fix note), and posting runs keep verifying.
func (s *Service) postRunsOnce(ctx context.Context) error {
	var open []PostRun
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		open, err = all[PostRun](ctx, tx, postRunSelect+` WHERE status IN ('review', 'running')`)
		return err
	}); err != nil {
		return err
	}
	for _, pr := range open {
		if pr.Status == "review" && pr.ApprovalID != nil {
			ap, err := s.d.Approvals.Get(ctx, *pr.ApprovalID)
			if err == nil && (ap.Status == platform.ApprovalRejected || ap.Status == platform.ApprovalExpired || ap.Status == platform.ApprovalCancelled) {
				_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
					_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'cancelled', fix_note = $2, finished_at = $3 WHERE id = $1`, pr.ID, ap.Reason, s.now())
					return err
				})
			}
			continue
		}
		if pr.Status == "running" && pr.ZernioPostID == nil && !pr.Dry {
			if err := s.recoverRun(ctx, pr); err != nil {
				s.d.Log.Warn("studio: post recover", "post_run", pr.ID, "err", err)
			}
		}
		if pr.Status == "running" && pr.ZernioPostID != nil {
			if _, quiet := s.quietFor(pr); len(pr.Steps) == 4 && pr.Steps[3].State == "waiting" && quiet < zernioAnswerGrace {
				continue // a retry is on its way to Zernio, which still has the old failure
			}
			if _, err := s.verifyPost(ctx, pr.ID); err != nil {
				s.d.Log.Warn("studio: post verify", "post_run", pr.ID, "err", err)
			}
		}
	}
	return nil
}

// ---- member publish (§6.10) ----

var urlRe = regexp.MustCompile(`(?i)\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/[^\s]*)?`)

func linkHostsAllowed(caption string, hosts []string) (string, bool) {
	for _, m := range urlRe.FindAllStringSubmatch(caption, -1) {
		h := strings.ToLower(m[1])
		ok := false
		for _, a := range hosts {
			if h == a || strings.HasSuffix(h, "."+a) {
				ok = true
			}
		}
		if !ok {
			return h, false
		}
	}
	return "", true
}

func (s *Service) memberEdit(ctx context.Context, tx pgx.Tx, a actor, id uuid.UUID) (Edit, error) {
	e, err := s.editFor(ctx, tx, a, id, true)
	if err != nil {
		return e, err
	}
	if e.Stage != "approved" {
		return e, platform.Conflict("post_not_approved", "approve the video first")
	}
	if a.member() && e.Handoff != "team" {
		return e, platform.Forbidden("role_required", "Only your own team edits can be published.")
	}
	return e, nil
}

func (s *Service) usedLimits(ctx context.Context, tx pgx.Tx, user string) (int, int, error) {
	now := s.now()
	h, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_member_publishes WHERE actor_user_id = $1 AND created_at > $2 AND status <> 'failed'`, user, now.Add(-time.Hour))
	if err != nil {
		return 0, 0, err
	}
	d, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_member_publishes WHERE actor_user_id = $1 AND created_at > $2 AND status <> 'failed'`, user, now.Add(-24*time.Hour))
	return h, d, err
}

// PublishPreview names the Zernio accounts and the limits used.
func (s *Service) PublishPreview(ctx context.Context, id uuid.UUID, platforms []string) (PublishPreview, error) {
	a := actorFrom(ctx)
	var out PublishPreview
	out.Accounts = map[string]ZernioAccount{}
	if err := s.zernioReady(ctx); err != nil {
		return out, err
	}
	acc, err := s.zernioFor(ctx).Accounts(ctx)
	if err != nil {
		return out, err
	}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := s.memberEdit(ctx, tx, a, id); err != nil {
			return err
		}
		for _, p := range platforms {
			if (p != "instagram" && p != "facebook") || acc[p].ID == "" {
				return platform.Conflict("zernio_account_missing", strings.Title(p)+" has no connected Zernio account")
			}
			out.Accounts[p] = acc[p]
		}
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		out.Limits.Hour, out.Limits.Day = st.MemberPostsPerHour, st.MemberPostsPerDay
		out.Used.Hour, out.Used.Day, err = s.usedLimits(ctx, tx, a.UserID)
		return err
	})
	return out, err
}

// Publish is POST /edits/:id/publish: confirm exactly the previewed
// accounts; limits; link hosts; one claim per video per platform.
func (s *Service) Publish(ctx context.Context, id uuid.UUID, in PublishBody) (PublishResult, error) {
	a := actorFrom(ctx)
	out := PublishResult{Publishes: []MemberPublish{}}
	if len([]rune(in.Caption)) > 2200 || strings.TrimSpace(in.Caption) == "" {
		return out, platform.BadRequest("caption_too_long", "A caption is 1 to 2,200 characters.")
	}
	prev, err := s.PublishPreview(ctx, id, in.Platforms)
	if err != nil {
		return out, err
	}
	for p, acc := range prev.Accounts {
		if in.ConfirmedAccounts[p] != acc.ID {
			return out, platform.Conflict("accounts_changed", "The connected accounts changed since the preview. Preview again.")
		}
	}
	ws, _ := ScopeWS(ctx)
	sum := sha256.Sum256([]byte(in.Caption))
	claims := []uuid.UUID{}
	var v Version
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		e, err := s.memberEdit(ctx, tx, a, id)
		if err != nil {
			return err
		}
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		if host, ok := linkHostsAllowed(in.Caption, st.MemberLinkHosts); !ok {
			return platform.BadRequest("link_not_allowed", host+" isn't an allowed link host.")
		}
		h, d, err := s.usedLimits(ctx, tx, a.UserID)
		if err != nil {
			return err
		}
		if h+len(in.Platforms) > st.MemberPostsPerHour {
			return platform.Conflict("member_rate_hour", fmt.Sprintf("That's over %d posts this hour.", st.MemberPostsPerHour))
		}
		if d+len(in.Platforms) > st.MemberPostsPerDay {
			return platform.Conflict("member_rate_day", fmt.Sprintf("That's over %d posts today.", st.MemberPostsPerDay))
		}
		if n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_post_runs WHERE edit_id = $1 AND platforms && $2 AND status IN ('queued', 'review', 'running')`, id, in.Platforms); err != nil || n > 0 {
			if err != nil {
				return err
			}
			return platform.Conflict("post_open_run", "this video is already being posted")
		}
		for _, p := range in.Platforms {
			if n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1 AND platform = $2`, id, p); err != nil || n > 0 {
				if err != nil {
					return err
				}
				return platform.Conflict("already_published", "This video is already published on "+p+".")
			}
		}
		if !in.Confirm {
			if err := s.askIfMaybeLive(ctx, tx, id, in.Platforms); err != nil {
				return err
			}
		}
		if v, err = one[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, id, deref(e.ApprovedVersion)); err != nil {
			return platform.Conflict("post_no_file", "this video has no finished file yet")
		}
		for _, p := range in.Platforms {
			var cid uuid.UUID
			err := tx.QueryRow(ctx, `INSERT INTO fos_studio_member_publishes (workspace_id, edit_id, platform, actor_user_id, caption_sha) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
				ws, id, p, a.UserID, hex.EncodeToString(sum[:])).Scan(&cid)
			if isUnique(err, "") {
				return platform.Conflict("already_published", "This video is already published on "+p+".")
			}
			if err != nil {
				return mapPgErr(err)
			}
			claims = append(claims, cid)
		}
		return nil
	})
	if err != nil {
		return out, err
	}
	ctx = context.WithoutCancel(ctx) // the claims are taken: a closed browser tab must not strand them
	_, _ = s.d.Approvals.Direct(ctx, platform.ApprovalRequest{Kind: kindDirect[platform.ClassSend], SubjectKind: "edit", SubjectID: id.String(),
		Summary: "Member publish to " + strings.Join(in.Platforms, ", "), Statement: "Confirmed in the dialog", Payload: map[string]any{"edit_id": id, "platforms": in.Platforms, "accounts": in.ConfirmedAccounts}})
	for i, p := range in.Platforms {
		mp, err := s.sendPublish(ctx, claims[i], id, p, v, in)
		if err != nil {
			return out, err
		}
		out.Publishes = append(out.Publishes, mp)
	}
	return out, nil
}

const memberPublishSelect = `SELECT id, edit_id, platform, actor_user_id, status, zernio_post_id, url, error, created_at, finished_at FROM fos_studio_member_publishes`

// sendPublish uploads the video and posts it on one platform. Zernio
// publishes after it answers, so the claim stays open until settlePublish
// (now, then the sweep) reads that the post is up or failed.
func (s *Service) sendPublish(ctx context.Context, claim, edit uuid.UUID, p string, v Version, in PublishBody) (MemberPublish, error) {
	z := s.zernioFor(ctx)
	// Platforms go one after the other, so a claim's 20 min start here.
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET created_at = $2 WHERE id = $1`, claim, s.now())
		return err
	}); err != nil {
		return MemberPublish{}, err
	}
	rc, obj, err := s.store().Get(ctx, v.VideoKey, nil)
	if err != nil {
		return s.closePublish(ctx, claim, "", storageErr(err))
	}
	media, err := z.Upload(ctx, ZernioFile{Name: fmt.Sprintf("%s-%s.mp4", edit, p), ContentType: "video/mp4", Size: obj.Size, Body: rc})
	rc.Close()
	if err != nil {
		return s.closePublish(ctx, claim, "", err)
	}
	postID, err := z.CreatePost(ctx, memberKey(claim), ZernioPostInput{Caption: in.Caption, MediaURL: media, Accounts: map[string]string{p: in.ConfirmedAccounts[p]}, Platforms: []string{p}})
	if zernioRefused(err) {
		return s.closePublish(ctx, claim, "", err)
	}
	if err != nil {
		// The post may have been made: the sweep looks for it.
		s.d.Log.Warn("studio: member publish create", "publish", claim, "err", err)
	}
	mp, terr := s.claimPosted(ctx, claim, postID)
	if terr != nil || err != nil {
		return mp, terr
	}
	return s.settlePublish(ctx, mp)
}

// memberKey names a claim's post at Zernio: a later claim makes its own.
func memberKey(claim uuid.UUID) string { return "fos-member:" + claim.String() }

// claimPosted keeps the id of the post a claim made ("" when not known yet).
func (s *Service) claimPosted(ctx context.Context, claim uuid.UUID, postID string) (MemberPublish, error) {
	var mp MemberPublish
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET zernio_post_id = nullif($2, '') WHERE id = $1`, claim, postID); err != nil {
			return err
		}
		var err error
		mp, err = one[MemberPublish](ctx, tx, memberPublishSelect+` WHERE id = $1`, claim)
		return err
	})
	return mp, err
}

// settlePublish asks Zernio once how a claim's post went.
func (s *Service) settlePublish(ctx context.Context, mp MemberPublish) (MemberPublish, error) {
	st, err := s.zernioFor(ctx).GetPost(ctx, deref(mp.ZernioPostID))
	if zernioGone(err) {
		return s.closePublish(ctx, mp.ID, "", postGone(err))
	}
	if err != nil {
		s.d.Log.Warn("studio: member publish verify", "publish", mp.ID, "err", err)
		return mp, nil
	}
	_, done, err := st.settled([]string{mp.Platform})
	if !done {
		return mp, nil
	}
	return s.closePublish(ctx, mp.ID, st.urls()[mp.Platform], err)
}

// closePublish ends an open claim: posted, with its posts row and the edit
// moved on, or failed with the reason, which frees the video to publish again.
func (s *Service) closePublish(ctx context.Context, claim uuid.UUID, url string, failed error) (MemberPublish, error) {
	ws, _ := ScopeWS(ctx)
	status := "posted"
	var errText, up *string
	if failed != nil {
		status, errText = "failed", ptr(platform.AsError(failed).Message)
	}
	if strings.HasPrefix(url, "https://") {
		up = &url
	}
	var mp MemberPublish
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		// The edit is locked first, as Publish does.
		cur, err := one[MemberPublish](ctx, tx, memberPublishSelect+` WHERE id = $1`, claim)
		if err != nil {
			return err
		}
		e, err := lockEdit(ctx, tx, cur.EditID)
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET status = $2, url = $3, error = $4, finished_at = $5 WHERE id = $1 AND status = 'claimed'`, claim, status, up, errText, s.now())
		if err != nil {
			return err
		}
		if mp, err = one[MemberPublish](ctx, tx, memberPublishSelect+` WHERE id = $1`, claim); err != nil || tag.RowsAffected() == 0 {
			return err
		}
		if failed != nil {
			return s.event(ctx, tx, "post_run.step", "edit", mp.EditID.String(), "Publishing to "+mp.Platform+" failed: "+clip(*errText, 200), map[string]any{"edit_id": mp.EditID, "platform": mp.Platform, "state": "failed"})
		}
		if _, err := insertPost(ctx, tx, ws, mp.EditID, mp.Platform, "main", "main", up, s.now().Format("2006-01-02"), "member", mp.ZernioPostID, &mp.ActorUserID); err != nil {
			return err
		}
		if e.Stage == "approved" {
			return s.moveStage(ctx, tx, e, "posted", "go")
		}
		return nil
	})
	return mp, err
}

// publishesOnce is the sweep's part of member publish: it settles the claims
// Zernio is still publishing, and looks for the post of a claim over 20 min
// old that never learned of one. Only a claim with no post at Zernio goes
// stale: failing any other would let the video go up twice.
func (s *Service) publishesOnce(ctx context.Context) error {
	var open []MemberPublish
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		open, err = all[MemberPublish](ctx, tx, memberPublishSelect+` WHERE status = 'claimed' AND (zernio_post_id IS NOT NULL OR created_at < $1)`, s.now().Add(-MemberClaimStale))
		return err
	}); err != nil {
		return err
	}
	for _, mp := range open {
		if err := s.followClaim(ctx, mp); err != nil {
			s.d.Log.Warn("studio: member publish settle", "publish", mp.ID, "err", err)
		}
	}
	return nil
}

func (s *Service) followClaim(ctx context.Context, mp MemberPublish) error {
	if mp.ZernioPostID == nil {
		postID, err := s.zernioFor(ctx).FindPost(ctx, memberKey(mp.ID))
		if err != nil {
			return err
		}
		if postID == "" {
			return s.staleClaim(ctx, mp.ID)
		}
		if mp, err = s.claimPosted(ctx, mp.ID, postID); err != nil {
			return err
		}
	}
	_, err := s.settlePublish(ctx, mp)
	return err
}

func (s *Service) staleClaim(ctx context.Context, id uuid.UUID) error {
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET status = 'failed', error = 'stale', finished_at = $2 WHERE id = $1 AND status = 'claimed' AND zernio_post_id IS NULL`, id, s.now())
		return err
	})
}

// ---- handlers ----

func (s *Service) hPostRunCreate(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PostRunCreate](c)
	if !ok {
		return
	}
	v, err := s.CreatePostRun(ctxOf(c), id, in)
	out(c, 202, v, err)
}

func (s *Service) hPostRun(c *gin.Context) {
	id, _ := pid(c, "id")
	var v PostRun
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = getPostRun(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hPostRunRetry(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PostRunRetry](c)
	if !ok {
		return
	}
	var pr PostRun
	if err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		pr, err = getPostRun(ctx, tx, id)
		return err
	}); err != nil {
		platform.Fail(c, err)
		return
	}
	if pr.Status != "failed" {
		platform.Fail(c, platform.Conflict("post_run_state", "Only a failed post run can be retried."))
		return
	}
	v, err := s.retryPost(ctxOf(c), pr, in.Confirm)
	if err != nil && v.ID != uuid.Nil {
		out(c, 200, v, nil)
		return
	}
	out(c, 200, v, err)
}

func (s *Service) hPostRunCancel(c *gin.Context) {
	id, _ := pid(c, "id")
	var v PostRun
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		pr, err := getPostRun(ctx, tx, id)
		if err != nil {
			return err
		}
		if pr.Status != "queued" && pr.Status != "review" {
			return platform.Conflict("post_run_state", "A post run can be cancelled only while queued or in review.")
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'cancelled', finished_at = $2 WHERE id = $1`, id, s.now()); err != nil {
			return err
		}
		v, err = getPostRun(ctx, tx, id)
		return err
	})
	if err == nil && v.ApprovalID != nil {
		_, _ = s.d.Approvals.Cancel(ctxOf(c), *v.ApprovalID, "The post run was cancelled.")
	}
	out(c, 200, v, err)
}

func (s *Service) hPublishPreview(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PublishPreviewBody](c)
	if !ok {
		return
	}
	v, err := s.PublishPreview(ctxOf(c), id, in.Platforms)
	out(c, 200, v, err)
}

func (s *Service) hPublish(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PublishBody](c)
	if !ok {
		return
	}
	v, err := s.Publish(ctxOf(c), id, in)
	out(c, 200, v, err)
}
