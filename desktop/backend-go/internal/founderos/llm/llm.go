package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// DefaultMaxSteps caps the tool loop (§6.9).
const DefaultMaxSteps = 8

// DefaultMaxTokens is the per-call output cap.
const DefaultMaxTokens = 16000

// Choice is a workspace's override of the install's provider and models
// (Settings, §6.9 "overridable per workspace").
type Choice struct {
	Provider   string // anthropic | openai_compat | stub; empty keeps the install's
	GatewayURL string // openai_compat from a workspace secret
	GatewayKey string
	Models     map[Role]string
}

// Resolver returns the workspace's Choice (ok false: use the install's).
type Resolver func(ctx context.Context) (Choice, bool, error)

// Service is the llm layer.
type Service struct {
	d         *platform.Deps
	cfg       platform.LLMConfig
	providers map[string]Provider
	def       string // the install's provider; "" when none is set up
	fake      *fakes.Switch
	whyNot    string // why no provider is set up

	mu       sync.RWMutex
	resolver Resolver
	scripted Provider // the demo workspace's scripted model (W12 §3.11, D25)
}

// New builds the layer from the install config (SPEC Q4):
// FOS_FAKES=llm or LLM_PROVIDER=stub selects the stub; else LLM_PROVIDER
// names the provider; else anthropic when ANTHROPIC_API_KEY is set, else
// openai_compat when LLM_GATEWAY_URL and LLM_GATEWAY_KEY are set, else Not
// set up.
func New(d *platform.Deps) *Service {
	cfg := d.Config.LLM
	s := &Service{d: d, cfg: cfg, providers: map[string]Provider{"stub": Stub{}}}
	if cfg.AnthropicKey != "" {
		s.providers["anthropic"] = NewAnthropic(cfg.AnthropicKey, "", nil)
	}
	if cfg.GatewayURL != "" && cfg.GatewayKey != "" {
		s.providers["openai_compat"] = NewOpenAICompat(cfg.GatewayURL, cfg.GatewayKey, nil)
	}
	want := strings.ToLower(strings.TrimSpace(cfg.Provider))
	d.Clients.MustRegister("llm", platform.ClientSpec{Real: func() any { return s }, Fake: func() any { return Stub{} }})
	switch {
	case d.Clients.InstallFake("llm") || want == "stub":
		s.def = "stub"
		s.fake = fakes.NewSwitch(fakes.ScenarioFor(nil, "llm"))
	case want == "anthropic":
		if _, ok := s.providers["anthropic"]; ok {
			s.def = want
		} else {
			s.whyNot = "LLM_PROVIDER is anthropic but ANTHROPIC_API_KEY is not set."
		}
	case want == "openai_compat":
		if _, ok := s.providers["openai_compat"]; ok {
			s.def = want
		} else {
			s.whyNot = "LLM_PROVIDER is openai_compat but LLM_GATEWAY_URL or LLM_GATEWAY_KEY is not set."
		}
	case want != "":
		s.whyNot = fmt.Sprintf("LLM_PROVIDER %q is not one of anthropic, openai_compat or stub.", cfg.Provider)
	case s.providers["anthropic"] != nil:
		s.def = "anthropic"
	case s.providers["openai_compat"] != nil:
		s.def = "openai_compat"
	default:
		s.whyNot = "No model provider is set up (ANTHROPIC_API_KEY, or LLM_GATEWAY_URL and LLM_GATEWAY_KEY)."
	}
	return s
}

// UseProvider installs a provider under its name and makes it the install's
// default (tests: a recorded Anthropic or gateway server).
func (s *Service) UseProvider(p Provider) {
	s.providers[p.Name()] = p
	s.def = p.Name()
	s.fake = nil
}

// SetResolver installs the workspace override (Settings).
func (s *Service) SetResolver(r Resolver) {
	s.mu.Lock()
	s.resolver = r
	s.mu.Unlock()
}

// Fake reports whether the stub is the install's provider.
func (s *Service) Fake() bool { return s.def == "stub" }

// SetScripted installs the provider a demo workspace's calls go to (the
// scripted model, W12 §3.11). Without one they go to the stub.
func (s *Service) SetScripted(p Provider) {
	s.mu.Lock()
	s.scripted = p
	s.mu.Unlock()
}

// StubFor reports whether ctx's calls cost nothing and reach no provider:
// a demo workspace (always, whatever keys exist: D25) or the install stub.
func (s *Service) StubFor(ctx context.Context) bool {
	return s.def == "stub" || s.d.InDemo(ctx)
}

// ShowsFake reports whether ctx should see the "fake model" state: the
// install stub, outside a demo workspace (which never says so, W12 §3.13).
func (s *Service) ShowsFake(ctx context.Context) bool {
	return s.def == "stub" && !s.d.InDemo(ctx)
}

