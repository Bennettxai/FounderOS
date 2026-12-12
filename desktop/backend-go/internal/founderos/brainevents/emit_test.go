package brainevents_test

// B-56 (the OE decorator), B-57 (ingest.* and knowledge.write), B-58 (the
// refresh diff), B-59 (coalescing; honest), B-60 (demo workspaces).

import (
	"context"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/links"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func only(evs []brainevents.Event, typ string) []brainevents.Event {
	var out []brainevents.Event
	for _, e := range evs {
		if e.Type == typ {
			out = append(out, e)
		}
	}
	return out
}

func TestReadOnToolCallComplete(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("read")
	ids := e.seedDocs(tn, 3, "sales")
	agent, run := uuid.NewString(), uuid.NewString()
	e.events(tn.ws, false)

	if _, err := e.tool("brain_search", tn, agent, run, map[string]any{"q": "retainer"}); err != nil {
		t.Fatal(err)
	}
	reads := only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	if len(reads) != 1 || reads[0].Op != brainevents.OpSearch || reads[0].Count != 1 || reads[0].Target == nil || reads[0].Target.URI == "" {
		t.Fatalf("search: %+v", reads)
	}
	uri := e.uriOf(tn, "sales", ids[0])
	if _, err := e.tool("brain_read", tn, agent, run, map[string]any{"uri": uri}); err != nil {
		t.Fatal(err)
	}
	reads = only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	if len(reads) != 1 || reads[0].Op != brainevents.OpRead || reads[0].Target.URI != uri {
		t.Fatalf("read: %+v", reads)
	}
	if _, err := e.tool("brain_ask", tn, agent, run, map[string]any{"question": "What is the growth retainer?"}); err != nil {
		t.Fatal(err)
	}
	asks := only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	sawAsk := false
	for _, r := range asks {
		sawAsk = sawAsk || r.Op == brainevents.OpAsk
	}
	if !sawAsk {
		t.Fatalf("ask: %+v", asks)
	}
	// A person's own search (no agent) and the Brain's own reads (the
	// refresh, a system job) read on nobody's behalf: no knowledge.read.
	if _, err := e.b.Search(tn.ctx(), "retainer", 5); err != nil {
		t.Fatal(err)
	}
	e.refresh(tn)
	if reads := only(e.events(tn.ws, true), brainevents.KnowledgeRead); len(reads) != 0 {
		t.Fatalf("reads without an agent emitted %+v", reads)
	}
}

