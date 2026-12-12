package funnel

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The lead magnets register (§3.8, M04-B06): real CRUD of pages FounderOS
// registers but never builds or hosts. Captures come from Trakyo or read
// "Not tracked" (GladOS LM-3: never 0).

// InvalidURLMessage is the sentence for a refused live URL.
const InvalidURLMessage = "Use an https link with no username or password in it."

// DeleteStatement is the loss sentence for a delete.
const DeleteStatement = "Deletes the register entry. The page itself is not touched."

// DeleteKind is the approval kind a delete runs through (the dialog's
// confirm is the approval; §6.10).
const DeleteKind = "funnel.lead_magnet_delete"

// CapturesPeriod is the window captures count over.
const CapturesPeriod = "30d"

// ErrSampleReadOnly is a write with ?sample=1.
var ErrSampleReadOnly = platform.Conflict("sample_read_only", "Sample data is read-only. Leave the preview to make changes.")

// NormalizeURL checks a live URL: https, a host, no username or password.
func NormalizeURL(raw string) (*string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	bad := platform.BadRequest("invalid_url", InvalidURLMessage)
	if len(raw) > 2048 || !strings.HasPrefix(strings.ToLower(raw), "https://") {
		return nil, bad
	}
	rest := raw[len("https://"):]
	raw = "https://" + rest
	authority := rest
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		authority = rest[:i]
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || authority == "" || strings.Contains(authority, "@") {
		return nil, bad
	}
	return &raw, nil
}

func clean(p *string, max int, what string) (*string, error) {
	if p == nil {
		return nil, nil
	}
	v := strings.TrimSpace(*p)
	if v == "" {
		return nil, nil
	}
	if utf8.RuneCountInString(v) > max {
		return nil, platform.BadRequest("invalid_"+what, what+" is too long.")
	}
	return &v, nil
}

// validate checks a full input and builds the row's fields.
func validate(in LeadMagnetInput) (LeadMagnet, error) {
	var m LeadMagnet
	m.Name = strings.TrimSpace(in.Name)
	if n := utf8.RuneCountInString(m.Name); n < 1 || n > 120 {
		return m, platform.BadRequest("invalid_name", "Give it a name of 1 to 120 characters.")
	}
	m.Offer = strings.TrimSpace(in.Offer)
	if m.Offer == "" || utf8.RuneCountInString(m.Offer) > 2000 {
		return m, platform.BadRequest("invalid_offer", "Say what a lead gets (up to 2,000 characters).")
	}
	var err error
	if in.LiveURL != nil {
		if m.LiveURL, err = NormalizeURL(*in.LiveURL); err != nil {
			return m, err
		}
	}
	m.Destination = in.Destination
	if !slices.Contains(MagnetDestinations, m.Destination) {
		return m, platform.BadRequest("invalid_destination", "Where leads land is email or booking.")
	}
	m.Status = in.Status
	if m.Status == "" {
		m.Status = "draft"
	}
	if !slices.Contains(MagnetStatuses, m.Status) {
		return m, platform.BadRequest("invalid_status", "Status is draft, live, paused or archived.")
	}
	if m.Campaign, err = clean(in.Campaign, 200, "campaign"); err != nil {
		return m, err
	}
	if m.Notes, err = clean(in.Notes, 4000, "notes"); err != nil {
		return m, err
	}
	return m, nil
}

// ParseMagnetID is a magnet id; anything else is 404.
func ParseMagnetID(s string) (uuid.UUID, error) {
	id, err := uuid.Parse(s)
	if err != nil {
		return uuid.Nil, platform.NotFound()
	}
	return id, nil
}

func (s *Service) magnetEvent(ctx context.Context, tx pgx.Tx, typ string, m LeadMagnet, extra map[string]any) error {
	data := map[string]any{"id": m.ID, "name": m.Name, "status": m.Status}
	for k, v := range extra {
		data[k] = v
	}
	verb := map[string]string{"lead_magnet.created": "registered", "lead_magnet.updated": "updated", "lead_magnet.deleted": "deleted"}[typ]
	_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicFunnel, Type: typ, SubjectKind: "lead_magnet",
		SubjectID: m.ID.String(), Summary: "Lead magnet " + m.Name + " " + verb + ".", Data: data})
	return err
}

// CreateMagnet registers a page (manager).
func (s *Service) CreateMagnet(ctx context.Context, in LeadMagnetInput) (LeadMagnet, error) {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return LeadMagnet{}, platform.ErrNoScope
	}
	m, err := validate(in)
	if err != nil {
		return LeadMagnet{}, err
	}
	if m.Status == "live" {
		t := s.now().UTC()
		m.WentLiveAt = &t
	}
	if _, by := sc.ActorRef(); by != "" {
		m.CreatedBy = &by
	}
	var out LeadMagnet
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if out, err = insertMagnet(ctx, tx, sc.WorkspaceID, m); err != nil {
			return err
		}
		return s.magnetEvent(ctx, tx, "lead_magnet.created", out, nil)
	})
	return out, err
}

