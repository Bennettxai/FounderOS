package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type tenv struct {
	pool *pgxpool.Pool
	d    *platform.Deps
	ctx  context.Context
	ws   uuid.UUID
}

func newTenv(t *testing.T, env map[string]string) *tenv {
	t.Helper()
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(k string) string { return env[k] })
	d := platform.NewDeps(cfg, fostest.AppFor(t, pool), nil, nil)
	u := fostest.NewUser(t, pool, "llm")
	ws := fostest.NewWorkspace(t, pool, u, "llm")
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: platform.RoleOwner})
	return &tenv{pool: pool, d: d, ctx: ctx, ws: ws}
}

type usageRow struct {
	kind, unit, provider, model, module string
	ref                                 *string
	cost                                *float64
	in, out, cached                     *int64
	reservation                         *uuid.UUID
}

func (e *tenv) usage(t *testing.T) []usageRow {
	t.Helper()
	rows, err := e.pool.Query(context.Background(), `
		SELECT kind, unit, provider, model, coalesce(module, ''), provider_ref, cost_cents::float8, tokens_in, tokens_out, tokens_cached, reservation_id
		FROM fos_usage_events WHERE workspace_id = $1 ORDER BY at, id`, e.ws)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []usageRow
	for rows.Next() {
		var r usageRow
		if err := rows.Scan(&r.kind, &r.unit, &r.provider, &r.model, &r.module, &r.ref, &r.cost, &r.in, &r.out, &r.cached, &r.reservation); err != nil {
			t.Fatal(err)
		}
		out = append(out, r)
	}
	return out
}

func (e *tenv) heldReservations(t *testing.T) int {
	var n int
	_ = e.pool.QueryRow(context.Background(), `SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'held'`, e.ws).Scan(&n)
	return n
}

func stubEnv(t *testing.T) (*tenv, *Service) {
	e := newTenv(t, map[string]string{"FOS_FAKES": "llm"})
	s := New(e.d)
	Attach(e.d, s)
	return e, s
}

