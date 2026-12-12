package studio

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/threads"
)

// ContextKeyPrefix marks a Studio chat's M05 direct thread.
const ContextKeyPrefix = "studio:t:"

// studioThread is fos_studio_threads.
type studioThread struct {
	ThreadID      uuid.UUID       `json:"thread_id"`
	Subject       *Ref            `json:"subject"`
	SubjectEditID *uuid.UUID      `json:"subject_edit_id"`
	SubjectSetVia *string         `json:"subject_set_via"`
	Player        json.RawMessage `json:"player"`
	LastReadSeq   int64           `json:"last_read_seq"`
	OwnerUserID   *string         `json:"owner_user_id"`
}

func getStudioThread(ctx context.Context, tx pgx.Tx, id uuid.UUID) (studioThread, bool, error) {
	return maybe[studioThread](ctx, tx, `SELECT st.thread_id, st.subject, st.subject_edit_id, st.subject_set_via, st.player, st.last_read_seq, t.owner_user_id
		FROM fos_studio_threads st JOIN fos_threads t ON t.id = st.thread_id WHERE st.thread_id = $1`, id)
}

// studioAgentID ensures the built-ins and returns the Studio agent's id.
func (s *Service) studioAgentID(ctx context.Context) (uuid.UUID, error) {
	if err := agents.From(s.d).EnsureBuiltins(ctx); err != nil {
		return uuid.Nil, err
	}
	var id uuid.UUID
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		id, err = scalar[uuid.UUID](ctx, tx, `SELECT id FROM fos_agents WHERE builtin_key = 'studio'`)
		return err
	})
	if err != nil {
		return uuid.Nil, platform.NotConfigured("The Studio agent", "/settings#modules")
	}
	return id, nil
}

// modelReady: the install's model provider, or in a demo workspace the
// scripted model (D25, master §12 CR28).
func (s *Service) modelReady(ctx context.Context) bool {
	l := llm.From(s.d)
	return l != nil && l.ProviderFor(ctx) != ""
}

// CreateThread is POST /threads: an M05 direct thread with the Studio agent
// (context_key studio:t:<uuid>) and its Studio row; created on first send.
func (s *Service) CreateThread(ctx context.Context, in ThreadCreate) (ThreadCreated, error) {
	if !s.modelReady(ctx) {
		return ThreadCreated{}, platform.NotConfigured("The model", "/connections#llm")
	}
	if in.About != nil && in.About.Kind != "edit" {
		return ThreadCreated{}, platform.BadRequest("subject_kind", "Only an edit can be a thread's subject.")
	}
	agent, err := s.studioAgentID(ctx)
	if err != nil {
		return ThreadCreated{}, err
	}
	key := ContextKeyPrefix + uuid.NewString()
	th, err := threads.From(s.d).OpenDirect(ctx, agent, key)
	if err != nil {
		return ThreadCreated{}, err
	}
	ws, _ := ScopeWS(ctx)
	out := ThreadCreated{ThreadID: th.ID}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_threads (thread_id, workspace_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, th.ID, ws); err != nil {
			return err
		}
		for _, r := range in.Attach {
			if err := upsertRef(ctx, tx, ws, th.ID, r, false, nil); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return out, err
	}
	if in.About != nil {
		sub, err := s.SetSubject(ctx, th.ID, in.About, "about")
		if err != nil {
			return out, err
		}
		out.Subject = sub
	}
	return out, nil
}

