// Package usage is the `ledger` part of M11 Usage (spec/modules/M11-usage.md):
// the one writer for fos_usage_events (rollups and attribution are kept by
// triggers in the same transaction), the budget source behind the platform
// spend gate (X12), calibrated estimates, alerts, the MIOSA credits and
// session pull, and the budgets API. The screens are P6.
package usage

import (
	"time"

	"github.com/google/uuid"
)

// Module is the fos_modules id.
const Module = "usage"

// Money is §5 Money: cents is null only when every event in it is unknown.
type Money struct {
	Cents        *float64 `json:"cents"`
	KnownCents   float64  `json:"known_cents"`
	UnknownCount int      `json:"unknown_count"`
	Credits      *float64 `json:"credits"`
}

// money builds Money from sums: null cents when nothing is known.
func money(known float64, known_n, unknown int, credits *float64) Money {
	m := Money{KnownCents: known, UnknownCount: unknown, Credits: credits}
	if known_n > 0 || unknown == 0 {
		v := known
		m.Cents = &v
	}
	return m
}

// Scope kinds a budget can have (fos_budgets.scope_kind).
var ScopeKinds = []string{"workspace", "module", "agent", "computer", "person", "kind"}

// Level is a budget's state this month.
type Level string

const (
	LevelOK    Level = "ok"
	LevelAlert Level = "alert"
	LevelOver  Level = "over"
)

// Calibration is an estimate key's learned ratio (shown once samples >= 5).
type Calibration struct {
	Key     string  `json:"key"`
	Ratio   float64 `json:"ratio"`
	Samples int     `json:"samples"`
}

// BudgetStatus is §5.3 BudgetStatus.
type BudgetStatus struct {
	ID          uuid.UUID    `json:"id"`
	ScopeKind   string       `json:"scope_kind"`
	ScopeID     *string      `json:"scope_id"`
	Label       string       `json:"label"`
	CapCents    int64        `json:"cap_cents"`
	AlertPct    int          `json:"alert_pct"`
	HardStop    bool         `json:"hard_stop"`
	PeriodStart string       `json:"period_start"`
	Spent       Money        `json:"spent"`
	HeldCents   float64      `json:"held_cents"`
	Pct         *float64     `json:"pct"`
	Level       Level        `json:"level"`
	LastAlertAt *time.Time   `json:"last_alert_at"`
	Calibration *Calibration `json:"calibration"`
}

// BudgetInput is POST /budgets.
type BudgetInput struct {
	ScopeKind string  `json:"scope_kind"`
	ScopeID   *string `json:"scope_id"`
	CapCents  int64   `json:"cap_cents"`
	AlertPct  *int    `json:"alert_pct"`
	HardStop  *bool   `json:"hard_stop"`
}

// BudgetPatch is PATCH /budgets/:id.
type BudgetPatch struct {
	CapCents *int64 `json:"cap_cents"`
	AlertPct *int   `json:"alert_pct"`
	HardStop *bool  `json:"hard_stop"`
}

// Decision is the agent rule of §6.1 (5): whether a spend runs inline or
// needs approval, and why.
type Decision struct {
	AutoApprove bool   `json:"auto_approve"`
	Refused     bool   `json:"refused"`
	Reason      string `json:"reason"`
}

// Recipient kinds for alerts.
const (
	NotifyAlert = "fos.budget.alert"
	NotifyCap   = "fos.budget.cap"
	NotifyLow   = "fos.credits.low"
	NotifyExp   = "fos.credits.expiring"
)
