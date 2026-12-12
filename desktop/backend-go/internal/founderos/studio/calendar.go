package studio

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

const entrySelect = `SELECT en.id, en.edit_id, en.idea_id, en.day::text AS day, en.position, en.platforms, en.time::text AS time, en.draft, en.created_at,
	coalesce(e.name, i.title, '') AS title,
	(SELECT v.poster_key FROM fos_studio_versions v WHERE v.edit_id = en.edit_id ORDER BY v.number DESC LIMIT 1) AS poster_key
	FROM fos_studio_entries en LEFT JOIN fos_studio_edits e ON e.id = en.edit_id LEFT JOIN fos_studio_ideas i ON i.id = en.idea_id`

// ideaCols are an idea's API columns (alias i).
const ideaCols = `i.id, i.title, i.day::text AS day, i.pillar, i.hook, i.body, i.format, i.cta, i.tam, i.type, i.length_s, i.platforms, i.notes,
	i.footage_url, i.edit_id, i.archived, i.created_at, i.updated_at,
	coalesce((SELECT array_agg(s.shoot_id) FROM fos_studio_idea_shoots s WHERE s.idea_id = i.id), '{}') AS shoot_ids,
	i.tags, i.source, i.captured_from, i.merged_into, i.used_count, i.last_used_at, i.archived_at,
	(i.edit_id IS NOT NULL OR EXISTS (SELECT 1 FROM fos_studio_idea_links ml WHERE ml.idea_id = i.id AND ml.role = 'made')) AS made`

const ideaSelect = `SELECT ` + ideaCols + ` FROM fos_studio_ideas i`

func getIdea(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Idea, error) {
	return one[Idea](ctx, tx, ideaSelect+` WHERE i.id = $1`, id)
}

func (s *Service) entry(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Entry, error) {
	e, err := one[Entry](ctx, tx, entrySelect+` WHERE en.id = $1`, id)
	e.PosterURL, e.PosterKey = s.sign(e.PosterKey), nil
	return e, err
}

var monthRe = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

func monthBounds(m string) (time.Time, time.Time, error) {
	if !monthRe.MatchString(m) {
		return time.Time{}, time.Time{}, platform.BadRequest("invalid_month", "month is YYYY-MM.")
	}
	from, _ := time.Parse("2006-01", m)
	return from, from.AddDate(0, 1, 0), nil
}

// zernioAccounts are the connected accounts when Zernio is live (the 409
// platform_not_connected fires only then).
func (s *Service) zernioLive(ctx context.Context) (bool, map[string]ZernioAccount) {
	h := map[string]platform.ServiceHealth{}
	for _, x := range s.d.Services.Check(ctx, false) {
		h[x.Service] = x
	}
	if h["zernio"].State != platform.StateLive {
		return false, nil
	}
	acc, err := s.zernioFor(ctx).Accounts(ctx)
	if err != nil {
		return false, nil
	}
	return true, acc
}