func upsertRef(ctx context.Context, tx pgx.Tx, ws, thread uuid.UUID, r Ref, subject bool, msg *uuid.UUID) error {
	if r.Kind == "" || r.ID == "" {
		return nil
	}
	id := r.ID
	if r.Kind == "skill" && r.Slug != "" {
		id = r.Slug
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_studio_thread_refs (workspace_id, thread_id, ref_kind, ref_id, as_subject, first_message_id, last_message_id)
		VALUES ($1, $2, $3, left($4, 120), $5, $6, $6) ON CONFLICT (thread_id, ref_kind, ref_id) DO UPDATE SET mentions = fos_studio_thread_refs.mentions + 1,
		last_message_id = coalesce(EXCLUDED.last_message_id, fos_studio_thread_refs.last_message_id), last_at = now(),
		as_subject = fos_studio_thread_refs.as_subject OR EXCLUDED.as_subject`, ws, thread, r.Kind, id, subject, msg)
	return mapPgErr(err)
}

// SetSubject pins or clears the subject. It never changes silently: every
// change posts a one-line system note ("Subject: Austin reel").
func (s *Service) SetSubject(ctx context.Context, thread uuid.UUID, ref *Ref, via string) (*Ref, error) {
	switch via {
	case "player", "mention", "pick", "about", "clear":
	default:
		return nil, platform.BadRequest("invalid_via", "via is player, mention, pick, about or clear.")
	}
	if ref != nil && ref.Kind != "edit" {
		return nil, platform.BadRequest("subject_kind", "Only an edit can be a thread's subject.")
	}
	ws, _ := ScopeWS(ctx)
	var note string
	var out *Ref
	changed := false
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, ok, err := getStudioThread(ctx, tx, thread)
		if err != nil {
			return err
		}
		if !ok {
			return platform.NotFound()
		}
		var editID *uuid.UUID
		if ref != nil {
			id, err := uuid.Parse(ref.ID)
			if err != nil {
				return platform.NotFound()
			}
			e, err := getEdit(ctx, tx, id)
			if err != nil {
				return err
			}
			editID = &id
			note = "Subject: " + e.Name
			if ref.Version != nil {
				note += fmt.Sprintf(" v%d", *ref.Version)
			}
			out = &Ref{Kind: "edit", ID: id.String(), Version: ref.Version, AtMS: ref.AtMS}
			if err := upsertRef(ctx, tx, ws, thread, *out, true, nil); err != nil {
				return err
			}
		} else {
			note, via = "Subject cleared", "clear"
		}
		same := (st.SubjectEditID == nil && editID == nil) || (st.SubjectEditID != nil && editID != nil && *st.SubjectEditID == *editID)
		if same && (out == nil || st.Subject == nil || deref(st.Subject.Version) == deref(out.Version)) {
			return nil
		}
		changed = true
		var subj []byte
		if out != nil {
			subj = jsonOf(out)
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_threads SET subject = $2, subject_edit_id = $3, subject_set_via = $4, subject_set_at = $5 WHERE thread_id = $1`,
			thread, subj, editID, via, s.now()); err != nil {
			return err
		}
		return s.event(ctx, tx, "thread.subject", "thread", thread.String(), note, map[string]any{"thread_id": thread, "subject": out, "via": via})
	})
	if err != nil || !changed {
		return out, err
	}
	sc, _ := platform.ScopeFrom(ctx)
	_, err = threads.From(s.d).AppendSystemMessage(ctx, thread, threads.SystemMessage{Role: "system", Content: note,
		Parts: []map[string]any{{"type": "subject", "subject": out, "via": via}}, ForUserID: sc.UserID})
	return out, err
}

var refLink = regexp.MustCompile(`fos-ref:([a-z]+)/([A-Za-z0-9_.-]+)(?:\?v=(\d+))?`)