func TestStubReplyStreamsAndMetersOneRow(t *testing.T) {
	e, s := stubEnv(t)
	if !s.Fake() || s.Provider() != "stub" {
		t.Fatalf("provider %s", s.Provider())
	}
	var streamed strings.Builder
	var types []EventType
	res, err := s.Run(e.ctx, Request{
		System: "Be brief.", Messages: []Message{UserText("hello there")}, Source: Source{Module: "agents"},
		OnEvent: func(ev Event) {
			types = append(types, ev.Type)
			if ev.Type == EventText {
				streamed.WriteString(ev.Text)
			}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Text != "stub reply: hello there" || streamed.String() != res.Text {
		t.Fatalf("text %q streamed %q", res.Text, streamed.String())
	}
	if res.Steps != 1 || res.Stop != StopEndTurn || res.Model != "claude-sonnet-5-5" || res.Provider != "stub" {
		t.Fatalf("result %+v", res)
	}
	if res.CostCents == nil || *res.CostCents != 0 {
		t.Fatalf("stub cost %v", res.CostCents)
	}
	if types[len(types)-1] != EventDone || types[len(types)-2] != EventStep {
		t.Fatalf("events %v", types)
	}
	rows := e.usage(t)
	if len(rows) != 1 {
		t.Fatalf("usage rows %d", len(rows))
	}
	r := rows[0]
	if r.kind != "llm" || r.unit != "token" || r.provider != "stub" || r.model != "claude-sonnet-5-5" || r.module != "agents" ||
		r.cost == nil || *r.cost != 0 || r.in == nil || *r.in == 0 || r.out == nil || *r.out != 4 || r.cached == nil || r.reservation == nil || r.ref == nil {
		t.Fatalf("usage row %+v", r)
	}
	if e.heldReservations(t) != 0 {
		t.Fatal("reservation left held")
	}
	// Role picks the model.
	res, err = s.Run(e.ctx, Request{Role: RoleRouter, Messages: []Message{UserText("route")}})
	if err != nil || res.Model != "claude-haiku-5-5" {
		t.Fatalf("router model %s %v", res.Model, err)
	}
}

func TestToolLoopRunsToolsAndMetersEachCall(t *testing.T) {
	e, s := stubEnv(t)
	var gotInput string
	lookup := Tool{Name: "lookup", Class: platform.ClassRead, Schema: map[string]any{"type": "object"},
		Run: func(_ context.Context, in json.RawMessage) (string, error) { gotInput = string(in); return "42", nil }}
	var seq []EventType
	res, err := s.Run(e.ctx, Request{
		Messages: []Message{UserText(`find it [[tool:lookup {"q":"x"}]]`)}, Tools: []Tool{lookup},
		OnEvent: func(ev Event) {
			if ev.Type != EventText {
				seq = append(seq, ev.Type)
			}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if gotInput != `{"q":"x"}` {
		t.Fatalf("tool input %q", gotInput)
	}
	if res.Steps != 2 || res.Stop != StopEndTurn || res.Text != "stub: lookup returned 42" {
		t.Fatalf("result %+v", res)
	}
	// assistant (tool_use), user (tool_result), assistant (text)
	if len(res.Messages) != 3 || res.Messages[1].Content[0].Type != BlockToolResult || res.Messages[1].Content[0].Text != "42" {
		t.Fatalf("messages %+v", res.Messages)
	}
	want := []EventType{EventStep, EventToolCall, EventToolResult, EventStep, EventDone}
	if fmt.Sprint(seq) != fmt.Sprint(want) {
		t.Fatalf("events %v, want %v", seq, want)
	}
	if n := len(e.usage(t)); n != 2 {
		t.Fatalf("usage rows %d, want one per call", n)
	}
}

func TestToolLoopCappedByMaxSteps(t *testing.T) {
	e, s := stubEnv(t)
	var runs atomic.Int32
	again := Tool{Name: "again", Class: platform.ClassRead,
		Run: func(context.Context, json.RawMessage) (string, error) { runs.Add(1); return "[[tool:again]]", nil }}
	res, err := s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:again]]")}, Tools: []Tool{again}, MaxSteps: 3})
	if err != nil {
		t.Fatal(err)
	}
	if res.Steps != 3 || res.Stop != StopMaxSteps || runs.Load() != 2 {
		t.Fatalf("steps %d stop %s tool runs %d", res.Steps, res.Stop, runs.Load())
	}
	if n := len(e.usage(t)); n != 3 {
		t.Fatalf("usage rows %d", n)
	}
	// The default cap is 8.
	runs.Store(0)
	res, _ = s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:again]]")}, Tools: []Tool{again}})
	if res.Steps != DefaultMaxSteps || res.Stop != StopMaxSteps {
		t.Fatalf("default cap: steps %d stop %s", res.Steps, res.Stop)
	}
}

func TestNonReadToolsNeedTheGate(t *testing.T) {
	e, s := stubEnv(t)
	var ran atomic.Int32
	send := Tool{Name: "send_email", Class: platform.ClassSend,
		Run: func(context.Context, json.RawMessage) (string, error) { ran.Add(1); return "sent", nil }}
	res, err := s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:send_email]]")}, Tools: []Tool{send}})
	if err != nil {
		t.Fatal(err)
	}
	r := res.Messages[1].Content[0]
	if ran.Load() != 0 || !r.IsError || !strings.Contains(r.Text, "needs approval") {
		t.Fatalf("ran %d result %+v", ran.Load(), r)
	}
	gate := func(_ context.Context, call Block, tool Tool) (bool, string, error) {
		if tool.Class == platform.ClassSend {
			return false, "Waiting for approval apr_1.", nil
		}
		return true, "", nil
	}
	res, _ = s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:send_email]]")}, Tools: []Tool{send}, Gate: gate})
	if r := res.Messages[1].Content[0]; ran.Load() != 0 || r.Text != "Waiting for approval apr_1." {
		t.Fatalf("gate refusal %+v", r)
	}
	allow := func(context.Context, Block, Tool) (bool, string, error) { return true, "", nil }
	res, _ = s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:send_email]]")}, Tools: []Tool{send}, Gate: allow})
	if ran.Load() != 1 || res.Text != "stub: send_email returned sent" {
		t.Fatalf("allowed: ran %d text %q", ran.Load(), res.Text)
	}
	// Unknown tools and bad JSON come back as errors, not crashes.
	res, _ = s.Run(e.ctx, Request{Messages: []Message{UserText("[[tool:nope]]")}})
	if r := res.Messages[1].Content[0]; !r.IsError || !strings.Contains(r.Text, "no tool named") {
		t.Fatalf("unknown tool %+v", r)
	}
}

// pricedLive is a test provider that costs money: every call is priced.
type pricedLive struct{ calls atomic.Int32 }