// Calendar is GET /calendar?month=YYYY-MM.
func (s *Service) Calendar(ctx context.Context, month string) (CalendarView, error) {
	if month == "" {
		month = s.now().Format("2006-01")
	}
	from, to, err := monthBounds(month)
	if err != nil {
		return CalendarView{}, err
	}
	out := CalendarView{Days: []CalendarDay{}, Unplaced: []Unplaced{}, Pillars: []Pillar{}, Targets: map[string]int{}}
	out.Zernio.State = s.zernioFor(ctx).State(ctx)
	if live, acc := s.zernioLive(ctx); live {
		out.Zernio.State = string(platform.StateLive)
		out.Zernio.Accounts = map[string]string{}
		for p, a := range acc {
			out.Zernio.Accounts[p] = a.Name
		}
	}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ps, err := all[Pillar](ctx, tx, `SELECT weekday, name, colour_token, feed FROM fos_studio_pillars ORDER BY weekday`)
		if err != nil {
			return err
		}
		byDay := map[int]Pillar{}
		for _, p := range ps {
			byDay[p.Weekday] = p
		}
		for d := 0; d < 7; d++ {
			p, ok := byDay[d]
			if !ok {
				p = Pillar{Weekday: d, Feed: true}
			}
			out.Pillars = append(out.Pillars, p)
		}
		entries, err := all[Entry](ctx, tx, entrySelect+` WHERE en.day >= $1 AND en.day < $2 ORDER BY en.day, en.position`, from, to)
		if err != nil {
			return err
		}
		byDate := map[string][]Entry{}
		for _, e := range entries {
			e.PosterURL, e.PosterKey = s.sign(e.PosterKey), nil
			byDate[e.Day] = append(byDate[e.Day], e)
		}
		for d := from; d.Before(to); d = d.AddDate(0, 0, 1) {
			day := d.Format("2006-01-02")
			p := out.Pillars[int(d.Weekday())]
			es := byDate[day]
			if es == nil {
				es = []Entry{}
			}
			out.Days = append(out.Days, CalendarDay{Day: day, Pillar: &p, Entries: es})
		}
		ts, err := all[struct {
			Platform string `json:"platform"`
			PerWeek  int    `json:"per_week"`
		}](ctx, tx, `SELECT platform, per_week FROM fos_studio_targets`)
		for _, t := range ts {
			out.Targets[t.Platform] = t.PerWeek
		}
		if err != nil {
			return err
		}
		out.Unplaced, err = all[Unplaced](ctx, tx, `SELECT 'idea' AS kind, i.id, i.title, NULL::text AS stage FROM fos_studio_ideas i
			WHERE NOT i.archived AND i.merged_into IS NULL AND i.edit_id IS NULL AND NOT EXISTS (SELECT 1 FROM fos_studio_entries en WHERE en.idea_id = i.id)
			UNION ALL SELECT 'edit', e.id, e.name, e.stage FROM fos_studio_edits e WHERE e.kind = 'video' AND NOT e.set_aside AND e.stage <> 'posted'
			AND NOT EXISTS (SELECT 1 FROM fos_studio_entries en WHERE en.edit_id = e.id) ORDER BY 3`)
		return err
	})
	return out, err
}

// PlaceEntry is POST /entries (409 slot_full, already_placed, platform_not_connected).
func (s *Service) PlaceEntry(ctx context.Context, in EntryInput, draft bool) (Entry, error) {
	if (in.EditID == nil) == (in.IdeaID == nil) {
		return Entry{}, platform.BadRequest("invalid_entry", "Place an edit or an idea.")
	}
	if in.Day == nil {
		return Entry{}, platform.BadRequest("invalid_day", "day is YYYY-MM-DD.")
	}
	if _, err := time.Parse("2006-01-02", *in.Day); err != nil {
		return Entry{}, platform.BadRequest("invalid_day", "day is YYYY-MM-DD.")
	}
	ws, _ := ScopeWS(ctx)
	a := actorFrom(ctx)
	var out Entry
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		st, err := s.SettingsNow(ctx, tx)
		if err != nil {
			return err
		}
		plats := in.Platforms
		if len(plats) == 0 {
			plats = st.DefaultPlatforms
		}
		for _, p := range plats {
			if !validPlatform(p) {
				return platform.BadRequest("invalid_platform", p+" isn't a platform.")
			}
		}
		if live, acc := s.zernioLive(ctx); live {
			for _, p := range plats {
				if (p == "instagram" || p == "facebook") && acc[p].ID == "" {
					return platform.Conflict("platform_not_connected: "+p, strings.Title(p)+" has no Zernio account")
				}
			}
		}
		if in.EditID != nil {
			if _, err := getEdit(ctx, tx, *in.EditID); err != nil {
				return platform.BadRequest("unknown_edit", "That edit doesn't exist.")
			}
		} else if _, err := getIdea(ctx, tx, *in.IdeaID); err != nil {
			return platform.BadRequest("unknown_idea", "That idea doesn't exist.")
		}
		n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_entries WHERE (edit_id = $1 AND $1 IS NOT NULL) OR (idea_id = $2 AND $2 IS NOT NULL)`, in.EditID, in.IdeaID)
		if err != nil {
			return err
		}
		if n > 0 {
			return platform.Conflict("already_placed", "Already on the calendar")
		}
		used, err := scalar[[]int](ctx, tx, `SELECT coalesce(array_agg(position), '{}') FROM fos_studio_entries WHERE day = $1::date`, *in.Day)
		if err != nil {
			return err
		}
		pos := 0
		if in.Position != nil {
			pos = *in.Position
			for _, u := range used {
				if u == pos {
					return platform.Conflict("slot_full", "That day already has 2 posts")
				}
			}
		} else {
			for p := 1; p <= 2 && pos == 0; p++ {
				free := true
				for _, u := range used {
					if u == p {
						free = false
					}
				}
				if free {
					pos = p
				}
			}
		}
		if pos == 0 {
			return platform.Conflict("slot_full", "That day already has 2 posts")
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO fos_studio_entries (workspace_id, edit_id, idea_id, day, position, platforms, time, draft, created_by)
			VALUES ($1, $2, $3, $4::date, $5, $6, $7::time, $8, $9) RETURNING id`, ws, in.EditID, in.IdeaID, *in.Day, pos, plats, in.Time, draft, a.UserID).Scan(&id)
		if isUnique(err, "") {
			return platform.Conflict("slot_full", "That day already has 2 posts")
		}
		if err != nil {
			return mapPgErr(err)
		}
		if in.IdeaID != nil && !draft {
			// Placing an idea on the calendar is a use (W09-16).
			if err := bumpUsed(ctx, tx, *in.IdeaID, s.now()); err != nil {
				return err
			}
		}
		if err := s.event(ctx, tx, "entry.moved", "entry", id.String(), "Placed on "+*in.Day+".", map[string]any{"entry_id": id, "day": *in.Day}); err != nil {
			return err
		}
		out, err = s.entry(ctx, tx, id)
		return err
	})
	return out, err
}