// indexTurnRefs reads the thread's latest user message for refs (fos-ref
// links and screen-context chips), indexes them for Chats about this, and
// applies the subject rule: a message naming exactly one edit pins it; a
// message naming several leaves the subject alone.
func (s *Service) indexTurnRefs(ctx context.Context, thread uuid.UUID) {
	ws, _ := ScopeWS(ctx)
	var edits []Ref
	var msgID uuid.UUID
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, ok, err := getStudioThread(ctx, tx, thread); err != nil || !ok {
			return err
		}
		m, ok, err := maybe[struct {
			ID            uuid.UUID       `json:"id"`
			Content       string          `json:"content"`
			ScreenContext json.RawMessage `json:"screen_context"`
		}](ctx, tx, `SELECT id, content, screen_context FROM fos_messages WHERE thread_id = $1 AND role = 'user' ORDER BY seq DESC`, thread)
		if err != nil || !ok {
			return err
		}
		msgID = m.ID
		refs := []Ref{}
		for _, x := range refLink.FindAllStringSubmatch(m.Content, -1) {
			r := Ref{Kind: x[1], ID: x[2]}
			if x[3] != "" {
				v, _ := strconv.Atoi(x[3])
				r.Version = &v
			}
			refs = append(refs, r)
		}
		var sc struct {
			SelectedIDs []string `json:"selected_ids"`
		}
		_ = json.Unmarshal(m.ScreenContext, &sc)
		for _, sel := range sc.SelectedIDs {
			if k, id, ok := strings.Cut(sel, ":"); ok {
				refs = append(refs, Ref{Kind: k, ID: id})
			}
		}
		seen := map[string]bool{}
		for _, r := range refs {
			if seen[r.Kind+r.ID] {
				continue
			}
			seen[r.Kind+r.ID] = true
			if !validRefKind(r.Kind) {
				continue
			}
			if err := upsertRef(ctx, tx, ws, thread, r, false, &msgID); err != nil {
				return err
			}
			if r.Kind == "edit" && strings.Contains(m.Content, "fos-ref:edit/"+r.ID) {
				edits = append(edits, r)
			}
		}
		return nil
	})
	if len(edits) == 1 {
		_, _ = s.SetSubject(ctx, thread, &edits[0], "mention")
	}
}

func validRefKind(k string) bool {
	for _, x := range RefKinds {
		if x == k {
			return true
		}
	}
	return false
}

// ---- refs and snapshots ----

