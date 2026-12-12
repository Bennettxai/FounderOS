package brain_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
)

type askCreated struct {
	AskID  uuid.UUID `json:"ask_id"`
	Stream string    `json:"stream"`
}

func (e *env) ask(tn tenant, u fostest.User, q string) askCreated {
	e.t.Helper()
	r := e.do(http.MethodPost, api+"/brain/asks", &u, tn.ws, map[string]any{"question": q})
	want(e.t, r, http.StatusCreated)
	var a askCreated
	r.json(e.t, &a)
	if a.Stream != api+"/brain/asks/"+a.AskID.String()+"/stream" {
		e.t.Fatalf("stream path %q", a.Stream)
	}
	return a
}

type askRow struct {
	Status    string         `json:"status"`
	Answer    string         `json:"answer"`
	RagSource *string        `json:"rag_source"`
	Sources   []brain.Source `json:"sources"`
	Used      brain.Used     `json:"used"`
	Model     *string        `json:"model"`
	UsageID   *uuid.UUID     `json:"usage_event_id"`
	ElapsedMS *int           `json:"elapsed_ms"`
	ErrorCode *string        `json:"error_code"`
}

func (e *env) getAsk(tn tenant, u fostest.User, id uuid.UUID) (resp, askRow) {
	e.t.Helper()
	r := e.do(http.MethodGet, api+"/brain/asks/"+id.String(), &u, tn.ws, nil)
	var a askRow
	if r.code == http.StatusOK {
		r.json(e.t, &a)
	}
	return r, a
}