// ProviderFor is the provider ctx shows: in a demo workspace the one the
// agents look set up with (anthropic), never "" or stub.
func (s *Service) ProviderFor(ctx context.Context) string {
	if s.d.InDemo(ctx) {
		return "anthropic"
	}
	return s.def
}

// Provider returns the install's provider name ("" when not set up).
func (s *Service) Provider() string { return s.def }

// Models is the role table (§6.9).
func (s *Service) Models() map[Role]string {
	return map[Role]string{
		RoleAgent: s.cfg.ModelAgent, RoleRouter: s.cfg.ModelRouter,
		RoleDeep: s.cfg.ModelDeep, RoleCheap: s.cfg.ModelCheap,
	}
}

type ctxKey struct{}

// Attach puts the layer on d and registers its health check.
func Attach(d *platform.Deps, s *Service) {
	d.Provide(ctxKey{}, s)
	d.Services.Register("llm", "Models", s.Health)
}

// From returns the layer Attach put on d (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(ctxKey{})
	s, _ := v.(*Service)
	return s
}

// Health is the honest state of the install's provider. Anthropic is
// verified with the free models endpoint, a gateway with GET /models.
func (s *Service) Health(ctx context.Context) platform.ServiceHealth {
	realKey := s.cfg.AnthropicKey != "" || (s.cfg.GatewayURL != "" && s.cfg.GatewayKey != "")
	switch s.def {
	case "stub":
		sw := s.fake
		if sw == nil {
			sw = fakes.NewSwitch(fakes.ScenarioOK)
		}
		return sw.Health(realKey)
	case "":
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: s.whyNot}
	case "anthropic":
		a, ok := s.providers["anthropic"].(*Anthropic)
		if !ok {
			return platform.ServiceHealth{State: platform.StateKeySaved, Detail: "Anthropic provider (not verified)."}
		}
		if _, err := a.client.Models.Get(ctx, s.cfg.ModelAgent, anthropic.ModelGetParams{}); err != nil {
			return platform.ServiceHealth{State: platform.StateError, Detail: "Claude: " + err.Error()}
		}
		return platform.ServiceHealth{State: platform.StateLive, Detail: "Claude answered for " + s.cfg.ModelAgent + "."}
	case "openai_compat":
		o, ok := s.providers["openai_compat"].(*OpenAICompat)
		if !ok {
			return platform.ServiceHealth{State: platform.StateKeySaved}
		}
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, o.baseURL+"/models", nil)
		req.Header.Set("Authorization", "Bearer "+o.key)
		resp, err := o.hc.Do(req)
		if err != nil {
			return platform.ServiceHealth{State: platform.StateError, Detail: "Model gateway: " + err.Error()}
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return platform.ServiceHealth{State: platform.StateError, Detail: fmt.Sprintf("Model gateway answered HTTP %d.", resp.StatusCode)}
		}
		return platform.ServiceHealth{State: platform.StateLive, Detail: "The model gateway answered."}
	}
	return platform.ServiceHealth{State: platform.StateKeySaved}
}

// pick resolves the provider and model for one Run.
func (s *Service) pick(ctx context.Context, req Request) (Provider, string, error) {
	name := s.def
	models := s.Models()
	var p Provider
	s.mu.RLock()
	r := s.resolver
	scripted := s.scripted
	s.mu.RUnlock()
	if s.d.InDemo(ctx) {
		// A demo workspace: never a real provider, whatever keys exist, and
		// no workspace override can choose one (D25). FOS_FAKES=llm already
		// made the stub the install's provider in New.
		r = nil
		name = "stub"
		if scripted != nil {
			p = scripted
		}
	}
	if r != nil && !s.Fake() {
		c, ok, err := r(ctx)
		if err != nil {
			return nil, "", err
		}
		if ok {
			if c.Provider != "" {
				name = c.Provider
			}
			if c.Provider == "openai_compat" && c.GatewayURL != "" && c.GatewayKey != "" {
				p = NewOpenAICompat(c.GatewayURL, c.GatewayKey, nil)
			}
			for k, v := range c.Models {
				if v != "" {
					models[k] = v
				}
			}
		}
	}
	if p == nil {
		p = s.providers[name]
	}
	if p == nil {
		why := s.whyNot
		if name != "" {
			why = "The " + name + " model provider is not set up."
		}
		return nil, "", platform.NotConfigured("The model provider", "/connections#llm").WithDetail(map[string]string{"reason": why})
	}
	model := req.Model
	if model == "" {
		role := req.Role
		if role == "" {
			role = RoleAgent
		}
		model = models[role]
		if model == "" {
			return nil, "", fmt.Errorf("llm: no model for role %q", role)
		}
	}
	return p, model, nil
}

