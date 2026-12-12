package connections

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

// Agent tools (§7). Names follow the M05 registry rule (<module>_<verb>).
// Nothing here sets, rotates, removes or reads a secret, starts or ends
// OAuth, or writes config; TestConnectionsToolsReadOnly pins that.

// Tool is one agent tool. M05's registry adapts it when it lands.
type Tool struct {
	Name        string
	Class       platform.ActionClass
	Description string
	Args        any
	Run         func(ctx context.Context, args json.RawMessage) (any, error)
}

// ListArgs are connections_list's args.
type ListArgs struct {
	Category string `json:"category,omitempty"`
	State    string `json:"state,omitempty"`
}

// SlugArgs are connections_get's and connections_test's args.
type SlugArgs struct {
	Slug string `json:"slug"`
}

// Tools returns M10's agent tools.
func (s *Service) Tools() []Tool {
	return []Tool{
		{Name: "connections_list", Class: platform.ClassRead, Args: ListArgs{},
			Description: "Every connection with its honest state (live, key_saved, error, not_set_up), whether it is usable, and why.",
			Run: func(ctx context.Context, raw json.RawMessage) (any, error) {
				var a ListArgs
				if len(raw) > 0 && json.Unmarshal(raw, &a) != nil {
					return nil, platform.BadRequest("invalid_args", "Args must be {category?, state?}.")
				}
				f := Filter{Category: a.Category}
				if a.State != "" {
					if !State(a.State).Valid() {
						return nil, platform.BadRequest("invalid_args", "state must be live, key_saved, error or not_set_up.")
					}
					f.State = State(a.State)
				}
				l, err := s.List(ctx, f)
				if err != nil {
					return nil, err
				}
				out := []map[string]any{}
				for _, v := range l.Items {
					out = append(out, map[string]any{"slug": v.Slug, "name": v.Name, "category": v.Category, "state": v.State, "usable": v.Usable, "detail": v.Detail})
				}
				return out, nil
			}},
		{Name: "connections_get", Class: platform.ClassRead, Args: SlugArgs{},
			Description: "One connection with its capabilities and its Set up link. No fields and no key endings.",
			Run: func(ctx context.Context, raw json.RawMessage) (any, error) {
				var a SlugArgs
				if json.Unmarshal(raw, &a) != nil || a.Slug == "" {
					return nil, platform.BadRequest("invalid_args", "Args must be {slug}.")
				}
				d, err := s.Get(ctx, a.Slug)
				if err != nil {
					return nil, err
				}
				return d.EntryView, nil
			}},
		{Name: "connections_test", Class: platform.ClassRead, Args: SlugArgs{},
			Description: "Run a connection's free health check now (one per 10 seconds per connection).",
			Run: func(ctx context.Context, raw json.RawMessage) (any, error) {
				var a SlugArgs
				if json.Unmarshal(raw, &a) != nil || a.Slug == "" {
					return nil, platform.BadRequest("invalid_args", "Args must be {slug}.")
				}
				return s.Test(ctx, a.Slug)
			}},
	}
}

func (s *Service) registerTools() {
	for _, t := range s.Tools() {
		s.d.Tools.Declare(platform.ToolInfo{Name: t.Name, Module: Module, Class: t.Class})
	}
}

// ---- bring-up (§6 Bring-up) ----

// StepIDs are the keys.<slug> bring-up steps M10 registers with M12.
func StepIDs() []string {
	var out []string
	for _, e := range catalogue {
		if e.Bringup != "" {
			out = append(out, "keys."+e.Slug)
		}
	}
	return out
}

// RegisterSteps adds a keys.<slug> step per entry with a bring-up weight:
// llm and optimalengine required; miosa, gmail, stripe and zernio
// optional. Each ticks itself when the entry is Live. Boot calls it
// (M12's own tests register a keys.llm step of their own).
func RegisterSteps(d *platform.Deps) {
	s := From(d)
	for i := range catalogue {
		e := &catalogue[i]
		if e.Bringup == "" {
			continue
		}
		title := e.Name + " is Live"
		detail := "Save a working key in Connections; the check makes it Live."
		if e.Kind == KindOAuth {
			detail = "Connect " + e.Name + " in Connections."
		}
		if e.Scope == ScopeInstall {
			detail = "Set " + envList(e) + " in the install's .env and restart."
		}
		settings.RegisterStep(d, settings.Step{
			ID: "keys." + e.Slug, Phase: 2, Kind: settings.StepAuto, Required: e.Bringup == BringupRequired, Module: Module,
			Title: title, Detail: detail, Why: lossOf(e) + " until it is.", Href: SetupHref(e.Slug), SetupSlug: e.Slug,
			Verify: func(ctx context.Context) (bool, string, error) {
				st, err := s.Status(ctx, e.Slug)
				if err != nil {
					return false, "", err
				}
				if st.State == StateLive {
					return true, "", nil
				}
				return false, fmt.Sprintf("%s: %s", st.State.Label(), st.Detail), nil
			},
		})
	}
}

func envList(e *Entry) string {
	var names []string
	for _, f := range e.Fields {
		if f.Required && !f.Managed {
			names = append(names, f.Name)
		}
	}
	switch len(names) {
	case 0:
		return "its keys"
	case 1:
		return names[0]
	}
	out := names[0]
	for i, n := range names[1:] {
		if i == len(names)-2 {
			out += " and " + n
		} else {
			out += ", " + n
		}
	}
	return out
}
