package brain_test

import (
	"net/http"
	"testing"
)

type nodesBody struct {
	Items []struct {
		ID          string  `json:"id"`
		Slug        string  `json:"slug"`
		Name        string  `json:"name"`
		Kind        string  `json:"kind"`
		ParentID    *string `json:"parent_id"`
		SignalCount int     `json:"signal_count"`
	} `json:"items"`
}

// W06-48: the live engine's /api/workspace lists only its nodes table, so a
// note ingested without a node (it lands in "inbox") had no node in Files.
// /brain/nodes now adds every node /api/graph counts contexts for that the
// forest leaves out, once, at the top level, and its files open.
func TestNodesListUnlistedInbox(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("unlisted")
	e.seed(tn, 2, "inbox")
	e.seed(tn, 1, "sales")
	e.fake.LeaveOutOfForest("inbox")

	r := e.do(http.MethodGet, api+"/brain/nodes", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var b nodesBody
	r.json(t, &b)
	seen := map[string]int{}
	for _, n := range b.Items {
		seen[n.Slug]++
		if n.Slug == "inbox" {
			if n.Name != "Inbox" || n.ParentID != nil || n.SignalCount != 2 || n.ID == "" || n.Kind == "" {
				t.Fatalf("inbox node %+v", n)
			}
		}
	}
	if seen["inbox"] != 1 || seen["sales"] != 1 || seen["root"] != 1 || len(b.Items) != 3 {
		t.Fatalf("nodes %+v", b.Items)
	}
	r = e.do(http.MethodGet, api+"/brain/nodes/inbox/files", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var f struct {
		Files []struct {
			Path string `json:"path"`
		} `json:"files"`
	}
	r.json(t, &f)
	if len(f.Files) != 2 {
		t.Fatalf("inbox files %+v", f.Files)
	}

	// A forest that lists inbox itself: still one inbox, the forest's.
	e2 := newEnv(t)
	tn2 := e2.tenant("listed")
	e2.seed(tn2, 1, "inbox")
	r = e2.do(http.MethodGet, api+"/brain/nodes", &tn2.member, tn2.ws, nil)
	want(t, r, http.StatusOK)
	var b2 nodesBody
	r.json(t, &b2)
	n := 0
	for _, x := range b2.Items {
		if x.Slug == "inbox" {
			n++
			if x.ParentID == nil {
				t.Fatalf("the forest's inbox lost its parent: %+v", x)
			}
		}
	}
	if n != 1 {
		t.Fatalf("nodes %+v", b2.Items)
	}
}
