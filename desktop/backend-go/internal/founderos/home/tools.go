package home

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type summaryArgs struct{}

// SummaryNeed is one Needs you title in home_summary.
type SummaryNeed struct {
	Kind  string `json:"kind"`
	Title string `json:"title"`
	Age   string `json:"age"`
}

// Summary is home_summary's data (§7). Spend is there only for managers
// and up, as on the card.
type Summary struct {
	NeedsYou *struct {
		Total int           `json:"total"`
		Top   []SummaryNeed `json:"top"`
	} `json:"needs_you,omitempty"`
	DoneToday *struct {
		Count   int    `json:"count"`
		Caption string `json:"caption"`
	} `json:"done_today,omitempty"`
	Computers *struct {
		Running      int      `json:"running"`
		PerHourCents *float64 `json:"per_hour_cents"`
	} `json:"computers,omitempty"`
	Spend *struct {
		KnownCents     *float64 `json:"known_cents"`
		BudgetCapCents *int64   `json:"budget_cap_cents"`
		Unpriced       int      `json:"unpriced"`
	} `json:"spend,omitempty"`
}

// BuildSummary reads the tool's data from a payload: sections that aren't
// ready or empty are left out.
func BuildSummary(p Payload) Summary {
	var out Summary
	ok := func(s Section) bool { return s.State == StateReady || s.State == StateEmpty }
	if s, has := p.Sections[SecNeedsYou]; has && ok(s) {
		if d, is := s.Data.(NeedsYou); is {
			v := &struct {
				Total int           `json:"total"`
				Top   []SummaryNeed `json:"top"`
			}{Total: d.Total, Top: []SummaryNeed{}}
			for _, r := range d.Rows {
				v.Top = append(v.Top, SummaryNeed{Kind: r.Kind, Title: r.Title, Age: r.Age})
			}
			out.NeedsYou = v
		}
	}
	if s, has := p.Sections[SecDoneToday]; has && ok(s) {
		if d, is := s.Data.(DoneToday); is {
			out.DoneToday = &struct {
				Count   int    `json:"count"`
				Caption string `json:"caption"`
			}{Count: d.Count, Caption: d.Caption}
		}
	}
	if s, has := p.Sections[SecComputers]; has && ok(s) {
		if d, is := s.Data.(Computers); is {
			out.Computers = &struct {
				Running      int      `json:"running"`
				PerHourCents *float64 `json:"per_hour_cents"`
			}{Running: len(d.Rows), PerHourCents: d.PerHourCents}
		}
	}
	if s, has := p.Sections[SecSpend]; has && ok(s) {
		if d, is := s.Data.(SpendPeriod); is {
			v := &struct {
				KnownCents     *float64 `json:"known_cents"`
				BudgetCapCents *int64   `json:"budget_cap_cents"`
				Unpriced       int      `json:"unpriced"`
			}{KnownCents: d.KnownCents, Unpriced: d.UnpricedEvents}
			if d.Budget != nil {
				c := d.Budget.CapCents
				v.BudgetCapCents = &c
			}
			out.Spend = v
		}
	}
	return out
}

// Line is the summary as one sentence for the tool row.
func (s Summary) Line() string {
	var parts []string
	if s.NeedsYou != nil {
		parts = append(parts, fmt.Sprintf("%d need you", s.NeedsYou.Total))
	}
	if s.DoneToday != nil {
		parts = append(parts, fmt.Sprintf("%d done today", s.DoneToday.Count))
	}
	if s.Computers != nil {
		parts = append(parts, plural(s.Computers.Running, "computer", "computers")+" running")
	}
	if s.Spend != nil && s.Spend.KnownCents != nil {
		parts = append(parts, Dollars(*s.Spend.KnownCents)+" this month")
	}
	if len(parts) == 0 {
		return "Home has nothing to report."
	}
	return "Home: " + strings.Join(parts, ", ") + "."
}

// registerTools adds home_summary (§7): a read of the same payload the
// card grid shows, for the acting user's role.
func registerTools(d *platform.Deps) {
	s := From(d)
	agents.RegisterTool(d, agents.Tool{
		Name: "home_summary", Module: Module, Class: platform.ClassRead, Args: summaryArgs{},
		Description: "What is waiting on you, what got done today, which computers are running at what rate and (managers and up) this month's spend against the budget, from the Home owner view. No model call.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			p := s.Get(tc.Ctx, Options{Sections: map[string]bool{SecNeedsYou: true, SecDoneToday: true, SecComputers: true, SecSpend: true}})
			sum := BuildSummary(p)
			return agents.ToolResult{Summary: sum.Line(), Data: sum, Links: []agents.Link{{Label: "Open Home", Href: "/"}}}, nil
		},
	})
}
