package oe

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func randID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func statusOf(err error) int {
	var pe *platform.Error
	if errors.As(err, &pe) {
		return pe.Status
	}
	return 0
}

// exercise runs the allow-list end to end: an OE workspace for a FounderOS
// workspace (slug fos-<id>, external_id), lookup, a workspace-scoped key,
// and every request-path route through that key. live marks the real engine,
// which may refuse an asset type it has no adapter for.
func exercise(t *testing.T, install API, live bool, cleanup func(id string)) {
	ctx := context.Background()
	fosID := "test-" + randID()
	slug := "fos-" + fosID

	if found, err := install.FindWorkspace(ctx, fosID, slug); err != nil || found != nil {
		t.Fatalf("lookup before create: %v %v", found, err)
	}
	ws, err := install.CreateWorkspace(ctx, CreateWorkspaceInput{Slug: slug, Name: "Test " + fosID, ExternalID: fosID})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cleanup(ws.ID) })
	if ws.ID == "" || ws.Slug != slug {
		t.Fatalf("workspace %+v", ws)
	}
	// external_id is stored on the workspace itself (not inferred from the
	// slug), finds nothing for another id, and is unique among active ones.
	found, err := install.FindWorkspace(ctx, fosID, "")
	if err != nil || found == nil || found.ID != ws.ID || found.ExternalID != fosID || ws.ExternalID != fosID {
		t.Fatalf("lookup by external_id: %+v %v (created %+v)", found, err, ws)
	}
	if other, err := install.FindWorkspace(ctx, "test-"+randID(), ""); err != nil || other != nil {
		t.Fatalf("lookup of an unknown external_id: %+v %v", other, err)
	}
	if dup, err := install.CreateWorkspace(ctx, CreateWorkspaceInput{Slug: slug + "-dup", Name: "Dup " + fosID, ExternalID: fosID}); StatusOf(err) != 409 {
		if err == nil {
			cleanup(dup.ID)
		}
		t.Fatalf("a second active workspace took the same external_id: %+v %v", dup, err)
	}

	minted, err := install.MintKey(ctx, MintKeyInput{Name: "founderos " + slug, Scopes: []string{"read", "write"}, WorkspaceScope: []string{ws.ID}})
	if err != nil || !strings.HasPrefix(minted.Key, "oe_") {
		t.Fatalf("mint: %+v %v", minted.ID, err)
	}
	scoped := install.WithKey(minted.Key)

	// The scoped key reaches only its own workspace.
	if _, err := scoped.Search(ctx, "default", SearchQuery{Q: "x"}); StatusOf(err) != 403 {
		t.Fatalf("scoped key read another workspace: %v", err)
	}

	in, err := scoped.Ingest(ctx, ws.ID, IngestInput{Text: "FounderOS revenue was 42 dollars in week " + fosID + ".", Title: "Revenue note"})
	if err != nil || !in.OK || in.SignalID == "" {
		t.Fatalf("ingest %+v %v", in, err)
	}
	res, err := scoped.Search(ctx, ws.ID, SearchQuery{Q: "revenue", Limit: 5})
	if err != nil || len(res.Results) == 0 || res.Results[0].URI == "" || !strings.HasPrefix(res.Results[0].URI, "optimal://") {
		t.Fatalf("search %+v %v", res, err)
	}
	rag, err := scoped.Rag(ctx, ws.ID, RagRequest{Query: "what was revenue"})
	if err != nil || len(rag.Envelope.Sources) == 0 {
		t.Fatalf("rag %+v %v", rag, err)
	}
	var events []string
	stream, err := scoped.RagStream(ctx, ws.ID, RagRequest{Query: "what was revenue"}, func(e RagEvent) error {
		events = append(events, e.Event)
		return nil
	})
	if err != nil || len(stream.Envelope.Sources) == 0 || !contains(events, "envelope") || !contains(events, "done") {
		t.Fatalf("rag stream %v %+v %v", events, stream, err)
	}
	if _, err := scoped.Workspace(ctx, ws.ID); err != nil {
		t.Fatalf("workspace nodes: %v", err)
	}
	if _, err := scoped.Graph(ctx, ws.ID, 50, 0); err != nil {
		t.Fatalf("graph: %v", err)
	}
	if _, err := scoped.NodeFiles(ctx, ws.ID, "inbox"); err != nil && StatusOf(err) != 404 {
		t.Fatalf("node files: %v", err)
	}
	if _, err := scoped.UploadAsset(ctx, ws.ID, "note.txt", []byte("hello asset")); err != nil {
		// The engine's asset path needs an adapter for some types; a refusal
		// must still come back as an honest error, not a crash.
		if !live || statusOf(err) == 0 {
			t.Fatalf("asset: %v", err)
		}
		t.Logf("asset upload refused by the engine: %v", err)
	}

	readBack(t, scoped, ws.ID, res.Results[0].URI)
	commitSession(t, scoped, ws.ID, fosID)

	if h, err := install.Health(ctx); err != nil || !h.Live {
		t.Fatalf("health %+v %v", h, err)
	}
	// A wrong key is refused.
	if _, err := install.WithKey("oe_000000000000000000000000_wrong").Search(ctx, ws.ID, SearchQuery{Q: "x"}); StatusOf(err) != 401 {
		t.Fatalf("bad key: %v", err)
	}
}

