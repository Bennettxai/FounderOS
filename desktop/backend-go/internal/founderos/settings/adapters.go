package settings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/integrations/google"
	"github.com/rhl/businessos-backend/internal/services"
)

// The in-process adapters Settings uses by default: the llm layer (profile
// model, prices, workspace model resolution), upstream's Gmail scan, and
// Anthropic's free model list. Each can be replaced with the Use* setters.

// wireLLM installs Settings' workspace resolver on the llm layer: a
// workspace's provider and models win over the install's (§6.9).
func (s *Service) wireLLM() {
	l := llm.From(s.d)
	if l == nil {
		return
	}
	l.SetResolver(func(ctx context.Context) (llm.Choice, bool, error) {
		if s.d.DB == nil {
			return llm.Choice{}, false, nil
		}
		var r modelRow
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var err error
			r, err = getModelRow(ctx, tx, scope(ctx).WorkspaceID)
			return err
		}); err != nil {
			return llm.Choice{}, false, err
		}
		c := llm.Choice{Models: map[llm.Role]string{}}
		if r.Provider != "" && r.Provider != "install" {
			c.Provider = r.Provider
		}
		for _, role := range ModelRoles {
			if v := r.get(role); v != nil && *v != "" {
				c.Models[llm.Role(role)] = *v
			}
		}
		return c, c.Provider != "" || len(c.Models) > 0, nil
	})
	if s.prices == nil {
		s.prices = func(model string) (float64, float64, bool) {
			p, ok := llm.PriceFor(model)
			return p.InputPerM, p.OutputPerM, ok
		}
	}
	if s.profiler == nil {
		s.profiler = llmProfiler{s: s}
	}
}

// profileSystem is the profile model's instruction. It sees aggregates only.
const profileSystem = `You build a short business profile for a founder's workspace from aggregate statistics of their recent email:
sender domains with counts, detected tools with counts, topic counts and categories. You never see an email's subject or body.
Answer with one JSON object and nothing else, with exactly these keys:
{"summary": string (2 to 4 sentences), "industry": string, "offers": [string], "audience": string,
 "tools_detected": [string], "suggested_departments": [string] (at most 8 short names), "confidence": "low" | "medium" | "high"}.
Use "low" confidence when the statistics are thin. Do not invent customers, numbers or names that are not in the input.`

// llmProfiler runs the profile through llm.Run: role cheap, module settings,
// one step, metered and spend-gated by the llm layer.
type llmProfiler struct{ s *Service }

func (p llmProfiler) Profile(ctx context.Context, in ScanInput) (json.RawMessage, error) {
	l := llm.From(p.s.d)
	if l == nil {
		return nil, platform.NotConfigured("The model", "/connections#llm")
	}
	b, _ := json.Marshal(in)
	res, err := l.Run(ctx, llm.Request{
		Role: llm.RoleCheap, System: profileSystem, Messages: []llm.Message{llm.UserText(string(b))},
		MaxSteps: 1, MaxTokens: 1500, Source: llm.Source{Module: Module, JobID: "fos-onboarding-scan"}, Confirmed: true,
	})
	if err != nil {
		return nil, err
	}
	raw, perr := extractJSONObject(res.Text)
	if perr != nil {
		// Not an error of the call: the schema check fails it, and the scan
		// retries once.
		return json.RawMessage(res.Text), nil
	}
	return raw, nil
}

func (p llmProfiler) Estimate(ctx context.Context, in ScanInput) (*float64, error) {
	r, err := p.s.ResolveModel(ctx, "cheap")
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(in)
	tokensIn := int64((len(profileSystem)+len(b))/4) + 1
	if in.Emails > 0 {
		tokensIn += 600 // room for the aggregates the scan adds
	}
	cents, ok := llm.CostCents(r.Model, llm.Usage{In: tokensIn, Out: 1500})
	if !ok {
		return nil, nil
	}
	return &cents, nil
}

// extractJSONObject takes the outermost JSON object from a model reply
// (tolerating a code fence or a sentence around it).
func extractJSONObject(text string) (json.RawMessage, error) {
	start := strings.Index(text, "{")
	end := strings.LastIndex(text, "}")
	if start < 0 || end <= start {
		return nil, errors.New("the model's reply held no JSON object")
	}
	raw := json.RawMessage(text[start : end+1])
	if !json.Valid(raw) {
		return nil, errors.New("the model's reply was not valid JSON")
	}
	return raw, nil
}

// upstreamScanner runs upstream's Gmail scan (EmailAnalyzerService) for the
// owner: it opens an upstream onboarding session for the user, then
// AnalyzeAndSaveRecentEmails writes onboarding_email_metadata for it.
type upstreamScanner struct{ s *Service }

func (u upstreamScanner) Scan(ctx context.Context, userID string, progress func(int, *int)) (uuid.UUID, error) {
	if u.s.d.DB == nil {
		return uuid.Nil, platform.NotConfigured("The database", "")
	}
	var session uuid.UUID
	if err := u.s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		session, err = startUpstreamOnboardingSession(ctx, tx)
		return err
	}); err != nil {
		return uuid.Nil, err
	}
	progress(0, nil)
	gmail := google.NewGmailService(google.NewProviderWithAllFeatures(u.s.d.DB))
	meta, err := services.NewEmailAnalyzerService(u.s.d.DB, gmail).AnalyzeAndSaveRecentEmails(ctx, userID, session, ScanMaxEmails)
	if err != nil {
		return uuid.Nil, err
	}
	n := meta.TotalEmails
	progress(n, &n)
	return session, nil
}

// anthropicCatalog lists Anthropic's models with the free models endpoint,
// cached for 10 minutes.
type anthropicCatalog struct {
	d   *platform.Deps
	key string
	hc  *http.Client
	mu  sync.Mutex
	at  time.Time
	ids []string
}

func (a *anthropicCatalog) Models(ctx context.Context, provider string) ([]string, error) {
	if provider != "anthropic" || a.key == "" {
		return nil, nil
	}
	if a.d != nil && a.d.Clients.UseFake(ctx, "llm") {
		// A demo workspace never calls the provider, even for its model list.
		return []string{"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"}, nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if time.Since(a.at) < 10*time.Minute && a.ids != nil {
		return a.ids, nil
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.anthropic.com/v1/models?limit=100", nil)
	req.Header.Set("x-api-key", a.key)
	req.Header.Set("anthropic-version", "2023-06-01")
	resp, err := a.hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("anthropic models: HTTP %d", resp.StatusCode)
	}
	var body struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, err
	}
	ids := []string{}
	for _, m := range body.Data {
		ids = append(ids, m.ID)
	}
	sort.Strings(ids)
	a.ids, a.at = ids, time.Now()
	return ids, nil
}

// serviceConnections reads the platform service registry (GET /fos/system)
// until M10 wires its own: honest states, a fake is never Live.
func (s *Service) serviceStatus(ctx context.Context, slug string) (ConnectionStatus, bool) {
	if s.d.Services == nil {
		return ConnectionStatus{}, false
	}
	for _, h := range s.d.Services.Check(ctx, false) {
		if h.Service == slug {
			st := ConnectionStatus{State: string(h.State), Fake: h.Fake, Detail: h.Detail}
			st.Usable = h.State == platform.StateLive || h.State == platform.StateKeySaved
			return st, true
		}
	}
	return ConnectionStatus{}, false
}
