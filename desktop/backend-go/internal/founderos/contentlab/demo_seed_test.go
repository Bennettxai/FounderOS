package contentlab_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func demoLab(t *testing.T) (*env, tenant, uuid.UUID, *world.World) {
	t.Helper()
	e := newEnv(t, noCintel) // no Content Lab on the install: the demo needs none
	tn := e.tenant("demo-lab")
	demo := fostest.NewDemoWorkspace(t, e.pool, tn.owner, tn.ws)
	w, err := world.Generate(42, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	return e, tn, demo, w
}

func (e *env) n(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.pool.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

// denyIn walks every JSON string value (not keys, not enum fields) for a
// word the demo workspace never shows.
func denyIn(t *testing.T, where string, raw []byte) {
	t.Helper()
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("%s: %v", where, err)
	}
	var walk func(key string, v any)
	walk = func(key string, v any) {
		switch x := v.(type) {
		case string:
			if key == "type" || key == "kind" || key == "state" || key == "mode" || key == "level" {
				return
			}
			if d, ok := world.ContainsDenyWord(x); ok {
				t.Errorf("%s: %s=%q shows %q", where, key, x, d)
			}
		case []any:
			for _, y := range x {
				walk(key, y)
			}
		case map[string]any:
			for k, y := range x {
				walk(k, y)
			}
		}
	}
	walk("", v)
}

// TestDemoSeed (W12-12): the Content Lab seed writes only the demo workspace,
// refuses a real one, and runs again without doubling.
func TestDemoSeed(t *testing.T) {
	e, tn, demo, w := demoLab(t)
	if err := contentlab.DemoSeed(platform.JobScope(context.Background(), tn.ws, "demo.generate"), e.d, w); err == nil {
		t.Fatal("DemoSeed ran on a real workspace")
	}
	start := time.Now()
	if err := contentlab.DemoSeed(platform.JobScope(context.Background(), demo, "demo.generate"), e.d, w); err != nil {
		t.Fatal(err)
	}
	t.Logf("Content Lab DemoSeed took %s", time.Since(start).Round(time.Millisecond))
	if n := e.n(`SELECT count(*) FROM fos_lab_runs WHERE workspace_id = $1 AND state = 'done'`, demo); n < 365 {
		t.Fatalf("%d runs", n)
	}
	if n := e.n(`SELECT count(*) FROM fos_lab_sync WHERE workspace_id = $1 AND last_pull_at IS NOT NULL`, demo); n != 1 {
		t.Fatal("no sync row")
	}
	for _, tbl := range []string{"fos_lab_runs", "fos_lab_sync", "fos_lab_lines", "fos_lab_handoffs"} {
		if n := e.n(`SELECT count(*) FROM `+tbl+` WHERE workspace_id = $1`, tn.ws); n != 0 {
			t.Errorf("%s: %d rows in the real workspace", tbl, n)
		}
	}
	// The fakes reload at boot without touching the rows.
	before := e.n(`SELECT count(*) FROM fos_lab_runs WHERE workspace_id = $1`, demo)
	if err := contentlab.DemoSeedFakes(platform.JobScope(context.Background(), demo, "demo.seed_fakes"), e.d, w); err != nil {
		t.Fatal(err)
	}
	if after := e.n(`SELECT count(*) FROM fos_lab_runs WHERE workspace_id = $1`, demo); after != before {
		t.Fatal("DemoSeedFakes wrote rows")
	}
	// The daily advance adds one sync, once.
	day := w.AsOf.AddDate(0, 0, 1)
	for i := 0; i < 2; i++ {
		if err := contentlab.DemoAdvance(platform.JobScope(context.Background(), demo, "demo.advance"), e.d, w, day); err != nil {
			t.Fatal(err)
		}
	}
	if after := e.n(`SELECT count(*) FROM fos_lab_runs WHERE workspace_id = $1`, demo); after != before+1 {
		t.Fatalf("advance: %d -> %d", before, after)
	}
}

// TestDemoLabSeeded (W12-16): the Lab's read routes in the demo workspace
// answer from the world, live, with no word the workspace never shows; the
// real workspace beside it stays honest (Not configured).
func TestDemoLabSeeded(t *testing.T) {
	e, tn, demo, w := demoLab(t)
	if err := contentlab.DemoSeed(platform.JobScope(context.Background(), demo, "demo.generate"), e.d, w); err != nil {
		t.Fatal(err)
	}
	var st struct {
		Mode  string `json:"mode"`
		Fakes bool   `json:"fakes"`
	}
	r := e.do("GET", api+"/status", &tn.owner, demo, nil)
	r.json(t, &st)
	if r.code != 200 || st.Mode != "ready" || st.Fakes {
		t.Fatalf("demo status %d %s", r.code, r.body)
	}
	denyIn(t, "status", r.body)
	for _, p := range []string{"today", "radar", "breakouts", "playbook", "ideas", "ledger"} {
		r := e.do("GET", api+"/pages/"+p, &tn.owner, demo, nil)
		if r.code != 200 {
			t.Fatalf("page %s: %d %s", p, r.code, r.body)
		}
		denyIn(t, "page "+p, r.body)
		if strings.Contains(string(r.body), "brodyautomates") {
			t.Errorf("page %s names the fixture account", p)
		}
	}
	all := ""
	for _, p := range []string{"today", "radar", "breakouts"} {
		all += string(e.do("GET", api+"/pages/"+p, &tn.owner, demo, nil).body)
	}
	if !strings.Contains(all, w.Accounts[0].Handle) || !strings.Contains(all, w.Creators[0].Handle) {
		t.Error("the pages don't name the world's account and creators")
	}
	var src struct {
		Items []struct {
			Handle string `json:"handle"`
			Kind   string `json:"kind"`
		} `json:"items"`
	}
	r = e.do("GET", api+"/sources", &tn.owner, demo, nil)
	r.json(t, &src)
	if r.code != 200 || len(src.Items) != len(w.Accounts)+len(w.Creators) {
		t.Fatalf("sources %d %s", r.code, r.body)
	}
	denyIn(t, "sources", r.body)
	// Adding a source completes against the fake.
	if r := e.do("POST", api+"/sources", &tn.owner, demo, map[string]any{"platform": "instagram", "handle": "@newcreatorfeed", "kind": "tracked"}); r.code != 201 {
		t.Fatalf("add source: %d %s", r.code, r.body)
	}
	// The real workspace beside it: no Content Lab on this install.
	r = e.do("GET", api+"/status", &tn.owner, tn.ws, nil)
	r.json(t, &st)
	if st.Mode != "not_configured" {
		t.Fatalf("real workspace status %s", r.body)
	}
}