// Run drives the tool loop: at most MaxSteps model calls, each preceded by
// the spend gate and followed by one fos_usage_events row. Tool calls run
// through Gate; without a Gate only read tools run (write, spend, send and
// destroy tools need approval, §6.10). On an error the Result holds what
// completed so far.
func (s *Service) Run(ctx context.Context, req Request) (Result, error) {
	var res Result
	sc, ok := platform.ScopeFrom(ctx)
	if !ok {
		return res, platform.ErrNoScope
	}
	p, model, err := s.pick(ctx, req)
	if err != nil {
		return res, err
	}
	res.Provider, res.Model = p.Name(), model
	if req.MaxSteps <= 0 {
		req.MaxSteps = DefaultMaxSteps
	}
	if req.MaxTokens <= 0 {
		req.MaxTokens = DefaultMaxTokens
	}
	if req.Source.UserID == "" && sc.Actor == platform.ActorUser {
		req.Source.UserID = sc.UserID
	}
	emit := func(e Event) {
		if req.OnEvent != nil {
			req.OnEvent(e)
		}
	}
	tools := map[string]Tool{}
	var specs []ToolSpec
	for _, t := range req.Tools {
		tools[t.Name] = t
		specs = append(specs, ToolSpec{Name: t.Name, Description: t.Description, Schema: t.Schema})
	}
	// Images and PDFs load once, within the request's media budget.
	history := s.prepareMedia(ctx, append([]Message(nil), req.Messages...))
	var total float64
	known := true

	for step := 1; step <= req.MaxSteps; step++ {
		turn := Turn{Model: model, System: req.System, Messages: history, Tools: specs, MaxTokens: req.MaxTokens}

		// The spend gate runs before every call (§6.9).
		est := s.estimate(p, turn)
		statement := "This model call costs money."
		if est != nil {
			statement = fmt.Sprintf("This model call costs up to about %s.", platform.Money(*est))
		}
		resv, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{
			Scope: platform.SpendScope{
				Kind: platform.UsageLLM, Module: req.Source.Module, AgentID: req.Source.AgentID,
				ComputerID: req.Source.ComputerID, UserID: req.Source.UserID, JobID: req.Source.JobID,
			},
			EstimateCents: est, Statement: statement, Confirmed: req.Confirmed, Live: p.Live(),
			TTL: 30 * time.Minute,
		})
		if err != nil {
			return s.finish(res, history, req, total, known), err
		}

		if s.fake != nil && p.Name() == "stub" {
			if err := s.fake.Apply(ctx, "The model"); err != nil {
				_ = s.d.Spend.Release(ctx, resv)
				return s.finish(res, history, req, total, known), err
			}
		}
		tr, err := p.Complete(ctx, turn, func(t string) { emit(Event{Type: EventText, Step: step, Text: t}) })
		if err != nil {
			_ = s.d.Spend.Release(context.WithoutCancel(ctx), resv)
			return s.finish(res, history, req, total, known), err
		}
		if tr.Model == "" {
			tr.Model = model
		}
		res.Model = tr.Model

		// Meter the call: one row, cost from prices.go (stub: 0; unpriced: null).
		var cost *float64
		if !p.Live() {
			zero := 0.0
			cost = &zero
		} else if c, ok := CostCents(tr.Model, tr.Usage); ok {
			cost = &c
		}
		if cost == nil {
			known = false
		} else {
			total += *cost
		}
		in, out, cached := tr.Usage.In, tr.Usage.Out, tr.Usage.CacheRead
		mctx := context.WithoutCancel(ctx)
		evID, err := s.record(mctx, platform.UsageEvent{
			Kind: platform.UsageLLM, Quantity: float64(in + out + cached), Unit: "token", CostCents: cost,
			AgentID: req.Source.AgentID, ComputerID: req.Source.ComputerID, Module: req.Source.Module,
			UserID: req.Source.UserID, JobID: req.Source.JobID, Reservation: &resv.ID,
			Provider: p.Name(), ProviderRef: tr.Ref, Model: tr.Model,
			TokensIn: &in, TokensOut: &out, TokensCached: &cached,
		})
		if err != nil {
			_ = s.d.Spend.Release(mctx, resv)
			return s.finish(res, history, req, total, known), fmt.Errorf("llm: meter: %w", err)
		}
		res.UsageEventIDs = append(res.UsageEventIDs, evID)
		if err := s.d.Spend.Settle(mctx, resv, cost, &evID); err != nil {
			return s.finish(res, history, req, total, known), fmt.Errorf("llm: settle: %w", err)
		}
		res.Usage.add(tr.Usage)
		res.Steps = step
		history = append(history, tr.Message)
		u := tr.Usage
		emit(Event{Type: EventStep, Step: step, Usage: &u, CostCents: cost, Model: tr.Model, Stop: tr.Stop})

		calls := tr.Message.ToolCalls()
		if tr.Stop != StopToolUse || len(calls) == 0 {
			res.Stop = tr.Stop
			if res.Stop == StopToolUse {
				res.Stop = StopEndTurn
			}
			return s.finish(res, history, req, total, known), nil
		}
		if step == req.MaxSteps {
			// The model wants tools but no call is left to read their
			// results: stop without running them.
			res.Stop = StopMaxSteps
			return s.finish(res, history, req, total, known), nil
		}
		results := make([]Block, 0, len(calls))
		for _, call := range calls {
			c := call
			emit(Event{Type: EventToolCall, Step: step, Block: &c})
			r := s.runTool(ctx, req, tools, call)
			emit(Event{Type: EventToolResult, Step: step, Block: &r})
			results = append(results, r)
		}
		history = append(history, Message{Role: "user", Content: results})
	}
	res.Stop = StopMaxSteps
	return s.finish(res, history, req, total, known), nil
}

