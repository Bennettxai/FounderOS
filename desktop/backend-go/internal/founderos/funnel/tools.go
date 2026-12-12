package funnel

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The §7 agent tools, prefixed funnel_ (the M05 registry requires the module
// prefix, so the spec's lead_magnet* tools are funnel_lead_magnet*).
// Every read is read-only on the CRMs; the register's writes go through
// approvals (write, destroy).

type overviewArgs struct {
	Period string `json:"period,omitempty" enum:"30d,90d,365d,all" desc:"Window for what moved (default 90d)"`
	Lane   string `json:"lane,omitempty" enum:"organic,ads,crm,all" desc:"Lane filter (default all)"`
}

type attentionArgs struct{}

type journeysArgs struct {
	Stage  string `json:"stage,omitempty" enum:"first_touch,engaged,nurtured,opted_in,converted" desc:"Only this stage"`
	State  string `json:"state,omitempty" enum:"active,stalled,converted" desc:"Only this state"`
	Source string `json:"source,omitempty" enum:"attio,gohighlevel" desc:"Only this CRM"`
	Q      string `json:"q,omitempty" desc:"Search by name, email or company"`
	Limit  int    `json:"limit,omitempty" desc:"At most 50 journeys (default 20)"`
}

type journeyArgs struct {
	ID string `json:"id" desc:"A journey id, <source>:<record id>, from funnel_journeys"`
}

type attributionArgs struct {
	Period string `json:"period,omitempty" enum:"7d,30d,90d" desc:"Window (default 30d)"`
	Touch  string `json:"touch,omitempty" enum:"first,last" desc:"Attribution model (default first)"`
}

type magnetsArgs struct {
	Status string `json:"status,omitempty" enum:"draft,live,paused,archived" desc:"Only this status"`
}

type magnetUpdateArgs struct {
	ID          string  `json:"id" desc:"The lead magnet's id"`
	Name        *string `json:"name,omitempty" desc:"New name, 1 to 120 characters"`
	Offer       *string `json:"offer,omitempty" desc:"What a lead gets"`
	LiveURL     *string `json:"live_url,omitempty" desc:"An https link with no username or password; empty clears it"`
	Destination *string `json:"destination,omitempty" enum:"email,booking" desc:"Where leads land"`
	Campaign    *string `json:"campaign,omitempty" desc:"Campaign; empty clears it"`
	Status      *string `json:"status,omitempty" enum:"draft,live,paused,archived" desc:"New status"`
	Notes       *string `json:"notes,omitempty" desc:"Notes; empty clears them"`
}

type magnetDeleteArgs struct {
	ID string `json:"id" desc:"The lead magnet's id"`
}

func decode(raw json.RawMessage, v any) error {
	if len(raw) == 0 {
		raw = json.RawMessage(`{}`)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		return platform.BadRequest("invalid_args", "The tool's arguments aren't valid: "+err.Error())
	}
	return nil
}

func registerTools(d *platform.Deps, s *Service) {
	crm := func(tc agents.ToolCtx) (bool, string) {
		for _, slug := range CRMSources {
			if src, err := s.resolve(tc.Ctx, slug); err == nil && src.c != nil {
				return true, ""
			}
		}
		return false, SetupCRM
	}
	trakyo := func(tc agents.ToolCtx) (bool, string) {
		if src, err := s.resolve(tc.Ctx, SourceTrakyo); err == nil && src.c != nil {
			return true, ""
		}
		return false, SetupTrakyo
	}
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_overview", Module: Module, Class: platform.ClassRead, Args: overviewArgs{}, Configured: crm, Connection: SourceAttio,
		Description: "The funnel's five stages (first touch to converted) with counts, conversion from the previous stage and the headline stats, read live from Attio and GoHighLevel.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a overviewArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			p := OverviewParams{Period: or(a.Period, "90d"), Grain: "weekly", Compare: "previous", Lane: or(a.Lane, "all")}
			if _, ok := periodDays[p.Period]; !ok || p.Period == "7d" {
				return agents.ToolResult{}, platform.BadRequest("invalid_period", "period is 30d, 90d, 365d or all.")
			}
			o, err := s.Overview(tc.Ctx, p, false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			if o.State == CardNotConfigured {
				return agents.ToolResult{}, notConfiguredCRM(o.Sources)
			}
			return agents.ToolResult{Summary: "Funnel: " + stageCountsText(o.Stages) + ".",
				Data:  map[string]any{"stages": o.Stages, "stats": o.Stats, "closed_lost": o.ClosedLost, "partial": o.Partial, "sources": o.Sources},
				Links: []agents.Link{{Label: "Open the funnel", Href: "/funnel?period=" + p.Period}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_attention", Module: Module, Class: platform.ClassRead, Args: attentionArgs{}, Configured: crm, Connection: SourceAttio,
		Description: "Who needs a push (hot, still moving) and who needs a save (fading toward the archive) today, at most 4 each, with the reason.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			push, save, err := s.Attention(tc.Ctx, false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d to push and %d to save.", len(push), len(save)),
				Data:  map[string]any{"push_now": push, "save_now": save},
				Links: []agents.Link{{Label: "Push now", Href: "/funnel?focus=push"}, {Label: "Save now", Href: "/funnel?focus=save"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_journeys", Module: Module, Class: platform.ClassRead, Args: journeysArgs{}, Configured: crm, Connection: SourceAttio,
		Description: "Active journeys (not archived), freshest first, filterable by stage, state, source or a search.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a journeysArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			if a.Limit <= 0 || a.Limit > 50 {
				a.Limit = min(max(a.Limit, 20), 50)
			}
			out, err := s.Journeys(tc.Ctx, JourneyFilter{Stage: a.Stage, State: a.State, Source: a.Source, Q: a.Q, Limit: a.Limit}, false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			if out.Meta.State == CardNotConfigured {
				return agents.ToolResult{}, notConfiguredCRM(out.Sources)
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d of %d journeys.", len(out.Items), out.Total), Data: map[string]any{"items": out.Items, "total": out.Total}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_journey", Module: Module, Class: platform.ClassRead, Args: journeyArgs{}, Configured: crm, Connection: SourceAttio,
		Description: "One journey with its touches by stage, contact facts and, when Trakyo matched the lead, its events newest first.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a journeyArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			j, err := s.Journey(tc.Ctx, strings.TrimSpace(a.ID), false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: j.Name + ": " + StageLabels[j.Stage] + ", " + string(j.State) + ".", Data: j,
				Links: []agents.Link{{Label: "Open the journey", Href: "/funnel/journeys?lead=" + url.QueryEscape(j.ID)}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_attribution", Module: Module, Class: platform.ClassRead, Args: attributionArgs{}, Configured: trakyo, Connection: SourceTrakyo,
		Description: "Which content and channels made the money (Trakyo): content to cash, the top content under first or last touch, and channels.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a attributionArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			at, err := s.Attribution(tc.Ctx, or(a.Period, "30d"), or(a.Touch, "first"), false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			if at.Meta.State == CardNotConfigured {
				return agents.ToolResult{}, notConfiguredTrakyo(at.Sources[0])
			}
			return agents.ToolResult{Summary: fmt.Sprintf("Attribution over %s, %s touch: %d content items.", at.Period, at.Touch, len(at.Leaderboard)),
				Data:  map[string]any{"steps": at.Steps, "headline": at.Headline, "content": at.Content, "channels": at.Channels, "currency": at.Currency},
				Links: []agents.Link{{Label: "Open attribution", Href: "/funnel/attribution?period=" + at.Period + "&touch=" + at.Touch}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_lead_magnets_list", Module: Module, Class: platform.ClassRead, Args: magnetsArgs{},
		Description: "The lead magnets register: each page, what it gives, where leads land, its status and its Trakyo captures (or Not tracked).",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a magnetsArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			out, err := s.ListMagnets(tc.Ctx, MagnetFilter{Status: a.Status, Limit: 200}, false)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d lead magnets.", len(out.Items)), Data: out.Items,
				Links: []agents.Link{{Label: "Open the register", Href: "/funnel/lead-magnets"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_lead_magnet_register", Module: Module, Class: platform.ClassWrite, Args: LeadMagnetInput{},
		Description: "Register a landing page or lead magnet (it is not built or hosted here): name, what a lead gets, the https link, email or booking.",
		Proposal: func(tc agents.ToolCtx, raw json.RawMessage) (agents.Proposal, error) {
			var in LeadMagnetInput
			if err := decode(raw, &in); err != nil {
				return agents.Proposal{}, err
			}
			return agents.Proposal{Summary: "Register the lead magnet " + strings.TrimSpace(in.Name) + "."}, nil
		},
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var in LeadMagnetInput
			if err := decode(raw, &in); err != nil {
				return agents.ToolResult{}, err
			}
			m, err := s.CreateMagnet(tc.Ctx, in)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Registered " + m.Name + ".", Data: m,
				Links: []agents.Link{{Label: "Open it", Href: "/funnel/lead-magnets?magnet=" + m.ID.String()}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_lead_magnet_update", Module: Module, Class: platform.ClassWrite, Args: magnetUpdateArgs{},
		Description: "Change a registered lead magnet: name, offer, link, destination, campaign, status or notes.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a magnetUpdateArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			id, err := ParseMagnetID(a.ID)
			if err != nil {
				return agents.ToolResult{}, err
			}
			p := LeadMagnetPatch{Name: a.Name, Offer: a.Offer, Destination: a.Destination, Status: a.Status}
			for _, f := range []struct {
				src *string
				dst *optText
			}{{a.LiveURL, &p.LiveURL}, {a.Campaign, &p.Campaign}, {a.Notes, &p.Notes}} {
				if f.src != nil {
					f.dst.Set = true
					if strings.TrimSpace(*f.src) != "" {
						f.dst.Value = f.src
					}
				}
			}
			m, err := s.UpdateMagnet(tc.Ctx, id, p)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Updated " + m.Name + ".", Data: m}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "funnel_lead_magnet_delete", Module: Module, Class: platform.ClassDestroy, Args: magnetDeleteArgs{},
		Description: "Delete a lead magnet's register entry. The page itself is not touched.",
		Loss: func(tc agents.ToolCtx, raw json.RawMessage) (string, error) {
			var a magnetDeleteArgs
			if err := decode(raw, &a); err != nil {
				return "", err
			}
			id, err := ParseMagnetID(a.ID)
			if err != nil {
				return "", err
			}
			m, err := s.GetMagnet(tc.Ctx, id)
			if err != nil {
				return "", err
			}
			return deleteLoss(m.Name), nil
		},
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a magnetDeleteArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			id, err := ParseMagnetID(a.ID)
			if err != nil {
				return agents.ToolResult{}, err
			}
			m, err := s.deleteNow(tc.Ctx, id)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Deleted the register entry for " + m.Name + ".", Data: map[string]any{"id": m.ID}}, nil
		},
	})
}

func or(v, def string) string {
	if strings.TrimSpace(v) == "" {
		return def
	}
	return v
}