// Autofill fills free slots in the month with unplaced items whose pillar
// matches the weekday's pillar, as drafts.
func (s *Service) Autofill(ctx context.Context, month string) ([]Entry, error) {
	from, to, err := monthBounds(month)
	if err != nil {
		return nil, err
	}
	var made []Entry
	cal, err := s.Calendar(ctx, month)
	if err != nil {
		return nil, err
	}
	type item struct {
		Kind   string    `json:"kind"`
		ID     uuid.UUID `json:"id"`
		Pillar *string   `json:"pillar"`
	}
	var items []item
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		items, err = all[item](ctx, tx, `SELECT 'idea' AS kind, i.id, i.pillar FROM fos_studio_ideas i WHERE NOT i.archived AND i.merged_into IS NULL AND i.edit_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM fos_studio_entries en WHERE en.idea_id = i.id)
			UNION ALL SELECT 'edit', e.id, e.pillar FROM fos_studio_edits e WHERE e.kind = 'video' AND e.stage <> 'posted' AND NOT e.set_aside
			AND NOT EXISTS (SELECT 1 FROM fos_studio_entries en WHERE en.edit_id = e.id) ORDER BY 1, 2`)
		return err
	}); err != nil {
		return nil, err
	}
	usedItem := map[uuid.UUID]bool{}
	for d := from; d.Before(to); d = d.AddDate(0, 0, 1) {
		day := d.Format("2006-01-02")
		p := cal.Pillars[int(d.Weekday())]
		if p.Name == nil || *p.Name == "" {
			continue
		}
		have := 0
		for _, cd := range cal.Days {
			if cd.Day == day {
				have = len(cd.Entries)
			}
		}
		for ; have < 2; have++ {
			var pick *item
			for i := range items {
				it := &items[i]
				if !usedItem[it.ID] && it.Pillar != nil && strings.EqualFold(*it.Pillar, *p.Name) {
					pick = it
					break
				}
			}
			if pick == nil {
				break
			}
			usedItem[pick.ID] = true
			in := EntryInput{Day: &day}
			id := pick.ID
			if pick.Kind == "idea" {
				in.IdeaID = &id
			} else {
				in.EditID = &id
			}
			e, err := s.PlaceEntry(ctx, in, true)
			if err != nil {
				continue
			}
			made = append(made, e)
		}
	}
	if made == nil {
		made = []Entry{}
	}
	return made, nil
}

