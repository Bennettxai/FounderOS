package funnel

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

// Attio (§6.1): deals with their stage status and active_from, value and the
// qualification fields, joined to people and companies. The shapes are the
// slice FounderOS reads, pinned by testdata/attio_*.json (from Attio's public
// API reference and GladOS lib/funnel-live.ts; unverified live, SPEC §13.1).

// AttioBase is Attio's API root.
const AttioBase = "https://api.attio.com"

// AttioDealCap is the most deals one pull reads; past it the pull says so.
const AttioDealCap = 2000

type attioRecordID struct {
	RecordID string `json:"record_id"`
}

// AttioDeal is one record of POST /v2/objects/deals/records/query. Values are
// kept raw so any mapped qualification field can be checked.
type AttioDeal struct {
	ID        attioRecordID              `json:"id"`
	CreatedAt string                     `json:"created_at"`
	WebURL    string                     `json:"web_url,omitempty"`
	Values    map[string]json.RawMessage `json:"values"`
}

// AttioContact is a joined person.
type AttioContact struct {
	Person, Email, Phone, Role, LinkedIn string
}

// AttioRaw is one pull: the stage statuses in Attio's order, the deals and
// the joined people and companies.
type AttioRaw struct {
	Statuses  []string                `json:"statuses"`
	Deals     []AttioDeal             `json:"deals"`
	People    map[string]AttioContact `json:"people"`
	Companies map[string]string       `json:"companies"`
	Truncated bool                    `json:"truncated"`
}

// SourceResult is one CRM source mapped into journeys.
type SourceResult struct {
	Journeys  []Journey
	Excluded  int // Closed Lost (Attio), lost or abandoned (GHL), and maps to excluded
	Skipped   int // records whose stage is unknown or malformed
	Total     int
	Truncated bool
	Stages    []string // the source's external stage names, in order
}

// mapConfig is how one source's records map: the saved stage maps and the
// likelihood fields (nil fields means Not scored).
type mapConfig struct {
	maps   map[string]Stage
	fields []LikelihoodField
}

func firstValue[T any](raw json.RawMessage) (T, bool) {
	var zero T
	var arr []T
	if len(raw) == 0 || json.Unmarshal(raw, &arr) != nil || len(arr) == 0 {
		return zero, false
	}
	return arr[0], true
}

func filledArray(raw json.RawMessage) bool {
	var arr []json.RawMessage
	return len(raw) > 0 && json.Unmarshal(raw, &arr) == nil && len(arr) > 0
}

type attioStage struct {
	Status struct {
		Title string `json:"title"`
	} `json:"status"`
	ActiveFrom string `json:"active_from"`
}

type attioValue struct {
	CurrencyValue *float64 `json:"currency_value"`
	CurrencyCode  string   `json:"currency_code"`
}

func attioFilled(d AttioDeal, field string) bool {
	switch field {
	case "value":
		v, ok := firstValue[attioValue](d.Values["value"])
		return ok && v.CurrencyValue != nil && *v.CurrencyValue > 0
	case "timeline":
		return filledArray(d.Values["timeline"]) || filledArray(d.Values["timeline_2"])
	}
	return filledArray(d.Values[field])
}

// MapAttio maps raw Attio deals into journeys (§6.2). Closed Lost (and any
// stage mapped to excluded) leaves the funnel but is counted; a stage that
// is neither mapped nor in Attio's status list is skipped, never fatal.
func MapAttio(raw AttioRaw, cfg mapConfig, now time.Time) SourceResult {
	out := SourceResult{Total: len(raw.Deals), Truncated: raw.Truncated, Stages: raw.Statuses}
	order := map[string]int{}
	for i, s := range raw.Statuses {
		order[s] = i
	}
	for _, deal := range raw.Deals {
		st, _ := firstValue[attioStage](deal.Values["stage"])
		title := strings.TrimSpace(st.Status.Title)
		stage, ok := attioStageFor(title, cfg.maps, order, len(raw.Statuses))
		if !ok || deal.ID.RecordID == "" {
			out.Skipped++
			continue
		}
		if stage == StageExcluded {
			out.Excluded++
			continue
		}
		created := dateOnly(deal.CreatedAt)
		if !validDate(created) {
			out.Skipped++
			continue
		}
		since := dateOnly(st.ActiveFrom)
		if !validDate(since) {
			since = created
		}
		name := "Unnamed deal"
		if n, ok := firstValue[struct {
			Value string `json:"value"`
		}](deal.Values["name"]); ok && strings.TrimSpace(n.Value) != "" {
			name = strings.TrimSpace(n.Value)
		}
		d := draft{source: SourceAttio, recordID: deal.ID.RecordID, name: name, extStage: title, stage: stage,
			createdAt: created, stageSince: since, crmURL: deal.WebURL, created: "Deal created in Attio"}
		if v, ok := firstValue[attioValue](deal.Values["value"]); ok && v.CurrencyValue != nil && *v.CurrencyValue > 0 {
			code := strings.ToUpper(strings.TrimSpace(v.CurrencyCode))
			if code == "" {
				code = "USD"
			}
			d.value = &Money{Amount: *v.CurrencyValue, Currency: code}
		}
		if p, ok := firstValue[struct {
			Target string `json:"target_record_id"`
		}](deal.Values["associated_people"]); ok {
			if c, ok := raw.People[p.Target]; ok {
				d.person, d.email, d.phone, d.role, d.linkedin = c.Person, c.Email, c.Phone, c.Role, c.LinkedIn
			}
		}
		if co, ok := firstValue[struct {
			Target string `json:"target_record_id"`
		}](deal.Values["associated_company"]); ok {
			d.company = raw.Companies[co.Target]
		}
		d.likelihood, d.filled = Likelihood(cfg.fields, func(f string) bool { return attioFilled(deal, f) })
		out.Journeys = append(out.Journeys, finish(d, now))
	}
	sortFreshest(out.Journeys)
	return out
}

