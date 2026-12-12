package settings

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Agent tools (§7). Names follow the M05 registry rule ^[a-z][a-z0-9_]{2,63}$
// (<module>_<verb>), so §7's settings.get_profile is settings_get_profile.
//
// Not offered to agents, by design: roles, invites, sessions, passwords,
// modules, models, the danger zone and anything that reads or changes a
// secret. TestSettingsToolsClassesAndDenyList holds this list.

// ApprovalProposeDepartment is the approval kind behind settings_propose_department.
const ApprovalProposeDepartment = "settings.propose_department"

// Tool is one agent tool. M05's registry adapts it (agents.Register) when it
// lands; until then platform.ToolIndex lists it for the matrix and switches.
type Tool struct {
	Name        string
	Class       platform.ActionClass
	Description string
	Args        any // a Go struct; M05 generates the JSON Schema
	Run         func(ctx context.Context, args json.RawMessage) (any, error)
}

// ProposeDepartmentArgs are settings_propose_department's args.
type ProposeDepartmentArgs struct {
	Name    string  `json:"name"`
	Tagline *string `json:"tagline,omitempty"`
}

type noArgs struct{}

// Tools returns Settings' agent tools.
func (s *Service) Tools() []Tool {
	return []Tool{
		{Name: "settings_get_profile", Class: platform.ClassRead, Args: noArgs{},
			Description: "The workspace name, timezone and confirmed business profile.",
			Run: func(ctx context.Context, _ json.RawMessage) (any, error) {
				p, err := s.GetProfile(ctx)
				if err != nil {
					return nil, err
				}
				return map[string]any{"name": p.Name, "timezone": p.Timezone, "business_profile": p.BusinessProfile}, nil
			}},
		{Name: "settings_list_departments", Class: platform.ClassRead, Args: noArgs{},
			Description: "The workspace's departments: id, name, slug and tagline.",
			Run: func(ctx context.Context, _ json.RawMessage) (any, error) {
				ds, err := s.ListDepartments(ctx)
				if err != nil {
					return nil, err
				}
				out := []map[string]any{}
				for _, d := range ds {
					out = append(out, map[string]any{"id": d.ID, "name": d.Name, "slug": d.Slug, "tagline": d.Tagline})
				}
				return out, nil
			}},
		{Name: "settings_list_members", Class: platform.ClassRead, Args: noArgs{},
			Description: "The people in the workspace: name and role only.",
			Run: func(ctx context.Context, _ json.RawMessage) (any, error) {
				ms, err := s.ListMembers(ctx)
				if err != nil {
					return nil, err
				}
				out := []map[string]string{}
				for _, m := range ms {
					out = append(out, map[string]string{"name": m.Name, "role": m.Role})
				}
				return out, nil
			}},
		{Name: "settings_setup_status", Class: platform.ClassRead, Args: noArgs{},
			Description: "Bring-up checklist totals and the required steps still open.",
			Run: func(ctx context.Context, _ json.RawMessage) (any, error) {
				t, open, err := s.SetupStatus(ctx)
				if err != nil {
					return nil, err
				}
				return map[string]any{"totals": t, "open_required": open}, nil
			}},
		{Name: "settings_propose_department", Class: platform.ClassWrite, Args: ProposeDepartmentArgs{},
			Description: "Propose a new department. An admin approves it before it exists.",
			Run:         s.proposeDepartment},
	}
}

func (s *Service) proposeDepartment(ctx context.Context, raw json.RawMessage) (any, error) {
	var a ProposeDepartmentArgs
	if err := json.Unmarshal(raw, &a); err != nil {
		return nil, platform.BadRequest("invalid_args", "Args must be {name, tagline?}.")
	}
	name, err := validDeptName(a.Name)
	if err != nil {
		return nil, err
	}
	if _, err := validTagline(a.Tagline); err != nil {
		return nil, err
	}
	return s.d.Approvals.Request(ctx, platform.ApprovalRequest{
		Kind: ApprovalProposeDepartment, SubjectKind: "department", Summary: fmt.Sprintf("Add a department called %s", name),
		Payload: ProposeDepartmentArgs{Name: name, Tagline: a.Tagline}, Href: "/settings",
	})
}

// registerTools declares the tools and the approval kind behind the write one.
func (s *Service) registerTools() {
	for _, t := range s.Tools() {
		s.d.Tools.Declare(platform.ToolInfo{Name: t.Name, Module: Module, Class: t.Class})
	}
	if _, ok := s.d.Approvals.Kind(ApprovalProposeDepartment); ok {
		return
	}
	_ = s.d.Approvals.RegisterKind(platform.ApprovalKind{
		Name: ApprovalProposeDepartment, Class: platform.ClassWrite, DecideRole: platform.RoleAdmin,
		Execute: func(ctx context.Context, ap platform.Approval) (any, error) {
			var a ProposeDepartmentArgs
			if err := json.Unmarshal(ap.Payload, &a); err != nil {
				return nil, err
			}
			colour := DepartmentColours[0]
			if ds, err := s.ListDepartments(ctx); err == nil {
				colour = DepartmentColours[len(ds)%len(DepartmentColours)]
			}
			return s.CreateDepartment(ctx, DepartmentInput{Name: &a.Name, Tagline: a.Tagline, ColourToken: &colour})
		},
	})
}