// snapshot is a card's live state by ref (nil when the object is gone).
func (s *Service) snapshot(ctx context.Context, tx pgx.Tx, r Ref) (json.RawMessage, bool) {
	a := actorFrom(ctx)
	id, err := uuid.Parse(r.ID)
	if err != nil && r.Kind != "skill" && r.Kind != "person" {
		return nil, false
	}
	var v any
	switch r.Kind {
	case "edit":
		e, err := getEdit(ctx, tx, id)
		if err != nil || !mayTouchEdit(a, e) {
			return nil, false
		}
		s.signEdit(&e)
		v = e
	case "shoot":
		sh, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, id)
		if err != nil {
			return nil, false
		}
		sh.PosterURL = s.sign(sh.PosterKey)
		sh.PosterKey = nil
		v = sh
	case "clip":
		c, err := s.getClip(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = c
	case "note":
		n, err := getNote(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = n
	case "request":
		j, err := getJob(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = j
	case "run":
		r, err := getRun(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		s.decorateRun(&r)
		v = r
	case "rule":
		x, err := getRule(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = x
	case "style":
		st, err := getStyle(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		s.signStyle(&st)
		v = st
	case "skill":
		k, err := getSkill(ctx, tx, firstNonEmpty(r.Slug, r.ID))
		if err != nil {
			return nil, false
		}
		k.Body = nil
		v = k
	case "asset":
		as, err := getAsset(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		s.signAsset(&as)
		v = as
	case "shot":
		sh, err := one[Shot](ctx, tx, shotSelect+` WHERE id = $1`, id)
		if err != nil {
			return nil, false
		}
		sh.ThumbURL = s.sign(sh.ThumbKey)
		sh.ThumbKey, sh.KeyframeKeys = nil, nil
		v = sh
	case "photo":
		ph, err := one[PhotoHit](ctx, tx, `SELECT id AS photo_id, clip_id, thumb_key, caption, tags FROM fos_studio_photos WHERE id = $1`, id)
		if err != nil {
			return nil, false
		}
		ph.ThumbURL = s.sign(ph.ThumbKey)
		ph.ThumbKey = nil
		v = ph
	case "post":
		p, err := getPost(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = p
	case "idea":
		it, err := getIdea(ctx, tx, id)
		if err != nil {
			return nil, false
		}
		v = it
	default:
		return nil, false
	}
	return jsonOf(v), true
}

// Refs is GET /refs.
func (s *Service) Refs(ctx context.Context, raw string) ([]RefState, error) {
	parts := strings.Split(raw, ",")
	if len(parts) > 50 {
		return nil, platform.BadRequest("too_many_refs", "At most 50 refs.")
	}
	out := []RefState{}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, p := range parts {
			k, id, ok := strings.Cut(strings.TrimSpace(p), ":")
			if !ok {
				continue
			}
			r := Ref{Kind: k, ID: id}
			if k == "skill" {
				r.Slug = id
			}
			snap, exists := s.snapshot(ctx, tx, r)
			if snap == nil {
				snap = json.RawMessage("null")
			}
			out = append(out, RefState{Ref: r, Exists: exists, Snapshot: snap})
		}
		return nil
	})
	return out, err
}

// Mentions is GET /mentions: recent and Review-stage edits first.
func (s *Service) Mentions(ctx context.Context, q, kinds string) ([]Mention, error) {
	want := map[string]bool{}
	for _, k := range strings.Split(firstNonEmpty(kinds, "edit,shoot,style,shot"), ",") {
		want[strings.TrimSpace(k)] = true
	}
	out := []Mention{}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if want["edit"] {
			es, err := editsWhere(ctx, tx, `e.kind = 'video' AND NOT e.set_aside AND ($1 = '' OR e.name ILIKE '%' || $1 || '%')
				ORDER BY (e.stage = 'review') DESC, e.updated_at DESC LIMIT 20`, q)
			if err != nil {
				return err
			}
			for _, e := range es {
				st := e.DisplayStage
				out = append(out, Mention{Ref: Ref{Kind: "edit", ID: e.ID.String()}, Name: e.Name, Stage: &st, posterKey: e.PosterKey})
			}
		}
		if want["shoot"] {
			shs, err := all[Shoot](ctx, tx, shootSelect+` WHERE NOT s.ignored AND ($1 = '' OR s.title ILIKE '%' || $1 || '%') ORDER BY s.updated_at DESC LIMIT 20`, q)
			if err != nil {
				return err
			}
			for _, sh := range shs {
				out = append(out, Mention{Ref: Ref{Kind: "shoot", ID: sh.ID.String()}, Name: sh.Title, Stage: ptr("raw"), posterKey: sh.PosterKey})
			}
		}
		if want["style"] {
			sts, err := all[Style](ctx, tx, styleSelect+` WHERE status = 'ready' AND ($1 = '' OR name ILIKE '%' || $1 || '%') ORDER BY position, name LIMIT 20`, q)
			if err != nil {
				return err
			}
			for _, st := range sts {
				out = append(out, Mention{Ref: Ref{Kind: "style", ID: st.ID.String()}, Name: st.Name, posterKey: st.PosterKey})
			}
		}
		if want["shot"] && q != "" {
			shots, err := all[Shot](ctx, tx, shotSelect+` WHERE caption ILIKE '%' || $1 || '%' ORDER BY tagged_at DESC NULLS LAST LIMIT 20`, q)
			if err != nil {
				return err
			}
			for _, sh := range shots {
				out = append(out, Mention{Ref: Ref{Kind: "shot", ID: sh.ID.String()}, Name: firstNonEmpty(deref(sh.Caption), "Shot"), posterKey: sh.ThumbKey})
			}
		}
		return nil
	})
	if len(out) > 20 {
		out = out[:20]
	}
	for i := range out {
		out[i].PosterURL = s.sign(out[i].posterKey)
	}
	return out, err
}

// ---- the Needs-you brief (§3.7) ----

func briefItem(kind string, id uuid.UUID, v any) BriefItem {
	return BriefItem{Ref: Ref{Kind: kind, ID: id.String()}, Snapshot: jsonOf(v)}
}

// Brief is GET /brief and studio_needs_you: live data, no model call. A
// line with zero items is left out.
func (s *Service) Brief(ctx context.Context) (Brief, error) {
	out := Brief{Lines: []BriefLine{}, ComputedAt: s.now()}
	now := s.now()
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		loc, err := time.LoadLocation(st.Timezone)
		if err != nil {
			loc = time.UTC
		}
		today := now.In(loc).Format("2006-01-02")
		tomorrow := now.In(loc).AddDate(0, 0, 1).Format("2006-01-02")
		add := func(key string, items []BriefItem, count int) {
			if count == 0 {
				return
			}
			if len(items) > 6 {
				items = items[:6]
			}
			out.Lines = append(out.Lines, BriefLine{Key: key, Count: count, Items: items})
		}
		qs, err := all[Run](ctx, tx, runSelect+` WHERE question IS NOT NULL AND answer IS NULL AND outcome IS NULL ORDER BY updated_at`)
		if err != nil {
			return err
		}
		items := []BriefItem{}
		for _, r := range qs {
			s.decorateRun(&r)
			items = append(items, briefItem("run", r.ID, r))
		}
		add("questions", items, len(qs))
		rev, err := editsWhere(ctx, tx, `e.kind = 'video' AND e.stage = 'review' AND NOT e.set_aside ORDER BY e.stage_changed_at`)
		if err != nil {
			return err
		}
		items = []BriefItem{}
		for _, e := range rev {
			s.signEdit(&e)
			items = append(items, briefItem("edit", e.ID, e))
		}
		add("review", items, len(rev))
		failed, err := jobsWhere(ctx, tx, `j.status = 'failed' AND j.finished_at > $1 ORDER BY j.finished_at DESC`, now.Add(-48*time.Hour))
		if err != nil {
			return err
		}
		items = []BriefItem{}
		for _, j := range failed {
			items = append(items, briefItem("request", j.ID, j))
		}
		add("failed", items, len(failed))
		running, err := all[Run](ctx, tx, runSelect+` WHERE outcome IS NULL ORDER BY started_at`)
		if err != nil {
			return err
		}
		items = []BriefItem{}
		for _, r := range running {
			s.decorateRun(&r)
			items = append(items, briefItem("run", r.ID, r))
		}
		add("rendering", items, len(running))
		due, err := editsWhere(ctx, tx, `e.kind = 'video' AND e.stage NOT IN ('approved', 'posted')
			AND coalesce(e.due_on, (SELECT min(day) FROM fos_studio_entries en WHERE en.edit_id = e.id AND NOT en.draft)) BETWEEN $1::date AND $2::date
			ORDER BY e.due_on NULLS LAST`, today, tomorrow)
		if err != nil {
			return err
		}
		items = []BriefItem{}
		for _, e := range due {
			s.signEdit(&e)
			items = append(items, briefItem("edit", e.ID, e))
		}
		add("due", items, len(due))
		targets, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_targets WHERE per_week > 0`)
		if err != nil {
			return err
		}
		if targets > 0 {
			free := 0
			items = []BriefItem{}
			for d := 0; d < 3; d++ {
				day := now.In(loc).AddDate(0, 0, d).Format("2006-01-02")
				used, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_entries WHERE day = $1::date`, day)
				if err != nil {
					return err
				}
				for p := used + 1; p <= 2; p++ {
					free++
					items = append(items, BriefItem{Ref: Ref{Kind: "slot", ID: fmt.Sprintf("%s#%d", day, p)}, Snapshot: jsonOf(map[string]any{"day": day, "position": p, "href": "/studio/calendar?month=" + day[:7]})})
				}
			}
			add("empty_slots", items, free)
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_clips WHERE shoot_id IS NULL AND dump_state IN ('waiting', 'planned')`)
		if err != nil {
			return err
		}
		if n > 0 {
			add("unassigned", []BriefItem{{Ref: Ref{Kind: "dump", ID: "unassigned"}, Snapshot: jsonOf(map[string]any{"count": n, "href": "/studio/footage?tab=dump"})}}, n)
		}
		return nil
	})
	return out, err
}

// ---- status ----

// Status is GET /status: dependency states, the checklist, footage levels.
func (s *Service) Status(ctx context.Context) (StatusView, error) {
	var out StatusView
	out.Config = map[string]string{}
	health := map[string]platform.ServiceHealth{}
	for _, h := range s.d.Services.Check(ctx, false) {
		health[h.Service] = h
		if h.Fake {
			out.Fakes = true
		}
	}
	for key, slug := range map[string]string{"llm": "llm", "google_drive": "drive", "miosa": "miosa", "glassjaw": "glassjaw", "zernio": "zernio", "apify": "apify", "optimal_engine": "oe"} {
		st := string(platform.StateNotSetUp)
		if h, ok := health[slug]; ok {
			st = string(h.State)
		}
		out.Config[key] = st
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		srcs, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_clips`)
		if err != nil {
			return err
		}
		workers, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_workers WHERE enabled`)
		if err != nil {
			return err
		}
		out.Checklist.Footage, out.Checklist.Machine, out.Checklist.Pipeline = srcs > 0, workers > 0, s.pipelineConfigured(ctx)
		if out.Footage.BySource, out.Footage.IndexFootage, err = s.Levels(ctx, tx); err != nil {
			return err
		}
		out.Footage.Photos, err = scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_clips WHERE media = 'photo'`)
		return err
	})
	if out.Footage.BySource == nil {
		out.Footage.BySource = []SourceLevel{}
	}
	return out, err
}