// readBack opens a search hit the way a citation does (GET /api/read): by
// URI at the full tier, by id at l0, and never from another workspace.
func readBack(t *testing.T, scoped API, ws, uri string) {
	t.Helper()
	ctx := context.Background()
	r, err := scoped.Read(ctx, ws, uri, "full")
	if err != nil || r.URI != uri || r.ID == "" || r.ServedTier != "full" || !strings.Contains(r.Text, "42 dollars") {
		t.Fatalf("read %s at full: %+v %v (%s)", uri, r, err, r.Raw)
	}
	byID, err := scoped.Read(ctx, ws, r.ID, "l0")
	if err != nil || byID.URI != uri || byID.Text == "" || byID.ServedTier == "" {
		t.Fatalf("read id %s at l0: %+v %v", r.ID, byID, err)
	}
	if _, err := scoped.Read(ctx, ws, "optimal://"+ws+"/signals/nothing-here", "full"); statusOf(err) != 404 {
		t.Fatalf("read of a missing uri: %v", err)
	}
	if _, err := scoped.Read(ctx, "default", uri, "full"); StatusOf(err) != 403 {
		t.Fatalf("scoped key read in another workspace: %v", err)
	}
}

// commitSession commits a finished chat (POST /api/sessions/commit), retries
// it, reuses its correlation id for another transcript, and reads the
// session back as a context.
func commitSession(t *testing.T, scoped API, ws, fosID string) {
	t.Helper()
	ctx := context.Background()
	said := "We moved the launch of " + fosID + " to Friday."
	commit := SessionCommit{
		SessionID: "s-" + fosID, Title: "Launch chat", CorrelationID: "c-" + fosID,
		Messages: []SessionMessage{{Role: "user", Content: said}, {Role: "assistant", Content: "Noted: the launch is on Friday."}},
	}
	type committed struct {
		SessionID    string `json:"session_id"`
		URI          string `json:"uri"`
		WorkspaceID  string `json:"workspace_id"`
		MessageCount int    `json:"message_count"`
		Replayed     bool   `json:"replayed"`
	}
	send := func(s SessionCommit) (committed, error) {
		raw, err := scoped.CommitSession(ctx, ws, s)
		var c committed
		if err == nil {
			if jerr := json.Unmarshal(raw, &c); jerr != nil {
				t.Fatalf("commit response %s: %v", raw, jerr)
			}
		}
		return c, err
	}
	first, err := send(commit)
	if err != nil || first.Replayed || first.SessionID == "" || first.WorkspaceID != ws || first.MessageCount != 2 ||
		first.URI != "optimal://"+ws+"/sessions/"+first.SessionID {
		t.Fatalf("commit: %+v %v", first, err)
	}
	// A retry (same correlation id, same transcript) replays the first commit.
	again, err := send(commit)
	if err != nil || !again.Replayed || again.SessionID != first.SessionID || again.URI != first.URI {
		t.Fatalf("retried commit: %+v %v", again, err)
	}
	// Another transcript under the same correlation id is refused.
	other := commit
	other.Messages = []SessionMessage{{Role: "user", Content: "Something else entirely."}}
	if _, err := send(other); StatusOf(err) != 409 {
		t.Fatalf("a second transcript under one correlation id: %v", err)
	}
	// The session is a context in its workspace.
	r, err := scoped.Read(ctx, ws, first.URI, "full")
	if err != nil || r.URI != first.URI || !strings.Contains(r.Text, said) {
		t.Fatalf("read the committed session: %+v %v", r, err)
	}
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

func TestClientAgainstFake(t *testing.T) {
	f := NewFake()
	exercise(t, f.Client(), false, f.DeleteWorkspace)
}

func TestClientAgainstLiveOE(t *testing.T) {
	url, key := fostest.LiveOE(t)
	exercise(t, New(url, key, nil), true, func(id string) { fostest.ArchiveOEWorkspace(url, key, id) })
}

// TestExternalIDLookupAgainstLiveOE checks the engine side of the FounderOS
// workspace binding: GET /api/workspaces?external_id= filters on the engine
// (not only in FindWorkspace), an archived workspace keeps its external_id but
// is no longer the binding, and a new workspace can then take the id (the
// path fos-links-repair takes).
func TestExternalIDLookupAgainstLiveOE(t *testing.T) {
	url, key := fostest.LiveOE(t)
	install := New(url, key, nil)
	ctx := context.Background()
	fosID := "test-" + randID()

	list := func() []Workspace {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url+"/api/workspaces?external_id="+fosID, nil)
		req.Header.Set("Authorization", "Bearer "+key)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out struct {
			Workspaces []Workspace `json:"workspaces"`
		}
		if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&out) != nil {
			t.Fatalf("GET /api/workspaces?external_id=: HTTP %d", resp.StatusCode)
		}
		return out.Workspaces
	}

	first, err := install.CreateWorkspace(ctx, CreateWorkspaceInput{Slug: "fos-" + fosID, Name: "Test " + fosID, ExternalID: fosID})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { fostest.ArchiveOEWorkspace(url, key, first.ID) })
	if got := list(); len(got) != 1 || got[0].ID != first.ID || got[0].ExternalID != fosID {
		t.Fatalf("engine-side external_id filter: %+v", got)
	}

	fostest.ArchiveOEWorkspace(url, key, first.ID)
	if found, err := install.FindWorkspace(ctx, fosID, ""); err != nil || found != nil {
		t.Fatalf("an archived workspace is still the binding: %+v %v", found, err)
	}
	if got := list(); len(got) != 1 || got[0].Status != "archived" {
		t.Fatalf("archived workspace in the lookup: %+v", got)
	}

	second, err := install.CreateWorkspace(ctx, CreateWorkspaceInput{Slug: "fos-" + fosID + "-2", Name: "Test " + fosID, ExternalID: fosID})
	if err != nil {
		t.Fatalf("re-binding the external_id after archive: %v", err)
	}
	t.Cleanup(func() { fostest.ArchiveOEWorkspace(url, key, second.ID) })
	if found, err := install.FindWorkspace(ctx, fosID, ""); err != nil || found == nil || found.ID != second.ID {
		t.Fatalf("lookup after re-binding: %+v %v", found, err)
	}
	if got := list(); len(got) != 2 {
		t.Fatalf("lookup lists every status: %+v", got)
	}
}

