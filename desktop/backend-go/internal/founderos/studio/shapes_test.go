package studio_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"regexp"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"gopkg.in/yaml.v3"
)

func strict(t *testing.T, raw string, v any) {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader([]byte(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		t.Fatalf("response doesn't match its schema type %T: %v\n%s", v, err, raw)
	}
}

// M02-A02: real worker-protocol responses decode strictly into the types the
// contract's schemas are generated from (poll, claim, progress, finish).
func TestWorkerShapes(t *testing.T) {
	e := newEnv(t)
	m := e.mac("Shape Mac", false)
	ed := e.edit("Shape cut", "review", 1)
	e.note(ed, 1, ms(1000), "fix", "open")
	r := e.call("POST", "/edits/"+ed.String()+"/revisions", e.owner, map[string]any{"ask": "tighter"})
	want(t, r, 201)
	job := r.body["job_id"].(string)
	poll := e.wcall("GET", "/studio/jobs?queue=1", m.token, nil)
	strict(t, poll.raw, &studio.PollReply{})
	cl := e.claim(m, mustUUID(job))
	strict(t, cl.raw, &studio.ClaimPayload{})
	pr := e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": job, "phase": "Ingest"})
	strict(t, pr.raw, &studio.ProgressReply{})
	in := e.wcall("GET", "/studio/jobs/"+job+"/inputs", m.token, nil)
	strict(t, in.raw, &studio.InputsReply{})
	fin := e.wcall("POST", "/studio/jobs/"+job+"/finish", m.token, map[string]any{"status": "done"})
	strict(t, fin.raw, &studio.Job{})
	st := e.wcall("GET", "/studio/jobs/"+job, m.token, nil)
	strict(t, st.raw, &studio.JobStatusView{})
}

// M02-A03: every event the job stream sends is in its x-sse-events.
func TestStudioSSEEventsMatchSchema(t *testing.T) {
	raw, err := os.ReadFile(fragmentPath())
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Paths map[string]map[string]struct {
			SSE []struct {
				Event string `yaml:"event"`
			} `yaml:"x-sse-events"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	declared := map[string]bool{}
	for _, ev := range doc.Paths["/api/v1/fos/studio/jobs/{id}/stream"]["get"].SSE {
		declared[ev.Event] = true
	}
	for _, want := range []string{"snapshot", "status", "step", "progress", "segments", "question", "answer", "outcome"} {
		if !declared[want] {
			t.Errorf("x-sse-events lacks %s", want)
		}
	}
	e := newEnv(t)
	m := e.mac("SSE Mac", false)
	j := e.job("start_edit", ptrU(e.edit("SSE cut", "in_edit", 0)), nil)
	want(t, e.claim(m, j), 200)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req := httptest.NewRequest("GET", "/api/v1/fos/studio/jobs/"+j.String()+"/stream", nil).WithContext(ctx)
	req.AddCookie(e.owner.Cookie())
	req.Header.Set(platform.WorkspaceHeader, e.ws.String())
	w := httptest.NewRecorder()
	done := make(chan struct{})
	go func() { e.engine.ServeHTTP(w, req); close(done) }()
	time.Sleep(100 * time.Millisecond)
	up := e.workerUpload(m, "seg.jpg", []byte("jpg"))
	want(t, e.wcall("POST", "/studio/progress", m.token, map[string]any{"job_id": j, "phase": "Render", "unit": "frames", "done": 1, "total": 10,
		"segments": []map[string]any{{"poster_upload_id": up, "frames": 10}}, "ask": "Keep the drone?"}), 200)
	run := e.runOf(j)
	want(t, e.call("POST", "/runs/"+run+"/answer", e.manager, map[string]any{"answer": "approved"}), 200)
	want(t, e.wcall("POST", "/studio/jobs/"+j.String()+"/finish", m.token, map[string]any{"status": "done"}), 200)
	time.Sleep(100 * time.Millisecond)
	cancel()
	<-done
	seen := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^event: (\S+)$`).FindAllStringSubmatch(w.Body.String(), -1) {
		seen[m[1]] = true
		if !declared[m[1]] {
			t.Errorf("the stream sent %s, which isn't declared", m[1])
		}
	}
	for _, ev := range []string{"snapshot", "status", "step", "progress", "segments", "question", "answer", "outcome"} {
		if !seen[ev] {
			t.Errorf("no %s event on the wire", ev)
		}
	}
}

// M02-C07 (server half): a read / command posts its card into the thread
// with no model call and no action row.
func TestReadCommandPostsCard(t *testing.T) {
	e := newEnv(t)
	e.edit("Review A", "review", 1)
	e.edit("Draft B", "in_edit", 0)
	th := e.thread(e.owner, nil)
	r := e.call("POST", "/actions", e.owner, map[string]any{"tool": "studio_search_edits", "via": "command", "thread_id": th, "args": map[string]any{"stage": []string{"review"}}})
	want(t, r, 201)
	if r.body["action"] != nil || r.body["card"].(map[string]any)["kind"] != "edit_list" || r.body["receipt_message_id"] == nil {
		t.Fatalf("read command %s", r.raw)
	}
	if n := len(r.body["card"].(map[string]any)["items"].([]any)); n != 1 {
		t.Fatalf("%d edits", n)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_actions WHERE workspace_id = $1`, e.ws); n != "0" {
		t.Fatal("a read wrote an action")
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'llm'`, e.ws); n != "0" {
		t.Fatal("a read command called the model")
	}
	wantErr(t, e.call("POST", "/actions", e.owner, map[string]any{"tool": "studio_search_edits", "via": "card"}), 400, "read_needs_command")
}