// M07-B06: an empty retrieval answers "Nothing in the brain matches that
// yet." with no model call and no spend.
func TestAskEmptyNoModelCall(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("askempty")
	e.seed(tn, 2, "inbox")
	e.fake.SetMode(oe.ModeEmptyRag)
	a := e.ask(tn, tn.member, "What is our refund policy?")
	evs := e.stream(a.Stream, tn.member, tn.ws, "")
	got := names(evs)
	if got[len(got)-1] != "empty" {
		t.Fatalf("events %v, want them to end with empty", got)
	}
	for _, n := range got {
		if n == "token" || n == "sources" || n == "done" {
			t.Fatalf("an empty ask streamed %s: %v", n, got)
		}
	}
	if !strings.Contains(string(evs[len(evs)-1].Data), brain.EmptyMessage) {
		t.Fatalf("empty event %s", evs[len(evs)-1].Data)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm'`, tn.ws); n != 0 {
		t.Fatalf("%d model calls metered for an empty ask", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_spend_reservations WHERE workspace_id = $1 AND state = 'settled'`, tn.ws); n != 0 {
		t.Fatalf("%d settled spend holds for an empty ask", n)
	}
	_, row := e.getAsk(tn, tn.member, a.AskID)
	if row.Status != "empty" || row.RagSource == nil || *row.RagSource != "empty" || row.Model != nil {
		t.Fatalf("ask row %+v", row)
	}
}

// M07-B06: the stream runs retrieval, sources, token, citations, done (§5.3).
func TestAskStreamOrder(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("askorder")
	e.seed(tn, 3, "inbox")
	a := e.ask(tn, tn.member, "How much is the growth retainer?")
	evs := e.stream(a.Stream, tn.member, tn.ws, "")
	got := names(evs)
	// Strict check: every retrieval before sources, sources before the first
	// token, tokens before citations, citations right before done.
	first := func(name string) int {
		for i, n := range got {
			if n == name {
				return i
			}
		}
		return -1
	}
	last := func(name string) int {
		for i := len(got) - 1; i >= 0; i-- {
			if got[i] == name {
				return i
			}
		}
		return -1
	}
	if first("retrieval") != 0 || last("retrieval") > first("sources") || first("sources") > first("token") ||
		last("token") > first("citations") || first("citations") != len(got)-2 || got[len(got)-1] != "done" {
		t.Fatalf("event order %v", got)
	}
	stages := map[string]bool{}
	for _, ev := range evs {
		if ev.Event == "retrieval" {
			var r struct {
				Stage string `json:"stage"`
			}
			_ = json.Unmarshal(ev.Data, &r)
			stages[r.Stage] = true
		}
	}
	if !stages["intent"] || !stages["chunks"] || !stages["composing"] {
		t.Fatalf("retrieval stages %v", stages)
	}
	var src struct {
		Sources []brain.Source `json:"sources"`
	}
	_ = json.Unmarshal(evs[first("sources")].Data, &src)
	if len(src.Sources) == 0 || src.Sources[0].N != 1 || src.Sources[0].Title == "" || !strings.HasPrefix(src.Sources[0].URI, "optimal://") || src.Sources[0].L0Abstract == "" {
		t.Fatalf("sources %+v", src.Sources)
	}
	var done struct {
		AskID     uuid.UUID `json:"ask_id"`
		ElapsedMS int       `json:"elapsed_ms"`
		RagSource string    `json:"rag_source"`
		Usage     struct {
			TokensIn  int64    `json:"tokens_in"`
			TokensOut int64    `json:"tokens_out"`
			CostCents *float64 `json:"cost_cents"`
		} `json:"usage"`
	}
	_ = json.Unmarshal(evs[len(evs)-1].Data, &done)
	if done.AskID != a.AskID || done.RagSource != "chunks" || done.Usage.TokensIn == 0 || done.Usage.TokensOut == 0 {
		t.Fatalf("done %+v", done)
	}
	// Ids are sequential, and Last-Event-ID resumes after one.
	for i, ev := range evs {
		if ev.ID != itoa(i+1) {
			t.Fatalf("event %d id %q", i, ev.ID)
		}
	}
	rest := e.stream(a.Stream, tn.member, tn.ws, itoa(len(evs)-2))
	if strings.Join(names(rest), ",") != "citations,done" {
		t.Fatalf("resume after %d: %v", len(evs)-2, names(rest))
	}
	// The stored answer and its history row.
	_, row := e.getAsk(tn, tn.member, a.AskID)
	if row.Status != "done" || row.Answer == "" || len(row.Sources) != len(src.Sources) || row.Model == nil || row.ElapsedMS == nil {
		t.Fatalf("row %+v", row)
	}
	r := e.do(http.MethodGet, api+"/brain/asks", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	if !strings.Contains(string(r.body), a.AskID.String()) {
		t.Fatalf("history %s", r.body)
	}
}

// M07-B06: markers outside the numbered list are removed from the stored
// answer and reported as dropped.
func TestAskDropsOutOfRangeMarkers(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("askmarkers")
	e.seed(tn, 2, "inbox")
	// The stub model echoes the prompt, so the question's [9] reaches the answer.
	a := e.ask(tn, tn.member, "Does the growth retainer [9] include calls [42]?")
	evs := e.stream(a.Stream, tn.member, tn.ws, "")
	var cit brain.Used
	for _, ev := range evs {
		if ev.Event == "citations" {
			_ = json.Unmarshal(ev.Data, &cit)
		}
	}
	if len(cit.Used) == 0 || cit.Used[0] != 1 {
		t.Fatalf("used %v", cit.Used)
	}
	if len(cit.Dropped) != 2 || cit.Dropped[0] != 9 || cit.Dropped[1] != 42 {
		t.Fatalf("dropped %v, want [9 42]", cit.Dropped)
	}
	_, row := e.getAsk(tn, tn.member, a.AskID)
	if strings.Contains(row.Answer, "[9]") || strings.Contains(row.Answer, "[42]") || !strings.Contains(row.Answer, "[1]") {
		t.Fatalf("stored answer kept out-of-range markers: %q", row.Answer)
	}
	if len(row.Used.Dropped) != 2 {
		t.Fatalf("stored used %+v", row.Used)
	}
}

// M07-B06: the model call is metered (kind llm, module brain) and OE calls
// write kind oe rows with no price.
func TestAskMetered(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("askmeter")
	e.seed(tn, 2, "inbox")
	a := e.ask(tn, tn.member, "What is the growth retainer?")
	_ = e.stream(a.Stream, tn.member, tn.ws, "")
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm' AND module = 'brain' AND user_id = $2`, tn.ws, tn.member.ID); n != 1 {
		t.Fatalf("%d llm usage rows, want 1", n)
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'oe' AND cost_cents IS NOT NULL`, tn.ws); n != 0 {
		t.Fatal("an OE call was priced; no price is known")
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'oe' AND module = 'brain' AND provider_ref = 'rag'`, tn.ws); n != 1 {
		t.Fatalf("rag OE rows %d", n)
	}
	_, row := e.getAsk(tn, tn.member, a.AskID)
	if row.UsageID == nil {
		t.Fatal("the ask doesn't point at its usage row")
	}
	if n := e.count(`SELECT count(*) FROM fos_usage_events WHERE id = $1`, *row.UsageID); n != 1 {
		t.Fatal("usage_event_id points nowhere")
	}
	// No model provider: search works, ask is Not set up with the llm link.
	e2 := newEnv(t, noLLM)
	tn2 := e2.tenant("askmeter-nollm")
	e2.seed(tn2, 1, "inbox")
	r := e2.do(http.MethodPost, api+"/brain/asks", &tn2.member, tn2.ws, map[string]any{"question": "growth?"})
	wantErr(t, r, http.StatusServiceUnavailable, "not_configured")
	if !strings.Contains(string(r.body), brain.SetupLLM) {
		t.Fatalf("no llm Set up link: %s", r.body)
	}
	if r, _ := e2.search(tn2, "growth", ""); r.code != http.StatusOK {
		t.Fatalf("search without a model: %d", r.code)
	}
}

// M07-B06: cancel ends a running ask as cancelled.
func TestAskCancel(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("askcancel")
	e.seed(tn, 2, "inbox")
	if s := e.state(tn); s.State != brain.StateLive {
		t.Fatalf("state %s", s.State)
	}
	// Retrieval now takes 3 s, so the cancel lands mid-ask.
	e.fake.SlowDelay = 3 * time.Second
	e.fake.Set(fakes.ScenarioSlow)
	a := e.ask(tn, tn.member, "What is the growth retainer?")
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	r := e.do(http.MethodPost, api+"/brain/asks/"+a.AskID.String()+"/cancel", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var row askRow
	r.json(t, &row)
	if row.Status != "cancelled" || time.Since(start) > 2*time.Second {
		t.Fatalf("cancel answered %s after %v", row.Status, time.Since(start))
	}
	e.fake.Set(fakes.ScenarioOK)
	evs := e.stream(a.Stream, tn.member, tn.ws, "")
	if len(evs) == 0 || evs[len(evs)-1].Event != "error" || !strings.Contains(string(evs[len(evs)-1].Data), `"cancelled"`) {
		t.Fatalf("stream after cancel %v", names(evs))
	}
	wantErr(t, e.do(http.MethodPost, api+"/brain/asks/"+a.AskID.String()+"/cancel", &tn.member, tn.ws, nil), http.StatusConflict, "ask_finished")
}

// M07 §4: asks are private to the asker (RLS), in the API and in SQL.
func TestAsksPrivate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("private")
	e.seed(tn, 2, "inbox")
	a := e.ask(tn, tn.member, "What is the growth retainer?")
	_ = e.stream(a.Stream, tn.member, tn.ws, "")
	if r, _ := e.getAsk(tn, tn.owner, a.AskID); r.code != http.StatusNotFound {
		t.Fatalf("the owner read another member's ask: %d", r.code)
	}
	r := e.do(http.MethodGet, api+"/brain/asks/"+a.AskID.String()+"/stream", &tn.owner, tn.ws, nil)
	want(t, r, http.StatusNotFound)
	r = e.do(http.MethodGet, api+"/brain/asks", &tn.owner, tn.ws, nil)
	if strings.Contains(string(r.body), a.AskID.String()) {
		t.Fatal("another member's ask is in the owner's history")
	}
	if r, _ := e.getAsk(tn, tn.member, a.AskID); r.code != http.StatusOK {
		t.Fatalf("the asker can't read their own ask: %d", r.code)
	}
	// Raw SQL as fos_app with the workspace set but another user: no rows.
	tx, err := e.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(t.Context())
	if _, err := tx.Exec(t.Context(), `SELECT set_config('role', 'fos_app', true), set_config('app.workspace_id', $1, true), set_config('app.user_id', $2, true)`, tn.ws.String(), tn.owner.ID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := tx.QueryRow(t.Context(), `SELECT count(*) FROM fos_brain_asks`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("fos_app as another user sees %d asks", n)
	}
	if _, err := tx.Exec(t.Context(), `INSERT INTO fos_brain_asks (workspace_id, user_id, question) VALUES ($1, $2, 'forged')`, tn.ws, tn.member.ID); err == nil {
		t.Fatal("fos_app wrote an ask for another user")
	}
}

// Ask against the real local engine with the stub model.
func TestAskAgainstLiveOE(t *testing.T) {
	e := newEnv(t, liveOE(t))
	tn := e.tenant("live ask")
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Quasar onboarding", "text": "Quasar clients get a kickoff call within 48 hours and a shared drive."})
	want(t, r, http.StatusCreated)
	a := e.ask(tn, tn.member, "How fast do Quasar clients get a kickoff call?")
	evs := e.stream(a.Stream, tn.member, tn.ws, "")
	got := names(evs)
	if got[len(got)-1] != "done" {
		t.Fatalf("live ask events %v", got)
	}
	_, row := e.getAsk(tn, tn.member, a.AskID)
	if len(row.Sources) == 0 || !strings.Contains(row.Sources[0].Title, "Quasar") {
		t.Fatalf("live sources %+v", row.Sources)
	}
}