func (*pricedLive) Name() string { return "anthropic" }
func (*pricedLive) Live() bool   { return true }
func (p *pricedLive) Complete(ctx context.Context, t Turn, onText func(string)) (TurnResult, error) {
	p.calls.Add(1)
	return TurnResult{Message: AssistantText("paid"), Stop: StopEndTurn, Usage: Usage{In: 1000, Out: 500}, Ref: "msg_paid", Model: t.Model}, nil
}

func TestSpendGateRunsBeforeEachCall(t *testing.T) {
	e := newTenv(t, nil)
	s := New(e.d)
	p := &pricedLive{}
	s.UseProvider(p)
	// The default install guard: live spend off, so the call never happens.
	_, err := s.Run(e.ctx, Request{Messages: []Message{UserText("hi")}})
	var fe *platform.Error
	if !errors.As(err, &fe) || fe.Code != "live_spend_off" || p.calls.Load() != 0 {
		t.Fatalf("err %v calls %d", err, p.calls.Load())
	}
	if n := len(e.usage(t)); n != 0 {
		t.Fatalf("usage rows %d", n)
	}

	// Live spend allowed with a $1 cap, and a 10 cent hard LLM budget.
	e.d.Spend = platform.NewSpend(e.pool, e.d.Activity, nil, true, 1)
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, hard_stop) VALUES ($1, 'kind', 'llm', 10, true)`, e.ws); err != nil {
		t.Fatal(err)
	}
	// Ceiling estimate: 500 output tokens of claude-sonnet-5-5 at $10/M = 0.5 cents.
	res, err := s.Run(e.ctx, Request{Messages: []Message{UserText("hi")}, MaxTokens: 500})
	if err != nil {
		t.Fatal(err)
	}
	want, _ := CostCents("claude-sonnet-5-5", Usage{In: 1000, Out: 500})
	if res.CostCents == nil || math.Abs(*res.CostCents-want) > 1e-9 || p.calls.Load() != 1 {
		t.Fatalf("cost %v want %v calls %d", res.CostCents, want, p.calls.Load())
	}
	rows := e.usage(t)
	if len(rows) != 1 || rows[0].cost == nil || math.Abs(*rows[0].cost-want) > 1e-9 {
		t.Fatalf("rows %+v", rows)
	}
	// A large output cap (15,000 tokens: about 15 cents) blows the 10 cent
	// hard budget before the call.
	_, err = s.Run(e.ctx, Request{Messages: []Message{UserText("hi")}, MaxTokens: 15000})
	if !errors.As(err, &fe) || fe.Code != "budget_exceeded" || p.calls.Load() != 1 {
		t.Fatalf("err %v calls %d", err, p.calls.Load())
	}
}

func TestUnpricedModelMetersNullCost(t *testing.T) {
	e := newTenv(t, nil)
	e.d.Spend = platform.NewSpend(e.pool, e.d.Activity, nil, true, 1)
	s := New(e.d)
	s.UseProvider(&pricedLive{})
	res, err := s.Run(e.ctx, Request{Model: "some-unpriced-model", Messages: []Message{UserText("hi")}})
	if err != nil {
		t.Fatal(err)
	}
	rows := e.usage(t)
	if res.CostCents != nil || len(rows) != 1 || rows[0].cost != nil || rows[0].model != "some-unpriced-model" {
		t.Fatalf("cost %v rows %+v", res.CostCents, rows)
	}
}

func TestProviderSelection(t *testing.T) {
	cases := []struct {
		env  map[string]string
		want string
	}{
		{map[string]string{"FOS_FAKES": "llm", "ANTHROPIC_API_KEY": "k"}, "stub"},
		{map[string]string{"ANTHROPIC_API_KEY": "k", "LLM_GATEWAY_URL": "http://g", "LLM_GATEWAY_KEY": "g"}, "anthropic"},
		{map[string]string{"LLM_GATEWAY_URL": "http://g", "LLM_GATEWAY_KEY": "g"}, "openai_compat"},
		{map[string]string{"LLM_PROVIDER": "openai_compat", "ANTHROPIC_API_KEY": "k", "LLM_GATEWAY_URL": "http://g", "LLM_GATEWAY_KEY": "g"}, "openai_compat"},
		{map[string]string{"LLM_PROVIDER": "anthropic"}, ""},
		{map[string]string{}, ""},
	}
	for _, c := range cases {
		cfg := platform.ConfigFrom(func(k string) string { return c.env[k] })
		s := New(platform.NewDeps(cfg, nil, nil, nil))
		if s.Provider() != c.want {
			t.Errorf("env %v: provider %q, want %q", c.env, s.Provider(), c.want)
		}
	}
	e := newTenv(t, nil)
	_, err := New(e.d).Run(e.ctx, Request{Messages: []Message{UserText("hi")}})
	var fe *platform.Error
	if !errors.As(err, &fe) || fe.Status != 503 || fe.Code != "not_configured" || fe.Setup != "/connections#llm" {
		t.Fatalf("not set up: %v", err)
	}
	if h := New(e.d).Health(context.Background()); h.State != platform.StateNotSetUp {
		t.Fatalf("health %+v", h)
	}
}

func TestPrices(t *testing.T) {
	c, ok := CostCents("claude-sonnet-5-5", Usage{In: 1_000_000, Out: 1_000_000})
	if !ok || c != 1200 {
		t.Fatalf("sonnet 1M+1M = %v cents", c)
	}
	c, _ = CostCents("anthropic/claude-opus-5-5", Usage{In: 1_000_000, CacheWrite: 1_000_000, CacheRead: 1_000_000})
	if c != 520 { // the 1M "in" are all cache writes ($5) plus 1M cache reads ($0.20)
		t.Fatalf("opus cache = %v cents", c)
	}
	short, _ := CostCents("claude-haiku-5-5", Usage{In: 100_000, Out: 1000})
	long, _ := CostCents("claude-haiku-5-5", Usage{In: 100_001, Out: 1000})
	if short >= long || long != math.Round((100_001*0.50+1000*2.50)/1e6*100*10000)/10000 {
		t.Fatalf("haiku tiers short %v long %v", short, long)
	}
	if _, ok := CostCents("gpt-unknown", Usage{In: 1}); ok {
		t.Fatal("unknown model priced")
	}
}

// ---- recorded provider streams ----

// anthropicStream is a Messages API stream in the documented SSE shape: a
// text block, then a tool_use block whose input arrives as input_json_delta
// chunks, then message_delta with the stop reason and output usage.
const anthropicToolStream = `event: message_start
data: {"type":"message_start","message":{"id":"msg_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":120,"output_tokens":1,"cache_read_input_tokens":30,"cache_creation_input_tokens":10}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Let me "}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"check."}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_01","name":"lookup","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"q\": \"rev"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"enue\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":42}}

