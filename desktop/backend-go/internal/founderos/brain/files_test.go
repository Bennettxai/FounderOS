package brain_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
)

// M07-B07: the node forest comes back flat with parent_id and signal counts.
func TestNodesForest(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("forest")
	e.seed(tn, 2, "sales")
	e.seed(tn, 1, "finance")
	r := e.do(http.MethodGet, api+"/brain/nodes", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var b struct {
		Items []struct {
			ID, Slug, Name, Kind string
			ParentID             *string `json:"parent_id"`
			SignalCount          int     `json:"signal_count"`
		} `json:"items"`
	}
	r.json(t, &b)
	if len(b.Items) != 3 {
		t.Fatalf("nodes %+v", b.Items)
	}
	var root string
	counts := map[string]int{}
	for _, n := range b.Items {
		if n.ParentID == nil {
			root = n.ID
		}
		counts[n.Slug] = n.SignalCount
	}
	for _, n := range b.Items {
		if n.ParentID != nil && *n.ParentID != root {
			t.Fatalf("%s's parent %s isn't the root", n.Slug, *n.ParentID)
		}
	}
	if root == "" || counts["sales"] != 2 || counts["finance"] != 1 || counts["root"] != 3 {
		t.Fatalf("counts %v root %q", counts, root)
	}
	// While OE is unreachable the brain refuses browsing with the reason.
	e.fake.Set(fakes.ScenarioError)
	e.advance(brain.ViewTTL + time.Second)
	r = e.do(http.MethodGet, api+"/brain/nodes", &tn.member, tn.ws, nil)
	wantErr(t, r, http.StatusBadGateway, "oe_failed")
	if !strings.Contains(string(r.body), "snapshot") {
		t.Fatalf("snapshot refusal should name the snapshot: %s", r.body)
	}
}

// M07-B07: one node's files.
func TestNodeFiles(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("nodefiles")
	e.seed(tn, 2, "sales")
	e.seed(tn, 1, "finance")
	r := e.do(http.MethodGet, api+"/brain/nodes/sales/files", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var b struct {
		Files []struct {
			Name, Path string
			IsDir      bool  `json:"is_dir"`
			Size       int64 `json:"size"`
		} `json:"files"`
	}
	r.json(t, &b)
	if len(b.Files) != 2 {
		t.Fatalf("files %+v", b.Files)
	}
	for _, f := range b.Files {
		if f.Name == "" || !strings.HasPrefix(f.Path, "optimal://") || f.IsDir || f.Size <= 0 {
			t.Fatalf("file %+v", f)
		}
	}
	if !strings.Contains(string(r.body), `"is_dir":false`) {
		t.Fatalf("is_dir missing: %s", r.body)
	}
	r = e.do(http.MethodGet, api+"/brain/nodes/nowhere/files", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
}

// M07-B07: every count whose read failed is null; the state stays honest.
func TestStatsNullOnFailure(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("statsnull")
	e.seed(tn, 4, "inbox")
	e.fake.FailRoute("/api/memory-core/claim-review", 500)
	r := e.do(http.MethodGet, api+"/brain/stats", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var st map[string]*int64
	r.json(t, &st)
	if st["claims_pending"] != nil {
		t.Fatalf("claims_pending %d after a failed read, want null", *st["claims_pending"])
	}
	if st["signals"] == nil || *st["signals"] != 4 {
		t.Fatalf("signals %v", st["signals"])
	}
	// Down with no snapshot: every count is null, never 0.
	e2 := newEnv(t)
	tn2 := e2.tenant("statsnull-down")
	_ = e2.oeWS(tn2)
	e2.fake.Set(fakes.ScenarioError)
	r = e2.do(http.MethodGet, api+"/brain/stats", &tn2.member, tn2.ws, nil)
	want(t, r, http.StatusOK)
	r.json(t, &st)
	for k, v := range st {
		if v != nil {
			t.Fatalf("%s = %d while down, want null", k, *v)
		}
	}
	if len(st) != 6 {
		t.Fatalf("stats keys %v", st)
	}
}
