package settings_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/llm"
	"github.com/rhl/businessos-backend/internal/founderos/settings"
)

func TestOnboardingOrder(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("onb")
	var o settings.Onboarding
	r := e.do("GET", base+"/onboarding", &a.member, a.ws, nil)
	want(t, r, 200)
	r.json(t, &o)
	if o.Step != "workspace" || len(o.Skipped) != 0 || o.ScanState != "idle" || o.CompletedAt != nil {
		t.Fatalf("fresh onboarding %s", r.body)
	}
	step := func(s string, skip bool) resp {
		return e.do("POST", base+"/onboarding/step", &a.owner, a.ws, map[string]any{"step": s, "skip": skip})
	}
	wantErr(t, e.do("POST", base+"/onboarding/step", &a.admin, a.ws, map[string]any{"step": "workspace"}), 403, "role_required")
	wantErr(t, step("departments", false), 409, "onboarding_order")
	wantErr(t, step("workspace", true), 400, "not_skippable")
	want(t, step("workspace", false), 200)
	r = step("profile", true)
	want(t, r, 200)
	r.json(t, &o)
	if o.Step != "departments" || len(o.Skipped) != 1 || o.Skipped[0] != "profile" {
		t.Fatalf("after skip %s", r.body)
	}
	wantErr(t, step("team", false), 409, "onboarding_order")
	// Going back is allowed, and finishing a skipped step clears the skip.
	want(t, step("profile", false), 200)
	r = step("profile", false)
	r.json(t, &o)
	if o.Step != "departments" || len(o.Skipped) != 0 {
		t.Fatalf("redo profile %s", r.body)
	}
	for _, s := range []string{"departments", "connections", "team"} {
		want(t, step(s, s == "team"), 200)
	}
	want(t, e.do("POST", base+"/onboarding/complete", &a.owner, a.ws, nil), 204)
	e.do("GET", base+"/onboarding", &a.member, a.ws, nil).json(t, &o)
	if o.Step != "done" || o.CompletedAt == nil || len(o.Skipped) != 1 {
		t.Fatalf("done %+v", o)
	}
}

func TestScanNotConfigured503(t *testing.T) {
	e := newEnv(t)
	a := e.tenant("scan-503")
	r := e.do("POST", base+"/onboarding/scan", &a.owner, a.ws, nil)
	wantErr(t, r, 503, "not_configured")
	var body struct {
		Error struct {
			Setup string `json:"setup"`
		} `json:"error"`
	}
	r.json(t, &body)
	if body.Error.Setup != "/connections#gmail" {
		t.Fatalf("setup href %q", body.Error.Setup)
	}
	settings.UseConnections(e.d, fakeConns{"gmail": {State: "live", Usable: true}})
	r = e.do("POST", base+"/onboarding/scan", &a.owner, a.ws, nil)
	wantErr(t, r, 503, "not_configured")
	r.json(t, &body)
	if body.Error.Setup != "/connections#llm" {
		t.Fatalf("setup href %q", body.Error.Setup)
	}
	var o settings.Onboarding
	e.do("GET", base+"/onboarding", &a.owner, a.ws, nil).json(t, &o)
	if o.Needs.Gmail != true || o.Needs.LLM != false {
		t.Fatalf("needs %+v", o.Needs)
	}
	wantErr(t, e.do("POST", base+"/onboarding/scan", &a.admin, a.ws, nil), 403, "role_required")
}

// fixtureScanner writes an upstream onboarding session with recorded email
// metadata, the way upstream's Gmail scan does. Its subject and body
// keywords hold markers the model must never see.
type fixtureScanner struct{ e *env }

const secretSubject, secretBody = "SUBJECT-MARKER-acquisition-of-initech", "BODY-MARKER-wire-the-deposit"