// ---- threads list ----

// ListThreads is GET /threads (the caller's own; M05 privacy applies).
func (s *Service) ListThreads(ctx context.Context, c *gin.Context) ([]ThreadRow, *string, error) {
	limit := qint(c, "limit", 50, 200)
	off, _ := strconv.Atoi(c.Query("cursor"))
	aboutKind, aboutID, _ := strings.Cut(c.Query("about"), ":")
	archived := qbool(c, "archived")
	var rows []ThreadRow
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = all[ThreadRow](ctx, tx, `SELECT t.id AS thread_id, t.title, st.subject, t.last_message_at, t.archived_at,
			coalesce((SELECT left(m.content, 160) FROM fos_messages m WHERE m.thread_id = t.id ORDER BY m.seq DESC LIMIT 1), '') AS preview,
			(SELECT count(*) FROM fos_messages m WHERE m.thread_id = t.id AND m.role = 'system' AND m.seq > st.last_read_seq) AS unread
			FROM fos_threads t JOIN fos_studio_threads st ON st.thread_id = t.id
			WHERE t.deleted_at IS NULL AND t.context_key LIKE 'studio:t:%'
			AND ($1::boolean IS NULL OR (t.archived_at IS NOT NULL) = $1) AND ($1::boolean IS NOT NULL OR t.archived_at IS NULL)
			AND ($2 = '' OR t.title ILIKE '%' || $2 || '%' OR EXISTS (SELECT 1 FROM fos_messages m WHERE m.thread_id = t.id AND m.content ILIKE '%' || $2 || '%'))
			AND ($3 = '' OR EXISTS (SELECT 1 FROM fos_studio_thread_refs r WHERE r.thread_id = t.id AND r.ref_kind = $3 AND r.ref_id = $4))
			ORDER BY coalesce(t.last_message_at, t.created_at) DESC LIMIT $5 OFFSET $6`, archived, c.Query("q"), aboutKind, aboutID, limit+1, off)
		return err
	})
	var next *string
	if len(rows) > limit {
		rows = rows[:limit]
		next = ptr(strconv.Itoa(off + limit))
	}
	return rows, next, err
}