// UpdateMagnet applies a partial input (manager). went_live_at is set the
// first time status becomes live and never cleared.
func (s *Service) UpdateMagnet(ctx context.Context, id uuid.UUID, p LeadMagnetPatch) (LeadMagnet, error) {
	var out LeadMagnet
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		cur, err := getMagnet(ctx, tx, id, true)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		in := LeadMagnetInput{Name: cur.Name, Offer: cur.Offer, LiveURL: cur.LiveURL, Destination: cur.Destination,
			Campaign: cur.Campaign, Status: cur.Status, Notes: cur.Notes}
		if p.Name != nil {
			in.Name = *p.Name
		}
		if p.Offer != nil {
			in.Offer = *p.Offer
		}
		if p.Destination != nil {
			in.Destination = *p.Destination
		}
		if p.Status != nil {
			in.Status = *p.Status
			if in.Status == "" {
				return platform.BadRequest("invalid_status", "Status is draft, live, paused or archived.")
			}
		}
		if p.LiveURL.Set {
			in.LiveURL = p.LiveURL.Value
		}
		if p.Campaign.Set {
			in.Campaign = p.Campaign.Value
		}
		if p.Notes.Set {
			in.Notes = p.Notes.Value
		}
		m, err := validate(in)
		if err != nil {
			return err
		}
		m.ID, m.WentLiveAt = cur.ID, cur.WentLiveAt
		if m.Status == "live" && m.WentLiveAt == nil {
			t := s.now().UTC()
			m.WentLiveAt = &t
		}
		if out, err = updateMagnet(ctx, tx, m); err != nil {
			return err
		}
		var changed []string
		if cur.Name != out.Name {
			changed = append(changed, "name")
		}
		if cur.Status != out.Status {
			changed = append(changed, "status")
		}
		if ptrStr(cur.LiveURL) != ptrStr(out.LiveURL) {
			changed = append(changed, "live_url")
		}
		return s.magnetEvent(ctx, tx, "lead_magnet.updated", out, map[string]any{"changed": changed, "from_status": cur.Status})
	})
	return out, err
}

func ptrStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// GetMagnet is one register row (404 for other workspaces' ids).
func (s *Service) GetMagnet(ctx context.Context, id uuid.UUID) (LeadMagnet, error) {
	var out LeadMagnet
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = getMagnet(ctx, tx, id, false)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.NotFound()
		}
		return err
	})
	return out, err
}

// deleteNow removes a row and records it.
func (s *Service) deleteNow(ctx context.Context, id uuid.UUID) (LeadMagnet, error) {
	var m LeadMagnet
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		m, err = getMagnet(ctx, tx, id, true)
		if errors.Is(err, pgx.ErrNoRows) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		if _, err := deleteMagnet(ctx, tx, id); err != nil {
			return err
		}
		return s.magnetEvent(ctx, tx, "lead_magnet.deleted", m, nil)
	})
	return m, err
}

// DeleteMagnet deletes a row a person confirmed in the UI: the confirm is
// the approval, so an approved fos_approvals row records it (§6.10).
func (s *Service) DeleteMagnet(ctx context.Context, id uuid.UUID, confirm bool) error {
	m, err := s.GetMagnet(ctx, id)
	if err != nil {
		return err
	}
	if !confirm {
		return platform.ConfirmRequired(DeleteStatement)
	}
	ap, err := s.d.Approvals.Direct(ctx, platform.ApprovalRequest{Kind: DeleteKind, SubjectKind: "lead_magnet", SubjectID: m.ID.String(),
		Summary: "Delete the register entry for " + m.Name + ".", Statement: deleteLoss(m.Name), Payload: map[string]any{"id": m.ID}})
	if err != nil {
		return err
	}
	if ap.ExecError != nil && *ap.ExecError != "" {
		return platform.Internal(errors.New(*ap.ExecError))
	}
	return nil
}

func deleteLoss(name string) string {
	return "Deletes the register entry for " + name + ". The page itself is not touched."
}

func (s *Service) registerKinds() {
	if _, ok := s.d.Approvals.Kind(DeleteKind); ok {
		return
	}
	_ = s.d.Approvals.RegisterKind(platform.ApprovalKind{Name: DeleteKind, Class: platform.ClassDestroy, DecideRole: platform.RoleManager,
		Execute: func(ctx context.Context, ap platform.Approval) (any, error) {
			var p struct {
				ID uuid.UUID `json:"id"`
			}
			if err := json.Unmarshal(ap.Payload, &p); err != nil {
				return nil, err
			}
			m, err := s.deleteNow(ctx, p.ID)
			if err != nil {
				return nil, err
			}
			return map[string]any{"deleted": m.ID, "name": m.Name}, nil
		}})
}

// MagnetFilter is GET /funnel/lead-magnets.
type MagnetFilter struct {
	Status string
	Limit  int
	Cursor string
}

