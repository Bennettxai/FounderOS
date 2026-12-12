package canvas

import (
	"context"
	"sort"
)

// ---- the widget catalog (C §3.9, C-43) ----

// Widget is one entry of GET /canvas/widgets.
type Widget struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Default WH       `json:"default"`
	Needs   []string `json:"needs"`
}

// ManifestWidget is a K8 manifest's widgets entry ({id, title, default}).
type ManifestWidget struct {
	ID      string
	Title   string
	Default WH
}

// WidgetSource lists the widgets of every K8 manifest served to the caller
// (P's registry: the 12 Home widgets, P-19). P registers it at boot with
// SetWidgetSource; until it does, the catalog is C's own widgets only.
type WidgetSource func(ctx context.Context) ([]ManifestWidget, error)

// ActivityWidget is C's own Space activity widget, read from the op journal.
var ActivityWidget = Widget{Key: "canvas.activity", Label: "Space activity", Default: WH{W: 360, H: 320}, Needs: []string{}}

// SetWidgetSource installs P's manifest widgets.
func (s *Service) SetWidgetSource(src WidgetSource) {
	s.widgetsMu.Lock()
	s.widgets = src
	s.widgetsMu.Unlock()
}

// Widgets is the catalog: every served manifest's widgets, then Space
// activity. Sizes are clamped to the widget kind's min and max.
func (s *Service) Widgets(ctx context.Context) ([]Widget, error) {
	s.widgetsMu.RLock()
	src := s.widgets
	s.widgetsMu.RUnlock()
	_, lo, hi, _ := kindSize("widget")
	out := []Widget{}
	if src != nil {
		mw, err := src(ctx)
		if err != nil {
			return nil, err
		}
		seen := map[string]bool{ActivityWidget.Key: true}
		for _, w := range mw {
			if w.ID == "" || seen[w.ID] {
				continue
			}
			seen[w.ID] = true
			out = append(out, Widget{Key: w.ID, Label: w.Title, Default: clampSize(w.Default, lo, hi), Needs: []string{}})
		}
	}
	return append(out, ActivityWidget), nil
}

// ---- table sources (C §3.9, C-45) ----

// Column is one column a table source offers.
type Column struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// TableSource is a read-only view over one 2.1 list endpoint. The window
// reads Endpoint with the member's own session, so the endpoint's role and
// tenancy apply unchanged; Rows is the dotted path to the row array in its
// body. There are no writable sources in 2.2 (Q-C-6), so K2's edit_cell
// grants nothing. GuestSafe marks a source with no personal data (CR63):
// only such a table may reach a guest.
type TableSource struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Endpoint string   `json:"endpoint"`
	Query    string   `json:"query,omitempty"`
	Rows     string   `json:"rows"`
	Columns  []Column `json:"columns"`
	Module   string   `json:"module"`
	// MinRole is the endpoint's own minimum role: the Add menu hides the
	// source below it, and a placed window says it isn't available for the
	// role (the endpoint would answer 403 anyway).
	MinRole   string `json:"min_role"`
	GuestSafe bool   `json:"guest_safe"`
}

// TableSources is the registry. Every endpoint is a GET route of class read
// (TestTableSourcesReadOnly).
var TableSources = []TableSource{
	{
		Key: "funnel.leads", Label: "Funnel leads", Module: "funnel", MinRole: "member",
		Endpoint: "/api/v1/fos/funnel/attribution/leads", Rows: "items",
		Columns: []Column{{"name", "Name"}, {"email", "Email"}, {"warmth", "Warmth"}, {"score", "Score"}, {"created_at", "Created"}},
		// Leads are people's personal data (CR63).
		GuestSafe: false,
	},
	{
		Key: "contentlab.ideas", Label: "Content Lab ideas", Module: "contentlab", MinRole: "member",
		Endpoint: "/api/v1/fos/lab/pages/ideas", Rows: "ideas.items",
		Columns:   []Column{{"title", "Title"}, {"format", "Format"}, {"state", "State"}, {"score", "Score"}, {"created_at", "Created"}},
		GuestSafe: false,
	},
	{
		Key: "studio.tracker", Label: "Studio tracker", Module: "studio", MinRole: "manager",
		Endpoint: "/api/v1/fos/studio/tracker", Query: "sheet=videos", Rows: "rows",
		// The tracker serves its own columns; these are the defaults shown.
		Columns:   []Column{{"title", "Title"}, {"status", "Status"}},
		GuestSafe: false,
	},
	{
		Key: "usage.spend", Label: "Usage spend", Module: "usage", MinRole: "member",
		Endpoint: "/api/v1/fos/usage/events", Rows: "items",
		Columns:   []Column{{"at", "When"}, {"kind", "Kind"}, {"module", "Module"}, {"provider", "Provider"}, {"cost_cents", "Cost (cents)"}},
		GuestSafe: false,
	},
}

// TableSourceByKey finds a source.
func TableSourceByKey(key string) (TableSource, bool) {
	for _, t := range TableSources {
		if t.Key == key {
			return t, true
		}
	}
	return TableSource{}, false
}

// sortedWidgetKeys is for tests.
func sortedWidgetKeys(ws []Widget) []string {
	out := make([]string, 0, len(ws))
	for _, w := range ws {
		out = append(out, w.Key)
	}
	sort.Strings(out)
	return out
}
