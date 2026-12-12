// Package tools registers M11 Usage's agent tools (spec/modules/
// M11-usage.md §7) through M05's registry: two reads, no writes (people set
// budgets). It lives apart from usage because agents reaches usage through
// llm.
package tools

import (
	"encoding/json"
	"fmt"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// SummaryArgs is usage_summary.
type SummaryArgs struct {
	Period string `json:"period,omitempty" enum:"day,week,month" desc:"day, week (from Monday) or month; default month"`
	By     string `json:"by,omitempty" enum:"agent,computer,module,kind" desc:"split the total by this"`
}

// BudgetArgs is usage_budget_status (§7 budget_status; the registry requires the usage_ prefix).
type BudgetArgs struct {
	ScopeKind string `json:"scope_kind,omitempty" enum:"workspace,module,agent,computer,person,kind"`
	ScopeID   string `json:"scope_id,omitempty"`
}

// SummaryRow is one split row as the model reads it.
type SummaryRow struct {
	Label        string   `json:"label"`
	Cents        *float64 `json:"cents"`
	NotReported  int      `json:"not_reported"`
	SharePercent *float64 `json:"share_percent"`
}

// Register adds usage_summary and usage_budget_status.
func Register(d *platform.Deps) {
	if usage.From(d) == nil {
		return
	}
	agents.RegisterTool(d, agents.Tool{
		Name: "usage_summary", Module: usage.Module, Class: platform.ClassRead, Args: SummaryArgs{},
		Description: "The workspace's spend for a day, week or month, in cents, optionally split by agent, computer, module or kind. Costs a provider didn't report are counted as not reported, never as 0.",
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			var in SummaryArgs
			if len(args) > 0 {
				if err := json.Unmarshal(args, &in); err != nil {
					return agents.ToolResult{}, platform.BadRequest("invalid_args", "The arguments don't match the tool's schema.")
				}
			}
			s := usage.From(tc.Deps)
			p, err := s.ParsePeriod(tc.Ctx, in.Period, "")
			if err != nil {
				return agents.ToolResult{}, err
			}
			sum, err := s.Summary(tc.Ctx, p)
			if err != nil {
				return agents.ToolResult{}, err
			}
			data := map[string]any{"period": p.Label, "cents": sum.Total.Cents, "not_reported": sum.Total.UnknownCount,
				"previous_cents": sum.Previous.Cents, "budgets_at_risk": len(sum.BudgetsAtRisk)}
			if in.By != "" {
				b, err := s.Breakdown(tc.Ctx, p, in.By, nil)
				if err != nil {
					return agents.ToolResult{}, err
				}
				rows := make([]SummaryRow, 0, len(b.Rows))
				for _, r := range b.Rows {
					rows = append(rows, SummaryRow{Label: r.Label, Cents: r.Cents, NotReported: r.UnknownCount, SharePercent: r.SharePct})
				}
				data["rows"] = rows
			}
			text := "Not reported"
			if sum.Total.Cents != nil {
				text = platform.Money(*sum.Total.Cents)
			}
			if sum.Total.UnknownCount > 0 {
				text += fmt.Sprintf(" + %d not reported", sum.Total.UnknownCount)
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%s: %s.", p.Label, text), Data: data,
				Links: []agents.Link{{Label: "Usage", Href: "/usage"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "usage_budget_status", Module: usage.Module, Class: platform.ClassRead, Args: BudgetArgs{},
		Description: "The workspace's monthly budgets with used, held, cap and level (ok, alert or over). A hard-stop budget at its cap refuses paid actions.",
		Run: func(tc agents.ToolCtx, args json.RawMessage) (agents.ToolResult, error) {
			var in BudgetArgs
			if len(args) > 0 {
				if err := json.Unmarshal(args, &in); err != nil {
					return agents.ToolResult{}, platform.BadRequest("invalid_args", "The arguments don't match the tool's schema.")
				}
			}
			bs, err := usage.From(tc.Deps).ListBudgets(tc.Ctx)
			if err != nil {
				return agents.ToolResult{}, err
			}
			out := []map[string]any{}
			for _, b := range bs {
				if in.ScopeKind != "" && b.ScopeKind != in.ScopeKind {
					continue
				}
				if in.ScopeID != "" && (b.ScopeID == nil || *b.ScopeID != in.ScopeID) {
					continue
				}
				out = append(out, map[string]any{"label": b.Label, "scope_kind": b.ScopeKind, "scope_id": b.ScopeID, "cap_cents": b.CapCents,
					"used_cents": b.Spent.Cents, "not_reported": b.Spent.UnknownCount, "held_cents": b.HeldCents, "level": b.Level, "hard_stop": b.HardStop})
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d budgets.", len(out)), Data: map[string]any{"budgets": out},
				Links: []agents.Link{{Label: "Budgets", Href: "/usage/budgets"}}}, nil
		},
	})
}
