package brainevents_test

// B-61 (the event log, migration 332, and Replay) and B-72 (the contract:
// shapes and the role matrix).

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func (e *env) logCount(t *testing.T, ws uuid.UUID) int {
	t.Helper()
	e.ev.WaitLog()
	var n int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM fos_brain_events WHERE workspace_id = $1`, ws).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestEventLogRetention(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("retention")
	// Every emitted event is logged, with its K6 body.
	if _, err := e.b.IngestText(tn.ctx(), brainText("Logged", "A note.")); err != nil {
		t.Fatal(err)
	}
	evs := e.events(tn.ws, true)
	if got := e.logCount(t, tn.ws); got != len(evs) || got < 4 {
		t.Fatalf("logged %d of %d events", got, len(evs))
	}
	var body []byte
	if err := e.pool.QueryRow(t.Context(), `SELECT body FROM fos_brain_events WHERE workspace_id = $1 AND type = 'ingest.started'`, tn.ws).Scan(&body); err != nil {
		t.Fatal(err)
	}
	if err := brainevents.ValidateJSON(body); err != nil {
		t.Fatalf("logged body %s: %v", body, err)
	}
	// 7 days: an event from 8 days ago goes, one from 6 days ago stays.
	now := e.d.Now()
	ins := func(at time.Time, n int) {
		t.Helper()
		if _, err := e.pool.Exec(t.Context(), `
			INSERT INTO fos_brain_events (workspace_id, id, type, at, body)
			SELECT $1, gen_random_uuid(), 'graph.changed', $2::timestamptz - (g * interval '1 millisecond'),
			       jsonb_build_object('type', 'graph.changed', 'at', to_char($2::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'agent_id', null, 'run_id', null, 'added', 51, 'removed', 0)
			FROM generate_series(1, $3) g`, tn.ws, at, n); err != nil {
			t.Fatal(err)
		}
	}
	ins(now.Add(-8*24*time.Hour), 3)
	ins(now.Add(-6*24*time.Hour), 2)
	before := e.logCount(t, tn.ws)
	n, err := e.ev.Prune(platform.JobScope(t.Context(), tn.ws, brainevents.JobPrune))
	if err != nil || n != 3 || e.logCount(t, tn.ws) != before-3 {
		t.Fatalf("pruned %d (%v), %d left of %d", n, err, e.logCount(t, tn.ws), before)
	}
	// 50,000 rows a workspace: the oldest past that go.
	ins(now.Add(-time.Hour), brainevents.MaxRows+5-e.logCount(t, tn.ws))
	if got := e.logCount(t, tn.ws); got != brainevents.MaxRows+5 {
		t.Fatalf("seeded %d", got)
	}
	other := e.tenant("retention-other")
	ins2 := func() {
		if _, err := e.pool.Exec(t.Context(), `INSERT INTO fos_brain_events (workspace_id, id, type, at, body) VALUES ($1, gen_random_uuid(), 'graph.changed', now() - interval '1 day', '{}')`, other.ws); err != nil {
			t.Fatal(err)
		}
	}
	ins2()
	var newest time.Time
	_ = e.pool.QueryRow(t.Context(), `SELECT max(at) FROM fos_brain_events WHERE workspace_id = $1`, tn.ws).Scan(&newest)
	e.ev.PruneAll(t.Context())
	if got := e.logCount(t, tn.ws); got != brainevents.MaxRows {
		t.Fatalf("after the cap: %d rows", got)
	}
	var newestAfter time.Time
	_ = e.pool.QueryRow(t.Context(), `SELECT max(at) FROM fos_brain_events WHERE workspace_id = $1`, tn.ws).Scan(&newestAfter)
	if !newestAfter.Equal(newest) {
		t.Fatal("the cap dropped the newest rows")
	}
	if e.logCount(t, other.ws) != 1 {
		t.Fatal("another workspace's row went in this one's prune")
	}
	if brainevents.PruneEvery != time.Hour || brainevents.Retention != 7*24*time.Hour {
		t.Fatal("prune every hour, keep 7 days")
	}
}

func TestReplayWindowSevenDays(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("replay")
	e.seedDocs(tn, 3, "sales")
	if _, err := e.b.IngestText(tn.ctx(), brainText("Replayed", "In the log.")); err != nil {
		t.Fatal(err)
	}
	e.events(tn.ws, true)
	e.ev.WaitLog()
	e.advance(time.Minute) // the test clock started before the agents and notes were made
	// An event from 8 days ago is outside any window.
	old := e.d.Now().Add(-8 * 24 * time.Hour)
	if _, err := e.pool.Exec(t.Context(), `INSERT INTO fos_brain_events (workspace_id, id, type, at, body) VALUES ($1, gen_random_uuid(), 'graph.changed', $2, '{"type":"graph.changed","old":true}')`, tn.ws, old); err != nil {
		t.Fatal(err)
	}
	var r brainevents.Replay
	res := e.do(http.MethodGet, api+"/brain/replay", &tn.member, tn.ws)
	if res.code != http.StatusOK {
		t.Fatalf("replay %d %s", res.code, res.body)
	}
	if err := json.Unmarshal(res.body, &r); err != nil {
		t.Fatal(err)
	}
	if got := r.To.Sub(r.From); got != brainevents.Retention {
		t.Fatalf("default window %v", got)
	}
	if len(r.Events) < 4 || strings.Contains(string(res.body), `"old":true`) {
		t.Fatalf("%d events, old one in: %v", len(r.Events), strings.Contains(string(res.body), `"old":true`))
	}
	var first map[string]any
	_ = json.Unmarshal(r.Events[0], &first)
	if first["type"] != brainevents.IngestStarted {
		t.Fatalf("events aren't in order: first %v", first["type"])
	}
	for _, raw := range r.Events {
		if err := brainevents.ValidateJSON(raw); err != nil {
			t.Fatalf("replayed %s: %v", raw, err)
		}
	}
	if len(r.Agents) == 0 || len(r.Nodes) == 0 {
		t.Fatalf("agents %d, nodes %d", len(r.Agents), len(r.Nodes))
	}
	// A from older than 7 days is clamped to 7 days; to before from is invalid.
	from := e.d.Now().Add(-30 * 24 * time.Hour).Format(time.RFC3339)
	res = e.do(http.MethodGet, api+"/brain/replay?from="+from, &tn.member, tn.ws)
	_ = json.Unmarshal(res.body, &r)
	if res.code != http.StatusOK || r.To.Sub(r.From) != brainevents.Retention || strings.Contains(string(res.body), `"old":true`) {
		t.Fatalf("clamp: %d %v", res.code, r.To.Sub(r.From))
	}
	to := e.d.Now().Add(-48 * time.Hour).Format(time.RFC3339)
	res = e.do(http.MethodGet, api+"/brain/replay?from="+e.d.Now().Add(-time.Hour).Format(time.RFC3339)+"&to="+to, &tn.member, tn.ws)
	if res.code != http.StatusBadRequest {
		t.Fatalf("to before from: %d", res.code)
	}
	if res := e.do(http.MethodGet, api+"/brain/replay?from=yesterday", &tn.member, tn.ws); res.code != http.StatusBadRequest {
		t.Fatalf("a bad time: %d", res.code)
	}
	// A narrow window holds only its events.
	res = e.do(http.MethodGet, api+"/brain/replay?from="+e.d.Now().Add(-6*24*time.Hour).Format(time.RFC3339)+"&to="+e.d.Now().Add(-5*24*time.Hour).Format(time.RFC3339), &tn.member, tn.ws)
	_ = json.Unmarshal(res.body, &r)
	if res.code != http.StatusOK || len(r.Events) != 0 {
		t.Fatalf("narrow window: %d, %d events", res.code, len(r.Events))
	}
}

func TestReplayTenancy(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("rt-a"), e.tenant("rt-b")
	if _, err := e.b.IngestText(a.ctx(), brainText("A only", "A's note.")); err != nil {
		t.Fatal(err)
	}
	e.events(a.ws, true)
	e.ev.WaitLog()
	var r brainevents.Replay
	res := e.do(http.MethodGet, api+"/brain/replay", &b.member, b.ws)
	if err := json.Unmarshal(res.body, &r); err != nil || res.code != 200 {
		t.Fatal(res.code, err)
	}
	if len(r.Events) != 0 {
		t.Fatalf("B's replay holds A's events: %s", res.body)
	}
	for _, ag := range r.Agents {
		var ws uuid.UUID
		_ = e.pool.QueryRow(t.Context(), `SELECT workspace_id FROM fos_agents WHERE id = $1`, ag.ID).Scan(&ws)
		if ws != b.ws {
			t.Fatalf("B's replay holds another workspace's agent %s", ag.ID)
		}
	}
	// B's member asking for A's replay: not found.
	if res := e.do(http.MethodGet, api+"/brain/replay", &b.member, a.ws); res.code != http.StatusNotFound {
		t.Fatalf("B on A's replay: %d", res.code)
	}
}

// TestInstrumentShapes: the Go validator and contracts/brain/events.json
// agree on every fixture, and every event Go emits validates (the env's tap
// checks each one in every test here).
func TestInstrumentShapes(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	dir := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "contracts", "brain", "fixtures")
	n := 0
	for _, kind := range []string{"valid", "invalid"} {
		files, err := os.ReadDir(filepath.Join(dir, kind))
		if err != nil {
			t.Fatal(err)
		}
		for _, f := range files {
			name := f.Name()
			if strings.HasPrefix(name, "_") || !strings.HasPrefix(name, "events--") {
				continue // the guest shapes (events.guest_*) are B-75's, P4
			}
			raw, err := os.ReadFile(filepath.Join(dir, kind, name))
			if err != nil {
				t.Fatal(err)
			}
			err = brainevents.ValidateJSON(raw)
			if kind == "valid" && err != nil {
				t.Errorf("valid %s refused: %v", name, err)
			}
			if kind == "invalid" && err == nil {
				t.Errorf("invalid %s accepted", name)
			}
			n++
		}
	}
	if n < 11 {
		t.Fatalf("only %d fixtures", n)
	}
	// Each type's wire shape: exactly K6's fields.
	agent := uuid.New()
	ing, _ := uuid.NewV7()
	dept := uuid.NewString()
	at := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		ev   brainevents.Event
		keys string
	}{
		{brainevents.Event{Type: brainevents.KnowledgeRead, At: at, AgentID: &agent, Target: &brainevents.Target{URI: "optimal://x"}, Op: "search", Count: 2}, "agent_id,at,count,op,run_id,target,type"},
		{brainevents.Event{Type: brainevents.KnowledgeWrite, At: at, Target: &brainevents.Target{Node: "kp:1"}, Kind: "ingest", Count: 1}, "agent_id,at,count,kind,run_id,target,type"},
		{brainevents.Event{Type: brainevents.IngestProgress, At: at, IngestID: ing, Source: "uploads", Done: 1, Total: 3}, "agent_id,at,done,ingest_id,run_id,source,total,type"},
		{brainevents.Event{Type: brainevents.NodeAdded, At: at, Node: &brainevents.Node{ID: "kp:1", Kind: "knowledge_page", Department: &dept}}, "agent_id,at,node,run_id,type"},
		{brainevents.Event{Type: brainevents.GraphChanged, At: at, Added: 51}, "added,agent_id,at,removed,run_id,type"},
	} {
		b, err := c.ev.MarshalJSON()
		if err != nil || brainevents.ValidateJSON(b) != nil {
			t.Fatalf("%s: %s %v", c.ev.Type, b, err)
		}
		var m map[string]any
		_ = json.Unmarshal(b, &m)
		var keys []string
		for k := range m {
			keys = append(keys, k)
		}
		sortStrings(keys)
		if strings.Join(keys, ",") != c.keys {
			t.Errorf("%s keys %v, want %s", c.ev.Type, keys, c.keys)
		}
	}
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}

// TestBInstrumentRoleMatrix: member and up read B's routes; a viewer is
// refused; no session is 401; registered through platform.Routes with
// their gates.
func TestBInstrumentRoleMatrix(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("roles")
	for _, path := range []string{"/brain/events", "/brain/replay", "/instrument/prefs"} {
		info, ok := e.d.Routes.Lookup(http.MethodGet, api+path)
		if !ok || info.MinRole != platform.RoleMember || info.Class != platform.ClassRead || info.Module != brainevents.Module {
			t.Fatalf("%s: %+v (registered %v)", path, info, ok)
		}
		if r := e.do(http.MethodGet, api+path, nil, tn.ws); r.code != http.StatusUnauthorized {
			t.Errorf("%s without a session: %d", path, r.code)
		}
		if r := e.do(http.MethodGet, api+path, &tn.viewer, tn.ws); r.code != http.StatusForbidden {
			t.Errorf("%s as a viewer: %d", path, r.code)
		}
		for _, u := range []struct {
			name string
			code int
		}{{"member", 200}, {"owner", 200}} {
			user := tn.member
			if u.name == "owner" {
				user = tn.owner
			}
			r := e.do(http.MethodGet, api+path, &user, tn.ws)
			if r.code != u.code {
				t.Errorf("%s as %s: %d", path, u.name, r.code)
			}
		}
	}
}