// Find angles (fos-studio-angles, §6.9).

// StartAngles is POST /ideas/:id/angles.
func (s *Service) StartAngles(ctx context.Context, idea uuid.UUID, confirm bool) (RunStarted, error) {
	if !s.apifyFor(ctx).Configured() {
		return RunStarted{}, platform.NotConfigured("Apify", "/connections#apify")
	}
	if !s.modelReady(ctx) {
		return RunStarted{}, platform.NotConfigured("The model", "/connections#llm")
	}
	ws, _ := ScopeWS(ctx)
	est := 5.0
	resv, err := s.reserveKind(ctx, platform.SpendScope{Kind: platform.UsageApify, Module: Module, UserID: actorFrom(ctx).UserID}, &est,
		"Find angles runs an Instagram search (about $0.05) and the model.", confirm, "studio.angles", s.apifyFor(ctx).Live())
	if err != nil {
		return RunStarted{}, err
	}
	var id uuid.UUID
	var it Idea
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if it, err = getIdea(ctx, tx, idea); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `INSERT INTO fos_studio_angle_runs (workspace_id, idea_id, status, reservation_id) VALUES ($1, $2, 'researching', $3) RETURNING id`,
			ws, idea, resv.ID).Scan(&id)
	}); err != nil {
		_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
		return RunStarted{}, err
	}
	run := func(ctx context.Context) {
		angles, err := s.findAngles(ctx, it)
		actual := 5.0
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			if err != nil {
				_, e := tx.Exec(ctx, `UPDATE fos_studio_angle_runs SET status = 'failed', error = left($2, 500), finished_at = $3 WHERE id = $1`, id, platform.AsError(err).Message, s.now())
				return e
			}
			_, e := tx.Exec(ctx, `UPDATE fos_studio_angle_runs SET status = 'ready', angles = $2, finished_at = $3 WHERE id = $1`, id, jsonOf(angles), s.now())
			return e
		})
		if err != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
			return
		}
		_ = s.d.Spend.Settle(context.WithoutCancel(ctx), resv, &actual, nil)
	}
	if s.WakeSync {
		run(ctx)
	} else {
		go run(platform.JobScope(context.WithoutCancel(ctx), ws, "fos-studio-angles"))
	}
	return RunStarted{RunID: id}, nil
}

func (s *Service) reserveKind(ctx context.Context, sc platform.SpendScope, est *float64, stmt string, confirm bool, key string, live bool) (*platform.Reservation, error) {
	if !confirm {
		return nil, platform.ConfirmRequired(stmt).WithDetail(map[string]any{"statement": stmt, "estimate_cents": est})
	}
	return s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: sc, EstimateCents: est, Statement: stmt, Confirmed: true, Live: live})
}

func (s *Service) findAngles(ctx context.Context, it Idea) ([]Angle, error) {
	hits, err := s.apifyFor(ctx).SearchInstagram(ctx, strings.TrimSpace(it.Title+" "+it.Hook))
	if err != nil {
		return nil, err
	}
	l := llm.From(s.d)
	res, err := l.Run(ctx, llm.Request{Role: llm.RoleAgent, MaxSteps: 1, Source: llm.Source{Module: Module}, Confirmed: true,
		Messages: []llm.Message{llm.UserText(fmt.Sprintf("Write 3 angles for the video idea %q (hook %q) as JSON [{title, hook, why, sources[]}], using these posts as sources:\n%s",
			it.Title, it.Hook, strings.Join(hits, "\n")))}})
	if err != nil {
		return nil, err
	}
	var angles []Angle
	text := res.Text
	if i := strings.Index(text, "["); i >= 0 {
		text = text[i:]
	}
	if jsonUnmarshal([]byte(text), &angles) != nil || len(angles) == 0 {
		for i := 0; i < 3; i++ {
			angles = append(angles, Angle{Title: fmt.Sprintf("%s: angle %d", it.Title, i+1), Hook: it.Hook, Why: clip(res.Text, 300), Sources: hits})
		}
	}
	if len(angles) > 3 {
		angles = angles[:3]
	}
	return angles, nil
}

