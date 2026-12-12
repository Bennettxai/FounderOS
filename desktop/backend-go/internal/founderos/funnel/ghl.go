package funnel

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// GoHighLevel (§6.1): pipelines with their stages, and opportunities. Shapes
// pinned by testdata/ghl_*.json (GHL API v2 public reference and GladOS
// lib/funnel-ghl.ts; unverified live, SPEC §13.1).

// GHLBase is the GoHighLevel API v2 root; GHLVersion its Version header.
const (
	GHLBase    = "https://services.leadconnectorhq.com"
	GHLVersion = "2021-07-28"
	// GHLPageCap is the most opportunity pages (of 100) one pull reads.
	GHLPageCap = 10
)

// GHLPipeline is one pipeline of GET /opportunities/pipelines.
type GHLPipeline struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Stages []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Position *int   `json:"position,omitempty"`
	} `json:"stages"`
}

// GHLOpportunity is one record of GET /opportunities/search.
type GHLOpportunity struct {
	ID                 string   `json:"id"`
	Name               string   `json:"name"`
	PipelineID         string   `json:"pipelineId"`
	PipelineStageID    string   `json:"pipelineStageId"`
	Status             string   `json:"status"` // open, won, lost, abandoned
	MonetaryValue      *float64 `json:"monetaryValue,omitempty"`
	Currency           string   `json:"currency,omitempty"`
	CreatedAt          string   `json:"createdAt,omitempty"`
	UpdatedAt          string   `json:"updatedAt,omitempty"`
	LastStatusChangeAt string   `json:"lastStatusChangeAt,omitempty"`
	LastStageChangeAt  string   `json:"lastStageChangeAt,omitempty"`
	ContactID          string   `json:"contactId,omitempty"`
	Contact            *struct {
		Name        string `json:"name"`
		Email       string `json:"email"`
		Phone       string `json:"phone"`
		CompanyName string `json:"companyName"`
	} `json:"contact,omitempty"`
	Source       string `json:"source,omitempty"`
	Attributions []struct {
		UTMSource string `json:"utmSource"`
		Medium    string `json:"medium"`
	} `json:"attributions,omitempty"`
	CustomFields []struct {
		ID         string          `json:"id"`
		FieldValue json.RawMessage `json:"fieldValue"`
	} `json:"customFields,omitempty"`
}

// GHLRaw is one pull.
type GHLRaw struct {
	LocationID    string           `json:"location_id"`
	Pipelines     []GHLPipeline    `json:"pipelines"`
	Opportunities []GHLOpportunity `json:"opportunities"`
	Truncated     bool             `json:"truncated"`
}

