package blueprint

import (
	"encoding/json"
	"fmt"
	"net/url"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type scopeArgs struct {
	ID string `json:"id,omitempty" desc:"A node, group or container id from the Blueprint (for example agent:<uuid>); empty is the whole system"`
}

type findArgs struct {
	Q    string `json:"q" desc:"Words to match against names, sublines and facts"`
	Kind string `json:"kind,omitempty" enum:"department,agent,person,skill,connector,model,computer,store,daemon" desc:"Only this node kind"`
}

type problemsArgs struct{}

func decode(raw json.RawMessage, v any) error {
	if len(raw) == 0 {
		raw = json.RawMessage(`{}`)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return platform.BadRequest("invalid_args", "The tool's arguments aren't valid: "+err.Error())
	}
	return nil
}

// registerTools adds the §7 read tools. Agents do not call Ask: they
// reason over blueprint_scope themselves.
func registerTools(d *platform.Deps, s *Service) {
	agents.RegisterTool(d, agents.Tool{
		Name: "blueprint_scope", Module: Module, Class: platform.ClassRead, Args: scopeArgs{},
		Description: "Describe part of this FounderOS install as compiled from its live registries: an item, its path, what is inside it and its relations. No id describes the whole system. No model call.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a scopeArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			sc, err := s.Scope(tc.Ctx, a.ID)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Blueprint scope: " + clip(sc.Scope, 120) + ".", Data: map[string]any{"scope": sc, "text": sc.Text()},
				Links: []agents.Link{{Label: "Open in Blueprint", Href: blueprintHref(a.ID)}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "blueprint_find", Module: Module, Class: platform.ClassRead, Args: findArgs{},
		Description: "Find components of this install by name, subline or fact: at most 16 hits, each with its path to the workspace.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a findArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			hits, err := s.Find(tc.Ctx, a.Q, a.Kind)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d Blueprint hits for %q.", len(hits), clip(a.Q, 80)), Data: map[string]any{"hits": hits}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "blueprint_problems", Module: Module, Class: platform.ClassRead, Args: problemsArgs{},
		Description: "List the Blueprint's current validation problems (dangling edges, duplicate ids, disallowed edges) and any registry that could not be read.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			probs, bad, err := s.Problems(tc.Ctx)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d problems, %d sources unavailable.", len(probs), len(bad)),
				Data: map[string]any{"problems": probs, "unavailable_sources": bad}}, nil
		},
	})
}

func blueprintHref(id string) string {
	if id == "" {
		return "/blueprint"
	}
	return "/blueprint?focus=" + url.QueryEscape(id)
}
