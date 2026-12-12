package platform

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

type sseEvent struct {
	id, name, data string
}

// openStream connects like a browser EventSource and returns parsed events.
func openStream(t *testing.T, srv *httptest.Server, u fostest.User, query string, hdr map[string]string) (<-chan sseEvent, *http.Response, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/v1/fos/events"+query, nil)
	req.AddCookie(u.Cookie())
	req.Header.Set("Accept", "text/event-stream")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	out := make(chan sseEvent, 64)
	go func() {
		defer close(out)
		sc := bufio.NewScanner(res.Body)
		var ev sseEvent
		for sc.Scan() {
			line := sc.Text()
			switch {
			case line == "":
				if ev.name != "" {
					out <- ev
				}
				ev = sseEvent{}
			case strings.HasPrefix(line, "id: "):
				ev.id = line[4:]
			case strings.HasPrefix(line, "event: "):
				ev.name = line[7:]
			case strings.HasPrefix(line, "data: "):
				ev.data = line[6:]
			}
		}
	}()
	return out, res, func() { cancel(); res.Body.Close() }
}

func next(t *testing.T, ch <-chan sseEvent, skipHeartbeat bool) sseEvent {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case ev, ok := <-ch:
			if !ok {
				t.Fatal("stream closed")
			}
			if skipHeartbeat && ev.name == "heartbeat" {
				continue
			}
			return ev
		case <-deadline:
			t.Fatal("no event within 3s")
		}
	}
}

func TestEventStreamResumeLiveAndHeartbeat(t *testing.T) {
	e := newEnv(t)
	a, b := e.tenant("sse-a"), e.tenant("sse-b")
	srv := httptest.NewServer(e.engine)
	defer srv.Close()
	ctx := JobScope(context.Background(), a.ws, "test")

	first, err := e.d.Activity.Record(ctx, e.pool, Entry{Topic: TopicSettings, Type: "test.first"})
	if err != nil {
		t.Fatal(err)
	}
	second, _ := e.d.Activity.Record(ctx, e.pool, Entry{Topic: TopicApprovals, Type: "test.second", SubjectKind: "approval", SubjectID: "x1"})

	// EventSource style: workspace and resume point as query parameters.
	ch, res, stop := openStream(t, srv, a.owner, "?workspace_id="+a.ws.String()+"&last_event_id="+first.ID, nil)
	defer stop()
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("stream: %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}
	ev := next(t, ch, true)
	if ev.id != second.ID || ev.name != "approvals" {
		t.Fatalf("replay got %+v, want id %s on approvals", ev, second.ID)
	}
	var body Event
	if err := json.Unmarshal([]byte(ev.data), &body); err != nil || body.Type != "test.second" || body.SubjectID == nil || *body.SubjectID != "x1" {
		t.Fatalf("event body %s", ev.data)
	}

	// Live: an event in B never reaches A's stream; A's does.
	if _, err := e.d.Activity.Record(JobScope(context.Background(), b.ws, "test"), e.pool, Entry{Topic: TopicSettings, Type: "test.other"}); err != nil {
		t.Fatal(err)
	}
	live, _ := e.d.Activity.Record(ctx, e.pool, Entry{Topic: TopicAgents, Type: "test.live"})
	ev = next(t, ch, true)
	if ev.id != live.ID || ev.name != "agents" {
		t.Fatalf("live got %+v, want %s", ev, live.ID)
	}
	// Heartbeat (50 ms in tests, 15 s by default).
	if hb := next(t, ch, false); hb.name != "heartbeat" {
		t.Fatalf("want heartbeat, got %+v", hb)
	}
	if e.d.Config.SSEHeartbeat != 50*time.Millisecond || ConfigFrom(func(string) string { return "" }).SSEHeartbeat != 15*time.Second {
		t.Fatal("heartbeat defaults changed")
	}

	// The Last-Event-ID header wins over the query parameter.
	ch2, _, stop2 := openStream(t, srv, a.owner, "?last_event_id="+first.ID, map[string]string{"Last-Event-ID": live.ID, WorkspaceHeader: a.ws.String()})
	defer stop2()
	if _, err := e.d.Activity.Record(ctx, e.pool, Entry{Topic: TopicAgents, Type: "test.after"}); err != nil {
		t.Fatal(err)
	}
	if ev := next(t, ch2, true); ev.name != "agents" || ev.id == second.ID {
		t.Fatalf("header resume replayed old events: %+v", ev)
	}

	// A bad resume point gets a reset event.
	ch3, _, stop3 := openStream(t, srv, a.owner, "?workspace_id="+a.ws.String()+"&last_event_id=nope", nil)
	defer stop3()
	if ev := next(t, ch3, true); ev.name != "reset" {
		t.Fatalf("want reset, got %+v", ev)
	}

	// Another workspace through the query parameter is a 404, like the header.
	_, res4, stop4 := openStream(t, srv, a.owner, "?workspace_id="+b.ws.String(), nil)
	defer stop4()
	if res4.StatusCode != 404 {
		t.Fatalf("foreign workspace stream: %d", res4.StatusCode)
	}
}

func TestHubFansOutThroughRedis(t *testing.T) {
	mr := miniredis.RunT(t)
	rdb := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	h1, h2 := NewHub(rdb, nil), NewHub(redis.NewClient(&redis.Options{Addr: mr.Addr()}), nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go h1.Run(ctx)
	go h2.Run(ctx)
	<-h1.Ready()
	<-h2.Ready()
	ws, other := uuid.New(), uuid.New()
	sub := h2.Subscribe(ws)
	defer sub.Close()
	h1.Publish(ctx, Event{ID: "7", Topic: TopicStudio, Type: "render.done", WorkspaceID: other, Data: json.RawMessage(`{}`)})
	h1.Publish(ctx, Event{ID: "8", Topic: TopicStudio, Type: "render.done", WorkspaceID: ws, Data: json.RawMessage(`{}`)})
	select {
	case ev := <-sub.C:
		if ev.ID != "8" || ev.WorkspaceID != ws {
			t.Fatalf("got %+v", ev)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("event did not cross instances through Redis")
	}
}