// ---- handlers ----

func (s *Service) hBrief(c *gin.Context) {
	v, err := s.Brief(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hStatus(c *gin.Context) {
	v, err := s.Status(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) hThreads(c *gin.Context) {
	rows, next, err := s.ListThreads(ctxOf(c), c)
	out(c, 200, List[ThreadRow]{Items: rows, NextCursor: next}, err)
}

func (s *Service) hThreadCreate(c *gin.Context) {
	in, ok := body[ThreadCreate](c)
	if !ok {
		return
	}
	v, err := s.CreateThread(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hSubject(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[SubjectBody](c)
	if !ok {
		return
	}
	if in.Via == "" {
		in.Via = "pick"
	}
	v, err := s.SetSubject(ctxOf(c), id, in.Subject, in.Via)
	out(c, 200, SubjectResult{Subject: v}, err)
}

func (s *Service) hPlayer(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[PlayerBody](c)
	if !ok {
		return
	}
	if in.Version < 1 || in.AtMS < 0 || (in.Anchor != nil && (len(*in.Anchor) == 0 || len(*in.Anchor) > 64)) {
		platform.Fail(c, platform.BadRequest("invalid_player", "version is 1 or more, at_ms 0 or more, and anchor a message id."))
		return
	}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_threads SET player = $2 WHERE thread_id = $1`, id, jsonOf(in))
		return err
	})
	out(c, http.StatusNoContent, nil, err)
}

func (s *Service) hPlayerGet(c *gin.Context) {
	id, _ := pid(c, "id")
	var out ThreadPlayer
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		raw, err := scalar[[]byte](ctx, tx, `SELECT player FROM fos_studio_threads WHERE thread_id = $1`, id)
		if err != nil || len(raw) == 0 || string(raw) == "null" {
			return err
		}
		var p PlayerBody
		if json.Unmarshal(raw, &p) != nil {
			return nil
		}
		if _, err := s.editFor(ctx, tx, actorFrom(ctx), p.EditID, false); err != nil {
			return nil // the edit is gone, or no longer the caller's to see
		}
		out.Player = &p
		return nil
	})
	out2(c, out, err)
}

func (s *Service) hRead(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ReadBody](c)
	if !ok {
		return
	}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_threads SET last_read_seq = greatest(last_read_seq, $2) WHERE thread_id = $1`, id, in.Seq)
		return err
	})
	out(c, http.StatusNoContent, nil, err)
}

func (s *Service) hRefs(c *gin.Context) {
	v, err := s.Refs(ctxOf(c), c.Query("refs"))
	out(c, 200, List[RefState]{Items: v}, err)
}

func (s *Service) hMentions(c *gin.Context) {
	v, err := s.Mentions(ctxOf(c), strings.TrimSpace(c.Query("q")), c.Query("kinds"))
	out(c, 200, List[Mention]{Items: v}, err)
}

func (s *Service) hTurns(c *gin.Context) {
	limit := qint(c, "limit", 50, 200)
	off, _ := strconv.Atoi(c.Query("cursor"))
	tid, ok := quuid(c, "thread_id")
	if !ok {
		return
	}
	var rows []TurnRow
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		rows, err = all[TurnRow](ctx, tx, `SELECT run_id, thread_id, status, created_at, finished_at, tokens_in, tokens_out, cost_cents::float8 AS cost_cents,
			tools, latencies, proposals_created, proposals_confirmed, proposals_rejected, proposals_expired FROM fos_studio_turn_log
			WHERE ($1::uuid IS NULL OR thread_id = $1) AND ($2 = '' OR created_at >= $2::timestamptz) ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
			tid, c.Query("since"), limit+1, off)
		return err
	})
	var next *string
	if len(rows) > limit {
		rows, next = rows[:limit], ptr(strconv.Itoa(off+limit))
	}
	out(c, 200, List[TurnRow]{Items: rows, NextCursor: next}, err)
}