event: message_stop
data: {"type":"message_stop"}

`

const anthropicTextStream = `event: message_start
data: {"type":"message_start","message":{"id":"msg_02","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":200,"output_tokens":1,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Revenue is 42."}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":6}}

event: message_stop
data: {"type":"message_stop"}

`

func TestAnthropicProviderToolLoop(t *testing.T) {
	var bodies []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		keyOK := r.Header.Get("Authorization") == "Bearer test-key" || r.Header.Get("X-Api-Key") == "test-key"
		if r.URL.Path != "/v1/messages" || !keyOK || r.Header.Get("Anthropic-Version") == "" {
			http.Error(w, "bad request shape: "+r.URL.Path, 400)
			return
		}
		b, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(b, &body)
		bodies = append(bodies, body)
		w.Header().Set("Content-Type", "text/event-stream")
		if strings.Contains(string(b), `"tool_result"`) {
			_, _ = io.WriteString(w, anthropicTextStream)
			return
		}
		_, _ = io.WriteString(w, anthropicToolStream)
	}))
	defer srv.Close()

	e := newTenv(t, nil)
	e.d.Spend = platform.NewSpend(e.pool, e.d.Activity, nil, true, 5)
	s := New(e.d)
	s.UseProvider(NewAnthropic("test-key", srv.URL, nil, option.WithMaxRetries(0)))
	var streamed strings.Builder
	lookup := Tool{Name: "lookup", Description: "Look a number up", Class: platform.ClassRead,
		Schema: map[string]any{"type": "object", "properties": map[string]any{"q": map[string]any{"type": "string"}}, "required": []any{"q"}},
		Run: func(_ context.Context, in json.RawMessage) (string, error) {
			var a struct{ Q string }
			if err := json.Unmarshal(in, &a); err != nil || a.Q != "revenue" {
				return "", fmt.Errorf("bad input %s", in)
			}
			return "42", nil
		}}
	res, err := s.Run(e.ctx, Request{System: "sys", Messages: []Message{UserText("What is revenue?")}, Tools: []Tool{lookup}, MaxTokens: 1024,
		OnEvent: func(ev Event) {
			if ev.Type == EventText {
				streamed.WriteString(ev.Text)
			}
		}})
	if err != nil {
		t.Fatal(err)
	}
	if res.Steps != 2 || res.Text != "Revenue is 42." || streamed.String() != "Let me check.Revenue is 42." {
		t.Fatalf("result %+v streamed %q", res, streamed.String())
	}
	if call := res.Messages[0].ToolCalls(); len(call) != 1 || call[0].ToolUseID != "toolu_01" || string(call[0].Input) != `{"q": "revenue"}` {
		t.Fatalf("tool call %+v", call)
	}
	// The request carried the system prompt, the tool with eager input
	// streaming, and stream: true.
	first := bodies[0]
	tools, _ := first["tools"].([]any)
	tool0, _ := tools[0].(map[string]any)
	if first["stream"] != true || tool0["name"] != "lookup" || tool0["eager_input_streaming"] != true || first["max_tokens"] != float64(1024) {
		t.Fatalf("request body %v", first)
	}
	// The second turn replayed the assistant's exact message and the tool result.
	msgs, _ := bodies[1]["messages"].([]any)
	if len(msgs) != 3 {
		t.Fatalf("second turn messages %d", len(msgs))
	}
	rows := e.usage(t)
	if len(rows) != 2 {
		t.Fatalf("usage rows %d", len(rows))
	}
	r := rows[0]
	// in = 120 uncached + 10 cache writes; cached = 30 reads; out = 42.
	if *r.in != 130 || *r.out != 42 || *r.cached != 30 || r.provider != "anthropic" || r.model != "claude-sonnet-5-5" || *r.ref != "msg_01" {
		t.Fatalf("usage row %+v in %d out %d cached %d", r, *r.in, *r.out, *r.cached)
	}
	want, _ := CostCents("claude-sonnet-5-5", Usage{In: 130, Out: 42, CacheRead: 30, CacheWrite: 10})
	if r.cost == nil || math.Abs(*r.cost-want) > 1e-9 {
		t.Fatalf("cost %v want %v", r.cost, want)
	}
}

func TestAnthropicErrorsMapToStatuses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`)
	}))
	defer srv.Close()
	p := NewAnthropic("k", srv.URL, nil, option.WithMaxRetries(0))
	_, err := p.Complete(context.Background(), Turn{Model: "claude-haiku-5-5", MaxTokens: 10, Messages: []Message{UserText("x")}}, nil)
	var fe *platform.Error
	if !errors.As(err, &fe) || fe.Status != 429 {
		t.Fatalf("429 mapped to %v", err)
	}
}