func (s *Service) runTool(ctx context.Context, req Request, tools map[string]Tool, call Block) Block {
	out := Block{Type: BlockToolResult, ToolUseID: call.ToolUseID}
	t, ok := tools[call.Name]
	if !ok {
		out.Text, out.IsError = fmt.Sprintf("There is no tool named %q.", call.Name), true
		return out
	}
	if !json.Valid(call.Input) {
		out.Text, out.IsError = "INVALID_JSON: the tool input is not valid JSON; send it again.", true
		return out
	}
	class := t.Class
	if class == "" {
		class = platform.ClassWrite
	}
	if req.Gate != nil {
		allow, msg, err := req.Gate(ctx, call, t)
		if err != nil {
			out.Text, out.IsError = err.Error(), true
			return out
		}
		if !allow {
			out.Text, out.IsError = msg, true
			if out.Text == "" {
				out.Text = "This tool call was not allowed."
			}
			return out
		}
	} else if class != platform.ClassRead {
		out.Text, out.IsError = fmt.Sprintf("%s is a %s tool and needs approval; no approval gate is set for this run.", t.Name, class), true
		return out
	}
	if t.Run == nil {
		out.Text, out.IsError = "This tool has no handler.", true
		return out
	}
	text, err := t.Run(ctx, call.Input)
	if err != nil {
		out.Text, out.IsError = err.Error(), true
		return out
	}
	out.Text = text
	return out
}

func (s *Service) finish(res Result, history []Message, req Request, total float64, known bool) Result {
	res.Messages = history[len(req.Messages):]
	for i := len(history) - 1; i >= 0; i-- {
		if history[i].Role == "assistant" {
			res.Text = history[i].Text()
			break
		}
	}
	if known && res.Steps > 0 {
		t := total
		res.CostCents = &t
	}
	if req.OnEvent != nil {
		req.OnEvent(Event{Type: EventDone, Step: res.Steps, Stop: res.Stop, Usage: &res.Usage, CostCents: res.CostCents, Model: res.Model})
	}
	return res
}

// estimate is the gate's base estimate for one call: the prompt at about 4
// characters a token, each image and PDF at its token ceiling (media.go),
// plus the full output cap, priced from prices.go. The
// stub costs 0; an unpriced model is unknown (nil). Calibration (platform
// Spend) learns how far the real calls fall below this ceiling.
func (s *Service) estimate(p Provider, t Turn) *float64 {
	if !p.Live() {
		zero := 0.0
		return &zero
	}
	chars := len(t.System)
	var media int64
	for _, m := range t.Messages {
		for _, b := range m.Content {
			chars += len(b.Text) + len(b.Input)
			media += mediaTokens(b)
		}
	}
	for _, ts := range t.Tools {
		b, _ := json.Marshal(ts.Schema)
		chars += len(ts.Name) + len(ts.Description) + len(b)
	}
	c, ok := CostCents(t.Model, Usage{In: int64(chars/4+1) + media, Out: int64(t.MaxTokens)})
	if !ok {
		return nil
	}
	return &c
}

// record writes the call's ledger row through usage.Record, the one writer
// (M11 §6.2), or the platform writer before M11 is attached.
func (s *Service) record(ctx context.Context, e platform.UsageEvent) (uuid.UUID, error) {
	if u := usage.From(s.d); u != nil {
		return u.Record(ctx, e)
	}
	return s.d.Spend.Record(ctx, e)
}