// ---- handlers ----

func (s *Service) hCalendar(c *gin.Context) {
	v, err := s.Calendar(ctxOf(c), c.Query("month"))
	out(c, 200, v, err)
}

func (s *Service) hEntryCreate(c *gin.Context) {
	in, ok := body[EntryInput](c)
	if !ok {
		return
	}
	v, err := s.PlaceEntry(ctxOf(c), in, false)
	out(c, 201, v, err)
}

func (s *Service) hEntryPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[EntryInput](c)
	if !ok {
		return
	}
	var v Entry
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		cur, err := s.entry(ctx, tx, id)
		if err != nil {
			return err
		}
		day := cur.Day
		if in.Day != nil {
			day = *in.Day
		}
		if in.Platforms != nil {
			for _, p := range in.Platforms {
				if !validPlatform(p) {
					return platform.BadRequest("invalid_platform", p+" isn't a platform.")
				}
			}
		}
		pos := cur.Position
		if in.Position != nil {
			pos = *in.Position
		}
		if day != cur.Day || pos != cur.Position {
			n, err := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_entries WHERE day = $1::date AND id <> $2`, day, id)
			if err != nil {
				return err
			}
			if n >= 2 {
				return platform.Conflict("slot_full", "That day already has 2 posts")
			}
			taken, _ := scalar[int](ctx, tx, `SELECT count(*) FROM fos_studio_entries WHERE day = $1::date AND position = $2 AND id <> $3`, day, pos, id)
			if taken > 0 {
				pos = 3 - pos
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_entries SET day = $2::date, position = $3, platforms = coalesce($4, platforms), time = coalesce($5::time, time), draft = false WHERE id = $1`,
			id, day, pos, nilIfEmpty(in.Platforms), in.Time); err != nil {
			if isUnique(err, "") {
				return platform.Conflict("slot_full", "That day already has 2 posts")
			}
			return mapPgErr(err)
		}
		if err := s.event(ctx, tx, "entry.moved", "entry", id.String(), "Moved to "+day+".", map[string]any{"entry_id": id, "day": day}); err != nil {
			return err
		}
		v, err = s.entry(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hEntryDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_entries WHERE id = $1`, id); err != nil {
			return err
		}
		return s.event(ctx, tx, "entry.moved", "entry", id.String(), "Removed from the calendar.", map[string]any{"entry_id": id, "removed": true})
	})
	out(c, http.StatusNoContent, nil, err)
}

func (s *Service) hAutofill(c *gin.Context) {
	in, ok := body[MonthBody](c)
	if !ok {
		return
	}
	v, err := s.Autofill(ctxOf(c), in.Month)
	out(c, 200, EntriesResult{Entries: v}, err)
}

func (s *Service) draftsOp(c *gin.Context, keep bool) {
	in, ok := body[MonthBody](c)
	if !ok {
		return
	}
	from, to, err := monthBounds(firstNonEmpty(in.Month, s.now().Format("2006-01")))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	var v []Entry
	err = s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		q := `WHERE draft AND day >= $1 AND day < $2 AND ($3::uuid[] IS NULL OR id = ANY($3))`
		var err error
		if v, err = all[Entry](ctx, tx, entrySelect+` WHERE en.draft AND en.day >= $1 AND en.day < $2 AND ($3::uuid[] IS NULL OR en.id = ANY($3))`, from, to, nilIfEmptyU(in.IDs)); err != nil {
			return err
		}
		if keep {
			_, err = tx.Exec(ctx, `UPDATE fos_studio_entries SET draft = false `+q, from, to, nilIfEmptyU(in.IDs))
		} else {
			_, err = tx.Exec(ctx, `DELETE FROM fos_studio_entries `+q, from, to, nilIfEmptyU(in.IDs))
		}
		return err
	})
	out(c, 200, EntriesResult{Entries: v}, err)
}

func nilIfEmptyU(xs []uuid.UUID) []uuid.UUID {
	if len(xs) == 0 {
		return nil
	}
	return xs
}

func (s *Service) hConfirmDrafts(c *gin.Context) { s.draftsOp(c, true) }
func (s *Service) hDiscardDrafts(c *gin.Context) { s.draftsOp(c, false) }

func (s *Service) hPillars(c *gin.Context) {
	in, ok := body[PillarsBody](c)
	if !ok {
		return
	}
	seen := map[int]bool{}
	for _, d := range in.Days {
		if d.Weekday < 0 || d.Weekday > 6 {
			platform.Fail(c, platform.BadRequest("invalid_weekday", "weekday is 0 to 6."))
			return
		}
		if seen[d.Weekday] {
			platform.Fail(c, platform.BadRequest("weekday_twice", "A weekday is listed twice."))
			return
		}
		seen[d.Weekday] = true
	}
	ws := platform.MustScope(c).WorkspaceID
	var v []Pillar
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		for _, d := range in.Days {
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_pillars (workspace_id, weekday, name, colour_token, feed) VALUES ($1, $2, $3, $4, $5)
				ON CONFLICT (workspace_id, weekday) DO UPDATE SET name = EXCLUDED.name, colour_token = EXCLUDED.colour_token, feed = EXCLUDED.feed`,
				ws, d.Weekday, d.Name, d.ColourToken, d.Feed); err != nil {
				return mapPgErr(err)
			}
		}
		var err error
		v, err = all[Pillar](ctx, tx, `SELECT weekday, name, colour_token, feed FROM fos_studio_pillars ORDER BY weekday`)
		return err
	})
	out(c, 200, List[Pillar]{Items: v}, err)
}