const openAIStream = `data: {"id":"gen-1","model":"anthropic/claude-sonnet-5-5","choices":[{"delta":{"content":"Checking"}}]}

data: {"id":"gen-1","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{\"q\":"}}]}}]}

data: {"id":"gen-1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"revenue\"}"}}]},"finish_reason":"tool_calls"}]}

data: {"id":"gen-1","choices":[],"usage":{"prompt_tokens":150,"completion_tokens":20,"prompt_tokens_details":{"cached_tokens":50}}}

data: [DONE]

`

func TestOpenAICompatProvider(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer gw-key" {
			http.Error(w, "bad", 401)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, openAIStream)
	}))
	defer srv.Close()
	p := NewOpenAICompat(srv.URL+"/v1", "gw-key", nil)
	var streamed string
	tr, err := p.Complete(context.Background(), Turn{Model: "anthropic/claude-sonnet-5-5", System: "sys", MaxTokens: 100,
		Messages: []Message{UserText("q")}, Tools: []ToolSpec{{Name: "lookup", Schema: map[string]any{"type": "object"}}}},
		func(s string) { streamed += s })
	if err != nil {
		t.Fatal(err)
	}
	calls := tr.Message.ToolCalls()
	if tr.Stop != StopToolUse || len(calls) != 1 || calls[0].ToolUseID != "call_1" || string(calls[0].Input) != `{"q":"revenue"}` || streamed != "Checking" {
		t.Fatalf("turn %+v streamed %q", tr, streamed)
	}
	if tr.Usage.In != 100 || tr.Usage.CacheRead != 50 || tr.Usage.Out != 20 || tr.Ref != "gen-1" {
		t.Fatalf("usage %+v ref %s", tr.Usage, tr.Ref)
	}
	if got["stream"] != true || got["model"] != "anthropic/claude-sonnet-5-5" {
		t.Fatalf("request %v", got)
	}
	msgs, _ := got["messages"].([]any)
	if first, _ := msgs[0].(map[string]any); first["role"] != "system" {
		t.Fatalf("system message %v", msgs)
	}
	// Gateway names resolve to the price table.
	if _, ok := CostCents(tr.Model, tr.Usage); !ok {
		t.Fatal("gateway model not priced")
	}
}
