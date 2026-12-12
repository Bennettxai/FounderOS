package fakes

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// MIOSA agent runs, faked (2.2 A §3.9, A-22): the agent-run endpoints of
// research/v3-miosa/docs/api-reference/agent-runs.md, served in process
// with scripted failures, so the MIOSA runner's retries, start timeout,
// circuit breaker and fallback run against something that answers like
// MIOSA does. The miosa package's client routes its /agent-runs calls here
// whenever the scope reaches MIOSA's fake (FOS_FAKES=miosa, a demo
// workspace).
//
// Scripts are per workspace (the fos_workspace_id the client puts in every
// create's metadata), so tests running side by side never share one. Each
// create takes the next scripted answer; with none left it succeeds: the
// create answers running, and the first status read answers succeeded.

// AgentRunAnswer is one scripted answer to a create.
type AgentRunAnswer struct {
	Status     int    // an HTTP error status (0: the create succeeds)
	Code       string // the error's code (session_ceiling, OWN_CREDENTIALS_REQUIRED, ...)
	Message    string
	RetryAfter int  // seconds, sent as Retry-After
	Hang       bool // the run stays queued: it never reaches running
	Final      string
	ExitCode   int
	Output     string
	Polls      int // status reads that still answer running before Final (default 0)
	Queued     int // status reads that still answer queued before running (the start waits)
}

// MiosaAgentRuns is the fake.
type MiosaAgentRuns struct {
	mu       sync.Mutex
	scripts  map[string][]AgentRunAnswer // workspace id -> answers left
	runs     map[string]*fakeAgentRun
	seq      int
	requests []string
}

type fakeAgentRun struct {
	ws     string
	status string
	final  string
	exit   int
	output string
	polls  int
	hang   bool
	queued int
	meta   map[string]any
	prompt string
}

var (
	agentRunsOnce sync.Once
	agentRuns     *MiosaAgentRuns
)

// MiosaAgentRunsFake is the process's one agent-run fake.
func MiosaAgentRunsFake() *MiosaAgentRuns {
	agentRunsOnce.Do(func() {
		agentRuns = &MiosaAgentRuns{scripts: map[string][]AgentRunAnswer{}, runs: map[string]*fakeAgentRun{}}
	})
	return agentRuns
}

// Script queues answers for the next creates in workspace ws.
func (f *MiosaAgentRuns) Script(ws string, answers ...AgentRunAnswer) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.scripts[ws] = append(f.scripts[ws], answers...)
}

// Reset drops ws's scripts.
func (f *MiosaAgentRuns) Reset(ws string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.scripts, ws)
}

// Creates counts the creates ws made (every attempt, failed or not).
func (f *MiosaAgentRuns) Creates(ws string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, r := range f.requests {
		if r == ws+" POST /agent-runs" {
			n++
		}
	}
	return n
}

// Requests lists "<workspace> <METHOD> <path>" in order.
func (f *MiosaAgentRuns) Requests() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.requests...)
}

// Prompt is the prompt a fake run was created with.
func (f *MiosaAgentRuns) Prompt(id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if r := f.runs[id]; r != nil {
		return r.prompt
	}
	return ""
}

func writeAgentRunJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Request-Id", "req_fake_agent_run")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func agentRunErr(w http.ResponseWriter, status int, code, msg string) {
	writeAgentRunJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

func (r *fakeAgentRun) wire(id string) map[string]any {
	out := map[string]any{"id": id, "status": r.status, "metadata": r.meta, "target_kind": "sandbox"}
	if done := r.status == "succeeded" || r.status == "failed" || r.status == "canceled"; done {
		out["exit_code"] = r.exit
		out["output"] = r.output
	}
	return map[string]any{"data": out}
}

// ServeHTTP serves POST /agent-runs, GET /agent-runs/{id}, GET
// /agent-runs/{id}/events and POST /agent-runs/{id}/cancel under /api/v1.
func (f *MiosaAgentRuns) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if !strings.HasPrefix(req.Header.Get("Authorization"), "Bearer ") {
		agentRunErr(w, 401, "unauthorized", "Missing API key.")
		return
	}
	path := req.URL.Path
	if i := strings.Index(path, "/agent-runs"); i >= 0 {
		path = path[i:]
	} else {
		agentRunErr(w, 404, "not_found", "Not found.")
		return
	}
	parts := strings.Split(strings.Trim(path, "/"), "/")
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case req.Method == http.MethodPost && len(parts) == 1:
		var body struct {
			Prompt   string         `json:"prompt"`
			TargetID string         `json:"target_id"`
			Metadata map[string]any `json:"metadata"`
		}
		b, _ := io.ReadAll(req.Body)
		_ = json.Unmarshal(b, &body)
		ws, _ := body.Metadata["fos_workspace_id"].(string)
		f.requests = append(f.requests, ws+" POST /agent-runs")
		var a AgentRunAnswer
		if q := f.scripts[ws]; len(q) > 0 {
			a, f.scripts[ws] = q[0], q[1:]
		}
		if a.Status != 0 {
			if a.RetryAfter > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(a.RetryAfter))
			}
			msg := a.Message
			if msg == "" {
				msg = fmt.Sprintf("Scripted MIOSA error %d.", a.Status)
			}
			agentRunErr(w, a.Status, a.Code, msg)
			return
		}
		if body.Prompt == "" || body.TargetID == "" {
			agentRunErr(w, 422, "invalid", "prompt and target_id are required.")
			return
		}
		f.seq++
		id := fmt.Sprintf("arun_fake%04d", f.seq)
		r := &fakeAgentRun{ws: ws, status: "running", final: a.Final, exit: a.ExitCode, output: a.Output, polls: a.Polls,
			hang: a.Hang, queued: a.Queued, meta: body.Metadata, prompt: body.Prompt}
		if r.final == "" {
			r.final = "succeeded"
		}
		if r.output == "" {
			r.output = "Done in the cloud."
		}
		if r.hang || r.queued > 0 {
			r.status = "queued"
		}
		f.runs[id] = r
		writeAgentRunJSON(w, 201, r.wire(id))
	case len(parts) >= 2:
		r := f.runs[parts[1]]
		if r == nil {
			agentRunErr(w, 404, "NO_AGENT_RUN", "No such run.")
			return
		}
		f.requests = append(f.requests, r.ws+" "+req.Method+" "+path)
		switch {
		case req.Method == http.MethodGet && len(parts) == 2:
			if !r.hang && r.status == "queued" {
				if r.queued--; r.queued <= 0 {
					r.status = "running"
				}
			} else if !r.hang && r.status == "running" {
				if r.polls > 0 {
					r.polls--
				} else {
					r.status = r.final
				}
			}
			writeAgentRunJSON(w, 200, r.wire(parts[1]))
		case req.Method == http.MethodGet && len(parts) == 3 && parts[2] == "events":
			evs := []map[string]any{{"type": "created"}}
			if r.status != "queued" {
				evs = append(evs, map[string]any{"type": "command_started"})
			}
			switch r.status {
			case "succeeded", "failed":
				evs = append(evs, map[string]any{"type": "command_finished"})
			case "canceled":
				evs = append(evs, map[string]any{"type": "canceled"})
			}
			writeAgentRunJSON(w, 200, map[string]any{"data": evs})
		case req.Method == http.MethodPost && len(parts) == 3 && parts[2] == "cancel":
			r.status, r.hang = "canceled", false
			writeAgentRunJSON(w, 200, r.wire(parts[1]))
		default:
			agentRunErr(w, 404, "not_found", "Not found.")
		}
	default:
		agentRunErr(w, 404, "not_found", "Not found.")
	}
}
