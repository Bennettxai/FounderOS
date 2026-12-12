package studio

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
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
		if e.Stage != "approved" {
			return platform.Conflict("post_not_approved", "approve the video first")
		}
		v := deref(e.ApprovedVersion)
		if _, err := s.version(ctx, tx, editID, v); v == 0 || err != nil {
			return platform.Conflict("post_no_file", "this video has no finished file yet")
		}
		if n, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_posts WHERE edit_id = $1 AND platform = 'instagram'`, editID); n > 0 {
			return platform.Conflict("post_already_posted", "this video is already up on Instagram")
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
				error = NULL, fix_note = NULL, finished_at = NULL WHERE fos_studio_post_runs.status IN ('cancelled', 'failed')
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
// Posting, Verifying run now (the sweep keeps verifying for 20 min).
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

func (s *Service) failPost(ctx context.Context, id uuid.UUID, steps []PostStep, i int, err error) (PostRun, error) {
	msg := platform.AsError(err).Message
	steps = s.setStep(ctx, id, steps, i, "failed", &msg, nil)
	var pr PostRun
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, e := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'failed', error = left($2, 1000), finished_at = $3 WHERE id = $1`, id, msg, s.now()); e != nil {
			return e
		}
		var e error
		pr, e = getPostRun(ctx, tx, id)
		return e
	})
	return pr, err
}

// runPost runs the steps from the first one not done. A retry restarts from
// the failed step, and the idempotency key finds a post already made.
func (s *Service) runPost(ctx context.Context, id uuid.UUID, approved bool) (PostRun, error) {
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
			up, media, err := s.zernioFor(ctx).Presign(ctx, fmt.Sprintf("%s-v%d.mp4", pr.EditID, pr.Version), "video/mp4", obj.Size)
			if err == nil {
				err = s.zernioFor(ctx).Put(ctx, up, rc)
			}
			rc.Close()
			if err != nil {
				return s.failPost(ctx, id, steps, 1, err)
			}
			_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET zernio_media_url = $2 WHERE id = $1`, id, media)
				return err
			})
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
				acc[p] = accounts[p].ID
			}
			in := ZernioPostInput{Caption: pr.Caption, MediaURL: deref(pr.ZernioMediaURL), Accounts: acc, Platforms: pr.Platforms}
			if pr.WhenMode == "planned" && pr.DueAt != nil {
				in.ScheduledFor, in.Timezone = pr.DueAt.UTC().Format(time.RFC3339), "UTC"
			}
			if postID, err = s.zernioFor(ctx).CreatePost(ctx, pr.IdempotencyKey, in); err != nil {
				return s.failPost(ctx, id, steps, 2, err)
			}
		}
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET zernio_post_id = $2, verify_until = $3 WHERE id = $1`, id, postID, s.now().Add(20*time.Minute))
			return err
		})
		pr.ZernioPostID = &postID
		link := "dry-run://" + id.String()
		steps = s.setStep(ctx, id, steps, 2, "done", nil, &link)
	}
	return s.verifyPost(ctx, id)
}