func (f fixtureScanner) Scan(ctx context.Context, userID string, progress func(int, *int)) (uuid.UUID, error) {
	var ws uuid.UUID
	_ = f.e.pool.QueryRow(ctx, `SELECT workspace_id FROM workspace_members WHERE user_id = $1 LIMIT 1`, userID).Scan(&ws)
	var sess uuid.UUID
	if err := f.e.pool.QueryRow(ctx, `INSERT INTO onboarding_sessions (user_id, workspace_id) VALUES ($1, $2) RETURNING id`, userID, ws).Scan(&sess); err != nil {
		return uuid.Nil, err
	}
	rows := []struct {
		domain, tools, topics, cat string
	}{
		{"stripe.com", `{"Stripe": 3}`, `{"billing": 4}`, "work"},
		{"stripe.com", `{"Stripe": 2, "Notion": 1}`, `{"billing": 1}`, "work"},
		{"customer.example", `{"Slack": 2}`, `{"support": 5}`, "work"},
	}
	for i, r := range rows {
		if _, err := f.e.pool.Exec(ctx, `INSERT INTO onboarding_email_metadata (session_id, email_id, sender_domain, subject_keywords, body_keywords, detected_tools, topics, category)
			VALUES ($1, $2, $3, ARRAY[$4], ARRAY[$5], $6::jsonb, $7::jsonb, $8)`, sess, "m"+string(rune('a'+i)), r.domain, secretSubject, secretBody, r.tools, r.topics, r.cat); err != nil {
			return uuid.Nil, err
		}
		n := i + 1
		progress(n, nil)
	}
	total := len(rows)
	progress(total, &total)
	return sess, nil
}

// recorder is an llm provider that records each turn and answers with a
// fixed profile (Live false: it costs nothing, like the stub).
type recorder struct {
	mu     sync.Mutex
	turns  []llm.Turn
	answer string
}

func (r *recorder) Name() string { return "recorded" }
func (r *recorder) Live() bool   { return false }
func (r *recorder) Complete(_ context.Context, t llm.Turn, onText func(string)) (llm.TurnResult, error) {
	r.mu.Lock()
	r.turns = append(r.turns, t)
	answer := r.answer
	if len(r.turns) == 1 && strings.HasPrefix(answer, "BAD-THEN:") {
		answer = "not json"
	}
	answer = strings.TrimPrefix(answer, "BAD-THEN:")
	r.mu.Unlock()
	return llm.TurnResult{Message: llm.AssistantText(answer), Stop: llm.StopEndTurn, Usage: llm.Usage{In: 900, Out: 120}, Model: t.Model, Ref: fmt.Sprintf("msg_rec_%s", uuid.NewString())}, nil
}

const profileJSON = `Here it is: {"summary":"A payments-heavy service business that supports customers in Slack.","industry":"Services",
"offers":["Support"],"audience":"Small businesses","tools_detected":["Stripe","Slack","Notion"],
"suggested_departments":["Support","Finance"],"confidence":"medium"}`

func scanEnv(t *testing.T, answer string) (*env, tenant, *recorder) {
	e := newEnv(t)
	rec := &recorder{answer: answer}
	e.llm.UseProvider(rec)
	settings.UseConnections(e.d, fakeConns{"gmail": {State: "live", Usable: true}, "llm": {State: "live", Usable: true}})
	settings.UseScanner(e.d, fixtureScanner{e: e})
	return e, e.tenant("scan"), rec
}

func runScan(t *testing.T, e *env, a tenant) settings.Onboarding {
	t.Helper()
	r := e.do("POST", base+"/onboarding/scan", &a.owner, a.ws, nil)
	wantErr(t, r, 412, "confirm_required")
	if !strings.Contains(r.message(t), "model") {
		t.Fatalf("412 statement %q", r.message(t))
	}
	r = e.do("POST", base+"/onboarding/scan", &a.owner, a.ws, map[string]bool{"confirm": true}, map[string]string{"Idempotency-Key": "scan-1"})
	want(t, r, 202)
	e.s.Wait()
	var o settings.Onboarding
	e.do("GET", base+"/onboarding", &a.owner, a.ws, nil).json(t, &o)
	return o
}

