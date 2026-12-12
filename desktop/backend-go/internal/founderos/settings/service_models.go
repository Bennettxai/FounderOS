package settings

import (
	"context"
	"regexp"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

var modelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)

var roleEnv = map[string]string{
	"agent": "LLM_MODEL_AGENT", "router": "LLM_MODEL_ROUTER", "deep": "LLM_MODEL_DEEP", "cheap": "LLM_MODEL_CHEAP",
}

func (r modelRow) get(role string) *string {
	switch role {
	case "agent":
		return r.Agent
	case "router":
		return r.Router
	case "deep":
		return r.Deep
	case "cheap":
		return r.Cheap
	}
	return nil
}

// installProvider is LLM_PROVIDER, or the default the llm layer uses.
func (s *Service) installProvider() (string, string) {
	if p := strings.TrimSpace(s.env("LLM_PROVIDER")); p != "" {
		return p, "install"
	}
	return "anthropic", "default"
}

func (s *Service) resolve(r modelRow, role string) (model, source string) {
	if v := r.get(role); v != nil && *v != "" {
		return *v, "workspace"
	}
	if v := strings.TrimSpace(s.env(roleEnv[role])); v != "" {
		return v, "install"
	}
	return DefaultModels[role], "default"
}

func (s *Service) resolveProvider(r modelRow) (provider, source string) {
	if r.Provider != "" && r.Provider != "install" {
		return r.Provider, "workspace"
	}
	return s.installProvider()
}

// ResolveModel is the llm layer's hook (M12-B10): the workspace setting, then
// the install env, then the SPEC §6.9 default. ctx carries the workspace.
func ResolveModel(ctx context.Context, d *platform.Deps, role string) (Resolved, error) {
	return From(d).ResolveModel(ctx, role)
}

// ResolveModel resolves one role for the scope's workspace.
func (s *Service) ResolveModel(ctx context.Context, role string) (Resolved, error) {
	if _, ok := DefaultModels[role]; !ok {
		return Resolved{}, platform.BadRequest("invalid_role", "Model role must be agent, router, deep or cheap.")
	}
	r := modelRow{Provider: "install"}
	if s.d.DB != nil {
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			r, err = getModelRow(ctx, tx, scope(ctx).WorkspaceID)
			return err
		}); err != nil {
			return Resolved{}, err
		}
	}
	out := Resolved{}
	out.Provider, out.ProviderSource = s.resolveProvider(r)
	out.Model, out.ModelSource = s.resolve(r, role)
	return out, nil
}

// liveModels returns the provider's live model list when it is Live.
func (s *Service) liveModels(ctx context.Context, provider string, st ConnectionStatus) []string {
	s.mu.RLock()
	cat := s.catalog
	s.mu.RUnlock()
	if cat == nil || st.State != "live" || st.Fake {
		return nil
	}
	list, err := cat.Models(ctx, provider)
	if err != nil || len(list) == 0 {
		return nil
	}
	return list
}

func (s *Service) price(model string) (*float64, *float64) {
	s.mu.RLock()
	p := s.prices
	s.mu.RUnlock()
	if p == nil {
		return nil, nil
	}
	in, out, ok := p(model)
	if !ok {
		return nil, nil
	}
	return &in, &out
}

// GetModels is GET /settings/models.
func (s *Service) GetModels(ctx context.Context) (Models, error) {
	ws := scope(ctx).WorkspaceID
	var r modelRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		r, err = getModelRow(ctx, tx, ws)
		return err
	}); err != nil {
		return Models{}, err
	}
	st := s.connection(ctx, "llm")
	out := Models{Roles: map[string]RoleModel{}}
	out.Provider.Selected = r.Provider
	out.Provider.Effective, out.Provider.Source = s.resolveProvider(r)
	out.Provider.State, out.Provider.Fake = st.State, st.Fake
	if out.Provider.State == "" {
		out.Provider.State = "not_set_up"
	}
	for _, role := range ModelRoles {
		m, src := s.resolve(r, role)
		in, outp := s.price(m)
		out.Roles[role] = RoleModel{Model: r.get(role), Effective: m, Source: src, PriceIn: in, PriceOut: outp}
	}
	out.Available = s.liveModels(ctx, out.Provider.Effective, st)
	return out, nil
}

// PutModels is PUT /settings/models (admin). With a live model list, a model
// outside it is a 422 that carries the list.
func (s *Service) PutModels(ctx context.Context, in ModelsInput) (Models, error) {
	sc := scope(ctx)
	if in.Provider == "" {
		in.Provider = "install"
	}
	if !slices.Contains(Providers, in.Provider) {
		return Models{}, platform.BadRequest("invalid_provider", "Provider must be install, anthropic or openai_compat.")
	}
	r := modelRow{Provider: in.Provider}
	fields := map[string]**string{"agent": &r.Agent, "router": &r.Router, "deep": &r.Deep, "cheap": &r.Cheap}
	given := map[string]*string{"agent": in.ModelAgent, "router": in.ModelRouter, "deep": in.ModelDeep, "cheap": in.ModelCheap}
	for _, role := range ModelRoles {
		v := trimPtr(given[role])
		if v != nil && !modelPattern.MatchString(*v) {
			return Models{}, platform.BadRequest("invalid_model", "A model id is letters, digits and . _ : / @ -, at most 128 characters.")
		}
		*fields[role] = v
	}
	provider, _ := s.resolveProvider(r)
	if list := s.liveModels(ctx, provider, s.connection(ctx, "llm")); list != nil {
		for _, role := range ModelRoles {
			if v := *fields[role]; v != nil && !slices.Contains(list, *v) {
				return Models{}, platform.ProviderRefused("model_unknown", "The provider doesn't offer "+*v+". Pick one from its list.").
					WithDetail(map[string]any{"role": role, "available": list})
			}
		}
	}
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := putModelRow(ctx, tx, sc.WorkspaceID, r, sc.UserID); err != nil {
			return err
		}
		return s.activity(ctx, tx, "models_updated", "workspace", sc.WorkspaceID.String(), "Model settings updated", nil)
	}); err != nil {
		return Models{}, err
	}
	return s.GetModels(ctx)
}