// ListMagnets is the register with captures for live rows.
func (s *Service) ListMagnets(ctx context.Context, f MagnetFilter, sample bool) (LeadMagnetList, error) {
	if f.Status != "" && !slices.Contains(MagnetStatuses, f.Status) {
		return LeadMagnetList{}, platform.BadRequest("invalid_status", "Status is draft, live, paused or archived.")
	}
	if f.Limit <= 0 {
		f.Limit = platform.DefaultLimit
	}
	var items []LeadMagnet
	var next *string
	if sample {
		for _, m := range sampleMagnets(s.now()) {
			if f.Status == "" || m.Status == f.Status {
				items = append(items, m)
			}
		}
	} else {
		var after *magnetCursor
		if f.Cursor != "" {
			var c magnetCursor
			if err := platform.DecodeCursor(f.Cursor, &c); err != nil {
				return LeadMagnetList{}, err
			}
			after = &c
		}
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			items, err = listMagnets(ctx, tx, f.Status, f.Limit+1, after)
			return err
		})
		if err != nil {
			return LeadMagnetList{}, err
		}
		if len(items) > f.Limit {
			items = items[:f.Limit]
			last := items[len(items)-1]
			c := platform.EncodeCursor(magnetCursor{At: last.CreatedAt, ID: last.ID})
			next = &c
		}
	}
	if items == nil {
		items = []LeadMagnet{}
	}
	s.attachCaptures(ctx, items, sample)
	return LeadMagnetList{Items: items, NextCursor: next, Sample: sample}, nil
}

// attachCaptures fills each row's captures (§3.8): live rows with a URL
// count Trakyo leads that landed on it in the last 30 days; without a usable
// Trakyo (or when its read fails, or its leads carry no landing page) every
// row reads Not tracked, never 0.
func (s *Service) attachCaptures(ctx context.Context, items []LeadMagnet, sample bool) {
	setup := connections.SetupHref(SourceTrakyo)
	notTracked := func(reason string, link bool) *Captures {
		c := &Captures{State: "not_tracked", Reason: reason}
		if link {
			c.Setup = &setup
		}
		return c
	}
	var leads []LeadRow
	reason, link := "", false
	src, err := s.resolve(ctx, SourceTrakyo)
	switch {
	case err != nil:
		reason, link = "Trakyo's state couldn't be read.", true
	case sample:
		leads, err = s.leads(ctx, s.sampleSource(SourceTrakyo, src.status))
		if err != nil {
			reason = apiError(err).Message
		}
	case src.c == nil:
		reason, link = "Captures come from Trakyo. Connect it to count leads per page.", true
	default:
		if leads, err = s.leads(ctx, src); err != nil {
			reason, link = apiError(err).Message, true
		}
	}
	since := s.now().UTC().AddDate(0, 0, -30)
	for i := range items {
		m := &items[i]
		switch {
		case reason != "":
			m.Captures = notTracked(reason, link)
		case m.Status != "live":
			m.Captures = notTracked("Captures are counted for live pages.", false)
		case m.LiveURL == nil:
			m.Captures = notTracked("This page has no live link to match.", false)
		default:
			n, ok := CountCaptures(leads, *m.LiveURL, since)
			if !ok {
				m.Captures = notTracked("Trakyo's leads carry no landing page, so captures per page aren't tracked.", false)
				continue
			}
			m.Captures = &Captures{State: "tracked", Count: &n, Period: CapturesPeriod}
		}
	}
}

// mondayOf is the Monday (UTC) of t's week.
func mondayOf(t time.Time) time.Time {
	t = t.UTC()
	d := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
	return d.AddDate(0, 0, -((int(d.Weekday()) + 6) % 7))
}

// MagnetCharts is pages gone live per week over 12 weeks (pure) and where
// live pages land.
func MagnetCharts(all []LeadMagnet, now time.Time) LeadMagnetCharts {
	out := LeadMagnetCharts{Lands: map[string]int{"email": 0, "booking": 0}, Volume: map[string]int{}}
	for _, st := range MagnetStatuses {
		out.Volume[st] = 0
	}
	this := mondayOf(now)
	idx := map[string]int{}
	for i := 0; i < 12; i++ {
		ws := this.AddDate(0, 0, -7*(11-i)).Format("2006-01-02")
		idx[ws] = i
		out.WentLiveByWeek = append(out.WentLiveByWeek, WeekCount{WeekStart: ws})
	}
	for _, m := range all {
		out.Volume[m.Status]++
		if m.Status == "live" {
			out.Lands[m.Destination]++
		}
		if m.WentLiveAt != nil {
			if i, ok := idx[mondayOf(*m.WentLiveAt).Format("2006-01-02")]; ok {
				out.WentLiveByWeek[i].Count++
			}
		}
	}
	return out
}

// Charts is GET /funnel/lead-magnets/charts.
func (s *Service) Charts(ctx context.Context, sample bool) (LeadMagnetCharts, error) {
	var all []LeadMagnet
	if sample {
		all = sampleMagnets(s.now())
	} else {
		err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			all, err = allMagnets(ctx, tx)
			return err
		})
		if err != nil {
			return LeadMagnetCharts{}, err
		}
	}
	out := MagnetCharts(all, s.now())
	out.Sample = sample
	return out, nil
}