func (s *Service) hTargets(c *gin.Context) {
	in, ok := body[map[string]int](c)
	if !ok {
		return
	}
	ws := platform.MustScope(c).WorkspaceID
	outv := map[string]int{}
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		for p, n := range in {
			if !validPlatform(p) || n < 0 || n > 50 {
				return platform.BadRequest("invalid_target", "Targets are 0 to 50 a week per platform.")
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_targets (workspace_id, platform, per_week) VALUES ($1, $2, $3)
				ON CONFLICT (workspace_id, platform) DO UPDATE SET per_week = EXCLUDED.per_week`, ws, p, n); err != nil {
				return err
			}
		}
		rows, err := all[struct {
			Platform string `json:"platform"`
			PerWeek  int    `json:"per_week"`
		}](ctx, tx, `SELECT platform, per_week FROM fos_studio_targets`)
		for _, r := range rows {
			outv[r.Platform] = r.PerWeek
		}
		return err
	})
	out(c, 200, outv, err)
}

func validateIdea(in IdeaInput, create bool) error {
	if create && strings.TrimSpace(deref(in.Title)) == "" {
		return platform.BadRequest("invalid_title", "An idea needs a title (1 to 200 characters).")
	}
	switch {
	case in.Title != nil && len([]rune(*in.Title)) > 200, in.Hook != nil && len([]rune(*in.Hook)) > 500, in.Body != nil && len([]rune(*in.Body)) > maxIdeaBody,
		in.Notes != nil && len([]rune(*in.Notes)) > 4000, in.CTA != nil && len([]rune(*in.CTA)) > 120:
		return platform.BadRequest("too_long", "A field is over its limit.")
	case in.LengthS != nil && (*in.LengthS < 1 || *in.LengthS > 7200):
		return platform.BadRequest("invalid_length", "length_s is 1 to 7,200.")
	case in.Type != nil && *in.Type != "main" && *in.Type != "trial" && *in.Type != "prompt_pack" && *in.Type != "ad" && *in.Type != "other":
		return platform.BadRequest("invalid_type", "type is main, trial, prompt_pack, ad or other.")
	}
	for _, p := range in.Platforms {
		if !validPlatform(p) {
			return platform.BadRequest("invalid_platform", p+" isn't a platform.")
		}
	}
	return nil
}

func (s *Service) saveIdea(ctx context.Context, id uuid.UUID, in IdeaInput) (Idea, error) {
	if err := validateIdea(in, false); err != nil {
		return Idea{}, err
	}
	var v Idea
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := s.patchIdeaRow(ctx, tx, id, in); err != nil {
			return err
		}
		var err error
		v, err = getIdea(ctx, tx, id)
		return err
	})
	return v, err
}

func (s *Service) hIdeaPatch(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[IdeaInput](c)
	if !ok {
		return
	}
	v, err := s.saveIdea(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hIdeaDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	var v Idea
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET archived = true, archived_at = coalesce(archived_at, $2) WHERE id = $1`, id, s.now()); err != nil {
			return err
		}
		var err error
		v, err = getIdea(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hIdeaShootAdd(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[IdeaShoot](c)
	if !ok {
		return
	}
	ws := platform.MustScope(c).WorkspaceID
	var v Idea
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := one[Shoot](ctx, tx, shootSelect+` WHERE s.id = $1`, in.ShootID); err != nil {
			return platform.BadRequest("unknown_shoot", "That shoot doesn't exist.")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_idea_shoots (workspace_id, idea_id, shoot_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, ws, id, in.ShootID); err != nil {
			return err
		}
		var err error
		v, err = getIdea(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hIdeaShootRemove(c *gin.Context) {
	id, _ := pid(c, "id")
	shoot, _ := pid(c, "shoot_id")
	var v Idea
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM fos_studio_idea_shoots WHERE idea_id = $1 AND shoot_id = $2`, id, shoot); err != nil {
			return err
		}
		var err error
		v, err = getIdea(ctx, tx, id)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hAngles(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ConfirmBody](c)
	if !ok {
		return
	}
	v, err := s.StartAngles(ctxOf(c), id, in.Confirm)
	out(c, 202, v, err)
}

func (s *Service) hAngleRun(c *gin.Context) {
	rid, _ := pid(c, "run")
	var v AngleRun
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = one[AngleRun](ctx, tx, `SELECT id, idea_id, status, angles, picked, body, error, created_at, finished_at FROM fos_studio_angle_runs WHERE id = $1`, rid)
		return err
	})
	out(c, 200, v, err)
}

func (s *Service) hAnglePick(c *gin.Context) {
	id, _ := pid(c, "id")
	rid, _ := pid(c, "run")
	in, ok := body[PickBody](c)
	if !ok {
		return
	}
	if in.Angle < 1 || in.Angle > 3 {
		platform.Fail(c, platform.BadRequest("invalid_angle", "angle is 1 to 3."))
		return
	}
	var v AngleRun
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		r, err := one[AngleRun](ctx, tx, `SELECT id, idea_id, status, angles, picked, body, error, created_at, finished_at FROM fos_studio_angle_runs WHERE id = $1 AND idea_id = $2`, rid, id)
		if err != nil {
			return err
		}
		if r.Status != "ready" || len(r.Angles) < in.Angle {
			return platform.Conflict("angles_not_ready", "Those angles aren't ready.")
		}
		it, err := getIdea(ctx, tx, id)
		if err != nil {
			return err
		}
		a := r.Angles[in.Angle-1]
		length := 45
		if it.LengthS != nil {
			length = *it.LengthS
		}
		body := clip(fmt.Sprintf("%s\n\n%s\n\nWhy: %s\n\nLength: about %d s.", a.Title, a.Hook, a.Why, length), 2000)
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_angle_runs SET status = 'picked', picked = $2, body = $3 WHERE id = $1`, rid, in.Angle, body); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE fos_studio_ideas SET body = $2, hook = CASE WHEN hook = '' THEN left($3, 500) ELSE hook END WHERE id = $1`, id, body, a.Hook); err != nil {
			return err
		}
		v, err = one[AngleRun](ctx, tx, `SELECT id, idea_id, status, angles, picked, body, error, created_at, finished_at FROM fos_studio_angle_runs WHERE id = $1`, rid)
		return err
	})
	out(c, 200, v, err)
}