func TestNotConfigured(t *testing.T) {
	ctx := context.Background()
	if _, err := New("", "k", nil).Search(ctx, "w", SearchQuery{Q: "x"}); statusOf(err) != 503 {
		t.Fatalf("no URL: %v", err)
	}
	if _, err := New("http://127.0.0.1:1", "", nil).Health(ctx); statusOf(err) != 503 {
		t.Fatalf("no key: %v", err)
	}
	s := attachedService(platform.ConfigFrom(func(string) string { return "" }))
	if h := s.Health(ctx); h.State != platform.StateNotSetUp || s.Configured() {
		t.Fatalf("health %+v", h)
	}
	s = attachedService(platform.ConfigFrom(func(k string) string { return map[string]string{"OPTIMAL_ENGINE_URL": "http://127.0.0.1:1"}[k] }))
	if h := s.Health(ctx); h.State != platform.StateNotSetUp || !strings.Contains(h.Detail, "OPTIMAL_BOOTSTRAP_KEY") {
		t.Fatalf("health without key %+v", h)
	}
	s = attachedService(platform.ConfigFrom(func(k string) string {
		return map[string]string{"OPTIMAL_ENGINE_URL": "http://127.0.0.1:1", "OPTIMAL_BOOTSTRAP_KEY": "oe_x_y"}[k]
	}))
	if h := s.Health(ctx); h.State != platform.StateError {
		t.Fatalf("unreachable engine %+v", h)
	}
}

func TestFakeServiceHealthAndScenarios(t *testing.T) {
	s := attachedService(platform.ConfigFrom(func(k string) string { return map[string]string{"FOS_FAKES": "oe"}[k] }))
	if s.FakeOE == nil || !s.Install.Fake() || !s.Configured() {
		t.Fatal("fake not selected")
	}
	ctx := context.Background()
	if h := s.Health(ctx); h.State == platform.StateLive || !h.Fake {
		t.Fatalf("a fake reported %+v", h)
	}
	s.FakeOE.Set(fakes.ScenarioError)
	if _, err := s.Install.Health(ctx); statusOf(err) != 502 {
		t.Fatalf("error scenario: %v", err)
	}
	if h := s.Health(ctx); h.State != platform.StateError {
		t.Fatalf("error scenario health %+v", h)
	}
	s.FakeOE.Set(fakes.ScenarioNotConfigured)
	if _, err := s.Install.Health(ctx); statusOf(err) != 503 {
		t.Fatalf("not_configured scenario: %v", err)
	}
}

// attachedService is NewService on fresh Deps with Attach (W12: the per-scope
// switch and the install fake are set there).
func attachedService(cfg platform.Config) *Service {
	s := NewService(cfg)
	Attach(platform.NewDeps(cfg, nil, nil, nil), s)
	return s
}