// verifyPost polls GET /posts/:id once; published writes the posts rows and
// moves the edit to posted.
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
	if steps[3].State == "waiting" {
		steps = s.setStep(ctx, id, steps, 3, "running", nil, nil)
	}
	urls := map[string]string{}
	if pr.Dry {
		for _, p := range pr.Platforms {
			urls[p] = "https://example.invalid/dry-run/" + p
		}
	} else {
		st, err := s.zernioFor(ctx).GetPost(ctx, deref(pr.ZernioPostID))
		if err != nil {
			return s.failPost(ctx, id, steps, 3, err)
		}
		if st.Status != "published" {
			return pr, nil
		}
		urls = st.URLs
	}
	ws, _ := ScopeWS(ctx)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if !pr.Dry {
			for _, p := range pr.Platforms {
				u := urls[p]
				var up *string
				if strings.HasPrefix(u, "https://") {
					up = &u
				}
				if _, err := insertPost(ctx, tx, ws, pr.EditID, p, "main", "main", up, s.now().Format("2006-01-02"), "post_run", pr.ZernioPostID, pr.CreatedBy); err != nil {
					return err
				}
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
			if err := insertHandoff(ctx, tx, ws, &pr.EditID, nil, "posted", deref(pr.CreatedBy), &pr.Version, nil); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE fos_studio_post_runs SET status = 'posted', ig_url = $2, fb_url = $3, finished_at = $4 WHERE id = $1`,
			id, nilIfBlank(urls["instagram"]), nilIfBlank(urls["facebook"]), s.now())
		return err
	})
	if err != nil {
		return pr, err
	}
	link := urls["instagram"]
	s.setStep(ctx, id, steps, 3, "done", nil, &link)
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		pr, err = getPostRun(ctx, tx, id)
		return err
	})
	return pr, err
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
		if pr.Status == "running" && pr.ZernioPostID != nil {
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
	_, _ = s.d.Approvals.Direct(ctx, platform.ApprovalRequest{Kind: kindDirect[platform.ClassSend], SubjectKind: "edit", SubjectID: id.String(),
		Summary: "Member publish to " + strings.Join(in.Platforms, ", "), Statement: "Confirmed in the dialog", Payload: map[string]any{"edit_id": id, "platforms": in.Platforms, "accounts": in.ConfirmedAccounts}})
	for i, p := range in.Platforms {
		status, url, perr := "posted", "", error(nil)
		rc, obj, err := s.store().Get(ctx, v.VideoKey, nil)
		var postID string
		if err == nil {
			var up, media string
			up, media, err = s.zernioFor(ctx).Presign(ctx, fmt.Sprintf("%s-%s.mp4", id, p), "video/mp4", obj.Size)
			if err == nil {
				err = s.zernioFor(ctx).Put(ctx, up, rc)
			}
			rc.Close()
			if err == nil {
				postID, err = s.zernioFor(ctx).CreatePost(ctx, fmt.Sprintf("fos-member:%s:%s", id, p), ZernioPostInput{Caption: in.Caption, MediaURL: media, Accounts: map[string]string{p: in.ConfirmedAccounts[p]}, Platforms: []string{p}})
			}
			if err == nil {
				if st, gerr := s.zernioFor(ctx).GetPost(ctx, postID); gerr == nil {
					url = st.URLs[p]
				}
			}
		}
		if err != nil {
			status, perr = "failed", err
		}
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var errText *string
			if perr != nil {
				errText = ptr(platform.AsError(perr).Message)
			}
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET status = $2, zernio_post_id = nullif($3, ''), url = nullif($4, ''), error = $5, finished_at = $6 WHERE id = $1`,
				claims[i], status, postID, url, errText, s.now()); err != nil {
				return err
			}
			if status == "posted" {
				var up *string
				if strings.HasPrefix(url, "https://") {
					up = &url
				}
				if _, err := insertPost(ctx, tx, ws, id, p, "main", "main", up, s.now().Format("2006-01-02"), "member", &postID, &a.UserID); err != nil {
					return err
				}
				e, err := lockEdit(ctx, tx, id)
				if err == nil && e.Stage == "approved" {
					if err := s.moveStage(ctx, tx, e, "posted", "go"); err != nil {
						return err
					}
				}
			}
			mp, err := one[MemberPublish](ctx, tx, `SELECT id, edit_id, platform, actor_user_id, status, zernio_post_id, url, error, created_at, finished_at FROM fos_studio_member_publishes WHERE id = $1`, claims[i])
			out.Publishes = append(out.Publishes, mp)
			return err
		})
	}
	return out, nil
}

// staleClaims marks member claims older than 20 min without an answer failed.
func (s *Service) staleClaims(ctx context.Context) error {
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_member_publishes SET status = 'failed', error = 'stale', finished_at = $1 WHERE status = 'claimed' AND created_at < $2`,
			s.now(), s.now().Add(-MemberClaimStale))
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
	v, err := s.runPost(ctxOf(c), id, false)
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