var isoStamp = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T`)

type ghlStage struct {
	idx, count int
	name       string
}

func ghlFilled(o GHLOpportunity, field string) bool {
	switch field {
	case "value":
		return o.MonetaryValue != nil && *o.MonetaryValue > 0
	case "email":
		return o.Contact != nil && strings.TrimSpace(o.Contact.Email) != ""
	case "phone":
		return o.Contact != nil && strings.TrimSpace(o.Contact.Phone) != ""
	case "source":
		return strings.TrimSpace(o.Source) != ""
	}
	for _, f := range o.CustomFields {
		if f.ID != field {
			continue
		}
		v := strings.TrimSpace(string(f.FieldValue))
		return v != "" && v != "null" && v != `""` && v != "[]"
	}
	return false
}

// MapGHL maps GoHighLevel opportunities by pipeline position (§6.2): a won
// opportunity is converted regardless of stage; lost and abandoned leave the
// funnel and are counted; an unknown pipeline or stage is skipped.
func MapGHL(raw GHLRaw, cfg mapConfig, now time.Time) SourceResult {
	out := SourceResult{Total: len(raw.Opportunities), Truncated: raw.Truncated}
	stages := map[string]ghlStage{}
	seen := map[string]bool{}
	for _, p := range raw.Pipelines {
		ordered := append(p.Stages[:0:0], p.Stages...)
		sort.SliceStable(ordered, func(a, b int) bool {
			if ordered[a].Position == nil || ordered[b].Position == nil {
				return false
			}
			return *ordered[a].Position < *ordered[b].Position
		})
		for i, s := range ordered {
			stages[p.ID+":"+s.ID] = ghlStage{idx: i, count: len(ordered), name: strings.TrimSpace(s.Name)}
			if !seen[s.Name] {
				seen[s.Name] = true
				out.Stages = append(out.Stages, strings.TrimSpace(s.Name))
			}
		}
	}
	for _, o := range raw.Opportunities {
		status := strings.ToLower(o.Status)
		if status == "lost" || status == "abandoned" {
			out.Excluded++
			continue
		}
		st, ok := stages[o.PipelineID+":"+o.PipelineStageID]
		if !ok || o.ID == "" {
			out.Skipped++
			continue
		}
		won := status == "won"
		var stage Stage
		switch m, saved := cfg.maps[st.name]; {
		case won:
			stage = StageConverted
		case saved:
			stage = m
		default:
			stage = PositionStage(st.idx, st.count, st.name)
		}
		if stage == StageExcluded {
			out.Excluded++
			continue
		}
		created := dateOnly(o.CreatedAt)
		if !validDate(created) {
			out.Skipped++
			continue
		}
		since := created
		for _, v := range []string{o.LastStageChangeAt, o.LastStatusChangeAt, o.UpdatedAt} {
			if validDate(dateOnly(v)) {
				since = dateOnly(v)
				break
			}
		}
		var via []string
		seenVia := map[string]bool{}
		add := func(v string) {
			v = strings.TrimSpace(v)
			if v != "" && !isoStamp.MatchString(v) && !seenVia[v] {
				seenVia[v] = true
				via = append(via, v)
			}
		}
		add(o.Source)
		for _, a := range o.Attributions {
			add(a.UTMSource)
			add(a.Medium)
		}
		label := "Opportunity created in GoHighLevel"
		if len(via) > 0 {
			label += ", via " + strings.Join(via, ", ")
		}
		name := strings.TrimSpace(o.Name)
		d := draft{source: SourceGHL, recordID: o.ID, extStage: st.name, stage: stage, won: won,
			createdAt: created, stageSince: since, created: label, via: via}
		if o.Contact != nil {
			d.person, d.email, d.phone, d.company = o.Contact.Name, o.Contact.Email, o.Contact.Phone, o.Contact.CompanyName
			if strings.TrimSpace(o.Contact.Name) != "" {
				name = strings.TrimSpace(o.Contact.Name)
			}
		}
		if name == "" {
			name = "Unnamed opportunity"
		}
		d.name = name
		if o.MonetaryValue != nil && *o.MonetaryValue > 0 {
			code := strings.ToUpper(strings.TrimSpace(o.Currency))
			if code == "" {
				code = "USD"
			}
			d.value = &Money{Amount: *o.MonetaryValue, Currency: code}
		}
		if raw.LocationID != "" && o.ContactID != "" {
			d.crmURL = "https://app.gohighlevel.com/v2/location/" + url.PathEscape(raw.LocationID) + "/contacts/detail/" + url.PathEscape(o.ContactID)
		}
		d.likelihood, d.filled = Likelihood(cfg.fields, func(f string) bool { return ghlFilled(o, f) })
		out.Journeys = append(out.Journeys, finish(d, now))
	}
	sortFreshest(out.Journeys)
	return out
}

// pullGHL reads the pipelines, then opportunities 100 a page up to the cap,
// peeking one page past it so unread records are reported.
func pullGHL(ctx context.Context, c *client) (GHLRaw, error) {
	raw := GHLRaw{LocationID: c.location}
	var pipes struct {
		Pipelines []GHLPipeline `json:"pipelines"`
	}
	loc := url.QueryEscape(c.location)
	if err := c.do(ctx, http.MethodGet, "/opportunities/pipelines?locationId="+loc, nil, "", &pipes); err != nil {
		return raw, err
	}
	raw.Pipelines = pipes.Pipelines
	page := func(n int) ([]GHLOpportunity, error) {
		var p struct {
			Opportunities []GHLOpportunity `json:"opportunities"`
		}
		err := c.do(ctx, http.MethodGet, "/opportunities/search?location_id="+loc+"&limit=100&page="+strconv.Itoa(n), nil, "", &p)
		return p.Opportunities, err
	}
	full := false
	for n := 1; n <= GHLPageCap; n++ {
		batch, err := page(n)
		if err != nil {
			return raw, err
		}
		raw.Opportunities = append(raw.Opportunities, batch...)
		full = len(batch) == 100
		if !full {
			break
		}
	}
	if full {
		more, err := page(GHLPageCap + 1)
		if err != nil {
			return raw, err
		}
		raw.Truncated = len(more) > 0
	}
	return raw, nil
}