// attioStageFor is a saved map, then the default map, then the position rule
// on Attio's status order.
func attioStageFor(title string, saved map[string]Stage, order map[string]int, count int) (Stage, bool) {
	if title == "" {
		return "", false
	}
	if s, ok := saved[title]; ok {
		return s, true
	}
	if s, ok := AttioDefaultMap[title]; ok {
		return s, true
	}
	if i, ok := order[title]; ok {
		return PositionStage(i, count, title), true
	}
	return "", false
}

// ---- the live pull ----

type attioPage struct {
	Data []AttioDeal `json:"data"`
}

type attioStatuses struct {
	Data []struct {
		Title      string `json:"title"`
		IsArchived bool   `json:"is_archived"`
	} `json:"data"`
}

type attioPerson struct {
	ID     attioRecordID `json:"id"`
	Values struct {
		Name []struct {
			FullName string `json:"full_name"`
		} `json:"name"`
		Emails []struct {
			Email string `json:"email_address"`
		} `json:"email_addresses"`
		Phones []struct {
			Phone string `json:"phone_number"`
		} `json:"phone_numbers"`
		JobTitle []struct {
			Value string `json:"value"`
		} `json:"job_title"`
		LinkedIn []struct {
			Value string `json:"value"`
		} `json:"linkedin"`
	} `json:"values"`
}

type attioCompany struct {
	ID     attioRecordID `json:"id"`
	Values struct {
		Name []struct {
			Value string `json:"value"`
		} `json:"name"`
	} `json:"values"`
}

// pullAttio reads the statuses, every deal up to the cap (500 a page), then
// joins people and companies (100 ids per filter). A failed join is a
// partial join: deals render without contact facts rather than guessed ones.
func pullAttio(ctx context.Context, c *client) (AttioRaw, error) {
	raw := AttioRaw{People: map[string]AttioContact{}, Companies: map[string]string{}}
	var st attioStatuses
	if err := c.do(ctx, http.MethodGet, "/v2/objects/deals/attributes/stage/statuses", nil, "", &st); err != nil {
		return raw, err
	}
	for _, s := range st.Data {
		if !s.IsArchived && strings.TrimSpace(s.Title) != "" {
			raw.Statuses = append(raw.Statuses, strings.TrimSpace(s.Title))
		}
	}
	query := func(limit, offset int) ([]AttioDeal, error) {
		var p attioPage
		err := c.do(ctx, http.MethodPost, "/v2/objects/deals/records/query", map[string]int{"limit": limit, "offset": offset}, "", &p)
		return p.Data, err
	}
	full := false
	for offset := 0; offset < AttioDealCap; offset += 500 {
		page, err := query(500, offset)
		if err != nil {
			return raw, err
		}
		raw.Deals = append(raw.Deals, page...)
		full = len(page) == 500
		if !full {
			break
		}
	}
	if full {
		more, err := query(1, AttioDealCap)
		if err != nil {
			return raw, err
		}
		raw.Truncated = len(more) > 0
	}
	var personIDs, companyIDs []string
	seenP, seenC := map[string]bool{}, map[string]bool{}
	for _, d := range raw.Deals {
		if p, ok := firstValue[struct {
			Target string `json:"target_record_id"`
		}](d.Values["associated_people"]); ok && p.Target != "" && !seenP[p.Target] {
			seenP[p.Target] = true
			personIDs = append(personIDs, p.Target)
		}
		if co, ok := firstValue[struct {
			Target string `json:"target_record_id"`
		}](d.Values["associated_company"]); ok && co.Target != "" && !seenC[co.Target] {
			seenC[co.Target] = true
			companyIDs = append(companyIDs, co.Target)
		}
	}
	for i := 0; i < len(personIDs); i += 100 {
		var page struct {
			Data []attioPerson `json:"data"`
		}
		body := map[string]any{"filter": map[string]any{"record_id": map[string]any{"$in": personIDs[i:min(i+100, len(personIDs))]}}, "limit": 500}
		if c.do(ctx, http.MethodPost, "/v2/objects/people/records/query", body, "", &page) != nil {
			break
		}
		for _, p := range page.Data {
			ct := AttioContact{}
			if len(p.Values.Name) > 0 {
				ct.Person = p.Values.Name[0].FullName
			}
			if len(p.Values.Emails) > 0 {
				ct.Email = p.Values.Emails[0].Email
			}
			if len(p.Values.Phones) > 0 {
				ct.Phone = p.Values.Phones[0].Phone
			}
			if len(p.Values.JobTitle) > 0 {
				ct.Role = p.Values.JobTitle[0].Value
			}
			if len(p.Values.LinkedIn) > 0 {
				ct.LinkedIn = p.Values.LinkedIn[0].Value
			}
			raw.People[p.ID.RecordID] = ct
		}
	}
	for i := 0; i < len(companyIDs); i += 100 {
		var page struct {
			Data []attioCompany `json:"data"`
		}
		body := map[string]any{"filter": map[string]any{"record_id": map[string]any{"$in": companyIDs[i:min(i+100, len(companyIDs))]}}, "limit": 500}
		if c.do(ctx, http.MethodPost, "/v2/objects/companies/records/query", body, "", &page) != nil {
			break
		}
		for _, co := range page.Data {
			if len(co.Values.Name) > 0 {
				raw.Companies[co.ID.RecordID] = co.Values.Name[0].Value
			}
		}
	}
	return raw, nil
}
