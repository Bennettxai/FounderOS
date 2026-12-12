package brain

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/agents"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type searchArgs struct {
	Q     string `json:"q" desc:"What to look for in the brain"`
	Limit int    `json:"limit,omitempty" desc:"At most 10 hits (default 8)"`
}

type readArgs struct {
	URI  string `json:"uri" desc:"The optimal:// uri of a brain item (from brain_search)"`
	Tier string `json:"tier,omitempty" enum:"l0,l1,full" desc:"l0 abstract, l1 overview, full text (default full)"`
}

type askArgs struct {
	Question string `json:"question" desc:"A question the brain should answer, with cited sources"`
}

type filesArgs struct {
	NodeSlug string `json:"node_slug,omitempty" desc:"A node's slug to list its files; empty lists the nodes"`
}

type ingestTextArgs struct {
	Title string `json:"title" desc:"A title of up to 300 characters"`
	Text  string `json:"text" desc:"The text to add (up to 1 MB)"`
}

type ingestURLArgs struct {
	URL string `json:"url" desc:"A public web page (http or https); one page, no crawl"`
}

// registerTools adds the §7 agent tools. Every one declares Configured
// false when the brain is not set up (state none), so agents never see
// them unconfigured.
func registerTools(d *platform.Deps, s *Service) {
	configured := func(tc agents.ToolCtx) (bool, string) {
		if s.oeConfigured(tc.Ctx) {
			return true, ""
		}
		return false, SetupOE
	}
	decode := func(raw json.RawMessage, v any) error {
		if len(raw) == 0 {
			raw = json.RawMessage(`{}`)
		}
		if err := json.Unmarshal(raw, v); err != nil {
			return platform.BadRequest("invalid_args", "The tool's arguments aren't valid: "+err.Error())
		}
		return nil
	}
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_search", Module: Module, Class: platform.ClassRead, Args: searchArgs{}, Configured: configured,
		Description: "Search the company brain (OptimalEngine). Returns numbered citations with uri, title, abstract and score.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a searchArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			tc.Ctx = brainevents.WithActor(tc.Ctx, tc.AgentID, tc.RunID) // 2.2 B-56: the read carries its agent
			if a.Limit <= 0 || a.Limit > 10 {
				a.Limit = min(max(a.Limit, 8), 10)
			}
			res, err := s.Search(tc.Ctx, a.Q, a.Limit)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d brain hits for %q.", len(res.Results), clip(a.Q, 80)), Data: res,
				Links: []agents.Link{{Label: "Open in Brain", Href: "/brain/ask?q=" + url.QueryEscape(a.Q)}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_read", Module: Module, Class: platform.ClassRead, Args: readArgs{}, Configured: configured,
		Description: "Read one brain item by uri at a tier (l0, l1 or full). Content is capped at 20,000 characters.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a readArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			tc.Ctx = brainevents.WithActor(tc.Ctx, tc.AgentID, tc.RunID)
			r, err := s.Read(tc.Ctx, a.URI, a.Tier)
			if err != nil {
				return agents.ToolResult{}, err
			}
			truncated := false
			if len([]rune(r.Content)) > ToolReadCap {
				r.Content, truncated = clip(r.Content, ToolReadCap), true
			}
			return agents.ToolResult{Summary: "Read " + clip(r.Title, 120) + " (" + r.ServedTier + ").",
				Data: map[string]any{"item": r, "truncated": truncated}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_ask", Module: Module, Class: platform.ClassRead, Args: askArgs{}, Configured: configured,
		Description: "Ask the brain a question: it retrieves context and answers with [n] citations to numbered sources. Metered like any model call.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a askArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			tc.Ctx = brainevents.WithActor(tc.Ctx, tc.AgentID, tc.RunID)
			ask, err := s.AskNow(tc.Ctx, a.Question)
			if err != nil {
				return agents.ToolResult{}, err
			}
			summary := "The brain answered with " + fmt.Sprint(len(ask.Used.Used)) + " cited sources."
			if ask.Status == AskEmpty {
				summary = EmptyMessage
			}
			return agents.ToolResult{Summary: summary, Data: map[string]any{"answer": ask.Answer, "sources": ask.Sources, "used": ask.Used, "status": ask.Status}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_files", Module: Module, Class: platform.ClassRead, Args: filesArgs{}, Configured: configured,
		Description: "List the brain's nodes, or one node's files when node_slug is given.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a filesArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			if strings.TrimSpace(a.NodeSlug) == "" {
				nodes, err := s.Nodes(tc.Ctx)
				if err != nil {
					return agents.ToolResult{}, err
				}
				return agents.ToolResult{Summary: fmt.Sprintf("%d brain nodes.", len(nodes)), Data: map[string]any{"items": nodes}}, nil
			}
			files, err := s.NodeFiles(tc.Ctx, a.NodeSlug)
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: fmt.Sprintf("%d files in %s.", len(files), a.NodeSlug), Data: map[string]any{"files": files}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_ingest_text", Module: Module, Class: platform.ClassWrite, Args: ingestTextArgs{}, Configured: configured,
		Description: "Add a note to the company brain (title and text). Needs approval unless the workspace auto-approves it.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a ingestTextArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			tc.Ctx = brainevents.WithActor(tc.Ctx, tc.AgentID, tc.RunID)
			in, err := s.IngestText(tc.Ctx, TextInput{Title: a.Title, Text: a.Text})
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Added " + clip(in.Title, 120) + " to the brain.", Data: in, Links: []agents.Link{{Label: "Brain files", Href: "/brain/files"}}}, nil
		},
	})
	agents.RegisterTool(d, agents.Tool{
		Name: "brain_ingest_url", Module: Module, Class: platform.ClassWrite, Args: ingestURLArgs{}, Configured: configured,
		Description: "Add one public web page to the brain (no crawl, no JavaScript; private addresses are refused). Needs approval.",
		Run: func(tc agents.ToolCtx, raw json.RawMessage) (agents.ToolResult, error) {
			var a ingestURLArgs
			if err := decode(raw, &a); err != nil {
				return agents.ToolResult{}, err
			}
			tc.Ctx = brainevents.WithActor(tc.Ctx, tc.AgentID, tc.RunID)
			in, err := s.IngestURL(tc.Ctx, URLInput{URL: a.URL})
			if err != nil {
				return agents.ToolResult{}, err
			}
			return agents.ToolResult{Summary: "Added " + clip(in.Title, 120) + " to the brain.", Data: in, Links: []agents.Link{{Label: "Brain files", Href: "/brain/files"}}}, nil
		},
	})
}
