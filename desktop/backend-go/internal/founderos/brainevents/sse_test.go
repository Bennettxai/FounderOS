package brainevents_test

// B-55: GET /api/v1/fos/brain/events, SSE, workspace-scoped, a heartbeat
// every 15 s (50 ms here), no replay on reconnect. B-62: FOS_BRAIN_EVENTS=off.

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brainevents"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestSSEShape(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("shape")
	ch, res, stop := e.stream(tn.member, tn.ws, nil)
	defer stop()
	if res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("status %d, content type %q", res.StatusCode, res.Header.Get("Content-Type"))
	}
	if res.Header.Get("Cache-Control") == "" {
		t.Fatal("no Cache-Control on the stream")
	}
	// One real ingest: ingest.* then knowledge.write, each frame named by its
	// type, its data the K6 JSON.
	if _, err := e.b.IngestText(tn.ctx(), brainText("Pricing", "The growth retainer is 4,000 a month.")); err != nil {
		t.Fatal(err)
	}
	var got []string
	for len(got) < 4 {
		f := nextEvent(t, ch, 3*time.Second)
		if err := brainevents.ValidateJSON([]byte(f.data)); err != nil {
			t.Fatalf("frame %s fails K6: %v (%s)", f.event, err, f.data)
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(f.data), &m); err != nil || m["type"] != f.event {
			t.Fatalf("frame name %q, data type %v", f.event, m["type"])
		}
		if f.id != "" {
			t.Fatalf("an event id was sent (%q): K6 has no replay", f.id)
		}
		if f.event == brainevents.NodeAdded {
			continue // the refresh the ingest asked for may land in between
		}
		got = append(got, f.event)
	}
	want := []string{brainevents.IngestStarted, brainevents.IngestProgress, brainevents.IngestFinished, brainevents.KnowledgeWrite}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("order %v, want %v", got, want)
	}
}

func TestSSEWorkspaceScoped(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("scoped-a"), e.tenant("scoped-b")
	chA, _, stopA := e.stream(a.member, a.ws, nil)
	defer stopA()
	chB, _, stopB := e.stream(b.member, b.ws, nil)
	defer stopB()
	if _, err := e.b.IngestText(a.ctx(), brainText("Only A", "A's note.")); err != nil {
		t.Fatal(err)
	}
	if f := nextEvent(t, chA, 3*time.Second); f.event != brainevents.IngestStarted {
		t.Fatalf("A got %s first", f.event)
	}
	if fs := drain(chB, 800*time.Millisecond); len(fs) != 0 {
		t.Fatalf("B got A's events: %+v", fs)
	}
	// A member of B can't open A's stream: not found, so A's existence never leaks.
	if r := e.do(http.MethodGet, api+"/brain/events", &b.member, a.ws); r.code != http.StatusNotFound {
		t.Fatalf("B's member on A's stream: %d", r.code)
	}
	// The workspace may come as ?workspace_id= (EventSource sends no headers).
	r := e.do(http.MethodGet, api+"/brain/events?workspace_id="+a.ws.String(), &b.member, uuid.Nil)
	if r.code != http.StatusNotFound {
		t.Fatalf("B's member on A's stream by query: %d", r.code)
	}
}

func TestSSENoReplay(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("noreplay")
	ch, _, stop := e.stream(tn.member, tn.ws, nil)
	ev := brainevents.Event{Type: brainevents.GraphChanged, Added: 60}
	e.ev.Emit(tn.ctx(), ev)
	if f := nextEvent(t, ch, 2*time.Second); f.event != brainevents.GraphChanged || f.id != "" {
		t.Fatalf("got %+v", f)
	}
	stop()
	waitFor(t, func() bool { return e.ev.Subscribers(tn.ws) == 0 }, "the subscriber to leave")
	// While nobody listens, an event happens; a client that comes back (with
	// a Last-Event-ID, as EventSource sends) gets nothing from before.
	e.ev.Emit(tn.ctx(), brainevents.Event{Type: brainevents.GraphChanged, Removed: 70})
	ch2, _, stop2 := e.stream(tn.member, tn.ws, map[string]string{"Last-Event-ID": "1"})
	defer stop2()
	if fs := drain(ch2, 600*time.Millisecond); len(fs) != 0 {
		t.Fatalf("a reconnect replayed %+v", fs)
	}
	e.ev.Emit(tn.ctx(), brainevents.Event{Type: brainevents.GraphChanged, Added: 51})
	if f := nextEvent(t, ch2, 2*time.Second); !strings.Contains(f.data, `"added":51`) {
		t.Fatalf("the live event after the reconnect: %+v", f)
	}
}

func TestSSEHeartbeat(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("beat")
	ch, _, stop := e.stream(tn.member, tn.ws, nil)
	defer stop()
	deadline := time.After(2 * time.Second)
	beats := 0
	for beats < 2 {
		select {
		case f := <-ch:
			if f.event != "" {
				t.Fatalf("an event while idle: %+v", f)
			}
			if strings.HasPrefix(f.comment, "heartbeat ") {
				if _, err := time.Parse(time.RFC3339, strings.TrimPrefix(f.comment, "heartbeat ")); err != nil {
					t.Fatalf("heartbeat %q", f.comment)
				}
				beats++
			}
		case <-deadline:
			t.Fatalf("%d heartbeats in 2 s at 50 ms", beats)
		}
	}
	if platform.ConfigFrom(func(string) string { return "" }).SSEHeartbeat != 15*time.Second {
		t.Fatal("the default heartbeat isn't 15 s")
	}
}

func TestBrainEventsOff(t *testing.T) {
	t.Setenv(brainevents.Env, "off")
	e := newEnv(t)
	tn := e.tenant("off")
	if !e.ev.Off() {
		t.Fatal("FOS_BRAIN_EVENTS=off left events on")
	}
	r := e.do(http.MethodGet, api+"/brain/events", &tn.member, tn.ws)
	if r.code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", r.code)
	}
	if code, reason := errOf(t, r); code != "unavailable" || reason != "brain_events_off" {
		t.Fatalf("error %s / %s", code, reason)
	}
	// Nothing is emitted or logged: an ingest and an agent read run as usual.
	if _, err := e.b.IngestText(tn.ctx(), brainText("Off", "Still ingested.")); err != nil {
		t.Fatal(err)
	}
	if _, err := e.tool("brain_search", tn, uuid.NewString(), uuid.NewString(), map[string]any{"q": "ingested"}); err != nil {
		t.Fatal(err)
	}
	e.refresh(tn)
	if evs := e.events(tn.ws, true); len(evs) != 0 {
		t.Fatalf("emitted while off: %v", types(evs))
	}
	e.ev.WaitLog()
	var n int
	if err := e.pool.QueryRow(t.Context(), `SELECT count(*) FROM fos_brain_events WHERE workspace_id = $1`, tn.ws).Scan(&n); err != nil || n != 0 {
		t.Fatalf("logged %d rows while off (%v)", n, err)
	}
	// Replay still answers from what was logged before (nothing here).
	if r := e.do(http.MethodGet, api+"/brain/replay", &tn.member, tn.ws); r.code != http.StatusOK {
		t.Fatalf("replay while off: %d", r.code)
	}
}