func TestReadCarriesAgentAndRun(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("actor")
	e.seedDocs(tn, 2, "")
	agent, run := uuid.New(), uuid.New()
	if _, err := e.tool("brain_search", tn, agent.String(), run.String(), map[string]any{"q": "retainer"}); err != nil {
		t.Fatal(err)
	}
	reads := only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	if len(reads) != 1 || reads[0].AgentID == nil || *reads[0].AgentID != agent || reads[0].RunID == nil || *reads[0].RunID != run {
		t.Fatalf("%+v", reads)
	}
	b, _ := reads[0].MarshalJSON()
	if !strings.Contains(string(b), `"agent_id":"`+agent.String()+`"`) || !strings.Contains(string(b), `"run_id":"`+run.String()+`"`) {
		t.Fatalf("wire: %s", b)
	}
	// WithActor without a run: run_id is null, still the agent's.
	ctx := brainevents.WithActor(tn.ctx(), agent.String(), "")
	api, ws, err := links.From(e.d).OE(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := api.Search(ctx, ws, oe.SearchQuery{Q: "retainer"}); err != nil {
		t.Fatal(err)
	}
	reads = only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	if len(reads) != 1 || reads[0].RunID != nil || *reads[0].AgentID != agent {
		t.Fatalf("no run: %+v", reads)
	}
}

func TestNoReadOnFailedCall(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("failed")
	e.seedDocs(tn, 1, "")
	e.events(tn.ws, false)
	e.fake.FailRoute("/api/search", 500)
	if _, err := e.tool("brain_search", tn, uuid.NewString(), uuid.NewString(), map[string]any{"q": "retainer"}); err == nil {
		t.Fatal("the search should fail")
	}
	e.fake.FailRoute("/api/ingest", 500)
	_, _ = e.b.IngestText(tn.ctx(), brainText("Will fail", "OE refuses this one."))
	evs := e.events(tn.ws, true)
	if len(only(evs, brainevents.KnowledgeRead))+len(only(evs, brainevents.KnowledgeWrite)) != 0 {
		t.Fatalf("a failed call emitted knowledge.*: %v", types(evs))
	}
}

// TestAllOECallsDecorated: every OE client FounderOS uses is the decorator
// (B §16's risk: a caller that bypasses it reads without a pulse).
func TestAllOECallsDecorated(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("decorated")
	if _, ok := oe.From(e.d).Install.(*brainevents.Observed); !ok {
		t.Fatalf("the install client is %T, not the decorator", oe.From(e.d).Install)
	}
	api, _, err := links.From(e.d).OE(tn.ctx())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := api.(*brainevents.Observed); !ok {
		t.Fatalf("links.OE hands out %T, not the decorator", api)
	}
	if _, ok := api.WithKey("k").(*brainevents.Observed); !ok {
		t.Fatal("WithKey drops the decorator")
	}
	// Nothing outside the oe package builds a client of its own, except
	// Connections' key check, which only asks /api/health.
	_, file, _, _ := runtime.Caller(0)
	root := filepath.Join(filepath.Dir(file), "..")
	allowed := map[string]string{"connections/checks.go": "Health"}
	var bad []string
	err = filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, "oe/") || strings.HasPrefix(rel, "fostest/") {
			return nil
		}
		f, err := parser.ParseFile(token.NewFileSet(), p, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if id, ok := sel.X.(*ast.Ident); ok && id.Name == "oe" && (sel.Sel.Name == "New" || sel.Sel.Name == "NewFake") {
				if allowed[rel] == "" {
					bad = append(bad, rel+": oe."+sel.Sel.Name)
				}
			}
			if sel.Sel.Name == "Client" {
				if inner, ok := sel.X.(*ast.SelectorExpr); ok && (inner.Sel.Name == "FakeOE" || inner.Sel.Name == "DemoOE") {
					bad = append(bad, rel+": "+inner.Sel.Name+".Client()")
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(bad) > 0 {
		t.Fatalf("OE clients built around the decorator:\n%s", strings.Join(bad, "\n"))
	}
	src, err := os.ReadFile(filepath.Join(root, "connections", "checks.go"))
	if err != nil || strings.Count(string(src), "oe.New(") != 1 || !strings.Contains(string(src), ").Health(ctx)") {
		t.Fatal("connections/checks.go builds an OE client for more than its health check")
	}
}

func TestIngestEventOrder(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("order")
	e.events(tn.ws, false)
	in, err := e.b.IngestText(tn.ctx(), brainText("Onboarding", "Day one: kickoff call and access."))
	if err != nil {
		t.Fatal(err)
	}
	evs := e.events(tn.ws, true)
	var seq []string
	var ingest uuid.UUID
	for _, ev := range evs {
		switch ev.Type {
		case brainevents.IngestStarted, brainevents.IngestProgress, brainevents.IngestFinished, brainevents.KnowledgeWrite:
			seq = append(seq, ev.Type)
		}
		if strings.HasPrefix(ev.Type, "ingest.") {
			if ingest == uuid.Nil {
				ingest = ev.IngestID
			}
			if ev.IngestID != ingest || ev.IngestID.Version() != 7 || ev.Total != 1 || ev.Source != "text" {
				t.Fatalf("ingest event %+v", ev)
			}
		}
	}
	want := "ingest.started,ingest.progress,ingest.finished,knowledge.write"
	if strings.Join(seq, ",") != want {
		t.Fatalf("order %v, want %s", seq, want)
	}
	w := only(evs, brainevents.KnowledgeWrite)[0]
	if w.Kind != brainevents.WriteIngest || w.Target == nil || w.Target.Node != "kp:"+*in.OESignalID {
		t.Fatalf("write %+v (signal %v)", w, in.OESignalID)
	}

	// A batch of 3 files is one job: started 0/3, progress to 3/3, finished.
	e.b.Wait()
	e.events(tn.ws, true)
	rows, err := e.b.IngestFiles(tn.ctx(), e.files(t, "a.md", "b.md", "c.md"), nil)
	if err != nil || len(rows) != 3 {
		t.Fatalf("files: %v (%d)", err, len(rows))
	}
	e.b.Wait()
	evs = e.events(tn.ws, true)
	for _, ev := range evs {
		if !strings.HasPrefix(ev.Type, "ingest.") {
			continue
		}
		if ev.Total != 3 || ev.Source != "uploads" {
			t.Fatalf("batch event %+v", ev)
		}
	}
	st, fin := only(evs, brainevents.IngestStarted), only(evs, brainevents.IngestFinished)
	if len(st) != 1 || st[0].Done != 0 || len(fin) != 1 || fin[0].Done != 3 || types(evs)[0] != brainevents.IngestStarted {
		t.Fatalf("batch: %v", types(evs))
	}
	if ws := only(evs, brainevents.KnowledgeWrite); len(ws) != 1 || ws[0].Count != 3 {
		t.Fatalf("3 writes in 250 ms coalesce into one with count 3: %+v", ws)
	}
}

func TestWriteOnIndexedOnly(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("indexed")
	e.events(tn.ws, false)
	e.fake.FailRoute("/api/ingest", 502)
	if _, err := e.b.IngestText(tn.ctx(), brainText("Refused", "OE is down for this one.")); err == nil {
		t.Fatal("the ingest should fail")
	}
	evs := e.events(tn.ws, true)
	if len(only(evs, brainevents.KnowledgeWrite)) != 0 {
		t.Fatalf("a failed ingest wrote: %v", types(evs))
	}
	// The job still ends: the failed item counts as done.
	if f := only(evs, brainevents.IngestFinished); len(f) != 1 || f[0].Done != 1 {
		t.Fatalf("finished: %v", types(evs))
	}
}

func TestSessionCommitWrite(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("commit")
	agent := uuid.New()
	ctx := platform.AgentScope(tn.ctx(), agent.String())
	ctx = brainevents.WithActor(ctx, agent.String(), "")
	api, ws, err := links.From(e.d).OE(ctx)
	if err != nil {
		t.Fatal(err)
	}
	e.events(tn.ws, false)
	if _, err := api.CommitSession(ctx, ws, oe.SessionCommit{SessionID: uuid.NewString(), CorrelationID: uuid.NewString(), Title: "Chat",
		Messages: []oe.SessionMessage{{Role: "user", Content: "Remember the retainer is 4,000."}}}); err != nil {
		t.Fatal(err)
	}
	ws2 := only(e.events(tn.ws, true), brainevents.KnowledgeWrite)
	if len(ws2) != 1 || ws2[0].Kind != brainevents.WriteSessionCommit || ws2[0].AgentID == nil || *ws2[0].AgentID != agent {
		t.Fatalf("%+v", ws2)
	}
}

func TestNodeEventsFromDiff(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("diff")
	base := e.seedDocs(tn, 2, "sales")
	e.refresh(tn) // baseline
	e.events(tn.ws, true)
	ids := e.seedDocs(tn, 2, "sales") // out of band: someone else's ingest, a connector sync
	e.refresh(tn)
	evs := e.events(tn.ws, true)
	added := only(evs, brainevents.NodeAdded)
	if len(added) != 2 || len(evs) != 2 {
		t.Fatalf("got %v", types(evs))
	}
	for _, n := range added {
		if n.Node.Kind != "knowledge_page" || !strings.HasPrefix(n.Node.ID, "kp:") {
			t.Fatalf("node %+v", n.Node)
		}
	}
	if !(added[0].Node.ID == "kp:"+ids[0] || added[1].Node.ID == "kp:"+ids[0]) {
		t.Fatalf("added %v, want %v", added, ids)
	}
	// One goes away (the corpus is replaced without it): node.removed.
	ws := e.oeWS(tn)
	keep := []oe.DemoDoc{}
	for i, id := range append(base, ids...) {
		if id == ids[1] {
			continue
		}
		keep = append(keep, oe.DemoDoc{Key: strings.TrimPrefix(id, "sig_"), Title: fmt.Sprintf("Kept %d", i), Text: "kept", Node: "sales", At: time.Now()})
	}
	e.fake.DemoLoad(ws, keep)
	e.refresh(tn)
	evs = e.events(tn.ws, true)
	if rm := only(evs, brainevents.NodeRemoved); len(rm) != 1 || rm[0].Node.ID != "kp:"+ids[1] || len(evs) != 1 {
		t.Fatalf("removed: %v", types(evs))
	}
	// An own ingest asks for a refresh, so its node shows up without waiting
	// for the 60 s one.
	e.ev.TouchQuiet = 20 * time.Millisecond
	e.advance(brain.ViewTTL + time.Second)
	in, err := e.b.IngestText(tn.ctx(), brainText("Own", "FounderOS's own ingest."))
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		e.mu.Lock()
		defer e.mu.Unlock()
		for _, s := range e.seen {
			if s.e.Type == brainevents.NodeAdded && s.e.Node.ID == "kp:"+*in.OESignalID {
				return true
			}
		}
		return false
	}, "the own ingest's node.added")
}

func TestGraphChangedOver50(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("over50")
	e.refresh(tn) // baseline
	e.events(tn.ws, true)
	e.seedDocs(tn, 60, "")
	e.refresh(tn)
	evs := e.events(tn.ws, true)
	gc := only(evs, brainevents.GraphChanged)
	if len(evs) != 1 || len(gc) != 1 || gc[0].Added < 60 || gc[0].Removed != 0 {
		t.Fatalf("got %v %+v", types(evs), gc)
	}
	// Exactly 50 is still single events.
	e.seedDocs(tn, 50, "")
	e.refresh(tn)
	if evs := e.events(tn.ws, true); len(only(evs, brainevents.NodeAdded)) != 50 || len(only(evs, brainevents.GraphChanged)) != 0 {
		t.Fatalf("50: %d events", len(evs))
	}
}

func TestNoNodeEventsOnBaseline(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("baseline")
	e.seedDocs(tn, 70, "sales")
	e.refresh(tn)
	if evs := e.events(tn.ws, true); len(evs) != 0 {
		t.Fatalf("the first refresh emitted %v", types(evs))
	}
	// A restart forgets the baseline: the first refresh after it is silent too.
	e.ev.Forget(tn.ws)
	e.seedDocs(tn, 5, "sales")
	e.refresh(tn)
	if evs := e.events(tn.ws, true); len(evs) != 0 {
		t.Fatalf("the first refresh after a restart emitted %v", types(evs))
	}
}

func TestCoalesce250(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("coalesce")
	e.seedDocs(tn, 3, "")
	a, b := uuid.NewString(), uuid.NewString()
	run := uuid.NewString()
	start := time.Now()
	for i := 0; i < 5; i++ {
		if _, err := e.tool("brain_search", tn, a, run, map[string]any{"q": "retainer"}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.tool("brain_search", tn, b, run, map[string]any{"q": "retainer"}); err != nil {
		t.Fatal(err)
	}
	if evs := e.events(tn.ws, false); len(evs) != 0 && time.Since(start) < brainevents.CoalesceWindow {
		t.Fatalf("sent before the window closed: %v", types(evs))
	}
	reads := only(e.events(tn.ws, true), brainevents.KnowledgeRead)
	if len(reads) != 2 {
		t.Fatalf("%d reads", len(reads))
	}
	counts := map[string]int{}
	for _, r := range reads {
		counts[r.AgentID.String()] = r.Count
	}
	if counts[a] != 5 || counts[b] != 1 {
		t.Fatalf("counts %v", counts)
	}
	// The next window is a new event.
	if _, err := e.tool("brain_search", tn, a, run, map[string]any{"q": "retainer"}); err != nil {
		t.Fatal(err)
	}
	if reads := only(e.events(tn.ws, true), brainevents.KnowledgeRead); len(reads) != 1 || reads[0].Count != 1 {
		t.Fatalf("next window: %+v", reads)
	}
}

func TestProgressCoalescePerIngest(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("progress")
	ctx := tn.ctx()
	j1 := e.ev.StartIngest(ctx, "uploads", 10)
	j2 := e.ev.StartIngest(ctx, "web:example.com", 4)
	for i := 0; i < 4; i++ {
		j1.ItemDone()
		j2.ItemDone() // j2 ends: its progress goes out before its finished
	}
	evs := e.events(tn.ws, true)
	per := map[uuid.UUID][]brainevents.Event{}
	for _, ev := range only(evs, brainevents.IngestProgress) {
		per[ev.IngestID] = append(per[ev.IngestID], ev)
	}
	if len(per[j1.ID()]) != 1 || per[j1.ID()][0].Done != 4 || per[j1.ID()][0].Total != 10 {
		t.Fatalf("j1 progress %+v", per[j1.ID()])
	}
	if len(per[j2.ID()]) != 1 || per[j2.ID()][0].Done != 4 {
		t.Fatalf("j2 progress %+v", per[j2.ID()])
	}
	var j2seq []string
	for _, ev := range evs {
		if ev.IngestID == j2.ID() {
			j2seq = append(j2seq, ev.Type)
		}
	}
	if strings.Join(j2seq, ",") != "ingest.started,ingest.progress,ingest.finished" {
		t.Fatalf("j2 %v", j2seq)
	}
	// A batch that sends fewer than it started with ends at what it sent.
	j3 := e.ev.StartIngest(ctx, "uploads", 5)
	j3.ItemDone()
	j3.Settle(1)
	if f := only(e.events(tn.ws, true), brainevents.IngestFinished); len(f) != 1 || f[0].Done != 1 || f[0].Total != 1 {
		t.Fatalf("settled %+v", f)
	}
}

// TestIdleSixtySecondsSilent: with a client subscribed, a minute of the 60 s
// refresh (run here as 60 ticks) over a graph nobody changes, and no
// operation, emits nothing [honest]: no timer makes an event.
func TestIdleSixtySecondsSilent(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("idle")
	e.seedDocs(tn, 4, "sales")
	e.ev.RefreshEvery = 10 * time.Millisecond
	var refreshes atomic.Int32
	e.ev.UseRefresh(func(ctx context.Context) {
		refreshes.Add(1)
		e.advance(brain.ViewTTL + time.Second)
		_, _ = e.b.State(ctx)
	})
	ch, _, stop := e.stream(tn.member, tn.ws, nil)
	defer stop()
	waitFor(t, func() bool { return refreshes.Load() >= 60 }, "60 refreshes")
	if fs := drain(ch, 300*time.Millisecond); len(fs) != 0 {
		t.Fatalf("idle emitted %+v", fs)
	}
	if evs := e.events(tn.ws, true); len(evs) != 0 {
		t.Fatalf("idle emitted %v", types(evs))
	}
}

func TestDemoFakesEmitK6(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("demo-owner")
	demo := fostest.NewDemoWorkspace(t, e.pool, tn.owner, tn.ws)
	dctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: demo, Actor: platform.ActorUser, UserID: tn.owner.ID, Role: platform.RoleOwner, Demo: true})
	if !e.d.Clients.UseFake(dctx, "oe") {
		t.Fatal("the demo scope doesn't resolve to the fake")
	}
	// The demo's Brain reads its fake (DemoOE): baseline, then an ingest, an
	// agent's read, and the refresh diff, the same K6 types a real one emits.
	if _, err := e.b.State(dctx); err != nil {
		t.Fatal(err)
	}
	e.events(demo, true)
	e.ev.TouchQuiet = 20 * time.Millisecond
	e.advance(brain.ViewTTL + time.Second)
	if _, err := e.b.IngestText(dctx, brainText("Pinecrest pricing", "The Pinecrest retainer is 4,000 a month.")); err != nil {
		t.Fatal(err)
	}
	if _, err := e.toolIn(dctx, demo, tn.owner.ID, "brain_search", uuid.NewString(), uuid.NewString(), map[string]any{"q": "Pinecrest retainer"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		e.mu.Lock()
		defer e.mu.Unlock()
		for _, s := range e.seen {
			if s.ws == demo && s.e.Type == brainevents.NodeAdded {
				return true
			}
		}
		return false
	}, "the demo's node.added")
	got := map[string]bool{}
	for _, ev := range e.events(demo, true) {
		got[ev.Type] = true
	}
	for _, typ := range []string{brainevents.IngestStarted, brainevents.IngestProgress, brainevents.IngestFinished, brainevents.KnowledgeWrite, brainevents.KnowledgeRead, brainevents.NodeAdded} {
		if !got[typ] {
			t.Errorf("the demo workspace emitted no %s (got %v)", typ, got)
		}
	}
	// The real workspace saw none of it.
	if evs := e.events(tn.ws, true); len(evs) != 0 {
		t.Fatalf("the real workspace got %v", types(evs))
	}
}