func TestScanProfileFromGmailFixture(t *testing.T) {
	e, a, _ := scanEnv(t, profileJSON)
	o := runScan(t, e, a)
	if o.ScanState != "ready" || o.ProfileDraft == nil || o.ProfileDraft.Confidence != "medium" || len(o.ProfileDraft.SuggestedDepartments) != 2 {
		t.Fatalf("after scan %+v", o)
	}
	// Nothing is saved until Confirm.
	var p settings.Profile
	e.do("GET", base+"/profile", &a.member, a.ws, nil).json(t, &p)
	if p.BusinessProfile != nil {
		t.Fatal("the draft was saved before confirm")
	}
	draft, _ := json.Marshal(o.ProfileDraft)
	r := e.do("PUT", base+"/onboarding/profile", &a.owner, a.ws, map[string]json.RawMessage{"business_profile": draft})
	want(t, r, 200)
	r.json(t, &p)
	if p.BusinessProfile == nil || *p.ProfileSource != "gmail" || p.ProfileConfirmedAt == nil {
		t.Fatalf("confirmed %s", r.body)
	}
	// The stream replays the run to a late subscriber and ends.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = ctx
	sr := e.do("GET", base+"/onboarding/scan/stream", &a.owner, a.ws, nil)
	want(t, sr, 200)
	if !strings.Contains(string(sr.body), "event: scan.progress") || !strings.Contains(string(sr.body), "event: scan.profile_ready") {
		t.Fatalf("stream %s", sr.body)
	}
	// One retry on invalid JSON, then it works.
	e2, a2, rec2 := scanEnv(t, "BAD-THEN:"+profileJSON)
	if o := runScan(t, e2, a2); o.ScanState != "ready" || len(rec2.turns) != 2 {
		msg := ""
		if o.ScanError != nil {
			msg = *o.ScanError
		}
		t.Fatalf("retry: %+v (%s), %d calls", o, msg, len(rec2.turns))
	}
	// Invalid twice: failed with the real reason.
	e3, a3, _ := scanEnv(t, "never json")
	if o := runScan(t, e3, a3); o.ScanState != "failed" || o.ScanError == nil || !strings.Contains(*o.ScanError, "schema") {
		t.Fatalf("invalid twice: %+v", o)
	}
}

func TestScanNeverSendsBodies(t *testing.T) {
	e, a, rec := scanEnv(t, profileJSON)
	runScan(t, e, a)
	if len(rec.turns) != 1 {
		t.Fatalf("%d model calls", len(rec.turns))
	}
	sent, _ := json.Marshal(rec.turns[0])
	for _, marker := range []string{secretSubject, secretBody, "SUBJECT-MARKER", "BODY-MARKER"} {
		if strings.Contains(string(sent), marker) {
			t.Fatalf("the model saw %q: %s", marker, sent)
		}
	}
	for _, agg := range []string{"stripe.com", "Stripe", "billing"} {
		if !strings.Contains(string(sent), agg) {
			t.Fatalf("the model didn't get the aggregate %q: %s", agg, sent)
		}
	}
}

func TestScanMetered(t *testing.T) {
	e, a, rec := scanEnv(t, profileJSON)
	runScan(t, e, a)
	if rec.turns[0].Model != "claude-haiku-5-5" {
		t.Fatalf("scan used %q, want the cheap role", rec.turns[0].Model)
	}
	n := e.count(`SELECT count(*) FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm' AND module = 'settings'
		AND tokens_in = 900 AND tokens_out = 120 AND model = 'claude-haiku-5-5' AND cost_cents IS NOT NULL`, a.ws)
	if n != 1 {
		t.Fatalf("%d usage rows for the scan, want 1", n)
	}
	// The workspace's cheap model wins over the default (the llm resolver hook).
	e2, a2, rec2 := scanEnv(t, profileJSON)
	want(t, e2.do("PUT", base+"/models", &a2.admin, a2.ws, map[string]any{"provider": "install", "model_cheap": "claude-sonnet-5-5"}), 200)
	runScan(t, e2, a2)
	if rec2.turns[0].Model != "claude-sonnet-5-5" {
		t.Fatalf("workspace model ignored: %q", rec2.turns[0].Model)
	}
}
